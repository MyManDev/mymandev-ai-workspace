import path from "node:path";
import { expect, test } from "vitest";
import {
  REPOSITORY_LIMITS,
  RepositoryListSchema,
  type RepositoryList,
} from "../shared/ipc-contract.ts";
import type {
  GitInspector,
  InspectResult,
  LocateResult,
  RepositoryLocation,
} from "./git-inspector.ts";
import {
  createRepositoryService,
  STATUS_RETRY_BASE_MS,
  STATUS_RETRY_LIMIT,
  type FolderIdentity,
  type RepositoryServiceOptions,
  type Timers,
} from "./repositories.ts";
import type { RepositoryWatchCallbacks } from "./repository-watcher.ts";

const OID = "4398e47c585d12a2fa2d3d9f819a353092e8374c";

function ready(unstaged: number): InspectResult {
  return {
    kind: "ready",
    branch: {
      name: "main",
      commit: OID,
      upstream: null,
      ahead: null,
      behind: null,
    },
    changes: { staged: 0, unstaged, untracked: 0, conflicted: 0 },
    remotes: [],
  };
}

function locationOf(topLevel: string): RepositoryLocation {
  return {
    topLevel,
    gitDir: path.posix.join(topLevel, ".git"),
    commonDir: path.posix.join(topLevel, ".git"),
  };
}

/** Timers that run only when the test advances them. */
function fakeTimers() {
  let now = 1_000;
  let nextId = 1;
  const pending = new Map<number, { at: number; callback: () => void }>();
  const timers: Timers = {
    setTimeout: (callback, milliseconds) => {
      const id = nextId;
      nextId += 1;
      pending.set(id, { at: now + milliseconds, callback });
      return id;
    },
    clearTimeout: (handle) => {
      pending.delete(handle as number);
    },
    now: () => now,
  };
  return {
    timers,
    pending: () => pending.size,
    advance(milliseconds: number) {
      now += milliseconds;
      for (const [id, timer] of [...pending].sort(
        ([, a], [, b]) => a.at - b.at,
      )) {
        if (timer.at <= now) {
          pending.delete(id);
          timer.callback();
        }
      }
    },
  };
}

/** An inspector whose inspect calls the test settles one by one. */
function fakeInspector(locate: (folder: string) => LocateResult) {
  const inspections: {
    location: RepositoryLocation;
    signal: AbortSignal | undefined;
    resolve: (result: InspectResult) => void;
    reject: (error: unknown) => void;
  }[] = [];
  const inspector: GitInspector = {
    locate: async (folder) => locate(folder),
    inspect: (location, signal) =>
      new Promise((resolve, reject) => {
        inspections.push({ location, signal, resolve, reject });
      }),
  };
  return { inspector, inspections };
}

async function settle(): Promise<void> {
  for (let index = 0; index < 10; index += 1) {
    await Promise.resolve();
  }
}

function setup(
  overrides: Partial<RepositoryServiceOptions> = {},
  locate: (folder: string) => LocateResult = (folder) => ({
    kind: "repository",
    location: locationOf(folder),
  }),
) {
  const clock = fakeTimers();
  const fake = fakeInspector(locate);
  const watches: {
    location: RepositoryLocation;
    callbacks: RepositoryWatchCallbacks;
    closed: number;
  }[] = [];
  const errors: string[] = [];
  let ids = 0;
  const service = createRepositoryService({
    inspector: fake.inspector,
    watch: (location, callbacks) => {
      const watch = { location, callbacks, closed: 0 };
      watches.push(watch);
      return {
        recursive: true,
        close: () => {
          watch.closed += 1;
        },
      };
    },
    pathApi: path.posix,
    caseInsensitivePaths: false,
    newMountId: () => {
      ids += 1;
      return `0b9e2f7c-5d0a-4c8e-9f3b-${String(ids).padStart(12, "0")}`;
    },
    identityOf: async () => "1:1",
    timers: clock.timers,
    quietMs: 300,
    maxWaitMs: 2_000,
    onError: (message) => errors.push(message),
    ...overrides,
  });
  const lists: RepositoryList[] = [];
  service.onChange((list) => lists.push(list));
  return { service, clock, ...fake, watches, errors, lists };
}

