// The write tools of an agent's run (#36, second slice; Project Manager
// decision of 2026-11-25: read tools first, then write and Git, then the
// shell). Four tools, each needing exactly `repo.write` on the run's
// repository, which the dispatcher (`tool-dispatcher.ts`) checks before the
// tool runs; no capability is inferred from another, and `repo.write` never
// stands in for `terminal.execute`:
//
// - `write_file` (`{ path, content }`): creates or replaces one text file.
// - `create_directory` (`{ path }`): creates one folder, whose parent exists.
// - `delete_path` (`{ path }`): deletes one file or one empty folder.
// - `move_path` (`{ from, to }`): moves one file or folder inside the
//   repository, without overwriting anything.
//
// Every write is recorded on the device before it happens (Project Manager
// decision of 2026-12-07): each tool declares `recordSubject` with the kind
// `path` (`pathSubject` below, the one place that names it), which the
// registry requires of a tool of a mutating capability, so the dispatcher
// writes and flushes a `tool_action_started` record before the tool runs and
// refuses the call when that record cannot be written. The action then runs
// only once its record is durable. The dispatcher holds a `path` subject to
// the lexical path rules itself, so the subject is the path as the call
// named it, and the tool parses that path again for its own work.
//
// Path safety, in this order, for every path of every call:
//
//  1. The lexical rules of `repository-path.ts`: relative, POSIX form, no
//     `..`, no `.git`, no secret path, no device name, no stream. A hidden
//     name is allowed (Project Manager decision of 2026-12-07), so
//     `.gitignore` is written.
//  2. The write deny list (`write-deny-list.ts`, Project Manager decision of
//     2026-12-08): the paths that can run code, which stay readable but are
//     never written (`path_denied`). The repository's top-level folder
//     itself is refused with it: no write names the folder itself.
//  3. The repository's folder, as the resolution named it, and its real path
//     must each be a folder, not a link, with the identity (device and file
//     number) that the link recorded (`changed`).
//  4. Every folder from the repository's real folder down to the path's
//     parent is read with `lstat` and recorded with its change time: each
//     must be a folder, not a link (`changed`), on the repository's device
//     (`other_device`). A missing folder on the way is `not_found`: no tool
//     creates a folder that the call did not name.
//  5. The parent folder is canonicalised (`realpath`), because a file that
//     does not exist yet has no real path of its own. The real path must lie
//     inside the repository's real folder (`outside`), and the lexical name
//     rules and the deny list run again over the segments of that real path
//     together with the leaf's name: otherwise a Windows 8.3 short name such
//     as `GIT~1/hooks/pre-commit` would be a writable `.git`. The real path
//     must also be exactly the path under the folder (`alias`), as it must
//     for a read. The leaf is then created, deleted, or moved relative to
//     that resolved parent, never through the name that the call wrote.
//  6. What is already at the leaf, when something is, must be a regular file
//     or a folder on the repository's device, with one hard link
//     (`hard_link`), and its own real path must be itself (`alias`), so a
//     path that names an existing entry by another spelling is refused. A
//     link at the leaf is refused (`alias`): no tool follows, creates,
//     replaces, or deletes a link.
//  7. The change times of the recorded folders must be settled, as they must
//     for a read (`READ_TOOL_SETTLING` of `read-tools.ts`): otherwise the
//     call waits and starts again, and after three attempts it is refused
//     (`unsettled`). A call starts again only before its action has run: a
//     write is never made twice.
//  8. Right before the action, every recorded folder is read again and must
//     still be the same folder, not a link (`changed`).
//  9. Right after the action, every recorded folder must still be the same
//     folder, and the change time of every folder that the action did not
//     touch must be unchanged (`changed`); the folder that the action wrote
//     in has a new change time of its own, from the action. What the action
//     put at the leaf must be what the action made: `write_file` compares
//     the identity of the file it created with the `lstat` of the leaf, so
//     the path names that very file; `create_directory` and `move_path`
//     check the leaf the same way, and `delete_path` checks that nothing is
//     at the leaf.
//
// A write is atomic: `write_file` creates a temporary file in the leaf's own
// folder, writes the content, flushes it to disk, closes it, and renames it
// over the leaf, so a reader of the file sees either the whole old content
// or the whole new content, never a half-written file. The temporary file is
// created with `O_CREAT | O_EXCL | O_WRONLY`, and `O_NOFOLLOW` where the
// system has it, so it is never an existing entry and never a link, and it
// is removed again when anything fails before the rename. Its own name is
// checked against the name rules and the deny list, as a tool's path is.
//
// What the checks of #369 give and what they do not holds here as it does
// for a read (README, "TOCTOU"): on Windows, and possibly on macOS, a
// process of the same user can set a folder's change time back and so pass
// the change-time checks, and the folders above the repository's folder are
// not checked by change time. Such a process can write the user's files
// itself, so a write tool gives it nothing new (Project Manager decisions of
// 2026-11-26, evening, and of 2026-11-27).
//
// An answer never holds an absolute path and never holds a file's content:
// it names the path that the call named, and what happened to it.
import { randomBytes } from "node:crypto";
import fs, { constants as fsConstants } from "node:fs";
import path, { type PlatformPath } from "node:path";
import * as z from "zod";
import { relativeInside } from "../repository-watcher.ts";
import {
  type CheckedFolder,
  createSystemReadToolFileSystem,
  errorCode,
  folderRefusal,
  foldersInPlace,
  isMissing,
  READ_TOOL_SETTLING,
  type ReadToolFileSystem,
  recordedIdentity,
  sameEntry,
  settledAt,
  sleepUnlessAborted,
  statOf,
  type ToolFileStat,
  type Unsettled,
} from "./read-tools.ts";
import {
  parseRepositoryPath,
  type RepositoryPath,
  type RepositoryPathRefusal,
  segmentRefusal,
} from "./repository-path.ts";
import {
  defineTool,
  type Tool,
  type ToolRunContext,
  type ToolRunOutcome,
} from "./tool-dispatcher.ts";
import { isDeniedWritePath } from "./write-deny-list.ts";

