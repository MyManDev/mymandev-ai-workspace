import { expect, test } from "vitest";
import { RUN_ANSWER_CUT_NOTE } from "../shared/run-answer-note.ts";
import {
  BLOCK_NESTING,
  parseMarkdown,
  TABLE_COLUMNS,
  type Block,
  type Inline,
} from "./markdown.ts";

// Short forms of the data, for the expectations.
const strong = (...parts: Inline[]): Inline => ({ kind: "strong", parts });
const emphasis = (...parts: Inline[]): Inline => ({ kind: "emphasis", parts });
const code = (text: string): Inline => ({ kind: "code", text });
const paragraph = (...parts: Inline[]): Block => ({ kind: "paragraph", parts });
const heading = (...parts: Inline[]): Block => ({ kind: "heading", parts });
const quote = (...blocks: Block[]): Block => ({ kind: "quote", blocks });
const fenced = (info: string, text: string): Block => ({
  kind: "code",
  info,
  text,
});
const bullets = (...items: Block[][]): Block => ({
  kind: "list",
  ordered: false,
  items: items.map((blocks) => ({ number: "", blocks })),
});
const numbered = (...items: [string, ...Block[]][]): Block => ({
  kind: "list",
  ordered: true,
  items: items.map(([number, ...blocks]) => ({ number, blocks })),
});

/** The parts of a text that is one paragraph. */
function inline(text: string): readonly Inline[] {
  const blocks = parseMarkdown(text);
  expect(blocks, text).toHaveLength(1);
  const [block] = blocks;
  return block?.kind === "paragraph" ? block.parts : [];
}

/** Expects that a text shows as it stands. */
function expectPlain(text: string): void {
  expect(parseMarkdown(text), text).toEqual([paragraph(text)]);
}

function shownParts(parts: readonly Inline[]): string {
  return parts
    .map((part) =>
      typeof part === "string"
        ? part
        : part.kind === "code"
          ? part.text
          : shownParts(part.parts),
    )
    .join("");
}

/** Everything that is shown of a message, each block on its own lines. */
function shown(blocks: readonly Block[]): string {
  return blocks
    .map((block) => {
      switch (block.kind) {
        case "paragraph":
        case "heading":
          return shownParts(block.parts);
        case "code":
          return `${block.info}\n${block.text}`;
        case "table":
          return [block.head, ...block.rows]
            .map((row) => row.map(shownParts).join(" "))
            .join("\n");
        case "preformatted":
          return block.text;
        case "quote":
          return shown(block.blocks);
        case "list":
          return block.items
            .map(({ number, blocks }) => `${number} ${shown(blocks)}`)
            .join("\n");
        case "rule":
          return "";
      }
    })
    .join("\n");
}

/** How deep blocks and formats stand in each other. */
function depthOf(node: Block | Inline): number {
  if (typeof node === "string" || node.kind === "rule") {
    return 1;
  }
  const inner =
    "parts" in node
      ? node.parts
      : "blocks" in node
        ? node.blocks
        : "items" in node
          ? node.items.flatMap(({ blocks }) => blocks)
          : "rows" in node
            ? [node.head, ...node.rows].flat(2)
            : [];
  return 1 + inner.reduce((most, child) => Math.max(most, depthOf(child)), 0);
}

test("a paragraph keeps its single line breaks and its spaces, and a blank line ends it", () => {
  expect(parseMarkdown("One\n  two   three\n\n \t\nFour\n")).toEqual([
    paragraph("One\n  two   three"),
    paragraph("Four"),
  ]);
  expect(parseMarkdown("")).toEqual([]);
});

test("line breaks of Windows and of old systems count as line breaks, also in code", () => {
  expect(
    parseMarkdown("One\r\ntwo\r\n\r\n```\r\na\r\n\r\nb\r\n```\r\n"),
  ).toEqual([paragraph("One\ntwo"), fenced("", "a\n\nb")]);
  expect(parseMarkdown("One\rtwo")).toEqual([paragraph("One\ntwo")]);
});

test("bold and italic text, also in each other, across a line break, and beside punctuation", () => {
  expect(inline("a **b** c")).toEqual(["a ", strong("b"), " c"]);
  expect(inline("*a* and _b_")).toEqual([
    emphasis("a"),
    " and ",
    emphasis("b"),
  ]);
  expect(inline("__a b__")).toEqual([strong("a b")]);
  expect(inline("***a***")).toEqual([emphasis(strong("a"))]);
  expect(inline("**a *b* c**")).toEqual([strong("a ", emphasis("b"), " c")]);
  expect(inline("**a *b***")).toEqual([strong("a ", emphasis("b"))]);
  expect(inline("***a* b**")).toEqual([strong(emphasis("a"), " b")]);
  expect(inline("**a\nb**")).toEqual([strong("a\nb")]);
  expect(inline("(**a**), **b**: **`c()`**.")).toEqual([
    "(",
    strong("a"),
    "), ",
    strong("b"),
    ": ",
    strong(code("c()")),
    ".",
  ]);
  expect(inline("**Yes**/**No**")).toEqual([strong("Yes"), "/", strong("No")]);
  expect(inline("**src/app/** and **/users**")).toEqual([
    strong("src/app/"),
    " and ",
    strong("/users"),
  ]);
});

