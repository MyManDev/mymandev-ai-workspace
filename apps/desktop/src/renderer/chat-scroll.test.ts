import { expect, test } from "vitest";
import type { ChatMessageView } from "../shared/ipc-contract.ts";
import { chatEnd, createChatScroll, NEAR_END } from "./chat-scroll.ts";
import { EMPTY_COMPOSER, type ChatLists } from "./chat-view.ts";

const WINDOW_HEIGHT = 600;
const MESSAGE_HEIGHT = 50;

function message(seq: number, writtenByMe = false): ChatMessageView {
  return {
    id: `message-${seq}`,
    seq,
    authorKind: "member",
    authorName: writtenByMe ? "Ada" : "Ben",
    writtenByMe,
    body: "Text",
    createdAt: "2026-12-24T08:00:00.000Z",
  };
}

/** The messages with these numbers, from another author. */
function messages(first: number, last: number): ChatMessageView[] {
  return Array.from({ length: last - first + 1 }, (_, index) =>
    message(first + index),
  );
}

function listsOf(shown: readonly ChatMessageView[]): ChatLists {
  return {
    messages: shown,
    moreMessages: 0,
    older: "available",
    olderProblem: undefined,
    pending: [],
    morePending: 0,
  };
}

/**
 * A page with the chat on it: a part above the messages, the messages, a
 * form below them, the composer, and the side panel of a narrow window. As
 * in a browser, a page that gets shorter is scrolled back to its new end,
 * and nothing hears of a scroll before `scrollEvent`.
 */
function openChat({ messageHeight: firstHeight = MESSAGE_HEIGHT } = {}) {
  let messageHeight = firstHeight;
  let scroller = "column";
  const layout = {
    above: 100,
    form: 0,
    composer: 120,
    panel: 0,
    window: WINDOW_HEIGHT,
  };
  let shown: readonly ChatMessageView[] = [];
  let top = 0;
  let scrolls = 0;
  const reports: boolean[] = [];

  const chatHeight = () =>
    layout.above + shown.length * messageHeight + layout.form + layout.composer;
  // A browser rounds the height of the page and the place that it shows.
  const pageHeight = () =>
    Math.max(Math.round(chatHeight() + layout.panel), layout.window);
  const scrollPage = (next: number) => {
    top = Math.max(0, Math.min(Math.round(next), pageHeight() - layout.window));
  };
  const messageTop = (id: string) => {
    const index = shown.findIndex((shownMessage) => shownMessage.id === id);
    return index === -1
      ? undefined
      : layout.above + index * messageHeight - top;
  };

  const scroll = createChatScroll(
    {
      scroller: () => scroller,
      top: () => top,
      last: () => pageHeight() - layout.window,
      height: () => layout.window,
      end: () =>
        chatEnd({
          top,
          chatBottom: chatHeight() - top,
          windowHeight: layout.window,
          pageHeight: pageHeight(),
        }),
      message: (id) => {
        const start = messageTop(id);
        return start === undefined
          ? undefined
          : { top: start, bottom: start + messageHeight };
      },
      scrollTo: (next) => {
        scrolls += 1;
        scrollPage(next);
      },
    },
    (newMessages) => reports.push(newMessages),
  );
  scroll.changed(null);

  return {
    scroll,
    messageTop,
    top: () => top,
    end: () => Math.max(0, chatHeight() - layout.window),
    /** How often the code under test scrolled the page. */
    scrolls: () => scrolls,
    newMessages: () => reports.at(-1) ?? false,
    /** Another state of the chat, with what happens before it is rendered. */
    show: (
      next: readonly ChatMessageView[] | null,
      { between = (): void => undefined, browserMoves = 0 } = {},
    ) => {
      scroll.beforeChange();
      between();
      shown = next ?? [];
      scrollPage(top + browserMoves);
      scroll.changed(next === null ? null : listsOf(next));
    },
    /**
     * Another height of a part of the page, or of the window, or another
     * width with the same part scrolling the chat, in which the messages
     * have another height. As in a browser, the scroll position stays.
     */
    resize: ({
      messageHeight: nextHeight = messageHeight,
      ...parts
    }: Partial<typeof layout> & { readonly messageHeight?: number }) => {
      messageHeight = nextHeight;
      Object.assign(layout, parts);
      scrollPage(top);
    },
    /** The first message in the window, and where it starts in it. */
    firstInWindow: () => {
      const first = shown.find(
        ({ id }) => (messageTop(id) ?? 0) + messageHeight > 0,
      );
      return first === undefined
        ? undefined
        : { id: first.id, top: messageTop(first.id) };
    },
    /**
     * Another width of the window, in which another part of it scrolls the
     * chat, from its own top, and the messages have another height.
     */
    changeScroller: (
      next: "column" | "page",
      {
        messageHeight: nextHeight = messageHeight,
        ...parts
      }: Partial<typeof layout> & { readonly messageHeight?: number } = {},
    ) => {
      scroller = next;
      messageHeight = nextHeight;
      Object.assign(layout, parts);
      scrollPage(0);
      scroll.resized();
    },
    /** The person scrolls the page, and the event has not come yet. */
    scrollBeforeEvent: scrollPage,
    /** The person scrolls the page, and the event follows. */
    scrollTo: (next: number) => {
      scrollPage(next);
      scroll.scrolled();
    },
  };
}

