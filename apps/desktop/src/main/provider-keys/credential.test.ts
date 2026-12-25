import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PROVIDER_KINDS } from "@mymandev/protocol";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  CLAUDE_MODEL_VIEWS,
  CODEX_MODEL_VIEWS,
} from "../../shared/ipc-contract.ts";
import type { SystemKeyProtection } from "../device-key/store.ts";
import {
  CLAUDE_CREDENTIAL_FAILURES,
  CODEX_CREDENTIAL_FAILURES,
  type ClaudeCredentialResult,
  type CodexCredentialResult,
  createClaudeCredentialLoader,
  createCodexCredentialLoader,
} from "./credential.ts";
import {
  PROVIDER_KEY_ERROR_CODES,
  ProviderKeyError,
  type ProviderKeyErrorCode,
} from "./errors.ts";
import type { ProviderCredential } from "./key-file.ts";
import {
  CLAUDE_MODELS,
  type ClaudeModel,
  CODEX_MODELS,
  isClaudeModel,
  isCodexModel,
  isProviderModel,
  isStorableModel,
  kindNeedsModel,
  modelFitsKind,
} from "./models.ts";
import { createProviderKeyStore } from "./store.ts";

// The credential of a Claude connection for slice A of #30: the key and the
// model chosen with it, read when a run starts, with a closed list of
// failures that never hold the key, and no default model.

/** An obvious fake key that no failure may hold. */
const SENTINEL_KEY = "FAKE-CLAUDE-KEY-SENTINEL-0123456789";
const DEVICE_ID = "0192f0a0-7b3c-7d4e-8f50-000000000004";
const OTHER_DEVICE_ID = "0192f0a0-7b3c-7d4e-8f50-000000000014";
const CONNECTION = "0192f0a0-7b3c-7d4e-8f50-000000000101";

/** The provider connection service's answer for a listed Claude connection. */
const listedClaude = () => "claude";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "mymandev-claude-credential-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/**
 * A `safeStorage` stand-in for Windows that reverses the bytes: enough for
 * a round trip through the real store, which these tests are about, not
 * the encryption, which store.test.ts covers.
 */
const reversingSafeStorage: SystemKeyProtection = {
  isAsyncEncryptionAvailable: () => Promise.resolve(true),
  getSelectedStorageBackend: () => "unknown",
  encryptStringAsync: (plainText) =>
    Promise.resolve(Buffer.from(plainText, "utf8").reverse()),
  decryptStringAsync: (encrypted) =>
    Promise.resolve({
      shouldReEncrypt: false,
      result: Buffer.from(encrypted).reverse().toString("utf8"),
    }),
};

function realStore() {
  return createProviderKeyStore({
    folder: () => path.join(root, "MyManDev"),
    platform: "win32",
    systemProtection: reversingSafeStorage,
  });
}

/** Every result of a test, to check that no failure names the key. */
function expectNoKeyIn(result: ClaudeCredentialResult): void {
  if (!result.ok) {
    expect(JSON.stringify(result)).not.toContain(SENTINEL_KEY);
    expect(Object.keys(result)).toEqual(["ok", "reason"]);
    expect(CLAUDE_CREDENTIAL_FAILURES).toContain(result.reason);
  }
}

test("the closed list of Claude models is the contract's, Fable 5.2, the current Opus, Sonnet, and Haiku, and the Opus and Sonnet before them, and nothing else is a model", () => {
  expect(CLAUDE_MODELS).toEqual([
    "claude-fable-5-2",
    "claude-opus-5-6",
    "claude-sonnet-5-6",
    "claude-haiku-5-5",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
  ]);
  expect(CLAUDE_MODELS).toBe(CLAUDE_MODEL_VIEWS);
  expect(Object.isFrozen(CLAUDE_MODELS)).toBe(true);
  for (const model of CLAUDE_MODELS) {
    expect(isClaudeModel(model)).toBe(true);
    expect(isStorableModel(model)).toBe(true);
  }
  expect(isStorableModel(null)).toBe(true);
  for (const value of [
    null,
    undefined,
    "",
    "claude-opus-5-5 ",
    "CLAUDE-OPUS-5-5",
    "claude-opus-5-5-20260401",
    "claude-opus-4-8",
    "claude-fable-5-1",
    "claude-mythos-5-2",
    "claude",
    7,
    ["claude-opus-5-5"],
  ]) {
    expect(isClaudeModel(value), String(value)).toBe(false);
  }
  expect(isStorableModel(undefined)).toBe(false);
  expect(isStorableModel("claude-opus-4-8")).toBe(false);
});

