// The connection to the cloud API (#26; ADR 0014, "Device key and
// authentication" and "Storage and transport on the device"; P-56). The
// main process keeps one WebSocket to the gateway while the account service
// reports a signed-in device with a loaded key, and never two at once. The
// socket comes from an injected factory: production passes Electron's
// `net.WebSocket` (system.ts), the tests a fake.
//
// The client waits for `auth.challenge`, sends the one `auth.response` that
// the device session signs, and waits for `auth.ok`. It then sends the
// workspace subscriptions again, and passes decoded server messages on to
// other code of the main process. It keeps the account and device of that
// `auth.ok` for the socket's lifetime, and sends events only through
// `sendAs`, which builds each event from the identity that the server binds
// it to. It acts on each close reason as ADR 0014's table says, but connects
// again after an `auth_failed` or a `sign_in_required` that was about a key
// that the device replaced, and backs off between attempts. After `auth.ok`
// it closes the socket and connects again when no message of any kind arrived
// for `CONNECTION_LIVENESS_BOUND_MS` (#316); the server's
// `connection.heartbeat` keeps a live connection busy, and the client passes
// it on to no one. After `auth.ok` it also drops a well-formed server frame
// (#334) or event (#339) of a type that it does not know, logs its type, and
// stays connected, so that a new server frame or event type is additive;
// every other message that does not decode closes the socket.
//
// Before it passes on a frame that ends the account's membership of a
// workspace (`workspace.unsubscribed` with `membership_ended`, or
// `account.removed_from_workspace`), the client records that end
// (`membershipEnded`) until the workspace's next `workspace.subscribed`. The
// host run supervisor asks it before each send, also when another
// listener's change reaches it before its own listener hears the frame: the
// server answers an event of that workspace by closing the whole connection
// (`not_a_member`).
//
// The renderer gets the status only: fixed codes and a time. No frame,
// nonce, signature, key, or user ID is logged or reaches the renderer. The
// signed frame and the events of `sendAs` go only to the socket. `sendAs`
// passes the identity, user ID included, to the caller's `build`, and
// `identity()` returns it to main-process code that keys its data by the
// account and the device, such as the chat service, so it leaves this module
// but stays in the main process.
import {
  CONNECTION_LIVENESS_BOUND_MS,
  decodeClientMessage,
  decodeServerMessage,
  MAX_FRAME_BYTES,
  PROTOCOL_VERSION,
  unknownServerEventType,
  unknownServerFrameType,
  WS_CLOSE_CODES,
  type AuthChallengeFrame,
  type DeviceId,
  type ProtocolEvent,
  type ReceivedServerEvent,
  type ServerFrame,
  type ServerOnlyEventType,
  type UserId,
  type WorkspaceId,
} from "@mymandev/protocol";
import type {
  AccountStatus,
  ConnectionOfflineReason,
  ConnectionStatus,
  ConnectionStopReason,
  ConnectionWaitingReason,
  ReconnectResult,
} from "../../shared/ipc-contract.ts";
import type { AccountService } from "../account.ts";
import type { ApiOrigin } from "../api-origin.ts";
import type { ScheduleTimer } from "../runtime.ts";

/** The gateway's path on the API origin; a desktop constant for now (D5). */
export const GATEWAY_PATH = "/ws";

/**
 * The largest message that the client accepts from the server: 1 MiB,
 * measured in UTF-8 bytes after receipt, because `net.WebSocket` has no
 * limit of its own (D2). `MAX_FRAME_BYTES` is the server's limit for the
 * client's frames.
 */
export const RECEIVE_LIMIT_BYTES = 1024 * 1024;

/**
 * After `auth.ok`, the client logs a server frame of an unknown type the
 * first time that its type arrives on a socket, for at most this many types
 * per socket (#334), so that a frame that a newer API sends often does not
 * fill the log. Every such frame is dropped, logged or not.
 */
export const MAX_LOGGED_UNKNOWN_FRAME_TYPES = 16;

/**
 * The same for a server event of an unknown type (#339): logged the first
 * time that its type arrives on a socket, for at most this many event types
 * per socket. Every such event is dropped, logged or not.
 */
export const MAX_LOGGED_UNKNOWN_EVENT_TYPES = 16;

/** A send is refused while more than this waits to go out (`bufferedAmount`). */
export const MAX_BUFFERED_SEND_BYTES = 1024 * 1024;

/** How long the opening handshake may take. */
export const HANDSHAKE_TIMEOUT_MS = 15_000;

/** How long the client waits from the open socket to `auth.ok`. */
export const AUTH_OK_TIMEOUT_MS = 15_000;

/** The first delay of the backoff, and its largest. */
export const BACKOFF_BASE_MS = 1_000;
export const BACKOFF_MAX_MS = 60_000;

/** After this long connected, the backoff starts again from its first delay. */
export const STABLE_CONNECTION_MS = 60_000;

/** A reconnect within this time of the last one is refused (`too_soon`). */
export const RECONNECT_COOLDOWN_MS = 3_000;

/**
 * At most this many reconnects within `RECONNECT_BUDGET_WINDOW_MS`; more are
 * refused (`too_soon`). The API allows 60 handshakes per address in 10
 * minutes. The backoff makes at most 25 in that time, when every wait is
 * the shortest (0.5, 1, 2, 4, 8, and 16 seconds, then 30), so with these 10
 * the client makes at most 35 and leaves room for other devices behind the
 * same address. A renderer that calls the reconnect in a loop gets no more.
 */
export const RECONNECT_BUDGET = 10;
export const RECONNECT_BUDGET_WINDOW_MS = 10 * 60_000;

