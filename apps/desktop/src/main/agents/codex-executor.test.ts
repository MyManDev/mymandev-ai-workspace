import OpenAI from "openai";
import type { PermissionRequest } from "@mymandev/permissions";
import type {
  MessageId,
  ProjectId,
  ProviderConnectionId,
  RepositoryId,
  WorkspaceId,
} from "@mymandev/protocol";
import { afterEach, assert, expect, test, vi } from "vitest";
import * as z from "zod";
import type {
  EnforcementDenialReason,
  EnforcementRecord,
  HeldRun,
} from "../permissions/enforcement.ts";
import { TOOL_CALL_ID_PATTERN } from "../permissions/tool-call-record.ts";
import {
  createToolDispatcher,
  createToolRegistry,
  defineTool,
} from "../tools/tool-dispatcher.ts";
import {
  CODEX_CREDENTIAL_FAILURES,
  createCodexCredentialLoader,
} from "../provider-keys/credential.ts";
import {
  ALWAYS_OFFERED,
  agentSystemPrompt,
  offeredTools,
} from "./agent-tools.ts";
import {
  CLAUDE_CREDENTIAL_SOURCE_FAILURES,
  CLAUDE_RUN_FAILURES,
  CLAUDE_RUN_LIMITS,
} from "./claude-executor.ts";
import {
  CODEX_FAILURES,
  createOpenAIClientFactory,
  type CodexClientFactory,
  type CodexFetch,
} from "./codex-client.ts";
import {
  CODEX_CREDENTIAL_SOURCE_FAILURES,
  CODEX_ESTIMATE_BYTES_PER_TOKEN,
  CODEX_ESTIMATE_OVERHEAD_TOKENS,
  CODEX_RUN_FAILURES,
  CODEX_RUN_LIMITS,
  createCodexExecutor,
  estimateCodexRequestTokens,
  type CodexCredential,
  type CodexCredentialSource,
  type CodexRunLimits,
} from "./codex-executor.ts";
import {
  RUN_ANSWER_CUT_NOTE,
  type RunAnswerPost,
  type RunAnswerPostResult,
} from "./run-answer.ts";
import type { RunContext, RunContextResult } from "./run-context.ts";
import {
  RUN_EXECUTOR_REASON_PATTERN,
  type RunActionCheck,
  type RunActionOffer,
  type RunAskedQuestion,
  type RunExecution,
  type RunExecutionOutcome,
  type RunQuestionOutcome,
} from "./run-executor.ts";

// The Codex executor (#31) gives the Claude executor's guarantees; these
// tests mirror `claude-executor.test.ts` on the Responses API's wire, with
// a fake client: no test reaches the network.

const RUN_ID = "0192f0a0-7b3c-7d4e-8f50-000000000001";
const AGENT_ID = "0192f0a0-7b3c-7d4e-8f50-000000000002";
const DEVICE_ID = "0192f0a0-7b3c-7d4e-8f50-000000000004";
const PROJECT_ID = "0192f0a0-7b3c-7d4e-8f50-000000000006" as ProjectId;
const WORKSPACE_ID = "0192f0a0-7b3c-7d4e-8f50-000000000007" as WorkspaceId;
const REPOSITORY_ID = "0192f0a0-7b3c-7d4e-8f50-000000000009" as RepositoryId;
const CONNECTION_ID = "0192f0a0-7b3c-7d4e-8f50-00000000000b";
const OTHER_CONNECTION_ID = "0192f0a0-7b3c-7d4e-8f50-00000000000c";
const MESSAGE_ID = "0192f0a0-7b3c-7d4e-8f50-00000000000d" as MessageId;
const NOW = Date.parse("2026-12-22T09:00:00.000Z");

const API_KEY = "sk-proj-SECRET-test-key-1234567890abcdef";
const OTHER_API_KEY = "sk-proj-SECRET-other-key-1234567890abcde";
const MODEL = "gpt-6.2-sol";
const FOLDER = "/work/secret-repository";

const RUN: HeldRun = Object.freeze({
  runId: RUN_ID,
  agentId: AGENT_ID,
  hostDeviceId: DEVICE_ID,
  repositoryId: REPOSITORY_ID,
  providerConnectionId: CONNECTION_ID,
}) as HeldRun;

const FILES = Object.freeze(["README.md", "src/main.ts"]);

function contextOf(repository: RunContext["repository"]): RunContext {
  return Object.freeze({
    workspaceId: WORKSPACE_ID,
    projectId: PROJECT_ID,
    message: Object.freeze({
      id: MESSAGE_ID,
      seq: 3,
      body: "Why does the build fail?",
      createdAt: "2026-12-22T08:59:00.000Z",
    }),
    repository,
  });
}

const WITH_LIST = contextOf(
  Object.freeze({
    included: true,
    repositoryId: REPOSITORY_ID,
    files: FILES,
    truncated: false,
  }),
);
const WITHOUT_REPOSITORY = contextOf(
  Object.freeze({ included: false, reason: "no_repository" }),
);

type Response = OpenAI.Responses.Response;
type Params = OpenAI.Responses.ResponseCreateParamsNonStreaming;
type Item = Record<string, unknown>;

let ids = 0;

/** An assistant message of an answer. */
function message(text: string, phase?: string): Item {
  ids += 1;
  return {
    type: "message",
    id: `msg_${ids}`,
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text, annotations: [] }],
    ...(phase === undefined ? {} : { phase }),
  };
}

function refusal(): Item {
  ids += 1;
  return {
    type: "message",
    id: `msg_${ids}`,
    role: "assistant",
    status: "completed",
    content: [{ type: "refusal", refusal: "I can't help with that." }],
  };
}

/** A reasoning item, with its encrypted content unless it is null. */
function reasoning(encrypted: string | null = "ENCRYPTED-REASONING"): Item {
  ids += 1;
  return {
    type: "reasoning",
    id: `rs_${ids}`,
    summary: [],
    ...(encrypted === null ? {} : { encrypted_content: encrypted }),
  };
}

/** A function call of an answer. */
function call(providerCallId: string, name: string, input: unknown): Item {
  return {
    type: "function_call",
    id: `fc_${providerCallId}`,
    call_id: providerCallId,
    name,
    arguments: JSON.stringify(input),
    status: "completed",
  };
}

interface ResponseOptions {
  readonly status?: string | null;
  readonly usage?: Partial<OpenAI.Responses.ResponseUsage> | null;
  readonly incomplete?: string;
  readonly error?: string;
}

/** A response of the Responses API; `status: null` leaves it out. */
function response(output: Item[], options: ResponseOptions = {}): Response {
  const status = options.status === undefined ? "completed" : options.status;
  const usage =
    options.usage === undefined
      ? { input_tokens: 100, output_tokens: 20 }
      : options.usage;
  return {
    id: "resp_01",
    object: "response",
    created_at: 0,
    model: MODEL,
    output,
    ...(status === null ? {} : { status }),
    ...(usage === null ? {} : { usage }),
    error:
      options.error === undefined
        ? null
        : { code: options.error, message: `bad ${API_KEY}` },
    incomplete_details:
      options.incomplete === undefined ? null : { reason: options.incomplete },
  } as unknown as Response;
}

const FINAL = response([message("The build fails because of a typo.")]);

/** A request that waits for the run's abort and rejects as the SDK does. */
function hanging(signal: AbortSignal): Promise<Response> {
  return new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => {
      reject(new OpenAI.APIUserAbortError());
    });
  });
}

interface HarnessOptions {
  readonly reply?: (
    index: number,
    params: Params,
    signal: AbortSignal,
  ) => Promise<Response> | Response;
  readonly context?: RunContextResult | (() => Promise<RunContextResult>);
  readonly credential?: () => Promise<unknown>;
  readonly without?: readonly string[];
  readonly deny?: (
    request: Record<string, unknown>,
    count: number,
  ) => EnforcementDenialReason | null;
  readonly allowOther?: (
    request: Record<string, unknown>,
  ) => PermissionRequest | null;
  readonly post?: (post: RunAnswerPost) => Promise<RunAnswerPostResult>;
  readonly limits?: Partial<CodexRunLimits>;
  readonly providerKind?: "claude" | "codex";
  readonly run?: HeldRun;
  readonly client?: CodexClientFactory;
  /** What becomes of the question with this index; `unavailable` without it. */
  readonly ask?: (index: number) => Promise<RunQuestionOutcome>;
}

function harness(options: HarnessOptions = {}) {
  const controller = new AbortController();
  const checks: Record<string, unknown>[] = [];
  /** The capability of each check, and the call ID it got beside it. */
  const checkIds: { capability: string; callId: string | undefined }[] = [];
  const ends: string[] = [];
  const counts = new Map<string, number>();
  const requests: Params[] = [];
  const keys: string[] = [];
  const posts: RunAnswerPost[] = [];
  const records: EnforcementRecord[] = [];
  const toolRuns: { name: string; path: string }[] = [];
  const questions: RunAskedQuestion[] = [];
  const credentialReads: string[] = [];
  const events: string[] = [];
  let builds = 0;

  const decide = (
    request: unknown,
    purpose: "check" | "offer",
  ): RunActionOffer => {
    const value = { ...(request as Record<string, unknown>) };
    checks.push(value);
    const capability = String(value.capability);
    const count = (counts.get(capability) ?? 0) + 1;
    counts.set(capability, count);
    events.push(`${purpose} ${capability}`);
    const denial =
      options.deny?.(value, count) ??
      (options.without?.includes(capability) === true ? "no_grant" : null);
    if (denial !== null) {
      return { allowed: false, reason: denial };
    }
    return {
      allowed: true,
      request: options.allowOther?.(value) ?? (value as PermissionRequest),
    };
  };

  const check = (
    request: unknown,
    callId: string | undefined,
  ): RunActionCheck => {
    checkIds.push({
      capability: String((request as Record<string, unknown>)["capability"]),
      callId,
    });
    const decision = decide(request, "check");
    if (!decision.allowed) {
      return decision;
    }
    const capability = String(
      (request as Record<string, unknown>)["capability"],
    );
    return {
      allowed: true,
      request: decision.request,
      end: () => {
        ends.push(capability);
        events.push(`end ${capability}`);
      },
    };
  };

  const offer = (request: unknown): RunActionOffer => decide(request, "offer");

  const listDirectory = defineTool({
    name: "list_directory",
    capability: "repo.read",
    input: z.object({ path: z.string() }).strict(),
    recordPath: (input) => input.path,
    run: async (input) => {
      toolRuns.push({ name: "list_directory", path: input.path });
      return {
        ok: true,
        result: {
          path: input.path,
          entries: [{ name: "main.ts", kind: "file" }],
          omitted: 0,
          truncated: false,
        },
      };
    },
  });
  const readFile = defineTool({
    name: "read_file",
    capability: "repo.read",
    input: z.object({ path: z.string() }).strict(),
    recordPath: (input) => input.path,
    run: async (input) => {
      toolRuns.push({ name: "read_file", path: input.path });
      if (input.path === "slow.ts") {
        await new Promise(() => undefined);
      }
      if (input.path === "missing.ts") {
        return { ok: false, code: "not_found" };
      }
      if (input.path === "busy.ts") {
        return { ok: false, code: "path_refused", reason: "unsettled" };
      }
      return {
        ok: true,
        result: {
          path: input.path,
          size: 9,
          truncated: false,
          binary: false,
          content: input.path === "large.ts" ? "x".repeat(30_000) : "export {}",
        },
      };
    },
  });
  // One mutating tool, for a call that needs a capability of its own.
  const writeFile = defineTool({
    name: "write_file",
    capability: "repo.write",
    input: z.object({ path: z.string(), content: z.string() }).strict(),
    recordPath: (input) => input.path,
    recordSubject: {
      kind: "path" as const,
      of: (input: { path: string; content: string }) => input.path,
    },
    run: async (input) => {
      toolRuns.push({ name: "write_file", path: input.path });
      return { ok: true, result: { path: input.path } };
    },
  });
  const dispatcher = createToolDispatcher({
    registry: createToolRegistry([listDirectory, readFile, writeFile]),
    resolveFolder: async (repositoryId) => ({
      ok: true,
      repositoryId,
      folder: FOLDER,
      identity: { dev: "1", ino: "2" },
    }),
    recorder: {
      record: (entry) => {
        records.push(entry);
        return undefined;
      },
    },
    now: () => new Date(NOW),
  });

  const client: CodexClientFactory =
    options.client ??
    ((apiKey) => {
      keys.push(apiKey);
      return {
        create: async (params, request) => {
          const index = requests.length;
          requests.push(structuredClone(params));
          events.push("request");
          const reply = options.reply ?? (() => FINAL);
          return reply(index, params, request.signal);
        },
      };
    });

  const executor = createCodexExecutor({
    context: {
      build: async () => {
        builds += 1;
        events.push("context");
        const given = options.context ?? { ok: true, context: WITH_LIST };
        return typeof given === "function" ? given() : given;
      },
    },
    dispatcher,
    credentials: async (connectionId) => {
      credentialReads.push(connectionId);
      events.push("credential");
      return options.credential === undefined
        ? ({
            ok: true,
            apiKey: API_KEY,
            model: MODEL,
          } satisfies CodexCredential)
        : ((await options.credential()) as CodexCredential);
    },
    client,
    postAnswer: async (post) => {
      posts.push(post);
      events.push("post");
      return options.post === undefined ? { ok: true } : options.post(post);
    },
    limits: { ...CODEX_RUN_LIMITS, ...options.limits },
  });

  const execution: RunExecution = Object.freeze({
    run: options.run ?? RUN,
    workspaceId: WORKSPACE_ID,
    projectId: PROJECT_ID,
    inputMessageId: MESSAGE_ID,
    providerKind: options.providerKind ?? "codex",
    signal: controller.signal,
    check,
    offer,
    ask: async (question: RunAskedQuestion): Promise<RunQuestionOutcome> => {
      questions.push(question);
      events.push("ask");
      return (
        options.ask?.(questions.length - 1) ?? {
          outcome: "refused",
          reason: "unavailable",
        }
      );
    },
  });

  return {
    controller,
    checks,
    checkIds,
    ends,
    requests,
    keys,
    posts,
    records,
    toolRuns,
    questions,
    credentialReads,
    events,
    builds: () => builds,
    start: (): Promise<RunExecutionOutcome> => executor.start(execution),
  };
}

