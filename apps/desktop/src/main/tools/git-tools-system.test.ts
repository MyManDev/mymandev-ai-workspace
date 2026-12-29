// The Git tools on real repositories with the real `git`, in temporary
// folders that the test removes: a commit that lands with the repository's
// own identity while no hook runs, a push that arrives at a local bare
// remote, a push that is refused without an upstream, a push that cannot
// force anything, a repository without an identity, and the bound of a
// diff. The unit test (`git-tools.test.ts`) covers the arguments and every
// refusal with a Git runner that answers a script.
//
// The identity and the address of every repository here are made up
// (`example.invalid`, which can never be a real domain).
import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  rmdir,
  symlink,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import type { RunActionCheck } from "../agents/run-executor.ts";
import {
  buildGitEnvironment,
  buildGitPushEnvironment,
  createGitRunner,
  findGitExecutable,
  GIT_PUSH_GLOBAL_ARGS,
  parseGitVersion,
  type ExecFileFunction,
} from "../git-process.ts";
import type { EnforcementRecord, HeldRun } from "../permissions/enforcement.ts";
import { enforcementRecordLine } from "../permissions/file-recorder.ts";
import type { FileIdentity } from "../repository-links/identity.ts";
import { isExecutableFile } from "../repository-system.ts";
import {
  createGitTools,
  GIT_TOOL_LIMITS,
  NO_HOOKS_FOLDER,
} from "./git-tools.ts";
import { createSystemReadToolFileSystem } from "./read-tools.ts";
import {
  createToolDispatcher,
  createToolRegistry,
  type Tool,
  type ToolCallContext,
  type ToolRunOutcome,
} from "./tool-dispatcher.ts";

// These tests touch the real file system, so one of them takes a hundred times
// what a test of the fake file system takes, and on a busy machine a single
// call can take seconds. Vitest's default of five seconds a test then reports a
// timeout where nothing is wrong, on these tests and on the ones beside them.
// The bound below is generous enough that only a test that hangs reaches it.
vi.setConfig({ testTimeout: 30_000 });

const TIMEOUT = 120_000;
/** The identity that every test repository configures. Nobody's own. */
const NAME = "Repository Tester";
const EMAIL = "repository-tester@example.invalid";
/** The hooks that a commit or a push would run, each leaving a marker. */
const HOOKS = Object.freeze([
  "pre-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-commit",
  "pre-push",
]);
/** The marker of every hook that a repository came with (`writeHooks`). */
const CAME_WITH = "came-with";

const bases: string[] = [];

afterEach(async () => {
  for (const base of bases.splice(0)) {
    await rm(base, { recursive: true, force: true });
  }
});

/** A new temporary folder with an empty Git home beside the repositories. */
async function layout(): Promise<{
  readonly base: string;
  readonly home: string;
}> {
  // The real path, so that it matches what Git prints (macOS links /var to
  // /private/var, Windows may give a short 8.3 name).
  const base = realpathSync.native(
    await mkdtemp(path.join(tmpdir(), "mymandev-git-tools-")),
  );
  bases.push(base);
  const home = path.join(base, "home");
  await mkdir(home);
  await writeFile(path.join(home, ".gitconfig"), "");
  return { base, home };
}

/** The environment of the setup commands: no user configuration. */
function setupEnvironment(home: string): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^GIT_/i.test(name)) {
      environment[name] = value;
    }
  }
  return {
    ...environment,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
  };
}

/** The environment the tools are built from, with the empty home. */
function toolEnvironment(home: string): Record<string, string | undefined> {
  return {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: home,
  };
}

function git(cwd: string, home: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    env: setupEnvironment(home),
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Runs Git by hand with a chosen environment, for a control. */
function gitWith(
  cwd: string,
  environment: Readonly<Record<string, string>>,
  ...args: string[]
): string {
  return execFileSync("git", args, {
    cwd,
    env: environment,
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** The Git tools built on the real `git`, with the test's empty Git home. */
function toolsFor(
  home: string,
  startGit: ExecFileFunction = execFile,
): ReadonlyMap<string, Tool> {
  const source = toolEnvironment(home);
  const locateGit = () =>
    findGitExecutable(source, process.platform, path, isExecutableFile);
  const tools = createGitTools({
    runner: createGitRunner({
      execFile: startGit,
      environment: buildGitEnvironment(source, process.platform),
      locateGit,
    }),
    pushRunner: createGitRunner({
      execFile,
      environment: buildGitPushEnvironment(source, process.platform),
      globalArgs: GIT_PUSH_GLOBAL_ARGS,
      locateGit,
    }),
    files: createSystemReadToolFileSystem(),
  });
  return new Map(tools.map((tool) => [tool.name, tool]));
}

async function identityOf(folder: string): Promise<FileIdentity> {
  const stats = await lstat(folder, { bigint: true });
  return { dev: stats.dev.toString(), ino: stats.ino.toString() };
}

async function run(
  tools: ReadonlyMap<string, Tool>,
  name: string,
  folder: string,
  input: unknown = {},
): Promise<ToolRunOutcome> {
  const tool = tools.get(name) as Tool;
  const parsed = tool.parse(input);
  if (!parsed.ok) {
    throw new Error(`the input of ${name} did not parse`);
  }
  return parsed.run({
    folder,
    folderIdentity: await identityOf(folder),
    signal: new AbortController().signal,
  });
}

/**
 * Writes the hooks that leave a marker in `.git` when Git runs them: in the
 * repository's own folder of hooks, and in a folder with the known part of
 * the name that these tools give `core.hooksPath`, which a repository from
 * somebody else can come with. A push runs `reference-transaction` there.
 */
async function writeHooks(repo: string): Promise<void> {
  const hooks = path.join(repo, ".git", "hooks");
  const cameWith = path.join(repo, ".git", NO_HOOKS_FOLDER);
  await mkdir(hooks, { recursive: true });
  await mkdir(cameWith, { recursive: true });
  for (const [folder, hook, marker] of [
    ...HOOKS.map((hook) => [hooks, hook, hook] as const),
    ...[...HOOKS, "reference-transaction", "post-index-change"].map(
      (hook) => [cameWith, hook, CAME_WITH] as const,
    ),
  ]) {
    const file = path.join(folder, hook);
    await writeFile(file, `#!/bin/sh\necho ran > .git/${marker}-ran\nexit 0\n`);
    await chmod(file, 0o755);
  }
}

/** Removes the markers, so that a setup commit does not count as a tool's. */
async function clearMarkers(repo: string): Promise<void> {
  for (const hook of [...HOOKS, CAME_WITH]) {
    await rm(path.join(repo, ".git", `${hook}-ran`), { force: true });
  }
}

function hooksThatRan(repo: string): string[] {
  return [...HOOKS, CAME_WITH].filter((hook) =>
    existsSync(path.join(repo, ".git", `${hook}-ran`)),
  );
}

/** A repository with the test's identity, one commit, and the hooks. */
async function repository(
  base: string,
  home: string,
  name: string,
): Promise<string> {
  const repo = path.join(base, name);
  await mkdir(repo);
  git(repo, home, "init", "--quiet", "--initial-branch=main");
  git(repo, home, "config", "user.name", NAME);
  git(repo, home, "config", "user.email", EMAIL);
  git(repo, home, "config", "commit.gpgsign", "false");
  // The tools also read the system configuration, which on Windows turns on
  // line ending conversion.
  git(repo, home, "config", "core.autocrlf", "false");
  await writeFile(path.join(repo, "README.md"), "# Repo\n");
  git(repo, home, "add", "--all");
  git(repo, home, "commit", "--quiet", "-m", "chore: first");
  await writeHooks(repo);
  return repo;
}

function head(repo: string, home: string): string {
  return git(repo, home, "rev-parse", "HEAD").trim();
}

test(
  "a commit lands with the repository's own identity, with the message, and no hook runs",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    const before = head(repo, home);

    await writeFile(path.join(repo, "a.txt"), "a\n");
    git(repo, home, "add", "a.txt");
    const outcome = await run(tools, "git_commit", repo, {
      message: "feat: add a\n\nA body line.",
    });
    expect(outcome).toMatchObject({
      ok: true,
      result: { branch: "main", paths: null },
    });
    const id = (outcome as { result: { commit: string } }).result.commit;
    expect(id).toMatch(/^[0-9a-f]{40,64}$/);
    expect(id).toBe(head(repo, home));
    expect(id).not.toBe(before);
    // The author and the committer are the repository's configured identity.
    expect(
      git(repo, home, "log", "-1", "--format=%an%n%ae%n%cn%n%ce%n%B").trim(),
    ).toBe(`${NAME}\n${EMAIL}\n${NAME}\n${EMAIL}\nfeat: add a\n\nA body line.`);
    // No hook ran, and the commit is not signed.
    expect(hooksThatRan(repo)).toEqual([]);
    expect(git(repo, home, "log", "-1", "--format=%G?").trim()).toBe("N");
    // No answer holds the temporary folder.
    expect(JSON.stringify(outcome)).not.toContain("mymandev-git-tools-");

    // The control: the same hooks do run for a plain commit, so this test
    // would see a regression.
    await writeFile(path.join(repo, "b.txt"), "b\n");
    git(repo, home, "add", "b.txt");
    git(repo, home, "commit", "--quiet", "-m", "chore: plain");
    expect(hooksThatRan(repo)).toEqual([
      "pre-commit",
      "prepare-commit-msg",
      "commit-msg",
      "post-commit",
    ]);
  },
);

test(
  "a commit starts no maintenance of the repository, also when the repository asks for it, although a plain commit does",
  { timeout: TIMEOUT },
  async (context) => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const packs = async () =>
      (await readdir(path.join(repo, ".git", "objects", "pack"))).filter(
        (name) => name.endsWith(".pack"),
      ).length;
    // Three packs where the repository allows one: maintenance is due, and
    // it joins them before the commit ends, because it may not detach. It is
    // off until then: a newer Git would join the packs as they are made.
    git(repo, home, "config", "maintenance.auto", "false");
    git(repo, home, "repack", "-d", "--quiet");
    for (const name of ["one", "two"]) {
      await writeFile(path.join(repo, `${name}.txt`), `${name}\n`);
      git(repo, home, "add", "--all");
      git(repo, home, "commit", "--quiet", "-m", `chore: ${name}`);
      git(repo, home, "repack", "-d", "--quiet");
    }
    for (const [setting, value] of [
      ["maintenance.auto", "true"],
      ["maintenance.autoDetach", "false"],
      ["gc.autoDetach", "false"],
      ["gc.auto", "6700"],
      ["gc.autoPackLimit", "1"],
    ] as const) {
      git(repo, home, "config", setting, value);
    }
    const before = await packs();
    expect(before).toBeGreaterThan(1);

    await writeFile(path.join(repo, "a.txt"), "a\n");
    git(repo, home, "add", "a.txt");
    expect(
      await run(toolsFor(home), "git_commit", repo, { message: "feat: a" }),
    ).toMatchObject({ ok: true });
    expect(await packs()).toBe(before);

    // The control: a plain commit starts it.
    await writeFile(path.join(repo, "b.txt"), "b\n");
    git(repo, home, "add", "b.txt");
    git(repo, home, "commit", "--quiet", "-m", "chore: plain");
    if ((await packs()) === before) {
      context.skip("this Git starts no maintenance for these packs");
    }
  },
);

test(
  "a commit of named paths takes their working-tree content, and what is staged for another path stays staged",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    await writeFile(path.join(repo, "wanted.txt"), "first\n");
    await writeFile(path.join(repo, "other.txt"), "first\n");
    git(repo, home, "add", "--all");
    git(repo, home, "commit", "--quiet", "-m", "chore: two files");
    // That setup commit ran the hooks, which shows that they work here.
    expect(hooksThatRan(repo)).toEqual([
      "pre-commit",
      "prepare-commit-msg",
      "commit-msg",
      "post-commit",
    ]);
    await clearMarkers(repo);

    // Both tracked files change; only the other one is staged.
    await writeFile(path.join(repo, "wanted.txt"), "wanted\n");
    await writeFile(path.join(repo, "other.txt"), "other\n");
    git(repo, home, "add", "other.txt");

    const outcome = await run(tools, "git_commit", repo, {
      message: "feat: only the wanted file",
      paths: ["wanted.txt"],
    });
    expect(outcome).toMatchObject({
      ok: true,
      result: { paths: ["wanted.txt"] },
    });
    expect(
      git(repo, home, "show", "--name-only", "--format=", "HEAD").trim(),
    ).toBe("wanted.txt");
    // The other file is still staged and uncommitted: no content of it was
    // staged or committed by the tool.
    expect(git(repo, home, "diff", "--cached", "--name-only").trim()).toBe(
      "other.txt",
    );
    expect(hooksThatRan(repo)).toEqual([]);
  },
);

test(
  "a commit covers a file that Git does not track yet, in a new folder as well, and stages nothing else",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    await writeFile(path.join(repo, "tracked.txt"), "first\n");
    await writeFile(path.join(repo, "other.txt"), "first\n");
    git(repo, home, "add", "--all");
    git(repo, home, "commit", "--quiet", "-m", "chore: two files");
    await clearMarkers(repo);

    // What an agent holding `repo.write` and `git.commit` does: it writes a
    // new file and a changed one, and commits both by name. Something else
    // is staged meanwhile and must stay staged.
    await writeFile(path.join(repo, "fresh.txt"), "fresh\n");
    await writeFile(path.join(repo, "tracked.txt"), "changed\n");
    await writeFile(path.join(repo, "other.txt"), "staged\n");
    git(repo, home, "add", "other.txt");
    // A second new file that the call never names: nothing of it may reach
    // the index or the commit.
    await writeFile(path.join(repo, "untouched.txt"), "untouched\n");

    const outcome = await run(tools, "git_commit", repo, {
      message: "feat: a new file and a changed one",
      paths: ["fresh.txt", "tracked.txt"],
    });
    expect(outcome).toMatchObject({
      ok: true,
      result: { branch: "main", paths: ["fresh.txt", "tracked.txt"] },
    });
    expect(
      git(repo, home, "show", "--name-only", "--format=", "HEAD")
        .trim()
        .split(/\r?\n/),
    ).toEqual(["fresh.txt", "tracked.txt"]);
    expect(git(repo, home, "show", "HEAD:fresh.txt")).toBe("fresh\n");
    // The new file is tracked now and clean, what was staged for another
    // path is still staged and uncommitted, and nothing else moved.
    expect(git(repo, home, "diff", "--cached", "--name-only").trim()).toBe(
      "other.txt",
    );
    expect(
      git(repo, home, "status", "--porcelain").trim().split(/\r?\n/),
    ).toEqual(["M  other.txt", "?? untouched.txt"]);
    // The identity is the repository's own, no hook ran, and the commit is
    // not signed, exactly as for a commit of a tracked path.
    expect(
      git(repo, home, "log", "-1", "--format=%an%n%ae%n%cn%n%ce").trim(),
    ).toBe(`${NAME}\n${EMAIL}\n${NAME}\n${EMAIL}`);
    expect(hooksThatRan(repo)).toEqual([]);
    expect(git(repo, home, "log", "-1", "--format=%G?").trim()).toBe("N");
    expect(JSON.stringify(outcome)).not.toContain("mymandev-git-tools-");

    // A file in a folder that is new as well: `--untracked-files=normal`
    // answers the folder alone, and the path under it is committed by name.
    await mkdir(path.join(repo, "new", "deep"), { recursive: true });
    await writeFile(path.join(repo, "new", "deep", "a.txt"), "deep\n");
    expect(
      await run(tools, "git_commit", repo, {
        message: "feat: a file in a new folder",
        paths: ["new/deep/a.txt"],
      }),
    ).toMatchObject({ ok: true, result: { paths: ["new/deep/a.txt"] } });
    expect(
      git(repo, home, "show", "--name-only", "--format=", "HEAD").trim(),
    ).toBe("new/deep/a.txt");
    expect(
      git(repo, home, "status", "--porcelain").trim().split(/\r?\n/),
    ).toEqual(["M  other.txt", "?? untouched.txt"]);
  },
);

