import { expect, test } from "vitest";
import { EVENT_CHANNELS, INVOKE_CHANNELS } from "./ipc-channels.ts";
import {
  CHECK_PROVIDER_CONNECTION_REFUSALS,
  CheckProviderConnectionResultSchema,
  EVENT_CONTRACT,
  INVOKE_CONTRACT,
  PROVIDER_CHECK_VERDICT_VIEWS,
  PROVIDER_CONNECTION_LIMITS,
  PROVIDER_CONNECTION_LIST_PROBLEMS,
  PROVIDER_CONNECTION_STATUSES,
  ProviderConnectionListViewSchema,
  REGISTER_PROVIDER_CONNECTION_REFUSALS,
  PROVIDER_KEY_LIMITS,
  REMOVE_PROVIDER_CONNECTION_REFUSALS,
  REMOVE_PROVIDER_KEY_REFUSALS,
  RegisterProviderConnectionResultSchema,
  RemoveProviderConnectionResultSchema,
  RemoveProviderKeyResultSchema,
  SAVE_PROVIDER_KEY_REFUSALS,
  SaveProviderKeyResultSchema,
  CLAUDE_MODEL_VIEWS,
  CODEX_MODEL_VIEWS,
  PROVIDER_MODEL_VIEWS,
  SET_PROVIDER_MODEL_REFUSALS,
  SetProviderModelResultSchema,
} from "./ipc-contract.ts";

// The contract of this device's AI provider connections (#32): metadata
// and a status cross, never a credential. A connection's API key (#33)
// crosses once, from the renderer to the main process, and no result or
// event holds one.

const CONNECTION = "0192f0a0-7b3c-7d4e-8f50-000000000101";
const AT = "2026-11-24T09:00:00.000Z";
const ITEM = {
  id: CONNECTION,
  kind: "claude",
  label: "Work laptop",
  createdAt: AT,
  status: "accepted",
  model: "claude-sonnet-5-5",
  checkedAt: AT,
};

test("the provider connection channels have their own names and schemas", () => {
  expect(INVOKE_CHANNELS.getProviderConnections).toBe(
    "provider-connections:get-state",
  );
  expect(INVOKE_CHANNELS.subscribeProviderConnections).toBe(
    "provider-connections:subscribe-state",
  );
  expect(INVOKE_CHANNELS.registerProviderConnection).toBe(
    "provider-connections:register",
  );
  expect(INVOKE_CHANNELS.removeProviderConnection).toBe(
    "provider-connections:remove",
  );
  expect(EVENT_CHANNELS.providerConnectionsChanged).toBe(
    "provider-connections:state-changed",
  );
  expect(EVENT_CONTRACT[EVENT_CHANNELS.providerConnectionsChanged]).toBe(
    ProviderConnectionListViewSchema,
  );
  for (const channel of [
    INVOKE_CHANNELS.getProviderConnections,
    INVOKE_CHANNELS.subscribeProviderConnections,
  ]) {
    expect(INVOKE_CONTRACT[channel].result).toBe(
      ProviderConnectionListViewSchema,
    );
  }
});

test("a registration takes one strict object of a known kind and a label of 1 to 64 characters, and no other key", () => {
  const { args } = INVOKE_CONTRACT[INVOKE_CHANNELS.registerProviderConnection];
  const longest = "\u{1F600}".repeat(PROVIDER_CONNECTION_LIMITS.label);
  for (const request of [
    { kind: "claude", label: "Work" },
    { kind: "codex", label: " Personal " },
    { kind: "claude", label: longest },
  ]) {
    expect(args.parse([request])).toEqual([request]);
  }
  for (const value of [
    [],
    [{ kind: "claude" }],
    [{ label: "Work" }],
    [{ kind: "gemini", label: "Work" }],
    [{ kind: "claude", label: "" }],
    [{ kind: "claude", label: `${longest}x` }],
    [{ kind: "claude", label: 7 }],
    [{ kind: "claude", label: "Work", apiKey: "sk-ant-secret" }],
    [{ kind: "claude", label: "Work", credential: "secret" }],
    [{ kind: "claude", label: "Work", deviceId: CONNECTION }],
    [
      { kind: "claude", label: "Work" },
      { kind: "claude", label: "Work" },
    ],
    ["claude", "Work"],
    [null],
  ]) {
    expect(
      args.safeParse(value).success,
      JSON.stringify(value)?.slice(0, 80),
    ).toBe(false);
  }
});