type Harness = ReturnType<typeof harness>;

/** The items of a request's input. */
function inputOf(params: Params | undefined): Item[] {
  return Array.isArray(params?.input)
    ? (params.input as unknown as Item[])
    : [];
}

/** The text parts of the first message of a request. */
function firstMessageTexts(params: Params | undefined): string[] {
  const first = inputOf(params)[0];
  const content = first?.content;
  if (!Array.isArray(content)) {
    return [];
  }
  return (content as Item[]).map((part) =>
    part.type === "input_text" ? String(part.text) : String(part.type),
  );
}

function capabilities(h: Harness): string[] {
  return h.checks.map((request) => String(request.capability));
}

/** The names of the tools that a request offers, in their order. */
function toolNames(params: Params | undefined): string[] {
  return (params?.tools ?? []).map((tool) => ("name" in tool ? tool.name : ""));
}

/** The system prompt that the tools of `params` call for. */
function promptOf(params: Params | undefined): string {
  return agentSystemPrompt(toolNames(params).map((name) => ({ name })));
}

/** The function call outputs of a request, in order. */
function outputsOf(params: Params | undefined): Item[] {
  return inputOf(params).filter((item) => item.type === "function_call_output");
}

const ALWAYS_OFFERED_NAMES = [
  "list_directory",
  "read_file",
  "git_status",
  "git_diff",
  "run_command",
  "ask_person",
];
const ALL_TOOL_NAMES_OFFERED = [
  ...ALWAYS_OFFERED_NAMES,
  "write_file",
  "edit_file",
  "create_directory",
  "delete_path",
  "move_path",
  "git_commit",
  "git_push",
];
/** The capability checks of a request that offers every tool. */
const OFFERS = ["repo.write", "git.commit", "git.push"];

afterEach(() => {
  vi.restoreAllMocks();
});

test("every failure code of the executor fits the reason pattern, and each one that the Claude executor also gives means the same there", () => {
  for (const code of [
    ...CODEX_RUN_FAILURES,
    ...CODEX_CREDENTIAL_SOURCE_FAILURES,
  ]) {
    expect(RUN_EXECUTOR_REASON_PATTERN.test(code), code).toBe(true);
  }
  // The run's own codes are the Claude executor's.
  expect([...CODEX_RUN_FAILURES]).toEqual([...CLAUDE_RUN_FAILURES]);
  // The credential's codes are the Claude executor's, with `not_codex` for
  // `not_claude`.
  expect([...CODEX_CREDENTIAL_SOURCE_FAILURES]).toEqual(
    CLAUDE_CREDENTIAL_SOURCE_FAILURES.map((code) =>
      code === "not_claude" ? "not_codex" : code,
    ),
  );
  // The limits are the Claude executor's.
  expect(CODEX_RUN_LIMITS).toEqual(CLAUDE_RUN_LIMITS);
});

test("a run without a repository asks Codex once, statelessly, with the model of the credential, and posts the answer as the agent's message", async () => {
  const h = harness({ context: { ok: true, context: WITHOUT_REPOSITORY } });
  await expect(h.start()).resolves.toEqual({ outcome: "completed" });
  expect(h.credentialReads).toEqual([CONNECTION_ID]);
  expect(h.keys).toEqual([API_KEY]);
  expect(h.requests).toHaveLength(1);
  const [params] = h.requests;
  expect(params?.model).toBe(MODEL);
  expect(params?.max_output_tokens).toBe(CODEX_RUN_LIMITS.maxOutputTokens);
  expect(toolNames(params)).toEqual(["ask_person"]);
  expect(params?.instructions).toBe(promptOf(params));
  expect(params?.instructions).toContain(
    "Your only tool for this request is ask_person",
  );
  expect(params?.store).toBe(false);
  expect(params?.include).toEqual(["reasoning.encrypted_content"]);
  expect(params).not.toHaveProperty("previous_response_id");
  expect(params).not.toHaveProperty("conversation");
  expect(params).not.toHaveProperty("stream");
  expect(params).not.toHaveProperty("tool_choice");
  expect(params).not.toHaveProperty("reasoning");
  expect(params).not.toHaveProperty("temperature");
  expect(inputOf(params)).toEqual([
    {
      type: "message",
      role: "user",
      content: [
        {
          type: "input_text",
          text: "This request has no repository.\n<request>\nWhy does the build fail?\n</request>",
        },
      ],
    },
  ]);
  expect(capabilities(h)).toEqual(["provider.use"]);
  expect(h.checks[0]).toEqual({
    agentId: AGENT_ID,
    capability: "provider.use",
    providerConnectionId: CONNECTION_ID,
  });
  expect(h.events).toEqual([
    "context",
    "credential",
    "check provider.use",
    "request",
    "end provider.use",
    "post",
  ]);
  expect(h.posts).toEqual([
    {
      projectId: PROJECT_ID,
      runId: RUN_ID,
      agentId: AGENT_ID,
      body: "The build fails because of a typo.",
      signal: h.controller.signal,
    },
  ]);
});

test("the file list goes in its own part after repo.read was checked again, and the tools of every granted capability go as function tools with their schemas as they are", async () => {
  const h = harness();
  await expect(h.start()).resolves.toEqual({ outcome: "completed" });
  expect(capabilities(h)).toEqual(["repo.read", ...OFFERS, "provider.use"]);
  expect(h.checks[0]).toEqual({
    agentId: AGENT_ID,
    capability: "repo.read",
    repositoryId: REPOSITORY_ID,
  });
  const [params] = h.requests;
  expect(firstMessageTexts(params)).toEqual([
    '<repository_files truncated="false">\nREADME.md\nsrc/main.ts\n</repository_files>',
    "The repository's files are listed above. A file that Git does not track yet can be missing from the list, and a deleted file can still be in it: list_directory shows a folder as it is now. You may read the files with the tools.\n<request>\nWhy does the build fail?\n</request>",
  ]);
  expect(toolNames(params)).toEqual(ALL_TOOL_NAMES_OFFERED);
  expect(params?.instructions).toBe(promptOf(params));
  expect(params).not.toHaveProperty("tool_choice");
  expect(params?.store).toBe(false);
  // Each tool is the agent's own, mapped field for field.
  const all = offeredTools(
    {
      run: RUN,
      offer: (request: unknown) => ({
        allowed: true,
        request: request as PermissionRequest,
      }),
    } as unknown as RunExecution,
    REPOSITORY_ID,
  );
  expect(params?.tools).toEqual(
    all.map((tool) => ({
      type: "function",
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
      strict: false,
    })),
  );
  expect(JSON.stringify(h.requests)).not.toContain(FOLDER);
});

test("every tool's schema is one that a function tool takes without strict mode, and strict mode is off because its rule that every field is required does not hold", () => {
  const all = offeredTools(
    {
      run: RUN,
      offer: (request: unknown) => ({
        allowed: true,
        request: request as PermissionRequest,
      }),
    } as unknown as RunExecution,
    REPOSITORY_ID,
  );
  expect(all.map((tool) => tool.name)).toEqual(ALL_TOOL_NAMES_OFFERED);
  expect(ALWAYS_OFFERED.map((tool) => tool.name)).toEqual(ALWAYS_OFFERED_NAMES);
  const optional: string[] = [];
  for (const tool of all) {
    // A function name of the Responses API: letters, digits, `_` and `-`,
    // at most 64.
    expect(tool.name).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    const schema = tool.inputSchema as unknown as Record<string, unknown>;
    // An object schema, closed, whose required fields are among its
    // fields, each of a JSON Schema type that every function tool takes.
    expect(Object.keys(schema).sort(), tool.name).toEqual([
      "additionalProperties",
      "properties",
      "required",
      "type",
    ]);
    expect(schema.type).toBe("object");
    expect(schema.additionalProperties).toBe(false);
    const properties = schema.properties as Record<
      string,
      Record<string, unknown>
    >;
    const required = schema.required as string[];
    for (const name of required) {
      expect(Object.keys(properties), tool.name).toContain(name);
    }
    for (const [name, property] of Object.entries(properties)) {
      expect(["string", "boolean", "array"], `${tool.name}.${name}`).toContain(
        property.type,
      );
      expect(typeof property.description).toBe("string");
      if (property.type === "array") {
        expect(property.items).toEqual({ type: "string" });
      }
      if (!required.includes(name)) {
        optional.push(`${tool.name}.${name}`);
      }
    }
    // The JSON text is what the SDK sends: it parses back as it is.
    expect(JSON.parse(JSON.stringify(schema))).toEqual(schema);
  }
  // Strict mode would need each of these in `required` as a union with
  // null, which the tools' own input schemas refuse.
  expect(optional).toEqual([
    "git_diff.path",
    "git_diff.staged",
    "ask_person.choices",
    "git_commit.paths",
  ]);
});

