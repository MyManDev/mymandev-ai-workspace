// The replacement of the repository's folder in a command's output
// (`shell-answer.ts`), called directly, for a name that holds several runs
// of characters of U+0080 and above: the time that a text takes when it
// fails only after the runs, and the spellings that such a name is still
// replaced in. `shell-tools.test.ts` covers the replacement through the
// tool.
import { expect, test } from "vitest";
import { SHELL_FOLDER_PLACEHOLDER, shellAnswerOf } from "./shell-answer.ts";

/** A command's output after the replacement, for the folder `folder`. */
function hidden(
  folder: string,
  stdout: string,
  platform: NodeJS.Platform = "win32",
): string {
  return shellAnswerOf({
    answer: {
      exitCode: 0,
      stdout,
      stderr: "",
      truncated: false,
      result: "exited",
    },
    folders: [folder],
    platform,
    maxBytes: 1024 * 1024,
  }).stdout;
}

/**
 * A folder whose last name holds twelve runs of a character of U+0080 and
 * above, each followed by an ASCII letter that the run's own class holds:
 * the class of `ğ` holds `g`.
 */
const TWELVE_RUNS = `C:\\Users\\dev\\${"ğg".repeat(12)}`;

test("twenty lines that fail only after a name of twelve such runs are answered in under a second, and nothing is replaced", () => {
  // Sixty letters, the most that the whole name takes (forty-eight for its
  // twelve runs and one for each of its twelve `g`), and an `x` that
  // continues the name. Tried in every way that the letters can be split
  // among the runs, twenty such lines took seconds; the look-ahead in
  // front of the name refuses each of them at once.
  const text = `C:\\Users\\dev\\${"g".repeat(60)}x\n`.repeat(20);
  const started = performance.now();
  expect(hidden(TWELVE_RUNS, text)).toBe(text);
  expect(performance.now() - started).toBeLessThan(1_000);
});

test("such a name is still replaced in its own spelling, as `?`, as U+FFFD, as the letters of its best fit, and as a sibling that differs only in such letters, with as few and as many letters as its runs take", () => {
  for (const written of [
    "ğg".repeat(12),
    "?g".repeat(12),
    "\ufffdg".repeat(12),
    // The best fit, which is also a sibling whose name differs from the
    // folder's only in such letters (Project Manager decision of
    // 2026-12-24), in either case on Windows.
    "gg".repeat(12),
    "GG".repeat(12),
    // Each run written in another way.
    "ğg?g\ufffdggg".repeat(3),
    // The fewest letters and the most: one and four for each run.
    "g".repeat(24),
    "????g".repeat(12),
  ]) {
    expect(
      hidden(TWELVE_RUNS, `C:\\Users\\dev\\${written}\\src`),
      written,
    ).toBe(`${SHELL_FOLDER_PLACEHOLDER}\\src`);
    expect(hidden(TWELVE_RUNS, `"C:\\Users\\dev\\${written}"`), written).toBe(
      `"${SHELL_FOLDER_PLACEHOLDER}"`,
    );
  }
  // Fewer letters than the runs need, more than they take, and a name that
  // continues after them, are other folders.
  for (const other of [
    "g".repeat(23),
    "g".repeat(61),
    `${"ğg".repeat(12)}-old`,
    `${"gg".repeat(12)}.bak`,
  ]) {
    const text = `C:\\Users\\dev\\${other}\\src`;
    expect(hidden(TWELVE_RUNS, text), other).toBe(text);
  }
  // Where the name is not the folder's last, a separator follows it.
  expect(
    hidden(
      `${TWELVE_RUNS}\\repo`,
      `C:\\Users\\dev\\${"gg".repeat(12)}\\repo\\src`,
    ),
  ).toBe(`${SHELL_FOLDER_PLACEHOLDER}\\src`);
});

test("a natural name with such runs, `idée-réel`, is replaced in each of these spellings as before, and a name that differs from it is not", () => {
  const folder = "C:\\Users\\dev\\idée-réel";
  for (const written of [
    folder,
    "C:\\USERS\\DEV\\IDÉE-RÉEL",
    "C:/Users/dev/idée-réel",
    "\\\\?\\C:\\Users\\dev\\idée-réel",
    "C:\\Users\\dev\\id?e-r?el",
    "C:\\Users\\dev\\id\ufffde-r\ufffdel",
    "C:\\Users\\dev\\idee-reel",
    "C:\\Users\\dev\\IDEE-REEL",
    "C:\\Users\\dev\\IDE-RE~1",
  ]) {
    expect(hidden(folder, `${written}\\src`), written).toBe(
      `${SHELL_FOLDER_PLACEHOLDER}\\src`,
    );
    expect(hidden(folder, written), written).toBe(SHELL_FOLDER_PLACEHOLDER);
  }
  for (const other of [
    "C:\\Users\\dev\\idée-réel-old",
    "C:\\Users\\dev\\idee-reel.bak",
    "C:\\Users\\dev\\idée",
    "C:\\Users\\dev\\idxe-reel",
  ]) {
    expect(hidden(folder, other), other).toBe(other);
  }
});
