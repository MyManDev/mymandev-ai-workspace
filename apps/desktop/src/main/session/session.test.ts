import { createPublicKey, randomBytes, verify } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  API_ERROR_STATUS,
  type ApiErrorCode,
  AUTH_ROUTES,
  type AuthChallengeFrame,
  AuthResponseFrameSchema,
  type ConnectionId,
  DEVICE_PLATFORMS,
  deviceAuthInput,
  type DeviceAuthInput,
  type DeviceId,
  DeviceListItemSchema,
  DeviceListResponseSchema,
  LIMITS,
  MAX_ANSWER_LIST_ITEMS,
  MEMBERSHIP_ROUTES,
  newUuidV7,
  PROTOCOL_VERSION,
  type SignInRequest,
  SignInRequestSchema,
  type UserId,
} from "@mymandev/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as z from "zod";
import { type AccountService, createAccountService } from "../account.ts";
import { BACKOFF_MAX_MS, backoffDelayMs } from "../connection/client.ts";
import {
  type KeyFileHandle,
  type KeyFileSystem,
  nodeKeyFileSystem,
  writeFileAtomic,
} from "../device-key/atomic-file.ts";
import {
  createDeviceKeyStore,
  CURRENT_KEY_FILE,
  type DeviceKeyStore,
  PREVIOUS_KEY_FILE,
  type SystemKeyProtection,
} from "../device-key/store.ts";
import {
  createDeviceRecordStore,
  DEVICE_RECORD_FILE,
  type DeviceRecord,
  type DeviceRecordRead,
  type DeviceRecordStore,
} from "../device-record.ts";
import { deletingProviderKeys } from "../provider-keys/device-removal.ts";
import {
  createProviderKeyStore,
  PROVIDER_KEY_FOLDER,
} from "../provider-keys/store.ts";
import type { ScheduleTimer } from "../runtime.ts";
import {
  createSignInFlow,
  SIGN_IN_FAILURE_REASONS,
  type SignInOutcome,
  type SignInStart,
  UNCERTAIN_REFUSAL_CODES,
} from "../sign-in/flow.ts";
import { createRegistrationMarkerStore } from "../sign-in/registration-marker.ts";
import { API_REQUEST_TIMEOUT_MS, MAX_API_ANSWER_BYTES } from "./api-call.ts";
import {
  ACCESS_TOKEN_LIFETIME_MS,
  ACCESS_TOKEN_RENEW_MARGIN_MS,
  createDeviceSession,
  DEVICE_LIST_MAX_ANSWER_BYTES,
  KEYS_REFUSED_MAX_AGE_MS,
  LOST_KEY_WAIT_MS,
  RECORD_RETRY_BASE_MS,
  RECORD_RETRY_MAX_MS,
  REPLACEMENT_GRACE_MS,
  REPLACEMENT_ASK_INTERVAL_MS,
  type DeviceSession,
  type DeviceSessionDependencies,
  type DeviceSessionState,
  type SessionKeyStore,
} from "./session.ts";
import {
  createSessionNotesStore,
  SESSION_NOTES_FILE,
  type SessionNotesRead,
  type SessionNotesStore,
} from "./session-notes.ts";
import {
  createSignOutMarkerStore,
  SIGN_OUT_MARKER_FILE,
  type SignOutMarkerStore,
} from "./sign-out-marker.ts";

const API_ORIGIN = "https://api.mymandev.example";
const DEVICE_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3" as DeviceId;
const USER_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a4" as UserId;
const OTHER_DEVICE_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192b7" as DeviceId;
const OTHER_USER_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192b8" as UserId;
const SIGN_IN_CODE = "mmdc_ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8";
const AUTH_FAILED = Object.freeze({
  ok: false,
  reason: "refused",
  code: "auth_failed",
});
/** A public key that no store holds, so the fake API refuses every signature. */
const FOREIGN_PUBLIC_KEY = "a".repeat(64);
const SPKI_ED25519_PREFIX = "302a300506032b6570032100";

const DEVICE_ITEM = Object.freeze({
  id: DEVICE_ID,
  label: "Mac",
  platform: "macos",
  createdAt: "2026-10-01T10:00:00.000Z",
  lastSeenAt: null,
  lastSignInAt: "2026-11-01T10:00:00.000Z",
  signInExpiresAt: "2026-12-01T10:00:00.000Z",
  revokedAt: null,
  current: true,
});

/** The key folder of the test. */
let folder: string;
/** The file system of every store in the test: in memory, unless a test runs on the disk. */
let fileSystem: KeyFileSystem;
/** The in-memory file system of the test. */
let memory: MemoryFileSystem;
/** The wall clock of every session in a test, also across a restart. */
const wall = { now: 0 };
/** The monotonic clock of every session in a test. */
const mono = { now: 0 };

/** The key folder in memory; nothing is written to the disk there. */
const MEMORY_FOLDER = path.resolve(path.sep, "mymandev-memory", "MyManDev");

/** Time passes: both clocks move on. */
function advance(ms: number): void {
  wall.now += ms;
  mono.now += ms;
}

beforeEach(() => {
  wall.now = Date.parse("2026-11-02T10:00:00.000Z");
  mono.now = 1_000;
  memory = memoryFileSystem();
  fileSystem = memory;
  folder = MEMORY_FOLDER;
});

/** Every plain text that the fake encrypted: the private keys as PKCS#8 in base64. */
const encryptedPlainTexts: string[] = [];

/** A fake `safeStorage` with the asynchronous API; enough for the store on Windows. */
const fakeSafeStorage: SystemKeyProtection = Object.freeze({
  isAsyncEncryptionAvailable: () => Promise.resolve(true),
  getSelectedStorageBackend: () => "unknown",
  encryptStringAsync: (plainText: string) => {
    encryptedPlainTexts.push(plainText);
    return Promise.resolve(Buffer.from(`fake:${plainText}`, "utf8"));
  },
  decryptStringAsync: (encrypted: Buffer) =>
    Promise.resolve({
      shouldReEncrypt: false,
      result: encrypted.toString("utf8").slice("fake:".length),
    }),
});

/** An error as `node:fs/promises` gives it: an `Error` with a code. */
function fileError(
  code: string,
  syscall: string,
  file: string,
): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(
    `${code}: ${syscall} '${file}'`,
  );
  error.code = code;
  error.syscall = syscall;
  error.path = file;
  return error;
}

/**
 * The value of `work`, or its error as a rejection, on a later turn of the
 * event loop, as a call of `node:fs/promises` settles. A write that the
 * session does not await therefore lands after the code that follows it.
 */
function settled<T>(work: () => T): Promise<T> {
  return new Promise((resolve, reject) => {
    setImmediate(() => {
      try {
        resolve(work());
      } catch (error) {
        reject(error);
      }
    });
  });
}

interface MemoryFileSystem extends KeyFileSystem {
  /** Deletes a folder and everything in it, as `rm` with `recursive` does. */
  removeFolder(folder: string): void;
}

/**
 * A file system in memory with the calls of `KeyFileSystem` and the errors
 * of `node:fs/promises` that the stores handle: ENOENT for a missing file or
 * folder, EEXIST for an exclusive create of a name that exists, EISDIR for a
 * folder where a file belongs (`unlink` of a folder gives EISDIR on Linux
 * only, EPERM elsewhere), ENOTDIR from `mkdir` under a file, and ENOTDIR from
 * `readdir` of a file. Other calls under a file give ENOENT, as on Windows;
 * POSIX gives ENOTDIR there, and no test relies on either. A file is
 * still created under its temporary name, written, closed, and renamed over
 * the target, and a restart reads what the session wrote. A flush does
 * nothing. No call waits for a disk, so the time of a test here does not
 * grow with the load on the machine's disk. "the in-memory file system"
 * below runs the same calls on both and expects the same results.
 */
function memoryFileSystem(): MemoryFileSystem {
  const files = new Map<string, Uint8Array>();
  const folders = new Set<string>();
  const isFolder = (name: string): boolean =>
    path.dirname(name) === name || folders.has(name);

  function handle(
    name: string,
    writable: boolean,
    file: string,
  ): KeyFileHandle {
    let open = true;
    const check = (syscall: string): void => {
      if (!open || (syscall === "write" && !writable)) {
        throw fileError("EBADF", syscall, file);
      }
    };
    return {
      writeFile: (data: Uint8Array) =>
        settled(() => {
          check("write");
          files.set(name, Uint8Array.from(data));
        }),
      sync: () => settled(() => check("fsync")),
      close: () =>
        settled(() => {
          open = false;
        }),
    };
  }

  return {
    mkdir: (folder: string) =>
      settled(() => {
        const name = path.resolve(folder);
        if (files.has(name)) {
          throw fileError("EEXIST", "mkdir", folder);
        }
        const missing: string[] = [];
        for (let at = name; !isFolder(at); at = path.dirname(at)) {
          if (files.has(at)) {
            throw fileError("ENOTDIR", "mkdir", folder);
          }
          missing.push(at);
        }
        for (const at of missing) {
          folders.add(at);
        }
        return missing.at(-1);
      }),
    open: (file: string, flags: string) =>
      settled(() => {
        const name = path.resolve(file);
        if (flags === "wx") {
          if (files.has(name) || isFolder(name)) {
            throw fileError("EEXIST", "open", file);
          }
          if (!isFolder(path.dirname(name))) {
            throw fileError("ENOENT", "open", file);
          }
          files.set(name, new Uint8Array());
          return handle(name, true, file);
        }
        if (flags === "r" || flags === "r+") {
          if (flags === "r+" && isFolder(name)) {
            throw fileError("EISDIR", "open", file);
          }
          if (!files.has(name) && !isFolder(name)) {
            throw fileError("ENOENT", "open", file);
          }
          return handle(name, flags === "r+", file);
        }
        throw new Error(`The memory file system has no flags "${flags}".`);
      }),
    readFile: (file: string) =>
      settled(() => {
        const name = path.resolve(file);
        const data = files.get(name);
        if (data === undefined) {
          throw fileError(isFolder(name) ? "EISDIR" : "ENOENT", "open", file);
        }
        return Buffer.from(data);
      }),
    readdir: (folder: string) =>
      settled(() => {
        const name = path.resolve(folder);
        if (!isFolder(name)) {
          throw fileError(
            files.has(name) ? "ENOTDIR" : "ENOENT",
            "scandir",
            folder,
          );
        }
        return [...files.keys(), ...folders]
          .filter((entry) => entry !== name && path.dirname(entry) === name)
          .map((entry) => path.basename(entry))
          .sort();
      }),
    rename: (from: string, to: string) =>
      settled(() => {
        const source = path.resolve(from);
        const target = path.resolve(to);
        const data = files.get(source);
        if (data === undefined) {
          if (isFolder(source)) {
            throw new Error("The memory file system renames files only.");
          }
          throw fileError("ENOENT", "rename", from);
        }
        if (isFolder(target)) {
          throw fileError("EISDIR", "rename", from);
        }
        if (!isFolder(path.dirname(target))) {
          throw fileError("ENOENT", "rename", from);
        }
        files.delete(source);
        files.set(target, data);
      }),
    unlink: (file: string) =>
      settled(() => {
        const name = path.resolve(file);
        if (isFolder(name)) {
          throw fileError("EISDIR", "unlink", file);
        }
        if (!files.delete(name)) {
          throw fileError("ENOENT", "unlink", file);
        }
      }),
    removeFolder: (folder: string) => {
      const name = path.resolve(folder);
      const inside = (entry: string): boolean =>
        entry === name || entry.startsWith(`${name}${path.sep}`);
      for (const entry of [...files.keys()].filter(inside)) {
        files.delete(entry);
      }
      for (const entry of [...folders].filter(inside)) {
        folders.delete(entry);
      }
    },
  };
}

/**
 * The real file system without the flush to the disk, for the tests that
 * run on the disk (`onRealFileSystem`). Every file is still written to a
 * temporary file, renamed, and read back from the folder. Only the wait for
 * the disk is left out: it guards against a power loss, which no test here
 * can see, and `atomic-file.test.ts` and `store.test.ts` test it. On a busy
 * disk one flush can wait for a long time.
 */
const unflushedFileSystem: KeyFileSystem = Object.freeze({
  ...nodeKeyFileSystem,
  open: async (file: string, flags: string, mode?: number) => {
    const handle = await nodeKeyFileSystem.open(file, flags, mode);
    return {
      writeFile: (data: Uint8Array) => handle.writeFile(data),
      sync: () => Promise.resolve(),
      close: () => handle.close(),
    };
  },
});

/**
 * The time limit of a test on the real file system. On a busy machine a
 * single file operation can take seconds, where nothing is wrong, and such a
 * test then passes Vitest's default of five seconds. This limit is generous
 * enough that only a test that hangs reaches it.
 */
const REAL_FILE_SYSTEM_TEST = Object.freeze({ timeout: 30_000 });

/**
 * Runs the tests of the calling `describe` on the real file system, in a new
 * temporary folder, so that the session's files also go through the disk
 * here: written, renamed, and read back after a restart.
 */
function onRealFileSystem(): void {
  let root = "";
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "mymandev-device-session-"));
    folder = path.join(root, "MyManDev");
    fileSystem = unflushedFileSystem;
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });
}

/** The text of a file in the key folder; rejects when it is missing. */
async function readText(name: string): Promise<string> {
  const bytes = await fileSystem.readFile(path.join(folder, name));
  return Buffer.from(bytes).toString("utf8");
}

/** Writes a file in the key folder, as a damaged or an older file. */
async function writeText(name: string, text: string): Promise<void> {
  await writeFileAtomic(
    fileSystem,
    path.join(folder, name),
    Buffer.from(text, "utf8"),
    "win32",
  );
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function errorAnswer(code: ApiErrorCode): Response {
  const statusCode = API_ERROR_STATUS[code];
  return json(statusCode, {
    statusCode,
    error: "Error",
    message: "Refused",
    code,
  });
}

function noContent(): Response {
  return new Response(null, { status: 204 });
}

function publicKeyObject(publicKey: string) {
  return createPublicKey({
    key: Buffer.from(`${SPKI_ED25519_PREFIX}${publicKey}`, "hex"),
    format: "der",
    type: "spki",
  });
}

function verifies(
  publicKey: string,
  input: DeviceAuthInput,
  signature: string,
): boolean {
  try {
    return verify(
      null,
      Buffer.from(deviceAuthInput(input), "utf8"),
      publicKeyObject(publicKey),
      Buffer.from(signature, "base64url"),
    );
  } catch {
    return false;
  }
}

interface ApiRequest {
  readonly method: string;
  readonly path: string;
  /** The query with its `?`, or "" without one. */
  readonly search: string;
  readonly authorization: string | null;
  readonly body: Record<string, string> | undefined;
  readonly init: RequestInit;
}

/**
 * A fake API with the rules of `apps/api/src/auth/device-routes.ts`: a
 * single-use challenge, the signature checked first and the device state
 * second, and every other route behind a token that a sign-out or a
 * revocation ends.
 */
interface FakeApi {
  /** The key that the API holds for `DEVICE_ID`. */
  publicKey: string | null;
  deviceState: "ok" | "revoked" | "disabled" | "sign_in_required";
  signedOut: boolean;
  revokedReason: string | null;
  readonly tokens: Set<string>;
  readonly issued: string[];
  readonly signatures: string[];
  readonly nonces: Map<string, string>;
  /** Every challenge that the API issued, by challenge ID. */
  readonly challengeLog: Map<string, string>;
  readonly requests: ApiRequest[];
  /** Called after every request arrived. */
  readonly arrivals: Set<() => void>;
  /** Answers in place of the API when it returns a response; may throw or hang. */
  intercept: ((request: ApiRequest) => Promise<Response> | undefined) | null;
}

function fakeApi(): FakeApi {
  return {
    publicKey: null,
    deviceState: "ok",
    signedOut: false,
    revokedReason: null,
    tokens: new Set(),
    issued: [],
    signatures: [],
    nonces: new Map(),
    challengeLog: new Map(),
    requests: [],
    arrivals: new Set(),
    intercept: null,
  };
}

function answerApi(api: FakeApi, request: ApiRequest): Response {
  const { method, path: route, body } = request;
  if (method === "POST" && route === "/auth/challenge") {
    const challengeId = newUuidV7();
    const nonce = randomBytes(32).toString("base64url");
    api.nonces.set(challengeId, nonce);
    api.challengeLog.set(challengeId, nonce);
    return json(200, { challengeId, nonce });
  }
  if (method === "POST" && route === "/auth/access-token") {
    const challengeId = body?.challengeId ?? "";
    const nonce = api.nonces.get(challengeId);
    api.nonces.delete(challengeId);
    if (
      nonce === undefined ||
      body?.deviceId !== DEVICE_ID ||
      api.publicKey === null ||
      !verifies(
        api.publicKey,
        {
          purpose: "http",
          audience: API_ORIGIN,
          nonce,
          deviceId: DEVICE_ID,
          challengeId,
        },
        body.signature ?? "",
      )
    ) {
      return errorAnswer("auth_failed");
    }
    switch (api.deviceState) {
      case "revoked":
        return errorAnswer("device_revoked");
      case "disabled":
        return errorAnswer("auth_failed");
      case "sign_in_required":
        return errorAnswer("sign_in_required");
      case "ok":
        break;
    }
    if (api.signedOut) {
      return errorAnswer("sign_in_required");
    }
    const accessToken = `mmda_${randomBytes(32).toString("base64url")}`;
    api.tokens.add(accessToken);
    api.issued.push(accessToken);
    return json(200, {
      accessToken,
      expiresAt: new Date(Date.now() + ACCESS_TOKEN_LIFETIME_MS).toISOString(),
    });
  }
  const token = request.authorization?.replace(/^Bearer /u, "") ?? "";
  if (!api.tokens.has(token) || api.deviceState !== "ok" || api.signedOut) {
    return errorAnswer("unauthorized");
  }
  if (method === "POST" && route === "/auth/sign-out") {
    api.signedOut = true;
    api.tokens.clear();
    return noContent();
  }
  if (method === "GET" && route === "/devices") {
    return json(200, { devices: [DEVICE_ITEM], registrationLockedUntil: null });
  }
  if (method === "POST" && route === `/devices/${DEVICE_ID}/revoke`) {
    api.deviceState = "revoked";
    api.revokedReason = body?.reason ?? null;
    api.tokens.clear();
    return noContent();
  }
  return errorAnswer("not_found");
}

function apiFetch(api: FakeApi): DeviceSessionDependencies["fetch"] {
  return async (url, init) => {
    const parsed = new URL(url);
    expect(parsed.origin).toBe(API_ORIGIN);
    const headers = new Headers(init.headers);
    const request: ApiRequest = {
      method: init.method ?? "GET",
      path: parsed.pathname,
      search: parsed.search,
      authorization: headers.get("authorization"),
      body:
        init.body === undefined
          ? undefined
          : (JSON.parse(String(init.body)) as Record<string, string>),
      init,
    };
    api.requests.push(request);
    if (request.body?.signature !== undefined) {
      api.signatures.push(request.body.signature);
    }
    for (const arrived of [...api.arrivals]) {
      arrived();
    }
    const intercepted = api.intercept?.(request);
    if (intercepted !== undefined) {
      return intercepted;
    }
    return answerApi(api, request);
  };
}

interface Harness {
  readonly api: FakeApi;
  readonly keyStore: DeviceKeyStore;
  /** The record store without the log, for setting up and reading. */
  readonly records: DeviceRecordStore;
  readonly markers: SignOutMarkerStore;
  readonly notes: SessionNotesStore;
  readonly session: DeviceSession;
  readonly errors: string[];
  readonly timers: { delayMs: number; callback: () => void }[];
  readonly clock: { now: number };
  readonly states: DeviceSessionState[];
  /** The order of state changes, key store changes, and record changes. */
  readonly calls: string[];
  failRecordWrites: boolean;
  /** Reads the record for the session; a test may let it reject. */
  readRecord: () => Promise<DeviceRecordRead>;
  /** Reads the notes for the session; a test may let it reject. */
  readNotes: () => Promise<SessionNotesRead>;
  failNotesWrites: boolean;
  /** A test may let the writes of the notes wait for it. */
  notesWriteHeld: Promise<void> | null;
}

function harness(
  api: FakeApi = fakeApi(),
  overrides: Partial<DeviceSessionDependencies> = {},
  /** Wraps the key store that the session gets, as account-system.ts does. */
  wrapKeyStore: (store: SessionKeyStore) => SessionKeyStore = (store) => store,
): Harness {
  const keyStore = createDeviceKeyStore({
    folder,
    platform: "win32",
    systemProtection: fakeSafeStorage,
    fileSystem,
  });
  const records = createDeviceRecordStore({
    folder,
    platform: "win32",
    fileSystem,
  });
  const markers = createSignOutMarkerStore({
    folder,
    platform: "win32",
    fileSystem,
  });
  const notes = createSessionNotesStore({
    folder,
    platform: "win32",
    fileSystem,
  });
  const timers: Harness["timers"] = [];
  const scheduleTimer: ScheduleTimer = (callback, delayMs) => {
    const timer = { delayMs, callback };
    timers.push(timer);
    return () => {
      const index = timers.indexOf(timer);
      if (index >= 0) {
        timers.splice(index, 1);
      }
    };
  };
  const calls: string[] = [];
  const h = {
    api,
    keyStore,
    records,
    markers,
    notes,
    errors: [] as string[],
    timers,
    clock: mono,
    states: [] as DeviceSessionState[],
    calls,
    failRecordWrites: false,
    readRecord: () => records.read(),
    readNotes: () => notes.read(),
    failNotesWrites: false,
    notesWriteHeld: null,
    session: undefined as unknown as DeviceSession,
  };
  const loggedKeyStore: SessionKeyStore = {
    hasKey: () => keyStore.hasKey(),
    keys: () => keyStore.keys(),
    confirmReplacement: async () => {
      calls.push("key.confirm");
      await keyStore.confirmReplacement();
    },
    abandonReplacement: async () => {
      calls.push("key.abandon");
      await keyStore.abandonReplacement();
    },
    delete: async () => {
      calls.push("key.delete");
      await keyStore.delete();
    },
  };
  const loggedRecords: DeviceRecordStore = {
    read: () => h.readRecord(),
    write: async (record) => {
      calls.push("record.write");
      if (h.failRecordWrites) {
        throw new Error("disk full");
      }
      await records.write(record);
    },
    delete: async () => {
      calls.push("record.delete");
      await records.delete();
    },
  };
  const session = createDeviceSession({
    apiOrigin: { ok: true, origin: API_ORIGIN },
    keyStore: wrapKeyStore(loggedKeyStore),
    deviceRecords: loggedRecords,
    signOutMarkers: markers,
    sessionNotes: {
      read: () => h.readNotes(),
      write: async (next) => {
        if (h.notesWriteHeld !== null) {
          await h.notesWriteHeld;
        }
        if (h.failNotesWrites) {
          throw fileError("EBUSY", "unlink", SESSION_NOTES_FILE);
        }
        await notes.write(next);
      },
    },
    fetch: apiFetch(api),
    scheduleTimer,
    now: () => h.clock.now,
    wallClock: () => wall.now,
    onError: (message) => h.errors.push(message),
    ...overrides,
  });
  session.onChange((state) => {
    h.states.push(state);
    calls.push(`state:${state.kind}`);
  });
  h.session = session;
  return h;
}

function deviceRecord(publicKey: string): DeviceRecord {
  return {
    deviceId: DEVICE_ID,
    userId: USER_ID,
    login: "octocat",
    displayName: "The Octocat",
    signInExpiresAt: "2026-12-01T10:00:00.000Z",
    publicKey,
  };
}

/** A signed-in device: a key, a record that names it, and the API that holds it. */
async function existingDevice(h: Harness): Promise<string> {
  const key = await h.keyStore.create({ kind: "system" });
  await h.records.write(deviceRecord(key.publicKey));
  h.api.publicKey = key.publicKey;
  await h.session.refresh();
  h.calls.length = 0;
  return key.publicKey;
}

/**
 * A sign-in that replaced the key and got no clear answer: the new key is
 * current, the previous key is kept, and the record names the previous key.
 * The test sets which key the API holds.
 */
async function pendingReplacement(
  h: Harness,
  options: { readonly inGrace?: boolean } = {},
): Promise<{ previous: string; current: string }> {
  const previous = await existingDevice(h);
  const keys = await h.keyStore.replace();
  await h.session.refresh();
  if (options.inGrace !== true) {
    // The sign-in that replaced the key ended long ago.
    advance(REPLACEMENT_GRACE_MS);
  }
  h.calls.length = 0;
  return { previous, current: keys.current.publicKey };
}

/** A new session on the same folder, as after a restart: a new store loads the keys. */
async function restart(h: Harness): Promise<Harness> {
  const next = harness(h.api);
  await next.keyStore.load();
  await next.session.refresh();
  next.calls.length = 0;
  return next;
}

function count(h: Harness, method: string, route: string): number {
  return h.api.requests.filter(
    (request) => request.method === method && request.path === route,
  ).length;
}

function mints(h: Harness): number {
  return count(h, "POST", "/auth/access-token");
}

/** The session notes file as JSON, or null when there is none. */
async function notesFile(): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await readText(SESSION_NOTES_FILE)) as Record<
      string,
      unknown
    >;
  } catch {
    return null;
  }
}

async function recordKey(h: Harness): Promise<string | null> {
  const read = await h.records.read();
  return read.kind === "record" ? read.record.publicKey : null;
}

async function keyFiles(): Promise<string[]> {
  const names: string[] = [];
  for (const name of [
    CURRENT_KEY_FILE,
    PREVIOUS_KEY_FILE,
    DEVICE_RECORD_FILE,
  ]) {
    try {
      await fileSystem.readFile(path.join(folder, name));
      names.push(name);
    } catch {
      // missing
    }
  }
  return names;
}

/** The keys that the store holds now, as public keys. */
function heldKeys(
  h: Harness,
): { current: string; previous: string | null } | null {
  const keys = h.keyStore.keys();
  return keys === null
    ? null
    : {
        current: keys.current.publicKey,
        previous: keys.previous?.publicKey ?? null,
      };
}

/** The public key, of `candidates`, that signed the access token request. */
function signerOf(
  api: FakeApi,
  request: ApiRequest | undefined,
  candidates: readonly string[],
): string | undefined {
  const challengeId = request?.body?.challengeId ?? "";
  const nonce = api.challengeLog.get(challengeId) ?? "";
  return candidates.find((publicKey) =>
    verifies(
      publicKey,
      {
        purpose: "http",
        audience: API_ORIGIN,
        nonce,
        deviceId: DEVICE_ID,
        challengeId,
      },
      request?.body?.signature ?? "",
    ),
  );
}

function tokenRequests(api: FakeApi): ApiRequest[] {
  return api.requests.filter((r) => r.path === "/auth/access-token");
}

/**
 * Resolves once the fake API has received `number` requests with this
 * method and path. It waits on the arrival of each request, bounded by real
 * time, so a slow runner only makes it wait longer.
 */
function waitForRequest(
  h: Harness,
  method: string,
  route: string,
  number = 1,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const check = (): void => {
      if (count(h, method, route) >= number) {
        stop();
        resolve();
      }
    };
    const timer = setTimeout(() => {
      stop();
      reject(new Error(`No ${method} ${route}`));
    }, 10_000);
    const stop = (): void => {
      clearTimeout(timer);
      h.api.arrivals.delete(check);
    };
    h.api.arrivals.add(check);
    check();
  });
}

/**
 * Holds the requests to `route`, from the `first`-th one of all on, until
 * the returned function lets the API answer them. Later ones get through.
 */
function holdRequests(h: Harness, route: string, first = 1): () => void {
  let answer: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    answer = resolve;
  });
  h.api.intercept = (request) =>
    request.path === route && count(h, request.method, route) >= first
      ? gate.then(() => answerApi(h.api, request))
      : undefined;
  return answer;
}

/** Waits until `check` no longer throws, bounded by real time. */
function eventually(check: () => void | Promise<void>): Promise<void> {
  return vi.waitFor(check, { timeout: 10_000, interval: 5 });
}

/** Posts the sign-in code to the flow's loopback listener, as the API's page does. */
function postCode(redirectUri: string, state: string): Promise<number> {
  const url = new URL(redirectUri);
  const form = new URLSearchParams({ code: SIGN_IN_CODE, state }).toString();
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        host: "127.0.0.1",
        port: Number(url.port),
        path: url.pathname,
        method: "POST",
        headers: {
          host: url.host,
          "content-type": "application/x-www-form-urlencoded",
          "content-length": String(Buffer.byteLength(form)),
        },
      },
      (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode ?? 0));
      },
    );
    outgoing.on("error", reject);
    outgoing.end(form);
  });
}

/**
 * Lets every step that can run now run, without waiting for a time: the
 * files are in memory and the fake API answers at once. Each call of the
 * memory file system takes one turn of the event loop, so these turns leave
 * room for a chain of many file calls.
 */
async function idle(): Promise<void> {
  for (let turn = 0; turn < 50; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** A promise that never settles until the request is aborted. */
function hang(request: ApiRequest): Promise<Response> {
  return new Promise((_resolve, reject) => {
    request.init.signal?.addEventListener("abort", () =>
      reject(new Error("aborted")),
    );
  });
}

describe("access tokens", () => {
  test("mints a token with a challenge and a signature by the device key over the http input, and caches it", async () => {
    const h = harness();
    const publicKey = await existingDevice(h);

    const first = await h.session.listDevices();
    const second = await h.session.listDevices();

    expect(first).toEqual({
      ok: true,
      value: { devices: [DEVICE_ITEM], registrationLockedUntil: null },
    });
    expect(second).toEqual(first);
    expect(h.api.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "POST /auth/challenge",
      "POST /auth/access-token",
      "GET /devices",
      "GET /devices",
    ]);
    const [challenge, tokenRequest, list] = h.api.requests;
    expect(challenge?.body).toBeUndefined();
    expect(challenge?.authorization).toBeNull();
    const body = tokenRequest?.body ?? {};
    expect(Object.keys(body).sort()).toEqual([
      "challengeId",
      "deviceId",
      "signature",
    ]);
    expect(body.deviceId).toBe(DEVICE_ID);
    expect(signerOf(h.api, tokenRequest, [publicKey])).toBe(publicKey);
    expect(h.api.issued).toHaveLength(1);
    expect(list?.authorization).toBe(`Bearer ${h.api.issued[0]}`);
    for (const request of h.api.requests) {
      expect(request.init.redirect).toBe("error");
      expect(request.init.signal).toBeInstanceOf(AbortSignal);
    }
    expect(h.session.state()).toMatchObject({
      kind: "signed_in",
      account: { deviceId: DEVICE_ID, login: "octocat" },
    });
  });

  test("the signature covers the http input only, with the API origin as the audience", async () => {
    const h = harness();
    const publicKey = await existingDevice(h);

    expect(await h.session.authenticate()).toMatchObject({
      ok: true,
      value: { deviceId: DEVICE_ID, login: "octocat" },
    });

    const body = tokenRequests(h.api)[0]?.body;
    const challengeId = body?.challengeId ?? "";
    const nonce = h.api.challengeLog.get(challengeId) ?? "";
    const signature = body?.signature ?? "";
    expect(
      verifies(
        publicKey,
        {
          purpose: "http",
          audience: API_ORIGIN,
          nonce,
          deviceId: DEVICE_ID,
          challengeId,
        },
        signature,
      ),
    ).toBe(true);
    expect(
      verifies(
        publicKey,
        {
          purpose: "ws",
          audience: API_ORIGIN,
          nonce,
          deviceId: DEVICE_ID,
          connectionId: challengeId,
        },
        signature,
      ),
    ).toBe(false);
    expect(
      verifies(
        publicKey,
        {
          purpose: "http",
          audience: "https://other.example",
          nonce,
          deviceId: DEVICE_ID,
          challengeId,
        },
        signature,
      ),
    ).toBe(false);
  });

  test("a cached token is used until shortly before it expires, then a new one is minted", async () => {
    const h = harness();
    await existingDevice(h);

    await h.session.listDevices();
    h.clock.now += ACCESS_TOKEN_LIFETIME_MS - ACCESS_TOKEN_RENEW_MARGIN_MS - 1;
    await h.session.listDevices();
    expect(mints(h)).toBe(1);

    h.clock.now += 1;
    await h.session.listDevices();
    expect(mints(h)).toBe(2);
    expect(h.api.requests.at(-1)?.authorization).toBe(
      `Bearer ${h.api.issued[1]}`,
    );
  });

  test("concurrent callers share one mint", async () => {
    const h = harness();
    await existingDevice(h);

    const results = await Promise.all([
      h.session.listDevices(),
      h.session.listDevices(),
      h.session.authenticate(),
      h.session.listDevices(),
    ]);

    expect(results.every((result) => result.ok)).toBe(true);
    expect(count(h, "POST", "/auth/challenge")).toBe(1);
    expect(mints(h)).toBe(1);
    expect(count(h, "GET", "/devices")).toBe(3);
  });

  test("a 401 is answered by one new token and one retry", async () => {
    const h = harness();
    await existingDevice(h);
    await h.session.listDevices();
    // The API ended the token, for example after its 15 minutes.
    h.api.tokens.clear();

    const result = await h.session.listDevices();

    expect(result.ok).toBe(true);
    expect(mints(h)).toBe(2);
    expect(count(h, "GET", "/devices")).toBe(3);
    expect(h.api.requests.at(-1)?.authorization).toBe(
      `Bearer ${h.api.issued[1]}`,
    );
  });

  test("concurrent 401s share one new token", async () => {
    const h = harness();
    await existingDevice(h);
    await h.session.listDevices();
    h.api.tokens.clear();

    const results = await Promise.all([
      h.session.listDevices(),
      h.session.listDevices(),
    ]);

    expect(results.every((result) => result.ok)).toBe(true);
    expect(mints(h)).toBe(2);
  });

  test("a second 401 with the new token is reported and not retried again", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    api.intercept = (request) =>
      request.path === "/devices"
        ? Promise.resolve(errorAnswer("unauthorized"))
        : undefined;

    const result = await h.session.listDevices();

    expect(result).toEqual({
      ok: false,
      reason: "refused",
      code: "unauthorized",
    });
    expect(mints(h)).toBe(2);
    expect(count(h, "GET", "/devices")).toBe(2);
  });

  test("the retry after a 401 goes only for the device and the account of the first token, for a write and for a read", async () => {
    // While the first request was on its way, "This is not me" deleted the
    // device and a sign-in registered a new one: a retry with the new token
    // would act for that account or that device.
    const swaps: [string, Partial<DeviceRecord>][] = [
      [
        "another account on a new device",
        {
          deviceId: OTHER_DEVICE_ID,
          userId: OTHER_USER_ID,
          login: "hubot",
          displayName: "Hubot",
        },
      ],
      ["the same account on a new device", { deviceId: OTHER_DEVICE_ID }],
      [
        "a record of the device that names another account",
        { userId: OTHER_USER_ID, login: "hubot", displayName: "Hubot" },
      ],
    ];
    const calls = [
      {
        route: MEMBERSHIP_ROUTES.acceptInvitation,
        body: { code: "the pasted code" },
      },
      { route: MEMBERSHIP_ROUTES.listWorkspaces },
    ];
    for (const [name, swap] of swaps) {
      for (const call of calls) {
        const { method, path: route } = call.route;
        // Each case starts with empty files.
        memory = memoryFileSystem();
        fileSystem = memory;
        const api = fakeApi();
        const h = harness(api);
        await existingDevice(h);
        let first = true;
        api.intercept = (request) => {
          if (
            request.path === "/auth/access-token" &&
            request.body?.deviceId === OTHER_DEVICE_ID
          ) {
            // The API holds the new device of that sign-in.
            const accessToken = `mmda_${randomBytes(32).toString("base64url")}`;
            api.tokens.add(accessToken);
            api.issued.push(accessToken);
            return Promise.resolve(
              json(200, {
                accessToken,
                expiresAt: new Date(
                  Date.now() + ACCESS_TOKEN_LIFETIME_MS,
                ).toISOString(),
              }),
            );
          }
          if (request.path !== route) {
            return undefined;
          }
          if (!first) {
            return Promise.resolve(noContent());
          }
          first = false;
          return (async () => {
            await h.keyStore.delete();
            const key = await h.keyStore.create({ kind: "system" });
            await h.records.write({ ...deviceRecord(key.publicKey), ...swap });
            api.publicKey = key.publicKey;
            return errorAnswer("unauthorized");
          })();
        };

        const result = await h.session.request({ ...call, answer: "empty" });

        expect(result, `${name}, ${method} ${route}`).toEqual({
          ok: false,
          reason: "refused",
          code: "unauthorized",
        });
        expect(count(h, method, route), `${name}, ${method} ${route}`).toBe(1);
      }
    }

    // The same device and account after a new sign-in, with a new key: the
    // retry goes.
    memory = memoryFileSystem();
    fileSystem = memory;
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    let first = true;
    api.intercept = (request) => {
      if (request.path !== "/invitations/accept" || !first) {
        return undefined;
      }
      first = false;
      return (async () => {
        await h.keyStore.delete();
        const key = await h.keyStore.create({ kind: "system" });
        await h.records.write(deviceRecord(key.publicKey));
        api.publicKey = key.publicKey;
        return errorAnswer("unauthorized");
      })();
    };
    expect(
      await h.session.request({
        route: MEMBERSHIP_ROUTES.acceptInvitation,
        body: { code: "the pasted code" },
        answer: "empty",
      }),
    ).toEqual({ ok: false, reason: "refused", code: "not_found" });
    expect(count(h, "POST", "/invitations/accept")).toBe(2);
  });

  test("the new token's failure reports the reason", async () => {
    const h = harness();
    await existingDevice(h);
    await h.session.listDevices();
    h.api.tokens.clear();
    h.api.deviceState = "sign_in_required";

    const result = await h.session.listDevices();

    expect(result).toEqual({
      ok: false,
      reason: "refused",
      code: "sign_in_required",
    });
    expect(h.session.state().kind).toBe("sign_in_required");
    expect(await keyFiles()).toEqual([CURRENT_KEY_FILE, DEVICE_RECORD_FILE]);
  });

  test("a call without a device, without a loaded key, or without an origin asks nothing", async () => {
    const empty = harness();
    await empty.session.refresh();
    expect(empty.session.state()).toEqual({ kind: "no_device" });
    expect(await empty.session.listDevices()).toEqual({
      ok: false,
      reason: "no_device",
    });

    const h = harness();
    await existingDevice(h);
    const locked = harness(h.api);
    await locked.session.refresh();
    expect(locked.session.state()).toMatchObject({ kind: "key_not_loaded" });
    expect(await locked.session.authenticate()).toEqual({
      ok: false,
      reason: "key_not_loaded",
    });

    const unset = harness(h.api, {
      apiOrigin: { ok: false, reason: "api_origin_unset" },
    });
    await unset.keyStore.load();
    expect(await unset.session.listDevices()).toEqual({
      ok: false,
      reason: "api_origin_unset",
    });
    expect(h.api.requests).toEqual([]);
  });

  test("an invalid route parameter is refused before anything is sent", async () => {
    const h = harness();
    await existingDevice(h);
    const result = await h.session.request({
      route: { method: "POST", path: "/devices/:deviceId/revoke" },
      params: { deviceId: "not-an-id" },
      answer: "empty",
    });
    expect(result).toEqual({ ok: false, reason: "invalid_request" });
    expect(h.api.requests).toEqual([]);
  });

  test("a query is encoded after the path, which stays on the API origin", async () => {
    const h = harness();
    await existingDevice(h);
    const route = { method: "GET", path: "/devices" } as const;
    h.api.intercept = (request) =>
      request.path === "/devices"
        ? Promise.resolve(Response.json({ seen: request.search }))
        : undefined;
    const answer = z.object({ seen: z.string() });

    const cases: [Record<string, string> | undefined, string][] = [
      [undefined, ""],
      [{}, ""],
      [{ beforeSeq: "120", limit: "50" }, "?beforeSeq=120&limit=50"],
      // Every value is encoded, so it cannot end the query or name a host.
      [
        { q: "a&b=c d/@//evil.example" },
        "?q=a%26b%3Dc+d%2F%40%2F%2Fevil.example",
      ],
    ];
    for (const [query, search] of cases) {
      const result = await h.session.request({
        route,
        ...(query === undefined ? {} : { query }),
        answer,
      });
      expect(result, JSON.stringify(query)).toEqual({
        ok: true,
        value: { seen: search },
      });
    }
  });

  test("a request's own answer cap replaces the default of 512 KiB", async () => {
    const h = harness();
    await existingDevice(h);
    const route = { method: "GET", path: "/devices" } as const;
    // An answer of exactly `size` bytes.
    let size = 0;
    h.api.intercept = (request) =>
      request.path === "/devices"
        ? Promise.resolve(
            new Response(`"${" ".repeat(size - 2)}"`, { status: 200 }),
          )
        : undefined;
    const cases: [number, number | undefined, boolean][] = [
      [MAX_API_ANSWER_BYTES, undefined, true],
      [MAX_API_ANSWER_BYTES + 1, undefined, false],
      [MAX_API_ANSWER_BYTES + 1, MAX_API_ANSWER_BYTES + 1, true],
      [MAX_API_ANSWER_BYTES + 2, MAX_API_ANSWER_BYTES + 1, false],
    ];
    for (const [bytes, maxAnswerBytes, ok] of cases) {
      size = bytes;
      const result = await h.session.request({
        route,
        ...(maxAnswerBytes === undefined ? {} : { maxAnswerBytes }),
        answer: z.string(),
      });
      expect(result.ok, `${bytes} bytes, cap ${maxAnswerBytes}`).toBe(ok);
      if (!ok) {
        expect(result).toEqual({ ok: false, reason: "unexpected_response" });
      }
    }
  });

  test("a rate_limited refusal of a request carries the API's Retry-After", async () => {
    const h = harness();
    await existingDevice(h);
    const route = { method: "POST", path: "/workspaces" } as const;
    let retryAfter: string | undefined = "90";
    h.api.intercept = (request) => {
      if (request.path !== "/workspaces") {
        return undefined;
      }
      const answer = errorAnswer("rate_limited");
      if (retryAfter !== undefined) {
        answer.headers.set("retry-after", retryAfter);
      }
      return Promise.resolve(answer);
    };
    expect(await h.session.request({ route, answer: "empty" })).toEqual({
      ok: false,
      reason: "refused",
      code: "rate_limited",
      retryAfterSeconds: 90,
    });
    retryAfter = undefined;
    expect(await h.session.request({ route, answer: "empty" })).toEqual({
      ok: false,
      reason: "refused",
      code: "rate_limited",
    });
  });

  test("a rate_limited refusal of the token request carries its Retry-After to the request, which is not sent", async () => {
    const cases: [string, string | undefined, object][] = [
      ["/auth/challenge", "45", { retryAfterSeconds: 45 }],
      ["/auth/access-token", "75", { retryAfterSeconds: 75 }],
      ["/auth/challenge", undefined, {}],
      ["/auth/access-token", undefined, {}],
    ];
    for (const [tokenPath, retryAfter, wait] of cases) {
      memory = memoryFileSystem();
      fileSystem = memory;
      const h = harness();
      await existingDevice(h);
      h.api.intercept = (request) => {
        if (request.path !== tokenPath) {
          return undefined;
        }
        const answer = errorAnswer("rate_limited");
        if (retryAfter !== undefined) {
          answer.headers.set("retry-after", retryAfter);
        }
        return Promise.resolve(answer);
      };
      expect(
        await h.session.request({
          route: MEMBERSHIP_ROUTES.createWorkspace,
          answer: "empty",
        }),
        `${tokenPath} ${retryAfter}`,
      ).toEqual({
        ok: false,
        reason: "refused",
        code: "rate_limited",
        ...wait,
      });
      expect(count(h, "POST", "/workspaces")).toBe(0);
    }
  });
});

