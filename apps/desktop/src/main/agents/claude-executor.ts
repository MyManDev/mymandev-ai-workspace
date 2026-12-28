// The executor of a run whose provider connection is a Claude connection
// (#30, first scope of the Project Manager's decisions of 2026-11-26): the
// `RunExecutor` that the host run supervisor starts once the server
// acknowledged `queued -> running`, after the check of `provider.use` (D13).
//
// 1. Context. It builds the run's context (#34, `run-context.ts`) as its
//    first step, before any provider call: the run's input message, and the
//    repository's file list only when the run's agent holds `repo.read` on
//    the run's repository. A build that fails fails the run with its code.
// 2. Credential. It asks the injected `ClaudeCredentialSource` for the API
//    key and the model of the run's provider connection. There is no
//    default model: the model comes with the credential (decision 2 of
//    2026-11-26). It asks again after every question to the owner (below),
//    because the wait can last a day: the next requests go with the key and
//    the model that are stored then, or the run fails with the source's
//    reason. When either changed, the thinking blocks of the earlier answers
//    are left out, because they may be bound to the old one. Neither the key
//    nor its client is held across the wait, only a digest of the key and
//    the model to see the change (`credentialMark`). The key reaches only the
//    SDK's clients of this run (`claude-client.ts`); it is never put in an
//    outcome, a record, a message, a log, or an error.
// 3. The loop. Each request to Claude is an action of the run: it is
//    checked with `provider.use` for the run's agent on the run's provider
//    connection immediately before it is sent, and the allowed action is
//    held until the request settled, so that a change of the grants
//    re-checks it and aborts the run. Before every request whose history
//    holds repository content, the file list or a tool result with content,
//    `repo.read` is checked again (`recheckRepositoryRead`, the contract of
//    #365). On a denial while the history holds a tool result with content,
//    the run fails at once with `repository_revoked` and nothing is sent
//    again (the Project Manager's decision of 2026-11-27); otherwise the
//    list is left out of that request and of every later one, and the run
//    goes on. When the context holds the list, Claude gets the tools of
//    `repo.read` (the two read tools of #360, `git_status`, and
//    `git_diff`), and, for each of `repo.write`, `git.commit`, and
//    `git.push` that the enforcement point's offering allows for this
//    request, the tools of that capability as well, and `run_command`
//    whatever the grants say (the Project Manager's
//    decision of 2026-12-15 on #36: a tool is offered only while its
//    capability is granted, so the prompt says what is true and no turn is
//    spent on a tool that may not be used; an offering decides as a check
//    decides and records nothing). The system prompt of a request names the
//    tools of that request and the rules of the tools it holds
//    (`agentSystemPrompt`). Claude binds the thinking of an answer to the
//    system prompt and the tools of its request, and the API may refuse a
//    request (`400`) that sends it back with others. So a request that
//    offers something else than the last one goes without the thinking
//    blocks of every earlier answer. The shell tool `run_command` goes with
//    the file list instead, for every request of a run with a repository,
//    because no adapter may ask whether to offer `terminal.execute`: the
//    enforcement point's offering refuses that capability outright
//    (decision of 2026-12-16), since a shell tool is asked for together with
//    its start and the start's own check is what records it (`SHELL_TOOLS`).
//    The tools themselves, the rule of which of them a request offers, and
//    the system prompt are the agent's own and not this provider's: they
//    live in `agent-tools.ts`, which every provider adapter shares (#31),
//    and this executor maps a tool to `Anthropic.Tool` where it builds the
//    request (`anthropicTool`).
//    Every tool call goes through the tool dispatcher, which checks the
//    tool's own capability again and records the call.
//    One tool is the executor's own: with `ask_person`, the agent asks its
//    owner a question and goes on with the answer (#42, part C). It needs no
//    capability, so every request of every run offers it, and it is the only
//    tool of a run whose context holds no repository. A reply that calls it
//    runs no other call (`ask-person.ts`). The wait can last a day, and
//    nothing of the run is held or sent across it; every check above is made
//    again before the next request. Nobody is asked while the history holds
//    a tool result with content and `repo.read` is denied: the run then ends
//    with `repository_revoked`. An answer is no repository content: it never
//    ends the run with that code, and it stays in the history when results
//    are left out of the last request.
// 4. Limits (`CLAUDE_RUN_LIMITS`): at most `maxRequests` requests, at most
//    `maxOutputTokens` output tokens in each, and at most `maxRunTokens`
//    input and output tokens over the run. Before each request, its input
//    is estimated from the size of its body (`estimateRequestTokens`),
//    scaled up by the furthest that the reported input tokens of a request
//    of the run so far passed its own estimate, so that text which counts
//    more tokens than its bytes suggest is not undercounted again on every
//    turn; a
//    request whose estimate and `max_tokens` exceed what is left of the run
//    is replaced by the last request, with the oldest tool results left out
//    as needed, or the run fails with `token_limit` before anything is
//    sent. At most `maxToolCallsPerRequest` tool calls of one answer and
//    `maxToolCalls` over the run are run, and the results of one answer go
//    back with at most `maxToolResultBytesPerTurn` bytes of content; every
//    other call is answered as refused. A question counts as one tool call,
//    and the server alone counts the questions of a run. Nobody is asked
//    unless the last request would still fit with the longest answer and with
//    every tool that may be granted during the wait; otherwise the run fails
//    with `token_limit`. The last request allows no tool (`tool_choice:
//    none`), so that Claude answers with what it has.
//    Every request resends the whole history, so a run asks Claude to cache
//    it (Project Manager decision of 2026-12-28, #450): the tools and the
//    system prompt in every request, and in a run with a repository the
//    messages as well, up to their end, except in the last request, which
//    no other request reads. The cache changes what a token costs, not how
//    many tokens count toward the limit above.
// 5. The answer. The text of Claude's final answer becomes the body of a
//    chat message (`chatAnswerBody`), posted as the agent's message with the
//    injected `RunAnswerPoster` while the run is still `running`; the run is
//    `completed` only once the answer was posted.
//
// Every failure is a code that fits `RUN_EXECUTOR_REASON_PATTERN`: the
// failures of the context (`RUN_CONTEXT_FAILURES`), of the credential
// (`CLAUDE_CREDENTIAL_SOURCE_FAILURES`), of a request (`CLAUDE_FAILURES`), of the
// answer (`RUN_ANSWER_POST_FAILURES`), and `CLAUDE_RUN_FAILURES`. On an
// abort of the run's signal, the request in flight is aborted through the
// SDK, no tool and no request starts, no post starts, and the executor
// settles at once with `aborted`, which the supervisor ignores. A post that
// was already sent may still be stored by the server.
//
// Defaults until the Project Manager decides (#450): the limits' values, the
// estimate of a request's tokens and its scale from the reported input of
// the run's requests so far, the tool results that count as content, the
// system prompt's text, the shape of the first message, requests that are
// not streamed, no `thinking`, `effort`, or sampling parameter (the model
// is the person's choice, and those differ between models), the
// tools of the repository offered only when the context holds the file list,
// one check of each of `repo.write`, `git.commit`, and `git.push` per
// request, the thinking blocks left out of the history once the list is left
// out, a request offers something else than the last one, or the last request
// is trimmed, the failure codes, and posting the answer before `running ->
// completed`. The question to the owner has its own (`ask-person.ts`). The
// shell tool is declared for every request of a run with a
// repository, which is not a default but what the decision of 2026-12-16
// leaves (`SHELL_TOOLS`).
import type Anthropic from "@anthropic-ai/sdk";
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
  type AgentToolInputSchema,
} from "./agent-tools.ts";
import {
  asksPerson,
  longestResultsOfAskingReply,
  resultsOfAskingReply,
  type AskingReplyResult,
} from "./ask-person.ts";
import { claudeFailureOf, type ClaudeClientFactory } from "./claude-client.ts";
import { chatAnswerBody, type RunAnswerPoster } from "./run-answer.ts";
import {
  recheckRepositoryRead,
  type RunContextBuilder,
} from "./run-context.ts";
import type {
  RunExecution,
  RunExecutionOutcome,
  RunExecutor,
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

/**
 * Why the credential of a connection is not usable, a closed list. The
 * first seven are the reasons of the key store's credential loader (the
 * second slice of #30), which the executor passes on as the run's reason:
 *
 * - `invalid_connection`: the connection ID is not a lowercase UUIDv7.
 * - `not_signed_in`: no signed-in device, so no key can be opened.
 * - `not_listed`: the connection is not a known connection of this device.
 * - `not_claude`: the connection is not a Claude connection.
 * - `credential_missing`: no usable API key is stored for the connection;
 *   the executor also gives it for an empty key.
 * - `model_missing`: no model of the closed list is stored with the key;
 *   the executor also gives it for a model outside `CLAUDE_MODEL_PATTERN`.
 * - `unreadable`: the key could not be read now.
 * - `credential_unavailable`: the source rejected, or answered something
 *   that is not a credential or a reason of this list; the loader also gives
 *   it when the list of this device's connections was not read in time.
 */
export const CLAUDE_CREDENTIAL_SOURCE_FAILURES = Object.freeze([
  "invalid_connection",
  "not_signed_in",
  "not_listed",
  "not_claude",
  "credential_missing",
  "model_missing",
  "unreadable",
  "credential_unavailable",
] as const);
export type ClaudeCredentialSourceFailure =
  (typeof CLAUDE_CREDENTIAL_SOURCE_FAILURES)[number];

/**
 * The API key and the model of a Claude connection, or why there is none.
 * The reason is any string, so that a loader whose closed list of reasons
 * grows still fits as it is; a reason outside
 * `CLAUDE_CREDENTIAL_SOURCE_FAILURES` fails the run with
 * `credential_unavailable`.
 */
export type ClaudeCredential =
  | { readonly ok: true; readonly apiKey: string; readonly model: string }
  | { readonly ok: false; readonly reason: string };

/**
 * The credential of a provider connection of this device: the contract
 * with the key store (#357), which keeps the model next to the key (the
 * second slice of #30). It reads the key on demand, for the main process
 * only; nothing caches it. The loader of that slice,
 * `createClaudeCredentialLoader`, fits it as it is: it takes the connection
 * ID as a string and answers `{ ok: true, apiKey, model }` or `{ ok: false,
 * reason }` with one of its closed list of reasons. A source that rejects
 * fails the run with `credential_unavailable`.
 */
export type ClaudeCredentialSource = (
  providerConnectionId: ProviderConnectionId,
) => Promise<ClaudeCredential>;

/**
 * The form of a model ID that the executor sends: 1 to 128 letters,
 * digits, and `.`, `_`, `:`, `@`, `/`, or `-`, starting with a letter or a
 * digit. The provider decides whether the model exists
 * (`provider_model_unavailable`).
 */
export const CLAUDE_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/;

/** The limits of one run. */
export interface ClaudeRunLimits {
  /** Requests to Claude in one run. At least 1. */
  readonly maxRequests: number;
  /** `max_tokens` of each request. */
  readonly maxOutputTokens: number;
  /**
   * Input and output tokens over the run, as Claude reports them, cache
   * reads and writes included. No request starts once they are reached.
   */
  readonly maxRunTokens: number;
  /** Tool calls of one answer that are run. */
  readonly maxToolCallsPerRequest: number;
  /** Tool calls of the run that are run. */
  readonly maxToolCalls: number;
  /**
   * Bytes (UTF-8) of the content of the tool results of one answer that go
   * back to Claude; a refusal's fixed code does not count.
   */
  readonly maxToolResultBytesPerTurn: number;
}

/**
 * The limits (Project Manager decision of 2026-12-28, #450): 30 requests,
 * 16,000 output tokens each (the size that a request that is not streamed
 * finishes well within the SDK's timeout), 400,000 tokens over the run,
 * 10 tool calls of one answer and 100 over the run, and 256 KiB of tool
 * results of one answer (two whole files of the read tools' 128 KiB). The
 * tokens bound what a run costs; the requests and the calls leave room to
 * read, change, test, correct, and commit in one run.
 */
export const CLAUDE_RUN_LIMITS: ClaudeRunLimits = Object.freeze({
  maxRequests: 30,
  maxOutputTokens: 16_000,
  maxRunTokens: 400_000,
  maxToolCallsPerRequest: 10,
  maxToolCalls: 100,
  maxToolResultBytesPerTurn: 256 * 1024,
});

/**
 * The bytes of a request's JSON body that the estimate counts as one input
 * token (default until the Project Manager decides, #450): a conservative upper
 * bound, as the security review asked. Claude's tokenizers give about 3 to
 * 4 bytes of English or code per token, the tokenizer of the newer models
 * (Claude Opus 4.7 and later, every model of the closed list) up to a third
 * more tokens for the same text, and the body's JSON makes the text longer,
 * not shorter: a tool result is JSON text inside JSON, so each of its quotes
 * and line breaks is escaped twice. Text that is mostly rare characters
 * could still count more tokens than its bytes divided by 3; the run's
 * tally then corrects with the counts that Claude reports, and the estimate
 * of every later request is scaled by the furthest that the reported input
 * of a request so far passed its estimate (`estimateRequestTokens`). The SDK's
 * `countTokens` is not used: it is another request to the provider that
 * sends the same repository content, so it would need its own checks of
 * `provider.use` and `repo.read`, and it adds a round trip and its own rate
 * limit to every turn.
 */
export const CLAUDE_ESTIMATE_BYTES_PER_TOKEN = 3;

/**
 * Tokens added to each estimate for what the API adds to a request, such as
 * the system prompt of tool use (a few hundred tokens), with room to spare
 * (default until the Project Manager decides, #450).
 */
export const CLAUDE_ESTIMATE_OVERHEAD_TOKENS = 1_000;

/**
 * The most tokens that a request may cost, as the executor estimates them
 * before sending it: its input, from the UTF-8 size of its JSON body
 * (`CLAUDE_ESTIMATE_BYTES_PER_TOKEN`, `CLAUDE_ESTIMATE_OVERHEAD_TOKENS`),
 * multiplied by `inputScale` and rounded up, and its `max_tokens`.
 *
 * `inputScale` is the executor's correction for text that counts more
 * tokens than its bytes divided by 3, such as CJK text, emoji, or long hex
 * strings: the highest ratio of a request of the run so far, each ratio
 * being the input tokens that Claude reported for the request, cache reads
 * and writes included, divided by that request's estimated input
 * (`max(1, reported / estimated)`). The highest one is kept, so that a
 * request whose new text is plain ASCII does not lower the scale of a
 * history that still holds the denser text. A scale below 1, or one that is
 * not a finite number, counts as 1, so the estimate never gets smaller than
 * the bytes give.
 */
export function estimateRequestTokens(
  params: Anthropic.MessageCreateParamsNonStreaming,
  inputScale = 1,
): number {
  return estimateRequestTokensOfBytes(
    jsonBytes(params),
    params.max_tokens,
    inputScale,
  );
}

/** The estimated input tokens of a body of `bytes` bytes, before scaling. */
function estimateInputTokensOfBytes(bytes: number): number {
  return (
    Math.ceil(bytes / CLAUDE_ESTIMATE_BYTES_PER_TOKEN) +
    CLAUDE_ESTIMATE_OVERHEAD_TOKENS
  );
}

/** `estimateRequestTokens` of a body of `bytes` bytes. */
function estimateRequestTokensOfBytes(
  bytes: number,
  maxTokens: number,
  inputScale: number,
): number {
  const scale = Number.isFinite(inputScale) && inputScale > 1 ? inputScale : 1;
  return Math.ceil(estimateInputTokensOfBytes(bytes) * scale) + maxTokens;
}

/**
 * The ratio of one request: the input tokens that Claude reported for it
 * divided by the estimate of its input, at least 1. The scale of the next
 * request's estimate is the highest ratio of the run so far (see
 * `estimateRequestTokens`).
 */
function inputScaleOf(message: Anthropic.Message, bytes: number): number {
  const reported = inputTokensOf(message);
  const estimated = estimateInputTokensOfBytes(bytes);
  return Math.max(1, reported / estimated);
}

/**
 * The executor's own failures, a closed list:
 *
 * - `executor_mismatch`: the run's provider kind is not `claude`.
 * - `no_provider_connection`: the run has no provider connection.
 * - `provider_use_refused`: the check of `provider.use` before a request
 *   denied it, or allowed another request. The enforcement point records
 *   the denial.
 * - `repository_revoked`: a recheck of `repo.read` denied it while the
 *   history held a tool result with repository content, which is never
 *   sent again.
 * - `turn_limit`: Claude still called a tool on the last request.
 * - `token_limit`: the run reached `maxRunTokens`, or the last request
 *   would exceed what is left of it even without the tool results, before
 *   its answer.
 * - `output_limit`: an answer stopped at `max_tokens` with no text, or in
 *   the middle of a tool call, which is never run.
 * - `provider_refused`: Claude declined the request (`refusal`).
 * - `provider_answer_invalid`: an answer of a kind that the executor does
 *   not expect, for example `pause_turn`, which no server tool of this
 *   executor asks for, or a call of a repository's tool in a run whose
 *   context holds no repository.
 * - `answer_empty`: the final answer holds no text that a chat message can
 *   hold.
 * - `executor_failed`: anything else; the supervisor sends the same code.
 */
export const CLAUDE_RUN_FAILURES = Object.freeze([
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

export interface ClaudeExecutorOptions {
  /** The builder of the run's context (#34). */
  readonly context: RunContextBuilder;
  /** The tool dispatcher (#36), created with the enforcement point's recorder. */
  readonly dispatcher: ToolDispatcher;
  /** The API key and the model of a connection (second slice of #30). */
  readonly credentials: ClaudeCredentialSource;
  /** Builds the client of a run with its key (`createAnthropicClientFactory`). */
  readonly client: ClaudeClientFactory;
  /** Posts the final answer as the agent's chat message (`createRunAnswerPoster`). */
  readonly postAnswer: RunAnswerPoster;
  /** The limits; `CLAUDE_RUN_LIMITS` without them. */
  readonly limits?: ClaudeRunLimits;
}

const COMPLETED: RunExecutionOutcome = Object.freeze({ outcome: "completed" });

/**
 * The tool result of a dispatcher's answer, as the Anthropic wire takes it:
 * the block around the answer's own JSON text (`toolAnswerText`).
 */
function toolResultOf(
  id: string,
  answer: ToolCallAnswer,
): Anthropic.ToolResultBlockParam {
  if (answer.ok) {
    return {
      type: "tool_result",
      tool_use_id: id,
      content: toolAnswerText(answer),
    };
  }
  return {
    type: "tool_result",
    tool_use_id: id,
    is_error: true,
    content: toolAnswerText(answer),
  };
}

/** The executor's own refusals of a tool call. */
type ExecutorToolRefusal = "tool_call_limit" | "tool_output_limit";

function refusedToolResult(
  id: string,
  code: ExecutorToolRefusal,
): Anthropic.ToolResultBlockParam {
  return {
    type: "tool_result",
    tool_use_id: id,
    is_error: true,
    content: toolRefusalText(code),
  };
}

/**
 * One tool of the run as the Anthropic wire takes it (`AgentTool`). The two
 * shapes differ in one field alone: the SDK's `required` is a mutable array,
 * where the neutral schema's is `readonly`. So that field alone is cast, as
 * `tool()` casts it one level down, and the compiler still checks the name,
 * the description, and the rest of the schema against the SDK's own type. The
 * frozen schema is passed as it is and never copied, so the request's body
 * stays the same bytes.
 */
function anthropicTool(offered: AgentTool): Anthropic.Tool {
  return Object.freeze({
    name: offered.name,
    description: offered.description,
    input_schema: offered.inputSchema as AgentToolInputSchema & {
      required: string[];
    },
  });
}

/**
 * Asks Claude to keep what stands before it for at least five minutes,
 * counted from the start of the last request that wrote or read it. Writing
 * costs a quarter more than plain input, and reading a tenth of it or less,
 * so it pays from the second request on. Text that is too short for the model's cache is not kept, and
 * nothing fails for it.
 */
const PROMPT_CACHE: Anthropic.CacheControlEphemeral = Object.freeze({
  type: "ephemeral",
});

/** The input tokens of one answer, cache reads and writes included. */
function inputTokensOf(message: Anthropic.Message): number {
  const usage = message.usage;
  return (
    tokenCount(usage.input_tokens) +
    tokenCount(usage.cache_creation_input_tokens) +
    tokenCount(usage.cache_read_input_tokens)
  );
}

/** The tokens of one answer, as Claude reports them. */
function tokensOf(message: Anthropic.Message): number {
  return inputTokensOf(message) + tokenCount(message.usage.output_tokens);
}

/** The text of an answer, its text blocks in order. */
function textOf(message: Anthropic.Message): string {
  return message.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("\n\n");
}

/** `content` without its thinking blocks. */
function withoutThinking(
  content: Anthropic.MessageParam["content"],
): Anthropic.MessageParam["content"] {
  return typeof content === "string"
    ? content
    : content.filter(
        (block) =>
          block.type !== "thinking" && block.type !== "redacted_thinking",
      );
}

/** Reads the credential defensively. */
async function readCredential(
  source: ClaudeCredentialSource,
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
    const reason = CLAUDE_CREDENTIAL_SOURCE_FAILURES.find(
      (item) => item === value.reason,
    );
    return fail(reason ?? "credential_unavailable");
  }
  if (typeof value.apiKey !== "string" || value.apiKey === "") {
    return fail("credential_missing");
  }
  if (
    typeof value.model !== "string" ||
    !CLAUDE_MODEL_PATTERN.test(value.model)
  ) {
    return fail("model_missing");
  }
  return { apiKey: value.apiKey, model: value.model };
}

/** Creates the Claude executor. */
export function createClaudeExecutor(
  options: ClaudeExecutorOptions,
): RunExecutor {
  const limits = options.limits ?? CLAUDE_RUN_LIMITS;

  async function run(execution: RunExecution): Promise<string> {
    const { signal } = execution;
    const stopIfAborted = () => {
      if (signal.aborted) {
        fail("aborted");
      }
    };
    if (execution.providerKind !== "claude") {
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
    // The tools of the request that is being built: the tools of
    // `repo.read` and, for each further capability that a check allows for
    // that request, its tools as well (`offeredTools`, decided on
    // 2026-12-15), or `ask_person` alone without a repository. It is read
    // by `paramsOf`, which builds the body of a request more than once while
    // it is trimmed to fit.
    let offered: readonly AgentTool[] = repository.included
      ? ALWAYS_OFFERED
      : OFFERED_WITHOUT_REPOSITORY;
    // The first message: the file list (while it may be sent), then the
    // request. The list is its own block, so that it can be left out.
    const listBlock: Anthropic.TextBlockParam | null = repository.included
      ? { type: "text", text: fileListText(repository) }
      : null;
    const requestBlock: Anthropic.TextBlockParam = {
      type: "text",
      text: requestText(context, listBlock !== null),
    };
    let listSent = listBlock !== null;
    const messages: Anthropic.MessageParam[] = [
      {
        role: "user",
        content:
          listBlock === null ? [requestBlock] : [listBlock, requestBlock],
      },
    ];

    // The system prompt and the tools of the last request, as JSON text.
    let lastOffer: string | null = null;

    /**
     * Leaves every thinking block out of the history, for good. Each block
     * is bound to all that its request held before it: the system prompt,
     * the tools, and the earlier messages. Once one of them changed, the
     * API may refuse a request that still holds the block, while a history
     * without any thinking block is valid.
     */
    const leaveOutThinking = () => {
      for (const [index, message] of messages.entries()) {
        if (message.role === "assistant") {
          messages[index] = {
            role: "assistant",
            content: withoutThinking(message.content),
          };
        }
      }
    };

    // The scale of the input estimate, the highest ratio of the reported
    // input tokens of a request of the run so far (`estimateRequestTokens`):
    // 1 until a request answered.
    let inputScale = 1;

    const paramsOf = (
      history: readonly Anthropic.MessageParam[],
      last: boolean,
      tools = offered,
      modelId = model,
    ): Anthropic.MessageCreateParamsNonStreaming => ({
      model: modelId,
      max_tokens: limits.maxOutputTokens,
      // The mark also covers the tools, which stand before the system prompt.
      // It holds when the messages change or the last request allows no tool.
      system: [
        {
          type: "text",
          text: agentSystemPrompt(tools),
          cache_control: PROMPT_CACHE,
        },
      ],
      messages: [...history],
      tools: tools.map(anthropicTool),
      // Without a repository, the first answer is nearly always the final
      // one, so nothing would read its messages again.
      ...(last || !repository.included ? {} : { cache_control: PROMPT_CACHE }),
      ...(last ? { tool_choice: { type: "none" as const } } : {}),
    });

    // The IDs of the calls whose result is a person's answer.
    const personAnswers = new Set<string>();

    /** The message with the results of a reply that asks. */
    const askingResultsMessage = (
      results: readonly AskingReplyResult<Anthropic.ToolUseBlock>[],
    ): Anthropic.MessageParam => ({
      role: "user",
      content: results.map(
        ({ call, text, answered }): Anthropic.ToolResultBlockParam => {
          if (answered) {
            personAnswers.add(call.id);
          }
          return {
            type: "tool_result",
            tool_use_id: call.id,
            ...(answered ? {} : { is_error: true }),
            content: text,
          };
        },
      ),
    });

    /**
     * The last request within `budget` tokens, for a history that does not
     * fit as it is: without its thinking blocks, which are bound to the
     * history as it was, and with its tool results that hold content left
     * out from the oldest on (each says `OMITTED_TOOL_RESULT`) until it
     * fits. Null when it does not fit even without any of them.
     */
    const lastParamsWithin = (
      budget: number,
      sent: readonly Anthropic.MessageParam[] = messages,
      tools = offered,
      modelId = model,
    ): Anthropic.MessageCreateParamsNonStreaming | null => {
      const history: Anthropic.MessageParam[] = sent.map((message) =>
        message.role === "assistant"
          ? { role: "assistant", content: withoutThinking(message.content) }
          : {
              role: "user",
              content:
                typeof message.content === "string"
                  ? message.content
                  : [...message.content],
            },
      );
      const trimmed = paramsOf(history, true, tools, modelId);
      // The body's size, kept exact as results are left out: a block's JSON
      // text is the same inside the body's.
      let bytes = jsonBytes(trimmed);
      const fits = () =>
        estimateRequestTokensOfBytes(bytes, trimmed.max_tokens, inputScale) <=
        budget;
      for (const message of history) {
        if (fits()) {
          break;
        }
        if (message.role !== "user" || typeof message.content === "string") {
          continue;
        }
        const content = message.content;
        for (const [index, block] of content.entries()) {
          if (fits()) {
            break;
          }
          // A refusal is a fixed code, so only a result with content is
          // left out. A person's answer stays: it cannot be read again.
          if (
            block.type !== "tool_result" ||
            block.is_error === true ||
            personAnswers.has(block.tool_use_id)
          ) {
            continue;
          }
          const omitted: Anthropic.ToolResultBlockParam = {
            type: "tool_result",
            tool_use_id: block.tool_use_id,
            is_error: true,
            content: OMITTED_TOOL_RESULT,
          };
          bytes += jsonBytes(omitted) - jsonBytes(block);
          content[index] = omitted;
        }
      }
      return fits() ? trimmed : null;
    };

    let tokens = 0;
    let toolCalls = 0;
    // Whether the history holds a tool result with repository content, a
    // file's content, a folder's names, or a patch: every result of the
    // dispatcher that is not a refusal counts, also a write's or a commit's,
    // which holds no content of its own (the default of 2026-11-27, kept
    // because it fails closed). A refusal is a fixed code (`toolResultOf`).
    let holdsReadContent = false;
    for (let request = 1; ; request += 1) {
      stopIfAborted();
      // After a question: the key and the model as they are stored now. The
      // thinking so far may be bound to the ones before.
      if (connection === null) {
        connection = await connect();
        if (connection.mark !== mark) {
          ({ model, mark } = connection);
          leaveOutThinking();
        }
      }
      if (tokens >= limits.maxRunTokens) {
        return fail("token_limit");
      }
      // A request whose history holds repository content, the file list or
      // a tool result with content, goes only after `repo.read` was checked
      // again for it (#365). On a denial while the history holds a tool
      // result with content, the run ends at once and nothing is sent again
      // (the Project Manager's decision of 2026-11-27). Otherwise the list
      // is left out of this request and every later one, the request's
      // block says that the repository is no longer available, and every
      // thinking block of the history is left out, because each is bound to
      // the list (`leaveOutThinking`). The tools stay declared, because the
      // history holds their calls; the dispatcher refuses each new call on
      // its own check of `repo.read`, and a result with content that it
      // still gives after the grant came back is checked again before the
      // next request.
      if (
        (listSent || holdsReadContent) &&
        !recheckRepositoryRead(execution, repository)
      ) {
        if (holdsReadContent) {
          return fail("repository_revoked");
        }
        listSent = false;
        messages[0] = {
          role: "user",
          content: [{ type: "text", text: requestText(context, false) }],
        };
        leaveOutThinking();
      }
      stopIfAborted();

      // Which tools this request offers (the Project Manager's decision of
      // 2026-12-15 on #36): a tool is offered only while the capability it
      // needs is granted, so that the model is told what is true of this
      // request and spends no turn on a tool that it may not use. Each of
      // `repo.write`, `git.commit`, and `git.push` is asked once for the
      // request, through the enforcement point's offering, which decides as
      // a check decides and records nothing, so that a probe of what to
      // offer leaves no `denied` line of its own (decision of 2026-12-15);
      // a run whose context holds no repository asks for none. The checks
      // before a call are unchanged: the dispatcher checks the tool's own
      // capability again when the tool is called, that denial is recorded
      // as it always was, and the records of the calls are its own. It
      // holds for the three capabilities above and
      // not for `repo.read`: the four tools of `repo.read` stay declared
      // for the rest of a run whose recheck of it denied the capability,
      // because the history holds their calls, while the dispatcher refuses
      // every one of those calls on its own check (the recheck above). It
      // holds for `terminal.execute` least of all: `run_command` is declared
      // for every request of a run with a repository, because no offering of
      // that capability may be made at all (`SHELL_TOOLS`), and its check
      // before the call is what decides whether a command starts.
      if (repository.included) {
        offered = offeredTools(execution, repository.repositoryId);
      }
      stopIfAborted();

      let last = request >= limits.maxRequests;
      let params = paramsOf(messages, last);
      // The thinking of the earlier answers goes back only with the system
      // prompt and the tools that it was made with. They are compared as
      // the request holds them, and `tool_choice` is no part of them.
      const offer = JSON.stringify([params.system, params.tools]);
      if (offer !== lastOffer) {
        lastOffer = offer;
        leaveOutThinking();
        params = paramsOf(messages, last);
      }

      // The run's token limit is a cap: a request goes only when its
      // estimate fits what is left of the run. Otherwise the last request,
      // which allows no tool, goes instead, trimmed to fit
      // (`lastParamsWithin`), and when even that does not fit, the run fails
      // before anything is sent.
      const left = limits.maxRunTokens - tokens;
      if (estimateRequestTokens(params, inputScale) > left) {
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
      let answer: Anthropic.Message;
      try {
        answer = await connection.client.create(params, { signal });
      } catch (error) {
        return fail(claudeFailureOf(error, signal));
      } finally {
        check.end();
      }
      stopIfAborted();
      tokens += tokensOf(answer);
      inputScale = Math.max(
        inputScale,
        inputScaleOf(answer, jsonBytes(params)),
      );

      const toolUses = answer.content.filter(
        (block): block is Anthropic.ToolUseBlock => block.type === "tool_use",
      );
      switch (answer.stop_reason) {
        case "refusal":
          return fail("provider_refused");
        case "model_context_window_exceeded":
          return fail("provider_context_too_long");
        case "max_tokens":
          if (toolUses.length > 0) {
            return fail("output_limit");
          }
          return textOf(answer) === "" ? fail("output_limit") : textOf(answer);
        case "end_turn":
        case "stop_sequence":
          if (toolUses.length > 0) {
            return fail("provider_answer_invalid");
          }
          return textOf(answer);
        case "tool_use":
          break;
        default:
          return fail("provider_answer_invalid");
      }
      if (toolUses.length === 0) {
        return fail("provider_answer_invalid");
      }
      const asks = asksPerson(toolUses);
      if (!asks && !repository.included) {
        // No tool of a repository was offered, so no call of one may reach
        // the dispatcher, which would check only the grant.
        return fail("provider_answer_invalid");
      }
      if (last) {
        return fail("turn_limit");
      }

      messages.push({ role: "assistant", content: answer.content });
      if (asks) {
        // Nobody is asked while `repo.read` or the token limit would end the
        // run before its next request: `repo.read` is denied and the history
        // holds content, or not even the last request without the results that
        // hold content fits what is left of the run. That request is measured
        // with the most that the wait can bring: the longest answer, the
        // tools of every capability, and the longest model ID. A question
        // beyond the limit of tool calls gets no answer and needs no such
        // room: the check at the top of the loop measures its refusal.
        const callLeft = toolCalls < limits.maxToolCalls;
        if (holdsReadContent && !recheckRepositoryRead(execution, repository)) {
          return fail("repository_revoked");
        }
        const longest = askingResultsMessage(
          longestResultsOfAskingReply(toolUses),
        );
        if (
          callLeft &&
          lastParamsWithin(
            limits.maxRunTokens - tokens,
            [...messages, longest],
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
          toolUses,
          (use) => use.input,
          callLeft,
        );
        stopIfAborted();
        toolCalls += 1;
        messages.push(askingResultsMessage(results));
        continue;
      }
      // The content of the results goes back with at most
      // `maxToolResultBytesPerTurn` bytes: the first result that would pass
      // it is withheld, and it and every later call of this answer are
      // refused with `tool_output_limit`. The dispatcher's record of a
      // withheld call keeps what the tool answered.
      const results: Anthropic.ToolResultBlockParam[] = [];
      let resultBytes = 0;
      let outputFull = false;
      for (const [index, use] of toolUses.entries()) {
        stopIfAborted();
        if (
          index >= limits.maxToolCallsPerRequest ||
          toolCalls >= limits.maxToolCalls
        ) {
          results.push(refusedToolResult(use.id, "tool_call_limit"));
          continue;
        }
        if (outputFull) {
          results.push(refusedToolResult(use.id, "tool_output_limit"));
          continue;
        }
        toolCalls += 1;
        const called = await options.dispatcher.call(
          execution,
          use.name,
          use.input,
        );
        stopIfAborted();
        const result = toolResultOf(use.id, called);
        if (called.ok) {
          const bytes = Buffer.byteLength(String(result.content), "utf8");
          if (resultBytes + bytes > limits.maxToolResultBytesPerTurn) {
            outputFull = true;
            results.push(refusedToolResult(use.id, "tool_output_limit"));
            continue;
          }
          resultBytes += bytes;
          holdsReadContent = true;
        }
        results.push(result);
      }
      messages.push({ role: "user", content: results });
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