/**
 * The stop reasons after which a reconnect may be asked for. They hold for
 * the connection of the signed-in device only, so they also end when no
 * device is signed in any more (`accountChanged`). The client remembers
 * such a stop with its device, and brings it back when that device is
 * signed in again without a new sign-in (`RememberedStop`). A new sign-in
 * of the device ends such a stop also while the device stays signed in
 * (`signInSucceeded`).
 */
const RECONNECTABLE_STOPS: ReadonlySet<ConnectionStopReason> = new Set([
  "connection_replaced",
  "protocol_violation",
]);

/**
 * Whether a sign-in of the device that succeeds ends a stop with `reason`,
 * also while the device stays signed in (`signInSucceeded`): every one but
 * `update_required`, which the server's protocol version causes. The session
 * moves a refused device out of the signed-in state.
 */
function endsWithSignIn(reason: ConnectionStopReason | null): boolean {
  return reason !== null && reason !== "update_required";
}

/**
 * A stop of `RECONNECTABLE_STOPS` that ended because its device was no
 * longer eligible (#215), with that device (#217). When the same device is
 * eligible again and no new sign-in came between (`signedInAgain`), the
 * stop comes back instead of a connection: for example after
 * "Remove this device and register again", when the API refused the revoke
 * (`conflict`), the session ends the removal and the device is signed in
 * again with the same ID, and the person never chose "Reconnect here once".
 * It is forgotten when that device returns, or when another device is
 * eligible.
 */
interface RememberedStop {
  readonly reason: ConnectionStopReason;
  readonly deviceId: DeviceId;
}

/**
 * Whether `status` shows that a sign-in ended with `signed_in`, after
 * `signInSeen` saw it run since the stop began. The sign-in state is the
 * signal of a new sign-in. The account status names no sign-in time. A
 * sign-in of the same device keeps its device ID and its record (P-65, also
 * after a sign-out); it replaces the key, but the account status does not
 * show that, and its `replacementPending` can predate the stop. So neither
 * the device ID nor a key replacement tells. Every sign-in of the account
 * service publishes `starting` first, which sets `lastOutcome` to null, so
 * a `signed_in` outcome after a sign-in that the client saw run is that
 * sign-in's; a stale `signed_in` from before does not count, and neither
 * does a sign-in that was cancelled or failed. A device state that passed
 * through `signed_out` would not do: a sign-in that ends a pending removal
 * or a refusal never shows `signed_out`.
 */
function signInSucceeded(signInSeen: boolean, status: AccountStatus): boolean {
  return (
    signInSeen &&
    status.signIn.kind === "idle" &&
    status.lastOutcome?.code === "signed_in"
  );
}

/**
 * Whether the device of a remembered stop that is eligible again in
 * `status` came back through a new sign-in: one that still runs, or one
 * that succeeded (`signInSucceeded`). The account service takes no action
 * of the person, such as a removal or a sign-out, while a sign-in runs, so
 * a device that is eligible again during a sign-in came back through it;
 * the session reports the device signed in before the sign-in state is
 * `idle` again. This relies on no background refresh ending a pending
 * removal while a sign-in shows `starting`: the only refreshes in a run
 * come at startup, after an unlock of the key (needed at startup only), and
 * inside "This is not me", which holds the action lock.
 */
function signedInAgain(signInSeen: boolean, status: AccountStatus): boolean {
  return status.signIn.kind !== "idle" || signInSucceeded(signInSeen, status);
}

/**
 * How long the client waits for the close event of a socket that it closed
 * before it opens the next one, so that two sockets are never open at once.
 */
export const CLOSE_WAIT_MS = 5_000;

/** The close code that the client uses: a normal closure. */
const NORMAL_CLOSURE = 1000;

/**
 * The delay before attempt `attempt` (from 0): min(60 s, 1 s x 2^attempt).
 * The client waits a random time between half of it and all of it.
 */
export function backoffDelayMs(attempt: number): number {
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** attempt);
}

/** The gateway URL of an API origin: `ws:` for `http:`, `wss:` for `https:`. */
export function gatewayUrl(origin: string): string {
  return `${origin.replace(/^http/u, "ws")}${GATEWAY_PATH}`;
}

/** What the socket reports; the factory wires them to the socket's events. */
export interface SocketEvents {
  readonly open: () => void;
  /** A text message is a string; a binary message is anything else. */
  readonly message: (data: unknown) => void;
  readonly close: (code: number, reason: string) => void;
}

/** The part of a WHATWG WebSocket that the client uses. */
export interface ConnectionSocket {
  /** The bytes that `send` queued and that have not gone out yet. */
  readonly bufferedAmount: () => number;
  readonly send: (data: string) => void;
  readonly close: (code: number) => void;
}

/** Opens a socket to `url`. It may throw, for example for a refused URL. */
export type OpenSocket = (
  url: string,
  events: SocketEvents,
) => ConnectionSocket;

/** The part of the account service that the client uses. */
export type ConnectionAccount = Pick<
  AccountService,
  | "status"
  | "onStatusChange"
  | "signWebSocketChallenge"
  | "deviceRefused"
  | "deviceAccepted"
>;

/** An event that a device sends: never one that only the server sends. */
export type ClientEvent = Exclude<ProtocolEvent, { type: ServerOnlyEventType }>;

/**
 * A message of the server after `auth.ok`, decoded with `decodeServerMessage`.
 * A `connection.heartbeat` is never one: the client keeps it to itself. A
 * server frame (#334) or event (#339) of a type that this build does not
 * know is never one either: the client drops it.
 */
export type ServerMessage =
  | { readonly kind: "event"; readonly event: ReceivedServerEvent }
  | { readonly kind: "frame"; readonly frame: ServerFrame };

