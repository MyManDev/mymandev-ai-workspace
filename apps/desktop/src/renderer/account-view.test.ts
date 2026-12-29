import { expect, test } from "vitest";
import type { AccountBridge } from "../shared/desktop-bridge.ts";
import {
  type AccountStatus,
  DEVICE_ACTION_FAILURES,
  DEVICE_KEY_STATES,
  DEVICE_STATES,
  SIGN_IN_OUTCOME_CODES,
  START_SIGN_IN_REFUSALS,
  type StartSignInResult,
  UNLOCK_REFUSALS,
} from "../shared/ipc-contract.ts";
import { SIGN_IN_START_COOLDOWN_MS } from "../shared/sign-in-timing.ts";
import { unlockMessage } from "./AccountPanel.tsx";
import {
  ACTION_MESSAGES,
  ANOTHER_BROWSER_DELAY_MS,
  apiOriginProblem,
  AUTH_FAILED_WAIT_MESSAGE,
  canStartSignIn,
  createIdleWaits,
  START_REFUSAL_MESSAGES,
  DEVICE_ACTION_FAILURE_MESSAGES,
  DEVICE_ACTION_MESSAGES,
  DEVICE_KEY_PROBLEM_MESSAGES,
  DEVICE_STATE_MESSAGES,
  describeDeviceKey,
  describeDeviceState,
  describeDeviceStatus,
  describeLastOutcome,
  describeOutcome,
  deviceDailyLimitMessage,
  describeSignInExpiry,
  deviceSignedIn,
  followAccountStatus,
  forgetMessage,
  initialAccountView,
  LEFT_OVER_KEY_MESSAGE,
  nextSignInExpiryChange,
  nextSignInWaitChange,
  offersForget,
  offersRenewal,
  offersSignIn,
  removeDeviceMessage,
  REPLACEMENT_PENDING_ENDED_MESSAGE,
  SIGN_IN_BLOCKED_BY_NOTES_MESSAGE,
  SIGN_IN_OUTCOME_MESSAGES,
  signInLimitedMessage,
  signInReadingTime,
  signInWaitLeft,
  SIGN_IN_RENEWAL_MESSAGES,
  SIGN_IN_RENEWAL_WINDOW_MS,
  signInEndFormat,
  signInRetryAt,
  signInRetryNote,
  signInRetryReading,
  signInTimeFormat,
  signInWaitEnd,
  showsTwoFactorNote,
  signOutMessage,
  startInAnotherBrowser,
  startMessage,
  SYSTEM_RETRY_CLOCK,
  TWO_FACTOR_NOTE,
  tookEffect,
  waitingPairingCode,
  watchSignInRetry,
  type AccountView,
} from "./account-view.ts";
import { describeWait as peopleDescribeWait } from "./people-actions-view.ts";
import { describeWait } from "./wait-text.ts";

const IDLE: AccountStatus = {
  revision: 3,
  account: { kind: "signed_out" },
  signIn: { kind: "idle" },
  lastOutcome: { code: "cancelled" },
  deviceKey: "ready",
  replacementPending: false,
  apiOrigin: "set",
  device: "no_device",
};

const WAITING: AccountStatus = {
  ...IDLE,
  revision: 2,
  signIn: { kind: "waiting", pairingCode: "042137", opened: true },
  lastOutcome: null,
};

test("the time after which a new sign-in can start is the local time of day, in the system's zone and locale by default (#199)", () => {
  const at = Date.parse("2026-11-06T09:30:00.000Z");
  // A zone that is not UTC, so a fixed UTC zone fails here also on a
  // machine whose zone is UTC.
  expect(
    signInTimeFormat({ locale: "en-GB", timeZone: "UTC" }).format(at),
  ).toBe("09:30");
  expect(
    signInTimeFormat({ locale: "en-GB", timeZone: "Asia/Tokyo" }).format(at),
  ).toBe("18:30");

  // The defaults are the system's time zone and the person's locale.
  const system = new Intl.DateTimeFormat().resolvedOptions();
  const defaults = signInTimeFormat().resolvedOptions();
  expect(defaults.timeZone).toBe(system.timeZone);
  expect(defaults.locale).toBe(system.locale);
  expect(defaults.timeStyle).toBe("short");
  expect(defaults.dateStyle).toBeUndefined();
  // Each call makes a new format, so a changed system zone is used.
  expect(signInTimeFormat()).not.toBe(signInTimeFormat());
});

test("a start refused during the grace period of an uncertain sign-in has a note with the time, rounded up to the minute, until then (#199)", () => {
  const utc = signInTimeFormat({ locale: "en-GB", timeZone: "UTC" });
  const refused = (retryAfter?: string): AccountStatus => ({
    ...IDLE,
    replacementPending: true,
    lastOutcome:
      retryAfter === undefined
        ? { code: "replacement_pending" }
        : { code: "replacement_pending", retryAfter },
  });
  const now = Date.parse("2026-11-06T10:00:00.000Z");

  const status = refused("2026-11-06T10:09:30.000Z");
  expect(signInRetryAt(status)).toBe(Date.parse("2026-11-06T10:09:30.000Z"));
  expect(signInRetryNote(status, now, utc)).toBe(
    "A new sign-in can start after 10:10.",
  );
  // A time on the minute is shown as it is.
  expect(signInRetryNote(refused("2026-11-06T10:10:00.000Z"), now, utc)).toBe(
    "A new sign-in can start after 10:10.",
  );
  expect(signInRetryNote(refused("2026-11-06T10:10:00.001Z"), now, utc)).toBe(
    "A new sign-in can start after 10:11.",
  );

  // Until the time has come.
  const at = Date.parse("2026-11-06T10:09:30.000Z");
  expect(signInRetryNote(status, at - 1, utc)).toBeDefined();
  expect(signInRetryNote(status, at, utc)).toBeUndefined();
  expect(signInRetryNote(status, at + 60_000, utc)).toBeUndefined();

  // Not without the time, while a sign-in runs, or for another outcome.
  expect(signInRetryAt(refused())).toBeUndefined();
  expect(signInRetryNote(refused(), now, utc)).toBeUndefined();
  for (const signIn of [
    { kind: "starting" },
    { kind: "completing" },
    WAITING.signIn,
  ] as const) {
    expect(signInRetryAt({ ...status, signIn })).toBeUndefined();
    expect(signInRetryNote({ ...status, signIn }, now, utc)).toBeUndefined();
  }
  expect(signInRetryAt(IDLE)).toBeUndefined();
  expect(signInRetryAt({ ...IDLE, lastOutcome: null })).toBeUndefined();

  // Not once the status no longer reports the pending replacement, for
  // example when it was resolved before that time.
  const resolved = { ...status, replacementPending: false };
  expect(signInRetryAt(resolved)).toBeUndefined();
  expect(signInRetryNote(resolved, now, utc)).toBeUndefined();
});

/** A device whose keys the server refused once, during the wait for a second round (#303). */
function waitingForSecondRound(
  lostKeyWaitEnd: string | undefined,
  lastOutcome: AccountStatus["lastOutcome"] = null,
): AccountStatus {
  return {
    ...IDLE,
    account: {
      kind: "signed_in",
      login: "octocat",
      displayName: "The Octocat",
      deviceId: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3",
      signInExpiresAt: "2026-12-02T10:00:00.000Z",
    },
    device: "auth_failed",
    replacementPending: true,
    lastOutcome,
    ...(lostKeyWaitEnd === undefined ? {} : { lostKeyWaitEnd }),
  };
}

test("during the wait after a first refusal of both keys, the note names its end also before any start, and the later time counts when a refused start names another (#303)", () => {
  const utc = signInTimeFormat({ locale: "en-GB", timeZone: "UTC" });
  const now = Date.parse("2026-11-06T10:00:00.000Z");
  const waiting = waitingForSecondRound("2026-11-06T10:09:30.000Z");

  expect(signInRetryAt(waiting)).toBe(Date.parse("2026-11-06T10:09:30.000Z"));
  expect(signInReadingTime(waiting)).toBe(
    Date.parse("2026-11-06T10:09:30.000Z"),
  );
  expect(signInRetryNote(waiting, now, utc)).toBe(
    "A new sign-in can start after 10:10.",
  );
  expect(
    signInRetryNote(waiting, Date.parse("2026-11-06T10:09:30.000Z"), utc),
  ).toBeUndefined();

  // With a refused start, the later of the two times counts.
  for (const [retryAfter, wait, later] of [
    [
      "2026-11-06T10:09:30.000Z",
      "2026-11-06T10:12:00.000Z",
      "2026-11-06T10:12:00.000Z",
    ],
    [
      "2026-11-06T10:15:00.000Z",
      "2026-11-06T10:12:00.000Z",
      "2026-11-06T10:15:00.000Z",
    ],
  ] as const) {
    expect(
      signInRetryAt(
        waitingForSecondRound(wait, {
          code: "replacement_pending",
          retryAfter,
        }),
      ),
    ).toBe(Date.parse(later));
  }
  // The outcome of another code has no time for the note.
  expect(
    signInRetryAt(
      waitingForSecondRound("2026-11-06T10:09:30.000Z", {
        code: "uncertain_refusal",
        retryAfter: "2026-11-06T10:30:00.000Z",
      }),
    ),
  ).toBe(Date.parse("2026-11-06T10:09:30.000Z"));

  // Not without the pending replacement, while a sign-in runs, or for a
  // time that cannot be read.
  expect(
    signInRetryAt({ ...waiting, replacementPending: false }),
  ).toBeUndefined();
  expect(
    signInRetryAt({ ...waiting, signIn: { kind: "starting" } }),
  ).toBeUndefined();
  expect(signInRetryAt(waitingForSecondRound(undefined))).toBeUndefined();
  expect(signInRetryAt(waitingForSecondRound("later"))).toBeUndefined();
});

