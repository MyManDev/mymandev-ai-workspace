import type { ProjectId, WorkspaceId } from "@mymandev/protocol";
import assert from "node:assert/strict";
import { type Computer, signedInComputer } from "./computer.ts";
import { type JointServer, newPerson } from "./server.ts";
import { found, until } from "./wait.ts";

/** Opens a project as the person does: its workspace first, then itself. */
export async function openProject(
  { desktop, person }: Computer,
  workspaceId: string,
  projectId: string,
): Promise<void> {
  const { actions, workspaces } = desktop;
  await selectWorkspace({ desktop, person }, workspaceId);
  await until(
    () => workspaces.state().projects.some(({ id }) => id === projectId),
    `${person.name} sees the project`,
  );
  assert.equal(actions.workspaces.openProject(projectId).outcome, "ok");
  await until(
    () =>
      desktop.chat.state().projectId === projectId &&
      desktop.chat.state().status === "ready" &&
      desktop.agents.gateLive() &&
      desktop.decisions.state().status === "ready",
    () => `the project loads for ${person.name}; ${desktop.describe()}`,
  );
}

export async function selectWorkspace(
  { desktop, person }: Pick<Computer, "desktop" | "person">,
  workspaceId: string,
): Promise<void> {
  const { actions, workspaces } = desktop;
  await until(
    () => workspaces.state().workspaces.some(({ id }) => id === workspaceId),
    () => `${person.name} sees the workspace; ${desktop.describe()}`,
  );
  if (workspaces.selectedWorkspaceId() !== workspaceId) {
    const selected = await actions.workspaces.selectWorkspace(workspaceId);
    assert.equal(selected.outcome, "ok");
  }
  await until(
    () => workspaces.gateLive(workspaceId as WorkspaceId),
    () => `the workspace loads for ${person.name}; ${desktop.describe()}`,
  );
}

/** Adds a person to the owner's workspace and gives out an invite code. */
export async function invite(
  owner: Computer,
  workspaceId: string,
  name: string,
): Promise<string> {
  const { actions, workspaces } = owner.desktop;
  const defined = await actions.people.define(workspaceId, name);
  assert.equal(defined.outcome, "ok", JSON.stringify(defined));
  const person = await found(
    () => workspaces.people().find(({ displayName }) => displayName === name),
    `${name} is in the owner's list of people`,
  );
  const created = await actions.invitations.create(
    workspaceId,
    person.id,
    null,
  );
  assert.ok(created.outcome === "ok", JSON.stringify(created));
  return created.code;
}

export interface Team {
  /** The owner of the workspace. */
  readonly ada: Computer;
  /** A member of it. */
  readonly bob: Computer;
  readonly workspaceId: WorkspaceId;
  readonly projectId: ProjectId;
}

/**
 * Ada's workspace with one project, and Bob, who joined with an invitation.
 * Both have the project open. Everything is made through the desktops, as
 * the two people would, so every test that starts here also crosses these
 * steps.
 */
export async function startTeam(server: JointServer): Promise<Team> {
  const ada = await signedInComputer(server, newPerson("Ada"));
  const bob = await signedInComputer(server, newPerson("Bob"));
  const { creation } = ada.desktop.actions;
  const workspace = await creation.createWorkspace("Team");
  assert.ok(workspace.outcome === "ok", JSON.stringify(workspace));
  const workspaceId = workspace.workspaceId as WorkspaceId;
  await selectWorkspace(ada, workspaceId);
  const project = await creation.createProject(workspaceId, "App");
  assert.ok(project.outcome === "ok", JSON.stringify(project));
  const projectId = project.projectId as ProjectId;
  const code = await invite(ada, workspaceId, "Bob");
  const accepted = await bob.desktop.actions.invitations.accept(code);
  assert.equal(accepted.outcome, "ok", JSON.stringify(accepted));
  await openProject(ada, workspaceId, projectId);
  await openProject(bob, workspaceId, projectId);
  return { ada, bob, workspaceId, projectId };
}

/** The names of the active people that this computer shows, sorted. */
export function activePeople({ desktop }: Computer): readonly string[] {
  return desktop.workspaces
    .people()
    .filter(({ removedAt }) => removedAt === null)
    .map(({ displayName, role }) => `${displayName}: ${role}`)
    .sort();
}
