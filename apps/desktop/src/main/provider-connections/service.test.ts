import {
  LIMITS,
  MAX_ANSWER_LIST_ITEMS,
  PROVIDER_CONNECTION_ROUTE_ERRORS,
  PROVIDER_KINDS,
  type ProviderConnectionListResponse,
  ProviderConnectionListResponseSchema,
  type RegisterProviderConnectionResponse,
  RegisterProviderConnectionResponseSchema,
} from "@mymandev/protocol";
import { expect, test, vi } from "vitest";
import {
  type AccountStatus,
  type ConnectionStatus,
  PROVIDER_CHECK_VERDICT_VIEWS,
  PROVIDER_CONNECTION_LIMITS,
  PROVIDER_CONNECTION_STATUSES,
  PROVIDER_KIND_VIEWS,
  REGISTER_PROVIDER_CONNECTION_REFUSALS,
  REMOVE_PROVIDER_CONNECTION_REFUSALS,
  RegisterProviderConnectionResultSchema,
  RemoveProviderConnectionResultSchema,
} from "../../shared/ipc-contract.ts";
import { INVOKE_CHANNELS } from "../../shared/ipc-channels.ts";
import {
  type ClaudeFetch,
  createAnthropicClientFactory,
} from "../agents/claude-client.ts";
import {
  type ClaudeExecutorOptions,
  createClaudeExecutor,
} from "../agents/claude-executor.ts";
import {
  type CodexFetch,
  createOpenAIClientFactory,
} from "../agents/codex-client.ts";
import {
  type CodexExecutorOptions,
  createCodexExecutor,
} from "../agents/codex-executor.ts";
import type { RunExecution } from "../agents/run-executor.ts";
import {
  WORKSPACE_ACTION_FAILURES,
  type WorkspaceActionFailure,
  type WorkspaceActionResult,
  workspaceActionFailed,
  workspaceActionFailedFor,
  workspaceActionSent,
} from "../api-actions.ts";
import type {
  WorkspaceReadFailure,
  WorkspaceReadResult,
} from "../api-reads.ts";
import type { IpcFrame, IpcInvokeListener, StatusReceiver } from "../ipc.ts";
import { registerProviderConnectionIpc } from "../provider-connection-ipc.ts";
import {
  createClaudeCredentialLoader,
  createCodexCredentialLoader,
  type ProviderCredentialLoaderOptions,
} from "../provider-keys/credential.ts";
import {
  ProviderKeyError,
  type ProviderKeyErrorCode,
} from "../provider-keys/errors.ts";
import type { ProviderKeyBinding } from "../provider-keys/key-file.ts";
import type {
  ClaudeModel,
  CodexModel,
  ProviderModel,
} from "../provider-keys/models.ts";
import type { ProviderKeyCheck } from "../provider-keys/store.ts";
import { API_REQUEST_TIMEOUT_MS } from "../session/api-call.ts";
import {
  RATE_LIMITED_RETRY_MS,
  WORKSPACE_RETRY_BASE_MS,
} from "../workspace/service.ts";
import type {
  ProviderCheckEntry,
  ProviderCheckRead,
  ProviderCheckStore,
} from "./check-store.ts";
import { createClaudeKeyCheck } from "./claude-check.ts";
import { createCodexKeyCheck } from "./codex-check.ts";
import {
  type CheckProviderKey,
  createProviderKeyCheckRegistry,
  PROVIDER_CHECK_VERDICTS,
  PROVIDER_KEY_CHECK_ABORTED,
  PROVIDER_KEY_CHECK_REFUSALS,
  type ProviderKeyCheckAnswer,
  providerCheckVerdict,
  providerKeyCheckRefused,
} from "./key-check.ts";
import {
  createProviderConnectionService,
  PROVIDER_LIST_WAIT_MS,
  type ProviderConnectionAccount,
  type ProviderConnectionConnection,
  type ProviderConnectionKeys,
  providerConnectionStatus,
  type ProviderConnectionService,
  type ProviderConnectionsState,
  providerKeyStateAfterFailure,
} from "./service.ts";

// This device's AI provider connections in the main process (#32): the
// list, a status for each connection without any credential, and the
// registration and removal, one write at a time.

const DEVICE_ID = "0192f0a0-7b3c-7d4e-8f50-000000000004";
const OTHER_DEVICE_ID = "0192f0a0-7b3c-7d4e-8f50-000000000014";
const CONNECTION_1 = "0192f0a0-7b3c-7d4e-8f50-000000000101";
const CONNECTION_2 = "0192f0a0-7b3c-7d4e-8f50-000000000102";
const AT = "2026-11-24T09:00:00.000Z";
/** When a check answers, from the harness's wall clock. */
const CHECKED_AT = "2026-12-22T10:00:00.000Z";
const LOGIN = "octocat";

/** Every label of the fixtures, which no log may hold. */
const LABELS = ["Work laptop", "Personal"];

