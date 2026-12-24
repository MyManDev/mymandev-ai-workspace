// The file list from Git's index on real repositories with the real `git`,
// in temporary folders that each test removes, through the context builder:
// what is tracked and what is not, the rules of the walk, the same answer as
// the walk where Git tracks everything, the walk where there is no
// repository to ask, and a repository whose configuration names programs.
// The unit test (`tracked-files.test.ts`) covers the arguments, every
// failure, and every form of the output.
import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  ChatMessage,
  MessageId,
  ProjectId,
  RepositoryId,
  WorkspaceId,
} from "@mymandev/protocol";
import { afterEach, expect, test, vi } from "vitest";
import { createRunContextBuilder } from "../agents/run-context.ts";
import type { EnforcementRecord, HeldRun } from "../permissions/enforcement.ts";
import {
  buildGitEnvironment,
  createGitRunner,
  type ExecFileFunction,
  findGitExecutable,
} from "../git-process.ts";
import { createGitExecFile } from "../git-exec.ts";
import { isExecutableFile } from "../repository-system.ts";
import { createSystemKillProcessTree } from "../shell-process.ts";
import { createSystemReadToolFileSystem } from "./read-tools.ts";
import {
  createRepositoryWalkLister,
  type RepositoryFileLister,
  type RepositoryFileListOutcome,
} from "./repository-files.ts";
import { createTrackedFilesLister } from "./tracked-files.ts";

// These tests start real processes on the real file system: on a busy
// machine a single one can take seconds, where nothing is wrong. The bound
// is generous enough that only a test that hangs reaches it.
vi.setConfig({ testTimeout: 60_000 });

const REPOSITORY_ID = "0192f0a0-7b3c-7d4e-8f50-000000000009" as RepositoryId;
const PROJECT_ID = "0192f0a0-7b3c-7d4e-8f50-000000000006" as ProjectId;
const WORKSPACE_ID = "0192f0a0-7b3c-7d4e-8f50-000000000007" as WorkspaceId;
const MESSAGE_ID = "0192f0a0-7b3c-7d4e-8f50-00000000000c" as MessageId;
const AGENT_ID = "0192f0a0-7b3c-7d4e-8f50-000000000002";
const RUN: HeldRun = Object.freeze({
  runId: "0192f0a0-7b3c-7d4e-8f50-000000000001",
  agentId: AGENT_ID,
  hostDeviceId: "0192f0a0-7b3c-7d4e-8f50-000000000004",
  repositoryId: REPOSITORY_ID,
  providerConnectionId: null,
}) as HeldRun;
const MESSAGE = {
  id: MESSAGE_ID,
  projectId: PROJECT_ID,
  seq: 1,
  author: { kind: "member", memberId: "0192f0a0-7b3c-7d4e-8f50-00000000000d" },
  body: "List the files.",
  createdAt: "2026-12-23T11:00:00.000Z",
} as ChatMessage;

const bases: string[] = [];

afterEach(async () => {
  for (const base of bases.splice(0)) {
    await rm(base, { recursive: true, force: true });
  }
});

interface Layout {
  readonly base: string;
  readonly home: string;
  readonly repo: string;
}

/** A temporary folder with an empty Git home and a folder `repo`. */
async function layout(): Promise<Layout> {
  // The real path, so that it matches what Git and the checks read (macOS
  // links /var to /private/var, Windows may give a short 8.3 name).
  const base = realpathSync.native(
    await mkdtemp(path.join(tmpdir(), "mymandev-tracked-files-")),
  );
  bases.push(base);
  const home = path.join(base, "home");
  const repo = path.join(base, "repo");
  await mkdir(home);
  await mkdir(repo);
  await writeFile(path.join(home, ".gitconfig"), "");
  return { base, home, repo };
}

