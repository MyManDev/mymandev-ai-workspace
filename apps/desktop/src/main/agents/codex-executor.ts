// The executor of a run whose provider connection is a Codex connection
// (#31): the `RunExecutor` that the host run supervisor starts for the
// provider kind `codex` once the server acknowledged `queued -> running`,
// after the check of `provider.use` (D13). It is the sibling of
// `claude-executor.ts` and gives the same guarantees, step for step; where
// the two providers' APIs differ, this header says how.
//
// 1. Context. It builds the run's context (#34, `run-context.ts`) as its
//    first step, before any provider call. A build that fails fails the run
//    with its code.
// 2. Credential. It asks the injected `CodexCredentialSource` for the API
//    key and the model of the run's provider connection
//    (`createCodexCredentialLoader`, which refuses a connection of another
//    kind as `not_codex`). There is no default model. It asks again after
//    every question to the owner, as the Claude executor does and for the
//    same reason: the next requests go with the key and the model that are
//    stored then, or the run fails with the source's reason, and when either
//    changed, every reasoning item is left out of the history. Neither the
//    key nor its client is held across the wait, only a digest of the key and
//    the model (`credentialMark`). The key reaches only the SDK's clients of
//    this run (`codex-client.ts`); it is never put in an outcome, a record, a
//    message, a log, or an error. A client factory that throws, as the SDK's
//    constructor does for a malformed `OPENAI_CUSTOM_HEADERS`, fails the run
//    with `provider_failed`, as the Claude executor's does.
// 3. The loop. Each request is a request of the Responses API, not
//    streamed, and every request is stateless: it sends `store: false`, so
//    that OpenAI keeps no stored copy of the run's repository content, and
//    therefore never `previous_response_id`, which needs a stored response.
//    Every request sends the whole history as its `input` instead. The
//    system prompt is the same text as the Claude executor's
//    (`agentSystemPrompt`), sent as `instructions`. The checks are the
//    Claude executor's, in the same order: `provider.use` immediately
//    before each request and held until it settled; `repo.read` again
//    before every request whose history holds the file list or a tool
//    result with content (`recheckRepositoryRead`), with `repository_revoked`
//    on a denial while the history holds such a result, and otherwise the
//    list left out of that request and every later one; the tools of each
//    request decided by the enforcement point's offering (`offeredTools`);
//    and every tool call through the one tool dispatcher, which checks the
//    tool's own capability again and records the call. `ask_person` is the
//    executor's own tool here as there: every request of every run offers it,
//    a reply that calls it runs no other call (`ask-person.ts`), nothing is
//    held or sent while the run waits for the answer, and an answer is no
//    repository content.
//    Tools. A tool of `agent-tools.ts` goes as a function tool
//    (`OpenAI.Responses.FunctionTool`) with its JSON Schema as it is, and
//    `strict: false` (`openAITool`). Strict mode needs every property of a
//    schema in `required`, an optional field written as a union with
//    `null`; `git_diff`, `git_commit`, and `ask_person` have optional fields,
//    so strict mode would need other schemas than the Claude adapter's, and a
//    `null` that the model then sent for a field it left out would be refused
//    by the tool's own input schema. The parse of the input on this device is
//    the check on both wires. A question goes to `ask-person.ts`, and every
//    other `function_call` of the answer to the dispatcher, each with its
//    `arguments` parsed as JSON (text that does not parse goes as it is and
//    is refused as `invalid_input`). Its result goes back as a
//    `function_call_output` with its JSON text (`toolAnswerText` for the
//    dispatcher's).
//    Reasoning. A reasoning model's reasoning items go back with the next
//    request so that the model keeps its train of thought. With `store:
//    false` an item cannot be found by its ID, so every request asks for
//    `include: ["reasoning.encrypted_content"]` (`ResponseIncludable` of the
//    SDK) and a reasoning item goes back with its `encrypted_content`; one
//    without it is left out. The other items of an answer go back without
//    the IDs that the API gave them, which point to nothing stored: an
//    assistant message as a message of the assistant role with its text and
//    `phase`, a function call with its `call_id`, name, and arguments
//    (`historyItemsOf`); a reasoning item goes back only with the item that
//    follows it. This shape has not been tried against the real API (see
//    `historyItemsOf`). As the Claude executor leaves out every thinking
//    block, every reasoning item is left out once a recheck of `repo.read`
//    left out the file list, and from the last request when it is trimmed
//    to fit (below): an encrypted item may hold what the model read of the
//    repository, and nobody can check what. The same holds once the key or
//    the model changed during a wait (step 2).
// 4. Limits (`CODEX_RUN_LIMITS`, the Claude executor's values): at most
//    `maxRequests` requests, at most `maxOutputTokens` output tokens in
//    each (`max_output_tokens`, which a reasoning model's reasoning tokens
//    count against too), and at most `maxRunTokens` input and output tokens
//    over the run. Before each request, its input is estimated from the size
//    of its body (`estimateCodexRequestTokens`), scaled up by the highest
//    ratio so far in the run of a request's `usage.input_tokens` to its own
//    estimate, never down. OpenAI's `input_tokens` already holds the cached
//    tokens (`input_tokens_details.cached_tokens` is a part of it), so they
//    are not added again. A response without `usage`, or whose
//    `input_tokens` or `output_tokens` is not a finite number of at least 0,
//    counts the whole estimate of its request, so that a missing report
//    never lets the run pass its limit. A request whose estimate does not
//    fit what is left of the run is replaced by the last request, without
//    reasoning and with the oldest tool results that hold content left out
//    as needed, or the run fails with `token_limit` before anything is
//    sent. At most
//    `maxToolCallsPerRequest` tool calls of one answer and `maxToolCalls`
//    over the run are run, and the results of one answer go back with at
//    most `maxToolResultBytesPerTurn` bytes of content; every other call is
//    answered as refused. A question counts as one tool call, and nobody is
//    asked without room for the longest answer, as for the Claude executor.
//    The last request allows no tool (`tool_choice: "none"`).
// 5. The answer. A response is an answer only when its `status` is
//    `completed`; every other response, a missing status included, fails
//    the run with the code of `codexResponseFailureOf`. The one exception
//    is the Claude executor's `max_tokens` stop with text: an `incomplete`
//    response whose reason is `max_output_tokens` and that holds answer text
//    and no function call is posted as the Claude executor posts its cut
//    answer, so that the two providers behave the same; such a response
//    without text, a function call, or a refusal fails with `output_limit`,
//    as the Claude executor's does. The text of the answer, the
//    `output_text` parts of its messages in order, becomes the body of a
//    chat message (`chatAnswerBody`), posted as the agent's message while
//    the run is still `running`.
//
// Every failure is a code that fits `RUN_EXECUTOR_REASON_PATTERN`: the
// failures of the context (`RUN_CONTEXT_FAILURES`), of the credential
// (`CODEX_CREDENTIAL_SOURCE_FAILURES`), of a request (`CODEX_FAILURES`), of
// the answer (`RUN_ANSWER_POST_FAILURES`), and `CODEX_RUN_FAILURES`. On an
// abort of the run's signal, the request in flight is aborted through the
// SDK, no tool and no request starts, no post starts, and the executor
// settles at once with `aborted`.
//
// Defaults until the Project Manager decides (#450), beyond those of the
// Claude executor that this one shares: the estimate's bytes per token for
// OpenAI's tokenizers, counting the estimate for a response without
// `usage` or with counts that cannot be read, `strict: false`, leaving out a
// reasoning item without encrypted content or without the item after it,
// and failing a response with an output item of a kind that no request asks
// for (a built-in tool's call), or with two function calls of the same call
// ID, as `provider_answer_invalid`.
import type OpenAI from "openai";
import type { ProviderConnectionId } from "@mymandev/protocol";
import type {
  ToolCallAnswer,
  ToolDispatcher,
} from "../tools/tool-dispatcher.ts";
import {
  agentSystemPrompt,
  ALWAYS_OFFERED,
  MOST_OFFERED,
  OFFERED_WITHOUT_REPOSITORY,
  offeredTools,
  OMITTED_TOOL_RESULT,
  toolAnswerText,
  toolRefusalText,
  type AgentTool,
} from "./agent-tools.ts";
import {
  asksPerson,
  longestResultsOfAskingReply,
  resultsOfAskingReply,
  type AskingReplyResult,
} from "./ask-person.ts";
import {
  codexFailureOf,
  codexResponseFailureOf,
  type CodexClientFactory,
} from "./codex-client.ts";
import { chatAnswerBody, type RunAnswerPoster } from "./run-answer.ts";
import {
  recheckRepositoryRead,
  type RunContextBuilder,
} from "./run-context.ts";
import type {
  RunExecutionOutcome,
  RunExecutor,
  RunExecution,
} from "./run-executor.ts";
import {
  checkedProviderUse,
  credentialMark,
  fail,
  fileListText,
  jsonBytes,
  LONGEST_MODEL_ID,
  providerUseRequest,
  requestText,
  RunFailure,
  tokenCount,
  untilAborted,
} from "./run-steps.ts";

