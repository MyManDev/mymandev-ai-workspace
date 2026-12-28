// Runs one command of an agent's shell tool (#36, third slice: the shell;
// Project Manager decision of 2026-11-25), as `git-process.ts` runs one
// command of Git: through `spawn`, with a fixed interpreter path, in a given
// folder, with a wall-clock bound and an output bound, and with a kill that
// takes the whole process tree. `tools/shell-tools.ts` is its only caller;
// `createSystemShellRunner` below is the one that the entry point wires.
//
// What is deliberately unlike `git-process.ts`:
//
// - A command is text that the agent wrote, so it needs an interpreter: the
//   runner is the one place in the desktop that starts a shell. Which
//   interpreter, and how the command reaches it, is fixed here
//   (`shellProgram`), never taken from the command, from `COMSPEC`, or from
//   `SHELL`: a variable of the environment would otherwise choose the
//   program that runs the agent's text.
// - The environment is the application's own, passed on unchanged (default
//   until the Project Manager decides, #450); the packaged application has
//   no `NODE_OPTIONS` and no `NODE_EXTRA_CA_CERTS`, which Electron takes out
//   (`windows-package.ts`). A command needs the environment
//   of the project's own tools - the `PATH` that a version manager set, the
//   proxy variables of the person's network - and it runs as the person's
//   own user in their own repository, so withholding variables would protect
//   nothing that the command could not read from the person's files anyway.
//   This is the capability that `terminal.execute` grants, and the grant is
//   what stands in front of it. Two things are true of it and are not
//   excuses (security review of 2026-12-18): the inherited environment hands
//   a command `SSH_AUTH_SOCK`, `GIT_*`, `AWS_*`,
//   `GOOGLE_APPLICATION_CREDENTIALS` and whatever else the person's profile
//   exports, which one `env` reaches without reading a file; and the
//   environment that a packaged application inherits is not always the
//   person's own, since a macOS application started from Finder gets a bare
//   `/usr/bin:/bin:/usr/sbin:/sbin` and none of the profile's `PATH`, so a
//   command there finds fewer tools than the same command in the person's
//   terminal. This application puts no secret of its own into `process.env`
//   (nothing assigns to it anywhere in `src/` or in the packages, and no
//   dotenv file is read), so the environment leaks none of the
//   application's own credentials.
// - A bound does not refuse. Git is killed at its bounds and the tool
//   refuses, because a killed `git diff` leaves a patch that is no patch; a
//   killed command leaves the output it wrote, which is what says what
//   happened, so the runner answers it and says how the command ended
//   (`SHELL_COMMAND_ENDS`).
// - The kill takes the process tree. A command that starts a build starts
//   children of its own, and killing the interpreter alone would leave them
//   running after the bound, the run's abort, or the revocation of this
//   device. Off Windows the child is started as the leader of its own
//   process group (`detached`) and the group is killed by its negative ID,
//   so a child that left its parent behind dies with it: a child that the
//   command backgrounded stays in the group it was born into, and the group
//   is what the kill names.
//
//   **A known limit on Windows** (security review of 2026-12-18; no parity
//   with the above, where an earlier comment here claimed one). `taskkill
//   /pid N /t /f` walks the parent links that are live at that moment, so a
//   descendant whose intermediate parent has already exited is not reached:
//   `start /b` and anything else that leaves a program behind survives the
//   kill of the command that started it. Windows has one mechanism that
//   would hold such a program - a Job Object with
//   `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` - and Node.js exposes no API for
//   one, so this limit stays and is written down rather than worked around
//   (`tool-execution.md`).
//
// Not in this module: the capability check and the record before the start,
// which the dispatcher makes (`tools/tool-dispatcher.ts`), the tool's own
// bounds and answer (`tools/shell-tools.ts`), and anything that shows a
// person that a command runs, which is a task of its own.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { isLocalDrivePath } from "./local-drive-path.ts";

