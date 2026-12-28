// The write tools of an agent's run (#36, second slice; Project Manager
// decision of 2026-11-25: read tools first, then write and Git, then the
// shell). Five tools, each needing exactly `repo.write` on the run's
// repository, which the dispatcher (`tool-dispatcher.ts`) checks before the
// tool runs; no capability is inferred from another, and a `repo.write`
// grant is not a `terminal.execute` grant. It does not keep an agent away
// from code that runs, either: the deny list below holds the paths that the
// Project Manager enumerated, and it cannot be complete
// (`write-deny-list.ts`, "What the list does not do"), so what stands
// between a write and chosen code running in CI or on a developer's machine
// is the person who reads the change before a commit or a push:
//
// - `write_file` (`{ path, content }`): creates or replaces one text file.
// - `edit_file` (`{ path, old_text, new_text }`): replaces one piece of text
//   in one text file that is already there (Project Manager decision of
//   2026-12-14). `write_file` refuses a content over 32 KiB, so a larger
//   file could not be changed at all; an edit reads the file up to the read
//   tools' own ceiling instead (`maxEditedBytes` below) and writes it back
//   the same way that `write_file` writes. `old_text` must stand in the file
//   exactly once: nowhere refuses the call (`text_not_found`), more than
//   once refuses it as well (`text_not_unique`), and in both the file is
//   left as it is. `new_text` may be empty, which deletes the text, while an
//   empty `old_text` is refused (`invalid_input`), since empty text stands
//   everywhere. Every byte that the call did not name is written back as it
//   was, a leading byte order mark included: an edit keeps it as the
//   character it is, where `read_file`, which only shows its text, takes it
//   off (`textOf` of `read-tools.ts`).
// - `create_directory` (`{ path }`): creates one folder, whose parent exists.
// - `delete_path` (`{ path }`): deletes one file or one empty folder.
// - `move_path` (`{ from, to }`): moves one file or folder inside the
//   repository to a path that holds nothing, read again right before the
//   move; a file is moved by `link` and then `unlink`, so that the kernel
//   itself never replaces what is there.
//
// Every write is recorded on the device before it happens (Project Manager
// decision of 2026-12-07): each tool declares `recordSubject` with the kind
// `path` (`pathSubject` below, the one place that names it), which the
// registry requires of a tool of a mutating capability, so the dispatcher
// writes and flushes a `tool_action_started` record before the tool runs and
// refuses the call when that record cannot be written. The action then runs
// only once its record is durable. The dispatcher holds a `path` subject to
// the lexical path rules itself, so the subject is the path as the call
// named it, and the tool parses that path again for its own work. A record
// holds that path and nothing else of the call: never the content that
// `write_file` writes, and never the `old_text` or the `new_text` of an
// edit, which would put a piece of a file on the device in a line that is
// kept to say what was about to happen.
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
//     number) that the resolution answered (`changed`).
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
//     at the leaf. `edit_file` checks one thing more, right before the
//     rename: the leaf must still be the very file whose content it read,
//     with the same identity, change time, and size, and it must still be
//     there at all, so that a file which changed between the read and the
//     rename is not overwritten with an edit of what it held before, and a
//     file that was deleted in that window is not created again
//     (`changed`). What that check gives is what a change time gives, and
//     no more: on POSIX a write by another process moves the `ctime`, so
//     the check sees it; on Windows the NTFS change time can stay stale
//     while another process holds the file open and has not flushed, so a
//     write of the same size by such a writer can pass all three
//     comparisons inside the few milliseconds that the temporary file takes
//     and be overwritten. There is no cheap stronger check (a byte-by-byte
//     re-read would be another read of the whole file and would still race),
//     and a process of the same user can write the person's files itself
//     (the TOCTOU note below), so this is an accepted documented limit, not
//     a guarantee.
//
// A move of a folder is decided over the whole tree that it carries, not
// only over the two paths that the call names (independent security review
// of 2026-12-09, which moved a prepared folder onto `.github`): a folder is
// never moved to a name that is the parent of a `nested` rule (`.github`,
// `.vscode`, from `WRITE_DENY_NESTED_PARENTS`), and the deny list must pass
// over the destination's segments, and over the source's segments, joined
// with every relative path inside the folder, which `readdir` reads without
// following a link. At most `WRITE_TOOL_LIMITS.maxMovedEntries` entries are
// read; a larger tree, and a folder of it that cannot be read, is refused
// (`path_denied`), because a tree that was not read whole cannot be decided.
//
// A write is atomic: `write_file`, and `edit_file` with it, creates a
// temporary file in the leaf's own folder, writes the content, flushes it to
// disk, closes it, and renames it over the leaf, so a reader of the file
// sees either the whole old content or the whole new content, never a
// half-written file. The temporary file is created with
// `O_CREAT | O_EXCL | O_WRONLY`, and `O_NOFOLLOW` where the system has it,
// so it is never an existing entry and never a link, and it is removed
// again when anything fails before the rename. Its own name is
// checked against the name rules and the deny list, as a tool's path is, and
// it must be one name (`basename`), so that it can never name a file in
// another folder than the leaf's own. A file that is replaced keeps its
// permission bits, which the write sets on the temporary file before the
// rename (`CREATE_MODE` below). A crash between the create and the rename
// leaves the temporary file in the working tree, and nothing removes it on a
// later run; the repository's `.gitignore` holds `.mymandev-write-*.tmp`, so
// it is not committed by mistake.
//
// What the checks of #369 give and what they do not holds here as it does
// for a read (`apps/desktop/docs/tool-execution.md`, "TOCTOU"): on Windows,
// and possibly on macOS, a process of the same user can set a folder's change
// time back and so pass the change-time checks, and the folders above the
// repository's folder are not checked by change time. Such a process can
// write the user's files itself, so a write tool gives it nothing new
// (Project Manager decisions of 2026-11-26, evening, and of 2026-11-27).
//
// An answer never holds an absolute path and never holds a file's content:
// it names the path that the call named, and what happened to it. Only
// `edit_file` reads a file at all, and it reads the open file itself, as
// `read_file` does: the file must be the very entry that the resolution
// checked, on the repository's device, with one hard link, and where the
// system can name an open file (Linux) that name must be the checked path.
// What it read goes nowhere but into the content it writes back.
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
  READ_TOOL_LIMITS,
  READ_TOOL_SETTLING,
  type ReadToolFileSystem,
  recordedIdentity,
  sameEntry,
  settledAt,
  sleepUnlessAborted,
  statOf,
  textOf,
  type ToolFileHandle,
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
import { isDeniedWritePath, isNestedDenyParent } from "./write-deny-list.ts";

