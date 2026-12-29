import {
  LIMITS,
  PROVIDER_CONNECTION_COUNT_LIMITS,
  PROVIDER_KINDS,
  SAFE_TEXT_PATTERN,
} from "@mymandev/protocol";
import { expect, test } from "vitest";
import type {
  ProviderConnectionItemView,
  ProviderConnectionListView,
  RegisterProviderConnectionResult,
  RemoveProviderConnectionResult,
} from "../shared/ipc-contract.ts";
import {
  CHECK_PROVIDER_CONNECTION_REFUSALS,
  PROVIDER_CHECK_VERDICT_VIEWS,
  PROVIDER_CONNECTION_LIST_PROBLEMS,
  PROVIDER_CONNECTION_STATUSES,
  PROVIDER_KEY_LIMITS,
  REGISTER_PROVIDER_CONNECTION_REFUSALS,
  REMOVE_PROVIDER_CONNECTION_REFUSALS,
  REMOVE_PROVIDER_KEY_REFUSALS,
  RegisterProviderConnectionResultSchema,
  RemoveProviderConnectionResultSchema,
  SAVE_PROVIDER_KEY_REFUSALS,
  CLAUDE_MODEL_VIEWS,
  CODEX_MODEL_VIEWS,
  SET_PROVIDER_MODEL_REFUSALS,
} from "../shared/ipc-contract.ts";
import type { AccountView } from "./account-view.ts";
import {
  CHECK_PROVIDER_CONNECTION_REFUSAL_MESSAGES,
  CLAUDE_MODELS_OFFERED,
  CODEX_MODELS_OFFERED,
  describeCheckProviderConnection,
  describeSetProviderModel,
  PROVIDER_CHECK_VERDICT_MESSAGES,
  kindNeedsModel,
  modelsOffered,
  providerModelName,
  providerModelPrompt,
  SET_PROVIDER_MODEL_REFUSAL_MESSAGES,
  createProviderConnectionActions,
  describeProviderConnections,
  describeRegisterProviderConnection,
  describeRemoveProviderConnection,
  describeRemoveProviderKey,
  describeSaveProviderKey,
  followProviderConnections,
  IDLE_PROVIDER_CONNECTION_ACTIONS,
  initialProviderConnectionSectionView,
  LABEL_SAFE_PATTERN,
  MAX_NEW_PROVIDER_CONNECTIONS_PER_DAY,
  MAX_PROVIDER_CONNECTION_LABEL_LENGTH,
  MAX_PROVIDER_CONNECTIONS_PER_DEVICE,
  MAX_PROVIDER_KEY_LENGTH,
  PROVIDER_CONNECTION_MESSAGES,
  PROVIDER_CONNECTION_NOT_SENT,
  PROVIDER_CONNECTION_PROBLEM_MESSAGES,
  PROVIDER_CONNECTION_STATUS_TEXTS,
  PROVIDER_KINDS_OFFERED,
  providerConnectionLabelPrompt,
  providerConnectionLabelToSend,
  providerKeyPrompt,
  providerKeyToSend,
  REMOVE_PROVIDER_KEY_REFUSAL_MESSAGES,
  SAVE_PROVIDER_KEY_REFUSAL_MESSAGES,
  type ProviderConnectionActionsView,
  type ProviderConnectionSectionView,
  type ProviderKindView,
} from "./provider-connection-view.ts";
import { runConnections } from "./run-request-view.ts";

// The pure parts of the AI provider section of the Account screen (#32):
// what it shows for each state, the label's checks before a registration,
// the sentence for every answer, and the actions, one at a time.

const ID_1 = "0192f0a0-7b3c-7d4e-8f50-000000000101";
const ID_2 = "0192f0a0-7b3c-7d4e-8f50-000000000102";
const ID_3 = "0192f0a0-7b3c-7d4e-8f50-000000000103";
const AT = "2026-11-24T09:00:00.000Z";

function item(
  id: string,
  label: string,
  overrides: Partial<ProviderConnectionItemView> = {},
): ProviderConnectionItemView {
  return {
    id,
    kind: "claude",
    label,
    createdAt: AT,
    status: "credential_missing",
    model: null,
    checkedAt: null,
    ...overrides,
  };
}

function known(
  state: Partial<ProviderConnectionListView> = {},
): ProviderConnectionSectionView {
  return {
    kind: "known",
    state: {
      revision: 1,
      status: "ready",
      connections: [item(ID_1, "Work"), item(ID_2, "Home", { kind: "codex" })],
      ...state,
    } as ProviderConnectionListView,
  };
}

test("the section's values match the protocol's", () => {
  expect([...PROVIDER_KINDS_OFFERED]).toEqual([...PROVIDER_KINDS]);
  expect(MAX_PROVIDER_CONNECTION_LABEL_LENGTH).toBe(
    LIMITS.providerConnectionLabel,
  );
  expect(MAX_PROVIDER_CONNECTIONS_PER_DEVICE).toBe(
    PROVIDER_CONNECTION_COUNT_LIMITS.activePerDevice,
  );
  expect(MAX_NEW_PROVIDER_CONNECTIONS_PER_DAY).toBe(
    PROVIDER_CONNECTION_COUNT_LIMITS.perDay,
  );
  expect(LABEL_SAFE_PATTERN.source).toBe(SAFE_TEXT_PATTERN.source);
  expect(LABEL_SAFE_PATTERN.flags).toBe(SAFE_TEXT_PATTERN.flags);
  expect(MAX_PROVIDER_KEY_LENGTH).toBe(PROVIDER_KEY_LIMITS.key);
  // The models offered are the contract's closed lists, in their order
  // (#30, #31): one list for each kind.
  expect(CLAUDE_MODELS_OFFERED.map((model) => model.id)).toEqual([
    ...CLAUDE_MODEL_VIEWS,
  ]);
  expect(CLAUDE_MODELS_OFFERED.map((model) => model.name)).toEqual([
    "Claude Fable 5.2",
    "Claude Opus 5.6",
    "Claude Sonnet 5.6",
    "Claude Haiku 5.5",
    "Claude Opus 5.5",
    "Claude Sonnet 5.5",
  ]);
  expect(CODEX_MODELS_OFFERED.map((model) => model.id)).toEqual([
    ...CODEX_MODEL_VIEWS,
  ]);
  expect(CODEX_MODELS_OFFERED.map((model) => model.name)).toEqual([
    "GPT-6.3 Astra",
    "GPT-6.2 Sol",
    "GPT-6.1 Terra",
    "GPT-6 Luna",
  ]);
  expect(Object.keys(SET_PROVIDER_MODEL_REFUSAL_MESSAGES).sort()).toEqual(
    [...SET_PROVIDER_MODEL_REFUSALS].sort(),
  );
  // Every status and problem of the contract has its text.
  expect(Object.keys(PROVIDER_CONNECTION_STATUS_TEXTS).sort()).toEqual(
    [...PROVIDER_CONNECTION_STATUSES].sort(),
  );
  expect(Object.keys(PROVIDER_CONNECTION_PROBLEM_MESSAGES).sort()).toEqual(
    [...PROVIDER_CONNECTION_LIST_PROBLEMS].sort(),
  );
});

