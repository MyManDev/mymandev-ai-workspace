import { getEventListeners } from "node:events";
import path from "node:path";
import { expect, test } from "vitest";
import {
  BLOCKED_PROTOCOLS,
  buildGitEnvironment,
  buildGitPushEnvironment,
  createGitRunner,
  findGitExecutable,
  FIXED_GIT_VARIABLES,
  GIT_GLOBAL_ARGS,
  GIT_PUSH_GLOBAL_ARGS,
  gitPathEntries,
  isSupportedGitVersion,
  parseGitVersion,
  readVariable,
  type ExecFileError,
  type ExecFileFunction,
  type GitExecOptions,
} from "./git-process.ts";

const LIMITS = { timeoutMs: 1234, maxBytes: 5678 };

test("the environment keeps only the variables Git needs and sets the fixed ones", () => {
  const environment = buildGitEnvironment(
    {
      PATH: ".:/usr/bin::bin:./node_modules/.bin:/bin",
      HOME: "/home/user",
      XDG_CONFIG_HOME: "/home/user/.config",
      GIT_DIR: "/elsewhere/.git",
      GIT_WORK_TREE: "/elsewhere",
      GIT_INDEX_FILE: "/tmp/index",
      GIT_CONFIG_PARAMETERS: "'core.fsmonitor=evil'",
      GIT_CONFIG_COUNT: "1",
      GIT_EXTERNAL_DIFF: "evil",
      GIT_OPTIONAL_LOCKS: "1",
      LC_ALL: "de_DE.UTF-8",
      NODE_OPTIONS: "--require evil.js",
      ELECTRON_RUN_AS_NODE: "1",
      API_TOKEN: "secret",
      TMPDIR: "",
    },
    "linux",
  );

  expect(environment).toEqual({
    PATH: "/usr/bin:/bin",
    HOME: "/home/user",
    XDG_CONFIG_HOME: "/home/user/.config",
    ...FIXED_GIT_VARIABLES,
  });
  expect(environment["GIT_OPTIONAL_LOCKS"]).toBe("0");
  expect(environment["GIT_NO_LAZY_FETCH"]).toBe("1");
  expect(environment["GIT_TERMINAL_PROMPT"]).toBe("0");
  // An empty list allows no transport, on every Git version.
  expect(environment["GIT_ALLOW_PROTOCOL"]).toBe("");
  expect(Object.isFrozen(environment)).toBe(true);
});

test("on Windows, variable names are matched without regard to case", () => {
  const source = {
    Path: '.;C:\\Program Files\\Git\\cmd;;tools;C:relative;"C:\\Quoted Folder";C:\\Windows',
    SystemRoot: "C:\\Windows",
    USERPROFILE: "C:\\Users\\user",
    ProgramData: "C:\\ProgramData",
    git_dir: "C:\\elsewhere",
  };

  expect(readVariable(source, "PATH", "win32")).toBe(source.Path);
  expect(readVariable(source, "PATH", "linux")).toBeUndefined();
  expect(buildGitEnvironment(source, "win32")).toEqual({
    PATH: 'C:\\Program Files\\Git\\cmd;"C:\\Quoted Folder";C:\\Windows',
    SYSTEMROOT: "C:\\Windows",
    USERPROFILE: "C:\\Users\\user",
    PROGRAMDATA: "C:\\ProgramData",
    ...FIXED_GIT_VARIABLES,
  });
});

test("Git is found in an absolute PATH folder, never in an empty or relative one", async () => {
  const checked: string[] = [];
  const found = await findGitExecutable(
    { PATH: ":.:bin:/usr/local/bin:/usr/bin" },
    "darwin",
    path.posix,
    async (file) => {
      checked.push(file);
      return file === "/usr/bin/git";
    },
  );

  expect(found).toBe("/usr/bin/git");
  expect(checked).toEqual(["/usr/local/bin/git", "/usr/bin/git"]);
});