test("mounting reads the repository, watches it, and publishes each change", async () => {
  const { service, inspections, watches, lists } = setup();

  const result = await service.mount("/home/user/project");

  expect(result).toEqual({
    outcome: "mounted",
    mountId: "0b9e2f7c-5d0a-4c8e-9f3b-000000000001",
  });
  expect(watches.map(({ location }) => location)).toEqual([
    locationOf("/home/user/project"),
  ]);
  expect(service.list()).toEqual({
    revision: 1,
    repositories: [
      {
        mountId: "0b9e2f7c-5d0a-4c8e-9f3b-000000000001",
        name: "project",
        path: "/home/user/project",
        watching: true,
        state: { kind: "loading" },
      },
    ],
  });
  expect(inspections).toHaveLength(1);

  inspections[0]?.resolve(ready(1));
  await settle();

  expect(lists.map(({ revision }) => revision)).toEqual([1, 2]);
  expect(lists[1]?.repositories[0]?.state).toEqual(ready(1));
  for (const list of lists) {
    expect(RepositoryListSchema.parse(list)).toEqual(list);
  }
});

test("a file change refreshes the status after a quiet period, once for a burst", async () => {
  const { service, clock, inspections, watches, lists } = setup();
  await service.mount("/home/user/project");
  inspections[0]?.resolve(ready(0));
  await settle();

  for (let index = 0; index < 5; index += 1) {
    watches[0]?.callbacks.onChange();
    clock.advance(100);
  }
  expect(inspections).toHaveLength(1);
  clock.advance(300);
  expect(inspections).toHaveLength(2);
  inspections[1]?.resolve(ready(3));
  await settle();

  expect(lists.at(-1)?.repositories[0]?.state).toEqual(ready(3));
});

test("continuous changes still refresh at the latest after the maximum wait", async () => {
  const { service, clock, inspections, watches } = setup();
  await service.mount("/home/user/project");
  inspections[0]?.resolve(ready(0));
  await settle();

  for (let elapsed = 0; elapsed < 2_000; elapsed += 100) {
    watches[0]?.callbacks.onChange();
    clock.advance(100);
  }

  expect(inspections).toHaveLength(2);
});

test("a change during a refresh refreshes once more afterwards, never in parallel", async () => {
  const { service, clock, inspections, watches } = setup();
  await service.mount("/home/user/project");

  watches[0]?.callbacks.onChange();
  clock.advance(300);
  watches[0]?.callbacks.onChange();
  clock.advance(300);
  expect(inspections).toHaveLength(1);

  inspections[0]?.resolve(ready(1));
  await settle();
  expect(inspections).toHaveLength(2);
  inspections[1]?.resolve(ready(2));
  await settle();
  expect(inspections).toHaveLength(2);
});

test("an unchanged status publishes nothing", async () => {
  const { service, clock, inspections, watches, lists } = setup();
  await service.mount("/home/user/project");
  inspections[0]?.resolve(ready(1));
  await settle();
  const published = lists.length;

  watches[0]?.callbacks.onChange();
  clock.advance(300);
  inspections[1]?.resolve(ready(1));
  await settle();

  expect(lists).toHaveLength(published);
});

test("unmounting stops watching, cancels Git, drops a late result, and publishes", async () => {
  const { service, clock, inspections, watches, lists } = setup();
  const result = await service.mount("/home/user/project");
  if (result.outcome !== "mounted") {
    throw new Error("expected a mount");
  }
  watches[0]?.callbacks.onChange();

  expect(service.unmount(result.mountId)).toBe(true);
  expect(service.unmount(result.mountId)).toBe(false);
  expect(watches[0]?.closed).toBe(1);
  expect(inspections[0]?.signal?.aborted).toBe(true);
  expect(clock.pending()).toBe(0);
  expect(service.list().repositories).toEqual([]);
  expect(lists.at(-1)?.repositories).toEqual([]);

  const count = lists.length;
  inspections[0]?.resolve(ready(5));
  watches[0]?.callbacks.onChange();
  clock.advance(5_000);
  await settle();
  expect(lists).toHaveLength(count);
  expect(inspections).toHaveLength(1);
});

