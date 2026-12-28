// The tool registry and dispatcher of the desktop's main process (#36; the
// read tools came first, by the Project Manager's decision of 2026-11-25,
// and the write, Git, and shell tools followed). The executor of a provider
// kind (the Claude executor of #30, the Codex executor of #31) hands the
// tool calls of its agent to `call`, with what the host run supervisor gave
// it (`RunExecution`): the held run, its `check`, and its `AbortSignal`.
// The calls that it refuses itself, beyond its limits, do not come here,
// and neither do the calls of a reply that asks the agent's owner
// (`ask-person.ts`).
// `index.ts` creates the one dispatcher, with the read, write, Git, and
// shell tools and the enforcement point's recorder.
//
// Before every call, the dispatcher asks the enforcement point, through the
// executor's `check`, for exactly the capability that the tool names, for
// the run's agent on the run's repository; no capability is ever inferred
// from another. A denial runs nothing, and the enforcement point records it.
// Only an allowed call parses its input, resolves the repository of the
// allowed request to its folder on this device, and runs the tool. The
// allowed action stays held, so that a change of the grants re-checks it and
// aborts the run, until the tool settled.
//
// Every allowed call is recorded (#37, Project Manager decision of
// 2026-11-26): once the call has its answer, and before the answer is
// given, one `tool_call_allowed` record goes to the enforcement point's
// recorder, with the call's ID (below), the tool, its capability, the path
// that the call names relative to the repository (or null), the result code
// (`ok`, or the refusal), the run's IDs, and the time (`ToolCallRecord`, in
// `permissions/tool-call-record.ts` with the format of the records). It never
// holds the input, the answer, a file's content, or an absolute path; a path
// with a lone surrogate or an invisible character (`INVISIBLE_CHARACTER`:
// a format, default-ignorable, line or paragraph separator character) is
// recorded as null.
// A record that is not taken withholds the answer: the call is refused with
// `record_failed` (default until the Project Manager decides, #450: fail
// closed, as for a shell start). The recorder must be the enforcement point's
// own instance. A call refused before the check (`unknown_tool`, `aborted`) is
// not recorded here, and a denial is recorded by the enforcement point.
//
// Every call that reaches the check gets an ID of its own (`callId`; #36,
// Project Manager decisions of 2026-12-23: a call ID links an action to its
// call, and a shell start to its call too), made once for the call,
// immediately before the check, by the dispatcher's own source of random
// IDs (`newCallId`, `crypto.randomUUID` unless a test gives another), and
// never taken from the AI provider's tool-use ID, whose form varies, which
// the provider controls, and which need not be unique. The check gets it as
// an argument of its own, beside the request, so that the enforcement point
// writes it in the `shell_start_allowed` record of an allowed `run_command`;
// the request stays exactly the tool's capability for the run's agent and
// repository. Every record that the dispatcher writes for an allowed call
// carries it as well: its `tool_action_started` record and its
// `tool_call_allowed` record, the `record_refused` one included, so that a
// reader matches a shell start and an action to their call by the ID, also
// for two calls of the same tool in one run at once. A call refused before
// the check gets none and leaves no line. A denied call's ID is in no
// record: its denial, the enforcement point's, holds none. A source that
// throws, or gives anything but an ID of `TOOL_CALL_ID_PATTERN`, refuses
// the call with `record_failed` before the check, so nothing of the call is
// checked, recorded, or run: no line of an allowed call, a shell start's
// included, can be written without the ID.
//
// A tool that acts on the device is recorded before it acts as well (#36 and
// #37, Project Manager decision of 2026-12-07: a write or a shell start is
// recorded on the device before it happens, the record is flushed to disk at
// once, and an action whose record cannot be written is refused). A tool
// declares what its action acts on (`recordSubject` of `defineTool`): the
// path relative to the repository for a path tool, or the command's text for
// a shell tool, of which the record holds the first
// `MAX_RECORDED_COMMAND_BYTES` and whether it was cut there
// (`subjectTruncated`). A subject whose text holds a Unicode format
// character is recorded in the escaped form of `escapeSubjectText`, with
// each such character written visibly, and the record says so
// (`subjectEscaped`; Project Manager decisions of 2026-12-14 and
// 2026-12-23); the tool still runs with the text as it is. The registry
// holds every tool of a mutating
// capability (`MUTATING_CAPABILITIES`: `repo.write`, `git.commit`,
// `git.push`, and `terminal.execute`) to declaring one, with the kind that
// `MUTATING_SUBJECT_KINDS` gives for its capability, so that a write or a
// shell tool cannot be added without a record before its action. The
// dispatcher holds the same rule again on every call, before the check and
// before anything runs, and refuses such a tool (`tool_failed`), because
// `ToolRegistry` is an interface: a dispatcher built with another registry
// was never held to the registry's rule. Once the
// call is allowed and its input
// parsed, and before the repository's folder resolves or the tool runs (for
// a tool that prepares its action, once its folder resolved; below), one
// `tool_action_started` record goes to the same recorder, which flushes it
// (`ToolActionRecord`, in `permissions/tool-action-record.ts`). A `path`
// subject is held to the lexical path rules by the dispatcher itself, before
// anything is recorded, and a path that they refuse refuses the call
// (`path_refused`, with its reason, recorded as the call's result). A record
// that is not taken, a clock without a valid time, or a subject that may not
// be recorded refuses the call with `record_failed`, and nothing runs; the
// result of the call is not recorded then, since nothing happened. A subject
// that may not be recorded still leaves one `tool_call_allowed` line with no
// path and the result `record_refused`, so that attempts with an
// unrecordable subject are not invisible; a record that the recorder did not
// take and a clock without a valid time leave no line, because none can be
// written then. A tool that declares no
// subject, such as a read tool, is never recorded before it runs: its call
// is recorded once it has its answer, as above. An abort after the record
// leaves the record of an action that did not happen, in the series of the
// actions, followed by the record of its call with the result `aborted`, in
// the series of the tool calls, with the same call ID, so that a reader sees
// that nothing happened. The five write tools of #36 use this, each with the
// kind `path`, the two Git tools that act with it as well, and the shell
// tool of its third slice with the kind `command`, whose subject is the first
// `MAX_RECORDED_COMMAND_BYTES` of the command's text and never a byte of its
// output.
//
// A push's record also names the remote and the ref that it pushes to (#36,
// Project Manager decision of 2026-12-23): a tool may prepare its action
// (`prepare` of `defineTool`). For such a tool, the dispatcher resolves the
// repository's folder and runs the preparation in it after the subject was
// read and before the action is recorded, writes the destination that it
// gives into the action's record (`destination`), and then runs the tool in
// the same folder with a frozen copy of what was prepared, whose destination
// is the one recorded, so the tool never reads its destination a second
// time. A refusal of the preparation, an unavailable repository, and an
// abort before the record are recorded as the call's result, with no
// action's record, as any refusal that comes before an action's record is;
// a preparation that fails, or gives anything but plain data with a
// destination of two texts, refuses the call with `tool_failed`. A tool of
// `DESTINATION_CAPABILITY` (`git.push`) must prepare its action and a tool
// of any other capability may not: the registry refuses any other tool, and
// the dispatcher holds the same rule on every call, as it does for the
// subject's kind. `git_push` is the only tool with a preparation, so it
// alone resolves its folder before its record. The recorder requires a
// destination on the line of a push and refuses one on any other line.
//
// Every answer is plain JSON data. A refusal is a code of a closed list,
// with a reason of a closed list for some codes, never a message, a path,
// or an error of the file system. An answer never holds the repository's
// folder (`answer_has_path`, `holdsFolder`): neither as the resolution named
// it nor as its real path, which the dispatcher reads once for each
// resolution, in any case and with any run of either separator between its
// names, a file's content included.
import { randomUUID } from "node:crypto";
import type { Capability, RepositoryId } from "@mymandev/protocol";
import {
  CAPABILITY_SCOPE,
  MUTATING_CAPABILITIES,
  type MutatingCapability,
} from "@mymandev/permissions";
import type * as z from "zod";
import type { RunExecution } from "../agents/run-executor.ts";
import type {
  EnforcementDenialReason,
  EnforcementRecord,
  EnforcementRecorder,
} from "../permissions/enforcement.ts";
import {
  DESTINATION_CAPABILITY,
  MUTATING_SUBJECT_KINDS,
  recordableSubject,
  type ToolActionDestination,
  type ToolActionRecord,
  type ToolActionSubjectKind,
} from "../permissions/tool-action-record.ts";
import {
  recordablePath,
  TOOL_CALL_ID_PATTERN,
  TOOL_CALL_RECORD_RESULTS,
  TOOL_NAME_PATTERN,
  type ToolCallRecord,
  type ToolCallRecordResult,
} from "../permissions/tool-call-record.ts";
import type { FileIdentity } from "../repository-links/identity.ts";
import type {
  RepositoryFolderFailure,
  RepositoryFolderResolution,
} from "../repository-links/service.ts";
import type { GitToolRefusal } from "./git-refusals.ts";
import type { ShellToolRefusal } from "./shell-refusals.ts";
import {
  parseRepositoryPath,
  type RepositoryPathRefusal,
} from "./repository-path.ts";

