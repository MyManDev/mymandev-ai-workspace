import path from "node:path";
import { expect, test } from "vitest";
import type { RepositoryLocation } from "./git-inspector.ts";
import {
  isRelevantChange,
  relativeInside,
  watchRepository,
  type FileWatcher,
  type WatchFunction,
  type WatchOptions,
} from "./repository-watcher.ts";

interface FakeWatcher extends FileWatcher {
  readonly path: string;
  readonly options: WatchOptions;
  closed: boolean;
  emit(eventType: string, filename: string | null): void;
  fail(error: Error): void;
}

/** An fs.watch that records its watchers; `refuse` makes a call throw. */
function fakeWatch(
  refuse: (path: string, options: WatchOptions) => boolean = () => false,
) {
  const watchers: FakeWatcher[] = [];
  const watch: WatchFunction = (watchedPath, options, listener) => {
    if (refuse(watchedPath, options)) {
      throw Object.assign(new Error("not available"), {
        code: "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM",
      });
    }
    const errorListeners: ((error: Error) => void)[] = [];
    const watcher: FakeWatcher = {
      path: watchedPath,
      options,
      closed: false,
      close() {
        this.closed = true;
      },
      on(_event, errorListener) {
        errorListeners.push(errorListener);
        return this;
      },
      emit(eventType, filename) {
        if (!this.closed) {
          listener(eventType, filename);
        }
      },
      fail(error) {
        for (const errorListener of errorListeners) {
          errorListener(error);
        }
      },
    };
    watchers.push(watcher);
    return watcher;
  };
  return { watch, watchers };
}

const LOCATION: RepositoryLocation = {
  topLevel: "/home/user/project",
  gitDir: "/home/user/project/.git",
  commonDir: "/home/user/project/.git",
};

function start(
  location: RepositoryLocation = LOCATION,
  fake = fakeWatch(),
  pathApi = path.posix,
) {
  let changes = 0;
  const errors: unknown[] = [];
  const handle = watchRepository(
    location,
    {
      onChange: () => {
        changes += 1;
      },
      onError: (error) => errors.push(error),
    },
    { watch: fake.watch, pathApi },
  );
  return { handle, fake, errors, changes: () => changes };
}

test("the working tree is watched recursively and never keeps the process alive", () => {
  const { handle, fake } = start();

  expect(handle?.recursive).toBe(true);
  expect(
    fake.watchers.map(({ path: watched, options }) => [watched, options]),
  ).toEqual([
    [
      "/home/user/project",
      { recursive: true, persistent: false, encoding: "utf8" },
    ],
  ]);
});

test("changes in the working tree and of HEAD, the index, and refs are reported", () => {
  const { fake, changes } = start();
  const [workTree] = fake.watchers;

  for (const name of [
    "src/index.ts",
    "with space.txt",
    `caf${String.fromCodePoint(0xe9)}.txt`,
    ".gitignore",
    ".git",
    ".git/HEAD",
    ".git/index",
    ".git/refs/heads/main",
    ".git/packed-refs",
    ".git/FETCH_HEAD",
    null,
  ]) {
    workTree?.emit("change", name);
  }

  expect(changes()).toBe(11);
});

test("object store, reflog, and lock file churn in the Git directory is ignored", () => {
  const { fake, changes } = start();
  const [workTree] = fake.watchers;

  for (const name of [
    ".git/objects/ab/cdef0123",
    ".git/objects/pack/pack-1.pack",
    ".git/logs/HEAD",
    ".git/logs/refs/heads/main",
    ".git/index.lock",
    ".git/refs/heads/main.lock",
  ]) {
    workTree?.emit("rename", name);
  }

  expect(changes()).toBe(0);
});

