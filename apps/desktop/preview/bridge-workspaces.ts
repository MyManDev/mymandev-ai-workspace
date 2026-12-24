import type { DesktopBridge } from "../src/shared/desktop-bridge.ts";
import {
  WorkspaceViewSchema,
  type WorkspaceActionResult,
  type WorkspaceSwitchOptions,
  type WorkspaceView,
} from "../src/shared/ipc-contract.ts";
import { answer, OK, refused } from "./answers.ts";
import { newWorkspace } from "./sample-people.ts";
import type { Store } from "./store.ts";
import {
  changeProject,
  changeWorkspace,
  emptyProject,
  isSignedIn,
  openProject,
  selectedWorkspace,
  type World,
} from "./world.ts";

export function workspaceParts(
  store: Store,
): Pick<DesktopBridge, "workspaces"> {
  const workspaces = store.topic(
    WorkspaceViewSchema,
    (world, revision): WorkspaceView => ({
      status: isSignedIn(world) ? "ready" : "signed_out",
      revision,
      workspaces: isSignedIn(world)
        ? world.workspaces.map(({ id, name }) => ({ id, name }))
        : [],
      selectedWorkspaceId: selectedWorkspace(world)?.id ?? null,
      projects: (selectedWorkspace(world)?.projects ?? []).map(
        ({ id, name }) => ({ id, name }),
      ),
      openProjectId: openProject(world)?.id ?? null,
    }),
  );

  /** Does the switch, or asks first while messages of the open project wait. */
  function leaveProject(
    options: WorkspaceSwitchOptions | undefined,
    next: (world: World) => World,
  ): Promise<WorkspaceActionResult> {
    const open = openProject(store.world());
    const count = open?.pending.length ?? 0;
    if (open === undefined || count === 0) {
      store.change(next);
    } else if (options?.discardWaiting === true) {
      store.change((world) =>
        next(
          changeProject(world, open.id, (project) => ({
            ...project,
            pending: [],
          })),
        ),
      );
    } else {
      return answer({
        outcome: "waiting",
        count,
        mayBeStoredCount: open.pending.filter(({ mayBeStored }) => mayBeStored)
          .length,
      });
    }
    return answer(OK);
  }

  return {
    workspaces: {
      getState: workspaces.get,
      subscribeState: workspaces.subscribe,
      select: (workspaceId, options) => {
        const world = store.world();
        if (!world.workspaces.some(({ id }) => id === workspaceId)) {
          return answer({ outcome: "refused", reason: "not_found" });
        }
        return workspaceId === world.selectedWorkspaceId
          ? answer(OK)
          : leaveProject(options, (current) => ({
              ...current,
              selectedWorkspaceId: workspaceId,
              openProjectId: null,
            }));
      },
      openProject: (projectId, options) => {
        const world = store.world();
        if (projectId === (openProject(world)?.id ?? null)) {
          return answer(OK);
        }
        const known = selectedWorkspace(world)?.projects.some(
          ({ id }) => id === projectId,
        );
        return projectId !== null && known !== true
          ? answer({ outcome: "refused", reason: "not_found" })
          : leaveProject(options, (current) => ({
              ...current,
              openProjectId: projectId,
            }));
      },
      create: (name) => {
        const created = newWorkspace(name);
        store.change((world) => ({
          ...world,
          workspaces: [created, ...world.workspaces],
          selectedWorkspaceId: created.id,
          openProjectId: null,
        }));
        return answer({
          outcome: "ok",
          workspaceId: created.id,
          selected: true,
        });
      },
      createProject: (workspaceId, name) => {
        const workspace = selectedWorkspace(store.world());
        if (workspace?.id !== workspaceId) {
          return answer(refused("not_selected"));
        }
        if (
          workspace.projects.some(
            (project) => project.name.toLowerCase() === name.toLowerCase(),
          )
        ) {
          return answer(refused("conflict"));
        }
        const created = emptyProject(name);
        store.change((world) =>
          changeWorkspace(world, workspaceId, (current) => ({
            ...current,
            projects: [...current.projects, created],
          })),
        );
        return answer({ outcome: "ok", projectId: created.id });
      },
      // Nothing is written to the clipboard.
      copyId: () => answer(OK),
    },
  };
}
