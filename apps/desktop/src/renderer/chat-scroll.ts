import type { ChatComposer, ChatLists } from "./chat-view.ts";

/**
 * How far from the chat's end the person may be, in CSS pixels, and still
 * count as at the end: less than one message.
 */
export const NEAR_END = 40;

/**
 * The scrolled page, in CSS pixels. A test replaces it. In this file, the
 * page is whatever scrolls the chat (`screenScroller`), which is the middle
 * column in a wide window.
 */
export interface ChatPage {
  /** What scrolls the chat; another size of the window can change it. */
  readonly scroller: () => unknown;
  /** How far the page is scrolled. */
  readonly top: () => number;
  /** The last scroll position, at the foot of the page. */
  readonly last: () => number;
  /** The height of what shows the page: the window or the column. */
  readonly height: () => number;
  /** The scroll position of the chat's end (`chatEnd`). */
  readonly end: () => number;
  /** Where a message's body stands in the window, or undefined without it. */
  readonly message: (
    messageId: string,
  ) => { readonly top: number; readonly bottom: number } | undefined;
  /** Scrolls the page at once, without an animation. */
  readonly scrollTo: (top: number) => void;
}

/**
 * The scroll position at which the foot of the chat stands at the foot of
 * the window. The composer is the last part of the chat, so the last message
 * is then fully above it, whatever covers the page and however tall the
 * composer is. The side panel can follow below the chat in a narrow window,
 * so this is not always the end of the page.
 */
export function chatEnd(page: {
  /** How far the page is scrolled. */
  readonly top: number;
  /** Where the foot of the chat stands, from the top of what shows the page. */
  readonly chatBottom: number;
  /** The height of what shows the page: the window or the column. */
  readonly windowHeight: number;
  readonly pageHeight: number;
}): number {
  const end = page.top + page.chatBottom - page.windowHeight;
  return Math.max(0, Math.min(end, page.pageHeight - page.windowHeight));
}

/** Where the chat stands on the page: see `createChatScroll`. */
export interface ChatScroll {
  /** A new state of the chat came, and the page does not show it yet. */
  readonly beforeChange: () => void;
  /** The page shows these lists now, or null when there is nothing to list. */
  readonly changed: (lists: ChatLists | null) => void;
  /** The page shows this composer now. */
  readonly composerChanged: (composer: ChatComposer) => void;
  /** The form of a message shows now, or none does. */
  readonly formChanged: (open: boolean) => void;
  /** The page or the window has another size. */
  readonly resized: () => void;
  /** The page was scrolled, by the person or by a script. */
  readonly scrolled: () => void;
  /** The person asked for the newest messages. */
  readonly showNewest: () => void;
}

/** Whether the main process accepted the message; a refusal has a notice. */
function wasAccepted(before: ChatComposer, after: ChatComposer): boolean {
  return before.sending && !after.sending && after.notice === undefined;
}

/** Whether a later message than before is there that another author wrote. */
function hasNews(before: ChatLists | null, after: ChatLists): boolean {
  const newest = before?.messages.at(-1)?.seq ?? 0;
  return after.messages.some(
    ({ seq, writtenByMe }) => seq > newest && !writtenByMe,
  );
}

