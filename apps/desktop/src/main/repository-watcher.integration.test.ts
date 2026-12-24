// Watches real repositories with the system's `fs.watch` while the real `git`
// pushes: the status of a mounted repository is read again although the push
// changes nothing in its working tree.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpathSync, watch } from "node:fs";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createGitInspector } from "./git-inspector.ts";
import {
  createRepositoryService,
  type RepositoryService,
} from "./repositories.ts";
import {
  createSystemGitRunner,
  folderIdentity,
  isDirectory,
} from "./repository-system.ts";
import { watchRepository } from "./repository-watcher.ts";

const TIMEOUT = 120_000;
/** How long the status may take to change, on a slow computer too. */
const WAIT_MS = 60_000;

let root = "";
let environment: Record<string, string | undefined> = {};

/** Runs Git without a user or system configuration. */
function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-c", "protocol.file.allow=always", ...args], {
    cwd,
    env: environment,
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe"],
  });
}

async function commit(folder: string): Promise<void> {
  await appendFile(path.join(folder, "a.txt"), "more\n");
  git(folder, "commit", "--quiet", "--all", "-m", "change");
}

/** The commits ahead of the upstream that the service shows, if it shows any. */
function aheadOf(service: RepositoryService): number | null | undefined {
  const state = service.list().repositories[0]?.state;
  return state?.kind === "ready" ? state.branch.ahead : undefined;
}

/** Waits until the service shows `ahead` commits ahead of the upstream. */
async function untilAhead(
  service: RepositoryService,
  ahead: number,
): Promise<void> {
  if (aheadOf(service) === ahead) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      reject(
        new Error(
          `Expected ${String(ahead)} ahead, the service shows ${String(aheadOf(service))}.`,
        ),
      );
    }, WAIT_MS);
    const stop = service.onChange(() => {
      if (aheadOf(service) === ahead) {
        clearTimeout(timer);
        stop();
        resolve();
      }
    });
  });
}

beforeAll(async () => {
  // The real path, so that it matches what Git prints.
  root = realpathSync.native(
    await mkdtemp(path.join(tmpdir(), "mymandev-watch-")),
  );
  const home = path.join(root, "home");
  await mkdir(home);
  await writeFile(path.join(home, "empty.gitconfig"), "");
  environment = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)),
    ),
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(home, "empty.gitconfig"),
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };

  const project = path.join(root, "project");
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", "remote.git");
  git(root, "init", "--quiet", "--initial-branch=main", "project");
  await writeFile(path.join(project, "a.txt"), "a\n");
  git(project, "add", "--all");
  git(project, "commit", "--quiet", "-m", "init");
  git(project, "remote", "add", "origin", path.join(root, "remote.git"));
  git(project, "push", "--quiet", "-u", "origin", "main");
  git(project, "worktree", "add", "--quiet", "-b", "side", "../worktree");
  git(path.join(root, "worktree"), "push", "--quiet", "-u", "origin", "side");
  git(project, "submodule", "--quiet", "add", "../remote.git", "library");
}, TIMEOUT);

afterAll(async () => {
  if (root !== "") {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, TIMEOUT);

test.each([
  ["a linked worktree", "worktree"],
  ["a submodule", path.join("project", "library")],
])(
  "after a push from %s, the commits are no longer shown as ahead",
  async (_name, relative) => {
    const folder = path.join(root, relative);
    await commit(folder);
    const service = createRepositoryService({
      inspector: createGitInspector(createSystemGitRunner(environment), {
        pathApi: path,
        isDirectory,
      }),
      watch: (location, callbacks) =>
        watchRepository(location, callbacks, { watch, pathApi: path }),
      pathApi: path,
      caseInsensitivePaths: process.platform === "win32",
      newMountId: randomUUID,
      identityOf: folderIdentity,
    });
    try {
      expect(await service.mount(folder)).toMatchObject({
        outcome: "mounted",
      });
      await untilAhead(service, 1);

      git(folder, "push", "--quiet");

      await untilAhead(service, 0);
      expect(service.list().repositories[0]?.watching).toBe(true);
    } finally {
      service.close();
    }
  },
  TIMEOUT,
);
