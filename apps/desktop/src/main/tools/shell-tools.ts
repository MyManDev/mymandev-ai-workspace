// The shell tool of an agent's run (#36, third slice; Project Manager
// decision of 2026-11-25: read tools first, then write and Git, then the
// shell). One tool, `run_command`, which runs one command in the
// repository's own top-level folder and needs exactly `terminal.execute` on
// the run's repository, the only capability of `highest` risk (ADR 0015).
//
// What this tool is, said plainly: it is the capability that no other tool
// bounds. A command runs as the person's own user, with their environment
// and their tools, and the repository is only where it starts, not a
// sandbox: it can read and change files outside the repository, reach the
// network, and start programs that outlive the command unless they are
// killed with it. The write deny list, the path rules, and the hooks that
// the Git tools turn off bound the other tools and bound nothing here. What
// stands in front of it is the grant: one capability, granted by the agent's
// owner on the agent's host device, on one repository, with an expiry of at
// most 30 days, confirmed on its own in the permission screen, and checked
// again immediately before every single start.
//
// How a start is checked and recorded. Both are the dispatcher's
// (`tool-dispatcher.ts`), exactly as for a write or a commit, and this
// module adds nothing of its own to either:
//
// - One check per start, of `terminal.execute` alone, for the run's agent on
//   the run's repository, immediately before the tool runs. The enforcement
//   point writes one `shell_start_allowed` record for the allowed start,
//   because that check's purpose is a start (`check`, not `recheck` and not
//   `offer`), with the ID of the call that the dispatcher made before the
//   check, and refuses the start when the record cannot be written
//   (`record_failed`, ADR 0015, P-70). The tool never calls the check
//   itself and starts exactly one process per allowed call.
//
//   `shell_start_allowed` says that a **start was permitted**, not that a
//   command ran (security review of 2026-12-18, defect 3; the Project
//   Manager's decision of that day: the record stays where it is and its
//   meaning is said plainly). The check is the first thing the dispatcher
//   does, before the input is parsed and before the folder resolves, as it
//   is for every other tool, so a permitted start can still be refused
//   afterwards: by the input rules (a command of several lines on Windows),
//   by the record of the action, by the folder rules (a folder that was
//   swapped, or on Windows one on a network share), or by a failed spawn.
//   The `tool_call_allowed` line that follows carries the real result of the
//   call, so the two records are read together: the start record alone never
//   says that a process existed.
// - One `tool_action_started` record before the process starts, flushed to
//   disk, holding the first `MAX_RECORDED_COMMAND_BYTES` (1 KiB) of the
//   command's text and whether it was cut there. The tool declares the
//   subject (`recordSubject`, kind `command`), which the registry requires
//   of every tool of a mutating capability, and the dispatcher refuses the
//   call when that record cannot be made, before anything runs. The record
//   holds the command and never the output: what a command wrote is not
//   recorded on the device, in no part and in no form.
//
// The shell is never offered (#36, Project Manager decision of 2026-12-16).
// The enforcement point's `offer` refuses `terminal.execute` outright, so
// no adapter asks whether to list this tool: it is asked for together with
// its start, and the start's own check is what records it. The Claude
// adapter therefore declares `run_command` with the tools that go with the
// repository's file list, and a call that the agent's grants do not cover is
// denied at the check, as every other call is (`claude-executor.ts`).
//
// Where a command runs. In the repository's own top-level folder, as the
// repository link resolved it for this call and held to the identity (device
// and file number) that the resolution answered, through its real path,
// exactly as a read is held (`resolveRepositoryRoot` of `read-tools.ts`): a
// folder that was swapped for a link or for another folder refuses the call
// (`path_refused`, `changed`) and nothing starts. On Windows a folder on a
// network share refuses it as well (`shell_failed`, `network_folder`):
// `cmd.exe` cannot start in a folder whose real path begins with `\\`, so
// the runner starts nothing there. That such a folder stays refused, with a
// reason of its own, is a Project Manager decision of 2026-12-24. The
// command itself is free to leave that folder; the check is of where it
// starts.
//
// What bounds a command, and what the answer says (`SHELL_TOOL_LIMITS`,
// defaults until the Project Manager decides, #450):
//
// - A wall clock of 10 minutes. At it the process tree is killed and the
//   call is answered with `result: "timeout"`, the output the command wrote
//   until then, and `exitCode: null`. It is answered and not refused,
//   because the output of a command that ran for ten minutes is what says
//   what happened; the Git tools refuse at their timeout instead, because a
//   patch that was cut off is no patch.
// - 256 KiB of output, over standard output and standard error together,
//   counted in bytes as they arrive. The texts are cut there, `truncated:
//   true` says that they were, as a read tool's answer says that a file was
//   longer than what it answers, and the process tree is killed, which
//   `result: "output_limit"` says. `truncated: true` says that the output
//   was cut, by this bound or to fit the answer bound below, and `result`
//   says which: `output_limit` for a command that this bound killed,
//   `exited` for a command that ran to its end whose answer was cut to fit
//   (200 KiB of control characters never reaches this bound and does not fit
//   the answer bound, so both are true of one answer). `truncated` is also
//   true where the tool dropped an unfinished last line, which it does only
//   in an answer that this bound cut, that a bound ended, whose exit code is
//   not 0, or that was given while a program that the command left behind
//   still held its streams open (`shell-answer.ts`).
// - 256 KiB of the answer's own JSON text, which is the bound that the
//   caller is given (security review of 2026-12-18, defect 1). The two
//   bounds are the same number and are not the same bound: the JSON of 256
//   KiB of output is always larger than 256 KiB - 262,223 bytes for plain
//   ASCII, 266,666 for a line of a stack trace repeated, and six times the
//   bound for output that is mostly escapes - and the
//   Claude executor drops a whole answer that passes its budget of 256 KiB
//   per turn and refuses every later tool call of the same answer, so a
//   command that filled the output bound gave the agent nothing at all. The
//   command is still read up to the output bound; the answer is then
//   measured and its texts are cut until the encoded answer fits
//   (`fitShellAnswer` of `shell-answer.ts`), with `truncated: true` for the
//   cut. Nothing here assumes a ratio between the bytes of output and the
//   bytes of JSON: the encoded size is measured.
// - The command's own text: at most `maxCommandLength` UTF-16 code units,
//   well-formed, with at least one visible character, and with no control
//   character but the line feed and the tab, so that a script of several
//   lines is a command and an escape sequence is not. On Windows a line feed
//   is refused too, because `cmd.exe` would run the first line of such a
//   command and silently drop the rest (`commandSchema`).
//
// The answer, as plain JSON data: `{ exitCode, stdout, stderr, truncated,
// result }`. It holds no absolute path of its own, but the output of a
// command is the command's own text: a command that writes the repository's
// folder (`pwd`, a compiler that prints absolute paths) would carry it.
// **A shell answer carries the folder only as a placeholder** (Project
// Manager decision of 2026-12-18, after the security review of that day:
// refusing such an answer outright, and exempting the shell from the rule,
// were both rejected). Both spellings of the folder - the one the resolution
// named and its real path, which is where the command runs and what `pwd`
// prints - are replaced by `SHELL_FOLDER_PLACEHOLDER` in the raw texts,
// before they are JSON, so the person's directory layout never reaches the
// provider and the output stays usable (`shell-answer.ts` says which
// spellings are covered and why the replacement is the tool's and not the
// dispatcher's). The dispatcher's `answer_has_path` rule still holds for
// this tool, after the replacement, as the backstop it is for every other,
// and so does its `answer_too_large` ceiling of 1 MiB, which the answer
// bound above puts out of reach.
//
// Cancel. The run's signal aborts: the process tree is killed, not the
// interpreter alone, and the call answers `aborted`. The device's own
// stopping of local execution (`stopAll` of the runner, which the entry
// point wires to the account service's `stopLocalExecution`, ADR 0014) kills
// the tree of every command that runs at that moment and answers each call
// the same way. The kill takes the tree on Windows, macOS, and Linux, with
// one documented limit on Windows, where a descendant whose intermediate
// parent has already exited is not reached (`shell-process.ts`). A call is
// answered on the exit of the process it started, with a short drain for the
// output that is still in the pipe, and not on the close of its streams,
// which a program that the command left behind can hold open for as long as
// it lives.
//
// What a person sees. The tool reports every command it is about to run to
// the shell activity (`../shell-activity.ts`) and takes it out again when
// the call is answered, whichever way it ended, so that the indicator shows
// exactly the commands that run. The stop button of one command aborts that
// command alone: the tool gives the runner a signal of its own for each
// command, which follows the run's signal and which the stop aborts as well,
// so the stop takes the runner's existing cancel path - the process tree is
// killed - and the call is answered `aborted`, as every stopped command is.
// The run is not cancelled by it and carries on; cancelling a run is #35.
//
// What this tool does not do: it starts no second process of its own, takes
// no working folder, no environment, no argument list, and no input stream
// from the agent, and answers no process ID.
import * as z from "zod";
import { isInvisibleCharacter } from "../permissions/tool-action-record.ts";
import type { ShellActivity, ShellCommandHandle } from "../shell-activity.ts";
import type {
  ShellLimits,
  ShellOutcome,
  ShellRunner,
} from "../shell-process.ts";
import {
  resolveRepositoryRoot,
  type ReadToolFileSystem,
} from "./read-tools.ts";
import { shellAnswerOf } from "./shell-answer.ts";
import type { ShellToolRefusal } from "./shell-refusals.ts";
import {
  defineTool,
  type Tool,
  type ToolRunContext,
  type ToolRunOutcome,
} from "./tool-dispatcher.ts";