test("a removal takes exactly one lowercase UUIDv7", () => {
  const { args } = INVOKE_CONTRACT[INVOKE_CHANNELS.removeProviderConnection];
  expect(args.parse([CONNECTION])).toEqual([CONNECTION]);
  for (const value of [
    [],
    [CONNECTION.toUpperCase()],
    ["0192f0a0-7b3c-4d4e-8f50-000000000101"],
    [CONNECTION, CONNECTION],
    [{ id: CONNECTION }],
  ]) {
    expect(args.safeParse(value).success, JSON.stringify(value)).toBe(false);
  }
});

test("a list view holds the ID, kind, label, time, and status of each connection, and a problem only while unavailable", () => {
  for (const status of ["signed_out", "loading", "ready"] as const) {
    expect(
      ProviderConnectionListViewSchema.parse({
        revision: 1,
        status,
        connections: [ITEM],
      }),
    ).toEqual({ revision: 1, status, connections: [ITEM] });
  }
  for (const problem of PROVIDER_CONNECTION_LIST_PROBLEMS) {
    for (const itemStatus of PROVIDER_CONNECTION_STATUSES) {
      expect(
        ProviderConnectionListViewSchema.safeParse({
          revision: 2,
          status: "unavailable",
          problem,
          connections: [{ ...ITEM, status: itemStatus }],
        }).success,
      ).toBe(true);
    }
  }
  // Unknown keys are dropped at every level: no credential or device crosses.
  expect(
    ProviderConnectionListViewSchema.parse({
      revision: 1,
      status: "ready",
      connections: [
        { ...ITEM, credential: "sk-ant-secret", deviceId: CONNECTION },
      ],
      userId: CONNECTION,
    }),
  ).toEqual({ revision: 1, status: "ready", connections: [ITEM] });
  const codexItem = { ...ITEM, kind: "codex", model: "gpt-6.3-astra" };
  expect(
    ProviderConnectionListViewSchema.parse({
      revision: 1,
      status: "ready",
      connections: [codexItem],
    }),
  ).toEqual({ revision: 1, status: "ready", connections: [codexItem] });
  const full = Array.from(
    { length: PROVIDER_CONNECTION_LIMITS.connections },
    () => ITEM,
  );
  for (const value of [
    { revision: 1, status: "ready", connections: [...full, ITEM] },
    { revision: 1, status: "unavailable", connections: [] },
    {
      revision: 1,
      status: "unavailable",
      problem: "not_found",
      connections: [],
    },
    { revision: -1, status: "ready", connections: [] },
    { revision: 1, status: "ready", connections: [{ ...ITEM, kind: "x" }] },
    // `registered` was the status of #32, before the key of #33, and
    // `ready` the status of #33, before the provider was ever asked (#32,
    // the decision of 2026-12-22).
    {
      revision: 1,
      status: "ready",
      connections: [{ ...ITEM, status: "registered" }],
    },
    {
      revision: 1,
      status: "ready",
      connections: [{ ...ITEM, status: "ready" }],
    },
    // The time of the check is always present: a timestamp or null.
    {
      revision: 1,
      status: "ready",
      connections: [{ ...ITEM, checkedAt: undefined }],
    },
    {
      revision: 1,
      status: "ready",
      connections: [{ ...ITEM, checkedAt: "the 24th" }],
    },
    { revision: 1, status: "ready", connections: [{ ...ITEM, label: "" }] },
    { revision: 1, status: "ready", connections: [{ ...ITEM, id: "x" }] },
    // The model is always present: one of a kind's closed list, or null
    // (#30, #31). The item schema carries the models of both kinds, so that
    // one list carries both; which fits the connection's kind is the main
    // process's gate, not the schema's.
    {
      revision: 1,
      status: "ready",
      connections: [{ ...ITEM, model: undefined }],
    },
    {
      revision: 1,
      status: "ready",
      connections: [{ ...ITEM, model: "claude-opus-4-8" }],
    },
    {
      revision: 1,
      status: "ready",
      connections: [{ ...ITEM, model: "gpt-5" }],
    },
    { revision: 1, status: "ready", connections: [{ ...ITEM, model: "" }] },
  ]) {
    expect(
      ProviderConnectionListViewSchema.safeParse(value).success,
      JSON.stringify(value).slice(0, 120),
    ).toBe(false);
  }
});

