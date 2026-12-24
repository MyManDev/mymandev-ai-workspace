// The lister of the files that Git tracks with a Git runner that answers a
// script, so that every form of the output, every failure, and every bound
// is covered without a real repository. `tracked-files-system.test.ts` runs
// it on real repositories with the real `git`.
import path from "node:path";
import { expect, test } from "vitest";
import type { FileIdentity } from "../repository-links/identity.ts";
import type { GitLimits, GitOutcome, GitRunner } from "../git-process.ts";
import type { GitToolFileSystem } from "./git-tools.ts";
import type {
  ReadToolFileSystem,
  ToolFileKind,
  ToolFileStat,
} from "./read-tools.ts";
import {
  createRepositoryWalkLister,
  REPOSITORY_FILE_LIST_LIMITS,
  type RepositoryFileListOutcome,
} from "./repository-files.ts";
import { SECRET_PATH_RULES } from "./repository-path.ts";
import {
  createTrackedFilesLister,
  TRACKED_FILES_ARGS,
  TRACKED_FILES_ARGS_BEFORE_SPARSE,
  TRACKED_FILES_GIT_LIMITS,
  trackedFileList,
} from "./tracked-files.ts";

const FOLDER = "/repo";
const IDENTITY: FileIdentity = Object.freeze({ dev: "7", ino: "11" });
const OBJECT = "a".repeat(40);
const WALKED: RepositoryFileListOutcome = Object.freeze({
  ok: true,
  files: Object.freeze(["walked.txt"]),
  folders: 1,
  truncated: false,
});
const FAILED = { ok: false, reason: "failed" };
const ABORTED = { ok: false, reason: "aborted" };

/** One entry of `ls-files --stage -z`. */
function entry(path: string, mode = "100644", stage = 0): string {
  return `${mode} ${OBJECT} ${stage}\t${path}\0`;
}

function entries(paths: readonly string[]): string {
  return paths.map((path) => entry(path)).join("");
}

function ok(stdout = ""): GitOutcome {
  return { ok: true, stdout };
}

function broke(
  failure: Extract<GitOutcome, { ok: false }>["failure"],
  stdout = "",
  stderr = "",
  exitCode = 128,
): GitOutcome {
  return {
    ok: false,
    failure,
    exitCode: failure === "exit" ? exitCode : null,
    stdout,
    stderr,
  };
}

const FOLDER_STAT: ToolFileStat = Object.freeze({
  kind: "directory",
  dev: 7n,
  ino: 11n,
  nlink: 1n,
  size: 0n,
  ctime: 1n,
});

interface GitCall {
  readonly cwd: string;
  readonly args: readonly string[];
  readonly limits: GitLimits;
  readonly signal: AbortSignal | undefined;
}

/** A lister whose Git answers the top level first, and then `listed`. */
function setup(
  answers: {
    readonly top?: GitOutcome;
    readonly listed?:
      | GitOutcome
      | ((args: readonly string[]) => GitOutcome | Promise<GitOutcome>);
  } = {},
) {
  const calls: GitCall[] = [];
  const walks: unknown[] = [];
  const stat = { current: FOLDER_STAT };
  const real = { current: FOLDER };
  const reads = { count: 0 };
  const runner: GitRunner = {
    run: async (cwd, args, limits, signal) => {
      calls.push({ cwd, args, limits, signal });
      if (args[0] === "rev-parse") {
        return answers.top ?? ok("\n");
      }
      const listed = answers.listed ?? ok(entry("README.md"));
      return typeof listed === "function" ? listed(args) : listed;
    },
  };
  const files: GitToolFileSystem = {
    realpath: async () => {
      reads.count += 1;
      return real.current;
    },
    lstat: async () => {
      reads.count += 1;
      return stat.current;
    },
  };
  const lister = createTrackedFilesLister({
    runner,
    files,
    fallback: async (context) => {
      walks.push(context);
      return WALKED;
    },
  });
  const controller = new AbortController();
  const context = {
    folder: FOLDER,
    folderIdentity: IDENTITY,
    signal: controller.signal,
  };
  return {
    calls,
    walks,
    stat,
    real,
    reads,
    controller,
    context,
    list: () => lister(context),
  };
}

