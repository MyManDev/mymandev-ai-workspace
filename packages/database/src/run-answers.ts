import {
  type ChatMessage,
  type DeviceId,
  type MessageId,
  newId,
  type ProjectId,
  type RunId,
  type UserId,
  type WorkspaceId,
} from "@mymandev/protocol";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "./db.ts";
import { withDatabaseErrors } from "./errors.ts";
import {
  agentRuns,
  agents,
  conversations,
  messages,
  projects,
  workspaceMembers,
  workspaces,
} from "./schema/index.ts";

// The answer of a run (#30; Project Manager decision of 2026-11-26, a public
// contract change approved by the Project Manager on 2026-11-27): the host
// device of a run's agent posts the run's answer to the project's chat as a
// message of the agent, once, while the run is `running`.
//
// - Only the account that owns the run's agent, and only from the agent's
//   host device, as for a run's creation (`src/runs.ts`): the message is the
//   agent's, and only that device runs the agent. The table keeps an agent's
//   message on its host device with `messages_agent_host_device_fk`.
// - Once per run: `agent_runs.answer_message_id` is set once and never
//   changed, and `agent_runs_answer_message_id_key` keeps a message the
//   answer of one run at most.
// - Only while the run is `running`: the host device posts the answer before
//   it sends `running -> completed`. A run in any other state, finished or
//   not, gets no answer.
// - An agent's message has no account, no person, and no event ID: it is
//   numbered in the chat as any message is.
//
// Lock order, the orders of `src/runs.ts`, `src/agent-activity.ts`, and
// `src/chat.ts` joined: after the account and the device that `lockActor` in
// the API locks first, the asking account's person (`workspace_members`)
// `FOR SHARE`, then the project (`projects`) `FOR SHARE`, then the agent
// (`agents`) `FOR SHARE`, then the run (`agent_runs`) `FOR NO KEY UPDATE`,
// the lock of its update, and last the chat (`conversations`) through the
// `UPDATE` of `last_seq`. A transition locks the person and the agent
// `FOR SHARE` and then the run, so of an answer and a transition of one run
// the second waits for the first at the run and decides on the state that
// the first left. Two answers of one run meet at the run as well: the second
// finds the answer of the first and is `conflict`. A device revocation and a
// removal disable the agent and cancel its runs, locking the agents before
// the runs (`src/cascade.ts`), so either one commits first and the answer
// finds the agent disabled, or it waits for the answer. A post locks the
// person, the project, and then the chat, the same order.

export type PostRunAnswerInput = Readonly<{
  /** The asking account. It must own the run's agent. */
  userId: UserId;
  /** The asking device. It must be the host device of the run's agent. */
  deviceId: DeviceId;
  /** The project of the path; the run must be a run of it. */
  projectId: ProjectId;
  runId: RunId;
  /** As the protocol accepted it, from 1 to 16,000 characters; outside, the CHECK fails. */
  body: string;
  /** The server's time: the message's `created_at`. */
  now: Date;
}>;

/** Why an answer was refused. Nothing was written. */
export type PostRunAnswerRefusal =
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
   * The run is not `running`, it already has its answer, the project or its
   * workspace is archived, or the agent is disabled.
   */
  | "conflict";

export type PostRunAnswerResult =
  | Readonly<{
      posted: true;
      /** The workspace of the run's project, whose subscribers are told. */
      workspaceId: WorkspaceId;
      /** The stored message, written by the run's agent. */
      message: ChatMessage;
    }>
  | Readonly<{ posted: false; refusal: PostRunAnswerRefusal }>;

/**
 * Posts the answer of a run in one transaction (#30). It decides in this
 * order:
 *
 * 1. It locks the account's active person in the project's workspace
 *    `FOR SHARE`; without one, also for a project that does not exist,
 *    `not_member`.
 * 2. It locks the project `FOR SHARE`, then the run's agent `FOR SHARE`, and
 *    then the run `FOR NO KEY UPDATE`. A run that the project does not have,
 *    also a run of another project, is `not_found`.
 * 3. A run whose agent the account does not own, or that the asking device
 *    does not host, is `forbidden`, before anything about the run's state is
 *    told.
 * 4. A run that is not `running`, a run that already has its answer, an
 *    archived project or workspace, and a disabled agent are `conflict`.
 *
 * It then numbers the message in the project's chat with
 * `UPDATE conversations SET last_seq = last_seq + 1 ... RETURNING`, inserts
 * it with the run's agent as `author_agent_id`, the agent's host device as
 * `sender_device_id`, no account, no person, no event ID, and `now` as
 * `created_at`, and sets the run's `answer_message_id` to it. The caller
 * sends the message's `chat.message.created` after the commit. Inside
 * another transaction it runs as a savepoint.
 */
