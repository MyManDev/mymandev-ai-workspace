// The decisions of one project (#43), as pure values: the open ones, the
// most recently created first, and the last closed ones, the last closed
// first. The decision service loads them and applies the events to them.
//
// Every function returns the same list when nothing changed, so that the
// service publishes nothing for it. The rules of the contract:
//
// - An open decision closes without an event of its own: at its `expiresAt`
//   (`expired`), or when its run finishes before that (`ended`). Nothing
//   here closes one by this device's clock, which can be wrong. The end of a
//   run comes as an event with the time of the host device's clock, so the
//   state and the time that `closeOfRun` gives are provisional: the server's
//   list has the final ones.
// - An answer always wins: an answered decision is shown as answered, also
//   after it was shown as closed, and nothing changes it any more.
import {
  type Decision,
  type DecisionListResponse,
  MAX_ANSWER_LIST_ITEMS,
  type ProjectId,
  RECENT_CLOSED_DECISIONS,
  type RunId,
} from "@mymandev/protocol";

/**
 * The most open decisions that a list holds, so that events cannot grow it
 * without end. The server allows far fewer
 * (`DECISION_COUNT_LIMITS.openPerProject`); the oldest are left out.
 */
export const MAX_HELD_OPEN_DECISIONS = MAX_ANSWER_LIST_ITEMS;

/** The most closed decisions that a list holds, as many as the server sends. */
export const MAX_HELD_CLOSED_DECISIONS = RECENT_CLOSED_DECISIONS;

/** Every value is frozen. */
export interface DecisionList {
  readonly projectId: ProjectId;
  /** The most recently created first. */
  readonly open: readonly Decision[];
  /** The last closed first. */
  readonly closed: readonly Decision[];
}

/** The later text first; the timestamps have one form, so they compare as text. */
function later(a: string, b: string): number {
  return a === b ? 0 : a > b ? -1 : 1;
}

function listOf(
  projectId: ProjectId,
  open: readonly Decision[],
  closed: readonly Decision[],
): DecisionList {
  return Object.freeze({
    projectId,
    open: Object.freeze(
      [...open]
        .sort((a, b) => later(a.createdAt, b.createdAt) || later(a.id, b.id))
        .slice(0, MAX_HELD_OPEN_DECISIONS),
    ),
    closed: Object.freeze(
      [...closed]
        .sort(
          (a, b) =>
            later(a.closedAt ?? "", b.closedAt ?? "") || later(a.id, b.id),
        )
        .slice(0, MAX_HELD_CLOSED_DECISIONS),
    ),
  });
}

/**
 * The list of a server answer, or null when it holds a decision of another
 * project, which the answer's schema cannot see.
 */
export function decisionsFromSnapshot(
  projectId: ProjectId,
  answer: DecisionListResponse,
): DecisionList | null {
  const { openDecisions, closedDecisions } = answer;
  const other = (decision: Decision) => decision.projectId !== projectId;
  return openDecisions.some(other) || closedDecisions.some(other)
    ? null
    : listOf(projectId, openDecisions, closedDecisions);
}

/** The decision `decisionId` of the list, or null. */
export function findDecision(
  list: DecisionList,
  decisionId: string,
): Decision | null {
  const named = (decision: Decision) => decision.id === decisionId;
  return list.open.find(named) ?? list.closed.find(named) ?? null;
}

/**
 * Applies a decision that the server reported: a new one, which is open, or
 * an answered one. A new one that the list holds already changes nothing,
 * because the list may know that it closed since.
 */
export function applyDecision(
  list: DecisionList,
  decision: Decision,
): DecisionList {
  if (decision.projectId !== list.projectId) {
    return list;
  }
  const held = findDecision(list, decision.id);
  if (held !== null && (held.answer !== null || decision.answer === null)) {
    return list;
  }
  if (decision.state === "open") {
    return listOf(list.projectId, [...list.open, decision], list.closed);
  }
  const others = ({ id }: Decision) => id !== decision.id;
  return listOf(list.projectId, list.open.filter(others), [
    ...list.closed.filter(others),
    decision,
  ]);
}

/**
 * Closes every open decision of the run `runId`, which finished at `at` by
 * its host device's clock.
 */
export function closeOfRun(
  list: DecisionList,
  runId: RunId,
  at: string,
): DecisionList {
  const open: Decision[] = [];
  const closed: Decision[] = [];
  for (const decision of list.open) {
    if (decision.runId !== runId) {
      open.push(decision);
    } else if (at < decision.expiresAt) {
      closed.push(Object.freeze({ ...decision, state: "ended", closedAt: at }));
    } else {
      const { expiresAt } = decision;
      closed.push(
        Object.freeze({ ...decision, state: "expired", closedAt: expiresAt }),
      );
    }
  }
  return closed.length === 0
    ? list
    : listOf(list.projectId, open, [...list.closed, ...closed]);
}

/** The soonest `expiresAt` of the open decisions, in milliseconds, or null. */
export function nextExpiry(list: DecisionList): number | null {
  let soonest: number | null = null;
  for (const decision of list.open) {
    const at = Date.parse(decision.expiresAt);
    if (soonest === null || at < soonest) {
      soonest = at;
    }
  }
  return soonest;
}
