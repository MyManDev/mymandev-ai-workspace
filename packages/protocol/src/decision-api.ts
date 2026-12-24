// The decisions of a project (#43; the Project Manager accepted the scope and
// this public contract change on 2026-12-24): a question that an agent's run
// asks, stored on the server, listed for the members, and answered once by
// the agent's owner. Every route needs an access token and starts with the
// project, as the run routes do (`RUN_ROUTES`): a project that does not exist
// and a project of a workspace that the account is not an active member of
// both answer `404` and `not_found`.
//
// - The question, the choices, and the answer are text of an agent and of a
//   person: always render them as text, never as markup or as links. The
//   question is an agent's, so it can say anything.
// - An answer gives no permission: it creates no grant, and no permission
//   check reads it (ADR 0015). A "yes" is only text for the agent.
// - A decision names people by their person row (ADR 0014), never by account,
//   and it never names a device (#110).

import * as z from "zod";
import type { ApiRoute } from "./auth-api.ts";
import { displayText, multilineText, UtcTimestampSchema } from "./entities.ts";
import {
  AgentIdSchema,
  DecisionIdSchema,
  EventIdSchema,
  MemberIdSchema,
  ProjectIdSchema,
  RunIdSchema,
} from "./ids.ts";
import type { ApiErrorCode } from "./model.ts";
import { DECISION_STATES, LIMITS, MAX_ANSWER_LIST_ITEMS } from "./model.ts";

function route(method: ApiRoute["method"], path: string): ApiRoute {
  return Object.freeze({ method, path });
}

/**
 * The decision routes (#43). Every path parameter is an ID, and no route
 * takes a query.
 */
export const DECISION_ROUTES = Object.freeze({
  /**
   * Every open decision of the project and its `RECENT_CLOSED_DECISIONS` most
   * recently closed ones. Any active member, also of an archived project.
   */
  listDecisions: route("GET", "/projects/:projectId/decisions"),
  /**
   * Stores a question of a run and answers `200` with the decision. Only the
   * account that owns the run's agent, only from the agent's host device, and
   * only while the run is `running`: the device stores the question first and
   * then reports `running -> awaiting_input` (ADR 0007).
   */
  createDecision: route("POST", "/projects/:projectId/runs/:runId/decisions"),
  /**
   * Stores the answer of an open decision and answers `200` with the
   * decision. Only the account that owns the run's agent, and only from the
   * agent's host device. The first stored answer is final.
   */
  answerDecision: route(
    "POST",
    "/projects/:projectId/decisions/:decisionId/answer",
  ),
});
export type DecisionRouteName = keyof typeof DECISION_ROUTES;

/** The codes that every decision route can answer. */
const COMMON_ERRORS = Object.freeze([
  "bad_request",
  "unauthorized",
  "rate_limited",
  "internal_error",
] as const satisfies readonly ApiErrorCode[]);

function errors(...codes: readonly ApiErrorCode[]): readonly ApiErrorCode[] {
  return Object.freeze([...COMMON_ERRORS, ...codes]);
}

/**
 * Every error code that each decision route can answer, with its status from
 * `API_ERROR_STATUS`: the common codes of the run routes, and `not_found` for
 * a non-member and for a project that does not exist. Beyond those, decided
 * in this order:
 *
 * - a question: `not_found` for a run that the project does not have;
 *   `forbidden` for a caller who does not own the run's agent, or a device
 *   that does not host it; then the stored decision, when this device already
 *   stored one for this run with the same `clientEventId`; `conflict` for a
 *   `clientEventId` that the device used for another run, a run that is not
 *   `running`, a disabled agent, or an archived project or workspace; then
 *   `decision_limit` for a count limit of `DECISION_COUNT_LIMITS`, without
 *   `Retry-After`;
 * - an answer: `not_found` for a decision that the project does not have;
 *   `forbidden` as above; then the stored decision, when its answer has the
 *   same `clientEventId`; `conflict` for a decision that is not open, a
 *   disabled agent, or an archived project or workspace.
 */
export const DECISION_ROUTE_ERRORS = Object.freeze({
  listDecisions: errors("not_found"),
  createDecision: errors(
    "not_found",
    "forbidden",
    "conflict",
    "decision_limit",
  ),
  answerDecision: errors("not_found", "forbidden", "conflict"),
} satisfies Record<DecisionRouteName, readonly ApiErrorCode[]>);