test("every request is stateless: store is false, no previous_response_id, and the whole history goes again, reasoning with its encrypted content and the other items without the IDs that the API gave them", async () => {
  const h = harness({
    reply: (index) =>
      index === 0
        ? response([
            reasoning("ENC-1"),
            message("Let me look.", "commentary"),
            call("call_1", "read_file", { path: "src/main.ts" }),
          ])
        : index === 1
          ? response([
              // Without encrypted content, a reasoning item cannot go back
              // with `store: false`: it is left out.
              reasoning(null),
              call("call_2", "list_directory", { path: "src" }),
            ])
          : FINAL,
  });
  await expect(h.start()).resolves.toEqual({ outcome: "completed" });
  expect(h.requests).toHaveLength(3);
  for (const params of h.requests) {
    expect(params.store).toBe(false);
    expect(params.include).toEqual(["reasoning.encrypted_content"]);
    expect(params).not.toHaveProperty("previous_response_id");
    expect(params).not.toHaveProperty("conversation");
  }
  const first = inputOf(h.requests[0]);
  const third = inputOf(h.requests[2]);
  expect(third.slice(0, 1)).toEqual(first);
  expect(third.slice(1)).toEqual([
    {
      type: "reasoning",
      id: expect.stringMatching(/^rs_/) as unknown,
      summary: [],
      encrypted_content: "ENC-1",
    },
    {
      type: "message",
      role: "assistant",
      content: "Let me look.",
      phase: "commentary",
    },
    {
      type: "function_call",
      call_id: "call_1",
      name: "read_file",
      arguments: JSON.stringify({ path: "src/main.ts" }),
    },
    {
      type: "function_call_output",
      call_id: "call_1",
      output: JSON.stringify({
        path: "src/main.ts",
        size: 9,
        truncated: false,
        binary: false,
        content: "export {}",
      }),
    },
    {
      type: "function_call",
      call_id: "call_2",
      name: "list_directory",
      arguments: JSON.stringify({ path: "src" }),
    },
    {
      type: "function_call_output",
      call_id: "call_2",
      output: JSON.stringify({
        path: "src",
        entries: [{ name: "main.ts", kind: "file" }],
        omitted: 0,
        truncated: false,
      }),
    },
  ]);
  // The second request is the third's history up to the first results.
  expect(inputOf(h.requests[1])).toEqual(third.slice(0, 5));
  expect(JSON.stringify(h.requests)).not.toMatch(/"(msg|fc)_/);
});

test("a reasoning item goes back only with the item after it and with encrypted content that is not empty", async () => {
  const h = harness({
    reply: (index) =>
      index === 0
        ? response([
            // Before a message without text, which is left out: left out.
            reasoning("ENC-BEFORE-EMPTY"),
            message(""),
            // Before another reasoning item that is left out: left out.
            reasoning("ENC-CHAIN-1"),
            reasoning("ENC-CHAIN-2"),
            message(""),
            reasoning("ENC-KEPT"),
            message("Let me look.", "commentary"),
            // Empty encrypted content cannot go back: left out.
            reasoning(""),
            call("call_1", "read_file", { path: "src/main.ts" }),
            // At the end of the answer, with no item after it: left out.
            reasoning("ENC-LAST"),
          ])
        : FINAL,
  });
  await expect(h.start()).resolves.toEqual({ outcome: "completed" });
  expect(h.requests).toHaveLength(2);
  expect(inputOf(h.requests[1]).slice(1)).toEqual([
    {
      type: "reasoning",
      id: expect.stringMatching(/^rs_/) as unknown,
      summary: [],
      encrypted_content: "ENC-KEPT",
    },
    {
      type: "message",
      role: "assistant",
      content: "Let me look.",
      phase: "commentary",
    },
    {
      type: "function_call",
      call_id: "call_1",
      name: "read_file",
      arguments: JSON.stringify({ path: "src/main.ts" }),
    },
    {
      type: "function_call_output",
      call_id: "call_1",
      output: JSON.stringify({
        path: "src/main.ts",
        size: 9,
        truncated: false,
        binary: false,
        content: "export {}",
      }),
    },
  ]);
});

test("tool calls run through the dispatcher, which checks repo.read and records each call, and their results go back as function call outputs", async () => {
  const h = harness({
    reply: (index) =>
      index === 0
        ? response([
            message("Let me look."),
            call("call_1", "read_file", { path: "src/main.ts" }),
            call("call_2", "read_file", { path: "missing.ts" }),
            call("call_3", "list_directory", { path: ".", extra: 1 }),
            call("call_4", "run_shell", { command: "ls" }),
            call("call_5", "read_file", { path: "busy.ts" }),
            {
              ...call("call_6", "read_file", {}),
              arguments: "{not json",
            },
          ])
        : FINAL,
  });
  await expect(h.start()).resolves.toEqual({ outcome: "completed" });
  expect(h.toolRuns).toEqual([
    { name: "read_file", path: "src/main.ts" },
    { name: "read_file", path: "missing.ts" },
    { name: "read_file", path: "busy.ts" },
  ]);
  expect(h.requests).toHaveLength(2);
  expect(outputsOf(h.requests[1])).toEqual([
    {
      type: "function_call_output",
      call_id: "call_1",
      output: JSON.stringify({
        path: "src/main.ts",
        size: 9,
        truncated: false,
        binary: false,
        content: "export {}",
      }),
    },
    {
      type: "function_call_output",
      call_id: "call_2",
      output: JSON.stringify({ refused: "not_found" }),
    },
    {
      type: "function_call_output",
      call_id: "call_3",
      output: JSON.stringify({ refused: "invalid_input" }),
    },
    {
      type: "function_call_output",
      call_id: "call_4",
      output: JSON.stringify({ refused: "unknown_tool" }),
    },
    {
      type: "function_call_output",
      call_id: "call_5",
      output: JSON.stringify({ refused: "path_refused", reason: "unsettled" }),
    },
    {
      type: "function_call_output",
      call_id: "call_6",
      output: JSON.stringify({ refused: "invalid_input" }),
    },
  ]);
  expect(capabilities(h)).toEqual([
    "repo.read",
    ...OFFERS,
    "provider.use",
    "repo.read",
    "repo.read",
    "repo.read",
    "repo.read",
    "repo.read",
    "repo.read",
    ...OFFERS,
    "provider.use",
  ]);
  expect(
    h.records.map((record) => (record as { result?: unknown }).result),
  ).toEqual([
    "ok",
    "not_found",
    "invalid_input",
    "path_refused",
    "invalid_input",
  ]);
  expect(firstMessageTexts(h.requests[1])).toHaveLength(2);
  // Each tool call's check got the ID that the dispatcher made for the
  // call, beside the request, and the call's record holds the same one.
  // The executor's own checks, of provider.use and its recheck of
  // repo.read before a request, got none (#36).
  const callIds = h.records.map(
    (record) => (record as { callId?: unknown }).callId,
  );
  for (const callId of callIds) {
    expect(callId).toMatch(TOOL_CALL_ID_PATTERN);
  }
  expect(new Set(callIds).size).toBe(5);
  expect(h.checkIds).toEqual([
    { capability: "repo.read", callId: undefined },
    { capability: "provider.use", callId: undefined },
    ...callIds.map((callId) => ({ capability: "repo.read", callId })),
    { capability: "repo.read", callId: undefined },
    { capability: "provider.use", callId: undefined },
  ]);
});

test("a tool call that the enforcement point denies runs nothing and is answered as denied", async () => {
  const h = harness({
    deny: (request, count) =>
      request.capability === "repo.read" && count === 2 ? "no_grant" : null,
    reply: (index) =>
      index === 0
        ? response([call("call_1", "read_file", { path: "src/main.ts" })])
        : FINAL,
  });
  await expect(h.start()).resolves.toEqual({ outcome: "completed" });
  expect(h.toolRuns).toEqual([]);
  expect(outputsOf(h.requests[1])).toEqual([
    {
      type: "function_call_output",
      call_id: "call_1",
      output: JSON.stringify({ refused: "denied", reason: "no_grant" }),
    },
  ]);
});

test("a tool is offered only while its capability is granted, decided again for every request", async () => {
  const h = harness({
    deny: (request, count) =>
      request.capability === "git.push" && count === 2 ? "no_grant" : null,
    reply: (index) =>
      index === 0
        ? response([call("call_1", "list_directory", { path: "." })])
        : FINAL,
  });
  await expect(h.start()).resolves.toEqual({ outcome: "completed" });
  expect(toolNames(h.requests[0])).toEqual(ALL_TOOL_NAMES_OFFERED);
  expect(toolNames(h.requests[1])).toEqual(
    ALL_TOOL_NAMES_OFFERED.filter((name) => name !== "git_push"),
  );
  expect(h.requests[1]?.instructions).toBe(promptOf(h.requests[1]));
  expect(h.events.filter((event) => event.endsWith("git.push"))).toEqual([
    "offer git.push",
    "offer git.push",
  ]);
});

test("a denial of the recheck of repo.read without a tool result that holds content leaves the file list out of that request and every later one, with every reasoning item, and the run goes on", async () => {
  const h = harness({
    deny: (request, count) =>
      request.capability === "repo.read" && count === 3 ? "no_grant" : null,
    reply: (index) =>
      index === 0
        ? response([
            reasoning("ENC-1"),
            call("call_1", "read_file", { path: "missing.ts" }),
          ])
        : index === 1
          ? response([
              reasoning("ENC-2"),
              call("call_2", "read_file", { path: "busy.ts" }),
            ])
          : FINAL,
  });
  await expect(h.start()).resolves.toEqual({ outcome: "completed" });
  expect(h.requests).toHaveLength(3);
  expect(firstMessageTexts(h.requests[0])).toHaveLength(2);
  expect(JSON.stringify(h.requests[1])).not.toContain("ENC-1");
  for (const params of h.requests.slice(1)) {
    expect(firstMessageTexts(params)).toEqual([
      "The repository is no longer available to you; its tools answer as refused.\n<request>\nWhy does the build fail?\n</request>",
    ]);
    expect(toolNames(params)).toEqual(ALL_TOOL_NAMES_OFFERED);
    expect(JSON.stringify(params)).not.toContain("<repository_files");
    expect(JSON.stringify(params)).not.toContain("ENC-1");
    expect(params.store).toBe(false);
  }
  // A reasoning item that came after the denial goes back.
  expect(JSON.stringify(h.requests[2])).toContain("ENC-2");
  expect(capabilities(h)).toEqual([
    "repo.read",
    ...OFFERS,
    "provider.use",
    "repo.read",
    "repo.read",
    ...OFFERS,
    "provider.use",
    "repo.read",
    ...OFFERS,
    "provider.use",
  ]);
});

test("a denial of the recheck after a read tool gave content fails the run with repository_revoked, and nothing is sent again", async () => {
  for (const use of [
    call("call_1", "read_file", { path: "src/main.ts" }),
    call("call_1", "list_directory", { path: "src" }),
  ]) {
    const h = harness({
      deny: (request, count) =>
        request.capability === "repo.read" && count === 3 ? "no_grant" : null,
      reply: (index) => (index === 0 ? response([use]) : FINAL),
    });
    await expect(h.start()).resolves.toEqual({
      outcome: "failed",
      reason: "repository_revoked",
    });
    expect(h.toolRuns).toHaveLength(1);
    expect(h.requests).toHaveLength(1);
    expect(JSON.stringify(h.requests)).not.toContain("export {}");
    expect(h.posts).toEqual([]);
    expect(capabilities(h)).toEqual([
      "repo.read",
      ...OFFERS,
      "provider.use",
      "repo.read",
      "repo.read",
    ]);
  }
});

test("repo.read is checked again before every request whose history holds content of a read tool, also once the file list was left out", async () => {
  const revoked = harness({
    deny: (request, count) =>
      request.capability === "repo.read" && (count === 1 || count === 3)
        ? "no_grant"
        : null,
    reply: (index) =>
      index === 0
        ? response([call("call_1", "read_file", { path: "src/main.ts" })])
        : FINAL,
  });
  await expect(revoked.start()).resolves.toEqual({
    outcome: "failed",
    reason: "repository_revoked",
  });
  expect(revoked.requests).toHaveLength(1);
  expect(JSON.stringify(revoked.requests)).not.toContain("README.md");
});

test("a result withheld by the limit of tool output is no content that a denial of the recheck ends the run for", async () => {
  const h = harness({
    limits: { maxToolResultBytesPerTurn: 1 },
    deny: (request, count) =>
      request.capability === "repo.read" && count === 3 ? "no_grant" : null,
    reply: (index) =>
      index === 0
        ? response([call("call_1", "read_file", { path: "src/main.ts" })])
        : FINAL,
  });
  await expect(h.start()).resolves.toEqual({ outcome: "completed" });
  expect(h.requests).toHaveLength(2);
  expect(JSON.stringify(h.requests[1])).not.toContain("export {}");
  expect(firstMessageTexts(h.requests[1])).toHaveLength(1);
});

test("a denial of the first recheck sends no list at all, and a recheck that allows another repository counts as a denial", async () => {
  const denied = harness({
    deny: (request) => (request.capability === "repo.read" ? "no_grant" : null),
  });
  await expect(denied.start()).resolves.toEqual({ outcome: "completed" });
  expect(JSON.stringify(denied.requests)).not.toContain("README.md");

  const other = harness({
    allowOther: (request) =>
      request.capability === "repo.read"
        ? ({
            agentId: AGENT_ID,
            capability: "repo.read",
            repositoryId: "0192f0a0-7b3c-7d4e-8f50-0000000000ff",
          } as PermissionRequest)
        : null,
  });
  await expect(other.start()).resolves.toEqual({ outcome: "completed" });
  expect(firstMessageTexts(other.requests[0])).toHaveLength(1);
});

test("a denial of provider.use before a request sends nothing, and a check that allows another connection fails the run and ends the action", async () => {
  const denied = harness({
    deny: (request) =>
      request.capability === "provider.use" ? "no_grant" : null,
  });
  await expect(denied.start()).resolves.toEqual({
    outcome: "failed",
    reason: "provider_use_refused",
  });
  expect(denied.requests).toEqual([]);
  expect(denied.posts).toEqual([]);

  const other = harness({
    allowOther: (request) =>
      request.capability === "provider.use"
        ? ({
            agentId: AGENT_ID,
            capability: "provider.use",
            providerConnectionId: OTHER_CONNECTION_ID,
          } as PermissionRequest)
        : null,
  });
  await expect(other.start()).resolves.toEqual({
    outcome: "failed",
    reason: "provider_use_refused",
  });
  expect(other.requests).toEqual([]);
  expect(other.ends).toContain("provider.use");
});

test("provider.use is checked before every request and held until it settled", async () => {
  const h = harness({
    reply: (index) =>
      index < 2
        ? response([call(`call_${index}`, "list_directory", { path: "." })])
        : FINAL,
  });
  await expect(h.start()).resolves.toEqual({ outcome: "completed" });
  expect(
    h.events.filter(
      (event) => event.includes("provider.use") || event === "request",
    ),
  ).toEqual([
    "check provider.use",
    "request",
    "end provider.use",
    "check provider.use",
    "request",
    "end provider.use",
    "check provider.use",
    "request",
    "end provider.use",
  ]);
});

test("the last request allows no tool, and a tool call then fails the run with turn_limit; an answer on the last request is posted", async () => {
  const h = harness({
    limits: { maxRequests: 3 },
    reply: (index) =>
      response([call(`call_${index}`, "list_directory", { path: "." })]),
  });
  await expect(h.start()).resolves.toEqual({
    outcome: "failed",
    reason: "turn_limit",
  });
  expect(h.requests).toHaveLength(3);
  expect(h.requests[0]).not.toHaveProperty("tool_choice");
  expect(h.requests[1]).not.toHaveProperty("tool_choice");
  expect(h.requests[2]?.tool_choice).toBe("none");
  expect(h.toolRuns).toHaveLength(2);
  expect(h.posts).toEqual([]);

  const answered = harness({
    limits: { maxRequests: 2 },
    reply: (index) =>
      index === 0
        ? response([call("call_0", "list_directory", { path: "." })])
        : FINAL,
  });
  await expect(answered.start()).resolves.toEqual({ outcome: "completed" });
  expect(answered.requests[1]?.tool_choice).toBe("none");
});

test("no request starts once the run's tokens reached the limit, counted from usage.input_tokens, which holds the cached tokens, and output_tokens", async () => {
  const h = harness({
    limits: { maxOutputTokens: 100, maxRunTokens: 10_000 },
    reply: () =>
      response([call("call_0", "list_directory", { path: "." })], {
        usage: {
          input_tokens: 9_000,
          output_tokens: 1_000,
          input_tokens_details: { cached_tokens: 5_000, cache_write_tokens: 0 },
        },
      }),
  });
  await expect(h.start()).resolves.toEqual({
    outcome: "failed",
    reason: "token_limit",
  });
  expect(h.requests).toHaveLength(1);
  expect(h.toolRuns).toHaveLength(1);

  // The cached tokens are a part of input_tokens, not added again.
  const below = harness({
    limits: { maxOutputTokens: 100, maxRunTokens: 10_000 },
    reply: (index) =>
      index === 0
        ? response([call("call_0", "list_directory", { path: "." })], {
            usage: {
              input_tokens: 899,
              output_tokens: 100,
              input_tokens_details: {
                cached_tokens: 899,
                cache_write_tokens: 0,
              },
            },
          })
        : FINAL,
  });
  await expect(below.start()).resolves.toEqual({ outcome: "completed" });
  expect(below.requests).toHaveLength(2);
  expect(below.requests[1]).not.toHaveProperty("tool_choice");
});

test("a request's estimate is its body's UTF-8 bytes divided by 3, rounded up, with 1,000 tokens added and its max_output_tokens, scaled up and never down", () => {
  expect(CODEX_ESTIMATE_BYTES_PER_TOKEN).toBe(3);
  expect(CODEX_ESTIMATE_OVERHEAD_TOKENS).toBe(1_000);
  const params: Params = {
    model: MODEL,
    max_output_tokens: 100,
    store: false,
    input: "\u00e9",
  };
  const bytes = Buffer.byteLength(JSON.stringify(params), "utf8");
  expect(bytes).toBe(JSON.stringify(params).length + 1);
  const input = Math.ceil(bytes / 3) + 1_000;
  expect(estimateCodexRequestTokens(params)).toBe(input + 100);
  expect(estimateCodexRequestTokens(params, 2.5)).toBe(
    Math.ceil(input * 2.5) + 100,
  );
  for (const scale of [1, 0.5, 0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(estimateCodexRequestTokens(params, scale), String(scale)).toBe(
      input + 100,
    );
  }
});

test("a request whose estimate passes what is left of the run is sent before nothing: the first request of a run too small for it fails with token_limit", async () => {
  const h = harness({ limits: { maxOutputTokens: 100, maxRunTokens: 1_000 } });
  await expect(h.start()).resolves.toEqual({
    outcome: "failed",
    reason: "token_limit",
  });
  expect(h.requests).toEqual([]);
  expect(capabilities(h)).toEqual(["repo.read", ...OFFERS]);
});

/** `answer` as one that used `count` output tokens and no input tokens. */
function withUsedTokens(answer: Response, count: number): Response {
  return {
    ...answer,
    usage: { input_tokens: 0, output_tokens: count },
  } as Response;
}

/**
 * The second request of a run whose first answer reasons, reads a missing
 * file, `src/main.ts`, and the folder `src`, as sent with room for it
 * (`whole`), and the last request that goes instead without room
 * (`omitted(count)`): without reasoning, with the first `count` results that
 * hold content left out.
 */
async function secondRequests() {
  const first = response(
    [
      reasoning("ENC-SECOND"),
      call("call_1", "read_file", { path: "missing.ts" }),
      call("call_2", "read_file", { path: "src/main.ts" }),
      call("call_3", "list_directory", { path: "src" }),
    ],
    { usage: { input_tokens: 0, output_tokens: 0 } },
  );
  const roomy = harness({
    limits: { maxOutputTokens: 100 },
    reply: (index) => (index === 0 ? first : FINAL),
  });
  await expect(roomy.start()).resolves.toEqual({ outcome: "completed" });
  const [firstRequest, whole] = roomy.requests;
  assert(firstRequest !== undefined && whole !== undefined);
  const omitted = (count: number): Params => {
    const params = structuredClone(whole);
    params.tool_choice = "none";
    let seen = 0;
    params.input = inputOf(params)
      .filter((item) => item.type !== "reasoning")
      .map((item) => {
        if (
          item.type === "function_call_output" &&
          item.call_id !== "call_1" &&
          seen < count
        ) {
          seen += 1;
          return {
            type: "function_call_output",
            call_id: item.call_id,
            output: JSON.stringify({ omitted: "token_limit" }),
          };
        }
        return item;
      }) as unknown as OpenAI.Responses.ResponseInputItem[];
    return params;
  };
  return { first, firstRequest, whole, omitted };
}

test("a request whose estimate passes what is left of the run goes as the last request, which allows no tool, without reasoning and the oldest results that hold content until it fits", async () => {
  const { first, whole, omitted } = await secondRequests();
  expect(JSON.stringify(whole)).toContain("ENC-SECOND");
  const maxRunTokens = 100_000;
  for (const count of [0, 1, 2]) {
    const expected = omitted(count);
    const used = maxRunTokens - estimateCodexRequestTokens(expected);
    if (count < 2) {
      expect(estimateCodexRequestTokens(omitted(count + 1))).toBeLessThan(
        estimateCodexRequestTokens(expected),
      );
    }
    expect(estimateCodexRequestTokens(whole)).toBeGreaterThan(
      maxRunTokens - used,
    );
    const h = harness({
      limits: { maxOutputTokens: 100, maxRunTokens },
      reply: (index) => (index === 0 ? withUsedTokens(first, used) : FINAL),
    });
    await expect(h.start(), String(count)).resolves.toEqual({
      outcome: "completed",
    });
    expect(h.requests, String(count)).toHaveLength(2);
    expect(h.requests[1], String(count)).toEqual(expected);
    expect(h.requests[1]?.store).toBe(false);
  }
  expect(JSON.stringify(omitted(2))).toContain("not_found");
  expect(JSON.stringify(omitted(2))).not.toContain("export {}");
  expect(JSON.stringify(omitted(0))).not.toContain("ENC-SECOND");
});

test("a tool call on a request that went as the last one because of the token limit fails the run with turn_limit, and a last request that does not fit even trimmed fails with token_limit before it is sent", async () => {
  const { first, omitted } = await secondRequests();
  const maxRunTokens = 100_000;
  const used = maxRunTokens - estimateCodexRequestTokens(omitted(0));
  const h = harness({
    limits: { maxOutputTokens: 100, maxRunTokens },
    reply: (index) =>
      index === 0
        ? withUsedTokens(first, used)
        : response([call("call_9", "read_file", { path: "README.md" })], {
            usage: { input_tokens: 0, output_tokens: 0 },
          }),
  });
  await expect(h.start()).resolves.toEqual({
    outcome: "failed",
    reason: "turn_limit",
  });
  expect(h.requests[1]?.tool_choice).toBe("none");
  expect(h.toolRuns.map((run) => run.path)).not.toContain("README.md");

  const tooBig = harness({
    limits: { maxOutputTokens: 100, maxRunTokens },
    reply: (index) =>
      index === 0
        ? withUsedTokens(
            first,
            maxRunTokens - estimateCodexRequestTokens(omitted(2)) + 1,
          )
        : FINAL,
  });
  await expect(tooBig.start()).resolves.toEqual({
    outcome: "failed",
    reason: "token_limit",
  });
  expect(tooBig.requests).toHaveLength(1);
  expect(tooBig.posts).toEqual([]);
});

test("the next request's estimate is scaled by the previous request's reported input_tokens over its estimated input, and never scaled down", async () => {
  const { first, firstRequest, whole } = await secondRequests();
  const firstInput = estimateCodexRequestTokens(firstRequest) - 100;
  const dense = {
    ...first,
    usage: { input_tokens: 2 * firstInput, output_tokens: 0 },
  } as Response;
  const used = 2 * firstInput;
  const unscaled = estimateCodexRequestTokens(whole);
  const scaled = estimateCodexRequestTokens(whole, 2);
  expect(scaled).toBeGreaterThan(unscaled);

  const tight = harness({
    limits: { maxOutputTokens: 100, maxRunTokens: used + unscaled },
    reply: (index) => (index === 0 ? dense : FINAL),
  });
  await tight.start();
  expect(tight.requests[1]).not.toEqual(whole);

  const room = harness({
    limits: { maxOutputTokens: 100, maxRunTokens: used + scaled },
    reply: (index) => (index === 0 ? dense : FINAL),
  });
  await expect(room.start()).resolves.toEqual({ outcome: "completed" });
  expect(room.requests[1]).toEqual(whole);

  // Fewer input tokens than estimated never scale the estimate down.
  const sparseReply = (index: number) =>
    index === 0
      ? ({
          ...first,
          usage: {
            input_tokens: Math.floor(firstInput / 2),
            output_tokens: used - Math.floor(firstInput / 2),
          },
        } as Response)
      : FINAL;
  const sparse = harness({
    limits: { maxOutputTokens: 100, maxRunTokens: used + unscaled },
    reply: sparseReply,
  });
  await expect(sparse.start()).resolves.toEqual({ outcome: "completed" });
  expect(sparse.requests[1]).toEqual(whole);
  const short = harness({
    limits: { maxOutputTokens: 100, maxRunTokens: used + unscaled - 1 },
    reply: sparseReply,
  });
  await short.start();
  expect(short.requests[1]).not.toEqual(whole);
});

test("a response without usage, or whose input_tokens or output_tokens cannot be read, counts the whole estimate of its request, so that a missing report never lets the run pass its limit", async () => {
  const { firstRequest } = await secondRequests();
  const estimate = estimateCodexRequestTokens(firstRequest);
  const answer = (usage: ResponseOptions["usage"]) =>
    response([call("call_1", "list_directory", { path: "." })], { usage });
  // Without usage, the run's tally is the estimate: exactly its limit, so
  // the loop stops before the next recheck.
  const missing = harness({
    limits: { maxOutputTokens: 100, maxRunTokens: estimate },
    reply: () => answer(null),
  });
  await expect(missing.start()).resolves.toEqual({
    outcome: "failed",
    reason: "token_limit",
  });
  expect(missing.requests).toHaveLength(1);
  expect(capabilities(missing)).toEqual([
    "repo.read",
    ...OFFERS,
    "provider.use",
    "repo.read",
  ]);
  // A usage whose input_tokens or output_tokens is not a finite number of
  // at least 0 counts as no usage, never as 0 tokens.
  const unreadable: unknown[] = [
    {},
    { input_tokens: 0 },
    { output_tokens: 0 },
    { input_tokens: "0", output_tokens: 0 },
    { input_tokens: 0, output_tokens: "0" },
    { input_tokens: 0, output_tokens: Number.NaN },
    { input_tokens: Number.POSITIVE_INFINITY, output_tokens: 0 },
    { input_tokens: -1, output_tokens: 0 },
    { input_tokens: null, output_tokens: 0 },
  ];
  for (const usage of unreadable) {
    const h = harness({
      limits: { maxOutputTokens: 100, maxRunTokens: estimate },
      reply: () => answer(usage as ResponseOptions["usage"]),
    });
    const label = JSON.stringify(usage);
    await expect(h.start(), label).resolves.toEqual({
      outcome: "failed",
      reason: "token_limit",
    });
    expect(h.requests, label).toHaveLength(1);
    expect(capabilities(h), label).toEqual(capabilities(missing));
  }
  // With a report of no tokens, the next request is prepared as usual.
  const reported = harness({
    limits: { maxOutputTokens: 100, maxRunTokens: estimate },
    reply: () => answer({ input_tokens: 0, output_tokens: 0 }),
  });
  await reported.start();
  expect(capabilities(reported)).toEqual([
    "repo.read",
    ...OFFERS,
    "provider.use",
    "repo.read",
    "repo.read",
    ...OFFERS,
  ]);
});

test("the results of one answer go back with at most maxToolResultBytesPerTurn bytes of content, and tool calls beyond the limits are answered as refused without running", async () => {
  const fileResult = JSON.stringify({
    path: "src/main.ts",
    size: 9,
    truncated: false,
    binary: false,
    content: "export {}",
  });
  const h = harness({
    limits: {
      maxToolResultBytesPerTurn: Buffer.byteLength(fileResult, "utf8"),
    },
    reply: (index) =>
      index === 0
        ? response([
            call("call_1", "read_file", { path: "src/main.ts" }),
            call("call_2", "read_file", { path: "missing.ts" }),
            call("call_3", "read_file", { path: "README.md" }),
            call("call_4", "list_directory", { path: "." }),
          ])
        : FINAL,
  });
  await expect(h.start()).resolves.toEqual({ outcome: "completed" });
  expect(h.toolRuns.map((run) => run.path)).toEqual([
    "src/main.ts",
    "missing.ts",
    "README.md",
  ]);
  const limited = JSON.stringify({ refused: "tool_output_limit" });
  expect(outputsOf(h.requests[1]).map((item) => item.output)).toEqual([
    fileResult,
    JSON.stringify({ refused: "not_found" }),
    limited,
    limited,
  ]);

  const many = (index: number) =>
    response(
      Array.from({ length: 3 }, (_value, at) =>
        call(`call_${index}_${at}`, "read_file", { path: "src/main.ts" }),
      ),
    );
  const capped = harness({
    limits: { maxToolCallsPerRequest: 2, maxToolCalls: 3 },
    reply: (index) => (index < 2 ? many(index) : FINAL),
  });
  await expect(capped.start()).resolves.toEqual({ outcome: "completed" });
  expect(capped.toolRuns).toHaveLength(3);
  const refused = JSON.stringify({ refused: "tool_call_limit" });
  const answered = outputsOf(capped.requests[2]).map(
    (item) => item.output === refused,
  );
  expect(answered).toEqual([false, false, true, false, true, true]);
});

test("a response is an answer only when its status is completed: every other status, and a missing one, fails the run with the code of codexResponseFailureOf, posting nothing and running no tool", async () => {
  const text = [message("An answer")];
  const cases: [Response, string][] = [
    [response(text, { status: null }), "provider_failed"],
    [response(text, { status: "in_progress" }), "provider_failed"],
    [response(text, { status: "queued" }), "provider_failed"],
    [response(text, { status: "cancelled" }), "provider_failed"],
    [response(text, { status: "something_new" }), "provider_failed"],
    [
      response(text, { status: "failed", error: "server_error" }),
      "provider_unavailable",
    ],
    [
      response(text, { status: "failed", error: "rate_limit_exceeded" }),
      "provider_rate_limited",
    ],
    [
      response(text, { status: "failed", error: "invalid_prompt" }),
      "provider_request_invalid",
    ],
    [response(text, { status: "failed" }), "provider_failed"],
    [
      response(text, { status: "incomplete", incomplete: "content_filter" }),
      "provider_failed",
    ],
    [response(text, { status: "incomplete" }), "provider_failed"],
    [
      response([call("call_0", "read_file", { path: "a" })], {
        status: "failed",
        error: "server_error",
      }),
      "provider_unavailable",
    ],
  ];
  for (const [reply, reason] of cases) {
    const h = harness({ reply: () => reply });
    const outcome = await h.start();
    expect(outcome, reason).toEqual({ outcome: "failed", reason });
    expect(h.posts, reason).toEqual([]);
    expect(h.toolRuns, reason).toEqual([]);
    expect(h.ends, reason).toEqual(["repo.read", "provider.use"]);
    expect(JSON.stringify(outcome)).not.toContain(API_KEY);
  }
});

test("a response cut at max_output_tokens is posted when it holds text and fails with output_limit without it, as the Claude executor does at max_tokens; with a function call, a refusal, or an unknown item it fails as codexResponseFailureOf maps it", async () => {
  const cut = harness({
    reply: () =>
      response([reasoning(), message("Partial answer")], {
        status: "incomplete",
        incomplete: "max_output_tokens",
      }),
  });
  await expect(cut.start()).resolves.toEqual({ outcome: "completed" });
  expect(cut.posts[0]?.body).toBe("Partial answer");

  const cases: [Item[], string][] = [
    [[reasoning()], "output_limit"],
    [[], "output_limit"],
    [[message("")], "output_limit"],
    [[reasoning(), message("")], "output_limit"],
    [
      [message("Reading"), call("call_0", "read_file", { path: "src" })],
      "provider_failed",
    ],
    [[call("call_0", "read_file", { path: "src" })], "provider_failed"],
    [[refusal(), message("x")], "provider_failed"],
    [[refusal()], "provider_failed"],
    [
      [message("x"), { type: "web_search_call", id: "ws_1" }],
      "provider_failed",
    ],
    [[{ type: "web_search_call", id: "ws_1" }], "provider_failed"],
  ];
  for (const [output, reason] of cases) {
    const h = harness({
      reply: () =>
        response(output, {
          status: "incomplete",
          incomplete: "max_output_tokens",
        }),
    });
    await expect(h.start(), reason).resolves.toEqual({
      outcome: "failed",
      reason,
    });
    expect(h.toolRuns).toEqual([]);
    expect(h.posts).toEqual([]);
  }
  // Another reason of an incomplete response without text keeps the code
  // of codexResponseFailureOf.
  const filtered = harness({
    reply: () =>
      response([], { status: "incomplete", incomplete: "content_filter" }),
  });
  await expect(filtered.start()).resolves.toEqual({
    outcome: "failed",
    reason: "provider_failed",
  });
});

test("each completed answer that the executor cannot use fails the run with its code", async () => {
  const cases: [Response, string][] = [
    [response([refusal()]), "provider_refused"],
    [response([message("x"), refusal()]), "provider_refused"],
    [
      response([message("x"), { type: "web_search_call", id: "ws_1" }]),
      "provider_answer_invalid",
    ],
    [response([{ nothing: true }]), "provider_answer_invalid"],
    [
      response([{ ...call("", "read_file", { path: "a" }) }]),
      "provider_answer_invalid",
    ],
    [
      response([
        { type: "function_call", call_id: "call_0", name: "read_file" },
      ]),
      "provider_answer_invalid",
    ],
  ];
  for (const [reply, reason] of cases) {
    const h = harness({ reply: () => reply });
    await expect(h.start(), reason).resolves.toEqual({
      outcome: "failed",
      reason,
    });
    expect(h.posts, reason).toEqual([]);
    expect(h.toolRuns, reason).toEqual([]);
  }
});

test("two function calls of one answer with the same call ID fail the run with provider_answer_invalid before any tool runs", async () => {
  const h = harness({
    reply: (index) =>
      index === 0
        ? response([
            call("call_1", "read_file", { path: "src/main.ts" }),
            call("call_2", "list_directory", { path: "." }),
            call("call_1", "read_file", { path: "README.md" }),
          ])
        : FINAL,
  });
  await expect(h.start()).resolves.toEqual({
    outcome: "failed",
    reason: "provider_answer_invalid",
  });
  expect(h.requests).toHaveLength(1);
  expect(h.toolRuns).toEqual([]);
  expect(h.records).toEqual([]);
  expect(h.posts).toEqual([]);
});

test("a call of a repository's tool in a run without a repository fails the run with provider_answer_invalid", async () => {
  const h = harness({
    context: { ok: true, context: WITHOUT_REPOSITORY },
    reply: () => response([call("call_0", "read_file", { path: "a" })]),
  });
  await expect(h.start()).resolves.toEqual({
    outcome: "failed",
    reason: "provider_answer_invalid",
  });
  expect(h.toolRuns).toEqual([]);
});

test("each error of the SDK fails the run with its code and ends the held provider.use", async () => {
  const apiError = (status: number, code?: string) =>
    OpenAI.APIError.generate(
      status,
      {
        error: {
          type: "invalid_request_error",
          message: `bad key ${API_KEY}`,
          param: null,
          ...(code === undefined ? {} : { code }),
        },
      },
      undefined,
      new Headers(),
    );
  const errors: [unknown, string][] = [
    [apiError(401), "provider_auth_failed"],
    [apiError(429), "provider_rate_limited"],
    [apiError(429, "insufficient_quota"), "provider_billing"],
    [apiError(404), "provider_model_unavailable"],
    [apiError(413), "provider_context_too_long"],
    [apiError(503), "provider_unavailable"],
    [apiError(400), "provider_request_invalid"],
    [
      new OpenAI.APIConnectionError({ message: "offline" }),
      "provider_unreachable",
    ],
    [new OpenAI.APIConnectionTimeoutError(), "provider_timeout"],
    [new Error(`boom ${API_KEY}`), "provider_failed"],
  ];
  for (const [error, reason] of errors) {
    const h = harness({
      reply: () => {
        throw error;
      },
    });
    const outcome = await h.start();
    expect(outcome, reason).toEqual({ outcome: "failed", reason });
    expect(h.ends, reason).toEqual(["repo.read", "provider.use"]);
    expect(h.posts, reason).toEqual([]);
    expect(JSON.stringify(outcome)).not.toContain(API_KEY);
  }
});

test("a client factory that throws, as the SDK does for a malformed OPENAI_CUSTOM_HEADERS, fails the run with provider_failed before any request", async () => {
  const thrower = harness({
    client: () => {
      throw new TypeError(`bad header ${API_KEY}`);
    },
  });
  const outcome = await thrower.start();
  expect(outcome).toEqual({ outcome: "failed", reason: "provider_failed" });
  expect(JSON.stringify(outcome)).not.toContain(API_KEY);
  expect(capabilities(thrower)).toEqual([]);

  // The real factory, with the variable that makes the SDK's constructor
  // throw: no request is sent, and the global fetch is never called.
  const saved = process.env.OPENAI_CUSTOM_HEADERS;
  const fetch = vi.fn(async () => new Response("{}"));
  process.env.OPENAI_CUSTOM_HEADERS = "bad name: value";
  try {
    const real = harness({ client: createOpenAIClientFactory({ fetch }) });
    await expect(real.start()).resolves.toEqual({
      outcome: "failed",
      reason: "provider_failed",
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(capabilities(real)).toEqual([]);
  } finally {
    if (saved === undefined) {
      delete process.env.OPENAI_CUSTOM_HEADERS;
    } else {
      process.env.OPENAI_CUSTOM_HEADERS = saved;
    }
  }
});

test("a context that fails fails the run with its code before the credential is read", async () => {
  for (const reason of [
    "message_not_found",
    "message_unavailable",
    "context_failed",
  ] as const) {
    const h = harness({ context: { ok: false, reason } });
    await expect(h.start()).resolves.toEqual({ outcome: "failed", reason });
    expect(h.credentialReads).toEqual([]);
    expect(h.keys).toEqual([]);
  }
});

test("a credential that is not usable fails the run without a request", async () => {
  const cases: [() => Promise<unknown>, string][] = [
    ...CODEX_CREDENTIAL_SOURCE_FAILURES.map(
      (reason) =>
        [async () => ({ ok: false, reason }), reason] as [
          () => Promise<unknown>,
          string,
        ],
    ),
    [
      async () => ({ ok: false, reason: "not_claude" }),
      "credential_unavailable",
    ],
    [
      async () => ({ ok: false, reason: "something" }),
      "credential_unavailable",
    ],
    [async () => ({ ok: false }), "credential_unavailable"],
    [async () => null, "credential_unavailable"],
    [async () => "key", "credential_unavailable"],
    [
      async () => {
        throw new Error(API_KEY);
      },
      "credential_unavailable",
    ],
    [
      async () => ({ ok: true, apiKey: "", model: MODEL }),
      "credential_missing",
    ],
    [
      async () => ({ ok: true, apiKey: 42, model: MODEL }),
      "credential_missing",
    ],
    [async () => ({ ok: true, apiKey: API_KEY }), "model_missing"],
    [async () => ({ ok: true, apiKey: API_KEY, model: "" }), "model_missing"],
    [
      async () => ({ ok: true, apiKey: API_KEY, model: "gpt 6" }),
      "model_missing",
    ],
    [
      async () => ({ ok: true, apiKey: API_KEY, model: "m".repeat(129) }),
      "model_missing",
    ],
  ];
  for (const [credential, reason] of cases) {
    const h = harness({ credential });
    const outcome = await h.start();
    expect(outcome, reason).toEqual({ outcome: "failed", reason });
    expect(h.keys, reason).toEqual([]);
    expect(h.requests, reason).toEqual([]);
    expect(JSON.stringify(outcome)).not.toContain(API_KEY);
  }
});

test("a run of another provider kind or without a provider connection fails before anything", async () => {
  const claude = harness({ providerKind: "claude" });
  await expect(claude.start()).resolves.toEqual({
    outcome: "failed",
    reason: "executor_mismatch",
  });
  expect(claude.builds()).toBe(0);
  const none = harness({ run: { ...RUN, providerConnectionId: null } });
  await expect(none.start()).resolves.toEqual({
    outcome: "failed",
    reason: "no_provider_connection",
  });
  expect(none.builds()).toBe(0);
});

test("an abort during a request aborts it through the SDK and settles with aborted, posting nothing", async () => {
  let seen: AbortSignal | null = null;
  const h = harness({
    reply: (_index, _params, signal) => {
      seen = signal;
      return hanging(signal);
    },
  });
  const outcome = h.start();
  await vi.waitFor(() => {
    expect(h.requests).toHaveLength(1);
  });
  h.controller.abort();
  await expect(outcome).resolves.toEqual({
    outcome: "failed",
    reason: "aborted",
  });
  expect(seen === null ? false : (seen as AbortSignal).aborted).toBe(true);
  expect(h.ends).toEqual(["repo.read", "provider.use"]);
  expect(h.posts).toEqual([]);
});

test("an abort wins over a request's own failure: a request that fails after the abort settles with aborted", async () => {
  const h = harness({
    reply: (_index, _params, signal) =>
      new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          reject(
            OpenAI.APIError.generate(
              500,
              { error: { type: "server_error", message: "x", param: null } },
              undefined,
              new Headers(),
            ),
          );
        });
      }),
  });
  const outcome = h.start();
  await vi.waitFor(() => {
    expect(h.requests).toHaveLength(1);
  });
  h.controller.abort();
  await expect(outcome).resolves.toEqual({
    outcome: "failed",
    reason: "aborted",
  });
});

