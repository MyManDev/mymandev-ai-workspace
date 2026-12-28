import {
  agentRuns,
  agents,
  createProject,
  type Database,
  decisions,
  permissionGrants,
  projects,
  recordRunTransition,
  removeMember,
  repositories,
  workspaceMembers,
  workspaces,
} from "@mymandev/database";
import {
  type AgentId,
  AnswerDecisionResponseSchema,
  ApiErrorBodySchema,
  type ApiErrorCode,
  CreateDecisionResponseSchema,
  type Decision,
  DECISION_COUNT_LIMITS,
  DECISION_LIFETIME_MS,
  DECISION_ROUTE_ERRORS,
  DecisionListResponseSchema,
  type DecisionRouteName,
  decodeServerMessage,
  type DeviceId,
  type EventId,
  LIMITS,
  type MemberId,
  type MemberRole,
  newId,
  type PermissionGrantId,
  type ProjectId,
  type RepositoryId,
  type RunId,
  type RunState,
  type ServerEvent,
  type UserId,
  type WorkspaceId,
} from "@mymandev/protocol";
import { count, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  accessToken,
  deviceApp,
  failingCommits,
  type FakeClock,
  fakeClock,
  type SignedInDevice,
  signInDevice,
  useTestDatabase,
} from "../auth/device-test-support.ts";
import { ConnectionRegistry } from "../gateway.ts";
import {
  type Client,
  connected,
  interceptingDatabase,
  nextFrame,
  settle,
} from "../gateway-test-support.ts";

const database = useTestDatabase();

type Account = Readonly<{
  app: FastifyInstance;
  device: SignedInDevice;
  token: string;
}>;

type Options = Readonly<{ clock?: FakeClock; through?: Database }>;

/** The account with a fresh access token, which lives 15 minutes. */
async function refreshed(account: Account): Promise<Account> {
  return { ...account, token: await accessToken(account.app, account.device) };
}

/** A person of the workspace, claimed by the account, written directly. */
async function personIn(
  workspaceId: WorkspaceId,
  userId: UserId,
  role: MemberRole,
): Promise<MemberId> {
  const id = newId<MemberId>();
  await database().insert(workspaceMembers).values({
    id,
    workspaceId,
    userId,
    displayName: "Someone",
    role,
    addedByUserId: userId,
    claimedAt: new Date(),
  });
  return id;
}

/** A workspace that the device's account owns, written directly. */
async function workspaceOf(owner: SignedInDevice): Promise<WorkspaceId> {
  const id = newId<WorkspaceId>();
  await database()
    .insert(workspaces)
    .values({ id, name: "Team", createdByUserId: owner.userId });
  await personIn(id, owner.userId, "owner");
  return id;
}

/** A run of the agent, written directly. */
async function runOf(
  projectId: ProjectId,
  agentId: AgentId,
  by: SignedInDevice,
  state: RunState,
): Promise<RunId> {
  const id = newId<RunId>();
  await database()
    .insert(agentRuns)
    .values({ id, agentId, projectId, requestedByUserId: by.userId, state });
  return id;
}

/**
 * One API instance: Ada owns a workspace that Bob is a member of, with a
 * project and a running run of an agent of Bob's, hosted on his device. Cleo
 * is in no workspace. Each account signs in through its own app, and every
 * app shares one registry of connections, one database, and one clock.
 */
async function team(t: TestContext, firstId: number, options: Options = {}) {
  const connections = new ConnectionRegistry();
  const account = async (githubId: number): Promise<Account> => {
    const app = await deviceApp(t, {
      database: options.through ?? database(),
      githubId,
      connections,
      ...(options.clock === undefined ? {} : { now: options.clock.now }),
    });
    // injectWS never settles unless the app is ready.
    await app.ready();
    const device = await signInDevice(app);
    return { app, device, token: await accessToken(app, device) };
  };
  const ada = await account(firstId);
  const bob = await account(firstId + 1);
  const cleo = await account(firstId + 2);
  const workspaceId = await workspaceOf(ada.device);
  const bobsPerson = await personIn(workspaceId, bob.device.userId, "member");
  const project = await createProject(database(), {
    workspaceId,
    userId: ada.device.userId,
    name: "App",
    now: new Date(),
  });
  assert.ok(project.created, JSON.stringify(project));
  const projectId = project.project.id;
  const agentId = newId<AgentId>();
  await database()
    .insert(agents)
    .values({
      id: agentId,
      projectId,
      ownerUserId: bob.device.userId,
      hostDeviceId: bob.device.deviceId as DeviceId,
      name: "Builder",
    });
  const runId = await runOf(projectId, agentId, bob.device, "running");
  return { ada, bob, cleo, workspaceId, bobsPerson, projectId, agentId, runId };
}

