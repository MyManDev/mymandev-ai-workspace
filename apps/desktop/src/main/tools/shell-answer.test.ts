// The replacement of the repository's folder in a command's output
// (`shell-answer.ts`), called directly, for a name that holds several runs
// of characters of U+0080 and above: the time that a text takes when it
// fails only after the runs, or in the last of them, and the spellings that
// such a name is still replaced in. `shell-tools.test.ts` covers the
// replacement through the tool.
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
    streamsOpen: false,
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
  // among the runs, twenty such lines took seconds.
  const text = `C:\\Users\\dev\\${"g".repeat(60)}x\n`.repeat(20);
  const started = performance.now();
  expect(hidden(TWELVE_RUNS, text)).toBe(text);
  expect(performance.now() - started).toBeLessThan(1_000);
});

test("lines that could be the folder up to their end, and are not, are answered in under a second in each place where a name can be split in many ways", () => {
  // Each of these lines could be split among the runs of the name in more
  // ways than can be tried, and none of the splits is the folder: a single
  // line of any of them held the main process for about a second or more.
  // All hundred take a few milliseconds on a developer machine.
  const twelve = "ğg".repeat(12);
  // The letters that can be split in the most ways, and a whole such name.
  const letters = "g".repeat(42);
  const cases: readonly [
    label: string,
    folder: string,
    line: string,
    platform: NodeJS.Platform,
  ][] = [
    // Sixty characters that the name can hold, but the last is no `g`.
    [
      "a last character that is not the name's",
      TWELVE_RUNS,
      ` C:\\Users\\dev\\${"g".repeat(59)}\ufffd`,
      "win32",
    ],
    [
      "the same right after a letter",
      TWELVE_RUNS,
      `xC:\\Users\\dev\\${"g".repeat(59)}\ufffd`,
      "win32",
    ],
    [
      "the same on Linux",
      `/home/dev/${twelve}`,
      ` /home/dev/${"g".repeat(59)}\ufffd`,
      "linux",
    ],
    [
      "the same on macOS",
      `/Users/dev/${twelve}`,
      ` /Users/dev/${"g".repeat(59)}\ufffd`,
      "darwin",
    ],
    [
      "a later name that is another",
      `C:\\Users\\${twelve}\\repo`,
      ` C:\\Users\\${letters}\\other`,
      "win32",
    ],
    [
      "a later name that is another, on Linux",
      `/home/${twelve}/repo`,
      ` /home/${letters}/other`,
      "linux",
    ],
    [
      "a later name that is not quite its short form",
      `C:\\Users\\${twelve}\\my repository`,
      ` C://Users\\\\${letters}/MYREPO~x`,
      "win32",
    ],
    [
      "runs of several characters",
      `C:\\Users\\dev\\${"ğğğğg".repeat(6)}`,
      ` C:\\Users\\dev\\${"g".repeat(70)}\ufffd`,
      "win32",
    ],
    [
      "several names of two runs each",
      `C:\\${"éeée\\".repeat(11)}repo`,
      ` C:\\${"eeeeeee\\".repeat(11)}other`,
      "win32",
    ],
  ];
  for (const [label, folder, line, platform] of cases) {
    const text = `${line}\n`.repeat(100);
    const started = performance.now();
    expect(hidden(folder, text, platform), label).toBe(text);
    expect(performance.now() - started, label).toBeLessThan(1_000);
  }
});

test("an answer that is cut looks for the whole spelling of such a folder across the cut in under a second", () => {
  // The letter before each path keeps the folder itself from starting there
  // on Linux, so only the search across the cut reads these names.
  const text = `x/home/${"g".repeat(42)}/other `.repeat(100);
  const started = performance.now();
  const answer = shellAnswerOf({
    answer: {
      exitCode: 0,
      stdout: text,
      stderr: "",
      truncated: true,
      result: "exited",
    },
    streamsOpen: false,
    folders: [`/home/${"ğg".repeat(12)}/repo`],
    platform: "linux",
    maxBytes: 1024 * 1024,
  });
  expect(performance.now() - started).toBeLessThan(1_000);
  expect(answer.stdout).not.toBe("");
  expect(text.startsWith(answer.stdout)).toBe(true);
});

