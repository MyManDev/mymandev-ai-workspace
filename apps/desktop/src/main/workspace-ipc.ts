import {
  ProjectIdSchema,
  WorkspaceIdSchema,
  type RunId,
  type WorkspaceId,
} from "@mymandev/protocol";
import { EVENT_CHANNELS, INVOKE_CHANNELS } from "../shared/ipc-channels.ts";
import {
  MAX_WAITING_CHAT_MESSAGES,
  WORKSPACE_LIMITS,
  type AccountStatus,
  type WorkspaceActionResult,
  type WorkspaceSwitchOptions,
  type WorkspaceView,
} from "../shared/ipc-contract.ts";
import { describeWaitingMessages } from "../shared/waiting-messages.ts";
import type {
  ChatService,
  ChatSwitchOptions,
  ChatSwitchResult,
  WaitingChatMessages,
} from "./chat/service.ts";
import { heldDevice, pausedDevice, signedInDevice } from "./held-device.ts";
import {
  createEventPublisher,
  createInvokeHandler,
  type IpcRegistry,
} from "./ipc.ts";
import type { WorkspaceService, WorkspaceState } from "./workspace/service.ts";

const OK: WorkspaceActionResult = Object.freeze({ outcome: "ok" });
const NOT_FOUND: WorkspaceActionResult = Object.freeze({
  outcome: "refused",
  reason: "not_found",
});
const TOO_SOON: WorkspaceActionResult = Object.freeze({
  outcome: "refused",
  reason: "too_soon",
});
const STAYED: WorkspaceActionResult = Object.freeze({ outcome: "stayed" });
const KEEP_WAITING: ChatSwitchOptions = Object.freeze({
  discardWaiting: false,
});
const DISCARD_WAITING: ChatSwitchOptions = Object.freeze({
  discardWaiting: true,
});

/** `name`, cut to `WORKSPACE_LIMITS.name` characters (code points). */
function shortName(name: string): string {
  const characters = Array.from(name);
  return characters.length > WORKSPACE_LIMITS.name
    ? characters.slice(0, WORKSPACE_LIMITS.name).join("")
    : name;
}

/**
 * The frozen copy of the service's state that crosses IPC: IDs and names
 * only, at most `WORKSPACE_LIMITS` workspaces and projects, and names cut to
 * the limit. A project's `createdByMemberId` stays in the main process,
 * because no screen needs a member ID.
 */
export function workspaceView(state: WorkspaceState): WorkspaceView {
  const fields = {
    revision: state.revision,
    workspaces: Object.freeze(
      state.workspaces
        .slice(0, WORKSPACE_LIMITS.workspaces)
        .map(({ id, name }) => Object.freeze({ id, name: shortName(name) })),
    ),
    selectedWorkspaceId: state.selectedWorkspaceId,
    projects: Object.freeze(
      state.projects
        .slice(0, WORKSPACE_LIMITS.projects)
        .map(({ id, name }) => Object.freeze({ id, name: shortName(name) })),
    ),
    openProjectId: state.openProjectId,
  };
  if (state.status === "unavailable") {
    return Object.freeze({
      status: "unavailable",
      problem: state.problem ?? "failed",
      ...fields,
    });
  }
  return Object.freeze({ status: state.status, ...fields });
}

/**
 * At most this many switches to another workspace within
 * `WORKSPACE_SWITCH_WINDOW_MS`; more are refused (`too_soon`). Each switch
 * sends an unsubscribe and a subscribe frame, and each subscription makes
 * several reads of the API, so this bounds the reads of a renderer that
 * selects in a loop. A person who clicks through a few workspaces quickly
 * stays far below it. Selecting the selected workspace sends nothing and
 * is not counted. It works like the reconnect budget of the connection
 * client, without its cooldown, so that a few quick clicks all pass.
 */
export const WORKSPACE_SWITCH_BUDGET = 20;
export const WORKSPACE_SWITCH_WINDOW_MS = 60_000;

