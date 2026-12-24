// The stops of a Git command with a process that answers a script, so that
// the order of the kill, the end, and the answer is covered on every platform.
// `stopped-commands.integration.test.ts` stops a real push.
import { EventEmitter } from "node:events";
import { expect, test } from "vitest";
import {
  createGitExecFile,
  GIT_KILL_GRACE_MS,
  type GitChild,
  type GitSpawnOptions,
} from "./git-exec.ts";
import { createGitRunner, type GitOutcome } from "./git-process.ts";

const LIMITS = { timeoutMs: 1_000, maxBytes: 8 };
const PLATFORMS = ["win32", "darwin", "linux"] as const;

class FakeOutput extends EventEmitter {
  paused = false;
  destroyed = false;
  pause(): void {
    this.paused = true;
  }
  destroy(): void {
    this.destroyed = true;
  }
  write(text: string): void {
    this.emit("data", Buffer.from(text, "utf8"));
  }
}

class FakeChild extends EventEmitter {
  readonly stdout = new FakeOutput();
  readonly stderr = new FakeOutput();
  readonly pid: number | undefined;
  readonly note: (event: string) => void;
  constructor(pid: number | undefined, note: (event: string) => void) {
    super();
    this.pid = pid;
    this.note = note;
  }
  kill(): boolean {
    this.note("own process ended");
    return true;
  }
  /** The process and its streams are over. */
  end(exitCode: number | null, signal: string | null = null): void {
    this.emit("exit", exitCode, signal);
    this.emit("close", exitCode, signal);
  }
}

/**
 * A runner over one process, with the kill of its tree and the timers in the
 * test's hands. `events` holds what happened, in its order.
 */
