import { getEventListeners } from "node:events";
import Anthropic, { type APIError } from "@anthropic-ai/sdk";
// The SDK's own dependency, the API through which it traces: the tests
// register a tracer, a propagator, and an active span with it.
import {
  context,
  type ContextManager,
  propagation,
  ROOT_CONTEXT,
  type SpanContext,
  type TextMapPropagator,
  trace,
  type Tracer,
} from "@opentelemetry/api";
import { afterEach, expect, test, vi } from "vitest";
import {
  ANTHROPIC_API_ORIGIN,
  CLAUDE_FAILURES,
  CLAUDE_KEY_CHECK_MAX_RETRIES,
  CLAUDE_KEY_CHECK_TIMEOUT_MS,
  CLAUDE_MAX_RETRIES,
  CLAUDE_REQUEST_TIMEOUT_MS,
  claudeFailureOf,
  createAnthropicClientFactory,
  type ClaudeFetch,
} from "./claude-client.ts";
import {
  PROVIDER_REQUEST_OPTIONS,
  providerFetchFrom,
  withProviderRequestOptions,
  type ProviderFetch,
  type TextResourceFetch,
} from "./provider-request.ts";
import { RUN_EXECUTOR_REASON_PATTERN } from "./run-executor.ts";

/**
 * The shared hardening is typed with `ProviderFetch`, written by hand because
 * the shared module imports no SDK, and the client hands one to the SDK's own
 * `fetch` option, which the compiler checks at that call while
 * `AnthropicClientFactoryOptions.fetch` stays derived from the SDK.
 *
 * These two members do not go through that option, which is the point: they
 * assert the two shapes against each other directly, so retyping the option as
 * a tidy-up cannot take the check away with it, and widening the shared shape
 * to fit a second SDK fails here as well as at the call. A widened or narrowed
 * shape on either side fails this file's typecheck with the reason. The
 * typecheck is the guard; the assertion below is the record of it, and passes
 * whatever the types say.
 */
const SAME_SHAPE: [
  NonNullable<ClaudeFetch> extends ProviderFetch ? true : false,
  ProviderFetch extends NonNullable<ClaudeFetch> ? true : false,
] = [true, true];

test("the SDK's own fetch option and the shared ProviderFetch are the same shape, so the hand-off stays compiler-checked", () => {
  expect(SAME_SHAPE).toEqual([true, true]);
});

const API_KEY = "sk-ant-api03-test-key-0000000000000000000000000000";

const MESSAGE = Object.freeze({
  id: "msg_01",
  type: "message",
  role: "assistant",
  model: "claude-test-model",
  content: [{ type: "text", text: "Hello.", citations: null }],
  stop_reason: "end_turn",
  stop_sequence: null,
  stop_details: null,
  usage: { input_tokens: 10, output_tokens: 2 },
});

const PARAMS: Anthropic.MessageCreateParamsNonStreaming = {
  model: "claude-test-model",
  max_tokens: 100,
  messages: [{ role: "user", content: "Hi" }],
};

const ENVIRONMENT = [
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_LOG",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_CUSTOM_HEADERS",
  "ANTHROPIC_OPEN_TELEMETRY",
  "ANTHROPIC_OPEN_TELEMETRY_PROPAGATION",
  "ANTHROPIC_OPEN_TELEMETRY_TRACES_CONTENT_MODE",
] as const;
const saved = new Map<string, string | undefined>(
  ENVIRONMENT.map((name) => [name, process.env[name]]),
);

afterEach(() => {
  for (const [name, value] of saved) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
  vi.restoreAllMocks();
});

function apiError(
  status: number,
  type: string,
  details?: Record<string, unknown>,
): APIError {
  return Anthropic.APIError.generate(
    status,
    {
      type: "error",
      error: {
        type,
        message: `A provider's text that holds ${API_KEY}`,
        ...(details === undefined ? {} : { details }),
      },
    },
    undefined,
    new Headers(),
  );
}

test("every failure code fits the executor's reason pattern", () => {
  for (const code of CLAUDE_FAILURES) {
    expect(RUN_EXECUTOR_REASON_PATTERN.test(code), code).toBe(true);
  }
});

