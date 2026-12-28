// Checks of the agent panel's texts for the codes that this device writes
// as a run's reason. They live here, beside the lists, because the
// renderer's own tests cannot import the main process.
import { expect, test } from "vitest";
import {
  RUN_CANCEL_MESSAGES,
  RUN_HOST_MESSAGES,
} from "../../renderer/agent-view.ts";
import { CLAUDE_FAILURES } from "./claude-client.ts";
import {
  CLAUDE_CREDENTIAL_SOURCE_FAILURES,
  CLAUDE_RUN_FAILURES,
} from "./claude-executor.ts";
import { CODEX_FAILURES } from "./codex-client.ts";
import {
  CODEX_CREDENTIAL_SOURCE_FAILURES,
  CODEX_RUN_FAILURES,
} from "./codex-executor.ts";
import { RUN_ANSWER_POST_FAILURES } from "./run-answer.ts";
import { RUN_CONTEXT_FAILURES } from "./run-context.ts";
import { RUN_EXECUTOR_REASON_PATTERN } from "./run-executor.ts";
import { HOST_RUN_REASONS } from "./run-supervisor.ts";

/**
 * Every code that ends a run on this device, and the code of a run that
 * waits for its owner's answer (`waiting_for_answer`): the host run
 * supervisor's, the run context's, and the Claude and Codex executors', of
 * the credential of their connection, of a request to their provider, of
 * the run itself, and of posting the answer. A refusal that goes back to
 * the model during a run, such as `tool_call_limit`, is no reason of a run
 * and is not here.
 */
const RUN_REASON_LISTS: Readonly<Record<string, readonly string[]>> = {
  HOST_RUN_REASONS: Object.values(HOST_RUN_REASONS),
  RUN_CONTEXT_FAILURES,
  CLAUDE_CREDENTIAL_SOURCE_FAILURES,
  CLAUDE_FAILURES,
  CLAUDE_RUN_FAILURES,
  CODEX_CREDENTIAL_SOURCE_FAILURES,
  CODEX_FAILURES,
  CODEX_RUN_FAILURES,
  RUN_ANSWER_POST_FAILURES,
};

const RUN_REASON_CODES: ReadonlySet<string> = new Set(
  Object.values(RUN_REASON_LISTS).flat(),
);

test("the agent panel has its own text for every code of every list of a run's reason", () => {
  for (const [list, codes] of Object.entries(RUN_REASON_LISTS)) {
    expect(codes.length, list).toBeGreaterThan(0);
    for (const code of codes) {
      expect(Object.hasOwn(RUN_HOST_MESSAGES, code), `${list}: ${code}`).toBe(
        true,
      );
    }
  }
});

test("every code with a text of the agent panel belongs to a list of a run's reason, so that a stale code fails", () => {
  const stale = Object.keys(RUN_HOST_MESSAGES).filter(
    (code) => !RUN_REASON_CODES.has(code),
  );
  expect(stale).toEqual([]);
});

test("every code with a text of the agent panel fits an executor's reason and is no server cancellation code", () => {
  for (const code of Object.keys(RUN_HOST_MESSAGES)) {
    expect(code).toMatch(RUN_EXECUTOR_REASON_PATTERN);
    expect(Object.hasOwn(RUN_CANCEL_MESSAGES, code)).toBe(false);
  }
});
