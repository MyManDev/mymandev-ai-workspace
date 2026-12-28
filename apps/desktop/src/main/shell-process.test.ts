// The shell runner with a spawn that answers a script, so that every bound,
// every kill, and every failure of a start is covered without a real
// process. `tools/shell-tools-system.test.ts` runs real commands, including
// the kill of a whole process tree, on each platform.
import { expect, test } from "vitest";
import {
  createShellRunner,
  createSystemKillProcessTree,
  endOfRunningKills,
  SHELL_COMMAND_ENDS,
  SHELL_EXIT_DRAIN_MS,
  SHELL_KILL_GRACE_MS,
  shellProgram,
  type ShellChild,
  type ShellLimits,
  type ShellOutcome,
  type ShellSpawnOptions,
} from "./shell-process.ts";

const LIMITS: ShellLimits = Object.freeze({ timeoutMs: 1_000, maxBytes: 16 });
const ENVIRONMENT = Object.freeze({
  PATH: "/usr/bin",
  SYSTEMROOT: "D:\\Windows",
  TOKEN: "kept",
});

interface SpawnCall {
  readonly file: string;
  readonly args: readonly string[];
  readonly options: ShellSpawnOptions;
}

interface Timer {
  readonly callback: () => void;
  readonly delayMs: number;
  cancelled: boolean;
}

/**
 * A process that the test drives: its streams, its close, and its error.
 * `null` is a process that never started, which has no process ID.
 */
function childDouble(pid: number | null = 4242) {
  const stdout: ((chunk: Buffer) => void)[] = [];
  const stderr: ((chunk: Buffer) => void)[] = [];
  const errors: ((error: NodeJS.ErrnoException) => void)[] = [];
  const exits: ((exitCode: number | null) => void)[] = [];
  const closes: ((exitCode: number | null) => void)[] = [];
  const child: ShellChild = {
    pid: pid ?? undefined,
    onStdout: (listener) => stdout.push(listener),
    onStderr: (listener) => stderr.push(listener),
    onError: (listener) => errors.push(listener),
    onExit: (listener) => exits.push(listener),
    onClose: (listener) => closes.push(listener),
  };
  return {
    child,
    writeOut: (text: string) => {
      for (const listener of stdout) {
        listener(Buffer.from(text, "utf8"));
      }
    },
    writeErr: (text: string) => {
      for (const listener of stderr) {
        listener(Buffer.from(text, "utf8"));
      }
    },
    /** The process itself ended; its streams may still be open. */
    exit: (exitCode: number | null) => {
      for (const listener of exits) {
        listener(exitCode);
      }
    },
    close: (exitCode: number | null) => {
      for (const listener of closes) {
        listener(exitCode);
      }
    },
    fail: (code: string) => {
      const error: NodeJS.ErrnoException = new Error("start failed");
      error.code = code;
      for (const listener of errors) {
        listener(error);
      }
    },
  };
}

/**
 * A runner whose spawn answers the children of `children` in order, with the
 * timers and the kills in the test's hands. Without a child, the spawn
 * throws, as Node.js's does for arguments it refuses.
 */