/** The renderer's actions on the workspace service. */
export interface WorkspaceActions {
  /** A promise only when the person is asked about runs at work. */
  readonly selectWorkspace: (
    workspaceId: string,
    options?: WorkspaceSwitchOptions,
  ) => WorkspaceActionResult | Promise<WorkspaceActionResult>;
  readonly openProject: (
    projectId: string | null,
    options?: WorkspaceSwitchOptions,
  ) => WorkspaceActionResult;
}

/**
 * The chat service's switch wrappers (chat/service.ts). While chat messages
 * wait to be sent, they answer `waiting` with the counts and change nothing,
 * unless `discardWaiting` drops the messages first; otherwise they call the
 * workspace service's `select` or `openProject`.
 */
export type WorkspaceSwitcher = Pick<
  ChatService,
  "selectWorkspace" | "switchProject"
>;

/** What selecting another workspace ends and discards. */
export interface WorkspaceLeaving {
  /** How many runs are at work in the selected workspace, from 1. */
  readonly runs: number;
  /**
   * The chat messages that wait to be sent; none when the page has just
   * asked about them and the person chose to discard them.
   */
  readonly waiting: WaitingChatMessages;
}

/** The question before a switch ends runs at work (#606). */
export interface WorkspaceLeavingQuestion {
  /**
   * The host run supervisor's runs at work (agents/run-supervisor.ts),
   * compared here only: no run ID reaches the renderer or the question.
   */
  readonly runsAtWork: (workspaceId: WorkspaceId) => readonly RunId[];
  readonly waitingMessages: () => WaitingChatMessages;
  /** The account service's status, which tells another account. */
  readonly accountStatus: () => AccountStatus;
  /** Asks the person; true to select the other workspace. */
  readonly confirm: (leaving: WorkspaceLeaving) => Promise<boolean>;
}

const NONE_WAITING: WaitingChatMessages = Object.freeze({
  count: 0,
  mayBeStoredCount: 0,
});

/** What the person agreed to with a switch. It covers nothing more. */
interface SwitchAgreement {
  /** The workspace that was selected when they agreed. */
  readonly selected: WorkspaceId | null;
  /** The runs that they agreed to end. */
  readonly runs: ReadonlySet<RunId>;
  /** The most waiting messages that they agreed to discard. */
  readonly messages: number;
}

/** A switch that needs the person's choice first: what it would end. */
interface UnansweredSwitch {
  readonly outcome: "ask";
  readonly selected: WorkspaceId;
  readonly runs: readonly RunId[];
}

function switchResult(result: ChatSwitchResult): WorkspaceActionResult {
  switch (result.kind) {
    case "switched":
      return OK;
    case "waiting":
      return Object.freeze({
        outcome: "waiting",
        count: Math.min(result.count, MAX_WAITING_CHAT_MESSAGES),
        mayBeStoredCount: Math.min(
          result.mayBeStoredCount,
          MAX_WAITING_CHAT_MESSAGES,
        ),
      });
    case "refused":
      return NOT_FOUND;
  }
}

/**
 * The renderer's two actions, in one place. Each checks its ID with the
 * protocol's ID schema, after the contract's own check, and refuses
 * anything else before anything is asked. A switch to another workspace
 * also counts against `WORKSPACE_SWITCH_BUDGET`, before the question, so a
 * switch beyond the budget never drops a waiting message. Every switch then
 * goes through the chat service's wrappers (`switcher`), which answer
 * `waiting` while chat messages wait to be sent, unless the option
 * `discardWaiting` says that the person chose to discard them (the Project
 * Manager's decision of 2026-11-05 on #27). Only a switch that happened
 * counts against the budget. `now` is a monotonic clock in milliseconds.
 *
 * While runs are at work in the selected workspace, selecting another one
 * ends them, so `leaving` asks the person first, in the main process (the
 * Project Manager's decision of 2026-12-28 on #606):
 *
 * - It is one question. When chat messages wait too, it names them as well,
 *   and choosing to switch discards them, so the page does not ask again.
 *   Without a run at work, only the page asks, as before.
 * - Staying changes nothing and answers `stayed`.
 * - While the question is open, a select of the same workspace, such as the
 *   second click of a double click, gets the open question's result, so
 *   that the page shows it. A select of another one that ends runs answers
 *   `stayed`. Neither opens a second question.
 * - The choice to switch covers only what the question named, so everything
 *   is checked again after it. The person is asked again, with the present
 *   state, while runs are at work in the selected workspace and the
 *   question named another workspace, not all of these runs, or fewer
 *   messages than wait now. A run that ended meanwhile does not ask again.
 *   Without a run at work, messages that the choice does not cover are
 *   kept: the switch answers `waiting`, and the page asks about them. Each
 *   further question names the messages that wait then, also those that the
 *   page asked about. No question follows without a choice to switch, and
 *   staying always ends the select.
 * - The choice does not outlast the account: after a sign-out, or a sign-in
 *   as another account, the answer is `stayed`.
 * - A question that fails changes nothing, and the select fails with it.
 */
