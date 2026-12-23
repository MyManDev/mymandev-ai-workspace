import {
  LIMITS,
  PostRunAnswerRequestSchema,
  type AgentId,
  type ChatMessage,
  type ProjectId,
  type RunId,
} from "@mymandev/protocol";
import { expect, test } from "vitest";
import {
  WORKSPACE_ACTION_FAILURES,
  workspaceActionFailed,
  workspaceActionHeldBack,
  type WorkspaceActionResult,
  workspaceActionSent,
} from "../api-actions.ts";
import type { AccountStatus } from "../../shared/ipc-contract.ts";
import {
  chatAnswerBody,
  createRunAnswerPoster,
  RUN_ANSWER_CUT_NOTE,
  RUN_ANSWER_POST_FAILURES,
} from "./run-answer.ts";
import { RUN_EXECUTOR_REASON_PATTERN } from "./run-executor.ts";

const PROJECT_ID = "0192f0a0-7b3c-7d4e-8f50-000000000006" as ProjectId;
const OTHER_PROJECT_ID = "0192f0a0-7b3c-7d4e-8f50-000000000016" as ProjectId;
const RUN_ID = "0192f0a0-7b3c-7d4e-8f50-000000000001" as RunId;
const AGENT_ID = "0192f0a0-7b3c-7d4e-8f50-000000000002" as AgentId;
const OTHER_AGENT_ID = "0192f0a0-7b3c-7d4e-8f50-000000000012" as AgentId;
const DEVICE_ID = "0192f0a0-7b3c-7d4e-8f50-000000000042";
const OTHER_DEVICE_ID = "0192f0a0-7b3c-7d4e-8f50-000000000052";
const MEMBER_ID = "0192f0a0-7b3c-7d4e-8f50-000000000022";
const MESSAGE_ID = "0192f0a0-7b3c-7d4e-8f50-000000000032";

const POST = Object.freeze({
  projectId: PROJECT_ID,
  runId: RUN_ID,
  agentId: AGENT_ID,
  body: "The answer.",
  signal: new AbortController().signal,
});

function stored(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: MESSAGE_ID,
    projectId: PROJECT_ID,
    seq: 4,
    author: { kind: "agent", agentId: AGENT_ID },
    body: "The answer.",
    createdAt: "2026-11-27T09:00:00.000Z",
    ...overrides,
  } as ChatMessage;
}

test("every failure code of a post fits the executor's reason pattern", () => {
  for (const code of RUN_ANSWER_POST_FAILURES) {
    expect(RUN_EXECUTOR_REASON_PATTERN.test(code), code).toBe(true);
  }
});

test("a body keeps text, line feeds, tabs, and joiners, and drops what a message may not hold", () => {
  expect(chatAnswerBody("Hello\r\nworld\rnext\u2028line\u2029end")).toBe(
    "Hello\nworld\nnext\nline\nend",
  );
  expect(
    chatAnswerBody("\tcode\u0000\u0007\u001b[31m\u202eok\u200b\ufeff"),
  ).toBe("code[31mok");
  expect(chatAnswerBody("a\u200db \ud83d\udc4d \ud800 c\ue000")).toBe(
    "a\u200db \ud83d\udc4d  c",
  );
  expect(chatAnswerBody("  padded  \n")).toBe("padded");
  expect(chatAnswerBody("")).toBeNull();
  expect(chatAnswerBody(" \n\t\u200b ")).toBeNull();
});

test("a body over the chat's limit is cut, never inside a surrogate pair, and ends with the note", () => {
  const exact = "x".repeat(LIMITS.messageBody);
  expect(chatAnswerBody(exact)).toBe(exact);
  const over = chatAnswerBody("x".repeat(LIMITS.messageBody + 1)) ?? "";
  expect(over.endsWith(RUN_ANSWER_CUT_NOTE)).toBe(true);
  expect(over.length).toBe(LIMITS.messageBody);
  const pairs = chatAnswerBody("\ud83d\udc4d".repeat(LIMITS.messageBody)) ?? "";
  expect(pairs.length).toBeLessThanOrEqual(LIMITS.messageBody);
  expect(pairs.endsWith(RUN_ANSWER_CUT_NOTE)).toBe(true);
  expect(pairs).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/u);
  for (const body of [exact, over, pairs]) {
    expect(PostRunAnswerRequestSchema.safeParse({ body }).success).toBe(true);
  }
});

