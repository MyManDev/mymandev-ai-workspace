// The format of an agent's message (#122): a small reader of the Markdown
// that models write, which turns the text into plain data. MarkdownText.tsx
// shows it.
//
// The text is untrusted, and nothing in it may be hidden or changed: only the
// marks that became a format go away, and whatever is not understood stays as
// it stands. So this is not CommonMark. Where a mark could also be a part of
// a name, a path, or a calculation, such as in `__init__` or `2*3*4`, it
// stays. So does a backslash, with the marks after it, except before a `|`
// in a table. Nothing becomes a link, and HTML is text.
//
// The time grows about linearly with the text: every line is read a fixed
// number of times for each level of nesting, and the levels have a limit.

import { RUN_ANSWER_CUT_NOTE } from "../shared/run-answer-note.ts";

/** A piece of a line; a string stands as it is, with its line breaks. */
export type Inline =
  | string
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "strong" | "emphasis"; readonly parts: readonly Inline[] };

export interface ListItem {
  /** The number as written, with its dot or parenthesis; "" for a bullet. */
  readonly number: string;
  readonly blocks: readonly Block[];
}

/** Where the text of a table's column stands, by the colons below its head. */
export type ColumnAlign = "start" | "center" | "end";

/** The cells of a row, from the first column on; the last ones can miss. */
export type TableRow = readonly (readonly Inline[])[];

export type Block =
  | {
      readonly kind: "paragraph" | "heading";
      readonly parts: readonly Inline[];
    }
  /** `info` is the text after the opening fence, such as the language. */
  | { readonly kind: "code"; readonly info: string; readonly text: string }
  | {
      readonly kind: "table";
      readonly columns: readonly ColumnAlign[];
      readonly head: TableRow;
      readonly rows: readonly TableRow[];
    }
  /** Lines like a table's that are none (`tableOf`): their text as it stands. */
  | { readonly kind: "preformatted"; readonly text: string }
  | { readonly kind: "quote"; readonly blocks: readonly Block[] }
  | {
      readonly kind: "list";
      readonly ordered: boolean;
      readonly items: readonly ListItem[];
    }
  | { readonly kind: "rule" };

/** How deep quotes and lists may stand in each other. */
export const BLOCK_NESTING = 6;
/** The columns of a table at most; each keeps the width of a short word. */
export const TABLE_COLUMNS = 8;
/** How many marks of bold and italic text may be open at once. */
const OPEN_RUNS = 8;
/** How many addresses may stand in each other: an image in a link. */
const LINK_NESTING = 2;
/** How deep parentheses may stand in an address. */
const ADDRESS_NESTING = 8;
/** The columns before a mark that starts a block, at most. */
const BLOCK_INDENT = 3;
const TAB_COLUMNS = 4;

/**
 * The blocks of a message. The application's note about a cut answer is a
 * paragraph of its own, also when the cut left a code block or a list open.
 */
export function parseMarkdown(text: string): readonly Block[] {
  return text.endsWith(RUN_ANSWER_CUT_NOTE)
    ? [
        ...parseBlocks(text.slice(0, -RUN_ANSWER_CUT_NOTE.length)),
        { kind: "paragraph", parts: [RUN_ANSWER_CUT_NOTE.trim()] },
      ]
    : parseBlocks(text);
}

function parseBlocks(text: string): Block[] {
  return blocksOf(text.split(/\r\n|\r|\n/), 0);
}

// Blocks

function blocksOf(lines: readonly string[], depth: number): Block[] {
  const blocks: Block[] = [];
  let at = 0;
  while (at < lines.length) {
    if (isBlank(lines[at] ?? "")) {
      at += 1;
      continue;
    }
    const { block, next } = blockAt(lines, at, depth);
    blocks.push(block);
    at = next;
  }
  return blocks;
}

/** A block, and the line after it. */
interface Found {
  readonly block: Block;
  readonly next: number;
}