test(
  "a new file of a refused path or of the write deny list is never committed, and the index keeps nothing of it",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    const before = head(repo, home);
    await mkdir(path.join(repo, ".husky"), { recursive: true });
    await writeFile(path.join(repo, ".husky", "pre-commit"), "#!/bin/sh\n");
    await mkdir(path.join(repo, ".github", "workflows"), { recursive: true });
    await writeFile(path.join(repo, ".github", "workflows", "ci.yml"), "on:\n");
    await writeFile(path.join(repo, ".env"), "TOKEN=secret\n");

    // The write deny list, over a file that Git does not track yet.
    for (const named of [".husky/pre-commit", ".github/workflows/ci.yml"]) {
      expect(
        await run(tools, "git_commit", repo, {
          message: "chore: hooks",
          paths: [named],
        }),
        named,
      ).toEqual({ ok: false, code: "path_denied" });
    }
    // The path rules, which run before anything is read.
    expect(
      await run(tools, "git_commit", repo, {
        message: "chore: env",
        paths: [".env"],
      }),
    ).toEqual({ ok: false, code: "path_refused", reason: "secret_path" });

    // Nothing was committed and the index holds nothing of any of them.
    expect(head(repo, home)).toBe(before);
    expect(git(repo, home, "diff", "--cached", "--name-only").trim()).toBe("");
    expect(git(repo, home, "ls-files").trim()).toBe("README.md");

    // A change of the same workflow that Git tracks is committed: the file
    // is in the repository already.
    git(repo, home, "add", "--force", ".github/workflows/ci.yml");
    git(repo, home, "commit", "--quiet", "-m", "ci: add");
    await clearMarkers(repo);
    await writeFile(
      path.join(repo, ".github", "workflows", "ci.yml"),
      "on: push\n",
    );
    expect(
      await run(tools, "git_commit", repo, {
        message: "ci: update",
        paths: [".github/workflows/ci.yml"],
      }),
    ).toMatchObject({ ok: true });
  },
);

test(
  "a commit refused for another reason, and one that fails after the name was written, leave the index as it was",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    const before = head(repo, home);
    await writeFile(path.join(repo, "fresh.txt"), "fresh\n");

    // Refused: the second named path is no change of its own. The new file
    // keeps no index entry, because every refusal comes before the entry.
    expect(
      await run(tools, "git_commit", repo, {
        message: "feat: fresh",
        paths: ["fresh.txt", "README.md"],
      }),
    ).toEqual({ ok: false, code: "git_failed", reason: "nothing_staged" });
    expect(git(repo, home, "status", "--porcelain").trim()).toBe(
      "?? fresh.txt",
    );
    expect(git(repo, home, "diff", "--cached", "--name-only").trim()).toBe("");

    // Refused for the identity, with the new file named on its own.
    git(repo, home, "config", "--unset", "user.email");
    expect(
      await run(tools, "git_commit", repo, {
        message: "feat: fresh",
        paths: ["fresh.txt"],
      }),
    ).toEqual({ ok: false, code: "git_failed", reason: "no_identity" });
    expect(git(repo, home, "status", "--porcelain").trim()).toBe(
      "?? fresh.txt",
    );
    git(repo, home, "config", "user.email", EMAIL);

    // Failed: Git refuses a partial commit while a merge is going on, which
    // happens after the name was written into the index. The entry is
    // removed again, so the file is untracked as it was.
    await writeFile(path.join(repo, ".git", "MERGE_HEAD"), `${before}\n`);
    expect(
      await run(tools, "git_commit", repo, {
        message: "feat: fresh",
        paths: ["fresh.txt"],
      }),
    ).toMatchObject({ ok: false, code: "git_failed" });
    expect(head(repo, home)).toBe(before);
    expect(git(repo, home, "status", "--porcelain").trim()).toBe(
      "?? fresh.txt",
    );
    expect(git(repo, home, "diff", "--cached", "--name-only").trim()).toBe("");
    expect(hooksThatRan(repo)).toEqual([]);
  },
);

test(
  "a repository that configures no identity is refused, and nothing is committed",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    await writeFile(path.join(repo, "a.txt"), "a\n");
    git(repo, home, "add", "a.txt");
    const before = head(repo, home);

    for (const key of ["user.email", "user.name"]) {
      git(repo, home, "config", "--unset", key);
      expect(
        await run(tools, "git_commit", repo, { message: "feat: x" }),
      ).toEqual({ ok: false, code: "git_failed", reason: "no_identity" });
      expect(head(repo, home)).toBe(before);
    }
    // Still nothing invented: the configuration holds no identity.
    expect(() => git(repo, home, "config", "--get", "user.name")).toThrow();

    // A repository that configures `author.*` and `committer.*` instead of
    // `user.*` does have the identity Git would write, so the commit is not
    // refused and lands under exactly that identity. Those keys exist since
    // Git 2.31; an older Git reads `user.*` only, and would refuse.
    const version = parseGitVersion(git(repo, home, "version"));
    const readsAuthorKeys =
      version !== undefined &&
      (version[0] > 2 || (version[0] === 2 && version[1] >= 31));
    if (readsAuthorKeys) {
      git(repo, home, "config", "author.name", NAME);
      git(repo, home, "config", "author.email", EMAIL);
      git(repo, home, "config", "committer.name", NAME);
      git(repo, home, "config", "committer.email", EMAIL);
      expect(
        await run(tools, "git_commit", repo, { message: "feat: identity" }),
      ).toMatchObject({ ok: true });
      expect(head(repo, home)).not.toBe(before);
      expect(
        git(repo, home, "log", "-1", "--format=%an%n%ae%n%cn%n%ce").trim(),
      ).toBe(`${NAME}\n${EMAIL}\n${NAME}\n${EMAIL}`);
    }
  },
);

