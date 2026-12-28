import { useTestDatabase } from "@mymandev/api/src/auth/device-test-support.ts";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type Computer } from "./harness/computer.ts";
import type { AgentRun } from "./harness/runs.ts";
import { startServer } from "./harness/server.ts";
import { startTeam, type Team } from "./harness/team.ts";
import { found, until } from "./harness/wait.ts";

const database = useTestDatabase();

type HostedAgent = Readonly<{ agentId: string; providerConnectionId: string }>;

/**
 * Bob makes an agent on his computer, with a provider connection and the
 * permission to use it, as he does on the screens. The key is not a real
 * one, and nothing is ever sent to a provider.
 */
async function makeAgent(
  { desktop }: Computer,
  projectId: string,
): Promise<HostedAgent> {
  const { providerConnections, agentCreation, agents, grants } = desktop;
  await until(
    () => providerConnections.state().status === "ready",
    () => `the provider connections load; ${desktop.describe()}`,
  );
  const registered = await providerConnections.register("claude", "Work");
  assert.equal(registered.outcome, "ok", JSON.stringify(registered));
  const { id } = await found(
    () => providerConnections.state().connections[0],
    "the provider connection is listed",
  );
  const saved = await providerConnections.saveKey(
    id,
    "not-a-real-key-0001",
    "claude-opus-5-6",
  );
  assert.equal(saved.outcome, "ok", JSON.stringify(saved));
  const created = await agentCreation.create(projectId, "Builder");
  assert.ok(created.outcome === "ok", JSON.stringify(created));
  const { agentId } = created;
  await until(
    () => agents.state().agents.some((agent) => agent.id === agentId),
    "the agent is listed",
  );
  const granted = await grants.grant(agentId, {
    capability: "provider.use",
    scopeId: id,
    lifetimeSeconds: null,
  });
  assert.equal(granted.outcome, "ok", JSON.stringify(granted));
  return { agentId, providerConnectionId: id };
}

/** Bob asks his agent for work in the chat; resolves once it works. */
async function startRun(
  bob: Computer,
  projectId: string,
  agent: HostedAgent,
): Promise<AgentRun> {
  const { chat, runRequests } = bob.desktop;
  assert.equal(chat.send("Please build it").kind, "accepted");
  const message = await found(
    () => chat.state().messages.find(({ body }) => body === "Please build it"),
    "Bob's message is stored",
  );
  const requested = await runRequests.request({
    projectId,
    ...agent,
    repositoryId: null,
    inputMessageId: message.id,
  });
  assert.ok(requested.outcome === "ok", JSON.stringify(requested));
  return bob.runs.working(requested.runId);
}

/** How the computer shows the run: its state, with a reason if any. */
function runShown({ desktop }: Computer, { execution }: AgentRun) {
  const { unfinishedRuns, finishedRuns } = desktop.agents.state();
  const run = [...unfinishedRuns, ...finishedRuns].find(
    ({ id }) => id === execution.run.runId,
  );
  return run?.reason ? `${run.state}: ${run.reason}` : run?.state;
}

function showsRun(computer: Computer, run: AgentRun, state: string) {
  return until(
    () => runShown(computer, run) === state,
    () =>
      `${computer.person.name} sees the run as ${state}, not as ` +
      `${runShown(computer, run)}; ${computer.desktop.describe()}`,
  );
}

async function startAgentTeam(t: TestContext) {
  const team = await startTeam(await startServer(t, database()));
  const run = await startRun(
    team.bob,
    team.projectId,
    await makeAgent(team.bob, team.projectId),
  );
  return { ...team, run };
}

/** The run asks, and both computers show the question. */
async function ask({ ada, bob, run }: Team & { run: AgentRun }) {
  const outcome = run.execution.ask({
    question: "Which database?",
    choices: ["SQLite", "PostgreSQL"],
  });
  for (const computer of [ada, bob]) {
    await until(
      () => computer.desktop.decisions.state().open.length === 1,
      () =>
        `${computer.person.name} sees the question; ` +
        computer.desktop.describe(),
    );
    await showsRun(computer, run, "awaiting_input: waiting_for_answer");
  }
  const [question] = bob.desktop.decisions.state().open;
  assert.ok(question !== undefined);
  return { decisionId: question.id, outcome };
}