type CodexParams = OpenAI.Responses.ResponseCreateParamsNonStreaming;
type CodexResponse = OpenAI.Responses.Response;
type InputItem = OpenAI.Responses.ResponseInputItem;
type FunctionCall = OpenAI.Responses.ResponseFunctionToolCall;
type FunctionCallOutput = OpenAI.Responses.ResponseInputItem.FunctionCallOutput;

/**
 * Why the credential of a connection is not usable, a closed list: the
 * eight reasons of the key store's loader (`CODEX_CREDENTIAL_FAILURES`),
 * which mean what the Claude executor's mean, `not_codex` in the place of
 * `not_claude`. The last, `credential_unavailable`, is the loader's when the
 * list of this device's connections was not read in time, and the
 * executor's own as well: the source rejected, or answered something that
 * is not a credential or a reason of this list. An empty key is
 * `credential_missing`, a model outside `CODEX_MODEL_PATTERN` `model_missing`.
 */
export const CODEX_CREDENTIAL_SOURCE_FAILURES = Object.freeze([
  "invalid_connection",
  "not_signed_in",
  "not_listed",
  "not_codex",
  "credential_missing",
  "model_missing",
  "unreadable",
  "credential_unavailable",
] as const);
export type CodexCredentialSourceFailure =
  (typeof CODEX_CREDENTIAL_SOURCE_FAILURES)[number];