test("the end of the chat is where its foot stands at the foot of the window, within what the page can scroll", () => {
  const page = { top: 300, windowHeight: 600, pageHeight: 5_000 };
  // The foot is 200 pixels below the window, or above its foot.
  expect(chatEnd({ ...page, chatBottom: 800 })).toBe(500);
  expect(chatEnd({ ...page, chatBottom: 450 })).toBe(150);
  // A chat that is shorter than the window ends at the top of the page.
  expect(chatEnd({ ...page, chatBottom: 100 })).toBe(0);
  expect(chatEnd({ ...page, chatBottom: 800, pageHeight: 1_050 })).toBe(450);
});

test("the chat opens at its end, also when the first messages come later and when a list came and went", () => {
  const chat = openChat();
  expect(chat.top()).toBe(0);

  chat.show(messages(1, 40));
  expect(chat.end()).toBeGreaterThan(0);
  expect(chat.top()).toBe(chat.end());

  chat.scrollTo(200);
  chat.show(null);
  chat.show(messages(1, 30));
  expect(chat.top()).toBe(chat.end());
  expect(chat.newMessages()).toBe(false);
});

test("a new message comes into view while the person is at the end or near it", () => {
  const chat = openChat();
  chat.show(messages(1, 40));

  chat.show(messages(1, 41));
  expect(chat.top()).toBe(chat.end());

  // Less than one message away.
  chat.scrollTo(chat.end() - 30);
  chat.show(messages(1, 42));
  expect(chat.top()).toBe(chat.end());
  expect(chat.newMessages()).toBe(false);
});

test("while the person reads further up, a new message moves nothing and is reported until the end is reached", () => {
  const chat = openChat();
  chat.show(messages(1, 40));
  chat.scrollTo(chat.end() - NEAR_END - 1);
  const top = chat.top();
  const scrolls = chat.scrolls();

  chat.show(messages(1, 41));
  chat.scroll.resized();
  expect(chat.top()).toBe(top);
  expect(chat.scrolls()).toBe(scrolls);
  expect(chat.newMessages()).toBe(true);

  // Further down, but not at the end yet.
  chat.scrollTo(top + 5);
  expect(chat.newMessages()).toBe(true);
  chat.scrollTo(chat.end());
  expect(chat.newMessages()).toBe(false);
});