test("refusals of the inspector pass through, and nothing is watched", async () => {
  const { service, watches, lists } = setup({}, () => ({
    kind: "refused",
    reason: "not-a-repository",
  }));

  expect(await service.mount("/home/user/notes")).toEqual({
    outcome: "refused",
    reason: "not-a-repository",
  });
  expect(watches).toEqual([]);
  expect(lists).toEqual([]);
});

test("a path that is relative, too long, or contains NUL is refused before Git runs", async () => {
  let located = 0;
  const { service } = setup({}, (folder) => {
    located += 1;
    return { kind: "repository", location: locationOf(folder) };
  });

  for (const folder of [
    "relative/project",
    "",
    `/${"x".repeat(REPOSITORY_LIMITS.path)}`,
    "/home/user/pro\0ject",
  ]) {
    expect(await service.mount(folder)).toEqual({
      outcome: "refused",
      reason: "unsupported-path",
    });
  }
  expect(located).toBe(0);
});

test("the same repository is mounted once, also through another folder name", async () => {
  const { service } = setup({}, () => ({
    kind: "repository",
    location: locationOf("/home/user/project"),
  }));

  expect((await service.mount("/home/user/project")).outcome).toBe("mounted");
  expect(await service.mount("/home/user/link-to-project")).toEqual({
    outcome: "refused",
    reason: "already-mounted",
  });
});

test("where paths ignore case, a repository in another case is the same", async () => {
  const { service } = setup(
    { caseInsensitivePaths: true, pathApi: path.win32 },
    (folder) => ({
      kind: "repository",
      location: {
        topLevel: folder,
        gitDir: path.win32.join(folder, ".git"),
        commonDir: path.win32.join(folder, ".git"),
      },
    }),
  );

  expect((await service.mount("C:\\Users\\user\\Project")).outcome).toBe(
    "mounted",
  );
  expect(service.list().repositories[0]).toMatchObject({
    name: "Project",
    path: "C:\\Users\\user\\Project",
  });
  expect(await service.mount("c:\\users\\user\\project")).toEqual({
    outcome: "refused",
    reason: "already-mounted",
  });
});

test("folderOf gives a mount's top-level and common Git folders as Git reported them, and mountOf finds the mount by its folder", async () => {
  const { service } = setup({}, (folder) => ({
    kind: "repository",
    // A control character is replaced in the list, never in the folder.
    location: {
      topLevel: `${folder}\u0007`,
      gitDir: "/home/user/main/.git/worktrees/project",
      commonDir: "/home/user/main/.git",
    },
  }));
  const result = await service.mount("/home/user/project");
  const mountId = result.outcome === "mounted" ? result.mountId : "";

  expect(service.folderOf(mountId)).toEqual({
    topLevel: "/home/user/project\u0007",
    commonDir: "/home/user/main/.git",
    available: true,
  });
  expect(Object.isFrozen(service.folderOf(mountId))).toBe(true);
  expect(service.list().repositories[0]?.path).toBe("/home/user/project\uFFFD");
  expect(service.mountOf("/home/user/project\u0007")).toBe(mountId);
  // Another case is another folder where paths keep case.
  expect(service.mountOf("/home/user/Project\u0007")).toBeUndefined();
  expect(service.mountOf("/home/user/project")).toBeUndefined();
  expect(service.folderOf("0b9e2f7c-5d0a-4c8e-9f3b-000000000099")).toBe(
    undefined,
  );
  expect(service.folderOf(7 as never)).toBeUndefined();
  expect(service.mountOf(7 as never)).toBeUndefined();

  service.unmount(mountId);
  expect(service.folderOf(mountId)).toBeUndefined();
  expect(service.mountOf("/home/user/project\u0007")).toBeUndefined();
});

