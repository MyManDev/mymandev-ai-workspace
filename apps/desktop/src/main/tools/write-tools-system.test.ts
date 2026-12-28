// The write tools on the real file system, in a small temporary folder that
// each test removes. Folder links are junctions on Windows, which need no
// privilege, and symbolic links elsewhere. A symbolic link to a file needs a
// privilege on Windows: those cases are skipped there, and the fake file
// system of `write-tools.test.ts` covers them. The clock of the change-time
// checks runs ahead of the file system's, so no call waits for a change time
// to settle (`NO_WAITING`); the first test keeps the real clock and the real
// wait.
import { execFile } from "node:child_process";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RepositoryId } from "@mymandev/protocol";
import { afterEach, expect, test, vi } from "vitest";
import type { RunActionCheck } from "../agents/run-executor.ts";
import type {
  EnforcementRecord,
  EnforcementRecorder,
  HeldRun,
} from "../permissions/enforcement.ts";
import {
  createFileEnforcementRecorder,
  ENFORCEMENT_RECORD_FOLDER,
  enforcementActionFileName,
  enforcementToolCallFileName,
  nodeRecorderFileSystem,
} from "../permissions/file-recorder.ts";
import type { FileIdentity } from "../repository-links/identity.ts";
import {
  createToolDispatcher,
  createToolRegistry,
  type Tool,
  type ToolCallAnswer,
  type ToolRunOutcome,
} from "./tool-dispatcher.ts";
import {
  createSystemWriteToolFileSystem,
  createWriteTools,
  WRITE_TOOL_LIMITS,
  WRITE_TOOL_NAMES,
  type WriteToolFileSystem,
} from "./write-tools.ts";

// These tests touch the real file system, so one of them takes a hundred times
// what a test of the fake file system takes, and on a busy machine a single
// call can take seconds. Vitest's default of five seconds a test then reports a
// timeout where nothing is wrong, on these tests and on the ones beside them.
// The bounds below are generous enough that only a test that hangs reaches
// them, also for the test of the whole deny list, which makes about 150 calls.
// The second one is for the removal of the folders.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const REPOSITORY_ID = "0192f0a0-7b3c-7d4e-8f50-000000000009";
const RUN: HeldRun = Object.freeze({
  runId: "0192f0a0-7b3c-7d4e-8f50-000000000001",
  agentId: "0192f0a0-7b3c-7d4e-8f50-000000000002",
  hostDeviceId: "0192f0a0-7b3c-7d4e-8f50-000000000004",
  repositoryId: REPOSITORY_ID,
  providerConnectionId: null,
}) as HeldRun;

const windows = process.platform === "win32";
const bases: string[] = [];

afterEach(async () => {
  for (const base of bases.splice(0)) {
    await rm(base, { recursive: true, force: true });
  }
});

/** A repository and a folder beside it, in a new temporary folder. */
async function layout() {
  const base = await realpath(
    await mkdtemp(path.join(tmpdir(), "mymandev-write-tools-")),
  );
  bases.push(base);
  const repo = path.join(base, "repo");
  const outside = path.join(base, "outside");
  await mkdir(path.join(repo, ".git", "hooks"), { recursive: true });
  await mkdir(path.join(repo, "src", "sub"), { recursive: true });
  await mkdir(path.join(repo, ".githooks"), { recursive: true });
  await mkdir(path.join(repo, ".github", "workflows"), { recursive: true });
  await mkdir(path.join(repo, ".vscode"), { recursive: true });
  // The paths that the Project Manager added to the deny list on 2026-12-14.
  await mkdir(path.join(repo, ".claude"), { recursive: true });
  await mkdir(path.join(repo, "scripts"), { recursive: true });
  await mkdir(outside);
  await writeFile(path.join(repo, ".git", "config"), "[core]\n");
  await writeFile(path.join(repo, ".env"), "TOKEN=hidden\n");
  await writeFile(path.join(repo, "README.md"), "# Repo\n");
  await writeFile(path.join(repo, "package.json"), '{ "name": "repo" }\n');
  await writeFile(path.join(repo, ".githooks", "pre-commit"), "#!/bin/sh\n");
  await writeFile(
    path.join(repo, ".github", "workflows", "ci.yml"),
    "name: ci\n",
  );
  await writeFile(path.join(repo, ".vscode", "tasks.json"), "{}\n");
  await writeFile(path.join(repo, ".claude", "settings.json"), "{}\n");
  await writeFile(
    path.join(repo, "scripts", "check-text.mjs"),
    "export const checked = true;\n",
  );
  await writeFile(path.join(repo, "eslint.config.mjs"), "export default [];\n");
  await writeFile(path.join(repo, "Makefile"), "check:\n\ttrue\n");
  await writeFile(path.join(repo, ".github", "CODEOWNERS"), "# owners\n");
  await writeFile(path.join(repo, "src", "a.ts"), "export const a = 1;\n");
  await writeFile(path.join(outside, "secret.txt"), "outside secret\n");
  return { base, repo, outside };
}

/** A link to a folder: a junction on Windows. */
function folderLink(target: string, at: string): Promise<void> {
  return symlink(target, at, "junction");
}

/** A link to a file, or false where the system does not allow one. */
async function fileLink(target: string, at: string): Promise<boolean> {
  try {
    await symlink(target, at, "file");
    return true;
  } catch (error) {
    if (windows && (error as { code?: unknown }).code === "EPERM") {
      return false;
    }
    throw error;
  }
}

/**
 * The 8.3 short name of an entry (`GIT~1` for `.git`), or null where the
 * volume generates none.
 */
function shortName(target: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "cmd.exe",
      ["/d", "/c", `for %I in ("${target}") do @echo %~sI`],
      { windowsVerbatimArguments: true },
      (error, stdout) => {
        if (error !== null) {
          resolve(null);
          return;
        }
        const name = path.basename(stdout.trim());
        resolve(name === "" || name === path.basename(target) ? null : name);
      },
    );
  });
}

