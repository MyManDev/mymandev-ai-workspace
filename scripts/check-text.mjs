// Fails when a text file in the repository contains characters that are invisible
// or reorder text in editors and diffs: bidirectional controls, zero-width and
// other format characters, control characters other than tab, line feed and
// carriage return, and the Unicode line and paragraph separators. It also fails
// when a text file is not valid UTF-8, and when a file that starts with a byte
// order mark on purpose has lost it. It skips only the files that .gitattributes
// marks as binary; every other file is a text file, whatever its bytes are.
// Prettier, ESLint and tsc do not report any of this.
// Run with: npm run text:check
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";
import { TextDecoder } from "node:util";

// Files that start with a UTF-8 byte order mark on purpose. A byte order mark
// anywhere else, or at the start of another file, is reported, and so is one of
// these files whose mark is missing: a tool that rewrites a file can drop the
// mark without saying so, which no other check here would report.
const BYTE_ORDER_MARK_FILES = new Set([
  ".github/CODEOWNERS",
  ".github/ISSUE_TEMPLATE/task.yml",
  ".github/pull_request_template.md",
  "CLAUDE.md",
  "CONTRIBUTING.md",
  "README.md",
  "docs/process/OWNERSHIP.md",
  "docs/process/ROADMAP.md",
  "docs/process/WORKFLOW.md",
]);

// Format characters (Cf), control characters except tab, line feed and carriage
// return, and the line and paragraph separators. Write such a character as an
// escape (for example \u202e) in source code and tests.
const FORBIDDEN = /[\p{Cf}\p{Zl}\p{Zp}]|[\p{Cc}--[\t\n\r]]/gv;

const listed = spawnSync(
  "git",
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
);
if (listed.status !== 0) {
  process.stderr.write(`git ls-files failed: ${listed.stderr}\n`);
  process.exit(2);
}

// Prints path, attribute and value for every path, each followed by a NUL byte.
const attributes = spawnSync("git", ["check-attr", "-z", "--stdin", "binary"], {
  encoding: "utf8",
  input: listed.stdout,
  maxBuffer: 64 * 1024 * 1024,
});
if (attributes.status !== 0) {
  process.stderr.write(`git check-attr failed: ${attributes.stderr}\n`);
  process.exit(2);
}
const binaryFiles = new Set();
const fields = attributes.stdout.split("\0");
for (let index = 0; index + 2 < fields.length; index += 3) {
  if (fields[index + 2] === "set") binaryFiles.add(fields[index]);
}

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const problems = [];
let checked = 0;

for (const path of new Set(listed.stdout.split("\0").filter(Boolean))) {
  if (binaryFiles.has(path)) continue;

  let bytes;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    // Deleted in the working tree but still in the index.
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      continue;
    }
    throw error;
  }
  checked += 1;

  let text;
  try {
    text = decoder.decode(bytes);
  } catch {
    problems.push(`${path}: not valid UTF-8`);
    continue;
  }

  if (BYTE_ORDER_MARK_FILES.has(path) && !text.startsWith("\ufeff")) {
    problems.push(`${path}: the byte order mark this file starts with is gone`);
  }

  let foundNul = false;
  for (const match of text.matchAll(FORBIDDEN)) {
    const character = match[0];
    const index = match.index;
    // Every second character of a file in UTF-16 can be one, so the first is enough.
    if (character === "\0") {
      if (foundNul) continue;
      foundNul = true;
    }
    if (
      index === 0 &&
      character === "\ufeff" &&
      BYTE_ORDER_MARK_FILES.has(path)
    ) {
      continue;
    }
    const before = text.slice(0, index);
    const line = before.split("\n").length;
    const column = index - before.lastIndexOf("\n");
    const code = character
      .codePointAt(0)
      ?.toString(16)
      .toUpperCase()
      .padStart(4, "0");
    problems.push(`${path}:${line}:${column}: U+${code}`);
  }
}

if (problems.length > 0) {
  process.stderr.write(
    `Text problems found:\n${problems.join("\n")}\n` +
      "Remove an invisible, bidirectional or control character, or write it as " +
      "an escape such as \\u202e. Put back a byte order mark that is gone. Save " +
      "a text file as UTF-8, and mark a new type of binary file in .gitattributes.\n",
  );
  process.exit(1);
}
process.stdout.write(
  `Checked ${checked} text files: no invisible or bidirectional characters, ` +
    `and every byte order mark in place.\n`,
);
