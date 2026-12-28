import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

/**
 * Long enough for a loaded machine. A test that works waits only as long as
 * the condition needs, so this limit costs time only when a test fails.
 */
const WAIT_LIMIT_MS = 30_000;

/**
 * Waits until `check` holds. The joint tests wait for conditions only, never
 * for a fixed time: what they wait for crosses a real connection. `label`
 * says in the failure message what did not happen.
 */
export async function until(
  check: () => boolean | Promise<boolean>,
  label: string | (() => string),
): Promise<void> {
  const deadline = performance.now() + WAIT_LIMIT_MS;
  while (!(await check())) {
    assert.ok(
      performance.now() < deadline,
      `timed out: ${typeof label === "string" ? label : label()}`,
    );
    await delay(5);
  }
}

/** Waits until `read` finds a value, and returns it. */
export async function found<T>(
  read: () => T | null | undefined,
  label: string | (() => string),
): Promise<T> {
  let value: T | null | undefined;
  await until(() => {
    value = read();
    return value !== null && value !== undefined;
  }, label);
  return value as T;
}
