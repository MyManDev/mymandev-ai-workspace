// Stops commands with real processes: a push of the real `git`, and a command
// of the shell that still runs when the application quits. In both, a process
// that the command started, and not the command's own, does the work, and it
// must end as well.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createSystemGitPushRunner } from "./repository-system.ts";

// Real processes can take seconds to start and to end on a busy machine. Only
// a test that hangs reaches these.
vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });
const WAIT_MS = 60_000;

const folders: string[] = [];
const servers: Server[] = [];
/** Ends what a test that failed has left running. */
const leftRunning: (() => void)[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.close();
    server.closeAllConnections();
  }
  for (const end of leftRunning.splice(0)) {
    end();
  }
  for (const folder of folders.splice(0)) {
    // A process that has just ended can hold its folder for a moment longer
    // on Windows.
    await rm(folder, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 200,
    });
  }
});

async function temporaryFolder(): Promise<string> {
  const folder = realpathSync.native(
    await mkdtemp(path.join(tmpdir(), "mymandev-stopped-")),
  );
  folders.push(folder);
  return folder;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Waits until `ready` answers true, or fails after `WAIT_MS`. */
async function until(what: string, ready: () => boolean): Promise<void> {
  const end = Date.now() + WAIT_MS;
  while (!ready()) {
    if (Date.now() > end) {
      throw new Error(`Timed out waiting for ${what}.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * The folder of the `git.exe` that Git for Windows puts on the `PATH`, a
 * launcher that starts the real Git, or undefined where there is none.
 */
function launcherFolder(): string | undefined {
  if (process.platform !== "win32") {
    return undefined;
  }
  const execPath = execFileSync("git", ["--exec-path"], {
    encoding: "utf8",
    windowsHide: true,
  }).trim();
  const folder = path.resolve(execPath, "../../..", "cmd");
  return existsSync(path.join(folder, "git.exe")) ? folder : undefined;
}

/** A line of Git's protocol, with its length in front. */
function packetLine(text: string): string {
  return `${(text.length + 4).toString(16).padStart(4, "0")}${text}`;
}

/**
 * An empty remote repository over HTTP that lets a push begin and then waits:
 * before it sends more than one buffer of commits, Git's HTTP helper sends a
 * request of four bytes, and this server leaves it without an answer.
 */
async function waitingRemote() {
  const state = { asked: false, left: false, commitBytes: 0 };
  const server = createServer((request, response) => {
    let bytes = 0;
    request.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
    });
    request.on("end", () => {
      if (request.method === "GET") {
        response.setHeader(
          "content-type",
          "application/x-git-receive-pack-advertisement",
        );
        response.end(
          [
            packetLine("# service=git-receive-pack\n"),
            "0000",
            packetLine(
              `${"0".repeat(40)} capabilities^{}\0report-status object-format=sha1\n`,
            ),
            "0000",
          ].join(""),
        );
      } else if (bytes === 4) {
        state.asked = true;
        response.on("close", () => {
          state.left = true;
        });
      } else {
        state.commitBytes += bytes;
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return { state, url: `http://127.0.0.1:${port}/project.git` };
}

test("a push that is stopped ends with every command that it started, before it has sent its commits", async () => {
  const root = await temporaryFolder();
  const home = path.join(root, "home");
  const repo = path.join(root, "repo");
  await mkdir(home);
  await mkdir(repo);
  const remote = await waitingRemote();

  const source: Record<string, string | undefined> = {};
  let searchPath = "";
  for (const [name, value] of Object.entries(process.env)) {
    if (/^path$/i.test(name)) {
      searchPath = value ?? "";
    } else if (!/^GIT_/i.test(name)) {
      source[name] = value;
    }
  }
  source["HOME"] = home;
  source["USERPROFILE"] = home;
  source["XDG_CONFIG_HOME"] = home;
  source["PATH"] = [launcherFolder(), searchPath]
    .filter((folder) => folder !== undefined)
    .join(path.delimiter);
  const git = (...args: string[]) => {
    execFileSync("git", args, {
      cwd: repo,
      env: { ...source, GIT_CONFIG_NOSYSTEM: "1" },
      windowsHide: true,
      stdio: "ignore",
    });
  };
  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  git("config", "commit.gpgsign", "false");
  // More than one buffer, also for a Git that raises a small one.
  git("config", "http.postBuffer", "65536");
  await writeFile(path.join(repo, "data.bin"), randomBytes(256 * 1024));
  git("add", "--all");
  git("commit", "--quiet", "-m", "init");
  git("remote", "add", "origin", remote.url);

  const controller = new AbortController();
  let answered: unknown;
  const running = createSystemGitPushRunner(source)
    .run(
      repo,
      ["push", "--porcelain", "origin", "HEAD:refs/heads/main"],
      { timeoutMs: 180_000, maxBytes: 1024 * 1024 },
      controller.signal,
    )
    .then((outcome) => {
      answered = outcome;
    });
  await until(
    "the push to reach the remote",
    () => remote.state.asked || answered !== undefined,
  );
  expect(answered).toBeUndefined();

  controller.abort();
  await running;

  expect(answered).toMatchObject({ ok: false, failure: "aborted" });
  // The helper would wait here, and send the commits once it gets its answer.
  await until("the push's helper to end", () => remote.state.left);
  expect(remote.state.commitBytes).toBe(0);
});

test("a command of the shell that runs when the application quits has ended with it", async () => {
  const folder = await temporaryFolder();
  const pidFile = path.join(folder, "command.pid");
  await writeFile(
    path.join(folder, "command.mjs"),
    [
      'import { renameSync, writeFileSync } from "node:fs";',
      'writeFileSync("command.tmp", String(process.pid));',
      'renameSync("command.tmp", "command.pid");',
      "setInterval(() => {}, 1000);",
      "",
    ].join("\n"),
  );
  // The main process as far as the quit needs it. Like Electron, it emits
  // `will-quit` for a quit and ends at once when no listener held that back.
  const main = (file: string) =>
    JSON.stringify(new URL(file, import.meta.url).href);
  await writeFile(
    path.join(folder, "main.mjs"),
    `
      import { EventEmitter } from "node:events";
      import { existsSync } from "node:fs";
      import { closeOnQuit } from ${main("./close-on-quit.ts")};
      import { createLocalRuntime } from ${main("./runtime.ts")};
      import { stopRuntimeOnQuit } from ${main("./runtime-lifecycle.ts")};
      import {
        createSystemShellRunner,
        endOfRunningKills,
      } from ${main("./shell-process.ts")};

      const app = new EventEmitter();
      app.quit = () => {
        let held = false;
        app.emit("will-quit", { preventDefault: () => { held = true; } });
        if (!held) {
          process.exit(0);
        }
      };
      const runtime = createLocalRuntime();
      stopRuntimeOnQuit(app, runtime, {
        endOfKills: endOfRunningKills,
        // Without the quit's own limit, which a kill on a slow computer may
        // pass (runtime-lifecycle.test.ts covers it).
        scheduleTimer: (callback) => {
          const timer = setTimeout(callback, 600_000);
          return () => clearTimeout(timer);
        },
      });
      const runner = createSystemShellRunner();
      closeOnQuit(app, console.error).add(runner);
      await runtime.start();
      void runner.run(
        process.cwd(),
        ${JSON.stringify(`"${process.execPath}" command.mjs`)},
        { timeoutMs: 600_000, maxBytes: 1024 },
      );
      const poll = setInterval(() => {
        if (existsSync("command.pid")) {
          clearInterval(poll);
          app.quit();
        }
      }, 20);
    `,
  );

  const application = spawn(process.execPath, ["main.mjs"], {
    cwd: folder,
    stdio: ["ignore", "ignore", "inherit"],
    windowsHide: true,
  });
  leftRunning.push(() => void application.kill("SIGKILL"));
  let exitCode: number | null | undefined;
  application.on("exit", (code) => {
    exitCode = code;
  });
  await until("the application to quit", () => exitCode !== undefined);
  expect(exitCode).toBe(0);

  const command = Number(await readFile(pidFile, "utf8"));
  expect(command).toBeGreaterThan(0);
  leftRunning.push(() => process.kill(command, "SIGKILL"));
  await until("the command to end", () => !alive(command));
  // The system may give its ID to another process from here on.
  leftRunning.pop();
});