test("an abort while the credential is read, while the context is built, or while the answer is posted settles at once", async () => {
  const never = () => new Promise<never>(() => undefined);
  const credential = harness({ credential: never });
  const first = credential.start();
  await vi.waitFor(() => {
    expect(credential.credentialReads).toHaveLength(1);
  });
  credential.controller.abort();
  await expect(first).resolves.toEqual({
    outcome: "failed",
    reason: "aborted",
  });
  expect(credential.requests).toEqual([]);

  const context = harness({ context: never });
  const second = context.start();
  await vi.waitFor(() => {
    expect(context.builds()).toBe(1);
  });
  context.controller.abort();
  await expect(second).resolves.toEqual({
    outcome: "failed",
    reason: "aborted",
  });
  expect(context.credentialReads).toEqual([]);

  const post = harness({ post: never });
  const third = post.start();
  await vi.waitFor(() => {
    expect(post.posts).toHaveLength(1);
  });
  post.controller.abort();
  await expect(third).resolves.toEqual({
    outcome: "failed",
    reason: "aborted",
  });
});

test("an abort during a tool call starts no other tool and no request", async () => {
  const h = harness({
    reply: (index) =>
      index === 0
        ? response([
            call("call_1", "read_file", { path: "slow.ts" }),
            call("call_2", "read_file", { path: "README.md" }),
          ])
        : FINAL,
  });
  const outcome = h.start();
  await vi.waitFor(() => {
    expect(h.toolRuns.length).toBeGreaterThan(0);
  });
  h.controller.abort();
  await expect(outcome).resolves.toEqual({
    outcome: "failed",
    reason: "aborted",
  });
  expect(h.toolRuns).toHaveLength(1);
  expect(h.requests).toHaveLength(1);
  expect(h.posts).toEqual([]);
});

