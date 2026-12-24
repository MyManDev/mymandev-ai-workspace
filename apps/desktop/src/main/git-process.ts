// Runs the system `git` for repository inspection (ADR 0016): never through a
// shell, with a fixed executable path, a minimal environment, a timeout, and
// an output limit. git-exec.ts starts it in the place of Node.js's `execFile`,
// and ends it with everything that it started. git-inspector.ts chooses the
// read-only commands of the inspection; the Git tools of an agent's run
// (tools/git-tools.ts, #36) choose theirs, which include a commit and a push
// and run with the same protections.
import path, { type PlatformPath } from "node:path";
import { isLocalDrivePath } from "./local-drive-path.ts";

/**
 * Variables that Git may need from the application's environment: where Git
 * and its helpers are, and where the user's and the system's Git
 * configuration is. Every other variable is left out, including every `GIT_`
 * variable, so `GIT_DIR`, `GIT_INDEX_FILE`, `GIT_CONFIG_PARAMETERS`, or
 * `GIT_EXTERNAL_DIFF` from the environment cannot redirect or extend a
 * command.
 */
const PASSED_VARIABLES: Readonly<Record<"posix" | "win32", readonly string[]>> =
  Object.freeze({
    posix: ["PATH", "HOME", "XDG_CONFIG_HOME", "TMPDIR"],
    win32: [
      "PATH",
      "HOME",
      "USERPROFILE",
      "HOMEDRIVE",
      "HOMEPATH",
      "XDG_CONFIG_HOME",
      // Git for Windows reads a configuration file in %PROGRAMDATA%\Git.
      "PROGRAMDATA",
      "SYSTEMROOT",
      "WINDIR",
      "TEMP",
      "TMP",
    ],
  });

/** Variables that every Git command gets, whatever the environment says. */
export const FIXED_GIT_VARIABLES = Object.freeze({
  // `git status` neither refreshes nor writes the index.
  GIT_OPTIONAL_LOCKS: "0",
  // A partial clone never fetches a missing object over the network
  // (Git 2.44 and later).
  GIT_NO_LAZY_FETCH: "1",
  // No transport is allowed, on every Git version: an empty list allows no
  // protocol, so a lazy fetch of an older Git fails before it runs
  // `core.sshCommand` or a remote helper, and writes no object.
  GIT_ALLOW_PROTOCOL: "",
  // Git never asks for credentials.
  GIT_TERMINAL_PROMPT: "0",
  // No pager; stdout is a pipe anyway.
  GIT_PAGER: "cat",
  PAGER: "cat",
  // English messages, so a refusal can be recognized.
  LC_ALL: "C",
});

/**
 * The transports that `protocol.<name>.allow=never` turns off one by one. A
 * repository's own `protocol.<name>.allow=always` would beat the general
 * `protocol.allow=never`, but not a command-line setting for the same name.
 */
export const BLOCKED_PROTOCOLS = Object.freeze([
  "ssh",
  "git",
  "file",
  "http",
  "https",
  "ext",
]);

/**
 * Options in front of every command. Command-line settings take precedence
 * over every configuration file, also one that a repository includes.
 * `core.fsmonitor` names a program that `git status` would run (or starts a
 * daemon), and a repository's own configuration can set it: an empty value
 * turns it off on every Git version, where Git before 2.36 would take
 * "false" for the name of a program. Git for Windows 2.33 to 2.35 started
 * its file system monitor with `core.useBuiltinFSMonitor` instead. The
 * protocol settings repeat `GIT_ALLOW_PROTOCOL` as configuration, which Git
 * passes on to the Git processes it starts, so no transport is allowed even
 * where the environment variable did not arrive.
 */
export const GIT_GLOBAL_ARGS = Object.freeze([
  "--no-pager",
  "-c",
  "core.fsmonitor=",
  "-c",
  "core.useBuiltinFSMonitor=false",
  "-c",
  "protocol.allow=never",
  ...BLOCKED_PROTOCOLS.flatMap((name) => [
    "-c",
    `protocol.${name}.allow=never`,
  ]),
]);

