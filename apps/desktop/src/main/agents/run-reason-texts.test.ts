// Checks of the agent panel's texts for the codes that this device writes
// as a run's reason. They live here, beside the lists, because the
// renderer's own tests cannot import the main process.
import { expect, test } from "vitest";
import {
  RUN_CANCEL_MESSAGES,
  RUN_HOST_MESSAGES,
} from "../../renderer/agent-view.ts";
import { RUN_CONTEXT_FAILURES } from "./run-context.ts";
import { RUN_EXECUTOR_REASON_PATTERN } from "./run-executor.ts";
import { HOST_RUN_REASONS } from "./run-supervisor.ts";

test("the agent panel has its own text for every reason of the host run supervisor and of the run context", () => {
  for (const code of [
    ...Object.values(HOST_RUN_REASONS),
    ...RUN_CONTEXT_FAILURES,
  ]) {
    expect(Object.hasOwn(RUN_HOST_MESSAGES, code)).toBe(true);
  }
});

test("every code with a text of the agent panel fits an executor's reason and is no server cancellation code", () => {
  for (const code of Object.keys(RUN_HOST_MESSAGES)) {
    expect(code).toMatch(RUN_EXECUTOR_REASON_PATTERN);
    expect(Object.hasOwn(RUN_CANCEL_MESSAGES, code)).toBe(false);
  }
});