function setup(
  children: readonly ReturnType<typeof childDouble>[],
  platform: NodeJS.Platform = "linux",
  fileExists: (file: string) => boolean = () => true,
) {
  const calls: SpawnCall[] = [];
  const killed: number[] = [];
  const timers: Timer[] = [];
  let started = 0;
  const runner = createShellRunner({
    spawn: (file, args, options) => {
      calls.push({ file, args: [...args], options });
      const child = children[started];
      started += 1;
      if (child === undefined) {
        throw new Error("no child");
      }
      return child.child;
    },
    killTree: (pid) => killed.push(pid),
    environment: ENVIRONMENT,
    platform,
    fileExists,
    scheduleTimer: (callback, delayMs) => {
      const timer: Timer = { callback, delayMs, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  });
  return {
    runner,
    calls,
    killed,
    timers,
    /** Fires the one live timer of `delayMs`. */
    fire(delayMs: number) {
      const live = timers.filter(
        (timer) => timer.delayMs === delayMs && !timer.cancelled,
      );
      expect(live).toHaveLength(1);
      live[0]?.callback();
    },
  };
}

test("the ends of a command are a closed list", () => {
  expect(SHELL_COMMAND_ENDS).toEqual(["exited", "timeout", "output_limit"]);
  expect(Object.isFrozen(SHELL_COMMAND_ENDS)).toBe(true);
});

test("the interpreter is the system's own, by its absolute path, and never one that a variable names", () => {
  // Windows: cmd.exe of the system folder, the command as one verbatim
  // command line in quotes, with no AutoRun command of the registry.
  expect(shellProgram("win32", ENVIRONMENT, "echo hi")).toEqual({
    file: "D:\\Windows\\System32\\cmd.exe",
    args: ["/d", "/s", "/c", '"echo hi"'],
    verbatim: true,
  });
  // `WINDIR` where `SYSTEMROOT` says nothing, and the usual folder where
  // neither does. A relative value names no system folder.
  expect(shellProgram("win32", { WINDIR: "E:\\Win" }, "x").file).toBe(
    "E:\\Win\\System32\\cmd.exe",
  );
  expect(shellProgram("win32", {}, "x").file).toBe(
    "C:\\Windows\\System32\\cmd.exe",
  );
  expect(shellProgram("win32", { SYSTEMROOT: "windows" }, "x").file).toBe(
    "C:\\Windows\\System32\\cmd.exe",
  );
  // A system root that is not the full path of a folder on a local drive
  // names no system folder either: `\evil` and `C:` follow the current drive
  // or folder, and a network root would fetch the interpreter from a share,
  // so a program off this machine would run the agent's text.
  for (const root of [
    "\\evil",
    "/evil",
    "C:",
    "\\\\server\\share",
    "\\\\server\\share\\windows",
    "\\\\?\\UNC\\server\\share",
  ]) {
    expect(shellProgram("win32", { SYSTEMROOT: root }, "x").file).toBe(
      "C:\\Windows\\System32\\cmd.exe",
    );
    expect(shellProgram("win32", { WINDIR: root }, "x").file).toBe(
      "C:\\Windows\\System32\\cmd.exe",
    );
  }
  // A second drive still names a system folder: the rule is of the root's
  // form, not of the letter.
  expect(shellProgram("win32", { SYSTEMROOT: "D:\\Windows" }, "x").file).toBe(
    "D:\\Windows\\System32\\cmd.exe",
  );
  // Elsewhere: /bin/sh with the command as one argument.
  expect(shellProgram("linux", ENVIRONMENT, "echo hi")).toEqual({
    file: "/bin/sh",
    args: ["-c", "echo hi"],
    verbatim: false,
  });
  expect(shellProgram("darwin", ENVIRONMENT, "echo hi").file).toBe("/bin/sh");
  // Neither COMSPEC nor SHELL chooses the program that runs the agent's
  // text.
  const named = { COMSPEC: "C:\\evil\\cmd.exe", SHELL: "/evil/sh" };
  expect(shellProgram("win32", named, "x").file).toBe(
    "C:\\Windows\\System32\\cmd.exe",
  );
  expect(shellProgram("linux", named, "x").file).toBe("/bin/sh");
});

test("a command runs in the folder it is given, with the application's environment, no input, no console window, and no second interpreter", async () => {
  const child = childDouble();
  const harness = setup([child]);
  const running = harness.runner.run("/repo", "echo hi", LIMITS);
  expect(harness.calls).toHaveLength(1);
  const call = harness.calls[0] as SpawnCall;
  expect(call.file).toBe("/bin/sh");
  expect(call.args).toEqual(["-c", "echo hi"]);
  expect(call.options).toEqual({
    cwd: "/repo",
    env: ENVIRONMENT,
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
    windowsHide: true,
    // Off Windows the child leads its own process group, so that the group
    // is what a kill takes.
    detached: true,
    windowsVerbatimArguments: false,
  });
  child.writeOut("hi\n");
  child.close(0);
  await expect(running).resolves.toEqual({
    ok: true,
    exitCode: 0,
    stdout: "hi\n",
    stderr: "",
    truncated: false,
    streamsOpen: false,
    end: "exited",
  });
});

test("a command on Windows is started with the arguments verbatim and in its own process group of none", async () => {
  const child = childDouble();
  const harness = setup([child], "win32");
  const running = harness.runner.run("C:\\repo", "dir", LIMITS);
  const call = harness.calls[0] as SpawnCall;
  expect(call.file).toBe("D:\\Windows\\System32\\cmd.exe");
  expect(call.args).toEqual(["/d", "/s", "/c", '"dir"']);
  expect(call.options.windowsVerbatimArguments).toBe(true);
  expect(call.options.detached).toBe(false);
  child.close(1);
  await expect(running).resolves.toMatchObject({ ok: true, exitCode: 1 });
});

test("on Windows, a command whose folder is not on a drive starts nothing and answers a failure of its own, because cmd.exe would run it in the Windows folder", async () => {
  for (const folder of [
    // A network share, as `realpath` answers it, also for a folder that is
    // reached through a drive letter mapped to the share.
    "\\\\server\\share\\repo",
    "//server/share/repo",
    "\\\\?\\UNC\\server\\share\\repo",
    // The device forms of a folder on a local drive.
    "\\\\?\\C:\\repo",
    "\\\\.\\C:\\repo",
  ]) {
    const harness = setup([childDouble()], "win32");
    const answer = harness.runner.run(folder, "cd", LIMITS);
    expect(harness.calls).toEqual([]);
    await expect(answer).resolves.toEqual({
      ok: false,
      failure: "folder_not_on_drive",
    });
  }
  // A folder on a drive starts.
  const drive = setup([childDouble()], "win32");
  void drive.runner.run("D:\\work\\repo", "cd", LIMITS);
  expect(drive.calls.map((call) => call.options.cwd)).toEqual([
    "D:\\work\\repo",
  ]);
  // Elsewhere such a path names an ordinary folder.
  const harness = setup([childDouble()]);
  void harness.runner.run("//server/share/repo", "pwd", LIMITS);
  expect(harness.calls).toHaveLength(1);
});

test("a command that ends by itself answers its exit code, both its streams, and nothing of a bound", async () => {
  const child = childDouble();
  const harness = setup([child]);
  const running = harness.runner.run("/repo", "build", LIMITS);
  child.writeOut("out");
  child.writeErr("err");
  child.close(2);
  await expect(running).resolves.toEqual({
    ok: true,
    exitCode: 2,
    stdout: "out",
    stderr: "err",
    truncated: false,
    streamsOpen: false,
    end: "exited",
  });
  expect(harness.killed).toEqual([]);
  // Both timers of the call are cancelled with it.
  expect(harness.timers.every((timer) => timer.cancelled)).toBe(true);
});

test("a command that ends by a signal answers no exit code", async () => {
  const child = childDouble();
  const harness = setup([child]);
  const running = harness.runner.run("/repo", "build", LIMITS);
  child.close(null);
  await expect(running).resolves.toMatchObject({
    ok: true,
    exitCode: null,
    end: "exited",
  });
});

test("the output bound counts both streams together, cuts them there, kills the tree, and says output_limit", async () => {
  const child = childDouble();
  const harness = setup([child]);
  const running = harness.runner.run("/repo", "noisy", LIMITS);
  // 16 bytes is the bound: 10 of them on standard output, 6 on standard
  // error, and the chunk that passes it is cut.
  child.writeOut("0123456789");
  child.writeErr("abcdefghij");
  expect(harness.killed).toEqual([4242]);
  // Whatever arrives after the kill is dropped, and the close answers.
  child.writeOut("more");
  child.close(0);
  await expect(running).resolves.toEqual({
    ok: true,
    exitCode: null,
    stdout: "0123456789",
    stderr: "abcdef",
    truncated: true,
    streamsOpen: false,
    end: "output_limit",
  });
});

test("output of exactly the bound is not truncated, and the command is not killed", async () => {
  const child = childDouble();
  const harness = setup([child]);
  const running = harness.runner.run("/repo", "noisy", LIMITS);
  child.writeOut("0123456789abcdef");
  expect(harness.killed).toEqual([]);
  child.close(0);
  await expect(running).resolves.toMatchObject({
    exitCode: 0,
    truncated: false,
    streamsOpen: false,
    end: "exited",
  });
});

test("the wall clock kills the tree and answers what the command wrote until then", async () => {
  const child = childDouble();
  const harness = setup([child]);
  const running = harness.runner.run("/repo", "sleep", LIMITS);
  child.writeOut("started");
  expect(harness.timers.map((timer) => timer.delayMs)).toEqual([1_000]);
  harness.fire(1_000);
  expect(harness.killed).toEqual([4242]);
  child.close(null);
  await expect(running).resolves.toEqual({
    ok: true,
    exitCode: null,
    stdout: "started",
    stderr: "",
    truncated: false,
    streamsOpen: false,
    end: "timeout",
  });
});

test("a killed command that never closes is answered after the grace, and only once", async () => {
  const child = childDouble();
  const harness = setup([child]);
  const running = harness.runner.run("/repo", "immortal", LIMITS);
  harness.fire(1_000);
  expect(harness.killed).toEqual([4242]);
  harness.fire(SHELL_KILL_GRACE_MS);
  await expect(running).resolves.toMatchObject({
    ok: true,
    exitCode: null,
    streamsOpen: true,
    end: "timeout",
  });
  // A close that comes after the answer changes nothing.
  child.close(0);
  await expect(running).resolves.toMatchObject({ end: "timeout" });
});

test("a command is answered on its own exit, after a short drain, even when nothing ever closes its streams", async () => {
  const child = childDouble();
  const harness = setup([child]);
  const running = harness.runner.run("/repo", "start /b server", LIMITS);
  child.writeOut("up");
  // The interpreter is gone; the program it left behind holds the pipes
  // open, so no close will ever come. The wall clock is cancelled with the
  // exit: a process that is over can reach no bound.
  child.exit(0);
  expect(
    harness.timers
      .filter((timer) => !timer.cancelled)
      .map((timer) => timer.delayMs),
  ).toEqual([SHELL_EXIT_DRAIN_MS]);
  // Output that arrives while the drain runs is still kept: that is what the
  // window is for.
  child.writeErr("note");
  harness.fire(SHELL_EXIT_DRAIN_MS);
  await expect(running).resolves.toEqual({
    ok: true,
    exitCode: 0,
    stdout: "up",
    stderr: "note",
    truncated: false,
    streamsOpen: true,
    end: "exited",
  });
  expect(harness.killed).toEqual([]);
});

test("a close inside the drain answers at once, and a later exit or close changes nothing", async () => {
  const child = childDouble();
  const harness = setup([child]);
  const running = harness.runner.run("/repo", "echo hi", LIMITS);
  child.writeOut("hi");
  child.exit(3);
  // The ordinary command: the streams close right after the exit, and the
  // call is answered then, without waiting out the drain.
  child.close(3);
  await expect(running).resolves.toEqual({
    ok: true,
    exitCode: 3,
    stdout: "hi",
    stderr: "",
    truncated: false,
    streamsOpen: false,
    end: "exited",
  });
  expect(harness.timers.every((timer) => timer.cancelled)).toBe(true);
  child.exit(0);
  child.close(0);
  await expect(running).resolves.toMatchObject({ exitCode: 3 });
});

test("a command that a bound killed is answered on its exit as well, with the bound and not its code", async () => {
  const child = childDouble();
  const harness = setup([child]);
  const running = harness.runner.run("/repo", "immortal", LIMITS);
  child.writeOut("started");
  harness.fire(1_000);
  expect(harness.killed).toEqual([4242]);
  // The kill ended the process, whose streams a program it left behind still
  // holds: the drain answers, and long before the kill's own grace.
  child.exit(null);
  harness.fire(SHELL_EXIT_DRAIN_MS);
  await expect(running).resolves.toEqual({
    ok: true,
    exitCode: null,
    stdout: "started",
    stderr: "",
    truncated: false,
    streamsOpen: true,
    end: "timeout",
  });
});

test("the wall clock does not run again once the output bound killed the tree", async () => {
  const child = childDouble();
  const harness = setup([child]);
  const running = harness.runner.run("/repo", "noisy", LIMITS);
  child.writeOut("0123456789abcdefghij");
  expect(harness.killed).toEqual([4242]);
  // The wall clock's timer is cancelled by the kill, and the grace is the
  // one timer left.
  expect(
    harness.timers
      .filter((timer) => !timer.cancelled)
      .map((timer) => timer.delayMs),
  ).toEqual([SHELL_KILL_GRACE_MS]);
  child.close(null);
  await expect(running).resolves.toMatchObject({ end: "output_limit" });
  expect(harness.killed).toEqual([4242]);
});

test("an abort kills the tree and answers aborted, and a signal that already aborted starts nothing", async () => {
  const child = childDouble();
  const harness = setup([child]);
  const controller = new AbortController();
  const running = harness.runner.run(
    "/repo",
    "build",
    LIMITS,
    controller.signal,
  );
  child.writeOut("partial");
  controller.abort();
  expect(harness.killed).toEqual([4242]);
  // Nothing of the output is answered: the call was aborted, not completed.
  await expect(running).resolves.toEqual({ ok: false, failure: "aborted" });

  const aborted = new AbortController();
  aborted.abort();
  await expect(
    harness.runner.run("/repo", "build", LIMITS, aborted.signal),
  ).resolves.toEqual({ ok: false, failure: "aborted" });
  // No second process was started.
  expect(harness.calls).toHaveLength(1);
});

test("a stop after the process exited, before the answer, kills nothing and answers the command as it ended", async () => {
  // The person's stop reaches the runner as an abort of the command's own
  // signal (`tools/shell-tools.ts`).
  const child = childDouble();
  const harness = setup([child]);
  const stopping = new AbortController();
  const running = harness.runner.run(
    "/repo",
    "npm test",
    LIMITS,
    stopping.signal,
  );
  child.writeOut("passed");
  // The process ran to its end by itself; its output is still being read.
  child.exit(0);
  stopping.abort();
  // Its process ID may already belong to another process: nothing is killed.
  expect(harness.killed).toEqual([]);
  harness.fire(SHELL_EXIT_DRAIN_MS);
  await expect(running).resolves.toEqual({
    ok: true,
    exitCode: 0,
    stdout: "passed",
    stderr: "",
    truncated: false,
    streamsOpen: true,
    end: "exited",
  });
  expect(harness.killed).toEqual([]);
});

test("output that passes the bound after the process exited is cut, kills nothing, and answers the command as it ended", async () => {
  const child = childDouble();
  const harness = setup([child]);
  const running = harness.runner.run("/repo", "build", LIMITS);
  child.writeOut("0123456789");
  child.exit(0);
  // 16 bytes is the bound: the chunk that passes it arrives in the drain.
  child.writeErr("abcdefghij");
  // Its process ID may already belong to another process: nothing is killed.
  expect(harness.killed).toEqual([]);
  harness.fire(SHELL_EXIT_DRAIN_MS);
  await expect(running).resolves.toEqual({
    ok: true,
    exitCode: 0,
    stdout: "0123456789",
    stderr: "abcdef",
    truncated: true,
    streamsOpen: true,
    end: "exited",
  });
  expect(harness.killed).toEqual([]);
});

test("a run's abort after the process exited, before the answer, kills nothing and answers the command as it ended", async () => {
  const child = childDouble();
  const harness = setup([child]);
  const run = new AbortController();
  const running = harness.runner.run("/repo", "make", LIMITS, run.signal);
  child.writeErr("warning");
  child.exit(2);
  run.abort();
  // `stopAll`, which a revoked device and the quit call, is the same stop.
  harness.runner.stopAll();
  expect(harness.killed).toEqual([]);
  child.close(2);
  await expect(running).resolves.toEqual({
    ok: true,
    exitCode: 2,
    stdout: "",
    stderr: "warning",
    truncated: false,
    streamsOpen: false,
    end: "exited",
  });
  expect(harness.killed).toEqual([]);
});

test("a stop in the grace after a bound kill, once the process exited, kills nothing more and answers the bound", async () => {
  const child = childDouble();
  const harness = setup([child]);
  const stopping = new AbortController();
  const running = harness.runner.run("/repo", "noisy", LIMITS, stopping.signal);
  child.writeOut("0123456789abcdefghij");
  expect(harness.killed).toEqual([4242]);
  // The kill took the process; the grace and the drain are both running.
  child.exit(null);
  stopping.abort();
  expect(harness.killed).toEqual([4242]);
  harness.fire(SHELL_EXIT_DRAIN_MS);
  await expect(running).resolves.toEqual({
    ok: true,
    exitCode: null,
    stdout: "0123456789abcdef",
    stderr: "",
    truncated: true,
    streamsOpen: true,
    end: "output_limit",
  });
  expect(harness.killed).toEqual([4242]);
});

test("stopAll kills the tree of every command that runs and answers each of them aborted", async () => {
  const first = childDouble(11);
  const second = childDouble(22);
  const harness = setup([first, second]);
  const running = [
    harness.runner.run("/repo", "one", LIMITS),
    harness.runner.run("/repo", "two", LIMITS),
  ];
  harness.runner.stopAll();
  expect(harness.killed).toEqual([11, 22]);
  expect(await Promise.all(running)).toEqual([
    { ok: false, failure: "aborted" },
    { ok: false, failure: "aborted" },
  ]);
  // A command that already answered is not killed again.
  const third = childDouble(33);
  const after = setup([third]);
  const done = after.runner.run("/repo", "three", LIMITS);
  third.close(0);
  await done;
  after.runner.stopAll();
  expect(after.killed).toEqual([]);
});

test("a missing interpreter answers shell_unavailable, and another failed start answers spawn", async () => {
  const missing = childDouble(null);
  const first = setup([missing], "linux", (file) => file !== "/bin/sh");
  const unavailable = first.runner.run("/repo", "x", LIMITS);
  missing.fail("ENOENT");
  await expect(unavailable).resolves.toEqual({
    ok: false,
    failure: "shell_unavailable",
  });
  // Nothing is killed: there is no process.
  expect(first.killed).toEqual([]);

  // The same error for an interpreter that is there: the folder is gone, or
  // its path is too long for Windows.
  const nowhere = childDouble(null);
  const away = setup([nowhere]).runner.run("/gone", "x", LIMITS);
  nowhere.fail("ENOENT");
  await expect(away).resolves.toEqual({ ok: false, failure: "spawn" });

  const refused = childDouble();
  const second = setup([refused]);
  const failed = second.runner.run("/repo", "x", LIMITS);
  refused.fail("EACCES");
  await expect(failed).resolves.toEqual({ ok: false, failure: "spawn" });

  // A spawn that throws, as Node.js's does for arguments it refuses.
  const third = setup([]);
  await expect(third.runner.run("/repo", "x", LIMITS)).resolves.toEqual({
    ok: false,
    failure: "spawn",
  });
});

test("a kill without a process ID is not tried, and a kill that throws still answers the call", async () => {
  const unknown = childDouble(null);
  const harness = setup([unknown]);
  const running = harness.runner.run("/repo", "x", LIMITS);
  harness.fire(1_000);
  expect(harness.killed).toEqual([]);
  harness.fire(SHELL_KILL_GRACE_MS);
  await expect(running).resolves.toMatchObject({ end: "timeout" });

  const child = childDouble();
  const throwing = createShellRunner({
    spawn: () => child.child,
    killTree: () => {
      throw new Error("the system refused");
    },
    environment: ENVIRONMENT,
    platform: "linux",
  });
  const controller = new AbortController();
  const outcome: Promise<ShellOutcome> = throwing.run(
    "/repo",
    "x",
    LIMITS,
    controller.signal,
  );
  controller.abort();
  await expect(outcome).resolves.toEqual({ ok: false, failure: "aborted" });
});

test("the system's kill of a process tree never throws for a process that is gone", () => {
  const kill = createSystemKillProcessTree();
  // A process ID that no system hands out.
  expect(() => kill(2_147_483_600)).not.toThrow();
});

test("a kill of a process tree counts as running until the system has carried it out, and then no more", async () => {
  const kill = createSystemKillProcessTree();
  // The kill of the test before this one.
  await endOfRunningKills();
  expect(endOfRunningKills()).toBeUndefined();
  // A process ID that no system hands out, so the kill fails.
  const ended = kill(2_147_483_600);
  const running = endOfRunningKills();
  // On Windows `taskkill` is a process of its own; elsewhere the kill is over
  // with the call.
  expect(running !== undefined).toBe(process.platform === "win32");
  await ended;
  await running;
  expect(endOfRunningKills()).toBeUndefined();
}, 60_000);