test("while the note names a time, the sentence of a refused key asks for no sign-in, and once it has come the sentence asks for one again (#303)", () => {
  const now = Date.parse("2026-11-06T10:00:00.000Z");
  const at = Date.parse("2026-11-06T10:09:30.000Z");
  const waiting = waitingForSecondRound("2026-11-06T10:09:30.000Z");
  const wait = { role: "alert", text: AUTH_FAILED_WAIT_MESSAGE };

  expect(AUTH_FAILED_WAIT_MESSAGE).toBe(
    "The server did not accept this device's key or the new key of the last sign-in. Both are kept and tried once more, in case the server was only briefly unavailable.",
  );
  expect(AUTH_FAILED_WAIT_MESSAGE).not.toMatch(/sign in/iu);
  expect(DEVICE_STATE_MESSAGES.auth_failed).toMatch(/Sign in with GitHub/u);
  expect(describeDeviceStatus(waiting, now)).toEqual(wait);
  expect(describeDeviceStatus(waiting, at - 1)).toEqual(wait);
  // With the time of a refused start too.
  expect(
    describeDeviceStatus(
      waitingForSecondRound(undefined, {
        code: "replacement_pending",
        retryAfter: "2026-11-06T10:09:30.000Z",
      }),
      now,
    ),
  ).toEqual(wait);

  // Once the time has come, without one, or once the replacement was
  // resolved, the sentence of the state is the usual one.
  for (const [status, time] of [
    [waiting, at],
    [waiting, at + 60_000],
    [waitingForSecondRound(undefined), now],
    [{ ...waiting, replacementPending: false }, now],
  ] as const) {
    expect(describeDeviceStatus(status, time)).toEqual(
      describeDeviceState("auth_failed"),
    );
  }
  // Every other state keeps its sentence, also with a time.
  for (const device of DEVICE_STATES.filter(
    (state) => state !== "auth_failed",
  )) {
    expect(describeDeviceStatus({ ...waiting, device }, now)).toEqual(
      describeDeviceState(device),
    );
  }
});

test("the status's end of the wait counts only while the panel offers a sign-in, and the time of a refused start counts as before (#303)", () => {
  const utc = signInTimeFormat({ locale: "en-GB", timeZone: "UTC" });
  const now = Date.parse("2026-11-06T10:00:00.000Z");
  // After a restart during the wait, the device can be signed in until its
  // first round: the panel offers no sign-in, so no note names a time.
  const signedIn: AccountStatus = {
    ...waitingForSecondRound("2026-11-06T10:09:30.000Z"),
    device: "signed_in",
  };
  expect(offersSignIn(signedIn)).toBe(false);
  expect(signInRetryAt(signedIn)).toBeUndefined();
  expect(signInRetryNote(signedIn, now, utc)).toBeUndefined();
  for (const device of DEVICE_STATES) {
    const status = { ...signedIn, device };
    expect(signInRetryAt(status) !== undefined, device).toBe(
      offersSignIn(status),
    );
  }

  // A refused start's time counts whether the panel offers a sign-in or
  // not, as for the grace period (#199).
  const refused: AccountStatus = {
    ...signedIn,
    lastOutcome: {
      code: "replacement_pending",
      retryAfter: "2026-11-06T10:05:00.000Z",
    },
  };
  expect(signInRetryAt(refused)).toBe(Date.parse("2026-11-06T10:05:00.000Z"));
  expect(signInRetryNote(refused, now, utc)).toBe(
    "A new sign-in can start after 10:05.",
  );
});

test("a start refused with a time says that it cannot start until then, and that it can once the note shows no time any more (#303)", () => {
  const now = Date.parse("2026-11-06T10:00:00.000Z");
  const at = Date.parse("2026-11-06T10:09:30.000Z");
  const refusal = {
    role: "alert",
    text: SIGN_IN_OUTCOME_MESSAGES.replacement_pending,
  };
  const ended = { role: "status", text: REPLACEMENT_PENDING_ENDED_MESSAGE };
  const refused = waitingForSecondRound(undefined, {
    code: "replacement_pending",
    retryAfter: "2026-11-06T10:09:30.000Z",
  });

  expect(REPLACEMENT_PENDING_ENDED_MESSAGE).toBe(
    "The sign-in did not start, because the device key of the last sign-in was not confirmed yet. A new sign-in can start now.",
  );
  expect(describeLastOutcome(refused, now)).toEqual(refusal);
  expect(describeLastOutcome(refused, at - 1)).toEqual(refusal);
  expect(describeLastOutcome(refused, at)).toEqual(ended);
  expect(describeLastOutcome(refused, at + 60_000)).toEqual(ended);
  // The note's time counts, which can be later than the outcome's own.
  const later = { ...refused, lostKeyWaitEnd: "2026-11-06T10:12:00.000Z" };
  expect(describeLastOutcome(later, at + 60_000)).toEqual(refusal);
  expect(
    describeLastOutcome(later, Date.parse("2026-11-06T10:12:00.000Z")),
  ).toEqual(ended);
  // Once the replacement was resolved, for example when a key authenticated
  // and the device is signed in again, the refusal no longer holds and is
  // not shown, before that time and after it.
  for (const time of [now, at + 60_000]) {
    expect(
      describeLastOutcome(
        { ...refused, device: "signed_in", replacementPending: false },
        time,
      ),
    ).toBeUndefined();
    expect(
      describeLastOutcome({ ...later, replacementPending: false }, time),
    ).toBeUndefined();
  }

  // Without a time the refusal stays, and every other outcome reads as
  // `describeOutcome` says.
  const plain = waitingForSecondRound(undefined, {
    code: "replacement_pending",
  });
  expect(describeLastOutcome(plain, at + 60_000)).toEqual(refusal);
  for (const code of SIGN_IN_OUTCOME_CODES) {
    if (code === "signed_in") {
      // Shown only while the device is signed in, see below.
      continue;
    }
    const outcome = { code };
    expect(describeLastOutcome({ ...IDLE, lastOutcome: outcome }, now)).toEqual(
      describeOutcome(outcome, now),
    );
  }
  // Nothing before the first outcome or while a sign-in runs.
  expect(describeLastOutcome({ ...IDLE, lastOutcome: null }, now)).toBe(
    undefined,
  );
  expect(
    describeLastOutcome({ ...refused, signIn: { kind: "starting" } }, now),
  ).toBeUndefined();
});

test("no outcome asks for a new sign-in while unreadable notes and a pending replacement let none start", () => {
  const now = Date.parse("2026-11-06T10:00:00.000Z");
  const known: AccountStatus = {
    ...IDLE,
    account: { kind: "hidden" },
    device: "unavailable",
    replacementPending: true,
  };
  const pending: AccountStatus = { ...known, deviceNotes: "unreadable" };
  const asksForStart = /start(ing)? (it|the sign-in) again/i;

  expect(SIGN_IN_BLOCKED_BY_NOTES_MESSAGE).toBe(
    "The last sign-in did not finish, and a new one cannot start before the notes about this device can be read.",
  );
  for (const code of SIGN_IN_OUTCOME_CODES) {
    const outcome = { code };
    const status = { ...pending, lastOutcome: outcome };
    const usual = describeOutcome(outcome, now);
    if (code === "signed_in") {
      // Shown only while the device is signed in, see below.
      continue;
    }
    expect(describeLastOutcome(status, now), code).toEqual(
      asksForStart.test(usual.text) && !offersSignIn(status)
        ? { role: "alert", text: SIGN_IN_BLOCKED_BY_NOTES_MESSAGE }
        : usual,
    );
    // While the notes are not the reason, the outcome says what happened.
    expect(
      describeLastOutcome({ ...known, lastOutcome: outcome }, now),
      code,
    ).toEqual(usual);
  }

  // Neither does the wait of a limit.
  const limited = {
    code: "uncertain_refusal",
    retryAfter: "2026-11-06T10:09:30.000Z",
  } as const;
  expect(describeOutcome(limited, now).text).toMatch(asksForStart);
  expect(
    describeLastOutcome({ ...pending, lastOutcome: limited }, now),
  ).toEqual({ role: "alert", text: SIGN_IN_BLOCKED_BY_NOTES_MESSAGE });
});