test("where paths ignore case, mountOf finds a mount in another case", async () => {
  const { service } = setup(
    { caseInsensitivePaths: true, pathApi: path.win32 },
    (folder) => ({
      kind: "repository",
      location: {
        topLevel: folder,
        gitDir: path.win32.join(folder, ".git"),
        commonDir: path.win32.join(folder, ".git"),
      },
    }),
  );
  const result = await service.mount("C:\\Users\\user\\Project");
  const mountId = result.outcome === "mounted" ? result.mountId : "";

  expect(service.mountOf("c:\\users\\user\\project")).toBe(mountId);
  expect(service.mountOf("C:\\USERS\\User\\PROJECT")).toBe(mountId);
  expect(service.folderOf(mountId)?.topLevel).toBe("C:\\Users\\user\\Project");
});

test("folderOf reports a mount whose state is unavailable as not available, and available again after a read that succeeds", async () => {
  const { service, inspections, watches } = setup();
  const result = await service.mount("/home/user/project");
  const mountId = result.outcome === "mounted" ? result.mountId : "";
  // Loading counts as available: nothing failed yet.
  expect(service.folderOf(mountId)?.available).toBe(true);

  inspections[0]?.resolve({ kind: "unavailable", problem: "missing" });
  await settle();
  expect(service.folderOf(mountId)?.available).toBe(false);

  watches[0]?.callbacks.onError(new Error("EPERM"));
  inspections[1]?.resolve(ready(0));
  await settle();
  expect(service.folderOf(mountId)?.available).toBe(true);
});

test("no more than the limit of repositories is mounted", async () => {
  const { service } = setup();

  for (let index = 0; index < REPOSITORY_LIMITS.mounted; index += 1) {
    expect((await service.mount(`/repos/r${index}`)).outcome).toBe("mounted");
  }
  expect(await service.mount("/repos/one-more")).toEqual({
    outcome: "refused",
    reason: "limit",
  });
  expect(RepositoryListSchema.safeParse(service.list()).success).toBe(true);
});

test("a repository that cannot be watched is still mounted, marked as not watching", async () => {
  const { service } = setup({ watch: () => undefined });

  await service.mount("/home/user/project");

  expect(service.list().repositories[0]?.watching).toBe(false);
});

test("a watcher error stops watching, publishes it, and refreshes the status", async () => {
  const { service, inspections, watches, lists, errors } = setup();
  await service.mount("/home/user/project");
  inspections[0]?.resolve(ready(0));
  await settle();

  watches[0]?.callbacks.onError(new Error("EPERM"));
  await settle();

  expect(errors).toEqual(["Watching a repository failed."]);
  expect(watches[0]?.closed).toBe(1);
  expect(lists.at(-1)?.repositories[0]?.watching).toBe(false);
  expect(inspections).toHaveLength(2);
  inspections[1]?.resolve({ kind: "unavailable", problem: "missing" });
  await settle();
  expect(lists.at(-1)?.repositories[0]?.state).toEqual({
    kind: "unavailable",
    problem: "missing",
  });
});

test("an inspector that throws marks the repository as failed", async () => {
  const { service, inspections, lists, errors } = setup();
  await service.mount("/home/user/project");

  inspections[0]?.reject(new Error("boom"));
  await settle();

  expect(lists.at(-1)?.repositories[0]?.state).toEqual({
    kind: "unavailable",
    problem: "failed",
  });
  expect(errors).toEqual(["Reading a repository failed."]);
});

test("a read that took too long or failed is tried again after a wait, without a file change", async () => {
  for (const problem of ["timeout", "failed"] as const) {
    const { service, clock, inspections, lists } = setup();
    const result = await service.mount("/home/user/project");
    const mountId = result.outcome === "mounted" ? result.mountId : "";
    inspections[0]?.resolve({ kind: "unavailable", problem });
    await settle();
    expect(service.folderOf(mountId)?.available).toBe(false);

    clock.advance(STATUS_RETRY_BASE_MS - 1);
    expect(inspections).toHaveLength(1);
    clock.advance(1);
    expect(inspections).toHaveLength(2);
    inspections[1]?.resolve(ready(2));
    await settle();

    expect(lists.at(-1)?.repositories[0]?.state).toEqual(ready(2));
    expect(service.folderOf(mountId)?.available).toBe(true);
    expect(clock.pending()).toBe(0);
  }
});