const question = () => ({
  clientEventId: newId<EventId>(),
  question: "Which database?\n\tThe tests need one.",
  choices: ["SQLite", "PostgreSQL"],
});

const answer = (text = "PostgreSQL") => ({
  clientEventId: newId<EventId>(),
  answer: text,
});

function request(account: Account, url: string, payload?: object) {
  return account.app.inject({
    method: payload === undefined ? "GET" : "POST",
    url,
    headers: { authorization: `Bearer ${account.token}` },
    ...(payload === undefined ? {} : { payload }),
  });
}

const ask = (
  account: Account,
  projectId: string,
  runId: string,
  payload: object = question(),
) =>
  request(account, `/projects/${projectId}/runs/${runId}/decisions`, payload);

const reply = (
  account: Account,
  projectId: string,
  decisionId: string,
  payload: object = answer(),
) =>
  request(
    account,
    `/projects/${projectId}/decisions/${decisionId}/answer`,
    payload,
  );

type Answer = Awaited<ReturnType<typeof request>>;

/** Checks the status and the code of a refusal, which the protocol lists for the route. */
function refusedWith(
  response: Answer,
  route: DecisionRouteName,
  statusCode: number,
  code: ApiErrorCode,
): void {
  const body = ApiErrorBodySchema.parse(response.json());
  assert.deepEqual(
    [response.statusCode, body.statusCode, body.code],
    [statusCode, statusCode, code],
  );
  assert.ok(DECISION_ROUTE_ERRORS[route].includes(code), code);
}

function asked(response: Answer): Decision {
  assert.equal(response.statusCode, 200, response.body);
  return CreateDecisionResponseSchema.parse(response.json()).decision;
}

function answered(response: Answer): Decision {
  assert.equal(response.statusCode, 200, response.body);
  return AnswerDecisionResponseSchema.parse(response.json()).decision;
}

async function list(account: Account, projectId: string) {
  const response = await request(account, `/projects/${projectId}/decisions`);
  assert.equal(response.statusCode, 200, response.body);
  return DecisionListResponseSchema.parse(response.json());
}

async function decisionCount(projectId: ProjectId): Promise<number> {
  const [row] = await database()
    .select({ n: count() })
    .from(decisions)
    .where(eq(decisions.projectId, projectId));
  return row?.n ?? 0;
}

/** A connection of the account that is subscribed to the workspace. */
async function subscriber(
  t: TestContext,
  account: Account,
  workspaceId: WorkspaceId,
): Promise<Client> {
  const { client } = await connected(t, account.app, account.device);
  client.send({ protocolVersion: 0, type: "workspace.subscribe", workspaceId });
  const frame = await nextFrame(client);
  assert.equal(frame.type, "workspace.subscribed");
  return client;
}

/** Reads and drops what arrived, such as the presence of a later subscriber. */
async function drained(...clients: Client[]) {
  await settle();
  for (const client of clients) {
    while (client.unread() > 0) {
      await client.next();
    }
  }
}

/** Lets pending frames arrive, then checks that none is left unread. */
async function quiet(...clients: Client[]) {
  await settle();
  for (const client of clients) {
    assert.equal(client.unread(), 0);
  }
}

/** The next message as it arrived and as the device's decoder reads it. */
async function nextEvent(
  client: Client,
): Promise<Readonly<{ raw: string; event: ServerEvent }>> {
  const message = await client.next();
  const decoded = decodeServerMessage(message);
  assert.ok(decoded.ok && decoded.kind === "event", JSON.stringify(decoded));
  return { raw: JSON.stringify(message), event: decoded.event };
}