/**
 * The bounds of the write tools (defaults until the Project Manager
 * decides):
 *
 * - `maxContentBytes`: the longest content that `write_file` writes, in
 *   bytes of UTF-8, and so the largest file that it leaves behind; a longer
 *   content is refused (`content_too_large`) and nothing is written. It is
 *   smaller than the dispatcher's `MAX_TOOL_INPUT_BYTES` (64 KiB of the
 *   call's whole input as JSON text), which bounds the input of every tool:
 *   JSON escaping makes the text of a content longer than the content
 *   itself, and the path and the field names come on top, so a content that
 *   fits this bound still fits an input that the dispatcher takes. A file
 *   that is being replaced may be larger: its size is not bounded, because
 *   nothing of it is read.
 * - `tempPrefix`: the name of the temporary file that an atomic write
 *   creates in the leaf's own folder, before its random part and `.tmp`. It
 *   is a hidden name, which the name rules allow, and it is on no deny list.
 */
export const WRITE_TOOL_LIMITS = Object.freeze({
  maxContentBytes: 32 * 1024,
  tempPrefix: ".mymandev-write-",
});

/** The names of the write tools (defaults until the Project Manager decides). */
export const WRITE_TOOL_NAMES = Object.freeze({
  writeFile: "write_file",
  createDirectory: "create_directory",
  deletePath: "delete_path",
  movePath: "move_path",
} as const);

/** A file that a write tool created, open to write only. */
export interface ToolWriteHandle {
  /** `fstat` of the open file. */
  stat(): Promise<ToolFileStat>;
  /** Writes `bytes` at the current position; the count of bytes written. */
  write(bytes: Uint8Array): Promise<number>;
  /** Flushes the file's content to disk (`fsync`). */
  sync(): Promise<void>;
  close(): Promise<void>;
}

/**
 * The file system of the write tools, the read tools' own with the five
 * calls that change something; `createSystemWriteToolFileSystem`. None of
 * them follows a link at the last name, and none creates a folder that was
 * not named.
 */
export interface WriteToolFileSystem extends ReadToolFileSystem {
  /**
   * Creates a file and opens it to write only: it must not exist
   * (`O_CREAT | O_EXCL`), and it is never a link (`O_NOFOLLOW` where the
   * system has it).
   */
  create(target: string): Promise<ToolWriteHandle>;
  /** Creates one folder; its parent must exist, and nothing may be there. */
  mkdir(target: string): Promise<void>;
  /** Renames an entry, without following a link at either last name. */
  rename(from: string, to: string): Promise<void>;
  /** Removes one file, or one link as itself. */
  unlink(target: string): Promise<void>;
  /** Removes one empty folder. */
  rmdir(target: string): Promise<void>;
}

