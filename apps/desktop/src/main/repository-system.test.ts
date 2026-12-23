import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { folderIdentity } from "./repository-system.ts";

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
