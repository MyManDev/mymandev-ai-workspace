import * as databasePackage from "@mymandev/database";
import {
  agentRuns,
  createAgent,
  createDecision,
  createInvitation,
  createJoinRequest,
  createProject,
  DEVICE_TOO_NEW_MS,
  devices,
  grantCapability,
  postChatMessage,
  registerProviderConnection,
  registerRepository,
  userIdentities,
  users,
  workspaceJoinRequests,
  workspaceMembers,
  workspaces,
} from "@mymandev/database";
import * as protocol from "@mymandev/protocol";
import {
  ApiErrorBodySchema,
  type ApiRoute,
  type DeviceId,
  type EventId,
  type JoinRequestId,
  type MemberId,
  type MemberRole,
  newId,
  newUuidV7,
  type ProjectId,
  type ProviderConnectionId,
  type RepositoryId,
  routePath,
  type RunId,
  type UserId,
  type WorkspaceId,
} from "@mymandev/protocol";
import { eq, getTableName, is, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  accessToken,
  deviceApp,
  fakeClock,
  newKey,
  signInDevice,
  useTestDatabase,
} from "./auth/device-test-support.ts";
import { interceptingDatabase } from "./gateway-test-support.ts";
import {
  invitationCodeHash,
  newInvitationCode,
} from "./workspaces/invitation-routes.ts";

// A device that loses its access after its request was authenticated, and
// before the route's transaction begins, changes nothing: every route that
// takes an access token and changes something checks the account and the
// device again in its transaction (`lockActor`). The routes come from the
// protocol's route tables, so that a new one needs a request here. That
// `lockActor` also refuses a device that signed in again and a disabled
// account is tested with the device routes.

const database = useTestDatabase();

const HOUR_MS = 60 * 60_000;

type Actor = Readonly<{ userId: UserId; deviceId: DeviceId }>;

let accounts = 0;

/** An account with a device, written directly: it never sends a request. */
async function writtenAccount(): Promise<Actor> {
  accounts += 1;
  const userId = newId<UserId>();
  await database().insert(users).values({ id: userId, displayName: "Grace" });
  await database()
    .insert(userIdentities)
    .values({
      id: newUuidV7(),
      userId,
      identityProvider: "github",
      subject: String(880_000 + accounts),
      login: `grace-${accounts}`,
      accountCreatedAt: new Date("2015-06-01T10:00:00Z"),
      lastSignInAt: new Date(),
    });
  return { userId, deviceId: await writtenDevice(userId) };
}

/** A device of the account, written directly. */
async function writtenDevice(userId: UserId): Promise<DeviceId> {
  const id = newId<DeviceId>();
  await database().insert(devices).values({
    id,
    userId,
    label: "Desktop",
    platform: "linux",
    publicKey: newKey().publicKey,
    keyAlgorithm: "ed25519",
    lastSignInAt: new Date(),
  });
  return id;
}

/** A person of the workspace, claimed by the account, or unclaimed without one. */
async function personIn(
  workspaceId: WorkspaceId,
  addedBy: Actor,
  claimedBy: Actor | null,
  values: Readonly<{ role?: MemberRole; ownershipOfferedAt?: Date }> = {},
): Promise<MemberId> {
  const id = newId<MemberId>();
  await database()
    .insert(workspaceMembers)
    .values({
      id,
      workspaceId,
      userId: claimedBy?.userId ?? null,
      displayName: "Someone",
      role: "member",
      addedByUserId: addedBy.userId,
      claimedAt: claimedBy === null ? null : new Date(),
      ...values,
    });
  return id;
}

/** A workspace that the account owns. */
async function workspaceOf(
  owner: Actor,
  values: Readonly<{ joinRequestsPausedAt?: Date }> = {},
): Promise<WorkspaceId> {
  const id = newId<WorkspaceId>();
  await database()
    .insert(workspaces)
    .values({ id, name: "Team", createdByUserId: owner.userId, ...values });
  await personIn(id, owner, owner, { role: "owner" });
  return id;
}

/**
 * Ada, who sends every request of `CHANGE_REQUESTS` from one device, and an
 * object of its own for each request that changes one, so that no request
 * needs another one before it.
 */