test("the report of new messages ends when a shorter composer brings the end to the person", () => {
  const chat = openChat();
  chat.resize({ composer: 260 });
  chat.show(messages(1, 40));
  chat.scrollTo(chat.end() - 100);
  chat.show(messages(1, 41));
  expect(chat.newMessages()).toBe(true);

  chat.resize({ composer: 120 });
  chat.scroll.resized();
  expect(chat.newMessages()).toBe(false);
});

test("the report of new messages ends too when one step takes the person past the end, to the side panel", () => {
  const chat = openChat();
  chat.resize({ panel: 900 });
  chat.show(messages(1, 40));
  chat.scrollTo(chat.end() - 200);
  chat.show(messages(1, 41));
  expect(chat.newMessages()).toBe(true);

  chat.scrollTo(chat.end() + NEAR_END + 100);
  expect(chat.newMessages()).toBe(false);
});

test("the report of new messages stays when only the layout moves the end above the person", () => {
  const chat = openChat();
  chat.resize({ composer: 400, panel: 900 });
  chat.show(messages(1, 40));
  chat.scrollTo(chat.end() - 100);
  chat.show(messages(1, 41));
  expect(chat.newMessages()).toBe(true);

  chat.resize({ composer: 120 });
  chat.scroll.resized();
  expect(chat.top()).toBeGreaterThan(chat.end() + NEAR_END);
  expect(chat.newMessages()).toBe(true);
});

test("a message that comes between a scroll and its event does not bring the person back to the end", () => {
  const chat = openChat();
  chat.show(messages(1, 40));

  chat.scrollBeforeEvent(800);
  chat.show(messages(1, 41));
  expect(chat.top()).toBe(800);
  expect(chat.newMessages()).toBe(true);
});

test("showing the newest messages goes to the end, and the chat follows new ones again", () => {
  const chat = openChat();
  chat.show(messages(1, 40));
  chat.scrollTo(100);
  chat.show(messages(1, 41));

  chat.scroll.showNewest();
  expect(chat.top()).toBe(chat.end());
  expect(chat.newMessages()).toBe(false);

  chat.show(messages(1, 42));
  expect(chat.top()).toBe(chat.end());
});

test("only a later message of another author is reported as new", () => {
  const chat = openChat();
  chat.show(messages(10, 40));
  chat.scrollTo(100);

  chat.show([...messages(10, 40), message(41, true)]);
  expect(chat.newMessages()).toBe(false);
  chat.show([...messages(1, 40), message(41, true)]);
  expect(chat.newMessages()).toBe(false);
  chat.show([...messages(1, 40), message(41, true), message(42)]);
  expect(chat.newMessages()).toBe(true);
});

test("older messages leave the message that the person reads in its place, also at the top of the page", () => {
  for (const start of [0, 30]) {
    const chat = openChat();
    chat.show(messages(41, 80));
    chat.scrollTo(start);
    const place = chat.messageTop("message-41");

    chat.show(messages(1, 80));
    expect(chat.messageTop("message-41")).toBe(place);
    expect(chat.top()).toBe(start + 40 * MESSAGE_HEIGHT);
    expect(chat.newMessages()).toBe(false);
  }
});

test("the page does not move twice when the browser kept the place of the messages itself", () => {
  const chat = openChat();
  chat.show(messages(41, 80));
  chat.scrollTo(30);
  const place = chat.messageTop("message-41");
  const scrolls = chat.scrolls();

  chat.show(messages(1, 80), { browserMoves: 40 * MESSAGE_HEIGHT });
  expect(chat.messageTop("message-41")).toBe(place);
  expect(chat.scrolls()).toBe(scrolls);
});

test("a scroll between the arrival of older messages and their rendering stays", () => {
  const chat = openChat();
  chat.show(messages(41, 80));
  chat.scrollTo(0);

  chat.show(messages(1, 80), { between: () => chat.scrollTo(70) });
  expect(chat.top()).toBe(70 + 40 * MESSAGE_HEIGHT);
});

