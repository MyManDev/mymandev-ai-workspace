// The device session of the main process (ADR 0014, "Device key and
// authentication", "Revocation, sign-out, and recovery", and "Storage and
// transport on the device"). It is part 3 of #94: access tokens, the
// pending key replacement, the device states, sign-out, removing this
// device, the device list, and the signature of the WebSocket challenge;
// and, for #95, revoking another device of the account and lifting the
// registration lock.
//
// It joins the device key store, the device record, and the sign-out
// marker. Access tokens stay in this module's memory: no function returns
// one, and nothing is logged. A message for `onError` is fixed text. The
// only value that carries a signature is the `auth.response` frame of
// `signWebSocketChallenge`, which the WebSocket client sends.
import {
  AccessTokenResponseSchema,
  type ApiErrorCode,
  type ApiRoute,
  type AuthChallengeFrame,
  type AuthResponseFrame,
  AUTH_ROUTES,
  ChallengeResponseSchema,
  type DeviceId,
  type DeviceListItem,
  DeviceListResponseSchema,
  type RevokeDeviceRequest,
  RevokeDeviceRequestSchema,
  routePath,
  type UserId,
} from "@mymandev/protocol";
import type * as z from "zod";
import type { ApiOrigin } from "../api-origin.ts";
import {
  type DeviceKeyErrorCode,
  isDeviceKeyError,
} from "../device-key/errors.ts";
import type { DeviceKey } from "../device-key/signing-key.ts";
import type { DeviceKeys, DeviceKeyStore } from "../device-key/store.ts";
import type {
  DeviceRecord,
  DeviceRecordRead,
  DeviceRecordStore,
} from "../device-record.ts";
import type { ScheduleTimer } from "../runtime.ts";
import { type ApiAnswer, type ApiFetch, callApi } from "./api-call.ts";
import {
  NO_SESSION_NOTES,
  type SessionNotes,
  sessionNotesEmpty,
  type SessionNotesRead,
  type SessionNotesStore,
} from "./session-notes.ts";
import type { SignOutMarker, SignOutMarkerStore } from "./sign-out-marker.ts";
import { webSocketAuthResponse } from "./websocket-auth.ts";

/** ADR 0014, "Lifetimes": an access token is valid for 15 minutes and never extended. */
export const ACCESS_TOKEN_LIFETIME_MS = 15 * 60_000;

/**
 * A cached token is used until this long before it expires. The lifetime is
 * counted on this device's clock from before the request that minted it, so
 * a difference between the clocks of the device and the API does not
 * matter.
 */
export const ACCESS_TOKEN_RENEW_MARGIN_MS = 60_000;

/**
 * After a sign-in whose outcome is unknown, the API may still commit it, so
 * for this long the new key is not discarded although the previous key
 * authenticates.
 */
export const REPLACEMENT_GRACE_MS = 10 * 60_000;

/**
 * While a key replacement is pending and a token of the previous key is
 * cached, `authenticate` asks the API about both keys at most this often: the
 * connection calls it at every attempt. An ask costs a challenge and a token
 * request for each key, so the asks take at most 15 of the 30 access tokens
 * that the API gives a device in 15 minutes, and at most 20 of the 60
 * challenges and of the 60 token requests that it takes from an address in 10
 * minutes. The mint that cached the token comes on top: one token and two of
 * each request. An ask in which the API refuses both keys costs one more of
 * each request (`mint`); if every ask did, they would take 30 of the 60.
 * Default until the Project Manager decides (#450).
 */
export const REPLACEMENT_ASK_INTERVAL_MS = 60_000;

/**
 * When the API first refuses both keys of a pending replacement, they count
 * as lost only if a round at least this much later refuses both again, so
 * that a short outage of the API (for example its challenges lost in a
 * deploy) never deletes a key that it holds.
 */
export const LOST_KEY_WAIT_MS = 10 * 60_000;

/**
 * A first refusal of both keys counts for this long. An older one says
 * nothing about the API now, so the next refusal starts the wait again: the
 * keys count as lost only after two refusals between `LOST_KEY_WAIT_MS` and
 * a day apart, with no authentication between them.
 */
export const KEYS_REFUSED_MAX_AGE_MS = 24 * 60 * 60_000;

/**
 * The cap of the answer of `GET /devices` in bytes, in place of the default
 * of 512 KiB (`MAX_API_ANSWER_BYTES`), like the caps of the other list reads
 * (`api-reads.ts`). The largest device list that the protocol's limits
 * allow, 1,000 devices with every field at its longest and 64 four-byte
 * characters in each label, is about 555 KB; this cap holds it with room to
 * spare, up to about 1,889 such devices (#224).
 */
export const DEVICE_LIST_MAX_ANSWER_BYTES = 1024 * 1024;

/**
 * The wait before a device record that could not be read, for example because
 * another program held the file for a moment, is read again. It doubles with
 * each failed read in a row up to `RECORD_RETRY_MAX_MS` and then goes on with
 * that wait, because one read of a small file costs little and the device
 * stays offline until one succeeds. The session notes, which lie next to the
 * record, are read again and written again with the same waits. Defaults
 * until the Project Manager decides (#450).
 */
export const RECORD_RETRY_BASE_MS = 1_000;
export const RECORD_RETRY_MAX_MS = 60_000;

/**
 * Why a call of the session failed:
 *
 * - `api_origin_unset`, `api_origin_invalid`: see `resolveApiOrigin`.
 * - `no_device`: no device that this installation can use: no record, or
 *   a device that was revoked or removed in this session. A GitHub sign-in
 *   registers one.
 * - `key_lost`: a record without its device's key: the key file is gone,
 *   the loaded key is not the record's device's key, or both keys of a
 *   pending replacement were refused (see `mint`). The record is kept, and
 *   the next GitHub sign-in registers a new device that names the record's
 *   device, which the API revokes as `replaced`.
 * - `key_not_loaded`: a record and a key file, but the key is not loaded
 *   (for example its passphrase was not entered yet).
 * - `record_unreadable`: the record or the session notes next to it cannot
 *   be read, or the record is corrupt while a key file exists.
 * - `key_store_failed`: the key store failed; with `keyError` when it raised
 *   a `DeviceKeyError`.
 * - `signed_out`: the person signed out; the key is not used until the next
 *   GitHub sign-in.
 * - `sign_in_running`: a pending key replacement is not resolved while a
 *   sign-in runs, because the sign-in may still register the new key.
 * - `replacement_pending`: the WebSocket challenge is not signed while a key
 *   replacement is pending; `authenticate` resolves it first.
 * - `removal_pending`: the person removed this device, and the API has not
 *   confirmed it yet; the key is used only for the removal.
 * - `refused`: the API answered with an error body; `code` names it. With
 *   `device_account_mismatch`, `deviceLogin` is the login of the account
 *   that this installation holds.
 * - `record_not_saved`: the new key authenticated, but the record could not
 *   be written with it, also when tried a second time; the replacement stays
 *   pending.
 * - `invalid_request`: a value of the call is outside the protocol's format.
 * - `no_answer`, `server_error`, `unexpected_response`: whether the API
 *   acted is unknown, so nothing changed on the device.
 */
export const SESSION_FAILURE_REASONS = Object.freeze([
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
  "refused",
  "record_not_saved",
  "invalid_request",
  "no_answer",
  "server_error",
  "unexpected_response",
] as const);
export type SessionFailureReason = (typeof SESSION_FAILURE_REASONS)[number];

/** A failed call. Holds no token, signature, or key. */
export interface SessionFailure {
  readonly ok: false;
  readonly reason: SessionFailureReason;
  /** With `refused`: the API's error code. */
  readonly code?: ApiErrorCode;
  /** With `refused` and `device_account_mismatch`: the login that this installation holds. */
  readonly deviceLogin?: string;
  /** With `key_store_failed`: the code of the store's `DeviceKeyError`. */
  readonly keyError?: DeviceKeyErrorCode;
  /**
   * With `refused` and `rate_limited` or a run creation's
   * `run_daily_limit` (#35): the answer's `Retry-After` in seconds, when
   * it held a valid one (`callApi`), also when the refusal answered the
   * token request before a request with an access token.
   */
  readonly retryAfterSeconds?: number;
}

export type SessionResult<T> =
  { readonly ok: true; readonly value: T } | SessionFailure;

/**
 * The answer of `GET /devices`, frozen: the person's own devices, the most
 * recently created first, and the end of the account's registration lock
 * while it is in force, or null (#95, D5b).
 */
export interface DeviceList {
  readonly devices: readonly DeviceListItem[];
  readonly registrationLockedUntil: string | null;
}

/** The account and the device of this installation, from the device record. */
export interface SessionAccount {
  readonly deviceId: DeviceId;
  readonly userId: UserId;
  readonly login: string;
  readonly displayName: string;
  /**
   * As the last sign-in that this installation saw answered it, or a later
   * one that a connection brought (`deviceAccepted`).
   */
  readonly signInExpiresAt: string;
}

/**
 * Why a device waits for its session notes:
 *
 * - `unreadable`: they cannot be read. A GitHub sign-in ends every note.
 * - `not_replaced`: a sign-in that started then has succeeded, but the file
 *   still holds the earlier notes. A removal of version 1 in them names no
 *   key and would remove the device at the next start, so the device is not
 *   used before the file is replaced, and the person learns why (Project
 *   Manager decision of 2026-12-24).
 */
export type SessionNotesProblem = "unreadable" | "not_replaced";

/**
 * The state of the device, for the account service and the screens:
 *
 * - `starting`: before the first `refresh`.
 * - `no_device`: no device that this installation can use; a GitHub sign-in
 *   registers one.
 * - `key_lost`: the record's device has no usable key on this installation
 *   (see the failure `key_lost`). The record and its account are kept; the
 *   next GitHub sign-in registers a new device that names this one.
 * - `unavailable`: the record or the session notes cannot be read, or the
 *   key store failed. Without the notes, a removal that waits for the API is
 *   not known. A file that could not be read is read again after a wait
 *   (`RECORD_RETRY_BASE_MS`); a corrupt one is not. `notes` is set when the
 *   notes are the reason (`SessionNotesProblem`).
 * - `key_not_loaded`: the key needs its passphrase.
 * - `signed_in`: a record and a loaded key; the API is asked as needed.
 * - `signed_out`: the person signed out (P-65); `reportPending` while the
 *   API has not confirmed it.
 * - `sign_in_required`: the API asks for a GitHub sign-in. The key is kept.
 * - `auth_failed`: the API refused the key (an unknown device, a bad
 *   signature, or a disabled account). The key is kept.
 * - `account_mismatch`: a sign-in with another GitHub account was refused;
 *   the person may sign in as `account.login`, and then remove this device.
 * - `removal_pending`: the person removed this device, and the API has not
 *   confirmed it yet; it holds across a restart, and `refresh` retries it.
 * - `removed`: the API confirmed the removal; the key and the record are
 *   deleted.
 * - `revoked`: the API answered `device_revoked`. The caller stops local
 *   execution; the key and the record are deleted.
 *
 * `key_lost`, `unavailable`, `key_not_loaded`, and `account_mismatch` come
 * before `signed_out`; they carry `signedOut: true` while a sign-out marker
 * exists (P-65), so that the caller still knows that the person signed out
 * (#195). Without the keys, a marker that exists counts, also one that
 * cannot be read.
 */
export type DeviceSessionState =
  | { readonly kind: "starting" }
  | { readonly kind: "no_device" }
  | {
      readonly kind: "key_lost";
      readonly account: SessionAccount;
      readonly signedOut?: true;
    }
  | {
      readonly kind: "unavailable";
      readonly reason: "record_unreadable" | "key_store_failed";
      readonly notes?: SessionNotesProblem;
      readonly signedOut?: true;
    }
  | {
      readonly kind: "key_not_loaded";
      readonly account: SessionAccount;
      readonly signedOut?: true;
    }
  | { readonly kind: "signed_in"; readonly account: SessionAccount }
  | {
      readonly kind: "signed_out";
      readonly account: SessionAccount;
      readonly reportPending: boolean;
    }
  | { readonly kind: "sign_in_required"; readonly account: SessionAccount }
  | { readonly kind: "auth_failed"; readonly account: SessionAccount }
  | {
      readonly kind: "account_mismatch";
      readonly account: SessionAccount;
      readonly signedOut?: true;
    }
  | { readonly kind: "removal_pending"; readonly account: SessionAccount }
  | { readonly kind: "removed" }
  | { readonly kind: "revoked" };

/** A request to a route that needs an access token. */
export interface AuthorizedRequest<T> {
  readonly route: ApiRoute;
  /** The `:name` parameters of the route path; every one is an ID. */
  readonly params?: Readonly<Record<string, string>>;
  /**
   * The query, encoded with `URLSearchParams` after the filled path, which
   * stays on the API origin. Without it, or when it is empty, the URL has no
   * query.
   */
  readonly query?: Readonly<Record<string, string>>;
  /** Sent as JSON. */
  readonly body?: unknown;
  /**
   * The cap of the answer body in bytes, for a read whose answer can be
   * larger than `MAX_API_ANSWER_BYTES`, the default.
   */
  readonly maxAnswerBytes?: number;
  /** The schema of a `2xx` answer's body, or `empty` for an answer without one (`204`). */
  readonly answer: z.ZodType<T> | "empty";
}

