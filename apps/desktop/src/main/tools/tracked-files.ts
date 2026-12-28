// The file list of a run's context from Git's index (#34, #36; Project
// Manager decisions of 2026-11-26 and 2026-12-23): the files of the run's
// repository that Git tracks, as `git ls-files` names them. It is the
// `RepositoryFileLister` of the context builder (`../agents/run-context.ts`),
// which checks `repo.read` before it calls a lister and checks every path of
// its answer again with the lexical rules.
//
// How Git is run, as for the Git tools (`git-tools.ts`):
//
// - With the desktop's runner of every command but the push
//   (`createSystemGitRunner`): `git` by its full path from a folder of
//   `PATH` that is not on a network share on Windows, never through a shell,
//   with the minimal environment of `buildGitEnvironment` and no transport.
// - In the repository's own folder only, checked right before
//   (`resolveGitFolder`): the folder has the identity that the
//   resolution answered, and Git finds the top level of its working tree there. The
//   identity is checked again after the command, so that the names of a
//   folder put in its place are not answered. As for the Git tools, that
//   holds the folder and not its `.git`: a process of the same user that
//   replaces `.git` for just that moment can have other names answered.
// - Without a program of the repository's configuration. `ls-files` would
//   run the file system monitor that `core.fsmonitor` names, as every
//   command that reads the index does: the options in front of every command
//   (`GIT_GLOBAL_ARGS`) turn it off. A filter driver has no part in it,
//   because `--cached --stage` compares no file with the index. A submodule
//   is not entered.
// - With a sparse index left as it is. It holds a folder outside a sparse
//   checkout as one entry. Git would read the trees of such folders to name
//   their files, and write tree objects of its own; `--sparse` takes the
//   entry as it is. A Git that does not know the option is asked without it.
//   Git can still write such objects, which nothing refers to, when it does
//   not know the option, and when `index.sparse` and the index on the disk
//   disagree, as it does for every other command that reads the index, such
//   as the `git status` of the repository inspection.
//
// What is listed: the entries of the index that are regular files. A
// symbolic link and a submodule are entries of their own mode and are left
// out, as the walk (`repository-files.ts`) lists no link. The rules of the
// walk hold for each path: a path with a segment that `segmentRefusal`
// refuses (`.git`, a secret name, a name that no tool could name again) or
// with a folder of `SKIPPED_FOLDER_NAMES` is left out.
//
// The index says what Git tracks, not what is on the disk: a file that Git
// does not track yet is not listed, and a tracked file that is gone from the
// working tree is listed until its deletion is staged. The files of a folder
// that Git answers as one entry of a sparse index are not in the working tree
// either; they are not listed, and the list says `truncated: true`.
//
// Where there is no Git to ask, the walk answers instead (Project Manager
// decisions of 2026-12-23 and 2026-12-24): when no usable `git` is found,
// when Git cannot be started in the folder, as on Windows in one whose path
// has 259 characters or more, and when the folder is not the top level of a
// Git working tree. Every other failure fails the list, as a refused listing
// of the walk does.
import type { GitLimits, GitOutcome, GitRunner } from "../git-process.ts";
import {
  outcomeFailure,
  resolveGitFolder,
  type GitToolFileSystem,
} from "./git-tools.ts";
import { resolveRepositoryRoot } from "./read-tools.ts";
import {
  REPOSITORY_FILE_LIST_LIMITS,
  type RepositoryFileLister,
  type RepositoryFileListOutcome,
  SKIPPED_FOLDER_NAMES,
  sortedList,
  STOPPED,
  untilStopped,
} from "./repository-files.ts";
import {
  MAX_REPOSITORY_PATH_LENGTH,
  segmentRefusal,
} from "./repository-path.ts";
import type { ToolRunContext, ToolRunOutcome } from "./tool-dispatcher.ts";

/**
 * The command: every entry of the index with its mode, a sparse index left
 * as it is, and the paths as they are, each ended by NUL. It takes no path
 * from anyone.
 */
export const TRACKED_FILES_ARGS = Object.freeze([
  "ls-files",
  "--cached",
  "--stage",
  "--sparse",
  "-z",
]);

/** The command for a Git that does not know `--sparse`. */
export const TRACKED_FILES_ARGS_BEFORE_SPARSE: readonly string[] =
  Object.freeze(TRACKED_FILES_ARGS.filter((arg) => arg !== "--sparse"));

/** The exit code of a Git that does not know an option. */
const USAGE_ERROR = 129;

