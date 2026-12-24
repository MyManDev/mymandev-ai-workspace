import { expect, test } from "vitest";
import {
  followScreenKeys,
  followScreenScroll,
  holdScreenStart,
  keepScreenPlace,
  screenScroller,
  screenStart,
  scrollerTop,
  scrollOfKey,
  scrollScreen,
} from "./screen-scroll.ts";

/** An element, a document, or a window, whose listeners a test calls. */
class Target {
  readonly listeners = new Map<string, Set<(event: unknown) => void>>();
  addEventListener(type: string, listener: (event: unknown) => void) {
    const known = this.listeners.get(type) ?? new Set();
    this.listeners.set(type, known.add(listener));
  }
  removeEventListener(type: string, listener: (event: unknown) => void) {
    this.listeners.get(type)?.delete(listener);
  }
  fire(type: string, event?: unknown) {
    this.listeners.get(type)?.forEach((listener) => listener(event));
  }
  count() {
    return [...this.listeners.values()].reduce(
      (sum, { size }) => sum + size,
      0,
    );
  }
}

/** An element with what the module reads and scrolls. */
class Box extends Target {
  parentElement: Box | null = null;
  overflowY = "visible";
  scrollTop = 0;
  clientHeight = 0;
  scrollHeight = 0;
  /** Where it starts in the window. */
  top = () => 0;
  height = 0;
  readonly marks = new Set<string>();
  readonly scrolls: ScrollToOptions[] = [];
  readonly tag: string;
  constructor(tag: string) {
    super();
    this.tag = tag;
  }
  inside(parent: Box): this {
    this.parentElement = parent;
    return this;
  }
  getBoundingClientRect() {
    return { top: this.top(), height: this.height };
  }
  toggleAttribute(name: string, on: boolean) {
    return on ? this.marks.add(name) : this.marks.delete(name);
  }
  /** A selector here is a list of tags. */
  closest(selectors: string): Box | null {
    return selectors.split(", ").includes(this.tag)
      ? this
      : (this.parentElement?.closest(selectors) ?? null);
  }
  /** Within what fits, as a browser does. */
  scrollTo(options: ScrollToOptions) {
    this.scrolls.push(options);
    this.scrollTop = Math.max(
      0,
      Math.min(options.top ?? 0, this.scrollHeight - this.clientHeight),
    );
  }
}

/**
 * The shell in a window 800 pixels high: the sidebar, the bar of a project,
 * which is 52 pixels high, the column with the screen, and the side panel.
 * `layout` is what the stylesheet makes of the window's width: each column
 * scrolls, the page scrolls beside the sidebar, or everything is in one
 * column below a sidebar that is 614 pixels high.
 */
function shell(layout: "wide" | "narrow" | "one-column" = "wide") {
  const view = new Target();
  const root = new Box("html");
  const body = new Box("body").inside(root);
  const sidebar = new Box("nav").inside(body);
  const bar = new Box("nav").inside(body);
  const column = new Box("main").inside(body);
  const panel = new Box("aside").inside(body);
  // The browser keeps the place of a column that stops scrolling by itself.
  let columnPlace = 0;
  bar.height = 52;
  root.clientHeight = 800;
  const change = (next: typeof layout) => {
    const wide = next === "wide";
    const above = next === "one-column" ? 614 : 0;
    columnPlace = column.overflowY === "auto" ? column.scrollTop : columnPlace;
    column.overflowY = wide ? "auto" : "visible";
    column.clientHeight = wide ? 748 : 3_000;
    column.scrollHeight = 3_000;
    column.scrollTop = wide ? columnPlace : 0;
    column.top = () => above + 52 - root.scrollTop;
    root.scrollHeight = wide ? 800 : above + 52 + 3_000;
    root.scrollTop = 0;
  };
  change(layout);
  const page = Object.assign(new Target(), {
    documentElement: root,
    body,
    defaultView: Object.assign(view, {
      getComputedStyle: ({ overflowY }: Box) => ({ overflowY }),
    }),
    querySelector: (selector: string) =>
      ({ ".shell-main": column, ".project-nav": bar })[selector] ?? null,
  });
  return {
    page: page as unknown as Document,
    root,
    body,
    sidebar,
    bar,
    column,
    panel,
    /** The person or a script scrolls, and the event follows. */
    scroll: (scroller: Box, top: number) => {
      scroller.scrollTop = top;
      (scroller === root ? page : scroller).fire("scroll");
    },
    /** Another width of the window. */
    resize: (next: typeof layout) => {
      change(next);
      view.fire("resize");
    },
    /** Presses the mouse on something. */
    click: (target: Box) => page.fire("mousedown", { target }),
    /** Presses a key, and says whether the browser still acts on it. */
    press: (key: string, target: Box = body, more: object = {}) => {
      let prevented = false;
      page.fire("keydown", {
        key,
        target,
        defaultPrevented: false,
        preventDefault: () => {
          prevented = true;
        },
        ...more,
      });
      return !prevented;
    },
    listeners: () => page.count() + view.count() + column.count(),
  };
}