/** The block that starts at a line that is not blank. */
function blockAt(lines: readonly string[], at: number, depth: number): Found {
  const line = lines[at] ?? "";
  const fence = fenceOf(line);
  if (fence !== null) {
    return codeAt(lines, at, fence);
  }
  const heading = headingOf(line);
  if (heading !== null) {
    return {
      block: { kind: "heading", parts: partsOf(heading) },
      next: at + 1,
    };
  }
  if (isRule(line)) {
    return { block: { kind: "rule" }, next: at + 1 };
  }
  if (depth < BLOCK_NESTING) {
    if (quotedText(line) !== null) {
      return quoteAt(lines, at, depth);
    }
    const marker = markerOf(line);
    if (marker !== null) {
      return listAt(lines, at, marker, depth);
    }
  }
  return isTableAt(lines, at)
    ? tableAt(lines, at)
    : paragraphAt(lines, at, depth);
}

function paragraphAt(
  lines: readonly string[],
  start: number,
  depth: number,
): Found {
  const text = [lines[start] ?? ""];
  let at = start + 1;
  while (
    at < lines.length &&
    !isBlank(lines[at] ?? "") &&
    !endsParagraph(lines, at, depth)
  ) {
    text.push(lines[at] ?? "");
    at += 1;
  }
  const whole = text.join("\n");
  // Most Markdown shows a text with such an indent as code. Here it is no
  // code block, because it can also be a sentence, but nothing in it changes.
  const parts = indentOf(whole) > BLOCK_INDENT ? [whole] : partsOf(whole);
  return { block: { kind: "paragraph", parts }, next: at };
}

/**
 * Whether another block starts at a line right below a paragraph. A list
 * does only with a text and, when it has numbers, with 1, so that a sentence
 * whose next line starts with a number stays one paragraph.
 */
function endsParagraph(
  lines: readonly string[],
  at: number,
  depth: number,
): boolean {
  const line = lines[at] ?? "";
  if (
    fenceOf(line) !== null ||
    isTableAt(lines, at) ||
    headingOf(line) !== null ||
    isRule(line)
  ) {
    return true;
  }
  if (depth >= BLOCK_NESTING) {
    return false;
  }
  const marker = markerOf(line);
  return (
    quotedText(line) !== null ||
    (marker !== null &&
      !isBlank(marker.text) &&
      /^(?:1[.)])?$/.test(marker.number))
  );
}

interface Fence {
  readonly mark: string;
  readonly length: number;
  readonly indent: number;
  readonly info: string;
}

/** The fence of a code block: three or more backticks or tildes. */
function fenceOf(line: string): Fence | null {
  const text = line.trimStart();
  const mark = text[0];
  if (mark !== "`" && mark !== "~") {
    return null;
  }
  const length = runLength(text, 0);
  const info = text.slice(length).trim();
  // With another backtick on the line, it is code in a sentence.
  return length < 3 || (mark === "`" && info.includes("`"))
    ? null
    : { mark, length, indent: indentOf(line), info };
}

/** A code block up to its closing fence, or without one up to the end. */
function codeAt(lines: readonly string[], start: number, fence: Fence): Found {
  const text: string[] = [];
  let at = start + 1;
  for (; at < lines.length; at += 1) {
    const line = lines[at] ?? "";
    const end = fenceOf(line);
    if (
      end !== null &&
      end.mark === fence.mark &&
      end.length >= fence.length &&
      end.info === "" &&
      end.indent <= fence.indent + BLOCK_INDENT
    ) {
      break;
    }
    text.push(withoutIndent(line, fence.indent));
  }
  return {
    block: { kind: "code", info: fence.info, text: text.join("\n") },
    next: at + 1,
  };
}

/** Whether a line and the line of dashes below it start a table. */
function isTableAt(lines: readonly string[], at: number): boolean {
  const below = lines[at + 1] ?? "";
  return (
    (lines[at] ?? "").includes("|") &&
    below.includes("|") &&
    below.includes("-") &&
    /^[ \t|:-]+$/.test(below)
  );
}

/**
 * The table up to its last line with a `|`. A line that starts another block
 * ends it too, but only a table with a `|` before each row: without one,
 * `> 5 | slow` is a row.
 */
