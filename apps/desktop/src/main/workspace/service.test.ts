import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  decodeServerMessage,
  MAX_ANSWER_LIST_ITEMS,
  ProjectListResponseSchema,
  WorkspaceListResponseSchema,
  WorkspaceViewResponseSchema,
  type MemberId,
  type ProjectId,
  type WorkspaceId,
} from "@mymandev/protocol";
import { expect, test } from "vitest";
import type {
  AccountStatus,
  ConnectionStatus,
} from "../../shared/ipc-contract.ts";
import {
  type WorkspaceReadFailure,
  workspaceReadHeldBack,
  workspaceReadOvertaken,
  type WorkspaceReadName,
  type WorkspaceReadResult,
} from "../api-reads.ts";
import type { ServerMessage } from "../connection/client.ts";
import { MAX_BUFFERED_EVENTS } from "./resync.ts";
import {
  createWorkspaceService,
  ERASED_RELOAD_DELAY_MS,
  MAX_ONLINE_MEMBERS,
  RATE_LIMITED_RETRY_MS,
  UNKNOWN_MEMBER_NAME,
  WORKSPACE_RETRY_BASE_MS,
  WORKSPACE_RETRY_MAX_MS,
  workspaceRetryDelayMs,
  type PersonState,
  type WorkspaceAccount,
  type WorkspaceConnection,
  type WorkspaceService,
  type WorkspaceState,
} from "./service.ts";

const DEVICE_ID = "0192f0a0-7b3c-7d4e-8f50-000000000004";
const OTHER_DEVICE_ID = "0192f0a0-7b3c-7d4e-8f50-000000000014";
const USER_ID = "0192f0a0-7b3c-7d4e-8f50-000000000009";
const OTHER_USER_ID = "0192f0a0-7b3c-7d4e-8f50-000000000019";
const WS_A = "0192f0a0-7b3c-7d4e-8f50-0000000000a1" as WorkspaceId;
const WS_B = "0192f0a0-7b3c-7d4e-8f50-0000000000a2" as WorkspaceId;
const WS_C = "0192f0a0-7b3c-7d4e-8f50-0000000000a3" as WorkspaceId;
const OWNER = "0192f0a0-7b3c-7d4e-8f50-0000000000c1" as MemberId;
const MEMBER = "0192f0a0-7b3c-7d4e-8f50-0000000000c2" as MemberId;
const NEW_MEMBER = "0192f0a0-7b3c-7d4e-8f50-0000000000c3" as MemberId;
const UNKNOWN_MEMBER = "0192f0a0-7b3c-7d4e-8f50-0000000000c9" as MemberId;
const PROJECT_1 = "0192f0a0-7b3c-7d4e-8f50-0000000000e1" as ProjectId;
const PROJECT_2 = "0192f0a0-7b3c-7d4e-8f50-0000000000e2" as ProjectId;
const PROJECT_3 = "0192f0a0-7b3c-7d4e-8f50-0000000000e3" as ProjectId;
const UNKNOWN_PROJECT = "0192f0a0-7b3c-7d4e-8f50-0000000000e9" as ProjectId;
const AGENT_ID = "0192f0a0-7b3c-7d4e-8f50-0000000000f1";
const RUN_ID = "0192f0a0-7b3c-7d4e-8f50-0000000000f2";
const JOIN_REQUEST_ID = "0192f0a0-7b3c-7d4e-8f50-0000000000f3";
const AT = "2026-11-05T10:00:00.000Z";

/** Every name that the fixtures use, which no log may hold. */
const NAMES = [
  "Workspace Alpha",
  "Workspace Beta",
  "Workspace Gamma",
  "Ada Owner",
  "Grace Member",
  "Linus Newcomer",
  "Grace Renamed",
  "Project One",
  "Project Two",
  "Project Three",
  "Project One Renamed",
  "octocat",
];
const WORKSPACE_NAMES: Readonly<Record<string, string>> = {
  [WS_A]: "Workspace Alpha",
  [WS_B]: "Workspace Beta",
  [WS_C]: "Workspace Gamma",
};

function accountStatus(
  overrides: Partial<AccountStatus> = {},
  deviceId: string = DEVICE_ID,
): AccountStatus {
  return Object.freeze({
    revision: 1,
    account: Object.freeze({
      kind: "signed_in",
      login: "octocat",
      displayName: "The Octocat",
      deviceId,
      signInExpiresAt: "2026-12-02T10:00:00.000Z",
    }),
    signIn: Object.freeze({ kind: "idle" }),
    lastOutcome: null,
    deviceKey: "ready",
    replacementPending: false,
    apiOrigin: "set",
    device: "signed_in",
    ...overrides,
  }) as AccountStatus;
}

const SIGNED_OUT = accountStatus({
  account: Object.freeze({ kind: "signed_out" }),
  device: "signed_out",
});

/** The device record of the signed-in device cannot be read now. */
const RECORD_UNREAD = accountStatus({ device: "unavailable" });

function memberOf(
  workspaceId: string,
  id: string,
  displayName: string,
  role: "owner" | "admin" | "member",
  userId: string | null = OTHER_USER_ID,
) {
  return {
    id,
    workspaceId,
    displayName,
    role,
    userId,
    identity:
      userId === null
        ? null
        : { provider: "github", login: "octocat", verifiedAt: AT },
    removedAt: null,
  };
}

function workspaceList(...ids: readonly WorkspaceId[]) {
  return WorkspaceListResponseSchema.parse({
    workspaces: ids.map((id) => ({
      workspace: { id, name: WORKSPACE_NAMES[id] },
      member: memberOf(id, OWNER, "Ada Owner", "owner", USER_ID),
    })),
  });
}

function workspaceView(workspaceId: WorkspaceId = WS_A) {
  return WorkspaceViewResponseSchema.parse({
    workspace: { id: workspaceId, name: WORKSPACE_NAMES[workspaceId] },
    members: [
      memberOf(workspaceId, OWNER, "Ada Owner", "owner", USER_ID),
      memberOf(workspaceId, MEMBER, "Grace Member", "member"),
    ],
    joinRequestsPausedAt: null,
    maxUnclaimedMembers: 500,
    ownershipOffer: null,
  });
}

const PROJECT_NAMES: Readonly<Record<string, string>> = {
  [PROJECT_1]: "Project One",
  [PROJECT_2]: "Project Two",
  [PROJECT_3]: "Project Three",
};

function project(id: ProjectId, workspaceId: WorkspaceId = WS_A) {
  return {
    id,
    workspaceId,
    name: PROJECT_NAMES[id] ?? "Project One",
    createdByMemberId: OWNER,
  };
}

function projectList(
  ids: readonly ProjectId[],
  workspaceId: WorkspaceId = WS_A,
) {
  return ProjectListResponseSchema.parse({
    projects: ids.map((id) => project(id, workspaceId)),
  });
}

function ok<T>(value: T): WorkspaceReadResult<T> {
  return { ok: true, value };
}

function failure(reason: WorkspaceReadFailure): WorkspaceReadResult<never> {
  return { ok: false, reason };
}

/** What the account service answers for a read that it never sent. */
const HELD_BACK: WorkspaceReadResult<never> = workspaceReadHeldBack();

/** A server frame, decoded as the connection client receives it. */
function frame(input: Record<string, unknown>): ServerMessage {
  const decoded = decodeServerMessage({ protocolVersion: 0, ...input });
  if (!decoded.ok || decoded.kind !== "frame") {
    throw new Error("The test frame does not decode");
  }
  return { kind: "frame", frame: decoded.frame };
}

let eventCount = 0;

/** A server event of `workspaceId`, decoded as the connection client receives it. */
function event(
  type: string,
  payload: Record<string, unknown>,
  workspaceId: WorkspaceId = WS_A,
): ServerMessage {
  eventCount += 1;
  const decoded = decodeServerMessage({
    protocolVersion: 0,
    id: `0192f0a0-7b3c-7d4e-8f50-${eventCount.toString(16).padStart(12, "0")}`,
    occurredAt: AT,
    workspaceId,
    actor:
      type === "agent.run.state_changed"
        ? { kind: "agent", agentId: AGENT_ID }
        : { kind: "system" },
    deviceId: null,
    type,
    payload,
  });
  if (!decoded.ok || decoded.kind !== "event") {
    throw new Error("The test event does not decode");
  }
  return { kind: "event", event: decoded.event };
}

function subscribed(
  workspaceId: WorkspaceId = WS_A,
  onlineMemberIds: readonly MemberId[] = [OWNER],
): ServerMessage {
  return frame({
    type: "workspace.subscribed",
    workspaceId,
    onlineMemberIds,
  });
}

/** `presence.changed` of a person of `workspaceId`. */
function presence(
  memberId: MemberId,
  status: "online" | "offline",
  workspaceId: WorkspaceId = WS_A,
): ServerMessage {
  return frame({ type: "presence.changed", workspaceId, memberId, status });
}

interface Read {
  readonly name: WorkspaceReadName;
  readonly params: unknown;
  readonly answer: (result: WorkspaceReadResult<unknown>) => void;
}

interface Timer {
  readonly callback: () => void;
  readonly delayMs: number;
  cancelled: boolean;
}

class Harness {
  accountStatus: AccountStatus;
  connectionStatus: ConnectionStatus = { state: "offline", revision: 0 };
  readonly accountListeners = new Set<(status: AccountStatus) => void>();
  readonly resumeListeners = new Set<() => void>();
  readonly connectionListeners = new Set<(status: ConnectionStatus) => void>();
  readonly messageListeners = new Set<(message: ServerMessage) => void>();
  /** The connection client's set of requested workspaces. */
  readonly requested = new Set<WorkspaceId>();
  /** The workspace frames that the connection client would send. */
  readonly frames: string[] = [];
  reads: Read[] = [];
  readonly timers: Timer[] = [];
  readonly logs: string[] = [];
  readonly states: WorkspaceState[] = [];
  /** How often the `onPresenceChange` listeners were called. */
  presenceChanges = 0;
  /** What the service's `random` answers. */
  random = 0;
  readonly service: WorkspaceService;