test("bold text works beside letters of a script without spaces, and in right-to-left text", () => {
  // Chinese: "note:" in bold, directly followed by a word.
  expect(inline("\u8bf7**\u6ce8\u610f\uff1a**\u5185\u5bb9")).toEqual([
    "\u8bf7",
    strong("\u6ce8\u610f\uff1a"),
    "\u5185\u5bb9",
  ]);
  // Hebrew and Arabic words, in the order of the text.
  expect(
    inline("\u05e9\u05dc\u05d5\u05dd **\u05e2\u05d5\u05dc\u05dd** `a`"),
  ).toEqual([
    "\u05e9\u05dc\u05d5\u05dd ",
    strong("\u05e2\u05d5\u05dc\u05dd"),
    " ",
    code("a"),
  ]);
  expect(parseMarkdown("- \u0645\u0631\u062d\u0628\u0627\n- b")).toEqual([
    bullets([paragraph("\u0645\u0631\u062d\u0628\u0627")], [paragraph("b")]),
  ]);
  // An emoji of two code units beside a mark.
  expect(inline("\u{1f600}**a**\u{1f600}")).toEqual([
    "\u{1f600}",
    strong("a"),
    "\u{1f600}",
  ]);
});

test("a mark inside a name, a calculation, a path, a file pattern, or an expression stays", () => {
  for (const text of [
    "snake_case_name and other_snake_name",
    "Look at __init__.py, __main__, and src/__tests__/a.ts.",
    "src/_shared_/a and src/_shared_/b",
    "2 * 3 * 4",
    "2*3*4 and a**b**c",
    "(a)*(b) + (c)*(d)",
    "COUNT(*) and SUM(*)",
    "f(*args, **kwargs) and g(*args, **kwargs)",
    "char *a, *b;",
    "char* a, b*",
    "src/**/*.ts and test/**/*.ts",
    "*.ts, *.tsx and *.ts,*.tsx",
    "apps/* and packages/*, not *.* or */*",
    "a.*b.* and /* a */ b /* c */",
    "**** and ____ and ~~a~~",
    "Price* and size*",
    "Exclude **/node_modules/** and **/dist/**.",
    "Exclude **/*.test.ts and dist/**.",
    "The tests match *.test.* and *.spec.* files.",
    "Remove *.log and core.* from the index.",
    '"Action": "*", "Resource": "*" and \'_\', \'_\'',
    '"Principal": "*", "Action": "s3:*", "Resource": "*"',
    '"Action": ["s3:*", "ec2:*"] and "a": "workspace:*"',
    'Use *args and "*" here',
    'eslint "**/*.ts" "**"',
    "(1+r)*P*(1-t)",
    "(a)**2 and (b)**2",
    "rate = (a / b)*100 and x*(y)",
    "\u4f53\u79ef = \u957f*\u5bbd*\u9ad8",
    "[a-z]*abc[0-9]*",
    "obj._private_.x and a._b, c_.d",
    "https://example.com/?_escaped_fragment_=a and http://a/_b_",
    "/* a */ and /*b*/ and /** c */ and /* d */",
    "* * * * *",
    "* * * * * /usr/bin/a",
    "*/5 * * * * /usr/bin/a",
  ]) {
    expectPlain(text);
  }
});