/**
 * How far the clock of `NO_WAITING` runs ahead of the one that stamps the
 * change times, in milliseconds: more than the largest margin a call can
 * wait for (`coarseMarginMs + marginMs` of `READ_TOOL_SETTLING`).
 */
const AHEAD_MS = 60_000;

/**
 * A clock that runs ahead of the change times and a wait that is over at
 * once: every folder a test just created reads as settled, so a call does
 * the whole action without waiting for the file system's clock. The file
 * system stays the real one, which is what these tests are for: the paths,
 * the deny list, the links, the hard links, the 8.3 short names, the
 * atomicity of a write, and the records. The waiting itself is proved on
 * the real clock by the first test, which uses `waitingToolsOf`.
 *
 * Without this, a write on a file system that stamps a change time on a
 * whole second waits `coarseMarginMs` for each folder it has just touched,
 * three times over, which on the slowest runner of the checks (macOS) is
 * minutes over the file.
 */
const NO_WAITING = Object.freeze({
  now: () => Date.now() + AHEAD_MS,
  sleep: () => Promise.resolve(),
});

/** The tools by name, for `toolsOf` and `waitingToolsOf`. */
function byName(tools: readonly Tool[]) {
  const named = new Map(tools.map((tool) => [tool.name, tool]));
  return {
    tools,
    write: named.get(WRITE_TOOL_NAMES.writeFile) as Tool,
    edit: named.get(WRITE_TOOL_NAMES.editFile) as Tool,
    makeDirectory: named.get(WRITE_TOOL_NAMES.createDirectory) as Tool,
    remove: named.get(WRITE_TOOL_NAMES.deletePath) as Tool,
    move: named.get(WRITE_TOOL_NAMES.movePath) as Tool,
  };
}

/** The tools on the real file system, waiting for no change time. */
function toolsOf(
  files: WriteToolFileSystem = createSystemWriteToolFileSystem(),
  tempName?: () => string,
) {
  return byName(
    createWriteTools({
      files,
      ...NO_WAITING,
      ...(tempName === undefined ? {} : { tempName }),
    }),
  );
}

/**
 * The tools on the real file system with the real clock and the real wait:
 * a call really waits until the change times of the folders it touches are
 * settled.
 */
function waitingToolsOf(
  files: WriteToolFileSystem = createSystemWriteToolFileSystem(),
) {
  return byName(createWriteTools({ files }));
}

/** The identity of a folder, as a link records it. */
async function identityOf(folder: string): Promise<FileIdentity> {
  const stats = await lstat(folder, { bigint: true });
  return { dev: stats.dev.toString(), ino: stats.ino.toString() };
}

async function runTool(
  tool: Tool,
  folder: string,
  input: unknown,
  identity?: FileIdentity,
): Promise<ToolRunOutcome> {
  const parsed = tool.parse(input);
  if (!parsed.ok) {
    throw new Error("invalid input");
  }
  return parsed.run({
    folder,
    folderIdentity: identity ?? (await identityOf(folder)),
    signal: new AbortController().signal,
  });
}

function refusal(reason: string) {
  return { ok: false, code: "path_refused", reason };
}

const DENIED = { ok: false, code: "path_denied" };

/** The names of a folder that an atomic write left behind, if any. */
async function temporaryNames(folder: string): Promise<string[]> {
  const entries = await readdir(folder);
  return entries.filter((name) =>
    name.startsWith(WRITE_TOOL_LIMITS.tempPrefix),
  );
}

// This one test runs on the real clock and really waits for the change
// times to settle, so the waiting itself stays covered on a real file
// system; the tests after it use `toolsOf`, whose clock waits for nothing.
test("writes, replaces, creates, deletes, and moves inside the repository, hidden names included", async () => {
  const { repo } = await layout();
  const { write, makeDirectory, remove, move } = waitingToolsOf();
  expect(
    await runTool(write, repo, {
      path: "src/new.ts",
      content: "const a = 1;\n",
    }),
  ).toEqual({
    ok: true,
    result: { path: "src/new.ts", bytes: 13, created: true },
  });
  expect(await readFile(path.join(repo, "src", "new.ts"), "utf8")).toBe(
    "const a = 1;\n",
  );
  expect(
    await runTool(write, repo, { path: "src/new.ts", content: "replaced\n" }),
  ).toEqual({
    ok: true,
    result: { path: "src/new.ts", bytes: 9, created: false },
  });
  expect(await readFile(path.join(repo, "src", "new.ts"), "utf8")).toBe(
    "replaced\n",
  );
  // A hidden name is written, and a hidden folder is created (Project
  // Manager decision of 2026-12-07).
  expect(
    await runTool(write, repo, { path: ".gitignore", content: "out\n" }),
  ).toMatchObject({ ok: true, result: { created: true } });
  expect(await readFile(path.join(repo, ".gitignore"), "utf8")).toBe("out\n");
  expect(await runTool(makeDirectory, repo, { path: ".config" })).toEqual({
    ok: true,
    result: { path: ".config", created: true },
  });
  expect((await lstat(path.join(repo, ".config"))).isDirectory()).toBe(true);
  expect(await runTool(makeDirectory, repo, { path: ".config" })).toEqual({
    ok: true,
    result: { path: ".config", created: false },
  });
  expect(
    await runTool(move, repo, { from: "src/new.ts", to: "src/b.ts" }),
  ).toEqual({
    ok: true,
    result: { from: "src/new.ts", to: "src/b.ts", kind: "file" },
  });
  expect(await readFile(path.join(repo, "src", "b.ts"), "utf8")).toBe(
    "replaced\n",
  );
  expect(await runTool(remove, repo, { path: "src/b.ts" })).toEqual({
    ok: true,
    result: { path: "src/b.ts", kind: "file" },
  });
  expect(await runTool(remove, repo, { path: "src/sub" })).toEqual({
    ok: true,
    result: { path: "src/sub", kind: "directory" },
  });
  // A folder with entries is never deleted, and nothing is overwritten.
  expect(await runTool(remove, repo, { path: "src" })).toEqual({
    ok: false,
    code: "not_empty",
  });
  expect(
    await runTool(move, repo, { from: "src/a.ts", to: "README.md" }),
  ).toEqual({ ok: false, code: "exists" });
  expect(await readFile(path.join(repo, "README.md"), "utf8")).toBe("# Repo\n");
  // No temporary file is left behind anywhere.
  expect(await temporaryNames(repo)).toEqual([]);
  expect(await temporaryNames(path.join(repo, "src"))).toEqual([]);
});