/**
 * The API key and the model of a Codex connection, or why there is none.
 * A reason outside `CODEX_CREDENTIAL_SOURCE_FAILURES` fails the run with
 * `credential_unavailable`.
 */
export type CodexCredential =
  | { readonly ok: true; readonly apiKey: string; readonly model: string }
  | { readonly ok: false; readonly reason: string };

/**
 * The credential of a provider connection of this device. The key store's
 * `createCodexCredentialLoader({ keys, deviceId, connectionKind, listKnown })`
 * fits it as it is. A source that rejects fails the run with
 * `credential_unavailable`.
 */
export type CodexCredentialSource = (
  providerConnectionId: ProviderConnectionId,
) => Promise<CodexCredential>;

/**
 * The form of a model ID that the executor sends, the Claude executor's
 * (`CLAUDE_MODEL_PATTERN`): 1 to 128 letters, digits, and `.`, `_`, `:`,
 * `@`, `/`, or `-`, starting with a letter or a digit. The provider decides
 * whether the model exists (`provider_model_unavailable`).
 */
export const CODEX_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/;

/** The limits of one run, as the Claude executor's (`ClaudeRunLimits`). */
export interface CodexRunLimits {
  /** Requests to Codex in one run. At least 1. */
  readonly maxRequests: number;
  /** `max_output_tokens` of each request, reasoning tokens included. */
  readonly maxOutputTokens: number;
  /**
   * Input and output tokens over the run, as OpenAI reports them. No
   * request starts once they are reached.
   */
  readonly maxRunTokens: number;
  /** Tool calls of one answer that are run. */
  readonly maxToolCallsPerRequest: number;
  /** Tool calls of the run that are run. */
  readonly maxToolCalls: number;
  /**
   * Bytes (UTF-8) of the content of the tool results of one answer that go
   * back to Codex; a refusal's fixed code does not count.
   */
  readonly maxToolResultBytesPerTurn: number;
}

/**
 * The limits (defaults until the Project Manager decides, #450): the Claude
 * executor's values (`CLAUDE_RUN_LIMITS`), so that a run is held to the
 * same bounds whichever provider answers it.
 */
export const CODEX_RUN_LIMITS: CodexRunLimits = Object.freeze({
  maxRequests: 8,
  maxOutputTokens: 16_000,
  maxRunTokens: 400_000,
  maxToolCallsPerRequest: 10,
  maxToolCalls: 40,
  maxToolResultBytesPerTurn: 256 * 1024,
});

/**
 * The bytes of a request's JSON body that the estimate counts as one input
 * token (default until the Project Manager decides, #450): the Claude
 * executor's conservative bound. OpenAI's tokenizers give about 4 bytes of
 * English or code per token, so 3 overestimates plain text, and the encrypted
 * reasoning of the history, which is base64 in the body, counts by its bytes.
 * Text that counts more tokens than its bytes divided by 3 is corrected by the
 * scale (`estimateCodexRequestTokens`).
 */
export const CODEX_ESTIMATE_BYTES_PER_TOKEN = 3;

/**
 * Tokens added to each estimate for what the API adds to a request, such as
 * the tools' definitions in the model's own format, with room to spare
 * (default until the Project Manager decides, #450).
 */
export const CODEX_ESTIMATE_OVERHEAD_TOKENS = 1_000;

/**
 * The most tokens that a request may cost, as the executor estimates them
 * before sending it: its input, from the UTF-8 size of its JSON body
 * (`CODEX_ESTIMATE_BYTES_PER_TOKEN`, `CODEX_ESTIMATE_OVERHEAD_TOKENS`),
 * multiplied by `inputScale` and rounded up, and its `max_output_tokens`.
 *
 * `inputScale` is the highest ratio of a request of the run so far, each
 * being the `usage.input_tokens` that OpenAI reported for the request divided
 * by that request's estimated input, at least 1. A scale below 1, or one
 * that is not a finite number, counts as 1, so the estimate never gets
 * smaller than the bytes give.
 */
export function estimateCodexRequestTokens(
  params: CodexParams,
  inputScale = 1,
): number {
  return estimateRequestTokensOfBytes(
    jsonBytes(params),
    tokenCount(params.max_output_tokens),
    inputScale,
  );
}

/** The estimated input tokens of a body of `bytes` bytes, before scaling. */
function estimateInputTokensOfBytes(bytes: number): number {
  return (
    Math.ceil(bytes / CODEX_ESTIMATE_BYTES_PER_TOKEN) +
    CODEX_ESTIMATE_OVERHEAD_TOKENS
  );
}