test("the middle column scrolls the screens when the stylesheet lets it scroll, and otherwise the page does", () => {
  const wide = shell("wide");
  expect(screenScroller(wide.page)).toBe(wide.column);
  expect(scrollerTop(wide.page)).toBe(52);
  for (const layout of ["narrow", "one-column"] as const) {
    const { page, root } = shell(layout);
    root.scrollTop = 300;
    expect(screenScroller(page)).toBe(root);
    expect(scrollerTop(page)).toBe(0);
  }
  // Before the shell shows, there is no column.
  const root = new Box("html");
  const empty = { documentElement: root, querySelector: () => null };
  expect(screenScroller(empty as unknown as Document)).toBe(root);
});

test("a scroll by the application moves what scrolls the screens, without an animation (#575)", () => {
  const wide = shell("wide");
  scrollScreen(wide.page, 120);
  expect(wide.column.scrolls).toEqual([{ top: 120, behavior: "instant" }]);
  expect(wide.root.scrolls).toEqual([]);
  const narrow = shell("narrow");
  scrollScreen(narrow.page, 120);
  expect(narrow.root.scrolls).toEqual([{ top: 120, behavior: "instant" }]);
  expect(narrow.column.scrolls).toEqual([]);
});

test("a scroll of the column and one of the page are both reported, until the following stops", () => {
  const { page, root, column, scroll, listeners } = shell();
  let reports = 0;
  const stop = followScreenScroll(page, () => {
    reports += 1;
  });
  scroll(column, 10);
  scroll(root, 10);
  expect(reports).toBe(2);
  stop();
  scroll(column, 20);
  expect(reports).toBe(2);
  expect(listeners()).toBe(0);
});

test("a screen starts at the top of the column or of the page, and below the sidebar in the one column of a narrow window", () => {
  // The bar of a project stands above the screen, also while the page is
  // scrolled and the bar stays in view.
  for (const layout of ["wide", "narrow"] as const) {
    const { page, column, root } = shell(layout);
    for (const top of [0, 900]) {
      (layout === "wide" ? column : root).scrollTop = top;
      expect(screenStart(page), layout).toBe(0);
    }
  }
  const { page, root } = shell("one-column");
  root.scrollTop = 900;
  expect(screenStart(page)).toBe(614);
  // A screen of the workspace has no such bar.
  const column = new Box("main");
  column.top = () => 614 - root.scrollTop;
  const workspace = {
    ...page,
    querySelector: (selector: string) =>
      selector === ".shell-main" ? column : null,
  };
  expect(screenStart(workspace)).toBe(614);
  const empty = { documentElement: root, querySelector: () => null };
  expect(screenStart(empty as unknown as Document)).toBe(0);
});

test("a screen that shows holds its start until it is scrolled or the screen leaves", () => {
  const scrolled = shell("one-column");
  scrolled.root.scrollTop = 614;
  holdScreenStart(scrolled.page);
  // The late event of the scroll to the start itself changes nothing.
  scrolled.scroll(scrolled.root, 614);
  expect([...scrolled.root.marks]).toEqual(["data-screen-start"]);
  scrolled.scroll(scrolled.root, 700);
  expect([...scrolled.root.marks]).toEqual([]);
  expect(scrolled.listeners()).toBe(0);

  const inColumn = shell("wide");
  holdScreenStart(inColumn.page);
  expect([...inColumn.root.marks]).toEqual(["data-screen-start"]);
  inColumn.scroll(inColumn.column, 40);
  expect([...inColumn.root.marks]).toEqual([]);

  const left = shell();
  const release = holdScreenStart(left.page);
  release();
  expect([...left.root.marks]).toEqual([]);
  expect(left.listeners()).toBe(0);
});

test("a screen stays as far from its start as the person scrolled it when another width of the window changes what scrolls", () => {
  const { page, root, column, scroll, resize, listeners } = shell("wide");
  const stop = keepScreenPlace(page);
  scroll(column, 500);
  resize("narrow");
  expect(root.scrollTop).toBe(500);
  scroll(root, 700);
  resize("wide");
  expect(column.scrollTop).toBe(700);
  // The sidebar stands above the screen in the one column.
  resize("one-column");
  expect(root.scrollTop).toBe(614 + 700);
  resize("wide");
  expect(column.scrollTop).toBe(700);
  // Another size with the same scroller is the browser's own matter.
  const { length } = column.scrolls;
  resize("wide");
  expect(column.scrolls).toHaveLength(length);
  stop();
  expect(listeners()).toBe(0);
});

test("a screen that the person did not scroll, or scrolled back, shows from the top when another width of the window changes what scrolls", () => {
  const { page, root, column, scroll, resize } = shell("wide");
  keepScreenPlace(page);
  // The sidebar is in view above the screen, as when the screen opens there.
  resize("one-column");
  expect(root.scrollTop).toBe(0);
  scroll(root, 300);
  resize("wide");
  expect(column.scrollTop).toBe(0);

  scroll(column, 500);
  resize("narrow");
  scroll(root, 0);
  resize("wide");
  expect(column.scrollTop).toBe(0);
});