function signedInAs(deviceId: string): AccountStatus {
  return { account: { kind: "signed_in", deviceId } } as AccountStatus;
}

function account(
  result: WorkspaceActionResult<{ message: ChatMessage }> | Error,
) {
  const sent: unknown[] = [];
  return {
    sent,
    service: {
      status: () => signedInAs(DEVICE_ID),
      onWritesResumed: () => () => undefined,
      sendWorkspaceAction: (async (...args: unknown[]) => {
        sent.push(args);
        if (result instanceof Error) {
          throw result;
        }
        return result;
      }) as never,
    },
  };
}

test("the poster sends postRunAnswer once with the run's path and the body, and checks the stored message", async () => {
  const fake = account({ ok: true, value: { message: stored() } });
  await expect(createRunAnswerPoster(fake.service)(POST)).resolves.toEqual({
    ok: true,
  });
  expect(fake.sent).toEqual([
    [
      "postRunAnswer",
      { projectId: PROJECT_ID, runId: RUN_ID },
      { body: "The answer." },
    ],
  ]);
  for (const message of [
    stored({ projectId: OTHER_PROJECT_ID }),
    stored({ author: { kind: "agent", agentId: OTHER_AGENT_ID } } as never),
    stored({ author: { kind: "member", memberId: MEMBER_ID } } as never),
    stored({ body: "Another answer." }),
  ]) {
    const other = account({ ok: true, value: { message } });
    await expect(createRunAnswerPoster(other.service)(POST)).resolves.toEqual({
      ok: false,
      reason: "answer_unknown",
    });
  }
});

test("each failure of the write maps to a failure of the post", async () => {
  const expected: Record<string, string> = {
    invalid: "answer_invalid",
    unknown: "answer_unknown",
    too_soon: "answer_unavailable",
    rate_limited: "answer_unavailable",
    unavailable: "answer_unavailable",
    not_signed_in: "answer_unavailable",
  };
  for (const reason of WORKSPACE_ACTION_FAILURES) {
    const result = (
      reason === "too_soon" || reason === "rate_limited"
        ? { ok: false, reason, retryAfterMs: 1_000 }
        : { ok: false, reason }
    ) as WorkspaceActionResult<never>;
    const fake = account(result);
    await expect(
      createRunAnswerPoster(fake.service)(POST),
      reason,
    ).resolves.toEqual({
      ok: false,
      reason: expected[reason] ?? "answer_refused",
    });
    expect(fake.sent, reason).toHaveLength(1);
  }
  const throwing = account(new Error("boom"));
  await expect(createRunAnswerPoster(throwing.service)(POST)).resolves.toEqual({
    ok: false,
    reason: "answer_unknown",
  });
});

type AnswerResult = WorkspaceActionResult<{ message: ChatMessage }>;

const HELD_BACK: AnswerResult = workspaceActionHeldBack();
const STORED: AnswerResult = { ok: true, value: { message: stored() } };

/**
 * An account service that answers the writes with `results` in order, and
 * whose `resume` tells that writes go on.
 */
function holdingAccount(...results: readonly AnswerResult[]) {
  const listeners = new Set<() => void>();
  const fake = {
    sent: 0,
    deviceId: DEVICE_ID as string,
    listeners,
    resume: () => {
      for (const listener of [...listeners]) {
        listener();
      }
    },
    /** Runs once a write was answered and before its caller goes on. */
    answered: () => undefined as void,
    service: {
      status: () => signedInAs(fake.deviceId),
      onWritesResumed: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      sendWorkspaceAction: (async () => {
        const result = results[fake.sent];
        fake.sent += 1;
        fake.answered();
        return result;
      }) as never,
    },
  };
  return fake;
}