/**
 * The largest answer of one call, in bytes of its JSON text (UTF-8), the
 * bound of what one call gives the agent (default until the Project
 * Manager decides, #450). A larger answer is refused (`answer_too_large`).
 */
export const MAX_TOOL_ANSWER_BYTES = 1024 * 1024;

/**
 * The largest input of one call, in bytes of its JSON text (UTF-8)
 * (default until the Project Manager decides, #450). A larger input is refused
 * (`invalid_input`).
 */
export const MAX_TOOL_INPUT_BYTES = 64 * 1024;

/**
 * Why a call was refused, a closed list:
 *
 * - `unknown_tool`: no tool has the name.
 * - `aborted`: the run's signal aborted before the call answered, or the
 *   person stopped the command of a `run_command` call with its stop button
 *   (`shell-activity.ts`), which stops that one command and not the run.
 * - `denied`: the enforcement point denied the capability (`reason`: one of
 *   `ENFORCEMENT_DENIAL_REASONS`), or the check could not be made
 *   (`check_failed`).
 * - `invalid_input`: the input is not JSON data of at most
 *   `MAX_TOOL_INPUT_BYTES`, or does not parse with the tool's schema.
 * - `repository_unavailable`: the run's repository did not resolve to a
 *   folder on this device (`reason`: one of `REPOSITORY_FOLDER_FAILURES`).
 * - `path_refused`: the path is refused (`reason`: one of
 *   `REPOSITORY_PATH_REFUSALS`).
 * - `path_denied`: the path may never be written: it is on the write tools'
 *   deny list (`WRITE_DENY_RULES`, Project Manager decision of 2026-12-08),
 *   or it is the repository's top-level folder itself. The path rules
 *   (`path_refused`) decide the rest; this code says that the path stays
 *   readable but is not written.
 * - `not_found`: nothing is at the path.
 * - `not_a_file` and `not_a_directory`: the path names another kind.
 *   `edit_file` also answers `not_a_file` for a file whose content is not
 *   text (a NUL byte, or bytes that are not UTF-8), because such a file
 *   holds no text to replace.
 * - `not_empty`: the folder to delete holds entries (default until the
 *   Project Manager decides, #450: `delete_path` deletes an empty folder only).
 * - `exists`: something is already at the path that a move would create
 *   (default until the Project Manager decides, #450: `move_path` never
 *   overwrites).
 * - `read_failed`: the file system failed.
 * - `write_failed`: the file system failed while the tool wrote, created,
 *   deleted, or moved.
 * - `content_too_large`: the content to write is longer than
 *   `WRITE_TOOL_LIMITS.maxContentBytes`, or the file that `edit_file` reads,
 *   or the file that its edit would leave behind, is longer than
 *   `WRITE_TOOL_LIMITS.maxEditedBytes` (the read tools' own ceiling).
 * - `text_not_found`: the `old_text` of an edit stands nowhere in the file.
 * - `text_not_unique`: it stands in the file in more than one place, so the
 *   one place to change is not named. The file is untouched for both
 *   (Project Manager decision of 2026-12-14: an edit replaces exactly one
 *   occurrence). Two values added to the closed list under the same format
 *   version, which the version rule of `tool-call-record.ts` allows.
 * - `git_failed`: a Git tool refused (`reason`: one of `GIT_TOOL_REFUSALS`).
 *   Git's own text is never passed on.
 * - `shell_failed`: the shell tool could not start the command (`reason`: one
 *   of `SHELL_TOOL_REFUSALS`). A command that ran is answered, however it
 *   ended, so this code never carries the result of a command.
 * - `answer_too_large`: the answer is larger than `MAX_TOOL_ANSWER_BYTES`, or
 *   a tool's own bound on what one answer may hold.
 * - `answer_has_path`: the answer holds the repository's folder, as the
 *   resolution named it or as its real path, in any spelling that
 *   `holdsFolder` finds (default until the Project Manager decides, #450:
 *   also when the folder is in a file's content).
 * - `tool_failed`: the tool failed in another way.
 * - `record_failed`: the record of the allowed call was not taken, so its
 *   answer is withheld.
 */
export const TOOL_CALL_REFUSALS = Object.freeze([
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
] as const);
export type ToolCallRefusal = (typeof TOOL_CALL_REFUSALS)[number];

const RECORD_RESULTS: ReadonlySet<string> = new Set(TOOL_CALL_RECORD_RESULTS);

/**
 * The refusals that a tool itself may answer. A tool may answer
 * `answer_too_large` for its own bound, which a Git tool uses when Git wrote
 * more output than the tool takes and the command was killed, so that there
 * is nothing left to shorten.
 */
export type ToolRunRefusal = Extract<
  ToolCallRefusal,
  | "aborted"
  | "invalid_input"
  | "path_refused"
  | "path_denied"
  | "not_found"
  | "not_a_file"
  | "not_a_directory"
  | "not_empty"
  | "exists"
  | "read_failed"
  | "write_failed"
  | "content_too_large"
  | "text_not_found"
  | "text_not_unique"
  | "git_failed"
  | "shell_failed"
  | "answer_too_large"
>;

const TOOL_RUN_REFUSALS: ReadonlySet<string> = new Set<ToolRunRefusal>([
  "aborted",
  "invalid_input",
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
]);

/** What a call answers. */
export type ToolCallAnswer =
  | { readonly ok: true; readonly tool: string; readonly result: unknown }
  | {
      readonly ok: false;
      readonly code: ToolCallRefusal;
      readonly reason?:
        | EnforcementDenialReason
        | RepositoryFolderFailure
        | RepositoryPathRefusal
        | GitToolRefusal
        | ShellToolRefusal;
    };

