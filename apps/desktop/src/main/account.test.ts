import {
  type AgentId,
  API_ERROR_CODES,
  type AuthChallengeFrame,
  type AuthResponseFrame,
  type DeviceId,
  GITHUB_LOGIN_PATTERN,
  type JoinRequestId,
  LIMITS,
  type MemberId,
  type MessageId,
  type ProjectId,
  type ProviderConnectionId,
  type RunId,
  type UserId,
  type WorkspaceId,
} from "@mymandev/protocol";
import { describe, expect, test, vi } from "vitest";
import {
  ACCOUNT_LIMITS,
  AccountStatusSchema,
  DEVICE_LIST_ACTION_FAILURES,
  type AccountStatus,
  type OtherDeviceRevocation,
  type SignInOutcomeCode,
} from "../shared/ipc-contract.ts";
import {
  type AccountServiceOptions,
  type AccountSession,
  type AccountSystem,
  createAccountService,
  FORGET_CONFIRMATION,
  FORGET_CONFIRMATION_DETAILS,
  forgetConfirmationDetail,
  forgetConfirmationMessage,
  type ForgetRemoval,
  forgetConfirmed,
  KEY_LOAD_RETRY_BASE_MS,
  KEY_LOAD_RETRY_LIMIT,
  SIGN_IN_START_COOLDOWN_MS,
  signInOutcomeView,
  UNLOCK_DELAY_MAX_MS,
  unlockDelayMs,
} from "./account.ts";
import {
  deviceListActionFailure,
  dialogTimeFormat,
  LIFT_REGISTRATION_LOCK_CONFIRMATION,
  liftRegistrationLockConfirmationMessage,
  liftRegistrationLockConfirmed,
  type OtherDevice,
  REVOKE_DEVICE_CONFIRMATIONS,
  revokeDeviceConfirmationMessage,
  revokeDeviceConfirmed,
} from "./account-session.ts";
import { createRunAnswerPoster } from "./agents/run-answer.ts";
import {
  DeviceKeyError,
  type DeviceKeyErrorCode,
} from "./device-key/errors.ts";
import { PASSPHRASE_MAX_CHARACTERS } from "./device-key/key-file.ts";
import type { DeviceKeys, DeviceKeyStatus } from "./device-key/store.ts";
import type { DeviceRecord, DeviceRecordRead } from "./device-record.ts";
import {
  ACTION_RATE_LIMITED_WAIT_MS,
  RUN_DAILY_LIMIT_WAIT_MS,
  WORKSPACE_ACTION_BUDGET,
  WORKSPACE_ACTIONS,
} from "./api-actions.ts";
import { WORKSPACE_READS } from "./api-reads.ts";
import type {
  AuthorizedRequest,
  DeviceList,
  DeviceRefusalResult,
  DeviceSessionState,
  SessionAccount,
  SessionResult,
} from "./session/session.ts";
import {
  SIGN_IN_FAILURE_REASONS,
  SIGN_IN_URL_WARNING,
  UNCERTAIN_REFUSAL_CODES,
  type SignInOutcome,
  type SignInStart,
} from "./sign-in/flow.ts";
import { SIGN_IN_LISTENER_ERRORS } from "./sign-in/listener.ts";

const DEVICE_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3" as DeviceId;
const OTHER_DEVICE_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192b7" as DeviceId;
const USER_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a4" as UserId;
const PUBLIC_KEY = "ab".repeat(32);
/** The key that replaces the one of `RECORD` while a replacement is pending. */
const NEW_PUBLIC_KEY = "cd".repeat(32);
const AUTHORIZE_URL =
  "https://api.mymandev.example/auth/github/authorize?code_challenge=c&state=s";
const PASSPHRASE = "correct horse battery staple";

const RECORD: DeviceRecord = Object.freeze({
  deviceId: DEVICE_ID,
  userId: USER_ID,
  login: "octocat",
  displayName: "The Octocat",
  signInExpiresAt: "2026-12-02T10:00:00.000Z",
  publicKey: PUBLIC_KEY,
});

const SESSION_ACCOUNT: SessionAccount = Object.freeze({
  deviceId: DEVICE_ID,
  userId: USER_ID,
  login: "octocat",
  displayName: "The Octocat",
  signInExpiresAt: "2026-12-02T10:00:00.000Z",
});

const SESSION_SIGNED_IN: DeviceSessionState = Object.freeze({
  kind: "signed_in",
  account: SESSION_ACCOUNT,
});

/** The device record could not be read, so nothing is known of the device. */
const UNREAD_RECORD = Object.freeze({
  kind: "unavailable",
  reason: "record_unreadable",
} as const satisfies DeviceSessionState);

const DEVICE_ITEM = Object.freeze({
  id: DEVICE_ID,
  label: "Mac",
  platform: "macos",
  createdAt: "2026-10-01T10:00:00.000Z",
  lastSeenAt: "2026-11-02T09:00:00.000Z",
  lastSignInAt: "2026-11-01T10:00:00.000Z",
  signInExpiresAt: "2026-12-01T10:00:00.000Z",
  revokedAt: null,
  current: true,
} as const);

/** The session's answer of the device list: this device, and no lock. */
const DEVICE_LIST: DeviceList = Object.freeze({
  devices: Object.freeze([DEVICE_ITEM]),
  registrationLockedUntil: null,
}) as unknown as DeviceList;

const CHALLENGE: AuthChallengeFrame = Object.freeze({
  protocolVersion: 0,
  type: "auth.challenge",
  nonce: "n".repeat(43),
  connectionId: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192c1",
} as AuthChallengeFrame);

const AUTH_RESPONSE: AuthResponseFrame = Object.freeze({
  protocolVersion: 0,
  type: "auth.response",
  deviceId: DEVICE_ID,
  signature: "s".repeat(86),
} as AuthResponseFrame);

const WORKSPACE_LIST = Object.freeze({ workspaces: [] });
/** The answer of a read or a write that the service held back without sending it (#318). */
const HELD_BACK = Object.freeze({
  ok: false,
  reason: "unavailable",
  heldBack: true,
});
/** A read that was sent, and whose answer an account action overtook. */
const OVERTAKEN = Object.freeze({
  ok: false,
  reason: "unavailable",
  overtaken: true,
});
const WORKSPACE_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192d1" as WorkspaceId;
const PROJECT_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192e1" as ProjectId;

const SIGNED_IN_OUTCOME: SignInOutcome = Object.freeze({
  kind: "signed_in",
  account: Object.freeze({
    userId: USER_ID,
    login: "hubot",
    displayName: "Hubot",
    deviceId: OTHER_DEVICE_ID,
    signInExpiresAt: "2026-12-02T10:00:00.000Z",
  }),
  newDevice: true,
  login: "hubot",
});

/** A started sign-in whose outcome the test settles. */
function startedSignIn(opened = true) {
  let settle: (outcome: SignInOutcome) => void = () => undefined;
  const outcome = new Promise<SignInOutcome>((resolve) => {
    settle = resolve;
  });
  let cancels = 0;
  const base = {
    started: true as const,
    pairingCode: "042137",
    cancel: () => {
      cancels += 1;
      settle({ kind: "cancelled" });
    },
    outcome,
  };
  const start: SignInStart = opened
    ? { ...base, opened: true }
    : {
        ...base,
        opened: false,
        authorizeUrl: AUTHORIZE_URL,
        warning: SIGN_IN_URL_WARNING,
      };
  return {
    start,
    settle: (value: SignInOutcome) => settle(value),
    cancels: () => cancels,
  };
}

interface Harness {
  readonly service: ReturnType<typeof createAccountService>;
  /** Every step of the fakes and the service, in order. */
  readonly log: string[];
  readonly statuses: AccountStatus[];
  readonly errors: string[];
  flows: number;
  focused: number;
  record: DeviceRecordRead | Error;
  keyStatus: DeviceKeyStatus | Error;
  /** What `load` does with the passphrase it got, or undefined without one. */
  load: (passphrase: string | undefined) => Promise<void>;
  /** What the flow's `start` resolves with. */
  start: () => Promise<SignInStart>;
  /** The `openBrowser` option of every `start` of the flow, in order. */
  readonly openBrowser: (boolean | undefined)[];
  /** The `onCallback` that the service passed to the last `start`. */
  callback: (() => void) | undefined;
  /**
   * The answer of the native confirmation of "This is not me", which gets
   * the case that the service chose.
   */
  confirm: (login: string, removal: ForgetRemoval) => Promise<boolean>;
  /** The service's clock in milliseconds. */
  clock: number;
  /** The service's timers that wait, in the order in which it started them. */
  readonly timers: {
    readonly delayMs: number;
    readonly callback: () => void;
  }[];
  recordDelete: () => Promise<void>;
  markerDelete: () => Promise<void>;
  keyDelete: () => Promise<void>;
  /** The answer of the native confirmation of removing this device. */
  confirmRemoval: (login: string) => Promise<boolean>;
  /** The answer of the native confirmation of revoking another device. */
  confirmRevoke: (
    login: string,
    device: OtherDevice,
    reason: OtherDeviceRevocation,
  ) => Promise<boolean>;
  /** The answer of the native confirmation of lifting the registration lock. */
  confirmLift: (login: string) => Promise<boolean>;
  /** What the session's `revokeOtherDevice` answers. */
  revokeOther: () => Promise<SessionResult<null>>;
  /** What the session's `liftRegistrationLock` answers. */
  liftLock: () => Promise<SessionResult<null>>;
  /** What the session's `removalAsksApi` answers. */
  removalAsks: () => Promise<boolean>;
  /** What the session's `replacementGraceEnd` answers. */
  graceEnd: () => Promise<string | null>;
  /** What the session's `lostKeyWaitEnd` answers. */
  lostKeyEnd: () => Promise<string | null>;
  /** How often the service asked the session's `lostKeyWaitEnd`. */
  lostKeyAsks: number;
  /** When set, every read of the record waits for it. */
  readGate: Promise<void> | null;
  /** How often local execution was stopped. */
  stopped: number;
  /** The state of the fake device session, which `state` and `refresh` return. */
  sessionState: DeviceSessionState;
  /**
   * The state that `refresh` moves to, as the real session moves from
   * `starting` at startup; undefined keeps the state.
   */
  refreshTo: DeviceSessionState | undefined;
  /** Sets the session's state and calls its listeners, as the session does. */
  emit: (state: DeviceSessionState) => void;
  /** Tells the session's listeners that the deletion of a gone device ended. */
  endDeletion: () => void;
  authenticate: () => Promise<SessionResult<SessionAccount>>;
  signOut: () => Promise<SessionResult<"reported" | "pending" | "not_saved">>;
  reportSignOut: () => Promise<SessionResult<"reported" | "pending">>;
  removeDevice: () => Promise<SessionResult<"removed" | "pending">>;
  listDevices: () => Promise<SessionResult<DeviceList>>;
  /** The answers of the session's `signWebSocketChallenge`, one per call. */
  signChallenge: () => Promise<SessionResult<AuthResponseFrame>>;
  /** What the session's `request` answers. */
  request: (
    call: AuthorizedRequest<unknown>,
  ) => Promise<SessionResult<unknown>>;
  /** Every request that reached the session's `request`, in order. */
  readonly requests: AuthorizedRequest<unknown>[];
  /** What the session's `deviceRefused` does; it moves to the state it returns. */
  refuseDevice: (
    code: string,
    deviceId: DeviceId,
  ) => Promise<DeviceRefusalResult>;
  /** What the session's `deviceAccepted` does and answers. */
  acceptDevice: (
    deviceId: DeviceId,
    signInExpiresAt: string,
  ) => Promise<boolean>;
  createSession: () => AccountSession;
}

/**
 * The keys that the store holds with `status`: the key of `RECORD`, which a
 * pending replacement makes the previous one.
 */
function keysOf(status: DeviceKeyStatus | Error): DeviceKeys | null {
  if (
    status instanceof Error ||
    status.protection === "none" ||
    !status.loaded
  ) {
    return null;
  }
  const key = (publicKey: string) => ({ publicKey, sign: () => "" });
  return status.replacementPending
    ? { current: key(NEW_PUBLIC_KEY), previous: key(PUBLIC_KEY) }
    : { current: key(PUBLIC_KEY), previous: null };
}

function harness(
  overrides: Partial<
    Pick<
      AccountServiceOptions,
      "apiOrigin" | "openSystem" | "scheduleTimer" | "stopLocalExecution"
    >
  > = {},
): Harness {
  const state = {
    log: [] as string[],
    statuses: [] as AccountStatus[],
    errors: [] as string[],
    flows: 0,
    focused: 0,
    record: { kind: "record", record: RECORD } as DeviceRecordRead | Error,
    keyStatus: {
      protection: "system",
      loaded: true,
      replacementPending: false,
      passphraseRequired: false,
    } as DeviceKeyStatus | Error,
    load: async () => undefined,
    start: async (): Promise<SignInStart> => startedSignIn().start,
    openBrowser: [] as (boolean | undefined)[],
    callback: undefined,
    confirm: async () => true,
    clock: 0,
    timers: [],
    recordDelete: async () => undefined,
    markerDelete: async () => undefined,
    keyDelete: async () => undefined,
    confirmRemoval: async () => true,
    confirmRevoke: async () => true,
    confirmLift: async () => true,
    revokeOther: async () => ({ ok: true, value: null }),
    liftLock: async () => ({ ok: true, value: null }),
    removalAsks: async () => true,
    graceEnd: async () => null,
    lostKeyEnd: async () => null,
    lostKeyAsks: 0,
    readGate: null,
    stopped: 0,
    sessionState: SESSION_SIGNED_IN,
    refreshTo: undefined,
    emit: () => undefined,
    endDeletion: () => undefined,
    authenticate: async () => ({ ok: true, value: SESSION_ACCOUNT }),
    signOut: async () => ({ ok: true, value: "reported" }),
    reportSignOut: async () => ({ ok: true, value: "reported" }),
    removeDevice: async () => ({ ok: true, value: "removed" }),
    listDevices: async () => ({ ok: true, value: DEVICE_LIST }),
    signChallenge: async () => ({ ok: true, value: AUTH_RESPONSE }),
    request: async () => ({ ok: true, value: WORKSPACE_LIST }),
    requests: [] as AuthorizedRequest<unknown>[],
    refuseDevice: async () => ({
      state: SESSION_SIGNED_IN,
      refusal: "stands",
    }),
    acceptDevice: async () => false,
  } as unknown as Omit<Harness, "service">;
  const sessionListeners = new Set<(state: DeviceSessionState) => void>();
  state.emit = (next) => {
    state.sessionState = next;
    for (const listener of [...sessionListeners]) {
      listener(next);
    }
  };
  const deletionListeners = new Set<() => void>();
  state.endDeletion = () => {
    for (const listener of [...deletionListeners]) {
      listener();
    }
  };
  // A fake of the device session that logs every call.
  state.createSession = () => {
    state.log.push("session create");
    return {
      state: () => state.sessionState,
      onChange: (listener) => {
        sessionListeners.add(listener);
        return () => {
          sessionListeners.delete(listener);
        };
      },
      onDeletionEnded: (listener) => {
        deletionListeners.add(listener);
        return () => {
          deletionListeners.delete(listener);
        };
      },
      refresh: async () => {
        state.log.push("session refresh");
        if (state.refreshTo !== undefined) {
          state.sessionState = state.refreshTo;
        }
        return state.sessionState;
      },
      readRecordAgain: async () => {
        state.log.push("session readRecordAgain");
      },
      close: () => {
        state.log.push("session close");
      },
      signInStarted: () => {
        state.log.push("session signInStarted");
      },
      signInFinished: async (outcome) => {
        const detail = (outcome as { reason?: string }).reason ?? outcome.code;
        state.log.push(
          `session signInFinished ${outcome.kind}${detail === undefined ? "" : ` ${detail}`}`,
        );
        return state.sessionState;
      },
      authenticate: async () => {
        state.log.push("session authenticate");
        return state.authenticate();
      },
      listDevices: async () => {
        state.log.push("session listDevices");
        return (await state.listDevices()) as never;
      },
      revokeOtherDevice: async (deviceId, reason) => {
        state.log.push(`session revokeOtherDevice ${deviceId} ${reason}`);
        return state.revokeOther();
      },
      liftRegistrationLock: async () => {
        state.log.push("session liftRegistrationLock");
        return state.liftLock();
      },
      signOut: async () => {
        state.log.push("session signOut");
        return state.signOut();
      },
      reportSignOut: async () => {
        state.log.push("session reportSignOut");
        return state.reportSignOut();
      },
      removeDevice: async () => {
        state.log.push("session removeDevice");
        return state.removeDevice();
      },
      removalAsksApi: () => state.removalAsks(),
      replacementGraceEnd: async () => {
        state.log.push("session replacementGraceEnd");
        return state.graceEnd();
      },
      // Not logged: the service reads it with the record after every
      // change of the session (#303).
      lostKeyWaitEnd: async () => {
        state.lostKeyAsks += 1;
        return state.lostKeyEnd();
      },
      signWebSocketChallenge: async () => {
        state.log.push("session signWebSocketChallenge");
        return state.signChallenge();
      },
      deviceRefused: async (code, deviceId) => {
        state.log.push(`session deviceRefused ${code}`);
        return state.refuseDevice(code, deviceId);
      },
      deviceAccepted: async (deviceId, signInExpiresAt) => {
        state.log.push(`session deviceAccepted ${signInExpiresAt}`);
        return state.acceptDevice(deviceId, signInExpiresAt);
      },
      request: async (call) => {
        state.log.push(`session request ${call.route.path}`);
        state.requests.push(call as AuthorizedRequest<unknown>);
        return (await state.request(
          call as AuthorizedRequest<unknown>,
        )) as never;
      },
    };
  };
  const system: AccountSystem = {
    keyStore: {
      load: async (options) => {
        state.log.push(
          options?.passphrase === undefined ? "load" : "load with passphrase",
        );
        await state.load(options?.passphrase);
        return null;
      },
      status: async () => {
        if (state.keyStatus instanceof Error) {
          throw state.keyStatus;
        }
        return state.keyStatus;
      },
      keys: () => keysOf(state.keyStatus),
      delete: async () => {
        state.log.push("delete key");
        await state.keyDelete();
      },
    },
    deviceRecords: {
      read: async () => {
        state.log.push("read record");
        await state.readGate;
        if (state.record instanceof Error) {
          throw state.record;
        }
        return state.record;
      },
      delete: async () => {
        state.log.push("delete record");
        await state.recordDelete();
      },
    },
    registrationMarkers: {
      delete: async () => {
        state.log.push("delete registration marker");
        await state.markerDelete();
      },
    },
    createFlow: () => {
      state.flows += 1;
      state.log.push(`create flow ${state.flows}`);
      return {
        start: (options) => {
          state.log.push("start");
          state.openBrowser.push(options?.openBrowser);
          state.callback = options?.onCallback;
          return state.start();
        },
        reset: () => {
          state.log.push("reset flow");
          return true;
        },
      };
    },
    createSession: () => state.createSession(),
  };
  const service = createAccountService({
    apiOrigin: { ok: true, origin: "https://api.mymandev.example" },
    openSystem: () => system,
    focusWindow: () => {
      state.focused += 1;
      state.log.push("focus");
    },
    confirmForget: (login, removal) => {
      state.log.push(`confirm ${login}`);
      return state.confirm(login, removal);
    },
    confirmRemoveDevice: (login) => {
      state.log.push(`confirm removal ${login}`);
      return state.confirmRemoval(login);
    },
    confirmRevokeDevice: (login, device, reason) => {
      state.log.push(`confirm revoke ${login} ${device.label} ${reason}`);
      return state.confirmRevoke(login, device, reason);
    },
    confirmLiftRegistrationLock: (login, lockedUntil) => {
      state.log.push(`confirm lift ${login} until ${lockedUntil}`);
      return state.confirmLift(login);
    },
    stopLocalExecution: () => {
      state.stopped += 1;
      state.log.push("stop local execution");
    },
    now: () => state.clock,
    scheduleTimer: (callback, delayMs) => {
      const timer = { delayMs, callback };
      state.timers.push(timer);
      return () => {
        const index = state.timers.indexOf(timer);
        if (index >= 0) {
          state.timers.splice(index, 1);
        }
      };
    },
    onError: (message) => state.errors.push(message),
    ...overrides,
  });
  service.onStatusChange((status) => {
    state.statuses.push(status);
    state.log.push(`status ${status.signIn.kind}`);
  });
  return Object.assign(state, { service }) as Harness;
}

async function settle(): Promise<void> {
  for (let index = 0; index < 10; index += 1) {
    await Promise.resolve();
  }
}

/** Resolves with the next status that `predicate` accepts. */
function nextStatus(
  h: Harness,
  predicate: (status: AccountStatus) => boolean,
): Promise<AccountStatus> {
  return new Promise((resolve) => {
    const end = h.service.onStatusChange((status) => {
      if (predicate(status)) {
        end();
        resolve(status);
      }
    });
  });
}

test("before the key is loaded, the status says so and every action waits", async () => {
  const h = harness();

  expect(h.service.status()).toEqual({
    revision: 0,
    account: { kind: "signed_out" },
    signIn: { kind: "idle" },
    lastOutcome: null,
    deviceKey: "loading",
    replacementPending: false,
    apiOrigin: "set",
    device: "starting",
  });
  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "refused",
    reason: "key_not_ready",
  });
  await expect(h.service.unlockDeviceKey(PASSPHRASE)).resolves.toEqual({
    outcome: "refused",
    reason: "busy",
  });
  await expect(h.service.forgetAccount()).resolves.toEqual({
    outcome: "refused",
    reason: "busy",
  });
  expect(h.service.cancelSignIn()).toBe(false);
  expect(h.log).toEqual([]);
});

test("initialize loads the key once, then reads the record, and shows only the login, the name, the device ID, and the sign-in expiry", async () => {
  const h = harness();

  await Promise.all([h.service.initialize(), h.service.initialize()]);
  await h.service.initialize();

  expect(h.log).toEqual([
    "load",
    "session create",
    "read record",
    "status idle",
    "session refresh",
  ]);
  expect(h.service.status()).toEqual({
    revision: 1,
    account: {
      kind: "signed_in",
      login: "octocat",
      displayName: "The Octocat",
      deviceId: DEVICE_ID,
      // D4 on #95: the end of the sign-in, from the record.
      signInExpiresAt: RECORD.signInExpiresAt,
    },
    signIn: { kind: "idle" },
    lastOutcome: null,
    deviceKey: "ready",
    replacementPending: false,
    apiOrigin: "set",
    device: "signed_in",
  });
  expect(JSON.stringify(h.service.status())).not.toMatch(
    new RegExp(`${USER_ID}|${PUBLIC_KEY}|userId|publicKey`),
  );
  expect(Object.isFrozen(h.service.status())).toBe(true);
  expect(AccountStatusSchema.parse(h.service.status())).toEqual(
    h.service.status(),
  );
});

test("sessionState is starting before the session exists, and then the session's state on every call", async () => {
  const h = harness();

  expect(h.service.sessionState()).toEqual({ kind: "starting" });

  await h.service.initialize();

  expect(h.service.sessionState()).toBe(SESSION_SIGNED_IN);
  const signedOut: DeviceSessionState = Object.freeze({
    kind: "signed_out",
    account: SESSION_ACCOUNT,
    reportPending: false,
  });
  h.emit(signedOut);
  expect(h.service.sessionState()).toBe(signedOut);
  // Read from the session, not from the last state that it published.
  h.sessionState = SESSION_SIGNED_IN;
  expect(h.service.sessionState()).toBe(SESSION_SIGNED_IN);
});

test("without a record, with a corrupt one, or with one that cannot be read, the installation is signed out", async () => {
  for (const [record, errors] of [
    [{ kind: "none" }, []],
    [{ kind: "corrupt" }, []],
    [new Error("EACCES"), ["The device record could not be read."]],
  ] as const) {
    const h = harness();
    h.record = record;
    if (record instanceof Error) {
      // The session reads the same file.
      h.sessionState = UNREAD_RECORD;
    }

    await h.service.initialize();

    expect(h.service.status().account).toEqual({ kind: "signed_out" });
    expect(h.service.status().deviceKey).toBe("ready");
    expect(h.errors).toEqual(errors);
  }
});

test("a read of the record that fails keeps the account of the device that was signed in, until the session signs it out", async () => {
  const h = harness();
  await h.service.initialize();
  const { account } = h.service.status();
  expect(account.kind).toBe("signed_in");

  h.record = new Error("EBUSY");
  h.emit(UNREAD_RECORD);
  await settle();
  // The session's read and the one here failed: the person did not sign out.
  expect(h.service.status()).toMatchObject({ account, device: "unavailable" });

  h.emit(SESSION_SIGNED_IN);
  await settle();
  expect(h.service.status()).toMatchObject({ account, device: "signed_in" });

  // Any other state asks the person for a sign-in, so nothing is claimed.
  h.emit({ kind: "sign_in_required", account: SESSION_ACCOUNT });
  await settle();
  expect(h.service.status()).toMatchObject({
    account: { kind: "signed_out" },
    device: "sign_in_required",
  });
});

test("a device whose record cannot be read is signed out by a corrupt record, a missing one, a sign-out, or This is not me", async () => {
  for (const [name, change, account] of [
    [
      "a corrupt record",
      (h: Harness) => {
        h.record = { kind: "corrupt" };
        h.emit(UNREAD_RECORD);
      },
      { kind: "signed_out" },
    ],
    [
      "no record",
      (h: Harness) => {
        h.record = { kind: "none" };
        h.emit(UNREAD_RECORD);
      },
      { kind: "signed_out" },
    ],
    [
      "a sign-out",
      (h: Harness) => {
        h.record = new Error("EBUSY");
        h.emit({ ...UNREAD_RECORD, signedOut: true } as DeviceSessionState);
      },
      { kind: "hidden" },
    ],
    [
      "This is not me",
      async (h: Harness) => {
        h.record = new Error("EBUSY");
        h.sessionState = UNREAD_RECORD;
        h.emit(UNREAD_RECORD);
        await settle();
        // The session finds it corrupt later, which is no other state.
        h.record = { kind: "corrupt" };
        await settle();
        expect(h.service.status().account.kind).toBe("signed_in");
        expect(await h.service.forgetAccount()).toMatchObject({
          outcome: "forgotten",
        });
      },
      { kind: "signed_out" },
    ],
  ] as const) {
    const h = harness();
    await h.service.initialize();
    await change(h);
    await settle();
    expect(h.service.status(), name).toMatchObject({
      account,
      device: "unavailable",
    });
  }
});

test("a system resume lets the session read an unread record again, and the close ends its waits, also of a session that is created later", async () => {
  const h = harness();
  // Before the session exists, there is nothing to read again.
  h.service.systemResumed();
  await h.service.initialize();
  h.log.length = 0;

  h.service.systemResumed();
  h.service.close();
  expect(h.log).toEqual(["session readRecordAgain", "session close"]);

  const early = harness();
  early.service.close();
  await early.service.initialize();
  expect(early.log.slice(0, 3)).toEqual([
    "load",
    "session create",
    "session close",
  ]);
});

test("a pending key replacement and the API origin reach the status", async () => {
  const h = harness();
  h.keyStatus = {
    protection: "system",
    loaded: true,
    replacementPending: true,
    passphraseRequired: false,
  };
  await h.service.initialize();
  expect(h.service.status().replacementPending).toBe(true);

  for (const [apiOrigin, state] of [
    [{ ok: false, reason: "api_origin_unset" }, "unset"],
    [{ ok: false, reason: "api_origin_invalid" }, "invalid"],
  ] as const) {
    expect(harness({ apiOrigin }).service.status().apiOrigin).toBe(state);
  }
});

test("a previous key whose file is still there is a pending replacement until the record names the new key or is gone", async () => {
  const names = (publicKey: string): DeviceRecordRead => ({
    kind: "record",
    record: { ...RECORD, publicKey },
  });
  const cases: [string, DeviceRecordRead | Error, boolean, boolean][] = [
    ["the new key", names(NEW_PUBLIC_KEY), true, false],
    ["the previous key", names(PUBLIC_KEY), true, true],
    ["another key", names("ef".repeat(32)), true, true],
    ["a record that cannot be read", new Error("EBUSY"), true, true],
    ["a corrupt record", { kind: "corrupt" }, true, true],
    // "This is not me" deleted it, and could not delete the keys.
    ["no record", { kind: "none" }, true, false],
    // Which keys the files hold is not known before the passphrase.
    ["keys that are not loaded", names(NEW_PUBLIC_KEY), false, true],
  ];
  for (const [name, record, loaded, pending] of cases) {
    const h = harness();
    h.record = record;
    h.keyStatus = {
      protection: "passphrase",
      loaded,
      replacementPending: true,
      passphraseRequired: !loaded,
    };
    await h.service.initialize();
    expect(h.service.status().replacementPending, name).toBe(pending);
  }
});

test("a key that cannot be loaded shows why, and the sign-in is refused", async () => {
  for (const [error, deviceKey] of [
    [new DeviceKeyError("unreadable"), "unreadable"],
    [new DeviceKeyError("corrupt"), "corrupt"],
    [new DeviceKeyError("newer_format"), "newer_format"],
    [new DeviceKeyError("key_retired"), "failed"],
    [new Error("EIO"), "failed"],
  ] as const) {
    const h = harness();
    h.load = () => Promise.reject(error);

    await h.service.initialize();

    expect(h.service.status().deviceKey).toBe(deviceKey);
    expect(h.errors).toEqual(["The device key could not be loaded."]);
    await expect(h.service.startSignIn()).resolves.toEqual({
      outcome: "refused",
      reason: "key_not_ready",
    });
    await expect(h.service.startSignIn({ browser: "other" })).resolves.toEqual({
      outcome: "refused",
      reason: "key_not_ready",
    });
    expect(h.flows).toBe(0);
  }
});

test("without a device record, a key of a newer version, one that waits for its passphrase, and one that could not be read still refuse the sign-in", async () => {
  for (const [error, deviceKey] of [
    [new DeviceKeyError("newer_format"), "newer_format"],
    [new DeviceKeyError("passphrase_required"), "passphrase_required"],
    [new Error("EIO"), "failed"],
  ] as const) {
    const h = harness();
    h.record = { kind: "none" };
    h.sessionState = { kind: "no_device" };
    h.load = () => Promise.reject(error);
    await h.service.initialize();

    expect(h.service.status()).toMatchObject({
      deviceKey,
      device: "no_device",
    });
    await expect(h.service.startSignIn()).resolves.toEqual({
      outcome: "refused",
      reason: "key_not_ready",
    });
    expect(h.flows).toBe(0);
  }
});