test("on the real file system every path of the write deny list is refused, and the file on disk does not change", async () => {
  const { repo } = await layout();
  const { write, edit, makeDirectory, remove, move } = toolsOf();
  const denied = [
    ".git/hooks/pre-commit",
    ".githooks/pre-commit",
    ".githooks/new-hook",
    ".husky/pre-commit",
    ".vscode/tasks.json",
    ".vscode/launch.json",
    ".devcontainer/devcontainer.json",
    ".devcontainer.json",
    ".github/workflows/ci.yml",
    ".github/workflows/release.yml",
    ".github/actions/setup/action.yml",
    "package.json",
    "src/package.json",
    // The paths of the Project Manager's decision of 2026-12-14.
    ".claude/settings.json",
    ".claude/new.json",
    ".github/CODEOWNERS",
    "scripts/check-text.mjs",
    "scripts/new.mjs",
    "src/scripts/build.mjs",
    ".circleci/config.yml",
    "Makefile",
    "Dockerfile",
    ".gitlab-ci.yml",
    "eslint.config.mjs",
    "vitest.config.ts",
    "vite.config.ts",
    ".mocharc.json",
    "docker-compose.yml",
  ];
  for (const target of denied) {
    const outcomes = [
      await runTool(write, repo, { path: target, content: "x\n" }),
      await runTool(makeDirectory, repo, { path: target }),
      await runTool(remove, repo, { path: target }),
      await runTool(move, repo, { from: "README.md", to: target }),
      await runTool(move, repo, { from: target, to: "taken.txt" }),
    ];
    for (const outcome of outcomes) {
      // `.git` is refused by the name rules, the rest by the deny list.
      expect(outcome, target).toEqual(
        target.startsWith(".git/") ? refusal("git") : DENIED,
      );
    }
  }
  // Every file of the list is unchanged, and `.npmrc` is refused as a secret
  // path by the name rules, which run first.
  expect(await readFile(path.join(repo, "package.json"), "utf8")).toBe(
    '{ "name": "repo" }\n',
  );
  expect(
    await readFile(path.join(repo, ".githooks", "pre-commit"), "utf8"),
  ).toBe("#!/bin/sh\n");
  expect(
    await readFile(path.join(repo, ".github", "workflows", "ci.yml"), "utf8"),
  ).toBe("name: ci\n");
  expect(await readFile(path.join(repo, ".vscode", "tasks.json"), "utf8")).toBe(
    "{}\n",
  );
  expect(
    await readFile(path.join(repo, ".claude", "settings.json"), "utf8"),
  ).toBe("{}\n");
  expect(
    await readFile(path.join(repo, "scripts", "check-text.mjs"), "utf8"),
  ).toBe("export const checked = true;\n");
  expect(await readFile(path.join(repo, "eslint.config.mjs"), "utf8")).toBe(
    "export default [];\n",
  );
  expect(await readFile(path.join(repo, "Makefile"), "utf8")).toBe(
    "check:\n\ttrue\n",
  );
  expect(await readFile(path.join(repo, ".github", "CODEOWNERS"), "utf8")).toBe(
    "# owners\n",
  );
  expect(
    await runTool(write, repo, { path: ".npmrc", content: "x\n" }),
  ).toEqual(refusal("secret_path"));
  // An edit of a denied path, and of one under `.git`, is refused by the
  // same rules, before the file is read at all; the whole list is covered
  // for each of the five tools by the fake file system of
  // `write-tools.test.ts`.
  for (const target of [
    ".git/hooks/pre-commit",
    ".github/workflows/ci.yml",
    "scripts/check-text.mjs",
  ]) {
    expect(
      await runTool(edit, repo, {
        path: target,
        old_text: "e",
        new_text: "E",
      }),
      target,
    ).toEqual(target.startsWith(".git/") ? refusal("git") : DENIED);
  }
  expect(
    await runTool(edit, repo, {
      path: ".npmrc",
      old_text: "e",
      new_text: "E",
    }),
  ).toEqual(refusal("secret_path"));
  // The paths beside the list are written.
  expect(
    await runTool(write, repo, {
      path: ".github/dependabot.yml",
      content: "version: 2\n",
    }),
  ).toMatchObject({ ok: true });
  expect(
    await runTool(write, repo, {
      path: ".vscode/settings.json",
      content: "{}\n",
    }),
  ).toMatchObject({ ok: true });
  // A file whose name only begins or ends like a denied one is written.
  expect(
    await runTool(write, repo, { path: "tsconfig.json", content: "{}\n" }),
  ).toMatchObject({ ok: true });
  expect(
    await runTool(write, repo, {
      path: "Dockerfile.dev",
      content: "FROM scratch\n",
    }),
  ).toMatchObject({ ok: true });
});

