// The quit of a run that a tool call or the walk of its context holds: the
// run is aborted by an earlier close, in the same `will-quit` as the
// enforcement recorder's own close. With the recorder closed after the
// drain (`closeAfterDrain`), as the entry point does, the record of the call
// and of the walk that the abort ended is still written; without it, both
// are lost.
import type {
  ChatMessage,
  MessageId,
  ProjectId,
  WorkspaceId,
} from "@mymandev/protocol";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import * as z from "zod";
import { createRunContextBuilder } from "./agents/run-context.ts";
import type { RunActionCheck } from "./agents/run-executor.ts";
import {
  closeAfterDrain,
  closeOnQuit,
  QUIT_DRAIN_MICROTASK_TURNS,
  type Closable,
  type ClosingHost,
} from "./close-on-quit.ts";
import type { HeldRun } from "./permissions/enforcement.ts";
import {
  createFileEnforcementRecorder,
  EnforcementRecordError,
} from "./permissions/file-recorder.ts";
import type { RepositoryFileLister } from "./tools/repository-files.ts";
import {
  createToolDispatcher,
  createToolRegistry,
  defineTool,
} from "./tools/tool-dispatcher.ts";

const RUN: HeldRun = Object.freeze({
  runId: "0192f0a0-7b3c-7d4e-8f50-000000000001",
  agentId: "0192f0a0-7b3c-7d4e-8f50-000000000002",
  hostDeviceId: "0192f0a0-7b3c-7d4e-8f50-000000000004",
  repositoryId: "0192f0a0-7b3c-7d4e-8f50-000000000009",
  providerConnectionId: "0192f0a0-7b3c-7d4e-8f50-00000000000b",
}) as HeldRun;
const PROJECT_ID = "0192f0a0-7b3c-7d4e-8f50-000000000006" as ProjectId;
const WORKSPACE_ID = "0192f0a0-7b3c-7d4e-8f50-000000000007" as WorkspaceId;
const MESSAGE_ID = "0192f0a0-7b3c-7d4e-8f50-00000000000c" as MessageId;
const MESSAGE: ChatMessage = Object.freeze({
  id: MESSAGE_ID,
  projectId: PROJECT_ID,
  seq: 12,
  author: {
    kind: "member",
    memberId: "0192f0a0-7b3c-7d4e-8f50-00000000000d",
  },
  body: "Explain the build.",
  createdAt: "2026-11-26T11:00:00.000Z",
}) as ChatMessage;
const NOW = new Date("2026-11-26T12:00:00.000Z");
const FOLDER = "/repositories/web";
const IDENTITY = Object.freeze({ dev: "2049", ino: "131" });

