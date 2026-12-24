// The local append-only recorder of the permission enforcement point (#37,
// first slice; decision of the Project Manager of 2026-11-25: local first,
// cloud later). It keeps every record of the enforcement point on this
// device, in JSON Lines files in a folder of its own inside the local data
// folder of the device key and the repository links (Project Manager
// decision of 2026-11-25): `%LOCALAPPDATA%\MyManDev` on Windows, which a
// roaming profile never copies, and the data folder (`userData`) on macOS
// and Linux, which does not roam. The caller gives the folder as a function
// (file-recorder-system.ts): it is resolved whenever a file is opened, and
// a folder that cannot be resolved fails the record. An upload to the
// server comes in a later slice; nothing here leaves the device.
//
// - Format. One record per line, UTF-8, ending with "\n": a JSON object
//   whose first field is `version` (`ENFORCEMENT_RECORD_FORMAT_VERSION`),
//   followed by the fields of the record in a fixed order, with U+2028 and
//   U+2029 escaped as well (still the same JSON). A record is validated
//   before it is written, and anything that is not exactly a `DenialRecord`,
//   a `ShellStartRecord`, a `ToolCallRecord` (tool-call-record.ts; IDs,
//   closed vocabularies, times, and a tool call's path relative to the
//   repository), a `ToolActionRecord` (tool-action-record.ts; IDs, closed
//   vocabularies, a time, the subject of the action: a path relative to
//   the repository, or at most 1 KiB of a command's text, whether that
//   text was cut, and whether it is escaped, and for a push where its
//   commits go, `destination`: a remote's name and a branch ref of the
//   rules of git-push-destination.ts, which a line of
//   `DESTINATION_CAPABILITY` must hold and no other line may), or a
//   `ContextWalkRecord` (context-walk-record.ts; IDs, a result code, counts
//   within the bounds of the file list, at least one folder, a flag, and a
//   time) is refused, an unexpected field included. A tool call's path with
//   a lone surrogate or a character that a reader would not see
//   (`isInvisibleCharacter` of tool-action-record.ts: `\p{Cf}`, the bidi
//   overrides and the BOM included, `\p{DI}`, and U+2028 and U+2029) is
//   refused too, and the dispatcher records such a path as null. An action's
//   subject is refused with a lone surrogate, and with such a character
//   written as it is: a subject whose text holds one is written in the
//   escaped form of `escapeSubjectText` and says so (`subjectEscaped`;
//   Project Manager decisions of 2026-12-14 and 2026-12-23), and the
//   recorder takes it only in exactly that form, by the set of its own
//   engine's Unicode version. A tool call, an action, and a shell start hold
//   the ID of their call (`callId`, exactly of `TOOL_CALL_ID_PATTERN`;
//   Project Manager decisions of 2026-12-23 on #36), the same in every line
//   of one call, and a line of these kinds without one is refused; a denial
//   and a walk hold none.
// - Versions (Project Manager decision of 2026-11-26). The version changes
//   only when a field of an existing kind is added, removed, or changes its
//   meaning. A new kind is added under the same version, and the lines of
//   the kinds before it never change; a reader skips a kind that it does not
//   know. A value may be added to a closed list of an existing kind (the
//   result codes of a tool call, the denial reasons, the capability names)
//   under the same version, and a reader accepts a value that it does not
//   know. So `tool_call_allowed` (#37, Project Manager decision of
//   2026-11-26), `context_walk` (#366), and `tool_action_started` (#36, #37,
//   Project Manager decision of 2026-12-07) were added as lines of version
//   1, and the lines written before them keep their meaning. The field
//   `subjectEscaped` of `tool_action_started` (Project Manager decision of
//   2026-12-23) raised the version to 2, for every line written since, of
//   every kind. A line of version 1 stays readable: its fields are those of
//   version 2 without `subjectEscaped` and `callId`, and its subject is
//   never escaped, since version 1 refused a format character, so a reader
//   takes a missing `subjectEscaped` as false. A file may hold lines of both
//   versions, and a reader tells them apart by `version`. The field `callId`
//   of `tool_call_allowed` and `tool_action_started`, and then of
//   `shell_start_allowed` (Project Manager decisions of 2026-12-23 on #36),
//   joined version 2 before any release had written a line of version 2, so
//   the version stayed 2. Within version 2, `callId` is required on those
//   three kinds; a line of version 1 has none. The only version-2 lines of
//   those kinds without it were written by development builds of `develop`
//   after #444, which introduced version 2: a tool call or an action before
//   the change that added the call ID (#36), and a shell start before the
//   later change that added it to the shell start (#36); no release wrote
//   one. `version` does not tell such a line apart, so a reader checks for
//   the field, and reads such a line as it reads a version-1 line of the
//   kind: no ID, a tool call and an action matched by the run and the tool,
//   and a shell start paired with the next `run_command` of its run by the
//   time. A push's `destination` (Project Manager decision of 2026-12-23 on
//   #36) joined version 2 the same way, after `callId` and still before any
//   release: within version 2 a `tool_action_started` line of `git.push`
//   holds it, and a line of version 1 has none. The only version-2 lines of
//   a push without it were written by development builds of `develop` before
//   the change that added it, so a reader checks for the field here as well.
// - Three series (Project Manager decisions of 2026-11-26 and 2026-12-14).
//   The denials and the shell starts are written to
//   `enforcement-<8 digits>.jsonl`, the allowed tool calls and the walks of
//   a run's context (#366) to `enforcement-tool-calls-<8 digits>.jsonl`, and
//   the actions about to happen (#36, #37) to
//   `enforcement-actions-<8 digits>.jsonl`, in the same folder. Each series
//   has its own open file, numbering, rotation, limits, size tracking, wait
//   after failures, and logs, so that tool calls never rotate a denial, a
//   shell start, or an action away, and actions never rotate a denial or a
//   shell start away. Files of the layout before the actions had a series of
//   their own are left as they are: the action lines already in
//   `enforcement-tool-calls-*` stay there, and go with that series' files.
// - Append only. A file is opened in append mode and never truncated, and
//   each record is written with one write call. A write that fails or is
//   cut short drops the file; a file that does not end with "\n" is never
//   appended to again, so a torn line is never followed by another line in
//   the same file.
// - Still in place. Before each write, the open file must still be the file
//   at its path: linked (`nlink`), a regular file, and with the same file ID
//   and device as the path (`lstat`). A file that was deleted, with its
//   folder or alone, or renamed and replaced, is dropped, and the record
//   goes to the folder and the file opened again, which are created anew.
//   After the flush of a shell start or of an action about to happen, the
//   file is checked again, and a file that is no longer in place fails the
//   record (`write_failed`).
// - Durability. The record of an allowed shell start, and of an action that
//   a tool is about to take, is flushed to disk (`fsync`) before `record`
//   returns, and so are the lines written before it in its file; then the
//   open file of each other series is flushed too, ignoring an error, which
//   never fails the action, and only when a line was written to it since its
//   last flush, so that an action never pays for a flush of a file with
//   nothing pending. Each flush is synchronous on the main process. Measured
//   on one Windows machine, and nowhere else: an action's record costs
//   1.24 ms against 0.077 ms for a tool call, about sixteen times, and the
//   second flush that is now left out cost about 0.25 ms, roughly 17 per cent
//   of what an action cost before. So moving the recorder off the main
//   process should be considered before the write tools ship.
//   A denial, an allowed
//   tool call, and a walk reach the operating system with their write call,
//   which a crash of the application does not undo, and reach the disk with
//   the next shell start, the next rotation of their series, or when their
//   file is dropped or closed. Default until the Project Manager decides
//   (#450): a denial loop of a misbehaving executor, or the many reads of an
//   agent, then do not flush once for every record on the main process.
// - Rotation. A file of the denials and shell starts or of the tool calls
//   holds at most `maxFileBytes`, and a file of the actions at most
//   `maxActionFileBytes`. A record that does not fit starts the next
//   numbered file of its series, and only the newest `maxFiles` files of
//   each of the first two series, and the newest `maxActionFiles` files of
//   the actions, are kept: the older ones of that series are deleted. A
//   closed file's content is never changed, and a file is never renamed.
//   Defaults until the Project Manager decides (#450): 2 MiB per file and 5
//   files for the denials and shell starts and for the tool calls, so at most
//   10 MiB for each, and 2 MiB per file and 20 files for the actions, so at
//   most 40 MiB for them, and 60 MiB together.
// - Failure. A record that cannot be written, of any kind, makes `record`
//   throw an `EnforcementRecordError` with a code from a closed list, so that
//   the enforcement point denies an allowed shell start (`record_failed`),
//   the tool dispatcher refuses an allowed tool call and an action about to
//   happen (`record_failed`), and
//   the context builder leaves the repository out of a run's context
//   (`unavailable`). The next record opens the folder again; after two
//   failures of its series in a row, a denial, a tool call, or a walk within
//   `ENFORCEMENT_RECORD_RETRY_MS` of the last attempt fails at once with the
//   last code, but a shell start and an action about to happen always try to
//   write, so no record of the actions' series ever waits. A failure of one
//   series never fails or delays a record of another. A newest file that
//   can never be appended to (a folder, a read-only file, a link, a file of
//   another owner) is left as it is, and the next numbered file is started.
//   It never throws anything else, and nothing it does can stop the main
//   process. A file that cannot be deleted at rotation does not fail the
//   record; it is deleted at a later rotation.
// - Permissions. The folder must be a folder, not a link, and is set to its
//   owner only (0o700) whenever it is opened, and each file is readable and
//   writable by its owner only (0o600) on macOS and Linux, where a file is
//   opened with `O_NOFOLLOW`, so a link at a file's name is never followed.
//   Windows ignores these modes, and has no `O_NOFOLLOW`: the files inherit
//   the access rules of the local data folder in the person's profile, a
//   folder link or junction is refused by its `lstat`, and a file link is
//   refused by the check that the open file is the file at its path.
// - Logs. Fixed text with a failure code at most, for each series once when
//   it starts failing and once when it writes again: never a record, an ID,
//   or a path. A record that is refused before it is validated counts for
//   the series that its own `kind` names, so that a refusal never marks a
//   healthy series as failing or logs a recovery for one; a value whose kind
//   cannot be read counts for the denials and shell starts.
//
// The single-instance lock (data-folder.ts) keeps every other instance of
// the application from writing to the same folder.
import * as fs from "node:fs";
import path from "node:path";
import {
  AgentIdSchema,
  CapabilitySchema,
  ProviderConnectionIdSchema,
  RepositoryIdSchema,
  RunIdSchema,
  UtcTimestampSchema,
} from "@mymandev/protocol";
import * as z from "zod";
import { isBranchRef, REMOTE_NAME } from "../tools/git-push-destination.ts";
import { REPOSITORY_FILE_LIST_LIMITS } from "../tools/repository-files.ts";
import { parseRepositoryPath } from "../tools/repository-path.ts";
import { CONTEXT_WALK_RECORD_RESULTS } from "./context-walk-record.ts";
import {
  ENFORCEMENT_DENIAL_REASONS,
  type EnforcementRecord,
  type EnforcementRecorder,
} from "./enforcement.ts";
import {
  DESTINATION_CAPABILITY,
  escapeSubjectText,
  holdsInvisibleCharacter,
  MAX_RECORDED_COMMAND_BYTES,
  TOOL_ACTION_SUBJECT_KINDS,
  type ToolActionSubjectKind,
  unescapeSubjectText,
} from "./tool-action-record.ts";
import {
  isRecordablePathText,
  TOOL_CALL_ID_PATTERN,
  TOOL_CALL_RECORD_RESULTS,
  TOOL_NAME_PATTERN,
} from "./tool-call-record.ts";