test("an abort after the final answer arrived and before it is posted posts nothing, and an abort before the start does nothing", async () => {
  const h = harness({
    reply: () => {
      const final = { ...FINAL };
      Object.defineProperty(final, "status", {
        get: () => {
          h.controller.abort();
          return "completed";
        },
      });
      return final;
    },
  });
  await expect(h.start()).resolves.toEqual({
    outcome: "failed",
    reason: "aborted",
  });
  expect(h.requests).toHaveLength(1);
  expect(h.posts).toEqual([]);

  const early = harness();
  early.controller.abort();
  await expect(early.start()).resolves.toEqual({
    outcome: "failed",
    reason: "aborted",
  });
  expect(early.builds()).toBe(0);
  expect(early.requests).toEqual([]);
});

test("the answer is made to fit a chat message, its texts are joined in order without reasoning, and an answer without text fails with answer_empty", async () => {
  const long = harness({
    reply: () =>
      response([
        message(`Line one\r\nline\u202etwo\u0007 ${"x".repeat(20_000)}`),
      ]),
  });
  await expect(long.start()).resolves.toEqual({ outcome: "completed" });
  const body = long.posts[0]?.body ?? "";
  expect(body.startsWith("Line one\nlinetwo x")).toBe(true);
  expect(body.endsWith(RUN_ANSWER_CUT_NOTE)).toBe(true);

  const joined = harness({
    reply: () =>
      response([
        reasoning(),
        message("First."),
        {
          ...message("Second."),
          content: [
            { type: "output_text", text: "Second.", annotations: [] },
            { type: "output_text", text: "Third.", annotations: [] },
          ],
        },
      ]),
  });
  await expect(joined.start()).resolves.toEqual({ outcome: "completed" });
  expect(joined.posts[0]?.body).toBe("First.\n\nSecond.\n\nThird.");

  for (const output of [[message(" \u200b\n ")], [reasoning()], []]) {
    const blank = harness({ reply: () => response(output) });
    await expect(blank.start()).resolves.toEqual({
      outcome: "failed",
      reason: "answer_empty",
    });
    expect(blank.posts).toEqual([]);
  }
});

