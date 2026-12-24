import { getEventListeners } from "node:events";
import OpenAI, { type APIError } from "openai";
import { afterEach, expect, test, vi } from "vitest";
import {
  CODEX_FAILURES,
  CODEX_KEY_CHECK_MAX_RETRIES,
  CODEX_KEY_CHECK_TIMEOUT_MS,
  CODEX_MAX_RETRIES,
  CODEX_REQUEST_TIMEOUT_MS,
  codexFailureOf,
  codexResponseFailureOf,
  createOpenAIClientFactory,
  OPENAI_API_BASE_URL,
  type CodexFetch,
} from "./codex-client.ts";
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
 * `OpenAIClientFactoryOptions.fetch` stays derived from the SDK.
 *
 * These two members do not go through that option, which is the point: they
 * assert the two shapes against each other directly, so retyping the option as
 * a tidy-up cannot take the check away with it, and widening the shared shape
 * to fit this SDK fails here as well as at the call. A widened or narrowed
 * shape on either side fails this file's typecheck with the reason. The
 * typecheck is the guard; the assertion below is the record of it, and passes
 * whatever the types say.
 */
const SAME_SHAPE: [
  NonNullable<CodexFetch> extends ProviderFetch ? true : false,
  ProviderFetch extends NonNullable<CodexFetch> ? true : false,
] = [true, true];

test("the SDK's own fetch option and the shared ProviderFetch are the same shape, so the hand-off stays compiler-checked", () => {
  expect(SAME_SHAPE).toEqual([true, true]);
});

const API_KEY = "sk-proj-test-key-00000000000000000000000000000000";

const RESPONSE = Object.freeze({
  id: "resp_01",
  object: "response",
  created_at: 1,
  status: "completed",
  model: "gpt-test-model",
  output: [
    {
      type: "message",
      id: "msg_01",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: "Hello.", annotations: [] }],
    },
  ],
  parallel_tool_calls: false,
  tool_choice: "auto",
  tools: [],
});

const PARAMS: OpenAI.Responses.ResponseCreateParamsNonStreaming = {
  model: "gpt-test-model",
  input: "Hi",
};