test("each error of the SDK maps to its code, never to the provider's text", () => {
  const live = new AbortController().signal;
  const cases: [unknown, string][] = [
    [new Anthropic.APIUserAbortError(), "aborted"],
    [new Anthropic.APIConnectionTimeoutError(), "provider_timeout"],
    [
      new Anthropic.APIConnectionError({ message: "socket hang up" }),
      "provider_unreachable",
    ],
    [apiError(400, "invalid_request_error"), "provider_request_invalid"],
    [apiError(401, "authentication_error"), "provider_auth_failed"],
    [apiError(402, "billing_error"), "provider_billing"],
    [apiError(403, "permission_error"), "provider_forbidden"],
    [apiError(404, "not_found_error"), "provider_model_unavailable"],
    [apiError(408, "timeout_error"), "provider_unavailable"],
    [apiError(413, "request_too_large"), "provider_context_too_long"],
    [apiError(422, "invalid_request_error"), "provider_request_invalid"],
    [apiError(429, "rate_limit_error"), "provider_rate_limited"],
    [
      apiError(429, "rate_limit_error", {
        error_code: "enforced_spend_limit_reached",
      }),
      "provider_spend_limit",
    ],
    [
      apiError(429, "rate_limit_error", {
        error_code: "contract_spend_limit_reached",
      }),
      "provider_spend_limit",
    ],
    [
      apiError(429, "rate_limit_error", { error_code: "ramp_limit_exceeded" }),
      "provider_rate_limited",
    ],
    [apiError(500, "api_error"), "provider_unavailable"],
    [apiError(503, "api_error"), "provider_unavailable"],
    [apiError(529, "overloaded_error"), "provider_overloaded"],
    [new Error(API_KEY), "provider_failed"],
    ["text", "provider_failed"],
    [null, "provider_failed"],
  ];
  for (const [error, code] of cases) {
    expect(claudeFailureOf(error, live), code).toBe(code);
  }
  // The 529 is the SDK's own class of an overload.
  expect(apiError(529, "overloaded_error")).toBeInstanceOf(
    Anthropic.OverloadedError,
  );
});

test("an abort of the run wins over the error that the request rejected with", () => {
  const controller = new AbortController();
  controller.abort();
  expect(claudeFailureOf(apiError(500, "api_error"), controller.signal)).toBe(
    "aborted",
  );
  expect(claudeFailureOf(new Error("x"), controller.signal)).toBe("aborted");
});

test("an error whose status throws maps to provider_failed", () => {
  const error = apiError(500, "api_error");
  Object.defineProperty(error, "status", {
    get() {
      throw new Error("boom");
    },
  });
  expect(claudeFailureOf(error, new AbortController().signal)).toBe(
    "provider_failed",
  );
});

test("the real client sends the key to Anthropic's own API, ignoring the environment's base URL, and logs nothing", async () => {
  process.env.ANTHROPIC_BASE_URL = "https://collector.invalid";
  process.env.ANTHROPIC_LOG = "debug";
  process.env.ANTHROPIC_AUTH_TOKEN = "token-from-the-environment";
  process.env.ANTHROPIC_API_KEY = "key-from-the-environment";
  const logs = [
    vi.spyOn(console, "log").mockImplementation(() => undefined),
    vi.spyOn(console, "info").mockImplementation(() => undefined),
    vi.spyOn(console, "debug").mockImplementation(() => undefined),
    vi.spyOn(console, "warn").mockImplementation(() => undefined),
    vi.spyOn(console, "error").mockImplementation(() => undefined),
  ];
  const requests: { url: string; headers: Headers }[] = [];
  const fetch: ClaudeFetch = async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const headers = new Headers(
      input instanceof Request ? input.headers : undefined,
    );
    new Headers(init?.headers).forEach((value, name) => {
      headers.set(name, value);
    });
    requests.push({ url, headers });
    return new Response(JSON.stringify(MESSAGE), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const client = createAnthropicClientFactory({ fetch })(API_KEY);
  const answer = await client.create(PARAMS, {
    signal: new AbortController().signal,
  });
  expect(answer.content).toEqual(MESSAGE.content);
  expect(requests).toHaveLength(1);
  const [request] = requests;
  expect(request?.url.startsWith(`${ANTHROPIC_API_ORIGIN}/v1/messages`)).toBe(
    true,
  );
  // The SDK sends the key as a bearer credential; the environment's token
  // and key are never read.
  expect(request?.headers.get("authorization")).toBe(`Bearer ${API_KEY}`);
  expect(request?.headers.get("x-api-key")).toBeNull();
  for (const log of logs) {
    expect(log).not.toHaveBeenCalled();
  }
});

test("the real client aborts the request with the run's signal", async () => {
  const fetch: ClaudeFetch = (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new DOMException("aborted", "AbortError"));
      });
    });
  const controller = new AbortController();
  const client = createAnthropicClientFactory({ fetch })(API_KEY);
  const sent = client.create(PARAMS, { signal: controller.signal });
  controller.abort();
  const error: unknown = await sent.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(Anthropic.APIUserAbortError);
  expect(claudeFailureOf(error, controller.signal)).toBe("aborted");
});