test("the keys that scroll a page scroll as far as in the browser, and no key with another meaning does", () => {
  const plain = {
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
  };
  const scroller = { clientHeight: 800, scrollHeight: 3_000 };
  const by = (key: string, more: Partial<typeof plain> = {}) =>
    scrollOfKey({ key, ...plain, ...more }, scroller);

  expect(by("ArrowDown")).toBe(40);
  expect(by("ArrowUp")).toBe(-40);
  expect(by("PageDown")).toBe(700);
  expect(by("PageUp")).toBe(-700);
  expect(by(" ")).toBe(700);
  expect(by(" ", { shiftKey: true })).toBe(-700);
  expect(by("End")).toBe(3_000);
  expect(by("Home")).toBe(-3_000);
  expect(by("End", { ctrlKey: true })).toBe(3_000);
  for (const key of ["a", "Enter", "Tab", "ArrowLeft", "toString"]) {
    expect(by(key), key).toBeUndefined();
  }
  expect(by("PageDown", { ctrlKey: true })).toBeUndefined();
  expect(by("PageDown", { shiftKey: true })).toBeUndefined();
  expect(by("End", { shiftKey: true })).toBeUndefined();
  expect(by("ArrowDown", { altKey: true })).toBeUndefined();
  expect(by("ArrowDown", { metaKey: true })).toBeUndefined();
});

test("the keys scroll the column when nothing has the focus, and when a button beside the column has it", () => {
  const { page, body, sidebar, bar, column, press, listeners } = shell();
  const stop = followScreenKeys(page);
  expect(press("PageDown")).toBe(false);
  expect(column.scrollTop).toBe(0.875 * 748);
  expect(press("End", new Box("button").inside(bar))).toBe(false);
  expect(column.scrollTop).toBe(3_000 - 748);
  expect(press("Home", new Box("button").inside(sidebar))).toBe(false);
  expect(column.scrollTop).toBe(0);
  expect(press(" ", body)).toBe(false);
  expect(column.scrollTop).toBe(0.875 * 748);
  stop();
  expect(press("Home")).toBe(true);
  expect(listeners()).toBe(0);
});

test("the browser keeps a key that a field, a button, a dialog, the column, or another part that scrolls takes", () => {
  const { page, body, sidebar, column, panel, press } = shell();
  followScreenKeys(page);
  for (const tag of ["input", "select", "textarea", "dialog"]) {
    expect(press("End", new Box(tag).inside(panel)), tag).toBe(true);
  }
  expect(press(" ", new Box("button").inside(sidebar))).toBe(true);
  expect(press("PageDown", new Box("button").inside(column))).toBe(true);
  // A key that a control used, such as End in the tabs of the side panel.
  expect(press("End", body, { defaultPrevented: true })).toBe(true);
  expect(press("a")).toBe(true);

  // A side panel with more than it shows scrolls first, up to its end.
  panel.overflowY = "auto";
  panel.clientHeight = 800;
  panel.scrollHeight = 1_400;
  const tab = new Box("button").inside(panel);
  expect(press("PageDown", tab)).toBe(true);
  expect(column.scrolls).toEqual([]);
  panel.scrollTop = 600;
  expect(press("PageDown", tab)).toBe(false);
  expect(column.scrollTop).toBe(0.875 * 748);
  expect(press("PageUp", tab)).toBe(true);
});

test("with nothing focused, the browser keeps a key for the part that the person pressed last, until it cannot scroll further", () => {
  const { page, body, sidebar, bar, column, panel, click, press, listeners } =
    shell();
  const commands = new Box("section").inside(column);
  for (const part of [commands, panel]) {
    part.overflowY = "auto";
    part.clientHeight = 140;
    part.scrollHeight = 170;
  }
  const stop = followScreenKeys(page);
  const text = new Box("p").inside(commands);
  click(text);
  expect(press("PageDown")).toBe(true);
  expect(column.scrolls).toEqual([]);
  commands.scrollTop = 30;
  expect(press("PageDown")).toBe(false);
  expect(column.scrollTop).toBe(0.875 * 748);
  expect(press("PageUp")).toBe(true);

  // The empty edge or the scrollbar of the side panel.
  click(panel);
  expect(press("PageDown")).toBe(true);
  // What has the focus counts more than what was pressed.
  expect(press("End", new Box("button").inside(sidebar))).toBe(false);
  expect(column.scrollTop).toBe(3_000 - 748);
  // A part that left the page has no size.
  panel.clientHeight = 0;
  panel.scrollHeight = 0;
  expect(press("Home")).toBe(false);
  expect(column.scrollTop).toBe(0);

  for (const place of [bar, column, body]) {
    click(place);
    column.scrollTop = 0;
    expect(press("ArrowDown"), place.tag).toBe(false);
    expect(column.scrollTop, place.tag).toBe(40);
  }
  stop();
  expect(listeners()).toBe(0);
});

test("while the page scrolls, every key is the browser's", () => {
  const { page, root, press } = shell("narrow");
  followScreenKeys(page);
  expect(press("PageDown")).toBe(true);
  expect(root.scrolls).toEqual([]);
});