test("on the real file system a folder is never moved into a path that the deny list holds", async () => {
  // The security review of 2026-12-09 ran this on the real file system and
  // every call answered `ok`, which left `.github/workflows/evil.yml` with
  // chosen content and the repository's own `ci.yml` deletable beside it.
  const { repo } = await layout();
  const { write, makeDirectory, move, remove } = toolsOf();
  expect(await runTool(makeDirectory, repo, { path: "staging" })).toMatchObject(
    { ok: true },
  );
  expect(
    await runTool(makeDirectory, repo, { path: "staging/workflows" }),
  ).toMatchObject({ ok: true });
  expect(
    await runTool(write, repo, {
      path: "staging/workflows/evil.yml",
      content: "on: push\n",
    }),
  ).toMatchObject({ ok: true });
  expect(await runTool(move, repo, { from: ".github", to: "gh-away" })).toEqual(
    DENIED,
  );
  expect(await runTool(move, repo, { from: "staging", to: ".github" })).toEqual(
    { ok: false, code: "exists" },
  );
  expect(await runTool(move, repo, { from: "staging", to: ".vscode" })).toEqual(
    { ok: false, code: "exists" },
  );
  expect(
    await runTool(move, repo, { from: "staging", to: "src/.github" }),
  ).toEqual(DENIED);
  // Nothing moved, and the workflow on disk is the one that was there.
  expect(
    await readFile(path.join(repo, ".github", "workflows", "ci.yml"), "utf8"),
  ).toBe("name: ci\n");
  expect(await readdir(path.join(repo, ".github", "workflows"))).toEqual([
    "ci.yml",
  ]);
  expect(await readdir(repo)).not.toContain("gh-away");
  expect(
    await runTool(remove, repo, { path: ".github/workflows/ci.yml" }),
  ).toEqual(DENIED);
  // A folder whose tree holds no denied name is moved.
  expect(
    await runTool(move, repo, { from: "staging", to: "src/staged" }),
  ).toMatchObject({ ok: true });
  expect(
    await readFile(
      path.join(repo, "src", "staged", "workflows", "evil.yml"),
      "utf8",
    ),
  ).toBe("on: push\n");
});

test("on the real file system a move never replaces what is at the destination", async () => {
  const { repo } = await layout();
  const system = createSystemWriteToolFileSystem();
  // The destination appears right before the move, after it was checked: the
  // kernel refuses the new name instead of replacing the file there.
  const racing: WriteToolFileSystem = {
    ...system,
    link: async (from: string, to: string) => {
      await writeFile(path.join(repo, "docs.md"), "mine\n");
      return system.link(from, to);
    },
  };
  expect(
    await runTool(toolsOf(racing).move, repo, {
      from: "README.md",
      to: "docs.md",
    }),
  ).toEqual({ ok: false, code: "exists" });
  expect(await readFile(path.join(repo, "docs.md"), "utf8")).toBe("mine\n");
  expect(await readFile(path.join(repo, "README.md"), "utf8")).toBe("# Repo\n");
  // A file keeps exactly one name after a move.
  expect(
    await runTool(toolsOf().move, repo, { from: "README.md", to: "moved.md" }),
  ).toMatchObject({ ok: true });
  const moved = await lstat(path.join(repo, "moved.md"), { bigint: true });
  expect(moved.nlink).toBe(1n);
  expect(await readdir(repo)).not.toContain("README.md");
});

test("on the real file system a file that is replaced keeps its permission bits", async (context) => {
  // Windows holds only a read-only bit, so the bits of a mode are a POSIX
  // matter; the fake file system covers the call itself on every platform.
  if (windows) {
    context.skip();
  }
  const { repo } = await layout();
  const script = path.join(repo, "run.sh");
  await writeFile(script, "#!/bin/sh\necho old\n");
  await chmod(script, 0o755);
  const { write } = toolsOf();
  expect(
    await runTool(write, repo, {
      path: "run.sh",
      content: "#!/bin/sh\necho new\n",
    }),
  ).toMatchObject({ ok: true });
  expect((await stat(script)).mode & 0o777).toBe(0o755);
  expect(await readFile(script, "utf8")).toBe("#!/bin/sh\necho new\n");
});

test("a secret path is refused although it is there, and .env.example is written", async () => {
  const { repo } = await layout();
  const { write, remove } = toolsOf();
  await writeFile(path.join(repo, "id_rsa"), "KEY\n");
  for (const target of [".env", "id_rsa", "src/credentials.json"]) {
    expect(
      await runTool(write, repo, { path: target, content: "x\n" }),
      target,
    ).toEqual(refusal("secret_path"));
    expect(await runTool(remove, repo, { path: target }), target).toEqual(
      refusal("secret_path"),
    );
  }
  expect(await readFile(path.join(repo, ".env"), "utf8")).toBe(
    "TOKEN=hidden\n",
  );
  expect(await readFile(path.join(repo, "id_rsa"), "utf8")).toBe("KEY\n");
  expect(
    await runTool(write, repo, { path: ".env.example", content: "TOKEN=\n" }),
  ).toMatchObject({ ok: true });
  expect(await readFile(path.join(repo, ".env.example"), "utf8")).toBe(
    "TOKEN=\n",
  );
});

