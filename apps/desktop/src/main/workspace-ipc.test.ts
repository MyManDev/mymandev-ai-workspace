import {
  decodeServerMessage,
  LIMITS,
  MAX_ANSWER_LIST_ITEMS,
  newUuidV7,
  ProjectIdSchema,
  WorkspaceIdSchema,
  type MemberId,
  type ProjectId,
  type RunId,
  type WorkspaceId,
} from "@mymandev/protocol";
import { EventEmitter } from "node:events";
import { expect, test } from "vitest";
import { EVENT_CHANNELS, INVOKE_CHANNELS } from "../shared/ipc-channels.ts";
import {
  MAX_WAITING_CHAT_MESSAGES,
  ProtocolIdSchema,
  WORKSPACE_LIMITS,
  WORKSPACE_PROBLEMS,
  WORKSPACE_STATUSES,
  WorkspaceViewSchema,
  type AccountStatus,
} from "../shared/ipc-contract.ts";
import {
  WORKSPACE_READ_FAILURES,
  type WorkspaceReadResult,
} from "./api-reads.ts";
import { APP_ENTRY_URL } from "./app-protocol.ts";
import { MAX_PENDING_CHAT_MESSAGES } from "./chat/timeline.ts";
import type {
  ChatSwitchOptions,
  ChatSwitchResult,
  WaitingChatMessages,
} from "./chat/service.ts";
import type { ServerMessage } from "./connection/client.ts";
import type {
  IpcFrame,
  IpcInvokeEvent,
  IpcInvokeListener,
  StatusReceiver,
} from "./ipc.ts";
import {
  createWorkspaceService,
  type ProjectSummary,
  type WorkspaceAccount,
  type WorkspaceConnection,
  type WorkspaceServiceStatus,
  type WorkspaceService,
  type WorkspaceState,
  type WorkspaceSummary,
} from "./workspace/service.ts";
import {
  askBeforeClosingWithWaitingMessages,
  CLOSE_WITH_WAITING_CONFIRMATION,
  closeProjectWithPage,
  closeWithWaitingConfirmed,
  closeWithWaitingTexts,
  confirmInWindow,
  createWorkspaceActions,
  followQuitRequests,
  LEAVE_WORKSPACE_CONFIRMATION,
  leaveWorkspaceConfirmed,
  leaveWorkspaceTexts,
  NAVIGATION_ABORTED,
  registerWorkspaceIpc,
  WORKSPACE_SWITCH_BUDGET,
  WORKSPACE_SWITCH_WINDOW_MS,
  workspaceView,
  type ClosingWindow,
  type WorkspaceLeaving,
  type WorkspaceLeavingQuestion,
  type WorkspacePageWindow,
  type WorkspaceSwitcher,
} from "./workspace-ipc.ts";

const DEV_URL = "http://localhost:5173/";

const WORKSPACE_ID = "019a5b2c-3d4e-7f60-8a1b-2c3d4e5f6a7b" as WorkspaceId;
const OTHER_WORKSPACE_ID =
  "019a5b2c-3d4e-7f61-8a1b-2c3d4e5f6a7b" as WorkspaceId;
const PROJECT_ID = "019a5b2c-3d4e-7f60-9a1b-2c3d4e5f6a7c" as ProjectId;
const MEMBER_ID = "019a5b2c-3d4e-7f60-aa1b-2c3d4e5f6a7d" as MemberId;

const STATE: WorkspaceState = Object.freeze({
  revision: 2,
  status: "ready",
  workspaces: Object.freeze([
    Object.freeze({ id: WORKSPACE_ID, name: "Team" }),
    Object.freeze({ id: OTHER_WORKSPACE_ID, name: "Other team" }),
  ]),
  selectedWorkspaceId: WORKSPACE_ID,
  projects: Object.freeze([
    Object.freeze({
      id: PROJECT_ID,
      name: "Desktop",
      createdByMemberId: MEMBER_ID,
    }),
  ]),
  openProjectId: PROJECT_ID,
});

const VIEW = {
  revision: 2,
  status: "ready",
  workspaces: [
    { id: WORKSPACE_ID, name: "Team" },
    { id: OTHER_WORKSPACE_ID, name: "Other team" },
  ],
  selectedWorkspaceId: WORKSPACE_ID,
  projects: [{ id: PROJECT_ID, name: "Desktop" }],
  openProjectId: PROJECT_ID,
};

/** IDs that are not a lowercase UUIDv7, and values that are not strings. */
const NOT_PROTOCOL_IDS: readonly unknown[] = [
  "",
  "workspace",
  // A UUID of version 4, and of version 7 with a wrong variant.
  "0b9e2f7c-5d0a-4c8e-9f3b-2a1d6e4c8b70",
  "019a5b2c-3d4e-7f60-ca1b-2c3d4e5f6a7b",
  WORKSPACE_ID.toUpperCase(),
  `${WORKSPACE_ID} `,
  `${WORKSPACE_ID}\n`,
  WORKSPACE_ID.replaceAll("-", ""),
  `${WORKSPACE_ID}${"0".repeat(100_000)}`,
  "x".repeat(1_000_000),
  1,
  0n,
  true,
  {},
  { id: WORKSPACE_ID },
  [WORKSPACE_ID],
  undefined,
];

function frame(url: string, parent: IpcFrame | null = null): IpcFrame {
  return { url, parent, detached: false, isDestroyed: () => false };
}

function receiver(url: string = DEV_URL) {
  const sent: unknown[][] = [];
  const value: StatusReceiver & { sent: unknown[][] } = {
    mainFrame: frame(url),
    sent,
    isDestroyed: () => false,
    send: (channel, ...args) => {
      sent.push([channel, ...args]);
    },
    once: () => undefined,
  };
  return value;
}

function event(
  senderFrame: IpcFrame | null,
  sender: StatusReceiver = receiver(),
): IpcInvokeEvent {
  return { senderFrame, sender };
}

/**
 * A workspace service that records its calls. Like the real one, it selects
 * only a listed workspace and opens only a project of the selected one, and
 * it tells its listeners of every change.
 */
function fakeService(initial: WorkspaceState = STATE) {
  let state = initial;
  const calls: { method: string; args: unknown[] }[] = [];
  const listeners: ((state: WorkspaceState) => void)[] = [];
  const change = (next: Partial<WorkspaceState>) => {
    state = Object.freeze({ ...state, ...next, revision: state.revision + 1 });
    for (const listener of listeners) {
      listener(state);
    }
  };
  return {
    calls,
    current: () => state,
    change,
    emit: (next: unknown) => {
      for (const listener of listeners) {
        listener(next as WorkspaceState);
      }
    },
    service: {
      state: () => {
        calls.push({ method: "state", args: [] });
        return state;
      },
      onChange: (listener: (state: WorkspaceState) => void) => {
        listeners.push(listener);
        return () => undefined;
      },
      select: (workspaceId: WorkspaceId) => {
        calls.push({ method: "select", args: [workspaceId] });
        if (!state.workspaces.some(({ id }) => id === workspaceId)) {
          return false;
        }
        if (workspaceId !== state.selectedWorkspaceId) {
          change({
            selectedWorkspaceId: workspaceId,
            projects: Object.freeze([]),
            openProjectId: null,
          });
        }
        return true;
      },
      selectedWorkspaceId: () => state.selectedWorkspaceId,
      openProject: (projectId: ProjectId | null) => {
        calls.push({ method: "openProject", args: [projectId] });
        if (
          projectId !== null &&
          !state.projects.some(({ id }) => id === projectId)
        ) {
          return false;
        }
        if (projectId !== state.openProjectId) {
          change({ openProjectId: projectId });
        }
        return true;
      },
    },
  };
}

type SwitchedService = Pick<
  WorkspaceService,
  "state" | "onChange" | "selectedWorkspaceId" | "select" | "openProject"
>;

/**
 * The chat service's switch wrappers while no chat message waits: they
 * switch through the service at once, as the chat service then does.
 */
function directSwitcher(
  service: Pick<WorkspaceService, "select" | "openProject">,
): WorkspaceSwitcher {
  return {
    selectWorkspace: (workspaceId) =>
      service.select(workspaceId) ? { kind: "switched" } : { kind: "refused" },
    switchProject: (projectId) =>
      service.openProject(projectId)
        ? { kind: "switched" }
        : { kind: "refused" },
  };
}

/** No run is at work, so nobody is asked before a switch. */
const NOT_AT_WORK: WorkspaceLeavingQuestion = {
  runsAtWork: () => [],
  waitingMessages: () => ({ count: 0, mayBeStoredCount: 0 }),
  accountStatus: () => {
    throw new Error("The account was read without a run at work.");
  },
  confirm: () => {
    throw new Error("The person was asked without a run at work.");
  },
};

function register(
  fake: { readonly service: SwitchedService },
  appUrl: string = DEV_URL,
  now?: () => number,
  switcher: WorkspaceSwitcher = directSwitcher(fake.service),
  leaving: WorkspaceLeavingQuestion = NOT_AT_WORK,
) {
  const handlers = new Map<string, IpcInvokeListener>();
  const errors: string[] = [];
  registerWorkspaceIpc(
    { handle: (channel, listener) => handlers.set(channel, listener) },
    appUrl,
    fake.service,
    switcher,
    leaving,
    (message) => errors.push(message),
    now,
  );
  const call = (channel: string, ...args: unknown[]) => {
    const handler = handlers.get(channel);
    if (handler === undefined) {
      throw new Error(`No handler for ${channel}.`);
    }
    return handler(event(frame(appUrl)), ...args);
  };
  return { handlers, errors, call };
}

/**
 * The workspace channels of this module. The two creates share the prefix,
 * and `creation-ipc.ts` registers them; the copy of the workspace ID shares
 * it too, and `workspace-id-ipc.ts` registers it.
 */