test("the section says what it knows, lists the connections with their status, and offers the form only with a signed-in device", () => {
  expect(
    describeProviderConnections(initialProviderConnectionSectionView(false)),
  ).toEqual({
    status: PROVIDER_CONNECTION_MESSAGES.unavailable,
    rows: null,
    signedIn: false,
  });
  expect(
    describeProviderConnections(initialProviderConnectionSectionView(true)),
  ).toEqual({
    status: PROVIDER_CONNECTION_MESSAGES.pending,
    rows: null,
    signedIn: false,
  });
  expect(
    describeProviderConnections(
      known({ status: "signed_out", connections: [] }),
    ),
  ).toEqual({
    status: PROVIDER_CONNECTION_MESSAGES.signedOut,
    rows: null,
    signedIn: false,
  });
  expect(
    describeProviderConnections(known({ status: "loading", connections: [] })),
  ).toEqual({
    status: PROVIDER_CONNECTION_MESSAGES.loading,
    rows: null,
    signedIn: true,
  });
  expect(describeProviderConnections(known({ connections: [] }))).toEqual({
    status: PROVIDER_CONNECTION_MESSAGES.empty,
    rows: null,
    signedIn: true,
  });
  const ready = describeProviderConnections(known());
  expect(ready.status).toBe("");
  expect(ready.rows).toEqual([
    {
      id: ID_1,
      kind: "claude",
      kindName: "Claude",
      label: "Work",
      createdAt: AT,
      status: "credential_missing",
      statusName: "No API key",
      statusText: PROVIDER_CONNECTION_STATUS_TEXTS.credential_missing.text,
      keyAction: "enter",
      mayCheck: false,
      checkedAt: null,
      keyMayExist: false,
      needsModel: true,
      model: null,
      modelName: "None chosen",
      modelAction: null,
    },
    {
      id: ID_2,
      kind: "codex",
      kindName: "Codex",
      label: "Home",
      createdAt: AT,
      status: "credential_missing",
      statusName: "No API key",
      statusText: PROVIDER_CONNECTION_STATUS_TEXTS.credential_missing.text,
      keyAction: "enter",
      mayCheck: false,
      checkedAt: null,
      keyMayExist: false,
      // A Codex connection needs a model as well now (#31).
      needsModel: true,
      model: null,
      modelName: "None chosen",
      modelAction: null,
    },
  ]);
  // A failed read shows its problem with what was read before, unknown.
  for (const problem of PROVIDER_CONNECTION_LIST_PROBLEMS) {
    const model = describeProviderConnections(
      known({
        status: "unavailable",
        problem,
        connections: [item(ID_1, "Work", { status: "unknown" })],
      } as Partial<ProviderConnectionListView>),
    );
    expect(model.status).toBe(PROVIDER_CONNECTION_PROBLEM_MESSAGES[problem]);
    expect(model.rows?.[0]?.statusName).toBe("Unknown");
    expect(model.signedIn).toBe(true);
  }
  // A stored key that nothing asked the provider about is "Not checked"
  // and is replaced, an unknown one may exist.
  const keyed = describeProviderConnections(
    known({
      connections: [
        item(ID_1, "Work", { status: "not_checked" }),
        item(ID_2, "Home", { status: "unknown" }),
      ],
    }),
  );
  expect(
    keyed.rows?.map((row) => [row.statusName, row.keyAction, row.keyMayExist]),
  ).toEqual([
    ["Not checked", "replace", true],
    ["Unknown", "enter", true],
  ]);
  // Only a status that a check decided says what the provider answered: a
  // stored key on its own claims nothing about it.
  for (const status of [
    "credential_missing",
    "model_missing",
    "not_checked",
    "unknown",
  ] as const) {
    const texts = PROVIDER_CONNECTION_STATUS_TEXTS[status];
    expect(texts.name).not.toMatch(/working|valid|accepted/iu);
    expect(texts.text).not.toMatch(/\bworks\b|is valid|was accepted/iu);
  }
  expect(PROVIDER_CONNECTION_STATUS_TEXTS.not_checked.text).toContain(
    "the provider has not been asked whether it accepts it",
  );
  expect(PROVIDER_CONNECTION_STATUS_TEXTS.accepted.text).toContain(
    "the provider accepted this key",
  );
  // The check's request is not billed, so `accepted` claims nothing of
  // billing: it says that billing is checked when an agent runs, and it
  // does not tell the person that nothing is left to do.
  expect(PROVIDER_CONNECTION_STATUS_TEXTS.accepted.text).toContain(
    "Billing is checked when an agent runs.",
  );
  expect(PROVIDER_CONNECTION_STATUS_TEXTS.accepted.text).not.toMatch(
    /nothing to do/iu,
  );
});

test("connections with the same label and provider are called what the run form calls them, with its numbers, and every other one keeps its label beside its provider, whatever the list's state", () => {
  const connections = [
    item(ID_1, "Work"),
    item(ID_2, "Work", { kind: "codex" }),
    item(ID_3, "Work", { status: "not_checked", model: "claude-opus-5-5" }),
  ];
  for (const state of [
    { connections },
    { connections, status: "unavailable", problem: "failed" },
  ] as const) {
    const view = known(state);
    const { rows } = describeProviderConnections(view);
    expect(rows?.map(({ label, kindName }) => [label, kindName])).toEqual([
      ["Work (Claude) (1)", null],
      ["Work", "Codex"],
      ["Work (Claude) (2)", null],
    ]);
    expect(
      runConnections(view.kind === "known" ? view.state : undefined),
    ).toEqual([
      { id: ID_1, label: "Work (Claude) (1)" },
      { id: ID_2, label: "Work (Codex)" },
      { id: ID_3, label: "Work (Claude) (2)" },
    ]);
  }
});

test("a label is trimmed and checked as the protocol checks it, characters counted as code points", () => {
  expect(providerConnectionLabelToSend("  Work account \n")).toBe(
    "Work account",
  );
  expect(providerConnectionLabelPrompt("")).toBe(
    PROVIDER_CONNECTION_MESSAGES.labelMissing,
  );
  expect(
    providerConnectionLabelPrompt(providerConnectionLabelToSend("   ")),
  ).toBe(PROVIDER_CONNECTION_MESSAGES.labelMissing);
  expect(providerConnectionLabelPrompt("x".repeat(64))).toBeUndefined();
  expect(providerConnectionLabelPrompt("x".repeat(65))).toBe(
    PROVIDER_CONNECTION_MESSAGES.labelTooLong,
  );
  // 64 characters of two UTF-16 code units each are within the limit.
  expect(providerConnectionLabelPrompt("\u{1F600}".repeat(64))).toBeUndefined();
  expect(providerConnectionLabelPrompt("\u{1F600}".repeat(65))).toBe(
    PROVIDER_CONNECTION_MESSAGES.labelTooLong,
  );
  for (const unsafe of ["a\nb", "a\tb", "a\u202Eb", "a\u200Bb", "a\u0000b"]) {
    expect(providerConnectionLabelPrompt(unsafe), JSON.stringify(unsafe)).toBe(
      PROVIDER_CONNECTION_MESSAGES.labelUnsafe,
    );
  }
  // What the protocol allows passes: joiners, variation selectors, and
  // text in any script.
  for (const safe of [
    "Work \u{1F469}\u200D\u{1F4BB}",
    "\u2764\uFE0F Home",
    "\u0130\u015F hesab\u0131",
  ]) {
    expect(providerConnectionLabelPrompt(safe), safe).toBeUndefined();
  }
});

test("every answer of a registration and a removal has its own sentence, with the wait for too_soon and rate_limited", () => {
  const register = (result: RegisterProviderConnectionResult) =>
    describeRegisterProviderConnection(
      RegisterProviderConnectionResultSchema.parse(result),
    );
  const remove = (result: RemoveProviderConnectionResult) =>
    describeRemoveProviderConnection(
      RemoveProviderConnectionResultSchema.parse(result),
    );
  expect(register({ outcome: "ok" })).toBe("The connection was added.");
  expect(remove({ outcome: "ok" })).toBe(
    "The connection was removed, and the permissions that named it were revoked.",
  );
  expect(register({ outcome: "unknown" })).toMatch(/not known whether/u);
  expect(remove({ outcome: "unknown" })).toMatch(/not known whether/u);
  const seen = new Set<string>();
  for (const reason of REGISTER_PROVIDER_CONNECTION_REFUSALS) {
    const waits = reason === "too_soon" || reason === "rate_limited";
    const sentence = register({
      outcome: "refused",
      reason,
      retryAfterMs: waits ? 90_000 : null,
    });
    expect(sentence, reason).toMatch(/^The connection was not added\. \S/u);
    expect(sentence, reason).not.toContain("undefined");
    if (waits) {
      expect(sentence, reason).toContain("2 minutes");
    }
    seen.add(sentence);
  }
  expect(seen.size).toBe(REGISTER_PROVIDER_CONNECTION_REFUSALS.length);
  expect(
    register({
      outcome: "refused",
      reason: "provider_connection_limit",
      retryAfterMs: null,
    }),
  ).toContain("already has 10 AI provider connections");
  expect(
    register({
      outcome: "refused",
      reason: "rate_limited",
      retryAfterMs: 3_600_000,
    }),
  ).toContain("at most 20 AI provider connections in 24 hours");
  seen.clear();
  for (const reason of REMOVE_PROVIDER_CONNECTION_REFUSALS) {
    const waits = reason === "too_soon" || reason === "rate_limited";
    const sentence = remove({
      outcome: "refused",
      reason,
      retryAfterMs: waits ? 5_000 : null,
    });
    expect(sentence, reason).toMatch(/^The connection was not removed\. \S/u);
    expect(sentence, reason).not.toContain("undefined");
    if (waits) {
      expect(sentence, reason).toContain("5 seconds");
    }
    seen.add(sentence);
  }
  expect(seen.size).toBe(REMOVE_PROVIDER_CONNECTION_REFUSALS.length);
});

test("following the connections reports each state, and a refused subscription makes the view unavailable", () => {
  const views: ProviderConnectionSectionView[] = [];
  let listener: ((state: ProviderConnectionListView) => void) | undefined;
  let onError: (() => void) | undefined;
  const stop = followProviderConnections(
    {
      subscribeState: (next, error) => {
        listener = next;
        onError = error;
        return () => views.push({ kind: "pending" });
      },
    },
    (view) => views.push(view),
  );
  const state = (known() as { state: ProviderConnectionListView }).state;
  listener?.(state);
  onError?.();
  stop();
  expect(views).toEqual([
    { kind: "known", state },
    { kind: "unavailable" },
    { kind: "pending" },
  ]);
});

