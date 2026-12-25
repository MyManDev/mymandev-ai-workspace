// The content component uses no hooks, so the tests render it with
// react-dom/server for the markup, and call it as a function to walk the
// returned elements and invoke their event handlers.
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type {
  AgentActivityView,
  ChatPendingView,
  ChatView,
  ProjectRepositoriesView,
  ProviderConnectionListView,
} from "../shared/ipc-contract.ts";
import type { ChatBridge } from "../shared/desktop-bridge.ts";
import {
  ChatScreen,
  ChatScreenContent,
  focusAfterNewMessages,
  focusAfterOlderMessages,
  focusAfterWaitingMessage,
  type ChatRunProps,
  type ChatScreenActions,
  type ChatScreenContentProps,
} from "./ChatScreen.tsx";
import {
  IDLE_RUN_REQUEST,
  NO_REPOSITORY,
  RUN_REQUEST_MESSAGES,
  type RunRequestController,
  type RunRequestState,
} from "./run-request-view.ts";
import {
  CHAT_MESSAGES,
  chatTimeFormats,
  CHAT_PROBLEM_MESSAGES,
  createChatDrafts,
  EMPTY_COMPOSER,
  formatChatTime,
  LOAD_OLDER_MESSAGES,
  NOT_SENT_REASON_MESSAGES,
  OLDER_PROBLEM_MESSAGES,
  SEND_REFUSAL_MESSAGES,
  type ChatScreenView,
} from "./chat-view.ts";

const WORKSPACE = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3";
const PROJECT = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192b1";
const OTHER_PROJECT = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192b2";
const WAITING = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192e1";
const SENDING = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192e2";
const NOT_SENT = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192e3";
const CREATED_AT = "2026-11-06T08:00:00.000Z";

const READY: ChatView = {
  revision: 2,
  status: "ready",
  workspaceId: WORKSPACE,
  projectId: PROJECT,
  messages: [
    {
      id: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192d1",
      seq: 1,
      authorKind: "member",
      authorName: "Ada",
      writtenByMe: true,
      body: "Hello",
      createdAt: CREATED_AT,
    },
    {
      id: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192d2",
      seq: 2,
      authorKind: "agent",
      authorName: "Unknown agent",
      writtenByMe: false,
      body: "Done.",
      createdAt: CREATED_AT,
    },
  ],
  moreMessages: 0,
  older: "none",
  pending: [],
  morePending: 0,
  mayBeStoredCount: 0,
};

const PENDING: readonly ChatPendingView[] = [
  { eventId: WAITING, body: "First", status: "waiting", mayBeStored: false },
  { eventId: SENDING, body: "Second", status: "sending", mayBeStored: true },
  {
    eventId: NOT_SENT,
    body: "Third",
    status: "not_sent",
    reason: "conflict",
    mayBeStored: false,
  },
];

const EMPTY: Partial<ChatView> = {
  messages: [],
  moreMessages: 0,
  older: "none",
  pending: [],
  morePending: 0,
  mayBeStoredCount: 0,
};

function known(overrides: Partial<ChatView> = {}): ChatScreenView {
  return { kind: "known", state: { ...READY, ...overrides } as ChatView };
}

/** Actions that record every call as "name argument". */
function recorder() {
  const calls: string[] = [];
  const actions: ChatScreenActions = {
    textChanged: (text) => calls.push(`textChanged ${text}`),
    send: () => calls.push("send"),
    retry: (eventId) => calls.push(`retry ${eventId}`),
    discard: (eventId) => calls.push(`discard ${eventId}`),
    loadOlder: () => calls.push("loadOlder"),
  };
  return { calls, actions };
}

function props(
  overrides: Partial<ChatScreenContentProps> = {},
): ChatScreenContentProps {
  return {
    view: known(),
    projectId: PROJECT,
    connected: false,
    withComposer: (show) => show(EMPTY_COMPOSER),
    olderNotice: undefined,
    actions: recorder().actions,
    ...overrides,
  };
}

/** The end of the chat, whose "New messages" calls `showNewest`. */
function endProps(
  newMessages: boolean,
  showNewest: () => void = () => undefined,
): NonNullable<ChatScreenContentProps["end"]> {
  return { section: { current: null }, newMessages, showNewest };
}

function render(overrides: Partial<ChatScreenContentProps> = {}): string {
  return renderToString(<ChatScreenContent {...props(overrides)} />);
}

interface HostProps {
  readonly children?: ReactNode;
  readonly className?: string;
  readonly type?: string;
  readonly onClick?: () => void;
  readonly onChange?: (event: { target: { value: string } }) => void;
  readonly onKeyDown?: (event: FakeKeyEvent) => void;
  readonly onSubmit?: (event: { preventDefault: () => void }) => void;
}

interface FakeKeyEvent {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly nativeEvent: { readonly isComposing: boolean };
  readonly preventDefault: () => void;
}

/** The element and every element below it, with function components called. */
function elementsOf(node: ReactNode): ReactElement<HostProps>[] {
  if (Array.isArray(node)) {
    return node.flatMap((child: ReactNode) => elementsOf(child));
  }
  if (!isValidElement<HostProps>(node)) {
    return [];
  }
  if (typeof node.type === "function") {
    return elementsOf(
      (node.type as (props: HostProps) => ReactNode)(node.props),
    );
  }
  return [node, ...elementsOf(node.props.children)];
}

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map((child: ReactNode) => textOf(child)).join("");
  }
  return isValidElement<HostProps>(node) ? textOf(node.props.children) : "";
}

function elements(overrides: Partial<ChatScreenContentProps>) {
  return elementsOf(ChatScreenContent(props(overrides)));
}

function attributeValues(html: string, name: string): string[] {
  return [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, "g"))].map(
    ([, value]) => value ?? "",
  );
}

/** The status paragraph with `text`, escaped as React escapes text. */
function status(text: string): string {
  return `<p class="chat-status" role="status">${text.replaceAll("'", "&#x27;")}</p>`;
}

const DISABLED_COMPOSER =
  '<form class="composer" id="composer" tabindex="-1" aria-label="New message">' +
  '<label class="composer-label" for="composer-text">Message</label>' +
  '<textarea id="composer-text" class="composer-text" rows="3" dir="auto" disabled="" aria-describedby="composer-hint composer-status"></textarea>' +
  `<p class="composer-hint" id="composer-hint">${CHAT_MESSAGES.composerDisabled}</p>` +
  '<p class="composer-status" id="composer-status" role="status"></p>' +
  '<button type="submit" class="composer-send" disabled="">Send</button>' +
  "</form>";