test("a mark that joins placeholders to one name stays, and so do the marks of a formula", () => {
  for (const text of [
    "{date}_report_{id}.pdf",
    "[date]_[name]_[version].zip and (a)_(b)_(c)",
    "${name}_test.ts or test_${name}.ts",
    "backup_$(date)_full_$(host).tar",
    "{a}__{b c}__{d}",
    "<project>_<env>_<region> and <a>_<b>_<c>_<d>",
    "<name>_test.ts or test_<name>.ts",
    "_config and test_{env}, or _config and test_${env}",
    "LIKE '%_test_%'",
    String.raw`\hat{y}_i = \sum_{j=1}^{n} w_j x_{ij}`,
    "$A^*A = AA^*$",
    "arn:aws:logs:*:123456789012:*",
  ]) {
    expectPlain(text);
  }
  // Beside a bracket, a colon, a percent sign, or a tag, a text has its
  // format.
  expect(inline("(a) _b_, (_c_) {_d_} [_e_]: _f_% _{g}_")).toEqual([
    "(a) ",
    emphasis("b"),
    ", (",
    emphasis("c"),
    ") {",
    emphasis("d"),
    "} [",
    emphasis("e"),
    "]: ",
    emphasis("f"),
    "% ",
    emphasis("{g}"),
  ]);
  expect(inline("a: *b*: c")).toEqual(["a: ", emphasis("b"), ": c"]);
  expect(inline("a<br>_b_<br>c <td>_d_</td>")).toEqual([
    "a<br>",
    emphasis("b"),
    "<br>c <td>",
    emphasis("d"),
    "</td>",
  ]);
  expect(inline("_a_<b> <c>_d_ e")).toEqual([
    emphasis("a"),
    "<b> <c>",
    emphasis("d"),
    " e",
  ]);
});

test("two stars stay after a letter with a combining mark and after a letter of mathematics", () => {
  for (const text of [
    // An x and a y with a line above them.
    "x\u0304**2 + y\u0304**2",
    // The micro sign, italic letters of mathematics, and the real numbers.
    "\u00b5**2 + \u00b5**2",
    "\u{1d465}**2 + \u{1d466}**2",
    "\u211d**2 + \u211d**3",
  ]) {
    expectPlain(text);
  }
  // Bold text still starts after a vowel sign of Hindi, a long vowel of
  // Japanese, a kana with a combining mark, a vowel mark of Arabic, and an
  // emoji made of a digit, of a letter, or of a sign.
  for (const [before, bold] of [
    ["\u0928\u092e\u0938\u094d\u0924\u0947", "\u0926\u0941\u0928\u093f"],
    ["\u30c7\u30fc\u30bf\u30fc", "\u30b5\u30fc\u30d0\u30fc"],
    ["\u304b\u3099", "\u5f37\u8abf"],
    ["\u0645\u064e", "\u0628\u064b"],
    ["1\ufe0f\u20e3", "a"],
    ["\u2139\ufe0f", "a"],
    ["\u26a0\ufe0f", "a"],
  ] as const) {
    expect(inline(`${before}**${bold}** b`), before).toEqual([
      before,
      strong(bold),
      " b",
    ]);
  }
  expect(inline("**cafe\u0301** a")).toEqual([strong("cafe\u0301"), " a"]);
});

test("a cron job whose times start with a star is no list and no line", () => {
  for (const text of [
    "* * * * * *",
    "* * * * * * /usr/bin/a",
    "* 2 * * *",
    "* */2 * * * /usr/bin/a",
    "* 9-17 * * 1-5 /usr/bin/a",
    "* 0,30 1 * * /usr/bin/a",
    "* 1 2 3 * *",
  ]) {
    expectPlain(text);
  }
  for (const item of [
    "3 apples",
    "2 - 4 people come",
    "1, 2, 3, 4, 5",
    "1 2 3 4 5",
    "2 * 3 * 4 = 24",
    "2 * 3 * 4 * 5",
  ]) {
    expect(parseMarkdown(`* ${item}`), item).toEqual([
      bullets([paragraph(item)]),
    ]);
  }
  expect(parseMarkdown("* 2 * **a** and *b*")).toEqual([
    bullets([paragraph("2 * ", strong("a"), " and ", emphasis("b"))]),
  ]);
  expect(parseMarkdown("* * *\n* * * *\n* * * * * * *")).toEqual([
    { kind: "rule" },
    { kind: "rule" },
    { kind: "rule" },
  ]);
});

test("code in a line keeps everything in it, with as many backticks as it needs", () => {
  expect(inline("Run `a *b* **c** [d](e) \\* <f>` now")).toEqual([
    "Run ",
    code("a *b* **c** [d](e) \\* <f>"),
    " now",
  ]);
  expect(inline("`` a`b `` and `` `c` `` and ` d `")).toEqual([
    code(" a`b "),
    " and ",
    code(" `c` "),
    " and ",
    code(" d "),
  ]);
  expect(inline("**a `b** c` d**")).toEqual([
    strong("a ", code("b** c"), " d"),
  ]);
  expect(inline("```a``` b")).toEqual([code("a"), " b"]);
});

test("an address ends at a white space or at a letter outside of ASCII, and the marks after it work again", () => {
  expect(inline("https://a.example/_b_ _c_")).toEqual([
    "https://a.example/_b_ ",
    emphasis("c"),
  ]);
  expect(inline("https://a.example\uff0c\u7136\u540e**\u91cd\u542f**")).toEqual(
    ["https://a.example\uff0c\u7136\u540e", strong("\u91cd\u542f")],
  );
});