/** What a tool's run answers: JSON data, or a refusal of its own. */
export type ToolRunOutcome =
  | { readonly ok: true; readonly result: unknown }
  | {
      readonly ok: false;
      readonly code: ToolRunRefusal;
      readonly reason?:
        RepositoryPathRefusal | GitToolRefusal | ShellToolRefusal;
    };

/** A refusal of a tool's own, which its run or its preparation answers. */
export type ToolRunFailure = Extract<ToolRunOutcome, { ok: false }>;

/**
 * What a tool's preparation resolved for its action (`prepare` of
 * `ToolDefinition`): where the action sends what it acts on, which the
 * dispatcher writes into the action's record, and whatever else the tool's
 * run needs, which the tool adds. It must be plain data: an object whose own
 * fields are all fields of data, with a destination of exactly its two
 * texts. The run gets a frozen copy of it, each field read once, whose
 * destination is the one that was recorded, so it acts with exactly the
 * values that were recorded, which a getter could otherwise answer apart.
 */
export interface ToolPrepared {
  readonly ok: true;
  /** Where the action sends what it acts on: a push's destination. */
  readonly destination: ToolActionDestination;
}

/**
 * What the preparation of a parsed call gives the dispatcher: the
 * destination to record and the run that takes exactly what was prepared,
 * or a refusal of the tool's own, after which no action is recorded and
 * nothing runs.
 */
export type ToolPreparation =
  | {
      readonly ok: true;
      readonly destination: ToolActionDestination;
      readonly run: (context: ToolRunContext) => Promise<ToolRunOutcome>;
    }
  | ToolRunFailure;

/** What a tool's run gets. */
export interface ToolRunContext {
  /**
   * The repository's top-level folder on this device, resolved for this
   * call. Never put it, or a path under it, in a result.
   */
  readonly folder: string;
  /**
   * The identity (device and file number) of `folder` that the resolution
   * read and found to be the linked folder's. A tool checks that the folder
   * it acts on still has it, and is not a link.
   */
  readonly folderIdentity: FileIdentity;
  /** The run's signal: stop at once when it aborts. */
  readonly signal: AbortSignal;
}

/**
 * A tool as its module defines it: a name, a strict input schema, the one
 * capability that it needs, and its run, with the preparation of its action
 * for a tool that has one (`Prepared`; `never` for a tool without one).
 */
export interface ToolDefinition<Input, Prepared extends ToolPrepared = never> {
  readonly name: string;
  /** A capability scoped to a repository (`CAPABILITY_SCOPE`). */
  readonly capability: Capability;
  /** A strict schema: unknown fields are refused. */
  readonly input: z.ZodType<Input>;
  /**
   * The path that a parsed input names, for the call's record: relative to
   * the repository's top-level folder, as it passed `parseRepositoryPath`,
   * or null. Never an absolute path: the recorder refuses one, and the call
   * is then refused (`record_failed`). Without it, or when it throws, the
   * record's path is null.
   */
  readonly recordPath?: (input: Input) => string | null;
  /**
   * What the tool's action acts on, for the record written before the action
   * (#36, #37, Project Manager decision of 2026-12-07): the kind of subject
   * that the tool has, which never changes with its input, and the subject's
   * text from a parsed input. A tool that declares it is recorded as an
   * action about to happen before it runs, and refused (`record_failed`)
   * when that record is not taken; a tool without it, such as a read tool,
   * is never recorded before it runs. A tool of a mutating capability must
   * declare it, with the kind of `MUTATING_SUBJECT_KINDS`: the registry
   * throws for such a tool without a subject, and for a kind that does not
   * fit its capability.
   *
   * `of` gives the path that the input names, relative to the repository,
   * for the kind `path`, and the command's text for the kind `command`; the
   * record holds its first `MAX_RECORDED_COMMAND_BYTES`. It gives null for
   * an input that names none. The dispatcher holds a `path` subject to the
   * lexical path rules itself (`parseRepositoryPath`), so `of` may give the
   * path as the call named it, and refuses the call (`path_refused`) when it
   * does not pass. A subject that does not come out as text that may be
   * recorded refuses the call as well (`record_failed`, recorded as
   * `record_refused`), and the action does not run: null, empty text, a
   * lone surrogate, and `of` that throws or gives anything but a string or
   * null. An invisible character (`INVISIBLE_CHARACTER`) does not refuse
   * the call: the record holds it escaped (`subjectEscaped`), and the tool
   * gets the input as it is. So no tool that declares a subject ever runs
   * with a subject that was not recorded.
   */
  readonly recordSubject?: {
    readonly kind: ToolActionSubjectKind;
    readonly of: (input: Input) => string | null;
  };
  /**
   * What the action needs from the device before it is recorded, for a tool
   * whose record must say more than its input does: a push, whose record
   * holds its destination (#36, Project Manager decision of 2026-12-23),
   * which comes from the repository's configuration and not from the agent.
   * A tool of `DESTINATION_CAPABILITY` must have it, with a subject, and a
   * tool of any other capability may not: the registry refuses any other
   * tool. The dispatcher resolves the repository's folder and runs the
   * preparation in it after the subject was read and before the action is
   * recorded; the record holds the destination that it gives, and the
   * dispatcher then runs `run` in the same folder with a frozen copy of what
   * it gave (`ToolPrepared`), so the action acts with exactly what was
   * recorded and reads nothing of it again. Only `ok: true` prepares the
   * action. A refusal of the tool's own answers the call, which is recorded
   * with that result and no action's record, since nothing was about to
   * happen; anything else that is not plain data with a destination of two
   * texts fails the call (`tool_failed`). It may only read: anything that it
   * changed would happen before the record. A tool without it is recorded
   * before its folder resolves, as before.
   */
  readonly prepare?: (
    input: Input,
    context: ToolRunContext,
  ) => Promise<Prepared | ToolRunFailure>;
  /**
   * The tool's run: for a tool with a preparation, after the record, with a
   * frozen copy of what the preparation gave (`prepared`); for any other
   * tool, `prepared` is never given.
   */
  readonly run: (
    input: Input,
    context: ToolRunContext,
    prepared: Prepared,
  ) => Promise<ToolRunOutcome>;
}

/**
 * What a tool's subject reader (`recordSubject.of`) gave for a parsed
 * input: the text of the subject, null for an input that names none, or a
 * reader that failed (`ok: false`: it threw, or gave anything but a string
 * or null). The three are told apart, so that a reader that failed is never
 * taken for an input that names no subject: the dispatcher refuses the call
 * either way, and an action is never recorded with what a failed reader
 * left behind.
 */
export type ToolSubjectRead =
  { readonly ok: true; readonly text: string | null } | { readonly ok: false };

const NO_SUBJECT_READ: ToolSubjectRead = Object.freeze({
  ok: true,
  text: null,
} as const);
const SUBJECT_READ_FAILED: ToolSubjectRead = Object.freeze({
  ok: false,
} as const);