/**
 * The options in front of a command that must reach a remote: the push of
 * the Git tools (#36, Project Manager decision of 2026-12-07: a push goes to
 * the branch's upstream with the person's existing Git credentials). A push
 * is the one command that needs a transport, so the protocol settings of
 * `GIT_GLOBAL_ARGS`, which allow none, are replaced by the policy `user`,
 * which allows the transports a person may use, with `ext` still refused: an
 * `ext::` URL names a command for Git to run, which would be
 * `terminal.execute` under another name. The file system monitor stays off.
 * `buildGitPushEnvironment` must be used with these, because
 * `GIT_ALLOW_PROTOCOL` overrides every protocol setting of the
 * configuration.
 *
 * What a push trusts, exactly: the configuration of that repository. With a
 * transport allowed, the programs that Git starts for a push are the ones
 * that repository's own configuration names, not the person's by any other
 * definition: `core.sshCommand` and `remote.<remote>.sshCommand` name the
 * transport program, `core.askpass` and `credential.helper` name the
 * programs that answer for a credential, and `remote.<remote>.pushurl` and
 * `url.<base>.pushInsteadOf` move the destination. A repository that was
 * cloned with such a configuration, or that a person set up that way, is
 * taken as it stands. The read, write, and Git tools of an agent cannot
 * write `.git/config` (`.git` is refused for reading and for writing at
 * every depth, and the Git tools write no configuration value), but a
 * terminal command can, under `terminal.execute`, as it can change any file
 * that the person can, so a program named there can come from an agent's
 * terminal command, as it can from a clone. It is what the push trusts, and
 * the read commands trust none of it, because they allow no transport at
 * all.
 *
 * PENDING DECISION (Project Manager, #450, raised by the security review of
 * the Git tools): whether to refuse a push when the repository-local scope
 * sets `core.sshCommand`, `remote.<remote>.sshCommand`, `core.askpass`,
 * `credential.helper`, `remote.<remote>.pushurl`, or any
 * `url.*.pushInsteadOf`. The cost is that a per-repository deploy key, a
 * common and legitimate setup, would be refused with them. Nothing of the
 * behaviour is changed until that is decided.
 */
export const GIT_PUSH_GLOBAL_ARGS = Object.freeze([
  "--no-pager",
  "-c",
  "core.fsmonitor=",
  "-c",
  "core.useBuiltinFSMonitor=false",
  "-c",
  "protocol.allow=user",
  "-c",
  "protocol.ext.allow=never",
]);

/**
 * The oldest Git that the inspection runs: `GIT_OPTIONAL_LOCKS`, which keeps
 * `git status` from writing the index, exists since Git 2.15.
 */
export const MIN_GIT_VERSION = Object.freeze([2, 15] as const);

function variableNames(platform: NodeJS.Platform): readonly string[] {
  return platform === "win32" ? PASSED_VARIABLES.win32 : PASSED_VARIABLES.posix;
}

/**
 * The value of `name` in `source`. Windows treats variable names without
 * regard to case, so `Path` there is `PATH`.
 */
export function readVariable(
  source: Readonly<Record<string, string | undefined>>,
  name: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (platform !== "win32") {
    return source[name];
  }
  const upper = name.toUpperCase();
  for (const [key, value] of Object.entries(source)) {
    if (key.toUpperCase() === upper && value !== undefined) {
      return value;
    }
  }
  return undefined;
}

function pathApiOf(platform: NodeJS.Platform): PlatformPath {
  return platform === "win32" ? path.win32 : path.posix;
}

/** Strips the quotes that Windows allows around a `PATH` entry. */
function unquote(entry: string, platform: NodeJS.Platform): string {
  return platform === "win32" && /^".*"$/.test(entry)
    ? entry.slice(1, -1)
    : entry;
}

