// Runs the process of one Git command for the runner of `git-process.ts`: as
// Node.js's `execFile` does, never through a shell, but so that a command that
// is stopped, at its time limit, at its output limit, or by its signal, ends
// with everything that it started. `execFile` ends its own process only, and
// Git goes on without it:
//
// - On Windows, the `git.exe` that the installer puts on the `PATH` is a
//   launcher, and the real Git is its child.
// - On every system, a push over HTTP runs in a helper of its own
//   (`git-remote-https`), which never looks after the Git that started it
//   before it has sent the commits.
//
// So `timeout`, `maxBuffer`, `signal`, and `killSignal` are carried out here,
// with the kill of a process tree that the shell tool uses
// (`createSystemKillProcessTree`). It finds the commands below Git through
// Git's own process on Windows, which must not be ended first, and through
// the process group that Git leads elsewhere.
import type {
  ExecFileError,
  ExecFileFunction,
  GitExecOptions,
} from "./git-process.ts";
import type { ScheduleTimer } from "./shell-process.ts";

/**
 * How long a command that was stopped at a limit may take to end before it is
 * answered anyway, so that a kill that hangs cannot hold the answer. The kill
 * goes on. A default until the Project Manager decides (#450).
 */
export const GIT_KILL_GRACE_MS = 5_000;

/** One output stream of a Git process. */
interface GitOutput {
  on(event: "data", listener: (chunk: Buffer) => void): unknown;
  on(event: "error", listener: (error: ExecFileError) => void): unknown;
  pause(): unknown;
  destroy(): unknown;
}

/**
 * The part of Node.js's `ChildProcess` that is used here. A process that did
 * not start has no ID, and no streams either when the system had no free file
 * handle for them.
 */
export interface GitChild {
  readonly pid?: number | undefined;
  readonly stdout?: GitOutput | null | undefined;
  readonly stderr?: GitOutput | null | undefined;
  on(event: "error", listener: (error: ExecFileError) => void): unknown;
  on(event: "exit", listener: () => void): unknown;
  on(
    event: "close",
    listener: (exitCode: number | null, signal: string | null) => void,
  ): unknown;
  kill(signal: "SIGKILL"): boolean;
}

export type GitSpawnOptions = Pick<
  GitExecOptions,
  "cwd" | "env" | "shell" | "windowsHide"
> & {
  /** True off Windows: Git leads a process group, which a kill then names. */
  readonly detached: boolean;
};

/** The part of Node.js's `spawn` that is used here. */
export type GitSpawnFunction = (
  file: string,
  args: readonly string[],
  options: GitSpawnOptions,
) => GitChild;

export interface GitExecFileOptions {
  readonly spawn: GitSpawnFunction;
  /**
   * Kills the process tree of a process ID. It settles when the kill has
   * ended, whether it worked or not.
   */
  readonly killTree: (pid: number) => Promise<void>;
  /** `process.platform` by default. */
  readonly platform?: NodeJS.Platform;
  /** `setTimeout` by default. */
  readonly scheduleTimer?: ScheduleTimer;
}

function execError(
  message: string,
  fields: Pick<ExecFileError, "code" | "killed" | "signal"> & {
    readonly name?: string;
  },
): ExecFileError {
  return Object.assign(new Error(message), fields);
}

/**
 * An `execFile` for the Git runner whose stops end the whole process tree. It
 * reports each of them with the error that Node.js's `execFile` reports: an
 * abort at once, and a command that passed a limit once it has ended, with the
 * output up to the limit, or after `GIT_KILL_GRACE_MS`.
 */
export function createGitExecFile(
  options: GitExecFileOptions,
): ExecFileFunction {
  const { spawn, killTree } = options;
  const detached = (options.platform ?? process.platform) !== "win32";
  const scheduleTimer =
    options.scheduleTimer ??
    ((callback: () => void, delayMs: number) => {
      const timer = setTimeout(callback, delayMs);
      return () => clearTimeout(timer);
    });

  return (file, args, execOptions, callback) => {
    const { cwd, env, shell, windowsHide, signal } = execOptions;
    const child = spawn(file, args, { cwd, env, shell, windowsHide, detached });
    /** Why the command was stopped, once it was. */
    let stopped: ExecFileError | undefined;
    /** Why the output could not be read to its end, once it could not. */
    let unread: ExecFileError | null = null;
    let exited = false;
    let answered = false;
    let cancelGrace: () => void = () => undefined;

    const collect = (stream: GitChild["stdout"]): Buffer[] => {
      const chunks: Buffer[] = [];
      let left = execOptions.maxBuffer;
      stream?.on("data", (chunk) => {
        if (stopped !== undefined) {
          return;
        }
        chunks.push(chunk.length > left ? chunk.subarray(0, left) : chunk);
        if (chunk.length > left) {
          stop(
            execError("The command wrote more than its output limit.", {
              code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
              killed: true,
            }),
          );
        }
        left -= chunk.length;
      });
      // An `error` that nothing listens to ends the application, and the
      // streams fail, too, when Windows cannot start a process in its folder.
      stream?.on("error", (error) => {
        unread ??= error;
      });
      return chunks;
    };

    const answer = (error: ExecFileError | null) => {
      if (answered) {
        return;
      }
      answered = true;
      cancelTimeout();
      cancelGrace();
      signal?.removeEventListener("abort", onAbort);
      callback(error, Buffer.concat(stdout), Buffer.concat(stderr));
    };

    /**
     * Lets go of the command, and ends its own process if it still runs. Not
     * before the kill has ended, which finds the others through that process.
     * A process without an ID never started, so there is none to end.
     */
    const letGo = () => {
      if (child.pid !== undefined) {
        child.kill("SIGKILL");
      }
      child.stdout?.destroy();
      child.stderr?.destroy();
    };

    const stop = (error: ExecFileError) => {
      if (stopped !== undefined || answered) {
        return;
      }
      stopped = error;
      // Not destroyed yet: Git would fail to write, and could end before the
      // kill has found the commands below it.
      child.stdout?.pause();
      child.stderr?.pause();
      cancelGrace = scheduleTimer(() => answer(error), GIT_KILL_GRACE_MS);
      // The process ID of a process that has exited may name another one.
      if (exited || child.pid === undefined) {
        letGo();
      } else {
        killTree(child.pid).then(letGo, letGo);
      }
    };

    const onAbort = () => {
      const error = execError("The command was aborted.", {
        name: "AbortError",
        code: "ABORT_ERR",
      });
      stop(error);
      answer(error);
    };

    // First, because an `error` that nothing listens to ends the application.
    child.on("error", (error) => answer(stopped ?? error));
    const stdout = collect(child.stdout);
    const stderr = collect(child.stderr);
    const cancelTimeout = scheduleTimer(() => {
      stop(
        execError("The command ran longer than its time limit.", {
          code: null,
          killed: true,
        }),
      );
    }, execOptions.timeout);
    signal?.addEventListener("abort", onAbort, { once: true });
    child.on("exit", () => {
      exited = true;
    });
    child.on("close", (exitCode, endedBy) => {
      answer(
        stopped ??
          (exitCode === 0
            ? unread
            : execError("The command failed.", {
                code: exitCode,
                killed: false,
                signal: endedBy,
              })),
      );
    });
  };
}