function accountStatus(
  overrides: Partial<AccountStatus> = {},
  deviceId: string = DEVICE_ID,
): AccountStatus {
  return Object.freeze({
    revision: 1,
    account: Object.freeze({
      kind: "signed_in",
      login: LOGIN,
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
  account: Object.freeze({ kind: "hidden" }),
  device: "signed_out",
});

function connection(id: string, label: string, kind = "claude") {
  return { id, kind, label, createdAt: AT };
}

/** The read's answer, parsed with the protocol's schema. */
function listOf(
  ...items: ReturnType<typeof connection>[]
): ProviderConnectionListResponse {
  return ProviderConnectionListResponseSchema.parse({
    providerConnections: items,
  });
}

const ONE = listOf(connection(CONNECTION_1, "Work laptop"));
const TWO = listOf(
  connection(CONNECTION_1, "Work laptop"),
  connection(CONNECTION_2, "Personal", "codex"),
);

function ok<T>(value: T): WorkspaceReadResult<T> {
  return { ok: true, value };
}

function failure(reason: WorkspaceReadFailure): WorkspaceReadResult<never> {
  return { ok: false, reason };
}

function registeredAnswer(
  kind: string,
  label: string,
): WorkspaceActionResult<RegisterProviderConnectionResponse> {
  return {
    ok: true,
    value: RegisterProviderConnectionResponseSchema.parse({
      providerConnection: { id: CONNECTION_2, kind, label, createdAt: AT },
    }),
  };
}

interface Timer {
  readonly callback: () => void;
  readonly delayMs: number;
  cancelled: boolean;
}

interface Write {
  readonly name: string;
  readonly params: unknown;
  readonly body: unknown;
  readonly answer: (result: WorkspaceActionResult<unknown>) => void;
  readonly fail: (error: unknown) => void;
}

class Harness {
  accountStatus: AccountStatus;
  connectionStatus: ConnectionStatus;
  clock = 0;
  readonly accountListeners = new Set<(status: AccountStatus) => void>();
  readonly resumeListeners = new Set<() => void>();
  readonly connectionListeners = new Set<(status: ConnectionStatus) => void>();
  /** The reads that wait for an answer, the oldest first. */
  readonly reads: ((
    result: WorkspaceReadResult<ProviderConnectionListResponse>,
  ) => void)[] = [];
  readNames: string[] = [];
  readonly writes: Write[] = [];
  grantReads = 0;
  readonly timers: Timer[] = [];
  readonly logs: string[] = [];
  readonly states: ProviderConnectionsState[] = [];
  readonly service: ProviderConnectionService;

  /** The wall clock that a check's time is read from. */
  wall = new Date(CHECKED_AT);

  constructor(
    status: AccountStatus = accountStatus(),
    state: ConnectionStatus["state"] = "connected",
    keys?: ProviderConnectionKeys,
    extras: {
      readonly check?: CheckProviderKey;
      readonly checks?: ProviderCheckStore;
    } = {},
  ) {
    this.accountStatus = status;
    this.connectionStatus = { state, revision: 0 } as ConnectionStatus;
    const account = {
      status: () => this.accountStatus,
      onStatusChange: (listener: (status: AccountStatus) => void) => {
        this.accountListeners.add(listener);
        return () => this.accountListeners.delete(listener);
      },
      onReadsResumed: (listener: () => void) => {
        this.resumeListeners.add(listener);
        return () => this.resumeListeners.delete(listener);
      },
      readWorkspaceData: (name: string) =>
        new Promise((resolve) => {
          this.readNames.push(name);
          this.reads.push(resolve);
        }),
      sendWorkspaceAction: (name: string, params: unknown, body?: unknown) =>
        new Promise((resolve, reject) => {
          this.writes.push({
            name,
            params,
            body,
            answer: resolve,
            fail: reject,
          });
        }),
    } as unknown as ProviderConnectionAccount;
    const client: ProviderConnectionConnection = {
      status: () => this.connectionStatus,
      onStatusChange: (listener) => {
        this.connectionListeners.add(listener);
        return () => this.connectionListeners.delete(listener);
      },
    };
    this.service = createProviderConnectionService({
      account,
      connection: client,
      ...(keys === undefined ? {} : { keys }),
      ...(extras.check === undefined ? {} : { check: extras.check }),
      ...(extras.checks === undefined ? {} : { checks: extras.checks }),
      clock: () => this.wall,
      grants: {
        ownGrantAnswered: () => {
          this.grantReads += 1;
        },
      },
      now: () => this.clock,
      scheduleTimer: (callback, delayMs) => {
        const timer: Timer = { callback, delayMs, cancelled: false };
        this.timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
      log: (message) => this.logs.push(message),
    });
    this.service.onChange((next) => this.states.push(next));
  }

  setAccount(status: AccountStatus): void {
    this.accountStatus = status;
    for (const listener of [...this.accountListeners]) {
      listener(status);
    }
  }

  setConnection(state: ConnectionStatus["state"]): void {
    this.connectionStatus = {
      state,
      revision: this.connectionStatus.revision + 1,
    } as ConnectionStatus;
    for (const listener of [...this.connectionListeners]) {
      listener(this.connectionStatus);
    }
  }

  resumeReads(): void {
    for (const listener of [...this.resumeListeners]) {
      listener();
    }
  }

  /** Answers the oldest read that waits, and lets its answer apply. */
  async answer(
    result: WorkspaceReadResult<ProviderConnectionListResponse>,
  ): Promise<void> {
    const read = this.reads.shift();
    if (read === undefined) {
      throw new Error("No read waits.");
    }
    read(result);
    await settle();
  }

  async ready(value: ProviderConnectionListResponse = ONE): Promise<void> {
    await this.answer(ok(value));
    expect(this.service.state().status).toBe("ready");
  }

  openTimers(): Timer[] {
    return this.timers.filter((timer) => !timer.cancelled);
  }

  fire(): void {
    for (const timer of this.openTimers()) {
      timer.cancelled = true;
      timer.callback();
    }
  }
}

async function settle(): Promise<void> {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve();
  }
}

test("the contract's provider connection values match the protocol's", () => {
  expect([...PROVIDER_KIND_VIEWS]).toEqual([...PROVIDER_KINDS]);
  expect(PROVIDER_CONNECTION_LIMITS).toEqual({
    connections: MAX_ANSWER_LIST_ITEMS,
    label: LIMITS.providerConnectionLabel,
  });
  // The closed list of statuses (#33, #32).
  expect([...PROVIDER_CONNECTION_STATUSES]).toEqual([
    "credential_missing",
    "model_missing",
    "not_checked",
    "accepted",
    "key_refused",
    "billing_problem",
    "model_refused",
    "check_failed",
    "unknown",
  ]);
  // Every verdict that a check can answer has a status of its own, so that
  // no two answers of the provider reach the person as one word.
  expect([...PROVIDER_CHECK_VERDICTS]).toEqual([
    "accepted",
    "key_refused",
    "billing_problem",
    "model_refused",
    "failed",
  ]);
  expect([...PROVIDER_CHECK_VERDICT_VIEWS]).toEqual([
    ...PROVIDER_CHECK_VERDICTS,
  ]);
});

test("the status comes from a closed list: the key file first, then the model, then what the provider last answered", () => {
  for (const modelMissing of [false, true]) {
    for (const check of [null, ...PROVIDER_CHECK_VERDICTS]) {
      // No key here: nothing that the provider ever said can change that.
      expect(
        providerConnectionStatus({
          listCurrent: true,
          key: "missing",
          modelMissing,
          check,
        }),
      ).toBe("credential_missing");
      expect(
        providerConnectionStatus({
          listCurrent: true,
          key: "unknown",
          modelMissing,
          check,
        }),
      ).toBe("unknown");
      for (const key of ["ready", "missing", "unknown"] as const) {
        expect(
          providerConnectionStatus({
            listCurrent: false,
            key,
            modelMissing,
            check,
          }),
        ).toBe("unknown");
      }
      // A key without its model asks for a model, whatever was checked
      // before: the check sends the model with the key.
      expect(
        providerConnectionStatus({
          listCurrent: true,
          key: "ready",
          modelMissing: true,
          check,
        }),
      ).toBe("model_missing");
    }
  }
  // A key with its model: what the last check that still applies said, and
  // `not_checked` when none does.
  expect(
    providerConnectionStatus({
      listCurrent: true,
      key: "ready",
      modelMissing: false,
      check: null,
    }),
  ).toBe("not_checked");
  for (const [verdict, status] of [
    ["accepted", "accepted"],
    ["key_refused", "key_refused"],
    ["billing_problem", "billing_problem"],
    ["model_refused", "model_refused"],
    ["failed", "check_failed"],
  ] as const) {
    expect(
      providerConnectionStatus({
        listCurrent: true,
        key: "ready",
        modelMissing: false,
        check: verdict,
      }),
      verdict,
    ).toBe(status);
  }
  // Every status of the contract is reachable, and every one but the four
  // that no check decides comes from a verdict.
  const reached = new Set(
    [null, ...PROVIDER_CHECK_VERDICTS].map((check) =>
      providerConnectionStatus({
        listCurrent: true,
        key: "ready",
        modelMissing: false,
        check,
      }),
    ),
  );
  expect([...reached].sort()).toEqual(
    [...PROVIDER_CONNECTION_STATUSES]
      .filter(
        (status) =>
          status !== "credential_missing" &&
          status !== "model_missing" &&
          status !== "unknown",
      )
      .sort(),
  );
});

test("a signed-in device reads its list at once, and each connection holds its ID, kind, label, time, and status only", async () => {
  const harness = new Harness();
  expect(harness.service.state()).toEqual({
    revision: 0,
    status: "loading",
    connections: [],
  });
  expect(harness.readNames).toEqual(["listProviderConnections"]);
  await harness.ready(TWO);
  const state = harness.service.state();
  expect(state).toEqual({
    revision: 1,
    status: "ready",
    connections: [
      {
        id: CONNECTION_1,
        kind: "claude",
        label: "Work laptop",
        createdAt: AT,
        status: "credential_missing",
        model: null,
        checkedAt: null,
      },
      {
        id: CONNECTION_2,
        kind: "codex",
        label: "Personal",
        createdAt: AT,
        status: "credential_missing",
        model: null,
        checkedAt: null,
      },
    ],
  });
  expect(Object.isFrozen(state)).toBe(true);
  expect(Object.isFrozen(state.connections)).toBe(true);
  expect(Object.isFrozen(state.connections[0])).toBe(true);
  // No device ID, user, or login reaches the state.
  const text = JSON.stringify(state);
  expect(text).not.toContain(DEVICE_ID);
  expect(text).not.toContain(LOGIN);
  expect(harness.states.at(-1)).toBe(state);
});

test("without a signed-in device nothing is read and the list is empty; a sign-in reads it, and a sign-out drops it", async () => {
  const harness = new Harness(SIGNED_OUT);
  expect(harness.service.state()).toEqual({
    revision: 0,
    status: "signed_out",
    connections: [],
  });
  expect(harness.readNames).toEqual([]);
  harness.setAccount(accountStatus());
  expect(harness.readNames).toHaveLength(1);
  await harness.ready();
  harness.setAccount(SIGNED_OUT);
  expect(harness.service.state()).toMatchObject({
    status: "signed_out",
    connections: [],
  });
  expect(harness.readNames).toHaveLength(1);
});

test("a read waits for a sign-in that runs, and another device drops the list and the answer on its way", async () => {
  const running = accountStatus({
    signIn: Object.freeze({ kind: "completing" }),
  });
  const harness = new Harness(running);
  expect(harness.readNames).toEqual([]);
  harness.setAccount(accountStatus());
  expect(harness.readNames).toHaveLength(1);
  await harness.ready(TWO);
  // Another device of another account: the list goes, and a new read goes.
  harness.setAccount(accountStatus({}, OTHER_DEVICE_ID));
  expect(harness.service.state()).toMatchObject({
    status: "loading",
    connections: [],
  });
  expect(harness.reads).toHaveLength(1);
  // An answer for the earlier device that comes late is dropped.
  harness.setAccount(accountStatus({}, DEVICE_ID));
  expect(harness.reads).toHaveLength(2);
  await harness.answer(ok(TWO));
  expect(harness.service.state().status).toBe("loading");
  await harness.answer(ok(ONE));
  expect(harness.service.state().connections).toHaveLength(1);
});

test("while the device record cannot be read, the list stays, a check on its way answers, and no other one starts, and a sign-out then drops the list", async () => {
  const check = new FakeCheck();
  check.answer = null;
  const { harness } = await readyCheckable({ check: check.check });
  const pending = harness.service.checkConnection(CONNECTION_1);
  await settle();
  const before = harness.service.state();

  harness.setAccount(accountStatus({ device: "unavailable" }));
  expect(harness.service.state()).toBe(before);
  expect(check.signals[0]?.aborted).toBe(false);
  check.release(providerCheckVerdict("accepted", MODEL));
  expect(await pending).toEqual({ outcome: "ok", verdict: "accepted" });
  // The device cannot open the key now, and it is not signed out either.
  expect(await harness.service.checkConnection(CONNECTION_1)).toEqual({
    outcome: "refused",
    reason: "failed",
    retryAfterMs: null,
  });
  expect(check.signals).toHaveLength(1);

  harness.setAccount(accountStatus());
  expect(harness.service.state()).toMatchObject({
    status: "ready",
    connections: [{ id: CONNECTION_1, status: "accepted" }],
  });
  expect(harness.reads).toEqual([]);
  harness.setAccount(accountStatus({ device: "unavailable" }));
  harness.setAccount(SIGNED_OUT);
  expect(harness.service.state()).toMatchObject({
    status: "signed_out",
    connections: [],
  });
});

test("offline, every connection is unknown, and the next connection reads the list again", async () => {
  const harness = new Harness();
  await harness.ready();
  harness.setConnection("offline");
  expect(harness.service.state()).toMatchObject({
    status: "ready",
    connections: [{ id: CONNECTION_1, status: "unknown" }],
  });
  harness.setConnection("connected");
  expect(harness.reads).toHaveLength(1);
  await harness.ready(TWO);
  expect(
    harness.service.state().connections.map((entry) => entry.status),
  ).toEqual(["credential_missing", "credential_missing"]);
});

test("a connection reached while a read is on its way sends no second read, and the first answer is shown", async () => {
  // At a launch, the device is signed in before the connection is up.
  const harness = new Harness(accountStatus(), "offline");
  expect(harness.reads).toHaveLength(1);
  harness.setConnection("connected");
  expect(harness.reads).toHaveLength(1);
  await harness.ready(TWO);
  expect(harness.readNames).toHaveLength(1);
  expect(
    harness.service.state().connections.map((entry) => entry.status),
  ).toEqual(["credential_missing", "credential_missing"]);
});

test("a failed read keeps what was read, each connection unknown, and retries with the backoff until a read succeeds", async () => {
  const harness = new Harness();
  await harness.ready();
  harness.setConnection("offline");
  harness.setConnection("connected");
  await harness.answer(failure("unavailable"));
  expect(harness.service.state()).toEqual({
    revision: expect.any(Number) as number,
    status: "unavailable",
    problem: "unavailable",
    connections: [
      {
        id: CONNECTION_1,
        kind: "claude",
        label: "Work laptop",
        createdAt: AT,
        status: "unknown",
        model: null,
        checkedAt: null,
      },
    ],
  });
  expect(harness.openTimers().map((timer) => timer.delayMs)).toEqual([
    WORKSPACE_RETRY_BASE_MS,
  ]);
  harness.fire();
  await harness.answer(failure("failed"));
  expect(harness.openTimers().map((timer) => timer.delayMs)).toEqual([
    WORKSPACE_RETRY_BASE_MS * 2,
  ]);
  harness.fire();
  await harness.ready(TWO);
  expect(harness.service.state().problem).toBeUndefined();
  expect(harness.openTimers()).toEqual([]);
  expect(harness.logs.join("\n")).toContain("(unavailable)");
});

test("after rate_limited nothing reads until the wait ended, also when a trigger comes meanwhile", async () => {
  const harness = new Harness();
  await harness.answer(failure("rate_limited"));
  expect(harness.service.state()).toMatchObject({
    status: "unavailable",
    problem: "rate_limited",
  });
  harness.clock = 1_000;
  harness.setConnection("offline");
  harness.setConnection("connected");
  expect(harness.reads).toHaveLength(0);
  expect(harness.openTimers().map((timer) => timer.delayMs)).toEqual([
    RATE_LIMITED_RETRY_MS - 1_000,
  ]);
  harness.clock = RATE_LIMITED_RETRY_MS;
  harness.fire();
  expect(harness.reads).toHaveLength(1);
  await harness.ready();
});

test("a read that the account service held back waits for the reads to go on, without a problem", async () => {
  const harness = new Harness();
  await harness.answer({ ok: false, reason: "unavailable", heldBack: true });
  expect(harness.service.state().status).toBe("loading");
  expect(harness.openTimers()).toEqual([]);
  expect(harness.reads).toHaveLength(0);
  harness.resumeReads();
  expect(harness.reads).toHaveLength(1);
  await harness.ready();
  // Without a held-back read, a resume reads nothing.
  harness.resumeReads();
  expect(harness.reads).toHaveLength(0);
});

test("a read whose answer an account action overtook waits for the reads to go on, without a problem", async () => {
  const harness = new Harness();
  await harness.answer({ ok: false, reason: "unavailable", overtaken: true });
  expect(harness.service.state().status).toBe("loading");
  expect(harness.openTimers()).toEqual([]);
  harness.resumeReads();
  await harness.ready();
  expect(harness.service.state().status).toBe("ready");
});

test("a read that was held back goes again at once when reads went on before its answer arrived", async () => {
  const harness = new Harness();
  harness.resumeReads();
  expect(harness.reads).toHaveLength(1);
  await harness.answer({ ok: false, reason: "unavailable", heldBack: true });
  expect(harness.reads).toHaveLength(1);
  // That notice counts once: held back again, the read waits for the next.
  await harness.answer({ ok: false, reason: "unavailable", heldBack: true });
  expect(harness.reads).toHaveLength(0);
  harness.resumeReads();
  await harness.ready();
  expect(harness.readNames).toHaveLength(3);

  // A read that was sent needs no other one.
  harness.setConnection("offline");
  harness.setConnection("connected");
  harness.resumeReads();
  await harness.ready(TWO);
  expect(harness.reads).toHaveLength(0);
  expect(harness.openTimers()).toEqual([]);
});

test("a registration sends the kind and the label only, as they are, and the list is read again", async () => {
  const harness = new Harness();
  await harness.ready();
  const pending = harness.service.register("codex", " Personal ");
  expect(harness.writes).toHaveLength(1);
  const [write] = harness.writes;
  expect(write?.name).toBe("registerProviderConnection");
  expect(write?.params).toEqual({});
  expect(write?.body).toEqual({ kind: "codex", label: " Personal " });
  expect(Object.keys(write?.body as object).sort()).toEqual(["kind", "label"]);
  write?.answer(registeredAnswer("codex", " Personal "));
  expect(RegisterProviderConnectionResultSchema.parse(await pending)).toEqual({
    outcome: "ok",
  });
  expect(harness.reads).toHaveLength(1);
  await harness.ready(TWO);
  expect(harness.service.state().connections).toHaveLength(2);
  // A registration revokes nothing.
  expect(harness.grantReads).toBe(0);
});

test("an answer with another kind or label is not the registration's: unknown", async () => {
  const harness = new Harness();
  await harness.ready();
  for (const [kind, label] of [
    ["claude", "Personal"],
    ["codex", "Other"],
  ] as const) {
    const pending = harness.service.register("codex", "Personal");
    harness.writes.at(-1)?.answer(registeredAnswer(kind, label));
    await expect(pending).resolves.toEqual({ outcome: "unknown" });
    await harness.answer(ok(ONE));
  }
});

test("a registration outside the protocol's rules, or without a signed-in device, is refused and never sent", async () => {
  const harness = new Harness();
  await harness.ready();
  for (const [kind, label] of [
    ["gemini", "Work"],
    ["claude", ""],
    ["claude", "   "],
    ["claude", "x".repeat(LIMITS.providerConnectionLabel + 1)],
    ["claude", "a\nb"],
    ["claude", "a\u202Eb"],
    ["claude", "a\u0000b"],
  ]) {
    await expect(
      harness.service.register(kind as string, label as string),
      JSON.stringify([kind, label]),
    ).resolves.toEqual({
      outcome: "refused",
      reason: "invalid",
      retryAfterMs: null,
    });
  }
  // 64 characters of four bytes each are within the limit.
  const longest = "\u{1F600}".repeat(LIMITS.providerConnectionLabel);
  const pending = harness.service.register("claude", longest);
  expect(harness.writes).toHaveLength(1);
  harness.writes[0]?.answer(registeredAnswer("claude", longest));
  await expect(pending).resolves.toEqual({ outcome: "ok" });
  await harness.answer(ok(ONE));

  harness.setAccount(SIGNED_OUT);
  await expect(harness.service.register("claude", "Work")).resolves.toEqual({
    outcome: "refused",
    reason: "not_signed_in",
    retryAfterMs: null,
  });
  await expect(harness.service.remove(CONNECTION_1)).resolves.toEqual({
    outcome: "refused",
    reason: "not_signed_in",
    retryAfterMs: null,
  });
  expect(harness.writes).toHaveLength(1);
});

test("one write at a time: a second registration or removal while the first waits is refused as busy and never sent", async () => {
  const harness = new Harness();
  await harness.ready(TWO);
  const first = harness.service.register("claude", "Work laptop");
  expect(harness.writes).toHaveLength(1);
  await expect(harness.service.register("claude", "Again")).resolves.toEqual({
    outcome: "refused",
    reason: "busy",
    retryAfterMs: null,
  });
  await expect(harness.service.remove(CONNECTION_1)).resolves.toEqual({
    outcome: "refused",
    reason: "busy",
    retryAfterMs: null,
  });
  expect(harness.writes).toHaveLength(1);
  harness.writes[0]?.answer(registeredAnswer("claude", "Work laptop"));
  await first;
  // Once it answered, the next write goes.
  const second = harness.service.remove(CONNECTION_2);
  expect(harness.writes).toHaveLength(2);
  harness.writes[1]?.answer({ ok: true, value: null });
  await expect(second).resolves.toEqual({ outcome: "ok" });
});

test("a removal names a connection of the list held now, reads the list and the grant records again, and the server revokes its grants", async () => {
  const harness = new Harness();
  await harness.ready(TWO);
  await expect(harness.service.remove("not-an-id")).resolves.toEqual({
    outcome: "refused",
    reason: "invalid",
    retryAfterMs: null,
  });
  await expect(
    harness.service.remove(CONNECTION_1.toUpperCase()),
  ).resolves.toMatchObject({ reason: "invalid" });
  await expect(
    harness.service.remove("0192f0a0-7b3c-7d4e-8f50-000000000999"),
  ).resolves.toEqual({
    outcome: "refused",
    reason: "not_listed",
    retryAfterMs: null,
  });
  expect(harness.writes).toEqual([]);
  const pending = harness.service.remove(CONNECTION_2);
  expect(harness.writes[0]).toMatchObject({
    name: "removeProviderConnection",
    params: { providerConnectionId: CONNECTION_2 },
    body: undefined,
  });
  harness.writes[0]?.answer({ ok: true, value: null });
  expect(RemoveProviderConnectionResultSchema.parse(await pending)).toEqual({
    outcome: "ok",
  });
  expect(harness.grantReads).toBe(1);
  expect(harness.reads).toHaveLength(1);
  await harness.ready(ONE);
  expect(harness.service.state().connections.map((entry) => entry.id)).toEqual([
    CONNECTION_1,
  ]);
});

test("a write that the account service refused without a request reads nothing again; one that may have been sent or that threw reads again", async () => {
  const harness = new Harness();
  await harness.ready(TWO);
  const unsent = harness.service.remove(CONNECTION_1);
  harness.writes[0]?.answer(workspaceActionFailed("too_soon", 1_500));
  await expect(unsent).resolves.toEqual({
    outcome: "refused",
    reason: "too_soon",
    retryAfterMs: 1_500,
  });
  expect(harness.reads).toHaveLength(0);
  expect(harness.grantReads).toBe(0);

  const sent = harness.service.remove(CONNECTION_1);
  harness.writes[1]?.answer(
    workspaceActionSent(workspaceActionFailed("unavailable")),
  );
  await expect(sent).resolves.toMatchObject({ reason: "unavailable" });
  expect(harness.reads).toHaveLength(1);
  expect(harness.grantReads).toBe(1);
  await harness.answer(ok(TWO));

  const thrown = harness.service.register("claude", "Work laptop");
  harness.writes[2]?.fail(new Error("broken"));
  await expect(thrown).resolves.toEqual({ outcome: "unknown" });
  expect(harness.reads).toHaveLength(1);
  await harness.answer(ok(TWO));
  // The next write goes after a thrown one.
  void harness.service.register("claude", "Work laptop");
  expect(harness.writes).toHaveLength(4);
});

test("a removal that threw reads the grant records again exactly once, and the list again", async () => {
  const harness = new Harness();
  await harness.ready(TWO);
  const pending = harness.service.remove(CONNECTION_1);
  harness.writes[0]?.fail(new Error("broken"));
  await expect(pending).resolves.toEqual({ outcome: "unknown" });
  expect(harness.grantReads).toBe(1);
  expect(harness.reads).toHaveLength(1);
  await harness.ready(ONE);
  expect(harness.grantReads).toBe(1);
});

test("a write that may have reached the API while a read is on its way drops that stale answer and reads exactly once more", async () => {
  const harness = new Harness();
  expect(harness.reads).toHaveLength(1);
  const pending = harness.service.register("codex", "Personal");
  harness.writes[0]?.answer(registeredAnswer("codex", "Personal"));
  await expect(pending).resolves.toEqual({ outcome: "ok" });
  // The read on its way may predate the new connection.
  await harness.answer(ok(ONE));
  expect(harness.service.state()).toMatchObject({
    status: "loading",
    connections: [],
  });
  expect(harness.reads).toHaveLength(1);
  await harness.ready(TWO);
  expect(harness.service.state().connections).toHaveLength(2);
  expect(harness.readNames).toHaveLength(2);
  expect(harness.reads).toHaveLength(0);
});

test("a rate_limited answer of a read that a write dropped is shown, and the next read goes once its wait ended", async () => {
  const harness = new Harness();
  const pending = harness.service.register("codex", "Personal");
  harness.writes[0]?.answer(registeredAnswer("codex", "Personal"));
  await pending;
  await harness.answer(failure("rate_limited"));
  expect(harness.service.state()).toMatchObject({
    status: "unavailable",
    problem: "rate_limited",
  });
  expect(harness.reads).toHaveLength(0);
  expect(harness.openTimers().map((timer) => timer.delayMs)).toEqual([
    RATE_LIMITED_RETRY_MS,
  ]);
  harness.clock = RATE_LIMITED_RETRY_MS;
  harness.fire();
  expect(harness.reads).toHaveLength(1);
  await harness.ready(TWO);
  expect(harness.service.state().problem).toBeUndefined();
});

test("a switch to another device while a write waits sends no extra read for the new device when the write answers", async () => {
  const harness = new Harness();
  await harness.ready(TWO);
  const pending = harness.service.remove(CONNECTION_1);
  harness.setAccount(accountStatus({}, OTHER_DEVICE_ID));
  // The new device's own read.
  expect(harness.reads).toHaveLength(1);
  harness.writes[0]?.answer({ ok: true, value: null });
  await pending;
  expect(harness.reads).toHaveLength(1);
  // Its answer counts: no read for the new device was asked for meanwhile.
  await harness.ready(ONE);
  expect(harness.service.state().connections).toHaveLength(1);
  expect(harness.reads).toHaveLength(0);
  expect(harness.readNames).toHaveLength(2);
});

test("a connection reached while a sign-in runs sends no read until the sign-in ends", async () => {
  const harness = new Harness();
  await harness.ready();
  harness.setAccount(
    accountStatus({ signIn: Object.freeze({ kind: "completing" }) }),
  );
  harness.setConnection("offline");
  harness.setConnection("connected");
  expect(harness.reads).toHaveLength(0);
  harness.setAccount(accountStatus());
  expect(harness.reads).toHaveLength(1);
  await harness.ready(TWO);
  expect(harness.readNames).toHaveLength(2);
});

test("every failure of a write maps to a fixed refusal of the contract, with a wait only for too_soon and rate_limited", async () => {
  const expectedRegister: Record<WorkspaceActionFailure, string> = {
    invalid: "invalid",
    too_soon: "too_soon",
    not_signed_in: "not_signed_in",
    unavailable: "unavailable",
    forbidden: "failed",
    not_found: "failed",
    conflict: "failed",
    already_member: "failed",
    invitation_invalid: "failed",
    join_requests_closed: "failed",
    workspace_not_found: "failed",
    device_too_new: "failed",
    unclaimed_limit: "failed",
    project_limit: "failed",
    repository_limit: "failed",
    grant_limit: "failed",
    provider_connection_limit: "provider_connection_limit",
    rate_limited: "rate_limited",
    unknown: "unknown",
    failed: "failed",
  };
  const expectedRemove: Record<WorkspaceActionFailure, string> = {
    ...expectedRegister,
    not_found: "not_found",
    conflict: "conflict",
    provider_connection_limit: "failed",
  };
  const harness = new Harness();
  await harness.ready(TWO);
  for (const reason of WORKSPACE_ACTION_FAILURES) {
    const waits = reason === "too_soon" || reason === "rate_limited";
    const result = waits
      ? workspaceActionFailed(reason, 2_000)
      : workspaceActionFailed(reason);
    for (const [call, expected, refusals, schema] of [
      [
        () => harness.service.register("claude", "Work laptop"),
        expectedRegister,
        REGISTER_PROVIDER_CONNECTION_REFUSALS,
        RegisterProviderConnectionResultSchema,
      ],
      [
        () => harness.service.remove(CONNECTION_1),
        expectedRemove,
        REMOVE_PROVIDER_CONNECTION_REFUSALS,
        RemoveProviderConnectionResultSchema,
      ],
    ] as const) {
      const pending = call();
      harness.writes.at(-1)?.answer(result);
      const answer = schema.parse(await pending);
      const outcome = expected[reason];
      expect(answer, reason).toEqual(
        outcome === "unknown"
          ? { outcome: "unknown" }
          : {
              outcome: "refused",
              reason: outcome,
              retryAfterMs: waits ? 2_000 : null,
            },
      );
      if (answer.outcome === "refused") {
        expect((refusals as readonly string[]).includes(answer.reason)).toBe(
          true,
        );
      }
    }
  }
});

test("every code of the two routes maps to its own refusal, and rate_limited carries the server's Retry-After", async () => {
  const harness = new Harness();
  await harness.ready(TWO);
  const common: Record<string, unknown> = {
    bad_request: { outcome: "refused", reason: "failed", retryAfterMs: null },
    unauthorized: {
      outcome: "refused",
      reason: "not_signed_in",
      retryAfterMs: null,
    },
    rate_limited: {
      outcome: "refused",
      reason: "rate_limited",
      retryAfterMs: 90_000,
    },
    internal_error: { outcome: "unknown" },
  };
  for (const name of [
    "registerProviderConnection",
    "removeProviderConnection",
  ] as const) {
    for (const code of PROVIDER_CONNECTION_ROUTE_ERRORS[name]) {
      const pending =
        name === "registerProviderConnection"
          ? harness.service.register("claude", "Work laptop")
          : harness.service.remove(CONNECTION_1);
      harness.writes.at(-1)?.answer(
        workspaceActionSent(
          workspaceActionFailedFor({
            ok: false,
            reason: "refused",
            code,
            retryAfterSeconds: 90,
          }),
        ),
      );
      const label = `${name} ${code}`;
      expect(await pending, label).toEqual(
        common[code] ?? {
          // `provider_connection_limit`, `not_found`, and `conflict` keep
          // their own code, without a wait.
          outcome: "refused",
          reason: code,
          retryAfterMs: null,
        },
      );
      await harness.answer(ok(TWO));
    }
  }
});

test("an answer after a sign-out reads nothing for the device that left, and nothing is published after close", async () => {
  const harness = new Harness();
  await harness.ready(TWO);
  const pending = harness.service.register("claude", "Work laptop");
  harness.setAccount(SIGNED_OUT);
  harness.writes[0]?.answer(registeredAnswer("claude", "Work laptop"));
  await pending;
  expect(harness.reads).toHaveLength(0);
  expect(harness.service.state().status).toBe("signed_out");
  harness.service.close();
  const count = harness.states.length;
  harness.setAccount(accountStatus());
  harness.setConnection("offline");
  expect(harness.states).toHaveLength(count);
  expect(harness.accountListeners.size).toBe(0);
  expect(harness.connectionListeners.size).toBe(0);
  expect(harness.resumeListeners.size).toBe(0);
  await expect(harness.service.register("claude", "Work")).resolves.toEqual({
    outcome: "refused",
    reason: "unavailable",
    retryAfterMs: null,
  });
});

test("the logs are fixed text: no label, connection ID, device ID, or login", async () => {
  const harness = new Harness();
  await harness.answer(failure("failed"));
  harness.fire();
  await harness.ready(TWO);
  const pending = harness.service.remove(CONNECTION_1);
  harness.writes[0]?.fail(new Error(`boom ${CONNECTION_1}`));
  await pending;
  await harness.answer(ok(TWO));
  expect(harness.logs.length).toBeGreaterThan(0);
  const text = harness.logs.join("\n");
  for (const value of [
    ...LABELS,
    CONNECTION_1,
    CONNECTION_2,
    DEVICE_ID,
    LOGIN,
  ]) {
    expect(text).not.toContain(value);
  }
});

// ---- Provider keys (#33) ---------------------------------------------------

/** An obvious fake key that no state, result, or log may hold. */
const SENTINEL_KEY = "FAKE-PROVIDER-KEY-SENTINEL-0123456789";

/** The model chosen with a Claude connection's key in these tests (#30). */
const MODEL: ClaudeModel = "claude-sonnet-5-5";

/** The model chosen with a Codex connection's key in these tests (#31). */
const CODEX_MODEL: CodexModel = "gpt-6.2-sol";

/**
 * A provider key store in memory with the binding rules of the real one:
 * each file is bound to a device and a connection, and a check of another
 * device is refused. A test can make the next call of a kind fail, or hold
 * it until it releases it.
 */
class FakeKeys implements ProviderConnectionKeys {
  /**
   * The files, with the model stored next to the key; a file set without
   * `model` holds none, as one of the format before models.
   */
  readonly files = new Map<
    string,
    { deviceId: string; key: string; model?: string | null }
  >();
  readonly calls: string[] = [];
  readonly failures: Partial<
    Record<"save" | "setModel" | "check" | "remove", ProviderKeyErrorCode>
  > = {};
  /** Calls of these kinds wait until `release` runs. */
  readonly held = new Set<"save" | "setModel" | "check" | "remove">();
  readonly waiting: (() => void)[] = [];

  private async gate(
    kind: "save" | "setModel" | "check" | "remove",
  ): Promise<void> {
    if (this.held.has(kind)) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    const code = this.failures[kind];
    if (code !== undefined) {
      throw new ProviderKeyError(code);
    }
  }

  release(): void {
    for (const resolve of this.waiting.splice(0)) {
      resolve();
    }
  }

  readonly save = async (
    binding: ProviderKeyBinding,
    key: string,
    model: ProviderModel | null,
  ): Promise<void> => {
    this.calls.push(`save:${binding.providerConnectionId}:${String(model)}`);
    await this.gate("save");
    this.files.set(binding.providerConnectionId, {
      deviceId: binding.deviceId,
      key,
      model,
    });
  };

  readonly setModel = async (
    binding: ProviderKeyBinding,
    model: ProviderModel,
  ): Promise<void> => {
    this.calls.push(`setModel:${binding.providerConnectionId}:${model}`);
    await this.gate("setModel");
    const file = this.files.get(binding.providerConnectionId);
    if (file === undefined) {
      throw new ProviderKeyError("missing");
    }
    if (file.deviceId !== binding.deviceId) {
      throw new ProviderKeyError("bound_elsewhere");
    }
    this.files.set(binding.providerConnectionId, { ...file, model });
  };

  readonly check = async (
    binding: ProviderKeyBinding,
  ): Promise<ProviderKeyCheck> => {
    this.calls.push(`check:${binding.providerConnectionId}`);
    await this.gate("check");
    const file = this.files.get(binding.providerConnectionId);
    if (file === undefined) {
      return { key: "missing" };
    }
    if (file.deviceId !== binding.deviceId) {
      throw new ProviderKeyError("bound_elsewhere");
    }
    return { key: "ready", model: file.model ?? null };
  };

  readonly remove = async (providerConnectionId: string): Promise<void> => {
    this.calls.push(`remove:${providerConnectionId}`);
    await this.gate("remove");
    this.files.delete(providerConnectionId);
  };

  /** Names in `calls` only the files that it deletes, as `remove` does. */
  readonly removeUnlisted = async (
    listed: readonly string[],
  ): Promise<void> => {
    for (const id of [...this.files.keys()]) {
      if (!listed.includes(id)) {
        await this.remove(id);
      }
    }
  };
}

function statuses(harness: Harness): string[] {
  return harness.service.state().connections.map((entry) => entry.status);
}

/** Everything of the service that could reach the renderer or a log. */
function exposed(harness: Harness, ...results: unknown[]): string {
  return JSON.stringify([
    harness.service.state(),
    harness.states,
    harness.logs,
    results,
  ]);
}

test("the key state after a failed check: corrupt and bound elsewhere are missing, every other failure unknown", () => {
  expect(providerKeyStateAfterFailure(new ProviderKeyError("corrupt"))).toBe(
    "missing",
  );
  expect(
    providerKeyStateAfterFailure(new ProviderKeyError("bound_elsewhere")),
  ).toBe("missing");
  for (const code of [
    "unreadable",
    "read_failed",
    "folder_unavailable",
    "newer_format",
  ] as const) {
    expect(providerKeyStateAfterFailure(new ProviderKeyError(code))).toBe(
      "unknown",
    );
  }
  expect(providerKeyStateAfterFailure(new Error("other"))).toBe("unknown");
});

test("each listed connection is unknown until its key is checked, then credential_missing or not_checked; offline every one is unknown", async () => {
  const keys = new FakeKeys();
  keys.files.set(CONNECTION_2, {
    deviceId: DEVICE_ID,
    key: SENTINEL_KEY,
    model: CODEX_MODEL,
  });
  keys.held.add("check");
  const harness = new Harness(accountStatus(), "connected", keys);
  await harness.answer(ok(TWO));
  expect(statuses(harness)).toEqual(["unknown", "unknown"]);
  expect(keys.calls).toEqual([
    `check:${CONNECTION_1}`,
    `check:${CONNECTION_2}`,
  ]);
  keys.held.clear();
  keys.release();
  await settle();
  expect(statuses(harness)).toEqual(["credential_missing", "not_checked"]);

  // Another list read checks no key again.
  harness.setConnection("offline");
  expect(statuses(harness)).toEqual(["unknown", "unknown"]);
  harness.setConnection("connected");
  await harness.ready(TWO);
  expect(statuses(harness)).toEqual(["credential_missing", "not_checked"]);
  expect(keys.calls).toHaveLength(2);
  expect(exposed(harness)).not.toContain(SENTINEL_KEY);
});

test("a key that cannot be checked is unknown; a damaged one or one bound to another device is credential_missing", async () => {
  const keys = new FakeKeys();
  keys.failures.check = "unreadable";
  const harness = new Harness(accountStatus(), "connected", keys);
  await harness.ready(ONE);
  await settle();
  expect(statuses(harness)).toEqual(["unknown"]);
  expect(harness.logs).toContain(
    "A provider key could not be checked (unreadable).",
  );

  const corrupt = new FakeKeys();
  corrupt.failures.check = "corrupt";
  const second = new Harness(accountStatus(), "connected", corrupt);
  await second.ready(ONE);
  await settle();
  expect(statuses(second)).toEqual(["credential_missing"]);

  const elsewhere = new FakeKeys();
  elsewhere.files.set(CONNECTION_1, {
    deviceId: OTHER_DEVICE_ID,
    key: SENTINEL_KEY,
  });
  const third = new Harness(accountStatus(), "connected", elsewhere);
  await third.ready(ONE);
  await settle();
  expect(statuses(third)).toEqual(["credential_missing"]);
});

test("a key whose check failed for a passing reason is checked again with the next list read that succeeds, and a key that was checked is not", async () => {
  for (const code of ["read_failed", "folder_unavailable"] as const) {
    const keys = new FakeKeys();
    keys.files.set(CONNECTION_1, {
      deviceId: DEVICE_ID,
      key: SENTINEL_KEY,
      model: MODEL,
    });
    keys.failures.check = code;
    const harness = new Harness(accountStatus(), "connected", keys);
    const checks = () =>
      keys.calls.filter((call) => call === `check:${CONNECTION_1}`).length;
    const readAgain = async (
      result: WorkspaceReadResult<ProviderConnectionListResponse>,
    ) => {
      harness.setConnection("offline");
      harness.setConnection("connected");
      await harness.answer(result);
      await settle();
    };
    await harness.ready(ONE);
    await settle();
    expect(statuses(harness), code).toEqual(["unknown"]);
    // It fails for as long as the reason lasts, however often that is.
    for (const count of [2, 3, 4]) {
      await readAgain(ok(ONE));
      expect(statuses(harness), code).toEqual(["unknown"]);
      expect(checks(), code).toBe(count);
    }
    // A list read that fails checks nothing.
    keys.failures.check = undefined;
    await readAgain(failure("unavailable"));
    expect(checks(), code).toBe(4);

    await readAgain(ok(ONE));
    expect(statuses(harness), code).toEqual(["not_checked"]);
    expect(checks(), code).toBe(5);
    await readAgain(ok(ONE));
    expect(checks(), code).toBe(5);
  }
});

test("a check that failed when the system may have been asked to decrypt the key is made again with the next list read, and then no more, so that a refused system prompt does not come back with every reconnect; a new key has its own repetition", async () => {
  for (const code of ["unreadable", "newer_format"] as const) {
    const keys = new FakeKeys();
    keys.files.set(CONNECTION_1, {
      deviceId: DEVICE_ID,
      key: SENTINEL_KEY,
      model: MODEL,
    });
    keys.failures.check = code;
    const harness = new Harness(accountStatus(), "connected", keys);
    const checks = () =>
      keys.calls.filter((call) => call === `check:${CONNECTION_1}`).length;
    const readListAgain = async (times: number, expected: number) => {
      for (let read = 0; read < times; read += 1) {
        harness.setConnection("offline");
        harness.setConnection("connected");
        await harness.ready(ONE);
        await settle();
        expect(statuses(harness), code).toEqual(["unknown"]);
        expect(checks(), code).toBe(expected);
      }
    };
    await harness.ready(ONE);
    await settle();
    expect(checks(), code).toBe(1);
    await readListAgain(4, 2);

    // The failures of the old key do not count for one that the person
    // enters: its check is repeated once as well.
    await harness.service.saveKey(CONNECTION_1, SENTINEL_KEY, MODEL);
    await settle();
    expect(checks(), code).toBe(3);
    await readListAgain(3, 4);

    // A key whose check succeeds has its status at once.
    keys.failures.check = undefined;
    await harness.service.saveKey(CONNECTION_1, SENTINEL_KEY, MODEL);
    await settle();
    expect(statuses(harness), code).toEqual(["not_checked"]);
  }

  // When the repeated check opens the key, the status follows.
  const keys = new FakeKeys();
  keys.files.set(CONNECTION_1, {
    deviceId: DEVICE_ID,
    key: SENTINEL_KEY,
    model: MODEL,
  });
  keys.failures.check = "unreadable";
  const harness = new Harness(accountStatus(), "connected", keys);
  await harness.ready(ONE);
  await settle();
  expect(statuses(harness)).toEqual(["unknown"]);
  keys.failures.check = undefined;
  harness.setConnection("offline");
  harness.setConnection("connected");
  await harness.ready(ONE);
  await settle();
  expect(statuses(harness)).toEqual(["not_checked"]);
});

test("a key is stored once, bound to this device and the connection, and the connection becomes not_checked; removing it makes it credential_missing", async () => {
  const keys = new FakeKeys();
  const harness = new Harness(accountStatus(), "connected", keys);
  await harness.ready(TWO);
  await settle();
  expect(statuses(harness)).toEqual([
    "credential_missing",
    "credential_missing",
  ]);

  const saved = await harness.service.saveKey(
    CONNECTION_1,
    SENTINEL_KEY,
    MODEL,
  );
  expect(saved).toEqual({ outcome: "ok" });
  expect(keys.files.get(CONNECTION_1)).toEqual({
    deviceId: DEVICE_ID,
    key: SENTINEL_KEY,
    model: MODEL,
  });
  await settle();
  expect(statuses(harness)).toEqual(["not_checked", "credential_missing"]);
  // Nothing was sent to the server.
  expect(harness.writes).toEqual([]);

  const removed = await harness.service.removeKey(CONNECTION_1);
  expect(removed).toEqual({ outcome: "ok" });
  await settle();
  expect(keys.files.has(CONNECTION_1)).toBe(false);
  expect(statuses(harness)).toEqual([
    "credential_missing",
    "credential_missing",
  ]);
  // Removing a key that is not there is fine.
  expect(await harness.service.removeKey(CONNECTION_2)).toEqual({
    outcome: "ok",
  });
  expect(harness.writes).toEqual([]);
  expect(exposed(harness, saved, removed)).not.toContain(SENTINEL_KEY);
});

test("a key of the wrong shape, an invalid or unlisted connection, or no signed-in device is refused before the store is asked", async () => {
  const keys = new FakeKeys();
  const harness = new Harness(accountStatus(), "connected", keys);
  await harness.ready(ONE);
  await settle();
  keys.calls.length = 0;
  const results: unknown[] = [];
  for (const key of [
    "",
    ` ${SENTINEL_KEY}`,
    `${SENTINEL_KEY}\n`,
    `${SENTINEL_KEY}\u200b`,
    "k".repeat(513),
  ]) {
    const result = await harness.service.saveKey(CONNECTION_1, key, MODEL);
    results.push(result);
    expect(result).toEqual({
      outcome: "refused",
      reason: "invalid",
      retryAfterMs: null,
    });
  }
  for (const id of ["not-an-id", CONNECTION_1.toUpperCase()]) {
    expect(
      await harness.service.saveKey(id, SENTINEL_KEY, MODEL),
    ).toMatchObject({
      reason: "invalid",
    });
    expect(await harness.service.removeKey(id)).toMatchObject({
      reason: "invalid",
    });
  }
  expect(
    await harness.service.saveKey(CONNECTION_2, SENTINEL_KEY, null),
  ).toEqual({
    outcome: "refused",
    reason: "not_listed",
    retryAfterMs: null,
  });
  expect(await harness.service.removeKey(CONNECTION_2)).toMatchObject({
    reason: "not_listed",
  });
  harness.setAccount(SIGNED_OUT);
  expect(
    await harness.service.saveKey(CONNECTION_1, SENTINEL_KEY, MODEL),
  ).toEqual({
    outcome: "refused",
    reason: "not_signed_in",
    retryAfterMs: null,
  });
  expect(await harness.service.removeKey(CONNECTION_1)).toMatchObject({
    reason: "not_signed_in",
  });
  expect(keys.calls).toEqual([]);

  // Without a key store nothing can be stored.
  const bare = new Harness();
  await bare.ready(ONE);
  expect(statuses(bare)).toEqual(["credential_missing"]);
  expect(
    await bare.service.saveKey(CONNECTION_1, SENTINEL_KEY, MODEL),
  ).toMatchObject({
    reason: "failed",
  });
  expect(exposed(harness, results)).not.toContain(SENTINEL_KEY);
});

test("a store that cannot protect or write the key refuses it with a fixed reason, logged by its code only", async () => {
  const keys = new FakeKeys();
  const harness = new Harness(accountStatus(), "connected", keys);
  await harness.ready(ONE);
  await settle();
  const results: unknown[] = [];
  for (const [code, reason] of [
    ["system_protection_unavailable", "protection_unavailable"],
    ["invalid_key", "invalid"],
    ["write_failed", "failed"],
    ["folder_unavailable", "failed"],
  ] as const) {
    keys.failures.save = code;
    const result = await harness.service.saveKey(
      CONNECTION_1,
      SENTINEL_KEY,
      MODEL,
    );
    results.push(result);
    expect(result).toEqual({ outcome: "refused", reason, retryAfterMs: null });
    expect(harness.logs.at(-1)).toBe(
      `A provider key was not stored (${code}).`,
    );
  }
  keys.failures.save = undefined;
  keys.failures.remove = "delete_failed";
  expect(await harness.service.removeKey(CONNECTION_1)).toEqual({
    outcome: "refused",
    reason: "failed",
    retryAfterMs: null,
  });
  expect(harness.logs.at(-1)).toBe(
    "A provider key could not be deleted (delete_failed).",
  );
  expect(keys.files.size).toBe(0);
  expect(exposed(harness, results)).not.toContain(SENTINEL_KEY);
});

test("a key stored while the device signs out stays bound to it (D4), and is not_checked once the same device signs in again", async () => {
  const keys = new FakeKeys();
  const harness = new Harness(accountStatus(), "connected", keys);
  await harness.ready(ONE);
  await settle();
  keys.held.add("save");
  const pending = harness.service.saveKey(CONNECTION_1, SENTINEL_KEY, MODEL);
  await settle();
  harness.setAccount(SIGNED_OUT);
  keys.held.clear();
  keys.release();
  expect(await pending).toEqual({ outcome: "ok" });
  expect(keys.files.get(CONNECTION_1)).toEqual({
    deviceId: DEVICE_ID,
    key: SENTINEL_KEY,
    model: MODEL,
  });
  expect(keys.calls.filter((call) => call.startsWith("remove:"))).toEqual([]);
  expect(harness.service.state().status).toBe("signed_out");

  // The same device signs in again: the key is still there and ready.
  harness.setAccount(accountStatus());
  await harness.ready(ONE);
  await settle();
  expect(statuses(harness)).toEqual(["not_checked"]);
  expect(exposed(harness)).not.toContain(SENTINEL_KEY);
});

test("a key stored while another device signs in, or while the device key is deleted, is deleted again and refused", async () => {
  const ended = [
    // Another device at once.
    [accountStatus({}, OTHER_DEVICE_ID)],
    // A sign-out, then another device.
    [SIGNED_OUT, accountStatus({}, OTHER_DEVICE_ID)],
    // The device key is deleted: a revocation, a confirmed removal, a lost
    // key, and "This is not me" (no device record any more).
    [
      accountStatus({
        account: Object.freeze({ kind: "hidden" }),
        device: "revoked",
      }),
    ],
    [
      accountStatus({
        account: Object.freeze({ kind: "hidden" }),
        device: "removed",
      }),
    ],
    [
      accountStatus({
        account: Object.freeze({ kind: "hidden" }),
        device: "key_lost",
      }),
    ],
    [
      accountStatus({
        account: Object.freeze({ kind: "signed_out" }),
        device: "signed_out",
      }),
    ],
  ] as unknown as AccountStatus[][];
  for (const statusesMeanwhile of ended) {
    const keys = new FakeKeys();
    const harness = new Harness(accountStatus(), "connected", keys);
    await harness.ready(ONE);
    await settle();
    keys.held.add("save");
    const pending = harness.service.saveKey(CONNECTION_1, SENTINEL_KEY, MODEL);
    await settle();
    for (const status of statusesMeanwhile) {
      harness.setAccount(status);
    }
    keys.held.clear();
    keys.release();
    expect(await pending).toEqual({
      outcome: "refused",
      reason: "not_signed_in",
      retryAfterMs: null,
    });
    expect(keys.files.size).toBe(0);
    expect(keys.calls).toContain(`remove:${CONNECTION_1}`);
    expect(exposed(harness)).not.toContain(SENTINEL_KEY);
  }
});

test("after the server confirmed a removal no key is stored or deleted for that connection, although the list still holds it", async () => {
  const keys = new FakeKeys();
  const harness = new Harness(accountStatus(), "connected", keys);
  await harness.ready(TWO);
  await settle();
  const removal = harness.service.remove(CONNECTION_1);
  harness.writes.at(-1)?.answer({ ok: true, value: null });
  expect(await removal).toEqual({ outcome: "ok" });
  // The list read after the removal has not answered yet.
  expect(harness.reads).toHaveLength(1);
  expect(harness.service.state().connections.map((entry) => entry.id)).toEqual([
    CONNECTION_1,
    CONNECTION_2,
  ]);
  keys.calls.length = 0;
  const saved = await harness.service.saveKey(
    CONNECTION_1,
    SENTINEL_KEY,
    MODEL,
  );
  expect(saved).toEqual({
    outcome: "refused",
    reason: "not_listed",
    retryAfterMs: null,
  });
  expect(await harness.service.removeKey(CONNECTION_1)).toEqual({
    outcome: "refused",
    reason: "not_listed",
    retryAfterMs: null,
  });
  expect(keys.calls).toEqual([]);
  expect(keys.files.has(CONNECTION_1)).toBe(false);
  // Another connection is not affected.
  expect(
    await harness.service.saveKey(CONNECTION_2, SENTINEL_KEY, CODEX_MODEL),
  ).toEqual({
    outcome: "ok",
  });

  // The list read answers without it: still refused.
  await harness.ready(listOf(connection(CONNECTION_2, "Personal")));
  expect(
    await harness.service.saveKey(CONNECTION_1, SENTINEL_KEY, MODEL),
  ).toEqual({
    outcome: "refused",
    reason: "not_listed",
    retryAfterMs: null,
  });
  expect(keys.files.has(CONNECTION_1)).toBe(false);
  expect(exposed(harness, saved)).not.toContain(SENTINEL_KEY);
});

test("a key action that comes while a removal waits for the server or deletes its key file is refused and never reaches the store", async () => {
  const keys = new FakeKeys();
  const harness = new Harness(accountStatus(), "connected", keys);
  await harness.ready(TWO);
  await settle();
  keys.calls.length = 0;
  keys.held.add("remove");
  const removal = harness.service.remove(CONNECTION_1);
  // The server has not answered: busy, for this connection and any other.
  for (const id of [CONNECTION_1, CONNECTION_2]) {
    expect(await harness.service.saveKey(id, SENTINEL_KEY, MODEL)).toEqual({
      outcome: "refused",
      reason: "busy",
      retryAfterMs: null,
    });
  }
  harness.writes.at(-1)?.answer({ ok: true, value: null });
  await settle();
  // The removal's key deletion is held: a key for the removed connection
  // would be queued right behind it.
  expect(keys.calls).toEqual([`remove:${CONNECTION_1}`]);
  expect(
    await harness.service.saveKey(CONNECTION_1, SENTINEL_KEY, MODEL),
  ).toEqual({
    outcome: "refused",
    reason: "not_listed",
    retryAfterMs: null,
  });
  expect(
    await harness.service.saveKey(CONNECTION_2, SENTINEL_KEY, null),
  ).toEqual({
    outcome: "refused",
    reason: "busy",
    retryAfterMs: null,
  });
  expect(await harness.service.removeKey(CONNECTION_2)).toEqual({
    outcome: "refused",
    reason: "busy",
    retryAfterMs: null,
  });
  keys.held.clear();
  keys.release();
  expect(await removal).toEqual({ outcome: "ok" });
  expect(keys.calls).toEqual([`remove:${CONNECTION_1}`]);
  expect(keys.files.size).toBe(0);
  // Once the removal ended, a key action for another connection goes.
  expect(
    await harness.service.saveKey(CONNECTION_2, SENTINEL_KEY, CODEX_MODEL),
  ).toEqual({
    outcome: "ok",
  });
});

test("one key action at a time, and none while a registration or a removal waits: each is refused as busy and never reaches the store", async () => {
  const keys = new FakeKeys();
  const harness = new Harness(accountStatus(), "connected", keys);
  await harness.ready(TWO);
  await settle();
  keys.calls.length = 0;
  const busy = { outcome: "refused", reason: "busy", retryAfterMs: null };

  // A key action runs.
  keys.held.add("save");
  const first = harness.service.saveKey(CONNECTION_1, SENTINEL_KEY, MODEL);
  await settle();
  expect(
    await harness.service.saveKey(CONNECTION_1, SENTINEL_KEY, MODEL),
  ).toEqual(busy);
  expect(
    await harness.service.saveKey(CONNECTION_2, SENTINEL_KEY, null),
  ).toEqual(busy);
  expect(await harness.service.removeKey(CONNECTION_1)).toEqual(busy);
  expect(keys.calls).toEqual([`save:${CONNECTION_1}:${MODEL}`]);
  keys.held.clear();
  keys.release();
  expect(await first).toEqual({ outcome: "ok" });
  await settle();

  // A key deletion runs.
  keys.calls.length = 0;
  keys.held.add("remove");
  const deleting = harness.service.removeKey(CONNECTION_1);
  await settle();
  expect(
    await harness.service.saveKey(CONNECTION_2, SENTINEL_KEY, null),
  ).toEqual(busy);
  expect(await harness.service.removeKey(CONNECTION_2)).toEqual(busy);
  keys.held.clear();
  keys.release();
  expect(await deleting).toEqual({ outcome: "ok" });
  await settle();
  expect(keys.calls.filter((call) => !call.startsWith("check:"))).toEqual([
    `remove:${CONNECTION_1}`,
  ]);

  // A registration waits for the server.
  keys.calls.length = 0;
  const registration = harness.service.register("claude", "Third");
  expect(
    await harness.service.saveKey(CONNECTION_1, SENTINEL_KEY, MODEL),
  ).toEqual(busy);
  expect(await harness.service.removeKey(CONNECTION_1)).toEqual(busy);
  harness.writes.at(-1)?.answer(registeredAnswer("claude", "Third"));
  await registration;
  expect(keys.calls).toEqual([]);

  // Once nothing runs, a key action goes.
  expect(
    await harness.service.saveKey(CONNECTION_1, SENTINEL_KEY, MODEL),
  ).toEqual({
    outcome: "ok",
  });
  expect(keys.files.get(CONNECTION_1)?.deviceId).toBe(DEVICE_ID);
});

test("a removal deletes the key file only after the server confirmed it; a refusal, an unknown answer, or a sign-out keeps it", async () => {
  const keys = new FakeKeys();
  const harness = new Harness(accountStatus(), "connected", keys);
  await harness.ready(TWO);
  await settle();
  await harness.service.saveKey(CONNECTION_1, SENTINEL_KEY, MODEL);
  await harness.service.saveKey(CONNECTION_2, SENTINEL_KEY, CODEX_MODEL);
  keys.calls.length = 0;

  // Refused by the server, or not known: the key stays.
  for (const answer of [
    workspaceActionSent(workspaceActionFailed("not_found")),
    workspaceActionSent(workspaceActionFailed("conflict")),
    workspaceActionSent(workspaceActionFailed("rate_limited", 5_000)),
    workspaceActionSent(workspaceActionFailed("unavailable")),
    workspaceActionFailed("not_signed_in"),
  ]) {
    const pending = harness.service.remove(CONNECTION_1);
    harness.writes.at(-1)?.answer(answer);
    await pending;
    await harness.ready(TWO).catch(() => undefined);
    harness.reads.length = 0;
  }
  const threw = harness.service.remove(CONNECTION_1);
  harness.writes.at(-1)?.fail(new Error("network"));
  expect(await threw).toEqual({ outcome: "unknown" });
  // Every one of them reached the account service.
  expect(harness.writes).toHaveLength(6);
  expect(keys.calls.filter((call) => call.startsWith("remove:"))).toEqual([]);
  expect(keys.files.has(CONNECTION_1)).toBe(true);

  // The server confirmed: the key file is deleted before the result.
  harness.reads.length = 0;
  const confirmed = harness.service.remove(CONNECTION_1);
  expect(keys.calls.filter((call) => call.startsWith("remove:"))).toEqual([]);
  harness.writes.at(-1)?.answer({ ok: true, value: null });
  expect(await confirmed).toEqual({ outcome: "ok" });
  expect(keys.calls.filter((call) => call.startsWith("remove:"))).toEqual([
    `remove:${CONNECTION_1}`,
  ]);
  expect(keys.files.has(CONNECTION_1)).toBe(false);
  expect(keys.files.has(CONNECTION_2)).toBe(true);

  // A key file that cannot be deleted is logged, and the removal still
  // counts.
  await harness.ready(TWO).catch(() => undefined);
  harness.reads.length = 0;
  keys.failures.remove = "delete_failed";
  const failing = harness.service.remove(CONNECTION_2);
  harness.writes.at(-1)?.answer({ ok: true, value: null });
  expect(await failing).toEqual({ outcome: "ok" });
  expect(harness.logs).toContain(
    "The provider key of a removed connection could not be deleted (delete_failed).",
  );

  // A sign-out deletes nothing.
  keys.failures.remove = undefined;
  keys.calls.length = 0;
  harness.setAccount(SIGNED_OUT);
  await settle();
  expect(keys.calls).toEqual([]);
  expect(keys.files.has(CONNECTION_2)).toBe(true);
  expect(exposed(harness)).not.toContain(SENTINEL_KEY);
});

/** Both listed connections with a key each, and no call noted yet. */
async function bothWithKeys(): Promise<{ keys: FakeKeys; harness: Harness }> {
  const keys = bothKeys();
  const harness = new Harness(accountStatus(), "connected", keys);
  await harness.ready(TWO);
  await settle();
  keys.calls.length = 0;
  return { keys, harness };
}

test("when the answer to a removal is lost, the key file goes with the first list that was read without the connection, and no other key does", async () => {
  const { keys, harness } = await bothWithKeys();
  const pending = harness.service.remove(CONNECTION_1);
  harness.writes
    .at(-1)
    ?.answer(workspaceActionSent(workspaceActionFailed("unknown")));
  expect(await pending).toEqual({ outcome: "unknown" });

  // Nothing but a list says that the connection is gone.
  for (const reason of ["unavailable", "failed", "not_found"] as const) {
    await harness.answer(failure(reason));
    harness.fire();
  }
  await harness.answer({ ok: false, reason: "unavailable", heldBack: true });
  harness.resumeReads();
  await harness.answer({ ok: false, reason: "unavailable", overtaken: true });
  harness.resumeReads();
  expect([...keys.files.keys()]).toEqual([CONNECTION_1, CONNECTION_2]);

  await harness.ready(listOf(connection(CONNECTION_2, "Personal", "codex")));
  expect([...keys.files.keys()]).toEqual([CONNECTION_2]);
  expect(keys.calls.filter((call) => call.startsWith("remove:"))).toEqual([
    `remove:${CONNECTION_1}`,
  ]);
  expect(statuses(harness)).toEqual(["not_checked"]);
  expect(harness.logs.join("\n")).not.toContain(CONNECTION_1);
});

test("a list that still holds the connection after a lost answer keeps its key, and one read after a restart deletes the key of a connection that is gone", async () => {
  const { keys, harness } = await bothWithKeys();
  const pending = harness.service.remove(CONNECTION_1);
  harness.writes.at(-1)?.fail(new Error("network"));
  expect(await pending).toEqual({ outcome: "unknown" });
  await harness.ready(TWO);
  expect([...keys.files.keys()]).toEqual([CONNECTION_1, CONNECTION_2]);
  harness.service.close();

  const restarted = new Harness(accountStatus(), "connected", keys);
  await settle();
  expect([...keys.files.keys()]).toEqual([CONNECTION_1, CONNECTION_2]);
  await restarted.ready(listOf());
  expect(keys.files.size).toBe(0);
});

test("an answer that no longer counts deletes no key: of a list asked for before a registration, before a sign-out, for another device, or before the close", async () => {
  const { keys, harness } = await bothWithKeys();
  const kept = [CONNECTION_1, CONNECTION_2];
  const readAgain = () => {
    harness.setConnection("offline");
    harness.setConnection("connected");
  };

  // The list was asked for before the registration, so it may be older.
  readAgain();
  const registration = harness.service.register("claude", "Third");
  harness.writes.at(-1)?.answer(registeredAnswer("claude", "Third"));
  await registration;
  await harness.answer(ok(listOf()));
  expect([...keys.files.keys()]).toEqual(kept);
  await harness.ready(TWO);

  // The device signs out while the list is on its way.
  readAgain();
  harness.setAccount(SIGNED_OUT);
  await harness.answer(ok(listOf()));
  expect([...keys.files.keys()]).toEqual(kept);
  harness.setAccount(accountStatus());
  await harness.ready(TWO);

  // Another device signs in while the list of this one is on its way.
  readAgain();
  harness.setAccount(accountStatus({}, OTHER_DEVICE_ID));
  await harness.answer(ok(listOf()));
  expect([...keys.files.keys()]).toEqual(kept);

  harness.service.close();
  await harness.answer(ok(listOf()));
  expect([...keys.files.keys()]).toEqual(kept);
  expect(keys.calls.filter((call) => call.startsWith("remove:"))).toEqual([]);
});

test("a key file of a connection that is gone and that could not be deleted is logged by its code only, and tried again with the next list", async () => {
  const { keys, harness } = await bothWithKeys();
  keys.failures.remove = "delete_failed";
  const removal = harness.service.remove(CONNECTION_1);
  harness.writes.at(-1)?.answer({ ok: true, value: null });
  expect(await removal).toEqual({ outcome: "ok" });
  const personal = listOf(connection(CONNECTION_2, "Personal", "codex"));
  await harness.ready(personal);
  expect(harness.logs).toContain(
    "The provider keys of connections that are gone could not be deleted (delete_failed).",
  );
  expect(harness.logs.join("\n")).not.toContain(CONNECTION_1);
  expect([...keys.files.keys()]).toEqual([CONNECTION_1, CONNECTION_2]);

  keys.failures.remove = undefined;
  harness.setConnection("offline");
  harness.setConnection("connected");
  await harness.ready(personal);
  expect([...keys.files.keys()]).toEqual([CONNECTION_2]);
});

test("connectionKind names the kind of a listed connection only, and the Claude credential loader reads no key of a removed, unlisted, or other connection", async () => {
  const keys = new FakeKeys();
  const harness = new Harness(accountStatus(), "connected", keys);
  const UNLISTED = "0192f0a0-7b3c-7d4e-8f50-000000000103";
  // Before the list is read, nothing is listed.
  expect(harness.service.connectionKind(CONNECTION_1)).toBeNull();
  await harness.ready(TWO);
  await settle();
  expect(harness.service.connectionKind(CONNECTION_1)).toBe("claude");
  expect(harness.service.connectionKind(CONNECTION_2)).toBe("codex");
  expect(harness.service.connectionKind(UNLISTED)).toBeNull();
  expect(harness.service.connectionKind(CONNECTION_1.toUpperCase())).toBeNull();

  await harness.service.saveKey(CONNECTION_1, SENTINEL_KEY, MODEL);
  await harness.service.saveKey(CONNECTION_2, SENTINEL_KEY, CODEX_MODEL);
  keys.files.set(UNLISTED, {
    deviceId: DEVICE_ID,
    key: SENTINEL_KEY,
    model: MODEL,
  });
  const reads: string[] = [];
  let device: string | null = DEVICE_ID;
  const load = createClaudeCredentialLoader({
    keys: {
      read: (binding) => {
        reads.push(binding.providerConnectionId);
        const file = keys.files.get(binding.providerConnectionId);
        if (file === undefined) {
          return Promise.reject(new ProviderKeyError("missing"));
        }
        return Promise.resolve({ key: file.key, model: file.model ?? null });
      },
    },
    deviceId: () => device,
    connectionKind: (id) => harness.service.connectionKind(id),
  });
  expect(await load(CONNECTION_1)).toEqual({
    ok: true,
    apiKey: SENTINEL_KEY,
    model: MODEL,
  });
  // A listed connection of another kind, and a key file of a connection
  // that the list does not hold: nothing is read.
  expect(await load(CONNECTION_2)).toEqual({ ok: false, reason: "not_claude" });
  expect(await load(UNLISTED)).toEqual({ ok: false, reason: "not_listed" });
  expect(reads).toEqual([CONNECTION_1]);

  // The server confirmed the removal, but the key file could not be
  // deleted: the list still holds the connection until the next read, and
  // the file stays, yet its key is never read for a run.
  keys.failures.remove = "delete_failed";
  const removal = harness.service.remove(CONNECTION_1);
  harness.writes.at(-1)?.answer({ ok: true, value: null });
  expect(await removal).toEqual({ outcome: "ok" });
  keys.failures.remove = undefined;
  expect(keys.files.has(CONNECTION_1)).toBe(true);
  expect(harness.service.state().connections.map((entry) => entry.id)).toEqual([
    CONNECTION_1,
    CONNECTION_2,
  ]);
  expect(harness.service.connectionKind(CONNECTION_1)).toBeNull();
  expect(await load(CONNECTION_1)).toEqual({ ok: false, reason: "not_listed" });
  // The list read answers without it: still not listed.
  await harness.ready(listOf(connection(CONNECTION_2, "Personal", "codex")));
  expect(harness.service.connectionKind(CONNECTION_1)).toBeNull();
  expect(await load(CONNECTION_1)).toEqual({ ok: false, reason: "not_listed" });
  expect(reads).toEqual([CONNECTION_1]);

  // A sign-out drops the list; the loader stops at the device first.
  harness.setAccount(SIGNED_OUT);
  device = null;
  await settle();
  expect(harness.service.connectionKind(CONNECTION_2)).toBeNull();
  expect(await load(CONNECTION_2)).toEqual({
    ok: false,
    reason: "not_signed_in",
  });
  // Another device holds no list until its own read answers.
  harness.setAccount(accountStatus({}, OTHER_DEVICE_ID));
  device = OTHER_DEVICE_ID;
  await settle();
  expect(harness.service.connectionKind(CONNECTION_2)).toBeNull();
  await harness.ready(TWO);
  expect(harness.service.connectionKind(CONNECTION_2)).toBe("codex");
  harness.service.close();
  expect(harness.service.connectionKind(CONNECTION_2)).toBeNull();
  expect(reads).toEqual([CONNECTION_1]);
});

test("a removal that the server confirms while the Claude credential loader reads the key withholds the key", async () => {
  const keys = new FakeKeys();
  const harness = new Harness(accountStatus(), "connected", keys);
  await harness.ready(TWO);
  await settle();
  await harness.service.saveKey(CONNECTION_1, SENTINEL_KEY, MODEL);
  let answerRead: () => void = () => undefined;
  const load = createClaudeCredentialLoader({
    keys: {
      // The read waits, as it does behind the store's queue and the
      // system's decryption.
      read: (binding) =>
        new Promise((resolve) => {
          answerRead = () => {
            const file = keys.files.get(binding.providerConnectionId);
            resolve({ key: file?.key ?? "", model: file?.model ?? null });
          };
        }),
    },
    deviceId: () => DEVICE_ID,
    connectionKind: (id) => harness.service.connectionKind(id),
  });
  const pending = load(CONNECTION_1);
  await settle();
  // The removal is confirmed between the kind check and the read's answer;
  // the key file stays because its deletion failed.
  keys.failures.remove = "delete_failed";
  const removal = harness.service.remove(CONNECTION_1);
  harness.writes.at(-1)?.answer({ ok: true, value: null });
  expect(await removal).toEqual({ outcome: "ok" });
  expect(keys.files.has(CONNECTION_1)).toBe(true);
  answerRead();
  const result = await pending;
  expect(result).toEqual({ ok: false, reason: "not_listed" });
  expect(JSON.stringify(result)).not.toContain(SENTINEL_KEY);
});

// ---- A credential that is asked for before the first list (#30, #31) -----

/**
 * The credential loaders of a run over the harness's service and `keys`, as
 * the entry point builds them, with the IDs of the key files they read.
 */
function runLoaders(
  harness: Harness,
  keys: FakeKeys,
  deviceId: () => string | null = () => DEVICE_ID,
) {
  const reads: string[] = [];
  const options: ProviderCredentialLoaderOptions = {
    keys: {
      read: (binding) => {
        reads.push(binding.providerConnectionId);
        const file = keys.files.get(binding.providerConnectionId);
        return file === undefined || file.deviceId !== binding.deviceId
          ? Promise.reject(new ProviderKeyError("missing"))
          : Promise.resolve({ key: file.key, model: file.model ?? null });
      },
    },
    deviceId,
    connectionKind: (id) => harness.service.connectionKind(id),
    listKnown: () => harness.service.listKnown(),
  };
  return {
    reads,
    claude: createClaudeCredentialLoader(options),
    codex: createCodexCredentialLoader(options),
  };
}

/** The keys of a Claude and of a Codex connection, each with its model. */
function bothKeys(): FakeKeys {
  const keys = new FakeKeys();
  keys.files.set(CONNECTION_1, {
    deviceId: DEVICE_ID,
    key: SENTINEL_KEY,
    model: MODEL,
  });
  keys.files.set(CONNECTION_2, {
    deviceId: DEVICE_ID,
    key: SENTINEL_KEY,
    model: CODEX_MODEL,
  });
  return keys;
}

/** What `promise` gave, or `waiting` while it has not answered. */
async function answerOf(promise: Promise<unknown>): Promise<unknown> {
  await settle();
  return Promise.race([promise, Promise.resolve("waiting")]);
}

/** Fires the one open timer of `delayMs`. */
function fireTimer(harness: Harness, delayMs: number): void {
  const due = harness.openTimers().filter((timer) => timer.delayMs === delayMs);
  expect(due).toHaveLength(1);
  for (const timer of due) {
    timer.cancelled = true;
    timer.callback();
  }
}

test("a credential asked for before the first list was read waits for that list: a listed connection's key is read then, and one that the list does not hold is not_listed", async () => {
  const keys = bothKeys();
  const harness = new Harness(accountStatus(), "connected", keys);
  const loaders = runLoaders(harness, keys);
  const UNLISTED = "0192f0a0-7b3c-7d4e-8f50-000000000103";
  // The first read is refused, and the next one waits for a minute.
  await harness.answer(failure("rate_limited"));
  const claude = loaders.claude(CONNECTION_1);
  const codex = loaders.codex(CONNECTION_2);
  const otherKind = loaders.claude(CONNECTION_2);
  const unlisted = loaders.claude(UNLISTED);
  for (const pending of [claude, codex, otherKind, unlisted]) {
    expect(await answerOf(pending)).toBe("waiting");
  }
  expect(loaders.reads).toEqual([]);

  fireTimer(harness, RATE_LIMITED_RETRY_MS);
  await harness.ready(TWO);
  expect(await claude).toEqual({
    ok: true,
    apiKey: SENTINEL_KEY,
    model: MODEL,
  });
  expect(await codex).toEqual({
    ok: true,
    apiKey: SENTINEL_KEY,
    model: CODEX_MODEL,
  });
  expect(await otherKind).toEqual({ ok: false, reason: "not_claude" });
  expect(await unlisted).toEqual({ ok: false, reason: "not_listed" });
  expect(loaders.reads.sort()).toEqual([CONNECTION_1, CONNECTION_2]);
  // Nothing of the waits is left.
  expect(harness.openTimers()).toEqual([]);

  // From now on the list is known: a failed read later changes nothing.
  harness.setConnection("offline");
  harness.setConnection("connected");
  await harness.answer(failure("rate_limited"));
  expect(await answerOf(loaders.claude(CONNECTION_1))).toMatchObject({
    ok: true,
  });
  expect(await answerOf(loaders.claude(UNLISTED))).toEqual({
    ok: false,
    reason: "not_listed",
  });
});

test("a wait for the first list covers the pause after rate_limited and one request, and then ends as credential_unavailable, with no key read", async () => {
  const keys = bothKeys();
  const harness = new Harness(accountStatus(), "connected", keys);
  const loaders = runLoaders(harness, keys);
  await harness.answer(failure("rate_limited"));
  const claude = loaders.claude(CONNECTION_1);
  const codex = loaders.codex(CONNECTION_2);
  expect(await answerOf(claude)).toBe("waiting");
  expect(PROVIDER_LIST_WAIT_MS).toBeGreaterThanOrEqual(
    RATE_LIMITED_RETRY_MS + API_REQUEST_TIMEOUT_MS,
  );
  for (const timer of harness
    .openTimers()
    .filter((item) => item.delayMs === PROVIDER_LIST_WAIT_MS)) {
    timer.cancelled = true;
    timer.callback();
  }
  const unavailable = { ok: false, reason: "credential_unavailable" };
  expect(await answerOf(claude)).toEqual(unavailable);
  expect(await answerOf(codex)).toEqual(unavailable);
  expect(loaders.reads).toEqual([]);
  // The service's own retry goes on.
  expect(harness.openTimers().map((timer) => timer.delayMs)).toEqual([
    RATE_LIMITED_RETRY_MS,
  ]);
});

test("a wait for the first list ends at once when the device signs out, when another device signs in, and when the service closes, with no key read, and none begins while signed out or after the close", async () => {
  /** The case, what ends the wait, its reason, and what the next one gets. */
  const ends: [
    string,
    (harness: Harness) => string | null,
    string,
    false | "waiting",
  ][] = [
    [
      "signed out",
      (harness) => {
        harness.setAccount(SIGNED_OUT);
        return null;
      },
      "not_signed_in",
      false,
    ],
    [
      "another device",
      (harness) => {
        harness.setAccount(accountStatus({}, OTHER_DEVICE_ID));
        return OTHER_DEVICE_ID;
      },
      "not_signed_in",
      "waiting",
    ],
    [
      "closed",
      (harness) => {
        harness.service.close();
        return DEVICE_ID;
      },
      "credential_unavailable",
      false,
    ],
  ];
  for (const [name, end, reason, next] of ends) {
    const keys = bothKeys();
    const harness = new Harness(accountStatus(), "connected", keys);
    let device: string | null = DEVICE_ID;
    const loaders = runLoaders(harness, keys, () => device);
    const pending = loaders.claude(CONNECTION_1);
    expect(await answerOf(pending), name).toBe("waiting");
    device = end(harness);
    expect(await answerOf(pending), name).toEqual({ ok: false, reason });
    expect(harness.openTimers(), name).toEqual([]);
    expect(loaders.reads, name).toEqual([]);

    expect(await answerOf(harness.service.listKnown()), name).toBe(next);
    expect(harness.openTimers(), name).toHaveLength(next === false ? 0 : 1);
  }
});

test("a run of either executor that starts before the first list goes on once the list is read, and an abort during the wait ends it at once", async () => {
  /** A run of the real executor of `kind`, whose client only takes the key. */
  function startRun(
    kind: "claude" | "codex",
    loaders: ReturnType<typeof runLoaders>,
    signal: AbortSignal,
  ) {
    const taken: string[] = [];
    const options = {
      context: {
        build: async () => ({
          ok: true,
          context: {
            message: { body: "Why does the build fail?" },
            repository: { included: false, reason: "no_repository" },
          },
        }),
      },
      dispatcher: {},
      client: (apiKey: string) => {
        taken.push(apiKey);
        throw new Error("This test sends no request.");
      },
      postAnswer: async () => ({ ok: true }),
    };
    const executor =
      kind === "claude"
        ? createClaudeExecutor({
            ...options,
            credentials: loaders.claude,
          } as unknown as ClaudeExecutorOptions)
        : createCodexExecutor({
            ...options,
            credentials: loaders.codex,
          } as unknown as CodexExecutorOptions);
    const outcome = executor.start({
      run: {
        providerConnectionId: kind === "claude" ? CONNECTION_1 : CONNECTION_2,
      },
      providerKind: kind,
      signal,
    } as unknown as RunExecution);
    return { outcome, taken };
  }

  for (const kind of ["claude", "codex"] as const) {
    const keys = bothKeys();
    const harness = new Harness(accountStatus(), "connected", keys);
    const loaders = runLoaders(harness, keys);
    await harness.answer(failure("rate_limited"));
    const controller = new AbortController();
    const stopped = startRun(kind, loaders, controller.signal);
    const run = startRun(kind, loaders, new AbortController().signal);
    expect(await answerOf(stopped.outcome), kind).toBe("waiting");
    expect(await answerOf(run.outcome), kind).toBe("waiting");

    controller.abort();
    expect(await answerOf(stopped.outcome), kind).toEqual({
      outcome: "failed",
      reason: "aborted",
    });

    fireTimer(harness, RATE_LIMITED_RETRY_MS);
    await harness.ready(TWO);
    // The run got as far as the client of its provider, with the key.
    expect(await answerOf(run.outcome), kind).toEqual({
      outcome: "failed",
      reason: "provider_failed",
    });
    expect(run.taken, kind).toEqual([SENTINEL_KEY]);
    expect(stopped.taken, kind).toEqual([]);

    // A list that never came is not a connection that is not this device's.
    const late = new Harness(accountStatus(), "connected", keys);
    const lateRun = startRun(
      kind,
      runLoaders(late, keys),
      new AbortController().signal,
    );
    await settle();
    fireTimer(late, PROVIDER_LIST_WAIT_MS);
    expect(await answerOf(lateRun.outcome), kind).toEqual({
      outcome: "failed",
      reason: "credential_unavailable",
    });
    expect(lateRun.taken, kind).toEqual([]);
  }
});

// ---- The model of a connection, of its own kind (#30, #31) ---------------

function models(harness: Harness): (string | null)[] {
  return harness.service.state().connections.map((entry) => entry.model);
}

test("a connection leaves model_missing only with a model of its own kind's closed list: a key without one, or with a model of the other kind, is model_missing", async () => {
  const keys = new FakeKeys();
  // A Claude key and a Codex key, both of the format before models.
  keys.files.set(CONNECTION_1, { deviceId: DEVICE_ID, key: SENTINEL_KEY });
  keys.files.set(CONNECTION_2, { deviceId: DEVICE_ID, key: SENTINEL_KEY });
  const harness = new Harness(accountStatus(), "connected", keys);
  await harness.ready(TWO);
  await settle();
  // A Codex connection needs a model as well now (#31): a stored key
  // without one is model_missing, where it was ready before.
  expect(statuses(harness)).toEqual(["model_missing", "model_missing"]);
  expect(models(harness)).toEqual([null, null]);

  // A model that this version no longer offers counts as none, and so does
  // a model of the other kind: each key is read against the list of its own
  // connection's kind, never against the models of all kinds.
  keys.files.set(CONNECTION_1, {
    deviceId: DEVICE_ID,
    key: SENTINEL_KEY,
    model: "claude-opus-4-8",
  });
  keys.files.set(CONNECTION_2, {
    deviceId: DEVICE_ID,
    key: SENTINEL_KEY,
    model: MODEL,
  });
  const fresh = new Harness(accountStatus(), "connected", keys);
  await fresh.ready(TWO);
  await settle();
  expect(statuses(fresh)).toEqual(["model_missing", "model_missing"]);
  expect(models(fresh)).toEqual([null, null]);

  // The mirror image: a Codex model stored for each connection. Only the
  // Codex one counts it; the Claude one is asked to choose again.
  keys.files.set(CONNECTION_1, {
    deviceId: DEVICE_ID,
    key: SENTINEL_KEY,
    model: CODEX_MODEL,
  });
  keys.files.set(CONNECTION_2, {
    deviceId: DEVICE_ID,
    key: SENTINEL_KEY,
    model: CODEX_MODEL,
  });
  const mixed = new Harness(accountStatus(), "connected", keys);
  await mixed.ready(TWO);
  await settle();
  expect(statuses(mixed)).toEqual(["model_missing", "not_checked"]);
  expect(models(mixed)).toEqual([null, CODEX_MODEL]);

  // Offline, the model of the last check stays and the status is unknown.
  expect(await mixed.service.setModel(CONNECTION_1, MODEL)).toEqual({
    outcome: "ok",
  });
  await settle();
  expect(statuses(mixed)).toEqual(["not_checked", "not_checked"]);
  expect(models(mixed)).toEqual([MODEL, CODEX_MODEL]);
  mixed.setConnection("offline");
  expect(statuses(mixed)).toEqual(["unknown", "unknown"]);
  expect(models(mixed)).toEqual([MODEL, CODEX_MODEL]);
  expect(exposed(harness)).not.toContain(SENTINEL_KEY);
  expect(exposed(fresh)).not.toContain(SENTINEL_KEY);
  expect(exposed(mixed)).not.toContain(SENTINEL_KEY);
});

test("the key check and the listing each gate the stored model on a kind of their own, and each refuses a model of another kind on its own", async () => {
  // The two gates are deliberately redundant: the key check measures the
  // stored model against the kind the list held when the key was read, and
  // the listing measures it again against the kind of the row it builds.
  // With one kind they compute the same thing, so each is pinned here by a
  // kind that differs between the two moments: a change of kind, which the
  // server never makes, is the only way to tell them apart, and it shows
  // that neither gate rides on the other.

  // The key check's own gate: read as a Codex connection, listed as a
  // Claude one when the row is built. The stored Claude model fits the row
  // and not the read, so only the key check can refuse it.
  const read = new FakeKeys();
  read.files.set(CONNECTION_1, {
    deviceId: DEVICE_ID,
    key: SENTINEL_KEY,
    model: MODEL,
  });
  read.held.add("check");
  const checked = new Harness(accountStatus(), "connected", read);
  await checked.ready(listOf(connection(CONNECTION_1, "Work laptop", "codex")));
  expect(statuses(checked)).toEqual(["unknown"]);
  expect(read.calls).toEqual([`check:${CONNECTION_1}`]);
  // A second list read, which checks no key again while the first waits.
  checked.setConnection("offline");
  checked.setConnection("connected");
  await checked.ready(ONE);
  read.held.clear();
  read.release();
  await settle();
  expect(read.calls).toHaveLength(1);
  expect(models(checked)).toEqual([null]);
  expect(statuses(checked)).toEqual(["model_missing"]);

  // The listing's own gate: the mirror image. Read as a Claude connection,
  // so the key check counts the stored Claude model, and listed as a Codex
  // one when the row is built, so only the listing can refuse it.
  const listed = new FakeKeys();
  listed.files.set(CONNECTION_1, {
    deviceId: DEVICE_ID,
    key: SENTINEL_KEY,
    model: MODEL,
  });
  listed.held.add("check");
  const shown = new Harness(accountStatus(), "connected", listed);
  await shown.ready(ONE);
  shown.setConnection("offline");
  shown.setConnection("connected");
  await shown.ready(listOf(connection(CONNECTION_1, "Work laptop", "codex")));
  listed.held.clear();
  listed.release();
  await settle();
  expect(listed.calls).toHaveLength(1);
  expect(models(shown)).toEqual([null]);
  expect(statuses(shown)).toEqual(["model_missing"]);
  expect(exposed(checked)).not.toContain(SENTINEL_KEY);
  expect(exposed(shown)).not.toContain(SENTINEL_KEY);
});

test("saveKey stores a key only with a model of the connection's own kind: a model of the other kind is refused, and nothing else reaches the store", async () => {
  const keys = new FakeKeys();
  const harness = new Harness(accountStatus(), "connected", keys);
  await harness.ready(TWO);
  await settle();
  keys.calls.length = 0;
  const invalidModel = {
    outcome: "refused",
    reason: "invalid_model",
    retryAfterMs: null,
  };
  const results: unknown[] = [];
  // The crux: the Claude connection refuses every Codex model, and the
  // Codex connection every Claude model. Neither takes null, an unknown ID,
  // or an empty string.
  const refusedFor = {
    [CONNECTION_1]: [
      null,
      "",
      "claude-opus-4-8",
      "claude-opus-5-5-20260401",
      "Claude Opus 5.5",
      "gpt-5",
      "gpt-6.3-astra",
      "gpt-6.2-sol",
      "gpt-6.1-terra",
      "gpt-6-luna",
    ],
    [CONNECTION_2]: [
      null,
      "",
      "gpt-5",
      "gpt-6.3",
      "GPT-6.3 Astra",
      "claude-fable-5-2",
      "claude-opus-5-6",
      "claude-sonnet-5-6",
      "claude-haiku-5-5",
      "claude-opus-5-5",
      "claude-sonnet-5-5",
    ],
  };
  for (const [id, models_] of Object.entries(refusedFor)) {
    for (const model of models_) {
      const result = await harness.service.saveKey(id, SENTINEL_KEY, model);
      results.push(result);
      expect(result, `${id} ${String(model)}`).toEqual(invalidModel);
    }
  }
  expect(keys.calls).toEqual([]);
  expect(keys.files.size).toBe(0);

  for (const model of [
    "claude-fable-5-2",
    "claude-opus-5-6",
    "claude-sonnet-5-6",
    "claude-haiku-5-5",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
  ]) {
    expect(
      await harness.service.saveKey(CONNECTION_1, SENTINEL_KEY, model),
    ).toEqual({ outcome: "ok" });
    await settle();
    expect(models(harness)).toEqual([model, null]);
    expect(statuses(harness)).toEqual(["not_checked", "credential_missing"]);
  }
  // Each of the Codex connection's own four models, in its order.
  for (const model of [
    "gpt-6.3-astra",
    "gpt-6.2-sol",
    "gpt-6.1-terra",
    "gpt-6-luna",
  ]) {
    expect(
      await harness.service.saveKey(CONNECTION_2, SENTINEL_KEY, model),
    ).toEqual({ outcome: "ok" });
    await settle();
    expect(models(harness)).toEqual(["claude-sonnet-5-5", model]);
    expect(statuses(harness)).toEqual(["not_checked", "not_checked"]);
  }
  expect(keys.calls.filter((call) => call.startsWith("save:"))).toEqual([
    `save:${CONNECTION_1}:claude-fable-5-2`,
    `save:${CONNECTION_1}:claude-opus-5-6`,
    `save:${CONNECTION_1}:claude-sonnet-5-6`,
    `save:${CONNECTION_1}:claude-haiku-5-5`,
    `save:${CONNECTION_1}:claude-opus-5-5`,
    `save:${CONNECTION_1}:claude-sonnet-5-5`,
    `save:${CONNECTION_2}:gpt-6.3-astra`,
    `save:${CONNECTION_2}:gpt-6.2-sol`,
    `save:${CONNECTION_2}:gpt-6.1-terra`,
    `save:${CONNECTION_2}:gpt-6-luna`,
  ]);
  // A refusal of the store keeps its code.
  keys.failures.save = "invalid_model";
  expect(
    await harness.service.saveKey(CONNECTION_1, SENTINEL_KEY, MODEL),
  ).toEqual(invalidModel);
  expect(exposed(harness, ...results)).not.toContain(SENTINEL_KEY);
});

test("setModel changes the model of a stored key without the key, and is refused for a model of another kind or anything else", async () => {
  const keys = new FakeKeys();
  const harness = new Harness(accountStatus(), "connected", keys);
  await harness.ready(TWO);
  await settle();
  const refusal = (reason: string) => ({
    outcome: "refused",
    reason,
    retryAfterMs: null,
  });
  keys.calls.length = 0;

  // Before the store: an invalid ID, an unlisted connection, a model of the
  // other kind each way round, and a model outside both lists.
  expect(await harness.service.setModel("nope", MODEL)).toEqual(
    refusal("invalid"),
  );
  expect(
    await harness.service.setModel(
      "0192f0a0-7b3c-7d4e-8f50-000000000199",
      MODEL,
    ),
  ).toEqual(refusal("not_listed"));
  // A Claude model for the Codex connection, and a Codex model for the
  // Claude one: each kind takes only its own.
  expect(await harness.service.setModel(CONNECTION_2, MODEL)).toEqual(
    refusal("invalid_model"),
  );
  expect(await harness.service.setModel(CONNECTION_1, CODEX_MODEL)).toEqual(
    refusal("invalid_model"),
  );
  for (const model of ["", "claude-opus-4-8", "gpt-5", "gpt-6.3"]) {
    expect(await harness.service.setModel(CONNECTION_1, model), model).toEqual(
      refusal("invalid_model"),
    );
    expect(await harness.service.setModel(CONNECTION_2, model), model).toEqual(
      refusal("invalid_model"),
    );
  }
  expect(keys.calls).toEqual([]);

  // No key yet: the model is chosen with a key.
  expect(await harness.service.setModel(CONNECTION_1, MODEL)).toEqual(
    refusal("credential_missing"),
  );
  await settle();
  expect(statuses(harness)).toEqual([
    "credential_missing",
    "credential_missing",
  ]);

  // A key of the format before models: model_missing until one is chosen.
  keys.files.set(CONNECTION_1, { deviceId: DEVICE_ID, key: SENTINEL_KEY });
  expect(
    await harness.service.setModel(CONNECTION_1, "claude-opus-5-5"),
  ).toEqual({ outcome: "ok" });
  expect(keys.files.get(CONNECTION_1)).toEqual({
    deviceId: DEVICE_ID,
    key: SENTINEL_KEY,
    model: "claude-opus-5-5",
  });
  await settle();
  expect(statuses(harness)).toEqual(["not_checked", "credential_missing"]);
  expect(models(harness)).toEqual(["claude-opus-5-5", null]);
  // Nothing was sent to the server.
  expect(harness.writes).toEqual([]);

  // The store's failures.
  for (const [code, reason] of [
    ["bound_elsewhere", "credential_missing"],
    ["corrupt", "credential_missing"],
    ["missing", "credential_missing"],
    ["system_protection_unavailable", "protection_unavailable"],
    ["unreadable", "failed"],
    ["write_failed", "failed"],
  ] as const) {
    keys.failures.setModel = code;
    expect(await harness.service.setModel(CONNECTION_1, MODEL), code).toEqual(
      refusal(reason),
    );
    expect(harness.logs).toContain(
      `A provider model was not stored (${code}).`,
    );
  }
  keys.failures.setModel = undefined;
  // The model stays as it was after every refusal.
  await settle();
  expect(models(harness)).toEqual(["claude-opus-5-5", null]);

  // One key action at a time.
  keys.held.add("setModel");
  const first = harness.service.setModel(CONNECTION_1, MODEL);
  await settle();
  expect(await harness.service.setModel(CONNECTION_1, MODEL)).toEqual(
    refusal("busy"),
  );
  expect(
    await harness.service.saveKey(CONNECTION_1, SENTINEL_KEY, MODEL),
  ).toEqual(refusal("busy"));
  keys.held.clear();
  keys.release();
  expect(await first).toEqual({ outcome: "ok" });
  await settle();
  expect(models(harness)).toEqual([MODEL, null]);

  // Signed out.
  harness.setAccount(SIGNED_OUT);
  expect(await harness.service.setModel(CONNECTION_1, MODEL)).toEqual(
    refusal("not_signed_in"),
  );
  expect(exposed(harness)).not.toContain(SENTINEL_KEY);
});

test("a Codex connection offers its own four models and no Claude one: each is stored in turn, and a Claude model leaves the stored one as it was", async () => {
  const keys = new FakeKeys();
  keys.files.set(CONNECTION_2, {
    deviceId: DEVICE_ID,
    key: SENTINEL_KEY,
    model: "gpt-6-luna",
  });
  const harness = new Harness(accountStatus(), "connected", keys);
  await harness.ready(TWO);
  await settle();
  expect(statuses(harness)).toEqual(["credential_missing", "not_checked"]);
  expect(models(harness)).toEqual([null, "gpt-6-luna"]);
  // Its own four, from the most capable to the fastest.
  for (const model of [
    "gpt-6.3-astra",
    "gpt-6.2-sol",
    "gpt-6.1-terra",
    "gpt-6-luna",
  ]) {
    expect(await harness.service.setModel(CONNECTION_2, model), model).toEqual({
      outcome: "ok",
    });
    await settle();
    expect(models(harness)).toEqual([null, model]);
    expect(statuses(harness)).toEqual(["credential_missing", "not_checked"]);
  }
  // No Claude model reaches the store, and the stored one stays as it was.
  for (const model of [
    "claude-fable-5-2",
    "claude-opus-5-6",
    "claude-sonnet-5-6",
    "claude-haiku-5-5",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
  ]) {
    expect(await harness.service.setModel(CONNECTION_2, model), model).toEqual({
      outcome: "refused",
      reason: "invalid_model",
      retryAfterMs: null,
    });
  }
  expect(keys.files.get(CONNECTION_2)?.model).toBe("gpt-6-luna");
  await settle();
  expect(models(harness)).toEqual([null, "gpt-6-luna"]);
  expect(exposed(harness)).not.toContain(SENTINEL_KEY);
});

test("a model stored while another device signs in is deleted with its key file again", async () => {
  const keys = new FakeKeys();
  keys.files.set(CONNECTION_1, {
    deviceId: DEVICE_ID,
    key: SENTINEL_KEY,
    model: "claude-opus-5-5",
  });
  const harness = new Harness(accountStatus(), "connected", keys);
  await harness.ready(ONE);
  await settle();
  keys.held.add("setModel");
  const pending = harness.service.setModel(CONNECTION_1, MODEL);
  await settle();
  harness.setAccount(accountStatus({}, OTHER_DEVICE_ID));
  keys.held.clear();
  keys.release();
  expect(await pending).toEqual({
    outcome: "refused",
    reason: "not_signed_in",
    retryAfterMs: null,
  });
  expect(keys.files.has(CONNECTION_1)).toBe(false);
});

// ---- The key check against the provider (#32) ------------------------------

/**
 * The key check of every kind, which answers at once or waits until a test
 * answers it. It keeps what it was asked, so that a test can prove that the
 * check carries the connection and its kind and no key.
 */
class FakeCheck {
  readonly targets: string[] = [];
  readonly signals: AbortSignal[] = [];
  /** The answer of the next check, or null to hold it until `release`. */
  answer: ProviderKeyCheckAnswer | null = providerCheckVerdict(
    "accepted",
    MODEL,
  );
  /** When set, the next check rejects with this instead of answering. */
  error: unknown = null;
  private readonly waiting: ((answer: ProviderKeyCheckAnswer) => void)[] = [];

  readonly check: CheckProviderKey = (target, signal) => {
    this.targets.push(`${target.kind}:${target.providerConnectionId}`);
    this.signals.push(signal);
    if (this.error !== null) {
      return Promise.reject(this.error);
    }
    const answer = this.answer;
    return answer === null
      ? new Promise<ProviderKeyCheckAnswer>((resolve) => {
          this.waiting.push(resolve);
        })
      : Promise.resolve(answer);
  };

  release(answer: ProviderKeyCheckAnswer): void {
    for (const resolve of this.waiting.splice(0)) {
      resolve(answer);
    }
  }
}

/** The verdict file in memory, with what was read and written. */
class FakeCheckStore implements ProviderCheckStore {
  entries: readonly ProviderCheckEntry[] = [];
  readonly writes: (readonly ProviderCheckEntry[])[] = [];
  reads = 0;
  /** What the read answers; by default the entries it holds. */
  reading: ProviderCheckRead | null = null;
  readFails = false;
  writeFails = false;
  /** Reads and writes of these kinds wait until `release` runs. */
  readonly held = new Set<"read" | "write">();
  private readonly waiting: (() => void)[] = [];
  /** The order in which reads and writes started and ended. */
  readonly events: string[] = [];

  private async gate(kind: "read" | "write"): Promise<void> {
    if (this.held.has(kind)) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
  }

  /** Lets every read and write that waits go on. */
  release(): void {
    for (const resolve of this.waiting.splice(0)) {
      resolve();
    }
  }

  readonly read = async (): Promise<ProviderCheckRead> => {
    this.reads += 1;
    this.events.push("read");
    await Promise.resolve();
    await this.gate("read");
    this.events.push("read done");
    if (this.readFails) {
      throw new Error("EACCES");
    }
    return (
      this.reading ??
      (this.entries.length === 0
        ? { kind: "none" }
        : { kind: "entries", entries: this.entries })
    );
  };

  readonly write = async (
    entries: readonly ProviderCheckEntry[],
  ): Promise<void> => {
    this.writes.push([...entries]);
    this.events.push("write");
    await Promise.resolve();
    await this.gate("write");
    if (this.writeFails) {
      throw new Error("EACCES");
    }
    this.entries = [...entries];
    this.events.push("write done");
  };
}

/** A harness whose one Claude connection holds a key and a model. */
function checkable(extras: {
  readonly check?: CheckProviderKey;
  readonly checks?: ProviderCheckStore;
}): { harness: Harness; keys: FakeKeys } {
  const keys = new FakeKeys();
  keys.files.set(CONNECTION_1, {
    deviceId: DEVICE_ID,
    key: SENTINEL_KEY,
    model: MODEL,
  });
  const harness = new Harness(accountStatus(), "connected", keys, extras);
  return { harness, keys };
}

async function readyCheckable(extras: {
  readonly check?: CheckProviderKey;
  readonly checks?: ProviderCheckStore;
}): Promise<{ harness: Harness; keys: FakeKeys }> {
  const made = checkable(extras);
  await made.harness.ready(ONE);
  await settle();
  expect(statuses(made.harness)).toEqual(["not_checked"]);
  return made;
}

test("each verdict of a check becomes the connection's own status, with the time it answered", async () => {
  const expected: Record<string, string> = {
    accepted: "accepted",
    key_refused: "key_refused",
    billing_problem: "billing_problem",
    model_refused: "model_refused",
    // A check that could not be completed says nothing about the key: the
    // person tries again, which is another case than never having checked.
    failed: "check_failed",
  };
  for (const verdict of PROVIDER_CHECK_VERDICTS) {
    const check = new FakeCheck();
    check.answer = providerCheckVerdict(verdict, MODEL);
    const { harness } = await readyCheckable({ check: check.check });
    expect(await harness.service.checkConnection(CONNECTION_1)).toEqual({
      outcome: "ok",
      verdict,
    });
    await settle();
    // The check carried the connection and its kind, and no key.
    expect(check.targets).toEqual([`claude:${CONNECTION_1}`]);
    expect(statuses(harness), verdict).toEqual([expected[verdict]]);
    expect(harness.service.state().connections[0]?.checkedAt).toBe(CHECKED_AT);
    expect(exposed(harness)).not.toContain(SENTINEL_KEY);
  }
  // Every verdict has a status of its own, and every status one case.
  expect(new Set(Object.values(expected)).size).toBe(
    PROVIDER_CHECK_VERDICTS.length,
  );
});

test("a check is refused for a connection this device cannot check, and sends nothing", async () => {
  const check = new FakeCheck();
  const keys = new FakeKeys();
  const harness = new Harness(accountStatus(), "connected", keys, {
    check: check.check,
  });
  // Before the list answered there is no connection to check.
  expect(await harness.service.checkConnection(CONNECTION_1)).toEqual({
    outcome: "refused",
    reason: "not_listed",
    retryAfterMs: null,
  });
  await harness.ready(ONE);
  await settle();
  expect(await harness.service.checkConnection("not-an-id")).toEqual({
    outcome: "refused",
    reason: "invalid",
    retryAfterMs: null,
  });
  expect(
    await harness.service.checkConnection(CONNECTION_1.toUpperCase()),
  ).toEqual({ outcome: "refused", reason: "invalid", retryAfterMs: null });
  expect(await harness.service.checkConnection(CONNECTION_2)).toEqual({
    outcome: "refused",
    reason: "not_listed",
    retryAfterMs: null,
  });
  harness.setAccount(SIGNED_OUT);
  expect(await harness.service.checkConnection(CONNECTION_1)).toEqual({
    outcome: "refused",
    reason: "not_signed_in",
    retryAfterMs: null,
  });
  expect(check.targets).toEqual([]);

  // Each refusal of an adapter crosses as it is: the service invents none.
  for (const reason of PROVIDER_KEY_CHECK_REFUSALS) {
    const refusing = new FakeCheck();
    refusing.answer = providerKeyCheckRefused(reason);
    const { harness: own } = await readyCheckable({ check: refusing.check });
    expect(await own.service.checkConnection(CONNECTION_1), reason).toEqual({
      outcome: "refused",
      reason,
      retryAfterMs: null,
    });
    await settle();
    // A refusal is no verdict: the status stays as it was.
    expect(statuses(own), reason).toEqual(["not_checked"]);
    expect(own.service.state().connections[0]?.checkedAt).toBeNull();
  }

  // Without an adapter at all nothing can be checked.
  const { harness: alone } = await readyCheckable({});
  expect(await alone.service.checkConnection(CONNECTION_1)).toEqual({
    outcome: "refused",
    reason: "failed",
    retryAfterMs: null,
  });
});

test("a check that cannot complete keeps no verdict, and its error never reaches the person", async () => {
  // An adapter that rejects: nothing is read from its error.
  const failing = new FakeCheck();
  failing.error = new Error(`401 invalid x-api-key ${SENTINEL_KEY}`);
  const { harness } = await readyCheckable({ check: failing.check });
  expect(await harness.service.checkConnection(CONNECTION_1)).toEqual({
    outcome: "refused",
    reason: "failed",
    retryAfterMs: null,
  });
  await settle();
  expect(statuses(harness)).toEqual(["not_checked"]);
  expect(harness.logs).toContain("A provider connection could not be checked.");
  expect(exposed(harness)).not.toContain(SENTINEL_KEY);
  expect(exposed(harness)).not.toContain("x-api-key");
  // A key action is free again once the rejection is handled.
  failing.error = null;
  failing.answer = providerCheckVerdict("accepted", MODEL);
  expect(await harness.service.checkConnection(CONNECTION_1)).toEqual({
    outcome: "ok",
    verdict: "accepted",
  });

  // A check that the signal ended answers nothing that is kept.
  const aborting = new FakeCheck();
  aborting.answer = PROVIDER_KEY_CHECK_ABORTED;
  const { harness: ended } = await readyCheckable({ check: aborting.check });
  expect(await ended.service.checkConnection(CONNECTION_1)).toEqual({
    outcome: "refused",
    reason: "failed",
    retryAfterMs: null,
  });
  await settle();
  expect(statuses(ended)).toEqual(["not_checked"]);

  // Closing the service ends the check on its way, and its answer is dropped.
  const held = new FakeCheck();
  held.answer = null;
  const { harness: closing } = await readyCheckable({ check: held.check });
  const onItsWay = closing.service.checkConnection(CONNECTION_1);
  await settle();
  expect(held.signals[0]?.aborted).toBe(false);
  closing.service.close();
  expect(held.signals[0]?.aborted).toBe(true);
  held.release(providerCheckVerdict("accepted", MODEL));
  expect(await onItsWay).toEqual({
    outcome: "refused",
    reason: "failed",
    retryAfterMs: null,
  });
});

test("one check runs at a time: a second is busy, and no key is stored or removed under one", async () => {
  const check = new FakeCheck();
  check.answer = null;
  const { harness, keys } = await readyCheckable({ check: check.check });
  const first = harness.service.checkConnection(CONNECTION_1);
  await settle();
  expect(check.targets).toHaveLength(1);
  const busy = {
    outcome: "refused",
    reason: "busy",
    retryAfterMs: null,
  };
  // A second check, and every key action, waits until the first answered.
  expect(await harness.service.checkConnection(CONNECTION_1)).toEqual(busy);
  expect(
    await harness.service.saveKey(CONNECTION_1, SENTINEL_KEY, MODEL),
  ).toEqual(busy);
  expect(
    await harness.service.setModel(CONNECTION_1, "claude-opus-5-5"),
  ).toEqual(busy);
  expect(await harness.service.removeKey(CONNECTION_1)).toEqual(busy);
  expect(check.targets).toHaveLength(1);
  expect(keys.calls).toEqual([`check:${CONNECTION_1}`]);

  check.release(providerCheckVerdict("accepted", MODEL));
  expect(await first).toEqual({ outcome: "ok", verdict: "accepted" });
  await settle();
  expect(statuses(harness)).toEqual(["accepted"]);

  // In quick succession the second check runs once the first answered.
  check.answer = providerCheckVerdict("key_refused", MODEL);
  expect(await harness.service.checkConnection(CONNECTION_1)).toEqual({
    outcome: "ok",
    verdict: "key_refused",
  });
  await settle();
  expect(check.targets).toHaveLength(2);
  expect(statuses(harness)).toEqual(["key_refused"]);
});

test("a connection that left the list while the provider answered keeps no verdict", async () => {
  const check = new FakeCheck();
  check.answer = null;
  const checks = new FakeCheckStore();
  const { harness } = await readyCheckable({ check: check.check, checks });
  const pending = harness.service.checkConnection(CONNECTION_1);
  await settle();
  // The removal is confirmed while the check is on its way.
  const removing = harness.service.remove(CONNECTION_1);
  const write = harness.writes.shift();
  expect(write?.name).toBe("removeProviderConnection");
  write?.answer({ ok: true, value: null });
  await settle();
  expect(await removing).toEqual({ outcome: "ok" });
  check.release(providerCheckVerdict("accepted", MODEL));
  expect(await pending).toEqual({
    outcome: "refused",
    reason: "not_listed",
    retryAfterMs: null,
  });
  await settle();
  expect(checks.entries).toEqual([]);
  // The row stays until the list is read again, and it holds no verdict.
  expect(statuses(harness)).toEqual(["not_checked"]);
  expect(harness.service.state().connections[0]?.checkedAt).toBeNull();

  // A list that no longer holds the connection forgets its verdict.
  const kept = new FakeCheck();
  const store = new FakeCheckStore();
  const { harness: second } = await readyCheckable({
    check: kept.check,
    checks: store,
  });
  expect(await second.service.checkConnection(CONNECTION_1)).toEqual({
    outcome: "ok",
    verdict: "accepted",
  });
  await settle();
  expect(store.entries.map((entry) => entry.providerConnectionId)).toEqual([
    CONNECTION_1,
  ]);
  second.setConnection("offline");
  second.setConnection("connected");
  await second.ready(listOf(connection(CONNECTION_2, "Personal", "codex")));
  await settle();
  expect(store.entries).toEqual([]);
});

test("a verdict outlasts the process: the file is read once at the start, and a check made meanwhile wins", async () => {
  const checks = new FakeCheckStore();
  checks.entries = [
    {
      providerConnectionId: CONNECTION_1,
      model: MODEL,
      verdict: "key_refused",
      at: AT,
    },
    // A connection that this device's list no longer holds.
    {
      providerConnectionId: CONNECTION_2,
      model: null,
      verdict: "accepted",
      at: AT,
    },
  ];
  const check = new FakeCheck();
  const { harness } = checkable({ check: check.check, checks });
  await harness.ready(ONE);
  await settle();
  expect(checks.reads).toBe(1);
  expect(statuses(harness)).toEqual(["key_refused"]);
  expect(harness.service.state().connections[0]?.checkedAt).toBe(AT);
  // The entry of a connection the list does not hold is forgotten.
  expect(checks.entries.map((entry) => entry.providerConnectionId)).toEqual([
    CONNECTION_1,
  ]);

  // A verdict belongs to the model it was the answer for.
  expect(
    await harness.service.setModel(CONNECTION_1, "claude-opus-5-5"),
  ).toEqual({ outcome: "ok" });
  await settle();
  expect(statuses(harness)).toEqual(["not_checked"]);

  // A check made before the file answered wins over the file.
  const slow = new FakeCheckStore();
  slow.entries = [
    {
      providerConnectionId: CONNECTION_1,
      model: MODEL,
      verdict: "key_refused",
      at: AT,
    },
  ];
  slow.reading = { kind: "entries", entries: slow.entries };
  const racing = new FakeCheck();
  const { harness: fresh } = checkable({
    check: racing.check,
    checks: slow,
  });
  const checked = fresh.service.checkConnection(CONNECTION_1);
  await fresh.ready(ONE);
  await settle();
  expect(await checked).toEqual({
    outcome: "refused",
    reason: "not_listed",
    retryAfterMs: null,
  });
  expect(statuses(fresh)).toEqual(["key_refused"]);
});

test("a file that is not one of this format, a read that fails, and a write that fails change no verdict that is shown", async () => {
  const corrupt = new FakeCheckStore();
  corrupt.reading = { kind: "corrupt" };
  const check = new FakeCheck();
  const { harness } = await readyCheckable({
    check: check.check,
    checks: corrupt,
  });
  expect(statuses(harness)).toEqual(["not_checked"]);

  const unreadable = new FakeCheckStore();
  unreadable.readFails = true;
  const { harness: blocked } = await readyCheckable({
    check: check.check,
    checks: unreadable,
  });
  expect(blocked.logs).toContain(
    "The provider connection checks could not be read.",
  );
  expect(statuses(blocked)).toEqual(["not_checked"]);

  const unwritable = new FakeCheckStore();
  unwritable.writeFails = true;
  const { harness: keeping } = await readyCheckable({
    check: check.check,
    checks: unwritable,
  });
  expect(await keeping.service.checkConnection(CONNECTION_1)).toEqual({
    outcome: "ok",
    verdict: "accepted",
  });
  await settle();
  expect(keeping.logs).toContain(
    "The provider connection checks could not be kept.",
  );
  // The answer still reaches the person; only the file is behind.
  expect(statuses(keeping)).toEqual(["accepted"]);
});

test("a verdict never describes another key: storing or removing one, or another device, drops it", async () => {
  const check = new FakeCheck();
  const checks = new FakeCheckStore();
  const { harness, keys } = await readyCheckable({
    check: check.check,
    checks,
  });
  expect(await harness.service.checkConnection(CONNECTION_1)).toEqual({
    outcome: "ok",
    verdict: "accepted",
  });
  await settle();
  expect(statuses(harness)).toEqual(["accepted"]);

  // Another key for the same connection is unchecked.
  expect(
    await harness.service.saveKey(CONNECTION_1, SENTINEL_KEY, MODEL),
  ).toEqual({ outcome: "ok" });
  await settle();
  expect(statuses(harness)).toEqual(["not_checked"]);
  expect(checks.entries).toEqual([]);

  expect(await harness.service.checkConnection(CONNECTION_1)).toEqual({
    outcome: "ok",
    verdict: "accepted",
  });
  await settle();
  expect(await harness.service.removeKey(CONNECTION_1)).toEqual({
    outcome: "ok",
  });
  await settle();
  expect(statuses(harness)).toEqual(["credential_missing"]);
  expect(checks.entries).toEqual([]);
  expect(keys.files.has(CONNECTION_1)).toBe(false);

  // A key of this device stays checkable after a sign-out and back in: the
  // verdict belongs to the key, which the sign-out does not delete.
  expect(
    await harness.service.saveKey(CONNECTION_1, SENTINEL_KEY, MODEL),
  ).toEqual({ outcome: "ok" });
  await settle();
  expect(await harness.service.checkConnection(CONNECTION_1)).toEqual({
    outcome: "ok",
    verdict: "accepted",
  });
  await settle();
  expect(statuses(harness)).toEqual(["accepted"]);
  harness.setAccount(SIGNED_OUT);
  expect(statuses(harness)).toEqual([]);
  harness.setAccount(accountStatus());
  await harness.ready(ONE);
  await settle();
  expect(statuses(harness)).toEqual(["accepted"]);

  // Another device's list is another device's: the key is not this one's.
  harness.setAccount(accountStatus({}, OTHER_DEVICE_ID));
  await harness.ready(ONE);
  await settle();
  expect(statuses(harness)).toEqual(["credential_missing"]);
  expect(exposed(harness)).not.toContain(SENTINEL_KEY);
});

test("no key, device, label, or provider text reaches a state, a record, a log, or a result of a check", async () => {
  const check = new FakeCheck();
  const checks = new FakeCheckStore();
  const { harness } = await readyCheckable({ check: check.check, checks });
  const results: unknown[] = [];
  for (const verdict of PROVIDER_CHECK_VERDICTS) {
    check.answer = providerCheckVerdict(verdict, MODEL);
    results.push(await harness.service.checkConnection(CONNECTION_1));
    await settle();
  }
  for (const reason of PROVIDER_KEY_CHECK_REFUSALS) {
    check.answer = providerKeyCheckRefused(reason);
    results.push(await harness.service.checkConnection(CONNECTION_1));
  }
  check.error = new Error(`403 ${SENTINEL_KEY}`);
  results.push(await harness.service.checkConnection(CONNECTION_1));
  await settle();
  const text = `${exposed(harness, results)}${JSON.stringify(checks.writes)}`;
  for (const value of [SENTINEL_KEY, DEVICE_ID, OTHER_DEVICE_ID, LOGIN]) {
    expect(text).not.toContain(value);
  }
  // The label is the screen's own; no record and no log holds it, and no
  // log names the connection it was about.
  const written = JSON.stringify(checks.writes);
  for (const value of [...LABELS, DEVICE_ID, SENTINEL_KEY]) {
    expect(written).not.toContain(value);
  }
  for (const log of harness.logs) {
    for (const value of [...LABELS, CONNECTION_1, SENTINEL_KEY]) {
      expect(log).not.toContain(value);
    }
  }
});

test("the removal of one connection ends only that connection's check; the check of another goes on and is kept", async () => {
  const check = new FakeCheck();
  check.answer = null;
  const checks = new FakeCheckStore();
  const keys = new FakeKeys();
  keys.files.set(CONNECTION_1, {
    deviceId: DEVICE_ID,
    key: SENTINEL_KEY,
    model: MODEL,
  });
  const harness = new Harness(accountStatus(), "connected", keys, {
    check: check.check,
    checks,
  });
  await harness.ready(
    listOf(
      connection(CONNECTION_1, "Work laptop"),
      connection(CONNECTION_2, "Personal"),
    ),
  );
  await settle();
  const pending = harness.service.checkConnection(CONNECTION_1);
  await settle();
  expect(check.targets).toEqual([`claude:${CONNECTION_1}`]);

  // Another connection is removed while the check is on its way.
  const removing = harness.service.remove(CONNECTION_2);
  const write = harness.writes.shift();
  expect(write?.params).toEqual({ providerConnectionId: CONNECTION_2 });
  write?.answer({ ok: true, value: null });
  expect(await removing).toEqual({ outcome: "ok" });
  await settle();
  expect(check.signals[0]?.aborted).toBe(false);

  check.release(providerCheckVerdict("accepted", MODEL));
  expect(await pending).toEqual({ outcome: "ok", verdict: "accepted" });
  await settle();
  expect(statuses(harness)).toEqual(["accepted", "credential_missing"]);
  expect(checks.entries.map((entry) => entry.providerConnectionId)).toEqual([
    CONNECTION_1,
  ]);

  // The removal of the connection whose check is on its way ends it.
  const own = harness.service.checkConnection(CONNECTION_1);
  await settle();
  const removingOwn = harness.service.remove(CONNECTION_1);
  harness.writes.shift()?.answer({ ok: true, value: null });
  expect(await removingOwn).toEqual({ outcome: "ok" });
  expect(check.signals[1]?.aborted).toBe(true);
  check.release(providerCheckVerdict("accepted", MODEL));
  expect(await own).toEqual({
    outcome: "refused",
    reason: "not_listed",
    retryAfterMs: null,
  });
});

test("a verdict that answers after a sign-out, or after another device signed in, is neither recorded nor shown", async () => {
  // Signed out and back in on the same device: the list holds the
  // connection again, with the same key, when the old check answers.
  const check = new FakeCheck();
  check.answer = null;
  const checks = new FakeCheckStore();
  const { harness } = await readyCheckable({ check: check.check, checks });
  const pending = harness.service.checkConnection(CONNECTION_1);
  await settle();
  harness.setAccount(SIGNED_OUT);
  expect(check.signals[0]?.aborted).toBe(true);
  harness.setAccount(accountStatus());
  await harness.ready(ONE);
  await settle();
  expect(statuses(harness)).toEqual(["not_checked"]);
  const shown = harness.states.length;
  check.release(providerCheckVerdict("accepted", MODEL));
  expect(await pending).toEqual({
    outcome: "refused",
    reason: "failed",
    retryAfterMs: null,
  });
  await settle();
  expect(statuses(harness)).toEqual(["not_checked"]);
  expect(harness.service.state().connections[0]?.checkedAt).toBeNull();
  expect(harness.states.slice(shown).map((state) => state.status)).toEqual([]);
  expect(checks.writes).toEqual([]);

  // Another device signed in, whose list holds the same connection.
  const other = new FakeCheck();
  other.answer = null;
  const store = new FakeCheckStore();
  const { harness: moved } = await readyCheckable({
    check: other.check,
    checks: store,
  });
  const onItsWay = moved.service.checkConnection(CONNECTION_1);
  await settle();
  moved.setAccount(accountStatus({}, OTHER_DEVICE_ID));
  await moved.ready(ONE);
  await settle();
  other.release(providerCheckVerdict("key_refused", MODEL));
  expect(await onItsWay).toEqual({
    outcome: "refused",
    reason: "failed",
    retryAfterMs: null,
  });
  await settle();
  expect(store.writes).toEqual([]);
  expect(moved.service.state().connections[0]?.checkedAt).toBeNull();
  expect(statuses(moved)).toEqual(["credential_missing"]);
});

test("the model of a verdict is the model the adapter checked, not the one the service last read", async () => {
  const check = new FakeCheck();
  const checks = new FakeCheckStore();
  const { harness, keys } = await readyCheckable({
    check: check.check,
    checks,
  });
  expect(harness.service.state().connections[0]?.model).toBe(MODEL);
  // The key file changed after the service read it: the adapter reads the
  // file itself and checks the model that it holds now.
  const checked: ClaudeModel = "claude-opus-5-5";
  keys.files.set(CONNECTION_1, {
    deviceId: DEVICE_ID,
    key: SENTINEL_KEY,
    model: checked,
  });
  check.answer = providerCheckVerdict("accepted", checked);
  const calls = keys.calls.length;
  expect(await harness.service.checkConnection(CONNECTION_1)).toEqual({
    outcome: "ok",
    verdict: "accepted",
  });
  await settle();
  expect(checks.entries).toEqual([
    {
      providerConnectionId: CONNECTION_1,
      model: checked,
      verdict: "accepted",
      at: CHECKED_AT,
    },
  ]);
  // The service read the key file again, so the row compares the verdict
  // with the model that the file holds now, and it applies.
  expect(keys.calls.slice(calls)).toEqual([`check:${CONNECTION_1}`]);
  expect(harness.service.state().connections[0]?.model).toBe(checked);
  expect(statuses(harness)).toEqual(["accepted"]);

  // A model that does not fit the connection's kind is kept as none, and
  // so applies to no model that is stored.
  check.answer = providerCheckVerdict("accepted", CODEX_MODEL);
  expect(await harness.service.checkConnection(CONNECTION_1)).toEqual({
    outcome: "ok",
    verdict: "accepted",
  });
  await settle();
  expect(checks.entries[0]?.model).toBeNull();
  expect(statuses(harness)).toEqual(["not_checked"]);
});

test("a refusal of the adapter that says what the key file holds reads that file again, so the status follows it", async () => {
  const cases: [
    "credential_missing" | "model_missing" | "unreadable",
    (keys: FakeKeys) => void,
    string,
  ][] = [
    [
      "credential_missing",
      (keys) => {
        keys.files.delete(CONNECTION_1);
      },
      "credential_missing",
    ],
    [
      "model_missing",
      (keys) => {
        keys.files.set(CONNECTION_1, {
          deviceId: DEVICE_ID,
          key: SENTINEL_KEY,
          model: null,
        });
      },
      "model_missing",
    ],
    [
      "unreadable",
      (keys) => {
        keys.failures.check = "unreadable";
      },
      "unknown",
    ],
  ];
  for (const [reason, change, status] of cases) {
    const check = new FakeCheck();
    check.answer = providerKeyCheckRefused(reason);
    const { harness, keys } = await readyCheckable({ check: check.check });
    // The file changed after the service read it, as the adapter found.
    change(keys);
    const calls = keys.calls.length;
    expect(await harness.service.checkConnection(CONNECTION_1), reason).toEqual(
      { outcome: "refused", reason, retryAfterMs: null },
    );
    await settle();
    expect(keys.calls.slice(calls), reason).toEqual([`check:${CONNECTION_1}`]);
    expect(statuses(harness), reason).toEqual([status]);
  }

  // Any other refusal says nothing of the file, which is not read again.
  for (const reason of ["invalid", "not_listed", "unsupported"] as const) {
    const check = new FakeCheck();
    check.answer = providerKeyCheckRefused(reason);
    const { harness, keys } = await readyCheckable({ check: check.check });
    const calls = keys.calls.length;
    await harness.service.checkConnection(CONNECTION_1);
    await settle();
    expect(keys.calls.slice(calls), reason).toEqual([]);
  }
});

test("no write of the check file starts before its first read answered", async () => {
  const checks = new FakeCheckStore();
  checks.held.add("read");
  const check = new FakeCheck();
  const { harness } = checkable({ check: check.check, checks });
  await harness.ready(ONE);
  await settle();
  expect(await harness.service.checkConnection(CONNECTION_1)).toEqual({
    outcome: "ok",
    verdict: "accepted",
  });
  await settle();
  // The verdict is shown at once, and waits for the read to be written.
  expect(statuses(harness)).toEqual(["accepted"]);
  expect(checks.events).toEqual(["read"]);
  expect(checks.writes).toEqual([]);

  checks.release();
  await settle();
  expect(checks.events).toEqual(["read", "read done", "write", "write done"]);
  expect(checks.entries.map((entry) => entry.verdict)).toEqual(["accepted"]);

  // A read that fails lets the writes go on as well.
  const failing = new FakeCheckStore();
  failing.held.add("read");
  failing.readFails = true;
  const { harness: second } = checkable({
    check: check.check,
    checks: failing,
  });
  await second.ready(ONE);
  await settle();
  await second.service.checkConnection(CONNECTION_1);
  await settle();
  expect(failing.writes).toEqual([]);
  failing.release();
  await settle();
  expect(failing.entries.map((entry) => entry.verdict)).toEqual(["accepted"]);
});

test("a verdict recorded just before the close is still written after it", async () => {
  const check = new FakeCheck();
  const checks = new FakeCheckStore();
  const { harness } = await readyCheckable({ check: check.check, checks });
  checks.held.add("write");
  expect(await harness.service.checkConnection(CONNECTION_1)).toEqual({
    outcome: "ok",
    verdict: "accepted",
  });
  await settle();
  expect(checks.writes).toHaveLength(1);
  // A second verdict while the first write is on its way, then the quit.
  check.answer = providerCheckVerdict("key_refused", MODEL);
  expect(await harness.service.checkConnection(CONNECTION_1)).toEqual({
    outcome: "ok",
    verdict: "key_refused",
  });
  await settle();
  harness.service.close();
  checks.held.clear();
  checks.release();
  await settle();
  await settle();
  expect(checks.writes.map((entries) => entries[0]?.verdict)).toEqual([
    "accepted",
    "key_refused",
  ]);
  expect(checks.entries.map((entry) => entry.verdict)).toEqual(["key_refused"]);
});

test("a verdict recorded before the file's first read answered keeps the file's other verdicts, also when the service closed meanwhile", async () => {
  const checks = new FakeCheckStore();
  checks.entries = [
    {
      providerConnectionId: CONNECTION_2,
      model: MODEL,
      verdict: "key_refused",
      at: AT,
    },
  ];
  checks.held.add("read");
  const check = new FakeCheck();
  const { harness } = checkable({ check: check.check, checks });
  await harness.ready(TWO);
  await settle();
  expect(await harness.service.checkConnection(CONNECTION_1)).toEqual({
    outcome: "ok",
    verdict: "accepted",
  });
  await settle();
  harness.service.close();
  checks.release();
  await settle();
  await settle();
  // The write replaces the file, so it holds the file's verdict too.
  expect(
    checks.entries
      .map((entry) => [entry.providerConnectionId, entry.verdict])
      .sort(),
  ).toEqual([
    [CONNECTION_1, "accepted"],
    [CONNECTION_2, "key_refused"],
  ]);
});

/** The verdict of the key that `checkable` holds, as the file has it. */
const OLD_VERDICT: ProviderCheckEntry = {
  providerConnectionId: CONNECTION_1,
  model: MODEL,
  verdict: "accepted",
  at: AT,
};
const NEW_KEY = `${SENTINEL_KEY}-new`;

/** A service whose stored key was checked before this start. */
async function checkedBefore(checks: FakeCheckStore): Promise<{
  harness: Harness;
  keys: FakeKeys;
}> {
  checks.entries = [OLD_VERDICT];
  const made = checkable({ check: new FakeCheck().check, checks });
  await made.harness.ready(ONE);
  await settle();
  expect(statuses(made.harness)).toEqual(["accepted"]);
  return made;
}

/** What the next start shows with the files as they are now. */
async function afterRestart(
  keys: FakeKeys,
  checks: FakeCheckStore,
): Promise<{ status: string | undefined; checkedAt: string | null }> {
  const files = new FakeCheckStore();
  files.entries = checks.entries;
  const harness = new Harness(accountStatus(), "connected", keys, {
    checks: files,
  });
  await harness.ready(ONE);
  await settle();
  const [entry] = harness.service.state().connections;
  return { status: entry?.status, checkedAt: entry?.checkedAt ?? null };
}

test("a key is replaced only once the file no longer holds the verdict of the key before it, so that a stop at any moment leaves no verdict for the new key", async () => {
  const checks = new FakeCheckStore();
  const { harness, keys } = await checkedBefore(checks);
  checks.held.add("write");
  keys.held.add("save");
  const saving = harness.service.saveKey(CONNECTION_1, NEW_KEY, MODEL);
  await settle();
  // The write of the file is on its way: the old key is still the stored one,
  // and no check and no other key action comes between.
  expect(checks.writes).toEqual([[]]);
  expect(keys.calls.filter((call) => call.startsWith("save:"))).toEqual([]);
  expect(await harness.service.checkConnection(CONNECTION_1)).toMatchObject({
    reason: "busy",
  });
  expect(await harness.service.removeKey(CONNECTION_1)).toMatchObject({
    reason: "busy",
  });

  checks.held.clear();
  checks.release();
  await vi.waitFor(() => expect(keys.waiting).toHaveLength(1));
  expect(checks.entries).toEqual([]);
  keys.held.clear();
  keys.release();
  expect(await saving).toEqual({ outcome: "ok" });
  await settle();
  expect(keys.files.get(CONNECTION_1)?.key).toBe(NEW_KEY);
  expect(statuses(harness)).toEqual(["not_checked"]);
  expect(await afterRestart(keys, checks)).toEqual({
    status: "not_checked",
    checkedAt: null,
  });
});

test("a check file that cannot be written does not keep a key from being replaced, and the write is tried again until the old verdict is out of the file", async () => {
  const checks = new FakeCheckStore();
  const { harness, keys } = await checkedBefore(checks);
  checks.writeFails = true;
  expect(await harness.service.saveKey(CONNECTION_1, NEW_KEY, MODEL)).toEqual({
    outcome: "ok",
  });
  await settle();
  expect(keys.files.get(CONNECTION_1)?.key).toBe(NEW_KEY);
  expect(statuses(harness)).toEqual(["not_checked"]);
  expect(harness.logs).toEqual([
    "The provider connection checks could not be kept.",
  ]);

  // The wait doubles with each failure.
  expect(harness.openTimers().map((timer) => timer.delayMs)).toEqual([1_000]);
  harness.fire();
  await settle();
  expect(harness.openTimers().map((timer) => timer.delayMs)).toEqual([2_000]);

  // Another replacement does not wait for that time, and tries at once.
  const writes = checks.writes.length;
  checks.writeFails = false;
  expect(
    await harness.service.saveKey(CONNECTION_1, SENTINEL_KEY, MODEL),
  ).toEqual({ outcome: "ok" });
  expect(checks.writes).toHaveLength(writes + 1);
  expect(checks.entries).toEqual([]);
  await settle();
  expect(harness.openTimers()).toEqual([]);
  expect((await afterRestart(keys, checks)).status).toBe("not_checked");

  // The verdict of the new key is kept like any other, and a write that
  // failed waits as long as after a first failure again.
  checks.writeFails = true;
  await harness.service.checkConnection(CONNECTION_1);
  await settle();
  expect(checks.entries).toEqual([]);
  expect(harness.openTimers().map((timer) => timer.delayMs)).toEqual([1_000]);
  checks.writeFails = false;
  harness.fire();
  await settle();
  expect(checks.entries.map((entry) => entry.at)).toEqual([CHECKED_AT]);
  expect(harness.openTimers()).toEqual([]);
});

test("a close writes the check file once more when its last write failed, and waits for no other time", async () => {
  const checks = new FakeCheckStore();
  const { harness, keys } = await checkedBefore(checks);
  checks.writeFails = true;
  await harness.service.saveKey(CONNECTION_1, NEW_KEY, MODEL);
  await settle();
  const writes = checks.writes.length;
  checks.writeFails = false;
  harness.service.close();
  await settle();
  expect(checks.writes).toHaveLength(writes + 1);
  expect(checks.entries).toEqual([]);
  expect(harness.openTimers()).toEqual([]);
  expect((await afterRestart(keys, checks)).status).toBe("not_checked");

  // Nothing is tried again after the close.
  const failing = new FakeCheckStore();
  const { harness: closing } = await checkedBefore(failing);
  failing.writeFails = true;
  await closing.service.saveKey(CONNECTION_1, NEW_KEY, MODEL);
  await settle();
  closing.service.close();
  await settle();
  expect(closing.openTimers()).toEqual([]);
});

test("a write of the check file that is on its way at the close and then fails is tried once more, before the new key is stored, and not again after that", async () => {
  for (const [secondFails, status] of [
    [false, "not_checked"],
    // The file still holds the old verdict then, and names no key.
    [true, "accepted"],
  ] as const) {
    const checks = new FakeCheckStore();
    const { harness, keys } = await checkedBefore(checks);
    checks.held.add("write");
    const saving = harness.service.saveKey(CONNECTION_1, NEW_KEY, MODEL);
    await settle();
    expect(checks.writes).toHaveLength(1);
    harness.service.close();
    checks.writeFails = true;
    checks.release();
    await settle();
    expect(checks.writes).toHaveLength(2);
    expect(keys.calls.filter((call) => call.startsWith("save:"))).toEqual([]);

    checks.writeFails = secondFails;
    checks.held.clear();
    checks.release();
    expect(await saving).toEqual({ outcome: "ok" });
    await settle();
    expect(keys.files.get(CONNECTION_1)?.key).toBe(NEW_KEY);
    expect(checks.writes).toHaveLength(2);
    expect(harness.openTimers()).toEqual([]);
    expect((await afterRestart(keys, checks)).status).toBe(status);
  }
});

test("a new key that cannot be stored leaves the key before it not checked", async () => {
  const checks = new FakeCheckStore();
  const { harness, keys } = await checkedBefore(checks);
  keys.failures.save = "write_failed";
  expect(
    await harness.service.saveKey(CONNECTION_1, NEW_KEY, MODEL),
  ).toMatchObject({ outcome: "refused", reason: "failed" });
  await settle();
  expect(keys.files.get(CONNECTION_1)?.key).toBe(SENTINEL_KEY);
  expect(statuses(harness)).toEqual(["not_checked"]);
  expect(checks.entries).toEqual([]);
});

test("a key replaced before the check file was read, or after that read failed, gets no verdict from the file", async () => {
  const reading = new FakeCheckStore();
  reading.entries = [OLD_VERDICT];
  reading.held.add("read");
  const early = checkable({ checks: reading });
  await early.harness.ready(ONE);
  await settle();
  const saving = early.harness.service.saveKey(CONNECTION_1, NEW_KEY, MODEL);
  await settle();
  reading.held.clear();
  reading.release();
  expect(await saving).toEqual({ outcome: "ok" });
  await settle();
  expect(statuses(early.harness)).toEqual(["not_checked"]);
  expect(reading.entries).toEqual([]);

  const unreadable = new FakeCheckStore();
  unreadable.entries = [OLD_VERDICT];
  unreadable.readFails = true;
  const blind = checkable({ checks: unreadable });
  await blind.harness.ready(ONE);
  await settle();
  expect(
    await blind.harness.service.saveKey(CONNECTION_1, NEW_KEY, MODEL),
  ).toEqual({ outcome: "ok" });
  await settle();
  expect(await afterRestart(blind.keys, unreadable)).toEqual({
    status: "not_checked",
    checkedAt: null,
  });
});

test("while a replacement waits for the check file, a connection that was removed or left the list, or another device, ends it before the key is stored, and a sign-out does not", async () => {
  for (const [meanwhile, answer, stored] of [
    ["removed", { outcome: "refused", reason: "not_listed" }, undefined],
    // The sign-out drops the list, but the connection stays removed.
    [
      "removed, signed out",
      { outcome: "refused", reason: "not_listed" },
      undefined,
    ],
    // The list says that the connection is gone, so its old key goes too.
    ["left the list", { outcome: "refused", reason: "not_listed" }, undefined],
    ["other device", { outcome: "refused", reason: "not_signed_in" }, "old"],
    ["signed out", { outcome: "ok" }, "new"],
  ] as const) {
    const checks = new FakeCheckStore();
    const { harness, keys } = await checkedBefore(checks);
    checks.held.add("write");
    const saving = harness.service.saveKey(CONNECTION_1, NEW_KEY, MODEL);
    await settle();
    if (meanwhile.startsWith("removed")) {
      const removing = harness.service.remove(CONNECTION_1);
      harness.writes[0]?.answer({ ok: true, value: null });
      expect(await removing).toEqual({ outcome: "ok" });
    }
    if (meanwhile === "left the list") {
      harness.setConnection("offline");
      harness.setConnection("connected");
      await harness.ready(listOf());
    }
    if (meanwhile.endsWith("signed out")) {
      harness.setAccount(SIGNED_OUT);
    }
    if (meanwhile === "other device") {
      harness.setAccount(accountStatus({}, OTHER_DEVICE_ID));
    }
    checks.held.clear();
    checks.release();
    expect(await saving, meanwhile).toMatchObject(answer);
    const key = keys.files.get(CONNECTION_1)?.key;
    expect(
      key === undefined ? undefined : key === NEW_KEY ? "new" : "old",
      meanwhile,
    ).toBe(stored);
  }
});

test("end to end, a 401 whose body repeats the key reaches no state, result, log, record, or IPC answer", async () => {
  const PROVIDER_TEXT = "invalid x-api-key";
  let requests = 0;
  const fetch: ClaudeFetch = async () => {
    requests += 1;
    return new Response(
      JSON.stringify({
        type: "error",
        error: {
          type: "authentication_error",
          message: `${PROVIDER_TEXT}: ${SENTINEL_KEY}`,
        },
        request_id: `req_${SENTINEL_KEY}`,
      }),
      { status: 401, headers: { "content-type": "application/json" } },
    );
  };
  const keys = new FakeKeys();
  keys.files.set(CONNECTION_1, {
    deviceId: DEVICE_ID,
    key: SENTINEL_KEY,
    model: MODEL,
  });
  let harness: Harness | null = null;
  const credentials = createClaudeCredentialLoader({
    keys: {
      read: (binding) => {
        const file = keys.files.get(binding.providerConnectionId);
        if (file === undefined || file.deviceId !== binding.deviceId) {
          return Promise.reject(new ProviderKeyError("missing"));
        }
        return Promise.resolve({ key: file.key, model: file.model ?? null });
      },
    },
    deviceId: () => DEVICE_ID,
    connectionKind: (id) => harness?.service.connectionKind(id) ?? null,
  });
  const check = createProviderKeyCheckRegistry({
    claude: createClaudeKeyCheck({
      credentials,
      client: createAnthropicClientFactory({ fetch }),
    }),
  });
  const checks = new FakeCheckStore();
  const consoleCalls: unknown[] = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      consoleCalls.push(args);
    });
  }
  try {
    harness = new Harness(accountStatus(), "connected", keys, {
      check,
      checks,
    });
    await harness.ready(ONE);
    await settle();

    // The real IPC handler, called as the renderer calls it.
    const appUrl = "http://localhost:5173/";
    const handlers = new Map<string, IpcInvokeListener>();
    const ipcErrors: unknown[] = [];
    const ipc = registerProviderConnectionIpc(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      appUrl,
      {
        service: harness.service,
        scheduleTimer: () => () => undefined,
        onError: (message, error) => ipcErrors.push([message, error]),
      },
    );
    const appFrame: IpcFrame = {
      url: appUrl,
      parent: null,
      detached: false,
      isDestroyed: () => false,
    };
    const sender: StatusReceiver = {
      mainFrame: appFrame,
      isDestroyed: () => false,
      send: () => undefined,
      once: () => undefined,
    };
    const call = (channel: string, ...args: unknown[]) =>
      handlers.get(channel)?.({ senderFrame: appFrame, sender }, ...args);

    const result = await call(
      INVOKE_CHANNELS.checkProviderConnection,
      CONNECTION_1,
    );
    await settle();
    expect(result).toEqual({ outcome: "ok", verdict: "key_refused" });
    expect(requests).toBe(1);
    const view = await call(INVOKE_CHANNELS.getProviderConnections);
    expect(statuses(harness)).toEqual(["key_refused"]);
    ipc.close();

    const everything = [
      exposed(harness, result, view),
      JSON.stringify(checks.writes),
      JSON.stringify(checks.entries),
      JSON.stringify(ipcErrors),
      JSON.stringify(consoleCalls),
    ].join("\n");
    for (const value of [SENTINEL_KEY, PROVIDER_TEXT, "authentication_error"]) {
      expect(everything).not.toContain(value);
    }
  } finally {
    harness?.service.close();
    vi.restoreAllMocks();
  }
});

