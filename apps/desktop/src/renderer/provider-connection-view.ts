import type { ProviderConnectionsBridge } from "../shared/desktop-bridge.ts";
import type {
  CheckProviderConnectionRefusal,
  CheckProviderConnectionResult,
  ProviderCheckVerdictView,
  ProviderConnectionItemView,
  ProviderConnectionListProblem,
  ProviderConnectionListView,
  ProviderConnectionStatusView,
  RegisterProviderConnectionRefusal,
  RegisterProviderConnectionResult,
  RemoveProviderConnectionRefusal,
  RemoveProviderConnectionResult,
  RemoveProviderKeyRefusal,
  RemoveProviderKeyResult,
  SaveProviderKeyRefusal,
  SaveProviderKeyResult,
  SetProviderModelRefusal,
  SetProviderModelResult,
} from "../shared/ipc-contract.ts";
import type { AccountView } from "./account-view.ts";
import { signedInDevice } from "./device-view.ts";
import {
  connectionLabels,
  connectionName,
  PROVIDER_KIND_NAMES,
} from "./repeated-names.ts";
import { afterWait, describeWait } from "./wait-text.ts";

// This device's AI provider connections on the Account screen (#32): each
// connection's kind, label, and status, registering one by its kind and
// label, and removing one after a question. The main process holds the
// list (`window.desktop.providerConnections`) and computes each status; the
// section shows what it sends and passes the person's actions on.
//
// A connection's API key (#33) is entered in a password field that is
// never prefilled, sent to the main process once, and cleared as it is
// sent; the main process stores it encrypted on this device. No answer of
// the main process ever holds a key, so it is never shown again.
//
// "Check the connection" (#32, the Project Manager's decision of
// 2026-12-22) asks the main process to send one request to the provider
// with the connection's stored key. The person starts it; nothing checks by
// itself. Its verdict becomes the connection's status, so a status says
// both what this device holds and what the provider last answered, and the
// connection's own line says when that was. The renderer never sees a key,
// and never the provider's own words: the result is one of a closed list.
//
// A connection's key is entered with the model that the person chooses for
// it (#30, the Project Manager's decision of 2026-11-26; #31 for a Codex
// connection): a required select of the closed list of the connection's own
// kind, with no model chosen in advance for a connection without one. Each
// kind offers its own models and never the other kind's. The model is not
// secret, so the main process sends it back, and it is shown with the
// connection; "Change the model" changes it without the key, and "Choose
// the model" asks for it when a key is stored without one
// (`model_missing`).

/** A provider kind, as the contract names it. */
export type ProviderKindView = ProviderConnectionItemView["kind"];

/** A model of a connection of any kind, as the contract names it. */
export type ProviderModelView = NonNullable<
  ProviderConnectionItemView["model"]
>;

/** One model as the form offers it: its ID and the name that is shown. */
export interface OfferedModel {
  readonly id: ProviderModelView;
  readonly name: string;
}

/**
 * The models that the key form offers for a Claude connection, in order,
 * with their names, as the contract's `CLAUDE_MODEL_VIEWS` lists them. The
 * renderer imports no value of the contract, so the tests check that the
 * IDs match.
 */
