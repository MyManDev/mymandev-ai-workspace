import path from "node:path";
import type { RepositoryId } from "@mymandev/protocol";
import { expect, test } from "vitest";
import type { EnforcementRecord, HeldRun } from "../permissions/enforcement.ts";
import type { RunActionCheck } from "../agents/run-executor.ts";
import {
  createToolDispatcher,
  createToolRegistry,
  type Tool,
  type ToolCallAnswer,
  type ToolCallContext,
  type ToolRunOutcome,
} from "./tool-dispatcher.ts";
import type {
  ToolDirectoryEntry,
  ToolFileHandle,
  ToolFileKind,
  ToolFileStat,
} from "./read-tools.ts";
import {
  createWriteTools,
  WRITE_TOOL_LIMITS,
  WRITE_TOOL_NAMES,
  type ToolWriteHandle,
  type WriteToolFileSystem,
} from "./write-tools.ts";

// A fake file system with POSIX paths, for the write tools: folders, files,
// symbolic links, hard links, and alternate spellings of a name, as a
// Windows 8.3 short name is. A folder's change time is stamped with the fake
// clock whenever an entry in it is created, removed, or renamed, and a
// node's own change time when it changes in place; the clock moves only when
// a test or a wait moves it, so every change during one call shares one step
// of the clock. `create` refuses an entry that is already there, as
// `O_CREAT | O_EXCL` does.

type Node =
  | { readonly type: "dir"; readonly ino: bigint }
  | {
      readonly type: "file";
      readonly ino: bigint;
      content: Uint8Array;
      nlink: bigint;
      mode: bigint;
    }
  | { readonly type: "link"; readonly ino: bigint; readonly target: string }
  | { readonly type: "fifo"; readonly ino: bigint };

type Operation =
  | "realpath"
  | "lstat"
  | "readdir"
  | "open"
  | "read"
  | "create"
  | "write"
  | "sync"
  | "chmod"
  | "mkdir"
  | "rename"
  | "link"
  | "unlink"
  | "rmdir";

function fsError(code: string): Error {
  return Object.assign(new Error(`${code}: a path of the fake`), { code });
}

function parentOf(target: string): string | null {
  if (target === "/") {
    return null;
  }
  const index = target.lastIndexOf("/");
  return index <= 0 ? "/" : target.slice(0, index);
}

function nameOf(target: string): string {
  return target.slice(target.lastIndexOf("/") + 1);
}

/** The fake clock's start, in milliseconds since 1970. */
const CLOCK_START = 1_700_000_000_000;

class FakeFiles implements WriteToolFileSystem {
  readonly nodes = new Map<string, Node>([["/", { type: "dir", ino: 1n }]]);
  /**
   * Another spelling of a path that the file system resolves to the same
   * entry, as a Windows 8.3 short name does: the spelling, and the path that
   * it names.
   */
  readonly aliases = new Map<string, string>();
  /** The fake clock, in milliseconds since 1970. */
  now = CLOCK_START;
  /** The step of the clock that stamps change times, in milliseconds. */
  stepMs: number | null = null;
  /** Reports no change times (0), as a file system without them. */
  noChangeTimes = false;
  /** Whether a run moves the clock 10 s first, so the setup is settled. */
  settleBeforeRun = true;
  /** The waits of the tools, in milliseconds. */
  readonly sleeps: number[] = [];
  /** Runs after each wait of the tools. */
  onSleep: (() => void) | null = null;
  /** Every call, in order. */
  readonly calls: [Operation, string][] = [];
  /** Runs before the n-th call (from 1) of an operation. */
  readonly hooks = new Map<string, () => void>();
  /** Runs before every call, after the hook of its n-th call. */
  beforeEach: ((operation: Operation, target: string) => void) | null = null;
  /** The error code that a call on a path fails with. */
  readonly failWith = new Map<string, string>();
  /** The device of a real path; 1 for every other. */
  readonly devs = new Map<string, bigint>();
  /** Overrides what an open file's `fstat` gives, for a created file. */
  handleStat: ((stat: ToolFileStat) => ToolFileStat) | null = null;
  /** Overrides what an open file's `fstat` gives, for a file opened to read. */
  openStat: ((stat: ToolFileStat) => ToolFileStat) | null = null;
  /**
   * What the real path of a file opened to read answers: the path where the
   * system can name an open file (Linux), null for a system that cannot
   * (Windows, macOS), which is the fake's default.
   */
  openedPath: string | null = null;
  /** Overrides how many bytes a write writes. */
  writeCount: ((wanted: number) => number) | null = null;
  private readonly ctimes = new Map<bigint, bigint>();
  private readonly origin: bigint;
  private nextIno = 2n;
  private readonly counts = new Map<Operation, number>();

  constructor() {
    this.origin = this.stamp();
  }

  /** The change time that a change now gets. */
  stamp(): bigint {
    const nanoseconds = BigInt(this.now) * 1_000_000n + 7n;
    if (this.stepMs === null) {
      return nanoseconds;
    }
    const step = BigInt(this.stepMs) * 1_000_000n;
    return nanoseconds - (nanoseconds % step);
  }

  /** Stamps the change time of the node at `target`. */
  touch(target: string): void {
    const node = this.nodes.get(target);
    if (node !== undefined) {
      this.ctimes.set(node.ino, this.stamp());
    }
  }

  /** Stamps the folder that holds `target`, as a change of an entry does. */
  private touchParent(target: string): void {
    const parent = parentOf(target);
    if (parent !== null) {
      this.touch(parent);
    }
  }

  dir(target: string): this {
    this.nodes.set(target, { type: "dir", ino: this.ino() });
    this.touch(target);
    this.touchParent(target);
    return this;
  }

  file(target: string, content: string, nlink = 1n, mode = 0o644n): this {
    this.nodes.set(target, {
      type: "file",
      ino: this.ino(),
      content: new TextEncoder().encode(content),
      nlink,
      mode,
    });
    this.touch(target);
    this.touchParent(target);
    return this;
  }

  symlink(target: string, to: string): this {
    this.nodes.set(target, { type: "link", ino: this.ino(), target: to });
    this.touch(target);
    this.touchParent(target);
    return this;
  }

  fifo(target: string): this {
    this.nodes.set(target, { type: "fifo", ino: this.ino() });
    this.touch(target);
    this.touchParent(target);
    return this;
  }

  /** Another spelling of `to`, which resolves to it. */
  alias(spelling: string, to: string): this {
    this.aliases.set(spelling, to);
    return this;
  }

  /** The content of a file, as text. */
  text(target: string): string | null {
    const node = this.nodes.get(target);
    return node === undefined || node.type !== "file"
      ? null
      : new TextDecoder().decode(node.content);
  }

  /**
   * Changes a folder into a link to `to` in place, or a link back into a
   * folder (`to` null), with the same file number, as a junction set on an
   * empty folder on Windows: only its own change time moves.
   */
  convert(target: string, to: string | null): void {
    const node = this.nodes.get(target);
    if (node === undefined) {
      throw new Error("nothing to convert");
    }
    this.nodes.set(
      target,
      to === null
        ? { type: "dir", ino: node.ino }
        : { type: "link", ino: node.ino, target: to },
    );
    this.touch(target);
  }

  on(operation: Operation, nth: number, hook: () => void): void {
    this.hooks.set(`${operation}:${nth}`, hook);
  }

  /** The identity of a folder as a link records it, without a call. */
  identity(target: string): { dev: string; ino: string } {
    const real = this.resolve(target, true);
    const node = this.nodes.get(real);
    if (node === undefined) {
      throw fsError("ENOENT");
    }
    const stat = this.statOf(node, real);
    return { dev: String(stat.dev), ino: String(stat.ino) };
  }

  private ino(): bigint {
    this.nextIno += 1n;
    return this.nextIno;
  }

  private enter(operation: Operation, target: string): void {
    const count = (this.counts.get(operation) ?? 0) + 1;
    this.counts.set(operation, count);
    this.calls.push([operation, target]);
    this.hooks.get(`${operation}:${count}`)?.();
    this.beforeEach?.(operation, target);
    const code = this.failWith.get(`${operation}:${target}`);
    if (code !== undefined) {
      throw fsError(code);
    }
  }

  /** The real path, following links; the last one only with `follow`. */
  private resolve(target: string, follow: boolean, depth = 0): string {
    if (depth > 40) {
      throw fsError("ELOOP");
    }
    const parts = target.split("/").filter((part) => part !== "");
    let current = "/";
    for (const [index, part] of parts.entries()) {
      const next = current === "/" ? `/${part}` : `${current}/${part}`;
      const key = this.aliases.get(next) ?? next;
      const node = this.nodes.get(key);
      if (node === undefined) {
        throw fsError("ENOENT");
      }
      const last = index === parts.length - 1;
      if (node.type === "link" && (!last || follow)) {
        current = this.resolve(node.target, true, depth + 1);
        continue;
      }
      if (!last && node.type !== "dir") {
        throw fsError("ENOTDIR");
      }
      current = key;
    }
    return current;
  }

  private statOf(node: Node, at: string): ToolFileStat {
    const kind: ToolFileKind =
      node.type === "dir"
        ? "directory"
        : node.type === "file"
          ? "file"
          : node.type === "link"
            ? "link"
            : "other";
    return {
      kind,
      dev: this.devs.get(at) ?? 1n,
      ino: node.ino,
      nlink: node.type === "file" ? node.nlink : 1n,
      size: node.type === "file" ? BigInt(node.content.length) : 0n,
      ctime: this.noChangeTimes
        ? 0n
        : (this.ctimes.get(node.ino) ?? this.origin),
      mode: node.type === "file" ? node.mode : 0o755n,
    };
  }

  async realpath(target: string): Promise<string> {
    this.enter("realpath", target);
    return this.resolve(target, true);
  }

  async lstat(target: string): Promise<ToolFileStat> {
    this.enter("lstat", target);
    const real = this.resolve(target, false);
    const node = this.nodes.get(real);
    if (node === undefined) {
      throw fsError("ENOENT");
    }
    return this.statOf(node, real);
  }

  async create(target: string): Promise<ToolWriteHandle> {
    this.enter("create", target);
    const parent = parentOf(target);
    if (parent === null) {
      throw fsError("EISDIR");
    }
    const real = `${this.resolve(parent, true)}/${nameOf(target)}`;
    if (this.nodes.get(real) !== undefined || this.aliases.has(real)) {
      // `O_CREAT | O_EXCL`: an entry that is there is never opened, a link
      // included.
      throw fsError("EEXIST");
    }
    const node: Node = {
      type: "file",
      ino: this.ino(),
      content: new Uint8Array(),
      nlink: 1n,
      mode: 0o666n,
    };
    this.nodes.set(real, node);
    this.touch(real);
    this.touchParent(real);
    return {
      stat: async () => {
        const stat = this.statOf(node, real);
        return this.handleStat === null ? stat : this.handleStat(stat);
      },
      write: async (bytes: Uint8Array) => {
        this.enter("write", target);
        const wanted = bytes.length;
        const count =
          this.writeCount === null ? wanted : this.writeCount(wanted);
        const taken = bytes.subarray(0, Math.max(0, Math.min(count, wanted)));
        const grown = new Uint8Array(node.content.length + taken.length);
        grown.set(node.content);
        grown.set(taken, node.content.length);
        if (node.type === "file") {
          node.content = grown;
        }
        return count;
      },
      sync: async () => {
        this.enter("sync", target);
      },
      chmod: async (mode: bigint) => {
        this.enter("chmod", target);
        if (node.type === "file") {
          node.mode = mode & 0o7777n;
        }
      },
      close: async () => undefined,
    };
  }