test("a real link and a real hard link are refused, and nothing outside the repository is written", async () => {
  const { repo, outside } = await layout();
  await folderLink(outside, path.join(repo, "out"));
  await folderLink(path.join(repo, "src"), path.join(repo, "inside"));
  await link(path.join(repo, "README.md"), path.join(repo, "hard.md"));
  const { write, edit, makeDirectory, remove, move } = toolsOf();
  // A folder link, out of the repository and inside it alike.
  for (const target of ["out/new.txt", "inside/new.txt"]) {
    expect(
      await runTool(write, repo, { path: target, content: "x\n" }),
      target,
    ).toEqual(refusal("changed"));
    expect(
      await runTool(edit, repo, {
        path: target,
        old_text: "outside",
        new_text: "changed",
      }),
      target,
    ).toEqual(refusal("changed"));
  }
  expect(await runTool(makeDirectory, repo, { path: "out" })).toEqual(
    refusal("alias"),
  );
  expect(await runTool(remove, repo, { path: "out" })).toEqual(
    refusal("alias"),
  );
  expect(await runTool(move, repo, { from: "out", to: "moved" })).toEqual(
    refusal("alias"),
  );
  // A file with a second hard link, whose other name may lie outside.
  for (const target of ["README.md", "hard.md"]) {
    expect(
      await runTool(write, repo, { path: target, content: "x\n" }),
      target,
    ).toEqual(refusal("hard_link"));
    expect(
      await runTool(edit, repo, {
        path: target,
        old_text: "Repo",
        new_text: "Changed",
      }),
      target,
    ).toEqual(refusal("hard_link"));
    expect(await runTool(remove, repo, { path: target }), target).toEqual(
      refusal("hard_link"),
    );
  }
  // A link to a file, where the system allows one without a privilege.
  if (
    await fileLink(path.join(outside, "secret.txt"), path.join(repo, "s.txt"))
  ) {
    expect(
      await runTool(write, repo, { path: "s.txt", content: "x\n" }),
    ).toEqual(refusal("alias"));
    expect(
      await runTool(edit, repo, {
        path: "s.txt",
        old_text: "outside",
        new_text: "changed",
      }),
    ).toEqual(refusal("alias"));
    expect(await runTool(remove, repo, { path: "s.txt" })).toEqual(
      refusal("alias"),
    );
  }
  expect(await readFile(path.join(outside, "secret.txt"), "utf8")).toBe(
    "outside secret\n",
  );
  expect(await readFile(path.join(repo, "README.md"), "utf8")).toBe("# Repo\n");
  expect(await readdir(outside)).toEqual(["secret.txt"]);
});

test("on Windows, an 8.3 short name of a denied ancestor is refused by the rules over its real path", async (context) => {
  if (!windows) {
    context.skip("only Windows gives an entry an 8.3 short name");
    return;
  }
  const { repo } = await layout();
  const gitShort = await shortName(path.join(repo, ".git"));
  const hooksShort = await shortName(path.join(repo, ".githooks"));
  if (gitShort === null || hooksShort === null) {
    context.skip("8.3 short names are turned off on this volume");
    return;
  }
  expect(gitShort).not.toBe(".git");
  const { write, edit, makeDirectory } = toolsOf();
  // The name rules compare one exact lower-cased segment, so `GIT~1` passes
  // them. What refuses it is the canonical path of the deepest existing
  // ancestor, over whose segments the name rules and the deny list run
  // again: otherwise this would be a writable `.git`.
  expect(
    await runTool(write, repo, {
      path: `${gitShort}/hooks/pre-commit`,
      content: "x\n",
    }),
  ).toEqual(refusal("git"));
  expect(
    await runTool(makeDirectory, repo, { path: `${gitShort}/hooks/new` }),
  ).toEqual(refusal("git"));
  // An edit is held to the same rules over the same real path: a file that
  // `.git` holds is not editable by a short name of `.git` either.
  expect(
    await runTool(edit, repo, {
      path: `${gitShort}/config`,
      old_text: "core",
      new_text: "COREX",
    }),
  ).toEqual(refusal("git"));
  expect(
    await runTool(write, repo, {
      path: `${hooksShort}/pre-commit`,
      content: "x\n",
    }),
  ).toEqual(DENIED);
  expect(
    await runTool(edit, repo, {
      path: `${hooksShort}/pre-commit`,
      old_text: "sh",
      new_text: "bash",
    }),
  ).toEqual(DENIED);
  expect(await readFile(path.join(repo, ".git", "config"), "utf8")).toBe(
    "[core]\n",
  );
  expect(
    await readFile(path.join(repo, ".githooks", "pre-commit"), "utf8"),
  ).toBe("#!/bin/sh\n");
  expect(await readdir(path.join(repo, ".git", "hooks"))).toEqual([]);
});

test("a write is all or nothing on the real file system: the file holds its old content until the rename", async () => {
  const { repo } = await layout();
  const temp = `${WRITE_TOOL_LIMITS.tempPrefix}seen.tmp`;
  const seen: string[] = [];
  const files = createSystemWriteToolFileSystem();
  const watched: WriteToolFileSystem = {
    ...files,
    rename: async (from: string, to: string) => {
      // Right before the rename: the file still holds its old content, and
      // the whole new content is in the temporary file beside it.
      seen.push(await readFile(path.join(repo, "src", "a.ts"), "utf8"));
      seen.push(await readFile(path.join(repo, "src", temp), "utf8"));
      return files.rename(from, to);
    },
  };
  const { write } = toolsOf(watched, () => temp);
  expect(
    await runTool(write, repo, { path: "src/a.ts", content: "new\n" }),
  ).toMatchObject({ ok: true, result: { created: false } });
  expect(seen).toEqual(["export const a = 1;\n", "new\n"]);
  expect(await readFile(path.join(repo, "src", "a.ts"), "utf8")).toBe("new\n");
  expect(await temporaryNames(path.join(repo, "src"))).toEqual([]);

  // A rename that fails leaves the old file and no temporary file.
  const failing: WriteToolFileSystem = {
    ...files,
    rename: async () => {
      throw Object.assign(new Error("EPERM: refused"), { code: "EPERM" });
    },
  };
  expect(
    await runTool(toolsOf(failing, () => temp).write, repo, {
      path: "src/a.ts",
      content: "lost\n",
    }),
  ).toEqual({ ok: false, code: "write_failed" });
  expect(await readFile(path.join(repo, "src", "a.ts"), "utf8")).toBe("new\n");
  expect(await temporaryNames(path.join(repo, "src"))).toEqual([]);
});