test("a mark that is not closed stays, and does not disturb the others", () => {
  for (const text of [
    "**a",
    "a** b",
    "*a **b",
    "**a*",
    "`a",
    "``a`",
    "[a",
    "[a](b",
    "a](b)",
    "[a]",
    "** a **",
  ]) {
    expectPlain(text);
  }
  expect(inline("**a `b` *c")).toEqual(["**a ", code("b"), " *c"]);
  expect(inline("*a **b* c")).toEqual([emphasis("a **b"), " c"]);
});

test("a link and an image show their text and their address, and stay text", () => {
  expect(inline("See [the **docs**](https://example.com/a_b_c) now")).toEqual([
    "See the ",
    strong("docs"),
    " (https://example.com/a_b_c) now",
  ]);
  expect(inline("**[a](b)**")).toEqual([strong("a (b)")]);
  expect(inline("![A chart](https://example.com/a.png)")).toEqual([
    "A chart (https://example.com/a.png)",
  ]);
  expect(inline("![](a.png)")).toEqual(["(a.png)"]);
  expect(inline("[![b](c.png)](d)")).toEqual(["b (c.png) (d)"]);
  // The title and what an address says beside its place show too.
  expect(inline('[a](javascript:b "c d")')).toEqual(['a (javascript:b "c d")']);
});

test("an address with brackets shows whole", () => {
  expect(inline("[a](https://example.com/b_(c)) d")).toEqual([
    "a (https://example.com/b_(c)) d",
  ]);
  expect(inline("[a](/b/[id]/c) [d [e] f](g)")).toEqual([
    "a (/b/[id]/c) d [e] f (g)",
  ]);
});

test("brackets that are no link stay", () => {
  for (const text of [
    "handlers[name](event) and list[0](x)",
    "- [ ] a".slice(2),
    "[a][b] and [a]: https://example.com",
    "[^1] and [a]()",
    "[a](b c)",
    "[a] (b)",
    "<https://example.com>",
    "foo()[bar](baz) and a[0][1](b)",
    "^[a-z](-?[a-z0-9])*$",
    "[](int) -> bool",
  ]) {
    expectPlain(text);
  }
});

test("a format does not start inside of a link and end outside of it", () => {
  expect(inline("*a [b* c](d)")).toEqual(["*a b* c (d)"]);
  expect(inline("[a *b](c) d*")).toEqual(["a *b (c) d*"]);
});

test("HTML and its comments show as the text that they are", () => {
  const text =
    '<script>alert("a")</script>\n<!-- a comment -->\n<img src="a" onerror="b">&amp;<br/>';
  expectPlain(text);
});

test("a backslash stays, and the marks after it are no format", () => {
  for (const text of [
    String.raw`Look at C:\src\_shared and D:\_build\*.log.`,
    String.raw`The share is \\server\[team](a)\*.txt.`,
    String.raw`It writes (packages\api\_out) and .\_tmp.`,
    String.raw`copy C:\src\*.ts D:\out\*`,
    String.raw`del C:\src\*\bin\* C:\src\*\obj\*`,
    String.raw`del /s C:\src\**\*.ts C:\out\**`,
    String.raw`copy "C:\My Files\_old\*.txt" D:\_new`,
    String.raw`Remove *.log and C:\Temp\* now, and %TEMP%\* too`,
    String.raw`del build\*.dll src\_shared_\a.ts`,
    String.raw`$(ProjectDir)\_gen\*.h`,
    String.raw`snake\_case and \_\_init\_\_ and \*a\* and \**b\**`,
    "\\`a\\` and \\```b\\```",
    String.raw`\[d\](e) \![f](g) \[ x^2 \] \( y \)`,
    String.raw`find . -name \*.log -o -name \*.tmp`,
    String.raw`\d+\.\w and a\\*b*c`,
    "\\# a\n\\- b\n\\> c\n1\\. d\n\\---",
    "a\\",
  ]) {
    expectPlain(text);
  }
  expect(inline("**a\\b** and *c*\\*")).toEqual([
    strong("a\\b"),
    " and ",
    emphasis("c"),
    "\\*",
  ]);
  // In code, it is no more than another character.
  expect(inline("`C:\\src\\` and `b`")).toEqual([
    code("C:\\src\\"),
    " and ",
    code("b"),
  ]);
});

