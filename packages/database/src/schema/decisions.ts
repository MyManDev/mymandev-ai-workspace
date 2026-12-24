import type {
  AgentId,
  DecisionId,
  DeviceId,
  EventId,
  MemberId,
  ProjectId,
  RunId,
  UserId,
} from "@mymandev/protocol";
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  pgTable,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { agentRuns, agents } from "./agents.ts";
import { createdAt, nullableTimestamp } from "./columns.ts";
import { devices } from "./identity.ts";
import { projects, workspaceMembers } from "./workspaces.ts";

/**
 * A question of an agent's run and its answer (#43). The agent's host device
 * stores the question; one named person, the agent's owner, answers it once.
 *
 * The row has no state: whether a decision is open, answered, expired, or
 * ended follows from its answer, its end time, and its run. So no removal,
 * cancellation, or timer writes to this table. After the insert, only the
 * four answer columns change, once and together.
 *
 * An answer is text. No permission check reads this table (ADR 0015).
 */
export const decisions = pgTable(
  "decisions",
  {
    id: uuid("id").primaryKey().$type<DecisionId>(),
    projectId: uuid("project_id")
      .notNull()
      .$type<ProjectId>()
      .references(() => projects.id, { onDelete: "restrict" }),
    runId: uuid("run_id")
      .notNull()
      .$type<RunId>()
      .references(() => agentRuns.id, { onDelete: "restrict" }),
    /** The run's agent, recorded for composite foreign keys. */
    agentId: uuid("agent_id")
      .notNull()
      .$type<AgentId>()
      .references(() => agents.id, { onDelete: "restrict" }),
    /** The asking device: the host device of the run's agent. */
    deviceId: uuid("device_id")
      .notNull()
      .$type<DeviceId>()
      .references(() => devices.id, { onDelete: "restrict" }),
    /** Idempotency key: the event ID that the device generated for the question. */
    clientEventId: uuid("client_event_id").notNull().$type<EventId>(),
    question: text("question").notNull(),
    /** Empty for a question without choices. */
    choices: text("choices").array().notNull(),
    /** The account of the named person: the owner of the run's agent. */
    answererUserId: uuid("answerer_user_id").notNull().$type<UserId>(),
    /** The named person, as the protocol shows it, also after it was removed. */
    answererMemberId: uuid("answerer_member_id").notNull().$type<MemberId>(),
    createdAt: createdAt(),
    /** The end time. An answer comes before it. */
    expiresAt: nullableTimestamp("expires_at").notNull(),
    answer: text("answer"),
    answeredByMemberId: uuid("answered_by_member_id").$type<MemberId>(),
    answeredAt: nullableTimestamp("answered_at"),
    /** Idempotency key: the event ID that the device generated for the answer. */
    answerClientEventId: uuid("answer_client_event_id").$type<EventId>(),
  },
  (t) => [
    // A device retry of the same question fails instead of creating a second.
    unique("decisions_device_client_event_key").on(t.deviceId, t.clientEventId),
    index("decisions_run_id_idx").on(t.runId),
    // The decisions of a project, and its open ones, whose end time is ahead.
    index("decisions_project_id_expires_at_idx").on(t.projectId, t.expiresAt),
    check(
      "decisions_question_length",
      sql`char_length(${t.question}) between 1 and 2000`,
    ),
    // None, or 2 to 4, each of 1 to 200 characters. The length of a choice
    // that is not there is null, which passes.
    check(
      "decisions_choices_check",
      sql`cardinality(${t.choices}) in (0, 2, 3, 4) and array_position(${t.choices}, null) is null and char_length(${t.choices}[1]) between 1 and 200 and char_length(${t.choices}[2]) between 1 and 200 and char_length(${t.choices}[3]) between 1 and 200 and char_length(${t.choices}[4]) between 1 and 200`,
    ),
    // A null answer passes the check.
    check(
      "decisions_answer_length",
      sql`char_length(${t.answer}) between 1 and 4000`,
    ),
    check(
      "decisions_answer_check",
      sql`num_nonnulls(${t.answer}, ${t.answeredByMemberId}, ${t.answeredAt}, ${t.answerClientEventId}) in (0, 4)`,
    ),
    // Only the named person answers.
    check(
      "decisions_answered_by_check",
      sql`${t.answeredByMemberId} = ${t.answererMemberId}`,
    ),
    check("decisions_expiry_check", sql`${t.expiresAt} > ${t.createdAt}`),
    check("decisions_answered_at_check", sql`${t.answeredAt} < ${t.expiresAt}`),
    // The run is a run of the agent.
    foreignKey({
      name: "decisions_run_agent_fk",
      columns: [t.runId, t.agentId],
      foreignColumns: [agentRuns.id, agentRuns.agentId],
    }).onDelete("restrict"),
    // The decision is recorded in the project of its agent, and so of its run.
    foreignKey({
      name: "decisions_agent_project_fk",
      columns: [t.agentId, t.projectId],
      foreignColumns: [agents.id, agents.projectId],
    }).onDelete("restrict"),
    // The asking device hosts the agent.
    foreignKey({
      name: "decisions_agent_host_device_fk",
      columns: [t.agentId, t.deviceId],
      foreignColumns: [agents.id, agents.hostDeviceId],
    }).onDelete("restrict"),
    // The named person is the agent's owner.
    foreignKey({
      name: "decisions_agent_owner_fk",
      columns: [t.agentId, t.answererUserId],
      foreignColumns: [agents.id, agents.ownerUserId],
    }).onDelete("restrict"),
    // The person belongs to the owner's account. That it is a person of the
    // project's workspace is the writer's rule, as for a chat message.
    foreignKey({
      name: "decisions_answerer_member_user_fk",
      columns: [t.answererMemberId, t.answererUserId],
      foreignColumns: [workspaceMembers.id, workspaceMembers.userId],
    }).onDelete("restrict"),
  ],
);