const WORKSPACE_CHANNELS = Object.values(INVOKE_CHANNELS).filter(
  (channel) =>
    channel.startsWith("workspaces:") &&
    channel !== INVOKE_CHANNELS.createWorkspace &&
    channel !== INVOKE_CHANNELS.createProject &&
    channel !== INVOKE_CHANNELS.copyWorkspaceId,
);

test("the workspace channels are registered, and nothing else", () => {
  const { handlers } = register(fakeService());

  expect(WORKSPACE_CHANNELS).toHaveLength(4);
  expect([...handlers.keys()].sort()).toEqual([...WORKSPACE_CHANNELS].sort());
});

test("the limits, the problems, and the statuses match the protocol and the service", () => {
  expect(WORKSPACE_LIMITS.workspaces).toBe(MAX_ANSWER_LIST_ITEMS);
  expect(WORKSPACE_LIMITS.projects).toBe(MAX_ANSWER_LIST_ITEMS);
  expect(WORKSPACE_LIMITS.name).toBe(LIMITS.name);
  expect(WORKSPACE_PROBLEMS).toEqual(WORKSPACE_READ_FAILURES);
  const serviceStatuses = {
    signed_out: true,
    loading: true,
    ready: true,
    unavailable: true,
  } satisfies Record<WorkspaceServiceStatus, true>;
  expect([...WORKSPACE_STATUSES].sort()).toEqual(
    Object.keys(serviceStatuses).sort(),
  );
});

test("the contract's ID schema accepts exactly what the protocol's ID schemas accept", () => {
  const samples: unknown[] = [
    ...NOT_PROTOCOL_IDS,
    WORKSPACE_ID,
    PROJECT_ID,
    "00000000-0000-7000-8000-000000000000",
    "ffffffff-ffff-7fff-bfff-ffffffffffff",
    "ffffffff-ffff-6fff-bfff-ffffffffffff",
    "ffffffff-ffff-7fff-7fff-ffffffffffff",
    ...Array.from({ length: 50 }, () => newUuidV7()),
  ];
  for (const sample of samples) {
    const local = ProtocolIdSchema.safeParse(sample).success;
    expect(WorkspaceIdSchema.safeParse(sample).success, String(sample)).toBe(
      local,
    );
    expect(ProjectIdSchema.safeParse(sample).success, String(sample)).toBe(
      local,
    );
  }
});

test("every handler refuses a foreign sender, before the service is asked", () => {
  const fake = fakeService();
  const { handlers } = register(fake, APP_ENTRY_URL);
  const validArguments: Record<string, unknown[]> = {
    [INVOKE_CHANNELS.selectWorkspace]: [WORKSPACE_ID],
    [INVOKE_CHANNELS.openProject]: [PROJECT_ID],
  };
  for (const [channel, handler] of handlers) {
    for (const sender of [
      null,
      frame("https://example.invalid/"),
      frame(APP_ENTRY_URL, frame(APP_ENTRY_URL)),
      frame(DEV_URL),
      { ...frame(APP_ENTRY_URL), detached: true },
    ]) {
      expect(
        () => handler(event(sender), ...(validArguments[channel] ?? [])),
        channel,
      ).toThrow(
        `The call on ${channel} was refused: the sender is not the application.`,
      );
    }
  }
  expect(fake.calls).toEqual([]);
});

test("the state channels refuse any argument, before the service is asked", () => {
  const fake = fakeService();
  const { call } = register(fake);
  for (const channel of [
    INVOKE_CHANNELS.getWorkspaceState,
    INVOKE_CHANNELS.subscribeWorkspaceState,
  ]) {
    for (const args of [[undefined], [WORKSPACE_ID], [{}, 1]]) {
      expect(() => call(channel, ...args), channel).toThrow(
        `The call on ${channel} was refused: the arguments do not match the contract.`,
      );
    }
  }
  expect(fake.calls).toEqual([]);
});

test("select refuses an ID that is not a lowercase UUIDv7, a wrong type, a missing or an extra argument, before the service is asked", () => {
  const fake = fakeService();
  const { call } = register(fake);
  const channel = INVOKE_CHANNELS.selectWorkspace;
  const refused = `The call on ${channel} was refused: the arguments do not match the contract.`;

  for (const value of NOT_PROTOCOL_IDS) {
    expect(() => call(channel, value), String(value)).toThrow(refused);
  }
  for (const args of [
    [],
    [null],
    [WORKSPACE_ID, WORKSPACE_ID],
    [WORKSPACE_ID, undefined],
    [WORKSPACE_ID, { force: true }],
    [WORKSPACE_ID, { discardWaiting: true, force: true }],
    [WORKSPACE_ID, { discardWaiting: "true" }],
    [WORKSPACE_ID, { discardWaiting: true }, { discardWaiting: true }],
  ]) {
    expect(() => call(channel, ...args)).toThrow(refused);
  }
  expect(fake.calls).toEqual([]);
});

test("open refuses an ID that is not a lowercase UUIDv7, a wrong type, a missing or an extra argument, before the service is asked", () => {
  const fake = fakeService();
  const { call } = register(fake);
  const channel = INVOKE_CHANNELS.openProject;
  const refused = `The call on ${channel} was refused: the arguments do not match the contract.`;

  for (const value of NOT_PROTOCOL_IDS) {
    expect(() => call(channel, value), String(value)).toThrow(refused);
  }
  for (const args of [
    [],
    [PROJECT_ID, PROJECT_ID],
    [null, null],
    [PROJECT_ID, "extra"],
    [PROJECT_ID, {}],
    [null, { discardWaiting: 1 }],
    [PROJECT_ID, { discardWaiting: true }, "extra"],
  ]) {
    expect(() => call(channel, ...args)).toThrow(refused);
  }
  expect(fake.calls).toEqual([]);
});

test("a refused call does not repeat the argument", () => {
  const { call } = register(fakeService());

  let message = "";
  try {
    call(INVOKE_CHANNELS.selectWorkspace, "secret-workspace");
  } catch (error) {
    message = String(error);
  }
  expect(message).toContain("refused");
  expect(message).not.toContain("secret");
});

test("select and open pass a valid ID to the service and answer ok or refused", () => {
  const fake = fakeService();
  const { call } = register(fake);
  const unknown = "019a5b2c-3d4e-7f62-8a1b-2c3d4e5f6a7b";

  expect(call(INVOKE_CHANNELS.openProject, null)).toEqual({ outcome: "ok" });
  expect(call(INVOKE_CHANNELS.openProject, PROJECT_ID)).toEqual({
    outcome: "ok",
  });
  expect(call(INVOKE_CHANNELS.openProject, unknown)).toEqual({
    outcome: "refused",
    reason: "not_found",
  });
  expect(call(INVOKE_CHANNELS.selectWorkspace, unknown)).toEqual({
    outcome: "refused",
    reason: "not_found",
  });
  expect(call(INVOKE_CHANNELS.selectWorkspace, OTHER_WORKSPACE_ID)).toEqual({
    outcome: "ok",
  });
  // A workspace that the list does not hold never reaches `select`.
  expect(fake.calls.filter(({ method }) => method !== "state")).toEqual([
    { method: "openProject", args: [null] },
    { method: "openProject", args: [PROJECT_ID] },
    { method: "openProject", args: [unknown] },
    { method: "select", args: [OTHER_WORKSPACE_ID] },
  ]);
  expect(fake.current().selectedWorkspaceId).toBe(OTHER_WORKSPACE_ID);
  expect(fake.current().openProjectId).toBeNull();
});

test("the actions check every ID with the protocol's ID schemas, also without the contract", () => {
  const fake = fakeService();
  const actions = createWorkspaceActions(
    fake.service,
    directSwitcher(fake.service),
    NOT_AT_WORK,
  );
  const select = actions.selectWorkspace as (value: unknown) => unknown;
  const open = actions.openProject as (value: unknown) => unknown;

  for (const value of NOT_PROTOCOL_IDS) {
    expect(select(value), String(value)).toEqual({
      outcome: "refused",
      reason: "not_found",
    });
    expect(open(value), String(value)).toEqual({
      outcome: "refused",
      reason: "not_found",
    });
  }
  expect(fake.calls).toEqual([]);

  expect(select(WORKSPACE_ID)).toEqual({ outcome: "ok" });
  expect(open(PROJECT_ID)).toEqual({ outcome: "ok" });
  expect(open(null)).toEqual({ outcome: "ok" });
  expect(fake.calls.map(({ method }) => method)).toEqual([
    "select",
    "openProject",
    "openProject",
  ]);
  expect(Object.isFrozen(actions)).toBe(true);
});

test("the state holds IDs and names only, as a frozen copy that passes the contract", () => {
  const fake = fakeService();
  const { call } = register(fake);

  expect(call(INVOKE_CHANNELS.getWorkspaceState)).toEqual(VIEW);

  const view = workspaceView(STATE);
  expect(view).toEqual(VIEW);
  expect(JSON.stringify(view)).not.toContain(MEMBER_ID);
  expect(Object.isFrozen(view)).toBe(true);
  expect(Object.isFrozen(view.workspaces)).toBe(true);
  expect(Object.isFrozen(view.projects)).toBe(true);
  for (const item of [...view.workspaces, ...view.projects]) {
    expect(Object.isFrozen(item)).toBe(true);
  }
  // A copy: no part of it is the service's object.
  expect(view.workspaces).not.toBe(STATE.workspaces);
  expect(view.workspaces[0]).not.toBe(STATE.workspaces[0]);
  expect(view.projects).not.toBe(STATE.projects);
  expect(view.projects[0]).not.toBe(STATE.projects[0]);
});

test("the state has a problem only while unavailable", () => {
  const unavailable = workspaceView(
    Object.freeze({ ...STATE, status: "unavailable", problem: "rate_limited" }),
  );
  expect(unavailable).toEqual({
    ...VIEW,
    status: "unavailable",
    problem: "rate_limited",
  });
  expect(WorkspaceViewSchema.parse(unavailable)).toEqual(unavailable);

  for (const status of ["signed_out", "loading", "ready"] as const) {
    const view = workspaceView(
      Object.freeze({ ...STATE, status, problem: "failed" }),
    );
    expect(view).toEqual({ ...VIEW, status });
    expect("problem" in view).toBe(false);
  }
});

