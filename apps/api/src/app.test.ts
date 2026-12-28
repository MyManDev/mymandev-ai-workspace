import {
  API_ERROR_STATUS,
  ApiErrorBodySchema,
  RevokeDeviceRequestSchema,
} from "@mymandev/protocol";
import assert from "node:assert/strict";
import { once } from "node:events";
import {
  Agent,
  get,
  type IncomingMessage,
  request as requestHttp,
  STATUS_CODES,
} from "node:http";
import { connect, type Socket } from "node:net";
import { text } from "node:stream/consumers";
import { checkServerIdentity } from "node:tls";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { buildApp, type BuildAppOptions } from "./app.ts";
import { loadConfig } from "./config.ts";
import { ApiError } from "./errors.ts";
import { originGuard } from "./gateway.ts";
import { serializeError } from "./log.ts";
import { zodValidatorCompiler } from "./validation.ts";

const SECRET = "SECRET db password=hunter2";

/** Builds an app that the test closes when it ends. Logging is off unless a stream is given. */
async function appFor(
  t: TestContext,
  overrides: Partial<BuildAppOptions> = {},
) {
  const app = await buildApp({
    config: loadConfig({ NODE_ENV: "test" }),
    version: "1.2.3",
    logger: false,
    shutdownGraceMs: 50,
    ...overrides,
  });
  t.after(() => app.close());
  return app;
}

test("/health returns exactly the status and the version", async (t) => {
  const app = await appFor(t);
  const response = await app.inject({ method: "GET", url: "/health" });
  assert.equal(response.statusCode, 200);
  assert.match(response.headers["content-type"] ?? "", /^application\/json/u);
  assert.deepEqual(response.json(), { status: "ok", version: "1.2.3" });
});

test("the limits count the client that the trusted proxy names, and nobody else can name one", async (t) => {
  /** Whether each request in turn is over a limit of one per address. */
  const limited = async (
    env: Record<string, string>,
    requests: ReadonlyArray<readonly [from: string, forwardedFor: string]>,
    logged: string[] = [],
  ) => {
    const app = await appFor(t, {
      config: loadConfig({ NODE_ENV: "test", ...env }),
      logger: {
        stream: {
          write: (line) => {
            const entry = JSON.parse(line) as {
              msg?: string;
              req?: { remoteAddress: string };
            };
            if (entry.msg === "incoming request" && entry.req !== undefined) {
              logged.push(entry.req.remoteAddress);
            }
          },
        },
      },
    });
    app.get(
      "/once",
      { config: { rateLimit: { max: 1, timeWindow: "1 minute" } } },
      () => "ok",
    );
    const answers: boolean[] = [];
    for (const [from, forwardedFor] of requests) {
      const response = await app.inject({
        method: "GET",
        url: "/once",
        remoteAddress: from,
        headers: { "x-forwarded-for": forwardedFor },
      });
      assert.ok([200, 429].includes(response.statusCode));
      answers.push(response.statusCode === 429);
    }
    return answers;
  };
  const proxied = { API_TRUSTED_PROXY: "127.0.0.1" };

  const logged: string[] = [];
  assert.deepEqual(
    await limited(
      proxied,
      [
        ["127.0.0.1", "203.0.113.1"],
        ["127.0.0.1", "203.0.113.2"],
        ["127.0.0.1", "203.0.113.1"],
        // What a client wrote before the proxy's own entry does not count.
        ["127.0.0.1", "198.51.100.7, 203.0.113.2"],
        // An IPv6 client still counts by its /64.
        ["127.0.0.1", "2001:db8:1:2::1"],
        ["127.0.0.1", "2001:db8:1:2::2"],
      ],
      logged,
    ),
    [false, false, true, true, false, true],
  );
  // The log names the client that the limits count.
  assert.deepEqual(logged, [
    "203.0.113.1",
    "203.0.113.2",
    "203.0.113.1",
    "203.0.113.2",
    "2001:db8:1:2::1",
    "2001:db8:1:2::2",
  ]);
  // The same with the other loopback address.
  assert.deepEqual(
    await limited({ API_HOST: "::1", API_TRUSTED_PROXY: "::1" }, [
      ["::1", "203.0.113.1"],
      ["::1", "203.0.113.2"],
      ["::1", "203.0.113.1"],
      ["127.0.0.1", "203.0.113.3"],
      ["127.0.0.1", "203.0.113.4"],
    ]),
    [false, false, true, false, true],
  );
  // Another machine names nobody, also one of the local network, and neither
  // does another loopback address.
  for (const from of ["203.0.113.9", "10.0.0.1", "127.0.0.2", "::1"]) {
    assert.deepEqual(
      await limited(proxied, [
        [from, "203.0.113.1"],
        [from, "203.0.113.2"],
      ]),
      [false, true],
      from,
    );
  }
  // Without a trusted proxy, the header is not read.
  assert.deepEqual(
    await limited({}, [
      ["127.0.0.1", "203.0.113.1"],
      ["127.0.0.1", "203.0.113.2"],
    ]),
    [false, true],
  );
});