  async mkdir(target: string): Promise<void> {
    this.enter("mkdir", target);
    const parent = parentOf(target);
    if (parent === null) {
      throw fsError("EEXIST");
    }
    const real = `${this.resolve(parent, true)}/${nameOf(target)}`;
    if (this.nodes.get(real) !== undefined) {
      throw fsError("EEXIST");
    }
    this.nodes.set(real, { type: "dir", ino: this.ino() });
    this.touch(real);
    this.touchParent(real);
  }

  async rename(from: string, to: string): Promise<void> {
    this.enter("rename", from);
    const fromReal = this.resolve(from, false);
    const node = this.nodes.get(fromReal);
    if (node === undefined) {
      throw fsError("ENOENT");
    }
    const parent = parentOf(to);
    if (parent === null) {
      throw fsError("EBUSY");
    }
    const toReal = `${this.resolve(parent, true)}/${nameOf(to)}`;
    const held = this.nodes.get(toReal);
    if (held !== undefined) {
      if (node.type === "dir" && held.type !== "dir") {
        throw fsError("ENOTDIR");
      }
      if (node.type !== "dir" && held.type === "dir") {
        throw fsError("EISDIR");
      }
      if (node.type === "dir") {
        for (const key of this.nodes.keys()) {
          if (key.startsWith(`${toReal}/`)) {
            throw fsError("ENOTEMPTY");
          }
        }
      }
      // A file over a file, and a folder over an empty folder, are replaced
      // without a word, which is why a move reads the destination again
      // right before it and moves a file by `link`.
    }
    for (const [key, held2] of [...this.nodes]) {
      if (key === fromReal || key.startsWith(`${fromReal}/`)) {
        this.nodes.delete(key);
        this.nodes.set(toReal + key.slice(fromReal.length), held2);
      }
    }
    this.touchParent(fromReal);
    this.touchParent(toReal);
  }

  async link(from: string, to: string): Promise<void> {
    this.enter("link", from);
    const node = this.nodes.get(this.resolve(from, false));
    if (node === undefined) {
      throw fsError("ENOENT");
    }
    if (node.type === "dir") {
      throw fsError("EPERM");
    }
    const parent = parentOf(to);
    if (parent === null) {
      throw fsError("EEXIST");
    }
    const real = `${this.resolve(parent, true)}/${nameOf(to)}`;
    if (this.nodes.get(real) !== undefined || this.aliases.has(real)) {
      // `linkat` never replaces what is at the new name.
      throw fsError("EEXIST");
    }
    if (node.type === "file") {
      node.nlink += 1n;
    }
    this.nodes.set(real, node);
    this.touchParent(real);
  }

  async unlink(target: string): Promise<void> {
    this.enter("unlink", target);
    const real = this.resolve(target, false);
    const node = this.nodes.get(real);
    if (node === undefined) {
      throw fsError("ENOENT");
    }
    if (node.type === "dir") {
      throw fsError("EISDIR");
    }
    if (node.type === "file" && node.nlink > 1n) {
      node.nlink -= 1n;
    }
    this.nodes.delete(real);
    this.touchParent(real);
  }

  async rmdir(target: string): Promise<void> {
    this.enter("rmdir", target);
    const real = this.resolve(target, false);
    const node = this.nodes.get(real);
    if (node === undefined) {
      throw fsError("ENOENT");
    }
    if (node.type !== "dir") {
      throw fsError("ENOTDIR");
    }
    for (const key of this.nodes.keys()) {
      if (key.startsWith(`${real}/`)) {
        throw fsError("ENOTEMPTY");
      }
    }
    this.nodes.delete(real);
    this.touchParent(real);
  }

  /**
   * Opens a file to read only, as `edit_file` reads the file that it
   * changes: a link at the last name is never followed (`O_NOFOLLOW`), and
   * the handle reads the content that the file holds while it is open.
   */
  async open(target: string): Promise<ToolFileHandle> {
    this.enter("open", target);
    const real = this.resolve(target, false);
    const node = this.nodes.get(real);
    if (node === undefined) {
      throw fsError("ENOENT");
    }
    if (node.type === "link") {
      throw fsError("ELOOP");
    }
    if (node.type !== "file") {
      throw fsError("EISDIR");
    }
    return {
      stat: async () => {
        const stat = this.statOf(node, real);
        return this.openStat === null ? stat : this.openStat(stat);
      },
      realPath: async () => this.openedPath ?? undefined,
      read: async (buffer: Uint8Array, position: number) => {
        this.enter("read", target);
        const taken = node.content.subarray(position, position + buffer.length);
        buffer.set(taken);
        return taken.length;
      },
      close: async () => undefined,
    };
  }

  /**
   * The entries of a folder, at most `limit` of them: `move_path` reads them
   * to decide the deny list over the tree that a move of a folder carries.
   */
  async readdir(
    target: string,
    limit: number,
  ): Promise<{
    readonly entries: readonly ToolDirectoryEntry[];
    readonly more: boolean;
  }> {
    this.enter("readdir", target);
    const real = this.resolve(target, true);
    const node = this.nodes.get(real);
    if (node === undefined) {
      throw fsError("ENOENT");
    }
    if (node.type !== "dir") {
      throw fsError("ENOTDIR");
    }
    const prefix = real === "/" ? "/" : `${real}/`;
    const entries: ToolDirectoryEntry[] = [];
    for (const [key, held] of this.nodes) {
      if (!key.startsWith(prefix)) {
        continue;
      }
      const rest = key.slice(prefix.length);
      if (rest === "" || rest.includes("/")) {
        continue;
      }
      entries.push({ name: rest, kind: this.statOf(held, key).kind });
    }
    return { entries: entries.slice(0, limit), more: entries.length > limit };
  }
}

const ROOT = "/work/repo";

/** A repository with a Git folder, hidden files, and a folder beside it. */
function repository(): FakeFiles {
  return new FakeFiles()
    .dir("/work")
    .dir(ROOT)
    .dir(`${ROOT}/.git`)
    .dir(`${ROOT}/.git/hooks`)
    .file(`${ROOT}/.git/config`, "[core]")
    .file(`${ROOT}/.env`, "TOKEN=secret")
    .dir(`${ROOT}/src`)
    .file(`${ROOT}/src/index.ts`, "export const a = 1;\n")
    .file(`${ROOT}/README.md`, "# Repo\n")
    .dir("/work/outside")
    .file("/work/outside/secret.txt", "outside secret");
}

/** The fake file system of each tool, which records the folder's identity. */
const fakeOf = new WeakMap<Tool, FakeFiles>();

/** The fake's own calls, as a plain file system that a test may override. */
function delegate(files: FakeFiles): WriteToolFileSystem {
  return {
    realpath: (target) => files.realpath(target),
    lstat: (target) => files.lstat(target),
    create: (target) => files.create(target),
    mkdir: (target) => files.mkdir(target),
    rename: (from, to) => files.rename(from, to),
    link: (from, to) => files.link(from, to),
    unlink: (target) => files.unlink(target),
    rmdir: (target) => files.rmdir(target),
    open: (target) => files.open(target),
    readdir: (target, limit) => files.readdir(target, limit),
  };
}

function toolsOf(
  files: FakeFiles,
  tempName?: () => string,
  overrides: Partial<WriteToolFileSystem> = {},
) {
  const tools = createWriteTools({
    files: { ...delegate(files), ...overrides },
    pathApi: path.posix,
    now: () => files.now,
    sleep: async (ms: number) => {
      files.sleeps.push(ms);
      files.now += ms;
      files.onSleep?.();
    },
    ...(tempName === undefined ? {} : { tempName }),
  });
  for (const tool of tools) {
    fakeOf.set(tool, files);
  }
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  return {
    tools,
    write: byName.get(WRITE_TOOL_NAMES.writeFile) as Tool,
    edit: byName.get(WRITE_TOOL_NAMES.editFile) as Tool,
    makeDirectory: byName.get(WRITE_TOOL_NAMES.createDirectory) as Tool,
    remove: byName.get(WRITE_TOOL_NAMES.deletePath) as Tool,
    move: byName.get(WRITE_TOOL_NAMES.movePath) as Tool,
  };
}

type Identity = { dev: string; ino: string };

/** Runs a tool as the dispatcher does. */
async function runTool(
  tool: Tool,
  input: unknown,
  options: {
    folder?: string;
    signal?: AbortSignal;
    identity?: Identity;
  } = {},
): Promise<ToolRunOutcome> {
  const parsed = tool.parse(input);
  if (!parsed.ok) {
    throw new Error("invalid input");
  }
  const folder = options.folder ?? ROOT;
  const files = fakeOf.get(tool) as FakeFiles;
  if (files.settleBeforeRun) {
    files.now += 10_000;
  }
  return parsed.run({
    folder,
    folderIdentity: options.identity ?? files.identity(folder),
    signal: options.signal ?? new AbortController().signal,
  });
}

function refusal(reason: string) {
  return { ok: false, code: "path_refused", reason };
}

const DENIED = { ok: false, code: "path_denied" };

test("the write tools need repo.write, take their own input, and declare a path subject", () => {
  const files = repository();
  const { tools } = toolsOf(files);
  expect(
    tools.map((tool) => [tool.name, tool.capability, tool.subject]),
  ).toEqual([
    ["write_file", "repo.write", "path"],
    ["edit_file", "repo.write", "path"],
    ["create_directory", "repo.write", "path"],
    ["delete_path", "repo.write", "path"],
    ["move_path", "repo.write", "path"],
  ]);
  const { write, edit, makeDirectory, remove, move } = toolsOf(files);
  // The subject of the record before the action is the path that the call
  // names, and for a move the destination.
  expect(write.parse({ path: "src/a.ts", content: "a" })).toMatchObject({
    ok: true,
    path: "src/a.ts",
    subject: { ok: true, text: "src/a.ts" },
  });
  // An edit names the path and two texts; its subject is the path alone,
  // neither the text it replaces nor the text it puts there.
  expect(
    edit.parse({ path: "src/a.ts", old_text: "a", new_text: "b" }),
  ).toMatchObject({
    ok: true,
    path: "src/a.ts",
    subject: { ok: true, text: "src/a.ts" },
  });
  for (const input of [
    { path: "a" },
    { path: "a", old_text: "a" },
    { path: "a", new_text: "b" },
    { path: "a", old_text: 1, new_text: "b" },
    { path: "a", old_text: "a", new_text: "b", extra: 1 },
    { path: "a", content: "a" },
  ]) {
    expect(edit.parse(input).ok, JSON.stringify(input)).toBe(false);
  }
  expect(move.parse({ from: "src/a.ts", to: "src/b.ts" })).toMatchObject({
    ok: true,
    path: "src/b.ts",
    subject: { ok: true, text: "src/b.ts" },
  });
  for (const input of [
    {},
    { path: 1 },
    { path: "a" },
    { path: "a", content: 1 },
    { path: "a", content: "a", extra: 1 },
    null,
  ]) {
    expect(write.parse(input).ok, JSON.stringify(input)).toBe(false);
  }
  for (const tool of [makeDirectory, remove]) {
    expect(tool.parse({ path: "a" }).ok).toBe(true);
    for (const input of [{}, { path: 1 }, { path: "a", extra: 1 }, "a"]) {
      expect(tool.parse(input).ok, tool.name).toBe(false);
    }
  }
  for (const input of [
    { from: "a" },
    { to: "b" },
    { from: "a", to: 1 },
    { from: "a", to: "b", extra: 1 },
  ]) {
    expect(move.parse(input).ok, JSON.stringify(input)).toBe(false);
  }
});