async function adaAndHerWork(t: TestContext, githubId: number) {
  const intercepting = interceptingDatabase(database());
  // It stands still, so that nothing expires on a slow computer.
  const clock = fakeClock();
  const now = new Date(clock.now());
  const app = await deviceApp(t, {
    database: intercepting.database,
    githubId,
    now: clock.now,
  });
  const device = await signInDevice(app);
  const token = await accessToken(app, device);
  const ada: Actor = {
    userId: device.userId,
    deviceId: device.deviceId as DeviceId,
  };
  // Old enough for a promotion and an ownership offer.
  await database()
    .update(devices)
    .set({ createdAt: new Date(now.getTime() - DEVICE_TOO_NEW_MS - HOUR_MS) })
    .where(eq(devices.id, ada.deviceId));
  await database()
    .update(users)
    .set({ deviceRegistrationLockedUntil: new Date(now.getTime() + HOUR_MS) })
    .where(eq(users.id, ada.userId));
  const grace = await writtenAccount();

  const invitationTo = async (
    inviter: Actor,
    workspaceId: WorkspaceId,
    memberId: MemberId,
  ) => {
    const code = newInvitationCode();
    const result = await createInvitation(database(), {
      ...inviter,
      workspaceId,
      memberId,
      tokenHash: invitationCodeHash(code),
      now,
    });
    assert.ok(result.created, JSON.stringify(result));
    return { invitationId: result.invitation.id, code };
  };
  const joinRequestTo = async (
    workspaceId: WorkspaceId,
    requester?: Actor,
  ): Promise<JoinRequestId> => {
    const result = await createJoinRequest(database(), {
      ...(requester ?? (await writtenAccount())),
      workspaceId,
      displayName: "Someone",
      now,
    });
    assert.ok(result.requested, JSON.stringify(result));
    return result.joinRequest.id;
  };

  // Ada's workspace, with a person or a request for each decision on one.
  const workspaceId = await workspaceOf(ada);
  const member = await writtenAccount();
  const people = {
    renamed: await personIn(workspaceId, ada, null),
    removed: await personIn(workspaceId, ada, null),
    invited: await personIn(workspaceId, ada, null),
    promoted: await personIn(workspaceId, ada, member),
    demoted: await personIn(workspaceId, ada, await writtenAccount(), {
      role: "admin",
    }),
  };
  const invitation = await invitationTo(
    ada,
    workspaceId,
    await personIn(workspaceId, ada, null),
  );
  const joinRequests = {
    approved: await joinRequestTo(workspaceId),
    denied: await joinRequestTo(workspaceId),
    blocked: await joinRequestTo(workspaceId),
    unblocked: await joinRequestTo(workspaceId),
  };
  await database()
    .update(workspaceJoinRequests)
    .set({ decision: "blocked", decidedAt: now, decidedByUserId: ada.userId })
    .where(eq(workspaceJoinRequests.id, joinRequests.unblocked));

  // A second one, for the changes that concern a whole workspace: it has a
  // pending request, is paused, and is offered to a member.
  const paused = await workspaceOf(ada);
  await joinRequestTo(paused);
  await database()
    .update(workspaces)
    .set({ joinRequestsPausedAt: now })
    .where(eq(workspaces.id, paused));
  await personIn(paused, ada, member, { ownershipOfferedAt: now });

  // Workspaces of Grace, one for each thing that Ada does as somebody else.
  const offered = await workspaceOf(grace);
  await personIn(offered, grace, ada, { ownershipOfferedAt: now });
  const left = await workspaceOf(grace);
  await personIn(left, grace, ada);
  const inviting = await workspaceOf(grace);
  const { code } = await invitationTo(
    grace,
    inviting,
    await personIn(inviting, grace, null),
  );
  const open = await workspaceOf(grace);
  const ownJoinRequest = await joinRequestTo(await workspaceOf(grace), ada);

  // A project with what a run and a grant need, and one of each thing that a
  // request ends.
  const created = await createProject(database(), {
    workspaceId,
    userId: ada.userId,
    name: "App",
    now,
  });
  assert.ok(created.created, JSON.stringify(created));
  const projectId: ProjectId = created.project.id;
  const agent = async (name: string) => {
    const result = await createAgent(database(), {
      ...ada,
      projectId,
      name,
      now,
    });
    assert.ok(result.created, JSON.stringify(result));
    return result.agent.id;
  };
  const repository = async (name: string): Promise<RepositoryId> => {
    const result = await registerRepository(database(), {
      projectId,
      userId: ada.userId,
      name,
      now,
    });
    assert.ok(result.registered, JSON.stringify(result));
    return result.repository.id;
  };
  const connection = async (label: string): Promise<ProviderConnectionId> => {
    const result = await registerProviderConnection(database(), {
      ...ada,
      kind: "claude",
      label,
      now,
    });
    assert.ok(result.registered, JSON.stringify(result));
    return result.providerConnection.id;
  };
  const agentId = await agent("Builder");
  const repositoryId = await repository("web");
  const granted = await grantCapability(database(), {
    ...ada,
    agentId,
    grant: { capability: "repo.read", repositoryId, lifetimeSeconds: null },
    now,
  });
  assert.ok(granted.granted, JSON.stringify(granted));
  const message = await postChatMessage(database(), {
    actor: { ...ada, workspaceId },
    projectId,
    eventId: newId<EventId>(),
    body: "Add a health check",
    now,
  });
  assert.ok(message.posted, JSON.stringify(message));
  const runId = newId<RunId>();
  await database().insert(agentRuns).values({
    id: runId,
    agentId,
    projectId,
    requestedByUserId: ada.userId,
    state: "running",
    startedAt: now,
  });
  const asked = await createDecision(database(), {
    ...ada,
    projectId,
    runId,
    clientEventId: newId<EventId>(),
    question: "Which port?",
    choices: [],
    now,
  });
  assert.ok(asked.created, JSON.stringify(asked));

  return {
    app,
    token,
    deviceId: ada.deviceId,
    interceptNextTransaction: intercepting.interceptNextTransaction,
    now,
    otherDeviceId: await writtenDevice(ada.userId),
    workspaceId,
    people,
    invitationId: invitation.invitationId,
    joinRequests,
    paused,
    offered,
    left,
    code,
    open,
    ownJoinRequest,
    projectId,
    agentId,
    disabledAgentId: await agent("Reviewer"),
    repositoryId,
    removedRepositoryId: await repository("docs"),
    connectionId: await connection("Work"),
    removedConnectionId: await connection("Old"),
    grantId: granted.grant.id,
    messageId: message.message.id,
    runId,
    decisionId: asked.decision.id,
  };
}

