import { expect, test } from "vitest";
import type { ChatBridge } from "../shared/desktop-bridge.ts";
import {
  CHAT_LIMITS,
  CHAT_LOAD_OLDER_RESULTS,
  CHAT_NOT_SENT_REASONS,
  CHAT_PROBLEMS,
  CHAT_SEND_REFUSALS,
  ChatSendTextSchema,
  type ChatLoadOlderResultView,
  type ChatSendResultView,
  type ChatView,
} from "../shared/ipc-contract.ts";
import {
  CHAT_MESSAGES,
  CHAT_PROBLEM_MESSAGES,
  composerKeyAction,
  createChatDrafts,
  createChatScreen,
  describeChatScreen,
  describeMoreMessages,
  describeMorePending,
  describeOlder,
  EMPTY_COMPOSER,
  dayBefore,
  formatChatTime,
  initialChatScreenView,
  isOverSendLimit,
  LOAD_OLDER_MESSAGES,
  NOT_SENT_REASON_MESSAGES,
  OLDER_PROBLEM_MESSAGES,
  pendingRow,
  SEND_REFUSAL_MESSAGES,
  SEND_TEXT_LIMIT,
  type ChatComposer,
  type ChatLists,
  type ChatScreenView,
} from "./chat-view.ts";

const WORKSPACE = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3";
const PROJECT = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192b1";
const OTHER_PROJECT = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192b2";
const EVENT_A = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192e1";
const EVENT_B = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192e2";

const MESSAGE = Object.freeze({
  id: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192d1",
  seq: 1,
  authorKind: "member",
  authorName: "Ada",
  writtenByMe: true,
  body: "Hello",
  createdAt: "2026-11-06T08:00:00.000Z",
} as const);

const READY: ChatView = {
  revision: 5,
  status: "ready",
  workspaceId: WORKSPACE,
  projectId: PROJECT,
  messages: [MESSAGE],
  moreMessages: 0,
  older: "none",
  pending: [],
  morePending: 0,
  mayBeStoredCount: 0,
};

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

test("before the first state, the view waits with the bridge and is unavailable without it", () => {
  expect(initialChatScreenView(true)).toEqual({ kind: "pending" });
  expect(initialChatScreenView(false)).toEqual({ kind: "unavailable" });
});

test("each state without anything to list has its own text, and only the shown project open in the main process takes a message", () => {
  const cases: [ChatScreenView, string, string, boolean][] = [
    [{ kind: "unavailable" }, PROJECT, CHAT_MESSAGES.unavailable, false],
    [{ kind: "pending" }, PROJECT, CHAT_MESSAGES.pending, false],
    // No project open in the main process, or no signed-in device.
    [
      known({
        status: "no_project",
        workspaceId: null,
        projectId: null,
        ...EMPTY,
      }),
      PROJECT,
      CHAT_MESSAGES.noProject,
      false,
    ],
    // Another project's chat is never shown, and nothing is sent to it.
    [known(), OTHER_PROJECT, CHAT_MESSAGES.loading, false],
    [
      known({ status: "loading", ...EMPTY }),
      PROJECT,
      CHAT_MESSAGES.loading,
      true,
    ],
    [
      known({ status: "unavailable", problem: "failed", ...EMPTY }),
      PROJECT,
      CHAT_PROBLEM_MESSAGES.failed,
      true,
    ],
  ];

  for (const [view, projectId, status, canWrite] of cases) {
    expect(describeChatScreen(view, projectId)).toEqual({
      status,
      lists: null,
      canWrite,
    });
  }
  expect(CHAT_MESSAGES.noProject).toContain("signed in");
});

test("a ready chat lists its messages with an empty status, also when it holds none", () => {
  expect(describeChatScreen(known(), PROJECT)).toEqual({
    status: "",
    lists: {
      messages: [MESSAGE],
      moreMessages: 0,
      older: "none",
      olderProblem: undefined,
      pending: [],
      morePending: 0,
    },
    canWrite: true,
  });
  expect(describeChatScreen(known(EMPTY), PROJECT).lists).toEqual({
    messages: [],
    moreMessages: 0,
    older: "none",
    olderProblem: undefined,
    pending: [],
    morePending: 0,
  });
});

