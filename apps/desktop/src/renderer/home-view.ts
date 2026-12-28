import { PRODUCT_NAME } from "../shared/product.ts";
import type { ProjectSummary } from "./screens.ts";
import { noDeviceSignedIn, type WorkspacePanelView } from "./workspace-view.ts";

/** The fixed texts of the home screen, apart from the sign-in and the form. */
export const HOME_MESSAGES = Object.freeze({
  /** What the application is, for a person who is not signed in. */
  product: `${PRODUCT_NAME} is a place where people and their AI agents work together on software projects.`,
  /** While the projects are not known. */
  openProject:
    "Open a project to see its chat, tasks, decisions, and permissions, and its agents and repositories.",
  projects: "Projects",
  /** What a project is for, after "No projects yet." */
  projectPurpose:
    "A project is where people and their agents share a chat and work on the same repositories.",
  /** The sidebar says it with a dot and "People, new claims". */
  newClaims: "There are new claims on the People screen.",
  goToPeople: "Go to People",
  goToJoin: "Go to Join",
});

/** What the home screen shows of the workspaces and the projects. */
export type HomeView =
  /** No device is signed in and ready. */
  | { readonly kind: "signed_out" }
  /** The account has no workspace, so the screen offers to create one. */
  | { readonly kind: "no_workspace" }
  /** Workspaces are listed, and none is selected. */
  | { readonly kind: "none_selected" }
  /** The selected workspace's projects, from none. */
  | {
      readonly kind: "projects";
      readonly workspaceName: string | undefined;
      readonly projects: readonly ProjectSummary[];
    }
  /**
   * The projects are not known: before the first state, while they load, or
   * when they could not be loaded. The screen then lists none and never says
   * that there are none.
   */
  | { readonly kind: "unknown"; readonly workspaceName: string | undefined };

/**
 * What the home screen shows for the workspace state `workspaces` and the
 * shell's `projects`, the ones that the sidebar lists. Projects that were
 * loaded before stay, also while the server cannot be reached.
 */
export function describeHome(
  workspaces: WorkspacePanelView,
  projects: readonly ProjectSummary[],
): HomeView {
  if (workspaces.kind !== "known") {
    return { kind: "unknown", workspaceName: undefined };
  }
  if (noDeviceSignedIn(workspaces)) {
    return { kind: "signed_out" };
  }
  const { status, selectedWorkspaceId, workspaces: listed } = workspaces.state;
  if (selectedWorkspaceId === null) {
    if (listed.length > 0) {
      return { kind: "none_selected" };
    }
    return status === "ready"
      ? { kind: "no_workspace" }
      : { kind: "unknown", workspaceName: undefined };
  }
  const workspaceName = listed.find(
    ({ id }) => id === selectedWorkspaceId,
  )?.name;
  return projects.length > 0 || status === "ready"
    ? { kind: "projects", workspaceName, projects }
    : { kind: "unknown", workspaceName };
}
