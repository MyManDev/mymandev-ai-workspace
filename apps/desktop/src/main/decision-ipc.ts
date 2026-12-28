// The strict IPC of the open project's decisions (#43): the view that the
// renderer gets, and a person's answer. The main process resolves every
// person, agent, repository, and message, so no ID of them crosses, and it
// checks each answer itself (`decisions/service.ts`).
import type {
  AgentRunListItem,
  ChatMessage,
  Decision,
  MessageId,
} from "@mymandev/protocol";
import { EVENT_CHANNELS, INVOKE_CHANNELS } from "../shared/ipc-channels.ts";
import {
  DECISION_LIMITS,
  type DecisionStatusView,
  type DecisionsView,
  type DecisionView,
} from "../shared/ipc-contract.ts";
import { numberedNames } from "../shared/numbered-names.ts";
import type { AccountService } from "./account.ts";
import type {
  AgentActivityService,
  AgentActivityState,
} from "./agents/service.ts";
import {
  type ChatService,
  type ChatState,
  UNKNOWN_AGENT_NAME,
} from "./chat/service.ts";
import { decisionAccess } from "./decisions/answer.ts";
import type {
  DecisionService,
  DecisionServiceStatus,
  DecisionState,
} from "./decisions/service.ts";
import { pausedDevice, signedInDevice } from "./held-device.ts";
import {
  createEventPublisher,
  createInvokeHandler,
  type IpcRegistry,
} from "./ipc.ts";
import type { GrantViewer } from "./permissions/grant-actions.ts";
import type {
  ProjectRepositoryService,
  ProjectRepositoryState,
} from "./repository-links/service.ts";
import type { ScheduleTimer } from "./runtime.ts";
import type { WorkspaceService } from "./workspace/service.ts";

/**
 * The shortest time between two publishes of the decisions. A burst of
 * changes sends the latest view once at the end of it.
 */
export const DECISION_PUBLISH_INTERVAL_MS = 50;

/**
 * Each status of the service and its status in the contract. `satisfies`
 * checks the fresh literal, so the record fails to compile when the service
 * gains or loses a status.
 */
const STATUS_VIEWS = {
  no_project: "no_project",
  loading: "loading",
  ready: "ready",
  unavailable: "unavailable",
} satisfies Record<DecisionServiceStatus, DecisionStatusView>;
Object.freeze(STATUS_VIEWS);

/** `text`, cut to `maxLength` characters (code points), as zod counts them. */
function cut(text: string, maxLength: number): string {
  // A string of at most `maxLength` UTF-16 code units has at most as many
  // code points, so only a longer one is counted.
  if (text.length <= maxLength) {
    return text;
  }
  const characters = Array.from(text);
  return characters.length > maxLength
    ? characters.slice(0, maxLength).join("")
    : text;
}

/** What the view takes from the other services, each for the open project. */
export interface DecisionViewSources {
  readonly agents: Pick<
    AgentActivityState,
    "projectId" | "agents" | "unfinishedRuns" | "finishedRuns"
  >;
  readonly chat: Pick<ChatState, "projectId" | "messages">;
  readonly repositories: Pick<
    ProjectRepositoryState,
    "projectId" | "repositories"
  >;
  readonly viewer: GrantViewer;
  readonly memberName: WorkspaceService["memberName"];
  readonly authorName: ChatService["authorName"];
}

type DecisionsContent = Omit<DecisionsView, "revision">;

/**
 * What the view of `state` shows, without its revision. Each decision's
 * agent, people, repository, and message are resolved to names and a text
 * from what `sources` hold of the same project; a repository or a message
 * that they do not hold is null. The lists keep the service's order. They
 * stay within the counts of `DECISION_LIMITS` and its budget of texts, taken
 * by the open decisions that this device may answer first, then the other
 * open ones, then the closed ones; nothing after the first one that does not
 * fit is shown, and the counts say how many are left out. `waitingForMe`
 * counts every open decision that this device may answer, shown or not.
 */
