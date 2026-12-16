// The Git tools with a Git runner that answers a script, so that every
// refusal and every argument of every command is covered without a real
// repository. `git-tools-system.test.ts` runs the same tools on real
// repositories with the real `git`.
import path from "node:path";
import { expect, test } from "vitest";
import type { FileIdentity } from "../repository-links/identity.ts";
import type { GitLimits, GitOutcome, GitRunner } from "../git-process.ts";
import { GIT_TOOL_REFUSALS } from "./git-refusals.ts";
import {
  createGitTools,
  GIT_TOOL_LIMITS,
  GIT_TOOL_NAMES,
  NO_HOOKS_FOLDER,
  type GitToolFileSystem,
} from "./git-tools.ts";
import type { ToolFileStat } from "./read-tools.ts";
import {
  createToolRegistry,
  type Tool,
  type ToolRunContext,
  type ToolRunOutcome,
} from "./tool-dispatcher.ts";

const FOLDER = "/repo";
const IDENTITY: FileIdentity = Object.freeze({ dev: "7", ino: "11" });
const SHA = "a".repeat(40);
const OTHER_SHA = "b".repeat(40);

interface GitCall {
  readonly cwd: string;
  readonly args: readonly string[];
  readonly limits: GitLimits;
}

function ok(stdout = ""): GitOutcome {
  return { ok: true, stdout };
}

function exited(exitCode: number, stderr = "", stdout = ""): GitOutcome {
  return { ok: false, failure: "exit", exitCode, stdout, stderr };
}

function broke(
  failure: "timeout" | "too-large" | "git-missing",
  stdout = "",
): GitOutcome {
  return { ok: false, failure, exitCode: null, stdout, stderr: "" };
}

/** A runner that answers the first matching reply, `ok("")` otherwise. */
function runnerDouble() {
  const calls: GitCall[] = [];
  const replies: {
    readonly holds: string;
    readonly reply: (call: GitCall) => GitOutcome;
  }[] = [];
  const runner: GitRunner = Object.freeze({
    run: (
      cwd: string,
      args: readonly string[],
      limits: GitLimits,
    ): Promise<GitOutcome> => {
      const call: GitCall = { cwd, args: [...args], limits };
      calls.push(call);
      for (const entry of replies) {
        if (args.includes(entry.holds)) {
          return Promise.resolve(entry.reply(call));
        }
      }
      return Promise.resolve(ok());
    },
  });
  return {
    runner,
    calls,
    /** Answers every command whose arguments hold `holds`. */
    answer(holds: string, reply: GitOutcome | ((call: GitCall) => GitOutcome)) {
      replies.push({
        holds,
        reply: typeof reply === "function" ? reply : () => reply,
      });
    },
    /** The one command whose arguments hold `holds`. */
    call(holds: string): GitCall {
      const found = calls.filter((entry) => entry.args.includes(holds));
      expect(found).toHaveLength(1);
      return found[0] as GitCall;
    },
  };
}

function statOf(over: Partial<ToolFileStat> = {}): ToolFileStat {
  return Object.freeze({
    kind: "file",
    dev: 7n,
    ino: 99n,
    nlink: 1n,
    size: 10n,
    ctime: 1n,
    ...over,
  });
}

const FOLDER_STAT = statOf({ kind: "directory", ino: 11n });

/**
 * A file system in which the repository's folder has the recorded identity
 * and every named path has the stat it is given; an unnamed path is missing.
 * `reals` gives the real path of a path that is reached through a link or by
 * another spelling of a name; every other path is its own real path.
 */
function filesDouble(
  stats: Readonly<Record<string, ToolFileStat>> = {},
  reals: Readonly<Record<string, string>> = {},
) {
  const files: GitToolFileSystem = Object.freeze({
    realpath: (target: string) => Promise.resolve(reals[target] ?? target),
    lstat: (target: string) => {
      if (target === FOLDER) {
        return Promise.resolve(FOLDER_STAT);
      }
      const stat = stats[target];
      if (stat === undefined) {
        const error: NodeJS.ErrnoException = new Error("missing");
        error.code = "ENOENT";
        return Promise.reject(error);
      }
      return Promise.resolve(stat);
    },
  });
  return files;
}

interface Harness {
  readonly tools: ReadonlyMap<string, Tool>;
  readonly read: ReturnType<typeof runnerDouble>;
  readonly push: ReturnType<typeof runnerDouble>;
  readonly context: ToolRunContext;
}

function setup(
  stats: Readonly<Record<string, ToolFileStat>> = {},
  identity: FileIdentity = IDENTITY,
  reals: Readonly<Record<string, string>> = {},
): Harness {
  const read = runnerDouble();
  const push = runnerDouble();
  const tools = createGitTools({
    runner: read.runner,
    pushRunner: push.runner,
    files: filesDouble(stats, reals),
    pathApi: path.posix,
  });
  return {
    tools: new Map(tools.map((tool) => [tool.name, tool])),
    read,
    push,
    context: {
      folder: FOLDER,
      folderIdentity: identity,
      signal: new AbortController().signal,
    },
  };
}

async function call(
  harness: Harness,
  name: string,
  input: unknown = {},
): Promise<ToolRunOutcome> {
  const tool = harness.tools.get(name) as Tool;
  const parsed = tool.parse(input);
  if (!parsed.ok) {
    throw new Error("invalid input");
  }
  return parsed.run(harness.context);
}

/** Whether an input parses at all, which the dispatcher checks first. */
function parses(harness: Harness, name: string, input: unknown): boolean {
  return (harness.tools.get(name) as Tool).parse(input).ok;
}

/** The porcelain v2 output of a status with these records. */
function porcelain(
  records: readonly string[],
  headers: readonly string[] = [
    `branch.oid ${SHA}`,
    "branch.head main",
    "branch.upstream origin/main",
    "branch.ab +1 -0",
  ],
): string {
  return [...headers.map((header) => `# ${header}`), ...records]
    .map((record) => `${record}\0`)
    .join("");
}

/** A changed record of porcelain v2: `1 <XY> ... <path>`. */
function changed(code: string, file: string): string {
  return `1 ${code} N... 100644 100644 100644 ${SHA} ${OTHER_SHA} ${file}`;
}

test("the four tools name one capability each, and only a commit and a push are recorded before they act", () => {
  const harness = setup();
  const tools = [...harness.tools.values()];
  expect(tools.map((tool) => tool.name)).toEqual([
    "git_status",
    "git_diff",
    "git_commit",
    "git_push",
  ]);
  expect(
    tools.map((tool) => [tool.name, tool.capability, tool.subject]),
  ).toEqual([
    ["git_status", "repo.read", null],
    ["git_diff", "repo.read", null],
    ["git_commit", "git.commit", "path"],
    ["git_push", "git.push", "path"],
  ]);
  // The registry holds a tool of a mutating capability to a fitting subject.
  expect(() => createToolRegistry(tools)).not.toThrow();
  expect(GIT_TOOL_NAMES).toEqual({
    status: "git_status",
    diff: "git_diff",
    commit: "git_commit",
    push: "git_push",
  });
  expect(Object.isFrozen(GIT_TOOL_REFUSALS)).toBe(true);
});

test("the Git refusal codes are a closed list", () => {
  expect(GIT_TOOL_REFUSALS).toEqual([
    "git_unavailable",
    "not_a_repository",
    "untrusted",
    "timeout",
    "no_identity",
    "nothing_staged",
    "not_tracked",
    "detached_head",
    "no_upstream",
    "behind_upstream",
    "push_rejected",
    "failed",
  ]);
  expect(Object.isFrozen(GIT_TOOL_REFUSALS)).toBe(true);
});