test("at most the limit of workspaces and projects crosses, with names cut to the limit", () => {
  const workspaces: WorkspaceSummary[] = Array.from(
    { length: WORKSPACE_LIMITS.workspaces + 5 },
    () => Object.freeze({ id: newUuidV7() as WorkspaceId, name: "Team" }),
  );
  const projects: ProjectSummary[] = Array.from(
    { length: WORKSPACE_LIMITS.projects + 5 },
    () =>
      Object.freeze({
        id: newUuidV7() as ProjectId,
        name: "Project",
        createdByMemberId: MEMBER_ID,
      }),
  );
  // A name over the limit in characters, outside the Basic Multilingual
  // Plane, so that its UTF-16 length is twice the count.
  const longName = "\u{1F600}".repeat(WORKSPACE_LIMITS.name + 1);
  workspaces[0] = Object.freeze({ id: WORKSPACE_ID, name: longName });
  projects[0] = Object.freeze({
    id: PROJECT_ID,
    name: "x".repeat(WORKSPACE_LIMITS.name + 1),
    createdByMemberId: MEMBER_ID,
  });
  const fake = fakeService(Object.freeze({ ...STATE, workspaces, projects }));
  const { call } = register(fake);

  const view = WorkspaceViewSchema.parse(
    call(INVOKE_CHANNELS.getWorkspaceState),
  );
  expect(view.workspaces).toHaveLength(WORKSPACE_LIMITS.workspaces);
  expect(view.projects).toHaveLength(WORKSPACE_LIMITS.projects);
  expect(view.workspaces.map(({ id }) => id)).toEqual(
    workspaces.slice(0, WORKSPACE_LIMITS.workspaces).map(({ id }) => id),
  );
  expect(view.workspaces[0]?.name).toBe(
    "\u{1F600}".repeat(WORKSPACE_LIMITS.name),
  );
  expect(view.projects[0]?.name).toBe("x".repeat(WORKSPACE_LIMITS.name));
  expect(view.workspaces[1]?.name).toBe("Team");
});

test("a subscribed frame receives every later state, parsed by the contract", () => {
  const fake = fakeService();
  const { handlers, errors, call } = register(fake);
  const subscriber = receiver();
  const bystander = receiver();
  const subscribe = handlers.get(INVOKE_CHANNELS.subscribeWorkspaceState);
  expect(subscribe?.(event(frame(DEV_URL), subscriber))).toEqual(VIEW);
  expect(call(INVOKE_CHANNELS.getWorkspaceState)).toEqual(VIEW);

  expect(call(INVOKE_CHANNELS.openProject, null)).toEqual({ outcome: "ok" });
  expect(subscriber.sent).toEqual([
    [
      EVENT_CHANNELS.workspaceStateChanged,
      { ...VIEW, revision: 3, openProjectId: null },
    ],
  ]);
  expect(bystander.sent).toEqual([]);

  // A state that the contract refuses is reported, not sent.
  fake.emit({ ...STATE, revision: 4, selectedWorkspaceId: "workspace" });
  expect(subscriber.sent).toHaveLength(1);
  expect(errors).toEqual(["Sending the workspace state failed."]);
});

test("a refused close of the open project answers refused, through IPC and the actions", () => {
  const calls: unknown[] = [];
  const stub = {
    ...fakeService().service,
    openProject: (projectId: ProjectId | null) => {
      calls.push(projectId);
      return false;
    },
  };

  expect(
    createWorkspaceActions(stub, directSwitcher(stub), NOT_AT_WORK).openProject(
      null,
    ),
  ).toEqual(NOT_FOUND);
  const { call } = register({ service: stub });
  expect(call(INVOKE_CHANNELS.openProject, null)).toEqual(NOT_FOUND);
  expect(calls).toEqual([null, null]);
});

const NOT_FOUND = { outcome: "refused", reason: "not_found" };
const TOO_SOON = { outcome: "refused", reason: "too_soon" };

const SIGNED_IN = Object.freeze({
  revision: 1,
  account: Object.freeze({
    kind: "signed_in",
    login: "octocat",
    displayName: "Octo Cat",
    deviceId: "019a5b2c-3d4e-7f60-8a1b-2c3d4e5f6a70",
    signInExpiresAt: "2026-12-02T10:00:00.000Z",
  }),
  signIn: Object.freeze({ kind: "idle" }),
  lastOutcome: null,
  deviceKey: "ready",
  replacementPending: false,
  apiOrigin: "set",
  device: "signed_in",
}) satisfies AccountStatus;

/**
 * The real workspace service with a signed-in device, a connected client
 * that counts its subscriptions and passes on the frames that `receive`
 * gets, and a list of two workspaces. The reloads of a selected workspace
 * never answer.
 */
async function realService() {
  const subscribed: WorkspaceId[] = [];
  const unsubscribed: WorkspaceId[] = [];
  const messageListeners = new Set<(message: ServerMessage) => void>();
  const account: WorkspaceAccount = {
    status: () => SIGNED_IN,
    onStatusChange: () => () => undefined,
    onReadsResumed: () => () => undefined,
    readWorkspaceData: ((name: string) =>
      name === "listWorkspaces"
        ? Promise.resolve({
            ok: true,
            value: {
              workspaces: [WORKSPACE_ID, OTHER_WORKSPACE_ID].map((id) => ({
                workspace: { id, name: "Team" },
                member: { id: MEMBER_ID },
              })),
            },
          } as WorkspaceReadResult<unknown>)
        : new Promise(
            () => undefined,
          )) as WorkspaceAccount["readWorkspaceData"],
  };
  const connection: WorkspaceConnection = {
    status: () => ({ state: "connected", revision: 1 }),
    onStatusChange: () => () => undefined,
    onMessage: (listener) => {
      messageListeners.add(listener);
      return () => messageListeners.delete(listener);
    },
    subscribeWorkspace: (workspaceId) => {
      subscribed.push(workspaceId);
    },
    unsubscribeWorkspace: (workspaceId) => {
      unsubscribed.push(workspaceId);
    },
  } as WorkspaceConnection;
  const service = createWorkspaceService({ account, connection });
  for (let index = 0; index < 5; index += 1) {
    await Promise.resolve();
  }
  /** A server frame, decoded as the connection client receives it. */
  const receive = (input: Record<string, unknown>) => {
    const decoded = decodeServerMessage({ protocolVersion: 0, ...input });
    if (!decoded.ok || decoded.kind !== "frame") {
      throw new Error("The test frame does not decode");
    }
    for (const listener of [...messageListeners]) {
      listener({ kind: "frame", frame: decoded.frame });
    }
  };
  return { service, subscribed, unsubscribed, receive };
}

test("a presence frame does not republish the workspace state, so a message that waits for the next state stays (#29)", async () => {
  const OTHER_MEMBER_ID = "019a5b2c-3d4e-7f60-aa1b-2c3d4e5f6a7e" as MemberId;
  const { service, receive } = await realService();
  const { handlers } = register({ service });
  const subscriber = receiver();
  handlers.get(INVOKE_CHANNELS.subscribeWorkspaceState)?.(
    event(frame(DEV_URL), subscriber),
  );
  const workspaceId = service.selectedWorkspaceId();
  receive({
    type: "workspace.subscribed",
    workspaceId,
    onlineMemberIds: [MEMBER_ID],
  });
  const sent = subscriber.sent.length;
  const revision = service.state().revision;

  for (const [memberId, status] of [
    [OTHER_MEMBER_ID, "online"],
    [MEMBER_ID, "offline"],
    [MEMBER_ID, "online"],
    [OTHER_MEMBER_ID, "offline"],
  ] as const) {
    receive({ type: "presence.changed", workspaceId, memberId, status });
  }
  expect(service.onlineMemberIds()).toEqual([MEMBER_ID]);
  // The renderer ends such a message at the next revision of the state
  // (`workspace-view.ts`), and no state went out.
  expect(service.state().revision).toBe(revision);
  expect(subscriber.sent).toHaveLength(sent);
  // A change of the state still goes out.
  expect(
    service.select(
      workspaceId === WORKSPACE_ID ? OTHER_WORKSPACE_ID : WORKSPACE_ID,
    ),
  ).toBe(true);
  expect(subscriber.sent).toHaveLength(sent + 1);
  service.close();
});

test("a loop of alternating selects reaches the connection only within the budget, and works again after the window", async () => {
  const { service, subscribed, unsubscribed } = await realService();
  expect(service.state().status).toBe("loading");
  expect(subscribed).toEqual([WORKSPACE_ID]);
  let clock = 1_000;
  const { call } = register({ service }, DEV_URL, () => clock);

  const answers: unknown[] = [];
  for (let index = 0; index < 1_000; index += 1) {
    clock += 1;
    answers.push(
      call(
        INVOKE_CHANNELS.selectWorkspace,
        index % 2 === 0 ? OTHER_WORKSPACE_ID : WORKSPACE_ID,
      ),
    );
  }
  expect(answers.slice(0, WORKSPACE_SWITCH_BUDGET)).toEqual(
    Array.from({ length: WORKSPACE_SWITCH_BUDGET }, () => ({ outcome: "ok" })),
  );
  // Beyond the budget, every switch is refused; every other call asks for
  // the workspace that is selected already, which stays free.
  expect(answers.slice(WORKSPACE_SWITCH_BUDGET)).toEqual(
    Array.from({ length: 1_000 - WORKSPACE_SWITCH_BUDGET }, (_, index) =>
      index % 2 === 0 ? TOO_SOON : { outcome: "ok" },
    ),
  );
  expect(subscribed).toHaveLength(1 + WORKSPACE_SWITCH_BUDGET);
  expect(unsubscribed).toHaveLength(WORKSPACE_SWITCH_BUDGET);

  // Selecting the selected workspace stays free and sends nothing.
  const selected = service.selectedWorkspaceId();
  expect(selected).not.toBeNull();
  expect(call(INVOKE_CHANNELS.selectWorkspace, selected)).toEqual({
    outcome: "ok",
  });
  expect(subscribed).toHaveLength(1 + WORKSPACE_SWITCH_BUDGET);

  // Once the window has passed for the first switch, one more switch passes.
  clock = 1_000 + 1 + WORKSPACE_SWITCH_WINDOW_MS;
  const other = selected === WORKSPACE_ID ? OTHER_WORKSPACE_ID : WORKSPACE_ID;
  expect(call(INVOKE_CHANNELS.selectWorkspace, other)).toEqual({
    outcome: "ok",
  });
  expect(service.selectedWorkspaceId()).toBe(other);
  expect(subscribed).toHaveLength(2 + WORKSPACE_SWITCH_BUDGET);
  expect(call(INVOKE_CHANNELS.selectWorkspace, selected)).toEqual(TOO_SOON);
  // With the budget used up, a workspace that the list does not hold is
  // still refused as not found.
  expect(
    call(
      INVOKE_CHANNELS.selectWorkspace,
      "019a5b2c-3d4e-7f62-8a1b-2c3d4e5f6a7b",
    ),
  ).toEqual(NOT_FOUND);
  service.close();
});

