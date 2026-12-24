// Sends one write of a decision (#43), a run's question or a person's
// answer, and sends the same write again after a lost answer. That is safe
// for these two only: their bodies carry a `clientEventId`, with which the
// server answers what it stored for the first one and stores nothing again.
// The caller therefore passes the same body for every try. A repeat that was
// refused only for now (`unavailable`, `too_soon`, or `rate_limited`) says
// nothing about the first one, so it goes again as well.
import type { AccountService } from "../account.ts";
import {
  type AnyWorkspaceActionFailure,
  type WorkspaceActionResult,
  workspaceActionFailed,
} from "../api-actions.ts";
import type { ScheduleTimer } from "../runtime.ts";

/**
 * The waits before the same write goes again after a lost answer. After the
 * last one, whether the server stored it stays unknown.
 */
export const DECISION_RESEND_DELAYS_MS: readonly number[] = Object.freeze([
  1_000, 3_000, 10_000,
]);

/**
 * The longest wait before a repeat, when `too_soon` or `rate_limited` asks
 * for more than the waits above: the window of the write budget and of the
 * API's limits. A refusal that asks for more ends the write.
 */
export const DECISION_RESEND_WAIT_MAX_MS = 60_000;

/**
 * How long a write that the account service held back, and never sent, waits
 * for `onWritesResumed`, and how often it goes again after one.
 */
export const DECISION_HELD_BACK_WAIT_MS = 60_000;
export const DECISION_HELD_BACK_WAITS = 3;

/** The end of a write. */
export type DecisionWrite<T, F extends AnyWorkspaceActionFailure> =
  | {
      readonly kind: "answered";
      readonly result: WorkspaceActionResult<T, F | "unknown">;
      /**
       * The answer of a try was lost, so the server may have stored the
       * write, whatever a later try was refused for.
       */
      readonly lost: boolean;
    }
  | {
      /** The signal aborted; an answer that comes later is dropped. */
      readonly kind: "stopped";
      readonly mayHaveSent: boolean;
    };

export interface DecisionWriteOptions {
  readonly account: Pick<AccountService, "onWritesResumed">;
  readonly schedule: ScheduleTimer;
  /** Ends the write at once: a sign-out, another device, or the quit. */
  readonly signal: AbortSignal;
}

const STOPPED = Symbol("stopped");

/** The refusals after which a repeat of a lost write may still go. */
const REFUSED_FOR_NOW: ReadonlySet<AnyWorkspaceActionFailure> = new Set([
  "unavailable",
  "too_soon",
  "rate_limited",
]);

/** `promise`, or `STOPPED` as soon as `signal` aborts. */
function orStopped<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T | typeof STOPPED> {
  return new Promise((resolve, reject) => {
    const stop = () => resolve(STOPPED);
    if (signal.aborted) {
      stop();
      return;
    }
    signal.addEventListener("abort", stop, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });
}

/** Calls `write` until it has a certain answer, within the bounds above. */
export async function sendDecisionWrite<T, F extends AnyWorkspaceActionFailure>(
  options: DecisionWriteOptions,
  write: () => Promise<WorkspaceActionResult<T, F>>,
): Promise<DecisionWrite<T, F>> {
  const { account, schedule, signal } = options;
  const stopped = (mayHaveSent: boolean) =>
    Object.freeze({ kind: "stopped", mayHaveSent }) as DecisionWrite<T, F>;

  /** Waits `delayMs`, or until `early` settles. False once the signal aborts. */
  async function wait(
    delayMs: number,
    early?: Promise<void>,
  ): Promise<boolean> {
    let cancel: () => void = () => undefined;
    const elapsed = new Promise<void>((resolve) => {
      cancel = schedule(resolve, delayMs);
    });
    try {
      const ended =
        early === undefined ? elapsed : Promise.race([elapsed, early]);
      return (await orStopped(ended, signal)) !== STOPPED;
    } finally {
      cancel();
    }
  }

  let lost = false;
  let resends = 0;
  let heldBack = 0;
  for (;;) {
    if (signal.aborted) {
      return stopped(lost);
    }
    let goOn: () => void = () => undefined;
    let wentOn = false;
    const resumed = new Promise<void>((resolve) => {
      goOn = () => {
        wentOn = true;
        resolve();
      };
    });
    // Before the write, because writes may go on before its answer arrives.
    const stopListening = account.onWritesResumed(() => goOn());
    try {
      const result: WorkspaceActionResult<T, F | "unknown"> | typeof STOPPED =
        await orStopped(
          write().catch(() => workspaceActionFailed("unknown")),
          signal,
        );
      if (result === STOPPED) {
        return stopped(true);
      }
      const answered = Object.freeze({
        kind: "answered",
        result,
        lost,
      } as const);
      // The failures of `F` by the names that every write shares.
      const seen: WorkspaceActionResult<unknown, AnyWorkspaceActionFailure> =
        result;
      if (seen.ok) {
        return answered;
      }
      if (seen.reason === "unavailable" && seen.heldBack === true) {
        heldBack += 1;
        if (heldBack > DECISION_HELD_BACK_WAITS) {
          return answered;
        }
        if (!(await wait(DECISION_HELD_BACK_WAIT_MS, resumed))) {
          return stopped(lost);
        }
        if (!wentOn) {
          return answered;
        }
        continue;
      }
      if (seen.reason === "unknown") {
        lost = true;
      } else if (!lost || !REFUSED_FOR_NOW.has(seen.reason)) {
        return answered;
      }
      const delayMs = Math.max(
        DECISION_RESEND_DELAYS_MS[resends] ?? Infinity,
        "retryAfterMs" in seen ? seen.retryAfterMs : 0,
      );
      if (delayMs > DECISION_RESEND_WAIT_MAX_MS) {
        return Object.freeze({ kind: "answered", result, lost });
      }
      resends += 1;
      if (!(await wait(delayMs))) {
        return stopped(true);
      }
    } finally {
      stopListening();
    }
  }
}
