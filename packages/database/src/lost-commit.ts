import type { Database } from "./db.ts";
import { DatabaseError, toDatabaseError } from "./errors.ts";

/**
 * The failure of a transaction whose callback had finished when the connection
 * ended, before an answer to the COMMIT came through: its changes may be
 * stored.
 */
export class LostCommitError extends DatabaseError {}

/**
 * An SQLSTATE that answers the COMMIT, so nothing is stored. Class 08 and the
 * 57P codes report the end of the connection instead. A code of Node.js, such
 * as EPIPE, begins with E, as no SQLSTATE does.
 */
const COMMIT_ANSWER = /^(?!08|57P|E)[0-9A-Z]{5}$/u;

/**
 * `db`, whose `transaction` rejects with a `LostCommitError` when the
 * connection ended after the callback finished. That includes two cases in
 * which nothing was stored, because the error does not tell them apart: the
 * connection ended before the COMMIT was sent, or during the ROLLBACK that
 * follows a refused COMMIT. A caller that reloads for this error may do so
 * once for nothing, but misses no stored change. Every other failure passes
 * unchanged: one inside the callback, and a COMMIT that the server refused
 * while the connection stayed. A read-only transaction stores nothing, so its
 * failures pass unchanged too.
 */
export function noticingLostCommits(db: Database): Database {
  const transaction: Database["transaction"] = async (run, config) => {
    let committing = false;
    try {
      return await db.transaction(async (tx) => {
        const result = await run(tx);
        committing = true;
        return result;
      }, config);
    } catch (error) {
      const { code, constraint } = toDatabaseError(error);
      if (
        !committing ||
        config?.accessMode === "read only" ||
        (code !== undefined && COMMIT_ANSWER.test(code))
      ) {
        throw error;
      }
      throw new LostCommitError(code, constraint);
    }
  };
  return Object.create(db, { transaction: { value: transaction } }) as Database;
}
