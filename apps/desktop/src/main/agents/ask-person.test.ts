// The tests of what becomes of a reply that calls `ask_person`
// (`ask-person.ts`, #42), on its own surface: which questions reach the
// supervisor, and the text of every result. The executors' tests cover the
// same rule through the requests that they build.
import {
  AnswerDecisionRequestSchema,
  CreateDecisionRequestSchema,
  newId,
} from "@mymandev/protocol";
import type { EventId } from "@mymandev/protocol";
import { expect, test } from "vitest";
import { ASK_PERSON_TOOL_NAME } from "./agent-tools.ts";
import {
  asksPerson,
  longestResultsOfAskingReply,
  resultsOfAskingReply,
} from "./ask-person.ts";
import type {
  RunAskedQuestion,
  RunExecution,
  RunQuestionOutcome,
} from "./run-executor.ts";
import type { RunQuestionRefusal } from "./run-questions.ts";

interface Call {
  readonly name: string;
  readonly input?: unknown;
}

const ANSWERED: RunQuestionOutcome = Object.freeze({
  outcome: "answered",
  body: 'Use "main".\nThen stop.',
  answeredAt: "2026-12-25T09:00:00.000Z",
});

/** An execution whose `ask` gives `outcome`, with what it was asked. */
function asking(
  outcome: () => Promise<RunQuestionOutcome> = async () => ANSWERED,
) {
  const controller = new AbortController();
  const questions: RunAskedQuestion[] = [];
  const execution = {
    signal: controller.signal,
    ask: (question: RunAskedQuestion) => {
      questions.push(question);
      return outcome();
    },
  } as unknown as RunExecution;
  const results = (calls: readonly Call[], callLeft = true) =>
    resultsOfAskingReply(execution, calls, (call) => call.input, callLeft);
  return { controller, questions, results };
}

function ask(input: unknown): Call {
  return { name: ASK_PERSON_TOOL_NAME, input };
}

/** The refusal of a result's text. */
function refusalOf(text: string | undefined): {
  refused?: unknown;
  reason?: unknown;
} {
  return JSON.parse(text ?? "null") as { refused?: unknown; reason?: unknown };
}

const NOT_RUN = JSON.stringify({
  refused: "not_run",
  reason:
    "This call did not run: of a reply that calls ask_person, only its first ask_person call is taken. Read the result of that one first, and make this call again only if it still fits.",
});

test("the person's answer is the result of the call, as it is and beside nothing else", async () => {
  const h = asking();
  const call = ask({ question: "Which branch?", choices: ["main", "develop"] });
  await expect(h.results([call])).resolves.toEqual([
    {
      call,
      text: JSON.stringify({ answer: 'Use "main".\nThen stop.' }),
      answered: true,
    },
  ]);
  expect(h.questions).toEqual([
    { question: "Which branch?", choices: ["main", "develop"] },
  ]);
});

test("the first question of a reply is taken, and every other call, also a second question, is answered as not run, in the order of the calls", async () => {
  for (const [name, input, outcome] of [
    ["answered", { question: "One?" }, ANSWERED],
    [
      "refused",
      { question: "One?" },
      { outcome: "refused", reason: "conflict" },
    ],
    ["not a question", { question: "" }, ANSWERED],
  ] as const) {
    const h = asking(async () => outcome);
    const calls = [
      { name: "write_file", input: { path: "a", content: "b" } },
      ask(input),
      { name: "read_file", input: { path: "a" } },
      ask({ question: "Two?" }),
    ];
    const results = await h.results(calls);
    expect(
      results.map((result) => result.call),
      name,
    ).toEqual(calls);
    expect(
      results.map((result) => result.text === NOT_RUN),
      name,
    ).toEqual([true, false, true, true]);
    expect(
      results.map((result) => result.answered),
      name,
    ).toEqual([false, name === "answered", false, false]);
    expect(h.questions, name).toEqual(
      name === "not a question" ? [] : [{ question: "One?", choices: [] }],
    );
  }
});

test("a reply asks a person exactly when one of its calls is ask_person", () => {
  expect(asksPerson([])).toBe(false);
  expect(asksPerson([{ name: "read_file" }])).toBe(false);
  expect(asksPerson([{ name: "read_file" }, ask({})])).toBe(true);
});

test("every question that is asked is one that the protocol takes, with its lengths counted in code points", async () => {
  // Two UTF-16 units each.
  const wide = "\u{1F600}";
  for (const input of [
    { question: "?" },
    { question: wide.repeat(2_000) },
    { question: "First line.\n\tSecond line." },
    { question: "Which?", choices: [] },
    { question: "Which?", choices: [wide.repeat(200), "b"] },
    { question: "Which?", choices: ["a", "b", "c", "d"] },
  ]) {
    const h = asking();
    await h.results([ask(input)]);
    expect(h.questions).toEqual([
      { question: input.question, choices: input.choices ?? [] },
    ]);
    const sent = CreateDecisionRequestSchema.safeParse({
      clientEventId: newId<EventId>(),
      ...h.questions[0],
    });
    expect(sent.success).toBe(true);
  }
});

