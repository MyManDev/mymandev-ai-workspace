import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import {
  type AgentId,
  ChatHistoryResponseSchema,
  type DeviceId,
  type EventId,
  type MemberId,
  type MessageId,
  newId,
  PostRunAnswerResponseSchema,
  type ProjectId,
  type ProviderConnectionId,
  type RunId,
  type RunState,
  type UserId,
  type WorkspaceId,
} from "@mymandev/protocol";
import { count, eq } from "drizzle-orm";
import { recordRunTransition } from "./agent-activity.ts";
import { listChatMessages, postChatMessage } from "./chat.ts";
import type { Database } from "./db.ts";
import { revokeDevice } from "./device-revocation.ts";
import { createWorkspace } from "./membership.ts";
import { createProject } from "./projects.ts";
import { SERVER_ONLY, whileHeld } from "./race-testing.ts";
import {
  postRunAnswer,
  type PostRunAnswerInput,
  type PostRunAnswerResult,
} from "./run-answers.ts";
import { createRun } from "./runs.ts";
import {
  agentRuns,
  agents,
  conversations,
  devices,
  messages,
  projects,
  providerConnections,
  users,
  workspaceMembers,
  workspaces,
} from "./schema/index.ts";
import { createTestDatabase } from "./testing.ts";

let testDatabase: Awaited<ReturnType<typeof createTestDatabase>> | undefined;

function database(): Database {
  assert.ok(testDatabase, "the test database is created in before()");
  return testDatabase.db;
}

before(async () => {
  testDatabase = await createTestDatabase();
});

after(async () => {
  await testDatabase?.close();
});

const DAY_MS = 24 * 60 * 60_000;
const NOW = new Date("2026-11-27T12:00:00.000Z");
const LATER = new Date("2026-11-27T13:00:00.000Z");

type Account = Readonly<{ userId: UserId; deviceId: DeviceId }>;

async function addDevice(userId: UserId): Promise<DeviceId> {
  const deviceId = newId<DeviceId>();
  await database()
    .insert(devices)
    .values({
      id: deviceId,
      userId,
      label: "Laptop",
      platform: "linux",
      publicKey: randomBytes(32).toString("hex"),
      keyAlgorithm: "ed25519",
      lastSignInAt: NOW,
    });
  return deviceId;
}

async function account(name: string): Promise<Account> {
  const userId = newId<UserId>();
  await database().insert(users).values({ id: userId, displayName: name });
  return { userId, deviceId: await addDevice(userId) };
}

async function workspaceOf(owner: Account): Promise<WorkspaceId> {
  const result = await createWorkspace(database(), {
    ...owner,
    name: "Team",
    displayName: "Owner",
    now: new Date(NOW.getTime() - DAY_MS),
  });
  assert.ok(result.created);
  return result.membership.workspace.id;
}

async function join(workspaceId: WorkspaceId, who: Account): Promise<MemberId> {
  const id = newId<MemberId>();
  await database().insert(workspaceMembers).values({
    id,
    workspaceId,
    userId: who.userId,
    displayName: "Someone",
    role: "member",
    addedByUserId: who.userId,
    claimedAt: NOW,
  });
  return id;
}

async function projectOf(
  workspaceId: WorkspaceId,
  by: Account,
  name = "App",
): Promise<ProjectId> {
  const result = await createProject(database(), {
    workspaceId,
    userId: by.userId,
    name,
    now: NOW,
  });
  assert.ok(result.created, JSON.stringify(result));
  return result.project.id;
}

async function agentOf(projectId: ProjectId, owner: Account): Promise<AgentId> {
  const id = newId<AgentId>();
  await database().insert(agents).values({
    id,
    projectId,
    ownerUserId: owner.userId,
    hostDeviceId: owner.deviceId,
    name: "Builder",
    createdAt: NOW,
  });
  return id;
}

async function connectionOf(deviceId: DeviceId): Promise<ProviderConnectionId> {
  const id = newId<ProviderConnectionId>();
  await database()
    .insert(providerConnections)
    .values({ id, hostDeviceId: deviceId, kind: "claude", label: "Work" });
  return id;
}

/** A run of the agent, created by its owner on its host device, in `queued`. */
async function runOf(
  workspaceId: WorkspaceId,
  projectId: ProjectId,
  agentId: AgentId,
  owner: Account,
): Promise<RunId> {
  const posted = await postChatMessage(database(), {
    actor: { workspaceId, ...owner },
    projectId,
    eventId: newId<EventId>(),
    body: "Explain the build",
    now: NOW,
  });
  assert.ok(posted.posted, JSON.stringify(posted));
  const result = await createRun(database(), {
    ...owner,
    projectId,
    agentId,
    providerConnectionId: await connectionOf(owner.deviceId),
    inputMessageId: posted.message.id,
    now: NOW,
  });
  assert.ok(result.created, JSON.stringify(result));
  return result.run.id;
}