test("the outcome of a sign-in that succeeded is shown only while the device is signed in", () => {
  const now = Date.parse("2026-11-06T10:00:00.000Z");
  const outcome = { code: "signed_in" } as const;
  const signedIn: AccountStatus = {
    ...IDLE,
    account: {
      kind: "signed_in",
      login: "octocat",
      displayName: "The Octocat",
      deviceId: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3",
      signInExpiresAt: "2026-12-02T10:00:00.000Z",
    },
    device: "signed_in",
    lastOutcome: outcome,
  };
  expect(describeLastOutcome(signedIn, now)).toEqual({
    role: "status",
    text: SIGN_IN_OUTCOME_MESSAGES.signed_in,
  });

  // The device state can change after the sign-in, for example when the
  // server asks for a new one; the outcome does not change with it.
  expect(
    DEVICE_STATES.filter(
      (device) =>
        describeLastOutcome({ ...signedIn, device }, now) !== undefined,
    ),
  ).toEqual(["signed_in"]);
  // After a removal, the status holds no account either.
  for (const device of ["removed", "revoked"] as const) {
    expect(
      describeLastOutcome(
        { ...signedIn, account: { kind: "signed_out" }, device },
        now,
      ),
      device,
    ).toBeUndefined();
  }
});

test("the outcome of a sign-in with another account is not shown once the device was removed or revoked", () => {
  const now = Date.parse("2026-11-06T10:00:00.000Z");
  const status: AccountStatus = {
    ...IDLE,
    lastOutcome: { code: "device_account_mismatch", deviceLogin: "octocat" },
  };
  // Any account may sign in then; in every other state, the installation
  // still belongs to its account.
  expect(
    DEVICE_STATES.filter(
      (device) => describeLastOutcome({ ...status, device }, now) === undefined,
    ).toSorted(),
  ).toEqual(["removed", "revoked"]);
  expect(
    describeLastOutcome({ ...status, device: "signed_out" }, now)?.text,
  ).toContain("octocat");
});

/** A clock whose time the test sets and whose timers fire when the test says so. */
function fakeRetryClock(start: number) {
  const timers: { run: () => void; delayMs: number }[] = [];
  const clock = {
    time: start,
    timers,
    now: () => clock.time,
    setTimer: (run: () => void, delayMs: number) => {
      const timer = { run, delayMs };
      timers.push(timer);
      return () => {
        const index = timers.indexOf(timer);
        if (index >= 0) {
          timers.splice(index, 1);
        }
      };
    },
    /** The delays of the timers that run. */
    delays: () => timers.map((timer) => timer.delayMs),
    /** Fires the one timer that runs, at the time that the test set. */
    fire: () => {
      expect(timers).toHaveLength(1);
      timers.shift()?.run();
    },
  };
  return clock;
}

test("the panel's clock is read again when the note ends, and a time at or after it arms no timer (#199)", () => {
  const at = Date.parse("2026-11-06T10:09:30.000Z");
  const times: number[] = [];
  const onTime = (time: number) => times.push(time);

  // A timer until the time, counted from the clock's reading.
  const clock = fakeRetryClock(at - 570_000);
  watchSignInRetry(at, clock.time, onTime, clock);
  expect(clock.delays()).toEqual([570_000]);
  clock.time = at;
  clock.fire();
  expect(times).toEqual([at]);
  expect(clock.delays()).toEqual([]);

  // With that time, or a later one, or without a time, nothing is armed,
  // so the time passed on does not arm timers of no delay again and again.
  for (const now of [at, at + 1, at + 3_600_000]) {
    watchSignInRetry(at, now, onTime, clock);
  }
  watchSignInRetry(undefined, at - 570_000, onTime, clock);
  expect(clock.delays()).toEqual([]);
  expect(times).toEqual([at]);

  // A `now` that the panel read long ago does not lengthen the wait: the
  // delay counts from the clock. When the clock is already at the time, the
  // timer has no delay and passes the time on.
  const stale = fakeRetryClock(at - 60_000);
  watchSignInRetry(at, at - 3_600_000, onTime, stale);
  expect(stale.delays()).toEqual([60_000]);
  const past = fakeRetryClock(at + 5_000);
  watchSignInRetry(at, at - 60_000, onTime, past);
  expect(past.delays()).toEqual([0]);
  past.fire();
  expect(times).toEqual([at, at + 5_000]);
  expect(past.delays()).toEqual([]);
});

test("a clock that still reads earlier when the timer fires gets the timer again for the rest (#199)", () => {
  const at = Date.parse("2026-11-06T10:09:30.000Z");
  const times: number[] = [];
  const clock = fakeRetryClock(at - 570_000);
  watchSignInRetry(at, clock.time, (time) => times.push(time), clock);

  // The wall clock trails the timer by a millisecond.
  clock.time = at - 1;
  clock.fire();
  expect(times).toEqual([]);
  expect(clock.delays()).toEqual([1]);

  // The clock was set back by an hour meanwhile.
  clock.time = at - 3_600_000;
  clock.fire();
  expect(times).toEqual([]);
  expect(clock.delays()).toEqual([3_600_000]);

  clock.time = at + 2;
  clock.fire();
  expect(times).toEqual([at + 2]);
  expect(clock.delays()).toEqual([]);

  // A clock set back further than `setTimeout` can wait (it runs a longer
  // delay at once) waits as long as it can, and then again.
  const far = fakeRetryClock(at - 30 * 24 * 3_600_000);
  watchSignInRetry(at, far.time, (time) => times.push(time), far);
  expect(far.delays()).toEqual([2_147_483_647]);
  far.time += 2_147_483_647;
  far.fire();
  expect(far.delays()).toEqual([30 * 24 * 3_600_000 - 2_147_483_647]);
  expect(times).toEqual([at + 2]);
});

test("stopping the watch stops the timer that runs, also one armed again (#199)", () => {
  const at = Date.parse("2026-11-06T10:09:30.000Z");
  const times: number[] = [];
  const clock = fakeRetryClock(at - 570_000);

  const stop = watchSignInRetry(
    at,
    clock.time,
    (time) => times.push(time),
    clock,
  );
  expect(clock.delays()).toEqual([570_000]);
  stop();
  expect(clock.delays()).toEqual([]);

  const again = watchSignInRetry(
    at,
    clock.time,
    (time) => times.push(time),
    clock,
  );
  clock.time = at - 1;
  clock.fire();
  expect(clock.delays()).toEqual([1]);
  again();
  expect(clock.delays()).toEqual([]);
  // Stopping twice, or a watch that armed nothing, is harmless.
  again();
  watchSignInRetry(undefined, clock.time, (time) => times.push(time), clock)();
  expect(times).toEqual([]);
});

test("the panel's clock is read again whenever the time of the note changes, so a note shows after the clock was set back (#204)", () => {
  const utc = signInTimeFormat({ locale: "en-GB", timeZone: "UTC" });
  const refused = (retryAt: number): AccountStatus => ({
    ...IDLE,
    replacementPending: true,
    lastOutcome: {
      code: "replacement_pending",
      retryAfter: new Date(retryAt).toISOString(),
    },
  });
  const first = Date.parse("2026-11-06T10:09:30.000Z");
  const clock = fakeRetryClock(first - 570_000);
  const read = signInRetryReading(undefined, first, clock);
  expect(read).toEqual({ retryAt: first, now: first - 570_000 });

  // The same time keeps the reading; the clock is not read.
  clock.time = first - 60_000;
  expect(signInRetryReading(read, first, clock)).toBe(read);

  // The note ended: the watch passed on a reading at its time. Then the
  // clock is set back by two hours, and a later start is refused with a
  // time before that reading.
  const ended = { retryAt: first, now: first + 1_000 };
  clock.time = first - 2 * 3_600_000;
  const second = clock.time + 570_000;
  expect(signInRetryNote(refused(second), ended.now, utc)).toBeUndefined();
  const again = signInRetryReading(ended, second, clock);
  expect(again).toEqual({ retryAt: second, now: clock.time });
  expect(signInRetryNote(refused(second), again.now, utc)).toBe(
    "A new sign-in can start after 08:19.",
  );

  // Also when the time goes away, for example while a sign-in starts, and
  // comes back.
  clock.time += 1_000;
  const none = signInRetryReading(again, undefined, clock);
  expect(none).toEqual({ retryAt: undefined, now: clock.time });
  expect(signInRetryReading(none, undefined, clock)).toBe(none);
  clock.time += 1_000;
  expect(signInRetryReading(none, second, clock)).toEqual({
    retryAt: second,
    now: clock.time,
  });
});

test("the system's clock runs its timer once, and its stop keeps it from running (#199)", async () => {
  const runs: string[] = [];
  SYSTEM_RETRY_CLOCK.setTimer(() => runs.push("kept"), 1);
  const stop = SYSTEM_RETRY_CLOCK.setTimer(() => runs.push("stopped"), 1);
  stop();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(runs).toEqual(["kept"]);
  const before = Date.now();
  const read = SYSTEM_RETRY_CLOCK.now();
  expect(read).toBeGreaterThanOrEqual(before);
  expect(read).toBeLessThanOrEqual(Date.now());
});

