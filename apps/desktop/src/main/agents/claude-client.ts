// The client of the Claude adapter (#30; the Project Manager's decisions of
// 2026-11-26: the official `@anthropic-ai/sdk`, pinned exactly, a
// dependency of the desktop only). The executor (`claude-executor.ts`)
// talks to Claude only through `ClaudeMessages`, so that its tests use a
// fake client and never reach the network; `createAnthropicClientFactory`
// builds the real one with the SDK.
//
// The API key of a run reaches only the SDK's client of that run. The
// client is built with every option that the SDK would otherwise read from
// the environment set in code, so that no environment variable of this
// machine moves the key to another host, logs a request, or traces one:
// the base URL is Anthropic's own, logging is off with a logger that
// writes nothing, and OpenTelemetry is off. The SDK merges the headers of
// `ANTHROPIC_CUSTOM_HEADERS` into every request, after the credential's,
// and has no option that turns that off; the client's own `defaultHeaders`
// win over them, so the credential headers are set there
// (`credentialHeaders`), and an environment variable cannot replace the
// run's key with another credential. Its other headers still go with the
// request, which goes to Anthropic's API with the run's key all the same.
// The hardening that every provider adapter shares, the options of each
// request and the session that sends it, is one copy in
// `provider-request.ts`. This module is where that hardening is applied for
// Claude: `createAnthropicClientFactory` wraps the `fetch` it was given, or
// the global `fetch` it falls back to, in `withWholeAnswer`, so that the
// time limit of a request covers its answer's body, and in
// `withProviderRequestOptions` last, and hands the result to the SDK's own
// `fetch` option, whose type checks the hand-off (`ClaudeFetch`).
// A failure is mapped to a code of `CLAUDE_FAILURES` (`claudeFailureOf`);
// the SDK's error, whose message is the provider's text, is never read for
// anything but that code.
//
// The same client serves the key check of the Account screen (#32,
// provider-connections/claude-check.ts): `readModel` is its one request,
// with the checked connection's own key, through this same hardened path,
// with a short timeout and no retry because a person is waiting. There is
// therefore one way to the provider and no second one to harden.
import Anthropic from "@anthropic-ai/sdk";
import {
  withProviderRequestOptions,
  withWholeAnswer,
} from "./provider-request.ts";

/** Anthropic's API, set in code so that `ANTHROPIC_BASE_URL` is never read. */
export const ANTHROPIC_API_ORIGIN = "https://api.anthropic.com";

/**
 * The retries of the SDK for a request that failed with `408`, `409`,
 * `429`, a `5xx`, or a lost connection, also one that is lost while a good
 * answer arrives (`withWholeAnswer`) (its default; default until the
 * Project Manager decides, #450).
 */
export const CLAUDE_MAX_RETRIES = 2;

/**
 * The time that one request may take until its whole answer is here,
 * retries not included, in milliseconds: the SDK's default of 10 minutes
 * (default until the Project Manager decides, #450). A request that reached
 * it is retried as one whose connection was lost.
 */
export const CLAUDE_REQUEST_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * The time that the key check's one request may take until its whole answer
 * is here, in milliseconds. A person is waiting for it, so it is far
 * shorter than a run's request (default until the Project Manager decides,
 * #450).
 */
export const CLAUDE_KEY_CHECK_TIMEOUT_MS = 15 * 1000;

/**
 * The key check's request is not retried: a person pressed a button and is
 * waiting, and a `429` or a `5xx` is itself the answer that the check could
 * not be completed.
 */
export const CLAUDE_KEY_CHECK_MAX_RETRIES = 0;

/** The Messages API as the executor uses it: one request, not streamed. */
export interface ClaudeMessages {
  /**
   * Sends one request. `signal` aborts it: the promise then rejects with
   * the SDK's `APIUserAbortError`.
   */
  readonly create: (
    params: Anthropic.MessageCreateParamsNonStreaming,
    options: { readonly signal: AbortSignal },
  ) => Promise<Anthropic.Message>;
}