test("the closed list of Codex models is the contract's, one model of each tier of the current family, and nothing else is a model", () => {
  expect(CODEX_MODELS).toEqual([
    "gpt-6.3-astra",
    "gpt-6.2-sol",
    "gpt-6.1-terra",
    "gpt-6-luna",
  ]);
  expect(CODEX_MODELS).toBe(CODEX_MODEL_VIEWS);
  expect(Object.isFrozen(CODEX_MODELS)).toBe(true);
  for (const model of CODEX_MODELS) {
    expect(isCodexModel(model)).toBe(true);
    expect(isStorableModel(model)).toBe(true);
  }
  for (const value of [
    null,
    undefined,
    "",
    "gpt-6.3-astra ",
    "GPT-6.3-ASTRA",
    "gpt-6.3",
    "gpt-6.4-nova",
    "gpt-5",
    "gpt",
    7,
    ["gpt-6.3-astra"],
  ]) {
    expect(isCodexModel(value), String(value)).toBe(false);
  }
  expect(isStorableModel("gpt-5")).toBe(false);
  // Both kinds now have a model to choose (#31).
  expect(PROVIDER_KINDS.filter(kindNeedsModel)).toEqual(["claude", "codex"]);
  expect(kindNeedsModel("")).toBe(false);
  // No property of Object's prototype answers for a kind.
  for (const kind of [
    "toString",
    "constructor",
    "__proto__",
    "hasOwnProperty",
  ]) {
    expect(kindNeedsModel(kind), kind).toBe(false);
    expect(modelFitsKind(kind, "claude-opus-5-5"), kind).toBe(false);
  }
});

test("a model belongs to one kind: modelFitsKind refuses a Claude model for a Codex connection and a Codex model for a Claude one", () => {
  // The two lists are disjoint, so a mismatch is always detectable; the
  // check compares each kind's own list, never the models of all kinds.
  for (const model of CLAUDE_MODELS) {
    expect(modelFitsKind("claude", model), model).toBe(true);
    expect(modelFitsKind("codex", model), model).toBe(false);
    expect(isCodexModel(model), model).toBe(false);
    expect(isProviderModel(model), model).toBe(true);
  }
  for (const model of CODEX_MODELS) {
    expect(modelFitsKind("codex", model), model).toBe(true);
    expect(modelFitsKind("claude", model), model).toBe(false);
    expect(isClaudeModel(model), model).toBe(false);
    expect(isProviderModel(model), model).toBe(true);
  }
  // An unknown ID, an empty string, a null, and a kind that is not one.
  for (const kind of [...PROVIDER_KINDS, "gemini", ""]) {
    for (const value of [null, undefined, "", "claude-opus-4-8", "gpt-5", 7]) {
      expect(modelFitsKind(kind, value), `${kind} ${String(value)}`).toBe(
        false,
      );
      expect(isProviderModel(value), String(value)).toBe(false);
    }
  }
  // The store's gate is deliberately not kind-aware: it takes a model of
  // either kind, or null, and the service checks the kind before it calls.
  for (const model of [...CLAUDE_MODELS, ...CODEX_MODELS, null]) {
    expect(isStorableModel(model), String(model)).toBe(true);
  }
});