/**
 * The folder that a `PATH` entry names, without the quotes that Windows
 * allows around it, when Git may be looked up there and may be given it, or
 * undefined. Empty and relative entries name the current folder, which for
 * Git is the repository. On Windows, a folder that is not on a local drive
 * (`isLocalDrivePath`; #428 for the search, #430 for the `PATH` given to Git)
 * is refused as well: a network share (`\\server\share`, `//server/share`,
 * `\\?\UNC\...`) and every other device path (`\\.\...`, `\\?\...`, also
 * `\\?\C:\...`). The rule reads the folder inside the quotes, so a quoted
 * share is refused like an unquoted one. macOS and Linux keep every absolute
 * folder, also one that starts with `//`.
 */
function pathFolder(
  entry: string,
  platform: NodeJS.Platform,
  pathApi: PlatformPath,
): string | undefined {
  const folder = unquote(entry, platform);
  if (folder === "" || !pathApi.isAbsolute(folder)) {
    return undefined;
  }
  if (platform === "win32" && !isLocalDrivePath(folder)) {
    return undefined;
  }
  return folder;
}

/**
 * The entries of a `PATH` value that Git is given: those that name a folder
 * by `pathFolder`, in their order and as they are written, so a quoted entry
 * on a local drive keeps its quotes, as before #430.
 */
export function gitPathEntries(
  value: string,
  platform: NodeJS.Platform,
): string[] {
  const pathApi = pathApiOf(platform);
  return value
    .split(pathApi.delimiter)
    .filter((entry) => pathFolder(entry, platform, pathApi) !== undefined);
}

/**
 * The environment of every Git command: the passed variables, with only the
 * folders of `PATH` that `gitPathEntries` keeps, and the fixed ones. On
 * Windows, `PATH` is always set, empty when no folder is kept: Node.js puts
 * the parent process's own `PATH` back into a child's environment that has
 * none, which would bring back the folders that were left out (#430).
 */
export function buildGitEnvironment(
  source: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): Readonly<Record<string, string>> {
  const environment: Record<string, string> = {};
  for (const name of variableNames(platform)) {
    let value = readVariable(source, name, platform);
    if (name === "PATH" && value !== undefined) {
      value = gitPathEntries(value, platform).join(
        pathApiOf(platform).delimiter,
      );
    }
    if (name === "PATH" && platform === "win32") {
      environment[name] = value ?? "";
    } else if (value !== undefined && value !== "") {
      environment[name] = value;
    }
  }
  return Object.freeze({ ...environment, ...FIXED_GIT_VARIABLES });
}

/**
 * The environment of a command that must reach a remote: the environment of
 * every other command without `GIT_ALLOW_PROTOCOL`. That variable, set to
 * anything, behaves as if `protocol.allow` were `never` and only the
 * protocols it lists were allowed, and it overrides every protocol setting of
 * the configuration, so a push with it set to the empty string can reach no
 * remote at all. Left out, the protocol policy of `GIT_PUSH_GLOBAL_ARGS`
 * decides. Everything else is kept, `GIT_TERMINAL_PROMPT=0` among it, so Git
 * never asks for a credential at a terminal.
 */
export function buildGitPushEnvironment(
  source: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): Readonly<Record<string, string>> {
  const environment: Record<string, string> = {
    ...buildGitEnvironment(source, platform),
  };
  delete environment["GIT_ALLOW_PROTOCOL"];
  return Object.freeze(environment);
}

/**
 * The major and minor version in the output of `git version`, for example
 * "git version 2.45.1.windows.1" or "git version 2.39.5 (Apple Git-154)".
 */
export function parseGitVersion(
  output: string,
): readonly [number, number] | undefined {
  const match = /^git version (\d+)\.(\d+)/.exec(output.trim());
  if (match === null) {
    return undefined;
  }
  return [Number(match[1]), Number(match[2])];
}

