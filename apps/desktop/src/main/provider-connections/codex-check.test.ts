import OpenAI, { type APIError } from "openai";
import { expect, test } from "vitest";
import type { CodexModelReadFactory } from "../agents/codex-client.ts";
import {
  CODEX_CREDENTIAL_FAILURES,
  type CodexCredentialResult,
  type LoadCodexCredential,
} from "../provider-keys/credential.ts";
import type { CodexModel } from "../provider-keys/models.ts";
import { createCodexKeyCheck } from "./codex-check.ts";
import type { ProviderKeyCheckTarget } from "./key-check.ts";

// The Codex adapter of the key check (#32): the credential loader of a run,
// the one hardened client of a run's requests, and one verdict of the
// closed list. The key reaches the client factory and nothing else. The
// mirror of claude-check.test.ts.

const CONNECTION = "0192f0a0-7b3c-7d4e-8f50-000000000101";
const MODEL = "gpt-6.2-sol" as CodexModel;
const OTHER_MODEL = "gpt-6.3-astra" as CodexModel;
/** An obvious fake key; no answer, call, or error of a check may hold it. */
const SENTINEL_KEY = "sk-proj-FAKE-SENTINEL-000000000000000000000000";

const TARGET: ProviderKeyCheckTarget = {
  providerConnectionId: CONNECTION,
  kind: "codex",
};

function apiError(status: number, type: string, code?: string): APIError {
  return OpenAI.APIError.generate(
    status,
    {
      error: {
        type,
        message: `A provider's text that holds ${SENTINEL_KEY}`,
        param: null,
        ...(code === undefined ? {} : { code }),
      },
    },
    undefined,
    new Headers(),
  );
}

interface Call {
  readonly key: string;
  readonly model: string;
  readonly signal: AbortSignal;
}

/** The client factory of the adapter, with what each request found. */
function fakeClient(answer: () => Promise<void> = () => Promise.resolve()) {
  const calls: Call[] = [];
  const client: CodexModelReadFactory = (key: string) => ({
    readModel: (model, request) => {
      calls.push({ key, model, signal: request.signal });
      return answer();
    },
  });
  return { calls, client };
}

function credentials(result: CodexCredentialResult): LoadCodexCredential {
  return () => Promise.resolve(result);
}

const LOADED: CodexCredentialResult = {
  ok: true,
  apiKey: SENTINEL_KEY,
  model: MODEL,
};

test("a credential that was loaded is sent to the client with the chosen model and the signal, and the answer is accepted", async () => {
  const { calls, client } = fakeClient();
  const ids: string[] = [];
  const check = createCodexKeyCheck({
    credentials: (id) => {
      ids.push(id);
      return Promise.resolve(LOADED);
    },
    client,
  });
  const controller = new AbortController();
  const answer = await check(TARGET, controller.signal);
  // The verdict names the model that the request named.
  expect(answer).toEqual({
    answer: "verdict",
    verdict: "accepted",
    model: MODEL,
  });
  expect(ids).toEqual([CONNECTION]);
  // One request, with the key and the chosen model.
  expect(calls).toEqual([
    { key: SENTINEL_KEY, model: MODEL, signal: controller.signal },
  ]);
  // The key went to the factory and nowhere else.
  expect(JSON.stringify(answer)).not.toContain(SENTINEL_KEY);

  // Another model in the key file is the model of the verdict, whatever
  // the service last read: the verdict is the provider's answer for it.
  const other = fakeClient(() =>
    Promise.reject(apiError(404, "invalid_request_error", "model_not_found")),
  );
  const checkOther = createCodexKeyCheck({
    credentials: credentials({ ...LOADED, model: OTHER_MODEL }),
    client: other.client,
  });
  expect(await checkOther(TARGET, new AbortController().signal)).toEqual({
    answer: "verdict",
    verdict: "model_refused",
    model: OTHER_MODEL,
  });
  expect(other.calls.map((call) => call.model)).toEqual([OTHER_MODEL]);
});

test("every reason why no credential was loaded is a refusal of the status's own vocabulary, and sends nothing", async () => {
  const refusals: Record<string, string> = {
    invalid_connection: "invalid",
    not_signed_in: "not_signed_in",
    not_listed: "not_listed",
    not_codex: "unsupported",
    credential_missing: "credential_missing",
    model_missing: "model_missing",
    unreadable: "unreadable",
    credential_unavailable: "unreadable",
  };
  for (const reason of CODEX_CREDENTIAL_FAILURES) {
    const { calls, client } = fakeClient();
    const check = createCodexKeyCheck({
      credentials: credentials({ ok: false, reason }),
      client,
    });
    expect(await check(TARGET, new AbortController().signal), reason).toEqual({
      answer: "refused",
      reason: refusals[reason],
    });
    expect(calls, reason).toEqual([]);
  }
  // Every reason of the loader is covered, and no other.
  expect(Object.keys(refusals).sort()).toEqual(
    [...CODEX_CREDENTIAL_FAILURES].sort(),
  );
});

