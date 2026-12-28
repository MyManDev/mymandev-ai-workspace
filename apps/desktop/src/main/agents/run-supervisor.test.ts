import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AgentListResponseSchema,
  AgentRunListItemSchema,
  AgentRunStateChangedPayloadSchema,
  canTransition,
  DECISION_LIFETIME_MS,
  decodeClientMessage,
  decodeServerMessage,
  isTerminalRunState,
  ProviderConnectionListResponseSchema,
  RUN_CANCEL_REASONS,
  runReasonAllowed,
  type AgentId,
  type AgentListItem,
  type AgentRunListItem,
  type AgentRunStateChangedEvent,
  type DecisionId,
  type DeviceId,
  type EventId,
  type ProjectId,
  type ProviderConnection,
  type ProviderConnectionId,
  type ProviderKind,
  type RepositoryId,
  type RunId,
  type RunState,
  type UserId,
  type WorkspaceId,
} from "@mymandev/protocol";
import {
  type GrantRecord,
  GrantRecordSchema,
  type PermissionRequest,
} from "@mymandev/permissions";
import { expect, test } from "vitest";
import type {
  AccountStatus,
  ConnectionStatus,
} from "../../shared/ipc-contract.ts";
import type {
  WorkspaceReadFailure,
  WorkspaceReadResult,
} from "../api-reads.ts";
import type { BuildClientEvent, ServerMessage } from "../connection/client.ts";
import {
  createPermissionEnforcement,
  ENFORCEMENT_DENIAL_REASONS,
  type EnforcementDecision,
  type EnforcementDenialReason,
  type GrantStore,
  type HeldRun,
  type PermissionEnforcement,
} from "../permissions/enforcement.ts";
import { createMemoryEnforcementRecorder } from "../permissions/memory-recorder.ts";
import type { DeviceSessionState } from "../session/session.ts";
import { HOST_RUN_ACK_TIMEOUT_MS } from "./host-run.ts";
import { createProviderUseStartCheck } from "./run-start-check.ts";
import {
  createRunExecutorRegistry,
  type RunExecution,
  type RunExecutionOutcome,
  type RunExecutor,
  type RunQuestionOutcome,
} from "./run-executor.ts";
import type {
  RunAnswer,
  RunQuestion,
  RunQuestions,
  RunQuestionStored,
} from "./run-questions.ts";
import {
  createRunSupervisor,
  denialEnd,
  HOST_RUN_REASONS,
  RUN_SUPERVISOR_ABORT_WATCHDOG_MS,
  RUN_SUPERVISOR_ANSWER_MARGIN_MS,
  SIGN_IN_TIMER_STEP_MS,
  RUN_SUPERVISOR_RELOAD_DELAY_MS,
  RUN_SUPERVISOR_RELOAD_MAX_MS,
  RUN_SUPERVISOR_RETRY_DELAY_MS,
  RUN_SUPERVISOR_RETRY_MAX_MS,
  RUN_SUPERVISOR_SEND_INTERVAL_MS,
  type RunStartDecision,
  type RunSupervisor,
  type RunSupervisorAccount,
} from "./run-supervisor.ts";
import type { AgentActivityState } from "./service.ts";

const DEVICE_ID = "0192f0a0-7b3c-7d4e-8f50-000000000004" as DeviceId;
const OTHER_DEVICE_ID = "0192f0a0-7b3c-7d4e-8f50-000000000014" as DeviceId;
const USER_ID = "0192f0a0-7b3c-7d4e-8f50-000000000009" as UserId;
const WS_A = "0192f0a0-7b3c-7d4e-8f50-0000000000a1" as WorkspaceId;
const WS_B = "0192f0a0-7b3c-7d4e-8f50-0000000000a2" as WorkspaceId;
const OWNER = "0192f0a0-7b3c-7d4e-8f50-0000000000c1";
const PROJECT_1 = "0192f0a0-7b3c-7d4e-8f50-0000000000e1" as ProjectId;
const PROJECT_2 = "0192f0a0-7b3c-7d4e-8f50-0000000000e2" as ProjectId;
const AGENT_A = "0192f0a0-7b3c-7d4e-8f50-0000000000f1" as AgentId;
const AGENT_B = "0192f0a0-7b3c-7d4e-8f50-0000000000f2" as AgentId;
const AGENT_FOREIGN = "0192f0a0-7b3c-7d4e-8f50-0000000000f3" as AgentId;
const AGENT_DISABLED = "0192f0a0-7b3c-7d4e-8f50-0000000000f4" as AgentId;
const AGENT_UNKNOWN_HOST = "0192f0a0-7b3c-7d4e-8f50-0000000000f5" as AgentId;
const AGENT_OTHER_PROJECT = "0192f0a0-7b3c-7d4e-8f50-0000000000f6" as AgentId;
const CLAUDE_CONNECTION =
  "0192f0a0-7b3c-7d4e-8f50-0000000000d1" as ProviderConnectionId;
const CODEX_CONNECTION =
  "0192f0a0-7b3c-7d4e-8f50-0000000000d2" as ProviderConnectionId;
const GONE_CONNECTION =
  "0192f0a0-7b3c-7d4e-8f50-0000000000d3" as ProviderConnectionId;
const REPOSITORY = "0192f0a0-7b3c-7d4e-8f50-0000000000b1" as RepositoryId;
const INPUT_MESSAGE = "0192f0a0-7b3c-7d4e-8f50-0000000000b2";
const AT = Date.parse("2026-11-24T10:00:00.000Z");
const WALL_START = Date.parse("2026-11-24T12:00:00.000Z");
const STEP = RUN_SUPERVISOR_SEND_INTERVAL_MS;

function runId(n: number): RunId {
  return `0192f0a0-7b3c-7d4e-8f50-0000000b${n.toString(16).padStart(4, "0")}` as RunId;
}

function eventId(n: number): EventId {
  return `0192f0a0-7b3c-7d4e-8f50-0000000e${n.toString(16).padStart(4, "0")}` as EventId;
}

/** The end of the sign-in by default: 30 days after the test's start. */
const SIGN_IN_END = WALL_START + 30 * 24 * 60 * 60_000;

function accountStatus(
  deviceId: string = DEVICE_ID,
  signInEnd: number = SIGN_IN_END,
): AccountStatus {
  return Object.freeze({
    revision: 1,
    account: Object.freeze({
      kind: "signed_in",
      login: "octocat",
      displayName: "The Octocat",
      deviceId,
      signInExpiresAt: new Date(signInEnd).toISOString(),
    }),
    signIn: Object.freeze({ kind: "idle" }),
    lastOutcome: null,
    deviceKey: "ready",
    replacementPending: false,
    apiOrigin: "set",
    device: "signed_in",
  }) as AccountStatus;
}

const SIGNED_OUT = Object.freeze({
  ...accountStatus(),
  account: Object.freeze({ kind: "signed_out" }),
  device: "signed_out",
}) as AccountStatus;

const CONNECTED: ConnectionStatus = { state: "connected", revision: 1 };
const LOST: ConnectionStatus = {
  state: "waiting",
  reason: "connection_lost",
  retryAt: "2026-11-24T12:00:30.000Z",
  revision: 2,
};
const OFFLINE: ConnectionStatus = {
  state: "offline",
  reason: "not_signed_in",
  revision: 3,
};

/** The agents of the open project, as the owner's account reads them. */
function agentList(projectId: ProjectId = PROJECT_1): AgentListItem[] {
  const agent = (
    id: AgentId,
    extra: { hostDeviceId?: DeviceId; disabledAt?: string } = {},
  ) => ({
    id,
    projectId,
    name: "Test agent",
    ownerMemberId: OWNER,
    disabledAt: extra.disabledAt ?? null,
    ...(extra.hostDeviceId === undefined
      ? {}
      : { hostDeviceId: extra.hostDeviceId }),
  });
  const agents =
    projectId === PROJECT_1
      ? [
          agent(AGENT_A, { hostDeviceId: DEVICE_ID }),
          agent(AGENT_B, { hostDeviceId: DEVICE_ID }),
          agent(AGENT_FOREIGN, { hostDeviceId: OTHER_DEVICE_ID }),
          agent(AGENT_DISABLED, {
            hostDeviceId: DEVICE_ID,
            disabledAt: "2026-11-24T09:00:00.000Z",
          }),
          agent(AGENT_UNKNOWN_HOST),
        ]
      : [agent(AGENT_OTHER_PROJECT, { hostDeviceId: DEVICE_ID })];
  return AgentListResponseSchema.parse({ agents }).agents;
}

interface RunOptions {
  readonly agent?: AgentId;
  /** Seconds after `AT`; defaults to `n`. */
  readonly createdAfter?: number;
  /** Null for a run without a provider connection. */
  readonly connection?: ProviderConnectionId | null;
  readonly project?: ProjectId;
}

function run(
  n: number,
  state: RunState,
  options: RunOptions = {},
): AgentRunListItem {
  const connection =
    options.connection === undefined ? CLAUDE_CONNECTION : options.connection;
  return AgentRunListItemSchema.parse({
    id: runId(n),
    agentId: options.agent ?? AGENT_A,
    projectId: options.project ?? PROJECT_1,
    repositoryId: REPOSITORY,
    state,
    reason: null,
    createdAt: new Date(AT + (options.createdAfter ?? n) * 1_000).toISOString(),
    finishedAt: isTerminalRunState(state) ? new Date(AT).toISOString() : null,
    inputMessageId: INPUT_MESSAGE,
    ...(connection === null ? {} : { providerConnectionId: connection }),
  });
}

function providerConnections(
  ...items: readonly [ProviderConnectionId, ProviderKind][]
): ProviderConnection[] {
  return ProviderConnectionListResponseSchema.parse({
    providerConnections: items.map(([id, kind]) => ({
      id,
      kind,
      label: "Connection",
      createdAt: new Date(AT).toISOString(),
    })),
  }).providerConnections;
}

const BOTH_CONNECTIONS = providerConnections(
  [CLAUDE_CONNECTION, "claude"],
  [CODEX_CONNECTION, "codex"],
);

interface Call {
  readonly execution: RunExecution;
  readonly resolve: (outcome: RunExecutionOutcome) => void;
  readonly reject: (error: unknown) => void;
}

/** An executor whose runs the test ends. */
class FakeExecutor implements RunExecutor {
  readonly calls: Call[] = [];
  /** Throws from `start` instead of answering, when set. */
  throwOnStart = false;

  readonly start = (execution: RunExecution): Promise<RunExecutionOutcome> => {
    if (this.throwOnStart) {
      throw new Error("The executor broke.");
    }
    return new Promise((resolve, reject) => {
      this.calls.push({ execution, resolve, reject });
    });
  };

  get last(): Call {
    const call = this.calls.at(-1);
    if (call === undefined) {
      throw new Error("Nothing was started");
    }
    return call;
  }
}

interface Timer {
  readonly at: number;
  readonly callback: () => void;
  cancelled: boolean;
}

/** Every log line of every harness, for the check that no log holds an ID. */
const allLogs: string[] = [];

interface HarnessOptions {
  readonly runs?: readonly AgentRunListItem[];
  readonly accountStatus?: AccountStatus;
  /** The executors by kind; a Claude executor by default. */
  readonly executors?: Partial<Record<ProviderKind, FakeExecutor>>;
  readonly reserved?: readonly AgentId[];
  readonly beforeStart?: (run: HeldRun) => RunStartDecision;
  /**
   * Whether `beforeStart` is the production check of `provider.use` on the
   * fake enforcement point, which answers `enforcementAnswer`.
   */
  readonly providerUseCheck?: boolean;
  readonly withoutEnforcement?: boolean;
  /** An enforcement point instead of the fake one, such as the real one. */
  readonly enforcement?: Pick<
    PermissionEnforcement,
    "check" | "recheck" | "offer"
  >;
  /** Whether the activity is ready and live at the start; true by default. */
  readonly live?: boolean;
  readonly projectId?: ProjectId | null;
  /** Where the runs' questions go; none by default. */
  readonly questions?: RunQuestions;
  /**
   * The grant store that the supervisor reads, such as the one of the real
   * enforcement point; by default one without records that is usable while
   * `grantsUsable` is true.
   */
  readonly grantStore?: GrantStore;
}

class Harness {
  time = 0;
  accountStatus: AccountStatus = accountStatus();
  connectionStatus: ConnectionStatus = CONNECTED;
  /** Every run that the server holds, of every project. */
  runs: AgentRunListItem[];
  /** The workspace of the open project. */
  workspaceId: WorkspaceId = WS_A;
  projectId: ProjectId | null;
  live: boolean;
  /**
   * The workspaces whose membership ended, as the connection client records
   * them (`membershipEnded`): before any listener hears the frame.
   */
  readonly endedMemberships = new Set<WorkspaceId>();
  /** How many times the supervisor or its models called `sendAs`. */
  sendAsCalls = 0;
  reloads = 1;
  /**
   * Finished runs that the activity's list of recently finished runs no
   * longer holds, as beyond its limit.
   */
  readonly unlistedFinished = new Set<RunId>();
  /**
   * Runs that the activity holds as their creation event built them, without
   * a provider connection or an input message, until the next reload.
   */
  readonly createdByEvent = new Set<RunId>();
  /** The unfinished runs that the last reload of the runs read. */
  snapshot: readonly AgentRunListItem[] = [];
  /** Agents that the activity shows disabled, besides `AGENT_DISABLED`. */
  readonly disabledAgents = new Set<AgentId>();
  /** When the supervisor asked for a reload, on the test's clock. */
  readonly reloadRequests: number[] = [];
  revision = 1;
  readonly claude: FakeExecutor;
  readonly codex: FakeExecutor;
  readonly sent: AgentRunStateChangedEvent[] = [];
  /** Sends whose previous state was not the run's state on the server. */
  readonly violations: string[] = [];
  readonly providerReads: ((
    result: WorkspaceReadResult<{ providerConnections: ProviderConnection[] }>,
  ) => void)[] = [];
  /** What the fake enforcement point answers. */
  enforcementAnswer: EnforcementDenialReason | null = null;
  /** Whether the grant store's `read()` is usable. */
  grantsUsable = true;
  /** The workspace whose records the grant store holds (`workspaceId`). */
  grantsWorkspace: WorkspaceId | null = WS_A;
  readonly enforcementCalls: {
    run: HeldRun;
    request: unknown;
    purpose: "check" | "recheck" | "offer";
    /** The call's ID that a check got beside the request, when it got one. */
    callId?: string;
  }[] = [];
  readonly timers: Timer[] = [];
  readonly logs: string[] = [];
  readonly accountListeners = new Set<(status: AccountStatus) => void>();
  readonly connectionListeners = new Set<(status: ConnectionStatus) => void>();
  readonly messageListeners = new Set<(message: ServerMessage) => void>();
  readonly agentListeners = new Set<(state: AgentActivityState) => void>();
  readonly grantListeners = new Set<() => void>();
  readonly supervisor: RunSupervisor;
  #nextEvent = 0;
  #serverEvents = 0;

