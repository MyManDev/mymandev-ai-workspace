// The subject of an action's record when its text holds a character that a
// reader would not see (#36, #37, Project Manager decisions of 2026-12-14
// and 2026-12-23: `\p{Cf}`, `\p{DI}`, `\p{Zl}`, and `\p{Zp}`): written in
// the escaped form, never refused for it, cut to the bound of a command's
// text without splitting an escape, and decoded by its notation alone.
import { expect, test } from "vitest";
import {
  escapeSubjectText,
  holdsInvisibleCharacter,
  isInvisibleCharacter,
  MAX_RECORDED_COMMAND_BYTES,
  recordableSubject,
  subjectTextOf,
  type ToolActionSubjectText,
  unescapeSubjectText,
} from "./tool-action-record.ts";

const char = (code: number) => String.fromCodePoint(code);
const ZWNJ = char(0x200c);
const ZWJ = char(0x200d);
const BOM = char(0xfeff);
const RLO = char(0x202e);
const HANGUL_FILLER = char(0x3164);
const VS16 = char(0xfe0f);
const LINE_SEPARATOR = char(0x2028);

/** A character of any of the four properties of the escaped set. */
const ANY_INVISIBLE = /[\p{Cf}\p{DI}\p{Zl}\p{Zp}]/u;

/** The subject of an answer that is not a refusal. */
function taken(answer: ToolActionSubjectText) {
  if (!answer.ok) {
    throw new Error("The subject was refused.");
  }
  return answer;
}

test("a subject with U+200C, U+200D, U+FEFF, or U+202E is escaped, for a command and for a path, and never refused", () => {
  for (const [code, written] of [
    [0x200c, "<200C>"],
    [0x200d, "<200D>"],
    [0xfeff, "<FEFF>"],
    [0x202e, "<202E>"],
  ] as const) {
    const path = taken(recordableSubject("path", `src/a${char(code)}b.ts`));
    expect(path).toEqual({
      ok: true,
      subject: `src/a${written}b.ts`,
      truncated: false,
      escaped: true,
    });
    const command = taken(
      recordableSubject("command", `git commit -m "a${char(code)}b"`),
    );
    expect(command).toEqual({
      ok: true,
      subject: `git commit -m "a${written}b"`,
      truncated: false,
      escaped: true,
    });
    for (const subject of [path.subject, command.subject]) {
      expect(subject).not.toMatch(ANY_INVISIBLE);
    }
  }
  // Every format character of the text is escaped, an astral one as one
  // escape of its code point.
  expect(
    taken(recordableSubject("command", `${BOM}a${ZWJ}${RLO}${char(0xe0001)}`))
      .subject,
  ).toBe("<FEFF>a<200D><202E><E0001>");
  expect(taken(recordableSubject("path", `${char(0x00ad)}x`)).subject).toBe(
    "<00AD>x",
  );
});

test("every character of the widened set is escaped: default ignorable ones, the line and paragraph separators, and the format characters outside them", () => {
  for (const [code, written] of [
    // Default ignorable, not format characters: the Hangul fillers, the
    // combining grapheme joiner, variation selectors, a code point kept for
    // more of them.
    [0x3164, "<3164>"],
    [0x115f, "<115F>"],
    [0x1160, "<1160>"],
    [0xffa0, "<FFA0>"],
    [0x034f, "<034F>"],
    [0xfe0f, "<FE0F>"],
    [0x180b, "<180B>"],
    [0xe0100, "<E0100>"],
    [0xfff0, "<FFF0>"],
    // The line and the paragraph separators.
    [0x2028, "<2028>"],
    [0x2029, "<2029>"],
    // Format characters that are not default ignorable.
    [0x0600, "<0600>"],
    [0xfff9, "<FFF9>"],
  ] as const) {
    expect(isInvisibleCharacter(char(code)), written).toBe(true);
    for (const kind of ["path", "command"] as const) {
      const subject = taken(recordableSubject(kind, `src/a${char(code)}b`));
      expect(subject, `${kind}: ${written}`).toEqual({
        ok: true,
        subject: `src/a${written}b`,
        truncated: false,
        escaped: true,
      });
      expect(subjectTextOf({ ...subject, subjectEscaped: true })).toBe(
        `src/a${char(code)}b`,
      );
    }
  }
  // A variable named with the Hangul filler, which a reader would read as a
  // blank: the record names the character instead.
  expect(
    taken(recordableSubject("command", `node -e "const ${HANGUL_FILLER} = 1"`))
      .subject,
  ).toBe('node -e "const <3164> = 1"');
  // A blank that is in none of the four properties is not escaped: the
  // braille pattern blank, and a space other than U+0020.
  for (const code of [0x2800, 0x1d159, 0x00a0, 0x3000]) {
    expect(isInvisibleCharacter(char(code)), `${code}`).toBe(false);
    expect(recordableSubject("command", `echo a${char(code)}b`)).toMatchObject({
      escaped: false,
      subject: `echo a${char(code)}b`,
    });
  }
  expect(holdsInvisibleCharacter("plain text, < and >")).toBe(false);
  expect(holdsInvisibleCharacter(`a${VS16}`)).toBe(true);
});