test("the files come from one ls-files of the index, in the repository's checked folder, with the run's signal", async () => {
  const harness = setup({
    listed: ok(entries(["src/b.ts", "README.md", ".github/ci.yml"])),
  });
  expect(await harness.list()).toEqual({
    ok: true,
    files: [".github/ci.yml", "README.md", "src/b.ts"],
    folders: 3,
    truncated: false,
  });
  expect(harness.calls.map((call) => call.args)).toEqual([
    ["rev-parse", "--show-cdup"],
    ["ls-files", "--cached", "--stage", "--sparse", "-z"],
  ]);
  const listed = harness.calls[1] as GitCall;
  expect(listed.cwd).toBe(FOLDER);
  expect(listed.limits).toBe(TRACKED_FILES_GIT_LIMITS);
  expect(listed.signal).toBe(harness.context.signal);
  expect(harness.walks).toEqual([]);
  expect(Object.isFrozen(TRACKED_FILES_ARGS)).toBe(true);
  expect(TRACKED_FILES_GIT_LIMITS).toEqual({
    timeoutMs: REPOSITORY_FILE_LIST_LIMITS.deadlineMs,
    maxBytes: 16 * 1024 * 1024,
  });
});

test("a Git that does not know --sparse is asked once more without it, and no other exit is", async () => {
  const unknown = broke("exit", "", "error: unknown option `sparse'", 129);
  const old = setup({
    listed: (args) => (args.includes("--sparse") ? unknown : ok(entry("a.ts"))),
  });
  expect(await old.list()).toMatchObject({ ok: true, files: ["a.ts"] });
  expect(old.calls.map((call) => call.args).slice(1)).toEqual([
    TRACKED_FILES_ARGS,
    ["ls-files", "--cached", "--stage", "-z"],
  ]);
  const again = old.calls[2] as GitCall;
  expect(again.cwd).toBe(FOLDER);
  expect(again.limits).toBe(TRACKED_FILES_GIT_LIMITS);
  expect(again.signal).toBe(old.context.signal);
  expect(Object.isFrozen(TRACKED_FILES_ARGS_BEFORE_SPARSE)).toBe(true);

  const both = setup({ listed: unknown });
  expect(await both.list()).toEqual(FAILED);
  expect(both.calls).toHaveLength(3);
  const other = setup({ listed: broke("exit", "", "fatal: index", 128) });
  expect(await other.list()).toEqual(FAILED);
  expect(other.calls).toHaveLength(2);
  expect([...old.walks, ...both.walks, ...other.walks]).toEqual([]);
});

test("a repository that tracks nothing gives an empty list, not the walk", async () => {
  const harness = setup({ listed: ok("") });
  expect(await harness.list()).toEqual({
    ok: true,
    files: [],
    folders: 1,
    truncated: false,
  });
  expect(harness.walks).toEqual([]);
});

test.each([
  ["no Git was found", broke("git-missing")],
  ["Git is too old", broke("git-unsupported")],
  [
    "the folder is no repository",
    broke("exit", "", "fatal: not a git repository (or any of the parents)"),
  ],
  ["Git finds a repository above the folder", ok("../\n")],
])("the walk answers when %s", async (_name, top) => {
  const harness = setup({ top });
  expect(await harness.list()).toBe(WALKED);
  // The very context of the call: the same folder, identity, and signal.
  expect(harness.walks).toEqual([harness.context]);
  expect(harness.walks[0]).toBe(harness.context);
  expect(harness.calls).toHaveLength(1);
});

test("the walk answers when Git cannot be started in the folder, at the check and at the listing", async () => {
  const atCheck = setup({ top: broke("spawn") });
  expect(await atCheck.list()).toBe(WALKED);
  expect(atCheck.walks).toEqual([atCheck.context]);
  expect(atCheck.calls).toHaveLength(1);
  const atListing = setup({ listed: broke("spawn") });
  expect(await atListing.list()).toBe(WALKED);
  expect(atListing.walks).toEqual([atListing.context]);
  expect(atListing.calls).toHaveLength(2);
});

test("the walk answers when the repository is gone between the check and the listing", async () => {
  const harness = setup({
    listed: broke("exit", "", "fatal: not a git repository"),
  });
  expect(await harness.list()).toBe(WALKED);
});

const UNTRUSTED = "fatal: detected dubious ownership in repository at '/repo'";

test.each([
  ["another user's repository", broke("exit", "", UNTRUSTED)],
  ["another exit", broke("exit", "", "fatal: index file corrupt")],
  ["a timeout", broke("timeout")],
  ["an abort of another call", broke("aborted")],
])(
  "%s fails the list and never walks, at the check and at the listing",
  async (_name, outcome) => {
    const atCheck = setup({ top: outcome });
    expect(await atCheck.list()).toEqual(FAILED);
    expect(atCheck.walks).toEqual([]);
    const atListing = setup({ listed: outcome });
    expect(await atListing.list()).toEqual(FAILED);
    expect(atListing.walks).toEqual([]);
  },
);

