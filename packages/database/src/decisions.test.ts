import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import {
  type AgentId,
  AnswerDecisionResponseSchema,
  CreateDecisionResponseSchema,
  type DecisionId,
  DecisionListResponseSchema,
  type DeviceId,
  type EventId,
  type MemberId,
  newId,
  newUuidV7,
  type PermissionGrantId,
  type ProjectId,
  type RepositoryId,
  type RunId,
  type RunState,
  type UserId,
  type WorkspaceId,
} from "@mymandev/protocol";
import { count, eq } from "drizzle-orm";
import { eraseAccount } from "./account-erasure.ts";
import { recordRunTransition } from "./agent-activity.ts";
import { disableAgent } from "./agents.ts";
import type { Database } from "./db.ts";
import {
  answerDecision,
  type AnswerDecisionInput,
  type AnswerDecisionResult,
  createDecision,
  type CreateDecisionInput,
  type CreateDecisionResult,
  listProjectDecisions,
} from "./decisions.ts";
import { revokeDevice } from "./device-revocation.ts";
import { DatabaseError, withDatabaseErrors } from "./errors.ts";
import { createWorkspace } from "./membership.ts";
import { leaveWorkspace } from "./people.ts";
import { createProject } from "./projects.ts";
import { SERVER_ONLY, whileHeld } from "./race-testing.ts";
import { removeRepository } from "./repositories.ts";
import {
  agentRuns,
  agents,
  decisions,
  devices,
  permissionGrants,
  projects,
  repositories,
  userIdentities,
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

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const NOW = new Date("2026-12-24T12:00:00.000Z");
/** `NOW` plus `ms`. */
const at = (ms: number) => new Date(NOW.getTime() + ms);
const LATER = at(HOUR_MS);
/** The end time of a decision that was stored at `NOW`. */
const EXPIRES = at(DAY_MS);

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

let nextSubject = 9_700_000;

/** An account with one device and a GitHub identity, as a sign-in creates them. */
async function account(name: string): Promise<Account> {
  const userId = newId<UserId>();
  await database().insert(users).values({ id: userId, displayName: name });
  nextSubject += 1;
  await database()
    .insert(userIdentities)
    .values({
      id: newUuidV7(),
      userId,
      identityProvider: "github",
      subject: String(nextSubject),
      login: `user-${String(nextSubject)}`,
      accountCreatedAt: at(-1_000 * DAY_MS),
      lastSignInAt: NOW,
    });
  return { userId, deviceId: await addDevice(userId) };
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

/** A run of the agent in `state`, `running` unless the test says so. */
async function runOf(
  projectId: ProjectId,
  agentId: AgentId,
  owner: Account,
  values: Partial<typeof agentRuns.$inferInsert> = {},
): Promise<RunId> {
  const id = newId<RunId>();
  await database()
    .insert(agentRuns)
    .values({
      id,
      agentId,
      projectId,
      requestedByUserId: owner.userId,
      state: "running",
      createdAt: NOW,
      ...values,
    });
  return id;
}

/**
 * A workspace with its owner and a member, a project, an agent of the member,
 * and a running run of it. The member asks and answers, so the workspace's
 * owner is an account without a right to either.
 */
async function setUp() {
  const owner = await account("Owner");
  const created = await createWorkspace(database(), {
    ...owner,
    name: "Team",
    displayName: "Owner",
    now: at(-DAY_MS),
  });
  assert.ok(created.created);
  const workspaceId = created.membership.workspace.id;
  const member = await account("Member");
  const memberId = await join(workspaceId, member);
  const projectId = await projectOf(workspaceId, owner);
  const agentId = await agentOf(projectId, member);
  const runId = await runOf(projectId, agentId, member);
  const question: CreateDecisionInput = {
    ...member,
    projectId,
    runId,
    clientEventId: newId<EventId>(),
    question: "Which database?\n\tThe tests need one.",
    choices: ["SQLite", "PostgreSQL"],
    now: NOW,
  };
  /** Moves the run as its agent's host device. */
  const move = (
    previousState: RunState,
    state: RunState,
    now: Date = LATER,
    db: Database = database(),
  ) =>
    recordRunTransition(db, {
      actor: { workspaceId, ...member },
      agentId,
      runId,
      eventId: newId<EventId>(),
      previousState,
      state,
      occurredAt: now,
      now,
    });
  return {
    owner,
    workspaceId,
    member,
    memberId,
    projectId,
    agentId,
    runId,
    question,
    move,
  };
}

function created(result: CreateDecisionResult) {
  assert.ok(result.created, JSON.stringify(result));
  return result;
}

function answered(result: AnswerDecisionResult) {
  assert.ok(result.answered, JSON.stringify(result));
  return result;
}

function refusal(result: CreateDecisionResult | AnswerDecisionResult): string {
  assert.ok("refusal" in result, JSON.stringify(result));
  return result.refusal;
}

const ask = (input: CreateDecisionInput) => createDecision(database(), input);
const reply = (input: AnswerDecisionInput) => answerDecision(database(), input);

/** A set-up with one stored question, and an answer to it. */
async function setUpAsked() {
  const world = await setUp();
  const { decision } = created(await ask(world.question));
  const answer: AnswerDecisionInput = {
    ...world.member,
    projectId: world.projectId,
    decisionId: decision.id,
    clientEventId: newId<EventId>(),
    answer: "PostgreSQL.\nIt is what the server uses.",
    now: LATER,
  };
  return { ...world, decision, answer };
}

async function list(projectId: ProjectId, reader: Account, now: Date) {
  const result = await listProjectDecisions(database(), {
    actorUserId: reader.userId,
    projectId,
    now,
  });
  assert.ok(result.listed);
  const { openDecisions, closedDecisions } = result;
  // The protocol accepts what the server lists.
  DecisionListResponseSchema.parse({ openDecisions, closedDecisions });
  return { openDecisions, closedDecisions };
}

/** The one decision of a project, as the list shows it at `now`. */
async function only(projectId: ProjectId, reader: Account, now: Date) {
  const { openDecisions, closedDecisions } = await list(projectId, reader, now);
  const [decision, ...more] = [...openDecisions, ...closedDecisions];
  assert.ok(decision !== undefined && more.length === 0);
  return decision;
}

async function decisionCount(projectId: ProjectId): Promise<number> {
  const [row] = await database()
    .select({ n: count() })
    .from(decisions)
    .where(eq(decisions.projectId, projectId));
  return row?.n ?? 0;
}

async function rowOf(id: DecisionId) {
  const [row] = await database()
    .select()
    .from(decisions)
    .where(eq(decisions.id, id));
  assert.ok(row !== undefined);
  return row;
}

test("the host device of a running run stores a question: an open decision for 24 hours that names the agent's owner as the one who answers", async () => {
  const { member, memberId, workspaceId, projectId, agentId, runId, question } =
    await setUp();
  const result = created(await ask(question));
  assert.equal(result.duplicate, false);
  assert.equal(result.workspaceId, workspaceId);
  assert.deepEqual(result.decision, {
    id: result.decision.id,
    projectId,
    runId,
    agentId,
    question: question.question,
    choices: ["SQLite", "PostgreSQL"],
    answererMemberId: memberId,
    createdAt: NOW.toISOString(),
    expiresAt: EXPIRES.toISOString(),
    state: "open",
    closedAt: null,
    answer: null,
  });
  CreateDecisionResponseSchema.parse({ decision: result.decision });
  const row = await rowOf(result.decision.id);
  assert.equal(row.deviceId, member.deviceId);
  assert.equal(row.answererUserId, member.userId);
  assert.equal(row.clientEventId, question.clientEventId);
  // The server makes the ID; the device's event ID is only the key.
  assert.notEqual(String(row.id), String(question.clientEventId));

  const without = created(
    await ask({ ...question, clientEventId: newId<EventId>(), choices: [] }),
  );
  assert.deepEqual(without.decision.choices, []);
});

test("a question sent again with the same event ID gets the stored decision as it is by then and stores nothing, also with another text and after the run moved on", async () => {
  const { member, projectId, question, move, decision, answer } =
    await setUpAsked();
  const again = created(await ask({ ...question, now: LATER }));
  assert.equal(again.duplicate, true);
  assert.deepEqual(again.decision, decision);
  assert.deepEqual(
    created(await ask({ ...question, question: "Another?", choices: [] }))
      .decision,
    decision,
  );

  assert.ok((await move("running", "awaiting_input")).recorded);
  assert.deepEqual(created(await ask(question)).decision, decision);
  const { decision: withAnswer } = answered(await reply(answer));
  const closed = created(await ask({ ...question, now: LATER }));
  assert.equal(closed.duplicate, true);
  assert.deepEqual(closed.decision, withAnswer);
  assert.equal(await decisionCount(projectId), 1);

  // A question of another run needs an event ID of its own.
  const otherAgent = await agentOf(projectId, member);
  const other = await runOf(projectId, otherAgent, member);
  assert.equal(refusal(await ask({ ...question, runId: other })), "conflict");
  assert.equal(await decisionCount(projectId), 1);
});

test("only a running run asks: queued, awaiting_input, and every finished state are conflicts", async () => {
  const { member, projectId, agentId, question } = await setUp();
  for (const state of [
    "queued",
    "awaiting_input",
    "completed",
    "failed",
    "cancelled",
  ] as const) {
    const finished = state !== "queued" && state !== "awaiting_input";
    const runId = await runOf(projectId, agentId, member, {
      state,
      finishedAt: finished ? NOW : null,
    });
    assert.equal(refusal(await ask({ ...question, runId })), "conflict", state);
  }
  assert.equal(await decisionCount(projectId), 0);
});

test("a project that does not exist, a stranger, and a removed member are not_member for a question and an answer, and not_found for the list", async () => {
  const { workspaceId, owner, projectId, question, answer } =
    await setUpAsked();
  const stranger = await account("Stranger");
  const former = await account("Former");
  const formerId = await join(workspaceId, former);
  await database()
    .update(workspaceMembers)
    .set({ removedAt: NOW, removedByUserId: owner.userId })
    .where(eq(workspaceMembers.id, formerId));
  const nowhere = { projectId: newId<ProjectId>() };
  for (const other of [stranger, former, nowhere]) {
    assert.equal(refusal(await ask({ ...question, ...other })), "not_member");
    assert.equal(refusal(await reply({ ...answer, ...other })), "not_member");
  }
  for (const [reader, project] of [
    [stranger, projectId],
    [former, projectId],
    [owner, nowhere.projectId],
  ] as const) {
    assert.deepEqual(
      await listProjectDecisions(database(), {
        actorUserId: reader.userId,
        projectId: project,
        now: LATER,
      }),
      { listed: false, refusal: "not_found" },
    );
  }
});

test("a run or a decision that the project does not have is not_found: unknown, or of another project", async () => {
  const { workspaceId, owner, question, answer } = await setUpAsked();
  assert.equal(
    refusal(await ask({ ...question, runId: newId<RunId>() })),
    "not_found",
  );
  assert.equal(
    refusal(await reply({ ...answer, decisionId: newId<DecisionId>() })),
    "not_found",
  );
  const projectId = await projectOf(workspaceId, owner, "Other");
  assert.equal(refusal(await ask({ ...question, projectId })), "not_found");
  assert.equal(refusal(await reply({ ...answer, projectId })), "not_found");
});

test("only the agent's owner on the agent's host device asks and answers: the workspace's owner and another device of the agent's owner are forbidden, also with the event ID of a stored request", async () => {
  const { owner, member, question, answer, decision } = await setUpAsked();
  const secondDevice = { deviceId: await addDevice(member.userId) };
  const fresh = { ...question, clientEventId: newId<EventId>() };
  for (const other of [owner, secondDevice]) {
    assert.equal(refusal(await ask({ ...fresh, ...other })), "forbidden");
    assert.equal(refusal(await ask({ ...question, ...other })), "forbidden");
    assert.equal(refusal(await reply({ ...answer, ...other })), "forbidden");
  }
  assert.equal((await rowOf(decision.id)).answer, null);
  answered(await reply(answer));
  for (const other of [owner, secondDevice]) {
    assert.equal(refusal(await reply({ ...answer, ...other })), "forbidden");
  }
});

test("a disabled agent, an archived project, and an archived workspace are conflicts for a question and an answer; the members still read the list", async () => {
  const { owner, workspaceId, projectId, agentId, question, answer, decision } =
    await setUpAsked();
  const db = database();
  const refused = async (label: string) => {
    const fresh = { ...question, clientEventId: newId<EventId>() };
    assert.equal(refusal(await ask(fresh)), "conflict", label);
    assert.equal(refusal(await reply(answer)), "conflict", label);
    assert.deepEqual(await only(projectId, owner, LATER), decision, label);
  };
  const set = async (
    archivedAt: Date | null,
    which: "project" | "workspace",
  ) =>
    which === "project"
      ? db
          .update(projects)
          .set({ archivedAt })
          .where(eq(projects.id, projectId))
      : db
          .update(workspaces)
          .set({ archivedAt })
          .where(eq(workspaces.id, workspaceId));
  const disable = async (disabledAt: Date | null) =>
    db.update(agents).set({ disabledAt }).where(eq(agents.id, agentId));

  await disable(NOW);
  await refused("a disabled agent");
  await disable(null);
  for (const which of ["project", "workspace"] as const) {
    await set(NOW, which);
    await refused(`an archived ${which}`);
    await set(null, which);
  }
  assert.equal(await decisionCount(projectId), 1);
  answered(await reply(answer));
});

test("a run asks at most 3 questions, closed ones included, and a repeated one is not refused by the limit", async () => {
  const { member, projectId, agentId, question, answer } = await setUpAsked();
  answered(await reply(answer));
  for (let index = 0; index < 2; index += 1) {
    created(await ask({ ...question, clientEventId: newId<EventId>() }));
  }
  const fourth = { ...question, clientEventId: newId<EventId>() };
  assert.equal(refusal(await ask(fourth)), "decision_limit");
  assert.equal(created(await ask(question)).duplicate, true);
  assert.equal(await decisionCount(projectId), 3);
  const otherRun = await runOf(projectId, agentId, member);
  created(await ask({ ...fourth, runId: otherRun }));
});

test("a project has at most 100 open decisions; one that is answered, expired, or ended makes room", async () => {
  const world = await setUpAsked();
  const { workspaceId, owner, member, memberId, projectId, agentId } = world;
  const { question, answer } = world;
  /** Stored directly, `ageMs` before `LATER`, each by a run of its own. */
  const store = async (amount: number, ageMs: number) => {
    const runs = Array.from({ length: amount }, () => newId<RunId>());
    await database()
      .insert(agentRuns)
      .values(
        runs.map((id) => ({
          id,
          agentId,
          projectId,
          requestedByUserId: member.userId,
          state: "running" as const,
          createdAt: NOW,
        })),
      );
    await database()
      .insert(decisions)
      .values(
        runs.map((runId) => ({
          id: newId<DecisionId>(),
          projectId,
          runId,
          agentId,
          deviceId: member.deviceId,
          clientEventId: newId<EventId>(),
          question: "Which one?",
          choices: [],
          answererUserId: member.userId,
          answererMemberId: memberId,
          createdAt: new Date(LATER.getTime() - ageMs),
          expiresAt: new Date(LATER.getTime() - ageMs + DAY_MS),
        })),
      );
    return runs;
  };
  // Expired ones do not count.
  await store(3, DAY_MS);
  // One is answered below, one leaves its time first, and one run ends.
  const [endingRun] = await store(97, HOUR_MS);
  await store(1, DAY_MS - 1);
  assert.ok(endingRun !== undefined);
  const runId = await runOf(projectId, agentId, member);
  const next = async (now: Date) =>
    ask({ ...question, runId, clientEventId: newId<EventId>(), now });

  created(await next(LATER));
  assert.equal((await list(projectId, owner, LATER)).openDecisions.length, 100);
  assert.equal(refusal(await next(LATER)), "decision_limit");
  // Another project of the workspace has its own limit.
  const elsewhere = await projectOf(workspaceId, owner, "Other");
  const itsRun = await runOf(
    elsewhere,
    await agentOf(elsewhere, member),
    member,
  );
  created(
    await ask({
      ...question,
      projectId: elsewhere,
      runId: itsRun,
      clientEventId: newId<EventId>(),
      now: LATER,
    }),
  );

  answered(await reply(answer));
  created(await next(LATER));
  assert.equal(refusal(await next(LATER)), "decision_limit");
  await database()
    .update(agentRuns)
    .set({ state: "failed", finishedAt: LATER })
    .where(eq(agentRuns.id, endingRun));
  created(await next(LATER));
  const full = await runOf(projectId, agentId, member);
  const again = {
    ...question,
    runId: full,
    clientEventId: newId<EventId>(),
  };
  assert.equal(refusal(await ask({ ...again, now: LATER })), "decision_limit");
  // One millisecond later the oldest open one expired.
  created(await ask({ ...again, now: new Date(LATER.getTime() + 1) }));
});

test("the agent's owner answers an open decision once: the answer, the person, and the time are stored, and every member reads them", async () => {
  const { owner, memberId, workspaceId, projectId, decision, answer, move } =
    await setUpAsked();
  assert.ok((await move("running", "awaiting_input")).recorded);
  const result = answered(await reply(answer));
  assert.equal(result.duplicate, false);
  assert.equal(result.workspaceId, workspaceId);
  assert.deepEqual(result.decision, {
    ...decision,
    state: "answered",
    closedAt: LATER.toISOString(),
    answer: {
      body: answer.answer,
      memberId,
      answeredAt: LATER.toISOString(),
    },
  });
  AnswerDecisionResponseSchema.parse({ decision: result.decision });
  assert.deepEqual(await only(projectId, owner, LATER), result.decision);
  assert.equal(
    (await rowOf(decision.id)).answerClientEventId,
    answer.clientEventId,
  );
});

test("the first stored answer is final: the same event ID gets it back, any other answer is a conflict, also after the time ended and after the run failed", async () => {
  const { owner, projectId, decision, answer, move } = await setUpAsked();
  const first = answered(await reply(answer));
  const row = await rowOf(decision.id);
  const repeats = async (now: Date) => {
    const again = answered(
      await reply({ ...answer, answer: "Something else", now }),
    );
    assert.equal(again.duplicate, true);
    assert.deepEqual(again.decision, first.decision);
    assert.equal(
      refusal(await reply({ ...answer, clientEventId: newId<EventId>(), now })),
      "conflict",
    );
  };
  await repeats(LATER);
  assert.ok((await move("running", "failed", at(2 * HOUR_MS))).recorded);
  await repeats(at(2 * HOUR_MS));
  await repeats(at(2 * DAY_MS));
  assert.deepEqual(await rowOf(decision.id), row);
  assert.deepEqual(
    await only(projectId, owner, at(2 * DAY_MS)),
    first.decision,
  );
});

test("of two answers sent at the same time, exactly one is stored", async () => {
  const { decision, answer } = await setUpAsked();
  const results = await Promise.all(
    ["First", "Second"].map((text) =>
      reply({ ...answer, answer: text, clientEventId: newId<EventId>() }),
    ),
  );
  const [stored, ...more] = results.filter((result) => result.answered);
  assert.ok(stored !== undefined && more.length === 0);
  assert.deepEqual(
    results.filter((result) => !result.answered),
    [{ answered: false, refusal: "conflict" }],
  );
  assert.equal(
    (await rowOf(decision.id)).answer,
    answered(stored).decision.answer?.body,
  );
});

test("a decision is answered up to its last millisecond; at its end time it is expired and a conflict", async () => {
  const late = await setUpAsked();
  assert.equal(
    (await only(late.projectId, late.owner, at(DAY_MS - 1))).state,
    "open",
  );
  assert.equal(
    refusal(await reply({ ...late.answer, now: EXPIRES })),
    "conflict",
  );
  const expired = await only(late.projectId, late.owner, EXPIRES);
  assert.deepEqual(expired, {
    ...late.decision,
    state: "expired",
    closedAt: EXPIRES.toISOString(),
  });
  // The device reports the missing answer afterwards; the state stays.
  assert.ok((await late.move("running", "failed", EXPIRES)).recorded);
  assert.deepEqual(
    await only(late.projectId, late.owner, at(2 * DAY_MS)),
    expired,
  );

  const inTime = await setUpAsked();
  answered(await reply({ ...inTime.answer, now: at(DAY_MS - 1) }));
});

test("a run that finishes ends its open decision at that time, and an answer is then a conflict", async () => {
  for (const state of ["completed", "failed", "cancelled"] as const) {
    const { owner, projectId, decision, answer, move } = await setUpAsked();
    assert.ok((await move("running", state, LATER)).recorded);
    assert.equal(refusal(await reply(answer)), "conflict", state);
    for (const now of [LATER, at(2 * DAY_MS)]) {
      assert.deepEqual(await only(projectId, owner, now), {
        ...decision,
        state: "ended",
        closedAt: LATER.toISOString(),
      });
    }
  }
});

test("a run that finished by a clock ahead of the reader's leaves no decision open", async () => {
  const { owner, projectId, runId, answer, decision } = await setUpAsked();
  await database()
    .update(agentRuns)
    .set({ state: "failed", finishedAt: at(DAY_MS + 1) })
    .where(eq(agentRuns.id, runId));
  const now = at(DAY_MS - 1);
  assert.equal(refusal(await reply({ ...answer, now })), "conflict");
  assert.deepEqual(await only(projectId, owner, now), {
    ...decision,
    state: "expired",
    closedAt: EXPIRES.toISOString(),
  });
});

test("the list shows every open decision, the newest first, and the 50 last closed ones, the last closed first, of this project only", async () => {
  const { workspaceId, owner, member, memberId, projectId, agentId } =
    await setUp();
  const store = async (
    values: Partial<typeof decisions.$inferInsert>,
    finishedAt: Date | null = null,
    project = projectId,
    agent = agentId,
  ): Promise<DecisionId> => {
    const runId = await runOf(project, agent, member, {
      state: finishedAt === null ? "awaiting_input" : "cancelled",
      finishedAt,
    });
    const id = newId<DecisionId>();
    await database()
      .insert(decisions)
      .values({
        id,
        projectId: project,
        runId,
        agentId: agent,
        deviceId: member.deviceId,
        clientEventId: newId<EventId>(),
        question: "Which one?",
        choices: [],
        answererUserId: member.userId,
        answererMemberId: memberId,
        createdAt: NOW,
        expiresAt: EXPIRES,
        ...values,
      });
    return id;
  };
  const answeredAt = (when: Date) => ({
    answer: "This one",
    answeredByMemberId: memberId,
    answeredAt: when,
    answerClientEventId: newId<EventId>(),
  });
  const now = at(10 * HOUR_MS);
  const expiredAt = (hours: number) => ({
    createdAt: at(hours * HOUR_MS - DAY_MS),
    expiresAt: at(hours * HOUR_MS),
  });

  const older = await store({});
  const newer = await store({ createdAt: LATER, expiresAt: at(DAY_MS + 1) });
  const sameTime = await store({});
  // Closed in three ways, at 1 to 50 minutes.
  const closed: DecisionId[] = [];
  for (let minute = 1; minute <= 47; minute += 1) {
    closed.push(await store(answeredAt(at(minute * 60_000))));
  }
  closed.push(await store({}, at(48 * 60_000)));
  closed.push(await store(expiredAt(1)));
  closed.push(await store(answeredAt(at(2 * HOUR_MS)), at(3 * HOUR_MS)));
  closed.push(await store({}, at(4 * HOUR_MS)));
  closed.push(await store(expiredAt(5)));
  const elsewhere = await projectOf(workspaceId, owner, "Other");
  await store({}, null, elsewhere, await agentOf(elsewhere, member));

  const listed = await list(projectId, owner, now);
  assert.deepEqual(
    listed.openDecisions.map(({ id }) => id),
    [newer, sameTime, older],
  );
  assert.equal(closed.length, 52);
  assert.deepEqual(
    listed.closedDecisions.map(({ id }) => id),
    [...closed].reverse().slice(0, 50),
  );
  assert.deepEqual(
    listed.closedDecisions.slice(0, 5).map(({ state }) => state),
    ["expired", "ended", "answered", "expired", "ended"],
  );
});

test("an answer changes no grant: none is created, and the agent's grants stay as they were", async () => {
  const { member, projectId, agentId, question } = await setUp();
  const repositoryId = newId<RepositoryId>();
  await database().insert(repositories).values({
    id: repositoryId,
    projectId,
    name: "app",
    createdByUserId: member.userId,
  });
  const grant = {
    projectId,
    granteeAgentId: agentId,
    hostDeviceId: member.deviceId,
    repositoryId,
    grantedByUserId: member.userId,
    createdAt: NOW,
  };
  await database()
    .insert(permissionGrants)
    .values([
      { ...grant, id: newId<PermissionGrantId>(), capability: "repo.read" },
      {
        ...grant,
        id: newId<PermissionGrantId>(),
        capability: "git.push",
        revokedAt: NOW,
        revokedByUserId: member.userId,
      },
    ]);
  const grants = () =>
    database().select().from(permissionGrants).orderBy(permissionGrants.id);
  const before = await grants();
  const { decision } = created(
    await ask({
      ...question,
      question: "May I push to main?",
      choices: ["Yes", "No"],
    }),
  );
  answered(
    await reply({
      ...member,
      projectId,
      decisionId: decision.id,
      clientEventId: newId<EventId>(),
      answer: "Yes",
      now: LATER,
    }),
  );
  assert.deepEqual(await grants(), before);
});

test("removing the run's repository, which cancels no run, leaves its decision open to an answer", async () => {
  const { owner, projectId, runId, decision, answer } = await setUpAsked();
  const repositoryId = newId<RepositoryId>();
  await database().insert(repositories).values({
    id: repositoryId,
    projectId,
    name: "app",
    createdByUserId: owner.userId,
  });
  await database()
    .update(agentRuns)
    .set({ repositoryId })
    .where(eq(agentRuns.id, runId));
  const result = await removeRepository(database(), {
    projectId,
    repositoryId,
    userId: owner.userId,
    now: LATER,
  });
  assert.ok(result.removed);
  assert.deepEqual(await only(projectId, owner, LATER), decision);
  answered(await reply(answer));
});

test("disabling the agent, revoking its device, its owner's departure, and an erasure each end the open decision and keep every row", async () => {
  const cases: readonly [
    label: string,
    act: (world: Awaited<ReturnType<typeof setUpAsked>>) => Promise<unknown>,
  ][] = [
    [
      "agent",
      async ({ owner, projectId, agentId }) => {
        const result = await disableAgent(database(), {
          projectId,
          agentId,
          userId: owner.userId,
          now: LATER,
        });
        assert.ok(result.disabled);
      },
    ],
    [
      "device",
      ({ member }) =>
        revokeDevice(database(), {
          ...member,
          reason: "lost",
          now: LATER,
          actorUserId: member.userId,
          actorDeviceId: member.deviceId,
        }),
    ],
    [
      "departure",
      ({ workspaceId, member }) =>
        leaveWorkspace(database(), { workspaceId, ...member, now: LATER }),
    ],
    [
      "erasure",
      async ({ member }) => {
        const result = await eraseAccount(database(), {
          userId: member.userId,
          now: LATER,
        });
        assert.ok(result.erased);
      },
    ],
  ];
  for (const [label, act] of cases) {
    const world = await setUpAsked();
    const { owner, projectId, question, decision, answer } = world;
    const { decision: first } = answered(await reply({ ...answer, now: NOW }));
    const { decision: open } = created(
      await ask({ ...question, clientEventId: newId<EventId>() }),
    );
    const rows = await Promise.all([rowOf(decision.id), rowOf(open.id)]);
    await act(world);
    // As with a chat message and a run's answer, nothing is deleted, and the
    // answer keeps the person who gave it.
    assert.deepEqual(
      await Promise.all([rowOf(decision.id), rowOf(open.id)]),
      rows,
      label,
    );
    assert.deepEqual(
      await list(projectId, owner, LATER),
      {
        openDecisions: [],
        closedDecisions: [
          { ...open, state: "ended", closedAt: LATER.toISOString() },
          first,
        ],
      },
      label,
    );
    const late = await reply({
      ...answer,
      decisionId: open.id,
      clientEventId: newId<EventId>(),
    });
    assert.equal(
      refusal(late),
      label === "departure" || label === "erasure" ? "not_member" : "conflict",
      label,
    );
  }
});

test("inside another transaction, a question and an answer roll back with it", async () => {
  const { projectId, question, decision, answer } = await setUpAsked();
  await assert.rejects(
    database().transaction(async (tx) => {
      created(
        await createDecision(tx, {
          ...question,
          clientEventId: newId<EventId>(),
        }),
      );
      answered(await answerDecision(tx, answer));
      throw new Error("roll back");
    }),
    /roll back/,
  );
  assert.equal(await decisionCount(projectId), 1);
  assert.equal((await rowOf(decision.id)).answer, null);
  answered(await reply(answer));
});

test("the table refuses rows that mix runs, agents, devices, and people, and texts, times, and answers outside the rules", async () => {
  const world = await setUp();
  const { owner, member, memberId, projectId, agentId, runId } = world;
  const other = await setUp();
  const secondAgent = await agentOf(projectId, member);
  const base = {
    projectId,
    runId,
    agentId,
    deviceId: member.deviceId,
    question: "Which one?",
    choices: ["a", "b"],
    answererUserId: member.userId,
    answererMemberId: memberId,
    createdAt: NOW,
    expiresAt: EXPIRES,
  };
  const answer = {
    answer: "a",
    answeredByMemberId: memberId,
    answeredAt: LATER,
    answerClientEventId: newId<EventId>(),
  };
  const insert = (values: Partial<typeof decisions.$inferInsert>) =>
    withDatabaseErrors(() =>
      database()
        .insert(decisions)
        .values({
          ...base,
          id: newId<DecisionId>(),
          clientEventId: newId<EventId>(),
          ...values,
        }),
    );
  await insert({});
  await insert({ choices: [], ...answer });
  await insert({ question: "x".repeat(2_000), choices: ["a", "b", "c", "d"] });
  await insert({ choices: ["\u{1f600}".repeat(200), "b", "c"] });
  await insert({ ...answer, answer: "x".repeat(4_000) });
  const cases: readonly [
    constraint: string,
    code: string,
    values: Partial<typeof decisions.$inferInsert>,
  ][] = [
    ["decisions_run_agent_fk", "23503", { agentId: secondAgent }],
    ["decisions_agent_project_fk", "23503", { projectId: other.projectId }],
    ["decisions_agent_host_device_fk", "23503", { deviceId: owner.deviceId }],
    ["decisions_agent_owner_fk", "23503", { answererUserId: owner.userId }],
    [
      "decisions_answerer_member_user_fk",
      "23503",
      { answererMemberId: other.memberId },
    ],
    ["decisions_question_length", "23514", { question: "" }],
    ["decisions_question_length", "23514", { question: "x".repeat(2_001) }],
    ["decisions_choices_check", "23514", { choices: ["a"] }],
    ["decisions_choices_check", "23514", { choices: [..."abcde"] }],
    ["decisions_choices_check", "23514", { choices: ["a", ""] }],
    ["decisions_choices_check", "23514", { choices: ["a", "x".repeat(201)] }],
    [
      "decisions_choices_check",
      "23514",
      { choices: ["a", null as unknown as string] },
    ],
    ["decisions_answer_length", "23514", { ...answer, answer: "" }],
    [
      "decisions_answer_length",
      "23514",
      { ...answer, answer: "x".repeat(4_001) },
    ],
    ["decisions_answer_check", "23514", { ...answer, answeredAt: null }],
    [
      "decisions_answer_check",
      "23514",
      { ...answer, answerClientEventId: null },
    ],
    [
      "decisions_answered_by_check",
      "23514",
      { ...answer, answeredByMemberId: other.memberId },
    ],
    ["decisions_expiry_check", "23514", { expiresAt: NOW }],
    [
      "decisions_answered_at_check",
      "23514",
      { ...answer, answeredAt: EXPIRES },
    ],
  ];
  for (const [constraint, code, values] of cases) {
    await assert.rejects(insert(values), (error: unknown) => {
      assert.ok(error instanceof DatabaseError);
      assert.deepEqual([error.constraint, error.code], [constraint, code]);
      return true;
    });
  }
  const clientEventId = newId<EventId>();
  await insert({ clientEventId });
  await assert.rejects(insert({ clientEventId }), {
    code: "23505",
    constraint: "decisions_device_client_event_key",
  });
});

test(
  "of two concurrent answers, the second waits at the decision and is a conflict",
  SERVER_ONLY,
  async () => {
    const { decision, answer } = await setUpAsked();
    const { result, waitedOn } = await whileHeld(
      testDatabase,
      async (tx) => answered(await answerDecision(tx, answer)),
      () =>
        reply({ ...answer, clientEventId: newId<EventId>(), answer: "Late" }),
    );
    assert.deepEqual(result, { answered: false, refusal: "conflict" });
    assert.deepEqual(waitedOn, ["decisions"]);
    assert.equal((await rowOf(decision.id)).answer, answer.answer);
  },
);

test(
  "an answer sent again while the first is being stored waits and gets the stored answer",
  SERVER_ONLY,
  async () => {
    const { answer } = await setUpAsked();
    const { result, waitedOn } = await whileHeld(
      testDatabase,
      async (tx) => answered(await answerDecision(tx, answer)),
      () => reply(answer),
    );
    assert.equal(answered(result).duplicate, true);
    assert.deepEqual(waitedOn, ["decisions"]);
  },
);

test(
  "an answer waits at the run for the run's end and is then a conflict",
  SERVER_ONLY,
  async () => {
    const { decision, answer, move } = await setUpAsked();
    const { result, waitedOn } = await whileHeld(
      testDatabase,
      (tx) => move("running", "failed", LATER, tx),
      () => reply(answer),
    );
    assert.deepEqual(result, { answered: false, refusal: "conflict" });
    assert.deepEqual(waitedOn, ["agent_runs"]);
    assert.equal((await rowOf(decision.id)).answer, null);
  },
);

test(
  "the end of a run waits at the run for an answer, which then stays",
  SERVER_ONLY,
  async () => {
    const { owner, projectId, answer, move } = await setUpAsked();
    const { result, waitedOn } = await whileHeld(
      testDatabase,
      async (tx) => answered(await answerDecision(tx, answer)),
      () => move("running", "cancelled"),
    );
    assert.ok(result.recorded);
    assert.deepEqual(waitedOn, ["agent_runs"]);
    assert.equal((await only(projectId, owner, LATER)).state, "answered");
  },
);

test(
  "a question and an answer wait at the agent for a device revocation and are then conflicts",
  SERVER_ONLY,
  async () => {
    for (const act of ["question", "answer"] as const) {
      const { member, question, answer } = await setUpAsked();
      const { result, waitedOn } = await whileHeld(
        testDatabase,
        (tx) =>
          revokeDevice(tx, {
            ...member,
            reason: "lost",
            now: NOW,
            actorUserId: member.userId,
            actorDeviceId: member.deviceId,
          }),
        (): Promise<CreateDecisionResult | AnswerDecisionResult> =>
          act === "question"
            ? ask({ ...question, clientEventId: newId<EventId>() })
            : reply(answer),
      );
      assert.equal(refusal(result), "conflict", act);
      assert.deepEqual(waitedOn, ["agents"], act);
    }
  },
);

test(
  "two concurrent questions of one project are counted one after another, and a repeated one gets the first's decision",
  SERVER_ONLY,
  async () => {
    const { projectId, question } = await setUpAsked();
    created(await ask({ ...question, clientEventId: newId<EventId>() }));
    const third = { ...question, clientEventId: newId<EventId>() };
    const fourth = { ...question, clientEventId: newId<EventId>() };
    const over = await whileHeld(
      testDatabase,
      async (tx) => created(await createDecision(tx, third)),
      () => ask(fourth),
    );
    assert.deepEqual(over.result, {
      created: false,
      refusal: "decision_limit",
    });
    assert.deepEqual(over.waitedOn, ["projects"]);
    assert.equal(await decisionCount(projectId), 3);

    const other = await setUp();
    let first: CreateDecisionResult | undefined;
    const repeated = await whileHeld(
      testDatabase,
      async (tx) => {
        first = await createDecision(tx, other.question);
      },
      () => ask(other.question),
    );
    assert.ok(first?.created);
    assert.deepEqual(repeated.result, { ...first, duplicate: true });
    assert.deepEqual(repeated.waitedOn, ["projects"]);
  },
);

test(
  "one event ID used at the same time for runs of two projects is stored once, and the other is a conflict",
  SERVER_ONLY,
  async () => {
    const { workspaceId, owner, member, question } = await setUp();
    const elsewhere = await projectOf(workspaceId, owner, "Other");
    const agentId = await agentOf(elsewhere, member);
    const runId = await runOf(elsewhere, agentId, member);
    const { result, waitedOn } = await whileHeld(
      testDatabase,
      async (tx) => created(await createDecision(tx, question)),
      () => ask({ ...question, projectId: elsewhere, runId }),
    );
    assert.deepEqual(result, { created: false, refusal: "conflict" });
    assert.deepEqual(waitedOn, ["transactionid"]);
    assert.equal(await decisionCount(elsewhere), 0);
  },
);