test(
  "a commit with nothing staged is refused, and nothing is staged by the tools",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    const before = head(repo, home);
    await writeFile(path.join(repo, "untracked.txt"), "new\n");

    expect(
      await run(tools, "git_commit", repo, { message: "chore: nothing" }),
    ).toEqual({ ok: false, code: "git_failed", reason: "nothing_staged" });
    expect(head(repo, home)).toBe(before);
    expect(git(repo, home, "diff", "--cached", "--name-only").trim()).toBe("");
    expect(
      git(repo, home, "status", "--porcelain").includes("?? untracked.txt"),
    ).toBe(true);
  },
);

test(
  "a file written where a tracked folder was is refused, and that folder stays in HEAD and in the index",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    await mkdir(path.join(repo, "lib"), { recursive: true });
    await writeFile(path.join(repo, "lib", "a.ts"), "a\n");
    await writeFile(path.join(repo, "lib", "b.ts"), "b\n");
    await writeFile(path.join(repo, "note"), "a tracked file\n");
    git(repo, home, "add", "--all");
    git(repo, home, "commit", "--quiet", "-m", "chore: a tracked folder");
    await clearMarkers(repo);
    const before = head(repo, home);
    // The entries are marked `assume-unchanged`, so the status lists no
    // change of them at all and only answers the new file: a check that read
    // the status instead of the index would see nothing to refuse.
    git(
      repo,
      home,
      "update-index",
      "--assume-unchanged",
      "lib/a.ts",
      "lib/b.ts",
    );
    await rm(path.join(repo, "lib"), { recursive: true, force: true });
    await writeFile(path.join(repo, "lib"), "a file now\n");

    expect(
      await run(tools, "git_commit", repo, {
        message: "feat: lib",
        paths: ["lib"],
      }),
    ).toEqual({ ok: false, code: "git_failed", reason: "not_tracked" });
    // Nothing was committed, the tracked files are still in `HEAD` and still
    // in the index, and nothing is staged.
    expect(head(repo, home)).toBe(before);
    expect(
      git(repo, home, "ls-tree", "-r", "--name-only", "HEAD")
        .trim()
        .split(/\r?\n/),
    ).toEqual(["README.md", "lib/a.ts", "lib/b.ts", "note"]);
    expect(git(repo, home, "ls-files").trim().split(/\r?\n/)).toEqual([
      "README.md",
      "lib/a.ts",
      "lib/b.ts",
      "note",
    ]);
    expect(git(repo, home, "diff", "--cached", "--name-only").trim()).toBe("");
    expect(hooksThatRan(repo)).toEqual([]);

    // The other way round, a tracked file replaced by a folder: Git reports
    // the file as deleted and reports nothing under the new folder, so a path
    // named in it matches no change at all and never reaches the index.
    await rm(path.join(repo, "note"));
    await mkdir(path.join(repo, "note"), { recursive: true });
    await writeFile(path.join(repo, "note", "deep.txt"), "deep\n");
    expect(
      await run(tools, "git_commit", repo, {
        message: "feat: note",
        paths: ["note/deep.txt"],
      }),
    ).toEqual({ ok: false, code: "git_failed", reason: "nothing_staged" });
    expect(head(repo, home)).toBe(before);
    expect(git(repo, home, "ls-files").trim().split(/\r?\n/)).toEqual([
      "README.md",
      "lib/a.ts",
      "lib/b.ts",
      "note",
    ]);
    expect(git(repo, home, "diff", "--cached", "--name-only").trim()).toBe("");

    // The control: Git itself does exactly what the refusal prevents, which
    // is why the name is refused before anything is written to the index.
    git(repo, home, "add", "--intent-to-add", "--", "lib");
    git(
      repo,
      home,
      "commit",
      "--quiet",
      "--only",
      "-m",
      "chore: control",
      "--",
      "lib",
    );
    expect(
      git(repo, home, "show", "--name-status", "--format=", "HEAD")
        .trim()
        .split(/\r?\n/),
    ).toEqual(["A\tlib", "D\tlib/a.ts", "D\tlib/b.ts"]);
  },
);

test(
  "what puts the index back is what HEAD holds, which removing the entry would not be when another window committed the same path",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    // The state that no call can be driven into from the outside, because it
    // needs a commit to land in the instant between this call's `git add
    // --intent-to-add` and its own commit: the entry is in the index, and
    // another window's commit has put the same path into `HEAD`. It is built
    // here with an index of its own, which is what a commit in another window
    // does to this one, and the two repairs are then compared. What the tool
    // runs is the second (`putIndexBack`), and the unit test holds it to
    // running exactly that command.
    const states: { readonly repo: string; readonly how: string }[] = [];
    for (const how of ["removing the entry", "HEAD"]) {
      const repo = await repository(base, home, `window-${states.length}`);
      await clearMarkers(repo);
      await writeFile(path.join(repo, "fresh.txt"), "fresh\n");
      git(repo, home, "add", "--intent-to-add", "--", "fresh.txt");
      const index = path.join(base, `index-${states.length}`);
      const elsewhere = { ...setupEnvironment(home), GIT_INDEX_FILE: index };
      gitWith(repo, elsewhere, "read-tree", "HEAD");
      gitWith(repo, elsewhere, "add", "--", "fresh.txt");
      gitWith(
        repo,
        elsewhere,
        "commit",
        "--quiet",
        "-m",
        "chore: another window",
      );
      // `HEAD` holds the file while the index holds the name alone, which the
      // status reads as a staged deletion of it.
      expect(git(repo, home, "diff", "--cached", "--name-status").trim()).toBe(
        "D\tfresh.txt",
      );
      states.push({ repo, how });
    }

    // Removing the entry, which is what a commit that was not made used to
    // do, leaves that staged deletion standing: the next commit of what is
    // staged would delete the file the other window had just committed.
    const removed = states[0]?.repo as string;
    git(removed, home, "update-index", "--force-remove", "--", "fresh.txt");
    expect(git(removed, home, "diff", "--cached", "--name-status").trim()).toBe(
      "D\tfresh.txt",
    );

    // Setting the entry to what `HEAD` holds leaves nothing staged, the file
    // tracked, and the other window's commit as it is.
    const put = states[1]?.repo as string;
    const headBefore = head(put, home);
    git(put, home, "reset", "-q", "HEAD", "--", "fresh.txt");
    expect(git(put, home, "diff", "--cached", "--name-status").trim()).toBe("");
    expect(git(put, home, "status", "--porcelain").trim()).toBe("");
    expect(git(put, home, "ls-files").trim().split(/\r?\n/)).toEqual([
      "README.md",
      "fresh.txt",
    ]);
    // With a pathspec, `reset` moves no ref and touches no file.
    expect(head(put, home)).toBe(headBefore);
    expect(await readFile(path.join(put, "fresh.txt"), "utf8")).toBe("fresh\n");

    // And where this call's own commit was written and filled the entry, the
    // same command changes nothing: the entry is already what `HEAD` holds.
    const ours = await repository(base, home, "ours");
    await clearMarkers(ours);
    await writeFile(path.join(ours, "fresh.txt"), "fresh\n");
    const tools = toolsFor(home);
    expect(
      await run(tools, "git_commit", ours, {
        message: "feat: fresh",
        paths: ["fresh.txt"],
      }),
    ).toMatchObject({ ok: true, result: { paths: ["fresh.txt"] } });
    const made = head(ours, home);
    git(ours, home, "reset", "-q", "HEAD", "--", "fresh.txt");
    expect(head(ours, home)).toBe(made);
    expect(git(ours, home, "status", "--porcelain").trim()).toBe("");
    expect(
      git(ours, home, "show", "--name-only", "--format=", "HEAD").trim(),
    ).toBe("fresh.txt");
  },
);

test(
  "a new file whose name differs only in case from a tracked folder leaves that folder's entries alone",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    // The spelling that `ls-files` under `<name>/` does not match while Git
    // folds case: the refusal above does not fire here, and it does not have
    // to, because Git leaves the entries of the other spelling as they are.
    git(repo, home, "config", "core.ignorecase", "true");
    await mkdir(path.join(repo, "Lib"), { recursive: true });
    await writeFile(path.join(repo, "Lib", "a.ts"), "a\n");
    git(repo, home, "add", "--all");
    git(repo, home, "commit", "--quiet", "-m", "chore: a tracked folder");
    await clearMarkers(repo);
    await rm(path.join(repo, "Lib"), { recursive: true, force: true });
    await writeFile(path.join(repo, "lib"), "a file now\n");

    expect(
      await run(tools, "git_commit", repo, {
        message: "feat: lib",
        paths: ["lib"],
      }),
    ).toMatchObject({ ok: true, result: { paths: ["lib"] } });
    // The commit covers the named path alone, and the tracked file of the
    // other spelling is still in `HEAD` and still in the index, with its
    // deletion unstaged, as it was before the call.
    expect(
      git(repo, home, "show", "--name-status", "--format=", "HEAD").trim(),
    ).toBe("A\tlib");
    expect(git(repo, home, "ls-files").trim().split(/\r?\n/)).toEqual([
      "Lib/a.ts",
      "README.md",
      "lib",
    ]);
    expect(git(repo, home, "diff", "--cached", "--name-only").trim()).toBe("");
    expect(hooksThatRan(repo)).toEqual([]);
  },
);

test(
  "no program that the repository configures as its file system monitor runs for a commit of a new file",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    // A monitor is a program that the repository's own configuration names,
    // and Git runs it for `git add` and `git update-index` as well. It leaves
    // a marker and exits non-zero, which Git takes as "no answer".
    const monitor = path.join(repo, ".git", "fsmonitor.sh");
    await writeFile(
      monitor,
      "#!/bin/sh\necho ran >> .git/fsmonitor-ran\nexit 1\n",
    );
    await chmod(monitor, 0o755);
    git(repo, home, "config", "core.fsmonitor", ".git/fsmonitor.sh");
    const marker = path.join(repo, ".git", "fsmonitor-ran");

    await writeFile(path.join(repo, "fresh.txt"), "fresh\n");
    expect(
      await run(tools, "git_commit", repo, {
        message: "feat: fresh",
        paths: ["fresh.txt"],
      }),
    ).toMatchObject({ ok: true, result: { paths: ["fresh.txt"] } });
    expect(existsSync(marker)).toBe(false);

    // The control: the same configuration does run the program for a plain
    // `git add`, so this test would see a regression.
    await writeFile(path.join(repo, "second.txt"), "second\n");
    git(repo, home, "add", "--intent-to-add", "--", "second.txt");
    expect(existsSync(marker)).toBe(true);
  },
);

