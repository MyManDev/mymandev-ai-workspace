// The read tools on the real file system, in a small temporary folder that
// each test removes. Folder links are junctions on Windows, which need no
// privilege, and symbolic links elsewhere. A symbolic link to a file needs
// a privilege on Windows: those cases are skipped there when it is missing,
// and the fake file system of `read-tools.test.ts` covers them.
import { execFile } from "node:child_process";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RepositoryId } from "@mymandev/protocol";
import { afterEach, expect, test, vi } from "vitest";
import type { RunActionCheck } from "../agents/run-executor.ts";
import type { HeldRun } from "../permissions/enforcement.ts";
import {
  createFileEnforcementRecorder,
  ENFORCEMENT_RECORD_FOLDER,
  enforcementToolCallFileName,
} from "../permissions/file-recorder.ts";
import type { FileIdentity } from "../repository-links/identity.ts";
import {
  createReadTools,
  createSystemReadToolFileSystem,
  READ_TOOL_NAMES,
  type ReadToolFileSystem,
} from "./read-tools.ts";
import {
  createToolDispatcher,
  createToolRegistry,
  type Tool,
  type ToolCallAnswer,
  type ToolRunOutcome,
} from "./tool-dispatcher.ts";

// These tests touch the real file system, so one of them takes a hundred times
// what a test of the fake file system takes, and on a busy machine a single
// call can take seconds. Vitest's default of five seconds a test then reports a
// timeout where nothing is wrong, on these tests and on the ones beside them.
// The bound below is generous enough that only a test that hangs reaches it.
vi.setConfig({ testTimeout: 30_000 });

const REPOSITORY_ID = "0192f0a0-7b3c-7d4e-8f50-000000000009";
const RUN: HeldRun = Object.freeze({
  runId: "0192f0a0-7b3c-7d4e-8f50-000000000001",
  agentId: "0192f0a0-7b3c-7d4e-8f50-000000000002",
  hostDeviceId: "0192f0a0-7b3c-7d4e-8f50-000000000004",
  repositoryId: REPOSITORY_ID,
  providerConnectionId: null,
}) as HeldRun;

const windows = process.platform === "win32";
/**
 * The tests that wait for settled change times: up to 2.1 s per wait on a
 * file system with stamps of whole seconds, and longer on a busy machine.
 */
const WAITING_TEST_TIMEOUT_MS = 30_000;
const bases: string[] = [];

afterEach(async () => {
  for (const base of bases.splice(0)) {
    await rm(base, { recursive: true, force: true });
  }
});

/** A repository and a folder beside it, in a new temporary folder. */
async function layout() {
  const base = await realpath(
    await mkdtemp(path.join(tmpdir(), "mymandev-read-tools-")),
  );
  bases.push(base);
  const repo = path.join(base, "repo");
  const outside = path.join(base, "outside");
  await mkdir(path.join(repo, ".git"), { recursive: true });
  await mkdir(path.join(repo, "src", "sub"), { recursive: true });
  await mkdir(outside);
  await writeFile(path.join(repo, ".git", "config"), "[core]\n");
  await writeFile(path.join(repo, ".env"), "TOKEN=hidden\n");
  await writeFile(path.join(repo, "README.md"), "# Repo\n");
  await writeFile(path.join(repo, "src", "a.ts"), "export const a = 1;\n");
  await writeFile(path.join(repo, "src", "sub", "file.txt"), "inside\n");
  await writeFile(path.join(outside, "secret.txt"), "outside secret\n");
  await writeFile(path.join(outside, "file.txt"), "outside file\n");
  return { base, repo, outside };
}

/** A link to a folder: a junction on Windows. */
function folderLink(target: string, at: string): Promise<void> {
  return symlink(target, at, "junction");
}