test("on Windows, event names with backslashes are split the same way", () => {
  const pathApi = path.win32;
  const location: RepositoryLocation = {
    topLevel: "C:\\Users\\user\\project",
    gitDir: "C:\\Users\\user\\project\\.git",
    commonDir: "C:\\Users\\user\\project\\.git",
  };
  const { fake, changes } = start(location, fakeWatch(), pathApi);
  const [workTree] = fake.watchers;

  workTree?.emit("change", ".git\\objects\\ab\\cdef");
  workTree?.emit("change", ".git\\index.lock");
  expect(changes()).toBe(0);
  workTree?.emit("change", ".git\\index");
  workTree?.emit("change", "src\\main.ts");
  expect(changes()).toBe(2);

  expect(isRelevantChange(".git\\logs\\HEAD", ".git", pathApi)).toBe(false);
  expect(isRelevantChange(".git/logs/HEAD", ".git", pathApi)).toBe(false);
  // On Linux and macOS a backslash is part of a file name.
  expect(isRelevantChange(".git\\logs\\HEAD", ".git", path.posix)).toBe(true);
});

test("relativeInside tells folders inside the working tree from those outside", () => {
  expect(
    relativeInside("/home/user/project", "/home/user/project/.git", path.posix),
  ).toBe(".git");
  expect(
    relativeInside("/home/user/feature", "/home/user/project/.git", path.posix),
  ).toBeUndefined();
  expect(
    relativeInside("/home/user/project", "/home/user/project", path.posix),
  ).toBeUndefined();
  expect(
    relativeInside(
      "C:\\Users\\user\\project",
      "C:\\Users\\user\\project\\.git",
      path.win32,
    ),
  ).toBe(".git");
  expect(
    relativeInside("C:\\project", "D:\\project\\.git", path.win32),
  ).toBeUndefined();
  expect(
    relativeInside(
      "/home/user/project",
      "/home/user/project-old/.git",
      path.posix,
    ),
  ).toBeUndefined();
});

const WORKTREE: RepositoryLocation = {
  topLevel: "/home/user/feature",
  gitDir: "/home/user/project/.git/worktrees/feature",
  commonDir: "/home/user/project/.git",
};

test("a linked worktree also watches its Git directory and the common one without their subfolders, and all refs", () => {
  const { fake, changes } = start(WORKTREE);

  expect(
    fake.watchers.map(({ path: watched, options }) => [
      watched,
      options.recursive,
    ]),
  ).toEqual([
    ["/home/user/feature", true],
    ["/home/user/project/.git/worktrees/feature", false],
    ["/home/user/project/.git", false],
    ["/home/user/project/.git/refs", true],
  ]);
  const [workTree, gitDir, commonDir] = fake.watchers;
  // In the working tree, a ".git" file is a file like any other.
  workTree?.emit("change", ".git");
  gitDir?.emit("change", "HEAD");
  gitDir?.emit("change", "index.lock");
  commonDir?.emit("change", "packed-refs");
  commonDir?.emit("change", "objects");
  commonDir?.emit("change", "logs");
  expect(changes()).toBe(3);
});

test("a submodule watches its Git directory, which is also the common one, once, and all refs", () => {
  const { fake } = start({
    topLevel: "/home/user/project/library",
    gitDir: "/home/user/project/.git/modules/library",
    commonDir: "/home/user/project/.git/modules/library",
  });

  expect(
    fake.watchers.map(({ path: watched, options }) => [
      watched,
      options.recursive,
    ]),
  ).toEqual([
    ["/home/user/project/library", true],
    ["/home/user/project/.git/modules/library", false],
    ["/home/user/project/.git/modules/library/refs", true],
  ]);
});

test("in a linked worktree, a change of any ref is reported, but not its lock file", () => {
  for (const [location, pathApi, names] of [
    [
      WORKTREE,
      path.posix,
      ["remotes/origin/side", "heads/side", "logs/side", null],
    ],
    [WINDOWS_WORKTREE, path.win32, ["remotes\\origin\\side", "heads\\side"]],
  ] as const) {
    const { fake, changes } = start(location, fakeWatch(), pathApi);
    const refs = fake.watchers.at(-1);
    expect(refs?.path).toBe(pathApi.join(location.commonDir, "refs"));

    refs?.emit("rename", pathApi.join("remotes", "origin", "side.lock"));
    expect(changes()).toBe(0);
    for (const name of names) {
      refs?.emit("change", name);
    }
    expect(changes()).toBe(names.length);
  }
});