/** The part of the sign-in flow's outcome that the session reads. */
export interface FinishedSignIn {
  readonly kind: string;
  readonly code?: ApiErrorCode;
}

/** The part of the device key store that the session uses. */
export type SessionKeyStore = Pick<
  DeviceKeyStore,
  "hasKey" | "keys" | "confirmReplacement" | "abandonReplacement" | "delete"
>;

export interface DeviceSessionDependencies {
  /** From `resolveApiOrigin`. */
  readonly apiOrigin: ApiOrigin;
  readonly keyStore: SessionKeyStore;
  readonly deviceRecords: DeviceRecordStore;
  readonly signOutMarkers: SignOutMarkerStore;
  readonly sessionNotes: SessionNotesStore;
  /** Production passes Electron's `net.fetch`. */
  readonly fetch: ApiFetch;
  /** The clock of the request timeouts; defaults to `setTimeout`. */
  readonly scheduleTimer?: ScheduleTimer;
  /** A monotonic clock in milliseconds; defaults to `performance.now`. */
  readonly now?: () => number;
  /**
   * The wall clock in milliseconds; defaults to `Date.now`. It times the
   * notes that survive a restart, and with `now` the token cache, because
   * the monotonic clock may stop while the computer sleeps.
   */
  readonly wallClock?: () => number;
  /** Receives a fixed message for an error that the session handled. */
  readonly onError?: (message: string) => void;
}

/** A refusal of the device that arrived another way; see `deviceRefused`. */
interface KeptRefusal {
  readonly code: "auth_failed" | "device_revoked" | "sign_in_required";
  readonly deviceId: DeviceId;
  /** The key that the connection signed with (`connectionKey`). */
  readonly signer: string | null;
}

/** The answer to a refusal that arrived another way; see `deviceRefused`. */
export interface DeviceRefusalResult {
  /** The state after it. */
  readonly state: DeviceSessionState;
  /**
   * - `key_replaced`: ignored, because a sign-in replaced the key that it
   *   was about.
   * - `ended`: applied, but something ended it before this answer, for
   *   example the end of a sign-in or a token.
   * - `stands`: nothing shows that it is over. It applies, or it is ignored
   *   although the device may be refused, for another device. When the
   *   device record could not be read, it waits for the next read.
   */
  readonly refusal: "key_replaced" | "ended" | "stands";
}

export interface DeviceSession {
  /** The current state. */
  readonly state: () => DeviceSessionState;
  /**
   * Calls `listener` with every new state; returns a function that ends the
   * subscription. An error that the listener throws is ignored.
   */
  readonly onChange: (
    listener: (state: DeviceSessionState) => void,
  ) => () => void;
  /**
   * Calls `listener` whenever the deletion of the key and the record of a
   * device that is `revoked` or `removed` has ended, also when it failed;
   * `onChange` tells the state before it begins. Returns a function that
   * ends the subscription. An error that the listener throws is ignored.
   */
  readonly onDeletionEnded: (listener: () => void) => () => void;
  /**
   * Reads the record, the keys, and the sign-out marker again, and forgets
   * the tokens and the API's last refusal (`sign_in_required`,
   * `auth_failed`) and `account_mismatch`. Call it at startup after the key
   * store's `load`, after a passphrase was entered, and when the person
   * asks to try again. `revoked` and `removed` stay until a sign-in, or
   * until the record names another device. While a removal is pending, it
   * also retries the removal, so it may take as long as a request.
   */
  readonly refresh: () => Promise<DeviceSessionState>;
  /**
   * Reads the record, the keys, and the sign-out marker again now, instead
   * of after the wait, when the last read of the record or of the session
   * notes failed. Unlike `refresh` it forgets nothing and sends no request. It
   * does nothing while the record and the notes are known, when the record is
   * corrupt or gone, and after `revoked` and `removed`.
   * It runs after the use of the key that runs, and concurrent callers share
   * it. `signInStarted` calls it too. Never rejects.
   */
  readonly readRecordAgain: () => Promise<void>;
  /**
   * Ends the waits for another read of the record or the session notes, for
   * the quit. Notes that could not be saved are written once more at once.
   */
  readonly close: () => void;
  /**
   * Call before `start` of the sign-in flow. Until `signInFinished`, a
   * pending key replacement is not resolved, because the sign-in may still
   * register the new key. It also notes whether the device is signed in
   * now, for `signInFinished`.
   */
  readonly signInStarted: () => void;
  /**
   * Call with every outcome of the sign-in flow, also one that did not
   * start. `signed_in` ends a sign-out and every note; after a sign-in that
   * started while the notes could not be read, the device waits as
   * `unavailable` until the earlier notes are replaced; `refused` with
   * `device_account_mismatch` moves to `account_mismatch`, unless the
   * device was signed in when the sign-in started (a renewal in a browser
   * that holds another GitHub account, D4 on #95), which stays signed in;
   * `refused` with `device_revoked` moves to `revoked`. After every other outcome, for
   * example `failed` with `uncertain_refusal`, `no_answer`, or
   * `record_not_saved`, whether the sign-in committed is unknown: a pending
   * replacement then starts its grace period (`REPLACEMENT_GRACE_MS`), and a
   * sign-out or a removal that waits ends only when the new key
   * authenticates.
   */
  readonly signInFinished: (
    outcome: FinishedSignIn,
  ) => Promise<DeviceSessionState>;
  /**
   * Makes sure that a valid access token is held, minting one if needed,
   * which resolves a pending key replacement. A cached token of the previous
   * key says nothing about the new key, so while the replacement is pending
   * it mints a new token instead of using that one, at most once in
   * `REPLACEMENT_ASK_INTERVAL_MS`; requests use the cached token all the
   * time. Resolves with the account. Refused while a removal is pending.
   */
  readonly authenticate: () => Promise<SessionResult<SessionAccount>>;
  /**
   * Sends a request with an access token. A `401` is answered by minting
   * one new token and sending the request once more; when the new token
   * cannot be minted, the failure names the reason. The request is sent
   * again only for the device and the account of the first token; when the
   * new token acts for another one, it is refused as `unauthorized`
   * without a second request. Refused while a removal is pending. A
   * `rate_limited` refusal, of the request or of its token request, carries
   * the answer's `Retry-After` as `retryAfterSeconds` when it held one.
   */
  readonly request: <T>(
    request: AuthorizedRequest<T>,
  ) => Promise<SessionResult<T | null>>;
  /**
   * `GET /devices`: the person's own devices, and the end of the account's
   * registration lock while it is in force, or null (#95, D5b). Frozen.
   */
  readonly listDevices: () => Promise<SessionResult<DeviceList>>;
  /**
   * Revokes another device of the account (`POST /devices/:deviceId/revoke`;
   * #95, D1) with the reason `removed`, or `lost`, which starts the
   * account's 7-day registration lock (ADR 0014). It goes through `request`,
   * so it gets the one retry after a `401`, bound to the device and the
   * account of the first token, and it is refused while a removal of this
   * device is pending. The device of this installation's record is refused
   * as `invalid_request` without a request: `removeDevice` removes it, and
   * deletes the key once the API confirmed. Nothing is sent again after an
   * uncertain answer.
   */
  readonly revokeOtherDevice: (
    deviceId: DeviceId,
    reason: RevokeDeviceRequest["reason"],
  ) => Promise<SessionResult<null>>;
  /**
   * Lifts the account's registration lock
   * (`POST /account/registration-lock/lift`; #95, D1 and D5b) through
   * `request`, like `revokeOtherDevice`. The API answers `204` also when no
   * lock was in force.
   */
  readonly liftRegistrationLock: () => Promise<SessionResult<null>>;
  /**
   * Signs out (P-65): the device and its key stay, the tokens are dropped,
   * and the key is not used until the next GitHub sign-in. The sign-out
   * holds on the device at once and across restarts: the marker is written
   * and the state is published before anything waits for the network, also
   * while a token request has no answer. The API learns it after that
   * request (`reported`) or by `reportSignOut` later (`pending`). When the
   * marker cannot be written, it resolves with `not_saved` at once: the
   * sign-out holds only until the application quits, and its report, which
   * `reportSignOut` then shares, still runs.
   */
  readonly signOut: () => Promise<
    SessionResult<"reported" | "pending" | "not_saved">
  >;
  /**
   * Reports a sign-out that the API has not confirmed yet, or shares the
   * report that `signOut` started and that still runs.
   */
  readonly reportSignOut: () => Promise<SessionResult<"reported" | "pending">>;
  /**
   * Remove this device: notes the removal, so that it holds across a
   * restart, and revokes the device with the reason `removed`; the key and
   * the record are deleted only after the API confirmed it. Without a clear
   * answer it resolves with `pending`, and `refresh` or another call
   * retries it.
   */
  readonly removeDevice: () => Promise<SessionResult<"removed" | "pending">>;
  /**
   * Whether `removeDevice` would now send a request to the API: the same
   * checks as `removeDevice` and its access token (an API origin, a device
   * that is not gone, a loaded key, no sign-out, and a cached token or a mint
   * that `mintBlocked` lets through). A refusal that a refused sign-in with
   * another GitHub account hides counts too (#198). Whether the API then
   * answers or removes the device is not known. It sends no request and
   * never rejects.
   */
  readonly removalAsksApi: () => Promise<boolean>;
  /**
   * While the grace period of an uncertain sign-in protects the new key of
   * a pending replacement (`REPLACEMENT_GRACE_MS`): when it ends, in UTC,
   * by this device's wall clock; null otherwise. Until then the sign-in
   * flow's `replacement_pending` cannot be resolved, so a new sign-in
   * cannot start (#199). Null also while a first refusal of both keys is
   * noted: the replacement then stays pending until the wait for a second
   * round ends (`LOST_KEY_WAIT_MS`), which can be later (`lostKeyWaitEnd`).
   * It sends no request and changes no rule of the grace period. Never
   * rejects.
   */
  readonly replacementGraceEnd: () => Promise<string | null>;
  /**
   * While a first refusal of both keys of a pending replacement is noted:
   * when a round may treat them as lost, in UTC, by this device's wall
   * clock (#303). That is `LOST_KEY_WAIT_MS` after the first refusal, by
   * the smaller age of both clocks, and not before the grace period of an
   * uncertain sign-in ends. Until then the replacement stays pending, so a
   * new sign-in cannot start; a round then deletes both keys only if it
   * refuses both again. A first refusal that is older than
   * `KEYS_REFUSED_MAX_AGE_MS` by the larger age, for example after the
   * computer slept for days, still holds rounds back until this end, and
   * the round after it starts the wait again with a new end. Null
   * otherwise: without such a refusal, and once the wait has ended. It
   * sends no request and changes no rule of the wait. Never rejects.
   */
  readonly lostKeyWaitEnd: () => Promise<string | null>;
  /**
   * Signs the WebSocket `auth.challenge` with the purpose `ws` and the
   * current key, and returns the `auth.response` frame for #26. It sends no
   * request. Refused while signed out, while a removal is pending, while
   * the API's last answer refused the key, and while a key replacement is
   * pending (`authenticate` first).
   */
  readonly signWebSocketChallenge: (
    challenge: AuthChallengeFrame,
  ) => Promise<SessionResult<AuthResponseFrame>>;
  /**
   * Applies a refusal that arrived another way, for example the close
   * reason of the WebSocket (#26), for the device that the connection
   * authenticated as. A refusal for another device, for example a late close
   * of a connection of the device that this one replaced, is ignored. So is
   * an `auth_failed` or a `sign_in_required` when the installation no longer
   * holds the key that signed the last `auth.response`: a sign-in replaced
   * it, and the next connection asks the API about the new key. The answer
   * says whether the refusal is over, because the state alone does not.
   * While the record cannot be read, the state is `unavailable`, and the
   * refusal waits for the read that succeeds (`keptRefusal`).
   */
  readonly deviceRefused: (
    code: "auth_failed" | "device_revoked" | "sign_in_required",
    deviceId: DeviceId,
  ) => Promise<DeviceRefusalResult>;
  /**
   * Takes the end of the sign-in that the `auth.ok` of the WebSocket
   * carries, for the device that the connection authenticated as, when it is
   * later than the record's: the answer to a renewal can be lost after the
   * API took it. Answers whether the record holds the new end. An end that
   * is not later or not a time, one for another device, and one of a
   * connection that signed with a key other than the current one change
   * nothing. The same holds while a sign-in runs, which writes the record
   * itself, and in every state but `signed_in`. When the record cannot be
   * read or written, the earlier end stays until the next connection. It
   * waits for the disk only, never for the network. Never rejects.
   */
  readonly deviceAccepted: (
    deviceId: DeviceId,
    signInExpiresAt: string,
  ) => Promise<boolean>;
}

/** The marker as it applies to the keys now; `publicKeys` is null for a corrupt marker, which names every key. */
interface AppliedMarker {
  readonly publicKeys: readonly string[] | null;
  readonly reported: boolean;
}

