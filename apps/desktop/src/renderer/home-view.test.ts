import { expect, test } from "vitest";
import type { WorkspaceView } from "../shared/ipc-contract.ts";
import { describeHome } from "./home-view.ts";
import type { ProjectSummary } from "./screens.ts";

const PROJECTS: readonly ProjectSummary[] = [
  { id: "project-a", name: "Project A" },
];

/** What the home screen shows for this workspace state. */
function home(overrides: Partial<WorkspaceView> = {}) {
  const state = {
    revision: 1,
    status: "ready",
    workspaces: [
      { id: "workspace-a", name: "Workspace A" },
      { id: "workspace-b", name: "Workspace B" },
    ],
    selectedWorkspaceId: "workspace-b",
    projects: [],
    openProjectId: null,
    ...overrides,
  } as WorkspaceView;
  return describeHome({ kind: "known", state }, state.projects);
}

const NO_WORKSPACES = { workspaces: [], selectedWorkspaceId: null } as const;
const UNAVAILABLE = { status: "unavailable", problem: "failed" } as const;

test("projects that were loaded show in every state of the selected workspace, and none only once the workspace is loaded", () => {
  const shown = {
    kind: "projects",
    workspaceName: "Workspace B",
    projects: PROJECTS,
  };
  expect(home({ projects: PROJECTS })).toEqual(shown);
  expect(home({ projects: PROJECTS, ...UNAVAILABLE })).toEqual(shown);
  expect(home({ projects: PROJECTS, status: "loading" })).toEqual(shown);

  expect(home()).toEqual({ ...shown, projects: [] });
  const unknown = { kind: "unknown", workspaceName: "Workspace B" };
  expect(home({ status: "loading" })).toEqual(unknown);
  expect(home(UNAVAILABLE)).toEqual(unknown);
});

test("no workspace is said only once the list is loaded, and a list without a selected workspace is its own case", () => {
  expect(home(NO_WORKSPACES)).toEqual({ kind: "no_workspace" });
  const unknown = { kind: "unknown", workspaceName: undefined };
  expect(home({ ...NO_WORKSPACES, status: "loading" })).toEqual(unknown);
  expect(home({ ...NO_WORKSPACES, ...UNAVAILABLE })).toEqual(unknown);
  expect(describeHome({ kind: "pending" }, [])).toEqual(unknown);
  expect(describeHome({ kind: "unavailable" }, [])).toEqual(unknown);

  expect(home({ selectedWorkspaceId: null })).toEqual({
    kind: "none_selected",
  });
  expect(home({ ...NO_WORKSPACES, status: "signed_out" })).toEqual({
    kind: "signed_out",
  });
});

test("a selected workspace that the list does not hold has no name", () => {
  expect(home({ workspaces: [], projects: PROJECTS })).toEqual({
    kind: "projects",
    workspaceName: undefined,
    projects: PROJECTS,
  });
});