describe("a pending key replacement", () => {
  test("the new key authenticates: the record is written with the new key first, then the replacement is confirmed", async () => {
    const h = harness();
    const { current } = await pendingReplacement(h);
    h.api.publicKey = current;

    const result = await h.session.listDevices();

    expect(result.ok).toBe(true);
    expect(h.calls.filter((call) => !call.startsWith("state:"))).toEqual([
      "record.write",
      "key.confirm",
    ]);
    expect(await recordKey(h)).toBe(current);
    expect(heldKeys(h)).toEqual({ current, previous: null });
    expect(await keyFiles()).toEqual([CURRENT_KEY_FILE, DEVICE_RECORD_FILE]);
    // The new key was tried first, and it was enough.
    expect(mints(h)).toBe(1);
    expect(signerOf(h.api, tokenRequests(h.api)[0], [current])).toBe(current);
    const read = await h.records.read();
    expect(read.kind === "record" && read.record).toEqual({
      ...deviceRecord(current),
    });
  });

  test("a record write that fails keeps the replacement pending", async () => {
    const h = harness();
    const { previous, current } = await pendingReplacement(h);
    h.api.publicKey = current;
    h.failRecordWrites = true;

    const result = await h.session.listDevices();

    expect(result).toEqual({ ok: false, reason: "record_not_saved" });
    expect(h.calls.filter((call) => !call.startsWith("state:"))).toEqual([
      "record.write",
      "record.write",
    ]);
    expect(heldKeys(h)).toEqual({ current, previous });
    expect(await recordKey(h)).toBe(previous);
    expect(h.errors).toContain("The device record could not be written.");
    expect(count(h, "GET", "/devices")).toBe(0);

    // The next attempt writes the record and confirms.
    h.failRecordWrites = false;
    expect((await h.session.listDevices()).ok).toBe(true);
    expect(await recordKey(h)).toBe(current);
    expect(heldKeys(h)).toEqual({ current, previous: null });
  });

  test("the new key gets auth_failed and the previous key works: the replacement is abandoned", async () => {
    const h = harness();
    const { previous, current } = await pendingReplacement(h);
    h.api.publicKey = previous;

    const result = await h.session.listDevices();

    expect(result.ok).toBe(true);
    // The new key first, then the previous one, each with its own challenge.
    const [first, second] = tokenRequests(h.api);
    expect(tokenRequests(h.api)).toHaveLength(2);
    expect(signerOf(h.api, first, [current, previous])).toBe(current);
    expect(signerOf(h.api, second, [current, previous])).toBe(previous);
    expect(h.calls.filter((call) => !call.startsWith("state:"))).toEqual([
      "key.abandon",
    ]);
    expect(heldKeys(h)).toEqual({ current: previous, previous: null });
    expect(await recordKey(h)).toBe(previous);
    expect(await keyFiles()).toEqual([CURRENT_KEY_FILE, DEVICE_RECORD_FILE]);
  });

  // The API answers `auth_failed` for both, although it holds the new key.
  test.each([
    [
      "for a challenge that the API lost",
      (api: FakeApi) => {
        api.nonces.clear();
      },
    ],
    [
      "to a repeated copy of a request that the API already answered",
      (api: FakeApi, request: ApiRequest) => {
        expect(answerApi(api, request).status).toBe(200);
      },
    ],
  ])(
    "one auth_failed %s, with no access token in memory: the new key is tried once more at once and confirmed, and the device stays signed in",
    async (_when, before) => {
      const h = harness();
      const { previous, current } = await pendingReplacement(h);
      h.api.publicKey = current;
      h.api.intercept = (request) => {
        if (request.path !== "/auth/access-token" || mints(h) !== 1) {
          return undefined;
        }
        before(h.api, request);
        const answer = answerApi(h.api, request);
        expect(answer.status).toBe(API_ERROR_STATUS.auth_failed);
        return Promise.resolve(answer);
      };
      h.states.length = 0;

      expect((await h.session.authenticate()).ok).toBe(true);

      const requests = tokenRequests(h.api);
      expect(
        requests.map((request) =>
          signerOf(h.api, request, [current, previous]),
        ),
      ).toEqual([current, previous, current]);
      expect(new Set(requests.map((r) => r.body?.challengeId)).size).toBe(3);
      expect(h.states).toEqual([]);
      expect(h.session.state().kind).toBe("signed_in");
      expect(heldKeys(h)).toEqual({ current, previous: null });
      expect(await recordKey(h)).toBe(current);
      expect(await notesFile()).toBeNull();
      expect(
        (await h.session.signWebSocketChallenge(challengeFrame())).ok,
      ).toBe(true);
    },
  );

  test("both keys refused, and again in a round at least 10 minutes later: key_lost first, both keys deleted, the record kept, and the next sign-in registers a new device that names this one", async () => {
    const h = harness();
    const { previous, current } = await pendingReplacement(h);
    h.api.publicKey = FOREIGN_PUBLIC_KEY;

    // The first refusal of both keys only notes the time.
    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);
    expect(heldKeys(h)).toEqual({ current, previous });
    expect(h.calls.filter((call) => !call.startsWith("state:"))).toEqual([]);
    expect(h.session.state().kind).toBe("auth_failed");
    expect(await notesFile()).toMatchObject({
      keysRefused: { publicKeys: [current, previous] },
    });
    // Until the wait ends, nothing is asked again on its own.
    const asked = h.api.requests.length;
    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);
    expect(h.api.requests).toHaveLength(asked);
    // A retry that the person asks for runs a round, but deletes nothing.
    advance(LOST_KEY_WAIT_MS - 1);
    await h.session.refresh();
    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);
    expect(mints(h)).toBe(6);
    expect(heldKeys(h)).toEqual({ current, previous });

    advance(1);
    h.calls.length = 0;
    const result = await h.session.authenticate();

    expect(result).toEqual({ ok: false, reason: "key_lost" });
    // Three rounds, the new key first in each and once more after the
    // previous one, every request with its own challenge.
    const requests = tokenRequests(h.api);
    const round = [current, previous, current];
    expect(
      requests.map((request) => signerOf(h.api, request, [current, previous])),
    ).toEqual([...round, ...round, ...round]);
    expect(new Set(requests.map((r) => r.body?.challengeId)).size).toBe(9);
    expect(h.calls).toEqual(["state:key_lost", "key.delete"]);
    expect(await notesFile()).toBeNull();
    expect(h.session.state()).toEqual({
      kind: "key_lost",
      account: {
        deviceId: DEVICE_ID,
        userId: USER_ID,
        login: "octocat",
        displayName: "The Octocat",
        signInExpiresAt: "2026-12-01T10:00:00.000Z",
      },
    });
    expect(await keyFiles()).toEqual([DEVICE_RECORD_FILE]);
    expect(await h.keyStore.hasKey()).toBe(false);
    expect(await recordKey(h)).toBe(previous);
    const before = h.api.requests.length;
    expect(await h.session.listDevices()).toEqual({
      ok: false,
      reason: "key_lost",
    });
    expect(h.api.requests).toHaveLength(before);
    const restarted = await restart(h);
    expect(restarted.session.state().kind).toBe("key_lost");

    // The real sign-in flow now finds a record without a key: a new device
    // that names the record's device.
    const sent: SignInRequest[] = [];
    const opened: string[] = [];
    const flow = createSignInFlow({
      apiOrigin: { ok: true, origin: API_ORIGIN },
      keyStore: h.keyStore,
      deviceRecords: h.records,
      registrationMarkers: createRegistrationMarkerStore({
        folder,
        platform: "win32",
        fileSystem,
      }),
      providerKeys: { removeAll: () => Promise.resolve() },
      openExternal: (url) => {
        opened.push(url);
        return Promise.resolve(true);
      },
      fetch: (_url, init) => {
        sent.push(SignInRequestSchema.parse(JSON.parse(String(init.body))));
        return Promise.resolve(
          json(200, {
            userId: USER_ID,
            deviceId: OTHER_DEVICE_ID,
            displayName: "The Octocat",
            login: "octocat",
            signInExpiresAt: "2026-12-02T10:00:00.000Z",
          }),
        );
      },
      platform: "win32",
      scheduleTimer: () => () => undefined,
      listenerConnectionTimeoutMs: 2_000,
    });
    h.session.signInStarted();
    const start = await flow.start();
    if (!start.started) {
      throw new Error(`Not started: ${JSON.stringify(start.outcome)}`);
    }
    const params = new URL(opened[0] ?? "").searchParams;
    expect(params.get("login")).toBe("octocat");
    expect(
      await postCode(
        params.get("redirect_uri") ?? "",
        params.get("state") ?? "",
      ),
    ).toBe(200);
    const outcome = await start.outcome;

    expect(outcome.kind).toBe("signed_in");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.device).toMatchObject({
      kind: "new",
      previousDeviceId: DEVICE_ID,
    });
    expect(await h.session.signInFinished(outcome)).toMatchObject({
      kind: "signed_in",
      account: { deviceId: OTHER_DEVICE_ID },
    });
  });

  /**
   * A signed-out device whose sign-in after the sign-out got no clear
   * answer, long ago, and whose two keys the API then refuses twice, at
   * least 10 minutes apart.
   */
  async function keysLostAfterSignOut(
    h: Harness,
    corrupt: boolean,
  ): Promise<void> {
    await existingDevice(h);
    expect(await h.session.signOut()).toEqual({ ok: true, value: "reported" });
    await h.keyStore.replace();
    h.api.publicKey = FOREIGN_PUBLIC_KEY;
    if (corrupt) {
      await writeText(SIGN_OUT_MARKER_FILE, "{");
    }
    await h.session.refresh();
    advance(REPLACEMENT_GRACE_MS);
    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);
    advance(LOST_KEY_WAIT_MS);
    h.states.length = 0;
    h.calls.length = 0;

    expect(await h.session.authenticate()).toEqual({
      ok: false,
      reason: "key_lost",
    });
  }

  test.each([
    ["a sign-out marker", false],
    ["a corrupt sign-out marker", true],
  ])(
    "%s of the lost keys stays, so key_lost says that the person signed out, from its first status on and after a restart (#204)",
    async (_name, corrupt) => {
      const h = harness();
      await keysLostAfterSignOut(h, corrupt);

      // The status published before the keys are deleted already carries
      // `signedOut`, and no later status drops it.
      expect(h.calls).toEqual(["state:key_lost", "key.delete"]);
      expect(h.states).toEqual([
        {
          kind: "key_lost",
          account: {
            deviceId: DEVICE_ID,
            userId: USER_ID,
            login: "octocat",
            displayName: "The Octocat",
            signInExpiresAt: "2026-12-01T10:00:00.000Z",
          },
          signedOut: true,
        },
      ]);
      expect(await h.session.refresh()).toMatchObject({
        kind: "key_lost",
        signedOut: true,
      });
      expect(h.states).toHaveLength(1);
      expect(await keyFiles()).toEqual([DEVICE_RECORD_FILE]);
      expect((await h.markers.read()).kind).toBe(
        corrupt ? "corrupt" : "marker",
      );
      const restarted = await restart(h);
      expect(restarted.session.state()).toMatchObject({
        kind: "key_lost",
        signedOut: true,
      });
    },
  );

  test("the kept marker of the lost keys ends with the next sign-in, which never reads it (#204)", async () => {
    const h = harness();
    await keysLostAfterSignOut(h, false);

    // What the sign-in flow does for a lost key: a new device with a new
    // key, and a record that names it.
    h.session.signInStarted();
    const key = await h.keyStore.create({ kind: "system" });
    // While the record still names the lost key, the device stays signed
    // out.
    expect(await h.session.refresh()).toMatchObject({
      kind: "key_lost",
      signedOut: true,
    });
    await h.records.write({
      ...deviceRecord(key.publicKey),
      deviceId: OTHER_DEVICE_ID,
    });
    h.api.publicKey = key.publicKey;
    h.api.signedOut = false;

    expect(await h.session.signInFinished({ kind: "signed_in" })).toMatchObject(
      {
        kind: "signed_in",
        account: { deviceId: OTHER_DEVICE_ID },
      },
    );
    expect(await h.markers.read()).toEqual({ kind: "none" });
  });

  test("the kept marker of the lost keys ends with This is not me, which deletes the record (#204)", async () => {
    const h = harness();
    await keysLostAfterSignOut(h, false);

    // As the account service does it: the removal at the API first, which
    // cannot happen without a key, then the record and the key.
    expect(await h.session.removeDevice()).toEqual({
      ok: false,
      reason: "key_lost",
    });
    await h.records.delete();
    await h.keyStore.delete();

    expect(await h.session.refresh()).toEqual({ kind: "no_device" });
    expect(await h.markers.read()).toEqual({ kind: "none" });
  });

  test("a refusal of both keys counts across a restart, and a round before the wait ends deletes nothing", async () => {
    const h = harness();
    const { previous, current } = await pendingReplacement(h);
    h.api.publicKey = FOREIGN_PUBLIC_KEY;
    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);

    advance(LOST_KEY_WAIT_MS / 2);
    const restarted = await restart(h);
    expect(await restarted.session.authenticate()).toEqual(AUTH_FAILED);
    expect(heldKeys(restarted)).toEqual({ current, previous });

    advance(LOST_KEY_WAIT_MS / 2);
    const later = await restart(restarted);
    expect(await later.session.authenticate()).toEqual({
      ok: false,
      reason: "key_lost",
    });
    expect(await keyFiles()).toEqual([DEVICE_RECORD_FILE]);
  });

  test("while the wait after a first refusal of both keys runs, its end is named in UTC by the smaller age of both clocks, also after a restart, and naming it asks nothing and deletes nothing (#303)", async () => {
    const plain = harness();
    await existingDevice(plain);
    expect(await plain.session.lostKeyWaitEnd()).toBeNull();
    memory.removeFolder(folder);

    const h = harness();
    const { previous, current } = await pendingReplacement(h);
    // A pending replacement alone names no end.
    expect(await h.session.lostKeyWaitEnd()).toBeNull();
    h.api.publicKey = FOREIGN_PUBLIC_KEY;
    const refused = wall.now;
    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);
    const end = new Date(refused + LOST_KEY_WAIT_MS).toISOString();
    expect(await h.session.lostKeyWaitEnd()).toBe(end);

    advance(LOST_KEY_WAIT_MS / 2);
    expect(await h.session.lostKeyWaitEnd()).toBe(end);
    const restarted = await restart(h);
    expect(await restarted.session.lostKeyWaitEnd()).toBe(end);
    // A wall clock that jumps forward ends no wait early, so the end moves
    // with it.
    wall.now += 60_000;
    const asked = restarted.api.requests.length;
    expect(await restarted.session.lostKeyWaitEnd()).toBe(
      new Date(refused + LOST_KEY_WAIT_MS + 60_000).toISOString(),
    );
    expect(restarted.api.requests).toHaveLength(asked);
    expect(heldKeys(restarted)).toEqual({ current, previous });

    // Once the wait has ended by both clocks, no end is named, and only the
    // next round that refuses both keys again deletes them.
    advance(LOST_KEY_WAIT_MS / 2);
    expect(await restarted.session.lostKeyWaitEnd()).toBeNull();
    expect(heldKeys(restarted)).toEqual({ current, previous });
    expect(await restarted.session.authenticate()).toEqual({
      ok: false,
      reason: "key_lost",
    });
    expect(await restarted.session.lostKeyWaitEnd()).toBeNull();
  });

  test("the end of the wait after a first refusal of both keys is rounded up, so it is never early (#303)", async () => {
    const h = harness();
    await pendingReplacement(h);
    h.api.publicKey = FOREIGN_PUBLIC_KEY;
    const refused = wall.now;
    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);
    // The monotonic clock counts fractions of a millisecond. Trailing the
    // wall clock by a quarter of one, it ends the wait at
    // `refused + LOST_KEY_WAIT_MS + 0.25`.
    wall.now += 1;
    mono.now += 0.75;

    expect(await h.session.lostKeyWaitEnd()).toBe(
      new Date(refused + LOST_KEY_WAIT_MS + 1).toISOString(),
    );
  });

  test("no end of the wait is named once a key authenticated, which ends the first refusal (#303)", async () => {
    const h = harness();
    const { previous } = await pendingReplacement(h);
    h.api.publicKey = FOREIGN_PUBLIC_KEY;
    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);
    expect(await h.session.lostKeyWaitEnd()).not.toBeNull();

    h.api.publicKey = previous;
    await h.session.refresh();
    expect((await h.session.authenticate()).ok).toBe(true);
    expect(await h.session.lostKeyWaitEnd()).toBeNull();
  });

  test("both keys refused once and the new key accepted in a later round: confirmed, nothing deleted, the note dropped", async () => {
    const h = harness();
    const { current } = await pendingReplacement(h);
    h.api.publicKey = current;
    // The first round only got the answers of a short outage.
    h.api.intercept = (request) =>
      request.path === "/auth/access-token" &&
      count(h, "POST", "/auth/access-token") <= 3
        ? Promise.resolve(errorAnswer("auth_failed"))
        : undefined;
    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);
    expect(heldKeys(h)?.previous).not.toBeNull();

    await h.session.refresh();
    expect((await h.session.authenticate()).ok).toBe(true);

    expect(mints(h)).toBe(4);
    expect(h.calls.filter((call) => !call.startsWith("state:"))).toEqual([
      "record.write",
      "key.confirm",
    ]);
    expect(heldKeys(h)).toEqual({ current, previous: null });
    expect(await recordKey(h)).toBe(current);
    expect(h.session.state().kind).toBe("signed_in");
    expect(await notesFile()).toBeNull();
  });

  test("both keys refused once and the previous key accepted in a later round: abandoned, nothing deleted", async () => {
    const h = harness();
    const { previous } = await pendingReplacement(h);
    h.api.publicKey = previous;
    h.api.intercept = (request) =>
      request.path === "/auth/access-token" &&
      count(h, "POST", "/auth/access-token") === 2
        ? Promise.resolve(errorAnswer("auth_failed"))
        : undefined;
    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);

    await h.session.refresh();
    expect((await h.session.authenticate()).ok).toBe(true);

    expect(mints(h)).toBe(5);
    expect(h.calls.filter((call) => !call.startsWith("state:"))).toEqual([
      "key.abandon",
    ]);
    expect(heldKeys(h)).toEqual({ current: previous, previous: null });
    expect(await keyFiles()).toEqual([CURRENT_KEY_FILE, DEVICE_RECORD_FILE]);
  });

  test("sign_in_required and device_revoked in the later round keep their meaning", async () => {
    const required = harness();
    const { current } = await pendingReplacement(required);
    required.api.publicKey = FOREIGN_PUBLIC_KEY;
    expect(await required.session.authenticate()).toEqual(AUTH_FAILED);
    advance(LOST_KEY_WAIT_MS);
    required.api.intercept = (request) =>
      request.path === "/auth/access-token" &&
      count(required, "POST", "/auth/access-token") === 4
        ? Promise.resolve(errorAnswer("sign_in_required"))
        : undefined;
    expect(await required.session.authenticate()).toMatchObject({
      code: "sign_in_required",
    });
    expect(required.calls.filter((call) => !call.startsWith("state:"))).toEqual(
      ["record.write", "key.confirm"],
    );
    expect(heldKeys(required)).toEqual({ current, previous: null });
    expect(required.session.state().kind).toBe("sign_in_required");

    memory.removeFolder(folder);
    const revoked = harness();
    await pendingReplacement(revoked);
    revoked.api.publicKey = FOREIGN_PUBLIC_KEY;
    expect(await revoked.session.authenticate()).toEqual(AUTH_FAILED);
    advance(LOST_KEY_WAIT_MS);
    revoked.calls.length = 0;
    revoked.api.intercept = (request) =>
      request.path === "/auth/access-token" &&
      count(revoked, "POST", "/auth/access-token") === 5
        ? Promise.resolve(errorAnswer("device_revoked"))
        : undefined;
    expect(await revoked.session.authenticate()).toMatchObject({
      code: "device_revoked",
    });
    expect(revoked.calls).toEqual([
      "state:revoked",
      "key.delete",
      "record.delete",
    ]);
  });

  const uncertainAnswers: [
    string,
    (request: ApiRequest) => Promise<Response>,
  ][] = [
    ["a network error", () => Promise.reject(new TypeError("fetch failed"))],
    [
      "a 5xx with an error body",
      () =>
        Promise.resolve(
          json(500, {
            statusCode: 500,
            error: "Internal Server Error",
            message: "Internal Server Error",
            code: "internal_error",
          }),
        ),
    ],
    ["a 503", () => Promise.resolve(errorAnswer("sign_in_unavailable"))],
    [
      "an answer that is not the API's",
      () =>
        Promise.resolve(
          new Response("<html>Proxy</html>", {
            status: 401,
            headers: { "content-type": "text/html" },
          }),
        ),
    ],
    [
      "an error body whose status does not fit",
      () =>
        Promise.resolve(
          json(401, {
            statusCode: 403,
            error: "Forbidden",
            message: "Forbidden",
            code: "forbidden",
          }),
        ),
    ],
    [
      "a 200 that is not a token",
      () => Promise.resolve(json(200, { accessToken: "nope" })),
    ],
    [
      "a body over the limit",
      () =>
        Promise.resolve(new Response("x".repeat(600 * 1024), { status: 401 })),
    ],
    ["rate_limited", () => Promise.resolve(errorAnswer("rate_limited"))],
  ];

  test.each(uncertainAnswers)(
    "an uncertain answer to the new key changes nothing: %s",
    async (_name, answer) => {
      const h = harness();
      const { previous, current } = await pendingReplacement(h);
      h.api.publicKey = current;
      h.api.intercept = (request) =>
        request.path === "/auth/access-token" ? answer(request) : undefined;

      const result = await h.session.listDevices();

      expect(result.ok).toBe(false);
      // The previous key is not tried after an answer that proves nothing.
      expect(mints(h)).toBe(1);
      expect(h.calls.filter((call) => !call.startsWith("state:"))).toEqual([]);
      expect(heldKeys(h)).toEqual({ current, previous });
      expect(await recordKey(h)).toBe(previous);
      expect(await keyFiles()).toEqual([
        CURRENT_KEY_FILE,
        PREVIOUS_KEY_FILE,
        DEVICE_RECORD_FILE,
      ]);
      expect(h.session.state().kind).toBe("signed_in");
    },
  );

  test.each(uncertainAnswers)(
    "an uncertain answer to the previous key changes nothing: %s",
    async (_name, answer) => {
      const h = harness();
      const { previous, current } = await pendingReplacement(h);
      h.api.publicKey = previous;
      h.api.intercept = (request) =>
        request.path === "/auth/access-token" &&
        count(h, "POST", "/auth/access-token") === 2
          ? answer(request)
          : undefined;

      const result = await h.session.listDevices();

      expect(result.ok).toBe(false);
      expect(mints(h)).toBe(2);
      expect(h.calls.filter((call) => !call.startsWith("state:"))).toEqual([]);
      expect(heldKeys(h)).toEqual({ current, previous });
      expect(await recordKey(h)).toBe(previous);
    },
  );

  test.each(uncertainAnswers)(
    "an uncertain answer to the second try of the new key changes nothing: %s",
    async (_name, answer) => {
      const h = harness();
      const { previous, current } = await pendingReplacement(h);
      h.api.publicKey = FOREIGN_PUBLIC_KEY;
      h.api.intercept = (request) =>
        request.path === "/auth/access-token" &&
        count(h, "POST", "/auth/access-token") === 3
          ? answer(request)
          : undefined;

      const result = await h.session.listDevices();

      expect(result.ok).toBe(false);
      expect(mints(h)).toBe(3);
      expect(h.calls.filter((call) => !call.startsWith("state:"))).toEqual([]);
      expect(heldKeys(h)).toEqual({ current, previous });
      // It is no refusal: no wait begins, and the next request asks again.
      expect(h.session.state().kind).toBe("signed_in");
      expect(await notesFile()).toMatchObject({ keysRefused: null });
      h.api.intercept = null;
      h.api.publicKey = current;
      expect((await h.session.listDevices()).ok).toBe(true);
    },
  );

  test.each(
    uncertainAnswers.flatMap(([name, answer]) => [
      [`${name}, to the new key`, 4, answer] as const,
      [`${name}, to the previous key`, 5, answer] as const,
      [`${name}, to the new key's second try`, 6, answer] as const,
    ]),
  )(
    "an uncertain answer in the round after the wait changes nothing: %s",
    async (_name, number, answer) => {
      const h = harness();
      const { previous, current } = await pendingReplacement(h);
      h.api.publicKey = FOREIGN_PUBLIC_KEY;
      expect(await h.session.authenticate()).toEqual(AUTH_FAILED);
      advance(LOST_KEY_WAIT_MS);
      h.calls.length = 0;
      h.api.intercept = (request) =>
        request.path === "/auth/access-token" &&
        count(h, "POST", "/auth/access-token") === number
          ? answer(request)
          : undefined;

      const result = await h.session.authenticate();

      expect(result.ok).toBe(false);
      expect(result).not.toMatchObject({ reason: "key_lost" });
      expect(mints(h)).toBe(number);
      expect(h.calls.filter((call) => !call.startsWith("state:"))).toEqual([]);
      expect(heldKeys(h)).toEqual({ current, previous });
      expect(await recordKey(h)).toBe(previous);
      expect(await keyFiles()).toEqual([
        CURRENT_KEY_FILE,
        PREVIOUS_KEY_FILE,
        DEVICE_RECORD_FILE,
      ]);
      expect(h.session.state().kind).toBe("auth_failed");
    },
  );

  test("a timeout changes nothing", async () => {
    const h = harness();
    const { previous, current } = await pendingReplacement(h);
    h.api.publicKey = current;
    h.api.intercept = (request) =>
      request.path === "/auth/access-token" ? hang(request) : undefined;

    const pending = h.session.listDevices();
    await waitForRequest(h, "POST", "/auth/access-token");
    const timer = h.timers.find((t) => t.delayMs === API_REQUEST_TIMEOUT_MS);
    expect(timer).toBeDefined();
    timer?.callback();
    const result = await pending;

    expect(result).toEqual({ ok: false, reason: "no_answer" });
    expect(heldKeys(h)).toEqual({ current, previous });
    expect(await recordKey(h)).toBe(previous);
    expect(h.calls.filter((call) => !call.startsWith("state:"))).toEqual([]);
  });

  test("the new key gets sign_in_required: the API holds it, so the record names it and it is confirmed", async () => {
    const h = harness();
    const { current } = await pendingReplacement(h);
    h.api.publicKey = current;
    h.api.deviceState = "sign_in_required";

    const result = await h.session.authenticate();

    expect(result).toEqual({
      ok: false,
      reason: "refused",
      code: "sign_in_required",
    });
    expect(h.calls.filter((call) => !call.startsWith("state:"))).toEqual([
      "record.write",
      "key.confirm",
    ]);
    expect(heldKeys(h)).toEqual({ current, previous: null });
    expect(h.session.state().kind).toBe("sign_in_required");
  });

  test("the previous key gets sign_in_required: the replacement is abandoned", async () => {
    const h = harness();
    const { previous } = await pendingReplacement(h);
    h.api.publicKey = previous;
    h.api.deviceState = "sign_in_required";

    await h.session.authenticate();

    expect(h.calls.filter((call) => !call.startsWith("state:"))).toEqual([
      "key.abandon",
    ]);
    expect(heldKeys(h)).toEqual({ current: previous, previous: null });
  });

  test("a pending replacement is not resolved while a sign-in runs", async () => {
    const h = harness();
    const { previous, current } = await pendingReplacement(h);
    h.api.publicKey = previous;
    h.session.signInStarted();

    expect(await h.session.authenticate()).toEqual({
      ok: false,
      reason: "sign_in_running",
    });
    expect(h.api.requests).toEqual([]);
    expect(heldKeys(h)).toEqual({ current, previous });

    await h.session.signInFinished({ kind: "cancelled" });
    expect((await h.session.authenticate()).ok).toBe(true);
    expect(heldKeys(h)).toEqual({ current: previous, previous: null });
  });

  test("a record that already names the new key is confirmed when read", async () => {
    const h = harness();
    const { current } = await pendingReplacement(h);
    // The application stopped between the record write and the confirmation.
    await h.records.write(deviceRecord(current));

    await h.session.refresh();

    expect(h.calls.filter((call) => !call.startsWith("state:"))).toEqual([
      "key.confirm",
    ]);
    expect(heldKeys(h)).toEqual({ current, previous: null });
  });
});