/**
 * The 8.3 short name of an entry (`GIT~1` for `.git`), or null where the
 * volume generates none: an administrator can turn 8.3 names off, and a
 * name that already fits 8.3 has no second one.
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

function toolsOf(files: ReadToolFileSystem = createSystemReadToolFileSystem()) {
  const tools = createReadTools({ files });
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  return {
    tools,
    list: byName.get(READ_TOOL_NAMES.listDirectory) as Tool,
    read: byName.get(READ_TOOL_NAMES.readFile) as Tool,
  };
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

test("lists and reads inside the repository; .git and secret names are left out and refused", async () => {
  const { repo } = await layout();
  const { list, read } = toolsOf();
  expect(await runTool(list, repo, { path: "." })).toEqual({
    ok: true,
    result: {
      path: ".",
      entries: [
        { name: "README.md", kind: "file" },
        { name: "src", kind: "directory" },
      ],
      omitted: 2,
      truncated: false,
    },
  });
  expect(await runTool(read, repo, { path: "src/a.ts" })).toEqual({
    ok: true,
    result: {
      path: "src/a.ts",
      size: 20,
      truncated: false,
      binary: false,
      content: "export const a = 1;\n",
    },
  });
  expect(await runTool(read, repo, { path: ".git/config" })).toEqual(
    refusal("git"),
  );
  expect(await runTool(list, repo, { path: ".git" })).toEqual(refusal("git"));
  expect(await runTool(read, repo, { path: ".env" })).toEqual(
    refusal("secret_path"),
  );
});

test(
  "on the real file system a hidden file and folder are read and walked, .git is refused at any depth, and every class of the secret list is refused",
  async () => {
    const { repo } = await layout();
    const { list, read } = toolsOf();
    // Hidden names are read and listed (Project Manager decision of
    // 2026-12-07).
    await writeFile(path.join(repo, ".gitignore"), "node_modules\n");
    await writeFile(path.join(repo, ".env.example"), "TOKEN=\n");
    await mkdir(path.join(repo, ".github", "workflows"), { recursive: true });
    await writeFile(
      path.join(repo, ".github", "workflows", "ci.yml"),
      "name: ci\n",
    );
    expect(await runTool(read, repo, { path: ".gitignore" })).toMatchObject({
      ok: true,
      result: { path: ".gitignore", content: "node_modules\n" },
    });
    expect(await runTool(read, repo, { path: ".env.example" })).toMatchObject({
      ok: true,
      result: { path: ".env.example", content: "TOKEN=\n" },
    });
    expect(await runTool(list, repo, { path: ".github" })).toEqual({
      ok: true,
      result: {
        path: ".github",
        entries: [{ name: "workflows", kind: "directory" }],
        omitted: 0,
        truncated: false,
      },
    });
    expect(
      await runTool(read, repo, { path: ".github/workflows/ci.yml" }),
    ).toMatchObject({
      ok: true,
      result: { path: ".github/workflows/ci.yml", content: "name: ci\n" },
    });

    // A Git folder below the repository's folder, and a `.git` file, as a
    // worktree has: refused at any depth and in any case.
    await mkdir(path.join(repo, "src", "nested", ".GIT"), { recursive: true });
    await writeFile(
      path.join(repo, "src", "nested", ".GIT", "config"),
      "[core]\n",
    );
    await writeFile(
      path.join(repo, "src", "sub", ".git"),
      "gitdir: elsewhere\n",
    );
    for (const refused of [
      "src/nested/.GIT/config",
      "src/nested/.git",
      "src/sub/.git",
    ]) {
      expect(await runTool(read, repo, { path: refused }), refused).toEqual(
        refusal("git"),
      );
    }
    expect(await runTool(list, repo, { path: "src/nested/.git" })).toEqual(
      refusal("git"),
    );
    expect(await runTool(list, repo, { path: "src/nested" })).toEqual({
      ok: true,
      result: {
        path: "src/nested",
        entries: [],
        omitted: 1,
        truncated: false,
      },
    });

    // One file per class of the secret list, each on disk, each refused
    // without being read: the whole name, an extension, a prefix, a stem with
    // any extension, a folder of secrets, the folder that a tool writes its
    // credential into today, a Terraform state, and an environment file,
    // `.envrc` among them, which starts with `.env` and holds no dot after it.
    const secrets = [
      ".npmrc",
      "server.pem",
      "id_ed25519",
      "credentials.toml",
      ".ssh/config",
      ".docker/config.json",
      ".kube/config",
      ".cargo/credentials.toml",
      "terraform.tfstate",
      ".env.production",
      ".envrc",
    ];
    for (const secret of secrets) {
      const parts = secret.split("/");
      if (parts.length > 1) {
        await mkdir(path.join(repo, ...parts.slice(0, -1)), {
          recursive: true,
        });
      }
      await writeFile(path.join(repo, ...parts), "SECRET\n");
    }
    for (const secret of secrets) {
      expect(await runTool(read, repo, { path: secret }), secret).toEqual(
        refusal("secret_path"),
      );
    }
    for (const folder of [".ssh", ".docker", ".kube", ".cargo"]) {
      expect(await runTool(list, repo, { path: folder }), folder).toEqual(
        refusal("secret_path"),
      );
    }
    // No secret name, and no `.git`, is in the listing of the repository's
    // folder, while the hidden names are.
    const outcome = await runTool(list, repo, { path: "." });
    expect(outcome.ok).toBe(true);
    const names = (
      outcome as { result: { entries: readonly { name: string }[] } }
    ).result.entries.map((entry) => entry.name);
    expect(names).toEqual([
      ".env.example",
      ".github",
      ".gitignore",
      "README.md",
      "src",
    ]);
    // One class of the secret list per file, and the listings in between, wait
    // for the change times of the folders they touch to settle, so this test
    // takes the longer timeout of the waiting tests.
  },
  WAITING_TEST_TIMEOUT_MS,
);

test("a folder link (a junction on Windows) that leaves the repository is refused as outside", async () => {
  const { repo, outside } = await layout();
  await folderLink(outside, path.join(repo, "linked"));
  const { list, read } = toolsOf();
  expect(await runTool(list, repo, { path: "linked" })).toEqual(
    refusal("outside"),
  );
  expect(await runTool(read, repo, { path: "linked/secret.txt" })).toEqual(
    refusal("outside"),
  );
});

test("a folder link that stays inside is refused as an alias, also one to the Git folder", async () => {
  const { repo } = await layout();
  await folderLink(path.join(repo, "src"), path.join(repo, "alias"));
  await folderLink(path.join(repo, ".git"), path.join(repo, "git-link"));
  const { list, read } = toolsOf();
  expect(await runTool(read, repo, { path: "alias/a.ts" })).toEqual(
    refusal("alias"),
  );
  expect(await runTool(read, repo, { path: "git-link/config" })).toEqual(
    refusal("alias"),
  );
  expect(await runTool(list, repo, { path: "git-link" })).toEqual(
    refusal("alias"),
  );
});

test("a file link that leaves the repository is refused as outside", async (context) => {
  const { repo, outside } = await layout();
  if (
    !(await fileLink(
      path.join(outside, "secret.txt"),
      path.join(repo, "secret-link.txt"),
    ))
  ) {
    context.skip("symbolic links to files need a privilege on this Windows");
  }
  const { read } = toolsOf();
  expect(await runTool(read, repo, { path: "secret-link.txt" })).toEqual(
    refusal("outside"),
  );
});

test("a hard link to a file outside the repository is refused", async () => {
  const { repo, outside } = await layout();
  await link(path.join(outside, "secret.txt"), path.join(repo, "hard.txt"));
  const { read } = toolsOf();
  expect(await runTool(read, repo, { path: "hard.txt" })).toEqual(
    refusal("hard_link"),
  );
});

test("on Windows, a path in another case is refused as an alias", async (context) => {
  if (!windows) {
    context.skip("only Windows folds case on every volume by default");
  }
  const { repo } = await layout();
  const { read } = toolsOf();
  expect(await runTool(read, repo, { path: "SRC/a.ts" })).toEqual(
    refusal("alias"),
  );
  expect(await runTool(read, repo, { path: "readme.md" })).toEqual(
    refusal("alias"),
  );
});

test("on Windows, an 8.3 short name of .git or of a secret file is refused, and a secret name in another case is refused by the name rules", async (context) => {
  if (!windows) {
    context.skip("only Windows gives an entry an 8.3 short name");
    return;
  }
  const { repo } = await layout();
  const gitShort = await shortName(path.join(repo, ".git"));
  const envShort = await shortName(path.join(repo, ".env"));
  if (gitShort === null || envShort === null) {
    context.skip("8.3 short names are turned off on this volume");
    return;
  }
  expect(gitShort).not.toBe(".git");
  expect(envShort).not.toBe(".env");
  const { list, read } = toolsOf();
  // The lexical rules compare an exact lower-cased name, so `GIT~1` is
  // neither `.git` nor a secret name and they let it through. What refuses
  // it is the identity check of the real path (`alias`), which the short
  // name does not survive. The `alias` default must not be relaxed without
  // checking this again.
  expect(await runTool(read, repo, { path: `${gitShort}/config` })).toEqual(
    refusal("alias"),
  );
  expect(await runTool(list, repo, { path: gitShort })).toEqual(
    refusal("alias"),
  );
  expect(await runTool(read, repo, { path: envShort })).toEqual(
    refusal("alias"),
  );
  // A secret name written in another case is refused by the name rules
  // themselves, before anything on the file system is read, because every
  // segment is compared in lower case.
  await writeFile(path.join(repo, "id_rsa"), "KEY\n");
  for (const refused of [".ENV", "ID_RSA"]) {
    expect(await runTool(read, repo, { path: refused }), refused).toEqual(
      refusal("secret_path"),
    );
  }
});

/** The system's file system, with a hook before every call. */
function scheduled(
  before: (
    operation: keyof ReadToolFileSystem,
    target: string,
  ) => Promise<void>,
): ReadToolFileSystem {
  const system = createSystemReadToolFileSystem();
  return {
    realpath: async (target) => {
      await before("realpath", target);
      return system.realpath(target);
    },
    lstat: async (target) => {
      await before("lstat", target);
      return system.lstat(target);
    },
    open: async (target) => {
      await before("open", target);
      return system.open(target);
    },
    readdir: async (target, limit) => {
      await before("readdir", target);
      return system.readdir(target, limit);
    },
  };
}

