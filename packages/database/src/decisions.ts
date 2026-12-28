import {
  type AgentId,
  type Decision,
  DECISION_COUNT_LIMITS,
  DECISION_LIFETIME_MS,
  type DecisionId,
  type DecisionState,
  type DeviceId,
  type EventId,
  MAX_ANSWER_LIST_ITEMS,
  type MemberId,
  newId,
  type ProjectId,
  RECENT_CLOSED_DECISIONS,
  type RunId,
  type UserId,
  type WorkspaceId,
} from "@mymandev/protocol";
import { and, count, desc, eq, gt, isNull, lt, lte, sql } from "drizzle-orm";
import type { Database } from "./db.ts";
import { toDatabaseError, withDatabaseErrors } from "./errors.ts";
import {
  agentRuns,
  agents,
  decisions,
  projects,
  workspaceMembers,
  workspaces,
} from "./schema/index.ts";

// Decisions (#43; the Project Manager accepted the scope on 2026-12-24): the
// host device of a run's agent stores a question of the run, every member of
// the workspace reads it, and the agent's owner answers it once.
//
// - Only the account that owns the run's agent, and only from the agent's
//   host device, asks and answers, as for a run's creation (`src/runs.ts`).
//   The person whom the decision names is the owner's active person at the
//   time of the question.
// - A question comes only while the run is `running`: the device stores it
//   first and then reports `running -> awaiting_input` (ADR 0007). An answer
//   comes while the decision is open, whether that report arrived or not.
// - The state of a decision is never stored (`stateAt`). So a removal, a
//   device revocation, and an erasure, which cancel the run, end its open
//   decisions without a write here, and no timer runs for the end time.
// - A question and an answer each carry an event ID that the device made, the
//   idempotency key: a request sent again gets the stored decision, and
//   nothing is written.
// - An answer is text. It creates no grant, and no permission check reads it
//   (ADR 0015).
//
// Lock order, the order of `src/run-answers.ts`: after the account and the
// device that `lockActor` in the API locks first, the asking account's person
// (`workspace_members`) `FOR SHARE`, then the project (`projects`), then the
// agent (`agents`) `FOR SHARE`, then the run (`agent_runs`) `FOR SHARE`, and
// last the decision (`decisions`). A question locks the project
// `FOR NO KEY UPDATE`, as an agent's creation does, so that the questions of
// one project, and so of one run, are counted one after another. An answer
// locks the project `FOR SHARE` and the decision `FOR NO KEY UPDATE`: of two
// answers of one decision, the second waits for the first and finds its
// answer. A transition locks the person and the agent `FOR SHARE` and then
// the run `FOR NO KEY UPDATE`, and a revocation and a removal lock the agents
// before the runs (`src/cascade.ts`), so of an answer and the end of its run
// the second waits for the first at the agent or the run: either the answer
// is stored and stays, or the run has finished and the answer is `conflict`.

/** The unique index of one question per device and event ID. */
const EVENT_KEY = "decisions_device_client_event_key";

/** Whether a failure is the unique index of event IDs. */
function isEventClash(error: unknown): boolean {
  const failure = toDatabaseError(error);
  return failure.code === "23505" && failure.constraint === EVENT_KEY;
}

/**
 * The state of a decision at `now`, in a query that joins its run, the only
 * definition of it. An answer always wins. Otherwise the run's end and the
 * end time close the decision, whichever came first. A finished run never
 * leaves a decision open, also when the clock that finished it was ahead of
 * `now`.
 */
function stateAt(now: Date) {
  return sql<DecisionState>`case when ${decisions.answeredAt} is not null then 'answered' when ${lt(agentRuns.finishedAt, decisions.expiresAt)} then 'ended' when ${agentRuns.finishedAt} is not null or ${lte(decisions.expiresAt, now)} then 'expired' else 'open' end`;
}