/**
 * The name of the shell tool (default until the Project Manager
 * decides, #450).
 */
export const SHELL_TOOL_NAMES = Object.freeze({
  runCommand: "run_command",
} as const);

/**
 * The bounds of the shell tool (defaults until the Project Manager
 * decides, #450):
 *
 * - `timeoutMs`: the wall clock of one command, 10 minutes. The process tree
 *   is killed at it and the call is answered `timeout`.
 * - `maxOutputBytes`: the most output that one call reads, 256 KiB over both
 *   streams together, counted in the bytes that arrive. The texts are cut
 *   there (`truncated: true`), and the process tree is killed
 *   (`output_limit`).
 * - `maxAnswerBytes`: the most that the answer's own JSON text may take, the
 *   same 256 KiB, measured. It is the bound that the caller is given: the
 *   Claude executor's `maxToolResultBytesPerTurn` is this very number, and
 *   an answer that passes it is dropped whole and takes every later tool
 *   call of the same answer with it, so an answer is cut to fit it here
 *   (`shell-answer.ts`). Escapes make the JSON of 256 KiB of output larger
 *   than 256 KiB, so the two bounds are not the same bound.
 * - `maxCommandLength`: the longest command, in UTF-16 code units. The
 *   record of the action holds the first `MAX_RECORDED_COMMAND_BYTES` (1
 *   KiB) of it, whatever its length.
 */