type Work = Awaited<ReturnType<typeof adaAndHerWork>>;

type ChangeRequest = Readonly<{
  params?: Readonly<Record<string, string>>;
  payload?: object;
}>;

/**
 * One request of Ada's device for each route that takes an access token and
 * changes something, by the route's name in the protocol. Each changes
 * something when it is carried out, and all of them can be, one after the
 * other in this order.
 */
const CHANGE_REQUESTS: Readonly<Record<string, (ada: Work) => ChangeRequest>> =
  {
    "AUTH_ROUTES.revokeDevice": ({ otherDeviceId }) => ({
      params: { deviceId: otherDeviceId },
      payload: { reason: "removed" },
    }),
    "AUTH_ROUTES.liftRegistrationLock": () => ({}),
    "MEMBERSHIP_ROUTES.createWorkspace": () => ({
      payload: { name: "Research", displayName: "Ada" },
    }),
    "MEMBERSHIP_ROUTES.setUnclaimedMemberLimit": ({ workspaceId }) => ({
      params: { workspaceId },
      payload: { maxUnclaimedMembers: 100 },
    }),
    "MEMBERSHIP_ROUTES.defineMember": ({ workspaceId }) => ({
      params: { workspaceId },
      payload: { displayName: "Hedy" },
    }),
    "MEMBERSHIP_ROUTES.renameMember": ({ workspaceId, people }) => ({
      params: { workspaceId, memberId: people.renamed },
      payload: { displayName: "Hedy" },
    }),
    "MEMBERSHIP_ROUTES.removeMember": ({ workspaceId, people }) => ({
      params: { workspaceId, memberId: people.removed },
    }),
    "MEMBERSHIP_ROUTES.promoteMember": ({ workspaceId, people }) => ({
      params: { workspaceId, memberId: people.promoted },
    }),
    "MEMBERSHIP_ROUTES.demoteMember": ({ workspaceId, people }) => ({
      params: { workspaceId, memberId: people.demoted },
    }),
    "MEMBERSHIP_ROUTES.leaveWorkspace": ({ left }) => ({
      params: { workspaceId: left },
    }),
    "MEMBERSHIP_ROUTES.offerOwnership": ({ workspaceId, people }) => ({
      params: { workspaceId },
      payload: { memberId: people.promoted },
    }),
    "MEMBERSHIP_ROUTES.acceptOwnershipOffer": ({ offered }) => ({
      params: { workspaceId: offered },
    }),
    "MEMBERSHIP_ROUTES.withdrawOwnershipOffer": ({ paused }) => ({
      params: { workspaceId: paused },
    }),
    "MEMBERSHIP_ROUTES.createInvitation": ({ workspaceId, people }) => ({
      params: { workspaceId },
      payload: { memberId: people.invited },
    }),
    "MEMBERSHIP_ROUTES.revokeInvitation": ({ workspaceId, invitationId }) => ({
      params: { workspaceId, invitationId },
    }),
    "MEMBERSHIP_ROUTES.acceptInvitation": ({ code }) => ({ payload: { code } }),
    "MEMBERSHIP_ROUTES.createJoinRequest": ({ open }) => ({
      payload: { workspaceId: open, displayName: "Ada" },
    }),
    "MEMBERSHIP_ROUTES.withdrawJoinRequest": ({ ownJoinRequest }) => ({
      params: { joinRequestId: ownJoinRequest },
    }),
    "MEMBERSHIP_ROUTES.approveJoinRequest": ({
      workspaceId,
      joinRequests,
    }) => ({
      params: { workspaceId, joinRequestId: joinRequests.approved },
      payload: {},
    }),
    "MEMBERSHIP_ROUTES.denyJoinRequest": ({ workspaceId, joinRequests }) => ({
      params: { workspaceId, joinRequestId: joinRequests.denied },
    }),
    "MEMBERSHIP_ROUTES.blockJoinRequest": ({ workspaceId, joinRequests }) => ({
      params: { workspaceId, joinRequestId: joinRequests.blocked },
    }),
    "MEMBERSHIP_ROUTES.unblockJoinRequest": ({
      workspaceId,
      joinRequests,
    }) => ({
      params: { workspaceId, joinRequestId: joinRequests.unblocked },
    }),
    "MEMBERSHIP_ROUTES.denyAllJoinRequests": ({ paused }) => ({
      params: { workspaceId: paused },
    }),
    "MEMBERSHIP_ROUTES.pauseJoinRequests": ({ workspaceId }) => ({
      params: { workspaceId },
    }),
    "MEMBERSHIP_ROUTES.resumeJoinRequests": ({ paused }) => ({
      params: { workspaceId: paused },
    }),
    "PROJECT_ROUTES.createProject": ({ workspaceId }) => ({
      params: { workspaceId },
      payload: { name: "Website" },
    }),
    "PROJECT_ROUTES.renameProject": ({ workspaceId, projectId }) => ({
      params: { workspaceId, projectId },
      payload: { name: "Server" },
    }),
    "REPOSITORY_ROUTES.registerRepository": ({ projectId }) => ({
      params: { projectId },
      payload: { name: "infra" },
    }),
    "REPOSITORY_ROUTES.removeRepository": ({
      projectId,
      removedRepositoryId,
    }) => ({
      params: { projectId, repositoryId: removedRepositoryId },
    }),
    "PROVIDER_CONNECTION_ROUTES.registerProviderConnection": () => ({
      payload: { kind: "claude", label: "New" },
    }),
    "PROVIDER_CONNECTION_ROUTES.removeProviderConnection": ({
      removedConnectionId,
    }) => ({
      params: { providerConnectionId: removedConnectionId },
    }),
    "AGENT_ROUTES.createAgent": ({ projectId }) => ({
      params: { projectId },
      payload: { name: "Writer" },
    }),
    "AGENT_ROUTES.disableAgent": ({ projectId, disabledAgentId }) => ({
      params: { projectId, agentId: disabledAgentId },
    }),
    "GRANT_ROUTES.grantCapability": ({ agentId, repositoryId }) => ({
      params: { agentId },
      payload: {
        capability: "repo.write",
        repositoryId,
        lifetimeSeconds: null,
      },
    }),
    "GRANT_ROUTES.revokeGrant": ({ agentId, grantId }) => ({
      params: { agentId, grantId },
    }),
    "RUN_ROUTES.createRun": ({
      projectId,
      agentId,
      connectionId,
      messageId,
    }) => ({
      params: { projectId },
      payload: {
        agentId,
        providerConnectionId: connectionId,
        inputMessageId: messageId,
      },
    }),
    "RUN_ROUTES.postRunAnswer": ({ projectId, runId }) => ({
      params: { projectId, runId },
      payload: { body: "Done" },
    }),
    "DECISION_ROUTES.createDecision": ({ projectId, runId }) => ({
      params: { projectId, runId },
      payload: { clientEventId: newId<EventId>(), question: "Which host?" },
    }),
    "DECISION_ROUTES.answerDecision": ({ projectId, decisionId }) => ({
      params: { projectId, decisionId },
      payload: { clientEventId: newId<EventId>(), answer: "8080" },
    }),
    // The last one, because it ends the access token.
    "AUTH_ROUTES.signOut": () => ({}),
  };