test("the results of a registration and a removal are ok, a fixed refusal with a wait only for too_soon and rate_limited, or unknown", () => {
  for (const [schema, reasons] of [
    [
      RegisterProviderConnectionResultSchema,
      REGISTER_PROVIDER_CONNECTION_REFUSALS,
    ],
    [RemoveProviderConnectionResultSchema, REMOVE_PROVIDER_CONNECTION_REFUSALS],
  ] as const) {
    expect(schema.parse({ outcome: "ok" })).toEqual({ outcome: "ok" });
    expect(schema.parse({ outcome: "unknown" })).toEqual({
      outcome: "unknown",
    });
    for (const reason of reasons) {
      const waits = reason === "too_soon" || reason === "rate_limited";
      expect(
        schema.safeParse({
          outcome: "refused",
          reason,
          retryAfterMs: waits ? 1_000 : null,
        }).success,
        reason,
      ).toBe(true);
      expect(
        schema.safeParse({
          outcome: "refused",
          reason,
          retryAfterMs: waits ? null : 1_000,
        }).success,
        reason,
      ).toBe(false);
    }
    expect(
      schema.safeParse({
        outcome: "refused",
        reason: "credential_missing",
        retryAfterMs: null,
      }).success,
    ).toBe(false);
  }
  expect(REGISTER_PROVIDER_CONNECTION_REFUSALS).toContain(
    "provider_connection_limit",
  );
  expect(REMOVE_PROVIDER_CONNECTION_REFUSALS).not.toContain(
    "provider_connection_limit",
  );
  expect(REMOVE_PROVIDER_CONNECTION_REFUSALS).toContain("not_found");
  expect(REMOVE_PROVIDER_CONNECTION_REFUSALS).toContain("conflict");
});

/** An obvious fake key; no result of the contract may hold it. */
const SENTINEL_KEY = "FAKE-PROVIDER-KEY-SENTINEL-0123456789";

test("the models of the contract are each kind's own closed list, and the lists are disjoint", () => {
  expect([...CLAUDE_MODEL_VIEWS]).toEqual([
    "claude-fable-5-2",
    "claude-opus-5-6",
    "claude-sonnet-5-6",
    "claude-haiku-5-5",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
  ]);
  // One model of each tier of the Codex provider's current family, the
  // newest of each, from the most capable to the fastest (#31).
  expect([...CODEX_MODEL_VIEWS]).toEqual([
    "gpt-6.3-astra",
    "gpt-6.2-sol",
    "gpt-6.1-terra",
    "gpt-6-luna",
  ]);
  expect([...PROVIDER_MODEL_VIEWS]).toEqual([
    ...CLAUDE_MODEL_VIEWS,
    ...CODEX_MODEL_VIEWS,
  ]);
  // No model is of both kinds, so a mismatch is always one list's answer.
  const codex = new Set<string>(CODEX_MODEL_VIEWS);
  for (const model of CLAUDE_MODEL_VIEWS) {
    expect(codex.has(model), model).toBe(false);
  }
  for (const list of [CLAUDE_MODEL_VIEWS, CODEX_MODEL_VIEWS]) {
    expect(Object.isFrozen(list)).toBe(true);
  }
  expect(Object.isFrozen(PROVIDER_MODEL_VIEWS)).toBe(true);
});

