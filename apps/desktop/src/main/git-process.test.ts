import path from "node:path";
import { expect, test, vi } from "vitest";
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

test("every command turns off the file system monitors and every transport by name, and takes no variable away from what Git starts", () => {
  const settings = GIT_GLOBAL_ARGS.filter(
    (arg, index) => GIT_GLOBAL_ARGS[index - 1] === "-c",
  );

  expect(GIT_GLOBAL_ARGS[0]).toBe("--no-pager");
  expect(GIT_GLOBAL_ARGS.length).toBe(1 + settings.length * 2);
  expect(settings).toEqual([
    "core.fsmonitor=",
    "core.useBuiltinFSMonitor=false",
    "core.unsetEnvVars=",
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

test("a push allows the transports a person may use, with ext still refused, and leaves `core.unsetEnvVars` to the push tool's check", () => {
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
  // In Git's own folder: the answer is for every command.
  expect(versionCall?.options).toMatchObject({
    cwd: "/usr/bin",
    shell: false,
    env: ENVIRONMENT,
  });
  expect(call?.file).toBe("/usr/bin/git");
  expect(call?.args).toEqual([
    "--no-pager",
    "-c",
    "core.fsmonitor=",
    "-c",
    "core.useBuiltinFSMonitor=false",
    "-c",
    "core.unsetEnvVars=",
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

test("an answer keeps a byte order mark that a path begins with", async () => {
  const names = `${String.fromCodePoint(0xfeff)}conf/a\0b\0`;
  const fake = fakeExecFile(() => [
    null,
    Buffer.from(names, "utf8"),
    Buffer.alloc(0),
  ]);
  const runner = createGitRunner({
    execFile: fake.execFile,
    environment: ENVIRONMENT,
    locateGit: async () => "/usr/bin/git",
  });
  expect(await runner.run("/repo", ["ls-files", "-z"], LIMITS)).toEqual({
    ok: true,
    stdout: names,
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

test("a git version that fails is never the answer of the command that waited for it", async () => {
  // The first two are what the Git of macOS answers without its command line
  // tools, and before their license was accepted.
  const cases: [ExecFileError, string][] = [
    [execError({ code: 1 }), "git-unsupported"],
    [execError({ code: 69 }), "git-unsupported"],
    [execError({ code: "EACCES" }), "git-unsupported"],
    [execError({ code: "ENOENT" }), "git-unsupported"],
    [execError({ code: null, killed: true }), "timeout"],
  ];
  for (const [error, failure] of cases) {
    let broken = true;
    const commands: string[] = [];
    const runner = createGitRunner({
      execFile: (_file, args, _options, callback) => {
        if (args.at(-1) !== "version") {
          commands.push(String(args.at(-1)));
          callback(null, "out", "");
        } else if (broken) {
          callback(error, "", "a note about Git\n");
        } else {
          callback(null, "git version 2.55.0\n", "");
        }
      },
      environment: ENVIRONMENT,
      locateGit: async () => "/usr/bin/git",
    });

    expect(await runner.run("/repo", ["status"], LIMITS)).toEqual({
      ok: false,
      failure,
      exitCode: null,
      stdout: "",
      stderr: "",
    });
    expect(commands).toEqual([]);

    // A Git that works again is used from the next command on.
    broken = false;
    expect(await runner.run("/repo", ["status"], LIMITS)).toEqual({
      ok: true,
      stdout: "out",
    });
  }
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
    [execError({ code: "ENOENT" }), "spawn", null],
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

test("a start that finds no file is a missing Git only when Git is gone, because a folder that Git cannot start in gives the same error", async () => {
  let git: string | undefined = "/usr/bin/git";
  const fake = fakeExecFile(() => [execError({ code: "ENOENT" }), "", ""]);
  const runner = createGitRunner({
    execFile: fake.execFile,
    environment: ENVIRONMENT,
    locateGit: async () => git,
  });

  expect(await runner.run("/gone", ["status"], LIMITS)).toMatchObject({
    ok: false,
    failure: "spawn",
  });
  git = undefined;
  expect(await runner.run("/repo", ["status"], LIMITS)).toMatchObject({
    ok: false,
    failure: "git-missing",
  });
  expect(fake.commands()).toHaveLength(2);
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

test("an abort while Git is looked for ends that call alone: another one gets the same answer of git version and runs", async () => {
  const started: {
    readonly args: readonly string[];
    readonly cwd: string;
    readonly signal: unknown;
  }[] = [];
  let answerVersion: (() => void) | undefined;
  const runner = createGitRunner({
    environment: {},
    locateGit: async () => "/usr/bin/git",
    execFile: (_file, args, options, callback) => {
      started.push({
        args: args.slice(GIT_GLOBAL_ARGS.length),
        cwd: options.cwd,
        signal: options.signal,
      });
      if (args.at(-1) !== "version") {
        callback(null, Buffer.from("out"), Buffer.from(""));
        return;
      }
      answerVersion = () =>
        callback(null, Buffer.from("git version 2.45.1\n"), Buffer.from(""));
      // As the real `execFile` does with the signal that it is given.
      options.signal?.addEventListener("abort", () =>
        callback(
          Object.assign(new Error("aborted"), { name: "AbortError" }),
          Buffer.from(""),
          Buffer.from(""),
        ),
      );
    },
  });
  const limits = { timeoutMs: 1_000, maxBytes: 1_000 };
  const first = new AbortController();
  const second = new AbortController();
  const aborted = runner.run("/a", ["status"], limits, first.signal);
  const other = runner.run("/b", ["ls-files"], limits, second.signal);
  await vi.waitFor(() => expect(answerVersion).toBeDefined());

  // The aborted call answers at once, while `git version` still runs.
  first.abort();
  expect(await aborted).toMatchObject({ ok: false, failure: "aborted" });
  answerVersion?.();
  expect(await other).toEqual({ ok: true, stdout: "out" });
  // One `git version` for both, with the folder and the signal of neither,
  // and no command of the aborted call.
  expect(started).toEqual([
    { args: ["version"], cwd: "/usr/bin", signal: undefined },
    { args: ["ls-files"], cwd: "/b", signal: second.signal },
  ]);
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
    execFile: (_file, args, _options, callback) => {
      if (args.at(-1) === "version") {
        callback(null, "git version 2.55.0\n", "");
        return;
      }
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