test("a refused select of an unknown workspace does not count against the budget", () => {
  const fake = fakeService();
  let clock = 0;
  const actions = createWorkspaceActions(
    fake.service,
    directSwitcher(fake.service),
    NOT_AT_WORK,
    () => clock,
  );
  const unknown = "019a5b2c-3d4e-7f62-8a1b-2c3d4e5f6a7b";

  for (let index = 0; index < WORKSPACE_SWITCH_BUDGET * 3; index += 1) {
    clock += 1;
    expect(actions.selectWorkspace(unknown)).toEqual(NOT_FOUND);
  }
  expect(actions.selectWorkspace(OTHER_WORKSPACE_ID)).toEqual({
    outcome: "ok",
  });
});

/**
 * The chat service's switch wrappers while `count` messages wait, of which
 * the server may have stored `mayBeStoredCount`: like the chat service, they
 * answer `waiting` and change nothing for a switch to another workspace or
 * project, unless `discardWaiting` drops the messages first. They record
 * every call with its options.
 */
function waitingSwitcher(
  service: Pick<
    WorkspaceService,
    "state" | "select" | "openProject" | "selectedWorkspaceId"
  >,
  count: number,
  mayBeStoredCount = 0,
) {
  let waiting = count;
  const calls: { method: string; id: string | null; options: unknown }[] = [];
  const decide = (
    unchanged: boolean,
    options: ChatSwitchOptions,
    apply: () => boolean,
  ): ChatSwitchResult => {
    if (!unchanged && waiting > 0 && !options.discardWaiting) {
      return { kind: "waiting", count: waiting, mayBeStoredCount };
    }
    if (!unchanged) {
      waiting = 0;
    }
    return apply() ? { kind: "switched" } : { kind: "refused" };
  };
  const switcher: WorkspaceSwitcher = {
    selectWorkspace: (workspaceId, options) => {
      calls.push({ method: "selectWorkspace", id: workspaceId, options });
      return decide(
        workspaceId === service.selectedWorkspaceId(),
        options,
        () => service.select(workspaceId),
      );
    },
    switchProject: (projectId, options) => {
      calls.push({ method: "switchProject", id: projectId, options });
      return decide(projectId === service.state().openProjectId, options, () =>
        service.openProject(projectId),
      );
    },
  };
  return {
    switcher,
    calls,
    waiting: () => waiting,
    /** `next` messages wait now. */
    wait: (next: number) => {
      waiting = next;
    },
  };
}

const KEEP = { discardWaiting: false };
const DISCARD = { discardWaiting: true };

test("every switch asks the chat service's wrappers, and waiting messages hold it until the person discards them", () => {
  const fake = fakeService();
  const chat = waitingSwitcher(fake.service, 3, 1);
  const { call } = register(fake, DEV_URL, undefined, chat.switcher);

  expect(call(INVOKE_CHANNELS.selectWorkspace, OTHER_WORKSPACE_ID)).toEqual({
    outcome: "waiting",
    count: 3,
    mayBeStoredCount: 1,
  });
  expect(call(INVOKE_CHANNELS.openProject, null)).toEqual({
    outcome: "waiting",
    count: 3,
    mayBeStoredCount: 1,
  });
  expect(
    call(INVOKE_CHANNELS.selectWorkspace, OTHER_WORKSPACE_ID, KEEP),
  ).toEqual({ outcome: "waiting", count: 3, mayBeStoredCount: 1 });
  // Nothing changed meanwhile, and the open project stays open.
  expect(fake.current()).toBe(STATE);
  // Asking for the open project or the selected workspace is no switch.
  expect(call(INVOKE_CHANNELS.openProject, PROJECT_ID)).toEqual({
    outcome: "ok",
  });
  expect(call(INVOKE_CHANNELS.selectWorkspace, WORKSPACE_ID)).toEqual({
    outcome: "ok",
  });

  expect(
    call(INVOKE_CHANNELS.selectWorkspace, OTHER_WORKSPACE_ID, DISCARD),
  ).toEqual({ outcome: "ok" });
  expect(chat.waiting()).toBe(0);
  expect(fake.current().selectedWorkspaceId).toBe(OTHER_WORKSPACE_ID);
  expect(chat.calls).toEqual([
    { method: "selectWorkspace", id: OTHER_WORKSPACE_ID, options: KEEP },
    { method: "switchProject", id: null, options: KEEP },
    { method: "selectWorkspace", id: OTHER_WORKSPACE_ID, options: KEEP },
    { method: "switchProject", id: PROJECT_ID, options: KEEP },
    { method: "selectWorkspace", id: WORKSPACE_ID, options: KEEP },
    { method: "selectWorkspace", id: OTHER_WORKSPACE_ID, options: DISCARD },
  ]);
  // The options that reach the wrappers are the actions' own frozen ones.
  for (const { options } of chat.calls) {
    expect(Object.isFrozen(options)).toBe(true);
  }
  // The service is asked only through the wrappers.
  expect(fake.calls.filter(({ method }) => method !== "state")).toEqual([
    { method: "openProject", args: [PROJECT_ID] },
    { method: "select", args: [WORKSPACE_ID] },
    { method: "select", args: [OTHER_WORKSPACE_ID] },
  ]);
});

test("open-project passes the discard option on through IPC, and keeps the messages without it", () => {
  const fake = fakeService();
  const chat = waitingSwitcher(fake.service, 2);
  const { call } = register(fake, DEV_URL, undefined, chat.switcher);

  expect(call(INVOKE_CHANNELS.openProject, null, KEEP)).toEqual({
    outcome: "waiting",
    count: 2,
    mayBeStoredCount: 0,
  });
  expect(fake.current().openProjectId).toBe(PROJECT_ID);
  expect(call(INVOKE_CHANNELS.openProject, null, DISCARD)).toEqual({
    outcome: "ok",
  });
  expect(fake.current().openProjectId).toBeNull();
  expect(chat.calls).toEqual([
    { method: "switchProject", id: null, options: KEEP },
    { method: "switchProject", id: null, options: DISCARD },
  ]);
});

test("closing the open project waits too, and goes ahead once the person discards the messages", () => {
  const fake = fakeService();
  const chat = waitingSwitcher(fake.service, MAX_PENDING_CHAT_MESSAGES);
  const actions = createWorkspaceActions(
    fake.service,
    chat.switcher,
    NOT_AT_WORK,
  );

  expect(actions.openProject(null)).toEqual({
    outcome: "waiting",
    count: MAX_PENDING_CHAT_MESSAGES,
    mayBeStoredCount: 0,
  });
  expect(fake.current().openProjectId).toBe(PROJECT_ID);
  expect(actions.openProject(null, { discardWaiting: true })).toEqual({
    outcome: "ok",
  });
  expect(fake.current().openProjectId).toBeNull();
  // An ID that the protocol refuses never reaches the wrappers.
  expect(actions.openProject("not-an-id", { discardWaiting: true })).toEqual(
    NOT_FOUND,
  );
  expect(chat.calls.map(({ options }) => options)).toEqual([KEEP, DISCARD]);
});

test("a switch beyond the budget never reaches the wrappers, so no waiting message is dropped, and a switch that waits does not count", () => {
  const fake = fakeService();
  const chat = waitingSwitcher(fake.service, 2);
  let clock = 0;
  const actions = createWorkspaceActions(
    fake.service,
    chat.switcher,
    NOT_AT_WORK,
    () => clock,
  );

  // Questions that change nothing never use the budget.
  for (let index = 0; index < WORKSPACE_SWITCH_BUDGET * 2; index += 1) {
    clock += 1;
    expect(actions.selectWorkspace(OTHER_WORKSPACE_ID)).toEqual({
      outcome: "waiting",
      count: 2,
      mayBeStoredCount: 0,
    });
  }
  // The budget is then used up by switches without waiting messages.
  expect(
    actions.selectWorkspace(OTHER_WORKSPACE_ID, { discardWaiting: true }),
  ).toEqual({ outcome: "ok" });
  for (let index = 1; index < WORKSPACE_SWITCH_BUDGET; index += 1) {
    clock += 1;
    expect(
      actions.selectWorkspace(
        index % 2 === 0 ? OTHER_WORKSPACE_ID : WORKSPACE_ID,
      ),
    ).toEqual({ outcome: "ok" });
  }
  const before = chat.calls.length;
  expect(
    actions.selectWorkspace(
      fake.current().selectedWorkspaceId === WORKSPACE_ID
        ? OTHER_WORKSPACE_ID
        : WORKSPACE_ID,
      { discardWaiting: true },
    ),
  ).toEqual(TOO_SOON);
  expect(chat.calls).toHaveLength(before);
});