/** A tool as the registry holds it, its input type closed in. */
export interface Tool {
  readonly name: string;
  readonly capability: Capability;
  /**
   * The kind of subject that the tool's action is recorded with before it
   * runs, or null for a tool whose call is recorded only once it has its
   * answer, such as a read tool (`recordSubject` of `ToolDefinition`).
   */
  readonly subject: ToolActionSubjectKind | null;
  /**
   * Whether the tool prepares its action before it is recorded (`prepare`
   * of `ToolDefinition`): a tool of `DESTINATION_CAPABILITY` must, and a tool
   * of any other capability may not, as the registry and the dispatcher hold
   * it. Its parse gives a preparation exactly when this is true.
   */
  readonly prepares: boolean;
  /**
   * Parses the input; an allowed call then runs it, and records `path` and,
   * for a tool with a subject, `subject`. Never throws.
   */
  readonly parse: (input: unknown) =>
    | {
        readonly ok: true;
        readonly path: string | null;
        /** What the tool's subject reader gave (`ToolSubjectRead`). */
        readonly subject: ToolSubjectRead;
        /**
         * The preparation of the action (`prepare` of `ToolDefinition`), or
         * null for a tool without one (`prepares`). The dispatcher records
         * what it gives and then runs the run that it gives, never `run`.
         */
        readonly prepare:
          ((context: ToolRunContext) => Promise<ToolPreparation>) | null;
        /**
         * Runs the tool. For a tool with a preparation it prepares and then
         * runs, with nothing between the two, as a caller that records
         * nothing, such as a test, needs; the dispatcher uses `prepare`.
         */
        readonly run: (context: ToolRunContext) => Promise<ToolRunOutcome>;
      }
    | { readonly ok: false };
}

/**
 * The own fields of plain data, copied, or null for anything else: an
 * object of `Object.prototype` or of no prototype, whose own fields are all
 * fields of data under a text key. Each field is read once, from its
 * descriptor, so no getter runs and the copy holds what was read.
 */
function plainFields(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const prototype: unknown = Reflect.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return null;
  }
  const fields: [string, unknown][] = [];
  for (const key of Reflect.ownKeys(value)) {
    const field = Reflect.getOwnPropertyDescriptor(value, key);
    if (typeof key !== "string" || field === undefined || !("value" in field)) {
      return null;
    }
    fields.push([key, field.value]);
  }
  return Object.fromEntries(fields);
}

/**
 * What a preparation gave (`ToolPrepared`), copied once for both the record
 * and the run: a frozen copy of its own fields, with its destination a
 * frozen copy of its two texts; or null when either is not plain data
 * (`plainFields`), or when the destination holds anything but the texts
 * `remote` and `ref`, a field beside them included. The dispatcher records
 * the destination of this copy, and the run gets the copy itself, so that a
 * field cannot answer the record and the run apart.
 */
function preparedCopy(outcome: unknown):
  | (Readonly<Record<string, unknown>> & {
      readonly destination: ToolActionDestination;
    })
  | null {
  const fields = plainFields(outcome);
  const destination = fields === null ? null : plainFields(fields.destination);
  if (fields === null || destination === null) {
    return null;
  }
  const { remote, ref, ...beside } = destination;
  if (
    typeof remote !== "string" ||
    typeof ref !== "string" ||
    Object.keys(beside).length > 0
  ) {
    return null;
  }
  return Object.freeze({
    ...fields,
    destination: Object.freeze({ remote, ref }),
  });
}

export function defineTool<Input, Prepared extends ToolPrepared = never>(
  definition: ToolDefinition<Input, Prepared>,
): Tool {
  const { name, capability, input, recordPath, recordSubject, prepare, run } =
    definition;
  return Object.freeze({
    name,
    capability,
    subject: recordSubject === undefined ? null : recordSubject.kind,
    prepares: prepare !== undefined,
    parse: (value: unknown) => {
      let parsed: ReturnType<typeof input.safeParse>;
      try {
        parsed = input.safeParse(value);
      } catch {
        return Object.freeze({ ok: false } as const);
      }
      if (!parsed.success) {
        return Object.freeze({ ok: false } as const);
      }
      const data = parsed.data;
      let path: string | null;
      try {
        path = recordPath === undefined ? null : recordPath(data);
      } catch {
        path = null;
      }
      // A reader that throws, or gives anything but a string or null, is
      // its own answer: it is never taken for an input that names no
      // subject, which would let the action run unrecorded.
      let subject: ToolSubjectRead = NO_SUBJECT_READ;
      if (recordSubject !== undefined) {
        try {
          const text: unknown = recordSubject.of(data);
          subject =
            typeof text === "string" || text === null
              ? Object.freeze({ ok: true, text } as const)
              : SUBJECT_READ_FAILED;
        } catch {
          subject = SUBJECT_READ_FAILED;
        }
      }
      if (prepare === undefined) {
        return Object.freeze({
          ok: true,
          path,
          subject,
          prepare: null,
          // A tool without a preparation is never given one.
          run: (context: ToolRunContext) =>
            run(data, context, undefined as never),
        } as const);
      }
      // The run gets a frozen copy of what the preparation gave, and the
      // dispatcher records the destination of that very copy.
      const prepared = async (
        context: ToolRunContext,
      ): Promise<ToolPreparation> => {
        const outcome = await prepare(data, context);
        // Each field read once, from its own data: a getter, which could
        // answer the record and the run apart, or a refusal and an action
        // apart, fails the call.
        const fields = plainFields(outcome);
        if (fields === null) {
          throw new TypeError("A preparation gave what is not plain data");
        }
        // Only `ok: true` prepared the action. Anything else goes to the
        // dispatcher as the frozen copy of its fields, which answers a
        // refusal of the tool's own and refuses anything else
        // (`tool_failed`).
        if (fields.ok !== true) {
          return Object.freeze(fields) as unknown as ToolRunFailure;
        }
        const copy = preparedCopy(fields);
        if (copy === null) {
          throw new TypeError("A preparation gave what is not plain data");
        }
        return Object.freeze({
          ok: true,
          destination: copy.destination,
          run: (runContext: ToolRunContext) =>
            run(data, runContext, copy as unknown as Prepared),
        } as const);
      };
      return Object.freeze({
        ok: true,
        path,
        subject,
        prepare: prepared,
        run: async (context: ToolRunContext) => {
          const preparation = await prepared(context);
          return preparation.ok ? preparation.run(context) : preparation;
        },
      } as const);
    },
  });
}

/** The tools of this device, by name. Frozen. */
export interface ToolRegistry {
  /** The tool with exactly this name, or null. */
  readonly get: (name: unknown) => Tool | null;
  readonly names: () => readonly string[];
}

/**
 * Whether the capability's actions change the device
 * (`MUTATING_CAPABILITIES`), narrowed so that `MUTATING_SUBJECT_KINDS`
 * holds the kind of subject that such a tool declares.
 */
function mutates(capability: Capability): capability is MutatingCapability {
  return MUTATING_CAPABILITIES.has(capability);
}

/**
 * Creates the registry. It throws for a name outside `TOOL_NAME_PATTERN`,
 * a name given twice, a capability that is not scoped to a repository, a
 * tool of a mutating capability that declares no subject, a subject whose
 * kind does not fit the tool's capability, and a preparation against the
 * rule below, so that a wrong tool never starts.
 *
 * A tool of a mutating capability (`MUTATING_CAPABILITIES`: `repo.write`,
 * `git.commit`, `git.push`, and `terminal.execute`) acts on the device, so
 * it must declare what its action acts on, and with the kind that
 * `MUTATING_SUBJECT_KINDS` gives for its capability: `command` for
 * `terminal.execute`, and `path` for `repo.write`, `git.commit`, and
 * `git.push`. A commit and a push name the part of the working tree that
 * the action covers, `.` for the whole repository. Without this rule a
 * write or a shell tool could be added with no record before its action.
 *
 * A tool of `DESTINATION_CAPABILITY` (`git.push`) must prepare its action
 * (`prepare` of `ToolDefinition`), so that its record holds its destination
 * (#36, Project Manager decision of 2026-12-23), and a tool of any other
 * capability may not. A tool that prepares its action must declare a
 * subject as well: without one, nothing would be recorded before it.
 */
