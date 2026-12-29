import type { AccountBridge } from "../shared/desktop-bridge.ts";
import { isLeftOverKey, keyAllowsSignIn } from "../shared/sign-in-key.ts";
import { SIGN_IN_START_COOLDOWN_MS } from "../shared/sign-in-timing.ts";
import type {
  AccountStatus,
  ApiOriginState,
  StartSignInResult,
  DeviceActionFailure,
  DeviceKeyState,
  DeviceNotesProblem,
  DeviceState,
  ForgetResult,
  RemoveDeviceResult,
  SignInOutcomeCode,
  SignInOutcomeView,
  SignOutResult,
} from "../shared/ipc-contract.ts";
import { describeWait } from "./wait-text.ts";

/** What the account panel knows about the sign-in of this installation. */
export type AccountView =
  /** Outside Electron, or the main process refused the subscription. */
  | { readonly kind: "unavailable" }
  /** Waiting for the first status. */
  | { readonly kind: "pending" }
  | { readonly kind: "known"; readonly status: AccountStatus };

export function initialAccountView(bridgeAvailable: boolean): AccountView {
  return bridgeAvailable ? { kind: "pending" } : { kind: "unavailable" };
}

/** The message for each outcome of a sign-in. */
export const SIGN_IN_OUTCOME_MESSAGES: Readonly<
  Record<SignInOutcomeCode, string>
> = Object.freeze({
  signed_in: "Signed in.",
  cancelled: "The sign-in was cancelled.",
  timed_out:
    "The sign-in was not finished within 10 minutes and has ended. Start it again.",
  access_denied: "The sign-in was declined in the browser.",
  sign_in_failed: "GitHub did not confirm the sign-in. Start it again.",
  unsupported_account:
    "This GitHub account cannot be used, because its login is not supported.",
  sign_in_unavailable:
    "Sign-in with GitHub is not available right now. Try again later.",
  sign_in_required:
    "GitHub reported a change to this account's access during the sign-in. Start it again.",
  device_account_mismatch:
    "This installation belongs to another GitHub account. Sign in with that account.",
  device_revoked:
    "This device was removed from its account, and its key was deleted. Sign in again to add it as a new device.",
  device_registration_locked:
    "No new device can be added to this account right now, because one of its devices was reported lost. Lift the lock from another of your devices.",
  device_limit:
    "This account already has as many active devices as it allows, so this device cannot be added. On another of your devices, remove a device that you no longer use in the Devices section of the Account screen, then sign in here again.",
  device_daily_limit:
    "This account has added as many new devices as it may in one day.",
  refused: "The server refused the sign-in.",
  api_origin_unset:
    "Sign-in is not available in this build, because no server address is set.",
  api_origin_invalid:
    "Sign-in is not available in this build, because its server address is not valid.",
  unsupported_platform: "Sign-in is not available on this operating system.",
  key_not_loaded: "The device key is not loaded. Enter its passphrase first.",
  replacement_pending:
    "The device key of the last sign-in is not confirmed yet, so a new sign-in cannot start.",
  system_protection_unavailable:
    "The system cannot protect the device key, so the sign-in did not start. On Windows and macOS, make the system's key storage available, for example by unlocking the keychain. On Linux, a secret service such as GNOME Keyring or KDE Wallet is needed for now.",
  key_store_failed: "The device key could not be created or changed.",
  key_file_held:
    "Another program, for example a backup or a virus scanner, holds a file of the application, so the sign-in was stopped. Start it again in a moment.",
  record_unreadable:
    "The device record of this installation cannot be read, so the sign-in was stopped and the device key is kept.",
  listener_unavailable:
    "The sign-in could not start, because the application could not wait for the browser's answer.",
  no_answer:
    "The server did not answer. Check the connection and start the sign-in again.",
  server_error: "The server failed during the sign-in. Start it again.",
  unexpected_response:
    "The server's answer could not be read. Start the sign-in again.",
  uncertain_refusal:
    "The server's answer does not show whether the sign-in was completed. It is safe to start it again.",
  key_changed:
    "The device key changed during the sign-in, so it was stopped. Start it again.",
  record_not_saved:
    "The server accepted the sign-in, but this installation could not save it. Start the sign-in again.",
  failed: "The sign-in failed.",
});

/**
 * A wait of a sign-in's limit in words, rounded up like `describeWait`, so
 * that a start after it is not refused again, but never below a minute:
 * the panel announces the outcome as an alert, and a count of seconds
 * would change it, and announce it again, every second.
 */
function signInWaitText(waitMs: number): string {
  return describeWait(Math.max(waitMs, 60_000));
}

/**
 * The message for the daily limit of new devices while its wait runs
 * (#269). The refusal is certain: nothing was registered, and the key of
 * the sign-in was deleted. Without a wait, or after it, the message is
 * `SIGN_IN_OUTCOME_MESSAGES.device_daily_limit`, its first sentence.
 */
export function deviceDailyLimitMessage(waitMs: number): string {
  return `${SIGN_IN_OUTCOME_MESSAGES.device_daily_limit} Try again in about ${signInWaitText(waitMs)}.`;
}

/**
 * The message for an uncertain refusal while the wait of the API's
 * `rate_limited` runs (#269). Only the route's limit of requests per
 * address answers it on a sign-in, and it can answer a copy of a request
 * that committed, so the message still does not say whether the sign-in
 * was completed. The account's daily limit of new devices has its own
 * outcome, `device_daily_limit`.
 */
export function signInLimitedMessage(waitMs: number): string {
  return `The server is limiting sign-ins for now: too many sign-ins came from this network. Its answer does not show whether the sign-in was completed. Try again in about ${signInWaitText(waitMs)}; starting it again then is safe.`;
}