/**
 * What the command may take (defaults until the Project Manager decides, #450).
 * The time is that of the whole repository part of a context, whose deadline
 * aborts the command through the signal in any case. An index with more
 * output is cut at the bound: the entries that were read are used, and the
 * list says `truncated: true`. The bound also holds the time that
 * `trackedFileList` takes, up to about two seconds on a slow computer: nothing
 * else of the main process runs meanwhile, the deadline's timer included.
 */
export const TRACKED_FILES_GIT_LIMITS: GitLimits = Object.freeze({
  timeoutMs: REPOSITORY_FILE_LIST_LIMITS.deadlineMs,
  maxBytes: 16 * 1024 * 1024,
});

const ABORTED: RepositoryFileListOutcome = Object.freeze({
  ok: false,
  reason: "aborted",
});
const FAILED: RepositoryFileListOutcome = Object.freeze({
  ok: false,
  reason: "failed",
});

/** Git cannot be asked: the walk answers. */
const NO_REPOSITORY: unique symbol = Symbol("no repository");

/** An entry of `ls-files --stage -z`, up to its path: mode, object, stage. */
const ENTRY = /^([0-7]{6}) (?:[0-9a-f]{40}|[0-9a-f]{64}) [0-3]\t/;
/** The modes of a regular file, 100644 and 100755. */
const REGULAR_FILE = "100";
/** The mode of a folder that a sparse index holds as one entry. */
const SPARSE_FOLDER = "040000";
/** What a byte that is no UTF-8 becomes when Git's output is decoded. */
const REPLACEMENT_CHARACTER = String.fromCodePoint(0xfffd);

/**
 * Whether the rules of the walk leave a path out, by its segments alone.
 * `folders` keeps the answers for the names of folders, which repeat.
 */
function leftOut(
  segments: readonly string[],
  folders: Map<string, boolean>,
): boolean {
  for (const [index, segment] of segments.entries()) {
    if (index === segments.length - 1) {
      return segmentRefusal(segment) !== null;
    }
    let refused = folders.get(segment);
    if (refused === undefined) {
      refused =
        SKIPPED_FOLDER_NAMES.has(segment) || segmentRefusal(segment) !== null;
      folders.set(segment, refused);
    }
    if (refused) {
      return true;
    }
  }
  return false;
}

/** The order in which the walk finds files of one depth: by their names. */
function bySegments(a: readonly string[], b: readonly string[]): number {
  for (const [index, left] of a.entries()) {
    const right = b[index] as string;
    if (left !== right) {
      return left < right ? -1 : 1;
    }
  }
  return 0;
}

/**
 * The number of folders that hold the files, at any depth above them, the
 * repository's folder included, at most `maxFolders`.
 */
function folderCount(files: readonly string[]): number {
  const folders = new Set<string>([""]);
  for (const path of files) {
    let end = path.lastIndexOf("/");
    while (end > 0) {
      const folder = path.slice(0, end);
      if (folders.has(folder)) {
        break;
      }
      folders.add(folder);
      end = path.lastIndexOf("/", end - 1);
    }
  }
  return Math.min(folders.size, REPOSITORY_FILE_LIST_LIMITS.maxFolders);
}

/**
 * The list of the output of `TRACKED_FILES_ARGS`. `cut` says that the output
 * ended at the bound of `TRACKED_FILES_GIT_LIMITS`, perhaps inside an entry,
 * which is then left out. An output of another form fails the list.
 */