test("a commit's recorded subject is the one path it covers, and `.` for anything else; a push's is always `.`", () => {
  const harness = setup();
  const commit = harness.tools.get("git_commit") as Tool;
  const subject = (input: unknown) => {
    const parsed = commit.parse(input);
    return parsed.ok ? parsed.subject : null;
  };
  expect(subject({ message: "m" })).toEqual({ ok: true, text: "." });
  expect(subject({ message: "m", paths: ["src/a.ts"] })).toEqual({
    ok: true,
    text: "src/a.ts",
  });
  expect(subject({ message: "m", paths: ["a.ts", "b.ts"] })).toEqual({
    ok: true,
    text: ".",
  });
  const push = harness.tools.get("git_push") as Tool;
  const parsedPush = push.parse({});
  expect(parsedPush.ok && parsedPush.subject).toEqual({ ok: true, text: "." });
});

test("a message that breaks the rules, and an unknown field, do not parse", () => {
  const harness = setup();
  expect(parses(harness, "git_commit", { message: "feat: add" })).toBe(true);
  expect(parses(harness, "git_commit", { message: "" })).toBe(false);
  expect(parses(harness, "git_commit", { message: "   \n " })).toBe(false);
  expect(parses(harness, "git_commit", { message: "a\u0000b" })).toBe(false);
  expect(parses(harness, "git_commit", { message: "a\rb" })).toBe(false);
  expect(parses(harness, "git_commit", { message: "a\u001bb" })).toBe(false);
  expect(parses(harness, "git_commit", { message: "a\u007fb" })).toBe(false);
  expect(parses(harness, "git_commit", { message: "a\ud800b" })).toBe(false);
  // A line feed, and a message that starts with a dash, are ordinary text.
  expect(parses(harness, "git_commit", { message: "a\nb" })).toBe(true);
  expect(parses(harness, "git_commit", { message: "--amend" })).toBe(true);
  // A Persian zero-width non-joiner and a Hindi zero-width joiner are text,
  // not a refusal (Project Manager decision of 2026-12-14).
  expect(parses(harness, "git_commit", { message: "a\u200cb" })).toBe(true);
  expect(parses(harness, "git_commit", { message: "a\u200db" })).toBe(true);
  // A character that reorders text is refused: a message is the one text an
  // agent writes that a human reviewer reads without `displayText`.
  for (const reordering of [
    "\u202a",
    "\u202b",
    "\u202c",
    "\u202d",
    "\u202e",
    "\u2066",
    "\u2067",
    "\u2068",
    "\u2069",
    "\u200e",
    "\u200f",
  ]) {
    expect(
      parses(harness, "git_commit", { message: `fix: a${reordering}b` }),
    ).toBe(false);
  }
  // A message that a reader would see nothing of is refused, which `trim()`
  // alone does not catch: a zero-width character is no whitespace.
  expect(parses(harness, "git_commit", { message: "\u200b" })).toBe(false);
  expect(
    parses(harness, "git_commit", { message: " \u200c\u200d\ufeff\n" }),
  ).toBe(false);
  expect(parses(harness, "git_commit", { message: "\u200ba" })).toBe(true);
  expect(
    parses(harness, "git_commit", {
      message: "x".repeat(GIT_TOOL_LIMITS.maxMessageLength),
    }),
  ).toBe(true);
  expect(
    parses(harness, "git_commit", {
      message: "x".repeat(GIT_TOOL_LIMITS.maxMessageLength + 1),
    }),
  ).toBe(false);
  expect(parses(harness, "git_commit", { message: "m", paths: [] })).toBe(
    false,
  );
  expect(
    parses(harness, "git_commit", {
      message: "m",
      paths: Array.from(
        { length: GIT_TOOL_LIMITS.maxCommitPaths + 1 },
        (_value, index) => `f${String(index)}.ts`,
      ),
    }),
  ).toBe(false);
  expect(parses(harness, "git_commit", { message: "m", extra: 1 })).toBe(false);
  expect(parses(harness, "git_status", {})).toBe(true);
  expect(parses(harness, "git_status", { path: "." })).toBe(false);
  expect(parses(harness, "git_push", { force: true })).toBe(false);
  expect(parses(harness, "git_diff", { staged: "yes" })).toBe(false);
});

test("git_status answers the branch, the counts, and the changed paths, and leaves out a path that no tool could name", async () => {
  const harness = setup();
  harness.read.answer(
    "status",
    ok(
      porcelain([
        changed("M.", "src/a.ts"),
        changed(".M", ".env"),
        changed("M.", ".git/config"),
        `2 R. N... 100644 100644 100644 ${SHA} ${OTHER_SHA} R100 new.ts`,
        "old.ts",
        "? untracked.txt",
        "! ignored.txt",
        `u UU N... 100644 100644 100644 100644 ${SHA} ${SHA} ${SHA} both.ts`,
      ]),
    ),
  );
  const outcome = await call(harness, "git_status");
  expect(outcome).toEqual({
    ok: true,
    result: {
      branch: "main",
      detached: false,
      commit: SHA,
      upstream: "origin/main",
      ahead: 1,
      behind: 0,
      summary: { staged: 3, unstaged: 1, untracked: 1, conflicted: 1 },
      changes: [
        { path: "src/a.ts", index: "M", worktree: ".", renamedFrom: null },
        { path: "new.ts", index: "R", worktree: ".", renamedFrom: "old.ts" },
        { path: "untracked.txt", index: "?", worktree: "?", renamedFrom: null },
        { path: "both.ts", index: "U", worktree: "U", renamedFrom: null },
      ],
      // `.env` and `.git/config`; an ignored path is not a change.
      omitted: 2,
      truncated: false,
    },
  });
  // The status is read with the filter drivers of the repository turned off,
  // in the repository's own folder.
  const status = harness.read.call("status");
  expect(status.cwd).toBe(FOLDER);
  expect(status.args).toContain("--porcelain=v2");
  expect(status.args).toContain("--ignore-submodules=all");
});

test("git_status counts the changes it leaves out at the bound and says that it is truncated", async () => {
  const harness = setup();
  const many = Array.from(
    { length: GIT_TOOL_LIMITS.maxChanges + 2 },
    (_value, index) => changed("M.", `f${String(index)}.ts`),
  );
  harness.read.answer("status", ok(porcelain(many)));
  const outcome = await call(harness, "git_status");
  expect(outcome.ok).toBe(true);
  const result = (outcome as { result: { changes: unknown[] } }).result;
  expect(result.changes).toHaveLength(GIT_TOOL_LIMITS.maxChanges);
  expect(outcome).toMatchObject({
    result: { omitted: 0, truncated: true },
  });
});

test("a detached HEAD and a branch without an upstream are answered as such", async () => {
  const harness = setup();
  harness.read.answer(
    "status",
    ok(porcelain([], [`branch.oid ${SHA}`, "branch.head (detached)"])),
  );
  expect(await call(harness, "git_status")).toMatchObject({
    result: { branch: null, detached: true, upstream: null, behind: null },
  });
});

test("a repository folder that is not the folder the link recorded refuses every Git tool, and nothing runs", async () => {
  for (const name of Object.values(GIT_TOOL_NAMES)) {
    const harness = setup({}, { dev: "7", ino: "12" });
    const input = name === "git_commit" ? { message: "m" } : {};
    expect(await call(harness, name, input)).toEqual({
      ok: false,
      code: "path_refused",
      reason: "changed",
    });
    expect(harness.read.calls).toHaveLength(0);
    expect(harness.push.calls).toHaveLength(0);
  }
});