export function decisionsContent(
  state: DecisionState,
  sources: DecisionViewSources,
): DecisionsContent {
  const { viewer, memberName, authorName } = sources;
  const ofProject = (source: { readonly projectId: string | null }) =>
    source.projectId === state.projectId;
  const activity = ofProject(sources.agents) ? sources.agents : null;
  const agents = activity?.agents ?? [];
  // Every own agent counts, as in the renderer's `ownAgentLabels`, so that
  // one number means the same agent on every screen.
  const ownLabels = numberedNames(
    viewer.ownMemberId === null
      ? []
      : agents.filter((agent) => agent.ownerMemberId === viewer.ownMemberId),
  );
  const runs = new Map<string, AgentRunListItem>();
  for (const run of [
    ...(activity?.unfinishedRuns ?? []),
    ...(activity?.finishedRuns ?? []),
  ]) {
    runs.set(run.id, run);
  }
  const messages = new Map<MessageId, ChatMessage>();
  if (state.open.length + state.closed.length > 0 && ofProject(sources.chat)) {
    for (const message of sources.chat.messages) {
      messages.set(message.id, message);
    }
  }
  const repositories = ofProject(sources.repositories)
    ? sources.repositories.repositories
    : [];

  function messageOf(
    run: AgentRunListItem | undefined,
  ): DecisionView["message"] {
    const message =
      run?.inputMessageId === undefined || run.inputMessageId === null
        ? undefined
        : messages.get(run.inputMessageId);
    if (message === undefined) {
      return null;
    }
    const text = cut(message.body, DECISION_LIMITS.messageText);
    return Object.freeze({
      authorName: cut(authorName(message.author), DECISION_LIMITS.personName),
      text,
      cut: text !== message.body,
    });
  }

  function viewOf(decision: Decision): DecisionView {
    const run = runs.get(decision.runId);
    const agent = agents.find(({ id }) => id === decision.agentId);
    const repository =
      run === undefined || run.repositoryId === null
        ? undefined
        : repositories.find((entry) => entry.repositoryId === run.repositoryId);
    const { ownedByMe, refusal } = decisionAccess(decision, agents, viewer);
    const { answer } = decision;
    const agentName = cut(
      agent?.name ?? UNKNOWN_AGENT_NAME,
      DECISION_LIMITS.agentName,
    );
    return Object.freeze({
      id: decision.id,
      state: decision.state,
      question: decision.question,
      choices: Object.freeze([...decision.choices]),
      createdAt: decision.createdAt,
      expiresAt: decision.expiresAt,
      closedAt: decision.closedAt,
      agentName,
      agentLabel: cut(
        ownLabels.get(decision.agentId) ?? agentName,
        DECISION_LIMITS.agentLabel,
      ),
      agentOwnedByMe: ownedByMe,
      answererName: cut(
        memberName(decision.answererMemberId),
        DECISION_LIMITS.personName,
      ),
      answerableHere: decision.state === "open" && refusal === null,
      repositoryName:
        repository === undefined
          ? null
          : cut(repository.name, DECISION_LIMITS.repositoryName),
      message: messageOf(run),
      answer:
        answer === null
          ? null
          : Object.freeze({
              authorName: cut(
                memberName(answer.memberId),
                DECISION_LIMITS.personName,
              ),
              text: answer.body,
              answeredAt: answer.answeredAt,
            }),
    });
  }

  const open = state.open.map(viewOf);
  const closed = state.closed.map(viewOf);
  const shown = new Set<DecisionView>();
  let room = DECISION_LIMITS.text;
  /** Shows the first ones that fit, at most `most`; false once one did not. */
  function show(views: readonly DecisionView[], most: number): boolean {
    for (const view of views.slice(0, most)) {
      const length =
        view.question.length +
        view.choices.reduce((sum, choice) => sum + choice.length, 0) +
        (view.message?.text.length ?? 0) +
        (view.answer?.text.length ?? 0);
      if (length > room) {
        return false;
      }
      room -= length;
      shown.add(view);
    }
    return true;
  }
  const mine = open.filter((view) => view.answerableHere);
  const others = open.filter((view) => !view.answerableHere);
  if (
    show(mine, DECISION_LIMITS.open) &&
    show(others, DECISION_LIMITS.open - shown.size)
  ) {
    show(closed, DECISION_LIMITS.closed);
  }
  const openDecisions = open.filter((view) => shown.has(view));
  const closedDecisions = closed.filter((view) => shown.has(view));
  const fields = {
    workspaceId: state.workspaceId,
    projectId: state.projectId,
    openDecisions: Object.freeze(openDecisions),
    moreOpenDecisions: open.length - openDecisions.length,
    closedDecisions: Object.freeze(closedDecisions),
    moreClosedDecisions: closed.length - closedDecisions.length,
    waitingForMe: mine.length,
  };
  const status = STATUS_VIEWS[state.status];
  if (status === "unavailable") {
    return Object.freeze({
      status,
      problem: state.problem ?? "failed",
      ...fields,
    });
  }
  return Object.freeze({ status, ...fields });
}

function scheduleWithSetTimeout(
  callback: () => void,
  delayMs: number,
): () => void {
  const handle = setTimeout(callback, delayMs);
  return () => clearTimeout(handle);
}

type Followed<S extends { state: unknown; onChange: unknown }> = Pick<
  S,
  "state" | "onChange"
>;