test("an unknown route gets a generic 404 that echoes neither method nor path", async (t) => {
  const app = await appFor(t);
  const response = await app.inject({
    method: "DELETE",
    url: "/admin/secret-path?token=abc",
  });
  assert.equal(response.statusCode, 404);
  assert.deepEqual(response.json(), {
    statusCode: 404,
    error: "Not Found",
    message: "Not Found",
    code: "not_found",
  });
  assert.equal(response.body.includes("DELETE"), false);
  assert.equal(response.body.includes("secret-path"), false);
});

test("a thrown error never sends its message, whatever statusCode it carries", async (t) => {
  const app = await appFor(t);
  const statuses = [200, 302, 0, 404, 500];
  for (const status of statuses) {
    app.get(`/throws/${status}`, async () => {
      throw Object.assign(new Error(SECRET), { statusCode: status });
    });
  }
  for (const status of statuses) {
    const response = await app.inject({
      method: "GET",
      url: `/throws/${status}`,
    });
    assert.equal(response.body.includes("hunter2"), false, String(status));
    if (status === 404) {
      assert.equal(response.statusCode, 404);
      assert.deepEqual(response.json(), {
        statusCode: 404,
        error: "Not Found",
        message: "Not Found",
        code: "not_found",
      });
    } else {
      assert.equal(response.statusCode, 500, String(status));
      assert.deepEqual(response.json(), {
        statusCode: 500,
        error: "Internal Server Error",
        message: "Internal Server Error",
        code: "internal_error",
      });
    }
  }
});

test("a schema validation failure returns 400 with Fastify's message, without coercion or property removal", async (t) => {
  const app = await appFor(t);
  let handled = false;
  app.post(
    "/numbers",
    {
      schema: {
        body: {
          type: "object",
          properties: { n: { type: "integer" } },
          required: ["n"],
          additionalProperties: false,
        },
      },
    },
    async () => {
      handled = true;
      return { accepted: true };
    },
  );
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ n: "1" }, "body/n must be integer"],
    // Fastify's default strips the unknown property and runs the handler.
    [{ n: 1, extra: true }, "body must NOT have additional properties"],
  ];
  for (const [payload, message] of cases) {
    const response = await app.inject({
      method: "POST",
      url: "/numbers",
      payload,
    });
    assert.equal(response.statusCode, 400, message);
    assert.deepEqual(response.json(), {
      statusCode: 400,
      error: "Bad Request",
      message,
      code: "bad_request",
    });
  }
  assert.equal(handled, false);
});

test("a body over the limit returns 413, and requests have a timeout", async (t) => {
  const app = await appFor(t, {
    config: loadConfig({ API_BODY_LIMIT_BYTES: "1024" }),
  });
  assert.equal(app.initialConfig.bodyLimit, 1024);
  // Fastify's types omit requestTimeout from initialConfig, but the value is there.
  assert.equal(Reflect.get(app.initialConfig, "requestTimeout"), 30_000);
  app.post("/echo", async () => ({ accepted: true }));
  const response = await app.inject({
    method: "POST",
    url: "/echo",
    headers: { "content-type": "application/json" },
    payload: JSON.stringify({ text: "x".repeat(2048) }),
  });
  assert.equal(response.statusCode, 413);
  assert.equal(response.json().message, "Request body is too large");
  assert.equal(response.json().code, "bad_request");
});

test("a JSON body with __proto__ returns 400", async (t) => {
  const app = await appFor(t);
  let handled = false;
  app.post("/echo", async () => {
    handled = true;
    return { accepted: true };
  });
  const response = await app.inject({
    method: "POST",
    url: "/echo",
    headers: { "content-type": "application/json" },
    payload: '{"n":1,"__proto__":{"polluted":true}}',
  });
  assert.equal(response.statusCode, 400);
  assert.equal(handled, false);
  assert.equal(Object.prototype.hasOwnProperty.call({}, "polluted"), false);
});