/** How a command ended, as the runner saw it. */
export const SHELL_COMMAND_ENDS = Object.freeze([
  /** The command ended by itself, with an exit code or by a signal. */
  "exited",
  /** It ran longer than `ShellLimits.timeoutMs` and its tree was killed. */
  "timeout",
  /** It wrote more than `ShellLimits.maxBytes` and its tree was killed. */
  "output_limit",
] as const);
export type ShellCommandEnd = (typeof SHELL_COMMAND_ENDS)[number];

/** Why a command never ran. */
export type ShellFailure =
  /** The system's interpreter is not where it must be. */
  | "shell_unavailable"
  /**
   * On Windows, the folder is not the full path of a folder on a drive
   * (`isLocalDrivePath`): `cmd.exe` cannot start in a folder whose path
   * begins with two separators, so nothing was spawned (`run` of
   * `createShellRunner`). The real path of a folder on a network share is
   * such a path, `\\server\share\...`, also when the person reaches the
   * folder through a drive letter that is mapped to the share.
   */
  | "folder_not_on_drive"
  /** The process could not be started. */
  | "spawn"
  /** The run's signal aborted, or local execution was stopped. */
  | "aborted";

export type ShellOutcome =
  | {
      readonly ok: true;
      /**
       * The exit code of a command that ended by itself, or null when it
       * ended by a signal or when the runner killed its tree at a bound.
       */
      readonly exitCode: number | null;
      readonly stdout: string;
      readonly stderr: string;
      /** Whether the output bound cut the two texts above. */
      readonly truncated: boolean;
      /**
       * Whether the streams had not closed when the call was answered: the
       * wait after the exit (`SHELL_EXIT_DRAIN_MS`) or after a kill
       * (`SHELL_KILL_GRACE_MS`) ended before a close came, because a
       * program that the command left behind can hold them open. The two
       * texts can then stop in the middle of what such a program writes.
       */
      readonly streamsOpen: boolean;
      readonly end: ShellCommandEnd;
    }
  | { readonly ok: false; readonly failure: ShellFailure };

export interface ShellLimits {
  /** Milliseconds until the process tree is killed. */
  readonly timeoutMs: number;
  /**
   * The most bytes of output that are kept, over the two streams together;
   * the process tree is killed once a chunk passes it.
   */
  readonly maxBytes: number;
}

/**
 * How long the runner waits for a killed process to close before it answers
 * anyway. A kill that the system did not carry out must never hold a tool
 * call open: the answer is given with the output of the moment of the kill.
 */
export const SHELL_KILL_GRACE_MS = 5_000;

/**
 * How long the runner keeps reading the streams after the process itself
 * exited, before it answers (security review of 2026-12-18, defect 4). A
 * call is answered on the **exit** of the process it started and not on the
 * close of its streams, because a command that starts a program in the
 * background hands that program the same pipes: `start /b`, `npm run dev &`,
 * `./server &`. The interpreter then exits at once and the pipes stay open
 * for as long as the background program lives, so a close may never come and
 * the call was held for the whole wall clock and answered `timeout` with
 * `exitCode: null` - for a command that succeeded in 41 ms.
 *
 * The window exists so that output which the process wrote before it exited
 * is not lost: it sits in the pipe and this process has still to read it,
 * which takes a few turns of the event loop. A quarter of a second is orders
 * of magnitude more than those reads need and is not noticeable against a
 * command's own run; it is deliberately far below `SHELL_KILL_GRACE_MS`,
 * which waits on the system carrying out a kill, where this waits only on
 * reads that are already pending in this process. A close that arrives
 * inside the window answers at once, which is what nearly every command
 * does.
 *
 * The window is a timer, so it is a window of wall clock and not of event
 * loop turns: on a loop that is busy for longer than it, a `data` callback
 * that was already queued can be processed after the drain has fired, and
 * the answer then misses a tail of at most one pipe buffer. The alternative
 * would be to wait on the streams, which is the close that may never come.
 * An answer that the window's end gives says so (`streamsOpen` of
 * `ShellOutcome`).
 */