/**
 * What is left at `now` (milliseconds, as `Date.now()` reads it) of the
 * wait of an outcome that a limit of the API ended (#269), in
 * milliseconds: the outcome's `retryAfter` with `device_daily_limit` or
 * `uncertain_refusal`. Undefined without that time and once it has come,
 * so the message then names no wait. The main process fixed the time when
 * the answer arrived, so the wait is counted from the clock and does not
 * go stale while the outcome stays on screen.
 */
export function signInWaitLeft(
  outcome: SignInOutcomeView,
  now: number,
): number | undefined {
  const at = limitWaitEnd(outcome);
  return at !== undefined && at > now ? at - now : undefined;
}

/**
 * The `retryAfter` of an outcome that a limit of the API ended, in
 * milliseconds; undefined with another code, without the time, and for a
 * time that cannot be read.
 */
function limitWaitEnd(outcome: SignInOutcomeView): number | undefined {
  if (
    (outcome.code !== "device_daily_limit" &&
      outcome.code !== "uncertain_refusal") ||
    outcome.retryAfter === undefined
  ) {
    return undefined;
  }
  const at = Date.parse(outcome.retryAfter);
  return Number.isNaN(at) ? undefined : at;
}

/**
 * When the wait in the message of the last outcome ends, in milliseconds
 * (#269): the `retryAfter` of an outcome that a limit of the API ended,
 * while no sign-in runs, which hides the outcome; otherwise undefined. It
 * does not depend on the clock, so it also names a time that has passed.
 */
export function signInWaitEnd(status: AccountStatus): number | undefined {
  const outcome = status.lastOutcome;
  return status.signIn.kind !== "idle" || outcome === null
    ? undefined
    : limitWaitEnd(outcome);
}

/**
 * The next time after `now`, in milliseconds, at which the wait in the
 * message of the last outcome can read differently by the clock alone
 * (`describeOutcome`): when what is left of it reaches the next whole
 * minute, and at last its end, when the message drops the wait. Undefined
 * while a sign-in runs, which hides the outcome, and without a wait.
 */
export function nextSignInWaitChange(
  status: AccountStatus,
  now: number,
): number | undefined {
  const outcome = status.lastOutcome;
  if (status.signIn.kind !== "idle" || outcome === null) {
    return undefined;
  }
  const left = signInWaitLeft(outcome, now);
  return left === undefined
    ? undefined
    : now + left - (Math.ceil(left / 60_000) - 1) * 60_000;
}

export interface OutcomeMessage {
  /** `status` is announced politely; `alert` at once. */
  readonly role: "status" | "alert";
  readonly text: string;
}

/** The options of `signInTimeFormat`; the tests fix them. */
export interface SignInTimeFormatOptions {
  /** Defaults to the person's locale. */
  readonly locale?: string;
  /** An IANA time zone such as "Europe/Istanbul"; defaults to the system's. */
  readonly timeZone?: string;
}

/**
 * The format of the time after which a new sign-in can start (#199): the
 * local time of day, for example "14:32" or "2:32 PM". The panel makes a
 * new one for each render, so that a changed time zone of the system shows
 * at the next change.
 */
export function signInTimeFormat(
  options: SignInTimeFormatOptions = {},
): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(options.locale, {
    timeStyle: "short",
    timeZone: options.timeZone,
  });
}

/**
 * When a new sign-in can start while the pending key replacement holds it
 * back, in milliseconds: the later of the `retryAfter` of a start refused
 * as `replacement_pending` (during the grace period of an uncertain
 * sign-in, #199, or the wait after a first refusal of both keys, #303) and
 * the status's `lostKeyWaitEnd`, which names the end of that wait also
 * before any start (#303). The status's time counts only while the panel
 * offers a sign-in (`offersSignIn`): after a restart during the wait, the
 * device can be `signed_in` until its first round, and a note about a
 * sign-in that the panel does not offer would make no sense. Only while no
 * sign-in runs and the status still reports the pending replacement;
 * otherwise undefined, also when the replacement was resolved before that
 * time. The main process computed each time when it refused the start or
 * read the session.
 */
export function signInRetryAt(status: AccountStatus): number | undefined {
  const outcome = status.lastOutcome;
  if (status.signIn.kind !== "idle" || !status.replacementPending) {
    return undefined;
  }
  const times = [
    outcome?.code === "replacement_pending" ? outcome.retryAfter : undefined,
    offersSignIn(status) ? status.lostKeyWaitEnd : undefined,
  ]
    .map((time) => (time === undefined ? Number.NaN : Date.parse(time)))
    .filter((at) => !Number.isNaN(at));
  return times.length === 0 ? undefined : Math.max(...times);
}

/**
 * The note next to that refusal (#199), and during the wait after a first
 * refusal of both keys also before any start (#303): the local time after
 * which a new sign-in can start, rounded up to the minute so that a start
 * at the shown time is not refused, or undefined once that time has come
 * (`now`, in milliseconds) or without one.
 */
export function signInRetryNote(
  status: AccountStatus,
  now: number,
  format: Intl.DateTimeFormat,
): string | undefined {
  const at = signInRetryAt(status);
  if (at === undefined || now >= at) {
    return undefined;
  }
  const shown = new Date(Math.ceil(at / 60_000) * 60_000);
  return `A new sign-in can start after ${format.format(shown)}.`;
}

/**
 * Whether a new sign-in cannot start yet at `now` (milliseconds), so that
 * the panel shows the time of `signInRetryNote`: the connection status then
 * asks for none either. False without a known account status.
 */
export function signInMustWait(view: AccountView, now: number): boolean {
  const at = view.kind === "known" ? signInRetryAt(view.status) : undefined;
  return at !== undefined && now < at;
}

/** The clock and the timer of `watchSignInRetry`; the tests replace them. */
export interface SignInRetryClock {
  /** The time in milliseconds, as `Date.now()` reads it. */
  readonly now: () => number;
  /** Runs `run` once after `delayMs`; the returned function stops it. */
  readonly setTimer: (run: () => void, delayMs: number) => () => void;
}