describe("device states", () => {
  test("device_revoked publishes revoked, then deletes the key, then the record", async () => {
    const h = harness();
    await existingDevice(h);
    h.api.deviceState = "revoked";

    const result = await h.session.listDevices();

    expect(result).toEqual({
      ok: false,
      reason: "refused",
      code: "device_revoked",
    });
    expect(h.calls).toEqual(["state:revoked", "key.delete", "record.delete"]);
    expect(await keyFiles()).toEqual([]);
    expect(h.keyStore.keys()).toBeNull();
    expect(h.session.state()).toEqual({ kind: "revoked" });
    // Nothing more is asked of the API.
    const before = h.api.requests.length;
    expect(await h.session.listDevices()).toEqual({
      ok: false,
      reason: "refused",
      code: "device_revoked",
    });
    expect(h.api.requests).toHaveLength(before);
    // `refresh` keeps it until a sign-in.
    expect((await h.session.refresh()).kind).toBe("revoked");
    expect((await h.session.signInFinished({ kind: "signed_in" })).kind).toBe(
      "no_device",
    );
  });

  test("device_revoked during a pending replacement deletes both keys and the record", async () => {
    const h = harness();
    const { current } = await pendingReplacement(h);
    h.api.publicKey = current;
    h.api.deviceState = "revoked";

    await h.session.authenticate();

    expect(h.calls).toEqual(["state:revoked", "key.delete", "record.delete"]);
    expect(await keyFiles()).toEqual([]);
  });

  test("a key that cannot be deleted keeps the record", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    api.deviceState = "revoked";
    const failing = harness(api, {
      keyStore: {
        hasKey: () => h.keyStore.hasKey(),
        keys: () => h.keyStore.keys(),
        confirmReplacement: () => h.keyStore.confirmReplacement(),
        abandonReplacement: () => h.keyStore.abandonReplacement(),
        delete: () => Promise.reject(new Error("locked")),
      },
    });
    await failing.session.refresh();

    await failing.session.listDevices();

    expect(failing.session.state()).toEqual({ kind: "revoked" });
    expect(await recordKey(h)).not.toBeNull();
    expect(failing.errors).toContain(
      "The device key or record could not be deleted.",
    );
  });

  test("sign_in_required keeps the key and asks nothing more until a refresh", async () => {
    const h = harness();
    await existingDevice(h);
    h.api.deviceState = "sign_in_required";

    await h.session.listDevices();
    expect(h.session.state()).toMatchObject({
      kind: "sign_in_required",
      account: { login: "octocat" },
    });
    expect(await keyFiles()).toEqual([CURRENT_KEY_FILE, DEVICE_RECORD_FILE]);
    const before = h.api.requests.length;
    expect(await h.session.listDevices()).toEqual({
      ok: false,
      reason: "refused",
      code: "sign_in_required",
    });
    expect(h.api.requests).toHaveLength(before);
    expect(
      await h.session.signWebSocketChallenge(challengeFrame()),
    ).toMatchObject({ ok: false, code: "sign_in_required" });

    h.api.deviceState = "ok";
    await h.session.refresh();
    expect((await h.session.listDevices()).ok).toBe(true);
    expect(h.session.state().kind).toBe("signed_in");
  });

  test("auth_failed in two rounds keeps the key and asks nothing more", async () => {
    const h = harness();
    await existingDevice(h);
    h.api.deviceState = "disabled";

    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);
    expect(h.session.state().kind).toBe("auth_failed");
    expect(await keyFiles()).toEqual([CURRENT_KEY_FILE, DEVICE_RECORD_FILE]);
    // Each round has its own challenge, and no third one follows.
    expect(h.api.requests.map((r) => r.path)).toEqual([
      "/auth/challenge",
      "/auth/access-token",
      "/auth/challenge",
      "/auth/access-token",
    ]);

    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);
    expect(h.api.requests).toHaveLength(4);
  });

  // The API answers `auth_failed` for both, although it holds the key.
  test.each([
    [
      "for a challenge that the API lost",
      (api: FakeApi) => {
        api.nonces.clear();
      },
    ],
    [
      "to a repeated copy of a request that the API already answered",
      (api: FakeApi, request: ApiRequest) => {
        expect(answerApi(api, request).status).toBe(200);
      },
    ],
  ])(
    "one auth_failed %s leaves the device signed in",
    async (_when, before) => {
      const h = harness();
      const key = await existingDevice(h);
      h.api.intercept = (request) => {
        if (request.path === "/auth/access-token" && mints(h) === 1) {
          before(h.api, request);
          const answer = answerApi(h.api, request);
          expect(answer.status).toBe(API_ERROR_STATUS.auth_failed);
          return Promise.resolve(answer);
        }
        return undefined;
      };
      h.states.length = 0;

      expect((await h.session.listDevices()).ok).toBe(true);

      expect(h.states).toEqual([]);
      expect(h.session.state().kind).toBe("signed_in");
      expect(mints(h)).toBe(2);
      expect(signerOf(h.api, tokenRequests(h.api)[1], [key])).toBe(key);
      expect(
        (await h.session.signWebSocketChallenge(challengeFrame())).ok,
      ).toBe(true);
    },
  );

  test("an answer to the second round that is not certain changes nothing, and the next request asks again", async () => {
    const h = harness();
    await existingDevice(h);
    h.api.intercept = (request) => {
      if (request.path !== "/auth/access-token") {
        return undefined;
      }
      return mints(h) === 1
        ? Promise.resolve(errorAnswer("auth_failed"))
        : Promise.reject(new TypeError("offline"));
    };
    h.states.length = 0;

    expect(await h.session.listDevices()).toEqual({
      ok: false,
      reason: "no_answer",
    });
    expect(h.states).toEqual([]);
    expect(mints(h)).toBe(2);

    h.api.intercept = null;
    expect((await h.session.listDevices()).ok).toBe(true);
  });

  test("device_account_mismatch after a sign-in reports the login that the installation holds", async () => {
    const h = harness();
    await existingDevice(h);

    const state = await h.session.signInFinished({
      kind: "refused",
      code: "device_account_mismatch",
    });

    expect(state).toEqual({
      kind: "account_mismatch",
      account: {
        deviceId: DEVICE_ID,
        userId: USER_ID,
        login: "octocat",
        displayName: "The Octocat",
        signInExpiresAt: "2026-12-01T10:00:00.000Z",
      },
    });
    // The device itself is unchanged and can still be removed.
    expect((await h.session.listDevices()).ok).toBe(true);
    expect(await keyFiles()).toEqual([CURRENT_KEY_FILE, DEVICE_RECORD_FILE]);
  });

  test("device_account_mismatch from an API call carries the login from the record", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    api.intercept = (request) =>
      request.path === "/devices"
        ? Promise.resolve(errorAnswer("device_account_mismatch"))
        : undefined;

    expect(await h.session.listDevices()).toEqual({
      ok: false,
      reason: "refused",
      code: "device_account_mismatch",
      deviceLogin: "octocat",
    });
    expect(h.session.state().kind).toBe("account_mismatch");
  });

  test("a device that was signed in when the sign-in started stays signed in after the API refused it for another GitHub account (D4)", async () => {
    const h = harness();
    const publicKey = await existingDevice(h);

    // A renewal in a browser that holds another GitHub account: the flow
    // replaced the key once the code arrived and abandoned the replacement
    // after the API's certain refusal, which committed nothing.
    h.session.signInStarted();
    await h.keyStore.replace();
    await h.keyStore.abandonReplacement();
    const state = await h.session.signInFinished({
      kind: "refused",
      code: "device_account_mismatch",
    });

    expect(state).toEqual({
      kind: "signed_in",
      account: expect.objectContaining({
        deviceId: DEVICE_ID,
        login: "octocat",
      }) as unknown,
    });
    expect(h.keyStore.keys()?.current.publicKey).toBe(publicKey);
    expect(await keyFiles()).toEqual([CURRENT_KEY_FILE, DEVICE_RECORD_FILE]);
    // The key still works: a token, a read, and the WebSocket's signature.
    expect((await h.session.listDevices()).ok).toBe(true);
    expect((await h.session.signWebSocketChallenge(challengeFrame())).ok).toBe(
      true,
    );
    expect(h.session.state().kind).toBe("signed_in");
  });

  test("a device that was not signed in when the sign-in started moves to account_mismatch after such a refusal, also a signed-out one (#195)", async () => {
    const MISMATCH = {
      kind: "refused",
      code: "device_account_mismatch",
    } as const;

    // Refused by the API before the sign-in.
    const refused = harness();
    await existingDevice(refused);
    await refused.session.deviceRefused("sign_in_required", DEVICE_ID);
    refused.session.signInStarted();
    expect((await refused.session.signInFinished(MISMATCH)).kind).toBe(
      "account_mismatch",
    );

    // Signed out on this device (#195): the state names the mismatch with
    // `signedOut`, as before.
    memory.removeFolder(folder);
    const signedOut = harness();
    await existingDevice(signedOut);
    expect(await signedOut.session.signOut()).toEqual({
      ok: true,
      value: "reported",
    });
    signedOut.session.signInStarted();
    expect(await signedOut.session.signInFinished(MISMATCH)).toMatchObject({
      kind: "account_mismatch",
      signedOut: true,
    });

    // A signed-in device whose sign-in ended before: the note of the
    // earlier sign-in does not carry over.
    memory.removeFolder(folder);
    const later = harness();
    await existingDevice(later);
    later.session.signInStarted();
    await later.session.signInFinished({ kind: "cancelled" });
    await later.session.deviceRefused("sign_in_required", DEVICE_ID);
    expect((await later.session.signInFinished(MISMATCH)).kind).toBe(
      "account_mismatch",
    );
  });

  test("close reasons of the WebSocket apply to the state", async () => {
    const h = harness();
    await existingDevice(h);

    expect(
      (await h.session.deviceRefused("sign_in_required", DEVICE_ID)).state.kind,
    ).toBe("sign_in_required");
    expect(await keyFiles()).toEqual([CURRENT_KEY_FILE, DEVICE_RECORD_FILE]);
    expect(
      (await h.session.deviceRefused("device_revoked", DEVICE_ID)).state.kind,
    ).toBe("revoked");
    expect(await keyFiles()).toEqual([]);
  });

  test("state listeners get every change, and one that throws changes nothing", async () => {
    const h = harness();
    const seen: string[] = [];
    h.session.onChange(() => {
      throw new Error("listener");
    });
    const stop = h.session.onChange((state) => seen.push(state.kind));
    await h.session.refresh();
    await existingDevice(h);
    stop();
    await h.session.signOut();

    expect(seen).toEqual(["no_device", "signed_in"]);
    expect(h.session.state().kind).toBe("signed_out");
    expect(h.errors).toContain("A device session listener failed.");
  });
});

/** A folder of its own for the next harness of a test. */
function nextFolder(): void {
  memory = memoryFileSystem();
  fileSystem = memory;
}

/**
 * Lets the wait for the next try of a file pass, and that try end. Returns
 * how long the wait was; there is exactly one.
 */
async function nextTry(h: Harness): Promise<number> {
  const [timer, ...others] = h.timers.splice(0);
  if (timer === undefined) {
    throw new Error("Nothing waits to try the file again.");
  }
  expect(others).toEqual([]);
  advance(timer.delayMs);
  timer.callback();
  await idle();
  return timer.delayMs;
}

describe("a device record that cannot be read for a moment", () => {
  /** Another program holds the file. */
  function recordHeld(): Promise<DeviceRecordRead> {
    return Promise.reject(fileError("EBUSY", "open", DEVICE_RECORD_FILE));
  }

  /** A signed-in device whose record cannot be read since the last read. */
  async function unreadRecord(h: Harness): Promise<string> {
    const publicKey = await existingDevice(h);
    h.readRecord = recordHeld;
    await h.session.refresh();
    expect(h.session.state()).toEqual({
      kind: "unavailable",
      reason: "record_unreadable",
    });
    h.states.length = 0;
    return publicKey;
  }

  test("a renewal of the token during which any one read of the record fails leaves the device signed in, after the next read at the latest", async () => {
    /** Renews the token while read number `failing` of the record fails. */
    async function renewal(failing: number | null): Promise<{
      readonly h: Harness;
      readonly reads: number;
    }> {
      nextFolder();
      const h = harness();
      await existingDevice(h);
      await h.session.listDevices();
      advance(ACCESS_TOKEN_LIFETIME_MS);
      let reads = 0;
      h.readRecord = () => {
        reads += 1;
        return reads === failing ? recordHeld() : h.records.read();
      };
      await h.session.listDevices();
      await idle();
      return { h, reads };
    }

    const { reads } = await renewal(null);
    expect(reads).toBeGreaterThan(0);
    const unavailable: number[] = [];
    for (let failing = 1; failing <= reads; failing += 1) {
      const { h } = await renewal(failing);
      if (h.session.state().kind === "unavailable") {
        unavailable.push(failing);
        const requests = h.api.requests.length;
        expect(await nextTry(h)).toBe(RECORD_RETRY_BASE_MS);
        // The files were read again; the API was not asked.
        expect(h.api.requests).toHaveLength(requests);
      }
      expect(h.session.state(), `read ${failing}`).toMatchObject({
        kind: "signed_in",
        account: { deviceId: DEVICE_ID, login: "octocat" },
      });
      expect(h.timers).toEqual([]);
      expect((await h.session.listDevices()).ok).toBe(true);
    }
    // The state says so while the record is not known.
    expect(unavailable).not.toEqual([]);
  });

  test("the wait doubles up to its longest while the record cannot be read, the state stays unavailable, and the next failure starts with the first wait again", async () => {
    const h = harness();
    await unreadRecord(h);

    const waits: number[] = [];
    for (let read = 0; read < 9; read += 1) {
      waits.push(await nextTry(h));
    }

    expect(waits[0]).toBe(RECORD_RETRY_BASE_MS);
    waits.slice(1).forEach((wait, index) => {
      expect(wait).toBe(
        Math.min(RECORD_RETRY_MAX_MS, 2 * (waits[index] as number)),
      );
    });
    expect(waits.at(-1)).toBe(RECORD_RETRY_MAX_MS);
    expect(h.states).toEqual([]);
    expect(h.session.state().kind).toBe("unavailable");
    expect(h.api.requests).toEqual([]);

    h.readRecord = () => h.records.read();
    await nextTry(h);
    expect(h.states.map((state) => state.kind)).toEqual(["signed_in"]);
    expect(h.timers).toEqual([]);

    h.readRecord = recordHeld;
    await h.session.refresh();
    expect(await nextTry(h)).toBe(RECORD_RETRY_BASE_MS);
  });

  test("a corrupt record, no record, and a key store that fails start no further read", async () => {
    const corrupt = harness();
    await existingDevice(corrupt);
    await writeText(DEVICE_RECORD_FILE, "{");
    await corrupt.session.refresh();
    expect(corrupt.session.state()).toEqual({
      kind: "unavailable",
      reason: "record_unreadable",
    });
    expect(corrupt.timers).toEqual([]);

    await corrupt.records.delete();
    await corrupt.session.refresh();
    expect(corrupt.session.state()).toEqual({ kind: "no_device" });
    expect(corrupt.timers).toEqual([]);

    nextFolder();
    const failing = harness(fakeApi(), {}, (store) => ({
      ...store,
      keys: () => null,
      hasKey: () => Promise.reject(new Error("disk")),
    }));
    await failing.records.write(deviceRecord(FOREIGN_PUBLIC_KEY));
    await failing.session.refresh();
    expect(failing.session.state()).toEqual({
      kind: "unavailable",
      reason: "key_store_failed",
    });
    expect(failing.timers).toEqual([]);
  });

  test("a record that turns out corrupt or gone ends the reads, and only one that is gone is another state", async () => {
    for (const [read, state, published] of [
      [{ kind: "corrupt" }, "unavailable", []],
      [{ kind: "none" }, "no_device", ["no_device"]],
    ] as const) {
      nextFolder();
      const h = harness();
      await unreadRecord(h);

      h.readRecord = () => Promise.resolve(read);
      await nextTry(h);

      expect(h.session.state().kind).toBe(state);
      expect(h.states.map(({ kind }) => kind)).toEqual(published);
      expect(h.timers).toEqual([]);
    }
  });

  test("the read that succeeds brings back what the session knew: a refusal of the API, a removal that waits, or a sign-out", async () => {
    const refusedDevice = harness();
    await existingDevice(refusedDevice);
    refusedDevice.api.deviceState = "sign_in_required";
    // The record cannot be read again once the API refused the key.
    refusedDevice.api.intercept = (request) => {
      if (request.path === "/auth/access-token") {
        refusedDevice.readRecord = recordHeld;
      }
      return undefined;
    };
    await refusedDevice.session.listDevices();
    expect(refusedDevice.session.state().kind).toBe("unavailable");
    refusedDevice.readRecord = () => refusedDevice.records.read();
    await nextTry(refusedDevice);
    expect(refusedDevice.session.state().kind).toBe("sign_in_required");

    nextFolder();
    const removed = harness();
    await existingDevice(removed);
    removed.api.intercept = () => Promise.reject(new Error("offline"));
    await removed.session.removeDevice();
    removed.readRecord = recordHeld;
    await removed.session.refresh();
    expect(removed.session.state().kind).toBe("unavailable");
    removed.readRecord = () => removed.records.read();
    await nextTry(removed);
    expect(removed.session.state().kind).toBe("removal_pending");

    nextFolder();
    const signedOut = harness();
    await existingDevice(signedOut);
    await signedOut.session.signOut();
    signedOut.readRecord = recordHeld;
    await signedOut.session.refresh();
    expect(signedOut.session.state().kind).toBe("unavailable");
    signedOut.readRecord = () => signedOut.records.read();
    await nextTry(signedOut);
    expect(signedOut.session.state().kind).toBe("signed_out");
    for (const h of [refusedDevice, removed, signedOut]) {
      expect(h.timers).toEqual([]);
    }
  });

  test("a sign-out says so also when the record cannot be read right after it", async () => {
    const h = harness();
    await existingDevice(h);
    let reads = 0;
    h.readRecord = () => {
      reads += 1;
      // The sign-out reads the record before it writes its marker.
      return reads === 1 ? h.records.read() : recordHeld();
    };
    h.states.length = 0;

    await h.session.signOut();

    expect(h.session.state()).toEqual({
      kind: "unavailable",
      reason: "record_unreadable",
      signedOut: true,
    });
    h.readRecord = () => h.records.read();
    await nextTry(h);
    expect(h.states.map((state) => state.kind)).toEqual([
      "unavailable",
      "signed_out",
    ]);
  });

  test("a sign-out while the next read waits holds, and that read does not run", async () => {
    const h = harness();
    await unreadRecord(h);
    const [waiting] = h.timers;
    h.readRecord = () => h.records.read();

    expect(await h.session.signOut()).toEqual({ ok: true, value: "reported" });

    expect(h.timers).toEqual([]);
    // Also when the timer had run already and the read waited for the key.
    waiting?.callback();
    await idle();
    expect(h.states.map((state) => state.kind)).toEqual([
      "signed_out",
      "signed_out",
    ]);
    expect(h.session.state()).toMatchObject({
      kind: "signed_out",
      reportPending: false,
    });
  });

  test("a device that the API revoked while its record cannot be read stays revoked, and nothing is read again", async () => {
    const h = harness();
    await existingDevice(h);
    h.api.deviceState = "revoked";
    h.api.intercept = (request) => {
      if (request.path === "/auth/access-token") {
        h.readRecord = recordHeld;
      }
      return undefined;
    };

    await h.session.listDevices();

    expect(h.session.state()).toEqual({ kind: "revoked" });
    expect(h.timers).toEqual([]);
    h.readRecord = () => Promise.reject(new Error("read again"));
    await h.session.readRecordAgain();
    expect(h.session.state()).toEqual({ kind: "revoked" });
  });

  test("a read asked for runs at once in place of the one that waits, callers share it, and it does nothing while the record is known", async () => {
    const h = harness();
    await unreadRecord(h);
    let reads = 0;
    h.readRecord = () => {
      reads += 1;
      return h.records.read();
    };

    await Promise.all([
      h.session.readRecordAgain(),
      h.session.readRecordAgain(),
    ]);
    expect(h.session.state().kind).toBe("signed_in");
    expect(h.timers).toEqual([]);
    expect(reads).toBe(1);

    await h.session.readRecordAgain();
    expect(reads).toBe(1);
    expect(h.api.requests).toEqual([]);
  });

  test("a read that waits for a token request finds the record known and does not run", async () => {
    const h = harness();
    await unreadRecord(h);
    h.readRecord = () => h.records.read();
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    h.api.intercept = (request) =>
      request.path === "/auth/challenge"
        ? answered.then(() => answerApi(h.api, request))
        : undefined;
    const list = h.session.listDevices();
    await waitForRequest(h, "POST", "/auth/challenge");
    let reads = 0;
    h.readRecord = () => {
      reads += 1;
      return h.records.read();
    };

    const again = h.session.readRecordAgain();
    await idle();
    expect(reads).toBe(0);

    answer();
    expect((await list).ok).toBe(true);
    const readsOfTheRequest = reads;
    await again;

    expect(reads).toBe(readsOfTheRequest);
    expect(h.session.state().kind).toBe("signed_in");
    expect(h.timers).toEqual([]);
  });

  test("the start of a sign-in reads the record again, and a device found signed in stays so when the API refuses the sign-in for another GitHub account", async () => {
    const h = harness();
    await unreadRecord(h);
    h.readRecord = () => h.records.read();

    h.session.signInStarted();
    await idle();
    expect(h.session.state().kind).toBe("signed_in");
    expect(h.timers).toEqual([]);

    const state = await h.session.signInFinished({
      kind: "refused",
      code: "device_account_mismatch",
    });
    expect(state.kind).toBe("signed_in");
  });

  test("a device found signed out during a sign-in still moves to account_mismatch after such a refusal", async () => {
    const h = harness();
    await existingDevice(h);
    await h.session.signOut();
    h.readRecord = recordHeld;
    await h.session.refresh();
    h.readRecord = () => h.records.read();

    h.session.signInStarted();
    await idle();
    expect(h.session.state().kind).toBe("signed_out");

    const state = await h.session.signInFinished({
      kind: "refused",
      code: "device_account_mismatch",
    });
    expect(state).toMatchObject({ kind: "account_mismatch", signedOut: true });
  });

  describe("a connection that the API refused meanwhile", () => {
    const CODES = [
      "sign_in_required",
      "auth_failed",
      "device_revoked",
    ] as const;
    type Code = (typeof CODES)[number];
    const REFUSED = {
      sign_in_required: "sign_in_required",
      auth_failed: "auth_failed",
      device_revoked: "revoked",
    } as const;

    /** A device that connected and was refused while its record is held. */
    async function refusedWhileHeld(code: Code): Promise<Harness> {
      const h = harness();
      await existingDevice(h);
      const signed = await h.session.signWebSocketChallenge(challengeFrame());
      expect(signed.ok).toBe(true);
      h.readRecord = recordHeld;
      expect(await h.session.deviceRefused(code, DEVICE_ID)).toEqual({
        state: { kind: "unavailable", reason: "record_unreadable" },
        refusal: "stands",
      });
      h.states.length = 0;
      h.calls.length = 0;
      return h;
    }

    /** The other program lets the file go, and the next read runs. */
    async function readableAgain(h: Harness): Promise<void> {
      h.readRecord = () => h.records.read();
      await nextTry(h);
      expect(h.timers).toEqual([]);
    }

    function kinds(h: Harness): string[] {
      return h.states.map((state) => state.kind);
    }

    test.each(CODES)(
      "%s applies at the first read that succeeds, without a request",
      async (code) => {
        const h = await refusedWhileHeld(code);
        await nextTry(h);
        expect(h.session.state().kind).toBe("unavailable");

        await readableAgain(h);

        expect(kinds(h)).toEqual([REFUSED[code]]);
        expect(await keyFiles()).toEqual(
          code === "device_revoked"
            ? []
            : [CURRENT_KEY_FILE, DEVICE_RECORD_FILE],
        );
        expect(h.api.requests).toEqual([]);
        // It applied once: `refresh` forgets it, but not a revocation.
        expect((await h.session.refresh()).kind).toBe(
          code === "device_revoked" ? "revoked" : "signed_in",
        );
      },
    );

    test.each(CODES)(
      "%s applies at once when only one read of the record fails",
      async (code) => {
        const h = harness();
        await existingDevice(h);
        await h.session.signWebSocketChallenge(challengeFrame());
        h.readRecord = () => {
          h.readRecord = () => h.records.read();
          return recordHeld();
        };

        expect(await h.session.deviceRefused(code, DEVICE_ID)).toMatchObject({
          state: { kind: REFUSED[code] },
          refusal: "stands",
        });
        expect(h.timers).toEqual([]);
      },
    );

    test.each(CODES)("%s never applies to a new device", async (code) => {
      for (const finished of [false, true]) {
        nextFolder();
        const h = await refusedWhileHeld(code);
        h.session.signInStarted();
        await idle();
        await h.keyStore.delete();
        const key = await h.keyStore.create({ kind: "system" });
        await h.records.write({
          ...deviceRecord(key.publicKey),
          deviceId: OTHER_DEVICE_ID,
        });
        if (finished) {
          await h.session.signInFinished({ kind: "signed_in" });
        }
        await readableAgain(h);

        expect(kinds(h)).toEqual(["signed_in"]);
        expect(h.session.state()).toMatchObject({
          account: { deviceId: OTHER_DEVICE_ID },
        });
        expect(heldKeys(h)?.current).toBe(key.publicKey);
      }
    });

    test.each(CODES)(
      "%s never applies after a sign-in of the same device succeeded",
      async (code) => {
        const h = await refusedWhileHeld(code);
        h.session.signInStarted();
        await idle();
        const keys = await h.keyStore.replace();
        await h.records.write(deviceRecord(keys.current.publicKey));
        await h.keyStore.confirmReplacement();
        await h.session.signInFinished({ kind: "signed_in" });

        await readableAgain(h);

        expect(kinds(h)).toEqual(["signed_in"]);
        expect(heldKeys(h)?.current).toBe(keys.current.publicKey);
      },
    );

    test.each(["sign_in_required", "auth_failed"] as const)(
      "%s does not apply once a sign-in stored a new key, also when its record was not saved",
      async (code) => {
        const h = await refusedWhileHeld(code);
        h.session.signInStarted();
        await idle();
        const keys = await h.keyStore.replace();
        h.api.publicKey = keys.current.publicKey;
        await h.session.signInFinished({ kind: "failed" });

        await readableAgain(h);

        expect(kinds(h)).toEqual(["signed_in"]);
        expect((await h.session.authenticate()).ok).toBe(true);
        expect(await recordKey(h)).toBe(keys.current.publicKey);
      },
    );

    test("a refusal does not come back after a token, a sign-out, a removal, or a forgotten account", async () => {
      const ways: [Code, string, (h: Harness) => Promise<unknown>][] = [
        ["sign_in_required", "signed_in", (h) => h.session.authenticate()],
        ["sign_in_required", "signed_in", (h) => h.session.refresh()],
        ["sign_in_required", "signed_out", (h) => h.session.signOut()],
        ["device_revoked", "signed_out", (h) => h.session.signOut()],
        ["sign_in_required", "removal_pending", (h) => removeOffline(h)],
        ["device_revoked", "removal_pending", (h) => removeOffline(h)],
        [
          "device_revoked",
          "no_device",
          async (h) => {
            await h.records.delete();
            await h.keyStore.delete();
            await h.session.refresh();
          },
        ],
      ];
      for (const [code, kind, act] of ways) {
        nextFolder();
        const h = await refusedWhileHeld(code);
        h.readRecord = () => h.records.read();
        await act(h);
        await h.session.readRecordAgain();

        expect(kinds(h).at(-1), `${code} ${kind}`).toBe(kind);
        expect(kinds(h), `${code} ${kind}`).not.toContain(REFUSED[code]);
        expect(h.timers).toEqual([]);
      }
    });

    test("refresh does not forget a revocation", async () => {
      const h = await refusedWhileHeld("device_revoked");
      await h.session.refresh();
      await readableAgain(h);

      expect(kinds(h)).toEqual(["revoked"]);
    });

    test.each(CODES)(
      "%s waits as unavailable while the record never becomes readable, and changes nothing on the disk",
      async (code) => {
        const h = await refusedWhileHeld(code);
        for (let read = 0; read < 12; read += 1) {
          await nextTry(h);
        }

        expect(h.states).toEqual([]);
        expect(h.session.state().kind).toBe("unavailable");
        expect(h.calls).toEqual([]);
        expect(await keyFiles()).toEqual([
          CURRENT_KEY_FILE,
          DEVICE_RECORD_FILE,
        ]);

        // A record that turns out corrupt ends the refusal with the reads.
        h.readRecord = () => Promise.resolve({ kind: "corrupt" });
        await nextTry(h);
        h.readRecord = () => h.records.read();
        expect((await h.session.refresh()).kind).toBe("signed_in");
      },
    );

    test("a revocation applies also while the new key of a renewal is not confirmed", async () => {
      const h = harness();
      await existingDevice(h);
      await h.session.signWebSocketChallenge(challengeFrame());
      h.session.signInStarted();
      await h.keyStore.replace();
      h.readRecord = recordHeld;
      expect(
        (await h.session.deviceRefused("device_revoked", DEVICE_ID)).state.kind,
      ).toBe("unavailable");

      await readableAgain(h);

      expect(h.session.state()).toEqual({ kind: "revoked" });
      expect(await keyFiles()).toEqual([]);
    });

    test("a read during which a sign-in stores a new key applies no refusal", async () => {
      for (const code of CODES) {
        nextFolder();
        let onMarkerRead: () => Promise<unknown> = async () => undefined;
        const h: Harness = harness(undefined, {
          signOutMarkers: {
            read: async () => {
              await onMarkerRead();
              return h.markers.read();
            },
            write: (marker) => h.markers.write(marker),
            delete: () => h.markers.delete(),
          },
        });
        await existingDevice(h);
        await h.session.signWebSocketChallenge(challengeFrame());
        h.readRecord = recordHeld;
        await h.session.deviceRefused(code, DEVICE_ID);
        h.states.length = 0;
        // The read has the earlier record and key by now.
        onMarkerRead = async () => {
          onMarkerRead = async () => undefined;
          await h.keyStore.delete();
          await h.keyStore.create({ kind: "system" });
        };
        h.readRecord = () => h.records.read();
        await nextTry(h);

        await eventually(() =>
          expect(h.session.state().kind, code).toBe("signed_in"),
        );
        expect(kinds(h), code).toEqual(["signed_in"]);
        expect(heldKeys(h), code).not.toBeNull();
      }
    });

    test("a refusal about a key that was replaced before is over, so that the connection starts again", async () => {
      const h = harness();
      await existingDevice(h);
      await h.session.signWebSocketChallenge(challengeFrame());
      const keys = await h.keyStore.replace();
      await h.records.write(deviceRecord(keys.current.publicKey));
      await h.keyStore.confirmReplacement();
      await h.session.signInFinished({ kind: "signed_in" });
      h.readRecord = () => {
        h.readRecord = () => h.records.read();
        return recordHeld();
      };

      expect(
        await h.session.deviceRefused("sign_in_required", DEVICE_ID),
      ).toMatchObject({ state: { kind: "signed_in" }, refusal: "ended" });
    });

    test("a late revocation of a removed device whose files are held leaves it removed", async () => {
      const h = harness(undefined, {}, (store) => ({
        ...store,
        delete: () => Promise.reject(new Error("held")),
      }));
      await existingDevice(h);
      expect((await h.session.removeDevice()).ok).toBe(true);
      h.readRecord = recordHeld;
      await h.session.deviceRefused("device_revoked", DEVICE_ID);
      h.readRecord = () => h.records.read();

      expect((await h.session.refresh()).kind).toBe("removed");
    });

    test("a refusal for another device leaves the device signed in", async () => {
      const h = harness();
      await existingDevice(h);
      await h.session.signWebSocketChallenge(challengeFrame());
      h.readRecord = recordHeld;
      await h.session.deviceRefused("device_revoked", OTHER_DEVICE_ID);

      await readableAgain(h);

      expect(h.session.state().kind).toBe("signed_in");
      expect(await keyFiles()).toEqual([CURRENT_KEY_FILE, DEVICE_RECORD_FILE]);
    });
  });

  test("close ends the wait, and a read on its way starts no other", async () => {
    const h = harness();
    await unreadRecord(h);
    expect(h.timers).toHaveLength(1);
    let fail: (error: Error) => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      h.readRecord = () => {
        resolve();
        return new Promise((_resolve, reject) => {
          fail = reject;
        });
      };
    });
    const again = h.session.readRecordAgain();
    await started;

    h.session.close();
    expect(h.timers).toEqual([]);

    fail(fileError("EBUSY", "open", DEVICE_RECORD_FILE));
    await again;
    expect(h.session.state().kind).toBe("unavailable");
    expect(h.timers).toEqual([]);
  });

  test("no message names the file", async () => {
    const h = harness();
    await unreadRecord(h);
    await nextTry(h);

    expect(h.errors.join("\n")).not.toContain(DEVICE_RECORD_FILE);
  });
});

const REVOKE_PATH = `/devices/${DEVICE_ID}/revoke`;

/** Removes the device while the API cannot be reached for it. */
async function removeOffline(h: Harness): Promise<void> {
  h.api.intercept = (request) =>
    request.path === REVOKE_PATH
      ? Promise.reject(new TypeError("offline"))
      : undefined;
  expect(await h.session.removeDevice()).toEqual({
    ok: true,
    value: "pending",
  });
  h.api.intercept = null;
}

/** A signed-in device whose removal waits. */
async function removalWaits(): Promise<Harness> {
  const h = harness();
  await existingDevice(h);
  await removeOffline(h);
  return h;
}

