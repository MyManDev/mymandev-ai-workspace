// The models that a person may choose for a provider connection (#30, the
// Project Manager's decisions of 2026-11-26 and, for the Claude list, of
// 2026-11-27 and 2026-12-25; #31, for the Codex list, of 2026-12-18). There
// is no default
// model: the person chooses the model of a connection when they enter its
// API key, and the choice is kept on this device next to the key, in the
// same encrypted payload of the provider key store (key-file.ts). Each
// kind's list is closed and checked here, in the main process: the store
// writes only a model of a list, and a stored model outside the list of the
// connection's own kind (a key stored before models were chosen, a model
// that this version no longer offers, or a model of the other kind) counts
// as no model, so that the person is asked to choose one. No custom ID is
// accepted.
//
// A model belongs to one kind. Membership of "some model of some kind" is
// never the gate: every caller that knows the connection's kind asks
// `modelFitsKind`, so that a Claude connection never takes a Codex model
// nor a Codex connection a Claude one. The two kinds' IDs happen to be
// disjoint today, which makes a mismatch visible, but nothing here relies
// on their shape: each list is compared on its own.
import {
  CLAUDE_MODEL_VIEWS,
  CODEX_MODEL_VIEWS,
  type ClaudeModelView,
  type CodexModelView,
  type ProviderModelView,
} from "../../shared/ipc-contract.ts";

/** A model of a Claude connection, by its Claude API model ID. */
export type ClaudeModel = ClaudeModelView;

/** A model of a Codex connection, by its provider model ID. */
export type CodexModel = CodexModelView;

/** A model of a connection of any kind: the union of the kinds' lists. */
export type ProviderModel = ProviderModelView;

/**
 * The models that a Claude connection may use, in the order that the
 * Account screen offers them: Claude Fable 5.2, then the current Opus,
 * Sonnet, and Haiku, from the most capable to the fastest, then the Opus and
 * the Sonnet before them.
 */
export const CLAUDE_MODELS: readonly ClaudeModel[] = CLAUDE_MODEL_VIEWS;

/**
 * The models that a Codex connection may use, in the order that the Account
 * screen offers them: one model of each tier of the provider's current
 * family, the newest of each, from the most capable to the fastest.
 */
export const CODEX_MODELS: readonly CodexModel[] = CODEX_MODEL_VIEWS;

/**
 * The models of each provider kind, by kind. A kind that is not a key here
 * has no model to choose. A `Map`, so that no property of `Object`'s
 * prototype can answer for a kind.
 */
const MODELS_BY_KIND: ReadonlyMap<string, readonly string[]> = new Map([
  ["claude", CLAUDE_MODELS as readonly string[]],
  ["codex", CODEX_MODELS as readonly string[]],
]);

/** Whether `value` is a model of the closed list of Claude models. */
export function isClaudeModel(value: unknown): value is ClaudeModel {
  return (
    typeof value === "string" &&
    (CLAUDE_MODELS as readonly string[]).includes(value)
  );
}

/** Whether `value` is a model of the closed list of Codex models. */
export function isCodexModel(value: unknown): value is CodexModel {
  return (
    typeof value === "string" &&
    (CODEX_MODELS as readonly string[]).includes(value)
  );
}

/**
 * Whether `value` is a model of some kind's closed list. It does not say
 * that the model fits any one connection: a caller that knows the kind must
 * ask `modelFitsKind` instead.
 */
export function isProviderModel(value: unknown): value is ProviderModel {
  return isClaudeModel(value) || isCodexModel(value);
}

/**
 * Whether `model` is a model of the closed list of the kind `kind`: the
 * gate for every caller that knows the connection's kind. A Claude model
 * offered for a Codex connection, or a Codex model for a Claude one, is
 * refused here. A kind without models answers false for every value,
 * including null: whether a connection needs a model at all is
 * `kindNeedsModel`.
 */
export function modelFitsKind(
  kind: string,
  model: unknown,
): model is ProviderModel {
  const models = MODELS_BY_KIND.get(kind);
  return (
    models !== undefined && typeof model === "string" && models.includes(model)
  );
}

/**
 * Whether `model` may be stored with a key: a model of some kind's closed
 * list, or null for a connection without a model to choose. The store
 * refuses any other value (`invalid_model`).
 *
 * This gate is deliberately NOT kind-aware, and the key store knows no
 * kind. `encodeProviderKeyPayload` records the format, the version, the
 * device, the connection, the key, and the model, and the store only ever
 * sees a `ProviderKeyBinding`; the kind is known by the provider connection
 * service, which checks the model against the kind (`modelFitsKind`) before
 * it calls the store. Threading the kind through the persistence API would
 * re-check the same input from the same caller rather than add an
 * independent check, so the store's silence about kinds is not a hole:
 * which of the two a connection needs is decided in the service.
 */
export function isStorableModel(model: unknown): model is ProviderModel | null {
  return model === null || isProviderModel(model);
}

/** Whether a connection of `kind` needs a model chosen with its key. */
export function kindNeedsModel(kind: string): boolean {
  return (MODELS_BY_KIND.get(kind)?.length ?? 0) > 0;
}
