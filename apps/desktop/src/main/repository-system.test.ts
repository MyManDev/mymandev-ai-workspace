import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { createSystemGitRunner, folderIdentity } from "./repository-system.ts";
import { createSystemShellRunner } from "./shell-process.ts";

test("a folder keeps its identity when it is moved, and another folder at its path has another one", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "mymandev-identity-"));
  try {
    const folder = path.join(root, "project");
    const moved = path.join(root, "project-old");
    await mkdir(folder);
    const identity = await folderIdentity(folder);
    expect(identity).toMatch(/^\d+:\d+$/);
    await writeFile(path.join(folder, "file.txt"), "text");
    expect(await folderIdentity(folder)).toBe(identity);

    await rename(folder, moved);
    expect(await folderIdentity(folder)).toBeNull();
    await mkdir(folder);

    expect(await folderIdentity(moved)).toBe(identity);
    expect(await folderIdentity(folder)).not.toBe(identity);
    // A file is no folder, and there is none below it.
    expect(await folderIdentity(path.join(moved, "file.txt"))).toBeNull();
    expect(await folderIdentity(path.join(moved, "file.txt", "x"))).toBeNull();
    // A name that no file system takes tells nothing about a folder.
    expect(await folderIdentity(`${folder}\0`)).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a folder that no process can start in fails the command of Git and of the shell alone, and neither program counts as missing", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "mymandev-start-"));
  const uncaught: unknown[] = [];
  const note = (error: unknown) => uncaught.push(error);
  process.on("uncaughtException", note);
  try {
    const limits = { timeoutMs: 60_000, maxBytes: 1024 };
    const failures = async (folder: string) => {
      const git = await createSystemGitRunner().run(
        folder,
        ["version"],
        limits,
      );
      const shell = await createSystemShellRunner().run(
        folder,
        "echo hi",
        limits,
      );
      return [git, shell].map((outcome) =>
        outcome.ok ? "started" : outcome.failure,
      );
    };
    expect(await failures(path.join(root, "gone"))).toEqual(["spawn", "spawn"]);

    // With its usual settings, Windows starts no process in a folder whose
    // path has 259 characters or more, and from 260 on the output streams of
    // the process fail as well.
    const long = path.join(root, "a".repeat(200), "b".repeat(100));
    await mkdir(long, { recursive: true });
    for (const failure of await failures(long)) {
      expect(["started", "spawn"]).toContain(failure);
    }
    // The errors of the streams come in the same turn of the event loop.
    await new Promise((resolve) => setImmediate(resolve));
    expect(uncaught).toEqual([]);
  } finally {
    process.off("uncaughtException", note);
    await rm(root, { recursive: true, force: true });
  }
}, 180_000);
