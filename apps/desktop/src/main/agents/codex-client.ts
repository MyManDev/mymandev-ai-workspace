// The client of the Codex adapter (#31; the Project Manager's decision: the
// official `openai` package, pinned exactly, a dependency of the desktop
// only, as `@anthropic-ai/sdk` is held). It is the sibling of
// `claude-client.ts`: the executor of a Codex run (`codex-executor.ts`)
// talks to the provider only through `CodexResponses`, so that its tests use
// a fake client and never reach the network; `createOpenAIClientFactory`
// builds the real one with the SDK.
//
// The API key of a run reaches only the SDK's client of that run. The client
// is built with every option that the SDK would otherwise read from the
// environment set in code, so that no environment variable of this machine
// moves the key to another host, logs a request, or traces one. The `openai`
// package of this version (7.71.0) reads exactly eight variables when
// `new OpenAI` is called without a third-party `provider`:
// `OPENAI_BASE_URL` (`baseURL`), `OPENAI_API_KEY` (`apiKey`),
// `OPENAI_ADMIN_KEY` (`adminAPIKey`), `OPENAI_ORG_ID` (`organization`),
// `OPENAI_PROJECT_ID` (`project`), `OPENAI_WEBHOOK_SECRET`
// (`webhookSecret`), `OPENAI_LOG` (`logLevel`, read only when that option is
// absent or unparseable), and `OPENAI_CUSTOM_HEADERS`. Each of the first
// seven is answered by the option in brackets. `adminAPIKey` is `null` as
// defence in depth only: `responses.create` and `models.retrieve` ask for the
// bearer scheme alone (`__security: { bearerAuth: true }`), so the SDK never
// consults the admin key for these calls; only the calls that ask for the
// admin scheme, which this module never makes, would send it. `OPENAI_CUSTOM_HEADERS` has
// no option that turns it off: the SDK parses it into headers that it merges
// under the client's own `defaultHeaders`, which therefore win, so the
// credential headers and the organization and project headers are set there
// (`credentialHeaders`). An environment variable therefore cannot replace
// the run's key with another credential, nor bill the run to another
// organization or project of the key; the variable's other headers still go
// with the request, which goes to OpenAI's API with the run's key all the
// same. This is the same variable and the same answer as the Anthropic SDK's
// `ANTHROPIC_CUSTOM_HEADERS` in `claude-client.ts`. Unlike the Anthropic
// SDK, this SDK has no OpenTelemetry option and reads no telemetry variable,
// so there is nothing here to turn off: it was checked, not missed. The
// variables of the Azure, Bedrock, and Vertex entry points
// (`AZURE_OPENAI_*`, `AWS_*`, `GOOGLE_CLOUD_*`, `OPENAI_API_VERSION`) are
// read only by those constructors and by the `provider` option, none of
// which this module uses.
//
// The hardening that every provider adapter shares, the options of each
// request and the session that sends it, is one copy in
// `provider-request.ts`. This module is where that hardening is applied for
// Codex: `createOpenAIClientFactory` wraps the `fetch` it was given, or the
// global `fetch` it falls back to, in `withWholeAnswer`, so that the time
// limit of a request covers its answer's body, and in
// `withProviderRequestOptions` last, and hands the result to the SDK's own
// `fetch` option, whose type checks the hand-off (`CodexFetch`). This SDK
// limits the body of an answer itself, but not the body of a refusal.
//
// Both ways a request can fail end in a code of `CODEX_FAILURES`:
// `codexFailureOf` maps a request that rejected (an error of the SDK, an
// abort, or anything else), and `codexResponseFailureOf` maps a request
// that resolved with a response whose `status` is not `completed`. The
// first reads the status and the API's code of the error, the second the
// response's closed enums; neither reads a message, so the SDK's error and
// the provider's text never leave this module.
//
// The same client serves the key check of the Account screen (#32,
// provider-connections/codex-check.ts): `readModel` is its one request,
// with the checked connection's own key, through this same hardened path,
// with a short timeout and no retry because a person is waiting, as
// `claude-client.ts` does for a Claude connection. There is therefore one
// way to the provider and no second one to harden.
import OpenAI from "openai";
import {
  withProviderRequestOptions,
  withWholeAnswer,
} from "./provider-request.ts";