export interface DecisionIpcOptions {
  readonly decisions: Pick<DecisionService, "state" | "onChange" | "answer">;
  /** The agents and runs of the open project. */
  readonly agents: Followed<AgentActivityService>;
  /** The names of the people, and the account's own person. */
  readonly workspaces: Pick<
    WorkspaceService,
    "memberName" | "ownMemberId" | "onChange"
  >;
  /** The messages that started the runs. */
  readonly chat: Followed<ChatService> & Pick<ChatService, "authorName">;
  /** The names of the runs' repositories. */
  readonly repositories: Followed<ProjectRepositoryService>;
  /** The signed-in device, for whether it hosts an agent. */
  readonly account: Pick<AccountService, "status" | "onStatusChange">;
  /** Defaults to `setTimeout`. */
  readonly scheduleTimer?: ScheduleTimer;
  /**
   * Receives fixed messages; defaults to `console.error`. The error itself
   * is left out, because it could hold a text of a decision.
   */
  readonly onError?: (message: string) => void;
}

export interface DecisionIpc {
  /** Stops listening and cancels a publish that waits, for the quit. */
  readonly close: () => void;
}

/**
 * Registers the handlers of the decision channels and sends the open
 * project's decisions to the frames that subscribed. Every handler checks
 * the sender and the arguments first (`createInvokeHandler`) and answers
 * with a value parsed by the contract.
 *
 * A change of any of the services builds the view again after
 * `DECISION_PUBLISH_INTERVAL_MS`, so at most one goes out in each interval
 * and the last change of a burst is always seen. Most of those changes, for
 * example a new chat message, leave the decisions as they were: only a view
 * that differs raises the revision and is sent. Call it before the first
 * window loads.
 */
export function registerDecisionIpc(
  ipc: IpcRegistry,
  appUrl: string,
  options: DecisionIpcOptions,
): DecisionIpc {
  const { decisions, agents, workspaces, chat, repositories, account } =
    options;
  const schedule = options.scheduleTimer ?? scheduleWithSetTimeout;
  const onError =
    options.onError ?? ((message: string) => console.error(message));
  const publisher = createEventPublisher(
    EVENT_CHANNELS.decisionStateChanged,
    appUrl,
  );

  function content(): DecisionsContent {
    const state = decisions.state();
    const status = account.status();
    return decisionsContent(state, {
      agents: agents.state(),
      chat: chat.state(),
      repositories: repositories.state(),
      viewer: {
        ownMemberId:
          state.workspaceId === null
            ? null
            : workspaces.ownMemberId(state.workspaceId),
        // The decisions stay while the device is paused, so its agents are
        // hosted where they were.
        deviceId: signedInDevice(status) ?? pausedDevice(status),
      },
      memberName: workspaces.memberName,
      authorName: chat.authorName,
    });
  }

  let closed = false;
  let latest = content();
  let latestKey = JSON.stringify(latest);
  let revision = 0;
  let publishedRevision = 0;
  let cancelPublish: (() => void) | null = null;

  /** The current view, with a new revision when it differs from the last one. */
  function view(): DecisionsView {
    const next = content();
    const key = JSON.stringify(next);
    if (key !== latestKey) {
      latest = next;
      latestKey = key;
      revision += 1;
    }
    return Object.freeze({ ...latest, revision }) as DecisionsView;
  }

  function publish(): void {
    cancelPublish = null;
    if (closed) {
      return;
    }
    try {
      const current = view();
      if (current.revision !== publishedRevision) {
        publishedRevision = current.revision;
        publisher.publish(current);
      }
    } catch {
      onError("Sending the decisions failed.");
    }
  }

  function changed(): void {
    if (!closed) {
      cancelPublish ??= schedule(publish, DECISION_PUBLISH_INTERVAL_MS);
    }
  }

  ipc.handle(
    INVOKE_CHANNELS.getDecisionState,
    createInvokeHandler(INVOKE_CHANNELS.getDecisionState, appUrl, () => view()),
  );
  ipc.handle(
    INVOKE_CHANNELS.subscribeDecisionState,
    createInvokeHandler(
      INVOKE_CHANNELS.subscribeDecisionState,
      appUrl,
      (event) => {
        publisher.add(event.sender);
        return view();
      },
    ),
  );
  ipc.handle(
    INVOKE_CHANNELS.answerDecision,
    createInvokeHandler(
      INVOKE_CHANNELS.answerDecision,
      appUrl,
      (_event, [projectId, decisionId, text]) =>
        decisions.answer(projectId, decisionId, text),
    ),
  );
  const removers = [
    decisions.onChange(changed),
    agents.onChange(changed),
    workspaces.onChange(changed),
    chat.onChange(changed),
    repositories.onChange(changed),
    account.onStatusChange(changed),
  ];

  return Object.freeze({
    close: () => {
      if (closed) {
        return;
      }
      closed = true;
      for (const remove of removers) {
        remove();
      }
      cancelPublish?.();
      cancelPublish = null;
    },
  });
}