describe("a device key file that cannot be read for a moment", () => {
  /** The error of Windows for a file that another program holds. */
  const heldFile = () =>
    Object.assign(new Error("EBUSY: resource busy or locked"), {
      code: "EBUSY",
    });
  const loads = (h: Harness) => h.log.filter((step) => step === "load").length;
  /** Ends the one wait that runs, and returns how long it was. */
  const endWait = async (h: Harness): Promise<number> => {
    expect(h.timers).toHaveLength(1);
    const [timer] = h.timers.splice(0);
    timer?.callback();
    await settle();
    return timer?.delayMs ?? 0;
  };

  test("is read again after a growing wait, and the device then goes on by itself", async () => {
    const h = harness();
    const results = [heldFile(), heldFile(), null];
    h.load = async () => {
      const error = results.shift();
      if (error) {
        throw error;
      }
    };

    const initialized = h.service.initialize();
    await settle();

    // Nothing is claimed about the key or the account, and no action runs
    // between two tries.
    expect(h.service.status()).toMatchObject({
      deviceKey: "loading",
      device: "starting",
      revision: 0,
    });
    await expect(h.service.forgetAccount()).resolves.toEqual({
      outcome: "refused",
      reason: "busy",
    });
    await expect(h.service.unlockDeviceKey(PASSPHRASE)).resolves.toEqual({
      outcome: "refused",
      reason: "busy",
    });
    expect(await endWait(h)).toBe(KEY_LOAD_RETRY_BASE_MS);
    expect(h.service.status().deviceKey).toBe("loading");
    expect(await endWait(h)).toBe(KEY_LOAD_RETRY_BASE_MS * 2);
    await initialized;

    expect(h.timers).toEqual([]);
    expect(h.service.status()).toMatchObject({
      account: { kind: "signed_in", login: "octocat" },
      deviceKey: "ready",
      device: "signed_in",
    });
    expect(h.log.filter((step) => step !== "read record")).toEqual([
      "load",
      "load",
      "load",
      "session create",
      "status idle",
      "session refresh",
    ]);
    await expect(h.service.startSignIn()).resolves.toEqual({
      outcome: "started",
    });
  });

  test("shows why after the last try", async () => {
    const h = harness();
    h.load = () => Promise.reject(heldFile());

    const initialized = h.service.initialize();
    await settle();
    const waits: number[] = [];
    while (h.service.status().deviceKey === "loading") {
      waits.push(await endWait(h));
    }
    await initialized;

    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000]);
    expect(waits).toHaveLength(KEY_LOAD_RETRY_LIMIT);
    expect(loads(h)).toBe(KEY_LOAD_RETRY_LIMIT + 1);
    expect(h.timers).toEqual([]);
    expect(h.service.status().deviceKey).toBe("failed");
  });

  test("an answer about the key itself ends the tries", async () => {
    for (const code of [
      "passphrase_required",
      "unreadable",
      "corrupt",
      "newer_format",
    ] as const) {
      const h = harness();
      const results = [heldFile(), new DeviceKeyError(code)];
      h.load = () => Promise.reject(results.shift());

      const initialized = h.service.initialize();
      await settle();
      await endWait(h);
      await initialized;

      expect(h.service.status().deviceKey).toBe(code);
      expect(loads(h)).toBe(2);
      expect(h.timers).toEqual([]);
    }
  });

  test("the quit ends the wait, and the key is not loaded any more", async () => {
    const waiting = harness();
    waiting.load = () => Promise.reject(heldFile());
    const initialized = waiting.service.initialize();
    await settle();
    expect(waiting.timers).toHaveLength(1);

    waiting.service.close();
    await initialized;
    expect(waiting.timers).toEqual([]);
    expect(waiting.log).toEqual(["load"]);

    // A quit while the first try still runs.
    const loading = harness();
    let fail: () => void = () => undefined;
    loading.load = () =>
      new Promise((_resolve, reject) => {
        fail = () => reject(heldFile());
      });
    const started = loading.service.initialize();
    await settle();
    loading.service.close();
    fail();
    await started;
    expect(loading.timers).toEqual([]);
    expect(loading.log).toEqual(["load"]);
  });

  test("during an unlock, the passphrase can be entered again", async () => {
    const h = harness();
    let held = true;
    h.load = async (passphrase) => {
      if (passphrase === undefined) {
        throw new DeviceKeyError("passphrase_required");
      }
      if (held) {
        throw heldFile();
      }
    };
    await h.service.initialize();

    await expect(h.service.unlockDeviceKey(PASSPHRASE)).resolves.toEqual({
      outcome: "failed",
    });
    expect(h.service.status().deviceKey).toBe("passphrase_required");
    // The passphrase is not kept, so nothing tries it again on its own.
    expect(h.timers).toEqual([]);
    expect(JSON.stringify([h.statuses, h.errors])).not.toContain(PASSPHRASE);

    held = false;
    await expect(h.service.unlockDeviceKey(PASSPHRASE)).resolves.toEqual({
      outcome: "unlocked",
    });
    expect(h.service.status().deviceKey).toBe("ready");
  });
});

test("a key store that cannot be opened shows why", async () => {
  for (const [error, deviceKey] of [
    [
      new DeviceKeyError("local_data_folder_missing"),
      "local_data_folder_missing",
    ],
    [new Error("The device key store needs a ready application."), "failed"],
  ] as const) {
    const h = harness({
      openSystem: () => {
        throw error;
      },
    });

    await h.service.initialize();

    expect(h.service.status()).toMatchObject({
      account: { kind: "signed_out" },
      deviceKey,
      device: "unavailable",
    });
    expect(h.errors).toEqual(["The device key store could not be opened."]);
    await expect(h.service.startSignIn()).resolves.toEqual({
      outcome: "refused",
      reason: "key_not_ready",
    });
    await expect(h.service.forgetAccount()).resolves.toEqual({
      outcome: "refused",
      reason: "not_signed_in",
    });
  }
});

test("a key that needs its passphrase waits for it; a wrong one is refused and the right one unlocks it", async () => {
  const h = harness();
  h.load = async (passphrase) => {
    if (passphrase === undefined) {
      throw new DeviceKeyError("passphrase_required");
    }
    if (passphrase !== PASSPHRASE) {
      throw new DeviceKeyError("wrong_passphrase");
    }
  };
  h.keyStatus = {
    protection: "passphrase",
    loaded: false,
    replacementPending: true,
    passphraseRequired: true,
  };
  await h.service.initialize();

  expect(h.service.status().deviceKey).toBe("passphrase_required");
  expect(h.service.status().replacementPending).toBe(true);
  expect(h.errors).toEqual([]);
  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "refused",
    reason: "key_not_ready",
  });

  const revision = h.service.status().revision;
  const wrong = await h.service.unlockDeviceKey("not the passphrase");
  expect(wrong).toEqual({ outcome: "refused", reason: "wrong_passphrase" });
  expect(h.service.status().revision).toBe(revision);
  h.clock += unlockDelayMs(1);

  h.keyStatus = {
    protection: "passphrase",
    loaded: true,
    replacementPending: false,
    passphraseRequired: false,
  };
  const right = await h.service.unlockDeviceKey(PASSPHRASE);
  expect(right).toEqual({ outcome: "unlocked" });
  expect(h.service.status()).toMatchObject({
    deviceKey: "ready",
    replacementPending: false,
    revision: revision + 1,
  });
  await expect(h.service.unlockDeviceKey(PASSPHRASE)).resolves.toEqual({
    outcome: "refused",
    reason: "not_required",
  });

  // The passphrase is never sent back, kept in the status, or reported.
  const sent = JSON.stringify([h.statuses, wrong, right, h.errors]);
  expect(sent).not.toContain(PASSPHRASE);
  expect(sent).not.toContain("not the passphrase");
});

test("one unlock runs at a time, and an invalid passphrase or a damaged key is reported without the passphrase", async () => {
  const h = harness();
  let release: () => void = () => undefined;
  let next: DeviceKeyErrorCode = "passphrase_required";
  h.load = (passphrase) => {
    if (passphrase === undefined) {
      return Promise.reject(new DeviceKeyError("passphrase_required"));
    }
    return new Promise((_resolve, reject) => {
      release = () => reject(new DeviceKeyError(next));
    });
  };
  await h.service.initialize();

  next = "passphrase_invalid";
  const first = h.service.unlockDeviceKey("\ud800");
  await expect(h.service.unlockDeviceKey(PASSPHRASE)).resolves.toEqual({
    outcome: "refused",
    reason: "busy",
  });
  await expect(h.service.forgetAccount()).resolves.toEqual({
    outcome: "refused",
    reason: "busy",
  });
  await settle();
  release();
  await expect(first).resolves.toEqual({
    outcome: "refused",
    reason: "passphrase_invalid",
  });

  next = "corrupt";
  const second = h.service.unlockDeviceKey(PASSPHRASE);
  await settle();
  release();
  await expect(second).resolves.toEqual({ outcome: "failed" });
  expect(h.service.status().deviceKey).toBe("corrupt");
  expect(h.errors).toEqual(["The device key could not be loaded."]);
  expect(JSON.stringify([h.statuses, h.errors])).not.toContain(PASSPHRASE);
});

test("a sign-in moves from starting to waiting with the pairing code, and to its outcome", async () => {
  const h = harness();
  h.record = { kind: "none" };
  await h.service.initialize();
  const attempt = startedSignIn();
  let open: () => void = () => undefined;
  h.start = () =>
    new Promise((resolve) => {
      open = () => resolve(attempt.start);
    });

  const result = h.service.startSignIn();
  expect(h.service.status().signIn).toEqual({ kind: "starting" });
  await settle();
  open();
  await expect(result).resolves.toEqual({ outcome: "started" });
  expect(h.service.status().signIn).toEqual({
    kind: "waiting",
    pairingCode: "042137",
    opened: true,
  });
  expect(h.focused).toBe(0);

  // The browser posted to the listener: the window comes up at once, before
  // the answer of the API.
  h.callback?.();
  expect(h.service.status().signIn).toEqual({ kind: "completing" });
  expect(h.log.slice(-2)).toEqual(["status completing", "focus"]);

  // The account comes from the outcome, not from a record read.
  const done = nextStatus(h, (status) => status.signIn.kind === "idle");
  attempt.settle(SIGNED_IN_OUTCOME);
  const after = await done;

  expect(after).toMatchObject({
    account: {
      kind: "signed_in",
      login: "hubot",
      displayName: "Hubot",
      deviceId: OTHER_DEVICE_ID,
    },
    signIn: { kind: "idle" },
    lastOutcome: { code: "signed_in" },
  });
  await settle();
  expect(h.focused).toBe(1);
  expect(h.statuses.map((status) => status.signIn.kind)).toEqual([
    "idle",
    "starting",
    "waiting",
    "completing",
    "idle",
  ]);
  expect(h.statuses.map((status) => status.revision)).toEqual([1, 2, 3, 4, 5]);
  expect(JSON.stringify(h.statuses)).not.toContain(USER_ID);
});

test("when the browser did not open, the status holds the URL to copy and the warning", async () => {
  const h = harness();
  await h.service.initialize();
  h.start = async () => startedSignIn(false).start;

  await h.service.startSignIn();

  expect(h.service.status().signIn).toEqual({
    kind: "waiting",
    pairingCode: "042137",
    opened: false,
    authorizeUrl: AUTHORIZE_URL,
    warning: SIGN_IN_URL_WARNING,
    browser: "default",
  });
  expect(AccountStatusSchema.parse(h.service.status())).toEqual(
    h.service.status(),
  );
});

test("only one sign-in runs at a time, and a new one starts after the outcome on the same flow", async () => {
  const h = harness();
  await h.service.initialize();
  const attempt = startedSignIn();
  let open: () => void = () => undefined;
  h.start = () =>
    new Promise((resolve) => {
      open = () => resolve(attempt.start);
    });

  const first = h.service.startSignIn();
  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "refused",
    reason: "busy",
  });
  await settle();
  open();
  await first;
  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "refused",
    reason: "busy",
  });
  await expect(h.service.forgetAccount()).resolves.toEqual({
    outcome: "refused",
    reason: "busy",
  });
  await expect(h.service.unlockDeviceKey(PASSPHRASE)).resolves.toEqual({
    outcome: "refused",
    reason: "busy",
  });
  expect(h.log.filter((step) => step === "start")).toHaveLength(1);

  const done = nextStatus(h, (status) => status.signIn.kind === "idle");
  attempt.settle({ kind: "timed_out" });
  await done;
  h.start = async () => startedSignIn().start;
  h.clock += SIGN_IN_START_COOLDOWN_MS;

  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "started",
  });
  expect(h.log.filter((step) => step === "start")).toHaveLength(2);
  expect(h.flows).toBe(1);
});

test("cancel ends the open sign-in, and a cancel while it starts ends it once it started", async () => {
  const h = harness();
  await h.service.initialize();
  expect(h.service.cancelSignIn()).toBe(false);

  const waiting = startedSignIn();
  h.start = async () => waiting.start;
  await h.service.startSignIn();
  const cancelled = nextStatus(h, (status) => status.signIn.kind === "idle");
  expect(h.service.cancelSignIn()).toBe(true);
  expect(waiting.cancels()).toBe(1);
  expect((await cancelled).lastOutcome).toEqual({ code: "cancelled" });

  const starting = startedSignIn();
  h.clock += SIGN_IN_START_COOLDOWN_MS;
  let open: () => void = () => undefined;
  h.start = () =>
    new Promise((resolve) => {
      open = () => resolve(starting.start);
    });
  const result = h.service.startSignIn();
  // The flow's start is on its way.
  await settle();
  expect(h.log.at(-1)).toBe("start");
  expect(h.service.cancelSignIn()).toBe(true);
  expect(starting.cancels()).toBe(0);
  const ended = nextStatus(h, (status) => status.signIn.kind === "idle");
  await settle();
  open();
  await expect(result).resolves.toEqual({ outcome: "started" });
  expect(starting.cancels()).toBe(1);
  expect((await ended).lastOutcome).toEqual({ code: "cancelled" });
  expect(h.focused).toBe(0);
});

test("the window comes to the front once the browser posted to the listener, never for a cancel or a timeout", async () => {
  const cases: [SignInOutcome, boolean][] = [
    [SIGNED_IN_OUTCOME, true],
    [{ kind: "refused", code: "device_revoked" }, true],
    [{ kind: "failed", reason: "no_answer" }, true],
    [{ kind: "listener_error", error: "access_denied" }, true],
    [{ kind: "cancelled" }, false],
    [{ kind: "timed_out" }, false],
  ];
  for (const [outcome, posted] of cases) {
    const h = harness();
    await h.service.initialize();
    const attempt = startedSignIn();
    h.start = async () => attempt.start;
    await h.service.startSignIn();
    expect(h.focused).toBe(0);

    if (posted) {
      h.callback?.();
      h.callback?.();
      expect(h.focused).toBe(1);
    }
    const done = nextStatus(h, (status) => status.signIn.kind === "idle");
    attempt.settle(outcome);
    await done;
    await settle();

    expect(h.focused).toBe(posted ? 1 : 0);
  }
});

test("a callback before start returns shows the sign-in as completing, and a late callback of an old attempt changes nothing", async () => {
  const h = harness();
  await h.service.initialize();
  const first = startedSignIn();
  h.start = async () => {
    h.callback?.();
    return first.start;
  };

  await h.service.startSignIn();
  expect(h.service.status().signIn).toEqual({ kind: "completing" });
  expect(h.focused).toBe(1);
  const oldCallback = h.callback;
  const done = nextStatus(h, (status) => status.signIn.kind === "idle");
  first.settle({ kind: "timed_out" });
  await done;

  h.start = async () => startedSignIn().start;
  h.clock += SIGN_IN_START_COOLDOWN_MS;
  await h.service.startSignIn();
  oldCallback?.();
  expect(h.service.status().signIn).toMatchObject({ kind: "waiting" });
  expect(h.focused).toBe(1);
});

test("a sign-in that does not start leaves the status idle with its code, and the window where it is", async () => {
  const h = harness();
  await h.service.initialize();
  h.start = async () => ({
    started: false,
    outcome: { kind: "failed", reason: "api_origin_unset" },
  });

  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "failed",
    code: "api_origin_unset",
  });
  expect(h.service.status()).toMatchObject({
    signIn: { kind: "idle" },
    lastOutcome: { code: "api_origin_unset" },
  });

  h.start = () => Promise.reject(new Error("broken"));
  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "failed",
    code: "failed",
  });
  expect(h.errors).toEqual(["The sign-in could not start."]);
  expect(h.focused).toBe(0);
  expect(h.statuses.map((status) => status.signIn.kind)).toEqual([
    "idle",
    "starting",
    "idle",
    "starting",
    "idle",
  ]);
});

test("after an outcome the account is read again, so a revoked device is signed out", async () => {
  const h = harness();
  await h.service.initialize();
  const attempt = startedSignIn();
  h.start = async () => attempt.start;
  await h.service.startSignIn();
  // The flow deleted the key and the record after `device_revoked`.
  h.record = { kind: "none" };

  const done = nextStatus(h, (status) => status.signIn.kind === "idle");
  attempt.settle({ kind: "refused", code: "device_revoked" });

  expect(await done).toMatchObject({
    account: { kind: "signed_out" },
    lastOutcome: { code: "device_revoked" },
  });
});

test("every outcome of the flow maps to a fixed code, and an unknown one to a generic code", () => {
  const view = (outcome: unknown) =>
    signInOutcomeView(outcome as SignInOutcome);

  expect(view(SIGNED_IN_OUTCOME)).toEqual({ code: "signed_in" });
  expect(view({ kind: "cancelled" })).toEqual({ code: "cancelled" });
  expect(view({ kind: "timed_out" })).toEqual({ code: "timed_out" });

  expect(
    Object.fromEntries(
      SIGN_IN_LISTENER_ERRORS.map((error) => [
        error,
        view({ kind: "listener_error", error }).code,
      ]),
    ),
  ).toEqual({
    access_denied: "access_denied",
    sign_in_failed: "sign_in_failed",
    unsupported_account: "unsupported_account",
    sign_in_unavailable: "sign_in_unavailable",
  });

  const refusals: Partial<Record<string, SignInOutcomeCode>> = {
    sign_in_required: "sign_in_required",
    device_account_mismatch: "device_account_mismatch",
    device_revoked: "device_revoked",
    device_registration_locked: "device_registration_locked",
    device_limit: "device_limit",
    device_daily_limit: "device_daily_limit",
    unsupported_account: "unsupported_account",
    sign_in_unavailable: "sign_in_unavailable",
  };
  for (const code of API_ERROR_CODES) {
    expect(view({ kind: "refused", code }), code).toEqual({
      code: refusals[code] ?? "refused",
    });
  }
  expect(
    view({
      kind: "refused",
      code: "device_account_mismatch",
      deviceLogin: "octocat",
    }),
  ).toEqual({ code: "device_account_mismatch", deviceLogin: "octocat" });

  expect(
    Object.fromEntries(
      SIGN_IN_FAILURE_REASONS.map((reason) => [
        reason,
        view({ kind: "failed", reason }).code,
      ]),
    ),
  ).toEqual({
    api_origin_unset: "api_origin_unset",
    api_origin_invalid: "api_origin_invalid",
    unsupported_platform: "unsupported_platform",
    label_invalid: "failed",
    already_running: "failed",
    key_not_loaded: "key_not_loaded",
    replacement_pending: "replacement_pending",
    key_store_failed: "key_store_failed",
    key_file_held: "key_file_held",
    system_protection_unavailable: "system_protection_unavailable",
    record_unreadable: "record_unreadable",
    listener_unavailable: "listener_unavailable",
    no_answer: "no_answer",
    server_error: "server_error",
    unexpected_response: "unexpected_response",
    unexpected: "failed",
    uncertain_refusal: "uncertain_refusal",
    key_changed: "key_changed",
    record_not_saved: "record_not_saved",
  });
  // The API's code of an uncertain refusal is not passed on.
  for (const apiError of UNCERTAIN_REFUSAL_CODES) {
    expect(
      view({ kind: "failed", reason: "uncertain_refusal", apiError }),
    ).toEqual({ code: "uncertain_refusal" });
  }
  expect(
    view({
      kind: "failed",
      reason: "key_store_failed",
      keyError: "system_protection_unavailable",
    }),
  ).toEqual({ code: "system_protection_unavailable" });
  expect(
    view({ kind: "failed", reason: "key_store_failed", keyError: "corrupt" }),
  ).toEqual({ code: "key_store_failed" });

  // Values that a later flow or API could add, and prototype keys.
  expect(view({ kind: "failed", reason: "disk_full" })).toEqual({
    code: "failed",
  });
  expect(view({ kind: "failed", reason: "constructor" })).toEqual({
    code: "failed",
  });
  expect(view({ kind: "refused", code: "toString" })).toEqual({
    code: "refused",
  });
  expect(view({ kind: "listener_error", error: "server_error" })).toEqual({
    code: "sign_in_failed",
  });
  expect(view({ kind: "paused" })).toEqual({ code: "failed" });
});

test("an uncertain rate_limited and the daily limit of new devices pass the end of their wait on, and no other outcome does (#269)", () => {
  const view = (outcome: unknown) =>
    signInOutcomeView(outcome as SignInOutcome);
  const retryAfter = "2026-11-15T09:53:20.000Z";
  // The API's code of the uncertain refusal is not passed on.
  expect(
    view({
      kind: "failed",
      reason: "uncertain_refusal",
      apiError: "rate_limited",
      retryAfter,
    }),
  ).toEqual({ code: "uncertain_refusal", retryAfter });
  // The daily limit is a refusal with its own code: a certain one.
  expect(
    view({ kind: "refused", code: "device_daily_limit", retryAfter }),
  ).toEqual({ code: "device_daily_limit", retryAfter });
  // Without a usable `Retry-After`, the flow passes no time.
  expect(
    view({
      kind: "failed",
      reason: "uncertain_refusal",
      apiError: "rate_limited",
    }),
  ).toEqual({ code: "uncertain_refusal" });
  expect(view({ kind: "refused", code: "device_daily_limit" })).toEqual({
    code: "device_daily_limit",
  });
  for (const outcome of [
    {
      kind: "failed",
      reason: "uncertain_refusal",
      apiError: "sign_in_code_used",
      retryAfter,
    },
    {
      kind: "failed",
      reason: "uncertain_refusal",
      apiError: "auth_failed",
      retryAfter,
    },
    { kind: "failed", reason: "no_answer", retryAfter },
    { kind: "refused", code: "rate_limited", retryAfter },
    { kind: "refused", code: "device_limit", retryAfter },
    { kind: "refused", code: "device_account_mismatch", retryAfter },
  ]) {
    expect(view(outcome)).not.toHaveProperty("retryAfter");
  }
});

test.each([
  [
    "an uncertain rate_limited",
    {
      kind: "failed",
      reason: "uncertain_refusal",
      apiError: "rate_limited",
      retryAfter: "2026-11-14T10:10:00.000Z",
    },
    { code: "uncertain_refusal", retryAfter: "2026-11-14T10:10:00.000Z" },
  ],
  [
    "the daily limit of new devices",
    {
      kind: "refused",
      code: "device_daily_limit",
      retryAfter: "2026-11-15T09:53:20.000Z",
    },
    { code: "device_daily_limit", retryAfter: "2026-11-15T09:53:20.000Z" },
  ],
] as const)(
  "%s reaches the status with the end of its wait, which the contract accepts (#269)",
  async (_label, outcome, expected) => {
    const h = harness();
    await h.service.initialize();
    const attempt = startedSignIn();
    h.start = async () => attempt.start;
    await h.service.startSignIn();

    const done = nextStatus(h, (status) => status.signIn.kind === "idle");
    attempt.settle(outcome);

    expect((await done).lastOutcome).toEqual(expected);
    expect(AccountStatusSchema.parse(h.service.status()).lastOutcome).toEqual(
      expected,
    );
  },
);

test("This is not me asks for confirmation, removes the device at the API, deletes the record and the registration marker, resets the flow, deletes the key, and signs out", async () => {
  const h = harness();
  await h.service.initialize();
  h.start = async () => ({
    started: false,
    outcome: { kind: "failed", reason: "listener_unavailable" },
  });
  await h.service.startSignIn();
  expect(h.service.status().lastOutcome).toEqual({
    code: "listener_unavailable",
  });
  h.log.length = 0;

  await expect(h.service.forgetAccount()).resolves.toEqual({
    outcome: "forgotten",
    removedAtServer: true,
  });

  expect(h.log).toEqual([
    "confirm octocat",
    "session removeDevice",
    "delete record",
    "delete registration marker",
    "reset flow",
    "delete key",
    "status idle",
    "session refresh",
  ]);
  expect(h.service.status()).toMatchObject({
    account: { kind: "signed_out" },
    deviceKey: "ready",
    replacementPending: false,
    lastOutcome: null,
  });
  await expect(h.service.forgetAccount()).resolves.toEqual({
    outcome: "refused",
    reason: "not_signed_in",
  });

  h.start = async () => startedSignIn().start;
  await h.service.startSignIn();
  expect(h.flows).toBe(1);
});

test("This is not me goes on when the registration marker cannot be deleted, so the key is deleted and names no marker", async () => {
  const h = harness();
  await h.service.initialize();
  h.markerDelete = () => Promise.reject(new Error("EBUSY"));
  h.log.length = 0;
  await expect(h.service.forgetAccount()).resolves.toMatchObject({
    outcome: "forgotten",
  });
  const recorded = h.log.indexOf("delete record");
  expect(h.log.slice(recorded, recorded + 3)).toEqual([
    "delete record",
    "delete registration marker",
    "delete key",
  ]);
  expect(h.errors).toEqual(["The registration marker could not be deleted."]);
});

test("This is not me also works while the key waits for its passphrase", async () => {
  const h = harness();
  h.load = () => Promise.reject(new DeviceKeyError("passphrase_required"));
  await h.service.initialize();

  h.removeDevice = async () => ({ ok: false, reason: "key_not_loaded" });

  await expect(h.service.forgetAccount()).resolves.toEqual({
    outcome: "forgotten",
    removedAtServer: false,
  });
  expect(h.service.status()).toMatchObject({
    account: { kind: "signed_out" },
    deviceKey: "ready",
  });
});

test("a failed delete is reported and the account is read again, so This is not me can be tried again", async () => {
  const h = harness();
  await h.service.initialize();
  // A start that does not get far still creates the flow.
  h.start = async () => ({
    started: false,
    outcome: { kind: "failed", reason: "listener_unavailable" },
  });
  await h.service.startSignIn();
  h.recordDelete = () => Promise.reject(new Error("EBUSY"));

  await expect(h.service.forgetAccount()).resolves.toEqual({
    outcome: "failed",
  });
  // While the record stays, the account and what the flow keeps for it stay.
  expect(h.log).not.toContain("delete key");
  expect(h.log).not.toContain("reset flow");
  expect(h.service.status().account.kind).toBe("signed_in");

  h.recordDelete = async () => {
    h.record = { kind: "none" };
  };
  h.keyDelete = () => Promise.reject(new Error("EBUSY"));
  h.log.length = 0;
  await expect(h.service.forgetAccount()).resolves.toEqual({
    outcome: "failed",
  });
  // The flow forgot the account before the key delete failed.
  expect(h.log.slice(0, 6)).toEqual([
    "confirm octocat",
    "session removeDevice",
    "delete record",
    "delete registration marker",
    "reset flow",
    "delete key",
  ]);
  // A key without a record or a registration marker is deleted by the next
  // sign-in.
  expect(h.service.status().account).toEqual({ kind: "signed_out" });
  expect(h.errors).toEqual([
    "The account could not be forgotten on this device.",
    "The account could not be forgotten on this device.",
  ]);
});

test("a revocation while the account is read after a failed delete keeps the account signed out", async () => {
  const h = harness();
  await h.service.initialize();
  // The removal fails before the session notes it, so the connection
  // stays open, and the record cannot be deleted.
  h.removeDevice = async () => ({ ok: false, reason: "record_unreadable" });
  h.recordDelete = () => Promise.reject(new Error("EBUSY"));
  let release: () => void = () => undefined;
  h.readGate = new Promise((resolve) => {
    release = resolve;
  });
  h.log.length = 0;
  const forgetting = h.service.forgetAccount();
  await settle();
  // The account is read again after the failed delete.
  expect(h.log).toEqual([
    "confirm octocat",
    "session removeDevice",
    "delete record",
    "read record",
  ]);

  // The server revoked the device and closed its connection. The session
  // publishes the revocation before it deletes the key and the record.
  h.emit({ kind: "revoked" });
  expect(h.service.status()).toMatchObject({
    account: { kind: "signed_out" },
    device: "revoked",
  });

  // The read that was on its way still finds the record.
  h.readGate = null;
  release();
  await expect(forgetting).resolves.toEqual({ outcome: "failed" });
  expect(h.service.status()).toMatchObject({
    account: { kind: "signed_out" },
    device: "revoked",
  });
  expect(h.errors).toEqual([
    "The account could not be forgotten on this device.",
  ]);
});

test("a listener that throws and a window that cannot come up are reported and change nothing", async () => {
  const h = harness();
  h.service.onStatusChange(() => {
    throw new Error("listener");
  });
  const focusing = createAccountService({
    apiOrigin: { ok: true, origin: "https://api.mymandev.example" },
    openSystem: () => ({
      keyStore: {
        load: async () => null,
        status: async () => ({ protection: "none" }),
        keys: () => null,
        delete: async () => undefined,
      },
      deviceRecords: {
        read: async () => ({ kind: "none" }),
        delete: async () => undefined,
      },
      registrationMarkers: { delete: async () => undefined },
      createFlow: () => ({
        start: async (startOptions) => {
          callback = startOptions?.onCallback;
          return attempt.start;
        },
        reset: () => true,
      }),
      createSession: () => h.createSession(),
    }),
    focusWindow: () => {
      throw new Error("no window");
    },
    confirmForget: async () => true,
    confirmRemoveDevice: async () => true,
    confirmRevokeDevice: async () => true,
    confirmLiftRegistrationLock: async () => true,
    onError: (message) => h.errors.push(message),
  });
  const attempt = startedSignIn();
  let callback: (() => void) | undefined;

  await h.service.initialize();
  await focusing.initialize();
  await focusing.startSignIn();
  callback?.();
  expect(focusing.status().signIn).toEqual({ kind: "completing" });
  const done = nextStatus(
    { ...h, service: focusing },
    (status) => status.signIn.kind === "idle",
  );
  attempt.settle({ kind: "refused", code: "device_revoked" });
  await done;
  await settle();

  expect(h.service.status().deviceKey).toBe("ready");
  expect(h.errors).toEqual([
    "An account status listener failed.",
    "The window could not be brought to the front.",
  ]);
});

test("This is not me deletes nothing when the person keeps the account or the confirmation fails, and waits while it is open", async () => {
  const h = harness();
  await h.service.initialize();
  h.confirm = async () => false;

  await expect(h.service.forgetAccount()).resolves.toEqual({
    outcome: "cancelled",
  });
  expect(h.log.slice(-1)).toEqual(["confirm octocat"]);

  h.confirm = () => Promise.reject(new Error("no dialog"));
  await expect(h.service.forgetAccount()).resolves.toEqual({
    outcome: "failed",
  });
  expect(h.errors).toEqual(["The confirmation could not be shown."]);

  let answer: (confirmed: boolean) => void = () => undefined;
  h.confirm = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  const forgetting = h.service.forgetAccount();
  await expect(h.service.forgetAccount()).resolves.toEqual({
    outcome: "refused",
    reason: "busy",
  });
  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "refused",
    reason: "busy",
  });
  answer(false);
  await expect(forgetting).resolves.toEqual({ outcome: "cancelled" });

  expect(h.log).not.toContain("delete record");
  expect(h.log).not.toContain("delete key");
  expect(h.service.status().account.kind).toBe("signed_in");
});

