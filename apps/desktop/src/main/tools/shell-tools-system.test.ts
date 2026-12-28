// The shell tool with real processes, in a small temporary folder that each
// test removes. The commands are written so that they run in `cmd.exe` and
// in `sh` alike: `echo`, `exit`, and this process's own Node.js, which runs
// the two small scripts that the process-tree test needs. The fake runner of
// `shell-tools.test.ts` covers the bounds and the failures that no real
// process can be made to show reliably.
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import type { FileIdentity } from "../repository-links/identity.ts";
import {
  createSystemShellRunner,
  SHELL_EXIT_DRAIN_MS,
  type ShellLimits,
} from "../shell-process.ts";
import { createSystemReadToolFileSystem } from "./read-tools.ts";
import { SHELL_FOLDER_PLACEHOLDER } from "./shell-answer.ts";
import { createShellTools, SHELL_TOOL_NAMES } from "./shell-tools.ts";
import type { Tool, ToolRunOutcome } from "./tool-dispatcher.ts";

// These tests start real processes, so one of them takes a hundred times
// what a test of the fake runner takes, and on a busy machine a single start
// can take seconds. Vitest's default of five seconds a test then reports a
// timeout where nothing is wrong, on these tests and on the ones beside
// them. The bounds below are generous enough that only a test that hangs
// reaches them; the second one is for the removal of the folders, which
// waits for processes that a test killed.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });

/**
 * The bounds of these tests: an output bound that is reached at once, and a
 * wall clock that no command here reaches. The clock runs from the start of
 * the process, so a short one would end a command that a loaded machine has
 * not even begun, and a test about something else would read `timeout`. The
 * tests of the wall clock itself use `withWallClock`.
 */
const LIMITS: ShellLimits = Object.freeze({
  timeoutMs: 60_000,
  maxBytes: 32,
});

/** The wall clocks that `withWallClock` tries, one after the other. */
const WALL_CLOCKS_MS = [2_000, 8_000, 30_000] as const;

/**
 * How long before the wall clock a command must have written for its output
 * to belong into the answer, on a machine that is late with everything.
 */
const WRITTEN_IN_TIME_MS = 1_000;

/** How long a test waits for a condition of the file system or a process. */
const WAIT_MS = 30_000;

const bases: string[] = [];

afterEach(async () => {
  // A process that the test killed can hold the folder for a moment longer
  // on Windows, where a removal then fails with `EBUSY`.
  await Promise.all(
    bases.splice(0).map((base) =>
      rm(base, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 200,
      }),
    ),
  );
});

/** A repository folder in a new temporary folder. */
async function layout() {
  const base = await realpath(
    await mkdtemp(path.join(tmpdir(), "mymandev-shell-tools-")),
  );
  bases.push(base);
  const repo = path.join(base, "repo");
  await mkdir(repo);
  return { base, repo };
}

/** The identity of a folder, as a repository link records it. */
async function identityOf(folder: string): Promise<FileIdentity> {
  const stats = await lstat(folder, { bigint: true });
  return { dev: stats.dev.toString(), ino: stats.ino.toString() };
}

function toolOf(limits: ShellLimits = LIMITS): Tool {
  const tools = createShellTools({
    runner: createSystemShellRunner(),
    files: createSystemReadToolFileSystem(),
    limits,
  });
  const tool = tools[0] as Tool;
  expect(tool.name).toBe(SHELL_TOOL_NAMES.runCommand);
  return tool;
}

async function runCommand(
  tool: Tool,
  folder: string,
  command: string,
  signal: AbortSignal = new AbortController().signal,
  identity?: FileIdentity,
): Promise<ToolRunOutcome> {
  const parsed = tool.parse({ command });
  if (!parsed.ok) {
    throw new Error("invalid input");
  }
  return parsed.run({
    folder,
    folderIdentity: identity ?? (await identityOf(folder)),
    signal,
  });
}

/** The result of a call that ran, for a shorter assertion. */
function resultOf(outcome: ToolRunOutcome) {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome.result as {
    exitCode: number | null;
    stdout: string;
    stderr: string;
    truncated: boolean;
    result: string;
  };
}

