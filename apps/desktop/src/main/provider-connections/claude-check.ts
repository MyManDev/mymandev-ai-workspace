// The key check of a Claude connection (#32, the Project Manager's
// decision of 2026-12-22): one request to Anthropic's API with that
// connection's own key, so that the Account screen can say whether the
// provider accepts it instead of only that a key is stored here.
//
// It reuses what a run already uses, and adds no second path:
//
// - the credential loader of a run (provider-keys/credential.ts), so the
//   key is opened only for a connection that the provider connection
//   service lists now, of the kind `claude`, whose removal the server did
//   not confirm, and only for the device signed in now; a removal confirmed
//   while the key was read still withholds the key. Its reasons are this
//   check's refusals, under the names the status already uses: the check
//   invents no second vocabulary.
// - the one hardened client of the Claude adapter
//   (agents/claude-client.ts): no redirect, no cookie or other session
//   credential, no cache, an in-memory Electron session of its own, and
//   the key as that client's own credential header.
// - `CLAUDE_FAILURES` and `claudeFailureOf` for a failed request, so the
//   check reports no code of its own. The one exception is two codes of a
//   `400` that name the key's account rather than the request
//   (`ACCOUNT_CODE_VERDICTS`): the check reads them here, so that what a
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
import Anthropic from "@anthropic-ai/sdk";
import {
  claudeFailureOf,
  type ClaudeFailure,
  type ClaudeModelReadFactory,
} from "../agents/claude-client.ts";
import type {
  ClaudeCredentialFailure,
  LoadClaudeCredential,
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
 * answers. The names are the status's and the service's own: a connection
 * of another kind cannot be checked by this adapter (`unsupported`), a list
 * that is not known is a key that could not be read now (`unreadable`), and
 * every other reason keeps the loader's name.
 */
const CREDENTIAL_REFUSALS = {
  invalid_connection: "invalid",
  not_signed_in: "not_signed_in",
  not_listed: "not_listed",
  not_claude: "unsupported",
  credential_missing: "credential_missing",
  model_missing: "model_missing",
  unreadable: "unreadable",
  credential_unavailable: "unreadable",
} satisfies Record<ClaudeCredentialFailure, ProviderKeyCheckRefusal>;
Object.freeze(CREDENTIAL_REFUSALS);

/**
 * Each code of a failed request and what it says about the key. `aborted`
 * is no verdict: the signal ended the check, and nothing is recorded.
 *
 * - The key itself: `401` and `403`.
 * - The key's organization: `402` and the `429` of a spend limit, which the
 *   key cannot fix. Whether the Models API answers either for a request
 *   that is not billed is not established; the mapping is here so that
 *   such an answer is read rightly if it comes.
 * - The chosen model: `404`, the provider does not offer that model to
 *   this key.
 * - Everything else: the check could not be completed. A `400` or another
 *   `4xx` is this application's own request, not the key, except the codes
 *   of `ACCOUNT_CODE_VERDICTS` and the `400` of a spend limit that the
 *   organization set itself, which has no code to tell it by. A wait, an
 *   overload, or an unreachable host says nothing either.
 */
const REQUEST_VERDICTS = {
  aborted: null,
  provider_auth_failed: "key_refused",
  provider_forbidden: "key_refused",
  provider_billing: "billing_problem",
  provider_spend_limit: "billing_problem",
  provider_model_unavailable: "model_refused",
  provider_context_too_long: "failed",
  provider_rate_limited: "failed",
  provider_overloaded: "failed",
  provider_unavailable: "failed",
  provider_timeout: "failed",
  provider_unreachable: "failed",
  provider_request_invalid: "failed",
  provider_failed: "failed",
} satisfies Record<ClaudeFailure, ProviderCheckVerdict | null>;
Object.freeze(REQUEST_VERDICTS);

/**
 * The codes of a `400` that name the key's account, not the request, with
 * the verdict of each. `@anthropic-ai/sdk` documents both, and exposes the
 * code as the error's `errorCode`, read from the body's
 * `error.details.error_code`. `claudeFailureOf` maps every `400` to
 * `provider_request_invalid`, which is what a run fails with; adding codes
 * to `CLAUDE_FAILURES` would change what a run can fail with, so the check
 * reads these two here instead. A `Map`, so that no property of
 * `Object`'s prototype can answer for a code.
 *
 * - `organization_on_hold`: the provider disabled the key's organization.
 *   The SDK documents it as a hold for trust and safety, not for billing;
 *   it is `billing_problem` because the person's next step is the same:
 *   the account is settled with the provider, and another key would not
 *   help.
 * - `claude_code_key_creator_not_member`: the key belongs to the Claude
 *   Code workspace and the person who created it is no longer a member of
 *   the organization or of that workspace. The key itself is no longer
 *   usable: `key_refused`, another key is needed.
 */
const ACCOUNT_CODE_VERDICTS: ReadonlyMap<string, ProviderCheckVerdict> =
  new Map<string, ProviderCheckVerdict>([
    ["organization_on_hold", "billing_problem"],
    ["claude_code_key_creator_not_member", "key_refused"],
  ]);

/**
 * The verdict of a `400` whose code names the key's account, or null. Only
 * the status and the code are read, never the message. Never throws.
 */
function accountVerdictOf(error: unknown): ProviderCheckVerdict | null {
  try {
    if (!(error instanceof Anthropic.APIError) || error.status !== 400) {
      return null;
    }
    const code: unknown = error.errorCode;
    return typeof code === "string"
      ? (ACCOUNT_CODE_VERDICTS.get(code) ?? null)
      : null;
  } catch {
    return null;
  }
}

export interface ClaudeKeyCheckOptions {
  /**
   * The credential loader of a run (`createClaudeCredentialLoader`), which
   * holds the key store, this device, and the listed connections.
   */
  readonly credentials: LoadClaudeCredential;
  /**
   * The client factory of the Claude adapter
   * (`createAnthropicClientFactory`), the same one that a run's requests go
   * through.
   */
  readonly client: ClaudeModelReadFactory;
}

/**
 * The `CheckProviderKey` of a Claude connection: it loads the connection's
 * credential, sends `readModel` with the chosen model, and answers one
 * verdict, one refusal, or `aborted`. It never rejects.
 */
export function createClaudeKeyCheck(
  options: ClaudeKeyCheckOptions,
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
      const failure = claudeFailureOf(error, signal);
      const verdict =
        failure === "provider_request_invalid"
          ? (accountVerdictOf(error) ?? REQUEST_VERDICTS[failure])
          : REQUEST_VERDICTS[failure];
      return verdict === null
        ? PROVIDER_KEY_CHECK_ABORTED
        : providerCheckVerdict(verdict, credential.model);
    }
    // The verdict names the model that the request named.
    return providerCheckVerdict("accepted", credential.model);
  };
}
