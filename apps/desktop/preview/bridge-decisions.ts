import type { DesktopBridge } from "../src/shared/desktop-bridge.ts";
import {
  DecisionsViewSchema,
  type DecisionsView,
  type DecisionView,
} from "../src/shared/ipc-contract.ts";
import { answer, later, OK, refused } from "./answers.ts";
import type { Store } from "./store.ts";
import {
  changeProject,
  isConnected,
  openProject,
  selectedWorkspace,
} from "./world.ts";

const isOpen = ({ state }: DecisionView) => state === "open";

/** The decisions of the open project, and answering one. */
export function decisionParts(store: Store): Pick<DesktopBridge, "decisions"> {
  const decisions = store.topic(
    DecisionsViewSchema,
    (world, revision): DecisionsView => {
      const project = openProject(world);
      const all = project?.decisions ?? [];
      return {
        status: project === undefined ? "no_project" : "ready",
        revision,
        workspaceId:
          project === undefined ? null : (selectedWorkspace(world)?.id ?? null),
        projectId: project?.id ?? null,
        openDecisions: all.filter(isOpen),
        moreOpenDecisions: 0,
        closedDecisions: all.filter((decision) => !isOpen(decision)),
        moreClosedDecisions: 0,
        waitingForMe: all.filter(
          (decision) => isOpen(decision) && decision.answerableHere,
        ).length,
      };
    },
  );
  return {
    decisions: {
      getState: decisions.get,
      subscribeState: decisions.subscribe,
      answer: (projectId, decisionId, text) => {
        const decision = openProject(store.world())?.decisions.find(
          ({ id }) => id === decisionId,
        );
        if (decision === undefined || !isOpen(decision)) {
          return answer(refused("closed"));
        }
        if (text.trim() === "") {
          return answer(refused("blank"));
        }
        if (!isConnected(store.world())) {
          return answer(refused("unavailable"));
        }
        later(500, () => {
          const now = new Date().toISOString();
          const answered: DecisionView = {
            ...decision,
            state: "answered",
            answerableHere: false,
            closedAt: now,
            answer: {
              authorName: decision.answererName,
              text,
              answeredAt: now,
            },
          };
          store.change((world) =>
            changeProject(world, projectId, (project) => ({
              ...project,
              // The run that asked goes on.
              unfinishedRuns: project.unfinishedRuns.map((run) =>
                run.state === "awaiting_input" &&
                project.agents.some(
                  ({ id, name }) =>
                    id === run.agentId && name === decision.agentName,
                )
                  ? { ...run, state: "running", reason: null }
                  : run,
              ),
              decisions: [
                ...project.decisions.filter(isOpen),
                answered,
                ...project.decisions.filter((held) => !isOpen(held)),
              ].filter((held) => held === answered || held.id !== decisionId),
            })),
          );
        });
        return answer(OK);
      },
    },
  };
}