test("logs never contain query strings, and errors with query data are redacted", async (t) => {
  const token = "SECRET_URL_TOKEN_1";
  const lines: string[] = [];
  const app = await appFor(t, {
    logger: { stream: { write: (line) => void lines.push(line) } },
  });
  app.get("/fails", async () => {
    // Like a database error: the message and the params carry query values.
    throw Object.assign(new Error(`insert failed with params ${token}`), {
      query: "insert into messages ...",
      params: [token],
    });
  });
  // injectWS never settles unless the app is ready.
  await app.ready();
  for (const url of ["/health", "/nope", "/fails"]) {
    await app.inject({
      method: "GET",
      url: `${url}?token=${token}`,
      // trustProxy is off: a client-chosen forwarding header is not logged as the address.
      headers: { "x-forwarded-for": "203.0.113.9" },
    });
  }
  // Only /ws upgrades. Otherwise a handshake on /health would skip the Origin
  // check, and the WebSocket plugin would log its full URL.
  for (const headers of [{}, { origin: "https://evil.example" }]) {
    await assert.rejects(
      app.injectWS(`/health?token=${token}`, { headers }),
      /404/u,
    );
  }
  // HEAD /ws is not a route, so the WebSocket handler never runs for it.
  const head = await app.inject({ method: "HEAD", url: `/ws?token=${token}` });
  assert.equal(head.statusCode, 404);
  // Without GitHub sign-in and a database, /ws is not available either. The
  // gateway test checks the logs of a handshake that opens.
  await assert.rejects(app.injectWS(`/ws?token=${token}`), /404/u);

  const entries = lines.map(
    (line) => JSON.parse(line) as Record<string, unknown>,
  );
  const requests = entries
    .filter((entry) => entry.msg === "incoming request")
    .map(
      (entry) =>
        entry.req as { url?: string; remoteAddress?: string } | undefined,
    );
  assert.deepEqual(
    requests.map((request) => request?.url),
    ["/health", "/nope", "/fails", "/health", "/health", "/ws", "/ws"],
  );
  for (const request of requests.slice(0, 3)) {
    assert.equal(request?.remoteAddress, "127.0.0.1");
  }
  // Only the failing route logs at error level, through the redacting serializer.
  const failures = entries.filter((entry) => Number(entry.level) >= 50);
  assert.deepEqual(
    failures.map((entry) => entry.msg),
    ["request failed"],
  );
  assert.deepEqual(
    failures.map((entry) => (entry.err as { message?: string }).message),
    ["[redacted: may contain query data]"],
  );
  for (const line of lines) {
    assert.equal(line.includes(token), false, line);
  }

  const leaked = "SECRET_TOKEN_MATERIAL";
  const databaseError = Object.assign(
    new Error(`insert failed with params ${leaked}`),
    { query: "insert into messages ...", params: [leaked] },
  );
  const wrapped = new Error(`query failed: ${leaked}`, {
    cause: databaseError,
  });
  for (const error of [databaseError, wrapped]) {
    const serialized = serializeError(error);
    assert.equal(serialized.message, "[redacted: may contain query data]");
    assert.equal(serialized.stack, "");
    assert.equal(JSON.stringify(serialized).includes(leaked), false);
  }
  const plain = serializeError(
    Object.assign(new Error("plain"), { code: "E_PLAIN", statusCode: 500 }),
  );
  assert.equal(plain.message, "plain");
  assert.equal(plain.code, "E_PLAIN");
  assert.equal(plain.statusCode, 500);
});

test("a network error is logged with its code and without the server's name or address", async () => {
  const refused = await new Promise<Error>((resolve) => {
    connect(1, "127.0.0.1").once("error", resolve);
  });
  // As Node.js makes it; a real lookup depends on the network's resolver.
  const unknown = Object.assign(
    new Error("getaddrinfo ENOTFOUND database.invalid"),
    {
      errno: -3008,
      code: "ENOTFOUND",
      syscall: "getaddrinfo",
      hostname: "database.invalid",
    },
  );
  const mismatch = checkServerIdentity("database.invalid", {
    subject: { CN: "other.invalid" },
    subjectaltname: "DNS:other.invalid",
  } as Parameters<typeof checkServerIdentity>[1]);
  assert.ok(mismatch);

  for (const [error, code] of [
    [refused, "ECONNREFUSED"],
    [unknown, "ENOTFOUND"],
    [mismatch, "ERR_TLS_CERT_ALTNAME_INVALID"],
  ] as const) {
    assert.match(error.message, /127\.0\.0\.1|\.invalid/u);
    const wrapped = new Error(`failed: ${error.message}`, { cause: error });
    for (const serialized of [serializeError(error), serializeError(wrapped)]) {
      const text = JSON.stringify(serialized);
      assert.doesNotMatch(text, /127\.0\.0\.1|\.invalid/u);
      assert.ok(text.includes(code), text);
    }
  }
});