test("each failed request becomes one verdict, read from the error's status and code and never from its text", async () => {
  const cases: [unknown, string][] = [
    [apiError(401, "invalid_request_error", "invalid_api_key"), "key_refused"],
    [apiError(401, "invalid_request_error"), "key_refused"],
    [apiError(403, "invalid_request_error"), "key_refused"],
    [apiError(402, "invalid_request_error"), "billing_problem"],
    [
      apiError(429, "insufficient_quota", "insufficient_quota"),
      "billing_problem",
    ],
    [
      apiError(404, "invalid_request_error", "model_not_found"),
      "model_refused",
    ],
    [apiError(404, "invalid_request_error"), "model_refused"],
    [apiError(400, "invalid_request_error"), "failed"],
    [apiError(409, "invalid_request_error"), "failed"],
    [apiError(413, "invalid_request_error"), "failed"],
    [apiError(422, "invalid_request_error"), "failed"],
    [apiError(429, "requests", "rate_limit_exceeded"), "failed"],
    [apiError(429, "requests"), "failed"],
    [apiError(408, "server_error"), "failed"],
    [apiError(500, "server_error"), "failed"],
    [apiError(502, "server_error"), "failed"],
    [apiError(503, "server_error"), "failed"],
    [new OpenAI.APIConnectionTimeoutError(), "failed"],
    [new OpenAI.APIConnectionError({ message: "socket hang up" }), "failed"],
    [new Error(SENTINEL_KEY), "failed"],
    ["text", "failed"],
    [null, "failed"],
  ];
  for (const [error, verdict] of cases) {
    const { client } = fakeClient(() => Promise.reject(error));
    const check = createCodexKeyCheck({
      credentials: credentials(LOADED),
      client,
    });
    const answer = await check(TARGET, new AbortController().signal);
    expect(answer, verdict).toEqual({
      answer: "verdict",
      verdict,
      model: MODEL,
    });
    expect(JSON.stringify(answer)).not.toContain(SENTINEL_KEY);
    expect(JSON.stringify(answer)).not.toContain("provider's text");
  }
});

test("a 403 is read by its code alone: an unsupported region says nothing about the key, every other 403 refuses it", async () => {
  const REGION = "unsupported_country_region_territory";
  const cases: [unknown, string][] = [
    [apiError(403, "request_forbidden", REGION), "failed"],
    // Every other 403 refuses the key, with another code or none.
    [apiError(403, "invalid_request_error"), "key_refused"],
    [
      apiError(403, "invalid_request_error", "model_not_allowed"),
      "key_refused",
    ],
    // A code of Object's prototype answers for nothing.
    [apiError(403, "invalid_request_error", "constructor"), "key_refused"],
    [apiError(403, "invalid_request_error", "__proto__"), "key_refused"],
    // The code counts only on a 403: on another status the status decides.
    [apiError(401, "invalid_request_error", REGION), "key_refused"],
    [apiError(404, "invalid_request_error", REGION), "model_refused"],
    [apiError(400, "invalid_request_error", REGION), "failed"],
    // The message is never read: a message that names the code is no code.
    [
      OpenAI.APIError.generate(
        403,
        {
          error: {
            type: "request_forbidden",
            message: `${REGION} ${SENTINEL_KEY}`,
            param: null,
          },
        },
        undefined,
        new Headers(),
      ),
      "key_refused",
    ],
  ];
  for (const [error, verdict] of cases) {
    const { client } = fakeClient(() => Promise.reject(error));
    const check = createCodexKeyCheck({
      credentials: credentials(LOADED),
      client,
    });
    const answer = await check(TARGET, new AbortController().signal);
    expect(
      answer,
      `${String((error as APIError).status)} ${String((error as APIError).code)}`,
    ).toEqual({
      answer: "verdict",
      verdict,
      model: MODEL,
    });
    expect(JSON.stringify(answer)).not.toContain(SENTINEL_KEY);
  }

  // A signal that ended meanwhile still wins over the code.
  const controller = new AbortController();
  const late = fakeClient(() => {
    controller.abort();
    return Promise.reject(apiError(403, "request_forbidden", REGION));
  });
  const checkLate = createCodexKeyCheck({
    credentials: credentials(LOADED),
    client: late.client,
  });
  expect(await checkLate(TARGET, controller.signal)).toEqual({
    answer: "aborted",
  });
});