/** `estimateCodexRequestTokens` of a body of `bytes` bytes. */
function estimateRequestTokensOfBytes(
  bytes: number,
  maxTokens: number,
  inputScale: number,
): number {
  const scale = Number.isFinite(inputScale) && inputScale > 1 ? inputScale : 1;
  return Math.ceil(estimateInputTokensOfBytes(bytes) * scale) + maxTokens;
}

/**
 * The executor's own failures, a closed list, each with the meaning that
 * the Claude executor gives it (`CLAUDE_RUN_FAILURES`):
 *
 * - `executor_mismatch`: the run's provider kind is not `codex`.
 * - `no_provider_connection`: the run has no provider connection.
 * - `provider_use_refused`: the check of `provider.use` before a request
 *   denied it, or allowed another request.
 * - `repository_revoked`: a recheck of `repo.read` denied it while the
 *   history held a tool result with repository content.
 * - `turn_limit`: Codex still called a tool on the last request.
 * - `token_limit`: the run reached `maxRunTokens`, or the last request
 *   would exceed what is left of it even without the tool results.
 * - `output_limit`: a response cut at `max_output_tokens` with no text, no
 *   function call, no refusal, and no item of an unknown kind, as the Claude
 *   executor's answer stopped at `max_tokens` with no text. A cut response
 *   with a function call, a refusal, or an unknown item fails with the code
 *   of `codexResponseFailureOf`.
 * - `provider_refused`: an answer's message holds a refusal.
 * - `provider_answer_invalid`: an answer that the executor does not expect:
 *   a call of a repository's tool in a run whose context holds no
 *   repository, a function call without its provider's call ID (`call_id`),
 *   name, or arguments, two function calls of one answer with the same
 *   `call_id`, or an output item of a kind that no request of this executor
 *   asks for.
 * - `answer_empty`: the final answer holds no text that a chat message can
 *   hold.
 * - `executor_failed`: anything else.
 */
export const CODEX_RUN_FAILURES = Object.freeze([
  "executor_mismatch",
  "no_provider_connection",
  "provider_use_refused",
  "repository_revoked",
  "turn_limit",
  "token_limit",
  "output_limit",
  "provider_refused",
  "provider_answer_invalid",
  "answer_empty",
  "executor_failed",
] as const);

export interface CodexExecutorOptions {
  /** The builder of the run's context (#34). */
  readonly context: RunContextBuilder;
  /** The tool dispatcher (#36), created with the enforcement point's recorder. */
  readonly dispatcher: ToolDispatcher;
  /** The API key and the model of a connection (`createCodexCredentialLoader`). */
  readonly credentials: CodexCredentialSource;
  /** Builds the client of a run with its key (`createOpenAIClientFactory`). */
  readonly client: CodexClientFactory;
  /** Posts the final answer as the agent's chat message (`createRunAnswerPoster`). */
  readonly postAnswer: RunAnswerPoster;
  /** The limits; `CODEX_RUN_LIMITS` without them. */
  readonly limits?: CodexRunLimits;
}

const COMPLETED: RunExecutionOutcome = Object.freeze({ outcome: "completed" });

/** The items of an answer that the executor reads. */
const KNOWN_OUTPUT_TYPES: ReadonlySet<string> = new Set([
  "message",
  "reasoning",
  "function_call",
]);

/**
 * One tool of the run as the Responses API takes it (`AgentTool`): a
 * function tool whose parameters are the tool's JSON Schema as it is, never
 * copied, and `strict: false` (see the header: strict mode would need every
 * field in `required`).
 */
function openAITool(offered: AgentTool): OpenAI.Responses.FunctionTool {
  return Object.freeze({
    type: "function",
    name: offered.name,
    description: offered.description,
    parameters: offered.inputSchema,
    strict: false,
  });
}

/** The function call output of a dispatcher's answer. */
function toolResultOf(
  providerCallId: string,
  answer: ToolCallAnswer,
): FunctionCallOutput {
  return {
    type: "function_call_output",
    call_id: providerCallId,
    output: toolAnswerText(answer),
  };
}

/** The executor's own refusals of a tool call. */
type ExecutorToolRefusal = "tool_call_limit" | "tool_output_limit";

function refusedToolResult(
  providerCallId: string,
  code: ExecutorToolRefusal,
): FunctionCallOutput {
  return {
    type: "function_call_output",
    call_id: providerCallId,
    output: toolRefusalText(code),
  };
}

/** The output items of a response, or none when it has no list. */
function outputOf(response: CodexResponse): readonly unknown[] {
  return Array.isArray(response.output) ? response.output : [];
}

/** The type of an output item, or null for anything that is not one. */
function itemType(item: unknown): string | null {
  return typeof item === "object" &&
    item !== null &&
    typeof (item as { type?: unknown }).type === "string"
    ? (item as { type: string }).type
    : null;
}

/** The parts of a message item's content, or none. */
function partsOf(item: unknown): readonly unknown[] {
  const content = (item as { content?: unknown }).content;
  return Array.isArray(content) ? content : [];
}

/** The text of one message item, its `output_text` parts in order. */
function messageText(item: unknown): string {
  return partsOf(item)
    .filter((part) => itemType(part) === "output_text")
    .map((part) => (part as { text?: unknown }).text)
    .filter((text): text is string => typeof text === "string")
    .join("\n\n");
}