test("the counts of a waiting switch are capped at the most messages that can wait, as the chat service holds them", () => {
  expect(MAX_WAITING_CHAT_MESSAGES).toBe(MAX_PENDING_CHAT_MESSAGES);
  const fake = fakeService();
  const many = {
    kind: "waiting",
    count: 1_000,
    mayBeStoredCount: 900,
  } as const;
  const actions = createWorkspaceActions(
    fake.service,
    {
      selectWorkspace: () => many,
      switchProject: () => many,
    },
    NOT_AT_WORK,
  );

  expect(actions.selectWorkspace(OTHER_WORKSPACE_ID)).toEqual({
    outcome: "waiting",
    count: MAX_WAITING_CHAT_MESSAGES,
    mayBeStoredCount: MAX_WAITING_CHAT_MESSAGES,
  });
  expect(actions.openProject(null)).toEqual({
    outcome: "waiting",
    count: MAX_WAITING_CHAT_MESSAGES,
    mayBeStoredCount: MAX_WAITING_CHAT_MESSAGES,
  });
});

const THIRD_WORKSPACE_ID =
  "019a5b2c-3d4e-7f62-8a1b-2c3d4e5f6a7b" as WorkspaceId;

/** The ID of the `n`th run of a test. */
function runId(n: number): RunId {
  return `019a5b2c-3d4e-7f70-8a1b-${n.toString(16).padStart(12, "0")}` as RunId;
}

/** The status of an account that is signed in on `deviceId`. */
function signedInOn(deviceId: string): AccountStatus {
  return { ...SIGNED_IN, account: { ...SIGNED_IN.account, deviceId } };
}

const SIGNED_OUT = {
  ...SIGNED_IN,
  account: { kind: "none" },
  device: "none",
} as unknown as AccountStatus;

/**
 * The switches of a page while the runs with the numbers `runs` are at work
 * in each workspace and `waiting` chat messages wait, with a question that
 * the test answers.
 */
function leavingHarness(
  options: {
    readonly runs?: Partial<Record<WorkspaceId, readonly number[]>>;
    readonly waiting?: number;
    readonly mayBeStored?: number;
  } = {},
) {
  const fake = fakeService({
    ...STATE,
    workspaces: [
      ...STATE.workspaces,
      { id: THIRD_WORKSPACE_ID, name: "Third team" },
    ],
  });
  const runs = new Map<WorkspaceId, readonly RunId[]>();
  const atWork = (workspaceId: WorkspaceId, ...numbers: readonly number[]) => {
    runs.set(workspaceId, numbers.map(runId));
  };
  for (const [workspaceId, numbers] of Object.entries(
    options.runs ?? { [WORKSPACE_ID]: [1] },
  )) {
    atWork(workspaceId as WorkspaceId, ...(numbers ?? []));
  }
  const chat = waitingSwitcher(
    fake.service,
    options.waiting ?? 0,
    options.mayBeStored,
  );
  const question = fakeQuestion<WorkspaceLeaving>();
  const account: { status: AccountStatus } = { status: SIGNED_IN };
  const clock = { now: 0 };
  const { call } = register(fake, DEV_URL, () => clock.now, chat.switcher, {
    runsAtWork: (workspaceId) => runs.get(workspaceId) ?? [],
    waitingMessages: () => ({
      count: chat.waiting(),
      mayBeStoredCount: options.mayBeStored ?? 0,
    }),
    accountStatus: () => account.status,
    confirm: question.confirm,
  });
  return {
    fake,
    atWork,
    chat,
    question,
    account,
    clock,
    select: (workspaceId: WorkspaceId, ...rest: unknown[]) =>
      call(INVOKE_CHANNELS.selectWorkspace, workspaceId, ...rest),
    call,
    selected: () => fake.current().selectedWorkspaceId,
    /** What each question named: the runs, and the waiting messages. */
    named: () =>
      question.asked.map(({ runs: count, waiting }) => [count, waiting.count]),
  };
}

const STAYED = { outcome: "stayed" };
const SWITCHED = { outcome: "ok" };

test("without a run at work in the selected workspace, a switch asks nobody in the main process, also with runs in another workspace", () => {
  const h = leavingHarness({ runs: { [OTHER_WORKSPACE_ID]: [1, 2] } });
  expect(h.select(OTHER_WORKSPACE_ID)).toEqual(SWITCHED);
  expect(h.question.asked).toEqual([]);

  // Waiting messages alone stay the page's question.
  const w = leavingHarness({ runs: {}, waiting: 2 });
  expect(w.select(OTHER_WORKSPACE_ID)).toEqual({
    outcome: "waiting",
    count: 2,
    mayBeStoredCount: 0,
  });
  expect(w.question.asked).toEqual([]);
});

test("with a run at work, a switch asks first: staying changes nothing, and the next switch asks again and goes ahead once the person chose it", async () => {
  const h = leavingHarness({ runs: { [WORKSPACE_ID]: [1, 2] } });
  const before = h.fake.current();
  const stay = h.select(OTHER_WORKSPACE_ID);
  expect(h.question.asked).toEqual([
    { runs: 2, waiting: { count: 0, mayBeStoredCount: 0 } },
  ]);
  // Nothing changes while the question is open.
  expect(h.fake.current()).toBe(before);
  h.question.answers[0]?.resolve(false);
  await expect(stay).resolves.toEqual(STAYED);
  expect(h.fake.current()).toBe(before);
  expect(h.chat.calls).toEqual([]);

  const go = h.select(OTHER_WORKSPACE_ID);
  h.question.answers[1]?.resolve(true);
  await expect(go).resolves.toEqual(SWITCHED);
  expect(h.question.asked).toHaveLength(2);
  expect(h.selected()).toBe(OTHER_WORKSPACE_ID);
});

test("only a switch to another listed workspace within the budget asks about runs at work; opening or closing a project does not", async () => {
  const h = leavingHarness();
  expect(h.select(WORKSPACE_ID)).toEqual(SWITCHED);
  expect(
    h.select("019a5b2c-3d4e-7f63-8a1b-2c3d4e5f6a7b" as WorkspaceId),
  ).toEqual(NOT_FOUND);
  expect(h.call(INVOKE_CHANNELS.openProject, null)).toEqual(SWITCHED);
  expect(h.call(INVOKE_CHANNELS.openProject, PROJECT_ID)).toEqual(SWITCHED);
  expect(h.question.asked).toEqual([]);

  // A choice to stay does not count against the budget.
  for (let index = 0; index < WORKSPACE_SWITCH_BUDGET + 1; index += 1) {
    const stay = h.select(OTHER_WORKSPACE_ID);
    h.question.answers.at(-1)?.resolve(false);
    await expect(stay).resolves.toEqual(STAYED);
  }
  // A switch that the person chose does.
  h.atWork(OTHER_WORKSPACE_ID, 2);
  for (let index = 0; index < WORKSPACE_SWITCH_BUDGET; index += 1) {
    const go = h.select(index % 2 === 0 ? OTHER_WORKSPACE_ID : WORKSPACE_ID);
    h.question.answers.at(-1)?.resolve(true);
    await expect(go).resolves.toEqual(SWITCHED);
  }
  const asked = h.question.asked.length;
  expect(h.select(OTHER_WORKSPACE_ID)).toEqual(TOO_SOON);
  expect(h.question.asked).toHaveLength(asked);
});

test("with a run at work and waiting messages, one question names both: staying keeps the messages, and switching discards them without the page's question", async () => {
  const h = leavingHarness({ waiting: 3, mayBeStored: 1 });
  const stay = h.select(OTHER_WORKSPACE_ID);
  expect(h.question.asked).toEqual([
    { runs: 1, waiting: { count: 3, mayBeStoredCount: 1 } },
  ]);
  h.question.answers[0]?.resolve(false);
  await expect(stay).resolves.toEqual(STAYED);
  expect(h.chat.waiting()).toBe(3);
  expect(h.selected()).toBe(WORKSPACE_ID);

  const go = h.select(OTHER_WORKSPACE_ID);
  h.question.answers[1]?.resolve(true);
  await expect(go).resolves.toEqual(SWITCHED);
  expect(h.chat.waiting()).toBe(0);
  expect(h.selected()).toBe(OTHER_WORKSPACE_ID);
  expect(h.question.asked).toHaveLength(2);
});

test("a run that began while the page asked about the messages is asked about alone, and staying keeps the messages that the person chose to discard", async () => {
  const h = leavingHarness({ waiting: 2 });
  const stay = h.select(OTHER_WORKSPACE_ID, DISCARD);
  expect(h.question.asked).toEqual([
    { runs: 1, waiting: { count: 0, mayBeStoredCount: 0 } },
  ]);
  h.question.answers[0]?.resolve(false);
  await expect(stay).resolves.toEqual(STAYED);
  expect(h.chat.waiting()).toBe(2);

  const go = h.select(OTHER_WORKSPACE_ID, DISCARD);
  h.question.answers[1]?.resolve(true);
  await expect(go).resolves.toEqual(SWITCHED);
  expect(h.chat.waiting()).toBe(0);
});

