import { useTestDatabase } from "@mymandev/api/src/auth/device-test-support.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY } from "./harness/clock.ts";
import { signedInComputer } from "./harness/computer.ts";
import { newPerson, startServer } from "./harness/server.ts";
import {
  activePeople,
  openProject,
  selectWorkspace,
  startTeam,
} from "./harness/team.ts";
import { found, until } from "./harness/wait.ts";

const database = useTestDatabase();

test("a join request that is approved while its person is offline brings the workspace after the reconnect", async (t) => {
  const server = await startServer(t, database());
  const { ada, workspaceId, projectId } = await startTeam(server);
  const cleo = await signedInComputer(server, newPerson("Cleo"));

  // Ada's screen of the join requests is open before the request comes, so
  // it arrives as an event.
  const { joinRequests } = ada.desktop;
  joinRequests.load();
  await until(
    () => joinRequests.state().status === "ready",
    () => `Ada's join requests load; ${ada.desktop.describe()}`,
  );
  const { ownJoinRequests } = cleo.desktop.actions;
  const asked = await ownJoinRequests.create(workspaceId, "Cleo");
  assert.equal(asked.outcome, "ok", JSON.stringify(asked));
  const request = await found(
    () => joinRequests.state().pending[0],
    "Ada sees the request",
  );
  assert.equal(request.requestedDisplayName, "Cleo");

  await cleo.goOffline();
  const approved = await ada.desktop.actions.joinRequests.approve(
    workspaceId,
    request.id,
    null,
  );
  assert.equal(approved.outcome, "ok", JSON.stringify(approved));
  await until(
    () => activePeople(ada).includes("Cleo: member"),
    () => `Ada sees Cleo among the people: ${activePeople(ada).join(", ")}`,
  );
  assert.deepEqual(cleo.desktop.workspaces.state().workspaces, []);

  // Cleo missed the event of the decision for good: only what the desktop
  // reads again after a reconnect can show the workspace.
  await cleo.goOnline();
  await openProject(cleo, workspaceId, projectId);
  assert.deepEqual(activePeople(cleo), [
    "Ada: owner",
    "Bob: member",
    "Cleo: member",
  ]);
});

test("a role that the owner changes reaches the other computer together with what it allows", async (t) => {
  const server = await startServer(t, database());
  const { ada, bob, workspaceId } = await startTeam(server);
  const { people } = ada.desktop.actions;
  const bobsId = await found(
    () => bob.desktop.workspaces.ownMemberId(workspaceId),
    "Bob's desktop knows who he is",
  );
  const bobsRole = () =>
    bob.desktop.workspaces.people().find(({ id }) => id === bobsId)?.role;
  /** Bob's desktop sends the request, and the server refuses it. */
  const refusedForBob = async (name: string) => {
    const before = bob.network.answered().length;
    const result = await bob.desktop.actions.people.define(workspaceId, name);
    assert.ok(
      result.outcome === "refused" && result.reason === "not_allowed",
      JSON.stringify(result),
    );
    const [request] = bob.network.answered().slice(before);
    assert.match(request ?? "", /^POST .*\/members 403$/);
  };
  await refusedForBob("Cleo");

  // Only a device that is older than three days may appoint an admin.
  server.clock.advance(4 * DAY);
  const promoted = await people.promote(workspaceId, bobsId);
  assert.equal(promoted.outcome, "ok", JSON.stringify(promoted));
  await until(() => bobsRole() === "admin", "Bob's desktop shows the role");
  const defined = await bob.desktop.actions.people.define(workspaceId, "Cleo");
  assert.equal(defined.outcome, "ok", JSON.stringify(defined));
  await until(
    () => activePeople(ada).includes("Cleo: member"),
    "Ada sees the person whom Bob added",
  );

  const demoted = await people.demote(workspaceId, bobsId);
  assert.equal(demoted.outcome, "ok", JSON.stringify(demoted));
  await until(() => bobsRole() === "member", "Bob's desktop loses the role");
  await refusedForBob("Dana");
  assert.deepEqual(activePeople(ada), activePeople(bob));
});

test("a removed member loses the workspace on every computer, also on one that was offline", async (t) => {
  const server = await startServer(t, database());
  const { ada, bob, workspaceId, projectId } = await startTeam(server);
  const laptop = await signedInComputer(server, bob.person);
  await openProject(laptop, workspaceId, projectId);
  const bobsId = await found(
    () => bob.desktop.workspaces.ownMemberId(workspaceId),
    "Bob's desktop knows who he is",
  );

  await laptop.goOffline();
  const removed = await ada.desktop.actions.people.remove(workspaceId, bobsId);
  assert.equal(removed.outcome, "ok", JSON.stringify(removed));
  await laptop.goOnline();

  for (const { desktop } of [bob, laptop]) {
    await until(
      () => desktop.workspaces.state().workspaces.length === 0,
      () => `the workspace leaves the list; ${desktop.describe()}`,
    );
    // Nothing of the workspace stays open or readable behind the list.
    assert.equal(desktop.workspaces.selectedWorkspaceId(), null);
    await until(
      () => desktop.chat.state().status === "no_project",
      () => `the chat closes; ${desktop.describe()}`,
    );
    assert.deepEqual(desktop.chat.state().messages, []);
    // The end of a membership is not the end of the sign-in.
    assert.equal(desktop.connection.status().state, "connected");
    const read = await desktop.account.readWorkspaceData("listProjects", {
      workspaceId,
    });
    assert.ok(!read.ok && read.reason === "not_found", JSON.stringify(read));
  }

  await until(
    () => !activePeople(ada).includes("Bob: member"),
    "Ada sees that Bob is gone",
  );
  await selectWorkspace(ada, workspaceId);
  assert.deepEqual(activePeople(ada), ["Ada: owner"]);
});