test("on Windows, Git is git.exe in an absolute PATH folder, also a quoted one", async () => {
  const checked: string[] = [];
  const found = await findGitExecutable(
    {
      Path: '.;C:relative;"C:\\Program Files\\Git\\cmd";C:\\Windows',
    },
    "win32",
    path.win32,
    async (file) => {
      checked.push(file);
      return file === "C:\\Program Files\\Git\\cmd\\git.exe";
    },
  );

  expect(found).toBe("C:\\Program Files\\Git\\cmd\\git.exe");
  expect(checked).toEqual(["C:\\Program Files\\Git\\cmd\\git.exe"]);
});

test.each([
  ["a network share", "\\\\server\\share\\bin"],
  ["a network share with forward slashes", "//server/share/bin"],
  ["a network share in device form", "\\\\?\\UNC\\server\\share\\bin"],
  ["a device path", "\\\\.\\pipe\\x"],
  // A local drive in long-path form, refused on purpose as for the key
  // folder (#398): only the separator tells a device path from a drive path.
  ["a local drive in long-path form", "\\\\?\\C:\\Git\\cmd"],
  ["a quoted network share", '"\\\\server\\share\\Git\\cmd"'],
])(
  "on Windows, a PATH folder off any local drive is skipped: %s",
  async (_name, entry) => {
    const checked: string[] = [];
    const found = await findGitExecutable(
      { Path: `${entry};C:\\Program Files\\Git\\cmd` },
      "win32",
      path.win32,
      async (file) => {
        checked.push(file);
        return true;
      },
    );

    expect(found).toBe("C:\\Program Files\\Git\\cmd\\git.exe");
    expect(checked).toEqual(["C:\\Program Files\\Git\\cmd\\git.exe"]);
  },
);

test("on Windows, a Git only on a network share is not found", async () => {
  const checked: string[] = [];
  const found = await findGitExecutable(
    { Path: "\\\\server\\share\\Git\\cmd;//server/share/bin" },
    "win32",
    path.win32,
    async (file) => {
      checked.push(file);
      return true;
    },
  );

  expect(found).toBeUndefined();
  expect(checked).toEqual([]);
});

test("off Windows, a path that starts with two slashes is an absolute folder", async () => {
  const checked: string[] = [];
  const found = await findGitExecutable(
    { PATH: "//server/share:/usr/bin" },
    "linux",
    path.posix,
    async (file) => {
      checked.push(file);
      return true;
    },
  );

  // `path.posix.join` folds the leading slashes into one.
  expect(found).toBe("/server/share/git");
  expect(checked).toEqual(["/server/share/git"]);
});

test("without Git on the PATH, nothing is found", async () => {
  expect(
    await findGitExecutable(
      { PATH: "/usr/bin" },
      "linux",
      path.posix,
      async () => false,
    ),
  ).toBeUndefined();
  expect(
    await findGitExecutable({}, "linux", path.posix, async () => true),
  ).toBeUndefined();
});

test("only absolute PATH folders are passed on", () => {
  expect(gitPathEntries("/a::b:./c:/d", "linux")).toEqual(["/a", "/d"]);
  expect(gitPathEntries("", "darwin")).toEqual([]);
  expect(gitPathEntries("C:\\a;.;\\\\server\\share;d;C:e", "win32")).toEqual([
    "C:\\a",
  ]);
  const environment = buildGitEnvironment({ PATH: ".:bin" }, "linux");
  expect(environment["PATH"]).toBeUndefined();
});

const REFUSED_WINDOWS_FOLDERS = [
  ["a network share", "\\\\server\\share\\bin"],
  ["a network share with forward slashes", "//server/share/bin"],
  ["a network share in device form", "\\\\?\\UNC\\server\\share\\bin"],
  ["a device path", "\\\\.\\pipe\\x"],
  // A local drive in long-path form, refused on purpose as for the search
  // of Git (#428): only the separator tells a device path from a drive path.
  ["a local drive in long-path form", "\\\\?\\C:\\Tools\\bin"],
  ["a quoted network share", '"\\\\server\\share\\helpers"'],
] as const;