export const SHELL_EXIT_DRAIN_MS = 250;

/** The chunks of a stream, as the system gives them. */
export interface ShellChild {
  /** The process ID, or undefined when the process did not start. */
  readonly pid: number | undefined;
  readonly onStdout: (listener: (chunk: Buffer) => void) => void;
  readonly onStderr: (listener: (chunk: Buffer) => void) => void;
  /** The process could not be started, or died before it was reaped. */
  readonly onError: (listener: (error: NodeJS.ErrnoException) => void) => void;
  /**
   * The process itself ended; `exitCode` is null when a signal ended it. Its
   * streams may still be open, held by a program that it left behind
   * (`SHELL_EXIT_DRAIN_MS`).
   */
  readonly onExit: (listener: (exitCode: number | null) => void) => void;
  /** The process ended and its streams closed; both are then over. */
  readonly onClose: (listener: (exitCode: number | null) => void) => void;
}

/** The options that every command of the runner is started with. */
export interface ShellSpawnOptions {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** No input: a command that reads from standard input reads the end of it. */
  readonly stdio: readonly ["ignore", "pipe", "pipe"];
  /** Never a second interpreter around the one that `shellProgram` chose. */
  readonly shell: false;
  readonly windowsHide: true;
  /**
   * True off Windows: the child leads its own process group, so the group,
   * and not the interpreter alone, is what a kill takes.
   */
  readonly detached: boolean;
  /**
   * True on Windows: the arguments reach `cmd.exe` as they are written here,
   * because the quoting rules of `cmd.exe` are not the ones that Node.js
   * applies to an argument list.
   */
  readonly windowsVerbatimArguments: boolean;
}

export type ShellSpawnFunction = (
  file: string,
  args: readonly string[],
  options: ShellSpawnOptions,
) => ShellChild;

/** Kills the whole process tree of `pid`. It never throws. */
export type KillProcessTree = (pid: number) => void;

/** Calls `callback` after `delayMs`; the result cancels the call. */
export type ScheduleTimer = (
  callback: () => void,
  delayMs: number,
) => () => void;

export interface ShellRunner {
  /**
   * Runs `command` in the folder `cwd` and in no other: on Windows, a folder
   * that `cmd.exe` cannot start in is a failure (`folder_not_on_drive`).
   * Never rejects: every failure is an outcome.
   */
  run(
    cwd: string,
    command: string,
    limits: ShellLimits,
    signal?: AbortSignal,
  ): Promise<ShellOutcome>;
  /**
   * Kills the process tree of every command that runs now, and answers each
   * of their calls `aborted`; a command whose process has exited and whose
   * call is still waiting on its output is answered as it ended, with no
   * kill (`RunningCommand`). The entry point wires it to the account
   * service's `stopLocalExecution`, which a revoked device triggers
   * (ADR 0014).
   */
  stopAll(): void;
  /**
   * The same stop, under the name that the quit's list of closables needs
   * (`close-on-quit.ts`): the entry point adds the runner to that list right
   * after it creates it, so the quit closes it after the run supervisor. It
   * is the same function as `stopAll` and not a second behaviour - a runner
   * that is asked to stop kills every command it started, whether the device
   * was revoked or the application is quitting - and it carries both names
   * so that the one reason reads at both call sites: `stopLocalExecution: ()
   * => shellRunner.stopAll()` says what a revoked device does, and
   * `closables.add(shellRunner)` says what the quit does, with no adapter in
   * between.
   *
   * It exists so that "no command outlives the application" holds in the
   * runner's own right. The run supervisor's close aborts every execution
   * and the kill goes out in the same tick, so nothing is left behind
   * today; this is the backstop for a day when the runner has a caller that
   * is not a run. The quit then waits for the kills that Windows still
   * carries out (`endOfRunningKills`).
   */
  close(): void;
}