function fakeBridge() {
  const calls: string[] = [];
  const pending: {
    resolve: (value: unknown) => void;
    reject: (error: unknown) => void;
  }[] = [];
  const answer = () =>
    new Promise<never>((resolve, reject) => {
      pending.push({
        resolve: resolve as (value: unknown) => void,
        reject,
      });
    });
  return {
    calls,
    pending,
    bridge: {
      register: (kind: string, label: string) => {
        calls.push(`register ${kind} ${JSON.stringify(label)}`);
        return answer();
      },
      remove: (id: string) => {
        calls.push(`remove ${id}`);
        return answer();
      },
      saveKey: (id: string, key: string, model: string | null) => {
        calls.push(`saveKey ${id} ${key} ${String(model)}`);
        return answer();
      },
      setModel: (id: string, model: string) => {
        calls.push(`setModel ${id} ${model}`);
        return answer();
      },
      removeKey: (id: string) => {
        calls.push(`removeKey ${id}`);
        return answer();
      },
      check: (id: string) => {
        calls.push(`check ${id}`);
        return answer();
      },
    },
  };
}

async function settle(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await Promise.resolve();
  }
}

test("a registration sends the chosen kind and the trimmed label once, keeps a problem without sending, and empties the field after ok", async () => {
  const fake = fakeBridge();
  const views: ProviderConnectionActionsView[] = [];
  const actions = createProviderConnectionActions(fake.bridge, (view) =>
    views.push(view),
  );
  actions.follow(describeProviderConnections(known()));
  await actions.register();
  expect(views.at(-1)?.labelProblem).toBe(
    PROVIDER_CONNECTION_MESSAGES.labelMissing,
  );
  actions.editLabel("a\nb");
  await actions.register();
  expect(views.at(-1)?.labelProblem).toBe(
    PROVIDER_CONNECTION_MESSAGES.labelUnsafe,
  );
  expect(fake.calls).toEqual([]);
  actions.editKind("gemini");
  expect(views.at(-1)?.draftKind).toBe("claude");
  actions.editKind("codex");
  actions.editLabel("  Home  ");
  expect(views.at(-1)?.labelProblem).toBeUndefined();
  const pending = actions.register();
  expect(views.at(-1)).toMatchObject({ running: true, message: undefined });
  // While it runs, nothing else starts.
  await actions.register();
  actions.askRemove(describeProviderConnections(known()).rows![0]!);
  expect(views.at(-1)?.question).toBeUndefined();
  expect(fake.calls).toEqual(['register codex "Home"']);
  fake.pending[0]?.resolve({ outcome: "ok" });
  await pending;
  expect(views.at(-1)).toEqual({
    ...IDLE_PROVIDER_CONNECTION_ACTIONS,
    draftKind: "codex",
    message: "The connection was added.",
  });
});

test("a refused registration keeps the label and says why; a call that throws says that nothing was sent", async () => {
  const fake = fakeBridge();
  const views: ProviderConnectionActionsView[] = [];
  const actions = createProviderConnectionActions(fake.bridge, (view) =>
    views.push(view),
  );
  actions.follow(describeProviderConnections(known()));
  actions.editLabel("Work");
  const refused = actions.register();
  fake.pending[0]?.resolve({
    outcome: "refused",
    reason: "provider_connection_limit",
    retryAfterMs: null,
  });
  await refused;
  expect(views.at(-1)?.draftLabel).toBe("Work");
  expect(views.at(-1)?.message).toContain("Remove one first");
  const thrown = actions.register();
  fake.pending[1]?.reject(new Error("refused by the contract"));
  await thrown;
  expect(views.at(-1)?.message).toBe(
    `The connection was not added. ${PROVIDER_CONNECTION_NOT_SENT}`,
  );
});

test("a removal asks first, sends the listed ID once on confirm, and a cancel sends nothing", async () => {
  const fake = fakeBridge();
  const views: ProviderConnectionActionsView[] = [];
  const actions = createProviderConnectionActions(fake.bridge, (view) =>
    views.push(view),
  );
  const model = describeProviderConnections(known());
  actions.follow(model);
  const row = model.rows![1]!;
  actions.askRemove(row);
  expect(views.at(-1)?.question).toEqual({
    id: ID_2,
    label: "Home",
    kind: "codex",
    kindName: "Codex",
    needsModel: true,
    action: "remove",
  });
  actions.cancel();
  expect(views.at(-1)?.question).toBeUndefined();
  await expect(actions.confirm()).resolves.toBe(false);
  expect(fake.calls).toEqual([]);
  // A row that the model no longer lists opens no question.
  actions.askRemove({ ...row, id: "0192f0a0-7b3c-7d4e-8f50-000000000999" });
  expect(views.at(-1)?.question).toBeUndefined();
  actions.askRemove(row);
  const removed = actions.confirm();
  expect(views.at(-1)).toMatchObject({ running: true, question: undefined });
  await expect(actions.confirm()).resolves.toBe(false);
  expect(fake.calls).toEqual([`remove ${ID_2}`]);
  fake.pending[0]?.resolve({ outcome: "ok" });
  await expect(removed).resolves.toBe(true);
  expect(views.at(-1)?.message).toContain("permissions that named it");
  // A refusal resolves to false, so the focus stays.
  actions.askRemove(model.rows![0]!);
  const conflict = actions.confirm();
  fake.pending[1]?.resolve({
    outcome: "refused",
    reason: "conflict",
    retryAfterMs: null,
  });
  await expect(conflict).resolves.toBe(false);
  expect(views.at(-1)?.message).toContain("removed already");
});

test("the question ends when its connection leaves the list, and a sign-out drops the question, the field, and an answer that comes after it", async () => {
  const fake = fakeBridge();
  const views: ProviderConnectionActionsView[] = [];
  const actions = createProviderConnectionActions(fake.bridge, (view) =>
    views.push(view),
  );
  const model = describeProviderConnections(known());
  actions.follow(model);
  actions.askRemove(model.rows![0]!);
  actions.follow(
    describeProviderConnections(
      known({ connections: [item(ID_2, "Home", { kind: "codex" })] }),
    ),
  );
  expect(views.at(-1)?.question).toBeUndefined();
  actions.editLabel("Work");
  const pending = actions.register();
  actions.follow(
    describeProviderConnections(
      known({ status: "signed_out", connections: [] }),
    ),
  );
  expect(views.at(-1)?.draftLabel).toBe("");
  fake.pending[0]?.resolve({ outcome: "ok" });
  await pending;
  await settle();
  expect(views.at(-1)).toMatchObject({ running: false, message: undefined });
});

test("a question ends when what its connection is called changes, so that a later confirmation sends nothing, and only the new label asks again", async () => {
  const twins = [
    item(ID_1, "Work"),
    item(ID_2, "Work"),
    item(ID_3, "Work", { status: "not_checked", model: "claude-opus-5-5" }),
  ];
  const before = describeProviderConnections(known({ connections: twins }));
  const after = describeProviderConnections(
    known({ connections: twins.slice(1) }),
  );
  for (const ask of ["askRemove", "askRemoveKey"] as const) {
    const fake = fakeBridge();
    const views: ProviderConnectionActionsView[] = [];
    const actions = createProviderConnectionActions(fake.bridge, (view) =>
      views.push(view),
    );
    actions.follow(before);
    actions[ask](before.rows![2]!);
    expect(views.at(-1)?.question, ask).toMatchObject({
      id: ID_3,
      label: "Work (Claude) (3)",
      kindName: null,
    });
    // A change that moves no number keeps the question.
    actions.follow(
      describeProviderConnections(
        known({
          connections: twins.map((twin) => ({ ...twin, status: "unknown" })),
        }),
      ),
    );
    expect(views.at(-1)?.question?.label, ask).toBe("Work (Claude) (3)");
    // Without the oldest one, it is "(2)", which another one was before.
    actions.follow(after);
    expect(views.at(-1)?.question, ask).toBeUndefined();
    await expect(actions.confirm()).resolves.toBe(false);
    // A button of an earlier render asks nothing.
    actions[ask](before.rows![2]!);
    expect(views.at(-1)?.question, ask).toBeUndefined();
    expect(fake.calls, ask).toEqual([]);
    actions[ask](after.rows![1]!);
    expect(views.at(-1)?.question?.label, ask).toBe("Work (Claude) (2)");
    void actions.confirm();
    expect(fake.calls, ask).toEqual([
      `${ask === "askRemove" ? "remove" : "removeKey"} ${ID_3}`,
    ]);
  }
});

// ---- API keys (#33) ---------------------------------------------------------

/** An obvious fake key; once sent, no view of the section may hold it. */
const SENTINEL_KEY = "FAKE-PROVIDER-KEY-SENTINEL-0123456789";

