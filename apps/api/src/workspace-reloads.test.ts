import {
  agents,
  createProject,
  type Database,
  workspaceMembers,
  workspaces,
} from "@mymandev/database";
import {
  type AgentId,
  ChatHistoryResponseSchema,
  CreateAgentResponseSchema,
  CreateInvitationResponseSchema,
  CreateJoinRequestResponseSchema,
  DefineMemberResponseSchema,
  type EventId,
  GrantCapabilityResponseSchema,
  type MemberId,
  type MemberRole,
  newId,
  type ProjectId,
  RegisterProviderConnectionResponseSchema,
  type UserId,
  type WorkspaceId,
} from "@mymandev/protocol";
import type { FastifyInstance } from "fastify";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  accessToken,
  deviceApp,
  failingCommits,
  type SignedInDevice,
  signInDevice,
  useTestDatabase,
} from "./auth/device-test-support.ts";
import {
  type Client,
  connected,
  nextFrame,
  settle,
} from "./gateway-test-support.ts";
import { ConnectionRegistry } from "./gateway.ts";
import {
  FIRST_RELOAD_WAIT_MS,
  MAX_RELOAD_WAIT_MS,
} from "./workspace-reloads.ts";

const database = useTestDatabase();

type Account = Readonly<{
  app: FastifyInstance;
  device: SignedInDevice;
  token: string;
}>;

/**
 * `target`, whose next transaction, after `loseNext`, ends its connection
 * right after the commit or before it, as node-postgres reports both: with an
 * error that names no answer of the server. While it is `down`, nothing gets
 * through. `reads` counts the queries that started outside a transaction.
 */
function unreliable(target: Database) {
  let losing: "answer" | "commit" | null = null;
  let down = false;
  let reads = 0;
  const gone = () => new Error("Connection terminated unexpectedly");
  const through = Object.create(target) as Database;
  Object.defineProperties(through, {
    transaction: {
      value: async (...[run, config]: Parameters<Database["transaction"]>) => {
        if (down) {
          throw gone();
        }
        const lost = losing;
        losing = null;
        const result = await target.transaction(async (tx) => {
          if (lost === "commit") {
            throw gone();
          }
          return run(tx);
        }, config);
        if (lost === "answer") {
          throw gone();
        }
        return result;
      },
    },
    select: {
      value: (...args: Parameters<Database["select"]>) => {
        reads += 1;
        if (down) {
          throw gone();
        }
        return target.select(...args);
      },
    },
  });
  return {
    database: through,
    loseNext: (what: "answer" | "commit") => {
      losing = what;
    },
    setDown: (value: boolean) => {
      down = value;
    },
    reads: () => reads,
  };
}

/**
 * One API instance: each account signs in through its own app, and every app
 * shares one registry of connections and one database.
 */
function instance(t: TestContext) {
  const connections = new ConnectionRegistry();
  const commits = failingCommits(database());
  const link = unreliable(commits.database);
  const account = async (githubId: number): Promise<Account> => {
    const app = await deviceApp(t, {
      database: link.database,
      githubId,
      connections,
    });
    // injectWS never settles unless the app is ready.
    await app.ready();
    const device = await signInDevice(app);
    return { app, device, token: await accessToken(app, device) };
  };
  return { connections, account, link, failNextCommit: commits.failNextCommit };
}

/**
 * Stops the timers from here on; `tick` moves them. Not for a test in which
 * the server closes a connection: the WebSocket library then sets a timer
 * that the fake clock never gets past.
 */
function stopTimers(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  return (ms: number) => {
    t.mock.timers.tick(ms);
  };
}

/** A workspace that `owner` owns, with claimed members and a project, written directly. */
async function workspaceOf(owner: Account, members: readonly Account[] = []) {
  const workspaceId = newId<WorkspaceId>();
  await database().insert(workspaces).values({
    id: workspaceId,
    name: "Team",
    createdByUserId: owner.device.userId,
  });
  const person = async (userId: UserId, role: MemberRole) => {
    const id = newId<MemberId>();
    await database().insert(workspaceMembers).values({
      id,
      workspaceId,
      userId,
      displayName: "Someone",
      role,
      addedByUserId: owner.device.userId,
      claimedAt: new Date(),
    });
    return id;
  };
  const ownerId = await person(owner.device.userId, "owner");
  const memberIds: MemberId[] = [];
  for (const member of members) {
    memberIds.push(await person(member.device.userId, "member"));
  }
  const created = await createProject(database(), {
    workspaceId,
    userId: owner.device.userId,
    name: "App",
    now: new Date(),
  });
  assert.ok(created.created);
  return { workspaceId, ownerId, memberIds, projectId: created.project.id };
}