/** The folder of the record files, inside the local data folder. */
export const ENFORCEMENT_RECORD_FOLDER = "enforcement-records";

/**
 * The format version of a line; the first field of every line. Version 2
 * (Project Manager decision of 2026-12-23) adds `subjectEscaped` to
 * `tool_action_started`, and widens the characters that make a tool
 * call's path null from `\p{Cf}` to the set of `INVISIBLE_CHARACTER`.
 * Apart from that, the lines of every other kind are those of version 1,
 * with the new number. A line of version 1 may therefore hold a
 * default-ignorable character or a line or paragraph separator as it is,
 * in an action's subject or a tool call's path. Before any release wrote a
 * line of version 2, the version also gained `callId` in
 * `tool_call_allowed`, `tool_action_started`, and `shell_start_allowed`
 * (Project Manager decisions of 2026-12-23 on #36), so it stayed 2: a line
 * of these kinds that a release writes under version 2 always holds it, and
 * a line of version 1 never does. The same holds for a push's `destination`
 * in `tool_action_started` (Project Manager decision of 2026-12-23 on #36),
 * which joined version 2 after `callId` and still before any release.
 */
export const ENFORCEMENT_RECORD_FORMAT_VERSION = 2;

/**
 * The bounds of the records: the bytes of one file and the number of files
 * kept, of the denials and shell starts and, each on its own, of the tool
 * calls (`maxFileBytes`, `maxFiles`); the same of the actions about to
 * happen, a series with limits of its own (`maxActionFileBytes`,
 * `maxActionFiles`; Project Manager decision of 2026-12-14); and the bytes
 * of one line, of any series (`maxRecordBytes`).
 */
export interface EnforcementRecordLimits {
  readonly maxFileBytes: number;
  readonly maxFiles: number;
  readonly maxActionFileBytes: number;
  readonly maxActionFiles: number;
  readonly maxRecordBytes: number;
}

/**
 * Defaults until the Project Manager decides (#450). For the denials and shell
 * starts, and for the tool calls, each on its own: a file holds at most
 * 2 MiB, about 6,300 to 6,500 denials, 7,700 shell starts, or 5,100 tool
 * calls, and the newest 5 files are kept, so each of the two series takes
 * at most 10 MiB. For the actions about to happen: a file holds at most
 * 2 MiB as well, and the newest 20 files are kept, so the series takes at
 * most 40 MiB; all three take at most 60 MiB. No tool call, refused
 * attempt, walk, or denial can rotate an action away, only later actions:
 * about 89,000 short ones (a line of about 470 bytes), about 11,900 writes
 * with the longest paths of CJK characters (about 3,530 bytes), or about
 * 6,300 of the longest lines (about 6,620 bytes), a command of control
 * characters, or a path of line separators (U+2028) or of format
 * characters, which the line writes as 6 bytes each, a path's characters in
 * their escaped form (`escapeSubjectText`). The call's ID (`callId`) takes
 * 48 bytes of every action's, every tool call's, and every shell start's
 * line. A push's destination takes 37 bytes and its two texts of a push's
 * line, 378 at most: a push's line is about 520 bytes, so the series keeps
 * about 81,000 pushes, or about 46,900 with the longest destination and a
 * tool name of 64 characters (about 890 bytes). The dispatcher records an
 * action before the write deny list runs, so a write that the list refuses,
 * which changes nothing, still counts. A line holds at most 8 KiB, so that
 * an action's record holds the
 * longest path that a tool takes (`MAX_REPOSITORY_PATH_LENGTH`, 1,024
 * UTF-16 code units, at most 6 bytes each as the line writes them) and the
 * longest command text that it holds (`MAX_RECORDED_COMMAND_BYTES`, 1 KiB
 * of UTF-8, at most 6 bytes each as the line writes them): about 6,670
 * bytes with a tool name of 64 characters, about 1,500 bytes below the
 * bound. A destination adds at most 378 bytes, to a line of `git.push`
 * only, so the longest line that the recorder takes is about 7,040 bytes,
 * about 1,150 below the bound: a line of `git.push` with the longest
 * destination and the longest command text as its subject, which no push
 * has, since a push's subject is `.`. A destination is never cut or
 * escaped: a push refuses one that its rules do not take before anything is
 * recorded. Escaping does not lengthen the longest line: a command's bound
 * counts its escapes, and an escaped path spends at most 6 bytes on a
 * UTF-16 code unit, as JSON does on a control character. A tool call's line
 * is shorter, about 3,550 bytes at most (a path of CJK characters, a tool
 * name of 64 characters, the capability `terminal.execute`, and the result
 * `repository_unavailable`): its path holds no character that the line
 * writes longer than 3 bytes, since the lexical path rules refuse the
 * control characters, `"`, and the backslash, and a path with a character
 * that a reader would not see, U+2028 and U+2029 included, is recorded as
 * null. A denial is about 320 to 335 bytes, and a shell start about 270
 * with its call's ID.
 */