/**
 * The Models API as the key check uses it (#32): `GET /v1/models/{model}`,
 * the cheapest request of this SDK that proves that the provider accepts a
 * key. It is authenticated like every other request, sends no body, and
 * runs no model: it consumes no tokens and is not billed. It names the
 * chosen model too, and a `404` means that the provider does not offer
 * that model to this key, so that case is told apart from a key that is
 * refused. It does not establish that the key's account can pay for a
 * request: billing and spend limits are checked when a billed request is
 * sent. `client.messages.create` would prove that too, and be billed;
 * `client.messages.countTokens` is not billed either but is a `POST` with
 * a body. The answer's body is discarded: nothing of the provider's own
 * text ever leaves the adapter.
 */
export interface ClaudeModelRead {
  /**
   * Reads one model of the key's organization. Resolves when the provider
   * answered it; rejects with the SDK's error otherwise, which
   * `claudeFailureOf` maps to a code. `signal` aborts it.
   */
  readonly readModel: (
    model: string,
    options: { readonly signal: AbortSignal },
  ) => Promise<void>;
}

/** Builds the client of one run with its API key. */
export type ClaudeClientFactory = (apiKey: string) => ClaudeMessages;

/** Builds the client of one key check with the connection's API key. */
export type ClaudeModelReadFactory = (apiKey: string) => ClaudeModelRead;

/**
 * The client that `createAnthropicClientFactory` builds: a run's requests
 * and a key check's one request go through the same hardened client, so
 * there is one path to the provider and no second one to harden.
 */
export type ClaudeProviderClient = ClaudeMessages & ClaudeModelRead;

/** Builds a client of a run, or the one of a key check, with its API key. */
export type ClaudeProviderClientFactory = (
  apiKey: string,
) => ClaudeProviderClient;

/** The `fetch` of the SDK's options. */
export type ClaudeFetch = NonNullable<
  ConstructorParameters<typeof Anthropic>[0]
>["fetch"];

export interface AnthropicClientFactoryOptions {
  /**
   * The `fetch` that the SDK uses, for example the `fetch` of the provider
   * requests' Electron session (`providerSessionFetch`) through
   * `providerFetchFrom`, so that the system's proxy applies. Without it, the
   * global `fetch`. Either way, each request goes with
   * `PROVIDER_REQUEST_OPTIONS`.
   *
   * Its type stays the SDK's own, never `ProviderFetch`: that is what makes
   * the compiler check the hand-off between the shared shape and this SDK's,
   * in both directions. Typing it as `ProviderFetch` would read as a tidy-up
   * and would quietly delete the check (`claude-client.test.ts` holds both
   * directions so that it cannot).
   */
  readonly fetch?: ClaudeFetch;
}

/**
 * The credential headers of a run's client: the run's key as the bearer
 * credential, as the SDK sends it, and no `X-Api-Key`. As the client's
 * `defaultHeaders` they win over the headers of `ANTHROPIC_CUSTOM_HEADERS`,
 * whatever their case, which the SDK would otherwise send after the key's
 * own header.
 */
function credentialHeaders(apiKey: string): Record<string, string | null> {
  return { Authorization: `Bearer ${apiKey}`, "X-Api-Key": null };
}

const SILENT_LOGGER = Object.freeze({
  error: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
});

/**
 * The factory of the real clients. Each call builds a new SDK client that
 * holds the key; nothing keeps it after the run.
 */
export function createAnthropicClientFactory(
  options: AnthropicClientFactoryOptions = {},
): ClaudeProviderClientFactory {
  return (apiKey: string): ClaudeProviderClient => {
    const client = new Anthropic({
      apiKey,
      authToken: null,
      webhookKey: null,
      baseURL: ANTHROPIC_API_ORIGIN,
      maxRetries: CLAUDE_MAX_RETRIES,
      timeout: CLAUDE_REQUEST_TIMEOUT_MS,
      logLevel: "off",
      logger: SILENT_LOGGER,
      openTelemetry: false,
      defaultHeaders: credentialHeaders(apiKey),
      fetch: withProviderRequestOptions(
        withWholeAnswer(
          options.fetch ?? ((input, init) => globalThis.fetch(input, init)),
        ),
      ),
    });
    return Object.freeze({
      create: (
        params: Anthropic.MessageCreateParamsNonStreaming,
        request: { readonly signal: AbortSignal },
      ) => client.messages.create(params, { signal: request.signal }),
      readModel: async (
        model: string,
        request: { readonly signal: AbortSignal },
      ): Promise<void> => {
        // The answer's body is read by the SDK and dropped here: the check
        // needs only that the provider answered it.
        await client.models.retrieve(model, null, {
          signal: request.signal,
          timeout: CLAUDE_KEY_CHECK_TIMEOUT_MS,
          maxRetries: CLAUDE_KEY_CHECK_MAX_RETRIES,
        });
      },
    });
  };
}