/** When a decision that is not open closed. */
const closedAt = sql`case when ${decisions.answeredAt} is not null then ${decisions.answeredAt} when ${lt(agentRuns.finishedAt, decisions.expiresAt)} then ${agentRuns.finishedAt} else ${decisions.expiresAt} end`;

function decisionColumns(now: Date) {
  return {
    id: decisions.id,
    projectId: decisions.projectId,
    runId: decisions.runId,
    agentId: decisions.agentId,
    question: decisions.question,
    choices: decisions.choices,
    answererMemberId: decisions.answererMemberId,
    createdAt: decisions.createdAt,
    expiresAt: decisions.expiresAt,
    state: stateAt(now),
    closedAt: closedAt.mapWith(decisions.expiresAt),
    answer: decisions.answer,
    answeredByMemberId: decisions.answeredByMemberId,
    answeredAt: decisions.answeredAt,
  };
}

type DecisionRow = Readonly<{
  id: DecisionId;
  projectId: ProjectId;
  runId: RunId;
  agentId: AgentId;
  question: string;
  choices: string[];
  answererMemberId: MemberId;
  createdAt: Date;
  expiresAt: Date;
  state: DecisionState;
  closedAt: Date;
  answer: string | null;
  answeredByMemberId: MemberId | null;
  answeredAt: Date | null;
}>;

/** A decision in the protocol's form, which names no account and no device. */
function toDecision(row: DecisionRow): Decision {
  const { answer, answeredAt, answeredByMemberId, ...decision } = row;
  return {
    ...decision,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    closedAt: row.state === "open" ? null : row.closedAt.toISOString(),
    // The four answer columns are set together.
    answer:
      answer === null || answeredAt === null || answeredByMemberId === null
        ? null
        : {
            body: answer,
            memberId: answeredByMemberId,
            answeredAt: answeredAt.toISOString(),
          },
  };
}

/** A stored decision, as it is at `now`. */
async function readDecision(
  tx: Database,
  decisionId: DecisionId,
  now: Date,
): Promise<Decision> {
  const [row] = await tx
    .select(decisionColumns(now))
    .from(decisions)
    .innerJoin(agentRuns, eq(agentRuns.id, decisions.runId))
    .where(eq(decisions.id, decisionId));
  if (row === undefined) {
    // Nothing deletes a decision or a run.
    throw new Error("Invariant broken: a decision disappeared");
  }
  return toDecision(row);
}

/**
 * The account's active person in the project's workspace, locked `FOR SHARE`,
 * with the workspace; undefined without one, also for a project that does not
 * exist.
 */
async function lockMember(
  tx: Database,
  projectId: ProjectId,
  userId: UserId,
): Promise<
  Readonly<{ memberId: MemberId; workspaceId: WorkspaceId }> | undefined
> {
  // A project never moves to another workspace, so its workspace is read
  // before the person that the workspace names is locked.
  const [project] = await tx
    .select({ workspaceId: projects.workspaceId })
    .from(projects)
    .where(eq(projects.id, projectId));
  if (project === undefined) {
    return undefined;
  }
  const [person] = await tx
    .select({ id: workspaceMembers.id })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, project.workspaceId),
        eq(workspaceMembers.userId, userId),
        isNull(workspaceMembers.removedAt),
      ),
    )
    .for("share");
  return person === undefined
    ? undefined
    : { memberId: person.id, workspaceId: project.workspaceId };
}

/** Locks the project and tells whether it or its workspace is archived. */
async function lockProject(
  tx: Database,
  projectId: ProjectId,
  strength: "no key update" | "share",
): Promise<Readonly<{ archived: boolean }>> {
  const [place] = await tx
    .select({
      projectArchivedAt: projects.archivedAt,
      workspaceArchivedAt: workspaces.archivedAt,
    })
    .from(projects)
    .innerJoin(workspaces, eq(workspaces.id, projects.workspaceId))
    .where(eq(projects.id, projectId))
    .for(strength, { of: projects });
  if (place === undefined) {
    // Nothing deletes a project or a workspace.
    throw new Error("Invariant broken: a project lost its workspace");
  }
  return {
    archived:
      place.projectArchivedAt !== null || place.workspaceArchivedAt !== null,
  };
}