test("an input that does not fit is refused with the rules that it broke, without its text, and nobody is asked", async () => {
  const fields =
    "The input holds question, a text, and optionally choices, a list of texts, and no other field.";
  const length = "A question has 1 to 2000 characters.";
  const characters =
    "A question is not blank and holds no invisible or control character, such as a carriage return, except line feeds and tabs.";
  const choices =
    "A question has no choices, or 2 to 4 that differ from each other.";
  const choice =
    "A choice is a single line of 1 to 200 characters, not blank and without invisible or control characters.";
  const question = "SECRET?";
  for (const [input, rules] of [
    [undefined, [fields]],
    ["SECRET, not JSON", [fields]],
    [{}, [fields]],
    [{ question: 1 }, [fields]],
    [{ question, choices: null }, [fields]],
    [{ question, choices: "S" }, [fields]],
    [{ question, choices: ["SECRET", 2] }, [fields]],
    [{ question, SECRET: true }, [fields]],
    [{ question: "S".repeat(2_001) }, [length]],
    [{ question: " \n " }, [characters]],
    [{ question: "SECRET\r\nline" }, [characters]],
    [{ question: "SECRET\u202Etxt" }, [characters]],
    [{ question, choices: ["SECRET"] }, [choices]],
    [{ question, choices: ["a", "b", "c", "d", "e"] }, [choices]],
    [{ question, choices: ["SECRET", "SECRET"] }, [choices]],
    [{ question, choices: ["a", "SECRET\nline"] }, [choice]],
    [{ question, choices: ["a", " "] }, [choice]],
    [{ question, choices: ["a", "S".repeat(201)] }, [choice]],
    [{ question: "S".repeat(2_001), choices: ["a", " "] }, [length, choice]],
  ] as const) {
    const h = asking();
    const [result] = await h.results([ask(input)]);
    const name = JSON.stringify(input)?.slice(0, 80);
    expect(refusalOf(result?.text), name).toEqual({
      refused: "invalid_input",
      reason: rules.join(" "),
    });
    expect(result?.answered, name).toBe(false);
    expect(h.questions, name).toEqual([]);
  }
});

test("each refused question has its own fixed sentence, which says how to go on without an answer", async () => {
  const seen = new Set<unknown>();
  for (const [reason, stored] of [
    ["decision_limit", false],
    ["conflict", false],
    ["forbidden", false],
    ["not_found", false],
    // The server may hold the question all the same.
    ["unavailable", null],
  ] as const satisfies readonly (readonly [
    RunQuestionRefusal,
    false | null,
  ])[]) {
    const h = asking(async () => ({ outcome: "refused", reason }));
    const [result] = await h.results([ask({ question: "Which branch?" })]);
    const refusal = refusalOf(result?.text);
    expect(refusal.refused).toBe(reason);
    expect(result?.answered, reason).toBe(false);
    const sentence = String(refusal.reason);
    expect(sentence, reason).toContain("Go on without an answer");
    expect(sentence, reason).toContain("into your final answer");
    if (stored === null) {
      expect(sentence).toContain("No answer to this question will reach you");
      expect(sentence).not.toMatch(/not (stored|asked|sent)/);
    } else {
      expect(sentence, reason).toContain("was not stored");
    }
    seen.add(sentence);
  }
  expect(seen.size).toBe(5);
});

test("a run without a tool call left asks nobody", async () => {
  const h = asking();
  const results = await h.results(
    [ask({ question: "Which branch?" }), { name: "read_file" }],
    false,
  );
  expect(results.map((result) => result.text)).toEqual([
    JSON.stringify({ refused: "tool_call_limit" }),
    NOT_RUN,
  ]);
  expect(h.questions).toEqual([]);
});

test("a run that ends while its question waits gives no result: it fails with aborted at once, also when the wait itself does not answer", async () => {
  const ended = asking(async () => ({ outcome: "ended" }));
  await expect(
    ended.results([ask({ question: "Which branch?" })]),
  ).rejects.toMatchObject({ reason: "aborted" });

  const silent = asking(() => new Promise(() => undefined));
  const results = silent.results([ask({ question: "Which branch?" })]);
  expect(silent.questions).toHaveLength(1);
  silent.controller.abort();
  await expect(results).rejects.toMatchObject({ reason: "aborted" });
});

test("no result of a reply that asks takes more room in a request than the longest ones, whose answer is one that the protocol takes", async () => {
  const calls = [
    { name: "read_file" },
    ask({ question: "Which branch?" }),
    ask({ question: "And then?" }),
  ];
  // The size in a request's body, where the text of a result is JSON again.
  const sizes = (results: readonly { readonly text: string }[]) =>
    results.map(({ text }) => Buffer.byteLength(JSON.stringify(text), "utf8"));
  const longest = longestResultsOfAskingReply(calls);
  expect(longest.map(({ call, answered }) => [call, answered])).toEqual([
    [calls[0], false],
    [calls[1], true],
    [calls[2], false],
  ]);
  expect(
    AnswerDecisionRequestSchema.safeParse({
      clientEventId: newId<EventId>(),
      ...(JSON.parse(longest[1]?.text ?? "null") as object),
    }).success,
  ).toBe(true);
  const [notRun, most = 0] = sizes(longest);
  for (const outcome of [
    ...['"', "\\", "\n", "\t", "\u4E2D", "\u{1F600}"].map((character) => ({
      ...ANSWERED,
      body: `a${character.repeat(3_999)}`,
    })),
    ...(["decision_limit", "unavailable"] as const).map((reason) => ({
      outcome: "refused" as const,
      reason,
    })),
  ]) {
    const h = asking(async () => outcome);
    const [first, second = Infinity, third] = sizes(await h.results(calls));
    const name = JSON.stringify(outcome).slice(0, 60);
    expect([first, third], name).toEqual([notRun, notRun]);
    expect(second, name).toBeLessThanOrEqual(most);
  }
});
