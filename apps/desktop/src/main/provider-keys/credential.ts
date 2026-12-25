// The credential of a Claude connection for a run (#30, the Project
// Manager's decisions of 2026-11-26), and of a Codex connection (#31): its
// API key and the model that the person chose for it on this device, read
// from the provider key store when a run starts and again after each question
// to the agent's owner (#42). It is for the main process only: the executor
// that calls the provider's API holds the key for that run and drops it, also
// before it waits for an answer. No result of a failure holds the key, and
// this module never logs; a failure is one of a closed list of reasons.
//
// There is one loader for each kind, built on the same steps
// (`createKindCredentialLoader`): each refuses a connection of another kind
// with its own reason (`not_claude`, `not_codex`) and a model outside its
// own kind's closed list as `model_missing`, so that a Claude connection
// never hands a key to the Codex executor, nor a Codex one to the Claude
// executor.
//
// There is no default model. A key without a model of the closed list
// (models.ts), such as a key stored before models were chosen, is
// `model_missing`: the run fails, and the Account screen asks the person to
// choose one.
//
// The loader fails closed: it opens a key only for a connection that the
// provider connection service lists now, whose kind is the loader's, and whose
// removal the server did not confirm, and it asks again once the read
// answered, so that a removal confirmed while the key was read still
// withholds the key. A key file that outlived its connection, such as one
// whose deletion failed after a confirmed removal, or the key of a
// connection of another kind is never read for a run.
//
// A list that was not read yet says nothing about a connection: the loader
// waits for it, for a bounded time (`listKnown`), instead of answering
// `not_listed`, because a run fails for good with that answer.
import { isProviderKeyError } from "./errors.ts";
import { checkConnectionId } from "./key-file.ts";
import {
  type ClaudeModel,
  type CodexModel,
  isClaudeModel,
  isCodexModel,
} from "./models.ts";
import type { ProviderKeyStore } from "./store.ts";

/**
 * Why a Claude credential could not be loaded:
 *
 * - `invalid_connection`: the connection ID is not a lowercase UUIDv7.
 * - `not_signed_in`: no signed-in device, or a device ID that is not one,
 *   so no key can be opened.
 * - `not_listed`: the provider connection service does not list the
 *   connection now, or the server confirmed its removal; nothing is read.
 * - `not_claude`: the connection is listed, but of another kind; nothing
 *   is read.
 * - `credential_missing`: no usable key on this device: no key file, or one
 *   that is damaged or bound to another device or connection, as the
 *   connection's status `credential_missing` says.
 * - `model_missing`: a key is stored, but without a model of the closed
 *   list, as the connection's status `model_missing` says.
 * - `unreadable`: the key could not be read now, which may pass later: the
 *   system could not decrypt it, the folder or the file could not be read,
 *   or a newer version of the application wrote it.
 * - `credential_unavailable`: the provider connection service holds no list
 *   of this device's connections yet, also after the wait for it, so
 *   whether the connection is listed is not known; nothing is read. The
 *   executors use this code for every credential that could not be loaded.
 */
export const CLAUDE_CREDENTIAL_FAILURES = Object.freeze([
  "invalid_connection",
  "not_signed_in",
  "not_listed",
  "not_claude",
  "credential_missing",
  "model_missing",
  "unreadable",
  "credential_unavailable",
] as const);
export type ClaudeCredentialFailure =
  (typeof CLAUDE_CREDENTIAL_FAILURES)[number];

/** A loaded credential, or the reason why there is none; never a key in a failure. */
export type ClaudeCredentialResult =
  | {
      readonly ok: true;
      readonly apiKey: string;
      readonly model: ClaudeModel;
    }
  | { readonly ok: false; readonly reason: ClaudeCredentialFailure };

/**
 * Loads the API key and the model of a Claude connection of this device.
 * Decrypts the key file at each call; nothing is cached. Never rejects.
 */
export type LoadClaudeCredential = (
  providerConnectionId: string,
) => Promise<ClaudeCredentialResult>;

/**
 * Why a Codex credential could not be loaded: the reasons of
 * `CLAUDE_CREDENTIAL_FAILURES`, each with the same meaning, with
 * `not_codex` in the place of `not_claude`: the connection is listed, but
 * of another kind; nothing is read. `model_missing` is a key stored without
 * a model of the closed list of Codex models.
 */
export const CODEX_CREDENTIAL_FAILURES = Object.freeze([
  "invalid_connection",
  "not_signed_in",
  "not_listed",
  "not_codex",
  "credential_missing",
  "model_missing",
  "unreadable",
  "credential_unavailable",
] as const);
export type CodexCredentialFailure = (typeof CODEX_CREDENTIAL_FAILURES)[number];

/** A loaded Codex credential, or the reason why there is none; never a key in a failure. */
export type CodexCredentialResult =
  | {
      readonly ok: true;
      readonly apiKey: string;
      readonly model: CodexModel;
    }
  | { readonly ok: false; readonly reason: CodexCredentialFailure };

/**
 * Loads the API key and the model of a Codex connection of this device.
 * Decrypts the key file at each call; nothing is cached. Never rejects.
 */
export type LoadCodexCredential = (
  providerConnectionId: string,
) => Promise<CodexCredentialResult>;