export interface ShellRunnerOptions {
  readonly spawn: ShellSpawnFunction;
  readonly killTree: KillProcessTree;
  /** The environment that a command gets; `process.env` in production. */
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** `process.platform` by default. */
  readonly platform?: NodeJS.Platform;
  /** Whether there is a file at a path; `existsSync` by default. */
  readonly fileExists?: (file: string) => boolean;
  /** `setTimeout` by default. */
  readonly scheduleTimer?: ScheduleTimer;
}

/** The interpreter of a command, and the arguments it is given. */
export interface ShellProgram {
  readonly file: string;
  readonly args: readonly string[];
  readonly verbatim: boolean;
}

/**
 * Where Windows keeps `cmd.exe`, as `SYSTEMROOT` says, or the usual folder.
 * A value that is not the full path of a folder on a local drive
 * (`isLocalDrivePath`) is ignored, so that no variable of the environment can
 * choose the program that runs the agent's text, which is this module's
 * stated invariant. `\evil` and `C:` would resolve against whatever drive or
 * folder the process sits on, and `\\server\share` or
 * `\\?\UNC\server\share` would fetch the interpreter, and `taskkill.exe`
 * with it, from a network share: a program off this machine would run the
 * agent's text.
 */
function systemFolder(
  environment: Readonly<Record<string, string | undefined>>,
): string {
  for (const name of ["SYSTEMROOT", "WINDIR"]) {
    const value = environment[name];
    if (value !== undefined && value !== "" && isLocalDrivePath(value)) {
      return value;
    }
  }
  return "C:\\Windows";
}

/**
 * The interpreter that runs `command`, by its absolute path: `cmd.exe` of
 * the system folder on Windows, `/bin/sh` elsewhere. Neither `COMSPEC` nor
 * `SHELL` is read: either would let a variable of the environment choose the
 * program that runs the agent's text, and on Windows a program named without
 * a folder is also looked up in the child's working folder, which here is the
 * repository.
 *
 * On Windows the command is passed as `/d /s /c "<command>"` with the
 * arguments verbatim, which is how `cmd.exe` takes one command line: `/d`
 * runs no `AutoRun` command of the registry, and `/s` with the outer quotes
 * makes `cmd.exe` strip exactly those quotes and take the rest as it stands.
 * Elsewhere it is `sh -c <command>`, one argument that no further quoting
 * touches.
 */
export function shellProgram(
  platform: NodeJS.Platform,
  environment: Readonly<Record<string, string | undefined>>,
  command: string,
): ShellProgram {
  if (platform === "win32") {
    return Object.freeze({
      file: path.win32.join(systemFolder(environment), "System32", "cmd.exe"),
      args: Object.freeze(["/d", "/s", "/c", `"${command}"`]),
      verbatim: true,
    });
  }
  return Object.freeze({
    file: "/bin/sh",
    args: Object.freeze(["-c", command]),
    verbatim: false,
  });
}

const decoder = new TextDecoder("utf-8");

/**
 * The chunks as one text. A chunk that the output bound cut can end inside a
 * character, which the decoder answers with a replacement character, as the
 * Git runner's decoding does.
 *
 * The decoder is shared and keeps its default `ignoreBOM: false`, so a byte
 * order mark at the very start of a command's output is dropped from the
 * text (security review of 2026-12-18). That is the Git runner's behaviour
 * too and it is kept here for that reason: a tool on Windows that writes
 * UTF-8 with a mark is read as its text, not as a text with a stray
 * `U+FEFF`, and nothing in this application reads a command's output as
 * bytes.
 */
function decode(chunks: readonly Buffer[]): string {
  return chunks.length === 0 ? "" : decoder.decode(Buffer.concat([...chunks]));
}

