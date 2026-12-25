// This device's AI provider connections (#32; #295 and the Project
// Manager's decisions of 2026-11-20 and 2026-11-23), in the main process:
// the list that the server holds for this device (`GET
// /provider-connections`, read with the account service's
// `readWorkspaceData`; the run form and the permission screen follow it),
// a status for each connection, and the two writes, registering and
// removing a connection, sent with `sendWorkspaceAction`.
//
// - Metadata to the server. A connection is its ID, its kind, its label,
//   and when it was registered. A registration sends the kind and the label
//   only; no key ever leaves the device.
// - The API key of a connection (#33, the Project Manager's decisions of
//   2026-11-25) stays on this device, in the provider key store
//   (provider-keys/store.ts), encrypted with the system's protection and
//   bound to this device's ID and the connection's ID. `saveKey` takes it
//   from the renderer once and stores it; `removeKey` deletes it. No state,
//   result, or log holds a key, and nothing here sends one anywhere.
// - The model (#30, the Project Manager's decision of 2026-11-26; #31, of
//   2026-12-18). The key of a connection whose kind needs a model is
//   stored with the model that the person chose, one of the closed list of
//   that connection's own kind (provider-keys/models.ts), in the same
//   encrypted payload; `saveKey` refuses such a key without one, a key of
//   a kind that needs none with one, and a model of another kind
//   (`invalid_model`). `setModel` changes the model of a stored key
//   without the key, to a model of that connection's own kind. There is no
//   default model. The state holds each connection's model, which is not
//   secret.
// - Key actions. One at a time, and none while a registration or a removal
//   runs, including the removal's deletion of the key file: such a key
//   action is refused as `busy` and never reaches the store. A key action
//   is accepted only for a connection of the list held now that no
//   confirmed removal named (`not_listed`), so that no key is stored for a
//   connection that the server removed while the list still shows it.
// - A key stored while the device signs out stays: it is bound to this
//   device's ID, which the next sign-in opens again, and every enforcement
//   check is denied while signed out (D4). A key stored while the device
//   changes, or while its device key is deleted (the device was removed or
//   revoked, "This is not me", a lost key), is deleted again, because no
//   later device can open it.
// - Status. The status of each connection is computed here from a closed
//   list (`providerConnectionStatus`), from two things: what the key file
//   on this device holds, and what the provider answered the last time the
//   person checked the key. `unknown` while this device is offline or the
//   last list read failed; `credential_missing` when there is no key file
//   or it is damaged or bound elsewhere; `model_missing` for a connection
//   whose kind needs a model and whose key decrypts without a model of
//   that kind's own closed list (#30, #31); and otherwise what the last
//   check said: `not_checked`, `accepted`, `key_refused`,
//   `billing_problem`, `model_refused`, or `check_failed`. The key file of
//   each listed connection is checked after the first list read that lists
//   it, and again after its key was stored or removed. A check that failed
//   for a reason that may pass is made again with the next list read, but
//   only once when the system may have been asked to decrypt the key,
//   because that can bring up a system prompt that the person refused
//   (`DECRYPTION_RECHECKS`). The check reads this device only and calls no
//   provider.
// - Checking a key against the provider (the Project Manager's decision of
//   2026-12-22). `checkConnection` sends one request to the provider with
//   the connection's own key, through the provider's adapter
//   (key-check.ts, <kind>-check.ts), and records its verdict. It is the
//   connection owner's own device-local setup action, not a `provider.use`
//   action: `provider.use` governs an agent's use of a connection for a run
//   (checked before `queued -> running`, D13, and again before every
//   request of a run), and a person testing their own key on their own
//   device is not an agent run. It therefore asks the permission
//   enforcement point nothing and needs no capability and no grant. One
//   check runs at a time, and none while a key action, a registration, or a
//   removal runs (`busy`). The verdict is kept in the data folder
//   (check-store.ts) with the model that was checked, so that it survives a
//   restart; storing or removing a key drops it, and choosing another model
//   makes it no longer apply, because the provider answered for the model
//   that was sent. A key is replaced only after the verdict of the one
//   before it was taken out of the file, so that a stop in between never
//   leaves it for the new key; a write that failed holds no key back and is
//   tried again.
// - Removal. A connection's key file is deleted only after the server
//   confirmed its removal: with the `ok` of the removal, or, when that
//   answer was lost or the file could not be deleted, with a list read that
//   no longer holds the connection (`removeUnlistedKeys`). Every other
//   answer keeps it. From the `ok` on, every key action for the connection
//   is refused as `not_listed`, also while the list read after it waits.
// - Reads. The list loads once a device is signed in with a ready key, and
//   again when the device or the account changes, when the connection
//   reaches `connected`, and after every write that may have reached the
//   API, whatever its answer. A read waits for a sign-in that runs; at the
//   end of a sign-in the list is read only when a read waited for it: the
//   device changed, or a trigger came during the sign-in. One read runs at
//   a time: a read asked for while one is on its way drops that answer and
//   reads again. A `connected` asks for none while one is on its way,
//   because the status of each connection follows the connection when the
//   state is built. A failed read is retried with the workspace service's
//   backoff while connected; after `rate_limited`, also as the answer of a
//   dropped read, nothing reads until its wait ended. A read that the
//   account service held back (`heldBack`), or whose answer an account
//   action overtook (`overtaken`), waits for `onReadsResumed`.
//   Until the first read succeeded, no list is held, which is not the same
//   as a connection that is not listed: a run that needs a key meanwhile
//   waits for the list (`listKnown`).
// - Writes. One at a time: a second registration or removal while the
//   first waits is refused as `busy` and never sent. A removal is accepted
//   only for a connection of the list held now (`not_listed`). Every write
//   failure maps to a fixed refusal, with the wait of `too_soon` and
//   `rate_limited`. After a removal that may have reached the API, the
//   grant store reads its records again (`ownGrantAnswered`), because the
//   server revokes the connection's `provider.use` grants with it and their
//   events may be lost.
// - A sign-out, another account, or another device drops the list and the
//   answers on their way.
//
// The state holds no device ID, user ID, token, or key. The logs are fixed
// text with a failure code at most, never a label, an ID, or a key.
import {
  type ProviderConnection,
  type ProviderConnectionId,
  ProviderConnectionIdSchema,
  type ProviderConnectionListResponse,
  RegisterProviderConnectionRequestSchema,
  type RegisterProviderConnectionResponse,
} from "@mymandev/protocol";
import type {
  AccountStatus,
  CheckProviderConnectionResult,
  ProviderConnectionStatusView,
  RegisterProviderConnectionRefusal,
  RegisterProviderConnectionResult,
  RemoveProviderConnectionRefusal,
  RemoveProviderConnectionResult,
  RemoveProviderKeyResult,
  SaveProviderKeyRefusal,
  SaveProviderKeyResult,
  SetProviderModelRefusal,
  SetProviderModelResult,
} from "../../shared/ipc-contract.ts";
import type { AccountService } from "../account.ts";
import {
  type WorkspaceActionFailure,
  type WorkspaceActionResult,
  workspaceActionMayHaveSent,
} from "../api-actions.ts";
import type {
  WorkspaceReadFailure,
  WorkspaceReadResult,
} from "../api-reads.ts";
import type { ConnectionClient } from "../connection/client.ts";
import { isHeldBack } from "../held-back-reads.ts";
import { heldDevice, signedInDevice } from "../held-device.ts";
import type { GrantStoreService } from "../permissions/grant-store.ts";
import { isProviderKeyError } from "../provider-keys/errors.ts";
import { isProviderKeyShape } from "../provider-keys/key-file.ts";
import {
  kindNeedsModel,
  modelFitsKind,
  type ProviderModel,
} from "../provider-keys/models.ts";
import type { ProviderKeyStore } from "../provider-keys/store.ts";
import { linkWriteRetryDelayMs } from "../repository-links/service.ts";
import type { ScheduleTimer } from "../runtime.ts";
import {
  RATE_LIMITED_RETRY_MS,
  workspaceRetryDelayMs,
} from "../workspace/service.ts";
import type { ProviderCheckEntry, ProviderCheckStore } from "./check-store.ts";
import {
  type CheckProviderKey,
  PROVIDER_KEY_CHECK_ABORTED,
  type ProviderCheckVerdict,
  type ProviderKeyCheckAnswer,
  type ProviderKeyCheckRefusal,
} from "./key-check.ts";

