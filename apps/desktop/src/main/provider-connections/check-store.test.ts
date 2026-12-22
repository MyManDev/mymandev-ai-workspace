import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  type KeyFileSystem,
  nodeKeyFileSystem,
} from "../device-key/atomic-file.ts";
import {
  createProviderCheckStore,
  decodeProviderChecks,
  encodeProviderChecks,
  MAX_PROVIDER_CHECK_ENTRIES,
  PROVIDER_CHECK_FILE,
  PROVIDER_CHECK_VERSION,
  type ProviderCheckEntry,
} from "./check-store.ts";
import { PROVIDER_CHECK_VERDICTS } from "./key-check.ts";

// The file of the last key check of each connection (#32): a verdict, the
// model it was the answer for, and when it answered. No key, no device ID,
// no account, and no label is ever written here.

/** A lowercase UUIDv7 that ends in `n`. */
function id(n: number): string {
  return `0192f0a0-7b3c-7d4e-8f50-${n.toString(16).padStart(12, "0")}`;
}

const FIRST = id(0x101);
const SECOND = id(0x102);
const AT = "2026-12-22T09:00:00.000Z";
const MODEL = "claude-sonnet-5-5";
/** An obvious fake key; no file of this store may hold it. */
const SENTINEL_KEY = "FAKE-PROVIDER-KEY-SENTINEL-0123456789";

function entry(
  providerConnectionId: string,
  overrides: Partial<ProviderCheckEntry> = {},
): ProviderCheckEntry {
  return {
    providerConnectionId,
    model: MODEL,
    verdict: "accepted",
    at: AT,
    ...overrides,
  };
}

function bytes(value: unknown): Uint8Array {
  return Buffer.from(JSON.stringify(value), "utf8");
}

async function temporaryFolder(): Promise<{
  readonly root: string;
  readonly folder: string;
}> {
  const root = await mkdtemp(path.join(tmpdir(), "mymandev-provider-checks-"));
  return { root, folder: path.join(root, "MyManDev") };
}