/**
 * The outcome of a send: `sent`; `not_connected` before `auth.ok`;
 * `backpressure` while more than `MAX_BUFFERED_SEND_BYTES` wait to go out;
 * `too_large` above the server's `MAX_FRAME_BYTES`; `invalid` for a message
 * that `decodeClientMessage` refuses.
 */
export type SendOutcome =
  "sent" | "not_connected" | "backpressure" | "too_large" | "invalid";

/**
 * Who the current socket's `auth.ok` authenticated: the account and the
 * device that the server binds every event of the connection to (ADR 0006,
 * identity binding). An event with another `deviceId`, or with a `user`
 * actor of another account, closes the connection (1008
 * `identity_mismatch`). Main process only: it never reaches the renderer or
 * a log.
 */
export interface ConnectionIdentity {
  readonly userId: UserId;
  readonly deviceId: DeviceId;
}

/** Builds a client event from the identity of the current socket. */
export type BuildClientEvent = (identity: ConnectionIdentity) => ClientEvent;

export interface ConnectionClientOptions {
  /** From `resolveApiOrigin`. */
  readonly apiOrigin: ApiOrigin;
  readonly account: ConnectionAccount;
  /** Production passes Electron's `net.WebSocket` (system.ts). */
  readonly openSocket: OpenSocket;
  /** Defaults to `setTimeout`. */
  readonly scheduleTimer?: ScheduleTimer;
  /** A monotonic clock in milliseconds; defaults to `performance.now`. */
  readonly now?: () => number;
  /** The wall clock in milliseconds, for `retryAt`; defaults to `Date.now`. */
  readonly wallClock?: () => number;
  /** A number from 0 to below 1; defaults to `Math.random`. */
  readonly random?: () => number;
  /**
   * Receives fixed messages with a close code, or the type of an ignored
   * server frame (`unknownServerFrameType`) or event
   * (`unknownServerEventType`), at most; never a frame, an event, a nonce, a
   * signature, or a key. An error that it throws is ignored.
   */
  readonly log?: (message: string) => void;
}

export interface ConnectionClient {
  /** The current status. */
  readonly status: () => ConnectionStatus;
  /** Calls `listener` after every change. The result removes the listener. */
  readonly onStatusChange: (
    listener: (status: ConnectionStatus) => void,
  ) => () => void;
  /**
   * Connects again at once after the person's action: "Retry now" while
   * waiting, or "Reconnect here once" after `connection_replaced` (and
   * "Retry now" after `protocol_violation`). Refused as `not_signed_in`
   * without a signed-in device and after the server refused the device
   * (`auth_failed`, `device_revoked`, `sign_in_required`), which only a
   * GitHub sign-in ends; as `update_required` while an update is required;
   * as `already_open` while a socket is open, opening, or about to open; and
   * as `too_soon` within `RECONNECT_COOLDOWN_MS` of the last reconnect or
   * beyond `RECONNECT_BUDGET` reconnects in `RECONNECT_BUDGET_WINDOW_MS`.
   */
  readonly reconnect: () => ReconnectResult;
  /**
   * The system woke up (`powerMonitor` `resume`): a connection that waits
   * starts at once, and an open one is replaced, because it may have died
   * unnoticed while the computer slept.
   */
  readonly systemResumed: () => void;
  /**
   * Asks for a workspace's events; kept until `unsubscribeWorkspace`, and
   * sent again after each `auth.ok`.
   */
  readonly subscribeWorkspace: (workspaceId: WorkspaceId) => void;
  readonly unsubscribeWorkspace: (workspaceId: WorkspaceId) => void;
  /** The workspaces asked for, in the order they were asked for. */
  readonly workspaces: () => readonly WorkspaceId[];
  /**
   * Whether the server ended the account's membership of `workspaceId`
   * (`workspace.unsubscribed` with `membership_ended`, or
   * `account.removed_from_workspace`) since that workspace's last
   * `workspace.subscribed`, which only an active member gets. The client
   * records it before any `onMessage` listener hears the frame, so code that
   * another listener's change reaches in the same call already sees it. The
   * server closes the whole connection (`not_a_member`) at an event of such
   * a workspace. A change of the device, a sign-out included, forgets every
   * recorded end.
   */
  readonly membershipEnded: (workspaceId: WorkspaceId) => boolean;
  /**
   * The only way to send a client event. Builds it from the identity of the
   * current socket's `auth.ok` and sends it on that socket in the same call,
   * so that no other socket, and no other identity, can come between the
   * two. Without an authenticated socket the result is `not_connected`, and
   * `build` is not called. `build` is called at most once; if it throws, the
   * result is `invalid`, and if it closed the socket, `not_connected`. An
   * event whose `deviceId`, or whose `user` actor's `userId`, is not the
   * identity's is refused as `invalid` instead of being sent, because the
   * server would close the connection for it. The other refusals of
   * `SendOutcome` apply as well, and only the decoded copy is sent.
   */
  readonly sendAs: (build: BuildClientEvent) => SendOutcome;
  /**
   * The identity of the current socket's `auth.ok`, or null without an
   * authenticated socket. Main process only, for code that keys its data by
   * the account and the device, such as the chat service's waiting
   * messages; events are still sent only through `sendAs`.
   */
  readonly identity: () => ConnectionIdentity | null;
  /**
   * Calls `listener` with every decoded message of the server after
   * `auth.ok`. The result removes the listener. Main process only.
   */
  readonly onMessage: (
    listener: (message: ServerMessage) => void,
  ) => () => void;
  /** Closes the socket (1000) and stops for good, for the quit. */
  readonly close: () => void;
}

