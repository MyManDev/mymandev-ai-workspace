import type { RunAnswerPoster } from "@mymandev/desktop/src/main/agents/run-answer.ts";
import type {
  RunExecution,
  RunExecutionOutcome,
  RunExecutor,
} from "@mymandev/desktop/src/main/agents/run-executor.ts";
import assert from "node:assert/strict";
import { found } from "./wait.ts";

/** One run at work on this computer, whose agent the test plays. */
export interface AgentRun {
  readonly execution: RunExecution;
  /** Posts the agent's answer to the chat and completes the run. */
  readonly finish: (answer: string) => Promise<void>;
}

export interface AgentRuns {
  readonly executor: (postAnswer: RunAnswerPoster) => RunExecutor;
  /** Waits until the run with this ID works here. */
  readonly working: (runId: string) => Promise<AgentRun>;
}

/**
 * An executor without a provider. It takes the place of the Claude or Codex
 * executor, which would ask a model: each run waits until the test ends it,
 * or until the run supervisor aborts it.
 */
export function recordRuns(): AgentRuns {
  const runs = new Map<string, AgentRun>();
  return {
    executor: (postAnswer) => ({
      start: (execution) =>
        new Promise<RunExecutionOutcome>((resolve) => {
          const { run, projectId, signal } = execution;
          signal.addEventListener("abort", () =>
            resolve({ outcome: "failed", reason: "aborted" }),
          );
          runs.set(run.runId, {
            execution,
            finish: async (body) => {
              const { runId, agentId } = run;
              const post = { projectId, runId, agentId, body, signal };
              assert.deepEqual(await postAnswer(post), { ok: true });
              resolve({ outcome: "completed" });
            },
          });
        }),
    }),
    working: (runId) =>
      found(() => runs.get(runId), "the run works on its host computer"),
  };
}