function setup(platform: NodeJS.Platform, pid: number | null = 4242) {
  const events: string[] = [];
  const child = new FakeChild(pid ?? undefined, (event) => events.push(event));
  const starts: { file: string; options: GitSpawnOptions }[] = [];
  const timers: { delayMs: number; callback: () => void; live: boolean }[] = [];
  let killed: { resolve: () => void; reject: (error: Error) => void } | null =
    null;
  const execFile = createGitExecFile({
    platform,
    spawn: (file, _args, options) => {
      starts.push({ file, options });
      return child as unknown as GitChild;
    },
    killTree: (tree) => {
      events.push(`tree ${tree} killed`);
      return new Promise<void>((resolve, reject) => {
        killed = { resolve, reject };
      });
    },
    scheduleTimer: (callback, delayMs) => {
      const timer = { delayMs, callback, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
  });
  const runner = createGitRunner({
    // `git version` answers without a process.
    execFile: (file, args, options, callback) =>
      args.at(-1) === "version"
        ? callback(null, "git version 2.55.0\n", "")
        : execFile(file, args, options, callback),
    environment: { PATH: "/usr/bin" },
    globalArgs: [],
    locateGit: () => Promise.resolve("/usr/bin/git"),
  });
  const controller = new AbortController();
  const run = async (): Promise<{ answer: () => GitOutcome | undefined }> => {
    let outcome: GitOutcome | undefined;
    void runner
      .run("/repo", ["push"], LIMITS, controller.signal)
      .then((value) => {
        events.push("answered");
        outcome = value;
      });
    await settle();
    expect(starts).toHaveLength(1);
    return { answer: () => outcome };
  };
  const liveTimers = () =>
    timers.filter((timer) => timer.live).map(({ delayMs }) => delayMs);
  return {
    child,
    events,
    starts,
    controller,
    run,
    liveTimers,
    endKill: () => killed?.resolve(),
    failKill: () => killed?.reject(new Error("no")),
    fire: (delayMs: number) => {
      const live = timers.filter(
        (timer) => timer.live && timer.delayMs === delayMs,
      );
      expect(live).toHaveLength(1);
      live[0]?.callback();
    },
  };
}

async function settle(): Promise<void> {
  for (let index = 0; index < 20; index += 1) {
    await Promise.resolve();
  }
}

test("Git starts without a shell or a window, and leads its own process group off Windows", async () => {
  for (const platform of PLATFORMS) {
    const git = setup(platform);
    await git.run();
    expect(git.starts).toEqual([
      {
        file: "/usr/bin/git",
        options: {
          cwd: "/repo",
          env: { PATH: "/usr/bin" },
          shell: false,
          windowsHide: true,
          detached: platform !== "win32",
        },
      },
    ]);
  }
});

test("a command that ends by itself is answered with its output and its code, and nothing is killed", async () => {
  const good = setup("win32");
  const first = await good.run();
  good.child.stdout.write("12345678");
  good.child.end(0);
  await settle();
  expect(first.answer()).toEqual({ ok: true, stdout: "12345678" });

  const bad = setup("linux");
  const second = await bad.run();
  bad.child.stdout.write("out");
  bad.child.stderr.write("err");
  bad.child.end(128);
  await settle();
  expect(second.answer()).toEqual({
    ok: false,
    failure: "exit",
    exitCode: 128,
    stdout: "out",
    stderr: "err",
  });
  for (const git of [good, bad]) {
    // A signal that aborts later finds nothing to stop.
    git.controller.abort();
    expect(git.events).toEqual(["answered"]);
    expect(git.liveTimers()).toEqual([]);
  }
});

test("an abort kills the whole tree while Git itself still runs, and answers at once and once", async () => {
  for (const platform of PLATFORMS) {
    const git = setup(platform);
    const running = await git.run();
    git.child.stdout.write("part");
    git.controller.abort();
    await settle();
    expect(running.answer()).toMatchObject({ ok: false, failure: "aborted" });
    // Git may still write: it is not let go before the kill has ended.
    expect(git.child.stdout).toMatchObject({ paused: true, destroyed: false });
    expect(git.events).toEqual(["tree 4242 killed", "answered"]);

    git.endKill();
    await settle();
    git.child.end(null, "SIGKILL");
    await settle();
    expect(git.events).toEqual([
      "tree 4242 killed",
      "answered",
      "own process ended",
    ]);
    expect(git.child.stdout.destroyed).toBe(true);
    expect(git.liveTimers()).toEqual([]);
  }
});

test("a command that passes its time limit is killed with its tree and answered as a timeout once it has ended", async () => {
  for (const platform of PLATFORMS) {
    const git = setup(platform);
    const running = await git.run();
    git.fire(LIMITS.timeoutMs);
    git.endKill();
    await settle();
    expect(git.events).toEqual(["tree 4242 killed", "own process ended"]);
    expect(running.answer()).toBeUndefined();

    // Whatever code the killed process ends with.
    git.child.end(1);
    await settle();
    expect(running.answer()).toMatchObject({
      ok: false,
      failure: "timeout",
      exitCode: null,
    });
    expect(git.liveTimers()).toEqual([]);
  }
});

test("a command that writes too much is killed with its tree and answered with the output up to the limit", async () => {
  for (const platform of PLATFORMS) {
    for (const stream of ["stdout", "stderr"] as const) {
      const git = setup(platform);
      const running = await git.run();
      git.child[stream].write("12345");
      git.child[stream].write("6789");
      git.child[stream].write("more");
      expect(git.events).toEqual(["tree 4242 killed"]);
      git.endKill();
      await settle();
      git.child.end(null, "SIGKILL");
      await settle();
      expect(running.answer()).toEqual({
        ok: false,
        failure: "too-large",
        exitCode: null,
        stdout: "",
        stderr: "",
        [stream]: "12345678",
      });
      expect(git.events.filter((event) => event.startsWith("tree"))).toEqual([
        "tree 4242 killed",
      ]);
    }
  }
});

test("an abort while a command ends at its time limit is answered at once, as an abort", async () => {
  const git = setup("win32");
  const running = await git.run();
  git.fire(LIMITS.timeoutMs);
  git.controller.abort();
  await settle();
  expect(running.answer()).toMatchObject({ ok: false, failure: "aborted" });
  git.endKill();
  git.child.end(1);
  await settle();
  expect(git.events.filter((event) => event === "answered")).toHaveLength(1);
});

test("a kill that fails ends Git's own process, and one that hangs holds the answer for the grace only and is not cut short", async () => {
  const failing = setup("win32");
  const first = await failing.run();
  failing.fire(LIMITS.timeoutMs);
  failing.failKill();
  await settle();
  expect(failing.events).toEqual(["tree 4242 killed", "own process ended"]);
  failing.child.end(null, "SIGKILL");
  await settle();
  expect(first.answer()).toMatchObject({ failure: "timeout" });

  // Neither the kill nor the process ends. Git's own process is what the kill
  // finds the others through, so it is left to the kill, however long that
  // takes.
  const hanging = setup("win32");
  const second = await hanging.run();
  hanging.fire(LIMITS.timeoutMs);
  await settle();
  expect(second.answer()).toBeUndefined();
  hanging.fire(GIT_KILL_GRACE_MS);
  await settle();
  expect(second.answer()).toMatchObject({ failure: "timeout" });
  expect(hanging.events).toEqual(["tree 4242 killed", "answered"]);
  expect(hanging.liveTimers()).toEqual([]);

  hanging.endKill();
  await settle();
  hanging.child.end(1);
  await settle();
  expect(hanging.events).toEqual([
    "tree 4242 killed",
    "answered",
    "own process ended",
  ]);
});

test("a kill that takes long after an abort still finds Git's own process", async () => {
  const git = setup("win32");
  const running = await git.run();
  git.controller.abort();
  await settle();
  expect(running.answer()).toMatchObject({ failure: "aborted" });
  // However much time passes before the kill has ended.
  for (const delayMs of git.liveTimers()) {
    git.fire(delayMs);
  }
  expect(git.events).toEqual(["tree 4242 killed", "answered"]);

  git.endKill();
  await settle();
  expect(git.events.at(-1)).toBe("own process ended");
});

test("a process that has exited, or that never started, is not killed by its ID", async () => {
  // A program that Git left behind can hold the output of a Git that exited.
  const exited = setup("win32");
  const first = await exited.run();
  exited.child.emit("exit", 0, null);
  exited.fire(LIMITS.timeoutMs);
  exited.child.emit("close", 0, null);
  await settle();
  expect(first.answer()).toMatchObject({ failure: "timeout" });
  expect(exited.events).toEqual(["own process ended", "answered"]);

  const missing = setup("linux", null);
  const second = await missing.run();
  missing.child.emit(
    "error",
    Object.assign(new Error("spawn"), { code: "ENOENT" }),
  );
  await settle();
  missing.controller.abort();
  expect(second.answer()).toMatchObject({ failure: "spawn" });
  expect(missing.events).toEqual(["answered"]);
  expect(missing.liveTimers()).toEqual([]);
});

test("a start that fails before its output streams are connected is one failure of its command, and nothing else fails", async () => {
  // As Node.js answers a folder whose path is too long for Windows: the
  // process fails, and each of its streams fails as well, which would end the
  // application if nothing listened to them.
  const git = setup("win32", null);
  const command = await git.run();
  git.child.emit(
    "error",
    Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }),
  );
  for (const stream of [git.child.stdout, git.child.stderr]) {
    stream.emit(
      "error",
      Object.assign(new Error("read ENOTCONN"), { code: "ENOTCONN" }),
    );
  }
  await settle();
  expect(command.answer()).toMatchObject({ ok: false, failure: "spawn" });
  expect(git.events).toEqual(["answered"]);
});