test("a check whose answer is too large fails the list", async () => {
  const harness = setup({ top: broke("too-large", "../") });
  expect(await harness.list()).toEqual(FAILED);
  expect(harness.walks).toEqual([]);
});

test("a folder that is not the recorded one runs no Git and does not walk", async () => {
  const harness = setup();
  harness.stat.current = { ...FOLDER_STAT, ino: 12n };
  expect(await harness.list()).toEqual(FAILED);
  expect(harness.calls).toEqual([]);
  expect(harness.walks).toEqual([]);
});

test.each([
  [
    "replaced",
    (harness: ReturnType<typeof setup>) => {
      harness.stat.current = { ...FOLDER_STAT, ino: 12n };
    },
  ],
  [
    "replaced by a link",
    (harness: ReturnType<typeof setup>) => {
      harness.stat.current = { ...FOLDER_STAT, kind: "link" };
    },
  ],
  [
    "moved behind another real path",
    (harness: ReturnType<typeof setup>) => {
      harness.real.current = "/elsewhere";
    },
  ],
])(
  "the names of a folder that is %s while Git lists are not answered",
  async (_name, swap) => {
    const harness: ReturnType<typeof setup> = setup({
      listed: () => {
        swap(harness);
        return ok(entry("other/name.txt"));
      },
    });
    expect(await harness.list()).toEqual(FAILED);
    expect(harness.walks).toEqual([]);
  },
);

test("an abort before the call runs nothing, and an abort while Git runs answers at once", async () => {
  const early = setup();
  early.controller.abort();
  expect(await early.list()).toEqual(ABORTED);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(early.reads.count).toBe(0);
  expect(early.calls).toEqual([]);

  // A Git that does not return, as on a stalled drive.
  const late = setup({ listed: () => new Promise<never>(() => undefined) });
  const listing = late.list();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(late.calls).toHaveLength(2);
  late.controller.abort();
  expect(await listing).toEqual(ABORTED);
  expect(late.walks).toEqual([]);
});

test("a walk that throws or rejects fails the list", async () => {
  const context = setup().context;
  for (const fallback of [
    () => Promise.reject(new Error("walk")),
    () => {
      throw new Error("walk");
    },
  ]) {
    const lister = createTrackedFilesLister({
      runner: { run: async () => broke("git-missing") },
      files: { realpath: async () => FOLDER, lstat: async () => FOLDER_STAT },
      fallback,
    });
    expect(await lister(context)).toEqual(FAILED);
  }
});

test("a symbolic link and a submodule are left out, and a path in conflict is listed once", () => {
  const stdout = [
    entry("bin/run.sh", "100755"),
    entry("both.txt", "100644", 1),
    entry("both.txt", "100644", 2),
    entry("both.txt", "100644", 3),
    entry("link", "120000"),
    // A file on one side of the conflict, a link on the other.
    entry("turned", "120000", 2),
    entry("turned", "100644", 3),
    entry("vendor/sub", "160000"),
  ].join("");
  expect(trackedFileList(stdout, false)).toEqual({
    ok: true,
    files: ["bin/run.sh", "both.txt", "turned"],
    folders: 2,
    truncated: false,
  });
});

test("a folder that a sparse index holds as one entry is not listed, and marks the list", () => {
  const stdout = [
    entry("a.txt"),
    entry("outside/", "040000"),
    entry("src/b.ts"),
  ].join("");
  expect(trackedFileList(stdout, false)).toEqual({
    ok: true,
    files: ["a.txt", "src/b.ts"],
    folders: 2,
    truncated: true,
  });
});

test("an object name of SHA-256 is read as well", () => {
  expect(
    trackedFileList(`100644 ${"b".repeat(64)} 0\tREADME.md\0`, false),
  ).toMatchObject({ ok: true, files: ["README.md"] });
});