function tableAt(lines: readonly string[], start: number): Found {
  const closed = (lines[start] ?? "").trimStart().startsWith("|");
  let at = start + 2;
  for (; at < lines.length; at += 1) {
    const line = lines[at] ?? "";
    if (!line.includes("|") || (closed && startsBlock(line))) {
      break;
    }
  }
  const table = lines.slice(start, at);
  return {
    block: tableOf(table) ?? { kind: "preformatted", text: table.join("\n") },
    next: at,
  };
}

/** Whether a line below a table starts a block of its own, and is no row. */
function startsBlock(line: string): boolean {
  return (
    fenceOf(line) !== null ||
    headingOf(line) !== null ||
    quotedText(line) !== null ||
    markerOf(line) !== null
  );
}

/**
 * The table of its lines, or null when its cells fit no columns: a head with
 * another number of cells than the line of dashes has, or a row with more.
 * Lines without any text are a drawing and no table, and neither are lines
 * that are indented like code.
 */
function tableOf(lines: readonly string[]): Block | null {
  const [head = "", dashes = "", ...rows] = lines;
  const columns = splitRow(dashes, false).map(alignOf);
  const count = columns.length;
  if (
    count > TABLE_COLUMNS ||
    columns.includes(null) ||
    indentOf(head) > BLOCK_INDENT
  ) {
    return null;
  }
  const cells = [head, ...rows].map((line) => cellsOf(line, count));
  return cells[0]?.length === count &&
    cells.every((row) => row.length <= count) &&
    cells.some((row) => row.some((cell) => cell !== ""))
    ? {
        kind: "table",
        columns: columns.filter((column) => column !== null),
        head: (cells[0] ?? []).map(partsOf),
        rows: cells.slice(1).map((row) => row.map(partsOf)),
      }
    : null;
}

/** What a cell of the line of dashes says, or null when it is none. */
function alignOf(cell: string): ColumnAlign | null {
  if (!/^:?-+:?$/.test(cell)) {
    return null;
  }
  return !cell.endsWith(":")
    ? "start"
    : cell.startsWith(":")
      ? "center"
      : "end";
}

/**
 * The texts of a row's cells. Models often forget that a `|` in code needs a
 * backslash in a table, so a row with too many cells is read once more, with
 * the code as one piece.
 */
function cellsOf(line: string, columns: number): readonly string[] {
  const cells = splitRow(line, false);
  return cells.length <= columns ? cells : splitRow(line, true);
}

/**
 * The texts between the `|` of a row, without the space around them. In
 * `\|`, the backslash is the mark that makes the `|` text, also in code.
 */
function splitRow(line: string, codeStays: boolean): string[] {
  const text = line.trim();
  const codeEnd = codeEnds(codeStays ? text : "");
  const cells: string[] = [];
  let cell = "";
  let at = text.startsWith("|") ? 1 : 0;
  while (at < text.length) {
    const character = text[at] ?? "";
    let end = at + 1;
    if (character === "|") {
      cells.push(cell.trim());
      cell = "";
      at = end;
      continue;
    }
    if (character === "\\") {
      end += text[end] === "|" ? 1 : marksAfterBackslash(text, end);
    } else if (character === "`") {
      const length = runLength(text, at);
      end = (codeEnd(at + length, length) ?? at) + length;
    }
    cell += text.slice(at, end).replaceAll("\\|", "|");
    at = end;
  }
  // Without a `|` at the end, the last cell is still open.
  if (cell.trim() !== "" || cells.length === 0) {
    cells.push(cell.trim());
  }
  return cells;
}

/** The text of a heading, or null when the line is none. */
function headingOf(line: string): string | null {
  if (indentOf(line) > BLOCK_INDENT) {
    return null;
  }
  const text = line.trimStart();
  const level = text.startsWith("#") ? runLength(text, 0) : 0;
  const title = text.slice(level);
  return level >= 1 && level <= 6 && /^[ \t]/.test(title) && !isBlank(title)
    ? title.trim()
    : null;
}

/**
 * Whether a line is a horizontal line: three or more of `-`, `*`, or `_`.
 * Five or six stars with spaces between them are the times of a cron job.
 */