/** Locks the agent and then its run, each `FOR SHARE`. */
async function lockAgentAndRun(tx: Database, agentId: AgentId, runId: RunId) {
  const [agent] = await tx
    .select({
      ownerUserId: agents.ownerUserId,
      hostDeviceId: agents.hostDeviceId,
      disabledAt: agents.disabledAt,
    })
    .from(agents)
    .where(eq(agents.id, agentId))
    .for("share");
  const [run] = await tx
    .select({ state: agentRuns.state })
    .from(agentRuns)
    .where(eq(agentRuns.id, runId))
    .for("share");
  if (agent === undefined || run === undefined) {
    // Nothing deletes an agent or a run.
    throw new Error("Invariant broken: a run or its agent disappeared");
  }
  return { agent, run };
}

export type CreateDecisionInput = Readonly<{
  /** The asking account. It must own the run's agent. */
  userId: UserId;
  /** The asking device. It must be the host device of the run's agent. */
  deviceId: DeviceId;
  /** The project of the path; the run must be a run of it. */
  projectId: ProjectId;
  runId: RunId;
  /** The idempotency key per asking device. */
  clientEventId: EventId;
  /** As the protocol accepted it, from 1 to 2,000 characters; outside, the CHECK fails. */
  question: string;
  /** As the protocol accepted them: none, or 2 to 4. */
  choices: readonly string[];
  /** The server's time: the decision's `created_at`, 24 hours before its end. */
  now: Date;
}>;

/** Why a question was refused. Nothing was written. */
export type CreateDecisionRefusal =
  /**
   * The project does not exist, or the account is not an active member of
   * its workspace: one answer, so that a project ID cannot be probed.
   */
  | "not_member"
  /** The project has no run with this ID, also a run of another project. */
  | "not_found"
  /**
   * The account does not own the run's agent, or the asking device is not
   * the agent's host device.
   */
  | "forbidden"
  /**
   * The device used the event ID for a question of another run, the run is
   * not `running`, the project or its workspace is archived, or the agent is
   * disabled.
   */
  | "conflict"
  /** The run or the project is at its limit of `DECISION_COUNT_LIMITS`. */
  | "decision_limit";

export type CreateDecisionResult =
  | Readonly<{
      created: true;
      /**
       * Whether an earlier request stored the decision; then nothing was
       * written, and the workspace was told already.
       */
      duplicate: boolean;
      /** The workspace of the run's project, whose subscribers are told. */
      workspaceId: WorkspaceId;
      /** The stored decision: open, unless it is a duplicate that closed. */
      decision: Decision;
    }>
  | Readonly<{ created: false; refusal: CreateDecisionRefusal }>;

/**
 * Stores a question of a run in one transaction (#43). It decides in this
 * order:
 *
 * 1. It locks the account's active person in the project's workspace
 *    `FOR SHARE`; without one, also for a project that does not exist,
 *    `not_member`.
 * 2. It locks the project `FOR NO KEY UPDATE`. A run that the project does
 *    not have, also a run of another project, is `not_found`.
 * 3. It locks the run's agent and then the run, each `FOR SHARE`. A run whose
 *    agent the account does not own, or that the asking device does not host,
 *    is `forbidden`, before anything about the run's state is told.
 * 4. When the device already stored a question with this event ID for this
 *    run, it returns that decision as it is at `now`, as a duplicate, also
 *    when the text differs or the run moved on. One for another run is
 *    `conflict`.
 * 5. A run that is not `running`, an archived project or workspace, and a
 *    disabled agent are `conflict`.
 * 6. `decision_limit` when the run has `DECISION_COUNT_LIMITS.perRun`
 *    decisions, or the project `DECISION_COUNT_LIMITS.openPerProject` open
 *    ones.
 *
 * It then inserts the decision with a new ID, the account's person as the
 * one who answers, and `now` plus 24 hours as its end time. The caller sends
 * `workspace.decision.created` after the commit, unless it is a duplicate.
 * The insert runs in a savepoint: when the device stored the same event ID in
 * another project at the same time, it fails the unique index and is
 * `conflict`. Inside another transaction it all runs as a savepoint.
 */