/** Moves a run as its agent's host device. */
async function move(
  workspaceId: WorkspaceId,
  host: Account,
  agentId: AgentId,
  runId: RunId,
  previousState: RunState,
  state: RunState,
) {
  const result = await recordRunTransition(database(), {
    actor: { workspaceId, ...host },
    agentId,
    runId,
    eventId: newId<EventId>(),
    previousState,
    state,
    occurredAt: NOW,
    now: LATER,
  });
  assert.ok(result.recorded && !result.duplicate, JSON.stringify(result));
}

/** A workspace, a project, an agent of its owner, and a run in `running`. */
async function setUp() {
  const owner = await account("Owner");
  const workspaceId = await workspaceOf(owner);
  const projectId = await projectOf(workspaceId, owner);
  const agentId = await agentOf(projectId, owner);
  const runId = await runOf(workspaceId, projectId, agentId, owner);
  await move(workspaceId, owner, agentId, runId, "queued", "running");
  const request: PostRunAnswerInput = {
    ...owner,
    projectId,
    runId,
    body: "The build uses Vite.\n\tIt runs in CI.",
    now: LATER,
  };
  return { owner, workspaceId, projectId, agentId, runId, request };
}

function posted(result: PostRunAnswerResult) {
  assert.ok(result.posted, JSON.stringify(result));
  return result;
}

function refusal(result: PostRunAnswerResult): string {
  assert.ok(!result.posted, JSON.stringify(result));
  return result.refusal;
}

async function messageCount(projectId: ProjectId): Promise<number> {
  const [row] = await database()
    .select({ n: count() })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(eq(conversations.projectId, projectId));
  return row?.n ?? 0;
}

async function answerOf(runId: RunId) {
  const [row] = await database()
    .select({ answerMessageId: agentRuns.answerMessageId })
    .from(agentRuns)
    .where(eq(agentRuns.id, runId));
  assert.ok(row !== undefined);
  return row.answerMessageId;
}

test("the host device of a running run posts its answer: a message of the agent in the project's chat, numbered after the input, linked to the run", async () => {
  const { owner, workspaceId, projectId, agentId, runId, request } =
    await setUp();
  const result = posted(await postRunAnswer(database(), request));
  assert.equal(result.workspaceId, workspaceId);
  assert.deepEqual(result.message, {
    id: result.message.id,
    projectId,
    seq: 2,
    author: { kind: "agent", agentId },
    body: request.body,
    createdAt: LATER.toISOString(),
  });
  PostRunAnswerResponseSchema.parse({ message: result.message });
  assert.equal(await answerOf(runId), result.message.id);

  const [row] = await database()
    .select()
    .from(messages)
    .where(eq(messages.id, result.message.id));
  assert.ok(row !== undefined);
  assert.equal(row.authorAgentId, agentId);
  assert.equal(row.authorUserId, null);
  assert.equal(row.authorMemberId, null);
  assert.equal(row.senderDeviceId, owner.deviceId);
  assert.equal(row.clientEventId, null);

  // The history shows it as the agent's message, as every member reads it.
  const page = await listChatMessages(database(), {
    actorUserId: owner.userId,
    projectId,
    limit: 50,
  });
  assert.ok(page.listed);
  ChatHistoryResponseSchema.parse({ messages: page.messages });
  assert.deepEqual(page.messages[0], result.message);

  // The run can then complete as before.
  await move(workspaceId, owner, agentId, runId, "running", "completed");
});

test("a run has one answer: a second is a conflict, also with another body, and nothing more is written", async () => {
  const { projectId, runId, request } = await setUp();
  const first = posted(await postRunAnswer(database(), request));
  assert.equal(
    refusal(
      await postRunAnswer(database(), { ...request, body: "Something else" }),
    ),
    "conflict",
  );
  assert.equal(refusal(await postRunAnswer(database(), request)), "conflict");
  assert.equal(await answerOf(runId), first.message.id);
  assert.equal(await messageCount(projectId), 2);
});