describe("the provider check file", () => {
  test("round trip in the data folder, with the verdict, the model, and the time only", async () => {
    const { root, folder } = await temporaryFolder();
    try {
      const store = createProviderCheckStore({
        folder,
        platform: process.platform,
      });
      expect(await store.read()).toEqual({ kind: "none" });

      const entries = [
        entry(FIRST),
        entry(SECOND, { model: null, verdict: "key_refused" }),
      ];
      await store.write(entries);
      const read = await store.read();
      expect(read).toEqual({ kind: "entries", entries });
      if (read.kind === "entries") {
        expect(Object.isFrozen(read.entries)).toBe(true);
        expect(Object.isFrozen(read.entries[0])).toBe(true);
      }
      const text = await readFile(
        path.join(folder, PROVIDER_CHECK_FILE),
        "utf8",
      );
      expect(JSON.parse(text)).toEqual({ version: 1, entries });
      expect(PROVIDER_CHECK_VERSION).toBe(1);
      // No temporary file stays behind.
      expect(await readdir(folder)).toEqual([PROVIDER_CHECK_FILE]);
      if (process.platform !== "win32") {
        const mode = (await stat(path.join(folder, PROVIDER_CHECK_FILE))).mode;
        expect(mode & 0o777).toBe(0o600);
      }

      // A later write replaces what was there.
      await store.write([entry(SECOND, { verdict: "billing_problem" })]);
      expect(await store.read()).toEqual({
        kind: "entries",
        entries: [entry(SECOND, { verdict: "billing_problem" })],
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("every verdict a check can answer is written and read back", async () => {
    const { root, folder } = await temporaryFolder();
    try {
      const store = createProviderCheckStore({
        folder,
        platform: process.platform,
      });
      const entries = PROVIDER_CHECK_VERDICTS.map((verdict, index) =>
        entry(id(0x200 + index), { verdict }),
      );
      await store.write(entries);
      expect(await store.read()).toEqual({ kind: "entries", entries });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a connection named twice keeps the later entry, in its place", () => {
    const decoded = decodeProviderChecks(
      bytes({
        version: 1,
        entries: [
          entry(FIRST, { verdict: "accepted" }),
          entry(SECOND, { verdict: "key_refused" }),
          entry(FIRST, { verdict: "model_refused" }),
        ],
      }),
    );
    expect(decoded).toEqual([
      entry(SECOND, { verdict: "key_refused" }),
      entry(FIRST, { verdict: "model_refused" }),
    ]);
  });

  test("a full file of the limit fits the size cap, and one entry more is not written", () => {
    const full = Array.from(
      { length: MAX_PROVIDER_CHECK_ENTRIES },
      (_, index) => entry(id(0x10000 + index)),
    );
    const encoded = encodeProviderChecks(full);
    expect(encoded.length).toBeLessThan(64 * 1024);
    expect(decodeProviderChecks(encoded)).toHaveLength(
      MAX_PROVIDER_CHECK_ENTRIES,
    );
    expect(() => encodeProviderChecks([...full, entry(FIRST)])).toThrow(
      TypeError,
    );
  });

  test.each([
    ["not JSON", Buffer.from("{", "utf8")],
    ["not UTF-8", Buffer.from([0xff, 0xfe])],
    ["another version", bytes({ version: 2, entries: [] })],
    ["no entries", bytes({ version: 1 })],
    ["an extra field", bytes({ version: 1, entries: [], login: "linus" })],
    [
      "an entry with a key",
      bytes({
        version: 1,
        entries: [{ ...entry(FIRST), key: SENTINEL_KEY }],
      }),
    ],
    [
      "an entry with a device ID",
      bytes({ version: 1, entries: [{ ...entry(FIRST), deviceId: id(4) }] }),
    ],
    [
      "an entry with a label",
      bytes({ version: 1, entries: [{ ...entry(FIRST), label: "Work" }] }),
    ],
    [
      "an entry without its verdict",
      bytes({
        version: 1,
        entries: [{ providerConnectionId: FIRST, model: MODEL, at: AT }],
      }),
    ],
    [
      "an entry without its model, which is written as null",
      bytes({
        version: 1,
        entries: [{ providerConnectionId: FIRST, verdict: "accepted", at: AT }],
      }),
    ],
    [
      "a verdict outside the closed list",
      bytes({
        version: 1,
        entries: [entry(FIRST, { verdict: "ready" as never })],
      }),
    ],
    [
      "a connection ID in capitals",
      bytes({ version: 1, entries: [entry(FIRST.toUpperCase())] }),
    ],
    [
      "a connection ID outside the format",
      bytes({ version: 1, entries: [entry("connection")] }),
    ],
    [
      "a model outside the shape of a model ID",
      bytes({
        version: 1,
        entries: [entry(FIRST, { model: "Claude Opus 5.5" })],
      }),
    ],
    [
      "a time that is not one",
      bytes({ version: 1, entries: [entry(FIRST, { at: "the 22nd" })] }),
    ],
    [
      "too many entries",
      bytes({
        version: 1,
        entries: Array.from(
          { length: MAX_PROVIDER_CHECK_ENTRIES + 1 },
          (_, index) => entry(id(0x10000 + index)),
        ),
      }),
    ],
    [
      "a file too large, even of valid JSON",
      Buffer.from(
        JSON.stringify({ version: 1, entries: [] }).padEnd(64 * 1024 + 1, " "),
        "utf8",
      ),
    ],
  ])("%s is corrupt", async (_name, content) => {
    expect(decodeProviderChecks(content)).toBeNull();
    const { root } = await temporaryFolder();
    try {
      const store = createProviderCheckStore({
        folder: root,
        platform: process.platform,
      });
      await writeFile(path.join(root, PROVIDER_CHECK_FILE), content);
      expect(await store.read()).toEqual({ kind: "corrupt" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a file that cannot be read rejects the read; a write replaces a corrupt file", async () => {
    const { root, folder } = await temporaryFolder();
    try {
      // A folder in the file's place cannot be read as a file.
      await mkdir(path.join(root, PROVIDER_CHECK_FILE));
      const blocked = createProviderCheckStore({
        folder: root,
        platform: process.platform,
      });
      await expect(blocked.read()).rejects.toThrow();

      const store = createProviderCheckStore({
        folder,
        platform: process.platform,
      });
      await mkdir(folder, { recursive: true });
      await writeFile(path.join(folder, PROVIDER_CHECK_FILE), "{");
      expect(await store.read()).toEqual({ kind: "corrupt" });
      await store.write([entry(FIRST)]);
      expect(await store.read()).toEqual({
        kind: "entries",
        entries: [entry(FIRST)],
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a read deletes the temporary files that a stopped write left, and nothing else", async () => {
    const { root, folder } = await temporaryFolder();
    try {
      await mkdir(folder, { recursive: true });
      const store = createProviderCheckStore({
        folder,
        platform: process.platform,
      });
      await store.write([entry(FIRST)]);
      const left = [
        `${PROVIDER_CHECK_FILE}.0123456789abcdef.tmp`,
        `${PROVIDER_CHECK_FILE}.fedcba9876543210.tmp`,
      ];
      const kept = [
        // Not a temporary file of this store's form.
        `${PROVIDER_CHECK_FILE}.0123.tmp`,
        `${PROVIDER_CHECK_FILE}.0123456789abcdeg.tmp`,
        "claims-seen.json.0123456789abcdef.tmp",
        "Preferences",
      ];
      for (const name of [...left, ...kept]) {
        await writeFile(path.join(folder, name), "x");
      }
      expect(await store.read()).toEqual({
        kind: "entries",
        entries: [entry(FIRST)],
      });
      expect((await readdir(folder)).sort()).toEqual(
        [PROVIDER_CHECK_FILE, ...kept].sort(),
      );

      // A folder that cannot be listed leaves the read as it is.
      const missing = createProviderCheckStore({
        folder: path.join(root, "missing"),
        platform: process.platform,
      });
      expect(await missing.read()).toEqual({ kind: "none" });
      const failing = createProviderCheckStore({
        folder,
        platform: process.platform,
        fileSystem: {
          ...nodeKeyFileSystem,
          readdir: () => Promise.reject(new Error("EACCES")),
        },
      });
      expect(await failing.read()).toEqual({
        kind: "entries",
        entries: [entry(FIRST)],
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a write goes to a new temporary file, created exclusively, flushed, and renamed over the file", async () => {
    const { root, folder } = await temporaryFolder();
    try {
      const steps: string[] = [];
      const fileSystem: KeyFileSystem = {
        ...nodeKeyFileSystem,
        open: async (file, flags, mode) => {
          steps.push(`open ${path.basename(file)} ${flags}`);
          const handle = await nodeKeyFileSystem.open(file, flags, mode);
          return {
            writeFile: (data) => {
              steps.push("write");
              return handle.writeFile(data);
            },
            sync: () => {
              steps.push("sync");
              return handle.sync();
            },
            close: () => handle.close(),
          };
        },
        rename: (from, to) => {
          steps.push(`rename ${path.basename(from)} ${path.basename(to)}`);
          return nodeKeyFileSystem.rename(from, to);
        },
      };
      const store = createProviderCheckStore({
        folder,
        platform: "linux",
        fileSystem,
      });
      await store.write([entry(FIRST)]);
      const temporary = steps[0]?.split(" ")[1] ?? "";
      expect(temporary).toMatch(/^provider-checks\.json\.[0-9a-f]{16}\.tmp$/);
      expect(steps.slice(0, 5)).toEqual([
        `open ${temporary} wx`,
        "write",
        "sync",
        `rename ${temporary} ${PROVIDER_CHECK_FILE}`,
        // The rename is flushed through the folder.
        "open MyManDev r",
      ]);
      expect(await store.read()).toEqual({
        kind: "entries",
        entries: [entry(FIRST)],
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("entries outside the format are not written, and the error names no value", async () => {
    const { root, folder } = await temporaryFolder();
    try {
      const store = createProviderCheckStore({
        folder,
        platform: process.platform,
      });
      const value = "not-a-connection-id";
      await expect(store.write([entry(value)])).rejects.toThrow(
        /^Invalid provider check field entries\.0\.providerConnectionId$/,
      );
      await expect(store.write([entry(value)])).rejects.not.toThrow(value);
      // A key can never be written: the format holds no field for one.
      await expect(
        store.write([
          { ...entry(FIRST), key: SENTINEL_KEY } as ProviderCheckEntry,
        ]),
      ).resolves.toBeUndefined();
      const text = await readFile(
        path.join(folder, PROVIDER_CHECK_FILE),
        "utf8",
      );
      expect(text).not.toContain(SENTINEL_KEY);
      expect(JSON.parse(text)).toEqual({ version: 1, entries: [entry(FIRST)] });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