test("a key is trimmed and checked as the main process checks it, and a problem never names the key", () => {
  expect(providerKeyToSend(`  ${SENTINEL_KEY}\n`)).toBe(SENTINEL_KEY);
  expect(providerKeyPrompt(SENTINEL_KEY)).toBeUndefined();
  expect(
    providerKeyPrompt("k".repeat(MAX_PROVIDER_KEY_LENGTH)),
  ).toBeUndefined();
  expect(providerKeyPrompt("")).toBe(PROVIDER_CONNECTION_MESSAGES.keyMissing);
  expect(providerKeyPrompt("k".repeat(MAX_PROVIDER_KEY_LENGTH + 1))).toBe(
    PROVIDER_CONNECTION_MESSAGES.keyTooLong,
  );
  for (const key of [
    `${SENTINEL_KEY} x`,
    `${SENTINEL_KEY}\tx`,
    `${SENTINEL_KEY}\u0000`,
    `${SENTINEL_KEY}\u00a0x`,
    `${SENTINEL_KEY}\u200b`,
    `${SENTINEL_KEY}\ud800`,
  ]) {
    expect(providerKeyPrompt(key), JSON.stringify(key)).toBe(
      PROVIDER_CONNECTION_MESSAGES.keyUnsafe,
    );
  }
  for (const message of [
    PROVIDER_CONNECTION_MESSAGES.keyMissing,
    PROVIDER_CONNECTION_MESSAGES.keyTooLong,
    PROVIDER_CONNECTION_MESSAGES.keyUnsafe,
  ]) {
    expect(message).not.toContain(SENTINEL_KEY);
  }
});

test("every answer of storing and removing a key has its own sentence, and none holds a key", () => {
  expect(Object.keys(SAVE_PROVIDER_KEY_REFUSAL_MESSAGES).sort()).toEqual(
    [...SAVE_PROVIDER_KEY_REFUSALS].sort(),
  );
  expect(Object.keys(REMOVE_PROVIDER_KEY_REFUSAL_MESSAGES).sort()).toEqual(
    [...REMOVE_PROVIDER_KEY_REFUSALS].sort(),
  );
  expect(describeSaveProviderKey({ outcome: "ok" })).toBe(
    "The API key was stored on this device.",
  );
  expect(describeRemoveProviderKey({ outcome: "ok" })).toBe(
    "The API key was deleted from this device.",
  );
  for (const reason of SAVE_PROVIDER_KEY_REFUSALS) {
    expect(
      describeSaveProviderKey({
        outcome: "refused",
        reason,
        retryAfterMs: null,
      }),
    ).toBe(
      `The API key was not stored. ${SAVE_PROVIDER_KEY_REFUSAL_MESSAGES[reason]}`,
    );
  }
  expect(
    describeSaveProviderKey({
      outcome: "refused",
      reason: "protection_unavailable",
      retryAfterMs: null,
    }),
  ).toContain("secret service");
  for (const reason of REMOVE_PROVIDER_KEY_REFUSALS) {
    expect(
      describeRemoveProviderKey({
        outcome: "refused",
        reason,
        retryAfterMs: null,
      }),
    ).toContain(REMOVE_PROVIDER_KEY_REFUSAL_MESSAGES[reason]);
  }
  for (const describe of [describeSaveProviderKey, describeRemoveProviderKey]) {
    expect(
      describe({ outcome: "refused", reason: "busy", retryAfterMs: null }),
    ).toContain(
      "Another change of the AI provider connections or their API keys is still running.",
    );
  }
});

test("the key form opens empty for a listed connection, sends the trimmed key once, and is cleared as it is sent; ok closes it", async () => {
  const fake = fakeBridge();
  const views: ProviderConnectionActionsView[] = [];
  const actions = createProviderConnectionActions(fake.bridge, (view) =>
    views.push(view),
  );
  const model = describeProviderConnections(known());
  actions.follow(model);
  const row = model.rows![0]!;

  // Typing without an open form keeps nothing.
  actions.editKey(SENTINEL_KEY);
  expect(views).toEqual([]);
  // A row that the model does not list opens nothing.
  actions.askKey({ ...row, id: "0192f0a0-7b3c-7d4e-8f50-000000000999" });
  expect(views).toEqual([]);

  actions.askKey(row);
  expect(views.at(-1)).toMatchObject({
    keyFor: { id: ID_1, label: "Work", kindName: "Claude", needsModel: true },
    draftKey: "",
    keyProblem: undefined,
    // No model is chosen for the person.
    draftModel: "",
    modelProblem: undefined,
  });
  actions.editKey(`  ${SENTINEL_KEY}  `);
  expect(views.at(-1)?.draftKey).toBe(`  ${SENTINEL_KEY}  `);
  actions.editModel("claude-haiku-5-5");
  expect(views.at(-1)?.draftModel).toBe("claude-haiku-5-5");
  const sentAt = views.length;
  const pending = actions.saveKey();
  // The field is empty before the main process answers.
  expect(views.at(-1)).toMatchObject({ draftKey: "", running: true });
  expect(fake.calls).toEqual([
    `saveKey ${ID_1} ${SENTINEL_KEY} claude-haiku-5-5`,
  ]);
  // While it runs, nothing else starts and nothing is sent again.
  await actions.saveKey();
  actions.askKey(model.rows![1]!);
  expect(fake.calls).toHaveLength(1);
  fake.pending[0]?.resolve({ outcome: "ok" });
  await pending;
  expect(views.at(-1)).toEqual({
    ...IDLE_PROVIDER_CONNECTION_ACTIONS,
    message: "The API key was stored on this device.",
  });
  // From the send on, no view holds the key.
  expect(JSON.stringify(views.slice(sentAt))).not.toContain(SENTINEL_KEY);
});

test("a key with a problem is not sent and its field is cleared; a refusal keeps the form open and empty; cancel empties it", async () => {
  const fake = fakeBridge();
  const views: ProviderConnectionActionsView[] = [];
  const actions = createProviderConnectionActions(fake.bridge, (view) =>
    views.push(view),
  );
  const model = describeProviderConnections(known());
  actions.follow(model);
  const row = model.rows![1]!;
  actions.askKey(row);
  await actions.saveKey();
  expect(views.at(-1)?.keyProblem).toBe(
    PROVIDER_CONNECTION_MESSAGES.keyMissing,
  );
  actions.editKey(`${SENTINEL_KEY} more`);
  expect(views.at(-1)?.keyProblem).toBeUndefined();
  const before = views.length;
  await actions.saveKey();
  expect(views.at(-1)).toMatchObject({
    draftKey: "",
    keyProblem: PROVIDER_CONNECTION_MESSAGES.keyUnsafe,
    keyFor: { id: ID_2 },
  });
  expect(fake.calls).toEqual([]);
  expect(JSON.stringify(views.slice(before))).not.toContain(SENTINEL_KEY);

  actions.editKey(SENTINEL_KEY);
  // A Codex connection needs a model of its own list; a Claude model is a
  // problem like any other value it does not offer, and nothing is sent.
  actions.editModel("claude-opus-5-5");
  await actions.saveKey();
  expect(views.at(-1)?.modelProblem).toBe(
    PROVIDER_CONNECTION_MESSAGES.modelMissing,
  );
  expect(fake.calls).toEqual([]);

  actions.editKey(SENTINEL_KEY);
  actions.editModel("gpt-6.1-terra");
  const refused = actions.saveKey();
  expect(fake.calls).toEqual([`saveKey ${ID_2} ${SENTINEL_KEY} gpt-6.1-terra`]);
  fake.pending[0]?.resolve({
    outcome: "refused",
    reason: "protection_unavailable",
    retryAfterMs: null,
  });
  await refused;
  expect(views.at(-1)).toMatchObject({
    running: false,
    draftKey: "",
    keyFor: { id: ID_2 },
  });
  expect(views.at(-1)?.message).toContain("cannot protect it");

  actions.editKey(SENTINEL_KEY);
  const thrown = actions.saveKey();
  fake.pending[1]?.reject(new Error("refused by the contract"));
  await thrown;
  expect(views.at(-1)?.message).toBe(
    `The API key was not stored. ${PROVIDER_CONNECTION_NOT_SENT}`,
  );
  expect(views.at(-1)?.draftKey).toBe("");

  actions.editKey(SENTINEL_KEY);
  actions.cancelKey();
  expect(views.at(-1)).toMatchObject({
    keyFor: undefined,
    draftKey: "",
    keyProblem: undefined,
  });
});