test("a loading or unavailable chat keeps what it holds, with its text", () => {
  const pending = [
    { eventId: EVENT_A, body: "Hi", status: "waiting", mayBeStored: false },
  ] as const;
  const loading = describeChatScreen(
    known({ status: "loading", ...EMPTY, pending }),
    PROJECT,
  );
  expect(loading.status).toBe(CHAT_MESSAGES.loading);
  expect(loading.lists?.pending.map((row) => row.eventId)).toEqual([EVENT_A]);

  for (const problem of CHAT_PROBLEMS) {
    const model = describeChatScreen(
      known({ status: "unavailable", problem, olderProblem: "rate_limited" }),
      PROJECT,
    );
    expect(model.status).toBe(CHAT_PROBLEM_MESSAGES[problem]);
    expect(model.lists?.messages).toEqual([MESSAGE]);
    expect(model.lists?.olderProblem).toBe(OLDER_PROBLEM_MESSAGES.rate_limited);
    expect(model.canWrite).toBe(true);
  }
});

test("a waiting message can be discarded, one that is not sent tried again too, and one being sent neither", () => {
  expect(
    pendingRow({
      eventId: EVENT_A,
      body: "a",
      status: "waiting",
      mayBeStored: false,
    }),
  ).toEqual({
    eventId: EVENT_A,
    body: "a",
    status: "waiting",
    statusLabel: "Waiting for the connection",
    reason: undefined,
    canRetry: false,
    canDiscard: true,
  });
  expect(
    pendingRow({
      eventId: EVENT_A,
      body: "a",
      status: "sending",
      mayBeStored: true,
    }),
  ).toMatchObject({
    statusLabel: "Sending…",
    reason: undefined,
    canRetry: false,
    canDiscard: false,
  });
  for (const reason of CHAT_NOT_SENT_REASONS) {
    expect(
      pendingRow({
        eventId: EVENT_B,
        body: "b",
        status: "not_sent",
        reason,
        mayBeStored: false,
      }),
    ).toMatchObject({
      statusLabel: "Not sent",
      reason: NOT_SENT_REASON_MESSAGES[reason],
      canRetry: true,
      canDiscard: true,
    });
  }
});

test("a message that may have been sent says so while it waits and once its retries ran out, with the same buttons", () => {
  expect(
    pendingRow({
      eventId: EVENT_A,
      body: "a",
      status: "waiting",
      mayBeStored: true,
    }),
  ).toMatchObject({
    status: "waiting",
    statusLabel: "Waiting for the connection, may have been sent already",
    reason: undefined,
    canRetry: false,
    canDiscard: true,
  });
  expect(
    pendingRow({
      eventId: EVENT_B,
      body: "b",
      status: "not_sent",
      reason: "rate_limited",
      mayBeStored: true,
    }),
  ).toMatchObject({
    status: "not_sent",
    statusLabel: "May have been sent already",
    reason: NOT_SENT_REASON_MESSAGES.rate_limited,
    canRetry: true,
    canDiscard: true,
  });
});

test("while the device is connected, a waiting message does not say that it waits for the connection, and says that it is sent again only when it was sent before", () => {
  // It waits after the server asked to wait, or behind a message that does.
  const pending = [
    { eventId: EVENT_A, body: "a", status: "waiting", mayBeStored: false },
    { eventId: EVENT_B, body: "b", status: "waiting", mayBeStored: true },
  ] as const;
  const labels = (connected: boolean) =>
    describeChatScreen(
      known({ pending, mayBeStoredCount: 1 }),
      PROJECT,
      connected,
    ).lists?.pending.map((row) => row.statusLabel);

  expect(labels(true)).toEqual([
    "Waiting to be sent",
    "Waiting to be sent again, may have been sent already",
  ]);
  expect(labels(false)).toEqual([
    "Waiting for the connection",
    "Waiting for the connection, may have been sent already",
  ]);
});

