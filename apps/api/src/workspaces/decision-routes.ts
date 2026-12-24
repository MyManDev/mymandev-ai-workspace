import {
  answerDecision,
  type AnswerDecisionResult,
  createDecision,
  type CreateDecisionResult,
  type Database,
  listProjectDecisions,
} from "@mymandev/database";
import {
  type AnswerDecisionRequest,
  AnswerDecisionRequestSchema,
  type AnswerDecisionResponse,
  type CreateDecisionRequest,
  CreateDecisionRequestSchema,
  type CreateDecisionResponse,
  DECISION_ROUTES,
  type DecisionId,
  DecisionIdSchema,
  type DecisionListResponse,
  type ProjectId,
  type RunId,
  RunIdSchema,
} from "@mymandev/protocol";
import type { FastifyInstance } from "fastify";
import { authOf, lockActor } from "../auth/authenticate.ts";
import { ApiError } from "../errors.ts";
import { ProjectPathParamsSchema } from "./access.ts";
import {
  sendWorkspaceEvent,
  serverEventHeader,
  type WorkspaceEventHandler,
} from "./events.ts";

export type DecisionRouteOptions = Readonly<{
  database: Database;
  now: () => number;
  /** Gets `workspace.decision.created` and `workspace.decision.answered` after the commit. */
  onWorkspaceEvent: WorkspaceEventHandler;
}>;

/** The path parameters of `POST /projects/:projectId/runs/:runId/decisions`. */
const RunPathParamsSchema = ProjectPathParamsSchema.extend({
  runId: RunIdSchema,
});

/** The path parameters of `POST /projects/:projectId/decisions/:decisionId/answer`. */
const DecisionPathParamsSchema = ProjectPathParamsSchema.extend({
  decisionId: DecisionIdSchema,
});

/**
 * The answer to a refused question or answer (#43). An account that stopped
 * being an active member after the membership check gets the check's `404`.
 * A run or a project at its limit answers `409` with `decision_limit` and no
 * `Retry-After`, because no wait of a fixed length frees a place. Each
 * refusal of the database has its own case: one that it adds fails the type
 * check here.
 */
function refused(
  result:
    | Extract<CreateDecisionResult, { created: false }>
    | Extract<AnswerDecisionResult, { answered: false }>,
): ApiError {
  switch (result.refusal) {
    case "not_member":
      return new ApiError("not_found");
    case "not_found":
    case "forbidden":
    case "conflict":
    case "decision_limit":
      return new ApiError(result.refusal);
    default:
      return result satisfies never;
  }
}

/**
 * The decisions of a project (#43; the Project Manager accepted the scope and
 * the public contract change on 2026-12-24). Registered on a scope that
 * `requireProjectMember` protects, so a non-member, a removed member, and an
 * unknown, foreign, or malformed project ID get the same `404` before the
 * rest of the path and the body are validated, and the account limit of
 * every authenticated route applies.
 *
 * A question and an answer each run in one transaction that checks the
 * account and the device again (`lockActor`) and then decides in the database
 * (`createDecision`, `answerDecision`): only the account that owns the run's
 * agent, and only from the agent's host device. After the commit and before
 * the HTTP answer, the decision goes to the connections subscribed to its
 * workspace. So the members hear of a question before its device can report
 * `running -> awaiting_input`, and of an answer before the run goes on. A
 * request sent again gets the stored decision, and sends no event.
 *
 * No route writes an audit record, because a decision is not an
 * administrative action of ADR 0014, and an answer creates no grant.
 */
export function registerDecisionRoutes(
  project: FastifyInstance,
  options: DecisionRouteOptions,
): void {
  const { database, onWorkspaceEvent } = options;

  project.get(
    DECISION_ROUTES.listDecisions.path,
    { schema: { params: ProjectPathParamsSchema } },
    async (request): Promise<DecisionListResponse> => {
      const { userId } = authOf(request);
      const { projectId } = request.params as { projectId: ProjectId };
      const result = await listProjectDecisions(database, {
        actorUserId: userId,
        projectId,
        now: new Date(options.now()),
      });
      if (!result.listed) {
        throw new ApiError("not_found");
      }
      const { openDecisions, closedDecisions } = result;
      return { openDecisions, closedDecisions };
    },
  );

  project.post(
    DECISION_ROUTES.createDecision.path,
    {
      schema: {
        params: RunPathParamsSchema,
        body: CreateDecisionRequestSchema,
      },
    },
    async (request): Promise<CreateDecisionResponse> => {
      const auth = authOf(request);
      const { projectId, runId } = request.params as {
        projectId: ProjectId;
        runId: RunId;
      };
      const {
        clientEventId,
        question,
        choices = [],
      } = request.body as CreateDecisionRequest;
      const now = new Date(options.now());
      const { decision, duplicate, workspaceId } = await database.transaction(
        async (tx) => {
          await lockActor(tx, auth, now.getTime());
          const result = await createDecision(tx, {
            userId: auth.userId,
            deviceId: auth.deviceId,
            projectId,
            runId,
            clientEventId,
            question,
            choices,
            now,
          });
          if (!result.created) {
            throw refused(result);
          }
          return result;
        },
      );
      if (!duplicate) {
        sendWorkspaceEvent(request, onWorkspaceEvent, {
          ...serverEventHeader(workspaceId, now),
          type: "workspace.decision.created",
          payload: { decision },
        });
      }
      return { decision };
    },
  );

  project.post(
    DECISION_ROUTES.answerDecision.path,
    {
      schema: {
        params: DecisionPathParamsSchema,
        body: AnswerDecisionRequestSchema,
      },
    },
    async (request): Promise<AnswerDecisionResponse> => {
      const auth = authOf(request);
      const { projectId, decisionId } = request.params as {
        projectId: ProjectId;
        decisionId: DecisionId;
      };
      const { clientEventId, answer } = request.body as AnswerDecisionRequest;
      const now = new Date(options.now());
      const { decision, duplicate, workspaceId } = await database.transaction(
        async (tx) => {
          await lockActor(tx, auth, now.getTime());
          const result = await answerDecision(tx, {
            userId: auth.userId,
            deviceId: auth.deviceId,
            projectId,
            decisionId,
            clientEventId,
            answer,
            now,
          });
          if (!result.answered) {
            throw refused(result);
          }
          return result;
        },
      );
      if (!duplicate) {
        sendWorkspaceEvent(request, onWorkspaceEvent, {
          ...serverEventHeader(workspaceId, now),
          type: "workspace.decision.answered",
          payload: { decision },
        });
      }
      return { decision };
    },
  );
}