test("git_diff runs with every program of a diff turned off, and shows the working tree against the index by default", async () => {
  const harness = setup({ "/repo/src/a.ts": statOf() });
  harness.read.answer("--name-only", ok("src/a.ts\0"));
  harness.read.answer("-U3", (callArgs) =>
    callArgs.args.includes("--name-only") ? ok("src/a.ts\0") : ok("patch\n"),
  );
  const outcome = await call(harness, "git_diff");
  expect(outcome).toEqual({
    ok: true,
    result: {
      path: null,
      staged: false,
      patch: "patch\n",
      files: 1,
      omitted: 0,
      truncated: false,
    },
  });
  const patch = harness.read.calls.at(-1) as GitCall;
  expect(patch.args).toContain("--no-ext-diff");
  expect(patch.args).toContain("--no-textconv");
  expect(patch.args).toContain("--ignore-submodules=all");
  // Every command of a diff takes its pathspecs literally.
  for (const entry of harness.read.calls.filter((one) =>
    one.args.includes("diff"),
  )) {
    expect(entry.args).toContain("--literal-pathspecs");
  }
  expect(patch.args).not.toContain("--staged");
  // The paths come after `--`, never as an option.
  expect(patch.args.slice(patch.args.indexOf("--"))).toEqual([
    "--",
    "src/a.ts",
  ]);
  expect(patch.limits.maxBytes).toBe(GIT_TOOL_LIMITS.maxDiffBytes);
});

test("git_diff shows the staged changes when asked, and narrows to one path", async () => {
  const harness = setup({ "/repo/src/a.ts": statOf() });
  harness.read.answer("--name-only", ok("src/a.ts\0"));
  harness.read.answer("-U3", (callArgs) =>
    callArgs.args.includes("--name-only") ? ok("src/a.ts\0") : ok("staged\n"),
  );
  expect(
    await call(harness, "git_diff", { staged: true, path: "src/a.ts" }),
  ).toMatchObject({
    ok: true,
    result: { path: "src/a.ts", staged: true, patch: "staged\n" },
  });
  for (const entry of harness.read.calls.filter((one) =>
    one.args.includes("diff"),
  )) {
    expect(entry.args).toContain("--staged");
  }
});

test("git_diff refuses a path that the lexical rules refuse, with the rules' reason, and runs nothing", async () => {
  const harness = setup();
  expect(await call(harness, "git_diff", { path: ".git/config" })).toEqual({
    ok: false,
    code: "path_refused",
    reason: "git",
  });
  expect(await call(harness, "git_diff", { path: "../outside" })).toEqual({
    ok: false,
    code: "path_refused",
    reason: "dot_dot",
  });
  expect(await call(harness, "git_diff", { path: ".env" })).toEqual({
    ok: false,
    code: "path_refused",
    reason: "secret_path",
  });
  expect(harness.read.calls).toHaveLength(0);
});

test("git_diff leaves out a secret path, a hard link, a file on another device, and a link, and counts them", async () => {
  const harness = setup({
    "/repo/src/a.ts": statOf(),
    "/repo/linked.ts": statOf({ nlink: 2n }),
    "/repo/mounted.ts": statOf({ dev: 8n }),
    "/repo/pointer.ts": statOf({ kind: "link" }),
    "/repo/gone.ts": statOf(),
  });
  harness.read.answer(
    "--name-only",
    ok(".env\0src/a.ts\0linked.ts\0mounted.ts\0pointer.ts\0deleted.ts\0"),
  );
  const outcome = await call(harness, "git_diff");
  expect(outcome).toMatchObject({
    ok: true,
    // A deleted path has no file left to check, so it stays.
    result: { files: 2, omitted: 4, truncated: false },
  });
  const patch = harness.read.calls.at(-1) as GitCall;
  expect(patch.args.slice(patch.args.indexOf("--"))).toEqual([
    "--",
    "src/a.ts",
    "deleted.ts",
  ]);
});

test("git_diff answers nothing to show without running a patch command", async () => {
  const harness = setup();
  harness.read.answer("--name-only", ok(""));
  expect(await call(harness, "git_diff")).toMatchObject({
    ok: true,
    result: { patch: "", files: 0, omitted: 0, truncated: false },
  });
  expect(
    harness.read.calls.filter((one) => one.args.includes("diff")),
  ).toHaveLength(1);
});

test("a diff larger than the bound is refused with the size code, since the command was killed", async () => {
  const harness = setup({ "/repo/src/a.ts": statOf() });
  harness.read.answer("--name-only", ok("src/a.ts\0"));
  harness.read.answer("-U3", (callArgs) =>
    callArgs.args.includes("--name-only")
      ? ok("src/a.ts\0")
      : broke("too-large"),
  );
  expect(await call(harness, "git_diff")).toEqual({
    ok: false,
    code: "answer_too_large",
  });
});

test("a diff over more paths than the bound covers the first of them and says that it is truncated", async () => {
  const stats: Record<string, ToolFileStat> = {};
  const names: string[] = [];
  for (let index = 0; index < GIT_TOOL_LIMITS.maxDiffPaths + 3; index += 1) {
    const name = `f${String(index)}.ts`;
    names.push(name);
    stats[`/repo/${name}`] = statOf();
  }
  const harness = setup(stats);
  harness.read.answer("--name-only", ok(names.map((n) => `${n}\0`).join("")));
  expect(await call(harness, "git_diff")).toMatchObject({
    ok: true,
    result: {
      files: GIT_TOOL_LIMITS.maxDiffPaths,
      omitted: 0,
      truncated: true,
    },
  });
});

test("git_commit refuses a repository without the identity Git would use, and never sets one", async () => {
  // `git var` answers the identity Git would really write, from `author.*`
  // and `committer.*` as well as `user.*`, and exits non-zero rather than
  // answer one it guessed from the machine's user and host name.
  for (const missing of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"]) {
    const harness = setup();
    harness.read.answer("var", (callArgs) =>
      callArgs.args.includes(missing)
        ? exited(128, "fatal: unable to auto-detect email address")
        : ok(IDENT),
    );
    harness.read.answer("--get", ok("set\0"));
    expect(await call(harness, "git_commit", { message: "feat: x" })).toEqual({
      ok: false,
      code: "git_failed",
      reason: "no_identity",
    });
    // Nothing was committed, and no identity was passed to Git.
    expect(harness.read.calls.some((one) => one.args.includes("commit"))).toBe(
      false,
    );
    for (const one of harness.read.calls) {
      expect(one.args.join(" ")).not.toContain("user.name=");
      expect(one.args.join(" ")).not.toContain("user.email=");
    }
  }
});

/** The identity that `git var` writes in a test repository. Nobody's own. */
const IDENT = "Repository Tester <repository-tester@example.invalid> 1 +0000\n";

/** Answers an identity and a status with one staged path. */
function readyToCommit(harness: Harness, records = [changed("M.", "a.ts")]) {
  harness.read.answer("var", ok(IDENT));
  harness.read.answer("--get", ok("set\0"));
  harness.read.answer("status", ok(porcelain(records)));
  harness.read.answer("--verify", ok(`${SHA}\n`));
  harness.read.answer("symbolic-ref", ok("main\n"));
}

test("git_commit commits what is staged with the hooks off, never amends, never signs, and never names an author", async () => {
  const harness = setup();
  readyToCommit(harness);
  expect(await call(harness, "git_commit", { message: "feat: add a" })).toEqual(
    {
      ok: true,
      result: { commit: SHA, branch: "main", paths: null },
    },
  );
  const commit = harness.read.call("commit");
  expect(commit.cwd).toBe(FOLDER);
  expect(commit.args).toEqual([
    "--literal-pathspecs",
    "-c",
    `core.hooksPath=/repo/.git/${NO_HOOKS_FOLDER}`,
    "-c",
    "user.useConfigOnly=true",
    "commit",
    "--no-verify",
    "--no-gpg-sign",
    "--quiet",
    "--cleanup=whitespace",
    "-m",
    "feat: add a",
  ]);
  const everything = harness.read.calls.flatMap((one) => one.args);
  expect(everything).not.toContain("--amend");
  expect(everything).not.toContain("--author");
  expect(everything).not.toContain("add");
  expect(everything).not.toContain("-S");
  expect(everything).not.toContain("--gpg-sign");
});