/**
 * The bounds of the write tools (`maxContentBytes` by the Project Manager's
 * decision of 2026-12-14; the others defaults until the Project Manager
 * decides, #450):
 *
 * - `maxContentBytes`: the longest content that `write_file` writes, in
 *   bytes of UTF-8, and so the largest file that it leaves behind; a longer
 *   content is refused (`content_too_large`) and nothing is written. A file
 *   that is being replaced may be larger: its size is not bounded, because
 *   nothing of it is read. The dispatcher's `MAX_TOOL_INPUT_BYTES` (64 KiB
 *   of the call's whole input as JSON text) bounds the call on top of this,
 *   and the two do not line up (security review of 2026-12-09): JSON
 *   escaping makes the text of a content longer than the content itself, so
 *   a content of 32,768 newlines is 32 KiB of content and more than 64 KiB
 *   of JSON, which the dispatcher refuses before the tool is reached, with
 *   its own code for an input it cannot take (`invalid_input`). What always
 *   fits is 32 KiB of characters that JSON writes as themselves; a content
 *   with escapes fits until the whole input reaches 64 KiB. A code of its
 *   own for an input that is too large is a question for the Project
 *   Manager (#450), which `apps/desktop/docs/tool-execution.md` holds
 *   ("Defaults that the Project Manager is to settle"), because a new refusal
 *   code is also a new value of the recorded results of a call.
 * - `maxEditedBytes`: the largest file that `edit_file` reads, and the
 *   largest file that it leaves behind, in bytes. It is the read tools'
 *   `READ_TOOL_LIMITS.maxFileBytes` (128 KiB), the ceiling of what
 *   `read_file` answers, and not `maxContentBytes` above: a file that
 *   `write_file` cannot replace is the whole reason that an edit exists
 *   (Project Manager decision of 2026-12-14). A file that is longer is
 *   refused (`content_too_large`) without being read whole, and so is an
 *   edit whose result would be longer, so the tool never writes a file that
 *   `read_file` could not read back. The dispatcher's
 *   `MAX_TOOL_INPUT_BYTES` (64 KiB of the call's whole input as JSON text)
 *   bounds `old_text` and `new_text` together on top of this, as it bounds
 *   a content.
 * - `maxMovedEntries`: how many entries of a moved folder's tree
 *   `move_path` reads to decide the deny list over them, the read tools'
 *   `READ_TOOL_LIMITS.maxDirectoryEntries`; a tree with more entries, and
 *   one with a folder that cannot be read, is refused (`path_denied`),
 *   because a tree that was not read whole cannot be decided.
 * - `tempPrefix`: the name of the temporary file that an atomic write
 *   creates in the leaf's own folder, before its random part and `.tmp`. It
 *   is a hidden name, which the name rules allow, and it is on no deny list.
 *   The repository's `.gitignore` holds it, since a crash between the create
 *   and the rename leaves such a file behind.
 */