test("write_file creates a file, replaces one, and writes a hidden name", async () => {
  const files = repository();
  const { write } = toolsOf(files);
  expect(await runTool(write, { path: "src/new.ts", content: "a\n" })).toEqual({
    ok: true,
    result: { path: "src/new.ts", bytes: 2, created: true },
  });
  expect(files.text(`${ROOT}/src/new.ts`)).toBe("a\n");
  expect(
    await runTool(write, { path: "src/new.ts", content: "longer\n" }),
  ).toEqual({
    ok: true,
    result: { path: "src/new.ts", bytes: 7, created: false },
  });
  expect(files.text(`${ROOT}/src/new.ts`)).toBe("longer\n");
  // A hidden name is written (Project Manager decision of 2026-12-07).
  expect(
    await runTool(write, { path: ".gitignore", content: "node_modules\n" }),
  ).toMatchObject({ ok: true, result: { path: ".gitignore", created: true } });
  expect(files.text(`${ROOT}/.gitignore`)).toBe("node_modules\n");
  // Nothing is left behind: the temporary file is renamed, never kept.
  const temporary = [...files.nodes.keys()].filter((key) =>
    key.includes(WRITE_TOOL_LIMITS.tempPrefix),
  );
  expect(temporary).toEqual([]);
});

test("a write is all or nothing: the old content stands until the rename, and a failed rename leaves neither a changed file nor a temporary one", async () => {
  const files = repository();
  const temp = `${WRITE_TOOL_LIMITS.tempPrefix}test.tmp`;
  const { write } = toolsOf(files, () => temp);
  const seen: (string | null)[] = [];
  files.on("rename", 1, () => {
    // Right before the rename: the file still holds its old content, and the
    // whole new content is in the temporary file beside it.
    seen.push(files.text(`${ROOT}/src/index.ts`));
    seen.push(files.text(`${ROOT}/src/${temp}`));
  });
  expect(
    await runTool(write, { path: "src/index.ts", content: "new\n" }),
  ).toMatchObject({ ok: true, result: { created: false } });
  expect(seen).toEqual(["export const a = 1;\n", "new\n"]);
  expect(files.text(`${ROOT}/src/index.ts`)).toBe("new\n");

  const failing = repository();
  const tools = toolsOf(failing, () => temp);
  failing.failWith.set(`rename:${ROOT}/src/${temp}`, "EPERM");
  expect(
    await runTool(tools.write, { path: "src/index.ts", content: "new\n" }),
  ).toEqual({ ok: false, code: "write_failed" });
  expect(failing.text(`${ROOT}/src/index.ts`)).toBe("export const a = 1;\n");
  expect(failing.nodes.has(`${ROOT}/src/${temp}`)).toBe(false);
});

test("edit_file replaces the one place where old_text stands, in a file larger than the content a write takes, and deletes with an empty new_text", async () => {
  const files = repository();
  const { write, edit } = toolsOf(files);
  expect(
    await runTool(edit, {
      path: "src/index.ts",
      old_text: "const a = 1;",
      new_text: "const a = 2;",
    }),
  ).toEqual({ ok: true, result: { path: "src/index.ts", bytes: 20 } });
  expect(files.text(`${ROOT}/src/index.ts`)).toBe("export const a = 2;\n");

  // A file that `write_file` cannot write at all, which is what the tool is
  // for: its content is larger than the write tools' content bound, and
  // smaller than the read tools' own ceiling, which bounds an edit.
  const big = `${"x".repeat(WRITE_TOOL_LIMITS.maxContentBytes)}\nmarker\n`;
  files.file(`${ROOT}/src/big.ts`, big);
  expect(await runTool(write, { path: "src/big.ts", content: big })).toEqual({
    ok: false,
    code: "content_too_large",
  });
  expect(
    await runTool(edit, {
      path: "src/big.ts",
      old_text: "marker",
      new_text: "found",
    }),
  ).toEqual({
    ok: true,
    result: { path: "src/big.ts", bytes: big.length - 1 },
  });
  expect(files.text(`${ROOT}/src/big.ts`)).toBe(big.replace("marker", "found"));

  // An empty `new_text` deletes the text that `old_text` names.
  expect(
    await runTool(edit, {
      path: "README.md",
      old_text: "# Repo\n",
      new_text: "",
    }),
  ).toEqual({ ok: true, result: { path: "README.md", bytes: 0 } });
  expect(files.text(`${ROOT}/README.md`)).toBe("");

  // Nothing is left behind: the temporary file is renamed, never kept.
  expect(
    [...files.nodes.keys()].filter((key) =>
      key.includes(WRITE_TOOL_LIMITS.tempPrefix),
    ),
  ).toEqual([]);
});

test("edit_file refuses old_text that stands nowhere and old_text that stands in more than one place, and the file is left as it is", async () => {
  const files = repository();
  const { edit } = toolsOf(files);
  files.file(`${ROOT}/src/twice.ts`, "const a = 1;\nconst a = 1;\n");
  const before = files.text(`${ROOT}/src/twice.ts`);

  expect(
    await runTool(edit, {
      path: "src/index.ts",
      old_text: "const b = 2;",
      new_text: "const b = 3;",
    }),
  ).toEqual({ ok: false, code: "text_not_found" });
  expect(files.text(`${ROOT}/src/index.ts`)).toBe("export const a = 1;\n");

  expect(
    await runTool(edit, {
      path: "src/twice.ts",
      old_text: "const a = 1;",
      new_text: "const a = 2;",
    }),
  ).toEqual({ ok: false, code: "text_not_unique" });
  expect(files.text(`${ROOT}/src/twice.ts`)).toBe(before);

  // Two places that overlap are two places: `aa` stands twice in `aaa`.
  files.file(`${ROOT}/src/aaa.ts`, "aaa");
  expect(
    await runTool(edit, { path: "src/aaa.ts", old_text: "aa", new_text: "b" }),
  ).toEqual({ ok: false, code: "text_not_unique" });
  expect(files.text(`${ROOT}/src/aaa.ts`)).toBe("aaa");

  // Nothing was written at all: no temporary file was even created.
  expect(files.calls.map(([operation]) => operation)).not.toContain("create");
});

test("edit_file names a file that is there, holds text, and is not longer than the read tools' ceiling", async () => {
  const files = repository();
  const { edit } = toolsOf(files);
  const text = { old_text: "a", new_text: "b" };
  // Nothing is there, and an edit never creates a file.
  expect(await runTool(edit, { path: "src/missing.ts", ...text })).toEqual({
    ok: false,
    code: "not_found",
  });
  expect(files.nodes.has(`${ROOT}/src/missing.ts`)).toBe(false);
  // A folder, and a file that holds no text, hold no text to replace.
  expect(await runTool(edit, { path: "src", ...text })).toEqual({
    ok: false,
    code: "not_a_file",
  });
  files.file(`${ROOT}/src/binary.bin`, "a\u0000b");
  expect(await runTool(edit, { path: "src/binary.bin", ...text })).toEqual({
    ok: false,
    code: "not_a_file",
  });
  expect(files.text(`${ROOT}/src/binary.bin`)).toBe("a\u0000b");

  // One byte over the ceiling is refused, and the file is not read whole.
  const limit = WRITE_TOOL_LIMITS.maxEditedBytes;
  files.file(`${ROOT}/src/huge.txt`, "z".repeat(limit + 1));
  expect(
    await runTool(edit, { path: "src/huge.txt", old_text: "z", new_text: "y" }),
  ).toEqual({ ok: false, code: "content_too_large" });
  expect(files.text(`${ROOT}/src/huge.txt`)?.length).toBe(limit + 1);

  // A file at the ceiling is edited, and an edit that would grow it past the
  // ceiling is refused: the tool never leaves a file that `read_file` could
  // not read back.
  files.file(`${ROOT}/src/full.txt`, `${"y".repeat(limit - 1)}z`);
  expect(
    await runTool(edit, {
      path: "src/full.txt",
      old_text: "z",
      new_text: "zz",
    }),
  ).toEqual({ ok: false, code: "content_too_large" });
  expect(
    await runTool(edit, { path: "src/full.txt", old_text: "z", new_text: "" }),
  ).toEqual({ ok: true, result: { path: "src/full.txt", bytes: limit - 1 } });
});

test("an edit whose old_text is empty, or whose text holds a lone surrogate, is refused and reads nothing", async () => {
  const files = repository();
  const { edit } = toolsOf(files);
  for (const input of [
    { path: "src/index.ts", old_text: "", new_text: "a" },
    { path: "src/index.ts", old_text: "\ud800", new_text: "a" },
    { path: "src/index.ts", old_text: "a", new_text: "\udc00" },
  ]) {
    expect(await runTool(edit, input), JSON.stringify(input)).toEqual({
      ok: false,
      code: "invalid_input",
    });
  }
  expect(files.calls).toEqual([]);
  expect(files.text(`${ROOT}/src/index.ts`)).toBe("export const a = 1;\n");
});

test("edit_file refuses a link and a hard link at the path, and a path that leaves the repository", async () => {
  const files = repository();
  files
    .symlink(`${ROOT}/src/link.ts`, "/work/outside/secret.txt")
    .file(`${ROOT}/src/shared.ts`, "shared\n", 2n);
  const { edit } = toolsOf(files);
  const text = { old_text: "s", new_text: "S" };
  // A link at the leaf is never followed, created, or replaced.
  expect(await runTool(edit, { path: "src/link.ts", ...text })).toEqual(
    refusal("alias"),
  );
  expect(files.text("/work/outside/secret.txt")).toBe("outside secret");
  // A file with another name, which may lie outside the repository.
  expect(await runTool(edit, { path: "src/shared.ts", ...text })).toEqual(
    refusal("hard_link"),
  );
  expect(files.text(`${ROOT}/src/shared.ts`)).toBe("shared\n");
  // A folder of the path that is a link.
  files.symlink(`${ROOT}/away`, "/work/outside");
  expect(await runTool(edit, { path: "away/secret.txt", ...text })).toEqual(
    refusal("changed"),
  );
  expect(
    await runTool(edit, { path: "../outside/secret.txt", ...text }),
  ).toEqual(refusal("dot_dot"));
  expect(files.text("/work/outside/secret.txt")).toBe("outside secret");
});

