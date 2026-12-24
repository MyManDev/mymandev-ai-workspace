// The file list of a run's context (#34; Project Manager decision of
// 2026-11-26): what every lister answers and its bounds, and the lister that
// finds the files of the run's repository by walking its folder under the
// rules of the read tools (`read-tools.ts`). The files that Git tracks come
// from `tracked-files.ts`, which leaves the list to the walk only where
// there is no Git to ask: no usable `git`, a folder that Git cannot be
// started in, or one that is not the top level of a Git working tree
// (Project Manager decisions of 2026-12-23 and 2026-12-24). Neither needs
// a capability of its own: the context builder (`../agents/run-context.ts`)
// checks `repo.read` before it calls a lister, and holds that action until
// the lister settled or the deadline of `REPOSITORY_FILE_LIST_LIMITS`.
//
// The walk lists each folder with the `list_directory` tool itself, so every
// listing passes the same lexical rules (`repository-path.ts`) and the same
// checks on the file system: the repository's folder must still be the one
// that the link recorded, a path through a link or a junction is refused,
// and so is one on another device. On top of the tool's own rules (`.git`
// and the secret paths left out, hidden names listed since the Project
// Manager's decision of 2026-12-07), the walk never follows a link (`link`), skips
// what is neither a file nor a folder (`other`), and does not enter a folder
// named `node_modules`, `dist`, `out`, or `build`, at any depth.
//
// Both are a `RepositoryFileLister`, and the context builder checks every
// path of any lister again with the lexical rules.
import type { PlatformPath } from "node:path";
import {
  createReadTools,
  READ_TOOL_NAMES,
  type ReadToolFileSystem,
} from "./read-tools.ts";
import { MAX_REPOSITORY_PATH_LENGTH } from "./repository-path.ts";
import type {
  Tool,
  ToolRunContext,
  ToolRunOutcome,
} from "./tool-dispatcher.ts";

/**
 * The bounds of the file list (`maxFiles` by the Project Manager's decision
 * of 2026-11-26; the others defaults until the Project Manager decides, #450):
 *
 * - `maxFiles`: at most this many files are listed; a repository with more
 *   is answered with the first ones and `truncated: true`.
 * - `maxFolders`: the walk lists at most this many folders, the
 *   repository's folder included, so that a tree of many folders with few
 *   files ends too; a folder left out for it sets `truncated: true`. No
 *   lister answers a greater count of folders.
 * - `maxDepth`: the walk does not enter a folder deeper than this many
 *   levels below the repository's folder, and sets `truncated: true`. Each
 *   listing checks every folder from the repository's folder down again, so
 *   a deep chain of folders costs the square of its depth. Git's index
 *   costs nothing for its depth, so the files that Git tracks have no such
 *   bound.
 * - `deadlineMs`: the repository part of a run's context, the folder's
 *   resolution and its list, ends after this long (`../agents/run-context.ts`
 *   aborts the lister): the walk answers the files found so far and
 *   `truncated: true` once the repository's folder was listed, and the
 *   repository is left out before that, or before Git answered.
 */
export const REPOSITORY_FILE_LIST_LIMITS = Object.freeze({
  maxFiles: 1_000,
  maxFolders: 1_000,
  maxDepth: 32,
  deadlineMs: 10_000,
});

/**
 * The folder names whose files no lister answers, at any depth, in exactly
 * this case (Project Manager decision of 2026-11-26): the walk never enters
 * them, and a file that Git tracks in one is left out (default until the
 * Project Manager decides, #450). A file of such a name is listed.
 */
export const SKIPPED_FOLDER_NAMES: ReadonlySet<string> = Object.freeze(
  new Set(["node_modules", "dist", "out", "build"]),
);

