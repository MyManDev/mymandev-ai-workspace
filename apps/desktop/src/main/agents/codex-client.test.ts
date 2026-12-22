import OpenAI, { type APIError } from "openai";
import { afterEach, expect, test, vi } from "vitest";
import {
  CODEX_FAILURES,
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