/** One socket and how far its authentication got. */
interface Live {
  socket: ConnectionSocket | null;
  /**
   * `opening` until the socket opens, `challenge` until `auth.challenge`,
   * `signing` while the session signs, `auth_ok` until `auth.ok`, and
   * `open` after it.
   */
  phase: "opening" | "challenge" | "signing" | "auth_ok" | "open";
  /** The device of the signed `auth.response`, once it was sent. */
  deviceId: DeviceId | null;
  /**
   * The account and device of `auth.ok`: null before it, and again once
   * the socket closed or the client closed it.
   */
  identity: ConnectionIdentity | null;
  /**
   * Cancels the timer of the phase: the opening handshake, the wait for
   * `auth.ok`, and after it the liveness bound, which every message
   * starts again.
   */
  cancelTimer: (() => void) | null;
  /** The unknown server frame types that this socket logged (#334). */
  loggedFrameTypes: Set<string>;
  /** The unknown server event types that this socket logged (#339). */
  loggedEventTypes: Set<string>;
}

const scheduleWithSetTimeout: ScheduleTimer = (callback, delayMs) => {
  const handle = setTimeout(callback, delayMs);
  return () => clearTimeout(handle);
};

/** The device that the connection authenticates as, or why there is none. */
function eligibleDevice(
  status: AccountStatus,
):
  | { readonly deviceId: DeviceId }
  | { readonly reason: ConnectionOfflineReason | undefined } {
  if (status.apiOrigin !== "set") {
    return { reason: "no_api_origin" };
  }
  if (
    status.device === "signed_in" &&
    status.deviceKey === "ready" &&
    status.account.kind === "signed_in"
  ) {
    return { deviceId: status.account.deviceId as DeviceId };
  }
  // While the device session starts, nothing is known yet.
  return { reason: status.device === "starting" ? undefined : "not_signed_in" };
}

/** The size of a string in UTF-8 bytes. */
function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

function reasonOf(status: object): unknown {
  return "reason" in status ? status.reason : undefined;
}

function retryAtOf(status: object): unknown {
  return "retryAt" in status ? status.retryAt : undefined;
}

/** Whether the server binds `event` to `identity` without a mismatch. */
function boundTo(event: ProtocolEvent, identity: ConnectionIdentity): boolean {
  return (
    event.deviceId === identity.deviceId &&
    (event.actor.kind !== "user" || event.actor.userId === identity.userId)
  );
}