test("each state without anything to list shows its text in the status paragraph, no list, and a disabled composer", () => {
  const cases: [Partial<ChatScreenContentProps>, string][] = [
    [
      { view: { kind: "unavailable" }, actions: undefined },
      CHAT_MESSAGES.unavailable,
    ],
    [{ view: { kind: "pending" } }, CHAT_MESSAGES.pending],
    [
      {
        view: known({
          status: "no_project",
          workspaceId: null,
          projectId: null,
          ...EMPTY,
        }),
      },
      "Messages appear once this device is signed in and the project is open.",
    ],
    // Another project's messages never appear.
    [{ projectId: OTHER_PROJECT }, CHAT_MESSAGES.loading],
    // With the project open, the bridge's absence alone disables it.
    [
      { actions: undefined, view: known({ status: "loading", ...EMPTY }) },
      CHAT_MESSAGES.loading,
    ],
  ];

  for (const [overrides, text] of cases) {
    expect(render(overrides)).toBe(
      '<section class="chat" aria-labelledby="chat-title"><h2 id="chat-title" tabindex="-1">Chat</h2>' +
        status(text) +
        DISABLED_COMPOSER +
        "</section>",
    );
  }
});

test("a loading or unavailable chat without messages shows only its text, and the composer takes a message", () => {
  for (const view of [
    known({ status: "loading", ...EMPTY }),
    known({ status: "unavailable", problem: "rate_limited", ...EMPTY }),
  ]) {
    const html = render({ view });
    expect(html).not.toContain("<ol");
    expect(html).not.toContain(CHAT_MESSAGES.empty);
    expect(html).toContain(
      '<textarea id="composer-text" class="composer-text" rows="3" dir="auto" aria-describedby="composer-hint composer-status"></textarea>',
    );
    expect(html).toContain(CHAT_MESSAGES.composerHint);
    expect(html).toContain(
      '<button type="submit" class="composer-send">Send</button>',
    );
  }
  expect(
    render({
      view: known({ status: "unavailable", problem: "rate_limited", ...EMPTY }),
    }),
  ).toContain(status(CHAT_PROBLEM_MESSAGES.rate_limited));
});

test("a ready chat without messages says so, with an empty status paragraph", () => {
  const html = render({ view: known(EMPTY) });

  expect(html).toContain(
    status("") +
      `<div class="chat-older"><p class="chat-older-status" role="status"></p></div><p class="chat-empty">No messages yet.</p>`,
  );
});

test("each message shows its author's name and kind, its time, and its body as text", () => {
  const html = render();

  expect(html).toContain('<ol class="message-list" aria-label="Messages">');
  expect(html).toContain(
    '<li class="message" data-author-kind="member"><span class="avatar" data-kind="member" aria-hidden="true">A</span><p class="message-meta">' +
      '<span class="message-author" dir="auto">Ada</span>' +
      '<span class="message-kind">Person</span>' +
      `<time class="message-time" dateTime="${CREATED_AT}" title="${formatChatTime(CREATED_AT, chatTimeFormats().full)}">${formatChatTime(CREATED_AT, chatTimeFormats().time)}</time>` +
      '</p><p class="message-body" id="message-body-0192f2a0-7c3e-7a1b-8c4d-5e6f708192d1" dir="auto">Hello</p></li>',
  );
  expect(html).toContain(
    '<li class="message" data-author-kind="agent"><span class="avatar" data-kind="agent" aria-hidden="true">UA</span><p class="message-meta"><span class="message-author" dir="auto">Unknown agent</span><span class="message-kind">Agent</span>',
  );
  // The oldest first, in the main process's order.
  expect(html.indexOf("Hello")).toBeLessThan(html.indexOf("Done."));
});

test("an agent's message shows its format, and a person's message with the same text, sent or waiting, shows as it was typed", () => {
  const body = "**Done** in `a.ts`:\n- [b](c)";
  const [person, agent] = READY.messages;
  const html = render({
    view: known({
      messages: [
        { ...person!, body },
        { ...agent!, body },
      ],
      pending: [
        { eventId: WAITING, body, status: "waiting", mayBeStored: false },
      ],
    }),
  });

  expect(html).toContain(
    `<p class="message-body" id="message-body-${person!.id}" dir="auto">${body}</p>`,
  );
  expect(html).toContain(
    `<p class="message-body" id="pending-body-${WAITING}" dir="auto">${body}</p>`,
  );
  // The ID stays on the element around the whole body.
  expect(html).toContain(
    `<div class="message-body message-markdown" id="message-body-${agent!.id}">` +
      '<p dir="auto"><strong>Done</strong> in <code dir="ltr">a.ts</code>:</p>' +
      '<ul><li dir="auto"><div>b (c)</div></li></ul></div></li>',
  );
});