test("the confirmation of This is not me names the login, offers Keep as the default, and only the remove button confirms", () => {
  expect(FORGET_CONFIRMATION).toEqual({
    type: "warning",
    buttons: ["Remove from this installation", "Keep"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: "This is not me",
  });
  expect(Object.isFrozen(FORGET_CONFIRMATION)).toBe(true);
  expect(Object.isFrozen(FORGET_CONFIRMATION.buttons)).toBe(true);
  expect(forgetConfirmationMessage("octocat")).toBe(
    "Remove the GitHub account octocat from this installation?",
  );
  expect(forgetConfirmed({ response: 0 })).toBe(true);
  for (const response of [1, 2, -1]) {
    expect(forgetConfirmed({ response })).toBe(false);
  }
});

test("the confirmation of This is not me says what happens to the device at the server in each case, without an end of its sign-in (#198)", () => {
  expect(FORGET_CONFIRMATION_DETAILS).toEqual({
    server_first:
      "This device is signed in, so it is first removed from that GitHub account on the server, which disables its agents for good. If the server cannot be reached or does not remove it, the device stays listed for that account, without a key. Either way, the device key, the account, and the API keys of its AI provider connections are then deleted on this computer, and you can sign in with your own GitHub account.",
    local_only:
      'This device cannot use its key with the server now, so the server cannot remove it from that GitHub account: it stays listed for that account, without a key. To remove it there, choose Keep; whoever owns the account then enters the passphrase of the device key or signs in with that account on this device, as the panel asks, and chooses "Remove this device". Otherwise, the device key, the account, and the API keys of its AI provider connections are deleted on this computer only, and you can sign in with your own GitHub account. Either way, whoever owns the account can also remove this device from another of their devices, with "Remove" in the device list on the Account screen.',
  });
  // The device that cannot reach the server names the removal from another
  // device of the account too (#95, note of 2026-11-06 from #198 and #205).
  expect(FORGET_CONFIRMATION_DETAILS.local_only).toContain(
    "remove this device from another of their devices",
  );
  expect(Object.isFrozen(FORGET_CONFIRMATION_DETAILS)).toBe(true);
  for (const removal of ["server_first", "local_only"] as const) {
    const detail = forgetConfirmationDetail(removal);
    expect(detail).toBe(FORGET_CONFIRMATION_DETAILS[removal]);
    expect(detail, removal).toContain("stays listed for that account");
    expect(detail, removal).not.toMatch(/30|sign-in ends|until/);
  }
});

test("This is not me confirms with the case that the session's removalAsksApi answers: the server first only when the removal would ask the API (#198)", async () => {
  // The session's rules are tested in session.test.ts; the service only
  // follows its answer, whatever the device state says.
  const cases: [
    DeviceSessionState,
    (() => Promise<boolean>) | "no session",
    ForgetRemoval,
  ][] = [
    [SESSION_SIGNED_IN, async () => true, "server_first"],
    [SESSION_SIGNED_IN, async () => false, "local_only"],
    [
      { kind: "account_mismatch", account: SESSION_ACCOUNT },
      async () => false,
      "local_only",
    ],
    [
      { kind: "account_mismatch", account: SESSION_ACCOUNT },
      async () => true,
      "server_first",
    ],
    [
      { kind: "signed_out", account: SESSION_ACCOUNT, reportPending: true },
      async () => false,
      "local_only",
    ],
    [
      SESSION_SIGNED_IN,
      () => Promise.reject(new Error("broken")),
      "local_only",
    ],
    [SESSION_SIGNED_IN, "no session", "local_only"],
  ];
  for (const [state, asks, expected] of cases) {
    const name = `${state.kind} ${typeof asks === "string" ? asks : expected}`;
    const h = harness();
    let asked = 0;
    if (asks === "no session") {
      h.createSession = () => {
        throw new Error("The device session needs a ready application.");
      };
    } else {
      h.sessionState = state;
      h.removalAsks = () => {
        asked += 1;
        return asks();
      };
    }
    // A report that the API does not learn yet leaves the state as it is.
    h.reportSignOut = async () => ({ ok: true, value: "pending" });
    const removals: ForgetRemoval[] = [];
    h.confirm = async (login, removal) => {
      expect(login, name).toBe("octocat");
      removals.push(removal);
      return false;
    };
    await h.service.initialize();

    await expect(h.service.forgetAccount(), name).resolves.toEqual({
      outcome: "cancelled",
    });
    expect(removals, name).toEqual([expected]);
    expect(asked, name).toBe(asks === "no session" ? 0 : 1);
  }
});

test("a start within the cooldown after one that opened the browser is refused as too soon", async () => {
  const h = harness();
  await h.service.initialize();
  const first = startedSignIn();
  h.start = async () => first.start;
  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "started",
  });
  const cancelled = nextStatus(h, (status) => status.signIn.kind === "idle");
  h.service.cancelSignIn();
  await cancelled;

  h.start = async () => startedSignIn().start;
  h.clock += SIGN_IN_START_COOLDOWN_MS - 1;
  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "refused",
    reason: "too_soon",
  });
  expect(h.log.filter((step) => step === "start")).toHaveLength(1);

  h.clock += 1;
  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "started",
  });
  expect(h.log.filter((step) => step === "start")).toHaveLength(2);
});

test("a start in another browser opens no browser, offers the URL with the warning, and counts for the cooldown", async () => {
  const h = harness();
  await h.service.initialize();
  const attempt = startedSignIn(false);
  h.start = async () => attempt.start;

  await expect(h.service.startSignIn({ browser: "other" })).resolves.toEqual({
    outcome: "started",
  });
  expect(h.openBrowser).toEqual([false]);
  expect(h.service.status().signIn).toEqual({
    kind: "waiting",
    pairingCode: "042137",
    opened: false,
    authorizeUrl: AUTHORIZE_URL,
    warning: SIGN_IN_URL_WARNING,
    browser: "other",
  });
  for (const options of [undefined, { browser: "other" } as const]) {
    await expect(h.service.startSignIn(options)).resolves.toEqual({
      outcome: "refused",
      reason: "busy",
    });
  }

  const cancelled = nextStatus(h, (status) => status.signIn.kind === "idle");
  expect(h.service.cancelSignIn()).toBe(true);
  expect(attempt.cancels()).toBe(1);
  expect((await cancelled).lastOutcome).toEqual({ code: "cancelled" });

  h.start = async () => startedSignIn().start;
  h.clock += SIGN_IN_START_COOLDOWN_MS - 1;
  for (const options of [undefined, { browser: "other" } as const]) {
    await expect(h.service.startSignIn(options)).resolves.toEqual({
      outcome: "refused",
      reason: "too_soon",
    });
  }
  h.clock += 1;
  await expect(h.service.startSignIn({ browser: "default" })).resolves.toEqual({
    outcome: "started",
  });
  expect(h.openBrowser).toEqual([false, true]);
});

test("a sign-in that waits in the browser ends with a cancel before a start in another browser can follow", async () => {
  const h = harness();
  await h.service.initialize();
  const first = startedSignIn();
  h.start = async () => first.start;
  await h.service.startSignIn();
  expect(h.service.status().signIn).toMatchObject({
    kind: "waiting",
    opened: true,
  });
  await expect(h.service.startSignIn({ browser: "other" })).resolves.toEqual({
    outcome: "refused",
    reason: "busy",
  });
  expect(first.cancels()).toBe(0);

  h.clock += SIGN_IN_START_COOLDOWN_MS;
  const cancelled = nextStatus(h, (status) => status.signIn.kind === "idle");
  expect(h.service.cancelSignIn()).toBe(true);
  expect(first.cancels()).toBe(1);
  // The attempt stays open until its outcome is recorded.
  await expect(h.service.startSignIn({ browser: "other" })).resolves.toEqual({
    outcome: "refused",
    reason: "busy",
  });
  expect((await cancelled).lastOutcome).toEqual({ code: "cancelled" });

  const second = startedSignIn(false);
  h.start = async () => second.start;
  await expect(h.service.startSignIn({ browser: "other" })).resolves.toEqual({
    outcome: "started",
  });
  expect(h.openBrowser).toEqual([true, false]);
  expect(h.service.status().signIn).toEqual({
    kind: "waiting",
    pairingCode: "042137",
    opened: false,
    authorizeUrl: AUTHORIZE_URL,
    warning: SIGN_IN_URL_WARNING,
    browser: "other",
  });
});

test("a start that did not open the browser does not hold back the next one", async () => {
  const h = harness();
  await h.service.initialize();
  h.start = async () => ({
    started: false,
    outcome: { kind: "failed", reason: "listener_unavailable" },
  });
  await h.service.startSignIn();

  h.start = async () => startedSignIn().start;
  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "started",
  });
});

test("after a wrong passphrase the next unlock waits 1 second, doubling up to 30 seconds, also for the right passphrase", async () => {
  expect([0, 1, 2, 3, 4, 5, 6, 100].map(unlockDelayMs)).toEqual([
    0,
    1_000,
    2_000,
    4_000,
    8_000,
    16_000,
    30_000,
    UNLOCK_DELAY_MAX_MS,
  ]);

  const h = harness();
  h.load = async (passphrase) => {
    if (passphrase !== PASSPHRASE) {
      throw new DeviceKeyError(
        passphrase === undefined ? "passphrase_required" : "wrong_passphrase",
      );
    }
  };
  await h.service.initialize();
  const loads = () => h.log.filter((step) => step === "load with passphrase");

  for (const delay of [1_000, 2_000, 4_000]) {
    await expect(h.service.unlockDeviceKey("wrong")).resolves.toEqual({
      outcome: "refused",
      reason: "wrong_passphrase",
    });
    const tried = loads().length;
    h.clock += delay - 1;
    // Also the right passphrase waits; the store is not asked.
    await expect(h.service.unlockDeviceKey(PASSPHRASE)).resolves.toEqual({
      outcome: "refused",
      reason: "too_soon",
    });
    expect(loads()).toHaveLength(tried);
    h.clock += 1;
  }

  await expect(h.service.unlockDeviceKey(PASSPHRASE)).resolves.toEqual({
    outcome: "unlocked",
  });
  expect(h.service.status().deviceKey).toBe("ready");
});

test("the contract's limits follow the protocol and the key store", () => {
  expect(ACCOUNT_LIMITS.displayName).toBe(LIMITS.displayName);
  // NFC can join up to four UTF-16 code units into one character, and the
  // store counts characters after normalization.
  expect(ACCOUNT_LIMITS.passphrase).toBeGreaterThanOrEqual(
    4 * PASSPHRASE_MAX_CHARACTERS,
  );
  const login = AccountStatusSchema.shape.account.options[1].shape.login;
  for (const value of [
    "octocat",
    "a",
    "a-b_c",
    "x".repeat(39),
    "",
    "a b",
    "x".repeat(40),
    "\u00e9",
  ]) {
    expect(login.safeParse(value).success, value).toBe(
      GITHUB_LOGIN_PATTERN.test(value),
    );
  }
});

// ---- The device session (part 3 of #94) ---------------------------------

test("the session is created after the key's load, also for a key that waits for its passphrase, and refreshed at startup", async () => {
  const h = harness();
  h.load = () => Promise.reject(new DeviceKeyError("passphrase_required"));
  h.sessionState = { kind: "key_not_loaded", account: SESSION_ACCOUNT };

  await h.service.initialize();

  expect(h.log).toEqual([
    "load",
    "session create",
    "read record",
    "status idle",
    "session refresh",
  ]);
  expect(h.service.status().device).toBe("key_not_loaded");

  // The unlock refreshes the session, which reads the loaded key.
  h.sessionState = SESSION_SIGNED_IN;
  h.load = async () => undefined;
  await expect(h.service.unlockDeviceKey(PASSPHRASE)).resolves.toEqual({
    outcome: "unlocked",
  });
  await settle();
  // The new state reaches the status, and the account is read again.
  expect(h.log.slice(-5)).toEqual([
    "load with passphrase",
    "status idle",
    "session refresh",
    "status idle",
    "read record",
  ]);
  expect(h.service.status().device).toBe("signed_in");
});

test("a sign-out that the API has not learned is reported at startup", async () => {
  const h = harness();
  h.sessionState = {
    kind: "signed_out",
    account: SESSION_ACCOUNT,
    reportPending: true,
  };

  await h.service.initialize();

  expect(h.log.slice(-2)).toEqual(["session refresh", "session reportSignOut"]);
  expect(h.service.status().device).toBe("sign_out_report_pending");
  h.emit({
    kind: "signed_out",
    account: SESSION_ACCOUNT,
    reportPending: false,
  });
  expect(h.service.status().device).toBe("signed_out");
});

test("a session that cannot be created is reported, and its actions are refused", async () => {
  const h = harness();
  h.createSession = () => {
    throw new Error("The device session needs a ready application.");
  };

  await h.service.initialize();

  // Without a session it is not known whether the person signed out, so
  // the status names no account (#195).
  expect(h.service.status()).toMatchObject({
    account: { kind: "hidden" },
    deviceKey: "ready",
    device: "unavailable",
  });
  expect(h.errors).toEqual(["The device session could not be created."]);
  for (const action of [h.service.signOut, h.service.removeDevice]) {
    await expect(action()).resolves.toEqual({
      outcome: "refused",
      reason: "not_signed_in",
    });
  }
  await expect(h.service.readDeviceList()).resolves.toEqual({
    ok: false,
    reason: "not_signed_in",
  });
  // A sign-in and "This is not me" still work without the session.
  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "started",
  });
});

test("every state of the session reaches the status as its code, without the session's account", async () => {
  const h = harness();
  await h.service.initialize();
  // The status takes the account from the record, also its sign-in expiry
  // (D4 on #95), and never the session's account.
  const sessionAccount = Object.freeze({
    ...SESSION_ACCOUNT,
    signInExpiresAt: "2026-12-05T10:00:00.000Z",
  });
  const sessionSignedIn: DeviceSessionState = Object.freeze({
    kind: "signed_in",
    account: sessionAccount,
  });
  const states: [DeviceSessionState, string][] = [
    [{ kind: "starting" }, "starting"],
    [{ kind: "no_device" }, "no_device"],
    [{ kind: "key_lost", account: sessionAccount }, "key_lost"],
    [{ kind: "unavailable", reason: "record_unreadable" }, "unavailable"],
    [{ kind: "key_not_loaded", account: sessionAccount }, "key_not_loaded"],
    [sessionSignedIn, "signed_in"],
    [
      { kind: "signed_out", account: sessionAccount, reportPending: false },
      "signed_out",
    ],
    [
      { kind: "signed_out", account: sessionAccount, reportPending: true },
      "sign_out_report_pending",
    ],
    [{ kind: "sign_in_required", account: sessionAccount }, "sign_in_required"],
    [{ kind: "auth_failed", account: sessionAccount }, "auth_failed"],
    [{ kind: "account_mismatch", account: sessionAccount }, "account_mismatch"],
    [{ kind: "removal_pending", account: sessionAccount }, "removal_pending"],
    [{ kind: "removed" }, "removed"],
    [{ kind: "revoked" }, "revoked"],
  ];
  for (const [state, code] of states) {
    h.emit(state);
    expect(h.service.status().device).toBe(code);
    expect(AccountStatusSchema.parse(h.service.status())).toEqual(
      h.service.status(),
    );
  }
  await settle();
  const sent = JSON.stringify(h.statuses);
  expect(sent).not.toContain(USER_ID);
  expect(sent).not.toContain(sessionAccount.signInExpiresAt);
  expect(sent).toContain(RECORD.signInExpiresAt);
  expect(sent).not.toContain(PUBLIC_KEY);
});

test("the status names the device's notes while the device waits for them, and a sign-in can start then", async () => {
  const h = harness();
  h.sessionState = { ...UNREAD_RECORD, notes: "unreadable" };
  await h.service.initialize();
  const { account } = h.service.status();
  expect(account.kind).toBe("signed_in");
  expect(h.service.status()).toMatchObject({
    device: "unavailable",
    deviceNotes: "unreadable",
  });

  const attempt = startedSignIn();
  h.start = async () => attempt.start;
  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "started",
  });
  // The API took the sign-in, but the earlier notes still lie there.
  h.sessionState = { ...UNREAD_RECORD, notes: "not_replaced" };
  attempt.settle(SIGNED_IN_OUTCOME);
  await settle();
  expect(h.service.status()).toMatchObject({
    account: { kind: "signed_in", login: "hubot" },
    lastOutcome: { code: "signed_in" },
    device: "unavailable",
    deviceNotes: "not_replaced",
  });
  expect(AccountStatusSchema.parse(h.service.status())).toEqual(
    h.service.status(),
  );

  h.emit(SESSION_SIGNED_IN);
  expect(h.service.status().device).toBe("signed_in");
  expect(h.service.status()).not.toHaveProperty("deviceNotes");
});

test("a device that stays unavailable for another reason publishes the change", async () => {
  const h = harness();
  await h.service.initialize();
  h.emit(UNREAD_RECORD);
  expect(h.statuses.at(-1)).not.toHaveProperty("deviceNotes");

  h.emit({ ...UNREAD_RECORD, notes: "unreadable" });
  expect(h.statuses.at(-1)).toMatchObject({
    device: "unavailable",
    deviceNotes: "unreadable",
  });

  h.emit(UNREAD_RECORD);
  expect(h.statuses.at(-1)?.device).toBe("unavailable");
  expect(h.statuses.at(-1)).not.toHaveProperty("deviceNotes");
});

test("a revoked device stops local execution once, resets the flow, and reads the account again", async () => {
  const h = harness();
  await h.service.initialize();
  h.start = async () => ({
    started: false,
    outcome: { kind: "failed", reason: "listener_unavailable" },
  });
  await h.service.startSignIn();
  h.log.length = 0;

  // The session deleted the key and then the record.
  h.record = { kind: "none" };
  h.emit({ kind: "revoked" });
  expect(h.log.slice(0, 3)).toEqual([
    "stop local execution",
    "reset flow",
    "status idle",
  ]);
  await settle();
  expect(h.service.status()).toMatchObject({
    account: { kind: "signed_out" },
    device: "revoked",
  });
  h.emit({ kind: "revoked" });
  expect(h.stopped).toBe(1);

  // A device that is revoked again later stops again.
  h.emit({ kind: "no_device" });
  h.emit({ kind: "revoked" });
  expect(h.stopped).toBe(2);

  // A local execution that cannot be stopped is reported.
  const failing = harness({
    stopLocalExecution: () => {
      throw new Error("busy");
    },
  });
  await failing.service.initialize();
  failing.emit({ kind: "revoked" });
  expect(failing.errors).toEqual(["The local execution could not be stopped."]);
  expect(failing.service.status().device).toBe("revoked");
});

test("a deletion from before a sign-in that ends during it keeps the account signed out", async () => {
  const h = harness();
  await h.service.initialize();
  h.emit({ kind: "revoked" });
  const attempt = startedSignIn();
  h.start = async () => attempt.start;
  await h.service.startSignIn();

  // The deletion ends only after the sign-in wrote its record.
  h.record = { kind: "none" };
  h.endDeletion();
  h.sessionState = { kind: "no_device" };
  const done = nextStatus(h, (status) => status.signIn.kind === "idle");
  attempt.settle(SIGNED_IN_OUTCOME);

  expect(await done).toMatchObject({ account: { kind: "signed_out" } });
  await settle();
  expect(h.service.status().account).toEqual({ kind: "signed_out" });
});

test("a sign-in tells the session when it starts and how it ended, also when it did not start", async () => {
  const outcomes: SignInOutcome[] = [
    SIGNED_IN_OUTCOME,
    {
      kind: "refused",
      code: "device_account_mismatch",
      deviceLogin: "octocat",
    },
    { kind: "failed", reason: "uncertain_refusal", apiError: "auth_failed" },
    { kind: "cancelled" },
  ];
  for (const outcome of outcomes) {
    const h = harness();
    await h.service.initialize();
    const attempt = startedSignIn();
    h.start = async () => attempt.start;
    h.log.length = 0;

    await h.service.startSignIn();
    const done = nextStatus(h, (status) => status.signIn.kind === "idle");
    attempt.settle(outcome);
    await done;

    const detail =
      outcome.kind === "refused"
        ? ` ${outcome.code}`
        : outcome.kind === "failed"
          ? ` ${outcome.reason}`
          : "";
    expect(h.log.filter((step) => step.startsWith("session"))).toEqual([
      "session signInStarted",
      `session signInFinished ${outcome.kind}${detail}`,
    ]);
    expect(h.log.indexOf("session signInStarted")).toBeLessThan(
      h.log.indexOf("start"),
    );
  }

  const h = harness();
  await h.service.initialize();
  h.log.length = 0;
  h.start = async () => ({
    started: false,
    outcome: { kind: "failed", reason: "api_origin_unset" },
  });
  await h.service.startSignIn();
  h.clock += SIGN_IN_START_COOLDOWN_MS;
  h.start = () => Promise.reject(new Error("broken"));
  await h.service.startSignIn();
  expect(h.log.filter((step) => step.startsWith("session"))).toEqual([
    "session signInStarted",
    "session signInFinished failed api_origin_unset",
    "session signInStarted",
    "session signInFinished failed unexpected",
  ]);
});

test("the session's state after a sign-in reaches the status", async () => {
  const h = harness();
  h.sessionState = { kind: "no_device" };
  h.record = { kind: "none" };
  await h.service.initialize();
  expect(h.service.status().device).toBe("no_device");
  const attempt = startedSignIn();
  h.start = async () => attempt.start;
  await h.service.startSignIn();

  h.sessionState = SESSION_SIGNED_IN;
  const done = nextStatus(h, (status) => status.signIn.kind === "idle");
  attempt.settle(SIGNED_IN_OUTCOME);

  expect(await done).toMatchObject({
    device: "signed_in",
    lastOutcome: { code: "signed_in" },
  });
});

test("a renewal is a GitHub sign-in of the signed-in device: it starts without a sign-out, the device and its account stay signed in, and the status names the new end (D4)", async () => {
  const h = harness();
  await h.service.initialize();
  expect(h.service.status()).toMatchObject({
    account: {
      kind: "signed_in",
      deviceId: DEVICE_ID,
      signInExpiresAt: RECORD.signInExpiresAt,
    },
    device: "signed_in",
  });
  const attempt = startedSignIn();
  h.start = async () => attempt.start;
  const before = h.statuses.length;

  // The panel's "Renew the sign-in" starts the same sign-in.
  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "started",
  });
  h.callback?.();
  expect(h.service.status().signIn).toEqual({ kind: "completing" });

  // The flow replaced the key of the same device and wrote its record with
  // the end that the API answered: 30 days after this sign-in.
  const renewed = Object.freeze({
    ...RECORD,
    signInExpiresAt: "2026-12-09T10:00:00.000Z",
  });
  h.record = { kind: "record", record: renewed };
  const done = nextStatus(h, (status) => status.signIn.kind === "idle");
  attempt.settle({
    kind: "signed_in",
    account: Object.freeze({
      userId: USER_ID,
      login: "octocat",
      displayName: "The Octocat",
      deviceId: DEVICE_ID,
      signInExpiresAt: renewed.signInExpiresAt,
    }),
    newDevice: false,
    login: "octocat",
  });

  expect(await done).toEqual({
    revision: expect.any(Number) as number,
    account: {
      kind: "signed_in",
      login: "octocat",
      displayName: "The Octocat",
      deviceId: DEVICE_ID,
      signInExpiresAt: "2026-12-09T10:00:00.000Z",
    },
    signIn: { kind: "idle" },
    lastOutcome: { code: "signed_in" },
    deviceKey: "ready",
    replacementPending: false,
    apiOrigin: "set",
    device: "signed_in",
  });
  // No status of the renewal hid the account, named another device, or
  // left the signed-in state, so the connection, the workspaces, and the
  // waiting chat messages, which follow the device, are kept.
  const during = h.statuses.slice(before);
  expect(during.map((status) => status.signIn.kind)).toEqual([
    "starting",
    "waiting",
    "completing",
    "idle",
  ]);
  for (const status of during) {
    expect(status.device).toBe("signed_in");
    expect(status.account).toMatchObject({
      kind: "signed_in",
      deviceId: DEVICE_ID,
    });
  }
  expect(h.log).not.toContain("session signOut");
  expect(h.log).toContain("session signInStarted");
  expect(h.log).toContain("session signInFinished signed_in");
});

test("a renewal that the API refused for another GitHub account keeps the device signed in and names the installation's login in the outcome (D4)", async () => {
  const h = harness();
  await h.service.initialize();
  const attempt = startedSignIn();
  h.start = async () => attempt.start;
  const before = h.statuses.length;

  await h.service.startSignIn();
  const done = nextStatus(h, (status) => status.signIn.kind === "idle");
  // The session keeps a device that was signed in when the sign-in
  // started signed in (the Project Manager's decision of 2026-11-09).
  attempt.settle({
    kind: "refused",
    code: "device_account_mismatch",
    deviceLogin: "octocat",
  });

  expect(await done).toMatchObject({
    account: {
      kind: "signed_in",
      login: "octocat",
      deviceId: DEVICE_ID,
      signInExpiresAt: RECORD.signInExpiresAt,
    },
    lastOutcome: { code: "device_account_mismatch", deviceLogin: "octocat" },
    device: "signed_in",
  });
  expect(h.log).toContain("session signInStarted");
  expect(h.log).toContain(
    "session signInFinished refused device_account_mismatch",
  );
  for (const status of h.statuses.slice(before)) {
    expect(status.device).toBe("signed_in");
    expect(status.account).toMatchObject({
      kind: "signed_in",
      deviceId: DEVICE_ID,
    });
  }
});

const REPLACEMENT_PENDING: SignInStart = Object.freeze({
  started: false,
  outcome: Object.freeze({ kind: "failed", reason: "replacement_pending" }),
});

test("a pending replacement that an authentication resolves starts the flow once more", async () => {
  const h = harness();
  await h.service.initialize();
  const attempt = startedSignIn();
  const starts = [REPLACEMENT_PENDING, attempt.start];
  h.start = async () => starts.shift() ?? REPLACEMENT_PENDING;
  h.keyStatus = {
    protection: "system",
    loaded: true,
    replacementPending: true,
    passphraseRequired: false,
  };
  h.authenticate = async () => {
    // The new key authenticated: the session confirmed the replacement.
    h.keyStatus = {
      protection: "system",
      loaded: true,
      replacementPending: false,
      passphraseRequired: false,
    };
    return { ok: true, value: SESSION_ACCOUNT };
  };
  h.log.length = 0;

  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "started",
  });

  expect(h.log.filter((step) => step !== "status starting")).toEqual([
    "session signInStarted",
    "create flow 1",
    "start",
    "session signInFinished failed replacement_pending",
    "session authenticate",
    "session signInStarted",
    "start",
    "status waiting",
  ]);
  expect(h.flows).toBe(1);
});

test("after an authentication that confirmed the new key, the flow is asked once more, also when the store still holds the previous key", async () => {
  const h = harness();
  await h.service.initialize();
  const starts = [REPLACEMENT_PENDING, startedSignIn().start];
  h.start = async () => starts.shift() ?? REPLACEMENT_PENDING;
  h.keyStatus = {
    protection: "system",
    loaded: true,
    replacementPending: true,
    passphraseRequired: false,
  };
  h.authenticate = async () => {
    // The new key authenticated: the session wrote the record with it, and
    // the store still holds the previous key.
    h.record = {
      kind: "record",
      record: { ...RECORD, publicKey: NEW_PUBLIC_KEY },
    };
    return { ok: true, value: SESSION_ACCOUNT };
  };

  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "started",
  });
  expect(h.log.filter((step) => step === "start")).toHaveLength(2);
});

test("a start in another browser keeps its option when the flow starts once more after a resolved replacement", async () => {
  const h = harness();
  await h.service.initialize();
  const starts = [REPLACEMENT_PENDING, startedSignIn(false).start];
  h.start = async () => starts.shift() ?? REPLACEMENT_PENDING;
  h.keyStatus = {
    protection: "system",
    loaded: true,
    replacementPending: true,
    passphraseRequired: false,
  };
  h.authenticate = async () => {
    h.keyStatus = {
      protection: "system",
      loaded: true,
      replacementPending: false,
      passphraseRequired: false,
    };
    return { ok: true, value: SESSION_ACCOUNT };
  };

  await expect(h.service.startSignIn({ browser: "other" })).resolves.toEqual({
    outcome: "started",
  });
  expect(h.openBrowser).toEqual([false, false]);
  expect(h.service.status().signIn).toMatchObject({
    kind: "waiting",
    opened: false,
    warning: SIGN_IN_URL_WARNING,
    browser: "other",
  });
});

test("both keys lost in the authentication also start the flow once more, which then registers a new device", async () => {
  const h = harness();
  await h.service.initialize();
  const starts = [REPLACEMENT_PENDING, startedSignIn().start];
  h.start = async () => starts.shift() ?? REPLACEMENT_PENDING;
  h.keyStatus = {
    protection: "system",
    loaded: true,
    replacementPending: true,
    passphraseRequired: false,
  };
  h.authenticate = async () => {
    // A second round refused both keys: the session deleted them.
    h.keyStatus = { protection: "none" };
    return { ok: false, reason: "key_lost" };
  };

  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "started",
  });
  expect(h.log.filter((step) => step === "start")).toHaveLength(2);
});

test("a pending replacement that the authentication does not resolve is reported without a second start, and the flow never loops", async () => {
  {
    // No answer: the store still holds the replacement.
    const h = harness();
    await h.service.initialize();
    h.start = async () => REPLACEMENT_PENDING;
    h.keyStatus = {
      protection: "system",
      loaded: true,
      replacementPending: true,
      passphraseRequired: false,
    };
    h.authenticate = async () => ({ ok: false, reason: "no_answer" });

    await expect(h.service.startSignIn()).resolves.toEqual({
      outcome: "failed",
      code: "replacement_pending",
    });
    expect(h.log.filter((step) => step === "start")).toHaveLength(1);
    expect(
      h.log.filter((step) => step === "session authenticate"),
    ).toHaveLength(1);
  }

  // The store says the replacement is resolved, but the flow answers
  // `replacement_pending` again: the second answer is shown as it is.
  const h = harness();
  await h.service.initialize();
  h.start = async () => REPLACEMENT_PENDING;
  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "failed",
    code: "replacement_pending",
  });
  expect(h.log.filter((step) => step === "start")).toHaveLength(2);
  expect(h.log.filter((step) => step === "session authenticate")).toHaveLength(
    1,
  );
  expect(h.log.filter((step) => step === "session signInStarted")).toHaveLength(
    2,
  );
  expect(h.service.status().lastOutcome).toEqual({
    code: "replacement_pending",
  });

  // An authentication or a key store that throws counts as unresolved.
  for (const broken of ["authenticate", "status"] as const) {
    const b = harness();
    await b.service.initialize();
    b.start = async () => REPLACEMENT_PENDING;
    if (broken === "authenticate") {
      b.authenticate = () => Promise.reject(new Error("broken"));
    } else {
      b.keyStatus = new Error("EIO");
    }
    await expect(b.service.startSignIn()).resolves.toEqual({
      outcome: "failed",
      code: "replacement_pending",
    });
    expect(b.log.filter((step) => step === "start")).toHaveLength(1);
    expect(b.errors).toEqual([
      "The pending key replacement could not be resolved.",
    ]);
  }
});

