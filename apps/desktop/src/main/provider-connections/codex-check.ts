// The key check of a Codex connection (#32, the Project Manager's decision
// of 2026-12-22): one request to OpenAI's API with that connection's own
// key, so that the Account screen can say whether the provider accepts it
// instead of only that a key is stored here. It is the sibling of
// claude-check.ts and takes the same steps.
//
// It reuses what a run already uses, and adds no second path:
//
// - the credential loader of a run (provider-keys/credential.ts), so the
//   key is opened only for a connection that the provider connection
//   service lists now, of the kind `codex`, whose removal the server did
//   not confirm, and only for the device signed in now; a removal confirmed
//   while the key was read still withholds the key. Its reasons are this
//   check's refusals, under the names the status already uses: the check
//   invents no second vocabulary.
// - the one hardened client of the Codex adapter (agents/codex-client.ts):
//   no redirect, no cookie or other session credential, no cache, the
//   in-memory Electron session that every provider request uses, the key
//   as that client's own bearer credential, and no organization or project
//   header.
// - `CODEX_FAILURES` and `codexFailureOf` for a failed request, so the
//   check reports no code of its own. The one exception is the code of a
//   `403` that refuses the place the request came from rather than the key
//   (`FORBIDDEN_CODE_VERDICTS`): the check reads it here, so that what a
//   run can fail with stays as it is.
//
// The key reaches the client factory and nothing else: it is held in one
// local for one request, never returned, kept, or logged, and the request's
// answer is dropped. The provider's own text is read for nothing: only the
// error's status and code are, as a run's request reads them.
//
// The check is the person's own setup action on their own device, not an
// agent's `provider.use`: it asks the permission enforcement point nothing.
// See key-check.ts for that decision and its reasoning.
//
// It has not been tried against OpenAI's real API: the tests use a fake
// `fetch` or a fake client.
import OpenAI from "openai";
import {
  codexFailureOf,
  type CodexFailure,
  type CodexModelReadFactory,
} from "../agents/codex-client.ts";
import type {
  CodexCredentialFailure,
  LoadCodexCredential,
} from "../provider-keys/credential.ts";
import {
  type CheckProviderKey,
  PROVIDER_KEY_CHECK_ABORTED,
  type ProviderCheckVerdict,
  providerCheckVerdict,
  providerKeyCheckRefused,
  type ProviderKeyCheckRefusal,
} from "./key-check.ts";

/**
 * Each reason why no credential was loaded and the refusal that the check
 * answers, as for a Claude connection: a connection of another kind cannot
 * be checked by this adapter (`unsupported`), a list that is not known is a
 * key that could not be read now (`unreadable`), and every other reason
 * keeps the loader's name.
 */
const CREDENTIAL_REFUSALS = {
  invalid_connection: "invalid",
  not_signed_in: "not_signed_in",
  not_listed: "not_listed",
  not_codex: "unsupported",
  credential_missing: "credential_missing",
  model_missing: "model_missing",
  unreadable: "unreadable",
  credential_unavailable: "unreadable",
} satisfies Record<CodexCredentialFailure, ProviderKeyCheckRefusal>;
Object.freeze(CREDENTIAL_REFUSALS);

/**
 * Each code of a failed request and what it says about the key, as for a
 * Claude connection. `aborted` is no verdict: the signal ended the check,
 * and nothing is recorded.
 *
 * - The key itself: `401` and `403`, except the `403` of
 *   `FORBIDDEN_CODE_VERDICTS`.
 * - The key's organization: `402` and the `429` whose code is
 *   `insufficient_quota` (`provider_billing`), which the key cannot fix.
 *   Whether the Models API answers either for a request that is not billed
 *   is not established; the mapping is here so that such an answer is read
 *   rightly if it comes. No other code is read as billing: as
 *   codex-client.ts says, a code whose status and meaning for this API
 *   cannot be checked is not mapped.
 * - The chosen model: `404`, the provider does not offer that model to
 *   this key.
 * - Everything else: the check could not be completed. A `400` or another
 *   `4xx` is this application's own request, not the key, and a wait, an
 *   unavailable service, or an unreachable host says nothing either.
 *
 * OpenAI's API has no `529` and this adapter no spend-limit code, so
 * `CODEX_FAILURES` has neither `provider_overloaded` nor
 * `provider_spend_limit`, and neither is here.
 */
