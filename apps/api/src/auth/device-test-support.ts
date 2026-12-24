// Test support for device keys: Ed25519 keys and signatures, a fake clock,
// the test database, and an app with GitHub sign-in that signs devices in
// through the browser flow and POST /auth/sign-in, as the desktop does.
import type { Database } from "@mymandev/database";
import {
  createTestDatabase,
  type TestDatabase,
} from "@mymandev/database/testing";
import {
  AccessTokenResponseSchema,
  ChallengeResponseSchema,
  deviceAuthInput,
  type DeviceAuthInput,
  SignInResponseSchema,
} from "@mymandev/protocol";
import type { FastifyInstance } from "fastify";
import assert from "node:assert/strict";
import {
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  sign,
} from "node:crypto";
import { after, before, type TestContext } from "node:test";
import { buildApp, type BuildAppOptions } from "../app.ts";
import { loadConfig } from "../config.ts";
import { Secret } from "../secret.ts";
import { createGitHubApi } from "./github-api.ts";
import {
  callback,
  confirm,
  fakeGitHub,
  listenerForm,
  REDIRECT_URI,
  startAttempt,
} from "./github-test-support.ts";

/** The API's public origin in tests: GitHub's callback origin and the audience of signatures. */
export const ORIGIN = "https://api.example";
export const CLIENT_ID = "Iv23liExampleClient1";
export const CLIENT_SECRET = "0123456789abcdef0123456789abcdef01234567";

/**
 * Creates one test database for the test file in `before` and closes it in
 * `after`; call it once at the top of the file. The returned function gives
 * the database inside a test.
 */
export function useTestDatabase(): () => Database {
  let testDatabase: TestDatabase | undefined;
  before(async () => {
    testDatabase = await createTestDatabase();
  });
  after(async () => {
    await testDatabase?.close();
  });
  return () => {
    assert.ok(testDatabase, "the test database is created in before()");
    return testDatabase.db;
  };
}

type AnyFunction = (...args: unknown[]) => unknown;

/**
 * The base name of the source file that called the function whose stack
 * this is: the first frame outside this file and outside the wrapper that
 * notices lost commits, or `unknown`.
 */
function callerFile(stack: string | undefined): string {
  for (const line of (stack ?? "").split("\n").slice(1)) {
    const file = /([^\\/\s(]+\.ts):\d+:\d+\)?$/.exec(line.trim())?.[1];
    if (
      file !== undefined &&
      file !== "device-test-support.ts" &&
      file !== "lost-commit.ts"
    ) {
      return file;
    }
  }
  return "unknown";
}

/**
 * `target` behind a proxy whose next transaction, after `failNextCommit`,
 * rolls back after its callback succeeded, as a commit that fails does: the
 * change and every read in it ran, and nothing committed. `failedCommits`
 * names, for each transaction that it failed, the source file that started
 * it, so that a test can check that the route's own transaction rolled back
 * and not another one that ran first, such as one of a middleware.
 */
export function failingCommits(target: Database) {
  let failNext = false;
  const failed: string[] = [];
  const proxy = new Proxy(target, {
    get(object, property) {
      const value: unknown = Reflect.get(object, property, object);
      if (typeof value !== "function") {
        return value;
      }
      const method = value as AnyFunction;
      if (property !== "transaction") {
        return method.bind(object);
      }
      return (run: (tx: unknown) => Promise<unknown>, ...rest: unknown[]) => {
        const startedIn = callerFile(new Error().stack);
        return method.call(
          object,
          async (tx: unknown) => {
            const result = await run(tx);
            if (failNext) {
              failNext = false;
              failed.push(startedIn);
              // The answer of a server that refused the COMMIT.
              throw Object.assign(new Error("the commit failed"), {
                code: "40001",
              });
            }
            return result;
          },
          ...rest,
        );
      };
    },
  });
  return {
    database: proxy,
    failNextCommit: () => {
      failNext = true;
    },
    /** The files that started the failed transactions, the oldest first. */
    failedCommits: (): readonly string[] => [...failed],
  };
}

export type FakeClock = Readonly<{
  /** The current time, in milliseconds since the epoch. */
  now: () => number;
  /** Moves the clock forward. */
  advance: (ms: number) => void;
}>;

/** A clock that moves only when the test moves it; it starts at the real time. */
export function fakeClock(start: number = Date.now()): FakeClock {
  let current = start;
  return {
    now: () => current,
    advance: (ms) => {
      current += ms;
    },
  };
}

export type Key = Readonly<{ privateKey: KeyObject; publicKey: string }>;

/** A new Ed25519 key pair, with the public key as 64 hexadecimal characters. */
export function newKey(): Key {
  const { privateKey } = generateKeyPairSync("ed25519");
  const publicKey = createPublicKey(privateKey)
    .export({ type: "spki", format: "der" })
    .subarray(12)
    .toString("hex");
  return { privateKey, publicKey };
}

/** Signs the input the way the desktop does, as base64url. */
export function signInput(key: Key, input: DeviceAuthInput): string {
  return sign(
    null,
    Buffer.from(deviceAuthInput(input), "utf8"),
    key.privateKey,
  ).toString("base64url");
}

export type DeviceAppOptions = Readonly<{
  database: Database;
  /** GitHub's numeric ID of the account that every sign-in of this app gets. */
  githubId: number;
  /** Receives the JSON log lines; without it, logging is off. */
  logLines?: string[];
  /** More environment variables for the configuration. */
  env?: Readonly<Record<string, string>>;
}> &
  Partial<
    Omit<
      BuildAppOptions,
      "config" | "version" | "logger" | "github" | "database"
    >
  >;