test("an ApiError answers with its code's fixed status, the status text, and the code", async (t) => {
  const app = await appFor(t);
  const codes = [
    "device_too_new",
    "invitation_invalid",
    "conflict",
    "sign_in_unavailable",
  ] as const;
  for (const code of codes) {
    app.get(`/api-error/${code}`, async () => {
      throw new ApiError(code);
    });
  }
  for (const code of codes) {
    const response = await app.inject({
      method: "GET",
      url: `/api-error/${code}`,
    });
    const status = API_ERROR_STATUS[code];
    assert.equal(response.statusCode, status, code);
    const body = response.json();
    assert.deepEqual(body, {
      statusCode: status,
      error: STATUS_CODES[status],
      message: STATUS_CODES[status],
      code,
    });
    assert.equal(ApiErrorBodySchema.safeParse(body).success, true, code);
  }
});

test("a rate-limited route answers 429 with rate_limited and Retry-After", async (t) => {
  const app = await appFor(t);
  app.get(
    "/limited",
    { config: { rateLimit: { max: 1, timeWindow: 60_000 } } },
    async () => ({ ok: true }),
  );
  app.get("/unlimited", async () => ({ ok: true }));
  assert.equal(
    (await app.inject({ method: "GET", url: "/limited" })).statusCode,
    200,
  );
  const limited = await app.inject({ method: "GET", url: "/limited" });
  assert.equal(limited.statusCode, 429);
  assert.deepEqual(limited.json(), {
    statusCode: 429,
    error: "Too Many Requests",
    message: "Too Many Requests",
    code: "rate_limited",
  });
  assert.match(String(limited.headers["retry-after"]), /^[0-9]+$/u);
  for (let index = 0; index < 3; index += 1) {
    assert.equal(
      (await app.inject({ method: "GET", url: "/unlimited" })).statusCode,
      200,
    );
  }
});

test("zod schemas validate in their scope: unknown keys are stripped, and a failure names the path without the value", async (t) => {
  const app = await appFor(t);
  const received: unknown[] = [];
  await app.register(async (scope) => {
    scope.setValidatorCompiler(zodValidatorCompiler);
    scope.post(
      "/devices/revoke-test",
      { schema: { body: RevokeDeviceRequestSchema } },
      async (request) => {
        received.push(request.body);
        return { ok: true };
      },
    );
  });
  const ok = await app.inject({
    method: "POST",
    url: "/devices/revoke-test",
    payload: { reason: "lost", role: "owner" },
  });
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(received, [{ reason: "lost" }]);

  const secret = "SECRET-reason-value";
  const bad = await app.inject({
    method: "POST",
    url: "/devices/revoke-test",
    payload: { reason: secret },
  });
  assert.equal(bad.statusCode, 400);
  const body = bad.json();
  assert.equal(body.code, "bad_request");
  assert.match(body.message, /^body\/reason: /u);
  assert.equal(bad.body.includes(secret), false);
  assert.equal(received.length, 1);

  const missing = await app.inject({
    method: "POST",
    url: "/devices/revoke-test",
    payload: {},
  });
  assert.equal(missing.statusCode, 400);
  assert.match(missing.json().message, /^body\/reason: /u);
});

test("GET routes get no automatic HEAD route, so a limit is never doubled", async (t) => {
  const app = await appFor(t);
  let calls = 0;
  app.get(
    "/limited-get",
    { config: { rateLimit: { max: 1, timeWindow: 60_000 } } },
    async () => {
      calls += 1;
      return { ok: true };
    },
  );
  const head = await app.inject({ method: "HEAD", url: "/limited-get" });
  assert.equal(head.statusCode, 404);
  assert.equal(calls, 0);
  assert.equal(
    (await app.inject({ method: "GET", url: "/limited-get" })).statusCode,
    200,
  );
  assert.equal(
    (await app.inject({ method: "GET", url: "/limited-get" })).statusCode,
    429,
  );
});