test("when the oldest messages leave, the message that the person reads keeps its place", () => {
  const chat = openChat();
  chat.show(messages(1, 80));
  chat.scrollTo(1_000);
  const place = chat.messageTop("message-20");

  chat.show(messages(12, 81));
  expect(chat.messageTop("message-20")).toBe(place);
  expect(chat.newMessages()).toBe(true);
});

test("at the end, a new message comes into view also when the oldest message leaves with it", () => {
  // The browser keeps the messages in their place itself, or it does not.
  for (const browserMoves of [-MESSAGE_HEIGHT, 0]) {
    const chat = openChat();
    chat.show(messages(1, 40));

    for (const first of [2, 3]) {
      chat.show(messages(first, first + 39), { browserMoves });
      expect(chat.top()).toBe(chat.end());
      expect(chat.newMessages()).toBe(false);
    }
  }
});

test("a page that gets shorter and then longer at once is still followed to its end", () => {
  const chat = openChat();
  chat.resize({ above: 300 });
  chat.show(messages(1, 40));

  chat.resize({ above: 100 });
  chat.resize({ above: 250 });
  chat.scroll.resized();
  expect(chat.top()).toBe(chat.end());

  // The end is known anew after a shorter page, so that growth is seen.
  chat.resize({ above: 100 });
  chat.scroll.resized();
  chat.resize({ above: 220 });
  chat.scroll.resized();
  expect(chat.top()).toBe(chat.end());
});

test("a change that brings no older messages does not move a page at its top", () => {
  const chat = openChat();
  chat.show(messages(1, 40));
  chat.scrollTo(0);
  const scrolls = chat.scrolls();

  // For example the sentence why older messages did not load.
  chat.show(messages(1, 40), { between: () => chat.resize({ above: 120 }) });
  expect(chat.scrolls()).toBe(scrolls);
});

test("a message that the person sent goes to the end from anywhere, and a refused one moves nothing", () => {
  const sending = { text: "Hello", sending: true, notice: undefined };
  const chat = openChat();
  chat.show(messages(1, 40));
  chat.scroll.composerChanged({ ...sending, sending: false });
  chat.scrollTo(100);

  chat.scroll.composerChanged(sending);
  chat.scroll.composerChanged({
    text: "Hello",
    sending: false,
    notice: "Refused.",
  });
  expect(chat.top()).toBe(100);

  chat.scroll.composerChanged(sending);
  chat.scroll.composerChanged(EMPTY_COMPOSER);
  expect(chat.top()).toBe(chat.end());

  // The waiting message can come after the answer.
  chat.resize({ form: 80 });
  chat.show(messages(1, 40));
  expect(chat.top()).toBe(chat.end());
});

test("at the end, a taller composer, a part above the chat, and a smaller window keep the last message in view; further up the message that the person reads keeps its place", () => {
  const changes = [{ composer: 260 }, { above: 300 }, { window: 400 }];
  for (const change of changes) {
    const chat = openChat();
    chat.show(messages(1, 40));
    chat.resize(change);
    chat.scroll.resized();
    const { window = WINDOW_HEIGHT } = change as { window?: number };
    expect(chat.top()).toBe(chat.end());
    expect(chat.end()).toBeGreaterThan(40 * MESSAGE_HEIGHT - window);

    const reading = openChat();
    reading.show(messages(1, 40));
    reading.scrollTo(100);
    const place = reading.messageTop("message-1");
    const scrolls = reading.scrolls();
    reading.resize(change);
    reading.scroll.resized();
    expect(reading.messageTop("message-1")).toBe(place);
    // Only the part above the chat moved the message.
    expect(reading.scrolls()).toBe(scrolls + ("above" in change ? 1 : 0));
  }
});

test("the late event of the chat's own scroll does not end the following when the page grew meanwhile", () => {
  const chat = openChat();
  chat.show(messages(1, 40));

  for (const above of [130, 300]) {
    chat.resize({ above });
    chat.scroll.scrolled();
    chat.scroll.resized();
    expect(chat.top()).toBe(chat.end());
  }
});