test("only a running run gets an answer: queued, awaiting_input, and every finished state are conflicts", async () => {
  const { owner, workspaceId, projectId, agentId, request } = await setUp();
  const queued = await runOf(workspaceId, projectId, agentId, owner);
  assert.equal(
    refusal(await postRunAnswer(database(), { ...request, runId: queued })),
    "conflict",
  );
  const before = await messageCount(projectId);
  await move(
    workspaceId,
    owner,
    agentId,
    request.runId,
    "running",
    "awaiting_input",
  );
  assert.equal(refusal(await postRunAnswer(database(), request)), "conflict");
  await move(
    workspaceId,
    owner,
    agentId,
    request.runId,
    "awaiting_input",
    "running",
  );
  await move(
    workspaceId,
    owner,
    agentId,
    request.runId,
    "running",
    "completed",
  );
  assert.equal(refusal(await postRunAnswer(database(), request)), "conflict");
  await move(workspaceId, owner, agentId, queued, "queued", "failed");
  assert.equal(
    refusal(await postRunAnswer(database(), { ...request, runId: queued })),
    "conflict",
  );
  assert.equal(await messageCount(projectId), before);
  assert.equal(await answerOf(request.runId), null);
});

test("a project that does not exist, an account that is not a member, and a removed member are not_member", async () => {
  const { owner, workspaceId, request } = await setUp();
  assert.equal(
    refusal(
      await postRunAnswer(database(), {
        ...request,
        projectId: newId<ProjectId>(),
      }),
    ),
    "not_member",
  );
  const stranger = await account("Stranger");
  assert.equal(
    refusal(await postRunAnswer(database(), { ...request, ...stranger })),
    "not_member",
  );
  const member = await account("Member");
  const memberId = await join(workspaceId, member);
  await database()
    .update(workspaceMembers)
    .set({ removedAt: NOW, removedByUserId: owner.userId })
    .where(eq(workspaceMembers.id, memberId));
  assert.equal(
    refusal(await postRunAnswer(database(), { ...request, ...member })),
    "not_member",
  );
});

test("a run that the project does not have is not_found: unknown, or a run of another project", async () => {
  const { owner, workspaceId, request } = await setUp();
  assert.equal(
    refusal(
      await postRunAnswer(database(), { ...request, runId: newId<RunId>() }),
    ),
    "not_found",
  );
  const otherProject = await projectOf(workspaceId, owner, "Other");
  assert.equal(
    refusal(
      await postRunAnswer(database(), { ...request, projectId: otherProject }),
    ),
    "not_found",
  );
  assert.equal(await answerOf(request.runId), null);
});

test("only the agent's owner on the agent's host device answers: another member, the workspace's owner of a member's agent, and another device of the owner are forbidden, before the run's state", async () => {
  const { owner, workspaceId, projectId, request } = await setUp();
  const member = await account("Member");
  await join(workspaceId, member);
  assert.equal(
    refusal(await postRunAnswer(database(), { ...request, ...member })),
    "forbidden",
  );
  const secondDevice = await addDevice(owner.userId);
  assert.equal(
    refusal(
      await postRunAnswer(database(), { ...request, deviceId: secondDevice }),
    ),
    "forbidden",
  );

  // A member's agent: the workspace's owner may not answer for it.
  const membersAgent = await agentOf(projectId, member);
  const membersRun = await runOf(workspaceId, projectId, membersAgent, member);
  assert.equal(
    refusal(await postRunAnswer(database(), { ...request, runId: membersRun })),
    "forbidden",
  );
  // Forbidden comes before the state: the member's run is still queued.
  assert.equal(
    refusal(
      await postRunAnswer(database(), {
        ...request,
        ...member,
        runId: membersRun,
      }),
    ),
    "conflict",
  );
  assert.equal(await answerOf(request.runId), null);
});

test("a disabled agent, an archived project, and an archived workspace are conflicts, and nothing is written", async () => {
  const { workspaceId, projectId, agentId, runId, request } = await setUp();
  const before = await messageCount(projectId);
  await database()
    .update(agents)
    .set({ disabledAt: NOW })
    .where(eq(agents.id, agentId));
  assert.equal(refusal(await postRunAnswer(database(), request)), "conflict");
  await database()
    .update(agents)
    .set({ disabledAt: null })
    .where(eq(agents.id, agentId));

  await database()
    .update(projects)
    .set({ archivedAt: NOW })
    .where(eq(projects.id, projectId));
  assert.equal(refusal(await postRunAnswer(database(), request)), "conflict");
  await database()
    .update(projects)
    .set({ archivedAt: null })
    .where(eq(projects.id, projectId));

  await database()
    .update(workspaces)
    .set({ archivedAt: NOW })
    .where(eq(workspaces.id, workspaceId));
  assert.equal(refusal(await postRunAnswer(database(), request)), "conflict");
  await database()
    .update(workspaces)
    .set({ archivedAt: null })
    .where(eq(workspaces.id, workspaceId));

  assert.equal(await messageCount(projectId), before);
  assert.equal(await answerOf(runId), null);
  posted(await postRunAnswer(database(), request));
});