test(
  "a new file that Git ignores takes no other new file into the index with it",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    await writeFile(path.join(repo, ".gitignore"), "*.log\n");
    git(repo, home, "add", ".gitignore");
    git(repo, home, "commit", "--quiet", "-m", "chore: ignore");
    await clearMarkers(repo);
    const before = head(repo, home);
    // A folder that is new as a whole, holding a file that Git ignores: the
    // status answers the folder alone, so the ignored file is reached by
    // name, and `git add` refuses it after it has already written the entry
    // of the other new file. Both entries go again.
    await mkdir(path.join(repo, "new"), { recursive: true });
    await writeFile(path.join(repo, "new", "keep.txt"), "keep\n");
    await writeFile(path.join(repo, "new", "skip.log"), "skip\n");
    expect(
      await run(tools, "git_commit", repo, {
        message: "feat: two new files",
        paths: ["new/keep.txt", "new/skip.log"],
      }),
    ).toMatchObject({ ok: false, code: "git_failed" });
    expect(head(repo, home)).toBe(before);
    expect(git(repo, home, "status", "--porcelain").trim()).toBe("?? new/");
    expect(git(repo, home, "diff", "--cached", "--name-only").trim()).toBe("");
    expect(hooksThatRan(repo)).toEqual([]);

    // The file that Git does not ignore is committed on its own.
    expect(
      await run(tools, "git_commit", repo, {
        message: "feat: the kept file",
        paths: ["new/keep.txt"],
      }),
    ).toMatchObject({ ok: true, result: { paths: ["new/keep.txt"] } });
    expect(
      git(repo, home, "show", "--name-only", "--format=", "HEAD").trim(),
    ).toBe("new/keep.txt");
  },
);

test(
  "git_status and git_diff answer the real repository, and a diff larger than the bound is refused",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    // A secret file that the repository tracks: a person may have committed
    // it, and a diff must still never show its content.
    await writeFile(path.join(repo, ".env"), "TOKEN=old-value\n");
    git(repo, home, "add", "--force", ".env");
    git(repo, home, "commit", "--quiet", "-m", "chore: env");
    await clearMarkers(repo);
    await writeFile(path.join(repo, "README.md"), "# Repo\nchanged\n");
    await writeFile(path.join(repo, ".env"), "TOKEN=secret-value\n");
    await writeFile(path.join(repo, "new.txt"), "new\n");

    const status = await run(tools, "git_status", repo);
    expect(status).toMatchObject({
      ok: true,
      result: {
        branch: "main",
        detached: false,
        upstream: null,
        changes: [
          { path: "README.md", index: ".", worktree: "M", renamedFrom: null },
          { path: "new.txt", index: "?", worktree: "?", renamedFrom: null },
        ],
        // `.env` is a secret path: counted, never named.
        omitted: 1,
        truncated: false,
      },
    });
    expect(JSON.stringify(status)).not.toContain(".env");
    expect(JSON.stringify(status)).not.toContain(base);

    const diff = await run(tools, "git_diff", repo);
    expect(diff).toMatchObject({
      ok: true,
      // `.env` changed too and is left out of the patch, counted only.
      result: { staged: false, files: 1, omitted: 1 },
    });
    const patch = (diff as { result: { patch: string } }).result.patch;
    expect(patch).toContain("+changed");
    expect(patch).toContain("a/README.md");
    // The content of a secret path never reaches a diff.
    expect(patch).not.toContain("secret-value");
    expect(patch).not.toContain("old-value");
    expect(patch).not.toContain(".env");
    expect(patch).not.toContain(base);

    // A staged diff shows the index against HEAD.
    git(repo, home, "add", "README.md");
    expect(await run(tools, "git_diff", repo, { staged: true })).toMatchObject({
      ok: true,
      result: { staged: true, files: 1 },
    });
    expect(await run(tools, "git_diff", repo)).toMatchObject({
      ok: true,
      result: { patch: "", files: 0 },
    });

    // A diff larger than the bound is refused, not shortened: Git is killed
    // while it writes the patch.
    const long = `${"x".repeat(60)}\n`.repeat(
      Math.ceil((GIT_TOOL_LIMITS.maxDiffBytes * 2) / 61),
    );
    await writeFile(path.join(repo, "big.txt"), long);
    git(repo, home, "add", "big.txt");
    expect(await run(tools, "git_diff", repo, { staged: true })).toEqual({
      ok: false,
      code: "answer_too_large",
    });
    // The narrow diff of another path still answers.
    expect(
      await run(tools, "git_diff", repo, {
        staged: true,
        path: "README.md",
      }),
    ).toMatchObject({ ok: true, result: { path: "README.md" } });
  },
);

/** A bare repository beside the project, and the project's upstream. */
async function withRemote(
  base: string,
  home: string,
): Promise<{ readonly repo: string; readonly remote: string }> {
  const repo = await repository(base, home, "project");
  const remote = path.join(base, "remote.git");
  await mkdir(remote);
  git(remote, home, "init", "--bare", "--quiet", "--initial-branch=main");
  git(repo, home, "remote", "add", "origin", remote);
  return { repo, remote };
}

/** The commit that a bare repository has on `main`, or null. */
function remoteHead(remote: string, home: string): string | null {
  try {
    return git(remote, home, "rev-parse", "refs/heads/main").trim();
  } catch {
    return null;
  }
}

test(
  "a push takes no other branch than the one that HEAD is on",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const { repo, remote } = await withRemote(base, home);
    const tools = toolsFor(home);
    git(repo, home, "push", "--quiet", "--set-upstream", "origin", "main");
    const pushed = remoteHead(remote, home);
    git(repo, home, "commit", "--quiet", "--allow-empty", "-m", "chore: local");
    const local = head(repo, home);
    for (const [name, reason] of [
      // A no-break space, which Git allows and JavaScript trims.
      [`refs/heads/main${String.fromCodePoint(0xa0)}`, "failed"],
      // Git's short form of this ref is `main` as well.
      ["refs/main", "detached_head"],
    ] as const) {
      git(repo, home, "update-ref", name, "HEAD");
      git(repo, home, "symbolic-ref", "HEAD", name);
      expect(await run(tools, "git_push", repo)).toEqual({
        ok: false,
        code: "git_failed",
        reason,
      });
      expect(remoteHead(remote, home)).toBe(pushed);
    }
    // The control: on the branch itself, the push is made.
    git(repo, home, "symbolic-ref", "HEAD", "refs/heads/main");
    expect(await run(tools, "git_push", repo)).toMatchObject({ ok: true });
    expect(remoteHead(remote, home)).toBe(local);
  },
);

test(
  "a push without a configured upstream is refused, and one with it arrives at the remote",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const { repo, remote } = await withRemote(base, home);
    const tools = toolsFor(home);

    // A remote alone is no upstream: the branch configures none.
    expect(await run(tools, "git_push", repo)).toEqual({
      ok: false,
      code: "git_failed",
      reason: "no_upstream",
    });
    expect(remoteHead(remote, home)).toBeNull();

    // A branch whose remote is no remote of this repository is no upstream
    // either: `git push <name>` takes anything it can make a destination of.
    git(repo, home, "config", "branch.main.remote", "nowhere");
    git(repo, home, "config", "branch.main.merge", "refs/heads/main");
    expect(await run(tools, "git_push", repo)).toEqual({
      ok: false,
      code: "git_failed",
      reason: "no_upstream",
    });
    expect(remoteHead(remote, home)).toBeNull();

    git(repo, home, "config", "branch.main.remote", "origin");
    git(repo, home, "config", "branch.main.merge", "refs/heads/main");
    const outcome = await run(tools, "git_push", repo);
    expect(outcome).toEqual({
      ok: true,
      result: {
        branch: "main",
        remote: "origin",
        ref: "refs/heads/main",
        result: "pushed",
      },
    });
    expect(remoteHead(remote, home)).toBe(head(repo, home));
    // No hook ran, and no answer holds the remote's address.
    expect(hooksThatRan(repo)).toEqual([]);
    expect(JSON.stringify(outcome)).not.toContain(base);

    // A second push of the same commit says that it was up to date.
    expect(await run(tools, "git_push", repo)).toMatchObject({
      ok: true,
      result: { result: "up_to_date" },
    });
  },
);

test(
  "a push cannot force: a branch behind its upstream is refused, and a non-fast-forward push is rejected with the remote unchanged",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const { repo, remote } = await withRemote(base, home);
    const tools = toolsFor(home);
    git(repo, home, "config", "branch.main.remote", "origin");
    git(repo, home, "config", "branch.main.merge", "refs/heads/main");
    expect(await run(tools, "git_push", repo)).toMatchObject({ ok: true });

    // Somebody else moves the remote on.
    const other = path.join(base, "other");
    git(base, home, "clone", "--quiet", remote, other);
    git(other, home, "config", "user.name", NAME);
    git(other, home, "config", "user.email", EMAIL);
    await writeFile(path.join(other, "theirs.txt"), "theirs\n");
    git(other, home, "add", "theirs.txt");
    git(other, home, "commit", "--quiet", "-m", "feat: theirs");
    git(other, home, "push", "--quiet", "origin", "main");
    const moved = remoteHead(remote, home);
    expect(moved).not.toBeNull();

    // The repository turns Git's advice hints off, so no "rejected" is left
    // in the text on standard error: the rejection is read from the `!` flag
    // that `--porcelain` writes on standard output.
    git(repo, home, "config", "advice.pushNonFastForward", "false");
    git(repo, home, "config", "advice.pushUpdateRejected", "false");

    // This repository commits on top of the old tip. Its remote-tracking ref
    // is stale, so the push is tried and the remote rejects it.
    await writeFile(path.join(repo, "mine.txt"), "mine\n");
    git(repo, home, "add", "mine.txt");
    await run(tools, "git_commit", repo, { message: "feat: mine" });
    expect(await run(tools, "git_push", repo)).toEqual({
      ok: false,
      code: "git_failed",
      reason: "push_rejected",
    });
    expect(remoteHead(remote, home)).toBe(moved);

    // Once this repository knows that it is behind, the push is refused
    // before it runs, and nothing is merged or rebased.
    git(repo, home, "fetch", "--quiet", "origin");
    expect(await run(tools, "git_push", repo)).toEqual({
      ok: false,
      code: "git_failed",
      reason: "behind_upstream",
    });
    expect(remoteHead(remote, home)).toBe(moved);
    expect(hooksThatRan(repo)).toEqual([]);
    // The working tree still holds this repository's own commit only.
    expect(git(repo, home, "log", "-1", "--format=%s").trim()).toBe(
      "feat: mine",
    );
    expect(existsSync(path.join(repo, "theirs.txt"))).toBe(false);
  },
);