/**
 * Builds an app with GitHub sign-in against a fake GitHub and the test
 * database. The test closes it when it ends.
 */
export async function deviceApp(
  t: TestContext,
  options: DeviceAppOptions,
): Promise<FastifyInstance> {
  const { database, githubId, logLines, env, ...rest } = options;
  const github = fakeGitHub({
    user: {
      id: githubId,
      login: `user-${githubId}`,
      name: null,
      created_at: "2015-06-01T10:00:00Z",
    },
  });
  const app = await buildApp({
    shutdownGraceMs: 50,
    // A test client reads no heartbeat unless the test turns them on (#316).
    connectionHeartbeat: false,
    ...rest,
    config: loadConfig({
      NODE_ENV: "test",
      API_PUBLIC_ORIGIN: ORIGIN,
      API_GITHUB_CLIENT_ID: CLIENT_ID,
      API_GITHUB_CLIENT_SECRET: CLIENT_SECRET,
      ...env,
    }),
    version: "1.2.3",
    logger:
      logLines === undefined
        ? false
        : { stream: { write: (line: string) => logLines.push(line) } },
    github: createGitHubApi({
      clientId: CLIENT_ID,
      clientSecret: new Secret(CLIENT_SECRET),
      fetch: github.fetch,
    }),
    database,
  });
  t.after(() => app.close());
  return app;
}

/** A sign-in code and its verifier from the browser flow. */
export async function signInCode(app: FastifyInstance) {
  const attempt = await startAttempt(app);
  await callback(app, attempt, {
    code: "github-code",
    state: attempt.apiState,
  });
  const code =
    listenerForm((await confirm(app, attempt, "continue")).body)?.fields.code ??
    "";
  return { code, codeVerifier: attempt.codeVerifier };
}

/**
 * Posts a new device's sign-in with a code from the browser flow and returns
 * the answer; with `previousDeviceId`, the new device replaces that one.
 */
export function postNewDevice(
  app: FastifyInstance,
  grant: Readonly<{ code: string; codeVerifier: string }>,
  key: Key = newKey(),
  previousDeviceId?: string,
) {
  const { code, codeVerifier } = grant;
  return app.inject({
    method: "POST",
    url: "/auth/sign-in",
    payload: {
      code,
      codeVerifier,
      redirectUri: REDIRECT_URI,
      device: {
        kind: "new",
        publicKey: key.publicKey,
        keyAlgorithm: "ed25519",
        label: "Laptop",
        platform: "macos",
        newKeySignature: signInput(key, {
          purpose: "sign-in",
          audience: ORIGIN,
          signInCode: code,
          deviceId: null,
          newPublicKey: key.publicKey,
        }),
        ...(previousDeviceId === undefined ? {} : { previousDeviceId }),
      },
    },
  });
}

/**
 * Signs in a new device through the browser flow and POST /auth/sign-in;
 * with `previousDeviceId`, the new device replaces that one.
 */
export async function signInDevice(
  app: FastifyInstance,
  key: Key = newKey(),
  previousDeviceId?: string,
) {
  const response = await postNewDevice(
    app,
    await signInCode(app),
    key,
    previousDeviceId,
  );
  assert.equal(response.statusCode, 200, response.body);
  const answer = SignInResponseSchema.parse(response.json());
  return { userId: answer.userId, deviceId: answer.deviceId, key };
}

export type SignedInDevice = Awaited<ReturnType<typeof signInDevice>>;

/** Signs an existing device in again with a new key, as the desktop does to replace its key. */
export async function signInAgain(
  app: FastifyInstance,
  device: SignedInDevice,
  next: Key = newKey(),
): Promise<SignedInDevice> {
  const { code, codeVerifier } = await signInCode(app);
  const input = {
    purpose: "sign-in",
    audience: ORIGIN,
    signInCode: code,
    deviceId: device.deviceId,
    newPublicKey: next.publicKey,
  } as const;
  const response = await app.inject({
    method: "POST",
    url: "/auth/sign-in",
    payload: {
      code,
      codeVerifier,
      redirectUri: REDIRECT_URI,
      device: {
        kind: "existing",
        deviceId: device.deviceId,
        publicKey: next.publicKey,
        keyAlgorithm: "ed25519",
        currentKeySignature: signInput(device.key, input),
        newKeySignature: signInput(next, input),
      },
    },
  });
  assert.equal(response.statusCode, 200, response.body);
  return { ...device, key: next };
}

/** Mints an access token for a signed-in device with a challenge, as the desktop does. */
export async function accessToken(
  app: FastifyInstance,
  device: Readonly<{ deviceId: string; key: Key }>,
): Promise<string> {
  const { challengeId, nonce } = ChallengeResponseSchema.parse(
    (await app.inject({ method: "POST", url: "/auth/challenge" })).json(),
  );
  const response = await app.inject({
    method: "POST",
    url: "/auth/access-token",
    payload: {
      deviceId: device.deviceId,
      challengeId,
      signature: signInput(device.key, {
        purpose: "http",
        audience: ORIGIN,
        nonce,
        deviceId: device.deviceId,
        challengeId,
      }),
    },
  });
  assert.equal(response.statusCode, 200, response.body);
  return AccessTokenResponseSchema.parse(response.json()).accessToken;
}