test("the host device stores a question, the owner of the agent answers it, and every member reads both and gets both events from the system, without an account or a device", async (t) => {
  const clock = fakeClock();
  const { ada, bob, workspaceId, bobsPerson, projectId, agentId, runId } =
    await team(t, 4301, { clock });
  const adas = await subscriber(t, ada, workspaceId);
  const bobs = await subscriber(t, bob, workspaceId);
  await drained(adas, bobs);

  const sent = question();
  const decision = asked(await ask(bob, projectId, runId, sent));
  const createdAt = new Date(clock.now()).toISOString();
  assert.deepEqual(decision, {
    id: decision.id,
    projectId,
    runId,
    agentId,
    question: sent.question,
    choices: sent.choices,
    answererMemberId: bobsPerson,
    createdAt,
    expiresAt: new Date(clock.now() + DECISION_LIFETIME_MS).toISOString(),
    state: "open",
    closedAt: null,
    answer: null,
  });
  assert.deepEqual(await list(ada, projectId), {
    openDecisions: [decision],
    closedDecisions: [],
  });

  clock.advance(60_000);
  const text = "PostgreSQL.\nThe server uses it.";
  const closed = answered(
    await reply(bob, projectId, decision.id, answer(text)),
  );
  const answeredAt = new Date(clock.now()).toISOString();
  assert.deepEqual(closed, {
    ...decision,
    state: "answered",
    closedAt: answeredAt,
    answer: { body: text, memberId: bobsPerson, answeredAt },
  });
  for (const reader of [ada, bob]) {
    assert.deepEqual(await list(reader, projectId), {
      openDecisions: [],
      closedDecisions: [closed],
    });
  }

  const events: readonly Readonly<{
    type: string;
    occurredAt: string;
    payload: object;
  }>[] = [
    {
      type: "workspace.decision.created",
      occurredAt: createdAt,
      payload: { decision },
    },
    {
      type: "workspace.decision.answered",
      occurredAt: answeredAt,
      payload: { decision: closed },
    },
  ];
  for (const client of [adas, bobs]) {
    for (const expected of events) {
      const { raw, event } = await nextEvent(client);
      assert.deepEqual(event, {
        protocolVersion: 0,
        id: event.id,
        workspaceId,
        actor: { kind: "system" },
        deviceId: null,
        ...expected,
      });
      assert.equal(raw.includes(bob.device.deviceId), false);
      assert.equal(raw.includes(bob.device.userId), false);
      assert.equal(raw.includes(sent.clientEventId), false);
    }
  }
  await quiet(adas, bobs);
});

test("the members get a question before the run waits for it, and the answer before the run goes on", async (t) => {
  const { ada, bob, workspaceId, projectId, agentId, runId } = await team(
    t,
    4311,
  );
  const adas = await subscriber(t, ada, workspaceId);
  const bobs = await subscriber(t, bob, workspaceId);
  await drained(adas, bobs);
  /** Bob's device moves the run over its connection, as the desktop does. */
  const move = (previousState: RunState, state: RunState) => {
    bobs.send({
      protocolVersion: 0,
      id: newId<EventId>(),
      type: "agent.run.state_changed",
      occurredAt: new Date().toISOString(),
      workspaceId,
      actor: { kind: "agent", agentId },
      deviceId: bob.device.deviceId,
      payload: { runId, agentId, previousState, state },
    });
  };
  const next = async () => {
    const { event } = await nextEvent(adas);
    return event.type === "agent.run.state_changed"
      ? event.payload.state
      : event.type;
  };

  const decision = asked(await ask(bob, projectId, runId));
  move("running", "awaiting_input");
  assert.equal(await next(), "workspace.decision.created");
  assert.equal(await next(), "awaiting_input");
  answered(await reply(bob, projectId, decision.id));
  move("awaiting_input", "running");
  assert.equal(await next(), "workspace.decision.answered");
  assert.equal(await next(), "running");
});