type Failure = Extract<ToolRunOutcome, { ok: false }>;

function failed(
  code: Failure["code"],
  reason?: RepositoryPathRefusal,
): Failure {
  return Object.freeze(
    reason === undefined ? { ok: false, code } : { ok: false, code, reason },
  );
}

const ABORTED = failed("aborted");
const CHANGED = failed("path_refused", "changed");

/** The repository's folder as a write resolved it. */
interface Root {
  /** The real path of the repository's top-level folder. */
  readonly root: string;
  readonly stat: ToolFileStat;
  /** The device that the link recorded for the folder. */
  readonly dev: bigint;
}

/** A path that a write may act on, resolved under the repository's folder. */
interface WriteTarget {
  /** The path as the call named it, for the answer. */
  readonly text: string;
  /** The real path of the leaf's folder: everything above the leaf exists. */
  readonly parent: string;
  /** The leaf under the resolved folder; it may not exist yet. */
  readonly leaf: string;
  /** The leaf's name, as the call named it. */
  readonly name: string;
  /** The folders from the repository's real folder down to `parent`. */
  readonly folders: readonly CheckedFolder[];
  /** The `lstat` of the leaf, or null when nothing is there. */
  readonly existing: ToolFileStat | null;
}

function isTarget(value: WriteTarget | Failure): value is WriteTarget {
  return "leaf" in value;
}

function isRoot(value: Root | Failure): value is Root {
  return "root" in value;
}

/**
 * The repository's folder, as the read tools check it: the folder that the
 * resolution named, and its real path, must each be a folder, not a link,
 * with the identity that the link recorded.
 */
async function resolveRoot(
  files: WriteToolFileSystem,
  context: ToolRunContext,
): Promise<Root | Failure> {
  const recorded = recordedIdentity(context.folderIdentity);
  if (recorded === null) {
    return CHANGED;
  }
  const isRecorded = (stat: ToolFileStat) =>
    stat.kind === "directory" &&
    stat.dev === recorded.dev &&
    stat.ino === recorded.ino;
  let root: string;
  let stat: ToolFileStat;
  try {
    if (!isRecorded(await files.lstat(context.folder))) {
      return CHANGED;
    }
    root = await files.realpath(context.folder);
    stat = await files.lstat(root);
  } catch {
    return failed("read_failed");
  }
  return isRecorded(stat) ? { root, stat, dev: recorded.dev } : CHANGED;
}

/**
 * The segments of `real` under `root`, or null when it does not lie under
 * it. The repository's folder itself has no segment.
 */
function realSegments(
  root: string,
  real: string,
  pathApi: PlatformPath,
): readonly string[] | null {
  if (real === root) {
    return [];
  }
  const relative = relativeInside(root, real, pathApi);
  if (relative === undefined) {
    return null;
  }
  const separator = pathApi.sep === "\\" ? /[\\/]/u : /\//u;
  return relative.split(separator).filter((part) => part !== "");
}

/**
 * Whether these segments may be written: the lexical name rules over the
 * segments of a real path, and the deny list over the whole path. The write
 * tools run this over the segments that the call named (where the lexical
 * rules already passed) and again over the real path's segments, so that
 * another spelling of a refused name does not pass.
 */
function writableSegments(segments: readonly string[]): Failure | null {
  for (const segment of segments) {
    const reason = segmentRefusal(segment);
    if (reason !== null) {
      return failed("path_refused", reason);
    }
  }
  return isDeniedWritePath(segments) ? failed("path_denied") : null;
}

/**
 * Resolves one path of a write under the repository's folder, by the steps 1
 * to 6 of the rules at the top of this module. It reads the file system but
 * changes nothing.
 */
