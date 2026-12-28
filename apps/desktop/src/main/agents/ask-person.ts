// What becomes of a reply that calls `ask_person` (#42, part C; the Project
// Manager's decision of 2026-12-24 on #42, which accepted its scope draft):
// the check of the question, the wait for the owner's answer, and the text of
// every result. One copy, so that the Claude executor (`claude-executor.ts`)
// and the Codex executor (`codex-executor.ts`) take the same questions and say
// the same thing to the model. The tool's declaration is in `agent-tools.ts`.
//
// - The tool is the executors' own. A call of it never reaches the tool
//   dispatcher, needs no permission, and leaves no tool record. An answer
//   allows nothing: the calls after it are checked as every other call is.
// - A reply that asks runs nothing else, whatever becomes of its question: the
//   agent chose the other calls before it knew the answer. Its first
//   `ask_person` call is taken, and every other call, also a second
//   `ask_person`, is answered as `not_run`.
// - The question is held to the protocol's own schema, so the server never
//   refuses a text that this device let through.
// - The wait is the host run supervisor's (`RunExecution.ask`), and it can
//   last a day. Nothing of the executor runs across it: an executor comes here
//   once its request settled and its `provider.use` ended, and here is no
//   timer and no request.
// - Nobody is asked for a run that its limits or `repo.read` would end before
//   its next request. The executors check that before they come here, with
//   room for the longest answer (`longestResultsOfAskingReply`).
// - The model reads fixed sentences and the person's answer, never a text of
//   the server and never its own question again.
//
// Project Manager decision of 2026-12-28 (#450): the sentences below, the
// code `not_run`, taking the first of several questions, and the refusal of
// an input with another field stay as they are.
//
// Nothing here knows a wire: each executor puts the results in its own
// provider's blocks. This module must not import a provider SDK.
import {
  CreateDecisionRequestSchema,
  DECISION_CHOICES,
  LIMITS,
} from "@mymandev/protocol";
import * as z from "zod";
import { ASK_PERSON_TOOL_NAME, toolRefusalText } from "./agent-tools.ts";
import type { RunExecution } from "./run-executor.ts";
import type { RunQuestionRefusal } from "./run-questions.ts";
import { fail, untilAborted } from "./run-steps.ts";

/** The input of `ask_person`: the texts of a decision, and no other field. */
const AskPersonInputSchema = z.strictObject({
  question: CreateDecisionRequestSchema.shape.question,
  choices: CreateDecisionRequestSchema.shape.choices,
});

/** The rules of the input, as the model reads the ones that it broke. */
const INPUT_RULES = Object.freeze({
  fields:
    "The input holds question, a text, and optionally choices, a list of texts, and no other field.",
  questionLength: `A question has 1 to ${LIMITS.decisionQuestion} characters.`,
  questionCharacters:
    "A question is not blank and holds no invisible or control character, such as a carriage return, except line feeds and tabs.",
  choices: `A question has no choices, or ${DECISION_CHOICES.min} to ${DECISION_CHOICES.max} that differ from each other.`,
  choice: `A choice is a single line of 1 to ${LIMITS.decisionChoice} characters, not blank and without invisible or control characters.`,
});

/** What the model does without an answer; it ends every refused question. */
const GO_ON =
  "Do not ask again. Go on without an answer: decide it yourself where that is safe, or leave that part out and put the question into your final answer.";

/** Why no answer comes, for each reason of the supervisor. */
const REFUSALS: Readonly<Record<RunQuestionRefusal, string>> = Object.freeze({
  decision_limit:
    "The question was not stored: this run asked as many questions as a run may, or too many questions of the project wait for an answer.",
  conflict: "The question was not stored: this run cannot ask one now.",
  forbidden:
    "The question was not stored: the server does not allow this run to ask one.",
  not_found:
    "The question was not stored: the server did not find this run in the project.",
  // It may be stored all the same, so this one does not say that it is not.
  unavailable:
    "No answer to this question will reach you: it could not be sent, or the server did not confirm that it stored it.",
});

/** The result of one call of a reply that asks. */
export interface AskingReplyResult<Call> {
  readonly call: Call;
  /** The JSON text of the result. */
  readonly text: string;
  /** Whether the text holds the person's answer; it is a refusal otherwise. */
  readonly answered: boolean;
}

type CallResult = Pick<AskingReplyResult<unknown>, "text" | "answered">;