/**
 * How long a decision waits for its answer: 24 hours after the server stored
 * the question. The server sets `expiresAt`; a request carries no time.
 */
export const DECISION_LIFETIME_MS = 24 * 60 * 60_000;

/**
 * How many decisions there may be (#43):
 *
 * - `perRun`: at most 3 questions of one run over its lifetime.
 * - `openPerProject`: at most 100 open decisions in one project.
 *
 * A question over either answers `decision_limit`.
 */
export const DECISION_COUNT_LIMITS = Object.freeze({
  perRun: 3,
  openPerProject: 100,
} as const);

/** How many choices a question that has choices offers. */
export const DECISION_CHOICES = Object.freeze({ min: 2, max: 4 } as const);

/**
 * The choices of a question: none, or 2 to 4 different ones, each a single
 * line. They only help the person: the answer is text, and it may be one of
 * the choices or anything else.
 */
const DecisionChoicesSchema = z
  .array(displayText(LIMITS.decisionChoice))
  .max(DECISION_CHOICES.max)
  .superRefine((choices, ctx) => {
    if (choices.length > 0 && choices.length < DECISION_CHOICES.min) {
      ctx.addIssue({
        code: "custom",
        message: "A question has no choices, or at least two",
      });
    }
    if (new Set(choices).size !== choices.length) {
      ctx.addIssue({
        code: "custom",
        message: "The choices differ from each other",
      });
    }
  });

/** The answer of a decision: what was answered, by which person, and when. */
export const DecisionAnswerSchema = z.object({
  body: multilineText(LIMITS.decisionAnswer),
  memberId: MemberIdSchema,
  answeredAt: UtcTimestampSchema,
});
export type DecisionAnswer = z.infer<typeof DecisionAnswerSchema>;

/**
 * A decision as every member of its workspace sees it.
 *
 * `state` and `closedAt` are what the server worked out when it answered.
 * `closedAt` is null exactly while the decision is `open`. Otherwise it is
 * the time of the answer (`answered`), the time that the run finished
 * (`ended`, before `expiresAt`), or `expiresAt` (`expired`). An open decision
 * closes without a decision event at its `expiresAt`, and when its run
 * finishes before that. The reader reads the list again for the first,
 * because its own clock can be wrong. For the second, it closes the decision
 * itself when `agent.run.state_changed` reports the end of the run.
 */
export const DecisionSchema = z
  .object({
    id: DecisionIdSchema,
    projectId: ProjectIdSchema,
    /** The run that asks. */
    runId: RunIdSchema,
    /** The run's agent. */
    agentId: AgentIdSchema,
    question: multilineText(LIMITS.decisionQuestion),
    /** Empty for a question without choices. */
    choices: DecisionChoicesSchema,
    /** The one person who may answer: the agent's owner. */
    answererMemberId: MemberIdSchema,
    createdAt: UtcTimestampSchema,
    expiresAt: UtcTimestampSchema,
    state: z.enum(DECISION_STATES),
    closedAt: UtcTimestampSchema.nullable(),
    /** null without an answer. */
    answer: DecisionAnswerSchema.nullable(),
  })
  .superRefine((decision, ctx) => {
    const { answer, closedAt, state } = decision;
    if ((state === "answered") !== (answer !== null)) {
      ctx.addIssue({
        code: "custom",
        message: "A decision has an answer exactly when it is answered",
        path: ["answer"],
      });
      return;
    }
    if (answer !== null && answer.memberId !== decision.answererMemberId) {
      ctx.addIssue({
        code: "custom",
        message: "Only the named person answers",
        path: ["answer", "memberId"],
      });
    }
    // The timestamps have one fixed form, so they compare as text.
    const closes =
      state === "open"
        ? closedAt === null
        : state === "answered"
          ? closedAt === answer?.answeredAt
          : state === "expired"
            ? closedAt === decision.expiresAt
            : closedAt !== null && closedAt < decision.expiresAt;
    if (!closes) {
      ctx.addIssue({
        code: "custom",
        message: "The closing time does not fit the state",
        path: ["closedAt"],
      });
    }
  });
export type Decision = z.infer<typeof DecisionSchema>;