test("a revoked host device cancels the run, so its answer is a conflict", async () => {
  const { owner, request } = await setUp();
  await revokeDevice(database(), {
    ...owner,
    reason: "lost",
    now: LATER,
    actorUserId: owner.userId,
    actorDeviceId: owner.deviceId,
  });
  assert.equal(refusal(await postRunAnswer(database(), request)), "conflict");
});

test("inside another transaction, an answer rolls back with it", async () => {
  const { projectId, runId, request } = await setUp();
  const before = await messageCount(projectId);
  await assert.rejects(
    database().transaction(async (tx) => {
      posted(await postRunAnswer(tx, request));
      throw new Error("roll back");
    }),
    /roll back/,
  );
  assert.equal(await messageCount(projectId), before);
  assert.equal(await answerOf(runId), null);
  posted(await postRunAnswer(database(), request));
});

test("the table keeps a message the answer of one run at most, and refuses an unknown message", async () => {
  const { owner, workspaceId, projectId, agentId, runId, request } =
    await setUp();
  const answer = posted(await postRunAnswer(database(), request)).message;
  const other = await runOf(workspaceId, projectId, agentId, owner);
  const rejectsWith = async (
    write: () => Promise<unknown>,
    code: string,
    constraint: string,
  ) => {
    await assert.rejects(write(), (error: unknown) => {
      assert.ok(error instanceof Error);
      const cause = error.cause as
        { code?: string; constraint?: string } | undefined;
      assert.equal(cause?.code, code);
      assert.equal(cause?.constraint, constraint);
      return true;
    });
  };
  await rejectsWith(
    () =>
      database()
        .update(agentRuns)
        .set({ answerMessageId: answer.id })
        .where(eq(agentRuns.id, other)),
    "23505",
    "agent_runs_answer_message_id_key",
  );
  await rejectsWith(
    () =>
      database()
        .update(agentRuns)
        .set({ answerMessageId: newId<MessageId>() })
        .where(eq(agentRuns.id, other)),
    "23503",
    "agent_runs_answer_message_id_messages_id_fk",
  );
  assert.equal(await answerOf(runId), answer.id);
  assert.equal(await answerOf(other), null);
});

test(
  "of two concurrent answers of one run, the second waits at the run and is a conflict",
  SERVER_ONLY,
  async () => {
    const { projectId, runId, request } = await setUp();
    let first: PostRunAnswerResult | undefined;
    const { result, waitedOn } = await whileHeld(
      testDatabase,
      async (tx) => {
        first = await postRunAnswer(tx, request);
      },
      () => postRunAnswer(database(), request),
    );
    assert.ok(first?.posted);
    assert.deepEqual(result, { posted: false, refusal: "conflict" });
    assert.deepEqual(waitedOn, ["agent_runs"]);
    assert.equal(await answerOf(runId), first.message.id);
    assert.equal(await messageCount(projectId), 2);
  },
);

test(
  "an answer waits at the run for the run's completion and is then a conflict",
  SERVER_ONLY,
  async () => {
    const { owner, workspaceId, agentId, runId, request } = await setUp();
    const { result, waitedOn } = await whileHeld(
      testDatabase,
      (tx) =>
        recordRunTransition(tx, {
          actor: { workspaceId, ...owner },
          agentId,
          runId,
          eventId: newId<EventId>(),
          previousState: "running",
          state: "completed",
          occurredAt: NOW,
          now: LATER,
        }),
      () => postRunAnswer(database(), request),
    );
    assert.deepEqual(result, { posted: false, refusal: "conflict" });
    assert.deepEqual(waitedOn, ["agent_runs"]);
  },
);

test(
  "an answer waits at the agent for a device revocation and is then a conflict",
  SERVER_ONLY,
  async () => {
    const { owner, request } = await setUp();
    const { result, waitedOn } = await whileHeld(
      testDatabase,
      (tx) =>
        revokeDevice(tx, {
          ...owner,
          reason: "lost",
          now: NOW,
          actorUserId: owner.userId,
          actorDeviceId: owner.deviceId,
        }),
      () => postRunAnswer(database(), request),
    );
    assert.deepEqual(result, { posted: false, refusal: "conflict" });
    assert.deepEqual(waitedOn, ["agents"]);
  },
);