function failed(failure: ShellFailure): ShellOutcome {
  return Object.freeze({ ok: false, failure } as const);
}

/** A command that the runner has started and that has not answered yet. */
interface RunningCommand {
  /**
   * Kills the tree and answers the call `aborted`, unless the process has
   * exited already: then it does nothing, and the call is answered as the
   * command ended.
   */
  readonly stop: () => void;
}

/**
 * Runs commands. Every command is started with the fixed interpreter of its
 * platform, in the folder it is given, with the application's environment,
 * without a console window, and with no input. It is killed, with the whole
 * process tree it may have started, when it passes either bound, when the
 * run's signal aborts, and when `stopAll` is called.
 */
export function createShellRunner(options: ShellRunnerOptions): ShellRunner {
  const platform = options.platform ?? process.platform;
  const fileExists = options.fileExists ?? existsSync;
  const scheduleTimer =
    options.scheduleTimer ??
    ((callback: () => void, delayMs: number) => {
      const timer = setTimeout(callback, delayMs);
      return () => clearTimeout(timer);
    });
  const running = new Set<RunningCommand>();

  const run: ShellRunner["run"] = (cwd, command, limits, signal) =>
    new Promise<ShellOutcome>((resolve) => {
      if (signal?.aborted === true) {
        resolve(failed("aborted"));
        return;
      }
      // `cmd.exe` takes no working folder that begins with two separators: it
      // warns on standard error and runs the command in the Windows folder
      // instead, which nobody checked or allowed. The folder is a real path,
      // so one on a network share has this form also when the person reaches
      // it through a drive letter that is mapped to the share.
      if (platform === "win32" && !isLocalDrivePath(cwd)) {
        resolve(failed("folder_not_on_drive"));
        return;
      }
      const program = shellProgram(platform, options.environment, command);
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let taken = 0;
      let truncated = false;
      let settled = false;
      /**
       * Whether the process itself has exited, as `onExit` or `onClose` said.
       * Kept as its own flag, not inferred from the timers, because a stop
       * reads it (`entry.stop`).
       */
      let exited = false;
      /** The bound that killed the tree, while the close is awaited. */
      let killedBy: ShellCommandEnd | undefined;
      let cancelTimeout: () => void = () => undefined;
      let cancelGrace: () => void = () => undefined;
      let cancelDrain: () => void = () => undefined;
      let child: ShellChild | undefined;

      const onAbort = () => {
        entry.stop();
      };
      const settle = (outcome: ShellOutcome) => {
        if (settled) {
          return;
        }
        settled = true;
        cancelTimeout();
        cancelGrace();
        cancelDrain();
        running.delete(entry);
        signal?.removeEventListener("abort", onAbort);
        resolve(outcome);
      };
      const answer = (
        end: ShellCommandEnd,
        exitCode: number | null,
        streamsOpen: boolean,
      ) => {
        settle(
          Object.freeze({
            ok: true,
            exitCode,
            stdout: decode(stdout),
            stderr: decode(stderr),
            truncated,
            streamsOpen,
            end,
          } as const),
        );
      };
      const killTree = () => {
        const pid = child?.pid;
        if (pid !== undefined) {
          try {
            options.killTree(pid);
          } catch {
            // The outcome does not depend on the kill: the call is answered
            // either way, and a process that survived it is the system's.
          }
        }
      };
      /**
       * A bound was passed: the tree is killed, and the call is answered at
       * the close of the process or after `SHELL_KILL_GRACE_MS`, whichever
       * comes first, so that a kill the system did not carry out cannot hold
       * the call open.
       */
      const killAtBound = (end: ShellCommandEnd) => {
        if (settled || exited || killedBy !== undefined) {
          return;
        }
        killedBy = end;
        cancelTimeout();
        killTree();
        cancelGrace = scheduleTimer(() => {
          answer(end, null, true);
        }, SHELL_KILL_GRACE_MS);
      };
      const entry: RunningCommand = {
        stop: () => {
          // Once the process has exited, a stop - the person's, the run's
          // cancellation, or `stopAll` - neither kills nor changes the answer:
          // the call is answered as the command ended, by the drain, the close,
          // or the grace that is already running. Killing then would name a
          // process ID that the system may have reaped and handed to another
          // process (on Windows `taskkill /t /f` would take that process's
          // tree), and answering `aborted` would throw away the output of a
          // command that ran to its end, which the model might then run again.
          if (settled || exited) {
            return;
          }
          killTree();
          settle(failed("aborted"));
        },
      };

      /** Keeps a chunk, up to what is left of the output bound. */
      const take = (chunks: Buffer[], chunk: Buffer) => {
        if (settled || killedBy !== undefined) {
          return;
        }
        const left = limits.maxBytes - taken;
        if (chunk.length <= left) {
          chunks.push(chunk);
          taken += chunk.length;
          return;
        }
        if (left > 0) {
          chunks.push(chunk.subarray(0, left));
          taken += left;
        }
        truncated = true;
        // Output that passes the bound while the exit's drain runs is cut
        // all the same, but nothing is killed: the process has exited, and
        // its process ID may already name another process. The command ran
        // to its end, so it answers as one whose output was cut.
        if (exited) {
          return;
        }
        killAtBound("output_limit");
      };

      try {
        child = options.spawn(
          program.file,
          program.args,
          Object.freeze({
            cwd,
            env: options.environment,
            stdio: Object.freeze(["ignore", "pipe", "pipe"] as const),
            shell: false,
            windowsHide: true,
            detached: platform !== "win32",
            windowsVerbatimArguments: program.verbatim,
          } as const),
        );
      } catch {
        // `spawn` throws synchronously for arguments it refuses.
        resolve(failed("spawn"));
        return;
      }

      running.add(entry);
      signal?.addEventListener("abort", onAbort, { once: true });
      child.onStdout((chunk) => {
        take(stdout, chunk);
      });
      child.onStderr((chunk) => {
        take(stderr, chunk);
      });
      child.onError((error) => {
        // The system gives the same error for a folder that no process can
        // start in: one that is gone, or whose path is too long for Windows.
        settle(
          failed(
            error.code === "ENOENT" && !fileExists(program.file)
              ? "shell_unavailable"
              : "spawn",
          ),
        );
      });
      /** The answer of a process that is over, by itself or at a bound. */
      const answerEnd = (exitCode: number | null, streamsOpen: boolean) => {
        if (killedBy === undefined) {
          answer("exited", exitCode, streamsOpen);
          return;
        }
        // The tree was killed at a bound: the code of a killed process says
        // nothing, so the bound is what the answer carries.
        answer(killedBy, null, streamsOpen);
      };
      child.onExit((exitCode) => {
        exited = true;
        if (settled) {
          return;
        }
        // The process is gone, so its wall clock stops and nothing is killed
        // any more; what is left is to read the output it wrote before it
        // went (`SHELL_EXIT_DRAIN_MS`), which the output bound still cuts.
        // A close inside the window answers first.
        cancelTimeout();
        cancelDrain();
        cancelDrain = scheduleTimer(() => {
          answerEnd(exitCode, true);
        }, SHELL_EXIT_DRAIN_MS);
      });
      child.onClose((exitCode) => {
        exited = true;
        answerEnd(exitCode, false);
      });
      // The abort listener above is added right after the start, which is
      // synchronous: no abort can fall between the two, so none is missed
      // (a listener added to a signal that already aborted is never called).
      cancelTimeout = scheduleTimer(() => {
        killAtBound("timeout");
      }, limits.timeoutMs);
    });

  const stopAll = () => {
    for (const entry of [...running]) {
      entry.stop();
    }
  };
  // `close` is `stopAll` itself, not a second path to it: see `ShellRunner`.
  return Object.freeze({ run, stopAll, close: stopAll });
}