test("a start refused during the grace period of an uncertain sign-in says when a new sign-in can start, and nothing else (#199)", async () => {
  const GRACE_END = "2026-11-06T10:10:00.000Z";
  const h = harness();
  await h.service.initialize();
  h.start = async () => REPLACEMENT_PENDING;
  h.keyStatus = {
    protection: "system",
    loaded: true,
    replacementPending: true,
    passphraseRequired: false,
  };
  // The previous key authenticated during the grace period: both keys stay,
  // and the replacement is not resolved.
  h.authenticate = async () => ({ ok: true, value: SESSION_ACCOUNT });
  h.graceEnd = async () => GRACE_END;
  h.log.length = 0;

  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "failed",
    code: "replacement_pending",
  });
  expect(h.log.filter((step) => step.startsWith("session "))).toEqual([
    "session signInStarted",
    "session signInFinished failed replacement_pending",
    "session authenticate",
    "session replacementGraceEnd",
  ]);
  const status = h.service.status();
  expect(status.lastOutcome).toEqual({
    code: "replacement_pending",
    retryAfter: GRACE_END,
  });
  expect(Object.isFrozen(status.lastOutcome)).toBe(true);
  expect(AccountStatusSchema.parse(status)).toEqual(status);

  // Once the grace period has ended, the session names no end, and the
  // refusal stands alone; so it does when the session fails.
  for (const graceEnd of [
    async () => null,
    () => Promise.reject(new Error("broken")),
  ]) {
    h.graceEnd = graceEnd;
    await expect(h.service.startSignIn()).resolves.toEqual({
      outcome: "failed",
      code: "replacement_pending",
    });
    expect(h.service.status().lastOutcome).toEqual({
      code: "replacement_pending",
    });
  }

  // A start that is refused for another reason does not ask.
  const other = harness();
  await other.service.initialize();
  other.start = async () => ({
    started: false,
    outcome: { kind: "failed", reason: "listener_unavailable" },
  });
  other.graceEnd = async () => GRACE_END;
  await other.service.startSignIn();
  expect(other.service.status().lastOutcome).toEqual({
    code: "listener_unavailable",
  });
  expect(other.log).not.toContain("session replacementGraceEnd");
});

test("the status names the end of the wait after a first refusal of both keys, read again after each change of the session, and a start refused during it carries that end (#303)", async () => {
  const WAIT_END = "2026-11-06T10:10:00.000Z";
  const AUTH_FAILED_STATE: DeviceSessionState = {
    kind: "auth_failed",
    account: SESSION_ACCOUNT,
  };
  const h = harness();
  await h.service.initialize();
  await settle();
  expect(h.service.status()).not.toHaveProperty("lostKeyWaitEnd");
  h.keyStatus = {
    protection: "system",
    loaded: true,
    replacementPending: true,
    passphraseRequired: false,
  };

  // Both keys were refused once: the session's state changes, and the
  // service reads the end of the wait on its own, without a start.
  h.lostKeyEnd = async () => WAIT_END;
  const asks = h.lostKeyAsks;
  h.emit(AUTH_FAILED_STATE);
  await settle();
  expect(h.lostKeyAsks).toBe(asks + 1);
  const status = h.service.status();
  expect(status).toMatchObject({
    device: "auth_failed",
    replacementPending: true,
    lostKeyWaitEnd: WAIT_END,
  });
  expect(AccountStatusSchema.parse(status)).toEqual(status);

  // A start during the wait is refused with that end. The grace period
  // names none then, and is asked first.
  h.start = async () => REPLACEMENT_PENDING;
  h.authenticate = async () => ({
    ok: false,
    reason: "refused",
    code: "auth_failed",
  });
  h.log.length = 0;
  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "failed",
    code: "replacement_pending",
  });
  expect(h.log.filter((step) => step.startsWith("session "))).toEqual([
    "session signInStarted",
    "session signInFinished failed replacement_pending",
    "session authenticate",
    "session replacementGraceEnd",
  ]);
  expect(h.service.status()).toMatchObject({
    lastOutcome: { code: "replacement_pending", retryAfter: WAIT_END },
    lostKeyWaitEnd: WAIT_END,
  });
  expect(AccountStatusSchema.parse(h.service.status())).toEqual(
    h.service.status(),
  );
  // The grace period's end comes first when the session names one.
  h.graceEnd = async () => "2026-11-06T10:05:00.000Z";
  await h.service.startSignIn();
  expect(h.service.status().lastOutcome).toEqual({
    code: "replacement_pending",
    retryAfter: "2026-11-06T10:05:00.000Z",
  });
  h.graceEnd = async () => null;

  // A start refused during the wait reads it again, also when the device's
  // state stays the same: its authentication may have noted a new refusal.
  h.lostKeyEnd = async () => "2026-11-06T10:20:00.000Z";
  await h.service.startSignIn();
  await settle();
  expect(h.service.status()).toMatchObject({
    lastOutcome: {
      code: "replacement_pending",
      retryAfter: "2026-11-06T10:20:00.000Z",
    },
    lostKeyWaitEnd: "2026-11-06T10:20:00.000Z",
  });

  // Once the session names no end, or fails, the status names none either.
  for (const lostKeyEnd of [
    async () => null,
    () => Promise.reject(new Error("broken")),
  ]) {
    h.lostKeyEnd = async () => WAIT_END;
    h.emit({ kind: "sign_in_required", account: SESSION_ACCOUNT });
    await settle();
    expect(h.service.status().lostKeyWaitEnd).toBe(WAIT_END);
    h.lostKeyEnd = lostKeyEnd;
    h.emit(AUTH_FAILED_STATE);
    await settle();
    expect(h.service.status()).not.toHaveProperty("lostKeyWaitEnd");
  }

  // A revoked device and "This is not me" drop it at once.
  h.lostKeyEnd = async () => WAIT_END;
  h.emit({ kind: "sign_in_required", account: SESSION_ACCOUNT });
  await settle();
  expect(h.service.status().lostKeyWaitEnd).toBe(WAIT_END);
  h.record = { kind: "none" };
  h.emit({ kind: "revoked" });
  expect(h.service.status()).not.toHaveProperty("lostKeyWaitEnd");
  await settle();
  expect(h.service.status()).not.toHaveProperty("lostKeyWaitEnd");

  const forgotten = harness();
  await forgotten.service.initialize();
  forgotten.lostKeyEnd = async () => WAIT_END;
  forgotten.emit(AUTH_FAILED_STATE);
  await settle();
  expect(forgotten.service.status().lostKeyWaitEnd).toBe(WAIT_END);
  forgotten.lostKeyEnd = async () => null;
  let seen: AccountStatus | undefined;
  forgotten.service.onStatusChange((next) => {
    seen ??= next.account.kind === "signed_out" ? next : undefined;
  });
  await expect(forgotten.service.forgetAccount()).resolves.toMatchObject({
    outcome: "forgotten",
  });
  expect(seen).toBeDefined();
  expect(seen).not.toHaveProperty("lostKeyWaitEnd");
});

test("a read of the end of the wait that a later one overtook changes nothing (#303)", async () => {
  const h = harness();
  await h.service.initialize();
  await settle();
  const answers: ((end: string | null) => void)[] = [];
  h.lostKeyEnd = () =>
    new Promise((resolve) => {
      answers.push(resolve);
    });
  h.emit({ kind: "auth_failed", account: SESSION_ACCOUNT });
  h.emit({ kind: "sign_in_required", account: SESSION_ACCOUNT });
  await settle();
  expect(answers).toHaveLength(2);
  answers[1]?.("2026-11-06T10:20:00.000Z");
  await settle();
  answers[0]?.("2026-11-06T10:10:00.000Z");
  await settle();
  expect(h.service.status().lostKeyWaitEnd).toBe("2026-11-06T10:20:00.000Z");
});

test("a read of the end of the wait that was on its way when the device was revoked or the account forgotten on this device changes nothing (#303)", async () => {
  const WAIT_END = "2026-11-06T10:10:00.000Z";
  /** A harness whose read of the end, started by a refusal of both keys, is held. */
  async function heldRead() {
    const h = harness();
    await h.service.initialize();
    await settle();
    const answers: ((end: string | null) => void)[] = [];
    h.lostKeyEnd = () =>
      new Promise((resolve) => {
        answers.push(resolve);
      });
    h.emit({ kind: "auth_failed", account: SESSION_ACCOUNT });
    await settle();
    expect(answers).toHaveLength(1);
    return { h, answers };
  }

  const revoked = await heldRead();
  revoked.h.record = { kind: "none" };
  revoked.h.emit({ kind: "revoked" });
  await settle();
  revoked.answers[0]?.(WAIT_END);
  await settle();
  expect(revoked.answers).toHaveLength(1);
  expect(revoked.h.service.status()).toMatchObject({ device: "revoked" });
  expect(revoked.h.service.status()).not.toHaveProperty("lostKeyWaitEnd");

  const forgotten = await heldRead();
  await expect(forgotten.h.service.forgetAccount()).resolves.toMatchObject({
    outcome: "forgotten",
  });
  forgotten.answers[0]?.(WAIT_END);
  await settle();
  expect(forgotten.answers).toHaveLength(1);
  expect(forgotten.h.service.status().account).toEqual({ kind: "signed_out" });
  expect(forgotten.h.service.status()).not.toHaveProperty("lostKeyWaitEnd");
});

test("a sign-in that starts or finishes, or a start that is refused, with no replacement pending any more drops the end of the wait at once (#303)", async () => {
  const WAIT_END = "2026-11-06T10:10:00.000Z";
  /**
   * A harness during the wait, whose later reads of the end never answer,
   * so that only the service can drop it.
   */
  async function waiting() {
    const h = harness();
    await h.service.initialize();
    await settle();
    h.keyStatus = {
      protection: "system",
      loaded: true,
      replacementPending: true,
      passphraseRequired: false,
    };
    h.lostKeyEnd = async () => WAIT_END;
    h.emit({ kind: "auth_failed", account: SESSION_ACCOUNT });
    await settle();
    expect(h.service.status()).toMatchObject({
      replacementPending: true,
      lostKeyWaitEnd: WAIT_END,
    });
    h.lostKeyEnd = () => new Promise(() => undefined);
    return h;
  }
  const resolved: DeviceKeyStatus = {
    protection: "system",
    loaded: true,
    replacementPending: false,
    passphraseRequired: false,
  };

  // A start whose authentication resolved the replacement, while the sign-in
  // waits in the browser.
  const started = await waiting();
  const open = startedSignIn();
  const starts = [REPLACEMENT_PENDING, open.start];
  started.start = async () => starts.shift() ?? REPLACEMENT_PENDING;
  started.authenticate = async () => {
    started.keyStatus = resolved;
    return { ok: true, value: SESSION_ACCOUNT };
  };
  await expect(started.service.startSignIn()).resolves.toEqual({
    outcome: "started",
  });
  expect(started.service.status()).toMatchObject({
    signIn: { kind: "waiting" },
    replacementPending: false,
  });
  expect(started.service.status()).not.toHaveProperty("lostKeyWaitEnd");
  open.settle({ kind: "cancelled" });

  // A sign-in that finishes: the flow resolved the replacement.
  const finished = await waiting();
  const attempt = startedSignIn();
  finished.start = async () => attempt.start;
  await expect(finished.service.startSignIn()).resolves.toEqual({
    outcome: "started",
  });
  finished.keyStatus = resolved;
  finished.sessionState = SESSION_SIGNED_IN;
  const done = nextStatus(
    finished,
    (status) => status.lastOutcome?.code === "signed_in",
  );
  attempt.settle(SIGNED_IN_OUTCOME);
  const signedIn = await done;
  expect(signedIn).toMatchObject({ replacementPending: false });
  expect(signedIn).not.toHaveProperty("lostKeyWaitEnd");

  // A start that is refused, after its authentication resolved the
  // replacement.
  const refused = await waiting();
  refused.start = async () => ({
    started: false,
    outcome: { kind: "failed", reason: "no_answer" },
  });
  refused.keyStatus = resolved;
  await expect(refused.service.startSignIn()).resolves.toEqual({
    outcome: "failed",
    code: "no_answer",
  });
  expect(refused.service.status()).toMatchObject({
    lastOutcome: { code: "no_answer" },
    replacementPending: false,
  });
  expect(refused.service.status()).not.toHaveProperty("lostKeyWaitEnd");
});

test("a cancel while the pending replacement is resolved starts nothing more", async () => {
  const h = harness();
  await h.service.initialize();
  h.start = async () => REPLACEMENT_PENDING;
  let answer: () => void = () => undefined;
  h.authenticate = () =>
    new Promise((resolve) => {
      answer = () => resolve({ ok: true, value: SESSION_ACCOUNT });
    });

  const result = h.service.startSignIn();
  await settle();
  expect(h.log.at(-1)).toBe("session authenticate");
  expect(h.service.status().signIn).toEqual({ kind: "starting" });
  expect(h.service.cancelSignIn()).toBe(true);
  answer();

  await expect(result).resolves.toEqual({
    outcome: "failed",
    code: "replacement_pending",
  });
  expect(h.log.filter((step) => step === "start")).toHaveLength(1);
});

test("sign-out asks the session, which keeps the key, and maps its answer", async () => {
  const h = harness();
  await h.service.initialize();
  h.signOut = async () => {
    h.emit({
      kind: "signed_out",
      account: SESSION_ACCOUNT,
      reportPending: false,
    });
    return { ok: true, value: "reported" };
  };

  await expect(h.service.signOut()).resolves.toEqual({
    outcome: "signed_out",
  });
  expect(h.log).not.toContain("delete key");
  expect(h.log).not.toContain("delete record");
  // The record stays, but the status names no account while signed out.
  expect(h.service.status()).toMatchObject({
    account: { kind: "hidden" },
    device: "signed_out",
  });

  h.signOut = async () => ({ ok: true, value: "pending" });
  await expect(h.service.signOut()).resolves.toEqual({ outcome: "pending" });

  for (const [failure, reason] of [
    [{ ok: false, reason: "key_not_loaded" }, "key_not_loaded"],
    [{ ok: false, reason: "no_device" }, "no_device"],
    [
      { ok: false, reason: "refused", code: "device_revoked" },
      "device_revoked",
    ],
    [{ ok: false, reason: "refused", code: "conflict" }, "refused"],
    [{ ok: false, reason: "invalid_request" }, "failed"],
  ] as const) {
    h.signOut = async () => failure;
    await expect(h.service.signOut()).resolves.toEqual({
      outcome: "failed",
      reason,
    });
  }

  h.signOut = () => Promise.reject(new Error("broken"));
  await expect(h.service.signOut()).resolves.toEqual({
    outcome: "failed",
    reason: "failed",
  });
  expect(h.errors).toEqual(["The sign-out failed."]);
});

/** The details of the record's account, which no signed-out status names. */
const ACCOUNT_DETAILS = ["octocat", "The Octocat", DEVICE_ID];

test("while the device is signed out, the status names no account and no earlier outcome, and the next sign-in names them again (#195)", async () => {
  const h = harness();
  h.record = { kind: "none" };
  h.sessionState = { kind: "no_device" };
  await h.service.initialize();
  /** Runs a sign-in that ends with `outcome`, as the session would see it. */
  const signIn = async (outcome: SignInOutcome) => {
    const attempt = startedSignIn();
    h.start = async () => attempt.start;
    h.clock += SIGN_IN_START_COOLDOWN_MS;
    await expect(h.service.startSignIn()).resolves.toEqual({
      outcome: "started",
    });
    const done = nextStatus(h, (status) => status.signIn.kind === "idle");
    attempt.settle(outcome);
    return done;
  };
  const signedIn: SignInOutcome = {
    kind: "signed_in",
    account: {
      userId: USER_ID,
      login: "octocat",
      displayName: "The Octocat",
      deviceId: DEVICE_ID,
      signInExpiresAt: "2026-12-02T10:00:00.000Z",
    },
    newDevice: true,
    login: "octocat",
  };
  h.record = { kind: "record", record: RECORD };
  h.sessionState = SESSION_SIGNED_IN;
  expect(await signIn(signedIn)).toMatchObject({
    account: {
      kind: "signed_in",
      login: "octocat",
      displayName: "The Octocat",
      deviceId: DEVICE_ID,
    },
    lastOutcome: { code: "signed_in" },
    device: "signed_in",
  });

  // A sign-out whose report waits: the same status drops the account and
  // the outcome of the sign-in, and the record and the key stay (P-65).
  const signedOutFrom = h.statuses.length;
  h.signOut = async () => {
    h.emit({
      kind: "signed_out",
      account: SESSION_ACCOUNT,
      reportPending: true,
    });
    return { ok: true, value: "pending" };
  };
  await expect(h.service.signOut()).resolves.toEqual({ outcome: "pending" });
  expect(h.service.status()).toMatchObject({
    account: { kind: "hidden" },
    lastOutcome: null,
    device: "sign_out_report_pending",
  });
  expect(h.log).not.toContain("delete record");
  expect(h.log).not.toContain("delete key");

  // A sign-in that does not finish shows its own outcome, still without the
  // account, also once the API learned the sign-out.
  expect(await signIn({ kind: "cancelled" })).toMatchObject({
    account: { kind: "hidden" },
    lastOutcome: { code: "cancelled" },
    device: "sign_out_report_pending",
  });
  h.emit({
    kind: "signed_out",
    account: SESSION_ACCOUNT,
    reportPending: false,
  });
  expect(h.service.status()).toMatchObject({
    account: { kind: "hidden" },
    lastOutcome: { code: "cancelled" },
    device: "signed_out",
  });
  const signedOut = JSON.stringify(h.statuses.slice(signedOutFrom));
  for (const detail of ACCOUNT_DETAILS) {
    expect(signedOut).not.toContain(detail);
  }

  // The next sign-in names the account and its outcome again.
  h.sessionState = SESSION_SIGNED_IN;
  expect(await signIn({ ...signedIn, newDevice: false })).toMatchObject({
    account: {
      kind: "signed_in",
      login: "octocat",
      displayName: "The Octocat",
      deviceId: DEVICE_ID,
    },
    lastOutcome: { code: "signed_in" },
    device: "signed_in",
  });
});

test("after a restart of a signed-out device, no status names the account or an outcome, also while the session starts or the key is not usable, and This is not me confirms with the login in the main process (#195)", async () => {
  // The real session starts in `starting` and moves at its first refresh.
  // Before `signed_out` it may name a key that waits for its passphrase, a
  // lost key, or a key store that failed, with `signedOut`.
  const cases: [DeviceSessionState, AccountStatus["device"]][] = [
    [
      { kind: "signed_out", account: SESSION_ACCOUNT, reportPending: false },
      "signed_out",
    ],
    [
      { kind: "signed_out", account: SESSION_ACCOUNT, reportPending: true },
      "sign_out_report_pending",
    ],
    [
      { kind: "key_not_loaded", account: SESSION_ACCOUNT, signedOut: true },
      "key_not_loaded",
    ],
    [
      { kind: "key_lost", account: SESSION_ACCOUNT, signedOut: true },
      "key_lost",
    ],
    [
      { kind: "unavailable", reason: "key_store_failed", signedOut: true },
      "unavailable",
    ],
  ];
  for (const [state, device] of cases) {
    const h = harness();
    h.sessionState = { kind: "starting" };
    h.refreshTo = state;
    // A report that the API does not learn yet leaves the state as it is.
    h.reportSignOut = async () => ({ ok: true, value: "pending" });
    await h.service.initialize();

    expect(
      h.statuses.map((status) => status.device),
      device,
    ).toEqual(["starting", device]);
    expect(h.service.status(), device).toMatchObject({
      account: { kind: "hidden" },
      lastOutcome: null,
      device,
    });
    const sent = JSON.stringify(h.statuses);
    for (const detail of ACCOUNT_DETAILS) {
      expect(sent, device).not.toContain(detail);
    }

    // The session refuses the API removal of a signed-out device; the
    // account is forgotten locally all the same.
    h.removeDevice = async () => ({ ok: false, reason: "signed_out" });
    await expect(h.service.forgetAccount(), device).resolves.toEqual({
      outcome: "forgotten",
      removedAtServer: false,
    });
    expect(h.log, device).toContain("confirm octocat");
    expect(h.log, device).toContain("delete record");
    expect(h.service.status().account, device).toEqual({ kind: "signed_out" });
  }

  // A device that did not sign out is named once the session has read it.
  const h = harness();
  h.sessionState = { kind: "starting" };
  h.refreshTo = { kind: "key_not_loaded", account: SESSION_ACCOUNT };
  await h.service.initialize();
  expect(h.statuses.map((status) => status.account.kind)).toEqual([
    "hidden",
    "signed_in",
  ]);
});

test("a change of the signed-out flag alone, with the same device state, hides the account or names it again (#204)", async () => {
  const h = harness();
  h.sessionState = { kind: "key_lost", account: SESSION_ACCOUNT };
  await h.service.initialize();
  expect(h.service.status()).toMatchObject({
    account: { kind: "signed_in", login: "octocat" },
    device: "key_lost",
  });
  const before = h.statuses.length;

  h.emit({ kind: "key_lost", account: SESSION_ACCOUNT, signedOut: true });
  expect(h.statuses).toHaveLength(before + 1);
  expect(h.service.status()).toMatchObject({
    account: { kind: "hidden" },
    device: "key_lost",
  });

  h.emit({ kind: "key_lost", account: SESSION_ACCOUNT });
  expect(h.statuses).toHaveLength(before + 2);
  expect(h.service.status()).toMatchObject({
    account: { kind: "signed_in", login: "octocat" },
    device: "key_lost",
  });

  // The same state again changes nothing.
  h.emit({ kind: "key_lost", account: SESSION_ACCOUNT });
  expect(h.statuses).toHaveLength(before + 2);
});

test("after a sign-out, a sign-in refused because another GitHub account was used names the installation's login only (#195)", async () => {
  const h = harness();
  h.sessionState = {
    kind: "signed_out",
    account: SESSION_ACCOUNT,
    reportPending: false,
  };
  await h.service.initialize();
  const attempt = startedSignIn();
  h.start = async () => attempt.start;
  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "started",
  });
  const done = nextStatus(h, (status) => status.signIn.kind === "idle");
  // As the session answers: the sign-out marker stays.
  h.sessionState = {
    kind: "account_mismatch",
    account: SESSION_ACCOUNT,
    signedOut: true,
  };
  attempt.settle({
    kind: "refused",
    code: "device_account_mismatch",
    deviceLogin: "octocat",
  });

  expect(await done).toMatchObject({
    account: { kind: "hidden" },
    lastOutcome: { code: "device_account_mismatch", deviceLogin: "octocat" },
    device: "account_mismatch",
  });
  const sent = JSON.stringify(h.statuses);
  expect(sent).not.toContain("The Octocat");
  expect(sent).not.toContain(DEVICE_ID);

  // Without a sign-out, the mismatch names the account as before (#149).
  const kept = harness();
  kept.sessionState = { kind: "account_mismatch", account: SESSION_ACCOUNT };
  await kept.service.initialize();
  expect(kept.service.status().account).toMatchObject({
    kind: "signed_in",
    login: "octocat",
    displayName: "The Octocat",
  });
});

test("sign-out and removal are refused while busy and without an account, and the device list is not read then", async () => {
  const unavailable = HELD_BACK;
  const before = harness();
  for (const action of [before.service.signOut, before.service.removeDevice]) {
    await expect(action()).resolves.toEqual({
      outcome: "refused",
      reason: "busy",
    });
  }
  // The key is still loading.
  await expect(before.service.readDeviceList()).resolves.toEqual(unavailable);

  const h = harness();
  await h.service.initialize();
  const attempt = startedSignIn();
  h.start = async () => attempt.start;
  await h.service.startSignIn();
  for (const action of [h.service.signOut, h.service.removeDevice]) {
    await expect(action()).resolves.toEqual({
      outcome: "refused",
      reason: "busy",
    });
  }
  // A renewal pauses the reads from its code on (#233).
  h.callback?.();
  await expect(h.service.readDeviceList()).resolves.toEqual(unavailable);
  const done = nextStatus(h, (status) => status.signIn.kind === "idle");
  attempt.settle({ kind: "cancelled" });
  await done;

  let release: () => void = () => undefined;
  h.signOut = () =>
    new Promise((resolve) => {
      release = () => resolve({ ok: true, value: "reported" });
    });
  const signingOut = h.service.signOut();
  for (const action of [
    h.service.signOut,
    h.service.removeDevice,
    h.service.forgetAccount,
  ]) {
    await expect(action()).resolves.toEqual({
      outcome: "refused",
      reason: "busy",
    });
  }
  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "refused",
    reason: "busy",
  });
  await expect(h.service.readDeviceList()).resolves.toEqual(unavailable);
  release();
  await expect(signingOut).resolves.toEqual({ outcome: "signed_out" });
  expect(h.log).not.toContain("session listDevices");

  const signedOut = harness();
  signedOut.record = { kind: "none" };
  await signedOut.service.initialize();
  for (const action of [
    signedOut.service.signOut,
    signedOut.service.removeDevice,
  ]) {
    await expect(action()).resolves.toEqual({
      outcome: "refused",
      reason: "not_signed_in",
    });
  }
  await expect(signedOut.service.readDeviceList()).resolves.toEqual({
    ok: false,
    reason: "not_signed_in",
  });
  expect(signedOut.log.filter((step) => step.startsWith("session"))).toEqual([
    "session create",
    "session refresh",
  ]);
});

test("removing this device asks for confirmation, then the session, and resets the flow once the API confirmed", async () => {
  const h = harness();
  await h.service.initialize();
  h.start = async () => ({
    started: false,
    outcome: { kind: "failed", reason: "listener_unavailable" },
  });
  await h.service.startSignIn();
  h.log.length = 0;
  h.removeDevice = async () => {
    h.record = { kind: "none" };
    h.emit({ kind: "removed" });
    return { ok: true, value: "removed" };
  };

  await expect(h.service.removeDevice()).resolves.toEqual({
    outcome: "removed",
  });
  expect(h.log.slice(0, 2)).toEqual([
    "confirm removal octocat",
    "session removeDevice",
  ]);
  expect(h.log).toContain("reset flow");
  expect(h.log).not.toContain("stop local execution");
  await settle();
  expect(h.service.status()).toMatchObject({
    account: { kind: "signed_out" },
    device: "removed",
  });
});

test("a removal without a clear answer stays pending, and a refusal or a failure is mapped", async () => {
  const h = harness();
  await h.service.initialize();
  h.removeDevice = async () => {
    h.emit({ kind: "removal_pending", account: SESSION_ACCOUNT });
    return { ok: true, value: "pending" };
  };

  await expect(h.service.removeDevice()).resolves.toEqual({
    outcome: "pending",
  });
  expect(h.service.status().device).toBe("removal_pending");
  expect(h.log).not.toContain("reset flow");

  for (const [failure, reason] of [
    [{ ok: false, reason: "signed_out" }, "signed_out"],
    [{ ok: false, reason: "refused", code: "rate_limited" }, "rate_limited"],
    [
      { ok: false, reason: "refused", code: "sign_in_required" },
      "sign_in_required",
    ],
    [{ ok: false, reason: "refused", code: "conflict" }, "refused"],
  ] as const) {
    h.removeDevice = async () => failure;
    await expect(h.service.removeDevice()).resolves.toEqual({
      outcome: "failed",
      reason,
    });
  }
  h.removeDevice = () => Promise.reject(new Error("broken"));
  await expect(h.service.removeDevice()).resolves.toEqual({
    outcome: "failed",
    reason: "failed",
  });
  expect(h.errors).toEqual(["The device could not be removed."]);
});

test("removing this device asks nothing of the session when the person keeps it or the confirmation fails, and waits while it is open", async () => {
  const h = harness();
  await h.service.initialize();
  h.confirmRemoval = async () => false;
  await expect(h.service.removeDevice()).resolves.toEqual({
    outcome: "cancelled",
  });

  h.confirmRemoval = () => Promise.reject(new Error("no dialog"));
  await expect(h.service.removeDevice()).resolves.toEqual({
    outcome: "failed",
    reason: "failed",
  });
  expect(h.errors).toEqual(["The confirmation could not be shown."]);

  let answer: (confirmed: boolean) => void = () => undefined;
  h.confirmRemoval = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  const removing = h.service.removeDevice();
  for (const action of [
    h.service.removeDevice,
    h.service.signOut,
    h.service.forgetAccount,
  ]) {
    await expect(action()).resolves.toEqual({
      outcome: "refused",
      reason: "busy",
    });
  }
  answer(false);
  await expect(removing).resolves.toEqual({ outcome: "cancelled" });
  expect(h.log).not.toContain("session removeDevice");
});

// ---- The account's other devices (#95, D1) -------------------------------

/** The end of a registration lock that the device list reported. */
const LOCK_END = "2026-11-16T10:00:00.000Z";

const OTHER_DEVICE: OtherDevice = Object.freeze({
  id: OTHER_DEVICE_ID,
  label: "Work laptop",
  platform: "windows",
});

test("revoking another device asks the person with the login, the device, and the reason, then the session once, and answers revoked with the reason", async () => {
  const h = harness();
  await h.service.initialize();
  for (const reason of ["removed", "lost"] as const) {
    h.log.length = 0;
    await expect(
      h.service.revokeOtherDevice(OTHER_DEVICE, reason),
    ).resolves.toEqual({ outcome: "revoked", reason });
    expect(h.log).toEqual([
      `confirm revoke octocat Work laptop ${reason}`,
      `session revokeOtherDevice ${OTHER_DEVICE_ID} ${reason}`,
    ]);
  }
  h.log.length = 0;
  await expect(h.service.liftRegistrationLock(LOCK_END)).resolves.toEqual({
    outcome: "lifted",
  });
  // The confirmation gets the end of the lock that the device list reported.
  expect(h.log).toEqual([
    `confirm lift octocat until ${LOCK_END}`,
    "session liftRegistrationLock",
  ]);
  // This device stays signed in, and no status changed.
  expect(h.service.status()).toMatchObject({
    account: { kind: "signed_in", deviceId: DEVICE_ID },
    device: "signed_in",
  });
});