export function trackedFileList(
  stdout: string,
  cut: boolean,
): RepositoryFileListOutcome {
  const complete = stdout.lastIndexOf("\0") + 1;
  if (!cut && complete !== stdout.length) {
    return FAILED;
  }
  let truncated = cut;
  // The paths of the regular files by their depth, in the order of the index.
  const byDepth = new Map<number, string[][]>();
  let last: string | null = null;
  for (let start = 0; start < complete;) {
    const end = stdout.indexOf("\0", start);
    const entry = stdout.slice(start, end);
    start = end + 1;
    const match = ENTRY.exec(entry);
    if (match === null) {
      return FAILED;
    }
    const mode = match[1] as string;
    const path = entry.slice(match[0].length);
    if (mode === SPARSE_FOLDER) {
      truncated = true;
    }
    // A path in conflict has up to three entries, one after the other.
    if (!mode.startsWith(REGULAR_FILE) || path === last) {
      continue;
    }
    last = path;
    const segments = path.split("/");
    const paths = byDepth.get(segments.length);
    if (paths === undefined) {
      byDepth.set(segments.length, [segments]);
    } else {
      paths.push(segments);
    }
  }
  // In the order of the walk, the files nearest the top first, and only
  // until the list is full: an index can hold far more than a list, and the
  // rules of a path cost more than its entry.
  const { maxFiles } = REPOSITORY_FILE_LIST_LIMITS;
  const folders = new Map<string, boolean>();
  const kept: string[] = [];
  listing: for (const depth of [...byDepth.keys()].sort((a, b) => a - b)) {
    for (const segments of (byDepth.get(depth) ?? []).sort(bySegments)) {
      if (leftOut(segments, folders)) {
        continue;
      }
      const path = segments.join("/");
      // A path that no tool could name again is left out: one that is too
      // long, and one that is no UTF-8.
      if (
        path.length > MAX_REPOSITORY_PATH_LENGTH ||
        path.includes(REPLACEMENT_CHARACTER)
      ) {
        truncated = true;
        continue;
      }
      if (kept.length === maxFiles) {
        truncated = true;
        break listing;
      }
      kept.push(path);
    }
  }
  return sortedList(kept, folderCount(kept), truncated);
}

/**
 * Whether a failure says that there is no Git repository to ask: no usable
 * `git` was found, or the folder is not the top level of a working tree.
 */
function noRepository(
  failure: Extract<ToolRunOutcome, { ok: false }>,
): boolean {
  return (
    failure.code === "git_failed" &&
    (failure.reason === "git_unavailable" ||
      failure.reason === "not_a_repository")
  );
}

/**
 * Whether Git could not be started in the folder. The runner answers the
 * same when it could not read the output to its end, and when a signal from
 * outside ended Git (macOS, Linux).
 */
function notStarted(outcome: GitOutcome | undefined): boolean {
  return outcome?.ok === false && outcome.failure === "spawn";
}

export interface TrackedFilesOptions {
  /** The runner of every Git command but the push (`createSystemGitRunner`). */
  readonly runner: GitRunner;
  /** Reads the repository's folder, to hold it to its recorded identity. */
  readonly files: GitToolFileSystem;
  /** The lister where Git cannot be asked: the walk. */
  readonly fallback: RepositoryFileLister;
}

/**
 * The lister that asks Git for the files it tracks. An abort before Git
 * answered gives no list (`aborted`), since nothing was read until then.
 */
export function createTrackedFilesLister(
  options: TrackedFilesOptions,
): RepositoryFileLister {
  const { runner, files, fallback } = options;

  async function tracked(
    context: ToolRunContext,
  ): Promise<RepositoryFileListOutcome | typeof NO_REPOSITORY> {
    // The codes of the Git tools do not tell a start that failed from other
    // failures of a command, so the runner's last answer is kept beside them.
    const last: { outcome?: GitOutcome } = {};
    const asked: GitRunner = {
      run: async (...command) => (last.outcome = await runner.run(...command)),
    };
    const folder = await resolveGitFolder(asked, files, context);
    if (!("root" in folder)) {
      return notStarted(last.outcome) || noRepository(folder)
        ? NO_REPOSITORY
        : FAILED;
    }
    const list = (args: readonly string[]) =>
      asked.run(folder.root, args, TRACKED_FILES_GIT_LIMITS, context.signal);
    let listed = await list(TRACKED_FILES_ARGS);
    if (
      !listed.ok &&
      listed.failure === "exit" &&
      listed.exitCode === USAGE_ERROR
    ) {
      listed = await list(TRACKED_FILES_ARGS_BEFORE_SPARSE);
    }
    const cut = !listed.ok && listed.failure === "too-large";
    if (!listed.ok && !cut) {
      return notStarted(listed) || noRepository(outcomeFailure(listed))
        ? NO_REPOSITORY
        : FAILED;
    }
    const after = await resolveRepositoryRoot(files, context);
    if (!("root" in after) || after.root !== folder.root) {
      return FAILED;
    }
    return trackedFileList(listed.stdout, cut);
  }

  return async (context) => {
    if (context.signal.aborted) {
      return ABORTED;
    }
    try {
      const outcome = await untilStopped(tracked(context), context.signal);
      if (outcome === STOPPED) {
        return ABORTED;
      }
      return outcome === NO_REPOSITORY ? await fallback(context) : outcome;
    } catch {
      return FAILED;
    }
  };
}