test("a bad URL and an over-long path parameter get the generic body without the path", async (t) => {
  const app = await appFor(t);
  app.get("/items/:id", async () => ({ ok: true }));
  const cases: [url: string, status: number][] = [
    ["/%zz-SECRET-path", 400],
    ["/%c0-SECRET-path", 400],
    [`/items/${"SECRET".repeat(40)}`, 414],
  ];
  for (const [url, status] of cases) {
    const response = await app.inject({ method: "GET", url });
    assert.equal(response.statusCode, status, url);
    const body = response.json();
    assert.deepEqual(body, {
      statusCode: status,
      error: STATUS_CODES[status],
      message: STATUS_CODES[status],
      code: "bad_request",
    });
    assert.equal(ApiErrorBodySchema.safeParse(body).success, true, url);
    assert.equal(response.body.includes("SECRET"), false, url);
  }
});

test("the origin guard's 403 carries forbidden", async (t) => {
  const app = await appFor(t);
  app.get("/guarded", { onRequest: originGuard([]) }, async () => ({
    ok: true,
  }));
  const response = await app.inject({
    method: "GET",
    url: "/guarded",
    headers: { origin: "https://evil.example" },
  });
  assert.equal(response.statusCode, 403);
  assert.deepEqual(response.json(), {
    statusCode: 403,
    error: "Forbidden",
    message: "Forbidden",
    code: "forbidden",
  });
});

test("a validation message is cut to the length that the error body schema allows", async (t) => {
  const app = await appFor(t);
  const name = "p".repeat(150);
  app.post(
    "/long-name",
    {
      schema: {
        body: {
          type: "object",
          properties: { [name]: { type: "integer" } },
          required: [name],
        },
      },
    },
    async () => ({ ok: true }),
  );
  const response = await app.inject({
    method: "POST",
    url: "/long-name",
    payload: { [name]: "x" },
  });
  assert.equal(response.statusCode, 400);
  const body = response.json();
  assert.equal(body.message.length <= 100, true);
  assert.equal(ApiErrorBodySchema.safeParse(body).success, true);
});

test("an error on the connection itself is answered with a code", async (t) => {
  const app = await appFor(t);
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  assert.ok(address !== null && typeof address === "object");
  const crlf = String.fromCharCode(13, 10);
  const raw = await new Promise<string>((resolve, reject) => {
    const socket = connect(address.port, "127.0.0.1", () => {
      socket.write(`NOT A REQUEST LINE${crlf}${crlf}`);
    });
    let data = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      data += chunk;
    });
    socket.on("close", () => resolve(data));
    socket.on("error", reject);
  });
  assert.match(raw, /^HTTP\/1\.1 400 Bad Request/u);
  const body = JSON.parse(raw.slice(raw.indexOf(`${crlf}${crlf}`) + 4));
  assert.deepEqual(body, {
    statusCode: 400,
    error: "Bad Request",
    message: "Bad Request",
    code: "bad_request",
  });
});

test("a request while the API closes gets 503 with a code", async (t) => {
  // Long enough that no connection is ended before its request arrives.
  const app = await appFor(t, {
    shutdownGraceMs: 60_000,
    shutdownRequestsMs: 60_000,
  });
  app.get("/during-close", async () => ({ ok: true }));
  let release: () => void = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  // Runs after the API's own preClose hook, so the API is already closing.
  app.addHook("preClose", () => blocked);
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  assert.ok(address !== null && typeof address === "object");
  const closed = app.close();
  try {
    const response = await fetch(
      `http://127.0.0.1:${address.port}/during-close`,
    );
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("connection"), "close");
    const body = {
      statusCode: 503,
      error: "Service Unavailable",
      message: "Service Unavailable",
      code: "internal_error",
    };
    assert.deepEqual(await response.json(), body);

    // So does a WebSocket handshake, which nothing upgrades any more.
    const handshake = requestHttp(`http://127.0.0.1:${address.port}/ws`, {
      agent: false,
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": "AAAAAAAAAAAAAAAAAAAAAA==",
      },
    });
    handshake.end();
    const [answer] = (await once(handshake, "response")) as [IncomingMessage];
    assert.equal(answer.statusCode, 503);
    assert.deepEqual(JSON.parse(await text(answer)), body);
  } finally {
    release();
    await closed;
  }
});