test("a file that changes or is deleted between the read and the rename is neither overwritten with an edit of what it held before nor put back", async () => {
  const files = repository();
  const { edit } = toolsOf(files);
  // Somebody else writes the file in place after the edit read it and
  // before the rename, which the change time of the file itself shows.
  files.on("create", 1, () => {
    const node = files.nodes.get(`${ROOT}/src/index.ts`);
    if (node !== undefined && node.type === "file") {
      node.content = new TextEncoder().encode("export const a = 9;\n");
      files.now += 1_000;
      files.touch(`${ROOT}/src/index.ts`);
    }
  });
  expect(
    await runTool(edit, {
      path: "src/index.ts",
      old_text: "a = 1",
      new_text: "a = 2",
    }),
  ).toEqual(refusal("changed"));
  // The other write stands, and no temporary file is left behind.
  expect(files.text(`${ROOT}/src/index.ts`)).toBe("export const a = 9;\n");
  expect(
    [...files.nodes.keys()].filter((key) =>
      key.includes(WRITE_TOOL_LIMITS.tempPrefix),
    ),
  ).toEqual([]);

  // The same for a file that is gone when the rename would happen: the edit
  // refuses and never puts the file back, because a rename would create it
  // again with the content that the file held before it was deleted.
  const removed = repository();
  const second = toolsOf(removed);
  removed.on("create", 1, () => {
    removed.nodes.delete(`${ROOT}/src/index.ts`);
    removed.now += 1_000;
    removed.touch(`${ROOT}/src`);
  });
  expect(
    await runTool(second.edit, {
      path: "src/index.ts",
      old_text: "a = 1",
      new_text: "a = 2",
    }),
  ).toEqual(refusal("changed"));
  expect(removed.nodes.has(`${ROOT}/src/index.ts`)).toBe(false);
  expect(
    [...removed.nodes.keys()].filter((key) =>
      key.includes(WRITE_TOOL_LIMITS.tempPrefix),
    ),
  ).toEqual([]);
});

test("every path of the write deny list is refused, for each tool, and stays readable", async () => {
  const files = repository();
  files
    .dir(`${ROOT}/.githooks`)
    .file(`${ROOT}/.githooks/pre-commit`, "#!/bin/sh\n")
    .dir(`${ROOT}/.husky`)
    .dir(`${ROOT}/.vscode`)
    .file(`${ROOT}/.vscode/tasks.json`, "{}")
    .file(`${ROOT}/.vscode/settings.json`, "{}")
    .dir(`${ROOT}/.devcontainer`)
    .dir(`${ROOT}/.github`)
    .dir(`${ROOT}/.github/workflows`)
    .file(`${ROOT}/.github/workflows/ci.yml`, "name: ci\n")
    .file(`${ROOT}/package.json`, "{}")
    .dir(`${ROOT}/apps`)
    .file(`${ROOT}/apps/package.json`, "{}");
  const { write, edit, makeDirectory, remove, move } = toolsOf(files);
  const denied = [
    ".githooks/pre-commit",
    ".githooks/new-hook",
    ".husky/pre-commit",
    ".vscode/tasks.json",
    ".vscode/launch.json",
    ".devcontainer/devcontainer.json",
    ".devcontainer.json",
    ".github/workflows/ci.yml",
    ".github/workflows/new.yml",
    ".github/actions/setup/action.yml",
    "package.json",
    "apps/package.json",
    // The paths of the Project Manager's decision of 2026-12-14.
    ".claude/settings.json",
    "apps/.claude/settings.json",
    ".github/CODEOWNERS",
    "scripts/check-text.mjs",
    "scripts/new.mjs",
    ".circleci/config.yml",
    "Makefile",
    "Dockerfile",
    ".gitlab-ci.yml",
    "eslint.config.mjs",
    "vitest.config.ts",
    "vite.config.ts",
    ".mocharc.json",
    "docker-compose.yml",
    "apps/eslint.config.mjs",
  ];
  for (const target of denied) {
    expect(
      await runTool(write, { path: target, content: "x" }),
      target,
    ).toEqual(DENIED);
    expect(
      await runTool(edit, { path: target, old_text: "x", new_text: "y" }),
      target,
    ).toEqual(DENIED);
    expect(await runTool(makeDirectory, { path: target }), target).toEqual(
      DENIED,
    );
    expect(await runTool(remove, { path: target }), target).toEqual(DENIED);
    expect(
      await runTool(move, { from: "README.md", to: target }),
      target,
    ).toEqual(DENIED);
    expect(
      await runTool(move, { from: target, to: "kept.txt" }),
      target,
    ).toEqual(DENIED);
  }
  // `.npmrc` is on the deny list and on the secret list, which the lexical
  // rules check first.
  expect(await runTool(write, { path: ".npmrc", content: "x" })).toEqual(
    refusal("secret_path"),
  );
  // The Git folder is refused by the name rules, as it is for a read.
  expect(
    await runTool(write, { path: ".git/hooks/pre-commit", content: "x" }),
  ).toEqual(refusal("git"));
  // Nothing on the list was written, created, or deleted.
  expect(files.text(`${ROOT}/.githooks/pre-commit`)).toBe("#!/bin/sh\n");
  expect(files.text(`${ROOT}/.github/workflows/ci.yml`)).toBe("name: ci\n");
  expect(files.nodes.has(`${ROOT}/package.json`)).toBe(true);
  expect(files.calls.map(([operation]) => operation)).not.toContain("create");
  // The folders beside the list stay writable.
  expect(
    await runTool(write, { path: ".vscode/settings.json", content: "{}\n" }),
  ).toMatchObject({ ok: true });
  expect(
    await runTool(write, { path: ".github/dependabot.yml", content: "v: 2\n" }),
  ).toMatchObject({ ok: true });
  // A file whose name only begins or ends like a denied one is written.
  expect(
    await runTool(write, { path: "tsconfig.json", content: "{}\n" }),
  ).toMatchObject({ ok: true });
  expect(
    await runTool(write, { path: "Dockerfile.dev", content: "FROM a\n" }),
  ).toMatchObject({ ok: true });
  expect(
    await runTool(write, {
      path: "eslint.configuration.md",
      content: "# notes\n",
    }),
  ).toMatchObject({ ok: true });
});

test("an ancestor named by a Windows short name is refused by the rules over its real path", async () => {
  const files = repository();
  // `GIT~1` is another spelling of `.git`: the name rules let it through,
  // because they compare one exact lower-cased segment.
  files.alias(`${ROOT}/GIT~1`, `${ROOT}/.git`);
  files.alias(`${ROOT}/ENV~1`, `${ROOT}/.env`);
  files.dir(`${ROOT}/.githooks`).alias(`${ROOT}/GITHOO~1`, `${ROOT}/.githooks`);
  const { write, makeDirectory, remove, move } = toolsOf(files);
  expect(
    await runTool(write, { path: "GIT~1/hooks/pre-commit", content: "x" }),
  ).toEqual(refusal("git"));
  expect(await runTool(makeDirectory, { path: "GIT~1/hooks/new" })).toEqual(
    refusal("git"),
  );
  expect(await runTool(remove, { path: "GIT~1/config" })).toEqual(
    refusal("git"),
  );
  expect(
    await runTool(move, { from: "README.md", to: "GIT~1/hooks/x" }),
  ).toEqual(refusal("git"));
  // A short name of a folder of the deny list is denied over its real path.
  expect(
    await runTool(write, { path: "GITHOO~1/pre-commit", content: "x" }),
  ).toEqual(DENIED);
  // A short name of the leaf itself names an entry that is there, so its own
  // real path refuses it (`alias`), as it does for a read.
  expect(await runTool(write, { path: "ENV~1", content: "x" })).toEqual(
    refusal("alias"),
  );
  // The same for a delete, which would otherwise remove the secret file
  // that the short name resolves to.
  expect(await runTool(remove, { path: "ENV~1" })).toEqual(refusal("alias"));
  expect(files.text(`${ROOT}/.env`)).toBe("TOKEN=secret");
  expect(files.nodes.has(`${ROOT}/.git/hooks/pre-commit`)).toBe(false);
});

test("a link, a hard link, and a path that leaves the repository are refused", async () => {
  const files = repository();
  files
    .symlink(`${ROOT}/out`, "/work/outside")
    .symlink(`${ROOT}/inside`, `${ROOT}/src`)
    .symlink(`${ROOT}/note.txt`, `${ROOT}/README.md`)
    .file(`${ROOT}/src/shared.ts`, "shared", 2n);
  const { write, makeDirectory, remove, move } = toolsOf(files);
  // A folder link, out of the repository and inside it alike.
  for (const target of ["out/new.txt", "inside/new.txt"]) {
    expect(
      await runTool(write, { path: target, content: "x" }),
      target,
    ).toEqual(refusal("changed"));
  }
  // A link at the leaf is never followed, replaced, or deleted.
  expect(await runTool(write, { path: "note.txt", content: "x" })).toEqual(
    refusal("alias"),
  );
  expect(await runTool(remove, { path: "note.txt" })).toEqual(refusal("alias"));
  expect(await runTool(move, { from: "note.txt", to: "moved.txt" })).toEqual(
    refusal("alias"),
  );
  expect(await runTool(makeDirectory, { path: "out" })).toEqual(
    refusal("alias"),
  );
  // A link that names nothing is still a link: it is never written or
  // deleted, and its own refusal says so.
  files.symlink(`${ROOT}/broken.txt`, `${ROOT}/missing.txt`);
  expect(await runTool(write, { path: "broken.txt", content: "x" })).toEqual(
    refusal("alias"),
  );
  expect(await runTool(remove, { path: "broken.txt" })).toEqual(
    refusal("alias"),
  );
  expect(files.nodes.has(`${ROOT}/broken.txt`)).toBe(true);
  // A file with another hard link may have that other name outside.
  expect(await runTool(write, { path: "src/shared.ts", content: "x" })).toEqual(
    refusal("hard_link"),
  );
  expect(await runTool(remove, { path: "src/shared.ts" })).toEqual(
    refusal("hard_link"),
  );
  expect(files.text(`${ROOT}/src/shared.ts`)).toBe("shared");
  expect(files.text(`${ROOT}/README.md`)).toBe("# Repo\n");
  expect(files.nodes.has("/work/outside/new.txt")).toBe(false);
});

test("a secret path and the repository's own folder are refused", async () => {
  const files = repository();
  const { write, edit, makeDirectory, remove, move } = toolsOf(files);
  for (const target of [".env", ".env.local", "src/id_rsa", "config/.npmrc"]) {
    expect(
      await runTool(write, { path: target, content: "x" }),
      target,
    ).toEqual(refusal("secret_path"));
    expect(
      await runTool(edit, { path: target, old_text: "T", new_text: "t" }),
      target,
    ).toEqual(refusal("secret_path"));
    expect(await runTool(remove, { path: target }), target).toEqual(
      refusal("secret_path"),
    );
  }
  expect(files.text(`${ROOT}/.env`)).toBe("TOKEN=secret");
  // `.env.example` is published on purpose, so it is written.
  expect(
    await runTool(write, { path: ".env.example", content: "TOKEN=\n" }),
  ).toMatchObject({ ok: true });
  // The repository's folder itself is no write target.
  expect(await runTool(write, { path: ".", content: "x" })).toEqual(DENIED);
  expect(
    await runTool(edit, { path: ".", old_text: "x", new_text: "y" }),
  ).toEqual(DENIED);
  expect(await runTool(makeDirectory, { path: "." })).toEqual(DENIED);
  expect(await runTool(remove, { path: "." })).toEqual(DENIED);
  expect(await runTool(move, { from: ".", to: "moved" })).toEqual(DENIED);
  expect(await runTool(move, { from: "README.md", to: "." })).toEqual(DENIED);
});