/**
 * The longest wait for the first list of this device's connections
 * (`listKnown`): the pause after a read that the server answered with
 * `rate_limited`, and the 30 seconds that the request after it may take
 * (`API_REQUEST_TIMEOUT_MS`). A default until the Project Manager decides
 * (#450).
 */
export const PROVIDER_LIST_WAIT_MS = RATE_LIMITED_RETRY_MS + 30_000;

/**
 * The status of one connection; see `PROVIDER_CONNECTION_STATUSES` of the
 * contract.
 */
export type ProviderConnectionStatus = ProviderConnectionStatusView;

/**
 * What the last check of a connection's key on this device found: `ready`
 * (a key file exists and decrypts for this device and this connection),
 * `missing` (no usable key: no file, a damaged one, or one bound to another
 * device or connection), or `unknown` (not checked yet, or the check
 * failed otherwise, for example when the system could not decrypt it).
 */
export type ProviderKeyState = "ready" | "missing" | "unknown";

/** What the main process knows of a connection, the input of its status. */
export interface ProviderConnectionFacts {
  /**
   * The server listed the connection in the last read, that read
   * succeeded, and this device is connected.
   */
  readonly listCurrent: boolean;
  /** What the last check of the connection's key file found. */
  readonly key: ProviderKeyState;
  /**
   * The connection's kind needs a model (`kindNeedsModel`: a Claude or a
   * Codex connection) and the key was stored without one of that kind's
   * own closed list (#30, #31). Read only for a `ready` key.
   */
  readonly modelMissing: boolean;
  /**
   * The verdict of the last check of the key against the provider that
   * still applies (the same model was checked), or null: never checked,
   * checked with another model, or the key was stored or removed since.
   * Read only for a `ready` key with the model it needs.
   */
  readonly check: ProviderCheckVerdict | null;
}

/**
 * The status of a connection from its facts, from a closed list (#32, #33,
 * #30). Every case is one that the person acts on differently, and no two
 * cases are the same thing said twice:
 *
 * - `unknown`: the list is not current, so nothing is claimed. The person
 *   waits for this device to be online or for the list to load; no button
 *   of this connection would do anything.
 * - `credential_missing`: no usable key on this device. The person enters
 *   a key here.
 * - `model_missing`: a key is stored, but no model of the connection's own
 *   kind is chosen for it. The person chooses one here, and enters no key.
 * - `not_checked`: a key is stored with its model, and no check of it
 *   against the provider applies. The person presses "Check". It is
 *   separate from `check_failed` although the next step is the same
 *   press, because nothing was ever learned here: a person who sees it
 *   again after pressing learns that the button did nothing, where a
 *   person who sees `check_failed` again learns that the provider cannot
 *   be reached. Merging the two would make "never checked" and "the
 *   provider could not be reached" one word.
 * - `accepted`: the provider answered the last check with this key and this
 *   model: it accepts the key and offers it that model. Billing and spend
 *   limits are not part of the check; the provider checks them when an
 *   agent runs.
 * - `key_refused`: the provider refused the key itself, or refuses to let
 *   it do this. The person replaces the key here, or gives it the right to
 *   use the API at the provider.
 * - `billing_problem`: the provider took the key and refused the request
 *   for the key's organization (billing, a spend limit, an organization on
 *   hold); a check answers it only when the provider answers the check's
 *   own request with one of those codes. The person fixes
 *   that at the provider; replacing the key here would change nothing. It
 *   is the opposite action to `key_refused` on this very screen, which is
 *   why it is not one case with it.
 * - `model_refused`: the provider does not offer the chosen model to this
 *   key. The person chooses another model here. It is separate from
 *   `model_missing` although both open the same select, because there a
 *   model was never chosen and nothing was asked of the provider, while
 *   here the chosen one must be exchanged for a different one: choosing
 *   the same again would change nothing. Merging them would also let a
 *   provider's verdict wear the name of a condition that this device
 *   decides alone.
 * - `check_failed`: the last check could not be completed, and says
 *   nothing about the key. The person tries again, now or later.
 *
 * It asks no permission: it is the person's own device describing itself
 * and what the provider last answered them.
 */
export function providerConnectionStatus(
  facts: ProviderConnectionFacts,
): ProviderConnectionStatus {
  if (!facts.listCurrent) {
    return "unknown";
  }
  switch (facts.key) {
    case "missing":
      return "credential_missing";
    case "unknown":
      return "unknown";
    case "ready":
      break;
  }
  if (facts.modelMissing) {
    return "model_missing";
  }
  switch (facts.check) {
    case null:
      return "not_checked";
    case "accepted":
      return "accepted";
    case "key_refused":
      return "key_refused";
    case "billing_problem":
      return "billing_problem";
    case "model_refused":
      return "model_refused";
    case "failed":
      return "check_failed";
  }
}

/**
 * The key state after a check that failed: `missing` for a file that can
 * never open here (`corrupt`, `bound_elsewhere`), so the person is asked
 * for a key, and `unknown` for everything else, which may pass later (the
 * system could not decrypt it, the folder or the file could not be read, or
 * a newer version wrote it).
 */
export function providerKeyStateAfterFailure(error: unknown): ProviderKeyState {
  return isProviderKeyError(error, "corrupt") ||
    isProviderKeyError(error, "bound_elsewhere")
    ? "missing"
    : "unknown";
}

/**
 * How often list reads repeat a check that failed when the system may have
 * been asked to decrypt the key. A system that asks the person first gives
 * `unreadable` when they refuse, so a repetition with every list read would
 * ask them again at every reconnect. A default until the Project Manager
 * decides (#450).
 */
const DECRYPTION_RECHECKS = 1;

/**
 * Whether a check failed because the folder or the file could not be read,
 * so that the system was not asked to decrypt the key.
 */
function folderOrFileUnread(error: unknown): boolean {
  return (
    isProviderKeyError(error, "folder_unavailable") ||
    isProviderKeyError(error, "read_failed")
  );
}

/** The fixed code of a key store failure for a log line, never a value. */
function failureCode(error: unknown): string {
  return isProviderKeyError(error) ? error.code : "unexpected";
}

/**
 * - `signed_out`: no signed-in device with a ready key; the list is empty.
 * - `loading`: the list has not loaded yet for this device.
 * - `ready`: it loaded. It stays `ready` during later reads.
 * - `unavailable`: the last read failed; `problem` holds the failure until
 *   a read succeeds. What was read before stays, each connection `unknown`.
 */
export type ProviderConnectionListStatus =
  "signed_out" | "loading" | "ready" | "unavailable";

/** A connection of this device with its status. Every value is frozen. */
export interface ProviderConnectionEntry {
  readonly id: ProviderConnection["id"];
  readonly kind: ProviderConnection["kind"];
  readonly label: string;
  readonly createdAt: string;
  readonly status: ProviderConnectionStatus;
  /**
   * The model stored with the connection's key, when it is one of the
   * closed list of the connection's own kind and the key decrypted at the
   * last check; null otherwise, a model of another kind included, and
   * always for a kind that has no model to choose.
   */
  readonly model: ProviderModel | null;
  /**
   * When the last check against the provider that still applies answered,
   * ISO 8601 in UTC; null whenever the status is not one that a check
   * decided, so that no time is shown beside a verdict that no longer
   * holds.
   */
  readonly checkedAt: string | null;
}

/** The service's state. Every value is frozen. */
export interface ProviderConnectionsState {
  /** Grows by one with every change. */
  readonly revision: number;
  readonly status: ProviderConnectionListStatus;
  /** Only with `unavailable`. */
  readonly problem?: WorkspaceReadFailure;
  /** The server's list, in its order: the oldest first. */
  readonly connections: readonly ProviderConnectionEntry[];
}