export async function createDecision(
  db: Database,
  input: CreateDecisionInput,
): Promise<CreateDecisionResult> {
  const refused = (refusal: CreateDecisionRefusal): CreateDecisionResult => ({
    created: false,
    refusal,
  });
  return withDatabaseErrors(() =>
    db.transaction(async (tx): Promise<CreateDecisionResult> => {
      const member = await lockMember(tx, input.projectId, input.userId);
      if (member === undefined) {
        return refused("not_member");
      }
      const { archived } = await lockProject(
        tx,
        input.projectId,
        "no key update",
      );
      // The run's agent, read without a lock, names the agent row to lock;
      // a run never changes its agent.
      const [target] = await tx
        .select({ agentId: agentRuns.agentId })
        .from(agentRuns)
        .where(
          and(
            eq(agentRuns.id, input.runId),
            eq(agentRuns.projectId, input.projectId),
          ),
        );
      if (target === undefined) {
        return refused("not_found");
      }
      const { agentId } = target;
      const { agent, run } = await lockAgentAndRun(tx, agentId, input.runId);
      if (
        agent.ownerUserId !== input.userId ||
        agent.hostDeviceId !== input.deviceId
      ) {
        return refused("forbidden");
      }

      const [stored] = await tx
        .select({ id: decisions.id, runId: decisions.runId })
        .from(decisions)
        .where(
          and(
            eq(decisions.deviceId, input.deviceId),
            eq(decisions.clientEventId, input.clientEventId),
          ),
        );
      if (stored !== undefined) {
        return stored.runId === input.runId
          ? {
              created: true,
              duplicate: true,
              workspaceId: member.workspaceId,
              decision: await readDecision(tx, stored.id, input.now),
            }
          : refused("conflict");
      }
      if (run.state !== "running" || archived || agent.disabledAt !== null) {
        return refused("conflict");
      }

      const [ofRun] = await tx
        .select({ n: count() })
        .from(decisions)
        .where(eq(decisions.runId, input.runId));
      const [openOfProject] = await tx
        .select({ n: count() })
        .from(decisions)
        .innerJoin(agentRuns, eq(agentRuns.id, decisions.runId))
        .where(openIn(input.projectId, input.now));
      if (
        (ofRun?.n ?? 0) >= DECISION_COUNT_LIMITS.perRun ||
        (openOfProject?.n ?? 0) >= DECISION_COUNT_LIMITS.openPerProject
      ) {
        return refused("decision_limit");
      }

      const id = newId<DecisionId>();
      try {
        await tx.transaction((savepoint) =>
          savepoint.insert(decisions).values({
            id,
            projectId: input.projectId,
            runId: input.runId,
            agentId,
            deviceId: input.deviceId,
            clientEventId: input.clientEventId,
            question: input.question,
            choices: [...input.choices],
            answererUserId: input.userId,
            answererMemberId: member.memberId,
            createdAt: input.now,
            expiresAt: new Date(input.now.getTime() + DECISION_LIFETIME_MS),
          }),
        );
      } catch (error) {
        if (!isEventClash(error)) {
          throw error;
        }
        return refused("conflict");
      }
      return {
        created: true,
        duplicate: false,
        workspaceId: member.workspaceId,
        decision: await readDecision(tx, id, input.now),
      };
    }),
  );
}

/**
 * The open decisions of a project at `now`, in a query that joins their runs.
 * The end time is named apart from the state, so that the index serves it.
 */