test("the connection changes nothing about a message that is being sent or was not sent", () => {
  for (const pending of [
    { eventId: EVENT_A, body: "a", status: "sending", mayBeStored: true },
    ...[true, false].map(
      (mayBeStored) =>
        ({
          eventId: EVENT_B,
          body: "b",
          status: "not_sent",
          reason: "rate_limited",
          mayBeStored,
        }) as const,
    ),
  ] as const) {
    expect(pendingRow(pending, true)).toEqual(pendingRow(pending, false));
  }
});

test("every closed list of the contract has its text", () => {
  expect(Object.keys(CHAT_PROBLEM_MESSAGES).sort()).toEqual(
    [...CHAT_PROBLEMS].sort(),
  );
  expect(Object.keys(OLDER_PROBLEM_MESSAGES).sort()).toEqual(
    [...CHAT_PROBLEMS].sort(),
  );
  expect(Object.keys(SEND_REFUSAL_MESSAGES).sort()).toEqual(
    [...CHAT_SEND_REFUSALS].sort(),
  );
  expect(Object.keys(NOT_SENT_REASON_MESSAGES).sort()).toEqual(
    [...CHAT_NOT_SENT_REASONS].sort(),
  );
  expect(Object.keys(LOAD_OLDER_MESSAGES).sort()).toEqual(
    [...CHAT_LOAD_OLDER_RESULTS].sort(),
  );
  // The limit in the text is the contract's.
  expect(SEND_REFUSAL_MESSAGES.too_long).toContain(
    `${CHAT_LIMITS.body.toLocaleString("en-US")} characters`,
  );
});

function lists(overrides: Partial<ChatLists> = {}): ChatLists {
  return {
    messages: [MESSAGE],
    moreMessages: 0,
    older: "none",
    olderProblem: undefined,
    pending: [],
    morePending: 0,
    ...overrides,
  };
}

test("the note about older messages follows the older state and counts every message above the first shown one", () => {
  expect(describeOlder(lists())).toBe(CHAT_MESSAGES.startOfChat);
  expect(describeOlder(lists({ messages: [] }))).toBeUndefined();
  expect(describeOlder(lists({ older: "available" }))).toBeUndefined();
  expect(describeOlder(lists({ older: "loading" }))).toBeUndefined();
  // The view leaves out 9 held messages, and the server holds 450 more.
  const from = (seq: number) => ({ messages: [{ ...MESSAGE, seq }] });
  const left = { older: "not_shown", moreMessages: 9 } as const;
  expect(describeOlder(lists({ ...left, ...from(460) }))).toBe(
    "459 older messages are not shown.",
  );
  // A full view that leaves out none of the held messages.
  expect(describeOlder(lists({ older: "not_shown", ...from(1_101) }))).toBe(
    describeMoreMessages(1_100),
  );
  // New messages can fill the view while an older page is on its way.
  expect(describeOlder(lists({ ...left, older: "loading", ...from(2) }))).toBe(
    "1 older message is not shown.",
  );
  // Without a shown message, only the held ones are known.
  expect(describeOlder(lists({ ...left, messages: [] }))).toBe(
    "9 older messages are not shown.",
  );
  expect(describeOlder(lists({ older: "not_shown", messages: [] }))).toBe(
    CHAT_MESSAGES.olderNotShown,
  );
  expect(describeMoreMessages(1)).toBe("1 older message is not shown.");
  expect(describeMoreMessages(1_100, new Intl.NumberFormat("en-US"))).toBe(
    "1,100 older messages are not shown.",
  );
  expect(describeMoreMessages(1_100, new Intl.NumberFormat("de-DE"))).toBe(
    "1.100 older messages are not shown.",
  );
  expect(describeMorePending(1)).toBe("1 more waiting message is not shown.");
  expect(describeMorePending(2)).toBe("2 more waiting messages are not shown.");
});