test("the note about a cut answer is a paragraph of its own, also when the cut is inside a code block, a list, or a format", () => {
  const note = paragraph(RUN_ANSWER_CUT_NOTE.trim());
  for (const text of [
    "Look:\n\n```ts\nconst a = 1;",
    "1. one\n   - two **and",
    "> quoted",
    "A [half",
  ]) {
    expect(parseMarkdown(text + RUN_ANSWER_CUT_NOTE), text).toEqual([
      ...parseMarkdown(text),
      note,
    ]);
  }
});

test("a paragraph that starts with an indent of four spaces stays as it is", () => {
  for (const text of [
    "    find . -name '*.log' -o -name '*.tmp'",
    "    echo `date` **x**\n    [a](b) _c_",
    "\tmake *a*",
  ]) {
    expectPlain(text);
  }
  expect(parseMarkdown("a\n    *b*")).toEqual([
    paragraph("a\n    ", emphasis("b")),
  ]);
});

test("a heading of each level is one line of its own, and shows no level", () => {
  expect(parseMarkdown("# a\n## b *c*\n###### d\ne")).toEqual([
    heading("a"),
    heading("b ", emphasis("c")),
    heading("d"),
    paragraph("e"),
  ]);
  expect(parseMarkdown("a\n# Learn C #")).toEqual([
    paragraph("a"),
    heading("Learn C #"),
  ]);
  for (const text of ["#122 is done", "####### a", "#", "    # a"]) {
    expectPlain(text);
  }
});

test("a horizontal line, also right below a text", () => {
  expect(parseMarkdown("a\n---\nb\n\n* * *\n___")).toEqual([
    paragraph("a"),
    { kind: "rule" },
    paragraph("b"),
    { kind: "rule" },
    { kind: "rule" },
  ]);
  for (const text of ["--", "--- a", "-*-"]) {
    expectPlain(text);
  }
});

test("a code block keeps its text, spaces, and line breaks, and its info string", () => {
  expect(
    parseMarkdown(
      'a\n```ts title="b"\nconst a = `*b*`;\n\n\tif (c) {}  \n# d\n- e\n\n```\nf',
    ),
  ).toEqual([
    paragraph("a"),
    fenced('ts title="b"', "const a = `*b*`;\n\n\tif (c) {}  \n# d\n- e\n"),
    paragraph("f"),
  ]);
  // Only a fence of the same kind, as long, and without a text ends it.
  expect(parseMarkdown("~~~\n```\n~~~~")).toEqual([fenced("", "```")]);
  expect(parseMarkdown("````md\n```ts\na\n```\n````")).toEqual([
    fenced("md", "```ts\na\n```"),
  ]);
  // The indent of the fence goes away, and more than that stays.
  expect(parseMarkdown("  ```\n  a\n    b\n c\n        ```\n  ```")).toEqual([
    fenced("", "a\n  b\nc\n      ```"),
  ]);
});

test("a code block that is not closed goes up to the end", () => {
  expect(parseMarkdown("a\n```\nb\n\n**c**\n- d")).toEqual([
    paragraph("a"),
    fenced("", "b\n\n**c**\n- d"),
  ]);
  expect(parseMarkdown("```")).toEqual([fenced("", "")]);
});

test("lists with bullets and with numbers, which stay as written", () => {
  expect(parseMarkdown("- a\n* b")).toEqual([
    bullets([paragraph("a")], [paragraph("b")]),
  ]);
  // A plus sign is no bullet, so that an added line of a change differs from
  // a removed one.
  expect(parseMarkdown("- a = 1;\n+ a = 2;")).toEqual([
    bullets([paragraph("a = 1;")]),
    paragraph("+ a = 2;"),
  ]);
  expect(parseMarkdown("3. a\n3. b\n\n10) c")).toEqual([
    numbered(
      ["3.", paragraph("a")],
      ["3.", paragraph("b")],
      ["10)", paragraph("c")],
    ),
  ]);
  expect(parseMarkdown("- a\n1. b")).toEqual([
    bullets([paragraph("a")]),
    numbered(["1.", paragraph("b")]),
  ]);
  // A task box is text.
  expect(parseMarkdown("- [ ] a\n- [x] b")).toEqual([
    bullets([paragraph("[ ] a")], [paragraph("[x] b")]),
  ]);
});

test("a list item holds what is indented below it: text, code, and other lists", () => {
  expect(
    parseMarkdown(
      "1. a\n   b\n\n   c\n   ```\n   d\n     e\n   ```\n2. f\n   - g\n     - h\n   - i\n\nj",
    ),
  ).toEqual([
    numbered(
      ["1.", paragraph("a\nb"), paragraph("c"), fenced("", "d\n  e")],
      [
        "2.",
        paragraph("f"),
        bullets([paragraph("g"), bullets([paragraph("h")])], [paragraph("i")]),
      ],
    ),
    paragraph("j"),
  ]);
  // Two columns are enough below a number, and a tab is an indent too.
  expect(parseMarkdown("1. a\n  - b\n    - c\n2. d\n\t- e")).toEqual([
    numbered(
      [
        "1.",
        paragraph("a"),
        bullets([paragraph("b"), bullets([paragraph("c")])]),
      ],
      ["2.", paragraph("d"), bullets([paragraph("e")])],
    ),
  ]);
});