function openIn(projectId: ProjectId, now: Date) {
  return and(
    eq(decisions.projectId, projectId),
    gt(decisions.expiresAt, now),
    sql`${stateAt(now)} = 'open'`,
  );
}

export type ListProjectDecisionsInput = Readonly<{
  /** The reading account, which must be an active member of the project's workspace. */
  actorUserId: UserId;
  projectId: ProjectId;
  /** The server's time, at which each state is worked out. */
  now: Date;
}>;

export type ListProjectDecisionsResult =
  | Readonly<{
      listed: true;
      /** Every open decision, the most recently created first. */
      openDecisions: Decision[];
      /** The `RECENT_CLOSED_DECISIONS` most recently closed ones, the last closed first. */
      closedDecisions: Decision[];
    }>
  | Readonly<{ listed: false; refusal: "not_found" }>;

/**
 * The project's open decisions and its most recently closed ones (#43): the
 * answer of `GET /projects/:projectId/decisions`. Any active member of the
 * project's workspace reads them, also of an archived project; a project that
 * does not exist and a project of a workspace that the account is not an
 * active member of, removed members included, give the same `not_found`.
 * Ties go to the higher ID. The membership check and both lists are read in
 * one read-only `REPEATABLE READ` transaction, from one snapshot and at one
 * `now`, so that a decision is listed once.
 */