test("git_commit commits the named paths after `--`, and what is staged for another path stays staged", async () => {
  const harness = setup();
  readyToCommit(harness, [changed(".M", "src/a.ts"), changed(".M", "b.ts")]);
  expect(
    await call(harness, "git_commit", {
      message: "fix: two",
      paths: ["src/a.ts", "b.ts"],
    }),
  ).toEqual({
    ok: true,
    result: { commit: SHA, branch: "main", paths: ["src/a.ts", "b.ts"] },
  });
  const commit = harness.read.call("commit");
  expect(commit.args).toContain("--only");
  expect(commit.args.slice(commit.args.indexOf("--"))).toEqual([
    "--",
    "src/a.ts",
    "b.ts",
  ]);
});

test("git_commit refuses when nothing is staged, and when no named path changed, and stages nothing", async () => {
  const empty = setup();
  readyToCommit(empty, []);
  expect(await call(empty, "git_commit", { message: "chore: none" })).toEqual({
    ok: false,
    code: "git_failed",
    reason: "nothing_staged",
  });
  expect(empty.read.calls.some((one) => one.args.includes("commit"))).toBe(
    false,
  );

  const unstaged = setup();
  readyToCommit(unstaged, [changed(".M", "a.ts")]);
  expect(
    await call(unstaged, "git_commit", { message: "chore: unstaged" }),
  ).toMatchObject({ ok: false, reason: "nothing_staged" });

  const other = setup();
  readyToCommit(other, [changed("M.", "a.ts")]);
  expect(
    await call(other, "git_commit", { message: "chore: x", paths: ["b.ts"] }),
  ).toMatchObject({ ok: false, reason: "nothing_staged" });
});

test("git_commit commits a file that Git does not track yet: only its name goes into the index, and only for the paths the call named", async () => {
  const harness = setup({
    "/repo/fresh.ts": statOf(),
    "/repo/untouched.ts": statOf(),
  });
  // Another new file that the call does not name: nothing of it may reach
  // the index or the commit.
  readyToCommit(harness, [
    "? fresh.ts",
    "? untouched.ts",
    changed(".M", "other.ts"),
  ]);
  expect(
    await call(harness, "git_commit", {
      message: "feat: fresh",
      paths: ["fresh.ts"],
    }),
  ).toEqual({
    ok: true,
    result: { commit: SHA, branch: "main", paths: ["fresh.ts"] },
  });
  // The one `git add` these tools run: the name of the new file and nothing
  // of its content, over the paths of this call alone.
  const add = harness.read.call("add");
  expect(add.cwd).toBe(FOLDER);
  expect(add.args).toEqual([
    "--literal-pathspecs",
    "add",
    "--intent-to-add",
    "--",
    "fresh.ts",
  ]);
  // The entry is left alone once the commit is made: removing it would stage
  // the deletion of the file that was just committed.
  expect(
    harness.read.calls.some((one) => one.args.includes("update-index")),
  ).toBe(false);
  // The commit still covers the named path only.
  const commit = harness.read.call("commit");
  expect(commit.args).toContain("--only");
  expect(commit.args.slice(commit.args.indexOf("--"))).toEqual([
    "--",
    "fresh.ts",
  ]);
  // The add runs after the identity check and immediately before the commit.
  const order = harness.read.calls.map((one) =>
    one.args.includes("add")
      ? "add"
      : one.args.includes("commit")
        ? "commit"
        : one.args.includes("var")
          ? "var"
          : "other",
  );
  expect(order.indexOf("add")).toBe(order.indexOf("commit") - 1);
  expect(order.indexOf("var")).toBeLessThan(order.indexOf("add"));
});

test("git_commit commits a new file and a changed one together, and names only the new one to the index", async () => {
  const harness = setup({ "/repo/src/fresh.ts": statOf() });
  readyToCommit(harness, ["? src/fresh.ts", changed(".M", "b.ts")]);
  expect(
    await call(harness, "git_commit", {
      message: "feat: both",
      paths: ["src/fresh.ts", "b.ts"],
    }),
  ).toMatchObject({
    ok: true,
    result: { paths: ["src/fresh.ts", "b.ts"] },
  });
  expect(harness.read.call("add").args.slice(-2)).toEqual([
    "--",
    "src/fresh.ts",
  ]);
  const commit = harness.read.call("commit");
  expect(commit.args.slice(commit.args.indexOf("--"))).toEqual([
    "--",
    "src/fresh.ts",
    "b.ts",
  ]);
});

test("git_commit commits a new file that the status collapsed into its folder", async () => {
  const harness = setup({ "/repo/new/deep/fresh.ts": statOf() });
  readyToCommit(harness, ["? new/"]);
  expect(
    await call(harness, "git_commit", {
      message: "feat: deep",
      paths: ["new/deep/fresh.ts"],
    }),
  ).toMatchObject({ ok: true, result: { paths: ["new/deep/fresh.ts"] } });
  expect(harness.read.call("add").args.slice(-2)).toEqual([
    "--",
    "new/deep/fresh.ts",
  ]);
  // A path beside that folder is no change of this repository.
  const other = setup({ "/repo/newer/fresh.ts": statOf() });
  readyToCommit(other, ["? new/"]);
  expect(
    await call(other, "git_commit", {
      message: "feat: beside",
      paths: ["newer/fresh.ts"],
    }),
  ).toEqual({ ok: false, code: "git_failed", reason: "nothing_staged" });
});

test("git_commit refuses a new file of the write deny list, and reads nothing before it does", async () => {
  for (const named of [
    ".husky/pre-commit",
    ".github/workflows/ci.yml",
    "scripts/build.mjs",
    "packages/app/eslint.config.mjs",
  ]) {
    const harness = setup({ [`/repo/${named}`]: statOf() });
    readyToCommit(harness, [`? ${named}`]);
    expect(
      await call(harness, "git_commit", {
        message: "chore: x",
        paths: [named],
      }),
      named,
    ).toEqual({ ok: false, code: "path_denied" });
    // Nothing was added to the index, and nothing was committed.
    expect(harness.read.calls.some((one) => one.args.includes("add"))).toBe(
      false,
    );
    expect(harness.read.calls.some((one) => one.args.includes("commit"))).toBe(
      false,
    );
  }
});

test("git_commit refuses a new file that the path rules refuse, whether or not it is there", async () => {
  const harness = setup({ "/repo/.env": statOf() });
  readyToCommit(harness, ["? .env"]);
  expect(
    await call(harness, "git_commit", { message: "chore: x", paths: [".env"] }),
  ).toEqual({ ok: false, code: "path_refused", reason: "secret_path" });
  // The lexical rules run before anything is read or run.
  expect(harness.read.calls).toHaveLength(0);
});

test("git_commit refuses a new file that is not a regular file of this repository", async () => {
  const cases: readonly (readonly [
    string,
    Partial<ToolFileStat> | null,
    ToolRunOutcome,
  ])[] = [
    [
      "a link",
      { kind: "link" },
      { ok: false, code: "path_refused", reason: "alias" },
    ],
    [
      "a hard-linked file",
      { nlink: 2n },
      { ok: false, code: "path_refused", reason: "hard_link" },
    ],
    [
      "a file on another device",
      { dev: 9n },
      { ok: false, code: "path_refused", reason: "other_device" },
    ],
    [
      "a folder",
      { kind: "directory" },
      { ok: false, code: "git_failed", reason: "nothing_staged" },
    ],
    [
      "nothing",
      null,
      { ok: false, code: "git_failed", reason: "nothing_staged" },
    ],
  ];
  for (const [what, stat, expected] of cases) {
    const harness = setup(
      stat === null ? {} : { "/repo/fresh.ts": statOf(stat) },
    );
    readyToCommit(harness, ["? fresh.ts"]);
    expect(
      await call(harness, "git_commit", {
        message: "feat: fresh",
        paths: ["fresh.ts"],
      }),
      what,
    ).toEqual(expected);
    expect(
      harness.read.calls.some((one) => one.args.includes("add")),
      what,
    ).toBe(false);
  }
});