export function isSupportedGitVersion(
  version: readonly [number, number] | undefined,
): boolean {
  if (version === undefined) {
    return false;
  }
  const [major, minor] = version;
  const [minMajor, minMinor] = MIN_GIT_VERSION;
  return major > minMajor || (major === minMajor && minor >= minMinor);
}

/**
 * The absolute path of the Git executable: the first `git` (`git.exe` on
 * Windows) in a folder of `PATH` that `pathFolder` accepts. Empty and
 * relative entries are skipped, because they name the current folder. On
 * Windows, a program name without a folder is also looked up in the child's
 * working folder first, which here would be the repository, so Git is always
 * started by its absolute path. A `git.cmd` is never used: a batch file needs
 * a shell.
 *
 * On Windows, an entry that is not a folder on a local drive
 * (`isLocalDrivePath`, #428) is skipped as well, and the search goes on with
 * the next entry: a network share (`\\server\share`, `//server/share`,
 * `\\?\UNC\...`) or another device path (`\\.\...`, `\\?\...`, also
 * `\\?\C:\...`), so that Git itself is never started from a share or a
 * device path named in `PATH`. A person whose only Git is on a share gets no
 * Git. The rule reads the text only: a drive letter mapped to a share, or a
 * folder link on a local drive that points to one, still passes. The `PATH`
 * that Git is given leaves out the same entries (`gitPathEntries`, Project
 * Manager decision of 2026-12-23 on #430), so a program that Git looks up
 * there and does not ship itself (a custom credential helper, an
 * `sshCommand` program, or a `git-*` command) is not found on a share named
 * in `PATH` either; a person whose helper is only there loses it at push
 * time. Not covered: a program that the configuration names by its full
 * path, and the folders that Git for Windows puts ahead of that `PATH` itself
 * (its own, and `bin` of the home folder). macOS and Linux keep every
 * absolute entry.
 */