test.each(REFUSED_WINDOWS_FOLDERS)(
  "on Windows, the PATH given to Git leaves out a folder off any local drive: %s",
  (_name, entry) => {
    const source = {
      Path: `C:\\Program Files\\Git\\cmd;${entry};"C:\\Quoted Tools";D:\\tools`,
    };
    const expected = 'C:\\Program Files\\Git\\cmd;"C:\\Quoted Tools";D:\\tools';

    expect(buildGitEnvironment(source, "win32")["PATH"]).toBe(expected);
    expect(buildGitPushEnvironment(source, "win32")["PATH"]).toBe(expected);
  },
);

test("on Windows, the PATH given to Git keeps its local folders in their order and drops every other one", () => {
  const value = [
    "\\\\server\\share\\first",
    "D:\\second",
    ...REFUSED_WINDOWS_FOLDERS.map(([, entry]) => entry),
    '"C:\\Program Files\\third"',
    ".",
    "C:\\fourth",
    "//server/share/last",
  ].join(";");

  expect(gitPathEntries(value, "win32")).toEqual([
    "D:\\second",
    '"C:\\Program Files\\third"',
    "C:\\fourth",
  ]);
  // A PATH with no folder on a local drive is given as an empty PATH, never
  // left out: Node.js would put the parent's own PATH, shares included, back
  // into a child's environment that has none.
  for (const source of [
    { Path: "\\\\server\\share\\bin;//server/share/bin" },
    {},
  ]) {
    expect(buildGitEnvironment(source, "win32")["PATH"]).toBe("");
    expect(buildGitPushEnvironment(source, "win32")["PATH"]).toBe("");
  }
});

test("off Windows, the PATH given to Git keeps a folder that starts with two slashes", () => {
  for (const platform of ["linux", "darwin"] as const) {
    const source = { PATH: "/usr/bin://server/share/bin:/bin" };
    expect(buildGitEnvironment(source, platform)["PATH"]).toBe(
      "/usr/bin://server/share/bin:/bin",
    );
    expect(buildGitPushEnvironment(source, platform)["PATH"]).toBe(
      "/usr/bin://server/share/bin:/bin",
    );
  }
});

test("the version of Git is read from git version, also from vendor builds", () => {
  expect(parseGitVersion("git version 2.55.0\n")).toEqual([2, 55]);
  expect(parseGitVersion("git version 2.45.1.windows.1\n")).toEqual([2, 45]);
  expect(parseGitVersion("git version 2.39.5 (Apple Git-154)\n")).toEqual([
    2, 39,
  ]);
  expect(parseGitVersion("hub version 2.14.2")).toBeUndefined();
  expect(parseGitVersion("")).toBeUndefined();
  expect(isSupportedGitVersion([2, 15])).toBe(true);
  expect(isSupportedGitVersion([2, 55])).toBe(true);
  expect(isSupportedGitVersion([3, 0])).toBe(true);
  expect(isSupportedGitVersion([2, 14])).toBe(false);
  expect(isSupportedGitVersion([1, 99])).toBe(false);
  expect(isSupportedGitVersion(undefined)).toBe(false);
});

test("every command turns off the file system monitors and every transport by name", () => {
  const settings = GIT_GLOBAL_ARGS.filter(
    (arg, index) => GIT_GLOBAL_ARGS[index - 1] === "-c",
  );

  expect(GIT_GLOBAL_ARGS[0]).toBe("--no-pager");
  expect(GIT_GLOBAL_ARGS.length).toBe(1 + settings.length * 2);
  expect(settings).toEqual([
    "core.fsmonitor=",
    "core.useBuiltinFSMonitor=false",
    "protocol.allow=never",
    // A repository's protocol.<name>.allow=always would beat protocol.allow.
    ...["ssh", "git", "file", "http", "https", "ext"].map(
      (name) => `protocol.${name}.allow=never`,
    ),
  ]);
  expect(BLOCKED_PROTOCOLS).toEqual([
    "ssh",
    "git",
    "file",
    "http",
    "https",
    "ext",
  ]);
  expect(Object.isFrozen(GIT_GLOBAL_ARGS)).toBe(true);
});

