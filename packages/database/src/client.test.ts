import assert from "node:assert/strict";
import { once } from "node:events";
import net from "node:net";
import { test, type TestContext } from "node:test";
import { sql } from "drizzle-orm";
import pg from "pg";
import { checkDatabaseUrl, createDatabase } from "./client.ts";
import { DatabaseError, withDatabaseErrors } from "./errors.ts";
import { LostCommitError, noticingLostCommits } from "./lost-commit.ts";
import { createTestDatabase } from "./testing.ts";

test(
  "createDatabase sends the session timeouts to the server",
  {
    skip:
      process.env["DATABASE_TEST_URL"] === undefined &&
      "needs DATABASE_TEST_URL; PGlite ignores session timeouts",
  },
  async () => {
    const testDatabase = await createTestDatabase();
    assert.ok(testDatabase.url, "the test database is on a server");
    const connection = createDatabase(testDatabase.url, {
      max: 1,
      statementTimeoutMs: 200,
    });
    try {
      const settings = await connection.db.execute<{
        statement: string;
        idle: string;
      }>(
        sql`select current_setting('statement_timeout') as statement, current_setting('idle_in_transaction_session_timeout') as idle`,
      );
      assert.deepEqual(
        { ...settings.rows[0] },
        { statement: "200ms", idle: "1min" },
      );

      // 57014: query_canceled, raised when the statement timeout expires.
      await assert.rejects(
        withDatabaseErrors(() =>
          connection.db.execute(sql`select pg_sleep(2)`),
        ),
        (error: unknown) =>
          error instanceof DatabaseError && error.code === "57014",
      );
    } finally {
      await connection.close();
      await testDatabase.close();
    }
  },
);

test("an error on the pool of createDatabase calls onPoolError and is not thrown", async () => {
  // The pool connects only on the first query, so no server is needed.
  const url = "postgresql://127.0.0.1:1/unused";
  let calls = 0;
  const connection = createDatabase(url, {
    max: 1,
    onPoolError: () => {
      calls += 1;
    },
  });
  const silent = createDatabase(url, { max: 1 });
  try {
    // pg-pool emits "error" this way when the server ends an idle connection;
    // without a listener, emit throws, and on a socket event that throw is an
    // uncaught exception.
    const error = new Error(
      "terminating connection due to administrator command",
    );
    // DatabaseConnection hides the pool; Drizzle keeps it as $client.
    const pool: unknown = Reflect.get(connection.db, "$client");
    const silentPool: unknown = Reflect.get(silent.db, "$client");
    assert.ok(pool instanceof pg.Pool && silentPool instanceof pg.Pool);
    assert.doesNotThrow(() => pool.emit("error", error));
    assert.equal(calls, 1);
    assert.doesNotThrow(() => silentPool.emit("error", error));
  } finally {
    await connection.close();
    await silent.close();
  }
});

/** A message of the PostgreSQL protocol, from the server. */
function message(type: string, body: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeInt32BE(body.length + 4);
  return Buffer.concat([Buffer.from(type), length, body]);
}

const READY = message("Z", Buffer.from("I"));
const SESSION = Buffer.concat([message("R", Buffer.alloc(4)), READY]);

/**
 * A server that opens a session for everyone, without a password, and answers
 * every simple query as done, without rows. `onQuery` can take a query over:
 * with true, the server does not answer it. Returns the URL of the server.
 */
async function fakeServer(
  t: TestContext,
  onQuery: (text: string, socket: net.Socket) => boolean,
): Promise<string> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    let started = false;
    let received = Buffer.alloc(0);
    socket.on("error", () => undefined);
    socket.on("data", (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      for (;;) {
        // The startup message has no type byte.
        const head = started ? 1 : 0;
        if (received.length < head + 4) {
          return;
        }
        const end = head + received.readInt32BE(head);
        if (received.length < end) {
          return;
        }
        const type = started ? received.toString("latin1", 0, 1) : "";
        const text = received.toString("utf8", head + 4, end - 1);
        received = received.subarray(end);
        if (!started) {
          started = true;
          socket.write(SESSION);
        } else if (type === "Q" && !onQuery(text, socket)) {
          const done = message("C", Buffer.from("DONE\0"));
          socket.write(Buffer.concat([done, READY]));
        }
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    for (const socket of sockets) {
      socket.destroy();
    }
  });
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  return `postgresql://user@127.0.0.1:${address.port}/unused`;
}

for (const statement of ["begin", "select 1", "commit"]) {
  test(`a connection that ends at "${statement}" of a transaction rejects it, and the pool goes on`, async (t) => {
    // Without a listener on the client that the transaction holds, the end of
    // the connection is an uncaught exception, which fails this test.
    let ended = 0;
    const url = await fakeServer(t, (text, socket) => {
      if (text !== statement || ended > 0) {
        return false;
      }
      ended += 1;
      socket.destroy();
      return true;
    });
    let poolErrors = 0;
    const connection = createDatabase(url, {
      max: 1,
      onPoolError: () => {
        poolErrors += 1;
      },
    });
    try {
      const run = () =>
        connection.db.transaction((tx) => tx.execute(sql`select 1`));
      await assert.rejects(run());
      assert.equal(ended, 1);
      // The pool has one place: the broken client did not keep it.
      await run();
      await run();
      // The transaction rejected; the pool has nothing of its own to report.
      assert.equal(poolErrors, 0);
    } finally {
      await connection.close();
    }
  });
}