/** What the files and the key store hold now. */
type Facts =
  | {
      readonly kind: "missing";
      readonly reason: "no_device" | "record_unreadable" | "key_store_failed";
      readonly keyError?: DeviceKeyErrorCode;
      /** Whether a sign-out marker exists (`signOutMarked`). */
      readonly signedOut?: boolean;
      /**
       * The read of the record, or of the session notes that belong to it,
       * failed, so a later one may find a device.
       */
      readonly recordUnread?: true;
      /** With `record_unreadable`: the notes are the reason, not the record. */
      readonly notes?: SessionNotesProblem;
    }
  | {
      readonly kind: "key_not_loaded";
      readonly record: DeviceRecord;
      readonly signedOut: boolean;
    }
  | {
      readonly kind: "key_lost";
      readonly record: DeviceRecord;
      readonly signedOut: boolean;
    }
  | {
      readonly kind: "ready";
      readonly record: DeviceRecord;
      readonly keys: DeviceKeys;
      readonly marker: AppliedMarker | null;
      /** The `signOuts` when the read began (`signedOutSince`). */
      readonly signOuts: number;
    };
type ReadyFacts = Extract<Facts, { kind: "ready" }>;

/** An API refusal: its code, and with `rate_limited` its `Retry-After` when it held one. */
interface Refusal {
  readonly code: ApiErrorCode;
  readonly retryAfterSeconds?: number;
}

/** What one key got from the API. */
type KeyAnswer =
  | { readonly kind: "token"; readonly token: string }
  | ({
      readonly kind: "refused";
      /** Whether the refusal answered the signature (the access token request). */
      readonly signed: boolean;
    } & Refusal)
  | { readonly kind: "failure"; readonly failure: SessionFailure };

type MintResult =
  | {
      readonly kind: "token";
      readonly token: string;
      readonly validUntil: number;
      readonly validUntilWall: number;
      /** Whether the sign-out marker names the key that minted it. */
      readonly marked: boolean;
    }
  | { readonly kind: "failure"; readonly failure: SessionFailure };

/**
 * An access token with the device and the account that it acts for: the
 * record's, when it was minted.
 */
interface HeldToken {
  readonly token: string;
  readonly deviceId: DeviceId;
  readonly userId: UserId;
}

type TokenResult = ({ readonly ok: true } & HeldToken) | SessionFailure;

const scheduleWithSetTimeout: ScheduleTimer = (callback, delayMs) => {
  const timer = setTimeout(callback, delayMs);
  return () => clearTimeout(timer);
};

function failure(
  reason: SessionFailureReason,
  extra: Omit<SessionFailure, "ok" | "reason"> = {},
): SessionFailure {
  return Object.freeze({ ok: false, reason, ...extra });
}

function refused(code: ApiErrorCode): SessionFailure {
  return failure("refused", { code });
}

/** `refused` for an API refusal, with its `Retry-After` when it held one. */
function refusedWithWait(refusal: Refusal): SessionFailure {
  return refusal.retryAfterSeconds === undefined
    ? refused(refusal.code)
    : failure("refused", {
        code: refusal.code,
        retryAfterSeconds: refusal.retryAfterSeconds,
      });
}

/** The refusal of an error answer, with its `Retry-After` when it held one. */
function refusalOf(answer: Extract<ApiAnswer, { kind: "error" }>): Refusal {
  return answer.retryAfterSeconds === undefined
    ? { code: answer.code }
    : { code: answer.code, retryAfterSeconds: answer.retryAfterSeconds };
}

function succeeded<T>(value: T): SessionResult<T> {
  return Object.freeze({ ok: true, value });
}

function accountOf(record: DeviceRecord): SessionAccount {
  return Object.freeze({
    deviceId: record.deviceId,
    userId: record.userId,
    login: record.login,
    displayName: record.displayName,
    signInExpiresAt: record.signInExpiresAt,
  });
}

function keyStoreFailure(error: unknown): SessionFailure {
  return isDeviceKeyError(error)
    ? failure("key_store_failed", { keyError: error.code })
    : failure("key_store_failed");
}

/** A failure for an answer that is neither a success nor the API's error body. */
function uncertain(answer: ApiAnswer): SessionFailure {
  switch (answer.kind) {
    case "server_error":
      return failure("server_error");
    case "no_answer":
      return failure("no_answer");
    default:
      return failure("unexpected_response");
  }
}

/** The wait before a file is tried again after `failures` earlier failures in a row. */
function retryWait(failures: number): number {
  return Math.min(RECORD_RETRY_MAX_MS, RECORD_RETRY_BASE_MS * 2 ** failures);
}

/** Whether the marker names the key; a corrupt marker names every key. */
function markerNames(marker: AppliedMarker, key: DeviceKey): boolean {
  return (
    marker.publicKeys === null || marker.publicKeys.includes(key.publicKey)
  );
}

/** Whether the record names the previous key, so the API may hold either key. */
function replacementToResolve(facts: ReadyFacts): boolean {
  return (
    facts.keys.previous !== null &&
    facts.record.publicKey === facts.keys.previous.publicKey
  );
}

/** `signedOut: true` for a state that comes before `signed_out`, or nothing. */
function signedOutFlag(signedOut: boolean | undefined): {
  readonly signedOut?: true;
} {
  return signedOut === true ? { signedOut: true } : {};
}