test("a question and an answer sent again get the stored decision as it is by then, and send no event again; another answer is a conflict", async (t) => {
  const { ada, bob, workspaceId, projectId, runId } = await team(t, 4321);
  const adas = await subscriber(t, ada, workspaceId);
  const sent = question();
  const decision = asked(await ask(bob, projectId, runId, sent));
  assert.deepEqual(asked(await ask(bob, projectId, runId, sent)), decision);
  const given = answer();
  const closed = answered(await reply(bob, projectId, decision.id, given));
  assert.deepEqual(
    answered(await reply(bob, projectId, decision.id, given)),
    closed,
  );
  assert.deepEqual(asked(await ask(bob, projectId, runId, sent)), closed);
  refusedWith(
    await reply(bob, projectId, decision.id),
    "answerDecision",
    409,
    "conflict",
  );
  assert.equal(await decisionCount(projectId), 1);

  assert.equal(
    (await nextEvent(adas)).event.type,
    "workspace.decision.created",
  );
  assert.equal(
    (await nextEvent(adas)).event.type,
    "workspace.decision.answered",
  );
  await quiet(adas);
});

test("of two answers sent at the same time, one is stored and sent, and the other is a conflict", async (t) => {
  const { ada, bob, workspaceId, projectId, runId } = await team(t, 4331);
  const decision = asked(await ask(bob, projectId, runId));
  const adas = await subscriber(t, ada, workspaceId);
  const responses = await Promise.all(
    ["First", "Second"].map((text) =>
      reply(bob, projectId, decision.id, answer(text)),
    ),
  );
  const [stored, refused] = [...responses].sort(
    (a, b) => a.statusCode - b.statusCode,
  );
  assert.ok(stored !== undefined && refused !== undefined);
  const closed = answered(stored);
  refusedWith(refused, "answerDecision", 409, "conflict");
  const { event } = await nextEvent(adas);
  assert.ok(event.type === "workspace.decision.answered", event.type);
  assert.deepEqual(event.payload.decision, closed);
  await quiet(adas);
  assert.deepEqual((await list(ada, projectId)).closedDecisions, [closed]);
});

test("a non-member, a removed member, and an unknown, foreign, or malformed project ID get the same 404 on every route, before the rest of the request is read", async (t) => {
  const { ada, bob, cleo, workspaceId, bobsPerson, projectId, runId } =
    await team(t, 4341);
  const decision = asked(await ask(bob, projectId, runId));
  const bodies = new Set<string>();
  const hidden = async (account: Account, project: string) => {
    for (const [route, response] of [
      [
        "listDecisions",
        await request(account, `/projects/${project}/decisions`),
      ],
      ["createDecision", await ask(account, project, runId)],
      ["createDecision", await ask(account, project, "not-an-id", {})],
      ["answerDecision", await reply(account, project, decision.id)],
      ["answerDecision", await reply(account, project, "not-an-id", {})],
    ] as const) {
      refusedWith(response, route, 404, "not_found");
      bodies.add(response.body);
    }
  };
  await hidden(cleo, projectId);
  await hidden(cleo, newId<ProjectId>());
  await hidden(ada, newId<ProjectId>());
  await hidden(ada, "not-an-id");
  const removed = await removeMember(database(), {
    workspaceId,
    userId: ada.device.userId,
    deviceId: ada.device.deviceId as DeviceId,
    memberId: bobsPerson,
    now: new Date(),
  });
  assert.ok(removed.removed, JSON.stringify(removed));
  await hidden(bob, projectId);
  assert.equal(bodies.size, 1, [...bodies].join("\n"));

  // The members still read the question, which ended with Bob's run.
  const { openDecisions, closedDecisions } = await list(ada, projectId);
  assert.deepEqual(openDecisions, []);
  assert.deepEqual(
    closedDecisions.map(({ id, state }) => [id, state]),
    [[decision.id, "ended"]],
  );
});

test("to a member, an ID that the project does not have is a 404, a malformed one a 400, and another person's agent or another device a 403", async (t) => {
  const { ada, bob, projectId, runId } = await team(t, 4351);
  const decision = asked(await ask(bob, projectId, runId));
  for (const [id, statusCode, code] of [
    [newId<RunId>(), 404, "not_found"],
    ["not-an-id", 400, "bad_request"],
  ] as const) {
    refusedWith(
      await ask(bob, projectId, id),
      "createDecision",
      statusCode,
      code,
    );
    refusedWith(
      await reply(bob, projectId, id),
      "answerDecision",
      statusCode,
      code,
    );
  }
  const desktop = await signInDevice(bob.app);
  const onAnotherDevice: Account = {
    app: bob.app,
    device: desktop,
    token: await accessToken(bob.app, desktop),
  };
  // Ada owns the workspace, and still may not answer for Bob.
  for (const other of [ada, onAnotherDevice]) {
    refusedWith(
      await ask(other, projectId, runId),
      "createDecision",
      403,
      "forbidden",
    );
    refusedWith(
      await reply(other, projectId, decision.id),
      "answerDecision",
      403,
      "forbidden",
    );
  }
  assert.deepEqual((await list(ada, projectId)).openDecisions, [decision]);
});