/** The routes with another method than GET that need no request above, and why. */
const LEFT_OUT: Readonly<Record<string, string>> = {
  "AUTH_ROUTES.githubConfirm": "the browser sends it, without an access token",
  "AUTH_ROUTES.githubWebhook": "GitHub sends it, without an access token",
  "AUTH_ROUTES.signIn": "it needs no access token: the device's key signs it",
  "AUTH_ROUTES.challenge": "it needs no access token and knows no device",
  "AUTH_ROUTES.accessToken":
    "it needs no access token: the device's key signs it",
  "MEMBERSHIP_ROUTES.previewInvitation": "it only reads",
};

/** Every route of the protocol with another method than GET, by its name. */
const changeRoutes = new Map(
  Object.entries(protocol)
    .filter(([table]) => table.endsWith("_ROUTES"))
    .flatMap(([table, routes]) =>
      Object.entries(routes as Readonly<Record<string, ApiRoute>>)
        .filter(([, route]) => route.method !== "GET")
        .map(([name, route]): [string, ApiRoute] => [
          `${table}.${name}`,
          route,
        ]),
    ),
);

/** Sends the request of the route from Ada's device. */
function send(ada: Work, name: string) {
  const route = changeRoutes.get(name);
  const request = CHANGE_REQUESTS[name];
  assert.ok(route !== undefined && request !== undefined, name);
  const { params, payload } = request(ada);
  return ada.app.inject({
    method: route.method,
    url: routePath(route.path, params),
    headers: { authorization: `Bearer ${ada.token}` },
    ...(payload === undefined ? {} : { payload }),
  });
}

