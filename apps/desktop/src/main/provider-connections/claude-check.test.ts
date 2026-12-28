import Anthropic, { type APIError } from "@anthropic-ai/sdk";
import { expect, test } from "vitest";
import type { ClaudeModelReadFactory } from "../agents/claude-client.ts";
import {
  CLAUDE_CREDENTIAL_FAILURES,
  type ClaudeCredentialResult,
  type LoadClaudeCredential,
} from "../provider-keys/credential.ts";
import type { ClaudeModel } from "../provider-keys/models.ts";
import { createClaudeKeyCheck } from "./claude-check.ts";
import type { ProviderKeyCheckTarget } from "./key-check.ts";

// The Claude adapter of the key check (#32): the credential loader of a
// run, the one hardened client of a run's requests, and one verdict of the
// closed list. The key reaches the client factory and nothing else.

const CONNECTION = "0192f0a0-7b3c-7d4e-8f50-000000000101";
const MODEL = "claude-sonnet-5-5" as ClaudeModel;
const OTHER_MODEL = "claude-opus-5-5" as ClaudeModel;
/** An obvious fake key; no answer, call, or error of a check may hold it. */
const SENTINEL_KEY = "sk-ant-api03-FAKE-SENTINEL-00000000000000000000";

const TARGET: ProviderKeyCheckTarget = {
  providerConnectionId: CONNECTION,
  kind: "claude",
};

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
        message: `A provider's text that holds ${SENTINEL_KEY}`,
        ...(details === undefined ? {} : { details }),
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
  const client: ClaudeModelReadFactory = (key: string) => ({
    readModel: (model, request) => {
      calls.push({ key, model, signal: request.signal });
      return answer();
    },
  });
  return { calls, client };
}

function credentials(result: ClaudeCredentialResult): LoadClaudeCredential {
  return () => Promise.resolve(result);
}

const LOADED: ClaudeCredentialResult = {
  ok: true,
  apiKey: SENTINEL_KEY,
  model: MODEL,
};

test("a credential that was loaded is sent to the client with the chosen model and the signal, and the answer is accepted", async () => {
  const { calls, client } = fakeClient();
  const ids: string[] = [];
  const check = createClaudeKeyCheck({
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
  expect(calls).toEqual([
    { key: SENTINEL_KEY, model: MODEL, signal: controller.signal },
  ]);
  // The key went to the factory and nowhere else.
  expect(JSON.stringify(answer)).not.toContain(SENTINEL_KEY);

  // Another model in the key file is the model of the verdict, whatever
  // the service last read: the verdict is the provider's answer for it.
  const other = fakeClient(() => Promise.reject(apiError(404, "not_found")));
  const checkOther = createClaudeKeyCheck({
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
    not_claude: "unsupported",
    credential_missing: "credential_missing",
    model_missing: "model_missing",
    unreadable: "unreadable",
    credential_unavailable: "unreadable",
  };
  for (const reason of CLAUDE_CREDENTIAL_FAILURES) {
    const { calls, client } = fakeClient();
    const check = createClaudeKeyCheck({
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
    [...CLAUDE_CREDENTIAL_FAILURES].sort(),
  );
});

test("each failed request becomes one verdict, read from the error's code and never from its text", async () => {
  const cases: [unknown, string][] = [
    [apiError(401, "authentication_error"), "key_refused"],
    [apiError(403, "permission_error"), "key_refused"],
    [apiError(402, "billing_error"), "billing_problem"],
    [
      apiError(429, "rate_limit_error", {
        error_code: "enforced_spend_limit_reached",
      }),
      "billing_problem",
    ],
    [
      apiError(429, "rate_limit_error", {
        error_code: "contract_spend_limit_reached",
      }),
      "billing_problem",
    ],
    [apiError(404, "not_found_error"), "model_refused"],
    [apiError(400, "invalid_request_error"), "failed"],
    [apiError(413, "request_too_large"), "failed"],
    [apiError(429, "rate_limit_error"), "failed"],
    [apiError(529, "overloaded_error"), "failed"],
    [apiError(500, "api_error"), "failed"],
    [apiError(408, "timeout_error"), "failed"],
    [new Anthropic.APIConnectionTimeoutError(), "failed"],
    [new Anthropic.APIConnectionError({ message: "socket hang up" }), "failed"],
    [new Error(SENTINEL_KEY), "failed"],
    ["text", "failed"],
    [null, "failed"],
  ];
  for (const [error, verdict] of cases) {
    const { client } = fakeClient(() => Promise.reject(error));
    const check = createClaudeKeyCheck({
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
    expect(JSON.stringify(answer)).not.toContain("x-api-key");
  }
});

test("a 400 whose code names the key's account is read by its code alone: an organization on hold is a billing problem, a key whose creator left is refused", async () => {
  const cases: [unknown, string][] = [
    [
      apiError(400, "invalid_request_error", {
        error_code: "organization_on_hold",
      }),
      "billing_problem",
    ],
    [
      apiError(400, "invalid_request_error", {
        error_code: "claude_code_key_creator_not_member",
      }),
      "key_refused",
    ],
    // Another code of a 400, or none, is the application's own request.
    [
      apiError(400, "invalid_request_error", {
        error_code: "organization_type_not_supported",
      }),
      "failed",
    ],
    [apiError(400, "invalid_request_error"), "failed"],
    // A code of Object's prototype answers for nothing.
    [
      apiError(400, "invalid_request_error", { error_code: "constructor" }),
      "failed",
    ],
    // The code counts only on a 400: on another status the status decides.
    [
      apiError(403, "permission_error", {
        error_code: "organization_on_hold",
      }),
      "key_refused",
    ],
    [
      apiError(500, "api_error", {
        error_code: "claude_code_key_creator_not_member",
      }),
      "failed",
    ],
    // The message is never read: a message that names a code is no code.
    [
      Anthropic.APIError.generate(
        400,
        {
          type: "error",
          error: {
            type: "invalid_request_error",
            message: `organization_on_hold claude_code_key_creator_not_member ${SENTINEL_KEY}`,
          },
        },
        undefined,
        new Headers(),
      ),
      "failed",
    ],
  ];
  for (const [error, verdict] of cases) {
    const { client } = fakeClient(() => Promise.reject(error));
    const check = createClaudeKeyCheck({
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
  }
  // The SDK builds its own error class for both codes, and both are 400s.
  expect(
    apiError(400, "invalid_request_error", {
      error_code: "organization_on_hold",
    }),
  ).toBeInstanceOf(Anthropic.BadRequestError);

  // A signal that ended meanwhile still wins over the code.
  const controller = new AbortController();
  const late = fakeClient(() => {
    controller.abort();
    return Promise.reject(
      apiError(400, "invalid_request_error", {
        error_code: "organization_on_hold",
      }),
    );
  });
  const checkLate = createClaudeKeyCheck({
    credentials: credentials(LOADED),
    client: late.client,
  });
  expect(await checkLate(TARGET, controller.signal)).toEqual({
    answer: "aborted",
  });
});

test("a request the SDK gave up is aborted, and no verdict is read from it", async () => {
  const { client } = fakeClient(() =>
    Promise.reject(new Anthropic.APIUserAbortError()),
  );
  const check = createClaudeKeyCheck({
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
    return Promise.reject(apiError(401, "authentication_error"));
  });
  const checkLate = createClaudeKeyCheck({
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
  const check = createClaudeKeyCheck({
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
  const checkDuring = createClaudeKeyCheck({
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