test("loadClaudeCredential returns the key and the model of a key stored with a model, and decrypts at each call", async () => {
  const store = realStore();
  let reads = 0;
  const load = createClaudeCredentialLoader({
    keys: {
      read: (binding) => {
        reads += 1;
        return store.read(binding);
      },
    },
    deviceId: () => DEVICE_ID,
    connectionKind: listedClaude,
  });
  await store.save(
    { deviceId: DEVICE_ID, providerConnectionId: CONNECTION },
    SENTINEL_KEY,
    "claude-sonnet-5-5",
  );
  expect(await load(CONNECTION)).toEqual({
    ok: true,
    apiKey: SENTINEL_KEY,
    model: "claude-sonnet-5-5",
  });
  await store.setModel(
    { deviceId: DEVICE_ID, providerConnectionId: CONNECTION },
    "claude-haiku-5-5",
  );
  expect(await load(CONNECTION)).toEqual({
    ok: true,
    apiKey: SENTINEL_KEY,
    model: "claude-haiku-5-5",
  });
  expect(reads).toBe(2);
});

test("there is no default model: a key without a model of the closed list is model_missing", async () => {
  const store = realStore();
  const load = createClaudeCredentialLoader({
    keys: store,
    deviceId: () => DEVICE_ID,
    connectionKind: listedClaude,
  });
  await store.save(
    { deviceId: DEVICE_ID, providerConnectionId: CONNECTION },
    SENTINEL_KEY,
    null,
  );
  const missing = await load(CONNECTION);
  expect(missing).toEqual({ ok: false, reason: "model_missing" });
  expectNoKeyIn(missing);

  // A key stored before models were chosen, and a model that this version
  // no longer offers.
  for (const model of [null, "claude-opus-4-8", "claude-opus-9-9"]) {
    const fake = createClaudeCredentialLoader({
      keys: {
        read: () =>
          Promise.resolve<ProviderCredential>({ key: SENTINEL_KEY, model }),
      },
      deviceId: () => DEVICE_ID,
      connectionKind: listedClaude,
    });
    const result = await fake(CONNECTION);
    expect(result, String(model)).toEqual({
      ok: false,
      reason: "model_missing",
    });
    expectNoKeyIn(result);
  }
});

test("a Claude connection whose stored payload holds a Codex model is model_missing: no model of another kind reaches the executor", async () => {
  // The read path that hands a model to an executor. The key store is
  // deliberately not kind-aware (`isStorableModel` takes a model of either
  // kind), and the key file accepts any model of the shape it knows, so a
  // payload written by a later version or against another list can hold a
  // Codex model for a Claude connection. Membership of the models of all
  // kinds (`isProviderModel`) is therefore never enough here: the loader
  // compares the stored model with the Claude list alone, so that the
  // Claude executor is never handed a model of the other kind.
  const store = realStore();
  const load = createClaudeCredentialLoader({
    keys: store,
    deviceId: () => DEVICE_ID,
    connectionKind: listedClaude,
  });
  for (const model of CODEX_MODELS) {
    await store.save(
      { deviceId: DEVICE_ID, providerConnectionId: CONNECTION },
      SENTINEL_KEY,
      model,
    );
    const result = await load(CONNECTION);
    expect(result, model).toEqual({ ok: false, reason: "model_missing" });
    expectNoKeyIn(result);
  }
  // The same file with a Claude model opens, so the refusal above is the
  // kind of the model and nothing else.
  await store.setModel(
    { deviceId: DEVICE_ID, providerConnectionId: CONNECTION },
    "claude-opus-5-5",
  );
  expect(await load(CONNECTION)).toEqual({
    ok: true,
    apiKey: SENTINEL_KEY,
    model: "claude-opus-5-5",
  });
});