test("the content is text of at most the bound, and a lone surrogate is refused", async () => {
  const files = repository();
  const { write } = toolsOf(files);
  const exact = "a".repeat(WRITE_TOOL_LIMITS.maxContentBytes);
  expect(
    await runTool(write, { path: "src/exact.txt", content: exact }),
  ).toMatchObject({
    ok: true,
    result: { bytes: WRITE_TOOL_LIMITS.maxContentBytes },
  });
  expect(
    await runTool(write, { path: "src/over.txt", content: `${exact}a` }),
  ).toEqual({ ok: false, code: "content_too_large" });
  // A character counts in bytes of UTF-8, not in code units.
  expect(
    await runTool(write, {
      path: "src/over.txt",
      content: "é".repeat(WRITE_TOOL_LIMITS.maxContentBytes / 2 + 1),
    }),
  ).toEqual({ ok: false, code: "content_too_large" });
  expect(
    await runTool(write, { path: "src/lone.txt", content: "a\ud800b" }),
  ).toEqual({ ok: false, code: "invalid_input" });
  expect(files.nodes.has(`${ROOT}/src/over.txt`)).toBe(false);
  expect(files.nodes.has(`${ROOT}/src/lone.txt`)).toBe(false);
});

test("create_directory creates one folder below a folder that is there", async () => {
  const files = repository();
  const { makeDirectory } = toolsOf(files);
  expect(await runTool(makeDirectory, { path: "src/sub" })).toEqual({
    ok: true,
    result: { path: "src/sub", created: true },
  });
  expect(files.nodes.get(`${ROOT}/src/sub`)?.type).toBe("dir");
  // A folder that is already there is the answer of this call too.
  expect(await runTool(makeDirectory, { path: "src/sub" })).toEqual({
    ok: true,
    result: { path: "src/sub", created: false },
  });
  // A folder of a folder that is not there is not created.
  expect(await runTool(makeDirectory, { path: "src/one/two" })).toEqual({
    ok: false,
    code: "not_found",
  });
  expect(files.nodes.has(`${ROOT}/src/one`)).toBe(false);
  // A file of that name is not a folder.
  expect(await runTool(makeDirectory, { path: "README.md" })).toEqual({
    ok: false,
    code: "not_a_directory",
  });
  // A write to a path whose parent is a file, not a folder.
  const { write } = toolsOf(files);
  expect(
    await runTool(write, { path: "README.md/new.txt", content: "x" }),
  ).toEqual(refusal("changed"));
});

test("delete_path deletes a file and an empty folder, and never a folder with entries", async () => {
  const files = repository();
  files.dir(`${ROOT}/empty`).fifo(`${ROOT}/pipe`);
  const { remove } = toolsOf(files);
  expect(await runTool(remove, { path: "README.md" })).toEqual({
    ok: true,
    result: { path: "README.md", kind: "file" },
  });
  expect(files.nodes.has(`${ROOT}/README.md`)).toBe(false);
  expect(await runTool(remove, { path: "empty" })).toEqual({
    ok: true,
    result: { path: "empty", kind: "directory" },
  });
  expect(files.nodes.has(`${ROOT}/empty`)).toBe(false);
  expect(await runTool(remove, { path: "src" })).toEqual({
    ok: false,
    code: "not_empty",
  });
  expect(files.nodes.get(`${ROOT}/src`)?.type).toBe("dir");
  expect(await runTool(remove, { path: "gone.txt" })).toEqual({
    ok: false,
    code: "not_found",
  });
  // Neither a file nor a folder.
  expect(await runTool(remove, { path: "pipe" })).toEqual({
    ok: false,
    code: "not_a_file",
  });
  expect(files.nodes.has(`${ROOT}/pipe`)).toBe(true);
});

test("move_path moves a file and a folder inside the repository and never overwrites", async () => {
  const files = repository();
  const { move } = toolsOf(files);
  expect(await runTool(move, { from: "README.md", to: "docs.md" })).toEqual({
    ok: true,
    result: { from: "README.md", to: "docs.md", kind: "file" },
  });
  expect(files.text(`${ROOT}/docs.md`)).toBe("# Repo\n");
  expect(files.nodes.has(`${ROOT}/README.md`)).toBe(false);
  expect(await runTool(move, { from: "src", to: "lib" })).toEqual({
    ok: true,
    result: { from: "src", to: "lib", kind: "directory" },
  });
  expect(files.text(`${ROOT}/lib/index.ts`)).toBe("export const a = 1;\n");
  // Nothing is overwritten, and a move of itself is a destination that is
  // there.
  expect(await runTool(move, { from: "docs.md", to: "docs.md" })).toEqual({
    ok: false,
    code: "exists",
  });
  files.file(`${ROOT}/other.md`, "other");
  expect(await runTool(move, { from: "docs.md", to: "other.md" })).toEqual({
    ok: false,
    code: "exists",
  });
  expect(files.text(`${ROOT}/other.md`)).toBe("other");
  expect(await runTool(move, { from: "gone.md", to: "new.md" })).toEqual({
    ok: false,
    code: "not_found",
  });
  // A destination whose folder is not there is not created.
  expect(await runTool(move, { from: "docs.md", to: "deep/new.md" })).toEqual({
    ok: false,
    code: "not_found",
  });
  expect(files.text(`${ROOT}/docs.md`)).toBe("# Repo\n");
});

test("a move of a folder is decided over the tree it carries: a prepared folder never becomes .github", async () => {
  // The sequence of the security review of 2026-12-09, which answered `ok`
  // at every step and left `.github/workflows/evil.yml` with chosen content.
  const files = repository();
  files
    .dir(`${ROOT}/.github`)
    .dir(`${ROOT}/.github/workflows`)
    .file(`${ROOT}/.github/workflows/ci.yml`, "name: ci\n");
  const { write, makeDirectory, move } = toolsOf(files);
  expect(await runTool(makeDirectory, { path: "staging" })).toMatchObject({
    ok: true,
  });
  expect(
    await runTool(makeDirectory, { path: "staging/workflows" }),
  ).toMatchObject({ ok: true });
  expect(
    await runTool(write, {
      path: "staging/workflows/evil.yml",
      content: "on: push\n",
    }),
  ).toMatchObject({ ok: true });
  // The folder that holds the real workflows is not moved out of the list's
  // reach: the deny list runs over the source's segments and the tree too.
  expect(await runTool(move, { from: ".github", to: "gh-away" })).toEqual(
    DENIED,
  );
  expect(files.text(`${ROOT}/.github/workflows/ci.yml`)).toBe("name: ci\n");
  expect(files.nodes.has(`${ROOT}/gh-away`)).toBe(false);
  // With `.github` still there, the prepared folder has nowhere to land.
  expect(await runTool(move, { from: "staging", to: ".github" })).toEqual({
    ok: false,
    code: "exists",
  });
  expect(files.nodes.has(`${ROOT}/.github/workflows/evil.yml`)).toBe(false);
});

test("a folder is never moved to the name of a nested rule's parent, at the top level or deeper", async () => {
  // One move is enough in a repository that has no `.github` of its own, and
  // the same holds once the real one has been moved away by other means.
  for (const content of ["workflows", "tasks.json"]) {
    const files = repository();
    files
      .dir(`${ROOT}/sub`)
      .dir(`${ROOT}/staging`)
      .dir(`${ROOT}/gh-away`)
      .dir(`${ROOT}/gh-away/workflows`)
      .file(`${ROOT}/gh-away/workflows/ci.yml`, "name: ci\n");
    if (content === "workflows") {
      files
        .dir(`${ROOT}/staging/workflows`)
        .file(`${ROOT}/staging/workflows/evil.yml`, "on: push\n");
    } else {
      files.file(`${ROOT}/staging/${content}`, "{}");
    }
    const { move } = toolsOf(files);
    for (const to of [".github", ".vscode", "sub/.github", "sub/.vscode"]) {
      expect(
        await runTool(move, { from: "staging", to }),
        `${content} ${to}`,
      ).toEqual(DENIED);
      expect(files.nodes.has(`${ROOT}/${to}`)).toBe(false);
    }
    // The same folder goes to a name that no rule names.
    expect(await runTool(move, { from: "staging", to: "sub/staged" })).toEqual({
      ok: true,
      result: { from: "staging", to: "sub/staged", kind: "directory" },
    });
  }
});

test("a deep tree that holds a denied name is not moved, and a tree without one is", async () => {
  const files = repository();
  files
    .dir(`${ROOT}/bundle`)
    .dir(`${ROOT}/bundle/a`)
    .dir(`${ROOT}/bundle/a/b`)
    .dir(`${ROOT}/bundle/a/b/c`)
    .file(`${ROOT}/bundle/a/b/c/package.json`, "{}")
    .file(`${ROOT}/bundle/a/keep.ts`, "export const a = 1;\n");
  const { move } = toolsOf(files);
  expect(await runTool(move, { from: "bundle", to: "moved" })).toEqual(DENIED);
  expect(files.nodes.has(`${ROOT}/moved`)).toBe(false);
  expect(files.text(`${ROOT}/bundle/a/b/c/package.json`)).toBe("{}");

  const plain = repository();
  plain
    .dir(`${ROOT}/bundle`)
    .dir(`${ROOT}/bundle/a`)
    .file(`${ROOT}/bundle/a/index.ts`, "export const a = 1;\n")
    // A link inside the tree is never followed, and its own name is decided.
    .symlink(`${ROOT}/bundle/out`, "/work/outside");
  expect(
    await runTool(toolsOf(plain).move, { from: "bundle", to: "moved" }),
  ).toMatchObject({ ok: true });
  expect(plain.text(`${ROOT}/moved/a/index.ts`)).toBe("export const a = 1;\n");
});

test("a moved tree that cannot be read whole is refused", async () => {
  const files = repository();
  files.dir(`${ROOT}/big`);
  for (let count = 0; count <= WRITE_TOOL_LIMITS.maxMovedEntries; count += 1) {
    files.file(`${ROOT}/big/f${count}.txt`, "x");
  }
  const { move } = toolsOf(files);
  expect(await runTool(move, { from: "big", to: "moved" })).toEqual(DENIED);
  expect(files.nodes.has(`${ROOT}/moved`)).toBe(false);

  // A folder of the tree that cannot be read leaves the tree undecided.
  const failing = repository();
  failing.dir(`${ROOT}/tree`).dir(`${ROOT}/tree/sub`);
  failing.failWith.set(`readdir:${ROOT}/tree/sub`, "EACCES");
  expect(
    await runTool(toolsOf(failing).move, { from: "tree", to: "moved" }),
  ).toEqual(DENIED);
  expect(failing.nodes.has(`${ROOT}/moved`)).toBe(false);
});

test("a destination that appears after the resolution is not overwritten", async () => {
  // The resolution read the destination, and several awaits came after it.
  // The security review of 2026-12-09 created the destination inside that
  // window and lost it: a rename replaces a file on POSIX and on Windows.
  const files = repository();
  const { move } = toolsOf(files);
  let seen = 0;
  files.beforeEach = (operation, target) => {
    if (operation === "lstat" && target === `${ROOT}/docs.md`) {
      seen += 1;
      if (seen === 2) {
        files.file(`${ROOT}/docs.md`, "mine");
      }
    }
  };
  expect(await runTool(move, { from: "README.md", to: "docs.md" })).toEqual({
    ok: false,
    code: "exists",
  });
  expect(files.text(`${ROOT}/docs.md`)).toBe("mine");
  expect(files.text(`${ROOT}/README.md`)).toBe("# Repo\n");
});

