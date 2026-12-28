import {
  type Decision,
  DecisionSchema,
  type ProjectId,
  type RunId,
} from "@mymandev/protocol";
import { expect, test } from "vitest";
import {
  applyDecision,
  closeOfRun,
  type DecisionList,
  decisionsFromSnapshot,
  findDecision,
  MAX_HELD_CLOSED_DECISIONS,
  MAX_HELD_OPEN_DECISIONS,
  nextExpiry,
} from "./list.ts";

function id(n: number): string {
  return `0192f0a0-7b3c-7d4e-8f50-${n.toString(16).padStart(12, "0")}`;
}

const PROJECT = id(0xe1) as ProjectId;
const RUN = id(0xb1) as RunId;
const START = Date.parse("2026-12-24T10:00:00.000Z");

function at(ms: number): string {
  return new Date(START + ms).toISOString();
}

/** An open decision that was created at `ms` and ends at 1,000,000. */
function open(n: number, ms = n, overrides: Partial<Decision> = {}): Decision {
  return DecisionSchema.parse({
    id: id(0x10000 + n),
    projectId: PROJECT,
    runId: RUN,
    agentId: id(0xf1),
    question: "Which branch?",
    choices: [],
    answererMemberId: id(0xc1),
    createdAt: at(ms),
    expiresAt: at(1_000_000),
    state: "open",
    closedAt: null,
    answer: null,
    ...overrides,
  });
}

function answered(n: number, ms: number): Decision {
  return DecisionSchema.parse({
    ...open(n),
    state: "answered",
    closedAt: at(ms),
    answer: { body: "main", memberId: id(0xc1), answeredAt: at(ms) },
  });
}

function list(
  openDecisions: readonly Decision[] = [],
  closedDecisions: readonly Decision[] = [],
): DecisionList {
  const made = decisionsFromSnapshot(PROJECT, {
    openDecisions: [...openDecisions],
    closedDecisions: [...closedDecisions],
  });
  if (made === null) {
    throw new Error("The test list belongs to another project");
  }
  return made;
}

function ids(decisions: readonly Decision[]): string[] {
  return decisions.map((decision) => decision.id);
}

test("the lists keep their order, whatever order the decisions come in, also at the same time", () => {
  let held = list([open(1, 5)]);
  for (const decision of [open(2, 9), open(4, 5), open(3, 5)]) {
    held = applyDecision(held, decision);
  }
  expect(ids(held.open)).toEqual([2, 4, 3, 1].map((n) => id(0x10000 + n)));
  for (const [n, ms] of [
    [3, 20],
    [1, 30],
    [2, 20],
  ] as const) {
    held = applyDecision(held, answered(n, ms));
  }
  expect(ids(held.closed)).toEqual([1, 3, 2].map((n) => id(0x10000 + n)));
  expect(ids(held.open)).toEqual([id(0x10004)]);
});

test("what changes nothing returns the same list", () => {
  const held = list([open(1)], [answered(2, 20)]);
  expect(applyDecision(held, open(1))).toBe(held);
  expect(applyDecision(held, open(2))).toBe(held);
  expect(applyDecision(held, answered(2, 20))).toBe(held);
  const ended = closeOfRun(held, RUN, at(50));
  expect(applyDecision(ended, open(1))).toBe(ended);
  expect(
    applyDecision(held, open(3, 3, { projectId: id(0xe2) as ProjectId })),
  ).toBe(held);
  expect(closeOfRun(held, id(0xb2) as RunId, at(50))).toBe(held);
});

test("a decision that the end of its run closes is one that the protocol accepts", () => {
  const ended = closeOfRun(list([open(1)]), RUN, at(50));
  const late = closeOfRun(list([open(1)]), RUN, at(1_000_000));
  for (const [held, state, closedAt] of [
    [ended, "ended", at(50)],
    [late, "expired", at(1_000_000)],
  ] as const) {
    expect(held.open).toEqual([]);
    expect(held.closed).toMatchObject([{ state, closedAt }]);
    expect(DecisionSchema.safeParse(held.closed[0]).success).toBe(true);
  }
});

test("a list never holds more than its limits, and drops the oldest", () => {
  let held = list(
    Array.from({ length: MAX_HELD_OPEN_DECISIONS }, (_, index) =>
      open(index + 1),
    ),
    Array.from({ length: MAX_HELD_CLOSED_DECISIONS }, (_, index) =>
      answered(5_000 + index, 100 + index),
    ),
  );
  held = applyDecision(held, open(4_000, 4_000));
  held = applyDecision(held, answered(6_000, 900));
  expect(held.open).toHaveLength(MAX_HELD_OPEN_DECISIONS);
  expect(held.closed).toHaveLength(MAX_HELD_CLOSED_DECISIONS);
  expect(findDecision(held, id(0x10000 + 4_000))?.state).toBe("open");
  expect(findDecision(held, id(0x10000 + 6_000))?.state).toBe("answered");
  expect(findDecision(held, id(0x10000 + 1))).toBeNull();
  expect(findDecision(held, id(0x10000 + 5_000))).toBeNull();
});

test("the next expiry is the soonest one of the open decisions", () => {
  expect(nextExpiry(list([], [answered(1, 20)]))).toBeNull();
  expect(nextExpiry(list([open(1), open(2, 2, { expiresAt: at(900) })]))).toBe(
    START + 900,
  );
});

test("a snapshot with a decision of another project is none", () => {
  const other = open(1, 1, { projectId: id(0xe2) as ProjectId });
  expect(
    decisionsFromSnapshot(PROJECT, {
      openDecisions: [open(2), other],
      closedDecisions: [],
    }),
  ).toBeNull();
});
