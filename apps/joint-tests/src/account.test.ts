import { useTestDatabase } from "@mymandev/api/src/auth/device-test-support.ts";
import { devices } from "@mymandev/database";
import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY, MINUTE } from "./harness/clock.ts";
import { type Computer, newComputer } from "./harness/computer.ts";
import { newPerson, startServer } from "./harness/server.ts";
import { selectWorkspace } from "./harness/team.ts";
import { until } from "./harness/wait.ts";

const database = useTestDatabase();

/** The signed-in account of the desktop; fails when nobody is signed in. */
function signedIn({ desktop }: Computer) {
  const { account } = desktop.account.status();
  assert.ok(account.kind === "signed_in", desktop.describe());
  return account;
}

function connected({ desktop }: Computer): Promise<void> {
  return until(
    () => desktop.connection.status().state === "connected",
    () => `the desktop is connected; ${desktop.describe()}`,
  );
}

test("a person signs in through the browser and is still signed in after a restart", async (t) => {
  const server = await startServer(t, database());
  const computer = await newComputer(server, newPerson("Ada"));
  assert.equal(computer.desktop.account.status().account.kind, "signed_out");

  await computer.signIn();
  const first = signedIn(computer);
  assert.equal(first.login, computer.person.login);
  assert.equal(first.displayName, "Ada");
  await connected(computer);

  // The next start has only the files: the key that it reads must still
  // sign what the server accepts, for a request and for the WebSocket.
  await computer.restart();
  await connected(computer);
  assert.deepEqual(signedIn(computer), first);
  const created =
    await computer.desktop.actions.creation.createWorkspace("Team");
  assert.equal(created.outcome, "ok", JSON.stringify(created));
});

test("a request after the access token expired gets a new token and succeeds", async (t) => {
  const server = await startServer(t, database());
  const computer = await newComputer(server, newPerson("Ada"));
  await computer.signIn();
  await connected(computer);
  const { creation } = computer.desktop.actions;
  const tokens = () =>
    computer.network
      .answered()
      .filter((request) => request === "POST /auth/access-token 200").length;

  assert.equal((await creation.createWorkspace("One")).outcome, "ok");
  const before = tokens();
  const second = await creation.createWorkspace("Two");
  assert.ok(second.outcome === "ok", JSON.stringify(second));
  assert.equal(tokens(), before, "a token that is still good is used again");
  // The reads of the new workspace end first: one that is on its way while
  // the clock jumps would arrive with a token that had just expired.
  await selectWorkspace(computer, second.workspaceId);
  await until(
    () => computer.desktop.grantsUsable() && computer.network.idle(),
    () => `the workspace loads; ${computer.desktop.describe()}`,
  );

  // The server's tokens last 15 minutes.
  server.clock.advance(16 * MINUTE);
  const late = await creation.createWorkspace("Three");
  assert.equal(late.outcome, "ok", JSON.stringify(late));
  assert.equal(tokens(), before + 1);
  // The desktop replaces the token by its own clock. A lifetime that differs
  // from the server's would show as a refused request, which it repeats.
  const refused = computer.network
    .answered()
    .filter((request) => request.endsWith(" 401"));
  assert.deepEqual(refused, []);
});

test("a renewal whose answer was lost keeps the device signed in after a restart", async (t) => {
  const server = await startServer(t, database());
  const computer = await newComputer(server, newPerson("Ada"));
  await computer.signIn();
  await connected(computer);
  const first = signedIn(computer);

  // The server replaces the device's key with the new one, and the desktop
  // never hears it: from here on, only the new key works, and the desktop
  // holds both without knowing which.
  server.clock.advance(26 * DAY);
  computer.network.loseNextAnswer(/^POST \/auth\/sign-in$/);
  await computer.signIn();
  assert.ok(
    computer.network.answered().includes("POST /auth/sign-in 200"),
    "the server took the renewal",
  );
  assert.equal(computer.desktop.account.status().replacementPending, true);

  await computer.restart();
  await connected(computer);
  await until(
    () => !computer.desktop.account.status().replacementPending,
    () => `the replacement is confirmed; ${computer.desktop.describe()}`,
  );
  const renewed = signedIn(computer);
  assert.equal(renewed.deviceId, first.deviceId);
  // The connection brought the new end of the sign-in, 30 days from now.
  await until(
    () =>
      Date.parse(signedIn(computer).signInExpiresAt) >
      Date.parse(first.signInExpiresAt) + 25 * DAY,
    () => `the new end of the sign-in; ${computer.desktop.describe()}`,
  );
});

test("a sign-out without a connection reaches the server once the network is back", async (t) => {
  const server = await startServer(t, database());
  const person = newPerson("Ada");
  const computer = await newComputer(server, person);
  await computer.signIn();
  await connected(computer);
  const { deviceId } = signedIn(computer);

  await computer.goOffline();
  assert.deepEqual(await computer.desktop.account.signOut(), {
    outcome: "pending",
  });
  // The report also outlives the end of the application.
  await computer.restart();
  const { account } = computer.desktop;
  assert.equal(account.status().device, "sign_out_report_pending");

  computer.network.restore();
  computer.desktop.systemResumed();
  await until(
    () => account.status().device === "signed_out",
    () => `the server heard the sign-out; ${computer.desktop.describe()}`,
  );
  const rows = await server.database.select().from(devices);
  const device = rows.find(({ id }) => id === deviceId);
  assert.ok(device?.signedOutAt, "the server signed the device out");
  assert.equal(computer.desktop.connection.status().state, "offline");

  // The device itself stays: the person signs in again on the same one.
  server.clock.advance(MINUTE);
  await computer.signIn();
  await connected(computer);
  assert.equal(signedIn(computer).login, person.login);
});

test("a device that its person removes on another computer signs out at once and deletes its key", async (t) => {
  const server = await startServer(t, database());
  const person = newPerson("Ada");
  const lost = await newComputer(server, person);
  await lost.signIn();
  await connected(lost);
  const { deviceId } = signedIn(lost);
  assert.ok((await lost.files()).includes("device-key.json"));

  const laptop = await newComputer(server, person);
  await laptop.signIn();
  await connected(laptop);
  const { devices: list } = laptop.desktop;
  list.load();
  await until(
    () => list.state().devices.some(({ id }) => id === deviceId),
    () => `the laptop lists the other device; ${laptop.desktop.describe()}`,
  );
  assert.deepEqual(await list.revokeDevice(deviceId, "removed"), {
    outcome: "revoked",
    reason: "removed",
  });

  // Nobody touches the other computer: the server's close of its connection
  // has to say why, in the words that the desktop acts on.
  await until(
    () => lost.desktop.account.status().device === "revoked",
    () => `the other device signs out; ${lost.desktop.describe()}`,
  );
  await until(
    async () => !(await lost.files()).includes("device-key.json"),
    "the other device deletes its key",
  );
  assert.notEqual(lost.desktop.connection.status().state, "connected");
  assert.equal(laptop.desktop.connection.status().state, "connected");
});