/** The start and cancel of the bridge, with answers that the test gives. */
function fakeAccount() {
  const fake = {
    log: [] as string[],
    cancel: async (): Promise<boolean> => true,
    start: async (): Promise<StartSignInResult> => ({ outcome: "started" }),
  };
  const account: Pick<AccountBridge, "startSignIn" | "cancelSignIn"> = {
    startSignIn: (options) => {
      fake.log.push(`start ${JSON.stringify(options)}`);
      return fake.start();
    },
    cancelSignIn: () => {
      fake.log.push("cancel");
      return fake.cancel();
    },
  };
  return Object.assign(fake, { account });
}

async function settle(): Promise<void> {
  for (let index = 0; index < 10; index += 1) {
    await Promise.resolve();
  }
}

test("the view starts pending with the bridge and unavailable without it", () => {
  expect(initialAccountView(true)).toEqual({ kind: "pending" });
  expect(initialAccountView(false)).toEqual({ kind: "unavailable" });
});

test("every outcome code has its own message, and only a success or a cancel is not an alert", () => {
  expect(Object.keys(SIGN_IN_OUTCOME_MESSAGES).sort()).toEqual(
    [...SIGN_IN_OUTCOME_CODES].sort(),
  );
  const texts = SIGN_IN_OUTCOME_CODES.map(
    (code) => describeOutcome({ code }, 0).text,
  );
  expect(new Set(texts).size).toBe(texts.length);
  for (const code of SIGN_IN_OUTCOME_CODES) {
    expect(describeOutcome({ code }, 0).role, code).toBe(
      code === "signed_in" || code === "cancelled" ? "status" : "alert",
    );
  }
});

test("the account's limit of active devices says to remove a device on another device, and names no wait (#255)", () => {
  const message = describeOutcome({ code: "device_limit" }, 0);
  expect(message).toEqual({
    role: "alert",
    text: "This account already has as many active devices as it allows, so this device cannot be added. On another of your devices, remove a device that you no longer use in the Devices section of the Account screen, then sign in here again.",
  });
  expect(message.text).not.toMatch(/Try again|wait/iu);
});

test("a sign-in that a held key file stopped names the reason and says to start it again", () => {
  expect(describeOutcome({ code: "key_file_held" }, 0)).toEqual({
    role: "alert",
    text: "Another program, for example a backup or a virus scanner, holds a file of the application, so the sign-in was stopped. Start it again in a moment.",
  });
});

/** When the answer of the limit tests arrived, and the end of its wait. */
const LIMITED_AT = Date.parse("2026-11-14T10:00:00.000Z");
const limited = (
  code: "device_daily_limit" | "uncertain_refusal",
  ms: number,
) => ({ code, retryAfter: new Date(LIMITED_AT + ms).toISOString() }) as const;

test("the daily limit of new devices says how long to wait, from the clock, and says nothing uncertain (#269)", () => {
  const outcome = limited("device_daily_limit", 86_000_000);
  expect(describeOutcome(outcome, LIMITED_AT)).toEqual({
    role: "alert",
    text: "This account has added as many new devices as it may in one day. Try again in about 24 hours.",
  });
  // The refusal is certain, so nothing about an unknown outcome, and the
  // route's limit is not named.
  expect(describeOutcome(outcome, LIMITED_AT).text).not.toMatch(
    /does not show|safe|network/iu,
  );
  // What is left is counted from the clock, so the text does not go stale.
  expect(describeOutcome(outcome, LIMITED_AT + 20 * 3_600_000).text).toBe(
    "This account has added as many new devices as it may in one day. Try again in about 4 hours.",
  );
  expect(describeOutcome(outcome, LIMITED_AT + 85_400_000).text).toBe(
    deviceDailyLimitMessage(600_000),
  );
  expect(deviceDailyLimitMessage(600_000)).toContain(
    "Try again in about 10 minutes.",
  );
  // Once the time has come, and without a time, the sentence has no wait.
  const plain =
    "This account has added as many new devices as it may in one day.";
  expect(SIGN_IN_OUTCOME_MESSAGES.device_daily_limit).toBe(plain);
  for (const now of [LIMITED_AT + 86_000_000, LIMITED_AT + 90_000_000]) {
    expect(describeOutcome(outcome, now)).toEqual({
      role: "alert",
      text: plain,
    });
  }
  expect(describeOutcome(outcome, LIMITED_AT + 85_999_999).text).toBe(
    `${plain} Try again in about 1 minute.`,
  );
  expect(describeOutcome({ code: "device_daily_limit" }, LIMITED_AT).text).toBe(
    plain,
  );
});

test("an uncertain refusal with the wait of rate_limited says how long to wait, names the route's limit only, and still does not say whether the sign-in was completed (#269)", () => {
  const outcome = limited("uncertain_refusal", 600_000);
  expect(describeOutcome(outcome, LIMITED_AT)).toEqual({
    role: "alert",
    text: "The server is limiting sign-ins for now: too many sign-ins came from this network. Its answer does not show whether the sign-in was completed. Try again in about 10 minutes; starting it again then is safe.",
  });
  // The daily limit of new devices has its own outcome now.
  expect(describeOutcome(outcome, LIMITED_AT).text).not.toMatch(
    /device|one day/iu,
  );
  // What is left is counted from the clock.
  expect(describeOutcome(outcome, LIMITED_AT + 420_000).text).toBe(
    signInLimitedMessage(180_000),
  );
  expect(signInLimitedMessage(180_000)).toContain(
    "Try again in about 3 minutes;",
  );
  // Once the time has come, and without a time, the message is the one of
  // every uncertain refusal.
  for (const now of [LIMITED_AT + 600_000, LIMITED_AT + 3_600_000]) {
    expect(describeOutcome(outcome, now).text).toBe(
      SIGN_IN_OUTCOME_MESSAGES.uncertain_refusal,
    );
  }
  expect(describeOutcome({ code: "uncertain_refusal" }, LIMITED_AT).text).toBe(
    SIGN_IN_OUTCOME_MESSAGES.uncertain_refusal,
  );
});

test("the wait of a limited sign-in is rounded up in the words of the other screens, and never counts seconds (#269)", () => {
  // Rounded up, so that a start after the wait is not refused again.
  const waits: [number, string][] = [
    [600_000, "10 minutes"],
    [3_600_000, "1 hour"],
    [3_660_000, "2 hours"],
    [90_000, "2 minutes"],
    // Below a minute it stays a minute: the message is an alert, and a
    // count of seconds would announce it again every second.
    [60_000, "1 minute"],
    [30_000, "1 minute"],
    [1, "1 minute"],
  ];
  for (const [ms, wait] of waits) {
    expect(signInLimitedMessage(ms)).toContain(`Try again in about ${wait};`);
    expect(deviceDailyLimitMessage(ms)).toContain(
      `Try again in about ${wait}.`,
    );
  }
  for (const ms of [
    60_000, 61_000, 3_599_000, 3_600_000, 3_601_000, 86_400_000, 604_800_000,
  ]) {
    expect(signInLimitedMessage(ms)).toContain(
      `Try again in about ${describeWait(ms)};`,
    );
  }
  // One function for every screen: the People screen's is the same one.
  expect(peopleDescribeWait).toBe(describeWait);
});

test("what is left of a limit's wait is read from the outcome's time, with the two limit codes only (#269)", () => {
  const at = new Date(LIMITED_AT + 600_000).toISOString();
  for (const code of ["device_daily_limit", "uncertain_refusal"] as const) {
    expect(signInWaitLeft({ code, retryAfter: at }, LIMITED_AT)).toBe(600_000);
    expect(signInWaitLeft({ code, retryAfter: at }, LIMITED_AT + 599_999)).toBe(
      1,
    );
    expect(
      signInWaitLeft({ code, retryAfter: at }, LIMITED_AT + 600_000),
    ).toBeUndefined();
    expect(signInWaitLeft({ code }, LIMITED_AT)).toBeUndefined();
    // A time that cannot be read names no wait.
    expect(
      signInWaitLeft({ code, retryAfter: "soon" }, LIMITED_AT),
    ).toBeUndefined();
  }
  // The time of `replacement_pending` belongs to its own note (#199), and
  // no other code carries one.
  for (const code of SIGN_IN_OUTCOME_CODES) {
    if (code === "device_daily_limit" || code === "uncertain_refusal") {
      continue;
    }
    expect(signInWaitLeft({ code, retryAfter: at }, LIMITED_AT), code).toBe(
      undefined,
    );
    expect(describeOutcome({ code, retryAfter: at }, LIMITED_AT).text).toBe(
      SIGN_IN_OUTCOME_MESSAGES[code],
    );
  }
});