test.each([
  ["a whole number of pixels", MESSAGE_HEIGHT],
  ["half a pixel more", MESSAGE_HEIGHT + 0.5],
])(
  "a form that the person opened below a message is not moved by a new message, with messages of %s",
  (_, messageHeight) => {
    const chat = openChat({ messageHeight });
    chat.show(messages(1, 40));
    const top = chat.top();

    chat.resize({ form: 300 });
    chat.scroll.formChanged(true);
    chat.scroll.resized();
    chat.show(messages(1, 41));
    expect(chat.top()).toBe(top);
    expect(chat.newMessages()).toBe(true);

    // Also when the page is at the end again, for example because a button of
    // the form took the focus.
    chat.scrollTo(chat.end());
    expect(chat.newMessages()).toBe(false);
    const atForm = chat.top();
    chat.show(messages(1, 42));
    expect(chat.top()).toBe(atForm);
    expect(chat.newMessages()).toBe(true);
    chat.scrollTo(chat.end());
    const nextToForm = chat.top();
    chat.show(messages(1, 43));
    expect(chat.top()).toBe(nextToForm);

    chat.resize({ form: 0 });
    chat.scroll.formChanged(false);
    chat.scrollTo(chat.end());
    chat.show(messages(1, 44));
    expect(chat.top()).toBe(Math.round(chat.end()));
  },
);

test("a message that the person sends while a form is open comes into view, and later ones are not followed", () => {
  const chat = openChat();
  chat.show(messages(1, 40));
  chat.scroll.formChanged(true);
  chat.scrollTo(100);

  chat.scroll.composerChanged({
    text: "Hello",
    sending: true,
    notice: undefined,
  });
  chat.scroll.composerChanged(EMPTY_COMPOSER);
  chat.show([...messages(1, 40), message(41, true)]);
  expect(chat.top()).toBe(chat.end());

  const top = chat.top();
  chat.show([...messages(1, 40), message(41, true), message(42)]);
  expect(chat.top()).toBe(top);
  expect(chat.newMessages()).toBe(true);
});

test("with a form open, the chat still opens at its end after a time with nothing to list", () => {
  const chat = openChat();
  chat.show(messages(1, 40));
  chat.scroll.formChanged(true);

  chat.show(null);
  chat.show(messages(1, 40));
  expect(chat.top()).toBe(chat.end());
});

test("in a narrow window, the chat's end is not the end of the page, and the side panel below keeps its place", () => {
  const chat = openChat();
  chat.resize({ panel: 900 });
  chat.show(messages(1, 40));
  expect(chat.top()).toBe(chat.end());

  chat.scrollTo(chat.end() + 500);
  const below = chat.top() - chat.end();
  chat.show(messages(1, 41));
  expect(chat.top() - chat.end()).toBe(below);
  // The new message is above the person's place, not below it.
  expect(chat.newMessages()).toBe(false);
});

test.each([
  ["the sidebar leaves the part above the chat", { above: 100 }],
  ["the composer gets shorter", { composer: 120 }],
  ["the window gets taller", { window: 800 }],
])(
  "in a narrow window, the chat stays at its end when %s; a person further up or at the side panel keeps their place",
  (_, change) => {
    const open = () => {
      const chat = openChat();
      chat.resize({ above: 700, composer: 260, panel: 2_000 });
      chat.show(messages(1, 40));
      return chat;
    };
    const atEnd = open();
    expect(atEnd.top()).toBe(atEnd.end());
    atEnd.resize(change);
    expect(atEnd.top()).toBeGreaterThan(atEnd.end());
    atEnd.scroll.resized();
    expect(atEnd.top()).toBe(atEnd.end());
    // The late event of this scroll changes nothing, and the end is followed.
    atEnd.scroll.scrolled();
    atEnd.show(messages(1, 41));
    expect(atEnd.top()).toBe(atEnd.end());

    for (const away of [-500, -NEAR_END - 1, NEAR_END + 1, 500]) {
      const chat = open();
      chat.scrollTo(chat.end() + away);
      const top = chat.top();
      const scrolls = chat.scrolls();
      const reading = chat.firstInWindow();
      chat.resize(change);
      chat.scroll.resized();
      if (away < 0 && reading !== undefined) {
        // The message that the person reads.
        expect(chat.messageTop(reading.id), `${away}`).toBe(reading.top);
      } else {
        // The side panel.
        expect(chat.top(), `${away}`).toBe(top);
        expect(chat.scrolls(), `${away}`).toBe(scrolls);
      }
    }
  },
);