/**
 * Why a request to Claude failed, a closed list of codes that fit
 * `RUN_EXECUTOR_REASON_PATTERN`, so that the executor fails the run with
 * one. None holds the provider's text.
 *
 * - `aborted`: the run's signal aborted the request.
 * - `provider_auth_failed`: `401`, the API key was refused.
 * - `provider_billing`: `402`, a billing problem of the key's organization.
 * - `provider_forbidden`: `403`, the key may not do this.
 * - `provider_model_unavailable`: `404`, the model does not exist or the
 *   key's organization may not use it.
 * - `provider_context_too_long`: `413`, the request is too large.
 * - `provider_spend_limit`: `429` because the organization reached the
 *   spend limit of its usage tier or of its contract, which no wait lifts
 *   soon. A limit that the organization set itself is a `400`, below.
 * - `provider_rate_limited`: another `429`, after the SDK's retries.
 * - `provider_overloaded`: `529`, after the SDK's retries.
 * - `provider_unavailable`: `408` or another `5xx`, after the SDK's
 *   retries.
 * - `provider_timeout`: the request took longer than
 *   `CLAUDE_REQUEST_TIMEOUT_MS`, after the SDK's retries, or, for the key
 *   check's `readModel`, than `CLAUDE_KEY_CHECK_TIMEOUT_MS`.
 * - `provider_unreachable`: the connection failed.
 * - `provider_request_invalid`: `400` or another `4xx`. The API answers a
 *   prompt that is longer than the model's context, and a request once the
 *   organization reached a spend limit that it set itself, with a `400`
 *   that has no stable code, so both are this code too: the adapter never
 *   reads the provider's text.
 * - `provider_failed`: anything else.
 */
export const CLAUDE_FAILURES = Object.freeze([
  "aborted",
  "provider_auth_failed",
  "provider_billing",
  "provider_forbidden",
  "provider_model_unavailable",
  "provider_context_too_long",
  "provider_spend_limit",
  "provider_rate_limited",
  "provider_overloaded",
  "provider_unavailable",
  "provider_timeout",
  "provider_unreachable",
  "provider_request_invalid",
  "provider_failed",
] as const);
export type ClaudeFailure = (typeof CLAUDE_FAILURES)[number];

/**
 * The SDK's codes of a `429` for an organization's spend limit: the one of
 * its usage tier and the one of its contract.
 */
const SPEND_LIMIT_CODES: ReadonlySet<string | null> = new Set([
  "enforced_spend_limit_reached",
  "contract_spend_limit_reached",
]);

/**
 * The code of a failed request: `error` is what `ClaudeMessages.create`
 * rejected with, `signal` the run's signal. An abort of the run wins over
 * any error. Never throws.
 */
export function claudeFailureOf(
  error: unknown,
  signal: AbortSignal,
): ClaudeFailure {
  try {
    if (signal.aborted || error instanceof Anthropic.APIUserAbortError) {
      return "aborted";
    }
    if (error instanceof Anthropic.APIConnectionTimeoutError) {
      return "provider_timeout";
    }
    if (error instanceof Anthropic.APIConnectionError) {
      return "provider_unreachable";
    }
    if (!(error instanceof Anthropic.APIError)) {
      return "provider_failed";
    }
    const status = error.status;
    if (typeof status !== "number") {
      return "provider_failed";
    }
    switch (status) {
      case 401:
        return "provider_auth_failed";
      case 402:
        return "provider_billing";
      case 403:
        return "provider_forbidden";
      case 404:
        return "provider_model_unavailable";
      case 408:
        return "provider_unavailable";
      case 413:
        return "provider_context_too_long";
      case 429:
        return SPEND_LIMIT_CODES.has(error.errorCode)
          ? "provider_spend_limit"
          : "provider_rate_limited";
      case 529:
        return "provider_overloaded";
      default:
        if (status >= 500) {
          return "provider_unavailable";
        }
        if (status >= 400) {
          return "provider_request_invalid";
        }
        return "provider_failed";
    }
  } catch {
    return "provider_failed";
  }
}