test("a failed post fails the run with its code", async () => {
  for (const reason of [
    "answer_refused",
    "answer_unavailable",
    "answer_unknown",
    "answer_invalid",
  ] as const) {
    const h = harness({ post: async () => ({ ok: false, reason }) });
    await expect(h.start()).resolves.toEqual({ outcome: "failed", reason });
  }
  const throwing = harness({
    post: async () => {
      throw new Error(API_KEY);
    },
  });
  await expect(throwing.start()).resolves.toEqual({
    outcome: "failed",
    reason: "executor_failed",
  });
});

test("the API key reaches only the client factory: no request, tool call, record, answer, outcome, or log holds it", async () => {
  const logs = (["log", "info", "warn", "error", "debug"] as const).map(
    (name) => vi.spyOn(console, name).mockImplementation(() => undefined),
  );
  const h = harness({
    reply: (index) =>
      index === 0
        ? response([
            reasoning(),
            call("call_1", "read_file", { path: "src/main.ts" }),
          ])
        : FINAL,
  });
  const outcome = await h.start();
  expect(outcome).toEqual({ outcome: "completed" });
  expect(h.keys).toEqual([API_KEY]);
  const seen = JSON.stringify({
    outcome,
    requests: h.requests,
    checks: h.checks,
    posts: h.posts,
    records: h.records,
    events: h.events,
  });
  expect(seen).not.toContain(API_KEY);
  expect(seen).not.toContain("SECRET");
  // Also when the provider's error or a failed response repeats the key.
  for (const reply of [
    () => {
      throw OpenAI.APIError.generate(
        401,
        {
          error: {
            type: "invalid_request_error",
            message: `bad key ${API_KEY}`,
            param: null,
          },
        },
        undefined,
        new Headers(),
      );
    },
    () => response([], { status: "failed", error: "server_error" }),
  ]) {
    const failing = harness({ reply });
    const failed = await failing.start();
    expect(JSON.stringify(failed)).not.toContain(API_KEY);
  }
  for (const log of logs) {
    expect(log).not.toHaveBeenCalled();
  }
});

test("the Codex credential loader of the key store fits the credential source as it is, and its reasons are the run's", async () => {
  const loaderOf = (kind: string | null, model: string | null) =>
    createCodexCredentialLoader({
      keys: { read: async () => ({ key: API_KEY, model }) },
      deviceId: () => DEVICE_ID,
      connectionKind: () => kind,
    });
  const source: CodexCredentialSource = loaderOf("codex", "gpt-6.3-astra");
  expect(await source(CONNECTION_ID as ProviderConnectionId)).toEqual({
    ok: true,
    apiKey: API_KEY,
    model: "gpt-6.3-astra",
  });
  for (const reason of CODEX_CREDENTIAL_FAILURES) {
    expect(CODEX_CREDENTIAL_SOURCE_FAILURES, reason).toContain(reason);
  }

  const ready = harness({
    credential: () => source(CONNECTION_ID as ProviderConnectionId),
  });
  await expect(ready.start()).resolves.toEqual({ outcome: "completed" });
  expect(ready.requests[0]?.model).toBe("gpt-6.3-astra");

  for (const [load, reason] of [
    [loaderOf(null, "gpt-6.3-astra"), "not_listed"],
    [loaderOf("claude", "gpt-6.3-astra"), "not_codex"],
    [loaderOf("codex", "claude-opus-5-5"), "model_missing"],
    [loaderOf("codex", null), "model_missing"],
  ] as const) {
    const h = harness({
      credential: () => load(CONNECTION_ID as ProviderConnectionId),
    });
    await expect(h.start(), reason).resolves.toEqual({
      outcome: "failed",
      reason,
    });
    expect(h.requests, reason).toEqual([]);
    expect(h.keys, reason).toEqual([]);
  }
});

