import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  API_ERROR_STATUS,
  type ApiErrorCode,
  deviceAuthInput,
  type DeviceId,
  type SignInRequest,
  SignInRequestSchema,
  type UserId,
} from "@mymandev/protocol";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  type KeyFileSystem,
  nodeKeyFileSystem,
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
  type DeviceRecordStore,
} from "../device-record.ts";
import { deletingProviderKeys } from "../provider-keys/device-removal.ts";
import { ProviderKeyError } from "../provider-keys/errors.ts";
import {
  createProviderKeyStore,
  PROVIDER_KEY_FOLDER,
  type ProviderKeyStore,
} from "../provider-keys/store.ts";
import type { ScheduleTimer } from "../runtime.ts";
import {
  createSignInFlow,
  MAX_ANSWER_BYTES,
  OPEN_EXTERNAL_TIMEOUT_MS,
  REGISTRATION_RESEND_MS,
  SIGN_IN_REQUEST_TIMEOUT_MS,
  SIGN_IN_URL_WARNING,
  type SignInFlowDependencies,
  type SignInOutcome,
  type SignInStart,
  suggestedDeviceLabel,
  UNCERTAIN_REFUSAL_CODES,
} from "./flow.ts";
import { SIGN_IN_LISTENER_TIMEOUT_MS } from "./listener.ts";
import {
  createRegistrationMarkerStore,
  REGISTRATION_MARKER_FILE,
  type RegistrationMarkerStore,
} from "./registration-marker.ts";

const API_ORIGIN = "https://api.mymandev.example";
const SIGN_IN_URL = `${API_ORIGIN}/auth/sign-in`;
const SIGN_IN_CODE = "mmdc_ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8";
const DEVICE_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3" as DeviceId;
const OTHER_DEVICE_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192b7" as DeviceId;
const USER_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a4" as UserId;
const SPKI_ED25519_PREFIX = "302a300506032b6570032100";

const ANSWER = Object.freeze({
  userId: USER_ID,
  deviceId: DEVICE_ID,
  displayName: "The Octocat",
  login: "octocat",
  signInExpiresAt: "2026-12-02T10:00:00.000Z",
});

let root: string;
let folder: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "mymandev-sign-in-flow-"));
  folder = path.join(root, "MyManDev");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/**
 * A fake `safeStorage` with the asynchronous API: it "encrypts" by adding a
 * prefix, which is enough for the store on Windows.
 */
/** Every plain text that the fake encrypted: the private keys as PKCS#8 in base64. */
const encryptedPlainTexts: string[] = [];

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

type FetchHandler = (body: SignInRequest) => Response | Promise<Response>;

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

/** The same answer with a `Retry-After` header. */
function withRetryAfter(answer: Response, value: string): Response {
  const headers = new Headers(answer.headers);
  headers.set("retry-after", value);
  return new Response(answer.body, { status: answer.status, headers });
}

interface Harness {
  readonly keyStore: DeviceKeyStore;
  readonly records: DeviceRecordStore;
  readonly markers: RegistrationMarkerStore;
  readonly providerKeys: ProviderKeyStore;
  readonly opened: string[];
  readonly requests: { url: string; init: RequestInit; body: SignInRequest }[];
  readonly errors: string[];
  readonly timers: { delayMs: number; callback: () => void }[];
  readonly flow: ReturnType<typeof createSignInFlow>;
  answer: FetchHandler;
  openResult: () => Promise<boolean>;
}

function harness(overrides: Partial<SignInFlowDependencies> = {}): Harness {
  const providerKeys = createProviderKeyStore({
    folder: () => folder,
    platform: "win32",
    systemProtection: fakeSafeStorage,
  });
  // As in production: deleting the device key deletes the provider keys.
  const keyStore = deletingProviderKeys(
    createDeviceKeyStore({
      folder,
      platform: "win32",
      systemProtection: fakeSafeStorage,
    }),
    providerKeys,
    (message) => state.errors.push(message),
  );
  const records = createDeviceRecordStore({ folder, platform: "win32" });
  const markers = createRegistrationMarkerStore({ folder, platform: "win32" });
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
  const state: Harness = {
    keyStore,
    records,
    markers,
    providerKeys,
    opened: [],
    requests: [],
    errors: [],
    timers,
    answer: () => json(200, ANSWER),
    openResult: () => Promise.resolve(true),
    flow: undefined as unknown as Harness["flow"],
  };
  const flow = createSignInFlow({
    apiOrigin: { ok: true, origin: API_ORIGIN },
    keyStore,
    deviceRecords: records,
    registrationMarkers: markers,
    providerKeys,
    openExternal: (url) => {
      state.opened.push(url);
      return state.openResult();
    },
    fetch: async (url, init) => {
      const body = SignInRequestSchema.parse(JSON.parse(String(init.body)));
      state.requests.push({ url, init, body });
      return state.answer(body);
    },
    platform: "win32",
    scheduleTimer,
    listenerConnectionTimeoutMs: 2_000,
    onError: (message) => state.errors.push(message),
    ...overrides,
  });
  (state as { flow: Harness["flow"] }).flow = flow;
  return state;
}

