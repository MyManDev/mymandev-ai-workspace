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