test("a push allows the transports a person may use, with ext still refused, and nothing else differs", () => {
  const settings = GIT_PUSH_GLOBAL_ARGS.filter(
    (arg, index) => GIT_PUSH_GLOBAL_ARGS[index - 1] === "-c",
  );
  expect(GIT_PUSH_GLOBAL_ARGS[0]).toBe("--no-pager");
  expect(GIT_PUSH_GLOBAL_ARGS.length).toBe(1 + settings.length * 2);
  expect(settings).toEqual([
    "core.fsmonitor=",
    "core.useBuiltinFSMonitor=false",
    // An `ext::` URL names a command for Git to run, which would be
    // `terminal.execute` under another name.
    "protocol.allow=user",
    "protocol.ext.allow=never",
  ]);
  expect(Object.isFrozen(GIT_PUSH_GLOBAL_ARGS)).toBe(true);

  // The environment of a push is the environment of every other command
  // without `GIT_ALLOW_PROTOCOL`, which would override every protocol
  // setting of the configuration and allow nothing.
  const source = { PATH: "/usr/bin", HOME: "/home/one" };
  const read = buildGitEnvironment(source, "linux");
  const push = buildGitPushEnvironment(source, "linux");
  expect(read["GIT_ALLOW_PROTOCOL"]).toBe("");
  expect(Object.hasOwn(push, "GIT_ALLOW_PROTOCOL")).toBe(false);
  expect(push).toEqual(
    Object.fromEntries(
      Object.entries(read).filter(([name]) => name !== "GIT_ALLOW_PROTOCOL"),
    ),
  );
  // Git still never asks for a credential at a terminal.
  expect(push["GIT_TERMINAL_PROMPT"]).toBe("0");
  expect(Object.isFrozen(push)).toBe(true);
});

test("a runner runs the global options it was built with", async () => {
  const fake = fakeExecFile(() => [null, "", ""]);
  const runner = createGitRunner({
    execFile: fake.execFile,
    environment: ENVIRONMENT,
    globalArgs: GIT_PUSH_GLOBAL_ARGS,
    locateGit: () => Promise.resolve("/usr/bin/git"),
  });
  await runner.run("/repo", ["push"], LIMITS);
  expect(fake.commands()[0]?.args).toEqual([...GIT_PUSH_GLOBAL_ARGS, "push"]);
});

interface ExecCall {
  readonly file: string;
  readonly args: readonly string[];
  readonly options: GitExecOptions;
}

const isVersionCall = (args: readonly string[]) => args.at(-1) === "version";

/**
 * An execFile that records its calls, answers `git version` with `version`,
 * and every other command with `answer`.
 */
function fakeExecFile(
  answer: (
    call: ExecCall,
  ) => [ExecFileError | null, Buffer | string, Buffer | string],
  version: () => string = () => "git version 2.55.0\n",
) {
  const calls: ExecCall[] = [];
  const execFile: ExecFileFunction = (file, args, options, callback) => {
    const call = { file, args, options };
    calls.push(call);
    const [error, stdout, stderr] = isVersionCall(args)
      ? [null, Buffer.from(version()), Buffer.alloc(0)]
      : answer(call);
    queueMicrotask(() => callback(error, stdout, stderr));
  };
  return {
    execFile,
    calls,
    commands: () => calls.filter(({ args }) => !isVersionCall(args)),
    versionChecks: () => calls.filter(({ args }) => isVersionCall(args)).length,
  };
}

function execError(fields: Partial<ExecFileError>): ExecFileError {
  return Object.assign(new Error("failed"), fields);
}

/** What Node.js's execFile reports when its signal aborts. */
function abortError(): ExecFileError {
  return Object.assign(new Error("The operation was aborted"), {
    name: "AbortError",
    code: "ABORT_ERR",
  });
}