test(
  "a push through the dispatcher records where its commits go before it pushes, and they arrive there; the record never holds the remote's address",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const { repo, remote } = await withRemote(base, home);
    git(repo, home, "config", "branch.main.remote", "origin");
    git(repo, home, "config", "branch.main.merge", "refs/heads/main");
    const identity = await identityOf(repo);
    const records: EnforcementRecord[] = [];
    // What the remote held when the action's record was taken.
    const remoteAtRecord: (string | null)[] = [];
    const dispatcher = createToolDispatcher({
      registry: createToolRegistry([...toolsFor(home).values()]),
      resolveFolder: async (repositoryId) => ({
        ok: true,
        repositoryId,
        folder: repo,
        identity,
      }),
      recorder: {
        record: (entry) => {
          records.push(entry);
          if (entry.kind === "tool_action_started") {
            remoteAtRecord.push(remoteHead(remote, home));
          }
          return undefined;
        },
      },
      now: () => new Date(),
    });
    const run = Object.freeze({
      runId: "0192f0a0-7b3c-7d4e-8f50-000000000001",
      agentId: "0192f0a0-7b3c-7d4e-8f50-000000000002",
      hostDeviceId: "0192f0a0-7b3c-7d4e-8f50-000000000004",
      repositoryId: "0192f0a0-7b3c-7d4e-8f50-000000000009",
      providerConnectionId: null,
    }) as HeldRun;
    const context: ToolCallContext = {
      run,
      check: (request) =>
        ({ allowed: true, request, end: () => undefined }) as RunActionCheck,
      signal: new AbortController().signal,
    };
    expect(await dispatcher.call(context, "git_push", {})).toEqual({
      ok: true,
      tool: "git_push",
      result: {
        branch: "main",
        remote: "origin",
        ref: "refs/heads/main",
        result: "pushed",
      },
    });
    expect(remoteHead(remote, home)).toBe(head(repo, home));
    // The record came before the push: the remote held nothing yet.
    expect(remoteAtRecord).toEqual([null]);
    expect(records.map((entry) => entry.kind)).toEqual([
      "tool_action_started",
      "tool_call_allowed",
    ]);
    expect(records[0]).toMatchObject({
      tool: "git_push",
      capability: "git.push",
      subject: ".",
      destination: { remote: "origin", ref: "refs/heads/main" },
    });
    // The recorder takes the line, which names the remote and the ref and
    // never the remote's address, a folder of this test here.
    const line = enforcementRecordLine(records[0])?.line ?? "";
    expect(line).toContain(
      '"destination":{"remote":"origin","ref":"refs/heads/main"}',
    );
    expect(line).not.toContain("remote.git");
    expect(JSON.stringify(records)).not.toContain(path.basename(base));
  },
);

/** What `git_push` answers for a repository whose own settings steer it. */
const STEERED = Object.freeze({
  ok: false,
  code: "git_failed",
  reason: "repository_config",
});

/** The major and minor version of the machine's Git. */
function gitVersion(base: string, home: string): readonly [number, number] {
  return parseGitVersion(git(base, home, "version")) ?? [0, 0];
}

function atLeast(
  version: readonly [number, number],
  major: number,
  minor: number,
): boolean {
  return version[0] > major || (version[0] === major && version[1] >= minor);
}

/** Starts Git as one before 2.26 answers: it does not know `--show-scope`. */
const oldGit: ExecFileFunction = (file, args, options, callback) =>
  execFile(
    file,
    args.map((arg) => (arg === "--show-scope" ? "--unknown-option" : arg)),
    options,
    callback,
  );

/** A program that leaves a marker, as a command of the configuration. */
async function markerProgram(
  base: string,
): Promise<{ readonly command: string; readonly ran: () => boolean }> {
  const script = path.join(base, "program.sh");
  const marker = path.join(base, "program-ran");
  await writeFile(
    script,
    `#!/bin/sh\necho ran > "${marker.replaceAll("\\", "/")}"\nexit 1\n`,
  );
  return {
    command: `sh '${script.replaceAll("\\", "/")}'`,
    ran: () => existsSync(marker),
  };
}

/** A repository whose branch has its upstream at a bare remote. */
async function withUpstream(base: string, home: string) {
  const { repo, remote } = await withRemote(base, home);
  git(repo, home, "config", "branch.main.remote", "origin");
  git(repo, home, "config", "branch.main.merge", "refs/heads/main");
  const elsewhere = path.join(base, "elsewhere.git");
  await mkdir(elsewhere);
  git(elsewhere, home, "init", "--bare", "--quiet", "--initial-branch=main");
  return { repo, remote, elsewhere };
}

test(
  "a push is refused for settings of the repository's own configuration that steer it, in any case, and nothing is pushed or started",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const { repo, remote, elsewhere } = await withUpstream(base, home);
    const tools = toolsFor(home);
    const program = await markerProgram(base);
    const config = path.join(repo, ".git", "config");
    const url = (folder: string) => folder.replaceAll("\\", "/");
    git(repo, home, "remote", "set-url", "origin", url(remote));
    const own = await readFile(config, "utf8");

    // A few of the settings; the unit test holds every name.
    const settings: readonly (readonly [string, string])[] = [
      [
        '[credential "https://example.invalid"]',
        `uiHelper = ${program.command}`,
      ],
      ['[Remote "origin"]', `PushURL = ${url(elsewhere)}`],
      ['[remote "origin"]', `receivepack = ${program.command}`],
    ];
    for (const [section, setting] of settings) {
      await writeFile(config, `${own}${section}\n\t${setting}\n`);
      expect(
        await run(tools, "git_push", repo),
        `${section} ${setting}`,
      ).toEqual(STEERED);
    }
    expect(program.ran()).toBe(false);
    expect(remoteHead(remote, home)).toBeNull();
    expect(remoteHead(elsewhere, home)).toBeNull();

    // The controls: a plain push follows such a setting, so the test would
    // see one that is not refused.
    await writeFile(
      config,
      `${own}[remote "origin"]\n\tpushurl = ${url(elsewhere)}\n`,
    );
    git(repo, home, "push", "--quiet", "--no-verify", "origin", "main");
    expect(remoteHead(elsewhere, home)).toBe(head(repo, home));
    expect(remoteHead(remote, home)).toBeNull();
    await writeFile(
      config,
      `${own}[remote "origin"]\n\treceivepack = ${program.command}\n`,
    );
    expect(() =>
      git(repo, home, "push", "--quiet", "--no-verify", "origin", "main"),
    ).toThrow();
    expect(program.ran()).toBe(true);

    git(elsewhere, home, "update-ref", "-d", "refs/heads/main");

    // The same repository without any of them still pushes, also with
    // settings that do not steer this push: an account name, a group, and the
    // push URL of two other remotes, one with a name of another case.
    await writeFile(
      config,
      `${own}[credential]\n\tusername = somebody\n` +
        `[remote "upstream"]\n\tpushurl = ${url(elsewhere)}\n` +
        `[remote "Origin"]\n\tpushurl = ${url(elsewhere)}\n` +
        "[remotes]\n\tall = origin upstream\n",
    );
    expect(await run(tools, "git_push", repo)).toMatchObject({ ok: true });
    expect(remoteHead(remote, home)).toBe(head(repo, home));
    expect(remoteHead(elsewhere, home)).toBeNull();
  },
);

test(
  "a push still runs with the same settings in the person's own configuration, on an old Git as well",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const { repo, remote, elsewhere } = await withUpstream(base, home);
    const url = (folder: string) => folder.replaceAll("\\", "/");
    git(repo, home, "remote", "set-url", "origin", url(remote));
    // Also from a file that the person's configuration includes.
    await writeFile(
      path.join(home, "more"),
      `[url "${url(elsewhere)}"]\n\tpushInsteadOf = ${url(remote)}\n`,
    );
    await writeFile(
      path.join(home, ".gitconfig"),
      "[core]\n\tsshCommand = ssh\n[credential]\n\thelper = store\n" +
        '[remote "origin"]\n\treceivepack = git-receive-pack\n' +
        "[include]\n\tpath = more\n",
    );
    expect(await run(toolsFor(home), "git_push", repo)).toMatchObject({
      ok: true,
      result: { result: "pushed" },
    });
    // The person's own setting was followed.
    expect(remoteHead(elsewhere, home)).toBe(head(repo, home));
    expect(remoteHead(remote, home)).toBeNull();
    expect(await run(toolsFor(home, oldGit), "git_push", repo)).toMatchObject({
      ok: true,
      result: { result: "up_to_date" },
    });
  },
);

test(
  "a push is refused for a setting that the repository's configuration includes, or holds for one working tree, on an old Git as well",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const { repo, remote, elsewhere } = await withUpstream(base, home);
    const version = gitVersion(base, home);
    const url = (folder: string) => folder.replaceAll("\\", "/");
    const tools = toolsFor(home);
    const old = toolsFor(home, oldGit);
    const config = path.join(repo, ".git", "config");
    const own = await readFile(config, "utf8");
    const steering = `[remote "origin"]\n\tpushurl = ${url(elsewhere)}\n`;
    const included = path.join(base, "included");
    await writeFile(included, steering);

    for (const section of ["[include]", '[includeIf "gitdir:**/.git"]']) {
      await writeFile(config, `${own}${section}\n\tpath = ${url(included)}\n`);
      expect(await run(tools, "git_push", repo), section).toEqual(STEERED);
      expect(await run(old, "git_push", repo), section).toEqual(STEERED);
    }
    // A condition that only the person's configuration fulfils: Git decides
    // it over the whole configuration, as it does for the push.
    if (atLeast(version, 2, 36)) {
      await writeFile(
        path.join(home, ".gitconfig"),
        '[remote "own"]\n\turl = https://own.example.invalid/x.git\n',
      );
      await writeFile(
        config,
        `${own}[includeIf "hasconfig:remote.*.url:https://own.example.invalid/**"]\n\tpath = ${url(included)}\n`,
      );
      expect(await run(tools, "git_push", repo)).toEqual(STEERED);
      await writeFile(path.join(home, ".gitconfig"), "");
    }
    await writeFile(config, own);

    // A linked worktree reads the common configuration of its repository.
    const linked = path.join(base, "linked");
    git(repo, home, "worktree", "add", "--quiet", "-b", "side", linked);
    git(repo, home, "config", "branch.side.remote", "origin");
    git(repo, home, "config", "branch.side.merge", "refs/heads/side");
    const both = await readFile(config, "utf8");
    await writeFile(config, `${both}${steering}`);
    expect(await run(tools, "git_push", linked)).toEqual(STEERED);
    expect(await run(old, "git_push", linked)).toEqual(STEERED);
    await writeFile(config, both);

    // The configuration of one working tree, the main one and a linked one,
    // where the repository turns it on (Git 2.20).
    if (atLeast(version, 2, 20)) {
      git(repo, home, "config", "extensions.worktreeConfig", "true");
      for (const folder of [repo, linked]) {
        const file = path.resolve(
          folder,
          git(
            folder,
            home,
            "rev-parse",
            "--git-path",
            "config.worktree",
          ).trim(),
        );
        await writeFile(file, steering);
        expect(await run(tools, "git_push", folder)).toEqual(STEERED);
        expect(await run(old, "git_push", folder)).toEqual(STEERED);
        await rm(file);
      }
    }
    expect(remoteHead(elsewhere, home)).toBeNull();
    expect(remoteHead(remote, home)).toBeNull();

    // With none of them, both working trees push.
    expect(await run(tools, "git_push", repo)).toMatchObject({ ok: true });
    expect(await run(tools, "git_push", linked)).toMatchObject({ ok: true });
    expect(remoteHead(remote, home)).toBe(head(repo, home));
  },
);

test(
  "a Git tool refuses a folder that is no longer the folder the link recorded",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    const tool = tools.get("git_status") as Tool;
    const parsed = tool.parse({});
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(
      await parsed.run({
        folder: repo,
        folderIdentity: { dev: "1", ino: "2" },
        signal: new AbortController().signal,
      }),
    ).toEqual({ ok: false, code: "path_refused", reason: "changed" });
  },
);