test("when the refs of a linked worktree cannot be watched, or no longer, the other watchers go on", () => {
  const refsFolder = "/home/user/project/.git/refs";
  const refused = start(
    WORKTREE,
    fakeWatch((watched) => watched === refsFolder),
  );
  const failed = start(WORKTREE);
  const refs = failed.fake.watchers.find(({ path: p }) => p === refsFolder);
  expect(refs).toBeDefined();
  refs?.fail(new Error("ENOSPC"));
  expect(refs?.closed).toBe(true);

  for (const { handle, fake, errors, changes } of [refused, failed]) {
    const others = fake.watchers.filter(({ path: p }) => p !== refsFolder);
    expect(handle?.recursive).toBe(true);
    expect(others.map(({ closed }) => closed)).toEqual([false, false, false]);
    others[0]?.emit("change", "file.txt");
    others[1]?.emit("change", "HEAD");
    others[2]?.emit("change", "packed-refs");
    expect(changes()).toBe(3);
    expect(errors).toEqual([]);
  }
});

test("without recursive watching, the top-level folder alone is watched", () => {
  const fake = fakeWatch((_path, options) => options.recursive);
  const { handle } = start(LOCATION, fake);

  expect(handle?.recursive).toBe(false);
  expect(fake.watchers).toHaveLength(1);
  expect(fake.watchers[0]?.options.recursive).toBe(false);
});

test("when the working tree cannot be watched at all, there is no watch", () => {
  const { handle } = start(
    LOCATION,
    fakeWatch(() => true),
  );

  expect(handle).toBeUndefined();
});

test("close stops every watcher and later events report nothing", () => {
  const { handle, fake, changes } = start({
    topLevel: "/home/user/feature",
    gitDir: "/home/user/project/.git/worktrees/feature",
    commonDir: "/home/user/project/.git",
  });

  handle?.close();
  handle?.close();

  expect(fake.watchers.every(({ closed }) => closed)).toBe(true);
  fake.watchers[0]?.emit("change", "file.txt");
  expect(changes()).toBe(0);
});

test("an error of the working tree watcher closes everything and is reported once", () => {
  const { fake, errors, changes } = start({
    topLevel: "/home/user/feature",
    gitDir: "/home/user/project/.git/worktrees/feature",
    commonDir: "/home/user/project/.git",
  });
  const failure = new Error("EPERM");

  fake.watchers[0]?.fail(failure);

  expect(errors).toEqual([failure]);
  expect(fake.watchers.every(({ closed }) => closed)).toBe(true);
  fake.watchers[1]?.emit("change", "HEAD");
  expect(changes()).toBe(0);
});

// Windows reports the deletion of a watched folder as an event that names the
// folder itself, again and again until its watcher is closed.
const WINDOWS_WORKTREE: RepositoryLocation = {
  topLevel: "C:\\Users\\user\\feature",
  gitDir: "C:\\Users\\user\\project\\.git\\worktrees\\feature",
  commonDir: "C:\\Users\\user\\project\\.git",
};

test("on Windows, the deletion of the working tree's folder closes everything and is reported once as an error", () => {
  const { fake, errors, changes } = start(
    WINDOWS_WORKTREE,
    fakeWatch(),
    path.win32,
  );
  const [workTree] = fake.watchers;

  workTree?.emit("rename", "\\\\?\\C:\\Users\\user\\feature");
  workTree?.emit("rename", "\\\\?\\C:\\Users\\user\\feature");

  expect(errors).toEqual([expect.any(Error)]);
  expect(changes()).toBe(0);
  expect(fake.watchers.every(({ closed }) => closed)).toBe(true);
});

test("on Windows, the deletion of a Git directory outside the working tree closes its watcher alone and is reported once as a change", () => {
  const { fake, errors, changes } = start(
    WINDOWS_WORKTREE,
    fakeWatch(),
    path.win32,
  );
  const [workTree, gitDir, commonDir] = fake.watchers;
  const deleted = "\\\\?\\C:\\Users\\user\\project\\.git\\worktrees\\feature";

  gitDir?.emit("rename", deleted);
  gitDir?.emit("rename", deleted);

  expect(changes()).toBe(1);
  expect(errors).toEqual([]);
  expect(gitDir?.closed).toBe(true);
  expect(workTree?.closed).toBe(false);
  expect(commonDir?.closed).toBe(false);
  workTree?.emit("change", "src\\main.ts");
  expect(changes()).toBe(2);
});