test("end to end, a Codex connection's 401 whose body repeats the key reaches no state, result, log, record, or IPC answer", async () => {
  const PROVIDER_TEXT = "Incorrect API key provided";
  const requests: { method: string; url: string; auth: string | null }[] = [];
  const fetch: CodexFetch = async (input, init) => {
    requests.push({
      method: init?.method ?? "GET",
      url:
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
      auth: new Headers(init?.headers).get("authorization"),
    });
    return new Response(
      JSON.stringify({
        error: {
          message: `${PROVIDER_TEXT}: ${SENTINEL_KEY}`,
          type: "invalid_request_error",
          param: null,
          code: "invalid_api_key",
        },
      }),
      {
        status: 401,
        headers: {
          "content-type": "application/json",
          "x-request-id": `req_${SENTINEL_KEY}`,
        },
      },
    );
  };
  const keys = new FakeKeys();
  keys.files.set(CONNECTION_1, {
    deviceId: DEVICE_ID,
    key: SENTINEL_KEY,
    model: CODEX_MODEL,
  });
  let harness: Harness | null = null;
  const credentials = createCodexCredentialLoader({
    keys: {
      read: (binding) => {
        const file = keys.files.get(binding.providerConnectionId);
        if (file === undefined || file.deviceId !== binding.deviceId) {
          return Promise.reject(new ProviderKeyError("missing"));
        }
        return Promise.resolve({ key: file.key, model: file.model ?? null });
      },
    },
    deviceId: () => DEVICE_ID,
    connectionKind: (id) => harness?.service.connectionKind(id) ?? null,
  });
  const check = createProviderKeyCheckRegistry({
    codex: createCodexKeyCheck({
      credentials,
      client: createOpenAIClientFactory({ fetch }),
    }),
  });
  const checks = new FakeCheckStore();
  const consoleCalls: unknown[] = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      consoleCalls.push(args);
    });
  }
  try {
    harness = new Harness(accountStatus(), "connected", keys, {
      check,
      checks,
    });
    await harness.ready(
      listOf(connection(CONNECTION_1, "Work laptop", "codex")),
    );
    await settle();

    // The real IPC handler, called as the renderer calls it.
    const appUrl = "http://localhost:5173/";
    const handlers = new Map<string, IpcInvokeListener>();
    const ipcErrors: unknown[] = [];
    const ipc = registerProviderConnectionIpc(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      appUrl,
      {
        service: harness.service,
        scheduleTimer: () => () => undefined,
        onError: (message, error) => ipcErrors.push([message, error]),
      },
    );
    const appFrame: IpcFrame = {
      url: appUrl,
      parent: null,
      detached: false,
      isDestroyed: () => false,
    };
    const sender: StatusReceiver = {
      mainFrame: appFrame,
      isDestroyed: () => false,
      send: () => undefined,
      once: () => undefined,
    };
    const call = (channel: string, ...args: unknown[]) =>
      handlers.get(channel)?.({ senderFrame: appFrame, sender }, ...args);

    const result = await call(
      INVOKE_CHANNELS.checkProviderConnection,
      CONNECTION_1,
    );
    await settle();
    expect(result).toEqual({ outcome: "ok", verdict: "key_refused" });
    // One request, to OpenAI's Models API for the chosen model, with the
    // key as its bearer credential, and no retry.
    expect(requests).toEqual([
      {
        method: "GET",
        url: `https://api.openai.com/v1/models/${CODEX_MODEL}`,
        auth: `Bearer ${SENTINEL_KEY}`,
      },
    ]);
    const view = await call(INVOKE_CHANNELS.getProviderConnections);
    expect(statuses(harness)).toEqual(["key_refused"]);
    ipc.close();

    const everything = [
      exposed(harness, result, view),
      JSON.stringify(checks.writes),
      JSON.stringify(checks.entries),
      JSON.stringify(ipcErrors),
      JSON.stringify(consoleCalls),
    ].join("\n");
    for (const value of [SENTINEL_KEY, PROVIDER_TEXT, "invalid_api_key"]) {
      expect(everything).not.toContain(value);
    }
  } finally {
    harness?.service.close();
    vi.restoreAllMocks();
  }
});