async function resolveTarget(
  files: WriteToolFileSystem,
  pathApi: PlatformPath,
  root: Root,
  target: RepositoryPath,
): Promise<WriteTarget | Failure> {
  // The repository's folder itself is never written, deleted, or moved.
  if (target.segments.length === 0) {
    return failed("path_denied");
  }
  const denied = writableSegments(target.segments);
  if (denied !== null) {
    return denied;
  }
  const name = target.segments[target.segments.length - 1] as string;
  const folders: CheckedFolder[] = [{ path: root.root, stat: root.stat }];
  let lexical = root.root;
  for (const segment of target.segments.slice(0, -1)) {
    lexical = pathApi.join(lexical, segment);
    let stat: ToolFileStat;
    try {
      stat = await files.lstat(lexical);
    } catch (error) {
      // No tool creates a folder that the call did not name.
      return failed(isMissing(error) ? "not_found" : "read_failed");
    }
    const refusal = folderRefusal(stat, root.dev);
    if (refusal !== null) {
      return refusal;
    }
    folders.push({ path: lexical, stat });
  }

  // The leaf's folder is canonicalised, and the name rules and the deny list
  // run again over the segments of that real path with the leaf's name: a
  // file that does not exist yet has no real path of its own, so this is
  // what refuses `GIT~1/hooks/pre-commit`.
  let parent: string;
  try {
    parent = await files.realpath(lexical);
  } catch (error) {
    return failed(isMissing(error) ? "not_found" : "read_failed");
  }
  const real = realSegments(root.root, parent, pathApi);
  if (real === null) {
    return failed("path_refused", "outside");
  }
  const refused = writableSegments([...real, name]);
  if (refused !== null) {
    return refused;
  }
  if (parent !== lexical) {
    return failed("path_refused", "alias");
  }

  const leaf = pathApi.join(parent, name);
  let existing: ToolFileStat | null;
  try {
    existing = await files.lstat(leaf);
  } catch (error) {
    if (!isMissing(error)) {
      return failed("read_failed");
    }
    existing = null;
  }
  if (existing !== null) {
    // No tool follows, replaces, or deletes a link, and a hard-linked file
    // has another name that may lie outside the repository.
    if (existing.kind === "link") {
      return failed("path_refused", "alias");
    }
    if (existing.dev !== root.dev) {
      return failed("path_refused", "other_device");
    }
    if (existing.kind === "file" && existing.nlink !== 1n) {
      return failed("path_refused", "hard_link");
    }
    try {
      if ((await files.realpath(leaf)) !== leaf) {
        // An entry of the same name in another case, or by a short name.
        return failed("path_refused", "alias");
      }
    } catch {
      return CHANGED;
    }
  }
  return {
    text: target.text,
    parent,
    leaf,
    name,
    folders,
    existing,
  };
}

/**
 * Whether every recorded folder is still the same folder, not a link, read
 * right before the action; its change time is not read, because the change
 * times were settled just before.
 */
async function foldersHold(
  files: WriteToolFileSystem,
  folders: readonly CheckedFolder[],
): Promise<boolean> {
  try {
    return (await foldersInPlace(files, folders, false)) === "same";
  } catch {
    return false;
  }
}

/**
 * Whether every recorded folder is still the same folder, not a link, after
 * the action, and the change time of every folder that the action did not
 * touch is unchanged. The folders in `touched` are the folders that the
 * action wrote in: their change times moved because of the action itself.
 *
 * A folder of the path whose change time moved for another reason answers
 * `changed` although the action already happened, because after the action
 * nothing can be started again: the action's own record is on the device,
 * and the agent reads the path again to see what is there (default until the
 * Project Manager decides).
 */
