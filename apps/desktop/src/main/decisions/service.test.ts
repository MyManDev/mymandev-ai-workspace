import {
  type AgentId,
  AgentListResponseSchema,
  AnswerDecisionRequestSchema,
  CreateDecisionRequestSchema,
  type Decision,
  type DecisionId,
  DecisionListResponseSchema,
  DecisionSchema,
  decodeServerMessage,
  LIMITS,
  type MemberId,
  type ProjectId,
  type RunId,
  type RunState,
  type WorkspaceId,
} from "@mymandev/protocol";
import { afterEach, describe, expect, test } from "vitest";
import type {
  AccountStatus,
  AnswerDecisionResult,
  ConnectionStatus,
} from "../../shared/ipc-contract.ts";
import type { RunAnswer, RunQuestion } from "../agents/run-questions.ts";
import type { AgentActivityState } from "../agents/service.ts";
import {
  type AnyWorkspaceActionFailure,
  DECISION_CREATION_FAILURES,
  WORKSPACE_ACTION_FAILURES,
  type WorkspaceActionName,
  workspaceActionFailed,
  workspaceActionHeldBack,
  type WorkspaceActionResult,
  workspaceActionSent,
} from "../api-actions.ts";
import {
  type WorkspaceReadFailure,
  workspaceReadHeldBack,
  type WorkspaceReadResult,
} from "../api-reads.ts";
import type { ServerMessage } from "../connection/client.ts";
import { MAX_BUFFERED_EVENTS } from "../workspace/resync.ts";
import {
  workspaceRetryDelayMs,
  type WorkspaceState,
} from "../workspace/service.ts";
import { ASKED_DECISION_MARGIN_MS } from "./asked.ts";
import {
  DECISION_HELD_BACK_WAIT_MS,
  DECISION_RESEND_DELAYS_MS,
  DECISION_RESEND_WAIT_MAX_MS,
} from "./send.ts";
import {
  createDecisionService,
  DECISION_END_MARGIN_MS,
  DECISION_END_WAIT_MAX_MS,
  DECISION_END_WAIT_MIN_MS,
  type DecisionAccount,
  type DecisionService,
  type DecisionState,
} from "./service.ts";

const ID = "0192f0a0-7b3c-7d4e-8f50-";
const DEVICE_ID = `${ID}000000000004`;
const OTHER_DEVICE_ID = `${ID}000000000014`;
const WS_A = `${ID}0000000000a1` as WorkspaceId;
const WS_B = `${ID}0000000000a2` as WorkspaceId;
const ME = `${ID}0000000000c1` as MemberId;
const SOMEONE = `${ID}0000000000c2` as MemberId;
const PROJECT_1 = `${ID}0000000000e1` as ProjectId;
const PROJECT_2 = `${ID}0000000000e2` as ProjectId;
/** Mine, on this device. */
const AGENT = `${ID}0000000000f1` as AgentId;
/** Mine, on another device. */
const AGENT_ELSEWHERE = `${ID}0000000000f2` as AgentId;
/** Another person's. */
const AGENT_OF_OTHER = `${ID}0000000000f3` as AgentId;
/** Mine, on this device, disabled. */
const AGENT_DISABLED = `${ID}0000000000f4` as AgentId;