/** The part of the account service that the service uses. */
export type ProviderConnectionAccount = Pick<
  AccountService,
  | "status"
  | "onStatusChange"
  | "readWorkspaceData"
  | "onReadsResumed"
  | "sendWorkspaceAction"
>;

/** The part of the connection client that the service uses; no way to send. */
export type ProviderConnectionConnection = Pick<
  ConnectionClient,
  "status" | "onStatusChange"
>;

/** The part of the provider key store that the service uses; no way to read a key. */
export type ProviderConnectionKeys = Pick<
  ProviderKeyStore,
  "save" | "setModel" | "check" | "remove" | "removeUnlisted"
>;

export interface ProviderConnectionServiceOptions {
  readonly account: ProviderConnectionAccount;
  readonly connection: ProviderConnectionConnection;
  /**
   * The provider key store (#33). Without it, as in tests of the list
   * alone, every listed connection is `credential_missing`, and storing or
   * removing a key is refused as `failed`.
   */
  readonly keys?: ProviderConnectionKeys;
  /**
   * The check of a key against its provider, by kind
   * (`createProviderKeyCheckRegistry`). Without it, `checkConnection` is
   * refused as `failed` and no connection is ever checked, as in tests of
   * the list alone.
   */
  readonly check?: CheckProviderKey;
  /**
   * The verdicts of the last checks, kept in the data folder
   * (check-store.ts). Without it, a verdict lasts only as long as this
   * process; nothing else changes.
   */
  readonly checks?: ProviderCheckStore;
  /**
   * The grant store, told after a removal that may have reached the API,
   * which revokes the connection's `provider.use` grants. Optional for
   * tests.
   */
  readonly grants?: Pick<GrantStoreService, "ownGrantAnswered">;
  /** Defaults to `setTimeout`. */
  readonly scheduleTimer?: ScheduleTimer;
  /** A monotonic clock in milliseconds; defaults to `performance.now`. */
  readonly now?: () => number;
  /**
   * The wall clock, for the time of a check; defaults to `Date`. Only a
   * check's own time is read from it.
   */
  readonly clock?: () => Date;
  /**
   * Receives fixed messages with a failure code at most, never a label or
   * an ID. An error that it throws is ignored.
   */
  readonly log?: (message: string) => void;
}

export interface ProviderConnectionService {
  /** The current state. */
  readonly state: () => ProviderConnectionsState;
  /** Calls `listener` after every change. The result removes the listener. */
  readonly onChange: (
    listener: (state: ProviderConnectionsState) => void,
  ) => () => void;
  /**
   * Registers a connection of this device with its kind and label, checked
   * with the protocol's request schema first. Never rejects.
   */
  readonly register: (
    kind: string,
    label: string,
  ) => Promise<RegisterProviderConnectionResult>;
  /**
   * Removes a connection of the list held now by its ID, and deletes its
   * key file once the server confirmed the removal. Never rejects.
   */
  readonly remove: (
    providerConnectionId: string,
  ) => Promise<RemoveProviderConnectionResult>;
  /**
   * Stores the API key of a connection of the list held now, bound to this
   * device and that connection, over any key stored before. The key is
   * checked for its shape only and never returned, kept, or logged. Refused
   * as `busy` while another key action, a registration, or a removal runs,
   * and as `not_listed` after the server confirmed the connection's
   * removal. A sign-out meanwhile keeps the stored key (`ok`); another
   * device or a deleted device key deletes it again (`not_signed_in`).
   * `model` is required for a kind that has one to choose, and must be a
   * model of that kind's own closed list; it must be null for a kind that
   * has none. A model of another kind is refused (`invalid_model`). It is
   * stored with the key. The verdict of the key before it is dropped first,
   * and stays dropped when the new key could not be stored. Never rejects.
   */
  readonly saveKey: (
    providerConnectionId: string,
    key: string,
    model: string | null,
  ) => Promise<SaveProviderKeyResult>;
  /**
   * Changes the model stored with the key of a connection of the list held
   * now, without the key (#30, #31). Refused as `saveKey` is, as
   * `invalid_model` for a model outside the closed list of the connection's
   * own kind (a model of another kind included) or for a kind with no model
   * to choose, and as `credential_missing` when no usable key is stored.
   * Never rejects.
   */
  readonly setModel: (
    providerConnectionId: string,
    model: string,
  ) => Promise<SetProviderModelResult>;
  /**
   * Deletes the stored key of a connection of the list held now; `ok` also
   * when none was stored. Refused as `saveKey` is. Never rejects.
   */
  readonly removeKey: (
    providerConnectionId: string,
  ) => Promise<RemoveProviderKeyResult>;
  /**
   * Checks the stored key of a connection of the list held now against its
   * provider: one request through that provider's adapter, with the key and
   * the model that are stored here, and records what it answered
   * (`accepted`, `key_refused`, `billing_problem`, `model_refused`, or
   * `failed`). It is the person's own setup action on their own device, not
   * a `provider.use` action, and asks for no capability and no grant.
   * Refused as `busy` while another check, a key action, a registration, or
   * a removal runs, as `not_listed` for a connection that the list does not
   * hold or whose removal the server confirmed, and with the reason of the
   * credential it could not read (`credential_missing`, `model_missing`,
   * `unreadable`) or `unsupported` for a kind with no adapter. A check that
   * a close, a device change, or the connection's removal ended answers
   * `failed` and records nothing. Never rejects, and never returns a key or
   * the provider's own text.
   */
  readonly checkConnection: (
    providerConnectionId: string,
  ) => Promise<CheckProviderConnectionResult>;
  /**
   * The kind of a connection of the list held now, or null: for an ID that
   * the list does not hold, for a connection whose removal the server
   * confirmed (its key file may remain when its deletion failed), while no
   * device is signed in, and after `close`. It reads nothing and never
   * throws. The Claude credential loader (credential.ts) asks it before it
   * opens a key, so that a run only ever reads the key of a listed Claude
   * connection. It is null for every ID until the first list was read, too:
   * `listKnown` tells the two apart.
   */
  readonly connectionKind: (
    providerConnectionId: string,
  ) => ProviderConnection["kind"] | null;
  /**
   * Answers true once a list of the connections of the device signed in now
   * is held: at once when it is held already, also after a later read
   * failed, otherwise when the first read succeeds. It answers false when
   * none came within `PROVIDER_LIST_WAIT_MS`, and at once when the device
   * signs out or changes, when none is signed in, and after `close`. It
   * asks for no read: the list is read again by itself. Never rejects.
   */
  readonly listKnown: () => Promise<boolean>;
  /** Stops listening and cancels the retry, for the quit. */
  readonly close: () => void;
}

/**
 * Each failure of a write and what a registration answers: every code of
 * `PROVIDER_CONNECTION_ROUTE_ERRORS.registerProviderConnection` beyond the
 * common ones has its own refusal; `bad_request` is `failed`,
 * `unauthorized` `not_signed_in`, and `internal_error` `unknown`, as for
 * every write.
 */
const REGISTER_OUTCOMES = {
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
} satisfies Record<
  WorkspaceActionFailure,
  RegisterProviderConnectionRefusal | "unknown"
>;
Object.freeze(REGISTER_OUTCOMES);

/**
 * Each failure of a write and what a removal answers, after
 * `PROVIDER_CONNECTION_ROUTE_ERRORS.removeProviderConnection`.
 */
const REMOVE_OUTCOMES = {
  ...REGISTER_OUTCOMES,
  not_found: "not_found",
  conflict: "conflict",
  provider_connection_limit: "failed",
} satisfies Record<
  WorkspaceActionFailure,
  RemoveProviderConnectionRefusal | "unknown"
>;
Object.freeze(REMOVE_OUTCOMES);

