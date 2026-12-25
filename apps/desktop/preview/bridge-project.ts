import type { DesktopBridge } from "../src/shared/desktop-bridge.ts";
import {
  AgentActivityViewSchema,
  ChatViewSchema,
  GrantsViewSchema,
  ProjectRepositoriesViewSchema,
  RepositoryListSchema,
  ShellActivityViewSchema,
  type AgentRunView,
  type ChatPendingView,
  type AgentActivityView,
  type ChatView,
  type GrantsView,
  type ProjectRepositoriesView,
  type RepositoryList,
  type ShellActivityView,
} from "../src/shared/ipc-contract.ts";
import { answer, later, OK, refused } from "./answers.ts";
import type { Store } from "./store.ts";
import {
  changeProject,
  inDays,
  inMinutes,
  isConnected,
  isSignedIn,
  newId,
  openProject,
  type SampleProject,
  type World,
} from "./world.ts";

type ProjectParts = Pick<
  DesktopBridge,
  | "chat"
  | "agents"
  | "shell"
  | "grants"
  | "repositories"
  | "projectRepositories"
>;

/** The status and the IDs that every state of the open project starts with. */
function projectFields(world: World, revision: number) {
  const project = openProject(world);
  return {
    status:
      project === undefined ? ("no_project" as const) : ("ready" as const),
    revision,
    workspaceId: project === undefined ? null : world.selectedWorkspaceId,
    projectId: project?.id ?? null,
  };
}

function isHostedHere(project: SampleProject, agentId: string): boolean {
  return project.agents.some(
    (agent) => agent.id === agentId && agent.grantableHere,
  );
}