/** Listens on a free port of the loopback address and returns the port. */
async function listeningPort(app: Awaited<ReturnType<typeof appFor>>) {
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  assert.ok(address !== null && typeof address === "object");
  return address.port;
}

/** Fails when the API takes far longer to close than the test gives it. */
async function closesSoon(closed: Promise<unknown>): Promise<void> {
  const timer = new AbortController();
  const late = delay(15_000, "late", { signal: timer.signal, ref: false });
  try {
    assert.notEqual(await Promise.race([closed, late]), "late");
  } finally {
    timer.abort();
    late.catch(() => undefined);
  }
}

test("a request that offers another protocol than WebSocket gets the answer of its route, and its connection ends", async (t) => {
  const app = await appFor(t);
  app.post("/echo", async (request) => request.body);
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const agent = new Agent({ keepAlive: true });
  t.after(() => agent.destroy());
  const send = async (
    method: string,
    path: string,
    headers: Readonly<Record<string, string>>,
    body?: string,
  ) => {
    const request = requestHttp(address + path, { agent, method, headers });
    request.end(body);
    const [response] = (await once(request, "response")) as [IncomingMessage];
    return {
      statusCode: response.statusCode,
      connection: response.headers.connection,
      body: await text(response),
    };
  };

  const plain = await send("GET", "/health", {});
  assert.equal(plain.statusCode, 200);
  assert.equal(plain.connection, "keep-alive");
  const health = { ...plain, connection: "close" };
  // What `curl --http2` sends to an address without TLS.
  const http2 = {
    connection: "Upgrade, HTTP2-Settings",
    upgrade: "h2c",
    "http2-settings": "AAMAAABkAAQAoAAAAAIAAAAA",
  };
  assert.deepEqual(await send("GET", "/health", http2), health);
  assert.deepEqual(
    await send("GET", "/health", { connection: "Upgrade", upgrade: "other/1" }),
    health,
  );
  const body = JSON.stringify({ text: "hello" });
  assert.deepEqual(
    await send(
      "POST",
      "/echo",
      { ...http2, "content-type": "application/json" },
      body,
    ),
    { statusCode: 200, connection: "close", body },
  );

  // A WebSocket handshake is still refused everywhere but on /ws.
  const handshake = await send("GET", "/health", {
    connection: "Upgrade",
    upgrade: "WebSocket",
    "sec-websocket-version": "13",
    "sec-websocket-key": "AAAAAAAAAAAAAAAAAAAAAA==",
  });
  assert.equal(handshake.statusCode, 404);
  assert.equal(
    ApiErrorBodySchema.parse(JSON.parse(handshake.body)).code,
    "not_found",
  );
});

test("a request sent right behind one that offers another protocol never gets the answer of a later one", async (t) => {
  // Node.js reads nothing more of what came together with such an offer. On
  // a connection that stays open, the client would take the next answer for
  // that of the lost request.
  const app = await appFor(t);
  app.get("/lost", async () => "lost");
  app.get("/later", async () => "later");
  const port = await listeningPort(app);
  const crlf = String.fromCharCode(13, 10);
  const get = (path: string, ...headers: string[]) =>
    [`GET ${path} HTTP/1.1`, "Host: 127.0.0.1", ...headers, "", ""].join(crlf);
  for (const [path, status] of [
    ["/health", 200],
    ["/no-such-route", 404],
  ] as const) {
    const socket = connect(port, "127.0.0.1");
    t.after(() => socket.destroy());
    socket.setEncoding("utf8");
    let raw = "";
    socket.on("data", (chunk: string) => {
      // The first answer is there: the client sends its next request.
      if (raw === "") {
        socket.write(get("/later", "Connection: close"));
      }
      raw += chunk;
    });
    // The write above can meet a connection that the server has ended.
    socket.on("error", () => undefined);
    const closed = new Promise((resolve) => socket.on("close", resolve));
    socket.write(
      get(path, "Connection: Upgrade", "Upgrade: h2c") + get("/lost"),
    );
    await closesSoon(closed);
    assert.deepEqual(
      [...raw.matchAll(/HTTP\/1\.1 (\d{3}) /gu)].map((match) => match[1]),
      [String(status)],
      path,
    );
  }
});