interface HeldVersionCheck {
  readonly options: GitExecOptions;
  /** Ends the check with `error`, or with `stdout` when `error` is null. */
  answer(error: ExecFileError | null, stdout?: string): void;
}

/**
 * An execFile whose `git version` runs until the test answers it, taken with
 * `nextVersionCheck`, or, like Node.js's, until the signal it was given
 * aborts. Every other command answers with `answer`.
 */
function heldVersionExecFile(
  answer: (
    call: ExecCall,
  ) => [ExecFileError | null, Buffer | string, Buffer | string] = () => [
    null,
    "",
    "",
  ],
) {
  const calls: ExecCall[] = [];
  const started: HeldVersionCheck[] = [];
  const takers: ((check: HeldVersionCheck) => void)[] = [];
  const execFile: ExecFileFunction = (file, args, options, callback) => {
    const call = { file, args, options };
    calls.push(call);
    if (!isVersionCall(args)) {
      const [error, stdout, stderr] = answer(call);
      queueMicrotask(() => callback(error, stdout, stderr));
      return;
    }
    let settled = false;
    const settle = (error: ExecFileError | null, stdout: string) => {
      if (settled) {
        return;
      }
      settled = true;
      options.signal?.removeEventListener("abort", onAbort);
      queueMicrotask(() => callback(error, stdout, ""));
    };
    const onAbort = () => settle(abortError(), "");
    options.signal?.addEventListener("abort", onAbort);
    const check: HeldVersionCheck = {
      options,
      answer: (error, stdout = "git version 2.55.0\n") => settle(error, stdout),
    };
    const taker = takers.shift();
    if (taker === undefined) {
      started.push(check);
    } else {
      taker(check);
    }
  };
  return {
    execFile,
    commands: () => calls.filter(({ args }) => !isVersionCall(args)),
    versionChecks: () => calls.filter(({ args }) => isVersionCall(args)).length,
    /** The next version check that has started, once it has. */
    nextVersionCheck: () =>
      new Promise<HeldVersionCheck>((resolve) => {
        const check = started.shift();
        if (check === undefined) {
          takers.push(resolve);
        } else {
          resolve(check);
        }
      }),
  };
}

const ENVIRONMENT = Object.freeze({
  PATH: "/usr/bin",
  GIT_OPTIONAL_LOCKS: "0",
});

test("the runner runs Git by its absolute path, without a shell, with the fixed options", async () => {
  const fake = fakeExecFile(() => [
    null,
    Buffer.from(`ok caf${String.fromCodePoint(0xe9)}\n`, "utf8"),
    Buffer.alloc(0),
  ]);
  const runner = createGitRunner({
    execFile: fake.execFile,
    environment: ENVIRONMENT,
    locateGit: async () => "/usr/bin/git",
  });
  const controller = new AbortController();

  const outcome = await runner.run(
    "/home/user/project",
    ["status", "--porcelain=v2"],
    LIMITS,
    controller.signal,
  );

  expect(outcome).toEqual({
    ok: true,
    stdout: `ok caf${String.fromCodePoint(0xe9)}\n`,
  });
  expect(fake.calls).toHaveLength(2);
  const [versionCall, call] = fake.calls;
  expect(versionCall?.file).toBe("/usr/bin/git");
  expect(versionCall?.args).toEqual([...GIT_GLOBAL_ARGS, "version"]);
  // The version is checked in Git's own folder, without the caller's signal.
  expect(versionCall?.options).toMatchObject({
    cwd: "/usr/bin",
    shell: false,
    env: ENVIRONMENT,
    signal: undefined,
  });
  expect(call?.file).toBe("/usr/bin/git");
  expect(call?.args).toEqual([
    "--no-pager",
    "-c",
    "core.fsmonitor=",
    "-c",
    "core.useBuiltinFSMonitor=false",
    "-c",
    "protocol.allow=never",
    "-c",
    "protocol.ssh.allow=never",
    "-c",
    "protocol.git.allow=never",
    "-c",
    "protocol.file.allow=never",
    "-c",
    "protocol.http.allow=never",
    "-c",
    "protocol.https.allow=never",
    "-c",
    "protocol.ext.allow=never",
    "status",
    "--porcelain=v2",
  ]);
  expect(call?.args.slice(0, GIT_GLOBAL_ARGS.length)).toEqual([
    ...GIT_GLOBAL_ARGS,
  ]);
  expect(call?.options).toEqual({
    cwd: "/home/user/project",
    env: ENVIRONMENT,
    encoding: "buffer",
    shell: false,
    windowsHide: true,
    timeout: 1234,
    maxBuffer: 5678,
    killSignal: "SIGKILL",
    signal: controller.signal,
  });
});