test("an uncertain answer is unknown and never sent again; a refusal or a failure is mapped to a closed set", async () => {
  const h = harness();
  await h.service.initialize();
  for (const reason of ["no_answer", "server_error", "unexpected_response"]) {
    h.revokeOther = async () => ({ ok: false, reason }) as SessionResult<null>;
    h.liftLock = async () => ({ ok: false, reason }) as SessionResult<null>;
    h.log.length = 0;
    await expect(
      h.service.revokeOtherDevice(OTHER_DEVICE, "lost"),
    ).resolves.toEqual({ outcome: "unknown" });
    await expect(h.service.liftRegistrationLock(LOCK_END)).resolves.toEqual({
      outcome: "unknown",
    });
    // One request each, and no other afterwards.
    await settle();
    expect(
      h.log.filter((step) => step.startsWith("session")),
      reason,
    ).toEqual([
      `session revokeOtherDevice ${OTHER_DEVICE_ID} lost`,
      "session liftRegistrationLock",
    ]);
  }

  for (const [failure, reason] of [
    [{ ok: false, reason: "refused", code: "not_found" }, "not_found"],
    [{ ok: false, reason: "refused", code: "conflict" }, "conflict"],
    [{ ok: false, reason: "refused", code: "rate_limited" }, "rate_limited"],
    [
      { ok: false, reason: "refused", code: "device_revoked" },
      "device_revoked",
    ],
    [{ ok: false, reason: "refused", code: "unauthorized" }, "refused"],
    [{ ok: false, reason: "refused", code: "forbidden" }, "refused"],
    [{ ok: false, reason: "removal_pending" }, "removal_pending"],
    [{ ok: false, reason: "signed_out" }, "signed_out"],
    [{ ok: false, reason: "invalid_request" }, "failed"],
  ] as const) {
    h.revokeOther = async () => failure;
    h.liftLock = async () => failure;
    await expect(
      h.service.revokeOtherDevice(OTHER_DEVICE, "removed"),
    ).resolves.toEqual({ outcome: "failed", reason });
    await expect(h.service.liftRegistrationLock(LOCK_END)).resolves.toEqual({
      outcome: "failed",
      reason,
    });
  }

  // A session that throws once it was asked: whether the server acted is
  // not known.
  h.revokeOther = () => Promise.reject(new Error(`broken ${OTHER_DEVICE_ID}`));
  h.liftLock = () => Promise.reject(new Error("broken"));
  await expect(
    h.service.revokeOtherDevice(OTHER_DEVICE, "lost"),
  ).resolves.toEqual({ outcome: "unknown" });
  await expect(h.service.liftRegistrationLock(LOCK_END)).resolves.toEqual({
    outcome: "unknown",
  });
  expect(h.errors).toEqual([
    "The device could not be revoked.",
    "The registration lock could not be lifted.",
  ]);
});

test("every failure of the session maps to the closed set of the device list's actions, and an uncertain one to unknown", () => {
  const uncertain = new Set([
    "no_answer",
    "server_error",
    "unexpected_response",
  ]);
  const seen = new Set<string>();
  for (const reason of [
    "api_origin_unset",
    "api_origin_invalid",
    "no_device",
    "key_lost",
    "key_not_loaded",
    "record_unreadable",
    "key_store_failed",
    "signed_out",
    "sign_in_running",
    "replacement_pending",
    "removal_pending",
    "record_not_saved",
    "invalid_request",
    "no_answer",
    "server_error",
    "unexpected_response",
  ] as const) {
    const code = deviceListActionFailure({ ok: false, reason });
    expect(code === "unknown", reason).toBe(uncertain.has(reason));
    seen.add(code);
  }
  for (const code of API_ERROR_CODES) {
    seen.add(deviceListActionFailure({ ok: false, reason: "refused", code }));
  }
  seen.add(deviceListActionFailure({ ok: false, reason: "refused" }));
  seen.delete("unknown");
  expect([...seen].sort()).toEqual([...DEVICE_LIST_ACTION_FAILURES].sort());
});

test("the device actions of the list are unavailable while a sign-in, a sign-out, a removal, This is not me, or an unlock runs, or the key loads, and ask nothing then", async () => {
  const refusal = { outcome: "refused", reason: "unavailable" };
  const tryBoth = async (h: Harness, name: string) => {
    await expect(
      h.service.revokeOtherDevice(OTHER_DEVICE, "lost"),
      name,
    ).resolves.toEqual(refusal);
    await expect(
      h.service.liftRegistrationLock(LOCK_END),
      name,
    ).resolves.toEqual(refusal);
  };

  // The key is still loading.
  const loading = harness();
  await tryBoth(loading, "loading");

  const h = harness();
  await h.service.initialize();
  // A sign-in.
  const attempt = startedSignIn();
  h.start = async () => attempt.start;
  await h.service.startSignIn();
  await tryBoth(h, "sign-in");
  const done = nextStatus(h, (status) => status.signIn.kind === "idle");
  attempt.settle({ kind: "cancelled" });
  await done;

  // A sign-out, a removal, and This is not me, each while it runs.
  const held: [string, () => Promise<unknown>, () => void][] = [];
  let release: () => void = () => undefined;
  h.signOut = () =>
    new Promise((resolve) => {
      release = () => resolve({ ok: true, value: "reported" });
    });
  held.push(["sign-out", h.service.signOut, () => release()]);
  for (const [name, start, end] of held) {
    const running = start();
    await tryBoth(h, name);
    end();
    await running;
  }
  let answerRemoval: (confirmed: boolean) => void = () => undefined;
  h.confirmRemoval = () =>
    new Promise((resolve) => {
      answerRemoval = resolve;
    });
  const removing = h.service.removeDevice();
  await tryBoth(h, "removal");
  answerRemoval(false);
  await removing;
  let answerForget: (confirmed: boolean) => void = () => undefined;
  h.confirm = () =>
    new Promise((resolve) => {
      answerForget = resolve;
    });
  const forgetting = h.service.forgetAccount();
  await settle();
  await tryBoth(h, "This is not me");
  answerForget(false);
  await forgetting;

  // An unlock.
  const locked = harness();
  locked.load = async (passphrase) => {
    if (passphrase === undefined) {
      throw new DeviceKeyError("passphrase_required");
    }
  };
  await locked.service.initialize();
  let unlocked: () => void = () => undefined;
  locked.load = () =>
    new Promise((resolve) => {
      unlocked = () => resolve();
    });
  const unlocking = locked.service.unlockDeviceKey(PASSPHRASE);
  await tryBoth(locked, "unlock");
  unlocked();
  await unlocking;

  for (const harnessOf of [loading, h, locked]) {
    expect(
      harnessOf.log.filter(
        (step) =>
          step.startsWith("confirm revoke") ||
          step.startsWith("confirm lift") ||
          step.startsWith("session revokeOtherDevice") ||
          step === "session liftRegistrationLock",
      ),
    ).toEqual([]);
  }
});

test("while a device action of the list runs, the other actions answer busy, reads and writes unavailable, and a second device action unavailable", async () => {
  const h = harness();
  await h.service.initialize();
  let answer: (confirmed: boolean) => void = () => undefined;
  h.confirmRevoke = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  const revoking = h.service.revokeOtherDevice(OTHER_DEVICE, "lost");
  await settle();

  for (const action of [
    h.service.signOut,
    h.service.removeDevice,
    h.service.forgetAccount,
  ]) {
    await expect(action()).resolves.toEqual({
      outcome: "refused",
      reason: "busy",
    });
  }
  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "refused",
    reason: "busy",
  });
  await expect(h.service.readDeviceList()).resolves.toEqual({
    ok: false,
    reason: "unavailable",
    heldBack: true,
  });
  await expect(
    h.service.readWorkspaceData("listWorkspaces", {}),
  ).resolves.toEqual(HELD_BACK);
  await expect(
    h.service.revokeOtherDevice(OTHER_DEVICE, "removed"),
  ).resolves.toEqual({ outcome: "refused", reason: "unavailable" });
  await expect(h.service.liftRegistrationLock(LOCK_END)).resolves.toEqual({
    outcome: "refused",
    reason: "unavailable",
  });

  answer(true);
  await expect(revoking).resolves.toEqual({
    outcome: "revoked",
    reason: "lost",
  });
  // The lock is released: the next action runs.
  await expect(h.service.liftRegistrationLock(LOCK_END)).resolves.toEqual({
    outcome: "lifted",
  });
  expect(
    h.log.filter((step) => step.startsWith("session revokeOtherDevice")),
  ).toEqual([`session revokeOtherDevice ${OTHER_DEVICE_ID} lost`]);
});

test("onReadsResumed tells once, after the lock that held a read back ends, also after a kept confirmation", async () => {
  const h = harness();
  await h.service.initialize();
  let resumed = 0;
  const remove = h.service.onReadsResumed(() => {
    resumed += 1;
  });

  // Without a read held back, an action that ends tells nothing.
  h.confirmRevoke = async () => false;
  await expect(
    h.service.revokeOtherDevice(OTHER_DEVICE, "lost"),
  ).resolves.toEqual({ outcome: "cancelled" });
  await settle();
  expect(resumed).toBe(0);

  // Reads held back during a revocation's confirmation, which is kept.
  let answer: (confirmed: boolean) => void = () => undefined;
  h.confirmRevoke = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  const revoking = h.service.revokeOtherDevice(OTHER_DEVICE, "lost");
  await settle();
  await expect(
    h.service.readWorkspaceData("listGrantRecords", {}),
  ).resolves.toEqual(HELD_BACK);
  await expect(h.service.readDeviceList()).resolves.toEqual(HELD_BACK);
  await settle();
  expect(resumed).toBe(0);
  answer(false);
  await expect(revoking).resolves.toEqual({ outcome: "cancelled" });
  await settle();
  expect(resumed).toBe(1);
  expect(h.requests).toEqual([]);

  // Told once: a later action tells nothing until a read is held back again.
  h.confirmRevoke = async () => true;
  await expect(
    h.service.revokeOtherDevice(OTHER_DEVICE, "removed"),
  ).resolves.toEqual({ outcome: "revoked", reason: "removed" });
  await settle();
  expect(resumed).toBe(1);

  // A read held back from the code of a renewal on: told at its outcome.
  const attempt = startedSignIn();
  h.start = async () => attempt.start;
  await h.service.startSignIn();
  h.callback?.();
  await expect(
    h.service.readWorkspaceData("listWorkspaces", {}),
  ).resolves.toEqual(HELD_BACK);
  await settle();
  expect(resumed).toBe(1);
  const done = nextStatus(h, (status) => status.signIn.kind === "idle");
  attempt.settle({ kind: "cancelled" });
  await done;
  await settle();
  expect(resumed).toBe(2);

  // A listener that throws is reported; a removed listener is not called.
  h.service.onReadsResumed(() => {
    throw new Error("broken");
  });
  remove();
  answer = () => undefined;
  h.confirmRevoke = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  const again = h.service.revokeOtherDevice(OTHER_DEVICE, "lost");
  await settle();
  await expect(h.service.readDeviceList()).resolves.toEqual(HELD_BACK);
  answer(false);
  await again;
  await settle();
  expect(resumed).toBe(2);
  expect(h.errors).toEqual(["A read listener failed."]);
});

test("while the device record cannot be read, reads and writes are held back and nothing is asked, and both are told once the device is back", async () => {
  const h = harness();
  await h.service.initialize();
  const told: string[] = [];
  h.service.onReadsResumed(() => told.push("reads"));
  h.service.onWritesResumed(() => told.push("writes"));
  h.emit(UNREAD_RECORD);
  await settle();
  h.log.length = 0;

  await expect(
    h.service.readWorkspaceData("listWorkspaces", {}),
  ).resolves.toEqual(HELD_BACK);
  await expect(h.service.readDeviceList()).resolves.toEqual(HELD_BACK);
  await expect(
    h.service.sendWorkspaceAction("leaveWorkspace", {
      workspaceId: WORKSPACE_ID,
    }),
  ).resolves.toEqual(HELD_BACK);
  // The person is not asked to confirm what cannot be sent.
  for (const action of [
    () => h.service.revokeOtherDevice(OTHER_DEVICE, "lost"),
    () => h.service.liftRegistrationLock(LOCK_END),
  ]) {
    await expect(action()).resolves.toEqual({
      outcome: "failed",
      reason: "record_unreadable",
    });
  }
  await settle();
  expect(h.log).toEqual([]);
  expect(told).toEqual([]);

  h.emit(SESSION_SIGNED_IN);
  await settle();
  expect(told).toEqual(["reads", "writes"]);
  await expect(
    h.service.readWorkspaceData("listWorkspaces", {}),
  ).resolves.toEqual({ ok: true, value: WORKSPACE_LIST });
});

test("a read for which the session could not read the device record was never sent, so it is held back while the device waits", async () => {
  const h = harness();
  await h.service.initialize();
  let told = 0;
  h.service.onReadsResumed(() => {
    told += 1;
  });
  const during = (reason: "record_unreadable" | "no_answer") => async () => {
    h.emit(UNREAD_RECORD);
    return { ok: false, reason } as const;
  };
  h.request = during("record_unreadable");
  await expect(
    h.service.readWorkspaceData("listWorkspaces", {}),
  ).resolves.toEqual(HELD_BACK);
  h.emit(SESSION_SIGNED_IN);
  await settle();
  expect(told).toBe(1);

  // One that was sent failed, also when the record cannot be read after it.
  h.request = during("no_answer");
  await expect(
    h.service.readWorkspaceData("listWorkspaces", {}),
  ).resolves.toEqual({ ok: false, reason: "unavailable" });
  h.emit(SESSION_SIGNED_IN);
  await settle();
  // The session read the record again right away: the retry can go.
  h.request = async () => ({ ok: false, reason: "record_unreadable" });
  await expect(
    h.service.readWorkspaceData("listWorkspaces", {}),
  ).resolves.toEqual({ ok: false, reason: "unavailable" });
  await settle();
  expect(told).toBe(1);
});

test("a read held back while the device record could not be read finds no account once the person signed out", async () => {
  const h = harness();
  await h.service.initialize();
  let told = 0;
  h.service.onReadsResumed(() => {
    told += 1;
  });
  h.emit(UNREAD_RECORD);
  await settle();
  await expect(
    h.service.readWorkspaceData("listWorkspaces", {}),
  ).resolves.toEqual(HELD_BACK);
  h.record = { kind: "none" };
  h.emit({ kind: "no_device" });
  await settle();
  expect(told).toBe(1);
  await expect(
    h.service.readWorkspaceData("listWorkspaces", {}),
  ).resolves.toEqual({ ok: false, reason: "not_signed_in" });
  expect(h.requests).toEqual([]);
});

test("onWritesResumed tells once, after the lock that held a write back ends, and never for a read, as onReadsResumed never does for a write", async () => {
  const h = harness();
  await h.service.initialize();
  const told: string[] = [];
  h.service.onReadsResumed(() => told.push("reads"));
  const remove = h.service.onWritesResumed(() => told.push("writes"));
  /** Holds back what `send` sends while a confirmation is open. */
  const during = async (send: () => Promise<unknown>) => {
    let answer: (confirmed: boolean) => void = () => undefined;
    h.confirmRevoke = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    const revoking = h.service.revokeOtherDevice(OTHER_DEVICE, "lost");
    await settle();
    await expect(send()).resolves.toEqual(HELD_BACK);
    await settle();
    expect(told).toEqual([]);
    answer(false);
    await revoking;
    await settle();
    return told.splice(0);
  };

  await expect(during(() => leave(h))).resolves.toEqual(["writes"]);
  await expect(during(() => readList(h))).resolves.toEqual(["reads"]);
  expect(h.requests).toEqual([]);

  // Told once: a later action tells nothing until a write is held back again.
  h.confirmRevoke = async () => false;
  await h.service.revokeOtherDevice(OTHER_DEVICE, "lost");
  await settle();
  expect(told).toEqual([]);

  // A listener that throws is reported; a removed listener is not called.
  h.service.onWritesResumed(() => {
    throw new Error("broken");
  });
  remove();
  await expect(during(() => leave(h))).resolves.toEqual([]);
  expect(h.errors).toEqual(["A write listener failed."]);
});

test("the device actions of the list ask nothing when the person keeps the confirmation or it fails, and refuse this device and a device that is not signed in", async () => {
  const h = harness();
  await h.service.initialize();
  h.confirmRevoke = async () => false;
  h.confirmLift = async () => false;
  await expect(
    h.service.revokeOtherDevice(OTHER_DEVICE, "lost"),
  ).resolves.toEqual({ outcome: "cancelled" });
  await expect(h.service.liftRegistrationLock(LOCK_END)).resolves.toEqual({
    outcome: "cancelled",
  });
  h.confirmRevoke = () => Promise.reject(new Error("no dialog"));
  h.confirmLift = () => Promise.reject(new Error("no dialog"));
  await expect(
    h.service.revokeOtherDevice(OTHER_DEVICE, "lost"),
  ).resolves.toEqual({ outcome: "failed", reason: "failed" });
  await expect(h.service.liftRegistrationLock(LOCK_END)).resolves.toEqual({
    outcome: "failed",
    reason: "failed",
  });
  expect(h.errors).toEqual([
    "The confirmation could not be shown.",
    "The confirmation could not be shown.",
  ]);

  // This installation's device has "Remove this device" instead; nothing
  // is asked.
  h.confirmRevoke = async () => true;
  await expect(
    h.service.revokeOtherDevice({ ...OTHER_DEVICE, id: DEVICE_ID }, "lost"),
  ).resolves.toEqual({ outcome: "refused", reason: "current_device" });

  // Without a device that is signed in with a ready key, nothing is asked.
  const signedOut = harness();
  signedOut.record = { kind: "none" };
  const states: DeviceSessionState[] = [
    { kind: "signed_out", account: SESSION_ACCOUNT, reportPending: false },
    { kind: "sign_in_required", account: SESSION_ACCOUNT },
    { kind: "removal_pending", account: SESSION_ACCOUNT },
    { kind: "key_not_loaded", account: SESSION_ACCOUNT },
  ];
  await signedOut.service.initialize();
  const harnesses = [signedOut];
  for (const state of states) {
    const other = harness();
    other.sessionState = state;
    await other.service.initialize();
    harnesses.push(other);
  }
  // The key's state comes from the key store's load, apart from the
  // session's state: a key that could not be loaded refuses the actions
  // too, also while the session names the device signed in.
  const unreadable = harness();
  unreadable.load = async () => {
    throw new DeviceKeyError("unreadable");
  };
  await unreadable.service.initialize();
  expect(unreadable.service.status()).toMatchObject({
    deviceKey: "unreadable",
    device: "signed_in",
  });
  harnesses.push(unreadable);
  for (const other of harnesses) {
    await expect(
      other.service.revokeOtherDevice(OTHER_DEVICE, "lost"),
      other.service.status().device,
    ).resolves.toEqual({ outcome: "refused", reason: "not_signed_in" });
    await expect(
      other.service.liftRegistrationLock(LOCK_END),
      other.service.status().device,
    ).resolves.toEqual({ outcome: "refused", reason: "not_signed_in" });
  }
  for (const other of [h, ...harnesses]) {
    expect(
      other.log.filter(
        (step) =>
          step.startsWith("session revokeOtherDevice") ||
          step === "session liftRegistrationLock",
      ),
    ).toEqual([]);
  }
  expect(
    h.log.filter((step) => step.startsWith("confirm revoke")),
  ).toHaveLength(2);
});

test("the listeners of a device action hear of a revocation and a lift that ended, and of no refusal or kept confirmation", async () => {
  const h = harness();
  await h.service.initialize();
  let heard = 0;
  h.service.onDeviceAction(() => {
    heard += 1;
    // The action released its lock before the listeners run.
    void h.service.readDeviceList();
  });

  await h.service.revokeOtherDevice(OTHER_DEVICE, "lost");
  await h.service.liftRegistrationLock(LOCK_END);
  expect(heard).toBe(2);
  h.revokeOther = async () => ({ ok: false, reason: "no_answer" });
  await h.service.revokeOtherDevice(OTHER_DEVICE, "removed");
  h.liftLock = async () => ({ ok: false, reason: "refused", code: "conflict" });
  await h.service.liftRegistrationLock(LOCK_END);
  expect(heard).toBe(4);
  await settle();
  expect(h.log.filter((step) => step === "session listDevices")).toHaveLength(
    4,
  );

  h.confirmRevoke = async () => false;
  await h.service.revokeOtherDevice(OTHER_DEVICE, "lost");
  await h.service.revokeOtherDevice({ ...OTHER_DEVICE, id: DEVICE_ID }, "lost");
  expect(heard).toBe(4);
});

test("the confirmations of a revocation name the device's label and platform and the login, keep the device by default, and only the revocation as lost names the 7-day lock; the lift names the end of the lock", () => {
  expect(REVOKE_DEVICE_CONFIRMATIONS).toEqual({
    removed: {
      type: "warning",
      buttons: ["Remove the device", "Keep"],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      title: "Remove a device",
      detail:
        "The server revokes the device at once: it can no longer connect, the agents that it hosts are disabled, and their unfinished runs are cancelled. A revoked device never comes back; that computer can sign in with GitHub again as a new device. No registration lock starts.",
    },
    lost: {
      type: "warning",
      buttons: ["Revoke as lost", "Keep"],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      title: "Revoke a lost device",
      detail:
        "The server revokes the device at once: it can no longer connect, the agents that it hosts are disabled, and their unfinished runs are cancelled. This starts a 7-day registration lock: for 7 days no new device can register on this account, unless you lift the lock on one of your active devices. Devices that are registered already can still sign in.",
    },
  });
  expect(REVOKE_DEVICE_CONFIRMATIONS.lost.detail).toContain(
    "7-day registration lock",
  );
  expect(REVOKE_DEVICE_CONFIRMATIONS.removed.detail).not.toMatch(/7-day/);
  for (const confirmation of Object.values(REVOKE_DEVICE_CONFIRMATIONS)) {
    expect(Object.isFrozen(confirmation)).toBe(true);
    expect(Object.isFrozen(confirmation.buttons)).toBe(true);
  }
  expect(Object.isFrozen(REVOKE_DEVICE_CONFIRMATIONS)).toBe(true);
  expect(
    revokeDeviceConfirmationMessage("octocat", OTHER_DEVICE, "removed"),
  ).toBe(
    'Remove the device "Work laptop" (Windows) from the GitHub account octocat?',
  );
  expect(
    revokeDeviceConfirmationMessage(
      "octocat",
      { label: "Mac", platform: "macos" },
      "lost",
    ),
  ).toBe(
    'Revoke the device "Mac" (macOS) of the GitHub account octocat as lost?',
  );
  expect(
    revokeDeviceConfirmationMessage(
      "octocat",
      { label: "Server", platform: "linux" },
      "lost",
    ),
  ).toContain("(Linux)");
  expect(revokeDeviceConfirmed({ response: 0 })).toBe(true);
  for (const response of [1, 2, -1]) {
    expect(revokeDeviceConfirmed({ response })).toBe(false);
  }

  expect(LIFT_REGISTRATION_LOCK_CONFIRMATION).toEqual({
    type: "warning",
    buttons: ["Lift the lock", "Keep"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: "Lift the registration lock",
    detail:
      "New devices can then register on this account again at once. The lock protects the account after a device was lost: lift it only when you are about to register a new device yourself.",
  });
  expect(Object.isFrozen(LIFT_REGISTRATION_LOCK_CONFIRMATION)).toBe(true);
  // The message names the end of the lock, in the format of the devices
  // section: the date and the time, in the given locale and time zone.
  expect(
    liftRegistrationLockConfirmationMessage(
      "octocat",
      "2026-11-16T10:00:00.000Z",
      dialogTimeFormat("en-GB", "UTC"),
    ),
  ).toBe(
    "Lift the registration lock of the GitHub account octocat, which ends at 16 Nov 2026, 10:00?",
  );
  expect(
    liftRegistrationLockConfirmationMessage(
      "octocat",
      "2026-11-16T10:00:00.000Z",
      dialogTimeFormat("en-GB", "Europe/Istanbul"),
    ),
  ).toContain("which ends at 16 Nov 2026, 13:00?");
  expect(
    liftRegistrationLockConfirmationMessage("octocat", "not a time"),
  ).toContain("which ends at not a time?");
  // By default, the system's time zone.
  expect(dialogTimeFormat().resolvedOptions().timeZone).toBe(
    new Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  expect(dialogTimeFormat("en-GB").resolvedOptions()).toMatchObject({
    dateStyle: "medium",
    timeStyle: "short",
  });
  expect(liftRegistrationLockConfirmed({ response: 0 })).toBe(true);
  expect(liftRegistrationLockConfirmed({ response: 1 })).toBe(false);
});

test("the device list read answers the session's devices and lock, maps the session's failures like a read, and reports a session that throws", async () => {
  const h = harness();
  await h.service.initialize();
  const list = Object.freeze({
    devices: Object.freeze([
      DEVICE_ITEM,
      Object.freeze({
        ...DEVICE_ITEM,
        id: OTHER_DEVICE_ID,
        label: "Windows computer",
        platform: "windows",
        lastSeenAt: null,
        revokedAt: "2026-11-02T08:00:00.000Z",
        current: false,
      }),
    ]),
    registrationLockedUntil: "2026-11-09T08:00:00.000Z",
  }) as unknown as DeviceList;
  h.listDevices = async () => ({ ok: true, value: list });

  // The main process keeps every field; the IPC view chooses what crosses.
  await expect(h.service.readDeviceList()).resolves.toEqual({
    ok: true,
    value: list,
  });
  // A read, not an action: it takes no lock and needs no cooldown.
  await expect(h.service.readDeviceList()).resolves.toEqual({
    ok: true,
    value: list,
  });
  expect(h.log.filter((step) => step === "session listDevices")).toHaveLength(
    2,
  );

  const cases: [SessionResult<DeviceList>, string][] = [
    [{ ok: false, reason: "no_answer" }, "unavailable"],
    [{ ok: false, reason: "server_error" }, "unavailable"],
    [{ ok: false, reason: "refused", code: "rate_limited" }, "rate_limited"],
    [
      { ok: false, reason: "refused", code: "sign_in_required" },
      "not_signed_in",
    ],
    [{ ok: false, reason: "signed_out" }, "not_signed_in"],
    [{ ok: false, reason: "refused", code: "forbidden" }, "failed"],
    [{ ok: false, reason: "unexpected_response" }, "failed"],
  ];
  for (const [result, reason] of cases) {
    h.listDevices = async () => result;
    await expect(
      h.service.readDeviceList(),
      JSON.stringify(result),
    ).resolves.toEqual({ ok: false, reason });
  }
  expect(h.errors).toEqual([]);

  h.listDevices = () => Promise.reject(new Error("broken"));
  await expect(h.service.readDeviceList()).resolves.toEqual({
    ok: false,
    reason: "unavailable",
  });
  expect(h.errors).toEqual(["The device list could not be read."]);
});

test("a device list read is unavailable during a device action, and its answer is dropped when an action began or the device changed meanwhile", async () => {
  const h = harness();
  await h.service.initialize();
  let answer: (value: SessionResult<DeviceList>) => void = () => undefined;
  h.listDevices = () =>
    new Promise((resolve) => {
      answer = resolve;
    });

  // A removal whose confirmation is kept begins and ends while the read is
  // on its way.
  const reading = h.service.readDeviceList();
  await tick();
  h.confirmRemoval = async () => false;
  await expect(h.service.removeDevice()).resolves.toEqual({
    outcome: "cancelled",
  });
  answer({ ok: true, value: DEVICE_LIST });
  await expect(reading).resolves.toEqual(OVERTAKEN);

  // During the removal's confirmation, no read is sent.
  let confirm: (value: boolean) => void = () => undefined;
  h.confirmRemoval = () =>
    new Promise((resolve) => {
      confirm = resolve;
    });
  const removing = h.service.removeDevice();
  await tick();
  const sent = h.log.filter((step) => step === "session listDevices").length;
  await expect(h.service.readDeviceList()).resolves.toEqual({
    ok: false,
    reason: "unavailable",
    heldBack: true,
  });
  expect(h.log.filter((step) => step === "session listDevices")).toHaveLength(
    sent,
  );
  confirm(false);
  await expect(removing).resolves.toEqual({ outcome: "cancelled" });

  // The session finds the device revoked while the list is on its way.
  h.listDevices = async () => {
    h.emit({ kind: "revoked" });
    return { ok: true, value: DEVICE_LIST };
  };
  await expect(h.service.readDeviceList()).resolves.toEqual({
    ok: false,
    reason: "not_signed_in",
  });
});

test("the listeners of a device action hear of a sign-out, a removal, and This is not me that ended, and of no refusal or kept confirmation", async () => {
  const heard: string[] = [];
  const listen = (h: Harness) =>
    h.service.onDeviceAction(() => {
      // A read that the listener starts is not refused for the action
      // itself: its lock is released.
      heard.push(`${h.service.status().device}`);
    });

  const h = harness();
  await h.service.initialize();
  const stop = listen(h);
  h.confirmRemoval = async () => false;
  await expect(h.service.removeDevice()).resolves.toEqual({
    outcome: "cancelled",
  });
  h.confirm = async () => false;
  await expect(h.service.forgetAccount()).resolves.toEqual({
    outcome: "cancelled",
  });
  expect(heard).toEqual([]);

  // A removal that the API refused changed nothing on the device, but the
  // account's devices may have changed.
  h.confirmRemoval = async () => true;
  h.removeDevice = async () => ({
    ok: false,
    reason: "refused",
    code: "conflict",
  });
  await expect(h.service.removeDevice()).resolves.toEqual({
    outcome: "failed",
    reason: "refused",
  });
  expect(heard).toEqual(["signed_in"]);

  // A read in the listener is sent: the action's lock is released.
  const reads: unknown[] = [];
  const stopRead = h.service.onDeviceAction(() => {
    reads.push(h.service.readDeviceList());
  });
  h.signOut = async () => ({ ok: true, value: "reported" });
  await expect(h.service.signOut()).resolves.toEqual({
    outcome: "signed_out",
  });
  expect(heard).toEqual(["signed_in", "signed_in"]);
  await expect(reads[0]).resolves.toEqual({ ok: true, value: DEVICE_LIST });
  stopRead();

  // A refusal before the action began is not heard.
  const busy = harness();
  const stopBusy = listen(busy);
  await expect(busy.service.signOut()).resolves.toEqual({
    outcome: "refused",
    reason: "busy",
  });
  await expect(busy.service.forgetAccount()).resolves.toEqual({
    outcome: "refused",
    reason: "busy",
  });
  expect(heard).toHaveLength(2);
  stopBusy();

  // This is not me that forgot the account is heard, and a listener that
  // throws is reported without stopping the others.
  const forget = harness();
  await forget.service.initialize();
  forget.service.onDeviceAction(() => {
    throw new Error("broken");
  });
  const stopForget = listen(forget);
  await expect(forget.service.forgetAccount()).resolves.toMatchObject({
    outcome: "forgotten",
  });
  expect(heard).toHaveLength(3);
  expect(forget.errors).toContain("A device action listener failed.");

  // A removed listener hears nothing more.
  stop();
  stopForget();
  h.signOut = async () => ({ ok: true, value: "reported" });
  await h.service.signOut();
  expect(heard).toHaveLength(3);
});

test("This is not me forgets the account on this installation also when the API removal is pending, refused, or fails", async () => {
  const answers: [
    string,
    () => Promise<SessionResult<"removed" | "pending">>,
    string[],
  ][] = [
    ["pending", async () => ({ ok: true, value: "pending" }), []],
    ["signed out", async () => ({ ok: false, reason: "signed_out" }), []],
    [
      "refused",
      async () => ({ ok: false, reason: "refused", code: "conflict" }),
      [],
    ],
    [
      "broken",
      () => Promise.reject(new Error("broken")),
      ["The device could not be removed at the server."],
    ],
  ];
  for (const [name, removeDevice, errors] of answers) {
    const h = harness();
    await h.service.initialize();
    h.removeDevice = removeDevice;
    h.log.length = 0;

    await expect(h.service.forgetAccount(), name).resolves.toEqual({
      outcome: "forgotten",
      removedAtServer: false,
    });
    expect(h.log).toEqual([
      "confirm octocat",
      "session removeDevice",
      "delete record",
      "delete registration marker",
      "delete key",
      "status idle",
      "session refresh",
    ]);
    expect(h.errors).toEqual(errors);
    expect(h.service.status().account).toEqual({ kind: "signed_out" });
  }
});

// ---- Review fixes: background refresh, removal, list --------------------

/** Holds the fake session's next `reportSignOut` until `release`. */
function holdReport(h: Harness): () => void {
  let release: () => void = () => undefined;
  const answer = h.reportSignOut;
  h.reportSignOut = () => {
    h.reportSignOut = answer;
    return new Promise((resolve) => {
      release = () => resolve({ ok: true, value: "reported" });
    });
  };
  return () => release();
}

const SIGNED_OUT_PENDING: DeviceSessionState = Object.freeze({
  kind: "signed_out",
  account: SESSION_ACCOUNT,
  reportPending: true,
});

test("This is not me waits for the background refresh before it asks, removes, or deletes anything", async () => {
  const h = harness();
  h.sessionState = SIGNED_OUT_PENDING;
  const release = holdReport(h);

  const initializing = h.service.initialize();
  await settle();
  expect(h.log.at(-1)).toBe("session reportSignOut");
  const forgetting = h.service.forgetAccount();
  // The forget holds the lock while it waits: other actions are busy.
  for (const action of [
    h.service.forgetAccount,
    h.service.signOut,
    h.service.removeDevice,
  ]) {
    await expect(action()).resolves.toEqual({
      outcome: "refused",
      reason: "busy",
    });
  }
  await expect(h.service.readDeviceList()).resolves.toEqual({
    ok: false,
    reason: "unavailable",
    heldBack: true,
  });
  await settle();
  expect(h.log.at(-1)).toBe("session reportSignOut");

  release();
  await initializing;
  await expect(forgetting).resolves.toEqual({
    outcome: "forgotten",
    removedAtServer: true,
  });
  const reported = h.log.indexOf("session reportSignOut");
  expect(h.log.slice(reported + 1, reported + 4)).toEqual([
    "confirm octocat",
    "session removeDevice",
    "delete record",
  ]);
});

test("every action of the session waits for the background refresh, also the one after an unlock", async () => {
  const actions: [string, (h: Harness) => Promise<unknown>, string][] = [
    ["sign-out", (h) => h.service.signOut(), "session signOut"],
    ["removal", (h) => h.service.removeDevice(), "confirm removal octocat"],
    ["list", (h) => h.service.readDeviceList(), "session listDevices"],
    ["sign-in", (h) => h.service.startSignIn(), "session signInStarted"],
  ];
  for (const [name, act, step] of actions) {
    const h = harness();
    h.load = async (passphrase) => {
      if (passphrase === undefined) {
        throw new DeviceKeyError("passphrase_required");
      }
    };
    await h.service.initialize();
    // After the unlock the session finds the sign-out to report.
    h.sessionState = SIGNED_OUT_PENDING;
    const release = holdReport(h);
    await h.service.unlockDeviceKey(PASSPHRASE);
    await settle();
    expect(h.log.at(-1), name).toBe("session reportSignOut");
    h.emit(SESSION_SIGNED_IN);

    const acting = act(h);
    await settle();
    expect(h.log, name).not.toContain(step);
    release();
    await acting;
    expect(h.log.indexOf(step), name).toBeGreaterThan(
      h.log.indexOf("session reportSignOut"),
    );
  }
});

test("sign-out is refused while a removal is pending, so a confirmed removal is never dropped", async () => {
  const h = harness();
  h.sessionState = { kind: "removal_pending", account: SESSION_ACCOUNT };
  await h.service.initialize();

  await expect(h.service.signOut()).resolves.toEqual({
    outcome: "failed",
    reason: "removal_pending",
  });
  expect(h.log).not.toContain("session signOut");
  // The removal can be retried.
  await expect(h.service.removeDevice()).resolves.toEqual({
    outcome: "removed",
  });
});

test("removing this device is refused before the confirmation while the key waits for its passphrase", async () => {
  const h = harness();
  h.load = () => Promise.reject(new DeviceKeyError("passphrase_required"));
  h.sessionState = { kind: "key_not_loaded", account: SESSION_ACCOUNT };
  await h.service.initialize();

  await expect(h.service.removeDevice()).resolves.toEqual({
    outcome: "failed",
    reason: "key_not_loaded",
  });
  expect(h.log.filter((step) => step.startsWith("confirm"))).toEqual([]);
  expect(h.log).not.toContain("session removeDevice");
});

test("a device list read takes no lock: the person's actions run while it is on its way, and its answer is dropped", async () => {
  const h = harness();
  await h.service.initialize();
  let answer: () => void = () => undefined;
  h.listDevices = () =>
    new Promise((resolve) => {
      answer = () => resolve({ ok: true, value: DEVICE_LIST });
    });

  const listing = h.service.readDeviceList();
  await settle();
  // The sign-out is not refused as busy.
  await expect(h.service.signOut()).resolves.toEqual({
    outcome: "signed_out",
  });
  answer();
  await expect(listing).resolves.toEqual(OVERTAKEN);
});

test("a sign-out that could not be saved is not named as done, says so before its report ends, and the next action waits for that report", async () => {
  const h = harness();
  await h.service.initialize();
  h.signOut = async () => {
    h.emit(SIGNED_OUT_PENDING);
    return { ok: true, value: "not_saved" };
  };
  const release = holdReport(h);

  await expect(h.service.signOut()).resolves.toEqual({
    outcome: "failed",
    reason: "failed",
  });
  expect(h.log.at(-1)).toBe("session reportSignOut");

  const starting = h.service.startSignIn();
  await settle();
  expect(h.service.status().signIn).toEqual({ kind: "starting" });
  expect(h.log).not.toContain("session signInStarted");
  release();
  await starting;
  expect(h.log).toContain("session signInStarted");
  expect(h.errors).toEqual([]);
});

test("a cancel while the sign-in waits for the background refresh never opens the browser", async () => {
  const h = harness();
  h.sessionState = SIGNED_OUT_PENDING;
  const release = holdReport(h);
  const initializing = h.service.initialize();
  await settle();
  expect(h.log.at(-1)).toBe("session reportSignOut");

  const starting = h.service.startSignIn();
  await settle();
  expect(h.service.status().signIn).toEqual({ kind: "starting" });
  expect(h.service.cancelSignIn()).toBe(true);
  release();
  await initializing;

  await expect(starting).resolves.toEqual({
    outcome: "failed",
    code: "cancelled",
  });
  expect(h.log).not.toContain("start");
  expect(h.log).not.toContain("session signInStarted");
  expect(h.flows).toBe(0);
  expect(h.service.status()).toMatchObject({
    signIn: { kind: "idle" },
    lastOutcome: { code: "cancelled" },
  });
  // The next start is not held back by a cooldown: no browser opened.
  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "started",
  });
});