test("storing a key takes one strict object of a connection ID, a key of 1 to 512 characters, and a model of either kind or null, and no other key", () => {
  expect(INVOKE_CHANNELS.saveProviderKey).toBe("provider-connections:save-key");
  expect(INVOKE_CHANNELS.removeProviderKey).toBe(
    "provider-connections:remove-key",
  );
  expect(PROVIDER_KEY_LIMITS).toEqual({ key: 512 });
  const { args } = INVOKE_CONTRACT[INVOKE_CHANNELS.saveProviderKey];
  const request = {
    providerConnectionId: CONNECTION,
    key: SENTINEL_KEY,
    model: "claude-sonnet-5-5",
  };
  expect(args.parse([request])).toEqual([request]);
  // The channel carries a model of either kind; whether it fits the
  // connection's kind is the main process's gate, not the channel's.
  for (const model of [...PROVIDER_MODEL_VIEWS, null]) {
    expect(args.parse([{ ...request, model }])).toEqual([
      { ...request, model },
    ]);
  }
  const longest = { ...request, key: "k".repeat(PROVIDER_KEY_LIMITS.key) };
  expect(args.parse([longest])).toEqual([longest]);
  for (const value of [
    [],
    [request, request],
    [CONNECTION, SENTINEL_KEY],
    [{ ...request, key: "" }],
    [{ ...request, key: "k".repeat(PROVIDER_KEY_LIMITS.key + 1) }],
    [{ ...request, key: 7 }],
    [{ ...request, providerConnectionId: CONNECTION.toUpperCase() }],
    [{ key: SENTINEL_KEY }],
    [{ providerConnectionId: CONNECTION }],
    [{ ...request, kind: "claude" }],
    [{ ...request, deviceId: CONNECTION }],
    [{ providerConnectionId: CONNECTION, key: SENTINEL_KEY }],
    [{ ...request, model: undefined }],
    [{ ...request, model: "" }],
    [{ ...request, model: "claude-opus-4-8" }],
    [{ ...request, model: "claude-opus-5-5-20260401" }],
    [{ ...request, model: "Claude Opus 5.5" }],
    [{ ...request, model: "gpt-5" }],
    [{ ...request, model: "gpt-6.3" }],
    [{ ...request, model: 7 }],
  ]) {
    const parsed = args.safeParse(value);
    expect(parsed.success, JSON.stringify(value)?.slice(0, 80)).toBe(false);
    // The contract's error never quotes the key it refused.
    expect(JSON.stringify(parsed.error?.issues ?? [])).not.toContain(
      SENTINEL_KEY,
    );
    expect(parsed.error?.message ?? "").not.toContain(SENTINEL_KEY);
  }
  const remove = INVOKE_CONTRACT[INVOKE_CHANNELS.removeProviderKey].args;
  expect(remove.parse([CONNECTION])).toEqual([CONNECTION]);
  for (const value of [[], [CONNECTION, SENTINEL_KEY], [request]]) {
    expect(remove.safeParse(value).success).toBe(false);
  }
});

test("changing the model takes one strict object of a connection ID and a model of either kind, and no other key, never a key", () => {
  expect(INVOKE_CHANNELS.setProviderModel).toBe(
    "provider-connections:set-model",
  );
  const { args, result } = INVOKE_CONTRACT[INVOKE_CHANNELS.setProviderModel];
  expect(result).toBe(SetProviderModelResultSchema);
  for (const model of PROVIDER_MODEL_VIEWS) {
    const request = { providerConnectionId: CONNECTION, model };
    expect(args.parse([request])).toEqual([request]);
  }
  const request = {
    providerConnectionId: CONNECTION,
    model: "claude-opus-5-5",
  };
  for (const value of [
    [],
    [request, request],
    [CONNECTION, "claude-opus-5-5"],
    [{ providerConnectionId: CONNECTION }],
    [{ model: "claude-opus-5-5" }],
    [{ ...request, model: null }],
    [{ ...request, model: "" }],
    [{ ...request, model: "claude-opus-4-8" }],
    [{ ...request, model: "gpt-5" }],
    [{ ...request, model: "gpt-6.3" }],
    [{ ...request, model: "GPT-6.3 Astra" }],
    [{ ...request, providerConnectionId: CONNECTION.toUpperCase() }],
    [{ ...request, key: SENTINEL_KEY }],
    [{ ...request, kind: "claude" }],
  ]) {
    const parsed = args.safeParse(value);
    expect(parsed.success, JSON.stringify(value)?.slice(0, 80)).toBe(false);
    expect(JSON.stringify(parsed.error?.issues ?? [])).not.toContain(
      SENTINEL_KEY,
    );
  }
});