function isRule(line: string): boolean {
  if (indentOf(line) > BLOCK_INDENT || !/^\s*[-*_]/.test(line)) {
    return false;
  }
  const marks = line.replace(/[ \t]+/g, "");
  return (
    marks.length >= 3 &&
    runLength(marks, 0) === marks.length &&
    !/^\*(?: \*){4,5}$/.test(line.trim())
  );
}

/**
 * The text of a line of a quote, or null when it is none. White space
 * follows the mark, so that `>= 5` and a prompt of `>>>` stay.
 */
function quotedText(line: string): string | null {
  const text = line.trimStart();
  return indentOf(line) <= BLOCK_INDENT && /^>(?:[ \t]|$)/.test(text)
    ? text.slice(2)
    : null;
}

function quoteAt(
  lines: readonly string[],
  start: number,
  depth: number,
): Found {
  const inner: string[] = [];
  let at = start;
  for (; at < lines.length; at += 1) {
    const text = quotedText(lines[at] ?? "");
    if (text === null) {
      break;
    }
    inner.push(text);
  }
  const blocks = blocksOf(inner, depth + 1);
  const block: Block =
    blocks.length > 0
      ? { kind: "quote", blocks }
      : { kind: "paragraph", parts: [lines.slice(start, at).join("\n")] };
  return { block, next: at };
}

interface Marker {
  /** "" for a bullet. */
  readonly number: string;
  readonly indent: number;
  /** The column at which the item's text starts. */
  readonly offset: number;
  /** The text after the mark. */
  readonly text: string;
}

/**
 * A star before another one, or before one to three numbers and two stars
 * next to each other, as in `* 2 * * *`. A calculation has no such two.
 */
const CRON_TIMES =
  /^\s*\*[ \t]+(?:\*[ \t]|(?:(?:\*\/)?\d[\d,/-]*[ \t]+){1,3}\*[ \t]+\*(?:[ \t/]|$))/;

/**
 * The mark of a list item: `-`, `*`, `1.`, or `1)`, and white space. A `+` is
 * none, because it says which line of a change was added. A star is none
 * either where the times of a cron job start (`CRON_TIMES`).
 */
function markerOf(line: string): Marker | null {
  const mark = /^\s*([-*]|\d{1,9}[.)])(?=[ \t]|$)/.exec(line);
  const indent = indentOf(line);
  if (mark === null || indent > BLOCK_INDENT || CRON_TIMES.test(line)) {
    return null;
  }
  const written = mark[1] ?? "";
  const rest = line.slice(mark[0].length);
  const space = indentOf(rest);
  // More space than this belongs to the text.
  const gap = isBlank(rest) || space > TAB_COLUMNS ? 1 : space;
  return {
    number: written.length === 1 ? "" : written,
    indent,
    offset: indent + written.length + gap,
    text: withoutIndent(rest, gap),
  };
}

function listAt(
  lines: readonly string[],
  start: number,
  first: Marker,
  depth: number,
): Found {
  const ordered = first.number !== "";
  const items: ListItem[] = [];
  let marker: Marker | null = first;
  let at = start;
  while (marker !== null) {
    const { inner, next } = itemLines(lines, at, marker);
    items.push({
      number: marker.number,
      blocks: blocksOf(inner, depth + 1),
    });
    at = next;
    const line = lines[at] ?? "";
    marker = isRule(line) ? null : markerOf(line);
    if (marker !== null && (marker.number !== "") !== ordered) {
      marker = null;
    }
  }
  return { block: { kind: "list", ordered, items }, next: at };
}

/**
 * The lines of a list item without their indent, and the next line that is
 * not blank. Models often indent the lines below a number by two columns
 * only, so the first of them sets the indent when it is smaller.
 */