test("a sign-in between the key's load and the startup refresh waits for the refresh", async () => {
  const h = harness();
  let release: () => void = () => undefined;
  h.readGate = new Promise((resolve) => {
    release = resolve;
  });
  const initializing = h.service.initialize();
  await settle();
  // The key is loaded, and the record read is on its way.
  expect(h.log).toEqual(["load", "session create", "read record"]);

  const starting = h.service.startSignIn();
  await settle();
  expect(h.log).not.toContain("start");
  h.readGate = null;
  release();
  await initializing;

  await expect(starting).resolves.toEqual({ outcome: "started" });
  expect(h.log.indexOf("start")).toBeGreaterThan(
    h.log.indexOf("session refresh"),
  );
});

describe("a sign-out that the API has not learned yet", () => {
  const SIGNED_OUT_REPORTED: DeviceSessionState = {
    ...SIGNED_OUT_PENDING,
    reportPending: false,
  };
  const NO_ANSWER = { ok: false, reason: "no_answer" } as const;
  const MINUTE_MS = 60_000;
  const reports = (h: Harness) =>
    h.log.filter((step) => step === "session reportSignOut").length;
  /** Ends the one wait that runs, and returns how long it was. */
  const endWait = async (h: Harness): Promise<number> => {
    expect(h.timers).toHaveLength(1);
    const [timer] = h.timers.splice(0);
    timer?.callback();
    await settle();
    return timer?.delayMs ?? 0;
  };
  /** The report reaches the API from now on. */
  const goOnline = (h: Harness) => {
    h.reportSignOut = async () => {
      h.emit(SIGNED_OUT_REPORTED);
      return { ok: true, value: "reported" };
    };
  };
  /** A signed-in device whose person signs out without a connection. */
  const signedOutOffline = async (): Promise<Harness> => {
    const h = harness();
    await h.service.initialize();
    h.signOut = async () => {
      h.emit(SIGNED_OUT_PENDING);
      return { ok: true, value: "pending" };
    };
    h.reportSignOut = async () => NO_ANSWER;
    await expect(h.service.signOut()).resolves.toEqual({ outcome: "pending" });
    expect(reports(h)).toBe(0);
    return h;
  };

  test("is reported again after a growing wait of at most 5 minutes, until the API learns it", async () => {
    const h = await signedOutOffline();

    const waits: number[] = [];
    for (let tries = 1; tries <= 6; tries += 1) {
      waits.push(await endWait(h));
      expect(reports(h)).toBe(tries);
      expect(h.service.status().device).toBe("sign_out_report_pending");
    }
    expect(waits).toEqual([
      30_000,
      1 * MINUTE_MS,
      2 * MINUTE_MS,
      4 * MINUTE_MS,
      5 * MINUTE_MS,
      5 * MINUTE_MS,
    ]);

    goOnline(h);
    await endWait(h);
    expect(reports(h)).toBe(7);
    expect(h.service.status().device).toBe("signed_out");
    expect(h.timers).toEqual([]);
    expect(h.errors).toEqual([]);
  });

  test("is reported again after a start without a connection, and after a start that could not read the device record", async () => {
    const offline = harness();
    offline.sessionState = { kind: "starting" };
    offline.refreshTo = SIGNED_OUT_PENDING;
    offline.reportSignOut = async () => NO_ANSWER;
    await offline.service.initialize();
    expect(reports(offline)).toBe(1);

    const unread = harness();
    unread.sessionState = UNREAD_RECORD;
    await unread.service.initialize();
    expect(unread.timers).toEqual([]);
    // The session reads the record again by itself, without a request.
    unread.emit(SIGNED_OUT_PENDING);
    await settle();
    expect(reports(unread)).toBe(0);

    for (const h of [offline, unread]) {
      goOnline(h);
      expect(await endWait(h)).toBe(30_000);
      expect(h.service.status().device).toBe("signed_out");
      expect(h.timers).toEqual([]);
    }
  });

  test("is reported at once when the system resumes, and the wait starts from its first length again", async () => {
    const h = await signedOutOffline();
    await endWait(h);
    await endWait(h);
    expect(reports(h)).toBe(2);

    h.service.systemResumed();
    await settle();
    expect(reports(h)).toBe(3);
    expect(await endWait(h)).toBe(30_000);
    expect(await endWait(h)).toBe(1 * MINUTE_MS);

    goOnline(h);
    h.service.systemResumed();
    await settle();
    expect(reports(h)).toBe(6);
    expect(h.service.status().device).toBe("signed_out");
    expect(h.timers).toEqual([]);

    // The API knows it: another resume reports nothing.
    h.service.systemResumed();
    await settle();
    expect(reports(h)).toBe(6);
  });

  test("is never reported twice at the same time, and an action of the person waits for the report", async () => {
    const h = await signedOutOffline();
    const release = holdReport(h);
    await endWait(h);
    expect(reports(h)).toBe(1);

    // Neither a resume nor the end of the next wait starts a second one.
    h.service.systemResumed();
    await settle();
    await endWait(h);
    expect(reports(h)).toBe(1);

    const starting = h.service.startSignIn();
    await settle();
    expect(h.log).not.toContain("session signInStarted");
    release();
    await expect(starting).resolves.toEqual({ outcome: "started" });
    expect(h.log).toContain("session signInStarted");
  });

  test("is not reported while a sign-in is open, and is reported again after one that was cancelled", async () => {
    const h = await signedOutOffline();
    const attempt = startedSignIn();
    h.start = async () => attempt.start;
    await h.service.startSignIn();

    await endWait(h);
    h.service.systemResumed();
    await settle();
    expect(reports(h)).toBe(0);

    expect(h.service.cancelSignIn()).toBe(true);
    await settle();
    expect(h.service.status().signIn).toEqual({ kind: "idle" });
    goOnline(h);
    // The waits of the open sign-in were no tries.
    expect(await endWait(h)).toBe(30_000);
    expect(reports(h)).toBe(1);
    expect(h.service.status().device).toBe("signed_out");
  });

  test("is not reported while This is not me asks the person, and is reported again after a no", async () => {
    const h = await signedOutOffline();
    let answer: (yes: boolean) => void = () => undefined;
    h.confirm = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    const forgetting = h.service.forgetAccount();
    await settle();
    await endWait(h);
    h.service.systemResumed();
    await settle();
    expect(reports(h)).toBe(0);

    answer(false);
    await expect(forgetting).resolves.toMatchObject({ outcome: "cancelled" });
    goOnline(h);
    await endWait(h);
    expect(reports(h)).toBe(1);
    expect(h.service.status().device).toBe("signed_out");
  });

  test("is not reported any more after a sign-in, a removal, This is not me, or the quit", async () => {
    const ends: [string, (h: Harness) => Promise<unknown>][] = [
      [
        "a sign-in",
        async (h) => {
          const attempt = startedSignIn();
          h.start = async () => attempt.start;
          await h.service.startSignIn();
          h.sessionState = SESSION_SIGNED_IN;
          attempt.settle(SIGNED_IN_OUTCOME);
          await settle();
          expect(h.service.status().device).toBe("signed_in");
        },
      ],
      [
        "a removal",
        async (h) => {
          h.emit({ kind: "removed" });
        },
      ],
      [
        "This is not me",
        async (h) => {
          h.refreshTo = { kind: "no_device" };
          await expect(h.service.forgetAccount()).resolves.toMatchObject({
            outcome: "forgotten",
          });
        },
      ],
      [
        "the quit",
        async (h) => {
          h.service.close();
        },
      ],
    ];
    for (const [name, end] of ends) {
      const h = await signedOutOffline();
      expect(h.timers, name).toHaveLength(1);
      await end(h);
      await settle();
      expect(h.timers, name).toEqual([]);
      h.service.systemResumed();
      await settle();
      expect(h.timers, name).toEqual([]);
      expect(reports(h), name).toBe(0);
    }

    // A quit while a report runs: its failure starts no other wait.
    const h = await signedOutOffline();
    let fail: () => void = () => undefined;
    h.reportSignOut = () =>
      new Promise((resolve) => {
        fail = () => resolve(NO_ANSWER);
      });
    await endWait(h);
    h.service.close();
    fail();
    await settle();
    expect(h.timers).toEqual([]);
    expect(reports(h)).toBe(1);
  });

  test("is not reported again after a refusal that stays, until the next start", async () => {
    const answers: [SessionResult<"reported" | "pending">, boolean][] = [
      [{ ok: false, reason: "refused", code: "auth_failed" }, false],
      [{ ok: false, reason: "refused", code: "bad_request" }, false],
      [{ ok: false, reason: "refused", code: "not_found" }, false],
      [{ ok: false, reason: "api_origin_unset" }, false],
      [{ ok: false, reason: "api_origin_invalid" }, false],
      [{ ok: false, reason: "refused", code: "rate_limited" }, true],
      [{ ok: false, reason: "refused", code: "unauthorized" }, true],
      [{ ok: false, reason: "no_answer" }, true],
      [{ ok: false, reason: "server_error" }, true],
      [{ ok: false, reason: "unexpected_response" }, true],
      [{ ok: false, reason: "key_store_failed" }, true],
    ];
    for (const [answer, again] of answers) {
      const name = JSON.stringify(answer);
      const h = await signedOutOffline();
      h.reportSignOut = async () => answer;
      await endWait(h);
      expect(reports(h), name).toBe(1);
      expect(h.timers, name).toHaveLength(again ? 1 : 0);
      h.service.systemResumed();
      await settle();
      expect(reports(h), name).toBe(again ? 2 : 1);

      // The report of the start counts as well.
      const started = harness();
      started.sessionState = SIGNED_OUT_PENDING;
      started.reportSignOut = async () => answer;
      await started.service.initialize();
      expect(reports(started), name).toBe(1);
      expect(started.timers, name).toHaveLength(again ? 1 : 0);
    }

    // A later sign-out is reported again.
    const h = await signedOutOffline();
    h.reportSignOut = async () => ({
      ok: false,
      reason: "refused",
      code: "auth_failed",
    });
    await endWait(h);
    expect(h.timers).toEqual([]);
    h.emit(SESSION_SIGNED_IN);
    await h.service.signOut();
    expect(await endWait(h)).toBe(30_000);
    expect(reports(h)).toBe(2);
  });

  test("a report that throws is written to the log and tried again", async () => {
    const h = await signedOutOffline();
    h.reportSignOut = () => Promise.reject(new Error("broken"));
    await endWait(h);
    expect(h.errors).toEqual(["The sign-out could not be reported."]);
    goOnline(h);
    expect(await endWait(h)).toBe(1 * MINUTE_MS);
    expect(h.service.status().device).toBe("signed_out");
  });

  test("does not keep the process alive while it waits", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const started = vi.spyOn(globalThis, "setTimeout");
      const h = harness({ scheduleTimer: undefined });
      h.sessionState = SIGNED_OUT_PENDING;
      h.reportSignOut = async () => NO_ANSWER;
      await h.service.initialize();

      expect(started.mock.calls.map(([, delayMs]) => delayMs)).toEqual([
        30_000,
      ]);
      const timer = started.mock.results[0]?.value as NodeJS.Timeout;
      expect(timer.hasRef()).toBe(false);
      h.service.close();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });
});

// ---- Connection (#26) --------------------------------------------------

test("the connection's challenge is signed by the session, and only the frame or nothing comes back", async () => {
  const h = harness();
  await expect(
    h.service.signWebSocketChallenge(CHALLENGE),
    "before the session exists",
  ).resolves.toEqual({ ok: false });
  await h.service.initialize();
  h.log.length = 0;

  await expect(h.service.signWebSocketChallenge(CHALLENGE)).resolves.toEqual({
    ok: true,
    frame: AUTH_RESPONSE,
  });
  expect(h.log).toEqual(["session signWebSocketChallenge"]);

  // A failure keeps its reason and the API's code inside the main process.
  h.signChallenge = async () => ({
    ok: false,
    reason: "refused",
    code: "sign_in_required",
  });
  await expect(h.service.signWebSocketChallenge(CHALLENGE)).resolves.toEqual({
    ok: false,
  });

  h.signChallenge = () => Promise.reject(new Error("broken"));
  await expect(h.service.signWebSocketChallenge(CHALLENGE)).resolves.toEqual({
    ok: false,
  });
  expect(h.errors).toEqual(["The connection's challenge could not be signed."]);
});

test("a pending replacement is resolved with one authentication before the challenge is signed again", async () => {
  const h = harness();
  await h.service.initialize();
  const answers: SessionResult<AuthResponseFrame>[] = [
    { ok: false, reason: "replacement_pending" },
    { ok: true, value: AUTH_RESPONSE },
  ];
  h.signChallenge = async () =>
    answers.shift() ?? { ok: false, reason: "replacement_pending" };
  h.log.length = 0;

  await expect(h.service.signWebSocketChallenge(CHALLENGE)).resolves.toEqual({
    ok: true,
    frame: AUTH_RESPONSE,
  });
  expect(h.log.filter((line) => line.startsWith("session"))).toEqual([
    "session signWebSocketChallenge",
    "session authenticate",
    "session signWebSocketChallenge",
  ]);
  // The key's replacement is read again for the status.
  expect(h.log).toContain("read record");

  // An authentication that fails is not followed by a second signature, and
  // a second `replacement_pending` is not retried.
  const cases: [SessionResult<SessionAccount>, string[]][] = [
    [
      { ok: false, reason: "no_answer" },
      ["session signWebSocketChallenge", "session authenticate"],
    ],
    [
      { ok: true, value: SESSION_ACCOUNT },
      [
        "session signWebSocketChallenge",
        "session authenticate",
        "session signWebSocketChallenge",
      ],
    ],
  ];
  for (const [authenticated, calls] of cases) {
    h.authenticate = async () => authenticated;
    h.signChallenge = async () => ({
      ok: false,
      reason: "replacement_pending",
    });
    h.log.length = 0;
    await expect(h.service.signWebSocketChallenge(CHALLENGE)).resolves.toEqual({
      ok: false,
    });
    expect(h.log.filter((line) => line.startsWith("session"))).toEqual(calls);
  }
});

test("the authentication for a pending replacement waits for no action and runs none while an action holds the key", async () => {
  const h = harness();
  await h.service.initialize();
  h.signChallenge = async () => ({ ok: false, reason: "replacement_pending" });
  let finishSignOut: (
    value: SessionResult<"reported" | "pending">,
  ) => void = () => undefined;
  h.signOut = () =>
    new Promise((resolve) => {
      finishSignOut = resolve;
    });
  const signingOut = h.service.signOut();
  await new Promise((resolve) => setImmediate(resolve));
  h.log.length = 0;

  await expect(h.service.signWebSocketChallenge(CHALLENGE)).resolves.toEqual({
    ok: false,
  });
  expect(h.log.filter((line) => line.startsWith("session"))).toEqual([
    "session signWebSocketChallenge",
  ]);

  finishSignOut({ ok: true, value: "reported" });
  await signingOut;
});

test("a close reason of the connection reaches the session for the connection's device, and device_revoked stops local execution once", async () => {
  const h = harness();
  await h.service.initialize();
  h.refuseDevice = async (code) => {
    const next: DeviceSessionState =
      code === "device_revoked"
        ? { kind: "revoked" }
        : { kind: "sign_in_required", account: SESSION_ACCOUNT };
    // The session publishes the state, then answers with it.
    h.emit(next);
    return { state: next, refusal: "stands" };
  };
  const seen: string[] = [];
  const original = h.refuseDevice;
  h.refuseDevice = async (code, deviceId) => {
    seen.push(`${code} ${deviceId}`);
    return original(code, deviceId);
  };

  await h.service.deviceRefused("sign_in_required", DEVICE_ID);
  expect(h.service.status().device).toBe("sign_in_required");
  expect(h.stopped).toBe(0);

  await h.service.deviceRefused("device_revoked", DEVICE_ID);
  expect(seen).toEqual([
    `sign_in_required ${DEVICE_ID}`,
    `device_revoked ${DEVICE_ID}`,
  ]);
  expect(h.service.status()).toMatchObject({
    device: "revoked",
    account: { kind: "signed_out" },
  });
  expect(h.stopped).toBe(1);
});

test("the answer to a refusal is still_signed_in only when the session says that the refusal is over and the device is signed in", async () => {
  const h = harness();
  // Without a session, nothing is known about the device.
  await expect(
    h.service.deviceRefused("auth_failed", DEVICE_ID),
  ).resolves.toBeUndefined();
  await h.service.initialize();

  for (const [refusal, answer] of [
    ["key_replaced", "still_signed_in"],
    ["ended", "still_signed_in"],
    // For example the record could not be read, and the state is the old one.
    ["stands", undefined],
  ] as const) {
    h.refuseDevice = async () => ({ state: SESSION_SIGNED_IN, refusal });
    await expect(
      h.service.deviceRefused("auth_failed", DEVICE_ID),
      refusal,
    ).resolves.toBe(answer);
  }

  h.refuseDevice = () => Promise.reject(new Error("broken"));
  await expect(
    h.service.deviceRefused("auth_failed", DEVICE_ID),
  ).resolves.toBeUndefined();
  for (const refusal of ["stands", "ended"] as const) {
    h.refuseDevice = async () => ({
      state: { kind: "auth_failed", account: SESSION_ACCOUNT },
      refusal,
    });
    await expect(
      h.service.deviceRefused("auth_failed", DEVICE_ID),
      refusal,
    ).resolves.toBeUndefined();
    expect(h.service.status().device).toBe("auth_failed");
  }
});

test("a refusal that the session ignores changes nothing, and one that fails still stops local execution after device_revoked", async () => {
  const h = harness();
  await h.service.initialize();
  // Another device: the session keeps its state.
  h.refuseDevice = async () => ({
    state: SESSION_SIGNED_IN,
    refusal: "stands",
  });
  await h.service.deviceRefused("device_revoked", OTHER_DEVICE_ID);
  expect(h.service.status().device).toBe("signed_in");
  expect(h.stopped).toBe(0);

  h.refuseDevice = () => Promise.reject(new Error("broken"));
  await h.service.deviceRefused("sign_in_required", DEVICE_ID);
  expect(h.stopped).toBe(0);
  await h.service.deviceRefused("device_revoked", DEVICE_ID);
  expect(h.stopped).toBe(1);
  expect(h.errors).toEqual([
    "The device session could not apply the connection's refusal.",
    "The device session could not apply the connection's refusal.",
  ]);
});

test("device_revoked stops local execution also when the session still holds that device, because it could not read the record", async () => {
  const h = harness();
  await h.service.initialize();
  h.refuseDevice = async () => ({
    state: SESSION_SIGNED_IN,
    refusal: "stands",
  });

  await h.service.deviceRefused("sign_in_required", DEVICE_ID);
  expect(h.stopped).toBe(0);

  await h.service.deviceRefused("device_revoked", DEVICE_ID);
  expect(h.stopped).toBe(1);
  expect(h.service.status().device).toBe("signed_in");

  // Another read found the record unreadable before the session answered.
  h.refuseDevice = async () => {
    const next: DeviceSessionState = {
      kind: "unavailable",
      reason: "record_unreadable",
    };
    h.emit(next);
    return { state: next, refusal: "stands" };
  };
  await h.service.deviceRefused("device_revoked", DEVICE_ID);
  expect(h.stopped).toBe(2);
});

test("a late device_revoked for an earlier device never stops the local execution of the device that is signed in, also when the session fails", async () => {
  const h = harness();
  await h.service.initialize();
  h.refuseDevice = () => Promise.reject(new Error("broken"));

  await h.service.deviceRefused("device_revoked", OTHER_DEVICE_ID);

  expect(h.stopped).toBe(0);
  expect(h.service.status().device).toBe("signed_in");
});

// ---- Workspace reads (#27, #28) ----------------------------------------

/** Waits until the pending promise callbacks and I/O callbacks have run. */
function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** Makes the session's next answers wait; the result settles them. */
function heldAnswer(h: Harness) {
  let finish: (result: SessionResult<unknown>) => void = () => undefined;
  h.request = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  return (result: SessionResult<unknown>) => finish(result);
}

test("a workspace read goes to the session with the allowlist's route, parameters, query, and cap, and only the parsed answer comes back", async () => {
  const h = harness();
  await h.service.initialize();
  h.log.length = 0;

  await expect(
    h.service.readWorkspaceData("listWorkspaces", {}),
  ).resolves.toEqual({ ok: true, value: WORKSPACE_LIST });
  await expect(
    h.service.readWorkspaceData(
      "listMessages",
      { projectId: PROJECT_ID },
      { beforeSeq: 120 },
    ),
  ).resolves.toEqual({ ok: true, value: WORKSPACE_LIST });
  expect(h.log).toEqual([
    "session request /workspaces",
    "session request /projects/:projectId/messages",
  ]);
  expect(h.requests).toEqual([
    {
      route: WORKSPACE_READS.listWorkspaces.route,
      params: {},
      answer: WORKSPACE_READS.listWorkspaces.answer,
      maxAnswerBytes: 2 * 1024 * 1024,
    },
    {
      route: WORKSPACE_READS.listMessages.route,
      params: { projectId: PROJECT_ID },
      query: { beforeSeq: "120", limit: "50" },
      answer: WORKSPACE_READS.listMessages.answer,
      maxAnswerBytes: 4 * 1024 * 1024,
    },
  ]);
});

test("only the allowlist's reads are sent, checked by type and at runtime", async () => {
  const h = harness();
  await h.service.initialize();
  const read = h.service.readWorkspaceData;
  const refused: (() => Promise<unknown>)[] = [
    // @ts-expect-error A route that is not on the allowlist.
    () => read("listDevices", {}),
    // @ts-expect-error A POST route of the protocol.
    () => read("createWorkspace", {}),
    () => read("toString" as "listWorkspaces", {}),
    // @ts-expect-error A query for a read that takes none.
    () => read("listAgents", { projectId: PROJECT_ID }, { limit: 5 }),
    // @ts-expect-error A missing path parameter.
    () => read("getWorkspace", {}),
    () =>
      read("getWorkspace", {
        workspaceId: WORKSPACE_ID,
        extra: WORKSPACE_ID,
      } as never),
    // A page larger than the cap holds.
    () => read("listMessages", { projectId: PROJECT_ID }, { limit: 51 }),
    () => read("listMessages", { projectId: PROJECT_ID }, { beforeSeq: 0 }),
  ];
  for (const call of refused) {
    await expect(call()).resolves.toEqual({ ok: false, reason: "failed" });
  }
  expect(h.requests).toEqual([]);
});