test("the client's failure codes are reasons of a run", () => {
  for (const code of CODEX_FAILURES) {
    expect(RUN_EXECUTOR_REASON_PATTERN.test(code), code).toBe(true);
  }
});

// `ask_person` (#42): the agent asks its owner in the middle of a run and
// goes on with the answer. The texts of the results are in
// `ask-person.test.ts`.

const YES: RunQuestionOutcome = Object.freeze({
  outcome: "answered",
  body: "Yes, do it.",
  answeredAt: "2026-12-25T09:00:00.000Z",
});

/**
 * The answer that takes the most room in a request: as many characters as the
 * protocol allows, each of 4 bytes there, where its JSON text is JSON again.
 */
const LONGEST_ANSWER: RunQuestionOutcome = Object.freeze({
  ...YES,
  body: '"'.repeat(4_000),
});

/** A model ID as long as one can be. */
const LONGEST_MODEL = "m".repeat(128);

/** The longest wait of a run for an answer: 24 hours and one minute. */
const LONGEST_WAIT_MS = 24 * 60 * 60_000 + 60_000;

function askPerson(callId: string): Item {
  return call(callId, "ask_person", { question: "May I change the build?" });
}

function readMain(callId: string): Item {
  return call(callId, "read_file", { path: "src/main.ts" });
}

/** The code of an output that refuses its call, or null. */
function refusalCode(output: Item): unknown {
  const { refused = null } = JSON.parse(String(output.output)) as {
    refused?: unknown;
  };
  return refused;
}

/** A promise that the test settles. */
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

test("the owner's answer goes back as the output of the call, without a tool record or a check of its own, and the next request offers the same and keeps its reasoning", async () => {
  const h = harness({
    // An answer does not count toward the bytes of the tool results.
    limits: { maxToolResultBytesPerTurn: 1 },
    ask: async () => YES,
    reply: (index) =>
      index === 0
        ? response([
            reasoning(),
            call("call_1", "ask_person", {
              question: "Which build?",
              choices: ["The old one", "The new one"],
            }),
          ])
        : FINAL,
  });
  await expect(h.start()).resolves.toEqual({ outcome: "completed" });
  expect(h.questions).toEqual([
    { question: "Which build?", choices: ["The old one", "The new one"] },
  ]);
  const [first, second] = h.requests;
  expect(h.requests).toHaveLength(2);
  expect(outputsOf(second)).toEqual([
    {
      type: "function_call_output",
      call_id: "call_1",
      output: JSON.stringify({ answer: "Yes, do it." }),
    },
  ]);
  expect(second?.tools).toEqual(first?.tools);
  expect(second?.instructions).toBe(first?.instructions);
  expect(second).not.toHaveProperty("tool_choice");
  expect(inputOf(second).map((item) => item.type ?? item.role)).toContain(
    "reasoning",
  );
  expect(h.records).toEqual([]);
  // The question comes once `provider.use` ended. After the answer the
  // credential is read and every check of a request is made again.
  const checks = [
    "check repo.read",
    "end repo.read",
    "offer repo.write",
    "offer git.commit",
    "offer git.push",
    "check provider.use",
  ];
  const withoutRequests = h.events.filter((event) =>
    /^(credential|check|end|offer|ask)/.test(event),
  );
  expect(withoutRequests).toEqual([
    "credential",
    ...checks,
    "end provider.use",
    "ask",
    "credential",
    ...checks,
    "end provider.use",
  ]);
});

test("a reply that asks runs no other call, whatever becomes of its question, with and without a repository, and each call gets its output in order", async () => {
  for (const context of [WITH_LIST, WITHOUT_REPOSITORY]) {
    for (const [question, outcome, code] of [
      ["May I?", YES, null],
      ["May I?", { outcome: "refused", reason: "forbidden" }, "forbidden"],
      ["", YES, "invalid_input"],
    ] as const) {
      const h = harness({
        context: { ok: true, context },
        ask: async () => outcome,
        reply: (index) =>
          index === 0
            ? response([
                call("call_1", "write_file", { path: "a", content: "" }),
                call("call_2", "ask_person", { question }),
                readMain("call_3"),
                askPerson("call_4"),
              ])
            : FINAL,
      });
      const name = `${context.repository.included} ${code}`;
      await expect(h.start(), name).resolves.toEqual({ outcome: "completed" });
      expect(h.toolRuns, name).toEqual([]);
      expect(h.records, name).toEqual([]);
      expect(h.questions, name).toHaveLength(code === "invalid_input" ? 0 : 1);
      expect(
        outputsOf(h.requests[1]).map((output) => [
          output.call_id,
          refusalCode(output),
        ]),
        name,
      ).toEqual([
        ["call_1", "not_run"],
        ["call_2", code],
        ["call_3", "not_run"],
        ["call_4", "not_run"],
      ]);
    }
  }
});

test("a question whose arguments are not JSON is refused as an input that does not fit, and nobody is asked", async () => {
  const h = harness({
    ask: async () => YES,
    reply: (index) =>
      index === 0
        ? response([{ ...askPerson("call_1"), arguments: '{"question": "Wh' }])
        : FINAL,
  });
  await expect(h.start()).resolves.toEqual({ outcome: "completed" });
  expect(h.questions).toEqual([]);
  expect(outputsOf(h.requests[1]).map(refusalCode)).toEqual(["invalid_input"]);
});

test("a person's yes allows nothing: a write without a grant is still refused by the check of the dispatcher", async () => {
  const h = harness({
    without: ["repo.write"],
    ask: async () => YES,
    reply: (index) =>
      index === 0
        ? response([askPerson("call_1")])
        : index === 1
          ? response([
              call("call_2", "write_file", {
                path: "src/main.ts",
                content: "export {}",
              }),
            ])
          : FINAL,
  });
  await expect(h.start()).resolves.toEqual({ outcome: "completed" });
  expect(h.questions).toHaveLength(1);
  expect(h.toolRuns).toEqual([]);
  expect(outputsOf(h.requests[2]).at(-1)).toEqual({
    type: "function_call_output",
    call_id: "call_2",
    output: JSON.stringify({ refused: "denied", reason: "no_grant" }),
  });
  // The answer offers no write tool either, and the call's own check is the
  // one that denied it.
  expect(toolNames(h.requests[1])).not.toContain("write_file");
  expect(h.events.filter((event) => event.endsWith(" repo.write"))).toEqual([
    "offer repo.write",
    "offer repo.write",
    "check repo.write",
    "offer repo.write",
  ]);
});

test("a run without a repository asks twice, once without an answer, and then answers, with ask_person as its only tool in every request", async () => {
  const h = harness({
    context: { ok: true, context: WITHOUT_REPOSITORY },
    ask: async (index) =>
      index === 0 ? { outcome: "refused", reason: "unavailable" } : YES,
    reply: (index) =>
      index < 2 ? response([askPerson(`call_${index}`)]) : FINAL,
  });
  await expect(h.start()).resolves.toEqual({ outcome: "completed" });
  expect(h.questions).toHaveLength(2);
  expect(h.requests).toHaveLength(3);
  for (const params of h.requests) {
    expect(toolNames(params)).toEqual(["ask_person"]);
    expect(params.instructions).toBe(h.requests[0]?.instructions);
    expect(params).not.toHaveProperty("tool_choice");
  }
  expect(outputsOf(h.requests[2]).map(refusalCode)).toEqual([
    "unavailable",
    null,
  ]);
  expect(capabilities(h)).toEqual([
    "provider.use",
    "provider.use",
    "provider.use",
  ]);
  expect(h.posts).toHaveLength(1);
});