test("loadClaudeCredential maps every failure to a fixed reason that never holds the key", async () => {
  const store = realStore();
  // Signed out: nothing is read.
  for (const deviceId of [
    () => null,
    () => {
      throw new Error(`no device ${SENTINEL_KEY}`);
    },
  ]) {
    let read = false;
    const load = createClaudeCredentialLoader({
      keys: {
        read: () => {
          read = true;
          return Promise.reject(new Error("unreachable"));
        },
      },
      deviceId,
      connectionKind: listedClaude,
    });
    expect(await load(CONNECTION)).toEqual({
      ok: false,
      reason: "not_signed_in",
    });
    expect(read).toBe(false);
  }

  const load = createClaudeCredentialLoader({
    keys: store,
    deviceId: () => DEVICE_ID,
    connectionKind: listedClaude,
  });
  // No file, an ID outside the format, and a file of another device.
  expect(await load(CONNECTION)).toEqual({
    ok: false,
    reason: "credential_missing",
  });
  for (const id of ["", "not-an-id", CONNECTION.toUpperCase()]) {
    expect(await load(id), id).toEqual({
      ok: false,
      reason: "invalid_connection",
    });
  }
  await store.save(
    { deviceId: OTHER_DEVICE_ID, providerConnectionId: CONNECTION },
    SENTINEL_KEY,
    "claude-opus-5-5",
  );
  const elsewhere = await load(CONNECTION);
  expect(elsewhere).toEqual({ ok: false, reason: "credential_missing" });
  expectNoKeyIn(elsewhere);

  // Each code of the store, and an error that is not the store's.
  const expected: Record<ProviderKeyErrorCode, string> = {
    folder_unavailable: "unreadable",
    system_protection_unavailable: "unreadable",
    invalid_key: "unreadable",
    invalid_model: "unreadable",
    // The connection ID was checked before the read: only the device ID
    // can be invalid there.
    invalid_binding: "not_signed_in",
    missing: "credential_missing",
    unreadable: "unreadable",
    corrupt: "credential_missing",
    newer_format: "unreadable",
    bound_elsewhere: "credential_missing",
    read_failed: "unreadable",
    write_failed: "unreadable",
    delete_failed: "unreadable",
  };
  expect(Object.keys(expected).sort()).toEqual(
    [...PROVIDER_KEY_ERROR_CODES].sort(),
  );
  for (const code of PROVIDER_KEY_ERROR_CODES) {
    const failing = createClaudeCredentialLoader({
      keys: { read: () => Promise.reject(new ProviderKeyError(code)) },
      deviceId: () => DEVICE_ID,
      connectionKind: listedClaude,
    });
    const result = await failing(CONNECTION);
    expect(result, code).toEqual({ ok: false, reason: expected[code] });
    expectNoKeyIn(result);
  }
  const strange = createClaudeCredentialLoader({
    keys: {
      read: () => Promise.reject(new Error(`decrypted ${SENTINEL_KEY}`)),
    },
    deviceId: () => DEVICE_ID,
    connectionKind: listedClaude,
  });
  const result = await strange(CONNECTION);
  expect(result).toEqual({ ok: false, reason: "unreadable" });
  expectNoKeyIn(result);
});

test("the loader fails closed: no key is read for an invalid ID, without a device, or for a connection that is not a listed Claude connection", async () => {
  const store = realStore();
  await store.save(
    { deviceId: DEVICE_ID, providerConnectionId: CONNECTION },
    SENTINEL_KEY,
    "claude-opus-5-5",
  );
  const asked: string[] = [];
  function loaderWith(
    deviceId: () => string | null,
    connectionKind: (id: string) => string | null,
  ) {
    return createClaudeCredentialLoader({
      keys: {
        read: (binding) => {
          asked.push(`read:${binding.providerConnectionId}`);
          return store.read(binding);
        },
      },
      deviceId: () => {
        asked.push("device");
        return deviceId();
      },
      connectionKind: (id) => {
        asked.push(`kind:${id}`);
        return connectionKind(id);
      },
    });
  }

  // An ID outside the format: nothing else is asked.
  const listed = loaderWith(() => DEVICE_ID, listedClaude);
  for (const id of [
    "",
    "not-an-id",
    CONNECTION.toUpperCase(),
    `${CONNECTION}/`,
  ]) {
    expect(await listed(id), id).toEqual({
      ok: false,
      reason: "invalid_connection",
    });
  }
  expect(asked).toEqual([]);

  // Signed out: the service is not asked, and nothing is read.
  expect(await loaderWith(() => null, listedClaude)(CONNECTION)).toEqual({
    ok: false,
    reason: "not_signed_in",
  });
  expect(asked).toEqual(["device"]);
  asked.length = 0;

  // Not listed (also after a confirmed removal, whose key file may stay),
  // a lookup that throws, and a connection of another kind: the key file
  // exists, but it is never read.
  const refusals: [(id: string) => string | null, string][] = [
    [() => null, "not_listed"],
    [
      () => {
        throw new Error(`lookup failed ${SENTINEL_KEY}`);
      },
      "not_listed",
    ],
    [() => "codex", "not_claude"],
    [() => "", "not_claude"],
    [() => "Claude", "not_claude"],
  ];
  for (const [connectionKind, reason] of refusals) {
    const result = await loaderWith(
      () => DEVICE_ID,
      connectionKind,
    )(CONNECTION);
    expect(result, reason).toEqual({ ok: false, reason });
    expectNoKeyIn(result);
  }
  expect(asked.filter((entry) => entry.startsWith("read:"))).toEqual([]);
  expect(asked.filter((entry) => entry.startsWith("kind:"))).toEqual(
    refusals.map(() => `kind:${CONNECTION}`),
  );
  asked.length = 0;

  // A listed Claude connection: the key is read, after the checks.
  expect(await listed(CONNECTION)).toEqual({
    ok: true,
    apiKey: SENTINEL_KEY,
    model: "claude-opus-5-5",
  });
  expect(asked).toEqual([
    "device",
    `kind:${CONNECTION}`,
    `read:${CONNECTION}`,
    `kind:${CONNECTION}`,
  ]);
});

