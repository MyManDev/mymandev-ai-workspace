// The Git tools of an agent's run (#36, second slice; Project Manager
// decision of 2026-11-25: read tools first, then write and Git, then the
// shell). Four tools: `git_status` and `git_diff`, which need `repo.read`,
// and `git_commit` and `git_push`, which need `git.commit` and `git.push`.
// Each names exactly one capability, and the dispatcher
// (`tool-dispatcher.ts`) checks that one before the tool runs; no capability
// is inferred from another, so `git.commit` does not allow a push and
// `repo.read` does not allow a commit.
//
// The Project Manager's decisions of 2026-12-07 that these tools implement:
//
// - A commit uses the person's own Git identity in that repository, and the
//   agent cannot change it. No command of these tools ever sets `user.name`
//   or `user.email`, with `-c`, with an environment variable, or with
//   `--author`; a repository that configures neither is refused
//   (`no_identity`) instead of letting Git invent one from the machine's
//   user and host name.
// - Hooks are off, because a hook runs code, which would need
//   `terminal.execute`. Both switches are used, and they are not equivalent:
//   `--no-verify` turns off `pre-commit` and `commit-msg` for a commit and
//   `pre-push` for a push, and nothing else, so `prepare-commit-msg` and
//   `post-commit` would still run; `core.hooksPath` pointed at a folder that
//   does not exist turns off every hook, whatever its name. The folder is
//   `<repository>/.git/<NO_HOOKS_FOLDER>`, which no tool can create: `.git`
//   is refused for reading and for writing at every depth, and an agent that
//   could create it has `terminal.execute` already.
// - A push goes only to the branch's configured upstream, with the person's
//   existing Git credentials, never a force, and no credential is stored.
//   The remote and the ref come from `branch.<name>.remote` and
//   `branch.<name>.merge`, never from the agent, and `--force`,
//   `--force-with-lease`, `--delete`, `--all`, `--mirror`, and `--tags` are
//   never passed. Nothing reads, writes, or stores a credential, and no
//   credential helper is added or removed: Git finds the person's own.
//
// How a command is run, for all four:
//
// - In the repository's own folder only. The folder that the repository link
//   resolved for this call is held to the same check as a read
//   (`resolveRepositoryRoot` of `read-tools.ts`): it and its real path must
//   each be a folder, not a link, with the identity (device and file number)
//   that the link recorded, or the call is refused (`path_refused`,
//   `changed`). Git then runs in that real path, with `cwd` and nothing
//   else; no `-C`, no `--git-dir`, and no `--work-tree` is ever passed.
// - Never through a shell, and never with agent text in an option. Every
//   command is an argument array (`execFile` with `shell: false`,
//   `git-process.ts`), a path argument comes after `--` and passed
//   `parseRepositoryPath` first, `--literal-pathspecs` turns off pathspec
//   magic, and a message reaches Git as the value of `-m`, so a message that
//   begins with a dash is a message and not an option.
// - With the hardened environment of `git-process.ts`: a fixed executable
//   path, a minimal environment with no `GIT_` variable from the
//   application's own environment, `GIT_TERMINAL_PROMPT=0`, no pager, the C
//   locale, a timeout, and an output limit. The three read commands also
//   allow no transport at all. A push is the one command that needs one, so
//   it runs on a second runner built with `GIT_PUSH_GLOBAL_ARGS` and
//   `buildGitPushEnvironment`: the protocol policy `user` with `ext` still
//   refused, which is the only difference.
// - With every configured program that a command would otherwise run turned
//   off: the file system monitor (`git-process.ts`), the filter drivers of
//   the repository (`filterOverrideArgs`, as the inspection does), an
//   external diff driver (`--no-ext-diff`) and a textconv filter
//   (`--no-textconv`), submodules (`--ignore-submodules=all`, so no second
//   Git runs with another repository's configuration), and the hooks. A push
//   still runs the programs that a push needs, the person's credential
//   helper and their `ssh`.
//
// What an answer holds: plain JSON data with no absolute path and no
// credential. Git's own text is never passed on. The one place where bytes
// that Git wrote reach the agent is the patch of `git_diff`, which holds the
// content of files that the agent may read anyway; every other answer is
// built from fields that this module parsed (the porcelain status, a commit
// ID, a branch name, a remote's name). A remote's URL is never answered,
// since it can hold a token. Every failure of a Git command maps to a fixed
// code (`GIT_TOOL_REFUSALS`); of Git's output, only two refusals are
// recognized by pattern, as the inspection recognizes them: a repository
// that Git calls another user's, and a folder that is no repository.
//
// What these tools do not do: they never stage (`git add` is never run),
// never amend, never commit as another author, never sign a commit or a
// push, never fetch, pull, merge, rebase, or check anything out, never
// change a ref other than through the commit and the push above, and never
// write a configuration value.
import path, { type PlatformPath } from "node:path";
import * as z from "zod";
import { REPOSITORY_LIMITS } from "../../shared/ipc-contract.ts";
import {
  displayText,
  FILTER_DRIVER_ARGS,
  STATUS_ARGS,
} from "../git-inspector.ts";
import type {
  GitFailureOutcome,
  GitLimits,
  GitOutcome,
  GitRunner,
} from "../git-process.ts";
import {
  filterOverrideArgs,
  parseFilterDrivers,
  parsePorcelainV2,
  summarizeChanges,
  type PorcelainStatus,
  type StatusEntry,
} from "../git-status.ts";
import type { GitToolRefusal } from "./git-refusals.ts";
import {
  resolveRepositoryRoot,
  type ReadToolFileSystem,
  type ToolFileStat,
} from "./read-tools.ts";
import { parseRepositoryPath } from "./repository-path.ts";
import {
  defineTool,
  type Tool,
  type ToolRunContext,
  type ToolRunOutcome,
} from "./tool-dispatcher.ts";