test("text with control or invisible characters, text over the limits, and wrong choices are 400, and nothing is stored", async (t) => {
  const { bob, projectId, runId } = await team(t, 4361);
  const decision = asked(await ask(bob, projectId, runId));
  const unsafe = [
    "",
    "  \n ",
    "escape\u001b[31m",
    "line\r\nline",
    "right to left \u202e",
    "zero width \u200b",
  ];
  for (const payload of [
    {},
    { ...question(), clientEventId: "not-an-id" },
    ...[...unsafe, "a".repeat(LIMITS.decisionQuestion + 1)].map((text) => ({
      ...question(),
      question: text,
    })),
    ...[
      ["Yes"],
      ["Yes", "Yes"],
      ["1", "2", "3", "4", "5"],
      ["Yes", "two\nlines"],
      ["Yes", "a".repeat(LIMITS.decisionChoice + 1)],
    ].map((choices) => ({ ...question(), choices })),
  ]) {
    refusedWith(
      await ask(bob, projectId, runId, payload),
      "createDecision",
      400,
      "bad_request",
    );
  }
  for (const payload of [
    {},
    { answer: "No ID" },
    ...[...unsafe, "a".repeat(LIMITS.decisionAnswer + 1)].map((text) =>
      answer(text),
    ),
  ]) {
    refusedWith(
      await reply(bob, projectId, decision.id, payload),
      "answerDecision",
      400,
      "bad_request",
    );
  }
  assert.deepEqual(await list(bob, projectId), {
    openDecisions: [decision],
    closedDecisions: [],
  });
});

test("a run that is not running is 409 with conflict, and a fourth question of a run is 409 with decision_limit, without Retry-After", async (t) => {
  const { bob, projectId, agentId, runId } = await team(t, 4371);
  refusedWith(
    await ask(
      bob,
      projectId,
      await runOf(projectId, agentId, bob.device, "queued"),
    ),
    "createDecision",
    409,
    "conflict",
  );
  for (let index = 0; index < DECISION_COUNT_LIMITS.perRun; index += 1) {
    asked(await ask(bob, projectId, runId));
  }
  const over = await ask(bob, projectId, runId);
  refusedWith(over, "createDecision", 409, "decision_limit");
  assert.equal(over.headers["retry-after"], undefined);
  assert.equal(await decisionCount(projectId), DECISION_COUNT_LIMITS.perRun);
});

test("after 24 hours without an answer, a decision is expired for every reader, an answer is a conflict, and no event tells it", async (t) => {
  const clock = fakeClock();
  const { ada, bob, workspaceId, projectId, runId } = await team(t, 4381, {
    clock,
  });
  const decision = asked(await ask(bob, projectId, runId));
  const second = asked(await ask(bob, projectId, runId));
  clock.advance(DECISION_LIFETIME_MS - 1);
  const later = { ada: await refreshed(ada), bob: await refreshed(bob) };
  const inTime = answered(await reply(later.bob, projectId, second.id));
  const adas = await subscriber(t, later.ada, workspaceId);
  clock.advance(1);
  refusedWith(
    await reply(later.bob, projectId, decision.id),
    "answerDecision",
    409,
    "conflict",
  );
  assert.deepEqual(await list(later.ada, projectId), {
    openDecisions: [],
    closedDecisions: [
      { ...decision, state: "expired", closedAt: decision.expiresAt },
      inTime,
    ],
  });
  await quiet(adas);
});