test(
  "a folder that is not a repository is refused with its own code",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const plain = path.join(base, "plain");
    await mkdir(plain);
    await writeFile(path.join(plain, "a.txt"), "a\n");
    const tools = toolsFor(home);
    expect(await run(tools, "git_status", plain)).toEqual({
      ok: false,
      code: "git_failed",
      reason: "not_a_repository",
    });
  },
);

test(
  "the commit message reaches Git as a message, also when it looks like an option",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    await writeFile(path.join(repo, "a.txt"), "a\n");
    git(repo, home, "add", "a.txt");
    const message = '--amend --author="Someone Else <nobody@example.invalid>"';
    expect(await run(tools, "git_commit", repo, { message })).toMatchObject({
      ok: true,
    });
    expect(git(repo, home, "log", "-1", "--format=%B").trim()).toBe(message);
    expect(git(repo, home, "log", "-1", "--format=%an").trim()).toBe(NAME);
    // The first commit is still there: nothing was amended.
    expect(git(repo, home, "rev-list", "--count", "HEAD").trim()).toBe("2");
    expect(await readFile(path.join(repo, "README.md"), "utf8")).toBe(
      "# Repo\n",
    );
  },
);

test(
  "a commit of named paths can never sweep in a path that no tool may name",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    // A secret file that the repository tracks, and a folder of its own.
    await writeFile(path.join(repo, ".env"), "TOKEN=old-value\n");
    await mkdir(path.join(repo, "src"));
    await writeFile(path.join(repo, "src", "a.ts"), "export const a = 1;\n");
    await writeFile(path.join(repo, "src", "b.ts"), "export const b = 1;\n");
    git(repo, home, "add", "--force", ".env", "src");
    git(repo, home, "commit", "--quiet", "-m", "chore: env and src");
    await clearMarkers(repo);
    const before = head(repo, home);

    // Everything changes in the working tree, and nothing is staged.
    await writeFile(path.join(repo, "README.md"), "# Repo\nchanged\n");
    await writeFile(path.join(repo, ".env"), "TOKEN=secret-value\n");
    await writeFile(path.join(repo, "src", "a.ts"), "export const a = 2;\n");

    // The secret path cannot be named at all.
    expect(
      await run(tools, "git_commit", repo, {
        message: "chore: env",
        paths: [".env"],
      }),
    ).toEqual({ ok: false, code: "path_refused", reason: "secret_path" });
    // `.` is the repository's root, which Git would expand over every
    // tracked change, the modified `.env` with it.
    expect(
      await run(tools, "git_commit", repo, {
        message: "chore: all",
        paths: ["README.md", "."],
      }),
    ).toEqual({ ok: false, code: "path_refused", reason: "dot_segment" });
    // A folder is a pathspec that Git expands over everything under it.
    expect(
      await run(tools, "git_commit", repo, {
        message: "chore: src",
        paths: ["README.md", "src"],
      }),
    ).toEqual({ ok: false, code: "git_failed", reason: "nothing_staged" });
    expect(head(repo, home)).toBe(before);

    // What the tools document is unchanged: the one named path commits, and
    // covers that path only.
    expect(
      await run(tools, "git_commit", repo, {
        message: "docs: readme",
        paths: ["README.md"],
      }),
    ).toMatchObject({ ok: true, result: { paths: ["README.md"] } });
    expect(
      git(repo, home, "show", "--name-only", "--format=", "HEAD").trim(),
    ).toBe("README.md");
    // The secret file changed in the working tree and nowhere else.
    expect(git(repo, home, "show", "HEAD:.env")).toBe("TOKEN=old-value\n");
    expect(git(repo, home, "status", "--porcelain")).toContain(" M .env");
    expect(hooksThatRan(repo)).toEqual([]);

    // The control: Git itself does expand a folder's pathspec, which is what
    // the rule above exists for, so this test would see a regression.
    git(
      repo,
      home,
      "commit",
      "--quiet",
      "--only",
      "-m",
      "chore: plain",
      "--",
      "src",
    );
    expect(
      git(repo, home, "show", "--name-only", "--format=", "HEAD").trim(),
    ).toBe("src/a.ts");
  },
);

test(
  "a commit of a path that a filter driver of the repository stores in another form is refused and runs no driver, although a plain commit of the same path runs one",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    const marker = path.join(repo, ".git", "clean-ran");
    // A clean filter that leaves a marker and passes the content through.
    // `.gitattributes`, which chooses the driver, is a file an agent may
    // write: it is deliberately not on the write deny list.
    git(repo, home, "config", "filter.zz.clean", "tee .git/clean-ran");
    await writeFile(path.join(repo, ".gitattributes"), "README.md filter=zz\n");
    git(repo, home, "add", ".gitattributes");
    git(repo, home, "commit", "--quiet", "-m", "chore: attributes");
    await clearMarkers(repo);
    await rm(marker, { force: true });

    // `git commit --only` re-stages the working-tree content, which is when
    // a clean filter would run.
    await writeFile(path.join(repo, "README.md"), "# Repo\nfiltered\n");
    // With the driver off, the commit would store the file as it lies there.
    const before = head(repo, home);
    await writeFile(path.join(repo, "other.txt"), "other\n");
    expect(
      await run(tools, "git_commit", repo, {
        message: "docs: readme",
        paths: ["other.txt", "README.md"],
      }),
    ).toEqual({ ok: false, code: "git_failed", reason: "filtered_path" });
    expect(existsSync(marker)).toBe(false);
    expect(head(repo, home)).toBe(before);
    expect(git(repo, home, "status", "--porcelain")).toBe(
      " M README.md\n?? other.txt\n",
    );
    // Another path of the same repository is committed, without the driver.
    expect(
      await run(tools, "git_commit", repo, {
        message: "docs: other",
        paths: ["other.txt"],
      }),
    ).toMatchObject({ ok: true });
    expect(existsSync(marker)).toBe(false);

    // Taken out of the index only, and ignored, the file is a deletion for
    // the status, while a commit of its name would store what lies there.
    const exclude = path.join(repo, ".git", "info", "exclude");
    await writeFile(exclude, "README.md\n");
    git(repo, home, "rm", "--quiet", "--cached", "README.md");
    expect(git(repo, home, "status", "--porcelain")).toBe("D  README.md\n");
    const kept = head(repo, home);
    expect(
      await run(tools, "git_commit", repo, {
        message: "docs: readme",
        paths: ["README.md"],
      }),
    ).toEqual({ ok: false, code: "git_failed", reason: "filtered_path" });
    expect(head(repo, home)).toBe(kept);
    git(repo, home, "reset", "--quiet");
    await rm(exclude);
    await rm(marker, { force: true });

    // The control: the same commit by hand does run the driver, so this test
    // would see a regression.
    await writeFile(path.join(repo, "README.md"), "# Repo\nagain\n");
    git(
      repo,
      home,
      "commit",
      "--quiet",
      "--only",
      "-m",
      "chore: plain",
      "--",
      "README.md",
    );
    expect(existsSync(marker)).toBe(true);
  },
);

test(
  "neither a diff nor a commit takes a file from behind a tracked folder that became a link",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    await mkdir(path.join(repo, "dir"));
    await writeFile(path.join(repo, "dir", "a.txt"), "inside\n");
    git(repo, home, "add", "dir/a.txt");
    git(repo, home, "commit", "--quiet", "-m", "chore: folder");
    const before = head(repo, home);

    // Git for Windows does not take a junction for a link, so it lists the
    // file behind it as a change; elsewhere the tracked file is deleted.
    const outside = path.join(base, "outside");
    await mkdir(outside);
    await writeFile(path.join(outside, "a.txt"), "private\n");
    const linked = path.join(repo, "dir");
    await rm(linked, { recursive: true });
    const links = [() => symlink(outside, linked, "junction")];
    if (process.platform === "win32") {
      // Node.js calls a junction to a volume's GUID path a folder.
      const drive = path.parse(outside).root;
      const volume = execFileSync("mountvol", [drive, "/L"], {
        encoding: "utf8",
      }).trim();
      const target = volume + outside.slice(drive.length);
      links.push(async () => {
        execFileSync("cmd", ["/d", "/c", "mklink", "/J", linked, target]);
        expect((await lstat(linked)).isSymbolicLink()).toBe(false);
      });
    }
    for (const link of links) {
      await link();
      if (process.platform === "win32") {
        // The control: Git's own diff reads the file.
        expect(git(repo, home, "diff")).toContain("private");
      }
      expect(await run(tools, "git_diff", repo, {})).toMatchObject({
        ok: true,
        result: { patch: "", files: 0, omitted: 1 },
      });
      expect(
        await run(tools, "git_commit", repo, {
          message: "docs: a",
          paths: ["dir/a.txt"],
        }),
      ).toEqual({ ok: false, code: "path_refused", reason: "alias" });
      expect(head(repo, home)).toBe(before);
      // The link alone; the folder that it leads to stays.
      await unlink(linked).catch(() => rmdir(linked));
      expect(existsSync(path.join(outside, "a.txt"))).toBe(true);
    }
  },
);

test(
  "a diff starts no second Git in a submodule that a file replaced, or the reverse",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const library = await repository(base, home, "library");
    await writeFile(path.join(library, ".env"), "TOKEN=hunter2\n");
    git(library, home, "add", ".env");
    git(library, home, "commit", "--quiet", "-m", "chore: settings");
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    git(
      repo,
      home,
      ...["-c", "protocol.file.allow=always"],
      ...["submodule", "--quiet", "add", library, "sub"],
    );
    git(repo, home, "commit", "--quiet", "-m", "chore: submodule");
    git(repo, home, "config", "diff.submodule", "diff");

    // A program that the submodule's own configuration names for a diff.
    const marker = path.join(base, "external-ran");
    const program = path.join(base, "external.sh");
    await writeFile(program, `#!/bin/sh\necho ran > "${shellPath(marker)}"\n`);
    await chmod(program, 0o755);
    const settings = path.join(repo, ".git", "modules", "sub", "config");
    git(
      repo,
      home,
      ...["config", "--file", settings],
      ...["diff.external", `"${shellPath(program)}"`],
    );

    const sub = path.join(repo, "sub");
    const expectNothingOfTheSubmodule = async (): Promise<void> => {
      const shown = await run(tools, "git_diff", repo, { staged: true });
      expect(shown).toMatchObject({ ok: true });
      const { patch } = (shown as { result: { patch: string } }).result;
      expect(patch).toContain("Subproject commit");
      expect(patch).not.toContain("hunter2");
      expect(existsSync(marker)).toBe(false);
      // The control: Git's own diff starts the second Git, which runs the
      // program. That Git's exit status is of no interest here.
      try {
        git(repo, home, "diff", "--staged", "--ignore-submodules=all");
      } catch {
        // The marker below decides.
      }
      expect(existsSync(marker)).toBe(true);
      await rm(marker);
    };

    git(repo, home, "rm", "--quiet", "--cached", "sub");
    await rm(sub, { recursive: true });
    await writeFile(sub, "a file\n");
    git(repo, home, "add", "sub");
    await expectNothingOfTheSubmodule();

    // The reverse: the file is committed, and the submodule is staged and its
    // folder gone.
    const commit = git(library, home, "rev-parse", "HEAD").trim();
    git(repo, home, "commit", "--quiet", "-m", "chore: file");
    await rm(sub);
    git(repo, home, ...["update-index", "--cacheinfo", `160000,${commit},sub`]);
    await expectNothingOfTheSubmodule();
  },
);