test("a line without an indent ends a list, and a sentence that goes on with a number is no list", () => {
  expect(parseMarkdown("- a\nb")).toEqual([
    bullets([paragraph("a")]),
    paragraph("b"),
  ]);
  expect(parseMarkdown("Steps:\n1. a\n2. b")).toEqual([
    paragraph("Steps:"),
    numbered(["1.", paragraph("a")], ["2.", paragraph("b")]),
  ]);
  for (const text of ["It took\n14. That is a lot.", "a\n-", "-a\n1.b"]) {
    expectPlain(text);
  }
});

test("a quote holds the lines behind its mark, also lists and another quote", () => {
  expect(parseMarkdown("> a\n> - b\n>\n> > c\nd")).toEqual([
    quote(paragraph("a"), bullets([paragraph("b")]), quote(paragraph("c"))),
    paragraph("d"),
  ]);
  for (const text of [">= 5 items", ">>> print(1)", ">", "a > b"]) {
    expectPlain(text);
  }
});

/** The cells of a text that is one table, as they are shown. */
function cellsShown(text: string): string[][] {
  const blocks = parseMarkdown(text);
  expect(blocks, text).toHaveLength(1);
  const [block] = blocks;
  return block?.kind === "table"
    ? [block.head, ...block.rows].map((row) => row.map(shownParts))
    : [];
}

/** Expects that lines like a table's show as they stand. */
function expectPreformatted(text: string): void {
  expect(parseMarkdown(text), text).toEqual([{ kind: "preformatted", text }]);
}

test("a table has the cells of its rows, with their formats, and the colons of the second line align its columns", () => {
  const table = "| a | **b** |\n|---|:-:|\n| `c` | d_e_f |";
  expect(parseMarkdown(`Look:\n${table}\nf`)).toEqual([
    paragraph("Look:"),
    {
      kind: "table",
      columns: ["start", "center"],
      head: [["a"], [strong("b")]],
      rows: [[[code("c")], ["d_e_f"]]],
    },
    paragraph("f"),
  ]);
  expect(parseMarkdown("a | b | c\n:-- | --: | -\n1 | 2 | 3")).toEqual([
    {
      kind: "table",
      columns: ["start", "end", "start"],
      head: [["a"], ["b"], ["c"]],
      rows: [[["1"], ["2"], ["3"]]],
    },
  ]);
  expectPlain("a | b\nc | d");
});

test("a table's row can end early, have empty cells, and leave out the outer lines", () => {
  expect(
    cellsShown("| a | b | c |\n|-|-|-|\n| 1 |\n| | 2 | |\n3 | 4\n|"),
  ).toEqual([["a", "b", "c"], ["1"], ["", "2", ""], ["3", "4"], [""]]);
  expect(cellsShown("| | b |\n|-|-|")).toEqual([["", "b"]]);
  expect(cellsShown("| a |\n|-|\n| 1 |")).toEqual([["a"], ["1"]]);
});

test("a table ends at a line that starts another block, also when the line holds a |", () => {
  const table = "| a |\n|---|\n| 1 |";
  for (const [line, block] of [
    [
      "- Run `cat x | sort` first.",
      bullets([
        {
          kind: "paragraph",
          parts: ["Run ", code("cat x | sort"), " first."],
        },
      ]),
    ],
    ["1. a | b", numbered(["1.", paragraph("a | b")])],
    ["> a | b", quote(paragraph("a | b"))],
    ["## A | B", { kind: "heading", parts: ["A | B"] }],
    ["```a | b", { kind: "code", info: "a | b", text: "" }],
  ] as const) {
    const blocks = parseMarkdown(`${table}\n${line}`);
    expect(blocks, line).toHaveLength(2);
    expect(blocks[0]?.kind, line).toBe("table");
    expect(blocks[1], line).toEqual(block);
  }
});

test("a row without a line at its start can begin like a quote, a list, or a heading", () => {
  expect(
    cellsShown(
      "Count | Result\n--- | ---\n> 5 | slow\n< 5 | fast\n- | none\n1. Build | a\n# general | b",
    ),
  ).toEqual([
    ["Count", "Result"],
    ["> 5", "slow"],
    ["< 5", "fast"],
    ["-", "none"],
    ["1. Build", "a"],
    ["# general", "b"],
  ]);
});