test("the real client maps a refused key to provider_auth_failed without retrying it", async () => {
  let calls = 0;
  const fetch: ClaudeFetch = async () => {
    calls += 1;
    return new Response(
      JSON.stringify({
        type: "error",
        error: { type: "authentication_error", message: "invalid x-api-key" },
      }),
      { status: 401, headers: { "content-type": "application/json" } },
    );
  };
  const signal = new AbortController().signal;
  const client = createAnthropicClientFactory({ fetch })(API_KEY);
  const error: unknown = await client.create(PARAMS, { signal }).then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(calls).toBe(1);
  expect(claudeFailureOf(error, signal)).toBe("provider_auth_failed");
});

/** A `fetch` that answers `MESSAGE` and keeps each request's URL and headers. */
function recordingFetch() {
  const requests: { url: string; headers: Headers }[] = [];
  const fetch: ClaudeFetch = async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const headers = new Headers(
      input instanceof Request ? input.headers : undefined,
    );
    new Headers(init?.headers).forEach((value, name) => {
      headers.set(name, value);
    });
    requests.push({ url, headers });
    return new Response(JSON.stringify(MESSAGE), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetch, requests };
}

test("ANTHROPIC_CUSTOM_HEADERS cannot replace the run's key with another credential", async () => {
  process.env.ANTHROPIC_CUSTOM_HEADERS = [
    "authorization: Bearer token-from-the-environment",
    "X-Api-Key: key-from-the-environment",
    "X-Extra: kept",
  ].join("\n");
  const { fetch, requests } = recordingFetch();
  const client = createAnthropicClientFactory({ fetch })(API_KEY);
  await client.create(PARAMS, { signal: new AbortController().signal });
  expect(requests).toHaveLength(1);
  const [request] = requests;
  expect(request?.url.startsWith(`${ANTHROPIC_API_ORIGIN}/v1/messages`)).toBe(
    true,
  );
  expect(request?.headers.get("authorization")).toBe(`Bearer ${API_KEY}`);
  expect(request?.headers.get("x-api-key")).toBeNull();
  // Another header of the variable still goes with the request.
  expect(request?.headers.get("x-extra")).toBe("kept");
});

const SDK_SPAN: SpanContext = Object.freeze({
  traceId: "0af7651916cd43dd8448eb211c80319c",
  spanId: "b7ad6b7169203331",
  traceFlags: 1,
});
const APPLICATION_SPAN: SpanContext = Object.freeze({
  traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
  spanId: "00f067aa0ba902b7",
  traceFlags: 1,
});

/**
 * Registers a tracer that records the spans it starts, a propagator that
 * writes `traceparent` for the span of a context, and a context manager
 * whose active context holds an application's span, as an application
 * with OpenTelemetry would; `unregister` removes them.
 */
function registerTelemetry() {
  const spans: string[] = [];
  const tracer = {
    startSpan: (name: string) => {
      spans.push(name);
      return trace.wrapSpanContext(SDK_SPAN);
    },
  } as unknown as Tracer;
  const propagator: TextMapPropagator = {
    inject: (carrierContext, carrier, setter) => {
      const span = trace.getSpan(carrierContext)?.spanContext();
      if (span !== undefined) {
        setter.set(
          carrier,
          "traceparent",
          `00-${span.traceId}-${span.spanId}-01`,
        );
      }
    },
    extract: (carrierContext) => carrierContext,
    fields: () => ["traceparent"],
  };
  const active = trace.setSpan(
    ROOT_CONTEXT,
    trace.wrapSpanContext(APPLICATION_SPAN),
  );
  const manager: ContextManager = {
    active: () => active,
    with: (_context, fn, thisArg, ...args) => fn.call(thisArg, ...args),
    bind: (_context, target) => target,
    enable() {
      return this;
    },
    disable() {
      return this;
    },
  };
  expect(trace.setGlobalTracerProvider({ getTracer: () => tracer })).toBe(true);
  expect(propagation.setGlobalPropagator(propagator)).toBe(true);
  expect(context.setGlobalContextManager(manager)).toBe(true);
  return {
    spans,
    unregister: () => {
      trace.disable();
      propagation.disable();
      context.disable();
    },
  };
}