test("the kernel itself refuses a destination that appears right before the move", async () => {
  // The window that is left after the check: a file is moved by `link`,
  // which fails with `EEXIST` instead of replacing what is there.
  const files = repository();
  const linked = toolsOf(files, undefined, {
    link: async (from: string, to: string) => {
      files.file(`${ROOT}/docs.md`, "mine");
      return files.link(from, to);
    },
  });
  expect(
    await runTool(linked.move, { from: "README.md", to: "docs.md" }),
  ).toEqual({ ok: false, code: "exists" });
  expect(files.text(`${ROOT}/docs.md`)).toBe("mine");
  expect(files.text(`${ROOT}/README.md`)).toBe("# Repo\n");

  // A rename in the same window replaces the file without a word, which is
  // why a file is not moved by a rename.
  const renamed = repository();
  const direct = toolsOf(renamed, undefined, {
    link: async (from: string, to: string) => {
      renamed.file(`${ROOT}/docs.md`, "mine");
      return renamed.rename(from, to);
    },
  });
  expect(
    await runTool(direct.move, { from: "README.md", to: "docs.md" }),
  ).toMatchObject({ ok: true });
  expect(renamed.text(`${ROOT}/docs.md`)).toBe("# Repo\n");

  // A folder in the same window: the kernel refuses a rename over a file.
  const folder = repository();
  const tools = toolsOf(folder, undefined, {
    rename: async (from: string, to: string) => {
      folder.file(`${ROOT}/lib`, "mine");
      return folder.rename(from, to);
    },
  });
  expect(await runTool(tools.move, { from: "src", to: "lib" })).toEqual({
    ok: false,
    code: "exists",
  });
  expect(folder.text(`${ROOT}/lib`)).toBe("mine");
  expect(folder.text(`${ROOT}/src/index.ts`)).toBe("export const a = 1;\n");
});

test("a move whose second step fails leaves the file at its own path only", async () => {
  // The new name holds the very file of the source, so it is taken away
  // again when the source cannot be removed.
  const files = repository();
  const { move } = toolsOf(files, undefined, {
    unlink: async (target: string) => {
      if (target === `${ROOT}/README.md`) {
        throw Object.assign(new Error("EPERM: a path of the fake"), {
          code: "EPERM",
        });
      }
      return files.unlink(target);
    },
  });
  expect(await runTool(move, { from: "README.md", to: "docs.md" })).toEqual({
    ok: false,
    code: "write_failed",
  });
  expect(files.text(`${ROOT}/README.md`)).toBe("# Repo\n");
  expect(files.nodes.has(`${ROOT}/docs.md`)).toBe(false);
});

test("a folder is not moved into itself, and nothing is renamed", async () => {
  const files = repository();
  const { move } = toolsOf(files);
  expect(await runTool(move, { from: "src", to: "src/inner" })).toEqual({
    ok: false,
    code: "write_failed",
  });
  expect(files.calls.map(([operation]) => operation)).not.toContain("rename");
  expect(files.nodes.has(`${ROOT}/src/inner`)).toBe(false);
  expect(files.text(`${ROOT}/src/index.ts`)).toBe("export const a = 1;\n");
});

test("a file that is replaced keeps its permission bits", async () => {
  const files = repository();
  files.file(`${ROOT}/run.sh`, "#!/bin/sh\n", 1n, 0o755n);
  files.file(`${ROOT}/private.txt`, "mine", 1n, 0o600n);
  const { write } = toolsOf(files);
  const modeOf = (target: string) =>
    (files.nodes.get(target) as { mode: bigint }).mode;
  expect(
    await runTool(write, { path: "run.sh", content: "#!/bin/sh\necho hi\n" }),
  ).toMatchObject({ ok: true });
  expect(modeOf(`${ROOT}/run.sh`)).toBe(0o755n);
  expect(
    await runTool(write, { path: "private.txt", content: "other" }),
  ).toMatchObject({ ok: true });
  expect(modeOf(`${ROOT}/private.txt`)).toBe(0o600n);
  // A file that is new takes the mode of the create, which the system's
  // `umask` narrows.
  expect(await runTool(write, { path: "new.txt", content: "x" })).toMatchObject(
    { ok: true },
  );
  expect(modeOf(`${ROOT}/new.txt`)).toBe(0o666n);

  // A mode that cannot be set leaves the old file and no temporary one.
  const failing = repository();
  failing.file(`${ROOT}/run.sh`, "#!/bin/sh\n", 1n, 0o755n);
  const temp = `${WRITE_TOOL_LIMITS.tempPrefix}test.tmp`;
  failing.failWith.set(`chmod:${ROOT}/${temp}`, "EPERM");
  expect(
    await runTool(toolsOf(failing, () => temp).write, {
      path: "run.sh",
      content: "x",
    }),
  ).toEqual({ ok: false, code: "write_failed" });
  expect(failing.text(`${ROOT}/run.sh`)).toBe("#!/bin/sh\n");
  expect(failing.nodes.has(`${ROOT}/${temp}`)).toBe(false);
});

test("a folder swapped between the checks and the action refuses the call, and nothing is written", async () => {
  const files = repository();
  const { write } = toolsOf(files);
  // The folder of the path becomes a link to the folder outside right after
  // the check before the action.
  files.on("create", 1, () => {
    files.nodes.delete(`${ROOT}/src`);
    files.symlink(`${ROOT}/src`, "/work/outside");
  });
  expect(await runTool(write, { path: "src/new.ts", content: "x" })).toEqual(
    refusal("changed"),
  );
  expect(files.nodes.has("/work/outside/new.ts")).toBe(false);

  // A folder of the path that changes its change time while the action runs:
  // the write happened, and the call says so (`changed`).
  const moved = repository();
  const tools = toolsOf(moved);
  moved.on("rename", 1, () => {
    moved.now += 5_000;
    moved.file(`${ROOT}/beside.txt`, "beside");
  });
  expect(
    await runTool(tools.write, { path: "src/new.ts", content: "x" }),
  ).toEqual(refusal("changed"));
  expect(moved.text(`${ROOT}/src/new.ts`)).toBe("x");
});

test("the repository's folder must still be the folder that the link recorded", async () => {
  const files = repository();
  const { write } = toolsOf(files);
  expect(
    await runTool(
      write,
      { path: "src/new.ts", content: "x" },
      { identity: { dev: "1", ino: "999" } },
    ),
  ).toEqual(refusal("changed"));
  expect(
    await runTool(
      write,
      { path: "src/new.ts", content: "x" },
      { identity: { dev: "nonsense", ino: "1" } },
    ),
  ).toEqual(refusal("changed"));
  // The folder replaced between its own check and its real path.
  const replaced = repository();
  const second = toolsOf(replaced);
  let swapped = false;
  replaced.beforeEach = (operation, target) => {
    if (operation === "realpath" && target === ROOT && !swapped) {
      swapped = true;
      replaced.nodes.set(ROOT, { type: "dir", ino: 9_999n });
    }
  };
  expect(
    await runTool(second.write, { path: "src/new.ts", content: "x" }),
  ).toEqual(refusal("changed"));

  // The folder itself behind a link.
  const linked = repository();
  linked.symlink("/work/link", ROOT);
  const tools = toolsOf(linked);
  expect(
    await runTool(
      tools.write,
      { path: "src/new.ts", content: "x" },
      { folder: "/work/link", identity: linked.identity("/work/link") },
    ),
  ).toEqual(refusal("changed"));
  expect(files.nodes.has(`${ROOT}/src/new.ts`)).toBe(false);
});

test("a file or folder on another device is refused", async () => {
  const files = repository();
  files.devs.set(`${ROOT}/src`, 7n);
  const { write, makeDirectory } = toolsOf(files);
  expect(await runTool(write, { path: "src/new.ts", content: "x" })).toEqual(
    refusal("other_device"),
  );
  expect(await runTool(makeDirectory, { path: "src/sub" })).toEqual(
    refusal("other_device"),
  );
  // A temporary file that lands on another device, which only its `fstat`
  // shows.
  const mounted = repository();
  const tools = toolsOf(mounted);
  mounted.handleStat = (stat) => ({ ...stat, dev: 9n });
  expect(
    await runTool(tools.write, { path: "src/new.ts", content: "x" }),
  ).toEqual(refusal("other_device"));
  expect(mounted.nodes.has(`${ROOT}/src/new.ts`)).toBe(false);
  const temporary = [...mounted.nodes.keys()].filter((key) =>
    key.includes(WRITE_TOOL_LIMITS.tempPrefix),
  );
  expect(temporary).toEqual([]);
});

test("a folder of the path that keeps changing refuses the call without writing", async () => {
  const files = repository();
  const { write } = toolsOf(files);
  // Every attempt sees the folder's change time within the margin: the
  // folder changed in the step of the clock in which the attempt starts.
  files.settleBeforeRun = false;
  files.now += 10_000;
  files.file(`${ROOT}/src/noise.txt`, "noise");
  files.onSleep = () => {
    files.file(`${ROOT}/src/noise-${files.now}.txt`, "noise");
  };
  const outcome = await runTool(write, { path: "src/new.ts", content: "x" });
  expect(outcome).toEqual(refusal("unsettled"));
  expect(files.sleeps.length).toBe(2);
  expect(files.nodes.has(`${ROOT}/src/new.ts`)).toBe(false);
  expect(files.calls.map(([operation]) => operation)).not.toContain("create");
});

test("a file system without change times refuses a write", async () => {
  const files = repository();
  files.noChangeTimes = true;
  const { write } = toolsOf(files);
  expect(await runTool(write, { path: "src/new.ts", content: "x" })).toEqual({
    ok: false,
    code: "read_failed",
  });
  expect(files.nodes.has(`${ROOT}/src/new.ts`)).toBe(false);
});

test("a temporary name that the rules refuse, or that is not one name, is never used", async () => {
  const files = repository();
  const { write } = toolsOf(files, () => ".git");
  expect(await runTool(write, { path: "src/new.ts", content: "x" })).toEqual({
    ok: false,
    code: "write_failed",
  });
  expect(files.calls.map(([operation]) => operation)).not.toContain("create");
  expect(files.nodes.has(`${ROOT}/src/new.ts`)).toBe(false);

  // The segment rules say nothing about a separator, so the name must also
  // be one name: it would otherwise name a file in another folder, which the
  // rules and the deny list were never asked about.
  const deeper = repository();
  deeper.dir(`${ROOT}/src/sub`);
  const name = `sub/${WRITE_TOOL_LIMITS.tempPrefix}test.tmp`;
  expect(
    await runTool(toolsOf(deeper, () => name).write, {
      path: "src/new.ts",
      content: "x",
    }),
  ).toEqual({ ok: false, code: "write_failed" });
  expect(deeper.calls.map(([operation]) => operation)).not.toContain("create");
  expect(deeper.nodes.has(`${ROOT}/src/new.ts`)).toBe(false);
  expect(deeper.nodes.has(`${ROOT}/src/${name}`)).toBe(false);
});

