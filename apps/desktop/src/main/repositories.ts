// The repositories mounted on this device, in the main process. A mount is
// read-only: the service reads the repository with Git and watches its
// files, and nothing it does writes to the folder. Mounts live in memory
// only; they are not stored and are gone after a restart. A link from a
// registered repository to a folder (#286) is kept by the repository link
// service, by the folder, so it applies again once the folder is mounted.
import type { PlatformPath } from "node:path";
import {
  REPOSITORY_LIMITS,
  type MountedRepository,
  type MountResult,
  type RepositoryList,
  type RepositoryState,
} from "../shared/ipc-contract.ts";
import {
  displayText,
  type GitInspector,
  type RepositoryLocation,
} from "./git-inspector.ts";
import type {
  RepositoryWatch,
  RepositoryWatchCallbacks,
} from "./repository-watcher.ts";

export type WatchRepositoryFunction = (
  location: RepositoryLocation,
  callbacks: RepositoryWatchCallbacks,
) => RepositoryWatch | undefined;

/** The timer functions the service uses, so tests can drive them. */
export interface Timers {
  setTimeout(callback: () => void, milliseconds: number): unknown;
  clearTimeout(handle: unknown): void;
  now(): number;
}

export const SYSTEM_TIMERS: Timers = Object.freeze({
  setTimeout: (callback: () => void, milliseconds: number) =>
    setTimeout(callback, milliseconds),
  clearTimeout: (handle: unknown) =>
    clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
});

/**
 * The wait before a status read that failed is tried again. It doubles with
 * each failed read in a row. After `STATUS_RETRY_LIMIT` retries the next read
 * waits for a file change, or, when the repository is not watched, for a
 * window that gets the focus: a repository whose status always takes too long
 * must not be read without end while nobody looks at it. Defaults until the
 * Project Manager decides (#450).
 */
export const STATUS_RETRY_BASE_MS = 10_000;
export const STATUS_RETRY_LIMIT = 5;

export type FolderIdentity = string | null | undefined;

export interface RepositoryServiceOptions {
  readonly inspector: GitInspector;
  readonly watch: WatchRepositoryFunction;
  readonly pathApi: PlatformPath;
  /** True where two paths that differ only in case are the same folder (Windows). */
  readonly caseInsensitivePaths: boolean;
  readonly newMountId: () => string;
  /**
   * What tells a folder from another one at the same path, null when there is
   * no folder, or undefined when that cannot be told now, as with a network
   * drive that does not answer. Never rejects.
   */
  readonly identityOf: (folder: string) => Promise<FolderIdentity>;
  readonly timers?: Timers;
  /** A file change refreshes the status after this many quiet milliseconds... */
  readonly quietMs?: number;
  /** ...or at the latest this many milliseconds after the first change. */
  readonly maxWaitMs?: number;
  readonly onError?: (message: string, error: unknown) => void;
}

/**
 * The folders of a mounted repository, for the main process only: the
 * repository links (#286) keep the top-level folder on this device, and
 * neither crosses IPC in this form.
 */
export interface MountedFolder {
  /** The top-level folder of the working tree, as Git reported it. */
  readonly topLevel: string;
  /** The common Git folder, as Git reported it. */
  readonly commonDir: string;
  /** False while the mount's state is `unavailable`: its last read failed. */
  readonly available: boolean;
}

export interface RepositoryService {
  /** The mounted repositories, in the order they were mounted. */
  list(): RepositoryList;
  /**
   * Mounts the repository whose top-level folder is `folder`, an absolute
   * path from the folder dialog. Never rejects.
   */
  mount(folder: string): Promise<MountResult>;
  /** Unmounts a repository and stops watching it. False when it was not mounted. */
  unmount(mountId: string): boolean;
  /**
   * The folders of a mounted repository and whether its state is
   * available, or undefined when nothing is mounted with this ID. For the
   * main process only.
   */
  folderOf(mountId: string): MountedFolder | undefined;
  /**
   * The mount ID of the mounted repository whose top-level folder is
   * `folder`, compared as a mount compares folders (without regard to case
   * on Windows), or undefined when none is.
   */
  mountOf(folder: string): string | undefined;
  /**
   * Checks that the folder at each mount's path is still the one that was
   * mounted. On Windows a watcher stays with a folder that is moved away, on
   * Linux it ends without an error, and no event tells of another folder at
   * the path. When it is another one or gone, the mount is no longer watched,
   * on every system, and its status is read again. A mount that is not
   * watched, or that was missing at the last read, is read at every check
   * while there is a folder at its path, unless a read runs or is due.
   */
  checkFolders(): Promise<void>;
  /** Calls `listener` with the list after every change. Returns a function that removes it. */
  onChange(listener: (list: RepositoryList) => void): () => void;
  /**
   * Stops every watcher and cancels every running Git command, for the
   * application's quit. A `git version`, which every command waits for once,
   * ends by itself.
   */
  close(): void;
}

