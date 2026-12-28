// The questions that an agent's run asks a person (#42, #43): types only. The
// host run supervisor uses `RunQuestions`, and the decision service of the
// main process (`decisions/service.ts`) implements it.
import type { DecisionId, ProjectId, RunId } from "@mymandev/protocol";

/**
 * Why `ask` gives no stored question. The model gets a fixed sentence for
 * each, never server text. `unavailable` can also mean that the question may
 * have been stored: the server's replies to it were lost.
 */
export type RunQuestionRefusal =
  | "decision_limit" // 409 decision_limit: 3 per run, or 100 open in the project
  | "conflict" // 409 conflict: the run is not running, the agent is disabled, or the project or workspace is archived
  | "forbidden" // 403
  | "not_found" // 404
  | "unavailable"; // not signed in, no connection, the server not reached, its replies lost, or an answer that is not the contract's

export interface RunQuestion {
  readonly projectId: ProjectId;
  readonly runId: RunId;
  /** Within LIMITS.decisionQuestion; the tool checks it before. */
  readonly question: string;
  /** Empty, or 2 to 4 different single lines within LIMITS.decisionChoice. */
  readonly choices: readonly string[];
}

export type RunQuestionStored =
  | {
      readonly outcome: "stored";
      readonly decisionId: DecisionId;
      /**
       * The server's `expiresAt`, to show it. Never compare it with this
       * device's clock: the wait is measured from the answer of `ask`.
       */
      readonly expiresAt: string;
    }
  | { readonly outcome: "refused"; readonly reason: RunQuestionRefusal };

export interface RunAnswer {
  readonly body: string;
  readonly answeredAt: string;
}

export interface RunQuestions {
  /**
   * Stores the question: one POST of `DECISION_ROUTES.createDecision`. The
   * service makes the `clientEventId` and may send the same request again
   * after a lost answer. Never rejects.
   */
  ask(question: RunQuestion): Promise<RunQuestionStored>;
  /**
   * The answer of a decision that `ask` stored, from `workspace.decision.answered`:
   * resolves as soon as the service has seen the answer, also when it came
   * before this call, or with null once `signal` aborts. Never rejects.
   * The supervisor aborts after `DECISION_LIFETIME_MS` from the answer of
   * `ask` and a margin of one minute (the run fails with `no_answer`, or with
   * `grant_check_unavailable` when it was answered and is held), on the
   * owner's stop, on a sign-out, and on a lost connection (first slice: the
   * run fails as today).
   */
  answerOf(
    decisionId: DecisionId,
    signal: AbortSignal,
  ): Promise<RunAnswer | null>;
}
