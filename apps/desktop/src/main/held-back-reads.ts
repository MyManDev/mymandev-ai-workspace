// The reads that the account service held back (#318). While a sign-in, a
// sign-out, or a device action runs, also for as long as the native dialog
// of a device action is open, the account service sends no read: it answers
// `unavailable` with `heldBack: true` at once, and tells with
// `onReadsResumed` when reads go on.
//
// Such a read did not fail, because the server was not asked. The services
// that show a list read through `answerOnceReadsGoOn`, for which a held-back
// read stays on its way until reads go on. So the service shows what it
// showed before, starts no backoff, and merges the triggers that come
// meanwhile, all as for a slow read. The held-back answer then tells the
// service to read again, by its own rules: only when what it read is still
// selected, and once.
//
// A read that was on its way when such an action began did not fail either:
// the server answered, and the account service dropped the answer
// (`overtaken`). Nothing is known of it, so it is treated as a held-back one.
import type { AccountService } from "./account.ts";
import type { WorkspaceReadResult } from "./api-reads.ts";

/** The part of the account service that such a service reads with. */
export type ReadingAccount = Pick<
  AccountService,
  "readWorkspaceData" | "onReadsResumed"
>;

/**
 * Whether the account service held the read back, so that it was never sent,
 * or dropped its answer for an account action, which comes to the same here.
 * Null stands for a read that was not asked for.
 */
export function isHeldBack(
  result: WorkspaceReadResult<unknown> | null,
): boolean {
  return (
    result !== null &&
    !result.ok &&
    (result.heldBack === true || result.overtaken === true)
  );
}

/**
 * Calls `read` once and gives its answer, at once unless the account service
 * held the read back: that answer comes when reads go on, so that the caller
 * can read again then. Rejects when `read` does.
 */
export async function answerOnceReadsGoOn<T>(
  account: Pick<AccountService, "onReadsResumed">,
  read: () => Promise<WorkspaceReadResult<T>>,
): Promise<WorkspaceReadResult<T>> {
  let goOn: () => void = () => undefined;
  const resumed = new Promise<void>((resolve) => {
    goOn = resolve;
  });
  // Before the read, because reads may go on before its answer arrives.
  const stopListening = account.onReadsResumed(goOn);
  try {
    const result = await read();
    if (isHeldBack(result)) {
      await resumed;
    }
    return result;
  } finally {
    stopListening();
  }
}