/** The system's file system, with a hook before the n-th call of an operation. */
function hooked(
  operation: keyof ReadToolFileSystem,
  nth: number,
  hook: () => Promise<void>,
): ReadToolFileSystem {
  let count = 0;
  return scheduled(async (name) => {
    if (name === operation) {
      count += 1;
      if (count === nth) {
        await hook();
      }
    }
  });
}

/**
 * Switches `src/sub` of the layout between itself and a junction or link
 * to the folder outside, by renaming it aside and back, as a process that
 * can write in the repository can.
 */
function subSwitch(repo: string, outside: string) {
  const sub = path.join(repo, "src", "sub");
  const held = path.join(repo, "src", "sub-held");
  let linked = false;
  return async (state: "folder" | "link") => {
    if (state === "link" && !linked) {
      await rename(sub, held);
      await folderLink(outside, sub);
      linked = true;
    } else if (state === "folder" && linked) {
      await unlink(sub);
      await rename(held, sub);
      linked = false;
    }
  };
}

/** Waits until a change time is older than the read tools' margin. */
async function settle(changeTime: bigint): Promise<void> {
  const margin = changeTime % 1_000_000_000n === 0n ? 2_100 : 120;
  const wait = Number(changeTime / 1_000_000n) + margin - Date.now();
  if (wait > 0) {
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

async function changeTimeOf(target: string): Promise<bigint> {
  return (await lstat(target, { bigint: true })).ctimeNs;
}

test(
  "the file system moves a folder's change time when an entry in it is created, renamed, or removed, a junction or link included, which the read tools rely on",
  async () => {
    const { repo, outside } = await layout();
    const folder = path.join(repo, "src");
    const steps: [string, () => Promise<void>][] = [
      ["create a file", () => writeFile(path.join(folder, "new.txt"), "")],
      [
        "rename a folder aside",
        () => rename(path.join(folder, "sub"), path.join(folder, "sub-held")),
      ],
      ["create a link", () => folderLink(outside, path.join(folder, "sub"))],
      ["remove a link", () => unlink(path.join(folder, "sub"))],
      [
        "rename a folder back",
        () => rename(path.join(folder, "sub-held"), path.join(folder, "sub")),
      ],
      ["remove a file", () => rm(path.join(folder, "new.txt"))],
    ];
    for (const [step, change] of steps) {
      const before = await changeTimeOf(folder);
      expect(before, step).toBeGreaterThan(0n);
      await settle(before);
      await change();
      expect(await changeTimeOf(folder), step).not.toBe(before);
    }
  },
  WAITING_TEST_TIMEOUT_MS,
);

test(
  "on Windows, a junction removed in place moves the folder's own change time, which the read tools rely on for a folder made a junction in place",
  async (context) => {
    if (!windows) {
      context.skip("only Windows makes a folder a link in place");
    }
    const { repo, outside } = await layout();
    const junction = path.join(repo, "src", "junction");
    await folderLink(outside, junction);
    const before = await lstat(junction, { bigint: true });
    await settle(before.ctimeNs);
    const removed = await new Promise<boolean>((resolve) => {
      execFile("fsutil", ["reparsepoint", "delete", junction], (error) =>
        resolve(error === null),
      );
    });
    if (!removed) {
      context.skip("fsutil cannot remove a reparse point for this user");
    }
    const after = await lstat(junction, { bigint: true });
    expect(after.isDirectory()).toBe(true);
    expect(after.isSymbolicLink()).toBe(false);
    expect(after.ino).toBe(before.ino);
    expect(after.ctimeNs).not.toBe(before.ctimeNs);
  },
  WAITING_TEST_TIMEOUT_MS,
);

test("TOCTOU: a folder swapped for a junction or link to a folder outside before the open is refused", async () => {
  const { repo, outside } = await layout();
  const files = hooked("open", 1, async () => {
    await rename(path.join(repo, "src", "sub"), path.join(repo, "sub-old"));
    await folderLink(outside, path.join(repo, "src", "sub"));
  });
  const { read } = toolsOf(files);
  const answer = await runTool(read, repo, { path: "src/sub/file.txt" });
  expect(answer).toEqual(refusal("changed"));
  expect(JSON.stringify(answer)).not.toContain("outside");
});

test("TOCTOU: a file swapped for a link to a file outside before the open is refused", async (context) => {
  const { repo, outside } = await layout();
  const target = path.join(repo, "src", "sub", "file.txt");
  let linked = true;
  const files = hooked("open", 1, async () => {
    await rm(target);
    linked = await fileLink(path.join(outside, "file.txt"), target);
  });
  const { read } = toolsOf(files);
  const answer = await runTool(read, repo, { path: "src/sub/file.txt" });
  if (!linked) {
    context.skip("symbolic links to files need a privilege on this Windows");
  }
  expect(answer).toEqual(refusal("changed"));
  expect(JSON.stringify(answer)).not.toContain("outside");
});

test(
  "TOCTOU (the former known limit): a folder that is a junction or link outside exactly for the file's lstat and open is refused: on Linux by the open file's path, elsewhere by its parent's change time",
  async () => {
    const { repo, outside } = await layout();
    const target = path.join(repo, "src", "sub", "file.txt");
    const switchSub = subSwitch(repo, outside);
    const files = scheduled(async (operation, at) => {
      const forTheFile =
        (operation === "lstat" && at === target) || operation === "open";
      await switchSub(forTheFile ? "link" : "folder");
    });
    const { read } = toolsOf(files);
    const answer = await runTool(read, repo, { path: "src/sub/file.txt" });
    expect(answer).toEqual(
      refusal(process.platform === "linux" ? "changed" : "unsettled"),
    );
    expect(JSON.stringify(answer)).not.toContain("outside");
  },
  WAITING_TEST_TIMEOUT_MS,
);

test(
  "TOCTOU (the former listing window): a folder that is a junction or link outside exactly for its listing is refused by its parent's change time",
  async () => {
    const { repo, outside } = await layout();
    const switchSub = subSwitch(repo, outside);
    const files = scheduled(async (operation) => {
      await switchSub(operation === "readdir" ? "link" : "folder");
    });
    const { list } = toolsOf(files);
    const answer = await runTool(list, repo, { path: "src/sub" });
    expect(answer).toEqual(refusal("unsettled"));
    expect(JSON.stringify(answer)).not.toContain("secret");
  },
  WAITING_TEST_TIMEOUT_MS,
);

test("TOCTOU: a folder swapped for a junction or link while it is listed is refused", async () => {
  const { repo, outside } = await layout();
  const files = hooked("readdir", 1, async () => {
    await rename(path.join(repo, "src", "sub"), path.join(repo, "sub-old"));
    await folderLink(outside, path.join(repo, "src", "sub"));
  });
  const { list } = toolsOf(files);
  const answer = await runTool(list, repo, { path: "src/sub" });
  expect(answer).toEqual(refusal("changed"));
});

test("the repository's folder swapped for a junction or link to a folder outside after the resolution is refused", async () => {
  const { base, repo, outside } = await layout();
  await writeFile(path.join(outside, "README.md"), "outside readme\n");
  const recorded = await identityOf(repo);
  await rename(repo, path.join(base, "repo-old"));
  await folderLink(outside, repo);
  const { list, read } = toolsOf();
  const answer = await runTool(read, repo, { path: "README.md" }, recorded);
  expect(answer).toEqual(refusal("changed"));
  expect(JSON.stringify(answer)).not.toContain("outside");
  expect(await runTool(list, repo, { path: "." }, recorded)).toEqual(
    refusal("changed"),
  );
});

test("the open file names its real path through /proc/self/fd on Linux, and nothing elsewhere", async () => {
  const { repo } = await layout();
  const target = path.join(repo, "src", "a.ts");
  const handle = await createSystemReadToolFileSystem().open(target);
  try {
    const named = await handle.realPath();
    if (process.platform === "linux") {
      expect(named).toBe(await realpath(target));
    } else {
      expect(named).toBeUndefined();
    }
  } finally {
    await handle.close();
  }
});

test("through the dispatcher, no answer and no record holds the temporary folder's path or a file's content, whatever the outcome", async () => {
  const { base, repo, outside } = await layout();
  await folderLink(outside, path.join(repo, "linked"));
  // The records go to the local append-only recorder, in a folder of its own.
  const recordRoot = await realpath(
    await mkdtemp(path.join(tmpdir(), "mymandev-tool-records-")),
  );
  bases.push(recordRoot);
  const recordFolder = path.join(recordRoot, ENFORCEMENT_RECORD_FOLDER);
  const recorder = createFileEnforcementRecorder({
    folder: () => recordFolder,
    platform: process.platform,
    log: () => undefined,
  });
  const dispatcher = createToolDispatcher({
    registry: createToolRegistry(toolsOf().tools),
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
        capability: "repo.read",
        repositoryId: RUN.repositoryId as RepositoryId,
      },
      end: () => undefined,
    }),
    signal: new AbortController().signal,
  };
  const answers: ToolCallAnswer[] = [];
  const calls: { tool: string; path: string }[] = [];
  for (const value of [
    ".",
    "src",
    "src/a.ts",
    "linked",
    "linked/secret.txt",
    "missing.txt",
    repo,
    path.join(repo, "README.md"),
    `../${path.basename(outside)}/secret.txt`,
  ]) {
    for (const name of [
      READ_TOOL_NAMES.listDirectory,
      READ_TOOL_NAMES.readFile,
    ]) {
      answers.push(await dispatcher.call(context, name, { path: value }));
      calls.push({ tool: name, path: value });
    }
  }
  recorder.close();
  expect(answers.filter((answer) => answer.ok)).toHaveLength(3);
  const text = JSON.stringify(answers).toLowerCase();
  for (const form of [base, base.replaceAll("\\", "/"), tmpdir()]) {
    expect(text).not.toContain(JSON.stringify(form.toLowerCase()).slice(1, -1));
  }
  expect(text).not.toContain("secret");

  // One record per call, in order, with its result, and the path only when
  // it is relative to the repository: never the folder or a file's content.
  const written = await readFile(
    path.join(recordFolder, enforcementToolCallFileName(1)),
    "utf8",
  );
  const records = written
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  expect(records).toHaveLength(calls.length);
  records.forEach((entry, index) => {
    const call = calls[index];
    const answer = answers[index];
    expect(entry).toMatchObject({
      version: 2,
      kind: "tool_call_allowed",
      tool: call?.tool,
      capability: "repo.read",
      result: answer?.ok === true ? "ok" : answer?.code,
      runId: RUN.runId,
      agentId: RUN.agentId,
      repositoryId: REPOSITORY_ID,
      providerConnectionId: null,
    });
    const relative =
      call !== undefined &&
      !path.isAbsolute(call.path) &&
      !call.path.startsWith("..");
    expect(entry.path).toBe(relative ? call?.path : null);
  });
  const recordText = written.toLowerCase();
  for (const form of [base, base.replaceAll("\\", "/"), tmpdir()]) {
    expect(recordText).not.toContain(
      JSON.stringify(form.toLowerCase()).slice(1, -1),
    );
  }
  expect(recordText).not.toContain("export const");
  expect(recordText).not.toContain("# repo");
});