test("a subject without a format character is not escaped, and a `<` in it stays itself", () => {
  expect(recordableSubject("command", "cat < in > out")).toEqual({
    ok: true,
    subject: "cat < in > out",
    truncated: false,
    escaped: false,
  });
  // The notation typed as it is: only the flag tells it from an escape.
  expect(recordableSubject("command", "echo <200C>")).toEqual({
    ok: true,
    subject: "echo <200C>",
    truncated: false,
    escaped: false,
  });
  expect(recordableSubject("path", "src/a.ts")).toEqual({
    ok: true,
    subject: "src/a.ts",
    truncated: false,
    escaped: false,
  });
});

test("an escaped format character is told apart from the same notation typed as it is", () => {
  // The character, and the six characters that name it.
  const hidden = taken(recordableSubject("command", `echo a${ZWNJ}b`));
  const typed = taken(recordableSubject("command", `echo a<200C>b${ZWNJ}`));
  expect(hidden.subject).toBe("echo a<200C>b");
  // In an escaped subject a `<` of the text is escaped as well, so the
  // typed notation can never read as an escape.
  expect(typed.subject).toBe("echo a<003C>200C>b<200C>");
  expect(unescapeSubjectText(hidden.subject)).toBe(`echo a${ZWNJ}b`);
  expect(unescapeSubjectText(typed.subject)).toBe(`echo a<200C>b${ZWNJ}`);
  // A subject that is not escaped is read as it is: `echo a<200C>b` typed
  // alone is not escaped, and its record says so.
  const plain = taken(recordableSubject("command", "echo a<200C>b"));
  expect(plain.subject).toBe(hidden.subject);
  expect(plain.escaped).toBe(false);
  expect(hidden.escaped).toBe(true);
});

test("the escaped form round-trips: the writer gives each text one escaped form, and it decodes to the text exactly", () => {
  const texts = [
    "",
    "plain",
    "<",
    "<<>>",
    "<200C>",
    "<003C>",
    `<${ZWNJ}>`,
    `a${ZWNJ}${ZWJ}${BOM}${RLO}b`,
    `${char(0xe0001)}${char(0x1d173)}`,
    `e${char(0x0301)}${ZWJ}${char(0x0301)}`,
    `${char(0x1f600)}<${char(0x2028)}>`,
  ];
  // A fixed sequence of texts drawn from the characters that matter.
  const alphabet = [
    "<",
    ">",
    "0",
    "2",
    "C",
    "c",
    "F",
    "U",
    "+",
    "\\",
    ZWNJ,
    ZWJ,
    BOM,
    RLO,
    char(0x00ad),
    char(0xe0001),
    char(0x1f600),
    HANGUL_FILLER,
    VS16,
    LINE_SEPARATOR,
    char(0x2029),
    char(0xe0100),
  ];
  let seed = 7;
  for (let index = 0; index < 500; index += 1) {
    let text = "";
    const length = index % 13;
    for (let at = 0; at < length; at += 1) {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      text += alphabet[seed % alphabet.length];
    }
    texts.push(text);
  }
  const forms = new Map<string, string>();
  for (const text of texts) {
    const escaped = escapeSubjectText(text);
    expect(escaped, JSON.stringify(text)).not.toMatch(ANY_INVISIBLE);
    expect(unescapeSubjectText(escaped), JSON.stringify(text)).toBe(text);
    // Two texts never share an escaped form.
    const other = forms.get(escaped);
    expect(other === undefined || other === text).toBe(true);
    forms.set(escaped, text);
  }
});

test("a form outside the notation does not decode", () => {
  for (const subject of [
    "a<",
    "a<200C",
    "a<200c>",
    "a<0200C>",
    "a<00200C>",
    "a<020000>",
    "a<20C>",
    "a<1234567>",
    "a< 200C>",
    "a<<200C>",
    "a<D800>",
    "a<DC00>",
    "a<DFFF>",
    "a<D83D><DE00>",
    "a<110000>",
    "a<FFFFFF>",
    `a${String.fromCharCode(0xd800)}<200C>`,
  ]) {
    expect(unescapeSubjectText(subject), subject).toBeNull();
  }
});