/** Lets every promise that can go on go on. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

test("an answer that the account service held back waits, and is sent again each time that writes go on, until it is posted", async () => {
  const fake = holdingAccount(HELD_BACK, HELD_BACK, STORED);
  const posted = createRunAnswerPoster(fake.service)(POST);
  await settle();
  expect(fake.sent).toBe(1);
  // A second confirmation opened before the answer could go.
  fake.resume();
  await settle();
  expect(fake.sent).toBe(2);
  fake.resume();
  await expect(posted).resolves.toEqual({ ok: true });
  expect(fake.sent).toBe(3);
  expect(fake.listeners.size).toBe(0);
});

test("an answer is not left waiting when writes go on right after it was held back", async () => {
  const fake = holdingAccount(HELD_BACK, STORED);
  fake.answered = () => {
    fake.answered = () => undefined;
    fake.resume();
  };
  await expect(createRunAnswerPoster(fake.service)(POST)).resolves.toEqual({
    ok: true,
  });
  expect(fake.sent).toBe(2);
});

test("two answers that wait at the same time are each sent once more", async () => {
  const fake = holdingAccount(HELD_BACK, HELD_BACK, STORED, STORED);
  const post = createRunAnswerPoster(fake.service);
  const both = [post(POST), post(POST)];
  await settle();
  expect(fake.sent).toBe(2);
  fake.resume();
  await expect(Promise.all(both)).resolves.toEqual([
    { ok: true },
    { ok: true },
  ]);
  expect(fake.sent).toBe(4);
  expect(fake.listeners.size).toBe(0);
});

test("an answer that waited is not sent again after a failure that is not held back, also one that may have been sent", async () => {
  for (const [result, reason] of [
    [workspaceActionFailed("unavailable"), "answer_unavailable"],
    [
      workspaceActionSent(workspaceActionFailed("unavailable")),
      "answer_unavailable",
    ],
    [workspaceActionFailed("not_signed_in"), "answer_unavailable"],
    [workspaceActionFailed("too_soon", 1_000), "answer_unavailable"],
    [workspaceActionSent(workspaceActionFailed("unknown")), "answer_unknown"],
    [workspaceActionSent(workspaceActionFailed("conflict")), "answer_refused"],
  ] as const) {
    const fake = holdingAccount(HELD_BACK, result, STORED);
    const posted = createRunAnswerPoster(fake.service)(POST);
    await settle();
    fake.resume();
    await expect(posted).resolves.toEqual({ ok: false, reason });
    expect(fake.sent).toBe(2);
    expect(fake.listeners.size).toBe(0);
  }
});

test("the abort of the run ends the wait at once, and nothing is sent afterwards", async () => {
  const fake = holdingAccount(HELD_BACK, STORED);
  const controller = new AbortController();
  const posted = createRunAnswerPoster(fake.service)({
    ...POST,
    signal: controller.signal,
  });
  await settle();
  controller.abort();
  await expect(posted).resolves.toMatchObject({ ok: false });
  expect(fake.listeners.size).toBe(0);
  fake.resume();
  await settle();
  expect(fake.sent).toBe(1);

  // Aborted while the answer was on its way back, and before the post.
  const late = holdingAccount(HELD_BACK, STORED);
  const lateController = new AbortController();
  late.answered = () => lateController.abort();
  await expect(
    createRunAnswerPoster(late.service)({
      ...POST,
      signal: lateController.signal,
    }),
  ).resolves.toMatchObject({ ok: false });
  expect(late.sent).toBe(1);
  const early = holdingAccount(STORED);
  await expect(
    createRunAnswerPoster(early.service)({
      ...POST,
      signal: AbortSignal.abort(),
    }),
  ).resolves.toMatchObject({ ok: false });
  expect(early.sent).toBe(0);
  expect(early.listeners.size).toBe(0);
});

test("an answer that waited is never sent with the sign-in of another device", async () => {
  const fake = holdingAccount(HELD_BACK, STORED);
  const posted = createRunAnswerPoster(fake.service)(POST);
  await settle();
  fake.deviceId = OTHER_DEVICE_ID;
  fake.resume();
  await expect(posted).resolves.toEqual({
    ok: false,
    reason: "answer_unavailable",
  });
  expect(fake.sent).toBe(1);
  expect(fake.listeners.size).toBe(0);
});