export function createWorkspaceActions(
  service: Pick<WorkspaceService, "state" | "selectedWorkspaceId">,
  switcher: WorkspaceSwitcher,
  leaving: WorkspaceLeavingQuestion,
  now: () => number = () => performance.now(),
): WorkspaceActions {
  /** When the switches within the budget's window were accepted, oldest first. */
  const switches: number[] = [];
  /** The select whose question about runs at work is open. */
  let open: {
    readonly workspaceId: WorkspaceId;
    readonly answer: Promise<WorkspaceActionResult>;
  } | null = null;

  /**
   * Selects `workspaceId` as far as `agreed` covers what that ends and
   * discards, or tells the runs that the person must be asked about first.
   */
  function select(
    workspaceId: WorkspaceId,
    agreed: SwitchAgreement,
  ): WorkspaceActionResult | UnansweredSwitch {
    const selected = service.selectedWorkspaceId();
    const same = selected === agreed.selected;
    /** Whether the person agreed to discard every message that waits. */
    const discards = () =>
      same &&
      agreed.messages > 0 &&
      leaving.waitingMessages().count <= agreed.messages;
    if (workspaceId === selected) {
      return switchResult(
        switcher.selectWorkspace(
          workspaceId,
          discards() ? DISCARD_WAITING : KEEP_WAITING,
        ),
      );
    }
    // A workspace that the list does not hold is refused as not found
    // before the budget, which counts switches only.
    const listed = service
      .state()
      .workspaces.some((workspace) => workspace.id === workspaceId);
    if (!listed) {
      return NOT_FOUND;
    }
    const at = now();
    while (
      switches.length > 0 &&
      at - (switches[0] ?? at) >= WORKSPACE_SWITCH_WINDOW_MS
    ) {
      switches.shift();
    }
    if (switches.length >= WORKSPACE_SWITCH_BUDGET) {
      return TOO_SOON;
    }
    const runs = selected === null ? [] : leaving.runsAtWork(selected);
    if (
      selected !== null &&
      runs.length > 0 &&
      (!same ||
        runs.some((runId) => !agreed.runs.has(runId)) ||
        leaving.waitingMessages().count > agreed.messages)
    ) {
      return { outcome: "ask", selected, runs };
    }
    const result = switcher.selectWorkspace(
      workspaceId,
      discards() ? DISCARD_WAITING : KEEP_WAITING,
    );
    if (result.kind === "switched") {
      switches.push(at);
    }
    return switchResult(result);
  }

  /**
   * Asks the person about `first`, and again as long as they choose to
   * switch and that would end or discard more than the question named.
   */
  async function askToLeave(
    workspaceId: WorkspaceId,
    first: UnansweredSwitch,
    discardWaiting: boolean,
  ): Promise<WorkspaceActionResult> {
    const status = leaving.accountStatus();
    const device = signedInDevice(status) ?? pausedDevice(status);
    let { selected, runs } = first;
    let waiting = leaving.waitingMessages();
    // The page has just asked about the messages that it says to discard.
    let named = discardWaiting ? NONE_WAITING : waiting;
    for (;;) {
      const confirmed = await leaving.confirm({
        runs: runs.length,
        waiting: named,
      });
      // Another account is another device (`heldDevice`).
      if (
        !confirmed ||
        device === null ||
        heldDevice(device, leaving.accountStatus()) !== device
      ) {
        return STAYED;
      }
      const result = select(workspaceId, {
        selected,
        runs: new Set(runs),
        messages: waiting.count,
      });
      if (result.outcome !== "ask") {
        return result;
      }
      ({ selected, runs } = result);
      waiting = leaving.waitingMessages();
      named = waiting;
    }
  }

  return Object.freeze({
    selectWorkspace: (value: string, options?: WorkspaceSwitchOptions) => {
      const parsed = WorkspaceIdSchema.safeParse(value);
      if (!parsed.success) {
        return NOT_FOUND;
      }
      const workspaceId = parsed.data;
      if (open?.workspaceId === workspaceId) {
        return open.answer;
      }
      const discardWaiting = options?.discardWaiting === true;
      const result = select(workspaceId, {
        selected: service.selectedWorkspaceId(),
        runs: new Set(),
        messages: discardWaiting ? Infinity : 0,
      });
      if (result.outcome !== "ask") {
        return result;
      }
      if (open !== null) {
        return STAYED;
      }
      const answer = askToLeave(workspaceId, result, discardWaiting);
      open = { workspaceId, answer };
      const close = () => {
        open = null;
      };
      answer.then(close, close);
      return answer;
    },
    openProject: (value: string | null, options?: WorkspaceSwitchOptions) => {
      const switchOptions =
        options?.discardWaiting === true ? DISCARD_WAITING : KEEP_WAITING;
      if (value === null) {
        return switchResult(switcher.switchProject(null, switchOptions));
      }
      const projectId = ProjectIdSchema.safeParse(value);
      return projectId.success
        ? switchResult(switcher.switchProject(projectId.data, switchOptions))
        : NOT_FOUND;
    },
  });
}

