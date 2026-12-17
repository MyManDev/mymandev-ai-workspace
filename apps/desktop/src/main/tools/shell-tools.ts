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
//   `offer`), and refuses the start when the record cannot be written
//   (`record_failed`, ADR 0015, P-70). The tool never calls the check
//   itself, and it starts exactly one process per allowed call, so there is
//   one record per start and one start per record.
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
// and file number) that the link recorded, through its real path, exactly as
// a read is held (`resolveRepositoryRoot` of `read-tools.ts`): a folder that
// was swapped for a link or for another folder refuses the call
// (`path_refused`, `changed`) and nothing starts. The command itself is free
// to leave that folder; the check is of where it starts.
//
// What bounds a command, and what the answer says (`SHELL_TOOL_LIMITS`,
// defaults until the Project Manager decides):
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
//   `result: "output_limit"` says: an answer with `truncated: true` is never
//   the answer of a command that ran to its end.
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
// folder (`pwd`, a compiler that prints absolute paths) has its answer
// refused by the dispatcher (`answer_has_path`), as every tool's answer is,
// and one whose output JSON passes 1 MiB after escaping is refused
// (`answer_too_large`). PENDING DECISION (Project Manager): whether the
// shell's answer may carry the folder, since a build log commonly holds it,
// and if not, whether the folder is replaced by a placeholder instead of
// refusing the call. Nothing is worked around here: the dispatcher's rule
// holds for this tool as it holds for the others.
//
// Cancel. The run's signal aborts: the process tree is killed, not the
// interpreter alone, and the call answers `aborted`. The device's own
// stopping of local execution (`stopAll` of the runner, which the entry
// point wires to the account service's `stopLocalExecution`, ADR 0014) kills
// the tree of every command that runs at that moment and answers each call
// the same way. The kill takes the tree on Windows, macOS, and Linux
// (`shell-process.ts`).
//
// What this tool does not do: it starts no second process of its own, takes
// no working folder, no environment, no argument list, and no input stream
// from the agent, answers no process ID, and shows nothing to the person.
// The visible indicator of a running command, and the IPC channel that
// carries it, are a task of their own.
import * as z from "zod";
import type {
  ShellLimits,
  ShellOutcome,
  ShellRunner,
} from "../shell-process.ts";
import {
  resolveRepositoryRoot,
  type ReadToolFileSystem,
} from "./read-tools.ts";
import type { ShellToolRefusal } from "./shell-refusals.ts";
import {
  defineTool,
  type Tool,
  type ToolRunContext,
  type ToolRunOutcome,
} from "./tool-dispatcher.ts";

/** The name of the shell tool (default until the Project Manager decides). */
export const SHELL_TOOL_NAMES = Object.freeze({
  runCommand: "run_command",
} as const);

/**
 * The bounds of the shell tool (defaults until the Project Manager decides):
 *
 * - `timeoutMs`: the wall clock of one command, 10 minutes. The process tree
 *   is killed at it and the call is answered `timeout`.
 * - `maxOutputBytes`: the most output that one call answers, 256 KiB over
 *   both streams together. The texts are cut there (`truncated: true`), and
 *   the process tree is killed (`output_limit`).
 * - `maxCommandLength`: the longest command, in UTF-16 code units. The
 *   record of the action holds the first `MAX_RECORDED_COMMAND_BYTES` (1
 *   KiB) of it, whatever its length.
 */
export const SHELL_TOOL_LIMITS = Object.freeze({
  timeoutMs: 10 * 60 * 1000,
  maxOutputBytes: 256 * 1024,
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
 * is one command, and tabs, which a heredoc of a makefile needs; a carriage
 * return and an escape sequence are refused, as they are in a commit
 * message.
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

/**
 * Whether the text holds a character a reader can see: anything that is
 * neither whitespace nor a Unicode format character, as a commit message is
 * held to. A command of nothing but whitespace would start a process for
 * nothing, and one of nothing but zero-width characters could not be
 * recorded truthfully at all.
 */
function hasVisibleCharacter(text: string): boolean {
  return text.replace(/[\s\p{Cf}]/gu, "") !== "";
}

/**
 * The command of `run_command` (defaults until the Project Manager decides):
 * text of at most `maxCommandLength` UTF-16 code units that is well-formed
 * (no lone surrogate, which UTF-8 cannot hold and which the record of the
 * action refuses), holds at least one character a reader can see, and holds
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
 * A command that holds a Unicode format character (a zero-width character, a
 * bidi override) parses, and the record of the action then refuses it
 * (`record_failed`, `recordableSubject` of `tool-action-record.ts`), so
 * nothing runs either: a command that a reader of the records would read as
 * another command than the one that ran is never started.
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
   * The platform whose interpreter will run the command, `process.platform`
   * by default. It decides one input rule: a command of several lines is
   * refused on Windows (`commandSchema`).
   */
  readonly platform?: NodeJS.Platform;
}

/** The answer of a command that ran, whichever way it ended. */
function answerOf(
  outcome: Extract<ShellOutcome, { ok: true }>,
): ToolRunOutcome {
  return Object.freeze({
    ok: true,
    result: Object.freeze({
      exitCode: outcome.exitCode,
      stdout: outcome.stdout,
      stderr: outcome.stderr,
      truncated: outcome.truncated,
      result: outcome.end,
    }),
  } as const);
}

/**
 * The shell tool. The dispatcher has checked `terminal.execute` and recorded
 * the start and the action before `run` is called; this is what happens
 * after both.
 */
export function createShellTools(options: ShellToolOptions): readonly Tool[] {
  const { runner, files } = options;
  const limits = options.limits ?? SHELL_TOOL_RUN_LIMITS;
  const platform = options.platform ?? process.platform;

  async function runCommand(
    input: { readonly command: string },
    context: ToolRunContext,
  ): Promise<ToolRunOutcome> {
    // The repository's folder, held to the identity that the link recorded,
    // and taken as its real path: the command starts there and nowhere else.
    const checked = await resolveRepositoryRoot(files, context);
    if (!("root" in checked)) {
      return checked;
    }
    if (context.signal.aborted) {
      return ABORTED;
    }
    const outcome = await runner.run(
      checked.root,
      input.command,
      limits,
      context.signal,
    );
    if (outcome.ok) {
      return answerOf(outcome);
    }
    switch (outcome.failure) {
      case "aborted":
        return ABORTED;
      case "shell_unavailable":
        return shellFailed("shell_unavailable");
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
