import rateLimit, { normalizeIP } from "@fastify/rate-limit";
import websocket from "@fastify/websocket";
import {
  checkErasureNotification,
  createDatabase,
  type Database,
  noticingLostCommits,
  type NotificationSessions,
  pgNotificationSessions,
} from "@mymandev/database";
import { genericApiErrorCode, MAX_FRAME_BYTES } from "@mymandev/protocol";
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from "fastify";
import { type ServerResponse, STATUS_CODES } from "node:http";
import type { Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import {
  RecentRevocations,
  SignInAttempts,
  SignInCodes,
} from "./auth/attempts.ts";
import { createAccessCheck } from "./auth/authenticate.ts";
import { createGitHubApi, type GitHubApi } from "./auth/github-api.ts";
import { registerGitHubSignIn } from "./auth/github-routes.ts";
import { registerGitHubWebhook } from "./auth/github-webhook.ts";
import { registerDeviceRoutes } from "./auth/device-routes.ts";
import { registerSignIn } from "./auth/sign-in.ts";
import { AccessTokens, Challenges } from "./auth/tokens.ts";
import type { Config } from "./config.ts";
import { ApiError } from "./errors.ts";
import {
  CloseCode,
  ConnectionRegistry,
  GATEWAY_PATH,
  registerGateway,
  socketErrorHandler,
  type EventHandler,
} from "./gateway.ts";
import { dispatchDeviceEvents } from "./device-events.ts";
import { ErasureListener } from "./erasure-listener.ts";
import { serializeError, serializeRequest } from "./log.ts";
import { trackConnections } from "./open-connections.ts";
import { registerGrantRoutes } from "./grants/grant-routes.ts";
import { registerProviderConnectionRoutes } from "./providers/provider-connection-routes.ts";
import { runTransitionHandler } from "./workspaces/agent-events.ts";
import { chatSendHandler } from "./workspaces/chat-events.ts";
import { ErasureReplay } from "./workspaces/erasure-events.ts";
import {
  type AccountFrameHandler,
  type ApproverEventHandler,
  deliverApproverEvent,
  deliverWorkspaceEvent,
  type WorkspaceEventHandler,
} from "./workspaces/events.ts";
import { registerWorkspaceRoutes } from "./workspaces/workspace-routes.ts";
import { WorkspaceReloads } from "./workspace-reloads.ts";

export type BuildAppOptions = Readonly<{
  config: Config;
  /** The application version that `/health` reports. */
  version: string;
  /**
   * Receives every event that passed identity binding, with its
   * authenticated connection. The default logs it at debug level and hands
   * it to the handler of its type (`dispatchDeviceEvents`): a
   * `chat.message.send` is stored and delivered (#27), and an
   * `agent.run.state_changed` is recorded and relayed (#28).
   */
  onEvent?: EventHandler;
  /**
   * Receives each membership and project event that the server originates, after the
   * transaction that made the change committed and after the gateway
   * delivered it to the workspace's subscribed connections. Tests use it to
   * observe the events. Default: nothing more.
   */
  onWorkspaceEvent?: WorkspaceEventHandler;
  /**
   * Receives each join request event (#210) with the workspace's owner and
   * admins, after the transaction that made the change committed and after
   * the gateway delivered it to their subscribed connections. Tests use it
   * to observe the events. Default: nothing more.
   */
  onApproverEvent?: ApproverEventHandler;
  /**
   * The open WebSocket connections. The default is a new registry; tests
   * pass one to count or close connections.
   */
  connections?: ConnectionRegistry;
  /**
   * Whether the gateway sends `connection.heartbeat` every 15 seconds (#316).
   * Default: true, which the server runs with. The test apps turn it off, so
   * that a test client never reads a heartbeat in place of the frame it
   * waits for; only the heartbeat tests turn it on.
   */
  connectionHeartbeat?: boolean;
  /**
   * How long shutdown waits for WebSocket clients to close, and for a
   * connection without a running request to send one. Default: 2000 ms.
   */
  shutdownGraceMs?: number;
  /** How long shutdown waits for the running requests. Default: 8000 ms. */
  shutdownRequestsMs?: number;
  /**
   * `false` turns logging off. A `stream` receives the JSON log lines instead
   * of standard output. Default: standard output.
   */
  logger?: false | Readonly<{ stream: { write(line: string): void } }>;
  /** The GitHub calls of sign-in. The default calls GitHub; tests pass a stub. */
  github?: GitHubApi;
  /** The clock, in milliseconds since the epoch. Default: Date.now. */
  now?: () => number;
  /**
   * The database. The default connects to DATABASE_URL and closes the pool
   * when the API closes; tests pass a test database. Without either, the
   * routes that need the database answer the generic 404.
   */
  database?: Database;
  /**
   * Where the API listens for the notifications of an operator's account
   * erasure or disable, which it replays as live events (#341, #350; ADR
   * 0014, update of 2026-11-25). The default is a dedicated session to
   * DATABASE_URL, outside the pool (`pgNotificationSessions`), when the API
   * connects to the database itself; with `database` given and no sessions,
   * nothing listens.
   * Only an API with the gateway listens: without it, nobody is connected.
   */
  erasureNotifications?: NotificationSessions;
  /**
   * The waits of the erasure listener between two attempts. Default: 1
   * second, doubling up to 30 seconds (`ErasureListener`); tests shorten
   * them.
   */
  erasureListenerBackoff?: Readonly<{ initialMs: number; maxMs: number }>;
}>;

/** In-memory sign-in state (ADR 0014, "Lifetimes" and "Limits"). */
/** The IPv6 prefix length that one client counts as, in every address limit. */
const IPV6_LIMIT_PREFIX = 64;
const MAX_OPEN_ATTEMPTS = 1_000;
const ATTEMPT_LIFETIME_MS = 10 * 60_000;
const SIGN_IN_CODE_LIFETIME_MS = 60_000;
const MAX_OPEN_CHALLENGES = 1_000;
const CHALLENGE_LIFETIME_MS = 60_000;
/** Far above 20 devices per account with one token each 15 minutes. */
const MAX_ACCESS_TOKENS = 100_000;
const ACCESS_TOKEN_LIFETIME_MS = 15 * 60_000;
/**
 * GitHub revocations stay in memory as long as a sign-in whose identity was
 * read before them can finish: an attempt and its code (#115), and 2 minutes
 * more as a margin. The sign-in checks again after its commit, which comes
 * after it took the code by as long as its queries run, each up to the
 * database's statement timeout of 30 seconds. The cap is far above the
 * revocations that GitHub sends in that time.
 */
const MAX_RECENT_REVOCATIONS = 10_000;
const RECENT_REVOCATION_MARGIN_MS = 2 * 60_000;
const RECENT_REVOCATION_LIFETIME_MS =
  ATTEMPT_LIFETIME_MS + SIGN_IN_CODE_LIFETIME_MS + RECENT_REVOCATION_MARGIN_MS;

const REQUEST_TIMEOUT_MS = 30_000;

const DEFAULT_SHUTDOWN_GRACE_MS = 2_000;

/** Below the 10 seconds after which `server.ts` ends the process by force. */
const DEFAULT_SHUTDOWN_REQUESTS_MS = 8_000;

const NOT_FOUND = {
  statusCode: 404,
  error: "Not Found",
  message: "Not Found",
  code: "not_found",
} as const;

const healthResponse = {
  type: "object",
  properties: {
    status: { type: "string", const: "ok" },
    version: { type: "string" },
  },
  required: ["status", "version"],
} as const;

/** ApiErrorBodySchema allows at most this many characters in `message`. */
const MAX_MESSAGE_LENGTH = 100;

/** The versions of the WebSocket protocol that the WebSocket library speaks. */
const WEBSOCKET_VERSIONS: readonly string[] = ["13", "8"];

const CRLF = String.fromCharCode(13, 10);

/** The error body for a status, with the status text as the message and a generic code. */
function genericBody(statusCode: number) {
  const reason = STATUS_CODES[statusCode] ?? "Error";
  return {
    statusCode,
    error: reason,
    message: reason,
    code: genericApiErrorCode(statusCode),
  };
}

/**
 * Answers errors that Node.js reports on the connection before Fastify sees a
 * request (a malformed request line, headers over the limit, a timeout), like
 * Fastify's default handler but with a code.
 */
function clientErrorHandler(error: Error & { code?: string }, socket: Socket) {
  if (error.code === "ECONNRESET" || socket.destroyed) {
    return;
  }
  const statusCode =
    error.code === "ERR_HTTP_REQUEST_TIMEOUT"
      ? 408
      : error.code === "HPE_HEADER_OVERFLOW"
        ? 431
        : 400;
  const body = JSON.stringify(genericBody(statusCode));
  if (socket.writable) {
    socket.write(
      [
        `HTTP/1.1 ${statusCode} ${STATUS_CODES[statusCode] ?? "Error"}`,
        `Content-Length: ${Buffer.byteLength(body)}`,
        "Content-Type: application/json; charset=utf-8",
        "Connection: close",
        "",
        body,
      ].join(CRLF),
    );
  }
  socket.destroy(error);
}

// Fastify types the error handler's `error` as unknown, so narrow it.
function statusCodeOf(error: unknown): number {
  if (
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    typeof error.statusCode === "number"
  ) {
    return error.statusCode;
  }
  return 500;
}

/**
 * Whether the connection ends with the answer because the request offers
 * another protocol. Node.js drops what came right behind such a request, also
 * when the offer is ignored, so on a connection that stays open a client that
 * sent its next request ahead would take a later answer for that request's.
 */
function endsWithAnswer(headers: FastifyRequest["headers"]): boolean {
  return headers.upgrade !== undefined;
}

/** Fastify's own client errors (validation, 413, 415) have FST_ codes and safe messages. */
function isFastifyError(error: unknown): error is Error & { code: string } {
  return (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    error.code.startsWith("FST_")
  );
}

/**
 * Builds the API application without listening. The caller decides when to
 * listen (`server.ts`) or injects requests directly (tests).
 */
export async function buildApp(
  options: BuildAppOptions,
): Promise<FastifyInstance> {
  const { config } = options;
  const graceMs = options.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS;
  /** Set when the shutdown begins (the preClose hook below). */
  let closing = false;

  const app = Fastify({
    logger:
      options.logger === false
        ? false
        : {
            level: config.logLevel,
            serializers: { req: serializeRequest, err: serializeError },
            ...(options.logger === undefined
              ? {}
              : { stream: options.logger.stream }),
          },
    bodyLimit: config.bodyLimitBytes,
    // One exact address or none. With `true`, a client could choose the
    // address that the limits count; a number of hops does not say who
    // connects, and Fastify then trusts nobody.
    trustProxy: config.trustedProxy ?? false,
    // Without this, Node.js hands every request that offers another protocol
    // to the WebSocket plugin, which takes it for a handshake. A server may
    // ignore such an offer (RFC 9110, section 7.8), so a request that offers
    // HTTP/2, as `curl --http2` does, gets the answer of its route. While the
    // API closes, the plugin listens no more, and Node.js would end the
    // connection of a handshake without the 503. While an earlier request of
    // the same connection runs, the plugin could not answer a handshake, and
    // nothing would end the connection, so it counts as a plain request too.
    http: {
      shouldUpgradeCallback: (request) =>
        !closing &&
        request.headers.upgrade?.toLowerCase() === "websocket" &&
        !openConnections.isRunning(request.socket),
    },
    requestTimeout: REQUEST_TIMEOUT_MS,
    // A HEAD route per GET route would get its own rate-limit budget and run
    // the GET handler, which doubles every limit.
    exposeHeadRoutes: false,
    // The default answers to a bad URL and to an over-long path parameter
    // echo the path and carry a Fastify code instead of an API error code.
    // No hook runs for them, and the WebSocket plugin ends the connection of a
    // refused handshake in one, so that is done here.
    frameworkErrors: (error, request, reply) => {
      const received = statusCodeOf(error);
      const statusCode = received >= 400 && received <= 499 ? received : 400;
      const answer = reply as FastifyReply;
      const { headers, socket } = (request as FastifyRequest).raw;
      if (endsWithAnswer(headers)) {
        answer.header("connection", "close");
        answer.raw.once("finish", () => socket.destroySoon());
      }
      void answer.code(statusCode).send(genericBody(statusCode));
    },
    clientErrorHandler,
    // Fastify's own 503 while closing has no code; the onRequest hook below
    // sends it with one.
    return503OnClosing: false,
    // Reject instead of silently stripping unknown properties or coercing types.
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
  });

  // The default handler sends err.message in every environment, also for errors
  // whose statusCode is below 500 or not an HTTP error status at all. Every
  // answer carries a code from API_ERROR_CODES (ADR 0014, P-66).
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiError) {
      if (error.statusCode >= 500) {
        request.log.error({ err: error }, "request failed");
      }
      const reason = STATUS_CODES[error.statusCode] ?? "Error";
      if (error.retryAfterSeconds !== undefined) {
        reply.header("retry-after", String(error.retryAfterSeconds));
      }
      return reply.status(error.statusCode).send({
        statusCode: error.statusCode,
        error: reason,
        message: reason,
        code: error.code,
      });
    }
    const received = statusCodeOf(error);
    const statusCode = received >= 400 && received <= 599 ? received : 500;
    if (statusCode >= 500) {
      request.log.error({ err: error }, "request failed");
    }
    const reason = STATUS_CODES[statusCode] ?? "Error";
    const message =
      statusCode < 500 && isFastifyError(error)
        ? error.message.slice(0, MAX_MESSAGE_LENGTH)
        : reason;
    return reply.status(statusCode).send({
      statusCode,
      error: reason,
      message,
      code: genericApiErrorCode(statusCode),
    });
  });

  // The default handler logs and echoes the method and the full URL.
  app.setNotFoundHandler((_request, reply) => reply.code(404).send(NOT_FOUND));

  // While the API closes, a request on a kept-alive connection gets a 503, and
  // the answer to a running request ends its connection. A connection without
  // a running request is ended after the grace period, and every other one
  // before the process is ended by force, because the server waits for each
  // open connection, and the onClose hooks wait for the server.
  const openConnections = trackConnections(app.server);
  // Node.js answers an `Expect` header that it does not know by itself, without
  // a body, and tells nobody, so a handshake right behind it would come while
  // that answer is still on its way. This answer ends the connection.
  app.server.on("checkExpectation", (_request, response: ServerResponse) => {
    const body = JSON.stringify(genericBody(417));
    response
      .writeHead(417, {
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(body),
        connection: "close",
      })
      .end(body);
  });
  const closeTimers: NodeJS.Timeout[] = [];
  app.addHook("preClose", async () => {
    closing = true;
    closeTimers.push(
      setTimeout(() => openConnections.destroyUnused(), graceMs),
      setTimeout(
        () => app.server.closeAllConnections(),
        options.shutdownRequestsMs ?? DEFAULT_SHUTDOWN_REQUESTS_MS,
      ),
    );
  });
  app.addHook("onClose", async () => {
    for (const timer of closeTimers) {
      clearTimeout(timer);
    }
  });
  app.addHook("onSend", async (request, reply) => {
    if (closing || endsWithAnswer(request.headers)) {
      reply.header("connection", "close");
    }
  });
  app.addHook("onRequest", async (_request, reply) => {
    if (closing) {
      return reply
        .code(503)
        .header("connection", "close")
        .send(genericBody(503));
    }
  });

  // Limits are set per route; a limit answers 429 with rate_limited and
  // Retry-After (P-64). The in-memory store fits one API instance.
  await app.register(rateLimit, {
    global: false,
    // An IPv6 client counts by its /64, as the plugin does by default, so one
    // network cannot multiply its limit (#111). A request without an address,
    // such as one whose socket already closed, shares one key instead of
    // failing with a 500.
    keyGenerator: (request) =>
      typeof request.ip === "string"
        ? normalizeIP(request.ip, IPV6_LIMIT_PREFIX)
        : "no-address",
    errorResponseBuilder: () => new ApiError("rate_limited"),
  });

  const connections =
    options.connections ?? new ConnectionRegistry({ log: app.log });

  // Every membership event goes to the workspace's subscribed connections
  // (#110), then to the option.
  const onWorkspaceEvent: WorkspaceEventHandler = (event) => {
    deliverWorkspaceEvent(connections, event, app.log);
    return options.onWorkspaceEvent?.(event);
  };
  // Every join request event goes only to the connections subscribed as the
  // workspace's owner or an admin (#210), then to the option.
  const onApproverEvent: ApproverEventHandler = (event, approvers) => {
    deliverApproverEvent(connections, event, approvers, app.log);
    return options.onApproverEvent?.(event, approvers);
  };
  await app.register(websocket, {
    // The ws default (100 MiB) is far above what one message needs. Larger
    // frames close with 1009.
    options: { maxPayload: MAX_FRAME_BYTES },
    // What a client sent wrong is logged at debug level, with the connection ID.
    errorHandler: socketErrorHandler(connections),
    // Close every client with 1001, wait up to the grace period, then terminate.
    preClose: async () => {
      const server = app.websocketServer;
      for (const client of server.clients) {
        client.close(CloseCode.goingAway, "server_shutdown");
      }
      const allClosed = new Promise<void>((resolve) =>
        server.close(() => resolve()),
      );
      await Promise.race([
        allClosed,
        delay(graceMs, undefined, { ref: false }),
      ]);
      for (const client of server.clients) {
        client.terminate();
      }
    },
  });

  // The plugin upgrades a handshake on every GET route, skipping the Origin
  // check of /ws, and logs the full URL when the route has no WebSocket handler.
  const handshakes = new WeakMap<FastifyRequest["raw"], FastifyReply>();
  app.addHook("onRequest", async (request, reply) => {
    if (request.ws) {
      if (request.routeOptions.url !== GATEWAY_PATH) {
        return reply.code(404).send(NOT_FOUND);
      }
      handshakes.set(request.raw, reply);
    }
  });

  // The WebSocket library checks a handshake itself once every hook let it
  // pass, and would write a text of its own to the socket. Fastify has given
  // the reply out of its hands by then, but still logs the request and ends
  // the connection when the raw answer is sent.
  app.websocketServer.on("wsClientError", (_error, socket, request) => {
    const reply = handshakes.get(request);
    if (reply === undefined) {
      socket.destroy();
      return;
    }
    const version = request.headers["sec-websocket-version"];
    const body = JSON.stringify(genericBody(400));
    reply.raw
      .writeHead(400, {
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(body),
        connection: "close",
        // RFC 6455 (section 4.4) asks for the known versions here.
        ...(version !== undefined && WEBSOCKET_VERSIONS.includes(version)
          ? {}
          : { "sec-websocket-version": WEBSOCKET_VERSIONS.join(", ") }),
      })
      .end(body);
  });

  app.get(
    "/health",
    { schema: { response: { 200: healthResponse } } },
    async () => ({ status: "ok", version: options.version }),
  );

  let database: Database | null = options.database ?? null;
  let erasureNotifications = options.erasureNotifications ?? null;
  if (database === null && config.databaseUrl !== null) {
    erasureNotifications ??= pgNotificationSessions(
      config.databaseUrl.reveal(),
    );
    const connection = createDatabase(config.databaseUrl.reveal(), {
      onPoolError: () => {
        app.log.error("an idle database connection failed");
      },
    });
    database = connection.db;
    app.addHook("onClose", async () => {
      await connection.close();
    });
  }

  const now = options.now ?? Date.now;
  let tokens: AccessTokens | null = null;
  let revocations: RecentRevocations | null = null;

  // Without GitHub sign-in configured, its routes and /ws answer the generic
  // 404; the routes that need the database and /ws also need the database.
  if (config.githubSignIn !== null) {
    const codes = new SignInCodes({
      max: MAX_OPEN_ATTEMPTS,
      lifetimeMs: SIGN_IN_CODE_LIFETIME_MS,
      now,
    });
    await registerGitHubSignIn(app, {
      publicOrigin: config.githubSignIn.publicOrigin,
      github:
        options.github ??
        createGitHubApi({
          clientId: config.githubSignIn.clientId,
          clientSecret: config.githubSignIn.clientSecret,
        }),
      attempts: new SignInAttempts({
        max: MAX_OPEN_ATTEMPTS,
        lifetimeMs: ATTEMPT_LIFETIME_MS,
        now,
      }),
      codes,
      now,
    });
    // Registering the device needs the database too.
    if (database !== null) {
      // Every transaction of the routes and of the device events below runs
      // on this database.
      database = noticingLostCommits(database);
      const reloads = new WorkspaceReloads({
        database,
        connections,
        log: app.log,
      });
      app.decorateRequest("changedWorkspaces", null);
      app.addHook("onError", async (request, _reply, error) => {
        reloads.afterError(error, request.changedWorkspaces ?? []);
      });
      app.addHook("onClose", async () => {
        reloads.close();
      });
      // Account frames go to the account's open connections at once.
      const onAccountFrame: AccountFrameHandler = (userId, frame) => {
        connections.sendToUser(userId, frame);
      };
      tokens = new AccessTokens({
        max: MAX_ACCESS_TOKENS,
        lifetimeMs: ACCESS_TOKEN_LIFETIME_MS,
        now,
      });
      // One check for every authenticated route, so that the account's
      // request limit counts them together.
      const requireAccessToken = createAccessCheck(app, {
        database,
        tokens,
        now,
      });
      revocations = new RecentRevocations({
        max: MAX_RECENT_REVOCATIONS,
        lifetimeMs: RECENT_REVOCATION_LIFETIME_MS,
        now,
      });
      await registerSignIn(app, {
        publicOrigin: config.githubSignIn.publicOrigin,
        database,
        codes,
        revocations,
        tokens,
        connections,
        onWorkspaceEvent,
        now,
      });
      await registerDeviceRoutes(app, {
        publicOrigin: config.githubSignIn.publicOrigin,
        database,
        challenges: new Challenges({
          max: MAX_OPEN_CHALLENGES,
          lifetimeMs: CHALLENGE_LIFETIME_MS,
          now,
        }),
        tokens,
        requireAccessToken,
        connections,
        onWorkspaceEvent,
        now,
      });
      // The calling device's provider connections (#295).
      await registerProviderConnectionRoutes(app, {
        database,
        requireAccessToken,
        now,
        connections,
      });
      // Granting and revoking capabilities, and the calling device's grant
      // records (#75).
      await registerGrantRoutes(app, {
        database,
        requireAccessToken,
        now,
        connections,
      });
      await registerWorkspaceRoutes(app, {
        database,
        requireAccessToken,
        now,
        onWorkspaceEvent,
        onApproverEvent,
        onAccountFrame,
        connections,
      });
      // A connection authenticates with its device key (ADR 0014).
      registerGateway(app, {
        allowedOrigins: config.allowedOrigins,
        publicOrigin: config.githubSignIn.publicOrigin,
        database,
        now,
        connections,
        connectionHeartbeat: options.connectionHeartbeat ?? true,
        onEvent: reloads.afterEvents(
          options.onEvent ??
            dispatchDeviceEvents(
              {
                "chat.message.send": chatSendHandler(app, {
                  database,
                  now,
                  connections,
                  log: app.log,
                }),
                "agent.run.state_changed": runTransitionHandler(app, {
                  database,
                  now,
                  connections,
                  log: app.log,
                }),
              },
              app.log,
            ),
        ),
      });
      // The operator's erasures and disables, checked against the database
      // and replayed to the open connections (#341, #350). The listener
      // starts when the app is ready, so a test that only builds the app
      // opens no session, and stops when it closes, after the notifications
      // that it received.
      if (erasureNotifications !== null) {
        const checked = database;
        const replay = new ErasureReplay({
          connections,
          onWorkspaceEvent,
          onApproverEvent,
          onAccountFrame,
          log: app.log,
          check: (notification) =>
            checkErasureNotification(checked, notification),
        });
        const listener = new ErasureListener({
          sessions: erasureNotifications,
          log: app.log,
          ...(options.erasureListenerBackoff === undefined
            ? {}
            : {
                initialBackoffMs: options.erasureListenerBackoff.initialMs,
                maxBackoffMs: options.erasureListenerBackoff.maxMs,
              }),
          onPayload: (payload) => {
            replay.push(payload);
          },
        });
        app.addHook("onReady", async () => {
          await listener.start();
        });
        app.addHook("onClose", async () => {
          await listener.close();
          await replay.idle();
        });
      }
    }
  }

  // Without the webhook secret or the database, the webhook answers the
  // generic 404 (ADR 0014, "Configuration").
  if (config.githubWebhook !== null && database !== null) {
    const { secret, previousSecret } = config.githubWebhook;
    await registerGitHubWebhook(app, {
      secrets: previousSecret === null ? [secret] : [secret, previousSecret],
      database,
      connections,
      tokens,
      revocations,
      now,
    });
  }

  return app;
}