test("git_commit refuses a new file whose folder above it is reached through a link, and one whose own name is spelled otherwise", async () => {
  // The real path of the folder above the file is not that folder: a link, a
  // junction, or a name in another case on the way to it.
  const above = setup({ "/repo/new/fresh.ts": statOf() }, IDENTITY, {
    "/repo/new": "/repo/elsewhere",
  });
  readyToCommit(above, ["? new/"]);
  expect(
    await call(above, "git_commit", {
      message: "feat: linked",
      paths: ["new/fresh.ts"],
    }),
  ).toEqual({ ok: false, code: "path_refused", reason: "alias" });
  expect(above.read.calls.some((one) => one.args.includes("add"))).toBe(false);

  // The file is there, but under a name of another spelling: a short name, or
  // another case on a file system that folds case.
  const leaf = setup({ "/repo/new/Fresh.ts": statOf() }, IDENTITY, {
    "/repo/new/Fresh.ts": "/repo/new/fresh.ts",
  });
  readyToCommit(leaf, ["? new/"]);
  expect(
    await call(leaf, "git_commit", {
      message: "feat: spelled otherwise",
      paths: ["new/Fresh.ts"],
    }),
  ).toEqual({ ok: false, code: "path_refused", reason: "alias" });
  expect(leaf.read.calls.some((one) => one.args.includes("add"))).toBe(false);
});

test("git_commit refuses a new file that Git tracks paths under, and asks Git itself", async () => {
  // A tracked folder that was deleted and replaced by a file of its name:
  // `git add` would replace the entries under it and the commit would record
  // their deletion, so one named path would commit a whole folder away.
  const harness = setup({ "/repo/lib": statOf() });
  readyToCommit(harness, [
    changed(".D", "lib/a.ts"),
    changed(".D", "lib/b.ts"),
    "? lib",
  ]);
  harness.read.answer("ls-files", ok("lib/a.ts\0lib/b.ts\0"));
  expect(
    await call(harness, "git_commit", { message: "feat: lib", paths: ["lib"] }),
  ).toEqual({ ok: false, code: "git_failed", reason: "not_tracked" });
  // Git's own index is asked, not the status, so an entry that no change
  // lists (`assume-unchanged`, `skip-worktree`) counts as well.
  const listed = harness.read.call("ls-files");
  expect(listed.args).toEqual([
    "--literal-pathspecs",
    "ls-files",
    "-z",
    "--cached",
    "--",
    "lib/",
  ]);
  expect(harness.read.calls.some((one) => one.args.includes("add"))).toBe(
    false,
  );
  expect(harness.read.calls.some((one) => one.args.includes("commit"))).toBe(
    false,
  );

  // A listing that could not be read refuses the commit as well.
  const unread = setup({ "/repo/lib": statOf() });
  readyToCommit(unread, ["? lib"]);
  unread.read.answer("ls-files", broke("too-large"));
  expect(
    await call(unread, "git_commit", { message: "feat: lib", paths: ["lib"] }),
  ).toMatchObject({ ok: false, code: "answer_too_large" });
  expect(unread.read.calls.some((one) => one.args.includes("add"))).toBe(false);
});

test("a commit that failed while HEAD moved keeps the entries that commit holds and removes the others", async () => {
  // The commit may have been written and the command killed afterwards, or
  // another commit may have landed in that instant; the two are answered the
  // same, as before, but the index must not keep a name that no commit holds.
  const gone = setup({ "/repo/fresh.ts": statOf() });
  let reads = 0;
  gone.read.answer("--verify", () => {
    reads += 1;
    return ok(`${reads === 1 ? SHA : OTHER_SHA}\n`);
  });
  readyToCommit(gone, ["? fresh.ts"]);
  gone.read.answer("commit", exited(1, "fatal: something"));
  expect(
    await call(gone, "git_commit", {
      message: "feat: fresh",
      paths: ["fresh.ts"],
    }),
  ).toMatchObject({ ok: true, result: { commit: OTHER_SHA } });
  expect(gone.read.call("ls-tree").args).toEqual([
    "--literal-pathspecs",
    "ls-tree",
    "-z",
    "-r",
    "--name-only",
    OTHER_SHA,
    "--",
    "fresh.ts",
  ]);
  expect(gone.read.call("update-index").args).toContain("--force-remove");

  // The commit holds the path, so Git filled its entry with what was
  // committed and removing it would stage that file's deletion.
  const held = setup({ "/repo/fresh.ts": statOf() });
  let seen = 0;
  held.read.answer("--verify", () => {
    seen += 1;
    return ok(`${seen === 1 ? SHA : OTHER_SHA}\n`);
  });
  readyToCommit(held, ["? fresh.ts"]);
  held.read.answer("commit", broke("timeout"));
  held.read.answer("ls-tree", ok("fresh.ts\0"));
  expect(
    await call(held, "git_commit", {
      message: "feat: fresh",
      paths: ["fresh.ts"],
    }),
  ).toMatchObject({ ok: true, result: { commit: OTHER_SHA } });
  expect(held.read.calls.some((one) => one.args.includes("update-index"))).toBe(
    false,
  );
});

test("git_commit refuses a name that the status lists as a change and as an untracked file", async () => {
  const harness = setup({ "/repo/a.ts": statOf() });
  // A staged deletion of a file that is there again: Git tracks no such
  // path, and an entry of the name would commit it back as HEAD holds it.
  readyToCommit(harness, [changed("D.", "a.ts"), "? a.ts"]);
  expect(
    await call(harness, "git_commit", { message: "chore: x", paths: ["a.ts"] }),
  ).toEqual({ ok: false, code: "git_failed", reason: "not_tracked" });
  expect(harness.read.calls.some((one) => one.args.includes("add"))).toBe(
    false,
  );
  expect(harness.read.calls.some((one) => one.args.includes("commit"))).toBe(
    false,
  );
});

test("a commit that was not made leaves no index entry of a new file behind", async () => {
  const failing = setup({ "/repo/fresh.ts": statOf() });
  readyToCommit(failing, ["? fresh.ts"]);
  failing.read.answer("commit", exited(1, "fatal: cannot do a partial commit"));
  expect(
    await call(failing, "git_commit", {
      message: "feat: fresh",
      paths: ["fresh.ts"],
    }),
  ).toEqual({ ok: false, code: "git_failed", reason: "failed" });
  const undone = failing.read.call("update-index");
  expect(undone.args).toEqual([
    "--literal-pathspecs",
    "update-index",
    "--force-remove",
    "--",
    "fresh.ts",
  ]);

  // The same when the entry itself could not be written.
  const unaddable = setup({ "/repo/fresh.ts": statOf() });
  readyToCommit(unaddable, ["? fresh.ts"]);
  unaddable.read.answer("add", exited(1, "fatal: unable to write index"));
  expect(
    await call(unaddable, "git_commit", {
      message: "feat: fresh",
      paths: ["fresh.ts"],
    }),
  ).toEqual({ ok: false, code: "git_failed", reason: "failed" });
  expect(unaddable.read.calls.some((one) => one.args.includes("commit"))).toBe(
    false,
  );
  expect(unaddable.read.call("update-index").args).toContain("--force-remove");

  // An aborted run still has the entry removed: the commit may have been
  // killed, and the index must not keep what the call put in it.
  const aborting = setup({ "/repo/fresh.ts": statOf() });
  readyToCommit(aborting, ["? fresh.ts"]);
  const controller = new AbortController();
  aborting.read.answer("commit", () => {
    controller.abort();
    return broke("timeout");
  });
  expect(
    await call(
      {
        ...aborting,
        context: { ...aborting.context, signal: controller.signal },
      },
      "git_commit",
      { message: "feat: fresh", paths: ["fresh.ts"] },
    ),
  ).toMatchObject({ ok: false, code: "git_failed" });
  expect(aborting.read.call("update-index").args).toContain("--force-remove");
});