/** The renderer's clock and `setTimeout`. */
export const SYSTEM_RETRY_CLOCK: SignInRetryClock = Object.freeze({
  now: () => Date.now(),
  setTimer: (run: () => void, delayMs: number) => {
    const timer = setTimeout(run, delayMs);
    return () => clearTimeout(timer);
  },
});

/**
 * The time of the last outcome that the panel counts to, in milliseconds:
 * the time of the note after a refused start or during the wait after a
 * first refusal of both keys (`signInRetryAt`, #199 and #303), or the end
 * of the wait of a sign-in that a limit of the API ended (`signInWaitEnd`,
 * #269). The note's time counts when both are set: a pending replacement
 * lets no sign-in start, so a sign-in that a limit ended ran before the
 * note's time was set, and the reading for that time is never older than
 * the limit's outcome. The panel reads its clock again whenever
 * this time changes (`signInRetryReading`), so a note or a wait never
 * counts from a reading that was made before its outcome arrived.
 */
export function signInReadingTime(status: AccountStatus): number | undefined {
  return signInRetryAt(status) ?? signInWaitEnd(status);
}

/** The panel's clock reading, and the time of the outcome that it was read for. */
export interface SignInRetryReading {
  /** The time of the outcome (`signInReadingTime`) when the clock was read. */
  readonly retryAt: number | undefined;
  /** The clock's reading in milliseconds. */
  readonly now: number;
}

/**
 * The clock reading that the panel compares with the time of the note
 * (#204) and of the wait of a limit (#269): `held` while it was read for
 * the same `retryAt` (`signInReadingTime`), and a new reading of the clock
 * once `retryAt` changed, or without one. Otherwise only
 * `watchSignInRetry` reads the clock, when a note ends or a wait reads
 * differently. So an older reading would lengthen or shorten the wait of
 * an outcome that arrived after it, and after the clock was set back, a
 * later note or wait whose time lies before that reading would never
 * show, and no timer would run for it.
 */
export function signInRetryReading(
  held: SignInRetryReading | undefined,
  retryAt: number | undefined,
  clock: Pick<SignInRetryClock, "now"> = SYSTEM_RETRY_CLOCK,
): SignInRetryReading {
  return held !== undefined && held.retryAt === retryAt
    ? held
    : Object.freeze({ retryAt, now: clock.now() });
}

/**
 * The longest delay of `setTimeout`, which runs a longer one at once
 * (a 32-bit signed integer).
 */
const LONGEST_TIMER_MS = 2_147_483_647;

/**
 * Reads the clock again when the note of `signInRetryNote` ends (#199), so
 * that the panel removes it: while the note shows at `now`, a timer runs
 * until `retryAt` (`signInRetryAt`), by the clock's reading. When it fires,
 * the clock is read again. A time at or after `retryAt` goes to `onTime`.
 * A clock that still reads earlier, because it was set back or trails the
 * timer, gets the timer again for the rest, so the note does not stay. No
 * timer runs once `now` is at or after `retryAt`, so the time that
 * `onTime` passed on arms no timer of no delay again and again. The
 * returned function stops the timer that runs; the panel calls it when
 * `retryAt` or `now` changes and when the panel is no longer shown.
 */
export function watchSignInRetry(
  retryAt: number | undefined,
  now: number,
  onTime: (now: number) => void,
  clock: SignInRetryClock = SYSTEM_RETRY_CLOCK,
): () => void {
  if (retryAt === undefined || now >= retryAt) {
    return () => undefined;
  }
  let stop: () => void = () => undefined;
  const arm = (read: number): void => {
    stop = clock.setTimer(
      () => {
        const later = clock.now();
        if (later >= retryAt) {
          onTime(later);
        } else {
          arm(later);
        }
      },
      Math.min(Math.max(0, retryAt - read), LONGEST_TIMER_MS),
    );
  };
  arm(clock.now());
  return () => stop();
}

/**
 * The message for the last outcome at `now` (milliseconds, as `Date.now()`
 * reads it); the installation's login after an account mismatch, and what
 * is left of the wait after the daily limit of new devices or after an
 * uncertain refusal that came with one (#269). Once that wait has ended,
 * the message is the one without a wait.
 */
export function describeOutcome(
  outcome: SignInOutcomeView,
  now: number,
): OutcomeMessage {
  const waitLeft = signInWaitLeft(outcome, now);
  const text =
    outcome.code === "device_account_mismatch" &&
    outcome.deviceLogin !== undefined
      ? `This installation belongs to the GitHub account ${outcome.deviceLogin}. Sign in with that account.`
      : waitLeft === undefined
        ? SIGN_IN_OUTCOME_MESSAGES[outcome.code]
        : outcome.code === "device_daily_limit"
          ? deviceDailyLimitMessage(waitLeft)
          : signInLimitedMessage(waitLeft);
  return {
    role:
      outcome.code === "signed_in" || outcome.code === "cancelled"
        ? "status"
        : "alert",
    text,
  };
}

/**
 * The message for a start refused as `replacement_pending` with a time
 * (#199, #303) once that time has come while the status still reports the
 * pending replacement. A new sign-in can start then, so the message no
 * longer says that it cannot (#303).
 */
export const REPLACEMENT_PENDING_ENDED_MESSAGE =
  "The sign-in did not start, because the device key of the last sign-in was not confirmed yet. A new sign-in can start now.";

/**
 * The message in place of one that asks for a new sign-in
 * (`START_AGAIN_OUTCOMES`), while none can start (`notesRefuseSignIn`).
 */
export const SIGN_IN_BLOCKED_BY_NOTES_MESSAGE =
  "The last sign-in did not finish, and a new one cannot start before the notes about this device can be read.";