interface Mount {
  readonly id: string;
  readonly location: RepositoryLocation;
  /** The identity of the top-level folder when it could last be told. */
  identity: FolderIdentity;
  /** The top-level folder compared for duplicates. */
  readonly key: string;
  readonly name: string;
  readonly path: string;
  readonly controller: AbortController;
  state: RepositoryState;
  watch: RepositoryWatch | undefined;
  refreshing: boolean;
  refreshAgain: boolean;
  /**
   * The reads in a row, since the last file change or the end of the
   * watching, that ended in a problem that can pass.
   */
  failedReads: number;
  /** The next refresh: after a quiet period, or the retry of a failed read. */
  timer: unknown;
  firstChangeAt: number | undefined;
}

/**
 * A folder as mounts compare it: in lower case where `caseInsensitive`
 * (Windows), as it is otherwise. The repository links (#286, #302) compare
 * their folders the same way.
 */
export function comparableFolder(
  folder: string,
  caseInsensitive: boolean,
): string {
  return caseInsensitive ? folder.toLowerCase() : folder;
}

/** True for a failed read that can succeed later although no file changed. */
function canPass(state: RepositoryState): boolean {
  return (
    state.kind === "unavailable" &&
    (state.problem === "timeout" || state.problem === "failed")
  );
}