  constructor(
    status: AccountStatus = accountStatus(),
    connectionState: "connected" | "offline" = "offline",
  ) {
    this.accountStatus = status;
    this.connectionStatus = { state: connectionState, revision: 0 };
    const account: WorkspaceAccount = {
      status: () => this.accountStatus,
      onStatusChange: (listener) => {
        this.accountListeners.add(listener);
        return () => this.accountListeners.delete(listener);
      },
      onReadsResumed: (listener) => {
        this.resumeListeners.add(listener);
        return () => this.resumeListeners.delete(listener);
      },
      readWorkspaceData: (name, params) =>
        new Promise((resolve) => {
          this.reads.push({
            name,
            params,
            answer: resolve as (result: WorkspaceReadResult<unknown>) => void,
          });
        }),
    };
    const connection: WorkspaceConnection = {
      status: () => this.connectionStatus,
      onStatusChange: (listener) => {
        this.connectionListeners.add(listener);
        return () => this.connectionListeners.delete(listener);
      },
      onMessage: (listener) => {
        this.messageListeners.add(listener);
        return () => this.messageListeners.delete(listener);
      },
      // Like the connection client: the set changes only on request, and a
      // frame goes out only when it changed.
      subscribeWorkspace: (workspaceId) => {
        if (!this.requested.has(workspaceId)) {
          this.requested.add(workspaceId);
          this.frames.push(`subscribe ${workspaceId}`);
        }
      },
      unsubscribeWorkspace: (workspaceId) => {
        if (this.requested.delete(workspaceId)) {
          this.frames.push(`unsubscribe ${workspaceId}`);
        }
      },
    };
    this.service = createWorkspaceService({
      account,
      connection,
      scheduleTimer: (callback, delayMs) => {
        const timer: Timer = { callback, delayMs, cancelled: false };
        this.timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
      random: () => this.random,
      log: (message) => this.logs.push(message),
    });
    this.service.onChange((state) => this.states.push(state));
    this.service.onPresenceChange(() => {
      this.presenceChanges += 1;
    });
  }

  setAccount(status: AccountStatus): void {
    this.accountStatus = status;
    for (const listener of [...this.accountListeners]) {
      listener(status);
    }
  }

  setConnection(state: "connected" | "connecting" | "offline"): void {
    this.connectionStatus = {
      state,
      revision: this.connectionStatus.revision + 1,
    } as ConnectionStatus;
    for (const listener of [...this.connectionListeners]) {
      listener(this.connectionStatus);
    }
  }

  /** The account service tells that reads go on after one was held back. */
  resumeReads(): void {
    for (const listener of [...this.resumeListeners]) {
      listener();
    }
  }

  receive(message: ServerMessage): void {
    for (const listener of [...this.messageListeners]) {
      listener(message);
    }
  }

  get state(): WorkspaceState {
    return this.service.state();
  }

  readNames(): string[] {
    return this.reads.map((read) => read.name);
  }

  /** Takes the oldest open read of `name`. */
  take(name: WorkspaceReadName): Read {
    const index = this.reads.findIndex((read) => read.name === name);
    if (index < 0) {
      throw new Error(`No open read of ${name}`);
    }
    const [read] = this.reads.splice(index, 1);
    return read as Read;
  }

  async answer(
    name: WorkspaceReadName,
    result: WorkspaceReadResult<unknown>,
  ): Promise<void> {
    this.take(name).answer(result);
    await settle();
  }

  /** Answers the reload of the selected workspace. */
  async answerReload(
    view: WorkspaceReadResult<unknown> = ok(workspaceView()),
    projects: WorkspaceReadResult<unknown> = ok(projectList([PROJECT_1])),
  ): Promise<void> {
    this.take("getWorkspace").answer(view);
    this.take("listProjects").answer(projects);
    await settle();
  }

  openTimers(): Timer[] {
    return this.timers.filter((timer) => !timer.cancelled);
  }

  /** Fires the only open timer, which must wait `delayMs`. */
  fire(delayMs: number): void {
    const open = this.openTimers();
    expect(open.map((timer) => timer.delayMs)).toEqual([delayMs]);
    const timer = open[0] as Timer;
    timer.cancelled = true;
    timer.callback();
  }
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

/** Signed in and connected, the list of `ids` loaded, nothing subscribed yet. */
async function withList(
  ids: readonly WorkspaceId[] = [WS_A, WS_B],
): Promise<Harness> {
  const h = new Harness();
  h.setConnection("connected");
  await h.answer("listWorkspaces", ok(workspaceList(...ids)));
  return h;
}

/** As `withList`, with the first workspace subscribed and reloaded. */
async function withLiveWorkspace(
  ids: readonly WorkspaceId[] = [WS_A, WS_B],
): Promise<Harness> {
  const h = await withList(ids);
  h.receive(subscribed());
  await h.answerReload();
  expect(h.service.gateLive(WS_A)).toBe(true);
  return h;
}

test("the list loads when a signed-in device's connection reaches connected, and the first workspace is selected and subscribed", async () => {
  const h = new Harness();
  expect(h.state).toEqual({
    revision: 0,
    status: "loading",
    workspaces: [],
    selectedWorkspaceId: null,
    projects: [],
    openProjectId: null,
  });
  h.setConnection("connecting");
  expect(h.reads).toEqual([]);
  h.setConnection("connected");
  expect(h.readNames()).toEqual(["listWorkspaces"]);
  expect(h.reads[0]?.params).toEqual({});
  await h.answer("listWorkspaces", ok(workspaceList(WS_A, WS_B)));
  expect(h.state).toMatchObject({
    status: "loading",
    workspaces: [
      { id: WS_A, name: "Workspace Alpha" },
      { id: WS_B, name: "Workspace Beta" },
    ],
    selectedWorkspaceId: WS_A,
  });
  expect(h.service.selectedWorkspaceId()).toBe(WS_A);
  expect([...h.requested]).toEqual([WS_A]);
  expect(h.frames).toEqual([`subscribe ${WS_A}`]);
  expect(Object.isFrozen(h.state)).toBe(true);
  expect(Object.isFrozen(h.state.workspaces)).toBe(true);
  // The workspace loads only after `workspace.subscribed`.
  expect(h.reads).toEqual([]);
  // Each listener call got a newer revision.
  const revisions = h.states.map((state) => state.revision);
  expect(revisions).toEqual([...revisions].sort((a, b) => a - b));
  expect(h.states.at(-1)).toBe(h.state);
});

test("nothing loads without a signed-in device with a ready key", async () => {
  for (const status of [
    SIGNED_OUT,
    accountStatus({ deviceKey: "passphrase_required" }),
    accountStatus({ apiOrigin: "unset" }),
    accountStatus({ device: "starting" }),
  ]) {
    const h = new Harness(status);
    h.setConnection("connected");
    expect(h.reads).toEqual([]);
    expect(h.state.status).toBe("signed_out");
    h.receive(subscribed());
    expect(h.reads).toEqual([]);
  }
});

test("a sign-in while connected loads the list", async () => {
  const h = new Harness(SIGNED_OUT);
  h.setConnection("connected");
  h.setAccount(accountStatus());
  expect(h.readNames()).toEqual(["listWorkspaces"]);
});

test("selecting a workspace keeps exactly one subscription", async () => {
  const h = await withList([WS_A, WS_B, WS_C]);
  expect(h.service.select(WS_B)).toBe(true);
  expect(h.state.selectedWorkspaceId).toBe(WS_B);
  expect([...h.requested]).toEqual([WS_B]);
  expect(h.service.select(WS_C)).toBe(true);
  expect([...h.requested]).toEqual([WS_C]);
  expect(h.frames).toEqual([
    `subscribe ${WS_A}`,
    `unsubscribe ${WS_A}`,
    `subscribe ${WS_B}`,
    `unsubscribe ${WS_B}`,
    `subscribe ${WS_C}`,
  ]);
  // The selected one again changes nothing.
  const revision = h.state.revision;
  expect(h.service.select(WS_C)).toBe(true);
  expect(h.state.revision).toBe(revision);
  // A workspace that the list does not hold is refused.
  expect(
    h.service.select("0192f0a0-7b3c-7d4e-8f50-0000000000a9" as WorkspaceId),
  ).toBe(false);
  expect([...h.requested]).toEqual([WS_C]);
  // A late answer for an earlier selection starts no reload.
  h.receive(subscribed(WS_A));
  expect(h.reads).toEqual([]);
});

test("every workspace.subscribed reloads the view and the projects, and gateLive holds only after the reload", async () => {
  const h = await withList();
  expect(h.service.gateLive(WS_A)).toBe(false);
  h.receive(subscribed());
  expect(h.readNames()).toEqual(["getWorkspace", "listProjects"]);
  expect(h.reads.map((read) => read.params)).toEqual([
    { workspaceId: WS_A },
    { workspaceId: WS_A },
  ]);
  expect(h.service.gateLive(WS_A)).toBe(false);
  expect(h.state.status).toBe("loading");
  await h.answerReload();
  expect(h.service.gateLive(WS_A)).toBe(true);
  expect(h.service.gateLive(WS_B)).toBe(false);
  expect(h.state).toMatchObject({
    status: "ready",
    projects: [
      { id: PROJECT_1, name: "Project One", createdByMemberId: OWNER },
    ],
  });
  expect(h.service.memberName(MEMBER)).toBe("Grace Member");

  // A fresh `workspace.subscribed` reloads again; the state stays ready.
  const revision = h.state.revision;
  h.receive(subscribed());
  expect(h.state.revision).toBeGreaterThan(revision);
  expect(h.service.gateLive(WS_A)).toBe(false);
  expect(h.state.status).toBe("ready");
  await h.answerReload(
    ok(workspaceView()),
    ok(projectList([PROJECT_1, PROJECT_2])),
  );
  expect(h.service.gateLive(WS_A)).toBe(true);
  expect(h.state.projects.map((p) => p.id)).toEqual([PROJECT_1, PROJECT_2]);

  // A lost connection ends the subscription; the next connect reloads the
  // list, and the client's resubscription brings another reload.
  h.setConnection("connecting");
  expect(h.service.gateLive(WS_A)).toBe(false);
  h.setConnection("connected");
  expect(h.readNames()).toEqual(["listWorkspaces"]);
  await h.answer("listWorkspaces", ok(workspaceList(WS_A, WS_B)));
  expect(h.state.selectedWorkspaceId).toBe(WS_A);
  expect([...h.requested]).toEqual([WS_A]);
  h.receive(subscribed());
  expect(h.readNames()).toEqual(["getWorkspace", "listProjects"]);
});

test("a lost connection notifies the listeners that the gate went down", async () => {
  const h = await withLiveWorkspace();
  const revision = h.state.revision;
  const seen = h.states.length;
  h.setConnection("connecting");
  expect(h.service.gateLive(WS_A)).toBe(false);
  expect(h.state.revision).toBeGreaterThan(revision);
  expect(h.states.slice(seen)).toEqual([h.state]);
});

test("an answer of an earlier reload is dropped", async () => {
  const h = await withList();
  h.receive(subscribed());
  const [view, projects] = [h.take("getWorkspace"), h.take("listProjects")];
  h.receive(subscribed());
  view.answer(ok(workspaceView()));
  projects.answer(ok(projectList([PROJECT_2])));
  await settle();
  expect(h.state.projects).toEqual([]);
  expect(h.service.gateLive(WS_A)).toBe(false);
  await h.answerReload();
  expect(h.state.projects.map((p) => p.id)).toEqual([PROJECT_1]);
});

test("events that arrive during the reload wait and apply after it", async () => {
  const h = await withList();
  h.receive(subscribed());
  h.receive(
    event("workspace.project.created", { project: project(PROJECT_2) }),
  );
  h.receive(
    event("workspace.member.renamed", {
      memberId: MEMBER,
      displayName: "Grace Renamed",
    }),
  );
  h.receive(
    event("workspace.project.renamed", {
      projectId: PROJECT_1,
      name: "Project One Renamed",
    }),
  );
  // Events that name a project and a person that the reload will not hold.
  h.receive(
    event("workspace.project.renamed", {
      projectId: UNKNOWN_PROJECT,
      name: "Project Three",
    }),
  );
  h.receive(
    event("workspace.member.renamed", {
      memberId: UNKNOWN_MEMBER,
      displayName: "Linus Newcomer",
    }),
  );
  // Nothing applies before the reload.
  expect(h.state.projects).toEqual([]);
  expect(h.service.memberName(MEMBER)).toBe(UNKNOWN_MEMBER_NAME);
  // The reload's answer is older than the events.
  await h.answerReload();
  expect(h.state.projects).toEqual([
    { id: PROJECT_1, name: "Project One Renamed", createdByMemberId: OWNER },
    { id: PROJECT_2, name: "Project Two", createdByMemberId: OWNER },
  ]);
  expect(h.service.memberName(MEMBER)).toBe("Grace Renamed");
  expect(h.service.memberName(UNKNOWN_MEMBER)).toBe(UNKNOWN_MEMBER_NAME);
  // The buffered events that name an unknown project or person are skipped
  // and start no other reload.
  await settle();
  expect(h.reads).toEqual([]);
  expect(h.service.gateLive(WS_A)).toBe(true);
});

test("project and member events apply while live", async () => {
  const h = await withLiveWorkspace();
  const before = h.state.revision;
  h.receive(
    event("workspace.project.created", { project: project(PROJECT_2) }),
  );
  expect(h.state.projects.map((p) => p.id)).toEqual([PROJECT_1, PROJECT_2]);
  expect(h.state.revision).toBeGreaterThan(before);
  // The same event again changes nothing, not even the revision.
  const afterCreated = h.state.revision;
  h.receive(
    event("workspace.project.created", { project: project(PROJECT_2) }),
  );
  expect(h.state.projects.map((p) => p.id)).toEqual([PROJECT_1, PROJECT_2]);
  expect(h.state.revision).toBe(afterCreated);
  h.receive(
    event("workspace.project.renamed", {
      projectId: PROJECT_1,
      name: "Project One Renamed",
    }),
  );
  expect(h.state.projects[0]?.name).toBe("Project One Renamed");
  expect(Object.isFrozen(h.state.projects[0])).toBe(true);

  h.receive(
    event("workspace.member.defined", {
      member: memberOf(WS_A, NEW_MEMBER, "Linus Newcomer", "member", null),
    }),
  );
  expect(h.service.memberName(NEW_MEMBER)).toBe("Linus Newcomer");
  h.receive(
    event("workspace.member.claimed", {
      member: memberOf(WS_A, NEW_MEMBER, "Linus Newcomer", "member"),
    }),
  );
  h.receive(
    event("workspace.member.renamed", {
      memberId: MEMBER,
      displayName: "Grace Renamed",
    }),
  );
  expect(h.service.memberName(MEMBER)).toBe("Grace Renamed");
  // A name or a project name that is already held changes nothing, not
  // even the revision.
  const afterNames = h.state.revision;
  const published = h.states.length;
  h.receive(
    event("workspace.member.renamed", {
      memberId: MEMBER,
      displayName: "Grace Renamed",
    }),
  );
  h.receive(
    event("workspace.project.renamed", {
      projectId: PROJECT_1,
      name: "Project One Renamed",
    }),
  );
  expect(h.state.revision).toBe(afterNames);
  expect(h.states).toHaveLength(published);
  // A former member keeps their name for the chat history.
  h.receive(
    event("workspace.member.removed", { memberId: MEMBER, removedAt: AT }),
  );
  expect(h.service.memberName(MEMBER)).toBe("Grace Renamed");
  expect(h.service.memberName(UNKNOWN_MEMBER)).toBe(UNKNOWN_MEMBER_NAME);
  expect(h.reads).toEqual([]);

  // Events of another workspace, chat messages, runs, and the presence of
  // another workspace or a status that is held already change nothing
  // here.
  const revision = h.state.revision;
  h.receive(
    event(
      "workspace.project.created",
      { project: project(PROJECT_3, WS_B) },
      WS_B,
    ),
  );
  h.receive(
    event("agent.run.state_changed", {
      runId: RUN_ID,
      agentId: AGENT_ID,
      previousState: "queued",
      state: "running",
    }),
  );
  h.receive(presence(MEMBER, "online", WS_B));
  h.receive(presence(MEMBER, "offline"));
  expect(h.state.revision).toBe(revision);
  expect(h.reads).toEqual([]);
});

test("a live event that names an unknown person or project reloads the workspace", async () => {
  for (const unknown of [
    event("workspace.project.renamed", {
      projectId: UNKNOWN_PROJECT,
      name: "Project Three",
    }),
    event("workspace.member.renamed", {
      memberId: UNKNOWN_MEMBER,
      displayName: "Linus Newcomer",
    }),
    event("workspace.member.removed", {
      memberId: UNKNOWN_MEMBER,
      removedAt: AT,
    }),
    event("workspace.member.role_changed", {
      memberId: UNKNOWN_MEMBER,
      role: "admin",
    }),
    event("workspace.ownership.transferred", {
      previousOwnerMemberId: OWNER,
      ownerMemberId: UNKNOWN_MEMBER,
    }),
    event("workspace.ownership.transferred", {
      previousOwnerMemberId: UNKNOWN_MEMBER,
      ownerMemberId: MEMBER,
    }),
  ]) {
    const h = await withLiveWorkspace();
    const people = h.service.people();
    h.receive(unknown);
    expect(h.readNames()).toEqual(["getWorkspace", "listProjects"]);
    expect(h.service.gateLive(WS_A)).toBe(false);
    // Nothing of it applies, so a transfer to an unknown person demotes
    // no owner, and a transfer from an unknown person promotes nobody.
    expect(h.service.people()).toBe(people);
    await h.answerReload();
    expect(h.service.gateLive(WS_A)).toBe(true);
  }
});

const FORMER_MEMBER = "0192f0a0-7b3c-7d4e-8f50-0000000000c4" as MemberId;
const ERASED_USER_ID = "0192f0a0-7b3c-7d4e-8f50-000000000029";
const LATER = "2026-11-06T09:30:00.000Z";

/** `memberOf`, claimed by another GitHub login that was verified `LATER`. */
function memberWithLogin(
  id: string,
  displayName: string,
  role: "owner" | "admin" | "member",
  login: string,
) {
  return {
    ...memberOf(WS_A, id, displayName, role),
    identity: { provider: "github", login, verifiedAt: LATER },
  };
}

/** The person that the service keeps for `memberOf` and its overrides. */
function person(
  id: MemberId,
  displayName: string,
  overrides: Partial<PersonState> = {},
): PersonState {
  return {
    id,
    displayName,
    role: "member",
    claimed: true,
    identity: { login: "octocat", verifiedAt: AT },
    removedAt: null,
    ...overrides,
  };
}

test("the people come from the selected workspace's view, former members included, frozen and without user IDs", async () => {
  const h = await withList();
  expect(h.service.people()).toEqual([]);
  h.receive(subscribed());
  expect(h.service.people()).toEqual([]);
  await h.answerReload(
    ok(
      WorkspaceViewResponseSchema.parse({
        workspace: { id: WS_A, name: WORKSPACE_NAMES[WS_A] },
        members: [
          memberOf(WS_A, OWNER, "Ada Owner", "owner", USER_ID),
          memberWithLogin(MEMBER, "Grace Member", "admin", "grace-h"),
          memberOf(WS_A, NEW_MEMBER, "Linus Newcomer", "member", null),
          {
            // A former member whose account's data was erased.
            ...memberOf(WS_A, FORMER_MEMBER, "Alan Former", "admin"),
            userId: ERASED_USER_ID,
            identity: null,
            removedAt: AT,
          },
        ],
        joinRequestsPausedAt: null,
        maxUnclaimedMembers: 500,
        ownershipOffer: null,
      }),
    ),
  );

  const people = h.service.people();
  expect(people).toEqual([
    person(OWNER, "Ada Owner", { role: "owner" }),
    person(MEMBER, "Grace Member", {
      role: "admin",
      identity: { login: "grace-h", verifiedAt: LATER },
    }),
    person(NEW_MEMBER, "Linus Newcomer", { claimed: false, identity: null }),
    person(FORMER_MEMBER, "Alan Former", {
      role: "admin",
      identity: null,
      removedAt: AT,
    }),
  ]);
  expect(Object.isFrozen(people)).toBe(true);
  for (const entry of people) {
    expect(Object.isFrozen(entry)).toBe(true);
    expect(entry.identity === null || Object.isFrozen(entry.identity)).toBe(
      true,
    );
  }
  const text = JSON.stringify(people);
  for (const userId of [USER_ID, OTHER_USER_ID, ERASED_USER_ID]) {
    expect(text).not.toContain(userId);
  }
  // The same list until something changes.
  expect(h.service.people()).toBe(people);
  expect(h.service.memberName(FORMER_MEMBER)).toBe("Alan Former");
});

test("the membership events change the people while live, and an event that repeats what is held changes nothing", async () => {
  const h = await withLiveWorkspace();
  const changes: readonly ServerMessage[] = [
    event("workspace.member.defined", {
      member: memberOf(WS_A, NEW_MEMBER, "Linus Newcomer", "member", null),
    }),
    event("workspace.member.claimed", {
      member: memberWithLogin(NEW_MEMBER, "Linus Newcomer", "member", "linus"),
    }),
    event("workspace.member.renamed", {
      memberId: MEMBER,
      displayName: "Grace Renamed",
    }),
    event("workspace.member.role_changed", { memberId: MEMBER, role: "admin" }),
    event("workspace.ownership.transferred", {
      previousOwnerMemberId: OWNER,
      ownerMemberId: MEMBER,
    }),
    event("workspace.member.removed", { memberId: NEW_MEMBER, removedAt: AT }),
  ];
  const expected: readonly (readonly PersonState[])[] = [
    [
      person(OWNER, "Ada Owner", { role: "owner" }),
      person(MEMBER, "Grace Member"),
      person(NEW_MEMBER, "Linus Newcomer", { claimed: false, identity: null }),
    ],
    [
      person(OWNER, "Ada Owner", { role: "owner" }),
      person(MEMBER, "Grace Member"),
      person(NEW_MEMBER, "Linus Newcomer", {
        identity: { login: "linus", verifiedAt: LATER },
      }),
    ],
    [
      person(OWNER, "Ada Owner", { role: "owner" }),
      person(MEMBER, "Grace Renamed"),
      person(NEW_MEMBER, "Linus Newcomer", {
        identity: { login: "linus", verifiedAt: LATER },
      }),
    ],
    [
      person(OWNER, "Ada Owner", { role: "owner" }),
      person(MEMBER, "Grace Renamed", { role: "admin" }),
      person(NEW_MEMBER, "Linus Newcomer", {
        identity: { login: "linus", verifiedAt: LATER },
      }),
    ],
    // The transfer demotes the owner to admin and promotes the target.
    [
      person(OWNER, "Ada Owner", { role: "admin" }),
      person(MEMBER, "Grace Renamed", { role: "owner" }),
      person(NEW_MEMBER, "Linus Newcomer", {
        identity: { login: "linus", verifiedAt: LATER },
      }),
    ],
    // A removed person stays in place as a former member.
    [
      person(OWNER, "Ada Owner", { role: "admin" }),
      person(MEMBER, "Grace Renamed", { role: "owner" }),
      person(NEW_MEMBER, "Linus Newcomer", {
        identity: { login: "linus", verifiedAt: LATER },
        removedAt: AT,
      }),
    ],
  ];
  for (const [index, change] of changes.entries()) {
    const revision = h.state.revision;
    const published = h.states.length;
    h.receive(change);
    expect(h.service.people(), `event ${index}`).toEqual(expected[index]);
    expect(h.state.revision).toBeGreaterThan(revision);
    expect(h.states).toHaveLength(published + 1);

    // The same event again changes nothing, not even the revision.
    const people = h.service.people();
    const changed = h.state.revision;
    h.receive(change);
    expect(h.service.people(), `event ${index} again`).toBe(people);
    expect(h.state.revision).toBe(changed);
    expect(h.states).toHaveLength(published + 1);
  }
  expect(h.reads).toEqual([]);
  const text = JSON.stringify(h.service.people());
  expect(text).not.toContain(USER_ID);
  expect(text).not.toContain(OTHER_USER_ID);
});

test("membership events that arrive during a reload wait and apply after it, each person once", async () => {
  // The reload's answer is older than the events.
  const h = await withList();
  h.receive(subscribed());
  for (const change of [
    event("workspace.member.defined", {
      member: memberOf(WS_A, NEW_MEMBER, "Linus Newcomer", "member", null),
    }),
    event("workspace.member.claimed", {
      member: memberWithLogin(NEW_MEMBER, "Linus Newcomer", "member", "linus"),
    }),
    event("workspace.member.role_changed", { memberId: MEMBER, role: "admin" }),
    event("workspace.member.renamed", {
      memberId: OWNER,
      displayName: "Ada Renamed",
    }),
    event("workspace.member.removed", { memberId: MEMBER, removedAt: AT }),
  ]) {
    h.receive(change);
  }
  expect(h.service.people()).toEqual([]);
  await h.answerReload();
  expect(h.service.people()).toEqual([
    person(OWNER, "Ada Renamed", { role: "owner" }),
    person(MEMBER, "Grace Member", { role: "admin", removedAt: AT }),
    person(NEW_MEMBER, "Linus Newcomer", {
      identity: { login: "linus", verifiedAt: LATER },
    }),
  ]);
  expect(h.reads).toEqual([]);
  expect(h.service.gateLive(WS_A)).toBe(true);

  // The reload's answer already holds the events: applying them again on
  // top adds no person twice and leaves the reload's state.
  const g = await withList();
  g.receive(subscribed());
  const claimed = memberWithLogin(
    NEW_MEMBER,
    "Linus Newcomer",
    "member",
    "linus",
  );
  g.receive(
    event("workspace.member.defined", {
      member: memberOf(WS_A, NEW_MEMBER, "Linus Newcomer", "member", null),
    }),
  );
  g.receive(event("workspace.member.claimed", { member: claimed }));
  g.receive(
    event("workspace.ownership.transferred", {
      previousOwnerMemberId: OWNER,
      ownerMemberId: MEMBER,
    }),
  );
  await g.answerReload(
    ok(
      WorkspaceViewResponseSchema.parse({
        workspace: { id: WS_A, name: WORKSPACE_NAMES[WS_A] },
        members: [
          memberOf(WS_A, MEMBER, "Grace Member", "owner"),
          memberOf(WS_A, OWNER, "Ada Owner", "admin", USER_ID),
          claimed,
        ],
        joinRequestsPausedAt: null,
        maxUnclaimedMembers: 500,
        ownershipOffer: null,
      }),
    ),
  );
  expect(g.service.people()).toEqual([
    person(MEMBER, "Grace Member", { role: "owner" }),
    person(OWNER, "Ada Owner", { role: "admin" }),
    person(NEW_MEMBER, "Linus Newcomer", {
      identity: { login: "linus", verifiedAt: LATER },
    }),
  ]);
  expect(g.reads).toEqual([]);
});

test("a reload replaces the people with its answer, in its order, without the people held before", async () => {
  const h = await withLiveWorkspace();
  h.receive(
    event("workspace.member.defined", {
      member: memberOf(WS_A, NEW_MEMBER, "Linus Newcomer", "member", null),
    }),
  );
  expect(h.service.people().map((entry) => entry.id)).toEqual([
    OWNER,
    MEMBER,
    NEW_MEMBER,
  ]);

  // The next reload holds fewer people, in another order.
  h.receive(subscribed());
  await h.answerReload(
    ok(
      WorkspaceViewResponseSchema.parse({
        workspace: { id: WS_A, name: WORKSPACE_NAMES[WS_A] },
        members: [
          memberOf(WS_A, MEMBER, "Grace Member", "owner"),
          memberOf(WS_A, OWNER, "Ada Owner", "admin", USER_ID),
        ],
        joinRequestsPausedAt: null,
        maxUnclaimedMembers: 500,
        ownershipOffer: null,
      }),
    ),
  );
  expect(h.service.people()).toEqual([
    person(MEMBER, "Grace Member", { role: "owner" }),
    person(OWNER, "Ada Owner", { role: "admin" }),
  ]);
  expect(h.service.memberName(NEW_MEMBER)).toBe(UNKNOWN_MEMBER_NAME);
});

/** A view of WS_A with the owner and `newMember`. */
function viewWith(newMember: Record<string, unknown>) {
  return WorkspaceViewResponseSchema.parse({
    workspace: { id: WS_A, name: WORKSPACE_NAMES[WS_A] },
    members: [memberOf(WS_A, OWNER, "Ada Owner", "owner", USER_ID), newMember],
    joinRequestsPausedAt: null,
    maxUnclaimedMembers: 500,
    ownershipOffer: null,
  });
}

const DEFINE_NEW_MEMBER = () =>
  event("workspace.member.defined", {
    member: memberOf(WS_A, NEW_MEMBER, "Linus Newcomer", "member", null),
  });

/** A claim of NEW_MEMBER by `login`, verified at `verifiedAt`. */
function claimOfNewMember(login = "octocat", verifiedAt = AT): ServerMessage {
  return event("workspace.member.claimed", {
    member: {
      ...memberOf(WS_A, NEW_MEMBER, "Linus Newcomer", "member"),
      identity: { provider: "github", login, verifiedAt },
    },
  });
}

/** NEW_MEMBER as the service holds it. */
function newMemberOf(h: Harness): PersonState | undefined {
  return h.service.people().find((entry) => entry.id === NEW_MEMBER);
}

test("a claim of a person held as claimed is a replay and changes nothing, whatever its login or verification", async () => {
  const EARLIER = "2026-11-04T08:00:00.000Z";
  const claimed = (login: string, verifiedAt: string) =>
    event("workspace.member.claimed", {
      member: {
        ...memberOf(WS_A, MEMBER, "Grace Member", "member"),
        identity: { provider: "github", login, verifiedAt },
      },
    });
  const h = await withLiveWorkspace();
  const people = h.service.people();
  const revision = h.state.revision;
  const published = h.states.length;
  for (const [login, verifiedAt] of [
    ["octocat", EARLIER],
    ["octocat", LATER],
    ["grace-h", LATER],
  ] as const) {
    h.receive(claimed(login, verifiedAt));
  }
  expect(h.service.people()).toBe(people);
  expect(h.state.revision).toBe(revision);
  expect(h.states).toHaveLength(published);
  expect(h.reads).toEqual([]);
});

test("a claim of an unclaimed person, live, sets the whole person from the event, also of a person that the service does not hold", async () => {
  const claimedNewMember = person(NEW_MEMBER, "Linus Newcomer", {
    identity: { login: "linus", verifiedAt: LATER },
  });
  const h = await withLiveWorkspace();
  h.receive(DEFINE_NEW_MEMBER());
  expect(newMemberOf(h)).toEqual(
    person(NEW_MEMBER, "Linus Newcomer", { claimed: false, identity: null }),
  );
  h.receive(claimOfNewMember("linus", LATER));
  expect(newMemberOf(h)).toEqual(claimedNewMember);

  const g = await withLiveWorkspace();
  g.receive(claimOfNewMember("linus", LATER));
  expect(g.service.people().map((entry) => entry.id)).toEqual([
    OWNER,
    MEMBER,
    NEW_MEMBER,
  ]);
  expect(newMemberOf(g)).toEqual(claimedNewMember);
  expect(g.reads).toEqual([]);
});

test("a claim that waited during a reload whose answer holds the person removed never shows the person active, also before the live removal arrives", async () => {
  const h = await withList();
  const seen: (PersonState | undefined)[] = [];
  h.service.onChange(() => seen.push(newMemberOf(h)));
  h.receive(subscribed());
  h.receive(claimOfNewMember());
  // The removal committed before the server read the view, but its event
  // is relayed only after the answer.
  await h.answerReload(
    ok(
      viewWith({
        ...memberOf(WS_A, NEW_MEMBER, "Linus Newcomer", "member"),
        removedAt: AT,
      }),
    ),
  );
  const removed = person(NEW_MEMBER, "Linus Newcomer", { removedAt: AT });
  expect(newMemberOf(h)).toEqual(removed);
  h.receive(
    event("workspace.member.removed", { memberId: NEW_MEMBER, removedAt: AT }),
  );
  expect(newMemberOf(h)).toEqual(removed);
  // No state that the service published showed the person active.
  const published = seen.filter((entry) => entry !== undefined);
  expect(published.length).toBeGreaterThan(0);
  for (const entry of published) {
    expect(entry).toEqual(removed);
  }
});

test("a claim that waited during a reload, or comes again live, keeps the role of the answer", async () => {
  const h = await withList();
  h.receive(subscribed());
  h.receive(claimOfNewMember());
  await h.answerReload(
    ok(viewWith(memberOf(WS_A, NEW_MEMBER, "Linus Newcomer", "admin"))),
  );
  expect(newMemberOf(h)).toEqual(
    person(NEW_MEMBER, "Linus Newcomer", { role: "admin" }),
  );
  const revision = h.state.revision;
  h.receive(claimOfNewMember());
  expect(newMemberOf(h)?.role).toBe("admin");
  expect(h.state.revision).toBe(revision);
});

test("a definition that waited during a reload keeps the removal of a person never claimed", async () => {
  const h = await withList();
  h.receive(subscribed());
  h.receive(DEFINE_NEW_MEMBER());
  await h.answerReload(
    ok(
      viewWith({
        ...memberOf(WS_A, NEW_MEMBER, "Linus Newcomer", "member", null),
        removedAt: AT,
      }),
    ),
  );
  expect(newMemberOf(h)).toEqual(
    person(NEW_MEMBER, "Linus Newcomer", {
      claimed: false,
      identity: null,
      removedAt: AT,
    }),
  );
  // Live, a definition of a held person changes nothing either.
  const revision = h.state.revision;
  h.receive(DEFINE_NEW_MEMBER());
  expect(newMemberOf(h)?.removedAt).toBe(AT);
  expect(h.state.revision).toBe(revision);
});

test("a definition and a claim that waited during a reload keep the identity of a newer answer", async () => {
  // The answer holds the person claimed, with a later verification under a
  // new login.
  const h = await withList();
  h.receive(subscribed());
  h.receive(DEFINE_NEW_MEMBER());
  h.receive(claimOfNewMember("octocat", AT));
  await h.answerReload(
    ok(
      viewWith({
        ...memberOf(WS_A, NEW_MEMBER, "Linus Newcomer", "member"),
        identity: {
          provider: "github",
          login: "renamed-login",
          verifiedAt: LATER,
        },
      }),
    ),
  );
  expect(newMemberOf(h)).toEqual(
    person(NEW_MEMBER, "Linus Newcomer", {
      identity: { login: "renamed-login", verifiedAt: LATER },
    }),
  );

  // Live, a definition of a claimed person changes nothing either.
  const people = h.service.people();
  const revision = h.state.revision;
  h.receive(DEFINE_NEW_MEMBER());
  expect(h.service.people()).toBe(people);
  expect(h.state.revision).toBe(revision);
  expect(h.reads).toEqual([]);
});

test("a claim that waited during a reload never shows the login of an erased account again", async () => {
  const h = await withList();
  h.receive(subscribed());
  h.receive(claimOfNewMember("erased-login", AT));
  h.receive(
    event("workspace.member.removed", { memberId: NEW_MEMBER, removedAt: AT }),
  );
  // The answer holds the person as a former member whose account's data
  // was erased: claimed, without an identity.
  await h.answerReload(
    ok(
      viewWith({
        ...memberOf(WS_A, NEW_MEMBER, "Linus Newcomer", "member"),
        userId: ERASED_USER_ID,
        identity: null,
        removedAt: AT,
      }),
    ),
  );
  expect(newMemberOf(h)).toEqual(
    person(NEW_MEMBER, "Linus Newcomer", { identity: null, removedAt: AT }),
  );
  expect(JSON.stringify(h.service.people())).not.toContain("erased-login");
});

const OFFER = Object.freeze({
  memberId: MEMBER,
  offeredAt: AT,
  expiresAt: "2026-11-12T10:00:00.000Z",
});

/**
 * The view of `WS_A` with an ownership offer, a limit of unclaimed people,
 * and the unclaimed person `NEW_MEMBER`.
 */
function offerView(
  offer: typeof OFFER | null = OFFER,
  maxUnclaimedMembers = 40,
) {
  return WorkspaceViewResponseSchema.parse({
    ...workspaceView(),
    members: [
      memberOf(WS_A, OWNER, "Ada Owner", "owner", USER_ID),
      memberOf(WS_A, MEMBER, "Grace Member", "member"),
      memberOf(WS_A, NEW_MEMBER, "Linus Newcomer", "member", null),
    ],
    maxUnclaimedMembers,
    ownershipOffer: offer,
  });
}

function offerFrame(
  type: "account.ownership_offered" | "account.ownership_offer_ended",
  workspaceId: WorkspaceId = WS_A,
): ServerMessage {
  return frame(
    type === "account.ownership_offered"
      ? { type, workspaceId, offer: OFFER }
      : { type, workspaceId, reason: "withdrawn", endedAt: AT },
  );
}

test("the view's ownership offer and limit of unclaimed people are kept, without the offer's start, and dropped with the workspace's data", async () => {
  const h = await withList();
  expect(h.service.ownershipOffer()).toBeNull();
  expect(h.service.unclaimedMemberLimit()).toBeNull();
  h.receive(subscribed());
  await h.answerReload(ok(offerView()));

  const offer = h.service.ownershipOffer();
  expect(offer).toEqual({ memberId: MEMBER, expiresAt: OFFER.expiresAt });
  expect(Object.isFrozen(offer)).toBe(true);
  expect(h.service.unclaimedMemberLimit()).toBe(40);
  // A reload without an offer clears it.
  h.receive(subscribed());
  await h.answerReload(ok(offerView(null, 500)));
  expect(h.service.ownershipOffer()).toBeNull();
  expect(h.service.unclaimedMemberLimit()).toBe(500);

  h.receive(subscribed());
  await h.answerReload(ok(offerView()));
  expect(h.service.select(WS_B)).toBe(true);
  expect(h.service.ownershipOffer()).toBeNull();
  expect(h.service.unclaimedMemberLimit()).toBeNull();
});

test("the view's pause of join requests is kept from each reload, cleared by a reload without one, and dropped with the workspace's data", async () => {
  const h = await withList();
  expect(h.service.joinRequestsPausedAt()).toBeNull();
  h.receive(subscribed());
  await h.answerReload(
    ok(
      WorkspaceViewResponseSchema.parse({
        ...offerView(),
        joinRequestsPausedAt: AT,
      }),
    ),
  );
  expect(h.service.joinRequestsPausedAt()).toBe(AT);
  // Nothing about the pause reaches the state.
  expect(JSON.stringify(h.state)).not.toContain(AT);

  // A resume shows after the next reload.
  expect(h.service.reload(WS_A)).toBe(true);
  await h.answerReload(ok(offerView()));
  expect(h.service.joinRequestsPausedAt()).toBeNull();

  h.receive(subscribed());
  await h.answerReload(
    ok(
      WorkspaceViewResponseSchema.parse({
        ...offerView(),
        joinRequestsPausedAt: AT,
      }),
    ),
  );
  expect(h.service.select(WS_B)).toBe(true);
  expect(h.service.joinRequestsPausedAt()).toBeNull();
});

test("a transfer to the offer's target and the target's removal end the offer, live and after a reload, and other changes keep it", async () => {
  const h = await withList();
  h.receive(subscribed());
  await h.answerReload(ok(offerView()));

  // The removal of another person and a role change keep it.
  const revision = h.state.revision;
  h.receive(
    event("workspace.member.removed", { memberId: NEW_MEMBER, removedAt: AT }),
  );
  h.receive(
    event("workspace.member.role_changed", { memberId: MEMBER, role: "admin" }),
  );
  expect(h.service.ownershipOffer()?.memberId).toBe(MEMBER);
  // The transfer to the target ends it, and its replay changes nothing.
  h.receive(
    event("workspace.ownership.transferred", {
      previousOwnerMemberId: OWNER,
      ownerMemberId: MEMBER,
    }),
  );
  expect(h.service.ownershipOffer()).toBeNull();
  expect(h.state.revision).toBeGreaterThan(revision);

  // The target's removal ends it.
  h.receive(subscribed());
  await h.answerReload(ok(offerView()));
  h.receive(
    event("workspace.member.removed", { memberId: MEMBER, removedAt: AT }),
  );
  expect(h.service.ownershipOffer()).toBeNull();
  expect(h.service.people().find((p) => p.id === MEMBER)?.removedAt).toBe(AT);

  // A transfer that waited during a reload ends the offer of the answer.
  h.receive(subscribed());
  h.receive(
    event("workspace.ownership.transferred", {
      previousOwnerMemberId: OWNER,
      ownerMemberId: MEMBER,
    }),
  );
  await h.answerReload(ok(offerView()));
  expect(h.service.ownershipOffer()).toBeNull();
  expect(h.reads).toEqual([]);
});

test("the account frames of an ownership offer reload the selected workspace, and only it", async () => {
  const h = await withList();
  h.receive(subscribed());
  await h.answerReload(ok(offerView(null)));
  // This device is the owner's, whose account gets the frames too (#241);
  // the offer names another person, and the target's devices reload alike.
  expect(h.service.ownMemberId(WS_A)).toBe(OWNER);

  h.receive(offerFrame("account.ownership_offered"));
  expect(h.readNames().sort()).toEqual(["getWorkspace", "listProjects"]);
  expect(h.service.gateLive(WS_A)).toBe(false);
  await h.answerReload(ok(offerView()));
  expect(h.service.ownershipOffer()?.memberId).toBe(MEMBER);
  expect(h.service.gateLive(WS_A)).toBe(true);

  h.receive(offerFrame("account.ownership_offer_ended"));
  expect(h.readNames().sort()).toEqual(["getWorkspace", "listProjects"]);
  await h.answerReload(ok(offerView(null)));
  expect(h.service.ownershipOffer()).toBeNull();

  // Another workspace's frames read nothing.
  h.receive(offerFrame("account.ownership_offered", WS_B));
  h.receive(offerFrame("account.ownership_offer_ended", WS_B));
  expect(h.reads).toEqual([]);
  expect(h.service.gateLive(WS_A)).toBe(true);
});

test("reload reads the selected workspace again through the gate, and nothing for another workspace, without a subscription, or after close", async () => {
  const h = await withList();
  // Not subscribed yet: the coming `workspace.subscribed` reloads.
  expect(h.service.reload(WS_A)).toBe(false);
  h.receive(subscribed());
  await h.answerReload();
  expect(h.service.reload(WS_B)).toBe(false);
  expect(h.reads).toEqual([]);

  const revision = h.state.revision;
  expect(h.service.reload(WS_A)).toBe(true);
  expect(h.reads.map((read) => [read.name, read.params])).toEqual([
    ["getWorkspace", { workspaceId: WS_A }],
    ["listProjects", { workspaceId: WS_A }],
  ]);
  expect(h.service.gateLive(WS_A)).toBe(false);
  expect(h.state.revision).toBeGreaterThan(revision);
  // An event during the reload waits and applies after it.
  h.receive(
    event("workspace.member.renamed", {
      memberId: MEMBER,
      displayName: "Grace Renamed",
    }),
  );
  await h.answerReload(ok(offerView()));
  expect(h.service.gateLive(WS_A)).toBe(true);
  expect(h.service.memberName(MEMBER)).toBe("Grace Renamed");
  expect(h.service.ownershipOffer()?.memberId).toBe(MEMBER);

  h.setConnection("offline");
  expect(h.service.reload(WS_A)).toBe(false);
  h.service.close();
  expect(h.service.reload(WS_A)).toBe(false);
  expect(h.reads).toEqual([]);
});

test("reloads asked while a reload is open are merged into one more reload after its answer", async () => {
  const h = await withList();
  h.receive(subscribed());
  await h.answerReload();

  expect(h.service.reload(WS_A)).toBe(true);
  expect(h.readNames()).toEqual(["getWorkspace", "listProjects"]);
  // Actions and frames while it is open read nothing yet.
  expect(h.service.reload(WS_A)).toBe(true);
  h.receive(offerFrame("account.ownership_offered"));
  h.receive(offerFrame("account.ownership_offer_ended"));
  expect(h.service.reload(WS_A)).toBe(true);
  expect(h.readNames()).toEqual(["getWorkspace", "listProjects"]);

  // Its answer may be older than the change: one more reload follows.
  await h.answerReload(ok(offerView(null)));
  expect(h.readNames()).toEqual(["getWorkspace", "listProjects"]);
  expect(h.service.gateLive(WS_A)).toBe(false);
  await h.answerReload(ok(offerView()));
  expect(h.service.ownershipOffer()?.memberId).toBe(MEMBER);
  expect(h.service.gateLive(WS_A)).toBe(true);
  // And no other.
  await settle();
  expect(h.reads).toEqual([]);

  // A reload that `workspace.subscribed` began merges the same way.
  h.receive(subscribed());
  expect(h.service.reload(WS_A)).toBe(true);
  await h.answerReload();
  expect(h.readNames()).toEqual(["getWorkspace", "listProjects"]);
  await h.answerReload();
  expect(h.reads).toEqual([]);
});

test("while a failed reload waits out its backoff, also after rate_limited, asked reloads read nothing and the retry reads once", async () => {
  const h = await withList();
  h.receive(subscribed());
  await h.answerReload(failure("rate_limited"), ok(projectList([PROJECT_1])));
  expect(h.openTimers().map((timer) => timer.delayMs)).toEqual([60_000]);

  expect(h.service.reload(WS_A)).toBe(true);
  h.receive(offerFrame("account.ownership_offered"));
  expect(h.service.reload(WS_A)).toBe(true);
  expect(h.reads).toEqual([]);
  // The backoff stays as it was.
  expect(h.openTimers().map((timer) => timer.delayMs)).toEqual([60_000]);

  h.fire(60_000);
  expect(h.readNames()).toEqual(["getWorkspace", "listProjects"]);
  await h.answerReload(ok(offerView()));
  expect(h.service.ownershipOffer()?.memberId).toBe(MEMBER);
  await settle();
  // The retry read the change; nothing follows it.
  expect(h.reads).toEqual([]);

  // A reload asked during a reload that then fails is left to the retry.
  expect(h.service.reload(WS_A)).toBe(true);
  expect(h.service.reload(WS_A)).toBe(true);
  await h.answerReload(failure("unavailable"), ok(projectList([PROJECT_1])));
  expect(h.reads).toEqual([]);
  h.fire(2_000);
  expect(h.readNames()).toEqual(["getWorkspace", "listProjects"]);
  await h.answerReload(ok(offerView(null)));
  await settle();
  expect(h.reads).toEqual([]);
  expect(h.service.ownershipOffer()).toBeNull();
});

/** Overflows the buffer of the open reload with renames of a project. */
function overflow(h: Harness): void {
  for (let n = 0; n <= MAX_BUFFERED_EVENTS; n += 1) {
    h.receive(
      event("workspace.project.renamed", {
        projectId: PROJECT_1,
        name: "Project One Renamed",
      }),
    );
  }
  expect(h.logs).toContain(
    "Too many workspace events waited; the workspace reloads.",
  );
}

test("a reload asked while an overflow waits for its retry reads nothing, and the retry reads once", async () => {
  const h = await withList();
  h.receive(subscribed());
  overflow(h);
  // The reload that `workspace.subscribed` began is stale now.
  await h.answerReload();
  expect(h.openTimers().map((timer) => timer.delayMs)).toEqual([2_000]);

  expect(h.service.reload(WS_A)).toBe(true);
  h.receive(offerFrame("account.ownership_offered"));
  expect(h.reads).toEqual([]);
  expect(h.openTimers().map((timer) => timer.delayMs)).toEqual([2_000]);

  h.fire(2_000);
  expect(h.readNames()).toEqual(["getWorkspace", "listProjects"]);
  await h.answerReload(ok(offerView()));
  expect(h.service.gateLive(WS_A)).toBe(true);
  expect(h.service.ownershipOffer()?.memberId).toBe(MEMBER);
  await settle();
  expect(h.reads).toEqual([]);
});

test("a reload asked during an open reload that then overflows is taken by the overflow's retry, with no read before it", async () => {
  const h = await withList();
  h.receive(subscribed());
  await h.answerReload();

  expect(h.service.reload(WS_A)).toBe(true);
  const open = [h.take("getWorkspace"), h.take("listProjects")];
  // Merged into the open reload.
  expect(h.service.reload(WS_A)).toBe(true);
  overflow(h);
  // The open reload's answer is stale and starts nothing.
  for (const read of open) {
    read.answer(
      ok(read.name === "getWorkspace" ? offerView(null) : projectList([])),
    );
  }
  await settle();
  expect(h.reads).toEqual([]);
  expect(h.openTimers().map((timer) => timer.delayMs)).toEqual([2_000]);

  // The retry reads the asked change, and nothing follows it.
  h.fire(2_000);
  expect(h.readNames()).toEqual(["getWorkspace", "listProjects"]);
  await h.answerReload(ok(offerView()));
  expect(h.service.ownershipOffer()?.memberId).toBe(MEMBER);
  await settle();
  expect(h.reads).toEqual([]);
});

test("a removal of the offer's target that waited during a reload keeps a newer offer to another person", async () => {
  const h = await withList();
  h.receive(subscribed());
  await h.answerReload(ok(offerView()));
  // The target is removed, and the owner offers to another person, while
  // a reload is open; the removal waits and replays over the newer answer.
  h.receive(subscribed());
  h.receive(
    event("workspace.member.removed", { memberId: MEMBER, removedAt: AT }),
  );
  const newer = WorkspaceViewResponseSchema.parse({
    ...offerView(null),
    members: [
      memberOf(WS_A, OWNER, "Ada Owner", "owner", USER_ID),
      { ...memberOf(WS_A, MEMBER, "Grace Member", "member"), removedAt: AT },
      memberOf(WS_A, NEW_MEMBER, "Linus Newcomer", "member"),
    ],
    ownershipOffer: { ...OFFER, memberId: NEW_MEMBER },
  });
  await h.answerReload(ok(newer));
  expect(h.service.ownershipOffer()?.memberId).toBe(NEW_MEMBER);
  expect(h.service.people().find((p) => p.id === MEMBER)?.removedAt).toBe(AT);
});

/** An account with a person in `workspaceId` was erased (#545). */
const erasedIn = (workspaceId: WorkspaceId = WS_A) =>
  event("workspace.member.erased", {}, workspaceId);

/** The view after the account of the former member Grace was erased. */
const viewAfterErasure = () =>
  WorkspaceViewResponseSchema.parse({
    ...workspaceView(),
    members: [
      memberOf(WS_A, OWNER, "Ada Owner", "owner", USER_ID),
      {
        ...memberOf(WS_A, MEMBER, "Former user", "member"),
        userId: ERASED_USER_ID,
        identity: null,
        removedAt: AT,
      },
    ],
  });

test("workspace.member.erased reads the selected workspace again, after a random wait and once for several events, and no old name or login stays; the open project, the subscription, and the status stay (#545)", async () => {
  const h = await withLiveWorkspace();
  h.receive(
    event("workspace.member.removed", { memberId: MEMBER, removedAt: AT }),
  );
  expect(h.service.openProject(PROJECT_1)).toBe(true);
  expect(h.service.memberName(MEMBER)).toBe("Grace Member");
  const { frames } = h;
  const sent = [...frames];
  const before = h.states.length;

  h.receive(erasedIn());
  h.receive(erasedIn());
  h.receive(erasedIn());
  // Nothing is read yet, and the workspace is live meanwhile.
  expect(h.reads).toEqual([]);
  expect(h.service.gateLive(WS_A)).toBe(true);
  h.fire(ERASED_RELOAD_DELAY_MS / 2);
  expect(h.reads.map((read) => [read.name, read.params])).toEqual([
    ["getWorkspace", { workspaceId: WS_A }],
    ["listProjects", { workspaceId: WS_A }],
  ]);
  await h.answerReload(ok(viewAfterErasure()));
  await settle();

  expect(h.service.memberName(MEMBER)).toBe("Former user");
  expect(h.service.people()).toEqual([
    person(OWNER, "Ada Owner", { role: "owner" }),
    person(MEMBER, "Former user", { identity: null, removedAt: AT }),
  ]);
  expect(h.service.gateLive(WS_A)).toBe(true);
  expect(h.state.openProjectId).toBe(PROJECT_1);
  expect(h.reads).toEqual([]);
  expect(h.openTimers()).toEqual([]);
  // The connection sent nothing, and no state on the way was another one.
  expect(frames).toEqual(sent);
  for (const state of h.states.slice(before)) {
    expect(state).toMatchObject({
      status: "ready",
      selectedWorkspaceId: WS_A,
      openProjectId: PROJECT_1,
    });
  }
});

test("the wait before the reload of workspace.member.erased is between half and all of ERASED_RELOAD_DELAY_MS (#545)", async () => {
  for (const [random, delayMs] of [
    [0, ERASED_RELOAD_DELAY_MS / 2],
    [0.5, ERASED_RELOAD_DELAY_MS * 0.75],
    [0.999_999, ERASED_RELOAD_DELAY_MS],
  ] as const) {
    const h = await withLiveWorkspace();
    h.random = random;
    h.receive(erasedIn());
    h.fire(delayMs);
    expect(h.readNames()).toEqual(["getWorkspace", "listProjects"]);
  }
});

test("a workspace.member.erased during a reload, whose answer may be older than the erasure, reads the workspace once more after it (#545)", async () => {
  const h = await withList();
  h.receive(subscribed());
  h.receive(erasedIn());
  expect(h.openTimers()).toEqual([]);
  await h.answerReload();
  expect(h.service.memberName(MEMBER)).toBe("Grace Member");
  expect(h.reads).toEqual([]);

  h.fire(ERASED_RELOAD_DELAY_MS / 2);
  await h.answerReload(ok(viewAfterErasure()));
  expect(h.service.memberName(MEMBER)).toBe("Former user");
  await settle();
  expect(h.reads).toEqual([]);
  expect(h.openTimers()).toEqual([]);
});

test("any other reload that begins during the wait of workspace.member.erased takes its place, and one that fails is retried (#545)", async () => {
  const h = await withLiveWorkspace();
  h.receive(erasedIn());
  expect(h.openTimers()).toHaveLength(1);
  // The wait holds back no reload that something else asks for.
  expect(h.service.reload(WS_A)).toBe(true);
  expect(h.readNames()).toEqual(["getWorkspace", "listProjects"]);
  expect(h.openTimers()).toEqual([]);

  await h.answerReload(failure("unavailable"), ok(projectList([PROJECT_1])));
  h.fire(WORKSPACE_RETRY_BASE_MS);
  await h.answerReload(ok(viewAfterErasure()));
  expect(h.service.memberName(MEMBER)).toBe("Former user");
  await settle();
  expect(h.reads).toEqual([]);
  expect(h.openTimers()).toEqual([]);
});

test("workspace.member.erased of another workspace reads nothing, and a switch, a lost connection, a sign-out, and close end the wait of one (#545)", async () => {
  const other = await withLiveWorkspace();
  other.receive(erasedIn(WS_B));
  expect(other.reads).toEqual([]);
  expect(other.openTimers()).toEqual([]);

  const ends: readonly ((h: Harness) => void)[] = [
    (h) => h.service.select(WS_B),
    (h) => h.setConnection("offline"),
    (h) => h.setAccount(SIGNED_OUT),
    (h) => h.service.close(),
  ];
  for (const end of ends) {
    const h = await withLiveWorkspace();
    h.receive(erasedIn());
    expect(h.openTimers()).toHaveLength(1);
    end(h);
    // The next `workspace.subscribed` loads the workspace that is open then.
    expect(h.openTimers()).toEqual([]);
    expect(h.readNames()).not.toContain("getWorkspace");
  }
});

test("the people are dropped on a workspace switch, the end of the membership, a sign-out, and another device, and kept while offline", async () => {
  const peopleOf = (h: Harness) => h.service.people().map((entry) => entry.id);

  const h = await withLiveWorkspace([WS_A, WS_B]);
  expect(peopleOf(h)).toEqual([OWNER, MEMBER]);
  // A lost connection keeps them until the next reload.
  h.setConnection("connecting");
  expect(peopleOf(h)).toEqual([OWNER, MEMBER]);
  h.setConnection("connected");
  await h.answer("listWorkspaces", ok(workspaceList(WS_A, WS_B)));
  expect(peopleOf(h)).toEqual([OWNER, MEMBER]);

  // A switch drops them until the other workspace loaded.
  expect(h.service.select(WS_B)).toBe(true);
  expect(peopleOf(h)).toEqual([]);
  expect(h.service.memberName(OWNER)).toBe(UNKNOWN_MEMBER_NAME);
  h.receive(subscribed(WS_B));
  await h.answerReload(ok(workspaceView(WS_B)), ok(projectList([], WS_B)));
  expect(peopleOf(h)).toEqual([OWNER, MEMBER]);

  // The end of the membership drops them with the workspace.
  h.receive(
    frame({
      type: "account.removed_from_workspace",
      workspaceId: WS_B,
      removedAt: AT,
    }),
  );
  expect(h.state.selectedWorkspaceId).toBe(WS_A);
  expect(peopleOf(h)).toEqual([]);

  for (const end of [
    frame({
      type: "workspace.unsubscribed",
      workspaceId: WS_A,
      reason: "membership_ended",
    }),
    frame({
      type: "workspace.subscribe_refused",
      workspaceId: WS_A,
      code: "not_found",
    }),
  ]) {
    const g = await withLiveWorkspace([WS_A]);
    expect(peopleOf(g)).toEqual([OWNER, MEMBER]);
    g.receive(end);
    expect(g.state.selectedWorkspaceId).toBeNull();
    expect(peopleOf(g)).toEqual([]);
  }

  const signedOut = await withLiveWorkspace();
  signedOut.setAccount(SIGNED_OUT);
  expect(peopleOf(signedOut)).toEqual([]);

  const otherDevice = await withLiveWorkspace();
  otherDevice.setAccount(accountStatus({}, OTHER_DEVICE_ID));
  expect(peopleOf(otherDevice)).toEqual([]);
});

test("presence is unknown until workspace.subscribed, then follows its snapshot and the presence.changed frames, at once also during a reload (#29)", async () => {
  const h = await withList();
  expect(h.service.onlineMemberIds()).toBeNull();
  // A frame before the snapshot changes nothing.
  const before = h.state.revision;
  h.receive(presence(MEMBER, "online"));
  expect(h.service.onlineMemberIds()).toBeNull();
  expect(h.state.revision).toBe(before);
  expect(h.presenceChanges).toBe(0);

  h.receive(subscribed(WS_A, [OWNER, MEMBER]));
  expect(h.service.onlineMemberIds()).toEqual([OWNER, MEMBER]);
  expect(Object.isFrozen(h.service.onlineMemberIds())).toBe(true);
  expect(h.presenceChanges).toBe(1);
  // Presence is no event: during the reload it applies at once.
  expect(h.service.gateLive(WS_A)).toBe(false);
  h.receive(presence(MEMBER, "offline"));
  expect(h.service.onlineMemberIds()).toEqual([OWNER]);
  expect(h.presenceChanges).toBe(2);
  await h.answerReload();
  expect(h.service.onlineMemberIds()).toEqual([OWNER]);

  // Live: each change calls the presence listeners once, and leaves the
  // state, its revision, and its listeners alone.
  const revision = h.state.revision;
  const seen = h.states.length;
  const changes = h.presenceChanges;
  h.receive(presence(MEMBER, "online"));
  expect(h.service.onlineMemberIds()).toEqual([OWNER, MEMBER]);
  expect(h.presenceChanges).toBe(changes + 1);
  expect(h.state.revision).toBe(revision);
  expect(h.states).toHaveLength(seen);
  // A status that is held already changes nothing and calls no listener.
  h.receive(presence(MEMBER, "online"));
  h.receive(presence(NEW_MEMBER, "offline"));
  expect(h.presenceChanges).toBe(changes + 1);
  expect(h.state.revision).toBe(revision);
  expect(h.states).toHaveLength(seen);
  // Nothing else changes, and nothing is read.
  expect(h.service.people().map((entry) => entry.id)).toEqual([OWNER, MEMBER]);
  expect(h.reads).toEqual([]);
  expect(h.service.gateLive(WS_A)).toBe(true);
});

test("a change of the presence alone raises no revision of the state and calls no onChange listener, only the onPresenceChange listeners, once per entry point (#29)", async () => {
  const h = await withLiveWorkspace();
  const revision = h.state.revision;
  let stateNotices = 0;
  h.service.onChange(() => {
    stateNotices += 1;
  });
  const order: string[] = [];
  h.service.onPresenceChange(() => {
    throw new Error("listener");
  });
  const remove = h.service.onPresenceChange(() => {
    order.push(h.service.onlineMemberIds()?.join(",") ?? "unknown");
  });
  const changes = h.presenceChanges;

  h.receive(presence(MEMBER, "online"));
  h.receive(presence(MEMBER, "offline"));
  expect(stateNotices).toBe(0);
  expect(h.state.revision).toBe(revision);
  // A snapshot also starts a reload, a change of the state: each kind of
  // listener hears of it once.
  h.receive(subscribed(WS_A, [MEMBER]));
  expect(stateNotices).toBe(1);
  const reloading = h.state.revision;
  // During the reload too, a frame raises no revision.
  h.receive(presence(OWNER, "online"));
  expect(stateNotices).toBe(1);
  expect(h.state.revision).toBe(reloading);
  expect(order).toEqual([
    `${OWNER},${MEMBER}`,
    OWNER,
    MEMBER,
    `${MEMBER},${OWNER}`,
  ]);
  expect(h.presenceChanges).toBe(changes + 4);
  // A listener that throws is logged, and the others still hear of it.
  expect(
    h.logs.filter((log) => log === "A presence listener failed."),
  ).toHaveLength(4);
  await h.answerReload();

  // Only the frames, nothing else: the state is the same object.
  const g = await withLiveWorkspace();
  const live = g.state;
  g.receive(presence(MEMBER, "online"));
  g.receive(presence(NEW_MEMBER, "online"));
  g.receive(presence(MEMBER, "offline"));
  expect(g.state).toBe(live);
  expect(g.states.at(-1)).toBe(live);
  expect(g.presenceChanges).toBe(4);

  // An entry point that changes both, such as a lost connection, calls
  // each listener once.
  const seen = g.states.length;
  g.setConnection("connecting");
  expect(g.states).toHaveLength(seen + 1);
  expect(g.presenceChanges).toBe(5);
  // Without a known presence, a frame calls nobody.
  g.receive(presence(MEMBER, "online"));
  expect(g.presenceChanges).toBe(5);

  // A removed listener is not called, and none after close.
  remove();
  const count = order.length;
  h.receive(presence(OWNER, "offline"));
  expect(order).toHaveLength(count);
  expect(h.presenceChanges).toBe(changes + 5);
  h.service.close();
  h.receive(presence(MEMBER, "offline"));
  expect(h.presenceChanges).toBe(changes + 5);
});

test("presence of another workspace, and of a person that the workspace does not hold, never throws and never reaches another workspace's presence (#29)", async () => {
  const h = await withLiveWorkspace([WS_A, WS_B]);
  const revision = h.state.revision;
  const changes = h.presenceChanges;
  h.receive(presence(MEMBER, "online", WS_B));
  // A late snapshot of another workspace.
  h.receive(subscribed(WS_B, [MEMBER]));
  expect(h.service.onlineMemberIds()).toEqual([OWNER]);
  expect(h.state.revision).toBe(revision);
  expect(h.presenceChanges).toBe(changes);

  // An unknown person is held by member ID only: it names nobody and
  // reloads nothing.
  expect(() => h.receive(presence(UNKNOWN_MEMBER, "online"))).not.toThrow();
  expect(h.service.onlineMemberIds()).toEqual([OWNER, UNKNOWN_MEMBER]);
  expect(h.service.people().map((entry) => entry.id)).toEqual([OWNER, MEMBER]);
  expect(h.service.memberName(UNKNOWN_MEMBER)).toBe(UNKNOWN_MEMBER_NAME);
  expect(h.reads).toEqual([]);

  // After a switch, nothing of A's presence comes along: A's late frames
  // and B's frames before its snapshot change nothing.
  expect(h.service.select(WS_B)).toBe(true);
  expect(h.service.onlineMemberIds()).toBeNull();
  h.receive(presence(MEMBER, "online", WS_A));
  h.receive(presence(OWNER, "online", WS_B));
  expect(h.service.onlineMemberIds()).toBeNull();
  h.receive(subscribed(WS_B, [MEMBER]));
  expect(h.service.onlineMemberIds()).toEqual([MEMBER]);
  h.receive(presence(OWNER, "online", WS_A));
  h.receive(presence(MEMBER, "offline", WS_A));
  expect(h.service.onlineMemberIds()).toEqual([MEMBER]);
});

test("a lost connection makes the presence unknown, frames before the next snapshot change nothing, and the next workspace.subscribed replaces the old snapshot (#29)", async () => {
  const h = await withLiveWorkspace();
  h.receive(presence(MEMBER, "online"));
  expect(h.service.onlineMemberIds()).toEqual([OWNER, MEMBER]);

  const seen = h.states.length;
  const changes = h.presenceChanges;
  h.setConnection("connecting");
  expect(h.service.onlineMemberIds()).toBeNull();
  // One notice, with the gate going down, and one of the presence.
  expect(h.states.slice(seen)).toEqual([h.state]);
  expect(h.presenceChanges).toBe(changes + 1);
  // The people stay.
  expect(h.service.people().map((entry) => entry.id)).toEqual([OWNER, MEMBER]);
  h.receive(presence(NEW_MEMBER, "online"));
  expect(h.service.onlineMemberIds()).toBeNull();

  // Connected again, not yet subscribed: still unknown, and nothing of
  // the earlier subscription returns.
  h.setConnection("connected");
  await h.answer("listWorkspaces", ok(workspaceList(WS_A, WS_B)));
  expect(h.service.onlineMemberIds()).toBeNull();
  h.receive(presence(NEW_MEMBER, "online"));
  expect(h.service.onlineMemberIds()).toBeNull();

  // MEMBER went offline meanwhile: the new snapshot no longer holds them.
  h.receive(subscribed(WS_A, [OWNER, NEW_MEMBER]));
  expect(h.service.onlineMemberIds()).toEqual([OWNER, NEW_MEMBER]);
  await h.answerReload();
  expect(h.service.onlineMemberIds()).toEqual([OWNER, NEW_MEMBER]);
  h.receive(presence(NEW_MEMBER, "offline"));
  expect(h.service.onlineMemberIds()).toEqual([OWNER]);

  // A second loss, without anything in between, works the same.
  h.setConnection("offline");
  expect(h.service.onlineMemberIds()).toBeNull();
});

test("a switch, also back to the same workspace, and workspace.unsubscribed make the presence unknown until that subscription's own snapshot (#29)", async () => {
  const unsubscribed = (workspaceId: WorkspaceId) =>
    frame({ type: "workspace.unsubscribed", workspaceId, reason: "requested" });

  const h = await withLiveWorkspace([WS_A, WS_B]);
  h.receive(presence(MEMBER, "online"));
  expect(h.service.select(WS_B)).toBe(true);
  expect(h.service.onlineMemberIds()).toBeNull();
  expect(h.service.select(WS_A)).toBe(true);
  expect(h.service.onlineMemberIds()).toBeNull();
  // The server answers in order: a frame sent before the unsubscribe, the
  // end of the earlier subscription, B's subscription and its end, and
  // only then A's new snapshot.
  h.receive(presence(NEW_MEMBER, "online"));
  h.receive(unsubscribed(WS_A));
  h.receive(subscribed(WS_B, [NEW_MEMBER]));
  h.receive(unsubscribed(WS_B));
  expect(h.service.onlineMemberIds()).toBeNull();
  h.receive(subscribed(WS_A, [OWNER]));
  expect(h.service.onlineMemberIds()).toEqual([OWNER]);

  // The snapshot of a subscribe that a switch overtook holds only until
  // the end of that subscription.
  const g = await withList([WS_A, WS_B]);
  expect(g.service.select(WS_B)).toBe(true);
  expect(g.service.select(WS_A)).toBe(true);
  g.receive(subscribed(WS_A, [MEMBER]));
  expect(g.service.onlineMemberIds()).toEqual([MEMBER]);
  g.receive(unsubscribed(WS_A));
  expect(g.service.onlineMemberIds()).toBeNull();
  g.receive(presence(MEMBER, "online"));
  g.receive(subscribed(WS_B, [MEMBER]));
  g.receive(unsubscribed(WS_B));
  expect(g.service.onlineMemberIds()).toBeNull();
  g.receive(subscribed(WS_A, [OWNER]));
  expect(g.service.onlineMemberIds()).toEqual([OWNER]);
});

test("a removed person goes offline, live and after a reload, and the presence is dropped at the end of the membership, on a sign-out, for another device, and after close (#29)", async () => {
  const removed = (memberId: MemberId) =>
    event("workspace.member.removed", { memberId, removedAt: AT });

  const h = await withLiveWorkspace();
  h.receive(presence(MEMBER, "online"));
  h.receive(removed(MEMBER));
  expect(h.service.onlineMemberIds()).toEqual([OWNER]);
  // Also a person that the workspace does not hold, whose removal reloads.
  h.receive(presence(UNKNOWN_MEMBER, "online"));
  h.receive(removed(UNKNOWN_MEMBER));
  expect(h.service.onlineMemberIds()).toEqual([OWNER]);
  expect(h.readNames()).toEqual(["getWorkspace", "listProjects"]);

  // During a reload, the removal waits in the gate and applies after it.
  const r = await withList();
  r.receive(subscribed(WS_A, [OWNER, MEMBER]));
  r.receive(removed(MEMBER));
  expect(r.service.onlineMemberIds()).toEqual([OWNER, MEMBER]);
  await r.answerReload();
  expect(r.service.onlineMemberIds()).toEqual([OWNER]);
  expect(
    r.service.people().find((entry) => entry.id === MEMBER)?.removedAt,
  ).toBe(AT);

  for (const end of [
    frame({
      type: "account.removed_from_workspace",
      workspaceId: WS_A,
      removedAt: AT,
    }),
    frame({
      type: "workspace.unsubscribed",
      workspaceId: WS_A,
      reason: "membership_ended",
    }),
    frame({
      type: "workspace.subscribe_refused",
      workspaceId: WS_A,
      code: "not_found",
    }),
  ]) {
    const g = await withLiveWorkspace([WS_A, WS_B]);
    g.receive(presence(MEMBER, "online"));
    g.receive(end);
    expect(g.state.selectedWorkspaceId).toBe(WS_B);
    expect(g.service.onlineMemberIds()).toBeNull();
    g.receive(presence(OWNER, "online", WS_A));
    expect(g.service.onlineMemberIds()).toBeNull();
  }

  const signedOut = await withLiveWorkspace();
  signedOut.setAccount(SIGNED_OUT);
  expect(signedOut.service.onlineMemberIds()).toBeNull();
  signedOut.receive(presence(MEMBER, "online"));
  expect(signedOut.service.onlineMemberIds()).toBeNull();

  const otherDevice = await withLiveWorkspace();
  otherDevice.setAccount(accountStatus({}, OTHER_DEVICE_ID));
  expect(otherDevice.service.onlineMemberIds()).toBeNull();
  otherDevice.receive(presence(MEMBER, "online"));
  expect(otherDevice.service.onlineMemberIds()).toBeNull();

  const closed = await withLiveWorkspace();
  closed.service.close();
  expect(closed.service.onlineMemberIds()).toBeNull();
});

test("the presence holds at most MAX_ONLINE_MEMBERS people: a full snapshot, and a frame beyond it is dropped (#29)", async () => {
  expect(MAX_ONLINE_MEMBERS).toBe(MAX_ANSWER_LIST_ITEMS);
  const ids = Array.from(
    { length: MAX_ONLINE_MEMBERS },
    (_, n) =>
      `0192f0a0-7b3c-7d4e-8f50-${(0x100000 + n).toString(16).padStart(12, "0")}` as MemberId,
  );
  const h = await withList();
  h.receive(subscribed(WS_A, ids));
  expect(h.service.onlineMemberIds()).toEqual(ids);
  const revision = h.state.revision;
  const changes = h.presenceChanges;
  h.receive(presence(MEMBER, "online"));
  expect(h.service.onlineMemberIds()).toHaveLength(MAX_ONLINE_MEMBERS);
  expect(h.service.onlineMemberIds()).not.toContain(MEMBER);
  expect(h.state.revision).toBe(revision);
  expect(h.presenceChanges).toBe(changes);
  // Once someone goes offline, there is room again.
  h.receive(presence(ids[0] as MemberId, "offline"));
  h.receive(presence(MEMBER, "online"));
  expect(h.service.onlineMemberIds()).toHaveLength(MAX_ONLINE_MEMBERS);
  expect(h.service.onlineMemberIds()).toContain(MEMBER);
});

test("a refused subscription leaves the client's set, the next workspace is selected, and the list reloads", async () => {
  const h = await withList([WS_A, WS_B]);
  h.receive(
    frame({
      type: "workspace.subscribe_refused",
      workspaceId: WS_A,
      code: "not_found",
    }),
  );
  expect([...h.requested]).toEqual([WS_B]);
  expect(h.state.selectedWorkspaceId).toBe(WS_B);
  expect(h.state.workspaces.map((w) => w.id)).toEqual([WS_B]);
  expect(h.readNames()).toEqual(["listWorkspaces"]);
  // A list that still holds the refused workspace does not select it again.
  await h.answer("listWorkspaces", ok(workspaceList(WS_A, WS_B)));
  expect(h.state.selectedWorkspaceId).toBe(WS_B);
  expect([...h.requested]).toEqual([WS_B]);
  // The person can still select it.
  expect(h.service.select(WS_A)).toBe(true);
  expect([...h.requested]).toEqual([WS_A]);
  // A refusal for a workspace that is no longer selected changes nothing.
  h.receive(
    frame({
      type: "workspace.subscribe_refused",
      workspaceId: WS_B,
      code: "not_found",
    }),
  );
  expect(h.state.selectedWorkspaceId).toBe(WS_A);
  expect([...h.requested]).toEqual([WS_A]);
  expect(h.reads).toEqual([]);
});

test("a refusal of the only workspace leaves none selected and does not loop", async () => {
  const h = await withList([WS_A]);
  h.receive(
    frame({
      type: "workspace.subscribe_refused",
      workspaceId: WS_A,
      code: "too_many_subscriptions",
    }),
  );
  expect(h.state.selectedWorkspaceId).toBeNull();
  expect([...h.requested]).toEqual([]);
  await h.answer("listWorkspaces", ok(workspaceList(WS_A)));
  expect(h.state.selectedWorkspaceId).toBeNull();
  expect([...h.requested]).toEqual([]);
  expect(h.reads).toEqual([]);
  expect(h.state.status).toBe("ready");
  // Later lists that still hold it do not subscribe to it either.
  h.setConnection("connecting");
  h.setConnection("connected");
  await h.answer("listWorkspaces", ok(workspaceList(WS_A)));
  expect(h.state.selectedWorkspaceId).toBeNull();
  expect([...h.requested]).toEqual([]);
  expect(h.frames).toEqual([`subscribe ${WS_A}`, `unsubscribe ${WS_A}`]);
  // An approved join request for it counts as a new membership.
  h.receive(
    frame({
      type: "account.join_request_decided",
      joinRequestId: JOIN_REQUEST_ID,
      workspaceId: WS_A,
      decision: "approved",
      decidedAt: AT,
    }),
  );
  await h.answer("listWorkspaces", ok(workspaceList(WS_A)));
  expect(h.state.selectedWorkspaceId).toBe(WS_A);
  expect([...h.requested]).toEqual([WS_A]);
});

test("a refused workspace that a list no longer holds is selected by default again when it is listed later", async () => {
  const h = await withList([WS_A, WS_B]);
  h.receive(
    frame({
      type: "workspace.subscribe_refused",
      workspaceId: WS_A,
      code: "not_found",
    }),
  );
  expect(h.state.selectedWorkspaceId).toBe(WS_B);
  await h.answer("listWorkspaces", ok(workspaceList(WS_B)));
  // The person rejoined, for example on another device: the next list
  // holds it first, and the removal of the selected one selects it.
  h.receive(
    frame({
      type: "account.removed_from_workspace",
      workspaceId: WS_B,
      removedAt: AT,
    }),
  );
  await h.answer("listWorkspaces", ok(workspaceList(WS_A)));
  expect(h.state.selectedWorkspaceId).toBe(WS_A);
  expect([...h.requested]).toEqual([WS_A]);
});

test("workspace.unsubscribed with membership_ended unsubscribes, selects the next workspace, and reloads the list", async () => {
  const h = await withLiveWorkspace([WS_A, WS_B]);
  expect(h.service.openProject(PROJECT_1)).toBe(true);
  h.receive(
    frame({
      type: "workspace.unsubscribed",
      workspaceId: WS_A,
      reason: "membership_ended",
    }),
  );
  expect([...h.requested]).toEqual([WS_B]);
  expect(h.service.gateLive(WS_A)).toBe(false);
  expect(h.state).toMatchObject({
    selectedWorkspaceId: WS_B,
    workspaces: [{ id: WS_B }],
    projects: [],
    openProjectId: null,
    status: "loading",
  });
  expect(h.readNames()).toEqual(["listWorkspaces"]);
  await h.answer("listWorkspaces", ok(workspaceList(WS_B)));
  expect(h.state.selectedWorkspaceId).toBe(WS_B);
  // The membership of the last workspace ends: none is selected.
  h.receive(
    frame({
      type: "workspace.unsubscribed",
      workspaceId: WS_B,
      reason: "membership_ended",
    }),
  );
  expect([...h.requested]).toEqual([]);
  expect(h.state.selectedWorkspaceId).toBeNull();
  await h.answer("listWorkspaces", ok(workspaceList()));
  expect(h.state).toMatchObject({
    status: "ready",
    workspaces: [],
    selectedWorkspaceId: null,
  });
});

test("workspace.unsubscribed after a request ends the subscription until the next workspace.subscribed", async () => {
  const h = await withLiveWorkspace();
  // The answer for another workspace changes nothing.
  const revision = h.state.revision;
  h.receive(
    frame({
      type: "workspace.unsubscribed",
      workspaceId: WS_B,
      reason: "requested",
    }),
  );
  expect(h.service.gateLive(WS_A)).toBe(true);
  expect(h.state.revision).toBe(revision);
  const seen = h.states.length;
  h.receive(
    frame({
      type: "workspace.unsubscribed",
      workspaceId: WS_A,
      reason: "requested",
    }),
  );
  expect(h.service.gateLive(WS_A)).toBe(false);
  // The listeners learn that the gate went down.
  expect(h.state.revision).toBeGreaterThan(revision);
  expect(h.states.slice(seen)).toEqual([h.state]);
  expect([...h.requested]).toEqual([WS_A]);
  expect(h.reads).toEqual([]);
  h.receive(subscribed());
  await h.answerReload();
  expect(h.service.gateLive(WS_A)).toBe(true);
});

test("account.removed_from_workspace drops the workspace and reloads the list", async () => {
  const h = await withLiveWorkspace([WS_A, WS_B, WS_C]);
  // Another workspace: the selection stays.
  h.receive(
    frame({
      type: "account.removed_from_workspace",
      workspaceId: WS_B,
      removedAt: AT,
    }),
  );
  expect(h.state.selectedWorkspaceId).toBe(WS_A);
  expect(h.state.workspaces.map((w) => w.id)).toEqual([WS_A, WS_C]);
  expect(h.service.gateLive(WS_A)).toBe(true);
  expect(h.readNames()).toEqual(["listWorkspaces"]);
  await h.answer("listWorkspaces", ok(workspaceList(WS_A, WS_C)));
  // The selected workspace.
  h.receive(
    frame({
      type: "account.removed_from_workspace",
      workspaceId: WS_A,
      removedAt: AT,
    }),
  );
  expect([...h.requested]).toEqual([WS_C]);
  expect(h.state.selectedWorkspaceId).toBe(WS_C);
  expect(h.readNames()).toEqual(["listWorkspaces"]);
});

test("reloadList loads the list again, merged with a load on its way, keeps the selection, and reads nothing without a device or after close", async () => {
  const h = await withLiveWorkspace([WS_A]);
  expect(h.service.reloadList()).toBe(true);
  expect(h.readNames()).toEqual(["listWorkspaces"]);
  // A second request while the load is on its way drops its answer.
  expect(h.service.reloadList()).toBe(true);
  expect(h.readNames()).toEqual(["listWorkspaces"]);
  await h.answer("listWorkspaces", ok(workspaceList(WS_A)));
  expect(h.readNames()).toEqual(["listWorkspaces"]);
  // The newer answer holds the workspace that an accepted invitation joined.
  await h.answer("listWorkspaces", ok(workspaceList(WS_B, WS_A)));
  expect(h.state.workspaces.map((w) => w.id)).toEqual([WS_B, WS_A]);
  expect(h.state.selectedWorkspaceId).toBe(WS_A);
  expect(h.service.gateLive(WS_A)).toBe(true);
  expect(h.reads).toEqual([]);

  h.setAccount(SIGNED_OUT);
  expect(h.service.reloadList()).toBe(false);
  h.service.close();
  expect(h.service.reloadList()).toBe(false);
  expect(h.reads).toEqual([]);
});

test("addWorkspace puts a created workspace first at once, with the account's own person, keeps the selection, and loads the list again", async () => {
  const h = await withLiveWorkspace([WS_A]);
  const revision = h.state.revision;
  expect(
    h.service.addWorkspace(
      { id: WS_C, name: WORKSPACE_NAMES[WS_C] as string },
      NEW_MEMBER,
    ),
  ).toBe(true);
  // The list shows it before any read answered, the newest first.
  expect(h.state.workspaces).toEqual([
    { id: WS_C, name: "Workspace Gamma" },
    { id: WS_A, name: "Workspace Alpha" },
  ]);
  expect(h.state.revision).toBeGreaterThan(revision);
  expect(h.service.ownMemberId(WS_C)).toBe(NEW_MEMBER);
  // Selecting is the caller's: nothing is subscribed or selected here.
  expect(h.state.selectedWorkspaceId).toBe(WS_A);
  expect(h.frames).toEqual([`subscribe ${WS_A}`]);
  expect(h.readNames()).toEqual(["listWorkspaces"]);
  // The created workspace can be selected at once.
  expect(h.service.select(WS_C)).toBe(true);
  expect(h.frames).toEqual([
    `subscribe ${WS_A}`,
    `unsubscribe ${WS_A}`,
    `subscribe ${WS_C}`,
  ]);
  // The list's answer holds it in the server's order.
  await h.answer("listWorkspaces", ok(workspaceList(WS_C, WS_A)));
  expect(h.state.workspaces.map((w) => w.id)).toEqual([WS_C, WS_A]);
  expect(h.state.selectedWorkspaceId).toBe(WS_C);
  expect(h.reads.map((read) => read.name)).toEqual([]);
  for (const name of NAMES) {
    expect(h.logs.join("\n")).not.toContain(name);
  }
});

test("addWorkspace drops the answer of a load that was on its way, because it may have read before the create, and keeps a listed workspace in its place", async () => {
  const h = await withLiveWorkspace([WS_A, WS_B]);
  expect(h.service.reloadList()).toBe(true);
  expect(h.readNames()).toEqual(["listWorkspaces"]);
  expect(
    h.service.addWorkspace(
      { id: WS_C, name: WORKSPACE_NAMES[WS_C] as string },
      NEW_MEMBER,
    ),
  ).toBe(true);
  expect(h.state.workspaces.map((w) => w.id)).toEqual([WS_C, WS_A, WS_B]);
  // The older answer does not hold it; it is dropped, and the list loads
  // again.
  await h.answer("listWorkspaces", ok(workspaceList(WS_A, WS_B)));
  expect(h.state.workspaces.map((w) => w.id)).toEqual([WS_C, WS_A, WS_B]);
  expect(h.readNames()).toEqual(["listWorkspaces"]);
  await h.answer("listWorkspaces", ok(workspaceList(WS_C, WS_A, WS_B)));
  expect(h.state.workspaces.map((w) => w.id)).toEqual([WS_C, WS_A, WS_B]);

  // A workspace that the list holds already keeps its place.
  expect(
    h.service.addWorkspace({ id: WS_B, name: "Workspace Beta" }, MEMBER),
  ).toBe(true);
  expect(h.state.workspaces.map((w) => w.id)).toEqual([WS_C, WS_A, WS_B]);
  expect(h.service.ownMemberId(WS_B)).toBe(MEMBER);
  await h.answer("listWorkspaces", ok(workspaceList(WS_C, WS_A, WS_B)));
  expect(h.reads).toEqual([]);
});

test("addWorkspace changes nothing and reads nothing without a signed-in device or after close", async () => {
  const h = await withLiveWorkspace([WS_A]);
  h.setAccount(SIGNED_OUT);
  const state = h.state;
  expect(
    h.service.addWorkspace({ id: WS_C, name: "Workspace Gamma" }, NEW_MEMBER),
  ).toBe(false);
  expect(h.state).toBe(state);
  expect(h.service.ownMemberId(WS_C)).toBeNull();
  h.service.close();
  expect(
    h.service.addWorkspace({ id: WS_C, name: "Workspace Gamma" }, NEW_MEMBER),
  ).toBe(false);
  expect(h.reads).toEqual([]);
});

test("ownMemberId gives the account's own person of each listed workspace, and listLoaded says whether the list answered", async () => {
  const h = new Harness();
  expect(h.service.ownMemberId(WS_A)).toBeNull();
  expect(h.service.listLoaded()).toBe(false);
  h.setConnection("connected");
  // A failed first load leaves it false; a created workspace alone does not
  // make it true.
  await h.answer("listWorkspaces", failure("unavailable"));
  expect(h.service.listLoaded()).toBe(false);
  h.service.addWorkspace({ id: WS_C, name: "Workspace Gamma" }, NEW_MEMBER);
  expect(h.service.ownMemberId(WS_C)).toBe(NEW_MEMBER);
  expect(h.service.listLoaded()).toBe(false);
  await h.answer(
    "listWorkspaces",
    ok(
      WorkspaceListResponseSchema.parse({
        workspaces: [
          {
            workspace: { id: WS_A, name: WORKSPACE_NAMES[WS_A] },
            member: memberOf(WS_A, OWNER, "Ada Owner", "owner", USER_ID),
          },
          {
            workspace: { id: WS_B, name: WORKSPACE_NAMES[WS_B] },
            member: memberOf(WS_B, MEMBER, "Ada Owner", "member", USER_ID),
          },
        ],
      }),
    ),
  );
  expect(h.service.ownMemberId(WS_A)).toBe(OWNER);
  expect(h.service.ownMemberId(WS_B)).toBe(MEMBER);
  expect(h.service.ownMemberId(WS_C)).toBeNull();
  expect(h.service.listLoaded()).toBe(true);

  // An ended membership forgets it at once; the next list replaces them.
  h.receive(
    frame({
      type: "account.removed_from_workspace",
      workspaceId: WS_B,
      removedAt: AT,
    }),
  );
  expect(h.service.ownMemberId(WS_B)).toBeNull();
  expect(h.service.ownMemberId(WS_A)).toBe(OWNER);
  await h.answer("listWorkspaces", ok(workspaceList(WS_C)));
  expect(h.service.ownMemberId(WS_A)).toBeNull();
  expect(h.service.ownMemberId(WS_C)).toBe(OWNER);

  // A sign-out forgets them, and so does close.
  h.setAccount(SIGNED_OUT);
  expect(h.service.ownMemberId(WS_C)).toBeNull();
  expect(h.service.listLoaded()).toBe(false);
  const g = await withList([WS_A]);
  expect(g.service.ownMemberId(WS_A)).toBe(OWNER);
  expect(g.service.listLoaded()).toBe(true);
  g.service.close();
  expect(g.service.ownMemberId(WS_A)).toBeNull();
  expect(g.service.listLoaded()).toBe(false);
});

test("ownRole gives the role of the account's own person in each listed workspace from the list, not another person's role or the selected workspace's events", async () => {
  const h = new Harness();
  expect(h.service.ownRole(WS_A)).toBeNull();
  expect(h.service.listGeneration()).toBe(0);
  h.setConnection("connected");
  // The account's own person is a member of A, which another person owns,
  // and an admin of B.
  await h.answer(
    "listWorkspaces",
    ok(
      WorkspaceListResponseSchema.parse({
        workspaces: [
          {
            workspace: { id: WS_A, name: WORKSPACE_NAMES[WS_A] },
            member: memberOf(WS_A, MEMBER, "Grace Member", "member", USER_ID),
          },
          {
            workspace: { id: WS_B, name: WORKSPACE_NAMES[WS_B] },
            member: memberOf(WS_B, MEMBER, "Grace Member", "admin", USER_ID),
          },
        ],
      }),
    ),
  );
  expect(h.service.listGeneration()).toBe(1);
  expect(h.service.ownRole(WS_A)).toBe("member");
  expect(h.service.ownRole(WS_B)).toBe("admin");
  expect(h.service.ownRole(WS_C)).toBeNull();
  // A's people name another person as its owner; the own role stays.
  h.receive(subscribed());
  await h.answerReload();
  expect(h.service.people().find((person) => person.role === "owner")?.id).toBe(
    OWNER,
  );
  expect(h.service.ownRole(WS_A)).toBe("member");
  // An event of the selected workspace changes its people, not the list's
  // role, which the next list gives.
  h.receive(
    event("workspace.member.role_changed", { memberId: MEMBER, role: "admin" }),
  );
  expect(h.service.ownRole(WS_A)).toBe("member");
  expect(h.service.listGeneration()).toBe(1);

  // An ended membership forgets it at once, and a create's workspace has
  // none until the list holds it.
  h.receive(
    frame({
      type: "account.removed_from_workspace",
      workspaceId: WS_B,
      removedAt: AT,
    }),
  );
  expect(h.service.ownRole(WS_B)).toBeNull();
  expect(h.service.listGeneration()).toBe(1);
  // The list loads again after the removal.
  await h.answer("listWorkspaces", ok(workspaceList(WS_A)));
  expect(h.service.listGeneration()).toBe(2);
  expect(h.service.ownRole(WS_A)).toBe("owner");
  expect(
    h.service.addWorkspace({ id: WS_C, name: "Workspace Gamma" }, NEW_MEMBER),
  ).toBe(true);
  expect(h.service.ownRole(WS_C)).toBeNull();
  // A create that names another own person in a listed workspace forgets
  // the role of the list's person.
  expect(
    h.service.addWorkspace({ id: WS_A, name: "Workspace Alpha" }, NEW_MEMBER),
  ).toBe(true);
  expect(h.service.ownRole(WS_A)).toBeNull();
  // The second create drops the answer of the first one's load.
  await h.answer("listWorkspaces", ok(workspaceList(WS_A)));
  expect(h.service.ownRole(WS_A)).toBeNull();
  await h.answer("listWorkspaces", ok(workspaceList(WS_C, WS_A)));
  expect(h.service.ownRole(WS_C)).toBe("owner");
  expect(h.service.ownRole(WS_A)).toBe("owner");
  expect(h.service.listGeneration()).toBe(3);
});

test("listGeneration grows with every answer of the list that loads, also an equal one, and with every sign-out and every other device, but not with a failed load", async () => {
  const h = await withList([WS_A]);
  expect(h.service.listGeneration()).toBe(1);
  expect(h.service.reloadList()).toBe(true);
  await h.answer("listWorkspaces", failure("unavailable"));
  expect(h.service.listGeneration()).toBe(1);
  h.fire(WORKSPACE_RETRY_BASE_MS);
  await h.answer("listWorkspaces", ok(workspaceList(WS_A)));
  expect(h.service.listGeneration()).toBe(2);
  // A reconnect loads the list again.
  h.setConnection("offline");
  h.setConnection("connected");
  await h.answer("listWorkspaces", ok(workspaceList(WS_A)));
  expect(h.service.listGeneration()).toBe(3);
  // Another device resets the list and loads it again.
  h.setAccount(accountStatus({}, OTHER_DEVICE_ID));
  expect(h.service.listGeneration()).toBe(4);
  expect(h.service.ownRole(WS_A)).toBeNull();
  await h.answer("listWorkspaces", ok(workspaceList(WS_A)));
  expect(h.service.listGeneration()).toBe(5);
  expect(h.service.ownRole(WS_A)).toBe("owner");
  // A sign-out forgets the roles; close answers no role.
  h.setAccount(SIGNED_OUT);
  expect(h.service.listGeneration()).toBe(6);
  expect(h.service.ownRole(WS_A)).toBeNull();
  const g = await withList([WS_A]);
  g.service.close();
  expect(g.service.ownRole(WS_A)).toBeNull();
});

test("a trigger during a list load drops its answer and loads again", async () => {
  const h = await withList([WS_A, WS_B]);
  h.receive(
    frame({
      type: "account.removed_from_workspace",
      workspaceId: WS_B,
      removedAt: AT,
    }),
  );
  h.receive(
    frame({
      type: "account.join_request_decided",
      joinRequestId: JOIN_REQUEST_ID,
      workspaceId: WS_C,
      decision: "approved",
      decidedAt: AT,
    }),
  );
  // One load at a time.
  expect(h.readNames()).toEqual(["listWorkspaces"]);
  await h.answer("listWorkspaces", ok(workspaceList(WS_A, WS_B)));
  expect(h.state.workspaces.map((w) => w.id)).toEqual([WS_A]);
  expect(h.readNames()).toEqual(["listWorkspaces"]);
  await h.answer("listWorkspaces", ok(workspaceList(WS_C, WS_A)));
  expect(h.state.workspaces.map((w) => w.id)).toEqual([WS_C, WS_A]);
  // The selection stays while it is listed.
  expect(h.state.selectedWorkspaceId).toBe(WS_A);
});

test("an approved join request reloads the list; a denied one does not", async () => {
  const h = await withList([]);
  expect(h.state).toMatchObject({ status: "ready", selectedWorkspaceId: null });
  h.receive(
    frame({
      type: "account.join_request_decided",
      joinRequestId: JOIN_REQUEST_ID,
      workspaceId: WS_A,
      decision: "denied",
      decidedAt: AT,
    }),
  );
  expect(h.reads).toEqual([]);
  h.receive(
    frame({
      type: "account.join_request_decided",
      joinRequestId: JOIN_REQUEST_ID,
      workspaceId: WS_A,
      decision: "approved",
      decidedAt: AT,
    }),
  );
  expect(h.readNames()).toEqual(["listWorkspaces"]);
  await h.answer("listWorkspaces", ok(workspaceList(WS_A)));
  expect(h.state.selectedWorkspaceId).toBe(WS_A);
  expect([...h.requested]).toEqual([WS_A]);
});

test("the retry delays", () => {
  expect(
    [0, 1, 2, 3, 4, 5, 6, 40].map((n) => workspaceRetryDelayMs(n, "failed")),
  ).toEqual([2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000]);
  expect(workspaceRetryDelayMs(0, "rate_limited")).toBe(RATE_LIMITED_RETRY_MS);
  expect(RATE_LIMITED_RETRY_MS).toBe(60_000);
  expect(WORKSPACE_RETRY_BASE_MS).toBe(2_000);
  expect(WORKSPACE_RETRY_MAX_MS).toBe(60_000);
});

test("a failed list load is retried with a backoff, and after 60 seconds after rate_limited", async () => {
  const h = new Harness();
  h.setConnection("connected");
  await h.answer("listWorkspaces", failure("unavailable"));
  expect(h.state).toMatchObject({
    status: "unavailable",
    problem: "unavailable",
  });
  expect(h.reads).toEqual([]);
  h.fire(2_000);
  await h.answer("listWorkspaces", failure("failed"));
  expect(h.state.problem).toBe("failed");
  h.fire(4_000);
  await h.answer("listWorkspaces", failure("rate_limited"));
  expect(h.state.problem).toBe("rate_limited");
  h.fire(60_000);
  await h.answer("listWorkspaces", failure("unavailable"));
  h.fire(16_000);
  await h.answer("listWorkspaces", ok(workspaceList(WS_A)));
  expect(h.state).toMatchObject({
    status: "loading",
    selectedWorkspaceId: WS_A,
  });
  expect(h.state).not.toHaveProperty("problem");
  // The count starts again after a success.
  h.setConnection("offline");
  h.setConnection("connected");
  await h.answer("listWorkspaces", failure("unavailable"));
  h.fire(2_000);
  expect(h.readNames()).toEqual(["listWorkspaces"]);
});

test("a list load that fails after the connection was lost schedules no retry", async () => {
  const h = new Harness();
  h.setConnection("connected");
  h.setConnection("connecting");
  await h.answer("listWorkspaces", failure("unavailable"));
  expect(h.state).toMatchObject({
    status: "unavailable",
    problem: "unavailable",
  });
  expect(h.timers).toEqual([]);
  h.setConnection("connected");
  expect(h.readNames()).toEqual(["listWorkspaces"]);
});

test("a lost connection cancels the list retry; the next connect loads at once", async () => {
  const h = new Harness();
  h.setConnection("connected");
  await h.answer("listWorkspaces", failure("unavailable"));
  expect(h.openTimers()).toHaveLength(1);
  h.setConnection("connecting");
  expect(h.openTimers()).toHaveLength(0);
  h.setConnection("connected");
  expect(h.readNames()).toEqual(["listWorkspaces"]);
});

test("a failed reload of the workspace is retried with a backoff; events keep waiting", async () => {
  const h = await withList();
  h.receive(subscribed());
  await h.answerReload(failure("unavailable"), ok(projectList([PROJECT_1])));
  expect(h.state).toMatchObject({
    status: "unavailable",
    problem: "unavailable",
  });
  expect(h.service.gateLive(WS_A)).toBe(false);
  h.receive(
    event("workspace.project.created", { project: project(PROJECT_2) }),
  );
  h.fire(2_000);
  await h.answerReload(ok(workspaceView()), failure("rate_limited"));
  expect(h.state.problem).toBe("rate_limited");
  h.fire(60_000);
  // An answer for another workspace is refused.
  await h.answerReload(ok(workspaceView(WS_B)), ok(projectList([PROJECT_1])));
  expect(h.state.problem).toBe("failed");
  h.fire(8_000);
  await h.answerReload();
  expect(h.state).toMatchObject({ status: "ready" });
  expect(h.state.projects.map((p) => p.id)).toEqual([PROJECT_1, PROJECT_2]);
  expect(h.service.gateLive(WS_A)).toBe(true);
  expect(h.openTimers()).toEqual([]);
  // The backoff starts again after a success.
  h.receive(subscribed());
  await h.answerReload(failure("unavailable"), ok(projectList([PROJECT_1])));
  h.fire(2_000);
  expect(h.readNames()).toEqual(["getWorkspace", "listProjects"]);
});

test("a list load that the account service held back is no failure: the list says that it loads, and loads as soon as reads go on", async () => {
  const h = new Harness();
  h.setConnection("connected");
  await h.answer("listWorkspaces", HELD_BACK);
  expect(h.state).toMatchObject({ status: "loading", workspaces: [] });
  expect(h.state).not.toHaveProperty("problem");
  expect(h.timers).toEqual([]);
  expect(h.reads).toEqual([]);

  // Held back again, for example by a second confirmation.
  h.resumeReads();
  expect(h.readNames()).toEqual(["listWorkspaces"]);
  await h.answer("listWorkspaces", HELD_BACK);
  expect(h.state.status).toBe("loading");
  h.resumeReads();
  await h.answer("listWorkspaces", ok(workspaceList(WS_A)));
  expect(h.state.workspaces.map(({ id }) => id)).toEqual([WS_A]);

  // Nothing waits any more.
  h.resumeReads();
  expect(h.reads).toEqual([]);
});

test("a list load or a reload of the workspace whose answer an account action overtook is no failure, and loads as soon as reads go on", async () => {
  const h = await withLiveWorkspace();
  const shown = h.state;
  h.service.reloadList();
  await h.answer("listWorkspaces", workspaceReadOvertaken());
  h.receive(subscribed(WS_A));
  await h.answer("getWorkspace", workspaceReadOvertaken());
  await h.answer("listProjects", workspaceReadOvertaken());
  expect(h.state.status).toBe(shown.status);
  expect(h.state).not.toHaveProperty("problem");
  expect(h.openTimers()).toEqual([]);
  expect(h.reads).toEqual([]);
  h.resumeReads();
  expect(h.readNames()).toEqual([
    "listWorkspaces",
    "getWorkspace",
    "listProjects",
  ]);
});

test("a list load that was held back keeps what was loaded, and a failure from before it, until reads go on", async () => {
  const h = await withLiveWorkspace();
  const shown = h.state;
  expect(shown.status).toBe("ready");
  h.service.reloadList();
  await h.answer("listWorkspaces", HELD_BACK);
  expect(h.state).toBe(shown);
  h.resumeReads();
  await h.answer("listWorkspaces", failure("unavailable"));
  expect(h.state).toMatchObject({
    status: "unavailable",
    problem: "unavailable",
  });

  // The retry is held back: the failure before it is still the last answer.
  h.fire(2_000);
  await h.answer("listWorkspaces", HELD_BACK);
  expect(h.state).toMatchObject({
    status: "unavailable",
    problem: "unavailable",
  });
  expect(h.openTimers()).toEqual([]);
  h.resumeReads();
  // The held-back load counts as no failure in the backoff.
  await h.answer("listWorkspaces", failure("unavailable"));
  h.fire(4_000);
  await h.answer("listWorkspaces", ok(workspaceList(WS_A, WS_B)));
  expect(h.state.status).toBe("ready");
});

test("a load that was held back is not left waiting when reads went on before its answer arrived", async () => {
  const h = new Harness();
  h.setConnection("connected");
  h.resumeReads();
  expect(h.readNames()).toEqual(["listWorkspaces"]);
  await h.answer("listWorkspaces", HELD_BACK);
  expect(h.readNames()).toEqual(["listWorkspaces"]);
  await h.answer("listWorkspaces", ok(workspaceList(WS_A)));

  h.receive(subscribed());
  h.resumeReads();
  await h.answerReload(HELD_BACK, HELD_BACK);
  await h.answerReload();
  expect(h.state.status).toBe("ready");
  expect(h.reads).toEqual([]);
  expect(h.timers).toEqual([]);
});

test("a reload of the workspace that was held back is no failure: the events keep waiting, and it reloads as soon as reads go on", async () => {
  const h = await withList();
  h.receive(subscribed());
  await h.answerReload(HELD_BACK, HELD_BACK);
  expect(h.state).toMatchObject({ status: "loading", projects: [] });
  expect(h.state).not.toHaveProperty("problem");
  expect(h.service.gateLive(WS_A)).toBe(false);
  expect(h.timers).toEqual([]);
  h.receive(
    event("workspace.project.created", { project: project(PROJECT_2) }),
  );
  // A reload that is asked for meanwhile waits with it.
  expect(h.service.reload(WS_A)).toBe(true);
  expect(h.reads).toEqual([]);

  h.resumeReads();
  await h.answerReload();
  expect(h.state.status).toBe("ready");
  expect(h.state.projects.map(({ id }) => id)).toEqual([PROJECT_1, PROJECT_2]);
  expect(h.service.gateLive(WS_A)).toBe(true);

  // A later reload keeps what was loaded.
  h.service.reload(WS_A);
  await h.answerReload(HELD_BACK, HELD_BACK);
  expect(h.state).toMatchObject({ status: "ready" });
  expect(h.state.projects.map(({ id }) => id)).toEqual([PROJECT_1, PROJECT_2]);
  h.resumeReads();
  await h.answerReload();
  expect(h.service.gateLive(WS_A)).toBe(true);
  h.resumeReads();
  expect(h.reads).toEqual([]);
});

test("a reload with one read that failed and one that was held back keeps the backoff of the failure", async () => {
  const h = await withList();
  h.receive(subscribed());
  await h.answerReload(failure("rate_limited"), HELD_BACK);
  expect(h.state).toMatchObject({
    status: "unavailable",
    problem: "rate_limited",
  });
  h.resumeReads();
  expect(h.reads).toEqual([]);
  h.fire(60_000);
  await h.answerReload(HELD_BACK, failure("failed"));
  expect(h.state.problem).toBe("failed");
  h.resumeReads();
  expect(h.reads).toEqual([]);
  h.fire(4_000);

  // Held back with an answer beside it: no failure, so no timer.
  await h.answerReload(ok(workspaceView()), HELD_BACK);
  expect(h.openTimers()).toEqual([]);
  h.resumeReads();
  await h.answerReload();
  expect(h.state.status).toBe("ready");
});

test("a lost connection, a switch, and a sign-out end the wait of a load that was held back", async () => {
  const h = await withLiveWorkspace();
  h.service.reloadList();
  h.service.reload(WS_A);
  await h.answer("listWorkspaces", HELD_BACK);
  await h.answerReload(HELD_BACK, HELD_BACK);
  h.setConnection("connecting");
  h.resumeReads();
  expect(h.reads).toEqual([]);
  h.setConnection("connected");
  expect(h.readNames()).toEqual(["listWorkspaces"]);
  // Offline, the next `connected` loads anyway.
  h.setConnection("connecting");
  await h.answer("listWorkspaces", HELD_BACK);
  h.resumeReads();
  expect(h.reads).toEqual([]);
  h.setConnection("connected");
  await h.answer("listWorkspaces", ok(workspaceList(WS_A, WS_B)));

  h.receive(subscribed());
  await h.answerReload(HELD_BACK, HELD_BACK);
  h.service.select(WS_B);
  h.resumeReads();
  expect(h.reads).toEqual([]);

  h.service.reloadList();
  await h.answer("listWorkspaces", HELD_BACK);
  h.setAccount(SIGNED_OUT);
  h.resumeReads();
  expect(h.reads).toEqual([]);
  h.service.close();
  expect(h.resumeListeners.size).toBe(0);
});

test("projects of another workspace are refused", async () => {
  const h = await withList();
  h.receive(subscribed());
  await h.answerReload(ok(workspaceView()), ok(projectList([PROJECT_3], WS_B)));
  expect(h.state).toMatchObject({
    status: "unavailable",
    problem: "failed",
    projects: [],
  });
  expect(h.service.gateLive(WS_A)).toBe(false);
  expect(h.service.openProject(PROJECT_3)).toBe(false);
  expect(h.state.openProjectId).toBeNull();
});

test("not_found for the workspace reloads the list too", async () => {
  const h = await withList();
  h.receive(subscribed());
  await h.answerReload(failure("not_found"), failure("not_found"));
  expect(h.readNames()).toEqual(["listWorkspaces"]);
  await h.answer("listWorkspaces", ok(workspaceList(WS_B)));
  expect(h.state.selectedWorkspaceId).toBe(WS_B);
  // The retry of the previous workspace was cancelled with the selection.
  expect(h.openTimers()).toEqual([]);
});

test("too many waiting events reload the workspace after a backoff", async () => {
  const h = await withList();
  h.receive(subscribed());
  for (let n = 0; n <= MAX_BUFFERED_EVENTS; n += 1) {
    h.receive(
      event("workspace.project.renamed", {
        projectId: PROJECT_1,
        name: "Project One Renamed",
      }),
    );
  }
  expect(h.logs).toContain(
    "Too many workspace events waited; the workspace reloads.",
  );
  // The open reload is stale.
  await h.answerReload();
  expect(h.service.gateLive(WS_A)).toBe(false);
  expect(h.state.projects).toEqual([]);
  h.fire(2_000);
  expect(h.readNames()).toEqual(["getWorkspace", "listProjects"]);
  await h.answerReload();
  expect(h.service.gateLive(WS_A)).toBe(true);
});

test("a sign-out resets everything and drops the answers on their way", async () => {
  const h = await withLiveWorkspace();
  h.service.openProject(PROJECT_1);
  h.receive(subscribed());
  h.setConnection("offline");
  h.setAccount(SIGNED_OUT);
  expect(h.state).toEqual({
    revision: h.state.revision,
    status: "signed_out",
    workspaces: [],
    selectedWorkspaceId: null,
    projects: [],
    openProjectId: null,
  });
  expect([...h.requested]).toEqual([]);
  expect(h.service.memberName(MEMBER)).toBe(UNKNOWN_MEMBER_NAME);
  expect(h.service.gateLive(WS_A)).toBe(false);
  expect(h.service.select(WS_A)).toBe(false);
  const revision = h.state.revision;
  await h.answerReload();
  expect(h.state.revision).toBe(revision);
  expect(h.state.projects).toEqual([]);

  // A pending list load and a retry are dropped as well.
  const g = new Harness();
  g.setConnection("connected");
  await g.answer("listWorkspaces", failure("unavailable"));
  g.fire(2_000);
  g.setAccount(SIGNED_OUT);
  await g.answer("listWorkspaces", ok(workspaceList(WS_A)));
  expect(g.state.workspaces).toEqual([]);
  expect(g.openTimers()).toEqual([]);
  expect([...g.requested]).toEqual([]);
});

test("another device resets the state and loads again once connected", async () => {
  const h = await withLiveWorkspace();
  h.setConnection("connecting");
  h.setAccount(accountStatus({}, OTHER_DEVICE_ID));
  expect(h.state).toMatchObject({
    status: "loading",
    workspaces: [],
    selectedWorkspaceId: null,
  });
  expect([...h.requested]).toEqual([]);
  expect(h.reads).toEqual([]);
  h.setConnection("connected");
  expect(h.readNames()).toEqual(["listWorkspaces"]);
  // A change that keeps the device changes nothing.
  const revision = h.state.revision;
  h.setAccount(accountStatus({ revision: 7 }, OTHER_DEVICE_ID));
  expect(h.state.revision).toBe(revision);
});

test("while the device record cannot be read, the workspaces, the selection, and the open project stay and nothing is read, and the list loads again once the device is back", async () => {
  const h = await withLiveWorkspace();
  h.service.select(WS_B);
  h.receive(subscribed(WS_B));
  await h.answerReload(
    ok(workspaceView(WS_B)),
    ok(projectList([PROJECT_1], WS_B)),
  );
  h.service.openProject(PROJECT_1);
  h.states.length = 0;

  // The connection client closes the connection for the same status.
  h.setAccount(RECORD_UNREAD);
  h.setConnection("offline");
  expect(h.state).toMatchObject({
    status: "ready",
    selectedWorkspaceId: WS_B,
    openProjectId: PROJECT_1,
  });
  expect(h.state.workspaces.map((held) => held.id)).toEqual([WS_A, WS_B]);
  expect([...h.requested]).toEqual([WS_B]);
  expect(h.reads).toEqual([]);

  h.setAccount(accountStatus());
  h.setConnection("connected");
  await h.answer("listWorkspaces", ok(workspaceList(WS_A, WS_B)));
  h.receive(subscribed(WS_B));
  await h.answerReload(
    ok(workspaceView(WS_B)),
    ok(projectList([PROJECT_1], WS_B)),
  );
  expect(h.service.gateLive(WS_B)).toBe(true);
  // No state on the way named another selection, or no device: the screens
  // drop what the person typed then.
  for (const state of [...h.states, h.state]) {
    expect(state).toMatchObject({
      status: "ready",
      selectedWorkspaceId: WS_B,
      openProjectId: PROJECT_1,
    });
  }
});

test("what stayed while the device record could not be read is dropped as soon as the status names a sign-out, no account, another device, or a device that ended", async () => {
  for (const status of [
    accountStatus({ ...RECORD_UNREAD, account: { kind: "hidden" } }),
    accountStatus({ ...RECORD_UNREAD, account: { kind: "signed_out" } }),
    accountStatus({ device: "unavailable" }, OTHER_DEVICE_ID),
    accountStatus({}, OTHER_DEVICE_ID),
    SIGNED_OUT,
    accountStatus({ device: "sign_in_required" }),
    accountStatus({ device: "removal_pending" }),
    accountStatus({ device: "removed" }),
    accountStatus({ device: "revoked" }),
  ]) {
    const h = await withLiveWorkspace();
    h.setAccount(RECORD_UNREAD);
    h.setConnection("offline");
    expect(h.state.selectedWorkspaceId).toBe(WS_A);
    h.setAccount(status);
    expect(h.state).toMatchObject({
      workspaces: [],
      selectedWorkspaceId: null,
      projects: [],
    });
    expect([...h.requested]).toEqual([]);
  }
});

test("a device whose record cannot be read is not signed in for a service that holds no device", () => {
  const h = new Harness(RECORD_UNREAD);
  h.setConnection("connected");
  expect(h.state.status).toBe("signed_out");
  expect(h.reads).toEqual([]);
});

test("a renewal of the sign-in, also after an attempt refused for another GitHub account, keeps the workspaces, the selection, the subscription, and the open project (D4)", async () => {
  const h = await withLiveWorkspace();
  h.service.openProject(PROJECT_1);
  const before = h.state;
  const reads = h.reads.length;

  // The renewal is a sign-in of the same device: the status shows it run
  // and then names a new end of the sign-in, for the same device.
  // A first attempt in a browser with another GitHub account was refused,
  // and the device stayed signed in.
  h.setAccount(accountStatus({ signIn: { kind: "starting" } }));
  h.setAccount(
    accountStatus({
      lastOutcome: { code: "device_account_mismatch", deviceLogin: "octocat" },
    }),
  );
  h.setAccount(accountStatus({ signIn: { kind: "starting" } }));
  h.setAccount(accountStatus({ signIn: { kind: "completing" } }));
  const renewed = accountStatus().account as Extract<
    AccountStatus["account"],
    { kind: "signed_in" }
  >;
  h.setAccount(
    accountStatus({
      account: { ...renewed, signInExpiresAt: "2026-12-09T10:00:00.000Z" },
      lastOutcome: { code: "signed_in" },
    }),
  );

  expect(h.state).toBe(before);
  expect(h.state.openProjectId).toBe(PROJECT_1);
  expect([...h.requested]).toEqual([WS_A]);
  expect(h.service.gateLive(WS_A)).toBe(true);
  expect(h.reads.length).toBe(reads);
});

test("another device while a list load is open and connected loads a fresh list for it", async () => {
  const h = new Harness();
  h.setConnection("connected");
  const earlier = h.take("listWorkspaces");
  h.setAccount(accountStatus({}, OTHER_DEVICE_ID));
  expect(h.readNames()).toEqual(["listWorkspaces"]);
  earlier.answer(ok(workspaceList(WS_B)));
  await settle();
  expect(h.state.workspaces).toEqual([]);
  await h.answer("listWorkspaces", ok(workspaceList(WS_A)));
  expect(h.state).toMatchObject({
    workspaces: [{ id: WS_A }],
    selectedWorkspaceId: WS_A,
  });
  expect([...h.requested]).toEqual([WS_A]);
});

test("only a project of the selected workspace opens, and a vanished one closes", async () => {
  const h = await withList();
  expect(h.service.openProject(PROJECT_1)).toBe(false);
  h.receive(subscribed());
  await h.answerReload(
    ok(workspaceView()),
    ok(projectList([PROJECT_1, PROJECT_2])),
  );
  expect(h.service.openProject(UNKNOWN_PROJECT)).toBe(false);
  expect(h.state.openProjectId).toBeNull();
  expect(h.service.openProject(PROJECT_2)).toBe(true);
  expect(h.state.openProjectId).toBe(PROJECT_2);
  // The project is gone after a reload.
  h.receive(subscribed());
  await h.answerReload(ok(workspaceView()), ok(projectList([PROJECT_1])));
  expect(h.state.openProjectId).toBeNull();
  expect(h.service.openProject(PROJECT_1)).toBe(true);
  expect(h.service.openProject(null)).toBe(true);
  expect(h.state.openProjectId).toBeNull();
  expect(h.service.openProject(PROJECT_1)).toBe(true);
  // Another workspace closes it.
  h.service.select(WS_B);
  expect(h.state).toMatchObject({ openProjectId: null, projects: [] });
  expect(h.service.openProject(PROJECT_1)).toBe(false);
});

test("a listener that throws is logged, and the others still get the state", async () => {
  const h = new Harness();
  const seen: number[] = [];
  h.service.onChange(() => {
    throw new Error("listener");
  });
  const remove = h.service.onChange((state) => seen.push(state.revision));
  h.setConnection("connected");
  await h.answer("listWorkspaces", ok(workspaceList(WS_A)));
  expect(seen.length).toBeGreaterThan(0);
  expect(h.logs).toContain("A workspace state listener failed.");
  remove();
  const count = seen.length;
  h.service.select(WS_A);
  h.receive(subscribed());
  expect(seen).toHaveLength(count);
});

test("a service created while the client is connected loads the list", () => {
  const h = new Harness(accountStatus(), "connected");
  expect(h.readNames()).toEqual(["listWorkspaces"]);
});

test("a listener that selects another workspace never lets a later listener see an older state", async () => {
  const h = await withList([WS_A, WS_B]);
  const order: number[] = [];
  let selectedOnce = false;
  h.service.onChange((state) => {
    if (!selectedOnce && state.selectedWorkspaceId === WS_A) {
      selectedOnce = true;
      h.service.select(WS_B);
    }
  });
  h.service.onChange((state) => order.push(state.revision));
  const presences: (readonly MemberId[] | null)[] = [];
  h.service.onPresenceChange(() => presences.push(h.service.onlineMemberIds()));
  h.receive(subscribed());
  expect(selectedOnce).toBe(true);
  expect(order.length).toBeGreaterThan(0);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(order.at(-1)).toBe(h.state.revision);
  expect(h.state.selectedWorkspaceId).toBe(WS_B);
  // The snapshot of A and its end in the switch are one notice, from the
  // switch's own publish, with the presence unknown.
  expect(presences).toEqual([null]);
});

test("a list answer after close subscribes nothing", async () => {
  const h = new Harness();
  h.setConnection("connected");
  h.service.close();
  await h.answer("listWorkspaces", ok(workspaceList(WS_A)));
  expect([...h.requested]).toEqual([]);
  expect(h.frames).toEqual([]);
  expect(h.service.selectedWorkspaceId()).toBeNull();
});

test("close stops listening and cancels the timers", async () => {
  const h = new Harness();
  h.setConnection("connected");
  await h.answer("listWorkspaces", failure("unavailable"));
  h.service.close();
  expect(h.openTimers()).toEqual([]);
  expect(h.accountListeners.size).toBe(0);
  expect(h.connectionListeners.size).toBe(0);
  expect(h.messageListeners.size).toBe(0);
  expect(h.service.select(WS_A)).toBe(false);
  h.service.close();
});

const moduleFolder = path.dirname(fileURLToPath(import.meta.url));

test("no log holds a name or an ID, and the service never logs with console", async () => {
  const h = await withList([WS_A, WS_B]);
  h.receive(subscribed());
  await h.answerReload(failure("not_found"), ok(projectList([PROJECT_1])));
  await h.answer("listWorkspaces", failure("rate_limited"));
  h.receive(
    frame({
      type: "workspace.subscribe_refused",
      workspaceId: WS_A,
      code: "not_found",
    }),
  );
  h.service.onChange(() => {
    throw new Error("Workspace Alpha");
  });
  await h.answer("listWorkspaces", ok(workspaceList(WS_A, WS_B)));
  expect(h.logs).toHaveLength(4);
  const text = h.logs.join("\n");
  for (const value of [
    ...NAMES,
    DEVICE_ID,
    USER_ID,
    OTHER_USER_ID,
    WS_A,
    WS_B,
    OWNER,
    MEMBER,
    PROJECT_1,
  ]) {
    expect(text).not.toContain(value);
  }
  const source = readFileSync(path.join(moduleFolder, "service.ts"), "utf8");
  expect(source).not.toMatch(/\bconsole\./);
  // The state holds no user ID either.
  expect(JSON.stringify(h.state)).not.toContain(USER_ID);
});