test("a read is not signed in without an account, and maps the session's failures to a closed set", async () => {
  const none = harness();
  none.record = { kind: "none" };
  await none.service.initialize();
  await expect(
    none.service.readWorkspaceData("listWorkspaces", {}),
  ).resolves.toEqual({ ok: false, reason: "not_signed_in" });
  expect(none.requests).toEqual([]);

  const h = harness();
  await h.service.initialize();
  const cases: [SessionResult<unknown>, string][] = [
    [{ ok: false, reason: "refused", code: "not_found" }, "not_found"],
    [{ ok: false, reason: "refused", code: "rate_limited" }, "rate_limited"],
    [{ ok: false, reason: "refused", code: "unauthorized" }, "not_signed_in"],
    [{ ok: false, reason: "refused", code: "forbidden" }, "failed"],
    [{ ok: false, reason: "signed_out" }, "not_signed_in"],
    [{ ok: false, reason: "removal_pending" }, "not_signed_in"],
    [{ ok: false, reason: "sign_in_running" }, "unavailable"],
    [{ ok: false, reason: "no_answer" }, "unavailable"],
    [{ ok: false, reason: "server_error" }, "unavailable"],
    // An answer too large or outside the response schema.
    [{ ok: false, reason: "unexpected_response" }, "failed"],
  ];
  for (const [result, reason] of cases) {
    h.request = async () => result;
    await expect(
      h.service.readWorkspaceData("listRuns", { projectId: PROJECT_ID }),
      JSON.stringify(result),
    ).resolves.toEqual({ ok: false, reason });
  }

  h.request = () => Promise.reject(new Error("broken"));
  await expect(
    h.service.readWorkspaceData("listAgents", { projectId: PROJECT_ID }),
  ).resolves.toEqual({ ok: false, reason: "unavailable" });
  expect(h.errors).toEqual(["The workspace data could not be read."]);
});

test("a read takes no lock: the device list is read while a read is on its way, and both keep their answers", async () => {
  const h = harness();
  await h.service.initialize();
  const finish = heldAnswer(h);
  const reading = h.service.readWorkspaceData("listWorkspaces", {});
  await tick();
  expect(h.requests).toHaveLength(1);

  await expect(h.service.readDeviceList()).resolves.toEqual({
    ok: true,
    value: DEVICE_LIST,
  });

  finish({ ok: true, value: WORKSPACE_LIST });
  await expect(reading).resolves.toEqual({ ok: true, value: WORKSPACE_LIST });
});

test("a read is unavailable during This is not me, a sign-out, and a device removal", async () => {
  const h = harness();
  await h.service.initialize();

  let confirm: (value: boolean) => void = () => undefined;
  h.confirm = () =>
    new Promise((resolve) => {
      confirm = resolve;
    });
  const forgetting = h.service.forgetAccount();
  await tick();
  await expect(
    h.service.readWorkspaceData("listWorkspaces", {}),
  ).resolves.toEqual(HELD_BACK);
  confirm(false);
  await forgetting;

  let signedOut: (value: SessionResult<"reported" | "pending">) => void = () =>
    undefined;
  h.signOut = () =>
    new Promise((resolve) => {
      signedOut = resolve;
    });
  const signingOut = h.service.signOut();
  await tick();
  await expect(
    h.service.readWorkspaceData("getWorkspace", { workspaceId: WORKSPACE_ID }),
  ).resolves.toEqual(HELD_BACK);
  signedOut({ ok: true, value: "reported" });
  await signingOut;

  h.confirmRemoval = () =>
    new Promise((resolve) => {
      confirm = resolve;
    });
  const removing = h.service.removeDevice();
  await tick();
  await expect(
    h.service.readWorkspaceData("listProjects", { workspaceId: WORKSPACE_ID }),
  ).resolves.toEqual(HELD_BACK);
  confirm(false);
  await removing;

  expect(h.requests).toEqual([]);
});

test("a read is unavailable during a sign-in, also with a pending key replacement, and the answer of a read that a sign-in overtook is dropped", async () => {
  const h = harness();
  h.keyStatus = {
    protection: "system",
    loaded: true,
    replacementPending: true,
    passphraseRequired: false,
  };
  await h.service.initialize();
  expect(h.service.status().replacementPending).toBe(true);

  // A read that is on its way when the sign-in starts.
  const finish = heldAnswer(h);
  const overtaken = h.service.readWorkspaceData("listWorkspaces", {});
  await tick();

  const signIn = startedSignIn();
  h.start = async () => signIn.start;
  await expect(h.service.startSignIn()).resolves.toMatchObject({
    outcome: "started",
  });
  await expect(
    h.service.readWorkspaceData("listAgents", { projectId: PROJECT_ID }),
  ).resolves.toEqual(HELD_BACK);
  expect(h.requests).toHaveLength(1);

  finish({ ok: true, value: WORKSPACE_LIST });
  await expect(overtaken).resolves.toEqual(OVERTAKEN);
  signIn.settle({ kind: "cancelled" });
});

test("a read during the startup waits for the startup refresh and is sent after it", async () => {
  const h = harness();
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const createSession = h.createSession;
  h.createSession = () => {
    const session = createSession();
    return {
      ...session,
      refresh: async () => {
        await gate;
        return session.refresh();
      },
    };
  };
  const initializing = h.service.initialize();
  // Before the key is loaded, and then while the refresh runs.
  const early = h.service.readWorkspaceData("listWorkspaces", {});
  await tick();
  const reading = h.service.readWorkspaceData("listProjects", {
    workspaceId: WORKSPACE_ID,
  });
  await tick();
  expect(h.log).not.toContain("session refresh");
  expect(h.requests).toEqual([]);

  release();
  await initializing;
  await expect(early).resolves.toEqual({ ok: true, value: WORKSPACE_LIST });
  await expect(reading).resolves.toEqual({ ok: true, value: WORKSPACE_LIST });
  expect(h.log.indexOf("session request /workspaces")).toBeGreaterThan(
    h.log.indexOf("session refresh"),
  );
});

test("an answer is dropped when the signed-in device changed while the read was on its way", async () => {
  const h = harness();
  await h.service.initialize();

  // The device is revoked meanwhile: no device is signed in.
  let finish = heldAnswer(h);
  let reading = h.service.readWorkspaceData("listRuns", {
    projectId: PROJECT_ID,
  });
  await tick();
  h.emit({ kind: "revoked" });
  finish({ ok: true, value: WORKSPACE_LIST });
  await expect(reading).resolves.toEqual({
    ok: false,
    reason: "not_signed_in",
  });

  // Another device signed in meanwhile: the caller reads again for it.
  const other = harness();
  await other.service.initialize();
  finish = heldAnswer(other);
  reading = other.service.readWorkspaceData("listRuns", {
    projectId: PROJECT_ID,
  });
  await tick();
  other.record = {
    kind: "record",
    record: { ...RECORD, deviceId: OTHER_DEVICE_ID },
  };
  // The session moves through another state, so that the service reads the
  // record again.
  other.emit({ kind: "no_device" });
  other.emit({
    kind: "signed_in",
    account: { ...SESSION_ACCOUNT, deviceId: OTHER_DEVICE_ID },
  });
  await tick();
  expect(other.service.status().account).toMatchObject({
    deviceId: OTHER_DEVICE_ID,
  });
  finish({ ok: true, value: WORKSPACE_LIST });
  await expect(reading).resolves.toEqual({ ok: false, reason: "unavailable" });
});

test("an answer is dropped when an action began and ended while the read was on its way", async () => {
  const h = harness();
  await h.service.initialize();

  // A sign-out that starts and ends: the record is kept, the same device
  // stays in the account, and no action runs when the answer arrives.
  let finish = heldAnswer(h);
  let reading: Promise<unknown> = h.service.readWorkspaceData("listMessages", {
    projectId: PROJECT_ID,
  });
  await tick();
  await expect(h.service.signOut()).resolves.toEqual({
    outcome: "signed_out",
  });
  expect(h.service.status().account).toMatchObject({
    kind: "signed_in",
    deviceId: DEVICE_ID,
  });
  finish({ ok: true, value: WORKSPACE_LIST });
  await expect(reading).resolves.toEqual(OVERTAKEN);

  // A removal that ends as pending.
  finish = heldAnswer(h);
  reading = h.service.readWorkspaceData("listAgents", {
    projectId: PROJECT_ID,
  });
  await tick();
  h.removeDevice = async () => ({ ok: true, value: "pending" });
  await expect(h.service.removeDevice()).resolves.toEqual({
    outcome: "pending",
  });
  finish({ ok: true, value: WORKSPACE_LIST });
  await expect(reading).resolves.toEqual(OVERTAKEN);

  // A sign-in attempt that starts and is cancelled.
  finish = heldAnswer(h);
  reading = h.service.readWorkspaceData("listRuns", { projectId: PROJECT_ID });
  await tick();
  const signIn = startedSignIn();
  h.start = async () => signIn.start;
  await expect(h.service.startSignIn()).resolves.toMatchObject({
    outcome: "started",
  });
  expect(h.service.cancelSignIn()).toBe(true);
  await tick();
  expect(h.service.status().signIn).toEqual({ kind: "idle" });
  finish({ ok: true, value: WORKSPACE_LIST });
  await expect(reading).resolves.toEqual(OVERTAKEN);

  // Without a change, the next answer comes back.
  h.request = async () => ({ ok: true, value: WORKSPACE_LIST });
  await expect(
    h.service.readWorkspaceData("listWorkspaces", {}),
  ).resolves.toEqual({ ok: true, value: WORKSPACE_LIST });
});

test("a read whose answer an account action overtook says so while the same device is signed in, and its caller is told once reads go on, also when the action has ended already", async () => {
  const h = harness();
  await h.service.initialize();
  let told = 0;
  h.service.onReadsResumed(() => {
    told += 1;
  });

  // The question of "Remove this device" is still open.
  let finish = heldAnswer(h);
  let reading = h.service.readWorkspaceData("listWorkspaces", {});
  await tick();
  let keep: () => void = () => undefined;
  h.confirmRemoval = () =>
    new Promise((resolve) => {
      keep = () => resolve(false);
    });
  const removing = h.service.removeDevice();
  await tick();
  finish({ ok: true, value: WORKSPACE_LIST });
  await expect(reading).resolves.toEqual(OVERTAKEN);
  await settle();
  expect(told).toBe(0);
  keep();
  await expect(removing).resolves.toEqual({ outcome: "cancelled" });
  await settle();
  expect(told).toBe(1);

  // "This is not me", kept before the answer arrives.
  finish = heldAnswer(h);
  reading = h.service.readWorkspaceData("listWorkspaces", {});
  await tick();
  h.confirm = async () => false;
  await expect(h.service.forgetAccount()).resolves.toEqual({
    outcome: "cancelled",
  });
  await settle();
  expect(told).toBe(1);
  finish({ ok: true, value: WORKSPACE_LIST });
  await expect(reading).resolves.toEqual(OVERTAKEN);
  await settle();
  expect(told).toBe(2);

  // The answer of a read that no action overtook tells nobody.
  answerAll(h);
  await expect(
    h.service.readWorkspaceData("listWorkspaces", {}),
  ).resolves.toEqual({ ok: true, value: WORKSPACE_LIST });
  await settle();
  expect(told).toBe(2);
});

test("a read on its way when the device record cannot be read any more goes again once the device is back", async () => {
  const h = harness();
  await h.service.initialize();
  let told = 0;
  h.service.onReadsResumed(() => {
    told += 1;
  });
  const finish = heldAnswer(h);
  const reading = h.service.readWorkspaceData("listWorkspaces", {});
  await tick();
  h.emit(UNREAD_RECORD);
  await settle();
  finish({ ok: true, value: WORKSPACE_LIST });
  await expect(reading).resolves.toEqual(OVERTAKEN);
  await settle();
  expect(told).toBe(0);
  h.emit(SESSION_SIGNED_IN);
  await settle();
  expect(told).toBe(1);
});

test("an answer is dropped when the device signed out without an action while the read was on its way, and kept when it only became signed in", async () => {
  const h = harness();
  await h.service.initialize();

  // For example a close reason of the connection.
  let finish = heldAnswer(h);
  let reading = h.service.readWorkspaceData("listWorkspaces", {});
  await tick();
  h.emit({
    kind: "signed_out",
    account: SESSION_ACCOUNT,
    reportPending: false,
  });
  finish({ ok: true, value: WORKSPACE_LIST });
  await expect(reading).resolves.toEqual({ ok: false, reason: "unavailable" });

  // Signed in again, for example after `refresh`: nothing ended.
  h.emit({ kind: "auth_failed", account: SESSION_ACCOUNT });
  finish = heldAnswer(h);
  reading = h.service.readWorkspaceData("listWorkspaces", {});
  await tick();
  h.emit(SESSION_SIGNED_IN);
  finish({ ok: true, value: WORKSPACE_LIST });
  await expect(reading).resolves.toEqual({ ok: true, value: WORKSPACE_LIST });

  // Also from a sign-out: the status names the account again (#195), but
  // the account itself did not change.
  h.emit({
    kind: "signed_out",
    account: SESSION_ACCOUNT,
    reportPending: false,
  });
  finish = heldAnswer(h);
  reading = h.service.readWorkspaceData("listWorkspaces", {});
  await tick();
  h.emit(SESSION_SIGNED_IN);
  expect(h.service.status().account).toMatchObject({ kind: "signed_in" });
  finish({ ok: true, value: WORKSPACE_LIST });
  await expect(reading).resolves.toEqual({ ok: true, value: WORKSPACE_LIST });
});

test("a read refused by its own token request answers the refusal, also when the session published the refused state meanwhile", async () => {
  const cases: [DeviceSessionState, SessionResult<unknown>][] = [
    [
      { kind: "sign_in_required", account: SESSION_ACCOUNT },
      { ok: false, reason: "refused", code: "sign_in_required" },
    ],
    [
      { kind: "auth_failed", account: SESSION_ACCOUNT },
      { ok: false, reason: "refused", code: "auth_failed" },
    ],
    [
      { kind: "account_mismatch", account: SESSION_ACCOUNT },
      { ok: false, reason: "refused", code: "device_account_mismatch" },
    ],
    [
      { kind: "key_lost", account: SESSION_ACCOUNT },
      { ok: false, reason: "key_lost" },
    ],
  ];
  for (const [state, failure] of cases) {
    const h = harness();
    await h.service.initialize();
    // As the session does: the state is published before the request's
    // failure resolves.
    h.request = async () => {
      h.emit(state);
      return failure;
    };
    await expect(
      h.service.readWorkspaceData("listWorkspaces", {}),
      state.kind,
    ).resolves.toEqual({ ok: false, reason: "not_signed_in" });
    expect(h.service.status().device, state.kind).toBe(state.kind);
  }
});

test("a successful answer without a value fails", async () => {
  const h = harness();
  await h.service.initialize();
  h.request = async () => ({ ok: true, value: null });
  await expect(
    h.service.readWorkspaceData("listWorkspaces", {}),
  ).resolves.toEqual({ ok: false, reason: "failed" });
});

/** A harness whose session refresh waits for `gate` while one is set. */
function gatedRefresh(h: Harness) {
  let gate: Promise<void> | null = null;
  let release: () => void = () => undefined;
  const createSession = h.createSession;
  h.createSession = () => {
    const session = createSession();
    return {
      ...session,
      refresh: async () => {
        await gate;
        return session.refresh();
      },
    };
  };
  return {
    hold: () => {
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    release: () => release(),
  };
}

test("an action that starts while a read waits for the startup refresh makes the read unavailable without a request", async () => {
  // A sign-out.
  const h = harness();
  const refresh = gatedRefresh(h);
  refresh.hold();
  const initializing = h.service.initialize();
  await tick();
  const reading = h.service.readWorkspaceData("listWorkspaces", {});
  await tick();
  const signingOut = h.service.signOut();
  await tick();
  refresh.release();
  await initializing;
  await expect(reading).resolves.toEqual({
    ok: false,
    reason: "unavailable",
    heldBack: true,
  });
  await expect(signingOut).resolves.toEqual({ outcome: "signed_out" });
  expect(h.requests).toEqual([]);

  // The start of a sign-in.
  const s = harness();
  const startRefresh = gatedRefresh(s);
  startRefresh.hold();
  const starting = s.service.initialize();
  await tick();
  const read = s.service.readWorkspaceData("listWorkspaces", {});
  await tick();
  const signIn = startedSignIn();
  s.start = async () => signIn.start;
  const started = s.service.startSignIn();
  await tick();
  startRefresh.release();
  await starting;
  await expect(read).resolves.toEqual(HELD_BACK);
  await expect(started).resolves.toEqual({ outcome: "started" });
  expect(s.requests).toEqual([]);
  signIn.settle({ kind: "cancelled" });
});

test("a read during the refresh after an unlock waits for it and is sent after it", async () => {
  const h = harness();
  h.load = async (passphrase) => {
    if (passphrase === undefined) {
      throw new DeviceKeyError("passphrase_required");
    }
  };
  const refresh = gatedRefresh(h);
  await h.service.initialize();
  refresh.hold();
  h.log.length = 0;

  await expect(h.service.unlockDeviceKey(PASSPHRASE)).resolves.toEqual({
    outcome: "unlocked",
  });
  const reading = h.service.readWorkspaceData("listWorkspaces", {});
  await tick();
  expect(h.requests).toEqual([]);

  refresh.release();
  await expect(reading).resolves.toEqual({ ok: true, value: WORKSPACE_LIST });
  expect(h.log.indexOf("session request /workspaces")).toBeGreaterThan(
    h.log.indexOf("session refresh"),
  );
  expect(h.log).toContain("session refresh");
});

test("a read is unavailable during an unlock, an unlock or This is not me that began meanwhile drops its answer, and a device list does not stop it", async () => {
  const h = harness();
  let release: () => void = () => undefined;
  h.load = (passphrase) => {
    if (passphrase === undefined) {
      return Promise.reject(new DeviceKeyError("passphrase_required"));
    }
    return new Promise((_resolve, reject) => {
      release = () => reject(new DeviceKeyError("wrong_passphrase"));
    });
  };
  await h.service.initialize();

  // During an unlock.
  const unlocking = h.service.unlockDeviceKey("not the passphrase");
  await tick();
  await expect(
    h.service.readWorkspaceData("listWorkspaces", {}),
  ).resolves.toEqual(HELD_BACK);
  expect(h.requests).toEqual([]);
  release();
  await expect(unlocking).resolves.toEqual({
    outcome: "refused",
    reason: "wrong_passphrase",
  });

  // An unlock that began and ended, refused, while the read was on its way.
  h.clock += unlockDelayMs(1);
  let finish = heldAnswer(h);
  let reading: Promise<unknown> = h.service.readWorkspaceData(
    "listWorkspaces",
    {},
  );
  await tick();
  const revision = h.service.status().revision;
  const unlock = h.service.unlockDeviceKey("not the passphrase");
  await tick();
  release();
  await expect(unlock).resolves.toMatchObject({ reason: "wrong_passphrase" });
  expect(h.service.status().revision).toBe(revision);
  finish({ ok: true, value: WORKSPACE_LIST });
  await expect(reading).resolves.toEqual({ ok: false, reason: "unavailable" });

  // This is not me, cancelled, while the read was on its way.
  h.confirm = async () => false;
  finish = heldAnswer(h);
  reading = h.service.readWorkspaceData("listProjects", {
    workspaceId: WORKSPACE_ID,
  });
  await tick();
  await expect(h.service.forgetAccount()).resolves.toEqual({
    outcome: "cancelled",
  });
  finish({ ok: true, value: WORKSPACE_LIST });
  await expect(reading).resolves.toEqual({ ok: false, reason: "unavailable" });

  // A device list read that runs does not stop a read.
  let listed: (value: SessionResult<DeviceList>) => void = () => undefined;
  h.listDevices = () =>
    new Promise((resolve) => {
      listed = resolve;
    });
  const listing = h.service.readDeviceList();
  await tick();
  h.request = async () => ({ ok: true, value: WORKSPACE_LIST });
  await expect(
    h.service.readWorkspaceData("listWorkspaces", {}),
  ).resolves.toEqual({ ok: true, value: WORKSPACE_LIST });
  listed({ ok: true, value: DEVICE_LIST });
  await expect(listing).resolves.toEqual({ ok: true, value: DEVICE_LIST });
});

test("after a read made while a key replacement was pending, the account and the key are read again", async () => {
  const h = harness();
  h.keyStatus = {
    protection: "system",
    loaded: true,
    replacementPending: true,
    passphraseRequired: false,
  };
  await h.service.initialize();
  expect(h.service.status().replacementPending).toBe(true);

  // The read's token confirmed the replacement.
  h.request = async () => {
    h.keyStatus = {
      protection: "system",
      loaded: true,
      replacementPending: false,
      passphraseRequired: false,
    };
    return { ok: true, value: WORKSPACE_LIST };
  };
  await expect(
    h.service.readWorkspaceData("listWorkspaces", {}),
  ).resolves.toEqual({ ok: true, value: WORKSPACE_LIST });
  await tick();
  expect(h.service.status().replacementPending).toBe(false);
});

// ---- Workspace actions (#95, D1 and D2) --------------------------------

const MEMBER_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192f1" as MemberId;
const IN_WORKSPACE = Object.freeze({ workspaceId: WORKSPACE_ID });
/** An invitation code of the protocol's format, as a person pastes it. */
const INVITATION_CODE = `mmdi_${"Q7x-_9kPz2".repeat(4)}Lmw`;
const CREATED = Object.freeze({ created: true });
const JOIN_REQUEST_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192f2" as JoinRequestId;
/**
 * A write whose effect is not known. Every failure after the write was
 * handed to the session carries `sent: true`: it may have reached the API
 * (#342). A refusal of the service itself does not.
 */
const SENT_UNKNOWN = Object.freeze({
  ok: false,
  reason: "unknown",
  sent: true,
});

test("a workspace action goes to the session once with the allowlist's route, its IDs, and the parsed body, and only the answer comes back", async () => {
  const h = harness();
  await h.service.initialize();
  h.log.length = 0;

  h.request = async () => ({ ok: true, value: CREATED });
  await expect(
    h.service.sendWorkspaceAction("createProject", IN_WORKSPACE, {
      name: " Docs ",
    }),
  ).resolves.toEqual({ ok: true, value: CREATED });
  h.request = async () => ({ ok: true, value: null });
  await expect(
    h.service.sendWorkspaceAction("removeMember", {
      workspaceId: WORKSPACE_ID,
      memberId: MEMBER_ID,
    }),
  ).resolves.toEqual({ ok: true, value: null });
  expect(h.log).toEqual([
    "session request /workspaces/:workspaceId/projects",
    "session request /workspaces/:workspaceId/members/:memberId/remove",
  ]);
  expect(h.requests).toEqual([
    {
      route: WORKSPACE_ACTIONS.createProject.route,
      params: { workspaceId: WORKSPACE_ID },
      body: { name: "Docs" },
      answer: WORKSPACE_ACTIONS.createProject.answer,
    },
    {
      route: WORKSPACE_ACTIONS.removeMember.route,
      params: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID },
      answer: "empty",
    },
  ]);
});

test("only the allowlist's writes are sent, checked by type and at runtime", async () => {
  const h = harness();
  await h.service.initialize();
  const send = h.service.sendWorkspaceAction;
  const ws = IN_WORKSPACE;
  const upper = WORKSPACE_ID.toUpperCase() as WorkspaceId;
  const refused: (() => Promise<unknown>)[] = [
    // @ts-expect-error A read is not a write.
    () => send("listWorkspaces", {}),
    // @ts-expect-error A route that no screen of #95 sends.
    () => send("setUnclaimedMemberLimit", ws, { maxUnclaimedMembers: 5 }),
    () => send("toString" as "leaveWorkspace", ws),
    // @ts-expect-error A missing path parameter.
    () => send("removeMember", ws),
    () => send("leaveWorkspace", { ...ws, extra: WORKSPACE_ID } as never),
    () => send("leaveWorkspace", { workspaceId: upper }),
    () => send("leaveWorkspace", { workspaceId: "../x" as WorkspaceId }),
    // @ts-expect-error A body for a route without one.
    () => send("leaveWorkspace", ws, {}),
    // @ts-expect-error A route with a body needs it.
    () => send("defineMember", ws),
    // @ts-expect-error Also when every key of it is optional.
    () => send("approveJoinRequest", { ...ws, joinRequestId: JOIN_REQUEST_ID }),
    () => send("defineMember", ws, { displayName: "a".repeat(65) }),
    () => send("defineMember", ws, { displayName: "G", role: "x" } as never),
    () => send("previewInvitation", {}, { code: "not a code" }),
  ];
  for (const call of refused) {
    await expect(call()).resolves.toEqual({ ok: false, reason: "invalid" });
  }
  expect(h.requests).toEqual([]);
});

test("a write is not signed in without an account, and maps the session's failures to a closed set, with the wait after rate_limited", async () => {
  const none = harness();
  none.record = { kind: "none" };
  await none.service.initialize();
  await expect(
    none.service.sendWorkspaceAction("leaveWorkspace", IN_WORKSPACE),
  ).resolves.toEqual({ ok: false, reason: "not_signed_in" });
  expect(none.requests).toEqual([]);

  const h = harness();
  await h.service.initialize();
  const cases: [SessionResult<unknown>, unknown][] = [
    [
      { ok: false, reason: "refused", code: "conflict" },
      { ok: false, reason: "conflict" },
    ],
    [
      { ok: false, reason: "refused", code: "forbidden" },
      { ok: false, reason: "forbidden" },
    ],
    [
      { ok: false, reason: "refused", code: "device_too_new" },
      { ok: false, reason: "device_too_new" },
    ],
    [
      {
        ok: false,
        reason: "refused",
        code: "rate_limited",
        retryAfterSeconds: 30,
      },
      { ok: false, reason: "rate_limited", retryAfterMs: 30_000 },
    ],
    [
      { ok: false, reason: "refused", code: "rate_limited" },
      { ok: false, reason: "rate_limited", retryAfterMs: 60_000 },
    ],
    [
      { ok: false, reason: "refused", code: "unauthorized" },
      { ok: false, reason: "not_signed_in" },
    ],
    [
      { ok: false, reason: "refused", code: "bad_request" },
      { ok: false, reason: "failed" },
    ],
    [
      { ok: false, reason: "signed_out" },
      { ok: false, reason: "not_signed_in" },
    ],
    [
      { ok: false, reason: "sign_in_running" },
      { ok: false, reason: "unavailable" },
    ],
    [
      { ok: false, reason: "no_answer" },
      { ok: false, reason: "unknown" },
    ],
    [
      { ok: false, reason: "server_error" },
      { ok: false, reason: "unknown" },
    ],
    // An answer too large or outside the answer schema.
    [
      { ok: false, reason: "unexpected_response" },
      { ok: false, reason: "unknown" },
    ],
  ];
  for (const [result, failure] of cases) {
    h.request = async () => result;
    // Each one came after the request, also an `unavailable` or a
    // `not_signed_in` of the session: it may have reached the API.
    await expect(
      h.service.sendWorkspaceAction("promoteMember", {
        workspaceId: WORKSPACE_ID,
        memberId: MEMBER_ID,
      }),
      JSON.stringify(result),
    ).resolves.toEqual({ ...(failure as object), sent: true });
  }

  // A session that throws once the write was handed to it.
  h.request = () => Promise.reject(new Error("broken"));
  await expect(
    h.service.sendWorkspaceAction("leaveWorkspace", IN_WORKSPACE),
  ).resolves.toEqual(SENT_UNKNOWN);
  expect(h.errors).toEqual(["A workspace action could not be sent."]);
  // A successful answer without the body that its schema needs.
  h.request = async () => ({ ok: true, value: null });
  await expect(
    h.service.sendWorkspaceAction("defineMember", IN_WORKSPACE, {
      displayName: "Grace",
    }),
  ).resolves.toEqual(SENT_UNKNOWN);
});

test("a run creation answered run_limit or run_daily_limit gets its own failure, run_daily_limit with its Retry-After, and every other write answers both as failed (#35)", async () => {
  const h = harness();
  await h.service.initialize();
  const createRun = () =>
    h.service.sendWorkspaceAction(
      "createRun",
      { projectId: PROJECT_ID },
      {
        agentId: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192f3" as AgentId,
        providerConnectionId:
          "0192f2a0-7c3e-7a1b-8c4d-5e6f708192f4" as ProviderConnectionId,
        inputMessageId: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192f5" as MessageId,
      },
    );
  const promote = () =>
    h.service.sendWorkspaceAction("promoteMember", {
      workspaceId: WORKSPACE_ID,
      memberId: MEMBER_ID,
    });
  const cases: [SessionResult<unknown>, unknown, unknown][] = [
    // 409 run_limit: no wait, because only a finished run frees a place.
    [
      { ok: false, reason: "refused", code: "run_limit" },
      { ok: false, reason: "run_limit", sent: true },
      { ok: false, reason: "failed", sent: true },
    ],
    // 429 run_daily_limit with Retry-After: the answer's wait.
    [
      {
        ok: false,
        reason: "refused",
        code: "run_daily_limit",
        retryAfterSeconds: 3_600,
      },
      {
        ok: false,
        reason: "run_daily_limit",
        retryAfterMs: 3_600_000,
        sent: true,
      },
      { ok: false, reason: "failed", sent: true },
    ],
    // Without Retry-After: the whole 24 hours.
    [
      { ok: false, reason: "refused", code: "run_daily_limit" },
      {
        ok: false,
        reason: "run_daily_limit",
        retryAfterMs: RUN_DAILY_LIMIT_WAIT_MS,
        sent: true,
      },
      { ok: false, reason: "failed", sent: true },
    ],
    // The account's limit is the same for both.
    [
      {
        ok: false,
        reason: "refused",
        code: "rate_limited",
        retryAfterSeconds: 30,
      },
      { ok: false, reason: "rate_limited", retryAfterMs: 30_000, sent: true },
      { ok: false, reason: "rate_limited", retryAfterMs: 30_000, sent: true },
    ],
    [
      { ok: false, reason: "refused", code: "rate_limited" },
      {
        ok: false,
        reason: "rate_limited",
        retryAfterMs: ACTION_RATE_LIMITED_WAIT_MS,
        sent: true,
      },
      {
        ok: false,
        reason: "rate_limited",
        retryAfterMs: ACTION_RATE_LIMITED_WAIT_MS,
        sent: true,
      },
    ],
  ];
  for (const [result, ofRun, ofOther] of cases) {
    h.request = async () => result;
    await expect(createRun(), JSON.stringify(result)).resolves.toEqual(ofRun);
    await expect(promote(), JSON.stringify(result)).resolves.toEqual(ofOther);
  }
  expect(h.requests.map((request) => request.route)).toEqual(
    cases.flatMap(() => [
      WORKSPACE_ACTIONS.createRun.route,
      WORKSPACE_ACTIONS.promoteMember.route,
    ]),
  );
});

test("a write whose answer is uncertain is sent once and never again on its own", async () => {
  for (const reason of [
    "no_answer",
    "server_error",
    "unexpected_response",
  ] as const) {
    const h = harness();
    await h.service.initialize();
    h.log.length = 0;
    h.request = async () => ({ ok: false, reason });
    await expect(
      h.service.sendWorkspaceAction("createInvitation", IN_WORKSPACE, {
        memberId: MEMBER_ID,
      }),
    ).resolves.toEqual(SENT_UNKNOWN);
    await tick();
    await tick();
    expect(h.log, reason).toEqual([
      "session request /workspaces/:workspaceId/invitations",
    ]);
    expect(h.requests, reason).toHaveLength(1);
  }
});