export const SHELL_TOOL_LIMITS = Object.freeze({
  timeoutMs: 10 * 60 * 1000,
  maxOutputBytes: 256 * 1024,
  maxAnswerBytes: 256 * 1024,
  maxCommandLength: 8 * 1024,
});

/** What one command of the tool may take, for the runner. */
export const SHELL_TOOL_RUN_LIMITS: ShellLimits = Object.freeze({
  timeoutMs: SHELL_TOOL_LIMITS.timeoutMs,
  maxBytes: SHELL_TOOL_LIMITS.maxOutputBytes,
});

type Failure = Extract<ToolRunOutcome, { ok: false }>;

function failed(code: Failure["code"], reason?: Failure["reason"]): Failure {
  return Object.freeze(
    reason === undefined ? { ok: false, code } : { ok: false, code, reason },
  );
}

/** A refusal of the shell, with its own reason. */
function shellFailed(reason: ShellToolRefusal): Failure {
  return failed("shell_failed", reason);
}

const ABORTED = failed("aborted");

/**
 * Whether the text holds a control character other than the line feed and
 * the tab: NUL, the other C0 controls, the carriage return, DEL, and the C1
 * controls. A command may hold line feeds, so that a script of several lines
 * is one command, and tabs, which a heredoc of a makefile needs.
 *
 * The carriage return is refused on **every** platform, not only where a
 * line feed is (security review of 2026-12-18: the rule is wider than the
 * rationale of `cmd.exe` explains, and it stays). Its reason is the record,
 * not the interpreter: a carriage return moves a reader's cursor back to the
 * start of the line, so a command whose text holds one is shown as another
 * command than the one that ran, wherever the records are read, which is the
 * same reason a character that a reader would not see is written escaped in
 * the record (`recordableSubject`). `sh` would also take the return as part
 * of the word before it, so `cd src\r` names a folder that no one wrote. An
 * escape sequence is refused for the first of those reasons as well, as it
 * is in a commit message.
 */
function hasForbiddenControl(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 0x0a || code === 0x09) {
      continue;
    }
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

/** One whitespace character. */
const WHITESPACE = /^\s$/u;