const temporaryFolders: string[] = [];
afterEach(() => {
  for (const folder of temporaryFolders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

/** `repo.read` on the run's repository, allowed. */
function allowRepoRead(): RunActionCheck {
  return {
    allowed: true,
    request: {
      agentId: RUN.agentId,
      capability: "repo.read",
      repositoryId: RUN.repositoryId,
    } as never,
    end: () => undefined,
  };
}

/** A promise that never settles. */
function never<T>(): Promise<T> {
  return new Promise<T>(() => undefined);
}

/**
 * A run that holds a tool call and the walk of its context, both waiting,
 * with a real file recorder that `closeRecorder` adds to the closables
 * first, and the run's abort added after it, as the supervisor is.
 */
async function quitWhileHeld(
  closeRecorder: (recorder: Closable) => Closable,
): Promise<{ kinds: string[]; callCode: unknown; closedAfter: boolean }> {
  const root = mkdtempSync(path.join(tmpdir(), "quit-drain-test-"));
  temporaryFolders.push(root);
  const folder = path.join(root, "enforcement-records");
  const recorder = createFileEnforcementRecorder({
    folder: () => folder,
    platform: process.platform,
    log: () => undefined,
  });

  const listeners: (() => void)[] = [];
  const host: ClosingHost = {
    on: (_event, listener) => void listeners.push(listener),
  };
  const errors: unknown[] = [];
  const closables = closeOnQuit(host, (message, error) =>
    errors.push([message, error]),
  );
  closables.add(closeRecorder(recorder));
  const controller = new AbortController();
  closables.add({ close: () => controller.abort() });

  let toolStarted = false;
  const dispatcher = createToolDispatcher({
    registry: createToolRegistry([
      defineTool({
        name: "read_file",
        capability: "repo.read",
        input: z.object({ path: z.string() }).strict(),
        recordPath: (input) => input.path,
        run: () => {
          toolStarted = true;
          return never();
        },
      }),
    ]),
    resolveFolder: async (repositoryId) => ({
      ok: true,
      repositoryId,
      folder: FOLDER,
      identity: IDENTITY,
    }),
    recorder,
    now: () => NOW,
  });
  let listing = false;
  const builder = createRunContextBuilder({
    account: {
      readWorkspaceData: (async () => ({
        ok: true,
        value: { message: MESSAGE },
      })) as never,
    },
    resolveFolder: async (repositoryId) => ({
      ok: true,
      repositoryId,
      folder: FOLDER,
      identity: IDENTITY,
    }),
    listFiles: (() => {
      listing = true;
      return never();
    }) as RepositoryFileLister,
    recorder,
    now: () => NOW,
  });

  const call = dispatcher.call(
    { run: RUN, check: allowRepoRead, signal: controller.signal },
    "read_file",
    { path: "src/index.ts" },
  );
  const build = builder.build({
    run: RUN,
    workspaceId: WORKSPACE_ID,
    projectId: PROJECT_ID,
    inputMessageId: MESSAGE_ID,
    check: allowRepoRead,
    signal: controller.signal,
  });
  await vi.waitFor(() => {
    expect(toolStarted && listing).toBe(true);
  });

  // The quit: every closable closes in one synchronous `will-quit`.
  for (const listener of listeners) {
    listener();
  }
  const answer = await call;
  await expect(build).resolves.toEqual({ ok: false, reason: "aborted" });
  // Every microtask of the drain has run once a macrotask comes.
  await new Promise((resolve) => setImmediate(resolve));
  expect(errors).toEqual([]);

  let closedAfter = false;
  try {
    recorder.record({} as never);
  } catch (error) {
    closedAfter =
      error instanceof EnforcementRecordError &&
      error.code === "recorder_closed";
  }
  let files: string[] = [];
  try {
    files = readdirSync(folder);
  } catch {
    files = [];
  }
  const kinds = files.flatMap((file) =>
    readFileSync(path.join(folder, file), "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => {
        const record = JSON.parse(line) as { kind: string; result: string };
        return `${record.kind} ${record.result}`;
      }),
  );
  return {
    kinds: kinds.sort(),
    callCode: answer.ok ? null : answer.code,
    closedAfter,
  };
}

test("at quit, the records of a tool call and of a context walk that the run's abort ended are written before the recorder closes after the drain", async () => {
  const onError = () => undefined;
  const drained = await quitWhileHeld((recorder) =>
    closeAfterDrain(recorder, onError),
  );
  expect(drained).toEqual({
    kinds: ["context_walk aborted", "tool_call_allowed aborted"],
    callCode: "aborted",
    closedAfter: true,
  });

  // Closed in the same synchronous loop, as before, the recorder loses both,
  // and the call is answered as not recorded.
  const atOnce = await quitWhileHeld((recorder) => recorder);
  expect(atOnce).toEqual({
    kinds: [],
    callCode: "record_failed",
    closedAfter: true,
  });
});

test("the drain is longer than the turns that the dispatcher and the context builder need to write their records after the abort", async () => {
  let needed: number | null = null;
  for (let turns = 0; turns <= QUIT_DRAIN_MICROTASK_TURNS; turns += 1) {
    const { kinds } = await quitWhileHeld((recorder) =>
      closeAfterDrain(recorder, () => undefined, turns),
    );
    if (kinds.length === 2) {
      needed = turns;
      break;
    }
  }
  expect(needed).not.toBeNull();
  expect((needed ?? QUIT_DRAIN_MICROTASK_TURNS) * 4).toBeLessThanOrEqual(
    QUIT_DRAIN_MICROTASK_TURNS,
  );
});

test("a drained close closes once, after its turns, and reports a close that throws", async () => {
  const closed: string[] = [];
  const errors: unknown[] = [];
  const failure = new Error("close failed");
  const drained = closeAfterDrain(
    {
      close: () => {
        closed.push("closed");
        throw failure;
      },
    },
    (message, error) => errors.push([message, error]),
    3,
  );
  drained.close();
  drained.close();
  expect(closed).toEqual([]);
  for (let turn = 0; turn < 3; turn += 1) {
    await Promise.resolve();
  }
  expect(closed).toEqual([]);
  await new Promise((resolve) => setImmediate(resolve));
  expect(closed).toEqual(["closed"]);
  expect(errors).toEqual([
    ["A service of the main process failed to close at quit.", failure],
  ]);
});