/** Every row of every table, each as its table's name and its JSON, sorted. */
async function everyRow(): Promise<unknown> {
  const tables = Object.values(databasePackage).filter((value) =>
    is(value, PgTable),
  );
  const rows = tables.map(
    (table) =>
      sql`select ${getTableName(table)}::text || ' ' || to_jsonb(stored)::text as "row" from ${table} as stored`,
  );
  const result = await database().execute(
    sql`${sql.join(rows, sql` union all `)} order by 1`,
  );
  return (result as { rows: unknown }).rows;
}

test("every route of the protocol with another method than GET has a request here, or a reason to be left out", () => {
  assert.deepEqual(
    [...Object.keys(CHANGE_REQUESTS), ...Object.keys(LEFT_OUT)].sort(),
    [...changeRoutes.keys()].sort(),
  );
});

test("a device that is revoked or signed out after its request was authenticated gets 401 and changes nothing, on every route that takes an access token and changes something", async (t) => {
  const ada = await adaAndHerWork(t, 8801);
  const setAda = (values: Partial<typeof devices.$inferInsert>) =>
    database().update(devices).set(values).where(eq(devices.id, ada.deviceId));
  // Only the device's row changes: a revocation through the API also disables
  // the device's agents, and then some routes would refuse for that reason.
  // Creating an agent and both changes of a provider connection refuse a
  // revoked device in the database too, so only the sign-out shows that these
  // routes check the device themselves.
  const ends = {
    revoked: { revokedAt: ada.now, revocationReason: "lost" },
    "signed out": { signedOutAt: ada.now },
  } as const;
  for (const name of Object.keys(CHANGE_REQUESTS)) {
    for (const [end, values] of Object.entries(ends)) {
      await t.test(`${name}, ${end}`, async () => {
        const atTransaction: { rows?: unknown } = {};
        ada.interceptNextTransaction(async () => {
          await setAda(values);
          atTransaction.rows = await everyRow();
        });
        try {
          const response = await send(ada, name);
          assert.ok(
            atTransaction.rows !== undefined,
            `the route's transaction did not begin: ${response.body}`,
          );
          assert.equal(response.statusCode, 401, response.body);
          assert.equal(
            ApiErrorBodySchema.parse(response.json()).code,
            "unauthorized",
          );
          assert.deepEqual(await everyRow(), atTransaction.rows);
        } finally {
          await setAda({
            revokedAt: null,
            revocationReason: null,
            signedOutAt: null,
          });
        }
      });
    }
  }
});

test("each of these requests changes something when the device keeps its access", async (t) => {
  const ada = await adaAndHerWork(t, 8802);
  for (const name of Object.keys(CHANGE_REQUESTS)) {
    await t.test(name, async () => {
      const before = await everyRow();
      const response = await send(ada, name);
      assert.ok(
        response.statusCode === 200 || response.statusCode === 204,
        response.body,
      );
      assert.notDeepEqual(await everyRow(), before);
    });
  }
});
