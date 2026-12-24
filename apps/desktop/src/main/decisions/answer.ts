// What a person's answer to a decision needs before it is sent (#43): a text
// that the protocol takes, and an account and a device that may answer. The
// server checks all of it again and decides.
import {
  type AgentListItem,
  AnswerDecisionRequestSchema,
  type Decision,
  NOT_BLANK_PATTERN,
} from "@mymandev/protocol";
import type { AnswerDecisionRefusal } from "../../shared/ipc-contract.ts";
import type { WorkspaceActionFailure } from "../api-actions.ts";
import { agentHost, type GrantViewer } from "../permissions/grant-actions.ts";

/** A carriage return, alone or before a line feed, which the protocol refuses. */
const LINE_BREAK = /\r\n?/gu;
const NOT_BLANK = new RegExp(NOT_BLANK_PATTERN.source, NOT_BLANK_PATTERN.flags);

export type PreparedAnswer =
  | { readonly kind: "ready"; readonly answer: string }
  | {
      readonly kind: "refused";
      readonly reason: "blank" | "too_long" | "invalid_characters";
    };

/**
 * Turns the text that a person typed, or the choice that they picked, into
 * the answer of the request, as `prepareMessageBody` does for a chat
 * message: a carriage return becomes a line feed, and the protocol's schema
 * decides about everything else.
 */
export function prepareAnswer(text: string): PreparedAnswer {
  const answer = text.replace(LINE_BREAK, "\n");
  const parsed = AnswerDecisionRequestSchema.shape.answer.safeParse(answer);
  if (parsed.success) {
    return Object.freeze({ kind: "ready", answer: parsed.data });
  }
  const reason = parsed.error.issues.some((issue) => issue.code === "too_big")
    ? "too_long"
    : NOT_BLANK.test(answer)
      ? "invalid_characters"
      : "blank";
  return Object.freeze({ kind: "refused", reason });
}

/** Whether a decision's agent is the viewer's, and what keeps it from answering. */
export interface DecisionAccess {
  readonly ownedByMe: boolean;
  /** Null when the viewer may answer the decision while it is open. */
  readonly refusal: "not_owner" | "not_hosted_here" | "disabled" | null;
}

/**
 * What `viewer` may do with `decision`: only the agent's owner answers, on
 * the agent's host device, while the agent is enabled. An agent that
 * `agents`, the project's agents, does not hold, or whose host device is not
 * known, is not hosted here. Nothing but the refusal leaves this function.
 */
export function decisionAccess(
  decision: Decision,
  agents: readonly AgentListItem[],
  viewer: GrantViewer,
): DecisionAccess {
  const ownedByMe =
    viewer.ownMemberId !== null &&
    decision.answererMemberId === viewer.ownMemberId;
  if (!ownedByMe) {
    return Object.freeze({ ownedByMe, refusal: "not_owner" });
  }
  const agent = agents.find(({ id }) => id === decision.agentId);
  if (agent === undefined || agentHost(agent, viewer) !== "here") {
    return Object.freeze({ ownedByMe, refusal: "not_hosted_here" });
  }
  return Object.freeze({
    ownedByMe,
    refusal: agent.disabledAt === null ? null : "disabled",
  });
}

/**
 * Each failure of the write and what the person is told: the codes of
 * `DECISION_ROUTE_ERRORS.answerDecision` have their own refusal, and
 * `unknown` leaves open whether the answer was stored.
 */
export const ANSWER_OUTCOMES = Object.freeze({
  invalid: "invalid",
  too_soon: "too_soon",
  not_signed_in: "not_signed_in",
  unavailable: "unavailable",
  forbidden: "forbidden",
  not_found: "not_found",
  conflict: "conflict",
  already_member: "failed",
  invitation_invalid: "failed",
  join_requests_closed: "failed",
  workspace_not_found: "failed",
  device_too_new: "failed",
  unclaimed_limit: "failed",
  project_limit: "failed",
  repository_limit: "failed",
  grant_limit: "failed",
  provider_connection_limit: "failed",
  rate_limited: "rate_limited",
  unknown: "unknown",
  failed: "failed",
} satisfies Record<WorkspaceActionFailure, AnswerDecisionRefusal | "unknown">);
