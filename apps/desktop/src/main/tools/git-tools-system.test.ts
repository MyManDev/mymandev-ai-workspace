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
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  buildGitEnvironment,
  buildGitPushEnvironment,
  createGitRunner,
  findGitExecutable,
  GIT_PUSH_GLOBAL_ARGS,
  parseGitVersion,
} from "../git-process.ts";
import type { FileIdentity } from "../repository-links/identity.ts";
import { isExecutableFile } from "../repository-system.ts";
import { createGitTools, GIT_TOOL_LIMITS } from "./git-tools.ts";
import { createSystemReadToolFileSystem } from "./read-tools.ts";
import type { Tool, ToolRunOutcome } from "./tool-dispatcher.ts";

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
function toolsFor(home: string): ReadonlyMap<string, Tool> {
  const source = toolEnvironment(home);
  const locateGit = () =>
    findGitExecutable(source, process.platform, path, isExecutableFile);
  const tools = createGitTools({
    runner: createGitRunner({
      execFile,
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

/** Writes the hooks that leave a marker in `.git` when Git runs them. */
async function writeHooks(repo: string): Promise<void> {
  const folder = path.join(repo, ".git", "hooks");
  await mkdir(folder, { recursive: true });
  for (const hook of HOOKS) {
    const file = path.join(folder, hook);
    await writeFile(file, `#!/bin/sh\necho ran > .git/${hook}-ran\nexit 0\n`);
    await chmod(file, 0o755);
  }
}

/** Removes the markers, so that a setup commit does not count as a tool's. */
async function clearMarkers(repo: string): Promise<void> {
  for (const hook of HOOKS) {
    await rm(path.join(repo, ".git", `${hook}-ran`), { force: true });
  }
}

function hooksThatRan(repo: string): string[] {
  return HOOKS.filter((hook) =>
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
  "a commit of named paths takes their working-tree content and leaves the index alone; an untracked path is refused",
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

    // A new file is not tracked, so a commit that stages nothing cannot
    // include it by name.
    await writeFile(path.join(repo, "fresh.txt"), "fresh\n");
    expect(
      await run(tools, "git_commit", repo, {
        message: "feat: fresh",
        paths: ["fresh.txt"],
      }),
    ).toEqual({ ok: false, code: "git_failed", reason: "not_tracked" });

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
    // The other file is still staged and uncommitted: the index was not
    // touched, and nothing was staged.
    expect(git(repo, home, "diff", "--cached", "--name-only").trim()).toBe(
      "other.txt",
    );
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
  "a commit runs no filter driver of the repository, although a plain commit of the same paths runs one",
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
    expect(
      await run(tools, "git_commit", repo, {
        message: "docs: readme",
        paths: ["README.md"],
      }),
    ).toMatchObject({ ok: true });
    expect(existsSync(marker)).toBe(false);
    expect(git(repo, home, "show", "HEAD:README.md")).toBe(
      "# Repo\nfiltered\n",
    );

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