const REQUEST_VERDICTS = {
  aborted: null,
  provider_auth_failed: "key_refused",
  provider_forbidden: "key_refused",
  provider_billing: "billing_problem",
  provider_model_unavailable: "model_refused",
  provider_context_too_long: "failed",
  provider_rate_limited: "failed",
  provider_unavailable: "failed",
  provider_timeout: "failed",
  provider_unreachable: "failed",
  provider_request_invalid: "failed",
  provider_failed: "failed",
} satisfies Record<CodexFailure, ProviderCheckVerdict | null>;
Object.freeze(REQUEST_VERDICTS);

/**
 * The codes of a `403` that say nothing about the key, with the verdict of
 * each. `codexFailureOf` maps every `403` to `provider_forbidden`, which is
 * what a run fails with; the check reads these here instead, so that
 * `CODEX_FAILURES` stays as it is. A `Map`, so that no property of
 * `Object`'s prototype can answer for a code.
 *
 * - `unsupported_country_region_territory`: OpenAI's answer to a request
 *   from a country, region, or territory that it does not serve. It refuses
 *   where the request came from, not the key: another key would be refused
 *   the same way, so the check could not be completed (`failed`) rather
 *   than `key_refused`.
 */
const FORBIDDEN_CODE_VERDICTS: ReadonlyMap<string, ProviderCheckVerdict> =
  new Map<string, ProviderCheckVerdict>([
    ["unsupported_country_region_territory", "failed"],
  ]);

/**
 * The verdict of a `403` whose code says nothing about the key, or null.
 * Only the error's class, its status, and its code are read, never the
 * message. Never throws.
 */
function forbiddenVerdictOf(error: unknown): ProviderCheckVerdict | null {
  try {
    if (!(error instanceof OpenAI.APIError) || error.status !== 403) {
      return null;
    }
    const code: unknown = error.code;
    return typeof code === "string"
      ? (FORBIDDEN_CODE_VERDICTS.get(code) ?? null)
      : null;
  } catch {
    return null;
  }
}

export interface CodexKeyCheckOptions {
  /**
   * The credential loader of a run (`createCodexCredentialLoader`), which
   * holds the key store, this device, and the listed connections.
   */
  readonly credentials: LoadCodexCredential;
  /**
   * The client factory of the Codex adapter (`createOpenAIClientFactory`),
   * the same one that a run's requests go through.
   */
  readonly client: CodexModelReadFactory;
}

/**
 * The `CheckProviderKey` of a Codex connection: it loads the connection's
 * credential, sends `readModel` with the chosen model, and answers one
 * verdict, one refusal, or `aborted`. It never rejects.
 */
export function createCodexKeyCheck(
  options: CodexKeyCheckOptions,
): CheckProviderKey {
  return async (target, signal) => {
    if (signal.aborted) {
      return PROVIDER_KEY_CHECK_ABORTED;
    }
    const credential = await options.credentials(target.providerConnectionId);
    if (!credential.ok) {
      return providerKeyCheckRefused(CREDENTIAL_REFUSALS[credential.reason]);
    }
    if (signal.aborted) {
      // Nothing is sent with a key whose check the signal already ended.
      return PROVIDER_KEY_CHECK_ABORTED;
    }
    try {
      // The key reaches the factory of this one client and nothing else.
      await options.client(credential.apiKey).readModel(credential.model, {
        signal,
      });
    } catch (error) {
      // Only the status and the code of the error are read, never its text.
      const failure = codexFailureOf(error, signal);
      const verdict =
        failure === "provider_forbidden"
          ? (forbiddenVerdictOf(error) ?? REQUEST_VERDICTS[failure])
          : REQUEST_VERDICTS[failure];
      return verdict === null
        ? PROVIDER_KEY_CHECK_ABORTED
        : providerCheckVerdict(verdict, credential.model);
    }
    // The verdict names the model that the request named.
    return providerCheckVerdict("accepted", credential.model);
  };
}