test("only a 402 and a 429 of an exhausted quota are a billing problem: no other code is read as one", async () => {
  const cases: [unknown, string][] = [
    [apiError(402, "invalid_request_error"), "billing_problem"],
    [
      apiError(429, "insufficient_quota", "insufficient_quota"),
      "billing_problem",
    ],
    // `insufficient_quota` counts only on a 429, as for a run.
    [apiError(400, "invalid_request_error", "insufficient_quota"), "failed"],
    [apiError(409, "invalid_request_error", "insufficient_quota"), "failed"],
  ];
  // Codes that the package documents only for its beta Agents API are not
  // read: their status and meaning for this API are not established.
  for (const code of [
    "billing_not_active",
    "credit_balance_exhausted",
    "project_spend_limit_exceeded",
    "organization_spend_limit_exceeded",
  ]) {
    cases.push([apiError(400, "invalid_request_error", code), "failed"]);
    cases.push([apiError(429, "requests", code), "failed"]);
  }
  for (const [error, verdict] of cases) {
    const { client } = fakeClient(() => Promise.reject(error));
    const check = createCodexKeyCheck({
      credentials: credentials(LOADED),
      client,
    });
    const answer = await check(TARGET, new AbortController().signal);
    expect(
      answer,
      `${String((error as APIError).status)} ${String((error as APIError).code)}`,
    ).toEqual({
      answer: "verdict",
      verdict,
      model: MODEL,
    });
  }
});

test("an error whose code throws when read is read by its status alone", async () => {
  const error = apiError(
    403,
    "request_forbidden",
    "unsupported_country_region_territory",
  );
  Object.defineProperty(error, "code", {
    get() {
      throw new Error(SENTINEL_KEY);
    },
  });
  const { client } = fakeClient(() => Promise.reject(error));
  const check = createCodexKeyCheck({
    credentials: credentials(LOADED),
    client,
  });
  const answer = await check(TARGET, new AbortController().signal);
  expect(answer).toEqual({
    answer: "verdict",
    verdict: "key_refused",
    model: MODEL,
  });
  expect(JSON.stringify(answer)).not.toContain(SENTINEL_KEY);
});

test("a client factory that throws, with the key in its message, is failed, and the key is in no answer", async () => {
  const check = createCodexKeyCheck({
    credentials: credentials(LOADED),
    client: (key: string) => {
      throw new Error(`The client could not be built for ${key}`);
    },
  });
  const answer = await check(TARGET, new AbortController().signal);
  expect(answer).toEqual({
    answer: "verdict",
    verdict: "failed",
    model: MODEL,
  });
  expect(JSON.stringify(answer)).not.toContain(SENTINEL_KEY);
});

test("a request the SDK gave up is aborted, and no verdict is read from it", async () => {
  const { client } = fakeClient(() =>
    Promise.reject(new OpenAI.APIUserAbortError()),
  );
  const check = createCodexKeyCheck({
    credentials: credentials(LOADED),
    client,
  });
  expect(await check(TARGET, new AbortController().signal)).toEqual({
    answer: "aborted",
  });

  // A signal that ended meanwhile makes every error an abort.
  const controller = new AbortController();
  const late = fakeClient(() => {
    controller.abort();
    return Promise.reject(apiError(401, "invalid_request_error"));
  });
  const checkLate = createCodexKeyCheck({
    credentials: credentials(LOADED),
    client: late.client,
  });
  expect(await checkLate(TARGET, controller.signal)).toEqual({
    answer: "aborted",
  });
});

test("a signal that already ended opens no key and sends nothing, before and after the credential is loaded", async () => {
  const before = new AbortController();
  before.abort();
  let reads = 0;
  const { calls, client } = fakeClient();
  const check = createCodexKeyCheck({
    credentials: () => {
      reads += 1;
      return Promise.resolve(LOADED);
    },
    client,
  });
  expect(await check(TARGET, before.signal)).toEqual({ answer: "aborted" });
  expect(reads).toBe(0);
  expect(calls).toEqual([]);

  // Ended while the key file was read: the key is never sent.
  const during = new AbortController();
  const checkDuring = createCodexKeyCheck({
    credentials: () => {
      during.abort();
      return Promise.resolve(LOADED);
    },
    client,
  });
  expect(await checkDuring(TARGET, during.signal)).toEqual({
    answer: "aborted",
  });
  expect(calls).toEqual([]);
});