test("a removal or a change of kind while the key is read withholds the key: the kind is asked again once the read answered", async () => {
  for (const [later, reason] of [
    [null, "not_listed"],
    ["codex", "not_claude"],
  ] as const) {
    let kind: string | null = "claude";
    let answer: (credential: ProviderCredential) => void = () => undefined;
    const load = createClaudeCredentialLoader({
      keys: {
        read: () =>
          new Promise<ProviderCredential>((resolve) => {
            answer = resolve;
          }),
      },
      deviceId: () => DEVICE_ID,
      connectionKind: () => kind,
    });
    const pending = load(CONNECTION);
    await Promise.resolve();
    // The server confirms the removal (or the list changes) while the
    // read waits for the store's queue and the decryption.
    kind = later;
    answer({ key: SENTINEL_KEY, model: "claude-opus-5-5" });
    const result = await pending;
    expect(result, String(later)).toEqual({ ok: false, reason });
    expectNoKeyIn(result);
  }
});

test("a device ID that is not one is not_signed_in, never invalid_connection", async () => {
  const store = realStore();
  for (const deviceId of ["", "not-a-device", DEVICE_ID.toUpperCase()]) {
    const load = createClaudeCredentialLoader({
      keys: store,
      deviceId: () => deviceId,
      connectionKind: listedClaude,
    });
    const result = await load(CONNECTION);
    expect(result, deviceId).toEqual({ ok: false, reason: "not_signed_in" });
    expectNoKeyIn(result);
  }
});

test("the loader's module never logs, and never imports Electron or anything of the renderer", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const name of ["credential.ts", "models.ts"]) {
    const text = readFileSync(path.join(here, name), "utf8");
    expect(text, name).not.toMatch(/\bconsole\./);
    expect(text, name).not.toMatch(/from "electron"/);
    expect(text, name).not.toMatch(/renderer\//);
  }
  // The type of a model is the contract's.
  const model: ClaudeModel = "claude-opus-5-5";
  expect(isClaudeModel(model)).toBe(true);
});

// The credential of a Codex connection (#31): the same steps as the Claude
// loader's, for the kind `codex` and the Codex list, with `not_codex`.

