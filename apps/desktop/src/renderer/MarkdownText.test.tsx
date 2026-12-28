// The component uses no hooks, so the tests render it with react-dom/server.
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { MarkdownText } from "./MarkdownText.tsx";

function render(...lines: string[]): string {
  return renderToString(<MarkdownText text={lines.join("\n")} />);
}

test("each block has its own direction from its content, and code is left to right", () => {
  expect(
    render(
      "## a **b**",
      "c *d* `e`",
      "f",
      "```ts",
      "g  h",
      "",
      "i",
      "```",
      "---",
      "| j |",
      "|---|---|",
    ),
  ).toBe(
    '<p dir="auto"><strong>a <strong>b</strong></strong></p>' +
      '<p dir="auto">c <em>d</em> <code dir="ltr">e</code>\nf</p>' +
      '<div class="markdown-code" dir="ltr"><div class="markdown-code-info">ts</div><pre><code>g  h\n\ni</code></pre></div>' +
      "<hr/>" +
      '<pre dir="auto">| j |\n|---|---|</pre>',
  );
});

test("a table has a head of column headers and a row for each line, takes its direction from its content, and says how each column stands", () => {
  expect(
    render("| a | **b** | c |", "|---|:-:|--:|", "| `d` | e | 1 |", "| f |"),
  ).toBe(
    '<div class="markdown-table" dir="auto"><table><thead><tr>' +
      '<th scope="col" data-align="start">a</th>' +
      '<th scope="col" data-align="center"><strong>b</strong></th>' +
      '<th scope="col" data-align="end">c</th></tr></thead>' +
      "<tbody><tr>" +
      '<td data-align="start"><code dir="ltr">d</code></td>' +
      '<td data-align="center">e</td><td data-align="end">1</td></tr>' +
      '<tr><td data-align="start">f</td></tr></tbody></table></div>',
  );
  // First in an item, which finds its direction in the table.
  expect(render("- | a |", "  |---|", "  | b |")).toContain(
    '<li dir="auto"><div class="markdown-table"><table><thead>',
  );
});

test("an item of a list and a quote take the direction of their first block, and the number of an item is its text", () => {
  expect(render("1. a", "   - b", "", "   c", "7) d")).toBe(
    '<ol><li dir="auto"><div><span class="markdown-number">1. </span>a</div>' +
      '<ul><li dir="auto"><div>b</div></li></ul><div dir="auto">c</div></li>' +
      '<li dir="auto"><div><span class="markdown-number">7) </span>d</div></li></ol>',
  );
  expect(render("> a", ">", "> b")).toBe(
    '<blockquote dir="auto"><p>a</p><p dir="auto">b</p></blockquote>',
  );
  // A quote first in an item: the item finds its direction in the quote.
  expect(render("- > a")).toBe(
    '<ul><li dir="auto"><blockquote><p>a</p></blockquote></li></ul>',
  );
  expect(render("1. ```", "   a", "   ```")).toBe(
    '<ol><li dir="auto"><div><span class="markdown-number">1. </span></div>' +
      '<div class="markdown-code" dir="ltr"><pre><code>a</code></pre></div></li></ol>',
  );
});

test("nothing in a text becomes a link, a picture, a control, a heading of the page, or markup", () => {
  const html = render(
    "# a",
    '[b](javascript:c) ![d](https://example.com/e.png) <a href="f">g</a>',
    "https://example.com <img src=h onerror=i> <!-- j -->",
    "- [ ] k",
    "",
    "| l | m |",
    "|---|---|",
    '| <td onclick="q"> | [r](javascript:s) |',
    '```n" onclick="o',
    "<button>p</button>",
    "```",
  );
  const tags = [...html.matchAll(/<([a-z][\w-]*)([^>]*)>/g)];
  expect(new Set(tags.map(([, tag]) => tag))).toEqual(
    new Set([
      ...["p", "strong", "ul", "li", "div", "pre", "code"],
      ...["table", "thead", "tbody", "tr", "th", "td"],
    ]),
  );
  for (const [, , attributes] of tags) {
    expect(attributes).toMatch(
      /^(?: class="[a-z-]+")?(?: dir="(?:auto|ltr)")?(?: scope="col")?(?: data-align="start")?$/,
    );
  }
  for (const text of [
    "b (javascript:c) d (https://example.com/e.png) &lt;a href=&quot;f&quot;&gt;g&lt;/a&gt;",
    "&lt;img src=h onerror=i&gt; &lt;!-- j --&gt;",
    "[ ] k",
    ">l</th>",
    ">&lt;td onclick=&quot;q&quot;&gt;</td>",
    ">r (javascript:s)</td>",
    "n&quot; onclick=&quot;o",
    "&lt;button&gt;p&lt;/button&gt;",
  ]) {
    expect(html).toContain(text);
  }
});

test("a text that did not change is not read again when the chat draws its messages again", () => {
  // React skips a memo element whose props are equal, and its only one is a
  // string, which is compared by its value.
  expect(MarkdownText).toMatchObject({
    $$typeof: Symbol.for("react.memo"),
    compare: null,
  });
  const { props } = <MarkdownText text="a" />;
  expect(props).toEqual({ text: "a" });
});