test("removing a key asks first and sends the listed ID once; the focus stays", async () => {
  const fake = fakeBridge();
  const views: ProviderConnectionActionsView[] = [];
  const actions = createProviderConnectionActions(fake.bridge, (view) =>
    views.push(view),
  );
  const model = describeProviderConnections(
    known({ connections: [item(ID_1, "Work", { status: "not_checked" })] }),
  );
  actions.follow(model);
  actions.askRemoveKey(model.rows![0]!);
  expect(views.at(-1)?.question).toEqual({
    id: ID_1,
    label: "Work",
    kind: "claude",
    kindName: "Claude",
    needsModel: true,
    action: "removeKey",
  });
  actions.cancel();
  expect(fake.calls).toEqual([]);
  actions.askRemoveKey(model.rows![0]!);
  const removing = actions.confirm();
  expect(fake.calls).toEqual([`removeKey ${ID_1}`]);
  fake.pending[0]?.resolve({ outcome: "ok" });
  await expect(removing).resolves.toBe(false);
  expect(views.at(-1)?.message).toBe(
    "The API key was deleted from this device.",
  );
});

test("a sign-out or a connection that leaves the list closes the key form and drops the typed key", () => {
  const fake = fakeBridge();
  const views: ProviderConnectionActionsView[] = [];
  const actions = createProviderConnectionActions(fake.bridge, (view) =>
    views.push(view),
  );
  const model = describeProviderConnections(known());
  actions.follow(model);
  actions.askKey(model.rows![0]!);
  actions.editKey(SENTINEL_KEY);
  actions.follow(
    describeProviderConnections(
      known({ connections: [item(ID_2, "Home", { kind: "codex" })] }),
    ),
  );
  expect(views.at(-1)).toMatchObject({ keyFor: undefined, draftKey: "" });

  actions.follow(model);
  actions.askKey(model.rows![1]!);
  actions.editKey(SENTINEL_KEY);
  actions.follow(
    describeProviderConnections(
      known({ status: "signed_out", connections: [] }),
    ),
  );
  expect(views.at(-1)).toMatchObject({ keyFor: undefined, draftKey: "" });
  expect(JSON.stringify(views.at(-1))).not.toContain(SENTINEL_KEY);
  expect(fake.calls).toEqual([]);
});

test("the key form and the model form keep what was entered when the number of their connection changes", () => {
  const twins = [
    item(ID_1, "Work"),
    item(ID_2, "Work", { status: "not_checked", model: "claude-opus-5-5" }),
  ];
  const before = describeProviderConnections(known({ connections: twins }));
  const after = describeProviderConnections(
    known({ connections: twins.slice(1) }),
  );
  const views: ProviderConnectionActionsView[] = [];
  const actions = createProviderConnectionActions(fakeBridge().bridge, (view) =>
    views.push(view),
  );
  actions.follow(before);
  actions.askKey(before.rows![1]!);
  actions.editKey(SENTINEL_KEY);
  actions.follow(after);
  expect(views.at(-1)?.keyFor?.id).toBe(ID_2);
  expect(views.at(-1)?.draftKey).toBe(SENTINEL_KEY);
  actions.follow(before);
  actions.askModel(before.rows![1]!);
  actions.editModel("claude-haiku-5-5");
  actions.follow(after);
  expect(views.at(-1)?.modelFor?.id).toBe(ID_2);
  expect(views.at(-1)?.draftModel).toBe("claude-haiku-5-5");
});

test("opening the key form of another connection never carries over what was typed", () => {
  const fake = fakeBridge();
  const views: ProviderConnectionActionsView[] = [];
  const actions = createProviderConnectionActions(fake.bridge, (view) =>
    views.push(view),
  );
  const model = describeProviderConnections(known());
  actions.follow(model);
  actions.askKey(model.rows![0]!);
  actions.editKey(SENTINEL_KEY);
  actions.askKey(model.rows![1]!);
  expect(views.at(-1)).toMatchObject({
    keyFor: { id: ID_2 },
    draftKey: "",
    keyProblem: undefined,
  });
  // Opening the same connection's form again starts empty too.
  actions.editKey(SENTINEL_KEY);
  actions.askKey(model.rows![1]!);
  expect(views.at(-1)?.draftKey).toBe("");
  expect(fake.calls).toEqual([]);
});

// ---- The model of a connection, of its own kind (#30, #31) ---------------

test("a connection of each kind offers exactly its own models, in order, and no model of the other kind", () => {
  // The crux in the renderer: each kind's select is built from its own list.
  expect(modelsOffered("claude")).toBe(CLAUDE_MODELS_OFFERED);
  expect(modelsOffered("codex")).toBe(CODEX_MODELS_OFFERED);
  expect(modelsOffered("claude")).toHaveLength(6);
  expect(modelsOffered("codex")).toHaveLength(4);
  for (const kind of ["claude", "codex"] as const) {
    expect(kindNeedsModel(kind)).toBe(true);
  }
  for (const offered of CLAUDE_MODELS_OFFERED) {
    expect(providerModelName("claude", offered.id)).toBe(offered.name);
    expect(providerModelName("codex", offered.id), offered.id).toBeUndefined();
    expect(
      modelsOffered("codex").some((other) => other.id === offered.id),
      offered.id,
    ).toBe(false);
  }
  for (const offered of CODEX_MODELS_OFFERED) {
    expect(providerModelName("codex", offered.id)).toBe(offered.name);
    expect(providerModelName("claude", offered.id), offered.id).toBeUndefined();
    expect(
      modelsOffered("claude").some((other) => other.id === offered.id),
      offered.id,
    ).toBe(false);
  }
});

test("no property of Object's prototype answers for a kind: it offers no model and needs none", () => {
  // The lists are held in a `Map`, as the main process holds its own in
  // its models module, so that a value that is not a kind finds nothing
  // rather than a property of `Object`'s prototype. The contract's
  // schema lets only the two kinds through, so nothing here is reachable
  // today; the cast stands for the value that only a bug could pass.
  for (const name of [
    "toString",
    "constructor",
    "__proto__",
    "hasOwnProperty",
  ]) {
    const kind = name as ProviderKindView;
    expect(modelsOffered(kind), name).toEqual([]);
    expect(kindNeedsModel(kind), name).toBe(false);
    expect(providerModelName(kind, "claude-opus-5-5"), name).toBeUndefined();
    expect(providerModelName(kind, "gpt-6.2-sol"), name).toBeUndefined();
    expect(providerModelPrompt(kind, "claude-opus-5-5"), name).toBe(
      PROVIDER_CONNECTION_MESSAGES.modelMissing,
    );
  }
});

test("a connection shows the model of its own kind, offers to change it once its key is stored, and asks for one without it", () => {
  const model = describeProviderConnections(
    known({
      connections: [
        item(ID_1, "Work", { status: "not_checked", model: "claude-opus-5-5" }),
        item(ID_2, "Home", { status: "model_missing" }),
        item("0192f0a0-7b3c-7d4e-8f50-000000000103", "Codex", {
          kind: "codex",
          status: "not_checked",
          model: "gpt-6.2-sol",
        }),
        item("0192f0a0-7b3c-7d4e-8f50-000000000104", "New", {}),
        // A model of the other kind is no model of this connection: the
        // person is asked to choose one of its own.
        item("0192f0a0-7b3c-7d4e-8f50-000000000105", "Crossed", {
          kind: "codex",
          status: "not_checked",
          model: "claude-opus-5-5",
        }),
        item("0192f0a0-7b3c-7d4e-8f50-000000000106", "Crossed too", {
          status: "not_checked",
          model: "gpt-6.2-sol",
        }),
      ],
    }),
  );
  expect(
    model.rows?.map((row) => [
      row.statusName,
      row.keyAction,
      row.keyMayExist,
      row.needsModel,
      row.model,
      row.modelName,
      row.modelAction,
    ]),
  ).toEqual([
    [
      "Not checked",
      "replace",
      true,
      true,
      "claude-opus-5-5",
      "Claude Opus 5.5",
      "change",
    ],
    ["No model chosen", "replace", true, true, null, "None chosen", "choose"],
    [
      "Not checked",
      "replace",
      true,
      true,
      "gpt-6.2-sol",
      "GPT-6.2 Sol",
      "change",
    ],
    ["No API key", "enter", false, true, null, "None chosen", null],
    ["Not checked", "replace", true, true, null, "None chosen", "change"],
    ["Not checked", "replace", true, true, null, "None chosen", "change"],
  ]);
  expect(PROVIDER_CONNECTION_STATUS_TEXTS.model_missing.text).toContain(
    "no model is chosen",
  );
  // A model that the renderer does not know, and a model of the other kind,
  // are never shown by their ID.
  const strange = describeProviderConnections(
    known({
      connections: [
        item(ID_1, "Work", {
          status: "not_checked",
          model: "claude-unknown" as "claude-opus-5-5",
        }),
        item(ID_2, "Codex", {
          kind: "codex",
          status: "not_checked",
          model: "gpt-unknown" as "gpt-6.2-sol",
        }),
      ],
    }),
  );
  expect(strange.rows?.map((row) => row.modelName)).toEqual([
    "None chosen",
    "None chosen",
  ]);
});

