// Checking a provider connection's key against its provider (#32, the
// Project Manager's decision of 2026-12-22), provider-neutral: the
// vocabulary of what one check found, and the seam through which the
// provider connection service reaches each kind's own adapter.
//
// The decision of 2026-12-22: checking a key against the provider is the
// connection owner's own device-local setup action, not a `provider.use`
// action. `provider.use` governs an *agent's* use of a connection for a
// run: it is checked before `queued -> running` (D13) and again before
// every request of a run. A person testing their own key on their own
// device is not an agent run, so the check asks the permission enforcement
// point nothing and needs no capability and no grant. It is still a request
// that goes to the provider, so it goes through the same hardened request
// path as a run's requests, and is recorded as they are: what it found is
// kept as one fixed code (its verdict, check-store.ts), and a failure is
// logged as a fixed sentence, never with the provider's text. A run's
// allowed request writes no enforcement record either; only a denial of
// `provider.use` does, and a check has no capability to deny.
//
// A check never returns a key, a provider's text, or a response body: an
// adapter maps the provider's answer to one verdict of
// `PROVIDER_CHECK_VERDICTS` and nothing else crosses this seam.
import type { ProviderConnection } from "@mymandev/protocol";

/**
 * What a completed check found, a closed list. Each case is one that the
 * person acts on differently; see `providerConnectionStatus` in service.ts,
 * which turns a verdict into the connection's status.
 *
 * - `accepted`: the provider answered the check's request. It recognises
 *   the key and, for a kind that needs a model, offers the chosen model to
 *   it. It says nothing of billing or spend limits: the check's request is
 *   not billed, and the provider checks those when a run's request is.
 * - `key_refused`: the provider refused the key itself, or refused to let
 *   it do this (`provider_auth_failed`, `provider_forbidden` of
 *   `CLAUDE_FAILURES` and `CODEX_FAILURES`). Another key is needed.
 * - `billing_problem`: the provider took the key and refused the request
 *   for the key's organization (`provider_billing`, and for Claude
 *   `provider_spend_limit`). The key is not the problem; a new key would
 *   not help. A check answers it only if the provider answers the check's
 *   own request with one of those codes, which is not established for
 *   every request a check may send; an `accepted` is therefore no proof
 *   that there is none.
 * - `model_refused`: the provider does not offer the chosen model to this
 *   key (`provider_model_unavailable`). Another model is needed, not
 *   another key.
 * - `failed`: the check could not be completed, and says nothing about the
 *   key: unreachable, timed out, rate limited, overloaded, the provider's
 *   service unavailable, or a request that the provider refused as
 *   malformed, which is this application's own fault and never the key's.
 */
export const PROVIDER_CHECK_VERDICTS = Object.freeze([
  "accepted",
  "key_refused",
  "billing_problem",
  "model_refused",
  "failed",
] as const);
export type ProviderCheckVerdict = (typeof PROVIDER_CHECK_VERDICTS)[number];

/**
 * Why an adapter sent no request, a closed list. These are the reasons of
 * the credential that a run reads (`CLAUDE_CREDENTIAL_FAILURES` and
 * `CODEX_CREDENTIAL_FAILURES` of provider-keys/credential.ts), under the
 * names that the connection's own status and the service's other refusals
 * already use: the check invents no second vocabulary for a condition that
 * is named already.
 *
 * - `invalid`: the connection ID is not one.
 * - `not_signed_in`: no signed-in device, so no key can be opened.
 * - `not_listed`: the connection is not listed now, or the server
 *   confirmed its removal, also when that happened while the key was read.
 * - `unsupported`: the connection's kind has no adapter in this build, so
 *   nothing can be sent for it.
 * - `credential_missing`: no usable key on this device, as the status
 *   `credential_missing` says.
 * - `model_missing`: a key without a model of the closed list, as the
 *   status `model_missing` says.
 * - `unreadable`: the key could not be read now, which may pass later.
 */
export const PROVIDER_KEY_CHECK_REFUSALS = Object.freeze([
  "invalid",
  "not_signed_in",
  "not_listed",
  "unsupported",
  "credential_missing",
  "model_missing",
  "unreadable",
] as const);
export type ProviderKeyCheckRefusal =
  (typeof PROVIDER_KEY_CHECK_REFUSALS)[number];

/**
 * What one check answered: a verdict of the provider, a refusal that sent
 * nothing, or `aborted` (the signal ended it: the service closed, the
 * device left, or the connection is gone), whose answer is dropped and
 * never recorded.
 *
 * A verdict carries the model that the adapter's request named, as text,
 * or null for a kind with no model to choose: the verdict is the
 * provider's answer for that model, so the service records that one, not
 * the model that it last read from the key file itself.
 */
export type ProviderKeyCheckAnswer =
  | {
      readonly answer: "verdict";
      readonly verdict: ProviderCheckVerdict;
      readonly model: string | null;
    }
  | { readonly answer: "refused"; readonly reason: ProviderKeyCheckRefusal }
  | { readonly answer: "aborted" };

/** The connection whose key is checked. It never carries a key. */
export interface ProviderKeyCheckTarget {
  readonly providerConnectionId: string;
  /** The kind of the connection as the list holds it now. */
  readonly kind: ProviderConnection["kind"];
}

/**
 * Sends one request to the provider with the connection's key and answers
 * what it found. `signal` ends it. Never rejects, never returns a key, and
 * never returns the provider's own text.
 */
export type CheckProviderKey = (
  target: ProviderKeyCheckTarget,
  signal: AbortSignal,
) => Promise<ProviderKeyCheckAnswer>;

export const PROVIDER_KEY_CHECK_ABORTED: ProviderKeyCheckAnswer = Object.freeze(
  { answer: "aborted" },
);

/** The answer of a completed check, for the model that its request named. */
export function providerCheckVerdict(
  verdict: ProviderCheckVerdict,
  model: string | null,
): ProviderKeyCheckAnswer {
  return Object.freeze({ answer: "verdict", verdict, model });
}

/** The answer of a check that sent nothing. */
export function providerKeyCheckRefused(
  reason: ProviderKeyCheckRefusal,
): ProviderKeyCheckAnswer {
  return Object.freeze({ answer: "refused", reason });
}

const UNSUPPORTED = providerKeyCheckRefused("unsupported");

/**
 * One check for every kind, from the adapter of each: a kind with no
 * adapter in this build answers `unsupported` and sends nothing, as a
 * queued run of such a kind fails with `no_executor`. A `Map`, as the run
 * executor registry is, so that no property of `Object`'s prototype can
 * answer for a kind. An adapter that rejects is left to reject: the
 * service answers `failed` for it, because a rejection says nothing about
 * the key and its error may hold the provider's text, which must never
 * become a verdict.
 */
export function createProviderKeyCheckRegistry(
  checks: Readonly<Record<string, CheckProviderKey>>,
): CheckProviderKey {
  const byKind = new Map<string, CheckProviderKey>(Object.entries(checks));
  return async (target, signal) => {
    const check = byKind.get(target.kind);
    return check === undefined ? UNSUPPORTED : check(target, signal);
  };
}