/**
 * Whether the text holds a character a reader can see: anything that is
 * neither whitespace nor a character that the record of the action writes
 * escaped because a reader would not see it (`isInvisibleCharacter` of
 * `tool-action-record.ts`: `\p{Cf}`, such as a zero-width character or a
 * bidi override, `\p{DI}`, such as a variation selector or the Hangul
 * filler U+3164, and the line and paragraph separators; Project Manager
 * decision of 2026-12-23 on #36). A command of nothing but whitespace would
 * start a process for nothing, and one of nothing but such characters would
 * show a reader nothing of what it runs. The rule of a commit message
 * (`git-tools.ts`) holds a message to the same set.
 */
function hasVisibleCharacter(text: string): boolean {
  for (const character of text) {
    if (!WHITESPACE.test(character) && !isInvisibleCharacter(character)) {
      return true;
    }
  }
  return false;
}

/**
 * The command of `run_command` (defaults until the Project Manager
 * decides, #450): text of at most `maxCommandLength` UTF-16 code units that is
 * well-formed (no lone surrogate, which UTF-8 cannot hold and which the record
 * of the action refuses), holds at least one character a reader can see
 * (Project Manager decision of 2026-12-23, `hasVisibleCharacter`), and holds
 * no control character but the line feed and the tab. A command that these
 * rules refuse is an invalid input (`invalid_input`), as any other input
 * that does not parse, and nothing is recorded and nothing runs.
 *
 * On Windows a line feed is refused as well, because `cmd.exe` takes one
 * command line and runs the first line of a command that holds several:
 * the rest would be dropped and the answer would say that the command
 * succeeded. A command of several lines is refused there instead of being
 * run in part, and the agent joins its steps with `&&`. The rule is the
 * platform's and not the tool's, so it is held here, where nothing is
 * recorded and nothing runs, and `sh`, which takes a script of many lines,
 * keeps them.
 *
 * A command that holds a character that a reader would not see
 * (`isInvisibleCharacter`: a zero-width character, a bidi override, a
 * variation selector, a Hangul filler, a line separator) parses and runs as
 * it is, and the record of the action holds its text with each such
 * character written visibly and says so (`subjectEscaped`,
 * `recordableSubject` of `tool-action-record.ts`; Project Manager decisions
 * of 2026-12-14 and 2026-12-23). A reader of the records who honours
 * `subjectEscaped`, and decodes an escaped subject and only an escaped one,
 * reads the text that ran, up to the cut that `subjectTruncated` reports. A
 * character that shows as blank but is not in that set, such as U+2800, is
 * recorded as it is, and a reader may not see it. The indicator of running
 * commands shows no escaped text: it says that such a command cannot be
 * shown (`shell-activity.ts`).
 */
function commandSchema(platform: NodeJS.Platform) {
  const oneLineOnly = platform === "win32";
  return z
    .string()
    .max(SHELL_TOOL_LIMITS.maxCommandLength)
    .refine(
      (value) =>
        hasVisibleCharacter(value) &&
        value.isWellFormed() &&
        !hasForbiddenControl(value) &&
        !(oneLineOnly && value.includes("\n")),
    );
}

/** The file system that the shell tool reads: the read tools' own, in part. */
export type ShellToolFileSystem = Pick<
  ReadToolFileSystem,
  "realpath" | "lstat"
>;

export interface ShellToolOptions {
  /** The runner of the command (`createSystemShellRunner`). */
  readonly runner: ShellRunner;
  /** Reads the repository's folder, to hold it to its recorded identity. */
  readonly files: ShellToolFileSystem;
  /** The bounds of one command; `SHELL_TOOL_RUN_LIMITS` without them. */
  readonly limits?: ShellLimits;
  /**
   * The most that the answer's own JSON text may take, in bytes;
   * `SHELL_TOOL_LIMITS.maxAnswerBytes` without it. The tests give it a small
   * value to reach the trim without 256 KiB of output.
   */
  readonly maxAnswerBytes?: number;
  /**
   * What a person is shown while a command runs (`createShellActivity`), and
   * what the stop button of one command reaches. Without it a command runs
   * exactly as before and nothing is shown; the entry point always wires it
   * (`enforcement-wiring.test.ts`), and the tests that are about a command's
   * bounds or its answer leave it out.
   */
  readonly activity?: Pick<ShellActivity, "start">;
  /**
   * The platform whose interpreter will run the command, `process.platform`
   * by default. It decides one input rule: a command of several lines is
   * refused on Windows (`commandSchema`).
   */
  readonly platform?: NodeJS.Platform;
}