test(
  "a staged diff shows no secret file of a folder that a file of its name replaced, or the reverse",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    const conf = path.join(repo, "conf");
    const secret = "TOKEN=hunter2\n".repeat(20);
    const asFolder = async (): Promise<void> => {
      await mkdir(conf);
      await writeFile(path.join(conf, ".env"), secret);
      git(repo, home, "add", "--all");
    };
    const asFile = async (): Promise<void> => {
      await rm(conf, { recursive: true });
      await writeFile(conf, "a file\n");
      git(repo, home, "add", "--all");
    };
    const expectNoSecret = async (): Promise<void> => {
      // The control: Git's own diff of the name shows the content.
      expect(git(repo, home, "diff", "--staged", "--", "conf")).toContain(
        "hunter2",
      );
      for (const input of [{ staged: true }, { staged: true, path: "conf" }]) {
        const shown = await run(tools, "git_diff", repo, input);
        expect(shown).toMatchObject({ ok: true, result: { omitted: 2 } });
        expect(JSON.stringify(shown)).not.toContain("hunter2");
      }
    };

    await asFolder();
    git(repo, home, "commit", "--quiet", "-m", "chore: folder");
    await asFile();
    await expectNoSecret();

    // The secret file was renamed, so that a list of the changes with
    // renames names its new name alone. That file is an ordinary one.
    await writeFile(path.join(repo, "notes.txt"), `${secret}more\n`);
    git(repo, home, "add", "--all");
    expect(git(repo, home, "diff", "--staged", "--name-only")).not.toContain(
      "conf/.env",
    );
    const renamed = await run(tools, "git_diff", repo, { staged: true });
    expect(renamed).toMatchObject({ ok: true, result: { omitted: 2 } });
    expect(JSON.stringify(renamed)).not.toContain("conf/.env");
    git(repo, home, "rm", "--quiet", "--force", "notes.txt");

    // The reverse: the file is committed, and the folder is staged and gone.
    git(repo, home, "commit", "--quiet", "-m", "chore: file");
    await rm(conf);
    await asFolder();
    await rm(conf, { recursive: true });
    await expectNoSecret();
  },
);

test(
  "a commit of a file that replaced a folder, or the reverse, carries no change that the call did not name",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    const conf = path.join(repo, "conf");
    await mkdir(conf);
    await writeFile(path.join(conf, "x"), "x\n");
    git(repo, home, "add", "--all");
    git(repo, home, "commit", "--quiet", "-m", "chore: folder");

    const commitBoth = async (
      one: string,
      both: readonly string[] | undefined,
      changes: string,
    ): Promise<void> => {
      git(repo, home, "add", "--all");
      const before = head(repo, home);
      const status = git(repo, home, "status", "--porcelain", "--no-renames");
      expect(
        await run(tools, "git_commit", repo, { message: "m", paths: [one] }),
      ).toEqual({ ok: false, code: "git_failed", reason: "not_tracked" });
      expect(head(repo, home)).toBe(before);
      expect(git(repo, home, "status", "--porcelain", "--no-renames")).toBe(
        status,
      );
      expect(
        await run(tools, "git_commit", repo, { message: "m", paths: both }),
      ).toMatchObject({ ok: true });
      expect(
        git(
          repo,
          home,
          ...["diff", "--name-status", "--no-renames", before, "HEAD"],
        ),
      ).toBe(changes);
    };

    await rm(conf, { recursive: true });
    await writeFile(conf, "a file\n");
    await commitBoth("conf", ["conf", "conf/x"], "A\tconf\nD\tconf/x\n");

    // The same by the deletion first and the file after it.
    git(repo, home, "reset", "--quiet", "--soft", "HEAD~1");
    for (const [name, change] of [
      ["conf/x", "D\tconf/x\n"],
      ["conf", "A\tconf\n"],
    ] as const) {
      expect(
        await run(tools, "git_commit", repo, { message: "m", paths: [name] }),
      ).toMatchObject({ ok: true });
      expect(
        git(
          repo,
          home,
          "diff",
          "--name-status",
          "--no-renames",
          "HEAD~1",
          "HEAD",
        ),
      ).toBe(change);
    }

    await rm(conf);
    await mkdir(conf);
    await writeFile(path.join(conf, "y"), "another\n");
    // Git takes no name of a deleted file where a folder is now, so this
    // change is committed as it was staged.
    await commitBoth("conf/y", undefined, "D\tconf\nA\tconf/y\n");
  },
);

test(
  "a commit takes no deletion of a submodule above or below a path that the call names",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    const commit = git(repo, home, "rev-parse", "HEAD").trim();
    const submodule = (name: string): string =>
      git(
        repo,
        home,
        ...["update-index", "--add", "--cacheinfo", `160000,${commit},${name}`],
      );
    const expectRefused = async (name: string): Promise<void> => {
      const before = head(repo, home);
      const index = git(repo, home, "ls-files", "--stage");
      expect(
        await run(tools, "git_commit", repo, { message: "m", paths: [name] }),
      ).toEqual({ ok: false, code: "git_failed", reason: "not_tracked" });
      expect(head(repo, home)).toBe(before);
      expect(git(repo, home, "ls-files", "--stage")).toBe(index);
    };

    // Plain files took the place of the submodule, untracked and staged.
    submodule("lib");
    submodule("other/sub");
    git(repo, home, "commit", "--quiet", "-m", "chore: submodules");
    git(repo, home, "rm", "--quiet", "--cached", "lib");
    await mkdir(path.join(repo, "lib"));
    await writeFile(path.join(repo, "lib", "x"), "x\n");
    await expectRefused("lib/x");
    git(repo, home, "add", "lib/x");
    await expectRefused("lib/x");

    // A file took the place of the folder that the submodule was in.
    git(repo, home, "rm", "--quiet", "--cached", "other/sub");
    await writeFile(path.join(repo, "other"), "a file\n");
    await expectRefused("other");
    git(repo, home, "add", "other");
    await expectRefused("other");
  },
);

/**
 * A file's path as the shell that runs a hook or a filter driver takes it on
 * every platform: with forward slashes, which it reads on Windows as well.
 */
function shellPath(file: string): string {
  return file.split(path.sep).join("/");
}

/**
 * Gives the repository a `post-index-change` hook, which Git runs whenever it
 * writes the index, and answers the marker that the hook leaves: a file
 * outside the repository, which nothing that a command does in it removes.
 */
async function indexHook(base: string, repo: string): Promise<string> {
  const marker = path.join(base, "post-index-change-ran");
  const hook = path.join(repo, ".git", "hooks", "post-index-change");
  await writeFile(
    hook,
    `#!/bin/sh\necho ran >> '${shellPath(marker)}'\nexit 0\n`,
  );
  await chmod(hook, 0o755);
  return marker;
}

/**
 * Gives a file another timestamp and keeps its size, so that a command that
 * refreshes the index reads its content again.
 */
async function retime(file: string, seconds: number): Promise<void> {
  await utimes(file, seconds, seconds);
}

test(
  "no hook and no filter driver of the repository runs for a commit of a new file that is made or that fails after the intent-to-add, although a plain intent-to-add and reset run them",
  { timeout: TIMEOUT },
  async (context) => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    const hookRan = await indexHook(base, repo);
    // A clean filter that passes the content through and leaves a marker
    // outside the repository as well. `.gitattributes`, which chooses the
    // driver, is a file an agent may write.
    const cleanRan = path.join(base, "clean-ran");
    git(
      repo,
      home,
      "config",
      "filter.zz.clean",
      `cat; echo ran >> '${shellPath(cleanRan)}'`,
    );
    await writeFile(path.join(repo, ".gitattributes"), "README.md filter=zz\n");
    git(repo, home, "add", ".gitattributes");
    git(repo, home, "commit", "--quiet", "-m", "chore: attributes");
    if (!existsSync(hookRan)) {
      // Those two commands wrote the index, so the hook would have run: a
      // Git older than 2.22, which has no such hook, or a temporary folder
      // where nothing may be executed keeps it from running here.
      context.skip("Git runs no post-index-change hook here");
    }
    await clearMarkers(repo);
    await rm(hookRan);
    await rm(cleanRan, { force: true });
    const readme = path.join(repo, "README.md");

    // Made. A command that refreshes the index reads README.md again now,
    // which is when a clean filter runs.
    await retime(readme, 1_000_000_000);
    await writeFile(path.join(repo, "fresh.txt"), "fresh\n");
    expect(
      await run(tools, "git_commit", repo, {
        message: "feat: fresh",
        paths: ["fresh.txt"],
      }),
    ).toMatchObject({ ok: true, result: { paths: ["fresh.txt"] } });
    expect(existsSync(hookRan)).toBe(false);
    expect(existsSync(cleanRan)).toBe(false);

    // Failed after the intent-to-add: Git refuses a partial commit while a
    // merge is going on, after the name was written into the index, and the
    // reset puts the index back.
    const before = head(repo, home);
    await retime(readme, 1_000_001_000);
    await writeFile(path.join(repo, "second.txt"), "second\n");
    await writeFile(path.join(repo, ".git", "MERGE_HEAD"), `${before}\n`);
    const index = path.join(repo, ".git", "index");
    const indexBefore = await readFile(index);
    // Git's own refusal, answered as `failed`, with the index written by the
    // intent-to-add and the reset: a refusal of the tool before the
    // intent-to-add (`nothing_staged`, `not_tracked`, and the others) would
    // leave no marker as well, without running either.
    expect(
      await run(tools, "git_commit", repo, {
        message: "feat: second",
        paths: ["second.txt"],
      }),
    ).toEqual({ ok: false, code: "git_failed", reason: "failed" });
    expect((await readFile(index)).equals(indexBefore)).toBe(false);
    expect(existsSync(hookRan)).toBe(false);
    expect(existsSync(cleanRan)).toBe(false);
    expect(hooksThatRan(repo)).toEqual([]);
    expect(head(repo, home)).toBe(before);
    // Read after the markers, since a plain status writes the index.
    expect(git(repo, home, "status", "--porcelain").trim()).toBe(
      "?? second.txt",
    );

    // The controls: the same hook runs for a plain intent-to-add of the same
    // path and for a plain reset of it, so this test would see a regression.
    await rm(hookRan, { force: true });
    git(repo, home, "add", "--intent-to-add", "--", "second.txt");
    expect(existsSync(hookRan)).toBe(true);
    await rm(hookRan);
    await rm(cleanRan, { force: true });
    await retime(readme, 1_000_002_000);
    git(repo, home, "reset", "-q", "HEAD", "--", "second.txt");
    expect(existsSync(hookRan)).toBe(true);
    // The reset refreshes the index before it writes it, which runs the
    // filter for README.md, on Git 2.36 and later: an older Git skipped the
    // refresh for `--quiet`, so the control of the filter holds from 2.36 on.
    const version = parseGitVersion(git(repo, home, "version"));
    const refreshesQuietReset =
      version !== undefined &&
      (version[0] > 2 || (version[0] === 2 && version[1] >= 36));
    if (refreshesQuietReset) {
      expect(existsSync(cleanRan)).toBe(true);
    } else {
      console.info(
        "skipped: Git refreshes no index for `git reset --quiet` here (before 2.36), so the control of the filter has nothing to show",
      );
    }
  },
);