/** Waits until `ready` answers true, or fails after `WAIT_MS`. */
async function until(
  what: string,
  ready: () => Promise<boolean> | boolean,
): Promise<void> {
  const end = Date.now() + WAIT_MS;
  for (;;) {
    if (await ready()) {
      return;
    }
    if (Date.now() > end) {
      throw new Error(`Timed out waiting for ${what}.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * Runs `attempt` with a short wall clock, and again with a longer one while
 * nothing of the command was seen when the clock ended it, which `attempt`
 * answers with false. So the test is quick where a process starts quickly
 * and still holds where one takes seconds. Something has to be seen within
 * the last clock.
 */
async function withWallClock(
  attempt: (timeoutMs: number) => Promise<boolean>,
): Promise<void> {
  for (const timeoutMs of WALL_CLOCKS_MS) {
    if (await attempt(timeoutMs)) {
      return;
    }
  }
  throw new Error("Nothing of the command was seen within any wall clock.");
}

/**
 * Waits until no process of a killed command has `repo` as its working
 * folder any more, which Windows shows by letting the folder be removed. A
 * process that the kill missed fails the test here, by this name.
 */
async function letGo(repo: string): Promise<void> {
  await until("the killed command to let go of its folder", () =>
    rm(repo, { recursive: true, force: true }).then(
      () => true,
      () => false,
    ),
  );
}

/** Whether a process of this ID is still alive. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // A process that is gone is `ESRCH`; one that this user may not signal
    // is `EPERM`, and is alive.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** This process's Node.js, quoted for both interpreters. */
const NODE = `"${process.execPath}"`;

test("runs a command in the repository's folder and answers its output, its error output, and its exit code", async () => {
  const { repo } = await layout();
  const tool = toolOf();
  const hello = resultOf(await runCommand(tool, repo, "echo hello"));
  expect(hello.stdout.trim()).toBe("hello");
  expect(hello.stderr).toBe("");
  expect(hello.exitCode).toBe(0);
  expect(hello.result).toBe("exited");
  expect(hello.truncated).toBe(false);

  const wrote = resultOf(await runCommand(tool, repo, "echo oops 1>&2"));
  expect(wrote.stderr.trim()).toBe("oops");
  expect(wrote.stdout).toBe("");
  expect(wrote.exitCode).toBe(0);

  const failed = resultOf(await runCommand(tool, repo, "exit 3"));
  expect(failed.exitCode).toBe(3);
  expect(failed.result).toBe("exited");

  // The command runs in the repository's folder: a file it creates is there.
  expect(
    resultOf(await runCommand(tool, repo, "echo made > made.txt")).exitCode,
  ) //
    .toBe(0);
  expect((await lstat(path.join(repo, "made.txt"))).isFile()).toBe(true);

  // A command the system does not know is an answer, not a refusal: the
  // interpreter ran and said so. Its own text is longer than the output
  // bound of these tests, so this one call gets room for it.
  const unknown = resultOf(
    await runCommand(
      toolOf({ timeoutMs: LIMITS.timeoutMs, maxBytes: 4_096 }),
      repo,
      "mymandev-no-such-command",
    ),
  );
  expect(unknown.exitCode).not.toBe(0);
  expect(unknown.result).toBe("exited");
});

test("a command of several lines is a script where the interpreter takes one, and is refused on Windows", async () => {
  const { repo } = await layout();
  const tool = toolOf();
  const script = "echo one\necho two";
  if (process.platform === "win32") {
    // `cmd.exe` would run the first line and drop the rest, so such a
    // command does not even parse there.
    expect(tool.parse({ command: script }).ok).toBe(false);
    return;
  }
  const answer = resultOf(await runCommand(tool, repo, script));
  expect(answer.stdout.trim().split("\n")).toEqual(["one", "two"]);
});

test("the output bound cuts the output, kills the command, and says so", async () => {
  const { repo } = await layout();
  const answer = resultOf(
    await runCommand(
      toolOf(),
      repo,
      `${NODE} -e "setInterval(() => process.stdout.write('012345678\\n'), 1)"`,
    ),
  );
  expect(answer.result).toBe("output_limit");
  expect(answer.truncated).toBe(true);
  expect(answer.exitCode).toBe(null);
  // Each line is ten bytes, so the bound of 32 bytes cut the fourth line
  // after its first two. The tool drops that unfinished line, which could
  // have ended with the start of the folder, and answers the three whole
  // lines before it.
  expect(answer.stdout).toBe("012345678\n".repeat(3));
});

test("the wall clock kills the command and answers what it wrote until then", async () => {
  await withWallClock(async (timeoutMs) => {
    const { repo } = await layout();
    // The command notes when it had written, once the system has the text.
    const wroteFile = path.join(repo, "wrote.txt");
    await writeFile(
      path.join(repo, "waiting.mjs"),
      [
        'import { writeFileSync } from "node:fs";',
        // A whole line: the tool drops the unfinished last line of a command
        // that the wall clock ended.
        'process.stdout.write("waiting\\n", () => {',
        `  writeFileSync(${JSON.stringify(wroteFile)}, String(Date.now()));`,
        "});",
        "setInterval(() => {}, 1000);",
        "",
      ].join("\n"),
    );
    const clockEnds = Date.now() + timeoutMs;
    const answer = resultOf(
      await runCommand(
        toolOf({ timeoutMs, maxBytes: LIMITS.maxBytes }),
        repo,
        `${NODE} waiting.mjs`,
      ),
    );
    // The clock ends the command, whether it had written something or not.
    expect(answer.result).toBe("timeout");
    expect(answer.exitCode).toBe(null);
    expect(answer.truncated).toBe(false);
    if (answer.stdout !== "") {
      expect(answer.stdout).toBe("waiting\n");
      return true;
    }
    // An answer without the text is right only for a command that was late.
    // One that was killed before it noted the time, 0 here, was late too.
    const wrote = await readFile(wroteFile, "utf8").then(Number, () => 0);
    if (wrote > 0) {
      expect(wrote).toBeGreaterThan(clockEnds - WRITTEN_IN_TIME_MS);
    }
    await letGo(repo);
    return false;
  });
});

/**
 * Two scripts in the repository: `tree.mjs` starts `child.mjs` and stays
 * alive, and `child.mjs` writes its own process ID and stays alive as well.
 * The child is an ordinary child of the first script, as a command that
 * starts a build is, so a kill of the direct child alone would leave it
 * running.
 */
async function processTree(repo: string): Promise<string> {
  const pidFile = path.join(repo, "child.pid");
  await writeFile(
    path.join(repo, "child.mjs"),
    [
      'import { writeFileSync } from "node:fs";',
      `writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
      "setInterval(() => {}, 1000);",
      "",
    ].join("\n"),
  );
  await writeFile(
    path.join(repo, "tree.mjs"),
    [
      'import { spawn } from "node:child_process";',
      'spawn(process.execPath, ["child.mjs"], { stdio: "ignore" });',
      "setInterval(() => {}, 1000);",
      "",
    ].join("\n"),
  );
  return pidFile;
}

/** The process ID that the child wrote to `pidFile`, or 0 without one yet. */
async function writtenPid(pidFile: string): Promise<number> {
  try {
    const pid = Number((await readFile(pidFile, "utf8")).trim());
    return Number.isInteger(pid) && pid > 0 ? pid : 0;
  } catch {
    return 0;
  }
}

/** The process ID in `pidFile`, once it is there. */
async function startedChild(pidFile: string): Promise<number> {
  let pid = 0;
  await until("the command's own child to start", async () => {
    pid = await writtenPid(pidFile);
    return pid > 0 && alive(pid);
  });
  return pid;
}

test("an abort kills the whole process tree, not the command's own process alone", async () => {
  const { repo } = await layout();
  const pidFile = await processTree(repo);
  const controller = new AbortController();
  const running = runCommand(
    toolOf({ timeoutMs: 60_000, maxBytes: 1024 }),
    repo,
    `${NODE} tree.mjs`,
    controller.signal,
  );
  const child = await startedChild(pidFile);
  controller.abort();
  expect(await running).toEqual({ ok: false, code: "aborted" });
  // The grandchild dies with the command, on every platform. The kill of a
  // tree is not synchronous, so the test waits for it.
  await until("the command's own child to die", () => !alive(child));
});

test("stopping local execution kills every running command, with its whole tree", async () => {
  const { repo } = await layout();
  const pidFile = await processTree(repo);
  const runner = createSystemShellRunner();
  const tools = createShellTools({
    runner,
    files: createSystemReadToolFileSystem(),
    limits: { timeoutMs: 60_000, maxBytes: 1024 },
  });
  const tool = tools[0] as Tool;
  const running = runCommand(tool, repo, `${NODE} tree.mjs`);
  const child = await startedChild(pidFile);
  // What the account service calls when the API revokes this device.
  runner.stopAll();
  expect(await running).toEqual({ ok: false, code: "aborted" });
  await until("the command's own child to die", () => !alive(child));
});

test("the wall clock kills the whole process tree as well", async () => {
  await withWallClock(async (timeoutMs) => {
    // A folder of its own for each clock, so that no process of an earlier
    // one can write the process ID that this one reads.
    const { repo } = await layout();
    const pidFile = await processTree(repo);
    const answer = resultOf(
      await runCommand(
        toolOf({ timeoutMs, maxBytes: 1024 }),
        repo,
        `${NODE} tree.mjs`,
      ),
    );
    expect(answer.result).toBe("timeout");
    // The child writes its ID itself, so it was alive when it did.
    const child = await writtenPid(pidFile);
    if (child === 0) {
      await letGo(repo);
      return false;
    }
    await until("the command's own child to die", () => !alive(child));
    return true;
  });
});

test("a command that prints the repository's folder answers the placeholder, in the real path and in the short name Windows keeps for it", async () => {
  const { base, repo } = await layout();
  const tool = toolOf({ timeoutMs: LIMITS.timeoutMs, maxBytes: 4_096 });
  // `cd` with no argument prints the working folder on Windows, `pwd` does
  // elsewhere: the real path of the repository's folder, which is where the
  // command runs.
  const printed = resultOf(
    await runCommand(tool, repo, process.platform === "win32" ? "cd" : "pwd"),
  );
  expect(printed.stdout.trim()).toBe(SHELL_FOLDER_PLACEHOLDER);
  expect(printed.stdout).not.toContain(path.basename(base));

  if (process.platform !== "win32") {
    return;
  }
  // The 8.3 short name of the same folder, which `realpath` never answers
  // and which a command can ask for in one line. Where a volume generates no
  // short names this prints the long path, which is replaced as well, so the
  // test holds either way.
  const short = resultOf(
    await runCommand(tool, repo, 'for %I in (".") do @echo %~sfI'),
  );
  expect(short.stdout.trim()).toBe(SHELL_FOLDER_PLACEHOLDER);
  expect(short.stdout).not.toContain(path.basename(base).slice(0, 6));
});

test("on Windows, a command that prints the short name of a folder whose names hold characters of U+007F and above answers the placeholder", async (context) => {
  if (process.platform !== "win32") {
    context.skip("only Windows gives a folder a short (8.3) name");
  }
  const { base } = await layout();
  // The folder of the bug search's probe: NTFS drops these letters from a
  // short name (`DEIRME~1`, `ALMAKL~1`), and `ğışöçü` keeps none of its
  // own, so its short name is four hexadecimal digits and a number. It
  // drops DEL as well (`ABCDEF~1`).
  const folders = [
    path.join(base, "Değirmen", "Çalışma Klasörü", "my repository"),
    path.join(base, "ğışöçü"),
    path.join(base, "a\u007fbcdefghij"),
  ];
  const tool = toolOf({ timeoutMs: LIMITS.timeoutMs, maxBytes: 4_096 });
  for (const folder of folders) {
    await mkdir(folder, { recursive: true });
    const printed = resultOf(
      await runCommand(tool, folder, 'for %I in (".") do @echo %~sfI'),
    ).stdout.trim();
    // Where the volume generates no short names, `cmd.exe` prints the long
    // name in its own code page instead, which this test is not about.
    if (
      printed !== SHELL_FOLDER_PLACEHOLDER &&
      !path.win32.basename(printed).includes("~")
    ) {
      context.skip("8.3 short names are turned off on this volume");
    }
    expect(printed, folder).toBe(SHELL_FOLDER_PLACEHOLDER);
  }
});

test("on Windows, a command that prints the long path of a folder whose names hold characters of U+0080 and above answers the placeholder, in whichever code page it wrote the path", async (context) => {
  if (process.platform !== "win32") {
    context.skip("the console's code page is a Windows one");
  }
  const { base } = await layout();
  // `cd` writes the path in the console's code page, which holds some of
  // these letters as bytes that UTF-8 reads as U+FFFD and writes others as
  // `?` or as the plain letter of their best fit: the answer is the
  // placeholder in each case, and in UTF-8 as well.
  const folders = [
    path.join(base, "Değirmen", "Çalışma Klasörü", "my repository"),
    path.join(base, "ğışöçü"),
  ];
  const tool = toolOf({ timeoutMs: LIMITS.timeoutMs, maxBytes: 4_096 });
  for (const folder of folders) {
    await mkdir(folder, { recursive: true });
    const printed = resultOf(await runCommand(tool, folder, "cd")).stdout;
    expect(printed.trim(), folder).toBe(SHELL_FOLDER_PLACEHOLDER);
  }
});

test("a command that leaves a program behind is answered on its own exit, not held until the wall clock", async () => {
  const { repo } = await layout();
  const pidFile = await processTree(repo);
  // The program the command starts inherits the same pipes, so they stay
  // open after the interpreter itself is gone and no close will ever come.
  const command =
    process.platform === "win32"
      ? `start /b "" ${NODE} child.mjs`
      : `${NODE} child.mjs &`;
  const started = Date.now();
  const answer = resultOf(
    await runCommand(
      toolOf({ timeoutMs: 60_000, maxBytes: 1_024 }),
      repo,
      command,
    ),
  );
  expect(answer.result).toBe("exited");
  expect(answer.exitCode).toBe(0);
  // Answered on the exit and its short drain, not after the wall clock and
  // the grace of the kill. `result` above already says which of the two
  // happened, so this bound is only the second witness and is kept well
  // clear of the drain, which a loaded machine can make late: what it must
  // rule out is the wall clock of 60 s. That the drain itself is short is
  // a matter of its value.
  expect(Date.now() - started).toBeLessThan(50_000);
  expect(SHELL_EXIT_DRAIN_MS).toBeLessThan(1_000);
  // The program it left behind outlives the command: on Windows `taskkill
  // /t` reaches only the links that are live, a documented limit of this
  // capability, so the test kills it itself.
  const child = await startedChild(pidFile);
  try {
    process.kill(child, "SIGKILL");
  } catch {
    // Already gone.
  }
  await until("the program left behind to die", () => !alive(child));
});

test("an unfinished line of a program left behind, which ends with the start of the folder, is dropped from the answer", async () => {
  const { repo } = await layout();
  const pidFile = path.join(repo, "child.pid");
  // The program writes a whole line and the start of the folder, says so,
  // and stays alive with the command's streams. It ends by itself after two
  // minutes, in case this test fails before it ends the program.
  await writeFile(
    path.join(repo, "child.mjs"),
    [
      'import { renameSync, writeFileSync, writeSync } from "node:fs";',
      `writeSync(1, "started\\n" + ${JSON.stringify(repo.slice(0, -2))});`,
      'writeFileSync("child.tmp", String(process.pid));',
      `renameSync("child.tmp", ${JSON.stringify(pidFile)});`,
      "setTimeout(() => {}, 120_000);",
      "",
    ].join("\n"),
  );
  // The command itself ends, with 0, once the program has written.
  await writeFile(
    path.join(repo, "wait.mjs"),
    [
      'import { existsSync } from "node:fs";',
      `const file = ${JSON.stringify(pidFile)};`,
      "const timer = setInterval(() => {",
      "  if (existsSync(file)) clearInterval(timer);",
      "}, 20);",
      "",
    ].join("\n"),
  );
  const command =
    process.platform === "win32"
      ? `start /b "" ${NODE} child.mjs & ${NODE} wait.mjs`
      : `${NODE} child.mjs & ${NODE} wait.mjs`;
  const answer = resultOf(
    await runCommand(
      toolOf({ timeoutMs: 60_000, maxBytes: 4_096 }),
      repo,
      command,
    ),
  );
  // The program outlives the command, so the test ends it, before it checks
  // the answer.
  const child = await startedChild(pidFile);
  try {
    process.kill(child, "SIGKILL");
  } catch {
    // Already gone.
  }
  await until("the program left behind to die", () => !alive(child));
  expect(answer).toEqual({
    exitCode: 0,
    stdout: "started\n",
    stderr: "",
    truncated: true,
    result: "exited",
  });
});

test("a folder that is not the one the link recorded starts no command", async () => {
  const { repo } = await layout();
  const answer = await runCommand(
    toolOf(),
    repo,
    "echo started > started.txt",
    new AbortController().signal,
    // The identity of another folder: the repository's folder was swapped.
    { dev: "1", ino: "1" },
  );
  expect(answer).toEqual({
    ok: false,
    code: "path_refused",
    reason: "changed",
  });
  await expect(lstat(path.join(repo, "started.txt"))).rejects.toThrow();
});