/**
 * Registers the handlers of the workspace channels and sends each change of
 * the workspace state to the frames that subscribed. Every handler checks
 * the sender and the arguments first (`createInvokeHandler`): `select` takes
 * one workspace ID and `openProject` one project ID or null, each a
 * lowercase UUIDv7, and each may take the switch option `{ discardWaiting
 * }` as well. The actions check the ID with the protocol, a switch counts
 * against the budget, and every switch goes through the chat service's
 * wrappers (`switcher`), which answer `waiting` while chat messages wait to
 * be sent. A `select` that ends runs at work asks the person first
 * (`leaving`), and answers once they chose. Only IDs, names, counts, and
 * fixed codes reach the renderer. Call it before the first window loads.
 * `now` is the budget's monotonic clock.
 */
export function registerWorkspaceIpc(
  ipc: IpcRegistry,
  appUrl: string,
  service: Pick<WorkspaceService, "state" | "onChange" | "selectedWorkspaceId">,
  switcher: WorkspaceSwitcher,
  leaving: WorkspaceLeavingQuestion,
  onError: (message: string, error: unknown) => void = (message, error) =>
    console.error(message, error),
  now?: () => number,
): void {
  const publisher = createEventPublisher(
    EVENT_CHANNELS.workspaceStateChanged,
    appUrl,
  );
  const actions = createWorkspaceActions(service, switcher, leaving, now);

  ipc.handle(
    INVOKE_CHANNELS.getWorkspaceState,
    createInvokeHandler(INVOKE_CHANNELS.getWorkspaceState, appUrl, () =>
      workspaceView(service.state()),
    ),
  );
  ipc.handle(
    INVOKE_CHANNELS.subscribeWorkspaceState,
    createInvokeHandler(
      INVOKE_CHANNELS.subscribeWorkspaceState,
      appUrl,
      (event) => {
        publisher.add(event.sender);
        return workspaceView(service.state());
      },
    ),
  );
  ipc.handle(
    INVOKE_CHANNELS.selectWorkspace,
    createInvokeHandler(
      INVOKE_CHANNELS.selectWorkspace,
      appUrl,
      (_event, args) =>
        actions.selectWorkspace(
          args[0],
          args.length === 2 ? args[1] : undefined,
        ),
    ),
  );
  ipc.handle(
    INVOKE_CHANNELS.openProject,
    createInvokeHandler(INVOKE_CHANNELS.openProject, appUrl, (_event, args) =>
      actions.openProject(args[0], args.length === 2 ? args[1] : undefined),
    ),
  );
  service.onChange((state) => {
    try {
      publisher.publish(workspaceView(state));
    } catch (error) {
      onError("Sending the workspace state failed.", error);
    }
  });
}