function sameState(a: DeviceSessionState, b: DeviceSessionState): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function createDeviceSession(
  deps: DeviceSessionDependencies,
): DeviceSession {
  const scheduleTimer = deps.scheduleTimer ?? scheduleWithSetTimeout;
  const now = deps.now ?? (() => performance.now());
  const wallClock = deps.wallClock ?? (() => Date.now());
  const wallIso = (): string => new Date(wallClock()).toISOString();
  const report = (message: string): void => {
    try {
      deps.onError?.(message);
    } catch {
      // A failing report never changes the session.
    }
  };

  let current: DeviceSessionState = Object.freeze({ kind: "starting" });
  const listeners = new Set<(state: DeviceSessionState) => void>();
  const deletionListeners = new Set<() => void>();
  let lastFacts: Facts | null = null;
  let settleSequence = 0;
  let publishedSequence = 0;
  /** The failed reads of the record or the notes in a row that `settle` published. */
  let failedRecordReads = 0;
  let cancelRecordRetry: (() => void) | null = null;
  /** The read of `readRecordAgain` that concurrent callers share. */
  let readingRecordAgain: Promise<void> | null = null;
  let closed = false;

  /** The cached token; never leaves this closure. */
  let cached:
    | (HeldToken & {
        readonly validUntil: number;
        readonly validUntilWall: number;
      })
    | null = null;
  /** The mint that concurrent callers share, with the `epoch` of its start. */
  let minting: {
    readonly epoch: number;
    readonly result: Promise<TokenResult>;
  } | null = null;
  /** Grows when tokens must be forgotten, so a mint that ends later is not cached. */
  let epoch = 0;
  /** Every use of the key runs after the one before it has settled. */
  let keyQueue: Promise<unknown> = Promise.resolve();

  /**
   * The public key that signed the last `auth.response`. The connection
   * client has one connection at a time and reports the refusal and the
   * `auth.ok` of that one only, so `deviceRefused` and `deviceAccepted` are
   * about this key.
   */
  let connectionKey: string | null = null;

  /** The API's last refusal of the key; cleared by a token, a sign-in, or `refresh`. */
  let refusal: "sign_in_required" | "auth_failed" | null = null;
  /**
   * A refusal that came while the record or the notes could not be read
   * (`deviceRefused`). The next read that succeeds ends it: it applies then
   * or is dropped (`keptRefusalApplies`). A sign-in, a sign-out, or a
   * removal ends it earlier, and so does a token or `refresh`, except for
   * `device_revoked`. The device was `unavailable` meanwhile, so after a
   * drop the connection starts again and asks the API.
   */
  let keptRefusal: KeptRefusal | null = null;
  let accountMismatch = false;
  /**
   * The session notes, read once: this process holds the single-instance
   * lock, so only it writes them. Null until a read succeeds or a change
   * replaces every note. The facts are `ready` only when they are known.
   */
  let notes: SessionNotes | null = null;
  let notesWrite: Promise<void> = Promise.resolve();
  /** Whether the file may hold other notes than `notes`. */
  let notesUnsaved = false;
  /** The failed writes of the notes in a row. */
  let failedNotesWrites = 0;
  let cancelNotesRetry: (() => void) | null = null;
  /**
   * Whether the notes were not known when the running sign-in started
   * (`signInStarted`), or an earlier sign-in still waits for their end.
   */
  let notesUnknownAtSignIn = false;
  /** Whether the device waits as `not_replaced` (`SessionNotesProblem`). */
  let earlierNotesStay = false;
  /**
   * For each note time, the monotonic clock and the note's wall-clock age
   * when this process first saw it.
   */
  const notesSeen = new Map<string, { mono: number; wallAge: number }>();
  /**
   * Set after `device_revoked` or a confirmed removal, until a sign-in, or
   * until the installation holds another device (`goneDeviceReplaced`).
   */
  let gone: {
    readonly kind: "revoked" | "removed";
    /** Null when the outcome of a sign-in, which names no device, told it. */
    readonly deviceId: DeviceId | null;
    /**
     * The public keys that the key store held then, none once a store
     * without loaded keys was emptied, or null while its keys are not known.
     */
    keys: readonly string[] | null;
  } | null = null;
  let signInsRunning = 0;
  /**
   * Whether the device was `signed_in` when the running sign-in started
   * (`signInStarted`). The account service runs one sign-in at a time.
   */
  let signedInAtSignIn = false;
  /** A marker that could not be written; it holds until the process ends. */
  let unsavedMarker: SignOutMarker | null = null;
  /**
   * Counts the sign-outs. One can come while a token request waits for its
   * answer, so what was read before it no longer says that the device is
   * signed in (`signedOutSince`).
   */
  let signOuts = 0;
  /**
   * The changes of the marker, one after the other. They wait for the disk
   * only, never for the network, unlike the key queue, and reads of the
   * marker wait for them.
   */
  let markerChanges: Promise<void> = Promise.resolve();
  /**
   * The write of a confirmed key (`keyHeld`) or of a later end of the
   * sign-in (`deviceAccepted`) into the record and the deletion of the
   * record of a device that is gone, one after the other, so that such a
   * write never brings a deleted record back. They too wait for the disk
   * only.
   */
  let recordChanges: Promise<unknown> = Promise.resolve();
  /** The report of a sign-out that runs or waits in the key queue. */
  let reporting: Promise<SessionResult<"reported" | "pending">> | null = null;
  /** When `askAboutReplacement` last asked, by the monotonic clock. */
  let replacementAskedAt: number | null = null;

  function exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = keyQueue.then(operation);
    keyQueue = result.catch(() => undefined);
    return result;
  }

  /** Runs after the marker's earlier changes; `change` never rejects. */
  function changeMarker(change: () => Promise<void>): Promise<void> {
    markerChanges = markerChanges.then(change);
    return markerChanges;
  }

  /** Runs after the record's earlier changes (`recordChanges`). */
  function changeRecord<T>(change: () => Promise<T>): Promise<T> {
    const result = recordChanges.then(change);
    recordChanges = result.catch(() => undefined);
    return result;
  }

  /**
   * Whether the person signed out after `facts` were read. That sign-out
   * names every key that the device holds.
   */
  function signedOutSince(facts: ReadyFacts): boolean {
    return signOuts !== facts.signOuts;
  }

  function forgetTokens(): void {
    epoch += 1;
    cached = null;
  }

  /** The cached token while both clocks say that it is valid. */
  function cachedToken(): HeldToken | null {
    if (
      cached !== null &&
      now() < cached.validUntil &&
      wallClock() < cached.validUntilWall
    ) {
      const { token, deviceId, userId } = cached;
      return { token, deviceId, userId };
    }
    cached = null;
    return null;
  }

  // ---- Notes ---------------------------------------------------------------

  /**
   * The notes. Rejects when the file cannot be read: that is not "no notes",
   * because a removal may wait there. The next call reads the file again.
   */
  async function loadNotes(): Promise<SessionNotes> {
    if (notes !== null) {
      return notes;
    }
    let read: SessionNotesRead;
    try {
      read = await deps.sessionNotes.read();
    } catch (error) {
      report("The session notes could not be read.");
      throw error;
    }
    if (notes === null && read.kind === "corrupt") {
      report("The session notes are corrupt and are not used.");
      notesUnsaved = true;
    }
    notes ??= read.kind === "notes" ? read.notes : NO_SESSION_NOTES;
    return notes;
  }

  /** Changes the notes in memory at once and writes them in order. */
  function setNotes(next: SessionNotes): Promise<void> {
    notes = next;
    notesUnsaved = true;
    const write = notesWrite.then(async () => {
      if (notes !== next) {
        // A later change writes the newer notes.
        return;
      }
      stopNotesRetry();
      try {
        await deps.sessionNotes.write(next);
      } catch {
        report(
          "The session notes could not be saved; they are written again later.",
        );
        scheduleNotesRetry();
        return;
      }
      failedNotesWrites = 0;
      if (notes === next) {
        notesUnsaved = false;
      }
      if (earlierNotesStay) {
        earlierNotesStay = false;
        void exclusive(async () => {
          if (!closed) {
            await settle();
          }
        });
      }
    });
    notesWrite = write;
    return write;
  }

  function stopNotesRetry(): void {
    cancelNotesRetry?.();
    cancelNotesRetry = null;
  }

  /**
   * Writes the notes again after a wait, because the file still holds the
   * earlier ones: a removal of version 1 that a sign-in ended names no key,
   * so it would come back at the next start and remove the device.
   */
  function scheduleNotesRetry(): void {
    if (closed) {
      return;
    }
    const wait = retryWait(failedNotesWrites);
    failedNotesWrites += 1;
    cancelNotesRetry = scheduleTimer(() => {
      cancelNotesRetry = null;
      saveNotesAgain();
    }, wait);
  }

  function saveNotesAgain(): void {
    if (notes !== null && notesUnsaved) {
      void setNotes(notes);
    }
  }

  async function changeNotes(
    change: (held: SessionNotes) => SessionNotes,
  ): Promise<void> {
    const held = await loadNotes();
    const next = change(held);
    if (JSON.stringify(next) !== JSON.stringify(held)) {
      await setNotes(Object.freeze(next));
    }
  }

  /** Ends every note, also in a file that was not read or is corrupt. */
  async function endNotes(): Promise<void> {
    if (notes === null || notesUnsaved || !sessionNotesEmpty(notes)) {
      await setNotes(NO_SESSION_NOTES);
    }
  }

  function removalNoted(record: DeviceRecord): boolean {
    return notes !== null && removalOf(notes, record) !== null;
  }

  /**
   * How long ago a note's time was, by two clocks: the wall clock, the only
   * one that survives a restart, and, while this process runs, the note's
   * wall-clock age when the process first saw it plus the monotonic time
   * since. `least` is the smaller age: a wait ends only when both clocks
   * say so, so a wall clock that jumps forward ends no wait early. `most` is
   * the larger: a note is too old as soon as either clock says so, because
   * the monotonic clock may stop while the computer sleeps. A time in the
   * future counts as now (`tidyNotes` rewrites it).
   */
  function noteAge(
    kind: "grace" | "refused",
    at: string,
    bound: "least" | "most",
  ): number {
    const wallAge = Math.max(0, wallClock() - Date.parse(at));
    const key = `${kind}:${at}`;
    let seen = notesSeen.get(key);
    if (seen === undefined) {
      seen = { mono: now(), wallAge };
      notesSeen.set(key, seen);
    }
    const runningAge = seen.wallAge + Math.max(0, now() - seen.mono);
    return bound === "least"
      ? Math.min(wallAge, runningAge)
      : Math.max(wallAge, runningAge);
  }

  /** The time of a new note, which this process sees from now on. */
  function noteTime(kind: "grace" | "refused"): string {
    const at = wallIso();
    notesSeen.set(`${kind}:${at}`, { mono: now(), wallAge: 0 });
    return at;
  }

  /** A note time that is later than now becomes now. */
  function notLater(kind: "grace" | "refused", at: string): string {
    return Date.parse(at) > wallClock() ? noteTime(kind) : at;
  }

  /** Whether the grace period of an uncertain sign-in protects the new key. */
  function graceActive(facts: ReadyFacts, held: SessionNotes): boolean {
    const note = held.uncertainSignIn;
    return (
      note !== null &&
      note.publicKey === facts.keys.current.publicKey &&
      noteAge("grace", note.at, "least") < REPLACEMENT_GRACE_MS
    );
  }

  /** The first refusal of both keys of the pending replacement, if noted. */
  function keysRefusedNote(
    facts: ReadyFacts,
    held: SessionNotes,
  ): SessionNotes["keysRefused"] {
    const note = held.keysRefused;
    return note !== null &&
      note.publicKeys[0] === facts.keys.current.publicKey &&
      note.publicKeys[1] === facts.keys.previous?.publicKey
      ? note
      : null;
  }

  /**
   * Keeps only the notes about the device and the keys that the
   * installation holds, and notes the grace period of a pending replacement
   * that has none, for example after a stop before `signInFinished`. Rejects
   * when a note may apply and the notes cannot be read.
   */
  async function tidyNotes(facts: Facts): Promise<void> {
    if (facts.kind === "missing" || facts.kind === "key_lost") {
      if (facts.kind === "key_lost" || facts.reason === "no_device") {
        // The next sign-in registers a new device, which no earlier note names.
        earlierNotesStay = false;
        await endNotes();
      }
      return;
    }
    await changeNotes((held) => {
      switch (facts.kind) {
        case "key_not_loaded":
          return {
            ...held,
            removal: removalOf(held, facts.record),
          };
        case "ready": {
          const pending = replacementToResolve(facts);
          const uncertain =
            held.uncertainSignIn?.publicKey === facts.keys.current.publicKey
              ? {
                  ...held.uncertainSignIn,
                  at: notLater("grace", held.uncertainSignIn.at),
                }
              : null;
          const refused = pending ? keysRefusedNote(facts, held) : null;
          return {
            removal: removalOf(held, facts.record),
            uncertainSignIn: !pending
              ? null
              : (uncertain ??
                (signInsRunning > 0
                  ? null
                  : {
                      publicKey: facts.keys.current.publicKey,
                      at: noteTime("grace"),
                    })),
            keysRefused:
              refused === null
                ? null
                : { ...refused, at: notLater("refused", refused.at) },
          };
        }
      }
    });
  }

  /**
   * The noted removal, unless it has ended: it is about another device, or
   * it does not name the key that the record names. The record names a new
   * key only after the API proved that it holds it. A key replacement that
   * was pending when the person removed the device ends with one of the keys
   * that the removal names, so it holds; any other key was made by a sign-in
   * after it. While the outcome of such a sign-in is unknown, the record
   * names the earlier key, and the removal holds.
   */
  function removalOf(
    held: SessionNotes,
    record: DeviceRecord,
  ): SessionNotes["removal"] {
    const { removal } = held;
    return removal !== null &&
      removal.deviceId === record.deviceId &&
      (removal.publicKeys === null ||
        removal.publicKeys.includes(record.publicKey))
      ? removal
      : null;
  }

  function originOrFailure(): string | SessionFailure {
    return deps.apiOrigin.ok
      ? deps.apiOrigin.origin
      : failure(deps.apiOrigin.reason);
  }

  // ---- State -------------------------------------------------------------

  function stateFrom(facts: Facts | null): DeviceSessionState {
    if (gone !== null) {
      return { kind: gone.kind };
    }
    if (facts === null) {
      return { kind: "starting" };
    }
    switch (facts.kind) {
      case "missing":
        return facts.reason === "no_device"
          ? { kind: "no_device" }
          : {
              kind: "unavailable",
              reason: facts.reason,
              ...(facts.notes === undefined ? {} : { notes: facts.notes }),
              ...signedOutFlag(facts.signedOut),
            };
      case "key_not_loaded":
        return {
          kind: "key_not_loaded",
          account: accountOf(facts.record),
          ...signedOutFlag(facts.signedOut),
        };
      case "key_lost":
        return {
          kind: "key_lost",
          account: accountOf(facts.record),
          ...signedOutFlag(facts.signedOut),
        };
      case "ready":
        break;
    }
    const account = accountOf(facts.record);
    if (accountMismatch) {
      return {
        kind: "account_mismatch",
        account,
        ...signedOutFlag(facts.marker !== null),
      };
    }
    if (facts.marker !== null) {
      return {
        kind: "signed_out",
        account,
        reportPending: !facts.marker.reported,
      };
    }
    if (refusal !== null) {
      return { kind: refusal, account };
    }
    if (removalNoted(facts.record)) {
      return { kind: "removal_pending", account };
    }
    return { kind: "signed_in", account };
  }

  function publish(): DeviceSessionState {
    const next = stateFrom(lastFacts);
    if (sameState(next, current)) {
      return current;
    }
    current = Object.freeze(next);
    for (const listener of [...listeners]) {
      try {
        listener(current);
      } catch {
        report("A device session listener failed.");
      }
    }
    return current;
  }

  /** Reads the facts again and publishes the state they give. */
  async function settle(): Promise<DeviceSessionState> {
    const sequence = ++settleSequence;
    let facts: Facts;
    try {
      facts = await readFacts();
    } catch {
      facts = {
        kind: "missing",
        reason: "key_store_failed",
        signedOut: await signOutMarked(),
      };
    }
    // A later read was published already; this one is older.
    if (sequence < publishedSequence) {
      return current;
    }
    publishedSequence = sequence;
    if (goneDeviceReplaced(facts)) {
      gone = null;
    }
    if (keptRefusal !== null && !readFailed(facts)) {
      const kept = keptRefusal;
      keptRefusal = null;
      if (keptRefusalApplies(kept, facts)) {
        if (kept.code === "device_revoked") {
          await deviceGone("revoked", kept.deviceId);
          return settle();
        }
        forgetTokens();
        refusal = kept.code;
      }
    }
    const wasUnread = recordUnread();
    lastFacts = facts;
    scheduleRecordRetry();
    const state = publish();
    if (wasUnread && signInsRunning > 0 && state.kind === "signed_in") {
      // The device was signed in when this sign-in started, and
      // `signInStarted` could not know it.
      signedInAtSignIn = true;
    }
    return state;
  }

  /**
   * Whether the installation holds another device than the one that is gone.
   * A sign-in registers it but does not end as `signed_in` when its record
   * cannot be written; the next start of a sign-in writes that record. The
   * record names another device ID, or a key that the installation did not
   * hold when the device went. The key store must still hold the keys of
   * `facts`, because `facts` may be older than the end of the device.
   */
  function goneDeviceReplaced(facts: Facts): boolean {
    return (
      gone !== null &&
      facts.kind === "ready" &&
      keysUnchanged(facts) &&
      ((gone.deviceId !== null && gone.deviceId !== facts.record.deviceId) ||
        (gone.keys !== null && !gone.keys.includes(facts.record.publicKey)))
    );
  }

  /**
   * Whether a kept refusal is about the device and the key that the
   * installation still holds. A sign-in stores a new key before it asks the
   * API, or sends a key again that no record names, so none came after
   * `facts` while the key store holds their keys. A revocation names the
   * device and not the key; any other refusal needs the key that the
   * connection signed with as the current one, so not one that a sign-in
   * stored since, also when its outcome is unknown.
   */
  function keptRefusalApplies(kept: KeptRefusal, facts: Facts): boolean {
    return (
      facts.kind === "ready" &&
      facts.record.deviceId === kept.deviceId &&
      keysUnchanged(facts) &&
      (kept.code === "device_revoked" ||
        facts.keys.current.publicKey === kept.signer)
    );
  }

  /** Ends a kept refusal that the API can take back: not a revocation. */
  function forgetKeptRefusal(): void {
    if (keptRefusal?.code !== "device_revoked") {
      keptRefusal = null;
    }
  }

  function readFailed(facts: Facts | null): boolean {
    return facts?.kind === "missing" && facts.recordUnread === true;
  }

  /**
   * Whether the last read of the record or the notes failed, so that the
   * device may be as it was. A device that is gone needs neither.
   */
  function recordUnread(): boolean {
    return gone === null && readFailed(lastFacts);
  }

  function stopRecordRetry(): void {
    cancelRecordRetry?.();
    cancelRecordRetry = null;
  }

  /** Reads the files again after a wait while their last read failed. */
  function scheduleRecordRetry(): void {
    stopRecordRetry();
    if (!recordUnread()) {
      failedRecordReads = 0;
      return;
    }
    if (closed) {
      return;
    }
    const wait = retryWait(failedRecordReads);
    failedRecordReads += 1;
    cancelRecordRetry = scheduleTimer(() => {
      cancelRecordRetry = null;
      void readRecordAgain();
    }, wait);
  }

  function readRecordAgain(): Promise<void> {
    // In the key queue, so that it reads what a mint, a sign-out, or a
    // removal that runs leaves behind, which may be the record already.
    readingRecordAgain ??= exclusive(async () => {
      if (!closed && recordUnread()) {
        await settle();
      }
    }).finally(() => {
      readingRecordAgain = null;
    });
    return readingRecordAgain;
  }

  // ---- Files and keys ----------------------------------------------------

  /**
   * The marker, when it names the key that the device uses. While the record
   * names the previous key of a replacement, that key counts too: whether the
   * API holds the new one is not known. Once the record names the current
   * key, the previous one only waits for its deletion, which can fail.
   */
  async function readMarker(
    keys: DeviceKeys,
    record: DeviceRecord,
    since: number,
  ): Promise<AppliedMarker | null> {
    let marker: SignOutMarker | null;
    try {
      const read = await deps.signOutMarkers.read();
      if (read.kind === "corrupt") {
        // The person signed out, but the keys are unknown: it names every
        // key until a sign-in ends it (fail closed).
        return { publicKeys: null, reported: false };
      }
      // An unsaved one is newer than the file.
      marker = unsavedMarker ?? (read.kind === "marker" ? read.marker : null);
    } catch {
      return { publicKeys: null, reported: false };
    }
    if (marker === null) {
      return null;
    }
    const named = marker.publicKeys;
    if (
      named.includes(keys.current.publicKey) ||
      (record.publicKey === keys.previous?.publicKey &&
        named.includes(record.publicKey))
    ) {
      return marker;
    }
    // Every GitHub sign-in stores a new key: a sign-in after the sign-out
    // made the key that the record names, so the sign-out has ended.
    await dropMarker(since);
    return null;
  }

  /**
   * Deletes the marker, unless the person signed out after `since`, the
   * `signOuts` of what shows that it has ended.
   */
  function dropMarker(since = signOuts): Promise<void> {
    return changeMarker(async () => {
      if (signOuts !== since) {
        return;
      }
      unsavedMarker = null;
      try {
        await deps.signOutMarkers.delete();
      } catch {
        report("The sign-out marker could not be deleted.");
      }
    });
  }

  /** Reads the record, the keys, the marker, and the notes. */
  async function readFacts(): Promise<Facts> {
    const facts = await readFactsOnly();
    try {
      await tidyNotes(facts);
    } catch {
      if (facts.kind === "ready") {
        // The device may wait for its removal, or its pending keys for the
        // end of a wait: nothing uses the key before that is known.
        return {
          kind: "missing",
          reason: "record_unreadable",
          signedOut: facts.marker !== null,
          recordUnread: true,
          notes: "unreadable",
        };
      }
      // A key that is not loaded is not used either way, and the notes are
      // read again with the next facts.
    }
    if (facts.kind === "ready" && earlierNotesStay) {
      // The next write of the notes that succeeds reads the facts again.
      return {
        kind: "missing",
        reason: "record_unreadable",
        signedOut: facts.marker !== null,
        notes: "not_replaced",
      };
    }
    return facts;
  }

  async function readFactsOnly(): Promise<Facts> {
    const since = signOuts;
    // A sign-out that is being written counts.
    await markerChanges;
    let read;
    try {
      read = await deps.deviceRecords.read();
    } catch {
      return {
        kind: "missing",
        reason: "record_unreadable",
        recordUnread: true,
        // The device of a person who signed out is not only paused.
        signedOut: await signOutMarked(),
      };
    }
    if (read.kind !== "record") {
      if (read.kind === "corrupt") {
        let hasKey: boolean;
        try {
          hasKey = await deps.keyStore.hasKey();
        } catch (error) {
          return { kind: "missing", ...keyFailureFacts(error) };
        }
        if (hasKey) {
          // The key may still be the key of a device that the API knows.
          return { kind: "missing", reason: "record_unreadable" };
        }
      }
      if (unsavedMarker !== null || (await markerFileExists())) {
        // A marker without a record belongs to no device.
        await dropMarker(since);
      }
      return { kind: "missing", reason: "no_device" };
    }
    const record = read.record;
    let keys = deps.keyStore.keys();
    if (keys === null) {
      let hasKey: boolean;
      try {
        hasKey = await deps.keyStore.hasKey();
      } catch (error) {
        return {
          kind: "missing",
          ...keyFailureFacts(error),
          signedOut: await signOutMarked(),
        };
      }
      // Without a key file the key is lost: the next sign-in registers a new
      // device that names the record's device.
      const signedOut = await signOutMarked();
      return hasKey
        ? { kind: "key_not_loaded", record, signedOut }
        : { kind: "key_lost", record, signedOut };
    }
    if (
      keys.previous !== null &&
      keys.current.publicKey === record.publicKey &&
      signInsRunning === 0
    ) {
      // The record names the new key, and it is written only after the API
      // proved that it holds that key: the application stopped between the
      // record write and the confirmation (the same rule as the sign-in).
      // While a sign-in runs, the flow confirms it itself.
      try {
        await deps.keyStore.confirmReplacement();
      } catch {
        report("The previous device key could not be deleted.");
      }
      keys = deps.keyStore.keys();
      if (keys === null) {
        return { kind: "key_lost", record, signedOut: await signOutMarked() };
      }
    }
    const named =
      keys.current.publicKey === record.publicKey ||
      keys.previous?.publicKey === record.publicKey;
    if (!named) {
      // Not the key of the record's device: a lost key too, so the next
      // sign-in registers a new device that names the record's device.
      return { kind: "key_lost", record, signedOut: await signOutMarked() };
    }
    const marker = await readMarker(keys, record, since);
    return { kind: "ready", record, keys, marker, signOuts: since };
  }

  function keyFailureFacts(error: unknown): {
    reason: "key_store_failed";
    keyError?: DeviceKeyErrorCode;
  } {
    return isDeviceKeyError(error)
      ? { reason: "key_store_failed", keyError: error.code }
      : { reason: "key_store_failed" };
  }

  async function markerFileExists(): Promise<boolean> {
    try {
      return (await deps.signOutMarkers.read()).kind !== "none";
    } catch {
      return false;
    }
  }

  /**
   * Whether the person signed out, for facts that cannot apply the marker
   * to the keys (#195): a marker exists, in the file or in memory. A marker
   * that cannot be read counts, like a corrupt one.
   */
  async function signOutMarked(): Promise<boolean> {
    await markerChanges;
    if (unsavedMarker !== null) {
      return true;
    }
    try {
      return (await deps.signOutMarkers.read()).kind !== "none";
    } catch {
      return true;
    }
  }

  function factsFailure(facts: Exclude<Facts, ReadyFacts>): SessionFailure {
    if (facts.kind === "key_not_loaded" || facts.kind === "key_lost") {
      return failure(facts.kind);
    }
    return facts.keyError === undefined
      ? failure(facts.reason)
      : failure(facts.reason, { keyError: facts.keyError });
  }

  /** Writes the record, a second time if the first write fails. */
  async function writeRecord(record: DeviceRecord): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await deps.deviceRecords.write(record);
        return true;
      } catch {
        report("The device record could not be written.");
      }
    }
    return false;
  }

  /** Whether the key store still holds the keys that `facts` read. */
  function keysUnchanged(facts: ReadyFacts): boolean {
    const held = deps.keyStore.keys();
    return (
      held !== null &&
      held.current.publicKey === facts.keys.current.publicKey &&
      held.previous?.publicKey === facts.keys.previous?.publicKey
    );
  }

  /**
   * The record, while the installation still holds the device and the keys
   * of `facts`; otherwise why it does not.
   */
  async function recordStillHeld(
    facts: ReadyFacts,
  ): Promise<DeviceRecord | SessionFailure> {
    let read: DeviceRecordRead;
    try {
      read = await deps.deviceRecords.read();
    } catch {
      return failure("record_unreadable");
    }
    return gone === null &&
      read.kind === "record" &&
      read.record.deviceId === facts.record.deviceId &&
      keysUnchanged(facts)
      ? read.record
      : failure("no_device");
  }

  /**
   * The API verified a signature by `key`, so it holds that key: resolves a
   * pending replacement. The new key is confirmed only after the record
   * names it, so a confirmed key never sits next to a record that names the
   * previous key; if the record cannot be written, the replacement stays
   * pending. A sign-out marker that does not name the key has ended.
   *
   * The answer may arrive long after `facts` were read: the record is read
   * again, and nothing is written or changed when it is gone, names another
   * device, or the key store no longer holds these keys, for example after
   * "This is not me" deleted the record and the key meanwhile. Writing the
   * record from `facts` then would bring that account back. The same is
   * checked again right before the write, and a deletion that begins during
   * the write follows it (`recordChanges`).
   */
  async function keyHeld(
    facts: ReadyFacts,
    key: DeviceKey,
    keepBoth = false,
  ): Promise<SessionFailure | null> {
    const { keys } = facts;
    const record = await recordStillHeld(facts);
    if ("ok" in record) {
      return record;
    }
    // The API holds a key, so an earlier refusal of both keys was not about
    // them: the wait starts again at the next refusal.
    await changeNotes((notes) => ({ ...notes, keysRefused: null }));
    if (key === keys.current) {
      if (record.publicKey !== key.publicKey) {
        const notSaved = await changeRecord(async () => {
          const latest = await recordStillHeld(facts);
          if ("ok" in latest) {
            return latest;
          }
          return (await writeRecord({ ...latest, publicKey: key.publicKey }))
            ? null
            : failure("record_not_saved");
        });
        if (notSaved !== null) {
          return notSaved;
        }
      }
      if (keys.previous !== null && signInsRunning === 0) {
        try {
          await deps.keyStore.confirmReplacement();
        } catch {
          // The next read confirms it: the record names the new key.
          report("The previous device key could not be deleted.");
        }
      }
    } else if (!keepBoth) {
      try {
        // The API holds the previous key, so it never registered the new one.
        await deps.keyStore.abandonReplacement();
      } catch {
        report("The new device key could not be discarded.");
      }
    }
    if (facts.marker !== null && !markerNames(facts.marker, key)) {
      await dropMarker(facts.signOuts);
    }
    return null;
  }

  /**
   * Whether another device took the place of the one of `facts`, so that a
   * late answer that ends that one changes nothing. A new device always has
   * a new key: while the keys are the same, nothing is read, and the answer
   * applies at once. Otherwise the record names another device, or a sign-in
   * registers a new one. That sign-in stores its key before the record, and
   * keeps the key when it got no answer; until then the record is gone, or,
   * when it could not be deleted, still names the earlier device, but no key
   * that the store holds. After a renewal of the same device it names one of
   * them. A record that cannot be read does not show another device.
   */
  async function deviceReplaced(facts: ReadyFacts): Promise<boolean> {
    if (keysUnchanged(facts)) {
      return false;
    }
    let read: DeviceRecordRead;
    try {
      read = await deps.deviceRecords.read();
    } catch {
      return false;
    }
    if (read.kind === "corrupt") {
      return false;
    }
    const held = deps.keyStore.keys();
    if (read.kind === "record") {
      const { deviceId, publicKey } = read.record;
      if (deviceId !== facts.record.deviceId) {
        return true;
      }
      if (
        held?.current.publicKey === publicKey ||
        held?.previous?.publicKey === publicKey
      ) {
        return false;
      }
    }
    return signInsRunning > 0 || held !== null;
  }

  /**
   * Stops the device: publishes `revoked` or `removed` first, so the caller
   * stops local execution, then deletes the key, then the record, then the
   * sign-out marker. The record stays when the key could not be deleted.
   * The listeners of `onDeletionEnded` are told right after the record.
   */
  async function deviceGone(
    kind: "revoked" | "removed",
    deviceId: DeviceId | null,
  ): Promise<void> {
    const held = deps.keyStore.keys();
    const ended: NonNullable<typeof gone> = {
      kind,
      deviceId,
      keys:
        held === null
          ? null
          : [held.current, held.previous].flatMap((key) =>
              key === null ? [] : [key.publicKey],
            ),
    };
    gone = ended;
    forgetTokens();
    refusal = null;
    keptRefusal = null;
    accountMismatch = false;
    publish();
    try {
      await deps.keyStore.delete();
      ended.keys ??= [];
      await changeRecord(() => deps.deviceRecords.delete());
    } catch {
      report("The device key or record could not be deleted.");
    }
    for (const listener of [...deletionListeners]) {
      try {
        listener();
      } catch {
        report("A deletion listener failed.");
      }
    }
    await dropMarker();
    await setNotes(NO_SESSION_NOTES);
  }

  // ---- Access tokens -----------------------------------------------------

  /** Asks for a challenge and signs it with `key`. */
  async function tokenFor(
    key: DeviceKey,
    deviceId: DeviceId,
    origin: string,
  ): Promise<KeyAnswer> {
    const challenge = await callApi({
      fetch: deps.fetch,
      scheduleTimer,
      origin,
      route: AUTH_ROUTES.challenge,
    });
    if (challenge.kind === "error") {
      return { kind: "refused", signed: false, ...refusalOf(challenge) };
    }
    if (challenge.kind !== "ok") {
      return { kind: "failure", failure: uncertain(challenge) };
    }
    const parsedChallenge = ChallengeResponseSchema.safeParse(challenge.value);
    if (challenge.status !== 200 || !parsedChallenge.success) {
      return { kind: "failure", failure: failure("unexpected_response") };
    }
    let signature: string;
    try {
      signature = key.sign({
        purpose: "http",
        audience: origin,
        nonce: parsedChallenge.data.nonce,
        deviceId,
        challengeId: parsedChallenge.data.challengeId,
      });
    } catch (error) {
      return { kind: "failure", failure: keyStoreFailure(error) };
    }
    const minted = await callApi({
      fetch: deps.fetch,
      scheduleTimer,
      origin,
      route: AUTH_ROUTES.accessToken,
      body: {
        deviceId,
        challengeId: parsedChallenge.data.challengeId,
        signature,
      },
    });
    if (minted.kind === "error") {
      return { kind: "refused", signed: true, ...refusalOf(minted) };
    }
    if (minted.kind !== "ok") {
      return { kind: "failure", failure: uncertain(minted) };
    }
    const parsed = AccessTokenResponseSchema.safeParse(minted.value);
    if (minted.status !== 200 || !parsed.success) {
      return { kind: "failure", failure: failure("unexpected_response") };
    }
    return { kind: "token", token: parsed.data.accessToken };
  }

  /**
   * Tries `candidates` in order, each with a new challenge, and applies a
   * certain answer: a token or `sign_in_required` proves that the API holds
   * the key that signed (`keyHeld`), `device_revoked` deletes the device
   * unless another one took its place (`deviceReplaced`), and `auth_failed`
   * moves on to the next candidate. Resolves with `all_refused` when every
   * candidate got `auth_failed`. An answer that is not certain (no answer, a
   * `5xx`, an answer that is not the API's, or a refused challenge) changes
   * nothing, and neither does `auth_failed` or `sign_in_required` when the
   * key store changed meanwhile.
   */
  async function tryKeys(
    facts: ReadyFacts,
    origin: string,
    candidates: readonly DeviceKey[],
    keepBoth: boolean,
  ): Promise<MintResult | { readonly kind: "all_refused" }> {
    for (const key of candidates) {
      const startedAt = now();
      const startedAtWall = wallClock();
      const answer = await tokenFor(key, facts.record.deviceId, origin);
      if (answer.kind === "failure") {
        return answer;
      }
      if (answer.kind === "token") {
        const notHeld = await keyHeld(facts, key, keepBoth);
        if (notHeld !== null) {
          return { kind: "failure", failure: notHeld };
        }
        return {
          kind: "token",
          token: answer.token,
          validUntil:
            startedAt + ACCESS_TOKEN_LIFETIME_MS - ACCESS_TOKEN_RENEW_MARGIN_MS,
          validUntilWall:
            startedAtWall +
            ACCESS_TOKEN_LIFETIME_MS -
            ACCESS_TOKEN_RENEW_MARGIN_MS,
          marked:
            signedOutSince(facts) ||
            (facts.marker !== null && markerNames(facts.marker, key)),
        };
      }
      if (!answer.signed) {
        // The challenge was refused, for example `rate_limited`: nothing is
        // known about the key. Its `Retry-After` goes with the failure.
        return { kind: "failure", failure: refusedWithWait(answer) };
      }
      if (
        (answer.code === "auth_failed" || answer.code === "sign_in_required") &&
        !keysUnchanged(facts)
      ) {
        // The key store changed while the request was on its way, for
        // example a renewal replaced the key once its code arrived (#233).
        // The refusal is about a key that the device may no longer use, so
        // it is not applied, as `keyHeld` applies no token then.
        return { kind: "failure", failure: failure("no_device") };
      }
      switch (answer.code) {
        case "auth_failed":
          // The API does not hold this key, or this was the answer to a
          // resent copy of a request that it already answered.
          continue;
        case "device_revoked":
          if (await deviceReplaced(facts)) {
            return { kind: "failure", failure: failure("no_device") };
          }
          await deviceGone("revoked", facts.record.deviceId);
          return { kind: "failure", failure: refused("device_revoked") };
        case "sign_in_required": {
          // The signature was verified first, so the API holds this key.
          const notHeld = await keyHeld(facts, key, keepBoth);
          if (notHeld?.reason === "no_device") {
            // The device or its key changed since the check above.
            return { kind: "failure", failure: notHeld };
          }
          if (notHeld !== null) {
            report("The device needs a sign-in, and its record was not saved.");
          }
          if (
            facts.marker !== null &&
            markerNames(facts.marker, key) &&
            !facts.marker.reported
          ) {
            // The API takes this key only after a new sign-in: the sign-out
            // holds there too.
            await markReported(facts);
          }
          refusal = "sign_in_required";
          return { kind: "failure", failure: refused("sign_in_required") };
        }
        default:
          // For example `rate_limited`: nothing is known about the key. Its
          // `Retry-After` goes with the failure.
          return { kind: "failure", failure: refusedWithWait(answer) };
      }
    }
    return { kind: "all_refused" };
  }

  /**
   * Mints an access token. Without a pending replacement the key counts as
   * refused only after two rounds, each with a new challenge. With one the new
   * key is tried first and the previous key only after the new key got
   * `auth_failed`.
   * During the grace period of an uncertain sign-in, a token of the previous
   * key is used but both keys are kept. When both keys are refused, the new
   * key is tried once more. When it is refused again, the time is noted and
   * both are kept; only a round at least `LOST_KEY_WAIT_MS` and less than
   * `KEYS_REFUSED_MAX_AGE_MS` later that refuses both again, after the grace
   * period and with no key
   * authenticated in between (`keyHeld` ends the note), treats them as lost
   * (`keysLost`). A key is deleted otherwise
   * only after `device_revoked`; an answer that is not certain changes
   * nothing. Runs inside `exclusive`.
   */
  async function mint(facts: ReadyFacts, origin: string): Promise<MintResult> {
    const { keys } = facts;
    if (!replacementToResolve(facts) || keys.previous === null) {
      // The API answers `auth_failed` also for a challenge that it lost, for
      // example at a restart, and to a repeated copy of a request that it
      // already answered. So the key is tried once more at once: after a
      // refusal that counts, the device stays offline until a sign-in.
      const result = await tryKeys(
        facts,
        origin,
        [keys.current, keys.current],
        false,
      );
      if (result.kind !== "all_refused") {
        return result;
      }
      // The key is kept, and the state reports the refusal.
      refusal = "auth_failed";
      return { kind: "failure", failure: refused("auth_failed") };
    }
    const held = await loadNotes();
    const keepBoth = graceActive(facts, held);
    let result = await tryKeys(
      facts,
      origin,
      [keys.current, keys.previous],
      keepBoth,
    );
    if (result.kind === "all_refused") {
      // One `auth_failed` does not prove that the API refuses the new key, as
      // above, and the API may also have taken it between the two tries. So
      // it is tried once more at once: after a refusal that counts, nothing
      // tries again on its own until the wait has ended.
      result = await tryKeys(facts, origin, [keys.current], keepBoth);
    }
    if (result.kind !== "all_refused") {
      return result;
    }
    refusal = "auth_failed";
    // The API answers `auth_failed` also for a challenge that it lost, for
    // example in a deploy, and to a resent copy of a request that it already
    // answered, so one round proves nothing.
    const first = keysRefusedNote(facts, held);
    // Too old as soon as either clock says so; the wait ends only when both
    // say so.
    if (
      first === null ||
      noteAge("refused", first.at, "most") >= KEYS_REFUSED_MAX_AGE_MS
    ) {
      const previous = keys.previous.publicKey;
      await changeNotes((current) => ({
        ...current,
        keysRefused: {
          publicKeys: [keys.current.publicKey, previous],
          at: noteTime("refused"),
        },
      }));
      return { kind: "failure", failure: refused("auth_failed") };
    }
    if (keepBoth || noteAge("refused", first.at, "least") < LOST_KEY_WAIT_MS) {
      return { kind: "failure", failure: refused("auth_failed") };
    }
    return { kind: "failure", failure: await keysLost(facts) };
  }

  /**
   * Both keys of a pending replacement were refused in two rounds, at least
   * `LOST_KEY_WAIT_MS` apart: the installation treats them as lost (decided
   * on #94). It publishes
   * `key_lost` first, deletes both keys, and keeps the record, so that the
   * next sign-in registers a new device that names the record's device. A
   * sign-out marker stays, also one that is not corrupt, so that `key_lost`
   * still carries `signedOut` (`signOutMarked`, #204). The read after the
   * next sign-in drops a marker that names no key that the installation
   * holds (`readMarker`), and the read after "This is not me" deleted the
   * record drops it with the record.
   */
  async function keysLost(facts: ReadyFacts): Promise<SessionFailure> {
    const signedOut = await signOutMarked();
    const held = deps.keyStore.keys();
    if (
      signInsRunning > 0 ||
      held === null ||
      held.current.publicKey !== facts.keys.current.publicKey ||
      held.previous?.publicKey !== facts.keys.previous?.publicKey
    ) {
      // The keys changed meanwhile: nothing is deleted.
      refusal = "auth_failed";
      return refused("auth_failed");
    }
    forgetTokens();
    refusal = null;
    accountMismatch = false;
    lastFacts = {
      kind: "key_lost",
      record: facts.record,
      signedOut,
    };
    publish();
    try {
      await deps.keyStore.delete();
    } catch {
      report("The device keys could not be deleted.");
      refusal = "auth_failed";
      return refused("auth_failed");
    }
    return failure("key_lost");
  }

  /**
   * Why a mint for these facts does not ask the API now, or null when it
   * does. `removalAsksApi` uses the same rules.
   */
  async function mintBlocked(
    facts: ReadyFacts,
  ): Promise<SessionFailure | null> {
    const resolving = replacementToResolve(facts);
    if (resolving && signInsRunning > 0) {
      return failure("sign_in_running");
    }
    // A pending replacement is resolved also while signed out or refused,
    // because the next sign-in cannot start before it is.
    if (facts.marker !== null && !resolving) {
      return failure("signed_out");
    }
    if (refusal !== null && !resolving) {
      return refused(refusal);
    }
    if (resolving && refusal === "auth_failed") {
      // Both keys were refused: the next round runs only after the wait,
      // or after `refresh` when the person asks to try again.
      const first = keysRefusedNote(facts, await loadNotes());
      if (
        first !== null &&
        noteAge("refused", first.at, "least") < LOST_KEY_WAIT_MS
      ) {
        return refused("auth_failed");
      }
    }
    return null;
  }

  /** A new token, unless the person signed out before the caller gets it. */
  async function mintForSession(started: number): Promise<TokenResult> {
    const since = signOuts;
    const result = await mintNow(started);
    return result.ok && signOuts !== since ? failure("signed_out") : result;
  }

  async function mintNow(started: number): Promise<TokenResult> {
    try {
      const origin = originOrFailure();
      if (typeof origin !== "string") {
        return origin;
      }
      if (gone !== null) {
        return gone.kind === "revoked"
          ? refused("device_revoked")
          : failure("no_device");
      }
      const facts = await readFacts();
      if (facts.kind !== "ready") {
        return factsFailure(facts);
      }
      const blocked = await mintBlocked(facts);
      if (blocked !== null) {
        return blocked;
      }
      const result = await mint(facts, origin);
      if (result.kind === "failure") {
        return result.failure;
      }
      if (result.marked) {
        // Signed out, and the API still took the key: the token only
        // reports the sign-out.
        if ((await sendSignOut(result.token, origin)) === "reported") {
          const after = await readFacts();
          if (after.kind === "ready" && after.marker !== null) {
            await markReported(after);
          }
        }
        return failure("signed_out");
      }
      refusal = null;
      forgetKeptRefusal();
      // The token acts for the device that signed for it, the record's.
      const held: HeldToken = {
        token: result.token,
        deviceId: facts.record.deviceId,
        userId: facts.record.userId,
      };
      if (epoch === started) {
        cached = {
          ...held,
          validUntil: result.validUntil,
          validUntilWall: result.validUntilWall,
        };
      }
      return { ok: true, ...held };
    } catch {
      report("The device session failed unexpectedly.");
      return failure("key_store_failed");
    } finally {
      await settle();
    }
  }

  /**
   * A valid token: the cached one, or one new mint that concurrent callers
   * share. A mint that started before the tokens were forgotten may still
   * use the key that a sign-in replaced, so later callers do not share it:
   * their own mint runs after it.
   */
  function sessionToken(): Promise<TokenResult> {
    const token = cachedToken();
    if (token !== null) {
      return Promise.resolve({ ok: true, ...token });
    }
    if (minting !== null && minting.epoch === epoch) {
      return minting.result;
    }
    const started = epoch;
    const result = exclusive(() => mintForSession(started));
    const run = { epoch: started, result };
    minting = run;
    void result.finally(() => {
      if (minting === run) {
        minting = null;
      }
    });
    return result;
  }

  function dropToken(token: string): void {
    if (cached?.token === token) {
      cached = null;
    }
  }

  function isUnauthorized(answer: ApiAnswer): boolean {
    return answer.kind === "error" && answer.status === 401;
  }

  async function refusedWithLogin(code: ApiErrorCode): Promise<SessionFailure> {
    if (code !== "device_account_mismatch") {
      return refused(code);
    }
    accountMismatch = true;
    let login: string | undefined;
    try {
      const read = await deps.deviceRecords.read();
      login = read.kind === "record" ? read.record.login : undefined;
    } catch {
      login = undefined;
    }
    await settle();
    return login === undefined
      ? refused(code)
      : failure("refused", { code, deviceLogin: login });
  }

  /** A failure while a removal is pending: the key serves only the removal. */
  async function removalBlock(): Promise<SessionFailure | null> {
    if (lastFacts === null) {
      await settle();
    }
    let held: SessionNotes;
    try {
      held = await loadNotes();
    } catch {
      const facts = lastFacts;
      return facts === null || facts.kind === "ready"
        ? failure("record_unreadable")
        : factsFailure(facts);
    }
    return held.removal !== null && gone === null
      ? failure("removal_pending")
      : null;
  }

  async function request<T>(
    call: AuthorizedRequest<T>,
  ): Promise<SessionResult<T | null>> {
    const blocked = await removalBlock();
    return blocked ?? sendAuthorized(call, removalBlock);
  }

  /**
   * Sends `call` with a token, and once more with a new token after a `401`.
   * `blockedBeforeRetry`, when given, is asked again before that new token is
   * minted: a removal noted while the first request was on its way then
   * stops the retry, as it stops every other use of the key. The retry goes
   * only for the device and the account of the first token: when the new
   * token acts for another one, for example after "This is not me" and a
   * sign-in with another GitHub account while the first request was on its
   * way, it is not sent, and the call is refused as `unauthorized`, as the
   * `401` answered it. `blockedBeforeSend`, when given, is asked with each
   * token, before the request goes out with it, because a new token can show
   * that the request no longer applies.
   */
  async function sendAuthorized<T>(
    call: AuthorizedRequest<T>,
    blockedBeforeRetry?: () => Promise<SessionFailure | null>,
    blockedBeforeSend?: () => SessionFailure | null,
  ): Promise<SessionResult<T | null>> {
    const origin = originOrFailure();
    if (typeof origin !== "string") {
      return origin;
    }
    let path: string;
    try {
      path = routePath(call.route.path, call.params);
    } catch {
      return failure("invalid_request");
    }
    const query = new URLSearchParams(call.query).toString();
    if (query !== "") {
      path = `${path}?${query}`;
    }
    const send = (token: string): Promise<ApiAnswer> =>
      callApi({
        fetch: deps.fetch,
        scheduleTimer,
        origin,
        route: call.route,
        path,
        accessToken: token,
        ...(call.body === undefined ? {} : { body: call.body }),
        ...(call.maxAnswerBytes === undefined
          ? {}
          : { maxAnswerBytes: call.maxAnswerBytes }),
      });
    const tokenToSend = async (): Promise<TokenResult> => {
      const token = await sessionToken();
      return token.ok ? (blockedBeforeSend?.() ?? token) : token;
    };
    const first = await tokenToSend();
    if (!first.ok) {
      return first;
    }
    let answer = await send(first.token);
    if (isUnauthorized(answer)) {
      // The token ended (expired, a sign-out, a new sign-in, or a revoked
      // device): one new token, which reports the reason if it fails.
      dropToken(first.token);
      const blocked = (await blockedBeforeRetry?.()) ?? null;
      if (blocked !== null) {
        return blocked;
      }
      const second = await tokenToSend();
      if (!second.ok) {
        return second;
      }
      if (
        second.deviceId !== first.deviceId ||
        second.userId !== first.userId
      ) {
        // Another device or account signed in meanwhile: the retry would
        // act for it.
        return refused("unauthorized");
      }
      answer = await send(second.token);
      if (isUnauthorized(answer)) {
        dropToken(second.token);
        return refused("unauthorized");
      }
    }
    switch (answer.kind) {
      case "ok": {
        if (call.answer === "empty") {
          return answer.value === null
            ? succeeded(null)
            : failure("unexpected_response");
        }
        const parsed = call.answer.safeParse(answer.value);
        return parsed.success
          ? succeeded(parsed.data)
          : failure("unexpected_response");
      }
      case "error":
        return answer.retryAfterSeconds === undefined
          ? refusedWithLogin(answer.code)
          : refusedWithWait(refusalOf(answer));
      case "invalid_request":
        return failure("invalid_request");
      default:
        return uncertain(answer);
    }
  }

  // ---- Sign-out ----------------------------------------------------------

  /** Sends `POST /auth/sign-out` with `token`. */
  async function sendSignOut(
    token: string,
    origin: string,
  ): Promise<"reported" | "unauthorized" | SessionFailure> {
    const answer = await callApi({
      fetch: deps.fetch,
      scheduleTimer,
      origin,
      route: AUTH_ROUTES.signOut,
      accessToken: token,
    });
    if (answer.kind === "ok") {
      return "reported";
    }
    if (isUnauthorized(answer)) {
      return "unauthorized";
    }
    return answer.kind === "error" ? refused(answer.code) : uncertain(answer);
  }

  /** Every key that the device holds: a sign-out or a removal now names them. */
  function markedKeys(facts: ReadyFacts): string[] {
    return [
      ...new Set(
        [
          facts.keys.current.publicKey,
          facts.keys.previous?.publicKey,
          facts.record.publicKey,
        ].filter((key): key is string => key !== undefined),
      ),
    ];
  }

  /** Writes the marker; `unsavedMarker` changes only when that succeeds. */
  async function writeMarker(marker: SignOutMarker): Promise<boolean> {
    try {
      await deps.signOutMarkers.write(marker);
      unsavedMarker = null;
      return true;
    } catch {
      return false;
    }
  }

  function markReported(facts: ReadyFacts): Promise<void> {
    const marker: SignOutMarker = {
      publicKeys: facts.marker?.publicKeys ?? markedKeys(facts),
      reported: true,
    };
    return changeMarker(async () => {
      if (signedOutSince(facts)) {
        // The later sign-out may name more keys; its own report marks it.
        return;
      }
      if (!(await writeMarker(marker))) {
        // The file still says that the report is pending; the next report
        // finds the sign-out on the API and marks it again.
        report("The sign-out marker could not be written.");
        if (unsavedMarker !== null) {
          unsavedMarker = marker;
        }
      }
    });
  }

  /**
   * Writes the marker of a sign-out that has just begun, with every key that
   * the device holds, unless the file names them all already. If the first
   * write fails, a second one follows at once, before anything waits for the
   * network. A marker that cannot be written then holds in memory, and
   * `reportInQueue` tries once more. The number of tries is a default until
   * the Project Manager decides (#450).
   */
  function markSignedOut(facts: ReadyFacts): Promise<void> {
    const publicKeys = markedKeys(facts);
    const named = facts.marker?.publicKeys ?? [];
    if (
      unsavedMarker === null &&
      publicKeys.every((key) => named.includes(key))
    ) {
      return Promise.resolve();
    }
    const marker: SignOutMarker = { publicKeys, reported: false };
    return changeMarker(async () => {
      if (!(await writeMarker(marker)) && !(await writeMarker(marker))) {
        report(
          "The sign-out could not be saved; it holds until the application quits.",
        );
        unsavedMarker = marker;
      }
    });
  }

  /** Tries again to write a marker that could not be written. */
  function saveMarkerAgain(): Promise<void> {
    return changeMarker(async () => {
      if (unsavedMarker !== null && !(await writeMarker(unsavedMarker))) {
        report("The sign-out marker could not be written.");
      }
    });
  }

  /**
   * Sends the sign-out with `firstToken`, a token minted before the
   * sign-out, or else with a new token that is used for nothing else. A
   * `401` gets one new token.
   */
  async function reportSignOutNow(
    firstToken: string | null,
  ): Promise<SessionResult<"reported" | "pending">> {
    try {
      const facts = await readFacts();
      if (facts.kind !== "ready") {
        return factsFailure(facts);
      }
      if (facts.marker === null || facts.marker.reported) {
        return succeeded("reported");
      }
      const origin = originOrFailure();
      if (typeof origin !== "string") {
        return origin;
      }
      let token = firstToken;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (token === null) {
          const ready = await readFacts();
          if (ready.kind !== "ready") {
            return factsFailure(ready);
          }
          if (ready.marker === null) {
            // A sign-in after the sign-out registered the key that answered.
            return succeeded("reported");
          }
          if (replacementToResolve(ready) && signInsRunning > 0) {
            return failure("sign_in_running");
          }
          const result = await mint(ready, origin);
          if (result.kind === "failure") {
            // After `sign_in_required`, `mint` marked the sign-out reported:
            // the API takes the key only after a new sign-in.
            return result.failure.code === "sign_in_required"
              ? succeeded("reported")
              : result.failure;
          }
          if (!result.marked) {
            return succeeded("reported");
          }
          token = result.token;
        }
        const sent = await sendSignOut(token, origin);
        if (sent === "reported") {
          const after = await readFacts();
          if (after.kind === "ready" && after.marker !== null) {
            await markReported(after);
          }
          return succeeded("reported");
        }
        if (sent !== "unauthorized") {
          return sent;
        }
        // The token ended: one new token.
        token = null;
      }
      return refused("unauthorized");
    } catch {
      report("The device session failed unexpectedly.");
      return failure("key_store_failed");
    } finally {
      await settle();
    }
  }

  /**
   * Reports the sign-out after the use of the key that runs, and then tries
   * again to save a marker that is held in memory only.
   */
  function reportInQueue(
    firstToken: string | null,
  ): Promise<SessionResult<"reported" | "pending">> {
    const run = exclusive(async () => {
      const result = await reportSignOutNow(firstToken);
      await saveMarkerAgain();
      return result;
    });
    reporting = run;
    void run.finally(() => {
      if (reporting === run) {
        reporting = null;
      }
    });
    return run;
  }

  function reportSignOut(): Promise<SessionResult<"reported" | "pending">> {
    return reporting ?? reportInQueue(null);
  }

  async function signOut(): Promise<
    SessionResult<"reported" | "pending" | "not_saved">
  > {
    // Outside the key queue, so that it waits for the disk only. A use of
    // the key that runs there finds the sign-out by `signedOutSince`.
    let facts = await readFacts();
    if (facts.kind === "key_lost") {
      // A use of the key that runs there may have confirmed the new key
      // between the read of the record and that of the keys, which then do
      // not match. The record names the new key now.
      facts = await readFacts();
    }
    if (gone !== null) {
      return failure("no_device");
    }
    if (facts.kind !== "ready") {
      return factsFailure(facts);
    }
    // From now on the key is not used for anything but the report, which
    // uses a token that is still valid.
    const validToken = cachedToken()?.token ?? null;
    signOuts += 1;
    forgetTokens();
    keptRefusal = null;
    await markSignedOut(facts);
    accountMismatch = false;
    // The key is not used after a sign-out, so a pending removal ends.
    await changeNotes((held) => ({ ...held, removal: null }));
    await settle();
    const report = reportInQueue(validToken);
    if (unsavedMarker !== null) {
      // The person learns it now, not when the network has answered.
      return succeeded("not_saved");
    }
    const reported = await report;
    // The device is signed out already; the API learns it by
    // `reportSignOut`, and the state shows the pending report.
    return reported.ok || gone !== null ? reported : succeeded("pending");
  }

  // ---- Removal and the device list ---------------------------------------

  async function removeDevice(): Promise<SessionResult<"removed" | "pending">> {
    // In the key queue, so that the removal starts only after a mint or a
    // sign-out report that runs, and reads what that left behind.
    const noted = await exclusive(
      async (): Promise<ReadyFacts | SessionFailure> => {
        if (gone !== null) {
          return failure("no_device");
        }
        let facts: Facts;
        try {
          facts = await readFacts();
        } catch {
          return failure("key_store_failed");
        }
        if (facts.kind !== "ready") {
          return factsFailure(facts);
        }
        if (facts.marker !== null) {
          // The API takes no request of a signed-out device: sign in first.
          return failure("signed_out");
        }
        const removal = {
          deviceId: facts.record.deviceId,
          publicKeys: markedKeys(facts),
        };
        // Noted first, so that the removal holds across a restart.
        await changeNotes((held) => ({ ...held, removal }));
        // The API answers the removal, also for a revoked device.
        keptRefusal = null;
        await settle();
        return facts;
      },
    );
    if ("ok" in noted) {
      return noted;
    }
    // Outside the queue: the request mints its token in the queue itself.
    return attemptRemoval(noted);
  }

  async function removalAsksApi(): Promise<boolean> {
    try {
      // In the key queue, like `removeDevice`, so that it reads what a
      // mint or a sign-out report that runs left behind.
      return await exclusive(async () => {
        if (typeof originOrFailure() !== "string" || gone !== null) {
          return false;
        }
        const facts = await readFacts();
        if (facts.kind !== "ready" || facts.marker !== null) {
          return false;
        }
        // The request uses a cached token as it is, and mints one otherwise.
        return cachedToken() !== null || (await mintBlocked(facts)) === null;
      });
    } catch {
      return false;
    }
  }

  /**
   * Refusals that leave a removal pending: the API did not answer the
   * revoke itself, or it may take it later.
   */
  const REMOVAL_KEPT_CODES: readonly ApiErrorCode[] = Object.freeze([
    "auth_failed",
    "sign_in_required",
    "rate_limited",
    "unauthorized",
  ]);

  /**
   * Whether the noted removal names the current key. A sign-in after the
   * removal makes its new key the current one before it asks the API.
   */
  function removalNamesCurrentKey(): boolean {
    const removal = notes?.removal ?? null;
    const keys = deps.keyStore.keys();
    return (
      removal !== null &&
      keys !== null &&
      (removal.publicKeys === null ||
        removal.publicKeys.includes(keys.current.publicKey))
    );
  }

  /**
   * Why the revoke of a removal is not sent, or null while the removal
   * holds. A mint can find out that the API holds the key of a sign-in after
   * the removal, whose answer was lost: that sign-in has ended it. When the
   * record cannot be read for a moment, a removal that names the current key
   * holds, because no sign-in came after it. Any other one waits, because
   * only the record shows which key the API holds.
   */
  function removalEnded(): SessionFailure | null {
    const facts = lastFacts;
    if (facts !== null && facts.kind !== "ready") {
      return recordUnread() && removalNamesCurrentKey()
        ? null
        : factsFailure(facts);
    }
    return facts !== null && removalNoted(facts.record)
      ? null
      : failure("no_device");
  }

  async function attemptRemoval(
    facts: ReadyFacts,
  ): Promise<SessionResult<"removed" | "pending">> {
    const body: RevokeDeviceRequest = { reason: "removed" };
    const result = await sendAuthorized(
      {
        route: AUTH_ROUTES.revokeDevice,
        params: { deviceId: facts.record.deviceId },
        body,
        answer: "empty",
      },
      undefined,
      removalEnded,
    );
    if (result.ok) {
      // The API confirmed: only now are the key and the record deleted.
      if (!(await deviceReplaced(facts))) {
        await deviceGone("removed", facts.record.deviceId);
      }
      return succeeded("removed");
    }
    if (gone !== null) {
      // `device_revoked`: the device is gone already.
      return result;
    }
    switch (result.reason) {
      case "no_answer":
      case "server_error":
      case "unexpected_response":
        // Whether the API revoked the device is unknown: the key stays, and
        // the removal stays pending until a retry gets an answer.
        return succeeded("pending");
      case "refused":
        if (
          result.code !== undefined &&
          REMOVAL_KEPT_CODES.includes(result.code)
        ) {
          return result;
        }
        break;
      case "signed_out":
      case "no_device":
      case "key_lost":
        break;
      default:
        // For example a key that is not loaded yet: retried later.
        return result;
    }
    // The API refused the revoke, for example `conflict`: the removal ends.
    await changeNotes((held) => ({ ...held, removal: null }));
    await settle();
    return result;
  }

  async function listDevices(): Promise<SessionResult<DeviceList>> {
    const result = await request({
      route: AUTH_ROUTES.listDevices,
      maxAnswerBytes: DEVICE_LIST_MAX_ANSWER_BYTES,
      answer: DeviceListResponseSchema,
    });
    if (!result.ok) {
      return result;
    }
    return result.value === null
      ? failure("unexpected_response")
      : succeeded(
          Object.freeze({
            devices: Object.freeze(
              result.value.devices.map((device) => Object.freeze(device)),
            ),
            registrationLockedUntil: result.value.registrationLockedUntil,
          }),
        );
  }

  // ---- The account's other devices (#95, D1) -----------------------------

  /** The device ID of this installation's record, or null without one. */
  function recordDeviceId(): Promise<DeviceId | null> {
    // In the key queue, like `removeDevice`, so that it reads the record
    // that a sign-in or "This is not me" that runs leaves behind.
    return exclusive(async () => {
      try {
        const read = await deps.deviceRecords.read();
        return read.kind === "record" ? read.record.deviceId : null;
      } catch {
        return null;
      }
    });
  }

  async function revokeOtherDevice(
    deviceId: DeviceId,
    reason: RevokeDeviceRequest["reason"],
  ): Promise<SessionResult<null>> {
    const body = RevokeDeviceRequestSchema.safeParse({ reason });
    if (!body.success) {
      return failure("invalid_request");
    }
    // This path never revokes this installation's own device: a revocation
    // here would leave its key and record behind, which `removeDevice`
    // deletes after the API confirmed.
    if ((await recordDeviceId()) === deviceId) {
      return failure("invalid_request");
    }
    return request<null>({
      route: AUTH_ROUTES.revokeDevice,
      params: { deviceId },
      body: body.data,
      answer: "empty",
    });
  }

  function liftRegistrationLock(): Promise<SessionResult<null>> {
    return request<null>({
      route: AUTH_ROUTES.liftRegistrationLock,
      answer: "empty",
    });
  }

  async function replacementGraceEnd(): Promise<string | null> {
    try {
      return await exclusive(async () => {
        if (gone !== null) {
          return null;
        }
        const facts = await readFacts();
        if (facts.kind !== "ready" || !replacementToResolve(facts)) {
          return null;
        }
        const held = await loadNotes();
        const note = held.uncertainSignIn;
        if (
          note === null ||
          !graceActive(facts, held) ||
          // After a first refusal of both keys, the replacement stays
          // pending after the grace period too, until the wait for a second
          // round (`LOST_KEY_WAIT_MS`) ends, so the end of the grace period
          // is not when a new sign-in can start.
          keysRefusedNote(facts, held) !== null
        ) {
          return null;
        }
        // The grace period ends when both clocks say so (`noteAge` with
        // `least`), so what is left of it counts from the smaller age. The
        // monotonic clock counts fractions of a millisecond, so the end is
        // rounded up: never before the grace period ends.
        const left = REPLACEMENT_GRACE_MS - noteAge("grace", note.at, "least");
        return new Date(Math.ceil(wallClock() + left)).toISOString();
      });
    } catch {
      return null;
    }
  }

  async function lostKeyWaitEnd(): Promise<string | null> {
    try {
      return await exclusive(async () => {
        if (gone !== null) {
          return null;
        }
        const facts = await readFacts();
        if (facts.kind !== "ready" || !replacementToResolve(facts)) {
          return null;
        }
        const held = await loadNotes();
        const first = keysRefusedNote(facts, held);
        if (first === null) {
          return null;
        }
        // Rounds wait until the wait has ended by both clocks
        // (`mintBlocked`), and `mint` treats the keys as lost only after
        // that and after the grace period, so what is left counts from the
        // smaller ages, and the later end counts. A refusal that is too old
        // by the larger age is held back the same way; the round after it
        // starts a new wait.
        const waitLeft =
          LOST_KEY_WAIT_MS - noteAge("refused", first.at, "least");
        const grace = held.uncertainSignIn;
        const graceLeft =
          grace !== null && graceActive(facts, held)
            ? REPLACEMENT_GRACE_MS - noteAge("grace", grace.at, "least")
            : 0;
        const left = Math.max(waitLeft, graceLeft);
        // Rounded up, like the end of the grace period: never early.
        return left > 0
          ? new Date(Math.ceil(wallClock() + left)).toISOString()
          : null;
      });
    } catch {
      return null;
    }
  }

  // ---- WebSocket ---------------------------------------------------------

  async function signWebSocketChallenge(
    challenge: AuthChallengeFrame,
  ): Promise<SessionResult<AuthResponseFrame>> {
    const origin = originOrFailure();
    if (typeof origin !== "string") {
      return origin;
    }
    if (gone !== null) {
      return gone.kind === "revoked"
        ? refused("device_revoked")
        : failure("no_device");
    }
    let facts: Facts;
    try {
      facts = await readFacts();
    } catch {
      return failure("key_store_failed");
    }
    if (facts.kind !== "ready") {
      return factsFailure(facts);
    }
    if (facts.marker !== null || signedOutSince(facts)) {
      return failure("signed_out");
    }
    if (removalNoted(facts.record)) {
      return failure("removal_pending");
    }
    if (refusal !== null) {
      return refused(refusal);
    }
    if (replacementToResolve(facts)) {
      return failure("replacement_pending");
    }
    try {
      const response = webSocketAuthResponse(facts.keys.current, {
        audience: origin,
        deviceId: facts.record.deviceId,
        challenge,
      });
      connectionKey = facts.keys.current.publicKey;
      return succeeded(response);
    } catch (error) {
      return isDeviceKeyError(error)
        ? keyStoreFailure(error)
        : failure("invalid_request");
    }
  }

  // ---- Lifecycle ---------------------------------------------------------

  /**
   * Whether `authenticate` asks the API about both keys of a pending
   * replacement although a token is cached. The previous key signed that
   * token, so it says nothing about the new key. While a sign-in runs, the
   * replacement is not resolved (`mintBlocked`), so the token answers.
   */
  function replacementAskDue(): boolean {
    return (
      cachedToken() !== null &&
      lastFacts?.kind === "ready" &&
      replacementToResolve(lastFacts) &&
      signInsRunning === 0 &&
      (replacementAskedAt === null ||
        now() - replacementAskedAt >= REPLACEMENT_ASK_INTERVAL_MS)
    );
  }

  /**
   * A new mint, which tries the new key first. The cached token stays until
   * the mint has a new one, so requests neither wait for it nor share it.
   */
  function askAboutReplacement(): Promise<TokenResult> {
    replacementAskedAt = now();
    const started = epoch;
    return exclusive(() => mintForSession(started));
  }

  async function authenticate(): Promise<SessionResult<SessionAccount>> {
    const blocked = await removalBlock();
    if (blocked !== null) {
      return blocked;
    }
    const token = await (replacementAskDue()
      ? askAboutReplacement()
      : sessionToken());
    if (!token.ok) {
      return token;
    }
    const facts = lastFacts;
    return facts?.kind === "ready"
      ? succeeded(accountOf(facts.record))
      : failure("no_device");
  }

  async function refresh(): Promise<DeviceSessionState> {
    forgetTokens();
    refusal = null;
    forgetKeptRefusal();
    accountMismatch = false;
    const state = await settle();
    const facts = lastFacts;
    if (
      gone === null &&
      facts?.kind === "ready" &&
      facts.marker === null &&
      removalNoted(facts.record)
    ) {
      // A removal that the API has not confirmed yet is retried.
      await attemptRemoval(facts);
      return current;
    }
    return state;
  }

  function signInStarted(): void {
    signInsRunning += 1;
    signedInAtSignIn = current.kind === "signed_in";
    notesUnknownAtSignIn = notes === null || earlierNotesStay;
    void readRecordAgain();
  }

  async function signInFinished(
    outcome: FinishedSignIn,
  ): Promise<DeviceSessionState> {
    const since = signOuts;
    signInsRunning = Math.max(0, signInsRunning - 1);
    const wasSignedIn = signedInAtSignIn;
    const notesUnknown = notesUnknownAtSignIn;
    signedInAtSignIn = false;
    notesUnknownAtSignIn = false;
    forgetTokens();
    if (outcome.kind === "signed_in") {
      // A GitHub sign-in ends a refusal, a pending removal, and a removed or
      // revoked device. A sign-out ends by the rule that a marker naming no
      // held key has ended, so a sign-out made while this sign-in ran
      // holds; only a corrupt marker, which names every key, ends here.
      gone = null;
      refusal = null;
      keptRefusal = null;
      accountMismatch = false;
      // The record names the new key, so no note about a pending replacement
      // applies either. The notes in memory end before the file does, so the
      // device waits from here on, not only after a write that failed.
      earlierNotesStay = notesUnknown;
      await endNotes();
      earlierNotesStay &&= notesUnsaved;
      try {
        if ((await deps.signOutMarkers.read()).kind === "corrupt") {
          await dropMarker(since);
        }
      } catch {
        // An unreadable marker stays: it fails closed.
      }
    } else if (outcome.kind === "refused") {
      if (outcome.code === "device_account_mismatch") {
        // The API refused the sign-in and committed nothing, and the flow
        // kept the device's key. A device that was signed in, for example
        // one whose sign-in the person renewed in a browser that holds
        // another GitHub account, stays signed in, so that its connection,
        // workspaces, and waiting chat messages stay (the Project Manager's
        // decision of 2026-11-09 on #95); the outcome names the login. Any
        // other device, also a signed-out one (#195), moves to
        // `account_mismatch`.
        if (!wasSignedIn) {
          accountMismatch = true;
        }
      } else if (outcome.code === "device_revoked") {
        // The flow deleted the key and the record already.
        await deviceGone("revoked", null);
      }
    }
    // Any other outcome, for example `failed` with `uncertain_refusal`,
    // proves nothing: the API may still commit the sign-in. A pending
    // replacement gets its grace period from now (`tidyNotes`), and the
    // sign-out marker still names the previous key.
    return settle();
  }

  async function deviceRefused(
    code: "auth_failed" | "device_revoked" | "sign_in_required",
    deviceId: DeviceId,
  ): Promise<DeviceRefusalResult> {
    const signer = connectionKey;
    const facts = await readFacts();
    if (gone === null && readFailed(facts)) {
      // Published like every other failed read, so the record is read again
      // after a wait. When this read succeeds and the device is signed in,
      // the refusal is over: it was about an earlier key or device.
      keptRefusal = { code, deviceId, signer };
      const state = await settle();
      return {
        state,
        refusal: state.kind === "signed_in" ? "ended" : "stands",
      };
    }
    if (
      (facts.kind !== "ready" && facts.kind !== "key_not_loaded") ||
      facts.record.deviceId !== deviceId
    ) {
      // Not this installation's device: a late close of a connection of a
      // device that it no longer holds. Or the key store failed.
      return { state: current, refusal: "stands" };
    }
    const held = deps.keyStore.keys();
    if (
      code !== "device_revoked" &&
      signer !== null &&
      held !== null &&
      held.current.publicKey !== signer &&
      held.previous?.publicKey !== signer
    ) {
      // The refusal is about a key that a sign-in replaced after the
      // connection signed with it. `tryKeys` ignores a refusal as soon as
      // the key was replaced; here one of the previous key applies while the
      // device still holds that key. A revocation names the device, not the
      // key.
      return { state: current, refusal: "key_replaced" };
    }
    forgetTokens();
    if (code === "device_revoked") {
      await deviceGone("revoked", deviceId);
      return { state: await settle(), refusal: "stands" };
    }
    refusal = code;
    const state = await settle();
    return { state, refusal: refusal === null ? "ended" : "stands" };
  }

  async function deviceAccepted(
    deviceId: DeviceId,
    signInExpiresAt: string,
  ): Promise<boolean> {
    const signer = connectionKey;
    // Outside the key queue, so that nothing that waits for this waits for
    // the network. A mint that runs there never writes the record then: it
    // does so only while the record names another key than the current one.
    const written = await changeRecord(async () => {
      let read: DeviceRecordRead;
      try {
        read = await deps.deviceRecords.read();
      } catch {
        return false;
      }
      return (
        current.kind === "signed_in" &&
        signInsRunning === 0 &&
        deps.keyStore.keys()?.current.publicKey === signer &&
        read.kind === "record" &&
        read.record.publicKey === signer &&
        read.record.deviceId === deviceId &&
        // False also for a value that is not a time.
        Date.parse(signInExpiresAt) > Date.parse(read.record.signInExpiresAt) &&
        (await writeRecord({ ...read.record, signInExpiresAt }))
      );
    });
    if (written) {
      await settle();
    }
    return written;
  }

  return Object.freeze({
    state: () => current,
    onChange: (listener: (state: DeviceSessionState) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onDeletionEnded: (listener: () => void) => {
      deletionListeners.add(listener);
      return () => {
        deletionListeners.delete(listener);
      };
    },
    refresh,
    readRecordAgain,
    close: () => {
      closed = true;
      stopRecordRetry();
      if (cancelNotesRetry !== null) {
        stopNotesRetry();
        saveNotesAgain();
      }
    },
    signInStarted,
    signInFinished,
    authenticate,
    request,
    listDevices,
    revokeOtherDevice,
    liftRegistrationLock,
    signOut,
    reportSignOut,
    removeDevice,
    removalAsksApi,
    replacementGraceEnd,
    lostKeyWaitEnd,
    signWebSocketChallenge,
    deviceRefused,
    deviceAccepted,
  });
}
