// What scrolls the screens, found here and nowhere else: in a wide window
// the middle column, which scrolls by itself, and in a narrower one the
// page. The stylesheet decides it (`.shell-main` in styles.css), so no width
// is repeated here. Each function takes the document as an argument, so that
// the tests pass fakes.

/** The middle column, which holds the shown screen. */
function screenColumn(page: Document): Element | null {
  return page.querySelector(".shell-main");
}

/** Whether an element scrolls what does not fit into it. */
function scrollsInside(page: Document, element: Element): boolean {
  const overflow = page.defaultView?.getComputedStyle(element).overflowY;
  return overflow === "auto" || overflow === "scroll";
}

/**
 * The element that scrolls the screens: the middle column, or the root
 * element, which stands for the page.
 */
export function screenScroller(page: Document): Element {
  const column = screenColumn(page);
  return column !== null && scrollsInside(page, column)
    ? column
    : page.documentElement;
}

/** Where the part of the window that the screens scroll in starts. */
export function scrollerTop(page: Document): number {
  const scroller = screenScroller(page);
  return scroller === page.documentElement
    ? 0
    : scroller.getBoundingClientRect().top;
}

/** Scrolls the screens at once, without an animation. */
export function scrollScreen(page: Document, top: number): void {
  screenScroller(page).scrollTo({ top, behavior: "instant" });
}

/**
 * Calls `onScroll` whenever the screens are scrolled, and returns the
 * function that stops it. The scroll of the column does not reach the
 * document, so both have a listener.
 */
export function followScreenScroll(
  page: Document,
  onScroll: () => void,
): () => void {
  const targets = [page, screenColumn(page)];
  for (const target of targets) {
    target?.addEventListener("scroll", onScroll, { passive: true });
  }
  return () => {
    for (const target of targets) {
      target?.removeEventListener("scroll", onScroll);
    }
  };
}

/**
 * How far the screens are scrolled where one starts: 0, and in the one
 * column of a very narrow window, where the sidebar stands above the screen,
 * the place of the project's bar or of the screen.
 */
export function screenStart(page: Document): number {
  const column = screenColumn(page);
  const scroller = screenScroller(page);
  if (column === null || column === scroller) {
    return 0;
  }
  const bar = page.querySelector(".project-nav");
  return Math.max(
    0,
    scroller.scrollTop +
      column.getBoundingClientRect().top -
      (bar?.getBoundingClientRect().height ?? 0),
  );
}

/**
 * Marks the page with `data-screen-start` until the screen is scrolled. The
 * browser would move a new screen once it gets its lists; styles.css turns
 * this off for a marked page. The result takes the mark away.
 */
export function holdScreenStart(page: Document): () => void {
  const root = page.documentElement;
  const start = screenScroller(page).scrollTop;
  const release = () => {
    root.toggleAttribute("data-screen-start", false);
    stop();
  };
  const stop = followScreenScroll(page, () => {
    // The event of the scroll to the start itself comes later.
    if (screenScroller(page).scrollTop !== start) {
      release();
    }
  });
  root.toggleAttribute("data-screen-start", true);
  return release;
}

/**
 * Keeps the screen as far from its start as the person scrolled it when
 * another size of the window changes what scrolls: the browser begins the
 * other one at its top, or where the column was before. A screen that is not
 * scrolled shows from the top, with the sidebar above it in the one column
 * of a very narrow window. Returns the function that stops it. The chat
 * keeps its messages itself (`createChatScroll`).
 */
export function keepScreenPlace(page: Document): () => void {
  const read = () => {
    const scroller = screenScroller(page);
    return { scroller, fromStart: scroller.scrollTop - screenStart(page) };
  };
  let last = read();
  const scrolled = () => {
    last = read();
  };
  const resized = () => {
    const { scroller, fromStart } = last;
    if (screenScroller(page) !== scroller) {
      scrollScreen(page, fromStart > 0 ? screenStart(page) + fromStart : 0);
    }
    last = read();
  };
  const stop = followScreenScroll(page, scrolled);
  page.defaultView?.addEventListener("resize", resized);
  return () => {
    stop();
    page.defaultView?.removeEventListener("resize", resized);
  };
}

/** What an arrow key scrolls, in CSS pixels, as in Chromium. */
const LINE = 40;

/** What Page Down scrolls, as a share of the visible height, as in Chromium. */
const PAGE = 0.875;

/** The keys that scroll by a page. */
const PAGE_KEYS: readonly string[] = ["PageUp", "PageDown", " "];

/**
 * How much of the screen shows between the parts that stay in view over it:
 * the bar of a project where the page scrolls, the commands that run, and the
 * chat's composer. A page step is a share of this, because the browser's
 * step, a share of the whole height, can move lines behind these parts that
 * the person has not seen. At least one line, so that a step always moves
 * something. Undefined when nothing covers the screen, and while a narrow
 * window shows only the sidebar above the screen or the side panel below it.
 */
function uncoveredHeight(page: Document): number | undefined {
  const column = screenColumn(page);
  if (column === null) {
    return undefined;
  }
  const covering = [
    page.querySelector(".agent-commands"),
    page.querySelector(".composer"),
  ];
  const { clientHeight } = screenScroller(page);
  if (!scrollsInside(page, column)) {
    const { top, bottom } = column.getBoundingClientRect();
    if (top >= clientHeight || bottom <= 0) {
      return undefined;
    }
    const bar = page.querySelector(".project-nav");
    if (
      bar !== null &&
      page.defaultView?.getComputedStyle(bar).position === "sticky"
    ) {
      covering.push(bar);
    }
  }
  const covered = covering.reduce(
    (sum, part) => sum + (part?.getBoundingClientRect().height ?? 0),
    0,
  );
  return covered === 0 ? undefined : Math.max(LINE, clientHeight - covered);
}