test("another select of the same workspace while the question is open gets its result, and one of another workspace stays, both without a second question", async () => {
  for (const [choice, answer, selected] of [
    [true, SWITCHED, OTHER_WORKSPACE_ID],
    [false, STAYED, WORKSPACE_ID],
  ] as const) {
    const h = leavingHarness();
    const first = h.select(OTHER_WORKSPACE_ID);
    let settled = false;
    const second = Promise.resolve(h.select(OTHER_WORKSPACE_ID)).finally(() => {
      settled = true;
    });
    expect(h.select(THIRD_WORKSPACE_ID)).toEqual(STAYED);
    await settle();
    expect(settled).toBe(false);
    expect(h.question.asked).toHaveLength(1);
    h.question.answers[0]?.resolve(choice);
    await expect(first).resolves.toEqual(answer);
    await expect(second).resolves.toEqual(answer);
    expect(h.selected()).toBe(selected);
    // One switch for both, and the next select asks again.
    expect(h.chat.calls).toHaveLength(choice ? 1 : 0);
    if (!choice) {
      void h.select(OTHER_WORKSPACE_ID);
      expect(h.question.asked).toHaveLength(2);
    }
  }

  // A refusal reaches the second select too, so the page shows it.
  const g = leavingHarness();
  const first = g.select(OTHER_WORKSPACE_ID);
  const second = g.select(OTHER_WORKSPACE_ID);
  g.fake.change({ workspaces: STATE.workspaces.slice(0, 1) });
  g.question.answers[0]?.resolve(true);
  await expect(first).resolves.toEqual(NOT_FOUND);
  await expect(second).resolves.toEqual(NOT_FOUND);
});

test("a run that ends while the question is open leaves the person's choice as it is, also when another named run is still at work", async () => {
  for (const [choice, answer, selected] of [
    [true, SWITCHED, OTHER_WORKSPACE_ID],
    [false, STAYED, WORKSPACE_ID],
  ] as const) {
    for (const left of [[], [2]]) {
      const h = leavingHarness({ runs: { [WORKSPACE_ID]: [1, 2] } });
      const switching = h.select(OTHER_WORKSPACE_ID);
      h.atWork(WORKSPACE_ID, ...left);
      h.question.answers[0]?.resolve(choice);
      await expect(switching).resolves.toEqual(answer);
      expect(h.selected()).toBe(selected);
      expect(h.question.asked).toHaveLength(1);
    }
  }
});

test("a run at work that the question did not name is asked about before the switch, also when as many runs are at work as before", async () => {
  const h = leavingHarness({ waiting: 1 });
  const go = h.select(OTHER_WORKSPACE_ID);
  // Run 1 ended, and run 2 began.
  h.atWork(WORKSPACE_ID, 2);
  h.question.answers[0]?.resolve(true);
  await settle();
  expect(h.named()).toEqual([
    [1, 1],
    [1, 1],
  ]);
  expect(h.chat.calls).toEqual([]);
  // Another one begins beside it: asked again, with the present state.
  h.atWork(WORKSPACE_ID, 2, 3);
  h.question.answers[1]?.resolve(true);
  await settle();
  expect(h.named().at(-1)).toEqual([2, 1]);
  expect(h.selected()).toBe(WORKSPACE_ID);
  // No select opens a question beside this one.
  expect(h.select(THIRD_WORKSPACE_ID)).toEqual(STAYED);
  const same = h.select(OTHER_WORKSPACE_ID);
  h.question.answers[2]?.resolve(true);
  await expect(go).resolves.toEqual(SWITCHED);
  await expect(same).resolves.toEqual(SWITCHED);
  expect(h.question.asked).toHaveLength(3);
  expect(h.selected()).toBe(OTHER_WORKSPACE_ID);

  // Staying ends the second question too.
  const g = leavingHarness({ waiting: 1 });
  const stay = g.select(OTHER_WORKSPACE_ID);
  g.atWork(WORKSPACE_ID, 1, 2);
  g.question.answers[0]?.resolve(true);
  await settle();
  g.question.answers[1]?.resolve(false);
  await expect(stay).resolves.toEqual(STAYED);
  expect(g.question.asked).toHaveLength(2);
  expect(g.chat.calls).toEqual([]);
  expect(g.chat.waiting()).toBe(1);
});

test("messages that began to wait while the question was open are not discarded unasked: a second question names them while the run is at work, and otherwise the page asks", async () => {
  for (const before of [0, 2]) {
    const h = leavingHarness({ waiting: before });
    const go = h.select(OTHER_WORKSPACE_ID);
    h.chat.wait(before + 1);
    h.question.answers[0]?.resolve(true);
    await settle();
    expect(h.named()).toEqual([
      [1, before],
      [1, before + 1],
    ]);
    expect(h.chat.calls).toEqual([]);
    h.question.answers[1]?.resolve(true);
    await expect(go).resolves.toEqual(SWITCHED);
    expect(h.chat.waiting()).toBe(0);
    expect(h.question.asked).toHaveLength(2);

    // The run ended meanwhile.
    const g = leavingHarness({ waiting: before });
    const page = g.select(OTHER_WORKSPACE_ID);
    g.chat.wait(before + 1);
    g.atWork(WORKSPACE_ID);
    g.question.answers[0]?.resolve(true);
    await expect(page).resolves.toEqual({
      outcome: "waiting",
      count: before + 1,
      mayBeStoredCount: 0,
    });
    expect(g.chat.waiting()).toBe(before + 1);
    expect(g.selected()).toBe(WORKSPACE_ID);
    expect(g.question.asked).toHaveLength(1);
  }

  // Fewer than the question named: covered by the choice.
  const f = leavingHarness({ waiting: 2 });
  const fewer = f.select(OTHER_WORKSPACE_ID);
  f.chat.wait(1);
  f.question.answers[0]?.resolve(true);
  await expect(fewer).resolves.toEqual(SWITCHED);
  expect(f.chat.waiting()).toBe(0);
  expect(f.question.asked).toHaveLength(1);
});

test("messages beyond those that the page asked about are not discarded with them, and a second question names all that wait", async () => {
  const h = leavingHarness({ waiting: 2 });
  const go = h.select(OTHER_WORKSPACE_ID, DISCARD);
  h.chat.wait(3);
  h.question.answers[0]?.resolve(true);
  await settle();
  expect(h.named()).toEqual([
    [1, 0],
    [1, 3],
  ]);
  expect(h.chat.waiting()).toBe(3);
  h.question.answers[1]?.resolve(true);
  await expect(go).resolves.toEqual(SWITCHED);
  expect(h.chat.waiting()).toBe(0);

  // Without a run at work any more, the page asks again.
  const g = leavingHarness({ waiting: 2 });
  const page = g.select(OTHER_WORKSPACE_ID, DISCARD);
  g.chat.wait(3);
  g.atWork(WORKSPACE_ID);
  g.question.answers[0]?.resolve(true);
  await expect(page).resolves.toMatchObject({ outcome: "waiting", count: 3 });
  expect(g.chat.waiting()).toBe(3);
});

test("another workspace selected while the question is open: the choice holds for the first one only, and runs at work and messages in the other are asked about", async () => {
  // Without a run at work or a message there, the switch goes ahead.
  const h = leavingHarness();
  const go = h.select(OTHER_WORKSPACE_ID);
  h.fake.service.select(THIRD_WORKSPACE_ID);
  h.question.answers[0]?.resolve(true);
  await expect(go).resolves.toEqual(SWITCHED);
  expect(h.selected()).toBe(OTHER_WORKSPACE_ID);
  expect(h.question.asked).toHaveLength(1);

  // With a run, the person is asked again, also about the messages that the
  // page or the first question named.
  for (const rest of [[], [DISCARD]]) {
    const g = leavingHarness({
      runs: { [WORKSPACE_ID]: [1], [THIRD_WORKSPACE_ID]: [2, 3, 4] },
      waiting: 1,
    });
    const again = g.select(OTHER_WORKSPACE_ID, ...rest);
    g.fake.service.select(THIRD_WORKSPACE_ID);
    g.question.answers[0]?.resolve(true);
    await settle();
    expect(g.named()).toEqual([
      [1, rest.length === 0 ? 1 : 0],
      [3, 1],
    ]);
    expect(g.selected()).toBe(THIRD_WORKSPACE_ID);
    g.question.answers[1]?.resolve(false);
    await expect(again).resolves.toEqual(STAYED);
    expect(g.selected()).toBe(THIRD_WORKSPACE_ID);
    expect(g.chat.waiting()).toBe(1);

    // With messages alone, the page asks.
    const m = leavingHarness({ waiting: 1 });
    const page = m.select(OTHER_WORKSPACE_ID, ...rest);
    m.fake.service.select(THIRD_WORKSPACE_ID);
    m.question.answers[0]?.resolve(true);
    await expect(page).resolves.toMatchObject({ outcome: "waiting", count: 1 });
    expect(m.chat.waiting()).toBe(1);
    expect(m.selected()).toBe(THIRD_WORKSPACE_ID);
    expect(m.question.asked).toHaveLength(1);
  }

  // The asked workspace itself was selected: there is nothing left to do.
  const same = leavingHarness({
    runs: { [WORKSPACE_ID]: [1], [OTHER_WORKSPACE_ID]: [2] },
  });
  const done = same.select(OTHER_WORKSPACE_ID);
  same.fake.service.select(OTHER_WORKSPACE_ID);
  same.question.answers[0]?.resolve(true);
  await expect(done).resolves.toEqual(SWITCHED);
  expect(same.question.asked).toHaveLength(1);
});

test("the choice does not outlast the account: a sign-out, or a sign-in as another account, while the question is open stays, and a pause of the account does not", async () => {
  for (const status of [
    SIGNED_OUT,
    signedInOn("019a5b2c-3d4e-7f80-8a1b-2c3d4e5f6a7b"),
  ]) {
    const h = leavingHarness();
    const out = h.select(OTHER_WORKSPACE_ID);
    // The other account may be in the same workspaces.
    h.account.status = status;
    h.question.answers[0]?.resolve(true);
    await expect(out).resolves.toEqual(STAYED);
    expect(h.chat.calls).toEqual([]);
    expect(h.question.asked).toHaveLength(1);
  }

  // The device's record cannot be read for a moment: still the same account.
  const paused = { ...SIGNED_IN, device: "unavailable" } as const;
  for (const [before, after] of [
    [SIGNED_IN, paused],
    [paused, SIGNED_IN],
  ] as const) {
    const g = leavingHarness();
    g.account.status = before;
    const go = g.select(OTHER_WORKSPACE_ID);
    g.account.status = after;
    g.question.answers[0]?.resolve(true);
    await expect(go).resolves.toEqual(SWITCHED);
  }
});