export function createRepositoryService(
  options: RepositoryServiceOptions,
): RepositoryService {
  const {
    inspector,
    pathApi,
    timers = SYSTEM_TIMERS,
    quietMs = 300,
    maxWaitMs = 2_000,
    onError = () => undefined,
  } = options;
  const mounts = new Map<string, Mount>();
  const listeners = new Set<(list: RepositoryList) => void>();
  const closing = new AbortController();
  let revision = 0;
  let checkingFolders = false;

  const snapshot = (mount: Mount): MountedRepository => ({
    mountId: mount.id,
    name: mount.name,
    path: mount.path,
    watching: mount.watch !== undefined,
    state: mount.state,
  });

  const list = (): RepositoryList => ({
    revision,
    repositories: [...mounts.values()].map(snapshot),
  });

  const publish = () => {
    revision += 1;
    const current = list();
    for (const listener of listeners) {
      try {
        listener(current);
      } catch (error) {
        onError("A repository list listener failed.", error);
      }
    }
  };

  const isMounted = (mount: Mount) => mounts.get(mount.id) === mount;

  const stopWatching = (mount: Mount) => {
    if (mount.timer !== undefined) {
      timers.clearTimeout(mount.timer);
      mount.timer = undefined;
    }
    mount.watch?.close();
    mount.watch = undefined;
  };

  const scheduleRetry = (mount: Mount) => {
    // A change that waits for its quiet period reads the status sooner.
    if (
      mount.failedReads === 0 ||
      mount.failedReads > STATUS_RETRY_LIMIT ||
      mount.timer !== undefined ||
      !isMounted(mount)
    ) {
      return;
    }
    const delay = STATUS_RETRY_BASE_MS * 2 ** (mount.failedReads - 1);
    mount.timer = timers.setTimeout(() => {
      mount.timer = undefined;
      void refresh(mount);
    }, delay);
  };

  const refresh = async (mount: Mount): Promise<void> => {
    if (mount.refreshing) {
      // A change during a refresh refreshes once more afterwards.
      mount.refreshAgain = true;
      return;
    }
    mount.refreshing = true;
    try {
      do {
        mount.refreshAgain = false;
        let state: RepositoryState;
        try {
          state = await inspector.inspect(
            mount.location,
            mount.controller.signal,
          );
        } catch (error) {
          onError("Reading a repository failed.", error);
          state = { kind: "unavailable", problem: "failed" };
        }
        if (!isMounted(mount)) {
          return;
        }
        mount.failedReads = canPass(state) ? mount.failedReads + 1 : 0;
        if (JSON.stringify(state) !== JSON.stringify(mount.state)) {
          mount.state = state;
          publish();
        }
      } while (mount.refreshAgain && isMounted(mount));
      scheduleRetry(mount);
    } finally {
      mount.refreshing = false;
    }
  };

  /** Ends a watch that no longer tells of the folder, and reads the status. */
  const endWatching = (mount: Mount) => {
    const watched = mount.watch !== undefined;
    stopWatching(mount);
    if (watched) {
      publish();
    }
    // No file change starts the retries again from here on.
    mount.failedReads = 0;
    void refresh(mount);
  };

  const scheduleRefresh = (mount: Mount) => {
    if (!isMounted(mount)) {
      return;
    }
    mount.failedReads = 0;
    const now = timers.now();
    mount.firstChangeAt ??= now;
    if (mount.timer !== undefined) {
      timers.clearTimeout(mount.timer);
    }
    // Waits for `quietMs` without changes, but never longer than
    // `maxWaitMs` after the first one, so a busy folder still refreshes.
    const delay = Math.max(
      0,
      Math.min(quietMs, mount.firstChangeAt + maxWaitMs - now),
    );
    mount.timer = timers.setTimeout(() => {
      mount.timer = undefined;
      mount.firstChangeAt = undefined;
      void refresh(mount);
    }, delay);
  };

  const pathKey = (path: string) =>
    comparableFolder(path, options.caseInsensitivePaths);

  const mount = async (folder: string): Promise<MountResult> => {
    if (closing.signal.aborted) {
      return { outcome: "refused", reason: "failed" };
    }
    if (
      typeof folder !== "string" ||
      folder.length > REPOSITORY_LIMITS.path ||
      folder.includes("\0") ||
      !pathApi.isAbsolute(folder)
    ) {
      return { outcome: "refused", reason: "unsupported-path" };
    }
    if (mounts.size >= REPOSITORY_LIMITS.mounted) {
      return { outcome: "refused", reason: "limit" };
    }
    let located;
    try {
      located = await inspector.locate(folder, closing.signal);
    } catch (error) {
      onError("Locating a repository failed.", error);
      return { outcome: "refused", reason: "failed" };
    }
    if (located.kind === "refused") {
      return { outcome: "refused", reason: located.reason };
    }
    const { location } = located;
    if (location.topLevel.length > REPOSITORY_LIMITS.path) {
      return { outcome: "refused", reason: "unsupported-path" };
    }
    const identity = await options.identityOf(location.topLevel);
    // Checked again: another mount may have finished meanwhile.
    if (closing.signal.aborted) {
      return { outcome: "refused", reason: "failed" };
    }
    const key = pathKey(location.topLevel);
    for (const existing of mounts.values()) {
      if (existing.key === key) {
        return { outcome: "refused", reason: "already-mounted" };
      }
    }
    if (mounts.size >= REPOSITORY_LIMITS.mounted) {
      return { outcome: "refused", reason: "limit" };
    }

    const controller = new AbortController();
    const entry: Mount = {
      id: options.newMountId(),
      location,
      identity,
      key,
      name: displayText(
        pathApi.basename(location.topLevel) || location.topLevel,
        REPOSITORY_LIMITS.name,
      ),
      path: displayText(location.topLevel, REPOSITORY_LIMITS.path),
      controller,
      state: { kind: "loading" },
      watch: undefined,
      refreshing: false,
      refreshAgain: false,
      failedReads: 0,
      timer: undefined,
      firstChangeAt: undefined,
    };
    mounts.set(entry.id, entry);
    try {
      entry.watch = options.watch(location, {
        onChange: () => scheduleRefresh(entry),
        onError: (error) => {
          onError("Watching a repository failed.", error);
          if (!isMounted(entry)) {
            return;
          }
          // The folder may be gone; the next status says so.
          endWatching(entry);
        },
      });
    } catch (error) {
      onError("Watching a repository failed.", error);
      entry.watch = undefined;
    }
    publish();
    void refresh(entry);
    return { outcome: "mounted", mountId: entry.id };
  };

  const unmount = (mountId: string): boolean => {
    const entry = mounts.get(mountId);
    if (entry === undefined) {
      return false;
    }
    mounts.delete(mountId);
    stopWatching(entry);
    entry.controller.abort();
    publish();
    return true;
  };

  const folderOf = (mountId: string): MountedFolder | undefined => {
    const entry = typeof mountId === "string" ? mounts.get(mountId) : undefined;
    return entry === undefined
      ? undefined
      : Object.freeze({
          topLevel: entry.location.topLevel,
          commonDir: entry.location.commonDir,
          available: entry.state.kind !== "unavailable",
        });
  };

  const mountOf = (folder: string): string | undefined => {
    if (typeof folder !== "string") {
      return undefined;
    }
    const key = pathKey(folder);
    for (const entry of mounts.values()) {
      if (entry.key === key) {
        return entry.id;
      }
    }
    return undefined;
  };

  const checkFolder = async (mount: Mount): Promise<void> => {
    const identity = await options.identityOf(mount.location.topLevel);
    if (!isMounted(mount) || identity === undefined) {
      return;
    }
    const before = mount.identity;
    mount.identity = identity;
    // One that could not be told at the mount is compared from now on.
    if (identity !== before && (before !== undefined || identity === null)) {
      endWatching(mount);
      return;
    }
    // Nothing else tells of a change in a folder that is not watched, or of
    // a repository that is back in one where the last read found none.
    const missing =
      mount.state.kind === "unavailable" && mount.state.problem === "missing";
    const due = mount.refreshing || mount.timer !== undefined;
    if (identity !== null && !due && (mount.watch === undefined || missing)) {
      void refresh(mount);
    }
  };

  const checkFolders = async (): Promise<void> => {
    if (checkingFolders) {
      return;
    }
    checkingFolders = true;
    try {
      // One after another: a drive that answers slowly must not hold up the
      // other file work of the process.
      for (const mount of [...mounts.values()]) {
        if (isMounted(mount)) {
          await checkFolder(mount);
        }
      }
    } finally {
      checkingFolders = false;
    }
  };

  const onChange = (listener: (list: RepositoryList) => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const close = () => {
    closing.abort();
    for (const entry of mounts.values()) {
      stopWatching(entry);
      entry.controller.abort();
    }
    mounts.clear();
    listeners.clear();
  };

  return Object.freeze({
    list,
    mount,
    unmount,
    folderOf,
    mountOf,
    checkFolders,
    onChange,
    close,
  });
}