test("nothing of the run runs while it waits for the answer, however long that takes: no held action, no request, and no timer, also not of the SDK's client", async () => {
  vi.useFakeTimers();
  try {
    const bodies: string[] = [];
    const fetch: CodexFetch = async (_input, init) => {
      bodies.push(String(init?.body));
      return new Response(
        JSON.stringify(
          bodies.length === 1 ? response([askPerson("call_1")]) : FINAL,
        ),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const waiting = deferred<RunQuestionOutcome>();
    const h = harness({
      client: createOpenAIClientFactory({ fetch }),
      ask: () => waiting.promise,
    });
    const outcome = h.start();
    await vi.waitFor(() => {
      expect(h.questions).toHaveLength(1);
    });
    expect(vi.getTimerCount()).toBe(0);
    const before = [...h.events];
    expect(before.slice(-3)).toEqual([
      "check provider.use",
      "end provider.use",
      "ask",
    ]);
    await vi.advanceTimersByTimeAsync(LONGEST_WAIT_MS);
    expect(h.events).toEqual(before);
    expect(bodies).toHaveLength(1);

    waiting.resolve(YES);
    await expect(outcome).resolves.toEqual({ outcome: "completed" });
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toContain("Yes, do it.");
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("an abort while the run waits for the answer settles at once and sends nothing, and so does a wait that ended", async () => {
  const silent = harness({
    ask: () => new Promise(() => undefined),
    reply: () => response([askPerson("call_1")]),
  });
  const outcome = silent.start();
  await vi.waitFor(() => {
    expect(silent.questions).toHaveLength(1);
  });
  silent.controller.abort();
  await expect(outcome).resolves.toEqual({
    outcome: "failed",
    reason: "aborted",
  });
  const ended = harness({
    ask: async () => ({ outcome: "ended" }),
    reply: () => response([askPerson("call_1")]),
  });
  await expect(ended.start()).resolves.toEqual({
    outcome: "failed",
    reason: "aborted",
  });
  for (const h of [silent, ended]) {
    expect(h.requests).toHaveLength(1);
    expect(h.posts).toEqual([]);
  }
});

test("a permission that ended during the wait is refused by the checks after it: provider.use, and repo.read once the history holds content, which an answer is not", async () => {
  const asksAfterRead = (index: number) =>
    index === 0
      ? response([readMain("call_0")])
      : index === 1
        ? response([askPerson("call_1")])
        : FINAL;
  const asksAtOnce = (index: number) =>
    index === 0 ? response([askPerson("call_1")]) : FINAL;
  for (const [capability, reply, outcome, requests] of [
    [
      "provider.use",
      asksAtOnce,
      { outcome: "failed", reason: "provider_use_refused" },
      1,
    ],
    [
      "repo.read",
      asksAfterRead,
      { outcome: "failed", reason: "repository_revoked" },
      2,
    ],
    ["repo.read", asksAtOnce, { outcome: "completed" }, 2],
  ] as const) {
    let waited = false;
    const h = harness({
      ask: async () => {
        waited = true;
        return YES;
      },
      deny: (request) =>
        waited && request.capability === capability ? "no_grant" : null,
      reply,
    });
    const name = `${capability} ${outcome.outcome}`;
    await expect(h.start(), name).resolves.toEqual(outcome);
    expect(h.questions, name).toHaveLength(1);
    expect(h.requests, name).toHaveLength(requests);
    if (outcome.outcome === "completed") {
      // The list is left out, and the answer goes on.
      expect(firstMessageTexts(h.requests[1])).toHaveLength(1);
      expect(JSON.stringify(h.requests[1])).toContain("Yes, do it.");
    }
  }
});

test("after a question, answered or refused, the next request goes with the key and the model that are stored then, and the reasoning stays only with the ones it was made with", async () => {
  const before = { ok: true, apiKey: API_KEY, model: MODEL } as const;
  for (const outcome of [
    YES,
    { outcome: "refused", reason: "unavailable" },
  ] as const) {
    for (const [change, after, types] of [
      [
        "none",
        before,
        ["message", "reasoning", "function_call", "function_call_output"],
      ],
      [
        "the key",
        { ...before, apiKey: OTHER_API_KEY },
        ["message", "function_call", "function_call_output"],
      ],
      [
        "the model",
        { ...before, model: "gpt-6-luna" },
        ["message", "function_call", "function_call_output"],
      ],
    ] as const) {
      let stored: CodexCredential = before;
      const sent: { key: string; params: Params }[] = [];
      const h = harness({
        credential: async () => stored,
        ask: async () => {
          stored = after;
          return outcome;
        },
        client: (key) => ({
          create: async (params) => {
            sent.push({ key, params: structuredClone(params) });
            return sent.length === 1
              ? response([reasoning(), askPerson("call_1")])
              : FINAL;
          },
        }),
      });
      const name = `${outcome.outcome}, changed: ${change}`;
      await expect(h.start(), name).resolves.toEqual({ outcome: "completed" });
      expect(
        sent.map(({ key, params }) => [key, params.model]),
        name,
      ).toEqual([
        [API_KEY, MODEL],
        [after.apiKey, after.model],
      ]);
      expect(
        inputOf(sent[1]?.params).map((item) => item.type),
        name,
      ).toEqual(types);
    }
  }
});

test("a key that is gone after the wait, or cannot be read, ends the run with the loader's code, and nothing is sent", async () => {
  for (const reason of [
    "credential_missing",
    "model_missing",
    "unreadable",
  ] as const) {
    let stored: CodexCredential = { ok: true, apiKey: API_KEY, model: MODEL };
    const h = harness({
      credential: async () => stored,
      ask: async () => {
        stored = { ok: false, reason };
        return YES;
      },
      reply: (index) => (index === 0 ? response([askPerson("call_1")]) : FINAL),
    });
    await expect(h.start(), reason).resolves.toEqual({
      outcome: "failed",
      reason,
    });
    expect(h.questions, reason).toHaveLength(1);
    expect(h.requests, reason).toHaveLength(1);
    expect(h.posts, reason).toEqual([]);
  }
});

test("a question is asked only with room for the longest answer and for every tool and model that the wait may bring: with exactly that much the run completes, and with one token less nobody is asked", async () => {
  const maxRunTokens = 100_000;
  for (const context of [WITH_LIST, WITHOUT_REPOSITORY]) {
    const run = async (used: number) => {
      let waited = false;
      const h = harness({
        context: { ok: true, context },
        limits: { maxOutputTokens: 100, maxRunTokens },
        credential: async () => ({
          ok: true,
          apiKey: API_KEY,
          model: waited ? LONGEST_MODEL : MODEL,
        }),
        deny: ({ capability }) =>
          !waited && capability !== "repo.read" && capability !== "provider.use"
            ? "no_grant"
            : null,
        ask: async () => {
          waited = true;
          return LONGEST_ANSWER;
        },
        reply: (index) =>
          index === 0
            ? withUsedTokens(
                response([
                  readMain("call_0"),
                  askPerson("call_1"),
                  askPerson("call_2"),
                ]),
                used,
              )
            : FINAL,
      });
      return { h, outcome: await h.start() };
    };
    const name = `repository: ${context.repository.included}`;
    const roomy = (await run(0)).h.requests[1];
    assert(roomy !== undefined);
    expect(toolNames(roomy), name).toEqual(
      context.repository.included ? ALL_TOOL_NAMES_OFFERED : ["ask_person"],
    );
    // The check measures the last request, which also names its tool choice.
    const used =
      maxRunTokens -
      estimateCodexRequestTokens({ ...roomy, tool_choice: "none" });

    const exact = await run(used);
    expect(exact.outcome, name).toEqual({ outcome: "completed" });
    expect(exact.h.questions, name).toHaveLength(1);
    expect(exact.h.requests[1], name).toEqual(roomy);

    const short = await run(used + 1);
    expect(short.outcome, name).toEqual({
      outcome: "failed",
      reason: "token_limit",
    });
    expect(short.h.questions, name).toEqual([]);
    expect(short.h.requests, name).toHaveLength(1);
  }
});

test("a question is still asked when the next request fits only without a large tool result, and that request keeps the answer", async () => {
  const maxRunTokens = 100_000;
  const run = async (used: number) => {
    const h = harness({
      limits: { maxOutputTokens: 100, maxRunTokens },
      credential: async () => ({
        ok: true,
        apiKey: API_KEY,
        model: LONGEST_MODEL,
      }),
      ask: async () => LONGEST_ANSWER,
      reply: (index) =>
        index === 0
          ? withUsedTokens(
              response([call("call_0", "read_file", { path: "large.ts" })]),
              0,
            )
          : index === 1
            ? withUsedTokens(response([askPerson("call_1")]), used)
            : FINAL,
    });
    return { h, outcome: await h.start() };
  };
  const whole = (await run(0)).h.requests[2];
  assert(whole !== undefined);
  const expected = {
    ...whole,
    tool_choice: "none",
    input: inputOf(whole).map((item) =>
      item.type === "function_call_output" && item.call_id === "call_0"
        ? { ...item, output: JSON.stringify({ omitted: "token_limit" }) }
        : item,
    ),
  } as unknown as Params;
  const needed = estimateCodexRequestTokens(expected);
  expect(estimateCodexRequestTokens(whole) - needed).toBeGreaterThan(9_000);

  const exact = await run(maxRunTokens - needed);
  expect(exact.outcome).toEqual({ outcome: "completed" });
  expect(exact.h.questions).toHaveLength(1);
  expect(exact.h.requests[2]).toEqual(expected);
  expect(outputsOf(exact.h.requests[2]).at(-1)?.output).toBe(
    JSON.stringify({ answer: '"'.repeat(4_000) }),
  );

  const short = await run(maxRunTokens - needed + 1);
  expect(short.outcome).toEqual({ outcome: "failed", reason: "token_limit" });
  expect(short.h.questions).toEqual([]);
});

test("nobody is asked once repo.read is gone while the history holds content, whatever is left of the run's tokens; with the file list alone the question is asked", async () => {
  for (const [reads, used] of [
    [true, 0],
    [true, CODEX_RUN_LIMITS.maxRunTokens],
    [false, 0],
  ] as const) {
    let revoked = false;
    const h = harness({
      ask: async () => YES,
      deny: ({ capability }) =>
        revoked && capability === "repo.read" ? "no_grant" : null,
      reply: (index) => {
        if (reads && index === 0) {
          return response([readMain("call_0")]);
        }
        if (revoked) {
          return FINAL;
        }
        revoked = true;
        return withUsedTokens(response([askPerson("call_1")]), used);
      },
    });
    const name = `reads: ${reads}, used: ${used}`;
    await expect(h.start(), name).resolves.toEqual(
      reads
        ? { outcome: "failed", reason: "repository_revoked" }
        : { outcome: "completed" },
    );
    expect(h.questions, name).toHaveLength(reads ? 0 : 1);
    expect(h.requests, name).toHaveLength(2);
  }
});

test("the last request but one can ask and the last one answers, and a question on the last request asks nobody and fails the run with turn_limit", async () => {
  const last = CODEX_RUN_LIMITS.maxRequests - 1;
  const reply = (asks: number) => (index: number) =>
    index === asks
      ? response([askPerson("call_ask")])
      : index === last
        ? FINAL
        : response([readMain(`call_${index}`)]);
  const inTime = harness({ ask: async () => YES, reply: reply(last - 1) });
  await expect(inTime.start()).resolves.toEqual({ outcome: "completed" });
  expect(inTime.questions).toHaveLength(1);
  expect(inTime.requests).toHaveLength(last + 1);
  expect(inTime.requests[last - 1]).not.toHaveProperty("tool_choice");
  expect(inTime.requests[last]?.tool_choice).toBe("none");
  expect(outputsOf(inTime.requests[last]).at(-1)?.output).toBe(
    JSON.stringify({ answer: "Yes, do it." }),
  );

  const tooLate = harness({ ask: async () => YES, reply: reply(last) });
  await expect(tooLate.start()).resolves.toEqual({
    outcome: "failed",
    reason: "turn_limit",
  });
  expect(tooLate.questions).toEqual([]);
});

test("a question counts as one tool call of the run, and one beyond the limit asks nobody", async () => {
  for (const [first, second] of [
    [askPerson("call_1"), readMain("call_2")],
    [readMain("call_1"), askPerson("call_2")],
  ] as const) {
    const h = harness({
      limits: { maxToolCalls: 1 },
      ask: async () => YES,
      reply: (index) =>
        index < 2 ? response([index === 0 ? first : second]) : FINAL,
    });
    await expect(h.start()).resolves.toEqual({ outcome: "completed" });
    expect(h.questions.length + h.toolRuns.length).toBe(1);
    expect(outputsOf(h.requests[2]).map(refusalCode)).toEqual([
      null,
      "tool_call_limit",
    ]);
  }
});

test("a question beyond the limit of tool calls leaves no room for an answer, so the run goes on as long as the refusal fits", async () => {
  const maxRunTokens = 100_000;
  const run = async (used: number) => {
    const h = harness({
      limits: { maxToolCalls: 0, maxOutputTokens: 100, maxRunTokens },
      ask: async () => YES,
      reply: (index) =>
        index === 0
          ? withUsedTokens(response([askPerson("call_1")]), used)
          : FINAL,
    });
    return { h, outcome: await h.start() };
  };
  const roomy = (await run(0)).h.requests[1];
  assert(roomy !== undefined);
  const needed = estimateCodexRequestTokens(roomy);

  const exact = await run(maxRunTokens - needed);
  expect(exact.outcome).toEqual({ outcome: "completed" });
  expect(exact.h.questions).toEqual([]);
  expect(outputsOf(exact.h.requests[1]).map(refusalCode)).toEqual([
    "tool_call_limit",
  ]);

  const short = await run(maxRunTokens - needed + 1);
  expect(short.outcome).toEqual({ outcome: "failed", reason: "token_limit" });
  expect(short.h.requests).toHaveLength(1);
});

test("a last request that is shortened leaves out the results of the other tools and keeps the person's answer, also an older one, and also when the request then does not fit", async () => {
  // Longer than the text that stands for a result that is left out, so that
  // leaving out the answer would make room.
  const answered = { ...YES, body: "Yes, do it. ".repeat(50) };
  const ask = async () => answered;
  const reply = (used: number) => (index: number) =>
    index === 0
      ? withUsedTokens(response([askPerson("call_0")]), 0)
      : index === 1
        ? withUsedTokens(response([readMain("call_1")]), used)
        : FINAL;
  const maxRunTokens = 100_000;
  const limits = { maxOutputTokens: 100, maxRunTokens };
  const roomy = harness({ limits, ask, reply: reply(0) });
  await expect(roomy.start()).resolves.toEqual({ outcome: "completed" });
  const whole = roomy.requests[2];
  if (whole === undefined) {
    throw new Error("The run made no third request.");
  }
  const expected = {
    ...whole,
    tool_choice: "none",
    input: inputOf(whole).map((item) =>
      item.type === "function_call_output" && item.call_id === "call_1"
        ? { ...item, output: JSON.stringify({ omitted: "token_limit" }) }
        : item,
    ),
  } as unknown as Params;
  expect(outputsOf(expected).map((item) => item.output)).toEqual([
    JSON.stringify({ answer: answered.body }),
    JSON.stringify({ omitted: "token_limit" }),
  ]);

  // Exactly the room that the request needs with the answer, and one token
  // less.
  const used = maxRunTokens - estimateCodexRequestTokens(expected);
  const fits = harness({ limits, ask, reply: reply(used) });
  await expect(fits.start()).resolves.toEqual({ outcome: "completed" });
  expect(fits.requests[2]).toEqual(expected);

  const full = harness({ limits, ask, reply: reply(used + 1) });
  await expect(full.start()).resolves.toEqual({
    outcome: "failed",
    reason: "token_limit",
  });
  expect(full.requests).toHaveLength(2);
});