function itemLines(
  lines: readonly string[],
  start: number,
  marker: Marker,
): { readonly inner: readonly string[]; readonly next: number } {
  let offset: number | undefined;
  let end = start + 1;
  let next = start + 1;
  for (; next < lines.length; next += 1) {
    const line = lines[next] ?? "";
    if (isBlank(line)) {
      continue;
    }
    const indent = indentOf(line);
    offset ??= Math.min(marker.offset, Math.max(indent, marker.indent + 2));
    if (indent < offset) {
      break;
    }
    end = next + 1;
  }
  return {
    inner: [
      marker.text,
      ...lines
        .slice(start + 1, end)
        .map((line) => withoutIndent(line, offset ?? 0)),
    ],
    next,
  };
}

function isBlank(line: string): boolean {
  return line.trim() === "";
}

/** The columns of white space at the start of a line. */
function indentOf(line: string): number {
  let columns = 0;
  for (let at = 0; line[at] === " " || line[at] === "\t"; at += 1) {
    columns += line[at] === "\t" ? TAB_COLUMNS - (columns % TAB_COLUMNS) : 1;
  }
  return columns;
}

/** The line without its first columns of white space, as far as it has them. */
function withoutIndent(line: string, columns: number): string {
  let column = 0;
  let at = 0;
  while (column < columns && (line[at] === " " || line[at] === "\t")) {
    column += line[at] === "\t" ? TAB_COLUMNS - (column % TAB_COLUMNS) : 1;
    at += 1;
  }
  // A tab can reach further than the columns; what is left of it stays.
  return " ".repeat(Math.max(0, column - columns)) + line.slice(at);
}

/** How often the character at a place stands there in a row. */
function runLength(text: string, at: number): number {
  let end = at + 1;
  while (end < text.length && text[end] === text[at]) {
    end += 1;
  }
  return end - at;
}

// Lines of text

/** One to three `*` or `_`, which may start or end bold or italic text. */
interface Run {
  readonly kind: "run";
  readonly mark: string;
  readonly at: number;
  readonly length: number;
  readonly opens: boolean;
  readonly closes: boolean;
  /** The marks without a partner so far, which stay in the text. */
  left: number;
  /** The formats that end here, the inner one first, by their marks. */
  readonly closed: number[];
  /** How many formats start here. */
  opened: number;
}

/** The start of `[text](address)` or of an image. */
interface Bracket {
  readonly kind: "bracket";
  readonly text: string;
  /** False in code, as in `list[0](x)`, `f()[a](b)`, or `^[a-z](b)`. */
  readonly opens: boolean;
  /** Whether an address follows its end; else it stays in the text. */
  link: boolean;
  /** How many addresses stand in each other between its brackets. */
  inside: number;
}

type Token =
  | { readonly kind: "part"; readonly part: Inline }
  | Run
  | Bracket
  | { readonly kind: "address"; readonly text: string };

/** The pieces of a text of one or more lines. */
function partsOf(text: string): readonly Inline[] {
  const tokens = tokensOf(text);
  pairRuns(text, tokens);
  let parts: Inline[] = [];
  const outer: Inline[][] = [];
  const add = (part: Inline): void => {
    const last = parts.at(-1);
    if (typeof part === "string" && typeof last === "string") {
      parts[parts.length - 1] = last + part;
    } else if (part !== "") {
      parts.push(part);
    }
  };
  for (const token of tokens) {
    if (token.kind === "part") {
      add(token.part);
    } else if (token.kind === "bracket") {
      add(token.link ? "" : token.text);
    } else if (token.kind === "address") {
      add(token.text);
    } else {
      for (const size of token.closed) {
        const inner = parts;
        parts = outer.pop() ?? [];
        add({ kind: size === 2 ? "strong" : "emphasis", parts: inner });
      }
      add(token.mark.repeat(token.left));
      for (let count = 0; count < token.opened; count += 1) {
        outer.push(parts);
        parts = [];
      }
    }
  }
  return parts;
}