test("the clock is read again each time the wait of a limited sign-in reads differently, down to its end (#269)", () => {
  for (const code of ["device_daily_limit", "uncertain_refusal"] as const) {
    const status = (ms: number): AccountStatus => ({
      ...IDLE,
      lastOutcome: limited(code, ms),
    });
    // 9 minutes and 30 seconds read "10 minutes" until 9 minutes are left.
    expect(nextSignInWaitChange(status(570_000), LIMITED_AT)).toBe(
      LIMITED_AT + 30_000,
    );
    // At a whole minute, the next one.
    expect(nextSignInWaitChange(status(600_000), LIMITED_AT)).toBe(
      LIMITED_AT + 60_000,
    );
    // In the last minute, the end, where the message drops the wait.
    expect(nextSignInWaitChange(status(600_000), LIMITED_AT + 540_000)).toBe(
      LIMITED_AT + 600_000,
    );
    expect(nextSignInWaitChange(status(600_000), LIMITED_AT + 599_999)).toBe(
      LIMITED_AT + 600_000,
    );
    // Nothing after the end, without a time, or while a sign-in runs.
    expect(
      nextSignInWaitChange(status(600_000), LIMITED_AT + 600_000),
    ).toBeUndefined();
    expect(
      nextSignInWaitChange({ ...IDLE, lastOutcome: { code } }, LIMITED_AT),
    ).toBeUndefined();
    expect(
      nextSignInWaitChange(
        { ...status(600_000), signIn: { kind: "starting" } },
        LIMITED_AT,
      ),
    ).toBeUndefined();
  }
  expect(
    nextSignInWaitChange({ ...IDLE, lastOutcome: null }, LIMITED_AT),
  ).toBeUndefined();

  // Followed with the panel's watch, the text is never stale: every reading
  // lies on a change of the text, and the last one is the end.
  const status: AccountStatus = {
    ...IDLE,
    lastOutcome: limited("uncertain_refusal", 150_000),
  };
  const clock = fakeRetryClock(LIMITED_AT);
  const texts: string[] = [];
  let now = LIMITED_AT;
  for (let step = 0; step < 10; step += 1) {
    if (status.lastOutcome !== null) {
      texts.push(describeOutcome(status.lastOutcome, now).text);
    }
    const change = nextSignInWaitChange(status, now);
    if (change === undefined) {
      break;
    }
    let later: number | undefined;
    watchSignInRetry(change, now, (time) => (later = time), clock);
    clock.time = change;
    clock.fire();
    expect(later).toBe(change);
    now = change;
  }
  expect(texts).toEqual([
    signInLimitedMessage(180_000),
    signInLimitedMessage(120_000),
    signInLimitedMessage(60_000),
    SIGN_IN_OUTCOME_MESSAGES.uncertain_refusal,
  ]);
});

test("the panel holds its clock reading for the end of a limit's wait as for the time of the retry note (#269)", () => {
  const end = LIMITED_AT + 600_000;
  for (const code of ["device_daily_limit", "uncertain_refusal"] as const) {
    const status: AccountStatus = {
      ...IDLE,
      lastOutcome: limited(code, 600_000),
    };
    expect(signInWaitEnd(status)).toBe(end);
    expect(signInReadingTime(status)).toBe(end);
    // The time does not depend on the clock: it stays after it has passed,
    // so the reading is not made again and again then.
    expect(signInRetryAt(status)).toBeUndefined();
    // While a sign-in runs, the outcome is hidden.
    for (const signIn of [
      { kind: "starting" },
      { kind: "completing" },
      WAITING.signIn,
    ] as const) {
      expect(signInReadingTime({ ...status, signIn })).toBeUndefined();
    }
    // Without a time, and for a time that cannot be read: undefined, never
    // NaN, which differs from itself and would read the clock at every
    // render.
    expect(
      signInReadingTime({ ...IDLE, lastOutcome: { code } }),
    ).toBeUndefined();
    expect(
      signInReadingTime({ ...IDLE, lastOutcome: { code, retryAfter: "soon" } }),
    ).toBeUndefined();
  }
  expect(signInReadingTime({ ...IDLE, lastOutcome: null })).toBeUndefined();
  expect(signInReadingTime(IDLE)).toBeUndefined();
  // No other code's time is the end of a wait.
  for (const code of SIGN_IN_OUTCOME_CODES) {
    if (code === "device_daily_limit" || code === "uncertain_refusal") {
      continue;
    }
    expect(
      signInWaitEnd({
        ...IDLE,
        lastOutcome: { code, retryAfter: new Date(end).toISOString() },
      }),
      code,
    ).toBeUndefined();
  }
  // The time of the retry note (#199) is still the reading's time.
  const graced: AccountStatus = {
    ...IDLE,
    replacementPending: true,
    lastOutcome: {
      code: "replacement_pending",
      retryAfter: new Date(end).toISOString(),
    },
  };
  expect(signInRetryAt(graced)).toBe(end);
  expect(signInWaitEnd(graced)).toBeUndefined();
  expect(signInReadingTime(graced)).toBe(end);
});

test("a limit's wait never counts from a clock reading that was made before its outcome arrived, also after the clock was set back (#269)", () => {
  // A reading two hours old, made while no outcome had a time.
  const clock = fakeRetryClock(LIMITED_AT - 2 * 3_600_000);
  const old = signInRetryReading(undefined, signInReadingTime(IDLE), clock);
  expect(old).toEqual({ retryAt: undefined, now: LIMITED_AT - 2 * 3_600_000 });

  // The daily limit refuses, with 23 hours left. From the old reading the
  // text would say 25 hours.
  clock.time = LIMITED_AT;
  const daily: AccountStatus = {
    ...IDLE,
    lastOutcome: limited("device_daily_limit", 23 * 3_600_000),
  };
  expect(
    describeOutcome(limited("device_daily_limit", 23 * 3_600_000), old.now)
      .text,
  ).toBe(deviceDailyLimitMessage(25 * 3_600_000));
  const read = signInRetryReading(old, signInReadingTime(daily), clock);
  expect(read).toEqual({
    retryAt: LIMITED_AT + 23 * 3_600_000,
    now: LIMITED_AT,
  });
  expect(
    describeOutcome(limited("device_daily_limit", 23 * 3_600_000), read.now)
      .text,
  ).toBe(
    "This account has added as many new devices as it may in one day. Try again in about 23 hours.",
  );
  // Held for the same outcome: the clock is not read at every render.
  clock.time = LIMITED_AT + 5_000;
  expect(signInRetryReading(read, signInReadingTime(daily), clock)).toBe(read);
  // While the next sign-in runs there is no time, and its outcome gets a
  // reading of its own.
  const none = signInRetryReading(
    read,
    signInReadingTime({ ...daily, signIn: { kind: "starting" } }),
    clock,
  );
  expect(none).toEqual({ retryAt: undefined, now: LIMITED_AT + 5_000 });

  // The clock was set back by a day after a reading, and then the route's
  // limit refuses with 10 minutes left: the end lies before that reading.
  const ahead = signInRetryReading(
    undefined,
    undefined,
    fakeRetryClock(LIMITED_AT + 86_400_000),
  );
  const route: AccountStatus = {
    ...IDLE,
    lastOutcome: limited("uncertain_refusal", 600_000),
  };
  // From the earlier reading, the message has no wait, and no timer runs.
  expect(
    describeOutcome(limited("uncertain_refusal", 600_000), ahead.now).text,
  ).toBe(SIGN_IN_OUTCOME_MESSAGES.uncertain_refusal);
  expect(nextSignInWaitChange(route, ahead.now)).toBeUndefined();
  // The new outcome's time reads the clock again, as #204 does for a note.
  const back = signInRetryReading(
    ahead,
    signInReadingTime(route),
    fakeRetryClock(LIMITED_AT),
  );
  expect(back).toEqual({ retryAt: LIMITED_AT + 600_000, now: LIMITED_AT });
  expect(
    describeOutcome(limited("uncertain_refusal", 600_000), back.now).text,
  ).toBe(signInLimitedMessage(600_000));
  expect(nextSignInWaitChange(route, back.now)).toBe(LIMITED_AT + 60_000);
});

test("an account mismatch names the installation's login when the main process sent it", () => {
  expect(
    describeOutcome(
      { code: "device_account_mismatch", deviceLogin: "hubot" },
      0,
    ),
  ).toEqual({
    role: "alert",
    text: "This installation belongs to the GitHub account hubot. Sign in with that account.",
  });
  expect(describeOutcome({ code: "device_account_mismatch" }, 0).text).toBe(
    SIGN_IN_OUTCOME_MESSAGES.device_account_mismatch,
  );
});

test("every key state that blocks the key has a message", () => {
  expect(Object.keys(DEVICE_KEY_PROBLEM_MESSAGES).sort()).toEqual(
    DEVICE_KEY_STATES.filter(
      (state) =>
        state !== "loading" &&
        state !== "ready" &&
        state !== "passphrase_required",
    ).sort(),
  );
});