test("a commit whose HEAD cannot be read afterwards reads it once more, and keeps the entry unless HEAD stood still", async () => {
  // The second read says that `HEAD` did not move, so no commit was made and
  // the entry goes; the answer stays the failure of the first read.
  const stood = setup({ "/repo/fresh.ts": statOf() });
  // Registered first, so that it answers before the ready-made reply.
  let reads = 0;
  stood.read.answer("--verify", () => {
    reads += 1;
    return reads === 2 ? broke("timeout") : ok(`${SHA}\n`);
  });
  readyToCommit(stood, ["? fresh.ts"]);
  expect(
    await call(stood, "git_commit", {
      message: "feat: fresh",
      paths: ["fresh.ts"],
    }),
  ).toEqual({ ok: false, code: "git_failed", reason: "timeout" });
  expect(stood.read.call("update-index").args).toContain("--force-remove");

  // `HEAD` moved and the commit it holds now holds the file, so Git filled
  // that entry with what was committed and it stays: removing it would stage
  // the deletion of a file that is in the commit.
  const moved = setup({ "/repo/fresh.ts": statOf() });
  let seen = 0;
  moved.read.answer("--verify", () => {
    seen += 1;
    if (seen === 2) {
      return broke("timeout");
    }
    return ok(`${seen === 1 ? SHA : OTHER_SHA}\n`);
  });
  readyToCommit(moved, ["? fresh.ts"]);
  moved.read.answer("ls-tree", ok("fresh.ts\0"));
  expect(
    await call(moved, "git_commit", {
      message: "feat: fresh",
      paths: ["fresh.ts"],
    }),
  ).toEqual({ ok: false, code: "git_failed", reason: "timeout" });
  expect(
    moved.read.calls.some((one) => one.args.includes("update-index")),
  ).toBe(false);

  // `HEAD` moved to a commit that does not hold the file, which is another
  // commit than this one: the entry is still the name alone, and it goes.
  const other = setup({ "/repo/fresh.ts": statOf() });
  let reading = 0;
  other.read.answer("--verify", () => {
    reading += 1;
    if (reading === 2) {
      return broke("timeout");
    }
    return ok(`${reading === 1 ? SHA : OTHER_SHA}\n`);
  });
  readyToCommit(other, ["? fresh.ts"]);
  expect(
    await call(other, "git_commit", {
      message: "feat: fresh",
      paths: ["fresh.ts"],
    }),
  ).toEqual({ ok: false, code: "git_failed", reason: "timeout" });
  expect(other.read.call("update-index").args).toContain("--force-remove");

  // A second read that fails as well leaves every entry, since a commit that
  // was made may hold them.
  const unknown = setup({ "/repo/fresh.ts": statOf() });
  let tries = 0;
  unknown.read.answer("--verify", () => {
    tries += 1;
    return tries === 1 ? ok(`${SHA}\n`) : broke("timeout");
  });
  readyToCommit(unknown, ["? fresh.ts"]);
  expect(
    await call(unknown, "git_commit", {
      message: "feat: fresh",
      paths: ["fresh.ts"],
    }),
  ).toEqual({ ok: false, code: "git_failed", reason: "timeout" });
  expect(
    unknown.read.calls.some((one) => one.args.includes("update-index")),
  ).toBe(false);
});

test("git_commit refuses a named path that the lexical rules refuse before anything runs", async () => {
  const harness = setup();
  readyToCommit(harness);
  expect(
    await call(harness, "git_commit", {
      message: "chore: x",
      paths: ["src/a.ts", "../outside.ts"],
    }),
  ).toEqual({ ok: false, code: "path_refused", reason: "dot_dot" });
  expect(harness.read.calls).toHaveLength(0);
});

test("git_commit may commit a change of a tracked path that the write tools refuse, because a commit writes no file", async () => {
  const harness = setup();
  readyToCommit(harness, [changed(".M", ".github/workflows/ci.yml")]);
  expect(
    await call(harness, "git_commit", {
      message: "ci: update",
      paths: [".github/workflows/ci.yml"],
    }),
  ).toMatchObject({ ok: true, result: { commit: SHA } });
});

test("a commit whose ID Git does not write as an ID is a failure", async () => {
  const harness = setup();
  // Registered first, so that it answers before the ready-made reply.
  harness.read.answer("--verify", ok("not-a-commit-id\n"));
  readyToCommit(harness);
  expect(await call(harness, "git_commit", { message: "feat: x" })).toEqual({
    ok: false,
    code: "git_failed",
    reason: "failed",
  });
});

test("git_push goes only to the branch's configured upstream, with no force of any kind", async () => {
  const harness = setup();
  harness.read.answer("symbolic-ref", ok("main\n"));
  harness.read.answer("--get", (callArgs) =>
    callArgs.args.includes("branch.main.remote")
      ? ok("origin\0")
      : ok("refs/heads/main\0"),
  );
  harness.read.answer("status", ok(porcelain([])));
  harness.push.answer(
    "push",
    ok(`To remote\n\trefs/heads/main:refs/heads/main\tok\nDone\n`),
  );
  expect(await call(harness, "git_push")).toEqual({
    ok: true,
    result: {
      branch: "main",
      remote: "origin",
      ref: "refs/heads/main",
      result: "pushed",
    },
  });
  const push = harness.push.call("push");
  expect(push.cwd).toBe(FOLDER);
  expect(push.args).toEqual([
    "-c",
    `core.hooksPath=/repo/.git/${NO_HOOKS_FOLDER}`,
    "push",
    "--porcelain",
    "--no-verify",
    "--no-signed",
    "--no-follow-tags",
    "--recurse-submodules=no",
    "origin",
    "refs/heads/main:refs/heads/main",
  ]);
  for (const forbidden of [
    "--force",
    "--force-with-lease",
    "--delete",
    "--all",
    "--mirror",
    "--tags",
    "-f",
  ]) {
    expect(push.args).not.toContain(forbidden);
  }
  // The push runs on its own runner; the read runner never pushes.
  expect(harness.read.calls.some((one) => one.args.includes("push"))).toBe(
    false,
  );
});

test("git_push answers that the upstream was already up to date", async () => {
  const harness = setup();
  harness.read.answer("symbolic-ref", ok("main\n"));
  harness.read.answer("--get", (callArgs) =>
    callArgs.args.includes("branch.main.remote")
      ? ok("origin\0")
      : ok("refs/heads/main\0"),
  );
  harness.push.answer(
    "push",
    ok("To remote\n=\trefs/heads/main:refs/heads/main\tup to date\nDone\n"),
  );
  expect(await call(harness, "git_push")).toMatchObject({
    result: { result: "up_to_date" },
  });
});

test("git_push refuses a detached HEAD, a branch with no upstream, and a remote that is not a name", async () => {
  const detached = setup();
  detached.read.answer("symbolic-ref", exited(1));
  expect(await call(detached, "git_push")).toEqual({
    ok: false,
    code: "git_failed",
    reason: "detached_head",
  });
  expect(detached.push.calls).toHaveLength(0);

  for (const missing of ["branch.main.remote", "branch.main.merge"]) {
    const harness = setup();
    harness.read.answer("symbolic-ref", ok("main\n"));
    harness.read.answer("--get", (callArgs) =>
      callArgs.args.includes(missing) ? exited(1) : ok("origin\0"),
    );
    expect(await call(harness, "git_push")).toEqual({
      ok: false,
      code: "git_failed",
      reason: "no_upstream",
    });
    expect(harness.push.calls).toHaveLength(0);
  }

  const odd = setup();
  odd.read.answer("symbolic-ref", ok("main\n"));
  odd.read.answer("--get", (callArgs) =>
    callArgs.args.includes("branch.main.remote")
      ? ok("--upload-pack=touch x\0")
      : ok("refs/heads/main\0"),
  );
  expect(await call(odd, "git_push")).toMatchObject({ reason: "no_upstream" });
  expect(odd.push.calls).toHaveLength(0);
});