export function createToolRegistry(tools: readonly Tool[]): ToolRegistry {
  const held = new Map<string, Tool>();
  for (const tool of tools) {
    if (!TOOL_NAME_PATTERN.test(tool.name)) {
      throw new Error("A tool's name does not fit TOOL_NAME_PATTERN");
    }
    if (held.has(tool.name)) {
      throw new Error("Two tools have the same name");
    }
    if (
      !Object.hasOwn(CAPABILITY_SCOPE, tool.capability) ||
      CAPABILITY_SCOPE[tool.capability] !== "repository"
    ) {
      throw new Error("A tool's capability is not scoped to a repository");
    }
    if (mutates(tool.capability)) {
      const kind = MUTATING_SUBJECT_KINDS[tool.capability];
      if (tool.subject === null) {
        throw new Error("A tool of a mutating capability declares no subject");
      }
      if (tool.subject !== kind) {
        throw new Error("A tool's subject kind does not fit its capability");
      }
    }
    if (tool.prepares === true && tool.subject === null) {
      throw new Error("A tool that prepares its action declares no subject");
    }
    if (tool.capability === DESTINATION_CAPABILITY && tool.prepares !== true) {
      throw new Error(
        "A tool of DESTINATION_CAPABILITY does not prepare its action",
      );
    }
    if (tool.capability !== DESTINATION_CAPABILITY && tool.prepares === true) {
      throw new Error(
        "A tool that prepares its action is not of DESTINATION_CAPABILITY",
      );
    }
    held.set(tool.name, tool);
  }
  const names = Object.freeze([...held.keys()]);
  return Object.freeze({
    get: (name: unknown) =>
      typeof name === "string" ? (held.get(name) ?? null) : null,
    names: () => names,
  });
}

/** What a call gets from the executor: its `RunExecution`, or these of it. */
export type ToolCallContext = Pick<RunExecution, "run" | "check" | "signal">;

export interface ToolDispatcherOptions {
  readonly registry: ToolRegistry;
  /**
   * The repository link service's `resolveFolder`: the folder of the
   * signed-in account's link of the repository, resolved for each call.
   */
  readonly resolveFolder: (
    repositoryId: RepositoryId,
  ) => Promise<RepositoryFolderResolution>;
  /**
   * The system's `realpath` (`fs.promises.realpath`), the one that the tools
   * check the repository's folder with (`resolveRepositoryRoot` of
   * `read-tools.ts`). The dispatcher calls it once for each resolution of
   * the folder, with the folder that the resolution named, before the tool
   * runs, so that the check of the answer (`holdsFolder`) knows the folder's
   * real path as well. The two differ for a folder reached through a
   * junction, a symbolic link, or a `subst` drive, and the real path is
   * where a command runs, so the logs, caches, and coverage files that it
   * leaves hold that one. A real path that cannot be read, or that is not
   * text, refuses the call with `read_failed` before the tool runs: fail
   * closed, with no new code. (The tool's own check reads a link first, so
   * it answers a folder swapped for a link that leads nowhere with
   * `path_refused`.)
   * The entry point gives it. Without it, an answer is checked against the
   * folder that the resolution named only, as a test's fake folder needs.
   */
  readonly realpath?: (folder: string) => Promise<string>;
  /**
   * The enforcement point's recorder, which takes the `ToolCallRecord` of
   * every allowed call: the very instance that the enforcement point got,
   * never a second file recorder on the same folder (a second writer) or a
   * recorder in memory (nothing kept on the device). A call whose record is
   * not taken is refused (`record_failed`).
   */
  readonly recorder: EnforcementRecorder;
  /** The wall clock, read once for each record. */
  readonly now: () => Date;
  /**
   * The source of the calls' IDs (`callId`), called once for every call
   * that reaches the check, immediately before it, so that the check, and
   * every record of the call, gets the same ID. Defaults to
   * `crypto.randomUUID`; a test gives its own, as it gives the clock. A
   * source that throws, or gives anything but an ID of
   * `TOOL_CALL_ID_PATTERN`, refuses the call with `record_failed` before the
   * check: nothing of it is checked, recorded, or run, a shell start's
   * record included.
   */
  readonly newCallId?: () => string;
}

export interface ToolDispatcher {
  /** Runs one tool call of the run's agent. Never rejects. */
  readonly call: (
    context: ToolCallContext,
    name: unknown,
    input: unknown,
  ) => Promise<ToolCallAnswer>;
}

function refuse(
  code: ToolCallRefusal,
  reason?:
    | EnforcementDenialReason
    | RepositoryFolderFailure
    | RepositoryPathRefusal
    | GitToolRefusal
    | ShellToolRefusal,
): ToolCallAnswer {
  return Object.freeze(
    reason === undefined ? { ok: false, code } : { ok: false, code, reason },
  );
}

/**
 * The input as JSON data: a copy of its own enumerable data, so that a
 * field is never taken from a prototype and the tool parses what was
 * checked, or `undefined` when it is not JSON data or too large. It never
 * throws.
 */
function jsonInput(input: unknown): { readonly value: unknown } | undefined {
  try {
    const json = JSON.stringify(input);
    if (
      typeof json !== "string" ||
      Buffer.byteLength(json, "utf8") > MAX_TOOL_INPUT_BYTES
    ) {
      return undefined;
    }
    return { value: JSON.parse(json) as unknown };
  } catch {
    return undefined;
  }
}

const ABORTED: unique symbol = Symbol("aborted");
const FAILED: unique symbol = Symbol("failed");

/**
 * What `work` gives, `FAILED` when it rejects, or `ABORTED` once the signal
 * aborts, whichever comes first.
 */
function untilAborted<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T | typeof ABORTED | typeof FAILED> {
  if (signal.aborted) {
    return Promise.resolve(ABORTED);
  }
  return new Promise((resolve) => {
    const onAbort = () => resolve(ABORTED);
    signal.addEventListener("abort", onAbort, { once: true });
    const done = (value: T | typeof FAILED) => {
      signal.removeEventListener("abort", onAbort);
      resolve(value);
    };
    void work.then(done, () => done(FAILED));
  });
}

/**
 * A run of separators in a JSON text that `JSON.stringify` wrote: a slash,
 * or a backslash, which JSON writes as two (`\\`), any number of either,
 * mixed. Inside a string of such a text a backslash always begins an
 * escape, and `\\` is the only escape that ends with one, so a run of
 * backslashes pairs up from its first: each pair is one backslash of the
 * data, and an odd one left over begins the escape of another character
 * (`\n`, `\"`, `\u0001`), which is no separator. A global search tries each
 * start from the left and so pairs them in exactly this way. It takes
 * linear time: one alternation of two fixed texts, repeated, with nothing
 * after it to backtrack into.
 */
const SEPARATOR_RUN = /(?:\\\\|\/)+/g;