test("a time is shown in the given format, and a value that is not a date stays as it is", () => {
  const format = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  });
  expect(formatChatTime(MESSAGE.createdAt, format)).toBe(
    format.format(new Date(MESSAGE.createdAt)),
  );
  expect(formatChatTime("not a date", format)).toBe("not a date");
});

test("a day stands above its first message, in the time zone of the format, and never for a value that is not a date", () => {
  const at = (createdAt: string) => ({ createdAt });
  const utc = new Intl.DateTimeFormat("en-US", {
    dateStyle: "full",
    timeZone: "UTC",
  });
  const tokyo = new Intl.DateTimeFormat("en-US", {
    dateStyle: "full",
    timeZone: "Asia/Tokyo",
  });
  const evening = at("2026-11-06T14:30:00.000Z");
  const night = at("2026-11-06T23:59:59.999Z");
  const nextDay = at("2026-11-07T00:00:00.000Z");
  const broken = at("not a date");

  expect(dayBefore(evening, undefined, utc)).toBe("Friday, November 6, 2026");
  expect(dayBefore(night, evening, utc)).toBeUndefined();
  expect(dayBefore(nextDay, night, utc)).toBe("Saturday, November 7, 2026");
  // The same two messages: another day here, and one day there.
  expect(dayBefore(night, evening, tokyo)).toBe("Saturday, November 7, 2026");
  expect(dayBefore(nextDay, night, tokyo)).toBeUndefined();
  // The day comes again after a message without one.
  expect(dayBefore(broken, evening, utc)).toBeUndefined();
  expect(dayBefore(broken, undefined, utc)).toBeUndefined();
  expect(dayBefore(night, broken, utc)).toBe("Friday, November 6, 2026");
});

test("Enter sends; Shift+Enter, Enter during a composition, and other keys do not", () => {
  const key = (key: string, shiftKey = false, isComposing = false) =>
    composerKeyAction({ key, shiftKey, isComposing });

  expect(key("Enter")).toBe("send");
  expect(key("Enter", true)).toBe("none");
  expect(key("Enter", false, true)).toBe("none");
  expect(key("a")).toBe("none");
  expect(key("Tab")).toBe("none");
});

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: Error) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: Error) => void = () => undefined;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

/**
 * A chat bridge that the test drives, and the screen controller of a project
 * on it, with drafts that a test can share between screens.
 */