  constructor(options: HarnessOptions = {}) {
    this.runs = [...(options.runs ?? [])];
    this.accountStatus = options.accountStatus ?? this.accountStatus;
    this.projectId =
      options.projectId === undefined ? PROJECT_1 : options.projectId;
    this.live = options.live ?? true;
    const executors = options.executors ?? { claude: new FakeExecutor() };
    this.claude = executors.claude ?? new FakeExecutor();
    this.codex = executors.codex ?? new FakeExecutor();
    this.snapshot = this.unfinishedOnServer();
    const readWorkspaceData = ((name: string) => {
      if (name !== "listProviderConnections") {
        throw new Error(`Unexpected read ${name}`);
      }
      return new Promise((resolve) => {
        this.providerReads.push(resolve);
      });
    }) as unknown as RunSupervisorAccount["readWorkspaceData"];
    this.supervisor = createRunSupervisor({
      account: {
        status: () => this.accountStatus,
        onStatusChange: (listener) => {
          this.accountListeners.add(listener);
          return () => this.accountListeners.delete(listener);
        },
        readWorkspaceData,
      },
      connection: {
        sendAs: (build: BuildClientEvent) => this.sendAs(build),
        onMessage: (listener) => {
          this.messageListeners.add(listener);
          return () => this.messageListeners.delete(listener);
        },
        status: () => this.connectionStatus,
        onStatusChange: (listener) => {
          this.connectionListeners.add(listener);
          return () => this.connectionListeners.delete(listener);
        },
        membershipEnded: (workspaceId) =>
          this.endedMemberships.has(workspaceId),
      },
      agents: {
        state: () => this.state(),
        onChange: (listener) => {
          this.agentListeners.add(listener);
          return () => {
            this.agentListeners.delete(listener);
          };
        },
        gateLive: () => this.live && this.projectId !== null,
        runsReloaded: () => this.reloads,
        reloadedRuns: () => this.snapshot,
        requestReload: () => {
          this.reloadRequests.push(this.time);
        },
      },
      grants: {
        onGrantsChanged: (listener) => {
          this.grantListeners.add(listener);
          return () => {
            this.grantListeners.delete(listener);
          };
        },
        read: () =>
          options.grantStore?.read() ?? {
            usable: this.grantsUsable,
            records: [],
          },
        workspaceId: () => this.grantsWorkspace,
      },
      executors: createRunExecutorRegistry(executors),
      ...(options.withoutEnforcement === true
        ? {}
        : options.enforcement !== undefined
          ? { enforcement: options.enforcement }
          : {
              enforcement: {
                check: (held: HeldRun, request: unknown, callId?: string) =>
                  this.decide(held, request, "check", callId),
                recheck: (held: HeldRun, request: unknown) =>
                  this.decide(held, request, "recheck"),
                offer: (held: HeldRun, request: unknown) =>
                  this.decide(held, request, "offer"),
              },
            }),
      ...(options.providerUseCheck === true
        ? {
            beforeStart: createProviderUseStartCheck({
              check: (held: HeldRun, request: unknown) =>
                this.decide(held, request, "check"),
            }),
          }
        : options.beforeStart === undefined
          ? {}
          : { beforeStart: options.beforeStart }),
      reservedAgentIds: options.reserved ?? [],
      ...(options.questions === undefined
        ? {}
        : { questions: options.questions }),
      scheduleTimer: (callback, delayMs) => {
        const timer: Timer = {
          at: this.time + delayMs,
          callback,
          cancelled: false,
        };
        this.timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
      now: () => this.time,
      wallClock: () => WALL_START + this.time,
      newEventId: () => {
        this.#nextEvent += 1;
        return eventId(this.#nextEvent);
      },
      log: (message) => {
        this.logs.push(message);
        allLogs.push(message);
      },
    });
  }

  /** The fake enforcement point: it answers `enforcementAnswer`. */
  decide(
    held: HeldRun,
    request: unknown,
    purpose: "check" | "recheck" | "offer",
    callId?: string,
  ): EnforcementDecision {
    this.enforcementCalls.push({
      run: held,
      request,
      purpose,
      ...(callId === undefined ? {} : { callId }),
    });
    return this.enforcementAnswer === null
      ? { allowed: true, request: request as PermissionRequest }
      : { allowed: false, reason: this.enforcementAnswer };
  }

  /** The open project's unfinished runs on the server, newest first. */
  unfinishedOnServer(): AgentRunListItem[] {
    if (this.projectId === null) {
      return [];
    }
    return this.runs
      .filter(
        (item) =>
          item.projectId === this.projectId && !isTerminalRunState(item.state),
      )
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  /** The agent activity of the open project, as the service gives it. */
  state(): AgentActivityState {
    if (this.projectId === null) {
      return Object.freeze({
        revision: this.revision,
        status: "no_project",
        workspaceId: null,
        projectId: null,
        agents: [],
        unfinishedRuns: [],
        finishedRuns: [],
      });
    }
    const project = this.runs
      .filter((item) => item.projectId === this.projectId)
      .map((item): AgentRunListItem => {
        if (!this.createdByEvent.has(item.id)) {
          return item;
        }
        // Built from the event's payload, which holds the input message
        // but no provider connection, as the agent activity keeps it.
        const copy: Record<string, unknown> = { ...item };
        delete copy.providerConnectionId;
        return Object.freeze(copy) as AgentRunListItem;
      });
    const newestFirst = (a: AgentRunListItem, b: AgentRunListItem) =>
      Date.parse(b.createdAt) - Date.parse(a.createdAt);
    return Object.freeze({
      revision: this.revision,
      status: "ready",
      workspaceId: this.workspaceId,
      projectId: this.projectId,
      agents: agentList(this.projectId).map((agent) =>
        this.disabledAgents.has(agent.id)
          ? { ...agent, disabledAt: new Date(AT).toISOString() }
          : agent,
      ),
      unfinishedRuns: project
        .filter((item) => !isTerminalRunState(item.state))
        .sort(newestFirst),
      finishedRuns: project.filter(
        (item) =>
          isTerminalRunState(item.state) && !this.unlistedFinished.has(item.id),
      ),
    });
  }

  /** The agent activity service tells its listeners. */
  changed(): void {
    this.revision += 1;
    const state = this.state();
    for (const listener of [...this.agentListeners]) {
      listener(state);
    }
  }

  runState(n: number): RunState | undefined {
    return this.runs.find((item) => item.id === runId(n))?.state;
  }

  /** The server sets a run's state, as an applied transition does. */
  setRun(id: RunId, state: RunState): void {
    this.runs = this.runs.map((item) =>
      item.id === id
        ? AgentRunListItemSchema.parse({
            ...item,
            state,
            finishedAt: isTerminalRunState(state)
              ? new Date(AT).toISOString()
              : null,
          })
        : item,
    );
  }

  /** Like the connection client: builds from the identity, checks, sends. */
  sendAs(build: BuildClientEvent) {
    this.sendAsCalls += 1;
    if (this.connectionStatus.state !== "connected") {
      return "not_connected" as const;
    }
    let event;
    try {
      event = build({ userId: USER_ID, deviceId: DEVICE_ID });
    } catch {
      return "invalid" as const;
    }
    const checked = decodeClientMessage(
      JSON.parse(JSON.stringify(event)) as unknown,
    );
    if (
      !checked.ok ||
      checked.kind !== "event" ||
      checked.event.type !== "agent.run.state_changed"
    ) {
      return "invalid" as const;
    }
    const { payload } = checked.event;
    const onServer = this.runs.find((item) => item.id === payload.runId);
    if (
      onServer?.state !== payload.previousState ||
      payload.previousState === null ||
      !canTransition(payload.previousState, payload.state)
    ) {
      this.violations.push(
        `${String(payload.previousState)}>${payload.state} on ${String(onServer?.state)}`,
      );
    }
    this.sent.push(checked.event);
    return "sent" as const;
  }

  get last(): AgentRunStateChangedEvent {
    const event = this.sent.at(-1);
    if (event === undefined) {
      throw new Error("Nothing was sent");
    }
    return event;
  }

  /** The sent transitions as `run previous>next reason`. */
  walk(): string[] {
    return this.sent.map(
      (event) =>
        `${Number.parseInt(event.payload.runId.slice(-4), 16)} ${String(event.payload.previousState)}>${event.payload.state}${event.payload.reason === undefined ? "" : ` ${event.payload.reason}`}`,
    );
  }

  receive(message: ServerMessage): void {
    if (message.kind === "frame") {
      // As the connection client, before any listener hears the frame.
      const { frame } = message;
      if (
        (frame.type === "workspace.unsubscribed" &&
          frame.reason === "membership_ended") ||
        frame.type === "account.removed_from_workspace"
      ) {
        this.endedMemberships.add(frame.workspaceId);
      } else if (frame.type === "workspace.subscribed") {
        this.endedMemberships.delete(frame.workspaceId);
      }
    }
    for (const listener of [...this.messageListeners]) {
      listener(message);
    }
  }

  /**
   * Adds `listener` before every listener of the connection, as a service
   * that `index.ts` creates before the supervisor.
   */
  listenFirst(listener: (message: ServerMessage) => void): void {
    const later = [...this.messageListeners];
    this.messageListeners.clear();
    this.messageListeners.add(listener);
    for (const item of later) {
      this.messageListeners.add(item);
    }
  }

  /**
   * The account's person is removed from `workspaceId`, or leaves it, as the
   * API tells this device: `workspace.unsubscribed` with `membership_ended`
   * while the device is subscribed to it, then
   * `account.removed_from_workspace`.
   */
  endMembership(workspaceId: WorkspaceId, subscribed = true): void {
    if (subscribed) {
      this.receive(
        serverFrame({
          type: "workspace.unsubscribed",
          workspaceId,
          reason: "membership_ended",
        }),
      );
    }
    this.receive(
      serverFrame({
        type: "account.removed_from_workspace",
        workspaceId,
        removedAt: new Date(AT).toISOString(),
      }),
    );
  }

  /**
   * The server applies `event` (the last one sent by default) and relays
   * it: the agent activity follows first, as its service hears the relay
   * before the run's model does, and then the acknowledgement arrives.
   */
  ack(event: AgentRunStateChangedEvent = this.last): void {
    this.setRun(event.payload.runId, event.payload.state);
    this.changed();
    const decoded = decodeServerMessage({ ...event, deviceId: null });
    if (!decoded.ok || decoded.kind !== "event") {
      throw new Error("The relayed transition does not decode");
    }
    this.receive({ kind: "event", event: decoded.event });
  }

  refuse(code: string, id: string = this.last.id): void {
    const decoded = decodeServerMessage({
      protocolVersion: 0,
      type: "event.refused",
      eventId: id,
      code,
    });
    if (!decoded.ok || decoded.kind !== "frame") {
      throw new Error("The refusal does not decode");
    }
    this.receive({ kind: "frame", frame: decoded.frame });
  }

  /**
   * The server relays an `agent.run.state_changed` of run `n` that it made
   * itself, as the cancellation of a disabled agent's runs, while the agent
   * activity does not change, as for a run whose project is not open.
   */
  serverRelays(
    n: number,
    previousState: RunState,
    state: RunState,
    workspaceId: WorkspaceId = WS_A,
  ): void {
    this.#serverEvents += 1;
    const decoded = decodeServerMessage({
      protocolVersion: 0,
      id: eventId(0x9000 + this.#serverEvents),
      occurredAt: new Date(AT).toISOString(),
      workspaceId,
      actor: { kind: "system" },
      deviceId: null,
      type: "agent.run.state_changed",
      payload: {
        runId: runId(n),
        agentId: AGENT_A,
        previousState,
        state,
        ...(state === "cancelled" ? { reason: "agent_disabled" } : {}),
      },
    });
    if (!decoded.ok || decoded.kind !== "event") {
      throw new Error("The server's event does not decode");
    }
    this.receive({ kind: "event", event: decoded.event });
  }

  /** Answers the oldest read of the provider connections. */
  async answerProviders(
    connections: ProviderConnection[] = BOTH_CONNECTIONS,
  ): Promise<void> {
    const resolve = this.providerReads.shift();
    if (resolve === undefined) {
      throw new Error("No read of the provider connections waits");
    }
    resolve({ ok: true, value: { providerConnections: connections } });
    await settle();
  }

  async failProviders(reason: WorkspaceReadFailure): Promise<void> {
    const resolve = this.providerReads.shift();
    if (resolve === undefined) {
      throw new Error("No read of the provider connections waits");
    }
    resolve({ ok: false, reason });
    await settle();
  }

  setAccount(status: AccountStatus): void {
    this.accountStatus = status;
    for (const listener of [...this.accountListeners]) {
      listener(status);
    }
  }

  setConnection(status: ConnectionStatus): void {
    this.connectionStatus = status;
    if (status.state !== "connected") {
      // The agent activity service ends its gate without a change.
      this.live = false;
    }
    for (const listener of [...this.connectionListeners]) {
      listener(status);
    }
  }

  /** A reload of the runs applied, as after `workspace.subscribed`. */
  reload(): void {
    this.live = true;
    this.reloads += 1;
    this.createdByEvent.clear();
    this.snapshot = this.unfinishedOnServer();
    this.changed();
  }

  /**
   * The server creates `item`, and the activity applies its creation event
   * live: the activity holds the run without a provider connection or an
   * input message until the next reload.
   */
  createByEvent(item: AgentRunListItem): void {
    this.runs.push(item);
    this.createdByEvent.add(item.id);
    this.changed();
  }

  /** The connection comes back and the open project reloads. */
  reconnect(): void {
    this.setConnection(CONNECTED);
    this.reload();
  }

  openProject(projectId: ProjectId | null): void {
    this.projectId = projectId;
    this.live = false;
    this.snapshot = [];
    this.changed();
    if (projectId !== null) {
      this.reload();
    }
  }

  grantsChanged(): void {
    for (const listener of [...this.grantListeners]) {
      listener();
    }
  }

  openTimers(): Timer[] {
    return this.timers.filter((timer) => !timer.cancelled);
  }

  /** Moves the clock forward by `ms`, firing the timers that come due. */
  advance(ms: number): void {
    const end = this.time + ms;
    for (;;) {
      const due = this.openTimers()
        .filter((timer) => timer.at <= end)
        .sort((a, b) => a.at - b.at)[0];
      if (due === undefined) {
        break;
      }
      due.cancelled = true;
      this.time = due.at;
      due.callback();
    }
    this.time = end;
  }

  /** Acknowledges the last send and waits out the pace. */
  ackAndStep(): void {
    this.ack();
    this.advance(STEP);
  }
}

/** A server frame, decoded as the connection client passes it on. */
function serverFrame(input: Record<string, unknown>): ServerMessage {
  const decoded = decodeServerMessage({ protocolVersion: 0, ...input });
  if (!decoded.ok || decoded.kind !== "frame") {
    throw new Error("The frame does not decode");
  }
  return { kind: "frame", frame: decoded.frame };
}

/** Lets the promises of the reads and the executors settle. */
async function settle(): Promise<void> {
  for (let index = 0; index < 10; index += 1) {
    await Promise.resolve();
  }
}

/** A harness with one queued run of agent A that runs on the Claude executor. */
async function started(runs: readonly AgentRunListItem[] = [run(1, "queued")]) {
  const h = new Harness({ runs });
  await h.answerProviders();
  expect(h.walk()).toEqual(["1 queued>running"]);
  h.ack();
  expect(h.claude.calls).toHaveLength(1);
  return h;
}

// The host reasons.

test("every host reason is a plain reason that an agent may give, and none is the server's", () => {
  const reserved: readonly string[] = RUN_CANCEL_REASONS;
  for (const reason of Object.values(HOST_RUN_REASONS)) {
    expect(reserved).not.toContain(reason);
    for (const state of ["failed", "cancelled"] as const) {
      const payload = {
        runId: runId(1),
        agentId: AGENT_A,
        previousState: "running" as const,
        state,
        reason,
      };
      expect(AgentRunStateChangedPayloadSchema.safeParse(payload).success).toBe(
        true,
      );
      expect(
        runReasonAllowed({
          actor: { kind: "agent", agentId: AGENT_A },
          payload,
        }),
      ).toBe(true);
    }
  }
  expect(Object.isFrozen(HOST_RUN_REASONS)).toBe(true);
});

// Adoption and the happy path.

test("a queued run of an agent that this device hosts runs on its executor and completes", async () => {
  const h = new Harness({ runs: [run(1, "queued")] });
  // It reads this device's provider connections before anything is sent.
  expect(h.providerReads).toHaveLength(1);
  expect(h.sent).toEqual([]);
  await h.answerProviders();
  expect(h.walk()).toEqual(["1 queued>running"]);
  expect(h.last.actor).toEqual({ kind: "agent", agentId: AGENT_A });
  expect(h.last.workspaceId).toBe(WS_A);
  // The executor starts only after the acknowledgement.
  expect(h.claude.calls).toEqual([]);
  h.ack();
  expect(h.claude.calls).toHaveLength(1);
  const { execution } = h.claude.last;
  expect(execution.run).toEqual({
    runId: runId(1),
    agentId: AGENT_A,
    hostDeviceId: DEVICE_ID,
    repositoryId: REPOSITORY,
    providerConnectionId: CLAUDE_CONNECTION,
  });
  expect(execution.workspaceId).toBe(WS_A);
  expect(execution.projectId).toBe(PROJECT_1);
  expect(execution.inputMessageId).toBe(INPUT_MESSAGE);
  expect(execution.providerKind).toBe("claude");
  expect(execution.signal.aborted).toBe(false);
  expect(Object.isFrozen(execution)).toBe(true);
  expect(Object.isFrozen(execution.run)).toBe(true);
  // The supervisor itself calls the enforcement point before a start only
  // through `beforeStart`, which defaults to allowing every start; the
  // check of `provider.use` is the `beforeStart` that `index.ts` passes in.
  expect(h.enforcementCalls).toEqual([]);

  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  // The pace holds the next send.
  expect(h.sent).toHaveLength(1);
  h.advance(STEP);
  expect(h.walk()).toEqual(["1 queued>running", "1 running>completed"]);
  h.ack();
  h.advance(10 * STEP);
  expect(h.sent).toHaveLength(2);
  expect(h.runState(1)).toBe("completed");
  expect(h.violations).toEqual([]);
});

test("one run of an agent at a time, the oldest first, while each agent has its own", async () => {
  // Created in the order 3, 1, 2; run 3 is the oldest.
  const h = new Harness({
    runs: [
      run(1, "queued", { createdAfter: 20 }),
      run(2, "queued", { createdAfter: 30 }),
      run(3, "queued", { createdAfter: 10 }),
      run(4, "queued", { agent: AGENT_B, createdAfter: 40 }),
    ],
  });
  await h.answerProviders();
  expect(h.walk()).toEqual(["3 queued>running"]);
  h.ackAndStep();
  // Agent B's run goes too, while agent A's oldest runs.
  expect(h.walk()).toEqual(["3 queued>running", "4 queued>running"]);
  h.ackAndStep();
  expect(h.claude.calls.map((call) => call.execution.run.runId)).toEqual([
    runId(3),
    runId(4),
  ]);
  // Nothing more while both run.
  h.advance(10 * STEP);
  expect(h.providerReads).toEqual([]);
  expect(h.sent).toHaveLength(2);

  h.claude.calls[0]?.resolve({ outcome: "completed" });
  await settle();
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe("3 running>completed");
  h.ackAndStep();
  // Agent A's next run is the next oldest: 1, after a new read.
  expect(h.providerReads).toHaveLength(1);
  await h.answerProviders();
  expect(h.walk().at(-1)).toBe("1 queued>running");
  h.ackAndStep();
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.advance(STEP);
  h.ackAndStep();
  await h.answerProviders();
  expect(h.walk().at(-1)).toBe("2 queued>running");
  expect(h.violations).toEqual([]);
});

// A queued run that cannot run here.

test("a queued run fails at once without an executor for its kind or without a provider connection of this device", async () => {
  const h = new Harness({
    runs: [
      // A Codex connection, without a Codex executor.
      run(1, "queued", { connection: CODEX_CONNECTION }),
      // A connection that is not in this device's list.
      run(2, "queued", { agent: AGENT_B, connection: GONE_CONNECTION }),
    ],
  });
  await h.answerProviders();
  expect(h.walk()).toEqual([`1 queued>failed ${HOST_RUN_REASONS.noExecutor}`]);
  h.ackAndStep();
  expect(h.walk()).toEqual([
    `1 queued>failed ${HOST_RUN_REASONS.noExecutor}`,
    `2 queued>failed ${HOST_RUN_REASONS.providerConnectionMissing}`,
  ]);
  h.ackAndStep();
  expect(h.claude.calls).toEqual([]);
  expect(h.codex.calls).toEqual([]);

  expect(h.violations).toEqual([]);
});

test("a queued run that a reload lists without a provider connection is left queued, and the agent's next run goes", async () => {
  // Only the development seed creates such runs.
  const h = new Harness({
    runs: [
      run(1, "queued", { connection: null }),
      run(2, "queued", { connection: null, agent: AGENT_B }),
    ],
  });
  h.reload();
  h.advance(60_000);
  expect(h.providerReads).toEqual([]);
  expect(h.sent).toEqual([]);

  // A newer run of agent A with a connection goes past the seeded one.
  h.runs.push(run(3, "queued"));
  h.reload();
  await h.answerProviders();
  expect(h.walk()).toEqual(["3 queued>running"]);
  expect(h.violations).toEqual([]);
});

test("a failed read of the provider connections sends nothing and is retried with the backoff", async () => {
  const h = new Harness({ runs: [run(1, "queued")] });
  await h.failProviders("unavailable");
  expect(h.sent).toEqual([]);
  expect(h.providerReads).toEqual([]);
  h.changed();
  expect(h.providerReads).toEqual([]);
  h.advance(2_000);
  expect(h.providerReads).toHaveLength(1);
  await h.answerProviders();
  expect(h.walk()).toEqual(["1 queued>running"]);
});

test("with an empty executor registry, every queued run with a provider connection fails at once, and the seeded ones stay queued", async () => {
  expect(createRunExecutorRegistry({}).kinds()).toEqual([]);
  const h = new Harness({
    runs: [
      run(1, "queued"),
      run(2, "queued", { connection: GONE_CONNECTION, agent: AGENT_B }),
      run(3, "queued", { connection: null, agent: AGENT_B, createdAfter: 0 }),
    ],
    executors: {},
  });
  expect(h.providerReads).toHaveLength(1);
  await h.answerProviders();
  expect(h.walk()).toEqual([`1 queued>failed ${HOST_RUN_REASONS.noExecutor}`]);
  h.ackAndStep();
  expect(h.walk()).toEqual([
    `1 queued>failed ${HOST_RUN_REASONS.noExecutor}`,
    `2 queued>failed ${HOST_RUN_REASONS.providerConnectionMissing}`,
  ]);
  h.ackAndStep();
  h.reload();
  h.advance(60_000);
  expect(h.providerReads).toEqual([]);
  expect(h.sent).toHaveLength(2);
  expect(h.runState(3)).toBe("queued");
  expect(h.violations).toEqual([]);
});

test("a run created live waits for the reload that lists it, and then runs with its provider connection and input message", async () => {
  const h = new Harness();
  // The creation event alone: the activity holds the run without its
  // provider connection, so nothing is decided.
  h.createByEvent(run(1, "queued"));
  expect(h.state().unfinishedRuns[0]?.providerConnectionId).toBeUndefined();
  h.advance(60_000);
  expect(h.providerReads).toEqual([]);
  expect(h.sent).toEqual([]);

  // The reload that the creation asked for lists it.
  h.reload();
  await h.answerProviders();
  expect(h.walk()).toEqual(["1 queued>running"]);
  h.ack();
  const { execution } = h.claude.last;
  expect(execution.run.providerConnectionId).toBe(CLAUDE_CONNECTION);
  expect(execution.inputMessageId).toBe(INPUT_MESSAGE);

  // A run created live behind a listed one: the listed one goes first, and
  // the new one waits for its own reload.
  const g = new Harness({ runs: [run(1, "queued", { agent: AGENT_B })] });
  g.createByEvent(run(2, "queued"));
  await g.answerProviders();
  g.ack();
  g.advance(60_000);
  expect(g.walk()).toEqual(["1 queued>running"]);
  expect(g.providerReads).toEqual([]);
  g.reload();
  await g.answerProviders();
  expect(g.walk()).toEqual(["1 queued>running", "2 queued>running"]);
  expect(g.violations).toEqual([]);
});

// The executor's outcome.

test("an executor's failure becomes failed with its code, or executor_failed", async () => {
  const outcomes: [string, (call: Call) => void, string][] = [
    [
      "a code",
      (call) => call.resolve({ outcome: "failed", reason: "provider_quota" }),
      "provider_quota",
    ],
    [
      "a message",
      (call) =>
        call.resolve({
          outcome: "failed",
          reason: "Quota of C:\\Users exceeded",
        }),
      HOST_RUN_REASONS.executorFailed,
    ],
    [
      "a server code",
      (call) => call.resolve({ outcome: "failed", reason: "agent_disabled" }),
      // Fits the pattern, but only the server gives it.
      HOST_RUN_REASONS.executorFailed,
    ],
    ...Object.values(HOST_RUN_REASONS).map(
      (reason): [string, (call: Call) => void, string] => [
        `the host code ${reason}`,
        (call) => call.resolve({ outcome: "failed", reason }),
        // Fits the pattern, but only the supervisor gives it.
        HOST_RUN_REASONS.executorFailed,
      ],
    ),
    [
      "a rejection",
      (call) => call.reject(new Error("boom")),
      HOST_RUN_REASONS.executorFailed,
    ],
    [
      "a malformed outcome",
      (call) =>
        call.resolve({ outcome: "done" } as unknown as RunExecutionOutcome),
      HOST_RUN_REASONS.executorFailed,
    ],
  ];
  for (const [label, end, reason] of outcomes) {
    const h = await started();
    end(h.claude.last);
    await settle();
    h.advance(STEP);
    expect(h.walk().at(-1), label).toBe(`1 running>failed ${reason}`);
    expect(h.violations, label).toEqual([]);
  }

  // An executor that throws at its start.
  const h = new Harness({ runs: [run(1, "queued")] });
  h.claude.throwOnStart = true;
  await h.answerProviders();
  h.ack();
  await settle();
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe(
    `1 running>failed ${HOST_RUN_REASONS.executorFailed}`,
  );
});

// Offerings: decided, held by nothing, recorded by nothing.

test("an offering of an executor is decided by the enforcement point, holds nothing, and denies once the run is aborted", async () => {
  const h = await started();
  const { execution } = h.claude.last;
  const request = { capability: "repo.write", agentId: AGENT_A };
  const offered = execution.offer(request);
  expect(offered).toEqual({ allowed: true, request });
  // Nothing is held, so there is no `end` and a change of the grants has
  // nothing to check again.
  expect("end" in offered).toBe(false);
  expect(h.enforcementCalls.map((call) => call.purpose)).toEqual(["offer"]);
  expect(h.enforcementCalls[0]?.run).toBe(execution.run);
  h.grantsChanged();
  expect(execution.signal.aborted).toBe(false);
  expect(h.enforcementCalls.map((call) => call.purpose)).toEqual(["offer"]);

  // A denial is passed on as it is, and nothing ends the run.
  h.enforcementAnswer = "no_grant";
  expect(execution.offer(request)).toEqual({
    allowed: false,
    reason: "no_grant",
  });
  expect(execution.signal.aborted).toBe(false);
  h.enforcementAnswer = null;

  // Once a held action is denied and the run is aborted, every offering
  // denies, as every check does.
  expect(
    execution.check({ capability: "provider.use", agentId: AGENT_A }, undefined)
      .allowed,
  ).toBe(true);
  h.enforcementAnswer = "no_grant";
  h.grantsChanged();
  expect(execution.signal.aborted).toBe(true);
  h.enforcementAnswer = null;
  expect(execution.offer(request)).toEqual({
    allowed: false,
    reason: "check_failed",
  });
  h.advance(STEP);
});

test("without an enforcement point every offering of an executor denies", async () => {
  const h = new Harness({ runs: [run(1, "queued")], withoutEnforcement: true });
  await h.answerProviders();
  h.ack();
  expect(
    h.claude.last.execution.offer({
      capability: "repo.write",
      agentId: AGENT_A,
    }),
  ).toEqual({ allowed: false, reason: "check_failed" });
  expect(h.enforcementCalls).toEqual([]);
});

// Stops: grants and the sign-in.

test("a lost grant aborts the run and reports it cancelled; an ended action is not checked again", async () => {
  const h = await started();
  const { execution } = h.claude.last;
  const request = { capability: "provider.use", agentId: AGENT_A };
  const check = execution.check(request, undefined);
  expect(check.allowed).toBe(true);
  expect(h.enforcementCalls).toHaveLength(1);
  expect(h.enforcementCalls[0]?.run).toBe(execution.run);

  // A change that keeps the grant changes nothing. The action runs
  // already, so it is checked again with `recheck`, which records no start.
  h.grantsChanged();
  expect(execution.signal.aborted).toBe(false);
  expect(h.enforcementCalls.map((call) => call.purpose)).toEqual([
    "check",
    "recheck",
  ]);
  expect(h.enforcementCalls[1]?.run).toBe(execution.run);

  h.enforcementAnswer = "no_grant";
  h.grantsChanged();
  expect(execution.signal.aborted).toBe(true);
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe(
    `1 running>cancelled ${HOST_RUN_REASONS.grantInactive}`,
  );
  // Every check after the abort denies, and the late outcome is ignored.
  h.enforcementAnswer = null;
  expect(execution.check(request, undefined)).toEqual({
    allowed: false,
    reason: "check_failed",
  });
  h.ackAndStep();
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.advance(10 * STEP);
  expect(h.sent).toHaveLength(2);

  // An action that ended is not checked again.
  const g = await started();
  const ended = g.claude.last.execution.check(request, undefined);
  if (!ended.allowed) {
    throw new Error("The check was denied");
  }
  ended.end();
  g.enforcementAnswer = "no_grant";
  g.grantsChanged();
  expect(g.claude.last.execution.signal.aborted).toBe(false);
  expect(g.sent).toHaveLength(1);

  // A denial of the sign-in reports signed_out.
  const f = await started();
  f.claude.last.execution.check(request, undefined);
  f.enforcementAnswer = "sign_in_invalid";
  f.grantsChanged();
  f.advance(STEP);
  expect(f.walk().at(-1)).toBe(
    `1 running>cancelled ${HOST_RUN_REASONS.signedOut}`,
  );
  expect(f.violations).toEqual([]);
});

test("an executor's check gives the enforcement point the call's ID beside the request, and the held action is the request alone: two calls of one request are re-checked once", async () => {
  const h = await started();
  const { execution } = h.claude.last;
  const shell = {
    capability: "terminal.execute",
    agentId: AGENT_A,
    repositoryId: REPOSITORY,
  };
  const callId = "3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
  const otherCallId = "9b2e7c1d-4f3a-4e5b-a6c7-d8e9f0a1b2c3";
  const check = execution.check(shell, callId);
  expect(check).toMatchObject({ allowed: true, request: shell });
  // The same request for another call, with that call's ID.
  expect(execution.check(shell, otherCallId)).toMatchObject({
    allowed: true,
    request: shell,
  });
  // A check that no tool call makes passes no ID, and none is given.
  execution.check({ capability: "provider.use", agentId: AGENT_A }, undefined);
  h.grantsChanged();
  expect(h.enforcementCalls).toEqual([
    { run: execution.run, request: shell, purpose: "check", callId },
    {
      run: execution.run,
      request: shell,
      purpose: "check",
      callId: otherCallId,
    },
    {
      run: execution.run,
      request: { capability: "provider.use", agentId: AGENT_A },
      purpose: "check",
    },
    // One re-check of the request that both calls hold: the ID is no part
    // of a held action.
    { run: execution.run, request: shell, purpose: "recheck" },
    {
      run: execution.run,
      request: { capability: "provider.use", agentId: AGENT_A },
      purpose: "recheck",
    },
  ]);
  expect(JSON.stringify(h.logs)).not.toContain(callId);
  expect(JSON.stringify(h.logs)).not.toContain(otherCallId);
  expect(h.violations).toEqual([]);
});

test("a held terminal.execute is checked again with recheck only, and each denial while connected maps to its report", async () => {
  // A held shell: every re-check uses recheck, never check, so the
  // enforcement point records no false shell start.
  const h = await started();
  const shell = {
    capability: "terminal.execute",
    agentId: AGENT_A,
    repositoryId: REPOSITORY,
  };
  expect(h.claude.last.execution.check(shell, undefined).allowed).toBe(true);
  for (let round = 0; round < 3; round += 1) {
    h.grantsChanged();
  }
  expect(h.enforcementCalls.map((call) => call.purpose)).toEqual([
    "check",
    "recheck",
    "recheck",
    "recheck",
  ]);

  const cases: [EnforcementDenialReason, string][] = [
    ["no_grant", `cancelled ${HOST_RUN_REASONS.grantInactive}`],
    ["signed_out", `cancelled ${HOST_RUN_REASONS.signedOut}`],
    ["sign_in_invalid", `cancelled ${HOST_RUN_REASONS.signedOut}`],
    ["device_unknown", `cancelled ${HOST_RUN_REASONS.signedOut}`],
    ["not_this_device", `cancelled ${HOST_RUN_REASONS.signedOut}`],
    ["store_unusable", `failed ${HOST_RUN_REASONS.grantCheckUnavailable}`],
    ["clock_invalid", `failed ${HOST_RUN_REASONS.grantCheckUnavailable}`],
    ["record_failed", `failed ${HOST_RUN_REASONS.grantCheckUnavailable}`],
    ["check_failed", `failed ${HOST_RUN_REASONS.grantCheckUnavailable}`],
    ["run_invalid", `failed ${HOST_RUN_REASONS.grantCheckUnavailable}`],
    ["request_invalid", `failed ${HOST_RUN_REASONS.grantCheckUnavailable}`],
    ["no_scope", `failed ${HOST_RUN_REASONS.grantCheckUnavailable}`],
    ["request_mismatch", `failed ${HOST_RUN_REASONS.grantCheckUnavailable}`],
  ];
  expect(new Set(cases.map(([reason]) => reason))).toEqual(
    new Set(ENFORCEMENT_DENIAL_REASONS),
  );
  for (const [reason, report] of cases) {
    const g = await started();
    g.claude.last.execution.check(shell, undefined);
    g.enforcementAnswer = reason;
    g.grantsChanged();
    expect(g.claude.last.execution.signal.aborted, reason).toBe(true);
    g.advance(STEP);
    expect(g.walk().at(-1), reason).toBe(`1 running>${report}`);
    expect(g.violations, reason).toEqual([]);
  }
});

test("the same request checked many times is held once, until each of its checks ended", async () => {
  const h = await started();
  const { execution } = h.claude.last;
  const use = { capability: "provider.use", agentId: AGENT_A };
  const read = {
    capability: "repo.read",
    agentId: AGENT_A,
    repositoryId: REPOSITORY,
  };
  // An executor that never calls end().
  for (let index = 0; index < 1_000; index += 1) {
    execution.check(use, undefined);
  }
  const ends: (() => void)[] = [];
  for (let index = 0; index < 2; index += 1) {
    const check = execution.check(read, undefined);
    if (!check.allowed) {
      throw new Error("The check was denied");
    }
    ends.push(check.end);
  }
  const rechecks = () =>
    h.enforcementCalls.filter((call) => call.purpose === "recheck");
  h.grantsChanged();
  // One recheck for each distinct request, not one for each check.
  expect(rechecks().map((call) => call.request)).toEqual([use, read]);

  // One of the two checks of `read` ended: it is still held.
  ends[0]?.();
  ends[0]?.();
  h.grantsChanged();
  expect(rechecks()).toHaveLength(4);
  // Both ended: only `use` is held.
  ends[1]?.();
  h.grantsChanged();
  expect(
    rechecks()
      .slice(4)
      .map((call) => call.request),
  ).toEqual([use]);
  expect(execution.signal.aborted).toBe(false);
});

test("an aborted executor that never settles keeps its agent waiting, and is logged once after 30 seconds", async () => {
  const line =
    "An aborted run executor did not settle within 30 seconds; its agent waits.";
  const h = await started([
    run(1, "queued"),
    run(2, "queued", { createdAfter: 9 }),
  ]);
  h.setConnection(LOST);
  expect(h.claude.last.execution.signal.aborted).toBe(true);
  h.advance(RUN_SUPERVISOR_ABORT_WATCHDOG_MS - 1);
  expect(h.logs).not.toContain(line);
  h.advance(1);
  expect(h.logs.filter((message) => message === line)).toHaveLength(1);
  h.reconnect();
  h.advance(STEP);
  h.ackAndStep();
  h.advance(10 * RUN_SUPERVISOR_ABORT_WATCHDOG_MS);
  expect(h.logs.filter((message) => message === line)).toHaveLength(1);
  // The agent's next run still waits for the executor.
  expect(h.providerReads).toEqual([]);
  expect(h.walk().at(-1)).toBe(
    `1 running>failed ${HOST_RUN_REASONS.hostInterrupted}`,
  );
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  expect(h.providerReads).toHaveLength(1);

  // An executor that settles in time is not logged.
  const g = await started();
  g.setConnection(LOST);
  g.claude.last.resolve({ outcome: "completed" });
  await settle();
  g.advance(10 * RUN_SUPERVISOR_ABORT_WATCHDOG_MS);
  expect(g.logs).not.toContain(line);
});

test("without an enforcement point, every check of an executor denies", async () => {
  const h = new Harness({ runs: [run(1, "queued")], withoutEnforcement: true });
  await h.answerProviders();
  h.ack();
  expect(
    h.claude.last.execution.check({ capability: "provider.use" }, undefined),
  ).toEqual({ allowed: false, reason: "check_failed" });
});

test("a sign-out aborts the run at once and reports it cancelled after the next sign-in and reload", async () => {
  const h = await started();
  const { execution } = h.claude.last;
  h.setAccount(SIGNED_OUT);
  expect(execution.signal.aborted).toBe(true);
  h.setConnection(OFFLINE);
  h.advance(60_000);
  expect(h.sent).toHaveLength(1);

  // The agent's next run waits for the aborted executor to settle.
  h.runs.push(run(2, "queued", { createdAfter: 60 }));
  h.setAccount(accountStatus());
  h.reconnect();
  h.advance(STEP);
  expect(h.walk()).toEqual([
    "1 queued>running",
    `1 running>cancelled ${HOST_RUN_REASONS.signedOut}`,
  ]);
  // A fresh model: a new event.
  expect(h.last.id).toBe(eventId(2));
  h.ackAndStep();
  expect(h.providerReads).toEqual([]);
  h.claude.calls[0]?.resolve({ outcome: "completed" });
  await settle();
  expect(h.providerReads).toHaveLength(1);
  await h.answerProviders();
  expect(h.walk().at(-1)).toBe("2 queued>running");
  expect(h.violations).toEqual([]);
});

test("a sign-out whose run the server already finished sends nothing after the reload", async () => {
  const h = await started();
  h.setAccount(SIGNED_OUT);
  h.setConnection(OFFLINE);
  // The server cancelled the run meanwhile (for example, a removal).
  h.setRun(runId(1), "cancelled");
  h.setAccount(accountStatus());
  h.reconnect();
  h.advance(10 * STEP);
  expect(h.sent).toHaveLength(1);
});

test("the end of the sign-in stops every run, reported cancelled, and nothing starts until a new sign-in moves it", async () => {
  // The sign-in ends one minute after the start, while the connection
  // stays open (the server's grace).
  const end = WALL_START + 60_000;
  const h = new Harness({
    runs: [run(1, "queued"), run(2, "queued", { agent: AGENT_B })],
    accountStatus: accountStatus(DEVICE_ID, end),
  });
  await h.answerProviders();
  h.ackAndStep();
  h.ack();
  expect(h.claude.calls).toHaveLength(2);
  h.advance(60_000 - h.time - 1);
  expect(h.claude.calls[0]?.execution.signal.aborted).toBe(false);
  h.advance(1);
  expect(h.claude.calls[0]?.execution.signal.aborted).toBe(true);
  expect(h.claude.calls[1]?.execution.signal.aborted).toBe(true);
  h.advance(STEP);
  h.ackAndStep();
  h.ackAndStep();
  expect(h.walk().slice(2).sort()).toEqual([
    `1 running>cancelled ${HOST_RUN_REASONS.signedOut}`,
    `2 running>cancelled ${HOST_RUN_REASONS.signedOut}`,
  ]);
  for (const call of h.claude.calls) {
    call.resolve({ outcome: "completed" });
  }
  await settle();

  // A queued run waits while the sign-in is over.
  h.runs.push(run(3, "queued", { createdAfter: 60 }));
  h.reload();
  h.advance(60_000);
  expect(h.providerReads).toEqual([]);
  // A new sign-in moves the end: the run goes.
  h.setAccount(accountStatus(DEVICE_ID, WALL_START + h.time + 60 * 60_000));
  expect(h.providerReads).toHaveLength(1);
  await h.answerProviders();
  expect(h.walk().at(-1)).toBe("3 queued>running");
  expect(h.violations).toEqual([]);
});

test("the timer of the end of the sign-in follows the account, waits in steps, and a start acknowledged after the end does not start", async () => {
  // A renewal before the end moves the timer.
  const h = await started();
  h.setAccount(accountStatus(DEVICE_ID, WALL_START + h.time + 1_000));
  h.setAccount(accountStatus(DEVICE_ID, WALL_START + h.time + 5_000));
  h.advance(4_999);
  expect(h.claude.last.execution.signal.aborted).toBe(false);
  h.advance(1);
  expect(h.claude.last.execution.signal.aborted).toBe(true);

  // An end far ahead waits in steps that read the account again.
  const g = await started();
  expect(
    g.openTimers().every((timer) => timer.at - g.time <= SIGN_IN_TIMER_STEP_MS),
  ).toBe(true);
  g.advance(SIGN_IN_TIMER_STEP_MS);
  expect(g.claude.last.execution.signal.aborted).toBe(false);
  g.advance(SIGN_IN_END - WALL_START - g.time);
  expect(g.claude.last.execution.signal.aborted).toBe(true);

  // A start that the sign-in's end overtook is reported, not started.
  const f = new Harness({
    runs: [run(1, "queued")],
    accountStatus: accountStatus(DEVICE_ID, WALL_START + 100),
  });
  await f.answerProviders();
  expect(f.walk()).toEqual(["1 queued>running"]);
  f.advance(100);
  f.ack();
  expect(f.claude.calls).toEqual([]);
  f.advance(STEP);
  expect(f.walk().at(-1)).toBe(
    `1 running>cancelled ${HOST_RUN_REASONS.signedOut}`,
  );
  expect(f.violations).toEqual([]);

  // An end that has passed, or cannot be read, starts nothing.
  const unreadable = accountStatus();
  for (const status of [
    accountStatus(DEVICE_ID, WALL_START - 1),
    Object.freeze({
      ...unreadable,
      account: Object.freeze({
        ...unreadable.account,
        signInExpiresAt: "not a time",
      }),
    }) as AccountStatus,
  ]) {
    const e = new Harness({ runs: [run(1, "queued")], accountStatus: status });
    e.advance(60_000);
    expect(e.providerReads).toEqual([]);
    expect(e.sent).toEqual([]);
  }

  // Close cancels the timer.
  const d = await started();
  d.supervisor.close();
  expect(d.openTimers()).toEqual([]);
});

test("another device drops every run without a report", async () => {
  const h = await started();
  h.setAccount(accountStatus(OTHER_DEVICE_ID));
  expect(h.claude.last.execution.signal.aborted).toBe(true);
  h.setAccount(accountStatus());
  h.reload();
  h.advance(STEP);
  // Back on this device, the run is only an interrupted one.
  expect(h.walk().at(-1)).toBe(
    `1 running>failed ${HOST_RUN_REASONS.hostInterrupted}`,
  );
});

test("the server finishing a run aborts its execution and sends nothing", async () => {
  const h = await started();
  h.setRun(runId(1), "cancelled");
  h.changed();
  expect(h.claude.last.execution.signal.aborted).toBe(true);
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.advance(10 * STEP);
  expect(h.sent).toHaveLength(1);
});

test("the server finishing a run while another project, or none, is open aborts its execution from the run's own event, and sends nothing", async () => {
  for (const open of [PROJECT_2, null]) {
    const h = await started();
    h.openProject(open);
    h.advance(10 * STEP);
    expect(h.claude.last.execution.signal.aborted).toBe(false);
    h.setRun(runId(1), "cancelled");
    h.serverRelays(1, "running", "cancelled");
    expect(h.claude.last.execution.signal.aborted).toBe(true);
    expect(h.logs).toContain(
      "The server finished a run that ran on this device.",
    );
    h.claude.last.resolve({ outcome: "completed" });
    await settle();
    // Its project, opened again, shows the run finished.
    h.openProject(PROJECT_1);
    h.advance(10 * STEP);
    expect(h.sent).toHaveLength(1);
    expect(h.violations).toEqual([]);
  }
});

test("the server finishing a run whose end is due behind another transition drops that end, whether its project is open or not", async () => {
  for (const open of [PROJECT_1, PROJECT_2]) {
    const h = new Harness({
      runs: [run(1, "queued"), run(2, "queued", { agent: AGENT_B })],
    });
    await h.answerProviders();
    h.ackAndStep();
    h.ackAndStep();
    h.openProject(open);
    h.advance(10 * STEP);
    // Run 2's end is on its way, and run 1's end is due behind it.
    h.claude.calls[1]!.resolve({ outcome: "completed" });
    await settle();
    h.claude.calls[0]!.resolve({ outcome: "completed" });
    await settle();
    expect(h.walk().at(-1)).toBe("2 running>completed");
    // The server cancels run 1 meanwhile: the activity shows it only while
    // its project is open, and the run's own event comes either way.
    h.setRun(runId(1), "cancelled");
    if (open === PROJECT_1) {
      h.changed();
    }
    h.serverRelays(1, "running", "cancelled");
    h.ack();
    h.advance(10 * STEP);
    expect(h.walk()).toEqual([
      "1 queued>running",
      "2 queued>running",
      "2 running>completed",
    ]);
    expect(h.violations).toEqual([]);
  }
});

test("the device's own end of a run, relayed back as its acknowledgement, is no end of the server's, and the server's end of a run that this device does not hold changes nothing", async () => {
  for (const open of [PROJECT_1, PROJECT_2]) {
    const h = await started();
    h.openProject(open);
    h.advance(10 * STEP);
    h.serverRelays(7, "running", "cancelled");
    expect(h.claude.last.execution.signal.aborted).toBe(false);
    h.claude.last.resolve({ outcome: "completed" });
    await settle();
    h.advance(STEP);
    expect(h.walk().at(-1)).toBe("1 running>completed");
    h.ack();
    h.advance(10 * STEP);
    expect(h.runState(1)).toBe("completed");
    expect(h.logs).not.toContain(
      "The server finished a run that ran on this device.",
    );
    expect(h.sent).toHaveLength(2);
    expect(h.violations).toEqual([]);
  }
});

// Interrupted runs.

test("after a reload, the running and awaiting runs that this process does not hold are reported failed", async () => {
  const h = new Harness({
    runs: [
      run(1, "running"),
      run(2, "awaiting_input", { agent: AGENT_B }),
      run(3, "queued"),
    ],
    executors: {},
  });
  expect(h.walk()).toEqual([
    `1 running>failed ${HOST_RUN_REASONS.hostInterrupted}`,
  ]);
  h.ackAndStep();
  expect(h.walk()).toEqual([
    `1 running>failed ${HOST_RUN_REASONS.hostInterrupted}`,
    `2 awaiting_input>failed ${HOST_RUN_REASONS.hostInterrupted}`,
  ]);
  h.ackAndStep();
  // The queued run waits: no executor is registered.
  h.reload();
  h.advance(10 * STEP);
  expect(h.sent).toHaveLength(2);
  expect(h.violations).toEqual([]);
});

test("an interrupted run is looked for only after a reload, and a run that the supervisor holds is none", async () => {
  const h = await started();
  h.reload();
  h.advance(10 * STEP);
  expect(h.sent).toHaveLength(1);
  expect(h.claude.last.execution.signal.aborted).toBe(false);
});

// Refusals.

test("a start refused with conflict is dropped, never retried, and the agent waits for the next reload", async () => {
  const h = new Harness({
    runs: [run(1, "queued"), run(2, "queued")],
  });
  await h.answerProviders();
  h.refuse("conflict");
  h.changed();
  h.advance(60_000);
  expect(h.walk()).toEqual(["1 queued>running"]);
  expect(h.providerReads).toEqual([]);
  expect(h.claude.calls).toEqual([]);
  // It asked for that reload.
  expect(h.reloadRequests).toEqual([RUN_SUPERVISOR_RELOAD_DELAY_MS]);

  // The reload brings the truth: still queued, so it is adopted again.
  h.reload();
  await h.answerProviders();
  expect(h.walk()).toEqual(["1 queued>running", "1 queued>running"]);
  expect(h.sent[1]?.id).not.toBe(h.sent[0]?.id);
  expect(h.violations).toEqual([]);
});

test("a start refused with rate_limited is sent again with a new event after the backoff", async () => {
  const h = new Harness({ runs: [run(1, "queued")] });
  await h.answerProviders();
  h.refuse("rate_limited");
  h.advance(RUN_SUPERVISOR_RETRY_DELAY_MS - 1);
  expect(h.sent).toHaveLength(1);
  h.advance(1);
  expect(h.walk()).toEqual(["1 queued>running", "1 queued>running"]);
  expect(h.sent[1]?.id).not.toBe(h.sent[0]?.id);
  h.ack();
  expect(h.claude.calls).toHaveLength(1);
  expect(h.violations).toEqual([]);

  // Each further rate_limited doubles the wait, up to its bound, until an
  // acknowledgement.
  const g = new Harness({ runs: [run(1, "queued")] });
  await g.answerProviders();
  const waits: number[] = [];
  for (let round = 0; round < 5; round += 1) {
    const before = g.sent.length;
    const at = g.time;
    g.refuse("rate_limited");
    while (g.sent.length === before) {
      g.advance(1_000);
    }
    waits.push(g.time - at);
  }
  expect(waits).toEqual([
    RUN_SUPERVISOR_RETRY_DELAY_MS,
    2 * RUN_SUPERVISOR_RETRY_DELAY_MS,
    4 * RUN_SUPERVISOR_RETRY_DELAY_MS,
    RUN_SUPERVISOR_RETRY_MAX_MS,
    RUN_SUPERVISOR_RETRY_MAX_MS,
  ]);
  g.ack();
  expect(g.claude.calls).toHaveLength(1);

  // A run that the server moved on meanwhile is not sent again.
  const f = new Harness({ runs: [run(1, "queued")] });
  await f.answerProviders();
  f.refuse("rate_limited");
  f.setRun(runId(1), "cancelled");
  f.changed();
  f.advance(RUN_SUPERVISOR_RETRY_MAX_MS);
  expect(f.sent).toHaveLength(1);
  expect(f.violations).toEqual([]);
});

test("a completion refused with rate_limited is sent again later and never reported interrupted, and owed transitions survive it", async () => {
  const h = await started();
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe("1 running>completed");
  const first = h.last.id;
  h.refuse("rate_limited");
  // A reload during the backoff does not report the run as interrupted.
  h.reload();
  h.advance(RUN_SUPERVISOR_RETRY_DELAY_MS - 1);
  expect(h.sent).toHaveLength(2);
  h.advance(1);
  expect(h.walk()).toEqual([
    "1 queued>running",
    "1 running>completed",
    "1 running>completed",
  ]);
  expect(h.last.id).not.toBe(first);
  h.ackAndStep();
  h.reload();
  h.advance(60_000);
  expect(h.sent).toHaveLength(3);
  expect(h.runState(1)).toBe("completed");
  expect(h.violations).toEqual([]);

  // Two owed reports after a lost connection: the first is limited, the
  // second goes, and the first follows after the backoff.
  const g = new Harness({
    runs: [run(1, "queued"), run(2, "queued", { agent: AGENT_B })],
  });
  await g.answerProviders();
  g.ackAndStep();
  g.ack();
  expect(g.claude.calls).toHaveLength(2);
  g.setConnection(LOST);
  g.reconnect();
  g.advance(STEP);
  expect(g.walk().at(-1)).toBe(
    `1 running>failed ${HOST_RUN_REASONS.hostInterrupted}`,
  );
  g.refuse("rate_limited");
  g.advance(STEP);
  expect(g.walk().at(-1)).toBe(
    `2 running>failed ${HOST_RUN_REASONS.hostInterrupted}`,
  );
  g.ackAndStep();
  g.reload();
  g.advance(RUN_SUPERVISOR_RETRY_DELAY_MS);
  expect(g.walk().slice(2)).toEqual([
    `1 running>failed ${HOST_RUN_REASONS.hostInterrupted}`,
    `2 running>failed ${HOST_RUN_REASONS.hostInterrupted}`,
    `1 running>failed ${HOST_RUN_REASONS.hostInterrupted}`,
  ]);
  g.ackAndStep();
  expect(g.runState(1)).toBe("failed");
  expect(g.runState(2)).toBe("failed");
  expect(g.violations).toEqual([]);
});

test("a completion refused with rate_limited is still sent after the backoff when another project opens meanwhile", async () => {
  const h = await started();
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe("1 running>completed");
  const first = h.last.id;
  h.refuse("rate_limited");
  // The user opens another project during the backoff.
  h.openProject(PROJECT_2);
  h.advance(RUN_SUPERVISOR_RETRY_DELAY_MS - 1);
  expect(h.sent).toHaveLength(2);
  h.advance(1);
  // The end of the execution needs no open project: it goes from its known
  // state, as before the refusal.
  expect(h.walk()).toEqual([
    "1 queued>running",
    "1 running>completed",
    "1 running>completed",
  ]);
  expect(h.last.id).not.toBe(first);
  h.ackAndStep();
  expect(h.runState(1)).toBe("completed");
  h.advance(60_000);
  expect(h.sent).toHaveLength(3);
  expect(h.violations).toEqual([]);
});

test("a run that waits for a reload while the connection stays open asks for one, after a backoff that doubles up to its bound", async () => {
  // No acknowledgement, twice: the start owes a report.
  const h = new Harness({ runs: [run(1, "queued")] });
  await h.answerProviders();
  h.advance(2 * HOST_RUN_ACK_TIMEOUT_MS);
  expect(h.sent).toHaveLength(2);
  const stoppedAt = h.time;
  h.advance(RUN_SUPERVISOR_RELOAD_DELAY_MS - 1);
  expect(h.reloadRequests).toEqual([]);
  h.advance(1);
  expect(h.reloadRequests).toEqual([
    stoppedAt + RUN_SUPERVISOR_RELOAD_DELAY_MS,
  ]);
  // One request, however long nothing else happens.
  h.advance(10 * RUN_SUPERVISOR_RELOAD_MAX_MS);
  expect(h.reloadRequests).toHaveLength(1);
  // The reload shows the start was not applied: the run goes again.
  h.reload();
  await h.answerProviders();
  expect(h.walk()).toEqual([
    "1 queued>running",
    "1 queued>running",
    "1 queued>running",
  ]);

  // A dropped run: the waits double with each request, up to the bound.
  const g = new Harness({ runs: [run(1, "queued")] });
  await g.answerProviders();
  const waits: number[] = [];
  for (let round = 0; round < 6; round += 1) {
    const at = g.time;
    g.refuse("conflict");
    g.advance(RUN_SUPERVISOR_RELOAD_MAX_MS);
    waits.push((g.reloadRequests.at(-1) ?? 0) - at);
    expect(g.reloadRequests).toHaveLength(round + 1);
    g.reload();
    await g.answerProviders();
  }
  expect(waits).toEqual([
    RUN_SUPERVISOR_RELOAD_DELAY_MS,
    2 * RUN_SUPERVISOR_RELOAD_DELAY_MS,
    4 * RUN_SUPERVISOR_RELOAD_DELAY_MS,
    8 * RUN_SUPERVISOR_RELOAD_DELAY_MS,
    RUN_SUPERVISOR_RELOAD_MAX_MS,
    RUN_SUPERVISOR_RELOAD_MAX_MS,
  ]);
  // An acknowledgement starts the backoff again.
  g.ackAndStep();
  g.claude.last.resolve({ outcome: "failed", reason: "provider_quota" });
  await settle();
  g.advance(STEP);
  const at = g.time;
  g.refuse("conflict");
  g.advance(RUN_SUPERVISOR_RELOAD_MAX_MS);
  expect(g.reloadRequests.at(-1)).toBe(at + RUN_SUPERVISOR_RELOAD_DELAY_MS);

  // A reload that comes first cancels the request.
  const f = new Harness({ runs: [run(1, "queued")] });
  await f.answerProviders();
  f.refuse("not_found");
  f.advance(RUN_SUPERVISOR_RELOAD_DELAY_MS - 1);
  f.reload();
  f.advance(RUN_SUPERVISOR_RELOAD_MAX_MS);
  expect(f.reloadRequests).toEqual([]);
  expect(h.violations).toEqual([]);
  expect(g.violations).toEqual([]);
  expect(f.violations).toEqual([]);
});

test("a refused completion is dropped; the reload reports the run as interrupted", async () => {
  const h = await started();
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.advance(STEP);
  h.refuse("conflict");
  h.advance(60_000);
  expect(h.sent).toHaveLength(2);
  h.reload();
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe(
    `1 running>failed ${HOST_RUN_REASONS.hostInterrupted}`,
  );
  expect(h.violations).toEqual([]);
});

test("a transition without an acknowledgement is sent once more, and held after that", async () => {
  const h = new Harness({ runs: [run(1, "queued")] });
  await h.answerProviders();
  h.advance(HOST_RUN_ACK_TIMEOUT_MS);
  expect(h.sent).toHaveLength(2);
  expect(h.sent[1]?.id).toBe(h.sent[0]?.id);
  h.advance(HOST_RUN_ACK_TIMEOUT_MS);
  expect(h.sent).toHaveLength(2);
  expect(h.claude.calls).toEqual([]);
  // The server did apply it: after the reload, the run is reported.
  h.setRun(runId(1), "running");
  h.reload();
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe(
    `1 running>failed ${HOST_RUN_REASONS.hostInterrupted}`,
  );
});

// The connection.

test("a lost connection aborts the run, and the report waits for the reconnect and the reload", async () => {
  const h = await started();
  h.setConnection(LOST);
  expect(h.claude.last.execution.signal.aborted).toBe(true);
  h.advance(60_000);
  expect(h.sent).toHaveLength(1);
  // Connected again, but not reloaded yet.
  h.setConnection(CONNECTED);
  h.changed();
  h.advance(60_000);
  expect(h.sent).toHaveLength(1);
  h.reload();
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe(
    `1 running>failed ${HOST_RUN_REASONS.hostInterrupted}`,
  );
  expect(h.violations).toEqual([]);
});

test("an outcome during a lost connection is owed and sent after the reload", async () => {
  const h = await started();
  h.setConnection(LOST);
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  // The abort came first: the run is reported interrupted.
  h.reconnect();
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe(
    `1 running>failed ${HOST_RUN_REASONS.hostInterrupted}`,
  );

  // A completion that waits for the pace when the connection is lost.
  const g = await started();
  g.claude.last.resolve({ outcome: "completed" });
  await settle();
  g.setConnection(LOST);
  g.reconnect();
  g.advance(STEP);
  expect(g.walk()).toEqual(["1 queued>running", "1 running>completed"]);
  expect(g.violations).toEqual([]);
});

test("a completion in flight when the connection is lost is sent again with a new event, only if the server did not apply it", async () => {
  const h = await started();
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe("1 running>completed");
  h.setConnection(LOST);
  h.reconnect();
  h.advance(STEP);
  expect(h.walk()).toEqual([
    "1 queued>running",
    "1 running>completed",
    "1 running>completed",
  ]);
  expect(h.sent[2]?.id).not.toBe(h.sent[1]?.id);

  // Applied before the loss: nothing more.
  const g = await started();
  g.claude.last.resolve({ outcome: "completed" });
  await settle();
  g.advance(STEP);
  g.setRun(runId(1), "completed");
  g.setConnection(LOST);
  g.reconnect();
  g.advance(10 * STEP);
  expect(g.sent).toHaveLength(2);
  expect(g.violations).toEqual([]);
});

test("a start in flight when the connection is lost: an applied one is reported, one not applied is adopted again", async () => {
  const h = new Harness({ runs: [run(1, "queued")] });
  await h.answerProviders();
  h.setRun(runId(1), "running");
  h.setConnection(LOST);
  h.reconnect();
  h.advance(STEP);
  expect(h.walk()).toEqual([
    "1 queued>running",
    `1 running>failed ${HOST_RUN_REASONS.hostInterrupted}`,
  ]);
  expect(h.claude.calls).toEqual([]);

  const g = new Harness({ runs: [run(1, "queued")] });
  await g.answerProviders();
  g.setConnection(LOST);
  g.reconnect();
  await g.answerProviders();
  g.advance(STEP);
  expect(g.walk()).toEqual(["1 queued>running", "1 queued>running"]);
  expect(g.violations).toEqual([]);
});

// What the supervisor leaves alone.

test("no run of another device's agent, a disabled agent, or an agent whose host is unknown is adopted or reported", async () => {
  const h = new Harness({
    runs: [
      run(1, "queued", { agent: AGENT_FOREIGN }),
      run(2, "running", { agent: AGENT_FOREIGN }),
      run(3, "queued", { agent: AGENT_DISABLED }),
      run(4, "running", { agent: AGENT_DISABLED }),
      run(5, "queued", { agent: AGENT_UNKNOWN_HOST }),
      run(6, "awaiting_input", { agent: AGENT_UNKNOWN_HOST }),
    ],
  });
  h.reload();
  h.advance(60_000);
  expect(h.providerReads).toEqual([]);
  expect(h.sent).toEqual([]);
});

test("nothing happens outside the open project, and an owed transition waits for its own project", async () => {
  const none = new Harness({
    runs: [run(1, "queued"), run(2, "running", { agent: AGENT_B })],
    projectId: null,
  });
  none.advance(60_000);
  expect(none.providerReads).toEqual([]);
  expect(none.sent).toEqual([]);
  // Opening the project picks its runs up.
  none.openProject(PROJECT_1);
  none.advance(STEP);
  expect(none.walk()).toEqual([
    `2 running>failed ${HOST_RUN_REASONS.hostInterrupted}`,
  ]);

  const h = await started();
  h.runs.push(
    run(9, "queued", { agent: AGENT_OTHER_PROJECT, project: PROJECT_2 }),
  );
  h.setConnection(LOST);
  h.setConnection(CONNECTED);
  h.openProject(PROJECT_2);
  // Project 2's own run is adopted; project 1's owed report waits.
  await h.answerProviders();
  h.advance(STEP);
  expect(h.walk()).toEqual(["1 queued>running", "9 queued>running"]);
  h.ackAndStep();
  h.openProject(PROJECT_1);
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe(
    `1 running>failed ${HOST_RUN_REASONS.hostInterrupted}`,
  );
  expect(h.violations).toEqual([]);
});

test("the development switch's agent is left alone, while the other agents run", async () => {
  const h = new Harness({
    runs: [
      run(1, "queued"),
      run(2, "running"),
      run(3, "queued", { agent: AGENT_B }),
    ],
    reserved: [AGENT_A],
  });
  await h.answerProviders();
  h.ack();
  h.reload();
  h.advance(60_000);
  expect(h.walk()).toEqual(["3 queued>running"]);
});

test("a sent transition always starts from the run's state on the server", async () => {
  // An interrupted run that the server cancels while the report waits for
  // the pace is not reported.
  const h = new Harness({
    runs: [run(1, "running"), run(2, "running", { agent: AGENT_B })],
    executors: {},
  });
  expect(h.walk()).toEqual([
    `1 running>failed ${HOST_RUN_REASONS.hostInterrupted}`,
  ]);
  h.ack();
  h.setRun(runId(2), "cancelled");
  h.changed();
  h.advance(10 * STEP);
  expect(h.sent).toHaveLength(1);

  // The same, when the list of finished runs does not show it: it only
  // left the unfinished runs.
  const f = new Harness({
    runs: [run(1, "running"), run(2, "running", { agent: AGENT_B })],
    executors: {},
  });
  f.ack();
  f.setRun(runId(2), "cancelled");
  f.unlistedFinished.add(runId(2));
  f.changed();
  f.advance(10 * STEP);
  expect(f.sent).toHaveLength(1);
  expect(f.violations).toEqual([]);

  // A queued run that the server cancelled after the read was asked for.
  const g = new Harness({ runs: [run(1, "queued")] });
  g.setRun(runId(1), "cancelled");
  await g.answerProviders();
  g.advance(10 * STEP);
  expect(g.sent).toEqual([]);
  expect(h.violations).toEqual([]);
  expect(g.violations).toEqual([]);
});

// The seam before a start.

test("beforeStart is asked with the held run immediately before each start, and may end the run instead", async () => {
  const asked: [RunId, number][] = [];
  let h: Harness | null = null;
  h = new Harness({
    runs: [run(1, "queued"), run(2, "queued", { agent: AGENT_B })],
    beforeStart: (held) => {
      asked.push([held.runId, h?.time ?? -1]);
      return held.agentId === AGENT_A
        ? { start: true }
        : { start: false, state: "cancelled", reason: "provider_use_denied" };
    },
  });
  await h.answerProviders();
  // Agent B's start waits behind agent A's for the pace: its hook is asked
  // only when it goes, not when it was decided.
  expect(asked).toEqual([[runId(1), 0]]);
  h.ackAndStep();
  // Agent A's hook is asked again once its start is acknowledged, before
  // its executor starts.
  expect(asked).toEqual([
    [runId(1), 0],
    [runId(1), 0],
    [runId(2), STEP],
  ]);
  expect(h.walk()).toEqual([
    "1 queued>running",
    "2 queued>cancelled provider_use_denied",
  ]);

  // A start limited by the server asks the hook again before it goes.
  const times: number[] = [];
  let e: Harness | null = null;
  e = new Harness({
    runs: [run(1, "queued")],
    beforeStart: () => {
      times.push(e?.time ?? -1);
      return { start: true };
    },
  });
  await e.answerProviders();
  e.refuse("rate_limited");
  e.advance(RUN_SUPERVISOR_RETRY_DELAY_MS);
  expect(times).toEqual([0, RUN_SUPERVISOR_RETRY_DELAY_MS]);
  expect(e.walk()).toEqual(["1 queued>running", "1 queued>running"]);

  // A hook that throws sends nothing; the run waits for the next reload.
  const g = new Harness({
    runs: [run(1, "queued")],
    beforeStart: () => {
      throw new Error("broken");
    },
  });
  await g.answerProviders();
  g.advance(60_000);
  expect(g.sent).toEqual([]);
  expect(g.providerReads).toEqual([]);
  // It asked for the reload that the run waits for.
  expect(g.reloadRequests).toHaveLength(1);
});

test("an answer of beforeStart that is not a decision makes the run wait, and never crashes", async () => {
  const answers: unknown[] = [
    null,
    undefined,
    "start",
    1,
    true,
    { start: "true" },
    { start: false },
    { start: false, state: "completed", reason: "done" },
    // An explicit wait, with a denial or without one.
    { start: "wait" },
    { start: "wait", denial: "store_unusable" },
    { start: "wait", denial: "not a reason" },
    new Proxy(
      {},
      {
        get: () => {
          throw new Error("trap");
        },
      },
    ),
  ];
  for (const [index, answer] of answers.entries()) {
    const label = `answer ${String(index)}`;
    const h = new Harness({
      runs: [run(1, "queued")],
      beforeStart: () => answer as RunStartDecision,
    });
    await h.answerProviders();
    h.advance(60_000);
    expect(h.sent, label).toEqual([]);
    expect(h.claude.calls, label).toEqual([]);
    expect(h.reloadRequests, label).toHaveLength(1);
  }
});

test("the reason of beforeStart is sent only when it is a code that the server does not give", async () => {
  const cases: [string, string | null][] = [
    ["provider_use_denied", "provider_use_denied"],
    // A host reason may be given before a start.
    [HOST_RUN_REASONS.grantInactive, HOST_RUN_REASONS.grantInactive],
    ["Denied for C:\\Users\\octocat", null],
    ["", null],
    ["x".repeat(65), null],
    ["agent_disabled", null],
    ["member_removed", null],
  ];
  for (const [reason, sent] of cases) {
    const h = new Harness({
      runs: [run(1, "queued")],
      beforeStart: () => ({ start: false, state: "failed", reason }),
    });
    await h.answerProviders();
    if (h.sent.length > 0) {
      h.ack();
    }
    h.advance(60_000);
    expect(h.walk(), reason).toEqual(
      sent === null ? [] : [`1 queued>failed ${sent}`],
    );
    expect(h.violations, reason).toEqual([]);
  }
});

// The check of provider.use before a start, on the fake enforcement point
// (D13 and the decision of the Project Manager of 2026-11-25).

/** The `check` calls of the fake enforcement point. */
function checks(h: Harness): number {
  return h.enforcementCalls.filter((call) => call.purpose === "check").length;
}

test("before a start, every denial but no_grant leaves the run queued, and a change of the grants checks it again", async () => {
  const reasons = ENFORCEMENT_DENIAL_REASONS.filter(
    (reason) => reason !== "no_grant",
  );
  // The checks that cannot be made and the sign-in denials are among them.
  for (const reason of [
    "store_unusable",
    "clock_invalid",
    "check_failed",
    "signed_out",
    "sign_in_invalid",
    "device_unknown",
    "not_this_device",
  ] as const) {
    expect(reasons).toContain(reason);
  }
  for (const reason of reasons) {
    const h = new Harness({ runs: [run(1, "queued")], providerUseCheck: true });
    h.enforcementAnswer = reason;
    await h.answerProviders();
    // Nothing is sent and nothing starts: the run stays queued.
    expect(h.sent, reason).toEqual([]);
    expect(h.claude.calls, reason).toEqual([]);
    expect(h.runState(1), reason).toBe("queued");
    expect(checks(h), reason).toBe(1);
    // No busy loop: nothing is read or checked again until a change or the
    // reload that the supervisor asks for after its backoff.
    h.advance(RUN_SUPERVISOR_RELOAD_DELAY_MS - 1);
    expect(h.providerReads, reason).toEqual([]);
    expect(checks(h), reason).toBe(1);
    expect(h.reloadRequests, reason).toEqual([]);
    h.advance(1);
    expect(h.reloadRequests, reason).toEqual([RUN_SUPERVISOR_RELOAD_DELAY_MS]);

    // A change of the grants decides the run again; still denied, it waits.
    h.grantsChanged();
    await h.answerProviders();
    expect(h.sent, reason).toEqual([]);
    expect(checks(h), reason).toBe(2);

    // Allowed at the next change: it starts.
    h.enforcementAnswer = null;
    h.grantsChanged();
    await h.answerProviders();
    expect(h.walk(), reason).toEqual(["1 queued>running"]);
    h.ack();
    expect(h.claude.calls, reason).toHaveLength(1);
    expect(h.violations, reason).toEqual([]);
  }
});

test("while an agent's run waits after the check before its start, another evaluation neither reads nor checks it again, and another agent's run still starts", async () => {
  const asked: AgentId[] = [];
  const h = new Harness({
    runs: [run(1, "queued"), run(2, "queued", { agent: AGENT_B })],
    beforeStart: (held) => {
      asked.push(held.agentId);
      return held.agentId === AGENT_A
        ? { start: "wait", denial: "store_unusable" }
        : { start: true };
    },
  });
  await h.answerProviders();
  // Agent A's run waits; agent B's start goes.
  expect(h.walk()).toEqual(["2 queued>running"]);
  h.ackAndStep();
  expect(h.claude.calls.map((call) => call.execution.run.runId)).toEqual([
    runId(2),
  ]);
  const askedOfA = () => asked.filter((agent) => agent === AGENT_A).length;
  expect(askedOfA()).toBe(1);
  // Unrelated evaluations: changes of the activity and of the account.
  h.changed();
  h.setAccount(h.accountStatus);
  await settle();
  h.advance(RUN_SUPERVISOR_RELOAD_DELAY_MS - STEP - 1);
  h.changed();
  await settle();
  // Agent A is busy while its run waits: no read of the provider
  // connections and no new check until a change of the grants or a reload.
  expect(h.providerReads).toEqual([]);
  expect(askedOfA()).toBe(1);
  expect(h.runState(1)).toBe("queued");
  expect(h.walk()).toEqual(["2 queued>running"]);
  expect(h.violations).toEqual([]);
});

test("before a start, no_grant fails the run at once with provider_use_denied", async () => {
  const h = new Harness({ runs: [run(1, "queued")], providerUseCheck: true });
  h.enforcementAnswer = "no_grant";
  await h.answerProviders();
  expect(h.walk()).toEqual([
    `1 queued>failed ${HOST_RUN_REASONS.providerUseDenied}`,
  ]);
  h.ackAndStep();
  h.advance(RUN_SUPERVISOR_RELOAD_MAX_MS);
  expect(h.claude.calls).toEqual([]);
  expect(h.runState(1)).toBe("failed");
});

test("a run that waits after the check before its start is checked again after each reload, with the reload backoff", async () => {
  const h = new Harness({ runs: [run(1, "queued")], providerUseCheck: true });
  h.enforcementAnswer = "store_unusable";
  await h.answerProviders();
  h.advance(RUN_SUPERVISOR_RELOAD_DELAY_MS);
  expect(h.reloadRequests).toEqual([RUN_SUPERVISOR_RELOAD_DELAY_MS]);
  // The reload decides the run again; still denied, the next request waits
  // twice as long.
  h.reload();
  await h.answerProviders();
  expect(checks(h)).toBe(2);
  expect(h.sent).toEqual([]);
  const since = h.time;
  h.advance(2 * RUN_SUPERVISOR_RELOAD_DELAY_MS);
  expect(h.reloadRequests).toEqual([
    RUN_SUPERVISOR_RELOAD_DELAY_MS,
    since + 2 * RUN_SUPERVISOR_RELOAD_DELAY_MS,
  ]);
  // Allowed after the next reload: it starts.
  h.enforcementAnswer = null;
  h.reload();
  await h.answerProviders();
  expect(h.walk()).toEqual(["1 queued>running"]);
  h.ack();
  expect(h.claude.calls).toHaveLength(1);
  expect(h.violations).toEqual([]);
});

test("an enforcement point that throws at a start leaves the run queued, and the run starts once it answers", async () => {
  let broken = true;
  const enforcement = {
    check: (_held: HeldRun, request: unknown): EnforcementDecision => {
      if (broken) {
        throw new Error("broken");
      }
      return { allowed: true, request: request as PermissionRequest };
    },
    recheck: (_held: HeldRun, request: unknown): EnforcementDecision => ({
      allowed: true,
      request: request as PermissionRequest,
    }),
    offer: (_held: HeldRun, request: unknown): EnforcementDecision => ({
      allowed: true,
      request: request as PermissionRequest,
    }),
  };
  const h = new Harness({
    runs: [run(1, "queued")],
    enforcement,
    beforeStart: createProviderUseStartCheck(enforcement),
  });
  await h.answerProviders();
  expect(h.sent).toEqual([]);
  expect(h.runState(1)).toBe("queued");
  broken = false;
  h.grantsChanged();
  await h.answerProviders();
  expect(h.walk()).toEqual(["1 queued>running"]);
  h.ack();
  expect(h.claude.calls).toHaveLength(1);
});

test("once a start is acknowledged, provider.use is checked again before the executor starts, and a denial ends the running run as a re-check would", async () => {
  for (const reason of ENFORCEMENT_DENIAL_REASONS) {
    const h = new Harness({ runs: [run(1, "queued")], providerUseCheck: true });
    await h.answerProviders();
    expect(h.walk(), reason).toEqual(["1 queued>running"]);
    expect(checks(h), reason).toBe(1);
    // Denied while the start was on its way.
    h.enforcementAnswer = reason;
    h.ack();
    expect(checks(h), reason).toBe(2);
    expect(h.claude.calls, reason).toEqual([]);
    h.advance(STEP);
    const end = denialEnd(reason);
    expect(h.walk(), reason).toEqual([
      "1 queued>running",
      `1 running>${end.state} ${end.reason}`,
    ]);
    expect(h.violations, reason).toEqual([]);
  }
  // A hook that throws at that point counts as a check that failed.
  let calls = 0;
  const g = new Harness({
    runs: [run(1, "queued")],
    beforeStart: () => {
      calls += 1;
      if (calls > 1) {
        throw new Error("broken");
      }
      return { start: true };
    },
  });
  await g.answerProviders();
  g.ack();
  g.advance(STEP);
  expect(g.claude.calls).toEqual([]);
  expect(g.walk()).toEqual([
    "1 queued>running",
    `1 running>failed ${HOST_RUN_REASONS.grantCheckUnavailable}`,
  ]);
});

// The end of a membership: the account's person was removed from the
// workspace, or left it. The server cancelled the person's runs there, and
// its next event of the workspace would close the whole connection.

/**
 * What the grant store does in `index.ts` at the end of the membership of
 * the open project's workspace: the workspace service, which hears the frame
 * first, selects another workspace, and the grant store follows in the same
 * call. It drops its records and tells its listeners at once (`drop()`, then
 * `flush()`), so the supervisor hears of the change of the grants before its
 * own listener hears the frame. `first` adds it before the supervisor's own
 * listener, as in `index.ts`, and otherwise after it. `drop` makes the
 * checks deny; `store_unusable` by default.
 */
function grantStoreFollows(
  h: Harness,
  first: boolean,
  drop: () => void = () => {
    h.enforcementAnswer = "store_unusable";
  },
): void {
  const listener = (message: ServerMessage) => {
    if (
      message.kind === "frame" &&
      message.frame.type === "workspace.unsubscribed" &&
      message.frame.workspaceId === h.workspaceId
    ) {
      drop();
      h.grantsChanged();
    }
  };
  if (first) {
    h.listenFirst(listener);
  } else {
    h.messageListeners.add(listener);
  }
}

const LISTENER_ORDERS = [
  ["the grant store first, as in index.ts when no project of it is open", true],
  ["the supervisor first", false],
] as const;

/** The log line of a run that a denied re-check stops. */
const GRANT_CHECK_STOP_LOG = `A run was stopped on this device (${HOST_RUN_REASONS.grantCheckUnavailable}).`;

test("the end of the membership aborts a run with a held action and sends nothing for the workspace, whichever listener hears the frame first", async () => {
  for (const [order, first] of LISTENER_ORDERS) {
    const h = await started();
    const { execution } = h.claude.last;
    expect(
      execution.check(
        { capability: "provider.use", agentId: AGENT_A },
        undefined,
      ).allowed,
      order,
    ).toBe(true);
    // The pace would let a report go at once.
    h.advance(STEP);
    grantStoreFollows(h, first);
    const calls = h.sendAsCalls;
    // The server cancelled the run, and tells only the workspace's remaining
    // subscribers: the activity still shows it running.
    h.endMembership(WS_A);
    expect(execution.signal.aborted, order).toBe(true);
    // The outcome after the abort, the pace, the retries, and the reload
    // requests send nothing either.
    h.claude.last.resolve({ outcome: "completed" });
    await settle();
    h.advance(10 * 60_000);
    expect(h.sendAsCalls, order).toBe(calls);
    expect(h.walk(), order).toEqual(["1 queued>running"]);
    expect(h.reloadRequests, order).toEqual([]);
    // The held action was not checked again: no stop is logged.
    expect(h.logs, order).not.toContain(GRANT_CHECK_STOP_LOG);
    expect(h.violations, order).toEqual([]);
  }
});

test("the end of the membership aborts a run without a held action at once, and its executor's failure after a denied check sends nothing", async () => {
  for (const [order, first] of LISTENER_ORDERS) {
    const h = await started();
    const { execution } = h.claude.last;
    h.advance(STEP);
    grantStoreFollows(h, first);
    const calls = h.sendAsCalls;
    // The server cancelled the run, and tells only the workspace's remaining
    // subscribers: the activity still shows it running.
    h.endMembership(WS_A);
    // Nothing was held to check again, and the run stops anyway.
    expect(execution.signal.aborted, order).toBe(true);
    expect(
      execution.check(
        { capability: "provider.use", agentId: AGENT_A },
        undefined,
      ).allowed,
      order,
    ).toBe(false);
    h.claude.last.resolve({ outcome: "failed", reason: "tool_denied" });
    await settle();
    h.advance(10 * 60_000);
    expect(h.sendAsCalls, order).toBe(calls);
    expect(h.walk(), order).toEqual(["1 queued>running"]);
    expect(h.violations, order).toEqual([]);
  }
});

test("a start that the server acknowledges after the end of the membership starts nothing and reports nothing, whichever listener hears the frame first", async () => {
  for (const [order, first] of LISTENER_ORDERS) {
    // With the check of provider.use, the store that the end made unusable
    // would deny the start; without it, the start would go on.
    for (const providerUseCheck of [false, true]) {
      const label = `${order}, ${providerUseCheck ? "with" : "without"} the check of provider.use`;
      const h = new Harness({ runs: [run(1, "queued")], providerUseCheck });
      const listenersBefore = h.messageListeners.size;
      await h.answerProviders();
      expect(h.walk(), label).toEqual(["1 queued>running"]);
      const start = h.last;
      grantStoreFollows(h, first);
      const calls = h.sendAsCalls;
      h.endMembership(WS_A);
      // The start's model is closed with the run, so its listener on the
      // connection is gone: only this test's grant store listener is added
      // to the listeners from before the start.
      expect(h.messageListeners.size, label).toBe(listenersBefore + 1);
      // The server applied the start just before the removal, and relays it
      // to the connection that sent it also after its subscription ended.
      h.ack(start);
      await settle();
      h.advance(10 * 60_000);
      expect(h.claude.calls, label).toEqual([]);
      expect(h.sendAsCalls, label).toBe(calls);
      expect(h.walk(), label).toEqual(["1 queued>running"]);
      expect(h.violations, label).toEqual([]);
    }
  }
});

/**
 * What the agent activity does in `index.ts` at the end of the membership of
 * the open project's workspace: it follows the workspace service, which
 * hears the frame first and selects another workspace, before the grant
 * store does, so the supervisor evaluates before its own listener hears the
 * frame.
 */
function activityFollows(h: Harness): void {
  h.listenFirst((message) => {
    if (
      message.kind === "frame" &&
      message.frame.type === "workspace.unsubscribed" &&
      message.frame.workspaceId === h.workspaceId
    ) {
      h.openProject(null);
    }
  });
}

test("the end of the membership drops a report that waits for the pace, also when the agent activity's change reaches the supervisor first", async () => {
  const h = await started();
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  // The report waits for the pace.
  expect(h.walk()).toEqual(["1 queued>running"]);
  // As in `index.ts`: the agent activity, the grant store, and then the
  // supervisor's own listener.
  grantStoreFollows(h, true);
  activityFollows(h);
  // The frame is handled before the timer of the pace runs, though its time
  // has come.
  h.time += STEP;
  const calls = h.sendAsCalls;
  h.endMembership(WS_A);
  expect(h.sendAsCalls).toBe(calls);
  h.advance(60_000);
  expect(h.walk()).toEqual(["1 queued>running"]);
  expect(h.logs).not.toContain(GRANT_CHECK_STOP_LOG);
  expect(h.violations).toEqual([]);
});

/**
 * Run 1 of workspace A executes; then the person opens a project of
 * workspace B, whose run 2 executes too.
 */
async function runsInTwoWorkspaces(): Promise<Harness> {
  const h = await started([
    run(1, "queued"),
    run(2, "queued", { agent: AGENT_OTHER_PROJECT, project: PROJECT_2 }),
  ]);
  h.workspaceId = WS_B;
  h.openProject(PROJECT_2);
  await h.answerProviders();
  h.advance(STEP);
  expect(h.walk()).toEqual(["1 queued>running", "2 queued>running"]);
  expect(h.last.workspaceId).toBe(WS_B);
  h.ack();
  expect(h.claude.calls).toHaveLength(2);
  h.advance(STEP);
  return h;
}

test("the end of the membership of a workspace that is not open stops only its runs, and the other workspace's runs report as before", async () => {
  const h = await runsInTwoWorkspaces();
  const [first, second] = h.claude.calls;
  const calls = h.sendAsCalls;
  // This device is subscribed to workspace B only, so neither the grant
  // store nor the subscription changes: only the account's frame comes.
  h.endMembership(WS_A, false);
  expect(first?.execution.signal.aborted).toBe(true);
  expect(second?.execution.signal.aborted).toBe(false);
  first?.resolve({ outcome: "completed" });
  await settle();
  h.advance(60_000);
  expect(h.sendAsCalls).toBe(calls);

  second?.resolve({ outcome: "completed" });
  await settle();
  expect(h.walk()).toEqual([
    "1 queued>running",
    "2 queued>running",
    "2 running>completed",
  ]);
  expect(h.last.workspaceId).toBe(WS_B);
  expect(h.violations).toEqual([]);
});

test("a transition of the workspace on its way at the end of the membership is abandoned without a resend, and the next one goes at once", async () => {
  const h = await runsInTwoWorkspaces();
  const [first, second] = h.claude.calls;
  first?.resolve({ outcome: "completed" });
  await settle();
  expect(h.walk().at(-1)).toBe("1 running>completed");
  // Run 2's end waits behind run 1's, whose acknowledgement does not come.
  second?.resolve({ outcome: "completed" });
  await settle();
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe("1 running>completed");

  h.endMembership(WS_A, false);
  expect(h.walk().at(-1)).toBe("2 running>completed");
  h.ack();
  h.advance(10 * HOST_RUN_ACK_TIMEOUT_MS);
  expect(h.walk()).toEqual([
    "1 queued>running",
    "2 queued>running",
    "1 running>completed",
    "2 running>completed",
  ]);
  expect(h.violations).toEqual([]);
});

test("after the end of the membership nothing of the workspace is adopted until it is subscribed again", async () => {
  const h = await started();
  h.endMembership(WS_A);
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  // The activity still shows the workspace: a new run there waits.
  h.runs.push(run(2, "queued", { agent: AGENT_B }));
  h.reload();
  h.advance(60_000);
  expect(h.providerReads).toEqual([]);
  expect(h.supervisor.stop(runId(2))).toEqual({
    outcome: "refused",
    reason: "unavailable",
  });

  // The person was added again: the next subscription and its reload.
  h.receive(
    serverFrame({
      type: "workspace.subscribed",
      workspaceId: WS_A,
      onlineMemberIds: [],
    }),
  );
  // Its reload brings the server's cancellation of run 1.
  h.setRun(runId(1), "cancelled");
  h.reload();
  await h.answerProviders();
  expect(h.walk()).toEqual(["1 queued>running", "2 queued>running"]);
  h.ack();
  expect(h.claude.calls).toHaveLength(2);
  expect(h.violations).toEqual([]);
});

// The production wiring: the real enforcement point, the memory recorder,
// and the check of `provider.use` before a start (D13 of 2026-11-25).

const GRANT_ID = "0192f0a0-7b3c-7d4e-8f50-0000000000a9";

/** An active grant of `provider.use` on the Claude connection to `agentId`. */
function providerUseGrant(agentId: AgentId): GrantRecord {
  return GrantRecordSchema.parse({
    grant: {
      id: GRANT_ID,
      projectId: PROJECT_1,
      granteeAgentId: agentId,
      capability: "provider.use",
      providerConnectionId: CLAUDE_CONNECTION,
      grantedByUserId: USER_ID,
      createdAt: new Date(AT).toISOString(),
      expiresAt: null,
      revokedAt: null,
      revokedByUserId: null,
    },
    facts: {
      agent: { id: agentId, hostDeviceId: DEVICE_ID, disabledAt: null },
      hostDevice: { id: DEVICE_ID, revokedAt: null },
      project: { id: PROJECT_1, workspaceId: WS_A },
      grantorMembership: {
        workspaceId: WS_A,
        userId: USER_ID,
        removedAt: null,
      },
      providerConnection: {
        id: CLAUDE_CONNECTION,
        hostDeviceId: DEVICE_ID,
        removedAt: null,
      },
    },
  });
}

/**
 * A harness wired as `index.ts` wires the supervisor: the real enforcement
 * point with a grant store whose records the test sets, which the
 * supervisor reads as well, the device session's state of the harness's
 * account, the device from the account status, the harness's wall clock,
 * the memory recorder in place of the file recorder, so that the test reads
 * the records back, and the check of `provider.use` as `beforeStart`.
 */
function wiredHarness(options: {
  readonly runs: readonly AgentRunListItem[];
  readonly records: readonly GrantRecord[];
  readonly signInEnd?: number;
  readonly questions?: RunQuestions;
}) {
  const store = { usable: true, records: options.records };
  const grantStore: GrantStore = { read: () => ({ ...store }) };
  const recorder = createMemoryEnforcementRecorder();
  let h: Harness | null = null;
  const enforcement = createPermissionEnforcement({
    now: () => new Date(WALL_START + (h?.time ?? 0)),
    grantStore,
    sessionState: (): DeviceSessionState => {
      const account = h?.accountStatus.account;
      if (account?.kind !== "signed_in") {
        return { kind: "no_device" };
      }
      return {
        kind: "signed_in",
        account: {
          deviceId: account.deviceId as DeviceId,
          userId: USER_ID,
          login: account.login,
          displayName: account.displayName,
          signInExpiresAt: account.signInExpiresAt,
        },
      };
    },
    thisDevice: () =>
      h?.accountStatus.account.kind === "signed_in"
        ? (h.accountStatus.account.deviceId as DeviceId)
        : null,
    recorder,
  });
  h = new Harness({
    runs: options.runs,
    accountStatus: accountStatus(DEVICE_ID, options.signInEnd),
    enforcement,
    beforeStart: createProviderUseStartCheck(enforcement),
    grantStore,
    ...(options.questions === undefined
      ? {}
      : { questions: options.questions }),
  });
  return { h, store, recorder };
}

test("wired: a run whose agent lacks provider.use fails at once with provider_use_denied, and one with the grant starts", async () => {
  const { h, recorder } = wiredHarness({
    runs: [run(1, "queued"), run(2, "queued", { agent: AGENT_B })],
    records: [providerUseGrant(AGENT_A)],
  });
  await h.answerProviders();
  expect(h.walk()).toEqual(["1 queued>running"]);
  h.ackAndStep();
  expect(h.walk()).toEqual([
    "1 queued>running",
    `2 queued>failed ${HOST_RUN_REASONS.providerUseDenied}`,
  ]);
  h.ackAndStep();
  // Only the run with the grant started; the other did not stay queued.
  expect(h.claude.calls).toHaveLength(1);
  expect(h.claude.last.execution.run.runId).toBe(runId(1));
  expect(h.runState(2)).toBe("failed");
  // The denial was recorded; the allowed provider.use was not.
  expect(recorder.records()).toEqual([
    {
      kind: "denied",
      reason: "no_grant",
      capability: "provider.use",
      runId: runId(2),
      agentId: AGENT_B,
      repositoryId: REPOSITORY,
      providerConnectionId: CLAUDE_CONNECTION,
      at: new Date(WALL_START + STEP).toISOString(),
    },
  ]);
  expect(h.violations).toEqual([]);
});

test("wired: a grant store that cannot be read leaves the run queued, and it starts once the store is usable with the grant", async () => {
  const { h, store, recorder } = wiredHarness({
    runs: [run(1, "queued")],
    records: [providerUseGrant(AGENT_A)],
  });
  store.usable = false;
  await h.answerProviders();
  expect(h.sent).toEqual([]);
  expect(h.claude.calls).toEqual([]);
  expect(h.runState(1)).toBe("queued");
  expect(
    recorder
      .records()
      .map((entry) => (entry.kind === "denied" ? entry.reason : entry.kind)),
  ).toEqual(["store_unusable"]);
  // The store becomes usable: the grant store tells of the change.
  store.usable = true;
  h.grantsChanged();
  await h.answerProviders();
  expect(h.walk()).toEqual(["1 queued>running"]);
  h.ack();
  expect(h.claude.calls).toHaveLength(1);
  expect(h.violations).toEqual([]);
});

test("wired: a grant revoked while the start is on its way stops the run before its executor starts", async () => {
  const { h, store, recorder } = wiredHarness({
    runs: [run(1, "queued")],
    records: [providerUseGrant(AGENT_A)],
  });
  await h.answerProviders();
  expect(h.walk()).toEqual(["1 queued>running"]);
  // Revoked before the acknowledgement: nothing executes yet to re-check.
  store.records = [];
  h.grantsChanged();
  h.ack();
  expect(h.claude.calls).toEqual([]);
  h.advance(STEP);
  expect(h.walk()).toEqual([
    "1 queued>running",
    `1 running>cancelled ${HOST_RUN_REASONS.grantInactive}`,
  ]);
  expect(
    recorder
      .records()
      .map((entry) => (entry.kind === "denied" ? entry.reason : entry.kind)),
  ).toEqual(["no_grant"]);
  expect(h.violations).toEqual([]);
});

test("wired: a shell start's record holds the call's ID that the executor's check passed, and a start without one is denied with record_failed", async () => {
  const shellGrant = GrantRecordSchema.parse({
    grant: {
      id: "0192f0a0-7b3c-7d4e-8f50-0000000000aa",
      projectId: PROJECT_1,
      granteeAgentId: AGENT_A,
      capability: "terminal.execute",
      repositoryId: REPOSITORY,
      grantedByUserId: USER_ID,
      createdAt: new Date(AT).toISOString(),
      expiresAt: null,
      revokedAt: null,
      revokedByUserId: null,
    },
    facts: {
      agent: { id: AGENT_A, hostDeviceId: DEVICE_ID, disabledAt: null },
      hostDevice: { id: DEVICE_ID, revokedAt: null },
      project: { id: PROJECT_1, workspaceId: WS_A },
      grantorMembership: {
        workspaceId: WS_A,
        userId: USER_ID,
        removedAt: null,
      },
      providerConnection: null,
    },
  });
  const { h, recorder } = wiredHarness({
    runs: [run(1, "queued")],
    records: [providerUseGrant(AGENT_A), shellGrant],
  });
  await h.answerProviders();
  h.ack();
  const { execution } = h.claude.last;
  const shell = {
    capability: "terminal.execute",
    agentId: AGENT_A,
    repositoryId: REPOSITORY,
  };
  const callId = "3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
  expect(execution.check(shell, callId)).toMatchObject({ allowed: true });
  expect(execution.check(shell, undefined)).toEqual({
    allowed: false,
    reason: "record_failed",
  });
  const records = recorder.records();
  expect(records.map((entry) => entry.kind)).toEqual([
    "shell_start_allowed",
    "denied",
  ]);
  expect(records[0]).toMatchObject({
    kind: "shell_start_allowed",
    callId,
    runId: execution.run.runId,
    agentId: AGENT_A,
    repositoryId: REPOSITORY,
  });
  expect(records[1]).toMatchObject({
    kind: "denied",
    reason: "record_failed",
    capability: "terminal.execute",
  });
  expect(records[1]).not.toHaveProperty("callId");
  expect(h.violations).toEqual([]);
});

test("wired: a change of the grants re-checks a held action, and a revoked grant cancels the run", async () => {
  const { h, store, recorder } = wiredHarness({
    runs: [run(1, "queued")],
    records: [providerUseGrant(AGENT_A)],
  });
  await h.answerProviders();
  h.ack();
  const { execution } = h.claude.last;
  const use = {
    capability: "provider.use",
    agentId: AGENT_A,
    providerConnectionId: CLAUDE_CONNECTION,
  };
  expect(execution.check(use, undefined).allowed).toBe(true);
  // A change that keeps the grant changes nothing.
  h.grantsChanged();
  expect(execution.signal.aborted).toBe(false);

  store.records = [];
  h.grantsChanged();
  expect(execution.signal.aborted).toBe(true);
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe(
    `1 running>cancelled ${HOST_RUN_REASONS.grantInactive}`,
  );
  expect(recorder.records().map((entry) => entry.kind)).toEqual(["denied"]);
  expect(h.violations).toEqual([]);
});

test("wired: the end of the sign-in still stops the run, reported cancelled with signed_out", async () => {
  const { h } = wiredHarness({
    runs: [run(1, "queued")],
    records: [providerUseGrant(AGENT_A)],
    signInEnd: WALL_START + 60_000,
  });
  await h.answerProviders();
  h.ack();
  const { execution } = h.claude.last;
  h.advance(60_000 - h.time - 1);
  expect(execution.signal.aborted).toBe(false);
  h.advance(1);
  expect(execution.signal.aborted).toBe(true);
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe(
    `1 running>cancelled ${HOST_RUN_REASONS.signedOut}`,
  );
  h.ackAndStep();
  // Nothing starts after the end: a queued run waits for a new sign-in.
  h.runs.push(run(2, "queued", { createdAfter: 60 }));
  h.reload();
  h.advance(60_000);
  expect(h.providerReads).toEqual([]);
  expect(h.violations).toEqual([]);
});

test("wired: the end of the membership that the grant store hears first aborts a run with a held action without a check of it, a report, or a recorded denial", async () => {
  const { h, store, recorder } = wiredHarness({
    runs: [run(1, "queued")],
    records: [providerUseGrant(AGENT_A)],
  });
  await h.answerProviders();
  h.ack();
  const { execution } = h.claude.last;
  expect(
    execution.check(
      {
        capability: "provider.use",
        agentId: AGENT_A,
        providerConnectionId: CLAUDE_CONNECTION,
      },
      undefined,
    ).allowed,
  ).toBe(true);
  h.advance(STEP);
  grantStoreFollows(h, true, () => {
    store.usable = false;
  });
  h.endMembership(WS_A);
  expect(execution.signal.aborted).toBe(true);
  h.advance(60_000);
  expect(h.walk()).toEqual(["1 queued>running"]);
  expect(recorder.records()).toEqual([]);
  expect(h.logs).not.toContain(GRANT_CHECK_STOP_LOG);
  expect(h.violations).toEqual([]);
});

// Close.

// Stops on this device (#35, third part).

const STOPPED = `running>cancelled ${HOST_RUN_REASONS.stoppedOnHost}`;
const STOPPED_QUEUED = `queued>cancelled ${HOST_RUN_REASONS.stoppedOnHost}`;

test("the stop's code is a host reason that the server takes from a device, and none of the server's", () => {
  expect(HOST_RUN_REASONS.stoppedOnHost).toBe("stopped_on_host");
  expect(RUN_CANCEL_REASONS as readonly string[]).not.toContain(
    HOST_RUN_REASONS.stoppedOnHost,
  );
  for (const previousState of ["queued", "running"] as const) {
    const payload = {
      runId: runId(1),
      agentId: AGENT_A,
      previousState,
      state: "cancelled" as const,
      reason: HOST_RUN_REASONS.stoppedOnHost,
    };
    expect(canTransition(previousState, "cancelled")).toBe(true);
    expect(AgentRunStateChangedPayloadSchema.safeParse(payload).success).toBe(
      true,
    );
    expect(
      runReasonAllowed({ actor: { kind: "agent", agentId: AGENT_A }, payload }),
    ).toBe(true);
  }
});

test("a stop of a running run aborts its executor's signal at once and reports it cancelled with stopped_on_host; the outcome after it is ignored", async () => {
  const h = await started([run(1, "queued"), run(2, "queued")]);
  const { signal } = h.claude.last.execution;
  expect(signal.aborted).toBe(false);
  expect(h.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  // At once, before anything is sent: the provider request and the shell
  // commands of the run end through this signal.
  expect(signal.aborted).toBe(true);
  h.advance(STEP);
  expect(h.walk()).toEqual(["1 queued>running", `1 ${STOPPED}`]);
  h.ack();
  expect(h.runState(1)).toBe("cancelled");
  // The agent's next run waits for the aborted executor to settle.
  h.advance(10 * STEP);
  expect(h.providerReads).toHaveLength(0);
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.advance(STEP);
  await h.answerProviders();
  h.advance(STEP);
  expect(h.walk()).toEqual([
    "1 queued>running",
    `1 ${STOPPED}`,
    "2 queued>running",
  ]);
  expect(h.violations).toEqual([]);
  expect(h.logs).toContain(
    `A run was stopped on this device (${HOST_RUN_REASONS.stoppedOnHost}).`,
  );
});

test("a stop of a queued run reports queued -> cancelled, and the run does not start while the stop is held", async () => {
  // Behind the agent's running run.
  const h = await started([run(1, "queued"), run(2, "queued")]);
  expect(h.supervisor.stop(runId(2))).toEqual({ outcome: "ok" });
  h.advance(STEP);
  expect(h.walk()).toEqual(["1 queued>running", `2 ${STOPPED_QUEUED}`]);
  h.ack();
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.advance(10 * STEP);
  expect(h.walk()).toEqual([
    "1 queued>running",
    `2 ${STOPPED_QUEUED}`,
    "1 running>completed",
  ]);
  h.ack();
  h.advance(10 * STEP);
  expect(h.providerReads).toHaveLength(0);
  expect(h.claude.calls).toHaveLength(1);
  expect(h.violations).toEqual([]);

  // Before its start was decided: its agent is busy while the stop is
  // held, so the read of the provider connections starts nothing.
  const g = new Harness({ runs: [run(1, "queued")] });
  expect(g.providerReads).toHaveLength(1);
  expect(g.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  expect(g.walk()).toEqual([`1 ${STOPPED_QUEUED}`]);
  await g.answerProviders();
  g.ack();
  g.advance(10 * STEP);
  expect(g.walk()).toEqual([`1 ${STOPPED_QUEUED}`]);
  expect(g.claude.calls).toEqual([]);
  expect(g.violations).toEqual([]);

  // A queued run that waits after the check before its start.
  const f = new Harness({
    runs: [run(1, "queued")],
    beforeStart: () => ({ start: "wait" }),
  });
  await f.answerProviders();
  expect(f.sent).toEqual([]);
  expect(f.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  expect(f.walk()).toEqual([`1 ${STOPPED_QUEUED}`]);
  f.ack();
  f.grantsChanged();
  f.reload();
  f.advance(10 * STEP);
  expect(f.walk()).toEqual([`1 ${STOPPED_QUEUED}`]);
  expect(f.violations).toEqual([]);
});

test("two stops of the same run are one stop: the second answers ok and changes nothing", async () => {
  const h = await started();
  expect(h.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  expect(h.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  h.advance(STEP);
  expect(h.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  h.advance(10 * STEP);
  expect(h.walk()).toEqual(["1 queued>running", `1 ${STOPPED}`]);
  h.ack();
  // Once the server has it, the run is no longer in progress.
  expect(h.supervisor.stop(runId(1))).toEqual({
    outcome: "refused",
    reason: "not_found",
  });
  h.advance(10 * STEP);
  expect(h.sent).toHaveLength(2);

  const g = await started([run(1, "queued"), run(2, "queued")]);
  for (let press = 0; press < 3; press += 1) {
    expect(g.supervisor.stop(runId(2))).toEqual({ outcome: "ok" });
  }
  g.advance(10 * STEP);
  expect(g.walk()).toEqual(["1 queued>running", `2 ${STOPPED_QUEUED}`]);
  expect(g.supervisor.stop(runId(2))).toEqual({ outcome: "ok" });
  g.advance(10 * STEP);
  expect(g.sent).toHaveLength(2);
  expect(g.violations).toEqual([]);
});

test("a stop that is not this device's to make is refused with a fixed code, and nothing changes", async () => {
  const h = new Harness({
    runs: [
      run(1, "queued", { agent: AGENT_FOREIGN }),
      run(2, "queued", { agent: AGENT_DISABLED }),
      run(3, "queued", { agent: AGENT_UNKNOWN_HOST }),
      run(4, "queued", { agent: AGENT_B }),
      run(5, "completed"),
      run(6, "queued", { agent: AGENT_OTHER_PROJECT, project: PROJECT_2 }),
    ],
    reserved: [AGENT_B],
  });
  const refused = (n: number) => h.supervisor.stop(runId(n));
  for (const n of [1, 2, 3, 4]) {
    expect(refused(n), String(n)).toEqual({
      outcome: "refused",
      reason: "not_hosted_here",
    });
  }
  for (const n of [5, 6, 99]) {
    expect(refused(n), String(n)).toEqual({
      outcome: "refused",
      reason: "not_found",
    });
  }
  // Anything that is not a run ID is unknown.
  expect(h.supervisor.stop("")).toEqual({
    outcome: "refused",
    reason: "not_found",
  });
  h.advance(10 * STEP);
  expect(h.sent).toEqual([]);

  // A run that waits for input, and a running run that this process does
  // not run: the reload reports it as interrupted, so a stop is refused.
  const g = new Harness({
    runs: [run(1, "awaiting_input"), run(2, "running", { agent: AGENT_B })],
  });
  expect(g.walk()).toEqual([
    `1 awaiting_input>failed ${HOST_RUN_REASONS.hostInterrupted}`,
  ]);
  expect(g.supervisor.stop(runId(1))).toEqual({
    outcome: "refused",
    reason: "ending",
  });
  g.refuse("conflict");
  expect(g.supervisor.stop(runId(1))).toEqual({
    outcome: "refused",
    reason: "not_active",
  });
  g.advance(STEP);
  expect(g.walk()).toEqual([
    `1 awaiting_input>failed ${HOST_RUN_REASONS.hostInterrupted}`,
    `2 running>failed ${HOST_RUN_REASONS.hostInterrupted}`,
  ]);
  g.refuse("not_found");
  expect(g.supervisor.stop(runId(2))).toEqual({
    outcome: "refused",
    reason: "not_active",
  });
  g.advance(10 * STEP);
  expect(g.sent).toHaveLength(2);

  // Without a connection, a sign-in, or an open project, nothing is
  // stopped.
  const f = new Harness({ runs: [run(1, "queued")] });
  f.setConnection(LOST);
  expect(f.supervisor.stop(runId(1))).toEqual({
    outcome: "refused",
    reason: "unavailable",
  });
  const e = new Harness({ runs: [run(1, "queued")] });
  e.setAccount(SIGNED_OUT);
  expect(e.supervisor.stop(runId(1))).toEqual({
    outcome: "refused",
    reason: "unavailable",
  });
  const d = new Harness({ runs: [run(1, "queued")], projectId: null });
  expect(d.supervisor.stop(runId(1))).toEqual({
    outcome: "refused",
    reason: "unavailable",
  });
  for (const harness of [f, e, d]) {
    harness.advance(10 * STEP);
    expect(harness.sent).toEqual([]);
  }
  // After close, nothing is stopped.
  const c = await started();
  c.supervisor.close();
  expect(c.supervisor.stop(runId(1))).toEqual({
    outcome: "refused",
    reason: "unavailable",
  });
  expect(c.sent).toHaveLength(1);
});

test("a stop and the executor's own end: the first that the supervisor sees wins, with one terminal transition", async () => {
  // The executor's end first: the answer was posted and the run completed,
  // so the stop is refused and the completion goes.
  const h = await started();
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  expect(h.supervisor.stop(runId(1))).toEqual({
    outcome: "refused",
    reason: "ending",
  });
  h.advance(STEP);
  expect(h.supervisor.stop(runId(1))).toEqual({
    outcome: "refused",
    reason: "ending",
  });
  h.ack();
  h.advance(10 * STEP);
  expect(h.walk()).toEqual(["1 queued>running", "1 running>completed"]);
  expect(h.violations).toEqual([]);

  // A failure, the same.
  const g = await started();
  g.claude.last.resolve({ outcome: "failed", reason: "provider_billing" });
  await settle();
  expect(g.supervisor.stop(runId(1))).toEqual({
    outcome: "refused",
    reason: "ending",
  });
  g.advance(10 * STEP);
  expect(g.walk()).toEqual([
    "1 queued>running",
    "1 running>failed provider_billing",
  ]);

  // The stop first, also when the executor's promise already resolved but
  // the supervisor has not seen it yet: its outcome is ignored.
  const f = await started();
  f.claude.last.resolve({ outcome: "completed" });
  expect(f.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  await settle();
  f.advance(STEP);
  f.ack();
  f.advance(10 * STEP);
  expect(f.walk()).toEqual(["1 queued>running", `1 ${STOPPED}`]);
  expect(f.violations).toEqual([]);
});

test("a stop and a cancellation of the server: the server's transition is the one, and nothing is sent twice", async () => {
  // The server first: the run is finished, so there is nothing to stop.
  const h = await started();
  h.setRun(runId(1), "cancelled");
  h.changed();
  expect(h.supervisor.stop(runId(1))).toEqual({
    outcome: "refused",
    reason: "not_found",
  });
  h.advance(10 * STEP);
  expect(h.sent).toHaveLength(1);

  // The stop first, not sent yet: the server's cancellation drops it.
  const g = await started();
  expect(g.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  g.setRun(runId(1), "cancelled");
  g.changed();
  g.advance(10 * STEP);
  expect(g.walk()).toEqual(["1 queued>running"]);

  // The same for a queued run.
  const f = await started([run(1, "queued"), run(2, "queued")]);
  expect(f.supervisor.stop(runId(2))).toEqual({ outcome: "ok" });
  f.setRun(runId(2), "cancelled");
  f.changed();
  f.advance(10 * STEP);
  expect(f.walk()).toEqual(["1 queued>running"]);

  // The stop on its way when the server cancelled: the server refuses it,
  // and the next reload brings the server's state; nothing is sent again.
  const e = await started();
  expect(e.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  e.advance(STEP);
  expect(e.walk()).toEqual(["1 queued>running", `1 ${STOPPED}`]);
  e.setRun(runId(1), "cancelled");
  e.refuse("conflict");
  e.reload();
  e.advance(RUN_SUPERVISOR_RELOAD_MAX_MS);
  expect(e.sent).toHaveLength(2);
  expect(e.runState(1)).toBe("cancelled");
});

test("a stop while the start is on its way wins: the executor never starts, and the stop goes from the run's state", async () => {
  // Acknowledged: running -> cancelled instead of the executor.
  const h = new Harness({ runs: [run(1, "queued")] });
  await h.answerProviders();
  expect(h.walk()).toEqual(["1 queued>running"]);
  expect(h.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  expect(h.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  h.ack();
  h.advance(STEP);
  expect(h.walk()).toEqual(["1 queued>running", `1 ${STOPPED}`]);
  h.ack();
  h.advance(10 * STEP);
  expect(h.claude.calls).toEqual([]);
  expect(h.sent).toHaveLength(2);
  expect(h.violations).toEqual([]);

  // Refused with rate_limited: the stop goes instead, after the backoff.
  const g = new Harness({ runs: [run(1, "queued")] });
  await g.answerProviders();
  expect(g.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  g.refuse("rate_limited");
  g.advance(RUN_SUPERVISOR_RETRY_DELAY_MS);
  expect(g.walk()).toEqual(["1 queued>running", `1 ${STOPPED_QUEUED}`]);
  g.ack();
  g.advance(10 * STEP);
  expect(g.claude.calls).toEqual([]);
  expect(g.violations).toEqual([]);

  // Sent once more without an acknowledgement, the first send applied, and
  // the second refused with rate_limited: the stop goes from running.
  const k = new Harness({ runs: [run(1, "queued")] });
  await k.answerProviders();
  expect(k.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  k.advance(HOST_RUN_ACK_TIMEOUT_MS);
  expect(k.walk()).toEqual(["1 queued>running", "1 queued>running"]);
  k.setRun(runId(1), "running");
  k.changed();
  k.refuse("rate_limited");
  k.advance(RUN_SUPERVISOR_RETRY_DELAY_MS);
  expect(k.walk()).toEqual([
    "1 queued>running",
    "1 queued>running",
    `1 ${STOPPED}`,
  ]);
  k.ack();
  k.advance(10 * STEP);
  expect(k.claude.calls).toEqual([]);
  expect(k.sent).toHaveLength(3);

  // The connection lost meanwhile: the stop is owed, and after the reload it
  // goes from the run's state, whether the start was applied or not.
  for (const applied of [false, true]) {
    const f = new Harness({ runs: [run(1, "queued")] });
    await f.answerProviders();
    expect(f.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
    if (applied) {
      f.setRun(runId(1), "running");
    }
    f.setConnection(LOST);
    f.reconnect();
    f.advance(STEP);
    expect(f.walk(), String(applied)).toEqual([
      "1 queued>running",
      `1 ${applied ? STOPPED : STOPPED_QUEUED}`,
    ]);
    f.ack();
    f.advance(10 * STEP);
    expect(f.providerReads).toHaveLength(0);
    expect(f.claude.calls).toEqual([]);
    expect(f.violations).toEqual([]);
  }
});

test("a stop whose report the connection lost is sent after the reload, once", async () => {
  const h = await started();
  expect(h.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  h.advance(STEP);
  h.setConnection(LOST);
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.reconnect();
  h.advance(STEP);
  expect(h.walk()).toEqual([
    "1 queued>running",
    `1 ${STOPPED}`,
    `1 ${STOPPED}`,
  ]);
  expect(h.sent[2]?.id).not.toBe(h.sent[1]?.id);
  h.ack();
  h.advance(10 * STEP);
  expect(h.sent).toHaveLength(3);
  expect(h.violations).toEqual([]);

  // A queued run's stop, the same.
  const g = await started([run(1, "queued"), run(2, "queued")]);
  expect(g.supervisor.stop(runId(2))).toEqual({ outcome: "ok" });
  g.setConnection(LOST);
  g.claude.last.resolve({ outcome: "completed" });
  await settle();
  g.reconnect();
  g.advance(STEP);
  // One transition in flight at a time.
  g.ack();
  g.advance(STEP);
  g.ack();
  g.advance(10 * STEP);
  expect(g.walk()).toEqual([
    "1 queued>running",
    `1 running>failed ${HOST_RUN_REASONS.hostInterrupted}`,
    `2 ${STOPPED_QUEUED}`,
  ]);
  expect(g.violations).toEqual([]);
});

test("a queued stop that waits for the pace or a rate_limited backoff is kept when another project opens, and goes once its project is open again", async () => {
  // Waiting for the pace, behind the agent's running run.
  const h = await started([run(1, "queued"), run(2, "queued")]);
  expect(h.supervisor.stop(runId(2))).toEqual({ outcome: "ok" });
  expect(h.sent).toHaveLength(1);
  h.openProject(PROJECT_2);
  h.advance(10 * STEP);
  expect(h.sent).toHaveLength(1);
  h.openProject(PROJECT_1);
  h.advance(STEP);
  expect(h.walk()).toEqual(["1 queued>running", `2 ${STOPPED_QUEUED}`]);
  h.ack();
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.advance(STEP);
  h.ack();
  h.advance(10 * STEP);
  expect(h.walk()).toEqual([
    "1 queued>running",
    `2 ${STOPPED_QUEUED}`,
    "1 running>completed",
  ]);
  expect(h.providerReads).toHaveLength(0);
  expect(h.claude.calls).toHaveLength(1);
  expect(h.violations).toEqual([]);

  // Through the backoff of a rate_limited.
  const g = await started([run(1, "queued"), run(2, "queued")]);
  expect(g.supervisor.stop(runId(2))).toEqual({ outcome: "ok" });
  g.advance(STEP);
  expect(g.walk()).toEqual(["1 queued>running", `2 ${STOPPED_QUEUED}`]);
  g.refuse("rate_limited");
  g.openProject(PROJECT_2);
  g.advance(RUN_SUPERVISOR_RETRY_DELAY_MS);
  expect(g.sent).toHaveLength(2);
  g.openProject(PROJECT_1);
  g.advance(STEP);
  expect(g.walk()).toEqual([
    "1 queued>running",
    `2 ${STOPPED_QUEUED}`,
    `2 ${STOPPED_QUEUED}`,
  ]);
  g.ack();
  g.advance(10 * STEP);
  expect(g.sent).toHaveLength(3);
  expect(g.runState(2)).toBe("cancelled");
  expect(g.providerReads).toHaveLength(0);
  expect(g.claude.calls).toHaveLength(1);
  expect(g.violations).toEqual([]);

  // A run that the supervisor holds stops also while another project is
  // open: it is always a run that this device took on.
  const f = await started();
  f.openProject(PROJECT_2);
  expect(f.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  expect(f.claude.last.execution.signal.aborted).toBe(true);
  f.advance(STEP);
  expect(f.walk()).toEqual(["1 queued>running", `1 ${STOPPED}`]);
  f.ack();
  f.advance(10 * STEP);
  expect(f.sent).toHaveLength(2);
  expect(f.violations).toEqual([]);
});

test("a stop followed by close sends nothing more than the stop already on its way", async () => {
  // A running run's stop that waits for the pace: none.
  const h = await started();
  expect(h.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  h.supervisor.close();
  expect(h.claude.last.execution.signal.aborted).toBe(true);
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.advance(60_000);
  expect(h.walk()).toEqual(["1 queued>running"]);

  // A queued run's stop that waits for the pace: none.
  const g = await started([run(1, "queued"), run(2, "queued")]);
  expect(g.supervisor.stop(runId(2))).toEqual({ outcome: "ok" });
  g.supervisor.close();
  g.advance(60_000);
  expect(g.walk()).toEqual(["1 queued>running"]);
  expect(g.runState(2)).toBe("queued");

  // A stop on its way: it is the one, and its acknowledgement changes
  // nothing more.
  const f = await started();
  expect(f.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  f.advance(STEP);
  expect(f.walk()).toEqual(["1 queued>running", `1 ${STOPPED}`]);
  f.supervisor.close();
  f.ack();
  f.advance(60_000);
  expect(f.sent).toHaveLength(2);
  expect(f.runState(1)).toBe("cancelled");

  // A stop while the start is on its way: neither the executor nor the
  // stop.
  const e = new Harness({ runs: [run(1, "queued")] });
  await e.answerProviders();
  expect(e.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  e.supervisor.close();
  e.ack();
  e.advance(60_000);
  expect(e.walk()).toEqual(["1 queued>running"]);
  expect(e.claude.calls).toEqual([]);
  for (const harness of [h, g, f, e]) {
    expect(harness.violations).toEqual([]);
  }
});

test("a sign-out while a stop waits owes the stop until the next sign-in and reload; another device drops it", async () => {
  // A queued run's stop: it goes after the next sign-in and reload.
  const h = await started([run(1, "queued"), run(2, "queued")]);
  expect(h.supervisor.stop(runId(2))).toEqual({ outcome: "ok" });
  h.setAccount(SIGNED_OUT);
  h.setConnection(OFFLINE);
  h.advance(60_000);
  expect(h.sent).toHaveLength(1);
  h.setAccount(accountStatus());
  h.reconnect();
  h.advance(STEP);
  h.ackAndStep();
  h.ack();
  h.advance(10 * STEP);
  expect(h.walk()).toEqual([
    "1 queued>running",
    `1 running>cancelled ${HOST_RUN_REASONS.signedOut}`,
    `2 ${STOPPED_QUEUED}`,
  ]);
  expect(h.providerReads).toHaveLength(0);
  expect(h.claude.calls).toHaveLength(1);
  expect(h.violations).toEqual([]);

  // A running run's stop: it goes as the stop, not as the sign-out.
  const g = await started();
  expect(g.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  g.setAccount(SIGNED_OUT);
  g.setConnection(OFFLINE);
  g.advance(60_000);
  expect(g.sent).toHaveLength(1);
  g.setAccount(accountStatus());
  g.reconnect();
  g.advance(STEP);
  g.ack();
  g.advance(10 * STEP);
  expect(g.walk()).toEqual(["1 queued>running", `1 ${STOPPED}`]);
  expect(g.violations).toEqual([]);

  // Another device drops the waiting stop with every other transition:
  // nothing is sent for the run.
  const f = await started([run(1, "queued"), run(2, "queued")]);
  expect(f.supervisor.stop(runId(2))).toEqual({ outcome: "ok" });
  f.setAccount(accountStatus(OTHER_DEVICE_ID));
  f.reload();
  f.advance(60_000);
  expect(f.walk()).toEqual(["1 queued>running"]);
  expect(f.runState(2)).toBe("queued");
  expect(f.claude.last.execution.signal.aborted).toBe(true);
});

test("an agent disabled while its stop waits: the held stop still goes, and the server's cancellation drops it", async () => {
  // The activity shows the agent disabled while the run is still queued:
  // the supervisor holds the stop, which goes.
  const h = await started([run(1, "queued"), run(2, "queued")]);
  expect(h.supervisor.stop(runId(2))).toEqual({ outcome: "ok" });
  h.disabledAgents.add(AGENT_A);
  h.changed();
  h.advance(STEP);
  expect(h.walk()).toEqual(["1 queued>running", `2 ${STOPPED_QUEUED}`]);
  h.ack();
  h.advance(10 * STEP);
  expect(h.sent).toHaveLength(2);
  expect(h.violations).toEqual([]);

  // The server cancels the disabled agent's runs before the stop goes: its
  // transition is the one, and the stop is dropped.
  const g = await started([run(1, "queued"), run(2, "queued")]);
  expect(g.supervisor.stop(runId(2))).toEqual({ outcome: "ok" });
  g.disabledAgents.add(AGENT_A);
  g.setRun(runId(1), "cancelled");
  g.setRun(runId(2), "cancelled");
  g.changed();
  g.advance(10 * STEP);
  expect(g.walk()).toEqual(["1 queued>running"]);
  expect(g.claude.last.execution.signal.aborted).toBe(true);
  expect(g.violations).toEqual([]);
});

test("close aborts every execution, sends nothing more, and stops listening", async () => {
  const h = await started();
  h.supervisor.close();
  expect(h.claude.last.execution.signal.aborted).toBe(true);
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.reload();
  h.setConnection(LOST);
  h.reconnect();
  h.advance(60_000);
  expect(h.sent).toHaveLength(1);
  expect(h.agentListeners.size).toBe(0);
  expect(h.grantListeners.size).toBe(0);
  expect(h.accountListeners.size).toBe(0);
  expect(h.messageListeners.size).toBe(0);
});

// Questions (#42, part B).

const DECISION = "0192f0a0-7b3c-7d4e-8f50-0000000d0001" as DecisionId;
const QUESTION = Object.freeze({
  question: "Which branch should the change go to?",
  choices: Object.freeze(["main", "develop"]),
});
const ANSWER: RunAnswer = Object.freeze({
  body: "develop, please.",
  answeredAt: "2026-11-24T12:30:00.000Z",
});
const ANSWERED: RunQuestionOutcome = Object.freeze({
  outcome: "answered",
  ...ANSWER,
});
const ENDED: RunQuestionOutcome = Object.freeze({ outcome: "ended" });
const UNAVAILABLE: RunQuestionOutcome = Object.freeze({
  outcome: "refused",
  reason: "unavailable",
});
const WAITING = `running>awaiting_input ${HOST_RUN_REASONS.waitingForAnswer}`;
const RESUMED = "awaiting_input>running";
const NO_ANSWER = `awaiting_input>failed ${HOST_RUN_REASONS.noAnswer}`;
const NOT_CHECKED = `awaiting_input>failed ${HOST_RUN_REASONS.grantCheckUnavailable}`;
const WAITS_ON =
  "A run's question got an answer that could not be read; the run waits on.";
/** How long a stored question waits for its answer, from its HTTP answer. */
const ANSWER_WAIT = DECISION_LIFETIME_MS + RUN_SUPERVISOR_ANSWER_MARGIN_MS;

interface Asked {
  readonly question: RunQuestion;
  readonly resolve: (stored: unknown) => void;
  readonly reject: (error: unknown) => void;
}

interface AnswerWait {
  readonly decisionId: DecisionId;
  readonly signal: AbortSignal;
  readonly resolve: (answer: unknown) => void;
  readonly reject: (error: unknown) => void;
}

/** A decisions service whose answers the test gives. */
class FakeQuestions implements RunQuestions {
  readonly asked: Asked[] = [];
  readonly waits: AnswerWait[] = [];
  /** Throws from `ask` instead of answering, when set. */
  askThrows = false;
  /** Throws from `answerOf` instead of answering, when set. */
  answerOfThrows = false;

  readonly ask = (question: RunQuestion): Promise<RunQuestionStored> => {
    if (this.askThrows) {
      throw new Error("The service broke.");
    }
    return new Promise((resolve, reject) => {
      this.asked.push({
        question,
        resolve: (stored) => resolve(stored as RunQuestionStored),
        reject,
      });
    });
  };

  readonly answerOf = (
    decisionId: DecisionId,
    signal: AbortSignal,
  ): Promise<RunAnswer | null> => {
    if (this.answerOfThrows) {
      throw new Error("The service broke.");
    }
    return new Promise((resolve, reject) => {
      // As the service: null once the signal aborts.
      signal.addEventListener("abort", () => resolve(null), { once: true });
      this.waits.push({
        decisionId,
        signal,
        resolve: (answer) => resolve(answer as RunAnswer | null),
        reject,
      });
    });
  };

  get lastAsked(): Asked {
    const asked = this.asked.at(-1);
    if (asked === undefined) {
      throw new Error("Nothing was asked");
    }
    return asked;
  }

  get lastWait(): AnswerWait {
    const wait = this.waits.at(-1);
    if (wait === undefined) {
      throw new Error("No answer is waited for");
    }
    return wait;
  }
}

/**
 * A harness whose run 1 of agent A executes on the Claude executor, and
 * whose questions go to a fake decisions service.
 */
async function askingHarness(
  runs: readonly AgentRunListItem[] = [run(1, "queued")],
) {
  const questions = new FakeQuestions();
  const h = new Harness({ runs, questions });
  await h.answerProviders();
  expect(h.walk()).toEqual(["1 queued>running"]);
  h.ack();
  expect(h.claude.calls).toHaveLength(1);
  return { h, questions, execution: h.claude.last.execution };
}

/** Follows an `ask`: its outcome, once it answered. */
function follow(promise: Promise<RunQuestionOutcome>): {
  outcome?: RunQuestionOutcome;
} {
  const followed: { outcome?: RunQuestionOutcome } = {};
  void promise.then((outcome) => {
    followed.outcome = outcome;
  });
  return followed;
}

/** What the service answers for a stored question. */
function storedAnswer(
  expiresAt: unknown = new Date(
    WALL_START + DECISION_LIFETIME_MS,
  ).toISOString(),
): unknown {
  return { outcome: "stored", decisionId: DECISION, expiresAt };
}

/**
 * Run 1 asks `QUESTION` one second after its start, the service stores the
 * question four seconds later, and the server acknowledges
 * `running -> awaiting_input`: the run waits for its answer. `storedAt` is
 * the time of the HTTP answer that stored the question.
 */
async function waitingRun(
  options: { runs?: readonly AgentRunListItem[]; expiresAt?: unknown } = {},
) {
  const { h, questions, execution } = await askingHarness(options.runs);
  h.advance(1_000);
  const asked = follow(execution.ask(QUESTION));
  h.advance(4_000);
  await settle();
  // Nothing is sent before the HTTP answer of the question.
  expect(h.sent).toHaveLength(1);
  const storedAt = h.time;
  questions.lastAsked.resolve(
    storedAnswer(
      "expiresAt" in options
        ? options.expiresAt
        : new Date(WALL_START + storedAt + DECISION_LIFETIME_MS).toISOString(),
    ),
  );
  await settle();
  expect(h.walk()).toEqual(["1 queued>running", `1 ${WAITING}`]);
  h.ack();
  h.advance(STEP);
  expect(h.runState(1)).toBe("awaiting_input");
  expect(questions.waits.map((wait) => wait.decisionId)).toEqual([DECISION]);
  expect(questions.lastWait.signal.aborted).toBe(false);
  expect(asked.outcome).toBeUndefined();
  return { h, questions, execution, asked, storedAt };
}

type Waiting = Awaited<ReturnType<typeof waitingRun>>;

/**
 * The open timers of the wait for the answer to the question stored at
 * `storedAt`: a step of `SIGN_IN_TIMER_STEP_MS`, and then the rest.
 */
function waitTimers(h: Harness, storedAt: number): Timer[] {
  return h
    .openTimers()
    .filter(
      (timer) =>
        timer.at === storedAt + SIGN_IN_TIMER_STEP_MS ||
        timer.at === storedAt + ANSWER_WAIT,
    );
}

/**
 * The wait of `w` ended: its `ask` answered `ended`, the run's signal and
 * the signal of `answerOf` are aborted, and no timer of the wait is left.
 */
async function expectWaitEnded(w: Waiting): Promise<void> {
  await settle();
  expect(w.asked.outcome).toEqual(ENDED);
  expect(w.execution.signal.aborted).toBe(true);
  expect(w.questions.lastWait.signal.aborted).toBe(true);
  expect(waitTimers(w.h, w.storedAt)).toEqual([]);
}

test("the reasons of a question's wait are host reasons that an agent may give with their transitions, and none is the server's", () => {
  const reserved: readonly string[] = RUN_CANCEL_REASONS;
  for (const [previousState, state, reason] of [
    ["running", "awaiting_input", HOST_RUN_REASONS.waitingForAnswer],
    ["awaiting_input", "failed", HOST_RUN_REASONS.noAnswer],
  ] as const) {
    expect(reserved).not.toContain(reason);
    expect(canTransition(previousState, state)).toBe(true);
    const payload = {
      runId: runId(1),
      agentId: AGENT_A,
      previousState,
      state,
      reason,
    };
    expect(AgentRunStateChangedPayloadSchema.safeParse(payload).success).toBe(
      true,
    );
    expect(
      runReasonAllowed({ actor: { kind: "agent", agentId: AGENT_A }, payload }),
    ).toBe(true);
  }
  expect(HOST_RUN_REASONS.waitingForAnswer).toBe("waiting_for_answer");
  expect(HOST_RUN_REASONS.noAnswer).toBe("no_answer");
  expect(RUN_SUPERVISOR_ANSWER_MARGIN_MS).toBe(60_000);
});

test("an answered question: the run waits with waiting_for_answer once the question is stored, goes on with the answer, and the same execution goes on", async () => {
  const { h, questions, execution } = await askingHarness();
  h.advance(1_000);
  // The executor's own array, which it changes after the ask.
  const choices = ["main", "develop"];
  const asked = follow(execution.ask({ question: QUESTION.question, choices }));
  choices[0] = "release";
  choices.push("hotfix");
  // The question goes on as it came, with the run's IDs, in a frozen copy.
  expect(questions.asked.map((item) => item.question)).toEqual([
    {
      projectId: PROJECT_1,
      runId: runId(1),
      question: QUESTION.question,
      choices: ["main", "develop"],
    },
  ]);
  expect(questions.lastAsked.question.choices).not.toBe(choices);
  expect(Object.isFrozen(questions.lastAsked.question)).toBe(true);
  expect(Object.isFrozen(questions.lastAsked.question.choices)).toBe(true);
  // Nothing is sent before the HTTP answer of the question.
  h.advance(10 * STEP);
  await settle();
  expect(h.walk()).toEqual(["1 queued>running"]);
  questions.lastAsked.resolve(storedAnswer());
  await settle();
  expect(h.walk()).toEqual(["1 queued>running", `1 ${WAITING}`]);
  expect(h.logs).toContain(
    "A run asked its owner a question; it waits for the answer.",
  );
  expect(questions.waits.map((wait) => wait.decisionId)).toEqual([DECISION]);
  const { signal } = questions.lastWait;
  h.ack();
  expect(h.runState(1)).toBe("awaiting_input");
  h.advance(60 * 60_000);
  await settle();
  expect(asked.outcome).toBeUndefined();
  expect(signal.aborted).toBe(false);

  questions.lastWait.resolve(ANSWER);
  await settle();
  expect(h.walk()).toEqual([
    "1 queued>running",
    `1 ${WAITING}`,
    `1 ${RESUMED}`,
  ]);
  // The `ask` answers only once the server acknowledged the run's return.
  expect(asked.outcome).toBeUndefined();
  h.ack();
  await settle();
  expect(asked.outcome).toEqual(ANSWERED);
  expect(h.runState(1)).toBe("running");
  expect(signal.aborted).toBe(true);
  expect(h.logs).toContain("A run goes on with its owner's answer.");

  // The same execution goes on, and completes.
  expect(execution.signal.aborted).toBe(false);
  expect(h.claude.calls).toHaveLength(1);
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.advance(STEP);
  expect(h.walk()).toEqual([
    "1 queued>running",
    `1 ${WAITING}`,
    `1 ${RESUMED}`,
    "1 running>completed",
  ]);
  h.ack();
  h.advance(10 * STEP);
  expect(h.sent).toHaveLength(4);
  expect(h.violations).toEqual([]);
});

test("a question that the service refuses changes no state: the ask answers its reason, and the run goes on", async () => {
  for (const reason of [
    "decision_limit",
    "conflict",
    "forbidden",
    "not_found",
    "unavailable",
  ] as const) {
    const { h, questions, execution } = await askingHarness();
    const asked = follow(execution.ask(QUESTION));
    questions.lastAsked.resolve({ outcome: "refused", reason });
    await settle();
    expect(asked.outcome).toEqual({ outcome: "refused", reason });
    h.advance(10 * STEP);
    expect(h.walk()).toEqual(["1 queued>running"]);
    expect(h.runState(1)).toBe("running");
    expect(questions.waits).toEqual([]);
    expect(execution.signal.aborted).toBe(false);
    expect(h.logs).toContain(
      `A run's question is not waited for (${reason}); the run goes on.`,
    );
    // The run goes on, and may ask again.
    follow(execution.ask(QUESTION));
    expect(questions.asked).toHaveLength(2);
  }

  // A rejection, an answer that is not the contract's, or one that throws
  // when it is read, is a refusal with unavailable.
  const throwing = {
    get outcome(): string {
      throw new Error("The answer broke.");
    },
  };
  for (const give of [
    (asked: Asked) => asked.reject(new Error("The service broke.")),
    (asked: Asked) => asked.resolve(null),
    (asked: Asked) => asked.resolve("stored"),
    (asked: Asked) => asked.resolve({ outcome: "stored", expiresAt: "x" }),
    (asked: Asked) =>
      asked.resolve({ outcome: "stored", decisionId: "not an ID" }),
    (asked: Asked) => asked.resolve({ outcome: "refused", reason: "gone" }),
    (asked: Asked) => asked.resolve({ outcome: "refused", reason: "toString" }),
    (asked: Asked) => asked.resolve({ outcome: "answered" }),
    (asked: Asked) => asked.resolve(throwing),
  ]) {
    const { h, questions, execution } = await askingHarness();
    const asked = follow(execution.ask(QUESTION));
    give(questions.lastAsked);
    await settle();
    expect(asked.outcome).toEqual(UNAVAILABLE);
    h.advance(10 * STEP);
    expect(h.walk()).toEqual(["1 queued>running"]);
    expect(questions.waits).toEqual([]);
    expect(execution.signal.aborted).toBe(false);
  }

  // A service that throws instead of answering.
  const { h, questions, execution } = await askingHarness();
  questions.askThrows = true;
  const asked = follow(execution.ask(QUESTION));
  await settle();
  expect(asked.outcome).toEqual(UNAVAILABLE);
  h.advance(10 * STEP);
  expect(h.walk()).toEqual(["1 queued>running"]);
  expect(h.violations).toEqual([]);
});

test("without questions, every question is refused with unavailable at once, and the run goes on", async () => {
  const h = await started();
  const { execution } = h.claude.last;
  const asked = follow(execution.ask(QUESTION));
  await settle();
  expect(asked.outcome).toEqual(UNAVAILABLE);
  // Without a call: no answer of a service was read.
  expect(h.logs).not.toContain(
    "A run's question is not waited for (unavailable); the run goes on.",
  );
  h.advance(10 * STEP);
  expect(h.walk()).toEqual(["1 queued>running"]);
  expect(execution.signal.aborted).toBe(false);
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.advance(STEP);
  expect(h.walk()).toEqual(["1 queued>running", "1 running>completed"]);
  expect(h.violations).toEqual([]);
});

test("a second question while one waits is refused with conflict, and the first one's wait goes on", async () => {
  const w = await waitingRun();
  const { h, questions, execution } = w;
  const second = follow(execution.ask(QUESTION));
  await settle();
  expect(second.outcome).toEqual({ outcome: "refused", reason: "conflict" });
  expect(questions.asked).toHaveLength(1);
  expect(questions.lastWait.signal.aborted).toBe(false);
  expect(w.asked.outcome).toBeUndefined();
  expect(h.sent).toHaveLength(2);

  // Once the first one is answered, the run may ask again.
  questions.lastWait.resolve(ANSWER);
  await settle();
  h.ack();
  await settle();
  expect(w.asked.outcome).toEqual(ANSWERED);
  follow(execution.ask(QUESTION));
  expect(questions.asked).toHaveLength(2);

  // Also while the first one is being stored.
  const g = await askingHarness();
  const first = follow(g.execution.ask(QUESTION));
  const during = follow(g.execution.ask(QUESTION));
  await settle();
  expect(during.outcome).toEqual({ outcome: "refused", reason: "conflict" });
  expect(g.questions.asked).toHaveLength(1);
  expect(first.outcome).toBeUndefined();
  expect(h.violations).toEqual([]);
});

test("an ask once the run's signal aborted answers ended at once, and nothing is stored", async () => {
  const { h, questions, execution } = await askingHarness();
  expect(h.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  expect(execution.signal.aborted).toBe(true);
  const asked = follow(execution.ask(QUESTION));
  await settle();
  expect(asked.outcome).toEqual(ENDED);
  expect(questions.asked).toEqual([]);
  h.advance(STEP);
  expect(h.walk()).toEqual(["1 queued>running", `1 ${STOPPED}`]);
  // Also once the executor settled.
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  const late = follow(execution.ask(QUESTION));
  await settle();
  expect(late.outcome).toEqual(ENDED);
  expect(questions.asked).toEqual([]);

  // After close, and without questions too: ended comes first.
  const g = await askingHarness();
  g.h.supervisor.close();
  const closed = follow(g.execution.ask(QUESTION));
  await settle();
  expect(closed.outcome).toEqual(ENDED);
  expect(g.questions.asked).toEqual([]);
  const f = await started();
  f.setConnection(LOST);
  const lost = follow(f.claude.last.execution.ask(QUESTION));
  await settle();
  expect(lost.outcome).toEqual(ENDED);
});

test("an answer that comes before running -> awaiting_input is acknowledged waits for it, and then the run goes on", async () => {
  const { h, questions, execution } = await askingHarness();
  h.advance(1_000);
  const asked = follow(execution.ask(QUESTION));
  questions.lastAsked.resolve(storedAnswer());
  await settle();
  expect(h.walk().at(-1)).toBe(`1 ${WAITING}`);
  questions.lastWait.resolve(ANSWER);
  await settle();
  h.advance(10 * STEP);
  // Nothing more goes before the acknowledgement.
  expect(h.sent).toHaveLength(2);
  h.ack();
  h.advance(STEP);
  expect(h.walk()).toEqual([
    "1 queued>running",
    `1 ${WAITING}`,
    `1 ${RESUMED}`,
  ]);
  expect(asked.outcome).toBeUndefined();
  h.ack();
  await settle();
  expect(asked.outcome).toEqual(ANSWERED);
  expect(execution.signal.aborted).toBe(false);
  expect(h.violations).toEqual([]);

  // Also before running -> awaiting_input is sent, while the pace holds it.
  const g = await askingHarness();
  const early = follow(g.execution.ask(QUESTION));
  g.questions.lastAsked.resolve(storedAnswer());
  await settle();
  expect(g.h.sent).toHaveLength(1);
  g.questions.lastWait.resolve(ANSWER);
  await settle();
  g.h.advance(STEP);
  expect(g.h.walk()).toEqual(["1 queued>running", `1 ${WAITING}`]);
  g.h.ackAndStep();
  expect(g.h.walk().at(-1)).toBe(`1 ${RESUMED}`);
  g.h.ack();
  await settle();
  expect(early.outcome).toEqual(ANSWERED);
  expect(g.h.violations).toEqual([]);
});

test("running -> awaiting_input refused with rate_limited is sent again after the backoff, and refused with conflict, the run is dropped until the next reload and its wait ends", async () => {
  const { h, questions, execution } = await askingHarness();
  h.advance(1_000);
  const asked = follow(execution.ask(QUESTION));
  questions.lastAsked.resolve(storedAnswer());
  await settle();
  expect(h.walk().at(-1)).toBe(`1 ${WAITING}`);
  const first = h.last.id;
  h.refuse("rate_limited");
  h.advance(RUN_SUPERVISOR_RETRY_DELAY_MS - 1);
  expect(h.sent).toHaveLength(2);
  // A reload during the backoff does not report the run as interrupted.
  h.reload();
  h.advance(1);
  expect(h.walk()).toEqual([
    "1 queued>running",
    `1 ${WAITING}`,
    `1 ${WAITING}`,
  ]);
  expect(h.last.id).not.toBe(first);
  expect(execution.signal.aborted).toBe(false);
  expect(asked.outcome).toBeUndefined();

  h.refuse("conflict");
  await settle();
  // Dropped: the execution is aborted without a report, and the wait ends.
  expect(execution.signal.aborted).toBe(true);
  expect(asked.outcome).toEqual(ENDED);
  expect(questions.lastWait.signal.aborted).toBe(true);
  h.advance(60_000);
  expect(h.sent).toHaveLength(3);
  expect(h.reloadRequests.length).toBeGreaterThan(0);
  // The reload tells: a run that the server still shows running is reported
  // interrupted.
  h.reload();
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe(
    `1 running>failed ${HOST_RUN_REASONS.hostInterrupted}`,
  );
  expect(h.violations).toEqual([]);
});

test("without an answer, the run fails with no_answer once DECISION_LIFETIME_MS and the margin passed since the HTTP answer that stored its question, and not one millisecond before", async () => {
  const w = await waitingRun();
  const { h } = w;
  // A timer in steps of at most SIGN_IN_TIMER_STEP_MS.
  expect(waitTimers(h, w.storedAt)).toHaveLength(1);
  expect(
    h.openTimers().every((timer) => timer.at - h.time <= SIGN_IN_TIMER_STEP_MS),
  ).toBe(true);
  h.advance(w.storedAt + ANSWER_WAIT - 1 - h.time);
  await settle();
  expect(w.execution.signal.aborted).toBe(false);
  expect(w.questions.lastWait.signal.aborted).toBe(false);
  expect(w.asked.outcome).toBeUndefined();
  expect(h.sent).toHaveLength(2);
  h.advance(1);
  await expectWaitEnded(w);
  expect(h.walk()).toEqual([
    "1 queued>running",
    `1 ${WAITING}`,
    `1 ${NO_ANSWER}`,
  ]);
  expect(h.logs).toContain(
    `A run got no answer to its question in time (${HOST_RUN_REASONS.noAnswer}).`,
  );
  h.ack();
  expect(h.runState(1)).toBe("failed");
  // The executor settles after its abort: nothing more is sent, and the
  // only timer left is the one of the end of the sign-in.
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.advance(10 * STEP);
  expect(h.sent).toHaveLength(3);
  expect(h.openTimers()).toHaveLength(1);
  expect(h.violations).toEqual([]);
});

test("the question's expiresAt decides nothing: one in the past, one far ahead, or none that is a time, and the run fails with no_answer at the same moment", async () => {
  for (const expiresAt of [
    // What a device clock a day ahead of the server's sees.
    new Date(WALL_START - DECISION_LIFETIME_MS).toISOString(),
    new Date(WALL_START + 365 * DECISION_LIFETIME_MS).toISOString(),
    "not a time",
    undefined,
  ]) {
    const w = await waitingRun({ expiresAt });
    const { h } = w;
    h.advance(w.storedAt + ANSWER_WAIT - 1 - h.time);
    expect(w.execution.signal.aborted, String(expiresAt)).toBe(false);
    expect(h.sent, String(expiresAt)).toHaveLength(2);
    h.advance(1);
    await expectWaitEnded(w);
    expect(h.walk().at(-1), String(expiresAt)).toBe(`1 ${NO_ANSWER}`);
    expect(h.violations).toEqual([]);
  }
});

test("an answer one millisecond before the end of the wait wins: no no_answer, and the run goes on", async () => {
  const w = await waitingRun();
  const { h } = w;
  h.advance(w.storedAt + ANSWER_WAIT - 1 - h.time);
  w.questions.lastWait.resolve(ANSWER);
  await settle();
  expect(h.walk().at(-1)).toBe(`1 ${RESUMED}`);
  // The end passes while awaiting_input -> running is on its way.
  h.advance(1);
  expect(w.execution.signal.aborted).toBe(false);
  expect(waitTimers(h, w.storedAt)).toEqual([]);
  h.ack();
  await settle();
  expect(w.asked.outcome).toEqual(ANSWERED);
  h.advance(60_000);
  expect(h.walk()).toEqual([
    "1 queued>running",
    `1 ${WAITING}`,
    `1 ${RESUMED}`,
  ]);
  expect(w.execution.signal.aborted).toBe(false);
  expect(h.violations).toEqual([]);
});

test("an answer that is not the contract's is ignored, and the run waits on until the end of its wait", async () => {
  for (const give of [
    (wait: AnswerWait) => wait.resolve(null),
    (wait: AnswerWait) => wait.resolve({ answeredAt: ANSWER.answeredAt }),
    (wait: AnswerWait) =>
      wait.resolve({ body: " ", answeredAt: ANSWER.answeredAt }),
    (wait: AnswerWait) => wait.resolve({ body: "yes", answeredAt: "today" }),
    (wait: AnswerWait) => wait.reject(new Error("The service broke.")),
  ]) {
    const w = await waitingRun();
    const { h } = w;
    give(w.questions.lastWait);
    await settle();
    expect(h.logs).toContain(WAITS_ON);
    h.advance(60 * 60_000);
    expect(w.execution.signal.aborted).toBe(false);
    expect(h.sent).toHaveLength(2);
    expect(waitTimers(h, w.storedAt)).toHaveLength(1);
    h.advance(w.storedAt + ANSWER_WAIT - h.time);
    await expectWaitEnded(w);
    expect(h.walk().at(-1)).toBe(`1 ${NO_ANSWER}`);
  }

  // A service whose answerOf throws instead of answering.
  const { h, questions, execution } = await askingHarness();
  questions.answerOfThrows = true;
  h.advance(1_000);
  const asked = follow(execution.ask(QUESTION));
  questions.lastAsked.resolve(storedAnswer());
  await settle();
  expect(h.walk().at(-1)).toBe(`1 ${WAITING}`);
  h.ack();
  await settle();
  expect(asked.outcome).toBeUndefined();
  expect(execution.signal.aborted).toBe(false);
  expect(h.violations).toEqual([]);
});

test("a stop of a run that waits for its answer ends the wait and reports awaiting_input -> cancelled with stopped_on_host", async () => {
  const w = await waitingRun();
  const { h } = w;
  expect(h.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  await expectWaitEnded(w);
  h.advance(STEP);
  expect(h.walk()).toEqual([
    "1 queued>running",
    `1 ${WAITING}`,
    `1 awaiting_input>cancelled ${HOST_RUN_REASONS.stoppedOnHost}`,
  ]);
  // A second stop is the same stop.
  expect(h.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  h.ack();
  expect(h.runState(1)).toBe("cancelled");
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.advance(60_000);
  expect(h.sent).toHaveLength(3);
  expect(h.violations).toEqual([]);

  // An answer that comes with the stop changes nothing: the stop goes, and
  // the agent's next run starts once the executor settled.
  const v = await waitingRun({ runs: [run(1, "queued"), run(2, "queued")] });
  v.questions.lastWait.resolve(ANSWER);
  expect(v.h.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  await expectWaitEnded(v);
  v.h.advance(STEP);
  v.h.ack();
  v.h.claude.last.resolve({ outcome: "completed" });
  await settle();
  v.h.advance(STEP);
  await v.h.answerProviders();
  v.h.advance(STEP);
  expect(v.h.walk()).toEqual([
    "1 queued>running",
    `1 ${WAITING}`,
    `1 awaiting_input>cancelled ${HOST_RUN_REASONS.stoppedOnHost}`,
    "2 queued>running",
  ]);
  expect(v.h.violations).toEqual([]);
});

test("a sign-out while a run waits for its answer ends the wait, and reports awaiting_input -> cancelled with signed_out after the next sign-in and reload", async () => {
  const w = await waitingRun();
  const { h } = w;
  h.setAccount(SIGNED_OUT);
  await expectWaitEnded(w);
  h.setConnection(OFFLINE);
  h.advance(60_000);
  expect(h.sent).toHaveLength(2);
  h.setAccount(accountStatus());
  h.reconnect();
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe(
    `1 awaiting_input>cancelled ${HOST_RUN_REASONS.signedOut}`,
  );
  h.ack();
  h.advance(10 * STEP);
  expect(h.sent).toHaveLength(3);
  expect(h.violations).toEqual([]);
});

test("offline while a run waits for its answer ends the wait, and reports awaiting_input -> cancelled with signed_out after the reconnect and reload", async () => {
  const w = await waitingRun();
  const { h } = w;
  h.setConnection(OFFLINE);
  await expectWaitEnded(w);
  h.advance(60_000);
  expect(h.sent).toHaveLength(2);
  h.reconnect();
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe(
    `1 awaiting_input>cancelled ${HOST_RUN_REASONS.signedOut}`,
  );
  expect(h.violations).toEqual([]);
});

test("the end of the sign-in while a run waits for its answer ends the wait and reports awaiting_input -> cancelled with signed_out", async () => {
  const w = await waitingRun();
  const { h } = w;
  h.setAccount(accountStatus(DEVICE_ID, WALL_START + h.time + 60_000));
  h.advance(60_000 - 1);
  expect(w.execution.signal.aborted).toBe(false);
  h.advance(1);
  await expectWaitEnded(w);
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe(
    `1 awaiting_input>cancelled ${HOST_RUN_REASONS.signedOut}`,
  );
  h.ack();
  expect(h.violations).toEqual([]);
});

test("a lost connection while a run waits for its answer ends the wait, and reports awaiting_input -> failed with host_interrupted after the reconnect and reload", async () => {
  const w = await waitingRun();
  const { h } = w;
  h.setConnection(LOST);
  await expectWaitEnded(w);
  h.advance(60_000);
  expect(h.sent).toHaveLength(2);
  h.reconnect();
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe(
    `1 awaiting_input>failed ${HOST_RUN_REASONS.hostInterrupted}`,
  );
  h.ack();
  // Once.
  h.reload();
  h.advance(10 * STEP);
  expect(h.sent).toHaveLength(3);
  expect(h.violations).toEqual([]);
});

test("the server finishing a run that waits for its answer ends the wait and sends nothing", async () => {
  const w = await waitingRun();
  const { h } = w;
  h.setRun(runId(1), "cancelled");
  h.changed();
  await expectWaitEnded(w);
  expect(h.logs).toContain(
    "The server finished a run that ran on this device.",
  );
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.advance(60_000);
  expect(h.sent).toHaveLength(2);
});

test("the server finishing a run that waits for its answer while another project, or none, is open ends the wait from the run's own event, and sends nothing", async () => {
  for (const open of [PROJECT_2, null]) {
    const w = await waitingRun();
    const { h } = w;
    h.openProject(open);
    h.advance(60_000);
    expect(w.asked.outcome).toBeUndefined();
    expect(w.execution.signal.aborted).toBe(false);
    h.setRun(runId(1), "cancelled");
    h.serverRelays(1, "awaiting_input", "cancelled");
    await expectWaitEnded(w);
    expect(h.logs).toContain(
      "The server finished a run that ran on this device.",
    );
    h.claude.last.resolve({ outcome: "completed" });
    await settle();
    // Its project, opened again, shows the run finished.
    h.openProject(PROJECT_1);
    h.advance(60_000);
    expect(h.sent).toHaveLength(2);
    expect(h.violations).toEqual([]);
  }
});

test("a run's event that does not finish it, or that names another workspace, and the end of a run that this device does not hold leave a wait for an answer as it was", async () => {
  const w = await waitingRun();
  const { h } = w;
  h.openProject(PROJECT_2);
  h.serverRelays(1, "awaiting_input", "cancelled", WS_B);
  h.serverRelays(1, "awaiting_input", "running");
  h.serverRelays(7, "awaiting_input", "cancelled");
  await settle();
  expect(w.asked.outcome).toBeUndefined();
  expect(w.execution.signal.aborted).toBe(false);
  expect(w.questions.lastWait.signal.aborted).toBe(false);
  expect(waitTimers(h, w.storedAt)).not.toEqual([]);
  expect(h.logs).not.toContain(
    "The server finished a run that ran on this device.",
  );
  h.advance(60_000);
  expect(h.sent).toHaveLength(2);
  expect(h.violations).toEqual([]);
});

test("the server's end of a run whose project is not open, while a transition of its wait is on its way, lets the next transition go at once", async () => {
  const questions = new FakeQuestions();
  const h = new Harness({
    runs: [run(1, "queued"), run(2, "queued", { agent: AGENT_B })],
    questions,
  });
  await h.answerProviders();
  h.ackAndStep();
  h.ackAndStep();
  expect(h.claude.calls).toHaveLength(2);
  h.openProject(PROJECT_2);
  h.advance(STEP);
  const asked = follow(h.claude.calls[0]!.execution.ask(QUESTION));
  await settle();
  questions.lastAsked.resolve(storedAnswer());
  await settle();
  expect(h.walk().at(-1)).toBe(`1 ${WAITING}`);
  // Run 2 ends while run 1's transition is on its way: its end waits.
  h.claude.calls[1]!.resolve({ outcome: "completed" });
  await settle();
  h.advance(4 * STEP);
  expect(h.walk().at(-1)).toBe(`1 ${WAITING}`);
  // The server cancels run 1: its transition is abandoned, and run 2's end
  // goes without waiting for anything else.
  h.setRun(runId(1), "cancelled");
  h.serverRelays(1, "running", "cancelled");
  await settle();
  expect(asked.outcome).toEqual(ENDED);
  expect(h.walk().at(-1)).toBe("2 running>completed");
  h.ackAndStep();
  h.claude.calls[0]!.resolve({ outcome: "completed" });
  await settle();
  h.advance(60_000);
  expect(h.sent).toHaveLength(4);
  expect(h.violations).toEqual([]);
});

test("another device drops a run that waits for its answer: the wait ends, and nothing is sent", async () => {
  const w = await waitingRun();
  const { h } = w;
  h.setAccount(accountStatus(OTHER_DEVICE_ID));
  await expectWaitEnded(w);
  h.reload();
  h.advance(60_000);
  expect(h.sent).toHaveLength(2);
});

test("the end of the membership while a run waits for its answer ends the wait, and nothing is sent", async () => {
  const w = await waitingRun();
  const { h } = w;
  h.endMembership(WS_A);
  await expectWaitEnded(w);
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.advance(60_000);
  expect(h.sent).toHaveLength(2);
});

test("the end of the membership heard only through the account's frame ends the wait as well", async () => {
  const w = await waitingRun();
  const { h } = w;
  // Only `account.removed_from_workspace` comes, as when another workspace
  // is open and this device is not subscribed to the run's.
  h.endMembership(WS_A, false);
  await expectWaitEnded(w);
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.advance(60_000);
  expect(h.sent).toHaveLength(2);
});

test("a change of the grants while a run waits for its answer checks its held actions as always: none is held, so the wait goes on", async () => {
  const w = await waitingRun();
  const { h } = w;
  h.enforcementAnswer = "no_grant";
  h.grantsChanged();
  await settle();
  expect(h.enforcementCalls).toEqual([]);
  expect(w.execution.signal.aborted).toBe(false);
  expect(w.questions.lastWait.signal.aborted).toBe(false);
  expect(waitTimers(h, w.storedAt)).toHaveLength(1);
  h.advance(10 * STEP);
  expect(h.sent).toHaveLength(2);
  w.questions.lastWait.resolve(ANSWER);
  await settle();
  h.ack();
  await settle();
  expect(w.asked.outcome).toEqual(ANSWERED);

  // An action held while the run waits is checked again as always: a
  // revoked grant ends the run from awaiting_input.
  const g = await askingHarness();
  const request = { capability: "provider.use", agentId: AGENT_A };
  expect(g.execution.check(request, undefined).allowed).toBe(true);
  const held = follow(g.execution.ask(QUESTION));
  g.questions.lastAsked.resolve(storedAnswer());
  await settle();
  g.h.advance(STEP);
  g.h.ack();
  g.h.enforcementAnswer = "no_grant";
  g.h.grantsChanged();
  await settle();
  expect(held.outcome).toEqual(ENDED);
  expect(g.questions.lastWait.signal.aborted).toBe(true);
  g.h.advance(STEP);
  expect(g.h.walk().at(-1)).toBe(
    `1 awaiting_input>cancelled ${HOST_RUN_REASONS.grantInactive}`,
  );
  expect(h.violations).toEqual([]);
  expect(g.h.violations).toEqual([]);
});

test("a reload while a run waits for its answer never reports it as interrupted, and the wait goes on", async () => {
  const w = await waitingRun();
  const { h } = w;
  h.reload();
  h.advance(10 * STEP);
  expect(h.walk()).toEqual(["1 queued>running", `1 ${WAITING}`]);
  expect(w.execution.signal.aborted).toBe(false);
  expect(w.questions.lastWait.signal.aborted).toBe(false);
  w.questions.lastWait.resolve(ANSWER);
  await settle();
  expect(h.walk().at(-1)).toBe(`1 ${RESUMED}`);
  // Also while awaiting_input -> running is on its way.
  h.reload();
  h.advance(STEP);
  expect(h.sent).toHaveLength(3);
  h.ack();
  await settle();
  expect(w.asked.outcome).toEqual(ANSWERED);

  // Also while running -> awaiting_input is on its way.
  const g = await askingHarness();
  g.h.advance(1_000);
  follow(g.execution.ask(QUESTION));
  g.questions.lastAsked.resolve(storedAnswer());
  await settle();
  g.h.reload();
  g.h.advance(STEP);
  expect(g.h.walk()).toEqual(["1 queued>running", `1 ${WAITING}`]);
  g.h.ack();
  g.h.reload();
  g.h.advance(10 * STEP);
  expect(g.h.sent).toHaveLength(2);
  expect(g.execution.signal.aborted).toBe(false);
  expect(h.violations).toEqual([]);
  expect(g.h.violations).toEqual([]);
});

test("a run that waits for its answer keeps its agent busy: the agent's next run starts only once it finished", async () => {
  const w = await waitingRun({ runs: [run(1, "queued"), run(2, "queued")] });
  const { h } = w;
  h.reload();
  h.advance(60 * 60_000);
  expect(h.providerReads).toEqual([]);
  expect(h.walk()).toEqual(["1 queued>running", `1 ${WAITING}`]);
  w.questions.lastWait.resolve(ANSWER);
  await settle();
  h.ack();
  await settle();
  expect(w.asked.outcome).toEqual(ANSWERED);
  expect(h.providerReads).toEqual([]);
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe("1 running>completed");
  h.ackAndStep();
  await h.answerProviders();
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe("2 queued>running");
  expect(h.violations).toEqual([]);
});

test("an executor that settles while its question waits ends the wait: completed counts as failed with executor_failed, and a failure keeps its code", async () => {
  const w = await waitingRun();
  w.h.claude.last.resolve({ outcome: "completed" });
  await expectWaitEnded(w);
  w.h.advance(STEP);
  expect(w.h.walk().at(-1)).toBe(
    `1 awaiting_input>failed ${HOST_RUN_REASONS.executorFailed}`,
  );
  w.h.ack();
  // The executor settled: no watchdog of an abort, and only the timer of
  // the end of the sign-in is left.
  expect(w.h.openTimers()).toHaveLength(1);
  expect(w.h.violations).toEqual([]);

  const v = await waitingRun();
  v.h.claude.last.resolve({ outcome: "failed", reason: "tool_denied" });
  await expectWaitEnded(v);
  v.h.advance(STEP);
  expect(v.h.walk().at(-1)).toBe("1 awaiting_input>failed tool_denied");

  // While the question is being stored: from running, and the late stored
  // answer sends nothing.
  const { h, questions, execution } = await askingHarness();
  h.advance(1_000);
  const asked = follow(execution.ask(QUESTION));
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  expect(asked.outcome).toEqual(ENDED);
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe(
    `1 running>failed ${HOST_RUN_REASONS.executorFailed}`,
  );
  h.ack();
  questions.lastAsked.resolve(storedAnswer());
  await settle();
  h.advance(60_000);
  expect(h.sent).toHaveLength(2);
  expect(questions.waits).toEqual([]);
  expect(h.violations).toEqual([]);
});

test("an end while the question is being stored ends the run as before, and a late answer of ask starts no wait", async () => {
  // The owner's stop: running -> cancelled with stopped_on_host. The
  // service answers minutes later, after its resends: nothing more happens.
  const { h, questions, execution } = await askingHarness();
  h.advance(1_000);
  const asked = follow(execution.ask(QUESTION));
  expect(h.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  await settle();
  expect(asked.outcome).toEqual(ENDED);
  expect(execution.signal.aborted).toBe(true);
  expect(h.walk()).toEqual(["1 queued>running", `1 ${STOPPED}`]);
  h.ack();
  h.advance(3 * 60_000);
  questions.lastAsked.resolve(storedAnswer());
  await settle();
  h.advance(60_000);
  expect(h.sent).toHaveLength(2);
  expect(questions.waits).toEqual([]);
  expect(h.violations).toEqual([]);

  // A sign-out: running -> cancelled with signed_out after the next sign-in
  // and reload, also when the late answer comes before them.
  const g = await askingHarness();
  g.h.advance(1_000);
  const signedOut = follow(g.execution.ask(QUESTION));
  g.h.setAccount(SIGNED_OUT);
  g.h.setConnection(OFFLINE);
  await settle();
  expect(signedOut.outcome).toEqual(ENDED);
  g.questions.lastAsked.resolve(storedAnswer());
  await settle();
  g.h.setAccount(accountStatus());
  g.h.reconnect();
  g.h.advance(STEP);
  expect(g.h.walk()).toEqual([
    "1 queued>running",
    `1 running>cancelled ${HOST_RUN_REASONS.signedOut}`,
  ]);
  g.h.ack();
  g.h.advance(60_000);
  expect(g.h.sent).toHaveLength(2);
  expect(g.questions.waits).toEqual([]);
  expect(g.h.violations).toEqual([]);

  // A lost connection: running -> failed with host_interrupted after the
  // reconnect and reload, also when the late answer comes after them.
  const f = await askingHarness();
  f.h.advance(1_000);
  const lost = follow(f.execution.ask(QUESTION));
  f.h.setConnection(LOST);
  await settle();
  expect(lost.outcome).toEqual(ENDED);
  f.h.reconnect();
  f.h.advance(STEP);
  expect(f.h.walk()).toEqual([
    "1 queued>running",
    `1 running>failed ${HOST_RUN_REASONS.hostInterrupted}`,
  ]);
  f.h.ack();
  f.questions.lastAsked.resolve(storedAnswer());
  await settle();
  f.h.advance(60_000);
  expect(f.h.sent).toHaveLength(2);
  expect(f.questions.waits).toEqual([]);
  expect(f.h.violations).toEqual([]);
});

test("an end while running -> awaiting_input is on its way goes from the state that its answer gives", async () => {
  // A stop waits for the acknowledgement, and goes from awaiting_input.
  const { h, questions, execution } = await askingHarness();
  h.advance(1_000);
  const asked = follow(execution.ask(QUESTION));
  questions.lastAsked.resolve(storedAnswer());
  await settle();
  expect(h.walk().at(-1)).toBe(`1 ${WAITING}`);
  expect(h.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  expect(execution.signal.aborted).toBe(true);
  await settle();
  expect(asked.outcome).toEqual(ENDED);
  expect(questions.lastWait.signal.aborted).toBe(true);
  h.advance(STEP);
  expect(h.sent).toHaveLength(2);
  h.ack();
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe(
    `1 awaiting_input>cancelled ${HOST_RUN_REASONS.stoppedOnHost}`,
  );
  h.ack();
  expect(h.violations).toEqual([]);

  // Refused with rate_limited: the stop goes instead, from the state that
  // the activity shows.
  const g = await askingHarness();
  g.h.advance(1_000);
  follow(g.execution.ask(QUESTION));
  g.questions.lastAsked.resolve(storedAnswer());
  await settle();
  expect(g.h.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  g.h.refuse("rate_limited");
  g.h.advance(RUN_SUPERVISOR_RETRY_DELAY_MS);
  expect(g.h.walk()).toEqual([
    "1 queued>running",
    `1 ${WAITING}`,
    `1 ${STOPPED}`,
  ]);
  g.h.ack();
  g.h.advance(10 * STEP);
  expect(g.h.sent).toHaveLength(3);
  expect(g.h.violations).toEqual([]);

  // A stop, and then a lost connection: the stop goes after the reload,
  // from the state that the server shows then.
  for (const applied of [true, false]) {
    const e = await askingHarness();
    e.h.advance(1_000);
    follow(e.execution.ask(QUESTION));
    e.questions.lastAsked.resolve(storedAnswer());
    await settle();
    expect(e.h.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
    e.h.setConnection(LOST);
    if (applied) {
      e.h.setRun(runId(1), "awaiting_input");
    }
    e.h.reconnect();
    e.h.advance(STEP);
    expect(e.h.walk().at(-1), String(applied)).toBe(
      `1 ${applied ? "awaiting_input" : "running"}>cancelled ${HOST_RUN_REASONS.stoppedOnHost}`,
    );
    expect(e.h.violations).toEqual([]);
  }

  // A lost connection: the report goes after the reload, from the state
  // that the server shows then, whether it applied the transition or not.
  for (const applied of [true, false]) {
    const f = await askingHarness();
    f.h.advance(1_000);
    const lost = follow(f.execution.ask(QUESTION));
    f.questions.lastAsked.resolve(storedAnswer());
    await settle();
    f.h.setConnection(LOST);
    expect(f.execution.signal.aborted).toBe(true);
    await settle();
    expect(lost.outcome).toEqual(ENDED);
    expect(f.questions.lastWait.signal.aborted).toBe(true);
    if (applied) {
      f.h.setRun(runId(1), "awaiting_input");
    }
    f.h.reconnect();
    f.h.advance(STEP);
    expect(f.h.walk().at(-1), String(applied)).toBe(
      `1 ${applied ? "awaiting_input" : "running"}>failed ${HOST_RUN_REASONS.hostInterrupted}`,
    );
    f.h.ack();
    f.h.reload();
    f.h.advance(10 * STEP);
    expect(f.h.sent, String(applied)).toHaveLength(3);
    expect(f.h.violations).toEqual([]);
  }
});

test("an end while awaiting_input -> running is due or on its way goes from the state that its answer gives, and after the backoff of its rate_limited", async () => {
  // A stop while it is on its way waits for its acknowledgement, and goes
  // from running. The answer came, but the ask answers ended.
  const w = await waitingRun();
  const { h } = w;
  w.questions.lastWait.resolve(ANSWER);
  await settle();
  expect(h.walk().at(-1)).toBe(`1 ${RESUMED}`);
  expect(h.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  await settle();
  expect(w.asked.outcome).toEqual(ENDED);
  expect(w.execution.signal.aborted).toBe(true);
  h.advance(STEP);
  expect(h.sent).toHaveLength(3);
  h.ack();
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe(`1 ${STOPPED}`);
  h.ack();
  h.advance(10 * STEP);
  expect(h.sent).toHaveLength(4);
  expect(h.violations).toEqual([]);

  // A stop while the pace holds it goes instead, from awaiting_input.
  const g = await askingHarness();
  g.h.advance(1_000);
  const held = follow(g.execution.ask(QUESTION));
  g.questions.lastAsked.resolve(storedAnswer());
  await settle();
  expect(g.h.walk().at(-1)).toBe(`1 ${WAITING}`);
  g.questions.lastWait.resolve(ANSWER);
  await settle();
  g.h.ack();
  expect(g.h.sent).toHaveLength(2);
  expect(g.h.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  await settle();
  expect(held.outcome).toEqual(ENDED);
  g.h.advance(STEP);
  expect(g.h.walk()).toEqual([
    "1 queued>running",
    `1 ${WAITING}`,
    `1 awaiting_input>cancelled ${HOST_RUN_REASONS.stoppedOnHost}`,
  ]);
  g.h.ack();
  g.h.advance(10 * STEP);
  expect(g.h.sent).toHaveLength(3);
  expect(g.h.violations).toEqual([]);

  // A stop during the backoff of its rate_limited goes instead, from
  // awaiting_input, once the backoff passed, as the stop of a due start.
  const r = await waitingRun();
  r.questions.lastWait.resolve(ANSWER);
  await settle();
  expect(r.h.walk().at(-1)).toBe(`1 ${RESUMED}`);
  r.h.refuse("rate_limited");
  const refusedAt = r.h.time;
  r.h.advance(STEP);
  expect(r.h.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  await settle();
  expect(r.asked.outcome).toEqual(ENDED);
  r.h.advance(refusedAt + RUN_SUPERVISOR_RETRY_DELAY_MS - 1 - r.h.time);
  expect(r.h.sent).toHaveLength(3);
  r.h.advance(1);
  expect(r.h.walk().at(-1)).toBe(
    `1 awaiting_input>cancelled ${HOST_RUN_REASONS.stoppedOnHost}`,
  );
  r.h.ack();
  r.h.advance(10 * STEP);
  expect(r.h.sent).toHaveLength(4);
  expect(r.h.violations).toEqual([]);

  // An executor that settles while it is on its way: its end goes from
  // running once it is acknowledged.
  const e = await waitingRun();
  e.questions.lastWait.resolve(ANSWER);
  await settle();
  expect(e.h.walk().at(-1)).toBe(`1 ${RESUMED}`);
  e.h.claude.last.resolve({ outcome: "completed" });
  await settle();
  expect(e.asked.outcome).toEqual(ENDED);
  e.h.ack();
  e.h.advance(STEP);
  expect(e.h.walk().at(-1)).toBe(
    `1 running>failed ${HOST_RUN_REASONS.executorFailed}`,
  );
  e.h.ack();
  e.h.advance(10 * STEP);
  expect(e.h.sent).toHaveLength(4);
  expect(e.h.violations).toEqual([]);

  // A lost connection while it is on its way: the report goes after the
  // reload, from the state that the server shows then, whether it applied
  // the transition or not.
  for (const applied of [true, false]) {
    const f = await waitingRun();
    f.questions.lastWait.resolve(ANSWER);
    await settle();
    expect(f.h.walk().at(-1)).toBe(`1 ${RESUMED}`);
    f.h.setConnection(LOST);
    expect(f.execution.signal.aborted).toBe(true);
    await settle();
    expect(f.asked.outcome).toEqual(ENDED);
    if (applied) {
      f.h.setRun(runId(1), "running");
    }
    f.h.reconnect();
    f.h.advance(STEP);
    expect(f.h.walk().at(-1), String(applied)).toBe(
      `1 ${applied ? "running" : "awaiting_input"}>failed ${HOST_RUN_REASONS.hostInterrupted}`,
    );
    f.h.ack();
    f.h.reload();
    f.h.advance(10 * STEP);
    expect(f.h.sent, String(applied)).toHaveLength(4);
    expect(f.h.violations).toEqual([]);
  }
});

test("awaiting_input -> running refused with conflict drops the run: its ask answers ended although the answer came, and the next reload reports the run interrupted", async () => {
  const w = await waitingRun();
  const { h } = w;
  w.questions.lastWait.resolve(ANSWER);
  await settle();
  expect(h.walk().at(-1)).toBe(`1 ${RESUMED}`);
  h.refuse("conflict");
  await settle();
  // Dropped: the execution is aborted without a report, and the ask ends.
  expect(w.asked.outcome).toEqual(ENDED);
  expect(w.execution.signal.aborted).toBe(true);
  expect(w.questions.lastWait.signal.aborted).toBe(true);
  h.advance(60_000);
  expect(h.sent).toHaveLength(3);
  expect(h.reloadRequests.length).toBeGreaterThan(0);
  // The reload tells: a run that the server still shows waiting is reported
  // interrupted.
  h.reload();
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe(
    `1 awaiting_input>failed ${HOST_RUN_REASONS.hostInterrupted}`,
  );
  h.ack();
  h.advance(10 * STEP);
  expect(h.sent).toHaveLength(4);
  expect(h.violations).toEqual([]);
});

// The return of a run whose answer came waits until the grant store can
// check the run's grants: the execution checks them again before it goes
// on.

/**
 * Run 1 waits for its answer, as `waitingRun` leaves it; then the grant
 * store becomes unusable, as when the owner selected another workspace and
 * came back, and the answer comes: its `awaiting_input -> running` is held.
 */
async function heldReturn() {
  const w = await waitingRun();
  const { h } = w;
  h.grantsUsable = false;
  h.grantsChanged();
  w.questions.lastWait.resolve(ANSWER);
  await settle();
  h.advance(60_000);
  expect(h.walk()).toEqual(["1 queued>running", `1 ${WAITING}`]);
  expect(w.asked.outcome).toBeUndefined();
  return w;
}

test("an answer while the grant store is unusable holds awaiting_input -> running until the store tells that it is usable: nothing else is sent meanwhile, the ask waits, and then the run goes on", async () => {
  const w = await waitingRun();
  const { h } = w;
  // The owner selected another workspace and came back: the store is
  // unusable until it read the records again, and it told of the change.
  h.grantsUsable = false;
  h.grantsChanged();
  w.questions.lastWait.resolve(ANSWER);
  await settle();
  expect(h.logs).toContain("A run's question was answered.");
  // Held, whatever else is evaluated meanwhile, up to the end of the wait's
  // time, and a reload does not report the run as interrupted.
  h.changed();
  h.reload();
  h.advance(w.storedAt + ANSWER_WAIT - 1 - h.time);
  await settle();
  expect(h.walk()).toEqual(["1 queued>running", `1 ${WAITING}`]);
  expect(h.runState(1)).toBe("awaiting_input");
  expect(w.asked.outcome).toBeUndefined();
  expect(w.execution.signal.aborted).toBe(false);
  expect(w.questions.lastWait.signal.aborted).toBe(false);
  expect(waitTimers(h, w.storedAt)).toHaveLength(1);
  // The store tells that it is usable: the return goes at once.
  h.grantsUsable = true;
  h.grantsChanged();
  expect(h.walk()).toEqual([
    "1 queued>running",
    `1 ${WAITING}`,
    `1 ${RESUMED}`,
  ]);
  expect(w.asked.outcome).toBeUndefined();
  h.ack();
  await settle();
  expect(w.asked.outcome).toEqual(ANSWERED);
  expect(waitTimers(h, w.storedAt)).toEqual([]);
  expect(w.execution.signal.aborted).toBe(false);
  // The same execution goes on, and completes.
  h.claude.last.resolve({ outcome: "completed" });
  await settle();
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe("1 running>completed");
  expect(h.claude.calls).toHaveLength(1);
  expect(h.violations).toEqual([]);

  // Also when the answer came before running -> awaiting_input was
  // acknowledged: the return is held from that acknowledgement on.
  const g = await askingHarness();
  g.h.advance(1_000);
  const early = follow(g.execution.ask(QUESTION));
  g.questions.lastAsked.resolve(storedAnswer());
  await settle();
  expect(g.h.walk().at(-1)).toBe(`1 ${WAITING}`);
  g.h.grantsUsable = false;
  g.h.grantsChanged();
  g.questions.lastWait.resolve(ANSWER);
  await settle();
  g.h.ack();
  g.h.advance(60_000);
  expect(g.h.walk()).toEqual(["1 queued>running", `1 ${WAITING}`]);
  expect(early.outcome).toBeUndefined();
  g.h.grantsUsable = true;
  g.h.grantsChanged();
  expect(g.h.walk().at(-1)).toBe(`1 ${RESUMED}`);
  g.h.ack();
  await settle();
  expect(early.outcome).toEqual(ANSWERED);
  expect(g.h.violations).toEqual([]);
});

test("a held return goes on the grant store's one signal that it is usable, also when only the supervisor's own read saw the store unusable", async () => {
  const w = await waitingRun();
  const { h } = w;
  // A bound of the store ended late at the supervisor's read: the store
  // has told nothing yet.
  h.grantsUsable = false;
  w.questions.lastWait.resolve(ANSWER);
  await settle();
  h.advance(60_000);
  expect(h.walk()).toEqual(["1 queued>running", `1 ${WAITING}`]);
  expect(w.asked.outcome).toBeUndefined();
  // The store's answer gives the same records again, and the store signals
  // once: the return goes, without any other event.
  h.grantsUsable = true;
  h.grantsChanged();
  expect(h.walk()).toEqual([
    "1 queued>running",
    `1 ${WAITING}`,
    `1 ${RESUMED}`,
  ]);
  h.ack();
  await settle();
  expect(w.asked.outcome).toEqual(ANSWERED);
  expect(h.violations).toEqual([]);
});

test("a question stored while the grant store cannot check the run's grants sends running -> awaiting_input all the same: only the return waits for the store", async () => {
  for (const store of ["unusable", "holding another workspace"]) {
    const { h, questions, execution } = await askingHarness();
    if (store === "unusable") {
      h.grantsUsable = false;
    } else {
      h.grantsWorkspace = WS_B;
    }
    h.grantsChanged();
    h.advance(1_000);
    const asked = follow(execution.ask(QUESTION));
    questions.lastAsked.resolve(storedAnswer());
    await settle();
    expect(h.walk(), store).toEqual(["1 queued>running", `1 ${WAITING}`]);
    h.ack();
    h.advance(STEP);
    expect(h.runState(1), store).toBe("awaiting_input");
    questions.lastWait.resolve(ANSWER);
    await settle();
    h.advance(60_000);
    expect(h.sent, store).toHaveLength(2);
    expect(asked.outcome, store).toBeUndefined();
    h.grantsUsable = true;
    h.grantsWorkspace = WS_A;
    h.grantsChanged();
    expect(h.walk().at(-1), store).toBe(`1 ${RESUMED}`);
    h.ack();
    await settle();
    expect(asked.outcome, store).toEqual(ANSWERED);
    expect(h.violations, store).toEqual([]);
  }
});

test("an answer while the grant store can check the run's grants sends awaiting_input -> running at once, also after the store was unusable before the answer", async () => {
  const w = await waitingRun();
  const { h } = w;
  // The owner went to another workspace and came back, and the store read
  // the records again before the answer came.
  h.grantsWorkspace = WS_B;
  h.grantsUsable = false;
  h.grantsChanged();
  h.grantsUsable = true;
  h.grantsChanged();
  h.grantsWorkspace = WS_A;
  h.grantsUsable = false;
  h.grantsChanged();
  h.grantsUsable = true;
  h.grantsChanged();
  w.questions.lastWait.resolve(ANSWER);
  await settle();
  expect(h.walk()).toEqual([
    "1 queued>running",
    `1 ${WAITING}`,
    `1 ${RESUMED}`,
  ]);
  h.ack();
  await settle();
  expect(w.asked.outcome).toEqual(ANSWERED);
  expect(w.execution.signal.aborted).toBe(false);
  expect(h.violations).toEqual([]);
});

test("an answer while another workspace is selected holds awaiting_input -> running, also once the grant store is usable for that workspace, until the store holds the run's workspace again", async () => {
  const w = await waitingRun();
  const { h } = w;
  // The owner selects workspace B: the store drops the records of A, and
  // then holds those of B.
  h.workspaceId = WS_B;
  h.openProject(PROJECT_2);
  h.grantsWorkspace = WS_B;
  h.grantsUsable = false;
  h.grantsChanged();
  h.grantsUsable = true;
  h.grantsChanged();
  // The reply to the answer that the owner gave before the switch comes
  // now: a check in the records of B would find no grant for the run.
  w.questions.lastWait.resolve(ANSWER);
  await settle();
  h.changed();
  h.advance(60_000);
  await settle();
  expect(h.walk()).toEqual(["1 queued>running", `1 ${WAITING}`]);
  expect(w.asked.outcome).toBeUndefined();
  expect(w.execution.signal.aborted).toBe(false);
  // Back in A: held until the store read the records of A again.
  h.workspaceId = WS_A;
  h.openProject(PROJECT_1);
  h.grantsWorkspace = WS_A;
  h.grantsUsable = false;
  h.grantsChanged();
  h.advance(60_000);
  expect(h.sent).toHaveLength(2);
  h.grantsUsable = true;
  h.grantsChanged();
  expect(h.walk()).toEqual([
    "1 queued>running",
    `1 ${WAITING}`,
    `1 ${RESUMED}`,
  ]);
  h.ack();
  await settle();
  expect(w.asked.outcome).toEqual(ANSWERED);
  expect(w.execution.signal.aborted).toBe(false);
  expect(h.violations).toEqual([]);
});

test("a held awaiting_input -> running holds no other run's transition", async () => {
  const questions = new FakeQuestions();
  const h = new Harness({
    runs: [run(1, "queued"), run(2, "queued", { agent: AGENT_B })],
    questions,
  });
  await h.answerProviders();
  h.ackAndStep();
  h.ackAndStep();
  expect(h.claude.calls).toHaveLength(2);
  const asked = follow(h.claude.calls[0]!.execution.ask(QUESTION));
  await settle();
  questions.lastAsked.resolve(storedAnswer());
  await settle();
  expect(h.walk().at(-1)).toBe(`1 ${WAITING}`);
  h.ackAndStep();
  h.grantsUsable = false;
  h.grantsChanged();
  questions.lastWait.resolve(ANSWER);
  await settle();
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe(`1 ${WAITING}`);
  // Run 2 ends meanwhile: its end goes at once, past run 1's held return.
  h.claude.calls[1]!.resolve({ outcome: "completed" });
  await settle();
  expect(h.walk()).toEqual([
    "1 queued>running",
    "2 queued>running",
    `1 ${WAITING}`,
    "2 running>completed",
  ]);
  h.ackAndStep();
  expect(asked.outcome).toBeUndefined();
  // Then the store is usable, and run 1 goes on.
  h.grantsUsable = true;
  h.grantsChanged();
  expect(h.walk().at(-1)).toBe(`1 ${RESUMED}`);
  h.ack();
  await settle();
  expect(asked.outcome).toEqual(ANSWERED);
  expect(h.violations).toEqual([]);
});

test("a held return ends with the time of the wait: the run is reported failed with grant_check_unavailable, and the store usable again changes nothing", async () => {
  for (const store of ["unusable", "holding another workspace"]) {
    const w = await heldReturn();
    const { h } = w;
    if (store === "holding another workspace") {
      h.workspaceId = WS_B;
      h.openProject(PROJECT_2);
      h.grantsUsable = true;
      h.grantsWorkspace = WS_B;
      h.grantsChanged();
    }
    h.advance(w.storedAt + ANSWER_WAIT - 1 - h.time);
    await settle();
    expect(h.sent, store).toHaveLength(2);
    expect(w.execution.signal.aborted, store).toBe(false);
    h.advance(1);
    await expectWaitEnded(w);
    expect(h.walk(), store).toEqual([
      "1 queued>running",
      `1 ${WAITING}`,
      `1 ${NOT_CHECKED}`,
    ]);
    h.ack();
    h.grantsUsable = true;
    h.grantsWorkspace = WS_A;
    h.grantsChanged();
    h.advance(60_000);
    expect(h.sent, store).toHaveLength(3);
    expect(h.violations, store).toEqual([]);
  }
});

test("a held return whose answer came before running -> awaiting_input was acknowledged ends with the time of the wait too", async () => {
  const { h, questions, execution } = await askingHarness();
  h.advance(1_000);
  const asked = follow(execution.ask(QUESTION));
  const storedAt = h.time;
  questions.lastAsked.resolve(storedAnswer());
  await settle();
  h.grantsUsable = false;
  h.grantsChanged();
  questions.lastWait.resolve(ANSWER);
  await settle();
  h.ack();
  h.advance(storedAt + ANSWER_WAIT - 1 - h.time);
  await settle();
  expect(h.walk()).toEqual(["1 queued>running", `1 ${WAITING}`]);
  expect(asked.outcome).toBeUndefined();
  h.advance(1);
  await expectWaitEnded({ h, questions, execution, asked, storedAt });
  expect(h.walk().at(-1)).toBe(`1 ${NOT_CHECKED}`);
  expect(h.violations).toEqual([]);
});

test("a return that is due after the time of the wait goes while the store can check, and ends the run once it cannot", async () => {
  // Refused with rate_limited just before the end of the time: the return
  // is due again only after it.
  for (const checkable of [true, false]) {
    const w = await waitingRun();
    const { h } = w;
    h.advance(w.storedAt + ANSWER_WAIT - 1 - h.time);
    w.questions.lastWait.resolve(ANSWER);
    await settle();
    expect(h.walk().at(-1)).toBe(`1 ${RESUMED}`);
    h.refuse("rate_limited");
    h.advance(1);
    await settle();
    expect(h.sent).toHaveLength(3);
    expect(w.execution.signal.aborted).toBe(false);
    if (!checkable) {
      h.grantsUsable = false;
      h.grantsChanged();
      await expectWaitEnded(w);
    }
    h.advance(RUN_SUPERVISOR_RETRY_DELAY_MS);
    expect(h.walk().at(-1)).toBe(`1 ${checkable ? RESUMED : NOT_CHECKED}`);
    expect(h.sent).toHaveLength(4);
    h.ack();
    await settle();
    expect(w.asked.outcome).toEqual(checkable ? ANSWERED : ENDED);
    expect(h.violations).toEqual([]);
  }
});

test("the owner's stop, and the server's end of the run, end a run whose awaiting_input -> running is held as they end a run that waits for its answer", async () => {
  // The stop goes at once, from awaiting_input, while the store is still
  // unusable.
  const s = await heldReturn();
  expect(s.h.supervisor.stop(runId(1))).toEqual({ outcome: "ok" });
  await settle();
  expect(s.asked.outcome).toEqual(ENDED);
  expect(s.execution.signal.aborted).toBe(true);
  expect(s.questions.lastWait.signal.aborted).toBe(true);
  expect(s.h.walk()).toEqual([
    "1 queued>running",
    `1 ${WAITING}`,
    `1 awaiting_input>cancelled ${HOST_RUN_REASONS.stoppedOnHost}`,
  ]);
  s.h.ack();
  s.h.grantsUsable = true;
  s.h.grantsChanged();
  s.h.advance(60_000);
  expect(s.h.sent).toHaveLength(3);
  expect(s.h.violations).toEqual([]);

  // The server's end, heard from the run's own event or from the activity
  // of the open project: nothing is sent.
  for (const heard of ["the run's event", "the activity"]) {
    const e = await heldReturn();
    e.h.setRun(runId(1), "cancelled");
    if (heard === "the run's event") {
      e.h.serverRelays(1, "awaiting_input", "cancelled");
    } else {
      e.h.changed();
    }
    await settle();
    expect(e.asked.outcome, heard).toEqual(ENDED);
    expect(e.execution.signal.aborted, heard).toBe(true);
    expect(e.questions.lastWait.signal.aborted, heard).toBe(true);
    expect(e.h.logs).toContain(
      "The server finished a run that ran on this device.",
    );
    e.h.claude.last.resolve({ outcome: "completed" });
    await settle();
    e.h.grantsUsable = true;
    e.h.grantsChanged();
    e.h.advance(60_000);
    expect(e.h.sent, heard).toHaveLength(2);
    expect(e.h.violations).toEqual([]);
  }
});

test("every other end of a run whose awaiting_input -> running is held goes as for a run that waits for its answer", async () => {
  const ends: readonly (readonly [string, (h: Harness) => void, string])[] = [
    [
      "a sign-out",
      (h) => {
        h.setAccount(SIGNED_OUT);
        h.setConnection(OFFLINE);
        h.advance(60_000);
        h.setAccount(accountStatus());
        h.reconnect();
      },
      `1 awaiting_input>cancelled ${HOST_RUN_REASONS.signedOut}`,
    ],
    [
      "offline",
      (h) => {
        h.setConnection(OFFLINE);
        h.advance(60_000);
        h.reconnect();
      },
      `1 awaiting_input>cancelled ${HOST_RUN_REASONS.signedOut}`,
    ],
    [
      "the end of the sign-in",
      (h) => {
        h.setAccount(accountStatus(DEVICE_ID, WALL_START + h.time + 1_000));
        h.advance(1_000);
      },
      `1 awaiting_input>cancelled ${HOST_RUN_REASONS.signedOut}`,
    ],
    [
      "a lost connection",
      (h) => {
        h.setConnection(LOST);
        h.advance(60_000);
        h.reconnect();
      },
      `1 awaiting_input>failed ${HOST_RUN_REASONS.hostInterrupted}`,
    ],
    ["another device", (h) => h.setAccount(accountStatus(OTHER_DEVICE_ID)), ""],
    ["the end of the membership", (h) => h.endMembership(WS_A), ""],
    ["the close", (h) => h.supervisor.close(), ""],
  ];
  for (const [end, act, report] of ends) {
    const w = await heldReturn();
    const { h } = w;
    act(h);
    await settle();
    expect(w.asked.outcome, end).toEqual(ENDED);
    expect(w.execution.signal.aborted, end).toBe(true);
    expect(w.questions.lastWait.signal.aborted, end).toBe(true);
    h.advance(STEP);
    const reported = report === "" ? [] : [report];
    expect(h.walk(), end).toEqual([
      "1 queued>running",
      `1 ${WAITING}`,
      ...reported,
    ]);
    if (report !== "") {
      h.ack();
    }
    // The store usable again sends nothing more for the run.
    h.grantsUsable = true;
    h.grantsChanged();
    h.advance(60_000);
    expect(h.sent, end).toHaveLength(2 + reported.length);
    expect(h.violations, end).toEqual([]);
  }
});

test("wired: an answer while the grant store cannot be read holds the run's return, and once it goes, the run's next check of provider.use is allowed", async () => {
  const questions = new FakeQuestions();
  const { h, store, recorder } = wiredHarness({
    runs: [run(1, "queued")],
    records: [providerUseGrant(AGENT_A)],
    questions,
  });
  await h.answerProviders();
  h.ack();
  expect(h.claude.calls).toHaveLength(1);
  const { execution } = h.claude.last;
  h.advance(1_000);
  const asked = follow(execution.ask(QUESTION));
  questions.lastAsked.resolve(storedAnswer());
  await settle();
  expect(h.walk()).toEqual(["1 queued>running", `1 ${WAITING}`]);
  h.ackAndStep();
  expect(h.runState(1)).toBe("awaiting_input");
  // The owner selected another workspace and came back: the store cannot
  // be read until it read the records again, and the answer comes first.
  store.usable = false;
  h.grantsChanged();
  questions.lastWait.resolve(ANSWER);
  await settle();
  h.advance(60_000);
  expect(h.walk()).toEqual(["1 queued>running", `1 ${WAITING}`]);
  expect(asked.outcome).toBeUndefined();
  store.usable = true;
  h.grantsChanged();
  expect(h.walk().at(-1)).toBe(`1 ${RESUMED}`);
  h.ack();
  await settle();
  expect(asked.outcome).toEqual(ANSWERED);
  // The executor checks provider.use again before its next request.
  const check = execution.check(
    {
      capability: "provider.use",
      agentId: AGENT_A,
      providerConnectionId: CLAUDE_CONNECTION,
    },
    undefined,
  );
  expect(check.allowed).toBe(true);
  // Nothing was denied, so nothing was recorded.
  expect(recorder.records()).toEqual([]);
  expect(h.violations).toEqual([]);
});

// The runs at work (#606): what a switch to another workspace ends.

/**
 * Selects workspace B: the grant store then holds no grants of workspace A,
 * so every check for it denies, and no project of it is open.
 */
function switchAway(h: Harness): void {
  h.workspaceId = WS_B;
  h.openProject(null);
  h.grantsWorkspace = WS_B;
  h.enforcementAnswer = "store_unusable";
  h.grantsChanged();
}

/** Selects workspace A again, whose grants the store then holds. */
function switchBack(h: Harness): void {
  h.workspaceId = WS_A;
  h.openProject(PROJECT_1);
  h.grantsWorkspace = WS_A;
  h.enforcementAnswer = null;
  h.grantsChanged();
}

test("a run counts as at work in its workspace from its start on its way until its end, and a queued run does not", async () => {
  const h = new Harness({
    runs: [
      run(1, "queued"),
      run(2, "queued"),
      run(3, "queued", { agent: AGENT_B }),
    ],
  });
  const atWork = () => h.supervisor.runsAtWork(WS_A);
  expect(atWork()).toEqual([]);
  await h.answerProviders();
  // Run 1's start is on its way, run 3's waits for it, and run 2 waits for
  // its agent.
  expect(h.walk()).toEqual(["1 queued>running"]);
  expect(atWork()).toEqual([runId(1)]);
  h.ackAndStep();
  h.ackAndStep();
  expect(h.claude.calls).toHaveLength(2);
  expect(atWork()).toEqual([runId(1), runId(3)]);
  expect(h.supervisor.runsAtWork(WS_B)).toEqual([]);
  // Also while another project of the workspace, or none, is open.
  h.openProject(null);
  expect(atWork()).toEqual([runId(1), runId(3)]);

  // A run that ended here is only reported.
  h.claude.calls[1]!.resolve({ outcome: "completed" });
  await settle();
  expect(atWork()).toEqual([runId(1)]);
  h.supervisor.stop(runId(1));
  expect(atWork()).toEqual([]);
  h.supervisor.close();
  expect(atWork()).toEqual([]);
});

test("a start on its way that was stopped here is not at work, and each workspace has its own runs", async () => {
  const h = new Harness({ runs: [run(1, "queued")] });
  await h.answerProviders();
  expect(h.supervisor.runsAtWork(WS_A)).toEqual([runId(1)]);
  h.supervisor.stop(runId(1));
  expect(h.supervisor.runsAtWork(WS_A)).toEqual([]);

  const g = await runsInTwoWorkspaces();
  expect(g.supervisor.runsAtWork(WS_A)).toEqual([runId(1)]);
  expect(g.supervisor.runsAtWork(WS_B)).toEqual([runId(2)]);
  g.claude.calls[0]!.resolve({ outcome: "completed" });
  await settle();
  expect(g.supervisor.runsAtWork(WS_A)).toEqual([]);
  expect(g.supervisor.runsAtWork(WS_B)).toEqual([runId(2)]);
});

test("a run that waits for its owner's answer is not at work, and a switch does not end it, also once the answer came; it is at work while its question is being stored and once its return to running is on its way", async () => {
  const { h, questions, execution } = await askingHarness();
  const atWork = () => h.supervisor.runsAtWork(WS_A);
  const asked = follow(execution.ask(QUESTION));
  // The question may still be refused, and the run then goes on.
  expect(atWork()).toEqual([runId(1)]);
  questions.lastAsked.resolve(storedAnswer());
  await settle();
  // Its transition to awaiting_input is due, on its way, and acknowledged.
  expect(atWork()).toEqual([]);
  h.advance(STEP);
  expect(h.walk().at(-1)).toBe(`1 ${WAITING}`);
  expect(atWork()).toEqual([]);
  h.ack();
  h.advance(STEP);
  expect(h.runState(1)).toBe("awaiting_input");
  expect(atWork()).toEqual([]);

  switchAway(h);
  await settle();
  h.advance(10 * STEP);
  expect(execution.signal.aborted).toBe(false);
  expect(asked.outcome).toBeUndefined();
  expect(h.sent).toHaveLength(2);

  // The answer comes while the other workspace is selected: the run is held.
  questions.lastWait.resolve(ANSWER);
  await settle();
  h.advance(10 * STEP);
  expect(h.sent).toHaveLength(2);
  expect(execution.signal.aborted).toBe(false);
  expect(atWork()).toEqual([]);

  switchBack(h);
  expect(h.walk().at(-1)).toBe(`1 ${RESUMED}`);
  expect(atWork()).toEqual([runId(1)]);
  h.ack();
  await settle();
  expect(asked.outcome).toEqual(ANSWERED);
  expect(atWork()).toEqual([runId(1)]);
  expect(h.violations).toEqual([]);
});

test("an answered run that the unusable grant store holds is not at work: a switch does not end it, and it goes on once the store is usable for its workspace again", async () => {
  const { h, asked, execution } = await heldReturn();
  const atWork = () => h.supervisor.runsAtWork(WS_A);
  expect(atWork()).toEqual([]);
  switchAway(h);
  h.advance(10 * STEP);
  await settle();
  expect(execution.signal.aborted).toBe(false);
  expect(h.sent).toHaveLength(2);
  expect(atWork()).toEqual([]);

  // Back in workspace A, whose grants are still being read, and then held.
  switchBack(h);
  expect(h.sent).toHaveLength(2);
  expect(atWork()).toEqual([]);
  h.grantsUsable = true;
  h.grantsChanged();
  expect(h.walk().at(-1)).toBe(`1 ${RESUMED}`);
  expect(atWork()).toEqual([runId(1)]);
  h.ack();
  await settle();
  expect(asked.outcome).toEqual(ANSWERED);
  expect(h.violations).toEqual([]);
});

test("what counts as at work ends by a switch: a run with a held action at once, and a start on its way once it is acknowledged", async () => {
  const h = await started();
  h.claude.last.execution.check(
    { capability: "provider.use", agentId: AGENT_A },
    undefined,
  );
  expect(h.supervisor.runsAtWork(WS_A)).toEqual([runId(1)]);
  h.advance(STEP);
  switchAway(h);
  expect(h.claude.last.execution.signal.aborted).toBe(true);
  expect(h.supervisor.runsAtWork(WS_A)).toEqual([]);
  expect(h.walk().at(-1)).toBe(
    `1 running>failed ${HOST_RUN_REASONS.grantCheckUnavailable}`,
  );

  const g = new Harness({ runs: [run(1, "queued")], providerUseCheck: true });
  await g.answerProviders();
  expect(g.walk()).toEqual(["1 queued>running"]);
  expect(g.supervisor.runsAtWork(WS_A)).toEqual([runId(1)]);
  switchAway(g);
  g.ackAndStep();
  expect(g.claude.calls).toEqual([]);
  expect(g.walk().at(-1)).toBe(
    `1 running>failed ${HOST_RUN_REASONS.grantCheckUnavailable}`,
  );
  expect(g.supervisor.runsAtWork(WS_A)).toEqual([]);
});

const moduleFolder = path.dirname(fileURLToPath(import.meta.url));

test("no log holds an ID or a name, and the files never log with console", () => {
  expect(allLogs.length).toBeGreaterThan(10);
  const text = allLogs.join("\n");
  for (const value of [
    DEVICE_ID,
    USER_ID,
    WS_A,
    AGENT_A,
    runId(1),
    "octocat",
  ]) {
    expect(text).not.toContain(value);
  }
  expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
  for (const file of [
    "run-supervisor.ts",
    "run-executor.ts",
    "run-start-check.ts",
  ]) {
    const source = readFileSync(path.join(moduleFolder, file), "utf8");
    expect(source).not.toMatch(/\bconsole\./);
  }
});