/** The names of the Git tools (defaults until the Project Manager decides). */
export const GIT_TOOL_NAMES = Object.freeze({
  status: "git_status",
  diff: "git_diff",
  commit: "git_commit",
  push: "git_push",
} as const);

/**
 * The folder that `core.hooksPath` points at while a Git tool runs: a name
 * under the repository's `.git` folder that nothing creates, so Git finds no
 * hook of any name. `.git` is refused for reading and for writing at every
 * depth, so no tool of an agent can create it, and a `.git` that is a file,
 * as a linked worktree has, makes the path unreachable as well.
 */
export const NO_HOOKS_FOLDER = "mymandev-tools-no-hooks";

/**
 * The bounds of the Git tools (defaults until the Project Manager decides):
 *
 * - `maxChanges`: at most this many changed paths are answered by
 *   `git_status`; more is answered with `truncated: true`. The counts of the
 *   summary are of every change, the ones left out included.
 * - `maxDiffBytes`: the most output that one `git_diff` takes. Git writes a
 *   patch as one stream and is killed when it passes the bound, so a larger
 *   diff is refused (`answer_too_large`), not shortened: there is nothing
 *   left to shorten.
 * - `maxDiffPaths` and `maxPathspecBytes`: at most this many paths, and this
 *   many bytes of them, go into one diff's pathspec. A diff over more paths
 *   covers the first of them and is answered with `truncated: true`, because
 *   a command line has a length of its own on Windows.
 * - `maxMessageLength`: the longest commit message, in UTF-16 code units.
 * - `maxCommitPaths`: the most paths that one commit names.
 */
export const GIT_TOOL_LIMITS = Object.freeze({
  maxChanges: 1_000,
  maxDiffBytes: 128 * 1024,
  maxDiffPaths: 200,
  maxPathspecBytes: 16 * 1024,
  maxMessageLength: 4_096,
  maxCommitPaths: 64,
});

/**
 * What one Git command of a tool may take (defaults until the Project
 * Manager decides). A command that runs longer is killed (`timeout`), and
 * one that writes more output is killed as well (`answer_too_large`). A push
 * reaches a remote over the network, so it gets the longest time; every
 * other command is local.
 */
export const GIT_TOOL_GIT_LIMITS: Readonly<
  Record<"query" | "status" | "names" | "diff" | "commit" | "push", GitLimits>
> = Object.freeze({
  query: { timeoutMs: 10_000, maxBytes: 64 * 1024 },
  status: { timeoutMs: 30_000, maxBytes: 8 * 1024 * 1024 },
  names: { timeoutMs: 30_000, maxBytes: 1024 * 1024 },
  diff: { timeoutMs: 30_000, maxBytes: GIT_TOOL_LIMITS.maxDiffBytes },
  commit: { timeoutMs: 30_000, maxBytes: 256 * 1024 },
  push: { timeoutMs: 120_000, maxBytes: 256 * 1024 },
});