test("the loader waits for the list of the connections before it asks for the kind or reads a key, and a list that stays unknown is credential_unavailable, not not_listed", async () => {
  const asked: string[] = [];
  function loaderWith(listKnown: () => Promise<boolean>) {
    const options = {
      keys: {
        read: async () => {
          asked.push("read");
          return { key: SENTINEL_KEY, model: "claude-opus-5-5" as const };
        },
      },
      deviceId: () => DEVICE_ID,
      connectionKind: () => {
        asked.push("kind");
        return "claude";
      },
      listKnown: () => {
        asked.push("list");
        return listKnown();
      },
    };
    return createClaudeCredentialLoader(options);
  }

  let known: (value: boolean) => void = () => undefined;
  const pending = loaderWith(
    () =>
      new Promise((resolve) => {
        known = resolve;
      }),
  )(CONNECTION);
  await new Promise((resolve) => setImmediate(resolve));
  expect(asked).toEqual(["list"]);
  known(true);
  expect(await pending).toEqual({
    ok: true,
    apiKey: SENTINEL_KEY,
    model: "claude-opus-5-5",
  });
  expect(asked).toEqual(["list", "kind", "read", "kind"]);

  for (const listKnown of [
    () => Promise.resolve(false),
    () => Promise.reject(new Error(`list failed ${SENTINEL_KEY}`)),
  ]) {
    asked.length = 0;
    const result = await loaderWith(listKnown)(CONNECTION);
    expect(result).toEqual({ ok: false, reason: "credential_unavailable" });
    expectNoKeyIn(result);
    expect(asked).toEqual(["list"]);
  }
});

/** The provider connection service's answer for a listed Codex connection. */
const listedCodex = () => "codex";

/** Every Codex result, to check that no failure names the key. */
function expectNoKeyInCodex(result: CodexCredentialResult): void {
  if (!result.ok) {
    expect(JSON.stringify(result)).not.toContain(SENTINEL_KEY);
    expect(Object.keys(result)).toEqual(["ok", "reason"]);
    expect(CODEX_CREDENTIAL_FAILURES).toContain(result.reason);
  }
}

test("the Codex loader's reasons are the Claude loader's, with not_codex in the place of not_claude", () => {
  expect([...CODEX_CREDENTIAL_FAILURES]).toEqual(
    CLAUDE_CREDENTIAL_FAILURES.map((reason) =>
      reason === "not_claude" ? "not_codex" : reason,
    ),
  );
  expect(Object.isFrozen(CODEX_CREDENTIAL_FAILURES)).toBe(true);
});

test("loadCodexCredential returns the key and the model of a Codex connection, decrypting at each call, and a Claude model or none is model_missing", async () => {
  const store = realStore();
  let reads = 0;
  const load = createCodexCredentialLoader({
    keys: {
      read: (binding) => {
        reads += 1;
        return store.read(binding);
      },
    },
    deviceId: () => DEVICE_ID,
    connectionKind: listedCodex,
  });
  for (const model of CODEX_MODELS) {
    await store.save(
      { deviceId: DEVICE_ID, providerConnectionId: CONNECTION },
      SENTINEL_KEY,
      model,
    );
    expect(await load(CONNECTION), model).toEqual({
      ok: true,
      apiKey: SENTINEL_KEY,
      model,
    });
  }
  expect(reads).toBe(CODEX_MODELS.length);
  for (const model of [...CLAUDE_MODELS, null]) {
    await store.save(
      { deviceId: DEVICE_ID, providerConnectionId: CONNECTION },
      SENTINEL_KEY,
      model,
    );
    const result = await load(CONNECTION);
    expect(result, String(model)).toEqual({
      ok: false,
      reason: "model_missing",
    });
    expectNoKeyInCodex(result);
  }
  // A model that this version does not offer, of the Codex shape.
  const fake = createCodexCredentialLoader({
    keys: {
      read: () =>
        Promise.resolve<ProviderCredential>({
          key: SENTINEL_KEY,
          model: "gpt-9-nova",
        }),
    },
    deviceId: () => DEVICE_ID,
    connectionKind: listedCodex,
  });
  expect(await fake(CONNECTION)).toEqual({
    ok: false,
    reason: "model_missing",
  });
});