test("a workspace that left the list while the question was open is refused", async () => {
  const h = leavingHarness();
  const gone = h.select(OTHER_WORKSPACE_ID);
  h.fake.change({ workspaces: STATE.workspaces.slice(0, 1) });
  h.question.answers[0]?.resolve(true);
  await expect(gone).resolves.toEqual(NOT_FOUND);
  expect(h.selected()).toBe(WORKSPACE_ID);
});

test("a question that fails changes nothing and fails the switch, and the next switch asks again", async () => {
  const h = leavingHarness({ waiting: 1 });
  const failing = h.select(OTHER_WORKSPACE_ID);
  h.question.answers[0]?.reject(new Error("no dialog"));
  await expect(failing).rejects.toThrow("no dialog");
  expect(h.selected()).toBe(WORKSPACE_ID);
  expect(h.chat.waiting()).toBe(1);
  void h.select(OTHER_WORKSPACE_ID);
  expect(h.question.asked).toHaveLength(2);
});

test("the question before a switch offers Stay first, as the default and the cancel", () => {
  expect(LEAVE_WORKSPACE_CONFIRMATION).toEqual({
    type: "warning",
    buttons: ["Stay", "Switch workspace"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  expect(leaveWorkspaceConfirmed({ response: 0 })).toBe(false);
  expect(leaveWorkspaceConfirmed({ response: 1 })).toBe(true);
});

test("the question before a switch names the agents at work, and the waiting messages only when there are some", () => {
  expect(leaveWorkspaceTexts({ runs: 1, waiting: waitingFor(0) })).toEqual({
    title: "Agent at work",
    message:
      "An agent is at work in this workspace. Selecting another one ends its run.",
    detail:
      "The run then shows as failed and cannot be continued. Stay to let the agent finish.",
  });
  expect(leaveWorkspaceTexts({ runs: 2, waiting: waitingFor(0) })).toEqual({
    title: "Agents at work",
    message:
      "2 agents are at work in this workspace. Selecting another one ends their runs.",
    detail:
      "The runs then show as failed and cannot be continued. Stay to let the agents finish.",
  });
  expect(leaveWorkspaceTexts({ runs: 1, waiting: waitingFor(1) })).toEqual({
    title: "Agent at work",
    message:
      "An agent is at work in this workspace. 1 message has not been sent yet. Selecting another workspace ends the agent's run and discards the message.",
    detail:
      "The run then shows as failed and cannot be continued. Stay to let the agent finish and to keep the message.",
  });
  expect(leaveWorkspaceTexts({ runs: 2, waiting: waitingFor(3, 1) })).toEqual({
    title: "Agents at work",
    message:
      "2 agents are at work in this workspace. 2 messages have not been sent yet, and 1 may have been sent already. Selecting another workspace ends the agents' runs and discards the messages.",
    detail:
      "The runs then show as failed and cannot be continued. Discarding does not take back a message that was already sent. Stay to let the agents finish and to keep the messages.",
  });
});

test("a question that belongs to a window answers as the person did, and as Stay once the window closes or without one", async () => {
  const window = new EventEmitter();
  await expect(
    confirmInWindow(window, (given) => Promise.resolve(given === window)),
  ).resolves.toBe(true);
  await expect(
    confirmInWindow(window, () => Promise.resolve(false)),
  ).resolves.toBe(false);
  await expect(
    confirmInWindow(window, () => Promise.reject(new Error("no dialog"))),
  ).rejects.toThrow("no dialog");
  expect(window.listenerCount("closed")).toBe(0);

  // The dialog of a closed window may never settle.
  const open = confirmInWindow(window, () => new Promise(() => undefined));
  window.emit("closed");
  await expect(open).resolves.toBe(false);
  expect(window.listenerCount("closed")).toBe(0);

  await expect(
    confirmInWindow(undefined, () => {
      throw new Error("Nobody can be asked without a window.");
    }),
  ).resolves.toBe(false);
});

/**
 * A window whose events the test fires with Electron's arguments, like
 * Electron's after "closed". `close` fires "close" and then "closed",
 * unless a listener prevented it, as Electron does. It records the calls
 * that bring it to the front.
 */
function fakeWindow() {
  const listeners = new Map<string, ((...args: never[]) => void)[]>();
  let destroyed = false;
  let closeCalls = 0;
  let minimized = false;
  const calls: string[] = [];
  const add = (event: string, listener: (...args: never[]) => void) => {
    listeners.set(event, [...(listeners.get(event) ?? []), listener]);
  };
  const fire = (event: string, ...args: unknown[]) => {
    if (event === "closed") {
      destroyed = true;
    }
    for (const listener of listeners.get(event) ?? []) {
      (listener as (...args: unknown[]) => void)(...args);
    }
  };
  /** Tries to close the window; true when it closed. */
  const tryClose = () => {
    let prevented = false;
    fire("close", {
      preventDefault: () => {
        prevented = true;
      },
    });
    if (!prevented) {
      fire("closed");
    }
    return !prevented;
  };
  const contents = { on: add };
  const window: WorkspacePageWindow & ClosingWindow = {
    get webContents() {
      if (destroyed) {
        throw new Error("Object has been destroyed");
      }
      return contents;
    },
    on: add,
    once: (event: string, listener: (...args: never[]) => void) => {
      const once = (...args: never[]) => {
        listeners.set(
          event,
          (listeners.get(event) ?? []).filter((entry) => entry !== once),
        );
        listener(...args);
      };
      add(event, once);
    },
    close: () => {
      if (destroyed) {
        throw new Error("Object has been destroyed");
      }
      closeCalls += 1;
      tryClose();
    },
    isDestroyed: () => destroyed,
    isMinimized: () => minimized,
    restore: () => {
      calls.push("restore");
      minimized = false;
    },
    show: () => {
      calls.push("show");
    },
    focus: () => {
      calls.push("focus");
    },
  };
  return {
    window,
    events: () => [...listeners.keys()].sort(),
    fire,
    tryClose,
    closeCalls: () => closeCalls,
    minimize: () => {
      minimized = true;
    },
    calls,
  };
}

const ELECTRON_EVENT = { preventDefault: () => undefined };

/** Fires `did-fail-load` with Electron's arguments. */
function failLoad(
  page: ReturnType<typeof fakeWindow>,
  errorCode: number,
  isMainFrame: boolean,
) {
  page.fire(
    "did-fail-load",
    ELECTRON_EVENT,
    errorCode,
    "ERR_FAILED",
    DEV_URL,
    isMainFrame,
    1,
    1,
  );
}

test("the open project closes when the window closes, and the selection stays", () => {
  const fake = fakeService();
  const page = fakeWindow();
  closeProjectWithPage(page.window, fake.service);

  expect(page.events()).toEqual([
    "closed",
    "did-fail-load",
    "did-navigate",
    "render-process-gone",
  ]);
  expect(fake.calls).toEqual([]);
  page.fire("closed");
  expect(fake.calls).toEqual([{ method: "openProject", args: [null] }]);
  expect(fake.current().openProjectId).toBeNull();
  expect(fake.current().selectedWorkspaceId).toBe(WORKSPACE_ID);
});

test("the start of a load alone keeps the open project", () => {
  const fake = fakeService();
  const page = fakeWindow();
  closeProjectWithPage(page.window, fake.service);

  page.fire("did-start-loading");
  page.fire("did-start-navigation", ELECTRON_EVENT, DEV_URL, false, true);
  expect(fake.calls).toEqual([]);
  expect(fake.current().openProjectId).toBe(PROJECT_ID);
});

test("the open project closes when a new document commits in the main frame, also on a reload, and the selection stays", () => {
  const fake = fakeService();
  const page = fakeWindow();
  closeProjectWithPage(page.window, fake.service);

  page.fire("did-navigate", ELECTRON_EVENT, DEV_URL, -1, "");
  expect(fake.calls).toEqual([{ method: "openProject", args: [null] }]);
  expect(fake.current().openProjectId).toBeNull();
  expect(fake.current().selectedWorkspaceId).toBe(WORKSPACE_ID);

  // The new page opens a project again; the next reload closes it again.
  expect(fake.service.openProject(PROJECT_ID)).toBe(true);
  page.fire("did-navigate", ELECTRON_EVENT, DEV_URL, -1, "");
  expect(fake.current().openProjectId).toBeNull();
});

test("the open project closes when the main frame fails to load, but not on an aborted load or in a subframe", () => {
  const fake = fakeService();
  const page = fakeWindow();
  closeProjectWithPage(page.window, fake.service);

  failLoad(page, NAVIGATION_ABORTED, true);
  failLoad(page, -2, false);
  failLoad(page, NAVIGATION_ABORTED, false);
  expect(NAVIGATION_ABORTED).toBe(-3);
  expect(fake.calls).toEqual([]);
  expect(fake.current().openProjectId).toBe(PROJECT_ID);

  failLoad(page, -2, true);
  expect(fake.calls).toEqual([{ method: "openProject", args: [null] }]);
  expect(fake.current().openProjectId).toBeNull();
  expect(fake.current().selectedWorkspaceId).toBe(WORKSPACE_ID);
});

test("the open project closes when the render process is gone, and the selection stays", () => {
  const fake = fakeService();
  const page = fakeWindow();
  closeProjectWithPage(page.window, fake.service);

  page.fire("render-process-gone", ELECTRON_EVENT, { reason: "crashed" });
  expect(fake.calls).toEqual([{ method: "openProject", args: [null] }]);
  expect(fake.current().openProjectId).toBeNull();
  expect(fake.current().selectedWorkspaceId).toBe(WORKSPACE_ID);
});

test("a failure to close the open project is reported, not thrown into Electron", () => {
  const errors: string[] = [];
  const page = fakeWindow();
  closeProjectWithPage(
    page.window,
    {
      openProject: () => {
        throw new Error("broken");
      },
    },
    (message) => errors.push(message),
  );

  expect(() => page.fire("render-process-gone")).not.toThrow();
  expect(() => page.fire("closed")).not.toThrow();
  expect(errors).toEqual([
    "Closing the open project failed.",
    "Closing the open project failed.",
  ]);
});

interface Answer {
  readonly promise: Promise<boolean>;
  readonly resolve: (value: boolean) => void;
  readonly reject: (reason: Error) => void;
}

/** A question that the test answers, recording what it was asked with. */
function fakeQuestion<T = WaitingChatMessages>() {
  const asked: T[] = [];
  const answers: Answer[] = [];
  return {
    asked,
    answers,
    confirm: (about: T) => {
      asked.push(about);
      let resolve: (value: boolean) => void = () => undefined;
      let reject: (reason: Error) => void = () => undefined;
      const promise = new Promise<boolean>((onResolve, onReject) => {
        resolve = onResolve;
        reject = onReject;
      });
      answers.push({ promise, resolve, reject });
      return promise;
    },
  };
}

/**
 * An application whose quits the test begins, as Electron does: "before-quit"
 * and then a close of the window, which a listener may hold.
 */
function fakeApp(page?: ReturnType<typeof fakeWindow>) {
  const beforeQuit: (() => void)[] = [];
  const app = {
    quits: 0,
    on: (_event: "before-quit", listener: () => void) => {
      beforeQuit.push(listener);
    },
    quit: () => {
      app.quits += 1;
      for (const listener of beforeQuit) {
        listener();
      }
      if (page !== undefined && !page.window.isDestroyed()) {
        page.tryClose();
      }
    },
  };
  return app;
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** `count` waiting messages, of which the server may have stored some. */
function waitingFor(count: number, mayBeStoredCount = 0): WaitingChatMessages {
  return { count, mayBeStoredCount };
}

/** The window, its question, and the application, wired as index.ts does. */
function closing(waiting: () => WaitingChatMessages) {
  const fake = fakeService();
  const page = fakeWindow();
  const question = fakeQuestion();
  const app = fakeApp(page);
  const errors: string[] = [];
  closeProjectWithPage(page.window, fake.service);
  askBeforeClosingWithWaitingMessages(
    page.window,
    waiting,
    question.confirm,
    followQuitRequests(app),
    (message) => errors.push(message),
  );
  return { fake, page, question, app, errors };
}

test("without waiting chat messages the window closes at once, and the open project with it", () => {
  const { fake, page, question } = closing(() => waitingFor(0));

  expect(page.tryClose()).toBe(true);
  expect(question.asked).toEqual([]);
  expect(page.calls).toEqual([]);
  expect(fake.current().openProjectId).toBeNull();
});

test("with waiting chat messages the close is held and asked once; keeping them keeps the window open, and the next close asks again", async () => {
  let waiting = waitingFor(3);
  const { fake, page, question } = closing(() => waiting);

  expect(page.tryClose()).toBe(false);
  // A second close while the question is open is held without a second one.
  expect(page.tryClose()).toBe(false);
  expect(question.asked).toEqual([waitingFor(3)]);

  question.answers[0]?.resolve(false);
  await settle();
  expect(page.closeCalls()).toBe(0);
  expect(fake.calls).toEqual([]);
  expect(fake.current().openProjectId).toBe(PROJECT_ID);

  waiting = waitingFor(1, 1);
  expect(page.tryClose()).toBe(false);
  expect(question.asked).toEqual([waitingFor(3), waitingFor(1, 1)]);
});

test("choosing to close closes the window without asking again, and the open project closes with it", async () => {
  const { fake, page, question, app } = closing(() => waitingFor(2));

  expect(page.tryClose()).toBe(false);
  question.answers[0]?.resolve(true);
  await settle();

  expect(page.closeCalls()).toBe(1);
  expect(question.asked).toEqual([waitingFor(2)]);
  expect(fake.calls).toEqual([{ method: "openProject", args: [null] }]);
  expect(fake.current().openProjectId).toBeNull();
  // Without a quit, closing the window does not quit.
  expect(app.quits).toBe(0);
});

test("the question brings the window to the front first, restoring it when it is minimized", () => {
  const shown = closing(() => waitingFor(1));
  expect(shown.page.tryClose()).toBe(false);
  expect(shown.page.calls).toEqual(["show", "focus"]);

  const minimized = closing(() => waitingFor(1));
  minimized.page.minimize();
  expect(minimized.page.tryClose()).toBe(false);
  expect(minimized.page.calls).toEqual(["restore", "show", "focus"]);
  expect(minimized.question.asked).toEqual([waitingFor(1)]);
});

test("a quit that the held close ended goes ahead after Close, once the window closed", async () => {
  const { page, question, app } = closing(() => waitingFor(2));

  app.quit();
  expect(page.events()).toContain("close");
  expect(question.asked).toEqual([waitingFor(2)]);
  expect(page.window.isDestroyed()).toBe(false);

  question.answers[0]?.resolve(true);
  await settle();
  expect(page.window.isDestroyed()).toBe(true);
  expect(app.quits).toBe(2);
});

test("a quit that begins while the question is open counts when it is answered", async () => {
  // The close button, then Cmd+Q while the dialog is open, then Close.
  const closed = closing(() => waitingFor(1));
  expect(closed.page.tryClose()).toBe(false);
  closed.app.quit();
  expect(closed.question.asked).toEqual([waitingFor(1)]);
  closed.question.answers[0]?.resolve(true);
  await settle();
  expect(closed.page.window.isDestroyed()).toBe(true);
  expect(closed.app.quits).toBe(2);

  // The same with Keep: the quit is forgotten, so a later Close only closes.
  const kept = closing(() => waitingFor(1));
  expect(kept.page.tryClose()).toBe(false);
  kept.app.quit();
  kept.question.answers[0]?.resolve(false);
  await settle();
  expect(kept.page.window.isDestroyed()).toBe(false);
  expect(kept.page.tryClose()).toBe(false);
  kept.question.answers[1]?.resolve(true);
  await settle();
  expect(kept.page.window.isDestroyed()).toBe(true);
  expect(kept.app.quits).toBe(1);
});

test("a failed question is reported, the window still closes, and a quit still goes ahead", async () => {
  const { page, question, errors } = closing(() => waitingFor(1));
  expect(page.tryClose()).toBe(false);
  question.answers[0]?.reject(new Error("The dialog failed."));
  await settle();
  expect(errors).toEqual(["Asking before closing the window failed."]);
  expect(page.closeCalls()).toBe(1);

  const quitting = closing(() => waitingFor(1));
  quitting.app.quit();
  quitting.question.answers[0]?.reject(new Error("The dialog failed."));
  await settle();
  expect(quitting.page.window.isDestroyed()).toBe(true);
  expect(quitting.app.quits).toBe(2);
});

test("a window destroyed meanwhile is not closed again, and a quit still goes ahead", async () => {
  const plain = closing(() => waitingFor(1));
  expect(plain.page.tryClose()).toBe(false);
  plain.page.fire("closed");
  plain.question.answers[0]?.resolve(true);
  await settle();
  expect(plain.page.closeCalls()).toBe(0);
  expect(plain.app.quits).toBe(0);

  const quitting = closing(() => waitingFor(1));
  quitting.app.quit();
  quitting.page.fire("closed");
  quitting.question.answers[0]?.resolve(true);
  await settle();
  expect(quitting.page.closeCalls()).toBe(0);
  expect(quitting.app.quits).toBe(2);
});

test("the confirmation offers Close as the default and Keep as the cancel", () => {
  const { buttons, defaultId, cancelId } = CLOSE_WITH_WAITING_CONFIRMATION;
  expect(buttons[defaultId]).toBe("Close");
  expect(buttons[cancelId]).toBe("Keep");
  expect(closeWithWaitingConfirmed({ response: defaultId })).toBe(true);
  expect(closeWithWaitingConfirmed({ response: cancelId })).toBe(false);
  expect(closeWithWaitingConfirmed({ response: 7 })).toBe(false);
});

test("the confirmation names the count, and says that messages that never left were not sent", () => {
  expect(closeWithWaitingTexts({ count: 1, mayBeStoredCount: 0 })).toEqual({
    title: "Messages not sent",
    message:
      "1 message has not been sent yet. Close the window and discard it?",
    detail:
      "Messages that wait to be sent are kept in memory only, so closing the window discards them. Keep the window open to send them later.",
  });
  expect(
    closeWithWaitingTexts({
      count: MAX_PENDING_CHAT_MESSAGES,
      mayBeStoredCount: 0,
    }).message,
  ).toBe(
    `${MAX_PENDING_CHAT_MESSAGES} messages have not been sent yet. Close the window and discard them?`,
  );
});

test("the confirmation does not say that a message was not sent when it may have been, and says that discarding does not take it back", () => {
  const detail =
    "Messages that wait to be sent are kept in memory only, so closing the window discards them, but does not take back a message that was already sent. Keep the window open to send them later.";
  expect(closeWithWaitingTexts({ count: 1, mayBeStoredCount: 1 })).toEqual({
    title: "Waiting messages",
    message:
      "1 message may have been sent already. Close the window and discard it?",
    detail,
  });
  expect(closeWithWaitingTexts({ count: 3, mayBeStoredCount: 3 })).toEqual({
    title: "Waiting messages",
    message:
      "3 messages may have been sent already. Close the window and discard them?",
    detail,
  });
  // With some of each kind, both are named.
  expect(closeWithWaitingTexts({ count: 3, mayBeStoredCount: 1 })).toEqual({
    title: "Waiting messages",
    message:
      "2 messages have not been sent yet, and 1 may have been sent already. Close the window and discard them?",
    detail,
  });
  expect(closeWithWaitingTexts({ count: 3, mayBeStoredCount: 2 }).message).toBe(
    "1 message has not been sent yet, and 2 may have been sent already. Close the window and discard them?",
  );
});