function refused(code: string, reason?: string): CallResult {
  return Object.freeze({
    text: toolRefusalText(code, reason),
    answered: false,
  });
}

/** The result of every other call of a reply that asks. */
const NOT_RUN = refused(
  "not_run",
  `This call did not run: of a reply that calls ${ASK_PERSON_TOOL_NAME}, only its first ${ASK_PERSON_TOOL_NAME} call is taken. Read the result of that one first, and make this call again only if it still fits.`,
);

function answered(body: string): CallResult {
  return Object.freeze({
    text: JSON.stringify({ answer: body }),
    answered: true,
  });
}

/**
 * The result that takes the most room in a request. There its JSON text is
 * JSON again, so a quotation mark takes 4 bytes, and no character of an answer
 * takes more. Every refusal is far shorter.
 */
const LONGEST_RESULT = answered('"'.repeat(LIMITS.decisionAnswer));

/** The rule of the input that `issue` says was broken. */
function brokenRule(issue: z.core.$ZodIssue): string {
  if (issue.code === "invalid_type" || issue.code === "unrecognized_keys") {
    return INPUT_RULES.fields;
  }
  if (issue.path[0] === "question") {
    return issue.code === "invalid_format"
      ? INPUT_RULES.questionCharacters
      : INPUT_RULES.questionLength;
  }
  return issue.path.length > 1 ? INPUT_RULES.choice : INPUT_RULES.choices;
}

/** Asks the question of `input` and waits for what becomes of it. */
async function ask(
  execution: RunExecution,
  input: unknown,
): Promise<CallResult> {
  const parsed = AskPersonInputSchema.safeParse(input);
  if (!parsed.success) {
    // Every broken rule at once, because each call costs the run a request.
    const rules = new Set(parsed.error.issues.map(brokenRule));
    return refused("invalid_input", [...rules].join(" "));
  }
  const { question, choices = [] } = parsed.data;
  const outcome = await untilAborted(
    execution.ask({ question, choices }),
    execution.signal,
  );
  switch (outcome.outcome) {
    case "answered":
      return answered(outcome.body);
    case "refused":
      return refused(outcome.reason, `${REFUSALS[outcome.reason]} ${GO_ON}`);
    case "ended":
      return fail("aborted");
  }
}

/** Whether a reply with these calls asks a person. */
export function asksPerson(
  calls: readonly { readonly name: string }[],
): boolean {
  return calls.some((call) => call.name === ASK_PERSON_TOOL_NAME);
}

/** The call of a reply that is taken as its question. */
function askingCallOf<Call extends { readonly name: string }>(
  calls: readonly Call[],
): Call | undefined {
  return calls.find((call) => call.name === ASK_PERSON_TOOL_NAME);
}

/** The results of `calls`, `result` being the one of the question. */
function resultsWith<Call extends { readonly name: string }>(
  calls: readonly Call[],
  result: CallResult,
): readonly AskingReplyResult<Call>[] {
  const asking = askingCallOf(calls);
  return calls.map((call) => ({
    call,
    ...(call === asking ? result : NOT_RUN),
  }));
}

/**
 * The results of the calls of a reply that asks (`asksPerson`), in the order
 * of the calls, once its question was answered or refused. `inputOf` reads
 * the input of the one call that is taken. Without `callLeft`, the run has no
 * tool call left, and the question is refused as every other call is then.
 * Fails with `aborted` as soon as the run ends.
 */
export async function resultsOfAskingReply<
  Call extends { readonly name: string },
>(
  execution: RunExecution,
  calls: readonly Call[],
  inputOf: (call: Call) => unknown,
  callLeft: boolean,
): Promise<readonly AskingReplyResult<Call>[]> {
  const asking = askingCallOf(calls);
  return resultsWith(
    calls,
    asking === undefined || !callLeft
      ? refused("tool_call_limit")
      : await ask(execution, inputOf(asking)),
  );
}

/**
 * Stand-ins for the results of `resultsOfAskingReply` that take as much room
 * in a request as those ever can. With them, an executor measures before the
 * question whether the run can still send its answer.
 */
export function longestResultsOfAskingReply<
  Call extends { readonly name: string },
>(calls: readonly Call[]): readonly AskingReplyResult<Call>[] {
  return resultsWith(calls, LONGEST_RESULT);
}