async function foldersUnchanged(
  files: WriteToolFileSystem,
  folders: readonly CheckedFolder[],
  touched: readonly string[],
): Promise<boolean> {
  try {
    for (const folder of folders) {
      const stat = await files.lstat(folder.path);
      if (!sameEntry(stat, folder.stat)) {
        return false;
      }
      if (!touched.includes(folder.path) && stat.ctime !== folder.stat.ctime) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/** Whether the leaf's folder still resolves to itself. */
async function parentHolds(
  files: WriteToolFileSystem,
  target: WriteTarget,
): Promise<boolean> {
  try {
    return (await files.realpath(target.parent)) === target.parent;
  } catch {
    return false;
  }
}

/** The text as the bytes to write, or a refusal. */
function contentBytes(content: string): Uint8Array | Failure {
  if (!content.isWellFormed()) {
    // A lone surrogate has no UTF-8 form: writing it would write another
    // character (U+FFFD) than the call named.
    return failed("invalid_input");
  }
  const bytes = Buffer.from(content, "utf8");
  return bytes.length > WRITE_TOOL_LIMITS.maxContentBytes
    ? failed("content_too_large")
    : new Uint8Array(bytes);
}

const PathInputSchema = z.strictObject({ path: z.string() });
const WriteFileInputSchema = z.strictObject({
  path: z.string(),
  content: z.string(),
});
const MoveInputSchema = z.strictObject({ from: z.string(), to: z.string() });

export interface WriteToolOptions {
  readonly files: WriteToolFileSystem;
  /** The system's path functions, `node:path` by default. */
  readonly pathApi?: PlatformPath;
  /** The clock of the change-time checks, as the read tools take it. */
  readonly now?: () => number;
  /** Waits for settled change times; a timer by default. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /**
   * The name of the temporary file of an atomic write, without its folder;
   * a hidden name with a random part by default. A name that the name rules
   * or the deny list refuse is never used (`write_failed`).
   */
  readonly tempName?: () => string;
}

const NANOSECONDS_PER_MILLISECOND = 1_000_000n;

/**
 * The one place that declares what a write tool's action acts on, for the
 * record that the dispatcher writes before the action (`recordSubject` of
 * `defineTool`, Project Manager decision of 2026-12-07): the kind is always
 * `path`, which the registry requires of a tool of a mutating capability,
 * and the subject is the path that the call names, as the call wrote it: the
 * dispatcher holds it to the lexical path rules itself and refuses the call
 * when it does not pass. For `move_path` it is the destination, the path
 * that the move creates (default until the Project Manager decides: one
 * record holds one path, and the record format has one subject).
 */
function pathSubject<Input>(of: (input: Input) => string) {
  return Object.freeze({ kind: "path" as const, of });
}

/** The path of a call's record: the path it names when it passed the rules. */
function recordedPath(text: string): string | null {
  const parsed = parseRepositoryPath(text);
  return parsed.ok ? parsed.path.text : null;
}

/**
 * The write tools: `write_file`, `create_directory`, `delete_path`, and
 * `move_path`, each needing `repo.write`.
 */
export function createWriteTools(options: WriteToolOptions): readonly Tool[] {
  const files = options.files;
  const pathApi = options.pathApi ?? path;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? sleepUnlessAborted;
  const tempName =
    options.tempName ??
    (() =>
      `${WRITE_TOOL_LIMITS.tempPrefix}${randomBytes(8).toString("hex")}.tmp`);
  const nowNs = () => BigInt(Math.floor(now())) * NANOSECONDS_PER_MILLISECOND;

  /**
   * Runs `attempt` until it settles, at most `READ_TOOL_SETTLING.attempts`
   * times, as a read tool's call does. An attempt asks to start again only
   * before its action has run, so no write is ever made twice.
   */
  async function settled(
    context: ToolRunContext,
    attempt: (started: bigint) => Promise<ToolRunOutcome | Unsettled>,
  ): Promise<ToolRunOutcome> {
    for (let count = 1; ; count += 1) {
      if (context.signal.aborted) {
        return ABORTED;
      }
      const started = nowNs();
      const outcome = await attempt(started);
      if (!("unsettled" in outcome)) {
        return outcome;
      }
      if (context.signal.aborted) {
        return ABORTED;
      }
      if (count >= READ_TOOL_SETTLING.attempts) {
        return failed("path_refused", "unsettled");
      }
      if (outcome.waitMs > 0) {
        await sleep(outcome.waitMs, context.signal);
      }
    }
  }

  /**
   * Resolves the repository's folder and one path under it, and checks that
   * the folders of the path are settled: everything that comes before an
   * action.
   */
  async function prepare(
    context: ToolRunContext,
    text: string,
    started: bigint,
  ): Promise<
    { readonly root: Root; readonly target: WriteTarget } | Failure | Unsettled
  > {
    const parsed = parseRepositoryPath(text);
    if (!parsed.ok) {
      return failed("path_refused", parsed.reason);
    }
    const root = await resolveRoot(files, context);
    if (!isRoot(root)) {
      return root;
    }
    const target = await resolveTarget(files, pathApi, root, parsed.path);
    if (!isTarget(target)) {
      return target;
    }
    const unsettled = settledAt(
      target.folders.map((folder) => folder.stat),
      started,
    );
    if (unsettled !== null) {
      return unsettled;
    }
    return { root, target };
  }

  /**
   * Writes `bytes` to the leaf of `target`: a temporary file in the leaf's
   * own folder, flushed and closed, then renamed over the leaf. Nothing is
   * left behind when it fails before the rename.
   */
  async function writeAtomically(
    root: Root,
    target: WriteTarget,
    bytes: Uint8Array,
    context: ToolRunContext,
  ): Promise<ToolRunOutcome> {
    const name = tempName();
    // The temporary file's own name passes the rules that a tool's path
    // passes, so an atomic write can never create a denied path.
    const real = realSegments(root.root, target.parent, pathApi);
    if (real === null || writableSegments([...real, name]) !== null) {
      return failed("write_failed");
    }
    const temp = pathApi.join(target.parent, name);
    let handle: ToolWriteHandle;
    try {
      handle = await files.create(temp);
    } catch {
      return failed("write_failed");
    }
    let renamed = false;
    let closed = false;
    try {
      let created: ToolFileStat;
      try {
        created = await handle.stat();
      } catch {
        return failed("write_failed");
      }
      if (created.dev !== root.dev) {
        return failed("path_refused", "other_device");
      }
      if (created.kind !== "file" || created.nlink !== 1n) {
        return failed("write_failed");
      }
      let written = 0;
      while (written < bytes.length) {
        if (context.signal.aborted) {
          return ABORTED;
        }
        let count: number;
        try {
          count = await handle.write(bytes.subarray(written));
        } catch {
          return failed("write_failed");
        }
        if (
          !Number.isSafeInteger(count) ||
          count <= 0 ||
          count > bytes.length - written
        ) {
          return failed("write_failed");
        }
        written += count;
      }
      try {
        await handle.sync();
        await handle.close();
        closed = true;
      } catch {
        return failed("write_failed");
      }
      if (context.signal.aborted) {
        return ABORTED;
      }

      // The folders of the path, and the leaf, are checked once more right
      // before the rename: the leaf's own folder has a new change time from
      // the temporary file, so only its identity is checked.
      if (
        !(await parentHolds(files, target)) ||
        !(await foldersUnchanged(files, target.folders, [target.parent]))
      ) {
        return CHANGED;
      }
      const destination = await destinationOfWrite(root, target);
      if (destination !== null) {
        return destination;
      }
      try {
        await files.rename(temp, target.leaf);
      } catch {
        return failed("write_failed");
      }
      renamed = true;

      // The leaf must now be the very file that was created, and the folders
      // must still hold.
      let placed: ToolFileStat;
      try {
        placed = await files.lstat(target.leaf);
      } catch {
        return CHANGED;
      }
      if (!sameEntry(placed, created) || placed.nlink !== 1n) {
        return CHANGED;
      }
      if (
        !(await parentHolds(files, target)) ||
        !(await foldersUnchanged(files, target.folders, [target.parent]))
      ) {
        return CHANGED;
      }
      return {
        ok: true,
        result: {
          path: target.text,
          bytes: bytes.length,
          created: target.existing === null,
        },
      };
    } finally {
      if (!closed) {
        await handle.close().catch(() => undefined);
      }
      if (!renamed) {
        await files.unlink(temp).catch(() => undefined);
      }
    }
  }

  /**
   * Checks again, right before the rename, what is at the leaf that a write
   * replaces: a regular file with one link on the repository's device, whose
   * real path is itself, or nothing. A refusal, or null when the rename may
   * happen.
   */
  async function destinationOfWrite(
    root: Root,
    target: WriteTarget,
  ): Promise<Failure | null> {
    let stat: ToolFileStat | null;
    try {
      stat = await files.lstat(target.leaf);
    } catch (error) {
      if (!isMissing(error)) {
        return failed("read_failed");
      }
      stat = null;
    }
    if (stat === null) {
      return null;
    }
    if (stat.kind === "link") {
      return failed("path_refused", "alias");
    }
    if (stat.kind !== "file") {
      return failed("not_a_file");
    }
    if (stat.dev !== root.dev) {
      return failed("path_refused", "other_device");
    }
    if (stat.nlink !== 1n) {
      return failed("path_refused", "hard_link");
    }
    try {
      return (await files.realpath(target.leaf)) === target.leaf
        ? null
        : failed("path_refused", "alias");
    } catch {
      return CHANGED;
    }
  }

  function writeFile(
    input: { path: string; content: string },
    context: ToolRunContext,
  ): Promise<ToolRunOutcome> {
    const bytes = contentBytes(input.content);
    if (!(bytes instanceof Uint8Array)) {
      return Promise.resolve(bytes);
    }
    return settled(context, async (started) => {
      const ready = await prepare(context, input.path, started);
      if (!("target" in ready)) {
        return ready;
      }
      const { root, target } = ready;
      if (target.existing !== null && target.existing.kind !== "file") {
        return failed("not_a_file");
      }
      if (context.signal.aborted) {
        return ABORTED;
      }
      if (!(await foldersHold(files, target.folders))) {
        return CHANGED;
      }
      return writeAtomically(root, target, bytes, context);
    });
  }

  function createDirectory(
    input: { path: string },
    context: ToolRunContext,
  ): Promise<ToolRunOutcome> {
    return settled(context, async (started) => {
      const ready = await prepare(context, input.path, started);
      if (!("target" in ready)) {
        return ready;
      }
      const { root, target } = ready;
      if (target.existing !== null) {
        // A folder that is already there is the answer of this call too
        // (default until the Project Manager decides).
        return target.existing.kind === "directory"
          ? { ok: true, result: { path: target.text, created: false } }
          : failed("not_a_directory");
      }
      if (context.signal.aborted) {
        return ABORTED;
      }
      if (!(await foldersHold(files, target.folders))) {
        return CHANGED;
      }
      try {
        await files.mkdir(target.leaf);
      } catch (error) {
        const code = errorCode(error);
        // Something appeared at the leaf after it was checked.
        if (code === "EEXIST") {
          return CHANGED;
        }
        return failed(isMissing(error) ? "not_found" : "write_failed");
      }
      let made: ToolFileStat;
      try {
        made = await files.lstat(target.leaf);
      } catch {
        return CHANGED;
      }
      if (made.kind !== "directory" || made.dev !== root.dev) {
        return CHANGED;
      }
      if (
        !(await parentHolds(files, target)) ||
        (await files.realpath(target.leaf).catch(() => null)) !== target.leaf ||
        !(await foldersUnchanged(files, target.folders, [target.parent]))
      ) {
        return CHANGED;
      }
      return { ok: true, result: { path: target.text, created: true } };
    });
  }

  function deletePath(
    input: { path: string },
    context: ToolRunContext,
  ): Promise<ToolRunOutcome> {
    return settled(context, async (started) => {
      const ready = await prepare(context, input.path, started);
      if (!("target" in ready)) {
        return ready;
      }
      const { target } = ready;
      const existing = target.existing;
      if (existing === null) {
        return failed("not_found");
      }
      if (existing.kind !== "file" && existing.kind !== "directory") {
        return failed("not_a_file");
      }
      if (context.signal.aborted) {
        return ABORTED;
      }
      if (!(await foldersHold(files, target.folders))) {
        return CHANGED;
      }
      const kind = existing.kind;
      try {
        if (kind === "file") {
          await files.unlink(target.leaf);
        } else {
          await files.rmdir(target.leaf);
        }
      } catch (error) {
        const code = errorCode(error);
        // A folder with entries is never deleted (default until the Project
        // Manager decides): the call names each path that it deletes.
        if (code === "ENOTEMPTY" || code === "EEXIST") {
          return failed("not_empty");
        }
        if (isMissing(error)) {
          return failed("not_found");
        }
        return failed("write_failed");
      }
      let gone = false;
      try {
        await files.lstat(target.leaf);
      } catch (error) {
        gone = isMissing(error);
      }
      if (
        !gone ||
        !(await parentHolds(files, target)) ||
        !(await foldersUnchanged(files, target.folders, [target.parent]))
      ) {
        return CHANGED;
      }
      return { ok: true, result: { path: target.text, kind } };
    });
  }

  function movePath(
    input: { from: string; to: string },
    context: ToolRunContext,
  ): Promise<ToolRunOutcome> {
    return settled(context, async (started) => {
      const source = await prepare(context, input.from, started);
      if (!("target" in source)) {
        return source;
      }
      const destination = await prepare(context, input.to, started);
      if (!("target" in destination)) {
        return destination;
      }
      const from = source.target;
      const to = destination.target;
      const existing = from.existing;
      if (existing === null) {
        return failed("not_found");
      }
      if (existing.kind !== "file" && existing.kind !== "directory") {
        return failed("not_a_file");
      }
      // A move never overwrites (default until the Project Manager decides).
      if (to.existing !== null) {
        return failed("exists");
      }
      if (context.signal.aborted) {
        return ABORTED;
      }
      const folders = [...from.folders, ...to.folders];
      if (!(await foldersHold(files, folders))) {
        return CHANGED;
      }
      try {
        await files.rename(from.leaf, to.leaf);
      } catch (error) {
        const code = errorCode(error);
        if (code === "ENOTEMPTY" || code === "EEXIST") {
          return failed("exists");
        }
        if (isMissing(error)) {
          return failed("not_found");
        }
        return failed("write_failed");
      }
      let placed: ToolFileStat;
      try {
        placed = await files.lstat(to.leaf);
      } catch {
        return CHANGED;
      }
      if (!sameEntry(placed, existing)) {
        return CHANGED;
      }
      let gone = false;
      try {
        await files.lstat(from.leaf);
      } catch (error) {
        gone = isMissing(error);
      }
      const touched = [from.parent, to.parent];
      if (
        !gone ||
        !(await parentHolds(files, from)) ||
        !(await parentHolds(files, to)) ||
        !(await foldersUnchanged(files, folders, touched))
      ) {
        return CHANGED;
      }
      return {
        ok: true,
        result: { from: from.text, to: to.text, kind: existing.kind },
      };
    });
  }

  return Object.freeze([
    defineTool({
      name: WRITE_TOOL_NAMES.writeFile,
      capability: "repo.write",
      input: WriteFileInputSchema,
      recordPath: (input) => recordedPath(input.path),
      recordSubject: pathSubject<{ path: string; content: string }>(
        (input) => input.path,
      ),
      run: writeFile,
    }),
    defineTool({
      name: WRITE_TOOL_NAMES.createDirectory,
      capability: "repo.write",
      input: PathInputSchema,
      recordPath: (input) => recordedPath(input.path),
      recordSubject: pathSubject<{ path: string }>((input) => input.path),
      run: createDirectory,
    }),
    defineTool({
      name: WRITE_TOOL_NAMES.deletePath,
      capability: "repo.write",
      input: PathInputSchema,
      recordPath: (input) => recordedPath(input.path),
      recordSubject: pathSubject<{ path: string }>((input) => input.path),
      run: deletePath,
    }),
    defineTool({
      name: WRITE_TOOL_NAMES.movePath,
      capability: "repo.write",
      input: MoveInputSchema,
      recordPath: (input) => recordedPath(input.to),
      recordSubject: pathSubject<{ from: string; to: string }>(
        (input) => input.to,
      ),
      run: movePath,
    }),
  ]);
}

/**
 * Write only, creating a file that must not exist and never following a link
 * at the last name where the system has the flag (Windows has neither
 * `O_NOFOLLOW` nor `O_NONBLOCK`; `O_EXCL` already refuses an existing entry,
 * a link included, and the checks after the create cover the rest).
 */
const CREATE_FLAGS =
  fsConstants.O_WRONLY |
  fsConstants.O_CREAT |
  fsConstants.O_EXCL |
  (fsConstants.O_NOFOLLOW ?? 0) |
  (fsConstants.O_NONBLOCK ?? 0);

/**
 * The mode of a file that an atomic write creates, as `fs.writeFile` uses
 * it: the system's `umask` applies to it. A file that is replaced does not
 * keep its own mode, since the write replaces it with a new file (default
 * until the Project Manager decides; no executable file of a repository is
 * writable, because every path that runs code is on the deny list).
 */
const CREATE_MODE = 0o666;

/** The write tools' file system on `node:fs`. */
export function createSystemWriteToolFileSystem(): WriteToolFileSystem {
  return Object.freeze({
    ...createSystemReadToolFileSystem(),
    create: async (target: string): Promise<ToolWriteHandle> => {
      const handle = await fs.promises.open(target, CREATE_FLAGS, CREATE_MODE);
      return Object.freeze({
        stat: async () => statOf(await handle.stat({ bigint: true })),
        write: async (bytes: Uint8Array) =>
          (await handle.write(bytes, 0, bytes.length)).bytesWritten,
        sync: () => handle.sync(),
        close: () => handle.close(),
      });
    },
    mkdir: async (target: string) => {
      await fs.promises.mkdir(target);
    },
    rename: (from: string, to: string) => fs.promises.rename(from, to),
    unlink: (target: string) => fs.promises.unlink(target),
    rmdir: (target: string) => fs.promises.rmdir(target),
  });
}