test("the wait doubles with each read that fails in a row, and the retries end after a limit until a file changes", async () => {
  const { service, clock, inspections, watches } = setup();
  await service.mount("/home/user/project");
  const fail = async () => {
    inspections.at(-1)?.resolve({ kind: "unavailable", problem: "timeout" });
    await settle();
  };
  const failThroughEveryRetry = async () => {
    for (let retry = 0; retry < STATUS_RETRY_LIMIT; retry += 1) {
      const count = inspections.length;
      await fail();
      clock.advance(STATUS_RETRY_BASE_MS * 2 ** retry - 1);
      expect(inspections).toHaveLength(count);
      clock.advance(1);
      expect(inspections).toHaveLength(count + 1);
    }
    await fail();
    expect(clock.pending()).toBe(0);
  };

  await failThroughEveryRetry();

  // A file change reads the status, and the retries start again.
  watches[0]?.callbacks.onChange();
  clock.advance(300);
  await failThroughEveryRetry();
});

test("the read after a failure of the watching is tried again, also when the retries had ended", async () => {
  const { service, clock, inspections, watches } = setup();
  await service.mount("/home/user/project");
  const fail = async () => {
    inspections.at(-1)?.resolve({ kind: "unavailable", problem: "timeout" });
    await settle();
  };
  for (let retry = 0; retry < STATUS_RETRY_LIMIT; retry += 1) {
    await fail();
    clock.advance(STATUS_RETRY_BASE_MS * 2 ** retry);
  }
  await fail();
  expect(clock.pending()).toBe(0);
  const count = inspections.length;

  watches[0]?.callbacks.onError(new Error("EPERM"));
  expect(inspections).toHaveLength(count + 1);
  await fail();
  clock.advance(STATUS_RETRY_BASE_MS);

  expect(inspections).toHaveLength(count + 2);
});

test("a file change during the wait reads the status after the quiet period, in place of the retry", async () => {
  const { service, clock, inspections, watches } = setup();
  await service.mount("/home/user/project");
  inspections[0]?.resolve({ kind: "unavailable", problem: "timeout" });
  await settle();

  watches[0]?.callbacks.onChange();
  clock.advance(300);
  expect(inspections).toHaveLength(2);
  inspections[1]?.resolve(ready(0));
  await settle();
  clock.advance(60 * 60_000);

  expect(inspections).toHaveLength(2);
});

test("unmounting and closing end the wait for a retry", async () => {
  for (const end of ["unmount", "close"] as const) {
    const { service, clock, inspections } = setup();
    const result = await service.mount("/home/user/project");
    inspections[0]?.resolve({ kind: "unavailable", problem: "timeout" });
    await settle();
    expect(clock.pending()).toBe(1);

    if (end === "unmount" && result.outcome === "mounted") {
      service.unmount(result.mountId);
    } else {
      service.close();
    }
    expect(clock.pending()).toBe(0);
    clock.advance(60 * 60_000);

    expect(inspections).toHaveLength(1);
  }
});

test("a problem that waiting does not solve is not tried again", async () => {
  for (const problem of ["missing", "untrusted", "too-large"] as const) {
    const { service, clock, inspections } = setup();
    await service.mount("/home/user/project");
    inspections[0]?.resolve({ kind: "unavailable", problem });
    await settle();

    expect(clock.pending()).toBe(0);
  }
});

test("names and paths are made safe to show", async () => {
  const bidi = String.fromCodePoint(0x202e);
  const { service } = setup();

  await service.mount(`/home/user/evil${bidi}txt.exe`);

  const [repository] = service.list().repositories;
  expect(repository?.name).toBe(`evil${String.fromCodePoint(0xfffd)}txt.exe`);
  expect(repository?.path).not.toContain(bidi);
});