/** The outcomes whose message asks the person to start the sign-in again. */
const START_AGAIN_OUTCOMES: ReadonlySet<SignInOutcomeCode> =
  new Set<SignInOutcomeCode>([
    "timed_out",
    "sign_in_failed",
    "sign_in_required",
    "no_answer",
    "server_error",
    "unexpected_response",
    "uncertain_refusal",
    "key_file_held",
    "key_changed",
    "record_not_saved",
  ]);

/**
 * The message for the last outcome in the panel at `now` (milliseconds),
 * or undefined while a sign-in runs or before the first outcome:
 * `describeOutcome`, except for a start refused as `replacement_pending`
 * with a time. That refusal reads `REPLACEMENT_PENDING_ENDED_MESSAGE` once
 * `signInRetryNote` shows no time any more, so that it does not contradict
 * a sentence that asks for a sign-in then, and it is not shown once the
 * status no longer reports the pending replacement, for example when a key
 * authenticated and the device is signed in again (#303). Without a time,
 * the main process did not know when the replacement can be resolved, and
 * the refusal stays as it is. The outcome of a sign-in that succeeded is
 * shown only while the device is signed in (`deviceSignedIn`): the status
 * keeps it when the device is removed or revoked later, or when the server
 * asks for a new sign-in, and the panel then says that instead. For the
 * same reason, "This installation belongs to the GitHub account" is not shown
 * once the device was removed or revoked: the installation then belongs to no
 * account, and any account may sign in. While the device's notes let no sign-in start, no outcome asks for one
 * (`SIGN_IN_BLOCKED_BY_NOTES_MESSAGE`).
 */
export function describeLastOutcome(
  status: AccountStatus,
  now: number,
): OutcomeMessage | undefined {
  const outcome = status.lastOutcome;
  if (outcome === null || status.signIn.kind !== "idle") {
    return undefined;
  }
  if (outcome.code === "signed_in" && !deviceSignedIn(status)) {
    return undefined;
  }
  if (
    outcome.code === "device_account_mismatch" &&
    (status.device === "removed" || status.device === "revoked")
  ) {
    return undefined;
  }
  if (START_AGAIN_OUTCOMES.has(outcome.code) && notesRefuseSignIn(status)) {
    return { role: "alert", text: SIGN_IN_BLOCKED_BY_NOTES_MESSAGE };
  }
  if (
    outcome.code === "replacement_pending" &&
    outcome.retryAfter !== undefined
  ) {
    if (!status.replacementPending) {
      return undefined;
    }
    const at = signInRetryAt(status);
    if (at === undefined || now >= at) {
      return { role: "status", text: REPLACEMENT_PENDING_ENDED_MESSAGE };
    }
  }
  return describeOutcome(outcome, now);
}

/** The message for a device key that cannot be used. */
export const DEVICE_KEY_PROBLEM_MESSAGES: Readonly<
  Record<
    Exclude<DeviceKeyState, "loading" | "ready" | "passphrase_required">,
    string
  >
> = Object.freeze({
  unreadable:
    "The system could not decrypt the device key. Restart the application to try again.",
  corrupt: "The device key file is damaged.",
  newer_format:
    "A newer version of the application stored the device key. Update the application to use it.",
  local_data_folder_missing:
    "The device key cannot be stored, because the local application data folder of this system is not set to a folder on a local drive.",
  failed: "The device key could not be read.",
});

/**
 * The message for an `unreadable` key that is left over (`isLeftOverKey`):
 * no device record names that key, so the panel offers the sign-in instead of a
 * restart.
 */
export const LEFT_OVER_KEY_MESSAGE =
  "The system could not decrypt the device key that is left on this installation. A new sign-in replaces it.";

/** The message for the device key of `status`, or none for a usable one. */
export function describeDeviceKey(status: AccountStatus): string | undefined {
  const { deviceKey } = status;
  if (
    deviceKey === "loading" ||
    deviceKey === "ready" ||
    deviceKey === "passphrase_required"
  ) {
    return undefined;
  }
  return deviceKey === "unreadable" && isLeftOverKey(status)
    ? LEFT_OVER_KEY_MESSAGE
    : DEVICE_KEY_PROBLEM_MESSAGES[deviceKey];
}

/** Why the sign-in button is disabled, for a build without a usable server address. */
export function apiOriginProblem(state: ApiOriginState): string | undefined {
  switch (state) {
    case "set":
      return undefined;
    case "unset":
      return SIGN_IN_OUTCOME_MESSAGES.api_origin_unset;
    case "invalid":
      return SIGN_IN_OUTCOME_MESSAGES.api_origin_invalid;
  }
}

/** The messages for an action of the panel that the main process refused. */
export const ACTION_MESSAGES = Object.freeze({
  startFailed: "The sign-in could not start.",
  cancelFailed: "The sign-in could not be cancelled.",
  unlockNotRequired: "The device key does not need a passphrase now.",
  unlockBusy: "The device key is busy. Try again.",
  wrongPassphrase: "The passphrase does not open the device key.",
  unlockTooSoon:
    "Wait a few seconds after a wrong passphrase before you try again.",
  passphraseInvalid:
    "The passphrase must be 1 to 1,024 characters of well-formed text.",
  unlockFailed: "The device key could not be unlocked.",
  forgetBusy: "Wait until the sign-in or the device key is finished.",
  notSignedIn: "This installation holds no account.",
  forgetFailed:
    "The account could not be removed from this installation. Try again.",
});

/** The message for a sign-in that the main process did not start. */
export const START_REFUSAL_MESSAGES: Readonly<
  Record<Extract<StartSignInResult, { outcome: "refused" }>["reason"], string>
> = Object.freeze({
  busy: "A sign-in is already open.",
  key_not_ready: "The device key is not ready.",
  too_soon: "Wait a few seconds before you start the sign-in again.",
});

/**
 * The message for each state of the device, or none where the panel shows
 * the state otherwise (signed in, no device yet, or the passphrase form).
 */