/**
 * The device states in which this installation's device key is deleted or
 * replaced (see `DEVICE_STATES` of the contract): no usable device, a lost
 * key, a removal that the API confirmed, and a revocation. A plain sign-out
 * (`signed_out`, `sign_out_report_pending`) keeps the key.
 */
const DEVICE_KEY_ENDED_STATES: ReadonlySet<AccountStatus["device"]> = new Set([
  "no_device",
  "key_lost",
  "removed",
  "revoked",
]);

/**
 * What the last check of a connection's key found, and the model stored
 * with it when that is one of the closed list of the connection's own
 * kind. Never the key.
 */
interface KeyFacts {
  readonly state: ProviderKeyState;
  readonly model: ProviderModel | null;
  /**
   * The checks of the stored key in a row, up to the last one, that failed
   * when the system may have been asked to decrypt it.
   */
  readonly decryptionFailures: number;
}

const UNCHECKED: KeyFacts = Object.freeze({
  state: "unknown",
  model: null,
  decryptionFailures: 0,
});
const NO_KEY: KeyFacts = Object.freeze({
  state: "missing",
  model: null,
  decryptionFailures: 0,
});

/**
 * The refusals of a check adapter that say what the key file holds now:
 * the service reads that file again after one, so that the status follows
 * the file instead of what it last read.
 */
const STALE_KEY_REFUSALS: ReadonlySet<ProviderKeyCheckRefusal> = new Set([
  "credential_missing",
  "model_missing",
  "unreadable",
]);

const UNKNOWN = Object.freeze({ outcome: "unknown" } as const);
const OK = Object.freeze({ outcome: "ok" } as const);
const NO_CONNECTIONS: readonly ProviderConnectionEntry[] = Object.freeze([]);

type Refused<R extends string> = {
  readonly outcome: "refused";
  readonly reason: R;
  readonly retryAfterMs: number | null;
};

function refused<R extends string>(
  reason: R,
  retryAfterMs: number | null = null,
): Refused<R> {
  return Object.freeze({ outcome: "refused", reason, retryAfterMs });
}

/** The result of a failed write, with its wait for `too_soon` and `rate_limited`. */
function failedResult<R extends string>(
  outcomes: Readonly<Record<WorkspaceActionFailure, R | "unknown">>,
  result: Extract<WorkspaceActionResult<unknown>, { ok: false }>,
): Refused<R> | typeof UNKNOWN {
  const outcome = outcomes[result.reason];
  if (outcome === "unknown") {
    return UNKNOWN;
  }
  return "retryAfterMs" in result
    ? refused(outcome, result.retryAfterMs)
    : refused(outcome);
}

function scheduleWithSetTimeout(
  callback: () => void,
  delayMs: number,
): () => void {
  const handle = setTimeout(callback, delayMs);
  return () => clearTimeout(handle);
}

