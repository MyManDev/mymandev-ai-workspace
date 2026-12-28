import { useTestDatabase } from "@mymandev/api/src/auth/device-test-support.ts";
import {
  conversations,
  devices,
  messages,
  postChatMessage,
} from "@mymandev/database";
import { newId } from "@mymandev/protocol";
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Computer, signedInComputer } from "./harness/computer.ts";
import { seededRandom } from "./harness/random.ts";
import { type JointServer, startServer } from "./harness/server.ts";
import { openProject, startTeam, type Team } from "./harness/team.ts";
import { until } from "./harness/wait.ts";

const database = useTestDatabase();

type Line = Readonly<{ seq: number; body: string }>;

/** What the server stores of the project's chat, the oldest first. */
async function stored(
  server: JointServer,
  projectId: string,
): Promise<readonly Line[]> {
  const chats = await server.database.select().from(conversations);
  const chat = chats.find((row) => row.projectId === projectId);
  const rows = await server.database.select().from(messages);
  return rows
    .filter((row) => row.conversationId === chat?.id)
    .map(({ seq, body }) => ({ seq, body }))
    .sort((a, b) => a.seq - b.seq);
}

/** What the computer shows of the open chat, in its own order. */
function shown({ desktop }: Computer): readonly Line[] {
  return desktop.chat.state().messages.map(({ seq, body }) => ({ seq, body }));
}

/**
 * Stores messages of Ada as the server does when her desktop sends them. A
 * desktop sends at most one waiting message a second, too slow for a page.
 */
async function storeFromAda(
  server: JointServer,
  { ada, workspaceId, projectId }: Team,
  bodies: readonly string[],
): Promise<void> {
  const { account } = ada.desktop.account.status();
  assert.ok(account.kind === "signed_in");
  const rows = await server.database.select().from(devices);
  const device = rows.find(({ id }) => id === account.deviceId);
  assert.ok(device !== undefined, "the server knows Ada's device");
  for (const body of bodies) {
    const result = await postChatMessage(server.database, {
      actor: { workspaceId, userId: device.userId, deviceId: device.id },
      projectId,
      eventId: newId(),
      body,
      now: new Date(server.clock.now()),
    });
    assert.ok(result.posted, JSON.stringify(result));
  }
}

function say({ desktop }: Computer, body: string): void {
  const sent = desktop.chat.send(body);
  assert.equal(sent.kind, "accepted", JSON.stringify(sent));
}

/** Waits until the computer has nothing left to send. */
function nothingPending({ desktop, person }: Computer): Promise<void> {
  return until(
    () => desktop.chat.state().pending.length === 0,
    () =>
      `every message of ${person.name} is sent; ` +
      `${JSON.stringify(desktop.chat.state().pending)} ${desktop.describe()}`,
  );
}

test("a person who was offline reads every missed message once, also more than one page of them", async (t) => {
  const server = await startServer(t, database());
  const team = await startTeam(server);
  const { ada, bob, projectId } = team;
  say(ada, "before");
  await until(() => shown(bob).length === 1, "Bob reads the first message");

  await bob.goOffline();
  // More than the 50 messages of one page of the history.
  const missed = Array.from({ length: 60 }, (_, n) => `missed ${n + 1}`);
  await storeFromAda(server, team, missed);
  await bob.goOnline();
  await until(
    () => shown(bob).at(-1)?.seq === missed.length + 1,
    () => `Bob reads the last message; ${bob.desktop.describe()}`,
  );

  // The page does not reach back to what Bob already had. The desktop has to
  // say so and offer the older messages, or the gap would stay unseen.
  const lines = await stored(server, projectId);
  assert.deepEqual(shown(bob), lines.slice(-shown(bob).length));
  assert.equal(bob.desktop.chat.state().hasOlder, true);
  assert.equal(bob.desktop.chat.loadOlder(), "started");
  await until(
    () => !bob.desktop.chat.state().hasOlder,
    () => `Bob reads the older messages; ${bob.desktop.describe()}`,
  );
  assert.deepEqual(shown(bob), lines);
  assert.deepEqual(
    lines.map(({ body }) => body),
    ["before", ...missed],
  );
});