function tokensOf(text: string): readonly Token[] {
  const tokens: Token[] = [];
  const brackets: Bracket[] = [];
  const codeEnd = codeEnds(text);
  let at = 0;
  // Whether an address began in the word, whose marks start no format.
  let inAddress = false;
  // Where the text starts that is in no token yet.
  let from = 0;
  const flush = (end: number, next: number): void => {
    if (end > from) {
      tokens.push({ kind: "part", part: text.slice(from, end) });
    }
    from = next;
  };
  while (at < text.length) {
    const character = text[at] ?? "";
    let length = 1;
    if (character === "\\") {
      length = 1 + marksAfterBackslash(text, at + 1);
    } else if (character === "`") {
      length = runLength(text, at);
      const end = codeEnd(at + length, length);
      if (end !== undefined) {
        flush(at, end + length);
        tokens.push({
          kind: "part",
          part: { kind: "code", text: text.slice(at + length, end) },
        });
        length = from - at;
      }
    } else if (character === "*" || character === "_") {
      length = runLength(text, at);
      // More than three in a row are a line or a gap to fill in.
      if (length <= 3) {
        flush(at, at + length);
        tokens.push(runAt(text, at, length, inAddress));
      }
    } else if (
      character === "[" ||
      (character === "!" && text[at + 1] === "[")
    ) {
      length = character === "!" ? 2 : 1;
      const before = characterBefore(text, at);
      const bracket: Bracket = {
        kind: "bracket",
        text: text.slice(at, at + length),
        opens:
          !/[)\]}^$]/.test(before) &&
          sideOf(before) !== "word" &&
          // Without a text it is a lambda of C++. An image may have none.
          (character === "!" || text[at + 1] !== "]"),
        link: false,
        inside: 0,
      };
      flush(at, at + length);
      tokens.push(bracket);
      brackets.push(bracket);
    } else if (character === ":") {
      inAddress ||= text.startsWith("://", at);
    } else if (/[^!-~]/.test(character)) {
      // White space, or a letter outside of ASCII, as in a Chinese sentence.
      inAddress = false;
    } else if (character === "]") {
      const bracket = brackets.pop();
      if (bracket !== undefined) {
        const end = addressEnd(text, at + 1);
        bracket.link =
          bracket.opens && bracket.inside < LINK_NESTING && end !== undefined;
        if (bracket.link && end !== undefined) {
          const empty = from === at && tokens.at(-1) === bracket;
          flush(at, end);
          tokens.push({
            kind: "address",
            text: (empty ? "" : " ") + text.slice(at + 1, end),
          });
          length = end - at;
        }
        const around = brackets.at(-1);
        if (around !== undefined) {
          around.inside = Math.max(
            around.inside,
            bracket.inside + (bracket.link ? 1 : 0),
          );
        }
      }
    }
    at += length;
  }
  flush(text.length, text.length);
  return tokens;
}

/**
 * How many marks stand right after a backslash. They are no format, and the
 * backslash stays with them: in a path or a command, such as `build\*.dll`,
 * it belongs to the text, and nobody can tell that from an escape.
 */
function marksAfterBackslash(text: string, at: number): number {
  const mark = text[at] ?? "";
  if (mark === "`" || mark === "*" || mark === "_") {
    return runLength(text, at);
  }
  if (mark === "!" && text[at + 1] === "[") {
    return 2;
  }
  return mark === "[" || mark === "]" ? 1 : 0;
}

/**
 * Finds the end of code: the next run of exactly as many backticks from a
 * place on. The places must be asked for in the order of the text, because
 * a run before one is forgotten, so that each is looked at once.
 */
function codeEnds(
  text: string,
): (from: number, length: number) => number | undefined {
  const runs = new Map<number, number[]>();
  let at = text.lastIndexOf("`");
  while (at !== -1) {
    let start = at;
    while (text[start - 1] === "`") {
      start -= 1;
    }
    const length = at - start + 1;
    const places = runs.get(length) ?? [];
    places.push(start);
    runs.set(length, places);
    at = start === 0 ? -1 : text.lastIndexOf("`", start - 1);
  }
  return (from, length) => {
    const places = runs.get(length) ?? [];
    while ((places.at(-1) ?? from) < from) {
      places.pop();
    }
    return places.at(-1);
  };
}

/**
 * The end of `(address)` or `(address "title")` at a place, or undefined.
 * An address holds no white space, and its own parentheses are in pairs.
 */