export const DEVICE_STATE_MESSAGES: Readonly<
  Record<DeviceState, string | undefined>
> = Object.freeze({
  starting: "Checking this device.",
  no_device: undefined,
  signed_in: undefined,
  signed_out:
    "You signed out on this device. Sign in with GitHub to use it again.",
  sign_out_report_pending:
    "You signed out on this device. The server learns it when it next accepts the report, at the latest when the app is opened again.",
  sign_in_required: "The server asks for a new GitHub sign-in on this device.",
  auth_failed:
    "The server did not accept this device's key. Sign in with GitHub again.",
  account_mismatch:
    "This installation belongs to another GitHub account. Sign in with that account, then remove this device so that another account can use it.",
  key_lost:
    "This device's key is missing. Sign in with GitHub to add this computer as a new device, which replaces the old one. The agents that the old device hosts are then disabled, and their unfinished runs are cancelled.",
  key_not_loaded: undefined,
  unavailable:
    "The device record or the device key of this installation cannot be read.",
  removal_pending:
    "The removal of this device waits for the server. It is tried again when the application starts, or when you remove the device again.",
  removed:
    "This device was removed from its account, and its key was deleted. Sign in with GitHub to add it again as a new device.",
  revoked:
    "The server revoked this device, for example because it was removed from another device, and its key was deleted. Sign in with GitHub to add it again as a new device.",
});

/**
 * The messages for a device that is `unavailable` because of its notes, in
 * place of the one in `DEVICE_STATE_MESSAGES`. They name the notes, and what
 * a removal in them can still do.
 */
export const DEVICE_NOTES_MESSAGES: Readonly<
  Record<DeviceNotesProblem, string>
> = Object.freeze({
  unreadable:
    "The notes that this installation keeps about this device cannot be read. A removal of this device may wait in them, so the device is not used. Sign in with GitHub to replace the notes and use this device again; a removal that waits is then cancelled.",
  not_replaced:
    "The server accepted the sign-in, but the earlier notes about this device could not be replaced yet, so the device is not used. This is tried again while the application runs. If the notes are still there when it closes, a removal that waits in them can still remove this device and its keys at the next start.",
});

/**
 * The message for notes that cannot be read while a pending key replacement
 * refuses a new sign-in (`notesRefuseSignIn`).
 */
export const DEVICE_NOTES_PENDING_MESSAGE =
  "The notes that this installation keeps about this device cannot be read. A removal of this device may wait in them, so the device is not used until they can be read.";

/** The message for the device's notes, or none when they are not the reason. */
function describeDeviceNotes(
  status: AccountStatus,
): OutcomeMessage | undefined {
  if (status.device !== "unavailable" || status.deviceNotes === undefined) {
    return undefined;
  }
  return {
    role: "alert",
    text: notesRefuseSignIn(status)
      ? DEVICE_NOTES_PENDING_MESSAGE
      : DEVICE_NOTES_MESSAGES[status.deviceNotes],
  };
}

/** States of the device that the panel announces at once. */
const DEVICE_STATE_ALERTS: ReadonlySet<DeviceState> = new Set<DeviceState>([
  "auth_failed",
  "account_mismatch",
  "key_lost",
  "unavailable",
  "revoked",
]);

/** The message for the state of the device, or none. */
export function describeDeviceState(
  state: DeviceState,
): OutcomeMessage | undefined {
  const text = DEVICE_STATE_MESSAGES[state];
  return text === undefined
    ? undefined
    : { role: DEVICE_STATE_ALERTS.has(state) ? "alert" : "status", text };
}

/**
 * The sentence of `auth_failed` while the panel says when a new sign-in can
 * start (`signInRetryNote`): the server refused both keys of the pending
 * replacement once, and the main process keeps them until a round at least
 * 10 minutes later refuses both again (#303). It asks for no sign-in, which
 * cannot start before that time; the note says when it can.
 */
export const AUTH_FAILED_WAIT_MESSAGE =
  "The server did not accept this device's key or the new key of the last sign-in. Both are kept and tried once more, in case the server was only briefly unavailable.";

/**
 * The message for the state of the device in the panel at `now`
 * (milliseconds): `describeDeviceState`, except for a device that waits for
 * its notes (`describeDeviceNotes`), and for `auth_failed` while the panel
 * shows when a new sign-in can start (`signInRetryAt`), which reads
 * `AUTH_FAILED_WAIT_MESSAGE` instead of asking for a sign-in that cannot
 * start yet (#303).
 */
export function describeDeviceStatus(
  status: AccountStatus,
  now: number,
): OutcomeMessage | undefined {
  const at = signInRetryAt(status);
  return status.device === "auth_failed" && at !== undefined && now < at
    ? { role: "alert", text: AUTH_FAILED_WAIT_MESSAGE }
    : (describeDeviceNotes(status) ?? describeDeviceState(status.device));
}

/** The device states in which the panel offers "Sign in with GitHub". */
const SIGN_IN_STATES: ReadonlySet<DeviceState> = new Set<DeviceState>([
  "no_device",
  "signed_out",
  "sign_out_report_pending",
  "sign_in_required",
  "auth_failed",
  "account_mismatch",
  "key_lost",
  "removed",
  "revoked",
]);

/** Whether the device waits for notes that cannot be read. */
function notesUnreadable(status: AccountStatus): boolean {
  return status.device === "unavailable" && status.deviceNotes === "unreadable";
}

/**
 * Whether the notes cannot be read and a pending key replacement refuses
 * the sign-in that would end them: only the notes can say how it ends.
 * After `record_not_saved` it refuses none, because the next start first
 * writes the record that the flow kept, which resolves the replacement.
 */
function notesRefuseSignIn(status: AccountStatus): boolean {
  return (
    notesUnreadable(status) &&
    status.replacementPending &&
    status.lastOutcome?.code !== "record_not_saved"
  );
}