/**
 * The answer of `GET /projects/:projectId/decisions`, both lists read from
 * one snapshot. `openDecisions`: every open decision of the project, the most
 * recently created first. `closedDecisions`: the project's most recently
 * closed ones, the most recently closed first; the server sends
 * `RECENT_CLOSED_DECISIONS` (50) of them, and the schema accepts up to
 * `MAX_ANSWER_LIST_ITEMS`. A decision is listed once.
 */
export const DecisionListResponseSchema = z
  .object({
    openDecisions: z.array(DecisionSchema).max(MAX_ANSWER_LIST_ITEMS),
    closedDecisions: z.array(DecisionSchema).max(MAX_ANSWER_LIST_ITEMS),
  })
  .superRefine((list, ctx) => {
    const projectId = (list.openDecisions[0] ?? list.closedDecisions[0])
      ?.projectId;
    const seen = new Set<string>();
    const lists = [
      ["openDecisions", list.openDecisions, true],
      ["closedDecisions", list.closedDecisions, false],
    ] as const;
    for (const [key, decisions, open] of lists) {
      decisions.forEach((decision, index) => {
        if ((decision.state === "open") !== open) {
          ctx.addIssue({
            code: "custom",
            message: open
              ? "An open decision is open"
              : "A closed decision is not open",
            path: [key, index, "state"],
          });
        }
        if (decision.projectId !== projectId) {
          ctx.addIssue({
            code: "custom",
            message: "Every decision belongs to one project",
            path: [key, index, "projectId"],
          });
        }
        if (seen.has(decision.id)) {
          ctx.addIssue({
            code: "custom",
            message: "A decision is listed once",
            path: [key, index, "id"],
          });
        }
        seen.add(decision.id);
      });
    }
  });
export type DecisionListResponse = z.infer<typeof DecisionListResponseSchema>;

/**
 * `POST /projects/:projectId/runs/:runId/decisions`. The run and the project
 * are the path's; the agent, the person who answers, and the times are the
 * server's. Unknown keys are stripped.
 *
 * `clientEventId` is an ID that the device makes for this question, its
 * idempotency key, unique per device like the event ID of a
 * `chat.message.send`: the same request sent again after a lost answer gets
 * the stored decision, as it is by then, and stores and sends nothing. That
 * holds also when the text differs, so a new question needs a new ID.
 */
export const CreateDecisionRequestSchema = z.object({
  clientEventId: EventIdSchema,
  question: multilineText(LIMITS.decisionQuestion),
  /** Absent or empty for a question without choices. */
  choices: DecisionChoicesSchema.optional(),
});
export type CreateDecisionRequest = z.infer<typeof CreateDecisionRequestSchema>;

/**
 * The answer of `POST /projects/:projectId/runs/:runId/decisions`: the stored
 * decision. A new one is `open`; one that an earlier request with the same
 * `clientEventId` stored can be closed by now. The schema cannot see the
 * request, so the device checks that the decision names the run and the
 * project of the path and holds the question that it sent.
 */
export const CreateDecisionResponseSchema = z.object({
  decision: DecisionSchema,
});
export type CreateDecisionResponse = z.infer<
  typeof CreateDecisionResponseSchema
>;

/**
 * `POST /projects/:projectId/decisions/:decisionId/answer`. Unknown keys are
 * stripped; who answers is the calling account's person.
 *
 * `clientEventId` is an ID that the device makes for this answer: the same
 * request sent again after a lost answer gets the decision with the stored
 * answer, and every other answer to an answered decision gets `conflict`.
 */
export const AnswerDecisionRequestSchema = z.object({
  clientEventId: EventIdSchema,
  answer: multilineText(LIMITS.decisionAnswer),
});
export type AnswerDecisionRequest = z.infer<typeof AnswerDecisionRequestSchema>;

/**
 * The answer of `POST /projects/:projectId/decisions/:decisionId/answer`: the
 * decision, `answered`. The device checks that it is the decision of the path
 * and holds the answer that it sent.
 */
export const AnswerDecisionResponseSchema = z
  .object({ decision: DecisionSchema })
  .superRefine(({ decision }, ctx) => {
    if (decision.state !== "answered") {
      ctx.addIssue({
        code: "custom",
        message: "The decision has its answer",
        path: ["decision", "state"],
      });
    }
  });
export type AnswerDecisionResponse = z.infer<
  typeof AnswerDecisionResponseSchema
>;