/** The kills of process trees that the system still carries out. */
const runningKills = new Set<Promise<void>>();

/**
 * Settles when every kill of a process tree that runs now has ended, whether
 * it worked or not; never rejects. Undefined when none runs, so that the quit
 * (`stopRuntimeOnQuit`) then waits for nothing. Windows ends `taskkill` with
 * the application that started it, and what it had not reached yet would go
 * on. Every kill of this process counts, whichever runner asked for it.
 */
export function endOfRunningKills(): Promise<void> | undefined {
  return runningKills.size === 0
    ? undefined
    : Promise.all(runningKills).then(() => undefined);
}

/**
 * Kills the whole process tree of a process ID. On Windows `taskkill /t /f`
 * walks the parent links that the system keeps at that moment and kills what
 * it reaches, which leaves out a descendant whose intermediate parent has
 * already exited (the known limit in the header above); elsewhere the negative
 * ID names the process group that `detached` gave the child, so every child
 * it started, and every child of those, is killed with it. A process that is
 * already gone, and a `taskkill` that fails, change nothing: the call that
 * started the process is answered either way. The result settles when the kill
 * has ended, and never rejects: on Windows `taskkill` runs on after the call,
 * and elsewhere the kill is over with it. The process itself must still run
 * when `taskkill` starts, or nothing below it is found.
 */