type Failure = Extract<ToolRunOutcome, { ok: false }>;

function failed(code: Failure["code"], reason?: Failure["reason"]): Failure {
  return Object.freeze(
    reason === undefined ? { ok: false, code } : { ok: false, code, reason },
  );
}

/** A refusal of a Git command, with its own reason. */
function gitFailed(reason: GitToolRefusal): Failure {
  return failed("git_failed", reason);
}

const ABORTED = failed("aborted");

/**
 * Git refuses a repository that belongs to another user (`safe.directory`),
 * and names a folder that is no repository; the inspection
 * (`git-inspector.ts`) recognizes the same two. These are the only two
 * things that any of Git's text decides here, and neither text is passed on.
 */
const UNTRUSTED = /dubious ownership/i;
const NOT_A_REPOSITORY = /not a git repository/i;
/** A remote that refused an update, which Git reports as "rejected". */
const REJECTED = /\brejected\b/i;

/** The code that a failed Git command answers. */
function outcomeFailure(outcome: GitFailureOutcome): Failure {
  switch (outcome.failure) {
    case "git-missing":
    case "git-unsupported":
      return gitFailed("git_unavailable");
    case "timeout":
      return gitFailed("timeout");
    case "too-large":
      return failed("answer_too_large");
    case "aborted":
      return ABORTED;
    case "exit":
      if (UNTRUSTED.test(outcome.stderr)) {
        return gitFailed("untrusted");
      }
      return NOT_A_REPOSITORY.test(outcome.stderr)
        ? gitFailed("not_a_repository")
        : gitFailed("failed");
    case "spawn":
      return gitFailed("failed");
  }
}

/** The file system that the Git tools read: the read tools' own, in part. */
export type GitToolFileSystem = Pick<ReadToolFileSystem, "realpath" | "lstat">;

export interface GitToolOptions {
  /** The runner of every command but the push (`createSystemGitRunner`). */
  readonly runner: GitRunner;
  /**
   * The runner of the push alone, which allows a transport
   * (`createSystemGitPushRunner`). It must be a second runner: the
   * environment of the first allows no protocol at all.
   */
  readonly pushRunner: GitRunner;
  /** Reads the repository's folder, to hold it to its recorded identity. */
  readonly files: GitToolFileSystem;
  /** The system's path functions, `node:path` by default. */
  readonly pathApi?: PlatformPath;
}

/** A text of a repository, shortened and with invisible characters removed. */
function shown(text: string): string {
  return displayText(text, REPOSITORY_LIMITS.ref);
}

/** A commit ID as Git writes it: 40 or 64 lowercase hexadecimal digits. */
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** A remote's name, as a push may name it on the command line. */
const REMOTE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._/-]{0,99}$/;

/** A full ref name, as `branch.<name>.merge` holds it. */
const FULL_REF = /^refs\/[A-Za-z0-9._\-/]{1,240}$/;

/** A branch name that may be written into a full ref. */
const BRANCH_NAME = /^[A-Za-z0-9._\-/]{1,240}$/;

/**
 * Whether the text holds a control character other than the line feed: NUL,
 * the other C0 controls, DEL, and the C1 controls. A commit message may hold
 * line feeds and nothing else of them, so that it is one text in the log and
 * no carriage return or escape sequence travels in it.
 */