test("an unreadable key that is left over asks for a sign-in instead of a restart", () => {
  const status: AccountStatus = { ...IDLE, deviceKey: "unreadable" };
  expect(describeDeviceKey({ ...status, device: "no_device" })).toBe(
    LEFT_OVER_KEY_MESSAGE,
  );
  expect(describeDeviceKey({ ...status, device: "key_not_loaded" })).toBe(
    DEVICE_KEY_PROBLEM_MESSAGES.unreadable,
  );
  expect(
    describeDeviceKey({ ...status, device: "no_device", deviceKey: "corrupt" }),
  ).toBe(DEVICE_KEY_PROBLEM_MESSAGES.corrupt);
  for (const deviceKey of [
    "loading",
    "ready",
    "passphrase_required",
  ] as const) {
    expect(describeDeviceKey({ ...status, deviceKey })).toBeUndefined();
  }
});

test("a server address problem disables the sign-in with its message", () => {
  expect(apiOriginProblem("set")).toBeUndefined();
  expect(apiOriginProblem("unset")).toBe(
    SIGN_IN_OUTCOME_MESSAGES.api_origin_unset,
  );
  expect(apiOriginProblem("invalid")).toBe(
    SIGN_IN_OUTCOME_MESSAGES.api_origin_invalid,
  );
});

test("every unlock result has a message, or none when the status says it", () => {
  expect(unlockMessage({ outcome: "unlocked" })).toBeUndefined();
  expect(unlockMessage({ outcome: "failed" })).toBeUndefined();
  expect(
    UNLOCK_REFUSALS.map((reason) =>
      unlockMessage({ outcome: "refused", reason }),
    ),
  ).toEqual([
    ACTION_MESSAGES.unlockNotRequired,
    ACTION_MESSAGES.unlockBusy,
    ACTION_MESSAGES.wrongPassphrase,
    ACTION_MESSAGES.passphraseInvalid,
    ACTION_MESSAGES.unlockTooSoon,
  ]);
});

test("every refused start has its own message", () => {
  expect(Object.keys(START_REFUSAL_MESSAGES).sort()).toEqual(
    [...START_SIGN_IN_REFUSALS].sort(),
  );
  const texts = Object.values(START_REFUSAL_MESSAGES);
  expect(new Set(texts).size).toBe(texts.length);
  for (const reason of START_SIGN_IN_REFUSALS) {
    expect(startMessage({ outcome: "refused", reason })).toBe(
      START_REFUSAL_MESSAGES[reason],
    );
  }
  expect(startMessage({ outcome: "started" })).toBeUndefined();
  expect(startMessage({ outcome: "failed", code: "failed" })).toBeUndefined();
  expect(startMessage(undefined)).toBeUndefined();
});

test("another browser without an open sign-in starts at once, with the option and without a cancel", async () => {
  const fake = fakeAccount();
  const waits = createIdleWaits();

  await expect(
    startInAnotherBrowser(fake.account, false, waits.wait),
  ).resolves.toEqual({ outcome: "started" });
  expect(fake.log).toEqual(['start {"browser":"other"}']);

  // The main process's refusal reaches the panel as it is.
  fake.start = async () => ({ outcome: "refused", reason: "too_soon" });
  await expect(
    startInAnotherBrowser(fake.account, false, waits.wait),
  ).resolves.toEqual({ outcome: "refused", reason: "too_soon" });
});

test("another browser while a sign-in waits cancels it first and starts once it ended as cancelled", async () => {
  const fake = fakeAccount();
  const waits = createIdleWaits();

  const result = startInAnotherBrowser(fake.account, true, waits.wait);
  await settle();
  expect(fake.log).toEqual(["cancel"]);

  // A status that is not idle yet starts nothing.
  waits.status(WAITING);
  await settle();
  expect(fake.log).toEqual(["cancel"]);

  waits.status(IDLE);
  await expect(result).resolves.toEqual({ outcome: "started" });
  expect(fake.log).toEqual(["cancel", 'start {"browser":"other"}']);
});

test("another browser waits for the cancel's outcome before it cancels, so that an outcome before the answer is not missed", async () => {
  const fake = fakeAccount();
  const waits = createIdleWaits();
  fake.cancel = async () => {
    // The status of the cancelled sign-in arrives before the answer.
    waits.status(IDLE);
    return true;
  };

  const result = startInAnotherBrowser(fake.account, true, waits.wait);
  await settle();
  expect(fake.log).toEqual(["cancel", 'start {"browser":"other"}']);
  await expect(result).resolves.toEqual({ outcome: "started" });
});

test("another browser starts nothing when the waiting sign-in ended otherwise or had already ended", async () => {
  const fake = fakeAccount();
  const waits = createIdleWaits();

  // The browser posted meanwhile, and the sign-in completed.
  const completed = startInAnotherBrowser(fake.account, true, waits.wait);
  await settle();
  waits.status({ ...IDLE, lastOutcome: { code: "signed_in" } });
  await expect(completed).resolves.toBeUndefined();

  // No sign-in was open any more.
  fake.cancel = async () => false;
  await expect(
    startInAnotherBrowser(fake.account, true, waits.wait),
  ).resolves.toBeUndefined();
  // Its wait ended too: a later idle status starts nothing.
  waits.status(IDLE);
  await settle();
  expect(fake.log).toEqual(["cancel", "cancel"]);
});

test("another browser starts nothing when the cancel fails or the status is no longer followed", async () => {
  const fake = fakeAccount();
  const waits = createIdleWaits();

  fake.cancel = async () => {
    throw new Error("refused");
  };
  await expect(
    startInAnotherBrowser(fake.account, true, waits.wait),
  ).rejects.toThrow("refused");

  fake.cancel = async () => true;
  const unfollowed = startInAnotherBrowser(fake.account, true, waits.wait);
  await settle();
  waits.end();
  await expect(unfollowed).resolves.toBeUndefined();

  waits.status(IDLE);
  await settle();
  expect(fake.log).toEqual(["cancel", "cancel"]);
});

test("the panel follows the status: each one becomes the view and reaches the waits, and the end of the subscription ends them", async () => {
  const views: AccountView[] = [];
  let listener: (status: AccountStatus) => void = () => undefined;
  let onError: () => void = () => undefined;
  let stops = 0;
  const account: Pick<AccountBridge, "subscribeStatus"> = {
    subscribeStatus: (next, error) => {
      listener = next;
      onError = error ?? (() => undefined);
      return () => {
        stops += 1;
      };
    },
  };
  const waits = createIdleWaits();
  const stop = followAccountStatus(account, waits, (view) => views.push(view));

  const idle = waits.wait();
  listener(WAITING);
  listener(IDLE);
  await expect(idle.idle).resolves.toBe(IDLE);
  expect(views).toEqual([
    { kind: "known", status: WAITING },
    { kind: "known", status: IDLE },
  ]);

  // The subscription failed.
  const failed = waits.wait();
  onError();
  await expect(failed.idle).resolves.toBeUndefined();
  expect(views.at(-1)).toEqual({ kind: "unavailable" });

  // The panel is no longer shown.
  const unmounted = waits.wait();
  stop();
  expect(stops).toBe(1);
  await expect(unmounted.idle).resolves.toBeUndefined();
});

test("only a sign-in that waits for the browser has a pairing code that another browser can replace", () => {
  expect(waitingPairingCode({ kind: "known", status: WAITING })).toBe("042137");
  expect(
    waitingPairingCode({
      kind: "known",
      status: {
        ...WAITING,
        signIn: {
          kind: "waiting",
          pairingCode: "123456",
          opened: false,
          authorizeUrl: "https://api.mymandev.example/auth/github/authorize",
          warning: "Do not share this address.",
          browser: "other",
        },
      },
    }),
  ).toBe("123456");
  for (const signIn of [
    { kind: "idle" },
    { kind: "starting" },
    { kind: "completing" },
  ] as const) {
    expect(
      waitingPairingCode({ kind: "known", status: { ...IDLE, signIn } }),
    ).toBeUndefined();
  }
  expect(waitingPairingCode({ kind: "pending" })).toBeUndefined();
  expect(waitingPairingCode({ kind: "unavailable" })).toBeUndefined();
});

test("an idle status ends every wait with it, and a stopped wait ends without one", async () => {
  const waits = createIdleWaits();
  const first = waits.wait();
  const second = waits.wait();
  const stopped = waits.wait();
  stopped.stop();
  await expect(stopped.idle).resolves.toBeUndefined();

  waits.status(WAITING);
  waits.status(IDLE);
  await expect(first.idle).resolves.toBe(IDLE);
  await expect(second.idle).resolves.toBe(IDLE);

  const late = waits.wait();
  waits.end();
  await expect(late.idle).resolves.toBeUndefined();
});

test("every device state has an entry, and only the states that the panel shows otherwise have no message", () => {
  expect(Object.keys(DEVICE_STATE_MESSAGES).sort()).toEqual(
    [...DEVICE_STATES].sort(),
  );
  const silent = DEVICE_STATES.filter(
    (state) => describeDeviceState(state) === undefined,
  );
  expect(silent).toEqual(["no_device", "signed_in", "key_not_loaded"]);
  expect(describeDeviceState("revoked")?.role).toBe("alert");
  expect(describeDeviceState("signed_out")?.role).toBe("status");
});