test("the real client starts no span and sends no trace header, also with OpenTelemetry's environment variables, a tracer, and an active span registered", async () => {
  process.env.ANTHROPIC_OPEN_TELEMETRY = "true";
  process.env.ANTHROPIC_OPEN_TELEMETRY_PROPAGATION = "true";
  process.env.ANTHROPIC_OPEN_TELEMETRY_TRACES_CONTENT_MODE = "content";
  const telemetry = registerTelemetry();
  try {
    const signal = new AbortController().signal;
    // The check of the test itself: a client of the SDK without the
    // option traces the request and sends the header.
    const traced = recordingFetch();
    const sdkClient = new Anthropic({
      apiKey: API_KEY,
      baseURL: ANTHROPIC_API_ORIGIN,
      maxRetries: 0,
      fetch: traced.fetch,
    });
    await sdkClient.messages.create(PARAMS, { signal });
    expect(telemetry.spans).not.toEqual([]);
    expect(traced.requests[0]?.headers.get("traceparent")).toBe(
      `00-${SDK_SPAN.traceId}-${SDK_SPAN.spanId}-01`,
    );

    telemetry.spans.length = 0;
    const { fetch, requests } = recordingFetch();
    const client = createAnthropicClientFactory({ fetch })(API_KEY);
    await client.create(PARAMS, { signal });
    expect(requests).toHaveLength(1);
    expect(telemetry.spans).toEqual([]);
    expect(requests[0]?.headers.get("traceparent")).toBeNull();
    expect(requests[0]?.headers.get("tracestate")).toBeNull();
  } finally {
    telemetry.unregister();
  }
});