/** Runs Git for the setup, without a user or system configuration. */
function git(cwd: string, home: string, ...args: string[]): string {
  const environment: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^GIT_/i.test(name)) {
      environment[name] = value;
    }
  }
  return execFileSync("git", args, {
    cwd,
    env: {
      ...environment,
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: home,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
    },
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function write(repo: string, files: readonly string[]): Promise<void> {
  for (const folder of new Set(files.map((file) => path.dirname(file)))) {
    await mkdir(path.join(repo, folder), { recursive: true });
  }
  for (const file of files) {
    await writeFile(path.join(repo, file), "x\n");
  }
}

/** For a commit of the setup, without a maintenance in the background. */
const COMMITTER = [
  "-c",
  "user.name=T",
  "-c",
  "user.email=t@example.invalid",
  "-c",
  "maintenance.auto=false",
];

const walkLister = createRepositoryWalkLister({
  files: createSystemReadToolFileSystem(),
});

/** The lister as `index.ts` builds it, with the test's empty Git home. */
function trackedLister(
  home: string,
  options: {
    readonly environment?: Readonly<Record<string, string>>;
    readonly searchPath?: string;
    readonly run?: ExecFileFunction;
  } = {},
): { readonly list: RepositoryFileLister; readonly walks: () => number } {
  const source: Record<string, string | undefined> = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: home,
  };
  if (options.searchPath !== undefined) {
    for (const name of Object.keys(source)) {
      if (name.toUpperCase() === "PATH") {
        delete source[name];
      }
    }
    source["PATH"] = options.searchPath;
  }
  let walks = 0;
  return {
    list: createTrackedFilesLister({
      runner: createGitRunner({
        execFile: options.run ?? execFile,
        environment: {
          ...buildGitEnvironment(source, process.platform),
          ...options.environment,
        },
        locateGit: () =>
          findGitExecutable(source, process.platform, path, isExecutableFile),
      }),
      files: createSystemReadToolFileSystem(),
      fallback: (context) => {
        walks += 1;
        return walkLister(context);
      },
    }),
    walks: () => walks,
  };
}

async function identityOf(folder: string) {
  const stats = await lstat(folder, { bigint: true });
  return { dev: stats.dev.toString(), ino: stats.ino.toString() };
}

async function listIn(
  list: RepositoryFileLister,
  folder: string,
): Promise<RepositoryFileListOutcome> {
  return list({
    folder,
    folderIdentity: await identityOf(folder),
    signal: new AbortController().signal,
  });
}

/** The repository part of a context that is built with `list`. */
async function contextOf(list: RepositoryFileLister, repo: string) {
  const records: EnforcementRecord[] = [];
  const result = await createRunContextBuilder({
    recorder: {
      record: (entry) => {
        records.push(entry);
      },
    },
    now: () => new Date("2026-12-23T12:00:00.000Z"),
    account: {
      readWorkspaceData: (async () => ({
        ok: true,
        value: { message: MESSAGE },
      })) as never,
    },
    resolveFolder: async (repositoryId) => ({
      ok: true,
      repositoryId,
      folder: repo,
      identity: await identityOf(repo),
    }),
    listFiles: list,
  }).build({
    run: RUN,
    workspaceId: WORKSPACE_ID,
    projectId: PROJECT_ID,
    inputMessageId: MESSAGE_ID,
    check: () => ({
      allowed: true,
      request: {
        agentId: AGENT_ID,
        capability: "repo.read",
        repositoryId: REPOSITORY_ID,
      } as never,
      end: () => undefined,
    }),
    signal: new AbortController().signal,
  });
  if (!result.ok) {
    throw new Error("the build failed");
  }
  return { repository: result.context.repository, records };
}

test("the context lists the files that Git tracks: hidden names, but no secret name, no link, no submodule, no skipped folder, and nothing untracked or ignored", async () => {
  const { home, repo } = await layout();
  git(repo, home, "init", "-q");
  await write(repo, [
    ".github/ci.yml",
    ".gitignore",
    ".env",
    ".env.example",
    "README.md",
    "build/x.o",
    "certs/server.pem",
    "docs/\u00fcber uns.md",
    "node_modules/dep/index.js",
    "src/a.ts",
    "src/build/generated.ts",
    "src/deleted.ts",
    "src/out",
  ]);
  await writeFile(path.join(repo, ".gitignore"), "ignored.log\n");
  git(repo, home, "add", "--all", "--force");
  // A link and a submodule, as entries of the index, on every system.
  const target = path.join(repo, "README.md");
  const object = git(repo, home, "hash-object", "-w", target).trim();
  for (const [mode, name] of [
    ["120000", "link"],
    ["160000", "vendor/module"],
  ]) {
    git(
      repo,
      home,
      "update-index",
      "--add",
      "--cacheinfo",
      `${mode},${object},${name}`,
    );
  }
  // What the index does not know, or still knows.
  await write(repo, ["ignored.log", "src/untracked.ts"]);
  await rm(path.join(repo, "src/deleted.ts"));

  const { list, walks } = trackedLister(home);
  const { repository, records } = await contextOf(list, repo);
  expect(repository).toEqual({
    included: true,
    repositoryId: REPOSITORY_ID,
    files: [
      ".env.example",
      ".github/ci.yml",
      ".gitignore",
      "README.md",
      "docs/\u00fcber uns.md",
      "src/a.ts",
      "src/deleted.ts",
      "src/out",
    ],
    truncated: false,
  });
  expect(walks()).toBe(0);
  // The folders that hold the files: the repository's own, `.github`,
  // `docs`, and `src`.
  expect(records).toEqual([
    expect.objectContaining({
      kind: "context_walk",
      result: "ok",
      files: 8,
      folders: 4,
      truncated: false,
    }),
  ]);
});

test("where Git tracks every file, the list is the one of the walk", async () => {
  const { home, repo } = await layout();
  git(repo, home, "init", "-q");
  await write(repo, [
    ".github/ci.yml",
    ".env",
    "README.md",
    "a-b/x.txt",
    "a/x.txt",
    "a/z/deep.txt",
    "dist/app.js",
    "src/a.ts",
    "src/out",
    "zz.txt",
  ]);
  git(repo, home, "add", "--all");
  const { list, walks } = trackedLister(home);
  const whole = await listIn(list, repo);
  expect(whole).toMatchObject({ ok: true, folders: 6, truncated: false });
  expect(whole).toEqual(await listIn(walkLister, repo));
  expect(walks()).toBe(0);
});

test("a repository without a commit and without a staged file gives an empty list", async () => {
  const { home, repo } = await layout();
  git(repo, home, "init", "-q");
  await write(repo, ["untracked.txt"]);
  const { list, walks } = trackedLister(home);
  expect((await contextOf(list, repo)).repository).toMatchObject({
    included: true,
    files: [],
    truncated: false,
  });
  expect(walks()).toBe(0);
});

test("the walk answers for a folder that is no repository, also inside a repository, and without a Git", async () => {
  const { base, home, repo } = await layout();
  await write(repo, ["src/a.ts", ".env"]);
  const walked = { ok: true, files: ["src/a.ts"], folders: 2 };

  const plain = trackedLister(home);
  expect(await listIn(plain.list, repo)).toMatchObject(walked);
  expect(plain.walks()).toBe(1);

  // The folder above is a repository that tracks other names in it.
  git(base, home, "init", "-q");
  await write(repo, ["gone.ts"]);
  git(base, home, "add", "repo/gone.ts");
  await rm(path.join(repo, "gone.ts"));
  expect(await listIn(plain.list, repo)).toMatchObject(walked);
  expect(plain.walks()).toBe(2);

  // A repository, and a `PATH` that names no Git.
  git(repo, home, "init", "-q");
  const without = trackedLister(home, { searchPath: home });
  expect(await listIn(without.list, repo)).toMatchObject(walked);
  expect(without.walks()).toBe(1);
});

test("a repository in a folder that Windows starts no process in has its list too", async () => {
  const { base, home, repo } = await layout();
  git(repo, home, "init", "-q");
  await write(repo, ["README.md", "src/index.ts"]);
  git(repo, home, "add", "--all");
  // Its path has more than 259 characters. With its usual settings, Windows
  // starts no Git there, so the walk answers; elsewhere Git does.
  const parent = path.join(base, "a".repeat(200), "b".repeat(60));
  await mkdir(parent, { recursive: true });
  const long = path.join(parent, "repo");
  await rename(repo, long);
  // Git is started as the application starts it.
  const run = createGitExecFile({
    spawn,
    killTree: createSystemKillProcessTree(),
  });
  const { list, walks } = trackedLister(home, { run });
  expect(await listIn(list, long)).toEqual({
    ok: true,
    files: ["README.md", "src/index.ts"],
    folders: 2,
    truncated: false,
  });
  expect(walks()).toBeLessThanOrEqual(process.platform === "win32" ? 1 : 0);
});

test("a repository of another user fails the list, and a link in place of the folder does too", async () => {
  const { base, home, repo } = await layout();
  git(repo, home, "init", "-q");
  await write(repo, ["README.md"]);
  git(repo, home, "add", "--all");
  // Git's own switch for its tests: every repository is another user's.
  // Without the system's configuration, which can name every folder as safe
  // (`safe.directory = *`, as on the machines of a CI service).
  const foreign = trackedLister(home, {
    environment: {
      GIT_TEST_ASSUME_DIFFERENT_OWNER: "1",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
  expect(await listIn(foreign.list, repo)).toEqual({
    ok: false,
    reason: "failed",
  });
  expect(foreign.walks()).toBe(0);
  expect((await contextOf(foreign.list, repo)).repository).toEqual({
    included: false,
    reason: "unavailable",
  });

  const linked = path.join(base, "linked");
  await symlink(repo, linked, "junction");
  const { list, walks } = trackedLister(home);
  expect(
    await list({
      folder: linked,
      folderIdentity: await identityOf(repo),
      signal: new AbortController().signal,
    }),
  ).toEqual({ ok: false, reason: "failed" });
  expect(walks()).toBe(0);
});

test("the list runs no program that the repository names, enters no submodule, and writes no index", async () => {
  const { home, repo } = await layout();
  git(repo, home, "init", "-q");
  // A submodule with a working tree of its own.
  const inner = path.join(repo, "vendor", "inner");
  await write(repo, ["vendor/inner/inner.txt"]);
  git(inner, home, "init", "-q");
  git(inner, home, "add", "--all");
  git(inner, home, ...COMMITTER, "commit", "-q", "-m", "inner");
  await writeFile(
    path.join(repo, ".gitmodules"),
    '[submodule "inner"]\n\tpath = vendor/inner\n\turl = ./inner\n',
  );
  await writeFile(
    path.join(repo, ".gitattributes"),
    "*.clean filter=clean\n*.process filter=process\n",
  );
  await write(repo, ["README.md", "a.clean", "b.process", "dropped.txt"]);
  git(repo, home, "add", "--all");

  // One program for each way to be run, each with a mark of its own.
  const mark = (name: string) => path.join(repo, ".git", `ran-${name}`);
  const program = async (name: string, file: string) => {
    await writeFile(file, `#!/bin/sh\necho ran >> .git/ran-${name}\nexit 1\n`);
    await chmod(file, 0o755);
  };
  const hooks = path.join(repo, ".git", "own-hooks");
  await mkdir(hooks);
  await program("hook", path.join(hooks, "post-index-change"));
  for (const name of ["monitor", "clean", "process"]) {
    await program(name, path.join(repo, ".git", `${name}.sh`));
  }
  git(repo, home, "config", "submodule.inner.active", "true");
  git(repo, home, "config", "submodule.recurse", "true");
  // The control: with its key set, Git does run each of them. Only the mark
  // counts, since a program that fails can fail the command too. The filters
  // come last: Git reads a file that is as new as the index again whenever
  // it uses the index, so a filter could fail the commands before.
  for (const [name, key, value, ...command] of [
    ["hook", "core.hooksPath", "own-hooks", "rm", "--cached", "dropped.txt"],
    ["monitor", "core.fsmonitor", "monitor.sh", "status", "--porcelain"],
    ["clean", "filter.clean.clean", "clean.sh", "hash-object", "a.clean"],
    [
      "process",
      "filter.process.process",
      "process.sh",
      "hash-object",
      "b.process",
    ],
  ] as const) {
    git(repo, home, "config", key, `.git/${value}`);
    try {
      git(repo, home, ...command);
    } catch {
      // The mark says whether the program ran.
    }
    expect([name, existsSync(mark(name))]).toEqual([name, true]);
  }
  const names = ["hook", "monitor", "clean", "process"];
  for (const name of names) {
    await rm(mark(name), { force: true });
  }

  const index = path.join(repo, ".git", "index");
  const before = await readFile(index);
  // Newer than the index says, so that a refresh would have to write.
  await write(repo, ["README.md", "a.clean", "b.process"]);
  const { list, walks } = trackedLister(home);
  expect(await listIn(list, repo)).toMatchObject({
    ok: true,
    files: [
      ".gitattributes",
      ".gitmodules",
      "README.md",
      "a.clean",
      "b.process",
    ],
    truncated: false,
  });
  expect(walks()).toBe(0);
  expect(names.filter((name) => existsSync(mark(name)))).toEqual([]);
  expect((await readFile(index)).equals(before)).toBe(true);
});

test("a sparse index stays as it is: the files outside the checkout are not listed, with a mark, and no object is written", async () => {
  const { home, repo } = await layout();
  git(repo, home, "init", "-q");
  await write(repo, ["README.md", "in/a.ts", "other/b.ts", "other/deep/c.ts"]);
  git(repo, home, "add", "--all");
  git(repo, home, ...COMMITTER, "commit", "-q", "-m", "all");
  git(repo, home, "sparse-checkout", "set", "--cone", "--sparse-index", "in");
  // A staged file, whose folder's tree Git has not written yet.
  await write(repo, ["in/new.ts"]);
  git(repo, home, "add", "in/new.ts");

  const objects = path.join(repo, ".git", "objects");
  const held = async () =>
    (await readdir(objects, { recursive: true })).toSorted();
  const before = await held();
  const { list, walks } = trackedLister(home);
  expect(await listIn(list, repo)).toEqual({
    ok: true,
    files: ["README.md", "in/a.ts", "in/new.ts"],
    folders: 2,
    truncated: true,
  });
  expect(walks()).toBe(0);
  expect(await held()).toEqual(before);
});

test("an index whose output passes the bound gives the entries before it, marked", async () => {
  const { home, repo } = await layout();
  git(repo, home, "init", "-q");
  await write(
    repo,
    Array.from({ length: 40 }, (_, index) => `f${10 + index}.txt`),
  );
  git(repo, home, "add", "--all");
  // The real process with a bound that ends inside the listing.
  const bound = 1_000;
  const { list, walks } = trackedLister(home, {
    run: (file, args, options, callback) =>
      execFile(
        file,
        args,
        args.includes("ls-files") ? { ...options, maxBuffer: bound } : options,
        callback,
      ),
  });
  const cut = await listIn(list, repo);
  expect(cut).toMatchObject({ ok: true, truncated: true });
  const files = cut.ok ? cut.files : [];
  // An entry is 58 bytes: mode, object, stage, `fNN.txt`, and NUL.
  expect(files).toEqual(
    Array.from({ length: files.length }, (_, index) => `f${10 + index}.txt`),
  );
  expect(files).toHaveLength(Math.floor(bound / 58));
  expect(walks()).toBe(0);
});