export const ENFORCEMENT_RECORD_LIMITS: EnforcementRecordLimits = Object.freeze(
  {
    maxFileBytes: 2 * 1024 * 1024,
    maxFiles: 5,
    maxActionFileBytes: 2 * 1024 * 1024,
    maxActionFiles: 20,
    maxRecordBytes: 8 * 1024,
  },
);

/** A record file is readable and writable by its owner only. */
export const ENFORCEMENT_RECORD_FILE_MODE = 0o600;

/** The folder is for its owner only. */
export const ENFORCEMENT_RECORD_FOLDER_MODE = 0o700;

/**
 * After two failures of its series in a row, a denial, a tool call, or a
 * walk within this many milliseconds of the last attempt fails at once with
 * the last code, without touching the disk; a shell start and an action
 * about to happen always try to write, so the series of the actions never
 * waits. Default until the Project Manager decides (#450).
 */
export const ENFORCEMENT_RECORD_RETRY_MS = 1000;

/**
 * The name of a record file of the denials and shell starts: its number,
 * exactly 8 digits, so that two names never have the same number.
 */
const FILE_NAME = /^enforcement-(\d{8})\.jsonl$/u;

/**
 * The name of a record file of the allowed tool calls and the walks of a
 * run's context, a series of its own: its number, exactly 8 digits. Files
 * written before the actions had a series of their own hold action lines
 * too, which stay in them.
 */
const TOOL_CALL_FILE_NAME = /^enforcement-tool-calls-(\d{8})\.jsonl$/u;

/**
 * The name of a record file of the actions about to happen, a series of its
 * own (Project Manager decision of 2026-12-14): its number, exactly 8
 * digits. None of the three patterns matches a name of another series.
 */
const ACTION_FILE_NAME = /^enforcement-actions-(\d{8})\.jsonl$/u;

/** The highest file number; a later file fails with `open_failed`. */
export const ENFORCEMENT_RECORD_MAX_SEQUENCE = 99_999_999;

/**
 * The name of record file number `sequence` of the denials and shell starts,
 * 1 to the highest number.
 */
export function enforcementRecordFileName(sequence: number): string {
  return `enforcement-${String(sequence).padStart(8, "0")}.jsonl`;
}

/**
 * The name of record file number `sequence` of the allowed tool calls and
 * the walks, 1 to the highest number.
 */
export function enforcementToolCallFileName(sequence: number): string {
  return `enforcement-tool-calls-${String(sequence).padStart(8, "0")}.jsonl`;
}

/**
 * The name of record file number `sequence` of the actions about to happen,
 * 1 to the highest number.
 */
export function enforcementActionFileName(sequence: number): string {
  return `enforcement-actions-${String(sequence).padStart(8, "0")}.jsonl`;
}

/**
 * The errors of opening the newest file that waiting does not cure: it is a
 * folder, read-only, of another owner, a link (`O_NOFOLLOW`: `ELOOP`, or
 * `EMLINK` on FreeBSD), or gone. The next numbered file is started instead.
 */
const LASTING_OPEN_ERRORS: ReadonlySet<string> = new Set([
  "EACCES",
  "EPERM",
  "EISDIR",
  "ELOOP",
  "EMLINK",
  "ENOENT",
]);

function isLastingOpenError(error: unknown): boolean {
  try {
    const code: unknown =
      typeof error === "object" && error !== null
        ? (error as { code?: unknown }).code
        : undefined;
    return typeof code === "string" && LASTING_OPEN_ERRORS.has(code);
  } catch {
    return false;
  }
}

/**
 * The flags of a record file: read and append, and on macOS and Linux
 * `O_NOFOLLOW`, so that a link at its name is never followed. Windows has no
 * `O_NOFOLLOW`. A new file is created exclusively (`O_CREAT | O_EXCL`); an
 * existing file is opened without `O_CREAT`, so a file that vanished is never
 * created again by the reopen.
 */
export function enforcementRecordFileFlags(
  platform: NodeJS.Platform,
  create: boolean,
): number {
  const { O_APPEND, O_RDWR, O_CREAT, O_EXCL } = fs.constants;
  const noFollow = platform === "win32" ? 0 : (fs.constants.O_NOFOLLOW ?? 0);
  return O_APPEND | O_RDWR | noFollow | (create ? O_CREAT | O_EXCL : 0);
}

/**
 * Why a record was not written, a closed list:
 *
 * - `record_invalid`: the record is not a denial or a shell start of the
 *   enforcement point, a tool call or an action about to happen of the
 *   dispatcher, or a walk of the context builder, or it has another field.
 * - `record_too_large`: its line is longer than `maxRecordBytes`.
 * - `folder_unavailable`: the folder cannot be resolved, created, or
 *   listed.
 * - `open_failed`: no record file can be opened or created.
 * - `write_failed`: the write failed or was cut short.
 * - `sync_failed`: the record was written but could not be flushed to disk.
 * - `recorder_closed`: the recorder was closed at quit.
 */
export const ENFORCEMENT_RECORD_FAILURES = Object.freeze([
  "record_invalid",
  "record_too_large",
  "folder_unavailable",
  "open_failed",
  "write_failed",
  "sync_failed",
  "recorder_closed",
] as const);
export type EnforcementRecordFailure =
  (typeof ENFORCEMENT_RECORD_FAILURES)[number];

/** A record that was not written. Its message names no ID and no path. */
export class EnforcementRecordError extends Error {
  readonly code: EnforcementRecordFailure;

  constructor(code: EnforcementRecordFailure) {
    super(`The enforcement record was not written (${code}).`);
    this.name = "EnforcementRecordError";
    this.code = code;
  }
}

/** The fixed text logged when the recorder starts failing. */
export function recordFailureMessage(code: EnforcementRecordFailure): string {
  return `The enforcement records cannot be written (${code}).`;
}

/** The fixed text logged when the recorder writes again after a failure. */
export const RECORDS_WRITTEN_AGAIN_MESSAGE =
  "The enforcement records are written again.";

/** The fixed text logged when an old record file could not be deleted. */
export const OLD_FILE_NOT_DELETED_MESSAGE =
  "An old enforcement record file could not be deleted; it is deleted at a later rotation.";

/**
 * What the recorder reads of an open file. The file ID and the device are
 * read as `bigint`, so that a 64-bit file ID of Windows is compared exactly.
 */