test("a model is checked against its own kind's closed list before it is sent, and every answer of changing it has its own sentence", () => {
  expect(providerModelName("claude", "claude-sonnet-5-5")).toBe(
    "Claude Sonnet 5.5",
  );
  expect(providerModelName("claude", "claude-opus-4-8")).toBeUndefined();
  expect(providerModelName("codex", "gpt-6.3-astra")).toBe("GPT-6.3 Astra");
  expect(providerModelName("codex", "gpt-6.4-nova")).toBeUndefined();
  for (const model of CLAUDE_MODEL_VIEWS) {
    expect(providerModelPrompt("claude", model)).toBeUndefined();
    // A Claude model is not a Codex connection's to send.
    expect(providerModelPrompt("codex", model), model).toBe(
      PROVIDER_CONNECTION_MESSAGES.modelMissing,
    );
  }
  for (const model of CODEX_MODEL_VIEWS) {
    expect(providerModelPrompt("codex", model)).toBeUndefined();
    expect(providerModelPrompt("claude", model), model).toBe(
      PROVIDER_CONNECTION_MESSAGES.modelMissing,
    );
  }
  for (const model of [
    "",
    "claude-opus-4-8",
    "Claude Opus 5.5",
    "x",
    "gpt-5",
  ]) {
    for (const kind of ["claude", "codex"] as const) {
      expect(providerModelPrompt(kind, model), `${kind} ${model}`).toBe(
        PROVIDER_CONNECTION_MESSAGES.modelMissing,
      );
    }
  }
  expect(describeSetProviderModel({ outcome: "ok" })).toBe(
    "The model was stored on this device.",
  );
  for (const reason of SET_PROVIDER_MODEL_REFUSALS) {
    expect(
      describeSetProviderModel({
        outcome: "refused",
        reason,
        retryAfterMs: null,
      }),
    ).toBe(
      `The model was not stored. ${SET_PROVIDER_MODEL_REFUSAL_MESSAGES[reason]}`,
    );
  }
  expect(SAVE_PROVIDER_KEY_REFUSAL_MESSAGES.invalid_model).toContain(
    "Choose one of the models",
  );
});

test("a Claude key is never sent without a model: the person chooses one, nothing is chosen for them, and an earlier choice is kept", async () => {
  const fake = fakeBridge();
  const views: ProviderConnectionActionsView[] = [];
  const actions = createProviderConnectionActions(fake.bridge, (view) =>
    views.push(view),
  );
  const model = describeProviderConnections(
    known({
      connections: [
        item(ID_1, "Work"),
        item(ID_2, "Home", { status: "not_checked", model: "claude-opus-5-5" }),
      ],
    }),
  );
  actions.follow(model);
  actions.askKey(model.rows![0]!);
  actions.editKey(SENTINEL_KEY);
  await actions.saveKey();
  expect(views.at(-1)).toMatchObject({
    draftKey: "",
    keyProblem: undefined,
    modelProblem: PROVIDER_CONNECTION_MESSAGES.modelMissing,
    keyFor: { id: ID_1 },
  });
  // A value outside the list is not sent either.
  actions.editModel("claude-opus-4-8");
  expect(views.at(-1)?.modelProblem).toBeUndefined();
  actions.editKey(SENTINEL_KEY);
  await actions.saveKey();
  expect(views.at(-1)?.modelProblem).toBe(
    PROVIDER_CONNECTION_MESSAGES.modelMissing,
  );
  expect(fake.calls).toEqual([]);

  // Replacing the key of a connection with a model keeps its model chosen.
  actions.askKey(model.rows![1]!);
  expect(views.at(-1)).toMatchObject({
    keyFor: { id: ID_2 },
    draftModel: "claude-opus-5-5",
    draftKey: "",
  });
  actions.editKey(SENTINEL_KEY);
  const pending = actions.saveKey();
  expect(fake.calls).toEqual([
    `saveKey ${ID_2} ${SENTINEL_KEY} claude-opus-5-5`,
  ]);
  fake.pending[0]?.resolve({ outcome: "ok" });
  await pending;
  expect(views.at(-1)).toEqual({
    ...IDLE_PROVIDER_CONNECTION_ACTIONS,
    message: "The API key was stored on this device.",
  });
});

test("the model form changes the model of a stored key without the key, once, and closes on ok", async () => {
  const fake = fakeBridge();
  const views: ProviderConnectionActionsView[] = [];
  const actions = createProviderConnectionActions(fake.bridge, (view) =>
    views.push(view),
  );
  const model = describeProviderConnections(
    known({
      connections: [
        item(ID_1, "Work", { status: "not_checked", model: "claude-opus-5-5" }),
        item(ID_2, "Home", { status: "model_missing" }),
        item("0192f0a0-7b3c-7d4e-8f50-000000000103", "Codex", {
          kind: "codex",
          status: "credential_missing",
        }),
        item("0192f0a0-7b3c-7d4e-8f50-000000000104", "New", {}),
      ],
    }),
  );
  actions.follow(model);
  // No model form for a row without a model action.
  actions.askModel(model.rows![2]!);
  actions.askModel(model.rows![3]!);
  expect(views).toEqual([]);

  // A key form open before is closed, and its key dropped.
  actions.askKey(model.rows![0]!);
  actions.editKey(SENTINEL_KEY);
  actions.askModel(model.rows![1]!);
  expect(views.at(-1)).toMatchObject({
    keyFor: undefined,
    draftKey: "",
    modelFor: { id: ID_2, label: "Home", needsModel: true },
    draftModel: "",
    modelProblem: undefined,
  });
  await actions.saveModel();
  expect(views.at(-1)?.modelProblem).toBe(
    PROVIDER_CONNECTION_MESSAGES.modelMissing,
  );
  expect(fake.calls).toEqual([]);

  actions.editModel("claude-sonnet-5-5");
  const refused = actions.saveModel();
  expect(views.at(-1)).toMatchObject({ running: true });
  // While it runs, nothing else is sent.
  await actions.saveModel();
  expect(fake.calls).toEqual([`setModel ${ID_2} claude-sonnet-5-5`]);
  fake.pending[0]?.resolve({
    outcome: "refused",
    reason: "credential_missing",
    retryAfterMs: null,
  });
  await refused;
  expect(views.at(-1)).toMatchObject({
    running: false,
    modelFor: { id: ID_2 },
    draftModel: "claude-sonnet-5-5",
  });
  expect(views.at(-1)?.message).toBe(
    `The model was not stored. ${SET_PROVIDER_MODEL_REFUSAL_MESSAGES.credential_missing}`,
  );

  const done = actions.saveModel();
  fake.pending[1]?.resolve({ outcome: "ok" });
  await done;
  expect(views.at(-1)).toEqual({
    ...IDLE_PROVIDER_CONNECTION_ACTIONS,
    message: "The model was stored on this device.",
  });

  // The model form of a ready connection starts with its model.
  actions.askModel(model.rows![0]!);
  expect(views.at(-1)?.draftModel).toBe("claude-opus-5-5");
  actions.cancelModel();
  expect(views.at(-1)).toMatchObject({ modelFor: undefined, draftModel: "" });
  expect(fake.calls).toHaveLength(2);
  // No view of the model form ever held the key typed before it opened.
  const opened = views.findIndex((view) => view.modelFor !== undefined);
  expect(JSON.stringify(views.slice(opened))).not.toContain(SENTINEL_KEY);
});

test("the model form closes when its connection leaves the list, loses its key, or the device signs out", () => {
  const fake = fakeBridge();
  const views: ProviderConnectionActionsView[] = [];
  const actions = createProviderConnectionActions(fake.bridge, (view) =>
    views.push(view),
  );
  const ready = describeProviderConnections(
    known({
      connections: [
        item(ID_1, "Work", { status: "not_checked", model: "claude-opus-5-5" }),
      ],
    }),
  );
  actions.follow(ready);
  actions.askModel(ready.rows![0]!);
  expect(views.at(-1)?.modelFor?.id).toBe(ID_1);
  // The key was removed elsewhere: no model to change.
  actions.follow(
    describeProviderConnections(known({ connections: [item(ID_1, "Work")] })),
  );
  expect(views.at(-1)).toMatchObject({ modelFor: undefined, draftModel: "" });

  actions.follow(ready);
  actions.askModel(ready.rows![0]!);
  actions.follow(describeProviderConnections(known({ connections: [] })));
  expect(views.at(-1)?.modelFor).toBeUndefined();

  actions.follow(ready);
  actions.askModel(ready.rows![0]!);
  actions.follow(
    describeProviderConnections(
      known({ status: "signed_out", connections: [] }),
    ),
  );
  expect(views.at(-1)).toMatchObject({ modelFor: undefined, draftModel: "" });
  expect(fake.calls).toEqual([]);
});