export function createProviderConnectionService(
  options: ProviderConnectionServiceOptions,
): ProviderConnectionService {
  const { account, check, checks, connection, grants, keys } = options;
  const schedule = options.scheduleTimer ?? scheduleWithSetTimeout;
  const now = options.now ?? (() => performance.now());
  const clock = options.clock ?? (() => new Date());

  function log(message: string): void {
    try {
      options.log?.(message);
    } catch {
      // A failing log changes nothing.
    }
  }

  let closed = false;
  /** The signed-in device, only compared; it never reaches the state or a log. */
  let device: string | null = null;
  /** Changes with every reset, so that an answer for an earlier device is dropped. */
  let epoch = 0;
  let connected = false;
  /** A sign-in runs: reads answer `unavailable` meanwhile, so a read waits. */
  let signInRunning = false;
  /** A read waits for the sign-in that runs to end. */
  let readWaiting = false;
  /** A read was held back by the account service and waits for `onReadsResumed`. */
  let heldBack = false;
  /** Reads went on (`onReadsResumed`) since the last read was sent. */
  let resumed = false;

  let list: readonly ProviderConnection[] | null = null;
  let problem: WorkspaceReadFailure | null = null;
  let inFlight = false;
  /** A read was asked for while one was on its way: its answer is dropped. */
  let again = false;
  /** The failed reads in a row, for the backoff. */
  let attempt = 0;
  let cancelRetry: (() => void) | null = null;
  /** When the wait after `rate_limited` ends, on the monotonic clock, or null. */
  let rateLimitedUntil: number | null = null;
  /** A write is waiting for its answer. */
  let writing = false;
  /** A removal runs, from its write to the end of its key deletion. */
  let removing = false;
  /** A key action (`saveKey`, `removeKey`) runs. */
  let keyAction = false;
  /**
   * The connections whose removal the server confirmed: no key action names
   * them, also while the list still holds them. A reset keeps them, so that
   * a `saveKey` that waits while the person signs out stores no key for one
   * of them; the server never gives an ID again.
   */
  const removedConnections = new Set<string>();
  /** Ends each wait for the first list (`listKnown`) with its answer. */
  const listWaits = new Set<(known: boolean) => void>();
  /** The last signed-in device, kept across a sign-out; only compared. */
  let lastDevice: string | null = null;
  /**
   * Grows whenever the signed-in device changes to another one, or the
   * device key ends (`DEVICE_KEY_ENDED_STATES`); a plain sign-out keeps it.
   */
  let deviceGeneration = 0;
  /** What the last check of each listed connection's key file found. */
  const keyStates = new Map<string, KeyFacts>();
  /** The token of the check of each connection on its way; a newer one wins. */
  const keyChecks = new Map<string, number>();
  let lastKeyCheck = 0;
  /**
   * The verdict of the last check against the provider of each connection,
   * by connection ID, as the data folder holds them. A verdict is kept
   * across a sign-out: it belongs to the key of a connection, which stays.
   * A connection belongs to one device, so a record of a connection that
   * this device's list does not hold is never read, and the next list read
   * drops it.
   */
  const checkRecords = new Map<string, ProviderCheckEntry>();
  /**
   * The checks on their way, by connection ID: a close and a reset abort
   * all of them, the removal of a connection only its own.
   */
  const runningChecks = new Map<string, AbortController>();
  /**
   * A write of the check file runs; `checksDirty` asks for another, and
   * stays set after a failed one until a write succeeds.
   */
  let writingChecks = false;
  let checksDirty = false;
  /** Ends with the writes on their way, or with the last ones. Never rejects. */
  let checkWrites: Promise<void> = Promise.resolve();
  /** The failed writes in a row, for the backoff. */
  let checkWriteAttempt = 0;
  let cancelCheckWriteRetry: (() => void) | null = null;
  /**
   * The first read of the check file answered, or failed. No write starts
   * before it: the read deletes the temporary files that a stopped write
   * left, and must not delete the one of a write on its way.
   */
  let checksLoaded = false;
  /**
   * That read failed and nothing was written since: the file may hold a
   * verdict that `checkRecords` does not.
   */
  let checksUnread = false;

  let revision = 0;
  let dirty = false;
  let current = buildState();
  const listeners = new Set<(state: ProviderConnectionsState) => void>();

  function buildState(): ProviderConnectionsState {
    if (device === null) {
      return Object.freeze({
        revision,
        status: "signed_out",
        connections: NO_CONNECTIONS,
      });
    }
    const listCurrent = problem === null && connected;
    const connections =
      list === null
        ? NO_CONNECTIONS
        : Object.freeze(
            list.map((item) => {
              const facts =
                keys === undefined
                  ? NO_KEY
                  : (keyStates.get(item.id) ?? UNCHECKED);
              const needsModel = kindNeedsModel(item.kind);
              // Only a model of this connection's own kind is its model: a
              // model of the other kind, or any model where the kind needs
              // none, counts as none, so the person chooses again. The row
              // is built from the kind the list holds now, which makes this
              // the backstop of the key check's own gate (`checkKey`): the
              // two are deliberately redundant, so whoever deletes one
              // deletes the redundancy, not a duplicate.
              const model = modelFits(item.kind, facts.model)
                ? facts.model
                : null;
              // The provider answered for the key and the model that were
              // sent: a verdict holds only while that model is still the
              // one stored here, and storing or removing a key drops the
              // record, so no verdict ever describes another key.
              const record = checkRecords.get(item.id);
              const modelMissing = needsModel && model === null;
              const verdict =
                listCurrent &&
                facts.state === "ready" &&
                !modelMissing &&
                record !== undefined &&
                record.model === model
                  ? record.verdict
                  : null;
              return Object.freeze({
                id: item.id,
                kind: item.kind,
                label: item.label,
                createdAt: item.createdAt,
                status: providerConnectionStatus({
                  listCurrent,
                  key: facts.state,
                  modelMissing,
                  check: verdict,
                }),
                model,
                checkedAt: verdict === null ? null : (record?.at ?? null),
              });
            }),
          );
    if (problem !== null) {
      return Object.freeze({
        revision,
        status: "unavailable",
        problem,
        connections,
      });
    }
    return Object.freeze({
      revision,
      status: list === null ? "loading" : "ready",
      connections,
    });
  }

  function touch(): void {
    dirty = true;
  }

  function flush(): void {
    if (!dirty || closed) {
      return;
    }
    dirty = false;
    revision += 1;
    const state = buildState();
    current = state;
    for (const listener of [...listeners]) {
      // A listener that changed the state again has notified everyone of
      // the newer state already.
      if (current !== state) {
        return;
      }
      try {
        listener(state);
      } catch {
        log("A provider connection state listener failed.");
      }
    }
  }

  /** Runs one entry point and then publishes what it changed. */
  function run<T>(action: () => T): T {
    try {
      return action();
    } finally {
      flush();
    }
  }

  function stopRetry(): void {
    cancelRetry?.();
    cancelRetry = null;
  }

  /** Ends every check on its way; their answers are then dropped. */
  function abortChecks(): void {
    for (const controller of [...runningChecks.values()]) {
      controller.abort();
    }
  }

  /** Ends the check of one connection on its way, if one is. */
  function abortCheck(id: string): void {
    runningChecks.get(id)?.abort();
  }

  /**
   * Writes the verdicts to the data folder, one write at a time; a change
   * while one runs writes again after it. A failure is logged with fixed
   * text and changes nothing that is shown: the verdicts stay in memory
   * until the process ends. A failed write is tried again with the next
   * change, and with the backoff of a failed write of the repository links
   * (default until the Project Manager decides, #450), so that the file
   * does not keep a verdict that was dropped. No write starts before the
   * first read of the file answered (`checksLoaded`); a change made
   * meanwhile is written then.
   *
   * A close does not stop the writes, as the seen claims' writes are not
   * stopped (claims/service.ts): the file's write is asynchronous, so a
   * close cannot flush it, and a verdict recorded just before the quit
   * would otherwise never be written. The write on its way and the one
   * after it for a later change still run while the quit is held back for
   * the runtime's stop (`stopRuntimeOnQuit`). No check is recorded after
   * the close, but a key action that was on its way when it came may still
   * drop a verdict as it ends, which writes once more. A failed write that
   * waits for its next try is tried once at the close, a write that is on
   * its way then and fails is tried once more, and neither after that.
   */
  function persistChecks(): void {
    if (checks === undefined) {
      return;
    }
    checksDirty = true;
    writeChecks();
  }

  function writeChecks(): void {
    const store = checks;
    if (store === undefined || !checksLoaded || !checksDirty || writingChecks) {
      return;
    }
    stopCheckWriteRetry();
    writingChecks = true;
    checkWrites = (async () => {
      let written = false;
      while (checksDirty) {
        checksDirty = false;
        const startedClosed = closed;
        try {
          await store.write([...checkRecords.values()]);
          written = true;
        } catch {
          written = false;
          // The close started no write of its own while this one ran.
          checksDirty ||= closed && !startedClosed;
          log("The provider connection checks could not be kept.");
        }
      }
      writingChecks = false;
      if (written) {
        checksUnread = false;
        checkWriteAttempt = 0;
        return;
      }
      checksDirty = true;
      if (!closed) {
        const delayMs = linkWriteRetryDelayMs(checkWriteAttempt);
        checkWriteAttempt += 1;
        cancelCheckWriteRetry = schedule(writeChecks, delayMs);
      }
    })();
  }

  function stopCheckWriteRetry(): void {
    cancelCheckWriteRetry?.();
    cancelCheckWriteRetry = null;
  }

  /**
   * Reads the verdicts that the data folder holds, once, at the start. A
   * check made before the read answered wins over the file, and a file that
   * is not one of this format counts as no verdict. The answer comes once
   * the read ended, also when it failed.
   */
  function loadChecks(): Promise<void> {
    const store = checks;
    if (store === undefined) {
      return Promise.resolve();
    }
    return store.read().then(
      (read) =>
        run(() => {
          checksLoaded = true;
          if (read.kind === "entries") {
            // The file's verdicts are taken in also after a close, since a
            // verdict recorded before the read answered is written below,
            // and that write replaces the file: without them it would lose
            // every other connection's verdict. Only the memory is touched;
            // nothing is pruned or shown once the service is closed.
            for (const entry of read.entries) {
              if (!checkRecords.has(entry.providerConnectionId)) {
                checkRecords.set(entry.providerConnectionId, entry);
              }
            }
            if (!closed) {
              pruneChecks();
              touch();
            }
          }
          // A verdict recorded while the file was read is written now.
          writeChecks();
        }),
      () => {
        log("The provider connection checks could not be read.");
        checksLoaded = true;
        checksUnread = true;
        writeChecks();
      },
    );
  }

  /** Forgets the verdicts of connections that the list no longer holds. */
  function pruneChecks(): void {
    if (list === null) {
      return;
    }
    const listed = new Set<string>(list.map((item) => item.id));
    let changed = false;
    for (const id of [...checkRecords.keys()]) {
      if (!listed.has(id)) {
        checkRecords.delete(id);
        changed = true;
      }
    }
    if (changed) {
      touch();
      persistChecks();
    }
  }

  /**
   * Forgets one connection's verdict before another key is stored for it,
   * and answers once the file no longer holds it, or once a write failed.
   * After the key would be too late: a stop, or a failed write, between the
   * two would leave the verdict in the file, and the next start would show
   * it for the new key.
   */
  async function dropCheckBeforeKey(id: string): Promise<void> {
    // Until then, the file may hold a verdict that would be taken in later.
    await checksRead;
    run(() => {
      dropCheck(id);
      if (checksUnread) {
        persistChecks();
      }
    });
    // Tries a write that failed before again now.
    writeChecks();
    await checkWrites;
  }

  /** Forgets one connection's verdict: its key was stored, removed, or gone. */
  function dropCheck(id: string): void {
    if (checkRecords.delete(id)) {
      touch();
      persistChecks();
    }
  }

  function endListWaits(known: boolean): void {
    for (const end of [...listWaits]) {
      end(known);
    }
  }

  /** Forgets everything: a sign-out, another account, or another device. */
  function reset(): void {
    epoch += 1;
    // A wait never goes on for the list of another device.
    endListWaits(false);
    // A check of the device that is leaving answers for a key that this
    // device may no longer open.
    abortChecks();
    inFlight = false;
    again = false;
    readWaiting = false;
    heldBack = false;
    stopRetry();
    list = null;
    problem = null;
    attempt = 0;
    rateLimitedUntil = null;
    keyStates.clear();
    keyChecks.clear();
    touch();
  }

  /** How long the wait after `rate_limited` still runs; 0 when it ended. */
  function rateLimitWait(): number {
    if (rateLimitedUntil === null) {
      return 0;
    }
    const left = rateLimitedUntil - now();
    if (left <= 0) {
      rateLimitedUntil = null;
      return 0;
    }
    return left;
  }

  /**
   * Reads the list for the device that is signed in: at the end of a wait
   * after `rate_limited`, after a sign-in that runs, or after the read on
   * its way, whose answer is then dropped.
   */
  function reload(): void {
    if (closed || device === null) {
      return;
    }
    const wait = rateLimitWait();
    if (wait > 0) {
      if (cancelRetry === null) {
        scheduleRetry(wait);
      }
      return;
    }
    stopRetry();
    if (signInRunning) {
      readWaiting = true;
      return;
    }
    if (inFlight) {
      again = true;
      return;
    }
    send();
  }

  function send(): void {
    inFlight = true;
    again = false;
    heldBack = false;
    resumed = false;
    const sent = epoch;
    void account
      .readWorkspaceData("listProviderConnections", {})
      .catch((): WorkspaceReadResult<never> => {
        log("The provider connections could not be read.");
        return Object.freeze({ ok: false, reason: "unavailable" });
      })
      .then((result) => run(() => answered(sent, result)));
  }

  function answered(
    sent: number,
    result: WorkspaceReadResult<ProviderConnectionListResponse>,
  ): void {
    if (closed || sent !== epoch) {
      return;
    }
    inFlight = false;
    if (again) {
      // A trigger came after this read was sent: only a newer answer counts.
      again = false;
      if (!result.ok && result.reason === "rate_limited") {
        // Shown as any failed read: nothing reads until its wait ended,
        // and the read asked for goes then.
        readFailed(result.reason);
        return;
      }
      reload();
      return;
    }
    if (isHeldBack(result)) {
      // Held back or overtaken: not a failed read. It goes once reads go on,
      // which may have been told before this answer arrived.
      heldBack = true;
      if (resumed) {
        readsResumed();
      }
      return;
    }
    if (!result.ok) {
      readFailed(result.reason);
      return;
    }
    list = Object.freeze([...result.value.providerConnections]);
    problem = null;
    attempt = 0;
    rateLimitedUntil = null;
    touch();
    endListWaits(true);
    removeUnlistedKeys();
    checkNewKeys();
  }

  /**
   * Deletes the key files of connections that the list read just now does
   * not hold. The server lists every connection of this device that is not
   * removed and never gives an ID again, and an answer that is cut short is
   * a failed read, so such a connection is gone for good. No key of a
   * newer connection is taken: a key is stored only for a connection of a
   * list held before, and each list is asked for after the one before it.
   * A run at work keeps the key that it holds. A file that could not be
   * deleted is tried again with the next list.
   */
  function removeUnlistedKeys(): void {
    if (keys === undefined || list === null) {
      return;
    }
    void keys
      .removeUnlisted(list.map((item) => item.id))
      .catch((error: unknown) => {
        log(
          `The provider keys of connections that are gone could not be deleted (${failureCode(error)}).`,
        );
      });
  }

  /**
   * Forgets the key state of connections that the list no longer holds, and
   * checks the key of each listed connection that was not checked yet, or
   * whose check failed for a reason that may have passed.
   */
  function checkNewKeys(): void {
    const listed = new Set<string>(list?.map((item) => item.id) ?? []);
    for (const id of [...keyStates.keys()]) {
      if (!listed.has(id)) {
        keyStates.delete(id);
      }
    }
    pruneChecks();
    for (const id of listed) {
      if (keyCheckDue(id) && !keyChecks.has(id)) {
        checkKey(id);
      }
    }
  }

  /** Whether a list read checks the key of a listed connection. */
  function keyCheckDue(id: string): boolean {
    const facts = keyStates.get(id);
    return (
      facts === undefined ||
      (facts.state === "unknown" &&
        facts.decryptionFailures <= DECRYPTION_RECHECKS)
    );
  }

  /**
   * Checks the key of one connection for the device signed in now. The
   * answer applies only when no newer check of that connection started and
   * the device is the same. The plaintext never reaches the service.
   */
  function checkKey(id: string): void {
    if (keys === undefined || device === null || closed) {
      return;
    }
    lastKeyCheck += 1;
    const token = lastKeyCheck;
    const started = epoch;
    // The kind of the connection whose key is read: a stored model counts
    // only for the kind whose own list holds it. A connection's kind never
    // changes, so the kind read now still describes it when the read
    // answers; an unlisted connection has no kind and so no model, which
    // errs toward `model_missing` and never toward handing out a model
    // that was not checked: the next check, once the list holds the
    // connection again, reads the stored model and counts it.
    const kind = list?.find((item) => item.id === id)?.kind;
    keyChecks.set(id, token);
    void keys
      .check({ deviceId: device, providerConnectionId: id })
      .then(
        (found): KeyFacts =>
          found.key === "ready"
            ? Object.freeze({
                state: "ready",
                // A model outside the list of this connection's kind
                // counts as none, a model of the other kind included. The
                // listing path in `buildState` checks the model again
                // against the kind of the row it builds and is the
                // backstop of this gate: the two are deliberately
                // redundant, so whoever deletes one deletes the
                // redundancy, not a duplicate.
                model:
                  kind !== undefined && modelFits(kind, found.model)
                    ? found.model
                    : null,
                decryptionFailures: 0,
              })
            : NO_KEY,
        (error: unknown): KeyFacts => {
          log(`A provider key could not be checked (${failureCode(error)}).`);
          return Object.freeze({
            state: providerKeyStateAfterFailure(error),
            model: null,
            decryptionFailures: folderOrFileUnread(error)
              ? 0
              : (keyStates.get(id)?.decryptionFailures ?? 0) + 1,
          });
        },
      )
      .then((state) =>
        run(() => {
          if (closed || started !== epoch || keyChecks.get(id) !== token) {
            return;
          }
          keyChecks.delete(id);
          if (list?.some((item) => item.id === id) === true) {
            keyStates.set(id, state);
            touch();
          }
        }),
      );
  }

  function readFailed(reason: WorkspaceReadFailure): void {
    problem = reason;
    touch();
    log(`The provider connections did not load (${reason}).`);
    const delayMs = workspaceRetryDelayMs(attempt, reason);
    if (reason === "rate_limited") {
      rateLimitedUntil = now() + delayMs;
    }
    // Offline, the next `connected` reads anyway.
    if (connected) {
      scheduleRetry(delayMs);
    }
    attempt += 1;
  }

  function scheduleRetry(delayMs: number): void {
    stopRetry();
    cancelRetry = schedule(() => {
      run(() => {
        cancelRetry = null;
        rateLimitedUntil = null;
        reload();
      });
    }, delayMs);
  }

  function accountChanged(status: AccountStatus): void {
    const next = heldDevice(device, status);
    if (next !== null && lastDevice !== null && next !== lastDevice) {
      deviceGeneration += 1;
    }
    if (next !== null) {
      lastDevice = next;
    }
    // Without a device record (`signed_out`, as after "This is not me") or
    // in a state that deletes the device key, a key bound to the device
    // can no longer be opened by any later device.
    if (
      status.account.kind === "signed_out" ||
      DEVICE_KEY_ENDED_STATES.has(status.device)
    ) {
      deviceGeneration += 1;
    }
    if (next !== device) {
      if (device !== null) {
        reset();
      }
      device = next;
      touch();
      // The new device's list loads once no sign-in runs.
      readWaiting = next !== null;
    }
    signInRunning = status.signIn.kind !== "idle";
    if (readWaiting && !signInRunning) {
      readWaiting = false;
      reload();
    }
  }

  function connectionChanged(state: string): void {
    const isConnected = state === "connected";
    if (isConnected === connected) {
      return;
    }
    connected = isConnected;
    // The status of every connection follows the connection.
    touch();
    if (isConnected) {
      // A read on its way is good enough: the status of each connection
      // comes from `connected` when the state is built, not from the read.
      if (!inFlight) {
        reload();
      }
      return;
    }
    stopRetry();
  }

  function readsResumed(): void {
    resumed = true;
    if (heldBack) {
      heldBack = false;
      reload();
    }
  }

  /**
   * Runs one write: one at a time, never sent again, and the list read
   * again after it whenever it may have reached the API.
   */
  async function write<T>(
    call: () => Promise<WorkspaceActionResult<T>>,
    after: () => void,
  ): Promise<WorkspaceActionResult<T> | null> {
    writing = true;
    const started = epoch;
    let answer: WorkspaceActionResult<T> | null;
    try {
      answer = await call();
    } catch {
      log("A provider connection write could not be sent.");
      answer = null;
    } finally {
      writing = false;
    }
    if (answer === null || workspaceActionMayHaveSent(answer)) {
      after();
      // A reset meanwhile reads the new device's list by itself.
      if (started === epoch) {
        run(() => reload());
      }
    }
    return answer;
  }

  async function register(
    kind: string,
    label: string,
  ): Promise<RegisterProviderConnectionResult> {
    const body = RegisterProviderConnectionRequestSchema.safeParse({
      kind,
      label,
    });
    if (!body.success) {
      return refused("invalid");
    }
    if (closed) {
      return refused("unavailable");
    }
    if (device === null) {
      return refused("not_signed_in");
    }
    // One at a time: a second press while the first waits is refused, never
    // queued, because a queued one would still reach the server.
    if (writing) {
      return refused("busy");
    }
    const sent = body.data;
    const answer = await write<RegisterProviderConnectionResponse>(
      () => account.sendWorkspaceAction("registerProviderConnection", {}, sent),
      () => undefined,
    );
    if (answer === null) {
      return UNKNOWN;
    }
    if (!answer.ok) {
      return failedResult(REGISTER_OUTCOMES, answer);
    }
    const { providerConnection } = answer.value;
    // A connection of another kind or label is not this write's answer.
    return providerConnection.kind === sent.kind &&
      providerConnection.label === sent.label
      ? OK
      : UNKNOWN;
  }

  async function remove(
    value: string,
  ): Promise<RemoveProviderConnectionResult> {
    const parsed = ProviderConnectionIdSchema.safeParse(value);
    if (!parsed.success) {
      return refused("invalid");
    }
    if (closed) {
      return refused("unavailable");
    }
    if (device === null) {
      return refused("not_signed_in");
    }
    const providerConnectionId = parsed.data;
    if (list?.some((item) => item.id === providerConnectionId) !== true) {
      return refused("not_listed");
    }
    if (writing) {
      return refused("busy");
    }
    // No key action starts until the key file of a confirmed removal is
    // deleted.
    removing = true;
    try {
      return await removeListed(providerConnectionId);
    } finally {
      removing = false;
    }
  }

  async function removeListed(
    providerConnectionId: ProviderConnectionId,
  ): Promise<RemoveProviderConnectionResult> {
    const answer = await write<null>(
      () =>
        account.sendWorkspaceAction("removeProviderConnection", {
          providerConnectionId,
        }),
      () => {
        // The server revokes the connection's `provider.use` grants in the
        // same transaction; their events may be lost.
        try {
          grants?.ownGrantAnswered();
        } catch {
          log("The grant records could not be read again.");
        }
      },
    );
    if (answer === null) {
      return UNKNOWN;
    }
    if (!answer.ok) {
      return failedResult(REMOVE_OUTCOMES, answer);
    }
    // The connection is gone at the server: from now on no key action
    // names it, although the list holds it until the next read answers.
    removedConnections.add(providerConnectionId);
    // Its verdict goes with it, and a check of it that is on its way is
    // ended: it would answer for a connection that no longer exists. The
    // check of another connection goes on.
    run(() => {
      dropCheck(providerConnectionId);
    });
    abortCheck(providerConnectionId);
    // The server confirmed the removal: only now is the key file deleted
    // (D4). A failure is logged; the file stays bound to a connection that
    // no longer exists, and the next list read tries to delete it again.
    if (keys !== undefined) {
      try {
        await keys.remove(providerConnectionId);
      } catch (error) {
        log(
          `The provider key of a removed connection could not be deleted (${failureCode(error)}).`,
        );
      }
    }
    return OK;
  }

  /**
   * The ID of a connection of the list held now for a key action, with
   * the device signed in now, or the refusal of the action: `not_listed`
   * also for a connection whose removal the server confirmed, and `busy`
   * while another key action, a registration, or a removal runs. A check
   * against the provider is a key action here too (`keyAction`), so one
   * check runs at a time and no key is stored or deleted under a check
   * that is on its way.
   */
  function keyTarget(value: string):
    | {
        readonly id: ProviderConnectionId;
        readonly deviceId: string;
        readonly kind: ProviderConnection["kind"];
      }
    | Refused<"invalid" | "not_signed_in" | "not_listed" | "busy" | "failed"> {
    const parsed = ProviderConnectionIdSchema.safeParse(value);
    if (!parsed.success) {
      return refused("invalid");
    }
    if (closed || keys === undefined) {
      return refused("failed");
    }
    if (device === null) {
      return refused("not_signed_in");
    }
    const id = parsed.data;
    const listed = list?.find((item) => item.id === id);
    if (listed === undefined || removedConnections.has(id)) {
      return refused("not_listed");
    }
    if (keyAction || writing || removing) {
      return refused("busy");
    }
    return { id, deviceId: device, kind: listed.kind };
  }

  /** The refusal of a key store failure while storing a key or a model. */
  function saveRefusal(
    error: unknown,
  ): SaveProviderKeyRefusal & SetProviderModelRefusal {
    if (isProviderKeyError(error, "system_protection_unavailable")) {
      return "protection_unavailable";
    }
    if (isProviderKeyError(error, "invalid_model")) {
      return "invalid_model";
    }
    return isProviderKeyError(error, "invalid_key") ? "invalid" : "failed";
  }

  /**
   * Whether `model` fits a connection of `kind`: a model of that kind's own
   * closed list when the kind needs one (`modelFitsKind`, which refuses a
   * model of another kind), null when it needs none. Membership of the
   * models of all kinds is never enough. No model is ever picked for the
   * person.
   */
  function modelFits(
    kind: string,
    model: unknown,
  ): model is ProviderModel | null {
    return kindNeedsModel(kind) ? modelFitsKind(kind, model) : model === null;
  }

  async function saveKey(
    value: string,
    key: string,
    model: string | null,
  ): Promise<SaveProviderKeyResult> {
    // The shape first, so that nothing else runs with a key that is not one.
    if (!isProviderKeyShape(key)) {
      return refused("invalid");
    }
    const target = keyTarget(value);
    if ("outcome" in target) {
      return target;
    }
    if (!modelFits(target.kind, model)) {
      return refused("invalid_model");
    }
    keyAction = true;
    try {
      return await storeKey(target, key, model);
    } finally {
      keyAction = false;
    }
  }

  async function storeKey(
    target: { readonly id: ProviderConnectionId; readonly deviceId: string },
    key: string,
    model: ProviderModel | null,
  ): Promise<SaveProviderKeyResult> {
    const generation = deviceGeneration;
    await dropCheckBeforeKey(target.id);
    // What `keyTarget` found may have changed meanwhile. A sign-out alone
    // does not hold the key back (D4).
    if (generation !== deviceGeneration) {
      return refused("not_signed_in");
    }
    if (
      list?.some((item) => item.id === target.id) === false ||
      removedConnections.has(target.id)
    ) {
      return refused("not_listed");
    }
    try {
      await keys?.save(
        { deviceId: target.deviceId, providerConnectionId: target.id },
        key,
        model,
      );
    } catch (error) {
      log(`A provider key was not stored (${failureCode(error)}).`);
      return refused(saveRefusal(error));
    }
    if (generation !== deviceGeneration) {
      // Another device signed in, or the device key was deleted, while the
      // key was written: the file is bound to a device that no later
      // device can be, so it is deleted again.
      try {
        await keys?.remove(target.id);
      } catch (error) {
        log(
          `A provider key of a device that left could not be deleted (${failureCode(error)}).`,
        );
      }
      return refused("not_signed_in");
    }
    // The key that was checked is gone: the new one is unchecked, whatever
    // the provider said of the one before it, and however often the system
    // did not decrypt that one.
    run(() => {
      dropCheck(target.id);
      const facts = keyStates.get(target.id);
      if (facts !== undefined) {
        keyStates.set(
          target.id,
          Object.freeze({ ...facts, decryptionFailures: 0 }),
        );
      }
    });
    // A sign-out meanwhile keeps the key (D4): it is bound to this device,
    // and the next sign-in of this device checks it with the list.
    if (device === target.deviceId) {
      run(() => checkKey(target.id));
    }
    return OK;
  }

  async function setModel(
    value: string,
    model: string,
  ): Promise<SetProviderModelResult> {
    const target = keyTarget(value);
    if ("outcome" in target) {
      return target;
    }
    // Null is no model to set, and a model of another kind is not this
    // connection's. `modelFitsKind` answers false for a kind that has no
    // model to choose, so this one gate covers both.
    if (!modelFitsKind(target.kind, model)) {
      return refused("invalid_model");
    }
    keyAction = true;
    try {
      return await storeModel(target, model);
    } finally {
      keyAction = false;
    }
  }

  async function storeModel(
    target: { readonly id: ProviderConnectionId; readonly deviceId: string },
    model: ProviderModel,
  ): Promise<SetProviderModelResult> {
    const generation = deviceGeneration;
    let result: SetProviderModelResult = OK;
    try {
      await keys?.setModel(
        { deviceId: target.deviceId, providerConnectionId: target.id },
        model,
      );
    } catch (error) {
      log(`A provider model was not stored (${failureCode(error)}).`);
      // A file that can never open here, or none, asks for a key first.
      result = refused(
        isProviderKeyError(error, "missing") ||
          providerKeyStateAfterFailure(error) === "missing"
          ? "credential_missing"
          : saveRefusal(error),
      );
    }
    if (result.outcome === "ok" && generation !== deviceGeneration) {
      // As for `storeKey`: the rewritten file is bound to a device that no
      // later device can be, so it is deleted again.
      try {
        await keys?.remove(target.id);
      } catch (error) {
        log(
          `A provider key of a device that left could not be deleted (${failureCode(error)}).`,
        );
      }
      return refused("not_signed_in");
    }
    // The status follows what the file holds now, also after a refusal.
    if (device === target.deviceId) {
      run(() => checkKey(target.id));
    }
    return result;
  }

  async function removeKey(value: string): Promise<RemoveProviderKeyResult> {
    const target = keyTarget(value);
    if ("outcome" in target) {
      return target;
    }
    keyAction = true;
    const started = epoch;
    let result: RemoveProviderKeyResult = OK;
    try {
      await keys?.remove(target.id);
    } catch (error) {
      log(`A provider key could not be deleted (${failureCode(error)}).`);
      result = refused("failed");
    } finally {
      keyAction = false;
    }
    if (started === epoch) {
      run(() => {
        // The verdict belonged to the key that is gone; a key entered
        // again is unchecked. Also after a failed deletion, because what
        // the file holds now is not known until the check below answers.
        dropCheck(target.id);
        checkKey(target.id);
      });
    }
    return result;
  }

  /**
   * Keeps the verdict of one check, with the model that the adapter's
   * request named, which is the model the provider answered for, and the
   * time it answered. The model that this service last read from the key
   * file may be older: when the two differ, the key file is read again,
   * so that the row compares the verdict with what the file holds now. A
   * model that does not fit the connection's kind is kept as null, which
   * matches no stored model. A clock or a write that fails changes no
   * verdict that was already shown: the answer still reaches the person.
   */
  function recordCheck(
    id: ProviderConnectionId,
    verdict: ProviderCheckVerdict,
    checked: string | null,
  ): void {
    try {
      const item = list?.find((entry) => entry.id === id);
      const model =
        item !== undefined && modelFits(item.kind, checked) ? checked : null;
      checkRecords.set(
        id,
        Object.freeze({
          providerConnectionId: id,
          model,
          verdict,
          at: clock().toISOString(),
        }),
      );
      touch();
      persistChecks();
      if ((keyStates.get(id)?.model ?? null) !== model) {
        checkKey(id);
      }
    } catch {
      log("A provider connection check could not be recorded.");
    }
  }

  async function checkConnection(
    value: string,
  ): Promise<CheckProviderConnectionResult> {
    const target = keyTarget(value);
    if ("outcome" in target) {
      return target;
    }
    // While the device is paused, no key is opened and nothing is sent.
    if (check === undefined || signedInDevice(account.status()) === null) {
      return refused("failed");
    }
    // A check is a key action: one runs at a time, and no key is stored or
    // deleted while one is on its way, so the key that is checked is still
    // the stored one when the verdict is recorded.
    keyAction = true;
    const controller = new AbortController();
    const id = target.id;
    runningChecks.set(id, controller);
    const started = epoch;
    let answer: ProviderKeyCheckAnswer;
    try {
      answer = await check(
        { providerConnectionId: id, kind: target.kind },
        controller.signal,
      );
    } catch {
      // An adapter that rejects says nothing about the key, and its error
      // may hold the provider's own text: nothing is read from it.
      log("A provider connection could not be checked.");
      answer = PROVIDER_KEY_CHECK_ABORTED;
    } finally {
      keyAction = false;
      if (runningChecks.get(id) === controller) {
        runningChecks.delete(id);
      }
    }
    if (answer.answer === "refused") {
      if (
        !closed &&
        started === epoch &&
        STALE_KEY_REFUSALS.has(answer.reason)
      ) {
        // The adapter found the key file otherwise than this service last
        // read it: it is read again, so that the row shows what it holds
        // now rather than `not_checked`.
        run(() => checkKey(id));
      }
      return refused(answer.reason);
    }
    if (answer.answer === "aborted" || closed || started !== epoch) {
      // The signal ended it, the service closed, or the device changed:
      // the answer describes a key of another moment and is not recorded.
      return refused("failed");
    }
    if (
      list?.some((item) => item.id === id) !== true ||
      removedConnections.has(id)
    ) {
      // The connection left the list, or its removal was confirmed, while
      // the provider answered: no verdict is kept for a connection that
      // the list no longer holds.
      return refused("not_listed");
    }
    const { verdict, model } = answer;
    run(() => recordCheck(id, verdict, model));
    return Object.freeze({ outcome: "ok", verdict });
  }

  function connectionKind(value: string): ProviderConnection["kind"] | null {
    if (closed) {
      return null;
    }
    // Without a signed-in device the list is null: `reset` drops it.
    const listed = list?.find((item) => item.id === value);
    if (listed === undefined || removedConnections.has(listed.id)) {
      return null;
    }
    return listed.kind;
  }

  function listKnown(): Promise<boolean> {
    if (closed || device === null) {
      return Promise.resolve(false);
    }
    if (list !== null) {
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const end = (known: boolean) => {
        listWaits.delete(end);
        cancelWait();
        resolve(known);
      };
      listWaits.add(end);
      const cancelWait = schedule(() => end(false), PROVIDER_LIST_WAIT_MS);
    });
  }

  const removers = [
    account.onStatusChange((status) => run(() => accountChanged(status))),
    account.onReadsResumed(() => run(readsResumed)),
    connection.onStatusChange((status) =>
      run(() => connectionChanged(status.state)),
    ),
  ];
  connected = connection.status().state === "connected";
  accountChanged(account.status());
  // The first state is revision 0.
  current = buildState();
  dirty = false;
  // The verdicts of the last checks come from the data folder, so that the
  // status says what the provider answered before the restart.
  const checksRead = loadChecks();

  return Object.freeze({
    state: () => current,
    onChange: (listener: (state: ProviderConnectionsState) => void) => {
      const entry = (state: ProviderConnectionsState) => listener(state);
      listeners.add(entry);
      return () => {
        listeners.delete(entry);
      };
    },
    register,
    remove,
    saveKey,
    setModel,
    removeKey,
    checkConnection,
    connectionKind,
    listKnown,
    close: () => {
      if (closed) {
        return;
      }
      closed = true;
      stopCheckWriteRetry();
      writeChecks();
      for (const remover of removers) {
        remover();
      }
      listeners.clear();
      stopRetry();
      abortChecks();
      endListWaits(false);
    },
  });
}
