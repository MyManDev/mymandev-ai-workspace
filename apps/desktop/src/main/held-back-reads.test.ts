import { expect, test } from "vitest";
import {
  type WorkspaceReadResult,
  workspaceReadFailed,
  workspaceReadHeldBack,
  workspaceReadOvertaken,
} from "./api-reads.ts";
import { answerOnceReadsGoOn, isHeldBack } from "./held-back-reads.ts";

/** An account service whose notice that reads go on the test gives. */
function fakeAccount() {
  const listeners = new Set<() => void>();
  return {
    account: {
      onReadsResumed: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    listeners: () => listeners.size,
    resumeReads() {
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

/** Reads once with `result` as the answer, and keeps the answers given. */
function reading(
  account: ReturnType<typeof fakeAccount>["account"],
  read: () => Promise<WorkspaceReadResult<string>>,
): WorkspaceReadResult<string>[] {
  const answers: WorkspaceReadResult<string>[] = [];
  void answerOnceReadsGoOn(account, read).then((answer) => {
    answers.push(answer);
  });
  return answers;
}

test("an answer and a failure of a read that was sent come at once, as they are", async () => {
  for (const result of [
    { ok: true, value: "list" },
    workspaceReadFailed("unavailable"),
  ] as const) {
    const live = fakeAccount();
    const answers = reading(live.account, () => Promise.resolve(result));
    await settle();
    expect(answers).toEqual([result]);
    expect(live.listeners()).toBe(0);
  }
});

test("the answer of a read that was held back, or whose answer an account action overtook, comes once reads go on, after a single read", async () => {
  for (const result of [workspaceReadHeldBack(), workspaceReadOvertaken()]) {
    const live = fakeAccount();
    let reads = 0;
    const answers = reading(live.account, () => {
      reads += 1;
      return Promise.resolve(result);
    });
    await settle();
    expect(answers).toEqual([]);
    live.resumeReads();
    await settle();
    expect(answers.map(isHeldBack)).toEqual([true]);
    expect(reads).toBe(1);
    expect(live.listeners()).toBe(0);
  }
});

test("a held-back answer that arrives after reads went on does not wait for another notice", async () => {
  const live = fakeAccount();
  let answer: (result: WorkspaceReadResult<string>) => void = () => undefined;
  const answers = reading(
    live.account,
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  live.resumeReads();
  await settle();
  expect(answers).toEqual([]);
  answer(workspaceReadHeldBack());
  await settle();
  expect(answers.map(isHeldBack)).toEqual([true]);
});

test("a read that rejects, or that throws, rejects, and leaves no listener", async () => {
  const live = fakeAccount();
  await expect(
    answerOnceReadsGoOn(live.account, () => Promise.reject(new Error("no"))),
  ).rejects.toThrow("no");
  await expect(
    answerOnceReadsGoOn(live.account, () => {
      throw new Error("no");
    }),
  ).rejects.toThrow("no");
  expect(live.listeners()).toBe(0);
});

test("only the unavailable that the account service marked counts as held back", () => {
  expect(isHeldBack(workspaceReadHeldBack())).toBe(true);
  expect(isHeldBack(workspaceReadOvertaken())).toBe(true);
  expect(isHeldBack(workspaceReadFailed("unavailable"))).toBe(false);
  expect(isHeldBack({ ok: true, value: "list" })).toBe(false);
  expect(isHeldBack(null)).toBe(false);
});