/**
 * What a lister answers.
 *
 * - `files`: paths relative to the repository's top-level folder, in POSIX
 *   form, each once, sorted by UTF-16 code unit; never a folder, a link, or
 *   an absolute path.
 * - `folders`: the number of folders whose listing was read, the
 *   repository's folder included, from 1 to `maxFolders`; the context's walk
 *   record holds it (#366). The lister of the files that Git tracks lists
 *   no folder one by one: it counts the folders that hold its files, the
 *   repository's folder included, capped at `maxFolders`, so that 1,000
 *   files in 1,000 folders below the repository's folder stay a valid
 *   answer.
 * - `truncated`: a bound of `REPOSITORY_FILE_LIST_LIMITS` cut the list, a
 *   folder held more entries than one listing reads, Git's output passed its
 *   bound, Git answered a folder of a sparse index as one entry, a path was
 *   too long to name or no UTF-8, a folder below the repository's folder
 *   could not be read, or the signal aborted after the repository's folder
 *   was listed (the list then holds the files found so far).
 * - `aborted`: the signal aborted before the repository's folder was listed,
 *   or before Git answered.
 * - `failed`: a listing was refused, the repository's folder could not be
 *   listed, or Git failed; no partial list is answered.
 *
 * A lister answers promptly once its signal aborts, also while a listing of
 * the file system has not returned.
 */
export type RepositoryFileListOutcome =
  | {
      readonly ok: true;
      readonly files: readonly string[];
      readonly folders: number;
      readonly truncated: boolean;
    }
  | { readonly ok: false; readonly reason: "aborted" | "failed" };

/**
 * Lists the files of the repository's folder that the resolution named for
 * this build, with its recorded identity and a signal: the run's, combined
 * with the deadline of `REPOSITORY_FILE_LIST_LIMITS`. Never rejects.
 */
export type RepositoryFileLister = (
  context: ToolRunContext,
) => Promise<RepositoryFileListOutcome>;

const ABORTED: RepositoryFileListOutcome = Object.freeze({
  ok: false,
  reason: "aborted",
});
const FAILED: RepositoryFileListOutcome = Object.freeze({
  ok: false,
  reason: "failed",
});

interface ListedEntry {
  readonly name: string;
  readonly kind: string;
}

interface Listing {
  readonly entries: readonly ListedEntry[];
  readonly truncated: boolean;
}

/** The entries and the truncation of a listing, or null for another shape. */
function listingOf(result: unknown): Listing | null {
  if (typeof result !== "object" || result === null) {
    return null;
  }
  const { entries, truncated } = result as {
    entries?: unknown;
    truncated?: unknown;
  };
  if (!Array.isArray(entries) || typeof truncated !== "boolean") {
    return null;
  }
  for (const entry of entries as unknown[]) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof (entry as { name?: unknown }).name !== "string" ||
      typeof (entry as { kind?: unknown }).kind !== "string"
    ) {
      return null;
    }
  }
  return { entries: entries as ListedEntry[], truncated };
}

/**
 * Whether a refused listing of a folder below the repository's folder skips
 * that folder rather than failing the list: it is gone or no longer a
 * folder since its parent was listed, or it lies on another device (a
 * mount, which the read tools refuse as well).
 */
function skipsFolder(outcome: Extract<ToolRunOutcome, { ok: false }>): boolean {
  return (
    outcome.code === "not_found" ||
    outcome.code === "not_a_directory" ||
    (outcome.code === "path_refused" && outcome.reason === "other_device")
  );
}

export const STOPPED: unique symbol = Symbol("stopped");

/**
 * What `work` gives, or `STOPPED` once the signal aborts, whichever comes
 * first, so that a listing that does not return (a stalled network share)
 * never holds a lister after an abort. A rejection rejects.
 */
export function untilStopped<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T | typeof STOPPED> {
  if (signal.aborted) {
    return Promise.resolve(STOPPED);
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve(STOPPED);
    signal.addEventListener("abort", onAbort, { once: true });
    void work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error as Error);
      },
    );
  });
}

/** A lister's answer with a list, its files sorted by UTF-16 code unit. */
export function sortedList(
  files: readonly string[],
  folders: number,
  truncated: boolean,
): RepositoryFileListOutcome {
  return Object.freeze({
    ok: true,
    files: Object.freeze(
      [...files].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    ),
    folders,
    truncated,
  });
}