test("close stops every watcher, cancels Git, and refuses later mounts", async () => {
  const { service, inspections, watches, lists } = setup();
  await service.mount("/repos/a");
  await service.mount("/repos/b");
  const count = lists.length;

  service.close();

  expect(watches.map(({ closed }) => closed)).toEqual([1, 1]);
  expect(inspections.every(({ signal }) => signal?.aborted === true)).toBe(
    true,
  );
  expect(service.list().repositories).toEqual([]);
  expect(await service.mount("/repos/c")).toEqual({
    outcome: "refused",
    reason: "failed",
  });
  expect(lists).toHaveLength(count);
});

test("a listener that throws is reported and stops nothing", async () => {
  const { service, errors } = setup();
  service.onChange(() => {
    throw new Error("listener");
  });
  const seen: number[] = [];
  service.onChange((list) => seen.push(list.revision));

  await service.mount("/home/user/project");

  expect(errors).toEqual(["A repository list listener failed."]);
  expect(seen).toEqual([1]);
});

/** A service with one mount that was read, whose folder the test replaces. */
async function mountedFolder(atMount: FolderIdentity) {
  let identity = atMount;
  const context = setup({
    identityOf: async () => identity,
  });
  await context.service.mount("/home/user/project");
  context.inspections[0]?.resolve(ready(0));
  await settle();
  return {
    ...context,
    replaceFolder: (next: FolderIdentity) => {
      identity = next;
    },
  };
}

test("a check that finds another folder at a mount's path ends the watching and reads the status there", async () => {
  const { service, inspections, watches, lists, replaceFolder } =
    await mountedFolder("1:1");

  replaceFolder("1:2");
  await service.checkFolders();

  expect(watches[0]?.closed).toBe(1);
  expect(lists.at(-1)?.repositories[0]?.watching).toBe(false);
  expect(inspections).toHaveLength(2);
  inspections[1]?.resolve(ready(4));
  await settle();
  expect(lists.at(-1)?.repositories[0]).toMatchObject({
    watching: false,
    state: ready(4),
  });
});

test("the read after a check that finds another folder is tried again, also when the retries had ended", async () => {
  const { service, clock, inspections, watches, replaceFolder } =
    await mountedFolder("1:1");
  const fail = async () => {
    inspections.at(-1)?.resolve({ kind: "unavailable", problem: "timeout" });
    await settle();
  };
  watches[0]?.callbacks.onChange();
  clock.advance(300);
  for (let retry = 0; retry < STATUS_RETRY_LIMIT; retry += 1) {
    await fail();
    clock.advance(STATUS_RETRY_BASE_MS * 2 ** retry);
  }
  await fail();
  expect(clock.pending()).toBe(0);
  const count = inspections.length;

  replaceFolder("1:2");
  await service.checkFolders();
  expect(inspections).toHaveLength(count + 1);
  await fail();
  clock.advance(STATUS_RETRY_BASE_MS);

  expect(inspections).toHaveLength(count + 2);
});

test("a check that finds the same folder changes nothing", async () => {
  const { service, inspections, watches, lists } = await mountedFolder("1:1");
  const published = lists.length;

  await service.checkFolders();

  expect(watches[0]?.closed).toBe(0);
  expect(inspections).toHaveLength(1);
  expect(lists).toHaveLength(published);
});

test("the status of a folder that is gone is read once, and again when a folder is back at the path", async () => {
  const { service, inspections, lists, replaceFolder } =
    await mountedFolder("1:1");

  replaceFolder(null);
  await service.checkFolders();
  inspections[1]?.resolve({ kind: "unavailable", problem: "missing" });
  await settle();
  await service.checkFolders();
  await settle();
  expect(inspections).toHaveLength(2);

  replaceFolder("1:3");
  await service.checkFolders();
  expect(inspections).toHaveLength(3);
  inspections[2]?.resolve(ready(1));
  await settle();
  expect(lists.at(-1)?.repositories[0]?.state).toEqual(ready(1));
});