test("the runner reports a missing Git without starting a process, and looks again next time", async () => {
  const fake = fakeExecFile(() => [null, "", ""]);
  let lookups = 0;
  let installed = false;
  const runner = createGitRunner({
    execFile: fake.execFile,
    environment: ENVIRONMENT,
    locateGit: async () => {
      lookups += 1;
      return installed ? "/usr/bin/git" : undefined;
    },
  });

  expect(await runner.run("/repo", ["status"], LIMITS)).toEqual({
    ok: false,
    failure: "git-missing",
    exitCode: null,
    stdout: "",
    stderr: "",
  });
  expect(fake.calls).toEqual([]);
  installed = true;
  expect((await runner.run("/repo", ["status"], LIMITS)).ok).toBe(true);
  expect((await runner.run("/repo", ["status"], LIMITS)).ok).toBe(true);
  expect(lookups).toBe(2);
  // The version is checked once for the Git that was found.
  expect(fake.versionChecks()).toBe(1);
});

test("a Git older than 2.15, or of unknown version, runs no command, and is checked again next time", async () => {
  let version = "git version 2.14.6\n";
  const fake = fakeExecFile(
    () => [null, "", ""],
    () => version,
  );
  const runner = createGitRunner({
    execFile: fake.execFile,
    environment: ENVIRONMENT,
    locateGit: async () => "/usr/bin/git",
  });

  expect(await runner.run("/repo", ["status"], LIMITS)).toEqual({
    ok: false,
    failure: "git-unsupported",
    exitCode: null,
    stdout: "",
    stderr: "",
  });
  version = "not git\n";
  expect(await runner.run("/repo", ["status"], LIMITS)).toMatchObject({
    ok: false,
    failure: "git-unsupported",
  });
  expect(fake.commands()).toEqual([]);

  version = "git version 2.15.0\n";
  expect((await runner.run("/repo", ["status"], LIMITS)).ok).toBe(true);
  expect(fake.commands()).toHaveLength(1);
  expect(fake.versionChecks()).toBe(3);
});

