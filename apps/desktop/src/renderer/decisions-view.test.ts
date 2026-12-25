import { expect, test } from "vitest";
import type { DecisionBridge } from "../shared/desktop-bridge.ts";
import {
  ANSWER_DECISION_REFUSALS,
  DECISION_LIMITS,
  DECISION_PROBLEMS,
  type AnswerDecisionResult,
  type DecisionsView,
  type DecisionView,
} from "../shared/ipc-contract.ts";
import {
  ANSWER_LIMIT,
  answerOf,
  createDecisions,
  DECISION_COUNT_MESSAGES,
  DECISION_MESSAGES,
  DECISION_PROBLEM_MESSAGES,
  decisionsWaitingForMe,
  describeAnswerer,
  describeAnswerRefusal,
  describeClosedWhileAnswering,
  describeDecisionsStatus,
  describeMoreDecisions,
  type DecisionsState,
} from "./decisions-view.ts";

const PROJECT = "project-a";
const OTHER_PROJECT = "project-b";

function decision(changes: Partial<DecisionView> = {}): DecisionView {
  return {
    id: "decision-1",
    state: "open",
    question: "Which license should the file carry?",
    choices: [],
    createdAt: "2026-11-06T09:00:00.000Z",
    expiresAt: "2026-11-07T09:00:00.000Z",
    closedAt: null,
    agentName: "Builder",
    agentLabel: "Builder",
    agentOwnedByMe: true,
    answererName: "Ada",
    answerableHere: true,
    repositoryName: "web",
    message: null,
    answer: null,
    ...changes,
  };
}

function known(changes: Partial<DecisionsView> = {}): DecisionsView {
  return {
    revision: 1,
    status: "ready",
    workspaceId: "workspace-a",
    projectId: PROJECT,
    openDecisions: [],
    moreOpenDecisions: 0,
    closedDecisions: [],
    moreClosedDecisions: 0,
    waitingForMe: 0,
    ...changes,
  } as DecisionsView;
}