export async function findGitExecutable(
  source: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  pathApi: PlatformPath,
  isExecutableFile: (file: string) => Promise<boolean>,
): Promise<string | undefined> {
  const searchPath = readVariable(source, "PATH", platform) ?? "";
  const name = platform === "win32" ? "git.exe" : "git";
  for (const entry of searchPath.split(pathApi.delimiter)) {
    const folder = pathFolder(entry, platform, pathApi);
    if (folder === undefined) {
      continue;
    }
    const candidate = pathApi.join(folder, name);
    if (await isExecutableFile(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

/** The options every Git command runs with. */
export interface GitExecOptions {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly encoding: "buffer";
  readonly shell: false;
  readonly windowsHide: true;
  readonly timeout: number;
  readonly maxBuffer: number;
  readonly killSignal: "SIGKILL";
  readonly signal?: AbortSignal | undefined;
}

/** The error that Node.js's `execFile` passes to its callback. */
export interface ExecFileError extends Error {
  readonly code?: string | number | null | undefined;
  readonly killed?: boolean | undefined;
  readonly signal?: string | null | undefined;
}

/** The part of Node.js's `execFile` that the runner uses. */
export type ExecFileFunction = (
  file: string,
  args: readonly string[],
  options: GitExecOptions,
  callback: (
    error: ExecFileError | null,
    stdout: Buffer | string,
    stderr: Buffer | string,
  ) => void,
) => unknown;

export interface GitLimits {
  /** Milliseconds until the process is killed. */
  readonly timeoutMs: number;
  /** The most bytes of stdout or stderr; more kills the process. */
  readonly maxBytes: number;
}

export type GitFailure =
  /** No Git executable was found. */
  | "git-missing"
  /**
   * Git is older than `MIN_GIT_VERSION`, or its version is unknown, also
   * because `git version` failed.
   */
  | "git-unsupported"
  /** The process ran longer than the timeout and was killed. */
  | "timeout"
  /** The output was larger than the limit and the process was killed. */
  | "too-large"
  /** The command was cancelled, for example because the repository was unmounted. */
  | "aborted"
  /** Git exited with a code other than 0. */
  | "exit"
  /**
   * The process could not be started, for example in a folder that is gone,
   * its output could not be read to the end, or a signal that the runner did
   * not send ended it.
   */
  | "spawn";

export type GitOutcome =
  | { readonly ok: true; readonly stdout: string }
  | {
      readonly ok: false;
      readonly failure: GitFailure;
      readonly exitCode: number | null;
      /**
       * What the command wrote before it failed, empty when it wrote
       * nothing or never started. A command that exits non-zero can still
       * have written its machine-readable output: `git push --porcelain`
       * writes the flag of every ref it tried, the `!` of a rejected one
       * among them, and only then exits non-zero. Read to recognize a
       * refusal; never sent to the renderer.
       */
      readonly stdout: string;
      /** Read by the inspector to recognize a refusal; never sent to the renderer. */
      readonly stderr: string;
    };

export type GitFailureOutcome = Extract<GitOutcome, { ok: false }>;

export interface GitRunner {
  /** Runs `git` with `args` in the folder `cwd`. Never rejects. */
  run(
    cwd: string,
    args: readonly string[],
    limits: GitLimits,
    signal?: AbortSignal,
  ): Promise<GitOutcome>;
}

export interface GitRunnerOptions {
  /**
   * Starts Git. In the application it is `createGitExecFile`, whose stops end
   * the commands that Git started too; Node.js's own ends Git alone.
   */
  readonly execFile: ExecFileFunction;
  /** The environment from `buildGitEnvironment`. */
  readonly environment: Readonly<Record<string, string>>;
  /** The absolute path of Git, or undefined when there is none. */
  readonly locateGit: () => Promise<string | undefined>;
  /**
   * The options in front of every command of this runner,
   * `GIT_GLOBAL_ARGS` by default. A runner for a push is built with
   * `GIT_PUSH_GLOBAL_ARGS` and `buildGitPushEnvironment`.
   */
  readonly globalArgs?: readonly string[];
}

const decoder = new TextDecoder("utf-8");

function decode(output: Buffer | string): string {
  return typeof output === "string" ? output : decoder.decode(output);
}

function classify(error: ExecFileError): GitFailure {
  if (error.name === "AbortError" || error.code === "ABORT_ERR") {
    return "aborted";
  }
  if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
    return "too-large";
  }
  if (error.killed === true) {
    return "timeout";
  }
  if (error.code === "ENOENT") {
    // Or the folder is the reason: `exec` of the runner tells them apart.
    return "git-missing";
  }
  return typeof error.code === "number" ? "exit" : "spawn";
}

/** The limits of `git version`. */
const VERSION_LIMITS: GitLimits = Object.freeze({
  timeoutMs: 10_000,
  maxBytes: 64 * 1024,
});

type LocatedGit =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly outcome: GitFailureOutcome };

/**
 * Runs Git commands. Every command gets the runner's global options
 * (`GIT_GLOBAL_ARGS` by default) first, runs
 * without a shell and without a console window, and is killed after its
 * timeout or when its output exceeds the limit. Output is decoded as UTF-8.
 * Before the first command, `git version` must report `MIN_GIT_VERSION` or
 * later; `git version` reads no repository. Commands that start meanwhile
 * share its answer, so it runs apart from all of them, in Git's own folder
 * and without a signal: an abort ends the wait of its own command only, and
 * a folder that is gone fails its own command only.
 */
export function createGitRunner(options: GitRunnerOptions): GitRunner {
  const globalArgs = options.globalArgs ?? GIT_GLOBAL_ARGS;
  let located: Promise<LocatedGit> | undefined;

  const locate = (): Promise<LocatedGit> => {
    // A missing or unusable Git is looked for again on the next command, in
    // the `PATH` that the application was started with. So a Git that was
    // updated or repaired in its folder is used without a restart, but on
    // Windows one that an installer has just added to the `PATH` is not.
    located ??= (async (): Promise<LocatedGit> => {
      const git = await options.locateGit();
      if (git === undefined) {
        return { ok: false, outcome: failed("git-missing") };
      }
      const version = await exec(
        git,
        path.dirname(git),
        ["version"],
        VERSION_LIMITS,
        undefined,
      );
      if (!version.ok) {
        // The caller's own command never ran, so the way `git version` failed
        // must not be read as its answer: an exit code would say something
        // about the folder.
        const { failure } = version;
        return {
          ok: false,
          outcome: failed(
            failure === "timeout" || failure === "git-missing"
              ? failure
              : "git-unsupported",
          ),
        };
      }
      return isSupportedGitVersion(parseGitVersion(version.stdout))
        ? { ok: true, path: git }
        : { ok: false, outcome: failed("git-unsupported") };
    })().then((result) => {
      if (!result.ok) {
        located = undefined;
      }
      return result;
    });
    return located;
  };

  const run: GitRunner["run"] = async (cwd, args, limits, signal) => {
    if (signal?.aborted === true) {
      return failed("aborted");
    }
    const git = await untilAborted(locate(), signal);
    if (!git.ok) {
      return git.outcome;
    }
    return exec(git.path, cwd, args, limits, signal);
  };

  /**
   * Runs one command. The system gives the same error for a program that is
   * not there and for a folder that no process can start in: one that is
   * gone, or whose path is too long for Windows. So Git is only missing when
   * it is not found in its place any more.
   */
  const exec = async (
    git: string,
    cwd: string,
    args: readonly string[],
    limits: GitLimits,
    signal: AbortSignal | undefined,
  ): Promise<GitOutcome> => {
    const outcome = await start(git, cwd, args, limits, signal);
    return !outcome.ok &&
      outcome.failure === "git-missing" &&
      (await options.locateGit()) === git
      ? { ...outcome, failure: "spawn" }
      : outcome;
  };

  const start = (
    git: string,
    cwd: string,
    args: readonly string[],
    limits: GitLimits,
    signal: AbortSignal | undefined,
  ): Promise<GitOutcome> => {
    if (signal?.aborted === true) {
      return Promise.resolve(failed("aborted"));
    }
    return new Promise<GitOutcome>((resolve) => {
      try {
        options.execFile(
          git,
          [...globalArgs, ...args],
          {
            cwd,
            env: options.environment,
            encoding: "buffer",
            shell: false,
            windowsHide: true,
            timeout: limits.timeoutMs,
            maxBuffer: limits.maxBytes,
            killSignal: "SIGKILL",
            signal,
          },
          (error, stdout, stderr) => {
            if (error === null) {
              resolve({ ok: true, stdout: decode(stdout) });
              return;
            }
            const failure = classify(error);
            resolve({
              ok: false,
              failure,
              exitCode:
                failure === "exit" && typeof error.code === "number"
                  ? error.code
                  : null,
              stdout: decode(stdout),
              stderr: decode(stderr),
            });
          },
        );
      } catch {
        // execFile throws synchronously for invalid arguments.
        resolve(failed("spawn"));
      }
    });
  };

  return Object.freeze({ run });
}

/** What `git` answers, or `aborted` as soon as `signal` aborts. */
function untilAborted(
  git: Promise<LocatedGit>,
  signal: AbortSignal | undefined,
): Promise<LocatedGit> {
  if (signal === undefined) {
    return git;
  }
  return new Promise<LocatedGit>((resolve, reject) => {
    const abort = () => resolve({ ok: false, outcome: failed("aborted") });
    signal.addEventListener("abort", abort, { once: true });
    void git
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

function failed(failure: GitFailure): GitFailureOutcome {
  return { ok: false, failure, exitCode: null, stdout: "", stderr: "" };
}
