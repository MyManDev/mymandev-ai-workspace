// Checks of the renderer's stylesheets. They live here, with the Node.js
// types, because Vitest hands a CSS file to a renderer test as an empty
// string, and the renderer's own tests have no Node.js API to read it.
import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { TABLE_COLUMNS } from "../src/renderer/markdown.ts";
import {
  AGENT_RUN_STATES,
  type AgentRunStateView,
} from "../src/shared/ipc-contract.ts";

const RENDERER = new URL("../src/renderer/", import.meta.url);

const STYLESHEETS = readdirSync(RENDERER, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".css"))
  .sort();

const CSS = readFileSync(new URL("styles.css", RENDERER), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/**
 * The url() and @import references of a stylesheet that leave the page's own
 * files: a URL with a scheme, or a protocol-relative URL.
 */
function externalReferences(css: string): string[] {
  const targets = [
    ...[...css.matchAll(/url\(\s*(["']?)(.*?)\1\s*\)/gi)].map(
      (match) => match[2] ?? "",
    ),
    ...[...css.matchAll(/@import\s+(["'])(.*?)\1/gi)].map(
      (match) => match[2] ?? "",
    ),
  ];
  return targets.filter((target) =>
    /^\s*(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target),
  );
}

/** The declarations of the first rule with exactly this selector. */
function rule(selector: string): string {
  const start = CSS.indexOf(`${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return CSS.slice(start, CSS.indexOf("}", start));
}

/** The color tokens of a rule, as "name: value". */
function colorTokens(declarations: string): string[] {
  return [...declarations.matchAll(/^\s*(--color-[\w-]+):\s*([^;]+);/gm)].map(
    ([, name, value]) => `${name ?? ""}: ${value ?? ""}`,
  );
}

function names(tokens: readonly string[]): string[] {
  return tokens.map((token) => token.slice(0, token.indexOf(":")));
}

/**
 * The declarations of every rule whose selector list holds exactly this
 * selector, at the top level or inside an at-rule.
 */
function rulesWith(selector: string): string[] {
  return [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) =>
      (selectors ?? "").split(",").some((item) => item.trim() === selector),
    )
    .map(([, , declarations]) => declarations ?? "");
}

/** The media query of the windows whose columns scroll by themselves. */
const WIDE = "@media (width > 64rem)";

/** The declarations of the rule with exactly this selector in an at-rule. */
function ruleIn(atRule: string, selector: string): string {
  const start = CSS.indexOf(`${atRule} {`);
  expect(start, atRule).toBeGreaterThanOrEqual(0);
  const block = CSS.slice(start, CSS.indexOf("\n}", start));
  const opening = `\n  ${selector} {`;
  const found = block.indexOf(opening);
  expect(found, selector).toBeGreaterThanOrEqual(0);
  const declarations = found + opening.length;
  return block.slice(declarations, block.indexOf("}", declarations));
}

test("the check finds references to other origins and schemes", () => {
  expect(
    externalReferences(
      [
        '@import "https://example.invalid/theme.css";',
        "@import './local.css';",
        '.a { background: url("https://example.invalid/a.png"); }',
        ".b { background: url(//example.invalid/b.png); }",
        ".c { background: url( 'data:image/png;base64,AAAA' ); }",
        '.d { background: url("./d.svg"); }',
        ".e { background: url(e.png); }",
      ].join("\n"),
    ),
  ).toEqual([
    "https://example.invalid/a.png",
    "//example.invalid/b.png",
    "data:image/png;base64,AAAA",
    "https://example.invalid/theme.css",
  ]);
});

test("no renderer stylesheet loads anything from outside the page's own files", () => {
  expect(STYLESHEETS).toEqual(["styles.css"]);
  for (const file of STYLESHEETS) {
    expect(
      externalReferences(readFileSync(new URL(file, RENDERER), "utf8")),
    ).toEqual([]);
  }
});

test("the dark theme sets every color token, the same for the system setting and for data-theme", () => {
  const light = colorTokens(rule(":root"));
  const systemDark = colorTokens(rule(':root:not([data-theme="light"])'));
  const manualDark = colorTokens(rule(':root[data-theme="dark"]'));

  expect(light.length).toBeGreaterThan(0);
  expect(names(systemDark)).toEqual(names(light));
  expect(manualDark).toEqual(systemDark);
  expect(systemDark).not.toEqual(light);
  expect(CSS).toMatch(/@media \(prefers-color-scheme: dark\) \{\s*:root:not/);
  expect(rule(':root[data-theme="light"]')).toContain("color-scheme: light;");
  expect(rule(':root[data-theme="dark"]')).toContain("color-scheme: dark;");
});

test("colors are written only in color tokens, so the visual design can replace them there", () => {
  const literals = CSS.split("\n").filter(
    (line) =>
      /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|lab|lch)\(/i.test(line) &&
      !/^\s*--color-[\w-]+:/.test(line),
  );

  expect(literals).toEqual([]);
});

/** The rule of a status dot in forced colors, over the color of any state. */
const FORCED_DOT: unknown = expect.stringMatching(
  /^\s*forced-color-adjust: none;\s*background: CanvasText !important;\s*$/,
);

test("the dot of each of the six run states has the status color of its state", () => {
  const tokens: Readonly<Record<AgentRunStateView, string>> = {
    queued: "--color-status-transition",
    running: "--color-status-running",
    awaiting_input: "--color-status-transition",
    completed: "--color-status-neutral",
    failed: "--color-status-failed",
    cancelled: "--color-status-neutral",
  };

  expect(rulesWith(".agent-run-dot")).toEqual([
    expect.stringContaining("background: var(--color-status-neutral);"),
    FORCED_DOT,
  ]);
  for (const state of AGENT_RUN_STATES) {
    const rules = rulesWith(`.agent-run[data-state="${state}"] .agent-run-dot`);
    expect(rules, state).toHaveLength(1);
    expect(rules[0]?.trim(), state).toBe(`background: var(${tokens[state]});`);
  }
  // The dot of an agent has the color of the same state of a run, and stays
  // neutral without one.
  for (const state of ["queued", "running", "awaiting_input"] as const) {
    const rules = rulesWith(
      `.agent-state[data-state="${state}"] .agent-run-dot`,
    );
    expect(rules, state).toHaveLength(1);
    expect(rules[0]?.trim(), state).toBe(`background: var(${tokens[state]});`);
  }
  expect(rulesWith('.agent-state[data-state="none"] .agent-run-dot')).toEqual(
    [],
  );
});

test("a person's presence dot has the status colors, neutral and green while online, beside its text (#29)", () => {
  expect(rulesWith(".person-presence-dot")).toEqual([
    expect.stringContaining("background: var(--color-status-neutral);"),
    FORCED_DOT,
  ]);
  const online = rulesWith(
    '.person-presence[data-presence="online"] .person-presence-dot',
  );
  expect(online).toHaveLength(1);
  expect(online[0]?.trim()).toBe("background: var(--color-status-ok);");
  // No other state has a rule of its own: offline keeps the neutral dot.
  expect(CSS.match(/data-presence=/g)).toHaveLength(1);
  expect(rule(".person-presence")).toContain("align-items: center;");
});

test("a chat message body keeps its line breaks and spaces, and a long word wraps", () => {
  const rules = rulesWith(".message-body");
  expect(rules.some((rule) => rule.includes("white-space: pre-wrap;"))).toBe(
    true,
  );
  expect(rules.some((rule) => rule.includes("overflow-wrap: anywhere;"))).toBe(
    true,
  );
  // No rule that names a body sets another white-space.
  const others = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => (selectors ?? "").includes(".message-body"))
    .flatMap(([, , declarations]) => [
      ...(declarations ?? "").matchAll(/white-space:\s*([^;]+);/g),
    ])
    .map(([, value]) => value);
  expect(others).toEqual(["pre-wrap"]);
});

test("a table in an agent's message is at most as wide as the text, and its head keeps every column, up to the most columns, as wide as a short word", () => {
  expect(rule(".message-markdown table")).toContain("max-width: 100%;");
  // The unit is a share of the width that the table has, also in a list.
  expect(rule(".message-markdown .markdown-table")).toContain(
    "container-type: inline-size;",
  );
  expect(rule(".message-markdown th")).toContain(
    "min-width: min(var(--size-cell), 100cqi / 6);",
  );
  const many = ".message-markdown th:first-child:nth-last-child(n + 7)";
  expect(rule(`${many},\n${many} ~ th`)).toContain(
    `min-width: min(var(--size-cell-small), 100cqi / ${String(TABLE_COLUMNS)});`,
  );
});

test("the cells of a table wrap, stand apart, and are aligned as their column says, with a line below each row", () => {
  expect(rule(".message-markdown tr")).toContain(
    "border-block-end: var(--border-width) solid var(--color-divider);",
  );
  const cells = rule(".message-markdown :is(th, td)");
  expect(cells).toContain("padding-inline: 0 var(--space-3);");
  expect(cells).toContain("text-align: start;");
  expect(CSS).not.toMatch(
    /\.message-markdown[^{}]*\b(?:table|t[hdr]|:is\(th, td\))[^{}]*\{[^{}]*(?:white-space|overflow-wrap|word-break):/,
  );
  for (const align of ["center", "end"]) {
    expect(rule(`.message-markdown [data-align="${align}"]`)).toContain(
      `text-align: ${align};`,
    );
  }
});

test("code and a table in an agent's message wrap and keep their spaces, no part of the message is cut or scrolls, and nothing is added to its text", () => {
  const code = rule(".message-markdown pre");
  expect(code).toContain("white-space: pre-wrap;");
  expect(code).toContain("overflow-wrap: anywhere;");
  expect(code).toContain("font-family: var(--font-family-mono);");
  const rules = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(
    ([, selectors]) => /\.(?:message-)?markdown/.test(selectors ?? ""),
  );
  expect(rules.length).toBeGreaterThan(0);
  for (const [, selectors, declarations] of rules) {
    expect(selectors).not.toMatch(/::?(?:before|after|marker)/);
    expect(declarations).not.toMatch(
      /overflow(?:-[xy]|-block|-inline)?:|text-overflow|line-clamp|(?:^|\s)(?:max-)?(?:height|block-size):|display: none|visibility|color: transparent/,
    );
  }
});

test("a GitHub login on the people screen and a workspace ID on the join screen are shown in the monospace font, and a long name, workspace name, or workspace ID wraps", () => {
  // ADR 0014: the login is shown in a monospace font, so that a display
  // name cannot pass for it.
  expect(rulesWith(".person-login")).toEqual([
    expect.stringContaining("font-family: var(--font-family-mono);"),
  ]);
  expect(rule(".person")).toContain("overflow-wrap: anywhere;");
  // A workspace ID on the join screen, so that similar characters stay
  // apart, and a long one wraps.
  expect(rulesWith(".workspace-id")).toEqual([
    expect.stringContaining("font-family: var(--font-family-mono);"),
  ]);
  expect(rule(".workspace-id")).toContain("overflow-wrap: anywhere;");
  expect(rule(".people-workspace")).toContain("overflow-wrap: anywhere;");
});

test("the messages are no items of a flex or grid column, which would measure each of them again with every key in the composer", () => {
  const rules = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(
    ([, selectors]) =>
      /\.message-list(?![\w-])\s*(?:,|$)/.test(selectors ?? ""),
  );
  expect(rules.length).toBeGreaterThan(0);
  for (const [, , declarations] of rules) {
    expect(declarations).not.toMatch(/\bdisplay: (?:inline-)?(?:flex|grid)/);
  }
  expect(rule(".message-list > li + li")).toContain("margin-block-start:");
});

test("a project's row on the home screen wraps a long name, and its border shows in forced colors", () => {
  const row = rule(".home-project");
  expect(row).toContain("overflow-wrap: anywhere;");
  expect(row).toContain("border-color: transparent;");
  expect(row).not.toMatch(/border(-width)?: 0/);
});

test("in forced colors, where each project's row on the home screen shows its border, a gap like the sidebar's takes the place of the dividers", () => {
  expect(rulesWith(".home-projects li")).toEqual([
    expect.stringContaining("border-block-end: var(--border-width) solid"),
    expect.stringMatching(/^\s*border-block-end: none;\s*$/),
  ]);
  expect(rulesWith(".home-projects").at(-1)).toMatch(
    /^\s*display: grid;\s*gap: var\(--space-half\);\s*$/,
  );
  expect(rule(".nav-list")).toContain("gap: var(--space-half);");
  // The block for forced colors is the last one of the sheet.
  const forced = CSS.slice(CSS.indexOf("@media (forced-colors: active)"));
  expect(forced).toContain(".home-projects li {");
  expect(forced).toContain(".home-projects {");
});

test("no scrolling is animated (#575)", () => {
  expect(CSS).not.toMatch(/scroll-behavior/);
});

test("the selected navigation item and tab keep a mark in forced colors", () => {
  expect(CSS).toMatch(
    /@media \(forced-colors: active\) \{\s*\.nav-item\[aria-current\],\s*\.panel-tab\[aria-selected="true"\] \{\s*text-decoration: underline;/,
  );
});

test("the workspace ID on the people screen is shown in the monospace font in one rule, and a long one wraps", () => {
  // So that similar characters stay apart when someone types the ID.
  expect(rulesWith(".workspace-id")).toEqual([
    expect.stringContaining("font-family: var(--font-family-mono);"),
  ]);
  expect(rule(".workspace-id")).toContain("overflow-wrap: anywhere;");
  // Nothing keeps the person from selecting it.
  expect(CSS).not.toMatch(/user-select:\s*none/);
});

test("the sidebar's dot of unseen claims has the accent color, and in forced colors the system color of a button's text", () => {
  expect(rulesWith(".nav-marker")).toEqual([
    expect.stringContaining("background: var(--color-accent);"),
    expect.stringMatching(
      /^\s*forced-color-adjust: none;\s*background: ButtonText;\s*$/,
    ),
  ]);
});

test("in forced colors every dot, each project's square, and the product's mark keep a ground, in the system color of the text beside them", () => {
  const start = CSS.indexOf("@media (forced-colors: active)");
  // Every part of the size of a dot, so that a new one is not forgotten.
  const dots = [...CSS.slice(0, start).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, , declarations]) =>
      /(^|\s)width: var\(--size-dot\);/.test(declarations ?? ""),
    )
    .flatMap(([, selectors]) => (selectors ?? "").split(","))
    .map((selector) => selector.trim());
  expect(dots).toEqual([
    ".runtime-status-dot",
    ".connection-status-dot",
    ".person-presence-dot",
    ".agent-run-dot",
    ".decision-dot",
    "[data-tint] > button::before",
    ".nav-marker",
  ]);
  for (const selector of [...dots, ".shell-header::before"]) {
    expect(rulesWith(selector).at(-1), selector).toMatch(
      /^\s*forced-color-adjust: none;\s*background: (?:CanvasText(?: !important)?|ButtonText);\s*$/,
    );
  }
  // The rule of a state is more specific than the one of its dot.
  for (const selector of dots.slice(0, 5)) {
    expect(rulesWith(selector).at(-1), selector).toEqual(FORCED_DOT);
  }
  // A tint's rule is as specific as the squares' one, so the later one wins.
  expect(CSS.lastIndexOf("[data-tint] > button::before")).toBeGreaterThan(
    CSS.lastIndexOf("background: var(--color-tint-"),
  );
  // Nothing outside forced colors is stronger than the color of a state.
  expect(CSS.slice(0, start)).not.toContain("!important");
});

test("a dialog keeps a margin at both sides of a narrow window, and the browser's own margin above and below it, where it scrolls inside", () => {
  for (const selector of [".people-dialog", ".switch-question"]) {
    const rules = rulesWith(selector);
    expect(rules, selector).toHaveLength(1);
    expect(rules[0], selector).toContain(
      "width: calc(100% - 2 * var(--space-4));",
    );
    expect(rules[0], selector).toContain("max-width: var(--size-dialog);");
    // The browser gives a modal dialog a largest height and lets it scroll.
    expect(rules[0], selector).not.toMatch(
      /(^|[;{\s])(?:(?:max-)?height|(?:max-)?block-size|margin|inset|overflow(?:-y|-block)?)\s*:/,
    );
  }
});

test("a quiet button stays without a box while it does nothing, also under the pointer", () => {
  for (const state of [":disabled", '[aria-disabled="true"]']) {
    for (const selector of [
      `.button-quiet${state}`,
      `.button-quiet${state}:hover`,
    ]) {
      const rules = rulesWith(selector);
      expect(rules, selector).toHaveLength(1);
      expect(rules[0], selector).toContain("border-color: transparent;");
      expect(rules[0], selector).toContain("background: transparent;");
    }
  }
});

test("the first heading of the agent panel moves up only while the live regions above it are empty", () => {
  const selectors = [...CSS.matchAll(/([^{}]+)\{[^{}]*\}/g)]
    .flatMap(([, list]) => (list ?? "").split(","))
    .map((selector) => selector.trim())
    .filter((selector) => /\+\s*\.agent-runs-heading$/.test(selector));
  expect(selectors).toEqual([
    ".agent-status:empty + .agent-runs-heading",
    ".agent-status:empty + .agent-note:empty + .agent-runs-heading",
  ]);
});

test("the first title of the repository panel stands as high as the first one of the agent panel", () => {
  const start = "margin-block-start: var(--space-1);";
  expect(
    rulesWith(
      ".panel-content > h2 + .repository-section > .repository-section-title",
    )[0],
  ).toContain(start);
  expect(rulesWith(".agent-status:empty + .agent-runs-heading")[0]).toContain(
    start,
  );
});

test("the first title of each part of the People screen stands as close to its divider as on the other screens", () => {
  for (const part of [".recent-claims", ".invitations", ".join-requests"]) {
    expect(
      rulesWith(`${part} > .people-heading:first-child`)[0],
      part,
    ).toContain("margin-block-start: 0;");
  }
});

test("only the side panel's own title is out of sight, not the title of a dialog inside the panel", () => {
  expect(rulesWith(".panel-content > h2")[0]).toContain("position: absolute;");
  expect(rulesWith(".project-panel h2")).toEqual([]);
  expect(rulesWith(".panel-content h2")).toEqual([]);
});

test("the band of the running commands stays in view, takes at most a third of the window, and scrolls inside, and a long command wraps", () => {
  const band = rule("\n.agent-commands");
  expect(band).toContain("position: sticky;");
  expect(band).toContain("max-block-size: 33vh;");
  expect(band).toContain("overflow-y: auto;");
  const command = rule(".agent-command");
  expect(command).toContain("white-space: pre-wrap;");
  expect(command).toContain("overflow-wrap: anywhere;");
});

/**
 * The elements around a recent claim's row, from the root down to the row
 * itself: html, body, the #root div, the shell's div (also with a project
 * open), its main column, the People screen's section, the recent claims'
 * section, their list, and the row.
 */
const CLAIM_ROW_ANCESTORS = {
  tags: new Set(["html", "body", "div", "main", "section", "ul", "li"]),
  classes: new Set([
    "shell",
    "shell-project",
    "shell-main",
    "recent-claims",
    "people-list",
    "person",
  ]),
  ids: new Set(["root"]),
};

/**
 * A list of selectors with `:x` for each `:has()`, `:is()`, `:not()`, and
 * `:where()`, whose commas, spaces, and classes belong to another element or
 * only narrow the match. A compound of such a pseudo-class alone keeps its
 * place, so that it still counts as one that may match every element.
 */
function withoutArguments(selectors: string): string {
  let list = selectors;
  let shorter = list.replace(/:(?:has|is|not|where)\([^()]*\)/gi, ":x");
  while (shorter !== list) {
    list = shorter;
    shorter = list.replace(/:(?:has|is|not|where)\([^()]*\)/gi, ":x");
  }
  return list;
}

/**
 * Whether the last compound of a selector may match one of the row's
 * ancestors: its type, classes, and ID all fit one of them. Attributes and
 * pseudo-classes are ignored, so that the check errs toward a match.
 */
function mayMatchClaimRowAncestor(selector: string): boolean {
  const compound =
    withoutArguments(selector)
      .trim()
      .split(/\s*[\s>+~]\s*/)
      .at(-1) ?? "";
  if (compound.includes("::")) {
    return false;
  }
  const tag = /^[a-z][\w-]*|^\*/i.exec(compound)?.[0];
  const classes = [...compound.matchAll(/\.([\w-]+)/g)].map(
    ([, name]) => name ?? "",
  );
  const ids = [...compound.matchAll(/#([\w-]+)/g)].map(
    ([, name]) => name ?? "",
  );
  return (
    (tag === undefined ||
      tag === "*" ||
      CLAIM_ROW_ANCESTORS.tags.has(tag.toLowerCase())) &&
    classes.every((name) => CLAIM_ROW_ANCESTORS.classes.has(name)) &&
    ids.every((name) => CLAIM_ROW_ANCESTORS.ids.has(name))
  );
}

/**
 * The declarations that make an element scroll, clip, or be fixed or
 * sticky: `overflow` and its axes, but not `overflow-wrap`; a fixed or
 * sticky `position`; `contain`, whose paint containment (`paint`,
 * `content`, `strict`) clips like `overflow: clip`, and whose other values
 * no element around a row needs; `content-visibility`, which applies paint
 * containment; `clip-path`, also with its `-webkit-` prefix; and the legacy
 * `clip` (#285). Property names and keywords are matched in any case, as
 * CSS reads them.
 */
const CLIPPING_DECLARATIONS: readonly RegExp[] = [
  /(^|[;{\s])overflow(-x|-y|-block|-inline)?\s*:/i,
  /position\s*:\s*(-webkit-)?(fixed|sticky)/i,
  /(^|[;{\s])contain\s*:/i,
  /(^|[;{\s])content-visibility\s*:/i,
  /(^|[;{\s])(-webkit-)?clip-path\s*:/i,
  /(^|[;{\s])clip\s*:/i,
];

test("the check of the elements around a claim's row finds every declaration that scrolls, clips, or is fixed or sticky, and no other", () => {
  const found = (declaration: string) =>
    CLIPPING_DECLARATIONS.some((pattern) =>
      pattern.test(`\n  display: block;\n  ${declaration}\n`),
    );
  for (const declaration of [
    "overflow: auto;",
    "overflow-y: hidden;",
    "overflow-inline: clip;",
    "Overflow: Hidden;",
    "position: fixed;",
    "position: sticky;",
    "position: -webkit-sticky;",
    "POSITION: STICKY;",
    "contain: paint;",
    "contain: content;",
    "contain: strict;",
    "contain: layout;",
    "contain: size;",
    "CONTAIN: paint;",
    "content-visibility: auto;",
    "content-visibility: hidden;",
    "clip-path: inset(0);",
    "-webkit-clip-path: inset(0);",
    "Clip-Path: inset(0);",
    "clip: rect(0 0 0 0);",
  ]) {
    expect(found(declaration), declaration).toBe(true);
  }
  for (const declaration of [
    "overflow-wrap: anywhere;",
    "position: relative;",
    "contain-intrinsic-size: auto 40px;",
    "--contain: paint;",
    "--clip-path: inset(0);",
    "clip-rule: evenodd;",
    "background-clip: text;",
    "--clip: rect(0 0 0 0);",
  ]) {
    expect(found(declaration), declaration).toBe(false);
  }
});

/**
 * The preludes of the rules nested in a style rule, at any depth: a style
 * rule or an at-rule. The rule extraction of these checks reads a rule's
 * declarations only up to its first brace, so a rule nested in another
 * would hide the declarations of its parent. A rule inside an at-rule such
 * as `@media` is not nested in this sense. A brace inside a string is not
 * told apart; the stylesheet has none.
 */
function nestedRules(css: string): string[] {
  const parents: string[] = [];
  const nested: string[] = [];
  let start = 0;
  for (const { 0: mark, index } of css.matchAll(/[{};]/g)) {
    if (mark === "{") {
      const prelude = css.slice(start, index).trim();
      if (parents.some((parent) => !parent.startsWith("@"))) {
        nested.push(prelude);
      }
      parents.push(prelude);
    } else if (mark === "}") {
      parents.pop();
    }
    start = index + 1;
  }
  return nested;
}

test("no style rule of the stylesheet holds a nested rule, which the checks of the rules' declarations would read without the parent's declarations", () => {
  expect(
    nestedRules(".a { color: red; .b { color: blue; } overflow: auto; }"),
  ).toEqual([".b"]);
  expect(nestedRules(".a { &:hover { color: red; } }")).toEqual(["&:hover"]);
  expect(
    nestedRules(".a { @media (width < 10rem) { overflow: auto; } }"),
  ).toEqual(["@media (width < 10rem)"]);
  expect(
    nestedRules("@media (forced-colors: active) { .a { color: red; } }"),
  ).toEqual([]);
  expect(
    nestedRules("@media (x) { @supports (y) { .a { color: red; } } }"),
  ).toEqual([]);
  expect(CSS).toContain("@media");
  expect(nestedRules(CSS)).toEqual([]);
});

test("around a recent claim's row only the middle column scrolls, which is as tall as the window there, and nothing else scrolls, clips, or is fixed or sticky, so that the viewport is the visible area that counts a tall row as seen (#276)", () => {
  // isRowInView compares a row's visible part with the observer's
  // rootBounds, the viewport; a scrolling, clipping, or fixed ancestor that
  // is lower than the window would make the visible area smaller than that.
  const rules = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(([, selectors, declarations]) => ({
      selectors: withoutArguments(selectors ?? "")
        .split(",")
        .map((item) => item.trim())
        .filter((item) => !item.startsWith("@")),
      declarations: declarations ?? "",
    }))
    .map((found) => ({
      ...found,
      selectors: found.selectors.filter(mayMatchClaimRowAncestor),
    }))
    .filter((found) => found.selectors.length > 0);
  const matched = new Set(rules.flatMap((found) => found.selectors));
  for (const selector of [
    "body",
    ".shell",
    ".shell-project",
    ".shell-main",
    ".recent-claims",
    ".people-list",
    ".person",
  ]) {
    expect(matched, selector).toContain(selector);
  }
  expect(mayMatchClaimRowAncestor(".shell-main h2")).toBe(false);
  expect(mayMatchClaimRowAncestor(".recent-claims .person-meta")).toBe(false);
  expect(mayMatchClaimRowAncestor("main.shell-main")).toBe(true);
  for (const selector of [
    ".shell-main:has(> .chat)",
    ".shell-main > section:not(.agent-commands)",
    ".shell-project .shell-main:has(> .agent-commands)",
    ".app :where(main)",
    "section:not(:has(> .chat, .composer), .agent-commands)",
  ]) {
    expect(mayMatchClaimRowAncestor(selector), selector).toBe(true);
  }
  expect(mayMatchClaimRowAncestor(".person > .avatar:not(.shell)")).toBe(false);
  const clipping = rules.flatMap(({ selectors, declarations }) =>
    declarations
      .split(";")
      .map((declaration) => `${declaration.trim()};`)
      .filter((declaration) =>
        CLIPPING_DECLARATIONS.some((pattern) => pattern.test(declaration)),
      )
      .map((declaration) => `${selectors.join(", ")} { ${declaration} }`),
  );
  expect(clipping).toEqual([".shell-main { overflow-y: auto; }"]);
  // The column has the only row of a grid as tall as the window. The bar of
  // a project takes a part of it, and the People screen is none of a project.
  expect(ruleIn(WIDE, ".shell").trim()).toBe(
    "grid-template-rows: minmax(0, 1fr);\n    height: 100vh;",
  );
});

test("in a wide window the screen scrolls by itself between the sidebar and the side panel, and the page does not scroll", () => {
  expect(ruleIn(WIDE, ".shell-main")).toContain("overflow-y: auto;");
  // The bar keeps its height, and the screen has the rest of the window.
  expect(ruleIn(WIDE, ".shell-project")).toContain(
    "grid-template-rows: auto minmax(0, 1fr);",
  );
  // Nowhere else, so that a narrower window has one scrollbar for the screen
  // and the side panel below it.
  expect(
    rulesWith(".shell-main").filter((found) => found.includes("overflow")),
  ).toHaveLength(1);
  expect(ruleIn("@media (max-width: 64rem)", ".project-panel")).not.toContain(
    "overflow",
  );
  // The commands would shrink in a column that is lower than its content.
  expect(rule(".agent-commands")).toContain("flex: none;");
});

test("every part that scrolls has the same thin scrollbar", () => {
  // The width is not inherited, and a part can stand beside another one.
  expect(CSS.match(/[^{}]+\{[^{}]*scrollbar-width[^{}]*\}/g)).toEqual([
    expect.stringMatching(/^\s*\* \{\s*scrollbar-width: thin;\s*\}$/),
  ]);
});

test("a control that gets the focus scrolls clear of the project's bar where the bar lies over the page, and in a wide window leaves room for its outline at the column's edge", () => {
  const start = "--covered-start: calc(var(--size-bar)";
  const between = "@media (44rem < width <= 64rem)";
  expect(ruleIn(between, ".shell-project .shell-main")).toContain(start);
  expect(
    ruleIn(between, ".shell-project .shell-main:has(> .agent-commands)"),
  ).toContain(`${start} + 33vh`);
  expect(ruleIn(between, ".shell-project .agent-commands")).toContain(
    "inset-block-start: var(--size-bar);",
  );
  expect(CSS.split(start)).toHaveLength(3);
  expect(ruleIn(WIDE, ".shell-main")).toContain(
    "--covered-start: var(--space-4);",
  );
});

test("an invitation's code, a pairing code, and a sign-in address are monospace, also in a field", () => {
  for (const selector of [
    ".invitation-code",
    ".pairing-code",
    ".account-url-text",
  ]) {
    expect(rulesWith(selector).join("\n"), selector).toContain(
      "font-family: var(--font-family-mono);",
    );
  }
  // The base rule of the fields sets the font too. It has the weight of a
  // type alone, so that each of these classes wins.
  const base = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(
    ([, , declarations]) => /(^|[;{\s])font:/.test(declarations ?? ""),
  );
  expect(base.length).toBeGreaterThan(0);
  for (const [, selectors] of base) {
    // Only `:where()` has no weight; `:not()` has the one of its arguments.
    const weighing = (selectors ?? "").replace(
      /:where\((?:[^()]|\([^()]*\))*\)/g,
      "",
    );
    expect(weighing).toMatch(/^[\sa-z,]+$/);
  }
});

test("the browser moves the page or the column with its content, except while a screen holds its start", () => {
  expect(CSS.match(/[^{}]+\{[^{}]*overflow-anchor[^{}]*\}/g)).toEqual([
    expect.stringMatching(
      /:root\[data-screen-start\],\s*:root\[data-screen-start\] \.shell-main \{\s*overflow-anchor: none;\s*\}$/,
    ),
  ]);
});

test("the space of the parts that cover the page is on the controls that scroll with it, not on the page", () => {
  // The chat's text area is always in view, inside such a space of the page,
  // and the page would scroll at each key.
  expect(CSS).not.toMatch(/scroll-padding/);
  expect(CSS).toMatch(
    /:not\(\s*\.composer,\s*\.composer \*,\s*\.agent-commands \*\s*\) \{\s*scroll-margin-block-end: var\(--covered-end\);/,
  );
  // Where the page goes on below the chat, its form does not stay at the
  // foot, and a step back to it must not end behind the bar.
  expect(CSS).toMatch(
    /:not\(\.agent-commands \*\) \{\s*scroll-margin-block-start: var\(--covered-start\);/,
  );
});