export async function listProjectDecisions(
  db: Database,
  input: ListProjectDecisionsInput,
): Promise<ListProjectDecisionsResult> {
  const { actorUserId, now, projectId } = input;
  return withDatabaseErrors(() =>
    db.transaction(
      async (tx): Promise<ListProjectDecisionsResult> => {
        const [readable] = await tx
          .select({ id: projects.id })
          .from(projects)
          .innerJoin(
            workspaceMembers,
            and(
              eq(workspaceMembers.workspaceId, projects.workspaceId),
              eq(workspaceMembers.userId, actorUserId),
              isNull(workspaceMembers.removedAt),
            ),
          )
          .where(eq(projects.id, projectId));
        if (readable === undefined) {
          return { listed: false, refusal: "not_found" };
        }
        const open = await tx
          .select(decisionColumns(now))
          .from(decisions)
          .innerJoin(agentRuns, eq(agentRuns.id, decisions.runId))
          .where(openIn(projectId, now))
          .orderBy(desc(decisions.createdAt), desc(decisions.id))
          .limit(MAX_ANSWER_LIST_ITEMS);
        const closed = await tx
          .select(decisionColumns(now))
          .from(decisions)
          .innerJoin(agentRuns, eq(agentRuns.id, decisions.runId))
          .where(
            and(
              eq(decisions.projectId, projectId),
              sql`${stateAt(now)} <> 'open'`,
            ),
          )
          .orderBy(desc(closedAt), desc(decisions.id))
          .limit(RECENT_CLOSED_DECISIONS);
        return {
          listed: true,
          openDecisions: open.map(toDecision),
          closedDecisions: closed.map(toDecision),
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    ),
  );
}

export type AnswerDecisionInput = Readonly<{
  /** The answering account. It must own the run's agent. */
  userId: UserId;
  /** The answering device. It must be the host device of the run's agent. */
  deviceId: DeviceId;
  /** The project of the path; the decision must be one of it. */
  projectId: ProjectId;
  decisionId: DecisionId;
  /** The idempotency key of the answer. */
  clientEventId: EventId;
  /** As the protocol accepted it, from 1 to 4,000 characters; outside, the CHECK fails. */
  answer: string;
  /** The server's time: the decision's `answered_at`. */
  now: Date;
}>;

/** Why an answer was refused. Nothing was written. */
export type AnswerDecisionRefusal =
  /**
   * The project does not exist, or the account is not an active member of
   * its workspace: one answer, so that a project ID cannot be probed.
   */
  | "not_member"
  /** The project has no decision with this ID, also one of another project. */
  | "not_found"
  /**
   * The account does not own the run's agent, or the answering device is not
   * the agent's host device.
   */
  | "forbidden"
  /**
   * The decision is not open: it has another answer, its time ended, or its
   * run finished. Or the project or its workspace is archived, or the agent
   * is disabled.
   */
  | "conflict";

export type AnswerDecisionResult =
  | Readonly<{
      answered: true;
      /**
       * Whether an earlier request stored the answer; then nothing was
       * written, and the workspace was told already.
       */
      duplicate: boolean;
      /** The workspace of the decision's project, whose subscribers are told. */
      workspaceId: WorkspaceId;
      /** The decision with its answer. */
      decision: Decision;
    }>
  | Readonly<{ answered: false; refusal: AnswerDecisionRefusal }>;

/**
 * Stores the answer of a decision in one transaction (#43). It decides in
 * this order:
 *
 * 1. It locks the account's active person in the project's workspace
 *    `FOR SHARE`; without one, also for a project that does not exist,
 *    `not_member`.
 * 2. It locks the project `FOR SHARE`. A decision that the project does not
 *    have, also one of another project, is `not_found`.
 * 3. It locks the agent and then the run, each `FOR SHARE`, and then the
 *    decision `FOR NO KEY UPDATE`. A decision whose agent the account does
 *    not own, or that the answering device does not host, is `forbidden`.
 * 4. When the stored answer has this event ID, it returns the decision as a
 *    duplicate, also when the text differs.
 * 5. A decision that is not open, an archived project or workspace, and a
 *    disabled agent are `conflict`.
 *
 * It then sets the answer, the account's person, `now`, and the event ID,
 * which nothing changes afterwards. The caller sends
 * `workspace.decision.answered` after the commit, unless it is a duplicate.
 * Inside another transaction it runs as a savepoint.
 */
export async function answerDecision(
  db: Database,
  input: AnswerDecisionInput,
): Promise<AnswerDecisionResult> {
  const refused = (refusal: AnswerDecisionRefusal): AnswerDecisionResult => ({
    answered: false,
    refusal,
  });
  return withDatabaseErrors(() =>
    db.transaction(async (tx): Promise<AnswerDecisionResult> => {
      const member = await lockMember(tx, input.projectId, input.userId);
      if (member === undefined) {
        return refused("not_member");
      }
      const { archived } = await lockProject(tx, input.projectId, "share");
      // Read without a lock, to name the rows that are locked before the
      // decision; a decision never changes its run or its agent.
      const [target] = await tx
        .select({ agentId: decisions.agentId, runId: decisions.runId })
        .from(decisions)
        .where(
          and(
            eq(decisions.id, input.decisionId),
            eq(decisions.projectId, input.projectId),
          ),
        );
      if (target === undefined) {
        return refused("not_found");
      }
      const { agent } = await lockAgentAndRun(tx, target.agentId, target.runId);
      const [stored] = await tx
        .select({ answerClientEventId: decisions.answerClientEventId })
        .from(decisions)
        .where(eq(decisions.id, input.decisionId))
        .for("no key update");
      if (
        agent.ownerUserId !== input.userId ||
        agent.hostDeviceId !== input.deviceId
      ) {
        return refused("forbidden");
      }
      const { workspaceId } = member;
      const decision = await readDecision(tx, input.decisionId, input.now);
      if (stored?.answerClientEventId === input.clientEventId) {
        return { answered: true, duplicate: true, workspaceId, decision };
      }
      if (decision.state !== "open" || archived || agent.disabledAt !== null) {
        return refused("conflict");
      }

      await tx
        .update(decisions)
        .set({
          answer: input.answer,
          answeredByMemberId: member.memberId,
          answeredAt: input.now,
          answerClientEventId: input.clientEventId,
        })
        .where(eq(decisions.id, input.decisionId));
      return {
        answered: true,
        duplicate: false,
        workspaceId,
        decision: await readDecision(tx, input.decisionId, input.now),
      };
    }),
  );
}