test("a line inside a cell is text after a backslash, and in code also without one", () => {
  expect(cellsShown("| a | b |\n|-|-|\n| x \\| y | `p \\| q` |")).toEqual([
    ["a", "b"],
    ["x | y", "p | q"],
  ]);
  expect(cellsShown("| a | b |\n|-|-|\n| `x || y` | ``p | ` | q`` |")).toEqual([
    ["a", "b"],
    ["x || y", "p | ` | q"],
  ]);
  // Two backslashes are one that stays, and the mark.
  expect(cellsShown("| a | b |\n|-|-|\n| x \\\\| y | z |")).toEqual([
    ["a", "b"],
    ["x \\| y", "z"],
  ]);
  expectPlain("a \\| b");
  // A backtick after a backslash starts no code.
  expectPreformatted("| a | b |\n|-|-|\n| \\`x | y` | z |");
  // A single backtick in two cells is no code.
  expect(cellsShown("| a | b | c |\n|-|-|-|\n| ` | 1 | ` |")).toEqual([
    ["a", "b", "c"],
    ["`", "1", "`"],
  ]);
});

test("a table whose cells fit no columns, or with too many columns, stays the text that it is", () => {
  for (const text of [
    "| a | b |\n|-|\n| 1 | 2 |",
    "| a |\n|-|-|\n| 1 |",
    "| a | b |\n|-|-|\n| 1 | 2 | 3 |",
    "| a | b |\n|- -|-|\n| 1 | 2 |",
    "| a | b |\n||-|\n| 1 | 2 |",
    "| a | b |\n|-:-|-|",
    // A drawing without any text, and lines that are indented like code.
    "|      |\n|------|\n|      |",
    "    | a | b |\n    |---|---|\n    | 1 | 2 |",
  ]) {
    expectPreformatted(text);
  }
  const row = (cell: string, count: number) => `|${`${cell}|`.repeat(count)}`;
  const wide = (count: number) =>
    [row("a", count), row("-", count), row("1", count)].join("\n");
  expect(cellsShown(wide(TABLE_COLUMNS))[1]).toHaveLength(TABLE_COLUMNS);
  expectPreformatted(wide(TABLE_COLUMNS + 1));
});

test("beyond the limit of the nesting, the marks of quotes and lists stay as text", () => {
  const quotes = (count: number) => "> ".repeat(count) + "a";
  let block: Block = paragraph("a");
  for (let level = 0; level < BLOCK_NESTING; level += 1) {
    block = quote(block);
  }
  expect(parseMarkdown(quotes(BLOCK_NESTING))).toEqual([block]);
  const deeper = parseMarkdown(quotes(BLOCK_NESTING + 3));
  expect(shown(deeper)).toBe("> > > a");

  const list = Array.from(
    { length: BLOCK_NESTING + 2 },
    (_, level) => `${"  ".repeat(level)}- ${String(level)}`,
  ).join("\n");
  expect(shown(parseMarkdown(list))).toContain("- 6\n  - 7");
});

/**
 * The longest message in UTF-16 code units: the protocol's limit
 * (`LIMITS.messageBody`) counts an emoji as one character, which is two.
 */
const MESSAGE_LENGTH = 32_000;

const REPEATED: readonly string[] = [
  "*",
  "_",
  "`",
  "~",
  "[",
  "]",
  "(",
  "!",
  "\\",
  "#",
  ">",
  "|",
  "-",
  " ",
  "\n",
  "\t",
  "> ",
  "- ",
  "1. ",
  "* a ",
  "*a ",
  "a* ",
  "**a ",
  "_a ",
  "*a **b ",
  "*(",
  "`a",
  "` `` ",
  "[a](",
  "[](a ",
  '[](a "',
  "[](a 'b [](c \"",
  "[*a ",
  "](",
  "](a)",
  "![",
  "<!--",
  "\\*",
  "\\",
  "\\***a ",
  "://_a",
  "https://a ",
  "* * * ",
  "    ",
  "a\n",
  "a\n\n",
  "- a\n",
  "-\n",
  "> a\n",
  "```\n",
  "```a\n",
  "- ```\n",
  "|\n",
  "|-\n",
  "a|b\n-|-\n",
  "|a|b|\n|-|-|\n",
  "- a\n\n\n",
  "1\\. ",
  "\u{1f600}*",
  "\u0304",
  "a\u0304**",
  "<a>_b_",
  "{a}_",
  "* 2 ",
  "* 2 3 4 * ",
];