function request(
  account: Account,
  method: "GET" | "POST",
  url: string,
  payload?: object,
) {
  return account.app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${account.token}` },
    ...(payload === undefined ? {} : { payload }),
  });
}

/** Opens the account's connection and subscribes it to the workspace. */
async function subscriber(
  t: TestContext,
  account: Account,
  workspaceId: WorkspaceId,
): Promise<Client> {
  const { client } = await connected(t, account.app, account.device);
  client.send({
    protocolVersion: 0,
    type: "workspace.subscribe",
    workspaceId,
  });
  assert.equal((await nextFrame(client)).type, "workspace.subscribed");
  return client;
}

/** The next message, which must tell the device to load the workspace again. */
async function toldToLoad(
  client: Client,
  workspaceId: WorkspaceId,
): Promise<readonly MemberId[]> {
  const frame = await nextFrame(client);
  assert.ok(
    frame.type === "workspace.subscribed" && frame.workspaceId === workspaceId,
    JSON.stringify(frame),
  );
  return frame.onlineMemberIds;
}

async function quiet(...clients: Client[]) {
  await settle();
  for (const client of clients) {
    assert.equal(client.unread(), 0);
  }
}

test("a chat message whose commit lost its answer is stored, and the workspace's other subscribers load again, while another workspace hears nothing", async (t) => {
  const { account, link } = instance(t);
  const ada = await account(9101);
  const bob = await account(9102);
  const team = await workspaceOf(ada, [bob]);
  const other = await workspaceOf(bob);
  const adaClient = await subscriber(t, ada, team.workspaceId);
  const bobClient = await subscriber(t, bob, team.workspaceId);
  bobClient.send({
    protocolVersion: 0,
    type: "workspace.subscribe",
    workspaceId: other.workspaceId,
  });
  await toldToLoad(bobClient, other.workspaceId);
  await nextFrame(adaClient); // Bob is online.

  link.loseNext("answer");
  adaClient.send({
    protocolVersion: 0,
    id: newId<EventId>(),
    type: "chat.message.send",
    occurredAt: "2026-12-24T09:00:00.000Z",
    workspaceId: team.workspaceId,
    actor: { kind: "user", userId: ada.device.userId },
    deviceId: ada.device.deviceId,
    payload: { projectId: team.projectId, body: "Stored, and nobody knows" },
  });
  assert.equal((await adaClient.closed).code, 1011);
  assert.equal((await nextFrame(bobClient)).type, "presence.changed");
  assert.deepEqual(
    await toldToLoad(bobClient, team.workspaceId),
    team.memberIds,
  );
  await quiet(bobClient);
  const history = await request(
    bob,
    "GET",
    `/projects/${team.projectId}/messages`,
  );
  assert.deepEqual(
    ChatHistoryResponseSchema.parse(history.json()).messages.map(
      ({ body }) => body,
    ),
    ["Stored, and nobody knows"],
  );
});

/** An agent that the device hosts in the project, written directly. */
async function agentOn(device: SignedInDevice, projectId: ProjectId) {
  await database().insert(agents).values({
    id: newId<AgentId>(),
    projectId,
    ownerUserId: device.userId,
    hostDeviceId: device.deviceId,
    name: "Builder",
  });
}

test("every kind of route makes the workspace's subscribers load again after a lost commit: under the workspace, under a project, of the account, and of someone who joins or asks to", async (t) => {
  const { account, link } = instance(t);
  const ada = await account(9111);
  const bob = await account(9112);
  const cem = await account(9113);
  const dan = await account(9114);
  const { workspaceId, projectId } = await workspaceOf(ada, [bob]);
  const oldLaptop = await signInDevice(ada.app);
  await agentOn(oldLaptop, projectId);
  const defined = await request(
    ada,
    "POST",
    `/workspaces/${workspaceId}/members`,
    { displayName: "Cem" },
  );
  const invited = await request(
    ada,
    "POST",
    `/workspaces/${workspaceId}/invitations`,
    { memberId: DefineMemberResponseSchema.parse(defined.json()).member.id },
  );
  const { code } = CreateInvitationResponseSchema.parse(invited.json());
  const client = await subscriber(t, bob, workspaceId);
  const tick = stopTimers(t);

  const loses = async (by: Account, url: string, payload?: object) => {
    link.loseNext("answer");
    const response = await request(by, "POST", url, payload);
    assert.equal(response.statusCode, 500, url);
    tick(FIRST_RELOAD_WAIT_MS);
    await toldToLoad(client, workspaceId);
    await quiet(client);
    // The rest after the round ends, so that the next commit starts one.
    tick(MAX_RELOAD_WAIT_MS);
  };
  await loses(ada, `/workspaces/${workspaceId}/projects`, { name: "Site" });
  await loses(ada, `/projects/${projectId}/repositories`, { name: "site" });
  await loses(ada, `/devices/${oldLaptop.deviceId}/revoke`, {
    reason: "removed",
  });
  await loses(cem, "/invitations/accept", { code });
  const ask = { workspaceId, displayName: "Dan" };
  await loses(dan, "/join-requests", ask);
  // The request was stored, so asking again returns it.
  const pending = CreateJoinRequestResponseSchema.parse(
    (await request(dan, "POST", "/join-requests", ask)).json(),
  );
  await loses(dan, `/join-requests/${pending.joinRequest.id}/withdraw`);
});

test("a lost commit of a grant, its revocation, a removed provider connection, or a revoked device makes the workspace of the change load again, and no other workspace of the account", async (t) => {
  const { account, link } = instance(t);
  const ada = await account(9151);
  const bob = await account(9152);
  const cem = await account(9153);
  const team = await workspaceOf(ada, [cem]);
  const other = await workspaceOf(bob, [ada]);
  const oldLaptop = await signInDevice(ada.app);
  await agentOn(oldLaptop, team.projectId);
  const { agent } = CreateAgentResponseSchema.parse(
    (
      await request(ada, "POST", `/projects/${team.projectId}/agents`, {
        name: "Reviewer",
      })
    ).json(),
  );
  const { providerConnection } = RegisterProviderConnectionResponseSchema.parse(
    (
      await request(ada, "POST", "/provider-connections", {
        kind: "claude",
        label: "Work",
      })
    ).json(),
  );
  const use = {
    capability: "provider.use",
    providerConnectionId: providerConnection.id,
    lifetimeSeconds: null,
  };
  const grants = `/agents/${agent.id}/grants`;
  const granted = async () => {
    const response = await request(ada, "POST", grants, use);
    assert.equal(response.statusCode, 200, response.body);
    return GrantCapabilityResponseSchema.parse(response.json()).grant.id;
  };
  const first = await granted();
  const cemClient = await subscriber(t, cem, team.workspaceId);
  const bobClient = await subscriber(t, bob, other.workspaceId);
  const tick = stopTimers(t);

  const loses = async (url: string, payload?: object) => {
    link.loseNext("answer");
    const response = await request(ada, "POST", url, payload);
    assert.equal(response.statusCode, 500, url);
    tick(FIRST_RELOAD_WAIT_MS);
    await toldToLoad(cemClient, team.workspaceId);
    await quiet(cemClient, bobClient);
    // The rest after the round ends, so that the next commit starts one.
    tick(MAX_RELOAD_WAIT_MS);
  };
  await loses(`${grants}/${first}/revoke`);
  await loses(grants, use);
  await loses(`/provider-connections/${providerConnection.id}/remove`);
  await loses(`/devices/${oldLaptop.deviceId}/revoke`, { reason: "removed" });
});

for (const [index, [change, url, payload]] of (
  [
    ["a sign-out", "/auth/sign-out", undefined],
    [
      "a registered provider connection",
      "/provider-connections",
      { kind: "claude", label: "Work" },
    ],
    [
      "a lifted registration lock",
      "/account/registration-lock/lift",
      undefined,
    ],
    [
      "a new workspace",
      "/workspaces",
      { name: "Second team", displayName: "Ada" },
    ],
  ] as const
).entries()) {
  test(`a lost commit of ${change}, which no other member can see, makes nobody load again`, async (t) => {
    const { account, link } = instance(t);
    const ada = await account(9161 + 2 * index);
    const bob = await account(9162 + 2 * index);
    const { workspaceId } = await workspaceOf(bob, [ada]);
    const client = await subscriber(t, bob, workspaceId);
    const tick = stopTimers(t);

    link.loseNext("answer");
    const response = await request(ada, "POST", url, payload);
    assert.equal(response.statusCode, 500);
    const before = link.reads();
    tick(FIRST_RELOAD_WAIT_MS);
    assert.equal(link.reads(), before, "no round began");
    await quiet(client);
  });
}

test("a removal whose commit lost its answer ends the removed person's subscription, and the others load again without them", async (t) => {
  const { account, link } = instance(t);
  const ada = await account(9121);
  const bob = await account(9122);
  const { workspaceId, ownerId, memberIds } = await workspaceOf(ada, [bob]);
  const bobClient = await subscriber(t, bob, workspaceId);
  const adaClient = await subscriber(t, ada, workspaceId);
  await nextFrame(bobClient); // Ada is online.
  const tick = stopTimers(t);

  link.loseNext("answer");
  const response = await request(
    ada,
    "POST",
    `/workspaces/${workspaceId}/members/${memberIds[0]}/remove`,
  );
  assert.equal(response.statusCode, 500);
  tick(FIRST_RELOAD_WAIT_MS);
  assert.deepEqual(await nextFrame(bobClient), {
    protocolVersion: 0,
    type: "workspace.unsubscribed",
    workspaceId,
    reason: "membership_ended",
  });
  assert.equal((await nextFrame(adaClient)).type, "presence.changed");
  assert.deepEqual(await toldToLoad(adaClient, workspaceId), [ownerId]);
  await quiet(adaClient, bobClient);
});

test("a refused request, a commit that the database refused, and a connection that ended before the commit make nobody load again", async (t) => {
  const { account, link, failNextCommit } = instance(t);
  const ada = await account(9131);
  const { workspaceId } = await workspaceOf(ada);
  const client = await subscriber(t, ada, workspaceId);
  const tick = stopTimers(t);
  const create = async (name: string) =>
    (
      await request(ada, "POST", `/workspaces/${workspaceId}/projects`, {
        name,
      })
    ).statusCode;

  assert.equal(await create("App"), 409);
  failNextCommit();
  assert.equal(await create("Site"), 500);
  link.loseNext("commit");
  assert.equal(await create("Site"), 500);
  const before = link.reads();
  tick(2 * MAX_RELOAD_WAIT_MS);
  assert.equal(link.reads(), before, "no round began");
  await quiet(client);
});

test("while the database is away nobody is told, however many commits were lost; once it answers, each connection is told once, and a commit lost right after waits for the next round", async (t) => {
  const { account, link } = instance(t);
  const ada = await account(9141);
  const { workspaceId } = await workspaceOf(ada);
  const client = await subscriber(t, ada, workspaceId);
  const tick = stopTimers(t);
  const loseCommit = async (name: string) => {
    link.loseNext("answer");
    const response = await request(
      ada,
      "POST",
      `/workspaces/${workspaceId}/projects`,
      { name },
    );
    assert.equal(response.statusCode, 500);
  };

  for (const name of ["One", "Two", "Three"]) {
    await loseCommit(name);
  }
  link.setDown(true);
  for (const wait of [1, 1, 2, 4, 8, 16, 30, 30]) {
    const before = link.reads();
    tick(wait * 1_000 - 1);
    assert.equal(link.reads(), before, `before ${wait} seconds passed`);
    tick(1);
    assert.equal(link.reads(), before + 1, `after ${wait} seconds`);
    await quiet(client);
  }
  link.setDown(false);
  tick(MAX_RELOAD_WAIT_MS);
  await toldToLoad(client, workspaceId);
  await quiet(client);

  await loseCommit("Four");
  const before = link.reads();
  tick(MAX_RELOAD_WAIT_MS - 1);
  assert.equal(link.reads(), before, "the round rests");
  tick(1);
  await toldToLoad(client, workspaceId);
  await quiet(client);
});