/** The server's answer to a statement that it refuses, or its last word before it ends the connection. */
function refusal(sqlState: string): Buffer {
  return message("E", Buffer.from(`SERROR\0C${sqlState}\0Mrefused\0\0`));
}

test("a connection that ends at the COMMIT makes noticingLostCommits reject with LostCommitError; a refused COMMIT, a read-only transaction, and a connection that ends inside the callback do not", async (t) => {
  const end = (socket: net.Socket) => {
    socket.destroy();
  };
  const refuse = (socket: net.Socket) => {
    socket.write(Buffer.concat([refusal("40001"), READY]));
  };
  const shutDown = (socket: net.Socket) => {
    socket.end(refusal("57P01"));
  };
  for (const [statement, reaction, accessMode, lost] of [
    ["commit", end, "read write", true],
    ["commit", shutDown, "read write", true],
    ["commit", refuse, "read write", false],
    ["commit", end, "read only", false],
    ["select 1", end, "read write", false],
    ["begin", end, "read write", false],
  ] as const) {
    const label = `${reaction.name} at ${statement}, ${accessMode}`;
    let reached = 0;
    const url = await fakeServer(t, (text, socket) => {
      if (!text.startsWith(statement)) {
        return false;
      }
      reached += 1;
      reaction(socket);
      return true;
    });
    const connection = createDatabase(url, { max: 1 });
    const db = noticingLostCommits(connection.db);
    try {
      await assert.rejects(
        withDatabaseErrors(() =>
          db.transaction((tx) => tx.execute(sql`select 1`), { accessMode }),
        ),
        (error: unknown) => {
          assert.ok(error instanceof DatabaseError, label);
          assert.equal(error instanceof LostCommitError, lost, label);
          return true;
        },
      );
      assert.equal(reached, 1, label);
    } finally {
      await connection.close();
    }
  }
});

test("a connection that ends between the callback and the COMMIT, or during the ROLLBACK of a refused COMMIT, counts as a lost commit too", async (t) => {
  const sockets: net.Socket[] = [];
  const statements: string[] = [];
  const url = await fakeServer(t, (text, socket) => {
    sockets.push(socket);
    statements.push(text);
    if (text === "commit") {
      socket.write(Buffer.concat([refusal("40001"), READY]));
      return true;
    }
    if (text === "rollback") {
      socket.destroy();
      return true;
    }
    return false;
  });
  const connection = createDatabase(url, { max: 1 });
  const db = noticingLostCommits(connection.db);
  try {
    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.execute(sql`select 1`);
        const pool: unknown = Reflect.get(connection.db, "$client");
        assert.ok(pool instanceof pg.Pool);
        // The broken client leaves the pool before the COMMIT.
        const removed = once(pool, "remove");
        sockets.at(-1)?.destroy();
        await removed;
      }),
      LostCommitError,
    );
    assert.deepEqual(statements.splice(0), ["begin", "select 1"]);
    await assert.rejects(
      db.transaction((tx) => tx.execute(sql`select 1`)),
      LostCommitError,
    );
    assert.deepEqual(statements, ["begin", "select 1", "commit", "rollback"]);
  } finally {
    await connection.close();
  }
});

test("noticingLostCommits passes the result of a transaction and an error of its callback through", async (t) => {
  const connection = createDatabase(await fakeServer(t, () => false), {
    max: 1,
  });
  const db = noticingLostCommits(connection.db);
  try {
    assert.equal(await db.transaction(async () => "stored"), "stored");
    const refused = new Error("refused");
    await assert.rejects(
      db.transaction(async () => {
        throw refused;
      }),
      (error: unknown) => error === refused,
    );
    // Everything beside the transactions is the database's own.
    await db.execute(sql`select 1`);
  } finally {
    await connection.close();
  }
});

test("a connection that ends at a query outside a transaction rejects it, and the pool goes on", async (t) => {
  // The pool gives the client of a query back itself when it breaks, after
  // keepFromThrowing did: a second release would throw.
  let ended = 0;
  const url = await fakeServer(t, (_text, socket) => {
    if (ended > 0) {
      return false;
    }
    ended += 1;
    socket.destroy();
    return true;
  });
  let poolErrors = 0;
  const connection = createDatabase(url, {
    max: 1,
    onPoolError: () => {
      poolErrors += 1;
    },
  });
  try {
    await assert.rejects(connection.db.execute(sql`select 1`));
    assert.equal(ended, 1);
    await connection.db.execute(sql`select 1`);
    assert.equal(poolErrors, 0);
  } finally {
    await connection.close();
  }
});