test("an answer that meets the end of its run is a conflict, stores nothing, and sends no event", async (t) => {
  const intercepting = interceptingDatabase(database());
  const { ada, bob, workspaceId, projectId, agentId, runId } = await team(
    t,
    4391,
    { through: intercepting.database },
  );
  const decision = asked(await ask(bob, projectId, runId));
  const adas = await subscriber(t, ada, workspaceId);
  // The run ends between the membership check, which reads the project, and
  // the route's transaction.
  intercepting.interceptNext("select", projects, async () => {
    const result = await recordRunTransition(database(), {
      actor: {
        workspaceId,
        userId: bob.device.userId,
        deviceId: bob.device.deviceId as DeviceId,
      },
      agentId,
      runId,
      eventId: newId<EventId>(),
      previousState: "running",
      state: "cancelled",
      occurredAt: new Date(),
      now: new Date(),
    });
    assert.ok(result.recorded, JSON.stringify(result));
  });
  refusedWith(
    await reply(bob, projectId, decision.id),
    "answerDecision",
    409,
    "conflict",
  );
  await quiet(adas);
  const { closedDecisions } = await list(ada, projectId);
  assert.deepEqual(
    closedDecisions.map((closed) => [closed.state, closed.answer]),
    [["ended", null]],
  );
});

test("a question and an answer whose commit fails store nothing and send no event; the same requests, once they commit, send one each", async (t) => {
  const commits = failingCommits(database());
  const { ada, bob, workspaceId, projectId, runId } = await team(t, 4411, {
    through: commits.database,
  });
  const adas = await subscriber(t, ada, workspaceId);
  const sent = question();
  commits.failNextCommit();
  assert.equal((await ask(bob, projectId, runId, sent)).statusCode, 500);
  assert.equal(await decisionCount(projectId), 0);
  await quiet(adas);
  const decision = asked(await ask(bob, projectId, runId, sent));
  assert.equal(
    (await nextEvent(adas)).event.type,
    "workspace.decision.created",
  );

  const given = answer();
  commits.failNextCommit();
  const failed = await reply(bob, projectId, decision.id, given);
  assert.equal(failed.statusCode, 500, failed.body);
  // The routes' own transactions failed, not ones that ran before them.
  assert.deepEqual(commits.failedCommits(), [
    "decision-routes.ts",
    "decision-routes.ts",
  ]);
  await quiet(adas);
  assert.deepEqual((await list(ada, projectId)).openDecisions, [decision]);
  answered(await reply(bob, projectId, decision.id, given));
  assert.equal(
    (await nextEvent(adas)).event.type,
    "workspace.decision.answered",
  );
  await quiet(adas);
});

test("decision events go to the workspace's subscribers and to no one else: not to an unsubscribed connection or a subscriber of another workspace", async (t) => {
  const { ada, bob, cleo, workspaceId, projectId, runId } = await team(t, 4421);
  const elsewhere = await workspaceOf(cleo.device);
  const adas = await subscriber(t, ada, workspaceId);
  const { client: unsubscribed } = await connected(t, bob.app, bob.device);
  const cleos = await subscriber(t, cleo, elsewhere);
  await drained(adas, unsubscribed, cleos);
  const decision = asked(await ask(bob, projectId, runId));
  answered(await reply(bob, projectId, decision.id));
  assert.equal(
    (await nextEvent(adas)).event.type,
    "workspace.decision.created",
  );
  assert.equal(
    (await nextEvent(adas)).event.type,
    "workspace.decision.answered",
  );
  await quiet(adas, unsubscribed, cleos);
});

test("an answer that says yes to a permission changes no grant", async (t) => {
  const { bob, projectId, agentId, runId } = await team(t, 4431);
  const repositoryId = newId<RepositoryId>();
  await database().insert(repositories).values({
    id: repositoryId,
    projectId,
    name: "web",
    createdByUserId: bob.device.userId,
  });
  await database()
    .insert(permissionGrants)
    .values({
      id: newId<PermissionGrantId>(),
      projectId,
      granteeAgentId: agentId,
      hostDeviceId: bob.device.deviceId as DeviceId,
      capability: "repo.read",
      repositoryId,
      grantedByUserId: bob.device.userId,
    });
  const grants = () =>
    database()
      .select()
      .from(permissionGrants)
      .where(eq(permissionGrants.projectId, projectId));
  const before = await grants();
  assert.equal(before.length, 1);
  const decision = asked(
    await ask(bob, projectId, runId, {
      clientEventId: newId<EventId>(),
      question: "May I push to main?",
      choices: ["Yes", "No"],
    }),
  );
  answered(await reply(bob, projectId, decision.id, answer("Yes")));
  assert.deepEqual(await grants(), before);
});