test(
  "git_diff runs no hook of the repository, although a diff writes the index when a file's timestamp changed and a plain diff then runs one",
  { timeout: TIMEOUT },
  async (context) => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    const hookRan = await indexHook(base, repo);
    const readme = path.join(repo, "README.md");
    const index = path.join(repo, ".git", "index");

    // The control first, which also says whether Git runs the hook here: a
    // plain diff reads a file whose timestamp changed while its content did
    // not, refreshes the index, and writes it.
    await retime(readme, 1_000_000_000);
    expect(git(repo, home, "diff")).toBe("");
    if (!existsSync(hookRan)) {
      context.skip("Git runs no post-index-change hook here");
    }
    await rm(hookRan);

    // The tool's diff writes the index as well, and runs no hook for it.
    await retime(readme, 1_000_001_000);
    const before = await readFile(index);
    expect(await run(tools, "git_diff", repo)).toEqual({
      ok: true,
      result: {
        path: null,
        staged: false,
        patch: "",
        files: 0,
        omitted: 0,
        truncated: false,
      },
    });
    expect((await readFile(index)).equals(before)).toBe(false);
    expect(existsSync(hookRan)).toBe(false);
  },
);

test(
  "no hook that the configuration defines runs for a diff, a commit that is made or not, and a push, although plain commands run them",
  { timeout: TIMEOUT },
  async (context) => {
    const { base, home } = await layout();
    const person = path.join(home, ".gitconfig");
    // A maintenance that a setup commit started could still change a ref
    // later and run the hooks below.
    const quiet = "[maintenance]\n\tauto = false\n";
    await writeFile(person, quiet);
    const { repo, remote } = await withUpstream(base, home);
    const tools = toolsFor(home);
    const readme = path.join(repo, "README.md");
    const marker = path.join(repo, ".git", "configured-ran");
    // The receiving side of the push runs these too, in a folder without
    // `.git`, where they leave no marker: this test is about the push itself.
    const hook = (name: string, events: readonly string[]) =>
      `[hook "${name}"]\n\tcommand = "echo ran 2>/dev/null >.git/configured-ran || :"\n` +
      events.map((event) => `\tevent = ${event}\n`).join("");
    const events = [
      "pre-commit",
      "prepare-commit-msg",
      "commit-msg",
      "post-commit",
      "post-index-change",
      "reference-transaction",
      "pre-push",
    ];
    const config = path.join(repo, ".git", "config");
    const own = await readFile(config, "utf8");
    await writeFile(person, quiet + hook("Person's own.lint", events));

    // The control first, which also says whether Git runs such hooks here.
    await retime(readme, 1_000_000_000);
    git(repo, home, "diff");
    if (!existsSync(marker)) {
      context.skip("Git runs no hook of the configuration here (before 2.54)");
    }
    await rm(marker);

    // The hooks of the person's configuration and of the repository's.
    await writeFile(config, own + hook("repository", events));
    await retime(readme, 1_000_001_000);
    expect(await run(tools, "git_diff", repo)).toMatchObject({ ok: true });
    await writeFile(path.join(repo, "fresh.txt"), "fresh\n");
    const fresh = { message: "feat: fresh", paths: ["fresh.txt"] };
    // Not made: Git refuses a partial commit during a merge, after the
    // intent-to-add, and the reset puts the index back.
    const merge = path.join(repo, ".git", "MERGE_HEAD");
    await writeFile(merge, `${head(repo, home)}\n`);
    expect(await run(tools, "git_commit", repo, fresh)).toMatchObject({
      reason: "failed",
    });
    await rm(merge);
    expect(await run(tools, "git_commit", repo, fresh)).toMatchObject({
      ok: true,
    });
    expect(existsSync(marker)).toBe(false);

    // The repository's own hook refuses a push, the person's does not.
    expect(await run(tools, "git_push", repo)).toEqual(STEERED);
    await writeFile(config, own);
    expect(await run(tools, "git_push", repo)).toMatchObject({ ok: true });
    expect(remoteHead(remote, home)).toBe(head(repo, home));
    expect(existsSync(marker)).toBe(false);

    // The control of the push: a plain one runs a hook for the ref that it
    // changes here.
    git(repo, home, "update-ref", "-d", "refs/remotes/origin/main");
    await rm(marker, { force: true });
    git(repo, home, "push", "--quiet", "--no-verify", "origin", "main");
    expect(existsSync(marker)).toBe(true);
  },
);

test(
  "a hook of the configuration whose name cannot be given to Git stops a diff",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    const person = path.join(home, ".gitconfig");
    // The second name is a byte that is no UTF-8, and the option for the third
    // one does not fit where Git for Windows keeps it.
    for (const [name, answer] of [
      ["a=b", { reason: "failed" }],
      ["\xff", { reason: "failed" }],
      ["'".repeat(8200), { reason: "failed" }],
      ["a-b", { ok: true }],
    ] as const) {
      await writeFile(person, `[hook "${name}"]\n\tcommand = :\n`, "latin1");
      expect(
        await run(tools, "git_diff", repo),
        name.slice(0, 9),
      ).toMatchObject(answer);
    }
  },
);

test(
  "a Git tool refuses a folder whose own repository is gone while a folder above it is one",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const outer = await repository(base, home, "outer");
    const inner = path.join(outer, "inner");
    await mkdir(inner);
    git(inner, home, "init", "--quiet", "--initial-branch=main");
    git(inner, home, "config", "user.name", NAME);
    git(inner, home, "config", "user.email", EMAIL);
    git(inner, home, "config", "core.autocrlf", "false");
    await writeFile(path.join(inner, "own.txt"), "own\n");
    git(inner, home, "add", "own.txt");
    git(inner, home, "commit", "--quiet", "-m", "chore: inner");
    const tools = toolsFor(home);
    // While the folder is its own repository, it answers for itself.
    expect(await run(tools, "git_status", inner)).toMatchObject({
      ok: true,
      result: { branch: "main" },
    });

    // Its `.git` disappears after the folder was checked: the folder is
    // still the same folder, so its recorded identity still holds, and Git
    // would now discover the repository of the folder above it.
    await rm(path.join(inner, ".git"), { recursive: true, force: true });
    const outerHead = head(outer, home);
    for (const [name, input] of [
      ["git_status", {}],
      ["git_diff", {}],
      ["git_commit", { message: "feat: x" }],
      ["git_push", {}],
    ] as const) {
      expect(await run(tools, name, inner, input)).toEqual({
        ok: false,
        code: "git_failed",
        reason: "not_a_repository",
      });
    }
    expect(head(outer, home)).toBe(outerHead);
    // The control: Git does find the folder above, which is what the check
    // exists for.
    expect(git(inner, home, "rev-parse", "--show-cdup").trim()).toBe("../");
  },
);

test(
  "a commit is refused where Git could take an identity that the repository never configured",
  { timeout: TIMEOUT },
  async () => {
    const { base, home } = await layout();
    const repo = await repository(base, home, "project");
    const tools = toolsFor(home);
    git(repo, home, "config", "--unset", "user.name");
    git(repo, home, "config", "--unset", "user.email");
    await writeFile(path.join(repo, "a.txt"), "a\n");
    git(repo, home, "add", "a.txt");
    const before = head(repo, home);

    // What the tool does needs nothing of the machine; the two controls do,
    // so each is asked of the machine first. No identity variable is added
    // to make an identity work: `EMAIL` alone is one of the sources that
    // `user.useConfigOnly=true` shuts off, and giving Git a name as well
    // would stop testing what Git takes on its own.
    const machine = buildGitEnvironment(
      toolEnvironment(home),
      process.platform,
    );
    const outside = { ...machine, EMAIL: "guessed@example.invalid" };
    const answers = (
      environment: Readonly<Record<string, string>>,
    ): boolean => {
      try {
        gitWith(repo, environment, "var", "GIT_AUTHOR_IDENT");
        return true;
      } catch {
        return false;
      }
    };

    // The control of the option itself, with the very environment the tools
    // run Git in: where Git builds an identity from outside the
    // configuration, `user.useConfigOnly=true` refuses the same command.
    if (answers(outside)) {
      expect(gitWith(repo, outside, "var", "GIT_AUTHOR_IDENT")).toContain(
        "guessed@example.invalid",
      );
      expect(() =>
        gitWith(
          repo,
          outside,
          "-c",
          "user.useConfigOnly=true",
          "var",
          "GIT_AUTHOR_IDENT",
        ),
      ).toThrow();
    } else {
      // `EMAIL` gives Git an address but no name, and an empty Git home
      // leaves it without one on some machines (the Ubuntu runner, whose
      // account has no full name), so there is nothing here to control. The
      // platform-independent proof that the option is passed is the unit
      // test that holds it in the exact argument arrays of both checks and
      // of the commit (`git-tools.test.ts`).
      console.info(
        `skipped: Git builds no identity from outside the configuration on ${process.platform} here, so the control of user.useConfigOnly=true has nothing to show`,
      );
    }

    // The tool refuses, and nothing was committed. This holds on every
    // machine, whatever Git could or could not have built.
    expect(
      await run(tools, "git_commit", repo, { message: "feat: x" }),
    ).toEqual({ ok: false, code: "git_failed", reason: "no_identity" });
    expect(head(repo, home)).toBe(before);
    expect(git(repo, home, "diff", "--cached", "--name-only").trim()).toBe(
      "a.txt",
    );

    // The end-to-end control: where the machine can invent an identity with
    // no variable at all, from its user and a host name that carries a
    // domain, a plain commit in the tools' own environment does land under
    // it, which is the hole that the option closes.
    if (answers(machine)) {
      gitWith(
        repo,
        machine,
        "commit",
        "--quiet",
        "--no-verify",
        "-m",
        "chore: invented",
      );
      expect(head(repo, home)).not.toBe(before);
      expect(git(repo, home, "log", "-1", "--format=%ae").trim()).not.toBe(
        EMAIL,
      );
    } else {
      console.info(
        `skipped: Git invents no identity of its own on ${process.platform} here (a host name with no domain, or an account with no name), so there is no commit to show landing`,
      );
    }
    // The repository configures no identity through any of it.
    expect(() => git(repo, home, "config", "--get", "user.email")).toThrow();
    expect(() => git(repo, home, "config", "--get", "author.email")).toThrow();
  },
);
