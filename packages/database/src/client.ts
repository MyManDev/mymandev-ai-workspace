import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema/index.ts";

/** A node-postgres connection pool with Drizzle on top. */
export type DatabaseConnection = {
  readonly db: NodePgDatabase<typeof schema>;
  /** Ends every connection of the pool. */
  readonly close: () => Promise<void>;
};

const ALLOWED_SSL_MODES = new Set(["disable", "verify-full"]);

/**
 * Checks a connection URL without ever printing it (it contains the password).
 * Returns a problem description, or undefined when the URL is acceptable.
 * pg treats prefer, require and verify-ca differently from libpq, and no-verify
 * disables certificate checks, so only disable and verify-full are accepted.
 * pg parses the URL again on its own: it takes the last value of a repeated
 * parameter, and it re-encodes a URL that contains a space or a stray "%"
 * before parsing it. Such URLs are rejected, so that pg reads the same values
 * that this check accepted.
 */
export function checkDatabaseUrl(
  url: string,
  production: boolean,
): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "is not a valid URL";
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    return "must use the postgres: or postgresql: scheme";
  }
  if (/\s|%(?![0-9a-f]{2})/iu.test(url)) {
    return "must be percent-encoded, without spaces or stray % signs";
  }
  const keys = [...parsed.searchParams.keys()];
  if (new Set(keys).size !== keys.length) {
    return "must not repeat a query parameter";
  }
  if (parsed.searchParams.has("uselibpqcompat")) {
    return "must not set uselibpqcompat";
  }
  const sslmode = parsed.searchParams.get("sslmode");
  if (sslmode !== null && !ALLOWED_SSL_MODES.has(sslmode)) {
    return "sslmode must be disable or verify-full";
  }
  if (production && sslmode !== "verify-full") {
    return "sslmode=verify-full is required in production";
  }
  return undefined;
}

/**
 * Keeps a connection that ends while its client is lent out, for example to a
 * transaction, from stopping the process. The pool takes its own "error"
 * listener off a client that it hands out, so without this one Node would
 * throw the event as an uncaught exception. The error itself is left out
 * here: the statement that waits rejects, and so does every later one.
 * The broken client is given back at once, so that its place in the pool is
 * free also when nobody gives it back: Drizzle runs BEGIN before the block
 * that releases the client. The holder's own release then does nothing; it
 * would throw for a client that was given back already.
 */
function keepFromThrowing(pool: pg.Pool): void {
  const lent = new WeakSet<pg.PoolClient>();
  pool.on("acquire", (client) => {
    lent.add(client);
  });
  pool.on("release", (_error, client) => {
    lent.delete(client);
  });
  pool.on("connect", (client) => {
    client.on("error", () => {
      if (!lent.has(client)) {
        return;
      }
      const release = client.release.bind(client);
      client.release = () => undefined;
      release(true);
    });
  });
}

/**
 * Creates a connection pool. Check the URL with checkDatabaseUrl first.
 * pg waits forever for a connection by default, so the pool sets a connection
 * timeout; the statement and idle-in-transaction timeouts are sent to the
 * server as session parameters.
 * When the server ends an idle connection, the pool emits "error", and Node
 * throws an "error" event without a listener as an uncaught exception. The
 * pool has already discarded the broken client, so the listener only calls
 * onPoolError, without the error, whose message can contain the host.
 * A client that a transaction holds is not idle, and the pool does not listen
 * to it: keepFromThrowing does.
 */
export function createDatabase(
  connectionString: string,
  options: {
    readonly max?: number;
    readonly statementTimeoutMs?: number;
    readonly onPoolError?: () => void;
  } = {},
): DatabaseConnection {
  const pool = new pg.Pool({
    connectionString,
    max: options.max ?? 10,
    connectionTimeoutMillis: 5_000,
    statement_timeout: options.statementTimeoutMs ?? 30_000,
    idle_in_transaction_session_timeout: 60_000,
  });
  keepFromThrowing(pool);
  const { onPoolError } = options;
  pool.on("error", () => {
    onPoolError?.();
  });
  return { db: drizzle({ client: pool, schema }), close: () => pool.end() };
}