/**
 * Chromium's `ERR_ABORTED`: a navigation that was cancelled or blocked, for
 * example by the navigation guard, after which the page stays.
 */
export const NAVIGATION_ABORTED = -3;

/** The part of Electron's `WebContents` that `closeProjectWithPage` uses. */
export interface WorkspacePageContents {
  on(event: "did-navigate", listener: () => void): unknown;
  on(
    event: "did-fail-load",
    listener: (
      event: unknown,
      errorCode: number,
      errorDescription: string,
      validatedUrl: string,
      isMainFrame: boolean,
    ) => void,
  ): unknown;
  on(event: "render-process-gone", listener: () => void): unknown;
}

/** The part of Electron's `BrowserWindow` that `closeProjectWithPage` uses. */
export interface WorkspacePageWindow {
  readonly webContents: WorkspacePageContents;
  on(event: "closed", listener: () => void): unknown;
}

/**
 * Closes the open project when the page that may have opened it is gone: a
 * new document commits in the main frame (`did-navigate`, also on a
 * reload), a load of the main frame fails other than by being aborted
 * (`did-fail-load`; a load aborted after the commit, such as by
 * `window.stop()`, leaves the page, and a blocked navigation never reaches
 * this event), the render process is gone, or the window closes. A
 * project then never stays open in the main process without a screen that
 * shows it. The start of a load alone changes nothing, because a dropped
 * file or a blocked link starts one that is then cancelled. The workspace
 * selection stays. It calls the service directly, without the renderer's
 * actions, because no screen is left to ask the person, so chat messages
 * that wait to be sent are dropped. Before the window closes, the person
 * was asked about them (`askBeforeClosingWithWaitingMessages`).
 */
export function closeProjectWithPage(
  window: WorkspacePageWindow,
  service: Pick<WorkspaceService, "openProject">,
  onError: (message: string, error: unknown) => void = (message, error) =>
    console.error(message, error),
): void {
  const close = () => {
    try {
      service.openProject(null);
    } catch (error) {
      onError("Closing the open project failed.", error);
    }
  };
  // Read before "closed": a destroyed window no longer has web contents.
  const contents = window.webContents;
  contents.on("did-navigate", close);
  contents.on(
    "did-fail-load",
    (_event, errorCode, _errorDescription, _validatedUrl, isMainFrame) => {
      if (isMainFrame && errorCode !== NAVIGATION_ABORTED) {
        close();
      }
    },
  );
  contents.on("render-process-gone", close);
  window.on("closed", close);
}

/**
 * The native confirmation before selecting another workspace ends runs at
 * work (the Project Manager's decision of 2026-12-28 on #606): "Stay" is
 * the default, also for Escape, because an ended run cannot go on.
 * `leaveWorkspaceTexts` gives its texts, and `leaveWorkspaceConfirmed`
 * reads its answer.
 */
export const LEAVE_WORKSPACE_CONFIRMATION = Object.freeze({
  type: "warning",
  buttons: Object.freeze(["Stay", "Switch workspace"] as const),
  defaultId: 0,
  cancelId: 0,
  noLink: true,
} as const);

/**
 * The texts of the confirmation. Each agent has one run at work at a time,
 * so the count of the runs is that of the agents. A run that waits for its
 * owner's answer does not end by the switch and is not named. Messages that
 * may have been sent are not called unsent, as in `closeWithWaitingTexts`.
 */