test("a query that never gets an answer rejects after the silence, and the pool goes on", async (t) => {
  // The server takes each of these once and says nothing to it, as one whose
  // host is gone.
  const silent = new Set(["select 1", "select 2"]);
  const url = await fakeServer(t, (text) => silent.delete(text));
  const connection = createDatabase(url, { max: 1, silenceTimeoutMs: 2_000 });
  const { db } = connection;
  try {
    await assert.rejects(db.execute(sql`select 1`));
    await db.execute(sql`select 1`);
    await assert.rejects(db.transaction((tx) => tx.execute(sql`select 2`)));
    await db.transaction((tx) => tx.execute(sql`select 1`));
  } finally {
    await connection.close();
  }
});

test("a connection that ends between two statements of a transaction rejects the next one", async (t) => {
  let next = "";
  const sockets: net.Socket[] = [];
  const url = await fakeServer(t, (_text, socket) => {
    sockets.push(socket);
    return false;
  });
  const connection = createDatabase(url, { max: 1 });
  try {
    await assert.rejects(
      connection.db.transaction(async (tx) => {
        await tx.execute(sql`select 1`);
        const pool: unknown = Reflect.get(connection.db, "$client");
        assert.ok(pool instanceof pg.Pool);
        // The broken client leaves the pool before the next statement.
        const removed = once(pool, "remove");
        sockets.at(-1)?.destroy();
        await removed;
        next = await tx.execute(sql`select 2`).then(
          () => "resolved",
          () => "rejected",
        );
        throw new Error("The transaction stops here");
      }),
    );
    // Out here, because the transaction would reject with a failed assertion.
    assert.equal(next, "rejected");
    await connection.db.transaction((tx) => tx.execute(sql`select 3`));
  } finally {
    await connection.close();
  }
});

test("checkDatabaseUrl accepts only safe TLS modes and never repeats the URL", () => {
  const password = "Sup3r-Secret-Passw0rd";
  const base = `postgres://mymandev_migrator:${password}@db.internal.example:5432/mymandev`;
  const messages: string[] = [];
  function check(url: string, production: boolean): string | undefined {
    const problem = checkDatabaseUrl(url, production);
    if (problem !== undefined) {
      messages.push(problem);
    }
    return problem;
  }

  // Accepted outside production: no sslmode, disable and verify-full, with either scheme.
  for (const url of [
    base,
    `${base}?sslmode=disable`,
    `${base}?sslmode=verify-full`,
    base.replace("postgres:", "postgresql:"),
  ]) {
    assert.equal(check(url, false), undefined, url);
  }

  // pg handles these differently from libpq, or skips certificate checks.
  for (const mode of ["bogus", "require", "prefer", "verify-ca", "no-verify"]) {
    assert.equal(
      check(`${base}?sslmode=${mode}`, false),
      "sslmode must be disable or verify-full",
    );
  }
  assert.equal(
    check(`${base}?sslmode=verify-full&uselibpqcompat=true`, false),
    "must not set uselibpqcompat",
  );
  for (const url of [
    base.replace("postgres:", "mysql:"),
    base.replace("postgres:", "https:"),
  ]) {
    assert.equal(
      check(url, false),
      "must use the postgres: or postgresql: scheme",
    );
  }
  assert.equal(check(`no scheme ${password}`, false), "is not a valid URL");

  // pg takes the last value of a repeated parameter, so a URL could pass with
  // its first sslmode and connect with a weaker one.
  for (const [url, production] of [
    [`${base}?sslmode=disable&sslmode=no-verify`, false],
    [
      `${base}?sslmode=verify-full&application_name=a&application_name=b`,
      false,
    ],
    [`${base}?sslmode=verify-full&sslmode=no-verify`, true],
    [`${base}?sslmode=verify-full&sslmode=disable`, true],
  ] as const) {
    assert.equal(
      check(url, production),
      "must not repeat a query parameter",
      url,
    );
  }

  // pg re-encodes a URL with a space or a stray "%" before parsing it, and then
  // reads "ssl%6Dode" as an unknown parameter instead of sslmode.
  for (const [url, production] of [
    [`${base}?application_name=100%`, false],
    [`${base}?ssl%6Dode=verify-full&application_name=a b`, true],
  ] as const) {
    assert.equal(
      check(url, production),
      "must be percent-encoded, without spaces or stray % signs",
      url,
    );
  }

  // Production requires verify-full.
  for (const url of [base, `${base}?sslmode=disable`]) {
    assert.equal(
      check(url, true),
      "sslmode=verify-full is required in production",
    );
  }
  for (const url of [
    `${base}?sslmode=verify-full`,
    `${base}?sslmode=verify-full&application_name=a%20b`,
  ]) {
    assert.equal(check(url, true), undefined, url);
  }

  assert.equal(messages.length, 17);
  for (const message of messages) {
    assert.equal(message.includes(password), false);
    assert.equal(message.includes("db.internal.example"), false);
  }
});