/**
 * OpenAI's API, set in code so that `OPENAI_BASE_URL` is never read. It is
 * the SDK's own default, which carries the `/v1` path where Anthropic's
 * default is a bare origin (`ANTHROPIC_API_ORIGIN`), because this SDK builds
 * each request's path under the base URL (`/responses`).
 */
export const OPENAI_API_BASE_URL = "https://api.openai.com/v1";

/**
 * The retries of the SDK for a request that failed with `408`, `409`,
 * `429`, a `5xx`, or a lost connection, also one that is lost while a good
 * answer arrives (`withWholeAnswer`) (its default; default until the
 * Project Manager decides, #450).
 */
export const CODEX_MAX_RETRIES = 2;

/**
 * The time that one request may take until its whole answer is here,
 * retries not included, in milliseconds: the SDK's default of 10 minutes
 * (default until the Project Manager decides, #450). A request that reached
 * it is retried as one whose connection was lost.
 */
export const CODEX_REQUEST_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * The time that the key check's one request may take until its whole answer
 * is here, in milliseconds. A person is waiting for it, so it is far
 * shorter than a run's request; the value of `CLAUDE_KEY_CHECK_TIMEOUT_MS`
 * (default until the Project Manager decides, #450).
 */
export const CODEX_KEY_CHECK_TIMEOUT_MS = 15 * 1000;

/**
 * The key check's request is not retried: a person pressed a button and is
 * waiting, and a `429` or a `5xx` is itself the answer that the check could
 * not be completed. The `429` of an exhausted quota is not retried either,
 * which the SDK would otherwise do for a run's request.
 */
export const CODEX_KEY_CHECK_MAX_RETRIES = 0;

/** The Responses API as the executor uses it: one request, not streamed. */
export interface CodexResponses {
  /**
   * Sends one request. `signal` aborts it: the promise then rejects with
   * the SDK's `APIUserAbortError`. The model identifier is whatever the
   * caller passes: the SDK's model type admits any string by design, so
   * nothing here or in the SDK checks it against the models offered.
   */
  readonly create: (
    params: OpenAI.Responses.ResponseCreateParamsNonStreaming,
    options: { readonly signal: AbortSignal },
  ) => Promise<OpenAI.Responses.Response>;
}

/**
 * The Models API as the key check uses it (#32): `GET /v1/models/{model}`,
 * the cheapest request of this SDK that proves that the provider accepts a
 * key, as `ClaudeModelRead` is for Claude. It is authenticated with the
 * bearer scheme like every other request of this module, sends no body,
 * and runs no model: it consumes no tokens. It names the chosen model too,
 * and a `404` means that the provider does not offer that model to this
 * key, so that case is told apart from a key that is refused. It does not
 * establish that the key's account can pay for a request: quotas and
 * billing are checked when a billed request is sent. The answer's body is
 * discarded: nothing of the provider's own text ever leaves the adapter.
 */
export interface CodexModelRead {
  /**
   * Reads one model that the key may use. Resolves when the provider
   * answered it; rejects with the SDK's error otherwise, which
   * `codexFailureOf` maps to a code. `signal` aborts it.
   */
  readonly readModel: (
    model: string,
    options: { readonly signal: AbortSignal },
  ) => Promise<void>;
}

/** Builds the client of one run with its API key. */
export type CodexClientFactory = (apiKey: string) => CodexResponses;

/** Builds the client of one key check with the connection's API key. */
export type CodexModelReadFactory = (apiKey: string) => CodexModelRead;

/**
 * The client that `createOpenAIClientFactory` builds: a run's requests and
 * a key check's one request go through the same hardened client, so there
 * is one path to the provider and no second one to harden.
 */
export type CodexProviderClient = CodexResponses & CodexModelRead;

/** Builds a client of a run, or the one of a key check, with its API key. */
export type CodexProviderClientFactory = (
  apiKey: string,
) => CodexProviderClient;

/** The `fetch` of the SDK's options. */
export type CodexFetch = NonNullable<
  ConstructorParameters<typeof OpenAI>[0]
>["fetch"];

export interface OpenAIClientFactoryOptions {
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
   * and would quietly delete the check (`codex-client.test.ts` holds both
   * directions so that it cannot).
   */
  readonly fetch?: CodexFetch;
}

/**
 * The credential headers of a run's client: the run's key as the bearer
 * credential, as the SDK sends it; no `Api-Key`, the header through which
 * this SDK's Azure entry point sends a credential instead; and no
 * `OpenAI-Organization` or `OpenAI-Project`, which would bill the run to
 * another organization or project of the key, or fail it. The constructor's
 * `organization: null` and `project: null` empty only the SDK's own layer of
 * those two headers, under these.
 *
 * As the client's `defaultHeaders` they win over the headers of
 * `OPENAI_CUSTOM_HEADERS`, which the SDK merges under them and would
 * otherwise send. They win whatever case the variable writes a name in: the
 * SDK's `buildHeaders` (`internal/headers.mjs`) lowercases every name before
 * it sets or deletes it, and a `null` deletes the name it gives from the
 * layers under it.
 */
function credentialHeaders(apiKey: string): Record<string, string | null> {
  return {
    Authorization: `Bearer ${apiKey}`,
    "Api-Key": null,
    "OpenAI-Organization": null,
    "OpenAI-Project": null,
  };
}

const SILENT_LOGGER = Object.freeze({
  error: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
});

/**
 * The factory of the real clients. Each call builds a new SDK client that
 * holds the key; nothing keeps it after the run or the key check.
 */
export function createOpenAIClientFactory(
  options: OpenAIClientFactoryOptions = {},
): CodexProviderClientFactory {
  return (apiKey: string): CodexProviderClient => {
    const client = new OpenAI({
      apiKey,
      adminAPIKey: null,
      organization: null,
      project: null,
      webhookSecret: null,
      baseURL: OPENAI_API_BASE_URL,
      maxRetries: CODEX_MAX_RETRIES,
      timeout: CODEX_REQUEST_TIMEOUT_MS,
      logLevel: "off",
      logger: SILENT_LOGGER,
      defaultHeaders: credentialHeaders(apiKey),
      fetch: withProviderRequestOptions(
        withWholeAnswer(
          options.fetch ?? ((input, init) => globalThis.fetch(input, init)),
        ),
      ),
    });
    return Object.freeze({
      create: (
        params: OpenAI.Responses.ResponseCreateParamsNonStreaming,
        request: { readonly signal: AbortSignal },
      ) => client.responses.create(params, { signal: request.signal }),
      readModel: async (
        model: string,
        request: { readonly signal: AbortSignal },
      ): Promise<void> => {
        // The answer's body is read by the SDK and dropped here: the check
        // needs only that the provider answered it.
        await client.models.retrieve(model, {
          signal: request.signal,
          timeout: CODEX_KEY_CHECK_TIMEOUT_MS,
          maxRetries: CODEX_KEY_CHECK_MAX_RETRIES,
        });
      },
    });
  };
}

/**
 * Why a request to Codex failed, a closed list of codes that fit
 * `RUN_EXECUTOR_REASON_PATTERN`, so that the executor fails the run with
 * one. None holds the provider's text. Each code that the Claude adapter
 * also gives means the same thing there (`CLAUDE_FAILURES`), so that the
 * same provider problem reads the same way whichever provider it came from.
 *
 * A request that rejected (`codexFailureOf`):
 *
 * - `aborted`: the run's signal aborted the request.
 * - `provider_auth_failed`: `401`, the API key was refused.
 * - `provider_billing`: `402`, as for Claude, or a `429` whose code is
 *   `insufficient_quota`: the quota of the key's organization is exhausted
 *   and no wait lifts it. The SDK still retries that `429` twice
 *   (`CODEX_MAX_RETRIES`), as it retries every `429` unless the answer's
 *   `x-should-retry` header says not to, so this code comes after the
 *   retries.
 * - `provider_forbidden`: `403`, the key may not do this.
 * - `provider_model_unavailable`: `404`, the model does not exist or the
 *   key's organization may not use it.
 * - `provider_context_too_long`: `413`, the request is too large.
 * - `provider_rate_limited`: another `429`, after the SDK's retries.
 * - `provider_unavailable`: `408` or another `5xx`, after the SDK's
 *   retries.
 * - `provider_timeout`: the request took longer than
 *   `CODEX_REQUEST_TIMEOUT_MS`, after the SDK's retries, or, for the key
 *   check's `readModel`, than `CODEX_KEY_CHECK_TIMEOUT_MS`.
 * - `provider_unreachable`: the connection failed.
 * - `provider_request_invalid`: `400` or another `4xx`, the `409` that the
 *   SDK retries and the `422` of a request it parsed included. A prompt
 *   that is longer than the model's context is this code too: the package
 *   types `context_length_exceeded` only as a code of its beta Agents API,
 *   not as one that a `/responses` error carries, so this adapter has no
 *   code to read it by, and it never reads the provider's text.
 * - `provider_failed`: anything else.
 *
 * A request that resolved with a response that did not complete
 * (`codexResponseFailureOf`) gives a code of the same list.
 *
 * Where the two providers' APIs differ, this list says so rather than
 * inventing a mapping:
 *
 * - Spend limits. `insufficient_quota` on a `429` is the one quota answer
 *   that this adapter knows the API to give (it is OpenAI's documented
 *   error code; the package does not name it). The package does know the
 *   spend limits of a project and of an organization (its administration
 *   resources) and machine codes such as `project_spend_limit_exceeded`,
 *   `organization_spend_limit_exceeded`, `credit_balance_exhausted`, and
 *   `billing_not_active` (typed for its beta Agents API). Which status and
 *   which code `/responses` answers with when one of them stops a request
 *   cannot be checked from the package, so none is mapped and there is no
 *   `provider_spend_limit` here: such an answer reads by its status alone.
 * - OpenAI's API has no `529`, which Anthropic answers when it is
 *   overloaded, so there is no `provider_overloaded` here; an overload
 *   arrives as a `5xx` and reads as `provider_unavailable`, as a `503` does
 *   for Anthropic too.
 */
export const CODEX_FAILURES = Object.freeze([
  "aborted",
  "provider_auth_failed",
  "provider_billing",
  "provider_forbidden",
  "provider_model_unavailable",
  "provider_context_too_long",
  "provider_rate_limited",
  "provider_unavailable",
  "provider_timeout",
  "provider_unreachable",
  "provider_request_invalid",
  "provider_failed",
] as const);
export type CodexFailure = (typeof CODEX_FAILURES)[number];

/** The API's code of a `429` for an organization's exhausted quota. */
const INSUFFICIENT_QUOTA_CODE = "insufficient_quota";

/**
 * The code of a failed request: `error` is what `CodexResponses.create` or
 * `CodexModelRead.readModel` rejected with, `signal` the run's or the
 * check's signal. An abort of the run wins over
 * any error. Never throws.
 */
export function codexFailureOf(
  error: unknown,
  signal: AbortSignal,
): CodexFailure {
  try {
    if (signal.aborted || error instanceof OpenAI.APIUserAbortError) {
      return "aborted";
    }
    if (error instanceof OpenAI.APIConnectionTimeoutError) {
      return "provider_timeout";
    }
    if (error instanceof OpenAI.APIConnectionError) {
      return "provider_unreachable";
    }
    if (!(error instanceof OpenAI.APIError)) {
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
        return error.code === INSUFFICIENT_QUOTA_CODE
          ? "provider_billing"
          : "provider_rate_limited";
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

/**
 * The code of a `failed` response, by its `error.code`, for every code that
 * the SDK types, so that a code it adds fails the typecheck here until it is
 * given one. Only a code whose meaning is one of the list's is mapped to it;
 * a refusal by a policy, a mismatch of data residency, and a timeout of a
 * vector store have no code of their own in the list.
 */
const FAILED_RESPONSE_CODES: Readonly<
  Record<OpenAI.Responses.ResponseError["code"], CodexFailure>
> = Object.freeze({
  server_error: "provider_unavailable",
  rate_limit_exceeded: "provider_rate_limited",
  invalid_prompt: "provider_request_invalid",
  invalid_image: "provider_request_invalid",
  invalid_image_format: "provider_request_invalid",
  invalid_base64_image: "provider_request_invalid",
  invalid_image_url: "provider_request_invalid",
  image_too_large: "provider_request_invalid",
  image_too_small: "provider_request_invalid",
  image_parse_error: "provider_request_invalid",
  invalid_image_mode: "provider_request_invalid",
  image_file_too_large: "provider_request_invalid",
  unsupported_image_media_type: "provider_request_invalid",
  empty_image_file: "provider_request_invalid",
  failed_to_download_image: "provider_request_invalid",
  image_file_not_found: "provider_request_invalid",
  bio_policy: "provider_failed",
  misalignment_policy_violation: "provider_failed",
  image_content_policy_violation: "provider_failed",
  data_residency_mismatch: "provider_failed",
  vector_store_timeout: "provider_failed",
});

/**
 * The code of an `incomplete` response, by its `incomplete_details.reason`,
 * for every reason that the SDK types, so that a reason it adds fails the
 * typecheck here until it is given one. The list has no code for an answer
 * cut at `max_output_tokens`, stopped by a content filter or a limit of
 * messages, or stopped for steering, so each is `provider_failed`.
 */
const INCOMPLETE_RESPONSE_CODES: Readonly<
  Record<
    NonNullable<
      NonNullable<OpenAI.Responses.Response["incomplete_details"]>["reason"]
    >,
    CodexFailure
  >
> = Object.freeze({
  max_output_tokens: "provider_failed",
  max_messages: "provider_failed",
  content_filter: "provider_failed",
  steered: "provider_failed",
});

/** The code of `key` in `table`, or `provider_failed` for a key it does not hold. */
function codeIn(
  table: Readonly<Partial<Record<string, CodexFailure>>>,
  key: unknown,
): CodexFailure {
  return typeof key === "string" && Object.hasOwn(table, key)
    ? (table[key] ?? "provider_failed")
    : "provider_failed";
}

/**
 * The code of a response that `CodexResponses.create` resolved with, or
 * `null` only for one whose `status` is `completed`. The Responses API can
 * answer a request with a response that did not complete rather than with
 * an error status, so the SDK resolves with it and does not retry it, and
 * `Response.status` is optional in the SDK's type: a missing status is a
 * failure, not a success. It reads the closed enums `status`, `error.code`,
 * and `incomplete_details.reason`, never a message. Never throws.
 *
 * - `completed`: `null`.
 * - `failed`: the code of `error.code` (`FAILED_RESPONSE_CODES`):
 *   `server_error` is `provider_unavailable`, `rate_limit_exceeded`
 *   `provider_rate_limited`, `invalid_prompt` and the codes of an image of
 *   the request that cannot be used `provider_request_invalid`; every other
 *   code, a code the SDK does not type, and no error are `provider_failed`.
 * - `incomplete`: the code of `incomplete_details.reason`
 *   (`INCOMPLETE_RESPONSE_CODES`), `provider_failed` for each reason the
 *   SDK types, and for no reason or no details.
 * - `cancelled`, `queued`, `in_progress`, a missing status, and any other:
 *   `provider_failed`. A `cancelled` response is not `aborted`, which is
 *   only the run's own signal, and that rejects the request instead.
 */
export function codexResponseFailureOf(
  response: Pick<
    OpenAI.Responses.Response,
    "status" | "error" | "incomplete_details"
  >,
): CodexFailure | null {
  try {
    switch (response.status) {
      case "completed":
        return null;
      case "failed":
        return codeIn(FAILED_RESPONSE_CODES, response.error?.code);
      case "incomplete":
        return codeIn(
          INCOMPLETE_RESPONSE_CODES,
          response.incomplete_details?.reason,
        );
      default:
        return "provider_failed";
    }
  } catch {
    return "provider_failed";
  }
}