test("git_push refuses a branch that is behind its upstream instead of bringing it up to date", async () => {
  const harness = setup();
  harness.read.answer("symbolic-ref", ok("main\n"));
  harness.read.answer("--get", (callArgs) =>
    callArgs.args.includes("branch.main.remote")
      ? ok("origin\0")
      : ok("refs/heads/main\0"),
  );
  harness.read.answer(
    "status",
    ok(
      porcelain(
        [],
        [
          `branch.oid ${SHA}`,
          "branch.head main",
          "branch.upstream origin/main",
          "branch.ab +1 -2",
        ],
      ),
    ),
  );
  expect(await call(harness, "git_push")).toEqual({
    ok: false,
    code: "git_failed",
    reason: "behind_upstream",
  });
  expect(harness.push.calls).toHaveLength(0);
  // Nothing was fetched, merged, rebased, or checked out.
  const everything = [...harness.read.calls, ...harness.push.calls].flatMap(
    (one) => one.args,
  );
  for (const forbidden of ["fetch", "pull", "merge", "rebase", "checkout"]) {
    expect(everything).not.toContain(forbidden);
  }
});

test("a remote that refuses the update is a rejection, whether Git says so in its output or on exit", async () => {
  const ready = (harness: Harness) => {
    harness.read.answer("symbolic-ref", ok("main\n"));
    harness.read.answer("--get", (callArgs) =>
      callArgs.args.includes("branch.main.remote")
        ? ok("origin\0")
        : ok("refs/heads/main\0"),
    );
  };
  const flagged = setup();
  ready(flagged);
  flagged.push.answer(
    "push",
    ok("To remote\n!\trefs/heads/main:refs/heads/main\t[rejected]\nDone\n"),
  );
  expect(await call(flagged, "git_push")).toEqual({
    ok: false,
    code: "git_failed",
    reason: "push_rejected",
  });

  const exitedPush = setup();
  ready(exitedPush);
  exitedPush.push.answer(
    "push",
    exited(1, "! [rejected] main -> main (non-fast-forward)\n"),
  );
  expect(await call(exitedPush, "git_push")).toMatchObject({
    reason: "push_rejected",
  });

  const broken = setup();
  ready(broken);
  broken.push.answer("push", exited(128, "fatal: could not read from remote"));
  expect(await call(broken, "git_push")).toMatchObject({ reason: "failed" });
});

test("every failure of Git maps to a fixed code, and none of Git's text is answered", async () => {
  const cases: readonly [GitOutcome, string][] = [
    [broke("git-missing"), "git_unavailable"],
    [broke("timeout"), "timeout"],
    [
      exited(128, "fatal: detected dubious ownership in repository"),
      "untrusted",
    ],
    [
      exited(128, "fatal: not a git repository (or any parent up to /)"),
      "not_a_repository",
    ],
    [exited(1, "fatal: something else"), "failed"],
    [
      { ok: false, failure: "spawn", exitCode: null, stdout: "", stderr: "" },
      "failed",
    ],
  ];
  for (const [outcome, reason] of cases) {
    const harness = setup();
    harness.read.answer("status", outcome);
    const answer = await call(harness, "git_status");
    expect(answer).toEqual({ ok: false, code: "git_failed", reason });
    expect(GIT_TOOL_REFUSALS).toContain(reason);
    expect(JSON.stringify(answer)).not.toContain("fatal");
  }
});

test("a filter driver that cannot be turned off stops the command", async () => {
  const harness = setup();
  harness.read.answer("--get-regexp", ok("filter.a=b.clean\0"));
  expect(await call(harness, "git_status")).toEqual({
    ok: false,
    code: "git_failed",
    reason: "failed",
  });
  expect(harness.read.calls.some((one) => one.args.includes("status"))).toBe(
    false,
  );
});

test("an aborted run answers `aborted` and runs nothing more", async () => {
  const harness = setup();
  const controller = new AbortController();
  const context: ToolRunContext = {
    ...harness.context,
    signal: controller.signal,
  };
  harness.read.answer("status", () => {
    controller.abort();
    return ok(porcelain([]));
  });
  const tool = harness.tools.get("git_status") as Tool;
  const parsed = tool.parse({});
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) {
    return;
  }
  expect(await parsed.run(context)).toEqual({ ok: false, code: "aborted" });
});

test("git_commit refuses unless every named path is itself a change, so no pathspec sweeps another path in", async () => {
  // A secret path cannot be named at all, which is where the rule starts.
  const secret = setup();
  readyToCommit(secret, [changed(".M", ".env")]);
  expect(
    await call(secret, "git_commit", {
      message: "chore: env",
      paths: [".env"],
    }),
  ).toEqual({ ok: false, code: "path_refused", reason: "secret_path" });
  expect(secret.read.calls).toHaveLength(0);

  // `.` passes the lexical rules as the repository's root, and Git would
  // commit every tracked change with it, the modified `.env` included.
  const root = setup();
  readyToCommit(root, [changed(".M", "README.md"), changed(".M", ".env")]);
  expect(
    await call(root, "git_commit", {
      message: "chore: all",
      paths: ["README.md", "."],
    }),
  ).toEqual({ ok: false, code: "path_refused", reason: "dot_segment" });
  expect(root.read.calls).toHaveLength(0);

  // A folder is a pathspec that Git expands over everything under it, so a
  // path that is no change of its own refuses the commit.
  const folder = setup();
  readyToCommit(folder, [
    changed(".M", "README.md"),
    changed(".M", "src/a.ts"),
  ]);
  expect(
    await call(folder, "git_commit", {
      message: "chore: src",
      paths: ["README.md", "src"],
    }),
  ).toEqual({ ok: false, code: "git_failed", reason: "nothing_staged" });
  expect(folder.read.calls.some((one) => one.args.includes("commit"))).toBe(
    false,
  );

  // The same for a path that names nothing at all beside one that changed.
  const unknown = setup();
  readyToCommit(unknown, [changed(".M", "README.md")]);
  expect(
    await call(unknown, "git_commit", {
      message: "chore: two",
      paths: ["README.md", "gone.ts"],
    }),
  ).toMatchObject({ ok: false, reason: "nothing_staged" });
  expect(unknown.read.calls.some((one) => one.args.includes("commit"))).toBe(
    false,
  );

  // What the documentation promises is unchanged: one named path that
  // changed commits, beside a change that nothing named.
  const one = setup();
  readyToCommit(one, [changed(".M", "README.md"), changed(".M", ".env")]);
  expect(
    await call(one, "git_commit", {
      message: "docs: readme",
      paths: ["README.md"],
    }),
  ).toMatchObject({ ok: true, result: { paths: ["README.md"] } });
  const commit = one.read.call("commit");
  expect(commit.args.slice(commit.args.indexOf("--"))).toEqual([
    "--",
    "README.md",
  ]);

  // Several paths that each changed commit, and a rename may be named by
  // either of its two paths.
  const several = setup();
  readyToCommit(several, [
    changed(".M", "a.ts"),
    changed(".M", "b.ts"),
    `2 R. N... 100644 100644 100644 ${SHA} ${OTHER_SHA} R100 new.ts`,
    "old.ts",
  ]);
  expect(
    await call(several, "git_commit", {
      message: "chore: three",
      paths: ["a.ts", "b.ts", "old.ts"],
    }),
  ).toMatchObject({ ok: true, result: { paths: ["a.ts", "b.ts", "old.ts"] } });
});