function addressEnd(text: string, start: number): number | undefined {
  let depth = 0;
  for (let at = start; at < text.length; at += 1) {
    const character = text[at] ?? "";
    if (character === "(") {
      depth += 1;
    } else if (character === ")") {
      depth -= 1;
      if (depth === 0) {
        return at > start + 1 ? at + 1 : undefined;
      }
    } else if (character === "\\" && /[()]/.test(text[at + 1] ?? "")) {
      at += 1;
    } else if (/\s/.test(character)) {
      const title = /[ \t]+(?:"[^"\n]*"|'[^'\n]*')[ \t]*\)/y;
      title.lastIndex = at;
      return depth === 1 && at > start + 1 && title.test(text)
        ? title.lastIndex
        : undefined;
    }
    // Also without a parenthesis at the start.
    if (depth === 0 || depth > ADDRESS_NESTING) {
      return undefined;
    }
  }
  return undefined;
}

/** What stands beside a mark. */
type Side = "space" | "punctuation" | "word" | "letter";

/**
 * "word" is a Latin, Greek, or Cyrillic letter, a digit, or a letter of
 * mathematics, such as an italic x of its own or the micro sign, for which
 * Unicode names no script. A mark between two of them stands inside a word.
 * "letter" is one of any other script, for example a Chinese or an Arabic
 * one, beside which bold text can start and end.
 */
function sideOf(character: string): Side {
  if (character === "" || /\s/.test(character)) {
    return "space";
  }
  if (/[\p{P}\p{S}]/u.test(character)) {
    return "punctuation";
  }
  return /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}\p{Math}\u00b5]/u.test(
    character,
  )
    ? "word"
    : "letter";
}

/**
 * The character before a place. After a letter with combining marks, such as
 * an x with a line above it, that is the letter. The marks after anything
 * else count themselves, because they can make an emoji of a digit.
 */
function characterBefore(text: string, at: number): string {
  let end = at;
  while (/\p{M}/u.test(text.charAt(end - 1))) {
    end -= 1;
  }
  const letter = characterEndingAt(text, end);
  return /\p{L}/u.test(letter) ? letter : characterEndingAt(text, at);
}

function characterEndingAt(text: string, at: number): string {
  const pair = at > 1 ? (text.codePointAt(at - 2) ?? 0) : 0;
  return pair > 0xffff ? text.slice(at - 2, at) : text.slice(at - 1, at);
}

function characterAt(text: string, at: number): string {
  const code = text.codePointAt(at);
  return code === undefined ? "" : String.fromCodePoint(code);
}

// Marks that belong to a path, a file pattern, or an expression, with the
// character before them and the two after them.
const STARTS_NOTHING = new RegExp(
  [
    // src/_shared, /*a*/, and src/**/*.ts
    String.raw`^\/(?:_|\*(?!\*)|\*+(?!\*)[\p{P}\p{S}])`,
    // *.log, */5, and a.*
    String.raw`^[^*]?\*[./]`,
    String.raw`^\.\*(?!\*)`,
    // a._b, and {a}_b
    String.raw`^[.)\]}%]_`,
    // (a)*b, and (a)**2
    String.raw`^[)\]}]\*`,
    // COUNT(*), and f(a, *)
    String.raw`^[^*_]?[*_]+[)\]},;]`,
    // "*", and "s3:*"
    String.raw`^(["'])[*_]+\1`,
    String.raw`^:\*+["':]`,
    // A^*B
    String.raw`^\^\*(?!\*)`,
  ].join("|"),
  "u",
);
const ENDS_NOTHING = new RegExp(
  [
    // "*"
    String.raw`^(["'])[*_]+\1`,
    // /*, as in apps/*
    String.raw`^\/\*(?!\*)`,
    // (*, and (a)*(b)
    String.raw`^[([{]`,
    String.raw`^[)\]}]\*+[([{]`,
    // **/, and *.ts
    String.raw`^[\p{P}\p{S}]\*+(?:\/|\.\p{L})`,
    // a_{b}, and a_${b}
    String.raw`^[^\s]_+\$?\{`,
    // _shared_/a, and _private_.a
    String.raw`^._+(?:\/|\.\p{L})`,
  ].join("|"),
  "u",
);