export interface RepositoryWalkOptions {
  readonly files: ReadToolFileSystem;
  /** The system's path functions, `node:path` by default. */
  readonly pathApi?: PlatformPath;
}

/**
 * The lister that walks the repository's folder breadth-first, each folder's
 * entries in the order of `list_directory` (sorted by name), so that a cut
 * keeps the files nearest the top. The kept paths are then sorted.
 */
export function createRepositoryWalkLister(
  options: RepositoryWalkOptions,
): RepositoryFileLister {
  const tools = createReadTools(
    options.pathApi === undefined
      ? { files: options.files }
      : { files: options.files, pathApi: options.pathApi },
  );
  const list = tools.find(
    (tool) => tool.name === READ_TOOL_NAMES.listDirectory,
  ) as Tool;
  const { maxFiles, maxFolders, maxDepth } = REPOSITORY_FILE_LIST_LIMITS;

  async function walk(
    context: ToolRunContext,
  ): Promise<RepositoryFileListOutcome> {
    const { signal } = context;
    const files: string[] = [];
    let truncated = false;
    // The folders whose listing was read; the repository's folder first.
    let listed = 0;
    // After an abort: the files found so far, once the repository's folder
    // was listed.
    const stopped = () =>
      listed > 0 ? sortedList(files, listed, true) : ABORTED;
    // The folders to list, the repository's folder first, each with its
    // depth below it; `next` is the first one not listed yet. At most
    // `maxFolders` are ever held.
    const folders: { readonly path: string; readonly depth: number }[] = [
      { path: ".", depth: 0 },
    ];
    let next = 0;
    walking: while (next < folders.length) {
      if (signal.aborted) {
        return stopped();
      }
      const { path: folder, depth } = folders[next] as {
        path: string;
        depth: number;
      };
      next += 1;
      const parsed = list.parse({ path: folder });
      if (!parsed.ok) {
        return FAILED;
      }
      let outcome: ToolRunOutcome | typeof STOPPED;
      try {
        outcome = await untilStopped(parsed.run(context), signal);
      } catch {
        return FAILED;
      }
      if (outcome === STOPPED || signal.aborted) {
        return stopped();
      }
      if (!outcome.ok) {
        if (outcome.code === "aborted") {
          return stopped();
        }
        if (folder !== ".") {
          if (skipsFolder(outcome)) {
            continue;
          }
          // A folder that cannot be read (for example without permission),
          // or that kept changing (`unsettled`), is left out; a swap stays
          // fatal.
          if (
            outcome.code === "read_failed" ||
            (outcome.code === "path_refused" && outcome.reason === "unsettled")
          ) {
            truncated = true;
            continue;
          }
        }
        return FAILED;
      }
      const listing = listingOf(outcome.result);
      if (listing === null) {
        return FAILED;
      }
      listed += 1;
      if (listing.truncated) {
        truncated = true;
      }
      for (const entry of listing.entries) {
        const child = folder === "." ? entry.name : `${folder}/${entry.name}`;
        // A path that the read tools could not name again is left out.
        if (child.length > MAX_REPOSITORY_PATH_LENGTH) {
          truncated = true;
          continue;
        }
        if (entry.kind === "file") {
          if (files.length >= maxFiles) {
            truncated = true;
            break walking;
          }
          files.push(child);
        } else if (
          entry.kind === "directory" &&
          !SKIPPED_FOLDER_NAMES.has(entry.name)
        ) {
          if (depth + 1 > maxDepth || folders.length >= maxFolders) {
            truncated = true;
          } else {
            folders.push({ path: child, depth: depth + 1 });
          }
        }
        // A link and anything else is never followed or listed.
      }
    }
    return sortedList(files, listed, truncated);
  }

  return (context: ToolRunContext) => walk(context).catch(() => FAILED);
}