test("an abort stops a write before it starts", async () => {
  const files = repository();
  const { write } = toolsOf(files);
  const controller = new AbortController();
  controller.abort();
  expect(
    await runTool(
      write,
      { path: "src/new.ts", content: "x" },
      { signal: controller.signal },
    ),
  ).toEqual({ ok: false, code: "aborted" });
  expect(files.calls).toEqual([]);

  const during = repository();
  const tools = toolsOf(during);
  const second = new AbortController();
  during.on("create", 1, () => second.abort());
  expect(
    await runTool(
      tools.write,
      { path: "src/new.ts", content: "x" },
      { signal: second.signal },
    ),
  ).toEqual({ ok: false, code: "aborted" });
  // The temporary file is removed again.
  expect(
    [...during.nodes.keys()].filter((key) =>
      key.includes(WRITE_TOOL_LIMITS.tempPrefix),
    ),
  ).toEqual([]);
  expect(during.nodes.has(`${ROOT}/src/new.ts`)).toBe(false);
});

test("a write that the file system cannot finish answers write_failed", async () => {
  const files = repository();
  const temp = `${WRITE_TOOL_LIMITS.tempPrefix}test.tmp`;
  const { write } = toolsOf(files, () => temp);
  files.writeCount = () => 0;
  expect(await runTool(write, { path: "src/new.ts", content: "x" })).toEqual({
    ok: false,
    code: "write_failed",
  });
  expect(files.nodes.has(`${ROOT}/src/${temp}`)).toBe(false);

  const failing = repository();
  const tools = toolsOf(failing, () => temp);
  failing.failWith.set(`sync:${ROOT}/src/${temp}`, "EIO");
  expect(
    await runTool(tools.write, { path: "src/new.ts", content: "x" }),
  ).toEqual({ ok: false, code: "write_failed" });
  expect(failing.nodes.has(`${ROOT}/src/${temp}`)).toBe(false);
});

test("an ancestor spelled another way, or one whose real path leaves the repository, is refused", async () => {
  const files = repository();
  // `SRC` is another spelling of `src`, as a volume that ignores case gives
  // it: the name rules and the deny list pass, and the real path of the
  // leaf's folder is not the path that the call named (`alias`).
  files.alias(`${ROOT}/SRC`, `${ROOT}/src`);
  // An ancestor that resolves to a folder outside the repository.
  files.alias(`${ROOT}/escape`, "/work/outside");
  const { write, makeDirectory } = toolsOf(files);
  expect(await runTool(write, { path: "SRC/new.ts", content: "x" })).toEqual(
    refusal("alias"),
  );
  expect(await runTool(makeDirectory, { path: "SRC/sub" })).toEqual(
    refusal("alias"),
  );
  expect(
    await runTool(write, { path: "escape/new.txt", content: "x" }),
  ).toEqual(refusal("outside"));
  expect(files.nodes.has("/work/outside/new.txt")).toBe(false);
  expect(files.nodes.has(`${ROOT}/src/new.ts`)).toBe(false);
});

test("what is at the leaf must lie on the repository's device", async () => {
  const files = repository();
  files.devs.set(`${ROOT}/README.md`, 7n);
  const { write, remove, move } = toolsOf(files);
  expect(await runTool(write, { path: "README.md", content: "x" })).toEqual(
    refusal("other_device"),
  );
  expect(await runTool(remove, { path: "README.md" })).toEqual(
    refusal("other_device"),
  );
  expect(await runTool(move, { from: "README.md", to: "moved.md" })).toEqual(
    refusal("other_device"),
  );
  expect(files.text(`${ROOT}/README.md`)).toBe("# Repo\n");
});

test("a temporary file that is not a plain new file of its own refuses the write", async () => {
  const files = repository();
  const tools = toolsOf(files);
  // A created file that reports a second hard link.
  files.handleStat = (stat) => ({ ...stat, nlink: 2n });
  expect(
    await runTool(tools.write, { path: "src/new.ts", content: "x" }),
  ).toEqual({ ok: false, code: "write_failed" });
  expect(files.nodes.has(`${ROOT}/src/new.ts`)).toBe(false);

  // A create that the file system refuses.
  const refused = repository();
  const temp = `${WRITE_TOOL_LIMITS.tempPrefix}test.tmp`;
  const second = toolsOf(refused, () => temp);
  refused.failWith.set(`create:${ROOT}/src/${temp}`, "EACCES");
  expect(
    await runTool(second.write, { path: "src/new.ts", content: "x" }),
  ).toEqual({ ok: false, code: "write_failed" });
  expect(refused.nodes.has(`${ROOT}/src/new.ts`)).toBe(false);
});

test("a folder swapped between the resolution and the action refuses the call before anything is created", async () => {
  const files = repository();
  const { write } = toolsOf(files);
  let seen = 0;
  files.beforeEach = (operation, target) => {
    if (operation === "lstat" && target === `${ROOT}/src`) {
      seen += 1;
      // The second `lstat` of the folder is the check right before the
      // action: the folder became a link to the folder outside.
      if (seen === 2) {
        files.convert(`${ROOT}/src`, "/work/outside");
      }
    }
  };
  expect(await runTool(write, { path: "src/new.ts", content: "x" })).toEqual(
    refusal("changed"),
  );
  // Nothing was created at all, inside the repository or outside it.
  expect(files.calls.map(([operation]) => operation)).not.toContain("create");
  expect(files.nodes.has("/work/outside/new.ts")).toBe(false);
});

test("a folder of the path that changes while the content is written refuses the write", async () => {
  const files = repository();
  const { write } = toolsOf(files);
  files.on("write", 1, () => {
    // A folder above the leaf's own folder gets a new change time, which the
    // action did not cause.
    files.file(`${ROOT}/beside.txt`, "beside");
  });
  expect(
    await runTool(write, { path: "src/index.ts", content: "new\n" }),
  ).toEqual(refusal("changed"));
  expect(files.text(`${ROOT}/src/index.ts`)).toBe("export const a = 1;\n");
  expect(
    [...files.nodes.keys()].filter((key) =>
      key.includes(WRITE_TOOL_LIMITS.tempPrefix),
    ),
  ).toEqual([]);
});

test("a folder that appears at the leaf while the content is written is not replaced", async () => {
  const files = repository();
  const { write } = toolsOf(files);
  files.on("write", 1, () => {
    files.dir(`${ROOT}/src/new.ts`);
  });
  expect(await runTool(write, { path: "src/new.ts", content: "x" })).toEqual({
    ok: false,
    code: "not_a_file",
  });
  expect(files.nodes.get(`${ROOT}/src/new.ts`)?.type).toBe("dir");
  expect(
    [...files.nodes.keys()].filter((key) =>
      key.includes(WRITE_TOOL_LIMITS.tempPrefix),
    ),
  ).toEqual([]);
});

test("a folder that appears at the leaf of create_directory between the check and the action refuses the call", async () => {
  const files = repository();
  const { makeDirectory } = toolsOf(files);
  files.on("mkdir", 1, () => {
    files.dir(`${ROOT}/src/sub`);
  });
  expect(await runTool(makeDirectory, { path: "src/sub" })).toEqual(
    refusal("changed"),
  );
});

test("a file system that answers success without doing the work is seen", async () => {
  // A rename that does not move the file: the leaf is not the file that the
  // write created.
  const notRenamed = repository();
  const write = toolsOf(notRenamed, undefined, {
    rename: async () => undefined,
  }).write;
  expect(await runTool(write, { path: "src/new.ts", content: "x" })).toEqual(
    refusal("changed"),
  );
  expect(notRenamed.nodes.has(`${ROOT}/src/new.ts`)).toBe(false);

  // A folder that is not created.
  const notMade = repository();
  const makeDirectory = toolsOf(notMade, undefined, {
    mkdir: async () => undefined,
  }).makeDirectory;
  expect(await runTool(makeDirectory, { path: "src/sub" })).toEqual(
    refusal("changed"),
  );
  expect(notMade.nodes.has(`${ROOT}/src/sub`)).toBe(false);

  // A file that is not deleted.
  const notDeleted = repository();
  const remove = toolsOf(notDeleted, undefined, {
    unlink: async () => undefined,
  }).remove;
  expect(await runTool(remove, { path: "README.md" })).toEqual(
    refusal("changed"),
  );
  expect(notDeleted.text(`${ROOT}/README.md`)).toBe("# Repo\n");

  // A folder that is not deleted.
  const keptFolder = repository();
  keptFolder.dir(`${ROOT}/empty`);
  const keep = toolsOf(keptFolder, undefined, {
    rmdir: async () => undefined,
  }).remove;
  expect(await runTool(keep, { path: "empty" })).toEqual(refusal("changed"));

  // A rename that puts another file at the path: the leaf is not the file
  // that the write created.
  const other = repository();
  const swapped = toolsOf(other, undefined, {
    rename: async (_from: string, to: string) => {
      other.file(to, "another file");
    },
  }).write;
  expect(await runTool(swapped, { path: "src/new.ts", content: "x" })).toEqual(
    refusal("changed"),
  );
  expect(other.text(`${ROOT}/src/new.ts`)).toBe("another file");

  // A mkdir that creates a file instead of a folder.
  const asFile = repository();
  const asFileTool = toolsOf(asFile, undefined, {
    mkdir: async (target: string) => {
      asFile.file(target, "not a folder");
    },
  }).makeDirectory;
  expect(await runTool(asFileTool, { path: "src/sub" })).toEqual(
    refusal("changed"),
  );

  // A link that puts another file at the new name: the destination is not
  // the file that the move named.
  const elsewhere = repository();
  const elsewhereTool = toolsOf(elsewhere, undefined, {
    link: async (_from: string, to: string) => {
      elsewhere.file(to, "another file");
    },
  }).move;
  expect(
    await runTool(elsewhereTool, { from: "README.md", to: "docs.md" }),
  ).toEqual(refusal("changed"));

  // A link that creates no new name at all: the move is seen as not done.
  const notLinked = repository();
  const notLinkedTool = toolsOf(notLinked, undefined, {
    link: async () => undefined,
  }).move;
  expect(
    await runTool(notLinkedTool, { from: "README.md", to: "docs.md" }),
  ).toEqual(refusal("changed"));
  expect(notLinked.nodes.has(`${ROOT}/docs.md`)).toBe(false);

  // An unlink that leaves the source where it was: the file would then have
  // two names, which is a copy and not a move.
  const copied = repository();
  const copiedTool = toolsOf(copied, undefined, {
    unlink: async () => undefined,
  }).move;
  expect(
    await runTool(copiedTool, { from: "README.md", to: "docs.md" }),
  ).toEqual(refusal("changed"));
  expect(copied.nodes.has(`${ROOT}/README.md`)).toBe(true);

  // A second name made for the destination in the window between the
  // unlink of the source and the check, as another process can: the file
  // reached its path, but it does not have exactly one name there, so the
  // move is not answered as done.
  const shared = repository();
  const sharedTool = toolsOf(shared, undefined, {
    unlink: async (target: string) => {
      await shared.unlink(target);
      await shared.link(`${ROOT}/docs.md`, `${ROOT}/copy.md`);
    },
  }).move;
  expect(
    await runTool(sharedTool, { from: "README.md", to: "docs.md" }),
  ).toEqual(refusal("changed"));
  expect(shared.text(`${ROOT}/docs.md`)).toBe("# Repo\n");
  expect(shared.text(`${ROOT}/copy.md`)).toBe("# Repo\n");

  // A folder that is not moved.
  const notMoved = repository();
  const move = toolsOf(notMoved, undefined, {
    rename: async () => undefined,
  }).move;
  expect(await runTool(move, { from: "src", to: "lib" })).toEqual(
    refusal("changed"),
  );
  expect(notMoved.text(`${ROOT}/src/index.ts`)).toBe("export const a = 1;\n");
});