test("through the dispatcher, the action is recorded and flushed before the file is written, and no answer or record holds the folder", async () => {
  const { base, repo } = await layout();
  const recordRoot = await realpath(
    await mkdtemp(path.join(tmpdir(), "mymandev-write-records-")),
  );
  bases.push(recordRoot);
  const recordFolder = path.join(recordRoot, ENFORCEMENT_RECORD_FOLDER);
  // The actions have a file series of their own, and the calls' results go
  // to the series of the tool calls.
  const actionFile = path.join(recordFolder, enforcementActionFileName(1));
  const callFile = path.join(recordFolder, enforcementToolCallFileName(1));
  const recorder = createFileEnforcementRecorder({
    folder: () => recordFolder,
    platform: process.platform,
    log: () => undefined,
  });
  // What the actions' record file holds, and whether the file is there, at
  // the moment the write creates its temporary file.
  const atAction: { records: string; written: boolean }[] = [];
  const system = createSystemWriteToolFileSystem();
  const files: WriteToolFileSystem = {
    ...system,
    create: async (target: string) => {
      atAction.push({
        records: await readFile(actionFile, "utf8").catch(() => ""),
        written: await lstat(path.join(repo, "src", "new.ts"))
          .then(() => true)
          .catch(() => false),
      });
      return system.create(target);
    },
  };
  const dispatcher = createToolDispatcher({
    registry: createToolRegistry(createWriteTools({ files, ...NO_WAITING })),
    resolveFolder: async (repositoryId: RepositoryId) => ({
      ok: true,
      repositoryId,
      folder: repo,
      identity: await identityOf(repo),
    }),
    recorder,
    now: () => new Date(),
  });
  const context = {
    run: RUN,
    check: (): RunActionCheck => ({
      allowed: true,
      request: {
        agentId: RUN.agentId,
        capability: "repo.write",
        repositoryId: RUN.repositoryId as RepositoryId,
      },
      end: () => undefined,
    }),
    signal: new AbortController().signal,
  };
  const answers: ToolCallAnswer[] = [];
  answers.push(
    await dispatcher.call(context, WRITE_TOOL_NAMES.writeFile, {
      path: "src/new.ts",
      content: "const a = 1;\n",
    }),
  );
  answers.push(
    await dispatcher.call(context, WRITE_TOOL_NAMES.writeFile, {
      path: ".githooks/pre-commit",
      content: "#!/bin/sh\nid\n",
    }),
  );
  answers.push(
    await dispatcher.call(context, WRITE_TOOL_NAMES.movePath, {
      from: "src/new.ts",
      to: "src/moved.ts",
    }),
  );
  recorder.close();
  expect(answers.map((answer) => (answer.ok ? "ok" : answer.code))).toEqual([
    "ok",
    "path_denied",
    "ok",
  ]);

  // The action's record was on disk before the file was created.
  expect(atAction).toHaveLength(1);
  const first = atAction[0] as { records: string; written: boolean };
  expect(first.written).toBe(false);
  expect(
    JSON.parse(first.records.trimEnd().split("\n")[0] ?? "{}"),
  ).toMatchObject({
    version: 2,
    kind: "tool_action_started",
    tool: "write_file",
    capability: "repo.write",
    subjectKind: "path",
    subject: "src/new.ts",
  });

  // Both series: an action for each tool call in the actions' series, and
  // the call in the series of the tool calls, with the denied write recorded
  // as `path_denied` and nothing written.
  const actionText = await readFile(actionFile, "utf8");
  const callText = await readFile(callFile, "utf8");
  const written = `${actionText}${callText}`;
  const linesOf = (text: string) =>
    text
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  const actions = linesOf(actionText);
  expect(actions.map((entry) => [entry.kind, entry.tool])).toEqual([
    ["tool_action_started", "write_file"],
    ["tool_action_started", "write_file"],
    ["tool_action_started", "move_path"],
  ]);
  expect(
    linesOf(callText).map((entry) => [entry.kind, entry.tool, entry.result]),
  ).toEqual([
    ["tool_call_allowed", "write_file", "ok"],
    ["tool_call_allowed", "write_file", "path_denied"],
    ["tool_call_allowed", "move_path", "ok"],
  ]);
  expect(actions[2]).toMatchObject({ subject: "src/moved.ts" });
  expect(
    await readFile(path.join(repo, ".githooks", "pre-commit"), "utf8"),
  ).toBe("#!/bin/sh\n");
  expect(await readFile(path.join(repo, "src", "moved.ts"), "utf8")).toBe(
    "const a = 1;\n",
  );

  // No answer and no record holds the folder of the repository or a file's
  // content.
  const answerText = JSON.stringify(answers).toLowerCase();
  const recordText = written.toLowerCase();
  for (const form of [base, base.replaceAll("\\", "/"), tmpdir()]) {
    const needle = JSON.stringify(form.toLowerCase()).slice(1, -1);
    expect(answerText).not.toContain(needle);
    expect(recordText).not.toContain(needle);
  }
  expect(answerText).not.toContain("const a");
  expect(recordText).not.toContain("const a");
  expect(recordText).not.toContain("#!/bin/sh");
});

test("edit_file on the real file system replaces one place of a file larger than a write's content bound, and deletes text with an empty new_text", async () => {
  const { repo } = await layout();
  const { write, edit } = toolsOf();
  // A file that `write_file` cannot write at all, which is what an edit is
  // for: larger than the write tools' content bound, and smaller than the
  // read tools' ceiling, which is what bounds an edit.
  const big = `${"x".repeat(WRITE_TOOL_LIMITS.maxContentBytes)}\nmarker\n`;
  await writeFile(path.join(repo, "src", "big.ts"), big);
  expect(
    await runTool(write, repo, { path: "src/big.ts", content: big }),
  ).toEqual({ ok: false, code: "content_too_large" });
  expect(
    await runTool(edit, repo, {
      path: "src/big.ts",
      old_text: "marker",
      new_text: "found",
    }),
  ).toEqual({
    ok: true,
    result: { path: "src/big.ts", bytes: big.length - 1 },
  });
  expect(await readFile(path.join(repo, "src", "big.ts"), "utf8")).toBe(
    big.replace("marker", "found"),
  );

  // An empty `new_text` deletes the text that `old_text` names.
  expect(
    await runTool(edit, repo, {
      path: "src/a.ts",
      old_text: "export ",
      new_text: "",
    }),
  ).toEqual({ ok: true, result: { path: "src/a.ts", bytes: 13 } });
  expect(await readFile(path.join(repo, "src", "a.ts"), "utf8")).toBe(
    "const a = 1;\n",
  );

  // No temporary file is left behind anywhere.
  expect(await temporaryNames(path.join(repo, "src"))).toEqual([]);
  expect(await temporaryNames(repo)).toEqual([]);
});