test("through the dispatcher, a file that holds the real path of a repository reached through a junction or a link is refused, as one that holds the folder the resolution named, in a log's and in a JSON cache's spelling, while the folder's parent is answered", async (context) => {
  const { base, repo } = await layout();
  // The repository as the resolution names it: through a junction (Windows)
  // or a symbolic link elsewhere, from a temporary folder of its own, so
  // that its real path is another text altogether.
  const other = await realpath(
    await mkdtemp(path.join(tmpdir(), "mymandev-read-tools-named-")),
  );
  bases.push(other);
  try {
    await folderLink(base, path.join(other, "link"));
  } catch {
    context.skip("this file system makes no link to a folder");
  }
  const named = path.join(other, "link", path.basename(repo));
  expect(await realpath(named)).toBe(repo);
  expect(named.toLowerCase()).not.toContain(repo.toLowerCase());
  // What a command that ran in the real path leaves behind: a log with the
  // path as it printed it, and a cache that a tool wrote as JSON, which
  // doubles every backslash on Windows.
  await mkdir(path.join(repo, "logs"));
  await writeFile(
    path.join(repo, "logs", "build.log"),
    `Compiling ${path.join(repo, "src", "a.ts")}\n`,
  );
  await writeFile(
    path.join(repo, "cache.json"),
    JSON.stringify({ [path.join(repo, "src", "a.ts")]: { size: 20 } }),
  );
  await writeFile(
    path.join(repo, "named.json"),
    JSON.stringify({ root: named }),
  );
  await writeFile(path.join(repo, "parent.txt"), `${base}\n`);
  const dispatcher = createToolDispatcher({
    // A clock ahead of the change times, so that no call waits for them to
    // settle, which the tests above cover.
    registry: createToolRegistry(
      createReadTools({
        files: createSystemReadToolFileSystem(),
        now: () => Date.now() + 60_000,
      }),
    ),
    resolveFolder: async (repositoryId: RepositoryId) => ({
      ok: true,
      repositoryId,
      folder: named,
      identity: await identityOf(named),
    }),
    realpath: (folder) => realpath(folder),
    recorder: { record: () => undefined },
    now: () => new Date(),
  });
  const call = (value: string) =>
    dispatcher.call(
      {
        run: RUN,
        check: (): RunActionCheck => ({
          allowed: true,
          request: {
            agentId: RUN.agentId,
            capability: "repo.read",
            repositoryId: RUN.repositoryId as RepositoryId,
          },
          end: () => undefined,
        }),
        signal: new AbortController().signal,
      },
      READ_TOOL_NAMES.readFile,
      { path: value },
    );
  for (const value of ["logs/build.log", "cache.json", "named.json"]) {
    expect(await call(value), value).toEqual({
      ok: false,
      code: "answer_has_path",
    });
  }
  expect(await call("parent.txt")).toMatchObject({
    ok: true,
    result: { content: `${base}\n` },
  });
  expect(await call("src/a.ts")).toMatchObject({
    ok: true,
    result: { content: "export const a = 1;\n" },
  });
});