/** Texts of about this length that take the most steps. */
function hardTexts(length: number): string[] {
  const fill = (text: string) =>
    text.repeat(Math.ceil(length / text.length)).slice(0, length);
  const half = (text: string) => fill(text).slice(0, length / 2);
  const lines = Math.floor(Math.sqrt(length));
  return [
    ...REPEATED.map(fill),
    ...REPEATED.map((text) => `${fill(text)}a`),
    // Tables with many rows, and with one row that holds much code.
    `|a|b|\n|-|-|\n${fill("|\n")}`,
    `|a|b|\n|-|-|\n${fill("|`a` *b* \\| `")}`,
    `|a|b|\n|-|-|\n${fill("``a|`")}`,
    // Many openings before as many ends.
    half("*a ") + half("a* "),
    half("*a **b ") + half("c** d* "),
    half("_a ") + half("b* "),
    half("[") + half("](a)"),
    half("*[") + half("](a)*"),
    half("[](") + " " + half(")"),
    half("[a](") + half(")"),
    // Every length of a run of backticks once.
    Array.from({ length: lines }, (_, index) => "`".repeat(index + 1)).join(
      " ",
    ),
    // Lists that stand deeper and deeper in each other.
    Array.from({ length: lines }, (_, index) => `${" ".repeat(index)}- a`).join(
      "\n",
    ),
    Array.from(
      { length: lines },
      (_, index) => `${"  ".repeat(index)}1. a\n`,
    ).join("\n"),
  ];
}

test("the time grows about linearly: every worst case at 5 times the longest message is read in seconds, where a square would take much longer", () => {
  const slow = hardTexts(5 * MESSAGE_LENGTH).filter((text) => {
    const start = performance.now();
    parseMarkdown(text);
    return performance.now() - start > 5_000;
  });
  expect(slow.map((text) => text.slice(0, 20))).toEqual([]);
}, 120_000);

test("the nesting of what is shown has a limit for every text", () => {
  for (const text of hardTexts(MESSAGE_LENGTH)) {
    const deepest = parseMarkdown(text).reduce(
      (most, block) => Math.max(most, depthOf(block)),
      0,
    );
    expect(deepest, text.slice(0, 20)).toBeLessThan(64);
  }
});

/** Numbers from 0 up to a limit, the same in every run. */
function sequence(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
}

const PIECES: readonly string[] = [
  ..."*_`~#>-+[]()!\\|:. \n\n\t",
  ..."abz059<&/=\"',;",
  "**",
  "***",
  "```",
  "```ts\n",
  "\n\n",
  "\n- ",
  "\n  - ",
  "\n1. ",
  "\n   ",
  "\n> ",
  "\n# ",
  "\n---\n",
  "|-|\n",
  "\n|a|b|\n|-|:-:|\n|",
  "|",
  "\\|",
  "](",
  "[a](b)",
  "![c](d)",
  "<!-- ",
  " a ",
  "\u00e9",
  "\u05d0",
  "\u6ce8",
  "\u{1f600}",
  "\r\n",
];

function randomText(next: (limit: number) => number): string {
  return Array.from(
    { length: 1 + next(40) },
    () => PIECES[next(PIECES.length)] ?? "",
  ).join("");
}

/** The random texts for which a check does not hold, of many. */
function failures(seed: number, holds: (text: string) => boolean): string[] {
  const next = sequence(seed);
  return Array.from({ length: 5_000 }, () => randomText(next))
    .filter((text) => !holds(text))
    .map((text) => JSON.stringify(text));
}

test("of any text, every character that is no mark is shown, in its order, and nothing is added but a space before an address", () => {
  const withoutMarks = (text: string) =>
    // The backslash before a line is the mark of a table's cell.
    text.replace(/[*_`~#>\-[\]()!|\\:\s]/g, "");
  expect(
    failures(122, (text) => {
      const result = shown(parseMarkdown(text));
      // What is shown, marks too, stands in the text in this order.
      let at = 0;
      const inOrder = [...result.replace(/\s/g, "")].every((character) => {
        at = text.indexOf(character, at) + 1;
        return at > 0;
      });
      return inOrder && withoutMarks(result) === withoutMarks(text);
    }),
  ).toEqual([]);
});

test("of any text without an address, words stay apart where white space stood, and stay together where none did", () => {
  const words = (text: string) =>
    text
      // Two cells of a table stand apart, with or without a backslash.
      .replace(/[|\\]/g, " ")
      .replace(/[*_`~#>\-[\]()!:]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  expect(
    failures(27, (random) => {
      const text = random.replaceAll("(", "");
      return words(shown(parseMarkdown(text))) === words(text);
    }),
  ).toEqual([]);
});