export function leaveWorkspaceTexts({ runs, waiting }: WorkspaceLeaving): {
  readonly title: string;
  readonly message: string;
  readonly detail: string;
} {
  const one = runs === 1;
  const title = one ? "Agent at work" : "Agents at work";
  const atWork = one
    ? "An agent is at work in this workspace."
    : `${runs} agents are at work in this workspace.`;
  const failed = one
    ? "The run then shows as failed and cannot be continued."
    : "The runs then show as failed and cannot be continued.";
  const finish = one ? "let the agent finish" : "let the agents finish";
  if (waiting.count === 0) {
    return {
      title,
      message: `${atWork} Selecting another one ends ${one ? "its run" : "their runs"}.`,
      detail: `${failed} Stay to ${finish}.`,
    };
  }
  const messages = waiting.count === 1 ? "the message" : "the messages";
  const sent =
    waiting.mayBeStoredCount > 0
      ? " Discarding does not take back a message that was already sent."
      : "";
  return {
    title,
    message: `${atWork} ${describeWaitingMessages(waiting)} Selecting another workspace ends ${one ? "the agent's run" : "the agents' runs"} and discards ${messages}.`,
    detail: `${failed}${sent} Stay to ${finish} and to keep ${messages}.`,
  };
}

/**
 * Whether the person chose "Switch workspace" in
 * `LEAVE_WORKSPACE_CONFIRMATION`.
 */
export function leaveWorkspaceConfirmed(result: {
  readonly response: number;
}): boolean {
  return result.response === 1;
}

/** The part of Electron's `BrowserWindow` that `confirmInWindow` uses. */
export interface AskingWindow {
  once(event: "closed", listener: () => void): unknown;
  removeListener(event: "closed", listener: () => void): unknown;
}

/**
 * The answer of `ask`, a dialog that belongs to `window`, or false once the
 * window closes, so that a dialog that never settles does not hold every
 * later question. Without a window, nobody is asked, and it is false.
 */
export async function confirmInWindow<W extends AskingWindow>(
  window: W | undefined,
  ask: (window: W) => Promise<boolean>,
): Promise<boolean> {
  if (window === undefined) {
    return false;
  }
  let closed: () => void = () => undefined;
  const closing = new Promise<boolean>((resolve) => {
    closed = () => resolve(false);
  });
  window.once("closed", closed);
  try {
    return await Promise.race([ask(window), closing]);
  } finally {
    window.removeListener("closed", closed);
  }
}

/**
 * The native confirmation before the window closes while chat messages wait
 * to be sent (the Project Manager's decision of 2026-11-06 on #27): "Close"
 * is the default, and "Keep", also for Escape, keeps the window open.
 * `closeWithWaitingTexts` gives its texts, and `closeWithWaitingConfirmed`
 * reads its answer.
 */
export const CLOSE_WITH_WAITING_CONFIRMATION = Object.freeze({
  type: "warning",
  buttons: Object.freeze(["Close", "Keep"] as const),
  defaultId: 0,
  cancelId: 1,
  noLink: true,
} as const);

/**
 * The texts of the confirmation for the messages that wait. They mean the
 * same as the page's question before a switch (`describeSwitchQuestion` in
 * `src/renderer/workspace-view.ts`): messages that may have been sent are
 * not called unsent, and discarding does not take them back.
 */
export function closeWithWaitingTexts(waiting: WaitingChatMessages): {
  readonly title: string;
  readonly message: string;
  readonly detail: string;
} {
  const mayBeSent = waiting.mayBeStoredCount > 0;
  return {
    title: mayBeSent ? "Waiting messages" : "Messages not sent",
    message: `${describeWaitingMessages(waiting)} Close the window and discard ${waiting.count === 1 ? "it" : "them"}?`,
    detail: mayBeSent
      ? "Messages that wait to be sent are kept in memory only, so closing the window discards them, but does not take back a message that was already sent. Keep the window open to send them later."
      : "Messages that wait to be sent are kept in memory only, so closing the window discards them. Keep the window open to send them later.",
  };
}