test("the decoder checks the notation only, so a line written with another Unicode version's set still decodes", () => {
  // A writer whose set is wider (it escapes U+2800) or narrower (it writes
  // U+3164 as it is): the reader gets each text back, without knowing the
  // writer's set.
  expect(unescapeSubjectText("echo a<2800>b")).toBe(`echo a${char(0x2800)}b`);
  expect(unescapeSubjectText(`echo ${HANGUL_FILLER}<200C>`)).toBe(
    `echo ${HANGUL_FILLER}${ZWNJ}`,
  );
  // An escape of any code point in the canonical form decodes, a character
  // outside the set included; the recorder, not the decoder, holds a line
  // to the writer's own set.
  expect(unescapeSubjectText("a<0041>")).toBe("aA");
  expect(unescapeSubjectText("<0000><FFFF><10000><10FFFF>")).toBe(
    `${char(0)}${char(0xffff)}${char(0x10000)}${char(0x10ffff)}`,
  );
  expect(unescapeSubjectText("a>b")).toBe("a>b");
  expect(unescapeSubjectText("")).toBe("");
});

test("a subject is decoded only when its record says that it is escaped", () => {
  // The notation is valid text of its own: decoded without the flag, the
  // eight characters `a<003C>b` would silently read as `a<b`.
  expect(unescapeSubjectText("a<003C>b")).toBe("a<b");
  expect(subjectTextOf({ subject: "a<003C>b", subjectEscaped: true })).toBe(
    "a<b",
  );
  expect(subjectTextOf({ subject: "a<003C>b", subjectEscaped: false })).toBe(
    "a<003C>b",
  );
  // A line of version 1 has no flag, and never escaped a subject.
  expect(subjectTextOf({ subject: "a<003C>b" })).toBe("a<003C>b");
  expect(subjectTextOf({ subject: null, subjectEscaped: false })).toBeNull();
  // An escaped subject outside the notation stands for no text.
  expect(
    subjectTextOf({ subject: "a<200c>", subjectEscaped: true }),
  ).toBeNull();
  // What the writer gives, the helper reads back.
  const text = `cat <in ${ZWNJ}${LINE_SEPARATOR}`;
  const subject = taken(recordableSubject("command", text));
  expect(
    subjectTextOf({
      subject: subject.subject,
      subjectEscaped: subject.escaped,
    }),
  ).toBe(text);
});

test("a lone surrogate is still refused, for a command and for a path, also beside a format character", () => {
  for (const kind of ["path", "command"] as const) {
    for (const text of [
      `src/a${char(0xd800)}.ts`,
      `src/a${String.fromCharCode(0xdc00)}.ts`,
      `src/a${ZWNJ}${String.fromCharCode(0xd800)}.ts`,
      `${String.fromCharCode(0xdbff)}`,
    ]) {
      expect(recordableSubject(kind, text), `${kind}: ${text}`).toEqual({
        ok: false,
      });
    }
  }
});

test("the cut of an escaped command counts the escapes, never splits one, and says truthfully whether the text was cut", () => {
  const bound = MAX_RECORDED_COMMAND_BYTES;
  // The escape ends exactly at the bound: the whole text is kept.
  const exact = taken(
    recordableSubject("command", `${"a".repeat(bound - 6)}${ZWNJ}`),
  );
  expect(exact.subject).toBe(`${"a".repeat(bound - 6)}<200C>`);
  expect(Buffer.byteLength(exact.subject, "utf8")).toBe(bound);
  expect(exact).toMatchObject({ truncated: false, escaped: true });
  // One byte more and the escape no longer fits: it is left out whole.
  for (const over of [1, 2, 5]) {
    const text = `${"a".repeat(bound - 6 + over)}${ZWNJ}`;
    const cut = taken(recordableSubject("command", text));
    expect(cut.subject, `${over}`).toBe("a".repeat(bound - 6 + over));
    expect(cut, `${over}`).toMatchObject({ truncated: true, escaped: true });
    expect(cut.subject).not.toContain("<");
  }
  // A text that holds a format character only beyond the cut is escaped
  // all the same, and the `<` it keeps are escaped too.
  const beyond = taken(
    recordableSubject("command", `cat < ${"a".repeat(bound)}${RLO}x`),
  );
  expect(beyond.subject.startsWith("cat <003C> a")).toBe(true);
  expect(Buffer.byteLength(beyond.subject, "utf8")).toBe(bound);
  expect(beyond).toMatchObject({ truncated: true, escaped: true });
  expect(unescapeSubjectText(beyond.subject)).toBe(
    `cat < ${"a".repeat(bound - 11)}`,
  );
  // Escapes of `<` only: the bound falls inside the escape at 1020 bytes.
  const angles = taken(
    recordableSubject("command", `${"<".repeat(bound)}${ZWNJ}`),
  );
  expect(angles.subject).toBe("<003C>".repeat(Math.floor(bound / 6)));
  expect(angles).toMatchObject({ truncated: true, escaped: true });
  // Whatever the cut, the kept part decodes to the beginning of the text.
  for (let pad = 1000; pad <= bound; pad += 1) {
    const text = `${"a".repeat(pad)}${ZWNJ}${"b".repeat(10)}`;
    const subject = taken(recordableSubject("command", text));
    expect(Buffer.byteLength(subject.subject, "utf8")).toBeLessThanOrEqual(
      bound,
    );
    const decoded = unescapeSubjectText(subject.subject);
    expect(decoded, `${pad}`).not.toBeNull();
    expect(text.startsWith(decoded ?? "\u0000"), `${pad}`).toBe(true);
    expect(subject.truncated, `${pad}`).toBe(decoded !== text);
  }
});