describe("session notes that cannot be read or saved for a moment", () => {
  const UNREAD = { ok: false, reason: "record_unreadable" };

  /** Another program holds the file. */
  function notesHeld(): Promise<SessionNotesRead> {
    return Promise.reject(fileError("EBUSY", "open", SESSION_NOTES_FILE));
  }

  /** A restart at which the notes cannot be read. */
  async function restartUnread(h: Harness): Promise<Harness> {
    const next = harness(h.api);
    next.readNotes = notesHeld;
    await next.keyStore.load();
    await next.session.refresh();
    return next;
  }

  test("a removal that waits is not forgotten: until the notes are read, the device is unavailable and nothing uses its key", async () => {
    const h = await restartUnread(await removalWaits());
    const sent = h.api.requests.length;

    expect(h.session.state()).toEqual({
      kind: "unavailable",
      reason: "record_unreadable",
      notes: "unreadable",
    });
    expect(await h.session.authenticate()).toEqual(UNREAD);
    expect(await h.session.listDevices()).toEqual(UNREAD);
    expect(await h.session.signWebSocketChallenge(challengeFrame())).toEqual(
      UNREAD,
    );
    // An action of the person says so too, and leaves nothing half done.
    expect(await h.session.removalAsksApi()).toBe(false);
    expect(await h.session.removeDevice()).toEqual(UNREAD);
    expect(await h.session.signOut()).toEqual(UNREAD);
    expect((await h.markers.read()).kind).toBe("none");

    expect(await nextTry(h)).toBe(RECORD_RETRY_BASE_MS);
    expect(h.session.state().kind).toBe("unavailable");

    h.readNotes = () => h.notes.read();
    expect(await nextTry(h)).toBe(2 * RECORD_RETRY_BASE_MS);
    expect(h.session.state().kind).toBe("removal_pending");
    expect(h.timers).toEqual([]);
    expect(h.api.requests).toHaveLength(sent);

    expect(await h.session.removeDevice()).toEqual({
      ok: true,
      value: "removed",
    });
    expect(await keyFiles()).toEqual([]);
  });

  test("a sign-in while the notes cannot be read ends the removal for good, also at a later start", async () => {
    const h = await restartUnread(await removalWaits());
    const sent = count(h, "POST", REVOKE_PATH);

    h.session.signInStarted();
    const state = await h.session.signInFinished({ kind: "signed_in" });

    expect(state.kind).toBe("signed_in");
    expect(h.timers).toEqual([]);
    expect(await notesFile()).toBeNull();
    expect((await restart(h)).session.state().kind).toBe("signed_in");
    expect(count(h, "POST", REVOKE_PATH)).toBe(sent);
  });

  /**
   * A device that signed in again while its notes could not be read, and
   * whose earlier notes cannot be replaced, with the removal in them.
   */
  async function signedInWithOldNotes(): Promise<Harness> {
    const h = await restartUnread(await removalWaits());
    h.failNotesWrites = true;
    h.session.signInStarted();
    await h.session.signInFinished({ kind: "signed_in" });
    return h;
  }

  const NOT_REPLACED = {
    kind: "unavailable",
    reason: "record_unreadable",
    notes: "not_replaced",
  };

  test("after a sign-in that started while the notes could not be read, the device is used only once the earlier notes are replaced", async () => {
    const h = await signedInWithOldNotes();
    const sent = h.api.requests.length;

    // The removal still lies there, and the next start would read it.
    expect(await notesFile()).toMatchObject({
      removal: { deviceId: DEVICE_ID },
    });
    expect(h.session.state()).toEqual(NOT_REPLACED);
    expect(await h.session.authenticate()).toEqual(UNREAD);
    expect(await h.session.signWebSocketChallenge(challengeFrame())).toEqual(
      UNREAD,
    );
    expect(await nextTry(h)).toBe(RECORD_RETRY_BASE_MS);
    expect(h.session.state()).toEqual(NOT_REPLACED);
    // A file that can be read again meanwhile brings no removal back.
    h.readNotes = () => h.notes.read();
    await h.session.refresh();
    expect(h.session.state()).toEqual(NOT_REPLACED);

    h.failNotesWrites = false;
    expect(await nextTry(h)).toBe(2 * RECORD_RETRY_BASE_MS);

    expect(h.session.state().kind).toBe("signed_in");
    expect(h.timers).toEqual([]);
    expect(await notesFile()).toBeNull();
    expect(h.api.requests).toHaveLength(sent);
    expect((await restart(h)).session.state().kind).toBe("signed_in");
    expect(count(h, "POST", REVOKE_PATH)).toBe(1);
  });

  test("nothing uses the device either while the end of the earlier notes is still being written", async () => {
    for (const fails of [true, false]) {
      nextFolder();
      const h = await restartUnread(await removalWaits());
      const sent = h.api.requests.length;
      h.session.signInStarted();
      await idle();
      let endWrite: () => void = () => undefined;
      h.notesWriteHeld = new Promise((resolve) => {
        endWrite = resolve;
      });
      h.failNotesWrites = fails;
      const published = h.states.length;

      const finished = h.session.signInFinished({ kind: "signed_in" });
      // The read that still waits runs during the write, and finds the
      // removal that the file still holds.
      await nextTry(h);

      expect(h.session.state().kind).toBe("unavailable");
      expect(await h.session.signWebSocketChallenge(challengeFrame())).toEqual(
        UNREAD,
      );
      expect(await h.session.authenticate()).toEqual(UNREAD);
      expect(h.api.requests).toHaveLength(sent);

      endWrite();
      const state = await finished;
      await idle();
      const kinds = h.states.slice(published).map(({ kind }) => kind);
      if (fails) {
        expect(state).toEqual(NOT_REPLACED);
        expect(kinds).not.toContain("signed_in");
      } else {
        expect(state.kind).toBe("signed_in");
        expect(h.session.state().kind).toBe("signed_in");
        expect(await notesFile()).toBeNull();
      }
    }
  });

  test("the same holds when the notes were read only after that sign-in started", async () => {
    const h = await restartUnread(await removalWaits());
    h.failNotesWrites = true;
    h.readNotes = () => h.notes.read();
    h.session.signInStarted();
    await idle();
    expect(h.session.state().kind).toBe("removal_pending");

    await h.session.signInFinished({ kind: "signed_in" });

    expect(h.session.state()).toEqual(NOT_REPLACED);
    h.failNotesWrites = false;
    await nextTry(h);
    expect(h.session.state().kind).toBe("signed_in");
  });

  test("another sign-in, cancelled or not, does not end the wait for the earlier notes", async () => {
    const h = await signedInWithOldNotes();

    for (const kind of ["cancelled", "signed_in"]) {
      h.session.signInStarted();
      await h.session.signInFinished({ kind });
      expect(h.session.state(), kind).toEqual(NOT_REPLACED);
    }

    h.failNotesWrites = false;
    await nextTry(h);
    expect(h.session.state().kind).toBe("signed_in");
  });

  test("the quit replaces the earlier notes once more at once, and the device goes on at the next start", async () => {
    const h = await signedInWithOldNotes();
    h.failNotesWrites = false;

    h.session.close();
    await idle();

    expect(h.timers).toEqual([]);
    expect(await notesFile()).toBeNull();
    // The application ends: nothing connects any more.
    expect(h.session.state()).toEqual(NOT_REPLACED);
    expect((await restart(h)).session.state().kind).toBe("signed_in");
  });

  test("a device that is registered after This is not me does not wait for the notes of the earlier one", async () => {
    const h = await signedInWithOldNotes();
    await h.records.delete();
    await h.keyStore.delete();
    expect((await h.session.refresh()).kind).toBe("no_device");

    h.session.signInStarted();
    const key = await h.keyStore.create({ kind: "system" });
    await h.records.write({
      ...deviceRecord(key.publicKey),
      deviceId: OTHER_DEVICE_ID,
    });
    const state = await h.session.signInFinished({ kind: "signed_in" });

    expect(state.kind).toBe("signed_in");
  });

  test("a removal that a sign-in ended does not come back at a later start when the first writes of the notes fail", async () => {
    const h = await removalWaits();
    const sent = count(h, "POST", REVOKE_PATH);

    h.failNotesWrites = true;
    const state = await h.session.signInFinished({ kind: "signed_in" });
    expect(state.kind).toBe("signed_in");
    expect(await notesFile()).toMatchObject({
      removal: { deviceId: DEVICE_ID },
    });

    expect(await nextTry(h)).toBe(RECORD_RETRY_BASE_MS);
    expect(await nextTry(h)).toBe(2 * RECORD_RETRY_BASE_MS);
    h.failNotesWrites = false;
    expect(await nextTry(h)).toBe(4 * RECORD_RETRY_BASE_MS);

    expect(h.timers).toEqual([]);
    expect(await notesFile()).toBeNull();
    expect(h.session.state().kind).toBe("signed_in");
    expect((await restart(h)).session.state().kind).toBe("signed_in");
    expect(count(h, "POST", REVOKE_PATH)).toBe(sent);
  });

  test("after a write of the notes that succeeded, the next one that fails is tried again after the first wait", async () => {
    const h = await removalWaits();
    h.failNotesWrites = true;
    await h.session.signInFinished({ kind: "signed_in" });
    await nextTry(h);
    h.failNotesWrites = false;
    expect(await nextTry(h)).toBe(2 * RECORD_RETRY_BASE_MS);
    expect(await notesFile()).toBeNull();

    h.failNotesWrites = true;
    await removeOffline(h);
    expect(await nextTry(h)).toBe(RECORD_RETRY_BASE_MS);
  });

  test("a later change of the notes takes the place of the write that waits", async () => {
    const h = await removalWaits();
    h.failNotesWrites = true;
    await h.session.signInFinished({ kind: "signed_in" });
    expect(h.timers).toHaveLength(1);

    h.failNotesWrites = false;
    await removeOffline(h);

    expect(h.timers).toEqual([]);
    expect(await notesFile()).toMatchObject({
      removal: { deviceId: DEVICE_ID },
    });
  });

  test("the quit writes notes that wait once more at once, and starts no other wait", async () => {
    for (const fails of [false, true]) {
      nextFolder();
      const h = await removalWaits();
      h.failNotesWrites = true;
      await h.session.signInFinished({ kind: "signed_in" });
      expect(h.timers).toHaveLength(1);

      h.failNotesWrites = fails;
      h.session.close();
      await idle();

      expect(h.timers).toEqual([]);
      expect((await notesFile()) === null).toBe(!fails);
    }
  });

  test("the grace period of an uncertain sign-in keeps its end across a start whose first read of the notes fails", async () => {
    const h = harness();
    await pendingReplacement(h, { inGrace: true });
    const end = await h.session.replacementGraceEnd();
    expect(end).not.toBeNull();
    advance(REPLACEMENT_GRACE_MS / 2);

    const next = await restartUnread(h);
    // Neither key is tried or given up before the notes are known.
    expect(await next.session.authenticate()).toEqual(UNREAD);
    expect(await next.session.replacementGraceEnd()).toBeNull();
    expect(h.api.requests).toEqual([]);

    next.readNotes = () => next.notes.read();
    await nextTry(next);
    expect(await next.session.replacementGraceEnd()).toBe(end);
    expect(await keyFiles()).toEqual([
      CURRENT_KEY_FILE,
      PREVIOUS_KEY_FILE,
      DEVICE_RECORD_FILE,
    ]);
  });

  test("a signed-out device still says so while the notes cannot be read", async () => {
    const h = harness();
    await existingDevice(h);
    await h.session.signOut();

    const next = await restartUnread(h);
    expect(next.session.state()).toEqual({
      kind: "unavailable",
      reason: "record_unreadable",
      notes: "unreadable",
      signedOut: true,
    });

    next.readNotes = () => next.notes.read();
    await nextTry(next);
    expect(next.session.state().kind).toBe("signed_out");
  });

  test("without a device, or with a key that is not loaded, notes that cannot be read change nothing", async () => {
    const none = await restartUnread(harness());
    expect(none.session.state()).toEqual({ kind: "no_device" });
    expect(none.timers).toEqual([]);

    const locked = harness((await removalWaits()).api);
    locked.readNotes = notesHeld;
    await locked.session.refresh();
    expect(locked.session.state().kind).toBe("key_not_loaded");
    expect(await locked.session.listDevices()).toEqual({
      ok: false,
      reason: "key_not_loaded",
    });
    expect(await notesFile()).toMatchObject({
      removal: { deviceId: DEVICE_ID },
    });
  });

  test.each([
    ["corrupt", "{"],
    [
      "from a newer version",
      JSON.stringify({ version: 3, removal: { deviceId: DEVICE_ID } }),
    ],
  ])(
    "a notes file that is %s is not used and stays until a sign-in ends its notes",
    async (_name, text) => {
      const h = harness();
      await existingDevice(h);
      await writeText(SESSION_NOTES_FILE, text);

      const next = await restart(h);
      expect(next.session.state().kind).toBe("signed_in");
      expect(next.timers).toEqual([]);
      next.session.close();
      await idle();
      expect(await readText(SESSION_NOTES_FILE)).toBe(text);

      await next.session.signInFinished({ kind: "signed_in" });
      await expect(readText(SESSION_NOTES_FILE)).rejects.toThrow("ENOENT");
    },
  );
});

describe("sign-out", () => {
  test("reports to the API with the valid token, drops it, keeps the key, and does not use it again", async () => {
    const h = harness();
    await existingDevice(h);
    await h.session.listDevices();
    const token = h.api.issued[0];

    const result = await h.session.signOut();

    expect(result).toEqual({ ok: true, value: "reported" });
    expect(h.api.signedOut).toBe(true);
    const signOut = h.api.requests.find((r) => r.path === "/auth/sign-out");
    expect(signOut?.method).toBe("POST");
    expect(signOut?.authorization).toBe(`Bearer ${token}`);
    expect(mints(h)).toBe(1);
    expect(h.session.state()).toMatchObject({
      kind: "signed_out",
      reportPending: false,
    });
    expect(await keyFiles()).toEqual([CURRENT_KEY_FILE, DEVICE_RECORD_FILE]);

    const before = h.api.requests.length;
    expect(await h.session.listDevices()).toEqual({
      ok: false,
      reason: "signed_out",
    });
    expect(await h.session.authenticate()).toEqual({
      ok: false,
      reason: "signed_out",
    });
    expect(await h.session.signWebSocketChallenge(challengeFrame())).toEqual({
      ok: false,
      reason: "signed_out",
    });
    expect(await h.session.removeDevice()).toEqual({
      ok: false,
      reason: "signed_out",
    });
    expect(h.api.requests).toHaveLength(before);
  });

  test("without a valid token the sign-out mints one that is used only for the report", async () => {
    const h = harness();
    await existingDevice(h);

    expect(await h.session.signOut()).toEqual({ ok: true, value: "reported" });
    expect(h.api.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "POST /auth/challenge",
      "POST /auth/access-token",
      "POST /auth/sign-out",
    ]);
  });

  async function offlineSignOut(): Promise<void> {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    api.intercept = () => Promise.reject(new TypeError("offline"));

    expect(await h.session.signOut()).toEqual({ ok: true, value: "pending" });
    expect(h.session.state()).toMatchObject({
      kind: "signed_out",
      reportPending: true,
    });
    expect(api.signedOut).toBe(false);
    expect(await h.session.reportSignOut()).toMatchObject({
      ok: false,
      reason: "no_answer",
    });

    const next = await restart(h);
    expect(next.session.state()).toMatchObject({
      kind: "signed_out",
      reportPending: true,
    });
    const before = api.requests.length;
    expect(await next.session.listDevices()).toEqual({
      ok: false,
      reason: "signed_out",
    });
    expect(api.requests).toHaveLength(before);

    api.intercept = null;
    expect(await next.session.reportSignOut()).toEqual({
      ok: true,
      value: "reported",
    });
    expect(api.signedOut).toBe(true);
    expect(next.session.state()).toMatchObject({
      kind: "signed_out",
      reportPending: false,
    });
    const marker = JSON.parse(await readText(SIGN_OUT_MARKER_FILE)) as {
      reported: boolean;
    };
    expect(marker.reported).toBe(true);

    // Reported: the key is used for nothing, also after another restart.
    const later = await restart(next);
    const count = api.requests.length;
    expect(await later.session.reportSignOut()).toEqual({
      ok: true,
      value: "reported",
    });
    expect(await later.session.authenticate()).toEqual({
      ok: false,
      reason: "signed_out",
    });
    expect(api.requests).toHaveLength(count);
  }

  test(
    "a sign-out while offline holds on the device, survives a restart, and is reported when online",
    offlineSignOut,
  );

  describe("on the real file system", REAL_FILE_SYSTEM_TEST, () => {
    onRealFileSystem();

    test(
      "a sign-out while offline holds on the device, survives a restart, and is reported when online",
      offlineSignOut,
    );
  });

  test("a report answered by sign_in_required counts as reported", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    api.intercept = () => Promise.reject(new TypeError("offline"));
    await h.session.signOut();
    api.intercept = null;
    // The API requires a sign-in already, for example after 30 days.
    api.deviceState = "sign_in_required";

    expect(await h.session.reportSignOut()).toEqual({
      ok: true,
      value: "reported",
    });
    expect(h.session.state()).toMatchObject({
      kind: "signed_out",
      reportPending: false,
    });
    expect(count(h, "POST", "/auth/sign-out")).toBe(0);
  });

  test("a report whose token ends at once gets one new token", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    api.intercept = () => Promise.reject(new TypeError("offline"));
    await h.session.signOut();
    let refusedOnce = false;
    api.intercept = (request) => {
      if (request.path === "/auth/sign-out" && !refusedOnce) {
        refusedOnce = true;
        return Promise.resolve(errorAnswer("unauthorized"));
      }
      return undefined;
    };

    expect(await h.session.reportSignOut()).toEqual({
      ok: true,
      value: "reported",
    });
    expect(count(h, "POST", "/auth/sign-out")).toBe(2);
  });

  test("the next GitHub sign-in ends the sign-out", async () => {
    const h = harness();
    await existingDevice(h);
    await h.session.signOut();
    h.session.signInStarted();
    // What the sign-in flow does on a `200`: replace the key, write the
    // record with the new key, then confirm.
    const keys = await h.keyStore.replace();
    await h.records.write(deviceRecord(keys.current.publicKey));
    await h.keyStore.confirmReplacement();
    h.api.publicKey = keys.current.publicKey;
    h.api.signedOut = false;

    const state = await h.session.signInFinished({ kind: "signed_in" });

    expect(state.kind).toBe("signed_in");
    expect((await h.session.listDevices()).ok).toBe(true);
    await expect(readText(SIGN_OUT_MARKER_FILE)).rejects.toThrow();
  });

  test("a marker that names none of the keys has ended, also without signInFinished", async () => {
    const h = harness();
    await existingDevice(h);
    await h.session.signOut();
    // A sign-in replaced the key, and the application stopped before the
    // account service learned it.
    const keys = await h.keyStore.replace();
    await h.records.write(deviceRecord(keys.current.publicKey));
    await h.keyStore.confirmReplacement();
    h.api.publicKey = keys.current.publicKey;
    h.api.signedOut = false;

    expect((await h.session.refresh()).kind).toBe("signed_in");
    expect((await h.session.listDevices()).ok).toBe(true);
  });

  describe("while the file of the previous key cannot be deleted", () => {
    /** Whether another program holds the file of the previous key. */
    let held = true;

    beforeEach(() => {
      held = true;
      fileSystem = {
        ...memory,
        unlink: (file) =>
          held && path.basename(file) === PREVIOUS_KEY_FILE
            ? Promise.reject(fileError("EBUSY", "unlink", file))
            : memory.unlink(file),
      };
    });

    /**
     * What the sign-in flow does on a `200`: it replaces the key, writes the
     * record with the new key, and confirms, which fails here.
     */
    async function signInAgain(h: Harness): Promise<string> {
      h.session.signInStarted();
      const keys = await h.keyStore.replace();
      h.api.publicKey = keys.current.publicKey;
      h.api.signedOut = false;
      await h.records.write(deviceRecord(keys.current.publicKey));
      await expect(h.keyStore.confirmReplacement()).rejects.toThrow("EBUSY");
      return keys.current.publicKey;
    }

    test("the next GitHub sign-in still ends the sign-out, and a sign-out after it holds", async () => {
      const h = harness();
      const previous = await existingDevice(h);
      await h.session.signOut();
      const current = await signInAgain(h);

      const state = await h.session.signInFinished({ kind: "signed_in" });

      expect(state.kind).toBe("signed_in");
      expect(heldKeys(h)).toEqual({ current, previous });
      expect(await h.markers.read()).toEqual({ kind: "none" });
      expect((await h.session.listDevices()).ok).toBe(true);

      expect(await h.session.signOut()).toEqual({
        ok: true,
        value: "reported",
      });
      expect(h.session.state().kind).toBe("signed_out");
      expect((await restart(h)).session.state().kind).toBe("signed_out");

      // The next read deletes the previous key, and the sign-out stays.
      held = false;
      expect((await h.session.refresh()).kind).toBe("signed_out");
      expect(heldKeys(h)).toEqual({ current, previous: null });
      expect((await restart(h)).session.state().kind).toBe("signed_out");
    });

    test("a stop before the outcome of the sign-in was recorded ends the sign-out too", async () => {
      const h = harness();
      await existingDevice(h);
      await h.session.signOut();
      await signInAgain(h);

      expect((await restart(h)).session.state().kind).toBe("signed_in");
    });

    test("the WebSocket challenge is signed with the new key as soon as the record names it, also after a restart", async () => {
      const h = harness();
      const previous = await existingDevice(h);
      const expectSignedBy = async (
        session: DeviceSession,
        publicKey: string,
      ): Promise<void> => {
        const challenge = challengeFrame();
        const signed = await session.signWebSocketChallenge(challenge);
        if (!signed.ok) {
          throw new Error(signed.reason);
        }
        expect(
          verifies(
            publicKey,
            {
              purpose: "ws",
              audience: API_ORIGIN,
              nonce: challenge.nonce,
              deviceId: DEVICE_ID,
              connectionId: challenge.connectionId,
            },
            signed.value.signature,
          ),
        ).toBe(true);
      };

      const current = await signInAgain(h);
      // The server took the new key, and closed the connection of the
      // previous one; the outcome of the sign-in is not recorded yet.
      await expectSignedBy(h.session, current);
      await h.session.signInFinished({ kind: "signed_in" });
      await expectSignedBy(h.session, current);
      const restarted = await restart(h);
      await expectSignedBy(restarted.session, current);

      expect(heldKeys(restarted)).toEqual({ current, previous });
      expect(h.api.requests).toEqual([]);
    });

    test("a sign-out made while the sign-in ran holds after it, also across a restart", async () => {
      const h = harness();
      await existingDevice(h);
      h.api.intercept = () => Promise.reject(new TypeError("offline"));
      h.session.signInStarted();
      const keys = await h.keyStore.replace();
      await h.session.signOut();
      await h.records.write(deviceRecord(keys.current.publicKey));
      await expect(h.keyStore.confirmReplacement()).rejects.toThrow("EBUSY");

      expect((await h.session.signInFinished({ kind: "signed_in" })).kind).toBe(
        "signed_out",
      );
      expect((await restart(h)).session.state().kind).toBe("signed_out");
    });

    test("a sign-in that did not finish leaves the device signed out, also across a restart", async () => {
      const h = harness();
      const previous = await existingDevice(h);
      await h.session.signOut();
      h.session.signInStarted();
      const keys = await h.keyStore.replace();
      expect(await recordKey(h)).toBe(previous);

      // A stop before any answer, and an outcome that proves nothing.
      expect((await restart(h)).session.state().kind).toBe("signed_out");
      const noAnswer: SignInOutcome = { kind: "failed", reason: "no_answer" };
      expect((await h.session.signInFinished(noAnswer)).kind).toBe(
        "signed_out",
      );
      expect(heldKeys(h)).toEqual({
        current: keys.current.publicKey,
        previous,
      });
      expect((await h.markers.read()).kind).toBe("marker");
    });
  });

  test("a sign-in after a sign-out that got no answer: a new key that authenticates ends the sign-out", async () => {
    const h = harness();
    await existingDevice(h);
    await h.session.signOut();
    // The sign-in replaced the key; its answer was lost, but the API
    // committed the new key.
    const keys = await h.keyStore.replace();
    h.api.publicKey = keys.current.publicKey;
    h.api.signedOut = false;
    await h.session.refresh();
    expect(h.session.state().kind).toBe("signed_out");

    expect((await h.session.authenticate()).ok).toBe(true);

    expect(heldKeys(h)).toEqual({
      current: keys.current.publicKey,
      previous: null,
    });
    expect(await recordKey(h)).toBe(keys.current.publicKey);
    expect(h.session.state().kind).toBe("signed_in");
  });

  test("a sign-in after a sign-out that did not commit: the previous key resolves it and the device stays signed out", async () => {
    const h = harness();
    const previous = await existingDevice(h);
    await h.session.signOut();
    // The sign-in replaced the key, and the API did not commit it; its
    // grace period has ended.
    const keys = await h.keyStore.replace();
    await h.session.refresh();
    advance(REPLACEMENT_GRACE_MS);

    expect(await h.session.authenticate()).toEqual({
      ok: false,
      reason: "refused",
      code: "sign_in_required",
    });

    expect(heldKeys(h)).toEqual({ current: previous, previous: null });
    expect(h.session.state()).toMatchObject({
      kind: "signed_out",
      reportPending: false,
    });
    // The new key was tried first.
    expect(
      signerOf(h.api, tokenRequests(h.api).at(-2), [keys.current.publicKey]),
    ).toBe(keys.current.publicKey);
  });

  test("a sign-out that was never reported is reported with the token of a resolved replacement", async () => {
    const api = fakeApi();
    const h = harness(api);
    const previous = await existingDevice(h);
    api.intercept = () => Promise.reject(new TypeError("offline"));
    await h.session.signOut();
    api.intercept = null;
    await h.keyStore.replace();
    await h.session.refresh();
    advance(REPLACEMENT_GRACE_MS);

    expect(await h.session.authenticate()).toEqual({
      ok: false,
      reason: "signed_out",
    });

    expect(api.signedOut).toBe(true);
    expect(heldKeys(h)).toEqual({ current: previous, previous: null });
    expect(h.session.state()).toMatchObject({
      kind: "signed_out",
      reportPending: false,
    });
    expect(count(h, "GET", "/devices")).toBe(0);
  });

  test("a corrupt marker keeps the device signed out until a sign-in", async () => {
    const h = harness();
    await existingDevice(h);
    await writeText(SIGN_OUT_MARKER_FILE, "{not json");

    expect((await h.session.refresh()).kind).toBe("signed_out");
    expect(await h.session.listDevices()).toEqual({
      ok: false,
      reason: "signed_out",
    });

    expect((await h.session.signInFinished({ kind: "signed_in" })).kind).toBe(
      "signed_in",
    );
  });

  test("a marker that cannot be read keeps the device signed out", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    api.intercept = () => Promise.reject(new TypeError("offline"));
    expect(await h.session.signOut()).toEqual({ ok: true, value: "pending" });
    api.intercept = null;

    // The next start, while another program holds the file of the marker.
    const next = harness(api, {
      signOutMarkers: {
        ...h.markers,
        read: () => Promise.reject(new Error("EBUSY")),
      },
    });
    await next.keyStore.load();

    expect((await next.session.refresh()).kind).toBe("signed_out");
    expect(await next.session.listDevices()).toEqual({
      ok: false,
      reason: "signed_out",
    });
    expect(count(next, "GET", "/devices")).toBe(0);
  });

  test("a marker that cannot be written still holds until the application quits", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    const failing = harness(api, {
      signOutMarkers: {
        read: () => h.markers.read(),
        write: () => Promise.reject(new Error("disk full")),
        delete: () => h.markers.delete(),
      },
    });
    await failing.keyStore.load();
    await failing.session.refresh();
    api.intercept = () => Promise.reject(new TypeError("offline"));

    expect(await failing.session.signOut()).toEqual({
      ok: true,
      value: "not_saved",
    });
    expect(failing.session.state().kind).toBe("signed_out");
    expect(failing.errors).toContain(
      "The sign-out could not be saved; it holds until the application quits.",
    );
    expect(await failing.session.listDevices()).toEqual({
      ok: false,
      reason: "signed_out",
    });
  });

  /** The markers of `h`, whose writes wait until `write` is called. */
  function heldMarkerWrite(h: Harness): {
    readonly store: SignOutMarkerStore;
    readonly writing: () => boolean;
    readonly write: () => void;
  } {
    let writing = false;
    let write: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      write = resolve;
    });
    return {
      store: {
        ...h.markers,
        write: async (marker) => {
          writing = true;
          await gate;
          await h.markers.write(marker);
        },
      },
      writing: () => writing,
      write: () => write(),
    };
  }

  /** A signed-in device whose first `failures` writes of the marker fail. */
  async function failingMarkerWrites(failures: number): Promise<Harness> {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    let writes = 0;
    const failing = harness(api, {
      signOutMarkers: {
        read: () => h.markers.read(),
        write: (marker) => {
          writes += 1;
          return writes <= failures
            ? Promise.reject(new Error("disk full"))
            : h.markers.write(marker);
        },
        delete: () => h.markers.delete(),
      },
    });
    await failing.keyStore.load();
    await failing.session.refresh();
    return failing;
  }

  test("a sign-out that the API confirmed but that is not on the disk is not called saved", async () => {
    const h = await failingMarkerWrites(Number.POSITIVE_INFINITY);

    expect(await h.session.signOut()).toEqual({ ok: true, value: "not_saved" });

    // Shares the report of the sign-out, which still runs.
    expect(await h.session.reportSignOut()).toEqual({
      ok: true,
      value: "reported",
    });
    expect(count(h, "POST", "/auth/sign-out")).toBe(1);
    expect(h.api.signedOut).toBe(true);
    expect(h.session.state().kind).toBe("signed_out");
    expect(await h.markers.read()).toEqual({ kind: "none" });
  });

  test.each([
    ["online", "reported"],
    ["offline", "pending"],
  ] as const)(
    "a marker whose first write fails is written again at once, %s",
    async (network, value) => {
      const h = await failingMarkerWrites(1);
      if (network === "offline") {
        h.api.intercept = () => Promise.reject(new TypeError("offline"));
      }

      expect(await h.session.signOut()).toEqual({ ok: true, value });

      expect(await h.markers.read()).toMatchObject({
        kind: "marker",
        marker: { reported: value === "reported" },
      });
      expect((await restart(h)).session.state().kind).toBe("signed_out");
    },
  );

  test("a marker whose first write fails is on the disk while the network does not answer", async () => {
    const h = await failingMarkerWrites(1);
    h.api.intercept = hang;

    const result = h.session.signOut();
    await waitForRequest(h, "POST", "/auth/challenge");

    // As after a quit at this moment.
    expect(await h.markers.read()).toMatchObject({
      kind: "marker",
      marker: { reported: false },
    });
    expect((await restart(h)).session.state().kind).toBe("signed_out");
    expect(h.errors).toEqual([]);

    h.timers.at(-1)?.callback();
    expect(await result).toEqual({ ok: true, value: "pending" });
  });

  test("a sign-out that cannot be saved says so before the network answers, and is tried once more after the report", async () => {
    const h = await failingMarkerWrites(2);
    h.api.intercept = hang;

    expect(await h.session.signOut()).toEqual({ ok: true, value: "not_saved" });

    expect(h.session.state()).toMatchObject({
      kind: "signed_out",
      reportPending: true,
    });
    expect(await h.markers.read()).toEqual({ kind: "none" });

    // The report has no answer until its time limit ends it.
    await waitForRequest(h, "POST", "/auth/challenge");
    const report = h.session.reportSignOut();
    h.timers.at(-1)?.callback();
    expect(await report).toEqual({ ok: false, reason: "no_answer" });
    expect(count(h, "POST", "/auth/challenge")).toBe(1);
    expect(await h.markers.read()).toMatchObject({
      kind: "marker",
      marker: { reported: false },
    });
    expect((await restart(h)).session.state().kind).toBe("signed_out");
  });

  test("a second sign-out that cannot be saved holds in memory over the marker of the first", async () => {
    const h = await failingMarkerWrites(Number.POSITIVE_INFINITY);
    const previous = h.keyStore.keys()?.current.publicKey ?? "";
    await h.markers.write({ publicKeys: [previous], reported: true });
    // The answer of the sign-in after it was lost, and the API committed it.
    const keys = await h.keyStore.replace();
    h.api.publicKey = keys.current.publicKey;
    await h.session.refresh();
    h.api.intercept = () => Promise.reject(new TypeError("offline"));

    expect(await h.session.signOut()).toEqual({ ok: true, value: "not_saved" });
    expect((await h.session.reportSignOut()).ok).toBe(false);

    h.api.intercept = null;
    expect(await h.session.authenticate()).toEqual({
      ok: false,
      reason: "signed_out",
    });
    expect(h.session.state().kind).toBe("signed_out");
  });

  test("a read that finds the marker of an earlier sign-out ended does not delete the marker of a later one", async () => {
    const api = fakeApi();
    const first = harness(api);
    const key = await existingDevice(first);
    // A marker that a sign-in ended: it names no key of this device.
    await first.markers.write({
      publicKeys: [FOREIGN_PUBLIC_KEY],
      reported: true,
    });
    let deliver: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      deliver = resolve;
    });
    let reads = 0;
    const h = harness(api, {
      signOutMarkers: {
        ...first.markers,
        read: async () => {
          reads += 1;
          const held = reads === 1;
          const read = await first.markers.read();
          if (held) {
            await gate;
          }
          return read;
        },
      },
    });
    await h.keyStore.load();
    const refreshed = h.session.refresh();
    await eventually(() => expect(reads).toBe(1));

    expect(await h.session.signOut()).toEqual({ ok: true, value: "reported" });
    deliver();
    await refreshed;

    expect(await h.markers.read()).toEqual({
      kind: "marker",
      marker: { publicKeys: [key], reported: true },
    });
    expect(h.session.state().kind).toBe("signed_out");
    expect((await restart(h)).session.state().kind).toBe("signed_out");
  });

  test("while the marker is being written the state does not say signed out yet, and nothing uses the key", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    const marker = heldMarkerWrite(h);
    const slow = harness(api, { signOutMarkers: marker.store });
    await slow.keyStore.load();
    await slow.session.refresh();
    api.intercept = () => Promise.reject(new TypeError("offline"));

    // One signature whose read of the files began before the sign-out.
    let readFiles: () => void = () => undefined;
    const files = new Promise<void>((resolve) => {
      readFiles = resolve;
    });
    const readRecord = slow.readRecord;
    slow.readRecord = async () => {
      slow.readRecord = readRecord;
      await files;
      return readRecord();
    };
    const earlier = slow.session.signWebSocketChallenge(challengeFrame());
    await eventually(() => expect(slow.readRecord).toBe(readRecord));

    const signedOut = slow.session.signOut();
    await eventually(() => expect(marker.writing()).toBe(true));
    readFiles();
    const read = slow.session.listDevices();
    const signature = slow.session.signWebSocketChallenge(challengeFrame());
    await idle();

    // The sign-out is not on the disk yet.
    expect(slow.session.state().kind).toBe("signed_in");
    marker.write();
    const refused = { ok: false, reason: "signed_out" };
    expect(await earlier).toEqual(refused);
    expect(await signature).toEqual(refused);
    expect(await read).toEqual(refused);
    expect(await signedOut).toEqual({ ok: true, value: "pending" });
    expect(slow.session.state().kind).toBe("signed_out");
    // Only the report asked the API.
    expect(count(slow, "POST", "/auth/challenge")).toBe(1);
  });

  test("a removal that is not confirmed stays noted on the disk until the sign-out is written", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    api.intercept = () => Promise.reject(new TypeError("offline"));
    expect(await h.session.removeDevice()).toEqual({
      ok: true,
      value: "pending",
    });
    const marker = heldMarkerWrite(h);
    const slow = harness(api, { signOutMarkers: marker.store });
    await slow.keyStore.load();
    await slow.session.refresh();

    const signedOut = slow.session.signOut();
    await eventually(() => expect(marker.writing()).toBe(true));
    await idle();

    // A quit now finds the removal, not a device that is just signed in.
    expect(await notesFile()).toMatchObject({
      removal: { deviceId: DEVICE_ID },
    });
    marker.write();
    expect(await signedOut).toEqual({ ok: true, value: "pending" });
    expect(await notesFile()).toBeNull();
  });

  test("a sign-out while a finished sign-in reads the corrupt marker that it ends keeps its own marker", async () => {
    const api = fakeApi();
    const first = harness(api);
    const key = await existingDevice(first);
    await writeText(SIGN_OUT_MARKER_FILE, "{not json");
    let deliver: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      deliver = resolve;
    });
    let reads = 0;
    const h = harness(api, {
      signOutMarkers: {
        ...first.markers,
        read: async () => {
          reads += 1;
          const held = reads === 1;
          const read = await first.markers.read();
          if (held) {
            await gate;
          }
          return read;
        },
      },
    });
    await h.keyStore.load();
    const finished = h.session.signInFinished({ kind: "signed_in" });
    await eventually(() => expect(reads).toBe(1));

    expect((await h.session.signOut()).ok).toBe(true);
    deliver();

    expect((await finished).kind).toBe("signed_out");
    expect(await h.markers.read()).toMatchObject({
      kind: "marker",
      marker: { publicKeys: [key] },
    });
    expect((await restart(h)).session.state().kind).toBe("signed_out");
  });

  describe("while a token request has no answer", () => {
    /** Presses "Sign out" and waits until the state says it. */
    async function signOutHeld(
      h: Harness,
    ): Promise<{ readonly result: ReturnType<DeviceSession["signOut"]> }> {
      const result = h.session.signOut();
      await eventually(() =>
        expect(h.session.state()).toMatchObject({
          kind: "signed_out",
          reportPending: true,
        }),
      );
      h.states.length = 0;
      return { result };
    }

    /** Every state since `signOutHeld` said that the person signed out. */
    function expectStillSignedOut(h: Harness): void {
      expect(h.states.map((state) => state.kind)).toEqual(
        h.states.map(() => "signed_out"),
      );
      expect(h.session.state()).toMatchObject({
        kind: "signed_out",
        reportPending: false,
      });
    }

    test.each(["/auth/challenge", "/auth/access-token"])(
      "the sign-out is on the disk and in the state at once, and the API learns it after the answer (%s)",
      async (route) => {
        const h = harness();
        const key = await existingDevice(h);
        const answer = holdRequests(h, route);
        const read = h.session.listDevices();
        const connection = h.session.authenticate();
        await waitForRequest(h, "POST", route);

        const { result } = await signOutHeld(h);

        // As after a quit at this moment.
        expect(await h.markers.read()).toEqual({
          kind: "marker",
          marker: { publicKeys: [key], reported: false },
        });
        expect((await restart(h)).session.state().kind).toBe("signed_out");
        const refused = { ok: false, reason: "signed_out" };
        expect(
          await h.session.signWebSocketChallenge(challengeFrame()),
        ).toEqual(refused);
        expect(count(h, "POST", "/auth/sign-out")).toBe(0);

        answer();
        expect(await read).toEqual(refused);
        expect(await connection).toEqual(refused);
        expect(await result).toEqual({ ok: true, value: "reported" });
        expect(count(h, "GET", "/devices")).toBe(0);
        // The key signed once, and that token only reported the sign-out.
        expect(mints(h)).toBe(1);
        expect(h.api.signedOut).toBe(true);
        expectStillSignedOut(h);
        expect((await restart(h)).session.state().kind).toBe("signed_out");
      },
    );

    test("the sign-out holds when the request never gets an answer", async () => {
      const h = harness();
      await existingDevice(h);
      h.api.intercept = hang;
      const read = h.session.listDevices();
      await waitForRequest(h, "POST", "/auth/challenge");

      const { result } = await signOutHeld(h);

      // The time limit of the read's request ends it, and then the report's.
      h.timers.at(-1)?.callback();
      expect(await read).toEqual({ ok: false, reason: "no_answer" });
      await waitForRequest(h, "POST", "/auth/challenge", 2);
      h.timers.at(-1)?.callback();
      expect(await result).toEqual({ ok: true, value: "pending" });
      expect(h.states).toEqual([]);
      expect(h.session.state().kind).toBe("signed_out");
    });

    test("a sign-out after the token arrived, while the session still reads its files, keeps the request back", async () => {
      const h = harness();
      await existingDevice(h);
      let read: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        read = resolve;
      });
      let held = false;
      const readRecord = h.readRecord;
      h.readRecord = async () => {
        // The first read after the record was read for the token's answer.
        if (h.api.issued.length > 0 && !held) {
          held = true;
          const record = await readRecord();
          h.readRecord = async () => {
            h.readRecord = readRecord;
            const last = await readRecord();
            await gate;
            return last;
          };
          return record;
        }
        return readRecord();
      };
      const devices = h.session.listDevices();
      await eventually(() => {
        expect(held).toBe(true);
        expect(h.readRecord).toBe(readRecord);
      });

      const { result } = await signOutHeld(h);
      read();

      expect(await devices).toEqual({ ok: false, reason: "signed_out" });
      expect(await result).toEqual({ ok: true, value: "reported" });
      expect(count(h, "GET", "/devices")).toBe(0);
      expectStillSignedOut(h);
    });

    test.each(["current", "previous"] as const)(
      "the sign-out holds when the answer shows that the API holds the %s key of a pending replacement",
      async (accepted) => {
        const h = harness();
        const keys = await pendingReplacement(h);
        h.api.publicKey = keys[accepted];
        const answer = holdRequests(h, "/auth/access-token");
        const read = h.session.listDevices();
        await waitForRequest(h, "POST", "/auth/access-token");

        const { result } = await signOutHeld(h);
        answer();

        expect(await read).toEqual({ ok: false, reason: "signed_out" });
        expect(await result).toEqual({ ok: true, value: "reported" });
        expect(heldKeys(h)).toEqual({
          current: keys[accepted],
          previous: null,
        });
        expect(await recordKey(h)).toBe(keys[accepted]);
        expectStillSignedOut(h);
        expect(await h.session.authenticate()).toEqual({
          ok: false,
          reason: "signed_out",
        });
        expect((await restart(h)).session.state().kind).toBe("signed_out");
      },
    );

    test("a second sign-out holds when the answer accepts the key of a sign-in that came between the two", async () => {
      const h = harness();
      const previous = await existingDevice(h);
      await h.session.signOut();
      // The sign-in replaced the key, its answer was lost, and the API
      // committed it.
      const keys = await h.keyStore.replace();
      const current = keys.current.publicKey;
      h.api.publicKey = current;
      h.api.signedOut = false;
      await h.session.refresh();
      const answer = holdRequests(h, "/auth/access-token", mints(h) + 1);
      const resolving = h.session.authenticate();
      await waitForRequest(h, "POST", "/auth/access-token", mints(h) + 1);

      const result = h.session.signOut();
      await eventually(async () =>
        expect(await h.markers.read()).toEqual({
          kind: "marker",
          marker: { publicKeys: [current, previous], reported: false },
        }),
      );
      h.states.length = 0;
      answer();

      expect(await resolving).toEqual({ ok: false, reason: "signed_out" });
      expect(await result).toEqual({ ok: true, value: "reported" });
      expect(heldKeys(h)).toEqual({ current, previous: null });
      expect(h.api.signedOut).toBe(true);
      expectStillSignedOut(h);
      expect((await restart(h)).session.state().kind).toBe("signed_out");
    });

    test("a second sign-out keeps its keys when the answer reports the first one", async () => {
      const api = fakeApi();
      const h = harness(api);
      const previous = await existingDevice(h);
      api.intercept = () => Promise.reject(new TypeError("offline"));
      await h.session.signOut();
      api.intercept = null;
      // The sign-in replaced the key, and the API may still commit it.
      const keys = await h.keyStore.replace();
      const current = keys.current.publicKey;
      await h.session.refresh();
      api.deviceState = "sign_in_required";
      // The new key is refused, and the answer for the previous key waits.
      const second = mints(h) + 2;
      const answer = holdRequests(h, "/auth/access-token", second);
      const resolving = h.session.authenticate();
      await waitForRequest(h, "POST", "/auth/access-token", second);

      const result = h.session.signOut();
      const publicKeys = [current, previous];
      await eventually(async () =>
        expect(await h.markers.read()).toEqual({
          kind: "marker",
          marker: { publicKeys, reported: false },
        }),
      );
      answer();

      expect((await resolving).ok).toBe(false);
      expect(await result).toEqual({ ok: true, value: "reported" });
      expect(heldKeys(h)).toEqual({ current, previous });
      expect(await h.markers.read()).toEqual({
        kind: "marker",
        marker: { publicKeys, reported: true },
      });

      // The API commits the sign-in from between the two sign-outs.
      api.publicKey = current;
      api.deviceState = "ok";
      expect(await h.session.authenticate()).toEqual({
        ok: false,
        reason: "signed_out",
      });
      expect(h.session.state().kind).toBe("signed_out");
    });

    test("a second sign-out while the first waits for its report changes nothing", async () => {
      const h = harness();
      const key = await existingDevice(h);
      const answer = holdRequests(h, "/auth/challenge");
      const first = await signOutHeld(h);
      await waitForRequest(h, "POST", "/auth/challenge");
      const second = h.session.signOut();
      await idle();
      expect(await h.markers.read()).toEqual({
        kind: "marker",
        marker: { publicKeys: [key], reported: false },
      });
      answer();

      const reported = { ok: true, value: "reported" };
      expect(await second).toEqual(reported);
      expect((await first.result).ok).toBe(true);
      expect(count(h, "POST", "/auth/sign-out")).toBe(1);
      expectStillSignedOut(h);
    });

    test("a removal of this device that waits for its token ends with the sign-out, and the API is not asked to remove it", async () => {
      const h = harness();
      await existingDevice(h);
      const answer = holdRequests(h, "/auth/challenge");
      const removal = h.session.removeDevice();
      await waitForRequest(h, "POST", "/auth/challenge");

      const { result } = await signOutHeld(h);
      expect(await notesFile()).toBeNull();
      answer();

      expect(await removal).toEqual({ ok: false, reason: "signed_out" });
      expect(await result).toEqual({ ok: true, value: "reported" });
      expect(h.api.revokedReason).toBeNull();
      expect(await keyFiles()).toEqual([CURRENT_KEY_FILE, DEVICE_RECORD_FILE]);
      expectStillSignedOut(h);
    });

    test("a device that the answer calls revoked ends as revoked, without a marker", async () => {
      const h = harness();
      await existingDevice(h);
      const answer = holdRequests(h, "/auth/access-token");
      const read = h.session.listDevices();
      await waitForRequest(h, "POST", "/auth/access-token");

      const { result } = await signOutHeld(h);
      h.api.deviceState = "revoked";
      answer();

      expect(await read).toMatchObject({ code: "device_revoked" });
      expect((await result).ok).toBe(false);
      expect(h.session.state().kind).toBe("revoked");
      expect(await h.markers.read()).toEqual({ kind: "none" });
    });

    test("both keys of a pending replacement that the answer makes count as lost still say that the person signed out", async () => {
      const h = harness();
      await pendingReplacement(h);
      h.api.publicKey = FOREIGN_PUBLIC_KEY;
      expect(await h.session.authenticate()).toEqual(AUTH_FAILED);
      advance(LOST_KEY_WAIT_MS);
      // The last token request of the second round.
      const last = mints(h) + 3;
      const answer = holdRequests(h, "/auth/access-token", last);
      const round = h.session.authenticate();
      await waitForRequest(h, "POST", "/auth/access-token", last);

      const { result } = await signOutHeld(h);
      answer();

      expect(await round).toEqual({ ok: false, reason: "key_lost" });
      expect(await result).toEqual({ ok: true, value: "pending" });
      expect(h.states).toMatchObject([{ kind: "key_lost", signedOut: true }]);
      expect((await restart(h)).session.state()).toMatchObject({
        kind: "key_lost",
        signedOut: true,
      });
    });

    test("both keys that count as lost while the marker is being written say that the person signed out", async () => {
      const api = fakeApi();
      const h = harness(api);
      await pendingReplacement(h);
      api.publicKey = FOREIGN_PUBLIC_KEY;
      expect(await h.session.authenticate()).toEqual(AUTH_FAILED);
      advance(LOST_KEY_WAIT_MS);
      const marker = heldMarkerWrite(h);
      const slow = harness(api, { signOutMarkers: marker.store });
      await slow.keyStore.load();
      await slow.session.refresh();
      const last = mints(slow) + 3;
      const answer = holdRequests(slow, "/auth/access-token", last);
      const round = slow.session.authenticate();
      await waitForRequest(slow, "POST", "/auth/access-token", last);

      const result = slow.session.signOut();
      await eventually(() => expect(marker.writing()).toBe(true));
      slow.states.length = 0;
      answer();
      await idle();
      marker.write();

      expect(await round).toEqual({ ok: false, reason: "key_lost" });
      expect((await result).ok).toBe(true);
      const lost = slow.states.filter((state) => state.kind === "key_lost");
      expect(lost).not.toEqual([]);
      expect(lost).toMatchObject(lost.map(() => ({ signedOut: true })));
    });

    test("a sign-out whose read of the record was overtaken by the answer that confirms the new key holds", async () => {
      const h = harness();
      const { current } = await pendingReplacement(h);
      h.api.publicKey = current;
      const answer = holdRequests(h, "/auth/access-token");
      const read = h.session.listDevices();
      await waitForRequest(h, "POST", "/auth/access-token");

      let deliver: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        deliver = resolve;
      });
      let record: DeviceRecordRead | null = null;
      const readRecord = h.readRecord;
      h.readRecord = async () => {
        h.readRecord = readRecord;
        record = await readRecord();
        await gate;
        return record;
      };
      const result = h.session.signOut();
      await eventually(() => expect(record).not.toBeNull());
      answer();
      expect((await read).ok).toBe(true);
      expect(heldKeys(h)).toEqual({ current, previous: null });
      // The record that the sign-out read still names the previous key.
      deliver();

      expect(await result).toEqual({ ok: true, value: "reported" });
      expect(h.session.state().kind).toBe("signed_out");
      expect(await h.markers.read()).toMatchObject({
        kind: "marker",
        marker: { publicKeys: [current] },
      });
    });

    test("a GitHub sign-in right after the sign-out ends it, and neither the late answer nor the report signs the device out again", async () => {
      const h = harness();
      await existingDevice(h);
      const answer = holdRequests(h, "/auth/access-token");
      const read = h.session.listDevices();
      await waitForRequest(h, "POST", "/auth/access-token");
      const { result } = await signOutHeld(h);

      h.session.signInStarted();
      const keys = await h.keyStore.replace();
      h.api.publicKey = keys.current.publicKey;
      await h.records.write(deviceRecord(keys.current.publicKey));
      await h.keyStore.confirmReplacement();
      expect((await h.session.signInFinished({ kind: "signed_in" })).kind).toBe(
        "signed_in",
      );
      h.states.length = 0;
      answer();

      expect((await read).ok).toBe(false);
      await result;
      expect(h.states).toEqual([]);
      expect(h.session.state().kind).toBe("signed_in");
      expect(count(h, "POST", "/auth/sign-out")).toBe(0);
      expect(await h.markers.read()).toEqual({ kind: "none" });
      expect((await h.session.listDevices()).ok).toBe(true);
    });
  });

  test("a marker that could not be written, and so is kept in memory only, still says that the person signed out in the states before signed_out (#204)", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    const failing = harness(api, {
      signOutMarkers: {
        read: () => h.markers.read(),
        write: () => Promise.reject(new Error("disk full")),
        delete: () => h.markers.delete(),
      },
    });
    await failing.keyStore.load();
    await failing.session.refresh();
    api.intercept = () => Promise.reject(new TypeError("offline"));
    expect(await failing.session.signOut()).toEqual({
      ok: true,
      value: "not_saved",
    });
    expect(await h.markers.read()).toEqual({ kind: "none" });

    // The key file is lost while the application runs.
    await failing.keyStore.delete();

    expect(await failing.session.refresh()).toMatchObject({
      kind: "key_lost",
      account: { login: "octocat" },
      signedOut: true,
    });
    // The marker in memory holds until the application quits.
    expect((await restart(h)).session.state()).not.toHaveProperty("signedOut");
  });

  test("the states before signed_out say that the person signed out while the marker exists (#195)", async () => {
    const h = harness();
    await existingDevice(h);
    // Without a sign-out, a key that waits for its passphrase says nothing.
    const before = harness(h.api);
    await before.session.refresh();
    expect(before.session.state().kind).toBe("key_not_loaded");
    expect(before.session.state()).not.toHaveProperty("signedOut");
    expect(await h.session.signOut()).toEqual({ ok: true, value: "reported" });

    // After a restart, before the passphrase.
    const locked = harness(h.api);
    await locked.session.refresh();
    expect(locked.session.state()).toMatchObject({
      kind: "key_not_loaded",
      account: { login: "octocat" },
      signedOut: true,
    });
    // A marker that cannot be read counts.
    const unreadable = harness(h.api, {
      signOutMarkers: {
        read: () => Promise.reject(new Error("unreadable")),
        write: () => h.markers.write({ publicKeys: [], reported: true }),
        delete: () => h.markers.delete(),
      },
    });
    await unreadable.session.refresh();
    expect(unreadable.session.state()).toMatchObject({
      kind: "key_not_loaded",
      signedOut: true,
    });
    // A key store that fails.
    const failing = harness(h.api, {
      keyStore: {
        hasKey: () => Promise.reject(new Error("key store")),
        keys: () => null,
        confirmReplacement: () => Promise.resolve(),
        abandonReplacement: () => Promise.resolve(),
        delete: () => Promise.resolve(),
      },
    });
    await failing.session.refresh();
    expect(failing.session.state()).toEqual({
      kind: "unavailable",
      reason: "key_store_failed",
      signedOut: true,
    });
    // A refused sign-in with another GitHub account.
    expect(
      await h.session.signInFinished({
        kind: "refused",
        code: "device_account_mismatch",
      }),
    ).toMatchObject({ kind: "account_mismatch", signedOut: true });
    // A lost key.
    await h.keyStore.delete();
    const lost = harness(h.api);
    await lost.keyStore.load();
    await lost.session.refresh();
    expect(lost.session.state()).toMatchObject({
      kind: "key_lost",
      account: { login: "octocat" },
      signedOut: true,
    });
  });
});