test("every WebSocket handshake that is refused ends its connection, whatever the client does", async (t) => {
  const app = await appFor(t);
  app.get("/items/:id", async () => ({ ok: true }));
  app.get("/slow", async () => {
    await delay(100);
    return { ok: true };
  });
  const port = await listeningPort(app);
  const crlf = String.fromCharCode(13, 10);
  const get = (path: string, ...headers: string[]) =>
    [`GET ${path} HTTP/1.1`, "Host: 127.0.0.1", ...headers, "", ""].join(crlf);
  const handshake = (path: string) =>
    get(
      path,
      "Connection: Upgrade",
      "Upgrade: websocket",
      "Sec-WebSocket-Version: 13",
      "Sec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==",
    );
  const cases: [name: string, sent: string, statuses: number[]][] = [
    ["another path", handshake("/health"), [404]],
    ["a malformed URL", handshake("/%zz"), [400]],
    ["an over-long parameter", handshake(`/items/${"x".repeat(200)}`), [414]],
    // Sent before the answer to the request in front of it.
    ["behind a request", get("/slow") + handshake("/ws"), [200, 404]],
    ["behind a refusal", get("/health", "Expect: x") + handshake("/ws"), [417]],
  ];
  for (const [name, sent, statuses] of cases) {
    const accepted = once(app.server, "connection");
    // The client never ends the connection by itself.
    const client = connect({ port, host: "127.0.0.1", allowHalfOpen: true });
    t.after(() => client.destroy());
    client.on("error", () => undefined);
    client.setEncoding("utf8");
    let raw = "";
    client.on("data", (chunk: string) => {
      raw += chunk;
    });
    const [socket] = (await accepted) as [Socket];
    const closed = new Promise((resolve) => socket.on("close", resolve));
    const ended = new Promise((resolve) => client.on("end", resolve));
    client.write(sent);
    await closesSoon(closed);
    await closesSoon(ended);
    assert.deepEqual(
      [...raw.matchAll(/HTTP\/1\.1 (\d{3}) /gu)].map((match) =>
        Number(match[1]),
      ),
      statuses,
      name,
    );
    const body = raw.slice(raw.lastIndexOf(crlf + crlf) + 4);
    assert.equal(
      ApiErrorBodySchema.parse(JSON.parse(body)).statusCode,
      statuses.at(-1),
      name,
    );
  }
});

test("a connection that never sends a request does not hold the shutdown", async (t) => {
  const app = await appFor(t);
  let hookRan = false;
  app.addHook("onClose", async () => {
    hookRan = true;
  });
  const port = await listeningPort(app);
  const accepted = once(app.server, "connection");
  const silent = connect(port, "127.0.0.1");
  // One that has begun a request and stops in the middle of its headers.
  const unfinished = connect(port, "127.0.0.1");
  try {
    await Promise.all(
      [silent, unfinished].map(async (socket) => {
        socket.on("error", () => undefined);
        await once(socket, "connect");
      }),
    );
    await accepted;
    unfinished.write("GET /health HTTP/1.1\r\nHost: a");
    await closesSoon(app.close());
    assert.equal(hookRan, true);
  } finally {
    silent.destroy();
    unfinished.destroy();
  }
});

test("a request that runs when the shutdown begins is answered, and its kept-alive connection ends", async (t) => {
  const app = await appFor(t);
  let started: () => void = () => {};
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  let answer: () => void = () => {};
  const blocked = new Promise<void>((resolve) => {
    answer = resolve;
  });
  app.get("/slow", async () => {
    started();
    await blocked;
    return { ok: true };
  });
  const port = await listeningPort(app);
  const agent = new Agent({ keepAlive: true });
  try {
    const request = get({ agent, host: "127.0.0.1", port, path: "/slow" });
    const answered = once(request, "response") as Promise<[IncomingMessage]>;
    await running;
    const closed = app.close();
    // Longer than the grace period of the connections without a request.
    await delay(200);
    answer();
    const [response] = await answered;
    response.resume();
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers.connection, "close");
    await closesSoon(closed);
  } finally {
    agent.destroy();
  }
});

test("a request that never ends holds the shutdown only until its own bound", async (t) => {
  const app = await appFor(t, { shutdownRequestsMs: 200 });
  let started: () => void = () => {};
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  app.get("/stuck", () => {
    started();
    return new Promise(() => undefined);
  });
  const port = await listeningPort(app);
  const request = get({ host: "127.0.0.1", port, path: "/stuck" });
  const cut = once(request, "error");
  await running;
  await closesSoon(app.close());
  await cut;
});