test("each day stands once, as an item of the list above its first message", () => {
  const first = READY.messages[0]!;
  const html = render({
    view: known({
      messages: [
        first,
        { ...first, id: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192e1", seq: 11 },
        {
          ...first,
          id: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192e2",
          seq: 12,
          createdAt: new Date(
            Date.parse(first.createdAt) + 48 * 60 * 60 * 1000,
          ).toISOString(),
        },
      ],
    }),
  });

  const items = [...html.matchAll(/<li class="(message(?:-day)?)"/g)];
  expect(items.map(([, name]) => name)).toEqual([
    "message-day",
    "message",
    "message",
    "message-day",
    "message",
  ]);
});

test("the times follow the system's time zone, also when it changes while the application is open", () => {
  try {
    for (const timeZone of ["Asia/Tokyo", "America/New_York"]) {
      vi.stubEnv("TZ", timeZone);
      // Another day in Tokyo than in New York.
      const createdAt = "2026-11-06T20:00:00.000Z";
      const created = new Date(createdAt);
      const system = (options: Intl.DateTimeFormatOptions) =>
        new Intl.DateTimeFormat(undefined, options).format(created);
      const html = render({
        view: known({ messages: [{ ...READY.messages[0]!, createdAt }] }),
      });
      expect(html).toContain(
        `dateTime="${createdAt}" title="${system({ dateStyle: "medium", timeStyle: "short" })}">${system({ timeStyle: "short" })}</time>`,
      );
      expect(html).toContain(
        `<li class="message-day" dir="auto">${system({ dateStyle: "full" })}</li>`,
      );
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

test("markup in a name or a body is text, and a body keeps its line breaks", () => {
  const html = render({
    view: known({
      messages: [
        {
          ...READY.messages[0]!,
          authorName: '<img src="x">',
          body: "<b>bold</b>\nnext lineא",
        },
      ],
    }),
  });

  expect(html).not.toContain("<b>");
  expect(html).not.toContain("<img");
  expect(html).toContain("&lt;b&gt;bold&lt;/b&gt;\nnext lineא");
  expect(html).toContain("&lt;img src=&quot;x&quot;&gt;");
});

test("waiting messages show their state, why they were not sent, and Retry and Discard where they apply", () => {
  const html = render({ view: known({ pending: PENDING }) });

  expect(html).toContain(
    '<h3 class="pending-heading" id="pending-heading" tabindex="-1">Messages waiting to be sent</h3><ol class="pending-list" aria-labelledby="pending-heading">',
  );
  expect(html).toContain(
    `<li class="pending" data-status="waiting"><p class="message-body" id="pending-body-${WAITING}" dir="auto">First</p>` +
      '<p class="pending-status">Waiting for the connection</p>' +
      `<div class="pending-actions"><button type="button" class="pending-action" aria-describedby="pending-body-${WAITING}">Discard</button></div></li>`,
  );
  expect(html).toContain(
    `<li class="pending" data-status="sending"><p class="message-body" id="pending-body-${SENDING}" dir="auto">Second</p>` +
      '<p class="pending-status">Sending…</p></li>',
  );
  expect(html).toContain(
    `<li class="pending" data-status="not_sent"><p class="message-body" id="pending-body-${NOT_SENT}" dir="auto">Third</p>` +
      `<p class="pending-status">Not sent<span class="pending-reason">${NOT_SENT_REASON_MESSAGES.conflict}</span></p>` +
      `<div class="pending-actions"><button type="button" class="pending-action" aria-describedby="pending-body-${NOT_SENT}">Retry</button>` +
      `<button type="button" class="pending-action" aria-describedby="pending-body-${NOT_SENT}">Discard</button></div></li>`,
  );
  // The waiting messages come after the stored ones, in the order written.
  expect(html.indexOf("Done.")).toBeLessThan(html.indexOf("First"));
  expect(html.indexOf("First")).toBeLessThan(html.indexOf("Third"));
});

test("a waiting message that may have been sent already says so, and can still be discarded", () => {
  const html = render({
    view: known({
      pending: [
        {
          eventId: WAITING,
          body: "First",
          status: "waiting",
          mayBeStored: true,
        },
      ],
      mayBeStoredCount: 1,
    }),
  });

  expect(html).toContain(
    '<p class="pending-status">Waiting for the connection, may have been sent already</p>' +
      `<div class="pending-actions"><button type="button" class="pending-action" aria-describedby="pending-body-${WAITING}">Discard</button></div></li>`,
  );
});

test("while the device is connected, a waiting message does not claim to wait for the connection, and can still be discarded", () => {
  const html = render({ view: known({ pending: PENDING }), connected: true });

  expect(html).toContain(
    '<p class="pending-status">Waiting to be sent</p>' +
      `<div class="pending-actions"><button type="button" class="pending-action" aria-describedby="pending-body-${WAITING}">Discard</button></div></li>`,
  );
  expect(html).not.toContain("Waiting for the connection");
});

test("Retry and Discard act on their own message only", () => {
  const { calls, actions } = recorder();
  const buttons = elements({
    view: known({ pending: PENDING }),
    actions,
  }).filter((element) => element.props.className === "pending-action");

  for (const button of buttons) {
    button.props.onClick?.();
  }
  expect(buttons.map((button) => textOf(button.props.children))).toEqual([
    "Discard",
    "Retry",
    "Discard",
  ]);
  expect(calls).toEqual([
    `discard ${WAITING}`,
    `retry ${NOT_SENT}`,
    `discard ${NOT_SENT}`,
  ]);
});

test("waiting messages without stored ones show no empty text, and the left-out ones are counted", () => {
  const html = render({
    view: known({ ...EMPTY, pending: PENDING.slice(0, 1), morePending: 2 }),
  });

  expect(html).not.toContain(CHAT_MESSAGES.empty);
  expect(html).toContain(
    '</ol><p class="chat-note">2 more waiting messages are not shown.</p>',
  );
});

test("Load older messages is offered while available, does nothing while loading, and is replaced by a note otherwise", () => {
  const { calls, actions } = recorder();
  const button = (older: ChatView["older"]) =>
    elements({ view: known({ older }), actions }).find(
      (element) => element.props.className === "chat-load-older",
    );

  button("available")?.props.onClick?.();
  expect(calls).toEqual(["loadOlder"]);
  expect(button("loading")?.props.onClick).toBeUndefined();
  expect(button("none")).toBeUndefined();
  expect(button("not_shown")).toBeUndefined();

  expect(render({ view: known({ older: "available" }) })).toContain(
    '<div class="chat-older"><button type="button" class="chat-load-older">Load older messages</button><p class="chat-older-status" role="status"></p></div>',
  );
  expect(render({ view: known({ older: "loading" }) })).toContain(
    '<button type="button" class="chat-load-older" aria-disabled="true">Loading older messages…</button>',
  );
  expect(render({ view: known({ older: "none" }) })).toContain(
    '<div class="chat-older"><p class="chat-note" id="chat-older-note" tabindex="-1">This is the start of the chat.</p>',
  );
  expect(render({ view: known({ older: "not_shown" }) })).toContain(
    '<p class="chat-note" id="chat-older-note" tabindex="-1">Older messages are not shown.</p>',
  );
  expect(
    render({
      view: known({
        older: "not_shown",
        moreMessages: 1,
        messages: READY.messages.map((message) => ({
          ...message,
          seq: message.seq + 40,
        })),
      }),
    }),
  ).toContain(
    '<p class="chat-note" id="chat-older-note" tabindex="-1">40 older messages are not shown.</p>',
  );
});

test("Retry, Discard, Load older messages, and New messages report their focus, and so do the heading and the note that take it once they left", () => {
  const reports: string[] = [];
  const handlers = (part: string) => ({
    onFocus: () => reports.push(`${part} focus`),
    onBlur: () => reports.push(`${part} blur`),
  });
  /** What reports to each part, by its text, in the order of the page. */
  const reporters = (overrides: Partial<ChatView>, newMessages = false) => {
    const keepFocus = {
      pending: handlers("pending"),
      older: handlers("older"),
      newest: handlers("newest"),
    } as unknown as NonNullable<ChatScreenContentProps["keepFocus"]>;
    return elements({
      view: known(overrides),
      end: endProps(newMessages),
      keepFocus,
    }).flatMap((element) => {
      const { onFocus, onBlur } = element.props as {
        onFocus?: () => void;
        onBlur?: () => void;
      };
      if (onFocus === undefined) {
        return [];
      }
      reports.length = 0;
      onFocus();
      onBlur?.();
      return [[textOf(element.props.children), ...reports]];
    });
  };
  const waiting = ["pending focus", "pending blur"];
  const older = ["older focus", "older blur"];
  expect(reporters({ pending: PENDING, older: "available" })).toEqual([
    [CHAT_MESSAGES.loadOlder, ...older],
    [CHAT_MESSAGES.pendingHeading, ...waiting],
    ["Discard", ...waiting],
    ["Retry", ...waiting],
    ["Discard", ...waiting],
  ]);
  expect(reporters({ older: "loading" })).toEqual([
    [CHAT_MESSAGES.loadingOlder, ...older],
  ]);
  expect(reporters({ older: "none" })).toEqual([
    [CHAT_MESSAGES.startOfChat, ...older],
  ]);
  expect(reporters({ older: "none" }, true)).toEqual([
    [CHAT_MESSAGES.startOfChat, ...older],
    [CHAT_MESSAGES.newMessages, "newest focus", "newest blur"],
  ]);
});

test("once Retry or Discard has left, the focus goes to the waiting messages' heading, or without one to the composer's form, not into its text; once Load older messages has left, to the note in its place, or without one to the chat's title; once New messages has left, to the composer's form", () => {
  const page = (...ids: string[]) => ({
    getElementById: (id: string) =>
      ids.includes(id) ? ({ id } as HTMLElement) : null,
  });
  const always = ["chat-title", "composer"];
  const all = [...always, "pending-heading", "chat-older-note"];
  expect(focusAfterWaitingMessage(page(...all))?.id).toBe("pending-heading");
  expect(focusAfterWaitingMessage(page(...always))?.id).toBe("composer");
  expect(focusAfterOlderMessages(page(...all))?.id).toBe("chat-older-note");
  expect(focusAfterOlderMessages(page(...always))?.id).toBe("chat-title");
  expect(focusAfterNewMessages(page(...all))?.id).toBe("composer");

  // The page has them under these IDs, and each can take the focus.
  const focusable = (view: ChatScreenView) =>
    [...render({ view }).matchAll(/ id="([^"]*)" tabindex="-1"/g)].map(
      ([, id]) => id,
    );
  expect(focusable(known({ pending: PENDING, older: "none" })).sort()).toEqual(
    [...all].sort(),
  );
  expect(focusable({ kind: "pending" }).sort()).toEqual([...always].sort());
});

// The hook's wiring, which needs a DOM to run. AgentPanel.test.tsx checks
// what `useFocusAfterStop` does with it.

const SOURCES = import.meta.glob<string>("./ChatScreen.tsx", {
  query: "?raw",
  import: "default",
  eager: true,
});

test("the screen decides about the focus with every new state of the chat", () => {
  const code = (SOURCES["./ChatScreen.tsx"] ?? "").replace(/\s+/g, " ");
  for (const part of [
    "pending: useFocusAfterLeave(screen.view, focusAfterWaitingMessage),",
    "older: useFocusAfterLeave(screen.view, focusAfterOlderMessages),",
    "newest: useFocusAfterLeave(end.newMessages, focusAfterNewMessages),",
  ]) {
    expect(code).toContain(part);
  }
});

test("the screen reads the page before a new state of the chat is rendered, and tells the scroll in layout effects what the page shows", () => {
  const code = (SOURCES["./ChatScreen.tsx"] ?? "").replace(/\s+/g, " ");
  for (const part of [
    "beforeChange(); setView(next);",
    "useLayoutEffect( () => scroll.changed(describeChatScreen(view, projectId).lists), [scroll, view, projectId], );",
    "useLayoutEffect(() => scroll.composerChanged(composer), [scroll, composer]);",
    "const formShown = formMessageId != null && describeChatScreen(view, projectId).lists?.messages.some( ({ id }) => id === formMessageId, ) === true;",
    "useLayoutEffect(() => scroll.formChanged(formShown), [scroll, formShown]);",
    "sizes.observe(document.body);",
    "sizes.observe(section.current);",
    'window.addEventListener("resize", scroll.resized);',
    "const stop = followScreenScroll(document, scroll.scrolled);",
    "scroller: () => screenScroller(document),",
    "scrollTo: (top) => scrollScreen(document, top),",
  ]) {
    expect(code).toContain(part);
  }
  // `scrollScreen` scrolls, without an animation, and nothing else does.
  expect(code).not.toMatch(/behavior:|window\.scroll/);
});

test("only the composer's form and the scroll follow the composer, so that a key in it, or in a dialog of the shell, renders no message again", () => {
  const code = SOURCES["./ChatScreen.tsx"] ?? "";
  // The parts between the declarations at the top level of the module.
  const parts = code.split(/^(?=(?:export )?(?:function|const|interface) )/m);
  const names = (pattern: RegExp) =>
    parts
      .filter((part) => pattern.test(part))
      .map((part) => /(?:function|const|interface) (\w+)/.exec(part)?.[1]);

  expect(names(/useSyncExternalStore\(|drafts\.subscribe/)).toEqual([
    "useKeptComposer",
  ]);
  expect(names(/(?<!function )useKeptComposer\(/)).toEqual([
    "KeptComposer",
    "ChatScrollFollower",
  ]);
  expect(names(/<Timeline\b/)).toEqual(["ChatScreenContent"]);
  expect(names(/<ChatScreenContent\b/)).toEqual(["ChatScreen"]);
  // The shell renders again with each key in one of its dialogs.
  expect(code).toContain("export const ChatScreen = memo(");
});

test("New messages shows only while there are some, goes to them, and is announced by no live region", () => {
  const button =
    '<button type="button" class="composer-newest">New messages</button>';
  expect(render({ end: endProps(false) })).toBe(render());
  expect(render()).not.toContain(CHAT_MESSAGES.newMessages);

  const html = render({ end: endProps(true) });
  expect(html).toContain(`aria-label="New message">${button}`);
  expect(html.replace(button, "")).toBe(render());

  const showNewest = vi.fn();
  elements({ end: endProps(true, showNewest) })
    .find((element) => element.props.className === "composer-newest")
    ?.props.onClick?.();
  expect(showNewest).toHaveBeenCalledOnce();
});

test("why the last older page did not load and the answer to Load older messages share one status paragraph", () => {
  const html = render({
    view: known({ older: "available", olderProblem: "unavailable" }),
    olderNotice: LOAD_OLDER_MESSAGES.too_soon,
  });

  expect(html).toContain(
    `<p class="chat-older-status" role="status">${OLDER_PROBLEM_MESSAGES.unavailable} ${LOAD_OLDER_MESSAGES.too_soon ?? ""}</p>`,
  );
});

function keyEvent(
  key: string,
  shiftKey = false,
  isComposing = false,
): FakeKeyEvent & { readonly prevented: () => boolean } {
  let prevented = false;
  return {
    key,
    shiftKey,
    nativeEvent: { isComposing },
    preventDefault: () => {
      prevented = true;
    },
    prevented: () => prevented,
  };
}

function textarea(overrides: Partial<ChatScreenContentProps>) {
  const found = elements(overrides).find(
    (element) => element.type === "textarea",
  );
  expect(found).toBeDefined();
  return found as ReactElement<HostProps>;
}

test("Enter sends the message, and Shift+Enter and Enter during a composition add to the text", () => {
  const { calls, actions } = recorder();
  const area = textarea({ actions });

  const enter = keyEvent("Enter");
  area.props.onKeyDown?.(enter);
  expect(enter.prevented()).toBe(true);
  expect(calls).toEqual(["send"]);

  for (const event of [
    keyEvent("Enter", true),
    keyEvent("Enter", false, true),
    keyEvent("a"),
  ]) {
    area.props.onKeyDown?.(event);
    expect(event.prevented()).toBe(false);
  }
  expect(calls).toEqual(["send"]);

  area.props.onChange?.({ target: { value: "Hi\nthere" } });
  expect(calls).toEqual(["send", "textChanged Hi\nthere"]);
});

test("the form's submit sends instead of reloading the page, and a disabled composer sends nothing", () => {
  const { calls, actions } = recorder();
  const submit = (overrides: Partial<ChatScreenContentProps>) => {
    let prevented = false;
    elements({ ...overrides, actions })
      .find((element) => element.type === "form")
      ?.props.onSubmit?.({
        preventDefault: () => {
          prevented = true;
        },
      });
    return prevented;
  };

  expect(submit({})).toBe(true);
  expect(calls).toEqual(["send"]);

  // Another project's chat, or none open: neither the form nor Enter sends.
  expect(submit({ projectId: OTHER_PROJECT })).toBe(true);
  textarea({ projectId: OTHER_PROJECT, actions }).props.onKeyDown?.(
    keyEvent("Enter"),
  );
  expect(calls).toEqual(["send"]);
});

test("a chat screen that opens shows the text and the sentence kept for its project, and no other project's", () => {
  const drafts = createChatDrafts();
  drafts.setComposer(PROJECT, {
    text: "A text for this project",
    sending: false,
    notice: SEND_REFUSAL_MESSAGES.too_many_pending,
  });
  const notCalled = () => Promise.reject(new Error("not called"));
  const chat: ChatBridge = {
    getState: notCalled,
    subscribeState: () => () => undefined,
    send: notCalled,
    retry: notCalled,
    discard: notCalled,
    loadOlder: notCalled,
  };
  const screen = (projectId: string) =>
    renderToString(
      <ChatScreen
        chat={chat}
        projectId={projectId}
        connected={false}
        drafts={drafts}
      />,
    );

  const html = screen(PROJECT);
  expect(html).toContain(">A text for this project</textarea>");
  expect(html).toContain(
    `<p class="composer-status" id="composer-status" role="status">${SEND_REFUSAL_MESSAGES.too_many_pending}</p>`,
  );
  const other = screen(OTHER_PROJECT);
  expect(other).toContain("></textarea>");
  expect(other).not.toContain(SEND_REFUSAL_MESSAGES.too_many_pending);
});

test("the composer shows its text, is read-only while a send waits, and shows a refusal as a fixed text", () => {
  expect(
    render({
      withComposer: (show) =>
        show({ text: "Draft", sending: true, notice: undefined }),
    }),
  ).toContain(
    '<textarea id="composer-text" class="composer-text" rows="3" dir="auto" readOnly="" aria-describedby="composer-hint composer-status">Draft</textarea>',
  );
  expect(
    render({
      withComposer: (show) =>
        show({
          text: " ",
          sending: false,
          notice: SEND_REFUSAL_MESSAGES.blank,
        }),
    }),
  ).toContain(
    '<p class="composer-status" id="composer-status" role="status">Write a message first.</p>',
  );
});

test("every id is unique, every reference points to one, and nothing uses a style attribute", () => {
  for (const html of [
    render({ view: known({ pending: PENDING, older: "available" }) }),
    render({ view: { kind: "pending" } }),
  ]) {
    const ids = attributeValues(html, "id");
    expect(new Set(ids).size).toBe(ids.length);
    for (const reference of [
      ...attributeValues(html, "aria-labelledby"),
      ...attributeValues(html, "aria-describedby"),
      ...attributeValues(html, "for"),
    ].flatMap((value) => value.split(" "))) {
      expect(ids).toContain(reference);
    }
    expect(html).not.toMatch(/\sstyle=/);
  }
});

// "Run with agent" on the person's own messages (#35, part A).

const OWN_MESSAGE = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192d1";
const RUN_AGENT = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192f1";
const RUN_CONNECTION = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819301";
const RUN_REPOSITORY = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819501";
const UNLINKED_REPOSITORY = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819502";

const RUN_ACTIVITY: AgentActivityView = {
  revision: 1,
  status: "ready",
  workspaceId: WORKSPACE,
  projectId: PROJECT,
  agents: [
    {
      id: RUN_AGENT,
      name: "Builder",
      ownerName: "Ada",
      disabledAt: null,
      ownedByMe: true,
      grantableHere: true,
      hostedElsewhere: false,
    },
  ],
  unfinishedRuns: [],
  moreUnfinishedRuns: 0,
  finishedRuns: [],
};

const RUN_CONNECTIONS: ProviderConnectionListView = {
  revision: 1,
  status: "ready",
  connections: [
    {
      id: RUN_CONNECTION,
      kind: "claude",
      label: "Work laptop",
      createdAt: CREATED_AT,
      status: "accepted",
      model: "claude-sonnet-5-5",
      checkedAt: CREATED_AT,
    },
  ],
};

/**
 * The open project's repositories: one linked on this device, which is
 * preselected, and one that is not, which is not offered (#362).
 */
const RUN_REPOSITORIES: ProjectRepositoriesView = {
  revision: 1,
  status: "ready",
  workspaceId: WORKSPACE,
  projectId: PROJECT,
  links: "ready",
  repositories: [
    {
      repositoryId: RUN_REPOSITORY,
      name: "web",
      linked: true,
      mountId: "5f0c7b1e-7d0a-4b5e-9a34-0f2d6c1b8a11",
      removable: true,
    },
    {
      repositoryId: UNLINKED_REPOSITORY,
      name: "api",
      linked: false,
      mountId: null,
      removable: true,
    },
  ],
};

/** A text as react-dom/server writes it, with its quotation marks escaped. */
function escaped(text: string): string {
  return text.replaceAll("'", "&#x27;").replaceAll('"', "&quot;");
}

/** A run request controller that records every call as "name argument". */
function runRecorder() {
  const calls: string[] = [];
  const actions: RunRequestController = {
    open: (messageId) => calls.push(`open ${messageId}`),
    chooseAgent: (agentId) => calls.push(`chooseAgent ${agentId}`),
    chooseConnection: (connectionId) =>
      calls.push(`chooseConnection ${connectionId}`),
    chooseRepository: (repositoryChoice) =>
      calls.push(`chooseRepository ${repositoryChoice}`),
    continue: (model) => calls.push(`continue ${model?.messageId ?? ""}`),
    cancel: (model) => calls.push(`cancel ${model?.step ?? ""}`),
    close: () => calls.push("close"),
    confirm: (model) => calls.push(`confirm ${model?.agentId ?? ""}`),
    start: () => {
      calls.push("start");
      return () => calls.push("stop");
    },
  };
  return { calls, actions };
}

function runProps(
  state: RunRequestState = IDLE_RUN_REQUEST,
  actions: RunRequestController = runRecorder().actions,
): ChatRunProps {
  return {
    state,
    activity: RUN_ACTIVITY,
    connections: RUN_CONNECTIONS,
    repositories: RUN_REPOSITORIES,
    actions,
  };
}

const OPEN: RunRequestState = {
  ...IDLE_RUN_REQUEST,
  messageId: OWN_MESSAGE,
};
const CONFIRMING: RunRequestState = {
  ...OPEN,
  agentId: RUN_AGENT,
  connectionId: RUN_CONNECTION,
  repositoryChoice: RUN_REPOSITORY,
  confirmedAgentLabel: "Builder",
  confirmedConnectionLabel: "Work laptop (Claude)",
  confirmedRepositoryLabel: "web",
  step: "confirm",
};

test("only the person's own messages offer Run with agent, described by their body, and only with the agent bridge and the open project", () => {
  const html = render({ run: runProps() });
  expect(html).toContain(
    `<button type="button" class="button-quiet message-action" aria-describedby="message-body-${OWN_MESSAGE}" aria-expanded="false">${RUN_REQUEST_MESSAGES.open}</button>`,
  );
  // The agent's message offers nothing.
  expect(html.split(RUN_REQUEST_MESSAGES.open)).toHaveLength(2);
  // The status paragraph of the run request is always rendered.
  expect(html).toContain(
    '<p class="run-request-status" role="status" tabindex="-1"></p>',
  );
  // Without the bridge, or while the project is not open in the main
  // process, no message offers it.
  expect(render()).not.toContain(RUN_REQUEST_MESSAGES.open);
  expect(
    render({
      run: runProps(),
      view: known({ projectId: OTHER_PROJECT }),
    }),
  ).not.toContain(RUN_REQUEST_MESSAGES.open);
  expect(
    render({
      run: runProps(),
      view: known({ status: "no_project" } as Partial<ChatView>),
    }),
  ).not.toContain(RUN_REQUEST_MESSAGES.open);
  // Another person's message offers nothing either.
  expect(
    render({
      run: runProps(),
      view: known({
        messages: [{ ...READY.messages[0]!, writtenByMe: false }],
      }),
    }),
  ).not.toContain(RUN_REQUEST_MESSAGES.open);
});

test("the open form labels the agent and the connection, offers the runnable agents and this device's connections, and says that a request does not start the run", () => {
  const html = render({ run: runProps(OPEN) });
  const form = `run-form-${OWN_MESSAGE}`;
  expect(html).toContain(
    `aria-expanded="true" aria-controls="${form}">${RUN_REQUEST_MESSAGES.open}</button>`,
  );
  expect(html).toContain(
    `<form class="run-form" id="${form}" aria-labelledby="${form}-title" aria-describedby="${form}-note message-body-${OWN_MESSAGE}">`,
  );
  expect(html).toContain(
    `<label for="${form}-agent">${RUN_REQUEST_MESSAGES.agentLabel}</label>`,
  );
  expect(html).toContain(
    `<label for="${form}-connection">${RUN_REQUEST_MESSAGES.connectionLabel}</label>`,
  );
  expect(html).toContain(
    `<option value="${RUN_AGENT}" selected="">Builder</option>`,
  );
  expect(html).toContain(
    `<option value="${RUN_CONNECTION}" selected="">Work laptop (Claude)</option>`,
  );
  expect(html).toContain(
    `<p class="run-note" id="${form}-note">${escaped(RUN_REQUEST_MESSAGES.note)}</p>`,
  );
  expect(html).toContain(
    `<button type="submit">${RUN_REQUEST_MESSAGES.continue}</button>`,
  );
});

test("the repository list is labelled and described, offers No repository first and then the repositories linked on this device by name, with the one linked repository preselected (#362)", () => {
  const html = render({ run: runProps(OPEN) });
  const form = `run-form-${OWN_MESSAGE}`;
  expect(html).toContain(
    `<label for="${form}-repository">${RUN_REQUEST_MESSAGES.repositoryLabel}</label><select id="${form}-repository" aria-describedby="${form}-repository-hint ${form}-repository-files">`,
  );
  expect(html).toContain(
    `<option value="${NO_REPOSITORY}">${RUN_REQUEST_MESSAGES.noRepository}</option><option value="${RUN_REPOSITORY}" selected="">web</option></select>`,
  );
  // The hint, and with a repository chosen, what of it is sent.
  expect(html).toContain(
    `<p class="run-hint" id="${form}-repository-hint">${escaped(RUN_REQUEST_MESSAGES.repositoryHint)}</p><p class="run-hint" id="${form}-repository-files">${escaped(RUN_REQUEST_MESSAGES.repositoryFiles)}</p>`,
  );
  // A repository that is not linked on this device is not offered.
  expect(html).not.toContain(UNLINKED_REPOSITORY);
  expect(html).not.toContain(">api<");
  // No repository chosen: "No repository" is selected, and the
  // confirmation says so; neither says that files are sent.
  const none = { ...OPEN, repositoryChoice: NO_REPOSITORY };
  const noneHtml = render({ run: runProps(none) });
  expect(noneHtml).toContain(
    `<option value="${NO_REPOSITORY}" selected="">${RUN_REQUEST_MESSAGES.noRepository}</option>`,
  );
  expect(noneHtml).toContain(
    `<select id="${form}-repository" aria-describedby="${form}-repository-hint">`,
  );
  expect(noneHtml).not.toContain(escaped(RUN_REQUEST_MESSAGES.repositoryFiles));
  expect(noneHtml).not.toContain(`id="${form}-repository-files"`);
  const noneConfirmation = render({
    run: runProps({
      ...CONFIRMING,
      repositoryChoice: NO_REPOSITORY,
      confirmedRepositoryLabel: RUN_REQUEST_MESSAGES.noRepository,
    }),
  });
  expect(noneConfirmation).toContain(
    `<dt>${RUN_REQUEST_MESSAGES.repositoryLabel}</dt><dd dir="auto">${RUN_REQUEST_MESSAGES.noRepository}</dd>`,
  );
  expect(noneConfirmation).toContain(
    `aria-describedby="${form}-confirm-text ${form}-confirm-summary ${form}-note message-body-${OWN_MESSAGE}"`,
  );
  expect(noneConfirmation).not.toContain(
    escaped(RUN_REQUEST_MESSAGES.repositoryFiles),
  );
  expect(noneConfirmation).not.toContain(`id="${form}-confirm-files"`);
});

test("repositories that cannot be read say so in place of the hint, and Continue stays enabled for a run without a repository (#362)", () => {
  const form = `run-form-${OWN_MESSAGE}`;
  for (const repositories of [
    {
      ...RUN_REPOSITORIES,
      status: "unavailable",
      problem: "unavailable",
      repositories: [],
    } as ProjectRepositoriesView,
    "unavailable" as const,
  ]) {
    const html = render({ run: { ...runProps(OPEN), repositories } });
    expect(html).toContain(
      `<option value="${NO_REPOSITORY}" selected="">${RUN_REQUEST_MESSAGES.noRepository}</option></select>`,
    );
    expect(html).toContain(
      `<p class="run-hint" id="${form}-repository-hint">${escaped(RUN_REQUEST_MESSAGES.repositoriesUnavailable)}</p>`,
    );
    expect(html).not.toContain(escaped(RUN_REQUEST_MESSAGES.repositoryHint));
    expect(html).not.toContain(RUN_REQUEST_MESSAGES.repositoriesPending);
    expect(html).toContain(
      `<button type="submit">${RUN_REQUEST_MESSAGES.continue}</button>`,
    );
  }
});

test("a linked repository whose folder is not in this device's list stays in the form, and the form and the confirmation are described by the sentence that says how to use it", () => {
  const form = `run-form-${OWN_MESSAGE}`;
  const repositories: ProjectRepositoriesView = {
    ...RUN_REPOSITORIES,
    repositories: RUN_REPOSITORIES.repositories.map((repository) => ({
      ...repository,
      mountId: null,
    })),
  };
  const open = render({ run: { ...runProps(OPEN), repositories } });
  expect(open).toContain(
    `<select id="${form}-repository" aria-describedby="${form}-repository-hint ${form}-repository-not-mounted"><option value="${NO_REPOSITORY}" selected="">${RUN_REQUEST_MESSAGES.noRepository}</option><option value="${RUN_REPOSITORY}">web</option></select>`,
  );
  expect(open).toContain(
    `<p class="run-hint" id="${form}-repository-not-mounted">${escaped(RUN_REQUEST_MESSAGES.repositoriesNotMounted)}</p>`,
  );
  const chosen = render({
    run: {
      ...runProps({ ...OPEN, repositoryChoice: RUN_REPOSITORY }),
      repositories,
    },
  });
  expect(chosen).toContain(
    `aria-describedby="${form}-repository-hint ${form}-repository-not-mounted ${form}-repository-files"`,
  );
  expect(chosen).toContain(
    `<p class="run-hint" id="${form}-repository-not-mounted">${escaped(RUN_REQUEST_MESSAGES.repositoryNotMounted)}</p>`,
  );
  const confirmation = render({
    run: { ...runProps(CONFIRMING), repositories },
  });
  expect(confirmation).toContain(
    `aria-describedby="${form}-confirm-text ${form}-confirm-summary ${form}-confirm-not-mounted ${form}-confirm-files ${form}-note message-body-${OWN_MESSAGE}"`,
  );
  expect(confirmation).toContain(
    `<dd dir="auto">web</dd></dl><p class="run-hint" id="${form}-confirm-not-mounted">${escaped(RUN_REQUEST_MESSAGES.repositoryNotMounted)}</p>`,
  );
});

test("choosing a repository passes its value to the controller (#362)", () => {
  const { calls, actions } = runRecorder();
  const select = elements({ run: runProps(OPEN, actions) }).find(
    (element) =>
      element.type === "select" &&
      (element.props as { id?: string }).id ===
        `run-form-${OWN_MESSAGE}-repository`,
  );
  select?.props.onChange?.({ target: { value: NO_REPOSITORY } });
  select?.props.onChange?.({ target: { value: RUN_REPOSITORY } });
  expect(calls).toEqual([
    `chooseRepository ${NO_REPOSITORY}`,
    `chooseRepository ${RUN_REPOSITORY}`,
  ]);
});

test("while the repositories are not known, the form says so, and Continue is disabled (#362)", () => {
  const html = render({
    run: { ...runProps(OPEN), repositories: undefined },
  });
  expect(html).toContain(
    `<p class="run-problem">${escaped(RUN_REQUEST_MESSAGES.repositoriesPending)}</p>`,
  );
  expect(html).toContain(
    `<button type="submit" disabled="">${RUN_REQUEST_MESSAGES.continue}</button>`,
  );
});

test("without a runnable agent or a connection the form says why, and Continue is disabled", () => {
  const html = render({
    run: {
      ...runProps(OPEN),
      connections: { ...RUN_CONNECTIONS, connections: [] },
    },
  });
  expect(html).toContain(
    `<p class="run-problem">${RUN_REQUEST_MESSAGES.noConnections}</p>`,
  );
  expect(html).not.toContain("<select");
  expect(html).toContain(
    `<button type="submit" disabled="">${RUN_REQUEST_MESSAGES.continue}</button>`,
  );
});

test("the confirmation names the agent and the connection, with Cancel first, and its buttons act on the shown form", () => {
  const { calls, actions } = runRecorder();
  const html = render({ run: runProps(CONFIRMING, actions) });
  const form = `run-form-${OWN_MESSAGE}`;
  expect(html).toContain(
    `<div class="run-form run-confirmation" id="${form}" role="group" aria-labelledby="${form}-title" aria-describedby="${form}-confirm-text ${form}-confirm-summary ${form}-confirm-files ${form}-note message-body-${OWN_MESSAGE}">`,
  );
  expect(html).toContain(`<dd dir="auto">Builder</dd>`);
  expect(html).toContain(`<dd dir="auto">Work laptop (Claude)</dd>`);
  expect(html).toContain(
    `<dt>${RUN_REQUEST_MESSAGES.repositoryLabel}</dt><dd dir="auto">web</dd></dl><p class="run-hint" id="${form}-confirm-files">${escaped(RUN_REQUEST_MESSAGES.repositoryFiles)}</p>`,
  );
  expect(html.indexOf(`>${RUN_REQUEST_MESSAGES.cancel}</button>`)).toBeLessThan(
    html.indexOf(`>${RUN_REQUEST_MESSAGES.confirm}</button>`),
  );
  const buttons = elements({ run: runProps(CONFIRMING, actions) }).filter(
    (element) =>
      element.type === "button" &&
      (
        [RUN_REQUEST_MESSAGES.cancel, RUN_REQUEST_MESSAGES.confirm] as string[]
      ).includes(textOf(element.props.children)),
  );
  for (const button of buttons) {
    button.props.onClick?.();
  }
  // Each gets the shown form, so Cancel decides by the shown step.
  expect(calls).toEqual(["cancel confirm", `confirm ${RUN_AGENT}`]);
});

test("the form never takes the focus on its own: its first control gets the hook's reference, and its box reports the focus in it", () => {
  const box = {
    isConnected: true,
    ownerDocument: { hasFocus: () => true },
  };
  const noConnection = { ...RUN_CONNECTIONS, connections: [] };
  const cases: [string, RunRequestState, ProviderConnectionListView, string][] =
    [
      ["select", OPEN, RUN_CONNECTIONS, ""],
      ["button", OPEN, noConnection, RUN_REQUEST_MESSAGES.cancel],
      ["button", CONFIRMING, RUN_CONNECTIONS, RUN_REQUEST_MESSAGES.cancel],
    ];
  for (const [type, state, connections, text] of cases) {
    const first = () => undefined;
    const noted: unknown[] = [];
    const run: ChatRunProps = {
      ...runProps(state),
      connections,
      focus: {
        trigger: null,
        notice: null,
        first,
        noted: (element) => noted.push(element),
      },
    };
    expect(render({ run })).not.toMatch(/\sautofocus/i);
    const all = elements({ run });
    const controls = all.filter(
      (element) => (element.props as { ref?: unknown }).ref === first,
    );
    expect(controls.map((control) => control.type)).toEqual([type]);
    if (type === "button") {
      expect(textOf(controls)).toBe(text);
    } else {
      expect((controls[0]?.props as { id?: string }).id).toBe(
        `run-form-${OWN_MESSAGE}-agent`,
      );
    }
    const form = all.find((element) =>
      element.props.className?.startsWith("run-form"),
    )?.props as {
      onFocus?: (event: unknown) => void;
      onBlur?: (event: unknown) => void;
    };
    form.onFocus?.({ currentTarget: box });
    form.onBlur?.({ currentTarget: box });
    expect(noted).toEqual([box, undefined]);
  }
});

// The hook's wiring, which needs a DOM to run.

const CHAT_SOURCES = import.meta.glob<string>("./ChatScreen.tsx", {
  query: "?raw",
  import: "default",
  eager: true,
});

test("the hook moves the focus to the form with the person's own step and hands on an answer's sentence, and follows the form after every render", () => {
  const code = (CHAT_SOURCES["./ChatScreen.tsx"] ?? "")
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\s+/g, " ");
  for (const part of [
    'useEffect(() => { if (state.focus === "form") { formFocus.move(); } else if',
    'else if (state.focus === "notice") { formFocus.answered(notice.current, document.activeElement, document.body); }',
    "useEffect(() => { formFocus.changed(document.activeElement, document.body); });",
    // A form that left the page forgets the focus once it is in another place.
    'document.addEventListener("focusin", focusMoved);',
    "first: formFocus.first, noted: formFocus.noted,",
  ]) {
    expect(code).toContain(part);
  }
});

test("while a request waits, its buttons are disabled and say so", () => {
  const html = render({ run: runProps({ ...CONFIRMING, sending: true }) });
  expect(html).toContain(
    `<p class="run-sending">${RUN_REQUEST_MESSAGES.sending}</p>`,
  );
  expect(html).toContain(
    `<button type="button" class="button-primary" disabled="">${RUN_REQUEST_MESSAGES.confirm}</button>`,
  );
  expect(html).toContain(
    `aria-expanded="true" aria-controls="run-form-${OWN_MESSAGE}" disabled="">`,
  );
});

test("Run with agent opens its message's form, and on an open form closes it; the answer shows in the status paragraph", () => {
  const { calls, actions } = runRecorder();
  const open = (state: RunRequestState) =>
    elements({ run: runProps(state, actions) })
      .find(
        (element) => element.props.className === "button-quiet message-action",
      )
      ?.props.onClick?.();
  open(IDLE_RUN_REQUEST);
  open(OPEN);
  // On a confirmation too, it closes the form rather than step back.
  open(CONFIRMING);
  expect(calls).toEqual([`open ${OWN_MESSAGE}`, "close", "close"]);
  const html = render({
    run: runProps({
      ...IDLE_RUN_REQUEST,
      notice: RUN_REQUEST_MESSAGES.requested,
    }),
  });
  expect(html).toContain(
    `<p class="run-request-status" role="status" tabindex="-1">${escaped(RUN_REQUEST_MESSAGES.requested)}</p>`,
  );
});

test("with the run request, every id is unique and every reference points to one", () => {
  for (const html of [
    render({ run: runProps() }),
    render({ run: runProps(OPEN) }),
    render({ run: runProps(CONFIRMING) }),
  ]) {
    const ids = attributeValues(html, "id");
    expect(new Set(ids).size).toBe(ids.length);
    for (const reference of [
      ...attributeValues(html, "aria-labelledby"),
      ...attributeValues(html, "aria-describedby"),
      ...attributeValues(html, "aria-controls"),
      ...attributeValues(html, "for"),
    ].flatMap((value) => value.split(" "))) {
      expect(ids).toContain(reference);
    }
  }
});