test("every check reads a repository that is not watched, unless a read already runs or is due", async () => {
  const { service, clock, inspections, lists, replaceFolder } =
    await mountedFolder("1:1");

  // The new repository is still being made at the first check.
  replaceFolder("1:2");
  await service.checkFolders();
  await service.checkFolders();
  expect(inspections).toHaveLength(2);
  inspections[1]?.resolve({ kind: "unavailable", problem: "missing" });
  await settle();

  await service.checkFolders();
  expect(inspections).toHaveLength(3);
  inspections[2]?.resolve(ready(0));
  await settle();

  await service.checkFolders();
  expect(inspections).toHaveLength(4);
  inspections[3]?.resolve({ kind: "unavailable", problem: "timeout" });
  await settle();

  // The retry of the read that failed is due.
  await service.checkFolders();
  expect(inspections).toHaveLength(4);
  clock.advance(STATUS_RETRY_BASE_MS);
  inspections[4]?.resolve(ready(7));
  await settle();

  expect(inspections).toHaveLength(5);
  expect(lists.at(-1)?.repositories[0]).toMatchObject({
    watching: false,
    state: ready(7),
  });
});

test("a repository that was missing at the last read is read again once the same folder is back, and stays watched", async () => {
  const { service, clock, inspections, watches, lists } =
    await mountedFolder("1:1");
  watches[0]?.callbacks.onChange();
  clock.advance(300);
  inspections[1]?.resolve({ kind: "unavailable", problem: "missing" });
  await settle();

  await service.checkFolders();
  inspections[2]?.resolve(ready(3));
  await settle();
  await service.checkFolders();

  expect(inspections).toHaveLength(3);
  expect(lists.at(-1)?.repositories[0]).toMatchObject({
    watching: true,
    state: ready(3),
  });
});

test("a check compares the folder of each mount", async () => {
  let second = "2:1";
  const { service, inspections, watches } = setup({
    identityOf: async (folder) =>
      folder === "/home/user/second" ? second : "1:1",
  });
  for (const folder of ["/home/user/first", "/home/user/second"]) {
    await service.mount(folder);
    inspections.at(-1)?.resolve(ready(0));
    await settle();
  }

  second = "2:2";
  await service.checkFolders();

  expect(watches.map(({ closed }) => closed)).toEqual([0, 1]);
  expect(inspections).toHaveLength(3);
  expect(inspections[2]?.location).toEqual(locationOf("/home/user/second"));
});

test("a check that finds no folder ends the watching, also when the folder could not be read at the mount", async () => {
  const { service, inspections, watches, replaceFolder } =
    await mountedFolder(undefined);

  replaceFolder(null);
  await service.checkFolders();

  expect(watches[0]?.closed).toBe(1);
  expect(inspections).toHaveLength(2);
});

test("a check that cannot read a folder changes nothing, and one that could not be read at the mount is compared from its first check on", async () => {
  const { service, inspections, watches, replaceFolder } =
    await mountedFolder(undefined);

  replaceFolder("1:1");
  await service.checkFolders();
  replaceFolder(undefined);
  await service.checkFolders();
  replaceFolder("1:1");
  await service.checkFolders();
  await settle();
  expect(watches[0]?.closed).toBe(0);
  expect(inspections).toHaveLength(1);

  replaceFolder("1:2");
  await service.checkFolders();
  expect(watches[0]?.closed).toBe(1);
  expect(inspections).toHaveLength(2);
});

test("a check that is still running is not started again, and one that ends after the unmount changes nothing", async () => {
  const waiting: ((identity: FolderIdentity) => void)[] = [];
  let mounted = false;
  const { service, inspections, lists } = setup({
    identityOf: () =>
      mounted
        ? new Promise((resolve) => waiting.push(resolve))
        : Promise.resolve("1:1"),
  });
  const result = await service.mount("/home/user/project");
  mounted = true;

  const check = service.checkFolders();
  await service.checkFolders();
  expect(waiting).toHaveLength(1);
  if (result.outcome === "mounted") {
    service.unmount(result.mountId);
  }
  const published = lists.length;
  waiting[0]?.("1:2");
  await check;

  expect(inspections).toHaveLength(1);
  expect(lists).toHaveLength(published);
});