/** What a loader of either kind reads. */
export interface ProviderCredentialLoaderOptions {
  /** The provider key store; only `read` is used. */
  readonly keys: Pick<ProviderKeyStore, "read">;
  /**
   * The ID of the device signed in now, or null; in production
   * `signedInDevice(account.status())` of the grant store. It may throw,
   * which counts as no device.
   */
  readonly deviceId: () => string | null;
  /**
   * The kind of a connection that the provider connection service lists
   * now and whose removal the server did not confirm, or null; in
   * production `connectionKind` of the provider connection service. It may
   * throw, which counts as a connection that is not listed.
   */
  readonly connectionKind: (providerConnectionId: string) => string | null;
  /**
   * Waits until the provider connection service holds a list of this
   * device's connections, and answers whether it does; in production
   * `listKnown` of that service, which bounds the wait. A rejection counts
   * as a list that is not known. Without it, as in tests of the loader
   * alone, `connectionKind` is asked at once.
   */
  readonly listKnown?: () => Promise<boolean>;
}

export type ClaudeCredentialLoaderOptions = ProviderCredentialLoaderOptions;
export type CodexCredentialLoaderOptions = ProviderCredentialLoaderOptions;

/** The reasons that both kinds' loaders give alike. */
type SharedCredentialFailure = Exclude<ClaudeCredentialFailure, "not_claude">;

/**
 * The reason of a key store failure while a credential is read. The
 * connection ID was checked before the read, so an `invalid_binding` can
 * only come from the device ID: a device ID that is not one is no
 * signed-in device whose key can be opened.
 */
function failureOf(error: unknown): SharedCredentialFailure {
  if (isProviderKeyError(error, "invalid_binding")) {
    return "not_signed_in";
  }
  if (
    isProviderKeyError(error, "missing") ||
    isProviderKeyError(error, "corrupt") ||
    isProviderKeyError(error, "bound_elsewhere")
  ) {
    return "credential_missing";
  }
  return "unreadable";
}

/** Whether `providerConnectionId` is a lowercase UUIDv7. */
function isConnectionId(providerConnectionId: string): boolean {
  try {
    checkConnectionId(providerConnectionId);
    return true;
  } catch {
    return false;
  }
}

/**
 * The loader of the connections of `kind`: checks the connection ID and the
 * signed-in device, waits for a list of the connections that is not read
 * yet, checks that the connection is a listed connection of `kind`, then
 * reads the connection's key file for that device, checks the connection's
 * kind again once the read answered, and returns the key and the model, or
 * a fixed reason. A connection of another kind is `notKind`; a stored model
 * that `isModel` refuses is `model_missing`.
 */
function createKindCredentialLoader<
  Model extends string,
  NotKind extends string,
>(
  options: ProviderCredentialLoaderOptions,
  kind: string,
  isModel: (value: unknown) => value is Model,
  notKind: NotKind,
): (
  providerConnectionId: string,
) => Promise<
  | { readonly ok: true; readonly apiKey: string; readonly model: Model }
  | { readonly ok: false; readonly reason: SharedCredentialFailure | NotKind }
> {
  const { keys } = options;
  const failed = (reason: SharedCredentialFailure | NotKind) =>
    Object.freeze({ ok: false as const, reason });

  /** The device signed in now, or null. */
  function signedInNow(): string | null {
    try {
      return options.deviceId();
    } catch {
      return null;
    }
  }

  /** Whether a list of the connections is held, after the wait for it. */
  async function listKnown(): Promise<boolean> {
    try {
      return options.listKnown === undefined || (await options.listKnown());
    } catch {
      return false;
    }
  }

  /** Why the connection is not a listed connection of `kind` now, or null. */
  function kindRefusal(
    providerConnectionId: string,
  ): "not_listed" | NotKind | null {
    let listed: string | null;
    try {
      listed = options.connectionKind(providerConnectionId);
    } catch {
      listed = null;
    }
    if (listed === null) {
      return "not_listed";
    }
    return listed === kind ? null : notKind;
  }

  return async (providerConnectionId: string) => {
    if (!isConnectionId(providerConnectionId)) {
      return failed("invalid_connection");
    }
    const deviceId = signedInNow();
    if (deviceId === null) {
      return failed("not_signed_in");
    }
    if (!(await listKnown())) {
      // A sign-out or another device ends the wait as well.
      return failed(
        signedInNow() === deviceId ? "credential_unavailable" : "not_signed_in",
      );
    }
    const before = kindRefusal(providerConnectionId);
    if (before !== null) {
      return failed(before);
    }
    let credential: Awaited<ReturnType<ProviderKeyStore["read"]>>;
    try {
      credential = await keys.read({ deviceId, providerConnectionId });
    } catch (error) {
      return failed(failureOf(error));
    }
    // The read waits for the store's queue and the system's decryption: a
    // removal that the server confirmed meanwhile must not hand out the key.
    const after = kindRefusal(providerConnectionId);
    if (after !== null) {
      return failed(after);
    }
    if (!isModel(credential.model)) {
      return failed("model_missing");
    }
    return Object.freeze({
      ok: true as const,
      apiKey: credential.key,
      model: credential.model,
    });
  };
}

/**
 * The `loadClaudeCredential` of the main process: checks the connection ID,
 * the signed-in device, and that the connection is a listed Claude
 * connection, then reads the connection's key file for that device, checks
 * the connection's kind again once the read answered, and returns the key
 * and the model, or a fixed reason.
 */
export function createClaudeCredentialLoader(
  options: ClaudeCredentialLoaderOptions,
): LoadClaudeCredential {
  return createKindCredentialLoader(
    options,
    "claude",
    isClaudeModel,
    "not_claude",
  );
}

/**
 * The `loadCodexCredential` of the main process: the same steps as
 * `createClaudeCredentialLoader` for a listed Codex connection and a model of
 * the closed list of Codex models; a connection of another kind is
 * `not_codex`.
 */
export function createCodexCredentialLoader(
  options: CodexCredentialLoaderOptions,
): LoadCodexCredential {
  return createKindCredentialLoader(
    options,
    "codex",
    isCodexModel,
    "not_codex",
  );
}