function runAt(
  text: string,
  at: number,
  length: number,
  inAddress: boolean,
): Run {
  const mark = text[at] ?? "";
  const before = sideOf(characterBefore(text, at));
  const after = sideOf(characterAt(text, at + length));
  const starts =
    after !== "space" && (after !== "punctuation" || before !== "word");
  const ends =
    before !== "space" && (before !== "punctuation" || after !== "word");
  // Two stars are bold text beside a letter; a single one can be a sign of
  // multiplication there.
  const isInner = (side: Side) =>
    side === "word" || (side === "letter" && length === 1);
  const inWord = isInner(before) && isInner(after);
  const around = text.slice(Math.max(0, at - 1), at + length + 2);
  return {
    kind: "run",
    mark,
    at,
    length,
    // An underscore between two letters of any script is part of a name.
    opens:
      starts &&
      !inAddress &&
      (mark === "*" ? !inWord : !ends || before === "punctuation") &&
      !STARTS_NOTHING.test(around),
    closes:
      ends &&
      (mark === "*" ? !inWord : !starts || after === "punctuation") &&
      !ENDS_NOTHING.test(around),
    left: length,
    closed: [],
    opened: 0,
  };
}

/**
 * Finds the partners of the marks. The text of an address is on its own, so
 * no format starts inside and ends outside of it. Only the latest marks are
 * kept open, which limits the nesting and the time for a text full of them.
 */
function pairRuns(text: string, tokens: readonly Token[]): void {
  let open: Run[] = [];
  const outer: Run[][] = [];
  for (const token of tokens) {
    if (token.kind === "bracket" && token.link) {
      outer.push(open);
      open = [];
    } else if (token.kind === "address") {
      open = outer.pop() ?? [];
    } else if (token.kind === "run") {
      if (token.closes) {
        closeRuns(text, open, token);
      }
      if (token.opens && token.left > 0) {
        open.push(token);
        if (open.length > OPEN_RUNS) {
          open.shift();
        }
      }
    }
  }
}

function closeRuns(text: string, open: Run[], closer: Run): void {
  while (closer.left > 0) {
    // One mark ends no two, and two end no single one; three are both.
    const found = open.findLastIndex(
      ({ mark, left }) =>
        mark === closer.mark &&
        (left === closer.left || left === 3 || closer.left === 3),
    );
    const opener = open[found];
    if (opener === undefined) {
      return;
    }
    // What was opened in between has no partner any more.
    open.length = found;
    const size = opener.left > 1 && closer.left > 1 ? 2 : 1;
    const inner = text.slice(opener.at + opener.length, closer.at);
    if (
      !isFormatted(closer.mark, size, inner) ||
      isBetweenPlaceholders(text, opener, closer)
    ) {
      return;
    }
    opener.opened += 1;
    opener.left -= size;
    closer.closed.push(size);
    closer.left -= size;
    if (opener.left > 0) {
      open.push(opener);
    }
  }
}

/**
 * Whether two underscores join placeholders to one name, as in
 * `<a>_b_<c>`. Between two tags of HTML, the text can be italic.
 */
function isBetweenPlaceholders(text: string, from: Run, to: Run): boolean {
  const after = text.slice(to.at + to.length, to.at + to.length + 4);
  return (
    to.mark === "_" && text[from.at - 1] === ">" && /^<(?!br\b)\w/i.test(after)
  );
}

/**
 * Whether the text between two marks can be bold or italic. A single word in
 * double underscores is a name, such as `__init__`. Punctuation alone is a
 * pattern, such as `*.*`, and so is a text between two slashes, as in the
 * pattern of a folder at any depth.
 */
function isFormatted(mark: string, size: number, inner: string): boolean {
  return (
    /[A-Za-z\d]|[^\p{ASCII}\s]/u.test(inner) &&
    !(inner.startsWith("/") && inner.endsWith("/")) &&
    (mark !== "_" || size === 1 || /\s/.test(inner))
  );
}
