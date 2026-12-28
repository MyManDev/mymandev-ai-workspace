// Checks of the website's pages in apps/website. They live here, because that
// folder has no package.json and so no test script of its own, and the root
// test script runs scripts/*.test.mjs. The pages are read with patterns, not
// with an HTML parser, because the root has no dependency for it.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { PRODUCT_NAME } from "../apps/desktop/src/shared/product.ts";

const root = path.join(import.meta.dirname, "..");
const website = path.join(root, "apps", "website");
const REPOSITORY = "https://github.com/MyManDev/mymandev-ai-workspace";
const POLICY =
  "default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'";

const read = (file) => readFileSync(path.join(website, file), "utf8");
const files = readdirSync(website);
const pages = files
  .filter((file) => file.endsWith(".html"))
  .map((file) => ({ file, html: read(file) }));

/** Every start tag of a page: its name in lower case and its attributes. */
function tags(html) {
  const visible = html.replace(/<!--[\s\S]*?-->/g, "");
  return [
    ...visible.matchAll(/<([a-z][\w-]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>/gi),
  ].map(([, name, rest]) => ({
    name: name.toLowerCase(),
    attributes: new Map(
      [
        ...rest.matchAll(
          /([^\s=/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g,
        ),
      ].map(([, key, double, single, bare]) => [
        key.toLowerCase(),
        double ?? single ?? bare ?? "",
      ]),
    ),
  }));
}

const ids = (html) =>
  tags(html).flatMap(({ attributes }) => attributes.get("id") ?? []);

/** What is wrong with the links of a page: a target that does not exist. */
function brokenLinks(file, html) {
  return tags(html)
    .flatMap(({ attributes }) => [
      attributes.get("href"),
      attributes.get("src"),
    ])
    .filter((target) => target !== undefined)
    .filter((target) => {
      const [address, fragment] = target.split("#");
      if (address === REPOSITORY) return false;
      const inRepository = address.match(/\/(?:blob|tree)\/HEAD\/(.+)$/);
      if (address.startsWith(`${REPOSITORY}/`) && inRepository) {
        return !existsSync(path.join(root, inRepository[1]));
      }
      const page = address === "" ? file : address;
      if (page !== file && !files.includes(page)) return true;
      return (
        fragment !== undefined &&
        !ids(page === file ? html : read(page)).includes(fragment)
      );
    });
}

/** What a page loads from outside its own folder. A link to follow is none. */
function externalResources(html) {
  return tags(html)
    .filter(({ name }) => name !== "a")
    .flatMap(({ attributes }) =>
      ["href", "src", "srcset", "data", "poster", "action", "xlink:href"].map(
        (key) => attributes.get(key),
      ),
    )
    .filter((target) => target !== undefined && !/^[\w.-]+$/.test(target));
}

/** What a stylesheet or an SVG file loads: neither loads anything here. */
const loads = (text) => text.match(/@import|url\(|href\s*=/gi) ?? [];

/** The inline styles and the scripts of a page, which its policy refuses. */
function inlineCode(html) {
  return tags(html).flatMap(({ name, attributes }) => [
    ...(["style", "script"].includes(name) ? [`<${name}>`] : []),
    ...[...attributes].flatMap(([key, value]) =>
      key === "style" || /^on/.test(key) || /^\s*javascript:/i.test(value)
        ? [key]
        : [],
    ),
  ]);
}

const texts = (html, name) =>
  [
    ...html.matchAll(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</`, "gi")),
  ].map(([, text]) => text.trim());

test("the checks find a broken link, an external resource, and inline code", () => {
  const page = `<!doctype html>
    <!-- <a href="commented-out.html"> -->
    <link rel="stylesheet" href="https://example.invalid/a.css" />
    <link rel=stylesheet href=//example.invalid/b.css>
    <style>a { color: red }</style>
    <h1 id="top" style="color: red">A > B</h1>
    <a href="#top">fine</a> <a href="index.html#features">fine</a>
    <a href="#nowhere">broken</a> <a href='missing.html'>broken</a>
    <a href="index.html#nowhere">broken</a>
    <a href="${REPOSITORY}/blob/HEAD/LICENSE">fine</a>
    <a href="${REPOSITORY}/blob/HEAD/missing.md">broken</a>
    <a href="javascript:void 0" onclick="go()">broken</a>
    <img src="data:image/png;base64,AAAA" /><script src="a.js"></script>`;

  assert.deepEqual(brokenLinks("page.html", page), [
    "https://example.invalid/a.css",
    "//example.invalid/b.css",
    "#nowhere",
    "missing.html",
    "index.html#nowhere",
    `${REPOSITORY}/blob/HEAD/missing.md`,
    "javascript:void 0",
    "data:image/png;base64,AAAA",
    "a.js",
  ]);
  assert.deepEqual(externalResources(page), [
    "https://example.invalid/a.css",
    "//example.invalid/b.css",
    "data:image/png;base64,AAAA",
  ]);
  assert.deepEqual(inlineCode(page), [
    "<style>",
    "style",
    "href",
    "onclick",
    "<script>",
  ]);
  assert.deepEqual(loads('@import "a.css"; b { background: url(c.png) }'), [
    "@import",
    "url(",
  ]);
});

test("the website has its landing page and its download page", () => {
  assert.deepEqual(pages.map(({ file }) => file).sort(), [
    "download.html",
    "index.html",
  ]);
});

for (const { file, html } of pages) {
  test(`${file} has a language, a title, a description, and one main heading`, () => {
    const all = tags(html);
    const description = all.find(
      ({ attributes }) => attributes.get("name") === "description",
    );

    assert.equal(
      all.find(({ name }) => name === "html")?.attributes.get("lang"),
      "en",
    );
    assert.equal(texts(html, "title").length, 1);
    assert.ok(texts(html, "title")[0].includes(PRODUCT_NAME));
    assert.ok(description?.attributes.get("content"));
    assert.equal(all.filter(({ name }) => name === "h1").length, 1);
  });

  test(`every link of ${file} leads to a page, a part, or a file that exists`, () => {
    assert.deepEqual(brokenLinks(file, html), []);
    assert.equal(new Set(ids(html)).size, ids(html).length);
  });

  test(`${file} loads nothing from outside the website, and has no inline style or script`, () => {
    assert.deepEqual(externalResources(html), []);
    assert.deepEqual(inlineCode(html), []);
  });

  test(`${file} sets its Content Security Policy before it loads anything`, () => {
    const all = tags(html);
    const policy = all.findIndex(
      ({ attributes }) =>
        attributes.get("http-equiv")?.toLowerCase() ===
        "content-security-policy",
    );

    assert.equal(all[policy]?.attributes.get("content"), POLICY);
    assert.ok(policy < all.findIndex(({ name }) => name === "link"));
  });
}

test("the pages have different titles", () => {
  const titles = pages.flatMap(({ html }) => texts(html, "title"));

  assert.equal(new Set(titles).size, pages.length);
});

test("the stylesheet and the icon load nothing", () => {
  for (const file of files.filter((name) => /\.(?:css|svg)$/.test(name))) {
    assert.deepEqual(loads(read(file)), [], file);
  }
});

/** The color tokens of a stylesheet for each theme that the system sets. */
function colors(css) {
  const system = css.indexOf("@media (prefers-color-scheme: dark)");
  const block = (from) =>
    css.slice(
      css.indexOf("{", css.indexOf(":root", from)),
      css.indexOf("}", css.indexOf(":root", from)),
    );
  const tokens = (text) =>
    new Map(
      [...text.matchAll(/(--color-[\w-]+):\s*([^;]+);/g)].map(
        ([, name, value]) => [name, value],
      ),
    );
  return { light: tokens(block(0)), dark: tokens(block(system)) };
}

test("the website's colors are the desktop's, in both themes", () => {
  const own = colors(read("styles.css"));
  const desktop = colors(
    readFileSync(
      path.join(root, "apps", "desktop", "src", "renderer", "styles.css"),
      "utf8",
    ),
  );

  for (const theme of ["light", "dark"]) {
    assert.ok(own[theme].size > 0, theme);
    for (const [name, value] of own[theme]) {
      assert.equal(value, desktop[theme].get(name), `${name}, ${theme}`);
    }
  }
  assert.deepEqual([...own.dark.keys()], [...own.light.keys()]);
});

test("the README lists every placeholder of the pages, and no other", () => {
  const placeholders = (text) => [
    ...new Set(text.match(/\[[A-Z][A-Z0-9 -]+\]/g)),
  ];

  assert.deepEqual(
    placeholders(read("README.md")).sort(),
    placeholders(pages.map(({ html }) => html).join("\n")).sort(),
  );
});