test("a cut inside a sibling of such a folder moves back to its start, as it does for a plain name, in each spelling, at each place, and for both cuts", () => {
  const windows = "C:\\Users\\dev\\";
  const cases: readonly [
    platform: NodeJS.Platform,
    parent: string,
    name: string,
    spellings: readonly string[],
  ][] = [
    ["win32", windows, "repo-real", ["repo-real", "REPO-R~1"]],
    [
      "win32",
      windows,
      "idée-réel",
      ["idée-réel", "id?e-r\ufffdel", "idee-reel", "IDÉE-RÉEL", "IDE-RE~1"],
    ],
    // The short name begins with a broken spelling of the long one, `IDE`,
    // and the cut moves back from all of it.
    ["win32", windows, "idé", ["idé", "ideee", "IDE4F2~1"]],
    ["linux", "/home/dev/", "idée-réel", ["idée-réel", "id??e-reel"]],
    ["darwin", "/Users/dev/", "idée-réel", ["idée-réel", "IDEE-R?EL"]],
  ];
  for (const [platform, parent, name, spellings] of cases) {
    const folder = parent + name;
    // L, the units that the drop of an unfinished last line takes.
    const taken = 8 * (folder.length + (platform === "win32" ? 4 : 0)) + 64;
    for (const written of spellings) {
      for (const before of ["log ", "log -I"]) {
        const start = before.length;
        const end = start + parent.length + written.length;
        const line = `${before}${parent}${written}-old/src`;
        const kept = (stdout: string, truncated: boolean, maxBytes: number) =>
          shellAnswerOf({
            answer: {
              exitCode: 0,
              stdout,
              stderr: "",
              truncated,
              result: "exited",
            },
            streamsOpen: false,
            folders: [folder],
            platform,
            maxBytes,
          }).stdout;
        // The unfinished last line: the last L units begin at `cut`.
        for (let cut = start; cut < end; cut += 1) {
          const rest = "y".repeat(taken - (line.length - cut));
          expect(kept(line + rest, true, 1024 * 1024), line).toBe(before);
        }
        // The answer bound: from one that cuts before the path to one that
        // keeps it whole, and nothing between the two is kept.
        const lengths = new Set<number>();
        for (let maxBytes = 70; maxBytes < 200; maxBytes += 1) {
          const answer = kept(line + "y".repeat(200), false, maxBytes);
          expect(line + "y".repeat(200)).toContain(answer);
          lengths.add(answer.length);
        }
        expect(lengths, line).toContain(start);
        expect(lengths, line).toContain(end);
        for (const length of lengths) {
          expect(length <= start || length >= end, `${line} ${length}`).toBe(
            true,
          );
        }
      }
    }
  }
}, 30_000); // Proves the places and not the time, also on a slow machine.

test("the cut to the answer bound keeps a placeholder whole or not at all, on either stream, and cuts the same text of the command's own as any other", () => {
  const folder = "C:\\Users\\dev\\repo";
  // The bound, and the answers that keep every length of a text up to past
  // the placeholder: each byte of the bound is one character here.
  const answers = (
    stream: "stdout" | "stderr",
    text: string,
    truncated: boolean,
  ) => {
    const empty = {
      exitCode: 0,
      stdout: "",
      stderr: "",
      truncated: true,
      result: "exited",
    } as const;
    const wrapper = JSON.stringify(empty).length;
    return Array.from({ length: 40 }, (_, room) => {
      const answer = shellAnswerOf({
        answer: { ...empty, [stream]: text, truncated },
        streamsOpen: false,
        folders: [folder],
        platform: "win32",
        // `false`, which a finished answer is measured with, is a byte more.
        maxBytes: wrapper + room + (truncated ? 0 : 1),
      });
      expect(JSON.stringify(answer).length).toBeLessThanOrEqual(
        wrapper + room + 1,
      );
      expect(answer.truncated).toBe(true);
      return answer[stream];
    });
  };
  const rest = "b".repeat(60);
  const written = `aa -I${SHELL_FOLDER_PLACEHOLDER}/include ${rest}`;
  const start = written.indexOf("<");
  const end = start + SHELL_FOLDER_PLACEHOLDER.length;
  for (const stream of ["stdout", "stderr"] as const) {
    // A finished answer, and one whose unfinished last line is dropped.
    for (const [after, truncated] of [
      ["", false],
      ["\nunfinished", true],
    ] as const) {
      expect(
        answers(stream, `aa -I${folder}/include ${rest}${after}`, truncated),
      ).toEqual(
        Array.from({ length: 40 }, (_, room) =>
          written.slice(0, room > start && room < end ? start : room),
        ),
      );
      expect(answers(stream, written + after, truncated)).toEqual(
        Array.from({ length: 40 }, (_, room) => written.slice(0, room)),
      );
    }
  }
});