/** The text of an answer, the text of its messages in order. */
function textOf(response: CodexResponse): string {
  return outputOf(response)
    .filter((item) => itemType(item) === "message")
    .map(messageText)
    .filter((text) => text !== "")
    .join("\n\n");
}

/** Whether a message of the answer holds a refusal. */
function refusedIn(response: CodexResponse): boolean {
  return outputOf(response).some(
    (item) =>
      itemType(item) === "message" &&
      partsOf(item).some((part) => itemType(part) === "refusal"),
  );
}

/**
 * The function calls of an answer, each with the fields that are sent back,
 * or null when one of them lacks its provider's call ID (`call_id`), its
 * name, or its arguments as text, or has the `call_id` of another call of the
 * same answer: a call whose result cannot be paired with it alone is never
 * run, and neither is any other call of that answer.
 */
function functionCallsOf(response: CodexResponse): FunctionCall[] | null {
  const calls: FunctionCall[] = [];
  const providerCallIds = new Set<string>();
  for (const item of outputOf(response)) {
    if (itemType(item) !== "function_call") {
      continue;
    }
    const call = item as Partial<Record<keyof FunctionCall, unknown>>;
    if (
      typeof call.call_id !== "string" ||
      call.call_id === "" ||
      typeof call.name !== "string" ||
      typeof call.arguments !== "string" ||
      providerCallIds.has(call.call_id)
    ) {
      return null;
    }
    providerCallIds.add(call.call_id);
    calls.push({
      type: "function_call",
      call_id: call.call_id,
      name: call.name,
      arguments: call.arguments,
    });
  }
  return calls;
}

/**
 * The items of an answer as the next request's history holds them (see the
 * header): a reasoning item with its encrypted content and the fields that
 * its type requires, an assistant message as its text and `phase`, and a
 * function call as `functionCallsOf` gives it, all in the answer's order.
 * Nothing else of an answer is sent back. A reasoning item goes back only
 * when the item that follows it in the answer goes back too, so that no
 * reasoning is sent without the item it led to: one before a message
 * without text, or at the end of the answer, is left out.
 *
 * Not tried against the real API: this shape of the history. A reasoning
 * item keeps its `rs_` ID with its `encrypted_content`, while an assistant
 * message and a function call go back without IDs. If the API refuses it,
 * the first run that calls a tool fails on its second request as
 * `provider_request_invalid`; the fallback is to send the items as the SDK
 * returned them, or to send no IDs at all. Not tried either: whether every
 * model of the closed list takes `include: ["reasoning.encrypted_content"]`,
 * and `phase` on an input message. Codex runs are not called usable until a
 * manual run with a real key and a tool call has passed.
 */
function historyItemsOf(
  response: CodexResponse,
  calls: readonly FunctionCall[],
): InputItem[] {
  // Each output item as it goes back, or null when it does not.
  const items: (InputItem | null)[] = [];
  let call = 0;
  for (const item of outputOf(response)) {
    items.push(null);
    switch (itemType(item)) {
      case "reasoning": {
        const reasoning = item as Partial<
          Record<keyof OpenAI.Responses.ResponseReasoningItem, unknown>
        >;
        if (
          typeof reasoning.id === "string" &&
          typeof reasoning.encrypted_content === "string" &&
          reasoning.encrypted_content !== ""
        ) {
          items[items.length - 1] = {
            type: "reasoning",
            id: reasoning.id,
            summary: Array.isArray(reasoning.summary)
              ? (reasoning.summary as OpenAI.Responses.ResponseReasoningItem["summary"])
              : [],
            encrypted_content: reasoning.encrypted_content,
          };
        }
        break;
      }
      case "message": {
        const text = messageText(item);
        if (text !== "") {
          const phase = (item as { phase?: unknown }).phase;
          items[items.length - 1] = {
            type: "message",
            role: "assistant",
            content: text,
            ...(phase === "commentary" || phase === "final_answer"
              ? { phase }
              : {}),
          };
        }
        break;
      }
      case "function_call": {
        const next = calls[call];
        call += 1;
        if (next !== undefined) {
          items[items.length - 1] = next;
        }
        break;
      }
      default:
        break;
    }
  }
  // From the end, so that a reasoning item before another one that is left
  // out is left out too.
  let nextKept = false;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (items[index]?.type === "reasoning" && !nextKept) {
      items[index] = null;
    }
    nextKept = items[index] !== null;
  }
  return items.filter((item): item is InputItem => item !== null);
}

/** `items` without their reasoning items. */
function withoutReasoning(items: readonly InputItem[]): InputItem[] {
  return items.filter((item) => item.type !== "reasoning");
}

/** The outputs of the function calls of a response that asks a person. */
function askingOutputs(
  results: readonly AskingReplyResult<FunctionCall>[],
): FunctionCallOutput[] {
  return results.map(({ call, text }) => ({
    type: "function_call_output",
    call_id: call.call_id,
    output: text,
  }));
}