/** Whether the person chose "Close" in `CLOSE_WITH_WAITING_CONFIRMATION`. */
export function closeWithWaitingConfirmed(result: {
  readonly response: number;
}): boolean {
  return result.response === 0;
}

/** The part of Electron's `BrowserWindow` that `askBeforeClosingWithWaitingMessages` uses. */
export interface ClosingWindow {
  on(
    event: "close",
    listener: (event: { preventDefault(): void }) => void,
  ): unknown;
  once(event: "closed", listener: () => void): unknown;
  close(): void;
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
}

/** The part of Electron's `app` that `followQuitRequests` uses. */
export interface QuittingApp {
  on(event: "before-quit", listener: () => void): unknown;
  quit(): void;
}

/** The quits that the person asked for, as `followQuitRequests` keeps them. */
export interface QuitRequests {
  /** Whether a quit was asked for since the last call; the call forgets it. */
  readonly take: () => boolean;
  /** Quits the application. */
  readonly quit: () => void;
}

/**
 * Notes every quit that begins (`before-quit`), for example Cmd+Q on macOS
 * or Quit from the Dock. A quit closes the window first, so a close that
 * `askBeforeClosingWithWaitingMessages` holds ends the quit; the question
 * then reads the note when it is answered and quits again after "Close".
 */
export function followQuitRequests(app: QuittingApp): QuitRequests {
  let requested = false;
  app.on("before-quit", () => {
    requested = true;
  });
  return Object.freeze({
    take: () => {
      const taken = requested;
      requested = false;
      return taken;
    },
    quit: () => app.quit(),
  });
}

/**
 * Asks the person before the window closes while chat messages wait to be
 * sent. Without waiting messages, the window closes at once. With them, the
 * close is held, the window is brought to the front (restored when it is
 * minimized, and shown when the application is hidden), and `confirm` asks,
 * once at a time, with their counts; a further close or quit meanwhile is
 * held without a second question.
 *
 * The answer decides, and only then is the note of a quit read (`take`),
 * because a quit can also begin while the question is open:
 *
 * - "Close" closes the window without asking again, and the open project
 *   closes with it (`closeProjectWithPage`), which drops the messages. When
 *   a quit was asked for, the application quits once the window closed.
 * - "Keep" leaves the window open and forgets the quit, which the held close
 *   ended; the next close asks again.
 * - A failed question is reported and handled like "Close", so that the
 *   window can always be closed and a quit still goes ahead.
 *
 * Only closing the window can be asked about: when the page reloads, fails
 * to load, or its render process ends, no page is left to ask through, and
 * the waiting messages are dropped without a question.
 */
export function askBeforeClosingWithWaitingMessages(
  window: ClosingWindow,
  waitingMessages: () => WaitingChatMessages,
  confirm: (waiting: WaitingChatMessages) => Promise<boolean>,
  quits: QuitRequests,
  onError: (message: string, error: unknown) => void = (message, error) =>
    console.error(message, error),
): void {
  let asking = false;
  let confirmed = false;
  const close = () => {
    confirmed = true;
    const quitting = quits.take();
    if (window.isDestroyed()) {
      if (quitting) {
        quits.quit();
      }
      return;
    }
    if (quitting) {
      window.once("closed", () => quits.quit());
    }
    window.close();
  };
  window.on("close", (event) => {
    if (confirmed) {
      return;
    }
    if (asking) {
      event.preventDefault();
      return;
    }
    const waiting = waitingMessages();
    if (waiting.count === 0) {
      return;
    }
    event.preventDefault();
    asking = true;
    if (window.isMinimized()) {
      window.restore();
    }
    window.show();
    window.focus();
    confirm(waiting).then(
      (closing) => {
        asking = false;
        if (closing) {
          close();
        } else {
          quits.take();
        }
      },
      (error: unknown) => {
        asking = false;
        onError("Asking before closing the window failed.", error);
        close();
      },
    );
  });
}