test("an escaped variation selector at the cut is never split from its base character", () => {
  const bound = MAX_RECORDED_COMMAND_BYTES;
  const heart = char(0x2764);
  // U+2764 (3 bytes) fits and its escaped selector (6 bytes) does not: the
  // selector is a mark, so the heart is left out with it.
  const split = taken(
    recordableSubject("command", `${"a".repeat(bound - 6)}${heart}${VS16}x`),
  );
  expect(split.subject).toBe("a".repeat(bound - 6));
  expect(split).toMatchObject({ truncated: true, escaped: true });
  // Both fit: both are kept, and the cut falls after them.
  const kept = taken(
    recordableSubject("command", `${"a".repeat(bound - 9)}${heart}${VS16}x`),
  );
  expect(kept.subject).toBe(`${"a".repeat(bound - 9)}${heart}<FE0F>`);
  expect(kept).toMatchObject({ truncated: true, escaped: true });
  // Two escaped marks after an escaped base: the cut between the marks
  // leaves out the base and both marks.
  const cgj = char(0x034f);
  const chain = taken(
    recordableSubject(
      "command",
      `${"a".repeat(bound - 12)}${HANGUL_FILLER}${VS16}${cgj}`,
    ),
  );
  expect(chain.subject).toBe("a".repeat(bound - 12));
  expect(chain).toMatchObject({ truncated: true, escaped: true });
  // Whatever the cut, what is kept decodes to the beginning of the text and
  // never ends on a base character whose next mark was left out.
  for (let pad = 1000; pad <= bound; pad += 1) {
    const text = `${"a".repeat(pad)}${heart}${VS16}${cgj}b`;
    const subject = taken(recordableSubject("command", text));
    const decoded = unescapeSubjectText(subject.subject) ?? "\u0000";
    expect(text.startsWith(decoded), `${pad}`).toBe(true);
    expect(subject.truncated, `${pad}`).toBe(decoded !== text);
    const next = text.slice(decoded.length).codePointAt(0);
    expect(
      next === undefined || !/\p{M}/u.test(String.fromCodePoint(next)),
      `${pad}`,
    ).toBe(true);
  }
});

test("a combining mark after a format character at the cut leaves the whole escape out with it", () => {
  const bound = MAX_RECORDED_COMMAND_BYTES;
  const acute = char(0x0301);
  // The escape of U+200D ends at the bound, and the mark that belongs to it
  // does not fit: both are left out.
  const text = `${"a".repeat(bound - 6)}${ZWJ}${acute}x`;
  const cut = taken(recordableSubject("command", text));
  expect(cut.subject).toBe("a".repeat(bound - 6));
  expect(cut).toMatchObject({ truncated: true, escaped: true });
  // Within the bound the two are kept, the mark as it is.
  const whole = taken(recordableSubject("command", `a${ZWJ}${acute}`));
  expect(whole.subject).toBe(`a<200D>${acute}`);
  expect(whole.truncated).toBe(false);
});

test("a path is never cut, however long its escaped form", () => {
  const path = `${char(0x00ad).repeat(255)}/${ZWNJ.repeat(255)}`;
  const subject = taken(recordableSubject("path", path));
  expect(subject.truncated).toBe(false);
  expect(Buffer.byteLength(subject.subject, "utf8")).toBe(511 * 6 - 5);
  expect(unescapeSubjectText(subject.subject)).toBe(path);
});