function harness(projectId = PROJECT, drafts = createChatDrafts()) {
  const fake = {
    listener: undefined as ((state: ChatView) => void) | undefined,
    onError: undefined as (() => void) | undefined,
    ended: 0,
    sends: [] as { text: string; answer: Deferred<ChatSendResultView> }[],
    retries: [] as string[],
    discards: [] as string[],
    olderAsks: [] as Deferred<ChatLoadOlderResultView>[],
    failActions: false,
  };
  const bridge = {
    subscribeState: (
      listener: (state: ChatView) => void,
      onError?: () => void,
    ) => {
      fake.listener = listener;
      fake.onError = onError;
      return () => {
        fake.ended += 1;
      };
    },
    send: (text: string) => {
      const answer = deferred<ChatSendResultView>();
      fake.sends.push({ text, answer });
      return answer.promise;
    },
    retry: (eventId: string) => {
      fake.retries.push(eventId);
      return fake.failActions
        ? Promise.reject(new Error("refused"))
        : Promise.resolve(true);
    },
    discard: (eventId: string) => {
      fake.discards.push(eventId);
      return fake.failActions
        ? Promise.reject(new Error("refused"))
        : Promise.resolve(false);
    },
    loadOlder: () => {
      const answer = deferred<ChatLoadOlderResultView>();
      fake.olderAsks.push(answer);
      return answer.promise;
    },
  } satisfies Pick<
    ChatBridge,
    "subscribeState" | "send" | "retry" | "discard" | "loadOlder"
  >;
  const screen = {
    views: [] as ChatScreenView[],
    composers: [] as ChatComposer[],
    notices: [] as (string | undefined)[],
  };
  const controller = createChatScreen(
    bridge,
    projectId,
    drafts,
    (view) => screen.views.push(view),
    (notice) => screen.notices.push(notice),
  );
  drafts.subscribe(() => screen.composers.push(drafts.composer(projectId)));
  return { fake, screen, controller };
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

test("every state becomes the view, a refused subscription makes it unavailable, and the function from start ends the subscription", () => {
  const { fake, screen, controller } = harness();
  const stop = controller.start();

  fake.listener?.(READY);
  fake.onError?.();
  expect(screen.views).toEqual([
    { kind: "known", state: READY },
    { kind: "unavailable" },
  ]);
  expect(fake.ended).toBe(0);
  stop();
  expect(fake.ended).toBe(1);
});

test("a send passes the text on as it is, keeps it unchangeable until the answer, and clears it only when accepted", async () => {
  const { fake, screen, controller } = harness();
  controller.start();
  const text = "  First line\r\nSecond line  ";

  controller.textChanged(text);
  controller.send();
  expect(fake.sends.map((call) => call.text)).toEqual([text]);
  expect(screen.composers.at(-1)).toEqual({
    text,
    sending: true,
    notice: undefined,
  });

  // While the answer waits, the text stays and no second send goes out.
  controller.textChanged("changed");
  controller.send();
  expect(fake.sends).toHaveLength(1);
  expect(screen.composers.at(-1)?.text).toBe(text);

  fake.sends[0]?.answer.resolve({ outcome: "accepted", eventId: EVENT_A });
  await settle();
  expect(screen.composers.at(-1)).toBe(EMPTY_COMPOSER);
});

test("a refused send keeps the text and shows the refusal's fixed text until the text changes", async () => {
  for (const reason of CHAT_SEND_REFUSALS) {
    const { fake, screen, controller } = harness();
    controller.start();

    controller.textChanged("Hello");
    controller.send();
    fake.sends[0]?.answer.resolve({ outcome: "refused", reason });
    await settle();
    expect(screen.composers.at(-1)).toEqual({
      text: "Hello",
      sending: false,
      notice: SEND_REFUSAL_MESSAGES[reason],
    });

    controller.textChanged("Hello!");
    expect(screen.composers.at(-1)).toEqual({
      text: "Hello!",
      sending: false,
      notice: undefined,
    });
  }
});

test("a failed send keeps the text", async () => {
  const { fake, screen, controller } = harness();
  controller.start();

  controller.textChanged("Hello");
  controller.send();
  fake.sends[0]?.answer.reject(new Error("The main process did not answer."));
  await settle();
  expect(screen.composers.at(-1)).toEqual({
    text: "Hello",
    sending: false,
    notice: CHAT_MESSAGES.sendFailed,
  });
});

test("a project's text outlives its screen: the next screen of the project starts with it, and another project's does not", () => {
  const drafts = createChatDrafts();
  const first = harness(PROJECT, drafts);
  const stop = first.controller.start();
  first.controller.textChanged("A long message");
  stop();

  const other = harness(OTHER_PROJECT, drafts);
  const stopOther = other.controller.start();
  expect(drafts.composer(OTHER_PROJECT)).toBe(EMPTY_COMPOSER);
  other.controller.textChanged("For the other project");
  stopOther();

  const again = harness(PROJECT, drafts);
  again.controller.start();
  expect(drafts.composer(PROJECT)).toEqual({
    text: "A long message",
    sending: false,
    notice: undefined,
  });
  again.controller.send();
  expect(again.fake.sends.map((call) => call.text)).toEqual(["A long message"]);
  expect(drafts.composer(OTHER_PROJECT).text).toBe("For the other project");
});

test("an answer that comes after the person left the chat changes the composer of the project that the message was for: an accepted message leaves it, and a refused or failed one is back with its sentence", async () => {
  const answers: readonly [
    (answer: Deferred<ChatSendResultView>) => void,
    ChatComposer,
  ][] = [
    [
      (answer) => answer.resolve({ outcome: "accepted", eventId: EVENT_A }),
      EMPTY_COMPOSER,
    ],
    [
      (answer) =>
        answer.resolve({ outcome: "refused", reason: "too_many_pending" }),
      {
        text: "Hello",
        sending: false,
        notice: SEND_REFUSAL_MESSAGES.too_many_pending,
      },
    ],
    [
      (answer) => answer.reject(new Error("The main process did not answer.")),
      { text: "Hello", sending: false, notice: CHAT_MESSAGES.sendFailed },
    ],
  ];
  for (const [answer, expected] of answers) {
    const drafts = createChatDrafts();
    const left = harness(PROJECT, drafts);
    const stop = left.controller.start();
    left.controller.textChanged("Hello");
    left.controller.send();
    stop();

    const other = harness(OTHER_PROJECT, drafts);
    other.controller.start();
    other.controller.textChanged("Typed meanwhile");
    const [sent] = left.fake.sends;
    if (sent === undefined) {
      throw new Error("The message was not sent.");
    }
    answer(sent.answer);
    await settle();
    expect(drafts.composer(PROJECT)).toEqual(expected);
    expect(drafts.composer(OTHER_PROJECT).text).toBe("Typed meanwhile");
  }
});

test("a person who comes back before the answer finds the text unchangeable, sends nothing twice, and gets the answer there", async () => {
  const drafts = createChatDrafts();
  const left = harness(PROJECT, drafts);
  const stop = left.controller.start();
  left.controller.textChanged("Hello");
  left.controller.send();
  stop();

  const back = harness(PROJECT, drafts);
  back.controller.start();
  back.controller.textChanged("Another text");
  back.controller.send();
  expect(back.fake.sends).toEqual([]);
  expect(drafts.composer(PROJECT)).toEqual({
    text: "Hello",
    sending: true,
    notice: undefined,
  });

  left.fake.sends[0]?.answer.resolve({ outcome: "refused", reason: "blank" });
  await settle();
  expect(back.screen.composers.at(-1)).toEqual({
    text: "Hello",
    sending: false,
    notice: SEND_REFUSAL_MESSAGES.blank,
  });
});

test("messages of two projects that wait for their answers at once each keep their own answer", async () => {
  const drafts = createChatDrafts();
  const first = harness(PROJECT, drafts);
  const stop = first.controller.start();
  first.controller.textChanged("First");
  first.controller.send();
  stop();
  const second = harness(OTHER_PROJECT, drafts);
  second.controller.start();
  second.controller.textChanged("Second");
  second.controller.send();

  second.fake.sends[0]?.answer.resolve({
    outcome: "accepted",
    eventId: EVENT_B,
  });
  await settle();
  expect(drafts.composer(OTHER_PROJECT)).toBe(EMPTY_COMPOSER);
  expect(drafts.composer(PROJECT).sending).toBe(true);

  first.fake.sends[0]?.answer.resolve({
    outcome: "refused",
    reason: "too_many_pending",
  });
  await settle();
  expect(drafts.composer(PROJECT).text).toBe("First");
  expect(drafts.composer(OTHER_PROJECT)).toBe(EMPTY_COMPOSER);
});

test("the end of the account's session forgets the texts of every project, and an answer that comes later brings none back and overwrites nothing", async () => {
  const drafts = createChatDrafts();
  const { fake, screen, controller } = harness(PROJECT, drafts);
  controller.start();
  harness(OTHER_PROJECT, drafts).controller.textChanged("Another draft");
  controller.textChanged("Hello");
  controller.send();

  drafts.sessionEnded();
  expect(screen.composers.at(-1)).toBe(EMPTY_COMPOSER);
  expect(drafts.composer(OTHER_PROJECT)).toBe(EMPTY_COMPOSER);

  // Another account can see the same project, with the same ID.
  controller.textChanged("The next account's text");
  fake.sends[0]?.answer.resolve({ outcome: "refused", reason: "no_project" });
  await settle();
  expect(drafts.composer(PROJECT)).toEqual({
    text: "The next account's text",
    sending: false,
    notice: undefined,
  });
});

test("a listener of the drafts hears every change until it ends its subscription", () => {
  const drafts = createChatDrafts();
  let heard = 0;
  const stop = drafts.subscribe(() => {
    heard += 1;
  });
  harness(PROJECT, drafts).controller.textChanged("Hello");
  drafts.sessionEnded();
  expect(heard).toBe(2);
  stop();
  harness(PROJECT, drafts).controller.textChanged("Hello");
  expect(heard).toBe(2);
});

test("retry and discard pass the event ID on, and a refused call is swallowed", async () => {
  const { fake, screen, controller } = harness();
  controller.start();

  controller.retry(EVENT_A);
  controller.discard(EVENT_B);
  fake.failActions = true;
  controller.retry(EVENT_B);
  controller.discard(EVENT_A);
  await settle();

  expect(fake.retries).toEqual([EVENT_A, EVENT_B]);
  expect(fake.discards).toEqual([EVENT_B, EVENT_A]);
  expect(screen.composers).toEqual([]);
  expect(screen.notices).toEqual([]);
});

test("loading older messages asks one at a time and shows the text of its answer until a newer state", async () => {
  const { fake, screen, controller } = harness();
  controller.start();
  fake.listener?.(READY);

  controller.loadOlder();
  controller.loadOlder();
  expect(fake.olderAsks).toHaveLength(1);
  fake.olderAsks[0]?.resolve("too_soon");
  await settle();
  expect(screen.notices).toEqual([undefined, LOAD_OLDER_MESSAGES.too_soon]);

  // The same revision again keeps it; a newer one clears it.
  fake.listener?.(READY);
  expect(screen.notices.at(-1)).toBe(LOAD_OLDER_MESSAGES.too_soon);
  fake.listener?.({ ...READY, revision: READY.revision + 1 });
  expect(screen.notices.at(-1)).toBeUndefined();

  controller.loadOlder();
  expect(fake.olderAsks).toHaveLength(2);
  fake.olderAsks[1]?.resolve("started");
  await settle();
  expect(screen.notices.at(-1)).toBeUndefined();

  controller.loadOlder();
  fake.olderAsks[2]?.reject(new Error("The main process did not answer."));
  await settle();
  expect(screen.notices.at(-1)).toBe(CHAT_MESSAGES.loadOlderFailed);
  expect(LOAD_OLDER_MESSAGES.started).toBeUndefined();
  expect(LOAD_OLDER_MESSAGES.busy).toBeUndefined();
});

test("the send limit is the contract's, counted in characters as the bridge counts them", () => {
  expect(SEND_TEXT_LIMIT).toBe(CHAT_LIMITS.sendText);
  for (const text of [
    "",
    "x".repeat(SEND_TEXT_LIMIT),
    "x".repeat(SEND_TEXT_LIMIT + 1),
    "😀".repeat(SEND_TEXT_LIMIT),
    "😀".repeat(SEND_TEXT_LIMIT + 1),
    `${"😀".repeat(SEND_TEXT_LIMIT - 1)}xy`,
  ]) {
    expect(isOverSendLimit(text)).toBe(
      !ChatSendTextSchema.safeParse(text).success,
    );
  }
});

test("a text longer than the bridge takes shows the too-long refusal without a call, and keeps the text", async () => {
  const { fake, screen, controller } = harness();
  controller.start();
  const text = "x".repeat(SEND_TEXT_LIMIT + 1);

  controller.textChanged(text);
  controller.send();
  await settle();
  expect(fake.sends).toEqual([]);
  expect(screen.composers.at(-1)).toEqual({
    text,
    sending: false,
    notice: SEND_REFUSAL_MESSAGES.too_long,
  });

  // A text at the limit goes to the main process, which decides.
  controller.textChanged("😀".repeat(SEND_TEXT_LIMIT));
  controller.send();
  expect(fake.sends).toHaveLength(1);
});
