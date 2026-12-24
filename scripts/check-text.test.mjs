import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { afterEach, beforeEach, test } from "node:test";

const script = path.join(import.meta.dirname, "check-text.mjs");

let repository;

/** Runs a program without the settings of the person or of a hook around the test. */
function run(program, ...args) {
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)),
  );
  const result = spawnSync(program, args, {
    cwd: repository,
    encoding: "utf8",
    env: {
      ...environment,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: path.join(repository, ".git", "no-such-file"),
    },
    windowsHide: true,
  });
  assert.equal(result.error, undefined);
  return result;
}

function write(name, content) {
  writeFileSync(path.join(repository, name), content);
}

beforeEach(() => {
  repository = mkdtempSync(path.join(tmpdir(), "check-text-"));
  assert.equal(run("git", "init", "--quiet").status, 0);
  write(".gitattributes", "* text=auto eol=lf\n*.png binary\n");
});

afterEach(() => {
  rmSync(repository, { recursive: true, force: true, maxRetries: 10 });
});

test("a NUL byte is reported once, and the rest of its file is checked too", () => {
  write("a.ts", 'const a = "\0\0";\nconst b = "\0\u202e";\n');
  const { status, stderr } = run(process.execPath, script);
  assert.equal(status, 1);
  assert.deepEqual(stderr.match(/^a\.ts.*$/gm), [
    "a.ts:1:12: U+0000",
    "a.ts:2:13: U+202E",
  ]);
});

test("a text file in UTF-16 is reported, with and without a byte order mark", () => {
  write("marked.sh", Buffer.from("\ufeffecho a\n", "utf16le"));
  write("unmarked.sh", Buffer.from("echo a\n", "utf16le"));
  const { status, stderr } = run(process.execPath, script);
  assert.equal(status, 1);
  assert.deepEqual(stderr.match(/^(un)?marked\.sh.*$/gm), [
    "marked.sh: not valid UTF-8",
    "unmarked.sh:1:2: U+0000",
  ]);
});

test("a file that .gitattributes marks as binary is skipped", () => {
  write("a.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]));
  write("ğ b.png", Buffer.from([0x00, 0xff]));
  write("a.ts", "const a = 1;\n");
  const { status, stdout, stderr } = run(process.execPath, script);
  assert.equal(stderr, "");
  assert.equal(status, 0);
  assert.match(stdout, /^Checked 2 text files/);
});