function hasForbiddenControl(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 0x0a) {
      continue;
    }
    if ((code >= 0x00 && code < 0x20) || (code >= 0x7f && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

/**
 * A commit message (defaults until the Project Manager decides): text of at
 * most `maxMessageLength` UTF-16 code units that is well-formed (no lone
 * surrogate, which UTF-8 cannot hold), holds no control character but the
 * line feed, and is not only whitespace. A message that these rules refuse
 * is an invalid input (`invalid_input`), as any other input that does not
 * parse. A Unicode format character is **not** refused: a message in Persian
 * with U+200C is ordinary text, and a message is not recorded on the device,
 * unlike an action's subject.
 */
const CommitMessageSchema = z
  .string()
  .max(GIT_TOOL_LIMITS.maxMessageLength)
  .refine(
    (value) =>
      value.trim() !== "" &&
      value.isWellFormed() &&
      !hasForbiddenControl(value),
  );

const StatusInputSchema = z.strictObject({});

/**
 * `git_diff`: no field shows the changes of the working tree against the
 * index, which is what an agent has just written; `staged: true` shows the
 * changes of the index against `HEAD`, which is what a commit without paths
 * would commit; `path` narrows both to one path of the repository (defaults
 * until the Project Manager decides).
 */
const DiffInputSchema = z.strictObject({
  path: z.string().optional(),
  staged: z.boolean().optional(),
});

/**
 * `git_commit`: a message, and optionally the paths to commit. Without
 * paths, exactly what is staged is committed. With paths, the working-tree
 * content of those paths is committed and the index is left as it is
 * (`--only`), which is the one way these tools reach a change that nothing
 * staged; `git add` is never run.
 */
const CommitInputSchema = z.strictObject({
  message: CommitMessageSchema,
  paths: z
    .array(z.string())
    .min(1)
    .max(GIT_TOOL_LIMITS.maxCommitPaths)
    .optional(),
});

const PushInputSchema = z.strictObject({});

type DiffInput = z.infer<typeof DiffInputSchema>;
type CommitInput = z.infer<typeof CommitInputSchema>;

/** One changed path of `git_status`. */
interface StatusChange {
  readonly path: string;
  /** The status of the path in the index, as porcelain v2 writes it. */
  readonly index: string;
  /** The status of the path in the working tree. */
  readonly worktree: string;
  /** Where a renamed or copied path came from, or null. */
  readonly renamedFrom: string | null;
}

/** The path of a status entry, and where a rename came from. */
function entryPaths(entry: StatusEntry): {
  readonly path: string;
  readonly index: string;
  readonly worktree: string;
  readonly renamedFrom: string | null;
} {
  switch (entry.kind) {
    case "changed":
      return {
        path: entry.path,
        index: entry.index,
        worktree: entry.worktree,
        renamedFrom: null,
      };
    case "renamed":
      return {
        path: entry.path,
        index: entry.index,
        worktree: entry.worktree,
        renamedFrom: entry.originalPath,
      };
    case "conflicted":
      return {
        path: entry.path,
        index: entry.code.charAt(0),
        worktree: entry.code.charAt(1),
        renamedFrom: null,
      };
    case "untracked":
    case "ignored":
      return {
        path: entry.path,
        index: "?",
        worktree: "?",
        renamedFrom: null,
      };
  }
}

/** Whether a path of Git's output may be named again by a tool. */
function namable(value: string): boolean {
  return parseRepositoryPath(value).ok;
}

export function createGitTools(options: GitToolOptions): readonly Tool[] {
  const { runner, pushRunner, files } = options;
  const pathApi = options.pathApi ?? path;

  /**
   * The repository's folder for this call, held to the identity that the
   * link recorded, and the device that its files lie on.
   */
  async function repositoryFolder(
    context: ToolRunContext,
  ): Promise<{ readonly root: string; readonly dev: bigint } | Failure> {
    const checked = await resolveRepositoryRoot(files, context);
    if (!("root" in checked)) {
      return checked;
    }
    return { root: checked.root, dev: checked.dev };
  }

  /** Runs one command of the read runner in the repository's folder. */
  async function git(
    cwd: string,
    args: readonly string[],
    limits: GitLimits,
    context: ToolRunContext,
  ): Promise<GitOutcome> {
    return runner.run(cwd, args, limits, context.signal);
  }

  /**
   * The `-c` options that turn off every filter driver of the repository for
   * one command, as the inspection builds them: `git status` and `git diff`
   * run a driver's program when they compare a file with the index, and a
   * repository's own configuration can name any program there.
   */
  async function filterOverrides(
    cwd: string,
    context: ToolRunContext,
  ): Promise<
    { readonly ok: true; readonly args: readonly string[] } | Failure
  > {
    const outcome = await git(
      cwd,
      FILTER_DRIVER_ARGS,
      GIT_TOOL_GIT_LIMITS.query,
      context,
    );
    let drivers: string[];
    if (outcome.ok) {
      drivers = parseFilterDrivers(outcome.stdout);
    } else if (outcome.failure === "exit" && outcome.exitCode === 1) {
      // `git config --get-regexp` exits with 1 when nothing matches.
      drivers = [];
    } else {
      return outcomeFailure(outcome);
    }
    const overrides = filterOverrideArgs(drivers);
    // A driver whose name cannot be written as a `-c` option, or too many of
    // them: the command would run a program, so it does not run.
    return overrides === undefined
      ? gitFailed("failed")
      : { ok: true, args: overrides };
  }

  /** Reads the porcelain status of the repository. */
  async function readStatus(
    cwd: string,
    context: ToolRunContext,
  ): Promise<PorcelainStatus | Failure> {
    const overrides = await filterOverrides(cwd, context);
    if (!overrides.ok) {
      return overrides;
    }
    const outcome = await git(
      cwd,
      [...overrides.args, ...STATUS_ARGS],
      GIT_TOOL_GIT_LIMITS.status,
      context,
    );
    if (!outcome.ok) {
      return outcomeFailure(outcome);
    }
    try {
      return parsePorcelainV2(outcome.stdout);
    } catch {
      return gitFailed("failed");
    }
  }

  /** The value of one configuration key, or null when it is not set. */
  async function configValue(
    cwd: string,
    key: string,
    context: ToolRunContext,
  ): Promise<string | null | Failure> {
    const outcome = await git(
      cwd,
      ["config", "-z", "--get", key],
      GIT_TOOL_GIT_LIMITS.query,
      context,
    );
    if (!outcome.ok) {
      // `git config --get` exits with 1 when the key is not set.
      return outcome.failure === "exit" && outcome.exitCode === 1
        ? null
        : outcomeFailure(outcome);
    }
    const value = outcome.stdout.split("\0")[0] ?? "";
    return value.trim() === "" ? null : value;
  }

  // ---------------------------------------------------------------- status

  async function status(
    _input: unknown,
    context: ToolRunContext,
  ): Promise<ToolRunOutcome> {
    const folder = await repositoryFolder(context);
    if (!("root" in folder)) {
      return folder;
    }
    const read = await readStatus(folder.root, context);
    if (!("entries" in read)) {
      return read;
    }
    if (context.signal.aborted) {
      return ABORTED;
    }
    const changes: StatusChange[] = [];
    let omitted = 0;
    for (const entry of read.entries) {
      if (entry.kind === "ignored") {
        continue;
      }
      const paths = entryPaths(entry);
      // A path that a tool could not name again is left out and counted, as
      // a listing leaves out `.git` and a secret name: the same rule, so an
      // answer never carries such a name.
      if (
        !namable(paths.path) ||
        (paths.renamedFrom !== null && !namable(paths.renamedFrom))
      ) {
        omitted += 1;
        continue;
      }
      if (changes.length >= GIT_TOOL_LIMITS.maxChanges) {
        continue;
      }
      changes.push(paths);
    }
    const shownChanges = changes.length;
    const kept = read.entries.filter((entry) => entry.kind !== "ignored");
    return {
      ok: true,
      result: {
        branch: read.branch.name === null ? null : shown(read.branch.name),
        detached: read.branch.name === null,
        commit: read.branch.commit,
        upstream:
          read.branch.upstream === null ? null : shown(read.branch.upstream),
        ahead: read.branch.ahead,
        behind: read.branch.behind,
        // The counts cover every change, the ones left out included.
        summary: summarizeChanges(read.entries),
        changes,
        omitted,
        truncated: kept.length - omitted > shownChanges,
      },
    };
  }

  // ------------------------------------------------------------------ diff

  /**
   * The changed paths that a diff may show: each must pass the lexical path
   * rules, and, where it still exists in the working tree, be a regular file
   * with one hard link on the repository's device. A hard-linked file is
   * left out for the reason that `read_file` refuses one: another name of it
   * may lie outside the repository, and the diff would show its content.
   * Everything left out this way is counted in `omitted`; a path that the
   * bound of the pathspec cut away is not a refusal and says `truncated`
   * instead.
   */
  async function diffablePaths(
    root: string,
    dev: bigint,
    candidates: readonly string[],
  ): Promise<{
    readonly paths: string[];
    readonly omitted: number;
    readonly truncated: boolean;
  }> {
    const paths: string[] = [];
    let omitted = 0;
    let truncated = false;
    let bytes = 0;
    for (const candidate of candidates) {
      const parsed = parseRepositoryPath(candidate);
      if (!parsed.ok) {
        omitted += 1;
        continue;
      }
      let stat: ToolFileStat | null;
      try {
        stat = await files.lstat(pathApi.join(root, ...parsed.path.segments));
      } catch {
        // A path that the working tree no longer holds: a deletion, whose
        // content comes from the index or from `HEAD`, not from a file.
        stat = null;
      }
      if (
        stat !== null &&
        (stat.kind !== "file" || stat.nlink !== 1n || stat.dev !== dev)
      ) {
        omitted += 1;
        continue;
      }
      const size = Buffer.byteLength(candidate, "utf8") + 1;
      if (
        paths.length >= GIT_TOOL_LIMITS.maxDiffPaths ||
        bytes + size > GIT_TOOL_LIMITS.maxPathspecBytes
      ) {
        truncated = true;
        continue;
      }
      bytes += size;
      paths.push(parsed.path.text);
    }
    return { paths, omitted, truncated };
  }

  /** The options of a diff that turn off every program it could run. */
  const DIFF_ARGS = Object.freeze([
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--ignore-submodules=all",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "-U3",
  ]);

  async function diff(
    input: DiffInput,
    context: ToolRunContext,
  ): Promise<ToolRunOutcome> {
    const named = input.path === undefined ? null : input.path;
    if (named !== null) {
      const parsed = parseRepositoryPath(named);
      if (!parsed.ok) {
        return failed("path_refused", parsed.reason);
      }
    }
    const folder = await repositoryFolder(context);
    if (!("root" in folder)) {
      return folder;
    }
    const staged = input.staged === true;
    const overrides = await filterOverrides(folder.root, context);
    if (!overrides.ok) {
      return overrides;
    }
    const selection = staged ? ["--staged"] : [];
    const names = await git(
      folder.root,
      [
        "--literal-pathspecs",
        ...overrides.args,
        "diff",
        "--name-only",
        "-z",
        ...DIFF_ARGS,
        ...selection,
        ...(named === null ? [] : ["--", named]),
      ],
      GIT_TOOL_GIT_LIMITS.names,
      context,
    );
    if (!names.ok) {
      return outcomeFailure(names);
    }
    if (context.signal.aborted) {
      return ABORTED;
    }
    const candidates = names.stdout.split("\0").filter((name) => name !== "");
    const allowed = await diffablePaths(folder.root, folder.dev, candidates);
    if (context.signal.aborted) {
      return ABORTED;
    }
    let patch = "";
    if (allowed.paths.length > 0) {
      const outcome = await git(
        folder.root,
        [
          "--literal-pathspecs",
          ...overrides.args,
          "diff",
          ...DIFF_ARGS,
          ...selection,
          "--",
          ...allowed.paths,
        ],
        GIT_TOOL_GIT_LIMITS.diff,
        context,
      );
      if (!outcome.ok) {
        return outcomeFailure(outcome);
      }
      patch = outcome.stdout;
    }
    return {
      ok: true,
      result: {
        path: named,
        staged,
        patch,
        files: allowed.paths.length,
        omitted: allowed.omitted,
        truncated: allowed.truncated,
      },
    };
  }

  // ---------------------------------------------------------------- commit

  /** The options that turn every hook off for one command. */
  function hooksOff(root: string): readonly string[] {
    return [
      "-c",
      `core.hooksPath=${pathApi.join(root, ".git", NO_HOOKS_FOLDER)}`,
    ];
  }

  async function commit(
    input: CommitInput,
    context: ToolRunContext,
  ): Promise<ToolRunOutcome> {
    const named = input.paths ?? null;
    const paths: string[] = [];
    if (named !== null) {
      for (const value of named) {
        const parsed = parseRepositoryPath(value);
        if (!parsed.ok) {
          return failed("path_refused", parsed.reason);
        }
        paths.push(parsed.path.text);
      }
    }
    const folder = await repositoryFolder(context);
    if (!("root" in folder)) {
      return folder;
    }
    const root = folder.root;

    // The person's own identity in this repository, as Git resolves it. The
    // agent never sets one: a repository with none is refused, so that Git
    // cannot invent one from the machine's user and host name.
    for (const key of ["user.name", "user.email"]) {
      const value = await configValue(root, key, context);
      if (typeof value === "object" && value !== null) {
        return value;
      }
      if (value === null) {
        return gitFailed("no_identity");
      }
    }
    if (context.signal.aborted) {
      return ABORTED;
    }

    // Nothing is staged by these tools, so a commit of what is staged with
    // nothing staged is refused rather than made empty, and a commit of
    // named paths with no change in any of them is refused as well.
    const read = await readStatus(root, context);
    if (!("entries" in read)) {
      return read;
    }
    if (paths.length === 0) {
      if (summarizeChanges(read.entries).staged === 0) {
        return gitFailed("nothing_staged");
      }
    } else {
      const wanted = new Set(paths);
      let changed = false;
      for (const entry of read.entries) {
        if (entry.kind === "ignored") {
          continue;
        }
        const entryPath = entryPaths(entry);
        if (
          !wanted.has(entryPath.path) &&
          !(entryPath.renamedFrom !== null && wanted.has(entryPath.renamedFrom))
        ) {
          continue;
        }
        // A commit of named paths takes their working-tree content without
        // touching the index, which Git allows only for a path it tracks.
        if (entry.kind === "untracked") {
          return gitFailed("not_tracked");
        }
        changed = true;
      }
      if (!changed) {
        return gitFailed("nothing_staged");
      }
    }
    if (context.signal.aborted) {
      return ABORTED;
    }

    const outcome = await git(
      root,
      [
        "--literal-pathspecs",
        ...hooksOff(root),
        "commit",
        // `--no-verify` alone leaves `prepare-commit-msg` and `post-commit`
        // running; `core.hooksPath` above turns off every hook. Both are
        // passed, because neither covers the other.
        "--no-verify",
        "--no-gpg-sign",
        // The documented default of `-m`, passed so that `commit.cleanup`
        // cannot change what the message becomes. It strips trailing
        // whitespace and keeps a line that begins with `#`.
        "--cleanup=whitespace",
        ...(paths.length === 0 ? [] : ["--only"]),
        "-m",
        input.message,
        ...(paths.length === 0 ? [] : ["--", ...paths]),
      ],
      GIT_TOOL_GIT_LIMITS.commit,
      context,
    );
    if (!outcome.ok) {
      return outcomeFailure(outcome);
    }

    const head = await git(
      root,
      ["rev-parse", "--verify", "HEAD"],
      GIT_TOOL_GIT_LIMITS.query,
      context,
    );
    if (!head.ok) {
      return outcomeFailure(head);
    }
    const id = head.stdout.trim();
    if (!COMMIT_ID.test(id)) {
      return gitFailed("failed");
    }
    const branch = await currentBranch(root, context);
    if (typeof branch === "object" && branch !== null) {
      return branch;
    }
    return {
      ok: true,
      result: {
        commit: id,
        branch: branch === null ? null : shown(branch),
        paths: paths.length === 0 ? null : paths,
      },
    };
  }

  // ------------------------------------------------------------------ push

  /** The branch that `HEAD` is on, null when `HEAD` is not a branch. */
  async function currentBranch(
    cwd: string,
    context: ToolRunContext,
  ): Promise<string | null | Failure> {
    const outcome = await git(
      cwd,
      ["symbolic-ref", "--short", "-q", "HEAD"],
      GIT_TOOL_GIT_LIMITS.query,
      context,
    );
    if (!outcome.ok) {
      // `symbolic-ref -q` exits with 1 when `HEAD` is not a symbolic ref.
      return outcome.failure === "exit" && outcome.exitCode === 1
        ? null
        : outcomeFailure(outcome);
    }
    const name = outcome.stdout.trim();
    return name === "" ? null : name;
  }

  async function push(
    _input: unknown,
    context: ToolRunContext,
  ): Promise<ToolRunOutcome> {
    const folder = await repositoryFolder(context);
    if (!("root" in folder)) {
      return folder;
    }
    const root = folder.root;
    const branch = await currentBranch(root, context);
    if (typeof branch === "object" && branch !== null) {
      return branch;
    }
    if (branch === null) {
      return gitFailed("detached_head");
    }
    if (!BRANCH_NAME.test(branch)) {
      return gitFailed("failed");
    }

    // The destination comes from the branch's own upstream configuration,
    // never from the agent and never from `push.default`, which could push
    // another branch or every matching one.
    const remote = await configValue(root, `branch.${branch}.remote`, context);
    if (typeof remote === "object" && remote !== null) {
      return remote;
    }
    const merge = await configValue(root, `branch.${branch}.merge`, context);
    if (typeof merge === "object" && merge !== null) {
      return merge;
    }
    if (remote === null || merge === null) {
      return gitFailed("no_upstream");
    }
    if (!REMOTE_NAME.test(remote) || !FULL_REF.test(merge)) {
      // A remote named like an option, or a ref that is not a full ref: the
      // push does not run rather than guess what Git would make of it.
      return gitFailed("no_upstream");
    }
    if (context.signal.aborted) {
      return ABORTED;
    }

    // A branch that is behind its upstream, as the local remote-tracking ref
    // knows it, is refused: bringing it up to date would merge or rebase,
    // which changes the working tree, and no Git tool does that.
    const read = await readStatus(root, context);
    if (!("entries" in read)) {
      return read;
    }
    if (read.branch.behind !== null && read.branch.behind > 0) {
      return gitFailed("behind_upstream");
    }
    if (context.signal.aborted) {
      return ABORTED;
    }

    const outcome = await pushRunner.run(
      root,
      [
        ...hooksOff(root),
        "push",
        // Machine-readable output, so that a rejection is read from a flag
        // and not from Git's text.
        "--porcelain",
        "--no-verify",
        "--no-signed",
        "--no-follow-tags",
        "--recurse-submodules=no",
        remote,
        `refs/heads/${branch}:${merge}`,
      ],
      GIT_TOOL_GIT_LIMITS.push,
      context.signal,
    );
    if (!outcome.ok) {
      // A remote that refused the update: Git exits non-zero and writes the
      // porcelain lines to standard output, which a failed outcome does not
      // keep, so this one word of Git's text decides, as "dubious ownership"
      // and "not a git repository" do. No text is passed on.
      return outcome.failure === "exit" && REJECTED.test(outcome.stderr)
        ? gitFailed("push_rejected")
        : outcomeFailure(outcome);
    }
    const lines = outcome.stdout.split("\n");
    if (lines.some((line) => line.startsWith("!\t"))) {
      return gitFailed("push_rejected");
    }
    // `=` is the flag of a ref that was already up to date.
    const upToDate = lines.some((line) => line.startsWith("=\t"));
    return {
      ok: true,
      result: {
        branch: shown(branch),
        remote: shown(remote),
        ref: shown(merge),
        result: upToDate ? "up_to_date" : "pushed",
      },
    };
  }

  return Object.freeze([
    defineTool({
      name: GIT_TOOL_NAMES.status,
      capability: "repo.read",
      input: StatusInputSchema,
      run: status,
    }),
    defineTool({
      name: GIT_TOOL_NAMES.diff,
      capability: "repo.read",
      input: DiffInputSchema,
      recordPath: (input) => {
        if (input.path === undefined) {
          return null;
        }
        const parsed = parseRepositoryPath(input.path);
        return parsed.ok ? parsed.path.text : null;
      },
      run: diff,
    }),
    defineTool({
      name: GIT_TOOL_NAMES.commit,
      capability: "git.commit",
      input: CommitInputSchema,
      recordPath: (input) => {
        const parsed = parseRepositoryPath(commitSubject(input));
        return parsed.ok ? parsed.path.text : null;
      },
      // The part of the working tree that the commit covers: the one path
      // when it covers exactly one, `.` otherwise (`MUTATING_SUBJECT_KINDS`).
      recordSubject: { kind: "path", of: (input) => commitSubject(input) },
      run: commit,
    }),
    defineTool({
      name: GIT_TOOL_NAMES.push,
      capability: "git.push",
      input: PushInputSchema,
      // A push covers whatever the commits hold, so its subject is the whole
      // repository.
      recordSubject: { kind: "path", of: () => "." },
      run: push,
    }),
  ]);
}

/**
 * What a commit's action covers, for the record before it
 * (`MUTATING_SUBJECT_KINDS`): the one path when the commit names exactly
 * one, and `.` for the whole repository otherwise, so that two tools never
 * choose differently. The dispatcher holds the value to the lexical path
 * rules before anything is recorded.
 */
function commitSubject(input: CommitInput): string {
  const paths = input.paths;
  return paths !== undefined && paths.length === 1 ? (paths[0] ?? ".") : ".";
}