test("a tracked secret, a file in a skipped folder, and a name that no tool can name are left out without a mark", () => {
  const { names, extensions, prefixes, environmentFile } = SECRET_PATH_RULES;
  const secrets = [
    ...names,
    ...extensions.map((extension) => `a${extension}`),
    ...prefixes,
    "credentials.json",
    environmentFile.name,
    ".ENV.production",
  ];
  const refused = [
    ...secrets,
    // At any depth, and a folder of that name with everything in it.
    ...secrets.map((name) => `deep/${name}`),
    ...secrets.map((name) => `${name}/inside.txt`),
    "node_modules/dep/index.js",
    "dist/app.js",
    "src/build/generated.ts",
    "a/out/b/c.txt",
    // An index can hold these only when it was made by hand.
    ".git/config",
    "sub/.GIT/hooks/pre-commit",
    "../outside.txt",
    "/etc/passwd",
    "a//b",
    "a/./b",
    "C:/x",
    // Names that Windows would read as another.
    "nul.txt",
    "trailing.",
    "what?.txt",
    "back\\slash",
    "line\nfeed",
  ];
  const kept = [
    ".env.example",
    ".github/workflows/ci.yml",
    ".gitignore",
    "Build/upper.txt",
    "src/build",
    "src/dist.ts",
  ];
  expect(trackedFileList(entries([...refused, ...kept]), false)).toEqual({
    ok: true,
    files: kept,
    folders: 5,
    truncated: false,
  });
});

test("a path over the length bound and a name that is no UTF-8 are left out with a mark", () => {
  const segment = "d".repeat(250);
  const long = [segment, segment, segment, segment, "e".repeat(20)].join("/");
  expect(long).toHaveLength(1_024);
  expect(trackedFileList(entries([long]), false)).toMatchObject({
    ok: true,
    files: [long],
    truncated: false,
  });
  expect(trackedFileList(entries(["a.txt", `${long}e`]), false)).toMatchObject({
    ok: true,
    files: ["a.txt"],
    truncated: true,
  });
  // The same path in a folder that is never listed marks nothing.
  expect(
    trackedFileList(entries(["a.txt", `node_modules/${long}`]), false),
  ).toMatchObject({ ok: true, files: ["a.txt"], truncated: false });
  // Two names that differ in a byte that is no UTF-8 decode to one text.
  const decoded = new TextDecoder().decode(
    Buffer.concat([
      Buffer.from(entry("a.txt")),
      ...[0xfe, 0xff].flatMap((byte) => [
        Buffer.from(`100644 ${OBJECT} 0\tb`),
        Buffer.from([byte, 0]),
      ]),
    ]),
  );
  expect(trackedFileList(decoded, false)).toMatchObject({
    ok: true,
    files: ["a.txt"],
    truncated: true,
  });
});

test("exactly 1,000 files are whole, and one more is cut to the 1,000 nearest the top", () => {
  const { maxFiles } = REPOSITORY_FILE_LIST_LIMITS;
  const deep = Array.from(
    { length: maxFiles - 1 },
    (_, index) => `a/b/${String(index).padStart(4, "0")}.txt`,
  );
  const whole = trackedFileList(entries([...deep, "z.txt"]), false);
  expect(whole).toMatchObject({ ok: true, folders: 3, truncated: false });
  expect(whole.ok && whole.files).toHaveLength(maxFiles);

  // `z.txt` and `y/top.txt` come last in the index and are nearest the top.
  const cut = trackedFileList(entries([...deep, "y/top.txt", "z.txt"]), false);
  expect(cut).toMatchObject({ ok: true, folders: 4, truncated: true });
  expect(cut.ok && cut.files).toEqual([
    ...deep.slice(0, maxFiles - 2),
    "y/top.txt",
    "z.txt",
  ]);
});

test("within one depth a cut follows the walk: by the names on the path, not by the text of the path", () => {
  const { maxFiles } = REPOSITORY_FILE_LIST_LIMITS;
  // As text, `a-b/...` sorts before `a/...`, since `-` is before `/`; the
  // walk lists the folder `a` before the folder `a-b`.
  const first = Array.from(
    { length: maxFiles },
    (_, index) => `a/${String(index).padStart(4, "0")}`,
  );
  const cut = trackedFileList(entries(["a-b/x", ...first]), false);
  expect(cut).toMatchObject({ ok: true, folders: 2, truncated: true });
  expect(cut.ok && cut.files).toEqual(first);
});