/**
 * How far a key scrolls what is `clientHeight` high and holds
 * `scrollHeight`: down, or up when it is negative; undefined for a key that
 * does not scroll.
 */
export function scrollOfKey(
  event: Pick<
    KeyboardEvent,
    "key" | "shiftKey" | "ctrlKey" | "altKey" | "metaKey"
  >,
  {
    clientHeight,
    scrollHeight,
  }: Pick<Element, "clientHeight" | "scrollHeight">,
): number | undefined {
  const { key, shiftKey, ctrlKey } = event;
  const toAnEnd = key === "Home" || key === "End";
  if (
    event.altKey ||
    event.metaKey ||
    (ctrlKey && !toAnEnd) ||
    (shiftKey && key !== " ")
  ) {
    return undefined;
  }
  switch (key) {
    case "ArrowUp":
      return -LINE;
    case "ArrowDown":
      return LINE;
    case "PageUp":
      return -PAGE * clientHeight;
    case "PageDown":
      return PAGE * clientHeight;
    case " ":
      return (shiftKey ? -PAGE : PAGE) * clientHeight;
    case "Home":
      return -scrollHeight;
    case "End":
      return scrollHeight;
    default:
      return undefined;
  }
}

/** An element and everything around it, from the inside. */
function partsAround(element: Element): Element[] {
  const parts: Element[] = [];
  for (let part: Element | null = element; part; part = part.parentElement) {
    parts.push(part);
  }
  return parts;
}

/**
 * Whether Page Up or Page Down comes to the chat's message field while it is
 * empty, which is where the focus is after a message was sent. The field has
 * no line to go to then, so the browser scrolls the screen around it.
 */
function passesEmptyField(focused: Element, key: string): boolean {
  return (
    key !== " " &&
    focused.matches(".composer-text") &&
    (focused as HTMLTextAreaElement).value === ""
  );
}

/**
 * Whether the browser acts on a scrolling key itself: in a field, except for
 * a page step that passes an empty one (`passesEmptyField`), or in a
 * dialog, for Space on a button, with the focus in the column, except for a
 * page step over a screen that is partly covered (`uncoveredHeight`), and in
 * another part that can scroll further that way, such as a long sidebar.
 * While nothing has the focus, the browser scrolls the part that the person
 * pressed last, so `lastPress` counts then. A part that has left the page
 * has no size, so it cannot scroll.
 */
function browserTakesKey(
  page: Document,
  { key, target }: KeyboardEvent,
  by: number,
  lastPress: readonly Element[],
  covered: boolean,
): boolean {
  const focused = target as Element;
  if (
    (focused.closest("input, select, textarea, dialog") !== null &&
      !(covered && passesEmptyField(focused, key))) ||
    (key === " " && focused.closest("button, summary") !== null)
  ) {
    return true;
  }
  const column = screenColumn(page);
  const nothing = focused === page.body;
  for (const part of nothing ? lastPress : partsAround(focused)) {
    if (part === column) {
      // Without a focus, `followScreenKeys` scrolls it.
      return !nothing && !covered;
    }
    const room =
      by < 0
        ? part.scrollTop
        : part.scrollHeight - part.clientHeight - part.scrollTop;
    if (room >= 1 && scrollsInside(page, part)) {
      return true;
    }
  }
  return false;
}

/**
 * Scrolls the column with the keys that scroll a page, wherever the focus
 * is. The browser scrolls only what is around the focus or the last press of
 * the mouse, or the page, which does not scroll beside the column: after the
 * start of the application, after a click on an empty place of the bar, or
 * on a button of the sidebar, the keys would do nothing. The column does not
 * take the focus for this (`tabIndex`), because it would be one more stop of
 * the Tab key, and because a focus on the page itself says in many places
 * that a control with the focus has left. A page step over a screen that is
 * partly covered is always done here, also where the page scrolls. Returns the
 * function that stops it.
 */
export function followScreenKeys(page: Document): () => void {
  /** What was around the mouse when the person pressed it last. */
  let lastPress: readonly Element[] = [];
  const mousePressed = ({ target }: MouseEvent) => {
    lastPress = partsAround(target as Element);
  };
  const keyPressed = (event: KeyboardEvent) => {
    const scroller = screenScroller(page);
    const uncovered = PAGE_KEYS.includes(event.key)
      ? uncoveredHeight(page)
      : undefined;
    const covered = uncovered !== undefined;
    const by = scrollOfKey(event, {
      clientHeight: uncovered ?? scroller.clientHeight,
      scrollHeight: scroller.scrollHeight,
    });
    if (
      by === undefined ||
      event.defaultPrevented ||
      (scroller === page.documentElement && !covered) ||
      browserTakesKey(page, event, by, lastPress, covered)
    ) {
      return;
    }
    event.preventDefault();
    scrollScreen(page, scroller.scrollTop + by);
  };
  page.addEventListener("mousedown", mousePressed);
  page.addEventListener("keydown", keyPressed);
  return () => {
    page.removeEventListener("mousedown", mousePressed);
    page.removeEventListener("keydown", keyPressed);
  };
}
