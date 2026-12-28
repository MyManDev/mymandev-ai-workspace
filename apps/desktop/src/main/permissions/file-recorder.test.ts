import { randomUUID } from "node:crypto";
import {
  chmodSync,
  constants,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { GrantRecordSchema } from "@mymandev/permissions";
import { afterEach, expect, test, vi } from "vitest";
import {
  CONTEXT_WALK_RECORD_RESULTS,
  type ContextWalkRecord,
} from "./context-walk-record.ts";
import {
  createPermissionEnforcement,
  type DenialRecord,
  type EnforcementRecord,
  type HeldRun,
  type ShellStartRecord,
} from "./enforcement.ts";
import {
  createFileEnforcementRecorder,
  ENFORCEMENT_RECORD_FAILURES,
  ENFORCEMENT_RECORD_FOLDER,
  ENFORCEMENT_RECORD_FORMAT_VERSION,
  ENFORCEMENT_RECORD_LIMITS,
  ENFORCEMENT_RECORD_MAX_SEQUENCE,
  ENFORCEMENT_RECORD_RETRY_MS,
  type EnforcementRecordFailure,
  EnforcementRecordError,
  type EnforcementRecordLimits,
  enforcementActionFileName,
  enforcementRecordFileFlags,
  enforcementRecordFileName,
  enforcementToolCallFileName,
  type FileEnforcementRecorder,
  nodeRecorderFileSystem,
  OLD_FILE_NOT_DELETED_MESSAGE,
  RECORDS_WRITTEN_AGAIN_MESSAGE,
  type RecorderFileSystem,
  type RecorderPathStat,
  enforcementRecordLine,
  recordFailureMessage,
} from "./file-recorder.ts";
import {
  MAX_REPOSITORY_PATH_LENGTH,
  MAX_REPOSITORY_PATH_SEGMENT_LENGTH,
} from "../tools/repository-path.ts";
import {
  DESTINATION_CAPABILITY,
  escapeSubjectText,
  MAX_RECORDED_COMMAND_BYTES,
  recordableSubject,
  subjectTextOf,
  TOOL_ACTION_SUBJECT_KINDS,
  type ToolActionRecord,
  unescapeSubjectText,
} from "./tool-action-record.ts";
import {
  TOOL_CALL_ID_PATTERN,
  type ToolCallRecord,
} from "./tool-call-record.ts";

const RUN_ID = "0192f0a0-7b3c-7d4e-8f50-000000000001";
const AGENT_ID = "0192f0a0-7b3c-7d4e-8f50-000000000002";
const DEVICE_ID = "0192f0a0-7b3c-7d4e-8f50-000000000004";
const PROJECT_ID = "0192f0a0-7b3c-7d4e-8f50-000000000006";
const WORKSPACE_ID = "0192f0a0-7b3c-7d4e-8f50-000000000007";
const USER_ID = "0192f0a0-7b3c-7d4e-8f50-000000000008";
const REPOSITORY_ID = "0192f0a0-7b3c-7d4e-8f50-000000000009";
const PROVIDER_CONNECTION_ID = "0192f0a0-7b3c-7d4e-8f50-00000000000b";
const GRANT_ID = "0192f0a0-7b3c-7d4e-8f50-00000000000d";
const IDS = [
  RUN_ID,
  AGENT_ID,
  DEVICE_ID,
  REPOSITORY_ID,
  PROVIDER_CONNECTION_ID,
  GRANT_ID,
];

const AT = "2026-11-25T10:00:00.000Z";

/** The ID of a call, a UUID of version 4 in lower case, as the dispatcher's. */
const CALL_ID = "3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f";

const DENIAL: DenialRecord = Object.freeze({
  kind: "denied",
  reason: "no_grant",
  capability: "provider.use",
  runId: RUN_ID,
  agentId: AGENT_ID,
  repositoryId: REPOSITORY_ID,
  providerConnectionId: PROVIDER_CONNECTION_ID,
  at: AT,
}) as DenialRecord;

const MALFORMED_DENIAL: DenialRecord = Object.freeze({
  kind: "denied",
  reason: "run_invalid",
  capability: null,
  runId: null,
  agentId: null,
  repositoryId: null,
  providerConnectionId: null,
  at: null,
});

const START: ShellStartRecord = Object.freeze({
  kind: "shell_start_allowed",
  callId: CALL_ID,
  runId: RUN_ID,
  agentId: AGENT_ID,
  repositoryId: REPOSITORY_ID,
  at: AT,
}) as ShellStartRecord;

const TOOL_CALL: ToolCallRecord = Object.freeze({
  kind: "tool_call_allowed",
  callId: CALL_ID,
  tool: "read_file",
  capability: "repo.read",
  path: "src/a.ts",
  result: "ok",
  runId: RUN_ID,
  agentId: AGENT_ID,
  repositoryId: REPOSITORY_ID,
  providerConnectionId: PROVIDER_CONNECTION_ID,
  at: AT,
}) as ToolCallRecord;

const TOOL_CALL_LINE =
  `{"version":2,"kind":"tool_call_allowed","callId":"${CALL_ID}","tool":"read_file",` +
  '"capability":"repo.read","path":"src/a.ts","result":"ok",' +
  `"runId":"${RUN_ID}","agentId":"${AGENT_ID}","repositoryId":"${REPOSITORY_ID}",` +
  `"providerConnectionId":"${PROVIDER_CONNECTION_ID}","at":"${AT}"}`;

const DENIAL_LINE =
  '{"version":2,"kind":"denied","reason":"no_grant","capability":"provider.use",' +
  `"runId":"${RUN_ID}","agentId":"${AGENT_ID}","repositoryId":"${REPOSITORY_ID}",` +
  `"providerConnectionId":"${PROVIDER_CONNECTION_ID}","at":"${AT}"}`;

const START_LINE =
  `{"version":2,"kind":"shell_start_allowed","callId":"${CALL_ID}",` +
  `"runId":"${RUN_ID}","agentId":"${AGENT_ID}","repositoryId":"${REPOSITORY_ID}",` +
  `"at":"${AT}"}`;

// Most tests of this file write real files in a temporary folder, and the
// tests that fill a series rotate its files at almost every record: each
// rotation flushes and closes a file, creates the next one, and deletes the
// oldest. On the Windows CI machine under load, two of them took longer than
// the 5 s default, so the tests of this file have 20 s each.
vi.setConfig({ testTimeout: 20_000 });

const temporaryFolders: string[] = [];
const openRecorders: FileEnforcementRecorder[] = [];

afterEach(() => {
  for (const recorder of openRecorders.splice(0)) {
    recorder.close();
  }
  for (const folder of temporaryFolders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

/** A new empty folder; the record folder inside it does not exist yet. */
function dataFolder(): string {
  const folder = mkdtempSync(path.join(tmpdir(), "enforcement-records-test-"));
  temporaryFolders.push(folder);
  return folder;
}

/** One call of the file system, with the file name only, never the folder. */
interface FsCall {
  readonly name: keyof RecorderFileSystem;
  readonly args: readonly unknown[];
}

/**
 * The real `node:fs` with every call noted, and `overrides` in place of the
 * calls that a test makes fail.
 */
function spyFileSystem(overrides: Partial<RecorderFileSystem> = {}) {
  const calls: FsCall[] = [];
  const real: RecorderFileSystem = { ...nodeRecorderFileSystem, ...overrides };
  const fileSystem = Object.fromEntries(
    (Object.keys(nodeRecorderFileSystem) as (keyof RecorderFileSystem)[]).map(
      (name) => [
        name,
        (...args: unknown[]) => {
          calls.push({ name, args });
          return (real[name] as (...a: unknown[]) => unknown)(...args);
        },
      ],
    ),
  ) as unknown as RecorderFileSystem;
  const named = (name: keyof RecorderFileSystem) =>
    calls.filter((call) => call.name === name);
  return { fileSystem, calls, named };
}

function setup(
  options: {
    platform?: NodeJS.Platform;
    fileSystem?: RecorderFileSystem;
    limits?: EnforcementRecordLimits;
    root?: string;
    now?: () => number;
  } = {},
) {
  const root = options.root ?? dataFolder();
  const folder = path.join(root, ENFORCEMENT_RECORD_FOLDER);
  const logs: string[] = [];
  const recorder = createFileEnforcementRecorder({
    folder: () => folder,
    platform: options.platform ?? process.platform,
    log: (message) => logs.push(message),
    ...(options.fileSystem === undefined
      ? {}
      : { fileSystem: options.fileSystem }),
    ...(options.limits === undefined ? {} : { limits: options.limits }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  openRecorders.push(recorder);
  const file = (sequence: number) =>
    path.join(folder, enforcementRecordFileName(sequence));
  const read = (sequence: number) => readFileSync(file(sequence), "utf8");
  const toolFile = (sequence: number) =>
    path.join(folder, enforcementToolCallFileName(sequence));
  const readTools = (sequence: number) =>
    readFileSync(toolFile(sequence), "utf8");
  const actionFile = (sequence: number) =>
    path.join(folder, enforcementActionFileName(sequence));
  const readActions = (sequence: number) =>
    readFileSync(actionFile(sequence), "utf8");
  const files = () => readdirSync(folder).sort();
  return {
    root,
    folder,
    recorder,
    logs,
    file,
    read,
    toolFile,
    readTools,
    actionFile,
    readActions,
    files,
  };
}

/** The code of the `EnforcementRecordError` that `fn` throws. */
function failureOf(fn: () => unknown): EnforcementRecordFailure {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(EnforcementRecordError);
    const code = (error as EnforcementRecordError).code;
    expect(ENFORCEMENT_RECORD_FAILURES).toContain(code);
    // The message names no ID and no path.
    for (const id of IDS) {
      expect((error as Error).message).not.toContain(id);
    }
    expect((error as Error).message).not.toMatch(/[\\/]/u);
    expect((error as Error).cause).toBeUndefined();
    return code;
  }
  throw new Error("The record did not fail.");
}

function errno(code: string): Error {
  return Object.assign(new Error(`${code}: failed, '/secret/path'`), { code });
}

// Format.

test("each record is one JSON line with the format version first, in the data folder's own record folder", () => {
  const { recorder, read, files, folder, root } = setup();
  expect(recorder.record(DENIAL)).toBeUndefined();
  expect(recorder.record(START)).toBeUndefined();
  expect(recorder.record(MALFORMED_DENIAL)).toBeUndefined();
  expect(ENFORCEMENT_RECORD_FORMAT_VERSION).toBe(2);
  expect(path.dirname(folder)).toBe(root);
  expect(path.basename(folder)).toBe("enforcement-records");
  expect(files()).toEqual(["enforcement-00000001.jsonl"]);
  expect(read(1)).toBe(
    `${DENIAL_LINE}\n${START_LINE}\n` +
      '{"version":2,"kind":"denied","reason":"run_invalid","capability":null,' +
      '"runId":null,"agentId":null,"repositoryId":null,' +
      '"providerConnectionId":null,"at":null}\n',
  );
  for (const line of read(1).trimEnd().split("\n")) {
    expect(JSON.parse(line)).toHaveProperty("version", 2);
  }
});

test("the defaults are 2 MiB per file and 5 files, 2 MiB per file and 20 files for the actions, and 8 KiB per record", () => {
  expect(ENFORCEMENT_RECORD_LIMITS).toEqual({
    maxFileBytes: 2 * 1024 * 1024,
    maxFiles: 5,
    maxActionFileBytes: 2 * 1024 * 1024,
    maxActionFiles: 20,
    maxRecordBytes: 8 * 1024,
  });
  expect(Object.isFrozen(ENFORCEMENT_RECORD_LIMITS)).toBe(true);
});

test("an allowed tool call is one line of version 2, with its fields in a fixed order, in a file series of its own", () => {
  const { recorder, readTools, files } = setup();
  expect(recorder.record(TOOL_CALL)).toBeUndefined();
  const without = Object.freeze({
    ...TOOL_CALL,
    path: null,
    result: "path_refused",
    providerConnectionId: null,
  }) as ToolCallRecord;
  expect(recorder.record(without)).toBeUndefined();
  expect(readTools(1)).toBe(
    `${TOOL_CALL_LINE}\n` +
      `{"version":2,"kind":"tool_call_allowed","callId":"${CALL_ID}","tool":"read_file",` +
      '"capability":"repo.read","path":null,"result":"path_refused",' +
      `"runId":"${RUN_ID}","agentId":"${AGENT_ID}","repositoryId":"${REPOSITORY_ID}",` +
      `"providerConnectionId":null,"at":"${AT}"}\n`,
  );
  // Only the series of the tool calls has a file: no denial file is started.
  expect(files()).toEqual(["enforcement-tool-calls-00000001.jsonl"]);
  expect(enforcementToolCallFileName(1)).toBe(
    "enforcement-tool-calls-00000001.jsonl",
  );
  expect(enforcementToolCallFileName(ENFORCEMENT_RECORD_MAX_SEQUENCE)).toBe(
    "enforcement-tool-calls-99999999.jsonl",
  );
  // The fields are written in their fixed order, whatever the order given.
  const reordered = Object.fromEntries(Object.entries(TOOL_CALL).reverse());
  expect(enforcementRecordLine(reordered)?.line).toBe(TOOL_CALL_LINE);
});

test("the lines written before tool calls are recorded stay as they are and still read", () => {
  // A file with the earlier kinds, as an earlier build wrote them.
  const first = setup();
  first.recorder.record(DENIAL);
  first.recorder.record(START);
  first.recorder.record(MALFORMED_DENIAL);
  first.recorder.close();
  const before = first.read(1);
  expect(before.startsWith(`${DENIAL_LINE}\n${START_LINE}\n`)).toBe(true);

  // This build writes a tool call to its own file, and appends the denial
  // after the earlier lines, which are unchanged.
  const second = setup({ root: first.root });
  second.recorder.record(TOOL_CALL);
  second.recorder.record(DENIAL);
  const after = second.read(1);
  expect(after).toBe(`${before}${DENIAL_LINE}\n`);
  expect(second.readTools(1)).toBe(`${TOOL_CALL_LINE}\n`);
  expect(second.files()).toEqual([
    "enforcement-00000001.jsonl",
    "enforcement-tool-calls-00000001.jsonl",
  ]);

  // Every line reads back: its version, and its record, which the record
  // types still take and write as exactly the same line.
  const lines = [
    ...after.trimEnd().split("\n"),
    ...second.readTools(1).trimEnd().split("\n"),
  ];
  expect(
    lines.map((line) => (JSON.parse(line) as { kind: string }).kind),
  ).toEqual([
    "denied",
    "shell_start_allowed",
    "denied",
    "denied",
    "tool_call_allowed",
  ]);
  for (const line of lines) {
    const { version, ...entry } = JSON.parse(line) as Record<string, unknown>;
    expect(version).toBe(ENFORCEMENT_RECORD_FORMAT_VERSION);
    expect(enforcementRecordLine(entry)?.line).toBe(line);
  }
});

test("a tool call's path is relative to the repository only: an absolute path, a drive, a UNC path, a backslash, or a path that leaves the repository is refused, and nothing is written", () => {
  const spy = spyFileSystem();
  const { recorder } = setup({ fileSystem: spy.fileSystem });
  for (const refusedPath of [
    "/home/person/repository/src/a.ts",
    "/etc/passwd",
    "C:/Users/person/repository",
    "C:\\Users\\person\\repository",
    "c:",
    "\\\\server\\share\\a.ts",
    "//server/share/a.ts",
    "src\\a.ts",
    "../outside.txt",
    "src/../../outside.txt",
    "./src",
    ".git/config",
    ".env",
    "src/",
    "",
    "nul",
  ]) {
    expect(
      failureOf(() =>
        recorder.record({ ...TOOL_CALL, path: refusedPath } as ToolCallRecord),
      ),
      refusedPath,
    ).toBe("record_invalid");
  }
  expect(spy.calls).toEqual([]);
  // The repository's root and paths inside it are taken.
  for (const taken of [
    ".",
    "src",
    "src/a.ts",
    "docs/read me.md",
    "\u00e9t\u00e9.md",
  ]) {
    expect(
      recorder.record({ ...TOOL_CALL, path: taken } as ToolCallRecord),
      taken,
    ).toBeUndefined();
  }
});

test("a tool call outside its record type is refused: content, an input, an unknown result, a tool name, or a missing time", () => {
  const spy = spyFileSystem();
  const { recorder } = setup({ fileSystem: spy.fileSystem });
  const refused: unknown[] = [
    { ...TOOL_CALL, content: "export const a = 1;" },
    { ...TOOL_CALL, input: { path: "src/a.ts" } },
    { ...TOOL_CALL, answer: { ok: true } },
    { ...TOOL_CALL, result: "denied" },
    { ...TOOL_CALL, result: "unknown_tool" },
    { ...TOOL_CALL, result: "record_failed" },
    { ...TOOL_CALL, result: "made_up" },
    { ...TOOL_CALL, tool: "Read File" },
    { ...TOOL_CALL, tool: "" },
    { ...TOOL_CALL, capability: "repo.everything" },
    { ...TOOL_CALL, path: 7 },
    { ...TOOL_CALL, runId: null },
    { ...TOOL_CALL, repositoryId: null },
    { ...TOOL_CALL, at: null },
    { ...TOOL_CALL, kind: "tool_call" },
    Object.fromEntries(
      Object.entries(TOOL_CALL).filter(([key]) => key !== "path"),
    ),
  ];
  for (const entry of refused) {
    expect(
      failureOf(() => recorder.record(entry as EnforcementRecord)),
      JSON.stringify(entry),
    ).toBe("record_invalid");
  }
  expect(spy.calls).toEqual([]);
});

test("a tool call with the longest path, in the longest form that its record holds, fits in one line", () => {
  // A CJK character, three bytes of UTF-8 for one UTF-16 code unit, in the
  // longest segments, up to the longest path. A character that JSON writes
  // longer never reaches a tool call's path: a control character, `"`, and
  // a backslash fail the lexical path rules, and the line and paragraph
  // separators are recorded as null (Project Manager decision of
  // 2026-12-23).
  const unit = String.fromCharCode(0x4e2d);
  const segment = unit.repeat(MAX_REPOSITORY_PATH_SEGMENT_LENGTH);
  const segments = [segment, segment, segment, segment];
  let longest = segments.join("/");
  longest = `${longest.slice(0, MAX_REPOSITORY_PATH_LENGTH - 2)}/${unit}`;
  expect(longest).toHaveLength(MAX_REPOSITORY_PATH_LENGTH);
  const entry = {
    ...TOOL_CALL,
    tool: "a".repeat(64),
    path: longest,
  } as ToolCallRecord;
  const line = enforcementRecordLine(entry)?.line ?? "";
  expect(Buffer.byteLength(`${line}\n`, "utf8")).toBeGreaterThan(3_000);
  expect(Buffer.byteLength(`${line}\n`, "utf8")).toBeLessThanOrEqual(
    ENFORCEMENT_RECORD_LIMITS.maxRecordBytes,
  );
  const { recorder, readTools } = setup();
  expect(recorder.record(entry)).toBeUndefined();
  expect(readTools(1)).toBe(`${line}\n`);
  expect((JSON.parse(line) as { path: string }).path).toBe(longest);
});

test("U+2028 and U+2029 never reach a line as they are: refused in a tool call's path and in a subject written as it is, escaped in an escaped subject", () => {
  const separators = `src/a${String.fromCharCode(0x2028)}b${String.fromCharCode(0x2029)}c`;
  const spy = spyFileSystem();
  const { recorder: refusing } = setup({ fileSystem: spy.fileSystem });
  for (const entry of [
    { ...TOOL_CALL, path: separators },
    { ...PATH_ACTION, subject: separators },
    { ...COMMAND_ACTION, subject: `echo ${separators}` },
  ]) {
    expect(enforcementRecordLine(entry as EnforcementRecord)).toBeNull();
    expect(
      failureOf(() => refusing.record(entry as EnforcementRecord)),
      JSON.stringify(entry),
    ).toBe("record_invalid");
  }
  expect(spy.calls).toEqual([]);
  // The subject of an action holds them escaped, as the characters they
  // are, so a reader never splits the line at them.
  const subject = recordableSubject("command", `echo ${separators}`);
  expect(subject).toMatchObject({ ok: true, escaped: true });
  const entry = {
    ...COMMAND_ACTION,
    subject: subject.ok ? subject.subject : "",
    subjectEscaped: true,
  } as ToolActionRecord;
  const line = enforcementRecordLine(entry)?.line ?? "";
  expect(line).toContain('"subject":"echo src/a<2028>b<2029>c"');
  expect(line).not.toMatch(/[\u2028\u2029]/u);
  expect(line).not.toContain("\\u2028");
  const { recorder, readActions } = setup();
  expect(recorder.record(entry)).toBeUndefined();
  expect(readActions(1)).toBe(`${line}\n`);
  // The lines of the other kinds have none: they are as JSON writes them.
  expect(enforcementRecordLine(DENIAL)?.line).toBe(DENIAL_LINE);
  expect(enforcementRecordLine(START)?.line).toBe(START_LINE);
  expect(enforcementRecordLine(TOOL_CALL)?.line).toBe(TOOL_CALL_LINE);
});

test("a tool call's path with a lone surrogate or a character that a reader would not see is refused, and nothing is written", () => {
  const char = (code: number) => String.fromCharCode(code);
  const spy = spyFileSystem();
  const { recorder } = setup({ fileSystem: spy.fileSystem });
  for (const refusedPath of [
    `src/a${char(0xd800)}.ts`,
    `src/a${char(0xdfff)}`,
    `${char(0xdc00)}${char(0xd800)}`,
    `src/${char(0x202e)}gpj.exe`,
    `src/a${char(0x2066)}b`,
    `${char(0xfeff)}src/a.ts`,
    `src/a${char(0x200b)}b`,
    `src/a${char(0xad)}b`,
    // Default ignorable characters, and the line and paragraph separators
    // (Project Manager decision of 2026-12-23).
    `src/a${char(0x3164)}b`,
    `src/a${char(0xfe0f)}b`,
    `src/a${char(0x034f)}b`,
    `src/a${char(0x2028)}b`,
    `src/a${char(0x2029)}b`,
  ]) {
    expect(
      failureOf(() =>
        recorder.record({ ...TOOL_CALL, path: refusedPath } as ToolCallRecord),
      ),
      JSON.stringify(refusedPath),
    ).toBe("record_invalid");
  }
  expect(spy.calls).toEqual([]);
  // A pair of surrogates is well formed, and taken.
  expect(
    recorder.record({
      ...TOOL_CALL,
      path: `src/${String.fromCodePoint(0x1f600)}.md`,
    } as ToolCallRecord),
  ).toBeUndefined();
});

test("an allowed tool call is not flushed on its own, as a denial; a shell start flushes its own file and the tool calls' file", () => {
  const spy = spyFileSystem();
  const { recorder, read, readTools } = setup({
    fileSystem: spy.fileSystem,
    platform: "win32",
  });
  recorder.record(TOOL_CALL);
  recorder.record(TOOL_CALL);
  recorder.record(DENIAL);
  expect(spy.named("fsyncSync")).toHaveLength(0);
  recorder.record(START);
  expect(spy.named("fsyncSync")).toHaveLength(2);
  expect(read(1)).toBe(`${DENIAL_LINE}\n${START_LINE}\n`);
  expect(readTools(1)).toBe(`${TOOL_CALL_LINE}\n${TOOL_CALL_LINE}\n`);
});

test("a tool calls' file that cannot be flushed at a shell start does not fail the start", () => {
  const descriptors = new Map<number, string>();
  let toolCallsFlushes = 0;
  const spy = spyFileSystem({
    openSync: (file, flags, mode) => {
      const fd = nodeRecorderFileSystem.openSync(file, flags, mode);
      descriptors.set(fd, path.basename(file));
      return fd;
    },
    fsyncSync: (fd) => {
      if (descriptors.get(fd)?.startsWith("enforcement-tool-calls-")) {
        toolCallsFlushes += 1;
        throw errno("EIO");
      }
      nodeRecorderFileSystem.fsyncSync(fd);
    },
  });
  const { recorder, read, readTools } = setup({
    fileSystem: spy.fileSystem,
    platform: "win32",
  });
  recorder.record(TOOL_CALL);
  expect(recorder.record(START)).toBeUndefined();
  expect(toolCallsFlushes).toBe(1);
  // The tool calls' file is still written to.
  expect(recorder.record(TOOL_CALL)).toBeUndefined();
  expect(read(1)).toBe(`${START_LINE}\n`);
  expect(readTools(1)).toBe(`${TOOL_CALL_LINE}\n${TOOL_CALL_LINE}\n`);
});

// Three series: the tool calls never rotate a denial, a shell start, or an
// action away, and the actions never rotate a denial or a shell start away.

/**
 * Limits of two denial lines per file and two files of the denials and of
 * the tool calls, and of one action line per file and three files of the
 * actions.
 */
const SERIES_LIMITS: EnforcementRecordLimits = Object.freeze({
  maxFileBytes: (DENIAL_LINE.length + 1) * 2,
  maxFiles: 2,
  maxActionFileBytes: (DENIAL_LINE.length + 1) * 2,
  maxActionFiles: 3,
  maxRecordBytes: ENFORCEMENT_RECORD_LIMITS.maxRecordBytes,
});

test("flooding the tool calls' series never deletes or changes a file of the denials and shell starts", () => {
  const { recorder, read, readTools, files } = setup({
    limits: SERIES_LIMITS,
  });
  recorder.record(DENIAL);
  recorder.record(START);
  recorder.record(MALFORMED_DENIAL);
  const first = read(1);
  const second = read(2);
  expect(files()).toEqual([
    "enforcement-00000001.jsonl",
    "enforcement-00000002.jsonl",
  ]);
  // Each tool call fills a file of its own at these limits: 50 rotations.
  for (let index = 0; index < 50; index += 1) {
    expect(recorder.record(TOOL_CALL)).toBeUndefined();
  }
  // The tool calls' series keeps its newest 2 files; the other series keeps
  // both of its files, unchanged.
  expect(files()).toEqual([
    "enforcement-00000001.jsonl",
    "enforcement-00000002.jsonl",
    "enforcement-tool-calls-00000049.jsonl",
    "enforcement-tool-calls-00000050.jsonl",
  ]);
  expect(read(1)).toBe(first);
  expect(read(2)).toBe(second);
  expect(readTools(50)).toBe(`${TOOL_CALL_LINE}\n`);
  // A later denial goes on in its own series, after its own last file.
  recorder.record(DENIAL);
  expect(read(2)).toBe(`${second}${DENIAL_LINE}\n`);
});

test("each series rotates on its own size: the denials' rotation never deletes a tool calls' file", () => {
  const { recorder, read, readTools, files } = setup({
    limits: SERIES_LIMITS,
  });
  recorder.record(TOOL_CALL);
  const toolCalls = readTools(1);
  // Two denials fill the denials' file exactly; the tool call before them
  // does not count toward its size.
  recorder.record(DENIAL);
  recorder.record(DENIAL);
  expect(files()).toEqual([
    "enforcement-00000001.jsonl",
    "enforcement-tool-calls-00000001.jsonl",
  ]);
  expect(read(1)).toBe(`${DENIAL_LINE}\n${DENIAL_LINE}\n`);
  for (let index = 0; index < 10; index += 1) {
    recorder.record(DENIAL);
  }
  expect(files()).toEqual([
    "enforcement-00000005.jsonl",
    "enforcement-00000006.jsonl",
    "enforcement-tool-calls-00000001.jsonl",
  ]);
  expect(readTools(1)).toBe(toolCalls);
  // The next tool call rotates its own series only, by its own size: a
  // second tool call line does not fit in a file at these limits.
  recorder.record(TOOL_CALL);
  expect(files()).toEqual([
    "enforcement-00000005.jsonl",
    "enforcement-00000006.jsonl",
    "enforcement-tool-calls-00000001.jsonl",
    "enforcement-tool-calls-00000002.jsonl",
  ]);
  expect(readTools(1)).toBe(toolCalls);
  expect(readTools(2)).toBe(`${TOOL_CALL_LINE}\n`);
});

test("a later recorder appends each kind to the newest file of its own series", () => {
  const first = setup({ limits: SERIES_LIMITS });
  first.recorder.record(DENIAL);
  first.recorder.record(TOOL_CALL);
  first.recorder.close();
  const second = setup({ root: first.root, limits: SERIES_LIMITS });
  second.recorder.record(TOOL_CALL);
  second.recorder.record(START);
  expect(second.files()).toEqual([
    "enforcement-00000001.jsonl",
    "enforcement-tool-calls-00000001.jsonl",
    "enforcement-tool-calls-00000002.jsonl",
  ]);
  expect(second.read(1)).toBe(`${DENIAL_LINE}\n${START_LINE}\n`);
  expect(second.readTools(1)).toBe(`${TOOL_CALL_LINE}\n`);
  expect(second.readTools(2)).toBe(`${TOOL_CALL_LINE}\n`);
});

test("the wait after failures and the logs are of each series: failing tool calls never make a denial wait", () => {
  let time = 1000;
  let failToolCalls = true;
  const spy = spyFileSystem({
    openSync: (file, flags, mode) => {
      if (
        failToolCalls &&
        path.basename(file).startsWith("enforcement-tool-calls-")
      ) {
        throw errno("EMFILE");
      }
      return nodeRecorderFileSystem.openSync(file, flags, mode);
    },
  });
  const { recorder, read, logs, files } = setup({
    fileSystem: spy.fileSystem,
    now: () => time,
    platform: "win32",
  });
  const toolCallOpens = () =>
    spy
      .named("openSync")
      .filter((call) =>
        path.basename(String(call.args[0])).startsWith("enforcement-tool-"),
      ).length;
  expect(failureOf(() => recorder.record(TOOL_CALL))).toBe("open_failed");
  expect(failureOf(() => recorder.record(TOOL_CALL))).toBe("open_failed");
  expect(toolCallOpens()).toBe(2);
  // Within the wait, a tool call fails at once, and a denial still writes.
  expect(failureOf(() => recorder.record(TOOL_CALL))).toBe("open_failed");
  expect(toolCallOpens()).toBe(2);
  expect(recorder.record(DENIAL)).toBeUndefined();
  expect(recorder.record(DENIAL)).toBeUndefined();
  expect(read(1)).toBe(`${DENIAL_LINE}\n${DENIAL_LINE}\n`);
  // One log for the tool calls' failure; the denials, which never failed,
  // log nothing.
  expect(logs).toEqual([recordFailureMessage("open_failed")]);
  // The tool calls write again after the wait, and log it once.
  failToolCalls = false;
  time += ENFORCEMENT_RECORD_RETRY_MS;
  expect(recorder.record(TOOL_CALL)).toBeUndefined();
  expect(logs).toEqual([
    recordFailureMessage("open_failed"),
    RECORDS_WRITTEN_AGAIN_MESSAGE,
  ]);
  expect(files()).toEqual([
    "enforcement-00000001.jsonl",
    "enforcement-tool-calls-00000001.jsonl",
  ]);

  // And the other way: failing denials never make a tool call wait.
  let failRecords = true;
  const other = spyFileSystem({
    openSync: (file, flags, mode) => {
      if (failRecords && /^enforcement-\d/u.test(path.basename(file))) {
        throw errno("EMFILE");
      }
      return nodeRecorderFileSystem.openSync(file, flags, mode);
    },
  });
  const second = setup({
    fileSystem: other.fileSystem,
    now: () => time,
    platform: "win32",
  });
  expect(failureOf(() => second.recorder.record(DENIAL))).toBe("open_failed");
  expect(failureOf(() => second.recorder.record(DENIAL))).toBe("open_failed");
  expect(failureOf(() => second.recorder.record(DENIAL))).toBe("open_failed");
  expect(second.recorder.record(TOOL_CALL)).toBeUndefined();
  expect(second.readTools(1)).toBe(`${TOOL_CALL_LINE}\n`);
  failRecords = false;
});

test("close flushes and closes the open file of each series", () => {
  const spy = spyFileSystem();
  const { recorder } = setup({ fileSystem: spy.fileSystem, platform: "win32" });
  recorder.record(DENIAL);
  recorder.record(TOOL_CALL);
  expect(spy.named("fsyncSync")).toHaveLength(0);
  recorder.close();
  expect(spy.named("fsyncSync")).toHaveLength(2);
  expect(spy.named("closeSync")).toHaveLength(2);
  expect(failureOf(() => recorder.record(TOOL_CALL))).toBe("recorder_closed");

  // With all three series open, each file is flushed and closed once more.
  const three = spyFileSystem();
  const run = setup({ fileSystem: three.fileSystem, platform: "win32" });
  run.recorder.record(DENIAL);
  run.recorder.record(TOOL_CALL);
  run.recorder.record(PATH_ACTION);
  // The action flushed its own file and the two files pending.
  expect(three.named("fsyncSync")).toHaveLength(3);
  run.recorder.close();
  expect(three.named("fsyncSync")).toHaveLength(6);
  expect(three.named("closeSync")).toHaveLength(3);
  expect(failureOf(() => run.recorder.record(PATH_ACTION))).toBe(
    "recorder_closed",
  );
});

test("after two failures in a row a tool call waits as a denial does, and fails at once with the last code", () => {
  let time = 1000;
  const spy = spyFileSystem({
    mkdirSync: () => {
      throw errno("EACCES");
    },
  });
  const { recorder } = setup({ fileSystem: spy.fileSystem, now: () => time });
  const attempts = () => spy.named("mkdirSync").length;
  expect(failureOf(() => recorder.record(TOOL_CALL))).toBe(
    "folder_unavailable",
  );
  expect(failureOf(() => recorder.record(TOOL_CALL))).toBe(
    "folder_unavailable",
  );
  expect(attempts()).toBe(2);
  time += ENFORCEMENT_RECORD_RETRY_MS - 1;
  expect(failureOf(() => recorder.record(TOOL_CALL))).toBe(
    "folder_unavailable",
  );
  expect(attempts()).toBe(2);
  time += 1;
  expect(failureOf(() => recorder.record(TOOL_CALL))).toBe(
    "folder_unavailable",
  );
  expect(attempts()).toBe(3);
});

test("creating the recorder touches nothing; the first record creates the folder and the file", () => {
  const spy = spyFileSystem();
  const { recorder } = setup({ fileSystem: spy.fileSystem });
  expect(spy.calls).toEqual([]);
  recorder.record(DENIAL);
  expect(spy.named("mkdirSync")).toHaveLength(1);
  expect(spy.named("mkdirSync")[0]?.args[1]).toEqual({
    recursive: true,
    mode: 0o700,
  });
});

// Append only.

test("the file is opened in append mode and each record is written with one write call", () => {
  const spy = spyFileSystem();
  const { recorder, root } = setup({ fileSystem: spy.fileSystem });
  recorder.record(DENIAL);
  recorder.record(START);
  recorder.record(DENIAL);
  // A new file is created exclusively, an existing one opened to append.
  expect(
    spy
      .named("openSync")
      .filter((call) => String(call.args[0]).endsWith(".jsonl"))
      .map((call) => [path.basename(String(call.args[0])), call.args[1]]),
  ).toEqual([
    [
      "enforcement-00000001.jsonl",
      enforcementRecordFileFlags(process.platform, true),
    ],
  ]);
  expect(spy.named("writeSync")).toHaveLength(3);
  recorder.close();

  const again = spyFileSystem();
  const second = setup({ fileSystem: again.fileSystem, root });
  second.recorder.record(START);
  expect(
    again
      .named("openSync")
      .filter((call) => String(call.args[0]).endsWith(".jsonl"))
      .map((call) => [path.basename(String(call.args[0])), call.args[1]]),
  ).toEqual([
    [
      "enforcement-00000001.jsonl",
      enforcementRecordFileFlags(process.platform, false),
    ],
  ]);
  expect(again.named("writeSync")).toHaveLength(1);
});

test("a later recorder appends to the same file and leaves the earlier lines unchanged", () => {
  const first = setup();
  first.recorder.record(DENIAL);
  first.recorder.record(START);
  first.recorder.close();
  const before = first.read(1);

  const second = setup({ root: first.root });
  second.recorder.record(MALFORMED_DENIAL);
  second.recorder.record(START);
  const after = second.read(1);
  expect(after.startsWith(before)).toBe(true);
  expect(after.slice(before.length).trimEnd().split("\n")).toHaveLength(2);
  expect(second.files()).toEqual(["enforcement-00000001.jsonl"]);
});

test("a file that does not end with a newline is never appended to; the next file is started", () => {
  const { recorder, folder, read, files } = setup();
  recorder.record(DENIAL);
  recorder.close();
  const torn = `${DENIAL_LINE}\n{"version":1,"ki`;
  writeFileSync(path.join(folder, enforcementRecordFileName(1)), torn);

  const second = setup({ root: path.dirname(folder) });
  second.recorder.record(START);
  expect(read(1)).toBe(torn);
  expect(files()).toEqual([
    "enforcement-00000001.jsonl",
    "enforcement-00000002.jsonl",
  ]);
  expect(second.read(2)).toBe(`${START_LINE}\n`);
});

// Rotation.

const SMALL_LIMITS: EnforcementRecordLimits = Object.freeze({
  // Two denial lines fit, a third does not.
  maxFileBytes: (DENIAL_LINE.length + 1) * 2 + 10,
  maxFiles: 3,
  maxActionFileBytes: (DENIAL_LINE.length + 1) * 2 + 10,
  maxActionFiles: 3,
  maxRecordBytes: 1024,
});

test("a full file is closed unchanged, the next numbered file is started, and only the newest files are kept", () => {
  const { recorder, read, files } = setup({ limits: SMALL_LIMITS });
  const closedContent = new Map<number, string>();
  for (let index = 0; index < 11; index += 1) {
    recorder.record(DENIAL);
    for (const name of files()) {
      const sequence = Number(/\d+/u.exec(name)?.[0]);
      const content = read(sequence);
      // A closed file is never changed: once a later file exists, it keeps
      // the content that it had.
      if (closedContent.has(sequence)) {
        expect(content).toBe(closedContent.get(sequence));
      } else if (files().some((other) => other > name)) {
        closedContent.set(sequence, content);
      }
    }
    expect(files().length).toBeLessThanOrEqual(SMALL_LIMITS.maxFiles);
  }
  // 11 records, two per file: files 1 to 6, of which 4 to 6 are kept.
  expect(files()).toEqual([
    "enforcement-00000004.jsonl",
    "enforcement-00000005.jsonl",
    "enforcement-00000006.jsonl",
  ]);
  expect(read(4)).toBe(`${DENIAL_LINE}\n${DENIAL_LINE}\n`);
  expect(read(6)).toBe(`${DENIAL_LINE}\n`);
  expect(closedContent.size).toBeGreaterThanOrEqual(5);
});

test("each file stays within the size bound, and a rotation flushes the full file before closing it", () => {
  const spy = spyFileSystem();
  const { recorder, folder, files } = setup({
    limits: SMALL_LIMITS,
    fileSystem: spy.fileSystem,
  });
  for (let index = 0; index < 5; index += 1) {
    recorder.record(DENIAL);
  }
  for (const name of files()) {
    expect(statSync(path.join(folder, name)).size).toBeLessThanOrEqual(
      SMALL_LIMITS.maxFileBytes,
    );
  }
  // Two rotations, each flushing the full file; denials are not flushed.
  expect(spy.named("fsyncSync").length).toBeGreaterThanOrEqual(2);
  const order = spy.calls.map((call) => call.name);
  const firstClose = order.indexOf("closeSync");
  expect(order.slice(0, firstClose)).toContain("fsyncSync");
});

test("a recorder that starts with a full file starts the next one, and deletes files beyond the bound", () => {
  const first = setup({ limits: SMALL_LIMITS });
  for (let index = 0; index < 2; index += 1) {
    first.recorder.record(DENIAL);
  }
  first.recorder.close();
  // Files from an earlier, larger bound.
  for (const sequence of [7, 8, 9]) {
    writeFileSync(
      path.join(first.folder, enforcementRecordFileName(sequence)),
      "",
    );
  }
  writeFileSync(path.join(first.folder, "unrelated.txt"), "kept");
  const second = setup({ root: first.root, limits: SMALL_LIMITS });
  second.recorder.record(START);
  expect(second.files()).toEqual([
    "enforcement-00000007.jsonl",
    "enforcement-00000008.jsonl",
    "enforcement-00000009.jsonl",
    "unrelated.txt",
  ]);
  expect(second.read(9)).toBe(`${START_LINE}\n`);
});

test("an old file that cannot be deleted does not fail the record; it is reported with fixed text", () => {
  const spy = spyFileSystem({
    unlinkSync: () => {
      throw errno("EBUSY");
    },
  });
  const { recorder, logs, files } = setup({
    limits: SMALL_LIMITS,
    fileSystem: spy.fileSystem,
  });
  for (let index = 0; index < 8; index += 1) {
    expect(recorder.record(DENIAL)).toBeUndefined();
  }
  expect(files()).toHaveLength(4);
  expect(logs).toContain(OLD_FILE_NOT_DELETED_MESSAGE);
});

// Failures.

test("the folder is resolved when a file is opened, not when the recorder is created, and again after a failure", () => {
  const root = dataFolder();
  const folder = path.join(root, ENFORCEMENT_RECORD_FOLDER);
  let resolutions = 0;
  let missing = true;
  const logs: string[] = [];
  const recorder = createFileEnforcementRecorder({
    folder: () => {
      resolutions += 1;
      if (missing) {
        // As `deviceKeyFolder` throws on Windows without LOCALAPPDATA.
        throw new Error(`LOCALAPPDATA is missing for ${root}`);
      }
      return folder;
    },
    platform: process.platform,
    log: (message) => logs.push(message),
  });
  openRecorders.push(recorder);
  expect(resolutions).toBe(0);
  expect(failureOf(() => recorder.record(START))).toBe("folder_unavailable");
  expect(failureOf(() => recorder.record(DENIAL))).toBe("folder_unavailable");
  expect(resolutions).toBe(2);
  missing = false;
  // A shell start always tries, also right after two failures.
  recorder.record(START);
  recorder.record(DENIAL);
  // The open file keeps its folder.
  expect(resolutions).toBe(3);
  expect(
    readFileSync(path.join(folder, enforcementRecordFileName(1)), "utf8"),
  ).toBe(`${START_LINE}\n${DENIAL_LINE}\n`);
  expect(logs).toEqual([
    recordFailureMessage("folder_unavailable"),
    RECORDS_WRITTEN_AGAIN_MESSAGE,
  ]);
  for (const message of logs) {
    expect(message).not.toContain(root);
  }
});

test("a folder that is not an absolute path fails the record with folder_unavailable and touches nothing", () => {
  for (const resolved of ["", "enforcement-records", "./records", 42, null]) {
    const spy = spyFileSystem();
    const recorder = createFileEnforcementRecorder({
      folder: () => resolved as string,
      platform: process.platform,
      log: () => undefined,
      fileSystem: spy.fileSystem,
    });
    expect(failureOf(() => recorder.record(START))).toBe("folder_unavailable");
    expect(spy.calls).toEqual([]);
  }
});

test("a folder that cannot be created fails the record with folder_unavailable", () => {
  const root = dataFolder();
  // A file where the folder's parent should be.
  writeFileSync(path.join(root, "blocked"), "");
  const { recorder } = setup({ root: path.join(root, "blocked") });
  expect(failureOf(() => recorder.record(START))).toBe("folder_unavailable");
  expect(failureOf(() => recorder.record(DENIAL))).toBe("folder_unavailable");
});

test("a folder that cannot be listed fails the record with folder_unavailable", () => {
  const spy = spyFileSystem({
    readdirSync: () => {
      throw errno("EACCES");
    },
  });
  const { recorder } = setup({ fileSystem: spy.fileSystem });
  expect(failureOf(() => recorder.record(START))).toBe("folder_unavailable");
});

test("a file that cannot be opened (permission denied) fails the record with open_failed", () => {
  const spy = spyFileSystem({
    openSync: () => {
      throw errno("EACCES");
    },
  });
  const { recorder } = setup({ fileSystem: spy.fileSystem });
  expect(failureOf(() => recorder.record(START))).toBe("open_failed");
  expect(failureOf(() => recorder.record(DENIAL))).toBe("open_failed");
});

test("a full disk fails the record with write_failed, a denial as well as a shell start", () => {
  const spy = spyFileSystem({
    writeSync: () => {
      throw errno("ENOSPC");
    },
  });
  const { recorder } = setup({ fileSystem: spy.fileSystem });
  expect(failureOf(() => recorder.record(START))).toBe("write_failed");
  expect(failureOf(() => recorder.record(DENIAL))).toBe("write_failed");
});

test("a write cut short fails the record, and the torn file is never appended to again", () => {
  let cut = false;
  const spy = spyFileSystem({
    writeSync: (fd, buffer, offset, length) => {
      if (cut) {
        cut = false;
        return nodeRecorderFileSystem.writeSync(fd, buffer, offset, length - 5);
      }
      return nodeRecorderFileSystem.writeSync(fd, buffer, offset, length);
    },
  });
  const { recorder, read, files } = setup({ fileSystem: spy.fileSystem });
  recorder.record(DENIAL);
  cut = true;
  expect(failureOf(() => recorder.record(START))).toBe("write_failed");
  const torn = read(1);
  expect(torn.endsWith("\n")).toBe(false);
  expect(recorder.record(DENIAL)).toBeUndefined();
  expect(read(1)).toBe(torn);
  expect(files()).toHaveLength(2);
  expect(read(2)).toBe(`${DENIAL_LINE}\n`);
});

test("a shell start that cannot be flushed fails with sync_failed; a denial is not flushed", () => {
  let failSync = false;
  const spy = spyFileSystem({
    fsyncSync: (fd) => {
      if (failSync) {
        throw errno("EIO");
      }
      nodeRecorderFileSystem.fsyncSync(fd);
    },
  });
  const { recorder } = setup({ fileSystem: spy.fileSystem, platform: "win32" });
  recorder.record(DENIAL);
  expect(spy.named("fsyncSync")).toHaveLength(0);
  recorder.record(START);
  // The shell start is flushed once, with every line before it.
  expect(spy.named("fsyncSync")).toHaveLength(1);
  failSync = true;
  expect(failureOf(() => recorder.record(START))).toBe("sync_failed");
});

test("a record too large fails with record_too_large and writes nothing", () => {
  const spy = spyFileSystem();
  const { recorder } = setup({
    fileSystem: spy.fileSystem,
    limits: { ...ENFORCEMENT_RECORD_LIMITS, maxRecordBytes: 100 },
  });
  expect(failureOf(() => recorder.record(START))).toBe("record_too_large");
  expect(spy.calls).toEqual([]);
});

test("a file system that throws anything fails the record with an EnforcementRecordError only", () => {
  for (const name of [
    "mkdirSync",
    "readdirSync",
    "openSync",
    "fstatSync",
    "lstatSync",
    "chmodSync",
    "readSync",
    "writeSync",
    "fsyncSync",
    "fchmodSync",
  ] as const) {
    const root = dataFolder();
    // Write once first, so that the second recorder reopens the file.
    const first = setup({ root });
    first.recorder.record(DENIAL);
    first.recorder.close();
    const spy = spyFileSystem({
      [name]: () => {
        // Not even an Error.
        throw "failed";
      },
    });
    const { recorder } = setup({
      root,
      fileSystem: spy.fileSystem,
      platform: "linux",
    });
    expect(ENFORCEMENT_RECORD_FAILURES).toContain(
      failureOf(() => recorder.record(START)),
    );
  }
});

test("the recorder writes again after a failure, and logs the failure and the recovery once each, with fixed text only", () => {
  let full = true;
  const spy = spyFileSystem({
    writeSync: (fd, buffer, offset, length) => {
      if (full) {
        throw errno("ENOSPC");
      }
      return nodeRecorderFileSystem.writeSync(fd, buffer, offset, length);
    },
  });
  let time = 0;
  const { recorder, logs, read, folder } = setup({
    fileSystem: spy.fileSystem,
    now: () => time,
  });
  for (let index = 0; index < 3; index += 1) {
    expect(failureOf(() => recorder.record(START))).toBe("write_failed");
  }
  full = false;
  // After the wait, a denial tries again.
  time += ENFORCEMENT_RECORD_RETRY_MS;
  recorder.record(DENIAL);
  recorder.record(DENIAL);
  expect(read(1)).toBe(`${DENIAL_LINE}\n${DENIAL_LINE}\n`);
  expect(logs).toEqual([
    recordFailureMessage("write_failed"),
    RECORDS_WRITTEN_AGAIN_MESSAGE,
  ]);
  for (const message of logs) {
    for (const id of IDS) {
      expect(message).not.toContain(id);
    }
    expect(message).not.toContain(folder);
    expect(message).not.toContain("secret");
  }
});

test("no log names an ID, a path, or the error of the file system, whatever fails", () => {
  const logs: string[] = [];
  const failures: Partial<RecorderFileSystem>[] = [
    {
      openSync: () => {
        throw errno("EACCES");
      },
    },
    {
      writeSync: () => {
        throw errno("ENOSPC");
      },
    },
    {
      fsyncSync: () => {
        throw errno("EIO");
      },
    },
    {
      readdirSync: () => {
        throw errno("EACCES");
      },
    },
    {
      unlinkSync: () => {
        throw errno("EBUSY");
      },
    },
  ];
  for (const overrides of failures) {
    const spy = spyFileSystem(overrides);
    const run = setup({ fileSystem: spy.fileSystem, limits: SMALL_LIMITS });
    for (const entry of [DENIAL, START, DENIAL, START, DENIAL, START]) {
      try {
        run.recorder.record(entry);
      } catch {
        // Expected for most of them.
      }
    }
    try {
      run.recorder.record({ ...START, extra: RUN_ID } as never);
    } catch {
      // Refused.
    }
    logs.push(...run.logs);
    for (const message of run.logs) {
      expect(message).not.toContain(run.folder);
    }
  }
  expect(logs.length).toBeGreaterThan(0);
  const allowed = new Set([
    ...ENFORCEMENT_RECORD_FAILURES.map(recordFailureMessage),
    RECORDS_WRITTEN_AGAIN_MESSAGE,
    OLD_FILE_NOT_DELETED_MESSAGE,
  ]);
  for (const message of logs) {
    expect(allowed.has(message)).toBe(true);
    for (const id of IDS) {
      expect(message).not.toContain(id);
    }
  }
});

test("a log that throws changes nothing", () => {
  const recorder = createFileEnforcementRecorder({
    folder: () => path.join(dataFolder(), "blocked", "x"),
    platform: process.platform,
    log: () => {
      throw new Error("log failed");
    },
    fileSystem: spyFileSystem({
      mkdirSync: () => {
        throw errno("EACCES");
      },
    }).fileSystem,
  });
  expect(failureOf(() => recorder.record(START))).toBe("folder_unavailable");
});

// Validation.

test("a record with an unexpected field is refused and nothing is written", () => {
  const spy = spyFileSystem();
  const { recorder } = setup({ fileSystem: spy.fileSystem });
  const refused: unknown[] = [
    { ...START, command: "rm -rf /" },
    { ...DENIAL, path: "/home/person/repository" },
    { ...DENIAL, message: "hello" },
  ];
  for (const entry of refused) {
    expect(failureOf(() => recorder.record(entry as EnforcementRecord))).toBe(
      "record_invalid",
    );
  }
  expect(spy.calls).toEqual([]);
});

test("a record outside the record types, IDs, closed vocabularies, and times is refused", () => {
  const spy = spyFileSystem();
  const { recorder } = setup({ fileSystem: spy.fileSystem });
  const withAccessor = Object.defineProperty({ ...START }, "runId", {
    get: () => RUN_ID,
    enumerable: true,
  });
  const inherited = Object.create(START) as unknown;
  const refused: unknown[] = [
    null,
    "denied",
    [START],
    { ...START, kind: "shell_start" },
    { ...START, repositoryId: null },
    { ...START, at: null },
    { ...START, at: "yesterday" },
    { ...START, runId: "../../etc/passwd" },
    { ...DENIAL, reason: "because" },
    { ...DENIAL, capability: "terminal.everything" },
    { ...DENIAL, agentId: "secret-token" },
    { ...DENIAL, at: undefined },
    Object.fromEntries(Object.entries(DENIAL).filter(([key]) => key !== "at")),
    withAccessor,
    inherited,
  ];
  for (const entry of refused) {
    expect(failureOf(() => recorder.record(entry as EnforcementRecord))).toBe(
      "record_invalid",
    );
  }
  expect(spy.calls).toEqual([]);
});

// Permissions.

test.skipIf(process.platform === "win32")(
  "on macOS and Linux the folder is for its owner only and each file is readable and writable by its owner only",
  () => {
    const { recorder, folder, file } = setup();
    recorder.record(START);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(file(1)).mode & 0o777).toBe(0o600);
  },
);

test("on macOS and Linux each opened file is restricted to its owner and a new file's folder entry is flushed; on Windows neither", () => {
  for (const platform of ["linux", "darwin"] as const) {
    const spy = spyFileSystem({
      // Windows cannot open a folder; this test runs everywhere.
      openSync: (file, flags, mode) =>
        flags === "r" ? -1 : nodeRecorderFileSystem.openSync(file, flags, mode),
      fsyncSync: (fd) =>
        fd === -1 ? undefined : nodeRecorderFileSystem.fsyncSync(fd),
      closeSync: (fd) =>
        fd === -1 ? undefined : nodeRecorderFileSystem.closeSync(fd),
      fchmodSync: () => undefined,
    });
    const { recorder, root, folder } = setup({
      fileSystem: spy.fileSystem,
      platform,
    });
    recorder.record(START);
    expect(spy.named("fchmodSync").map((call) => call.args[1])).toEqual([
      0o600,
    ]);
    expect(spy.named("chmodSync").map((call) => call.args)).toEqual([
      [folder, 0o700],
    ]);
    const opened = spy.named("openSync");
    expect(opened.map((call) => call.args[1])).toEqual([
      enforcementRecordFileFlags(platform, true),
      "r",
    ]);
    expect(opened[0]?.args[2]).toBe(0o600);
    expect(spy.named("fsyncSync").map((call) => call.args[0])).toContain(-1);
    recorder.close();

    // A reopened file is restricted again, and so is the folder that
    // already exists.
    const again = spyFileSystem({
      fchmodSync: () => undefined,
      chmodSync: () => undefined,
    });
    setup({ fileSystem: again.fileSystem, platform, root }).recorder.record(
      DENIAL,
    );
    expect(again.named("fchmodSync").map((call) => call.args[1])).toEqual([
      0o600,
    ]);
    expect(again.named("chmodSync").map((call) => call.args)).toEqual([
      [folder, 0o700],
    ]);
    expect(
      again
        .named("openSync")
        .filter((call) => String(call.args[0]).endsWith(".jsonl"))
        .map((call) => call.args[1]),
    ).toEqual([enforcementRecordFileFlags(platform, false)]);
  }

  const windows = spyFileSystem();
  setup({ fileSystem: windows.fileSystem, platform: "win32" }).recorder.record(
    START,
  );
  expect(windows.named("fchmodSync")).toEqual([]);
  expect(windows.named("chmodSync")).toEqual([]);
  expect(
    windows.named("openSync").filter((call) => call.args[1] === "r"),
  ).toEqual([]);
});

test("a file that cannot be restricted to its owner fails the record", () => {
  const spy = spyFileSystem({
    fchmodSync: () => {
      throw errno("EPERM");
    },
    openSync: (file, flags, mode) =>
      flags === "r" ? -1 : nodeRecorderFileSystem.openSync(file, flags, mode),
    fsyncSync: (fd) =>
      fd === -1 ? undefined : nodeRecorderFileSystem.fsyncSync(fd),
    closeSync: (fd) =>
      fd === -1 ? undefined : nodeRecorderFileSystem.closeSync(fd),
  });
  const { recorder } = setup({ fileSystem: spy.fileSystem, platform: "linux" });
  expect(failureOf(() => recorder.record(START))).toBe("open_failed");
});

// Closing.

test("close flushes and closes the file, every later record fails with recorder_closed, and a second close does nothing", () => {
  const spy = spyFileSystem();
  const { recorder, read } = setup({
    fileSystem: spy.fileSystem,
    platform: "win32",
  });
  recorder.record(DENIAL);
  expect(spy.named("closeSync")).toHaveLength(0);
  recorder.close();
  expect(spy.named("fsyncSync")).toHaveLength(1);
  expect(spy.named("closeSync")).toHaveLength(1);
  expect(failureOf(() => recorder.record(START))).toBe("recorder_closed");
  expect(failureOf(() => recorder.record(DENIAL))).toBe("recorder_closed");
  recorder.close();
  expect(spy.named("closeSync")).toHaveLength(1);
  expect(read(1)).toBe(`${DENIAL_LINE}\n`);
});

test("close never throws, also when flushing and closing fail, and closes before any record", () => {
  const spy = spyFileSystem({
    fsyncSync: () => {
      throw errno("EIO");
    },
    closeSync: () => {
      throw errno("EBADF");
    },
  });
  const { recorder } = setup({ fileSystem: spy.fileSystem, platform: "win32" });
  recorder.record(DENIAL);
  expect(() => recorder.close()).not.toThrow();
  const unused = setup();
  expect(() => unused.recorder.close()).not.toThrow();
  expect(failureOf(() => unused.recorder.record(START))).toBe(
    "recorder_closed",
  );
});

// Through the real enforcement point.

const HELD_RUN = Object.freeze({
  runId: RUN_ID,
  agentId: AGENT_ID,
  hostDeviceId: DEVICE_ID,
  repositoryId: REPOSITORY_ID,
  providerConnectionId: null,
}) as HeldRun;

const SHELL_REQUEST = Object.freeze({
  agentId: AGENT_ID,
  capability: "terminal.execute",
  repositoryId: REPOSITORY_ID,
});

const TERMINAL_GRANT = GrantRecordSchema.parse({
  grant: {
    id: GRANT_ID,
    projectId: PROJECT_ID,
    granteeAgentId: AGENT_ID,
    capability: "terminal.execute",
    repositoryId: REPOSITORY_ID,
    grantedByUserId: USER_ID,
    createdAt: "2026-11-25T09:00:00.000Z",
    expiresAt: "2026-12-01T00:00:00.000Z",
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

function enforcementWith(recorder: FileEnforcementRecorder) {
  return createPermissionEnforcement(enforcementDependencies(recorder));
}

/** What `enforcementWith` gives the enforcement point. */
function enforcementDependencies(recorder: FileEnforcementRecorder) {
  return {
    now: () => new Date(AT),
    grantStore: { read: () => ({ usable: true, records: [TERMINAL_GRANT] }) },
    sessionState: () =>
      Object.freeze({
        kind: "signed_in",
        account: Object.freeze({
          deviceId: DEVICE_ID,
          userId: USER_ID,
          login: "octocat",
          displayName: "The Octocat",
          signInExpiresAt: "2026-12-25T10:00:00.000Z",
        }),
      }) as never,
    thisDevice: () => DEVICE_ID as never,
    recorder,
  };
}

test("through the enforcement point: a recorded shell start is allowed, and its record is on disk", () => {
  const { recorder, read } = setup();
  const decision = enforcementWith(recorder).check(
    HELD_RUN,
    SHELL_REQUEST,
    CALL_ID,
  );
  expect(decision.allowed).toBe(true);
  // The call's ID that the check got, right after the kind.
  expect(read(1)).toBe(`${START_LINE}\n`);
});

test("through the enforcement point: a shell start without a call ID of the dispatcher's form is denied with record_failed, and only the denial, without an ID, is on disk", () => {
  const missing: unknown[] = [
    undefined,
    "",
    CALL_ID.toUpperCase(),
    ` ${CALL_ID}`,
    RUN_ID,
    7,
    { toString: () => CALL_ID },
  ];
  for (const callId of missing) {
    const { recorder, read } = setup();
    expect(
      enforcementWith(recorder).check(
        HELD_RUN,
        SHELL_REQUEST,
        callId as string,
      ),
      String(callId),
    ).toEqual({ allowed: false, reason: "record_failed" });
    expect(read(1), String(callId)).toBe(`${RECORD_FAILED_LINE}\n`);
  }
  // A denial never holds the call's ID, also when the check got one.
  const { recorder, read } = setup();
  const denied = createPermissionEnforcement({
    ...enforcementDependencies(recorder),
    grantStore: { read: () => ({ usable: true, records: [] }) },
  });
  expect(denied.check(HELD_RUN, SHELL_REQUEST, CALL_ID)).toEqual({
    allowed: false,
    reason: "no_grant",
  });
  expect(read(1)).not.toContain("callId");
  expect(read(1)).not.toContain(CALL_ID);
});

test("through the enforcement point: every failure of the recorder denies the shell start with record_failed", () => {
  const failing: [string, Partial<RecorderFileSystem>][] = [
    [
      "full disk",
      {
        writeSync: () => {
          throw errno("ENOSPC");
        },
      },
    ],
    [
      "permission denied",
      {
        openSync: () => {
          throw errno("EACCES");
        },
      },
    ],
    [
      "no folder",
      {
        mkdirSync: () => {
          throw errno("ENOENT");
        },
      },
    ],
    [
      "no flush",
      {
        fsyncSync: () => {
          throw errno("EIO");
        },
      },
    ],
    ["cut short", { writeSync: () => 3 }],
  ];
  for (const [, overrides] of failing) {
    const spy = spyFileSystem(overrides);
    const { recorder } = setup({
      fileSystem: spy.fileSystem,
      platform: "win32",
    });
    expect(
      enforcementWith(recorder).check(HELD_RUN, SHELL_REQUEST, CALL_ID),
    ).toEqual({
      allowed: false,
      reason: "record_failed",
    });
  }
  // A too-small record bound, and a closed recorder.
  const tooLarge = setup({
    limits: { ...ENFORCEMENT_RECORD_LIMITS, maxRecordBytes: 50 },
  });
  expect(
    enforcementWith(tooLarge.recorder).check(HELD_RUN, SHELL_REQUEST, CALL_ID),
  ).toEqual({ allowed: false, reason: "record_failed" });
  const closed = setup();
  closed.recorder.close();
  expect(
    enforcementWith(closed.recorder).check(HELD_RUN, SHELL_REQUEST, CALL_ID),
  ).toEqual({ allowed: false, reason: "record_failed" });
});

test("through the enforcement point: a start written but not flushed leaves the start followed by the record_failed denial", () => {
  let failSync = true;
  const spy = spyFileSystem({
    fsyncSync: (fd) => {
      if (failSync) {
        failSync = false;
        throw errno("EIO");
      }
      nodeRecorderFileSystem.fsyncSync(fd);
    },
  });
  const { recorder, read } = setup({
    fileSystem: spy.fileSystem,
    platform: "win32",
  });
  expect(
    enforcementWith(recorder).check(HELD_RUN, SHELL_REQUEST, CALL_ID),
  ).toEqual({
    allowed: false,
    reason: "record_failed",
  });
  expect(read(1)).toBe(
    `${START_LINE}\n` +
      '{"version":2,"kind":"denied","reason":"record_failed",' +
      `"capability":"terminal.execute","runId":"${RUN_ID}","agentId":"${AGENT_ID}",` +
      `"repositoryId":"${REPOSITORY_ID}","providerConnectionId":null,"at":"${AT}"}\n`,
  );
});

const RECORD_FAILED_LINE =
  '{"version":2,"kind":"denied","reason":"record_failed",' +
  `"capability":"terminal.execute","runId":"${RUN_ID}","agentId":"${AGENT_ID}",` +
  `"repositoryId":"${REPOSITORY_ID}","providerConnectionId":null,"at":"${AT}"}`;

/**
 * Lets the platform "linux" run on any host: Windows cannot open a folder to
 * flush it, so the folder's descriptor is a stand-in.
 */
function folderFlushStub(): Partial<RecorderFileSystem> {
  return {
    openSync: (file, flags, mode) =>
      flags === "r" ? -1 : nodeRecorderFileSystem.openSync(file, flags, mode),
    fsyncSync: (fd) =>
      fd === -1 ? undefined : nodeRecorderFileSystem.fsyncSync(fd),
    closeSync: (fd) =>
      fd === -1 ? undefined : nodeRecorderFileSystem.closeSync(fd),
  };
}

/** The names of the record files that were opened, with their flags. */
function recordOpens(spy: ReturnType<typeof spyFileSystem>) {
  return spy
    .named("openSync")
    .filter((call) => String(call.args[0]).endsWith(".jsonl"))
    .map((call) => [path.basename(String(call.args[0])), call.args[1]]);
}

// Still in place.

test("a record folder deleted while the application runs is created again, and the next record is on disk, never in the deleted file", () => {
  const { recorder, folder, read, logs } = setup();
  recorder.record(START);
  rmSync(folder, { recursive: true, force: true });
  expect(recorder.record(START)).toBeUndefined();
  // Numbering starts at 1 again in the new folder.
  expect(read(1)).toBe(`${START_LINE}\n`);
  rmSync(folder, { recursive: true, force: true });
  expect(recorder.record(DENIAL)).toBeUndefined();
  expect(read(1)).toBe(`${DENIAL_LINE}\n`);
  expect(logs).toEqual([]);
});

test("a record file renamed and replaced while the application runs is left alone, and the next record goes to the file at the path", () => {
  const { recorder, folder, read, file, files } = setup();
  recorder.record(START);
  const moved = path.join(folder, "moved.jsonl");
  renameSync(file(1), moved);
  writeFileSync(file(1), "");
  expect(recorder.record(START)).toBeUndefined();
  expect(read(1)).toBe(`${START_LINE}\n`);
  expect(readFileSync(moved, "utf8")).toBe(`${START_LINE}\n`);

  // Renamed and not replaced: the file at the path is created again.
  renameSync(file(1), path.join(folder, "moved-again.jsonl"));
  expect(recorder.record(START)).toBeUndefined();
  expect(read(1)).toBe(`${START_LINE}\n`);
  expect(files()).toEqual([
    "enforcement-00000001.jsonl",
    "moved-again.jsonl",
    "moved.jsonl",
  ]);
});

test("an open file that is no longer linked is dropped and the path is opened again", () => {
  let unlinked: number | null = null;
  const spy = spyFileSystem({
    fstatSync: (fd) => {
      const stat = nodeRecorderFileSystem.fstatSync(fd);
      return fd === unlinked ? { ...stat, nlink: 0 } : stat;
    },
    closeSync: (fd) => {
      if (fd === unlinked) {
        unlinked = null;
      }
      nodeRecorderFileSystem.closeSync(fd);
    },
  });
  const { recorder, read } = setup({
    fileSystem: spy.fileSystem,
    platform: "win32",
  });
  recorder.record(START);
  unlinked = spy.named("writeSync")[0]?.args[0] as number;
  expect(recorder.record(START)).toBeUndefined();
  expect(unlinked).toBeNull();
  expect(recordOpens(spy)).toEqual([
    ["enforcement-00000001.jsonl", enforcementRecordFileFlags("win32", true)],
    ["enforcement-00000001.jsonl", enforcementRecordFileFlags("win32", false)],
  ]);
  expect(read(1)).toBe(`${START_LINE}\n${START_LINE}\n`);
});

test("an open file whose path names another file, or a link, is dropped; a path that keeps doing so starts the next file", () => {
  const changes: Partial<RecorderPathStat>[] = [
    { ino: 1n },
    { dev: 1n },
    { isSymbolicLink: true },
    { isFile: false },
  ];
  for (const change of changes) {
    let replaced = false;
    const spy = spyFileSystem({
      lstatSync: (target) => {
        const stat = nodeRecorderFileSystem.lstatSync(target);
        if (!replaced || !target.endsWith(enforcementRecordFileName(1))) {
          return stat;
        }
        return {
          ...stat,
          ...change,
          ...(change.ino === undefined ? {} : { ino: stat.ino + 1n }),
          ...(change.dev === undefined ? {} : { dev: stat.dev + 1n }),
        };
      },
    });
    const { recorder, read, files } = setup({
      fileSystem: spy.fileSystem,
      platform: "win32",
    });
    recorder.record(START);
    replaced = true;
    expect(recorder.record(START)).toBeUndefined();
    expect(read(1)).toBe(`${START_LINE}\n`);
    expect(read(2)).toBe(`${START_LINE}\n`);
    expect(files()).toHaveLength(2);
  }
});

test("a descriptor that is not a regular file is never written to: a newest one starts the next file, a new one fails with open_failed", () => {
  let notAFile: string | null = null;
  const descriptors = new Map<number, string>();
  const spy = spyFileSystem({
    openSync: (file, flags, mode) => {
      const fd = nodeRecorderFileSystem.openSync(file, flags, mode);
      descriptors.set(fd, path.basename(file));
      return fd;
    },
    fstatSync: (fd) => {
      const stat = nodeRecorderFileSystem.fstatSync(fd);
      return descriptors.get(fd) === notAFile
        ? { ...stat, isFile: false }
        : stat;
    },
  });
  const first = setup({ platform: "win32" });
  first.recorder.record(DENIAL);
  first.recorder.close();
  notAFile = enforcementRecordFileName(1);
  const second = setup({
    root: first.root,
    fileSystem: spy.fileSystem,
    platform: "win32",
  });
  expect(second.recorder.record(START)).toBeUndefined();
  expect(second.read(1)).toBe(`${DENIAL_LINE}\n`);
  expect(second.read(2)).toBe(`${START_LINE}\n`);
  second.recorder.close();

  // A new file that is not in place right after it was created.
  notAFile = enforcementRecordFileName(1);
  const fresh = setup({ fileSystem: spy.fileSystem, platform: "win32" });
  expect(failureOf(() => fresh.recorder.record(START))).toBe("open_failed");
  expect(fresh.read(1)).toBe("");
});

test("a record folder deleted between the check and the flush of a shell start fails the record, and the shell start is denied", () => {
  /** A recorder whose next flush deletes its folder first. */
  function deletingOnFlush() {
    const state = { deleteOnFlush: false, folder: "" };
    const spy = spyFileSystem({
      fsyncSync: (fd) => {
        if (state.deleteOnFlush) {
          state.deleteOnFlush = false;
          rmSync(state.folder, { recursive: true, force: true });
        }
        nodeRecorderFileSystem.fsyncSync(fd);
      },
    });
    const run = setup({ fileSystem: spy.fileSystem, platform: "win32" });
    state.folder = run.folder;
    return { run, state };
  }

  const direct = deletingOnFlush();
  direct.run.recorder.record(DENIAL);
  direct.state.deleteOnFlush = true;
  expect(failureOf(() => direct.run.recorder.record(START))).toBe(
    "write_failed",
  );

  // Through the enforcement point: denied, and the denial is on disk in the
  // folder created again.
  const checked = deletingOnFlush();
  checked.state.deleteOnFlush = true;
  expect(
    enforcementWith(checked.run.recorder).check(
      HELD_RUN,
      SHELL_REQUEST,
      CALL_ID,
    ),
  ).toEqual({ allowed: false, reason: "record_failed" });
  expect(checked.run.read(1)).toBe(`${RECORD_FAILED_LINE}\n`);
});

// Links, and files that cannot be appended to.

test("the file flags: read and append, O_NOFOLLOW on macOS and Linux, and O_CREAT with O_EXCL for a new file only", () => {
  const { O_APPEND, O_RDWR, O_CREAT, O_EXCL } = constants;
  const noFollow = constants.O_NOFOLLOW ?? 0;
  if (process.platform !== "win32") {
    expect(noFollow).toBeGreaterThan(0);
  }
  expect(enforcementRecordFileFlags("win32", true)).toBe(
    O_APPEND | O_RDWR | O_CREAT | O_EXCL,
  );
  expect(enforcementRecordFileFlags("win32", false)).toBe(O_APPEND | O_RDWR);
  for (const platform of ["linux", "darwin"] as const) {
    expect(enforcementRecordFileFlags(platform, true)).toBe(
      O_APPEND | O_RDWR | noFollow | O_CREAT | O_EXCL,
    );
    expect(enforcementRecordFileFlags(platform, false)).toBe(
      O_APPEND | O_RDWR | noFollow,
    );
  }
});

test("a record folder that is a link or not a folder fails the record with folder_unavailable and opens nothing", () => {
  for (const kind of [
    { isSymbolicLink: true, isDirectory: false },
    { isSymbolicLink: false, isDirectory: false },
    { isSymbolicLink: true, isDirectory: true },
  ]) {
    const spy = spyFileSystem({
      lstatSync: (target) => ({
        ...nodeRecorderFileSystem.lstatSync(target),
        ...kind,
      }),
    });
    const { recorder } = setup({ fileSystem: spy.fileSystem });
    expect(failureOf(() => recorder.record(START))).toBe("folder_unavailable");
    expect(spy.named("openSync")).toEqual([]);
  }
});

test.skipIf(process.platform === "win32")(
  "on macOS and Linux a linked record folder is refused and a linked record file is never followed",
  () => {
    const root = dataFolder();
    const elsewhere = dataFolder();
    symlinkSync(elsewhere, path.join(root, ENFORCEMENT_RECORD_FOLDER), "dir");
    const linked = setup({ root });
    expect(failureOf(() => linked.recorder.record(START))).toBe(
      "folder_unavailable",
    );
    expect(readdirSync(elsewhere)).toEqual([]);

    const first = setup();
    first.recorder.record(DENIAL);
    first.recorder.close();
    const target = path.join(dataFolder(), "target.jsonl");
    writeFileSync(target, "");
    rmSync(first.file(1));
    symlinkSync(target, first.file(1));
    const second = setup({ root: first.root });
    expect(second.recorder.record(START)).toBeUndefined();
    expect(readFileSync(target, "utf8")).toBe("");
    expect(second.read(2)).toBe(`${START_LINE}\n`);
  },
);

test("a newest record file that is a folder is left alone and the next file is started", () => {
  const { recorder, folder, read, files } = setup();
  mkdirSync(path.join(folder, enforcementRecordFileName(1)), {
    recursive: true,
  });
  expect(recorder.record(START)).toBeUndefined();
  expect(files()).toEqual([
    "enforcement-00000001.jsonl",
    "enforcement-00000002.jsonl",
  ]);
  expect(read(2)).toBe(`${START_LINE}\n`);
});

test("a newest record file that can never be opened starts the next file; one that may open later fails with open_failed", () => {
  const reopen = enforcementRecordFileFlags(process.platform, false);
  for (const code of ["EACCES", "EPERM", "EISDIR", "ELOOP", "EMLINK"]) {
    const first = setup();
    first.recorder.record(DENIAL);
    first.recorder.close();
    const spy = spyFileSystem({
      openSync: (file, flags, mode) => {
        if (flags === reopen) {
          throw errno(code);
        }
        return nodeRecorderFileSystem.openSync(file, flags, mode);
      },
    });
    const second = setup({ root: first.root, fileSystem: spy.fileSystem });
    expect(second.recorder.record(START)).toBeUndefined();
    expect(second.read(1)).toBe(`${DENIAL_LINE}\n`);
    expect(second.read(2)).toBe(`${START_LINE}\n`);
  }
  for (const code of ["EMFILE", "EBUSY", "EIO"]) {
    const first = setup();
    first.recorder.record(DENIAL);
    first.recorder.close();
    const spy = spyFileSystem({
      openSync: (file, flags, mode) => {
        if (flags === reopen) {
          throw errno(code);
        }
        return nodeRecorderFileSystem.openSync(file, flags, mode);
      },
    });
    const second = setup({ root: first.root, fileSystem: spy.fileSystem });
    expect(failureOf(() => second.recorder.record(START))).toBe("open_failed");
    expect(second.files()).toEqual(["enforcement-00000001.jsonl"]);
  }
});

test("a newest record file of another owner, which cannot be restricted, starts the next file on macOS and Linux", () => {
  const first = setup({ platform: "win32" });
  first.recorder.record(DENIAL);
  first.recorder.close();
  let restricted = 0;
  const spy = spyFileSystem({
    ...folderFlushStub(),
    fchmodSync: () => {
      restricted += 1;
      if (restricted === 1) {
        throw errno("EPERM");
      }
    },
  });
  const second = setup({
    root: first.root,
    fileSystem: spy.fileSystem,
    platform: "linux",
  });
  expect(second.recorder.record(START)).toBeUndefined();
  expect(second.read(2)).toBe(`${START_LINE}\n`);
});

test("a record file that vanished after the folder was listed is created anew, and on macOS and Linux its folder entry is flushed", () => {
  const first = setup();
  first.recorder.record(DENIAL);
  first.recorder.close();
  const spy = spyFileSystem({
    ...folderFlushStub(),
    fchmodSync: () => undefined,
    readdirSync: (folder) => [
      ...nodeRecorderFileSystem.readdirSync(folder),
      enforcementRecordFileName(3),
    ],
  });
  const second = setup({
    root: first.root,
    fileSystem: spy.fileSystem,
    platform: "linux",
  });
  expect(second.recorder.record(START)).toBeUndefined();
  expect(recordOpens(spy)).toEqual([
    ["enforcement-00000003.jsonl", enforcementRecordFileFlags("linux", false)],
    ["enforcement-00000004.jsonl", enforcementRecordFileFlags("linux", true)],
  ]);
  const order = spy.calls.map((call) =>
    call.name === "openSync" ? call.args[1] : call.name,
  );
  const created = order.indexOf(enforcementRecordFileFlags("linux", true));
  expect(order.slice(created)).toContain("r");
  expect(second.read(4)).toBe(`${START_LINE}\n`);
});

test("moving on to the next file is bounded: at most one new file per record, and only the newest files are kept", () => {
  const reopen = enforcementRecordFileFlags(process.platform, false);
  const spy = spyFileSystem({
    openSync: (file, flags, mode) => {
      if (flags === reopen) {
        throw errno("EACCES");
      }
      return nodeRecorderFileSystem.openSync(file, flags, mode);
    },
    writeSync: () => {
      throw errno("ENOSPC");
    },
  });
  const { recorder, files } = setup({
    fileSystem: spy.fileSystem,
    limits: SMALL_LIMITS,
  });
  for (let index = 1; index <= 8; index += 1) {
    expect(failureOf(() => recorder.record(START))).toBe("write_failed");
    expect(
      spy
        .named("openSync")
        .filter((call) => call.args[1] !== reopen && call.args[1] !== "r"),
    ).toHaveLength(index);
    expect(files().length).toBeLessThanOrEqual(SMALL_LIMITS.maxFiles);
  }
});

test("a new file that cannot be restricted or whose folder cannot be flushed is deleted, so repeated failures leave no files", () => {
  const cases: [string, Partial<RecorderFileSystem>][] = [
    [
      "restrict",
      {
        fchmodSync: () => {
          throw errno("EPERM");
        },
      },
    ],
    [
      "folder flush",
      {
        fchmodSync: () => undefined,
        fsyncSync: (fd) => {
          if (fd === -1) {
            throw errno("EIO");
          }
          nodeRecorderFileSystem.fsyncSync(fd);
        },
      },
    ],
  ];
  for (const [, overrides] of cases) {
    const spy = spyFileSystem({ ...folderFlushStub(), ...overrides });
    const { recorder, folder } = setup({
      fileSystem: spy.fileSystem,
      platform: "linux",
    });
    for (let index = 0; index < 20; index += 1) {
      expect(ENFORCEMENT_RECORD_FAILURES).toContain(
        failureOf(() => recorder.record(START)),
      );
    }
    expect(readdirSync(folder)).toEqual([]);
  }
});

test("an empty newest file that cannot be restricted or deleted is never moved past: one file at most, however many records fail", () => {
  const create = enforcementRecordFileFlags("linux", true);
  const spy = spyFileSystem({
    ...folderFlushStub(),
    fchmodSync: () => {
      throw errno("EPERM");
    },
    unlinkSync: () => {
      throw errno("EPERM");
    },
  });
  const { recorder, files } = setup({
    fileSystem: spy.fileSystem,
    platform: "linux",
  });
  for (let index = 0; index < 20; index += 1) {
    expect(failureOf(() => recorder.record(START))).toBe("open_failed");
  }
  expect(files()).toEqual(["enforcement-00000001.jsonl"]);
  expect(
    spy.named("openSync").filter((call) => call.args[1] === create),
  ).toHaveLength(1);
});

test("an empty newest file that is not in place is never moved past: one file at most, however many records fail", () => {
  const create = enforcementRecordFileFlags(process.platform, true);
  const spy = spyFileSystem({
    lstatSync: (target) => {
      const stat = nodeRecorderFileSystem.lstatSync(target);
      return target.endsWith(".jsonl") ? { ...stat, ino: stat.ino + 1n } : stat;
    },
  });
  const { recorder, files } = setup({ fileSystem: spy.fileSystem });
  for (let index = 0; index < 20; index += 1) {
    expect(failureOf(() => recorder.record(START))).toBe("open_failed");
  }
  expect(files()).toEqual(["enforcement-00000001.jsonl"]);
  expect(
    spy.named("openSync").filter((call) => call.args[1] === create),
  ).toHaveLength(1);
});

test("a newest file whose descriptor cannot be read is never moved past", () => {
  const first = setup({ platform: "win32" });
  first.recorder.record(DENIAL);
  first.recorder.close();
  const unreadable = new Set<number>();
  const spy = spyFileSystem({
    openSync: (file, flags, mode) => {
      const fd = nodeRecorderFileSystem.openSync(file, flags, mode);
      if (path.basename(file) === enforcementRecordFileName(1)) {
        unreadable.add(fd);
      } else {
        unreadable.delete(fd);
      }
      return fd;
    },
    fstatSync: (fd) => {
      if (unreadable.has(fd)) {
        throw errno("EIO");
      }
      return nodeRecorderFileSystem.fstatSync(fd);
    },
  });
  const second = setup({
    root: first.root,
    fileSystem: spy.fileSystem,
    platform: "win32",
  });
  expect(failureOf(() => second.recorder.record(START))).toBe("open_failed");
  expect(second.files()).toEqual(["enforcement-00000001.jsonl"]);
});

test("a new file that fails is not deleted when its name no longer names it at the delete", () => {
  let swapped = false;
  const spy = spyFileSystem({
    ...folderFlushStub(),
    fchmodSync: () => {
      // Another file takes the name while the new one is restricted.
      swapped = true;
      throw errno("EPERM");
    },
    lstatSync: (target) => {
      const stat = nodeRecorderFileSystem.lstatSync(target);
      return swapped && target.endsWith(".jsonl")
        ? { ...stat, ino: stat.ino + 1n }
        : stat;
    },
  });
  const { recorder, files } = setup({
    fileSystem: spy.fileSystem,
    platform: "linux",
  });
  expect(failureOf(() => recorder.record(START))).toBe("open_failed");
  expect(spy.named("unlinkSync")).toEqual([]);
  expect(files()).toEqual(["enforcement-00000001.jsonl"]);
});

test("record file names have exactly 8 digits; other names are left alone, and no file beyond the highest number is created", () => {
  const { recorder, folder, files, read } = setup();
  mkdirSync(folder, { recursive: true });
  for (const name of [
    "enforcement-000000009.jsonl",
    "enforcement-0000009.jsonl",
    "enforcement-00000009.jsonl.bak",
  ]) {
    writeFileSync(path.join(folder, name), "kept\n");
  }
  expect(recorder.record(START)).toBeUndefined();
  expect(read(1)).toBe(`${START_LINE}\n`);
  expect(files()).toEqual(
    [
      "enforcement-0000009.jsonl",
      "enforcement-00000001.jsonl",
      "enforcement-000000009.jsonl",
      "enforcement-00000009.jsonl.bak",
    ].sort(),
  );
  recorder.close();

  // The highest number, torn: no next file.
  const last = setup();
  mkdirSync(last.folder, { recursive: true });
  writeFileSync(
    last.file(ENFORCEMENT_RECORD_MAX_SEQUENCE),
    `${DENIAL_LINE}\n{"ver`,
  );
  expect(failureOf(() => last.recorder.record(START))).toBe("open_failed");
  expect(last.files()).toEqual(["enforcement-99999999.jsonl"]);
});

test.skipIf(process.platform === "win32")(
  "on macOS and Linux a record folder that already exists is set to its owner only",
  () => {
    const { recorder, folder } = setup();
    mkdirSync(folder, { mode: 0o755 });
    chmodSync(folder, 0o755);
    recorder.record(START);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
  },
);

// Waiting after failures.

test("after two failures in a row a denial waits and fails at once with the last code, but a shell start always tries", () => {
  let time = 1000;
  let broken = true;
  const spy = spyFileSystem({
    mkdirSync: (folder, options) => {
      if (broken) {
        throw errno("EACCES");
      }
      return nodeRecorderFileSystem.mkdirSync(folder, options);
    },
  });
  const { recorder, logs, read } = setup({
    fileSystem: spy.fileSystem,
    now: () => time,
  });
  const attempts = () => spy.named("mkdirSync").length;
  expect(failureOf(() => recorder.record(DENIAL))).toBe("folder_unavailable");
  expect(failureOf(() => recorder.record(DENIAL))).toBe("folder_unavailable");
  expect(attempts()).toBe(2);
  time += ENFORCEMENT_RECORD_RETRY_MS - 1;
  expect(failureOf(() => recorder.record(DENIAL))).toBe("folder_unavailable");
  expect(attempts()).toBe(2);
  // A shell start tries, and starts the wait again.
  expect(failureOf(() => recorder.record(START))).toBe("folder_unavailable");
  expect(attempts()).toBe(3);
  time += ENFORCEMENT_RECORD_RETRY_MS - 1;
  expect(failureOf(() => recorder.record(DENIAL))).toBe("folder_unavailable");
  expect(attempts()).toBe(3);
  // An invalid record changes nothing.
  expect(
    failureOf(() => recorder.record({ ...DENIAL, extra: 1 } as never)),
  ).toBe("record_invalid");
  time += 1;
  expect(failureOf(() => recorder.record(DENIAL))).toBe("folder_unavailable");
  expect(attempts()).toBe(4);
  broken = false;
  time += ENFORCEMENT_RECORD_RETRY_MS;
  expect(recorder.record(DENIAL)).toBeUndefined();
  expect(read(1)).toBe(`${DENIAL_LINE}\n`);
  expect(logs).toEqual([
    recordFailureMessage("folder_unavailable"),
    recordFailureMessage("record_invalid"),
    recordFailureMessage("folder_unavailable"),
    RECORDS_WRITTEN_AGAIN_MESSAGE,
  ]);
});

test("a clock that throws or gives NaN means no wait, at the failure or at the check", () => {
  // Working at each failure, and failing at each check. Calls 1 and 2 are
  // the failures of the first two denials, which are not checked; from
  // then on, each denial reads the clock at its check (odd calls) and at
  // its failure (even calls).
  let calls = 0;
  const failingAtChecks = (): number => {
    calls += 1;
    if (calls >= 3 && calls % 2 === 1) {
      throw new Error("no clock");
    }
    return 1000;
  };
  for (const now of [
    () => {
      throw new Error("no clock");
    },
    () => Number.NaN,
    failingAtChecks,
  ]) {
    const spy = spyFileSystem({
      mkdirSync: () => {
        throw errno("EACCES");
      },
    });
    const { recorder } = setup({ fileSystem: spy.fileSystem, now });
    for (let index = 0; index < 4; index += 1) {
      expect(failureOf(() => recorder.record(DENIAL))).toBe(
        "folder_unavailable",
      );
    }
    expect(spy.named("mkdirSync")).toHaveLength(4);
  }
});

// Exact bounds.

test("a line of exactly maxRecordBytes is written; one byte more is too large", () => {
  const bytes = Buffer.byteLength(`${START_LINE}\n`, "utf8");
  const exact = setup({
    limits: { ...ENFORCEMENT_RECORD_LIMITS, maxRecordBytes: bytes },
  });
  expect(exact.recorder.record(START)).toBeUndefined();
  expect(exact.read(1)).toBe(`${START_LINE}\n`);
  const smaller = setup({
    limits: { ...ENFORCEMENT_RECORD_LIMITS, maxRecordBytes: bytes - 1 },
  });
  expect(failureOf(() => smaller.recorder.record(START))).toBe(
    "record_too_large",
  );
});

test("a file may reach exactly maxFileBytes, and a file of exactly maxFileBytes is not appended to again", () => {
  const limits: EnforcementRecordLimits = Object.freeze({
    maxFileBytes: (DENIAL_LINE.length + 1) * 2,
    maxFiles: 3,
    maxActionFileBytes: (DENIAL_LINE.length + 1) * 2,
    maxActionFiles: 3,
    maxRecordBytes: 1024,
  });
  const first = setup({ limits });
  first.recorder.record(DENIAL);
  first.recorder.record(DENIAL);
  expect(first.files()).toEqual(["enforcement-00000001.jsonl"]);
  expect(statSync(first.file(1)).size).toBe(limits.maxFileBytes);
  first.recorder.close();

  // The full file is left at once: neither read nor flushed for a rotation.
  const spy = spyFileSystem();
  const second = setup({
    root: first.root,
    limits,
    fileSystem: spy.fileSystem,
    platform: "win32",
  });
  second.recorder.record(DENIAL);
  expect(second.read(1)).toBe(`${DENIAL_LINE}\n${DENIAL_LINE}\n`);
  expect(second.read(2)).toBe(`${DENIAL_LINE}\n`);
  expect(spy.named("readSync")).toEqual([]);
  expect(spy.named("fsyncSync")).toEqual([]);
});

// Dropping a file.

test("a file dropped after a failure is flushed before it is closed, ignoring an error", () => {
  let cut = false;
  const spy = spyFileSystem({
    writeSync: (fd, buffer, offset, length) =>
      nodeRecorderFileSystem.writeSync(
        fd,
        buffer,
        offset,
        cut ? length - 5 : length,
      ),
  });
  const { recorder } = setup({ fileSystem: spy.fileSystem, platform: "win32" });
  recorder.record(DENIAL);
  expect(spy.named("fsyncSync")).toHaveLength(0);
  cut = true;
  expect(failureOf(() => recorder.record(DENIAL))).toBe("write_failed");
  const fd = spy.named("writeSync")[0]?.args[0];
  expect(spy.named("fsyncSync").map((call) => call.args[0])).toEqual([fd]);
  const order = spy.calls.map((call) => call.name);
  expect(order.lastIndexOf("fsyncSync")).toBeLessThan(
    order.lastIndexOf("closeSync"),
  );
});

// The walk of a run's context (#366): a new kind of version 1 in the series
// of the tool calls.

const WALK: ContextWalkRecord = Object.freeze({
  kind: "context_walk",
  result: "ok",
  files: 412,
  folders: 37,
  truncated: true,
  runId: RUN_ID,
  agentId: AGENT_ID,
  repositoryId: REPOSITORY_ID,
  providerConnectionId: PROVIDER_CONNECTION_ID,
  at: AT,
}) as ContextWalkRecord;

const WALK_LINE =
  '{"version":2,"kind":"context_walk","result":"ok","files":412,' +
  '"folders":37,"truncated":true,' +
  `"runId":"${RUN_ID}","agentId":"${AGENT_ID}","repositoryId":"${REPOSITORY_ID}",` +
  `"providerConnectionId":"${PROVIDER_CONNECTION_ID}","at":"${AT}"}`;

/** A walk without a list: no counts and no flag. */
const UNLISTED_WALK: ContextWalkRecord = Object.freeze({
  ...WALK,
  result: "timed_out",
  files: null,
  folders: null,
  truncated: null,
  providerConnectionId: null,
}) as ContextWalkRecord;

const UNLISTED_WALK_LINE =
  '{"version":2,"kind":"context_walk","result":"timed_out","files":null,' +
  '"folders":null,"truncated":null,' +
  `"runId":"${RUN_ID}","agentId":"${AGENT_ID}","repositoryId":"${REPOSITORY_ID}",` +
  `"providerConnectionId":null,"at":"${AT}"}`;

test("a walk of a run's context is one line of version 2, with its fields in a fixed order, in the series of the tool calls", () => {
  const { recorder, readTools, files } = setup();
  expect(recorder.record(WALK)).toBeUndefined();
  expect(recorder.record(UNLISTED_WALK)).toBeUndefined();
  expect(recorder.record(TOOL_CALL)).toBeUndefined();
  expect(readTools(1)).toBe(
    `${WALK_LINE}\n${UNLISTED_WALK_LINE}\n${TOOL_CALL_LINE}\n`,
  );
  // No file of the denials and shell starts is started.
  expect(files()).toEqual(["enforcement-tool-calls-00000001.jsonl"]);
  // The fields are written in their fixed order, whatever the order given.
  const reordered = Object.fromEntries(Object.entries(WALK).reverse());
  expect(enforcementRecordLine(reordered)?.line).toBe(WALK_LINE);
  expect(enforcementRecordLine(WALK)?.kind).toBe("context_walk");
  // Every result code is taken, each without a list but `ok`.
  expect(CONTEXT_WALK_RECORD_RESULTS).toEqual([
    "ok",
    "aborted",
    "repository_unavailable",
    "timed_out",
    "list_failed",
    "list_refused",
  ]);
  for (const result of CONTEXT_WALK_RECORD_RESULTS) {
    const entry = result === "ok" ? WALK : { ...UNLISTED_WALK, result };
    expect(recorder.record(entry as ContextWalkRecord), result).toBeUndefined();
  }
});

test("a walk outside its record type is refused, and nothing is written: a name, a path, content, an unknown result, a count out of its bound, or counts that do not fit the result", () => {
  const spy = spyFileSystem();
  const { recorder } = setup({ fileSystem: spy.fileSystem });
  const refused: unknown[] = [
    // A name or a path, under any field.
    { ...WALK, path: "src" },
    { ...WALK, folder: "/home/person/repository" },
    { ...WALK, names: ["README.md"] },
    { ...WALK, content: "export const a = 1;" },
    { ...WALK, files: ["README.md", "src/a.ts"] },
    { ...WALK, folders: ["src"] },
    { ...WALK, repositoryId: "/home/person/repository" },
    // Result codes outside the closed list.
    { ...UNLISTED_WALK, result: "denied" },
    { ...UNLISTED_WALK, result: "no_repository" },
    { ...UNLISTED_WALK, result: "record_failed" },
    { ...UNLISTED_WALK, result: "made_up" },
    // Files outside an integer from 0 to 1,000, folders outside one from 1
    // to 1,000: a list read at least the repository's folder.
    { ...WALK, files: -1 },
    { ...WALK, files: 1_001 },
    { ...WALK, files: 1.5 },
    { ...WALK, files: Number.NaN },
    { ...WALK, files: Number.POSITIVE_INFINITY },
    { ...WALK, files: "412" },
    { ...WALK, folders: 0 },
    { ...WALK, files: 0, folders: 0 },
    { ...WALK, folders: -1 },
    { ...WALK, folders: 1_001 },
    { ...WALK, folders: 0.5 },
    { ...WALK, folders: "37" },
    { ...WALK, truncated: "yes" },
    { ...WALK, truncated: 1 },
    // `ok` with no list, and a result without a list with one.
    { ...WALK, files: null },
    { ...WALK, folders: null },
    { ...WALK, truncated: null },
    { ...UNLISTED_WALK, files: 0 },
    { ...UNLISTED_WALK, folders: 1 },
    { ...UNLISTED_WALK, truncated: false },
    // The IDs and the time are required.
    { ...WALK, runId: null },
    { ...WALK, agentId: null },
    { ...WALK, repositoryId: null },
    { ...WALK, at: null },
    { ...WALK, at: "yesterday" },
    { ...WALK, kind: "walk" },
    Object.fromEntries(Object.entries(WALK).filter(([key]) => key !== "files")),
    Object.fromEntries(
      Object.entries(WALK).filter(([key]) => key !== "truncated"),
    ),
  ];
  for (const entry of refused) {
    expect(
      failureOf(() => recorder.record(entry as EnforcementRecord)),
      JSON.stringify(entry),
    ).toBe("record_invalid");
  }
  expect(spy.calls).toEqual([]);
  // The bounds themselves are taken.
  for (const [files, folders] of [
    [0, 1],
    [1_000, 1_000],
  ] as const) {
    expect(
      recorder.record({ ...WALK, files, folders } as ContextWalkRecord),
      `${String(files)}/${String(folders)}`,
    ).toBeUndefined();
  }
});

test("the lines of the earlier kinds stay byte for byte as they were, and still read, once walks are recorded", () => {
  // A file of each series, as the build before walks wrote them.
  const first = setup();
  first.recorder.record(DENIAL);
  first.recorder.record(START);
  first.recorder.record(MALFORMED_DENIAL);
  first.recorder.record(TOOL_CALL);
  first.recorder.close();
  const records = first.read(1);
  const toolCalls = first.readTools(1);
  expect(toolCalls).toBe(`${TOOL_CALL_LINE}\n`);

  // This build appends a walk after the tool call and a denial after the
  // earlier lines, which are unchanged.
  const second = setup({ root: first.root });
  second.recorder.record(WALK);
  second.recorder.record(DENIAL);
  second.recorder.record(TOOL_CALL);
  expect(second.read(1)).toBe(`${records}${DENIAL_LINE}\n`);
  expect(second.readTools(1)).toBe(
    `${toolCalls}${WALK_LINE}\n${TOOL_CALL_LINE}\n`,
  );
  // The earlier kinds still write exactly their lines of before.
  expect(enforcementRecordLine(DENIAL)?.line).toBe(DENIAL_LINE);
  expect(enforcementRecordLine(START)?.line).toBe(START_LINE);
  expect(enforcementRecordLine(TOOL_CALL)?.line).toBe(TOOL_CALL_LINE);

  // Every line reads back as exactly the same line.
  const lines = [
    ...second.read(1).trimEnd().split("\n"),
    ...second.readTools(1).trimEnd().split("\n"),
  ];
  expect(
    lines.map((line) => (JSON.parse(line) as { kind: string }).kind),
  ).toEqual([
    "denied",
    "shell_start_allowed",
    "denied",
    "denied",
    "tool_call_allowed",
    "context_walk",
    "tool_call_allowed",
  ]);
  for (const line of lines) {
    const { version, ...entry } = JSON.parse(line) as Record<string, unknown>;
    expect(version).toBe(ENFORCEMENT_RECORD_FORMAT_VERSION);
    expect(enforcementRecordLine(entry)?.line).toBe(line);
  }
});

test("flooding the tool calls' series with walks never deletes or changes a file of the denials and shell starts; walks rotate with the tool calls", () => {
  const { recorder, read, readTools, files } = setup({
    limits: SERIES_LIMITS,
  });
  recorder.record(DENIAL);
  recorder.record(START);
  recorder.record(MALFORMED_DENIAL);
  const first = read(1);
  const second = read(2);
  for (let index = 0; index < 50; index += 1) {
    expect(recorder.record(WALK)).toBeUndefined();
  }
  expect(files()).toEqual([
    "enforcement-00000001.jsonl",
    "enforcement-00000002.jsonl",
    "enforcement-tool-calls-00000049.jsonl",
    "enforcement-tool-calls-00000050.jsonl",
  ]);
  expect(read(1)).toBe(first);
  expect(read(2)).toBe(second);
  expect(readTools(50)).toBe(`${WALK_LINE}\n`);
  // A tool call goes on in the same series, after the walks.
  recorder.record(TOOL_CALL);
  expect(files().at(-1)).toBe("enforcement-tool-calls-00000051.jsonl");
  expect(readTools(51)).toBe(`${TOOL_CALL_LINE}\n`);
});

test("a walk is flushed as a tool call is: at the next shell start, not on its own", () => {
  const spy = spyFileSystem();
  const { recorder, readTools } = setup({
    fileSystem: spy.fileSystem,
    platform: "win32",
  });
  recorder.record(WALK);
  expect(spy.named("fsyncSync")).toHaveLength(0);
  recorder.record(START);
  expect(spy.named("fsyncSync")).toHaveLength(2);
  expect(readTools(1)).toBe(`${WALK_LINE}\n`);
});

test("after two failures of the tool calls' series a walk waits as a tool call does, and failing walks never make a denial wait", () => {
  let time = 1000;
  let failToolCalls = true;
  const spy = spyFileSystem({
    openSync: (file, flags, mode) => {
      if (
        failToolCalls &&
        path.basename(file).startsWith("enforcement-tool-calls-")
      ) {
        throw errno("EMFILE");
      }
      return nodeRecorderFileSystem.openSync(file, flags, mode);
    },
  });
  const { recorder, read, readTools } = setup({
    fileSystem: spy.fileSystem,
    now: () => time,
    platform: "win32",
  });
  const toolCallOpens = () =>
    spy
      .named("openSync")
      .filter((call) =>
        path.basename(String(call.args[0])).startsWith("enforcement-tool-"),
      ).length;
  expect(failureOf(() => recorder.record(WALK))).toBe("open_failed");
  expect(failureOf(() => recorder.record(TOOL_CALL))).toBe("open_failed");
  expect(toolCallOpens()).toBe(2);
  // Within the wait, a walk fails at once, and a denial still writes.
  expect(failureOf(() => recorder.record(WALK))).toBe("open_failed");
  expect(toolCallOpens()).toBe(2);
  expect(recorder.record(DENIAL)).toBeUndefined();
  expect(read(1)).toBe(`${DENIAL_LINE}\n`);
  failToolCalls = false;
  time += ENFORCEMENT_RECORD_RETRY_MS;
  expect(recorder.record(WALK)).toBeUndefined();
  expect(readTools(1)).toBe(`${WALK_LINE}\n`);
});

// An action about to happen (#36, #37, Project Manager decision of
// 2026-12-07): a kind added under version 1, flushed to disk before the
// action runs, in a file series of its own (Project Manager decision of
// 2026-12-14), whose field `subjectEscaped` raised the version to 2
// (Project Manager decision of 2026-12-23).

const PATH_ACTION: ToolActionRecord = Object.freeze({
  kind: "tool_action_started",
  callId: CALL_ID,
  tool: "write_file",
  capability: "repo.write",
  subjectKind: "path",
  subject: "src/a.ts",
  subjectTruncated: false,
  subjectEscaped: false,
  runId: RUN_ID,
  agentId: AGENT_ID,
  repositoryId: REPOSITORY_ID,
  providerConnectionId: PROVIDER_CONNECTION_ID,
  at: AT,
}) as ToolActionRecord;

const PATH_ACTION_LINE =
  `{"version":2,"kind":"tool_action_started","callId":"${CALL_ID}","tool":"write_file",` +
  '"capability":"repo.write","subjectKind":"path","subject":"src/a.ts",' +
  '"subjectTruncated":false,"subjectEscaped":false,' +
  `"runId":"${RUN_ID}","agentId":"${AGENT_ID}","repositoryId":"${REPOSITORY_ID}",` +
  `"providerConnectionId":"${PROVIDER_CONNECTION_ID}","at":"${AT}"}`;

const COMMAND_ACTION: ToolActionRecord = Object.freeze({
  ...PATH_ACTION,
  tool: "run_command",
  capability: "terminal.execute",
  subjectKind: "command",
  subject: "npm run check",
  providerConnectionId: null,
}) as ToolActionRecord;

const COMMAND_ACTION_LINE =
  `{"version":2,"kind":"tool_action_started","callId":"${CALL_ID}","tool":"run_command",` +
  '"capability":"terminal.execute","subjectKind":"command",' +
  '"subject":"npm run check","subjectTruncated":false,"subjectEscaped":false,' +
  `"runId":"${RUN_ID}","agentId":"${AGENT_ID}","repositoryId":"${REPOSITORY_ID}",` +
  `"providerConnectionId":null,"at":"${AT}"}`;

/** A push about to happen, with its remote and its ref (#36, 2026-12-23). */
const PUSH_ACTION: ToolActionRecord = Object.freeze({
  ...PATH_ACTION,
  tool: "git_push",
  capability: "git.push",
  subject: ".",
  destination: Object.freeze({ remote: "origin", ref: "refs/heads/main" }),
}) as ToolActionRecord;

const PUSH_ACTION_LINE =
  `{"version":2,"kind":"tool_action_started","callId":"${CALL_ID}","tool":"git_push",` +
  '"capability":"git.push","subjectKind":"path","subject":".",' +
  '"subjectTruncated":false,"subjectEscaped":false,' +
  '"destination":{"remote":"origin","ref":"refs/heads/main"},' +
  `"runId":"${RUN_ID}","agentId":"${AGENT_ID}","repositoryId":"${REPOSITORY_ID}",` +
  `"providerConnectionId":"${PROVIDER_CONNECTION_ID}","at":"${AT}"}`;

test("an action about to happen is one line of version 2, with its fields in a fixed order, in a file series of its own", () => {
  const { recorder, readActions, files } = setup();
  expect(recorder.record(PATH_ACTION)).toBeUndefined();
  expect(recorder.record(COMMAND_ACTION)).toBeUndefined();
  const unnamed = Object.freeze({
    ...PATH_ACTION,
    subject: null,
  }) as ToolActionRecord;
  expect(recorder.record(unnamed)).toBeUndefined();
  expect(readActions(1)).toBe(
    `${PATH_ACTION_LINE}\n${COMMAND_ACTION_LINE}\n` +
      `{"version":2,"kind":"tool_action_started","callId":"${CALL_ID}","tool":"write_file",` +
      '"capability":"repo.write","subjectKind":"path","subject":null,' +
      '"subjectTruncated":false,"subjectEscaped":false,' +
      `"runId":"${RUN_ID}","agentId":"${AGENT_ID}","repositoryId":"${REPOSITORY_ID}",` +
      `"providerConnectionId":"${PROVIDER_CONNECTION_ID}","at":"${AT}"}\n`,
  );
  // No file of the denials and shell starts or of the tool calls is started.
  expect(files()).toEqual(["enforcement-actions-00000001.jsonl"]);
  expect(enforcementActionFileName(1)).toBe(
    "enforcement-actions-00000001.jsonl",
  );
  expect(enforcementActionFileName(ENFORCEMENT_RECORD_MAX_SEQUENCE)).toBe(
    "enforcement-actions-99999999.jsonl",
  );
  // The fields are written in their fixed order, whatever the order given.
  const reordered = Object.fromEntries(
    Object.entries(COMMAND_ACTION).reverse(),
  );
  expect(enforcementRecordLine(reordered)?.line).toBe(COMMAND_ACTION_LINE);
  expect(enforcementRecordLine(PATH_ACTION)?.kind).toBe("tool_action_started");
  // The subject kinds are a closed list, and the version is 2 since the
  // kind's field `subjectEscaped` (Project Manager decisions of 2026-11-26
  // and 2026-12-23).
  expect(TOOL_ACTION_SUBJECT_KINDS).toEqual(["path", "command"]);
  expect(Object.isFrozen(TOOL_ACTION_SUBJECT_KINDS)).toBe(true);
  expect(ENFORCEMENT_RECORD_FORMAT_VERSION).toBe(2);
});

test("an action outside its record type is refused, and nothing is written: content, output, a subject that does not fit its kind, an unknown subject kind, a malformed name, or a missing field", () => {
  const spy = spyFileSystem();
  const { recorder } = setup({ fileSystem: spy.fileSystem });
  const refused: unknown[] = [
    // Never a file's content, a command's output, or an answer.
    { ...PATH_ACTION, content: "export const a = 1;" },
    { ...COMMAND_ACTION, output: "3504 passed" },
    { ...COMMAND_ACTION, answer: { ok: true } },
    { ...PATH_ACTION, input: { path: "src/a.ts" } },
    { ...PATH_ACTION, result: "ok" },
    // A path subject is exactly a path relative to the repository.
    { ...PATH_ACTION, subject: "/etc/passwd" },
    { ...PATH_ACTION, subject: "C:/Windows" },
    { ...PATH_ACTION, subject: "//host/share" },
    { ...PATH_ACTION, subject: "src\\a.ts" },
    { ...PATH_ACTION, subject: "../outside.ts" },
    { ...PATH_ACTION, subject: "" },
    // A path record takes no command: a command with a character that no
    // path may hold is refused. A command that is also a path relative to
    // the repository, such as `npm run check`, cannot be told apart.
    { ...PATH_ACTION, subject: "npm run check\nnpm test" },
    { ...COMMAND_ACTION, subject: "" },
    { ...COMMAND_ACTION, subject: 7 },
    // Longer than the bound of a command's text.
    { ...COMMAND_ACTION, subject: "a".repeat(MAX_RECORDED_COMMAND_BYTES + 1) },
    { ...COMMAND_ACTION, subject: "€".repeat(MAX_RECORDED_COMMAND_BYTES) },
    // Outside the closed lists, and malformed fields.
    { ...PATH_ACTION, subjectKind: "paths" },
    { ...PATH_ACTION, subjectKind: null },
    { ...COMMAND_ACTION, capability: "terminal.everything" },
    { ...PATH_ACTION, tool: "Write File" },
    { ...PATH_ACTION, tool: "" },
    { ...PATH_ACTION, kind: "tool_action" },
    { ...PATH_ACTION, runId: null },
    { ...PATH_ACTION, repositoryId: null },
    { ...PATH_ACTION, at: null },
    Object.fromEntries(
      Object.entries(PATH_ACTION).filter(([key]) => key !== "subject"),
    ),
    Object.fromEntries(
      Object.entries(PATH_ACTION).filter(([key]) => key !== "subjectKind"),
    ),
    // Only a command's text is cut: a path subject and a record without a
    // subject are never truncated, and the flag is a boolean or nothing.
    { ...PATH_ACTION, subjectTruncated: true },
    { ...PATH_ACTION, subject: null, subjectTruncated: true },
    { ...COMMAND_ACTION, subjectTruncated: "yes" },
    { ...COMMAND_ACTION, subjectTruncated: null },
    Object.fromEntries(
      Object.entries(COMMAND_ACTION).filter(
        ([key]) => key !== "subjectTruncated",
      ),
    ),
    // A record without a subject is never escaped, and the flag is a
    // boolean, which a line of version 2 always holds.
    { ...PATH_ACTION, subject: null, subjectEscaped: true },
    { ...COMMAND_ACTION, subjectEscaped: "yes" },
    { ...COMMAND_ACTION, subjectEscaped: null },
    Object.fromEntries(
      Object.entries(COMMAND_ACTION).filter(
        ([key]) => key !== "subjectEscaped",
      ),
    ),
  ];
  for (const entry of refused) {
    expect(
      failureOf(() => recorder.record(entry as EnforcementRecord)),
      JSON.stringify(entry),
    ).toBe("record_invalid");
  }
  expect(spy.calls).toEqual([]);
});

test("a push's action is one line that holds its destination right after its subject, the remote's name before the ref, whatever the order given; no other line holds one", () => {
  const { recorder, readActions } = setup();
  expect(recorder.record(PUSH_ACTION)).toBeUndefined();
  expect(recorder.record(PATH_ACTION)).toBeUndefined();
  expect(readActions(1)).toBe(`${PUSH_ACTION_LINE}\n${PATH_ACTION_LINE}\n`);
  // The fields are written in their fixed order, the destination's too.
  const reordered = Object.fromEntries(
    Object.entries({
      ...PUSH_ACTION,
      destination: { ref: "refs/heads/main", remote: "origin" },
    }).reverse(),
  );
  expect(enforcementRecordLine(reordered)?.line).toBe(PUSH_ACTION_LINE);
  // A push's line is the only one with a destination: the line of a write,
  // of a command, and of every other kind holds none.
  for (const entry of [PATH_ACTION, COMMAND_ACTION, TOOL_CALL, DENIAL, START]) {
    expect(enforcementRecordLine(entry)?.line).not.toContain("destination");
  }
  // The longest destination that a push takes is written whole and as it
  // is: never cut and never escaped.
  const longest = {
    remote: `r${"e".repeat(99)}`,
    ref: `refs/heads/${"b".repeat(230)}`,
  };
  expect(
    enforcementRecordLine({ ...PUSH_ACTION, destination: longest })?.line,
  ).toContain(`"destination":${JSON.stringify(longest)},`);
  expect(DESTINATION_CAPABILITY).toBe("git.push");
});

test("a push's line without its destination, a destination on any other line, and a destination that a push would not take, a URL beside it included, are refused, and nothing is written", () => {
  const spy = spyFileSystem();
  const { recorder } = setup({ fileSystem: spy.fileSystem });
  const pushTo = (destination: unknown) => ({ ...PUSH_ACTION, destination });
  const refused: unknown[] = [
    // A push's line always names its remote and its ref.
    Object.fromEntries(
      Object.entries(PUSH_ACTION).filter(([key]) => key !== "destination"),
    ),
    pushTo(undefined),
    pushTo(null),
    // No other line names a destination: not an action of another
    // capability, not a tool call, a denial, a shell start, or a walk.
    { ...PATH_ACTION, destination: PUSH_ACTION.destination },
    { ...COMMAND_ACTION, destination: PUSH_ACTION.destination },
    {
      ...PATH_ACTION,
      capability: "git.commit",
      destination: PUSH_ACTION.destination,
    },
    { ...TOOL_CALL, destination: PUSH_ACTION.destination },
    { ...DENIAL, destination: PUSH_ACTION.destination },
    { ...START, destination: PUSH_ACTION.destination },
    { ...WALK, destination: PUSH_ACTION.destination },
    // The destination is the remote's name and the ref, and nothing else:
    // never the remote's URL, which can hold a credential.
    pushTo({
      remote: "origin",
      ref: "refs/heads/main",
      url: "https://token@example.invalid/project.git",
    }),
    pushTo({
      remote: "https://example.invalid/project.git",
      ref: "refs/heads/main",
    }),
    pushTo({ remote: "origin" }),
    pushTo({ ref: "refs/heads/main" }),
    pushTo({}),
    pushTo("origin refs/heads/main"),
    pushTo(["origin", "refs/heads/main"]),
    // Its own data only: no accessor, and nothing inherited.
    pushTo({
      get remote() {
        return "origin";
      },
      ref: "refs/heads/main",
    }),
    pushTo(Object.create({ remote: "origin", ref: "refs/heads/main" })),
    // A remote's name that the push would not take.
    pushTo({ remote: "", ref: "refs/heads/main" }),
    pushTo({ remote: "--upload-pack=touch x", ref: "refs/heads/main" }),
    pushTo({ remote: `r${"e".repeat(100)}`, ref: "refs/heads/main" }),
    pushTo({ remote: "orig\u200bin", ref: "refs/heads/main" }),
    pushTo({ remote: "orig<200B>in", ref: "refs/heads/main" }),
    pushTo({ remote: "orig in", ref: "refs/heads/main" }),
    pushTo({ remote: "origin\n", ref: "refs/heads/main" }),
    pushTo({ remote: 7, ref: "refs/heads/main" }),
    // A ref that the push would not take.
    pushTo({ remote: "origin", ref: "main" }),
    pushTo({ remote: "origin", ref: "refs/tags/v1" }),
    pushTo({ remote: "origin", ref: "refs/heads/a..b" }),
    pushTo({ remote: "origin", ref: `refs/heads/${"b".repeat(231)}` }),
    pushTo({ remote: "origin", ref: "refs/heads/ma\u200cin" }),
    pushTo({ remote: "origin", ref: "refs/heads/ma<200C>in" }),
    pushTo({ remote: "origin", ref: "refs/heads/main\u2028" }),
    pushTo({ remote: "origin", ref: "refs/heads/caf\u00e9" }),
    pushTo({ remote: "origin", ref: null }),
  ];
  for (const entry of refused) {
    expect(
      failureOf(() => recorder.record(entry as EnforcementRecord)),
      JSON.stringify(entry),
    ).toBe("record_invalid");
  }
  expect(spy.calls).toEqual([]);
});

test("an action's subject with a lone surrogate, or with a character that a reader would not see written as it is, is refused, and nothing is written", () => {
  const char = (code: number) => String.fromCharCode(code);
  const spy = spyFileSystem();
  const { recorder } = setup({ fileSystem: spy.fileSystem });
  for (const subject of [
    `src/a${char(0xd800)}.ts`,
    `src/a${char(0xdc00)}.ts`,
    `src/${char(0x202e)}gpj.exe`,
    `${char(0xfeff)}src/a.ts`,
    `src/a${char(0x200b)}b`,
    `src/a${char(0x200c)}b`,
    `src/a${char(0x200d)}b`,
    `src/a${char(0x3164)}b`,
    `src/a${char(0xfe0f)}b`,
    `src/a${char(0x2028)}b`,
  ]) {
    for (const entry of [
      { ...PATH_ACTION, subject },
      { ...COMMAND_ACTION, subject: `rm -rf ${subject}` },
      // Saying that it is escaped does not make a raw character of the set
      // or a lone surrogate valid: an escaped subject holds neither.
      { ...PATH_ACTION, subject, subjectEscaped: true },
      { ...COMMAND_ACTION, subject: `rm -rf ${subject}`, subjectEscaped: true },
    ]) {
      expect(
        failureOf(() => recorder.record(entry as ToolActionRecord)),
        JSON.stringify(entry),
      ).toBe("record_invalid");
    }
  }
  expect(spy.calls).toEqual([]);
  // A pair of surrogates is well formed, and taken.
  expect(
    recorder.record({
      ...COMMAND_ACTION,
      subject: `echo ${String.fromCodePoint(0x1f600)}`,
    } as ToolActionRecord),
  ).toBeUndefined();
});

test("an action with the longest command text, in the longest form that JSON writes, fits in one line, and the line separators are escaped", () => {
  // One byte of UTF-8 each, which JSON writes as six: the longest line that
  // the bound of a command's text allows.
  const longest = "\u0001".repeat(MAX_RECORDED_COMMAND_BYTES);
  expect(Buffer.byteLength(longest, "utf8")).toBe(MAX_RECORDED_COMMAND_BYTES);
  const entry = { ...COMMAND_ACTION, subject: longest } as ToolActionRecord;
  const line = enforcementRecordLine(entry)?.line ?? "";
  expect(Buffer.byteLength(`${line}\n`, "utf8")).toBeGreaterThan(6_000);
  expect(Buffer.byteLength(`${line}\n`, "utf8")).toBeLessThanOrEqual(
    ENFORCEMENT_RECORD_LIMITS.maxRecordBytes,
  );
  const { recorder, readActions } = setup();
  expect(recorder.record(entry)).toBeUndefined();
  expect(readActions(1)).toBe(`${line}\n`);
  expect((JSON.parse(line) as { subject: string }).subject).toBe(longest);

  // A command's line separators are escaped in its subject, so no reader
  // splits the line, and the escaped subject of the longest command is no
  // longer than its bound.
  const separators = recordableSubject(
    "command",
    String.fromCharCode(0x2028).repeat(MAX_RECORDED_COMMAND_BYTES),
  );
  expect(separators).toMatchObject({ ok: true, escaped: true });
  const separated = enforcementRecordLine({
    ...COMMAND_ACTION,
    subject: separators.ok ? separators.subject : "",
    subjectTruncated: true,
    subjectEscaped: true,
  })?.line;
  expect(separated).toContain('"subject":"<2028><2028>');
  expect(separated).not.toMatch(/[\u2028\u2029]/u);
  expect(Buffer.byteLength(`${separated ?? ""}\n`, "utf8")).toBeLessThanOrEqual(
    Buffer.byteLength(`${line}\n`, "utf8"),
  );
});

test("an escaped subject is written as the escaped form, says so in its line, and reads back to the text of the action", () => {
  const { recorder, readActions } = setup();
  const char = (code: number) => String.fromCodePoint(code);
  // A Persian file name with the zero-width non-joiner, and a command with
  // the joiner, the BOM, and a right-to-left override.
  const persian = `docs/${char(0x0646)}${char(0x0627)}${char(0x0645)}${char(0x0647)}${char(0x200c)}${char(0x0647)}${char(0x0627)}.md`;
  const command = `echo a${char(0x200d)}b${char(0xfeff)} ${char(0x202e)}txt.exe`;
  // Characters of the widened set (2026-12-23): a Hangul filler and a
  // variation selector in a command, a line separator in a path.
  const filler = `node -e "const ${char(0x3164)} = 1" ${char(0x2764)}${char(0xfe0f)}`;
  const separated = `docs/a${char(0x2028)}b.md`;
  const entries = [
    { kind: "path", text: persian, base: PATH_ACTION },
    { kind: "command", text: command, base: COMMAND_ACTION },
    { kind: "command", text: filler, base: COMMAND_ACTION },
    { kind: "path", text: separated, base: PATH_ACTION },
  ] as const;
  for (const { kind, text, base } of entries) {
    const subject = recordableSubject(kind, text);
    expect(subject.ok && subject.escaped, kind).toBe(true);
    if (!subject.ok) {
      throw new Error("The subject was refused.");
    }
    const entry = {
      ...base,
      subject: subject.subject,
      subjectEscaped: true,
    } as ToolActionRecord;
    expect(recorder.record(entry), kind).toBeUndefined();
  }
  const lines = readActions(1).trimEnd().split("\n");
  expect(lines).toHaveLength(4);
  expect(lines[0]).toContain(
    `"subject":"docs/${char(0x0646)}${char(0x0627)}${char(0x0645)}${char(0x0647)}<200C>${char(0x0647)}${char(0x0627)}.md"`,
  );
  expect(lines[1]).toContain(
    '"subject":"echo a<200D>b<FEFF> <202E>txt.exe","subjectTruncated":false,"subjectEscaped":true',
  );
  expect(lines[2]).toContain(
    `"subject":"node -e \\"const <3164> = 1\\" ${char(0x2764)}<FE0F>"`,
  );
  expect(lines[3]).toContain('"subject":"docs/a<2028>b.md"');
  for (const [index, line] of lines.entries()) {
    // No character of the set is left in a line, and each line is
    // version 2.
    expect(line).not.toMatch(/[\p{Cf}\p{DI}\p{Zl}\p{Zp}]/u);
    const parsed = JSON.parse(line) as {
      version: number;
      subject: string;
      subjectEscaped: boolean;
    };
    expect(parsed.version).toBe(2);
    expect(parsed.subjectEscaped).toBe(true);
    // The reader gets the action's text back exactly.
    expect(unescapeSubjectText(parsed.subject)).toBe(entries[index]?.text);
    expect(subjectTextOf(parsed)).toBe(entries[index]?.text);
  }
});

test("an escaped subject is taken only in exactly the writer's escaped form, and only when its text holds a character of the set", () => {
  const spy = spyFileSystem();
  const { recorder } = setup({ fileSystem: spy.fileSystem });
  const escapedPath = { ...PATH_ACTION, subjectEscaped: true };
  const escapedCommand = { ...COMMAND_ACTION, subjectEscaped: true };
  const refused: unknown[] = [
    // Nothing to escape: a path or a whole command without a format
    // character is never escaped.
    { ...escapedPath, subject: "src/a.ts" },
    { ...escapedCommand, subject: "npm run check" },
    { ...escapedCommand, subject: "echo <003C>" },
    // An escape of a character that is not escaped, or in another form:
    // the decoder takes `<0041>` and `<2800>`, which only the writer's set
    // refuses.
    { ...escapedPath, subject: "src/a<0041><200C>.ts" },
    { ...escapedPath, subject: "src/a<2800>.ts" },
    { ...escapedCommand, subject: "echo <2800>" },
    // A character of the set written as it is beside an escape.
    { ...escapedPath, subject: `src/a${String.fromCharCode(0x3164)}<200C>.ts` },
    { ...escapedPath, subject: "src/a<200c><200C>.ts" },
    { ...escapedPath, subject: "src/a<0200C>.ts" },
    { ...escapedPath, subject: "src/a<00200C>.ts" },
    { ...escapedPath, subject: "src/a<20C><200C>.ts" },
    // An escape of a lone surrogate, of a pair, or of no code point.
    { ...escapedCommand, subject: "echo <D800><200C>" },
    { ...escapedCommand, subject: "echo <D83D><DE00><200C>" },
    { ...escapedCommand, subject: "echo <110000><200C>" },
    // A `<` that begins no escape.
    { ...escapedCommand, subject: "cat < in <200C>" },
    // A path that the lexical rules refuse once decoded, or that was cut.
    { ...escapedPath, subject: "../a<200C>" },
    { ...escapedPath, subject: "/a<200C>" },
    { ...escapedPath, subject: "src/a<003C>b<200C>" },
    { ...escapedPath, subject: "src/a<200C>.ts", subjectTruncated: true },
    // An escaped command beyond the bound, counted as written.
    {
      ...escapedCommand,
      subject: `<200C>${"a".repeat(MAX_RECORDED_COMMAND_BYTES - 5)}`,
      subjectTruncated: true,
    },
    // An escaped form under a flag that says it is not escaped: a reader
    // would take the escapes for text.
    { ...PATH_ACTION, subject: "src/a<200C>.ts" },
  ];
  for (const entry of refused) {
    expect(
      failureOf(() => recorder.record(entry as EnforcementRecord)),
      JSON.stringify(entry),
    ).toBe("record_invalid");
  }
  expect(spy.calls).toEqual([]);

  // A cut command may be escaped although the part it keeps holds no
  // format character: the character lay beyond the cut.
  const { recorder: taking, readActions } = setup();
  const cut = {
    ...escapedCommand,
    subject: "echo <003C>",
    subjectTruncated: true,
  } as ToolActionRecord;
  expect(taking.record(cut)).toBeUndefined();
  expect(
    taking.record({
      ...escapedCommand,
      subject: `<200C>${"a".repeat(MAX_RECORDED_COMMAND_BYTES - 6)}`,
      subjectTruncated: true,
    } as ToolActionRecord),
  ).toBeUndefined();
  expect(readActions(1).trimEnd().split("\n")).toHaveLength(2);
});

test("an escaped path of the longest form, every character escaped, fits in one line", () => {
  // The soft hyphen, a format character, and the line separator (Project
  // Manager decision of 2026-12-23), one UTF-16 code unit each, which the
  // escaped form writes as six bytes, in the longest segments, up to the
  // longest path.
  const { recorder, readActions } = setup();
  const lines: string[] = [];
  for (const unit of [
    String.fromCharCode(0x00ad),
    String.fromCharCode(0x2028),
  ]) {
    const segment = unit.repeat(MAX_REPOSITORY_PATH_SEGMENT_LENGTH);
    let longest = [segment, segment, segment, segment].join("/");
    longest = `${longest.slice(0, MAX_REPOSITORY_PATH_LENGTH - 2)}/${unit}`;
    expect(longest).toHaveLength(MAX_REPOSITORY_PATH_LENGTH);
    const subject = recordableSubject("path", longest);
    if (!subject.ok) {
      throw new Error("The subject was refused.");
    }
    expect(subject).toMatchObject({ truncated: false, escaped: true });
    const entry = {
      ...PATH_ACTION,
      tool: "a".repeat(64),
      subject: subject.subject,
      subjectEscaped: true,
    } as ToolActionRecord;
    const line = enforcementRecordLine(entry)?.line ?? "";
    expect(Buffer.byteLength(`${line}\n`, "utf8")).toBeGreaterThan(6_000);
    expect(Buffer.byteLength(`${line}\n`, "utf8")).toBeLessThanOrEqual(
      ENFORCEMENT_RECORD_LIMITS.maxRecordBytes,
    );
    expect(recorder.record(entry)).toBeUndefined();
    lines.push(line);
    expect(
      unescapeSubjectText((JSON.parse(line) as { subject: string }).subject),
    ).toBe(longest);
  }
  expect(readActions(1)).toBe(`${lines.join("\n")}\n`);
  // The longest escaped command is no longer than the longest command: its
  // bound counts the escapes.
  const command = recordableSubject(
    "command",
    `${"<".repeat(MAX_RECORDED_COMMAND_BYTES)}${String.fromCharCode(0x200c)}`,
  );
  expect(command.ok && Buffer.byteLength(command.subject, "utf8")).toBe(
    Math.floor(MAX_RECORDED_COMMAND_BYTES / 6) * 6,
  );
  expect(escapeSubjectText("<")).toBe("<003C>");
});

test("the lines of version 1 stay readable beside the lines of version 2, and a reader tells them apart by their version", () => {
  // An action's line of version 1, as an earlier build wrote it: no
  // `subjectEscaped`, a subject that is never escaped, and no `callId`.
  const before =
    '{"version":1,"kind":"tool_action_started","tool":"write_file",' +
    '"capability":"repo.write","subjectKind":"path","subject":"src/a.ts",' +
    '"subjectTruncated":false,' +
    `"runId":"${RUN_ID}","agentId":"${AGENT_ID}","repositoryId":"${REPOSITORY_ID}",` +
    `"providerConnectionId":"${PROVIDER_CONNECTION_ID}","at":"${AT}"}\n`;
  const first = setup();
  first.recorder.record(PATH_ACTION);
  first.recorder.close();
  const file = path.join(first.folder, enforcementActionFileName(1));
  writeFileSync(file, before);

  // This build appends lines of version 2 after it, which is unchanged.
  const second = setup({ root: first.root });
  expect(second.recorder.record(PATH_ACTION)).toBeUndefined();
  const text = second.readActions(1);
  expect(text).toBe(`${before}${PATH_ACTION_LINE}\n`);

  // A reader of both versions: it reads the version first, and takes a
  // missing `subjectEscaped` of version 1 as false. A line of version 1 has
  // no call ID, so its reader matches the action to its call by the run and
  // the tool; apart from the ID, both lines then hold the same record.
  const records = text
    .trimEnd()
    .split("\n")
    .map((line) => {
      const { version, ...fields } = JSON.parse(line) as Record<
        string,
        unknown
      >;
      expect([1, 2]).toContain(version);
      return version === 1 ? { ...fields, subjectEscaped: false } : fields;
    });
  expect(records[0]).not.toHaveProperty("version");
  expect(records[0]).not.toHaveProperty("callId");
  expect(records[1]).toHaveProperty("callId", CALL_ID);
  expect({ ...records[0], callId: CALL_ID }).toEqual(records[1]);
  expect(enforcementRecordLine({ ...records[0], callId: CALL_ID })?.line).toBe(
    PATH_ACTION_LINE,
  );
  // The two lines differ in their version and the new fields only.
  const keys = Object.keys(JSON.parse(before) as object);
  expect(keys).not.toContain("subjectEscaped");
  expect(keys).not.toContain("callId");
  // This build writes no line of the kind without an ID.
  expect(enforcementRecordLine(records[0])).toBeNull();
});

test("a tool call, an action, and a shell start hold the ID of their call: a line of these kinds without one, or with one of another form, is refused, and nothing is written", () => {
  const spy = spyFileSystem();
  const { recorder } = setup({ fileSystem: spy.fileSystem });
  const malformed: unknown[] = [
    null,
    "",
    7,
    { id: CALL_ID },
    CALL_ID.toUpperCase(),
    `{${CALL_ID}}`,
    `${CALL_ID}\n`,
    ` ${CALL_ID}`,
    CALL_ID.slice(1),
    CALL_ID.replaceAll("-", ""),
    // A UUID of version 7, as the protocol's IDs are, of another version,
    // and of version 4 with another variant: never the dispatcher's form.
    RUN_ID,
    "3f1c2d4e-5a6b-1c7d-8e9f-0a1b2c3d4e5f",
    "3f1c2d4e-5a6b-4c7d-ce9f-0a1b2c3d4e5f",
    "00000000-0000-0000-0000-000000000000",
  ];
  const refused: unknown[] = [];
  for (const entry of [TOOL_CALL, PATH_ACTION, COMMAND_ACTION, START]) {
    refused.push(
      Object.fromEntries(
        Object.entries(entry).filter(([key]) => key !== "callId"),
      ),
    );
    for (const callId of malformed) {
      refused.push({ ...entry, callId });
    }
  }
  // A denial and a walk hold no call ID: a denied call writes its denial
  // alone, and a walk belongs to a run's context.
  for (const entry of [DENIAL, MALFORMED_DENIAL, WALK]) {
    refused.push({ ...entry, callId: CALL_ID });
  }
  for (const entry of refused) {
    expect(enforcementRecordLine(entry), JSON.stringify(entry)).toBeNull();
    expect(
      failureOf(() => recorder.record(entry as EnforcementRecord)),
      JSON.stringify(entry),
    ).toBe("record_invalid");
  }
  expect(spy.calls).toEqual([]);

  // The dispatcher's IDs are taken, each written right after the kind, and
  // a call's lines hold the same one, in each of the three series.
  const taken = setup();
  for (let index = 0; index < 20; index += 1) {
    const callId = randomUUID();
    expect(callId).toMatch(TOOL_CALL_ID_PATTERN);
    expect(
      taken.recorder.record({ ...START, callId } as ShellStartRecord),
    ).toBeUndefined();
    expect(
      taken.recorder.record({ ...PATH_ACTION, callId } as ToolActionRecord),
    ).toBeUndefined();
    expect(
      taken.recorder.record({ ...TOOL_CALL, callId } as ToolCallRecord),
    ).toBeUndefined();
    const start = taken.read(1).trimEnd().split("\n").at(-1) ?? "";
    const action = taken.readActions(1).trimEnd().split("\n").at(-1) ?? "";
    const call = taken.readTools(1).trimEnd().split("\n").at(-1) ?? "";
    expect(start).toContain(
      `"kind":"shell_start_allowed","callId":"${callId}","runId":`,
    );
    expect(action).toContain(
      `"kind":"tool_action_started","callId":"${callId}","tool":`,
    );
    expect(call).toContain(
      `"kind":"tool_call_allowed","callId":"${callId}","tool":`,
    );
  }
});

test("the call's ID takes 48 bytes of a line, and the line sizes and the numbers of lines kept that the documents give hold", () => {
  const bytesOf = (entry: unknown) =>
    Buffer.byteLength(`${enforcementRecordLine(entry)?.line ?? ""}\n`, "utf8");
  const perFile = (bytes: number, fileBytes: number) =>
    Math.floor(fileBytes / bytes);
  const actionsKept = (bytes: number) =>
    perFile(bytes, ENFORCEMENT_RECORD_LIMITS.maxActionFileBytes) *
    ENFORCEMENT_RECORD_LIMITS.maxActionFiles;
  const field = `"callId":"${CALL_ID}",`;
  expect(Buffer.byteLength(field, "utf8")).toBe(48);
  expect(enforcementRecordLine(PATH_ACTION)?.line).toContain(
    `"kind":"tool_action_started",${field}"tool":`,
  );
  expect(enforcementRecordLine(TOOL_CALL)?.line).toContain(
    `"kind":"tool_call_allowed",${field}"tool":`,
  );
  expect(enforcementRecordLine(START)?.line).toContain(
    `"kind":"shell_start_allowed",${field}"runId":`,
  );
  // A shell start's line without the ID, as development builds wrote it
  // before the start held one, was 48 bytes shorter.
  const startWithoutId = `${START_LINE.replace(field, "")}\n`;
  expect(bytesOf(START) - Buffer.byteLength(startWithoutId, "utf8")).toBe(48);

  // The longest path that a tool takes, of one character in the longest
  // segments, and the same path in its escaped form.
  const longestPath = (unit: string) => {
    const segment = unit.repeat(MAX_REPOSITORY_PATH_SEGMENT_LENGTH);
    const joined = [segment, segment, segment, segment].join("/");
    return `${joined.slice(0, MAX_REPOSITORY_PATH_LENGTH - 2)}/${unit}`;
  };
  const escaped = recordableSubject("path", longestPath("\u2028"));
  const separators = escaped.ok ? escaped.subject : "";
  const longTool = "a".repeat(64);
  const controls = "\u0001".repeat(MAX_RECORDED_COMMAND_BYTES);
  const longestDestination = {
    remote: `r${"e".repeat(99)}`,
    ref: `refs/heads/${"b".repeat(230)}`,
  };
  const command = {
    ...COMMAND_ACTION,
    providerConnectionId: PROVIDER_CONNECTION_ID,
  };
  const sizes = {
    shortAction: bytesOf(PATH_ACTION),
    asciiPath: bytesOf({ ...PATH_ACTION, subject: longestPath("a") }),
    cjkPath: bytesOf({ ...PATH_ACTION, subject: longestPath("\u4e2d") }),
    longestCommand: bytesOf({ ...command, subject: controls }),
    longestCommandLongTool: bytesOf({
      ...command,
      tool: longTool,
      subject: controls,
    }),
    separatorPath: bytesOf({
      ...PATH_ACTION,
      subject: separators,
      subjectEscaped: true,
    }),
    separatorPathLongTool: bytesOf({
      ...PATH_ACTION,
      tool: longTool,
      subject: separators,
      subjectEscaped: true,
    }),
    shortToolCall: bytesOf(TOOL_CALL),
    cjkToolCall: bytesOf({ ...TOOL_CALL, path: longestPath("\u4e2d") }),
    // The longest tool call's line: a tool name of 64 characters, and the
    // longest capability and result.
    longestToolCall: bytesOf({
      ...TOOL_CALL,
      tool: longTool,
      capability: "terminal.execute",
      path: longestPath("\u4e2d"),
      result: "repository_unavailable",
    }),
    denial: bytesOf(DENIAL),
    // The longest denial's line: the longest reason and capability.
    longestDenial: bytesOf({
      ...DENIAL,
      reason: "request_mismatch",
      capability: "terminal.execute",
    }),
    shellStart: bytesOf(START),
    // A push's line, which holds its destination: `origin` and
    // `refs/heads/main`, and the longest that a push takes, 100 characters
    // of a remote's name and 241 of a ref.
    shortPush: bytesOf(PUSH_ACTION),
    longestPush: bytesOf({ ...PUSH_ACTION, destination: longestDestination }),
    longestPushLongTool: bytesOf({
      ...PUSH_ACTION,
      tool: longTool,
      destination: longestDestination,
    }),
    // The longest action's line that the recorder takes, which no tool
    // writes: a line of `git.push` with a tool name of 64 characters, the
    // longest destination, and the longest command text as its subject,
    // which no push has: a push's subject is the path `.`, and the registry
    // holds every tool of `git.push` to a `path` subject.
    longestOfAnyAction: bytesOf({
      ...command,
      tool: longTool,
      capability: "git.push",
      subject: controls,
      destination: longestDestination,
    }),
  };
  // `ENFORCEMENT_RECORD_LIMITS`, permissions.md, and tool-execution.md give
  // these, rounded: about 470, 1,490, 3,530, 6,620 and 6,670, a path of line
  // separators below the longest command, about 400 and 3,470 for a tool
  // call and about 3,550 at most, about 320 to 335 for a denial, about 270
  // for a shell start, and about 520 for a push, about 890 at most, and
  // about 7,040 for the longest line of `git.push` that the recorder takes.
  expect(sizes).toEqual({
    shortAction: 471,
    asciiPath: 1_487,
    cjkPath: 3_527,
    longestCommand: 6_617,
    longestCommandLongTool: 6_670,
    separatorPath: 6_586,
    separatorPathLongTool: 6_640,
    shortToolCall: 409,
    cjkToolCall: 3_465,
    longestToolCall: 3_547,
    denial: 322,
    longestDenial: 334,
    shellStart: 273,
    shortPush: 518,
    longestPush: 838,
    longestPushLongTool: 894,
    longestOfAnyAction: 7_040,
  });
  // A push's destination takes 37 bytes of its line and its two texts: 58
  // bytes for `origin` and `refs/heads/main`, and 378 at most.
  const destinationBytes = (destination: unknown) => {
    const line = enforcementRecordLine({ ...PUSH_ACTION, destination })?.line;
    const written = /"destination":\{[^}]*\},/.exec(line ?? "")?.[0] ?? "";
    return Buffer.byteLength(written, "utf8");
  };
  expect(
    [PUSH_ACTION.destination, longestDestination].map(destinationBytes),
  ).toEqual([58, 378]);
  // The actions that the actions' series keeps: about 89,000 short ones,
  // 28,000 with the longest ASCII paths, 11,900 with the longest CJK paths,
  // and 6,300 of the longest lines.
  expect(
    [
      sizes.shortAction,
      sizes.asciiPath,
      sizes.cjkPath,
      sizes.longestCommand,
      sizes.separatorPath,
    ].map(actionsKept),
  ).toEqual([89_040, 28_200, 11_880, 6_320, 6_360]);
  // And about 81,000 pushes, or 46,900 with the longest destination and a
  // tool name of 64 characters.
  expect([sizes.shortPush, sizes.longestPushLongTool].map(actionsKept)).toEqual(
    [80_960, 46_900],
  );
  // A file of the other two series: about 6,300 to 6,500 denials, 7,700
  // shell starts, or 5,100 tool calls.
  expect(
    [
      sizes.denial,
      sizes.longestDenial,
      sizes.shellStart,
      sizes.shortToolCall,
    ].map((bytes) => perFile(bytes, ENFORCEMENT_RECORD_LIMITS.maxFileBytes)),
  ).toEqual([6_512, 6_278, 7_681, 5_127]);
  // The longest line of any kind, of `git.push` with the longest
  // destination, leaves about 1,150 bytes of the bound, and the longest line
  // of any other capability about 1,500.
  expect(Math.max(...Object.values(sizes))).toBe(sizes.longestOfAnyAction);
  expect(
    ENFORCEMENT_RECORD_LIMITS.maxRecordBytes - sizes.longestOfAnyAction,
  ).toBe(1_152);
  expect(
    ENFORCEMENT_RECORD_LIMITS.maxRecordBytes - sizes.longestCommandLongTool,
  ).toBe(1_522);
});

test("a command's text that was cut says so in its line, and a cut and a whole command of the same text are two lines", () => {
  const { recorder, readActions } = setup();
  const short = "a".repeat(MAX_RECORDED_COMMAND_BYTES);
  const whole = { ...COMMAND_ACTION, subject: short } as ToolActionRecord;
  const cut = {
    ...COMMAND_ACTION,
    subject: short,
    subjectTruncated: true,
  } as ToolActionRecord;
  expect(recorder.record(whole)).toBeUndefined();
  expect(recorder.record(cut)).toBeUndefined();
  const lines = readActions(1).trimEnd().split("\n");
  expect(lines).toHaveLength(2);
  expect(lines[0]).not.toBe(lines[1]);
  expect(lines[0]).toContain('"subjectTruncated":false');
  expect(lines[1]).toContain('"subjectTruncated":true');
  // The flag comes right after the subject, in the line's fixed order.
  expect(Object.keys(JSON.parse(lines[1] ?? "") as object)).toEqual([
    "version",
    "kind",
    "callId",
    "tool",
    "capability",
    "subjectKind",
    "subject",
    "subjectTruncated",
    "subjectEscaped",
    "runId",
    "agentId",
    "repositoryId",
    "providerConnectionId",
    "at",
  ]);
  for (const line of lines) {
    const { version, ...entry } = JSON.parse(line) as Record<string, unknown>;
    expect(version).toBe(ENFORCEMENT_RECORD_FORMAT_VERSION);
    expect(enforcementRecordLine(entry)?.line).toBe(line);
  }
});

test("an action about to happen is flushed to disk before the record returns, with the lines before it and the other two series, unlike a tool call", () => {
  const descriptors = new Map<number, string>();
  // Each call of the file system in order, with the file it acts on.
  const steps: string[] = [];
  const spy = spyFileSystem({
    openSync: (file, flags, mode) => {
      const fd = nodeRecorderFileSystem.openSync(file, flags, mode);
      descriptors.set(fd, path.basename(file));
      return fd;
    },
    writeSync: (fd, buffer, offset, length) => {
      steps.push(`write ${descriptors.get(fd) ?? ""}`);
      return nodeRecorderFileSystem.writeSync(fd, buffer, offset, length);
    },
    fsyncSync: (fd) => {
      steps.push(`flush ${descriptors.get(fd) ?? ""}`);
      nodeRecorderFileSystem.fsyncSync(fd);
    },
  });
  const { recorder, read, readTools, readActions } = setup({
    fileSystem: spy.fileSystem,
    platform: "win32",
  });
  const actions = "enforcement-actions-00000001.jsonl";
  const tools = "enforcement-tool-calls-00000001.jsonl";
  const denials = "enforcement-00000001.jsonl";
  recorder.record(DENIAL);
  recorder.record(TOOL_CALL);
  expect(spy.named("fsyncSync")).toHaveLength(0);
  expect(recorder.record(PATH_ACTION)).toBeUndefined();
  // Its own file is written and flushed first, then the file of the
  // denials and shell starts, and then the file of the tool calls, all
  // before the record returns.
  expect(steps).toEqual([
    `write ${denials}`,
    `write ${tools}`,
    `write ${actions}`,
    `flush ${actions}`,
    `flush ${denials}`,
    `flush ${tools}`,
  ]);
  expect(read(1)).toBe(`${DENIAL_LINE}\n`);
  expect(readTools(1)).toBe(`${TOOL_CALL_LINE}\n`);
  expect(readActions(1)).toBe(`${PATH_ACTION_LINE}\n`);
  // A shell start flushes its own file first, then the file of the tool
  // calls, which has a line pending again; the actions' file has nothing
  // pending, and is left alone.
  expect(recorder.record(TOOL_CALL)).toBeUndefined();
  expect(recorder.record(START)).toBeUndefined();
  expect(
    spy
      .named("fsyncSync")
      .slice(3)
      .map((call) => descriptors.get(Number(call.args[0]))),
  ).toEqual([denials, tools]);
});

test("a durable record flushes the other series only when a line is pending in it: nothing was written to it since its last flush", () => {
  const descriptors = new Map<number, string>();
  const spy = spyFileSystem({
    openSync: (file, flags, mode) => {
      const fd = nodeRecorderFileSystem.openSync(file, flags, mode);
      descriptors.set(fd, path.basename(file));
      return fd;
    },
  });
  const { recorder } = setup({
    fileSystem: spy.fileSystem,
    platform: "win32",
  });
  const flushed = () =>
    spy.named("fsyncSync").map((call) => descriptors.get(Number(call.args[0])));
  const actions = "enforcement-actions-00000001.jsonl";
  const tools = "enforcement-tool-calls-00000001.jsonl";
  const denials = "enforcement-00000001.jsonl";
  // A denial is pending, so the first action flushes its own file and the
  // denials' file; the tool calls have no open file.
  recorder.record(DENIAL);
  expect(recorder.record(PATH_ACTION)).toBeUndefined();
  expect(flushed()).toEqual([actions, denials]);
  // Nothing was written to another series since, so the next two actions
  // flush their own file only.
  expect(recorder.record(COMMAND_ACTION)).toBeUndefined();
  expect(recorder.record(PATH_ACTION)).toBeUndefined();
  expect(flushed()).toEqual([actions, denials, actions, actions]);
  // A denial and a tool call, and the action after them flushes all three.
  recorder.record(DENIAL);
  recorder.record(TOOL_CALL);
  expect(recorder.record(PATH_ACTION)).toBeUndefined();
  expect(flushed().slice(4)).toEqual([actions, denials, tools]);
  // A tool call alone, and the next action flushes it and not the denials.
  recorder.record(TOOL_CALL);
  expect(recorder.record(COMMAND_ACTION)).toBeUndefined();
  expect(flushed().slice(7)).toEqual([actions, tools]);
  // A shell start the same way round: the action above left the other
  // files flushed, so the start flushes its own file only.
  expect(recorder.record(START)).toBeUndefined();
  expect(flushed().slice(9)).toEqual([denials]);
  // Once a tool call is pending again, the next start flushes it too, and
  // never the actions' file, which an action always leaves flushed.
  recorder.record(TOOL_CALL);
  expect(recorder.record(START)).toBeUndefined();
  expect(flushed().slice(10)).toEqual([denials, tools]);
});

test("an action whose own file cannot be flushed fails with sync_failed, so the action does not run; a failure of another series' flush does not fail it", () => {
  const descriptors = new Map<number, string>();
  const state = { failActions: false, failOthers: false };
  let otherFlushes = 0;
  const spy = spyFileSystem({
    openSync: (file, flags, mode) => {
      const fd = nodeRecorderFileSystem.openSync(file, flags, mode);
      descriptors.set(fd, path.basename(file));
      return fd;
    },
    fsyncSync: (fd) => {
      const actions = descriptors.get(fd)?.startsWith("enforcement-actions-");
      if (actions === true && state.failActions) {
        throw errno("EIO");
      }
      if (actions === false) {
        otherFlushes += 1;
        if (state.failOthers) {
          throw errno("EIO");
        }
      }
      nodeRecorderFileSystem.fsyncSync(fd);
    },
  });
  const { recorder, read, readTools, readActions } = setup({
    fileSystem: spy.fileSystem,
    platform: "win32",
  });
  recorder.record(DENIAL);
  recorder.record(TOOL_CALL);
  state.failActions = true;
  expect(failureOf(() => recorder.record(PATH_ACTION))).toBe("sync_failed");
  // The other series are never reached, and the file is dropped.
  expect(otherFlushes).toBe(0);
  state.failActions = false;
  state.failOthers = true;
  expect(recorder.record(COMMAND_ACTION)).toBeUndefined();
  // Both other series had a line pending; both flushes failed, and neither
  // failed the action.
  expect(otherFlushes).toBe(2);
  // The line whose flush failed is in the file, which was dropped and
  // opened again, and the action that followed is appended after it.
  expect(readActions(1)).toBe(`${PATH_ACTION_LINE}\n${COMMAND_ACTION_LINE}\n`);
  expect(read(1)).toBe(`${DENIAL_LINE}\n`);
  expect(readTools(1)).toBe(`${TOOL_CALL_LINE}\n`);
});

test("a record folder deleted between the check and the flush of an action fails the record, so the action does not run", () => {
  const state = { deleteOnFlush: false, folder: "" };
  const spy = spyFileSystem({
    fsyncSync: (fd) => {
      if (state.deleteOnFlush) {
        state.deleteOnFlush = false;
        rmSync(state.folder, { recursive: true, force: true });
      }
      nodeRecorderFileSystem.fsyncSync(fd);
    },
  });
  const run = setup({ fileSystem: spy.fileSystem, platform: "win32" });
  state.folder = run.folder;
  state.deleteOnFlush = true;
  expect(failureOf(() => run.recorder.record(PATH_ACTION))).toBe(
    "write_failed",
  );
});

test("an action about to happen always tries to write, as a shell start does: its series never waits, while a tool call waits", () => {
  let time = 1000;
  let broken = true;
  const spy = spyFileSystem({
    mkdirSync: (folder, options) => {
      if (broken) {
        throw errno("EACCES");
      }
      return nodeRecorderFileSystem.mkdirSync(folder, options);
    },
  });
  const { recorder, readActions } = setup({
    fileSystem: spy.fileSystem,
    now: () => time,
  });
  const attempts = () => spy.named("mkdirSync").length;
  expect(failureOf(() => recorder.record(TOOL_CALL))).toBe(
    "folder_unavailable",
  );
  expect(failureOf(() => recorder.record(TOOL_CALL))).toBe(
    "folder_unavailable",
  );
  expect(attempts()).toBe(2);
  // Within the wait, a tool call fails at once and an action still tries.
  time += ENFORCEMENT_RECORD_RETRY_MS - 1;
  expect(failureOf(() => recorder.record(TOOL_CALL))).toBe(
    "folder_unavailable",
  );
  expect(attempts()).toBe(2);
  expect(failureOf(() => recorder.record(PATH_ACTION))).toBe(
    "folder_unavailable",
  );
  expect(attempts()).toBe(3);
  // After two failures of its own series in a row, an action still tries,
  // at the same time.
  expect(failureOf(() => recorder.record(PATH_ACTION))).toBe(
    "folder_unavailable",
  );
  expect(failureOf(() => recorder.record(PATH_ACTION))).toBe(
    "folder_unavailable",
  );
  expect(attempts()).toBe(5);
  broken = false;
  expect(recorder.record(COMMAND_ACTION)).toBeUndefined();
  expect(readActions(1)).toBe(`${COMMAND_ACTION_LINE}\n`);
});

test("a record refused as invalid counts for the series that its kind names, and never marks a healthy series as failing", () => {
  const { recorder, logs } = setup();
  // An action whose path subject the lexical rules refuse: refused, and it
  // is the actions' series that is failing, not the denials' or the tool
  // calls'.
  expect(
    failureOf(() =>
      recorder.record({
        ...PATH_ACTION,
        subject: "/etc/passwd",
      } as ToolActionRecord),
    ),
  ).toBe("record_invalid");
  expect(logs).toEqual([recordFailureMessage("record_invalid")]);
  // A denial and a tool call write without a log: their series never
  // failed.
  expect(recorder.record(DENIAL)).toBeUndefined();
  expect(recorder.record(TOOL_CALL)).toBeUndefined();
  expect(logs).toEqual([recordFailureMessage("record_invalid")]);
  // The actions' series logs its recovery when it writes again.
  expect(recorder.record(PATH_ACTION)).toBeUndefined();
  expect(logs).toEqual([
    recordFailureMessage("record_invalid"),
    RECORDS_WRITTEN_AGAIN_MESSAGE,
  ]);
  // And a tool call refused as invalid marks the tool calls' series only.
  expect(
    failureOf(() =>
      recorder.record({ ...TOOL_CALL, path: "/etc" } as ToolCallRecord),
    ),
  ).toBe("record_invalid");
  expect(recorder.record(PATH_ACTION)).toBeUndefined();
  expect(recorder.record(DENIAL)).toBeUndefined();
  expect(logs).toHaveLength(3);
  expect(recorder.record(TOOL_CALL)).toBeUndefined();
  expect(logs).toEqual([
    recordFailureMessage("record_invalid"),
    RECORDS_WRITTEN_AGAIN_MESSAGE,
    recordFailureMessage("record_invalid"),
    RECORDS_WRITTEN_AGAIN_MESSAGE,
  ]);

  // A value whose kind cannot be read counts for the denials and shell
  // starts, whose next record logs the recovery.
  const unreadable = {
    get kind(): string {
      throw new Error("no kind");
    },
  };
  expect(failureOf(() => recorder.record(unreadable as never))).toBe(
    "record_invalid",
  );
  expect(logs).toHaveLength(5);
  expect(logs[4]).toBe(recordFailureMessage("record_invalid"));
  expect(recorder.record(TOOL_CALL)).toBeUndefined();
  expect(recorder.record(PATH_ACTION)).toBeUndefined();
  expect(logs).toHaveLength(5);
  expect(recorder.record(DENIAL)).toBeUndefined();
  expect(logs[5]).toBe(RECORDS_WRITTEN_AGAIN_MESSAGE);
  expect(logs).toHaveLength(6);
});

test("the lines of the earlier kinds stay as they are, and still read, once actions about to happen are recorded", () => {
  const first = setup();
  first.recorder.record(DENIAL);
  first.recorder.record(START);
  first.recorder.record(TOOL_CALL);
  first.recorder.record(WALK);
  first.recorder.close();
  const before = first.read(1);
  const beforeTools = first.readTools(1);
  expect(before).toBe(`${DENIAL_LINE}\n${START_LINE}\n`);
  expect(beforeTools).toBe(`${TOOL_CALL_LINE}\n${WALK_LINE}\n`);

  const second = setup({ root: first.root });
  second.recorder.record(PATH_ACTION);
  second.recorder.record(COMMAND_ACTION);
  second.recorder.record(DENIAL);
  expect(second.read(1)).toBe(`${before}${DENIAL_LINE}\n`);
  // The files of the tool calls are not touched by an action.
  expect(second.readTools(1)).toBe(beforeTools);
  expect(second.readActions(1)).toBe(
    `${PATH_ACTION_LINE}\n${COMMAND_ACTION_LINE}\n`,
  );
  const lines = [
    ...second.read(1).trimEnd().split("\n"),
    ...second.readTools(1).trimEnd().split("\n"),
    ...second.readActions(1).trimEnd().split("\n"),
  ];
  expect(
    lines.map((line) => (JSON.parse(line) as { kind: string }).kind),
  ).toEqual([
    "denied",
    "shell_start_allowed",
    "denied",
    "tool_call_allowed",
    "context_walk",
    "tool_action_started",
    "tool_action_started",
  ]);
  for (const line of lines) {
    const { version, ...entry } = JSON.parse(line) as Record<string, unknown>;
    expect(version).toBe(ENFORCEMENT_RECORD_FORMAT_VERSION);
    expect(enforcementRecordLine(entry)?.line).toBe(line);
  }
});

test("flooding the actions' series never deletes or changes a file of the denials and shell starts or of the tool calls", () => {
  const { recorder, read, readTools, readActions, files } = setup({
    limits: SERIES_LIMITS,
  });
  recorder.record(DENIAL);
  recorder.record(START);
  recorder.record(TOOL_CALL);
  const before = read(1);
  const beforeTools = readTools(1);
  // Each action fills a file of its own at these limits: 50 rotations.
  for (let index = 0; index < 50; index += 1) {
    expect(recorder.record(PATH_ACTION)).toBeUndefined();
  }
  expect(read(1)).toBe(before);
  expect(readTools(1)).toBe(beforeTools);
  // Only the newest files of the actions' series are kept, as many as its
  // own limit says, and not the limit of the other series.
  expect(files()).toEqual([
    "enforcement-00000001.jsonl",
    "enforcement-actions-00000048.jsonl",
    "enforcement-actions-00000049.jsonl",
    "enforcement-actions-00000050.jsonl",
    "enforcement-tool-calls-00000001.jsonl",
  ]);
  expect(SERIES_LIMITS.maxActionFiles).not.toBe(SERIES_LIMITS.maxFiles);
  expect(readActions(50)).toBe(`${PATH_ACTION_LINE}\n`);
});

test("every kind of record is classified into exactly one series, so a kind added later is routed on purpose", () => {
  // Both tables are total over the kinds of `EnforcementRecord`: a kind
  // added to it does not compile here until a record of it and its series
  // are given, so no kind can reach the denials and shell starts by
  // default.
  const samples: Record<EnforcementRecord["kind"], EnforcementRecord> = {
    denied: DENIAL,
    shell_start_allowed: START,
    tool_call_allowed: TOOL_CALL,
    tool_action_started: PATH_ACTION,
    context_walk: WALK,
  };
  const expected: Record<
    EnforcementRecord["kind"],
    "records" | "tool_calls" | "actions"
  > = {
    denied: "records",
    shell_start_allowed: "records",
    tool_call_allowed: "tool_calls",
    tool_action_started: "actions",
    context_walk: "tool_calls",
  };
  const fileOf = {
    records: enforcementRecordFileName,
    tool_calls: enforcementToolCallFileName,
    actions: enforcementActionFileName,
  } as const;
  for (const kind of Object.keys(samples) as EnforcementRecord["kind"][]) {
    const { recorder, folder, files } = setup();
    expect(recorder.record(samples[kind]), kind).toBeUndefined();
    // One record, one file: the kind went to one series and to no other.
    const name = fileOf[expected[kind]](1);
    expect(files(), kind).toEqual([name]);
    const line = readFileSync(path.join(folder, name), "utf8");
    expect(JSON.parse(line.trimEnd()), kind).toHaveProperty("kind", kind);
  }
});

// The actions' series of its own (Project Manager decision of 2026-12-14):
// ordinary read traffic can no longer rotate the action records away.

test("read calls, refused attempts, and walks that fill and rotate the tool calls' series leave the actions' series untouched", () => {
  const { recorder, readTools, readActions, files } = setup({
    limits: SERIES_LIMITS,
  });
  recorder.record(PATH_ACTION);
  recorder.record(COMMAND_ACTION);
  const actionFiles = () =>
    files().filter((name) => name.startsWith("enforcement-actions-"));
  const before = actionFiles().map((name) => [
    name,
    readActions(Number(/(\d{8})/u.exec(name)?.[1])),
  ]);
  expect(before).toEqual([
    [enforcementActionFileName(1), `${PATH_ACTION_LINE}\n`],
    [enforcementActionFileName(2), `${COMMAND_ACTION_LINE}\n`],
  ]);
  // The cheapest flood: a call refused because its subject could not be
  // recorded, which leaves one `record_refused` line each; and ordinary
  // reads and walks.
  const refused = Object.freeze({
    ...TOOL_CALL,
    tool: "run_command",
    capability: "terminal.execute",
    path: null,
    result: "record_refused",
  }) as ToolCallRecord;
  for (let index = 0; index < 40; index += 1) {
    expect(recorder.record(refused)).toBeUndefined();
    expect(recorder.record(TOOL_CALL)).toBeUndefined();
    expect(recorder.record(WALK)).toBeUndefined();
  }
  // The tool calls' series rotated many times and kept its newest 2 files.
  const toolFiles = files().filter((name) =>
    name.startsWith("enforcement-tool-calls-"),
  );
  expect(toolFiles).toHaveLength(SERIES_LIMITS.maxFiles);
  expect(Number(/(\d{8})/u.exec(toolFiles.at(-1) ?? "")?.[1])).toBeGreaterThan(
    50,
  );
  expect(readTools(Number(/(\d{8})/u.exec(toolFiles.at(-1) ?? "")?.[1]))).toBe(
    `${WALK_LINE}\n`,
  );
  // Every action record is still there, byte for byte.
  expect(
    actionFiles().map((name) => [
      name,
      readActions(Number(/(\d{8})/u.exec(name)?.[1])),
    ]),
  ).toEqual(before);
});

test("the actions' series rotates on its own size and keeps its own number of files, which the other series' limits never change", () => {
  const limits: EnforcementRecordLimits = Object.freeze({
    // The denials and the tool calls never rotate here, and keep one file.
    maxFileBytes: 1024 * 1024,
    maxFiles: 1,
    // Exactly two lines of `PATH_ACTION` fill a file of the actions.
    maxActionFileBytes: (PATH_ACTION_LINE.length + 1) * 2,
    maxActionFiles: 3,
    maxRecordBytes: ENFORCEMENT_RECORD_LIMITS.maxRecordBytes,
  });
  const spy = spyFileSystem();
  const first = setup({ limits, fileSystem: spy.fileSystem });
  // Five tool calls are longer than an actions' file, and stay in one file.
  for (let index = 0; index < 5; index += 1) {
    first.recorder.record(TOOL_CALL);
  }
  const closed = new Map<number, string>();
  for (let index = 0; index < 9; index += 1) {
    expect(first.recorder.record(PATH_ACTION)).toBeUndefined();
    if (index % 2 === 1) {
      closed.set((index + 1) / 2, first.readActions((index + 1) / 2));
    }
  }
  // Files 1 to 5, two actions each and one in the last; only the newest 3
  // are kept, although the other series keep 1.
  expect(first.files()).toEqual([
    enforcementActionFileName(3),
    enforcementActionFileName(4),
    enforcementActionFileName(5),
    enforcementToolCallFileName(1),
  ]);
  for (const sequence of [3, 4]) {
    expect(first.readActions(sequence)).toBe(
      `${PATH_ACTION_LINE}\n${PATH_ACTION_LINE}\n`,
    );
    expect(first.readActions(sequence)).toBe(closed.get(sequence));
    expect(statSync(first.actionFile(sequence)).size).toBe(
      limits.maxActionFileBytes,
    );
  }
  expect(first.readActions(5)).toBe(`${PATH_ACTION_LINE}\n`);
  expect(first.readTools(1)).toBe(`${TOOL_CALL_LINE}\n`.repeat(5));
  // The full file is flushed before it is closed at each rotation.
  const closes = spy.named("closeSync").map((call) => call.args[0]);
  const flushes = spy.named("fsyncSync").map((call) => call.args[0]);
  for (const fd of closes) {
    expect(flushes).toContain(fd);
  }
  first.recorder.close();

  // A later recorder appends to the newest file that is not full, and moves
  // past a file of exactly the actions' bound.
  const second = setup({ root: first.root, limits });
  second.recorder.record(COMMAND_ACTION);
  expect(second.readActions(5)).toBe(
    `${PATH_ACTION_LINE}\n${COMMAND_ACTION_LINE}\n`,
  );
  second.recorder.record(PATH_ACTION);
  expect(second.files()).toEqual([
    enforcementActionFileName(4),
    enforcementActionFileName(5),
    enforcementActionFileName(6),
    enforcementToolCallFileName(1),
  ]);
  expect(second.readActions(6)).toBe(`${PATH_ACTION_LINE}\n`);
});

test("after a restart, a newest file of the actions above the other series' file bound but below the actions' own is appended to, and a file of the tool calls of that size is moved past", () => {
  const limits: EnforcementRecordLimits = Object.freeze({
    // Two tool calls fill a file of the other series; a file of the actions
    // holds eight actions, so it may grow past that bound.
    maxFileBytes: (TOOL_CALL_LINE.length + 1) * 2,
    maxFiles: 5,
    maxActionFileBytes: (PATH_ACTION_LINE.length + 1) * 8,
    maxActionFiles: 3,
    maxRecordBytes: ENFORCEMENT_RECORD_LIMITS.maxRecordBytes,
  });
  const first = setup({ limits });
  for (let index = 0; index < 4; index += 1) {
    expect(first.recorder.record(PATH_ACTION)).toBeUndefined();
  }
  // Four actions in one file, larger than a file of the other series holds.
  expect(first.files()).toEqual([enforcementActionFileName(1)]);
  expect(statSync(first.actionFile(1)).size).toBeGreaterThan(
    limits.maxFileBytes,
  );
  expect(statSync(first.actionFile(1)).size).toBeLessThan(
    limits.maxActionFileBytes,
  );
  first.recorder.close();
  // A file of the tool calls of three lines, larger than its series' bound,
  // as an earlier run with a larger bound left it.
  const tools = `${TOOL_CALL_LINE}\n`.repeat(3);
  writeFileSync(first.toolFile(1), tools);
  expect(statSync(first.toolFile(1)).size).toBeGreaterThan(limits.maxFileBytes);

  // The next recorder appends an action to the partly filled file of the
  // actions, measured against the actions' own bound, and starts no file.
  const second = setup({ root: first.root, limits });
  expect(second.recorder.record(COMMAND_ACTION)).toBeUndefined();
  expect(second.files()).toEqual([
    enforcementActionFileName(1),
    enforcementToolCallFileName(1),
  ]);
  expect(second.readActions(1)).toBe(
    `${PATH_ACTION_LINE}\n`.repeat(4) + `${COMMAND_ACTION_LINE}\n`,
  );
  // A tool call moves past its series' file of the same kind of size, which
  // stays as it is.
  expect(second.recorder.record(TOOL_CALL)).toBeUndefined();
  expect(second.files()).toEqual([
    enforcementActionFileName(1),
    enforcementToolCallFileName(1),
    enforcementToolCallFileName(2),
  ]);
  expect(second.readTools(1)).toBe(tools);
  expect(second.readTools(2)).toBe(`${TOOL_CALL_LINE}\n`);
});

test("the actions' series fails on its own: an action whose file cannot be opened fails closed, the other series go on, and failing tool calls never fail an action", () => {
  let time = 1000;
  const failing = { actions: true, tools: false };
  const spy = spyFileSystem({
    openSync: (file, flags, mode) => {
      const name = path.basename(file);
      if (
        (failing.actions && name.startsWith("enforcement-actions-")) ||
        (failing.tools && name.startsWith("enforcement-tool-calls-"))
      ) {
        throw errno("EMFILE");
      }
      return nodeRecorderFileSystem.openSync(file, flags, mode);
    },
  });
  const { recorder, read, readTools, readActions, logs } = setup({
    fileSystem: spy.fileSystem,
    now: () => time,
    platform: "win32",
  });
  const actionOpens = () =>
    spy
      .named("openSync")
      .filter((call) =>
        path.basename(String(call.args[0])).startsWith("enforcement-actions-"),
      ).length;
  expect(failureOf(() => recorder.record(PATH_ACTION))).toBe("open_failed");
  expect(failureOf(() => recorder.record(PATH_ACTION))).toBe("open_failed");
  expect(logs).toEqual([recordFailureMessage("open_failed")]);
  // The denials, the shell starts, and the tool calls go on, and log
  // nothing.
  expect(recorder.record(DENIAL)).toBeUndefined();
  expect(recorder.record(START)).toBeUndefined();
  expect(recorder.record(TOOL_CALL)).toBeUndefined();
  expect(logs).toEqual([recordFailureMessage("open_failed")]);
  // A third action within the wait still tries to write, and fails closed.
  expect(failureOf(() => recorder.record(COMMAND_ACTION))).toBe("open_failed");
  expect(actionOpens()).toBe(3);
  // The actions write again, and log it once.
  failing.actions = false;
  expect(recorder.record(COMMAND_ACTION)).toBeUndefined();
  expect(logs).toEqual([
    recordFailureMessage("open_failed"),
    RECORDS_WRITTEN_AGAIN_MESSAGE,
  ]);
  expect(readActions(1)).toBe(`${COMMAND_ACTION_LINE}\n`);
  expect(read(1)).toBe(`${DENIAL_LINE}\n${START_LINE}\n`);
  expect(readTools(1)).toBe(`${TOOL_CALL_LINE}\n`);

  // And the other way: the tool calls fail and wait, and an action still
  // writes at once, without a log of its own.
  recorder.close();
  failing.tools = true;
  const other = setup({
    fileSystem: spy.fileSystem,
    now: () => time,
    platform: "win32",
  });
  expect(failureOf(() => other.recorder.record(TOOL_CALL))).toBe("open_failed");
  expect(failureOf(() => other.recorder.record(TOOL_CALL))).toBe("open_failed");
  time += 1;
  expect(failureOf(() => other.recorder.record(TOOL_CALL))).toBe("open_failed");
  expect(other.recorder.record(PATH_ACTION)).toBeUndefined();
  expect(other.readActions(1)).toBe(`${PATH_ACTION_LINE}\n`);
  expect(other.logs).toEqual([recordFailureMessage("open_failed")]);
});

test("a recorder that starts with files of all three series appends each kind to the newest file of its own series, and deletes old files of that series only", () => {
  const limits: EnforcementRecordLimits = Object.freeze({
    maxFileBytes: 1024 * 1024,
    maxFiles: 2,
    maxActionFileBytes: 1024 * 1024,
    maxActionFiles: 3,
    maxRecordBytes: ENFORCEMENT_RECORD_LIMITS.maxRecordBytes,
  });
  const root = dataFolder();
  const folder = path.join(root, ENFORCEMENT_RECORD_FOLDER);
  mkdirSync(folder, { recursive: true });
  // Files as earlier runs left them: each series beyond its bound, and names
  // of no series.
  const existing = new Map<string, string>();
  for (const sequence of [1, 2, 3]) {
    existing.set(enforcementRecordFileName(sequence), `${DENIAL_LINE}\n`);
  }
  for (const sequence of [4, 5, 6]) {
    existing.set(enforcementToolCallFileName(sequence), `${TOOL_CALL_LINE}\n`);
  }
  for (const sequence of [2, 3, 4, 5, 6]) {
    existing.set(enforcementActionFileName(sequence), `${PATH_ACTION_LINE}\n`);
  }
  existing.set("enforcement-actions-7.jsonl", "other\n");
  existing.set("enforcement-actions-000000008.jsonl", "other\n");
  existing.set("notes.txt", "other\n");
  for (const [name, content] of existing) {
    writeFileSync(path.join(folder, name), content);
  }
  const unchanged = (names: readonly string[]) => {
    for (const name of names) {
      expect(readFileSync(path.join(folder, name), "utf8"), name).toBe(
        existing.get(name),
      );
    }
  };
  const others = [
    "enforcement-actions-7.jsonl",
    "enforcement-actions-000000008.jsonl",
    "notes.txt",
  ];
  const run = setup({ root, limits });

  // An action opens its own series only, appends to its newest file, and
  // keeps that series' newest 3 files.
  expect(run.recorder.record(COMMAND_ACTION)).toBeUndefined();
  expect(run.readActions(6)).toBe(
    `${PATH_ACTION_LINE}\n${COMMAND_ACTION_LINE}\n`,
  );
  expect(run.files()).toEqual(
    [
      enforcementRecordFileName(1),
      enforcementRecordFileName(2),
      enforcementRecordFileName(3),
      enforcementActionFileName(4),
      enforcementActionFileName(5),
      enforcementActionFileName(6),
      enforcementToolCallFileName(4),
      enforcementToolCallFileName(5),
      enforcementToolCallFileName(6),
      ...others,
    ].sort(),
  );
  unchanged([
    enforcementRecordFileName(1),
    enforcementRecordFileName(2),
    enforcementRecordFileName(3),
    enforcementToolCallFileName(4),
    enforcementToolCallFileName(5),
    enforcementToolCallFileName(6),
    enforcementActionFileName(4),
    enforcementActionFileName(5),
    ...others,
  ]);

  // A tool call, and then a denial, do the same in their own series.
  expect(run.recorder.record(TOOL_CALL)).toBeUndefined();
  expect(run.readTools(6)).toBe(`${TOOL_CALL_LINE}\n${TOOL_CALL_LINE}\n`);
  expect(run.recorder.record(DENIAL)).toBeUndefined();
  expect(run.read(3)).toBe(`${DENIAL_LINE}\n${DENIAL_LINE}\n`);
  expect(run.files()).toEqual(
    [
      enforcementRecordFileName(2),
      enforcementRecordFileName(3),
      enforcementActionFileName(4),
      enforcementActionFileName(5),
      enforcementActionFileName(6),
      enforcementToolCallFileName(5),
      enforcementToolCallFileName(6),
      ...others,
    ].sort(),
  );
  unchanged([
    enforcementRecordFileName(2),
    enforcementToolCallFileName(5),
    enforcementActionFileName(4),
    enforcementActionFileName(5),
    ...others,
  ]);
  expect(run.readActions(6)).toBe(
    `${PATH_ACTION_LINE}\n${COMMAND_ACTION_LINE}\n`,
  );
});

test("files of the layout before the actions had a series of their own stay as they are: their action lines are never moved, and go with the tool calls' files", () => {
  // A file of the tool calls as a build before this series wrote it, with
  // action lines between the calls.
  const root = dataFolder();
  const folder = path.join(root, ENFORCEMENT_RECORD_FOLDER);
  mkdirSync(folder, { recursive: true });
  const old =
    `${TOOL_CALL_LINE}\n${PATH_ACTION_LINE}\n` +
    `${COMMAND_ACTION_LINE}\n${TOOL_CALL_LINE}\n`;
  writeFileSync(path.join(folder, enforcementToolCallFileName(1)), old);

  const first = setup({ root });
  // A new action starts the actions' series at 1; the old file is not
  // touched by it.
  expect(first.recorder.record(PATH_ACTION)).toBeUndefined();
  expect(first.files()).toEqual([
    enforcementActionFileName(1),
    enforcementToolCallFileName(1),
  ]);
  expect(first.readTools(1)).toBe(old);
  expect(first.readActions(1)).toBe(`${PATH_ACTION_LINE}\n`);
  // A tool call is appended after the old lines, which stay byte for byte,
  // and each still reads as the line it was.
  expect(first.recorder.record(TOOL_CALL)).toBeUndefined();
  expect(first.readTools(1)).toBe(`${old}${TOOL_CALL_LINE}\n`);
  for (const line of first.readTools(1).trimEnd().split("\n")) {
    const { version, ...entry } = JSON.parse(line) as Record<string, unknown>;
    expect(version).toBe(ENFORCEMENT_RECORD_FORMAT_VERSION);
    expect(enforcementRecordLine(entry)?.line).toBe(line);
  }
  first.recorder.close();

  // The old action lines are deleted with their file when the tool calls'
  // series rotates past it, as every line of that series is; the actions'
  // series is not touched by it.
  const second = setup({ root, limits: SERIES_LIMITS });
  for (let index = 0; index < 3; index += 1) {
    expect(second.recorder.record(TOOL_CALL)).toBeUndefined();
  }
  expect(second.files()).toEqual([
    enforcementActionFileName(1),
    enforcementToolCallFileName(3),
    enforcementToolCallFileName(4),
  ]);
  expect(second.readActions(1)).toBe(`${PATH_ACTION_LINE}\n`);
});

test("on macOS and Linux a file of each of the three series is created for its owner only, restricted again when reopened, and its folder entry flushed", () => {
  for (const platform of ["linux", "darwin"] as const) {
    const spy = spyFileSystem({
      // Windows cannot open a folder; this test runs everywhere.
      openSync: (file, flags, mode) =>
        flags === "r" ? -1 : nodeRecorderFileSystem.openSync(file, flags, mode),
      fsyncSync: (fd) =>
        fd === -1 ? undefined : nodeRecorderFileSystem.fsyncSync(fd),
      closeSync: (fd) =>
        fd === -1 ? undefined : nodeRecorderFileSystem.closeSync(fd),
      fchmodSync: () => undefined,
    });
    const { recorder, root, folder } = setup({
      fileSystem: spy.fileSystem,
      platform,
    });
    recorder.record(START);
    recorder.record(TOOL_CALL);
    recorder.record(PATH_ACTION);
    const created = spy
      .named("openSync")
      .filter((call) => String(call.args[0]).endsWith(".jsonl"));
    expect(created.map((call) => path.basename(String(call.args[0])))).toEqual([
      enforcementRecordFileName(1),
      enforcementToolCallFileName(1),
      enforcementActionFileName(1),
    ]);
    for (const call of created) {
      expect(call.args[1]).toBe(enforcementRecordFileFlags(platform, true));
      expect(call.args[2]).toBe(0o600);
    }
    expect(spy.named("fchmodSync").map((call) => call.args[1])).toEqual([
      0o600, 0o600, 0o600,
    ]);
    expect(spy.named("chmodSync").map((call) => call.args)).toEqual([
      [folder, 0o700],
      [folder, 0o700],
      [folder, 0o700],
    ]);
    // The folder is opened and flushed once for each new file.
    expect(
      spy.named("openSync").filter((call) => call.args[1] === "r"),
    ).toHaveLength(3);
    recorder.close();

    const again = spyFileSystem({
      fchmodSync: () => undefined,
      chmodSync: () => undefined,
    });
    const second = setup({ fileSystem: again.fileSystem, platform, root });
    second.recorder.record(DENIAL);
    second.recorder.record(TOOL_CALL);
    second.recorder.record(COMMAND_ACTION);
    expect(again.named("fchmodSync").map((call) => call.args[1])).toEqual([
      0o600, 0o600, 0o600,
    ]);
    expect(
      again
        .named("openSync")
        .filter((call) => String(call.args[0]).endsWith(".jsonl"))
        .map((call) => call.args[1]),
    ).toEqual([
      enforcementRecordFileFlags(platform, false),
      enforcementRecordFileFlags(platform, false),
      enforcementRecordFileFlags(platform, false),
    ]);
  }
});

test("a kind named after a property of Object.prototype is refused and counts for the denials and shell starts", () => {
  for (const kind of [
    "constructor",
    "toString",
    "__proto__",
    "hasOwnProperty",
  ]) {
    const { recorder, logs } = setup();
    const entry = JSON.parse(`{"kind":${JSON.stringify(kind)}}`) as unknown;
    expect(
      failureOf(() => recorder.record(entry as never)),
      kind,
    ).toBe("record_invalid");
    expect(logs, kind).toEqual([recordFailureMessage("record_invalid")]);
    // The tool calls and the actions never failed; the denials log their
    // recovery.
    expect(recorder.record(TOOL_CALL)).toBeUndefined();
    expect(recorder.record(PATH_ACTION)).toBeUndefined();
    expect(logs, kind).toHaveLength(1);
    expect(recorder.record(DENIAL)).toBeUndefined();
    expect(logs, kind).toEqual([
      recordFailureMessage("record_invalid"),
      RECORDS_WRITTEN_AGAIN_MESSAGE,
    ]);
  }
});