export interface RecorderFileStat {
  readonly size: number;
  readonly nlink: number;
  readonly ino: bigint;
  readonly dev: bigint;
  readonly isFile: boolean;
}

/** What the recorder reads of a path, without following a link. */
export interface RecorderPathStat {
  readonly ino: bigint;
  readonly dev: bigint;
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly isSymbolicLink: boolean;
}

/**
 * The synchronous part of `node:fs` that the recorder uses. Tests pass a
 * wrapper that fails at a chosen step.
 */
export interface RecorderFileSystem {
  mkdirSync(
    folder: string,
    options: { recursive: true; mode: number },
  ): unknown;
  readdirSync(folder: string): string[];
  openSync(file: string, flags: string | number, mode?: number): number;
  fstatSync(fd: number): RecorderFileStat;
  lstatSync(target: string): RecorderPathStat;
  chmodSync(target: string, mode: number): void;
  readSync(
    fd: number,
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): number;
  writeSync(
    fd: number,
    buffer: Uint8Array,
    offset: number,
    length: number,
  ): number;
  fsyncSync(fd: number): void;
  fchmodSync(fd: number, mode: number): void;
  closeSync(fd: number): void;
  unlinkSync(file: string): void;
}

export const nodeRecorderFileSystem: RecorderFileSystem = Object.freeze({
  mkdirSync: (folder: string, options: { recursive: true; mode: number }) =>
    fs.mkdirSync(folder, options),
  readdirSync: (folder: string) => fs.readdirSync(folder),
  openSync: (file: string, flags: string | number, mode?: number) =>
    fs.openSync(file, flags, mode),
  fstatSync: (fd: number): RecorderFileStat => {
    const stat = fs.fstatSync(fd, { bigint: true });
    return {
      size: Number(stat.size),
      nlink: Number(stat.nlink),
      ino: stat.ino,
      dev: stat.dev,
      isFile: stat.isFile(),
    };
  },
  lstatSync: (target: string): RecorderPathStat => {
    const stat = fs.lstatSync(target, { bigint: true });
    return {
      ino: stat.ino,
      dev: stat.dev,
      isFile: stat.isFile(),
      isDirectory: stat.isDirectory(),
      isSymbolicLink: stat.isSymbolicLink(),
    };
  },
  chmodSync: (target: string, mode: number) => fs.chmodSync(target, mode),
  readSync: (
    fd: number,
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ) => fs.readSync(fd, buffer, offset, length, position),
  writeSync: (fd: number, buffer: Uint8Array, offset: number, length: number) =>
    fs.writeSync(fd, buffer, offset, length),
  fsyncSync: (fd: number) => fs.fsyncSync(fd),
  fchmodSync: (fd: number, mode: number) => fs.fchmodSync(fd, mode),
  closeSync: (fd: number) => fs.closeSync(fd),
  unlinkSync: (file: string) => fs.unlinkSync(file),
});

export interface FileEnforcementRecorderOptions {
  /**
   * The folder of the record files, resolved whenever a file is opened:
   * `ENFORCEMENT_RECORD_FOLDER` in the local data folder. A throw, or a
   * result that is not an absolute path, fails the record with
   * `folder_unavailable`.
   */
  readonly folder: () => string;
  /** `process.platform`. */
  readonly platform: NodeJS.Platform;
  /** Fixed text only. */
  readonly log: (message: string) => void;
  /** Defaults to `node:fs`. */
  readonly fileSystem?: RecorderFileSystem;
  /** Defaults to `ENFORCEMENT_RECORD_LIMITS`. */
  readonly limits?: EnforcementRecordLimits;
  /**
   * A monotonic clock in milliseconds, for the wait after failures.
   * Defaults to `performance.now`. A clock that throws or gives NaN makes no
   * denial wait: when it does so at a failure, no denial waits until the
   * next failure, and when it does so at a check, that denial does not wait.
   */
  readonly now?: () => number;
}

export interface FileEnforcementRecorder extends EnforcementRecorder {
  /**
   * Flushes and closes the open file of each series. Every later record
   * fails with `recorder_closed`. It never throws.
   */
  readonly close: () => void;
}

const DenialLineSchema = z.strictObject({
  kind: z.literal("denied"),
  reason: z.enum(ENFORCEMENT_DENIAL_REASONS),
  capability: CapabilitySchema.nullable(),
  runId: RunIdSchema.nullable(),
  agentId: AgentIdSchema.nullable(),
  repositoryId: RepositoryIdSchema.nullable(),
  providerConnectionId: ProviderConnectionIdSchema.nullable(),
  at: UtcTimestampSchema.nullable(),
});

/**
 * The ID of a call, which the Project Manager's decisions of 2026-12-23 on
 * #36 give every tool call: exactly a lower-case UUID of version 4
 * (`TOOL_CALL_ID_PATTERN`), as the dispatcher makes it. A line of
 * `tool_call_allowed`, `tool_action_started`, or `shell_start_allowed` must
 * hold one; a denial and a walk hold none.
 */
const CallIdSchema = z.string().regex(TOOL_CALL_ID_PATTERN);

/**
 * An allowed shell start: `callId` is the ID of the `run_command` call that
 * the start is for, which the call's `tool_action_started` and
 * `tool_call_allowed` lines hold as well.
 */
const ShellStartLineSchema = z.strictObject({
  kind: z.literal("shell_start_allowed"),
  callId: CallIdSchema,
  runId: RunIdSchema,
  agentId: AgentIdSchema,
  repositoryId: RepositoryIdSchema,
  at: UtcTimestampSchema,
});

/**
 * A tool call's path: exactly a path that passes the lexical rules of
 * `parseRepositoryPath`, so relative to the repository, in POSIX form, and
 * never absolute, a drive, or a UNC path; and text that may be recorded
 * (`isRecordablePathText`: no lone surrogate, and no character that a
 * reader would not see).
 */
const RecordPathSchema = z
  .string()
  .refine((value) => isRecordablePathText(value) && passesPathRules(value));

/**
 * Whether a text is exactly a path that passes the lexical rules of
 * `parseRepositoryPath`.
 */
function passesPathRules(text: string): boolean {
  const parsed = parseRepositoryPath(text);
  return parsed.ok && parsed.path.text === text;
}

/**
 * A command's text as a record holds it, written as it is: at most
 * `MAX_RECORDED_COMMAND_BYTES` of UTF-8, and text that may be recorded
 * (`isRecordablePathText`: no lone surrogate, and no character that a
 * reader would not see, which a subject holds only escaped). A command may
 * hold any other character, a line break included, which JSON escapes.
 */
const RecordCommandSchema = z
  .string()
  .min(1)
  .refine((value) => isRecordablePathText(value) && fitsCommandBound(value));

/** Whether a subject as written fits `MAX_RECORDED_COMMAND_BYTES`. */
function fitsCommandBound(subject: string): boolean {
  return Buffer.byteLength(subject, "utf8") <= MAX_RECORDED_COMMAND_BYTES;
}

/**
 * Whether an escaped subject is valid for its kind (Project Manager
 * decisions of 2026-12-14 and 2026-12-23): in the notation
 * (`unescapeSubjectText`), and exactly the escaped form that the writer
 * gives its decoded text (`escapeSubjectText`), so never a character of the
 * escaped set or a `<` written as it is, and never an escape of another
 * character or in another form. The check is the writer's, with the set of
 * this engine's Unicode version, which is the version that escaped the
 * subject; a reader decodes by the notation alone. A path is held to the
 * lexical path rules in its decoded text, which must hold a character of
 * the set, since only such a path is escaped. A command fits
 * `MAX_RECORDED_COMMAND_BYTES` as written, and its decoded text holds a
 * character of the set unless the subject was cut, since the character that
 * made it escaped may lie beyond the cut.
 */
