import { Socket } from "node:net";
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

/** After this long, the server ends a transaction that runs no statement. */
const IDLE_IN_TRANSACTION_TIMEOUT_MS = 60_000;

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
 * Ends a connection on which nothing was sent or received for `silenceMs`. The
 * server ends every statement and every idle transaction within its own
 * timeouts, and the pool closes a client that nobody uses after 10 seconds, so
 * a connection that is silent for longer than those has lost its server: the
 * host died, or the network dropped the connection without a word. A query
 * on it would wait forever, and with it whoever awaits it. It now rejects,
 * as for any connection that ends.
 */
function endWhenSilent(pool: pg.Pool, silenceMs: number): void {
  pool.on("connect", (client) => {
    const { stream } = client.connection;
    if (stream instanceof Socket) {
      stream.setTimeout(silenceMs, () => {
        stream.destroy();
      });
    }
  });
}

/**
 * Creates a connection pool. Check the URL with checkDatabaseUrl first.
 * pg waits forever for a connection by default, so the pool sets a connection
 * timeout; the statement and idle-in-transaction timeouts are sent to the
 * server as session parameters. A server that is gone cannot keep them, so
 * endWhenSilent ends its connection a little later.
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
    /**
     * Default: 10 seconds more than the longer of the server's timeouts. Keep
     * it above the 10 seconds after which the pool closes an idle client, and
     * set it for a statement timeout of 0, which the server takes as none.
     */
    readonly silenceTimeoutMs?: number;
    readonly onPoolError?: () => void;
  } = {},
): DatabaseConnection {
  const statementTimeoutMs = options.statementTimeoutMs ?? 30_000;
  const pool = new pg.Pool({
    connectionString,
    max: options.max ?? 10,
    connectionTimeoutMillis: 5_000,
    statement_timeout: statementTimeoutMs,
    idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_TIMEOUT_MS,
  });
  keepFromThrowing(pool);
  endWhenSilent(
    pool,
    options.silenceTimeoutMs ??
      Math.max(statementTimeoutMs, IDLE_IN_TRANSACTION_TIMEOUT_MS) + 10_000,
  );
  const { onPoolError } = options;
  pool.on("error", () => {
    onPoolError?.();
  });
  return { db: drizzle({ client: pool, schema }), close: () => pool.end() };
}