test("on the real file system an edit is refused when old_text stands nowhere or in more than one place, and for a path that holds nothing, a folder, or a file over the read tools' ceiling", async () => {
  const { repo } = await layout();
  const { edit } = toolsOf();
  // Nowhere, and in more than one place: both refuse, and the file on disk
  // does not change.
  await writeFile(
    path.join(repo, "src", "twice.ts"),
    "const a = 1;\nconst a = 1;\n",
  );
  expect(
    await runTool(edit, repo, {
      path: "src/twice.ts",
      old_text: "const b = 2;",
      new_text: "const b = 3;",
    }),
  ).toEqual({ ok: false, code: "text_not_found" });
  expect(
    await runTool(edit, repo, {
      path: "src/twice.ts",
      old_text: "const a = 1;",
      new_text: "const a = 2;",
    }),
  ).toEqual({ ok: false, code: "text_not_unique" });
  expect(await readFile(path.join(repo, "src", "twice.ts"), "utf8")).toBe(
    "const a = 1;\nconst a = 1;\n",
  );

  // Nothing to edit, another kind, and a file over the read tools' ceiling.
  expect(
    await runTool(edit, repo, {
      path: "src/missing.ts",
      old_text: "a",
      new_text: "b",
    }),
  ).toEqual({ ok: false, code: "not_found" });
  expect(
    await runTool(edit, repo, { path: "src", old_text: "a", new_text: "b" }),
  ).toEqual({ ok: false, code: "not_a_file" });
  const huge = "z".repeat(WRITE_TOOL_LIMITS.maxEditedBytes + 1);
  await writeFile(path.join(repo, "src", "huge.txt"), huge);
  expect(
    await runTool(edit, repo, {
      path: "src/huge.txt",
      old_text: "z",
      new_text: "y",
    }),
  ).toEqual({ ok: false, code: "content_too_large" });
  expect((await stat(path.join(repo, "src", "huge.txt"))).size).toBe(
    huge.length,
  );

  // No temporary file is left behind anywhere.
  expect(await temporaryNames(path.join(repo, "src"))).toEqual([]);
  expect(await temporaryNames(repo)).toEqual([]);
});