export const CLAUDE_MODELS_OFFERED: readonly OfferedModel[] = Object.freeze([
  Object.freeze({ id: "claude-fable-5-2", name: "Claude Fable 5.2" }),
  Object.freeze({ id: "claude-opus-5-6", name: "Claude Opus 5.6" }),
  Object.freeze({ id: "claude-sonnet-5-6", name: "Claude Sonnet 5.6" }),
  Object.freeze({ id: "claude-haiku-5-5", name: "Claude Haiku 5.5" }),
  Object.freeze({ id: "claude-opus-5-5", name: "Claude Opus 5.5" }),
  Object.freeze({ id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" }),
] as const);

/**
 * The models that the key form offers for a Codex connection, in order,
 * with their names, as the contract's `CODEX_MODEL_VIEWS` lists them (#31).
 * The tests check that the IDs match.
 */
export const CODEX_MODELS_OFFERED: readonly OfferedModel[] = Object.freeze([
  Object.freeze({ id: "gpt-6.3-astra", name: "GPT-6.3 Astra" }),
  Object.freeze({ id: "gpt-6.2-sol", name: "GPT-6.2 Sol" }),
  Object.freeze({ id: "gpt-6.1-terra", name: "GPT-6.1 Terra" }),
  Object.freeze({ id: "gpt-6-luna", name: "GPT-6 Luna" }),
] as const);

/**
 * The models of each kind, by kind: the only list a connection of that kind
 * ever offers. A kind that is not a key here has no model to choose. A
 * `Map`, as the main process's own list by kind is, so that no property of
 * `Object`'s prototype can answer for a kind.
 */
const MODELS_OFFERED: ReadonlyMap<string, readonly OfferedModel[]> = new Map([
  ["claude", CLAUDE_MODELS_OFFERED],
  ["codex", CODEX_MODELS_OFFERED],
]);

/** What a kind with no models of its own offers: nothing. */
const NO_MODELS: readonly OfferedModel[] = Object.freeze([]);

/** The models that a connection of `kind` offers, in order. */
export function modelsOffered(kind: ProviderKindView): readonly OfferedModel[] {
  return MODELS_OFFERED.get(kind) ?? NO_MODELS;
}

/**
 * The name of a model that a connection of `kind` offers, or undefined for
 * anything else, a model of another kind included.
 */
export function providerModelName(
  kind: ProviderKindView,
  model: string,
): string | undefined {
  return modelsOffered(kind).find((offered) => offered.id === model)?.name;
}

/** Whether a connection of `kind` needs a model chosen with its key. */
export function kindNeedsModel(kind: ProviderKindView): boolean {
  return modelsOffered(kind).length > 0;
}

/**
 * The model that `kind` offers and `model` names, or null for anything
 * else: no model at all, one that this version no longer offers, or one of
 * another kind. The person is then asked to choose.
 */
function modelOfKind(
  kind: ProviderKindView,
  model: string | null,
): ProviderModelView | null {
  return model !== null && providerModelName(kind, model) !== undefined
    ? (model as ProviderModelView)
    : null;
}

/**
 * The kinds that the form offers, in order, as the protocol's
 * `PROVIDER_KINDS` lists them. The renderer imports no value of the
 * contract or the protocol, so the tests check that the values match.
 */
export const PROVIDER_KINDS_OFFERED: readonly ProviderKindView[] =
  Object.freeze(["claude", "codex"]);

/**
 * The longest label in characters (Unicode code points), the protocol's
 * `LIMITS.providerConnectionLabel`. The tests check that the values match.
 */
export const MAX_PROVIDER_CONNECTION_LABEL_LENGTH = 64;

/**
 * The most connections of one device and the most registrations of one
 * account in 24 hours (the protocol's `PROVIDER_CONNECTION_COUNT_LIMITS`),
 * which the sentences of `provider_connection_limit` and `rate_limited`
 * name. The tests check them against the protocol.
 */
export const MAX_PROVIDER_CONNECTIONS_PER_DEVICE = 10;
export const MAX_NEW_PROVIDER_CONNECTIONS_PER_DAY = 20;

/**
 * The protocol's `SAFE_TEXT_PATTERN`, which a label must match: no
 * control, format, surrogate, private use, separator, or default-ignorable
 * character, except the joiners and the variation selectors. The tests
 * check that it is the same pattern.
 */
export const LABEL_SAFE_PATTERN =
  /^(?:[^\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}\p{DI}]|\u200C|\u200D|\uFE0E|\uFE0F)*$/u;

/**
 * The longest API key in UTF-16 code units, the contract's
 * `PROVIDER_KEY_LIMITS.key`. The tests check that the values match.
 */
export const MAX_PROVIDER_KEY_LENGTH = 512;

/**
 * A character that an API key never holds, as the main process checks it:
 * white space, control characters, and format characters such as a
 * zero-width space.
 */
const KEY_FORBIDDEN_CHARACTER = /[\s\p{Cc}\p{Cf}]/u;

/** What the section knows about the connections. */
export type ProviderConnectionSectionView =
  /** Outside Electron, or the main process refused the subscription. */
  | { readonly kind: "unavailable" }
  /** Waiting for the first state. */
  | { readonly kind: "pending" }
  | { readonly kind: "known"; readonly state: ProviderConnectionListView };

export function initialProviderConnectionSectionView(
  bridgeAvailable: boolean,
): ProviderConnectionSectionView {
  return bridgeAvailable ? { kind: "pending" } : { kind: "unavailable" };
}

/**
 * Subscribes to the connections and reports every state as the view; a
 * refused subscription makes the view unavailable. Returns the function
 * that ends the subscription.
 */
export function followProviderConnections(
  bridge: Pick<ProviderConnectionsBridge, "subscribeState">,
  onView: (view: ProviderConnectionSectionView) => void,
): () => void {
  return bridge.subscribeState(
    (state) => onView({ kind: "known", state }),
    () => onView({ kind: "unavailable" }),
  );
}

/** The fixed texts of the section. */
export const PROVIDER_CONNECTION_MESSAGES = Object.freeze({
  title: "AI providers",
  hint: "The AI provider connections of this device. Only a connection's kind and label reach the server. An API key that you enter stays on this device, encrypted by the system, and is never shown again.",
  unavailable: "AI provider connections are not available.",
  pending: "Checking the AI provider connections.",
  signedOut:
    "The AI provider connections appear once this device is signed in.",
  loading: "Loading the AI provider connections.",
  empty: "This device has no AI provider connection yet.",
  kindLabel: "Provider",
  label: "Label",
  labelHint: `A name that helps you tell the connection apart, such as "Work account". Up to ${String(MAX_PROVIDER_CONNECTION_LABEL_LENGTH)} characters on one line.`,
  register: "Add the connection",
  registerTitle: "Add an AI provider connection",
  remove: "Remove",
  cancel: "Cancel",
  labelMissing: "Enter a label.",
  labelTooLong: `The label is longer than ${String(MAX_PROVIDER_CONNECTION_LABEL_LENGTH)} characters.`,
  labelUnsafe:
    "The label holds a line break or an invisible character. Use visible characters on one line.",
  /** The term before a connection's registration time. */
  added: "Added",
  /** The term before a connection's status. */
  status: "Status",
  /**
   * Above the list, as the hint of every connection's status
   * (`aria-describedby`): what a status says, and how old what it says
   * can be. Only a check asks the provider, and only when the person asks
   * for it, so a verdict is of its own moment and of no later one.
   */
  statusHint:
    "A status says two things: what this device holds for the connection, and what the provider answered the last time you checked its key. Nothing checks by itself, so a status that a check decided is as old as that check, which is shown with it.",
  /** The term before the time of the check that the status reports. */
  checked: "Checked",
  /** Asks the provider whether it accepts the connection's stored key. */
  check: "Check the connection",
  enterKey: "Enter an API key",
  replaceKey: "Replace the API key",
  removeKey: "Remove the API key",
  keyLabel: "API key",
  keyHint: `The provider's API key for this connection, up to ${String(MAX_PROVIDER_KEY_LENGTH)} characters. It is encrypted and kept on this device only, never sent to the server, and never shown again. Storing it asks the provider nothing; "Check the connection" does that afterwards.`,
  saveKey: "Store the key",
  keyMissing: "Enter the key.",
  keyTooLong: `The key is longer than ${String(MAX_PROVIDER_KEY_LENGTH)} characters.`,
  keyUnsafe:
    "The key holds a space, a line break, or an invisible character. Paste the key alone.",
  /** The term before a connection's model, and the select's label. */
  model: "Model",
  modelNone: "None chosen",
  modelChoose: "Choose a model",
  modelHint:
    "The model that agents use with this connection on this device. It is kept on this device with the key.",
  modelMissing: "Choose a model.",
  changeModel: "Change the model",
  chooseModel: "Choose the model",
  saveModel: "Store the model",
});

/**
 * The name and the sentence of each status (#33, #32). Each sentence says
 * what the person does next, and no two say the same thing: `accepted` is
 * the only one that says that the provider accepts the key, and it says it
 * of the moment of the check that is shown beside it.
 */
export const PROVIDER_CONNECTION_STATUS_TEXTS: Readonly<
  Record<
    ProviderConnectionStatusView,
    { readonly name: string; readonly text: string }
  >
> = Object.freeze({
  credential_missing: Object.freeze({
    name: "No API key",
    text: "This device holds no usable API key for this connection. Enter one to use the connection here.",
  }),
  model_missing: Object.freeze({
    name: "No model chosen",
    text: "An API key for this connection is stored on this device, but no model is chosen for it. Choose one, then check the connection.",
  }),
  not_checked: Object.freeze({
    name: "Not checked",
    text: "An API key is stored on this device, and the provider has not been asked whether it accepts it. Check the connection to find out.",
  }),
  accepted: Object.freeze({
    name: "Accepted by the provider",
    text: "At the last check the provider accepted this key and offered this model to it. Billing is checked when an agent runs. Nothing at the provider is watched, so check again if something changed there.",
  }),
  key_refused: Object.freeze({
    name: "Key refused",
    text: "At the last check the provider refused this key, or refused to let it do this. Replace the key here, or allow it to use the provider's API.",
  }),
  billing_problem: Object.freeze({
    name: "Account problem at the provider",
    text: "The provider took this key and refused the request because of the account it belongs to: its billing, its spend limit, or a hold on it. Settle that with the provider; another key would not help.",
  }),
  model_refused: Object.freeze({
    name: "Model refused",
    text: "The provider does not offer the chosen model to this key. Choose a different model; the key itself was not refused.",
  }),
  check_failed: Object.freeze({
    name: "Check did not finish",
    text: "The last check could not be completed: the provider could not be reached, took too long, asked to wait, was overloaded, or gave an answer that does not say whether it accepts the key. It says nothing about the key. Check again.",
  }),
  unknown: Object.freeze({
    name: "Unknown",
    text: "This device is offline, the list could not be read, or the stored key could not be checked, so the connection is shown as it was last read.",
  }),
});

/**
 * The statuses that say that a usable API key is stored on this device, so
 * that the connection offers "Replace the API key" rather than "Enter an
 * API key". `unknown` is not one: nothing is claimed then.
 */
const KEY_STORED_STATUSES: ReadonlySet<ProviderConnectionStatusView> = new Set([
  "model_missing",
  "not_checked",
  "accepted",
  "key_refused",
  "billing_problem",
  "model_refused",
  "check_failed",
]);

/**
 * The statuses from which a check can be started: a key and, for a kind
 * that needs one, a model are stored, so there is something to send.
 * `model_missing` is not one, because the check sends the model with the
 * key and there is none to send; the person chooses one first.
 */
const CHECKABLE_STATUSES: ReadonlySet<ProviderConnectionStatusView> = new Set([
  "not_checked",
  "accepted",
  "key_refused",
  "billing_problem",
  "model_refused",
  "check_failed",
]);

/**
 * The statuses that a check decided, so that the time of that check belongs
 * beside them. `not_checked` is not one: there is no verdict whose age to
 * show. The main process already keeps the time and the status together;
 * the row drops a time that does not belong to its status as well, so that
 * no screen can show the age of a verdict that no status reports.
 */
const CHECKED_STATUSES: ReadonlySet<ProviderConnectionStatusView> = new Set([
  "accepted",
  "key_refused",
  "billing_problem",
  "model_refused",
  "check_failed",
]);

/**
 * The statuses that ask the person to choose a model rather than change
 * one: none is chosen (`model_missing`), or the chosen one was refused
 * (`model_refused`), where choosing the same again would change nothing.
 */
const CHOOSE_MODEL_STATUSES: ReadonlySet<ProviderConnectionStatusView> =
  new Set(["model_missing", "model_refused"]);

/** Why the list is `unavailable`. What was read before stays shown. */
export const PROVIDER_CONNECTION_PROBLEM_MESSAGES: Readonly<
  Record<ProviderConnectionListProblem, string>
> = Object.freeze({
  not_signed_in: "The server did not accept this device's sign-in.",
  rate_limited: "The server asked to wait. The list is read again in a minute.",
  unavailable:
    "The AI provider connections cannot be read right now. Trying again later.",
  failed: "The AI provider connections could not be read. Trying again later.",
});

/** The sentence after an action that the server or this device confirmed. */
export const PROVIDER_CONNECTION_DONE_MESSAGES = Object.freeze({
  register: "The connection was added.",
  remove:
    "The connection was removed, and the permissions that named it were revoked.",
  saveKey: "The API key was stored on this device.",
  setModel: "The model was stored on this device.",
  removeKey: "The API key was deleted from this device.",
  check: "The connection was checked.",
});

/** The start of the sentence after an action that was refused. */
export const PROVIDER_CONNECTION_NOT_DONE_MESSAGES = Object.freeze({
  register: "The connection was not added.",
  remove: "The connection was not removed.",
  saveKey: "The API key was not stored.",
  setModel: "The model was not stored.",
  removeKey: "The API key was not deleted.",
  check: "The connection was not checked.",
});

/** The sentence after an action whose answer did not show what happened. */
export const PROVIDER_CONNECTION_UNKNOWN_MESSAGES = Object.freeze({
  register:
    "It is not known whether the connection was added. Check the list before you add it again; the request is not sent again on its own.",
  remove:
    "It is not known whether the connection was removed. Check the list; the request is not sent again on its own.",
});

/** The end of the sentence after a call that failed on its way; nothing was sent. */
export const PROVIDER_CONNECTION_NOT_SENT = "It was not sent. Try again.";

const SIGNED_OUT =
  "This device is not signed in, or the server did not accept its sign-in.";
const CANNOT_SEND =
  "This device cannot send it now. Wait until the sign-in or the current change of the account is finished, then try again.";
const BUSY =
  "Another change of the AI provider connections is still waiting for the server's answer. Wait a moment, then try again.";
const KEY_BUSY =
  "Another change of the AI provider connections or their API keys is still running. Wait a moment, then try again.";
const MODEL_NOT_OFFERED =
  "Choose one of the models of the list. Every connection needs a model of its own provider, and takes no model of another provider.";
const PROTECTION_UNAVAILABLE =
  "This device cannot protect it: the system's secure storage is not available. On Linux, a secret service such as GNOME Keyring or KWallet must be running.";
const TOO_SOON = (wait: string) =>
  `This device sent many changes in a short time. Try again in ${wait}.`;

type WaitMessages = {
  readonly tooSoon: (wait: string) => string;
  readonly rateLimited: (wait: string) => string;
};

/** Why a registration was refused, one sentence for each refusal. */
export const REGISTER_PROVIDER_CONNECTION_REFUSAL_MESSAGES: Readonly<
  Record<
    Exclude<RegisterProviderConnectionRefusal, "too_soon" | "rate_limited">,
    string
  >
> &
  WaitMessages = Object.freeze({
  invalid:
    "The label is not allowed. Use visible characters on one line, up to 64.",
  busy: BUSY,
  not_signed_in: SIGNED_OUT,
  unavailable: CANNOT_SEND,
  tooSoon: TOO_SOON,
  rateLimited: (wait: string) =>
    `The server asked to wait. Try again in ${wait}. An account adds at most ${String(MAX_NEW_PROVIDER_CONNECTIONS_PER_DAY)} AI provider connections in 24 hours.`,
  provider_connection_limit: `This device already has ${String(MAX_PROVIDER_CONNECTIONS_PER_DEVICE)} AI provider connections, the most it may have. Remove one first.`,
  failed: "The server refused it.",
});

/** Why a removal was refused, one sentence for each refusal. */
export const REMOVE_PROVIDER_CONNECTION_REFUSAL_MESSAGES: Readonly<
  Record<
    Exclude<RemoveProviderConnectionRefusal, "too_soon" | "rate_limited">,
    string
  >
> &
  WaitMessages = Object.freeze({
  invalid: "The request was not valid.",
  busy: BUSY,
  not_listed:
    "The connection is no longer in the list. Wait until the list has loaded, then try again.",
  not_signed_in: SIGNED_OUT,
  unavailable: CANNOT_SEND,
  tooSoon: TOO_SOON,
  rateLimited: (wait: string) =>
    `The server asked to wait. Try again in ${wait}.`,
  not_found:
    "The server does not know this connection on this device. The list is read again.",
  conflict: "The connection was removed already. The list is read again.",
  failed: "The server refused it.",
});

/** Why storing a key was refused, one sentence for each refusal. */
export const SAVE_PROVIDER_KEY_REFUSAL_MESSAGES: Readonly<
  Record<SaveProviderKeyRefusal, string>
> = Object.freeze({
  invalid:
    "It holds a space, a line break, or an invisible character, or it is too long.",
  invalid_model: MODEL_NOT_OFFERED,
  not_signed_in: SIGNED_OUT,
  not_listed:
    "The connection is no longer in the list. Wait until the list has loaded, then try again.",
  busy: KEY_BUSY,
  protection_unavailable: PROTECTION_UNAVAILABLE,
  failed: "This device could not store it. Try again.",
});

/** Why changing the model was refused, one sentence for each refusal. */
export const SET_PROVIDER_MODEL_REFUSAL_MESSAGES: Readonly<
  Record<SetProviderModelRefusal, string>
> = Object.freeze({
  invalid: "The request was not valid.",
  invalid_model: MODEL_NOT_OFFERED,
  not_signed_in: SIGNED_OUT,
  not_listed:
    "The connection is no longer in the list. Wait until the list has loaded, then try again.",
  busy: KEY_BUSY,
  credential_missing:
    "This device holds no usable API key for this connection. Enter the key and choose the model with it.",
  protection_unavailable: PROTECTION_UNAVAILABLE,
  failed: "This device could not store it. Try again.",
});

/** The sentence after the answer of changing the model. */
export function describeSetProviderModel(
  result: SetProviderModelResult,
): string {
  return result.outcome === "ok"
    ? PROVIDER_CONNECTION_DONE_MESSAGES.setModel
    : `${PROVIDER_CONNECTION_NOT_DONE_MESSAGES.setModel} ${SET_PROVIDER_MODEL_REFUSAL_MESSAGES[result.reason]}`;
}

/**
 * The problem of a model before it is sent, or undefined: a connection
 * needs one of the models that its own kind offers, and nothing is chosen
 * for the person. A model of another kind is a problem like any other value
 * that the kind does not offer.
 */
export function providerModelPrompt(
  kind: ProviderKindView,
  model: string,
): string | undefined {
  return providerModelName(kind, model) === undefined
    ? PROVIDER_CONNECTION_MESSAGES.modelMissing
    : undefined;
}

/** Why removing a key was refused, one sentence for each refusal. */
export const REMOVE_PROVIDER_KEY_REFUSAL_MESSAGES: Readonly<
  Record<RemoveProviderKeyRefusal, string>
> = Object.freeze({
  invalid: "The request was not valid.",
  not_signed_in: SIGNED_OUT,
  not_listed:
    "The connection is no longer in the list. Wait until the list has loaded, then try again.",
  busy: KEY_BUSY,
  failed: "This device could not delete it. Try again.",
});

/** The sentence after the answer of storing a key. */
export function describeSaveProviderKey(result: SaveProviderKeyResult): string {
  return result.outcome === "ok"
    ? PROVIDER_CONNECTION_DONE_MESSAGES.saveKey
    : `${PROVIDER_CONNECTION_NOT_DONE_MESSAGES.saveKey} ${SAVE_PROVIDER_KEY_REFUSAL_MESSAGES[result.reason]}`;
}

/** Why a check was refused, one sentence for each refusal. */
export const CHECK_PROVIDER_CONNECTION_REFUSAL_MESSAGES: Readonly<
  Record<CheckProviderConnectionRefusal, string>
> = Object.freeze({
  invalid: "The request was not valid.",
  not_signed_in: SIGNED_OUT,
  not_listed:
    "The connection is no longer in the list. Wait until the list has loaded, then try again.",
  busy: KEY_BUSY,
  unsupported:
    "This version cannot check a connection of this provider yet. Its agents report whether the key works when they use it.",
  credential_missing:
    "This device holds no usable API key for this connection. Enter the key, then check it.",
  model_missing:
    "No model is chosen for this connection. The check sends the model with the key, so choose one first.",
  unreadable:
    "This device could not read the stored key just now. Try again; if it keeps failing, enter the key again.",
  failed: "This device could not check it. Try again.",
});

/**
 * The sentence after a check that was made, one for each verdict: what the
 * provider answered, and what to do about it. The connection's status says
 * the same, so these stay short and name no provider text.
 */
export const PROVIDER_CHECK_VERDICT_MESSAGES: Readonly<
  Record<ProviderCheckVerdictView, string>
> = Object.freeze({
  accepted:
    "The provider accepted the key and offers it the chosen model. Billing is checked when an agent runs.",
  key_refused:
    "The provider refused the key. Replace it, or allow it to use the provider's API.",
  billing_problem:
    "The provider took the key and refused the request because of its account: its billing, its spend limit, or a hold on it.",
  model_refused:
    "The provider refused the chosen model for this key. Choose another model.",
  failed:
    "The check could not be completed, so it says nothing about the key. Try again.",
});

/**
 * The sentence after the answer of a check. A check that did not finish
 * (`failed`) does not say that the connection was checked.
 */
export function describeCheckProviderConnection(
  result: CheckProviderConnectionResult,
): string {
  if (result.outcome !== "ok") {
    return `${PROVIDER_CONNECTION_NOT_DONE_MESSAGES.check} ${CHECK_PROVIDER_CONNECTION_REFUSAL_MESSAGES[result.reason]}`;
  }
  const verdict = PROVIDER_CHECK_VERDICT_MESSAGES[result.verdict];
  return result.verdict === "failed"
    ? verdict
    : `${PROVIDER_CONNECTION_DONE_MESSAGES.check} ${verdict}`;
}

/** The sentence after the answer of removing a key. */
export function describeRemoveProviderKey(
  result: RemoveProviderKeyResult,
): string {
  return result.outcome === "ok"
    ? PROVIDER_CONNECTION_DONE_MESSAGES.removeKey
    : `${PROVIDER_CONNECTION_NOT_DONE_MESSAGES.removeKey} ${REMOVE_PROVIDER_KEY_REFUSAL_MESSAGES[result.reason]}`;
}

/**
 * The key as the section sends it: without white space at its start and
 * its end, which a copy often adds and which no key holds.
 */
export function providerKeyToSend(text: string): string {
  return text.trim();
}

/**
 * The problem of a key before it is sent, or undefined, as the main process
 * checks it: none, longer than the limit, or a white space, control, or
 * format character, or text that is not well-formed. It never names the
 * key.
 */
export function providerKeyPrompt(key: string): string | undefined {
  if (key === "") {
    return PROVIDER_CONNECTION_MESSAGES.keyMissing;
  }
  if (key.length > MAX_PROVIDER_KEY_LENGTH) {
    return PROVIDER_CONNECTION_MESSAGES.keyTooLong;
  }
  return key.isWellFormed() && !KEY_FORBIDDEN_CHARACTER.test(key)
    ? undefined
    : PROVIDER_CONNECTION_MESSAGES.keyUnsafe;
}

function refusalSentence<R extends string>(
  messages: Readonly<Record<Exclude<R, "too_soon" | "rate_limited">, string>> &
    WaitMessages,
  reason: R,
  retryAfterMs: number | null,
): string {
  const wait = describeWait(retryAfterMs ?? 0);
  if (reason === "too_soon") {
    return messages.tooSoon(wait);
  }
  if (reason === "rate_limited") {
    return messages.rateLimited(wait);
  }
  return messages[reason as Exclude<R, "too_soon" | "rate_limited">];
}

/** The sentence after the answer of a registration. */
export function describeRegisterProviderConnection(
  result: RegisterProviderConnectionResult,
): string {
  switch (result.outcome) {
    case "ok":
      return PROVIDER_CONNECTION_DONE_MESSAGES.register;
    case "unknown":
      return PROVIDER_CONNECTION_UNKNOWN_MESSAGES.register;
    case "refused":
      return `${PROVIDER_CONNECTION_NOT_DONE_MESSAGES.register} ${refusalSentence(
        REGISTER_PROVIDER_CONNECTION_REFUSAL_MESSAGES,
        result.reason,
        result.retryAfterMs,
      )}`;
  }
}

/** The sentence after the answer of a removal. */
export function describeRemoveProviderConnection(
  result: RemoveProviderConnectionResult,
): string {
  switch (result.outcome) {
    case "ok":
      return PROVIDER_CONNECTION_DONE_MESSAGES.remove;
    case "unknown":
      return PROVIDER_CONNECTION_UNKNOWN_MESSAGES.remove;
    case "refused":
      return `${PROVIDER_CONNECTION_NOT_DONE_MESSAGES.remove} ${refusalSentence(
        REMOVE_PROVIDER_CONNECTION_REFUSAL_MESSAGES,
        result.reason,
        result.retryAfterMs,
      )}`;
  }
}

/**
 * The label as the section sends it: trimmed of white space at the start
 * and the end. The protocol stores a label as sent, so the trim happens
 * here.
 */
export function providerConnectionLabelToSend(text: string): string {
  return text.trim();
}

/**
 * The problem of a label before it is sent, or undefined, by the
 * protocol's rules for a label (`displayText`): none after the trim, longer
 * than the limit in characters (code points), or a character outside
 * `LABEL_SAFE_PATTERN`, such as a line break. The length is checked first,
 * as the protocol does, so the pattern never runs over a long text.
 */
export function providerConnectionLabelPrompt(
  label: string,
): string | undefined {
  if (label === "") {
    return PROVIDER_CONNECTION_MESSAGES.labelMissing;
  }
  if (
    label.length > MAX_PROVIDER_CONNECTION_LABEL_LENGTH &&
    Array.from(label).length > MAX_PROVIDER_CONNECTION_LABEL_LENGTH
  ) {
    return PROVIDER_CONNECTION_MESSAGES.labelTooLong;
  }
  return LABEL_SAFE_PATTERN.test(label)
    ? undefined
    : PROVIDER_CONNECTION_MESSAGES.labelUnsafe;
}

/** A connection as the section shows it. */
export interface ProviderConnectionRow {
  readonly id: string;
  readonly kind: ProviderKindView;
  /** The provider's name, or null when `label` names the provider. */
  readonly kindName: string | null;
  /**
   * The connection's label, or, when its label and its provider both
   * repeat, what the run form and the permission screen call it, such as
   * "Work (Claude) (1)" (`connectionLabels`). A number is only shown, never
   * sent or stored.
   */
  readonly label: string;
  readonly createdAt: string;
  readonly status: ProviderConnectionStatusView;
  readonly statusName: string;
  readonly statusText: string;
  /**
   * "Replace" once a key is stored (`KEY_STORED_STATUSES`), "Enter"
   * otherwise.
   */
  readonly keyAction: "enter" | "replace";
  /**
   * Whether "Check the connection" is offered: a key, and the model it is
   * used with, are stored, so there is something to send
   * (`CHECKABLE_STATUSES`).
   */
  readonly mayCheck: boolean;
  /**
   * When the check whose verdict the status reports answered, or null for
   * a status that no check decided. Nothing else is shown with it: it is
   * the age of that verdict.
   */
  readonly checkedAt: string | null;
  /** Whether a key may be stored, so that "Remove the API key" is offered. */
  readonly keyMayExist: boolean;
  /** Whether the connection's kind has a model to choose with its key. */
  readonly needsModel: boolean;
  /**
   * The model chosen for the connection on this device, or null: only a
   * model that this connection's own kind offers.
   */
  readonly model: ProviderModelView | null;
  /**
   * The name of the model for a connection that needs one: the model's
   * name, or "None chosen"; null for a connection of another kind.
   */
  readonly modelName: string | null;
  /**
   * The model action without the key, for a connection whose key is stored
   * and whose kind has a model to choose: "Choose the model" while none is
   * chosen or the chosen one was refused (`CHOOSE_MODEL_STATUSES`),
   * "Change the model" otherwise, or none.
   */
  readonly modelAction: "change" | "choose" | null;
}

export interface ProviderConnectionsModel {
  /** The text of the status paragraph; empty when there is none. */
  readonly status: string;
  /** The connections, or null when there is nothing to list. */
  readonly rows: readonly ProviderConnectionRow[] | null;
  /** Whether a device is signed in, so that the form is offered. */
  readonly signedIn: boolean;
}

/** The row of `item`, which the run form calls `formLabel`. */
function rowOf(
  item: ProviderConnectionItemView,
  formLabel: string | undefined,
): ProviderConnectionRow {
  // The two differ only by the number of a repeated name.
  const numbered =
    formLabel !== undefined && formLabel !== connectionName(item);
  const texts = PROVIDER_CONNECTION_STATUS_TEXTS[item.status];
  const needsModel = kindNeedsModel(item.kind);
  const model = modelOfKind(item.kind, item.model);
  const keyStored = KEY_STORED_STATUSES.has(item.status);
  let modelAction: ProviderConnectionRow["modelAction"] = null;
  if (needsModel && keyStored) {
    modelAction = CHOOSE_MODEL_STATUSES.has(item.status) ? "choose" : "change";
  }
  return {
    id: item.id,
    kind: item.kind,
    kindName: numbered ? null : PROVIDER_KIND_NAMES[item.kind],
    label: numbered ? formLabel : item.label,
    createdAt: item.createdAt,
    status: item.status,
    statusName: texts.name,
    statusText: texts.text,
    keyAction: keyStored ? "replace" : "enter",
    mayCheck: CHECKABLE_STATUSES.has(item.status),
    checkedAt: CHECKED_STATUSES.has(item.status) ? item.checkedAt : null,
    keyMayExist: item.status !== "credential_missing",
    needsModel,
    model,
    modelName: needsModel
      ? model === null
        ? PROVIDER_CONNECTION_MESSAGES.modelNone
        : (providerModelName(item.kind, model) ??
          PROVIDER_CONNECTION_MESSAGES.modelNone)
      : null,
    modelAction,
  };
}

/**
 * What the section shows: a fixed text without the bridge, before the
 * first state, without a signed-in device, and while the list loads; the
 * connections when `ready`, or a fixed text when there is none; and when
 * `unavailable`, the problem with what was read before, or only the
 * problem, because an empty list would claim what was never read.
 */
export function describeProviderConnections(
  view: ProviderConnectionSectionView,
): ProviderConnectionsModel {
  switch (view.kind) {
    case "unavailable":
      return {
        status: PROVIDER_CONNECTION_MESSAGES.unavailable,
        rows: null,
        signedIn: false,
      };
    case "pending":
      return {
        status: PROVIDER_CONNECTION_MESSAGES.pending,
        rows: null,
        signedIn: false,
      };
    case "known":
      break;
  }
  const { state } = view;
  if (state.status === "signed_out") {
    return {
      status: PROVIDER_CONNECTION_MESSAGES.signedOut,
      rows: null,
      signedIn: false,
    };
  }
  const labels = connectionLabels(state.connections);
  const rows =
    state.connections.length === 0
      ? null
      : state.connections.map((item) => rowOf(item, labels.get(item.id)));
  let status: string;
  switch (state.status) {
    case "loading":
      status = PROVIDER_CONNECTION_MESSAGES.loading;
      break;
    case "unavailable":
      status = PROVIDER_CONNECTION_PROBLEM_MESSAGES[state.problem];
      break;
    case "ready":
      status = rows === null ? PROVIDER_CONNECTION_MESSAGES.empty : "";
      break;
  }
  return { status, rows, signedIn: true };
}

/** A connection as it was shown, for a question, the key form, or the model form. */
export interface ProviderConnectionTarget {
  readonly id: string;
  /** The row's label, with its number if it has one. */
  readonly label: string;
  /** The kind, so that the form offers that kind's models and no other. */
  readonly kind: ProviderKindView;
  readonly kindName: string | null;
  /** Whether the key form asks for a model: its kind has one to choose. */
  readonly needsModel: boolean;
}

/**
 * The question before a removal: of the connection (`remove`), or of its
 * API key only (`removeKey`).
 */
export interface ProviderConnectionQuestion extends ProviderConnectionTarget {
  readonly action: "remove" | "removeKey";
}

/** What the section shows of its actions. */
export interface ProviderConnectionActionsView {
  /**
   * True while an action runs: every control stays focusable and does
   * nothing (`aria-disabled`), so that only one runs at a time.
   */
  readonly running: boolean;
  /** A fixed sentence about the last action, or undefined. */
  readonly message: string | undefined;
  /** The open question before a removal, or undefined. */
  readonly question: ProviderConnectionQuestion | undefined;
  /** The kind chosen in the form. */
  readonly draftKind: ProviderKindView;
  /** The label in the form's field. */
  readonly draftLabel: string;
  /** Why the label was not sent, or undefined. */
  readonly labelProblem: string | undefined;
  /** The connection whose key form is open, or undefined. */
  readonly keyFor: ProviderConnectionTarget | undefined;
  /**
   * The text of the key field. It starts empty whenever the form opens and
   * is emptied as the key is sent, refused before sending, or the form
   * closes.
   */
  readonly draftKey: string;
  /** Why the key was not sent, or undefined. */
  readonly keyProblem: string | undefined;
  /**
   * The connection whose model form is open (a model without the key), or
   * undefined. At most one of `keyFor` and `modelFor` is open.
   */
  readonly modelFor: ProviderConnectionTarget | undefined;
  /**
   * The model chosen in the open key form or model form: the connection's
   * model when it has one, "" (none chosen) otherwise. Nothing is chosen
   * for the person.
   */
  readonly draftModel: string;
  /** Why the model was not sent, or undefined. */
  readonly modelProblem: string | undefined;
}

export const IDLE_PROVIDER_CONNECTION_ACTIONS: ProviderConnectionActionsView =
  Object.freeze({
    running: false,
    message: undefined,
    question: undefined,
    draftKind: "claude",
    draftLabel: "",
    labelProblem: undefined,
    keyFor: undefined,
    draftKey: "",
    keyProblem: undefined,
    modelFor: undefined,
    draftModel: "",
    modelProblem: undefined,
  });

/** What closes the key form and the model form, and empties their fields. */
const CLOSED_FORMS = Object.freeze({
  keyFor: undefined,
  draftKey: "",
  keyProblem: undefined,
  modelFor: undefined,
  draftModel: "",
  modelProblem: undefined,
});

export interface ProviderConnectionActions {
  /** Chooses a kind of the form; another value changes nothing. */
  readonly editKind: (kind: string) => void;
  /** Changes the label of the form, and ends its problem. */
  readonly editLabel: (text: string) => void;
  /**
   * Registers a connection with the form's kind and its label, trimmed
   * (`providerConnectionLabelToSend`), once the label passes
   * `providerConnectionLabelPrompt`, and keeps the problem otherwise;
   * empties the field once the main process confirmed it. While an action
   * runs, nothing happens. Resolves once the view shows how it ended; never
   * rejects.
   */
  readonly register: () => Promise<void>;
  /** Opens the question before removing a connection that the model lists. */
  readonly askRemove: (row: ProviderConnectionRow) => void;
  /**
   * Opens the empty key form of a connection that the model lists, with
   * its model chosen in the select when it has one, and none otherwise.
   */
  readonly askKey: (row: ProviderConnectionRow) => void;
  /** Changes the key field, and ends its problem. */
  readonly editKey: (text: string) => void;
  /**
   * Chooses a model in the open key form or model form, and ends its
   * problem; any value is kept, and checked when it is sent.
   */
  readonly editModel: (model: string) => void;
  /**
   * Sends the key of the form, trimmed (`providerKeyToSend`), once it passes
   * `providerKeyPrompt`, with the chosen model for a connection whose kind
   * needs one, once it passes `providerModelPrompt` (null for a kind that
   * needs none); the key field is emptied first in every case, so the key is
   * held no longer than this call. Closes the form once the main process stored it. While an action
   * runs, nothing happens. Never rejects.
   */
  readonly saveKey: () => Promise<void>;
  /** Closes the key form and empties its fields. */
  readonly cancelKey: () => void;
  /**
   * Opens the model form of a listed connection whose key is stored
   * (`modelAction`), to change its model, among its own kind's, without
   * the key.
   */
  readonly askModel: (row: ProviderConnectionRow) => void;
  /**
   * Sends the model of the model form once it passes `providerModelPrompt`,
   * and closes the form once the main process stored it. While an action
   * runs, nothing happens. Never rejects.
   */
  readonly saveModel: () => Promise<void>;
  /** Closes the model form. */
  readonly cancelModel: () => void;
  /** Opens the question before removing a listed connection's API key. */
  readonly askRemoveKey: (row: ProviderConnectionRow) => void;
  /**
   * Checks a listed connection whose key and model are stored (`mayCheck`)
   * against its provider, and keeps the sentence of what it answered. The
   * list changes with the state that the main process sends, never with
   * this answer. While an action runs, nothing happens. Never rejects.
   */
  readonly check: (row: ProviderConnectionRow) => Promise<void>;
  /**
   * Runs the open question: removes the connection, or its key. Resolves to
   * true when the main process removed the connection, so that the focus
   * can leave its button.
   */
  readonly confirm: () => Promise<boolean>;
  /** Closes the open question without the removal. */
  readonly cancel: () => void;
  /**
   * Follows the section's model, which the section passes after every
   * render with the `kind` of its view: a sign-out drops the question, the
   * fields, the key form, and the last sentence, which belonged to the
   * device that left, and the question and the key form end once their
   * connection is no longer listed. The question also ends once its
   * connection is called something else: the number of a repeated name can
   * move to another one, and the person confirms the text that they see. The
   * first model that is not `pending` also shows a sentence that waited for
   * the section (`screenLeft`).
   */
  readonly follow: (
    model: ProviderConnectionsModel,
    kind?: ProviderConnectionSectionView["kind"],
  ) => void;
  /**
   * Passes the text of the key field on to the section, now and with every
   * change, until the returned function is called. The shell shows no key
   * that is typed, so that none is left in what it holds.
   */
  readonly followKey: (onKey: (text: string) => void) => () => void;
  /**
   * The shell no longer shows the section: the question, the fields, the
   * open form with a typed key, and the sentence that the section showed
   * end. While an action runs, nothing else starts, and its sentence waits
   * until the section follows the connections again, with the wait of a
   * refusal counted from the answer.
   */
  readonly screenLeft: () => void;
  /**
   * Follows the account status, because the connections are followed only
   * while the section is shown: a sign-out and a sign-in as another device
   * end the same as a sign-out in `follow`, also the sentence of an action
   * whose answer is still on its way.
   */
  readonly accountChanged: (account: AccountView) => void;
}

/**
 * The actions of the section: one at a time, each sent once and never again
 * on its own. The list changes only with the states that the main process
 * sends, never from an answer. An answer that comes after a sign-out shows
 * no sentence. The shell holds the actions, so that they outlive the
 * section (`screenLeft`). `now` is the renderer's clock in milliseconds,
 * for the time of an answer.
 */
export function createProviderConnectionActions(
  bridge: Pick<
    ProviderConnectionsBridge,
    "register" | "remove" | "saveKey" | "setModel" | "removeKey" | "check"
  >,
  onView: (view: ProviderConnectionActionsView) => void,
  now: () => number = Date.now,
): ProviderConnectionActions {
  let view = IDLE_PROVIDER_CONNECTION_ACTIONS;
  let model: ProviderConnectionsModel | undefined;
  /** Grows with every sign-out. */
  let generation = 0;
  /** The signed-in device; undefined before the first account status. */
  let signedIn: string | null | undefined;
  /** Whether the section is not shown, so that a sentence waits. */
  let away = false;
  /** Grows whenever the person leaves the section. */
  let visit = 0;
  /**
   * How the sentence reads some milliseconds after its answer, and the time
   * of that answer, when it came while the section was not shown; undefined
   * for any other sentence.
   */
  let late:
    | { readonly say: (passed: number) => string; readonly at: number }
    | undefined;
  /** Gets the text of the key field, while the section follows it. */
  let onKey: ((text: string) => void) | undefined;
  const show = (change: Partial<ProviderConnectionActionsView>) => {
    const keyBefore = view.draftKey;
    view = Object.freeze({ ...view, ...change });
    if (view.draftKey !== keyBefore) {
      onKey?.(view.draftKey);
    }
    // The status paragraph gets the sentence after it is on the page: only
    // then does a screen reader announce it.
    onView(
      away && view.message !== undefined
        ? Object.freeze({ ...view, message: undefined })
        : view,
    );
  };

  /** The device that was signed in is no longer: everything of it ends. */
  function endSession(): void {
    generation += 1;
    show({
      ...CLOSED_FORMS,
      message: undefined,
      question: undefined,
      draftLabel: "",
      labelProblem: undefined,
    });
  }

  const listed = (row: ProviderConnectionRow): boolean =>
    model?.rows?.some(
      (shown) => shown.id === row.id && shown.label === row.label,
    ) === true;
  const targetOf = (row: ProviderConnectionRow): ProviderConnectionTarget =>
    Object.freeze({
      id: row.id,
      label: row.label,
      kind: row.kind,
      kindName: row.kindName,
      needsModel: row.needsModel,
    });
  const questionOf = (
    row: ProviderConnectionRow,
    action: ProviderConnectionQuestion["action"],
  ): ProviderConnectionQuestion => Object.freeze({ ...targetOf(row), action });

  async function run<T extends { readonly outcome: string }>(
    call: () => Promise<T>,
    describe: (result: T) => string,
    failed: string,
    happened: (result: T) => boolean,
  ): Promise<boolean> {
    show({ running: true, message: undefined, question: undefined });
    const started = generation;
    const startVisit = visit;
    let say: (passed: number) => string;
    let ok = false;
    try {
      const result = await call();
      ok = happened(result);
      say = (passed) => describe(afterWait(result, passed));
    } catch {
      say = () => `${failed} ${PROVIDER_CONNECTION_NOT_SENT}`;
    }
    const still = generation === started;
    late = away ? { say, at: now() } : undefined;
    show({ running: false, message: still ? say(0) : undefined });
    // The forms and the pressed button went as the person left the section.
    return still && ok && visit === startVisit;
  }

  return Object.freeze({
    editKind: (kind: string) => {
      const chosen = PROVIDER_KINDS_OFFERED.find((offered) => offered === kind);
      if (chosen !== undefined && chosen !== view.draftKind) {
        show({ draftKind: chosen });
      }
    },
    editLabel: (text: string) => {
      show({ draftLabel: text, labelProblem: undefined });
    },
    register: async () => {
      if (view.running) {
        return;
      }
      const label = providerConnectionLabelToSend(view.draftLabel);
      const problem = providerConnectionLabelPrompt(label);
      if (problem !== undefined) {
        show({ labelProblem: problem });
        return;
      }
      const kind = view.draftKind;
      const done = await run(
        () => bridge.register(kind, label),
        describeRegisterProviderConnection,
        PROVIDER_CONNECTION_NOT_DONE_MESSAGES.register,
        (result) => result.outcome === "ok",
      );
      if (done) {
        show({ draftLabel: "" });
      }
    },
    askRemove: (row: ProviderConnectionRow) => {
      if (!view.running && listed(row)) {
        show({ question: questionOf(row, "remove") });
      }
    },
    askKey: (row: ProviderConnectionRow) => {
      if (!view.running && listed(row)) {
        show({
          ...CLOSED_FORMS,
          keyFor: targetOf(row),
          // The person's own earlier choice, never a default.
          draftModel: row.needsModel ? (row.model ?? "") : "",
          question: undefined,
        });
      }
    },
    editKey: (text: string) => {
      if (view.keyFor !== undefined) {
        show({ draftKey: text, keyProblem: undefined });
      }
    },
    editModel: (model: string) => {
      if (view.keyFor !== undefined || view.modelFor !== undefined) {
        show({ draftModel: model, modelProblem: undefined });
      }
    },
    saveKey: async () => {
      const target = view.keyFor;
      if (view.running || target === undefined) {
        return;
      }
      const key = providerKeyToSend(view.draftKey);
      const problem = providerKeyPrompt(key);
      const model = target.needsModel ? view.draftModel : null;
      const modelProblem =
        model === null ? undefined : providerModelPrompt(target.kind, model);
      // The field is emptied before anything is sent, also when the key is
      // not sent: the person pastes it again.
      show({ draftKey: "", keyProblem: problem, modelProblem });
      if (problem !== undefined || modelProblem !== undefined) {
        return;
      }
      const done = await run(
        () => bridge.saveKey(target.id, key, model),
        describeSaveProviderKey,
        PROVIDER_CONNECTION_NOT_DONE_MESSAGES.saveKey,
        (result) => result.outcome === "ok",
      );
      if (done && view.keyFor?.id === target.id) {
        show(CLOSED_FORMS);
      }
    },
    cancelKey: () => {
      if (view.keyFor !== undefined || view.draftKey !== "") {
        show(CLOSED_FORMS);
      }
    },
    askModel: (row: ProviderConnectionRow) => {
      if (!view.running && listed(row) && row.modelAction !== null) {
        show({
          ...CLOSED_FORMS,
          modelFor: targetOf(row),
          draftModel: row.model ?? "",
          question: undefined,
        });
      }
    },
    saveModel: async () => {
      const target = view.modelFor;
      if (view.running || target === undefined) {
        return;
      }
      const model = view.draftModel;
      const modelProblem = providerModelPrompt(target.kind, model);
      if (modelProblem !== undefined) {
        show({ modelProblem });
        return;
      }
      const done = await run(
        () => bridge.setModel(target.id, model),
        describeSetProviderModel,
        PROVIDER_CONNECTION_NOT_DONE_MESSAGES.setModel,
        (result) => result.outcome === "ok",
      );
      if (done && view.modelFor?.id === target.id) {
        show(CLOSED_FORMS);
      }
    },
    cancelModel: () => {
      if (view.modelFor !== undefined) {
        show(CLOSED_FORMS);
      }
    },
    askRemoveKey: (row: ProviderConnectionRow) => {
      if (!view.running && listed(row)) {
        show({ question: questionOf(row, "removeKey") });
      }
    },
    check: async (row: ProviderConnectionRow) => {
      if (view.running || !listed(row) || !row.mayCheck) {
        return;
      }
      await run(
        () => bridge.check(row.id),
        describeCheckProviderConnection,
        PROVIDER_CONNECTION_NOT_DONE_MESSAGES.check,
        // The status carries what it found; nothing else follows from it.
        () => false,
      );
    },
    confirm: async () => {
      const question = view.question;
      if (view.running || question === undefined) {
        return false;
      }
      if (question.action === "removeKey") {
        const done = await run(
          () => bridge.removeKey(question.id),
          describeRemoveProviderKey,
          PROVIDER_CONNECTION_NOT_DONE_MESSAGES.removeKey,
          (result) => result.outcome === "ok",
        );
        // Without its key, the connection has no model to change. While the
        // status is `unknown`, no state says so.
        if (done && view.modelFor?.id === question.id) {
          show(CLOSED_FORMS);
        }
        return false;
      }
      return run(
        () => bridge.remove(question.id),
        describeRemoveProviderConnection,
        PROVIDER_CONNECTION_NOT_DONE_MESSAGES.remove,
        (result) => result.outcome === "ok",
      );
    },
    cancel: () => {
      if (view.question !== undefined) {
        show({ question: undefined });
      }
    },
    follow: (
      next: ProviderConnectionsModel,
      kind: ProviderConnectionSectionView["kind"] = "known",
    ) => {
      if (kind === "pending") {
        return;
      }
      const back = away;
      away = false;
      const left =
        !next.signedIn &&
        (model?.signedIn === true || (back && kind === "known"));
      model = next;
      if (left) {
        endSession();
        return;
      }
      if (back && view.message !== undefined) {
        show({ message: late?.say(now() - late.at) ?? view.message });
      }
      const question = view.question;
      if (
        question !== undefined &&
        next.rows?.some(
          (row) => row.id === question.id && row.label === question.label,
        ) !== true
      ) {
        show({ question: undefined });
      }
      const keyFor = view.keyFor;
      if (
        keyFor !== undefined &&
        next.rows?.some((row) => row.id === keyFor.id) !== true
      ) {
        show(CLOSED_FORMS);
      }
      // The model form ends once its connection is gone or no longer has a
      // stored key whose model can change. `unknown` does not say that the
      // key is gone, only that the device is offline, for example, and
      // storing a model needs no server.
      const modelFor = view.modelFor;
      if (
        modelFor !== undefined &&
        next.rows?.some(
          (row) =>
            row.id === modelFor.id &&
            (row.modelAction !== null || row.status === "unknown"),
        ) !== true
      ) {
        show(CLOSED_FORMS);
      }
    },
    followKey: (next: (text: string) => void) => {
      onKey = next;
      next(view.draftKey);
      return () => {
        if (onKey === next) {
          onKey = undefined;
        }
      };
    },
    screenLeft: () => {
      if (away) {
        return;
      }
      away = true;
      visit += 1;
      model = undefined;
      if (view !== IDLE_PROVIDER_CONNECTION_ACTIONS) {
        show({ ...IDLE_PROVIDER_CONNECTION_ACTIONS, running: view.running });
      }
    },
    accountChanged: (account: AccountView) => {
      const next = signedInDevice(account);
      if (next === undefined) {
        return;
      }
      const before = signedIn;
      signedIn = next;
      if (before !== undefined && before !== null && before !== next) {
        endSession();
      }
    },
  });
}