test("a little below the chat's end, the first lines of the side panel keep their place when the chat gets shorter", () => {
  const chat = openChat();
  chat.resize({ above: 700, panel: 900 });
  chat.show(messages(1, 40));
  chat.scrollTo(chat.end() + 30);

  for (const above of [500, 300, 100]) {
    chat.resize({ above });
    chat.scroll.resized();
    expect(chat.top()).toBe(chat.end() + 30);
  }
});

test("the rounded positions of a window that is dragged wider do not move the chat away from its end", () => {
  const chat = openChat();
  chat.resize({ above: 700, panel: 2_000 });
  chat.show(messages(1, 40));

  for (let above = 698.5; above > 100; above -= 1.5) {
    chat.resize({ above });
    chat.scroll.resized();
  }
  expect(Math.abs(chat.top() - chat.end())).toBeLessThanOrEqual(2);
});

test("a scroll to the side panel whose event has not come is not taken back when the chat gets another height", () => {
  for (const change of [{ above: 680 }, { above: 720 }]) {
    const chat = openChat();
    chat.resize({ above: 700, panel: 900 });
    chat.show(messages(1, 40));

    chat.scrollBeforeEvent(chat.end() + 300);
    const top = chat.top();
    chat.resize(change);
    chat.scroll.resized();
    expect(chat.top()).toBe(top);
    chat.scroll.scrolled();
    chat.scroll.resized();
    expect(chat.top()).toBe(top);
  }
});

test("when another width of the window changes what scrolls the chat, it stays at its end and follows new messages", () => {
  const chat = openChat();
  chat.show(messages(1, 40));

  for (const [next, panel] of [
    ["page", 900],
    ["column", 0],
  ] as const) {
    chat.changeScroller(next, { panel });
    expect(chat.end(), next).toBeGreaterThan(0);
    expect(chat.top(), next).toBe(chat.end());
    // The late event of this scroll changes nothing.
    chat.scroll.scrolled();
    chat.show(messages(1, next === "page" ? 41 : 42));
    expect(chat.top(), next).toBe(chat.end());
    expect(chat.newMessages(), next).toBe(false);
  }
});

test("when another width of the window changes what scrolls the chat, the message that the person reads keeps its place", () => {
  const chat = openChat();
  chat.show(messages(1, 80));
  // Message 21 starts 20 pixels below the top of the window.
  chat.scrollTo(100 + 20 * MESSAGE_HEIGHT - 20);
  expect(chat.messageTop("message-21")).toBe(20);

  chat.changeScroller("page", { above: 700, panel: 900 });
  // Message 20 is the first in the window, and its last lines are there.
  expect(chat.messageTop("message-21")).toBe(20);
  chat.changeScroller("column", { above: 100, panel: 0 });
  expect(chat.messageTop("message-21")).toBe(20);
  expect(chat.newMessages()).toBe(false);
  // The person is still not at the end.
  const top = chat.top();
  chat.show(messages(1, 81));
  expect(chat.top()).toBe(top);
  expect(chat.newMessages()).toBe(true);
});