/** Posts a form body to the listener, as the API's page does. */
function postForm(redirectUri: string, form: string): Promise<number> {
  const url = new URL(redirectUri);
  return new Promise((resolve, reject) => {
    const outgoing = request(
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

function authorizeParams(url: string): URLSearchParams {
  return new URL(url).searchParams;
}

function started(start: SignInStart) {
  if (!start.started) {
    throw new Error(`Not started: ${JSON.stringify(start.outcome)}`);
  }
  return start;
}

/** Delivers the code through the real listener of the attempt that opened this URL. */
async function deliverCode(authorizeUrl: string): Promise<void> {
  const params = authorizeParams(authorizeUrl);
  const form = new URLSearchParams({
    code: SIGN_IN_CODE,
    state: params.get("state") ?? "",
  }).toString();
  expect(await postForm(params.get("redirect_uri") ?? "", form)).toBe(200);
}

/** Starts a sign-in, delivers the code through the real listener, and returns the outcome. */
async function signIn(h: Harness): Promise<{
  outcome: SignInOutcome;
  start: SignInStart;
  authorizeUrl: string;
}> {
  const start = started(await h.flow.start());
  const authorizeUrl = h.opened.at(-1) ?? "";
  await deliverCode(authorizeUrl);
  return { outcome: await start.outcome, start, authorizeUrl };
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
  input: Parameters<typeof deviceAuthInput>[0],
  signature: string,
): boolean {
  return verify(
    null,
    Buffer.from(deviceAuthInput(input), "utf8"),
    publicKeyObject(publicKey),
    Buffer.from(signature, "base64url"),
  );
}

/** A raw Ed25519 public key as 64 hexadecimal characters, held by no store. */
function randomPublicKey(): string {
  const { x } = generateKeyPairSync("ed25519").publicKey.export({
    format: "jwk",
  });
  return Buffer.from(x ?? "", "base64url").toString("hex");
}

/** Waits until the flow scheduled a timer with this delay. */
async function waitForTimer(h: Harness, delayMs: number) {
  for (let round = 0; round < 500; round += 1) {
    const timer = h.timers.find((entry) => entry.delayMs === delayMs);
    if (timer !== undefined) {
      return timer;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("The timer was not scheduled.");
}

const RECORD: DeviceRecord = Object.freeze({
  deviceId: DEVICE_ID,
  userId: USER_ID,
  login: "octocat",
  displayName: "The Octocat",
  signInExpiresAt: "2026-11-30T10:00:00.000Z",
  publicKey: randomPublicKey(),
});

/** A device that signed in before: a record and a loaded key. */
async function existingDevice(h: Harness): Promise<string> {
  const key = await h.keyStore.create({ kind: "system" });
  await h.records.write({ ...RECORD, publicKey: key.publicKey });
  return key.publicKey;
}

const SERVER_ERROR = Object.freeze({
  statusCode: 500,
  error: "Internal Server Error",
  message: "Internal Server Error",
  code: "internal_error",
});

interface FakeApi {
  /** The public key that the API holds for the device of `RECORD`. */
  readonly publicKey: () => string;
  /** How many requests committed. */
  readonly commits: () => number;
  readonly handle: (body: SignInRequest) => Response;
  /** Drops the records of used codes, as a restart of the API does. */
  readonly restart: () => void;
}

/**
 * A fake of `POST /auth/sign-in` for the device of `RECORD`, in the API's
 * order: it takes the single-use code before every other check, verifies
 * both signatures against the key that it holds, and then holds the new key.
 * Like the API (#152), it keeps the verifier and redirect URI of the request
 * that took a code, in memory only, and answers a copy with both
 * `sign_in_code_used`. Unlike the API, it binds no challenge: it records the
 * verifier of whichever request took the code, which is the desktop's own in
 * every test here.
 */
function fakeApi(publicKey: string): FakeApi {
  const codes = new Set([SIGN_IN_CODE]);
  const used = new Map<string, { codeVerifier: string; redirectUri: string }>();
  let held = publicKey;
  let commits = 0;
  return {
    publicKey: () => held,
    commits: () => commits,
    restart: () => {
      used.clear();
    },
    handle: (body) => {
      if (!codes.delete(body.code)) {
        const taken = used.get(body.code);
        return errorAnswer(
          taken?.codeVerifier === body.codeVerifier &&
            taken.redirectUri === body.redirectUri
            ? "sign_in_code_used"
            : "auth_failed",
        );
      }
      used.set(body.code, {
        codeVerifier: body.codeVerifier,
        redirectUri: body.redirectUri,
      });
      const { device } = body;
      if (device.kind !== "existing" || device.deviceId !== DEVICE_ID) {
        return errorAnswer("auth_failed");
      }
      const input = {
        purpose: "sign-in",
        audience: API_ORIGIN,
        signInCode: body.code,
        deviceId: device.deviceId,
        newPublicKey: device.publicKey,
      } as const;
      if (
        device.publicKey === held ||
        !verifies(held, input, device.currentKeySignature) ||
        !verifies(device.publicKey, input, device.newKeySignature)
      ) {
        return errorAnswer("auth_failed");
      }
      held = device.publicKey;
      commits += 1;
      return json(200, ANSWER);
    },
  };
}

describe("a new device", () => {
  test("registers a new key with a platform label and writes the record", async () => {
    const h = harness();
    const { outcome, start, authorizeUrl } = await signIn(h);

    expect(start).toMatchObject({ started: true, opened: true });
    expect(started(start).pairingCode).toMatch(/^[0-9]{6}$/u);
    const params = authorizeParams(authorizeUrl);
    expect(
      authorizeUrl.startsWith(`${API_ORIGIN}/auth/github/authorize?`),
    ).toBe(true);
    expect(params.get("prompt")).toBe("select_account");
    expect(params.has("login")).toBe(false);

    expect(h.requests).toHaveLength(1);
    const [sent] = h.requests;
    expect(sent?.url).toBe(SIGN_IN_URL);
    expect(sent?.init.method).toBe("POST");
    expect(sent?.init.redirect).toBe("error");
    expect(sent?.init.headers).toMatchObject({
      "content-type": "application/json",
    });
    const body = sent?.body as SignInRequest;
    expect(body.code).toBe(SIGN_IN_CODE);
    expect(body.redirectUri).toBe(params.get("redirect_uri"));
    expect(body.device.kind).toBe("new");
    if (body.device.kind !== "new") {
      throw new Error("expected a new device");
    }
    expect(body.device.label).toBe("Windows computer");
    expect(body.device.platform).toBe("windows");
    expect(body.device.keyAlgorithm).toBe("ed25519");
    expect(body.device.previousDeviceId).toBeUndefined();
    expect(body.device.publicKey).toBe(h.keyStore.keys()?.current.publicKey);
    expect(
      verifies(
        body.device.publicKey,
        {
          purpose: "sign-in",
          audience: API_ORIGIN,
          signInCode: SIGN_IN_CODE,
          deviceId: null,
          newPublicKey: body.device.publicKey,
        },
        body.device.newKeySignature,
      ),
    ).toBe(true);

    expect(outcome).toEqual({
      kind: "signed_in",
      account: ANSWER,
      newDevice: true,
      login: "octocat",
    });
    expect(await h.records.read()).toEqual({
      kind: "record",
      record: { ...ANSWER, publicKey: body.device.publicKey },
    });
  }, 20_000);

  test("suggests a label from the platform only", () => {
    expect(suggestedDeviceLabel("windows")).toBe("Windows computer");
    expect(suggestedDeviceLabel("macos")).toBe("Mac");
    expect(suggestedDeviceLabel("linux")).toBe("Linux computer");
  });

  test("names the previous device when the key was lost", async () => {
    const h = harness();
    await h.records.write(RECORD);
    h.answer = () => json(200, { ...ANSWER, deviceId: OTHER_DEVICE_ID });
    const { outcome, authorizeUrl } = await signIn(h);

    const device = h.requests[0]?.body.device;
    expect(device).toMatchObject({
      kind: "new",
      previousDeviceId: DEVICE_ID,
    });
    // The record holds the login, so this is a repeated sign-in.
    expect(authorizeParams(authorizeUrl).get("login")).toBe("octocat");
    expect(authorizeParams(authorizeUrl).has("prompt")).toBe(false);
    expect(outcome).toMatchObject({ kind: "signed_in", newDevice: true });
    expect(await h.records.read()).toMatchObject({
      record: { deviceId: OTHER_DEVICE_ID },
    });
  }, 20_000);

  test("deletes a leftover key without a record first", async () => {
    const h = harness();
    const leftover = await h.keyStore.create({ kind: "system" });
    const { outcome } = await signIn(h);

    const device = h.requests[0]?.body.device;
    expect(device?.kind).toBe("new");
    expect(device?.publicKey).not.toBe(leftover.publicKey);
    expect(h.keyStore.keys()?.current.publicKey).toBe(device?.publicKey);
    expect(outcome).toMatchObject({ kind: "signed_in", newDevice: true });
  }, 20_000);

  test("refuses to start when a corrupt record sits next to a key, and keeps the key", async () => {
    const h = harness();
    const key = await h.keyStore.create({ kind: "system" });
    await h.records.write({ ...RECORD, publicKey: key.publicKey });
    await writeFile(path.join(folder, DEVICE_RECORD_FILE), "{");
    expect(await h.flow.start()).toEqual({
      started: false,
      outcome: { kind: "failed", reason: "record_unreadable" },
    });
    expect(await h.keyStore.hasKey()).toBe(true);
    expect(h.keyStore.keys()?.current.publicKey).toBe(key.publicKey);
    expect(h.opened).toEqual([]);
    expect(h.errors).toContain(
      "The device record is corrupt; the device key is kept.",
    );
  });

  test("keeps the key next to a record of another version", async () => {
    const h = harness();
    const key = await h.keyStore.create({ kind: "system" });
    await h.records.write({ ...RECORD, publicKey: key.publicKey });
    await writeFile(
      path.join(folder, DEVICE_RECORD_FILE),
      JSON.stringify({ version: 2, ...RECORD, publicKey: key.publicKey }),
    );
    expect(await h.flow.start()).toEqual({
      started: false,
      outcome: { kind: "failed", reason: "record_unreadable" },
    });
    expect(h.keyStore.keys()?.current.publicKey).toBe(key.publicKey);
  });

  test("registers a new device when a corrupt record has no key next to it", async () => {
    const h = harness();
    await h.records.write(RECORD);
    await writeFile(path.join(folder, DEVICE_RECORD_FILE), "{");
    const { outcome } = await signIn(h);

    expect(h.requests[0]?.body.device).toMatchObject({ kind: "new" });
    expect(h.requests[0]?.body.device).not.toHaveProperty("previousDeviceId");
    expect(h.errors).toContain("The device record is corrupt and is not used.");
    expect(outcome).toMatchObject({ kind: "signed_in" });
  }, 20_000);

  test("keeps a new device's key and the old record on a 5xx answer, and sends the same key again next time (#153)", async () => {
    const h = harness();
    // The key of the recorded device was lost.
    await h.records.write(RECORD);
    h.answer = () => json(500, SERVER_ERROR);
    const first = await signIn(h);

    expect(first.outcome).toEqual({ kind: "failed", reason: "server_error" });
    const kept = h.requests[0]?.body.device.publicKey;
    expect(h.keyStore.keys()?.current.publicKey).toBe(kept);
    expect(await h.keyStore.hasKey()).toBe(true);
    expect(await h.records.read()).toEqual({ kind: "record", record: RECORD });
    expect(await h.markers.read()).toMatchObject({
      kind: "marker",
      marker: { publicKey: kept },
    });

    // The kept key is not the record's device's key, so it is never used
    // with that device ID: the next attempt sends it again as a new device
    // that names the record's device, and the API answers with the device
    // that it registered.
    h.answer = () => json(200, { ...ANSWER, deviceId: OTHER_DEVICE_ID });
    const second = await signIn(h);
    const device = h.requests[1]?.body.device;
    expect(device).toMatchObject({
      kind: "new",
      publicKey: kept,
      previousDeviceId: DEVICE_ID,
    });
    if (device?.kind !== "new") {
      throw new Error("expected a new device");
    }
    expect(
      verifies(
        device.publicKey,
        {
          purpose: "sign-in",
          audience: API_ORIGIN,
          signInCode: SIGN_IN_CODE,
          deviceId: null,
          newPublicKey: device.publicKey,
        },
        device.newKeySignature,
      ),
    ).toBe(true);
    expect(second.outcome).toMatchObject({
      kind: "signed_in",
      newDevice: true,
    });
    expect(await h.records.read()).toMatchObject({
      record: { deviceId: OTHER_DEVICE_ID, publicKey: kept },
    });
    expect(h.keyStore.keys()?.current.publicKey).toBe(kept);
    expect(await h.markers.read()).toEqual({ kind: "none" });
  }, 30_000);

  test("keeps a first sign-in's key when no answer arrives", async () => {
    const h = harness();
    h.answer = () => {
      throw new TypeError("fetch failed");
    };
    const { outcome } = await signIn(h);
    expect(outcome).toEqual({ kind: "failed", reason: "no_answer" });
    expect(h.keyStore.keys()?.current.publicKey).toBe(
      h.requests[0]?.body.device.publicKey,
    );
    expect(await h.records.read()).toEqual({ kind: "none" });
  }, 20_000);

  test("keeps a first sign-in's key on 409 with sign_in_code_used (#152)", async () => {
    const h = harness();
    expect(errorAnswer("sign_in_code_used").status).toBe(409);
    h.answer = () => errorAnswer("sign_in_code_used");
    const { outcome } = await signIn(h);
    expect(outcome).toEqual({
      kind: "failed",
      reason: "uncertain_refusal",
      apiError: "sign_in_code_used",
    });
    expect(h.keyStore.keys()?.current.publicKey).toBe(
      h.requests[0]?.body.device.publicKey,
    );
    expect(await h.records.read()).toEqual({ kind: "none" });
  }, 20_000);

  test.each(UNCERTAIN_REFUSAL_CODES)(
    "keeps a new device's key and the old record on %s",
    async (code) => {
      const h = harness();
      // The key of the recorded device was lost.
      await h.records.write(RECORD);
      h.answer = () => errorAnswer(code);
      const { outcome } = await signIn(h);

      expect(outcome).toEqual({
        kind: "failed",
        reason: "uncertain_refusal",
        apiError: code,
      });
      expect(h.keyStore.keys()?.current.publicKey).toBe(
        h.requests[0]?.body.device.publicKey,
      );
      expect(await h.records.read()).toEqual({
        kind: "record",
        record: RECORD,
      });
      expect(h.errors).toContain(
        "The sign-in request got a refusal that may follow a commit.",
      );
    },
    20_000,
  );

  test("writes the record a second time when the first write fails", async () => {
    const records = createDeviceRecordStore({ folder, platform: "win32" });
    let writes = 0;
    const h = harness({
      deviceRecords: {
        read: records.read,
        delete: records.delete,
        write: async (record) => {
          writes += 1;
          if (writes === 1) {
            throw new Error("disk full");
          }
          await records.write(record);
        },
      },
    });
    const { outcome } = await signIn(h);
    expect(outcome).toMatchObject({ kind: "signed_in" });
    expect(writes).toBe(2);
    expect(h.errors).toContain("The device record could not be written.");
    expect(await records.read()).toMatchObject({ kind: "record" });
  }, 20_000);

  test("keeps an unsaved record and writes it before the next attempt", async () => {
    const records = createDeviceRecordStore({ folder, platform: "win32" });
    let failing = true;
    const h = harness({
      deviceRecords: {
        read: records.read,
        delete: records.delete,
        write: (record) =>
          failing
            ? Promise.reject(new Error("disk full"))
            : records.write(record),
      },
    });
    const { outcome } = await signIn(h);
    expect(outcome).toEqual({ kind: "failed", reason: "record_not_saved" });
    const registered = h.requests[0]?.body.device.publicKey;

    // While the record still cannot be written, nothing else happens.
    expect(await h.flow.start()).toEqual({
      started: false,
      outcome: { kind: "failed", reason: "record_not_saved" },
    });
    expect(h.keyStore.keys()?.current.publicKey).toBe(registered);

    // Then the record is written first, and the key is the device's key.
    failing = false;
    const next = started(await h.flow.start());
    expect(await records.read()).toEqual({
      kind: "record",
      record: { ...ANSWER, publicKey: registered },
    });
    expect(authorizeParams(h.opened.at(-1) ?? "").get("login")).toBe("octocat");
    next.cancel();
    await next.outcome;
    expect(h.keyStore.keys()?.current.publicKey).toBe(registered);
  }, 20_000);
});

describe("a new device's registration without a clear answer (#153)", () => {
  const FIRST = Date.parse("2026-11-03T10:00:00.000Z");

  /** A first sign-in whose request got no answer; returns the key it sent. */
  async function unanswered(h: Harness): Promise<string> {
    h.answer = () => {
      throw new TypeError("fetch failed");
    };
    const { outcome } = await signIn(h);
    expect(outcome).toEqual({ kind: "failed", reason: "no_answer" });
    const key = h.requests.at(-1)?.body.device.publicKey;
    if (key === undefined) {
      throw new Error("nothing was sent");
    }
    return key;
  }

  /** The new device's request of the latest attempt. */
  function lastNewDevice(h: Harness) {
    const device = h.requests.at(-1)?.body.device;
    if (device?.kind !== "new") {
      throw new Error("expected a new device");
    }
    return device;
  }

  test("writes the marker with the key and the time before the request", async () => {
    const h = harness({ wallClock: () => FIRST });
    let during: unknown;
    h.answer = async () => {
      during = await h.markers.read();
      throw new TypeError("fetch failed");
    };
    await signIn(h);
    const key = h.requests[0]?.body.device.publicKey;
    const marker = { publicKey: key, at: new Date(FIRST).toISOString() };
    expect(during).toEqual({ kind: "marker", marker });
    expect(
      JSON.parse(
        await readFile(path.join(folder, REGISTRATION_MARKER_FILE), "utf8"),
      ),
    ).toEqual({ version: 1, ...marker });
  }, 20_000);

  test("a first sign-in sends the same key again, without a previous device, keeps the first time, and writes the record with the device that the API answers", async () => {
    let clock = FIRST;
    const h = harness({ wallClock: () => clock });
    const key = await unanswered(h);

    clock += 60 * 60_000;
    let during: unknown;
    h.answer = async () => {
      during = await h.markers.read();
      return json(200, ANSWER);
    };
    const { outcome } = await signIn(h);
    const device = lastNewDevice(h);
    expect(device.publicKey).toBe(key);
    expect(device).not.toHaveProperty("previousDeviceId");
    expect(
      verifies(
        key,
        {
          purpose: "sign-in",
          audience: API_ORIGIN,
          signInCode: SIGN_IN_CODE,
          deviceId: null,
          newPublicKey: key,
        },
        device.newKeySignature,
      ),
    ).toBe(true);
    expect(during).toEqual({
      kind: "marker",
      marker: { publicKey: key, at: new Date(FIRST).toISOString() },
    });
    expect(outcome).toMatchObject({ kind: "signed_in", newDevice: true });
    expect(await h.records.read()).toEqual({
      kind: "record",
      record: { ...ANSWER, publicKey: key },
    });
    expect(await h.markers.read()).toEqual({ kind: "none" });
  }, 30_000);

  test("keeps the key, the marker, and its first time when the resend gets no clear answer again", async () => {
    let clock = FIRST;
    const h = harness({ wallClock: () => clock });
    const key = await unanswered(h);
    clock += 60 * 60_000;
    h.answer = () => json(500, SERVER_ERROR);
    expect((await signIn(h)).outcome).toEqual({
      kind: "failed",
      reason: "server_error",
    });
    expect(lastNewDevice(h).publicKey).toBe(key);
    expect(h.keyStore.keys()?.current.publicKey).toBe(key);
    expect(await h.markers.read()).toEqual({
      kind: "marker",
      marker: { publicKey: key, at: new Date(FIRST).toISOString() },
    });
  }, 30_000);

  test("a certain refusal of the resend deletes the key and the marker, and the next attempt registers a new key", async () => {
    const h = harness({ wallClock: () => FIRST });
    const key = await unanswered(h);
    h.answer = () => errorAnswer("conflict");
    expect((await signIn(h)).outcome).toEqual({
      kind: "refused",
      code: "conflict",
    });
    expect(lastNewDevice(h).publicKey).toBe(key);
    expect(await h.keyStore.hasKey()).toBe(false);
    expect(await h.markers.read()).toEqual({ kind: "none" });

    h.answer = () => json(200, ANSWER);
    await signIn(h);
    expect(lastNewDevice(h).publicKey).not.toBe(key);
  }, 30_000);

  test("sends the key again until 7 days after the first attempt, then deletes it and registers a new key", async () => {
    let clock = FIRST;
    const h = harness({ wallClock: () => clock });
    const key = await unanswered(h);
    expect(REGISTRATION_RESEND_MS).toBe(7 * 24 * 60 * 60_000);

    clock = FIRST + REGISTRATION_RESEND_MS - 1;
    h.answer = () => json(500, SERVER_ERROR);
    await signIn(h);
    expect(lastNewDevice(h).publicKey).toBe(key);

    clock = FIRST + REGISTRATION_RESEND_MS;
    await signIn(h);
    const fresh = lastNewDevice(h).publicKey;
    expect(fresh).not.toBe(key);
    expect(h.keyStore.keys()?.current.publicKey).toBe(fresh);
    // The new key's own registration got no clear answer either.
    expect(await h.markers.read()).toEqual({
      kind: "marker",
      marker: { publicKey: fresh, at: new Date(clock).toISOString() },
    });
  }, 30_000);

  test("does not send the key again when the marker's time is in the future", async () => {
    let clock = FIRST;
    const h = harness({ wallClock: () => clock });
    const key = await unanswered(h);
    clock = FIRST - 1;
    h.answer = () => json(200, ANSWER);
    await signIn(h);
    expect(lastNewDevice(h).publicKey).not.toBe(key);
    expect(await h.markers.read()).toEqual({ kind: "none" });
  }, 30_000);

  test("a marker that names another key, or a corrupt one, is dropped, and a leftover key is deleted as before", async () => {
    const h = harness({ wallClock: () => FIRST });
    h.answer = () => json(200, ANSWER);
    const leftover = await h.keyStore.create({ kind: "system" });
    await h.markers.write({
      publicKey: randomPublicKey(),
      at: new Date(FIRST).toISOString(),
    });
    await signIn(h);
    expect(lastNewDevice(h).publicKey).not.toBe(leftover.publicKey);
    expect(await h.markers.read()).toEqual({ kind: "none" });

    await h.records.delete();
    const corruptLeftover = h.keyStore.keys()?.current.publicKey;
    await writeFile(path.join(folder, REGISTRATION_MARKER_FILE), "{");
    await signIn(h);
    expect(lastNewDevice(h).publicKey).not.toBe(corruptLeftover);
    expect(h.errors).toContain(
      "The registration marker is corrupt and is not used.",
    );
    expect(await h.markers.read()).toEqual({ kind: "none" });
  }, 30_000);

  test("a marker whose key the record names is dropped, and the device signs in as an existing device", async () => {
    const h = harness({ wallClock: () => FIRST });
    const key = await existingDevice(h);
    await h.markers.write({
      publicKey: key,
      at: new Date(FIRST).toISOString(),
    });
    await signIn(h);
    expect(h.requests[0]?.body.device).toMatchObject({
      kind: "existing",
      deviceId: DEVICE_ID,
    });
    expect(await h.markers.read()).toEqual({ kind: "none" });
  }, 20_000);

  test("after a restart, the loaded key is sent again; a key that is not loaded is deleted as before", async () => {
    const h = harness({ wallClock: () => FIRST });
    const key = await unanswered(h);

    const restarted = harness({ wallClock: () => FIRST });
    await restarted.keyStore.load();
    restarted.answer = () => json(500, SERVER_ERROR);
    await signIn(restarted);
    expect(lastNewDevice(restarted).publicKey).toBe(key);

    // A store that never loaded the key cannot sign with it.
    const notLoaded = harness({ wallClock: () => FIRST });
    notLoaded.answer = () => json(200, ANSWER);
    await signIn(notLoaded);
    expect(lastNewDevice(notLoaded).publicKey).not.toBe(key);
    expect(await notLoaded.markers.read()).toEqual({ kind: "none" });
  }, 30_000);

  test("after a 200 whose record could not be written and a restart, sends the same key again and writes the record", async () => {
    const records = createDeviceRecordStore({ folder, platform: "win32" });
    const h = harness({
      wallClock: () => FIRST,
      deviceRecords: {
        read: records.read,
        delete: records.delete,
        write: () => Promise.reject(new Error("disk full")),
      },
    });
    expect((await signIn(h)).outcome).toEqual({
      kind: "failed",
      reason: "record_not_saved",
    });
    const key = lastNewDevice(h).publicKey;
    expect(await h.markers.read()).toMatchObject({
      marker: { publicKey: key },
    });

    // The application quit before the record could be written.
    const restarted = harness({ wallClock: () => FIRST });
    await restarted.keyStore.load();
    const { outcome } = await signIn(restarted);
    expect(lastNewDevice(restarted).publicKey).toBe(key);
    expect(outcome).toMatchObject({ kind: "signed_in" });
    expect(await restarted.records.read()).toEqual({
      kind: "record",
      record: { ...ANSWER, publicKey: key },
    });
    expect(await restarted.markers.read()).toEqual({ kind: "none" });
  }, 30_000);

  test("a cancelled attempt keeps the key and the marker for the next one, also after the code arrived", async () => {
    const h = harness({ wallClock: () => FIRST });
    const key = await unanswered(h);
    const start = started(await h.flow.start());
    start.cancel();
    expect(await start.outcome).toEqual({ kind: "cancelled" });
    expect(h.keyStore.keys()?.current.publicKey).toBe(key);
    expect(await h.markers.read()).toMatchObject({
      marker: { publicKey: key },
    });

    // Cancelled once the code arrived, before the request: nothing is sent,
    // and the key that the API may hold stays.
    let cancel = (): void => undefined;
    const late = started(await h.flow.start({ onCallback: () => cancel() }));
    cancel = late.cancel;
    await deliverCode(h.opened.at(-1) ?? "");
    expect(await late.outcome).toEqual({ kind: "cancelled" });
    expect(h.requests).toHaveLength(1);
    expect(h.keyStore.keys()?.current.publicKey).toBe(key);
    expect(await h.markers.read()).toMatchObject({
      marker: { publicKey: key },
    });

    h.answer = () => json(200, ANSWER);
    await signIn(h);
    expect(lastNewDevice(h).publicKey).toBe(key);
  }, 30_000);

  test("a fresh key cancelled once the code arrived is deleted without a marker", async () => {
    const h = harness({ wallClock: () => FIRST });
    let cancel = (): void => undefined;
    const start = started(await h.flow.start({ onCallback: () => cancel() }));
    cancel = start.cancel;
    await deliverCode(h.opened.at(-1) ?? "");
    expect(await start.outcome).toEqual({ kind: "cancelled" });
    expect(h.requests).toEqual([]);
    expect(await h.keyStore.hasKey()).toBe(false);
    expect(await h.markers.read()).toEqual({ kind: "none" });
  }, 20_000);

  test("signs nothing when the key to send again changed during the attempt", async () => {
    const h = harness({ wallClock: () => FIRST });
    await unanswered(h);
    const start = started(await h.flow.start());
    await h.keyStore.delete();
    const other = await h.keyStore.create({ kind: "system" });
    await deliverCode(h.opened.at(-1) ?? "");
    expect(await start.outcome).toEqual({
      kind: "failed",
      reason: "key_changed",
    });
    expect(h.requests).toHaveLength(1);
    expect(h.keyStore.keys()?.current.publicKey).toBe(other.publicKey);
    expect(h.errors).toContain("The device key changed during the sign-in.");
  }, 30_000);

  test("never writes the record with the device whose key was lost", async () => {
    const h = harness({ wallClock: () => FIRST });
    await h.records.write(RECORD);
    const key = await unanswered(h);
    expect(lastNewDevice(h).previousDeviceId).toBe(DEVICE_ID);

    h.answer = () => json(200, ANSWER);
    expect((await signIn(h)).outcome).toEqual({
      kind: "failed",
      reason: "unexpected_response",
    });
    expect(lastNewDevice(h)).toMatchObject({
      publicKey: key,
      previousDeviceId: DEVICE_ID,
    });
    expect(await h.records.read()).toEqual({ kind: "record", record: RECORD });
    expect(h.keyStore.keys()?.current.publicKey).toBe(key);
    expect(await h.markers.read()).toMatchObject({
      marker: { publicKey: key },
    });
    expect(h.errors).toContain("The sign-in answer named the replaced device.");
  }, 30_000);

  test("a marker that cannot be read stops an attempt that would delete a key, and keeps the key", async () => {
    const markers = createRegistrationMarkerStore({
      folder,
      platform: "win32",
    });
    let unreadable = false;
    const h = harness({
      wallClock: () => FIRST,
      registrationMarkers: {
        read: () =>
          unreadable ? Promise.reject(new Error("EACCES")) : markers.read(),
        write: markers.write,
        delete: markers.delete,
      },
    });
    const key = await unanswered(h);
    unreadable = true;
    expect(await h.flow.start()).toEqual({
      started: false,
      outcome: { kind: "failed", reason: "record_unreadable" },
    });
    expect(h.keyStore.keys()?.current.publicKey).toBe(key);
    expect(h.opened).toHaveLength(1);
    expect(h.errors).toContain(
      "The registration marker could not be read; the device key is kept.",
    );
    // With a record and a key that is not the record's, too.
    await h.records.write(RECORD);
    expect(await h.flow.start()).toMatchObject({
      outcome: { reason: "record_unreadable" },
    });
    expect(h.keyStore.keys()?.current.publicKey).toBe(key);

    // An attempt that deletes no key does not need the marker.
    await h.records.write({ ...RECORD, publicKey: key });
    h.answer = () => json(200, ANSWER);
    expect((await signIn(h)).outcome).toMatchObject({ kind: "signed_in" });
    expect(h.requests.at(-1)?.body.device.kind).toBe("existing");
  }, 30_000);

  test("without a marker that could be written, the next attempt deletes the key as before", async () => {
    const markers = createRegistrationMarkerStore({
      folder,
      platform: "win32",
    });
    const h = harness({
      wallClock: () => FIRST,
      registrationMarkers: {
        read: markers.read,
        delete: markers.delete,
        write: () => Promise.reject(new Error("disk full")),
      },
    });
    const key = await unanswered(h);
    expect(h.errors).toContain("The registration marker could not be saved.");
    h.answer = () => json(200, ANSWER);
    await signIn(h);
    expect(lastNewDevice(h).publicKey).not.toBe(key);
  }, 30_000);
});

describe("the provider keys of a device whose key was lost (#33)", () => {
  const CONNECTION_ID = "0192f0a0-7b3c-7d4e-8f50-000000000101";

  /** Stores a provider key of the device of `RECORD`. */
  async function storeProviderKey(h: Harness): Promise<void> {
    await h.providerKeys.save(
      { deviceId: DEVICE_ID, providerConnectionId: CONNECTION_ID },
      "FAKE-PROVIDER-KEY-0123456789",
      null,
    );
    expect(await providerKeyFiles()).toEqual([`${CONNECTION_ID}.json`]);
  }

  function providerKeyFiles(): Promise<string[]> {
    return readdir(path.join(folder, PROVIDER_KEY_FOLDER));
  }

  test("a sign-in that registers a new device deletes them, and not before the API registered it", async () => {
    const h = harness();
    await h.records.write(RECORD);
    await storeProviderKey(h);
    let atRequest: string[] = [];
    h.answer = async () => {
      atRequest = await providerKeyFiles();
      return json(200, { ...ANSWER, deviceId: OTHER_DEVICE_ID });
    };

    expect((await signIn(h)).outcome).toMatchObject({
      kind: "signed_in",
      newDevice: true,
    });

    expect(atRequest).toEqual([`${CONNECTION_ID}.json`]);
    expect(await providerKeyFiles()).toEqual([]);
    expect(h.errors).toEqual([]);
  }, 20_000);

  test("a sign-in cancelled before the code and one without an answer keep them, and the next one that registers the device deletes them", async () => {
    const h = harness();
    await h.records.write(RECORD);
    await storeProviderKey(h);

    const cancelled = started(await h.flow.start());
    cancelled.cancel();
    expect(await cancelled.outcome).toEqual({ kind: "cancelled" });
    expect(await providerKeyFiles()).toEqual([`${CONNECTION_ID}.json`]);

    h.answer = () => {
      throw new TypeError("fetch failed");
    };
    expect((await signIn(h)).outcome).toEqual({
      kind: "failed",
      reason: "no_answer",
    });
    expect(await providerKeyFiles()).toEqual([`${CONNECTION_ID}.json`]);

    h.answer = () => json(200, { ...ANSWER, deviceId: OTHER_DEVICE_ID });
    expect((await signIn(h)).outcome).toMatchObject({ kind: "signed_in" });
    expect(await providerKeyFiles()).toEqual([]);
  }, 30_000);

  test("they are deleted also when the new device's record cannot be saved", async () => {
    const records = createDeviceRecordStore({ folder, platform: "win32" });
    await records.write(RECORD);
    const h = harness({
      deviceRecords: {
        read: records.read,
        delete: records.delete,
        write: () => Promise.reject(new Error("disk full")),
      },
    });
    await storeProviderKey(h);
    h.answer = () => json(200, { ...ANSWER, deviceId: OTHER_DEVICE_ID });

    expect((await signIn(h)).outcome).toEqual({
      kind: "failed",
      reason: "record_not_saved",
    });

    expect(await providerKeyFiles()).toEqual([]);
  }, 20_000);

  test("one that cannot be deleted is reported and does not fail the sign-in", async () => {
    const h = harness({
      providerKeys: {
        removeAll: () => Promise.reject(new ProviderKeyError("delete_failed")),
      },
    });
    await h.records.write(RECORD);
    h.answer = () => json(200, { ...ANSWER, deviceId: OTHER_DEVICE_ID });

    expect((await signIn(h)).outcome).toMatchObject({
      kind: "signed_in",
      newDevice: true,
    });

    expect(await h.records.read()).toMatchObject({
      record: { deviceId: OTHER_DEVICE_ID },
    });
    expect(h.errors).toEqual([
      "The provider keys could not be deleted with the device key.",
    ]);
  }, 20_000);

  test("a device that renews its sign-in keeps them", async () => {
    const h = harness();
    await existingDevice(h);
    await storeProviderKey(h);

    expect((await signIn(h)).outcome).toMatchObject({
      kind: "signed_in",
      newDevice: false,
    });

    expect(await providerKeyFiles()).toEqual([`${CONNECTION_ID}.json`]);
  }, 20_000);
});

describe("an existing device", () => {
  test("keeps the replacement pending when the record cannot be written after a 200", async () => {
    const records = createDeviceRecordStore({ folder, platform: "win32" });
    let failing = true;
    const h = harness({
      deviceRecords: {
        read: records.read,
        delete: records.delete,
        write: (record) =>
          failing
            ? Promise.reject(new Error("locked by another program"))
            : records.write(record),
      },
    });
    const previousKey = await existingDevice(h);
    const { outcome } = await signIn(h);
    const newKey = h.requests[0]?.body.device.publicKey;

    expect(outcome).toEqual({ kind: "failed", reason: "record_not_saved" });
    // Not confirmed: both keys are kept, and the record names the previous one.
    expect(h.keyStore.keys()?.current.publicKey).toBe(newKey);
    expect(h.keyStore.keys()?.previous?.publicKey).toBe(previousKey);
    expect(await records.read()).toEqual({
      kind: "record",
      record: { ...RECORD, publicKey: previousKey },
    });

    // In the same run, the next start writes the record first and then
    // confirms the replacement.
    failing = false;
    const next = started(await h.flow.start());
    expect(await records.read()).toEqual({
      kind: "record",
      record: { ...ANSWER, publicKey: newKey },
    });
    expect(h.keyStore.keys()?.previous).toBeNull();
    expect(h.keyStore.keys()?.current.publicKey).toBe(newKey);
    expect(authorizeParams(h.opened.at(-1) ?? "").get("login")).toBe("octocat");
    next.cancel();
    await next.outcome;
  }, 20_000);

  test("after a restart without the record write, keeps both keys and sends nothing", async () => {
    const records = createDeviceRecordStore({ folder, platform: "win32" });
    const h = harness({
      deviceRecords: {
        read: records.read,
        delete: records.delete,
        write: () => Promise.reject(new Error("locked by another program")),
      },
    });
    const previousKey = await existingDevice(h);
    await signIn(h);
    const newKey = h.requests[0]?.body.device.publicKey;

    // A restart: a new store loads the keys from disk, and the record in
    // memory is gone.
    const restarted = harness();
    await restarted.keyStore.load();
    expect(await restarted.flow.start()).toEqual({
      started: false,
      outcome: { kind: "failed", reason: "replacement_pending" },
    });
    expect(restarted.opened).toEqual([]);
    expect(restarted.requests).toEqual([]);
    expect(await restarted.keyStore.hasKey()).toBe(true);
    expect(restarted.keyStore.keys()?.current.publicKey).toBe(newKey);
    expect(restarted.keyStore.keys()?.previous?.publicKey).toBe(previousKey);
  }, 20_000);

  test("after a stop between the record write and the confirmation, confirms and signs in as the same device", async () => {
    const h = harness();
    await existingDevice(h);
    // The flow wrote the record with the new key after a 200 and stopped
    // before it confirmed the replacement.
    const keys = await h.keyStore.replace();
    await h.records.write({ ...ANSWER, publicKey: keys.current.publicKey });

    const restarted = harness();
    await restarted.keyStore.load();
    expect(restarted.keyStore.keys()?.previous).not.toBeNull();
    const { outcome, authorizeUrl } = await signIn(restarted);

    expect(authorizeParams(authorizeUrl).get("login")).toBe("octocat");
    const device = restarted.requests[0]?.body.device;
    if (device?.kind !== "existing") {
      throw new Error("expected an existing device");
    }
    expect(device.deviceId).toBe(DEVICE_ID);
    expect(device).not.toHaveProperty("previousDeviceId");
    // The confirmed key signed as the device's current key.
    expect(
      verifies(
        keys.current.publicKey,
        {
          purpose: "sign-in",
          audience: API_ORIGIN,
          signInCode: SIGN_IN_CODE,
          deviceId: DEVICE_ID,
          newPublicKey: device.publicKey,
        },
        device.currentKeySignature,
      ),
    ).toBe(true);
    expect(outcome).toMatchObject({ kind: "signed_in", newDevice: false });
    expect(restarted.keyStore.keys()?.previous).toBeNull();
  }, 20_000);

  test("replaces the key with two signatures over the same input, and confirms it", async () => {
    const h = harness();
    const previousKey = await existingDevice(h);
    const { outcome, authorizeUrl } = await signIn(h);

    const params = authorizeParams(authorizeUrl);
    expect(params.get("login")).toBe("octocat");
    expect(params.has("prompt")).toBe(false);

    const device = h.requests[0]?.body.device;
    if (device?.kind !== "existing") {
      throw new Error("expected an existing device");
    }
    expect(device.deviceId).toBe(DEVICE_ID);
    expect(device.publicKey).not.toBe(previousKey);
    const input = {
      purpose: "sign-in",
      audience: API_ORIGIN,
      signInCode: SIGN_IN_CODE,
      deviceId: DEVICE_ID,
      newPublicKey: device.publicKey,
    } as const;
    expect(verifies(previousKey, input, device.currentKeySignature)).toBe(true);
    expect(verifies(device.publicKey, input, device.newKeySignature)).toBe(
      true,
    );

    expect(outcome).toEqual({
      kind: "signed_in",
      account: ANSWER,
      newDevice: false,
      login: "octocat",
    });
    // Confirmed: the previous key is gone, and the new key is current.
    const keys = h.keyStore.keys();
    expect(keys?.previous).toBeNull();
    expect(keys?.current.publicKey).toBe(device.publicKey);
    expect(await h.records.read()).toEqual({
      kind: "record",
      record: { ...ANSWER, publicKey: device.publicKey },
    });
  }, 20_000);

  test("refuses to start while a key is not loaded", async () => {
    const h = harness();
    await existingDevice(h);
    const fresh = harness();
    expect(await fresh.flow.start()).toEqual({
      started: false,
      outcome: { kind: "failed", reason: "key_not_loaded" },
    });
    expect(fresh.opened).toEqual([]);
  });

  test("refuses to start while a replacement is pending", async () => {
    const h = harness();
    await existingDevice(h);
    await h.keyStore.replace();
    expect(await h.flow.start()).toEqual({
      started: false,
      outcome: { kind: "failed", reason: "replacement_pending" },
    });
  });

  test("signs nothing when the previous key is not the record's key after the replacement", async () => {
    const h = harness();
    const recordKey = await existingDevice(h);
    const start = started(await h.flow.start());
    // The key store changes while the attempt waits for the code.
    await h.keyStore.replace();
    await h.keyStore.confirmReplacement();
    const changed = h.keyStore.keys()?.current.publicKey;
    expect(changed).not.toBe(recordKey);
    await deliverCode(h.opened.at(-1) ?? "");

    expect(await start.outcome).toEqual({
      kind: "failed",
      reason: "key_changed",
    });
    expect(h.requests).toEqual([]);
    // The replacement is abandoned: the store holds what it held before.
    expect(h.keyStore.keys()?.current.publicKey).toBe(changed);
    expect(h.keyStore.keys()?.previous).toBeNull();
    expect(h.errors).toContain("The device key changed during the sign-in.");
  }, 20_000);
});

describe("answers of the API", () => {
  test.each(["sign_in_required", "conflict", "bad_request"] as const)(
    "abandons the replacement on a 4xx answer with %s",
    async (code) => {
      const h = harness();
      const previousKey = await existingDevice(h);
      h.answer = () => errorAnswer(code);
      const { outcome } = await signIn(h);

      expect(outcome).toEqual({ kind: "refused", code });
      const keys = h.keyStore.keys();
      expect(keys?.current.publicKey).toBe(previousKey);
      expect(keys?.previous).toBeNull();
      expect(await h.records.read()).toEqual({
        kind: "record",
        record: { ...RECORD, publicKey: previousKey },
      });
    },
    20_000,
  );

  test.each(UNCERTAIN_REFUSAL_CODES)(
    "keeps the replacement pending on %s",
    async (code) => {
      const h = harness();
      const previousKey = await existingDevice(h);
      h.answer = () => errorAnswer(code);
      const { outcome } = await signIn(h);

      expect(outcome).toEqual({
        kind: "failed",
        reason: "uncertain_refusal",
        apiError: code,
      });
      const keys = h.keyStore.keys();
      expect(keys?.previous?.publicKey).toBe(previousKey);
      expect(keys?.current.publicKey).toBe(
        h.requests[0]?.body.device.publicKey,
      );
      expect(await h.records.read()).toEqual({
        kind: "record",
        record: { ...RECORD, publicKey: previousKey },
      });
    },
    20_000,
  );

  test("keeps the key that the API holds when a resent copy of a committed request gets 409 with sign_in_code_used (#152)", async () => {
    const h = harness();
    const previousKey = await existingDevice(h);
    const api = fakeApi(previousKey);
    const statuses: number[] = [];
    // The fetch delivers the request twice, as `net.fetch` or a proxy can
    // after the connection failed: the first copy commits but its answer is
    // lost, and only the answer to the second copy arrives.
    h.answer = (body) => {
      api.handle(body);
      const answer = api.handle(body);
      statuses.push(answer.status);
      return answer;
    };
    const { outcome } = await signIn(h);

    expect(statuses).toEqual([409]);
    expect(api.commits()).toBe(1);
    expect(outcome).toEqual({
      kind: "failed",
      reason: "uncertain_refusal",
      apiError: "sign_in_code_used",
    });
    // The replacement stays pending, with the key that the API holds.
    const keys = h.keyStore.keys();
    expect(keys?.current.publicKey).toBe(api.publicKey());
    expect(keys?.previous?.publicKey).toBe(previousKey);
    expect(await h.records.read()).toEqual({
      kind: "record",
      record: { ...RECORD, publicKey: previousKey },
    });
  }, 20_000);

  test("keeps the key that the API holds when a resent copy of a committed request gets auth_failed", async () => {
    const h = harness();
    const previousKey = await existingDevice(h);
    const api = fakeApi(previousKey);
    // The fetch delivers the request twice, as `net.fetch` or a proxy can
    // after the connection failed: the first copy commits but its answer is
    // lost, and only the answer to the second copy arrives. The API
    // restarted in between and lost its record of the code (#152).
    h.answer = (body) => {
      api.handle(body);
      api.restart();
      return api.handle(body);
    };
    const { outcome } = await signIn(h);
    const newKey = h.requests[0]?.body.device.publicKey;

    expect(api.commits()).toBe(1);
    expect(api.publicKey()).toBe(newKey);
    // The replacement stays pending: the key that the API holds is kept,
    // next to the previous key, and the record still names the previous key.
    const keys = h.keyStore.keys();
    expect(keys?.current.publicKey).toBe(api.publicKey());
    expect(keys?.previous?.publicKey).toBe(previousKey);
    expect(await h.records.read()).toEqual({
      kind: "record",
      record: { ...RECORD, publicKey: previousKey },
    });
    expect(outcome).toEqual({
      kind: "failed",
      reason: "uncertain_refusal",
      apiError: "auth_failed",
    });

    // Both keys are on disk, and the next start deletes neither.
    const restarted = harness();
    await restarted.keyStore.load();
    expect(await restarted.flow.start()).toEqual({
      started: false,
      outcome: { kind: "failed", reason: "replacement_pending" },
    });
    expect(restarted.keyStore.keys()?.current.publicKey).toBe(api.publicKey());
    expect(restarted.keyStore.keys()?.previous?.publicKey).toBe(previousKey);
  }, 20_000);

  test("keeps the replacement pending on a 5xx answer, even with an error body", async () => {
    const h = harness();
    const previousKey = await existingDevice(h);
    h.answer = () => json(500, SERVER_ERROR);
    const { outcome } = await signIn(h);
    expect(outcome).toEqual({ kind: "failed", reason: "server_error" });
    const keys = h.keyStore.keys();
    expect(keys?.previous?.publicKey).toBe(previousKey);
    expect(keys?.current.publicKey).toBe(h.requests[0]?.body.device.publicKey);
  }, 20_000);

  test("a cancel while the request is in flight keeps the replacement pending", async () => {
    const h = harness();
    const previousKey = await existingDevice(h);
    let cancel: () => void = () => undefined;
    h.answer = () =>
      new Promise<Response>((_resolve, reject) => {
        const signal = h.requests[0]?.init.signal;
        signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
        cancel();
      });
    const start = started(await h.flow.start());
    cancel = start.cancel;
    const params = authorizeParams(h.opened[0] ?? "");
    const form = new URLSearchParams({
      code: SIGN_IN_CODE,
      state: params.get("state") ?? "",
    }).toString();
    expect(await postForm(params.get("redirect_uri") ?? "", form)).toBe(200);
    expect(await start.outcome).toEqual({ kind: "cancelled" });
    expect(h.requests).toHaveLength(1);
    expect(h.keyStore.keys()?.previous?.publicKey).toBe(previousKey);
    expect(await h.records.read()).toEqual({
      kind: "record",
      record: { ...RECORD, publicKey: previousKey },
    });
  }, 20_000);

  test("does not read an answer larger than the limit", async () => {
    const h = harness();
    const previousKey = await existingDevice(h);
    let pulled = 0;
    h.answer = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            pulled += 1;
            controller.enqueue(new Uint8Array(16 * 1024).fill(32));
            if (pulled > 100) {
              controller.close();
            }
          },
        }),
        { status: 200 },
      );
    const { outcome } = await signIn(h);
    expect(outcome).toEqual({ kind: "failed", reason: "unexpected_response" });
    expect(pulled).toBeLessThan(10);
    expect(h.keyStore.keys()?.previous?.publicKey).toBe(previousKey);
  }, 20_000);

  test("refuses a Content-Length over the limit before reading", async () => {
    const h = harness();
    await existingDevice(h);
    h.answer = () =>
      new Response(JSON.stringify(ANSWER), {
        status: 200,
        headers: { "content-length": String(MAX_ANSWER_BYTES + 1) },
      });
    const { outcome } = await signIn(h);
    expect(outcome).toEqual({ kind: "failed", reason: "unexpected_response" });
    expect(h.keyStore.keys()?.previous).not.toBeNull();
  }, 20_000);

  test("keeps the replacement pending when no answer arrives", async () => {
    const h = harness();
    const previousKey = await existingDevice(h);
    h.answer = () => {
      throw new TypeError("fetch failed");
    };
    const { outcome } = await signIn(h);

    expect(outcome).toEqual({ kind: "failed", reason: "no_answer" });
    const keys = h.keyStore.keys();
    expect(keys?.previous?.publicKey).toBe(previousKey);
    expect(keys?.current.publicKey).toBe(h.requests[0]?.body.device.publicKey);
    expect(await h.records.read()).toEqual({
      kind: "record",
      record: { ...RECORD, publicKey: previousKey },
    });
  }, 20_000);

  test("keeps the replacement pending for an answer that is not the API's", async () => {
    const h = harness();
    const previousKey = await existingDevice(h);
    h.answer = () => new Response("<html>Not Found</html>", { status: 404 });
    const { outcome } = await signIn(h);
    expect(outcome).toEqual({ kind: "failed", reason: "unexpected_response" });
    expect(h.keyStore.keys()?.previous?.publicKey).toBe(previousKey);
  }, 20_000);

  test("gives up waiting for the answer after the request timeout", async () => {
    const h = harness();
    await existingDevice(h);
    h.answer = () =>
      new Promise<Response>((_resolve, reject) => {
        const signal = h.requests[0]?.init.signal;
        signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
        const timer = h.timers.find(
          (entry) => entry.delayMs === SIGN_IN_REQUEST_TIMEOUT_MS,
        );
        timer?.callback();
      });
    const { outcome } = await signIn(h);
    expect(outcome).toEqual({ kind: "failed", reason: "no_answer" });
    expect(h.keyStore.keys()?.previous).not.toBeNull();
  }, 20_000);

  test("deletes the key and the record on device_revoked", async () => {
    const h = harness();
    await existingDevice(h);
    h.answer = () => errorAnswer("device_revoked");
    const { outcome } = await signIn(h);

    expect(outcome).toEqual({ kind: "refused", code: "device_revoked" });
    expect(await h.keyStore.hasKey()).toBe(false);
    expect(h.keyStore.keys()).toBeNull();
    expect(await h.records.read()).toEqual({ kind: "none" });
  }, 20_000);

  test("asks for the account after device_account_mismatch", async () => {
    const h = harness();
    const previousKey = await existingDevice(h);
    h.answer = () => errorAnswer("device_account_mismatch");
    const first = await signIn(h);

    expect(first.outcome).toEqual({
      kind: "refused",
      code: "device_account_mismatch",
      deviceLogin: "octocat",
    });
    expect(h.keyStore.keys()?.current.publicKey).toBe(previousKey);

    h.answer = () => json(200, ANSWER);
    const second = await signIn(h);
    const params = authorizeParams(second.authorizeUrl);
    expect(params.get("prompt")).toBe("select_account");
    expect(params.get("login")).toBe("octocat");
    expect(second.outcome).toMatchObject({ kind: "signed_in" });

    // A successful sign-in ends the mismatch: the next one is a plain repeat.
    const third = await signIn(h);
    expect(authorizeParams(third.authorizeUrl).has("prompt")).toBe(false);
  }, 30_000);

  test("deletes a new device's key when the API refused it", async () => {
    const h = harness();
    h.answer = () => errorAnswer("device_registration_locked");
    const { outcome } = await signIn(h);
    expect(outcome).toEqual({
      kind: "refused",
      code: "device_registration_locked",
    });
    expect(await h.keyStore.hasKey()).toBe(false);
    expect(await h.records.read()).toEqual({ kind: "none" });
  }, 20_000);

  test("takes the account's limit of active devices as a certain refusal, not as an uncertain one, and deletes the new key (#255)", async () => {
    const h = harness();
    h.answer = () => errorAnswer("device_limit");
    const { outcome } = await signIn(h);
    // The API refuses it before its transaction commits, and a copy of a
    // request that committed never gets it.
    expect(UNCERTAIN_REFUSAL_CODES).not.toContain("device_limit");
    expect(outcome).toEqual({ kind: "refused", code: "device_limit" });
    expect(await h.keyStore.hasKey()).toBe(false);
    expect(await h.records.read()).toEqual({ kind: "none" });
  }, 20_000);

  /** The flow's wall clock in the tests of a limit's wait (#269). */
  const ANSWERED = Date.parse("2026-11-14T10:00:00.000Z");
  /** The end of a wait of `seconds` that starts at `ANSWERED`, in UTC. */
  const waitEnd = (seconds: number) =>
    new Date(ANSWERED + seconds * 1000).toISOString();
  /** Every `Retry-After` that names no usable wait. */
  const UNUSABLE_RETRY_AFTER: [label: string, value: string | null][] = [
    ["missing", null],
    ["zero", "0"],
    ["negative", "-1"],
    ["fractional", "1.5"],
    ["date", "Fri, 13 Nov 2026 10:00:00 GMT"],
    ["empty", ""],
    ["too long", "12345678901"],
  ];

  test("takes the account's daily limit of new devices as a certain refusal: deletes the new key and its marker, and passes the end of the wait on (#269)", async () => {
    const h = harness({ wallClock: () => ANSWERED });
    let during: unknown;
    h.answer = async () => {
      during = await h.markers.read();
      return withRetryAfter(errorAnswer("device_daily_limit"), "86000");
    };
    const { outcome } = await signIn(h);
    // The API refuses it before its transaction commits, and a copy of a
    // request that committed never gets it.
    expect(UNCERTAIN_REFUSAL_CODES).not.toContain("device_daily_limit");
    expect(outcome).toEqual({
      kind: "refused",
      code: "device_daily_limit",
      retryAfter: waitEnd(86_000),
    });
    // The request went out with a key and its marker; both are gone.
    expect(during).toMatchObject({
      kind: "marker",
      marker: { publicKey: h.requests[0]?.body.device.publicKey },
    });
    expect(await h.keyStore.hasKey()).toBe(false);
    expect(await h.markers.read()).toEqual({ kind: "none" });
    expect(await h.records.read()).toEqual({ kind: "none" });
  }, 20_000);

  test("after the daily limit refused, the next attempt registers a new key, not the refused one (#269)", async () => {
    const h = harness({ wallClock: () => ANSWERED });
    h.answer = () => withRetryAfter(errorAnswer("device_daily_limit"), "86000");
    await signIn(h);
    h.answer = () => json(200, ANSWER);
    expect((await signIn(h)).outcome).toMatchObject({ kind: "signed_in" });
    expect(h.requests).toHaveLength(2);
    expect(h.requests[1]?.body.device.publicKey).not.toBe(
      h.requests[0]?.body.device.publicKey,
    );
  }, 30_000);

  test.each(UNUSABLE_RETRY_AFTER)(
    "takes the daily limit with a %s Retry-After as the same certain refusal, without a wait: the code decides, not the header (#269)",
    async (_label, value) => {
      const h = harness({ wallClock: () => ANSWERED });
      const answer = errorAnswer("device_daily_limit");
      h.answer = () =>
        value === null ? answer : withRetryAfter(answer, value);
      const { outcome } = await signIn(h);
      expect(outcome).toEqual({ kind: "refused", code: "device_daily_limit" });
      expect(await h.keyStore.hasKey()).toBe(false);
      expect(await h.markers.read()).toEqual({ kind: "none" });
    },
    20_000,
  );

  test("takes rate_limited with a Retry-After as an uncertain refusal, keeps a new device's key and marker, and passes the end of the wait on (#269)", async () => {
    const h = harness({ wallClock: () => ANSWERED });
    // Only the route's limit per address answers this, and it can answer a
    // copy of a request that committed.
    h.answer = () => withRetryAfter(errorAnswer("rate_limited"), "600");
    const { outcome } = await signIn(h);
    expect(UNCERTAIN_REFUSAL_CODES).toContain("rate_limited");
    expect(outcome).toEqual({
      kind: "failed",
      reason: "uncertain_refusal",
      apiError: "rate_limited",
      retryAfter: waitEnd(600),
    });
    const sent = h.requests[0]?.body.device.publicKey;
    expect(h.keyStore.keys()?.current.publicKey).toBe(sent);
    expect(await h.markers.read()).toMatchObject({
      kind: "marker",
      marker: { publicKey: sent },
    });
    expect(await h.records.read()).toEqual({ kind: "none" });
  }, 20_000);

  test("keeps the replacement pending on rate_limited with a Retry-After, and passes the end of the wait on (#269)", async () => {
    const h = harness({ wallClock: () => ANSWERED });
    const previousKey = await existingDevice(h);
    h.answer = () => withRetryAfter(errorAnswer("rate_limited"), "600");
    const { outcome } = await signIn(h);
    expect(outcome).toEqual({
      kind: "failed",
      reason: "uncertain_refusal",
      apiError: "rate_limited",
      retryAfter: waitEnd(600),
    });
    const keys = h.keyStore.keys();
    expect(keys?.previous?.publicKey).toBe(previousKey);
    expect(keys?.current.publicKey).toBe(h.requests[0]?.body.device.publicKey);
    expect(await h.records.read()).toEqual({
      kind: "record",
      record: { ...RECORD, publicKey: previousKey },
    });
  }, 20_000);

  test.each(UNUSABLE_RETRY_AFTER)(
    "takes rate_limited with a %s Retry-After as an uncertain refusal without a wait, and keeps the key (#269)",
    async (_label, value) => {
      const h = harness({ wallClock: () => ANSWERED });
      const answer = errorAnswer("rate_limited");
      h.answer = () =>
        value === null ? answer : withRetryAfter(answer, value);
      const { outcome } = await signIn(h);
      expect(outcome).toEqual({
        kind: "failed",
        reason: "uncertain_refusal",
        apiError: "rate_limited",
      });
      expect(h.keyStore.keys()?.current.publicKey).toBe(
        h.requests[0]?.body.device.publicKey,
      );
    },
    20_000,
  );

  test("caps the wait of both limits at 7 days, and reads Retry-After for them only (#269)", async () => {
    const capped = harness({ wallClock: () => ANSWERED });
    capped.answer = () =>
      withRetryAfter(errorAnswer("rate_limited"), "9999999999");
    expect((await signIn(capped)).outcome).toEqual({
      kind: "failed",
      reason: "uncertain_refusal",
      apiError: "rate_limited",
      retryAfter: waitEnd(604_800),
    });

    const daily = harness({ wallClock: () => ANSWERED });
    daily.answer = () =>
      withRetryAfter(errorAnswer("device_daily_limit"), "9999999999");
    expect((await signIn(daily)).outcome).toEqual({
      kind: "refused",
      code: "device_daily_limit",
      retryAfter: waitEnd(604_800),
    });

    const used = harness({ wallClock: () => ANSWERED });
    used.answer = () => withRetryAfter(errorAnswer("sign_in_code_used"), "60");
    expect((await signIn(used)).outcome).toEqual({
      kind: "failed",
      reason: "uncertain_refusal",
      apiError: "sign_in_code_used",
    });

    const locked = harness({ wallClock: () => ANSWERED });
    locked.answer = () =>
      withRetryAfter(errorAnswer("device_registration_locked"), "60");
    expect((await signIn(locked)).outcome).toEqual({
      kind: "refused",
      code: "device_registration_locked",
    });
  }, 30_000);

  test("a wall clock that gives no time leaves both limits without a wait and changes nothing else (#269)", async () => {
    const daily = harness({ wallClock: () => Number.NaN });
    daily.answer = () =>
      withRetryAfter(errorAnswer("device_daily_limit"), "60");
    expect((await signIn(daily)).outcome).toEqual({
      kind: "refused",
      code: "device_daily_limit",
    });
    expect(await daily.keyStore.hasKey()).toBe(false);

    const route = harness({ wallClock: () => Number.NaN });
    route.answer = () => withRetryAfter(errorAnswer("rate_limited"), "60");
    expect((await signIn(route)).outcome).toEqual({
      kind: "failed",
      reason: "uncertain_refusal",
      apiError: "rate_limited",
    });
    expect(route.keyStore.keys()?.current.publicKey).toBe(
      route.requests[0]?.body.device.publicKey,
    );
  }, 30_000);

  test("does not trust a 200 answer outside the format", async () => {
    const h = harness();
    const previousKey = await existingDevice(h);
    h.answer = () => json(200, { ...ANSWER, login: "octo cat" });
    const { outcome } = await signIn(h);
    expect(outcome).toEqual({ kind: "failed", reason: "unexpected_response" });
    expect(h.keyStore.keys()?.previous).not.toBeNull();
    expect(await h.records.read()).toEqual({
      kind: "record",
      record: { ...RECORD, publicKey: previousKey },
    });
  }, 20_000);
});

describe("the browser and the listener", () => {
  test("shows the authorize URL with the warning when the browser does not open", async () => {
    const h = harness();
    h.openResult = () => Promise.resolve(false);
    const start = started(await h.flow.start());
    expect(start.opened).toBe(false);
    if (start.opened) {
      throw new Error("expected opened: false");
    }
    expect(start.authorizeUrl).toBe(h.opened[0]);
    expect(start.warning).toBe(SIGN_IN_URL_WARNING);
    expect(SIGN_IN_URL_WARNING).toContain("Do not share it");
    start.cancel();
    expect(await start.outcome).toEqual({ kind: "cancelled" });
  });

  test("shows the URL when opening the browser does not finish in time", async () => {
    const h = harness();
    h.openResult = () => new Promise<boolean>(() => undefined);
    const pending = h.flow.start();
    const timer = await waitForTimer(h, OPEN_EXTERNAL_TIMEOUT_MS);
    timer.callback();
    const start = started(await pending);
    if (start.opened) {
      throw new Error("expected opened: false");
    }
    expect(start.authorizeUrl).toBe(h.opened[0]);
    expect(start.warning).toBe(SIGN_IN_URL_WARNING);
    start.cancel();
    expect(await start.outcome).toEqual({ kind: "cancelled" });
  });

  test("offers the authorize URL with the warning and opens no browser when the person asked for another one", async () => {
    const h = harness();
    const start = started(await h.flow.start({ openBrowser: false }));
    if (start.opened) {
      throw new Error("expected opened: false");
    }
    expect(h.opened).toEqual([]);
    expect(h.timers.map((timer) => timer.delayMs)).not.toContain(
      OPEN_EXTERNAL_TIMEOUT_MS,
    );
    expect(start.warning).toBe(SIGN_IN_URL_WARNING);
    expect(
      start.authorizeUrl.startsWith(`${API_ORIGIN}/auth/github/authorize?`),
    ).toBe(true);
    expect(start.pairingCode).toMatch(/^[0-9]{6}$/u);
    expect(h.errors).toEqual([]);

    // The attempt runs as usual: the browser that opens the URL completes it.
    await deliverCode(start.authorizeUrl);
    expect(await start.outcome).toMatchObject({ kind: "signed_in" });
    expect(h.requests).toHaveLength(1);
  });

  test("one attempt runs at a time also when the person asked for another browser", async () => {
    const h = harness();
    const first = started(await h.flow.start({ openBrowser: false }));
    await expect(h.flow.start()).resolves.toEqual({
      started: false,
      outcome: { kind: "failed", reason: "already_running" },
    });
    await expect(h.flow.start({ openBrowser: false })).resolves.toEqual({
      started: false,
      outcome: { kind: "failed", reason: "already_running" },
    });
    expect(h.opened).toEqual([]);
    first.cancel();
    expect(await first.outcome).toEqual({ kind: "cancelled" });

    const again = started(await h.flow.start({ openBrowser: true }));
    expect(again.opened).toBe(true);
    expect(h.opened).toHaveLength(1);
    again.cancel();
    await again.outcome;
  });

  test("treats a rejected openExternal as not opened", async () => {
    const h = harness();
    h.openResult = () => Promise.reject(new Error("no browser"));
    const start = started(await h.flow.start());
    expect(start.opened).toBe(false);
    start.cancel();
    await start.outcome;
  });

  test("cancels an open attempt", async () => {
    const h = harness();
    const start = started(await h.flow.start());
    start.cancel();
    expect(await start.outcome).toEqual({ kind: "cancelled" });
    expect(h.requests).toEqual([]);
    expect(h.keyStore.keys()).toBeNull();
    // The flow can start again.
    const again = started(await h.flow.start());
    again.cancel();
    await again.outcome;
  });

  test("allows one attempt at a time", async () => {
    const h = harness();
    const start = started(await h.flow.start());
    expect(await h.flow.start()).toEqual({
      started: false,
      outcome: { kind: "failed", reason: "already_running" },
    });
    start.cancel();
    await start.outcome;
  });

  test("times out after the listener's 10 minutes", async () => {
    const h = harness();
    const start = started(await h.flow.start());
    const timer = h.timers.find(
      (entry) => entry.delayMs === SIGN_IN_LISTENER_TIMEOUT_MS,
    );
    expect(timer).toBeDefined();
    timer?.callback();
    expect(await start.outcome).toEqual({ kind: "timed_out" });
  });

  test("reports an error that the API's page posted", async () => {
    const h = harness();
    const start = started(await h.flow.start());
    const params = authorizeParams(h.opened[0] ?? "");
    const form = new URLSearchParams({
      error: "access_denied",
      state: params.get("state") ?? "",
    }).toString();
    expect(await postForm(params.get("redirect_uri") ?? "", form)).toBe(200);
    expect(await start.outcome).toEqual({
      kind: "listener_error",
      error: "access_denied",
    });
  }, 20_000);
});

describe("the key store", () => {
  /** A fake `safeStorage` whose system protection the test switches. */
  function switchableSafeStorage() {
    const state = { available: true, backend: "unknown" };
    const systemProtection: SystemKeyProtection = {
      ...fakeSafeStorage,
      isAsyncEncryptionAvailable: () => Promise.resolve(state.available),
      getSelectedStorageBackend: () => state.backend,
    };
    return { state, systemProtection };
  }

  test("refuses a new device before the browser opens when the system cannot protect its key", async () => {
    const { state, systemProtection } = switchableSafeStorage();
    state.available = false;
    const h = harness({
      keyStore: createDeviceKeyStore({
        folder,
        platform: "win32",
        systemProtection,
      }),
    });

    expect(await h.flow.start()).toEqual({
      started: false,
      outcome: { kind: "failed", reason: "system_protection_unavailable" },
    });
    expect(h.opened).toEqual([]);
    expect(h.timers).toEqual([]);
    expect(await h.keyStore.hasKey()).toBe(false);

    // The flow can start once the system protects keys again.
    state.available = true;
    const again = started(await h.flow.start());
    again.cancel();
    expect(await again.outcome).toEqual({ kind: "cancelled" });
  });

  test("refuses a Linux device without a secret service early, unless the person chose a passphrase", async () => {
    const { state, systemProtection } = switchableSafeStorage();
    state.backend = "basic_text";
    const h = harness({
      platform: "linux",
      keyStore: createDeviceKeyStore({
        folder,
        platform: "linux",
        systemProtection,
      }),
    });

    expect(await h.flow.start()).toEqual({
      started: false,
      outcome: { kind: "failed", reason: "system_protection_unavailable" },
    });
    expect(h.opened).toEqual([]);

    const chosen = started(
      await h.flow.start({
        newKeyProtection: { kind: "passphrase", passphrase: "correct horse" },
      }),
    );
    expect(h.opened).toHaveLength(1);
    chosen.cancel();
    await chosen.outcome;
  });

  test("refuses to replace a key that the system protects when the system no longer can, and keeps it", async () => {
    const { state, systemProtection } = switchableSafeStorage();
    const keyStore = createDeviceKeyStore({
      folder,
      platform: "win32",
      systemProtection,
    });
    const h = harness({ keyStore });
    const previousKey = (await keyStore.create({ kind: "system" })).publicKey;
    await h.records.write({ ...RECORD, publicKey: previousKey });
    state.available = false;

    expect(await h.flow.start()).toEqual({
      started: false,
      outcome: { kind: "failed", reason: "system_protection_unavailable" },
    });
    expect(h.opened).toEqual([]);
    expect(keyStore.keys()?.current.publicKey).toBe(previousKey);
    expect(keyStore.keys()?.previous).toBeNull();
  });

  test("reports the store's error code when the key cannot be created after the code arrived", async () => {
    const { state, systemProtection } = switchableSafeStorage();
    const h = harness({
      keyStore: createDeviceKeyStore({
        folder,
        platform: "win32",
        systemProtection,
      }),
    });
    const start = started(await h.flow.start());
    // The system's protection went away while the browser was open.
    state.available = false;
    await deliverCode(h.opened.at(-1) ?? "");

    expect(await start.outcome).toEqual({
      kind: "failed",
      reason: "key_store_failed",
      keyError: "system_protection_unavailable",
    });
    expect(h.requests).toEqual([]);
  }, 20_000);

  /**
   * A key store whose files another program can hold: while `held` names a
   * key file, it cannot be deleted or renamed, as on Windows, where the
   * system answers with `code`.
   */
  function holdableKeyStore() {
    const state: { held: string | null; code: string } = {
      held: null,
      code: "EBUSY",
    };
    const refuseHeld = (file: string): void => {
      if (state.held !== null && path.basename(file) === state.held) {
        throw Object.assign(
          new Error(`${state.code}: ${file} cannot be changed`),
          { code: state.code },
        );
      }
    };
    const fileSystem: KeyFileSystem = {
      ...nodeKeyFileSystem,
      rename: async (from, to) => {
        refuseHeld(from);
        await nodeKeyFileSystem.rename(from, to);
      },
      unlink: async (file) => {
        refuseHeld(file);
        await nodeKeyFileSystem.unlink(file);
      },
    };
    const keyStore = createDeviceKeyStore({
      folder,
      platform: "win32",
      systemProtection: fakeSafeStorage,
      fileSystem,
    });
    return { state, keyStore };
  }

  const HELD: SignInStart = {
    started: false,
    outcome: { kind: "failed", reason: "key_file_held" },
  };

  test("names a held file when the previous key of the last sign-in cannot be deleted, and starts once the file is free", async () => {
    const { state, keyStore } = holdableKeyStore();
    const h = harness({ keyStore });
    await keyStore.create({ kind: "system" });
    const replaced = await keyStore.replace();
    await h.records.write({
      ...RECORD,
      publicKey: replaced.current.publicKey,
    });
    state.held = PREVIOUS_KEY_FILE;

    expect(await h.flow.start()).toEqual(HELD);
    expect(h.opened).toEqual([]);
    expect(keyStore.keys()?.current.publicKey).toBe(replaced.current.publicKey);

    state.held = null;
    const again = started(await h.flow.start());
    expect(keyStore.keys()?.previous).toBeNull();
    again.cancel();
    await again.outcome;
  });

  test("names a held file when a left key without a record cannot be deleted, and starts once the file is free", async () => {
    const { state, keyStore } = holdableKeyStore();
    const h = harness({ keyStore });
    await keyStore.create({ kind: "system" });
    state.held = CURRENT_KEY_FILE;

    expect(await h.flow.start()).toEqual(HELD);
    expect(h.opened).toEqual([]);

    state.held = null;
    const again = started(await h.flow.start());
    again.cancel();
    await again.outcome;
  });

  test("names a held file when the key cannot be replaced after the code arrived, sends nothing, and keeps the key", async () => {
    const { state, keyStore } = holdableKeyStore();
    const h = harness({ keyStore });
    const { publicKey } = await keyStore.create({ kind: "system" });
    await h.records.write({ ...RECORD, publicKey });
    const start = started(await h.flow.start());
    state.held = CURRENT_KEY_FILE;
    await deliverCode(h.opened.at(-1) ?? "");

    expect(await start.outcome).toEqual({
      kind: "failed",
      reason: "key_file_held",
    });
    expect(h.requests).toEqual([]);
    expect(keyStore.keys()).toMatchObject({
      current: { publicKey },
      previous: null,
    });
  }, 20_000);

  test("does not blame another program for a key file that cannot be changed for another reason", async () => {
    const { state, keyStore } = holdableKeyStore();
    const h = harness({ keyStore });
    await keyStore.create({ kind: "system" });
    state.held = CURRENT_KEY_FILE;
    for (const code of ["EPERM", "EACCES", "EIO"]) {
      state.code = code;
      expect(await h.flow.start(), code).toEqual({
        started: false,
        outcome: { kind: "failed", reason: "key_store_failed" },
      });
    }
  });
});

describe("the callback", () => {
  test("calls onCallback once the listener accepted the code, before the request", async () => {
    const h = harness();
    const steps: string[] = [];
    h.answer = () => {
      steps.push("request");
      return json(200, ANSWER);
    };
    const start = started(
      await h.flow.start({ onCallback: () => steps.push("callback") }),
    );
    expect(steps).toEqual([]);
    await deliverCode(h.opened.at(-1) ?? "");

    expect(await start.outcome).toMatchObject({ kind: "signed_in" });
    expect(steps).toEqual(["callback", "request"]);
  }, 20_000);

  test("calls onCallback for an error that the API's page posted, and never after a cancel or the timeout", async () => {
    const h = harness();
    let calls = 0;
    const onCallback = () => {
      calls += 1;
    };

    const posted = started(await h.flow.start({ onCallback }));
    const params = authorizeParams(h.opened.at(-1) ?? "");
    await postForm(
      params.get("redirect_uri") ?? "",
      new URLSearchParams({
        error: "access_denied",
        state: params.get("state") ?? "",
      }).toString(),
    );
    expect(await posted.outcome).toMatchObject({ kind: "listener_error" });
    expect(calls).toBe(1);

    const cancelled = started(await h.flow.start({ onCallback }));
    cancelled.cancel();
    expect(await cancelled.outcome).toEqual({ kind: "cancelled" });

    const timedOut = started(await h.flow.start({ onCallback }));
    h.timers
      .find((entry) => entry.delayMs === SIGN_IN_LISTENER_TIMEOUT_MS)
      ?.callback();
    expect(await timedOut.outcome).toEqual({ kind: "timed_out" });
    expect(calls).toBe(1);
  }, 20_000);

  test("a callback that throws changes nothing", async () => {
    const h = harness();
    const start = started(
      await h.flow.start({
        onCallback: () => {
          throw new Error("no window");
        },
      }),
    );
    await deliverCode(h.opened.at(-1) ?? "");

    expect(await start.outcome).toMatchObject({ kind: "signed_in" });
    expect(h.errors).toEqual([]);
  }, 20_000);
});

describe("reset", () => {
  test("drops the account mismatch, so the next attempt is a plain repeat", async () => {
    const h = harness();
    await existingDevice(h);
    h.answer = () => errorAnswer("device_account_mismatch");
    await signIn(h);

    expect(h.flow.reset()).toBe(true);
    const next = started(await h.flow.start());
    const params = authorizeParams(h.opened.at(-1) ?? "");
    expect(params.has("prompt")).toBe(false);
    expect(params.get("login")).toBe("octocat");
    next.cancel();
    await next.outcome;
  }, 20_000);

  test("drops an unsaved record, so it is never written for a forgotten account", async () => {
    const records = createDeviceRecordStore({ folder, platform: "win32" });
    let failing = true;
    const h = harness({
      deviceRecords: {
        read: records.read,
        delete: records.delete,
        write: (record) =>
          failing
            ? Promise.reject(new Error("disk full"))
            : records.write(record),
      },
    });
    const { outcome } = await signIn(h);
    expect(outcome).toEqual({ kind: "failed", reason: "record_not_saved" });

    // "This is not me" deletes the key and resets the flow.
    await h.keyStore.delete();
    expect(h.flow.reset()).toBe(true);
    failing = false;
    const next = started(await h.flow.start());

    expect(await records.read()).toEqual({ kind: "none" });
    expect(authorizeParams(h.opened.at(-1) ?? "").get("prompt")).toBe(
      "select_account",
    );
    next.cancel();
    await next.outcome;
  }, 20_000);

  test("changes nothing while an attempt runs", async () => {
    const h = harness();
    const start = started(await h.flow.start());

    expect(h.flow.reset()).toBe(false);
    start.cancel();
    await start.outcome;
    expect(h.flow.reset()).toBe(true);
  });
});

describe("unexpected errors", () => {
  test("an error that the flow did not expect is unexpected, not a key store failure", async () => {
    const timers: { delayMs: number; callback: () => void }[] = [];
    const h = harness({
      // The clock fails when the request is about to be sent.
      scheduleTimer: (callback, delayMs) => {
        if (delayMs === SIGN_IN_REQUEST_TIMEOUT_MS) {
          throw new Error("clock");
        }
        timers.push({ delayMs, callback });
        return () => undefined;
      },
    });
    const { outcome } = await signIn(h);

    expect(outcome).toEqual({ kind: "failed", reason: "unexpected" });
    expect(h.requests).toEqual([]);
    expect(h.errors).toEqual(["The sign-in failed unexpectedly."]);
  }, 20_000);
});

describe("configuration", () => {
  test.each(["api_origin_unset", "api_origin_invalid"] as const)(
    "answers %s without opening the browser",
    async (reason) => {
      const h = harness({ apiOrigin: { ok: false, reason } });
      expect(await h.flow.start()).toEqual({
        started: false,
        outcome: { kind: "failed", reason },
      });
      expect(h.opened).toEqual([]);
    },
  );

  test("refuses another platform", async () => {
    const h = harness({ platform: "freebsd" });
    expect(await h.flow.start()).toEqual({
      started: false,
      outcome: { kind: "failed", reason: "unsupported_platform" },
    });
  });
});

describe("secrets", () => {
  test("no code, verifier, signature, or private key reaches a log or an outcome", async () => {
    const h = harness();
    await existingDevice(h);
    const results: unknown[] = [];
    const answers: (() => Response)[] = [
      () => json(200, ANSWER),
      () => errorAnswer("sign_in_required"),
      () => errorAnswer("auth_failed"),
      () => {
        throw new TypeError("fetch failed");
      },
    ];
    for (const answer of answers) {
      h.answer = answer;
      const { outcome, start } = await signIn(h);
      results.push(outcome, start);
      if (h.keyStore.keys()?.previous !== null) {
        await h.keyStore.confirmReplacement();
      }
    }
    const secrets = h.requests.flatMap(({ body }) => [
      body.code,
      body.codeVerifier,
      body.device.newKeySignature,
      ...(body.device.kind === "existing"
        ? [body.device.currentKeySignature]
        : []),
    ]);
    expect(secrets.length).toBeGreaterThan(0);
    const shown = [
      ...results.map((value) => JSON.stringify(value)),
      ...h.errors,
    ].join("\n");
    for (const secret of secrets) {
      expect(shown).not.toContain(secret);
    }
    expect(shown).not.toContain("mmdc_");

    // The private keys, as the store handed them to safeStorage, appear
    // neither in an outcome or a message nor in the record file.
    expect(encryptedPlainTexts.length).toBeGreaterThan(0);
    const recordFile = await readFile(
      path.join(folder, DEVICE_RECORD_FILE),
      "utf8",
    );
    for (const plainText of encryptedPlainTexts) {
      const pkcs8 = Buffer.from(plainText, "base64");
      const seed = pkcs8.subarray(pkcs8.length - 32);
      for (const form of [
        plainText,
        pkcs8.toString("hex"),
        seed.toString("hex"),
        seed.toString("base64"),
        seed.toString("base64url"),
      ]) {
        expect(shown).not.toContain(form);
        expect(recordFile).not.toContain(form);
      }
    }
  }, 40_000);
});