test("the model form stays open with the chosen model while the status is unknown, and the model can be stored then", async () => {
  const fake = fakeBridge();
  const views: ProviderConnectionActionsView[] = [];
  const actions = createProviderConnectionActions(fake.bridge, (view) =>
    views.push(view),
  );
  const listed = (status: "not_checked" | "unknown" | "credential_missing") =>
    describeProviderConnections(
      known({
        connections: [item(ID_1, "Work", { status, model: "claude-opus-5-5" })],
      }),
    );
  const ready = listed("not_checked");
  actions.follow(ready);
  actions.askModel(ready.rows![0]!);
  actions.editModel("claude-sonnet-5-5");
  const open = views.at(-1);
  expect(open).toMatchObject({
    modelFor: { id: ID_1 },
    draftModel: "claude-sonnet-5-5",
  });

  // The device goes offline, comes back, and goes offline again.
  for (const next of [listed("unknown"), ready, listed("unknown")]) {
    actions.follow(next);
    expect(views.at(-1)).toEqual(open);
  }
  const saved = actions.saveModel();
  expect(fake.calls).toEqual([`setModel ${ID_1} claude-sonnet-5-5`]);
  fake.pending[0]?.resolve({ outcome: "ok" });
  await saved;
  expect(views.at(-1)?.modelFor).toBeUndefined();

  // Without a stored key, the form ends, also after the status was unknown.
  actions.follow(ready);
  actions.askModel(ready.rows![0]!);
  actions.follow(listed("unknown"));
  actions.follow(listed("credential_missing"));
  expect(views.at(-1)).toMatchObject({ modelFor: undefined, draftModel: "" });
});

test("the model form closes once its connection's key was removed while the status is unknown, and stays when the removal is refused or is another connection's", async () => {
  const fake = fakeBridge();
  const views: ProviderConnectionActionsView[] = [];
  const actions = createProviderConnectionActions(fake.bridge, (view) =>
    views.push(view),
  );
  const listed = (status: "not_checked" | "unknown") =>
    describeProviderConnections(
      known({
        connections: [ID_1, ID_2].map((id) =>
          item(id, "Work", { status, model: "claude-opus-5-5" }),
        ),
      }),
    );
  actions.follow(listed("not_checked"));
  actions.askModel(listed("not_checked").rows![0]!);
  const offline = listed("unknown");
  actions.follow(offline);

  const [own, other] = offline.rows!;
  const removals = [
    [own, { outcome: "refused", reason: "busy" }, ID_1],
    [other, { outcome: "ok" }, ID_1],
    // No state follows: the status stays unknown while the device is offline.
    [own, { outcome: "ok" }, undefined],
  ] as const;
  for (const [index, [row, answer, open]] of removals.entries()) {
    actions.askRemoveKey(row!);
    const removed = actions.confirm();
    fake.pending[index]?.resolve(answer);
    await removed;
    expect(views.at(-1)?.modelFor?.id).toBe(open);
  }
  expect(fake.calls).toEqual([ID_1, ID_2, ID_1].map((id) => `removeKey ${id}`));
  expect(views.at(-1)).toMatchObject({
    draftModel: "",
    message: describeRemoveProviderKey({ outcome: "ok" }),
  });
});

// ---- The check of a key against its provider (#32) -------------------------

const CHECKED_AT = "2026-12-22T10:00:00.000Z";

test("every status names what to do about it, and only a checked connection offers a check and shows when it was checked", () => {
  // Every status of the contract has a text, and no two share a name.
  const names = PROVIDER_CONNECTION_STATUSES.map(
    (status) => PROVIDER_CONNECTION_STATUS_TEXTS[status].name,
  );
  expect(new Set(names).size).toBe(PROVIDER_CONNECTION_STATUSES.length);
  for (const status of PROVIDER_CONNECTION_STATUSES) {
    const texts = PROVIDER_CONNECTION_STATUS_TEXTS[status];
    expect(texts.name, status).not.toBe("");
    // An actionable sentence, and never a path, a key, or a provider's text.
    expect(texts.text, status).toMatch(/\.$/u);
    expect(texts.text, status).not.toMatch(/[/\\]|sk-ant|x-api-key|\b4\d\d\b/u);
  }

  // A check is offered only where there is something to send, and the time
  // is shown only for a status that a check decided.
  const model = describeProviderConnections(
    known({
      connections: PROVIDER_CONNECTION_STATUSES.map((status, index) =>
        item(`0192f0a0-7b3c-7d4e-8f50-00000000020${String(index)}`, status, {
          status,
          model: "claude-opus-5-5",
          checkedAt: CHECKED_AT,
        }),
      ),
    }),
  );
  expect(
    model.rows?.map((row) => [row.status, row.mayCheck, row.checkedAt]),
  ).toEqual([
    // No key to send, and no model to send it with.
    ["credential_missing", false, null],
    ["model_missing", false, null],
    ["not_checked", true, null],
    ["accepted", true, CHECKED_AT],
    ["key_refused", true, CHECKED_AT],
    ["billing_problem", true, CHECKED_AT],
    ["model_refused", true, CHECKED_AT],
    ["check_failed", true, CHECKED_AT],
    // Nothing is claimed while the connection is unknown.
    ["unknown", false, null],
  ]);
});

test("the sentence after a check says what the provider answered, or why nothing was sent, and never a key or a provider's text", () => {
  for (const verdict of PROVIDER_CHECK_VERDICT_VIEWS) {
    const sentence = describeCheckProviderConnection({
      outcome: "ok",
      verdict,
    });
    expect(sentence, verdict).toBe(
      verdict === "failed"
        ? "The check could not be completed, so it says nothing about the key. Try again."
        : `The connection was checked. ${PROVIDER_CHECK_VERDICT_MESSAGES[verdict]}`,
    );
  }
  for (const reason of CHECK_PROVIDER_CONNECTION_REFUSALS) {
    const sentence = describeCheckProviderConnection({
      outcome: "refused",
      reason,
      retryAfterMs: null,
    });
    expect(sentence, reason).toBe(
      `The connection was not checked. ${CHECK_PROVIDER_CONNECTION_REFUSAL_MESSAGES[reason]}`,
    );
  }
  const every = [
    ...Object.values(PROVIDER_CHECK_VERDICT_MESSAGES),
    ...Object.values(CHECK_PROVIDER_CONNECTION_REFUSAL_MESSAGES),
  ];
  for (const message of every) {
    expect(message).toMatch(/\.$/u);
    expect(message).not.toMatch(/[/\\]|sk-ant|x-api-key|\b4\d\d\b/u);
  }
});

test("a check sends the listed connection's ID alone, once, and keeps the verdict's sentence", async () => {
  const fake = fakeBridge();
  const views: ProviderConnectionActionsView[] = [];
  const actions = createProviderConnectionActions(fake.bridge, (view) =>
    views.push(view),
  );
  const model = describeProviderConnections(
    known({
      connections: [
        item(ID_1, "Work", { status: "not_checked", model: "claude-opus-5-5" }),
        item(ID_2, "Home", { status: "credential_missing" }),
      ],
    }),
  );
  actions.follow(model);

  // A connection with nothing to send is not checked at all.
  await actions.check(model.rows![1]!);
  expect(fake.calls).toEqual([]);

  const checking = actions.check(model.rows![0]!);
  expect(fake.calls).toEqual([`check ${ID_1}`]);
  expect(views.at(-1)?.running).toBe(true);
  // A second check while one runs sends nothing.
  await actions.check(model.rows![0]!);
  expect(fake.calls).toHaveLength(1);
  fake.pending[0]?.resolve({ outcome: "ok", verdict: "key_refused" });
  await checking;
  expect(views.at(-1)).toEqual({
    ...IDLE_PROVIDER_CONNECTION_ACTIONS,
    message: `The connection was checked. ${PROVIDER_CHECK_VERDICT_MESSAGES.key_refused}`,
  });

  // A refusal says why, and a call that failed on its way says so.
  const refused = actions.check(model.rows![0]!);
  fake.pending[1]?.resolve({
    outcome: "refused",
    reason: "busy",
    retryAfterMs: null,
  });
  await refused;
  expect(views.at(-1)?.message).toBe(
    `The connection was not checked. ${CHECK_PROVIDER_CONNECTION_REFUSAL_MESSAGES.busy}`,
  );
  const broken = actions.check(model.rows![0]!);
  fake.pending[2]?.reject(new Error("the bridge is gone"));
  await broken;
  expect(views.at(-1)?.message).toBe(
    `${"The connection was not checked."} ${PROVIDER_CONNECTION_NOT_SENT}`,
  );

  // A connection that left the list is not checked.
  actions.follow(describeProviderConnections(known({ connections: [] })));
  await actions.check(model.rows![0]!);
  expect(fake.calls).toHaveLength(3);
});

// ---- Leaving the Account screen while an action runs ------------------------

const DEVICE = "0192f0a0-7b3c-7d4e-8f50-000000000201";
const OTHER_DEVICE = "0192f0a0-7b3c-7d4e-8f50-000000000202";

/** The account status that names `deviceId` as signed in, or none. */
function account(deviceId: string | null): AccountView {
  return {
    kind: "known",
    status: {
      account:
        deviceId === null
          ? { kind: "hidden" }
          : { kind: "signed_in", deviceId, login: "octo", displayName: "Octo" },
    },
  } as AccountView;
}