describe("outcomes of the sign-in flow", () => {
  /** A device that signed out, and the API knows it. */
  async function signedOutDevice(h: Harness): Promise<string> {
    const previous = await existingDevice(h);
    expect(await h.session.signOut()).toEqual({ ok: true, value: "reported" });
    h.calls.length = 0;
    return previous;
  }

  /** The content of every file in the key folder, by name. */
  async function files(): Promise<Record<string, string>> {
    const names = [
      CURRENT_KEY_FILE,
      PREVIOUS_KEY_FILE,
      DEVICE_RECORD_FILE,
      SIGN_OUT_MARKER_FILE,
    ];
    const contents: Record<string, string> = {};
    for (const name of names) {
      try {
        contents[name] = await readText(name);
      } catch {
        // missing
      }
    }
    return contents;
  }

  // Typed as the flow's outcome, so the flow's type stays assignable to
  // `signInFinished`.
  const unchanged: SignInOutcome[] = [
    ...SIGN_IN_FAILURE_REASONS.filter(
      (reason) => reason !== "uncertain_refusal",
    ).map((reason): SignInOutcome => ({ kind: "failed", reason })),
    ...UNCERTAIN_REFUSAL_CODES.map((apiError): SignInOutcome => ({
      kind: "failed",
      reason: "uncertain_refusal",
      apiError,
    })),
    { kind: "failed", reason: "key_store_failed", keyError: "not_loaded" },
    { kind: "cancelled" },
    { kind: "timed_out" },
    { kind: "listener_error", error: "access_denied" },
    { kind: "refused", code: "conflict" },
    { kind: "refused", code: "bad_request" },
    { kind: "refused", code: "device_registration_locked" },
    { kind: "refused", code: "device_limit" },
    {
      kind: "refused",
      code: "device_daily_limit",
      retryAfter: "2026-11-15T09:53:20.000Z",
    },
    { kind: "refused", code: "unsupported_account" },
  ];

  test.each(unchanged.map((outcome) => [JSON.stringify(outcome), outcome]))(
    "%s keeps a sign-out and changes no file",
    async (_name, outcome) => {
      const h = harness();
      await signedOutDevice(h);
      h.session.signInStarted();
      const before = await files();

      const state = await h.session.signInFinished(outcome);

      expect(state).toMatchObject({ kind: "signed_out", reportPending: false });
      expect(h.calls.filter((call) => !call.startsWith("state:"))).toEqual([]);
      expect(await files()).toEqual(before);
      expect(before[SIGN_OUT_MARKER_FILE]).toBeDefined();
    },
  );

  test.each(unchanged.map((outcome) => [JSON.stringify(outcome), outcome]))(
    "%s leaves a signed-in device and a pending replacement as they are",
    async (_name, outcome) => {
      const h = harness();
      const { previous, current } = await pendingReplacement(h);
      h.session.signInStarted();

      const state = await h.session.signInFinished(outcome);

      expect(state.kind).toBe("signed_in");
      expect(h.calls.filter((call) => !call.startsWith("state:"))).toEqual([]);
      expect(heldKeys(h)).toEqual({ current, previous });
      expect(await recordKey(h)).toBe(previous);
      expect(h.api.requests).toEqual([]);
    },
  );

  const UNCERTAIN_REFUSAL: SignInOutcome = {
    kind: "failed",
    reason: "uncertain_refusal",
    apiError: "auth_failed",
  };

  test("an uncertain refusal of a sign-in that did not commit keeps the device signed out", async () => {
    const h = harness();
    const previous = await signedOutDevice(h);
    h.session.signInStarted();
    // What the flow did: it replaced the key, and the answer was a refusal
    // that may follow a commit. The API did not commit.
    const keys = await h.keyStore.replace();

    expect(await h.session.signInFinished(UNCERTAIN_REFUSAL)).toMatchObject({
      kind: "signed_out",
    });
    expect(heldKeys(h)).toEqual({
      current: keys.current.publicKey,
      previous,
    });

    // During the grace period the API may still commit the sign-in, so
    // both keys stay although the previous key is the API's.
    expect(await h.session.authenticate()).toEqual({
      ok: false,
      reason: "refused",
      code: "sign_in_required",
    });
    expect(heldKeys(h)).toEqual({
      current: keys.current.publicKey,
      previous,
    });

    // After it, learning which key the API holds abandons the new key, and
    // the device stays signed out.
    advance(REPLACEMENT_GRACE_MS);
    await h.session.refresh();
    expect(await h.session.authenticate()).toEqual({
      ok: false,
      reason: "refused",
      code: "sign_in_required",
    });
    expect(heldKeys(h)).toEqual({ current: previous, previous: null });
    expect(h.session.state()).toMatchObject({
      kind: "signed_out",
      reportPending: false,
    });
    expect(await files()).toHaveProperty([SIGN_OUT_MARKER_FILE]);
  });

  test("an uncertain refusal of a sign-in that did commit ends the sign-out only when the new key authenticates", async () => {
    const h = harness();
    await signedOutDevice(h);
    h.session.signInStarted();
    // The API committed the sign-in, and only the answer to a resent copy
    // of the request arrived.
    const keys = await h.keyStore.replace();
    h.api.publicKey = keys.current.publicKey;
    h.api.signedOut = false;

    expect(await h.session.signInFinished(UNCERTAIN_REFUSAL)).toMatchObject({
      kind: "signed_out",
    });
    expect(await files()).toHaveProperty([SIGN_OUT_MARKER_FILE]);

    expect((await h.session.authenticate()).ok).toBe(true);
    expect(h.session.state().kind).toBe("signed_in");
    expect(heldKeys(h)).toEqual({
      current: keys.current.publicKey,
      previous: null,
    });
    expect(await recordKey(h)).toBe(keys.current.publicKey);
    expect(await files()).not.toHaveProperty([SIGN_OUT_MARKER_FILE]);
  });
});

describe("a new device after one that is gone", () => {
  const ways: [
    string,
    "revoked" | "removed",
    (h: Harness) => Promise<unknown>,
  ][] = [
    ["a removal", "removed", (h) => h.session.removeDevice()],
    [
      "a revocation by the connection",
      "revoked",
      (h) => h.session.deviceRefused("device_revoked", DEVICE_ID),
    ],
    [
      "a revocation by a token request",
      "revoked",
      (h) => {
        h.api.deviceState = "revoked";
        return h.session.listDevices();
      },
    ],
    [
      "a revocation by the answer to a renewal",
      "revoked",
      async (h) => {
        h.session.signInStarted();
        // The flow could not delete the files.
        await h.session.signInFinished({
          kind: "refused",
          code: "device_revoked",
        });
      },
    ],
  ];

  /** The flow stored the key of a new device; returns the unsaved record. */
  async function registered(h: Harness): Promise<DeviceRecord> {
    const key = await h.keyStore.create({ kind: "system" });
    return { ...deviceRecord(key.publicKey), deviceId: OTHER_DEVICE_ID };
  }

  /** A start of a sign-in, which writes the kept record, and its cancel. */
  async function startedAndCancelled(
    h: Harness,
    record: DeviceRecord | null,
  ): Promise<DeviceSessionState> {
    h.session.signInStarted();
    if (record !== null) {
      await h.records.write(record);
    }
    return h.session.signInFinished({ kind: "cancelled" });
  }

  /** Its files are gone before the session learns of it. */
  const deletedByTheFlow: (typeof ways)[number] = [
    "a revocation by the answer to a renewal whose flow deleted the files",
    "revoked",
    async (h) => {
      h.session.signInStarted();
      await h.keyStore.delete();
      await h.records.delete();
      await h.session.signInFinished({
        kind: "refused",
        code: "device_revoked",
      });
    },
  ];

  test.each([...ways, deletedByTheFlow])(
    "after %s, a device whose record only the next start of a sign-in could write is signed in, although that sign-in was cancelled",
    async (_name, kind, leave) => {
      const h = harness();
      await existingDevice(h);
      await leave(h);
      expect(h.session.state()).toEqual({ kind });
      h.session.signInStarted();
      const record = await registered(h);
      // `record_not_saved`
      expect(await h.session.signInFinished({ kind: "failed" })).toEqual({
        kind,
      });

      expect(await startedAndCancelled(h, record)).toMatchObject({
        kind: "signed_in",
        account: { deviceId: OTHER_DEVICE_ID },
      });

      const signed = await h.session.signWebSocketChallenge(challengeFrame());
      expect(signed).toMatchObject({
        ok: true,
        value: { deviceId: OTHER_DEVICE_ID },
      });
      expect(heldKeys(h)?.current).toBe(record.publicKey);
    },
  );

  test.each(ways)(
    "after %s, the files of that device that could not be deleted never bring it back",
    async (_name, kind, leave) => {
      for (const kept of ["the record", "the key and the record"]) {
        nextFolder();
        const h: Harness = harness(
          undefined,
          {
            deviceRecords: {
              read: () => h.records.read(),
              write: (record) => h.records.write(record),
              delete: () => Promise.reject(new Error("held")),
            },
          },
          (store) =>
            kept === "the record"
              ? store
              : { ...store, delete: () => Promise.reject(new Error("held")) },
        );
        await existingDevice(h);
        await leave(h);
        expect((await h.records.read()).kind).toBe("record");

        expect(await startedAndCancelled(h, null), kept).toEqual({ kind });
        expect(await h.session.refresh(), kept).toEqual({ kind });
        expect(
          (await h.session.signWebSocketChallenge(challengeFrame())).ok,
        ).toBe(false);
      }
    },
  );

  test("a new device is signed in also when the session could not delete the key of the one that is gone", async () => {
    const h = harness(undefined, {}, (store) => ({
      ...store,
      delete: () => Promise.reject(new Error("held")),
    }));
    await existingDevice(h);
    await h.session.removeDevice();
    expect(await h.session.refresh()).toEqual({ kind: "removed" });
    await h.keyStore.delete();
    const record = await registered(h);

    expect(await startedAndCancelled(h, record)).toMatchObject({
      kind: "signed_in",
      account: { deviceId: OTHER_DEVICE_ID },
    });
  });

  test("a new device is signed in also when only its sign-in could delete the key of a device whose renewal was refused as revoked", async () => {
    let held = true;
    const h = harness(undefined, {}, (store) => ({
      ...store,
      delete: () => (held ? Promise.reject(new Error("held")) : store.delete()),
    }));
    await existingDevice(h);
    h.session.signInStarted();
    // This outcome names no device.
    await h.session.signInFinished({ kind: "refused", code: "device_revoked" });
    expect(await h.session.refresh()).toEqual({ kind: "revoked" });
    // A renewal of the device that is left stores a new key; only a record
    // that names that key would show that the API accepted it.
    await h.keyStore.replace();
    expect(await h.session.refresh()).toEqual({ kind: "revoked" });

    held = false;
    h.session.signInStarted();
    await h.records.delete();
    await h.keyStore.delete();
    const record = await registered(h);
    // `record_not_saved`
    expect(await h.session.signInFinished({ kind: "failed" })).toEqual({
      kind: "revoked",
    });

    expect(await startedAndCancelled(h, record)).toMatchObject({
      kind: "signed_in",
      account: { deviceId: OTHER_DEVICE_ID },
    });
  });

  test("a key that is loaded only after its device was revoked does not bring that device back", async () => {
    const before = harness();
    await existingDevice(before);
    // After a restart, before the key is loaded.
    const h = harness(before.api, {}, (store) => ({
      ...store,
      delete: () => Promise.reject(new Error("held")),
    }));
    await h.session.refresh();
    expect(h.session.state().kind).toBe("key_not_loaded");
    await h.session.deviceRefused("device_revoked", DEVICE_ID);
    expect(h.session.state()).toEqual({ kind: "revoked" });

    await h.keyStore.load();
    expect(heldKeys(h)).not.toBeNull();
    expect(await h.session.refresh()).toEqual({ kind: "revoked" });
  });

  test("a read that began while an earlier device was held does not end the revocation of the later one", async () => {
    let deleteKey: () => void = () => undefined;
    const deleting = new Promise<void>((resolve) => {
      deleteKey = resolve;
    });
    let onMarkerRead: () => Promise<void> = async () => undefined;
    const h: Harness = harness(
      undefined,
      {
        signOutMarkers: {
          read: async () => {
            await onMarkerRead();
            return h.markers.read();
          },
          write: (marker) => h.markers.write(marker),
          delete: () => h.markers.delete(),
        },
      },
      (store) => ({
        ...store,
        delete: async () => {
          await deleting;
          await store.delete();
        },
      }),
    );
    await h.records.write(await registered(h));
    let finishRead: () => void = () => undefined;
    const reading = new Promise<void>((resolve) => {
      onMarkerRead = () => {
        onMarkerRead = async () => undefined;
        resolve();
        return new Promise((finish) => {
          finishRead = finish;
        });
      };
    });
    const read = h.session.refresh();
    await reading;
    await h.keyStore.delete();
    const key = await h.keyStore.create({ kind: "system" });
    await h.records.write(deviceRecord(key.publicKey));
    const revoked = h.session.deviceRefused("device_revoked", DEVICE_ID);
    await eventually(() => expect(h.session.state().kind).toBe("revoked"));

    finishRead();
    expect(await read).toEqual({ kind: "revoked" });

    deleteKey();
    expect((await revoked).state).toEqual({ kind: "revoked" });
  });
});

describe("the grace period of an uncertain sign-in", () => {
  const NO_ANSWER: SignInOutcome = { kind: "failed", reason: "no_answer" };

  /**
   * What the sign-in flow leaves after an answer that may follow a commit:
   * the new key, the previous key, and the record that names the previous
   * key. The API has not committed (yet).
   */
  async function uncertainSignIn(
    h: Harness,
    outcome: SignInOutcome = NO_ANSWER,
  ): Promise<{ previous: string; current: string }> {
    const previous = await existingDevice(h);
    h.session.signInStarted();
    const keys = await h.keyStore.replace();
    await h.session.signInFinished(outcome);
    h.calls.length = 0;
    return { previous, current: keys.current.publicKey };
  }

  test("during it the previous key's token is used and both keys stay, so a late commit of the new key is confirmed", async () => {
    const h = harness();
    const { previous, current } = await uncertainSignIn(h);
    expect(await notesFile()).toMatchObject({
      uncertainSignIn: {
        publicKey: current,
        at: new Date(wall.now).toISOString(),
      },
    });

    expect((await h.session.listDevices()).ok).toBe(true);
    expect(
      tokenRequests(h.api).map((r) => signerOf(h.api, r, [current, previous])),
    ).toEqual([current, previous]);
    expect(h.calls.filter((call) => !call.startsWith("state:"))).toEqual([]);
    expect(heldKeys(h)).toEqual({ current, previous });
    expect(await recordKey(h)).toBe(previous);
    expect(h.session.state().kind).toBe("signed_in");

    // The API commits the sign-in late, which ends the previous key's
    // tokens; the new key is tried first again.
    advance(REPLACEMENT_GRACE_MS - 1);
    h.api.publicKey = current;
    h.api.tokens.clear();
    expect((await h.session.listDevices()).ok).toBe(true);

    expect(h.calls.filter((call) => !call.startsWith("state:"))).toEqual([
      "record.write",
      "key.confirm",
    ]);
    expect(heldKeys(h)).toEqual({ current, previous: null });
    expect(await recordKey(h)).toBe(current);
    expect(await notesFile()).toBeNull();
  });

  test("a key that authenticates during it ends an earlier refusal of both keys, so a later glitch deletes nothing", async () => {
    const h = harness();
    const { previous, current } = await uncertainSignIn(h);
    // A glitch of the API refuses both keys.
    h.api.publicKey = FOREIGN_PUBLIC_KEY;
    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);
    expect(await notesFile()).toMatchObject({
      keysRefused: { publicKeys: [current, previous] },
    });
    // #199: no end is named while the refusal counts.
    expect(await h.session.replacementGraceEnd()).toBeNull();
    // The glitch ends: the previous key authenticates, and both keys stay.
    h.api.publicKey = previous;
    await h.session.refresh();
    expect((await h.session.authenticate()).ok).toBe(true);
    expect(heldKeys(h)).toEqual({ current, previous });
    expect(await notesFile()).toMatchObject({ keysRefused: null });
    // No time has passed: the grace period still ends 10 minutes from now.
    expect(await h.session.replacementGraceEnd()).toBe(
      new Date(wall.now + REPLACEMENT_GRACE_MS).toISOString(),
    );

    // After the grace period, one more glitch only starts a new wait.
    advance(REPLACEMENT_GRACE_MS);
    h.api.publicKey = FOREIGN_PUBLIC_KEY;
    await h.session.refresh();
    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);
    expect(heldKeys(h)).toEqual({ current, previous });
    expect(await keyFiles()).toEqual([
      CURRENT_KEY_FILE,
      PREVIOUS_KEY_FILE,
      DEVICE_RECORD_FILE,
    ]);
  });

  test("its end is named in UTC while it runs, by the smaller age of both clocks, and null without it (#199)", async () => {
    const plain = harness();
    await existingDevice(plain);
    expect(await plain.session.replacementGraceEnd()).toBeNull();
    memory.removeFolder(folder);

    const h = harness();
    const started = wall.now;
    const { previous, current } = await uncertainSignIn(h);
    const asked = h.api.requests.length;
    const end = new Date(started + REPLACEMENT_GRACE_MS).toISOString();
    expect(await h.session.replacementGraceEnd()).toBe(end);

    advance(REPLACEMENT_GRACE_MS / 2);
    expect(await h.session.replacementGraceEnd()).toBe(end);
    const restarted = await restart(h);
    expect(await restarted.session.replacementGraceEnd()).toBe(end);

    // A wall clock that jumps forward ends no wait early, so the end moves
    // with it.
    wall.now += 60_000;
    expect(await restarted.session.replacementGraceEnd()).toBe(
      new Date(started + REPLACEMENT_GRACE_MS + 60_000).toISOString(),
    );

    // It asks nothing and changes no key.
    expect(restarted.api.requests).toHaveLength(asked);
    expect(heldKeys(restarted)).toEqual({ current, previous });

    advance(REPLACEMENT_GRACE_MS / 2);
    expect(await restarted.session.replacementGraceEnd()).toBeNull();
  });

  test("its end is rounded up, so it is never early (#199)", async () => {
    const h = harness();
    const started = wall.now;
    await uncertainSignIn(h);
    // The monotonic clock counts fractions of a millisecond. Trailing the
    // wall clock by a quarter of one, it ends the grace period at
    // `started + REPLACEMENT_GRACE_MS + 0.25`.
    wall.now += 1;
    mono.now += 0.75;

    expect(await h.session.replacementGraceEnd()).toBe(
      new Date(started + REPLACEMENT_GRACE_MS + 1).toISOString(),
    );
  });

  test("no end is named after a first refusal of both keys during it, because the replacement then stays pending after it (#199)", async () => {
    const h = harness();
    const { previous, current } = await uncertainSignIn(h);

    // A minute in, the API refuses both keys once.
    advance(60_000);
    h.api.publicKey = FOREIGN_PUBLIC_KEY;
    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);
    expect(await notesFile()).toMatchObject({
      keysRefused: { publicKeys: [current, previous] },
    });
    expect(await h.session.replacementGraceEnd()).toBeNull();

    // When the grace period ends, the replacement stays pending, even with
    // the previous key held by the API again: the session asks nothing
    // until the wait for a second round ends.
    advance(REPLACEMENT_GRACE_MS - 60_000);
    h.api.publicKey = previous;
    const asked = h.api.requests.length;
    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);
    expect(h.api.requests).toHaveLength(asked);
    expect(heldKeys(h)).toEqual({ current, previous });
    expect(await h.session.replacementGraceEnd()).toBeNull();

    // Only then does the previous key abandon the replacement.
    advance(60_000);
    expect((await h.session.authenticate()).ok).toBe(true);
    expect(heldKeys(h)).toEqual({ current: previous, previous: null });
    expect(await h.session.replacementGraceEnd()).toBeNull();
  });

  test("after it, the previous key abandons the replacement", async () => {
    const h = harness();
    const { previous } = await uncertainSignIn(h);
    advance(REPLACEMENT_GRACE_MS);

    expect((await h.session.listDevices()).ok).toBe(true);

    expect(h.calls.filter((call) => !call.startsWith("state:"))).toEqual([
      "key.abandon",
    ]);
    expect(heldKeys(h)).toEqual({ current: previous, previous: null });
  });

  describe("while the previous key's token is cached", () => {
    /**
     * Whether the challenge of a connection gets signed, as the account
     * service asks for it: once more after an authentication when a
     * replacement is pending.
     */
    async function connects(h: Harness): Promise<boolean> {
      const first = await h.session.signWebSocketChallenge(challengeFrame());
      if (first.ok || first.reason !== "replacement_pending") {
        return first.ok;
      }
      return (
        (await h.session.authenticate()).ok &&
        (await h.session.signWebSocketChallenge(challengeFrame())).ok
      );
    }

    /** An uncertain sign-in, and a read that cached the previous key's token. */
    async function cachedPreviousToken(
      h: Harness,
    ): Promise<{ previous: string; current: string }> {
      const keys = await uncertainSignIn(h);
      expect((await h.session.listDevices()).ok).toBe(true);
      expect(
        signerOf(h.api, tokenRequests(h.api).at(-1), [
          keys.previous,
          keys.current,
        ]),
      ).toBe(keys.previous);
      return keys;
    }

    test("a connection after a late commit of the sign-in confirms the new key and is signed at once", async () => {
      const h = harness();
      const { current } = await cachedPreviousToken(h);
      // The API commits, ends the tokens of the previous key, and closes the
      // connection.
      advance(5_000);
      h.api.publicKey = current;
      h.api.tokens.clear();

      expect(await connects(h)).toBe(true);

      expect(heldKeys(h)).toEqual({ current, previous: null });
      expect(await recordKey(h)).toBe(current);
      // The token of the new key serves the requests from then on.
      const minted = mints(h);
      expect((await h.session.listDevices()).ok).toBe(true);
      expect(mints(h)).toBe(minted);
    });

    test("a commit of the sign-in between the tries of the two keys confirms the new key and is signed at once, without a refusal", async () => {
      const h = harness();
      const { previous, current } = await cachedPreviousToken(h);
      h.states.length = 0;
      const minted = mints(h);
      // The API refuses the new key, then commits the sign-in, and so refuses
      // the previous key as well.
      h.api.intercept = (request) => {
        if (
          request.path !== "/auth/access-token" ||
          h.api.publicKey !== previous
        ) {
          return undefined;
        }
        const answer = answerApi(h.api, request);
        h.api.publicKey = current;
        h.api.tokens.clear();
        return Promise.resolve(answer);
      };

      expect(await connects(h)).toBe(true);

      expect(
        tokenRequests(h.api)
          .slice(minted)
          .map((request) => signerOf(h.api, request, [previous, current])),
      ).toEqual([current, previous, current]);
      expect(heldKeys(h)).toEqual({ current, previous: null });
      expect(await recordKey(h)).toBe(current);
      expect(h.states).toEqual([]);
      expect(h.session.state().kind).toBe("signed_in");
    });

    test("when the API still refuses the new key after it refused both, the refusal is noted, and nothing is asked during the wait", async () => {
      const h = harness();
      const { previous, current } = await cachedPreviousToken(h);
      const minted = mints(h);
      h.api.publicKey = FOREIGN_PUBLIC_KEY;

      expect(await connects(h)).toBe(false);

      expect(h.session.state().kind).toBe("auth_failed");
      expect(mints(h)).toBe(minted + 3);
      expect(heldKeys(h)).toEqual({ current, previous });

      advance(LOST_KEY_WAIT_MS - 1);
      expect(await connects(h)).toBe(false);
      expect((await h.session.authenticate()).ok).toBe(false);
      expect(mints(h)).toBe(minted + 3);
    });

    test("a connection that drops during the grace period without a commit is signed soon after it ends", async () => {
      const h = harness();
      const { previous } = await uncertainSignIn(h);
      const started = mono.now;
      advance(REPLACEMENT_GRACE_MS - 60_000);
      expect((await h.session.listDevices()).ok).toBe(true);

      // The client waits its longest delays between the attempts.
      for (let attempt = 0; !(await connects(h)); attempt += 1) {
        expect(attempt).toBeLessThan(20);
        advance(backoffDelayMs(attempt));
      }

      const elapsed = mono.now - started;
      expect(elapsed).toBeGreaterThanOrEqual(REPLACEMENT_GRACE_MS);
      expect(elapsed).toBeLessThanOrEqual(
        REPLACEMENT_GRACE_MS + 2 * BACKOFF_MAX_MS,
      );
      expect(heldKeys(h)).toEqual({ current: previous, previous: null });
    });

    test("connections ask the API about the keys at most once in each interval, and requests keep using the cached token", async () => {
      const h = harness();
      await cachedPreviousToken(h);
      const cachedToken = h.api.issued.at(-1);

      // A request does not ask.
      expect((await h.session.listDevices()).ok).toBe(true);
      expect(h.api.issued).toEqual([cachedToken]);

      expect(await connects(h)).toBe(false);
      expect(h.api.issued).toHaveLength(2);

      advance(REPLACEMENT_ASK_INTERVAL_MS - 1);
      expect(await connects(h)).toBe(false);
      expect((await h.session.listDevices()).ok).toBe(true);
      expect(h.api.issued).toHaveLength(2);
      expect(h.api.requests.at(-1)?.authorization).toBe(
        `Bearer ${h.api.issued[1]}`,
      );

      advance(1);
      expect(await connects(h)).toBe(false);
      expect(h.api.issued).toHaveLength(3);
      expect(h.session.state().kind).toBe("signed_in");
    });

    test("a connection that tries every second for as long as the replacement stays pending keeps within the API's limits", async () => {
      // The limits of apps/api/src/auth/device-routes.ts: the access tokens
      // of a device, and the requests of an address for each of the two
      // routes.
      const tokensPerDevice = { max: 30, windowMs: 15 * 60_000 };
      const requestsPerAddress = { max: 60, windowMs: 10 * 60_000 };
      // The new key cannot be discarded, so the replacement also stays
      // pending after the grace period.
      const h = harness(fakeApi(), {}, (store) => ({
        ...store,
        abandonReplacement: () => Promise.reject(new Error("disk full")),
      }));
      const tokensAt: number[] = [];
      const challengesAt: number[] = [];
      /** Notes the time of each token and challenge that `run` costs. */
      async function counted(run: () => Promise<void>): Promise<void> {
        const tokens = h.api.issued.length;
        const challenges = count(h, "POST", "/auth/challenge");
        await run();
        for (let i = tokens; i < h.api.issued.length; i += 1) {
          tokensAt.push(mono.now);
        }
        const asked = count(h, "POST", "/auth/challenge");
        expect(mints(h)).toBe(asked);
        for (let i = challenges; i < asked; i += 1) {
          challengesAt.push(mono.now);
        }
      }

      // The request that caches the token asks about both keys too.
      await counted(async () => {
        await cachedPreviousToken(h);
      });
      expect(tokensAt).toHaveLength(1);
      expect(challengesAt).toHaveLength(2);
      for (let second = 0; second < 32 * 60; second += 1) {
        await counted(async () => {
          expect(await connects(h)).toBe(false);
        });
        advance(1_000);
      }

      /** The most of `times` in any window of the limit. */
      const most = (times: number[], windowMs: number): number =>
        Math.max(
          ...times.map(
            (start) =>
              times.filter((at) => at >= start && at < start + windowMs).length,
          ),
        );
      // One ask in each minute, and the request that cached the token. The
      // rest of each limit is left for the other requests of the device and
      // for the other devices of the address.
      const tokens = most(tokensAt, tokensPerDevice.windowMs);
      expect(tokens).toBeLessThanOrEqual(16);
      expect(tokens).toBeLessThan(tokensPerDevice.max);
      const challenges = most(challengesAt, requestsPerAddress.windowMs);
      expect(challenges).toBeLessThanOrEqual(22);
      expect(challenges).toBeLessThan(requestsPerAddress.max);
      expect(tokensAt.length).toBeGreaterThan(1);
    });

    test("an ask that gets no answer keeps the cached token for the requests", async () => {
      const h = harness();
      const { previous, current } = await cachedPreviousToken(h);
      h.api.intercept = (request) =>
        request.path === "/auth/challenge"
          ? Promise.reject(new Error("offline"))
          : undefined;

      expect(await h.session.authenticate()).toEqual({
        ok: false,
        reason: "no_answer",
      });

      expect((await h.session.listDevices()).ok).toBe(true);
      expect(h.api.issued).toHaveLength(1);
      expect(heldKeys(h)).toEqual({ current, previous });
    });

    test("no ask runs while a sign-in runs, which may still register the new key", async () => {
      const h = harness();
      await cachedPreviousToken(h);
      h.session.signInStarted();

      expect((await h.session.authenticate()).ok).toBe(true);

      expect(h.api.issued).toHaveLength(1);
    });
  });

  async function holdsAcrossRestart(): Promise<void> {
    const h = harness();
    const { previous, current } = await uncertainSignIn(h);

    advance(REPLACEMENT_GRACE_MS / 2);
    const restarted = await restart(h);
    expect((await restarted.session.authenticate()).ok).toBe(true);
    expect(heldKeys(restarted)).toEqual({ current, previous });

    advance(REPLACEMENT_GRACE_MS / 2);
    const later = await restart(restarted);
    expect((await later.session.authenticate()).ok).toBe(true);
    expect(heldKeys(later)).toEqual({ current: previous, previous: null });
  }

  test("it holds across a restart", holdsAcrossRestart);

  describe("on the real file system", REAL_FILE_SYSTEM_TEST, () => {
    onRealFileSystem();

    test("it holds across a restart", holdsAcrossRestart);
  });

  const mayHaveCommitted: SignInOutcome[] = [
    { kind: "failed", reason: "no_answer" },
    { kind: "failed", reason: "server_error" },
    { kind: "failed", reason: "unexpected_response" },
    { kind: "failed", reason: "record_not_saved" },
    // An error that the flow did not expect may come after the request.
    { kind: "failed", reason: "unexpected" },
    ...UNCERTAIN_REFUSAL_CODES.map((apiError): SignInOutcome => ({
      kind: "failed",
      reason: "uncertain_refusal",
      apiError,
    })),
    { kind: "cancelled" },
    { kind: "timed_out" },
  ];

  test.each(
    mayHaveCommitted.map((outcome) => [JSON.stringify(outcome), outcome]),
  )("%s starts it", async (_name, outcome) => {
    const h = harness();
    const { previous, current } = await uncertainSignIn(h, outcome);

    expect(await notesFile()).toMatchObject({
      uncertainSignIn: {
        publicKey: current,
        at: new Date(wall.now).toISOString(),
      },
    });
    h.api.publicKey = previous;
    expect((await h.session.authenticate()).ok).toBe(true);
    expect(heldKeys(h)).toEqual({ current, previous });
  });

  test("a later outcome of an attempt that sent nothing keeps the first time", async () => {
    const h = harness();
    await uncertainSignIn(h);
    const first = await notesFile();
    advance(REPLACEMENT_GRACE_MS / 2);

    h.session.signInStarted();
    const notStarted: SignInOutcome = {
      kind: "failed",
      reason: "replacement_pending",
    };
    await h.session.signInFinished(notStarted);

    expect(await notesFile()).toEqual(first);
  });

  test("a pending replacement seen without an outcome, after a stop during the request, gets it from then", async () => {
    const h = harness();
    const previous = await existingDevice(h);
    const keys = await h.keyStore.replace();

    const restarted = await restart(h);

    expect(await notesFile()).toMatchObject({
      uncertainSignIn: { publicKey: keys.current.publicKey },
    });
    expect((await restarted.session.authenticate()).ok).toBe(true);
    expect(heldKeys(restarted)).toEqual({
      current: keys.current.publicKey,
      previous,
    });
  });
});