function isValidEscapedSubject(
  kind: ToolActionSubjectKind,
  subject: string,
  truncated: boolean,
): boolean {
  const text = unescapeSubjectText(subject);
  if (text === null || text === "" || escapeSubjectText(text) !== subject) {
    return false;
  }
  if (kind === "path") {
    return holdsInvisibleCharacter(text) && passesPathRules(text);
  }
  return (
    fitsCommandBound(subject) && (truncated || holdsInvisibleCharacter(text))
  );
}

/**
 * The remote and the ref that a push names (`ToolActionDestination`;
 * Project Manager decision of 2026-12-23 on #36): exactly a destination
 * that the push takes (`git-push-destination.ts`), a remote's name of
 * `REMOTE_NAME` and a branch ref of `isBranchRef`, and nothing else, never a
 * URL. Both rules admit ASCII letters, digits, and a few marks only, at most
 * 100 and 241 of them, so a destination holds no character that a reader
 * would not see, no `<`, and nothing that JSON escapes, and is written whole
 * and as it is.
 */
const DestinationSchema = z.strictObject({
  remote: z.string().regex(REMOTE_NAME),
  ref: z.string().refine(isBranchRef),
});

/**
 * An action that a tool is about to take (#36, #37, Project Manager decision
 * of 2026-12-07): its subject must fit the kind that the tool declared, a
 * path exactly as a tool call's path and a command as `RecordCommandSchema`,
 * or be null for a call that names no subject. `subjectTruncated` says
 * whether the subject is only the beginning of the text; only a command's
 * text is cut, so it must be false for a path subject and for no subject.
 * `subjectEscaped` says whether the subject is written in the escaped form,
 * which it then must be exactly (`isValidEscapedSubject`); it must be false
 * for no subject. `callId` is the ID of the call that takes the action,
 * which the call's `tool_call_allowed` line holds as well. `destination`
 * is the remote and the ref that a push names: the line of an action of
 * `DESTINATION_CAPABILITY` must hold it, and no other line may.
 */
const ToolActionLineSchema = z
  .strictObject({
    kind: z.literal("tool_action_started"),
    callId: CallIdSchema,
    tool: z.string().regex(TOOL_NAME_PATTERN),
    capability: CapabilitySchema,
    subjectKind: z.enum(TOOL_ACTION_SUBJECT_KINDS),
    subject: z.string().nullable(),
    subjectTruncated: z.boolean(),
    subjectEscaped: z.boolean(),
    destination: DestinationSchema.optional(),
    runId: RunIdSchema,
    agentId: AgentIdSchema,
    repositoryId: RepositoryIdSchema,
    providerConnectionId: ProviderConnectionIdSchema.nullable(),
    at: UtcTimestampSchema,
  })
  .refine((action) => {
    // A push's line names the remote and the ref that it pushes to, and no
    // other line names a destination.
    if (
      (action.destination !== undefined) !==
      (action.capability === DESTINATION_CAPABILITY)
    ) {
      return false;
    }
    if (action.subject === null) {
      return !action.subjectTruncated && !action.subjectEscaped;
    }
    if (action.subjectKind === "path" && action.subjectTruncated) {
      return false;
    }
    if (action.subjectEscaped) {
      return isValidEscapedSubject(
        action.subjectKind,
        action.subject,
        action.subjectTruncated,
      );
    }
    if (action.subjectKind === "path") {
      return RecordPathSchema.safeParse(action.subject).success;
    }
    return RecordCommandSchema.safeParse(action.subject).success;
  });

const ToolCallLineSchema = z.strictObject({
  kind: z.literal("tool_call_allowed"),
  callId: CallIdSchema,
  tool: z.string().regex(TOOL_NAME_PATTERN),
  capability: CapabilitySchema,
  path: RecordPathSchema.nullable(),
  result: z.enum(TOOL_CALL_RECORD_RESULTS),
  runId: RunIdSchema,
  agentId: AgentIdSchema,
  repositoryId: RepositoryIdSchema,
  providerConnectionId: ProviderConnectionIdSchema.nullable(),
  at: UtcTimestampSchema,
});

/**
 * A count of a walk: an integer from `min` to its bound in
 * `REPOSITORY_FILE_LIST_LIMITS`, or null for a walk without a list.
 */
function walkCount(min: number, max: number) {
  return z.number().int().min(min).max(max).nullable();
}

/**
 * A walk of a run's context: the counts and the flag are given for the
 * result `ok` and null for every other result. A list read at least the
 * repository's folder, so `folders` is at least 1.
 */
const ContextWalkLineSchema = z
  .strictObject({
    kind: z.literal("context_walk"),
    result: z.enum(CONTEXT_WALK_RECORD_RESULTS),
    files: walkCount(0, REPOSITORY_FILE_LIST_LIMITS.maxFiles),
    folders: walkCount(1, REPOSITORY_FILE_LIST_LIMITS.maxFolders),
    truncated: z.boolean().nullable(),
    runId: RunIdSchema,
    agentId: AgentIdSchema,
    repositoryId: RepositoryIdSchema,
    providerConnectionId: ProviderConnectionIdSchema.nullable(),
    at: UtcTimestampSchema,
  })
  .refine((walk) => {
    const listed = walk.result === "ok";
    return (
      (walk.files !== null) === listed &&
      (walk.folders !== null) === listed &&
      (walk.truncated !== null) === listed
    );
  });

const RecordLineSchema = z.discriminatedUnion("kind", [
  DenialLineSchema,
  ShellStartLineSchema,
  ToolCallLineSchema,
  ToolActionLineSchema,
  ContextWalkLineSchema,
]);

/**
 * A copy of the value's own enumerable data properties in an object without
 * a prototype, or null when it is not a non-array object or has an accessor.
 * It never throws.
 */
function plainCopy(value: unknown): Record<string, unknown> | null {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return null;
    }
    const copy: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !Object.hasOwn(descriptor, "value")) {
        return null;
      }
      copy[key] = descriptor.value;
    }
    return copy;
  } catch {
    return null;
  }
}

/**
 * The line of a record, without its "\n", with `version` first and the
 * fields in a fixed order, and the kind of the validated record, or null
 * when the record is not valid. Only the validated copy is used.
 */