export function createConnectionClient(
  options: ConnectionClientOptions,
): ConnectionClient {
  const schedule = options.scheduleTimer ?? scheduleWithSetTimeout;
  const now = options.now ?? (() => performance.now());
  const wallClock = options.wallClock ?? (() => Date.now());
  const random = options.random ?? (() => Math.random());
  const origin = options.apiOrigin.ok ? options.apiOrigin.origin : null;
  const account = options.account;
  const statusListeners = new Set<(status: ConnectionStatus) => void>();
  const messageListeners = new Set<(message: ServerMessage) => void>();
  const workspaces = new Set<WorkspaceId>();
  /** The workspaces whose membership ended; see `membershipEnded`. */
  const endedMemberships = new Set<WorkspaceId>();

  const log = (message: string): void => {
    try {
      options.log?.(message);
    } catch {
      // A failing log changes nothing.
    }
  };

  /** The device to connect as, or null. */
  let target: DeviceId | null = null;
  let offlineReason: ConnectionOfflineReason | undefined;
  /** Why the client stopped; it does not reconnect on its own meanwhile. */
  let latch: ConnectionStopReason | null = null;
  /** A reconnectable stop that ended with its device, while that device is not eligible. */
  let remembered: RememberedStop | null = null;
  /**
   * Whether a sign-in ran since the current stop began (`endsWithSignIn`),
   * while it holds and while it is remembered: a sign-in that already ran
   * when the stop came counts too.
   */
  let signInSeen = false;
  /** Whether the last account status showed a sign-in that runs. */
  let signingIn = false;
  let live: Live | null = null;
  /** A socket that the client closed, until its close event arrives. */
  let draining: Live | null = null;
  let cancelDrain: (() => void) | null = null;
  let cancelRetry: (() => void) | null = null;
  let cancelStable: (() => void) | null = null;
  /** Counts the attempts since the last stable connection. */
  let attempt = 0;
  /** Whether the reconnect after `key_replaced` was used since the last stable connection. */
  let keyReplacedReconnectUsed = false;
  /** When the reconnects within the budget's window were accepted, oldest first. */
  const reconnects: number[] = [];
  let closed = false;
  let revision = 0;
  let current: ConnectionStatus = Object.freeze({
    state: "offline",
    revision,
  });

  // ---- Status --------------------------------------------------------------

  type StatusValue =
    | { readonly state: "offline"; readonly reason?: ConnectionOfflineReason }
    | { readonly state: "connecting" | "authenticating" | "connected" }
    | {
        readonly state: "waiting";
        readonly reason: ConnectionWaitingReason;
        readonly retryAt: string;
      }
    | { readonly state: "stopped"; readonly reason: ConnectionStopReason };

  function setStatus(value: StatusValue): void {
    if (
      current.state === value.state &&
      reasonOf(current) === reasonOf(value) &&
      retryAtOf(current) === retryAtOf(value)
    ) {
      return;
    }
    revision += 1;
    current = Object.freeze({ ...value, revision }) as ConnectionStatus;
    for (const listener of [...statusListeners]) {
      try {
        listener(current);
      } catch {
        log("A connection status listener failed.");
      }
    }
  }

  /** The status while no socket is wanted. */
  function idleStatus(): StatusValue {
    if (latch !== null) {
      return { state: "stopped", reason: latch };
    }
    return offlineReason === undefined
      ? { state: "offline" }
      : { state: "offline", reason: offlineReason };
  }

  // ---- Timers and sockets ---------------------------------------------------

  function stopRetry(): void {
    cancelRetry?.();
    cancelRetry = null;
  }

  function stopStable(): void {
    cancelStable?.();
    cancelStable = null;
  }

  function stopTimer(record: Live): void {
    record.cancelTimer?.();
    record.cancelTimer = null;
  }

  function wanted(): boolean {
    return !closed && origin !== null && target !== null && latch === null;
  }

  /**
   * Closes the live socket with 1000 and keeps it as `draining` until its
   * close event, so that the next socket opens only after it closed.
   */
  function closeLive(record: Live): void {
    if (live === record) {
      live = null;
    }
    record.identity = null;
    stopTimer(record);
    stopStable();
    const socket = record.socket;
    if (socket === null) {
      return;
    }
    drained();
    draining = record;
    cancelDrain = schedule(() => {
      if (draining === record) {
        drained();
        pump();
      }
    }, CLOSE_WAIT_MS);
    try {
      socket.close(NORMAL_CLOSURE);
    } catch {
      // A socket that cannot close is already closed.
    }
  }

  function drained(): void {
    cancelDrain?.();
    cancelDrain = null;
    draining = null;
  }

  /**
   * Brings the sockets in line with what is wanted: none without a target
   * or while stopped; otherwise one, unless one is open or waits.
   */
  function pump(): void {
    if (closed) {
      return;
    }
    if (!wanted()) {
      stopRetry();
      if (live !== null) {
        closeLive(live);
      }
      setStatus(idleStatus());
      return;
    }
    if (live !== null || cancelRetry !== null) {
      return;
    }
    if (draining !== null) {
      // The next socket opens when the closed one has gone.
      setStatus({ state: "connecting" });
      return;
    }
    connect();
  }

  function connect(): void {
    if (origin === null) {
      return;
    }
    const record: Live = {
      socket: null,
      phase: "opening",
      deviceId: null,
      identity: null,
      cancelTimer: null,
      loggedFrameTypes: new Set(),
      loggedEventTypes: new Set(),
    };
    live = record;
    setStatus({ state: "connecting" });
    let socket: ConnectionSocket;
    try {
      socket = options.openSocket(gatewayUrl(origin), {
        open: () => opened(record),
        message: (data) => received(record, data),
        close: (code, reason) => socketClosed(record, code, reason),
      });
    } catch {
      if (live === record) {
        live = null;
        log("The connection to the API could not be opened.");
        backOff("connection_failed");
      }
      return;
    }
    record.socket = socket;
    if (live !== record) {
      // The factory reported a close already.
      return;
    }
    record.cancelTimer = schedule(() => timedOut(record), HANDSHAKE_TIMEOUT_MS);
  }

  /** Waits before the next attempt: min(60 s, 1 s x 2^n), between half and all of it. */
  function backOff(reason: ConnectionWaitingReason): void {
    stopRetry();
    if (!wanted()) {
      pump();
      return;
    }
    const delay = backoffDelayMs(attempt);
    if (delay < BACKOFF_MAX_MS) {
      attempt += 1;
    }
    const wait = Math.round(delay / 2 + random() * (delay / 2));
    cancelRetry = schedule(() => {
      cancelRetry = null;
      pump();
    }, wait);
    setStatus({
      state: "waiting",
      reason,
      retryAt: new Date(wallClock() + wait).toISOString(),
    });
  }

  /** Stops without reconnecting until the person acts or the device changes. */
  function stopWith(reason: ConnectionStopReason): void {
    latch = reason;
    signInSeen = signingIn;
    pump();
  }

  /**
   * The server holds a newer key of this device: reconnects with it, at
   * once one time, and with a wait when it repeats before the connection
   * was stable.
   */
  function reconnectWithNewKey(): void {
    if (!keyReplacedReconnectUsed) {
      keyReplacedReconnectUsed = true;
      stopRetry();
      pump();
      return;
    }
    backOff("key_replaced");
  }

  // ---- Socket events ------------------------------------------------------

  function opened(record: Live): void {
    if (live !== record || record.phase !== "opening") {
      return;
    }
    stopTimer(record);
    record.phase = "challenge";
    setStatus({ state: "authenticating" });
    record.cancelTimer = schedule(() => timedOut(record), AUTH_OK_TIMEOUT_MS);
  }

  function timedOut(record: Live): void {
    if (live !== record) {
      return;
    }
    log("The connection to the API timed out.");
    closeLive(record);
    backOff("timeout");
  }

  /**
   * Starts the liveness bound of an authenticated socket again (#316): no
   * message for `CONNECTION_LIVENESS_BOUND_MS` closes it as any other lost
   * connection, so every listener of the status sees it at once.
   */
  function watchLiveness(record: Live): void {
    stopTimer(record);
    record.cancelTimer = schedule(() => {
      if (live !== record) {
        return;
      }
      log("The connection to the API received no message within its bound.");
      closeLive(record);
      backOff("connection_lost");
    }, CONNECTION_LIVENESS_BOUND_MS);
  }

  /** Closes after a message that the client does not accept, and backs off. */
  function refuseMessage(record: Live): void {
    log("The connection to the API received a message that it refuses.");
    closeLive(record);
    backOff("invalid_message");
  }

  /**
   * Drops a well-formed server frame (#334) or event (#339) of a type that
   * this build does not know, after `auth.ok`: a newer API may send it. It
   * reaches no listener, is never answered, and has started the liveness
   * bound again, as every message does. Its type matches
   * `FRAME_TYPE_PATTERN` or `EVENT_TYPE_PATTERN` and has at most 100
   * characters, so the log line carries no other text from the server. Each
   * type is logged once per socket, for at most `limit` types.
   */
  function ignoreUnknown(
    logged: Set<string>,
    limit: number,
    kind: "a frame" | "an event",
    type: string,
  ): void {
    if (logged.has(type) || logged.size >= limit) {
      return;
    }
    logged.add(type);
    log(
      `The connection to the API ignored ${kind} of the unknown type ${type}.`,
    );
  }

  function received(record: Live, data: unknown): void {
    if (live !== record) {
      return;
    }
    if (record.phase === "open") {
      // Any message shows that the connection is live, also a frame or an
      // event of an unknown type that the client drops below; one that the
      // client refuses closes it below.
      watchLiveness(record);
    }
    // Only text frames; a binary message is anything but a string.
    if (typeof data !== "string") {
      refuseMessage(record);
      return;
    }
    // A UTF-8 byte is at least one UTF-16 code unit, so the length is a
    // quick lower bound.
    if (
      data.length > RECEIVE_LIMIT_BYTES ||
      utf8Bytes(data) > RECEIVE_LIMIT_BYTES
    ) {
      refuseMessage(record);
      return;
    }
    let input: unknown;
    try {
      input = JSON.parse(data);
    } catch {
      refuseMessage(record);
      return;
    }
    const decoded = decodeServerMessage(input);
    if (!decoded.ok) {
      if (
        decoded.code === "unsupported_version" &&
        record.phase === "challenge"
      ) {
        // The server's challenge speaks another protocol version.
        log("The API speaks another protocol version; an update is required.");
        closeLive(record);
        stopWith("update_required");
        return;
      }
      if (decoded.code === "unknown_type" && record.phase === "open") {
        // Both are null for everything else refused as `unknown_type`: an
        // event or a frame that only a device sends, and an unknown event
        // with a device. A malformed header is `malformed` and never gets
        // here.
        const frameType = unknownServerFrameType(input);
        if (frameType !== null) {
          ignoreUnknown(
            record.loggedFrameTypes,
            MAX_LOGGED_UNKNOWN_FRAME_TYPES,
            "a frame",
            frameType,
          );
          return;
        }
        const eventType = unknownServerEventType(input);
        if (eventType !== null) {
          ignoreUnknown(
            record.loggedEventTypes,
            MAX_LOGGED_UNKNOWN_EVENT_TYPES,
            "an event",
            eventType,
          );
          return;
        }
      }
      refuseMessage(record);
      return;
    }
    switch (record.phase) {
      case "challenge":
        if (
          decoded.kind === "frame" &&
          decoded.frame.type === "auth.challenge"
        ) {
          record.phase = "signing";
          void answerChallenge(record, decoded.frame);
          return;
        }
        refuseMessage(record);
        return;
      case "auth_ok":
        if (
          decoded.kind === "frame" &&
          decoded.frame.type === "auth.ok" &&
          decoded.frame.deviceId === record.deviceId
        ) {
          authenticated(record, {
            userId: decoded.frame.userId,
            deviceId: decoded.frame.deviceId,
          });
          void account.deviceAccepted(
            decoded.frame.deviceId,
            decoded.frame.signInExpiresAt,
          );
          return;
        }
        refuseMessage(record);
        return;
      case "open":
        if (
          decoded.kind === "frame" &&
          (decoded.frame.type === "auth.challenge" ||
            decoded.frame.type === "auth.ok")
        ) {
          refuseMessage(record);
          return;
        }
        if (
          decoded.kind === "frame" &&
          decoded.frame.type === "connection.heartbeat"
        ) {
          // It only keeps the connection live, which it did above.
          return;
        }
        if (decoded.kind === "frame") {
          followMembership(decoded.frame);
        }
        deliver(
          decoded.kind === "event"
            ? Object.freeze({ kind: "event", event: decoded.event })
            : Object.freeze({ kind: "frame", frame: decoded.frame }),
        );
        return;
      default:
        // Nothing may arrive before the open socket or while signing.
        refuseMessage(record);
    }
  }

  async function answerChallenge(
    record: Live,
    challenge: AuthChallengeFrame,
  ): Promise<void> {
    const answer = await account.signWebSocketChallenge(challenge);
    if (live !== record || record.phase !== "signing") {
      return;
    }
    if (!answer.ok) {
      log("The connection's challenge could not be signed.");
      closeLive(record);
      backOff("signature_failed");
      return;
    }
    record.deviceId = answer.frame.deviceId;
    record.phase = "auth_ok";
    try {
      // The only frame before `auth.ok`. It carries a signature: it is
      // sent, never logged.
      record.socket?.send(JSON.stringify(answer.frame));
    } catch {
      closeLive(record);
      backOff("connection_lost");
    }
  }

  function authenticated(record: Live, identity: ConnectionIdentity): void {
    record.phase = "open";
    watchLiveness(record);
    record.identity = Object.freeze({ ...identity });
    log("The connection to the API is authenticated.");
    setStatus({ state: "connected" });
    cancelStable = schedule(() => {
      cancelStable = null;
      attempt = 0;
      keyReplacedReconnectUsed = false;
    }, STABLE_CONNECTION_MS);
    for (const workspaceId of workspaces) {
      transmit({
        protocolVersion: PROTOCOL_VERSION,
        type: "workspace.subscribe",
        workspaceId,
      });
    }
  }

  /**
   * Records the end of a membership, or a new one, before any listener hears
   * `frame`: a listener's change may reach other code, such as the host run
   * supervisor through the grant store, before that code's own listener
   * hears the frame.
   */
  function followMembership(frame: ServerFrame): void {
    switch (frame.type) {
      case "workspace.unsubscribed":
        if (frame.reason === "membership_ended") {
          endedMemberships.add(frame.workspaceId);
        }
        return;
      case "account.removed_from_workspace":
        endedMemberships.add(frame.workspaceId);
        return;
      case "workspace.subscribed":
        // Only an active member gets it: the person was added again.
        endedMemberships.delete(frame.workspaceId);
        return;
      default:
        return;
    }
  }

  function deliver(message: ServerMessage): void {
    for (const listener of [...messageListeners]) {
      try {
        listener(message);
      } catch {
        log("A connection message listener failed.");
      }
    }
  }

  function socketClosed(record: Live, code: number, reason: string): void {
    if (draining === record) {
      drained();
      pump();
      return;
    }
    if (live !== record) {
      return;
    }
    live = null;
    record.identity = null;
    stopTimer(record);
    stopStable();
    log(`The connection to the API closed with code ${String(code)}.`);
    const deviceId = record.deviceId;
    const refuse = async (
      refusal: "auth_failed" | "device_revoked" | "sign_in_required",
    ): Promise<void> => {
      if (deviceId === null) {
        return;
      }
      // The session applies it for the device that the connection
      // authenticated as; `device_revoked` deletes the key and stops
      // local execution.
      const answer = await account.deviceRefused(refusal, deviceId);
      if (
        answer === "still_signed_in" &&
        refusal !== "device_revoked" &&
        latch === refusal
      ) {
        // The refusal is over: it was about a key that a sign-in replaced,
        // or something ended it meanwhile.
        latch = null;
        reconnectWithNewKey();
      }
    };
    switch (code) {
      case WS_CLOSE_CODES.auth_failed:
        stopWith("auth_failed");
        void refuse("auth_failed");
        return;
      case WS_CLOSE_CODES.device_revoked:
        stopWith("device_revoked");
        void refuse("device_revoked");
        return;
      case WS_CLOSE_CODES.sign_in_required:
        stopWith("sign_in_required");
        void refuse("sign_in_required");
        return;
      case WS_CLOSE_CODES.connection_replaced:
        stopWith("connection_replaced");
        return;
      case WS_CLOSE_CODES.protocol_violation:
        stopWith("protocol_violation");
        return;
      case WS_CLOSE_CODES.key_replaced:
        reconnectWithNewKey();
        return;
      case WS_CLOSE_CODES.auth_timeout:
        backOff("timeout");
        return;
      case 1011:
        backOff("server_error");
        return;
      case 1013:
        backOff("server_busy");
        return;
      case 1008:
        if (reason === "unsupported_version") {
          stopWith("update_required");
          return;
        }
        backOff("message_refused");
        return;
      case 1003:
      case 1007:
      case 1009:
        backOff("message_refused");
        return;
      default:
        // 1001, 1006, and any other code.
        backOff(
          record.phase === "opening" ? "connection_failed" : "connection_lost",
        );
    }
  }

  // ---- Sending ------------------------------------------------------------

  /**
   * Sends on the live socket after `auth.ok`: without `bound`, only a client
   * frame; with it, only an event that the server binds to that identity.
   * Anything else is refused as `invalid`.
   */
  function transmit(
    message: ClientEvent | Record<string, unknown>,
    bound: ConnectionIdentity | null = null,
  ): SendOutcome {
    const record = live;
    if (record === null || record.phase !== "open" || record.socket === null) {
      return "not_connected";
    }
    let text: string;
    try {
      // `undefined`, a function, or a symbol serializes to nothing.
      const serialized: string | undefined = JSON.stringify(message);
      if (serialized === undefined) {
        return "invalid";
      }
      text = serialized;
    } catch {
      return "invalid";
    }
    // The server closes with 1009 above it.
    if (utf8Bytes(text) > MAX_FRAME_BYTES) {
      return "too_large";
    }
    // Only what the server accepts after `auth.ok`: an authenticated client
    // frame, or a client event. The decoded copy is sent, so a field that
    // the protocol does not know never leaves.
    const checked = decodeClientMessage(JSON.parse(text) as unknown);
    if (!checked.ok) {
      return "invalid";
    }
    const allowed =
      bound === null
        ? checked.kind === "frame"
        : checked.kind === "event" && boundTo(checked.event, bound);
    if (!allowed) {
      return "invalid";
    }
    text = JSON.stringify(
      checked.kind === "event" ? checked.event : checked.frame,
    );
    if (record.socket.bufferedAmount() > MAX_BUFFERED_SEND_BYTES) {
      return "backpressure";
    }
    try {
      record.socket.send(text);
    } catch {
      return "not_connected";
    }
    return "sent";
  }

  function sendAs(build: BuildClientEvent): SendOutcome {
    const record = live;
    const identity = record?.phase === "open" ? record.identity : null;
    if (record === null || identity === null) {
      return "not_connected";
    }
    let event: ClientEvent;
    try {
      event = build(identity);
    } catch {
      return "invalid";
    }
    // `build` runs synchronously, so no socket event comes between. If it
    // closed the socket itself, `transmit` finds no live socket; any other
    // socket would be refused unless it has the same identity.
    return transmit(event, identity);
  }

  // ---- Account ------------------------------------------------------------

  function accountChanged(status: AccountStatus): void {
    if (closed) {
      return;
    }
    const eligible = eligibleDevice(status);
    const next = "deviceId" in eligible ? eligible.deviceId : null;
    offlineReason = "reason" in eligible ? eligible.reason : undefined;
    const previous = target;
    target = next;
    if (next !== previous) {
      // The ends were those of the previous device's account.
      endedMemberships.clear();
    }
    signingIn = status.signIn.kind !== "idle";
    if (signingIn && (remembered !== null || endsWithSignIn(latch))) {
      signInSeen = true;
    }
    if (next !== null && next !== previous) {
      // A device that is newly signed in, or another device: whatever
      // stopped the previous one does not hold for it, except an update,
      // and a stop that this device left with and returns to without a new
      // sign-in (#217).
      const restored =
        remembered !== null &&
        remembered.deviceId === next &&
        !signedInAgain(signInSeen, status)
          ? remembered.reason
          : null;
      remembered = null;
      if (latch !== "update_required") {
        latch = restored;
      }
      attempt = 0;
      keyReplacedReconnectUsed = false;
      stopRetry();
      if (live !== null) {
        closeLive(live);
      }
    } else if (
      next !== null &&
      endsWithSignIn(latch) &&
      signInSucceeded(signInSeen, status)
    ) {
      // A sign-in of this device succeeded while the stop held (#217). It
      // replaced the key, so a copy that another installation used stops
      // working (ADR 0014), and "The key is in use there" no longer holds.
      // A refusal was about the key or the sign-in before it; a revoked
      // device cannot sign in again.
      // A sign-in that was cancelled or failed keeps the stop.
      latch = null;
    }
    if (next === null && latch !== null && RECONNECTABLE_STOPS.has(latch)) {
      // No device to connect as: a sign-out, "This is not me", a removal
      // (also one that waits for the API), or a key that is not ready.
      // `connection_replaced` and `protocol_violation` held for the
      // connection of the previous device, and their reconnect would now be
      // refused, so the status becomes the one of no device. A refusal of
      // the server (`auth_failed`, `device_revoked`, `sign_in_required`)
      // stays, unless it was about a key that the device replaced
      // (`socketClosed`): the session moves the device to the refused state
      // right after it, which makes it ineligible, and only a GitHub sign-in
      // ends it, as its sentence says. `update_required` stays as well: the
      // server's protocol version does not change with a sign-out, nor with
      // a new device. The stop is remembered with its device, so that the
      // same device's return without a new sign-in brings it back (#217); a
      // sign-in seen while it held still counts (`signInSeen`).
      if (previous !== null) {
        remembered = { reason: latch, deviceId: previous };
      }
      latch = null;
    }
    pump();
  }

  const stopFollowing = account.onStatusChange(accountChanged);
  if (origin === null) {
    offlineReason = "no_api_origin";
    setStatus(idleStatus());
  } else {
    accountChanged(account.status());
  }

  // ---- Public functions ---------------------------------------------------

  function reconnect(): ReconnectResult {
    if (closed || origin === null || target === null) {
      return Object.freeze({ outcome: "refused", reason: "not_signed_in" });
    }
    if (latch === "update_required") {
      return Object.freeze({ outcome: "refused", reason: "update_required" });
    }
    if (latch !== null && !RECONNECTABLE_STOPS.has(latch)) {
      // The server refused the device: the same key would be refused again,
      // and only a GitHub sign-in, which the account panel starts, ends it.
      return Object.freeze({ outcome: "refused", reason: "not_signed_in" });
    }
    if (live !== null || (latch === null && cancelRetry === null)) {
      // A socket is open, opening, or about to open. One that is still
      // closing while the client waits for its next attempt is none of
      // these: `pump` opens the next one as soon as it has gone.
      return Object.freeze({ outcome: "refused", reason: "already_open" });
    }
    const at = now();
    while (
      reconnects.length > 0 &&
      at - (reconnects[0] ?? at) >= RECONNECT_BUDGET_WINDOW_MS
    ) {
      reconnects.shift();
    }
    const last = reconnects.at(-1);
    if (
      (last !== undefined && at - last < RECONNECT_COOLDOWN_MS) ||
      reconnects.length >= RECONNECT_BUDGET
    ) {
      return Object.freeze({ outcome: "refused", reason: "too_soon" });
    }
    reconnects.push(at);
    latch = null;
    stopRetry();
    pump();
    return Object.freeze({ outcome: "reconnecting" });
  }

  function systemResumed(): void {
    if (!wanted()) {
      return;
    }
    log("The system resumed; the connection to the API starts again.");
    if (live !== null) {
      closeLive(live);
    }
    stopRetry();
    pump();
  }

  function close(): void {
    if (closed) {
      return;
    }
    closed = true;
    stopFollowing();
    stopRetry();
    stopStable();
    const record = live;
    live = null;
    if (record !== null) {
      record.identity = null;
      stopTimer(record);
      try {
        record.socket?.close(NORMAL_CLOSURE);
      } catch {
        // Already closed.
      }
    }
    drained();
    setStatus({ state: "offline" });
  }

  return Object.freeze({
    status: () => current,
    onStatusChange: (listener: (status: ConnectionStatus) => void) => {
      const entry = (status: ConnectionStatus) => listener(status);
      statusListeners.add(entry);
      return () => {
        statusListeners.delete(entry);
      };
    },
    reconnect,
    systemResumed,
    subscribeWorkspace: (workspaceId: WorkspaceId) => {
      if (workspaces.has(workspaceId)) {
        return;
      }
      workspaces.add(workspaceId);
      transmit({
        protocolVersion: PROTOCOL_VERSION,
        type: "workspace.subscribe",
        workspaceId,
      });
    },
    unsubscribeWorkspace: (workspaceId: WorkspaceId) => {
      if (!workspaces.delete(workspaceId)) {
        return;
      }
      transmit({
        protocolVersion: PROTOCOL_VERSION,
        type: "workspace.unsubscribe",
        workspaceId,
      });
    },
    workspaces: () => Object.freeze([...workspaces]),
    membershipEnded: (workspaceId: WorkspaceId) =>
      endedMemberships.has(workspaceId),
    sendAs,
    identity: () => (live?.phase === "open" ? live.identity : null),
    onMessage: (listener: (message: ServerMessage) => void) => {
      const entry = (message: ServerMessage) => listener(message);
      messageListeners.add(entry);
      return () => {
        messageListeners.delete(entry);
      };
    },
    close,
  });
}