/** The decisions with a bridge whose answers the test gives one by one. */
function driven() {
  let listener: ((state: DecisionsView) => void) | undefined;
  let refuse: (() => void) | undefined;
  const calls: {
    readonly projectId: string;
    readonly decisionId: string;
    readonly text: string;
    readonly resolve: (result: AnswerDecisionResult) => void;
    readonly reject: () => void;
  }[] = [];
  const bridge: Pick<DecisionBridge, "subscribeState" | "answer"> = {
    subscribeState: (next, onError) => {
      listener = next;
      refuse = onError;
      return () => {
        listener = undefined;
      };
    },
    answer: (projectId, decisionId, text) =>
      new Promise((resolve, reject) => {
        calls.push({
          projectId,
          decisionId,
          text,
          resolve,
          reject: () => {
            reject(new Error("The call failed."));
          },
        });
      }),
  };
  let state: DecisionsState | undefined;
  let time = 0;
  const controller = createDecisions(
    bridge,
    (next) => {
      state = next;
    },
    () => time,
  );
  const stop = controller.start();
  return {
    controller,
    calls,
    stop,
    subscribed: () => listener !== undefined,
    shows: (view: DecisionsView) => listener?.(view),
    refuse: () => refuse?.(),
    state: () => state,
    form: (id = "decision-1") => state?.forms.get(id),
    /** What the screen of `projectId` says about the last answer. */
    says: (projectId = PROJECT) =>
      state?.announcement?.projectId === projectId
        ? state.announcement.text
        : undefined,
    passes: (ms: number) => {
      time += ms;
    },
    /** Gives the answer of the last call and lets the promises settle. */
    answers: async (result: AnswerDecisionResult | "rejects") => {
      const call = calls.at(-1);
      if (result === "rejects") {
        call?.reject();
      } else {
        call?.resolve(result);
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

const REFUSED = (
  reason: (typeof ANSWER_DECISION_REFUSALS)[number],
): AnswerDecisionResult => ({
  outcome: "refused",
  reason,
  retryAfterMs:
    reason === "too_soon" || reason === "rate_limited" ? 90_000 : null,
});

test("the renderer's limit of an answer is the contract's, counted in characters", () => {
  expect(ANSWER_LIMIT).toBe(DECISION_LIMITS.answer);
  // An emoji is one character and two code units.
  const longest = "\u{1F600}".repeat(ANSWER_LIMIT);
  expect(longest.length).toBeLessThanOrEqual(DECISION_LIMITS.answerText);
  expect(answerOf(decision(), { choice: undefined, text: longest })).toEqual({
    text: longest,
  });
  expect(
    answerOf(decision(), { choice: undefined, text: `${longest}a` }),
  ).toEqual({
    notice: "The answer is too long. It holds at most 4,000 characters.",
  });
});

test("every refusal and every problem has a sentence of its own, and a wait is in words", () => {
  const refusals = ANSWER_DECISION_REFUSALS.map((reason) =>
    describeAnswerRefusal({
      outcome: "refused",
      reason,
      retryAfterMs:
        reason === "too_soon" || reason === "rate_limited" ? 90_000 : null,
    }),
  );
  expect(new Set(refusals).size).toBe(ANSWER_DECISION_REFUSALS.length);
  for (const text of refusals) {
    expect(text).toMatch(/^[A-Z].*\.$/);
  }
  expect(refusals[ANSWER_DECISION_REFUSALS.indexOf("rate_limited")]).toContain(
    "Try again in 2 minutes.",
  );
  for (const problem of DECISION_PROBLEMS) {
    expect(DECISION_PROBLEM_MESSAGES[problem]).toMatch(/^[A-Z].*\.$/);
  }
});

test("the status says why no list shows, and nothing once the project's list is loaded", () => {
  const status = (view: DecisionsView) =>
    describeDecisionsStatus({ kind: "known", state: view }, PROJECT);

  expect(describeDecisionsStatus({ kind: "unavailable" }, PROJECT)).toBe(
    DECISION_MESSAGES.unavailable,
  );
  expect(describeDecisionsStatus({ kind: "pending" }, PROJECT)).toBe(
    DECISION_MESSAGES.pending,
  );
  expect(status(known({ status: "no_project", projectId: null }))).toBe(
    DECISION_MESSAGES.noProject,
  );
  // Another project is open in the main process: its decisions are not shown.
  expect(status(known({ projectId: OTHER_PROJECT }))).toBe(
    DECISION_MESSAGES.noProject,
  );
  expect(status(known({ status: "loading" }))).toBe(DECISION_MESSAGES.loading);
  expect(
    status({
      ...known(),
      status: "unavailable",
      problem: "rate_limited",
    } as DecisionsView),
  ).toBe(DECISION_PROBLEM_MESSAGES.rate_limited);
  expect(status(known())).toBeUndefined();
});

test("the navigation counts only the questions of the shown project that this device can answer", () => {
  const view = {
    kind: "known",
    state: known({ openDecisions: [decision()], waitingForMe: 3 }),
  } as const;
  expect(decisionsWaitingForMe(view, PROJECT)).toBe(3);
  expect(decisionsWaitingForMe(view, OTHER_PROJECT)).toBe(0);
  expect(decisionsWaitingForMe({ kind: "pending" }, PROJECT)).toBe(0);
  expect(decisionsWaitingForMe({ kind: "unavailable" }, PROJECT)).toBe(0);
  // The accessible name begins with the shown label.
  expect(DECISION_COUNT_MESSAGES.label("Decisions", 1)).toBe(
    "Decisions, 1 question waits for an answer from this device",
  );
  expect(DECISION_COUNT_MESSAGES.label("Decisions", 3)).toBe(
    "Decisions, 3 questions wait for an answer from this device",
  );
});

test("a list that leaves decisions out says how many", () => {
  expect(describeMoreDecisions(0, "open")).toBeUndefined();
  expect(describeMoreDecisions(1, "open")).toBe(
    "1 more question waits for an answer and cannot be shown here.",
  );
  expect(describeMoreDecisions(4, "open")).toBe(
    "4 more questions wait for an answer and cannot be shown here.",
  );
  expect(describeMoreDecisions(1, "closed")).toBe(
    "1 more earlier decision cannot be shown here.",
  );
  expect(describeMoreDecisions(2, "closed")).toBe(
    "2 more earlier decisions cannot be shown here.",
  );
});

test("a question that this device cannot answer says who answers, or where", () => {
  expect(
    describeAnswerer({ agentOwnedByMe: false, answererName: "Bob" }),
  ).toEqual({
    before: "Only ",
    name: "Bob",
    after: ", the agent's owner, can answer.",
  });
  const mine = describeAnswerer({ agentOwnedByMe: true, answererName: "Ada" });
  expect(mine.name).toBeUndefined();
  expect(mine.before).toContain("on the device that hosts the agent");
});

test("a chosen offer is sent as its own text, another answer as the person wrote it, and a question with offers needs a choice first", async () => {
  const d = driven();
  const asked = decision({ choices: ["MIT", "Apache 2.0"] });
  d.shows(known({ openDecisions: [asked], waitingForMe: 1 }));

  d.controller.send(asked);
  expect(d.calls).toEqual([]);
  expect(d.form()?.notice).toBe(DECISION_MESSAGES.choose);

  d.controller.choose(asked, 1);
  expect(d.form()?.notice).toBeUndefined();
  d.controller.send(asked);
  expect(d.calls).toMatchObject([
    { projectId: PROJECT, decisionId: "decision-1", text: "Apache 2.0" },
  ]);
  await d.answers(REFUSED("unavailable"));

  d.controller.choose(asked, "other");
  d.controller.textChanged(asked, "Neither: ask Bob.\n");
  d.controller.send(asked);
  expect(d.calls.at(-1)?.text).toBe("Neither: ask Bob.\n");
});

test("while an answer is on its way nothing changes and nothing is sent again", async () => {
  const d = driven();
  const asked = decision({ choices: ["Yes", "No"] });
  d.shows(known({ openDecisions: [asked] }));
  d.controller.choose(asked, 0);
  d.controller.send(asked);
  expect(d.form()?.phase).toBe("sending");

  d.controller.send(asked);
  d.controller.choose(asked, 1);
  d.controller.textChanged(asked, "Something else");
  expect(d.calls).toHaveLength(1);
  expect(d.form()).toMatchObject({ choice: 0, text: "", phase: "sending" });

  // The stored answer shows until the list has it, and cannot go again.
  await d.answers({ outcome: "ok" });
  expect(d.form()?.phase).toBe("stored");
  expect(d.says()).toBe(DECISION_MESSAGES.stored);
  d.controller.send(asked);
  expect(d.calls).toHaveLength(1);

  // Its question then moves to the closed ones, and the sentence stays.
  d.shows(
    known({
      revision: 2,
      closedDecisions: [decision({ state: "answered" })],
    }),
  );
  expect(d.form()).toBeUndefined();
  expect(d.says()).toBe(DECISION_MESSAGES.stored);
});

test("every refusal, an uncertain result, and a failed call keep the text, and the next change clears the sentence", async () => {
  for (const [result, notice] of [
    ...ANSWER_DECISION_REFUSALS.map(
      (reason) =>
        [
          REFUSED(reason),
          describeAnswerRefusal(
            REFUSED(reason) as Extract<
              AnswerDecisionResult,
              { readonly outcome: "refused" }
            >,
          ),
        ] as const,
    ),
    [{ outcome: "unknown" }, DECISION_MESSAGES.unknown] as const,
    ["rejects", DECISION_MESSAGES.unknown] as const,
  ]) {
    const d = driven();
    d.shows(known({ openDecisions: [decision()] }));
    d.controller.textChanged(decision(), "MIT");
    d.controller.send(decision());
    await d.answers(result);
    expect(d.form()).toMatchObject({ text: "MIT", phase: "editing", notice });
    expect(d.state()?.announcement).toBeUndefined();

    d.controller.textChanged(decision(), "MIT, please");
    expect(d.form()?.notice).toBeUndefined();
    d.controller.send(decision());
    expect(d.calls.map(({ text }) => text)).toEqual(["MIT", "MIT, please"]);
  }
});

test("a question that closes while the person answers it takes its form away and says why, and an untouched one says nothing", () => {
  for (const state of ["answered", "expired", "ended"] as const) {
    const d = driven();
    d.shows(
      known({ openDecisions: [decision(), decision({ id: "decision-2" })] }),
    );
    d.controller.textChanged(decision(), "MI");
    // Text that was taken back is nothing to lose.
    d.controller.textChanged(decision({ id: "decision-2" }), " ");
    d.shows(
      known({
        revision: 2,
        openDecisions: [decision()],
        closedDecisions: [decision({ id: "decision-2", state })],
      }),
    );
    expect(d.form("decision-2")).toBeUndefined();
    expect(d.state()?.announcement).toBeUndefined();
    expect(d.form()?.text).toBe("MI");

    d.shows(known({ revision: 3, closedDecisions: [decision({ state })] }));
    expect(d.form()).toBeUndefined();
    expect(d.says()).toBe(describeClosedWhileAnswering(state));
  }
});

test("only a loaded list of the same project takes a begun answer away", () => {
  const d = driven();
  d.shows(known({ openDecisions: [decision()] }));
  d.controller.textChanged(decision(), "MIT");

  d.shows(known({ revision: 2, status: "loading" }));
  d.shows({
    ...known({ revision: 3 }),
    status: "unavailable",
    problem: "unavailable",
  } as DecisionsView);
  d.shows(known({ revision: 4, projectId: OTHER_PROJECT }));
  d.shows(known({ revision: 5, status: "no_project", projectId: null }));
  d.refuse();
  expect(d.form()?.text).toBe("MIT");

  d.shows(known({ revision: 6, openDecisions: [decision()] }));
  d.controller.send(decision());
  expect(d.calls.map(({ text }) => text)).toEqual(["MIT"]);
});

test("the result of an answer says what became of it when the list closed its question first", async () => {
  for (const [result, state, announcement] of [
    [{ outcome: "ok" }, "answered", DECISION_MESSAGES.stored],
    [
      REFUSED("closed"),
      "expired",
      "A question closed while you were answering it: its time ended.",
    ],
    // Only this device answers its agent's questions, so the stored answer
    // is the person's own.
    [{ outcome: "unknown" }, "answered", DECISION_MESSAGES.storedEarlier],
    [REFUSED("conflict"), "answered", DECISION_MESSAGES.storedEarlier],
  ] as const) {
    const d = driven();
    d.shows(known({ openDecisions: [decision()] }));
    d.controller.textChanged(decision(), "MIT");
    d.controller.send(decision());
    d.shows(known({ revision: 2, closedDecisions: [decision({ state })] }));
    // Nothing is said before the result, which knows more.
    expect(d.state()?.announcement).toBeUndefined();
    await d.answers(result);
    expect(d.form()).toBeUndefined();
    expect(d.says()).toBe(announcement);
  }
});

test("the end of the session forgets the answers and drops the result of one on its way", async () => {
  const d = driven();
  d.shows(known({ openDecisions: [decision()] }));
  d.controller.textChanged(decision(), "MIT");
  d.controller.send(decision());
  d.controller.sessionEnded();
  expect(d.state()?.forms.size).toBe(0);

  // Another account opened the same project and began its own answer.
  d.controller.textChanged(decision(), "Hello");
  await d.answers({ outcome: "ok" });
  expect(d.form()).toMatchObject({ text: "Hello", phase: "editing" });
  expect(d.state()?.announcement).toBeUndefined();
});

test("the sentence about the last answer ends when the person leaves its screen, and typing does not end it", async () => {
  for (const next of [null, OTHER_PROJECT]) {
    const d = driven();
    const second = decision({ id: "decision-2" });
    d.controller.screenShown(PROJECT);
    d.shows(known({ openDecisions: [decision(), second] }));
    d.controller.textChanged(decision(), "MIT");
    d.controller.send(decision());
    await d.answers({ outcome: "ok" });
    d.controller.textChanged(second, "Yes");
    // The effect of the shell can run again with the same screen.
    d.controller.screenShown(PROJECT);
    expect(d.says()).toBe(DECISION_MESSAGES.stored);

    d.controller.screenShown(next);
    expect(d.state()?.announcement).toBeUndefined();
  }
});

test("a result that comes while its project's screen is not shown waits there, and shows on no other project's", async () => {
  for (const elsewhere of [
    known({ revision: 2, projectId: OTHER_PROJECT }),
    known({ revision: 2, status: "no_project", projectId: null }),
  ]) {
    const d = driven();
    d.controller.screenShown(PROJECT);
    d.shows(known({ openDecisions: [decision()] }));
    d.controller.textChanged(decision(), "MIT");
    d.controller.send(decision());
    d.controller.screenShown(elsewhere.projectId);
    d.shows(elsewhere);
    await d.answers({ outcome: "ok" });
    expect(d.says(OTHER_PROJECT)).toBeUndefined();
    d.controller.screenShown(null);

    d.controller.screenShown(PROJECT);
    d.shows(
      known({
        revision: 3,
        closedDecisions: [decision({ state: "answered" })],
      }),
    );
    expect(d.form()).toBeUndefined();
    expect(d.says()).toBe(DECISION_MESSAGES.stored);
    d.controller.screenShown(null);
    expect(d.state()?.announcement).toBeUndefined();
  }
});

test("a refusal's wait reads as what is left of it when the screen is shown again", async () => {
  const d = driven();
  d.controller.screenShown(PROJECT);
  d.shows(known({ openDecisions: [decision()] }));
  d.controller.textChanged(decision(), "MIT");
  d.controller.send(decision());
  await d.answers(REFUSED("rate_limited"));
  expect(d.form()?.notice).toContain("Try again in 2 minutes.");

  d.passes(60_000);
  d.controller.screenShown(null);
  d.controller.screenShown(PROJECT);
  expect(d.form()?.notice).toContain("Try again in 30 seconds.");
  d.passes(3_600_000);
  d.controller.screenShown(OTHER_PROJECT);
  d.controller.screenShown(PROJECT);
  expect(d.form()?.notice).toContain("Try again in 1 second.");

  // Without a wait, the sentence stays as it is.
  d.controller.send(decision());
  await d.answers(REFUSED("disabled"));
  d.controller.screenShown(null);
  d.controller.screenShown(PROJECT);
  expect(d.form()?.notice).toBe("The agent is disabled.");
});

test("a list that leaves open questions out closes no form that it does not name", () => {
  const d = driven();
  d.shows(known({ openDecisions: [decision()] }));
  d.controller.textChanged(decision(), "MIT");
  const newer = decision({ id: "decision-2" });
  d.shows(known({ revision: 2, openDecisions: [newer], moreOpenDecisions: 1 }));
  expect(d.form()?.text).toBe("MIT");
  expect(d.state()?.announcement).toBeUndefined();

  d.shows(
    known({
      revision: 3,
      openDecisions: [newer],
      moreOpenDecisions: 1,
      closedDecisions: [decision({ state: "expired" })],
    }),
  );
  expect(d.form()).toBeUndefined();
  expect(d.says()).toBe(describeClosedWhileAnswering("expired"));
});

test("nothing is written or sent for a question that is not in the open list", () => {
  const d = driven();
  d.controller.textChanged(decision(), "MIT");
  d.controller.send(decision());
  d.shows(known({ closedDecisions: [decision({ state: "ended" })] }));
  d.controller.textChanged(decision(), "MIT");
  d.controller.send(decision());
  expect(d.calls).toEqual([]);
  expect(d.state()?.forms.size).toBe(0);
});

test("the decisions can stop and start again, and a refused subscription makes them unavailable", () => {
  const d = driven();
  d.stop();
  expect(d.subscribed()).toBe(false);
  d.controller.start();
  expect(d.subscribed()).toBe(true);
  d.refuse();
  expect(d.state()?.view).toEqual({ kind: "unavailable" });
});