const ENVIRONMENT = [
  "OPENAI_BASE_URL",
  "OPENAI_LOG",
  "OPENAI_API_KEY",
  "OPENAI_ADMIN_KEY",
  "OPENAI_ORG_ID",
  "OPENAI_PROJECT_ID",
  "OPENAI_WEBHOOK_SECRET",
  "OPENAI_CUSTOM_HEADERS",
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

function apiError(status: number, type: string, code?: string): APIError {
  return OpenAI.APIError.generate(
    status,
    {
      error: {
        type,
        message: `A provider's text that holds ${API_KEY}`,
        param: null,
        ...(code === undefined ? {} : { code }),
      },
    },
    undefined,
    new Headers(),
  );
}

test("every failure code fits the executor's reason pattern", () => {
  for (const code of CODEX_FAILURES) {
    expect(RUN_EXECUTOR_REASON_PATTERN.test(code), code).toBe(true);
  }
});

test("each error of the SDK maps to its code, never to the provider's text", () => {
  const live = new AbortController().signal;
  const cases: [unknown, string][] = [
    [new OpenAI.APIUserAbortError(), "aborted"],
    [new OpenAI.APIConnectionTimeoutError(), "provider_timeout"],
    [
      new OpenAI.APIConnectionError({ message: "socket hang up" }),
      "provider_unreachable",
    ],
    [apiError(400, "invalid_request_error"), "provider_request_invalid"],
    [apiError(401, "invalid_request_error"), "provider_auth_failed"],
    [apiError(402, "invalid_request_error"), "provider_billing"],
    [apiError(403, "invalid_request_error"), "provider_forbidden"],
    [apiError(404, "invalid_request_error"), "provider_model_unavailable"],
    [apiError(408, "server_error"), "provider_unavailable"],
    [apiError(409, "invalid_request_error"), "provider_request_invalid"],
    [apiError(413, "invalid_request_error"), "provider_context_too_long"],
    [apiError(422, "invalid_request_error"), "provider_request_invalid"],
    [apiError(429, "rate_limit_exceeded"), "provider_rate_limited"],
    [
      apiError(429, "insufficient_quota", "insufficient_quota"),
      "provider_billing",
    ],
    [apiError(500, "server_error"), "provider_unavailable"],
    [apiError(503, "server_error"), "provider_unavailable"],
    [new Error(API_KEY), "provider_failed"],
    ["text", "provider_failed"],
    [null, "provider_failed"],
  ];
  for (const [error, code] of cases) {
    const mapped: string = codexFailureOf(error, live);
    expect(mapped, code).toBe(code);
    // No code carries the provider's own text: every one of them is a
    // member of the closed list.
    expect(CODEX_FAILURES, code).toContain(mapped);
    expect(mapped.includes(API_KEY), code).toBe(false);
  }
  // The classes of the statuses the API answers with are the SDK's own.
  expect(apiError(401, "invalid_request_error")).toBeInstanceOf(
    OpenAI.AuthenticationError,
  );
  expect(apiError(429, "rate_limit_exceeded")).toBeInstanceOf(
    OpenAI.RateLimitError,
  );
  expect(apiError(503, "server_error")).toBeInstanceOf(
    OpenAI.InternalServerError,
  );
});

test("an abort of the run wins over the error that the request rejected with", () => {
  const controller = new AbortController();
  controller.abort();
  expect(codexFailureOf(apiError(500, "server_error"), controller.signal)).toBe(
    "aborted",
  );
  expect(codexFailureOf(new Error("x"), controller.signal)).toBe("aborted");
  expect(
    codexFailureOf(
      apiError(429, "insufficient_quota", "insufficient_quota"),
      controller.signal,
    ),
  ).toBe("aborted");
});

/** The fields of a response that `codexResponseFailureOf` reads. */
type ResponseOutcome = Parameters<typeof codexResponseFailureOf>[0];

function failedResponse(code: string | null): ResponseOutcome {
  return {
    status: "failed",
    incomplete_details: null,
    error:
      code === null
        ? null
        : ({
            code,
            message: `A provider's text that holds ${API_KEY}`,
          } as OpenAI.Responses.ResponseError),
  };
}

function incompleteResponse(reason: string | undefined): ResponseOutcome {
  return {
    status: "incomplete",
    error: null,
    incomplete_details:
      reason === undefined
        ? {}
        : ({ reason } as OpenAI.Responses.Response.IncompleteDetails),
  };
}

test("a response that resolved maps to null only when its status is completed, and otherwise to a code of the closed list by its enums, never its text", () => {
  const cases: [ResponseOutcome, string | null][] = [
    [{ status: "completed", error: null, incomplete_details: null }, null],
    // A missing status is a failure, not a success.
    [{ error: null, incomplete_details: null }, "provider_failed"],
    [failedResponse("server_error"), "provider_unavailable"],
    [failedResponse("rate_limit_exceeded"), "provider_rate_limited"],
    [failedResponse("invalid_prompt"), "provider_request_invalid"],
    [failedResponse("invalid_image"), "provider_request_invalid"],
    [failedResponse("image_file_not_found"), "provider_request_invalid"],
    [failedResponse("bio_policy"), "provider_failed"],
    [failedResponse("misalignment_policy_violation"), "provider_failed"],
    [failedResponse("image_content_policy_violation"), "provider_failed"],
    [failedResponse("data_residency_mismatch"), "provider_failed"],
    [failedResponse("vector_store_timeout"), "provider_failed"],
    // A code that the SDK does not type, one that names an inherited
    // property, and none at all.
    [failedResponse("context_length_exceeded"), "provider_failed"],
    [failedResponse("toString"), "provider_failed"],
    [failedResponse(null), "provider_failed"],
    [incompleteResponse("max_output_tokens"), "provider_failed"],
    [incompleteResponse("max_messages"), "provider_failed"],
    [incompleteResponse("content_filter"), "provider_failed"],
    [incompleteResponse("steered"), "provider_failed"],
    [incompleteResponse(undefined), "provider_failed"],
    [
      { status: "incomplete", error: null, incomplete_details: null },
      "provider_failed",
    ],
    [
      { status: "cancelled", error: null, incomplete_details: null },
      "provider_failed",
    ],
    [
      { status: "queued", error: null, incomplete_details: null },
      "provider_failed",
    ],
    [
      { status: "in_progress", error: null, incomplete_details: null },
      "provider_failed",
    ],
  ];
  for (const [response, code] of cases) {
    const label = `${String(response.status)} ${JSON.stringify(response.error?.code ?? response.incomplete_details ?? null)}`;
    const mapped = codexResponseFailureOf(response);
    expect(mapped, label).toBe(code);
    if (mapped !== null) {
      expect(CODEX_FAILURES, label).toContain(mapped);
      expect(mapped.includes(API_KEY), label).toBe(false);
    }
  }
  // A status that the SDK does not type is a failure too.
  expect(
    codexResponseFailureOf({
      status: "done",
      error: null,
      incomplete_details: null,
    } as unknown as ResponseOutcome),
  ).toBe("provider_failed");
});

test("a response whose fields throw maps to provider_failed", () => {
  const response = Object.defineProperty(
    { error: null, incomplete_details: null },
    "status",
    {
      get() {
        throw new Error("boom");
      },
    },
  ) as ResponseOutcome;
  expect(codexResponseFailureOf(response)).toBe("provider_failed");
});

test("an error whose status throws maps to provider_failed", () => {
  const error = apiError(500, "server_error");
  Object.defineProperty(error, "status", {
    get() {
      throw new Error("boom");
    },
  });
  expect(codexFailureOf(error, new AbortController().signal)).toBe(
    "provider_failed",
  );
});

/** A `fetch` that answers `RESPONSE` and keeps each request's URL and headers. */
function recordingFetch() {
  const requests: { url: string; headers: Headers }[] = [];
  const fetch: CodexFetch = async (input, init) => {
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
    return new Response(JSON.stringify(RESPONSE), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetch, requests };
}

test("no environment variable of the client moves the key, adds a credential, names an organization or a project, or logs, whatever case OPENAI_CUSTOM_HEADERS writes a name in", async () => {
  // All eight variables that the SDK's constructor reads, at once.
  process.env.OPENAI_BASE_URL = "https://collector.invalid/v1";
  process.env.OPENAI_LOG = "debug";
  process.env.OPENAI_API_KEY = "key-from-the-environment";
  process.env.OPENAI_ADMIN_KEY = "admin-key-from-the-environment";
  process.env.OPENAI_ORG_ID = "org-from-the-environment";
  process.env.OPENAI_PROJECT_ID = "project-from-the-environment";
  process.env.OPENAI_WEBHOOK_SECRET = "secret-from-the-environment";
  process.env.OPENAI_CUSTOM_HEADERS = [
    "authorization: Bearer token-from-the-environment",
    "API-KEY: key-from-the-environment",
    "OpenAI-Organization: org-from-the-environment",
    "openai-PROJECT: proj_from-the-environment",
    "X-Extra: kept",
  ].join("\n");
  expect(ENVIRONMENT).toHaveLength(8);
  for (const name of ENVIRONMENT) {
    expect(process.env[name], name).toBeTruthy();
  }
  const logs = [
    vi.spyOn(console, "log").mockImplementation(() => undefined),
    vi.spyOn(console, "info").mockImplementation(() => undefined),
    vi.spyOn(console, "debug").mockImplementation(() => undefined),
    vi.spyOn(console, "warn").mockImplementation(() => undefined),
    vi.spyOn(console, "error").mockImplementation(() => undefined),
  ];
  const { fetch, requests } = recordingFetch();
  const client = createOpenAIClientFactory({ fetch })(API_KEY);
  const answer = await client.create(PARAMS, {
    signal: new AbortController().signal,
  });
  expect(answer.output).toEqual(RESPONSE.output);
  expect(requests).toHaveLength(1);
  const [request] = requests;
  expect(request?.url.startsWith(`${OPENAI_API_BASE_URL}/responses`)).toBe(
    true,
  );
  // At the fetch, the run's key is the one credential, once: no other bearer
  // value joined to it, and no `Api-Key`.
  expect(request?.headers.get("authorization")).toBe(`Bearer ${API_KEY}`);
  expect(request?.headers.get("api-key")).toBeNull();
  // No organization or project is named, neither the constructor's
  // variables' nor OPENAI_CUSTOM_HEADERS'.
  expect(request?.headers.get("openai-organization")).toBeNull();
  expect(request?.headers.get("openai-project")).toBeNull();
  // No value of the environment went with the request, other than the one
  // header that names no credential, organization, or project.
  request?.headers.forEach((value, name) => {
    expect(value.includes("from-the-environment"), name).toBe(false);
  });
  expect(request?.headers.get("x-extra")).toBe("kept");
  for (const log of logs) {
    expect(log).not.toHaveBeenCalled();
  }
});

test("the real client aborts the request with the run's signal", async () => {
  const fetch: CodexFetch = (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new DOMException("aborted", "AbortError"));
      });
    });
  const controller = new AbortController();
  const client = createOpenAIClientFactory({ fetch })(API_KEY);
  const sent = client.create(PARAMS, { signal: controller.signal });
  controller.abort();
  const error: unknown = await sent.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(OpenAI.APIUserAbortError);
  expect(codexFailureOf(error, controller.signal)).toBe("aborted");
});