test("the runner classifies exit codes, timeouts, the output limit, aborts, and spawn errors", async () => {
  const cases: [ExecFileError, string, number | null][] = [
    [execError({ code: 128 }), "exit", 128],
    [execError({ code: 1 }), "exit", 1],
    [
      execError({ code: null, killed: true, signal: "SIGKILL" }),
      "timeout",
      null,
    ],
    [
      execError({ code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", killed: true }),
      "too-large",
      null,
    ],
    [
      Object.assign(new Error("aborted"), {
        name: "AbortError",
        code: "ABORT_ERR",
      }),
      "aborted",
      null,
    ],
    [execError({ code: "ENOENT" }), "git-missing", null],
    [execError({ code: "EACCES" }), "spawn", null],
  ];
  for (const [error, failure, exitCode] of cases) {
    const fake = fakeExecFile(() => [
      error,
      Buffer.alloc(0),
      Buffer.from("fatal: not a git repository", "utf8"),
    ]);
    const runner = createGitRunner({
      execFile: fake.execFile,
      environment: ENVIRONMENT,
      locateGit: async () => "/usr/bin/git",
    });

    expect(await runner.run("/repo", ["rev-parse"], LIMITS)).toEqual({
      ok: false,
      failure,
      exitCode,
      stdout: "",
      stderr: "fatal: not a git repository",
    });
  }
});

test("a command that exits non-zero keeps what it wrote on standard output", async () => {
  // `git push --porcelain` writes the flag of every ref it tried, a rejected
  // one included, and only then exits non-zero, so the Git tools read a
  // rejection from that flag instead of from Git's advice hints, which the
  // repository's configuration can turn off.
  const fake = fakeExecFile(() => [
    execError({ code: 1 }),
    Buffer.from(
      "To remote\n!\trefs/heads/main:refs/heads/main\t[rejected]\nDone\n",
      "utf8",
    ),
    Buffer.from("error: failed to push some refs\n", "utf8"),
  ]);
  const runner = createGitRunner({
    execFile: fake.execFile,
    environment: ENVIRONMENT,
    locateGit: async () => "/usr/bin/git",
  });

  expect(await runner.run("/repo", ["push"], LIMITS)).toEqual({
    ok: false,
    failure: "exit",
    exitCode: 1,
    stdout: "To remote\n!\trefs/heads/main:refs/heads/main\t[rejected]\nDone\n",
    stderr: "error: failed to push some refs\n",
  });
});

test("an aborted signal starts no process, and a throwing execFile is a spawn failure", async () => {
  const fake = fakeExecFile(() => [null, "", ""]);
  const runner = createGitRunner({
    execFile: fake.execFile,
    environment: ENVIRONMENT,
    locateGit: async () => "/usr/bin/git",
  });
  const controller = new AbortController();
  controller.abort();

  expect(
    (await runner.run("/repo", ["status"], LIMITS, controller.signal)).ok,
  ).toBe(false);
  expect(fake.calls).toEqual([]);

  const throwing = createGitRunner({
    execFile: () => {
      throw new TypeError("invalid");
    },
    environment: ENVIRONMENT,
    locateGit: async () => "/usr/bin/git",
  });
  expect(await throwing.run("/repo", ["status"], LIMITS)).toMatchObject({
    ok: false,
    failure: "spawn",
  });
});

test("a caller that aborts during the shared version check gets aborted at once, and a caller waiting on the same check gets its command's outcome", async () => {
  const fake = heldVersionExecFile(() => [
    null,
    Buffer.from("clean\n"),
    Buffer.alloc(0),
  ]);
  const runner = createGitRunner({
    execFile: fake.execFile,
    environment: ENVIRONMENT,
    locateGit: async () => "/usr/bin/git",
  });
  const first = new AbortController();
  const second = new AbortController();

  const firstOutcome = runner.run(
    "/repo/one",
    ["status"],
    LIMITS,
    first.signal,
  );
  const secondOutcome = runner.run(
    "/repo/two",
    ["status"],
    LIMITS,
    second.signal,
  );
  const check = await fake.nextVersionCheck();
  first.abort();

  // Answered while the check still runs.
  expect(await firstOutcome).toEqual({
    ok: false,
    failure: "aborted",
    exitCode: null,
    stdout: "",
    stderr: "",
  });
  check.answer(null);
  expect(await secondOutcome).toEqual({ ok: true, stdout: "clean\n" });
  expect(fake.versionChecks()).toBe(1);
  expect(fake.commands().map(({ options }) => options.cwd)).toEqual([
    "/repo/two",
  ]);
});

test("a caller's abort does not stop the shared version check, which goes on for later callers and is kept", async () => {
  const fake = heldVersionExecFile();
  const runner = createGitRunner({
    execFile: fake.execFile,
    environment: ENVIRONMENT,
    locateGit: async () => "/usr/bin/git",
  });
  const caller = new AbortController();

  const aborted = runner.run("/repo", ["status"], LIMITS, caller.signal);
  const check = await fake.nextVersionCheck();
  expect(check.options.signal).toBeUndefined();
  caller.abort();
  expect(await aborted).toMatchObject({ ok: false, failure: "aborted" });

  // A caller that starts after the abort waits for the same check.
  const later = runner.run(
    "/repo",
    ["status"],
    LIMITS,
    new AbortController().signal,
  );
  check.answer(null);
  expect((await later).ok).toBe(true);
  expect((await runner.run("/repo", ["status"], LIMITS)).ok).toBe(true);
  expect(fake.versionChecks()).toBe(1);
  expect(fake.commands()).toHaveLength(2);
});

test("a caller whose folder is gone does not fail the shared version check for the others", async () => {
  // Node.js cannot start a process in a folder that does not exist, and
  // reports ENOENT, as for a missing executable.
  const calls: ExecCall[] = [];
  const runner = createGitRunner({
    execFile: (file, args, options, callback) => {
      calls.push({ file, args, options });
      const [error, stdout]: [ExecFileError | null, string] =
        options.cwd === "/gone"
          ? [execError({ code: "ENOENT" }), ""]
          : [null, isVersionCall(args) ? "git version 2.55.0\n" : "clean\n"];
      queueMicrotask(() => callback(error, stdout, ""));
    },
    environment: ENVIRONMENT,
    locateGit: async () => "/usr/bin/git",
  });

  const [gone, present] = await Promise.all([
    runner.run("/gone", ["status"], LIMITS),
    runner.run("/repo", ["status"], LIMITS),
  ]);

  expect(gone.ok).toBe(false);
  expect(present).toEqual({ ok: true, stdout: "clean\n" });
  expect(calls.map(({ args, options }) => [args.at(-1), options.cwd])).toEqual([
    ["version", "/usr/bin"],
    ["status", "/gone"],
    ["status", "/repo"],
  ]);
});

test("a caller's abort listener is removed once the version check has settled or the caller has aborted", async () => {
  const fake = heldVersionExecFile();
  const runner = createGitRunner({
    execFile: fake.execFile,
    environment: ENVIRONMENT,
    locateGit: async () => "/usr/bin/git",
  });
  const waiting = new AbortController();
  const leaving = new AbortController();

  const waited = runner.run("/repo", ["status"], LIMITS, waiting.signal);
  const left = runner.run("/repo", ["status"], LIMITS, leaving.signal);
  const check = await fake.nextVersionCheck();
  expect(getEventListeners(waiting.signal, "abort")).toHaveLength(1);
  expect(getEventListeners(leaving.signal, "abort")).toHaveLength(1);
  leaving.abort();
  expect((await left).ok).toBe(false);
  expect(getEventListeners(leaving.signal, "abort")).toHaveLength(0);
  check.answer(null);
  expect((await waited).ok).toBe(true);
  expect(getEventListeners(waiting.signal, "abort")).toHaveLength(0);

  // A run's signal goes with each of its commands; none leaves a listener.
  for (let index = 0; index < 20; index += 1) {
    expect(
      (await runner.run("/repo", ["status"], LIMITS, waiting.signal)).ok,
    ).toBe(true);
  }
  expect(getEventListeners(waiting.signal, "abort")).toHaveLength(0);
});

test("a version check that fails is run again by the next command, also when a caller aborted while it ran", async () => {
  const fake = heldVersionExecFile(() => [null, "clean\n", ""]);
  const runner = createGitRunner({
    execFile: fake.execFile,
    environment: ENVIRONMENT,
    locateGit: async () => "/usr/bin/git",
  });
  const first = new AbortController();

  const aborted = runner.run("/repo", ["status"], LIMITS, first.signal);
  const waiting = runner.run("/repo", ["status"], LIMITS);
  const failing = await fake.nextVersionCheck();
  first.abort();
  expect(await aborted).toMatchObject({ ok: false, failure: "aborted" });
  failing.answer(execError({ code: null, killed: true, signal: "SIGKILL" }));
  expect(await waiting).toMatchObject({ ok: false, failure: "timeout" });
  expect(fake.commands()).toEqual([]);

  const next = runner.run("/repo", ["status"], LIMITS);
  (await fake.nextVersionCheck()).answer(null);
  expect(await next).toEqual({ ok: true, stdout: "clean\n" });
  expect(fake.versionChecks()).toBe(2);
  expect(fake.commands()).toHaveLength(1);
});