/** A function call's arguments as its input is parsed on this device. */
function argumentsOf(call: FunctionCall): unknown {
  try {
    return JSON.parse(call.arguments) as unknown;
  } catch {
    // Text that is not JSON goes as it is and is refused as `invalid_input`.
    // The dispatcher records that; a question leaves no record.
    return call.arguments;
  }
}

/** The input tokens of one answer as OpenAI reports them, cached included. */
function inputTokensOf(usage: OpenAI.Responses.ResponseUsage): number {
  return tokenCount(usage.input_tokens);
}

/** Whether `value` is a count of tokens that can be read as reported. */
function isReportedCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * The usage of an answer, or null when it has none, or when its
 * `input_tokens` or its `output_tokens` is not a finite number of at least
 * 0: a report that cannot be read counts as no report, never as 0 tokens.
 */
function usageOf(
  response: CodexResponse,
): OpenAI.Responses.ResponseUsage | null {
  const usage = response.usage as unknown;
  if (typeof usage !== "object" || usage === null) {
    return null;
  }
  const { input_tokens: input, output_tokens: output } = usage as {
    input_tokens?: unknown;
    output_tokens?: unknown;
  };
  return isReportedCount(input) && isReportedCount(output)
    ? (usage as OpenAI.Responses.ResponseUsage)
    : null;
}

/** Reads the credential defensively. */
async function readCredential(
  source: CodexCredentialSource,
  providerConnectionId: ProviderConnectionId,
  signal: AbortSignal,
): Promise<{ apiKey: string; model: string }> {
  let answer: unknown;
  try {
    answer = await untilAborted(source(providerConnectionId), signal);
  } catch {
    return fail(signal.aborted ? "aborted" : "credential_unavailable");
  }
  if (typeof answer !== "object" || answer === null) {
    return fail("credential_unavailable");
  }
  const value = answer as {
    ok?: unknown;
    reason?: unknown;
    apiKey?: unknown;
    model?: unknown;
  };
  if (value.ok !== true) {
    const reason = CODEX_CREDENTIAL_SOURCE_FAILURES.find(
      (item) => item === value.reason,
    );
    return fail(reason ?? "credential_unavailable");
  }
  if (typeof value.apiKey !== "string" || value.apiKey === "") {
    return fail("credential_missing");
  }
  if (
    typeof value.model !== "string" ||
    !CODEX_MODEL_PATTERN.test(value.model)
  ) {
    return fail("model_missing");
  }
  return { apiKey: value.apiKey, model: value.model };
}