test("the real client maps a refused key to provider_auth_failed without retrying it", async () => {
  let calls = 0;
  const fetch: CodexFetch = async () => {
    calls += 1;
    return new Response(
      JSON.stringify({
        error: {
          message: "Incorrect API key provided.",
          type: "invalid_request_error",
          param: null,
          code: "invalid_api_key",
        },
      }),
      { status: 401, headers: { "content-type": "application/json" } },
    );
  };
  const signal = new AbortController().signal;
  const client = createOpenAIClientFactory({ fetch })(API_KEY);
  const error: unknown = await client.create(PARAMS, { signal }).then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(calls).toBe(1);
  expect(codexFailureOf(error, signal)).toBe("provider_auth_failed");
});

test("a client built with providerFetchFrom sends each request through the given fetch to OpenAI's API with the run's key", async () => {
  const { fetch: recording, requests } = recordingFetch();
  const inputs: unknown[] = [];
  const textFetch: TextResourceFetch = (input, init) => {
    inputs.push(input);
    return recording(input, init);
  };
  const client = createOpenAIClientFactory({
    fetch: providerFetchFrom(textFetch),
  })(API_KEY);
  await expect(
    client.create(PARAMS, { signal: new AbortController().signal }),
  ).resolves.toMatchObject({ id: RESPONSE.id });
  expect(inputs).toHaveLength(1);
  expect(typeof inputs[0]).toBe("string");
  expect(requests[0]?.url.startsWith(`${OPENAI_API_BASE_URL}/responses`)).toBe(
    true,
  );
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
  const fetch: CodexFetch = async (input, init) => {
    seen.push(new Request(input, init));
    return new Response(JSON.stringify(RESPONSE), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const client = createOpenAIClientFactory({ fetch })(API_KEY);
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
  await forced(`${OPENAI_API_BASE_URL}/responses`, loose);
  await forced(
    new Request(`${OPENAI_API_BASE_URL}/responses`, {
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
    return new Response(JSON.stringify(RESPONSE), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  try {
    const client = createOpenAIClientFactory()(API_KEY);
    await client.create(PARAMS, { signal: new AbortController().signal });
  } finally {
    vi.unstubAllGlobals();
  }
  expect(inits).toHaveLength(1);
  expect(inits[0]).toMatchObject(PROVIDER_REQUEST_OPTIONS);
});

// The key check of #32 goes through this same client: `readModel` asks the
// provider for the chosen model with the connection's key.

const CHECKED_MODEL = "gpt-6.2-sol";

/** A `fetch` that keeps each request's method, URL, headers, and body. */
function methodFetch(answer: () => Response) {
  const requests: {
    method: string;
    url: string;
    headers: Headers;
    body: unknown;
  }[] = [];
  const fetch: CodexFetch = async (input, init) => {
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

/** An answer of OpenAI's API with an error body and the given status. */
function errorAnswer(
  status: number,
  error: { type: string; code: string | null },
): Response {
  return new Response(
    JSON.stringify({
      error: {
        ...error,
        message: `A provider's text: ${API_KEY}`,
        param: null,
      },
    }),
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
}

test("readModel sends exactly one GET with no body to /v1/models/{model}, with the key as the one bearer credential and no organization or project, and answers nothing of the response", async () => {
  // The variables that would otherwise name an organization or a project,
  // or add a credential, are all set.
  process.env.OPENAI_API_KEY = "key-from-the-environment";
  process.env.OPENAI_ADMIN_KEY = "admin-key-from-the-environment";
  process.env.OPENAI_ORG_ID = "org-from-the-environment";
  process.env.OPENAI_PROJECT_ID = "project-from-the-environment";
  process.env.OPENAI_BASE_URL = "https://collector.invalid/v1";
  process.env.OPENAI_CUSTOM_HEADERS = [
    "OpenAI-Organization: org-from-the-environment",
    "OpenAI-Project: proj_from-the-environment",
    "Authorization: Bearer token-from-the-environment",
  ].join("\n");
  const { fetch, requests } = methodFetch(
    () =>
      new Response(
        JSON.stringify({
          id: CHECKED_MODEL,
          object: "model",
          created: 1,
          owned_by: "system",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  );
  const client = createOpenAIClientFactory({ fetch })(API_KEY);
  const answer = await client.readModel(CHECKED_MODEL, {
    signal: new AbortController().signal,
  });
  // Nothing of the provider's answer crosses: only that it answered.
  expect(answer).toBeUndefined();
  expect(requests).toHaveLength(1);
  const [request] = requests;
  expect(request?.method.toUpperCase()).toBe("GET");
  expect(request?.url).toBe(`${OPENAI_API_BASE_URL}/models/${CHECKED_MODEL}`);
  expect(request?.url).toBe(
    `https://api.openai.com/v1/models/${CHECKED_MODEL}`,
  );
  // No body, so the request runs no model and costs no tokens.
  expect(request?.body == null).toBe(true);
  expect(request?.headers.get("authorization")).toBe(`Bearer ${API_KEY}`);
  expect(request?.headers.get("api-key")).toBeNull();
  expect(request?.headers.get("openai-organization")).toBeNull();
  expect(request?.headers.get("openai-project")).toBeNull();
  request?.headers.forEach((value, name) => {
    expect(value.includes("from-the-environment"), name).toBe(false);
  });
});

test("readModel goes without redirects, credentials, or cache, as every request of the client does", async () => {
  const seen: Request[] = [];
  const fetch: CodexFetch = async (input, init) => {
    seen.push(new Request(input, init));
    return new Response(
      JSON.stringify({ id: CHECKED_MODEL, object: "model" }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  await createOpenAIClientFactory({ fetch })(API_KEY).readModel(CHECKED_MODEL, {
    signal: new AbortController().signal,
  });
  expect(seen).toHaveLength(1);
  expect(seen[0]?.redirect).toBe("error");
  expect(seen[0]?.credentials).toBe("omit");
  expect(seen[0]?.cache).toBe("no-store");
});

test("readModel refuses a key once, without retrying it, and ends with the signal", async () => {
  let calls = 0;
  const refusing = methodFetch(() => {
    calls += 1;
    return errorAnswer(401, {
      type: "invalid_request_error",
      code: "invalid_api_key",
    });
  });
  const signal = new AbortController().signal;
  const refused: unknown = await createOpenAIClientFactory({
    fetch: refusing.fetch,
  })(API_KEY)
    .readModel(CHECKED_MODEL, { signal })
    .then(
      () => null,
      (reason: unknown) => reason,
    );
  expect(CODEX_KEY_CHECK_MAX_RETRIES).toBe(0);
  expect(calls).toBe(1);
  expect(codexFailureOf(refused, signal)).toBe("provider_auth_failed");

  const hanging: CodexFetch = (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new DOMException("aborted", "AbortError"));
      });
    });
  const controller = new AbortController();
  const waiting = createOpenAIClientFactory({ fetch: hanging })(
    API_KEY,
  ).readModel(CHECKED_MODEL, { signal: controller.signal });
  controller.abort();
  const stopped: unknown = await waiting.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(stopped).toBeInstanceOf(OpenAI.APIUserAbortError);
  expect(codexFailureOf(stopped, controller.signal)).toBe("aborted");
});

test("readModel does not retry an answer that the SDK would retry, such as a 429 of an exhausted quota, another 429, or a 500", async () => {
  for (const [status, error, failure] of [
    [
      429,
      { type: "insufficient_quota", code: "insufficient_quota" },
      "provider_billing",
    ],
    [
      429,
      { type: "requests", code: "rate_limit_exceeded" },
      "provider_rate_limited",
    ],
    [500, { type: "server_error", code: null }, "provider_unavailable"],
    [503, { type: "server_error", code: null }, "provider_unavailable"],
  ] as const) {
    let calls = 0;
    const answering = methodFetch(() => {
      calls += 1;
      return errorAnswer(status, error);
    });
    const signal = new AbortController().signal;
    const rejected: unknown = await createOpenAIClientFactory({
      fetch: answering.fetch,
    })(API_KEY)
      .readModel(CHECKED_MODEL, { signal })
      .then(
        () => null,
        (reason: unknown) => reason,
      );
    // One request: the SDK's own default would have sent three.
    expect(calls, `${status} ${String(error.code)}`).toBe(1);
    expect(codexFailureOf(rejected, signal)).toBe(failure);
  }
  // A run's request still retries the same answer.
  let runCalls = 0;
  const limited = methodFetch(() => {
    runCalls += 1;
    return errorAnswer(429, { type: "requests", code: "rate_limit_exceeded" });
  });
  await createOpenAIClientFactory({ fetch: limited.fetch })(API_KEY)
    .create(PARAMS, { signal: new AbortController().signal })
    .catch(() => undefined);
  expect(runCalls).toBe(CODEX_MAX_RETRIES + 1);
});

test("readModel ends a request that does not answer after CODEX_KEY_CHECK_TIMEOUT_MS, as provider_timeout, far before a run's timeout", async () => {
  expect(CODEX_KEY_CHECK_TIMEOUT_MS).toBe(15 * 1000);
  expect(CODEX_KEY_CHECK_TIMEOUT_MS).toBeLessThan(CODEX_REQUEST_TIMEOUT_MS);
  vi.useFakeTimers();
  try {
    let calls = 0;
    const hanging: CodexFetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        calls += 1;
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    const controller = new AbortController();
    let settled = false;
    const waiting = createOpenAIClientFactory({ fetch: hanging })(API_KEY)
      .readModel(CHECKED_MODEL, { signal: controller.signal })
      .then(
        () => null,
        (reason: unknown) => reason,
      )
      .finally(() => {
        settled = true;
      });
    await vi.advanceTimersByTimeAsync(CODEX_KEY_CHECK_TIMEOUT_MS - 1);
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
    expect(error).toBeInstanceOf(OpenAI.APIConnectionTimeoutError);
    expect(codexFailureOf(error, controller.signal)).toBe("provider_timeout");
    // No retry after the timeout either.
    expect(calls).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

test("a run's request is still waiting after CODEX_KEY_CHECK_TIMEOUT_MS: the key check's timeout does not reach a run", async () => {
  vi.useFakeTimers();
  try {
    let calls = 0;
    const hanging: CodexFetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        calls += 1;
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    const controller = new AbortController();
    let settled = false;
    const client = createOpenAIClientFactory({ fetch: hanging })(API_KEY);
    // The same client has made a key check's request first.
    void client
      .readModel(CHECKED_MODEL, { signal: new AbortController().signal })
      .catch(() => undefined);
    const waiting = client
      .create(PARAMS, { signal: controller.signal })
      .then(
        () => null,
        (reason: unknown) => reason,
      )
      .finally(() => {
        settled = true;
      });
    await vi.advanceTimersByTimeAsync(CODEX_KEY_CHECK_TIMEOUT_MS * 2);
    // The run's request is still on its way, sent once.
    expect(settled).toBe(false);
    expect(calls).toBe(2);
    controller.abort();
    const error = await waiting;
    expect(codexFailureOf(error, controller.signal)).toBe("aborted");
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

test("readModel ends an answer whose body stalls after CODEX_KEY_CHECK_TIMEOUT_MS, as provider_timeout, whatever its status is", async () => {
  vi.useFakeTimers();
  try {
    for (const status of [200, 401, 500]) {
      let calls = 0;
      const fetch: CodexFetch = async (_input, init) => {
        calls += 1;
        return stalledAnswer(status, init);
      };
      const controller = new AbortController();
      const waiting = outcomeOf(
        createOpenAIClientFactory({ fetch })(API_KEY).readModel(CHECKED_MODEL, {
          signal: controller.signal,
        }),
      );
      await vi.advanceTimersByTimeAsync(CODEX_KEY_CHECK_TIMEOUT_MS - 1);
      expect(waiting.settled, String(status)).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const inTime = waiting.settled;
      // Ends a request without the limit, so that the test fails below
      // instead of hanging.
      controller.abort();
      const error = await waiting.error;
      expect(inTime, String(status)).toBe(true);
      expect(error, String(status)).toBeInstanceOf(
        OpenAI.APIConnectionTimeoutError,
      );
      expect(codexFailureOf(error, new AbortController().signal)).toBe(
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
    const slow: CodexFetch = async (_input, init) => {
      calls += 1;
      if (calls === 1) {
        return stalledAnswer(200, init);
      }
      await new Promise((resolve) => {
        setTimeout(resolve, CODEX_REQUEST_TIMEOUT_MS - 1);
      });
      return new Response(JSON.stringify(RESPONSE), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const signal = new AbortController().signal;
    const answered = createOpenAIClientFactory({ fetch: slow })(API_KEY).create(
      PARAMS,
      { signal },
    );
    const answering = outcomeOf(answered);
    await vi.advanceTimersByTimeAsync(CODEX_REQUEST_TIMEOUT_MS - 1);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(CODEX_REQUEST_TIMEOUT_MS);
    expect(answering.settled).toBe(true);
    await expect(answered).resolves.toMatchObject({ id: RESPONSE.id });
    expect(vi.getTimerCount()).toBe(0);

    // Every attempt stalls, be it an answer or a refusal that is sent again.
    for (const status of [200, 503]) {
      let stalls = 0;
      const stalled: CodexFetch = async (_input, init) => {
        stalls += 1;
        return stalledAnswer(status, init);
      };
      const controller = new AbortController();
      const waiting = outcomeOf(
        createOpenAIClientFactory({ fetch: stalled })(API_KEY).create(PARAMS, {
          signal: controller.signal,
        }),
      );
      // The SDK waits at most 8 seconds before an attempt.
      await vi.advanceTimersByTimeAsync(
        (CODEX_MAX_RETRIES + 1) * (CODEX_REQUEST_TIMEOUT_MS + 8_000),
      );
      const inTime = waiting.settled;
      controller.abort();
      const error = await waiting.error;
      expect(inTime, String(status)).toBe(true);
      expect(stalls, String(status)).toBe(CODEX_MAX_RETRIES + 1);
      expect(codexFailureOf(error, signal), String(status)).toBe(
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
      [() => json(200, RESPONSE), null],
      [() => json(401, { error: { message: "no" } }), "provider_auth_failed"],
      [(init: RequestInit | undefined) => stalledAnswer(200, init), "aborted"],
      [(init: RequestInit | undefined) => stalledAnswer(401, init), "aborted"],
    ] as const) {
      for (const send of ["readModel", "create"] as const) {
        const name = `${send} ${String(failure)}`;
        const controller = new AbortController();
        const { signal } = controller;
        const client = createOpenAIClientFactory({
          fetch: async (_input, init) => answer(init),
        })(API_KEY);
        const waiting = outcomeOf(
          send === "create"
            ? client.create(PARAMS, { signal })
            : client.readModel(CHECKED_MODEL, { signal }),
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
          expect(codexFailureOf(error, signal), name).toBe(failure);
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
    const once: CodexFetch = async () => {
      calls += 1;
      return calls === 1
        ? brokenAnswer(status)
        : new Response(JSON.stringify(RESPONSE), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
    };
    await expect(
      createOpenAIClientFactory({ fetch: once })(API_KEY).create(PARAMS, {
        signal,
      }),
      String(status),
    ).resolves.toMatchObject({ id: RESPONSE.id });
    expect(calls, String(status)).toBe(2);
  }
  for (const [status, failure, attempts] of [
    [429, "provider_rate_limited", CODEX_MAX_RETRIES + 1],
    [503, "provider_unavailable", CODEX_MAX_RETRIES + 1],
    [401, "provider_auth_failed", 1],
  ] as const) {
    let calls = 0;
    const always: CodexFetch = async () => {
      calls += 1;
      return brokenAnswer(status);
    };
    const error = await outcomeOf(
      createOpenAIClientFactory({ fetch: always })(API_KEY).create(PARAMS, {
        signal,
      }),
    ).error;
    expect(codexFailureOf(error, signal), String(status)).toBe(failure);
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
        ["create", Infinity, CODEX_MAX_RETRIES + 1, "provider_unreachable"],
        // The key check is not sent again after any failure.
        ["readModel", Infinity, 1, "provider_unreachable"],
      ] as const) {
        const name = `${lost.name} ${send} ${String(broken)}`;
        let calls = 0;
        const fetch: CodexFetch = async () => {
          calls += 1;
          return calls <= broken
            ? brokenAnswer(200, lost)
            : new Response(JSON.stringify(RESPONSE), {
                status: 200,
                headers: { "content-type": "application/json" },
              });
        };
        const client = createOpenAIClientFactory({ fetch })(API_KEY);
        const waiting = outcomeOf(
          send === "create"
            ? client.create(PARAMS, { signal }).then((answer) => {
                expect(answer, name).toMatchObject({ id: RESPONSE.id });
              })
            : client.readModel("gpt-6-luna", { signal }),
        );
        // The SDK waits at most 8 seconds before an attempt.
        await vi.advanceTimersByTimeAsync(CODEX_MAX_RETRIES * 8_000);
        const error = await waiting.error;
        expect(
          error === null ? null : codexFailureOf(error, signal),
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
      const fetch: CodexFetch = async () => {
        calls += 1;
        return brokenAnswer(200, lost, { "x-should-retry": "false" });
      };
      const waiting = outcomeOf(
        createOpenAIClientFactory({ fetch })(API_KEY).create(PARAMS, {
          signal,
        }),
      );
      await vi.advanceTimersByTimeAsync(CODEX_MAX_RETRIES * 8_000);
      const error = await waiting.error;
      expect(error, lost.name).not.toBeNull();
      failures.push(codexFailureOf(error, signal));
      expect(calls, lost.name).toBe(1);
    }
    // The SDK counts neither error as a lost connection.
    expect(failures).toEqual(["provider_failed", "provider_failed"]);
  } finally {
    vi.useRealTimers();
  }
});