/**
 * Whether the panel offers a GitHub sign-in: without an account, or when
 * the device needs one (after a sign-out, a refusal of the API, a lost key,
 * or a removal), or while its notes cannot be read, because a sign-in ends
 * them (Project Manager decision of 2026-12-24).
 */
export function offersSignIn(status: AccountStatus): boolean {
  return (
    status.account.kind === "signed_out" ||
    SIGN_IN_STATES.has(status.device) ||
    (notesUnreadable(status) && !notesRefuseSignIn(status))
  );
}

/**
 * Whether the panel offers a GitHub sign-in that can start now: no sign-in
 * runs, the panel offers one (`offersSignIn`), the device key allows it
 * (`keyAllowsSignIn`, the rule of the main process), and the build has a
 * usable server address. Otherwise the panel shows no sign-in button or a
 * disabled one. The home screen offers its "Sign in with GitHub" only then
 * (#219).
 */
export function canStartSignIn(status: AccountStatus): boolean {
  return (
    status.signIn.kind === "idle" &&
    offersSignIn(status) &&
    keyAllowsSignIn(status) &&
    apiOriginProblem(status.apiOrigin) === undefined
  );
}

/**
 * Whether this installation's device is signed in: the status names its
 * account, and the device session holds the device as signed in. The
 * connection header offers the actions after `connection_replaced` only
 * then.
 */
export function deviceSignedIn(status: AccountStatus): boolean {
  return status.account.kind === "signed_in" && status.device === "signed_in";
}

/**
 * How long before the end of the device's sign-in the panel asks the person
 * to renew it (D4 on #95): from day 25 of the 30 days (ADR 0014,
 * "Lifetimes"). Day 25 begins after 24 days, so 6 days before the end (the
 * Project Manager's decision of 2026-11-09).
 */
export const SIGN_IN_RENEWAL_WINDOW_MS = 6 * 24 * 60 * 60 * 1000;

/** The label of the action that renews the sign-in (D4 on #95). */
export const RENEW_SIGN_IN_LABEL = "Renew the sign-in";

/**
 * What a renewal ends, below the panel's actions. The server closes the device's
 * connection once the renewal replaced the key, and a run does not outlive
 * a lost connection.
 */
export const RENEWAL_ENDS_RUNS_NOTE =
  "Renewing the sign-in ends the agent runs at work on this device.";

/**
 * The fixed sentences that ask the person to renew the sign-in: from 6 days
 * before its end (`due`), and after the end by the renderer's clock while
 * the server still accepts the device (`ended`; an open connection may go
 * on for up to 24 hours). Once the server refuses the device, its state
 * becomes `sign_in_required`, and the panel asks for a GitHub sign-in
 * instead.
 */
export const SIGN_IN_RENEWAL_MESSAGES = Object.freeze({
  due: "The sign-in of this device ends soon. Renew it to keep using this device.",
  ended:
    "The sign-in of this device has ended. Renew it to keep using this device.",
});

/** The end of the device's sign-in as the panel shows it (D4 on #95). */
export interface SignInExpiry {
  /** The end in UTC, as the status names it. */
  readonly endsAt: string;
  /** The sentence that asks to renew it, or undefined before day 25. */
  readonly prompt: string | undefined;
}

/**
 * The account and the end of its sign-in in milliseconds, while this
 * installation's device is signed in (`deviceSignedIn`); otherwise
 * undefined, also while the status hides the account (#195).
 */
function signedInExpiry(
  status: AccountStatus,
): { readonly endsAt: string; readonly end: number } | undefined {
  if (status.account.kind !== "signed_in" || status.device !== "signed_in") {
    return undefined;
  }
  const endsAt = status.account.signInExpiresAt;
  const end = Date.parse(endsAt);
  return Number.isNaN(end) ? undefined : { endsAt, end };
}

/**
 * When the sign-in of this device ends, and whether the panel asks to renew
 * it by the clock `now` in milliseconds: from `SIGN_IN_RENEWAL_WINDOW_MS`
 * before the end. Only while the device is signed in: in every other state
 * the panel says what the device needs, for example a GitHub sign-in after
 * `sign_in_required`.
 */
export function describeSignInExpiry(
  status: AccountStatus,
  now: number,
): SignInExpiry | undefined {
  const expiry = signedInExpiry(status);
  if (expiry === undefined) {
    return undefined;
  }
  let prompt: string | undefined;
  if (now >= expiry.end) {
    prompt = SIGN_IN_RENEWAL_MESSAGES.ended;
  } else if (now >= expiry.end - SIGN_IN_RENEWAL_WINDOW_MS) {
    prompt = SIGN_IN_RENEWAL_MESSAGES.due;
  }
  return { endsAt: expiry.endsAt, prompt };
}

/**
 * The next time after `now`, in milliseconds, at which
 * `describeSignInExpiry` says something else by the clock alone: the start
 * of day 25, or the end. Undefined when nothing changes.
 */
export function nextSignInExpiryChange(
  status: AccountStatus,
  now: number,
): number | undefined {
  const expiry = signedInExpiry(status);
  if (expiry === undefined) {
    return undefined;
  }
  return [expiry.end - SIGN_IN_RENEWAL_WINDOW_MS, expiry.end].find(
    (time) => time > now,
  );
}

/**
 * Whether the panel offers "Renew the sign-in" (D4 on #95): at any time
 * while this device is signed in, no sign-in runs, the device key is ready,
 * and the build has a usable server address. A renewal is the GitHub
 * sign-in of the device that is signed in: the main process starts it like
 * any other, replaces the device's key, and the API answers a new end 30
 * days later.
 */
export function offersRenewal(status: AccountStatus): boolean {
  return (
    status.signIn.kind === "idle" &&
    deviceSignedIn(status) &&
    status.deviceKey === "ready" &&
    apiOriginProblem(status.apiOrigin) === undefined
  );
}