test("a command whose output could not be read to its end does not count as one that succeeded", async () => {
  const git = setup("linux");
  const command = await git.run();
  git.child.stdout.write("half");
  git.child.stdout.emit(
    "error",
    Object.assign(new Error("read EIO"), { code: "EIO" }),
  );
  await settle();
  expect(command.answer()).toBeUndefined();
  git.child.end(0);
  await settle();
  expect(command.answer()).toMatchObject({
    ok: false,
    failure: "spawn",
    stdout: "half",
  });
  expect(git.events).toEqual(["answered"]);
});

test("a start without a free file handle, which gives no output streams, is answered once, as a start that failed", async () => {
  // As Node.js's `spawn` answers EMFILE and ENFILE: a process without an ID
  // and without streams, and an `error` in a later task, which would end the
  // application if nothing listened to it.
  for (const abortedMeanwhile of [false, true]) {
    let kills = 0;
    const child = Object.assign(new EventEmitter(), {
      kill: () => {
        kills += 1;
        return false;
      },
    });
    const controller = new AbortController();
    const answers: GitOutcome[] = [];
    const execFile = createGitExecFile({
      platform: "linux",
      spawn: () => child as unknown as GitChild,
      killTree: () => {
        kills += 1;
        return Promise.resolve();
      },
      scheduleTimer: () => () => undefined,
    });
    void createGitRunner({
      execFile: (file, args, options, callback) =>
        args.at(-1) === "version"
          ? callback(null, "git version 2.55.0\n", "")
          : execFile(file, args, options, callback),
      environment: { PATH: "/usr/bin" },
      locateGit: () => Promise.resolve("/usr/bin/git"),
    })
      .run("/repo", ["status"], LIMITS, controller.signal)
      .then((answer) => answers.push(answer));
    await settle();
    if (abortedMeanwhile) {
      controller.abort();
    }

    // Throws when nothing listens to it.
    child.emit(
      "error",
      Object.assign(new Error("spawn EMFILE"), { code: "EMFILE" }),
    );
    await settle();

    expect(answers).toEqual([
      {
        ok: false,
        failure: abortedMeanwhile ? "aborted" : "spawn",
        exitCode: null,
        stdout: "",
        stderr: "",
      },
    ]);
    expect(kills).toBe(0);
  }
});