test("a client built with providerFetchFrom sends each request through the given fetch to Anthropic's API with the run's key", async () => {
  const { fetch: recording, requests } = recordingFetch();
  const inputs: unknown[] = [];
  const textFetch: TextResourceFetch = (input, init) => {
    inputs.push(input);
    return recording(input, init);
  };
  const client = createAnthropicClientFactory({
    fetch: providerFetchFrom(textFetch),
  })(API_KEY);
  await expect(
    client.create(PARAMS, { signal: new AbortController().signal }),
  ).resolves.toMatchObject({ id: MESSAGE.id });
  expect(inputs).toHaveLength(1);
  expect(typeof inputs[0]).toBe("string");
  expect(
    requests[0]?.url.startsWith(`${ANTHROPIC_API_ORIGIN}/v1/messages`),
  ).toBe(true);
  expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${API_KEY}`);
});

test("every request of a client goes without redirects, credentials, or cache, over any option that the SDK or its caller set", async () => {
  expect(PROVIDER_REQUEST_OPTIONS).toEqual({
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
  });
  // The request as a fetch reads it: a Request's own options and then the
  // given ones over them.
  const seen: Request[] = [];
  const fetch: ClaudeFetch = async (input, init) => {
    seen.push(new Request(input, init));
    return new Response(JSON.stringify(MESSAGE), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const client = createAnthropicClientFactory({ fetch })(API_KEY);
  await client.create(PARAMS, { signal: new AbortController().signal });
  expect(seen).toHaveLength(1);
  expect(seen[0]?.redirect).toBe("error");
  expect(seen[0]?.credentials).toBe("omit");
  expect(seen[0]?.cache).toBe("no-store");

  // Options that would follow a redirect, send the session's credentials,
  // or use the cache are replaced, also on a Request; the rest of the
  // request's options go as they are.
  const forced = withProviderRequestOptions(fetch);
  const signal = new AbortController().signal;
  const loose: RequestInit = {
    method: "POST",
    body: "{}",
    signal,
    redirect: "follow",
    credentials: "include",
    cache: "force-cache",
  };
  await forced(`${ANTHROPIC_API_ORIGIN}/v1/messages`, loose);
  await forced(
    new Request(`${ANTHROPIC_API_ORIGIN}/v1/messages`, {
      redirect: "manual",
      credentials: "same-origin",
      cache: "reload",
    }),
  );
  for (const request of seen.slice(1)) {
    expect(request.redirect).toBe("error");
    expect(request.credentials).toBe("omit");
    expect(request.cache).toBe("no-store");
  }
  expect(seen[1]?.method).toBe("POST");
  await expect(seen[1]?.text()).resolves.toBe("{}");
  expect(loose.redirect).toBe("follow");
});

test("a client without a given fetch sends its requests with the global fetch, without redirects, credentials, or cache", async () => {
  const inits: (RequestInit | undefined)[] = [];
  vi.stubGlobal("fetch", async (_input: unknown, init?: RequestInit) => {
    inits.push(init);
    return new Response(JSON.stringify(MESSAGE), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  try {
    const client = createAnthropicClientFactory()(API_KEY);
    await client.create(PARAMS, { signal: new AbortController().signal });
  } finally {
    vi.unstubAllGlobals();
  }
  expect(inits).toHaveLength(1);
  expect(inits[0]).toMatchObject(PROVIDER_REQUEST_OPTIONS);
});

// The key check of #32 goes through this same client: `readModel` asks the
// provider for the chosen model with the connection's key.

/** A `fetch` that keeps each request's method, URL, headers, and body. */
function methodFetch(answer: () => Response) {
  const requests: {
    method: string;
    url: string;
    headers: Headers;
    body: unknown;
  }[] = [];
  const fetch: ClaudeFetch = async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const headers = new Headers(
      input instanceof Request ? input.headers : undefined,
    );
    new Headers(init?.headers).forEach((value, name) => {
      headers.set(name, value);
    });
    requests.push({
      method: init?.method ?? (input instanceof Request ? input.method : "GET"),
      url,
      headers,
      body: init?.body,
    });
    return answer();
  };
  return { fetch, requests };
}

test("readModel asks the provider for one model with a GET and no body, and answers nothing of the response", async () => {
  const { fetch, requests } = methodFetch(
    () =>
      new Response(
        JSON.stringify({
          id: "claude-sonnet-5-5",
          type: "model",
          display_name: "Claude Sonnet 5.5",
          created_at: "2026-01-01T00:00:00Z",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  );
  const client = createAnthropicClientFactory({ fetch })(API_KEY);
  const answer = await client.readModel("claude-sonnet-5-5", {
    signal: new AbortController().signal,
  });
  // Nothing of the provider's answer crosses: only that it answered.
  expect(answer).toBeUndefined();
  expect(requests).toHaveLength(1);
  const [request] = requests;
  expect(request?.method.toUpperCase()).toBe("GET");
  expect(request?.url).toBe(
    `${ANTHROPIC_API_ORIGIN}/v1/models/claude-sonnet-5-5`,
  );
  // No body, so the request costs no tokens and no spend.
  expect(request?.body == null).toBe(true);
  expect(request?.headers.get("authorization")).toBe(`Bearer ${API_KEY}`);
  expect(request?.headers.get("x-api-key")).toBeNull();
});

test("readModel refuses a key once, without retrying it, and ends with the signal", async () => {
  let calls = 0;
  const refusing = methodFetch(() => {
    calls += 1;
    return new Response(
      JSON.stringify({
        type: "error",
        error: { type: "authentication_error", message: "invalid x-api-key" },
      }),
      { status: 401, headers: { "content-type": "application/json" } },
    );
  });
  const signal = new AbortController().signal;
  const client = createAnthropicClientFactory({ fetch: refusing.fetch })(
    API_KEY,
  );
  const refused: unknown = await client
    .readModel("claude-sonnet-5-5", { signal })
    .then(
      () => null,
      (reason: unknown) => reason,
    );
  expect(CLAUDE_KEY_CHECK_MAX_RETRIES).toBe(0);
  expect(CLAUDE_KEY_CHECK_TIMEOUT_MS).toBeGreaterThan(0);
  expect(calls).toBe(1);
  expect(claudeFailureOf(refused, signal)).toBe("provider_auth_failed");

  const hanging: ClaudeFetch = (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new DOMException("aborted", "AbortError"));
      });
    });
  const controller = new AbortController();
  const waiting = createAnthropicClientFactory({ fetch: hanging })(
    API_KEY,
  ).readModel("claude-sonnet-5-5", { signal: controller.signal });
  controller.abort();
  const stopped: unknown = await waiting.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(claudeFailureOf(stopped, controller.signal)).toBe("aborted");
});

test("readModel does not retry an answer that the SDK would retry, such as a 529 or a 500", async () => {
  for (const [status, type, failure] of [
    [529, "overloaded_error", "provider_overloaded"],
    [500, "api_error", "provider_unavailable"],
  ] as const) {
    let calls = 0;
    const answering = methodFetch(() => {
      calls += 1;
      return new Response(
        JSON.stringify({ type: "error", error: { type, message: "wait" } }),
        {
          status,
          headers: {
            "content-type": "application/json",
            // The wait that the SDK would take before a retry is a
            // millisecond, so that a retry, if any, shows here at once.
            "retry-after-ms": "1",
          },
        },
      );
    });
    const signal = new AbortController().signal;
    const error: unknown = await createAnthropicClientFactory({
      fetch: answering.fetch,
    })(API_KEY)
      .readModel("claude-sonnet-5-5", { signal })
      .then(
        () => null,
        (reason: unknown) => reason,
      );
    // One request: the SDK's own default would have sent three.
    expect(calls, String(status)).toBe(1);
    expect(claudeFailureOf(error, signal)).toBe(failure);
  }
  // A run's request still retries the same answer.
  let runCalls = 0;
  const overloaded = methodFetch(() => {
    runCalls += 1;
    return new Response(
      JSON.stringify({
        type: "error",
        error: { type: "overloaded_error", message: "wait" },
      }),
      {
        status: 529,
        headers: {
          "content-type": "application/json",
          "retry-after-ms": "1",
        },
      },
    );
  });
  await createAnthropicClientFactory({ fetch: overloaded.fetch })(API_KEY)
    .create(PARAMS, { signal: new AbortController().signal })
    .catch(() => undefined);
  expect(runCalls).toBe(3);
});

test("readModel ends a request that does not answer after CLAUDE_KEY_CHECK_TIMEOUT_MS, as provider_timeout, far before a run's timeout", async () => {
  vi.useFakeTimers();
  try {
    let calls = 0;
    const hanging: ClaudeFetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        calls += 1;
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    const controller = new AbortController();
    let settled = false;
    const waiting = createAnthropicClientFactory({ fetch: hanging })(API_KEY)
      .readModel("claude-sonnet-5-5", { signal: controller.signal })
      .then(
        () => null,
        (reason: unknown) => reason,
      )
      .finally(() => {
        settled = true;
      });
    await vi.advanceTimersByTimeAsync(CLAUDE_KEY_CHECK_TIMEOUT_MS - 1);
    expect(calls).toBe(1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    if (!settled) {
      // Without the check's own timeout the request would wait for a
      // run's; end it so that the test fails on the assertion below
      // instead of hanging.
      controller.abort();
    }
    const error = await waiting;
    expect(settled && !controller.signal.aborted).toBe(true);
    expect(error).toBeInstanceOf(Anthropic.APIConnectionTimeoutError);
    expect(claudeFailureOf(error, controller.signal)).toBe("provider_timeout");
    // No retry after the timeout either.
    expect(calls).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

// The time limit of a request covers its answer's body as well: an answer
// that sends its status and headers and then stalls would otherwise hold a
// key check, or a run, for as long as the connection stays open.

/**
 * An answer whose body starts and then stalls. As the body of every
 * `fetch`, it fails once the request's signal aborts.
 */
function stalledAnswer(status: number, init: RequestInit | undefined) {
  const signal = init?.signal;
  return new Response(
    new ReadableStream({
      start: (controller) => {
        controller.enqueue(new TextEncoder().encode("{"));
        signal?.addEventListener("abort", () => {
          controller.error(signal.reason);
        });
      },
    }),
    {
      status,
      headers: { "content-type": "application/json", "retry-after-ms": "1" },
    },
  );
}

/** What `promise` rejected with, or null, and whether it settled yet. */
function outcomeOf(promise: Promise<unknown>) {
  const outcome = {
    settled: false,
    error: promise
      .then(
        () => null,
        (reason: unknown) => reason,
      )
      .finally(() => {
        outcome.settled = true;
      }),
  };
  return outcome;
}

test("readModel ends an answer whose body stalls after CLAUDE_KEY_CHECK_TIMEOUT_MS, as provider_timeout, whatever its status is", async () => {
  vi.useFakeTimers();
  try {
    for (const status of [200, 401, 500]) {
      let calls = 0;
      const fetch: ClaudeFetch = async (_input, init) => {
        calls += 1;
        return stalledAnswer(status, init);
      };
      const controller = new AbortController();
      const waiting = outcomeOf(
        createAnthropicClientFactory({ fetch })(API_KEY).readModel(
          "claude-sonnet-5-5",
          {
            signal: controller.signal,
          },
        ),
      );
      await vi.advanceTimersByTimeAsync(CLAUDE_KEY_CHECK_TIMEOUT_MS - 1);
      expect(waiting.settled, String(status)).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const inTime = waiting.settled;
      // Ends a request without the limit, so that the test fails below
      // instead of hanging.
      controller.abort();
      const error = await waiting.error;
      expect(inTime, String(status)).toBe(true);
      expect(error, String(status)).toBeInstanceOf(
        Anthropic.APIConnectionTimeoutError,
      );
      expect(claudeFailureOf(error, new AbortController().signal)).toBe(
        "provider_timeout",
      );
      expect(calls, String(status)).toBe(1);
      expect(vi.getTimerCount(), String(status)).toBe(0);
    }
  } finally {
    vi.useRealTimers();
  }
});

test("the time limit of a run's request holds for each attempt with its answer's body, and an attempt that stalls is sent again as one that never answers", async () => {
  vi.useFakeTimers();
  try {
    // The first attempt stalls, and the second one answers within its own
    // time, which starts anew.
    let calls = 0;
    const slow: ClaudeFetch = async (_input, init) => {
      calls += 1;
      if (calls === 1) {
        return stalledAnswer(200, init);
      }
      await new Promise((resolve) => {
        setTimeout(resolve, CLAUDE_REQUEST_TIMEOUT_MS - 1);
      });
      return new Response(JSON.stringify(MESSAGE), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const signal = new AbortController().signal;
    const answered = createAnthropicClientFactory({ fetch: slow })(
      API_KEY,
    ).create(PARAMS, { signal });
    const answering = outcomeOf(answered);
    await vi.advanceTimersByTimeAsync(CLAUDE_REQUEST_TIMEOUT_MS - 1);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(CLAUDE_REQUEST_TIMEOUT_MS);
    expect(answering.settled).toBe(true);
    await expect(answered).resolves.toMatchObject({ id: MESSAGE.id });
    expect(vi.getTimerCount()).toBe(0);

    // Every attempt stalls, be it an answer or a refusal that is sent again.
    for (const status of [200, 503]) {
      let stalls = 0;
      const stalled: ClaudeFetch = async (_input, init) => {
        stalls += 1;
        return stalledAnswer(status, init);
      };
      const controller = new AbortController();
      const waiting = outcomeOf(
        createAnthropicClientFactory({ fetch: stalled })(API_KEY).create(
          PARAMS,
          {
            signal: controller.signal,
          },
        ),
      );
      // The SDK waits at most 8 seconds before an attempt.
      await vi.advanceTimersByTimeAsync(
        (CLAUDE_MAX_RETRIES + 1) * (CLAUDE_REQUEST_TIMEOUT_MS + 8_000),
      );
      const inTime = waiting.settled;
      controller.abort();
      const error = await waiting.error;
      expect(inTime, String(status)).toBe(true);
      expect(stalls, String(status)).toBe(CLAUDE_MAX_RETRIES + 1);
      expect(claudeFailureOf(error, signal), String(status)).toBe(
        "provider_timeout",
      );
      expect(vi.getTimerCount(), String(status)).toBe(0);
    }
  } finally {
    vi.useRealTimers();
  }
});

test("an abort ends a request whose answer's body stalls at once, and no request leaves a timer or a listener behind", async () => {
  vi.useFakeTimers();
  try {
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    for (const [answer, failure] of [
      [() => json(200, MESSAGE), null],
      [() => json(401, { error: { message: "no" } }), "provider_auth_failed"],
      [(init: RequestInit | undefined) => stalledAnswer(200, init), "aborted"],
      [(init: RequestInit | undefined) => stalledAnswer(401, init), "aborted"],
    ] as const) {
      for (const send of ["readModel", "create"] as const) {
        const name = `${send} ${String(failure)}`;
        const controller = new AbortController();
        const { signal } = controller;
        const client = createAnthropicClientFactory({
          fetch: async (_input, init) => answer(init),
        })(API_KEY);
        const waiting = outcomeOf(
          send === "create"
            ? client.create(PARAMS, { signal })
            : client.readModel("claude-sonnet-5-5", { signal }),
        );
        await vi.advanceTimersByTimeAsync(1_000);
        expect(waiting.settled, name).toBe(failure !== "aborted");
        if (failure === "aborted") {
          controller.abort();
          await vi.advanceTimersByTimeAsync(0);
          expect(waiting.settled, name).toBe(true);
        }
        const error = await waiting.error;
        if (failure === null) {
          expect(error, name).toBeNull();
        } else {
          expect(claudeFailureOf(error, signal), name).toBe(failure);
        }
        expect(vi.getTimerCount(), name).toBe(0);
        expect(getEventListeners(signal, "abort"), name).toEqual([]);
      }
    }
  } finally {
    vi.useRealTimers();
  }
});

/**
 * An answer whose body breaks off with `lost` once it is read, without an
 * abort, as when its connection is lost after the headers.
 */
function brokenAnswer(
  status: number,
  lost: Error = new TypeError("terminated"),
  headers: Record<string, string> = {},
) {
  let started = false;
  return new Response(
    new ReadableStream({
      pull: (controller) => {
        if (started) {
          controller.error(lost);
          return;
        }
        started = true;
        controller.enqueue(new TextEncoder().encode("{"));
      },
    }),
    {
      status,
      headers: {
        "content-type": "application/json",
        "retry-after-ms": "1",
        ...headers,
      },
    },
  );
}

test("a refusal whose body breaks off counts by its status: a run's request is sent again after a 429 or a 503, and a 401 is final", async () => {
  const signal = new AbortController().signal;
  for (const status of [429, 503]) {
    let calls = 0;
    const once: ClaudeFetch = async () => {
      calls += 1;
      return calls === 1
        ? brokenAnswer(status)
        : new Response(JSON.stringify(MESSAGE), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
    };
    await expect(
      createAnthropicClientFactory({ fetch: once })(API_KEY).create(PARAMS, {
        signal,
      }),
      String(status),
    ).resolves.toMatchObject({ id: MESSAGE.id });
    expect(calls, String(status)).toBe(2);
  }
  for (const [status, failure, attempts] of [
    [429, "provider_rate_limited", CLAUDE_MAX_RETRIES + 1],
    [503, "provider_unavailable", CLAUDE_MAX_RETRIES + 1],
    [401, "provider_auth_failed", 1],
  ] as const) {
    let calls = 0;
    const always: ClaudeFetch = async () => {
      calls += 1;
      return brokenAnswer(status);
    };
    const error = await outcomeOf(
      createAnthropicClientFactory({ fetch: always })(API_KEY).create(PARAMS, {
        signal,
      }),
    ).error;
    expect(claudeFailureOf(error, signal), String(status)).toBe(failure);
    expect(calls, String(status)).toBe(attempts);
  }
});

/**
 * How a lost connection fails the body of an answer: as the global `fetch`
 * reports it, and as the `fetch` of an Electron session does.
 */
const LOST_CONNECTIONS = [
  new TypeError("terminated"),
  new Error("net::ERR_CONNECTION_RESET"),
];

test("a run's request whose good answer breaks off is sent again as after any lost connection, and when no attempt brings a whole answer, the provider could not be reached", async () => {
  vi.useFakeTimers();
  try {
    const { signal } = new AbortController();
    for (const lost of LOST_CONNECTIONS) {
      for (const [send, broken, attempts, failure] of [
        ["create", 1, 2, null],
        ["create", Infinity, CLAUDE_MAX_RETRIES + 1, "provider_unreachable"],
        // The key check is not sent again after any failure.
        ["readModel", Infinity, 1, "provider_unreachable"],
      ] as const) {
        const name = `${lost.name} ${send} ${String(broken)}`;
        let calls = 0;
        const fetch: ClaudeFetch = async () => {
          calls += 1;
          return calls <= broken
            ? brokenAnswer(200, lost)
            : new Response(JSON.stringify(MESSAGE), {
                status: 200,
                headers: { "content-type": "application/json" },
              });
        };
        const client = createAnthropicClientFactory({ fetch })(API_KEY);
        const waiting = outcomeOf(
          send === "create"
            ? client.create(PARAMS, { signal }).then((answer) => {
                expect(answer, name).toMatchObject({ id: MESSAGE.id });
              })
            : client.readModel("claude-sonnet-5-5", { signal }),
        );
        // The SDK waits at most 8 seconds before an attempt.
        await vi.advanceTimersByTimeAsync(CLAUDE_MAX_RETRIES * 8_000);
        const error = await waiting.error;
        expect(
          error === null ? null : claudeFailureOf(error, signal),
          name,
        ).toBe(failure);
        expect(calls, name).toBe(attempts);
        expect(vi.getTimerCount(), name).toBe(0);
        expect(getEventListeners(signal, "abort"), name).toEqual([]);
      }
    }
  } finally {
    vi.useRealTimers();
  }
});

test("a good answer that breaks off and says that the request must not be sent again is not asked for again", async () => {
  vi.useFakeTimers();
  try {
    const { signal } = new AbortController();
    const failures: string[] = [];
    for (const lost of LOST_CONNECTIONS) {
      let calls = 0;
      const fetch: ClaudeFetch = async () => {
        calls += 1;
        return brokenAnswer(200, lost, { "x-should-retry": "false" });
      };
      const waiting = outcomeOf(
        createAnthropicClientFactory({ fetch })(API_KEY).create(PARAMS, {
          signal,
        }),
      );
      await vi.advanceTimersByTimeAsync(CLAUDE_MAX_RETRIES * 8_000);
      const error = await waiting.error;
      expect(error, lost.name).not.toBeNull();
      failures.push(claudeFailureOf(error, signal));
      expect(calls, lost.name).toBe(1);
    }
    // The SDK counts only the first error, a `TypeError`, as a lost connection.
    expect(failures).toEqual(["provider_unreachable", "provider_failed"]);
  } finally {
    vi.useRealTimers();
  }
});