test("a name of runs is replaced in every way that its letters can be split among them, and in no other text", () => {
  // Every text of up to seven of these characters in the name's place,
  // against the plain pattern of the name, which has few enough ways here.
  // The name is not the folder's last, so a `?` does not end it.
  const texts: string[] = [];
  let longest = [""];
  for (let length = 1; length <= 7; length += 1) {
    longest = longest.flatMap((text) =>
      ["g", "?", "ğ", "x"].map((character) => text + character),
    );
    texts.push(...longest);
  }
  const run = "(?:ğ|[g?\ufffd]{1,4})";
  for (const [name, pattern] of [
    ["ğgğ", `${run}g${run}`],
    ["gğgxğ", `g${run}gx${run}`],
    ["ğgğgğg", `${run}g${run}g${run}g`],
  ] as const) {
    const whole = new RegExp(`^${pattern}$`);
    const lines = hidden(
      `/home/${name}/repo`,
      texts.map((text) => `/home/${text}/repo/src`).join("\n"),
      "linux",
    ).split("\n");
    expect(lines).toEqual(
      texts.map((text) =>
        whole.test(text)
          ? `${SHELL_FOLDER_PLACEHOLDER}/src`
          : `/home/${text}/repo/src`,
      ),
    );
  }
});

test("a `?` right after the folder's last name is taken only where a broken spelling can hold it", () => {
  for (const [name, written, left] of [
    ["ğgğ", "ğgğ??", "??"],
    ["ğgğ", "ggg??", ""],
    ["ğgğ", "ğgg????", "?"],
    ["ağ", "ağ?", "?"],
    // A name that holds U+FFFD itself: its own spelling comes first.
    ["a\ufffd", "a\ufffd??", "??"],
  ] as const) {
    expect(
      hidden(`/home/${name}`, `/home/${written} x`, "linux"),
      written,
    ).toBe(`${SHELL_FOLDER_PLACEHOLDER}${left} x`);
  }
});

test("the folder is found at the next character after a place that only could be it, and right after another match", () => {
  // `/?/gg` could be the folder up to its last name, and `/gg/gx` is it.
  expect(hidden("/ğ/ğx", "/?/gg/gx y", "linux")).toBe(
    `/?${SHELL_FOLDER_PLACEHOLDER} y`,
  );
  expect(hidden("/ğ", "/?/g x", "linux")).toBe(
    `${SHELL_FOLDER_PLACEHOLDER}${SHELL_FOLDER_PLACEHOLDER} x`,
  );
});

test("a letter that is no ASCII character is not taken for the ASCII letter that is its upper case", () => {
  // The upper case of `ſ` is `S`, but a pattern that ignores case does not
  // take the one for the other.
  expect(hidden("/sſ", "/ſs y", "darwin")).toBe("/ſs y");
  expect(hidden("/sſ", "/Ss y", "darwin")).toBe(
    `${SHELL_FOLDER_PLACEHOLDER} y`,
  );
});

test("a long run of periods after two hundred such folders is answered in under a second", () => {
  // Most of the folders are near enough to the periods for their names to
  // reach them, if they could hold what is between: read once for each
  // character of each name, the periods would take seconds.
  const folder = `C:\\${"ğ".repeat(250)}x`;
  const periods = `${".".repeat(64 * 1024)}x`;
  const started = performance.now();
  expect(hidden(folder, "C:\\gx ".repeat(200) + periods)).toBe(
    `${SHELL_FOLDER_PLACEHOLDER} `.repeat(200) + periods,
  );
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