export function enforcementRecordLine(
  entry: unknown,
): { readonly kind: EnforcementRecord["kind"]; readonly line: string } | null {
  const copy = plainCopy(entry);
  if (copy === null) {
    return null;
  }
  // A destination is held to the same rule as the record: its own data,
  // never an accessor or an inherited field. A key that names no object,
  // `undefined` included, is refused.
  if (Object.hasOwn(copy, "destination")) {
    copy.destination = plainCopy(copy.destination);
  }
  const parsed = RecordLineSchema.safeParse(copy);
  if (!parsed.success) {
    return null;
  }
  const record = parsed.data;
  const version = ENFORCEMENT_RECORD_FORMAT_VERSION;
  let fields: Record<string, unknown>;
  switch (record.kind) {
    case "denied":
      fields = {
        version,
        kind: record.kind,
        reason: record.reason,
        capability: record.capability,
        runId: record.runId,
        agentId: record.agentId,
        repositoryId: record.repositoryId,
        providerConnectionId: record.providerConnectionId,
        at: record.at,
      };
      break;
    case "shell_start_allowed":
      fields = {
        version,
        kind: record.kind,
        callId: record.callId,
        runId: record.runId,
        agentId: record.agentId,
        repositoryId: record.repositoryId,
        at: record.at,
      };
      break;
    case "tool_call_allowed":
      fields = {
        version,
        kind: record.kind,
        callId: record.callId,
        tool: record.tool,
        capability: record.capability,
        path: record.path,
        result: record.result,
        runId: record.runId,
        agentId: record.agentId,
        repositoryId: record.repositoryId,
        providerConnectionId: record.providerConnectionId,
        at: record.at,
      };
      break;
    case "tool_action_started":
      fields = {
        version,
        kind: record.kind,
        callId: record.callId,
        tool: record.tool,
        capability: record.capability,
        subjectKind: record.subjectKind,
        subject: record.subject,
        subjectTruncated: record.subjectTruncated,
        subjectEscaped: record.subjectEscaped,
        // A push's line alone holds it, right after the subject.
        ...(record.destination === undefined
          ? {}
          : {
              destination: {
                remote: record.destination.remote,
                ref: record.destination.ref,
              },
            }),
        runId: record.runId,
        agentId: record.agentId,
        repositoryId: record.repositoryId,
        providerConnectionId: record.providerConnectionId,
        at: record.at,
      };
      break;
    case "context_walk":
      fields = {
        version,
        kind: record.kind,
        result: record.result,
        files: record.files,
        folders: record.folders,
        truncated: record.truncated,
        runId: record.runId,
        agentId: record.agentId,
        repositoryId: record.repositoryId,
        providerConnectionId: record.providerConnectionId,
        at: record.at,
      };
      break;
    default: {
      // A new kind does not compile until its line is written here.
      const unknownKind: never = record;
      return unknownKind;
    }
  }
  return { kind: record.kind, line: lineText(fields) };
}

/**
 * The JSON text of a line's fields, with U+2028 and U+2029 escaped as well,
 * so that no reader splits a line at them; it is still the same JSON. Since
 * the Project Manager's decision of 2026-12-23 no field of a valid record
 * holds either of them as it is: the schemas refuse them in a tool call's
 * path and in a subject written as it is, and an escaped subject writes
 * them as `<2028>` and `<2029>`. So this is a second guard.
 */
function lineText(fields: Record<string, unknown>): string {
  return JSON.stringify(fields).replace(/[\u2028\u2029]/gu, (separator) =>
    separator === "\u2028" ? "\\u2028" : "\\u2029",
  );
}

/** The open record file. */
interface OpenFile {
  readonly fd: number;
  readonly sequence: number;
  /** The folder it is in, resolved when it was opened. */
  readonly folder: string;
  /** Its path, in that folder. */
  readonly file: string;
  size: number;
}

/** The failures in a row of the disk, for the wait after them. */
interface Retry {
  readonly code: EnforcementRecordFailure;
  readonly failures: number;
  /** A denial before this time fails at once. */
  readonly notBefore: number;
}

/**
 * A series of record files, with its own names, its own limits, rotation
 * and size tracking, and its own state of failure: one for the denials and
 * shell starts, one for the allowed tool calls and the walks of a run's
 * context, and one for the actions about to happen, so that tool calls
 * never rotate a denial, a shell start, or an action away (Project Manager
 * decisions of 2026-11-26 and 2026-12-14).
 */
interface Series {
  /** The name of its file number `sequence`. */
  readonly fileName: (sequence: number) => string;
  /** The names of its files, with the number. */
  readonly pattern: RegExp;
  /** The bytes of one of its files. */
  readonly maxFileBytes: number;
  /** The number of its files that are kept. */
  readonly maxFiles: number;
  /** Its open file. */
  current: OpenFile | null;
  /** The code of its last failure, or null while its records are written. */
  failing: EnforcementRecordFailure | null;
  /** Its failures of the disk in a row, or null after a write. */
  retry: Retry | null;
  /**
   * Whether a line was written to its open file since that file was last
   * flushed. A durable record of another series flushes this one only
   * then: a flush of a file with nothing pending costs a synchronous
   * `fsync` on the main process and changes nothing on disk.
   */
  dirty: boolean;
}

/** The three series, by name. */
type SeriesName = "records" | "toolCalls" | "actions";

/**
 * The kinds that are flushed to disk before `record` returns, so that the
 * action they record happens only once the record is durable: an allowed
 * shell start of the enforcement point (ADR 0015, P-70), and an action that
 * a tool is about to take (#36, #37, Project Manager decision of
 * 2026-12-07). Each of them always tries to write, without the wait after
 * failures, since its action is refused when the record cannot be written.
 * The open files of the other two series are then flushed as well, each
 * only when a line is pending in it, ignoring an error, which never fails
 * the action.
 */
const DURABLE_KINDS: ReadonlySet<EnforcementRecord["kind"]> = new Set([
  "shell_start_allowed",
  "tool_action_started",
] as const);

/**
 * The series of each kind, a table total over the kinds, so that a kind
 * added later does not compile until it is given a series: the denials and
 * the allowed shell starts of the enforcement point go to the series of the
 * denials and shell starts; an allowed tool call (#37) and a walk of a run's
 * context (#366) to the series of the tool calls; and an action that a tool
 * is about to take (#36, #37) to a series of its own (Project Manager
 * decision of 2026-12-14), so that no read traffic can rotate it away.
 */
const SERIES_OF_KIND: Readonly<Record<EnforcementRecord["kind"], SeriesName>> =
  Object.freeze({
    denied: "records",
    shell_start_allowed: "records",
    tool_call_allowed: "toolCalls",
    context_walk: "toolCalls",
    tool_action_started: "actions",
  });

/**
 * The series of a kind. The text may be any text, since an unvalidated
 * record's `kind` is read before it is checked: a text outside the kinds,
 * a name of `Object.prototype` included, is not an own key of the table, and
 * goes to the denials and shell starts.
 */
function seriesNameOf(kind: string): SeriesName {
  return Object.hasOwn(SERIES_OF_KIND, kind)
    ? SERIES_OF_KIND[kind as EnforcementRecord["kind"]]
    : "records";
}

/** The failures that come from the disk, after which a denial may wait. */
const DISK_FAILURES: ReadonlySet<EnforcementRecordFailure> = new Set([
  "folder_unavailable",
  "open_failed",
  "write_failed",
  "sync_failed",
] as const);

const NEWLINE = 0x0a;

/**
 * Creates the recorder. It touches the disk only when the first record
 * arrives, so creating it never fails.
 */