/**
 * A JSON text as the folder check compares it: in lower case and then in
 * upper case, the same in every locale, so that letters that lower case
 * alone writes apart meet (a Greek capital sigma at the end of a word,
 * which lower case writes as `ς`, and `σ`), with each run of separators
 * (`SEPARATOR_RUN`) written as one slash. A few letters that NTFS keeps
 * apart meet as well (`ı` and `i`, `ß` and `ss`), so an answer that names
 * such another folder is refused: the check errs on the side of refusing.
 */
function comparedForm(json: string): string {
  return json.toLowerCase().toUpperCase().replace(SEPARATOR_RUN, "/");
}

/**
 * Whether the JSON text of an answer holds one of the folders: the folder
 * that the resolution named and, where the dispatcher read it, its real
 * path, which a command's logs and caches hold. The text is compared as JSON
 * writes it, in any case, and with any run of either separator between the
 * folder's names, so a backslash that a JSON file or a program's own quoting
 * doubles (`C:\\repo`, four in the answer's own text), a JSON text inside a
 * file's content, and mixed or doubled slashes are found as well as the
 * plain folder; the escape of another character is never taken for a
 * separator. It has no boundary: a folder that a longer name begins with
 * (`/home/me/repo-old` where the folder is `/home/me/repo`) is found too,
 * beside either folder and in every spelling above (`C:\\work\\repo-old`
 * in a JSON file), while a path that shares only a part of the folder
 * (`/home/me/rep`, another parent) is not. Its time is linear in the size
 * of the answer: one lower-casing and one upper-casing, one replacement,
 * and one search per folder.
 * A folder that is not text cannot be compared and throws, so that the
 * answer is never given unchecked.
 */
export function holdsFolder(json: string, folders: readonly string[]): boolean {
  const text = comparedForm(json);
  return folders.some((folder) => {
    if (typeof folder !== "string") {
      throw new TypeError("A folder to look for is not text");
    }
    const written = comparedForm(JSON.stringify(folder).slice(1, -1));
    return written !== "" && text.includes(written);
  });
}

/**
 * Handles the rejection of a thenable, so that a recorder that returned a
 * promise leaves no unhandled rejection. It never throws.
 */
function settleQuietly(value: unknown): void {
  try {
    if (
      (typeof value === "object" && value !== null) ||
      typeof value === "function"
    ) {
      const then: unknown = (value as { then?: unknown }).then;
      if (typeof then === "function") {
        then.call(value, undefined, () => undefined);
      }
    }
  } catch {
    // Nothing more to do.
  }
}

/**
 * A new ID of a call from the source, or null when the source throws or
 * gives anything but an ID of `TOOL_CALL_ID_PATTERN`.
 */