export async function postRunAnswer(
  db: Database,
  input: PostRunAnswerInput,
): Promise<PostRunAnswerResult> {
  const refused = (refusal: PostRunAnswerRefusal): PostRunAnswerResult => ({
    posted: false,
    refusal,
  });
  return withDatabaseErrors(() =>
    db.transaction(async (tx): Promise<PostRunAnswerResult> => {
      // A project never moves to another workspace, so its workspace is
      // read before the person that the workspace names is locked.
      const [project] = await tx
        .select({ workspaceId: projects.workspaceId })
        .from(projects)
        .where(eq(projects.id, input.projectId));
      if (project === undefined) {
        return refused("not_member");
      }
      const [person] = await tx
        .select({ id: workspaceMembers.id })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, project.workspaceId),
            eq(workspaceMembers.userId, input.userId),
            isNull(workspaceMembers.removedAt),
          ),
        )
        .for("share");
      if (person === undefined) {
        return refused("not_member");
      }
      const [place] = await tx
        .select({
          projectArchivedAt: projects.archivedAt,
          workspaceArchivedAt: workspaces.archivedAt,
          conversationId: conversations.id,
        })
        .from(projects)
        .innerJoin(workspaces, eq(workspaces.id, projects.workspaceId))
        .leftJoin(
          conversations,
          and(
            eq(conversations.projectId, projects.id),
            eq(conversations.kind, "project"),
          ),
        )
        .where(eq(projects.id, input.projectId))
        .for("share", { of: projects });
      if (place === undefined) {
        // Nothing deletes a project or a workspace.
        throw new Error("Invariant broken: a project lost its workspace");
      }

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
      const [agent] = await tx
        .select({
          ownerUserId: agents.ownerUserId,
          hostDeviceId: agents.hostDeviceId,
          disabledAt: agents.disabledAt,
        })
        .from(agents)
        .where(eq(agents.id, target.agentId))
        .for("share");
      if (agent === undefined) {
        // `agent_runs.agent_id` references the agent.
        throw new Error("Invariant broken: a run lost its agent");
      }
      const [run] = await tx
        .select({
          state: agentRuns.state,
          answerMessageId: agentRuns.answerMessageId,
        })
        .from(agentRuns)
        .where(eq(agentRuns.id, input.runId))
        .for("no key update");
      if (run === undefined) {
        // Nothing deletes a run.
        throw new Error("Invariant broken: a run disappeared");
      }
      // Only the owner, and only on the agent's host device, as for a run's
      // creation (#75).
      if (
        agent.ownerUserId !== input.userId ||
        agent.hostDeviceId !== input.deviceId
      ) {
        return refused("forbidden");
      }
      if (
        run.state !== "running" ||
        run.answerMessageId !== null ||
        place.projectArchivedAt !== null ||
        place.workspaceArchivedAt !== null ||
        agent.disabledAt !== null
      ) {
        return refused("conflict");
      }
      const { conversationId } = place;
      if (conversationId === null) {
        // Creating a project creates its chat in the same transaction.
        throw new Error("Invariant broken: a project has no chat");
      }

      const [numbered] = await tx
        .update(conversations)
        .set({ lastSeq: sql`${conversations.lastSeq} + 1` })
        .where(eq(conversations.id, conversationId))
        .returning({ seq: conversations.lastSeq });
      if (numbered === undefined) {
        throw new Error("The locked project's chat is missing");
      }
      const message: ChatMessage = {
        id: newId<MessageId>(),
        projectId: input.projectId,
        seq: numbered.seq,
        author: { kind: "agent", agentId: target.agentId },
        body: input.body,
        createdAt: input.now.toISOString(),
      };
      await tx.insert(messages).values({
        id: message.id,
        conversationId,
        seq: message.seq,
        authorAgentId: target.agentId,
        senderDeviceId: agent.hostDeviceId,
        body: message.body,
        createdAt: input.now,
      });
      await tx
        .update(agentRuns)
        .set({ answerMessageId: message.id })
        .where(eq(agentRuns.id, input.runId));
      return { posted: true, workspaceId: project.workspaceId, message };
    }),
  );
}