test("a write is unavailable during This is not me, a sign-out, a device removal, and a sign-in, and sends nothing", async () => {
  const h = harness();
  await h.service.initialize();
  const leave = () =>
    h.service.sendWorkspaceAction("leaveWorkspace", IN_WORKSPACE);

  let confirm: (value: boolean) => void = () => undefined;
  h.confirm = () =>
    new Promise((resolve) => {
      confirm = resolve;
    });
  const forgetting = h.service.forgetAccount();
  await tick();
  await expect(leave()).resolves.toEqual(HELD_BACK);
  confirm(false);
  await forgetting;

  let signedOut: (value: SessionResult<"reported" | "pending">) => void = () =>
    undefined;
  h.signOut = () =>
    new Promise((resolve) => {
      signedOut = resolve;
    });
  const signingOut = h.service.signOut();
  await tick();
  await expect(leave()).resolves.toEqual(HELD_BACK);
  signedOut({ ok: true, value: "reported" });
  await signingOut;

  h.confirmRemoval = () =>
    new Promise((resolve) => {
      confirm = resolve;
    });
  const removing = h.service.removeDevice();
  await tick();
  await expect(leave()).resolves.toEqual(HELD_BACK);
  confirm(false);
  await removing;

  const signIn = startedSignIn();
  h.start = async () => signIn.start;
  await expect(h.service.startSignIn()).resolves.toMatchObject({
    outcome: "started",
  });
  // A renewal pauses the writes from its code on (#233).
  h.callback?.();
  await expect(leave()).resolves.toEqual(HELD_BACK);
  signIn.settle({ kind: "cancelled" });

  expect(h.requests).toEqual([]);
});

test("a write is unavailable during an unlock, and sends nothing", async () => {
  const h = harness();
  let release: () => void = () => undefined;
  h.load = (passphrase) => {
    if (passphrase === undefined) {
      return Promise.reject(new DeviceKeyError("passphrase_required"));
    }
    return new Promise((_resolve, reject) => {
      release = () => reject(new DeviceKeyError("wrong_passphrase"));
    });
  };
  await h.service.initialize();
  const unlocking = h.service.unlockDeviceKey("not the passphrase");
  await tick();
  await expect(
    h.service.sendWorkspaceAction("leaveWorkspace", IN_WORKSPACE),
  ).resolves.toEqual(HELD_BACK);
  release();
  await unlocking;
  expect(h.requests).toEqual([]);
});

/** A run's answer, as the executors post it, and the chat message of it. */
const RUN_ANSWER = Object.freeze({
  projectId: PROJECT_ID,
  runId: "0192f2a0-7c3e-7a1b-8c4d-5e6f70819311" as RunId,
  agentId: "0192f2a0-7c3e-7a1b-8c4d-5e6f70819312" as AgentId,
  body: "The answer.",
});
const STORED_ANSWER = Object.freeze({
  message: {
    id: "0192f2a0-7c3e-7a1b-8c4d-5e6f70819313",
    projectId: PROJECT_ID,
    seq: 4,
    author: { kind: "agent", agentId: RUN_ANSWER.agentId },
    body: RUN_ANSWER.body,
    createdAt: "2026-11-27T09:00:00.000Z",
  },
});

test("the answer of a run that finishes while a confirmation is open is posted once after the person keeps the device", async () => {
  const h = harness();
  await h.service.initialize();
  h.request = async () => ({ ok: true, value: STORED_ANSWER });
  let answer: (confirmed: boolean) => void = () => undefined;
  h.confirmRevoke = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  const revoking = h.service.revokeOtherDevice(OTHER_DEVICE, "lost");
  await settle();

  const posted = createRunAnswerPoster(h.service)({
    ...RUN_ANSWER,
    signal: new AbortController().signal,
  });
  await settle();
  expect(h.requests).toEqual([]);

  answer(false);
  await expect(revoking).resolves.toEqual({ outcome: "cancelled" });
  await expect(posted).resolves.toEqual({ ok: true });
  expect(h.requests).toHaveLength(1);
});

test("the answer of a run that finishes after the code of a renewal arrived is posted once after the sign-in", async () => {
  const h = harness();
  const attempt = await openRenewal(h);
  h.request = async () => ({ ok: true, value: STORED_ANSWER });
  h.callback?.();
  const posted = createRunAnswerPoster(h.service)({
    ...RUN_ANSWER,
    signal: new AbortController().signal,
  });
  await settle();
  expect(h.requests).toEqual([]);
  attempt.settle(RENEWED_OUTCOME);
  await expect(posted).resolves.toEqual({ ok: true });
  expect(h.requests).toHaveLength(1);
});

test("the answer of a run that waits for the startup refresh when a device action starts is posted once after the action", async () => {
  const h = harness();
  const refresh = gatedRefresh(h);
  refresh.hold();
  h.request = async () => ({ ok: true, value: STORED_ANSWER });
  const initializing = h.service.initialize();
  await tick();
  const posted = createRunAnswerPoster(h.service)({
    ...RUN_ANSWER,
    signal: new AbortController().signal,
  });
  await tick();
  let answer: (confirmed: boolean) => void = () => undefined;
  h.confirmRevoke = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  const revoking = h.service.revokeOtherDevice(OTHER_DEVICE, "lost");
  await tick();

  refresh.release();
  await initializing;
  await tick();
  expect(h.requests).toEqual([]);

  answer(false);
  await expect(revoking).resolves.toEqual({ outcome: "cancelled" });
  await expect(posted).resolves.toEqual({ ok: true });
  expect(h.requests).toHaveLength(1);
});

test("the answer of a run that finishes while the person removes this device is never sent", async () => {
  const h = harness();
  await h.service.initialize();
  h.request = async () => ({ ok: true, value: STORED_ANSWER });
  let answer: (confirmed: boolean) => void = () => undefined;
  h.confirmRemoval = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  h.removeDevice = async () => {
    h.record = { kind: "none" };
    h.emit({ kind: "removed" });
    return { ok: true, value: "removed" };
  };
  const removing = h.service.removeDevice();
  await settle();
  const posted = createRunAnswerPoster(h.service)({
    ...RUN_ANSWER,
    signal: new AbortController().signal,
  });
  await settle();

  answer(true);
  await expect(removing).resolves.toEqual({ outcome: "removed" });
  await expect(posted).resolves.toEqual({
    ok: false,
    reason: "answer_unavailable",
  });
  expect(h.requests).toEqual([]);
});

test("a write during the startup waits for the startup refresh, and one that a sign-out overtakes there is unavailable", async () => {
  const h = harness();
  const refresh = gatedRefresh(h);
  refresh.hold();
  h.request = async () => ({ ok: true, value: null });
  const initializing = h.service.initialize();
  await tick();
  const sending = h.service.sendWorkspaceAction("leaveWorkspace", IN_WORKSPACE);
  await tick();
  expect(h.requests).toEqual([]);
  refresh.release();
  await initializing;
  await expect(sending).resolves.toEqual({ ok: true, value: null });
  expect(h.requests).toHaveLength(1);

  const s = harness();
  const startRefresh = gatedRefresh(s);
  startRefresh.hold();
  const starting = s.service.initialize();
  await tick();
  const overtaken = s.service.sendWorkspaceAction(
    "leaveWorkspace",
    IN_WORKSPACE,
  );
  await tick();
  const signingOut = s.service.signOut();
  await tick();
  startRefresh.release();
  await starting;
  await expect(overtaken).resolves.toEqual(HELD_BACK);
  await expect(signingOut).resolves.toEqual({ outcome: "signed_out" });
  expect(s.requests).toEqual([]);
});

test("the answer of a write is never dropped silently: after a change of the account or the device meanwhile a success answers unknown, and a failure is answered as it is", async () => {
  const h = harness();
  await h.service.initialize();
  const leave = () =>
    h.service.sendWorkspaceAction("leaveWorkspace", IN_WORKSPACE);

  // A sign-out that starts and ends while the write is on its way.
  let finish = heldAnswer(h);
  let sending = leave();
  await tick();
  await expect(h.service.signOut()).resolves.toEqual({
    outcome: "signed_out",
  });
  finish({ ok: true, value: null });
  await expect(sending).resolves.toEqual(SENT_UNKNOWN);

  // A failure carries no data.
  finish = heldAnswer(h);
  sending = leave();
  await tick();
  await expect(h.service.signOut()).resolves.toEqual({
    outcome: "signed_out",
  });
  finish({ ok: false, reason: "refused", code: "conflict" });
  await expect(sending).resolves.toEqual({
    ok: false,
    reason: "conflict",
    sent: true,
  });

  // The device is revoked meanwhile: no device is signed in.
  const revoked = harness();
  await revoked.service.initialize();
  finish = heldAnswer(revoked);
  sending = revoked.service.sendWorkspaceAction("leaveWorkspace", IN_WORKSPACE);
  await tick();
  revoked.emit({ kind: "revoked" });
  finish({ ok: true, value: null });
  await expect(sending).resolves.toEqual(SENT_UNKNOWN);

  // Without a change, the answer comes back.
  const other = harness();
  await other.service.initialize();
  other.request = async () => ({ ok: true, value: null });
  await expect(
    other.service.sendWorkspaceAction("leaveWorkspace", IN_WORKSPACE),
  ).resolves.toEqual({ ok: true, value: null });
});

test("the write budget sends 30 writes within a minute and refuses more as too_soon without a request, until the oldest leaves the window", async () => {
  const h = harness();
  await h.service.initialize();
  h.request = async () => ({ ok: true, value: null });
  const { writes, windowMs } = WORKSPACE_ACTION_BUDGET;
  for (let index = 0; index < writes; index += 1) {
    h.clock = index * 100;
    await expect(
      h.service.sendWorkspaceAction(
        index % 2 === 0 ? "pauseJoinRequests" : "resumeJoinRequests",
        IN_WORKSPACE,
      ),
    ).resolves.toEqual({ ok: true, value: null });
  }
  h.clock = 3_000;
  await expect(
    h.service.sendWorkspaceAction("leaveWorkspace", IN_WORKSPACE),
  ).resolves.toEqual({ ok: false, reason: "too_soon", retryAfterMs: 57_000 });
  // A write that the service refuses itself, here one outside the format,
  // does not count.
  await expect(
    h.service.sendWorkspaceAction("defineMember", IN_WORKSPACE, {
      displayName: "",
    }),
  ).resolves.toEqual({ ok: false, reason: "invalid" });
  expect(h.requests).toHaveLength(writes);

  // The first write leaves the window; the second one is still in it.
  h.clock = windowMs;
  await expect(
    h.service.sendWorkspaceAction("leaveWorkspace", IN_WORKSPACE),
  ).resolves.toEqual({ ok: true, value: null });
  h.clock = windowMs + 50;
  await expect(
    h.service.sendWorkspaceAction("leaveWorkspace", IN_WORKSPACE),
  ).resolves.toEqual({ ok: false, reason: "too_soon", retryAfterMs: 50 });
  expect(h.requests).toHaveLength(writes + 1);
});

test("writes started together count at once: exactly 30 reach the session and the rest answer too_soon", async () => {
  const h = harness();
  await h.service.initialize();
  h.clock = 5_000;
  // The session holds every answer until the test settles them.
  const answers: ((result: SessionResult<unknown>) => void)[] = [];
  h.request = () =>
    new Promise((resolve) => {
      answers.push(resolve);
    });
  const { writes, windowMs } = WORKSPACE_ACTION_BUDGET;
  const over = 5;

  const sending = Array.from({ length: writes + over }, () =>
    h.service.sendWorkspaceAction("leaveWorkspace", IN_WORKSPACE),
  );
  await tick();
  await tick();
  expect(h.requests).toHaveLength(writes);
  for (const answer of answers) {
    answer({ ok: true, value: null });
  }

  expect(await Promise.all(sending)).toEqual([
    ...Array.from({ length: writes }, () => ({ ok: true, value: null })),
    ...Array.from({ length: over }, () => ({
      ok: false,
      reason: "too_soon",
      retryAfterMs: windowMs,
    })),
  ]);
  expect(h.requests).toHaveLength(writes);
});

test("the invitation code goes only in the body of a preview or an accept and comes back only in the answer of a create, never in a log, the status, an error, or a failure (D2)", async () => {
  const h = harness();
  await h.service.initialize();
  const created = Object.freeze({
    invitation: Object.freeze({ id: "i" }),
    code: INVITATION_CODE,
  });
  h.request = async (call) => ({
    ok: true,
    value:
      call.route === WORKSPACE_ACTIONS.createInvitation.route
        ? created
        : CREATED,
  });
  const results: unknown[] = [];

  // The create answers the code once, to the caller.
  await expect(
    h.service.sendWorkspaceAction("createInvitation", IN_WORKSPACE, {
      memberId: MEMBER_ID,
    }),
  ).resolves.toEqual({ ok: true, value: created });
  for (const name of ["previewInvitation", "acceptInvitation"] as const) {
    await expect(
      h.service.sendWorkspaceAction(name, {}, { code: INVITATION_CODE }),
    ).resolves.toEqual({ ok: true, value: CREATED });
    // A pasted text with a line break is not a code: nothing is sent.
    results.push(
      await h.service.sendWorkspaceAction(
        name,
        {},
        { code: `${INVITATION_CODE}\n` },
      ),
    );
  }
  expect(h.requests.map((call) => call.body)).toEqual([
    { memberId: MEMBER_ID },
    { code: INVITATION_CODE },
    { code: INVITATION_CODE },
  ]);
  for (const call of h.requests) {
    expect(JSON.stringify(call.params)).not.toContain(INVITATION_CODE);
  }

  // Refusals, and a session that fails with the code in its error.
  for (const failure of [
    { ok: false, reason: "refused", code: "invitation_invalid" },
    { ok: false, reason: "refused", code: "already_member" },
    { ok: false, reason: "no_answer" },
  ] as const) {
    h.request = async () => failure;
    results.push(
      await h.service.sendWorkspaceAction(
        "acceptInvitation",
        {},
        { code: INVITATION_CODE },
      ),
    );
  }
  h.request = () => Promise.reject(new Error(`refused ${INVITATION_CODE}`));
  results.push(
    await h.service.sendWorkspaceAction(
      "previewInvitation",
      {},
      { code: INVITATION_CODE },
    ),
  );
  // Parameters that throw with the code when they are read, before any
  // request.
  const requests = h.requests.length;
  const throwing = new Proxy(
    {},
    {
      ownKeys: () => {
        throw new Error(INVITATION_CODE);
      },
    },
  );
  results.push(
    await h.service.sendWorkspaceAction(
      "acceptInvitation",
      throwing as Record<string, never>,
      { code: INVITATION_CODE },
    ),
  );
  expect(h.requests).toHaveLength(requests);
  expect(results).toEqual([
    { ok: false, reason: "invalid" },
    { ok: false, reason: "invalid" },
    { ok: false, reason: "invitation_invalid", sent: true },
    { ok: false, reason: "already_member", sent: true },
    SENT_UNKNOWN,
    SENT_UNKNOWN,
    { ok: false, reason: "invalid" },
  ]);
  expect(h.errors).toEqual([
    "A workspace action could not be sent.",
    "A workspace action could not be sent.",
  ]);

  const seen = JSON.stringify([
    results,
    h.log,
    h.errors,
    h.statuses,
    h.service.status(),
  ]);
  expect(seen).not.toContain(INVITATION_CODE);
  expect(seen).not.toContain(INVITATION_CODE.slice("mmdi_".length));
});

test("after a write made while a key replacement was pending, the account and the key are read again", async () => {
  const h = harness();
  h.keyStatus = {
    protection: "system",
    loaded: true,
    replacementPending: true,
    passphraseRequired: false,
  };
  await h.service.initialize();
  expect(h.service.status().replacementPending).toBe(true);

  // The write's token confirmed the replacement.
  h.request = async () => {
    h.keyStatus = {
      protection: "system",
      loaded: true,
      replacementPending: false,
      passphraseRequired: false,
    };
    return { ok: true, value: null };
  };
  await expect(
    h.service.sendWorkspaceAction("leaveWorkspace", IN_WORKSPACE),
  ).resolves.toEqual({ ok: true, value: null });
  await tick();
  expect(h.service.status().replacementPending).toBe(false);
});

// ---- Reads and writes during a renewal (#233) ---------------------------

/** The outcome of a renewal of this installation's device (D4 on #95). */
const RENEWED_OUTCOME: SignInOutcome = Object.freeze({
  kind: "signed_in",
  account: Object.freeze({
    userId: USER_ID,
    login: "octocat",
    displayName: "The Octocat",
    deviceId: DEVICE_ID,
    signInExpiresAt: "2027-01-01T10:00:00.000Z",
  }),
  newDevice: false,
  login: "octocat",
});

const LISTED = Object.freeze({ ok: true, value: WORKSPACE_LIST });
const LEFT = Object.freeze({ ok: true, value: null });

/** The session's answers: the list for a read, nothing for a write. */
function answerAll(h: Harness): void {
  h.request = async (call) => ({
    ok: true,
    value: call.answer === "empty" ? null : WORKSPACE_LIST,
  });
}

/** Makes only the session's next answer wait; the result settles it. */
function holdOne(h: Harness) {
  let finish: (result: SessionResult<unknown>) => void = () => undefined;
  const after = h.request;
  h.request = () => {
    h.request = after;
    return new Promise((resolve) => {
      finish = resolve;
    });
  };
  return (result: SessionResult<unknown>) => finish(result);
}

const readList = (h: Harness) =>
  h.service.readWorkspaceData("listWorkspaces", {});
const leave = (h: Harness) =>
  h.service.sendWorkspaceAction("leaveWorkspace", IN_WORKSPACE);

/** A signed-in device whose renewal has opened the browser. */
async function openRenewal(h: Harness) {
  await h.service.initialize();
  answerAll(h);
  const attempt = startedSignIn();
  h.start = async () => attempt.start;
  await expect(h.service.startSignIn()).resolves.toEqual({
    outcome: "started",
  });
  expect(h.service.status().signIn).toMatchObject({ kind: "waiting" });
  return attempt;
}

test("during the browser part of a renewal reads and writes are answered, and during its start and from its code on they are unavailable", async () => {
  const h = harness();
  await h.service.initialize();
  answerAll(h);
  const attempt = startedSignIn();
  let open: () => void = () => undefined;
  h.start = () =>
    new Promise((resolve) => {
      open = () => resolve(attempt.start);
    });

  // The start may finish an earlier key replacement or write a record that
  // the flow kept.
  const starting = h.service.startSignIn();
  await settle();
  expect(h.service.status().signIn).toEqual({ kind: "starting" });
  await expect(readList(h)).resolves.toEqual(HELD_BACK);
  await expect(leave(h)).resolves.toEqual(HELD_BACK);
  expect(h.requests).toEqual([]);

  open();
  await expect(starting).resolves.toEqual({ outcome: "started" });
  expect(h.service.status().signIn).toMatchObject({ kind: "waiting" });
  await expect(readList(h)).resolves.toEqual(LISTED);
  await expect(h.service.readDeviceList()).resolves.toEqual({
    ok: true,
    value: DEVICE_LIST,
  });
  await expect(leave(h)).resolves.toEqual(LEFT);
  expect(h.requests).toHaveLength(2);
  // The person's actions still wait for the sign-in.
  await expect(h.service.signOut()).resolves.toEqual({
    outcome: "refused",
    reason: "busy",
  });

  // The code arrived, and the flow replaces the key next.
  h.callback?.();
  expect(h.service.status().signIn).toEqual({ kind: "completing" });
  await expect(readList(h)).resolves.toEqual(HELD_BACK);
  await expect(h.service.readDeviceList()).resolves.toEqual(HELD_BACK);
  await expect(leave(h)).resolves.toEqual(HELD_BACK);
  expect(h.requests).toHaveLength(2);

  const done = nextStatus(h, (status) => status.signIn.kind === "idle");
  attempt.settle(RENEWED_OUTCOME);
  await done;
  expect(h.service.status().account).toMatchObject({
    deviceId: DEVICE_ID,
    signInExpiresAt: RENEWED_OUTCOME.account.signInExpiresAt,
  });
  await expect(readList(h)).resolves.toEqual(LISTED);
  await expect(leave(h)).resolves.toEqual(LEFT);
});

test("a renewal that the person cancels or that times out in the browser keeps reads and writes going, also their answers on the way", async () => {
  for (const ending of ["cancelled", "timed_out"] as const) {
    const h = harness();
    const attempt = await openRenewal(h);
    const finishRead = holdOne(h);
    const reading = readList(h);
    await tick();
    const finishWrite = holdOne(h);
    const writing = leave(h);
    await tick();
    expect(h.requests, ending).toHaveLength(2);

    const done = nextStatus(h, (status) => status.signIn.kind === "idle");
    if (ending === "cancelled") {
      expect(h.service.cancelSignIn()).toBe(true);
    } else {
      attempt.settle({ kind: "timed_out" });
    }
    // Also while the service records the outcome.
    await expect(readList(h), ending).resolves.toEqual(LISTED);
    await done;
    expect(h.service.status().lastOutcome, ending).toEqual({ code: ending });

    finishRead({ ok: true, value: WORKSPACE_LIST });
    finishWrite({ ok: true, value: null });
    await expect(reading, ending).resolves.toEqual(LISTED);
    await expect(writing, ending).resolves.toEqual(LEFT);
    await expect(readList(h), ending).resolves.toEqual(LISTED);
    await expect(leave(h), ending).resolves.toEqual(LEFT);
  }
});

test("a first sign-in, and any sign-in of a device that is not signed in, still pauses reads and writes for its whole length", async () => {
  const cases: [string, (h: Harness) => void][] = [
    [
      "a new device",
      (h) => {
        h.record = { kind: "none" };
      },
    ],
    [
      "a signed-out device",
      (h) => {
        h.sessionState = {
          kind: "signed_out",
          account: SESSION_ACCOUNT,
          reportPending: false,
        };
      },
    ],
    [
      "a device whose key is lost",
      (h) => {
        h.sessionState = { kind: "key_lost", account: SESSION_ACCOUNT };
      },
    ],
    [
      "a device with a pending key replacement",
      (h) => {
        h.keyStatus = {
          protection: "system",
          loaded: true,
          replacementPending: true,
          passphraseRequired: false,
        };
      },
    ],
  ];
  for (const [name, setUp] of cases) {
    const h = harness();
    setUp(h);
    await h.service.initialize();
    answerAll(h);
    const attempt = startedSignIn();
    h.start = async () => attempt.start;
    await expect(h.service.startSignIn(), name).resolves.toEqual({
      outcome: "started",
    });

    expect(h.service.status().signIn, name).toMatchObject({
      kind: "waiting",
    });
    await expect(readList(h), name).resolves.toEqual(HELD_BACK);
    await expect(h.service.readDeviceList(), name).resolves.toEqual(HELD_BACK);
    await expect(leave(h), name).resolves.toEqual(HELD_BACK);
    h.callback?.();
    await expect(readList(h), name).resolves.toEqual(HELD_BACK);
    await expect(leave(h), name).resolves.toEqual(HELD_BACK);
    expect(h.requests, name).toEqual([]);

    const done = nextStatus(h, (status) => status.signIn.kind === "idle");
    attempt.settle(SIGNED_IN_OUTCOME);
    await done;
    await expect(readList(h), name).resolves.toEqual(LISTED);
  }
});

test("a read or a write on its way when the code of a renewal arrives has its answer dropped", async () => {
  const h = harness();
  const attempt = await openRenewal(h);
  // A read answered before the code keeps its answer.
  await expect(readList(h)).resolves.toEqual(LISTED);
  const finishRead = holdOne(h);
  const reading = readList(h);
  await tick();
  const finishWrite = holdOne(h);
  const writing = leave(h);
  await tick();
  expect(h.requests).toHaveLength(3);

  // The code arrives while both are on their way, and their answers come
  // before the flow has replaced the key or the sign-in has ended.
  h.callback?.();
  finishRead({ ok: true, value: WORKSPACE_LIST });
  finishWrite({ ok: true, value: null });
  await expect(reading).resolves.toEqual(OVERTAKEN);
  await expect(writing).resolves.toEqual(SENT_UNKNOWN);
  expect(h.service.status().account).toMatchObject({ deviceId: DEVICE_ID });

  const done = nextStatus(h, (status) => status.signIn.kind === "idle");
  attempt.settle({ kind: "cancelled" });
  await done;
});

test("the answer of a read or a write on its way across the key replacement of a renewal is dropped, also when the same device is signed in after it", async () => {
  for (const [name, outcome] of [
    ["signed in", RENEWED_OUTCOME],
    ["no answer", { kind: "failed", reason: "no_answer" }],
    ["refused", { kind: "refused", code: "device_account_mismatch" }],
  ] as const) {
    const h = harness();
    const attempt = await openRenewal(h);
    const finishRead = holdOne(h);
    const reading = readList(h);
    await tick();
    const finishWrite = holdOne(h);
    const writing = leave(h);
    await tick();

    h.callback?.();
    const done = nextStatus(h, (status) => status.signIn.kind === "idle");
    attempt.settle(outcome);
    await done;
    expect(h.service.status().account, name).toMatchObject({
      kind: "signed_in",
      deviceId: DEVICE_ID,
    });

    finishRead({ ok: true, value: WORKSPACE_LIST });
    finishWrite({ ok: true, value: null });
    await expect(reading, name).resolves.toEqual(OVERTAKEN);
    await expect(writing, name).resolves.toEqual(SENT_UNKNOWN);
    await expect(readList(h), name).resolves.toEqual(LISTED);
  }
});

test("an outcome of a renewal that came without its code still drops the answers on their way", async () => {
  const h = harness();
  const attempt = await openRenewal(h);
  const finishRead = holdOne(h);
  const reading = readList(h);
  await tick();

  const done = nextStatus(h, (status) => status.signIn.kind === "idle");
  attempt.settle({ kind: "failed", reason: "unexpected" });
  await done;
  finishRead({ ok: true, value: WORKSPACE_LIST });

  await expect(reading).resolves.toEqual(OVERTAKEN);
  await expect(readList(h)).resolves.toEqual(LISTED);
});

test("a renewal whose browser posted before the start returned pauses reads at once, and a late callback of an old attempt does not", async () => {
  const h = harness();
  await h.service.initialize();
  answerAll(h);
  const first = startedSignIn();
  h.start = async () => {
    h.callback?.();
    return first.start;
  };
  await h.service.startSignIn();
  expect(h.service.status().signIn).toEqual({ kind: "completing" });
  await expect(readList(h)).resolves.toEqual(HELD_BACK);
  const oldCallback = h.callback;
  const done = nextStatus(h, (status) => status.signIn.kind === "idle");
  first.settle({ kind: "timed_out" });
  await done;

  const second = startedSignIn();
  h.start = async () => second.start;
  h.clock += SIGN_IN_START_COOLDOWN_MS;
  await h.service.startSignIn();
  oldCallback?.();
  expect(h.service.status().signIn).toMatchObject({ kind: "waiting" });
  await expect(readList(h)).resolves.toEqual(LISTED);
  second.settle({ kind: "cancelled" });
});

// ---- The end of the sign-in that a connection brings ---------------------

const LATER_END = "2026-12-20T10:00:00.000Z";

/** The session takes the end: it writes the record, as the real one does. */
function takeEnds(h: Harness): void {
  h.acceptDevice = async (_deviceId, signInExpiresAt) => {
    h.record = { kind: "record", record: { ...RECORD, signInExpiresAt } };
    return true;
  };
}

test("a later end of the sign-in that a connection brought is published once, and one that the session does not take publishes nothing", async () => {
  const h = harness();
  await expect(
    h.service.deviceAccepted(DEVICE_ID, LATER_END),
    "before the session exists",
  ).resolves.toBeUndefined();
  await h.service.initialize();
  h.statuses.length = 0;

  await h.service.deviceAccepted(DEVICE_ID, LATER_END);
  expect(h.log).toContain(`session deviceAccepted ${LATER_END}`);
  expect(h.statuses).toEqual([]);

  takeEnds(h);
  await h.service.deviceAccepted(DEVICE_ID, LATER_END);
  expect(h.statuses).toHaveLength(1);
  expect(h.service.status()).toMatchObject({
    account: {
      kind: "signed_in",
      deviceId: DEVICE_ID,
      signInExpiresAt: LATER_END,
    },
    device: "signed_in",
  });

  // The end that the account holds now, an earlier one, one that is not a
  // time, and one of another device do not even reach the session.
  h.log.length = 0;
  for (const end of [LATER_END, RECORD.signInExpiresAt, "not a time"]) {
    await h.service.deviceAccepted(DEVICE_ID, end);
  }
  await h.service.deviceAccepted(OTHER_DEVICE_ID, "2026-12-30T10:00:00.000Z");
  expect(h.log).toEqual([]);

  h.acceptDevice = () => Promise.reject(new Error("broken"));
  await h.service.deviceAccepted(DEVICE_ID, "2026-12-30T10:00:00.000Z");
  expect(h.statuses).toHaveLength(1);
  expect(h.errors).toEqual([
    "The end of the sign-in could not be taken from the connection.",
  ]);
});

test("a read and a write on their way when a connection brings a later end keep their answers", async () => {
  const h = harness();
  await h.service.initialize();
  answerAll(h);
  takeEnds(h);
  const finishRead = holdOne(h);
  const read = readList(h);
  await settle();
  const finishWrite = holdOne(h);
  const write = leave(h);
  await settle();
  expect(h.requests).toHaveLength(2);

  await h.service.deviceAccepted(DEVICE_ID, LATER_END);
  finishRead(LISTED);
  finishWrite(LEFT);

  await expect(read).resolves.toEqual(LISTED);
  await expect(write).resolves.toEqual(LEFT);
});

test("no end is taken while a sign-in or an action runs, and This is not me waits for one that is being written", async () => {
  const h = harness();
  const attempt = await openRenewal(h);
  h.log.length = 0;
  await h.service.deviceAccepted(DEVICE_ID, LATER_END);
  expect(h.log).toEqual([]);
  const idle = nextStatus(h, (status) => status.signIn.kind === "idle");
  attempt.settle({ kind: "cancelled" });
  await idle;

  let finishSignOut: () => void = () => undefined;
  h.signOut = () =>
    new Promise((resolve) => {
      finishSignOut = () => resolve({ ok: false, reason: "key_store_failed" });
    });
  const signingOut = h.service.signOut();
  await settle();
  h.log.length = 0;
  await h.service.deviceAccepted(DEVICE_ID, LATER_END);
  expect(h.log).toEqual([]);
  finishSignOut();
  await signingOut;

  let finishWrite: () => void = () => undefined;
  h.acceptDevice = () =>
    new Promise((resolve) => {
      finishWrite = () => resolve(true);
    });
  const accepted = h.service.deviceAccepted(DEVICE_ID, LATER_END);
  const forgotten = h.service.forgetAccount();
  await settle();
  expect(h.log).not.toContain("delete record");
  finishWrite();
  await accepted;
  await expect(forgotten).resolves.toMatchObject({ outcome: "forgotten" });
  expect(h.log).toContain("delete record");
  expect(h.service.status().account).toEqual({ kind: "signed_out" });
});
