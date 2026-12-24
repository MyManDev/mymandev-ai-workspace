// The questions that this device's runs ask (#42, #43): the `RunQuestions`
// of the host run supervisor. It works for every project that a run belongs
// to, whatever project is open, and keeps nothing but the questions that it
// stored itself.
//
// - `ask` stores one question. The same request goes again after a lost
//   answer (`send.ts`); a lost connection, a sign-out, another device, and
//   the quit end it at once as `unavailable`, because the run ends with them.
// - An answer reaches a waiting run from whatever reports it first: the
//   event, any read of a decision list, the answer of a repeated question,
//   or the person's own answer on this device. It is kept with its question,
//   so it may come before `answerOf` is called.
// - Events are not replayed. After every `workspace.subscribed`, and when it
//   is not known whether a person's answer was stored, the decisions of each
//   project with an unanswered question are read again, one project at a
//   time, with the workspace service's backoff. This also reads the open
//   project, whose list the decision service loads for the screen: the run
//   must not wait for a list that follows the screen.
// - How long an answer can still come is measured from the moment that this
//   device got the reply to its question, on a clock that cannot jump, as
//   the run supervisor measures its wait. The server's `expiresAt` is only
//   passed on: this device's clock can be wrong.
//
// The logs are fixed text with a failure code at most, never an ID, a
// question, or an answer.
import {
  CreateDecisionRequestSchema,
  type Decision,
  DECISION_LIFETIME_MS,
  type DecisionId,
  type EventId,
  newId,
  type ProjectId,
  type RunId,
} from "@mymandev/protocol";
import type { AccountService } from "../account.ts";
import type {
  RunAnswer,
  RunQuestion,
  RunQuestionRefusal,
  RunQuestions,
  RunQuestionStored,
} from "../agents/run-questions.ts";
import type { DecisionCreationFailure } from "../api-actions.ts";
import { answerOnceReadsGoOn, isHeldBack } from "../held-back-reads.ts";
import type { ScheduleTimer } from "../runtime.ts";
import { workspaceRetryDelayMs } from "../workspace/service.ts";
import { sendDecisionWrite } from "./send.ts";

/**
 * How much longer than `DECISION_LIFETIME_MS` a question counts as one that
 * may still be answered: longer than the margin of one minute that the run
 * supervisor waits, so that no run waits for an answer that is no longer
 * looked for.
 */
export const ASKED_DECISION_MARGIN_MS = 5 * 60_000;

/**
 * The most answers that are kept while a question is on its way, for the
 * case that the answer's event comes before the question's own HTTP answer.
 */
export const MAX_EARLY_ANSWERS = 100;

/** The part of the account service that the questions use. */
export type AskingAccount = Pick<
  AccountService,
  | "sendWorkspaceAction"
  | "onWritesResumed"
  | "readWorkspaceData"
  | "onReadsResumed"
>;

export interface AskedDecisionsOptions {
  readonly account: AskingAccount;
  readonly schedule: ScheduleTimer;
  /** A monotonic clock in milliseconds. */
  readonly now: () => number;
  /** Receives fixed messages with a failure code at most. */
  readonly log: (message: string) => void;
}

export interface AskedDecisions {
  readonly questions: RunQuestions;
  /** The device is signed in and connected: questions may be asked. */
  readonly connected: () => void;
  /** The connection was lost: the questions on their way end. */
  readonly disconnected: () => void;
  /** Events may have been missed: the projects that wait are read again. */
  readonly missed: () => void;
  /** An answer in `projectId` may have been stored: it is read again. */
  readonly recheck: (projectId: ProjectId) => void;
  /** The server reported `decision`, in an event or in an answer. */
  readonly reported: (decision: Decision) => void;
  /** The run finished: its questions are no longer waited for. */
  readonly runFinished: (runId: RunId) => void;
  /** Another device or none: everything is forgotten. */
  readonly forget: () => void;
  readonly close: () => void;
}

/** A question that `ask` stored. */
interface Asked {
  readonly projectId: ProjectId;
  readonly runId: RunId;
  /** Until when an answer can come, on the monotonic clock. */
  readonly until: number;
  answer: RunAnswer | null;
  /** The decision closed without an answer: it is not read again. */
  over: boolean;
  readonly waiting: Set<(answer: RunAnswer) => void>;
}