test("a run on one computer shows on the other one, from its start to its answer in the chat", async (t) => {
  const { ada, bob, run } = await startAgentTeam(t);
  await showsRun(ada, run, "running");
  await showsRun(bob, run, "running");
  const [agent] = ada.desktop.agents.state().agents;
  assert.equal(agent?.name, "Builder");
  // The host's own permission check allows what Bob granted at the server.
  const { agentId, providerConnectionId } = run.execution.run;
  const check = run.execution.check(
    { agentId, capability: "provider.use", providerConnectionId },
    undefined,
  );
  assert.ok(check.allowed, JSON.stringify(check));
  check.end();

  await run.finish("It is built.");
  for (const computer of [ada, bob]) {
    await showsRun(computer, run, "completed");
    const { chat } = computer.desktop;
    const answer = await found(
      () => chat.state().messages.find(({ body }) => body === "It is built."),
      `${computer.person.name} reads the agent's answer`,
    );
    assert.equal(chat.authorName(answer.author), "Builder");
  }
});

test("a question of a run closes on both computers when the agent's owner answers it", async (t) => {
  const team = await startAgentTeam(t);
  const { ada, bob, projectId, run } = team;
  const { decisionId, outcome } = await ask(team);

  // Ada sees the question, and it is not hers to answer.
  const refused = await ada.desktop.decisions.answer(
    projectId,
    decisionId,
    "SQLite",
  );
  assert.ok(
    refused.outcome === "refused" && refused.reason === "not_owner",
    JSON.stringify(refused),
  );
  const answered = await bob.desktop.decisions.answer(
    projectId,
    decisionId,
    "PostgreSQL",
  );
  assert.deepEqual(answered, { outcome: "ok" });
  const heard = await outcome;
  assert.ok(heard.outcome === "answered", JSON.stringify(heard));
  assert.equal(heard.body, "PostgreSQL");

  for (const computer of [ada, bob]) {
    const { decisions } = computer.desktop;
    const closed = await found(
      () => decisions.state().closed[0],
      `${computer.person.name} sees the question closed`,
    );
    assert.equal(closed.state, "answered");
    assert.equal(closed.answer?.body, "PostgreSQL");
    assert.deepEqual(decisions.state().open, []);
    await showsRun(computer, run, "running");
  }
  await run.finish("Done with PostgreSQL.");
  await showsRun(ada, run, "completed");
});

test("an answer whose reply was lost reaches the waiting run once and is stored once", async (t) => {
  const team = await startAgentTeam(t);
  const { ada, bob, projectId, run } = team;
  const { decisionId, outcome } = await ask(team);

  // The server stores the answer, and its reply is lost: the desktop sends
  // the same answer again, and the server has to know it again.
  bob.network.loseNextAnswer(/^POST .*\/answer$/);
  const answered = await bob.desktop.decisions.answer(
    projectId,
    decisionId,
    "SQLite",
  );
  assert.deepEqual(answered, { outcome: "ok" });
  const answers = bob.network
    .answered()
    .filter((request) => /^POST .*\/answer /.test(request));
  assert.equal(answers.length, 2, answers.join(", "));
  assert.ok(answers.every((request) => request.endsWith(" 200")));

  const heard = await outcome;
  assert.ok(heard.outcome === "answered", JSON.stringify(heard));
  assert.equal(heard.body, "SQLite");
  await showsRun(ada, run, "running");
  assert.deepEqual(
    ada.desktop.decisions.state().closed.map(({ answer }) => answer?.body),
    ["SQLite"],
  );
});

test("removing the owner of a waiting agent ends its run on the host and closes the question for the others", async (t) => {
  const team = await startAgentTeam(t);
  const { ada, bob, workspaceId, run } = team;
  const { outcome } = await ask(team);
  const bobsId = await found(
    () => bob.desktop.workspaces.ownMemberId(workspaceId),
    "Bob's desktop knows who he is",
  );
  const removed = await ada.desktop.actions.people.remove(workspaceId, bobsId);
  assert.equal(removed.outcome, "ok", JSON.stringify(removed));

  // Bob's agent must stop on his computer, although he may no longer read
  // the workspace that would tell him so.
  assert.deepEqual(await outcome, { outcome: "ended" });
  assert.equal(run.execution.signal.aborted, true);
  await showsRun(ada, run, "cancelled: member_removed");
  await until(
    () => ada.desktop.decisions.state().open.length === 0,
    "the question closes for Ada",
  );
  assert.equal(ada.desktop.decisions.state().closed[0]?.state, "ended");
});