export function projectParts(store: Store): ProjectParts {
  const chat = store.topic(ChatViewSchema, (world, revision): ChatView => {
    const project = openProject(world);
    return {
      ...projectFields(world, revision),
      messages: project?.messages ?? [],
      moreMessages: 0,
      older:
        project === undefined || project.olderMessages.length === 0
          ? "none"
          : "available",
      pending: project?.pending ?? [],
      morePending: 0,
      mayBeStoredCount: (project?.pending ?? []).filter(
        ({ mayBeStored }) => mayBeStored,
      ).length,
    };
  });
  const agents = store.topic(
    AgentActivityViewSchema,
    (world, revision): AgentActivityView => {
      const project = openProject(world);
      return {
        ...projectFields(world, revision),
        agents: project?.agents ?? [],
        unfinishedRuns: project?.unfinishedRuns ?? [],
        moreUnfinishedRuns: 0,
        finishedRuns: project?.finishedRuns ?? [],
      };
    },
  );
  const shell = store.topic(
    ShellActivityViewSchema,
    (world, revision): ShellActivityView => ({
      revision,
      commands: isSignedIn(world) ? world.commands : [],
      moreCommands: 0,
    }),
  );
  const grants = store.topic(
    GrantsViewSchema,
    (world, revision): GrantsView => {
      const project = openProject(world);
      return {
        revision,
        projectId: project?.id ?? null,
        usable: isSignedIn(world),
        grants:
          project?.grants.filter((grant) =>
            isHostedHere(project, grant.agentId),
          ) ?? [],
      };
    },
  );
  const mounts = store.topic(
    RepositoryListSchema,
    (world, revision): RepositoryList => ({
      revision,
      repositories: [...world.mounts],
    }),
  );
  const repositories = store.topic(
    ProjectRepositoriesViewSchema,
    (world, revision): ProjectRepositoriesView => ({
      ...projectFields(world, revision),
      links: "ready",
      repositories: (openProject(world)?.repositories ?? []).map(
        (repository) => ({
          ...repository,
          mountId: world.mounts.some(
            ({ mountId }) => mountId === repository.mountId,
          )
            ? repository.mountId
            : null,
        }),
      ),
    }),
  );

  const change = (
    projectId: string,
    next: (project: SampleProject) => SampleProject,
  ) => store.change((world) => changeProject(world, projectId, next));

  /** The open project, or the project of a call when that one is open. */
  const open = (projectId?: string) => {
    const project = openProject(store.world());
    return projectId === undefined || project?.id === projectId
      ? project
      : undefined;
  };

  /** Stores a message that is being sent, or keeps it while offline. */
  function deliver(projectId: string, message: ChatPendingView): void {
    const { eventId, body } = message;
    const status = isConnected(store.world()) ? "sending" : "waiting";
    const mayBeStored = status === "sending" || message.mayBeStored;
    change(projectId, (project) => ({
      ...project,
      pending: [
        ...project.pending.filter((item) => item.eventId !== eventId),
        { eventId, body, status, mayBeStored },
      ],
    }));
    if (status === "waiting") {
      return;
    }
    later(800, () =>
      change(projectId, (project) => ({
        ...project,
        pending: project.pending.filter((item) => item.eventId !== eventId),
        messages: [
          ...project.messages,
          {
            id: eventId,
            seq: (project.messages.at(-1)?.seq ?? 0) + 1,
            authorKind: "member",
            authorName: "Ayla",
            writtenByMe: true,
            body,
            createdAt: inDays(0),
          },
        ],
      })),
    );
  }

  function finishRun(
    projectId: string,
    runId: string,
    end: Pick<AgentRunView, "state" | "reason">,
  ): void {
    change(projectId, (project) => ({
      ...project,
      // An open question of the run closes with it.
      decisions: project.decisions.map((decision) =>
        decision.state === "open" &&
        project.unfinishedRuns.some(
          (run) =>
            run.id === runId &&
            project.agents.some(
              ({ id, name }) =>
                id === run.agentId && name === decision.agentName,
            ),
        )
          ? {
              ...decision,
              state: "ended",
              answerableHere: false,
              closedAt: inDays(0),
            }
          : decision,
      ),
      unfinishedRuns: project.unfinishedRuns.filter(({ id }) => id !== runId),
      finishedRuns: [
        ...project.unfinishedRuns
          .filter(({ id }) => id === runId)
          .map((run) => ({ ...run, ...end, finishedAt: inDays(0) })),
        ...project.finishedRuns,
      ],
    }));
  }

  return {
    chat: {
      getState: chat.get,
      subscribeState: chat.subscribe,
      send: (text) => {
        const project = open();
        if (project === undefined) {
          return answer({ outcome: "refused", reason: "no_project" });
        }
        if (text.trim() === "") {
          return answer({ outcome: "refused", reason: "blank" });
        }
        const eventId = newId();
        deliver(project.id, {
          eventId,
          body: text,
          status: "waiting",
          mayBeStored: false,
        });
        return answer({ outcome: "accepted", eventId }, 100);
      },
      retry: (eventId) => {
        const project = open();
        const message = project?.pending.find(
          (item) => item.eventId === eventId && item.status === "not_sent",
        );
        if (project === undefined || message === undefined) {
          return answer(false);
        }
        deliver(project.id, message);
        return answer(true);
      },
      discard: (eventId) => {
        const project = open();
        if (project !== undefined) {
          change(project.id, (current) => ({
            ...current,
            pending: current.pending.filter((item) => item.eventId !== eventId),
          }));
        }
        return answer(project !== undefined);
      },
      loadOlder: () => {
        const project = open();
        if (project === undefined || project.olderMessages.length === 0) {
          return answer("none");
        }
        later(500, () =>
          change(project.id, (current) => ({
            ...current,
            messages: [...current.olderMessages, ...current.messages],
            olderMessages: [],
          })),
        );
        return answer("started");
      },
    },
    agents: {
      getState: agents.get,
      subscribeState: agents.subscribe,
      requestRun: (request) => {
        const project = open(request.projectId);
        if (project === undefined) {
          return answer(refused("not_open"));
        }
        const run: AgentRunView = {
          id: newId(),
          agentId: request.agentId,
          state: "queued",
          reason: null,
          createdAt: inDays(0),
          finishedAt: null,
        };
        change(project.id, (current) => ({
          ...current,
          unfinishedRuns: [run, ...current.unfinishedRuns],
        }));
        later(2_000, () =>
          change(project.id, (current) => ({
            ...current,
            unfinishedRuns: current.unfinishedRuns.map((item) =>
              item.id === run.id ? { ...item, state: "running" } : item,
            ),
          })),
        );
        return answer({ outcome: "ok", runId: run.id });
      },
      takeRunRequestOutcome: () => answer(null),
      stopRun: (runId) => {
        const project = open();
        if (!project?.unfinishedRuns.some(({ id }) => id === runId)) {
          return answer({ outcome: "refused", reason: "not_found" });
        }
        later(1_000, () =>
          finishRun(project.id, runId, {
            state: "cancelled",
            reason: "stopped_on_host",
          }),
        );
        return answer(OK);
      },
      createAgent: (projectId, name) => {
        const project = open(projectId);
        if (project === undefined) {
          return answer(refused("not_open"));
        }
        const agentId = newId();
        change(projectId, (current) => ({
          ...current,
          agents: [
            ...current.agents,
            {
              id: agentId,
              name,
              ownerName: "Ayla",
              disabledAt: null,
              ownedByMe: true,
              grantableHere: true,
              hostedElsewhere: false,
            },
          ],
        }));
        return answer({ outcome: "ok", agentId });
      },
    },
    shell: {
      getState: shell.get,
      subscribeState: shell.subscribe,
      stopCommand: (commandId) => {
        const running = store
          .world()
          .commands.some(({ id }) => id === commandId);
        later(700, () =>
          store.change((world) => ({
            ...world,
            commands: world.commands.filter(({ id }) => id !== commandId),
          })),
        );
        return answer(running);
      },
    },
    grants: {
      getState: grants.get,
      subscribeState: grants.subscribe,
      listProviderConnections: () =>
        answer({
          outcome: "ok",
          connections: store
            .world()
            .providerConnections.map(({ id, kind, label }) => ({
              id,
              kind,
              label,
            })),
        }),
      grant: (agentId, request) => {
        const project = open();
        if (project === undefined) {
          return answer(refused("not_open"));
        }
        const { capability, scopeId, lifetimeSeconds } = request;
        const onConnection = capability === "provider.use";
        const repositoryId = onConnection ? null : scopeId;
        const providerConnectionId = onConnection ? scopeId : null;
        const granted = project.grants.some(
          (grant) =>
            !grant.expired &&
            grant.agentId === agentId &&
            grant.capability === capability &&
            grant.repositoryId === repositoryId &&
            grant.providerConnectionId === providerConnectionId,
        );
        if (granted) {
          return answer(refused("conflict"));
        }
        const grantId = newId();
        change(project.id, (current) => ({
          ...current,
          grants: [
            ...current.grants,
            {
              id: grantId,
              agentId,
              capability,
              repositoryId,
              providerConnectionId,
              createdAt: inDays(0),
              expiresAt:
                lifetimeSeconds === null
                  ? null
                  : inMinutes(lifetimeSeconds / 60),
              expired: false,
            },
          ],
        }));
        return answer({ outcome: "ok", grantId });
      },
      revoke: (_agentId, grantId) => {
        const project = open();
        if (project === undefined) {
          return answer(refused("not_open"));
        }
        change(project.id, (current) => ({
          ...current,
          grants: current.grants.filter(({ id }) => id !== grantId),
        }));
        return answer(OK);
      },
      listAgentGrants: (agentId) =>
        answer({
          outcome: "ok",
          agentId,
          grants:
            open()?.grants.filter((grant) => grant.agentId === agentId) ?? [],
        }),
    },
    repositories: {
      list: mounts.get,
      subscribe: mounts.subscribe,
      mount: () => {
        const mountId = newId();
        const name = `sample-${String(store.world().mounts.length + 1)}`;
        store.change((world) => ({
          ...world,
          mounts: [
            ...world.mounts,
            {
              mountId,
              name,
              path: `C:\\Projects\\${name}`,
              watching: true,
              state: {
                kind: "ready",
                branch: {
                  name: "main",
                  commit: null,
                  upstream: null,
                  ahead: null,
                  behind: null,
                },
                changes: {
                  staged: 0,
                  unstaged: 0,
                  untracked: 4,
                  conflicted: 0,
                },
                remotes: [],
              },
            },
          ],
        }));
        return answer({ outcome: "mounted", mountId });
      },
      unmount: (mountId) => {
        store.change((world) => ({
          ...world,
          mounts: world.mounts.filter((mount) => mount.mountId !== mountId),
        }));
        return answer(true);
      },
    },
    projectRepositories: {
      getState: repositories.get,
      subscribeState: repositories.subscribe,
      register: (projectId, name) => {
        if (open(projectId) === undefined) {
          return answer(refused("not_open"));
        }
        const repositoryId = newId();
        change(projectId, (project) => ({
          ...project,
          repositories: [
            ...project.repositories,
            {
              repositoryId,
              name,
              linked: false,
              mountId: null,
              removable: true,
            },
          ],
        }));
        return answer({ outcome: "ok", repositoryId });
      },
      remove: (projectId, repositoryId) => {
        change(projectId, (project) => ({
          ...project,
          repositories: project.repositories.filter(
            (repository) => repository.repositoryId !== repositoryId,
          ),
          grants: project.grants.filter(
            (grant) => grant.repositoryId !== repositoryId,
          ),
        }));
        return answer(OK);
      },
      link: (repositoryId, mountId) => {
        setLink(repositoryId, { linked: true, mountId });
        return answer({ outcome: "linked" });
      },
      unlink: (repositoryId) => {
        setLink(repositoryId, { linked: false, mountId: null });
        return answer({ outcome: "unlinked" });
      },
    },
  };

  function setLink(
    repositoryId: string,
    link: { readonly linked: boolean; readonly mountId: string | null },
  ): void {
    const project = open();
    if (project !== undefined) {
      change(project.id, (current) => ({
        ...current,
        repositories: current.repositories.map((repository) =>
          repository.repositoryId === repositoryId
            ? { ...repository, ...link }
            : repository,
        ),
      }));
    }
  }
}