/**
 * The answer of a command that ran, whichever way it ended, ready to leave
 * the device: the repository's folder, in both the spellings that the tool
 * holds, replaced by the placeholder, the unfinished last line of each text
 * dropped where the answer says that the streams may have stopped in the
 * middle of a write, and the answer cut to `maxAnswerBytes` of its own JSON
 * text (`shell-answer.ts`).
 */
function answerOf(
  outcome: Extract<ShellOutcome, { ok: true }>,
  folders: readonly string[],
  platform: NodeJS.Platform,
  maxAnswerBytes: number,
): ToolRunOutcome {
  return Object.freeze({
    ok: true,
    result: Object.freeze(
      shellAnswerOf({
        answer: {
          exitCode: outcome.exitCode,
          stdout: outcome.stdout,
          stderr: outcome.stderr,
          truncated: outcome.truncated,
          result: outcome.end,
        },
        streamsOpen: outcome.streamsOpen,
        folders,
        platform,
        maxBytes: maxAnswerBytes,
      }),
    ),
  } as const);
}

/**
 * The shell tool. The dispatcher has checked `terminal.execute` and recorded
 * the start and the action before `run` is called; this is what happens
 * after both.
 */
export function createShellTools(options: ShellToolOptions): readonly Tool[] {
  const { runner, files, activity } = options;
  const limits = options.limits ?? SHELL_TOOL_RUN_LIMITS;
  const platform = options.platform ?? process.platform;
  const maxAnswerBytes =
    options.maxAnswerBytes ?? SHELL_TOOL_LIMITS.maxAnswerBytes;

  async function runCommand(
    input: { readonly command: string },
    context: ToolRunContext,
  ): Promise<ToolRunOutcome> {
    // The repository's folder, held to the identity that the resolution
    // answered, and taken as its real path: the command starts there and nowhere else.
    const checked = await resolveRepositoryRoot(files, context);
    if (!("root" in checked)) {
      return checked;
    }
    if (context.signal.aborted) {
      return ABORTED;
    }
    // One signal for this command alone. It follows the run's signal, so
    // every cancel of the run still kills the process tree in the same tick,
    // and the stop button of this one command aborts it as well, which takes
    // the runner's own cancel path and leaves every other command running.
    const stopping = new AbortController();
    const onRunAbort = () => {
      stopping.abort();
    };
    context.signal.addEventListener("abort", onRunAbort, { once: true });
    let shown: ShellCommandHandle | undefined;
    let outcome: ShellOutcome;
    try {
      // Inside the `try`, so that a start that throws still has its
      // listener removed from the run's signal by the `finally`.
      shown = activity?.start(input.command, onRunAbort);
      outcome = await runner.run(
        checked.root,
        input.command,
        limits,
        stopping.signal,
      );
    } finally {
      // The command is no longer running, however it ended, so the indicator
      // drops it and the listener is removed with it.
      context.signal.removeEventListener("abort", onRunAbort);
      shown?.end();
    }
    if (outcome.ok) {
      // Both folders: the one the resolution named and its real path, which
      // is the command's working folder and the path that `pwd` prints. They
      // are different strings and either of them in an answer is the layout
      // of the person's device; the dispatcher's rule knows both as well, but
      // can only refuse the whole answer.
      return answerOf(
        outcome,
        [context.folder, checked.root],
        platform,
        maxAnswerBytes,
      );
    }
    switch (outcome.failure) {
      case "aborted":
        return ABORTED;
      case "shell_unavailable":
        return shellFailed("shell_unavailable");
      case "folder_not_on_drive":
        // The runner was given the folder's real path, and a real path that
        // is not on a drive is a folder on a network share. Every command
        // there is refused the same way, so the agent is told why rather
        // than that a start failed (Project Manager decision of 2026-12-24).
        return shellFailed("network_folder");
      case "spawn":
        return shellFailed("failed");
    }
  }

  return Object.freeze([
    defineTool({
      name: SHELL_TOOL_NAMES.runCommand,
      capability: "terminal.execute",
      // One command, and nothing else of the start: no working folder, no
      // environment, and no argument list of its own.
      input: z.strictObject({ command: commandSchema(platform) }),
      // The command's own text, of which the record holds the first
      // `MAX_RECORDED_COMMAND_BYTES` (`MUTATING_SUBJECT_KINDS`). A path is
      // not the subject of a shell: the command is what the action is.
      recordSubject: { kind: "command", of: (input) => input.command },
      run: runCommand,
    }),
  ]);
}