test("a message longer than the window shows the same part of it when another width gives it another height", () => {
  const chat = openChat({ messageHeight: 4_000 });
  chat.show(messages(1, 5));
  chat.scrollTo(100 + 2 * 4_000 + 3_000);
  expect(chat.messageTop("message-3")).toBe(-3_000);

  chat.changeScroller("page", { messageHeight: 3_200 });
  expect(chat.messageTop("message-3")).toBe(-2_400);
});

test("when what scrolls the chat changes, an open form keeps its place, and a person at the side panel below the chat comes to its end", () => {
  const withForm = openChat();
  withForm.show(messages(1, 40));
  withForm.scroll.formChanged(true);
  withForm.scrollTo(withForm.end() - 20);
  const place = withForm.messageTop("message-40");
  withForm.changeScroller("page", { above: 700, panel: 900 });
  expect(withForm.messageTop("message-40")).toBe(place);

  const atPanel = openChat();
  atPanel.changeScroller("page", { panel: 900 });
  atPanel.show(messages(1, 40));
  atPanel.scrollTo(atPanel.end() + 500);
  atPanel.changeScroller("column", { panel: 0 });
  expect(atPanel.top()).toBe(atPanel.end());
});

test("when another width of the window wraps the messages anew, the message that the person reads keeps its place, also while the window is dragged", () => {
  const chat = openChat();
  chat.show(messages(1, 80));
  // Message 21 starts at the top of the window.
  chat.scrollTo(100 + 20 * MESSAGE_HEIGHT);
  expect(chat.messageTop("message-21")).toBe(0);

  // Narrower: the sidebar goes above the chat, and each message gets taller.
  chat.resize({ above: 700, messageHeight: 80 });
  chat.scroll.resized();
  expect(chat.messageTop("message-21")).toBe(0);
  for (let height = 79.5; height > MESSAGE_HEIGHT; height -= 1.5) {
    chat.resize({ above: 100, messageHeight: height });
    chat.scroll.resized();
  }
  expect(Math.abs(chat.messageTop("message-21") ?? 1)).toBeLessThan(1);
  expect(chat.newMessages()).toBe(false);
  // The person is still not at the end.
  const top = chat.top();
  chat.show(messages(1, 81));
  expect(chat.top()).toBe(top);
  expect(chat.newMessages()).toBe(true);
});

test("a message longer than the window shows the same part of it when another width gives it another height and the same part scrolls", () => {
  const chat = openChat({ messageHeight: 4_000 });
  chat.show(messages(1, 5));
  chat.scrollTo(100 + 2 * 4_000 + 3_000);
  expect(chat.messageTop("message-3")).toBe(-3_000);

  chat.resize({ messageHeight: 3_200 });
  chat.scroll.resized();
  expect(chat.messageTop("message-3")).toBe(-2_400);
});

test("a scroll of the person whose event comes after another width is not taken back", () => {
  for (const by of [-200, 200]) {
    const chat = openChat();
    chat.show(messages(1, 80));
    chat.scrollTo(1_000);

    chat.scrollBeforeEvent(1_000 + by);
    chat.resize({ above: 400, messageHeight: 60 });
    chat.scroll.resized();
    expect(chat.top(), `${by}`).toBe(1_000 + by);
    chat.scroll.scrolled();
    expect(chat.top(), `${by}`).toBe(1_000 + by);
  }
});

test("the page does not move twice when the browser kept the place of the message that the person reads itself", () => {
  for (const [above, browserMoves] of [
    [300, 200],
    [100, -200],
  ] as const) {
    const chat = openChat();
    chat.resize({ above: above - browserMoves });
    chat.show(messages(1, 80));
    chat.scrollTo(1_000);
    const place = chat.firstInWindow();
    const scrolls = chat.scrolls();

    chat.resize({ above });
    chat.scrollBeforeEvent(1_000 + browserMoves);
    chat.scroll.resized();
    expect(chat.messageTop(place?.id ?? ""), `${above}`).toBe(place?.top);
    expect(chat.scrolls(), `${above}`).toBe(scrolls);
  }
});