/**
 * Keeps the chat where the person expects it (#575). One is made for each
 * chat screen that opens.
 *
 * - It opens at the end, and at the end again after a time with nothing to
 *   list. While the person is at the end, what comes there stays in view,
 *   also when the composer grows, or something above the chat, or when the
 *   window gets smaller. The end stays in view as well when the chat gets
 *   shorter above the side panel of a narrow window, for example because a
 *   wider one wraps fewer lines.
 * - A person who scrolled away from the end stays where they are. When the
 *   window gets another size and nothing moved the page, the message that
 *   they read keeps its place in the window: a window that gets another
 *   width and height at once keeps the scroll position, so the lines that
 *   wrap anew above that message would move it. When the browser moved the
 *   page itself, or the person did, nothing moves it again; nor while a
 *   form is open, or while the window shows no message.
 *   `onNewMessages` says whether another author's message came meanwhile; it
 *   ends once the end is reached, or passed by a scroll.
 * - A message that the person sent goes to the end, wherever they were.
 * - While a form that the person opened below a message is open, new
 *   messages are not followed, wherever the page is, so that none moves the
 *   form that they fill in or a button under the pointer.
 * - When older messages come, or the oldest leave, what the person reads
 *   keeps its place. The browser does this itself, but not at the top of
 *   the page, where "Load older messages" is.
 * - A person below the chat, at the side panel of a narrow window, keeps
 *   their place there when the chat gets longer or shorter.
 * - When another size of the window changes what scrolls, from the column to
 *   the page or back, the browser begins the other one at its top, or where
 *   the column was before. The chat then goes to its end again, or to the
 *   message that the person read.
 */
