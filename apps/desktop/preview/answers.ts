/** How long an action of the sample bridge takes. */
const ANSWER_MS = 350;

/** `value` after a short delay, as from the main process. */
export function answer<T>(value: T, delayMs = ANSWER_MS): Promise<T> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(value), delayMs);
  });
}

/** Runs `then` later, for a change that follows an answer. */
export function later(delayMs: number, then: () => void): void {
  setTimeout(then, delayMs);
}

export const OK = { outcome: "ok" } as const;
export const LOADING = { outcome: "loading" } as const;

/** A refusal that no wait ends. */
export function refused<const R extends string>(reason: R) {
  return { outcome: "refused", reason, retryAfterMs: null } as const;
}