test("while a form is open, a change of its height moves nothing, also when the message that the person reads is below it", () => {
  const chat = openChat();
  chat.show(messages(1, 80));
  chat.scrollTo(1_000);
  chat.scroll.formChanged(true);
  const scrolls = chat.scrolls();

  // The form of a message above the window gets taller: here the part above
  // the messages stands for it.
  chat.resize({ above: 140 });
  chat.scroll.resized();
  expect(chat.top()).toBe(1_000);
  expect(chat.scrolls()).toBe(scrolls);
});

test("while the window shows no message, for example the sidebar above the chat, the page does not move when a part above grows", () => {
  const chat = openChat();
  chat.resize({ above: 2_000 });
  chat.show(messages(1, 40));
  chat.scrollTo(60);
  expect(chat.messageTop("message-1")).toBeGreaterThan(WINDOW_HEIGHT);
  const scrolls = chat.scrolls();

  chat.resize({ above: 2_120 });
  chat.scroll.resized();
  expect(chat.top()).toBe(60);
  expect(chat.scrolls()).toBe(scrolls);
});

test("a scroll up of the person whose event comes late is not taken back when the chat gets shorter in the same moment", () => {
  for (const change of [{ messageHeight: 40 }, { above: 60 }]) {
    const chat = openChat();
    chat.show(messages(1, 80));
    chat.scrollTo(3_000);

    chat.scrollBeforeEvent(2_800);
    chat.resize(change);
    chat.scroll.resized();
    expect(chat.top(), JSON.stringify(change)).toBe(2_800);
  }
});

test("a page that the browser cut off at its new foot still brings the message that the person reads back", () => {
  const chat = openChat();
  chat.show(messages(1, 80));
  chat.scrollTo(chat.end() - 600);
  const reading = chat.firstInWindow();

  // Wider: the page gets shorter than the place it was scrolled to.
  chat.resize({ messageHeight: 40 });
  expect(chat.top()).toBe(chat.end());
  chat.scroll.resized();
  expect(chat.top()).toBeLessThan(chat.end());
  // The same share of the message is above the window.
  expect(reading).toBeDefined();
  expect(chat.messageTop(reading?.id ?? "")).toBeCloseTo(
    ((reading?.top ?? 0) * 40) / MESSAGE_HEIGHT,
    0,
  );
});

test("the page does not move again when the browser kept a line of a long message in its place, which differs from its share", () => {
  for (const [messageHeight, browserMoves] of [
    [3_200, -1_500],
    [4_800, 1_500],
  ] as const) {
    const chat = openChat({ messageHeight: 4_000 });
    chat.show(messages(1, 5));
    chat.scrollTo(100 + 2 * 4_000 + 3_000);
    const scrolls = chat.scrolls();

    chat.resize({ messageHeight });
    chat.scrollBeforeEvent(chat.top() + browserMoves);
    const top = chat.top();
    chat.scroll.resized();
    expect(chat.top(), `${messageHeight}`).toBe(top);
    expect(chat.scrolls(), `${messageHeight}`).toBe(scrolls);
  }
});

test("a position rounded by one pixel still lets the message that the person reads keep its place; two pixels are a scroll", () => {
  for (const [by, kept] of [
    [1, true],
    [-1, true],
    [2, false],
    [-2, false],
  ] as const) {
    const chat = openChat();
    chat.show(messages(1, 80));
    chat.scrollTo(1_000);
    expect(chat.messageTop("message-19")).toBe(0);

    chat.resize({ above: 150 });
    chat.scrollBeforeEvent(1_000 + by);
    chat.scroll.resized();
    if (kept) {
      expect(chat.messageTop("message-19"), `${by}`).toBe(0);
    } else {
      expect(chat.top(), `${by}`).toBe(1_000 + by);
    }
  }
});