const START = Date.parse("2026-12-24T10:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Texts of agents and people, which no log may hold. */
const QUESTION = "Which secret branch?\nSay its name.";
const ANSWER = "The secret release branch";
const CHOICES = ["secret main", "secret develop"];

function at(ms: number): string {
  return new Date(START + ms).toISOString();
}

function decisionId(n: number): DecisionId {
  return `${ID}0000000d${n.toString(16).padStart(4, "0")}` as DecisionId;
}

function runId(n: number): RunId {
  return `${ID}0000000b${n.toString(16).padStart(4, "0")}` as RunId;
}

/** Decision `n`, open, asked `n` minutes after the start by run `n`. */
function open(n: number, overrides: Partial<Decision> = {}): Decision {
  const createdAt = overrides.createdAt ?? at(n * 60_000);
  return DecisionSchema.parse({
    id: decisionId(n),
    projectId: PROJECT_1,
    runId: runId(n),
    agentId: AGENT,
    question: QUESTION,
    choices: [],
    answererMemberId: overrides.agentId === AGENT_OF_OTHER ? SOMEONE : ME,
    createdAt,
    expiresAt: new Date(Date.parse(createdAt) + DAY).toISOString(),
    state: "open",
    closedAt: null,
    answer: null,
    ...overrides,
  });
}

function answered(
  decision: Decision,
  answeredAt: string = at(HOUR),
  body: string = ANSWER,
): Decision {
  return DecisionSchema.parse({
    ...decision,
    state: "answered",
    closedAt: answeredAt,
    answer: { body, memberId: decision.answererMemberId, answeredAt },
  });
}

/** Decision `decision` as the server lists it after its time ended. */
function expired(decision: Decision): Decision {
  return DecisionSchema.parse({
    ...decision,
    state: "expired",
    closedAt: decision.expiresAt,
  });
}

/** Decision `decision` as the server lists it when its run ended it. */
function ended(decision: Decision): Decision {
  return DecisionSchema.parse({
    ...decision,
    state: "ended",
    closedAt: at(HOUR),
  });
}

function decisions(
  openDecisions: readonly Decision[] = [],
  closedDecisions: readonly Decision[] = [],
): WorkspaceReadResult<unknown> {
  return {
    ok: true,
    value: DecisionListResponseSchema.parse({ openDecisions, closedDecisions }),
  };
}

function readFailure(reason: WorkspaceReadFailure): WorkspaceReadResult<never> {
  return { ok: false, reason };
}

function stored(decision: Decision): WorkspaceActionResult<unknown> {
  return { ok: true, value: { decision } };
}

/** A lost answer, as the account service reports it. */
const LOST = workspaceActionSent(workspaceActionFailed("unknown"));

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

function frame(input: Record<string, unknown>): ServerMessage {
  const decoded = decodeServerMessage({ protocolVersion: 0, ...input });
  if (!decoded.ok || decoded.kind !== "frame") {
    throw new Error("The test frame does not decode");
  }
  return { kind: "frame", frame: decoded.frame };
}

function subscribed(workspaceId: WorkspaceId = WS_A): ServerMessage {
  return frame({
    type: "workspace.subscribed",
    workspaceId,
    onlineMemberIds: [ME],
  });
}

let eventCount = 0;

function event(
  type: string,
  payload: Record<string, unknown>,
  options: {
    readonly workspaceId?: WorkspaceId;
    readonly occurredAt?: string;
    readonly actor?: Record<string, unknown>;
  } = {},
): ServerMessage {
  eventCount += 1;
  const decoded = decodeServerMessage({
    protocolVersion: 0,
    id: `${ID}${eventCount.toString(16).padStart(12, "0")}`,
    occurredAt: options.occurredAt ?? at(HOUR),
    workspaceId: options.workspaceId ?? WS_A,
    actor: options.actor ?? { kind: "system" },
    deviceId: null,
    type,
    payload,
  });
  if (!decoded.ok || decoded.kind !== "event") {
    throw new Error("The test event does not decode");
  }
  return { kind: "event", event: decoded.event };
}

function createdEvent(
  decision: Decision,
  workspaceId?: WorkspaceId,
): ServerMessage {
  return event(
    "workspace.decision.created",
    { decision },
    { ...(workspaceId === undefined ? {} : { workspaceId }) },
  );
}

function answeredEvent(decision: Decision): ServerMessage {
  return event("workspace.decision.answered", { decision });
}

function runEvent(
  n: number,
  previousState: RunState,
  state: RunState,
  occurredAt: string = at(HOUR),
): ServerMessage {
  return event(
    "agent.run.state_changed",
    { runId: runId(n), agentId: AGENT, previousState, state },
    { occurredAt, actor: { kind: "agent", agentId: AGENT } },
  );
}

interface Read {
  readonly name: string;
  readonly params: unknown;
  readonly answer: (result: WorkspaceReadResult<unknown>) => void;
}

interface Write {
  readonly name: WorkspaceActionName;
  readonly params: unknown;
  readonly body: unknown;
  readonly answer: (
    result: WorkspaceActionResult<unknown, AnyWorkspaceActionFailure>,
  ) => void;
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

class Harness {
  /** The server's time, which this device's monotonic clock follows. */
  time = START + 2 * 60_000;
  /** How far this device's system clock is ahead of the server's. */
  clockAhead: number;
  accountStatus = accountStatus();
  connectionStatus: ConnectionStatus = { state: "offline", revision: 0 };
  workspaceState: WorkspaceState = Object.freeze({
    revision: 0,
    status: "ready",
    workspaces: [],
    selectedWorkspaceId: null,
    projects: [],
    openProjectId: null,
  });
  agentsProject: ProjectId | null = PROJECT_1;
  readonly accountListeners = new Set<(status: AccountStatus) => void>();
  readonly readListeners = new Set<() => void>();
  readonly writeListeners = new Set<() => void>();
  readonly connectionListeners = new Set<(status: ConnectionStatus) => void>();
  readonly messageListeners = new Set<(message: ServerMessage) => void>();
  readonly workspaceListeners = new Set<(state: WorkspaceState) => void>();
  readonly reads: Read[] = [];
  readonly writes: Write[] = [];
  timers: { readonly at: number; readonly callback: () => void }[] = [];
  readonly logs: string[] = [];
  readonly states: DecisionState[] = [];
  readonly service: DecisionService;

  constructor(clockAhead = 0) {
    this.clockAhead = clockAhead;
    const listen =
      <L>(listeners: Set<L>) =>
      (listener: L) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      };
    const account = {
      status: () => this.accountStatus,
      onStatusChange: listen(this.accountListeners),
      onReadsResumed: listen(this.readListeners),
      onWritesResumed: listen(this.writeListeners),
      readWorkspaceData: (name: string, params: unknown) =>
        new Promise((answer) => {
          this.reads.push({ name, params, answer });
        }),
      sendWorkspaceAction: (
        name: WorkspaceActionName,
        params: unknown,
        body: unknown,
      ) =>
        new Promise((answer) => {
          this.writes.push({ name, params, body, answer });
        }),
    } as unknown as DecisionAccount;
    this.service = createDecisionService({
      account,
      connection: {
        status: () => this.connectionStatus,
        onStatusChange: listen(this.connectionListeners),
        onMessage: listen(this.messageListeners),
      },
      workspaces: {
        state: () => this.workspaceState,
        onChange: listen(this.workspaceListeners),
        ownMemberId: (workspaceId) => (workspaceId === WS_A ? ME : null),
      },
      agents: { state: () => this.agents() },
      scheduleTimer: (callback, delayMs) => {
        const timer = { at: this.time + delayMs, callback };
        this.timers.push(timer);
        return () => {
          this.timers = this.timers.filter((other) => other !== timer);
        };
      },
      now: () => this.time,
      clock: () => this.time + this.clockAhead,
      log: (message) => this.logs.push(message),
    });
    this.service.onChange((state) => this.states.push(state));
    harnesses.push(this);
  }

  agents(): AgentActivityState {
    const { agents } = AgentListResponseSchema.parse({
      agents: [AGENT, AGENT_ELSEWHERE, AGENT_OF_OTHER, AGENT_DISABLED].map(
        (id) => ({
          id,
          projectId: PROJECT_1,
          name: "Secret builder",
          ownerMemberId: id === AGENT_OF_OTHER ? SOMEONE : ME,
          disabledAt: id === AGENT_DISABLED ? at(0) : null,
          hostDeviceId: id === AGENT_ELSEWHERE ? OTHER_DEVICE_ID : DEVICE_ID,
        }),
      ),
    });
    return {
      revision: 1,
      status: "ready",
      workspaceId: WS_A,
      projectId: this.agentsProject,
      agents,
      unfinishedRuns: [],
      finishedRuns: [],
    };
  }

  setAccount(status: AccountStatus): void {
    this.accountStatus = status;
    this.accountListeners.forEach((listener) => listener(status));
  }

  setConnection(state: "connected" | "offline"): void {
    this.connectionStatus = {
      state,
      revision: this.connectionStatus.revision + 1,
    } as ConnectionStatus;
    this.connectionListeners.forEach((listener) =>
      listener(this.connectionStatus),
    );
  }

  setWorkspace(
    workspaceId: WorkspaceId | null,
    projectId: ProjectId | null = null,
  ): void {
    this.workspaceState = Object.freeze({
      ...this.workspaceState,
      selectedWorkspaceId: workspaceId,
      openProjectId: projectId,
    });
    this.workspaceListeners.forEach((listener) =>
      listener(this.workspaceState),
    );
  }

  receive(...messages: readonly ServerMessage[]): void {
    for (const message of messages) {
      this.messageListeners.forEach((listener) => listener(message));
    }
  }

  get state(): DecisionState {
    return this.service.state();
  }

  /** The IDs of the open and of the closed decisions, in the list's order. */
  shown(): [string[], [string, string | null][]] {
    return [
      this.state.open.map(({ id }) => id),
      this.state.closed.map(({ id, state }) => [id, state]),
    ];
  }

  readsOf(projectId: ProjectId): number {
    return this.reads.filter(
      ({ params }) => (params as { projectId: string }).projectId === projectId,
    ).length;
  }

  /** Answers the oldest open read. */
  async answerRead(result: WorkspaceReadResult<unknown>): Promise<void> {
    const read = this.reads.shift();
    if (read === undefined) {
      throw new Error("No open read");
    }
    expect(read.name).toBe("listDecisions");
    read.answer(result);
    await settle();
  }

  /** Answers the oldest open write, and returns it. */
  async answerWrite(
    result: WorkspaceActionResult<unknown, AnyWorkspaceActionFailure>,
  ): Promise<Write> {
    const write = this.writes.shift();
    if (write === undefined) {
      throw new Error("No open write");
    }
    write.answer(result);
    await settle();
    return write;
  }

  /** Lets `ms` pass and runs every timer that comes due, in order. */
  async pass(ms: number): Promise<void> {
    const end = this.time + ms;
    for (;;) {
      const next = this.timers
        .filter((timer) => timer.at <= end)
        .sort((a, b) => a.at - b.at)[0];
      if (next === undefined) {
        break;
      }
      this.time = Math.max(this.time, next.at);
      this.timers = this.timers.filter((timer) => timer !== next);
      next.callback();
      await settle();
    }
    this.time = end;
  }

  /** Lets time pass until a read is open, and tells how long that took. */
  async untilRead(): Promise<number> {
    const from = this.time;
    while (this.reads.length === 0) {
      const next = Math.min(...this.timers.map((timer) => timer.at));
      if (!Number.isFinite(next)) {
        throw new Error("No timer leads to a read");
      }
      await this.pass(next - this.time);
    }
    return this.time - from;
  }

  ask(overrides: Partial<RunQuestion> = {}) {
    return this.service.runQuestions.ask({
      projectId: PROJECT_1,
      runId: runId(1),
      question: QUESTION,
      choices: [],
      ...overrides,
    });
  }
}

let harnesses: Harness[] = [];

afterEach(() => {
  // No log of any test holds a text, a name, or an ID.
  for (const { logs, service } of harnesses) {
    for (const line of logs) {
      expect(line).not.toMatch(/secret|octocat|0192f0a0/iu);
    }
    service.close();
  }
  harnesses = [];
});

/** A connected device with project 1 open and its decisions loaded. */
async function live(
  openDecisions: readonly Decision[] = [],
  closedDecisions: readonly Decision[] = [],
  clockAhead = 0,
): Promise<Harness> {
  const harness = new Harness(clockAhead);
  harness.setConnection("connected");
  harness.setWorkspace(WS_A, PROJECT_1);
  harness.receive(subscribed());
  await harness.answerRead(decisions());
  await harness.answerRead(decisions(openDecisions, closedDecisions));
  expect(harness.state.status).toBe("ready");
  expect(harness.reads).toEqual([]);
  return harness;
}

/** Asks a question that the server stores as `decision`. */
async function askStored(harness: Harness, decision: Decision): Promise<void> {
  const asked = harness.ask({
    projectId: decision.projectId,
    runId: decision.runId,
  });
  await harness.answerWrite(stored(decision));
  await expect(asked).resolves.toEqual({
    outcome: "stored",
    decisionId: decision.id,
    expiresAt: decision.expiresAt,
  });
}

/** What a promise came to, without waiting for it. */
function watch<T>(promise: Promise<T>): { value: T | "waiting" } {
  const seen: { value: T | "waiting" } = { value: "waiting" };
  void promise.then((value) => {
    seen.value = value;
  });
  return seen;
}

describe("the open project's decisions", () => {
  test("they load when a project opens and again after each subscription", async () => {
    const harness = new Harness();
    expect(harness.state).toEqual({
      revision: 0,
      status: "no_project",
      workspaceId: null,
      projectId: null,
      open: [],
      closed: [],
    });
    harness.setWorkspace(WS_A, PROJECT_1);
    expect(harness.state).toMatchObject({
      status: "loading",
      workspaceId: WS_A,
      projectId: PROJECT_1,
    });
    expect(harness.reads.map(({ params }) => params)).toEqual([
      { projectId: PROJECT_1 },
    ]);
    const closed = answered(open(1));
    await harness.answerRead(decisions([open(3), open(2)], [closed]));
    expect(harness.state.status).toBe("ready");
    expect(harness.shown()).toEqual([
      [decisionId(3), decisionId(2)],
      [[decisionId(1), "answered"]],
    ]);

    harness.setConnection("connected");
    harness.receive(subscribed(WS_B));
    expect(harness.reads).toEqual([]);
    harness.receive(subscribed());
    await harness.answerRead(decisions([open(4)]));
    expect(harness.shown()).toEqual([[decisionId(4)], []]);
  });

  test("the events that arrive during a load apply after it, in order", async () => {
    const harness = new Harness();
    harness.setConnection("connected");
    harness.setWorkspace(WS_A, PROJECT_1);
    await harness.answerRead(decisions());
    harness.receive(
      subscribed(),
      createdEvent(open(2)),
      answeredEvent(answered(open(2))),
      createdEvent(open(3)),
    );
    expect(harness.shown()).toEqual([[], []]);
    // The answer was read before the first event.
    await harness.answerRead(decisions([open(1)]));
    expect(harness.shown()).toEqual([
      [decisionId(3), decisionId(1)],
      [[decisionId(2), "answered"]],
    ]);
  });

  test("a new question is shown at once, and a repeated event does not open a closed one again", async () => {
    const harness = await live([open(1)]);
    harness.receive(createdEvent(open(2)));
    expect(harness.shown()[0]).toEqual([decisionId(2), decisionId(1)]);
    harness.receive(answeredEvent(answered(open(2))));
    const { revision } = harness.state;
    harness.receive(createdEvent(open(2)), answeredEvent(answered(open(2))));
    expect(harness.shown()).toEqual([
      [decisionId(1)],
      [[decisionId(2), "answered"]],
    ]);
    expect(harness.state.revision).toBe(revision);
  });

  test("soon after an open decision's end the list is read again, and the server's list closes it", async () => {
    const harness = await live([open(2), open(1)]);
    await harness.untilRead();
    expect(harness.time).toBe(
      Date.parse(open(1).expiresAt) + DECISION_END_MARGIN_MS,
    );
    expect(harness.shown()).toEqual([[decisionId(2), decisionId(1)], []]);
    await harness.answerRead(decisions([open(2)], [expired(open(1))]));
    expect(harness.shown()).toEqual([
      [decisionId(2)],
      [[decisionId(1), "expired"]],
    ]);
    expect(await harness.untilRead()).toBe(MINUTE);
    await harness.answerRead(
      decisions([], [expired(open(2)), expired(open(1))]),
    );
    expect(harness.shown()[0]).toEqual([]);
    expect(harness.timers).toEqual([]);
  });

  test("a timer that fires a millisecond early by the clock, which passes the end before the next look, still loads the list at once", async () => {
    const harness = await live([open(1)]);
    const end = Date.parse(open(1).expiresAt) + DECISION_END_MARGIN_MS;
    let early = false;
    Object.defineProperty(harness, "clockAhead", {
      get: () => {
        if (early || harness.time < end) {
          return 0;
        }
        early = true;
        return -1;
      },
    });
    await harness.untilRead();
    expect(early).toBe(true);
    expect(harness.time).toBe(end);
    await harness.answerRead(decisions([], [expired(open(1))]));
    expect(harness.shown()).toEqual([[], [[decisionId(1), "expired"]]]);
    expect(harness.timers).toEqual([]);
  });

  test("with a clock a day ahead, a decision stays open while the server says so, and the list is read again ever more rarely", async () => {
    const harness = await live([open(1)], [], DAY + HOUR);
    harness.receive(createdEvent(open(2)));
    const both = [decisionId(2), decisionId(1)];
    expect(harness.shown()).toEqual([both, []]);
    const waits: number[] = [];
    for (let count = 0; count < 9; count += 1) {
      waits.push((await harness.untilRead()) / MINUTE);
      await harness.answerRead(decisions([open(2), open(1)]));
      expect(harness.shown()).toEqual([both, []]);
    }
    expect(waits).toEqual([1, 2, 4, 8, 16, 32, 60, 60, 60]);
    // Events neither add a read nor put the next one off.
    await harness.pass(HOUR - MINUTE);
    harness.receive(createdEvent(open(3)), answeredEvent(answered(open(1))));
    expect(harness.reads).toEqual([]);
    expect(await harness.untilRead()).toBe(MINUTE);
    await harness.answerRead(decisions([open(3), open(2)]));

    // The clock is set right while the connection stays up.
    harness.clockAhead = 0;
    await harness.untilRead();
    expect(harness.time).toBe(
      Date.parse(open(2).expiresAt) + DECISION_END_MARGIN_MS,
    );
    await harness.answerRead(decisions([open(3)], [expired(open(2))]));
    expect(harness.shown()[0]).toEqual([decisionId(3)]);
  });

  test("with a clock a little ahead, the reads go on until the server closed the decision", async () => {
    const harness = await live([open(1)], [], 2 * MINUTE);
    const end = Date.parse(open(1).expiresAt);
    await harness.untilRead();
    expect(harness.time).toBe(end - 2 * MINUTE + DECISION_END_MARGIN_MS);
    await harness.answerRead(decisions([open(1)]));
    expect(await harness.untilRead()).toBe(DECISION_END_WAIT_MIN_MS);
    await harness.answerRead(decisions([open(1)]));
    expect(harness.shown()[0]).toEqual([decisionId(1)]);
    expect(await harness.untilRead()).toBe(2 * DECISION_END_WAIT_MIN_MS);
    expect(harness.time).toBeGreaterThan(end);
    await harness.answerRead(decisions([], [expired(open(1))]));
    expect(harness.shown()).toEqual([[], [[decisionId(1), "expired"]]]);
    expect(harness.timers).toEqual([]);
  });

  test("with several decisions past their end, each one starts with the shortest wait", async () => {
    const harness = await live([open(2), open(1)], [], DAY + HOUR);
    for (const wait of [1, 2, 4]) {
      expect(await harness.untilRead()).toBe(wait * MINUTE);
      await harness.answerRead(decisions([open(2), open(1)]));
    }
    // The server closed the first one.
    expect(await harness.untilRead()).toBe(8 * MINUTE);
    await harness.answerRead(decisions([open(2)], [expired(open(1))]));
    expect(await harness.untilRead()).toBe(MINUTE);
    await harness.answerRead(decisions([open(2)], [expired(open(1))]));
    expect(await harness.untilRead()).toBe(2 * MINUTE);
  });

  test("a clock that was months behind is looked at every hour, so that an end is found soon after it is set right", async () => {
    const harness = await live([open(1)], [], -60 * DAY);
    const longest = () =>
      Math.max(...harness.timers.map(({ at }) => at - harness.time));
    // `setTimeout` fires at once for a wait of more than 24.8 days.
    expect(longest()).toBe(DECISION_END_WAIT_MAX_MS);
    await harness.pass(DAY + HOUR);
    expect(harness.reads).toEqual([]);
    expect(harness.shown()[0]).toEqual([decisionId(1)]);
    expect(longest()).toBeLessThanOrEqual(DECISION_END_WAIT_MAX_MS);
    harness.clockAhead = 0;
    expect(await harness.untilRead()).toBeLessThanOrEqual(
      DECISION_END_WAIT_MAX_MS,
    );
  });

  test("when the computer slept past the end, the first event after it reads the list again", async () => {
    const harness = await live([open(1)]);
    // No timer ran while it slept.
    harness.time += 2 * DAY;
    harness.receive(createdEvent(open(2, { createdAt: at(2 * DAY) })));
    expect(harness.reads).toHaveLength(1);
    expect(harness.shown()[0]).toContain(decisionId(1));
  });

  test("a failed read at the end is retried with the backoff of every load", async () => {
    const harness = await live([open(1)]);
    await harness.untilRead();
    await harness.answerRead(readFailure("unavailable"));
    expect(harness.state).toMatchObject({ problem: "unavailable" });
    expect(harness.shown()[0]).toEqual([decisionId(1)]);
    expect(harness.timers).toHaveLength(1);
    expect(await harness.untilRead()).toBe(
      workspaceRetryDelayMs(0, "unavailable"),
    );
    await harness.answerRead(decisions([], [expired(open(1))]));
    expect(harness.state.status).toBe("ready");
    expect(harness.timers).toEqual([]);
  });

  test("without a connection the end of a decision reads nothing; the next subscription does", async () => {
    const harness = await live([open(1)]);
    harness.setConnection("offline");
    await harness.pass(2 * DAY);
    expect(harness.reads).toEqual([]);
    expect(harness.shown()[0]).toEqual([decisionId(1)]);
    harness.setConnection("connected");
    harness.receive(subscribed());
    await harness.answerRead(decisions([], [expired(open(1))]));
    expect(harness.shown()[0]).toEqual([]);
  });

  test("an open decision closes when its run finishes, also when its event comes after that", async () => {
    const harness = await live([open(2), open(1)]);
    harness.receive(runEvent(1, "running", "awaiting_input"));
    expect(harness.shown()[0]).toHaveLength(2);
    harness.receive(runEvent(1, "awaiting_input", "cancelled", at(HOUR)));
    expect(harness.shown()).toEqual([
      [decisionId(2)],
      [[decisionId(1), "ended"]],
    ]);
    expect(harness.state.closed[0]?.closedAt).toBe(at(HOUR));
    await harness.answerRead(decisions([open(2)], [ended(open(1))]));

    // A run that finished after the end of the time did not end it.
    const late = at(2 * 60_000 + DAY);
    harness.receive(runEvent(2, "awaiting_input", "failed", late));
    expect(harness.shown()[1]).toContainEqual([decisionId(2), "expired"]);
    await harness.answerRead(decisions([], [expired(open(2)), ended(open(1))]));

    harness.receive(runEvent(3, "running", "completed"), createdEvent(open(3)));
    expect(harness.shown()[0]).toEqual([]);
    expect(harness.shown()[1]).toContainEqual([decisionId(3), "ended"]);
  });

  test("whether the run or the time ended a decision is read from the server once, because the host device's clock can be wrong", async () => {
    for (const [occurredAt, shown, decided] of [
      // A day ahead: the owner stopped the run after an hour.
      [at(DAY + HOUR), "expired", ended(open(1))],
      // Two minutes behind: the run waited until its question expired.
      [at(DAY - MINUTE), "ended", expired(open(1))],
    ] as const) {
      const harness = await live([open(1)]);
      harness.receive(runEvent(1, "awaiting_input", "cancelled", occurredAt));
      expect(harness.shown()).toEqual([[], [[decisionId(1), shown]]]);
      expect(harness.reads).toHaveLength(1);
      await harness.answerRead(decisions([], [decided]));
      expect(harness.state.closed).toEqual([decided]);
      expect(harness.reads).toEqual([]);
      expect(harness.timers).toEqual([]);
    }
  });

  test("the end of a run without an open decision reads nothing", async () => {
    const harness = await live([open(2)], [answered(open(1))]);
    harness.receive(
      runEvent(1, "running", "completed"),
      runEvent(3, "running", "completed"),
    );
    expect(harness.reads).toEqual([]);
  });

  test("an answer wins over the end of the time and over the end of the run", async () => {
    const harness = await live([open(2), open(1)]);
    harness.receive(runEvent(2, "awaiting_input", "cancelled"));
    await harness.untilRead();
    await harness.answerRead(decisions([], [expired(open(1)), ended(open(2))]));
    expect(harness.shown()).toEqual([
      [],
      [
        [decisionId(1), "expired"],
        [decisionId(2), "ended"],
      ],
    ]);
    harness.receive(
      answeredEvent(answered(open(2), at(HOUR))),
      answeredEvent(answered(open(1), at(2 * HOUR))),
      runEvent(1, "awaiting_input", "cancelled"),
    );
    expect(harness.shown()).toEqual([
      [],
      [
        [decisionId(1), "answered"],
        [decisionId(2), "answered"],
      ],
    ]);
  });

  test("an event of another project or workspace changes nothing", async () => {
    const harness = await live([open(1)]);
    const { revision } = harness.state;
    harness.receive(
      createdEvent(open(2, { projectId: PROJECT_2 })),
      createdEvent(open(3), WS_B),
    );
    expect(harness.state.revision).toBe(revision);
  });

  test("a failed load says why and is retried with a growing wait; an answer with another project's decisions is one", async () => {
    const harness = new Harness();
    harness.setWorkspace(WS_A, PROJECT_1);
    await harness.answerRead(readFailure("unavailable"));
    expect(harness.state).toMatchObject({
      status: "unavailable",
      problem: "unavailable",
    });
    await harness.pass(workspaceRetryDelayMs(0, "unavailable") - 1);
    expect(harness.reads).toHaveLength(0);
    await harness.pass(1);
    await harness.answerRead(decisions([open(1, { projectId: PROJECT_2 })]));
    expect(harness.state).toMatchObject({ problem: "failed", open: [] });
    await harness.pass(workspaceRetryDelayMs(1, "failed") - 1);
    expect(harness.reads).toHaveLength(0);
    await harness.pass(1);
    await harness.answerRead(decisions([open(1)]));
    expect(harness.state).not.toHaveProperty("problem");
    expect(harness.shown()[0]).toEqual([decisionId(1)]);
  });

  test("a load that the account service held back is no failure and goes again when reads go on", async () => {
    const harness = new Harness();
    harness.setWorkspace(WS_A, PROJECT_1);
    await harness.answerRead(workspaceReadHeldBack());
    expect(harness.state.status).toBe("loading");
    expect(harness.reads).toHaveLength(0);
    harness.readListeners.forEach((listener) => listener());
    await settle();
    await harness.answerRead(decisions([open(1)]));
    expect(harness.state.status).toBe("ready");
  });

  test("a lost connection keeps what was loaded, and asks again for a list that did not load", async () => {
    const harness = await live([open(1)]);
    harness.setConnection("offline");
    expect(harness.shown()[0]).toEqual([decisionId(1)]);
    expect(harness.reads).toHaveLength(0);

    harness.setWorkspace(WS_A, PROJECT_2);
    harness.setConnection("connected");
    harness.setConnection("offline");
    // The answer of the first read belongs to a load that the loss ended.
    await harness.answerRead(decisions());
    expect(harness.state.status).toBe("loading");
    await harness.answerRead(decisions([open(2, { projectId: PROJECT_2 })]));
    expect(harness.shown()[0]).toEqual([decisionId(2)]);
  });

  test("too many events during a load begin another one", async () => {
    const harness = new Harness();
    harness.setConnection("connected");
    harness.setWorkspace(WS_A, PROJECT_1);
    await harness.answerRead(decisions());
    harness.receive(subscribed());
    for (let count = 0; count <= MAX_BUFFERED_EVENTS; count += 1) {
      harness.receive(createdEvent(open(1)));
    }
    await harness.answerRead(decisions([open(1)]));
    expect(harness.shown()[0]).toEqual([]);
    await harness.pass(workspaceRetryDelayMs(0, "unavailable"));
    await harness.answerRead(decisions([open(2)]));
    expect(harness.shown()[0]).toEqual([decisionId(2)]);
  });

  test("a sign-out, another device, another workspace, and another project clear the list and drop a late answer", async () => {
    const leave: ((harness: Harness) => void)[] = [
      (harness) => harness.setAccount(SIGNED_OUT),
      (harness) => harness.setAccount(accountStatus({}, OTHER_DEVICE_ID)),
      (harness) => harness.setWorkspace(WS_B),
      // The workspace service unselects a workspace whose membership ended.
      (harness) => harness.setWorkspace(null),
      (harness) => harness.setWorkspace(WS_A, PROJECT_2),
    ];
    for (const go of leave) {
      const harness = await live([open(1)]);
      harness.receive(subscribed());
      const late = harness.reads[0];
      go(harness);
      expect(harness.state.open).toEqual([]);
      late?.answer(decisions([open(1)]));
      await settle();
      expect(harness.state.open).toEqual([]);
    }
  });

  test("another device loads at once, without waiting for a read of the earlier one", async () => {
    const harness = await live([open(1)]);
    harness.receive(subscribed());
    const [late] = harness.reads;
    harness.setAccount(accountStatus({}, OTHER_DEVICE_ID));
    expect(harness.reads).toHaveLength(2);
    late?.answer(decisions([open(1)]));
    await settle();
    expect(harness.state).toMatchObject({ status: "loading", open: [] });
    harness.reads.shift();
    await harness.answerRead(decisions([open(2)]));
    expect(harness.shown()[0]).toEqual([decisionId(2)]);
  });

  test("a pause of the device keeps the list", async () => {
    const harness = await live([open(1)]);
    harness.setAccount(accountStatus({ device: "unavailable" }));
    expect(harness.shown()[0]).toEqual([decisionId(1)]);
    harness.setAccount(accountStatus());
    expect(harness.reads).toHaveLength(0);
  });
});

describe("a person's answer", () => {
  function answer(
    harness: Harness,
    text: string = ANSWER,
    decision: string = decisionId(1),
    project: string = PROJECT_1,
  ): Promise<AnswerDecisionResult> {
    return harness.service.answer(project, decision, text);
  }

  function refusal(reason: string, retryAfterMs: number | null = null) {
    return { outcome: "refused", reason, retryAfterMs };
  }

  test("it is sent once with the prepared text and shows without another load", async () => {
    const harness = await live([open(1)]);
    const result = answer(harness, "The secret\r\nrelease\rbranch");
    expect(harness.writes).toHaveLength(1);
    const body = "The secret\nrelease\nbranch";
    const done = answered(open(1), at(HOUR), body);
    const write = await harness.answerWrite(stored(done));
    expect(write.name).toBe("answerDecision");
    expect(write.params).toEqual({
      projectId: PROJECT_1,
      decisionId: decisionId(1),
    });
    expect(AnswerDecisionRequestSchema.parse(write.body)).toEqual({
      clientEventId: expect.any(String) as string,
      answer: body,
    });
    await expect(result).resolves.toEqual({ outcome: "ok" });
    expect(harness.state.closed).toEqual([done]);
    expect(harness.writes).toEqual([]);
    expect(harness.reads).toEqual([]);

    // A load that was read before the answer does not open it again.
    harness.receive(subscribed());
    await harness.answerRead(decisions([open(1)]));
    expect(harness.shown()).toEqual([[], [[decisionId(1), "answered"]]]);
  });

  test("an answer that the main process can refuse itself is never sent", async () => {
    const harness = await live(
      [
        open(1),
        open(2, { agentId: AGENT_ELSEWHERE }),
        open(3, { agentId: AGENT_OF_OTHER }),
        open(4, { agentId: AGENT_DISABLED }),
        open(5, { agentId: `${ID}0000000000ff` as AgentId }),
      ],
      [answered(open(6))],
    );
    const cases: [Promise<AnswerDecisionResult>, string][] = [
      [answer(harness, ANSWER, "secret"), "invalid"],
      [answer(harness, ANSWER, decisionId(1), "secret"), "invalid"],
      [answer(harness, ""), "blank"],
      [answer(harness, " \r\n\t"), "blank"],
      [answer(harness, "x".repeat(LIMITS.decisionAnswer + 1)), "too_long"],
      [answer(harness, "secret\u202e"), "invalid_characters"],
      [answer(harness, "secret\u0000"), "invalid_characters"],
      [answer(harness, ANSWER, decisionId(1), PROJECT_2), "not_open"],
      [answer(harness, ANSWER, decisionId(9)), "not_found"],
      [answer(harness, ANSWER, decisionId(6)), "closed"],
      [answer(harness, ANSWER, decisionId(2)), "not_hosted_here"],
      [answer(harness, ANSWER, decisionId(3)), "not_owner"],
      [answer(harness, ANSWER, decisionId(4)), "disabled"],
      // Its agent is not in the list, so its host device is not known.
      [answer(harness, ANSWER, decisionId(5)), "not_hosted_here"],
    ];
    for (const [result, reason] of cases) {
      await expect(result, reason).resolves.toEqual(refusal(reason));
    }
    harness.agentsProject = PROJECT_2;
    await expect(answer(harness)).resolves.toEqual(refusal("not_hosted_here"));
    harness.agentsProject = PROJECT_1;
    harness.setConnection("offline");
    await expect(answer(harness)).resolves.toEqual(refusal("unavailable"));
    harness.setAccount(SIGNED_OUT);
    await expect(answer(harness)).resolves.toEqual(refusal("not_signed_in"));
    expect(harness.writes).toEqual([]);
  });

  test("the longest answer that the protocol takes is sent", async () => {
    const harness = await live([open(1)]);
    void answer(harness, "\u{1f600}".repeat(LIMITS.decisionAnswer));
    expect(harness.writes).toHaveLength(1);
  });

  test("an answer after the end time by this device's clock is sent, and the server decides", async () => {
    for (const clockAhead of [DAY + HOUR, 2 * HOUR]) {
      const harness = await live([open(1)], [], clockAhead);
      harness.time = Date.parse(open(1).expiresAt) - HOUR;
      const result = answer(harness);
      await harness.answerWrite(stored(answered(open(1))));
      await expect(result).resolves.toEqual({ outcome: "ok" });
      expect(harness.shown()).toEqual([[], [[decisionId(1), "answered"]]]);
    }

    const late = await live([open(1)]);
    late.time = Date.parse(open(1).expiresAt);
    const refusedLate = answer(late);
    await late.answerWrite(
      workspaceActionSent(workspaceActionFailed("conflict")),
    );
    await expect(refusedLate).resolves.toEqual(refusal("conflict"));
    await late.answerRead(decisions([], [expired(open(1))]));
    expect(late.shown()).toEqual([[], [[decisionId(1), "expired"]]]);
    await expect(answer(late)).resolves.toEqual(refusal("closed"));
    expect(late.writes).toEqual([]);
  });

  test("a second press while the first is on its way sends nothing", async () => {
    const harness = await live([open(1), open(2)]);
    const first = answer(harness);
    await expect(answer(harness, "Another")).resolves.toEqual(refusal("busy"));
    void answer(harness, ANSWER, decisionId(2));
    expect(harness.writes).toHaveLength(2);
    await harness.answerWrite(workspaceActionFailed("too_soon", 500));
    await expect(first).resolves.toEqual(refusal("too_soon", 500));
    // It was never sent, so the next press may go, with an ID of its own.
    const [other] = harness.writes;
    void answer(harness);
    expect(harness.writes).toHaveLength(2);
    expect(harness.writes[1]?.body).not.toEqual(other?.body);
    expect(harness.reads).toEqual([]);
  });

  test("a lost reply sends the same answer again, and the stored one is ok", async () => {
    const harness = await live([open(1)]);
    const result = answer(harness);
    const first = await harness.answerWrite(LOST);
    expect(harness.writes).toEqual([]);
    await harness.pass(DECISION_RESEND_DELAYS_MS[0] ?? 0);
    const second = await harness.answerWrite(stored(answered(open(1))));
    expect(second.body).toEqual(first.body);
    expect(second.params).toEqual(first.params);
    await expect(result).resolves.toEqual({ outcome: "ok" });
  });

  test("when every reply is lost, the answer is unknown and the list is read again", async () => {
    const harness = await live([open(1)]);
    const result = answer(harness);
    const bodies = [(await harness.answerWrite(LOST)).body];
    for (const delayMs of DECISION_RESEND_DELAYS_MS) {
      await harness.pass(delayMs);
      bodies.push((await harness.answerWrite(LOST)).body);
    }
    expect(new Set(bodies.map((body) => JSON.stringify(body))).size).toBe(1);
    await expect(result).resolves.toEqual({ outcome: "unknown" });
    await harness.pass(HOUR);
    expect(harness.writes).toEqual([]);
    await harness.answerRead(decisions([], [answered(open(1))]));
    expect(harness.shown()[1]).toEqual([[decisionId(1), "answered"]]);
  });

  test("after a lost reply, only a conflict says that this answer was not stored", async () => {
    for (const [reason, outcome] of [
      ["conflict", refusal("conflict")],
      ["forbidden", { outcome: "unknown" }],
      ["not_found", { outcome: "unknown" }],
      ["not_signed_in", { outcome: "unknown" }],
    ] as const) {
      const harness = await live([open(1)]);
      const result = answer(harness);
      await harness.answerWrite(LOST);
      await harness.pass(DECISION_RESEND_DELAYS_MS[0] ?? 0);
      await harness.answerWrite(
        workspaceActionSent(workspaceActionFailed(reason)),
      );
      await expect(result, reason).resolves.toEqual(outcome);
      expect(harness.readsOf(PROJECT_1), reason).toBe(1);
    }
  });

  test("each failure of the write has its fixed outcome, and one that may have reached the server loads the list again", async () => {
    const own = new Set([
      "invalid",
      "not_signed_in",
      "unavailable",
      "forbidden",
      "not_found",
      "conflict",
    ]);
    for (const reason of WORKSPACE_ACTION_FAILURES) {
      if (reason === "unknown") {
        continue;
      }
      const harness = await live([open(1)]);
      const result = answer(harness);
      const waits = reason === "too_soon" || reason === "rate_limited";
      const failure: WorkspaceActionResult<never> = waits
        ? workspaceActionFailed(reason, 700)
        : workspaceActionFailed(reason);
      const sent = reason !== "too_soon" && reason !== "invalid";
      await harness.answerWrite(sent ? workspaceActionSent(failure) : failure);
      await expect(result, reason).resolves.toEqual(
        waits
          ? refusal(reason, 700)
          : refusal(own.has(reason) ? reason : "failed"),
      );
      // A read after `rate_limited` would be refused as well.
      expect(harness.reads.length, reason).toBe(
        sent && reason !== "rate_limited" ? 1 : 0,
      );
      expect(harness.state.open, reason).toHaveLength(1);
    }
  });

  test("an answer that failed leaves a load that waits for its retry in place", async () => {
    const harness = await live([open(1)]);
    harness.receive(subscribed());
    await harness.answerRead(readFailure("rate_limited"));
    const result = answer(harness);
    await harness.answerWrite(
      workspaceActionSent(workspaceActionFailed("conflict")),
    );
    await expect(result).resolves.toEqual(refusal("conflict"));
    expect(harness.reads).toEqual([]);
    expect(await harness.untilRead()).toBe(
      workspaceRetryDelayMs(0, "rate_limited"),
    );
  });

  test("a reply that names another decision, project, or text is unknown", async () => {
    for (const reply of [
      answered(open(2)),
      answered(open(1, { projectId: PROJECT_2 })),
      answered(open(1), at(HOUR), "Another secret"),
    ]) {
      const harness = await live([open(1)]);
      const result = answer(harness);
      await harness.answerWrite(stored(reply));
      await expect(result).resolves.toEqual({ outcome: "unknown" });
      expect(harness.state.open).toHaveLength(1);
      expect(harness.reads).toHaveLength(1);
    }
  });

  test("an answer that was held back goes when writes go on, or is refused after a while", async () => {
    const harness = await live([open(1), open(2)]);
    const result = answer(harness);
    const first = await harness.answerWrite(workspaceActionHeldBack());
    expect(harness.writes).toEqual([]);
    harness.writeListeners.forEach((listener) => listener());
    await settle();
    const second = await harness.answerWrite(stored(answered(open(1))));
    expect(second.body).toEqual(first.body);
    await expect(result).resolves.toEqual({ outcome: "ok" });

    const other = answer(harness, ANSWER, decisionId(2));
    await harness.answerWrite(workspaceActionHeldBack());
    await harness.pass(DECISION_HELD_BACK_WAIT_MS);
    await expect(other).resolves.toEqual(refusal("unavailable"));
    expect(harness.writes).toEqual([]);
    expect(harness.writeListeners.size).toBe(0);
  });

  test("a sign-out ends an answer at once: unknown when it was sent, and never sent again", async () => {
    const harness = await live([open(1)]);
    const result = answer(harness);
    const [late] = harness.writes;
    harness.setAccount(SIGNED_OUT);
    await expect(result).resolves.toEqual({ outcome: "unknown" });
    late?.answer(stored(answered(open(1))));
    await harness.pass(HOUR);
    expect(harness.writes).toHaveLength(1);
    expect(harness.state.closed).toEqual([]);

    const held = await live([open(1)]);
    const waiting = answer(held);
    await held.answerWrite(workspaceActionHeldBack());
    held.setAccount(SIGNED_OUT);
    await expect(waiting).resolves.toEqual(refusal("unavailable"));
    expect(held.timers).toEqual([]);
  });
});

describe("a run's question", () => {
  test("it is stored with its text and choices, and says when it ends", async () => {
    const harness = await live();
    const asked = harness.ask({ choices: CHOICES });
    const decision = open(1, { choices: CHOICES });
    const write = await harness.answerWrite(stored(decision));
    expect(write.name).toBe("createDecision");
    expect(write.params).toEqual({ projectId: PROJECT_1, runId: runId(1) });
    expect(CreateDecisionRequestSchema.parse(write.body)).toEqual({
      clientEventId: expect.any(String) as string,
      question: QUESTION,
      choices: CHOICES,
    });
    await expect(asked).resolves.toEqual({
      outcome: "stored",
      decisionId: decision.id,
      expiresAt: decision.expiresAt,
    });
  });

  test("each failure of the write has its fixed refusal", async () => {
    const own = new Set([
      "decision_limit",
      "conflict",
      "forbidden",
      "not_found",
    ]);
    for (const reason of DECISION_CREATION_FAILURES) {
      if (reason === "unknown") {
        continue;
      }
      const harness = await live();
      const asked = harness.ask();
      await harness.answerWrite(
        reason === "too_soon" || reason === "rate_limited"
          ? workspaceActionFailed(reason, 700)
          : workspaceActionFailed(reason),
      );
      await expect(asked, reason).resolves.toEqual({
        outcome: "refused",
        reason: own.has(reason) ? reason : "unavailable",
      });
      expect(harness.writes, reason).toEqual([]);
    }
  });

  test("a lost reply sends the same question again, within bounds", async () => {
    const harness = await live();
    const asked = harness.ask();
    const first = await harness.answerWrite(LOST);
    await harness.pass(DECISION_RESEND_DELAYS_MS[0] ?? 0);
    const second = await harness.answerWrite(stored(open(1)));
    expect(second.body).toEqual(first.body);
    await expect(asked).resolves.toMatchObject({ outcome: "stored" });

    const never = harness.ask();
    const next = await harness.answerWrite(LOST);
    expect(next.body).not.toEqual(first.body);
    for (const delayMs of DECISION_RESEND_DELAYS_MS) {
      await harness.pass(delayMs);
      await harness.answerWrite(LOST);
    }
    await expect(never).resolves.toEqual({
      outcome: "refused",
      reason: "unavailable",
    });
    await harness.pass(HOUR);
    expect(harness.writes).toEqual([]);
  });

  test("after a lost reply, a repeat that is refused only for now waits and goes again, within bounds", async () => {
    const harness = await live();
    const asked = harness.ask();
    const first = await harness.answerWrite(LOST);
    await harness.pass(DECISION_RESEND_DELAYS_MS[0] ?? 0);
    await harness.answerWrite(workspaceActionFailed("too_soon", 700));
    // The usual wait is longer than the one that the refusal asks for.
    await harness.pass((DECISION_RESEND_DELAYS_MS[1] ?? 0) - 1);
    expect(harness.writes).toEqual([]);
    await harness.pass(1);
    await harness.answerWrite(
      workspaceActionSent(workspaceActionFailed("rate_limited", 20_000)),
    );
    await harness.pass(19_999);
    expect(harness.writes).toEqual([]);
    await harness.pass(1);
    const last = await harness.answerWrite(stored(open(1)));
    expect(last.body).toEqual(first.body);
    await expect(asked).resolves.toMatchObject({
      outcome: "stored",
      decisionId: decisionId(1),
    });

    const refused = { outcome: "refused", reason: "unavailable" };
    const never = harness.ask();
    await harness.answerWrite(LOST);
    for (const delayMs of DECISION_RESEND_DELAYS_MS) {
      await harness.pass(Math.max(delayMs, 5_000));
      await harness.answerWrite(workspaceActionFailed("rate_limited", 5_000));
    }
    await expect(never).resolves.toEqual(refused);

    // A longer wait than the bound ends it at once.
    const long = harness.ask();
    await harness.answerWrite(LOST);
    await harness.pass(DECISION_RESEND_DELAYS_MS[0] ?? 0);
    await harness.answerWrite(
      workspaceActionFailed("rate_limited", DECISION_RESEND_WAIT_MAX_MS + 1),
    );
    await expect(long).resolves.toEqual(refused);
    expect(harness.timers).toEqual([]);
  });

  test("without a device or a connection, and with a question outside the protocol's rules, nothing is sent", async () => {
    const harness = new Harness();
    const refused = { outcome: "refused", reason: "unavailable" };
    await expect(harness.ask()).resolves.toEqual(refused);
    harness.setConnection("connected");
    harness.setAccount(SIGNED_OUT);
    await expect(harness.ask()).resolves.toEqual(refused);
    harness.setAccount(accountStatus());
    for (const wrong of [
      { question: " " },
      { question: "secret\r\n" },
      { choices: ["one"] },
      { choices: ["same", "same"] },
    ]) {
      await expect(harness.ask(wrong)).resolves.toEqual(refused);
    }
    expect(harness.writes).toEqual([]);
  });

  test("a sign-out or a lost connection during a question ends it at once", async () => {
    for (const end of [
      (harness: Harness) => harness.setAccount(SIGNED_OUT),
      (harness: Harness) =>
        harness.setAccount(accountStatus({}, OTHER_DEVICE_ID)),
      (harness: Harness) => harness.setConnection("offline"),
      (harness: Harness) => harness.service.close(),
    ]) {
      const harness = await live();
      const asked = harness.ask();
      const [late] = harness.writes;
      const waiting = harness.ask({ runId: runId(2) });
      harness.writes[1]?.answer(LOST);
      await settle();
      end(harness);
      for (const result of [asked, waiting]) {
        await expect(result).resolves.toEqual({
          outcome: "refused",
          reason: "unavailable",
        });
      }
      late?.answer(stored(open(1)));
      await harness.pass(HOUR);
      expect(harness.writes).toHaveLength(2);
    }
  });

  test("a reply that is not for this question is not stored", async () => {
    for (const reply of [
      open(1, { projectId: PROJECT_2 }),
      open(1, { runId: runId(2) }),
      open(1, { question: "Another secret?" }),
      open(1, { choices: CHOICES }),
    ]) {
      const harness = await live();
      const asked = harness.ask();
      await harness.answerWrite(stored(reply));
      await expect(asked).resolves.toEqual({
        outcome: "refused",
        reason: "unavailable",
      });
    }
    // Neither is one that the account service could not even read.
    const harness = await live();
    const asked = harness.ask();
    await harness.answerWrite({ ok: true, value: {} });
    await expect(asked).resolves.toMatchObject({ outcome: "refused" });
  });
});

describe("the answer that a run waits for", () => {
  const ANSWERED: RunAnswer = { body: ANSWER, answeredAt: at(HOUR) };

  function wait(
    harness: Harness,
    n = 1,
    signal = new AbortController().signal,
  ) {
    return watch(harness.service.runQuestions.answerOf(decisionId(n), signal));
  }

  test("it comes with the event, also for two projects at once that are not open", async () => {
    const harness = await live();
    harness.setWorkspace(WS_A, null);
    const first = open(1);
    const second = open(2, { projectId: PROJECT_2 });
    await askStored(harness, first);
    await askStored(harness, second);
    const one = wait(harness, 1);
    const two = wait(harness, 2);
    const again = wait(harness, 2);
    harness.receive(answeredEvent(answered(second, at(HOUR), "secret two")));
    await settle();
    expect(one.value).toBe("waiting");
    expect(two.value).toEqual({ body: "secret two", answeredAt: at(HOUR) });
    expect(again.value).toEqual(two.value);
    harness.receive(answeredEvent(answered(first)));
    await settle();
    expect(one.value).toEqual(ANSWERED);
  });

  test("it is kept when it comes before the run waits, also before the question's own reply", async () => {
    const harness = await live();
    await askStored(harness, open(1));
    harness.receive(answeredEvent(answered(open(1))));
    const kept = wait(harness, 1);
    await settle();
    expect(kept.value).toEqual(ANSWERED);

    const asked = harness.ask({ runId: runId(2) });
    harness.receive(createdEvent(open(2)), answeredEvent(answered(open(2))));
    await harness.answerWrite(stored(open(2)));
    await asked;
    const early = wait(harness, 2);
    await settle();
    expect(early.value).toEqual(ANSWERED);

    // A repeated question answers with what was stored by then.
    const repeated = harness.ask({ runId: runId(3) });
    await harness.answerWrite(LOST);
    await harness.pass(DECISION_RESEND_DELAYS_MS[0] ?? 0);
    await harness.answerWrite(stored(answered(open(3))));
    await repeated;
    const found = wait(harness, 3);
    await settle();
    expect(found.value).toEqual(ANSWERED);
  });

  test("it comes from this device's own answer without its event", async () => {
    const harness = await live([open(1)]);
    await askStored(harness, open(1));
    const waiting = wait(harness);
    const pressed = harness.service.answer(PROJECT_1, decisionId(1), ANSWER);
    await harness.answerWrite(stored(answered(open(1))));
    await pressed;
    expect(waiting.value).toEqual(ANSWERED);
  });

  test("an answer missed while the connection was down is read after it is back, for each project that waits", async () => {
    const harness = await live();
    harness.setWorkspace(WS_A, null);
    const second = open(2, { projectId: PROJECT_2 });
    await askStored(harness, open(1));
    await askStored(harness, second);
    const one = wait(harness, 1);
    const two = wait(harness, 2);
    harness.setConnection("offline");
    harness.setConnection("connected");
    expect(harness.reads).toEqual([]);
    harness.receive(subscribed());
    expect(harness.reads.map(({ params }) => params)).toEqual([
      { projectId: PROJECT_1 },
    ]);
    await harness.answerRead(decisions([], [answered(open(1))]));
    expect(one.value).toEqual(ANSWERED);
    expect(two.value).toBe("waiting");
    expect(harness.reads.map(({ params }) => params)).toEqual([
      { projectId: PROJECT_2 },
    ]);
    await harness.answerRead(decisions([second]));
    expect(two.value).toBe("waiting");
    // Only the project that still waits is read the next time.
    harness.receive(subscribed());
    expect(harness.reads.map(({ params }) => params)).toEqual([
      { projectId: PROJECT_2 },
    ]);
  });

  test("a read that fails goes again with a growing wait, until the project is gone", async () => {
    const harness = await live();
    harness.setWorkspace(WS_A, null);
    await askStored(harness, open(1));
    harness.receive(subscribed());
    await harness.answerRead(readFailure("unavailable"));
    await harness.pass(workspaceRetryDelayMs(0, "unavailable"));
    // The decisions of another project are a failure too.
    await harness.answerRead(decisions([open(1, { projectId: PROJECT_2 })]));
    await harness.pass(workspaceRetryDelayMs(1, "failed") - 1);
    expect(harness.reads).toEqual([]);
    await harness.pass(1);
    await harness.answerRead(workspaceReadHeldBack());
    harness.readListeners.forEach((listener) => listener());
    await settle();
    await harness.answerRead(readFailure("not_found"));
    await harness.pass(HOUR);
    expect(harness.reads).toEqual([]);
  });

  test("an answer of this device whose reply was lost is looked for", async () => {
    const harness = await live([open(1)]);
    await askStored(harness, open(1));
    const waiting = wait(harness);
    const pressed = harness.service.answer(PROJECT_1, decisionId(1), ANSWER);
    await harness.answerWrite(LOST);
    // The person opens another project meanwhile.
    harness.setWorkspace(WS_A, null);
    for (const delayMs of DECISION_RESEND_DELAYS_MS) {
      await harness.pass(delayMs);
      await harness.answerWrite(LOST);
    }
    await expect(pressed).resolves.toEqual({ outcome: "unknown" });
    await harness.answerRead(decisions([], [answered(open(1))]));
    expect(waiting.value).toEqual(ANSWERED);
  });

  test("a subscription during a question reads its project after it", async () => {
    const harness = await live();
    harness.setWorkspace(WS_A, null);
    const asked = harness.ask();
    harness.receive(subscribed());
    expect(harness.reads).toEqual([]);
    await harness.answerWrite(stored(open(1)));
    await asked;
    await harness.answerRead(decisions([], [answered(open(1))]));
    const waiting = wait(harness);
    await settle();
    expect(waiting.value).toEqual(ANSWERED);
  });

  test("the signal ends the wait with null, and an answer after that changes nothing", async () => {
    const harness = await live();
    await askStored(harness, open(1));
    const stop = new AbortController();
    const waiting = wait(harness, 1, stop.signal);
    await settle();
    expect(waiting.value).toBe("waiting");
    stop.abort();
    await settle();
    expect(waiting.value).toBeNull();
    harness.receive(answeredEvent(answered(open(1))));
    await settle();
    expect(waiting.value).toBeNull();
    const over = wait(harness, 1, stop.signal);
    // One that nobody asked here waits for its signal.
    const other = new AbortController();
    const unknown = wait(harness, 9, other.signal);
    await settle();
    expect(over.value).toBeNull();
    expect(unknown.value).toBe("waiting");
    other.abort();
    await settle();
    expect(unknown.value).toBeNull();
  });

  test("a finished run and one whose time ended are not read again, but an answer that crossed the run's end still arrives", async () => {
    const harness = await live();
    harness.setWorkspace(WS_A, null);
    await askStored(harness, open(1));
    await askStored(harness, open(2, { projectId: PROJECT_2 }));
    const waiting = wait(harness, 1);
    harness.receive(runEvent(1, "awaiting_input", "cancelled"));
    harness.receive(subscribed());
    expect(harness.readsOf(PROJECT_1)).toBe(0);
    await harness.answerRead(decisions([open(2, { projectId: PROJECT_2 })]));
    // The run supervisor waits a minute longer than the 24 hours.
    await harness.pass(DAY + MINUTE);
    harness.receive(subscribed());
    await harness.answerRead(decisions([open(2, { projectId: PROJECT_2 })]));
    await harness.pass(ASKED_DECISION_MARGIN_MS);
    harness.receive(subscribed());
    expect(harness.reads).toEqual([]);
    harness.receive(answeredEvent(answered(open(1))));
    await settle();
    expect(waiting.value).toEqual(ANSWERED);
  });

  test("with a clock a day ahead, a stored question is neither forgotten nor left unread", async () => {
    const harness = await live([], [], DAY + HOUR);
    harness.setWorkspace(WS_A, null);
    await askStored(harness, open(1));
    // Another question drops the ones that nobody can answer any more.
    await askStored(harness, open(2, { projectId: PROJECT_2 }));
    harness.receive(answeredEvent(answered(open(1))));
    const first = wait(harness, 1);
    const second = wait(harness, 2);
    await settle();
    expect(first.value).toEqual(ANSWERED);
    harness.receive(subscribed());
    await harness.answerRead(
      decisions([], [answered(open(2, { projectId: PROJECT_2 }))]),
    );
    expect(second.value).toEqual(ANSWERED);
  });

  test("after a sign-out, no answer reaches a run of the earlier device", async () => {
    const harness = await live();
    await askStored(harness, open(1));
    const waiting = wait(harness);
    harness.setAccount(accountStatus({}, OTHER_DEVICE_ID));
    harness.receive(subscribed(), answeredEvent(answered(open(1))));
    await settle();
    expect(waiting.value).toBe("waiting");
  });
});

test("after its close the service answers without sending, reading, or waiting", async () => {
  const harness = await live([open(1)]);
  const pressed = harness.service.answer(PROJECT_1, decisionId(1), ANSWER);
  harness.service.close();
  harness.service.close();
  await expect(pressed).resolves.toEqual({ outcome: "unknown" });
  const writes = harness.writes.length;
  await expect(harness.ask()).resolves.toMatchObject({ outcome: "refused" });
  await expect(
    harness.service.answer(PROJECT_1, decisionId(1), ANSWER),
  ).resolves.toMatchObject({ outcome: "refused", reason: "unavailable" });
  expect(harness.writes).toHaveLength(writes);
  expect(harness.timers).toEqual([]);
  for (const listeners of [
    harness.accountListeners,
    harness.connectionListeners,
    harness.messageListeners,
    harness.workspaceListeners,
    harness.readListeners,
    harness.writeListeners,
  ]) {
    expect(listeners.size).toBe(0);
  }
});