/** Each failure of the write and what the run is told. */
const REFUSALS = Object.freeze({
  invalid: "unavailable",
  too_soon: "unavailable",
  not_signed_in: "unavailable",
  unavailable: "unavailable",
  forbidden: "forbidden",
  not_found: "not_found",
  conflict: "conflict",
  already_member: "unavailable",
  invitation_invalid: "unavailable",
  join_requests_closed: "unavailable",
  workspace_not_found: "unavailable",
  device_too_new: "unavailable",
  unclaimed_limit: "unavailable",
  project_limit: "unavailable",
  repository_limit: "unavailable",
  grant_limit: "unavailable",
  provider_connection_limit: "unavailable",
  decision_limit: "decision_limit",
  rate_limited: "unavailable",
  unknown: "unavailable",
  failed: "unavailable",
} satisfies Record<DecisionCreationFailure, RunQuestionRefusal>);

function refused(reason: RunQuestionRefusal): RunQuestionStored {
  return Object.freeze({ outcome: "refused", reason });
}

function answerIn(decision: Decision): RunAnswer | null {
  return decision.answer === null
    ? null
    : Object.freeze({
        body: decision.answer.body,
        answeredAt: decision.answer.answeredAt,
      });
}

export function createAskedDecisions(
  options: AskedDecisionsOptions,
): AskedDecisions {
  const { account, schedule, now, log } = options;

  let closed = false;
  /** Set while questions may be asked; it aborts when that ends. */
  let link: AbortController | null = null;
  const asked = new Map<DecisionId, Asked>();
  /** How many questions are on their way, and the answers seen meanwhile. */
  let asking = 0;
  const early = new Map<DecisionId, RunAnswer>();
  /** Grows when events may have been missed. */
  let gaps = 0;

  /** The projects to read again, the longest waiting first. */
  const stale = new Set<ProjectId>();
  let reading = false;
  let attempt = 0;
  let cancelRetry: (() => void) | null = null;

  // The questions.

  /** Whether the answer of `question` can still come and is not known. */
  function waits(question: Asked): boolean {
    return question.answer === null && !question.over && question.until > now();
  }

  /** Forgets the questions whose time ended and that nothing waits for. */
  function dropExpired(): void {
    for (const [decisionId, question] of asked) {
      if (question.until <= now() && question.waiting.size === 0) {
        asked.delete(decisionId);
      }
    }
  }

  async function store(question: RunQuestion): Promise<RunQuestionStored> {
    const { projectId, runId } = question;
    const online = link;
    const request = CreateDecisionRequestSchema.safeParse({
      clientEventId: newId<EventId>(),
      question: question.question,
      choices: [...question.choices],
    });
    if (closed || online === null || !request.success) {
      return refused("unavailable");
    }
    const body = request.data;
    const gapsBefore = gaps;
    const write = await sendDecisionWrite(
      { account, schedule, signal: online.signal },
      () =>
        account.sendWorkspaceAction(
          "createDecision",
          { projectId, runId },
          body,
        ),
    );
    if (write.kind === "stopped" || link !== online) {
      return refused("unavailable");
    }
    const { result } = write;
    if (!result.ok) {
      log(`A run's question was not stored (${result.reason}).`);
      return refused(REFUSALS[result.reason]);
    }
    const { decision } = result.value;
    if (
      decision.projectId !== projectId ||
      decision.runId !== runId ||
      decision.question !== body.question ||
      decision.choices.join("\n") !== (body.choices ?? []).join("\n")
    ) {
      log("The answer to a run's question names another question.");
      return refused("unavailable");
    }
    dropExpired();
    const answer = answerIn(decision) ?? early.get(decision.id) ?? null;
    const held: Asked = {
      projectId,
      runId,
      until: now() + DECISION_LIFETIME_MS + ASKED_DECISION_MARGIN_MS,
      answer,
      over: decision.state === "ended" || decision.state === "expired",
      waiting: new Set(),
    };
    asked.set(decision.id, held);
    if (gaps !== gapsBefore && waits(held)) {
      // The answer's event may have been missed before the question was known.
      stale.add(projectId);
      readStale();
    }
    return Object.freeze({
      outcome: "stored",
      decisionId: decision.id,
      expiresAt: decision.expiresAt,
    });
  }

  async function ask(question: RunQuestion): Promise<RunQuestionStored> {
    asking += 1;
    try {
      return await store(question);
    } catch {
      log("A run's question was not sent.");
      return refused("unavailable");
    } finally {
      asking -= 1;
      if (asking === 0) {
        early.clear();
      }
    }
  }

  function answerOf(
    decisionId: DecisionId,
    signal: AbortSignal,
  ): Promise<RunAnswer | null> {
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve(null);
        return;
      }
      const question = asked.get(decisionId);
      if (question !== undefined && question.answer !== null) {
        resolve(question.answer);
        return;
      }
      const answered = (answer: RunAnswer) => {
        signal.removeEventListener("abort", stop);
        resolve(answer);
      };
      const stop = () => {
        question?.waiting.delete(answered);
        if (question?.over === true && question.waiting.size === 0) {
          asked.delete(decisionId);
        }
        resolve(null);
      };
      signal.addEventListener("abort", stop, { once: true });
      question?.waiting.add(answered);
    });
  }

  function reported(decision: Decision): void {
    const answer = answerIn(decision);
    const question = asked.get(decision.id);
    if (question === undefined) {
      if (answer !== null && asking > 0 && early.size < MAX_EARLY_ANSWERS) {
        early.set(decision.id, answer);
      }
      return;
    }
    if (answer === null) {
      question.over ||= decision.state !== "open";
      return;
    }
    if (question.answer !== null) {
      return;
    }
    question.answer = answer;
    const waiting = [...question.waiting];
    question.waiting.clear();
    for (const answered of waiting) {
      answered(answer);
    }
  }

  function runFinished(runId: RunId): void {
    for (const [decisionId, question] of asked) {
      if (question.runId === runId) {
        // Whoever still waits gets an answer that crossed the run's end.
        question.over = true;
        if (question.waiting.size === 0) {
          asked.delete(decisionId);
        }
      }
    }
  }

  // The reads after missed events.

  function stopRetry(): void {
    cancelRetry?.();
    cancelRetry = null;
  }

  function projectWaits(projectId: ProjectId): boolean {
    return [...asked.values()].some(
      (question) => question.projectId === projectId && waits(question),
    );
  }

  function readStale(): void {
    const online = link;
    if (closed || online === null || reading || cancelRetry !== null) {
      return;
    }
    for (const projectId of stale) {
      // Events that are missed while the read is on its way mark it again.
      stale.delete(projectId);
      if (projectWaits(projectId)) {
        reading = true;
        void read(projectId, online);
        return;
      }
    }
  }

  async function read(
    projectId: ProjectId,
    online: AbortController,
  ): Promise<void> {
    const result = await answerOnceReadsGoOn(account, () =>
      account.readWorkspaceData("listDecisions", { projectId }),
    ).catch(() => ({ ok: false, reason: "unavailable" }) as const);
    if (closed || link !== online) {
      return;
    }
    reading = false;
    if (isHeldBack(result)) {
      stale.add(projectId);
      readStale();
      return;
    }
    let reason = result.ok ? null : result.reason;
    if (result.ok) {
      const decisions = [
        ...result.value.openDecisions,
        ...result.value.closedDecisions,
      ];
      if (decisions.every((decision) => decision.projectId === projectId)) {
        decisions.forEach(reported);
      } else {
        reason = "failed";
      }
    }
    if (reason === null || reason === "not_found") {
      // Without the project, or without a membership of it, no answer comes.
      attempt = 0;
      readStale();
      return;
    }
    log(`The decisions of a waiting run did not load (${reason}).`);
    stale.add(projectId);
    cancelRetry = schedule(
      () => {
        cancelRetry = null;
        readStale();
      },
      workspaceRetryDelayMs(attempt, reason),
    );
    attempt += 1;
  }

  function disconnected(): void {
    link?.abort();
    link = null;
    reading = false;
    attempt = 0;
    stopRetry();
  }

  return Object.freeze({
    questions: Object.freeze({ ask, answerOf }),
    connected: () => {
      if (!closed) {
        link ??= new AbortController();
      }
    },
    disconnected,
    missed: () => {
      gaps += 1;
      for (const question of asked.values()) {
        if (waits(question)) {
          stale.add(question.projectId);
        }
      }
      readStale();
    },
    recheck: (projectId: ProjectId) => {
      stale.add(projectId);
      readStale();
    },
    reported,
    runFinished,
    forget: () => {
      disconnected();
      asked.clear();
      early.clear();
      stale.clear();
    },
    close: () => {
      closed = true;
      disconnected();
      asked.clear();
      early.clear();
      stale.clear();
    },
  });
}