describe("note times", () => {
  const YEAR_MS = 365 * 24 * 60 * 60_000;

  async function writeNotes(notes: Record<string, unknown>): Promise<void> {
    await writeText(
      SESSION_NOTES_FILE,
      JSON.stringify({
        version: 1,
        removal: null,
        uncertainSignIn: null,
        keysRefused: null,
        ...notes,
      }),
    );
  }

  test("a grace period dated a year ahead counts from now, and is rewritten", async () => {
    const h = harness();
    const { previous, current } = await pendingReplacement(h);
    await writeNotes({
      uncertainSignIn: {
        publicKey: current,
        at: new Date(wall.now + YEAR_MS).toISOString(),
      },
    });
    h.api.publicKey = previous;

    const restarted = await restart(h);

    expect(await notesFile()).toMatchObject({
      uncertainSignIn: { at: new Date(wall.now).toISOString() },
    });
    expect((await restarted.session.authenticate()).ok).toBe(true);
    expect(heldKeys(restarted)).toEqual({ current, previous });
    // It ends 10 minutes from now, not in a year.
    advance(REPLACEMENT_GRACE_MS);
    await restarted.session.refresh();
    expect((await restarted.session.authenticate()).ok).toBe(true);
    expect(heldKeys(restarted)).toEqual({ current: previous, previous: null });
    expect(
      (await restarted.session.signWebSocketChallenge(challengeFrame())).ok,
    ).toBe(true);
  });

  test("a first refusal dated a year ahead counts from now, and is rewritten", async () => {
    const h = harness();
    const { previous, current } = await pendingReplacement(h);
    await writeNotes({
      keysRefused: {
        publicKeys: [current, previous],
        at: new Date(wall.now + YEAR_MS).toISOString(),
      },
    });
    h.api.publicKey = FOREIGN_PUBLIC_KEY;

    const restarted = await restart(h);

    expect(await notesFile()).toMatchObject({
      keysRefused: { at: new Date(wall.now).toISOString() },
    });
    expect(await restarted.session.authenticate()).toEqual(AUTH_FAILED);
    advance(LOST_KEY_WAIT_MS);
    expect(await restarted.session.authenticate()).toEqual({
      ok: false,
      reason: "key_lost",
    });
  });

  test("a first refusal older than a day no longer counts: the wait starts again", async () => {
    const h = harness();
    const { previous, current } = await pendingReplacement(h);
    await writeNotes({
      keysRefused: {
        publicKeys: [current, previous],
        at: new Date(wall.now - KEYS_REFUSED_MAX_AGE_MS).toISOString(),
      },
    });
    h.api.publicKey = FOREIGN_PUBLIC_KEY;
    const restarted = await restart(h);

    expect(await restarted.session.authenticate()).toEqual(AUTH_FAILED);

    expect(heldKeys(restarted)).toEqual({ current, previous });
    expect(await notesFile()).toMatchObject({
      keysRefused: { at: new Date(wall.now).toISOString() },
    });
  });

  test("a first refusal older than a day names no end of the wait, and the round that starts the wait again names its end (#303)", async () => {
    const h = harness();
    const { previous, current } = await pendingReplacement(h);
    await writeNotes({
      // The grace period of the sign-in ended long ago.
      uncertainSignIn: {
        publicKey: current,
        at: new Date(wall.now - REPLACEMENT_GRACE_MS).toISOString(),
      },
      keysRefused: {
        publicKeys: [current, previous],
        at: new Date(wall.now - KEYS_REFUSED_MAX_AGE_MS).toISOString(),
      },
    });
    h.api.publicKey = FOREIGN_PUBLIC_KEY;
    const restarted = await restart(h);

    expect(await restarted.session.lostKeyWaitEnd()).toBeNull();
    expect(await restarted.session.authenticate()).toEqual(AUTH_FAILED);
    expect(await restarted.session.lostKeyWaitEnd()).toBe(
      new Date(wall.now + LOST_KEY_WAIT_MS).toISOString(),
    );
  });

  test("a first refusal that the computer slept through for days names the end of the rounds that it still holds back, and the round after it names the end of the new wait (#303)", async () => {
    const h = harness();
    await pendingReplacement(h);
    h.api.publicKey = FOREIGN_PUBLIC_KEY;
    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);

    // Three days of sleep: the wall clock runs, the monotonic clock stops,
    // so the smaller age is still 0, and no round runs for 10 minutes.
    wall.now += 3 * 24 * 60 * 60_000;
    const held = new Date(wall.now + LOST_KEY_WAIT_MS).toISOString();
    expect(await h.session.lostKeyWaitEnd()).toBe(held);
    const asked = h.api.requests.length;
    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);
    expect(h.api.requests).toHaveLength(asked);
    expect(await h.session.lostKeyWaitEnd()).toBe(held);

    // Then a round runs; the refusal is too old, so it starts the wait
    // again, with a new end.
    advance(LOST_KEY_WAIT_MS);
    expect(await h.session.lostKeyWaitEnd()).toBeNull();
    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);
    expect(h.api.requests.length).toBeGreaterThan(asked);
    expect(await h.session.lostKeyWaitEnd()).toBe(
      new Date(wall.now + LOST_KEY_WAIT_MS).toISOString(),
    );
  });

  test("a first refusal during the grace period of an uncertain sign-in names the later end, the grace period's or the wait's, because a round deletes nothing before both ended (#303)", async () => {
    const h = harness();
    const { previous, current } = await pendingReplacement(h);
    const start = wall.now;
    // The grace period began 5 minutes after the first refusal.
    await writeNotes({
      uncertainSignIn: {
        publicKey: current,
        at: new Date(start).toISOString(),
      },
      keysRefused: {
        publicKeys: [current, previous],
        at: new Date(start - LOST_KEY_WAIT_MS / 2).toISOString(),
      },
    });
    h.api.publicKey = FOREIGN_PUBLIC_KEY;
    const restarted = await restart(h);
    const graceEnd = new Date(start + REPLACEMENT_GRACE_MS).toISOString();
    expect(await restarted.session.lostKeyWaitEnd()).toBe(graceEnd);

    // The wait alone has ended: a round deletes nothing yet.
    advance(LOST_KEY_WAIT_MS / 2);
    expect(await restarted.session.authenticate()).toEqual(AUTH_FAILED);
    expect(heldKeys(restarted)).toEqual({ current, previous });
    expect(await restarted.session.lostKeyWaitEnd()).toBe(graceEnd);

    // Both have ended: no end, and the next round that refuses both keys
    // deletes them.
    advance(REPLACEMENT_GRACE_MS - LOST_KEY_WAIT_MS / 2);
    expect(await restarted.session.lostKeyWaitEnd()).toBeNull();
    expect(await restarted.session.authenticate()).toEqual({
      ok: false,
      reason: "key_lost",
    });
  });

  test("when the grace period ends later than the wait, a wall clock that jumps forward moves the end with it, because the grace period too ends only by both clocks (#303)", async () => {
    const h = harness();
    const { previous, current } = await pendingReplacement(h);
    const start = wall.now;
    // The grace period began 5 minutes after the first refusal.
    await writeNotes({
      uncertainSignIn: {
        publicKey: current,
        at: new Date(start).toISOString(),
      },
      keysRefused: {
        publicKeys: [current, previous],
        at: new Date(start - LOST_KEY_WAIT_MS / 2).toISOString(),
      },
    });
    h.api.publicKey = FOREIGN_PUBLIC_KEY;
    const restarted = await restart(h);
    expect(await restarted.session.lostKeyWaitEnd()).toBe(
      new Date(start + REPLACEMENT_GRACE_MS).toISOString(),
    );

    // The wall clock jumps a minute forward; the monotonic clock does not.
    wall.now += 60_000;
    const end = new Date(start + REPLACEMENT_GRACE_MS + 60_000).toISOString();
    expect(await restarted.session.lostKeyWaitEnd()).toBe(end);

    // A round a millisecond before that end deletes nothing, and the end
    // stays; at the end no end is named, and the next round that refuses
    // both keys deletes them.
    advance(REPLACEMENT_GRACE_MS - 1);
    expect(await restarted.session.authenticate()).toEqual(AUTH_FAILED);
    expect(heldKeys(restarted)).toEqual({ current, previous });
    expect(await restarted.session.lostKeyWaitEnd()).toBe(end);
    advance(1);
    expect(await restarted.session.lostKeyWaitEnd()).toBeNull();
    expect(await restarted.session.authenticate()).toEqual({
      ok: false,
      reason: "key_lost",
    });
  });

  test("a first refusal that the computer slept through for days is too old, also while the application runs", async () => {
    const h = harness();
    const { previous, current } = await pendingReplacement(h);
    h.api.publicKey = FOREIGN_PUBLIC_KEY;
    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);

    // Three days of sleep: the wall clock runs, the monotonic clock stops.
    wall.now += 3 * 24 * 60 * 60_000;
    // Ten minutes awake, then one glitch round.
    advance(LOST_KEY_WAIT_MS);
    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);

    expect(heldKeys(h)).toEqual({ current, previous });
    expect(await keyFiles()).toEqual([
      CURRENT_KEY_FILE,
      PREVIOUS_KEY_FILE,
      DEVICE_RECORD_FILE,
    ]);
    expect(await notesFile()).toMatchObject({
      keysRefused: { at: new Date(wall.now).toISOString() },
    });
  });

  test("while the application runs, a wall clock that jumps forward ends no wait", async () => {
    const h = harness();
    const { previous, current } = await pendingReplacement(h);
    h.api.publicKey = FOREIGN_PUBLIC_KEY;
    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);

    wall.now += LOST_KEY_WAIT_MS;
    await h.session.refresh();
    expect(await h.session.authenticate()).toEqual(AUTH_FAILED);
    expect(heldKeys(h)).toEqual({ current, previous });

    mono.now += LOST_KEY_WAIT_MS;
    expect(await h.session.authenticate()).toEqual({
      ok: false,
      reason: "key_lost",
    });

    // The same for the grace period.
    memory.removeFolder(folder);
    const graced = harness();
    const keys = await pendingReplacement(graced, { inGrace: true });
    graced.api.publicKey = keys.previous;
    wall.now += REPLACEMENT_GRACE_MS;
    expect((await graced.session.authenticate()).ok).toBe(true);
    expect(heldKeys(graced)).toEqual(keys);
  });
});

describe("tokens, clocks, and late refusals", () => {
  test("a cached token ends by the wall clock too, which runs while the computer sleeps", async () => {
    const h = harness();
    await existingDevice(h);
    await h.session.listDevices();

    wall.now += ACCESS_TOKEN_LIFETIME_MS - ACCESS_TOKEN_RENEW_MARGIN_MS;
    await h.session.listDevices();

    expect(mints(h)).toBe(2);
  });

  test("a refusal for another device, for example a late close of a replaced device's connection, is ignored", async () => {
    const h = harness();
    await existingDevice(h);

    const answer = await h.session.deviceRefused(
      "device_revoked",
      OTHER_DEVICE_ID,
    );

    expect(answer).toMatchObject({
      state: { kind: "signed_in" },
      refusal: "stands",
    });
    expect(await keyFiles()).toEqual([CURRENT_KEY_FILE, DEVICE_RECORD_FILE]);
    expect(
      (await h.session.deviceRefused("sign_in_required", OTHER_DEVICE_ID)).state
        .kind,
    ).toBe("signed_in");
  });

  test.each(["auth_failed", "sign_in_required"] as const)(
    "a late %s of a connection that signed with the key that a renewal replaced leaves the device signed in, and one about the new key holds",
    async (code) => {
      const h = harness();
      await existingDevice(h);
      h.session.signInStarted();
      expect(
        (await h.session.signWebSocketChallenge(challengeFrame())).ok,
      ).toBe(true);
      const keys = await h.keyStore.replace();
      await h.records.write(deviceRecord(keys.current.publicKey));
      await h.keyStore.confirmReplacement();
      await h.session.signInFinished({ kind: "signed_in" });

      expect(await h.session.deviceRefused(code, DEVICE_ID)).toMatchObject({
        state: { kind: "signed_in" },
        refusal: "key_replaced",
      });

      expect(
        (await h.session.signWebSocketChallenge(challengeFrame())).ok,
      ).toBe(true);
      expect(await h.session.deviceRefused(code, DEVICE_ID)).toMatchObject({
        state: { kind: code },
        refusal: "stands",
      });
    },
  );

  test("a refusal that a sign-in ends before the session answers is over", async () => {
    let onRead: () => void = () => undefined;
    const h: Harness = harness(undefined, {
      deviceRecords: {
        read: () => {
          onRead();
          return h.records.read();
        },
        write: (record) => h.records.write(record),
        delete: () => h.records.delete(),
      },
    });
    await existingDevice(h);
    await h.session.signWebSocketChallenge(challengeFrame());
    h.session.signInStarted();

    // The second read is the one for the state after the refusal.
    let reads = 0;
    let finished: Promise<unknown> = Promise.resolve();
    onRead = () => {
      reads += 1;
      if (reads === 2) {
        finished = h.session.signInFinished({ kind: "signed_in" });
      }
    };
    expect(
      await h.session.deviceRefused("auth_failed", DEVICE_ID),
    ).toMatchObject({ state: { kind: "signed_in" }, refusal: "ended" });
    await finished;
    expect(h.session.state().kind).toBe("signed_in");
  });

  test("a refusal of a connection that signed with the previous key holds while the device still holds that key", async () => {
    const h = harness();
    await existingDevice(h);
    h.session.signInStarted();
    await h.session.signWebSocketChallenge(challengeFrame());
    // The code arrived, and the API has not answered the sign-in yet.
    await h.keyStore.replace();

    expect(
      (await h.session.deviceRefused("auth_failed", DEVICE_ID)).state.kind,
    ).toBe("auth_failed");
  });

  test("a late device_revoked of a connection that signed with the key that a renewal replaced still revokes the device", async () => {
    const h = harness();
    await existingDevice(h);
    h.session.signInStarted();
    await h.session.signWebSocketChallenge(challengeFrame());
    const keys = await h.keyStore.replace();
    await h.records.write(deviceRecord(keys.current.publicKey));
    await h.keyStore.confirmReplacement();
    await h.session.signInFinished({ kind: "signed_in" });

    expect(
      (await h.session.deviceRefused("device_revoked", DEVICE_ID)).state.kind,
    ).toBe("revoked");
    expect(heldKeys(h)).toBeNull();
  });

  test("a sign-out made while a sign-in ran holds after that sign-in succeeds", async () => {
    const h = harness();
    await existingDevice(h);
    h.session.signInStarted();
    // The flow got the code and replaced the key; the person signs out.
    const keys = await h.keyStore.replace();
    expect((await h.session.signOut()).ok).toBe(true);
    // The flow's `200`: the record with the new key, then the confirmation.
    await h.records.write(deviceRecord(keys.current.publicKey));
    await h.keyStore.confirmReplacement();

    expect((await h.session.signInFinished({ kind: "signed_in" })).kind).toBe(
      "signed_out",
    );
    expect(await readText(SIGN_OUT_MARKER_FILE)).toContain(
      keys.current.publicKey,
    );
  });

  // #233: the reads of a signed-in device go on during the browser part of
  // a renewal, so one may still mint with the previous key when the code
  // arrives and the flow replaces the key.
  test.each([
    ["auth_failed", "ok"],
    ["sign_in_required", "sign_in_required"],
  ] as const)(
    "a %s refusal of the previous key that arrives after a renewal replaced it changes nothing",
    async (_code, deviceState) => {
      const api = fakeApi();
      const h = harness(api);
      await existingDevice(h);
      api.deviceState = deviceState;
      h.session.signInStarted();
      // `auth_failed` is the API's answer after the renewal committed, and
      // `sign_in_required` its answer before, which arrives late.
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      api.intercept = (request) => {
        if (request.path !== "/auth/access-token") {
          return undefined;
        }
        if (deviceState === "sign_in_required") {
          const answer = answerApi(api, request);
          return gate.then(() => answer);
        }
        return gate.then(() => answerApi(api, request));
      };
      const reading = h.session.listDevices();
      await waitForRequest(h, "POST", "/auth/access-token");

      // What the flow does once the code arrived: it replaces the key, the
      // API commits the renewal and holds only the new key, and the flow
      // writes the record and confirms the replacement.
      const keys = await h.keyStore.replace();
      api.publicKey = keys.current.publicKey;
      api.deviceState = "ok";
      await h.records.write(deviceRecord(keys.current.publicKey));
      await h.keyStore.confirmReplacement();
      expect((await h.session.signInFinished({ kind: "signed_in" })).kind).toBe(
        "signed_in",
      );
      h.calls.length = 0;
      release();

      expect(await reading).toEqual({ ok: false, reason: "no_device" });
      expect(h.session.state().kind).toBe("signed_in");
      expect(h.calls).toEqual([]);
      expect(heldKeys(h)).toEqual({
        current: keys.current.publicKey,
        previous: null,
      });
      api.intercept = null;
      expect((await h.session.listDevices()).ok).toBe(true);
      expect(
        signerOf(api, tokenRequests(api).at(-1), [keys.current.publicKey]),
      ).toBe(keys.current.publicKey);
    },
  );

  /**
   * Holds the answer of the next token request, made when it arrives, until
   * the result is called.
   */
  function holdTokenAnswer(
    api: FakeApi,
    answer: (request: ApiRequest) => Response = (request) =>
      answerApi(api, request),
  ): () => void {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.intercept = (request) => {
      if (request.path !== "/auth/access-token") {
        return undefined;
      }
      api.intercept = null;
      const made = answer(request);
      return gate.then(() => made);
    };
    return () => release();
  }

  test("requests that start after a renewal share a new token of the new key while the previous key's token request is on its way", async () => {
    const h = harness();
    await existingDevice(h);
    h.session.signInStarted();
    const release = holdTokenAnswer(h.api, () => errorAnswer("auth_failed"));
    const before = h.session.listDevices();
    await waitForRequest(h, "POST", "/auth/access-token");

    // The code arrives: the flow replaces the key and the API commits it.
    const keys = await h.keyStore.replace();
    h.api.publicKey = keys.current.publicKey;
    await h.records.write(deviceRecord(keys.current.publicKey));
    await h.keyStore.confirmReplacement();
    await h.session.signInFinished({ kind: "signed_in" });
    const read = h.session.listDevices();
    const write = h.session.liftRegistrationLock();
    release();

    expect(await before).toEqual({ ok: false, reason: "no_device" });
    expect((await read).ok).toBe(true);
    // The fake API does not have this route, so it answered the write itself.
    expect(await write).toEqual({
      ok: false,
      reason: "refused",
      code: "not_found",
    });
    expect(mints(h)).toBe(2);
    expect(
      signerOf(h.api, tokenRequests(h.api).at(-1), [keys.current.publicKey]),
    ).toBe(keys.current.publicKey);
    expect(h.session.state().kind).toBe("signed_in");
  });

  test.each([
    ["names the new key", true],
    ["still names the previous key", false],
  ])(
    "a late device_revoked of the previous key still revokes the device after the key was replaced, while the record %s",
    async (_record, recordWritten) => {
      // A revocation names the device, not the key.
      const api = fakeApi();
      const h = harness(api);
      await existingDevice(h);
      h.session.signInStarted();
      api.deviceState = "revoked";
      const release = holdTokenAnswer(api);
      const reading = h.session.listDevices();
      await waitForRequest(h, "POST", "/auth/access-token");
      const keys = await h.keyStore.replace();
      if (recordWritten) {
        await h.records.write(deviceRecord(keys.current.publicKey));
      }
      release();

      expect(await reading).toEqual({
        ok: false,
        reason: "refused",
        code: "device_revoked",
      });
      expect(h.session.state().kind).toBe("revoked");
      expect(heldKeys(h)).toBeNull();
    },
  );

  test("a device_revoked of the current device applies at once, also while a read of the device record does not finish", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    api.deviceState = "revoked";
    const release = holdTokenAnswer(api);
    const reading = h.session.listDevices();
    await waitForRequest(h, "POST", "/auth/access-token");
    let readOn: () => void = () => undefined;
    const slowDisk = new Promise<void>((resolve) => {
      readOn = resolve;
    });
    h.readRecord = () => slowDisk.then(() => h.records.read());
    release();

    await vi.waitFor(
      () => {
        expect(h.session.state().kind).toBe("revoked");
        expect(heldKeys(h)).toBeNull();
      },
      { timeout: 4_000, interval: 5 },
    );

    readOn();
    expect(await reading).toEqual({
      ok: false,
      reason: "refused",
      code: "device_revoked",
    });
  });

  /**
   * What the sign-in flow does once the API registered a new device: it
   * writes the record, which names the key that it stored before.
   */
  async function otherDeviceRegistered(
    h: Harness,
    publicKey: string,
  ): Promise<void> {
    await h.records.write({
      ...deviceRecord(publicKey),
      deviceId: OTHER_DEVICE_ID,
    });
    await h.session.signInFinished({ kind: "signed_in" });
  }

  /** The session is signed in as the new device, also after a restart. */
  async function expectOtherDevice(
    h: Harness,
    publicKey: string,
  ): Promise<void> {
    const signedIn = {
      kind: "signed_in",
      account: { deviceId: OTHER_DEVICE_ID },
    };
    expect(h.session.state()).toMatchObject(signedIn);
    expect(heldKeys(h)).toEqual({ current: publicKey, previous: null });
    expect((await h.session.signWebSocketChallenge(challengeFrame())).ok).toBe(
      true,
    );
    expect((await restart(h)).session.state()).toMatchObject(signedIn);
  }

  describe.each([
    ["whose record was deleted", false],
    ["whose record could not be deleted", true],
  ])("an earlier device %s", (_record, recordHeld) => {
    test.each([
      "while the key of a new device is stored",
      "while the server registers a new device",
      "after the sign-in of a new device got no answer",
      "after a new device was registered",
    ] as const)("a late device_revoked changes nothing %s", async (moment) => {
      if (recordHeld) {
        // Another program, for example a virus scanner, holds the file.
        fileSystem = {
          ...memory,
          unlink: (file) =>
            path.basename(file) === DEVICE_RECORD_FILE
              ? Promise.reject(fileError("EBUSY", "unlink", file))
              : memory.unlink(file),
        };
      }
      const h = harness();
      await existingDevice(h);
      const release = holdTokenAnswer(h.api, () =>
        errorAnswer("device_revoked"),
      );
      const reading = h.session.listDevices();
      await waitForRequest(h, "POST", "/auth/access-token");
      const answerLate = async (at: typeof moment): Promise<void> => {
        if (at === moment) {
          release();
          await reading;
        }
      };
      // The close of the connection brings the revocation first, and the
      // person signs in again at once.
      await h.session.deviceRefused("device_revoked", DEVICE_ID);
      expect(h.session.state().kind).toBe("revoked");
      expect(await keyFiles()).toEqual(recordHeld ? [DEVICE_RECORD_FILE] : []);
      h.calls.length = 0;

      h.session.signInStarted();
      const storing = h.keyStore.create({ kind: "system" });
      await answerLate("while the key of a new device is stored");
      const { publicKey } = await storing;
      await answerLate("while the server registers a new device");
      if (moment === "after the sign-in of a new device got no answer") {
        // The flow keeps the key, which the API may hold, and sends it again
        // with the next attempt (#153).
        await h.session.signInFinished({ kind: "failed" });
        await answerLate(moment);
        h.session.signInStarted();
      }
      await otherDeviceRegistered(h, publicKey);
      await answerLate("after a new device was registered");

      await expectOtherDevice(h, publicKey);
      expect(h.calls).toEqual(["state:signed_in"]);
      expect(await reading).toEqual({ ok: false, reason: "no_device" });
    });
  });

  test.each([
    [
      "cannot be read after a renewal replaced its key",
      true,
      () => Promise.reject(new Error("EBUSY")),
    ],
    [
      "is corrupt after a renewal replaced its key",
      true,
      () => Promise.resolve({ kind: "corrupt" } as const),
    ],
    [
      "is gone while its key is still held",
      false,
      () => Promise.resolve({ kind: "none" } as const),
    ],
  ])(
    "a late device_revoked still revokes the device when its record %s",
    async (_record, renewed, readRecord) => {
      const h = harness();
      await existingDevice(h);
      const release = holdTokenAnswer(h.api, () =>
        errorAnswer("device_revoked"),
      );
      const reading = h.session.listDevices();
      await waitForRequest(h, "POST", "/auth/access-token");
      if (renewed) {
        h.session.signInStarted();
        await h.keyStore.replace();
      }
      h.readRecord = readRecord;
      release();

      expect(await reading).toEqual({
        ok: false,
        reason: "refused",
        code: "device_revoked",
      });
      expect(h.session.state().kind).toBe("revoked");
      expect(heldKeys(h)).toBeNull();
    },
  );

  test("a late answer to the removal of an earlier device keeps the device that was registered after it", async () => {
    const h = harness();
    await existingDevice(h);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const revokePath = `/devices/${DEVICE_ID}/revoke`;
    h.api.intercept = (request) =>
      request.path === revokePath ? gate.then(() => noContent()) : undefined;
    const removing = h.session.removeDevice();
    await waitForRequest(h, "POST", revokePath);
    // The revocation closes the connection before its own answer arrives.
    await h.session.deviceRefused("device_revoked", DEVICE_ID);
    h.session.signInStarted();
    const { publicKey } = await h.keyStore.create({ kind: "system" });
    await otherDeviceRegistered(h, publicKey);
    h.calls.length = 0;
    release();

    expect(await removing).toEqual({ ok: true, value: "removed" });
    await expectOtherDevice(h, publicKey);
    expect(h.calls).toEqual([]);
  });

  test("a sign_in_required that meets a new device while the record is read again does not refuse the new device", async () => {
    const h = harness();
    await existingDevice(h);
    const release = holdTokenAnswer(h.api, () =>
      errorAnswer("sign_in_required"),
    );
    const reading = h.session.listDevices();
    await waitForRequest(h, "POST", "/auth/access-token");
    let publicKey = "";
    h.readRecord = async () => {
      h.readRecord = () => h.records.read();
      h.session.signInStarted();
      await h.keyStore.delete();
      ({ publicKey } = await h.keyStore.create({ kind: "system" }));
      await otherDeviceRegistered(h, publicKey);
      return h.records.read();
    };
    release();
    const answer = await reading;

    await expectOtherDevice(h, publicKey);
    expect(answer).toEqual({ ok: false, reason: "no_device" });
  });

  test("a late rate_limited of the previous key's token request after the key was replaced keeps its wait", async () => {
    // It says nothing about the key, and its wait still reaches the caller.
    const h = harness();
    await existingDevice(h);
    h.session.signInStarted();
    const release = holdTokenAnswer(h.api, () => {
      const answer = errorAnswer("rate_limited");
      answer.headers.set("retry-after", "60");
      return answer;
    });
    const reading = h.session.listDevices();
    await waitForRequest(h, "POST", "/auth/access-token");
    const keys = await h.keyStore.replace();
    await h.records.write(deviceRecord(keys.current.publicKey));
    release();

    expect(await reading).toEqual({
      ok: false,
      reason: "refused",
      code: "rate_limited",
      retryAfterSeconds: 60,
    });
  });

  test.each(["auth_failed", "sign_in_required"] as const)(
    "a late %s of a key whose record and keys This is not me deleted meanwhile changes nothing",
    async (code) => {
      const api = fakeApi();
      const h = harness(api);
      await existingDevice(h);
      const release = holdTokenAnswer(api, () => errorAnswer(code));
      const reading = h.session.listDevices();
      await waitForRequest(h, "POST", "/auth/access-token");
      await h.records.delete();
      await h.keyStore.delete();
      h.calls.length = 0;
      release();

      expect(await reading).toEqual({ ok: false, reason: "no_device" });
      expect(h.calls.filter((call) => !call.startsWith("state:"))).toEqual([]);
      expect(await keyFiles()).toEqual([]);
      expect(await h.markers.read()).toEqual({ kind: "none" });

      // No refusal was kept: the next device of this installation mints
      // a token at once.
      const key = await h.keyStore.create({ kind: "system" });
      await h.records.write(deviceRecord(key.publicKey));
      api.publicKey = key.publicKey;
      expect((await h.session.listDevices()).ok).toBe(true);
      expect(h.session.state().kind).toBe("signed_in");
    },
  );

  test.each(["auth_failed", "sign_in_required"] as const)(
    "a late %s of the previous key after the pending replacement was confirmed meanwhile changes nothing",
    async (code) => {
      const api = fakeApi();
      const h = harness(api);
      const { previous, current } = await pendingReplacement(h);
      // The API holds the previous key: the new key is refused first, and the
      // previous key's token request waits. `auth_failed` is the API's answer
      // once it holds only the new key, and `sign_in_required` its answer
      // before, which arrives late.
      api.publicKey = previous;
      if (code === "sign_in_required") {
        api.deviceState = "sign_in_required";
      }
      let tokenRequestsSeen = 0;
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      api.intercept = (request) => {
        if (request.path !== "/auth/access-token") {
          return undefined;
        }
        tokenRequestsSeen += 1;
        if (tokenRequestsSeen !== 2) {
          return undefined;
        }
        if (code === "sign_in_required") {
          const answer = answerApi(api, request);
          return gate.then(() => answer);
        }
        return gate.then(() => answerApi(api, request));
      };
      const reading = h.session.listDevices();
      await waitForRequest(h, "POST", "/auth/access-token", 2);
      expect(
        signerOf(api, tokenRequests(api).at(-1), [current, previous]),
      ).toBe(previous);

      // Meanwhile the new key was proven and confirmed, for example by a
      // late commit of the uncertain sign-in, and the API holds only it.
      api.publicKey = current;
      api.deviceState = "ok";
      await h.records.write(deviceRecord(current));
      await h.keyStore.confirmReplacement();
      h.calls.length = 0;
      release();

      expect(await reading).toEqual({ ok: false, reason: "no_device" });
      expect(h.calls.filter((call) => !call.startsWith("state:"))).toEqual([]);
      expect(heldKeys(h)).toEqual({ current, previous: null });
      expect((await notesFile())?.["keysRefused"] ?? null).toBeNull();
      api.intercept = null;
      expect((await h.session.listDevices()).ok).toBe(true);
      expect(h.session.state().kind).toBe("signed_in");
    },
  );
});