function callIdOf(newCallId: () => string): string | null {
  try {
    const id: unknown = newCallId();
    return typeof id === "string" && TOOL_CALL_ID_PATTERN.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** The ISO time of a genuine, valid Date from the clock, or null. */
function timeOf(now: () => Date): string | null {
  try {
    const ms = Date.prototype.getTime.call(now());
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  } catch {
    return null;
  }
}

/** The answer that refuses an allowed call before its tool runs. */
interface RefusedCall {
  readonly ok: false;
  readonly answer: ToolCallAnswer;
}

/**
 * The repository's folder, resolved for an allowed call: the context that
 * its tool runs with, and the spellings of the folder that its answer may
 * not hold (`holdsFolder`): the folder that the resolution named and, where
 * the dispatcher read it and it differs, its real path.
 */
interface ResolvedFolder {
  readonly ok: true;
  readonly context: ToolRunContext;
  readonly folders: readonly string[];
}

/**
 * An action that its tool prepared (`prepare` of `ToolDefinition`): the
 * context of the folder that the preparation ran in, with the spellings of
 * that folder that the answer may not hold, the destination that the
 * action's record holds, and the run that takes exactly what was prepared.
 */
interface PreparedAction {
  readonly ok: true;
  readonly context: ToolRunContext;
  readonly folders: readonly string[];
  readonly destination: ToolActionDestination;
  readonly run: (context: ToolRunContext) => Promise<ToolRunOutcome>;
}

/**
 * The action that a preparation gave, or the answer that refuses the call:
 * the tool's own refusal, with its reason, or `tool_failed` for a
 * preparation that failed or gave anything else, a destination that is not
 * two texts included. The destination is read once, into a frozen object
 * of its two texts, which is what the record holds; the recorder holds it
 * to the rules of a push's destination (`git-push-destination.ts`). It
 * never throws.
 */
function preparedAction(
  outcome: ToolPreparation | typeof FAILED,
  resolved: ResolvedFolder,
): PreparedAction | RefusedCall {
  const failed = { ok: false, answer: refuse("tool_failed") } as const;
  try {
    if (outcome === FAILED || typeof outcome !== "object" || outcome === null) {
      return failed;
    }
    if (outcome.ok !== true) {
      return TOOL_RUN_REFUSALS.has(outcome.code)
        ? { ok: false, answer: refuse(outcome.code, outcome.reason) }
        : failed;
    }
    const destination: unknown = outcome.destination;
    const run: unknown = outcome.run;
    if (
      typeof destination !== "object" ||
      destination === null ||
      typeof run !== "function"
    ) {
      return failed;
    }
    const { remote, ref } = destination as {
      readonly remote?: unknown;
      readonly ref?: unknown;
    };
    if (typeof remote !== "string" || typeof ref !== "string") {
      return failed;
    }
    return {
      ok: true,
      context: resolved.context,
      folders: resolved.folders,
      destination: Object.freeze({ remote, ref }),
      run: run as PreparedAction["run"],
    };
  } catch {
    return failed;
  }
}

export function createToolDispatcher(
  options: ToolDispatcherOptions,
): ToolDispatcher {
  const { registry, resolveFolder, realpath, recorder, now } = options;
  const newCallId = options.newCallId ?? (() => randomUUID());

  /**
   * Whether the recorder took the record: it answered `undefined`, as the
   * enforcement point counts it. Any other answer counts as not taken, a
   * promise included, whose rejection is then handled.
   */
  function taken(entry: EnforcementRecord): boolean {
    let answer: unknown;
    try {
      answer = recorder.record(entry);
    } catch {
      return false;
    }
    if (answer !== undefined) {
      settleQuietly(answer);
      return false;
    }
    return true;
  }

  /**
   * Records the answer of an allowed call, and gives it only when the
   * recorder took the record: `undefined`, as the enforcement point counts
   * it. Otherwise, a clock without a valid time included, the call is
   * refused with `record_failed`.
   */
  function recorded(
    answer: ToolCallAnswer,
    entry: Omit<ToolCallRecord, "result" | "at">,
  ): ToolCallAnswer {
    const at = timeOf(now);
    if (at === null) {
      return refuse("record_failed");
    }
    // `unknown_tool`, `denied`, and `record_failed` never come after the
    // check; they are recorded as `tool_failed`, never as given.
    const result: ToolCallRecordResult = answer.ok
      ? "ok"
      : RECORD_RESULTS.has(answer.code)
        ? (answer.code as ToolCallRecordResult)
        : "tool_failed";
    return taken(Object.freeze({ ...entry, result, at }))
      ? answer
      : refuse("record_failed");
  }

  /**
   * Refuses a call whose action could not be recorded, and leaves a line
   * for the attempt: one `tool_call_allowed` record with no path and the
   * result `record_refused`, so that attempts with a subject that cannot be
   * recorded are not unbounded and invisible. The call is refused with
   * `record_failed` whether or not that line is taken; a clock without a
   * valid time and a recorder that refuses leave no line, because none can
   * be written then.
   */
  function recordRefused(
    entry: Omit<ToolCallRecord, "path" | "result" | "at">,
  ): ToolCallAnswer {
    const at = timeOf(now);
    if (at !== null) {
      taken(
        Object.freeze({
          ...entry,
          path: null,
          result: "record_refused",
          at,
        } as const),
      );
    }
    return refuse("record_failed");
  }

  /**
   * The context of an allowed call's run: the repository's folder, resolved
   * for the call, with the spellings of it that the answer may not hold (its
   * real path, read once here, beside it); or the answer that refuses the
   * call, after which the held action has ended. `call` awaits it and then
   * `prepareIn` or `runIn` directly, never through a function that awaits
   * them in turn, so that the record of a call that an abort ended is
   * written two microtask turns after the abort, whichever step it ended
   * (`QUIT_DRAIN_MICROTASK_TURNS` of `close-on-quit.ts`).
   */
  async function contextOf(
    repositoryId: RepositoryId,
    signal: AbortSignal,
    end: () => void,
  ): Promise<ResolvedFolder | RefusedCall> {
    // An abort while the folder resolves answers at once, also when the
    // resolution hangs. The held action ends at once as well: the resolution
    // only reads the identity of the repository's folders, and no tool runs
    // after an abort.
    const resolving = (async () => resolveFolder(repositoryId))();
    const resolved = await untilAborted(resolving, signal);
    if (resolved === ABORTED || signal.aborted) {
      end();
      return { ok: false, answer: refuse("aborted") };
    }
    // A resolution that failed, or that is not an object at all, leaves the
    // repository unavailable.
    const resolution: RepositoryFolderResolution =
      resolved === FAILED || typeof resolved !== "object" || resolved === null
        ? Object.freeze({ ok: false, reason: "unavailable" })
        : resolved;
    if (!resolution.ok) {
      end();
      return {
        ok: false,
        answer: refuse("repository_unavailable", resolution.reason),
      };
    }
    const folder = resolution.folder;
    const folderIdentity = resolution.identity;
    const context: ToolRunContext = { folder, folderIdentity, signal };
    if (realpath === undefined) {
      return { ok: true, context, folders: [folder] };
    }
    // The folder's real path, read once for this resolution and before the
    // tool runs, so that the answer is checked against it as well. An abort
    // while it is read answers at once, as one during the resolution does. A
    // real path that cannot be read, or that is not text, refuses the call
    // with `read_failed`, and nothing runs: an answer is never checked
    // without it.
    const reading = (async () => realpath(folder))();
    const real = await untilAborted(reading, signal);
    if (real === ABORTED || signal.aborted) {
      end();
      return { ok: false, answer: refuse("aborted") };
    }
    if (typeof real !== "string" || real === "") {
      end();
      return { ok: false, answer: refuse("read_failed") };
    }
    return {
      ok: true,
      context,
      folders: real === folder ? [folder] : [folder, real],
    };
  }

  /**
   * Runs an allowed call's preparation (`prepare` of `ToolDefinition`) in
   * its resolved folder, before its action is recorded. It gives the
   * folder's context and spellings, the destination to record, and the run
   * that takes exactly what was prepared; or the answer that refuses the
   * call, after which nothing has been recorded and the held action has
   * ended, or ends once the preparation settled.
   */
  async function prepareIn(
    prepare: (context: ToolRunContext) => Promise<ToolPreparation>,
    resolved: ResolvedFolder,
    end: () => void,
  ): Promise<PreparedAction | RefusedCall> {
    const { context } = resolved;
    const { signal } = context;
    // No preparation starts after an abort, as no tool's run does.
    if (signal.aborted) {
      end();
      return { ok: false, answer: refuse("aborted") };
    }
    // The preparation runs Git in the repository, so the action is held
    // until it settled, also after an abort, as it is for a tool's run.
    const work = (async () => prepare(context))();
    const outcome = await untilAborted(work, signal);
    if (outcome === ABORTED || signal.aborted) {
      void work.then(end, end);
      return { ok: false, answer: refuse("aborted") };
    }
    const action = preparedAction(outcome, resolved);
    if (!action.ok) {
      end();
    }
    return action;
  }

  /**
   * Runs an allowed call in its resolved folder, and checks its answer
   * against every spelling of that folder in `folders`. The held action ends
   * once the tool settled.
   */
  async function runIn(
    tool: Tool,
    run: (context: ToolRunContext) => Promise<ToolRunOutcome>,
    context: ToolRunContext,
    folders: readonly string[],
    end: () => void,
  ): Promise<ToolCallAnswer> {
    const { signal } = context;
    // No tool starts after an abort, also one that came while a prepared
    // action was recorded.
    if (signal.aborted) {
      end();
      return refuse("aborted");
    }
    // The action is held until the tool settled, also after an abort.
    const work = (async () => run(context))();
    void work.then(end, end);
    const outcome = await untilAborted(work, signal);
    if (outcome === ABORTED || signal.aborted) {
      return refuse("aborted");
    }
    if (outcome === FAILED) {
      return refuse("tool_failed");
    }
    if (typeof outcome !== "object" || outcome === null) {
      return refuse("tool_failed");
    }
    if (outcome.ok !== true) {
      return TOOL_RUN_REFUSALS.has(outcome.code)
        ? refuse(outcome.code, outcome.reason)
        : refuse("tool_failed");
    }

    // The answer is the JSON text's data, checked as it will be sent.
    let json: string | undefined;
    try {
      json = JSON.stringify(outcome.result);
    } catch {
      json = undefined;
    }
    if (json === undefined) {
      return refuse("tool_failed");
    }
    if (Buffer.byteLength(json, "utf8") > MAX_TOOL_ANSWER_BYTES) {
      return refuse("answer_too_large");
    }
    if (holdsFolder(json, folders)) {
      return refuse("answer_has_path");
    }
    return Object.freeze({
      ok: true,
      tool: tool.name,
      result: JSON.parse(json) as unknown,
    });
  }

  async function call(
    context: ToolCallContext,
    name: unknown,
    input: unknown,
  ): Promise<ToolCallAnswer> {
    const tool = registry.get(name);
    if (tool === null) {
      return refuse("unknown_tool");
    }
    // The same rule as the registry's, checked again on every call, because
    // `ToolRegistry` is an interface: a dispatcher built with another one,
    // such as a bare object of a test harness, was never held to it. A tool
    // of a mutating capability whose subject is not the kind that
    // `MUTATING_SUBJECT_KINDS` names for that capability is refused here,
    // before the check, before anything is recorded, and before anything
    // runs, so that no action can happen without a record before it.
    if (
      mutates(tool.capability) &&
      tool.subject !== MUTATING_SUBJECT_KINDS[tool.capability]
    ) {
      return refuse("tool_failed");
    }
    // The registry's rule of a preparation, held again on every call for the
    // same reason: a push prepares its action, so that its record holds its
    // destination, and no tool of another capability does. A tool that
    // prepares has a subject then, since the rule above holds a push to one.
    if (
      (tool.capability === DESTINATION_CAPABILITY && tool.prepares !== true) ||
      (tool.capability !== DESTINATION_CAPABILITY && tool.prepares === true)
    ) {
      return refuse("tool_failed");
    }
    const { run, check, signal } = context;
    if (signal.aborted) {
      return refuse("aborted");
    }

    // The call's own ID, made once for it before the check: the check
    // writes it in the record of an allowed shell start, and every record
    // that the dispatcher writes of the call carries it, so that a reader
    // matches a start's and an action's line to the call's line (#36,
    // Project Manager decisions of 2026-12-23). Without an ID no line of
    // the call can be written, so the call is refused before the check, and
    // nothing of it is checked, recorded, or run.
    const callId = callIdOf(newCallId);
    if (callId === null) {
      return refuse("record_failed");
    }

    // Exactly the tool's capability, for the run's agent on the run's
    // repository; the enforcement point takes both from the run again. The
    // call's ID goes beside the request, never in it.
    let decision: ReturnType<typeof check>;
    try {
      decision = check(
        {
          agentId: run.agentId,
          capability: tool.capability,
          repositoryId: run.repositoryId,
        },
        callId,
      );
    } catch {
      return refuse("denied", "check_failed");
    }
    if (typeof decision !== "object" || decision === null) {
      return refuse("denied", "check_failed");
    }
    if (decision.allowed !== true) {
      return refuse(
        "denied",
        decision.allowed === false ? decision.reason : "check_failed",
      );
    }
    const allowed = decision;
    let ended = false;
    const end = () => {
      if (!ended) {
        ended = true;
        try {
          allowed.end();
        } catch {
          // The supervisor's `end` never throws; a call still answers.
        }
      }
    };
    // Act only on the request that was checked, and only when it is the
    // tool's capability on the run's repository.
    const checked = allowed.request;
    if (
      checked.capability !== tool.capability ||
      !("repositoryId" in checked) ||
      checked.repositoryId !== run.repositoryId
    ) {
      end();
      return refuse("denied", "check_failed");
    }

    // From here on, the call is allowed: whatever it answers is recorded
    // first, with the path that its input names when it parsed.
    const shared = {
      callId,
      tool: tool.name,
      capability: tool.capability,
      runId: run.runId,
      agentId: run.agentId,
      repositoryId: checked.repositoryId,
      providerConnectionId: run.providerConnectionId,
    } as const;
    const entry = { kind: "tool_call_allowed", ...shared } as const;

    const plain = jsonInput(input);
    let parsed: ReturnType<Tool["parse"]> | undefined;
    try {
      parsed = plain === undefined ? undefined : tool.parse(plain.value);
    } catch {
      end();
      return recorded(refuse("tool_failed"), { ...entry, path: null });
    }
    if (parsed === undefined || !parsed.ok) {
      end();
      return recorded(refuse("invalid_input"), { ...entry, path: null });
    }
    // A path that a reader could misread is recorded as null.
    const path = recordablePath(parsed.path);
    // A parse gives a preparation exactly when its tool prepares its action,
    // which the rule above held to the tool's capability: a hand-built tool
    // that does otherwise fails, so that a push never acts without what it
    // prepared, and no other tool prepares.
    if ((typeof parsed.prepare === "function") !== (tool.prepares === true)) {
      end();
      return recorded(refuse("tool_failed"), { ...entry, path });
    }
    // The action that the tool prepared, for a tool with a preparation.
    let prepared: PreparedAction | null = null;
    // A tool that declares a subject is about to act on the device: the
    // action is recorded, and the record flushed to disk, before the tool
    // runs (#36, #37, Project Manager decision of 2026-12-07). A tool
    // without a subject, such as a read tool, records nothing here.
    if (tool.subject !== null) {
      const read = parsed.subject;
      // The subject's reader failed: nothing is known about the action, so
      // it does not happen. The attempt leaves one line, `record_refused`.
      if (!read.ok) {
        end();
        return recordRefused(entry);
      }
      // A `path` subject is held to the lexical path rules here, before the
      // recorder sees it: the dispatcher never hands raw text to the
      // recorder, and a path that the rules refuse, null included, refuses
      // the call with its reason instead of being recorded as no subject.
      let text = read.text;
      if (tool.subject === "path") {
        const named = parseRepositoryPath(text);
        if (!named.ok) {
          end();
          return recorded(refuse("path_refused", named.reason), {
            ...entry,
            path,
          });
        }
        // The value that passed the rules, never the text that went in, so
        // that the record holds exactly what was checked.
        text = named.path.text;
      }
      // An invisible character in the text is escaped in the record only;
      // the tool runs with the input as it is.
      const subject = recordableSubject(tool.subject, text);
      // A subject that may not be recorded refuses the call: the action
      // never runs unrecorded, and the record never names another subject
      // than the action's. With the rule that this call was held to above,
      // a call of a mutating capability can never run with a subject of
      // null, whichever registry the dispatcher was built with.
      if (!subject.ok) {
        end();
        return recordRefused(entry);
      }
      // A tool with a preparation, a push, resolves what its record holds
      // besides the subject before the record is written (#36, Project
      // Manager decision of 2026-12-23): its folder resolves first, the
      // preparation reads the destination in it, and the action later runs
      // in the same folder with exactly what was prepared and recorded. A
      // refusal before the record, an abort included, is recorded as the
      // call's result, with no action's record, as any refusal that comes
      // before an action's record is: nothing was about to happen.
      if (typeof parsed.prepare === "function") {
        let preparation: PreparedAction | RefusedCall;
        try {
          const resolved = await contextOf(checked.repositoryId, signal, end);
          preparation = resolved.ok
            ? await prepareIn(parsed.prepare, resolved, end)
            : resolved;
        } catch {
          // A resolution that threw while it was read: nothing runs yet, so
          // the held action ends here, and the call is recorded as failed.
          end();
          preparation = { ok: false, answer: refuse("tool_failed") };
        }
        if (!preparation.ok) {
          return recorded(preparation.answer, { ...entry, path });
        }
        if (signal.aborted) {
          end();
          return recorded(refuse("aborted"), { ...entry, path });
        }
        prepared = preparation;
      }
      // A clock without a valid time refuses the call and leaves no line:
      // no record can be stamped.
      const at = timeOf(now);
      if (at === null) {
        end();
        return refuse("record_failed");
      }
      const action: ToolActionRecord = {
        kind: "tool_action_started",
        ...shared,
        subjectKind: tool.subject,
        subject: subject.subject,
        subjectTruncated: subject.truncated,
        subjectEscaped: subject.escaped,
        // Only a prepared action, a push's, has a destination to record.
        ...(prepared === null ? {} : { destination: prepared.destination }),
        at,
      };
      if (!taken(Object.freeze(action))) {
        // The answer of the call is withheld, and no result is recorded:
        // nothing ran, the disk just failed, and `record_failed` is never a
        // recorded result.
        end();
        return refuse("record_failed");
      }
    }
    let answer: ToolCallAnswer;
    try {
      if (prepared === null) {
        const resolved = await contextOf(checked.repositoryId, signal, end);
        answer = resolved.ok
          ? await runIn(
              tool,
              parsed.run,
              resolved.context,
              resolved.folders,
              end,
            )
          : resolved.answer;
      } else {
        answer = await runIn(
          tool,
          prepared.run,
          prepared.context,
          prepared.folders,
          end,
        );
      }
    } catch {
      // A resolution that threw while it was read, before any tool ran, or
      // an answer that could not be checked once the tool settled: the held
      // action ends, once, either way.
      end();
      answer = refuse("tool_failed");
    }
    return recorded(answer, { ...entry, path });
  }

  return Object.freeze({
    call: (context: ToolCallContext, name: unknown, input: unknown) =>
      call(context, name, input).catch(() => refuse("tool_failed")),
  });
}