test("the Codex loader fails closed in the Claude loader's order: no key is read for an invalid ID, without a device, or for a connection that is not a listed Codex connection", async () => {
  const store = realStore();
  await store.save(
    { deviceId: DEVICE_ID, providerConnectionId: CONNECTION },
    SENTINEL_KEY,
    "gpt-6.2-sol",
  );
  const asked: string[] = [];
  function loaderWith(
    deviceId: () => string | null,
    connectionKind: (id: string) => string | null,
  ) {
    return createCodexCredentialLoader({
      keys: {
        read: (binding) => {
          asked.push(`read:${binding.providerConnectionId}`);
          return store.read(binding);
        },
      },
      deviceId: () => {
        asked.push("device");
        return deviceId();
      },
      connectionKind: (id) => {
        asked.push(`kind:${id}`);
        return connectionKind(id);
      },
    });
  }
  const listed = loaderWith(() => DEVICE_ID, listedCodex);
  expect(await listed("not-an-id")).toEqual({
    ok: false,
    reason: "invalid_connection",
  });
  expect(asked).toEqual([]);
  expect(await loaderWith(() => null, listedCodex)(CONNECTION)).toEqual({
    ok: false,
    reason: "not_signed_in",
  });
  expect(asked).toEqual(["device"]);
  asked.length = 0;
  const refusals: [(id: string) => string | null, string][] = [
    [() => null, "not_listed"],
    [
      () => {
        throw new Error(`lookup failed ${SENTINEL_KEY}`);
      },
      "not_listed",
    ],
    [() => "claude", "not_codex"],
    [() => "", "not_codex"],
    [() => "Codex", "not_codex"],
  ];
  for (const [connectionKind, reason] of refusals) {
    const result = await loaderWith(
      () => DEVICE_ID,
      connectionKind,
    )(CONNECTION);
    expect(result, reason).toEqual({ ok: false, reason });
    expectNoKeyInCodex(result);
  }
  expect(asked.filter((entry) => entry.startsWith("read:"))).toEqual([]);
  asked.length = 0;
  expect(await listed(CONNECTION)).toEqual({
    ok: true,
    apiKey: SENTINEL_KEY,
    model: "gpt-6.2-sol",
  });
  expect(asked).toEqual([
    "device",
    `kind:${CONNECTION}`,
    `read:${CONNECTION}`,
    `kind:${CONNECTION}`,
  ]);
  // The Claude loader refuses the same Codex connection, and the Codex
  // loader a Claude one: neither hands a key to the other kind's executor.
  const claude = createClaudeCredentialLoader({
    keys: store,
    deviceId: () => DEVICE_ID,
    connectionKind: listedCodex,
  });
  expect(await claude(CONNECTION)).toEqual({
    ok: false,
    reason: "not_claude",
  });
});

test("for the Codex loader, a removal or a change of kind while the key is read withholds the key, and a failure of the store maps as for Claude", async () => {
  for (const [later, reason] of [
    [null, "not_listed"],
    ["claude", "not_codex"],
  ] as const) {
    let kind: string | null = "codex";
    let answer: (credential: ProviderCredential) => void = () => undefined;
    const load = createCodexCredentialLoader({
      keys: {
        read: () =>
          new Promise<ProviderCredential>((resolve) => {
            answer = resolve;
          }),
      },
      deviceId: () => DEVICE_ID,
      connectionKind: () => kind,
    });
    const pending = load(CONNECTION);
    await Promise.resolve();
    kind = later;
    answer({ key: SENTINEL_KEY, model: "gpt-6.2-sol" });
    const result = await pending;
    expect(result, String(later)).toEqual({ ok: false, reason });
    expectNoKeyInCodex(result);
  }
  for (const [code, reason] of [
    ["missing", "credential_missing"],
    ["corrupt", "credential_missing"],
    ["bound_elsewhere", "credential_missing"],
    ["invalid_binding", "not_signed_in"],
    ["unreadable", "unreadable"],
  ] as const) {
    const load = createCodexCredentialLoader({
      keys: {
        read: () => Promise.reject(new ProviderKeyError(code)),
      },
      deviceId: () => DEVICE_ID,
      connectionKind: listedCodex,
    });
    const result = await load(CONNECTION);
    expect(result, code).toEqual({ ok: false, reason });
    expectNoKeyInCodex(result);
  }
});