/** The connections of the section, with a stored key and a model each. */
const KEYED = describeProviderConnections(
  known({
    connections: [
      item(ID_1, "Work", { status: "accepted", model: "claude-haiku-5-5" }),
      item(ID_2, "Home", { status: "not_checked", kind: "codex" }),
    ],
  }),
);

type Actions = ReturnType<typeof createProviderConnectionActions>;

/** The section's actions on the Account screen, with a clock of the test. */
function onTheScreen() {
  const fake = fakeBridge();
  const views: ProviderConnectionActionsView[] = [];
  const clock = { now: 1_000_000 };
  const actions = createProviderConnectionActions(
    fake.bridge,
    (view) => views.push(view),
    () => clock.now,
  );
  actions.accountChanged(account(DEVICE));
  actions.follow(KEYED, "known");
  return { fake, actions, clock, last: () => views.at(-1) };
}

const FAILED = {
  outcome: "refused",
  reason: "failed",
  retryAfterMs: null,
} as const;

/** Each action of the section, started, with the answer that refuses it. */
const RUNNING_ACTIONS: readonly [
  name: string,
  start: (actions: Actions) => Promise<unknown>,
  sentence: string,
][] = [
  [
    "adding a connection",
    (actions) => {
      actions.editLabel("Work name");
      return actions.register();
    },
    describeRegisterProviderConnection(FAILED),
  ],
  [
    "removing a connection",
    (actions) => {
      actions.askRemove(KEYED.rows![0]!);
      return actions.confirm();
    },
    describeRemoveProviderConnection(FAILED),
  ],
  [
    "storing a key",
    (actions) => {
      actions.askKey(KEYED.rows![0]!);
      actions.editKey(SENTINEL_KEY);
      return actions.saveKey();
    },
    describeSaveProviderKey(FAILED),
  ],
  [
    "storing a model",
    (actions) => {
      actions.askModel(KEYED.rows![0]!);
      return actions.saveModel();
    },
    describeSetProviderModel(FAILED),
  ],
  [
    "removing a key",
    (actions) => {
      actions.askRemoveKey(KEYED.rows![0]!);
      return actions.confirm();
    },
    describeRemoveProviderKey(FAILED),
  ],
  [
    "a check",
    (actions) => actions.check(KEYED.rows![0]!),
    describeCheckProviderConnection(FAILED),
  ],
];

test("an action that still runs when the person leaves the Account screen lets nothing else start until its answer, and the section says how it ended when it is shown again, once", async () => {
  for (const [name, start, sentence] of RUNNING_ACTIONS) {
    // The person comes back before the answer: only the running state is left.
    const back = onTheScreen();
    const running = start(back.actions);
    back.actions.screenLeft();
    const left = { ...IDLE_PROVIDER_CONNECTION_ACTIONS, running: true };
    expect(back.last(), name).toEqual(left);
    back.actions.follow(KEYED, "known");
    await back.actions.check(KEYED.rows![0]!);
    expect(back.fake.calls, name).toHaveLength(1);
    back.fake.pending[0]?.resolve(FAILED);
    await running;
    expect(back.last(), name).toEqual({
      ...IDLE_PROVIDER_CONNECTION_ACTIONS,
      message: sentence,
    });

    // The answer comes first: the sentence waits for the first state, or
    // for the refused subscription, so that a screen reader announces it.
    for (const first of ["known", "unavailable"] as const) {
      const away = onTheScreen();
      const answered = start(away.actions);
      away.actions.screenLeft();
      away.fake.pending[0]?.resolve(FAILED);
      await answered;
      expect(away.last(), name).toEqual(IDLE_PROVIDER_CONNECTION_ACTIONS);
      const show = (kind: "pending" | typeof first) =>
        away.actions.follow(
          kind === "known"
            ? KEYED
            : describeProviderConnections(
                initialProviderConnectionSectionView(kind === "pending"),
              ),
          kind,
        );
      show("pending");
      expect(away.last()?.message, name).toBeUndefined();
      // Leaving again before the first state keeps the sentence waiting.
      away.actions.screenLeft();
      show("pending");
      expect(away.last()?.message, name).toBeUndefined();
      show(first);
      expect(away.last()?.message, name).toBe(sentence);
      away.actions.screenLeft();
      expect(away.last(), name).toEqual(IDLE_PROVIDER_CONNECTION_ACTIONS);
      show(first);
      expect(away.last()?.message, name).toBeUndefined();
    }
  }
});

test("an open question, an open form with what was typed, and a sentence that was shown end when the person leaves the Account screen", async () => {
  const { actions, fake, last } = onTheScreen();
  const typed: string[] = [];
  actions.followKey((key) => typed.push(key));
  actions.editKind("codex");
  actions.editLabel("Work name");
  actions.askKey(KEYED.rows![0]!);
  actions.editKey(SENTINEL_KEY);
  expect(typed).toEqual(["", SENTINEL_KEY]);
  actions.screenLeft();
  expect(last()).toEqual(IDLE_PROVIDER_CONNECTION_ACTIONS);
  expect(typed).toEqual(["", SENTINEL_KEY, ""]);

  for (const ask of [actions.askRemove, actions.askRemoveKey]) {
    actions.follow(KEYED, "known");
    ask(KEYED.rows![0]!);
    expect(last()?.question).toBeDefined();
    actions.screenLeft();
    expect(last()).toEqual(IDLE_PROVIDER_CONNECTION_ACTIONS);
    await expect(actions.confirm()).resolves.toBe(false);
  }

  actions.follow(KEYED, "known");
  const checked = actions.check(KEYED.rows![0]!);
  fake.pending[0]?.resolve(FAILED);
  await checked;
  expect(last()?.message).toBeDefined();
  actions.screenLeft();
  actions.follow(KEYED, "known");
  expect(last()?.message).toBeUndefined();
});

test("the wait of a refusal that came while another screen was shown counts from the answer, and is never less than a second", async () => {
  for (const [passed, wait] of [
    [20_000, "40 seconds"],
    [90_000, "1 second"],
  ] as const) {
    const { actions, fake, clock, last } = onTheScreen();
    actions.editLabel("Work name");
    const adding = actions.register();
    actions.screenLeft();
    fake.pending[0]?.resolve({
      outcome: "refused",
      reason: "too_soon",
      retryAfterMs: 60_000,
    });
    await adding;
    clock.now += passed;
    actions.follow(KEYED, "known");
    expect(last()?.message).toContain(`Try again in ${wait}.`);
  }
});

test("a removal that was confirmed before the person left the Account screen moves no focus when they are back", async () => {
  const { actions, fake, last } = onTheScreen();
  actions.askRemove(KEYED.rows![0]!);
  const removing = actions.confirm();
  actions.screenLeft();
  actions.follow(KEYED, "known");
  fake.pending[0]?.resolve({ outcome: "ok" });
  await expect(removing).resolves.toBe(false);
  expect(last()?.message).toContain("The connection was removed");
});

test("a sign-out and another device end the answer of an action, before it comes and after it, while another screen is shown and as the section opens; the same device and an unknown account keep it", async () => {
  const signedOut = describeProviderConnections(
    known({ status: "signed_out", connections: [] }),
  );
  const endings: [string, (actions: Actions) => void][] = [
    ["a sign-out", (actions) => actions.accountChanged(account(null))],
    [
      "another device",
      (actions) => actions.accountChanged(account(OTHER_DEVICE)),
    ],
    [
      "a sign-out and the same device again",
      (actions) => {
        actions.accountChanged(account(null));
        actions.accountChanged(account(DEVICE));
      },
    ],
    ["signed-out connections", (actions) => actions.follow(signedOut, "known")],
  ];
  for (const [name, end] of endings) {
    for (const answered of [false, true]) {
      const { actions, fake, last } = onTheScreen();
      actions.editLabel("Work name");
      const adding = actions.register();
      actions.screenLeft();
      if (answered) {
        fake.pending[0]?.resolve(FAILED);
        await adding;
      }
      end(actions);
      // The action may still happen, so nothing else starts before its answer.
      expect(last()?.running, name).toBe(!answered);
      fake.pending[0]?.resolve(FAILED);
      await adding;
      actions.follow(KEYED, "known");
      expect(last(), name).toEqual(IDLE_PROVIDER_CONNECTION_ACTIONS);
    }
  }
  const kept = onTheScreen();
  const adding = kept.actions.check(KEYED.rows![0]!);
  kept.actions.screenLeft();
  kept.actions.accountChanged({ kind: "unavailable" });
  kept.actions.accountChanged(account(DEVICE));
  kept.fake.pending[0]?.resolve(FAILED);
  await adding;
  kept.actions.follow(KEYED, "known");
  expect(kept.last()?.message).toBe(describeCheckProviderConnection(FAILED));
});