/** Creates the Codex executor. */
export function createCodexExecutor(
  options: CodexExecutorOptions,
): RunExecutor {
  const limits = options.limits ?? CODEX_RUN_LIMITS;

  async function run(execution: RunExecution): Promise<string> {
    const { signal } = execution;
    const stopIfAborted = () => {
      if (signal.aborted) {
        fail("aborted");
      }
    };
    if (execution.providerKind !== "codex") {
      return fail("executor_mismatch");
    }
    const providerConnectionId = execution.run.providerConnectionId;
    if (providerConnectionId === null) {
      return fail("no_provider_connection");
    }
    stopIfAborted();

    const built = await untilAborted(options.context.build(execution), signal);
    stopIfAborted();
    if (!built.ok) {
      return fail(built.reason);
    }
    const context = built.context;

    // The client and the model of the next requests, from the credential as
    // it is stored now. Only the client holds the key.
    const connect = async () => {
      const { apiKey, model } = await readCredential(
        options.credentials,
        providerConnectionId,
        signal,
      );
      stopIfAborted();
      try {
        const client = options.client(apiKey);
        return { client, model, mark: credentialMark(apiKey, model) };
      } catch {
        return fail("provider_failed");
      }
    };
    let connection: Awaited<ReturnType<typeof connect>> | null =
      await connect();
    let { model, mark } = connection;

    const repository = context.repository;
    // The tools of the request that is being built (`offeredTools`, or
    // `ask_person` alone without a repository), read by `paramsOf`, which
    // builds a request's body more than once while it is trimmed to fit.
    let offered: readonly AgentTool[] = repository.included
      ? ALWAYS_OFFERED
      : OFFERED_WITHOUT_REPOSITORY;
    // The first message: the file list (while it may be sent), then the
    // request, each its own part, so that the list can be left out.
    const listPart: OpenAI.Responses.ResponseInputText | null =
      repository.included
        ? { type: "input_text", text: fileListText(repository) }
        : null;
    const requestPart: OpenAI.Responses.ResponseInputText = {
      type: "input_text",
      text: requestText(context, listPart !== null),
    };
    let listSent = listPart !== null;
    const input: InputItem[] = [
      {
        type: "message",
        role: "user",
        content: listPart === null ? [requestPart] : [listPart, requestPart],
      },
    ];
    // The function call outputs of the history that hold content, which a
    // trimmed last request leaves out from the oldest on. A person's answer
    // is not among them: it stays, because it cannot be read again.
    const withContent = new Set<InputItem>();

    /**
     * Leaves every reasoning item out of the history, for good: once the file
     * list is gone, and once the key or the model is another one, to which
     * the encrypted content may not belong.
     */
    const leaveOutReasoning = () => {
      const kept = withoutReasoning(input);
      input.length = 0;
      input.push(...kept);
    };

    // The scale of the input estimate (`estimateCodexRequestTokens`): 1
    // until a request answered.
    let inputScale = 1;

    const paramsOf = (
      history: readonly InputItem[],
      last: boolean,
      tools = offered,
      modelId = model,
    ): CodexParams => ({
      model: modelId,
      instructions: agentSystemPrompt(tools),
      input: [...history],
      max_output_tokens: limits.maxOutputTokens,
      // OpenAI keeps no stored copy of the request or its response, which
      // rules out `previous_response_id`: every request sends the whole
      // history, its reasoning items with their encrypted content.
      store: false,
      include: ["reasoning.encrypted_content"],
      tools: tools.map(openAITool),
      ...(last ? { tool_choice: "none" as const } : {}),
    });

    /**
     * The last request within `budget` tokens, for a history that does not
     * fit as it is: without its reasoning items, and with its function call
     * outputs that hold content left out from the oldest on (each says
     * `OMITTED_TOOL_RESULT`) until it fits. Null when it does not fit even
     * without any of them.
     */
    const lastParamsWithin = (
      budget: number,
      history: readonly InputItem[] = input,
      tools = offered,
      modelId = model,
    ): CodexParams | null => {
      const trimmed = paramsOf(withoutReasoning(history), true, tools, modelId);
      const sent = trimmed.input as InputItem[];
      let bytes = jsonBytes(trimmed);
      const fits = () =>
        estimateRequestTokensOfBytes(
          bytes,
          tokenCount(trimmed.max_output_tokens),
          inputScale,
        ) <= budget;
      for (const [index, item] of sent.entries()) {
        if (fits()) {
          break;
        }
        // A refusal is a fixed code, so only a result with content is left
        // out.
        if (item.type !== "function_call_output" || !withContent.has(item)) {
          continue;
        }
        const omitted: FunctionCallOutput = {
          type: "function_call_output",
          call_id: item.call_id ?? "",
          output: OMITTED_TOOL_RESULT,
        };
        bytes += jsonBytes(omitted) - jsonBytes(item);
        sent[index] = omitted;
      }
      return fits() ? trimmed : null;
    };

    let tokens = 0;
    let toolCalls = 0;
    // Whether the history holds a tool result with repository content: every
    // result of the dispatcher that is not a refusal counts, as for the Claude
    // executor.
    let holdsReadContent = false;
    for (let request = 1; ; request += 1) {
      stopIfAborted();
      // After a question: the key and the model as they are stored now. The
      // reasoning so far may be bound to the ones before.
      if (connection === null) {
        connection = await connect();
        if (connection.mark !== mark) {
          ({ model, mark } = connection);
          leaveOutReasoning();
        }
      }
      if (tokens >= limits.maxRunTokens) {
        return fail("token_limit");
      }
      // `repo.read` again before a request whose history holds repository
      // content (#365), with the Claude executor's answer to a denial: the
      // run ends when the history holds a tool result with content;
      // otherwise the list is left out of this request and every later one,
      // with every reasoning item of the history, and the run goes on.
      if (
        (listSent || holdsReadContent) &&
        !recheckRepositoryRead(execution, repository)
      ) {
        if (holdsReadContent) {
          return fail("repository_revoked");
        }
        listSent = false;
        input[0] = {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: requestText(context, false) }],
        };
        leaveOutReasoning();
      }
      stopIfAborted();

      // Which tools this request offers (the Project Manager's decision of
      // 2026-12-15 on #36), decided again for every request.
      if (repository.included) {
        offered = offeredTools(execution, repository.repositoryId);
      }
      stopIfAborted();

      const left = limits.maxRunTokens - tokens;
      let last = request >= limits.maxRequests;
      let params = paramsOf(input, last);
      if (estimateCodexRequestTokens(params, inputScale) > left) {
        last = true;
        const within = lastParamsWithin(left);
        if (within === null) {
          return fail("token_limit");
        }
        params = within;
      }

      // The executor's own check, which no tool call makes: no call ID.
      const check = execution.check(
        providerUseRequest(execution, providerConnectionId),
        undefined,
      );
      if (!check.allowed) {
        return fail(signal.aborted ? "aborted" : "provider_use_refused");
      }
      if (!checkedProviderUse(check.request, execution, providerConnectionId)) {
        check.end();
        return fail("provider_use_refused");
      }
      let answer: CodexResponse;
      try {
        answer = await connection.client.create(params, { signal });
      } catch (error) {
        return fail(codexFailureOf(error, signal));
      } finally {
        check.end();
      }
      stopIfAborted();
      const usage = usageOf(answer);
      // No usage, or one whose counts cannot be read: the whole estimate.
      if (usage === null) {
        tokens += estimateCodexRequestTokens(params, inputScale);
      } else {
        tokens += inputTokensOf(usage) + tokenCount(usage.output_tokens);
        inputScale = Math.max(
          inputScale,
          inputTokensOf(usage) / estimateInputTokensOfBytes(jsonBytes(params)),
        );
      }

      const calls = functionCallsOf(answer);
      const known =
        calls !== null &&
        outputOf(answer).every((item) =>
          KNOWN_OUTPUT_TYPES.has(itemType(item) ?? ""),
        );
      const failure = codexResponseFailureOf(answer);
      if (failure !== null) {
        // The one response that did not complete and is still an answer:
        // cut at `max_output_tokens` with text, as the Claude executor posts
        // an answer cut at `max_tokens`.
        // Without text it fails with `output_limit`, the Claude executor's
        // code for an answer cut at `max_tokens` without text. A cut response
        // with a function call, a refusal, or an unknown item keeps the code
        // of `codexResponseFailureOf`.
        const text = textOf(answer);
        if (
          answer.status === "incomplete" &&
          answer.incomplete_details?.reason === "max_output_tokens" &&
          calls?.length === 0 &&
          known &&
          !refusedIn(answer)
        ) {
          return text === "" ? fail("output_limit") : text;
        }
        return fail(failure);
      }
      if (calls === null || !known) {
        return fail("provider_answer_invalid");
      }
      if (refusedIn(answer)) {
        return fail("provider_refused");
      }
      if (calls.length === 0) {
        return textOf(answer);
      }
      const asks = asksPerson(calls);
      if (!asks && !repository.included) {
        // No tool of a repository was offered, so no call of one may reach
        // the dispatcher, which would check only the grant.
        return fail("provider_answer_invalid");
      }
      if (last) {
        return fail("turn_limit");
      }

      input.push(...historyItemsOf(answer, calls));
      if (asks) {
        // Nobody is asked while `repo.read` or the token limit would end the
        // run before its next request, with the Claude executor's checks: the
        // last request is measured with the most that the wait can bring,
        // unless no tool call is left and the question is refused.
        const callLeft = toolCalls < limits.maxToolCalls;
        if (holdsReadContent && !recheckRepositoryRead(execution, repository)) {
          return fail("repository_revoked");
        }
        if (
          callLeft &&
          lastParamsWithin(
            limits.maxRunTokens - tokens,
            [...input, ...askingOutputs(longestResultsOfAskingReply(calls))],
            repository.included ? MOST_OFFERED : offered,
            LONGEST_MODEL_ID,
          ) === null
        ) {
          return fail("token_limit");
        }
        // The wait for the answer, up to a day. The request above settled and
        // its `provider.use` ended, so nothing is held or sent and no timer
        // runs until the results are here. The client is dropped, and the key
        // with it.
        connection = null;
        const results = await resultsOfAskingReply(
          execution,
          calls,
          argumentsOf,
          callLeft,
        );
        stopIfAborted();
        toolCalls += 1;
        input.push(...askingOutputs(results));
        continue;
      }
      // The content of the results goes back with at most
      // `maxToolResultBytesPerTurn` bytes, as for the Claude executor.
      let resultBytes = 0;
      let outputFull = false;
      for (const [index, call] of calls.entries()) {
        stopIfAborted();
        if (
          index >= limits.maxToolCallsPerRequest ||
          toolCalls >= limits.maxToolCalls
        ) {
          input.push(refusedToolResult(call.call_id, "tool_call_limit"));
          continue;
        }
        if (outputFull) {
          input.push(refusedToolResult(call.call_id, "tool_output_limit"));
          continue;
        }
        toolCalls += 1;
        const called = await options.dispatcher.call(
          execution,
          call.name,
          argumentsOf(call),
        );
        stopIfAborted();
        const result = toolResultOf(call.call_id, called);
        if (called.ok) {
          const bytes = Buffer.byteLength(String(result.output), "utf8");
          if (resultBytes + bytes > limits.maxToolResultBytesPerTurn) {
            outputFull = true;
            input.push(refusedToolResult(call.call_id, "tool_output_limit"));
            continue;
          }
          resultBytes += bytes;
          holdsReadContent = true;
          withContent.add(result);
        }
        input.push(result);
      }
    }
  }

  return Object.freeze({
    start: async (execution: RunExecution): Promise<RunExecutionOutcome> => {
      try {
        const text = await run(execution);
        if (execution.signal.aborted) {
          return { outcome: "failed", reason: "aborted" };
        }
        const body = chatAnswerBody(text);
        if (body === null) {
          return { outcome: "failed", reason: "answer_empty" };
        }
        const posted = await untilAborted(
          options.postAnswer({
            projectId: execution.projectId,
            runId: execution.run.runId,
            agentId: execution.run.agentId,
            body,
            signal: execution.signal,
          }),
          execution.signal,
        );
        if (execution.signal.aborted) {
          return { outcome: "failed", reason: "aborted" };
        }
        return posted.ok
          ? COMPLETED
          : { outcome: "failed", reason: posted.reason };
      } catch (error) {
        return {
          outcome: "failed",
          reason:
            error instanceof RunFailure
              ? error.reason
              : execution.signal.aborted
                ? "aborted"
                : "executor_failed",
        };
      }
    },
  });
}