export function createFileEnforcementRecorder(
  options: FileEnforcementRecorderOptions,
): FileEnforcementRecorder {
  const { platform, log } = options;
  const resolveFolder = options.folder;
  const fileSystem = options.fileSystem ?? nodeRecorderFileSystem;
  const limits = options.limits ?? ENFORCEMENT_RECORD_LIMITS;
  const now = options.now ?? (() => performance.now());
  const posix = platform !== "win32";
  const appendFlags = enforcementRecordFileFlags(platform, false);
  const createFlags = enforcementRecordFileFlags(platform, true);

  /** The denials and the shell starts. */
  const records: Series = {
    fileName: enforcementRecordFileName,
    pattern: FILE_NAME,
    maxFileBytes: limits.maxFileBytes,
    maxFiles: limits.maxFiles,
    current: null,
    failing: null,
    retry: null,
    dirty: false,
  };
  /** The allowed tool calls and the walks of a run's context. */
  const toolCalls: Series = {
    fileName: enforcementToolCallFileName,
    pattern: TOOL_CALL_FILE_NAME,
    maxFileBytes: limits.maxFileBytes,
    maxFiles: limits.maxFiles,
    current: null,
    failing: null,
    retry: null,
    dirty: false,
  };
  /** The actions about to happen, with limits of their own. */
  const actions: Series = {
    fileName: enforcementActionFileName,
    pattern: ACTION_FILE_NAME,
    maxFileBytes: limits.maxActionFileBytes,
    maxFiles: limits.maxActionFiles,
    current: null,
    failing: null,
    retry: null,
    dirty: false,
  };
  const seriesByName: Readonly<Record<SeriesName, Series>> = Object.freeze({
    records,
    toolCalls,
    actions,
  });
  /** Every series, in the order in which the others are flushed. */
  const allSeries: readonly Series[] = Object.freeze([
    records,
    toolCalls,
    actions,
  ]);
  let closed = false;

  function report(message: string): void {
    try {
      log(message);
    } catch {
      // A failing log changes nothing.
    }
  }

  /**
   * The clock, or NaN when it throws. NaN never makes a denial wait: no
   * comparison with it holds, whether it is read at the failure or at the
   * check.
   */
  function clock(): number {
    try {
      return now();
    } catch {
      return Number.NaN;
    }
  }

  /**
   * The series that the record's own `kind` names, read before the record is
   * validated, so that a record refused as invalid marks and logs its own
   * series and never a healthy one. It never throws: a value that is not an
   * object, that names no kind, or whose `kind` cannot be read counts for
   * the denials and shell starts.
   */
  function namedSeries(entry: unknown): Series {
    try {
      const kind: unknown =
        typeof entry === "object" && entry !== null
          ? (entry as { kind?: unknown }).kind
          : undefined;
      return typeof kind === "string"
        ? seriesByName[seriesNameOf(kind)]
        : records;
    } catch {
      return records;
    }
  }

  /** `fn()`, or a throw of `EnforcementRecordError(code)` when it throws. */
  function step<T>(code: EnforcementRecordFailure, fn: () => T): T {
    try {
      return fn();
    } catch {
      throw new EnforcementRecordError(code);
    }
  }

  /** Closes a descriptor, ignoring an error: nothing more is written to it. */
  function closeQuietly(fd: number): void {
    try {
      fileSystem.closeSync(fd);
    } catch {
      // The descriptor is dropped either way.
    }
  }

  /**
   * Drops the open file of the series: flushes it, ignoring an error, so that
   * the denials written to it reach the disk when they can, and closes it.
   */
  function dropCurrent(series: Series): void {
    if (series.current !== null) {
      const { fd } = series.current;
      series.current = null;
      try {
        fileSystem.fsyncSync(fd);
      } catch {
        // Dropped either way.
      }
      closeQuietly(fd);
    }
    // No open file is left, so nothing of this series is pending.
    series.dirty = false;
  }

  /**
   * Whether the open descriptor is still the file at `file`: linked, a
   * regular file, and the same file ID and device as the path, which is a
   * regular file and not a link. Never throws.
   */
  function inPlace(fd: number, file: string): boolean {
    try {
      const open = fileSystem.fstatSync(fd);
      if (open.nlink < 1 || !open.isFile) {
        return false;
      }
      const named = fileSystem.lstatSync(file);
      return (
        named.isFile &&
        !named.isSymbolicLink &&
        named.ino === open.ino &&
        named.dev === open.dev
      );
    } catch {
      return false;
    }
  }

  /** The numbers of the series' files in the folder, ascending. */
  function sequences(series: Series, folder: string): number[] {
    const names = step("folder_unavailable", () =>
      fileSystem.readdirSync(folder),
    );
    const found: number[] = [];
    for (const name of names) {
      const match = series.pattern.exec(name);
      const sequence = match === null ? NaN : Number(match[1]);
      if (Number.isSafeInteger(sequence)) {
        found.push(sequence);
      }
    }
    return found.sort((a, b) => a - b);
  }

  /**
   * Creates the folder when it is missing, requires it to be a folder and
   * not a link, and restricts it to its owner on macOS and Linux, also when
   * it already existed.
   */
  function prepareFolder(folder: string): void {
    step("folder_unavailable", () =>
      fileSystem.mkdirSync(folder, {
        recursive: true,
        mode: ENFORCEMENT_RECORD_FOLDER_MODE,
      }),
    );
    const stat = step("folder_unavailable", () => fileSystem.lstatSync(folder));
    if (!stat.isDirectory || stat.isSymbolicLink) {
      throw new EnforcementRecordError("folder_unavailable");
    }
    if (posix) {
      step("folder_unavailable", () =>
        fileSystem.chmodSync(folder, ENFORCEMENT_RECORD_FOLDER_MODE),
      );
    }
  }

  /** Makes a new folder entry durable; Windows cannot open a folder. */
  function syncFolder(folder: string): void {
    if (!posix) {
      return;
    }
    const fd = step("open_failed", () => fileSystem.openSync(folder, "r"));
    try {
      step("sync_failed", () => fileSystem.fsyncSync(fd));
    } finally {
      closeQuietly(fd);
    }
  }

  /** Restricts an open file to its owner, on macOS and Linux. */
  function restrict(fd: number): void {
    if (posix) {
      fileSystem.fchmodSync(fd, ENFORCEMENT_RECORD_FILE_MODE);
    }
  }

  /** Creates the series' file number `sequence`, which must not exist. */
  function createFile(
    series: Series,
    folder: string,
    sequence: number,
  ): OpenFile {
    if (sequence > ENFORCEMENT_RECORD_MAX_SEQUENCE) {
      throw new EnforcementRecordError("open_failed");
    }
    const file = path.join(folder, series.fileName(sequence));
    // `O_EXCL`: never append to a file that this recorder did not expect.
    const fd = step("open_failed", () =>
      fileSystem.openSync(file, createFlags, ENFORCEMENT_RECORD_FILE_MODE),
    );
    if (!inPlace(fd, file)) {
      // The path no longer names the new file: it is not deleted by path.
      closeQuietly(fd);
      throw new EnforcementRecordError("open_failed");
    }
    try {
      step("open_failed", () => restrict(fd));
      syncFolder(folder);
    } catch (error) {
      // The new file is empty and was created exclusively: it is deleted,
      // so that a failure that repeats never leaves a file per record. It is
      // checked again first, while it is still open, so that a file that
      // took its name meanwhile is not deleted.
      try {
        if (inPlace(fd, file)) {
          fileSystem.unlinkSync(file);
        }
      } catch {
        // An empty newest file is never moved past (`reopenFile`).
      }
      closeQuietly(fd);
      throw error;
    }
    return { fd, sequence, folder, file, size: 0 };
  }

  /**
   * Opens the series' newest file to append to it, or null when it must not
   * be appended to: it is full, it does not end with "\n", or it can never
   * be appended to (a folder, a read-only file, a link, a file of another
   * owner, or gone). Another failure, which may pass, throws `open_failed`.
   */
  function reopenFile(
    series: Series,
    folder: string,
    sequence: number,
  ): OpenFile | null {
    const file = path.join(folder, series.fileName(sequence));
    let fd: number;
    try {
      // No `O_CREAT`: a file that vanished is created by `createFile`.
      fd = fileSystem.openSync(file, appendFlags, ENFORCEMENT_RECORD_FILE_MODE);
    } catch (error) {
      if (isLastingOpenError(error)) {
        return null;
      }
      throw new EnforcementRecordError("open_failed");
    }
    try {
      if (!inPlace(fd, file)) {
        // An empty regular file is not moved past: it may be one that
        // `createFile` left because it was not in place, and moving past it
        // would create a file per record. A file whose descriptor cannot be
        // read is not moved past either. A folder is.
        let empty = true;
        try {
          const stat = fileSystem.fstatSync(fd);
          empty = stat.isFile && stat.size === 0;
        } catch {
          // Not moved past.
        }
        if (empty) {
          // Closed by the catch below.
          throw new EnforcementRecordError("open_failed");
        }
        closeQuietly(fd);
        return null;
      }
      const size = step("open_failed", () => fileSystem.fstatSync(fd).size);
      let usable = size < series.maxFileBytes;
      if (usable && size > 0) {
        const last = new Uint8Array(1);
        const read = step("open_failed", () =>
          fileSystem.readSync(fd, last, 0, 1, size - 1),
        );
        usable = read === 1 && last[0] === NEWLINE;
      }
      if (!usable) {
        closeQuietly(fd);
        return null;
      }
      try {
        restrict(fd);
      } catch (error) {
        // A file of another owner with records in it. An empty file is not
        // moved past: it may be one that `createFile` could not restrict or
        // delete, and moving past it would create a file per record.
        if (size > 0 && isLastingOpenError(error)) {
          closeQuietly(fd);
          return null;
        }
        throw new EnforcementRecordError("open_failed");
      }
      return { fd, sequence, folder, file, size };
    } catch (error) {
      closeQuietly(fd);
      throw error;
    }
  }

  /**
   * Deletes the oldest files of the series beyond its own `maxFiles`; the
   * files of the other series are never counted or deleted. Never throws.
   */
  function prune(series: Series, folder: string, newest: number): void {
    let found: number[];
    try {
      found = sequences(series, folder).filter(
        (sequence) => sequence <= newest,
      );
    } catch {
      report(OLD_FILE_NOT_DELETED_MESSAGE);
      return;
    }
    const excess = found.length - series.maxFiles;
    let failed = false;
    for (const sequence of found.slice(0, Math.max(0, excess))) {
      try {
        fileSystem.unlinkSync(path.join(folder, series.fileName(sequence)));
      } catch {
        failed = true;
      }
    }
    if (failed) {
      report(OLD_FILE_NOT_DELETED_MESSAGE);
    }
  }

  /**
   * The series' open file, when it is still in place; otherwise the folder
   * is resolved and prepared again, and the series' newest file is opened,
   * or its next one created. At most one file is created per call.
   */
  function openCurrent(series: Series): OpenFile {
    const { current } = series;
    if (current !== null) {
      if (inPlace(current.fd, current.file)) {
        return current;
      }
      // Deleted, or renamed and replaced: what it holds is no longer at its
      // path, so the record goes to the file at the path.
      dropCurrent(series);
    }
    const folder = step("folder_unavailable", () => {
      const resolved: unknown = resolveFolder();
      if (typeof resolved !== "string" || !path.isAbsolute(resolved)) {
        throw new TypeError("The record folder is not an absolute path.");
      }
      return resolved;
    });
    prepareFolder(folder);
    const found = sequences(series, folder);
    const newest = found.at(-1);
    const opened =
      (newest === undefined ? null : reopenFile(series, folder, newest)) ??
      createFile(series, folder, (newest ?? 0) + 1);
    series.current = opened;
    prune(series, folder, opened.sequence);
    return opened;
  }

  /**
   * Flushes and closes the series' open file and creates its next one, in
   * the same folder.
   */
  function rotate(series: Series, open: OpenFile): OpenFile {
    series.current = null;
    try {
      step("sync_failed", () => fileSystem.fsyncSync(open.fd));
      series.dirty = false;
    } finally {
      closeQuietly(open.fd);
    }
    const next = createFile(series, open.folder, open.sequence + 1);
    series.current = next;
    prune(series, open.folder, next.sequence);
    return next;
  }

  /**
   * Flushes the open file of the series, ignoring an error: the records
   * written to the other series before a durable record reach the disk with
   * it. A series with nothing pending since its last flush is left alone, so
   * that a durable record pays for no flush that changes nothing on disk.
   */
  function flushQuietly(series: Series): void {
    if (series.current !== null && series.dirty) {
      try {
        fileSystem.fsyncSync(series.current.fd);
        series.dirty = false;
      } catch {
        // Flushed at its next rotation, drop, or close.
      }
    }
  }

  /** Writes the validated line to its series, or throws. */
  function write(
    series: Series,
    validated: NonNullable<ReturnType<typeof enforcementRecordLine>>,
  ): void {
    const bytes = Buffer.from(`${validated.line}\n`, "utf8");
    if (bytes.length > limits.maxRecordBytes) {
      throw new EnforcementRecordError("record_too_large");
    }
    const durable = DURABLE_KINDS.has(validated.kind);
    // A shell start and an action about to happen always try to write; a
    // denial, a tool call, or a walk after two failures of its series in a
    // row waits, so that a loop does not open the folder each time.
    const { retry } = series;
    if (
      !durable &&
      retry !== null &&
      retry.failures >= 2 &&
      clock() < retry.notBefore
    ) {
      throw new EnforcementRecordError(retry.code);
    }
    try {
      let open = openCurrent(series);
      if (open.size > 0 && open.size + bytes.length > series.maxFileBytes) {
        open = rotate(series, open);
      }
      // One write call for the whole line.
      const written = step("write_failed", () =>
        fileSystem.writeSync(open.fd, bytes, 0, bytes.length),
      );
      if (written !== bytes.length) {
        throw new EnforcementRecordError("write_failed");
      }
      open.size += written;
      series.dirty = true;
      if (durable) {
        step("sync_failed", () => fileSystem.fsyncSync(open.fd));
        series.dirty = false;
        // Deleted or replaced between the check and the flush: the record
        // is not at the path, so the action is not allowed to happen.
        if (!inPlace(open.fd, open.file)) {
          throw new EnforcementRecordError("write_failed");
        }
        // Then the lines pending in the other two series, in a fixed order.
        for (const other of allSeries) {
          if (other !== series) {
            flushQuietly(other);
          }
        }
      }
    } catch (error) {
      // The file is dropped: the next record of the series opens the folder
      // again, and a file with a torn line is never appended to.
      dropCurrent(series);
      const failure =
        error instanceof EnforcementRecordError
          ? error
          : new EnforcementRecordError("write_failed");
      if (DISK_FAILURES.has(failure.code)) {
        series.retry = {
          code: failure.code,
          failures: (retry?.failures ?? 0) + 1,
          notBefore: clock() + ENFORCEMENT_RECORD_RETRY_MS,
        };
      }
      throw failure;
    }
    series.retry = null;
  }

  return Object.freeze({
    record: (entry: EnforcementRecord): undefined => {
      // The series follows the kind that the record names, whether or not
      // the record is valid.
      let series = namedSeries(entry);
      try {
        if (closed) {
          throw new EnforcementRecordError("recorder_closed");
        }
        const validated = enforcementRecordLine(entry);
        if (validated === null) {
          throw new EnforcementRecordError("record_invalid");
        }
        // A walk of a run's context goes with the tool calls (#366), and an
        // action that a tool is about to take to the actions (#36, #37).
        // The validated kind is the field that `namedSeries` read, so this
        // is the same series for every record that is written.
        series = seriesByName[SERIES_OF_KIND[validated.kind]];
        write(series, validated);
      } catch (error) {
        const failure =
          error instanceof EnforcementRecordError
            ? error
            : new EnforcementRecordError("write_failed");
        if (series.failing !== failure.code) {
          series.failing = failure.code;
          report(recordFailureMessage(failure.code));
        }
        throw failure;
      }
      if (series.failing !== null) {
        series.failing = null;
        report(RECORDS_WRITTEN_AGAIN_MESSAGE);
      }
      return undefined;
    },
    close: () => {
      if (closed) {
        return;
      }
      closed = true;
      // Flushed and closed, each series.
      for (const series of allSeries) {
        dropCurrent(series);
      }
    },
  });
}