test("a message whose acknowledgement was lost is sent again and stored once", async (t) => {
  const server = await startServer(t, database());
  const { ada, bob, projectId } = await startTeam(server);

  // Bob's message arrives, and he never hears it: the desktop cannot tell
  // this from a message that was lost on the way.
  bob.network.loseIncomingFrames();
  say(bob, "Did this arrive?");
  await until(() => shown(ada).length === 1, "Ada reads Bob's message");
  assert.deepEqual(
    bob.desktop.chat.state().pending.map(({ body }) => body),
    ["Did this arrive?"],
  );

  await bob.goOffline();
  say(bob, "And this?");
  await bob.goOnline();
  await nothingPending(bob);
  for (const computer of [ada, bob]) {
    await until(
      () => shown(computer).length === 2,
      () => `${computer.person.name} reads both messages`,
    );
  }
  const lines = await stored(server, projectId);
  assert.deepEqual(
    lines.map(({ body }) => body),
    ["Did this arrive?", "And this?"],
  );
  assert.deepEqual(shown(ada), lines);
  assert.deepEqual(shown(bob), lines);
});

/** Change it to walk another way; the test's name shows it in a failure. */
const SEED = 20261228;

test(`three computers that write and lose their connections at random end with the same chat (seed ${SEED})`, async (t) => {
  const random = seededRandom(SEED);
  const server = await startServer(t, database());
  const { ada, bob, workspaceId, projectId } = await startTeam(server);
  // Bob also writes on a second computer, with a second device.
  const laptop = await signedInComputer(server, bob.person);
  await openProject(laptop, workspaceId, projectId);
  const computers = [ada, bob, laptop];
  const written: string[][] = [[], [], []];
  const offline = new Set<number>();

  // No computer ever shows a message twice or a gap between two messages.
  const problems: string[] = [];
  for (const [n, computer] of computers.entries()) {
    t.after(
      computer.desktop.chat.onChange(({ messages: held }) => {
        for (const [i, { seq }] of held.entries()) {
          const before = held[i - 1];
          if (before !== undefined && seq !== before.seq + 1) {
            problems.push(`computer ${n} shows ${seq} after ${before.seq}`);
          }
        }
      }),
    );
  }

  /** How often a message was stored without its writer hearing of it. */
  let unheard = 0;
  for (let step = 0; step < 24; step += 1) {
    const n = random.below(computers.length);
    const computer = computers[n];
    const bodies = written[n];
    assert.ok(computer !== undefined && bodies !== undefined);
    const { chat, workspaces } = computer.desktop;
    const write = () => {
      const body = `${n}-${bodies.length}`;
      say(computer, body);
      bodies.push(body);
      return body;
    };
    const choice = random.below(10);
    if (choice < 5) {
      // Few enough that the waiting ones, one a second, go out soon.
      if (chat.state().pending.length < 3) {
        write();
      }
    } else if (offline.has(n)) {
      offline.delete(n);
      await computer.goOnline();
    } else {
      if (choice >= 8) {
        // The connection dies without a sign of it: the server still gets
        // the next message, and its acknowledgement does not arrive.
        await nothingPending(computer);
        await until(
          () =>
            chat.state().status === "ready" && workspaces.gateLive(workspaceId),
          () => `computer ${n} is ready; ${computer.desktop.describe()}`,
        );
        computer.network.loseIncomingFrames();
        const body = write();
        await until(
          async () =>
            (await stored(server, projectId)).some(
              (line) => line.body === body,
            ),
          `the server stores ${body}`,
        );
        unheard += 1;
      }
      offline.add(n);
      await computer.goOffline();
    }
  }
  assert.ok(unheard > 0, "the walk loses at least one acknowledgement");
  for (const computer of computers) {
    await computer.goOffline();
    await computer.goOnline();
  }

  const count = written.flat().length;
  for (const computer of computers) {
    await nothingPending(computer);
  }
  const lines = await stored(server, projectId);
  assert.deepEqual(
    lines.map(({ body }) => body).sort(),
    written.flat().sort(),
    "every message is stored once",
  );
  for (const [n, computer] of computers.entries()) {
    await until(
      () => shown(computer).at(-1)?.seq === count,
      `computer ${n} reads the last message`,
    );
    assert.deepEqual(shown(computer), lines, `computer ${n}`);
  }
  assert.deepEqual(problems, [], "no gap and no message twice");
});
