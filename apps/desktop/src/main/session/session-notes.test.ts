import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  type KeyFileSystem,
  nodeKeyFileSystem,
} from "../device-key/atomic-file.ts";
import {
  createSessionNotesStore,
  decodeSessionNotes,
  NO_SESSION_NOTES,
  SESSION_NOTES_FILE,
  type SessionNotes,
} from "./session-notes.ts";

const DEVICE_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3";
const AT = "2026-11-02T10:00:00.000Z";

/** A raw Ed25519 public key as 64 hexadecimal characters. */
function publicKey(): string {
  const { x } = generateKeyPairSync("ed25519").publicKey.export({
    format: "jwk",
  });
  return Buffer.from(x ?? "", "base64url").toString("hex");
}

let root: string;
let folder: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "mymandev-session-notes-"));
  folder = path.join(root, "MyManDev");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function bytes(value: unknown): Uint8Array {
  return Buffer.from(JSON.stringify(value), "utf8");
}

test("round trip in the key folder; empty notes delete the file", async () => {
  const store = createSessionNotesStore({ folder, platform: process.platform });
  const keys: [string, string] = [publicKey(), publicKey()];
  const notes: SessionNotes = {
    removal: { deviceId: DEVICE_ID, publicKeys: keys },
    uncertainSignIn: { publicKey: keys[0], at: AT },
    keysRefused: { publicKeys: keys, at: AT },
  };
  expect(await store.read()).toEqual({ kind: "none" });

  await store.write(notes);
  expect(await store.read()).toEqual({ kind: "notes", notes });
  expect(
    JSON.parse(await readFile(path.join(folder, SESSION_NOTES_FILE), "utf8")),
  ).toEqual({ version: 2, ...notes });

  await store.write(NO_SESSION_NOTES);
  expect(await store.read()).toEqual({ kind: "none" });
  await store.write(NO_SESSION_NOTES);
});

const KEY = "a".repeat(64);

/** A file as version 1 wrote it. */
const VERSION_1 = `{"version":1,"removal":{"deviceId":"${DEVICE_ID}"},"uncertainSignIn":{"publicKey":"${KEY}","at":"${AT}"},"keysRefused":null}\n`;

test("a file of version 1 is read, its removal names no key, and the next write uses version 2", async () => {
  const store = createSessionNotesStore({
    folder: root,
    platform: process.platform,
  });
  const file = path.join(root, SESSION_NOTES_FILE);
  await writeFile(file, VERSION_1);

  const read = await store.read();

  const notes: SessionNotes = {
    removal: { deviceId: DEVICE_ID, publicKeys: null },
    uncertainSignIn: { publicKey: KEY, at: AT },
    keysRefused: null,
  };
  expect(read).toEqual({ kind: "notes", notes });
  // Reading alone changes nothing.
  expect(await readFile(file, "utf8")).toBe(VERSION_1);

  await store.write(notes);
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
    version: 2,
    ...notes,
  });
  expect(await store.read()).toEqual({ kind: "notes", notes });
});

const valid = {
  version: 2,
  removal: null,
  uncertainSignIn: null,
  keysRefused: null,
};

test.each([
  ["not JSON", Buffer.from("{", "utf8")],
  ["another version", bytes({ ...valid, version: 3 })],
  ["an extra field", bytes({ ...valid, token: "x" })],
  ["a missing field", bytes({ version: 2, removal: null })],
  [
    "a device ID outside the format",
    bytes({ ...valid, removal: { deviceId: "x", publicKeys: [KEY] } }),
  ],
  [
    "a removal that does not say which keys it names",
    bytes({ ...valid, removal: { deviceId: DEVICE_ID } }),
  ],
  [
    "a removal that names a key outside the format",
    bytes({ ...valid, removal: { deviceId: DEVICE_ID, publicKeys: ["x"] } }),
  ],
  [
    "a removal with an empty list of keys",
    bytes({ ...valid, removal: { deviceId: DEVICE_ID, publicKeys: [] } }),
  ],
  [
    "a removal of version 1 with keys",
    bytes({
      ...valid,
      version: 1,
      removal: { deviceId: DEVICE_ID, publicKeys: [KEY] },
    }),
  ],
  [
    "a time outside the format",
    bytes({
      ...valid,
      uncertainSignIn: { publicKey: KEY, at: "yesterday" },
    }),
  ],
  [
    "one refused key only",
    bytes({
      ...valid,
      keysRefused: { publicKeys: [KEY], at: AT },
    }),
  ],
  ["a file too large", Buffer.alloc(5000, 0x20)],
])("%s is corrupt", async (_name, content) => {
  expect(decodeSessionNotes(content)).toBeNull();
  const store = createSessionNotesStore({
    folder: root,
    platform: process.platform,
  });
  await writeFile(path.join(root, SESSION_NOTES_FILE), content);
  expect(await store.read()).toEqual({ kind: "corrupt" });
});

test("notes outside the format are not written, and the error names no value", async () => {
  const store = createSessionNotesStore({ folder, platform: process.platform });
  await expect(
    store.write({
      ...NO_SESSION_NOTES,
      removal: { deviceId: "secret-value", publicKeys: [KEY] },
    }),
  ).rejects.toThrow(/^Invalid session notes field removal\.deviceId$/);
  expect(await store.read()).toEqual({ kind: "none" });
});

/** The file cannot be deleted, as on Windows without any right to it. */
function undeletable(overrides: Partial<KeyFileSystem> = {}): KeyFileSystem {
  return {
    ...nodeKeyFileSystem,
    unlink: async (file) => {
      if (path.basename(file) === SESSION_NOTES_FILE) {
        throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      }
      await nodeKeyFileSystem.unlink(file);
    },
    ...overrides,
  };
}

test("empty notes replace a file that cannot be deleted", async () => {
  const removal = {
    ...NO_SESSION_NOTES,
    removal: { deviceId: DEVICE_ID, publicKeys: [KEY] },
  };
  const platform = process.platform;
  await createSessionNotesStore({ folder, platform }).write(removal);

  await createSessionNotesStore({
    folder,
    platform,
    fileSystem: undeletable(),
  }).write(NO_SESSION_NOTES);

  expect(await createSessionNotesStore({ folder, platform }).read()).toEqual({
    kind: "notes",
    notes: NO_SESSION_NOTES,
  });
  expect(await readdir(folder)).toEqual([SESSION_NOTES_FILE]);
});

test("empty notes that can neither delete nor replace the file reject, and the file keeps the earlier notes", async () => {
  const removal = {
    ...NO_SESSION_NOTES,
    removal: { deviceId: DEVICE_ID, publicKeys: [KEY] },
  };
  const platform = process.platform;
  await createSessionNotesStore({ folder, platform }).write(removal);

  const store = createSessionNotesStore({
    folder,
    platform,
    fileSystem: undeletable({
      rename: () =>
        Promise.reject(Object.assign(new Error("EBUSY"), { code: "EBUSY" })),
    }),
  });

  await expect(store.write(NO_SESSION_NOTES)).rejects.toThrow("EBUSY");
  expect(await store.read()).toEqual({ kind: "notes", notes: removal });
  expect(await readdir(folder)).toEqual([SESSION_NOTES_FILE]);
});
