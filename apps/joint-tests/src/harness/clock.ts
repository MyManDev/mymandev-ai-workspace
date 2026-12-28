export type SharedClock = Readonly<{
  /** The current time, in milliseconds since the epoch. */
  now: () => number;
  /** Moves the clock forward. */
  advance: (ms: number) => void;
}>;

export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;

/**
 * The wall clock that the server and every computer of a test share. It runs
 * with the real time, because the server's rate limits refill with it, and a
 * test moves it forward past an expiry instead of waiting for it.
 */
export function sharedClock(): SharedClock {
  let ahead = 0;
  return {
    now: () => Date.now() + ahead,
    advance: (ms) => {
      ahead += ms;
    },
  };
}