test("the results of storing and removing a key, and of changing the model, are ok or a fixed refusal without a wait, and never carry a key", () => {
  for (const [schema, reasons] of [
    [SaveProviderKeyResultSchema, SAVE_PROVIDER_KEY_REFUSALS],
    [RemoveProviderKeyResultSchema, REMOVE_PROVIDER_KEY_REFUSALS],
    [SetProviderModelResultSchema, SET_PROVIDER_MODEL_REFUSALS],
  ] as const) {
    expect(schema.parse({ outcome: "ok", key: SENTINEL_KEY })).toEqual({
      outcome: "ok",
    });
    // A key action happens on this device: its outcome is always known.
    expect(schema.safeParse({ outcome: "unknown" }).success).toBe(false);
    for (const reason of reasons) {
      expect(
        schema.parse({
          outcome: "refused",
          reason,
          retryAfterMs: null,
          key: SENTINEL_KEY,
        }),
      ).toEqual({ outcome: "refused", reason, retryAfterMs: null });
      expect(
        schema.safeParse({ outcome: "refused", reason, retryAfterMs: 1_000 })
          .success,
      ).toBe(false);
    }
  }
  expect(SAVE_PROVIDER_KEY_REFUSALS).toContain("protection_unavailable");
  // One key action at a time, and none while a write runs.
  expect(SAVE_PROVIDER_KEY_REFUSALS).toContain("busy");
  expect(REMOVE_PROVIDER_KEY_REFUSALS).toContain("busy");
});

test("checking a connection takes one lowercase UUIDv7 and no key, and answers a verdict of the closed list or a fixed refusal without a wait", () => {
  expect(INVOKE_CHANNELS.checkProviderConnection).toBe(
    "provider-connections:check",
  );
  const { args, result } =
    INVOKE_CONTRACT[INVOKE_CHANNELS.checkProviderConnection];
  expect(result).toBe(CheckProviderConnectionResultSchema);
  expect(args.parse([CONNECTION])).toEqual([CONNECTION]);
  // Nothing travels beside the ID: no key, no model, and no device.
  for (const value of [
    [],
    [CONNECTION, CONNECTION],
    [CONNECTION.toUpperCase()],
    [{ providerConnectionId: CONNECTION }],
    [{ providerConnectionId: CONNECTION, key: SENTINEL_KEY }],
    [CONNECTION, SENTINEL_KEY],
  ]) {
    const parsed = args.safeParse(value);
    expect(parsed.success, JSON.stringify(value)?.slice(0, 80)).toBe(false);
    expect(JSON.stringify(parsed.error?.issues ?? [])).not.toContain(
      SENTINEL_KEY,
    );
  }
  // A verdict of the closed list, and no field beside it.
  for (const verdict of PROVIDER_CHECK_VERDICT_VIEWS) {
    expect(
      CheckProviderConnectionResultSchema.parse({
        outcome: "ok",
        verdict,
        key: SENTINEL_KEY,
      }),
    ).toEqual({ outcome: "ok", verdict });
  }
  for (const value of [
    { outcome: "ok" },
    { outcome: "ok", verdict: "ready" },
    { outcome: "ok", verdict: "provider_auth_failed" },
    // A check happens on this device: its outcome is always known.
    { outcome: "unknown" },
  ]) {
    expect(
      CheckProviderConnectionResultSchema.safeParse(value).success,
      JSON.stringify(value),
    ).toBe(false);
  }
  for (const reason of CHECK_PROVIDER_CONNECTION_REFUSALS) {
    expect(
      CheckProviderConnectionResultSchema.parse({
        outcome: "refused",
        reason,
        retryAfterMs: null,
        key: SENTINEL_KEY,
      }),
    ).toEqual({ outcome: "refused", reason, retryAfterMs: null });
    // No refusal of a check waits: nothing was sent to the server.
    expect(
      CheckProviderConnectionResultSchema.safeParse({
        outcome: "refused",
        reason,
        retryAfterMs: 1_000,
      }).success,
      reason,
    ).toBe(false);
  }
  // Every reason that an adapter can answer has a code here (key-check.ts).
  for (const reason of [
    "unsupported",
    "credential_missing",
    "model_missing",
    "unreadable",
    "not_listed",
    "not_signed_in",
    "invalid",
    // One check at a time, and none while a key action runs.
    "busy",
  ]) {
    expect(CHECK_PROVIDER_CONNECTION_REFUSALS).toContain(reason);
  }
});