test("git_commit turns the filter drivers of the repository off, as every other command does", async () => {
  // `git commit --only` re-stages the working-tree content, which runs a
  // driver's `clean` or `process` program, and `.gitattributes` chooses the
  // driver.
  const harness = setup();
  readyToCommit(harness, [changed(".M", "a.ts")]);
  harness.read.answer(
    "--get-regexp",
    ok("filter.zz.clean\0filter.zz.smudge\0"),
  );
  expect(
    await call(harness, "git_commit", { message: "fix: a", paths: ["a.ts"] }),
  ).toMatchObject({ ok: true });
  const commit = harness.read.call("commit");
  const before = commit.args.slice(0, commit.args.indexOf("commit"));
  for (const setting of [
    "filter.zz.clean=",
    "filter.zz.smudge=",
    "filter.zz.process=",
    "filter.zz.required=false",
  ]) {
    expect(before).toContain(setting);
  }
});

test("a commit that Git wrote before it was killed is answered as made, and one that moved nothing is the failure", async () => {
  // The output bound kills Git after the commit object and the ref are
  // written, so whether the commit was made is read from `HEAD`.
  const made = setup();
  let reads = 0;
  made.read.answer("--verify", () => {
    reads += 1;
    return ok(reads === 1 ? `${OTHER_SHA}\n` : `${SHA}\n`);
  });
  made.read.answer("commit", broke("too-large"));
  readyToCommit(made);
  expect(await call(made, "git_commit", { message: "feat: big" })).toEqual({
    ok: true,
    result: { commit: SHA, branch: "main", paths: null },
  });

  // A commit that failed with `HEAD` where it was is the failure it is.
  const nothing = setup();
  nothing.read.answer("commit", broke("too-large"));
  readyToCommit(nothing);
  expect(await call(nothing, "git_commit", { message: "feat: big" })).toEqual({
    ok: false,
    code: "answer_too_large",
  });

  const refused = setup();
  refused.read.answer("commit", exited(1, "fatal: something else"));
  readyToCommit(refused);
  expect(
    await call(refused, "git_commit", { message: "feat: x" }),
  ).toMatchObject({ ok: false, code: "git_failed", reason: "failed" });
});

/** Answers a branch with a configured upstream and a remote that exists. */
function readyToPush(
  harness: Harness,
  values: Readonly<Record<string, GitOutcome>> = {},
) {
  harness.read.answer("symbolic-ref", ok("main\n"));
  harness.read.answer("--get", (callArgs) => {
    for (const [key, reply] of Object.entries(values)) {
      if (callArgs.args.includes(key)) {
        return reply;
      }
    }
    if (callArgs.args.includes("branch.main.remote")) {
      return ok("origin\0");
    }
    if (callArgs.args.includes("remote.origin.url")) {
      return ok("https://example.invalid/project.git\0");
    }
    return ok("refs/heads/main\0");
  });
}

test("a push that the remote refused is a rejection although the repository turned Git's advice hints off", async () => {
  // `--porcelain` writes the `!` flag of a rejected ref to standard output
  // and Git exits non-zero; `advice.pushNonFastForward=false` of the
  // repository leaves no "rejected" in the text on standard error.
  const harness = setup();
  readyToPush(harness);
  harness.push.answer(
    "push",
    exited(
      1,
      "error: failed to push some refs to 'remote'\n",
      "To remote\n!\trefs/heads/main:refs/heads/main\t[rejected] (fetch first)\nDone\n",
    ),
  );
  expect(await call(harness, "git_push")).toEqual({
    ok: false,
    code: "git_failed",
    reason: "push_rejected",
  });
});

test("git_push refuses a remote that the repository does not configure", async () => {
  const harness = setup();
  readyToPush(harness, { "remote.origin.url": exited(1) });
  expect(await call(harness, "git_push")).toEqual({
    ok: false,
    code: "git_failed",
    reason: "no_upstream",
  });
  expect(harness.push.calls).toHaveLength(0);
  // The URL of a remote is never answered, also when it is set.
  const set = setup();
  readyToPush(set);
  set.push.answer("push", ok("To remote\n\tdone\n"));
  expect(JSON.stringify(await call(set, "git_push"))).not.toContain(
    "example.invalid",
  );
});

test("git_push takes only a full branch ref as the upstream, in a spelling Git accepts", async () => {
  for (const refused of [
    "refs/tags/v1",
    "refs/remotes/origin/main",
    "main",
    "refs/heads/",
    "refs/heads/a//b",
    "refs/heads/a/",
    "refs/heads/a..b",
    "refs/heads/..",
    "refs/heads/.hidden",
    "refs/heads/trailing.",
    "refs/heads/sub/.hidden",
    "refs/heads/x.lock",
    "refs/heads/sub/x.lock",
    "refs/heads/@",
    "refs/heads/a@{1}",
  ]) {
    const harness = setup();
    readyToPush(harness, { "branch.main.merge": ok(`${refused}\0`) });
    expect(await call(harness, "git_push")).toEqual({
      ok: false,
      code: "git_failed",
      reason: "no_upstream",
    });
    expect(harness.push.calls).toHaveLength(0);
  }
  for (const accepted of [
    "refs/heads/main",
    "refs/heads/feature/git-tools",
    "refs/heads/v1.2",
    "refs/heads/release_2",
    "refs/heads/a@b",
  ]) {
    const harness = setup();
    readyToPush(harness, { "branch.main.merge": ok(`${accepted}\0`) });
    harness.push.answer("push", ok("To remote\n\tdone\n"));
    expect(await call(harness, "git_push")).toMatchObject({
      ok: true,
      result: { ref: accepted },
    });
    expect(harness.push.call("push").args.at(-1)).toBe(
      `refs/heads/main:${accepted}`,
    );
  }
});

test("every Git tool refuses a folder whose repository Git finds above it", async () => {
  // The folder's own `.git` can disappear after the folder was checked, and
  // Git would then discover an ancestor folder's repository.
  for (const name of Object.values(GIT_TOOL_NAMES)) {
    const harness = setup();
    harness.read.answer("--show-cdup", ok("../\n"));
    const input = name === "git_commit" ? { message: "feat: x" } : {};
    expect(await call(harness, name, input)).toEqual({
      ok: false,
      code: "git_failed",
      reason: "not_a_repository",
    });
    for (const command of ["status", "diff", "commit", "push"]) {
      expect(
        [...harness.read.calls, ...harness.push.calls].some((one) =>
          one.args.includes(command),
        ),
      ).toBe(false);
    }
  }
  // The folder that is the top level itself passes: `--show-cdup` writes an
  // empty line there.
  const top = setup();
  top.read.answer("--show-cdup", ok("\n"));
  top.read.answer("status", ok(porcelain([])));
  expect(await call(top, "git_status")).toMatchObject({ ok: true });
});

test("git_commit forbids Git to invent an identity, in the check and in the commit itself", async () => {
  // Without `user.useConfigOnly=true` Git invents `user@host` from the
  // machine wherever the host name carries a domain, and `git var` answers
  // that instead of failing, so a repository that configures no identity
  // would be committed to under an identity that was never checked.
  const harness = setup();
  readyToCommit(harness);
  expect(
    await call(harness, "git_commit", { message: "feat: x" }),
  ).toMatchObject({ ok: true });
  expect(
    harness.read.calls
      .filter((one) => one.args.includes("var"))
      .map((one) => one.args),
  ).toEqual([
    ["-c", "user.useConfigOnly=true", "var", "GIT_AUTHOR_IDENT"],
    ["-c", "user.useConfigOnly=true", "var", "GIT_COMMITTER_IDENT"],
  ]);
  const commit = harness.read.call("commit");
  expect(commit.args.slice(0, commit.args.indexOf("commit"))).toEqual([
    "--literal-pathspecs",
    "-c",
    `core.hooksPath=/repo/.git/${NO_HOOKS_FOLDER}`,
    "-c",
    "user.useConfigOnly=true",
  ]);
  // Nothing of it sets an identity, here or anywhere else.
  for (const one of harness.read.calls) {
    expect(one.args.join(" ")).not.toContain("user.name=");
    expect(one.args.join(" ")).not.toContain("user.email=");
  }
});