export function createSystemKillProcessTree(
  platform: NodeJS.Platform = process.platform,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): (pid: number) => Promise<void> {
  if (platform === "win32") {
    const taskkill = path.win32.join(
      systemFolder(environment),
      "System32",
      "taskkill.exe",
    );
    return (pid) => {
      const kill = new Promise<void>((resolve) => {
        try {
          execFile(
            taskkill,
            ["/pid", String(pid), "/t", "/f"],
            { windowsHide: true },
            () => resolve(),
          );
        } catch {
          // Nothing more to do: the call is answered without the kill.
          resolve();
        }
      });
      runningKills.add(kill);
      void kill.then(() => runningKills.delete(kill));
      return kill;
    };
  }
  return (pid) => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // No such group, for example because the child never became its
      // leader: the process itself is killed instead.
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    return Promise.resolve();
  };
}

/**
 * The shell runner of this process: Node.js's `spawn`, the system's kill of
 * a process tree, and the application's own environment.
 */
export function createSystemShellRunner(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): ShellRunner {
  return createShellRunner({
    spawn: (file, args, spawnOptions) => {
      const child = spawn(file, [...args], {
        cwd: spawnOptions.cwd,
        env: { ...spawnOptions.env },
        stdio: [...spawnOptions.stdio],
        shell: spawnOptions.shell,
        windowsHide: spawnOptions.windowsHide,
        detached: spawnOptions.detached,
        windowsVerbatimArguments: spawnOptions.windowsVerbatimArguments,
      });
      // An `error` that nothing listens to ends the application, and the
      // streams fail, too, when Windows cannot start a process in its folder.
      // The process itself says how the command ended.
      for (const stream of [child.stdout, child.stderr]) {
        stream?.on("error", () => undefined);
      }
      const chunks =
        (listener: (chunk: Buffer) => void) => (chunk: Buffer | string) => {
          listener(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
        };
      return {
        pid: child.pid,
        onStdout: (listener) => {
          child.stdout?.on("data", chunks(listener));
        },
        onStderr: (listener) => {
          child.stderr?.on("data", chunks(listener));
        },
        onError: (listener) => {
          child.on("error", listener);
        },
        onExit: (listener) => {
          child.on("exit", (exitCode) => {
            listener(exitCode);
          });
        },
        onClose: (listener) => {
          child.on("close", (exitCode) => {
            listener(exitCode);
          });
        },
      };
    },
    killTree: createSystemKillProcessTree(process.platform, environment),
    environment,
  });
}