/** The files of `paths` and their folders in `FOLDER`, held in memory. */
function treeOf(paths: readonly string[]): ReadToolFileSystem {
  const folders = new Map<string, Map<string, ToolFileKind>>([
    [FOLDER, new Map()],
  ]);
  const inodes = new Map<string, bigint>([[FOLDER, FOLDER_STAT.ino]]);
  for (const file of paths) {
    let folder = FOLDER;
    const segments = file.split("/");
    for (const [index, name] of segments.entries()) {
      const child = `${folder}/${name}`;
      const kind = index === segments.length - 1 ? "file" : "directory";
      (folders.get(folder) as Map<string, ToolFileKind>).set(name, kind);
      if (!inodes.has(child)) {
        inodes.set(child, BigInt(100 + inodes.size));
      }
      if (kind === "directory" && !folders.has(child)) {
        folders.set(child, new Map());
      }
      folder = child;
    }
  }
  return {
    realpath: async (target) => target,
    lstat: async (target) => {
      const ino = inodes.get(target);
      if (ino === undefined) {
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      }
      const kind = folders.has(target) ? "directory" : "file";
      return { ...FOLDER_STAT, kind, ino };
    },
    open: async () => {
      throw new Error("The walk never opens a file");
    },
    readdir: async (target, limit) => {
      const all = [...(folders.get(target) ?? [])].map(([name, kind]) => ({
        name,
        kind,
      }));
      return { entries: all.slice(0, limit), more: all.length > limit };
    },
  };
}

test("a cut keeps the very files that the walk keeps", async () => {
  // Folders whose names sort differently alone and as a part of a path, and
  // names whose order differs between UTF-8, as in the index, and UTF-16.
  const folders = ["", "a/", "a-b/", "a.b/", "a/z/", "a-b/z/", "Z/"];
  folders.push("\u{1f600}/", "\uff5e/", "a/\u{1f600}/", "a/\uff5e/");
  for (const perFolder of [40, 95, 130, 400]) {
    const paths = folders.flatMap((folder) =>
      Array.from({ length: perFolder }, (_, index) => `${folder}f${index}.txt`),
    );
    const walked = await createRepositoryWalkLister({
      files: treeOf(paths),
      pathApi: path.posix,
    })({
      folder: FOLDER,
      folderIdentity: IDENTITY,
      signal: new AbortController().signal,
    });
    // The index is in the order of the bytes of the paths.
    const index = [...paths].sort((a, b) =>
      Buffer.compare(Buffer.from(a), Buffer.from(b)),
    );
    const listed = trackedFileList(entries(index), false);
    expect(listed).toMatchObject({
      ok: true,
      truncated: paths.length > REPOSITORY_FILE_LIST_LIMITS.maxFiles,
    });
    expect(listed).toEqual(walked);
  }
});

test("the count of folders holds every folder above a file and stops at its bound", () => {
  const { maxFiles, maxFolders } = REPOSITORY_FILE_LIST_LIMITS;
  expect(
    trackedFileList(entries(["a/b/c/d.txt", "a/b/e.txt", "f.txt"]), false),
  ).toMatchObject({ ok: true, folders: 4 });
  // 1,000 files in 1,000 folders, and the repository's own.
  const spread = Array.from(
    { length: maxFiles },
    (_, index) => `f${index}/x.txt`,
  );
  expect(trackedFileList(entries(spread), false)).toMatchObject({
    ok: true,
    folders: maxFolders,
    truncated: false,
  });
});

test("a file deeper than the walk enters is listed, since the index costs nothing for its depth", () => {
  const deep = `${"d/".repeat(REPOSITORY_FILE_LIST_LIMITS.maxDepth + 5)}x.txt`;
  expect(trackedFileList(entries([deep]), false)).toMatchObject({
    ok: true,
    files: [deep],
    truncated: false,
  });
});

test("an output cut at its bound gives the whole entries before the cut, marked", async () => {
  const whole = entries(["a.txt", "b.txt"]);
  const harness = setup({
    listed: broke("too-large", `${whole}100644 ${OBJECT} 0\tsecret-na`),
  });
  expect(await harness.list()).toEqual({
    ok: true,
    files: ["a.txt", "b.txt"],
    folders: 1,
    truncated: true,
  });
  expect(harness.walks).toEqual([]);
  // Cut right after an entry, inside the first one, and before it.
  expect(trackedFileList(whole, true)).toMatchObject({
    files: ["a.txt", "b.txt"],
    truncated: true,
  });
  for (const start of [`100644 ${OBJECT.slice(0, 7)}`, ""]) {
    expect(trackedFileList(start, true)).toEqual({
      ok: true,
      files: [],
      folders: 1,
      truncated: true,
    });
  }
});

test.each([
  ["no NUL at its end", `100644 ${OBJECT} 0\ta.txt`],
  ["an entry without its fields", "a.txt\0"],
  ["an entry without a path separator", `100644 ${OBJECT} 0 a.txt\0`],
  ["a short object name", `100644 ${"a".repeat(39)} 0\ta.txt\0`],
  ["an empty entry", `${entry("a.txt")}\0`],
])("an output with %s fails the list", (_name, stdout) => {
  expect(trackedFileList(stdout, false)).toEqual(FAILED);
});