export function createChatScroll(
  page: ChatPage,
  onNewMessages: (newMessages: boolean) => void,
): ChatScroll {
  let lists: ChatLists | null = null;
  let composer: ChatComposer | undefined;
  /** Whether the chat follows its end: the person is there, without a form. */
  let atEnd = true;
  let formOpen = false;
  /** The scroll position and the way to the end when they were last read. */
  let top = 0;
  let distance = 0;
  /** What scrolled the chat then. */
  let scroller: unknown;
  /** The first message in the window then, for a person away from the end. */
  let reading:
    | {
        readonly id: string;
        /** How far below the window's top it started, or 0. */
        readonly below: number;
        /** Which part of it was above the window's top, from 0 to 1. */
        readonly above: number;
      }
    | undefined;
  /** Where the first message in the window stood before the next change. */
  let place:
    | {
        readonly id: string;
        readonly top: number;
        /** How far the page was scrolled then. */
        readonly page: number;
      }
    | undefined;
  let changing = false;

  const distanceNow = () => page.end() - page.top();
  const firstInWindow = () => {
    for (const { id } of lists?.messages ?? []) {
      const box = page.message(id);
      if (box !== undefined && box.bottom > 0) {
        return { id, top: box.top, bottom: box.bottom };
      }
    }
    return undefined;
  };
  const readMessage = () => {
    const first = firstInWindow();
    if (first === undefined) {
      return undefined;
    }
    const { id, top: start, bottom } = first;
    return start < 0
      ? { id, below: 0, above: -start / (bottom - start) }
      : { id, below: start, above: 0 };
  };
  const read = (byScroll = false) => {
    scroller = page.scroller();
    top = page.top();
    distance = distanceNow();
    const near = Math.abs(distance) <= NEAR_END;
    atEnd = near && !formOpen;
    // Below the chat there is no message to come back to.
    reading = atEnd || distance < -NEAR_END ? undefined : readMessage();
    // One step of the person can pass the place where the end is near. A
    // change of the layout that moves the end above the window shows nobody
    // the new message.
    if (near || (byScroll && distance < 0)) {
      onNewMessages(false);
    }
  };
  const goToEnd = () => {
    page.scrollTo(page.end());
    read();
  };
  /**
   * How far the message that the person read moved from its place in the
   * window, or undefined without it.
   */
  const readingMoved = () => {
    const box = reading === undefined ? undefined : page.message(reading.id);
    if (reading === undefined || box === undefined) {
      return undefined;
    }
    // Another width has other lines, so a long message has another height.
    const height = box.bottom - box.top;
    return box.top + reading.above * height - reading.below;
  };
  /** Another part of the window scrolls the chat now, from its own top. */
  const scrollerChanged = () => {
    const moved = readingMoved();
    if (moved === undefined) {
      goToEnd();
    } else {
      page.scrollTo(page.top() + moved);
      read();
    }
  };
  /** Follows something that moved, unless the browser did so already. */
  const moveBy = (pixels: number) => {
    if (Math.abs(pixels) >= 1) {
      page.scrollTo(page.top() + pixels);
    }
  };
  /**
   * Whether the message that the person reads can be put back in its place:
   * they read further up without a form, the message started in the window,
   * and the page did not move since, or only went up to its new foot
   * because the page got shorter. A page that moved otherwise was moved by
   * the person, whose event comes later, or by the browser, which keeps a
   * line of the text in place itself in a window that gets only another
   * width. At the top of the page, what comes above the messages shows, as
   * there the browser keeps nothing either.
   */
  const mayKeepReading = () => {
    if (atEnd || formOpen || top <= 0 || reading === undefined) {
      return false;
    }
    const now = page.top();
    const cut = now < top - 1 && now >= page.last() - 1;
    return reading.below < page.height() && (Math.abs(now - top) <= 1 || cut);
  };
  /** Puts the message that the person reads back in its place. */
  const keepReading = () => {
    const moved = readingMoved();
    if (moved !== undefined) {
      moveBy(moved);
    }
    read();
  };
  const resized = () => {
    if (page.scroller() !== scroller) {
      scrollerChanged();
      return;
    }
    // The person can have scrolled up, and the event that says so comes only
    // later. A page that got shorter has another end as well.
    const left = page.top() < top - 1 && page.end() >= top + distance - 1;
    // What the person sees of the side panel below the end keeps its place.
    // Two pixels or less are a rounded position, which must not add up over
    // the many sizes of a window that is dragged.
    const below = distance < -2 ? -distance : 0;
    if (mayKeepReading()) {
      keepReading();
    } else if (!atEnd || left) {
      read();
    } else if (distanceNow() > distance + 1) {
      // A pixel or less is a rounded position, not growth.
      goToEnd();
    } else if (page.top() <= top + 1 && distanceNow() < -below - 1) {
      // The chat's end went up, and the person did not scroll down.
      page.scrollTo(page.end() + below);
      read();
    } else if (page.top() < top) {
      // The page got shorter, and the browser moved it to its new end.
      read();
    }
  };
  const readPlace = () => {
    const first = firstInWindow();
    place =
      first === undefined
        ? undefined
        : { id: first.id, top: first.top, page: page.top() };
  };
  const keepPlace = () => {
    const box = place === undefined ? undefined : page.message(place.id);
    if (place !== undefined && box !== undefined) {
      moveBy(box.top - place.top);
      // The page went with the messages, by the browser or by this, which is
      // no scroll of the person (`resized`).
      top += page.top() - place.page;
    }
  };

  return Object.freeze({
    beforeChange: () => {
      changing = true;
      readPlace();
    },
    changed: (next: ChatLists | null) => {
      const before = lists;
      lists = next;
      changing = false;
      if (next === null) {
        goToEnd();
        atEnd = true;
        return;
      }
      if (before?.messages[0]?.seq !== next.messages[0]?.seq) {
        keepPlace();
      }
      if (distance < -NEAR_END) {
        moveBy(distanceNow() - distance);
      }
      resized();
      // Below the chat's end, at the side panel of a narrow window, nothing
      // is out of view further down.
      if (!atEnd && distance > 0 && hasNews(before, next)) {
        onNewMessages(true);
      }
    },
    composerChanged: (next: ChatComposer) => {
      const before = composer;
      composer = next;
      if (before !== undefined && wasAccepted(before, next)) {
        goToEnd();
        // The message comes with a later state, also while a form is open.
        atEnd = true;
      }
    },
    formChanged: (open: boolean) => {
      formOpen = open;
      read();
    },
    resized,
    scrolled: () => {
      if (changing) {
        readPlace();
      }
      // The event comes after the scroll. While the position is still the one
      // that is known, the page can only have grown since: the person did not
      // leave the end, and `resized` goes there.
      if (!atEnd || page.top() !== top) {
        read(true);
      }
    },
    showNewest: goToEnd,
  });
}