describe("remove this device", () => {
  test("removalAsksApi says whether removeDevice sends a request, also when a refused sign-in with another GitHub account hides a refusal (#198)", async () => {
    const revokePath = `/devices/${DEVICE_ID}/revoke`;
    const MISMATCH: SignInOutcome = {
      kind: "refused",
      code: "device_account_mismatch",
    };

    // Signed in, and a refused sign-in with another account alone (#149):
    // the key still works, so the removal asks the API.
    {
      const api = fakeApi();
      const h = harness(api);
      await existingDevice(h);
      expect(await h.session.removalAsksApi()).toBe(true);
      await h.session.signInFinished(MISMATCH);
      expect(h.session.state().kind).toBe("account_mismatch");
      const asked = api.requests.length;
      expect(await h.session.removalAsksApi()).toBe(true);
      // It sends nothing itself.
      expect(api.requests).toHaveLength(asked);
      expect(await h.session.removeDevice()).toEqual({
        ok: true,
        value: "removed",
      });
      expect(count(h, "POST", revokePath)).toBe(1);
    }

    // A refusal of the API and then a refused sign-in with another account,
    // in both orders: the state names the mismatch, without `signedOut`,
    // but the refusal still stops the mint, so nothing is sent.
    for (const code of ["sign_in_required", "auth_failed"] as const) {
      for (const order of ["refusal first", "mismatch first"] as const) {
        memory.removeFolder(folder);
        const api = fakeApi();
        const h = harness(api);
        await existingDevice(h);
        if (order === "refusal first") {
          await h.session.deviceRefused(code, DEVICE_ID);
          await h.session.signInFinished(MISMATCH);
        } else {
          // A WebSocket close while the mismatch is shown.
          await h.session.signInFinished(MISMATCH);
          await h.session.deviceRefused(code, DEVICE_ID);
        }
        const name = `${code}, ${order}`;
        expect(h.session.state(), name).toEqual({
          kind: "account_mismatch",
          account: expect.objectContaining({ deviceId: DEVICE_ID }),
        });
        const asked = api.requests.length;
        expect(await h.session.removalAsksApi(), name).toBe(false);
        expect(await h.session.removeDevice(), name).toMatchObject({
          ok: false,
          reason: "refused",
          code,
        });
        expect(api.requests, name).toHaveLength(asked);
      }
    }

    // Signed out, the removal never asks either.
    memory.removeFolder(folder);
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    await h.session.signOut();
    const asked = api.requests.length;
    expect(await h.session.removalAsksApi()).toBe(false);
    expect(await h.session.removeDevice()).toEqual({
      ok: false,
      reason: "signed_out",
    });
    expect(api.requests).toHaveLength(asked);

    // Also with a pending key replacement, which a mint would resolve.
    memory.removeFolder(folder);
    const pendingApi = fakeApi();
    const pending = harness(pendingApi);
    const keys = await pendingReplacement(pending);
    // Offline, so the sign-out report does not resolve the replacement.
    pendingApi.intercept = () => Promise.reject(new TypeError("offline"));
    await pending.session.signOut();
    pendingApi.intercept = null;
    expect(heldKeys(pending)).toEqual(keys);
    const sent = pendingApi.requests.length;
    expect(await pending.session.removalAsksApi()).toBe(false);
    expect(await pending.session.removeDevice()).toEqual({
      ok: false,
      reason: "signed_out",
    });
    expect(pendingApi.requests).toHaveLength(sent);
  });

  test("an offline removal is noted, blocks every other use of the key, holds across a restart, and is retried by refresh", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    await h.session.listDevices();
    const revokePath = `/devices/${DEVICE_ID}/revoke`;
    api.intercept = (request) =>
      request.path === revokePath
        ? Promise.reject(new TypeError("offline"))
        : undefined;

    expect(await h.session.removeDevice()).toEqual({
      ok: true,
      value: "pending",
    });
    expect(await notesFile()).toMatchObject({
      removal: { deviceId: DEVICE_ID },
    });
    expect(h.session.state()).toMatchObject({ kind: "removal_pending" });

    // The key serves only the removal: nothing else reaches the API.
    const asked = api.requests.length;
    const blocked = { ok: false, reason: "removal_pending" };
    expect(await h.session.listDevices()).toEqual(blocked);
    expect(await h.session.authenticate()).toEqual(blocked);
    expect(
      await h.session.request({
        route: AUTH_ROUTES.listDevices,
        answer: "empty",
      }),
    ).toEqual(blocked);
    expect(await h.session.signWebSocketChallenge(challengeFrame())).toEqual(
      blocked,
    );
    expect(api.requests).toHaveLength(asked);

    // A restart keeps it pending, and its refresh retries the removal.
    const restarted = await restart(h);
    expect(count(restarted, "POST", revokePath)).toBe(2);
    expect(restarted.session.state()).toMatchObject({
      kind: "removal_pending",
    });
    expect(await restarted.session.listDevices()).toEqual(blocked);
    expect(await keyFiles()).toEqual([CURRENT_KEY_FILE, DEVICE_RECORD_FILE]);

    api.intercept = null;
    expect((await restarted.session.refresh()).kind).toBe("removed");
    expect(api.revokedReason).toBe("removed");
    expect(await keyFiles()).toEqual([]);
    expect(await notesFile()).toBeNull();
  });

  test("a removal noted while a request is on its way stops the request's retry after a 401", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    await h.session.listDevices();
    const revokePath = `/devices/${DEVICE_ID}/revoke`;
    // The first request waits for the test; a retry would get its answer.
    let answerList: ((response: Response) => void) | undefined;
    api.intercept = (request) => {
      if (request.path === revokePath) {
        return Promise.reject(new TypeError("offline"));
      }
      if (request.path === "/devices" && answerList === undefined) {
        return new Promise<Response>((resolve) => {
          answerList = resolve;
        });
      }
      return undefined;
    };

    const reading = h.session.request({
      route: AUTH_ROUTES.listDevices,
      answer: "empty",
    });
    await waitForRequest(h, "GET", "/devices", 2);
    expect(await h.session.removeDevice()).toEqual({
      ok: true,
      value: "pending",
    });
    const minted = mints(h);
    answerList?.(errorAnswer("unauthorized"));

    expect(await reading).toEqual({ ok: false, reason: "removal_pending" });
    // No new token: the key serves only the removal.
    expect(mints(h)).toBe(minted);
    expect(count(h, "GET", "/devices")).toBe(2);
  });

  test("a sign-out or a sign-in ends a pending removal", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    api.intercept = (request) =>
      request.path.endsWith("/revoke")
        ? Promise.reject(new TypeError("offline"))
        : undefined;
    expect((await h.session.removeDevice()).ok).toBe(true);

    expect((await h.session.signInFinished({ kind: "signed_in" })).kind).toBe(
      "signed_in",
    );
    expect(await notesFile()).toBeNull();

    expect((await h.session.removeDevice()).ok).toBe(true);
    expect(await notesFile()).not.toBeNull();
    expect((await h.session.signOut()).ok).toBe(true);
    expect(await notesFile()).toBeNull();
    expect(h.session.state().kind).toBe("signed_out");
  });

  test("revokes the device as removed, and deletes the key and the record only after the API confirmed", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    let filesAtRevoke: string[] = [];
    api.intercept = (request) => {
      if (request.path.endsWith("/revoke")) {
        return keyFiles().then((files) => {
          filesAtRevoke = files;
          return answerApi(api, request);
        });
      }
      return undefined;
    };

    const result = await h.session.removeDevice();

    expect(result).toEqual({ ok: true, value: "removed" });
    const revoke = api.requests.find((r) => r.path.endsWith("/revoke"));
    expect(revoke?.method).toBe("POST");
    expect(revoke?.path).toBe(`/devices/${DEVICE_ID}/revoke`);
    expect(revoke?.body).toEqual({ reason: "removed" });
    expect(api.revokedReason).toBe("removed");
    expect(filesAtRevoke).toEqual([CURRENT_KEY_FILE, DEVICE_RECORD_FILE]);
    expect(await keyFiles()).toEqual([]);
    expect(h.calls).toEqual([
      "state:removal_pending",
      "state:removed",
      "key.delete",
      "record.delete",
    ]);
    expect(h.session.state()).toEqual({ kind: "removed" });
  });

  test.each([
    ["a network error", () => Promise.reject(new TypeError("offline"))],
    [
      "a 5xx",
      () =>
        Promise.resolve(json(502, { statusCode: 502, code: "internal_error" })),
    ],
    [
      "an answer that is not the API's",
      () => Promise.resolve(new Response("<html>", { status: 404 })),
    ],
  ])(
    "without a clear answer (%s) the removal is pending and the key stays",
    async (_name, answer) => {
      const api = fakeApi();
      const h = harness(api);
      await existingDevice(h);
      api.intercept = (request) =>
        request.path.endsWith("/revoke") ? answer() : undefined;

      expect(await h.session.removeDevice()).toEqual({
        ok: true,
        value: "pending",
      });
      expect(h.session.state()).toMatchObject({ kind: "removal_pending" });
      expect(await keyFiles()).toEqual([CURRENT_KEY_FILE, DEVICE_RECORD_FILE]);
      expect(h.calls).not.toContain("key.delete");

      api.intercept = null;
      expect(await h.session.removeDevice()).toEqual({
        ok: true,
        value: "removed",
      });
      expect(await keyFiles()).toEqual([]);
    },
  );

  test("a refused removal keeps the key and ends the pending removal", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    api.intercept = (request) =>
      request.path.endsWith("/revoke")
        ? Promise.resolve(errorAnswer("conflict"))
        : undefined;

    expect(await h.session.removeDevice()).toEqual({
      ok: false,
      reason: "refused",
      code: "conflict",
    });
    expect(h.session.state().kind).toBe("signed_in");
    expect(await notesFile()).toBeNull();
    expect(await keyFiles()).toEqual([CURRENT_KEY_FILE, DEVICE_RECORD_FILE]);
  });

  test("a removal whose new token reports device_revoked deletes the device", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    await h.session.listDevices();
    // Revoked from another device meanwhile.
    api.deviceState = "revoked";
    api.tokens.clear();

    expect(await h.session.removeDevice()).toEqual({
      ok: false,
      reason: "refused",
      code: "device_revoked",
    });
    expect(h.session.state()).toEqual({ kind: "revoked" });
    expect(await keyFiles()).toEqual([]);
  });
});

describe("the keys that a waiting removal names", () => {
  /**
   * What a GitHub sign-in on this device leaves when it succeeded: the API
   * and the record hold a new key, and the device ID stays.
   */
  async function signInReplacesKey(h: Harness): Promise<string> {
    const keys = await h.keyStore.replace();
    await h.records.write(deviceRecord(keys.current.publicKey));
    await h.keyStore.confirmReplacement();
    h.api.publicKey = keys.current.publicKey;
    h.api.tokens.clear();
    return keys.current.publicKey;
  }

  /**
   * A removal that waits, and a sign-in after it that got no clear answer:
   * the new key is current, and the record names the key of the removal.
   */
  async function uncertainSignInAfterRemoval(): Promise<{
    h: Harness;
    previous: string;
    current: string;
  }> {
    const h = await removalWaits();
    const previous = heldKeys(h)?.current ?? "";
    h.session.signInStarted();
    const { current } = await h.keyStore.replace();
    const state = await h.session.signInFinished({ kind: "failed" });
    // Whether the API committed the sign-in is unknown: the removal waits.
    expect(state.kind).toBe("removal_pending");
    return { h, previous, current: current.publicKey };
  }

  /** The API takes the new key of a sign-in, and the old tokens end. */
  function commitSignIn(h: Harness, publicKey: string): void {
    h.api.publicKey = publicKey;
    h.api.tokens.clear();
  }

  /**
   * Lets read number `failing` of the record fail from now on, or none.
   * Returns how many reads there were.
   */
  function failRecordRead(h: Harness, failing: number | null): () => number {
    let reads = 0;
    h.readRecord = () => {
      reads += 1;
      return reads === failing
        ? Promise.reject(fileError("EBUSY", "open", DEVICE_RECORD_FILE))
        : h.records.read();
    };
    return () => reads;
  }

  async function writeVersion1(deviceId = DEVICE_ID): Promise<void> {
    await writeText(
      SESSION_NOTES_FILE,
      `{"version":1,"removal":{"deviceId":"${deviceId}"},"uncertainSignIn":null,"keysRefused":null}\n`,
    );
  }

  test("a removal that waits names the key of the device", async () => {
    const h = await removalWaits();

    expect(await notesFile()).toEqual({
      version: 2,
      removal: {
        deviceId: DEVICE_ID,
        publicKeys: [heldKeys(h)?.current],
      },
      uncertainSignIn: null,
      keysRefused: null,
    });
  });

  test.each([
    [
      "the file could not be written from then on",
      async (h: Harness) => {
        h.failNotesWrites = true;
        h.session.signInStarted();
        const key = await signInReplacesKey(h);
        const state = await h.session.signInFinished({ kind: "signed_in" });
        expect(state.kind).toBe("signed_in");
        h.session.close();
        await idle();
        return key;
      },
    ],
    [
      "the file could neither be read nor written from its start on",
      async (h: Harness) => {
        const next = harness(h.api);
        next.readNotes = () =>
          Promise.reject(fileError("EPERM", "open", SESSION_NOTES_FILE));
        next.failNotesWrites = true;
        await next.keyStore.load();
        await next.session.refresh();
        next.session.signInStarted();
        const key = await signInReplacesKey(next);
        const state = await next.session.signInFinished({ kind: "signed_in" });
        expect(state).toMatchObject({ notes: "not_replaced" });
        next.session.close();
        await idle();
        return key;
      },
    ],
    [
      "the application stopped before the session learned of it",
      (h: Harness) => {
        h.session.signInStarted();
        return signInReplacesKey(h);
      },
    ],
  ])(
    "a sign-in ends an old removal by itself: the next start keeps the device when %s",
    async (_case, signIn) => {
      const h = await removalWaits();
      const sent = count(h, "POST", REVOKE_PATH);
      const key = await signIn(h);
      // The old removal still lies there.
      expect(await notesFile()).toMatchObject({
        removal: { deviceId: DEVICE_ID },
      });

      const next = await restart(h);

      expect(next.session.state().kind).toBe("signed_in");
      expect((await next.session.listDevices()).ok).toBe(true);
      expect(count(h, "POST", REVOKE_PATH)).toBe(sent);
      expect(heldKeys(next)).toEqual({ current: key, previous: null });
      expect(await notesFile()).toBeNull();
    },
  );

  test("an old removal ends also while the new key is not loaded, and one of the key that the record names waits", async () => {
    for (const renewed of [true, false]) {
      nextFolder();
      const h = await removalWaits();
      if (renewed) {
        await signInReplacesKey(h);
      }

      const locked = harness(h.api);
      expect((await locked.session.refresh()).kind).toBe("key_not_loaded");

      expect((await notesFile()) === null).toBe(renewed);
      await locked.keyStore.load();
      expect((await locked.session.refresh()).kind).toBe(
        renewed ? "signed_in" : "removed",
      );
    }
  });

  test.each([
    ["the new key", true],
    ["the previous key", false],
  ])(
    "a removal during a pending key replacement names both keys, and holds when the API turns out to hold %s",
    async (_key, committed) => {
      const h = harness();
      const { previous, current } = await pendingReplacement(h);
      h.api.publicKey = committed ? current : previous;
      h.api.intercept = () => Promise.reject(new TypeError("offline"));
      expect(await h.session.removeDevice()).toEqual({
        ok: true,
        value: "pending",
      });
      expect(await notesFile()).toMatchObject({
        removal: { deviceId: DEVICE_ID, publicKeys: [current, previous] },
      });
      expect(heldKeys(h)).toEqual({ current, previous });

      // The replacement finishes while the removal still waits.
      h.api.intercept = (request) =>
        request.path === REVOKE_PATH
          ? Promise.reject(new TypeError("offline"))
          : undefined;
      const next = await restart(h);
      expect(heldKeys(next)).toEqual({
        current: committed ? current : previous,
        previous: null,
      });
      expect(next.session.state().kind).toBe("removal_pending");

      h.api.intercept = null;
      expect((await restart(next)).session.state().kind).toBe("removed");
      expect(h.api.revokedReason).toBe("removed");
      expect(await keyFiles()).toEqual([]);
    },
  );

  test("a sign-in after the removal whose answer was lost ends it once the API takes its key, and the device is not removed", async () => {
    const { h, current } = await uncertainSignInAfterRemoval();
    const sent = count(h, "POST", REVOKE_PATH);
    commitSignIn(h, current);

    const state = await h.session.refresh();

    expect(state.kind).toBe("signed_in");
    expect(count(h, "POST", REVOKE_PATH)).toBe(sent);
    expect(heldKeys(h)).toEqual({ current, previous: null });
    expect(await notesFile()).toBeNull();
    expect((await h.session.listDevices()).ok).toBe(true);
  });

  test("the same holds when the API commits that sign-in only while the removal is being retried", async () => {
    const { h, current } = await uncertainSignInAfterRemoval();
    const sent = count(h, "POST", REVOKE_PATH);
    h.api.intercept = (request) => {
      if (request.path === REVOKE_PATH) {
        commitSignIn(h, current);
      }
      return undefined;
    };

    const state = await h.session.refresh();

    // The token of the previous key had ended, and no other one followed.
    expect(count(h, "POST", REVOKE_PATH)).toBe(sent + 1);
    expect(state.kind).toBe("signed_in");
    expect(h.api.revokedReason).toBeNull();
    expect(heldKeys(h)).toEqual({ current, previous: null });
  });

  test("a sign-in after the removal that the API never took leaves the removal, which is carried out", async () => {
    const { h, previous } = await uncertainSignInAfterRemoval();
    expect(h.api.publicKey).toBe(previous);

    expect((await h.session.refresh()).kind).toBe("removed");
    expect(await keyFiles()).toEqual([]);
  });

  test("removing the device again after such a sign-in names its key too", async () => {
    const { h, previous, current } = await uncertainSignInAfterRemoval();
    commitSignIn(h, current);
    h.api.intercept = () => Promise.reject(new TypeError("offline"));
    await h.session.removeDevice();
    expect(await notesFile()).toMatchObject({
      removal: { publicKeys: [current, previous] },
    });
    h.api.intercept = null;

    expect((await h.session.refresh()).kind).toBe("removed");
    expect(h.api.revokedReason).toBe("removed");
  });

  test("once the removal is noted, a failed read of the record does not keep it from the API", async () => {
    async function removal(failing: number | null) {
      nextFolder();
      const h = harness();
      await existingDevice(h);
      // The device holds a token, so the removal asks for none.
      await h.session.listDevices();
      const reads = failRecordRead(h, failing);
      const result = await h.session.removeDevice();
      return { h, result, reads: reads() };
    }

    const { reads } = await removal(null);
    expect(reads).toBeGreaterThan(1);
    for (let failing = 1; failing <= reads; failing += 1) {
      const { h, result } = await removal(failing);
      const name = `read ${failing}`;
      if (failing === 1) {
        // Without the record there is no device to note a removal for.
        expect(result, name).toEqual({
          ok: false,
          reason: "record_unreadable",
        });
        expect(await notesFile(), name).toBeNull();
        expect(count(h, "POST", REVOKE_PATH), name).toBe(0);
        continue;
      }
      expect(result, name).toEqual({ ok: true, value: "removed" });
      expect(h.api.revokedReason, name).toBe("removed");
      expect(await keyFiles(), name).toEqual([]);
    }
  });

  test.each([
    ["that names its key", false],
    ["of version 1", true],
  ])(
    "a start at which any one read of the record fails carries out a waiting removal %s or keeps it",
    async (_removal, version1) => {
      async function start(failing: number | null) {
        nextFolder();
        const next = harness((await removalWaits()).api);
        if (version1) {
          await writeVersion1();
        }
        await next.keyStore.load();
        const reads = failRecordRead(next, failing);
        const state = await next.session.refresh();
        return { next, state, reads: reads() };
      }

      const { reads } = await start(null);
      expect(reads).toBeGreaterThan(1);
      for (let failing = 1; failing <= reads; failing += 1) {
        const { next, state } = await start(failing);
        const name = `read ${failing}`;
        if (failing === reads) {
          // The read after the token request: the token is there already.
          expect(state.kind, name).toBe("removed");
        }
        if (state.kind !== "removed") {
          if (state.kind === "unavailable") {
            await nextTry(next);
          }
          expect(next.session.state().kind, name).toBe("removal_pending");
          expect(await notesFile(), name).toMatchObject({
            removal: { deviceId: DEVICE_ID },
          });
          expect((await next.session.refresh()).kind, name).toBe("removed");
        }
        expect(next.api.revokedReason, name).toBe("removed");
        expect(await keyFiles(), name).toEqual([]);
      }
    },
  );

  test.each([
    ["took, which ended the removal", true],
    ["never took, which left the removal", false],
  ])(
    "a failed read of the record changes nothing after a sign-in that the API %s",
    async (_case, committed) => {
      async function retry(failing: number | null) {
        nextFolder();
        const signIn = await uncertainSignInAfterRemoval();
        if (committed) {
          commitSignIn(signIn.h, signIn.current);
        }
        const sent = count(signIn.h, "POST", REVOKE_PATH);
        const reads = failRecordRead(signIn.h, failing);
        await signIn.h.session.refresh();
        return { ...signIn, sent, reads: reads() };
      }

      const { reads } = await retry(null);
      expect(reads).toBeGreaterThan(1);
      for (let failing = 1; failing <= reads; failing += 1) {
        const { h, current, sent } = await retry(failing);
        const name = `read ${failing}`;
        // The device holds a key that the removal does not name, so nothing
        // is sent before the record shows which one the API holds.
        expect(count(h, "POST", REVOKE_PATH), name).toBe(sent);
        if (h.session.state().kind === "unavailable") {
          await nextTry(h);
        }
        if (!committed) {
          expect(h.session.state().kind, name).toBe("removal_pending");
        }

        const state = await h.session.refresh();

        if (committed) {
          expect(state.kind, name).toBe("signed_in");
          expect(count(h, "POST", REVOKE_PATH), name).toBe(sent);
          expect(heldKeys(h), name).toEqual({ current, previous: null });
        } else {
          expect(state.kind, name).toBe("removed");
          expect(h.api.revokedReason, name).toBe("removed");
        }
      }
    },
  );

  test("a removal of version 1, which names no key, still waits for the device after an update, whatever its key", async () => {
    for (const renewed of [false, true]) {
      nextFolder();
      const h = harness();
      await existingDevice(h);
      if (renewed) {
        await signInReplacesKey(h);
      }
      await writeVersion1();

      h.api.intercept = () => Promise.reject(new TypeError("offline"));
      const waiting = await restart(h);
      expect(waiting.session.state().kind).toBe("removal_pending");
      expect(await waiting.session.listDevices()).toEqual({
        ok: false,
        reason: "removal_pending",
      });

      h.api.intercept = null;
      expect((await waiting.session.refresh()).kind).toBe("removed");
      expect(await keyFiles()).toEqual([]);
      expect(await notesFile()).toBeNull();
    }
  });

  test("a removal of version 1 keeps its meaning in the file that the next write leaves", async () => {
    const h = harness();
    await existingDevice(h);
    const { current } = await h.keyStore.replace();
    await writeVersion1();
    h.api.intercept = () => Promise.reject(new TypeError("offline"));

    // The replacement gets its grace period, which writes the notes.
    const next = await restart(h);
    expect(next.session.state().kind).toBe("removal_pending");
    expect(await notesFile()).toMatchObject({
      version: 2,
      removal: { deviceId: DEVICE_ID, publicKeys: null },
      uncertainSignIn: { publicKey: current.publicKey },
    });

    commitSignIn(h, current.publicKey);
    h.api.intercept = null;
    expect((await restart(next)).session.state().kind).toBe("removed");
  });

  test("a removal of version 1 about another device is dropped", async () => {
    const h = harness();
    await existingDevice(h);
    await writeVersion1(OTHER_DEVICE_ID);

    expect((await restart(h)).session.state().kind).toBe("signed_in");
    expect(await notesFile()).toBeNull();
  });
});

describe("device list", () => {
  test("the answer holds the devices and the end of a registration lock in force, frozen", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    const revoked = {
      ...DEVICE_ITEM,
      id: "0192f0a0-7b3c-7d4e-8f50-000000000099",
      label: "Lost laptop",
      revokedAt: "2026-11-06T09:00:00.000Z",
      current: false,
    };
    api.intercept = (request) =>
      request.path === "/devices"
        ? Promise.resolve(
            json(200, {
              devices: [DEVICE_ITEM, revoked],
              registrationLockedUntil: "2026-11-13T09:00:00.000Z",
            }),
          )
        : undefined;

    const result = await h.session.listDevices();

    expect(result).toEqual({
      ok: true,
      value: {
        devices: [DEVICE_ITEM, revoked],
        registrationLockedUntil: "2026-11-13T09:00:00.000Z",
      },
    });
    if (!result.ok) {
      throw new Error("The device list was not read.");
    }
    expect(Object.isFrozen(result.value)).toBe(true);
    expect(Object.isFrozen(result.value.devices)).toBe(true);
    expect(
      result.value.devices.every((device) => Object.isFrozen(device)),
    ).toBe(true);
  });

  test("an answer that does not pass the schema is unexpected", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    api.intercept = (request) =>
      request.path === "/devices"
        ? Promise.resolve(
            json(200, {
              devices: [{ id: "x" }],
              registrationLockedUntil: null,
            }),
          )
        : undefined;

    expect(await h.session.listDevices()).toEqual({
      ok: false,
      reason: "unexpected_response",
    });
  });

  /** The longest label: four-byte characters, as many as the protocol allows. */
  const LONGEST_LABEL = "\u{1F5A5}".repeat(LIMITS.deviceLabel);

  /**
   * A device with every field at its longest form: the longest label and
   * platform, every timestamp set (each has exactly 24 characters), and
   * `current` false.
   */
  function longestDevice(index: number) {
    const at = "2026-11-02T10:00:00.000Z";
    return {
      id: `0192f2a0-7c3e-7a1b-8c4d-${index.toString(16).padStart(12, "0")}`,
      label: LONGEST_LABEL,
      platform: DEVICE_PLATFORMS.reduce((longest, platform) =>
        platform.length > longest.length ? platform : longest,
      ),
      createdAt: at,
      lastSeenAt: at,
      lastSignInAt: at,
      signInExpiresAt: at,
      revokedAt: at,
      current: false,
    };
  }

  /** An answer of exactly `bytes` bytes, with `content-length` or without it. */
  function answerOf(body: string, bytes: number, declared: boolean): Response {
    expect(Buffer.byteLength(body)).toBe(bytes);
    return new Response(body, {
      status: 200,
      headers: {
        "content-type": "application/json",
        ...(declared ? { "content-length": String(bytes) } : {}),
      },
    });
  }

  test("the largest answer that the protocol allows is read, although it is over the default cap (#224)", async () => {
    const list = {
      devices: Array.from({ length: MAX_ANSWER_LIST_ITEMS }, (_, index) =>
        longestDevice(index),
      ),
      registrationLockedUntil: "2026-11-13T09:00:00.000Z",
    };
    // At the protocol's limits: one more device, or one more character in a
    // label, is refused.
    expect(DeviceListResponseSchema.safeParse(list).success).toBe(true);
    expect(
      DeviceListResponseSchema.safeParse({
        ...list,
        devices: [...list.devices, longestDevice(MAX_ANSWER_LIST_ITEMS)],
      }).success,
    ).toBe(false);
    expect(
      DeviceListItemSchema.safeParse({
        ...longestDevice(0),
        label: `${LONGEST_LABEL}\u{1F5A5}`,
      }).success,
    ).toBe(false);
    // As the API writes it, with `JSON.stringify`.
    const body = JSON.stringify(list);
    const bytes = Buffer.byteLength(body);
    expect(bytes).toBe(555_066);
    expect(bytes).toBeGreaterThan(MAX_API_ANSWER_BYTES);
    expect(bytes).toBeLessThanOrEqual(DEVICE_LIST_MAX_ANSWER_BYTES);

    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    for (const declared of [true, false]) {
      api.intercept = (request) =>
        request.path === "/devices"
          ? Promise.resolve(answerOf(body, bytes, declared))
          : undefined;

      expect(
        await h.session.listDevices(),
        `content-length: ${declared}`,
      ).toEqual({ ok: true, value: list });
    }
  });

  test("an answer is read up to the device list's own cap of 1 MiB, and one byte more is refused (#224)", async () => {
    expect(DEVICE_LIST_MAX_ANSWER_BYTES).toBe(1024 * 1024);
    const list = { devices: [DEVICE_ITEM], registrationLockedUntil: null };
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    const cases: [number, boolean][] = [
      [DEVICE_LIST_MAX_ANSWER_BYTES, true],
      [DEVICE_LIST_MAX_ANSWER_BYTES + 1, false],
    ];
    for (const declared of [true, false]) {
      for (const [bytes, ok] of cases) {
        // A valid answer, padded with white space after the JSON.
        const body = JSON.stringify(list).padEnd(bytes, " ");
        api.intercept = (request) =>
          request.path === "/devices"
            ? Promise.resolve(answerOf(body, bytes, declared))
            : undefined;

        expect(
          await h.session.listDevices(),
          `${bytes} bytes, content-length: ${declared}`,
        ).toEqual(
          ok
            ? { ok: true, value: list }
            : { ok: false, reason: "unexpected_response" },
        );
      }
    }
  });
});

describe("the account's other devices (#95)", () => {
  /** Another device of the account, which the tests revoke. */
  const TARGET_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192c9" as DeviceId;
  const TARGET_REVOKE = `/devices/${TARGET_ID}/revoke`;
  const LIFT = AUTH_ROUTES.liftRegistrationLock.path;

  /**
   * The API's routes for another device and the lock: a valid token gets a
   * `204`, as `apps/api/src/auth/device-routes.ts` answers both, and any
   * other token a `401`.
   */
  function otherDeviceRoutes(
    api: FakeApi,
    answer: (request: ApiRequest) => Promise<Response> | undefined = () =>
      undefined,
  ): void {
    api.intercept = (request) => {
      if (request.path !== TARGET_REVOKE && request.path !== LIFT) {
        return undefined;
      }
      const token = request.authorization?.replace(/^Bearer /u, "") ?? "";
      if (!api.tokens.has(token)) {
        return Promise.resolve(errorAnswer("unauthorized"));
      }
      return answer(request) ?? Promise.resolve(noContent());
    };
  }

  test("revokes another device with each reason, and lifts the lock, each with one request and the access token", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    otherDeviceRoutes(api);

    expect(await h.session.revokeOtherDevice(TARGET_ID, "removed")).toEqual({
      ok: true,
      value: null,
    });
    expect(await h.session.revokeOtherDevice(TARGET_ID, "lost")).toEqual({
      ok: true,
      value: null,
    });
    expect(await h.session.liftRegistrationLock()).toEqual({
      ok: true,
      value: null,
    });

    const sent = api.requests.filter(
      (request) => request.path === TARGET_REVOKE || request.path === LIFT,
    );
    expect(
      sent.map((request) => [request.method, request.path, request.body]),
    ).toEqual([
      ["POST", TARGET_REVOKE, { reason: "removed" }],
      ["POST", TARGET_REVOKE, { reason: "lost" }],
      ["POST", LIFT, undefined],
    ]);
    for (const request of sent) {
      expect(request.authorization).toBe(`Bearer ${api.issued[0]}`);
    }
    // This device stays as it was.
    expect(h.session.state().kind).toBe("signed_in");
    expect(api.deviceState).toBe("ok");
    expect(await keyFiles()).toEqual([CURRENT_KEY_FILE, DEVICE_RECORD_FILE]);
  });

  test("this installation's own device, a reason other than removed or lost, and an ID outside the format are refused without a request", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    otherDeviceRoutes(api);

    for (const reason of ["removed", "lost"] as const) {
      expect(await h.session.revokeOtherDevice(DEVICE_ID, reason)).toEqual({
        ok: false,
        reason: "invalid_request",
      });
    }
    for (const reason of ["replaced", "account_erased", "LOST"]) {
      expect(
        await h.session.revokeOtherDevice(
          TARGET_ID,
          reason as unknown as "lost",
        ),
        reason,
      ).toEqual({ ok: false, reason: "invalid_request" });
    }
    for (const id of [TARGET_ID.toUpperCase(), "x", `${TARGET_ID}/..`]) {
      expect(
        await h.session.revokeOtherDevice(id as DeviceId, "lost"),
        id,
      ).toEqual({ ok: false, reason: "invalid_request" });
    }
    expect(api.requests).toEqual([]);
    expect(h.session.state().kind).toBe("signed_in");
  });

  test("a 401 gets one new token and one retry, for the revocation and for the lift", async () => {
    for (const call of ["revoke", "lift"] as const) {
      memory = memoryFileSystem();
      fileSystem = memory;
      const api = fakeApi();
      const h = harness(api);
      await existingDevice(h);
      await h.session.listDevices();
      otherDeviceRoutes(api);
      // The API ended the token, for example after its 15 minutes.
      api.tokens.clear();

      const result =
        call === "revoke"
          ? await h.session.revokeOtherDevice(TARGET_ID, "lost")
          : await h.session.liftRegistrationLock();

      expect(result, call).toEqual({ ok: true, value: null });
      expect(mints(h), call).toBe(2);
      expect(
        count(h, "POST", call === "revoke" ? TARGET_REVOKE : LIFT),
        call,
      ).toBe(2);
    }
  });

  test("the retry after a 401 goes only for the device and the account of the first token", async () => {
    // While the first request was on its way, "This is not me" deleted the
    // device and a sign-in with another account registered a new one.
    for (const call of ["revoke", "lift"] as const) {
      memory = memoryFileSystem();
      fileSystem = memory;
      const api = fakeApi();
      const h = harness(api);
      await existingDevice(h);
      const route = call === "revoke" ? TARGET_REVOKE : LIFT;
      let first = true;
      api.intercept = (request) => {
        if (
          request.path === "/auth/access-token" &&
          request.body?.deviceId === OTHER_DEVICE_ID
        ) {
          const accessToken = `mmda_${randomBytes(32).toString("base64url")}`;
          api.tokens.add(accessToken);
          api.issued.push(accessToken);
          return Promise.resolve(
            json(200, {
              accessToken,
              expiresAt: new Date(
                Date.now() + ACCESS_TOKEN_LIFETIME_MS,
              ).toISOString(),
            }),
          );
        }
        if (request.path !== route) {
          return undefined;
        }
        if (!first) {
          return Promise.resolve(noContent());
        }
        first = false;
        return (async () => {
          await h.keyStore.delete();
          const key = await h.keyStore.create({ kind: "system" });
          await h.records.write({
            ...deviceRecord(key.publicKey),
            deviceId: OTHER_DEVICE_ID,
            userId: OTHER_USER_ID,
            login: "hubot",
            displayName: "Hubot",
          });
          api.publicKey = key.publicKey;
          return errorAnswer("unauthorized");
        })();
      };

      const result =
        call === "revoke"
          ? await h.session.revokeOtherDevice(TARGET_ID, "lost")
          : await h.session.liftRegistrationLock();

      expect(result, call).toEqual({
        ok: false,
        reason: "refused",
        code: "unauthorized",
      });
      expect(count(h, "POST", route), call).toBe(1);
    }
  });

  test.each([
    ["a network error", () => Promise.reject(new TypeError("offline"))],
    [
      "a 5xx",
      () =>
        Promise.resolve(json(502, { statusCode: 502, code: "internal_error" })),
    ],
    [
      "an answer that is not the API's",
      () => Promise.resolve(new Response("<html>", { status: 404 })),
    ],
  ])(
    "an uncertain answer (%s) is reported as it is and never sent again",
    async (_name, answer) => {
      for (const call of ["revoke", "lift"] as const) {
        memory = memoryFileSystem();
        fileSystem = memory;
        const api = fakeApi();
        const h = harness(api);
        await existingDevice(h);
        otherDeviceRoutes(api, () => answer());

        const result =
          call === "revoke"
            ? await h.session.revokeOtherDevice(TARGET_ID, "lost")
            : await h.session.liftRegistrationLock();

        expect(result.ok, call).toBe(false);
        expect(
          ["no_answer", "server_error", "unexpected_response"],
          call,
        ).toContain(result.ok ? "" : result.reason);
        expect(
          count(h, "POST", call === "revoke" ? TARGET_REVOKE : LIFT),
          call,
        ).toBe(1);
        expect(h.session.state().kind, call).toBe("signed_in");
      }
    },
  );

  test("the API's refusals come back with their codes, and nothing is sent while signed out or while a removal of this device is pending", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    otherDeviceRoutes(api, (request) =>
      request.path === TARGET_REVOKE
        ? Promise.resolve(errorAnswer("conflict"))
        : Promise.resolve(errorAnswer("rate_limited")),
    );
    expect(await h.session.revokeOtherDevice(TARGET_ID, "lost")).toEqual({
      ok: false,
      reason: "refused",
      code: "conflict",
    });
    expect(await h.session.liftRegistrationLock()).toMatchObject({
      ok: false,
      reason: "refused",
      code: "rate_limited",
    });

    // A removal of this device that waits for the server keeps the key for
    // the removal alone.
    memory = memoryFileSystem();
    fileSystem = memory;
    const pending = harness(fakeApi());
    await existingDevice(pending);
    pending.api.intercept = (request) =>
      request.path.endsWith(`${DEVICE_ID}/revoke`)
        ? Promise.reject(new TypeError("offline"))
        : undefined;
    expect(await pending.session.removeDevice()).toEqual({
      ok: true,
      value: "pending",
    });
    const before = pending.api.requests.length;
    expect(await pending.session.revokeOtherDevice(TARGET_ID, "lost")).toEqual({
      ok: false,
      reason: "removal_pending",
    });
    expect(await pending.session.liftRegistrationLock()).toEqual({
      ok: false,
      reason: "removal_pending",
    });
    expect(pending.api.requests).toHaveLength(before);

    // A signed-out device uses no token for them.
    memory = memoryFileSystem();
    fileSystem = memory;
    const out = harness(fakeApi());
    await existingDevice(out);
    expect((await out.session.signOut()).ok).toBe(true);
    const sentBefore = out.api.requests.length;
    expect(await out.session.revokeOtherDevice(TARGET_ID, "lost")).toEqual({
      ok: false,
      reason: "signed_out",
    });
    expect(await out.session.liftRegistrationLock()).toEqual({
      ok: false,
      reason: "signed_out",
    });
    expect(out.api.requests).toHaveLength(sentBefore);
  });
});

function challengeFrame(): AuthChallengeFrame {
  return {
    protocolVersion: PROTOCOL_VERSION,
    type: "auth.challenge",
    nonce: randomBytes(32).toString("base64url"),
    connectionId: newUuidV7() as ConnectionId,
  };
}

describe("WebSocket challenge", () => {
  test("signs the ws input with the current key and returns the auth.response frame", async () => {
    const h = harness();
    const publicKey = await existingDevice(h);
    const challenge = challengeFrame();

    const result = await h.session.signWebSocketChallenge(challenge);

    if (!result.ok) {
      throw new Error(result.reason);
    }
    expect(AuthResponseFrameSchema.parse(result.value)).toEqual(result.value);
    expect(result.value.deviceId).toBe(DEVICE_ID);
    expect(
      verifies(
        publicKey,
        {
          purpose: "ws",
          audience: API_ORIGIN,
          nonce: challenge.nonce,
          deviceId: DEVICE_ID,
          connectionId: challenge.connectionId,
        },
        result.value.signature,
      ),
    ).toBe(true);
    expect(h.api.requests).toEqual([]);
  });

  test("is refused while a replacement is pending, until authenticate resolves it", async () => {
    const h = harness();
    const { current } = await pendingReplacement(h);
    h.api.publicKey = current;

    expect(await h.session.signWebSocketChallenge(challengeFrame())).toEqual({
      ok: false,
      reason: "replacement_pending",
    });
    await h.session.authenticate();
    expect((await h.session.signWebSocketChallenge(challengeFrame())).ok).toBe(
      true,
    );
  });

  test("is refused without a device, and for a challenge outside the format", async () => {
    const empty = harness();
    expect(
      await empty.session.signWebSocketChallenge(challengeFrame()),
    ).toEqual({ ok: false, reason: "no_device" });

    const h = harness();
    await existingDevice(h);
    expect(
      await h.session.signWebSocketChallenge({
        ...challengeFrame(),
        nonce: "short",
      }),
    ).toEqual({ ok: false, reason: "invalid_request" });
  });
});