test("a folder of the path whose real path stops naming itself refuses the call", async () => {
  // While the content is written: nothing reaches the path.
  const files = repository();
  let lying = false;
  const write = toolsOf(files, undefined, {
    realpath: async (target: string) =>
      lying && target === `${ROOT}/src`
        ? "/work/outside"
        : files.realpath(target),
  }).write;
  files.on("write", 1, () => {
    lying = true;
  });
  expect(await runTool(write, { path: "src/new.ts", content: "x" })).toEqual(
    refusal("changed"),
  );
  expect(files.nodes.has(`${ROOT}/src/new.ts`)).toBe(false);

  // Only after the rename: the file is there, and the call says that the
  // path changed, because nothing can be started again after the action.
  const after = repository();
  let lyingLater = false;
  const second = toolsOf(after, undefined, {
    realpath: async (target: string) =>
      lyingLater && target === `${ROOT}/src`
        ? "/work/outside"
        : after.realpath(target),
  }).write;
  after.on("rename", 1, () => {
    lyingLater = true;
  });
  expect(await runTool(second, { path: "src/new.ts", content: "x" })).toEqual(
    refusal("changed"),
  );
  expect(after.text(`${ROOT}/src/new.ts`)).toBe("x");
});

// The records before the action, through the real dispatcher.

const RUN: HeldRun = Object.freeze({
  runId: "0192f0a0-7b3c-7d4e-8f50-000000000001",
  agentId: "0192f0a0-7b3c-7d4e-8f50-000000000002",
  hostDeviceId: "0192f0a0-7b3c-7d4e-8f50-000000000004",
  repositoryId: "0192f0a0-7b3c-7d4e-8f50-000000000009",
  providerConnectionId: null,
}) as HeldRun;

function dispatch(
  files: FakeFiles,
  record?: (entry: EnforcementRecord) => unknown,
  denied?: "no_grant",
) {
  const tools = createWriteTools({
    files,
    pathApi: path.posix,
    now: () => files.now,
  });
  const records: EnforcementRecord[] = [];
  const dispatcher = createToolDispatcher({
    registry: createToolRegistry(tools),
    resolveFolder: async (repositoryId: RepositoryId) => ({
      ok: true as const,
      repositoryId,
      folder: ROOT,
      identity: files.identity(ROOT),
    }),
    recorder: {
      record: (entry) => {
        records.push(entry);
        return (record === undefined ? undefined : record(entry)) as undefined;
      },
    },
    now: () => new Date(files.now),
  });
  const check = (request: unknown): RunActionCheck =>
    (denied === undefined
      ? { allowed: true, request, end: () => undefined }
      : { allowed: false, reason: denied }) as RunActionCheck;
  const context: ToolCallContext = {
    run: RUN,
    check,
    signal: new AbortController().signal,
  };
  files.now += 10_000;
  const call = (name: string, input: unknown): Promise<ToolCallAnswer> =>
    dispatcher.call(context, name, input);
  return { call, records };
}

test("the action is recorded before the file is written, and the call is recorded after it", async () => {
  const files = repository();
  const whenRecorded: boolean[] = [];
  const { call, records } = dispatch(files, () => {
    // What the file system holds while each record is written.
    whenRecorded.push(files.nodes.has(`${ROOT}/src/new.ts`));
    return undefined;
  });
  const answer = await call(WRITE_TOOL_NAMES.writeFile, {
    path: "src/new.ts",
    content: "a\n",
  });
  expect(answer).toMatchObject({ ok: true, tool: "write_file" });
  expect(records.map((entry) => entry.kind)).toEqual([
    "tool_action_started",
    "tool_call_allowed",
  ]);
  expect(records[0]).toMatchObject({
    kind: "tool_action_started",
    tool: "write_file",
    capability: "repo.write",
    subjectKind: "path",
    subject: "src/new.ts",
  });
  expect(records[1]).toMatchObject({
    kind: "tool_call_allowed",
    tool: "write_file",
    capability: "repo.write",
    path: "src/new.ts",
    result: "ok",
  });
  // The file was not there when the action was recorded, and was there when
  // its call was recorded.
  expect(whenRecorded).toEqual([false, true]);
  expect(files.text(`${ROOT}/src/new.ts`)).toBe("a\n");
});

test("a write to a file whose name holds a format character happens, and its action's record holds the name escaped", async () => {
  const files = repository();
  const { call, records } = dispatch(files);
  // A Persian file name with the zero-width non-joiner (Project Manager
  // decision of 2026-12-23): no longer refused with `record_failed`.
  const name = "src/\u0646\u0627\u0645\u0647\u200c\u0647\u0627.md";
  const answer = await call(WRITE_TOOL_NAMES.writeFile, {
    path: name,
    content: "a\n",
  });
  expect(answer).toMatchObject({ ok: true, tool: "write_file" });
  // The file has its own name, the character included.
  expect(files.text(`${ROOT}/${name}`)).toBe("a\n");
  expect(records[0]).toMatchObject({
    kind: "tool_action_started",
    tool: "write_file",
    subjectKind: "path",
    subject: "src/\u0646\u0627\u0645\u0647<200C>\u0647\u0627.md",
    subjectTruncated: false,
    subjectEscaped: true,
  });
  // The call's record holds no path, as for any path with a format
  // character (`recordablePath`).
  expect(records[1]).toMatchObject({
    kind: "tool_call_allowed",
    tool: "write_file",
    path: null,
    result: "ok",
  });
});

test("a write whose record cannot be written does not happen", async () => {
  const files = repository();
  const { call, records } = dispatch(files, (entry) => {
    if (entry.kind === "tool_action_started") {
      throw new Error("the record cannot be written");
    }
    return undefined;
  });
  expect(
    await call(WRITE_TOOL_NAMES.writeFile, {
      path: "src/new.ts",
      content: "a\n",
    }),
  ).toEqual({ ok: false, code: "record_failed" });
  expect(files.nodes.has(`${ROOT}/src/new.ts`)).toBe(false);
  // Nothing ran, so nothing is recorded as a result either.
  expect(records.map((entry) => entry.kind)).toEqual(["tool_action_started"]);
  expect(files.calls).toEqual([]);

  // The same for each of the other three tools.
  for (const [name, input] of [
    [
      WRITE_TOOL_NAMES.editFile,
      { path: "README.md", old_text: "# Repo", new_text: "# Changed" },
    ],
    [WRITE_TOOL_NAMES.createDirectory, { path: "src/sub" }],
    [WRITE_TOOL_NAMES.deletePath, { path: "README.md" }],
    [WRITE_TOOL_NAMES.movePath, { from: "README.md", to: "docs.md" }],
  ] as const) {
    const fresh = repository();
    const run = dispatch(fresh, (entry) => {
      if (entry.kind === "tool_action_started") {
        throw new Error("the record cannot be written");
      }
      return undefined;
    });
    expect(await run.call(name, input), name).toEqual({
      ok: false,
      code: "record_failed",
    });
    expect(fresh.calls, name).toEqual([]);
    expect(fresh.text(`${ROOT}/README.md`), name).toBe("# Repo\n");
    expect(fresh.nodes.has(`${ROOT}/src/sub`), name).toBe(false);
  }
});

test("a refused write is recorded with its result, and no answer holds the repository's folder", async () => {
  const files = repository();
  const { call, records } = dispatch(files);
  expect(
    await call(WRITE_TOOL_NAMES.writeFile, {
      path: ".githooks/pre-commit",
      content: "x",
    }),
  ).toEqual({ ok: false, code: "path_denied" });
  expect(records.map((entry) => entry.kind)).toEqual([
    "tool_action_started",
    "tool_call_allowed",
  ]);
  expect(records[1]).toMatchObject({
    path: ".githooks/pre-commit",
    result: "path_denied",
  });
  const answer = await call(WRITE_TOOL_NAMES.writeFile, {
    path: "src/new.ts",
    content: "a\n",
  });
  expect(JSON.stringify(answer)).not.toContain(ROOT);
});

test("an edit is recorded before the file is written, no record holds a piece of its text, and a run without repo.write never reaches the tool", async () => {
  const files = repository();
  const whenRecorded: (string | null)[] = [];
  const { call, records } = dispatch(files, () => {
    // What the file holds while each record is written.
    whenRecorded.push(files.text(`${ROOT}/src/index.ts`));
    return undefined;
  });
  expect(
    await call(WRITE_TOOL_NAMES.editFile, {
      path: "src/index.ts",
      old_text: "const a = 1;",
      new_text: "const a = 2;",
    }),
  ).toMatchObject({
    ok: true,
    tool: "edit_file",
    result: { path: "src/index.ts", bytes: 20 },
  });
  expect(records.map((entry) => entry.kind)).toEqual([
    "tool_action_started",
    "tool_call_allowed",
  ]);
  expect(records[0]).toMatchObject({
    kind: "tool_action_started",
    tool: "edit_file",
    capability: "repo.write",
    subjectKind: "path",
    subject: "src/index.ts",
  });
  expect(records[1]).toMatchObject({
    kind: "tool_call_allowed",
    tool: "edit_file",
    capability: "repo.write",
    path: "src/index.ts",
    result: "ok",
  });
  // The file still held its old content when the action was recorded, and
  // held the new one when its call was recorded.
  expect(whenRecorded).toEqual([
    "export const a = 1;\n",
    "export const a = 2;\n",
  ]);

  // A refused edit is recorded with its result, and no record of either call
  // holds the file's content, the text that was replaced, or the text that
  // was to go there.
  const twice = repository();
  twice.file(`${ROOT}/src/twice.ts`, "needle_one\nneedle_one\n");
  const refused = dispatch(twice);
  expect(
    await refused.call(WRITE_TOOL_NAMES.editFile, {
      path: "src/twice.ts",
      old_text: "needle_one",
      new_text: "needle_two",
    }),
  ).toEqual({ ok: false, code: "text_not_unique" });
  expect(refused.records[1]).toMatchObject({
    tool: "edit_file",
    path: "src/twice.ts",
    result: "text_not_unique",
  });
  expect(twice.text(`${ROOT}/src/twice.ts`)).toBe("needle_one\nneedle_one\n");
  const written = JSON.stringify([...records, ...refused.records]);
  for (const piece of ["needle", "const a", "export"]) {
    expect(written, piece).not.toContain(piece);
  }

  // Without `repo.write` the dispatcher denies the call before anything
  // runs: the file system is never touched, and a denial is the enforcement
  // point's own record, not the dispatcher's.
  const guarded = repository();
  const denied = dispatch(guarded, undefined, "no_grant");
  expect(
    await denied.call(WRITE_TOOL_NAMES.editFile, {
      path: "src/index.ts",
      old_text: "const a = 1;",
      new_text: "const a = 2;",
    }),
  ).toEqual({ ok: false, code: "denied", reason: "no_grant" });
  expect(guarded.calls).toEqual([]);
  expect(guarded.text(`${ROOT}/src/index.ts`)).toBe("export const a = 1;\n");
  expect(denied.records).toEqual([]);
});