/**
 * The format of the end of the sign-in: the date and the time of day, for
 * example "9 December 2026 at 10:00", in the person's locale and time zone
 * (the Project Manager's decision of 2026-11-09). The panel makes a new one
 * for each render, like `signInTimeFormat`.
 */
export function signInEndFormat(
  options: SignInTimeFormatOptions = {},
): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(options.locale, {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: options.timeZone,
  });
}

/**
 * Whether the panel offers "This is not me": whenever the installation holds
 * an account, also while its device is signed out and the status names no
 * account (`hidden`, #195). The main process confirms it with the login.
 */
export function offersForget(status: AccountStatus): boolean {
  return status.account.kind !== "signed_out";
}

/**
 * The fixed note that recommends two-factor authentication on the GitHub
 * account that the person signs in with (decision D6 on #95). The account
 * has no password of its own: the GitHub sign-in is its only protection.
 * Plain text without a link, because D6 asks for none and the renderer
 * opens no address.
 */
export const TWO_FACTOR_NOTE =
  "Turn on two-factor authentication for the GitHub account that you sign in with. MyManDev has no password of its own: whoever can sign in to that GitHub account can use your MyManDev account.";

/**
 * Whether the panel shows `TWO_FACTOR_NOTE` (D6 on #95): while no sign-in
 * runs, and the panel offers a GitHub sign-in or this device is signed in.
 * So the person reads it before choosing the GitHub account to sign in
 * with and while using it, but not next to the pairing code of a running
 * sign-in, nor while the device of an account that the installation holds
 * is checked, waits for its passphrase, or waits for its removal, when the
 * panel asks for something else.
 */
export function showsTwoFactorNote(status: AccountStatus): boolean {
  return (
    status.signIn.kind === "idle" &&
    (offersSignIn(status) || deviceSignedIn(status))
  );
}

/** The message for a start that the main process refused, or none. */
export function startMessage(
  result: StartSignInResult | undefined,
): string | undefined {
  return result?.outcome === "refused"
    ? START_REFUSAL_MESSAGES[result.reason]
    : undefined;
}

/** The answer to an action of the panel. */
export type ActionAnswer = { readonly outcome: string } | boolean | undefined;

/**
 * Whether the answer to an action of the panel says that the action did
 * something, so that a status takes its button away, for a cancel also after
 * the answer. A refusal, a failure, and "Keep" do nothing, and neither do a
 * cancel without a sign-in to cancel and a start that did not follow it.
 */
export function tookEffect(result: ActionAnswer): boolean {
  if (typeof result !== "object") {
    return result === true;
  }
  return !["refused", "failed", "cancelled"].includes(result.outcome);
}

/** A wait for the sign-in of the account status to become idle. */
export interface IdleWait {
  /**
   * Resolves with the next status whose sign-in is idle, or with undefined
   * when the wait was stopped or the status is no longer followed.
   */
  readonly idle: Promise<AccountStatus | undefined>;
  /** Ends the wait; `idle` then resolves with undefined. */
  readonly stop: () => void;
}

/** The waits of the panel for an idle sign-in, fed with each status. */
export interface IdleWaits {
  readonly wait: () => IdleWait;
  /** Passes a status on: an idle one ends every wait with it. */
  readonly status: (status: AccountStatus) => void;
  /** Ends every wait with undefined, when the status is no longer followed. */
  readonly end: () => void;
}

export function createIdleWaits(): IdleWaits {
  const waiters = new Set<(status: AccountStatus | undefined) => void>();
  const endAll = (status: AccountStatus | undefined) => {
    for (const waiter of [...waiters]) {
      waiter(status);
    }
  };
  return Object.freeze({
    wait: (): IdleWait => {
      let stop: (status: AccountStatus | undefined) => void = () => undefined;
      const idle = new Promise<AccountStatus | undefined>((resolve) => {
        stop = (status) => {
          waiters.delete(stop);
          resolve(status);
        };
      });
      waiters.add(stop);
      return Object.freeze({ idle, stop: () => stop(undefined) });
    },
    status: (status: AccountStatus) => {
      if (status.signIn.kind === "idle") {
        endAll(status);
      }
    },
    end: () => endAll(undefined),
  });
}

/**
 * Follows the account status for the panel: each status becomes the view
 * and goes to the idle waits, and the end of the subscription, by an error
 * or by the returned function, ends every wait.
 */
export function followAccountStatus(
  account: Pick<AccountBridge, "subscribeStatus">,
  idleWaits: IdleWaits,
  onView: (view: AccountView) => void,
): () => void {
  const stop = account.subscribeStatus(
    (status) => {
      onView({ kind: "known", status });
      idleWaits.status(status);
    },
    () => {
      onView({ kind: "unavailable" });
      idleWaits.end();
    },
  );
  return () => {
    stop();
    idleWaits.end();
  };
}

/** The pairing code of the sign-in that waits for the browser, or undefined. */
export function waitingPairingCode(view: AccountView): string | undefined {
  return view.kind === "known" && view.status.signIn.kind === "waiting"
    ? view.status.signIn.pairingCode
    : undefined;
}

/**
 * How long after the panel saw a sign-in wait in the browser it offers
 * "Use another browser" for it. That replaces the sign-in with a cancel and
 * a new start, and the main process refuses a start within its cooldown,
 * `SIGN_IN_START_COOLDOWN_MS` (`src/shared/sign-in-timing.ts`), of the start
 * that opened the browser. Without this delay, a cancel in that time would
 * end the waiting sign-in, and the new start would be refused as too soon.
 */
export const ANOTHER_BROWSER_DELAY_MS = SIGN_IN_START_COOLDOWN_MS;

