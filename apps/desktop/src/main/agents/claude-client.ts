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
// Every request goes with `PROVIDER_REQUEST_OPTIONS` over whatever the SDK
// or its caller set: no redirect is followed, no cookie or other credential
// of a session goes with it, and no cache is read or written. In
// production, the `fetch` is the one of an in-memory Electron session that
// only the requests to the provider use (`providerSessionFetch`), never the
// default session's.
// A failure is mapped to a code of `CLAUDE_FAILURES` (`claudeFailureOf`);
// the SDK's error, whose message is the provider's text, never leaves this
// module.
import Anthropic from "@anthropic-ai/sdk";

/** Anthropic's API, set in code so that `ANTHROPIC_BASE_URL` is never read. */
export const ANTHROPIC_API_ORIGIN = "https://api.anthropic.com";

/**
 * The retries of the SDK for a request that failed with `408`, `409`,
 * `429`, a `5xx`, or a lost connection (its default; default until the
 * Project Manager decides).
 */
export const CLAUDE_MAX_RETRIES = 2;

/**
 * The time that one request may take, retries not included, in
 * milliseconds: the SDK's default of 10 minutes (default until the Project
 * Manager decides).
 */
export const CLAUDE_REQUEST_TIMEOUT_MS = 10 * 60 * 1000;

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

/** Builds the client of one run with its API key. */
export type ClaudeClientFactory = (apiKey: string) => ClaudeMessages;

/** The `fetch` of the SDK's options. */
export type ClaudeFetch = NonNullable<
  ConstructorParameters<typeof Anthropic>[0]
>["fetch"];

export interface AnthropicClientFactoryOptions {
  /**
   * The `fetch` that the SDK uses, for example the `fetch` of the provider
   * requests' Electron session (`providerSessionFetch`) through
   * `claudeFetchFrom`, so that the system's proxy applies. Without it, the
   * global `fetch`. Either way, each request goes with
   * `PROVIDER_REQUEST_OPTIONS`.
   */
  readonly fetch?: ClaudeFetch;
}

/**
 * The options of every request to the provider, set over the SDK's and its
 * caller's, as the API calls of the device session set them
 * (`session/api-call.ts`): a redirect fails the request instead of taking
 * the key to another URL, no cookie or HTTP authentication of a session
 * goes with it (and a `401` asks for no login), and nothing is read from or
 * written to a cache.
 */
export const PROVIDER_REQUEST_OPTIONS = Object.freeze({
  redirect: "error",
  credentials: "omit",
  cache: "no-store",
} as const satisfies RequestInit);

/** `fetch` with `PROVIDER_REQUEST_OPTIONS` over the options of each request. */
export function withProviderRequestOptions(
  fetch: NonNullable<ClaudeFetch>,
): NonNullable<ClaudeFetch> {
  return (input, init) =>
    fetch(input, { ...init, ...PROVIDER_REQUEST_OPTIONS });
}

/**
 * The partition of the Electron session that only the requests to the
 * provider use. It has no `persist:` prefix, so the session lives in memory
 * only: none of its cookies, cache, or HTTP authentication reaches the disk
 * or any other session, and the default session's never reach it. Like the
 * default session, it is given no proxy configuration (no `setProxy`), so
 * Electron takes the proxy settings of the operating system for it, unless
 * a command-line switch sets a proxy (Electron's `ProxyConfig`), which the
 * application never does.
 */
export const PROVIDER_SESSION_PARTITION = "mymandev-provider-requests";

/** The part of an Electron `Session` that `providerSessionFetch` uses. */
export interface ProviderSession {
  readonly fetch: TextResourceFetch;
}

/**
 * The `fetch` of the provider requests' session: `fromPartition` (Electron's
 * `session.fromPartition`) is called with `PROVIDER_SESSION_PARTITION` at
 * the first request, never before, because Electron gives a session only
 * once the application is ready, and its session is then kept for every
 * later request.
 */
export function providerSessionFetch(
  fromPartition: (partition: string) => ProviderSession,
): TextResourceFetch {
  let held: ProviderSession | null = null;
  return (input, init) => {
    held ??= fromPartition(PROVIDER_SESSION_PARTITION);
    return held.fetch(input, init);
  };
}

/**
 * A `fetch` that takes its resource as text or a `Request` only, such as
 * Electron's `net.fetch`, whose type does not take a `URL`.
 */
export type TextResourceFetch = (
  input: string | Request,
  init?: RequestInit,
) => Promise<Response>;

/**
 * The SDK's `fetch` from `fetch`: a `URL` goes to it as its `href`, every
 * other resource and `init` as they are. The SDK builds each request's URL
 * as text, so this changes the type only.
 */
export function claudeFetchFrom(
  fetch: TextResourceFetch,
): NonNullable<ClaudeFetch> {
  return (input, init) =>
    fetch(input instanceof URL ? input.href : input, init);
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
): ClaudeClientFactory {
  return (apiKey: string): ClaudeMessages => {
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
        options.fetch ?? ((input, init) => globalThis.fetch(input, init)),
      ),
    });
    return Object.freeze({
      create: (
        params: Anthropic.MessageCreateParamsNonStreaming,
        request: { readonly signal: AbortSignal },
      ) => client.messages.create(params, { signal: request.signal }),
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
 * - `provider_spend_limit`: `429` because the organization reached its
 *   spend limit, which no wait lifts soon.
 * - `provider_rate_limited`: another `429`, after the SDK's retries.
 * - `provider_overloaded`: `529`, after the SDK's retries.
 * - `provider_unavailable`: `408` or another `5xx`, after the SDK's
 *   retries.
 * - `provider_timeout`: the request took longer than
 *   `CLAUDE_REQUEST_TIMEOUT_MS`.
 * - `provider_unreachable`: the connection failed.
 * - `provider_request_invalid`: `400` or another `4xx`. The API answers a
 *   prompt that is longer than the model's context with a `400` that has no
 *   stable code, so it is this code too: the adapter never reads the
 *   provider's text.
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

/** The SDK's code of a `429` for an organization's spend limit. */
const SPEND_LIMIT_CODE = "enforced_spend_limit_reached";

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
        return error.errorCode === SPEND_LIMIT_CODE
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