test("the sign-in is offered without an account and in every state that needs one", () => {
  const status = (
    device: AccountStatus["device"],
    signedIn = true,
  ): AccountStatus => ({
    revision: 1,
    account: signedIn
      ? {
          kind: "signed_in",
          login: "octocat",
          displayName: "The Octocat",
          deviceId: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3",
          signInExpiresAt: "2026-12-02T10:00:00.000Z",
        }
      : { kind: "signed_out" },
    signIn: { kind: "idle" },
    lastOutcome: null,
    deviceKey: "ready",
    replacementPending: false,
    apiOrigin: "set",
    device,
  });
  expect(
    DEVICE_STATES.filter((device) => offersSignIn(status(device))),
  ).toEqual([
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
  for (const device of DEVICE_STATES) {
    expect(offersSignIn(status(device, false))).toBe(true);
  }
  // While the device is signed out, the main process names no account.
  for (const device of ["signed_out", "sign_out_report_pending"] as const) {
    expect(
      offersSignIn({ ...status(device), account: { kind: "hidden" } }),
    ).toBe(true);
  }
  // Notes that cannot be read end with a sign-in; a record or a key that
  // cannot be read does not, and neither do notes that a sign-in has ended
  // already. A pending replacement refuses a sign-in, except when the next
  // start first writes the record that the last sign-in could not save.
  const unread = {
    ...status("unavailable"),
    deviceNotes: "unreadable",
  } as const;
  expect(offersSignIn(unread)).toBe(true);
  expect(offersSignIn({ ...unread, account: { kind: "hidden" } })).toBe(true);
  expect(offersSignIn({ ...unread, deviceNotes: "not_replaced" })).toBe(false);
  const pending = { ...unread, replacementPending: true };
  expect(offersSignIn(pending)).toBe(false);
  expect(
    SIGN_IN_OUTCOME_CODES.filter((code) =>
      offersSignIn({ ...pending, lastOutcome: { code } }),
    ),
  ).toEqual(["record_not_saved"]);
});

test("a sign-in can start now only while it is offered and idle, with a ready key and a server address", () => {
  const signedIn = {
    kind: "signed_in",
    login: "octocat",
    displayName: "The Octocat",
    deviceId: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3",
    signInExpiresAt: "2026-12-02T10:00:00.000Z",
  } as const;
  const startable: AccountStatus = { ...IDLE, lastOutcome: null };
  expect(canStartSignIn(startable)).toBe(true);
  expect(
    canStartSignIn({
      ...startable,
      account: { kind: "hidden" },
      device: "signed_out",
    }),
  ).toBe(true);

  const blocked: [string, AccountStatus][] = [
    ["sign-in starting", { ...startable, signIn: { kind: "starting" } }],
    ["sign-in waiting", { ...WAITING }],
    ["sign-in completing", { ...startable, signIn: { kind: "completing" } }],
    [
      "not offered: signed in",
      { ...startable, account: signedIn, device: "signed_in" },
    ],
    [
      "not offered: removal pending",
      { ...startable, account: signedIn, device: "removal_pending" },
    ],
    [
      "not offered: starting",
      { ...startable, account: { kind: "hidden" }, device: "starting" },
    ],
    ["api origin unset", { ...startable, apiOrigin: "unset" }],
    ["api origin invalid", { ...startable, apiOrigin: "invalid" }],
  ];
  // A key that cannot be used blocks the sign-in while a record may name it;
  // without a record it is left over, and the sign-in deletes it.
  for (const deviceKey of DEVICE_KEY_STATES) {
    if (deviceKey === "corrupt" || deviceKey === "unreadable") {
      expect(canStartSignIn({ ...startable, deviceKey }), deviceKey).toBe(true);
      for (const device of ["unavailable", "key_not_loaded"] as const) {
        blocked.push([
          `${deviceKey}, ${device}`,
          { ...startable, deviceKey, device },
        ]);
      }
    } else if (deviceKey !== "ready") {
      blocked.push([deviceKey, { ...startable, deviceKey }]);
    }
  }
  // Each case differs from a status that can start in one way only.
  for (const [name, status] of blocked) {
    expect(canStartSignIn(status), name).toBe(false);
  }
});

test("the device is signed in only while the status names its account and the session holds it signed in", () => {
  const signedIn: AccountStatus = {
    ...IDLE,
    lastOutcome: null,
    account: {
      kind: "signed_in",
      login: "octocat",
      displayName: "The Octocat",
      deviceId: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3",
      signInExpiresAt: "2026-12-02T10:00:00.000Z",
    },
    device: "signed_in",
  };
  expect(deviceSignedIn(signedIn)).toBe(true);
  expect(
    DEVICE_STATES.filter((device) => deviceSignedIn({ ...signedIn, device })),
  ).toEqual(["signed_in"]);
  for (const account of [{ kind: "signed_out" }, { kind: "hidden" }] as const) {
    expect(deviceSignedIn({ ...signedIn, account }), account.kind).toBe(false);
  }
});

test("This is not me is offered whenever the installation holds an account, also one that the status does not name (#195)", () => {
  const status = (account: AccountStatus["account"]): AccountStatus => ({
    ...IDLE,
    account,
    device: account.kind === "hidden" ? "signed_out" : "signed_in",
  });

  expect(
    offersForget(
      status({
        kind: "signed_in",
        login: "octocat",
        displayName: "The Octocat",
        deviceId: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3",
        signInExpiresAt: "2026-12-02T10:00:00.000Z",
      }),
    ),
  ).toBe(true);
  expect(offersForget(status({ kind: "hidden" }))).toBe(true);
  expect(offersForget(status({ kind: "signed_out" }))).toBe(false);
});

test("every failure of a device action has its own message, and a success none", () => {
  expect(Object.keys(DEVICE_ACTION_FAILURE_MESSAGES).sort()).toEqual(
    [...DEVICE_ACTION_FAILURES].sort(),
  );
  for (const reason of DEVICE_ACTION_FAILURES) {
    const failed = { outcome: "failed", reason } as const;
    expect(signOutMessage(failed)).toBe(
      reason === "failed"
        ? DEVICE_ACTION_MESSAGES.signOutNotSaved
        : DEVICE_ACTION_FAILURE_MESSAGES[reason],
    );
    expect(removeDeviceMessage(failed)).toBe(
      DEVICE_ACTION_FAILURE_MESSAGES[reason],
    );
  }
  for (const [reason, text] of [
    ["busy", DEVICE_ACTION_MESSAGES.busy],
    ["not_signed_in", DEVICE_ACTION_MESSAGES.notSignedIn],
  ] as const) {
    const refused = { outcome: "refused", reason } as const;
    expect(signOutMessage(refused)).toBe(text);
    expect(removeDeviceMessage(refused)).toBe(text);
  }
  expect(signOutMessage({ outcome: "signed_out" })).toBeUndefined();
  expect(signOutMessage({ outcome: "pending" })).toBeUndefined();
  // A sign-out that is not on the disk says what a restart may do.
  expect(DEVICE_ACTION_MESSAGES.signOutNotSaved).toBe(
    "The sign-out could not be saved on this computer. This device may be signed in again after a restart of the application.",
  );
  for (const outcome of ["removed", "pending", "cancelled"] as const) {
    expect(removeDeviceMessage({ outcome })).toBeUndefined();
  }
});

test("an action took effect unless it was refused, failed, was kept, or had nothing to cancel or to start", () => {
  for (const result of [
    true,
    { outcome: "started" },
    { outcome: "unlocked" },
    { outcome: "forgotten", removedAtServer: false },
    { outcome: "signed_out" },
    { outcome: "pending" },
    { outcome: "removed" },
  ] as const) {
    expect(tookEffect(result), JSON.stringify(result)).toBe(true);
  }
  for (const result of [
    false,
    undefined,
    { outcome: "refused", reason: "busy" },
    { outcome: "cancelled" },
    { outcome: "failed" },
    { outcome: "failed", code: "cancelled" },
    { outcome: "failed", reason: "signed_out" },
  ] as const) {
    expect(tookEffect(result), JSON.stringify(result)).toBe(false);
  }
});

test("This is not me says whether the server removed the device or it stays listed for that account, without an end of its sign-in (#198)", () => {
  expect(forgetMessage({ outcome: "forgotten", removedAtServer: true })).toBe(
    "The account was removed from this installation, and the server removed this device from it.",
  );
  // The message names the removal from another device, as the dialog does
  // (the Project Manager's decision of 2026-11-09).
  expect(forgetMessage({ outcome: "forgotten", removedAtServer: false })).toBe(
    'The account was removed from this installation only. The server did not remove this device, so it stays listed for that GitHub account, without a key. Whoever owns that account can remove it from another of their devices, with "Remove" in the device list on the Account screen.',
  );
  expect(DEVICE_ACTION_MESSAGES.forgottenAtServer).toBe(
    forgetMessage({ outcome: "forgotten", removedAtServer: true }),
  );
  expect(DEVICE_ACTION_MESSAGES.forgottenLocally).toBe(
    forgetMessage({ outcome: "forgotten", removedAtServer: false }),
  );
  for (const message of [
    DEVICE_ACTION_MESSAGES.forgottenAtServer,
    DEVICE_ACTION_MESSAGES.forgottenLocally,
  ]) {
    expect(message).not.toMatch(/30|sign-in ends|until/);
  }
  expect(forgetMessage({ outcome: "cancelled" })).toBeUndefined();
  expect(forgetMessage({ outcome: "refused", reason: "busy" })).toBe(
    ACTION_MESSAGES.forgetBusy,
  );
  expect(forgetMessage({ outcome: "refused", reason: "not_signed_in" })).toBe(
    ACTION_MESSAGES.notSignedIn,
  );
  expect(forgetMessage({ outcome: "failed" })).toBe(
    ACTION_MESSAGES.forgetFailed,
  );
});

test("the panel offers another browser for a waiting sign-in no sooner than the cooldown allows a new start", () => {
  // Otherwise the cancel would end the waiting sign-in, and the new start
  // would be refused as too soon.
  expect(ANOTHER_BROWSER_DELAY_MS).toBeGreaterThanOrEqual(
    SIGN_IN_START_COOLDOWN_MS,
  );
});

const END = Date.parse("2026-12-09T10:00:00.000Z");

/** A signed-in device whose sign-in ends at `END`, which can start a sign-in. */
const RENEWABLE: AccountStatus = {
  ...IDLE,
  lastOutcome: null,
  account: {
    kind: "signed_in",
    login: "octocat",
    displayName: "The Octocat",
    deviceId: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3",
    signInExpiresAt: "2026-12-09T10:00:00.000Z",
  },
  device: "signed_in",
};

test("the panel asks to renew the sign-in from day 25 of the 30 days, 6 days before its end, and says after the end that it ended (D4)", () => {
  expect(SIGN_IN_RENEWAL_WINDOW_MS).toBe(6 * 24 * 60 * 60 * 1000);
  const start = END - SIGN_IN_RENEWAL_WINDOW_MS;
  for (const [now, prompt] of [
    [END - 30 * 24 * 60 * 60 * 1000, undefined],
    [start - 1, undefined],
    [start, SIGN_IN_RENEWAL_MESSAGES.due],
    [END - 1, SIGN_IN_RENEWAL_MESSAGES.due],
    [END, SIGN_IN_RENEWAL_MESSAGES.ended],
    [END + 24 * 60 * 60 * 1000, SIGN_IN_RENEWAL_MESSAGES.ended],
  ] as const) {
    expect(describeSignInExpiry(RENEWABLE, now), String(now)).toEqual({
      endsAt: "2026-12-09T10:00:00.000Z",
      prompt,
    });
  }
  // Day 25 of the 30 days begins after 24 days, with the prompt; day 24
  // ends without it.
  const signedInAt = END - 30 * 24 * 60 * 60 * 1000;
  const day25 = signedInAt + 24 * 24 * 60 * 60 * 1000;
  expect(describeSignInExpiry(RENEWABLE, day25)?.prompt).toBe(
    SIGN_IN_RENEWAL_MESSAGES.due,
  );
  expect(describeSignInExpiry(RENEWABLE, day25 - 1)?.prompt).toBe(undefined);
});

test("the end of the sign-in shows only while this device is signed in and the status names its account (D4)", () => {
  expect(
    DEVICE_STATES.filter(
      (device) =>
        describeSignInExpiry({ ...RENEWABLE, device }, END) !== undefined,
    ),
  ).toEqual(["signed_in"]);
  for (const account of [{ kind: "signed_out" }, { kind: "hidden" }] as const) {
    expect(describeSignInExpiry({ ...RENEWABLE, account }, END)).toBe(
      undefined,
    );
    expect(nextSignInExpiryChange({ ...RENEWABLE, account }, 0)).toBe(
      undefined,
    );
  }
  expect(
    nextSignInExpiryChange({ ...RENEWABLE, device: "sign_in_required" }, 0),
  ).toBe(undefined);
});

test("the panel's clock is read again when the prompt begins and when the sign-in ends, and not after (D4)", () => {
  const start = END - SIGN_IN_RENEWAL_WINDOW_MS;
  expect(nextSignInExpiryChange(RENEWABLE, start - 1)).toBe(start);
  expect(nextSignInExpiryChange(RENEWABLE, start)).toBe(END);
  expect(nextSignInExpiryChange(RENEWABLE, END - 1)).toBe(END);
  expect(nextSignInExpiryChange(RENEWABLE, END)).toBe(undefined);
  expect(nextSignInExpiryChange(RENEWABLE, END + 1)).toBe(undefined);
});

test("the renewal is offered at any time while this device is signed in, no sign-in runs, the key is ready, and the build has a server address (D4)", () => {
  expect(offersRenewal(RENEWABLE)).toBe(true);
  // It does not compete with "Sign in with GitHub", which the panel offers
  // only where the device needs a sign-in.
  expect(offersSignIn(RENEWABLE)).toBe(false);
  expect(
    DEVICE_STATES.filter((device) => offersRenewal({ ...RENEWABLE, device })),
  ).toEqual(["signed_in"]);
  const blocked: [string, AccountStatus][] = [
    ["signed out", { ...RENEWABLE, account: { kind: "signed_out" } }],
    ["hidden", { ...RENEWABLE, account: { kind: "hidden" } }],
    ["sign-in starting", { ...RENEWABLE, signIn: { kind: "starting" } }],
    ["sign-in waiting", { ...RENEWABLE, signIn: WAITING.signIn }],
    ["sign-in completing", { ...RENEWABLE, signIn: { kind: "completing" } }],
    ["api origin unset", { ...RENEWABLE, apiOrigin: "unset" }],
    ["api origin invalid", { ...RENEWABLE, apiOrigin: "invalid" }],
    ...DEVICE_KEY_STATES.filter((deviceKey) => deviceKey !== "ready").map(
      (deviceKey): [string, AccountStatus] => [
        deviceKey,
        { ...RENEWABLE, deviceKey },
      ],
    ),
  ];
  for (const [name, status] of blocked) {
    expect(offersRenewal(status), name).toBe(false);
  }
});

test("the end of the sign-in is a date and a time of day in the person's locale and time zone (D4)", () => {
  const at = Date.parse("2026-12-09T22:30:00.000Z");
  expect(signInEndFormat({ locale: "en-GB", timeZone: "UTC" }).format(at)).toBe(
    "9 December 2026 at 22:30",
  );
  expect(
    signInEndFormat({ locale: "en-GB", timeZone: "Asia/Tokyo" }).format(at),
  ).toBe("10 December 2026 at 07:30");
  expect(
    signInEndFormat({ locale: "tr-TR", timeZone: "Europe/Istanbul" }).format(
      at,
    ),
  ).toBe("10 Aral\u0131k 2026 01:30");
  // The defaults are the system's time zone and the person's locale.
  const system = new Intl.DateTimeFormat().resolvedOptions();
  const defaults = signInEndFormat().resolvedOptions();
  expect(defaults.timeZone).toBe(system.timeZone);
  expect(defaults.locale).toBe(system.locale);
});

test("the note on two-factor authentication shows while no sign-in runs and the panel offers one or the device is signed in (D6)", () => {
  const signedIn: AccountStatus = {
    ...IDLE,
    lastOutcome: null,
    account: {
      kind: "signed_in",
      login: "octocat",
      displayName: "The Octocat",
      deviceId: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3",
      signInExpiresAt: "2026-12-02T10:00:00.000Z",
    },
    device: "signed_in",
  };
  expect(showsTwoFactorNote(IDLE)).toBe(true);
  expect(
    DEVICE_STATES.filter((device) =>
      showsTwoFactorNote({ ...signedIn, device }),
    ),
  ).toEqual([
    "no_device",
    "signed_in",
    "signed_out",
    "sign_out_report_pending",
    "sign_in_required",
    "auth_failed",
    "account_mismatch",
    "key_lost",
    "removed",
    "revoked",
  ]);
  // While the device is signed out, the main process names no account.
  expect(
    showsTwoFactorNote({
      ...signedIn,
      account: { kind: "hidden" },
      device: "signed_out",
    }),
  ).toBe(true);
  // Never while a sign-in runs, also when the device is signed in.
  for (const signIn of [
    { kind: "starting" },
    WAITING.signIn,
    { kind: "completing" },
  ] as const) {
    expect(showsTwoFactorNote({ ...IDLE, signIn }), signIn.kind).toBe(false);
    expect(showsTwoFactorNote({ ...signedIn, signIn }), signIn.kind).toBe(
      false,
    );
  }
});

test("the note on two-factor authentication is one fixed text without an address (D6)", () => {
  expect(TWO_FACTOR_NOTE).toBe(
    "Turn on two-factor authentication for the GitHub account that you sign in with. MyManDev has no password of its own: whoever can sign in to that GitHub account can use your MyManDev account.",
  );
  expect(TWO_FACTOR_NOTE).not.toMatch(/https?:|www\.|\.com\b|[<>{}]/);
  expect(TWO_FACTOR_NOTE).toMatch(/^[\x20-\x7e]+$/);
});