/**
 * "Use another browser" (#175): a sign-in that opens no browser and offers
 * its address for copying into a browser of the person's choice. A sign-in
 * that waits in the default browser is cancelled first, because the API
 * binds its address to the browser that opened it; the new one starts only
 * after that sign-in ended as cancelled. When it ended otherwise, for
 * example because the browser posted meanwhile, nothing starts and the
 * result is undefined. The main process applies its rules to the start as
 * to any other: the cooldown, `busy`, and the key; the panel offers it for
 * a waiting sign-in only after `ANOTHER_BROWSER_DELAY_MS`.
 */
export async function startInAnotherBrowser(
  account: Pick<AccountBridge, "startSignIn" | "cancelSignIn">,
  waiting: boolean,
  waitForIdle: () => IdleWait,
): Promise<StartSignInResult | undefined> {
  if (waiting) {
    // The wait begins before the cancel, so that its outcome is not missed.
    const wait = waitForIdle();
    let cancelled: boolean;
    try {
      cancelled = await account.cancelSignIn();
    } catch (error) {
      wait.stop();
      throw error;
    }
    if (!cancelled) {
      // The sign-in had already ended on its own.
      wait.stop();
      return undefined;
    }
    const ended = await wait.idle;
    if (ended?.lastOutcome?.code !== "cancelled") {
      return undefined;
    }
  }
  return account.startSignIn({ browser: "other" });
}

/** The message for each failure of a sign-out or a removal. */
export const DEVICE_ACTION_FAILURE_MESSAGES: Readonly<
  Record<DeviceActionFailure, string>
> = Object.freeze({
  api_origin_unset: SIGN_IN_OUTCOME_MESSAGES.api_origin_unset,
  api_origin_invalid: SIGN_IN_OUTCOME_MESSAGES.api_origin_invalid,
  no_device: "This installation holds no device that can be used.",
  key_lost: "This device's key is missing. Sign in with GitHub first.",
  key_not_loaded: "The device key is not loaded. Enter its passphrase first.",
  record_unreadable: "The device record of this installation cannot be read.",
  key_store_failed: "The device key could not be used.",
  signed_out: "This device is signed out. Sign in with GitHub first.",
  sign_in_running: "Wait until the sign-in is finished.",
  replacement_pending:
    "The device key of the last sign-in is not confirmed yet. Try again in a few minutes.",
  removal_pending: "The removal of this device waits for the server.",
  record_not_saved:
    "The device record of this installation could not be saved. Try again.",
  no_answer: "The server did not answer. Check the connection and try again.",
  server_error: "The server failed. Try again later.",
  unexpected_response: "The server's answer could not be read. Try again.",
  sign_in_required: "The server asks for a new GitHub sign-in on this device.",
  auth_failed: "The server did not accept this device's key.",
  device_revoked: "This device was removed from its account.",
  device_account_mismatch:
    "This installation belongs to another GitHub account.",
  rate_limited: "Too many requests. Wait a minute and try again.",
  refused: "The server refused the request.",
  failed: "The request failed.",
});

/** The messages of the device actions that the main process refused or that need a note. */
export const DEVICE_ACTION_MESSAGES = Object.freeze({
  busy: "Wait until the sign-in or the current change of the account is finished.",
  notSignedIn: "This installation holds no account.",
  signOutFailed: "The sign-out could not be completed. Try again.",
  signOutNotSaved:
    "The sign-out could not be saved on this computer. This device may be signed in again after a restart of the application.",
  removeFailed: "The device could not be removed. Try again.",
  forgottenAtServer:
    "The account was removed from this installation, and the server removed this device from it.",
  forgottenLocally:
    'The account was removed from this installation only. The server did not remove this device, so it stays listed for that GitHub account, without a key. Whoever owns that account can remove it from another of their devices, with "Remove" in the device list on the Account screen.',
});

/** The message for a device action that did not succeed, or none. */
function deviceActionMessage(
  result:
    | {
        readonly outcome: "refused";
        readonly reason: "busy" | "not_signed_in";
      }
    | { readonly outcome: "failed"; readonly reason: DeviceActionFailure },
): string {
  if (result.outcome === "refused") {
    switch (result.reason) {
      case "busy":
        return DEVICE_ACTION_MESSAGES.busy;
      case "not_signed_in":
        return DEVICE_ACTION_MESSAGES.notSignedIn;
    }
  }
  return DEVICE_ACTION_FAILURE_MESSAGES[result.reason];
}

/** The message after a sign-out; the device state shows a success. */
export function signOutMessage(result: SignOutResult): string | undefined {
  switch (result.outcome) {
    case "signed_out":
    case "pending":
      return undefined;
    case "failed":
      // The code without a cause of its own: the sign-out is not on the disk.
      return result.reason === "failed"
        ? DEVICE_ACTION_MESSAGES.signOutNotSaved
        : deviceActionMessage(result);
    default:
      return deviceActionMessage(result);
  }
}

/** The message after a removal; the device state shows a removal or a pending one. */
export function removeDeviceMessage(
  result: RemoveDeviceResult,
): string | undefined {
  switch (result.outcome) {
    case "removed":
    case "pending":
    case "cancelled":
      return undefined;
    default:
      return deviceActionMessage(result);
  }
}

/**
 * The message after "This is not me": whether the server removed the device
 * or it stays listed for that account (#198), or why nothing was deleted.
 */
export function forgetMessage(result: ForgetResult): string | undefined {
  switch (result.outcome) {
    case "forgotten":
      return result.removedAtServer
        ? DEVICE_ACTION_MESSAGES.forgottenAtServer
        : DEVICE_ACTION_MESSAGES.forgottenLocally;
    case "cancelled":
      return undefined;
    case "refused":
      return result.reason === "busy"
        ? ACTION_MESSAGES.forgetBusy
        : ACTION_MESSAGES.notSignedIn;
    case "failed":
      return ACTION_MESSAGES.forgetFailed;
  }
}