export const WRITE_TOOL_LIMITS = Object.freeze({
  maxContentBytes: 32 * 1024,
  maxEditedBytes: READ_TOOL_LIMITS.maxFileBytes,
  maxMovedEntries: READ_TOOL_LIMITS.maxDirectoryEntries,
  tempPrefix: ".mymandev-write-",
});

/**
 * The names of the write tools (defaults until the Project Manager
 * decides, #450).
 */
export const WRITE_TOOL_NAMES = Object.freeze({
  writeFile: "write_file",
  editFile: "edit_file",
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
  /**
   * Sets the file's permission bits (`fchmod`), `mode & 0o7777`; on Windows
   * only the read-only bit of a mode has a meaning there.
   */
  chmod(mode: bigint): Promise<void>;
  close(): Promise<void>;
}

/**
 * The file system of the write tools, the read tools' own with the six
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
  /**
   * Creates another name for a file that exists (`link`), following no link
   * at either last name. It fails with `EEXIST` when anything is at the new
   * name, which is how `move_path` moves a file without ever replacing what
   * is there, where `rename` would replace it.
   */
  link(from: string, to: string): Promise<void>;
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
  /** The device that the resolution answered for the folder. */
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
 * with the identity that the resolution answered.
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
 * Project Manager decides, #450).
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

/**
 * The bytes of the text that an edit leaves in the file, or a refusal. The
 * text is well formed: it is what the file held, which was decoded from the
 * file's own UTF-8, with a `new_text` that was checked before the file was
 * read.
 */
function editedBytes(content: string): Uint8Array | Failure {
  const bytes = Buffer.from(content, "utf8");
  return bytes.length > WRITE_TOOL_LIMITS.maxEditedBytes
    ? failed("content_too_large")
    : new Uint8Array(bytes);
}

/**
 * Where `old` stands in `text` when it stands there exactly once: the index
 * of that one place, or a refusal that says which of the two other cases it
 * is (`text_not_found`, `text_not_unique`). Two places that overlap, as
 * `aa` does twice in `aaa`, are two places: an edit that could be meant in
 * more than one way is refused rather than guessed at.
 */
function onlyOccurrence(text: string, old: string): number | Failure {
  const first = text.indexOf(old);
  if (first < 0) {
    return failed("text_not_found");
  }
  return text.indexOf(old, first + 1) < 0 ? first : failed("text_not_unique");
}

const PathInputSchema = z.strictObject({ path: z.string() });
const WriteFileInputSchema = z.strictObject({
  path: z.string(),
  content: z.string(),
});
const EditFileInputSchema = z.strictObject({
  path: z.string(),
  old_text: z.string(),
  new_text: z.string(),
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
 * that the move creates (default until the Project Manager decides, #450: one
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
 * The write tools: `write_file`, `edit_file`, `create_directory`,
 * `delete_path`, and `move_path`, each needing `repo.write`.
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
   *
   * `replaced` is the file that an edit read, as its open file gave it: with
   * it, the leaf must still be that very file, unchanged, when the rename
   * happens (`destinationOfWrite`). `write_file` passes none, because it
   * replaces whatever regular file the path names.
   */
  async function writeAtomically(
    root: Root,
    target: WriteTarget,
    bytes: Uint8Array,
    context: ToolRunContext,
    replaced?: ToolFileStat,
  ): Promise<ToolRunOutcome> {
    const name = tempName();
    // The temporary file's own name passes the rules that a tool's path
    // passes, so an atomic write can never create a denied path, and it is
    // one name: a separator in it would name a file in another folder than
    // the leaf's own, which the segment rules alone do not refuse.
    const real = realSegments(root.root, target.parent, pathApi);
    if (
      real === null ||
      pathApi.basename(name) !== name ||
      writableSegments([...real, name]) !== null
    ) {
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
      // The file that is replaced keeps its permission bits: a script that
      // the repository tracks with its `+x` bit, which the deny list does
      // not cover, would otherwise stop being executable, and a file that
      // only its owner may read would become readable by everyone the
      // `umask` allows, each a change that nobody asked for and that shows
      // up in `git diff`. Only the nine permission bits are carried over,
      // never `setuid`, `setgid`, or the sticky bit, and nothing is set when
      // the file system gives no mode.
      const kept = target.existing?.mode;
      if (target.existing?.kind === "file" && kept !== undefined) {
        try {
          await handle.chmod(kept & 0o777n);
        } catch {
          return failed("write_failed");
        }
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
      const destination = await destinationOfWrite(root, target, replaced);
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
   *
   * With `replaced`, the file that an edit read, the leaf must also still be
   * that very file as the edit read it: the same entry, with the same change
   * time and the same size, and it must still be there at all. An edit
   * writes the file's own content back with one piece of it replaced, so a
   * file that changed in the meantime is not overwritten with an edit of
   * what it held before, and a file that was deleted in that window is not
   * created again (`changed`). It is a change-time check and gives what one
   * gives: on Windows an unflushed concurrent writer can leave the NTFS
   * change time stale and so defeat it (the rules at the top of this
   * module, step 9).
   */
  async function destinationOfWrite(
    root: Root,
    target: WriteTarget,
    replaced?: ToolFileStat,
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
      return replaced === undefined ? null : CHANGED;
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
    if (
      replaced !== undefined &&
      (!sameEntry(stat, replaced) ||
        stat.ctime !== replaced.ctime ||
        stat.size !== replaced.size)
    ) {
      return CHANGED;
    }
    try {
      return (await files.realpath(target.leaf)) === target.leaf
        ? null
        : failed("path_refused", "alias");
    } catch {
      return CHANGED;
    }
  }

  /**
   * Whether anything is at the destination of a move, read right before the
   * move itself: `exists`, or null when nothing is there. The resolution
   * read the destination too, but awaits came between, and a `rename`
   * replaces a file that appeared in that window, on Windows as on POSIX.
   */
  async function destinationOfMove(to: WriteTarget): Promise<Failure | null> {
    try {
      await files.lstat(to.leaf);
    } catch (error) {
      return isMissing(error) ? null : failed("read_failed");
    }
    return failed("exists");
  }

  /**
   * The deny list over the tree that a move of a folder carries: the
   * destination's own name, and the segments of the destination and of the
   * source joined with every relative path inside the folder. A refusal, or
   * null when the move may happen.
   */
  async function movedFolderRefusal(
    root: Root,
    from: WriteTarget,
    to: WriteTarget,
  ): Promise<Failure | null> {
    // A folder at `.github` or at `.vscode` holds the children that the
    // rules deny, an entry that appears in it after the walk below
    // included, so the destination's name is refused on its own.
    if (isNestedDenyParent(to.name)) {
      return failed("path_denied");
    }
    const source = realSegments(root.root, from.parent, pathApi);
    const destination = realSegments(root.root, to.parent, pathApi);
    if (source === null || destination === null) {
      return failed("path_refused", "outside");
    }
    // Both ends of the move: the paths that it would create, and the paths
    // that it would take away, so that a move neither brings a path into a
    // denied place nor carries a denied path out of one.
    //
    // The destination's own half refuses nothing today that the two checks
    // before it do not: a rule that matches inside the moved folder matches
    // under either end, the destination's own segments were decided when the
    // destination was resolved, and the one rule that can match across the
    // join is a `nested` rule whose parent is the destination's name, which
    // the check above refuses outright. Removing it alone therefore fails no
    // test. It stands because it states the rule that this slice means, and
    // it is what holds if the name above, or the set of nested parents,
    // changes.
    const prefixes = [
      [...destination, to.name],
      [...source, from.name],
    ];
    let left = WRITE_TOOL_LIMITS.maxMovedEntries;
    const folders: {
      readonly path: string;
      readonly inside: readonly string[];
    }[] = [{ path: from.leaf, inside: [] }];
    for (;;) {
      const folder = folders.pop();
      if (folder === undefined) {
        return null;
      }
      let listing: Awaited<ReturnType<ReadToolFileSystem["readdir"]>>;
      try {
        listing = await files.readdir(folder.path, left + 1);
      } catch {
        // A folder of the tree that cannot be read leaves the tree
        // undecided, so the move is refused.
        return failed("path_denied");
      }
      if (listing.more || listing.entries.length > left) {
        return failed("path_denied");
      }
      left -= listing.entries.length;
      for (const entry of listing.entries) {
        const inside = [...folder.inside, entry.name];
        if (
          prefixes.some((prefix) => isDeniedWritePath([...prefix, ...inside]))
        ) {
          return failed("path_denied");
        }
        if (entry.kind === "directory") {
          // Only a folder is read on: a link is never followed, and the
          // name of the link itself was just decided.
          folders.push({
            path: pathApi.join(folder.path, entry.name),
            inside,
          });
        }
      }
    }
  }

  /**
   * Moves the leaf of `from` to the leaf of `to`: a refusal, or null when
   * the move happened. A file is moved by `link` and then `unlink`, so that
   * the kernel refuses a destination that something holds (`EEXIST`) instead
   * of replacing it as `rename` does; when the second step fails, the new
   * name is taken away again while it still names that very file, so the
   * move is all or nothing. A folder is moved by `rename`, which the kernel
   * refuses over a folder that holds entries and over a file.
   */
  async function moveLeaf(
    from: WriteTarget,
    to: WriteTarget,
    existing: ToolFileStat,
  ): Promise<Failure | null> {
    if (existing.kind !== "file") {
      try {
        await files.rename(from.leaf, to.leaf);
      } catch (error) {
        const code = errorCode(error);
        if (code === "ENOTEMPTY" || code === "EEXIST" || code === "ENOTDIR") {
          return failed("exists");
        }
        if (isMissing(error)) {
          return failed("not_found");
        }
        return failed("write_failed");
      }
      return null;
    }
    try {
      await files.link(from.leaf, to.leaf);
    } catch (error) {
      const code = errorCode(error);
      if (code === "EEXIST") {
        return failed("exists");
      }
      if (isMissing(error)) {
        return failed("not_found");
      }
      return failed("write_failed");
    }
    try {
      await files.unlink(from.leaf);
    } catch {
      let left = true;
      try {
        await files.lstat(from.leaf);
      } catch (error) {
        left = !isMissing(error);
      }
      if (!left) {
        // The source is gone after all: the move happened.
        return null;
      }
      const placed = await files.lstat(to.leaf).catch(() => null);
      if (placed !== null && sameEntry(placed, existing)) {
        await files.unlink(to.leaf).catch(() => undefined);
      }
      return failed("write_failed");
    }
    return null;
  }

  /**
   * The text of the file at the leaf, and the file as its own open handle
   * gave it, for an edit: the file is opened read-only and read from the
   * open file itself, with the checks that `read_file` makes around an open
   * (`read-tools.ts`), so that what is read is the entry that the resolution
   * checked and not another one that took its name. At most
   * `WRITE_TOOL_LIMITS.maxEditedBytes` are read; a longer file is refused
   * (`content_too_large`), and a file that holds no text is refused
   * (`not_a_file`), since there is no text in it to replace.
   */
  async function readLeaf(
    root: Root,
    target: WriteTarget,
    context: ToolRunContext,
  ): Promise<{ readonly text: string; readonly stat: ToolFileStat } | Failure> {
    const existing = target.existing;
    if (existing === null) {
      return failed("not_found");
    }
    let handle: ToolFileHandle;
    try {
      handle = await files.open(target.leaf);
    } catch (error) {
      // `O_NOFOLLOW` refuses a link that took the file's place.
      if (errorCode(error) === "ELOOP") {
        return CHANGED;
      }
      return failed(isMissing(error) ? "not_found" : "read_failed");
    }
    try {
      let opened: ToolFileStat;
      try {
        opened = await handle.stat();
      } catch {
        return failed("read_failed");
      }
      if (opened.dev !== root.dev) {
        return failed("path_refused", "other_device");
      }
      if (opened.kind !== "file" || !sameEntry(opened, existing)) {
        return CHANGED;
      }
      if (opened.nlink !== 1n) {
        return failed("path_refused", "hard_link");
      }
      // Where the system names the open file itself (Linux), that name must
      // be the path that was checked.
      let openedPath: string | undefined;
      try {
        openedPath = await handle.realPath();
      } catch {
        return CHANGED;
      }
      if (openedPath !== undefined && openedPath !== target.leaf) {
        return CHANGED;
      }
      const limit = WRITE_TOOL_LIMITS.maxEditedBytes;
      // One byte more than the ceiling tells whether the file is longer,
      // without reading the whole of a file that may not be edited at all.
      const buffer = new Uint8Array(limit + 1);
      let filled = 0;
      while (filled < buffer.length) {
        if (context.signal.aborted) {
          return ABORTED;
        }
        let count: number;
        try {
          count = await handle.read(buffer.subarray(filled), filled);
        } catch {
          return failed("read_failed");
        }
        if (
          !Number.isSafeInteger(count) ||
          count < 0 ||
          count > buffer.length - filled
        ) {
          return failed("read_failed");
        }
        if (count === 0) {
          break;
        }
        filled += count;
      }
      if (filled > limit) {
        return failed("content_too_large");
      }
      // A leading byte order mark is kept as the character it is: an edit
      // writes the text back, so taking the three bytes off would delete
      // them from the file, which no call asked for. A read only shows its
      // text, so `read_file` still takes it off (`textOf`).
      const text = textOf(buffer.subarray(0, filled), false, true);
      // The file as the open file gave it, not as the path gave it: its
      // change time and its size are the ones that go with the content that
      // was just read, which is what the rename checks against.
      return text === null ? failed("not_a_file") : { text, stat: opened };
    } finally {
      await handle.close().catch(() => undefined);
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

  function editFile(
    input: { path: string; old_text: string; new_text: string },
    context: ToolRunContext,
  ): Promise<ToolRunOutcome> {
    // Empty text stands everywhere in every file, so it names no one place
    // to replace; a lone surrogate has no UTF-8 form, and the text of a file
    // never holds one, so neither could ever be found in a file.
    if (
      input.old_text === "" ||
      !input.old_text.isWellFormed() ||
      !input.new_text.isWellFormed()
    ) {
      return Promise.resolve(failed("invalid_input"));
    }
    return settled(context, async (started) => {
      const ready = await prepare(context, input.path, started);
      if (!("target" in ready)) {
        return ready;
      }
      const { root, target } = ready;
      // An edit changes a file that is there; it never creates one.
      if (target.existing === null) {
        return failed("not_found");
      }
      if (target.existing.kind !== "file") {
        return failed("not_a_file");
      }
      if (context.signal.aborted) {
        return ABORTED;
      }
      if (!(await foldersHold(files, target.folders))) {
        return CHANGED;
      }
      const read = await readLeaf(root, target, context);
      if (!("text" in read)) {
        return read;
      }
      const at = onlyOccurrence(read.text, input.old_text);
      if (typeof at !== "number") {
        // Nowhere, or in more than one place: nothing is written at all.
        return at;
      }
      const bytes = editedBytes(
        read.text.slice(0, at) +
          input.new_text +
          read.text.slice(at + input.old_text.length),
      );
      if (!(bytes instanceof Uint8Array)) {
        return bytes;
      }
      if (context.signal.aborted) {
        return ABORTED;
      }
      if (!(await foldersHold(files, target.folders))) {
        return CHANGED;
      }
      const written = await writeAtomically(
        root,
        target,
        bytes,
        context,
        read.stat,
      );
      // The answer says what the file now holds, never its content: the
      // path as the call named it and the file's new size in bytes.
      return written.ok
        ? { ok: true, result: { path: target.text, bytes: bytes.length } }
        : written;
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
        // (default until the Project Manager decides, #450).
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
        // Manager decides, #450): the call names each path that it deletes.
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
      // A move never overwrites (default until the Project Manager
      // decides, #450).
      if (to.existing !== null) {
        return failed("exists");
      }
      if (existing.kind === "directory") {
        // A folder is never moved into itself: the file system refuses it
        // (`EINVAL`), and refusing it here says so without acting at all.
        // It has no code of its own (`write_failed`), which is a default
        // and a question for the Project Manager (#450)
        // (`apps/desktop/docs/tool-execution.md`, "Defaults that the Project
        // Manager is to settle").
        if (to.leaf.startsWith(`${from.leaf}${pathApi.sep}`)) {
          return failed("write_failed");
        }
        const denied = await movedFolderRefusal(destination.root, from, to);
        if (denied !== null) {
          return denied;
        }
      }
      if (context.signal.aborted) {
        return ABORTED;
      }
      const folders = [...from.folders, ...to.folders];
      if (!(await foldersHold(files, folders))) {
        return CHANGED;
      }
      const taken = await destinationOfMove(to);
      if (taken !== null) {
        return taken;
      }
      const failure = await moveLeaf(from, to, existing);
      if (failure !== null) {
        return failure;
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
      // A file was moved by a second name that was then taken away, so it
      // must have exactly one name again.
      if (placed.kind === "file" && placed.nlink !== 1n) {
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
      name: WRITE_TOOL_NAMES.editFile,
      capability: "repo.write",
      input: EditFileInputSchema,
      recordPath: (input) => recordedPath(input.path),
      // The path alone: neither `old_text` nor `new_text` is ever recorded.
      recordSubject: pathSubject<{
        path: string;
        old_text: string;
        new_text: string;
      }>((input) => input.path),
      run: editFile,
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
 * it: the system's `umask` applies to it. A file that is replaced keeps its
 * own permission bits instead of this mode: the write `fchmod`s the
 * temporary file to them before the rename (`writeAtomically` above). The
 * earlier claim here, that no executable file of a repository is writable
 * because every path that runs code is on the deny list, was wrong: the list
 * holds declarations and the files that this repository's own checks and its
 * CI run, not every file that runs code, so any `*.sh` outside a denied folder
 * and `gradlew` are writable (`write-deny-list.ts`, "What the list does not
 * do"). Defaults until the Project Manager decides (#450): this mode for a new
 * file, the nine permission bits of a replaced file carried over, and `setuid`,
 * `setgid`, and the sticky bit never carried over.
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
        chmod: (mode: bigint) => handle.chmod(Number(mode & 0o7777n)),
        close: () => handle.close(),
      });
    },
    mkdir: async (target: string) => {
      await fs.promises.mkdir(target);
    },
    rename: (from: string, to: string) => fs.promises.rename(from, to),
    link: (from: string, to: string) => fs.promises.link(from, to),
    unlink: (target: string) => fs.promises.unlink(target),
    rmdir: (target: string) => fs.promises.rmdir(target),
  });
}