test("an edit keeps a file's byte order mark, byte for byte, and counts it in the answer", async () => {
  const { repo } = await layout();
  const { edit } = toolsOf();
  // A mark that this repository's own files carry on purpose
  // (`BYTE_ORDER_MARK_FILES` of `scripts/check-text.mjs`: `README.md`,
  // `CLAUDE.md`, `CONTRIBUTING.md`, and the process documents), none of
  // which is on the write deny list. A read takes the mark off its answer,
  // but an edit writes the text back, so taking it off would delete the
  // three bytes from the file.
  const mark = Buffer.from([0xef, 0xbb, 0xbf]);
  const before = Buffer.concat([
    mark,
    Buffer.from("# Title\n\nthe old line\n", "utf8"),
  ]);
  const after = Buffer.concat([
    mark,
    Buffer.from("# Title\n\nthe new line\n", "utf8"),
  ]);
  expect(before).toHaveLength(25);
  const marked = path.join(repo, "notes.md");
  await writeFile(marked, before);
  // The answer's `bytes` is the file's whole new size, the mark included:
  // the text itself is 22 bytes.
  expect(
    await runTool(edit, repo, {
      path: "notes.md",
      old_text: "the old line",
      new_text: "the new line",
    }),
  ).toEqual({ ok: true, result: { path: "notes.md", bytes: 25 } });
  const written = await readFile(marked);
  expect([...written.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(written.equals(after)).toBe(true);
  expect((await stat(marked)).size).toBe(25);

  // The mark is a character of the text like any other: an edit that names
  // it replaces it, and the file then has none.
  expect(
    await runTool(edit, repo, {
      path: "notes.md",
      old_text: "\ufeff# Title",
      new_text: "# Title",
    }),
  ).toEqual({ ok: true, result: { path: "notes.md", bytes: 22 } });
  expect(await readFile(marked, "utf8")).toBe("# Title\n\nthe new line\n");
  expect([...(await readFile(marked)).subarray(0, 3)]).toEqual([
    0x23, 0x20, 0x54,
  ]);
});

test("through the dispatcher, an edit is recorded and flushed before the file is touched, no record holds its text, an action that cannot be recorded does not happen, and a denied capability never reaches the tool", async () => {
  const { base, repo } = await layout();
  const recordRoot = await realpath(
    await mkdtemp(path.join(tmpdir(), "mymandev-edit-records-")),
  );
  bases.push(recordRoot);
  const recordFolder = path.join(recordRoot, ENFORCEMENT_RECORD_FOLDER);
  const actionFile = path.join(recordFolder, enforcementActionFileName(1));
  const callFile = path.join(recordFolder, enforcementToolCallFileName(1));
  // The real recorder, whose flush of the actions' files can be made to
  // fail.
  const failing = { actions: false };
  const actionDescriptors = new Set<number>();
  const recorder = createFileEnforcementRecorder({
    folder: () => recordFolder,
    platform: process.platform,
    log: () => undefined,
    fileSystem: {
      ...nodeRecorderFileSystem,
      openSync: (file, flags, mode) => {
        const fd = nodeRecorderFileSystem.openSync(file, flags, mode);
        if (path.basename(file).startsWith("enforcement-actions-")) {
          actionDescriptors.add(fd);
        }
        return fd;
      },
      fsyncSync: (fd) => {
        if (failing.actions && actionDescriptors.has(fd)) {
          throw Object.assign(new Error("EIO"), { code: "EIO" });
        }
        nodeRecorderFileSystem.fsyncSync(fd);
      },
    },
  });
  const edited = path.join(repo, "src", "edited.ts");
  await writeFile(edited, "const needle_one = 1;\n");

  // What the record file holds, and what the file still holds, at the
  // moment the edit creates its temporary file.
  const atAction: { records: string; content: string }[] = [];
  const system = createSystemWriteToolFileSystem();
  const files: WriteToolFileSystem = {
    ...system,
    create: async (target: string) => {
      atAction.push({
        records: await readFile(actionFile, "utf8").catch(() => ""),
        content: await readFile(edited, "utf8"),
      });
      return system.create(target);
    },
  };
  const dispatcherWith = (writer: EnforcementRecorder) =>
    createToolDispatcher({
      registry: createToolRegistry(createWriteTools({ files, ...NO_WAITING })),
      resolveFolder: async (repositoryId: RepositoryId) => ({
        ok: true,
        repositoryId,
        folder: repo,
        identity: await identityOf(repo),
      }),
      recorder: writer,
      now: () => new Date(),
    });
  const allowed = {
    run: RUN,
    check: (): RunActionCheck => ({
      allowed: true,
      request: {
        agentId: RUN.agentId,
        capability: "repo.write",
        repositoryId: RUN.repositoryId as RepositoryId,
      },
      end: () => undefined,
    }),
    signal: new AbortController().signal,
  };
  const input = {
    path: "src/edited.ts",
    old_text: "needle_one",
    new_text: "needle_two",
  };

  expect(
    await dispatcherWith(recorder).call(
      allowed,
      WRITE_TOOL_NAMES.editFile,
      input,
    ),
  ).toMatchObject({
    ok: true,
    tool: "edit_file",
    result: { path: "src/edited.ts", bytes: 22 },
  });
  expect(await readFile(edited, "utf8")).toBe("const needle_two = 1;\n");

  // An action whose record cannot be flushed in its own series does not
  // happen, through the real recorder: the edit is refused, the tool never
  // runs, and the file keeps what it holds.
  failing.actions = true;
  expect(
    await dispatcherWith(recorder).call(allowed, WRITE_TOOL_NAMES.editFile, {
      ...input,
      old_text: "needle_two",
    }),
  ).toEqual({ ok: false, code: "record_failed" });
  expect(atAction).toHaveLength(1);
  expect(await readFile(edited, "utf8")).toBe("const needle_two = 1;\n");
  failing.actions = false;
  recorder.close();

  // The action's record was on disk, flushed, before the file was touched,
  // and the file still held its old content then.
  expect(atAction).toHaveLength(1);
  const first = atAction[0] as { records: string; content: string };
  expect(first.content).toBe("const needle_one = 1;\n");
  expect(
    JSON.parse(first.records.trimEnd().split("\n")[0] ?? "{}"),
  ).toMatchObject({
    version: 2,
    kind: "tool_action_started",
    tool: "edit_file",
    capability: "repo.write",
    subjectKind: "path",
    subject: "src/edited.ts",
  });

  // Both series: each action in its own series and the call that ran in the
  // series of the tool calls, with the path and no text of the edit in any
  // line. The refused edit's line was written but not flushed, and its call
  // has no result, since nothing ran.
  const actionText = await readFile(actionFile, "utf8");
  const callText = await readFile(callFile, "utf8");
  const written = `${actionText}${callText}`;
  const linesOf = (text: string) =>
    text
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  expect(
    linesOf(actionText).map((entry) => [entry.kind, entry.tool, entry.subject]),
  ).toEqual([
    ["tool_action_started", "edit_file", "src/edited.ts"],
    ["tool_action_started", "edit_file", "src/edited.ts"],
  ]);
  const records = linesOf(callText);
  expect(
    records.map((entry) => [entry.kind, entry.tool, entry.result]),
  ).toEqual([["tool_call_allowed", "edit_file", "ok"]]);
  expect(records[0]).toMatchObject({ path: "src/edited.ts" });
  for (const piece of ["needle", "const "]) {
    expect(written, piece).not.toContain(piece);
  }
  // No answer and no record names the folder of the repository either.
  for (const form of [base, base.replaceAll("\\", "/"), tmpdir()]) {
    expect(written.toLowerCase()).not.toContain(
      JSON.stringify(form.toLowerCase()).slice(1, -1),
    );
  }

  // An action whose record cannot be written does not happen: the tool
  // never runs, nothing is created, and the file keeps what it holds.
  const refusing = dispatcherWith({
    record: (entry: EnforcementRecord) => {
      if (entry.kind === "tool_action_started") {
        throw new Error("the record cannot be written");
      }
      return undefined;
    },
  });
  expect(
    await refusing.call(allowed, WRITE_TOOL_NAMES.editFile, {
      ...input,
      old_text: "needle_two",
    }),
  ).toEqual({ ok: false, code: "record_failed" });
  expect(atAction).toHaveLength(1);
  expect(await readFile(edited, "utf8")).toBe("const needle_two = 1;\n");

  // Without `repo.write` the dispatcher denies the call before the tool
  // runs, and records nothing: a denial is the enforcement point's own line.
  const lines: EnforcementRecord[] = [];
  const denied = dispatcherWith({
    record: (entry: EnforcementRecord) => {
      lines.push(entry);
      return undefined;
    },
  });
  expect(
    await denied.call(
      {
        ...allowed,
        check: (): RunActionCheck => ({
          allowed: false,
          reason: "no_grant",
        }),
      },
      WRITE_TOOL_NAMES.editFile,
      { ...input, old_text: "needle_two" },
    ),
  ).toEqual({ ok: false, code: "denied", reason: "no_grant" });
  expect(lines).toEqual([]);
  expect(atAction).toHaveLength(1);
  expect(await readFile(edited, "utf8")).toBe("const needle_two = 1;\n");
  expect(await temporaryNames(path.join(repo, "src"))).toEqual([]);
});