describe("the end of the sign-in that auth.ok carries", () => {
  const HELD_END = "2026-12-01T10:00:00.000Z";
  const LATER_END = "2026-12-20T10:00:00.000Z";

  async function recordEnd(h: Harness): Promise<string | null> {
    const read = await h.records.read();
    return read.kind === "record" ? read.record.signInExpiresAt : null;
  }

  /** A signed-in device whose connection signed with its key. */
  async function connectedDevice(): Promise<Harness> {
    const h = harness();
    await existingDevice(h);
    expect((await h.session.signWebSocketChallenge(challengeFrame())).ok).toBe(
      true,
    );
    h.calls.length = 0;
    return h;
  }

  test("after a renewal whose answer was lost, the first connection with the new key brings the later end, which holds across a restart", async () => {
    const h = harness();
    const { current } = await pendingReplacement(h);
    h.api.publicKey = current;
    expect((await h.session.authenticate()).ok).toBe(true);
    expect((await h.session.signWebSocketChallenge(challengeFrame())).ok).toBe(
      true,
    );
    // The confirmation of the new key kept the end of the earlier sign-in.
    expect(await recordEnd(h)).toBe(HELD_END);
    h.states.length = 0;

    expect(await h.session.deviceAccepted(DEVICE_ID, LATER_END)).toBe(true);

    const account = {
      deviceId: DEVICE_ID,
      userId: USER_ID,
      login: "octocat",
      displayName: "The Octocat",
      signInExpiresAt: LATER_END,
    };
    expect(h.states).toEqual([{ kind: "signed_in", account }]);
    expect(await h.records.read()).toEqual({
      kind: "record",
      record: { ...deviceRecord(current), signInExpiresAt: LATER_END },
    });
    expect((await restart(h)).session.state()).toEqual({
      kind: "signed_in",
      account,
    });
  });

  test.each([
    ["the same", HELD_END],
    ["an earlier", "2026-11-30T10:00:00.000Z"],
    ["an unreadable", "not a time"],
    ["an empty", ""],
  ])("%s end changes nothing", async (_name, end) => {
    const h = await connectedDevice();

    expect(await h.session.deviceAccepted(DEVICE_ID, end)).toBe(false);

    expect(h.calls).toEqual([]);
    expect(await recordEnd(h)).toBe(HELD_END);
  });

  test("the end of another device, or of a connection that signed with a key that the device replaced or is replacing, changes nothing", async () => {
    const h = await connectedDevice();
    expect(await h.session.deviceAccepted(OTHER_DEVICE_ID, LATER_END)).toBe(
      false,
    );
    const { record } = (await h.records.read()) as { record: DeviceRecord };
    await h.records.write(deviceRecord(FOREIGN_PUBLIC_KEY));
    expect(await h.session.deviceAccepted(DEVICE_ID, LATER_END)).toBe(false);
    await h.records.write(record);

    // A replacement is pending: the record names the previous key.
    const keys = await h.keyStore.replace();
    expect(await h.session.deviceAccepted(DEVICE_ID, LATER_END)).toBe(false);
    expect(h.calls).toEqual([]);

    // A sign-in confirmed the new key.
    await h.records.write(deviceRecord(keys.current.publicKey));
    await h.keyStore.confirmReplacement();
    expect(await h.session.deviceAccepted(DEVICE_ID, LATER_END)).toBe(false);
    expect(h.calls).toEqual([]);
    expect(await recordEnd(h)).toBe(HELD_END);
  });

  test("nothing is written while a sign-in runs, because the sign-in writes the record itself", async () => {
    const h = await connectedDevice();
    h.session.signInStarted();

    expect(await h.session.deviceAccepted(DEVICE_ID, LATER_END)).toBe(false);
    expect(h.calls).not.toContain("record.write");

    await h.session.signInFinished({ kind: "cancelled" });
    expect(await h.session.deviceAccepted(DEVICE_ID, LATER_END)).toBe(true);
  });

  test("a device that signed out, waits for its removal, was refused, or is gone takes no end", async () => {
    const ways: [string, (h: Harness) => Promise<unknown>][] = [
      ["signed_out", (h) => h.session.signOut()],
      ["removal_pending", (h) => removeOffline(h)],
      [
        "sign_in_required",
        (h) => h.session.deviceRefused("sign_in_required", DEVICE_ID),
      ],
      ["revoked", (h) => h.session.deviceRefused("device_revoked", DEVICE_ID)],
    ];
    for (const [kind, leave] of ways) {
      nextFolder();
      const h = await connectedDevice();
      await leave(h);
      expect(h.session.state().kind).toBe(kind);
      h.calls.length = 0;

      expect(await h.session.deviceAccepted(DEVICE_ID, LATER_END), kind).toBe(
        false,
      );
      expect(h.calls, kind).toEqual([]);
      expect(h.session.state().kind).toBe(kind);
    }
  });

  test("a record that cannot be written keeps the end that it held, and the next connection brings the later one again", async () => {
    const h = await connectedDevice();
    h.failRecordWrites = true;

    expect(await h.session.deviceAccepted(DEVICE_ID, LATER_END)).toBe(false);

    expect(h.session.state()).toMatchObject({
      kind: "signed_in",
      account: { signInExpiresAt: HELD_END },
    });
    expect(h.errors).toContain("The device record could not be written.");

    h.failRecordWrites = false;
    expect(await h.session.deviceAccepted(DEVICE_ID, LATER_END)).toBe(true);
    expect(await recordEnd(h)).toBe(LATER_END);
  });

  test("a revocation while a later end is being written deletes the record after that write", async () => {
    let finishWrite: () => void = () => undefined;
    const written = new Promise<void>((resolve) => {
      finishWrite = resolve;
    });
    const h: Harness = harness(undefined, {
      deviceRecords: {
        read: () => h.records.read(),
        write: async (record) => {
          await written;
          await h.records.write(record);
        },
        delete: () => h.records.delete(),
      },
    });
    await existingDevice(h);
    await h.session.signWebSocketChallenge(challengeFrame());

    const accepted = h.session.deviceAccepted(DEVICE_ID, LATER_END);
    await idle();
    const refused = h.session.deviceRefused("device_revoked", DEVICE_ID);
    await idle();
    expect(h.session.state().kind).toBe("revoked");
    finishWrite();
    await Promise.all([accepted, refused]);

    expect(await keyFiles()).toEqual([]);
    expect((await restart(h)).session.state()).toEqual({ kind: "no_device" });
  });

  describe("with the account service", () => {
    /** The account service over the session of a connected device. */
    async function connectedService(): Promise<{
      readonly h: Harness;
      readonly service: AccountService;
    }> {
      const h = await connectedDevice();
      const service = createAccountService({
        apiOrigin: { ok: true, origin: API_ORIGIN },
        openSystem: () => ({
          keyStore: h.keyStore,
          deviceRecords: h.records,
          registrationMarkers: { delete: async () => undefined },
          createFlow: () => {
            throw new Error("No sign-in runs here.");
          },
          createSession: () => h.session,
        }),
        focusWindow: () => undefined,
        confirmForget: async () => false,
        confirmRemoveDevice: async () => false,
        confirmRevokeDevice: async () => false,
        confirmLiftRegistrationLock: async () => false,
        now: () => mono.now,
        scheduleTimer: () => () => undefined,
      });
      await service.initialize();
      return { h, service };
    }

    test.each([
      ["the end that it holds", HELD_END],
      ["a later end", LATER_END],
    ])(
      "a sign-out right after a connection that brings %s holds at once, also while a token request has no answer",
      async (_name, end) => {
        const { h, service } = await connectedService();
        const answer = holdRequests(h, "/auth/access-token");
        // Sent before the connection opened again.
        const list = service.readDeviceList();
        await waitForRequest(h, "POST", "/auth/access-token");

        const accepted = service.deviceAccepted(DEVICE_ID, end);
        const signingOut = service.signOut();
        await idle();

        expect(service.status()).toMatchObject({
          account: { kind: "hidden" },
          device: "sign_out_report_pending",
        });
        expect(await h.markers.read()).toMatchObject({ kind: "marker" });

        answer();
        await Promise.all([list, accepted, signingOut]);
      },
    );

    test("a revocation at any moment after a connection that brings a later end leaves no record, and the account signed out", async () => {
      let taken = false;
      for (let turns = 0; !taken; turns += 1) {
        nextFolder();
        const { h, service } = await connectedService();

        const accepted = service.deviceAccepted(DEVICE_ID, LATER_END);
        for (let turn = 0; turn < turns; turn += 1) {
          await new Promise((resolve) => setImmediate(resolve));
        }
        // The last round revokes the device once the end is published.
        const { account } = service.status();
        taken =
          account.kind === "signed_in" && account.signInExpiresAt === LATER_END;
        const refused = service.deviceRefused("device_revoked", DEVICE_ID);
        await Promise.all([accepted, refused]);
        await idle();

        const moment = `after ${String(turns)} turns`;
        expect(service.status(), moment).toMatchObject({
          account: { kind: "signed_out" },
          device: "revoked",
        });
        expect(await keyFiles(), moment).toEqual([]);
        expect((await restart(h)).session.state(), moment).toEqual({
          kind: "no_device",
        });
        expect(turns).toBeLessThan(200);
      }
    });
  });
});

describe("secrets", () => {
  test("no token, signature, or key reaches a result, a state, a message, or the marker", async () => {
    encryptedPlainTexts.length = 0;
    const api = fakeApi();
    const h = harness(api);
    const outputs: unknown[] = [];
    const { previous } = await pendingReplacement(h);
    api.publicKey = previous;
    outputs.push(await h.session.listDevices());
    outputs.push(await h.session.authenticate());
    api.tokens.clear();
    outputs.push(await h.session.listDevices());
    api.intercept = () => Promise.reject(new TypeError("offline"));
    outputs.push(await h.session.signOut());
    outputs.push(await h.session.reportSignOut());
    api.intercept = null;
    outputs.push(await h.session.reportSignOut());
    outputs.push(await h.session.signInFinished({ kind: "signed_in" }));
    api.signedOut = false;
    outputs.push(await h.session.removeDevice());
    api.deviceState = "revoked";
    outputs.push(await h.session.deviceRefused("device_revoked", DEVICE_ID));
    outputs.push(h.session.state());

    expect(api.issued.length).toBeGreaterThan(2);
    expect(api.signatures.length).toBeGreaterThan(2);
    expect(encryptedPlainTexts.length).toBeGreaterThan(0);
    const secrets = [
      ...api.issued,
      ...api.signatures,
      ...encryptedPlainTexts,
      ...encryptedPlainTexts.map((text) =>
        Buffer.from(text, "base64").toString("hex"),
      ),
    ];
    const visible = JSON.stringify([outputs, h.states, h.errors]);
    for (const secret of secrets) {
      expect(visible).not.toContain(secret);
    }
    expect(visible).not.toContain("mmda_");
    expect(visible).not.toMatch(/Bearer/);
  });

  test("the marker file holds public keys only", async () => {
    encryptedPlainTexts.length = 0;
    const h = harness();
    await existingDevice(h);
    await h.session.listDevices();
    await h.session.signOut();

    const text = await readText(SIGN_OUT_MARKER_FILE);
    expect(Object.keys(JSON.parse(text) as object).sort()).toEqual([
      "publicKeys",
      "reported",
      "version",
    ]);
    for (const secret of [
      ...h.api.issued,
      ...h.api.signatures,
      ...encryptedPlainTexts,
    ]) {
      expect(text).not.toContain(secret);
    }
  });
});

describe("the in-memory file system", () => {
  /** The calls of the stores on `files` in `at`, and the result or error code of each. */
  async function calls(files: KeyFileSystem, at: string): Promise<string[]> {
    const keyFolder = path.join(at, "MyManDev");
    const file = path.join(keyFolder, "file.json");
    const missing = path.join(keyFolder, "missing.json");
    const results: string[] = [];
    async function call(
      name: string,
      step: () => Promise<unknown>,
    ): Promise<void> {
      try {
        const value = await step();
        results.push(
          `${name}: ${
            value instanceof Uint8Array
              ? Buffer.from(value).toString("utf8")
              : Array.isArray(value)
                ? value.join(",")
                : "ok"
          }`,
        );
      } catch (error) {
        results.push(`${name}: ${(error as NodeJS.ErrnoException).code}`);
      }
    }
    async function create(target: string, flags = "wx"): Promise<void> {
      const handle = await files.open(target, flags, 0o600);
      await handle.close();
    }
    async function write(target: string, text: string): Promise<void> {
      const handle = await files.open(`${target}.tmp`, "wx", 0o600);
      await handle.writeFile(Buffer.from(text, "utf8"));
      await handle.sync();
      await handle.close();
      await files.rename(`${target}.tmp`, target);
    }

    await call("read a missing file", () => files.readFile(file));
    await call("list a missing folder", () => files.readdir(keyFolder));
    await call("create in a missing folder", () => create(file));
    await call("make the folder", () =>
      files.mkdir(keyFolder, { recursive: true, mode: 0o700 }),
    );
    await call("make it again", () =>
      files.mkdir(keyFolder, { recursive: true, mode: 0o700 }),
    );
    await call("write", () => write(file, "one"));
    await call("read", () => files.readFile(file));
    await call("create the file exclusively", () => create(file));
    await call("write over it", () => write(file, "two"));
    await call("read again", () => files.readFile(file));
    await call("list the folder", () => files.readdir(keyFolder));
    await call("open the file for a flush", () => create(file, "r+"));
    await call("open a missing file for a flush", () => create(missing, "r+"));
    await call("rename a missing file", () => files.rename(missing, file));
    await call("delete the file", () => files.unlink(file));
    await call("delete it again", () => files.unlink(file));
    await call("list the empty folder", () => files.readdir(keyFolder));
    return results;
  }

  test("gives the results and error codes of the real file system", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mymandev-memory-check-"));
    try {
      const real = await calls(nodeKeyFileSystem, root);
      const inMemory = await calls(memory, path.dirname(MEMORY_FOLDER));

      expect(inMemory).toEqual(real);
      expect(real).toEqual([
        "read a missing file: ENOENT",
        "list a missing folder: ENOENT",
        "create in a missing folder: ENOENT",
        "make the folder: ok",
        "make it again: ok",
        "write: ok",
        "read: one",
        "create the file exclusively: EEXIST",
        "write over it: ok",
        "read again: two",
        "list the folder: file.json",
        "open the file for a flush: ok",
        "open a missing file for a flush: ENOENT",
        "rename a missing file: ENOENT",
        "delete the file: ok",
        "delete it again: ENOENT",
        "list the empty folder: ",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("holds the files of a test in memory, not on the disk", async () => {
    const h = harness();
    await existingDevice(h);

    expect(await memory.readdir(folder)).toEqual([
      CURRENT_KEY_FILE,
      DEVICE_RECORD_FILE,
    ]);
    await expect(nodeKeyFileSystem.readdir(folder)).rejects.toMatchObject({
      code: "ENOENT",
    });
    memory.removeFolder(folder);
    expect(await keyFiles()).toEqual([]);
  });
});

const moduleFolder = path.dirname(fileURLToPath(import.meta.url));

test("no file of the session logs", () => {
  const names = readdirSync(moduleFolder)
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .sort();
  expect(names).toEqual([
    "api-call.ts",
    "session-notes.ts",
    "session.ts",
    "sign-out-marker.ts",
    "system.ts",
    "websocket-auth.ts",
  ]);
  for (const name of names) {
    const text = readFileSync(path.join(moduleFolder, name), "utf8");
    expect(text, name).not.toMatch(/\bconsole\./);
  }
});

describe("answers that arrive after the device was forgotten", () => {
  test("a token answer after the record and the keys were deleted writes nothing back", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    // Signed out while offline, then a sign-in replaced the key, and the API
    // holds the new key.
    api.intercept = () => Promise.reject(new TypeError("offline"));
    await h.session.signOut();
    api.intercept = null;
    const keys = await h.keyStore.replace();
    api.publicKey = keys.current.publicKey;
    await h.session.refresh();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.intercept = (request) =>
      request.path === "/auth/access-token"
        ? gate.then(() => answerApi(api, request))
        : undefined;
    h.calls.length = 0;

    const reporting = h.session.reportSignOut();
    await waitForRequest(h, "POST", "/auth/access-token");
    // "This is not me" deletes the record and then the keys meanwhile.
    await h.records.delete();
    await h.keyStore.delete();
    release();

    expect(await reporting).toEqual({ ok: false, reason: "no_device" });
    expect(await h.records.read()).toEqual({ kind: "none" });
    expect(h.calls).not.toContain("record.write");
    expect(h.calls).not.toContain("key.confirm");
    expect(h.session.state().kind).toBe("no_device");
  });

  test("a token answer for a record that names another device writes nothing", async () => {
    const api = fakeApi();
    const h = harness(api);
    const { current } = await pendingReplacement(h);
    api.publicKey = current;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.intercept = (request) =>
      request.path === "/auth/access-token"
        ? gate.then(() => answerApi(api, request))
        : undefined;

    const authenticating = h.session.authenticate();
    await waitForRequest(h, "POST", "/auth/access-token");
    const other = {
      ...deviceRecord("b".repeat(64)),
      deviceId: OTHER_DEVICE_ID,
    };
    await h.records.write(other);
    release();

    expect(await authenticating).toEqual({ ok: false, reason: "no_device" });
    expect(await h.records.read()).toEqual({ kind: "record", record: other });
    expect(h.calls).not.toContain("key.confirm");
  });

  test("removing this device waits for a mint that runs before it notes the removal", async () => {
    const api = fakeApi();
    const h = harness(api);
    await existingDevice(h);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.intercept = (request) =>
      request.path === "/auth/access-token"
        ? gate.then(() => answerApi(api, request))
        : undefined;

    const authenticating = h.session.authenticate();
    await waitForRequest(h, "POST", "/auth/access-token");
    const removing = h.session.removeDevice();
    await idle();
    expect(await notesFile()).toBeNull();
    expect(h.session.state().kind).toBe("signed_in");
    release();

    expect((await authenticating).ok).toBe(true);
    expect(await removing).toEqual({ ok: true, value: "removed" });
    expect(api.revokedReason).toBe("removed");
  });
});

describe("a device that goes while its new key is being confirmed", () => {
  /** What is left. `account` is what the running application shows. */
  interface Left {
    readonly device: string;
    readonly restarted: string;
    readonly files: readonly string[];
    readonly account: string;
  }

  const GONE = {
    account: "signed_out",
    restarted: "no_device",
    files: [],
  } as const;

  type Leave = (h: Harness, service: AccountService) => Promise<unknown>;
  type Use = (service: AccountService) => Promise<unknown>;
  type StartFlow = (h: Harness) => Promise<SignInStart>;

  /** A flow that starts nothing while a key replacement is pending. */
  const refusedStart: StartFlow = async () => ({
    started: false,
    outcome: { kind: "failed", reason: "replacement_pending" },
  });

  /** A flow that opens the browser once no key replacement is pending. */
  function startThatEnds(outcome: SignInOutcome): StartFlow {
    return async (h) => {
      const status = await h.keyStore.status();
      return status.protection !== "none" && status.replacementPending
        ? refusedStart(h)
        : {
            started: true,
            opened: true,
            pairingCode: "ABCD-EFGH",
            cancel: () => undefined,
            outcome: Promise.resolve(outcome),
          };
    };
  }

  /** The account service over the session and the stores of `h`. */
  async function accountServiceOver(
    h: Harness,
    startFlow: StartFlow,
  ): Promise<AccountService> {
    const service = createAccountService({
      apiOrigin: { ok: true, origin: API_ORIGIN },
      openSystem: () => ({
        keyStore: h.keyStore,
        deviceRecords: h.records,
        registrationMarkers: { delete: async () => undefined },
        createFlow: () => ({ start: () => startFlow(h), reset: () => true }),
        createSession: () => h.session,
      }),
      focusWindow: () => undefined,
      confirmForget: async () => true,
      confirmRemoveDevice: async () => true,
      confirmRevokeDevice: async () => false,
      confirmLiftRegistrationLock: async () => false,
      now: () => mono.now,
      scheduleTimer: () => () => undefined,
    });
    await service.initialize();
    return service;
  }

  /** Starts a sign-in and waits until it has ended. */
  async function signInToItsEnd(service: AccountService): Promise<void> {
    await service.startSignIn();
    if (service.status().signIn.kind === "idle") {
      return;
    }
    await new Promise<void>((resolve) => {
      const stop = service.onStatusChange((status) => {
        if (status.signIn.kind === "idle") {
          stop();
          resolve();
        }
      });
    });
  }

  function revoke(h: Harness, service: AccountService): Promise<unknown> {
    h.api.deviceState = "revoked";
    h.api.tokens.clear();
    return service.deviceRefused("device_revoked", DEVICE_ID);
  }

  const ways: [string, Leave, Left][] = [
    ["a revocation", revoke, { ...GONE, device: "revoked" }],
    [
      "Remove this device",
      (_h, service) => service.removeDevice(),
      { ...GONE, device: "removed" },
    ],
    [
      "This is not me",
      (_h, service) => service.forgetAccount(),
      { ...GONE, device: "removed" },
    ],
    [
      "This is not me without an answer to the removal",
      (h, service) => {
        h.api.intercept = (request) =>
          request.path === REVOKE_PATH
            ? Promise.reject(new TypeError("offline"))
            : undefined;
        return service.forgetAccount();
      },
      { ...GONE, device: "no_device" },
    ],
    [
      "a sign-out",
      (_h, service) => service.signOut(),
      {
        account: "hidden",
        device: "signed_out",
        restarted: "signed_out",
        files: [CURRENT_KEY_FILE, DEVICE_RECORD_FILE],
      },
    ],
  ];

  /**
   * Lets the device go at every moment between the token request of `use`,
   * whose answer confirms the new key, and the end of `use`.
   */
  async function goesAtAnyMoment(
    use: Use,
    leave: Leave,
    expected: Left,
    startFlow: StartFlow = refusedStart,
  ): Promise<void> {
    // In the last round `use` has ended before the device goes.
    let endedBefore = false;
    for (let turns = 0; !endedBefore; turns += 1) {
      nextFolder();
      const h = harness();
      const { current } = await pendingReplacement(h);
      h.api.publicKey = current;
      const service = await accountServiceOver(h, startFlow);

      let ended = false;
      const using = use(service).then(() => {
        ended = true;
      });
      await waitForRequest(h, "POST", "/auth/access-token");
      for (let turn = 0; turn < turns; turn += 1) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      endedBefore = ended;
      await Promise.all([using, leave(h, service)]);
      await idle();

      const { account, device, replacementPending } = service.status();
      const files = await keyFiles();
      const restarted = (await restart(h)).session.state().kind;
      const moment = `after ${String(turns)} turns`;
      expect(
        { account: account.kind, device, restarted, files },
        moment,
      ).toEqual(expected);
      expect(replacementPending, moment).toBe(false);
      expect(turns).toBeLessThan(200);
    }
  }

  test.each(ways)(
    "%s holds at any moment of the confirmation, also after a restart",
    (_name, leave, expected) =>
      goesAtAnyMoment((service) => service.readDeviceList(), leave, expected),
  );

  test("a revocation holds at any moment of a sign-in start that confirms the key, also after a restart", () =>
    goesAtAnyMoment((service) => service.startSignIn(), revoke, {
      ...GONE,
      device: "revoked",
    }));

  const ends: [string, SignInOutcome][] = [
    ["was cancelled", { kind: "cancelled" }],
    ["failed", { kind: "failed", reason: "no_answer" }],
  ];

  test.each(ends)(
    "a revocation holds at any moment of a sign-in that %s, also after a restart",
    (_name, outcome) =>
      goesAtAnyMoment(
        signInToItsEnd,
        revoke,
        { ...GONE, device: "revoked" },
        startThatEnds(outcome),
      ),
  );

  test.each<[string, SignInStart]>([
    [
      "the start of a sign-in that failed",
      {
        started: false,
        outcome: { kind: "failed", reason: "listener_unavailable" },
      },
    ],
    [
      "the end of a sign-in that was cancelled",
      {
        started: true,
        opened: true,
        pairingCode: "ABCD-EFGH",
        cancel: () => undefined,
        outcome: Promise.resolve({ kind: "cancelled" }),
      },
    ],
  ])(
    "a revocation holds when it ends before a slow read of the record after %s",
    async (_name, start) => {
      const h = harness();
      await existingDevice(h);
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let holdNext = false;
      let held = false;
      const records: DeviceRecordStore = {
        ...h.records,
        read: async () => {
          const read = await h.records.read();
          if (holdNext) {
            holdNext = false;
            held = true;
            await gate;
          }
          return read;
        },
      };
      const service = await accountServiceOver({ ...h, records }, async () => {
        holdNext = true;
        return start;
      });

      const signingIn = signInToItsEnd(service);
      await eventually(() => expect(held).toBe(true));
      await revoke(h, service);
      await idle();
      release();
      await signingIn;
      await idle();

      expect(service.status()).toMatchObject({
        account: { kind: "signed_out" },
        device: "revoked",
        signIn: { kind: "idle" },
      });
    },
  );

  test("a revocation holds when it ends after a renewal succeeded and before the session took its end", async () => {
    const h = harness();
    const publicKey = await existingDevice(h);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = false;
    const session: DeviceSession = {
      ...h.session,
      signInFinished: async (outcome) => {
        held = true;
        await gate;
        return h.session.signInFinished(outcome);
      },
    };
    const service = await accountServiceOver(
      { ...h, session },
      startThatEnds({
        kind: "signed_in",
        account: deviceRecord(publicKey),
        newDevice: false,
        login: "octocat",
      }),
    );

    const signingIn = signInToItsEnd(service);
    await eventually(() => expect(held).toBe(true));
    await revoke(h, service);
    await idle();
    release();
    await signingIn;
    await idle();

    expect(service.status()).toMatchObject({
      account: { kind: "signed_out" },
      signIn: { kind: "idle" },
    });
    expect(await keyFiles()).toEqual([]);
  });

  /**
   * A harness whose session and account service share a record file that
   * another program can hold: nothing can read or delete it then. The
   * deletion of the key waits for `keyDeletion`.
   */
  function heldFiles() {
    const file = { held: false, keyDeletion: Promise.resolve() };
    const unlessHeld = async <T>(use: () => Promise<T>): Promise<T> => {
      if (file.held) {
        throw fileError("EBUSY", "open", DEVICE_RECORD_FILE);
      }
      return use();
    };
    const records: DeviceRecordStore = {
      read: () => unlessHeld(() => h.records.read()),
      write: (record) => unlessHeld(() => h.records.write(record)),
      delete: () => unlessHeld(() => h.records.delete()),
    };
    const h: Harness = harness(
      fakeApi(),
      { deviceRecords: records },
      (store) => ({
        ...store,
        delete: async () => {
          await file.keyDeletion;
          await store.delete();
        },
      }),
    );
    return { h: { ...h, records }, file };
  }

  test("a revocation holds when its deletion still runs at the end of a renewal that succeeded, also when the record can neither be read nor deleted", async () => {
    const { h, file } = heldFiles();
    const publicKey = await existingDevice(h);
    let deleteKey: () => void = () => undefined;
    file.keyDeletion = new Promise((resolve) => {
      deleteKey = resolve;
    });
    let succeed: (outcome: SignInOutcome) => void = () => undefined;
    const service = await accountServiceOver(h, async () => ({
      started: true,
      opened: true,
      pairingCode: "ABCD-EFGH",
      cancel: () => undefined,
      outcome: new Promise((resolve) => {
        succeed = resolve;
      }),
    }));

    const signingIn = signInToItsEnd(service);
    await eventually(() =>
      expect(service.status().signIn.kind).toBe("waiting"),
    );
    // The API revokes the device right after it answered the sign-in.
    const revoked = revoke(h, service);
    await eventually(() => expect(service.status().device).toBe("revoked"));
    file.held = true;
    succeed({
      kind: "signed_in",
      account: deviceRecord(publicKey),
      newDevice: false,
      login: "octocat",
    });
    await signingIn;
    expect(service.status()).toMatchObject({
      account: { kind: "signed_out" },
      device: "unavailable",
      lastOutcome: { code: "signed_in" },
    });

    deleteKey();
    await revoked;
    await idle();
    expect(service.status()).toMatchObject({
      account: { kind: "signed_out" },
      device: "unavailable",
    });

    // The record is left, so "This is not me" must be able to delete it.
    file.held = false;
    await h.session.readRecordAgain();
    await idle();
    expect(service.status()).toMatchObject({
      account: { kind: "signed_in" },
      device: "key_lost",
    });
  });

  test.each<
    [string, (h: Harness, service: AccountService) => Promise<unknown>]
  >([
    ["no revocation", () => Promise.resolve()],
    ["a revocation long before it", revoke],
    [
      "a revocation that its own start finds",
      async (h) => {
        await h.keyStore.replace();
        advance(REPLACEMENT_GRACE_MS);
        h.api.deviceState = "revoked";
        h.api.tokens.clear();
      },
    ],
  ])(
    "a sign-in with %s shows its account once the record can be read",
    async (name, before) => {
      const { h, file } = heldFiles();
      await existingDevice(h);
      const service = await accountServiceOver(h, async () => {
        const status = await h.keyStore.status();
        if (status.protection !== "none" && status.replacementPending) {
          return refusedStart(h);
        }
        const isNew = status.protection === "none";
        expect(isNew).toBe(name !== "no revocation");
        const key = isNew
          ? await h.keyStore.create({ kind: "system" })
          : h.keyStore.keys()!.current;
        const record = {
          ...deviceRecord(key.publicKey),
          ...(isNew ? { deviceId: OTHER_DEVICE_ID } : {}),
        };
        await h.records.write(record);
        // The API names the earlier device revoked once more, also while the
        // session is `revoked` already.
        if (isNew) {
          await h.session.deviceRefused("device_revoked", DEVICE_ID);
        }
        file.held = true;
        return {
          started: true,
          opened: true,
          pairingCode: "ABCD-EFGH",
          cancel: () => undefined,
          outcome: Promise.resolve({
            kind: "signed_in",
            account: record,
            newDevice: isNew,
            login: record.login,
          }),
        };
      });
      await before(h, service);
      await idle();

      await signInToItsEnd(service);
      expect(service.status()).toMatchObject({
        device: "unavailable",
        lastOutcome: { code: "signed_in" },
      });

      file.held = false;
      await h.session.readRecordAgain();
      await idle();
      expect(service.status()).toMatchObject({
        account: {
          kind: "signed_in",
          deviceId: name === "no revocation" ? DEVICE_ID : OTHER_DEVICE_ID,
        },
        device: "signed_in",
      });
    },
  );

  test("a revoked device whose key could not be deleted is shown, so that This is not me ends its key replacement", async () => {
    const h = harness(fakeApi(), {}, (store) => ({
      ...store,
      delete: () => Promise.reject(fileError("EBUSY", "unlink", "key")),
    }));
    await pendingReplacement(h);
    const service = await accountServiceOver(
      h,
      startThatEnds({ kind: "cancelled" }),
    );

    await revoke(h, service);
    await idle();
    expect(service.status()).toMatchObject({
      account: { kind: "signed_in", login: "octocat" },
      device: "revoked",
      replacementPending: true,
    });

    expect(await service.startSignIn()).toEqual({
      outcome: "failed",
      code: "replacement_pending",
    });
    await idle();
    expect(service.status()).toMatchObject({
      account: { kind: "signed_in", login: "octocat" },
      device: "revoked",
      replacementPending: true,
    });

    expect(await service.forgetAccount()).toMatchObject({
      outcome: "forgotten",
    });
    await idle();
    expect(service.status()).toMatchObject({
      account: { kind: "signed_out" },
      replacementPending: false,
    });
    expect(await keyFiles()).toEqual([]);
    expect(await service.startSignIn()).toEqual({ outcome: "started" });
  });

  test.each<[string, SignInStart]>([
    [
      "does not start",
      {
        started: false,
        outcome: { kind: "failed", reason: "listener_unavailable" },
      },
    ],
    [
      "is cancelled",
      {
        started: true,
        opened: true,
        pairingCode: "ABCD-EFGH",
        cancel: () => undefined,
        outcome: Promise.resolve({ kind: "cancelled" }),
      },
    ],
  ])(
    "a new device whose kept record a sign-in saves is shown, also when that sign-in %s",
    async (_name, start) => {
      const h = harness();
      await existingDevice(h);
      const service = await accountServiceOver(h, async () => {
        // The record of the sign-in after the revocation, which could not be
        // saved then.
        const key = await h.keyStore.create({ kind: "system" });
        await h.records.write({
          ...deviceRecord(key.publicKey),
          deviceId: OTHER_DEVICE_ID,
        });
        return start;
      });
      await revoke(h, service);
      await idle();
      expect(service.status()).toMatchObject({
        account: { kind: "signed_out" },
        device: "revoked",
      });

      await signInToItsEnd(service);
      await idle();

      expect(service.status().account).toMatchObject({
        kind: "signed_in",
        deviceId: OTHER_DEVICE_ID,
      });
    },
  );
});

describe("provider keys (#33)", () => {
  // The provider key files live in the device key's folder and are deleted
  // with the device key (D4): by a removal that the API confirmed and by
  // `device_revoked`, never by a sign-out or by a removal whose answer is
  // unknown.
  const PROVIDER_CONNECTION = "0192f0a0-7b3c-7d4e-8f50-000000000101";
  const PROVIDER_KEY = "FAKE-PROVIDER-KEY-0123456789";

  function withProviderKeys(api: FakeApi = fakeApi()) {
    const providerKeys = createProviderKeyStore({
      folder: () => folder,
      platform: "win32",
      systemProtection: fakeSafeStorage,
      fileSystem: {
        ...fileSystem,
        // The folder check runs on Linux and macOS only, never on Windows.
        lstat: () => Promise.reject(new Error("Not used on Windows.")),
        chmod: () => Promise.reject(new Error("Not used on Windows.")),
      },
    });
    const reports: string[] = [];
    const h = harness(api, {}, (store) =>
      deletingProviderKeys(store, providerKeys, (message) =>
        reports.push(message),
      ),
    );
    const binding = {
      deviceId: DEVICE_ID,
      providerConnectionId: PROVIDER_CONNECTION,
    };
    return { h, providerKeys, binding, reports };
  }

  async function providerKeyFiles(): Promise<string[]> {
    try {
      return await fileSystem.readdir(path.join(folder, PROVIDER_KEY_FOLDER));
    } catch {
      return [];
    }
  }

  test("a sign-out keeps the provider keys with the device key", async () => {
    const { h, providerKeys, binding } = withProviderKeys();
    await existingDevice(h);
    await providerKeys.save(binding, PROVIDER_KEY, null);

    expect(await h.session.signOut()).toEqual({ ok: true, value: "reported" });

    expect(h.calls).not.toContain("key.delete");
    expect(await keyFiles()).toEqual([CURRENT_KEY_FILE, DEVICE_RECORD_FILE]);
    expect(await providerKeyFiles()).toEqual([`${PROVIDER_CONNECTION}.json`]);
    expect((await providerKeys.read(binding)).key).toBe(PROVIDER_KEY);
  });

  test("removing this device deletes every provider key file once the API confirmed it, after the device key", async () => {
    const { h, providerKeys, binding, reports } = withProviderKeys();
    await existingDevice(h);
    await providerKeys.save(binding, PROVIDER_KEY, null);
    await providerKeys.save(
      {
        ...binding,
        providerConnectionId: "0192f0a0-7b3c-7d4e-8f50-000000000102",
      },
      PROVIDER_KEY,
      "claude-sonnet-5-5",
    );
    expect(await providerKeyFiles()).toHaveLength(2);

    expect(await h.session.removeDevice()).toEqual({
      ok: true,
      value: "removed",
    });

    expect(await keyFiles()).toEqual([]);
    expect(await providerKeyFiles()).toEqual([]);
    expect(await providerKeys.check(binding)).toEqual({ key: "missing" });
    expect(reports).toEqual([]);
  });

  test("a removal whose answer is unknown keeps the device key and the provider keys", async () => {
    const api = fakeApi();
    const { h, providerKeys, binding } = withProviderKeys(api);
    await existingDevice(h);
    await providerKeys.save(binding, PROVIDER_KEY, null);
    api.intercept = (request) =>
      request.path === `/devices/${DEVICE_ID}/revoke`
        ? Promise.resolve(new Response(null, { status: 503 }))
        : undefined;

    expect(await h.session.removeDevice()).toEqual({
      ok: true,
      value: "pending",
    });

    expect(h.calls).not.toContain("key.delete");
    expect(await providerKeyFiles()).toEqual([`${PROVIDER_CONNECTION}.json`]);
    expect((await providerKeys.read(binding)).key).toBe(PROVIDER_KEY);
  });

  test("device_revoked deletes the provider keys with the device key", async () => {
    const { h, providerKeys, binding } = withProviderKeys();
    await existingDevice(h);
    await providerKeys.save(binding, PROVIDER_KEY, null);
    h.api.deviceState = "revoked";

    await h.session.listDevices();

    expect(h.session.state()).toEqual({ kind: "revoked" });
    expect(await providerKeyFiles()).toEqual([]);
  });
});
