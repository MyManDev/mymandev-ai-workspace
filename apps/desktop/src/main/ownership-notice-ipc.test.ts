import { afterEach, expect, test, vi } from "vitest";
import { EVENT_CHANNELS, INVOKE_CHANNELS } from "../shared/ipc-channels.ts";
import {
  OWNERSHIP_NOTICE_LIMITS,
  type OwnershipNoticesView,
  OwnershipNoticesViewSchema,
} from "../shared/ipc-contract.ts";
import { APP_ENTRY_URL } from "./app-protocol.ts";
import type {
  IpcFrame,
  IpcInvokeEvent,
  IpcInvokeListener,
  StatusReceiver,
} from "./ipc.ts";
import {
  OWNERSHIP_NOTICE_PUBLISH_INTERVAL_MS,
  ownershipNoticesView,
  registerOwnershipNoticeIpc,
} from "./ownership-notice-ipc.ts";
import {
  MAX_OWNERSHIP_NOTICES,
  type OwnershipNotice,
  type OwnershipNoticeState,
} from "./workspace/ownership-notices.ts";

const DEV_URL = "http://localhost:5173/";
const AT = "2026-11-09T09:00:00.000Z";

const GAINED: OwnershipNotice = Object.freeze({
  id: 1,
  side: "new_owner",
  workspaceName: "Alpha",
  transferredAt: AT,
});
const GIVEN: OwnershipNotice = Object.freeze({
  id: 2,
  side: "former_owner",
  workspaceName: "Beta",
  transferredAt: AT,
  ownerName: "Grace",
});

function noticeState(
  notices: readonly OwnershipNotice[] = [GAINED, GIVEN],
): OwnershipNoticeState {
  return Object.freeze({ revision: 7, notices: Object.freeze([...notices]) });
}

/** The notice service, as the test sets it. */
function fakeService() {
  let state = noticeState();
  const listeners = new Set<(state: OwnershipNoticeState) => void>();
  const dismissed: (readonly number[])[] = [];
  return {
    notices: {
      state: () => state,
      onChange: (listener: (state: OwnershipNoticeState) => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      dismiss: (ids: readonly number[]) => {
        dismissed.push(ids);
        return ids.includes(GAINED.id);
      },
    },
    dismissed,
    listeners: () => listeners.size,
    change(notices: readonly OwnershipNotice[]) {
      state = noticeState(notices);
      for (const listener of [...listeners]) {
        listener(state);
      }
    },
  };
}

function frame(url: string, parent: IpcFrame | null = null): IpcFrame {
  return { url, parent, detached: false, isDestroyed: () => false };
}

function receiver(url: string = DEV_URL) {
  const sent: unknown[][] = [];
  const caller: StatusReceiver & { sent: unknown[][] } = {
    sent,
    mainFrame: frame(url),
    isDestroyed: () => false,
    send: (channel, ...args) => {
      sent.push([channel, ...args]);
    },
    once: () => undefined,
  };
  return caller;
}

function event(sender: StatusReceiver, senderFrame: IpcFrame | null) {
  return { senderFrame, sender } satisfies IpcInvokeEvent;
}

function fakeTimers() {
  const timers: { delayMs: number; callback: () => void; active: boolean }[] =
    [];
  return {
    schedule: (callback: () => void, delayMs: number) => {
      const timer = { delayMs, callback, active: true };
      timers.push(timer);
      return () => {
        timer.active = false;
      };
    },
    pending: () => timers.filter((timer) => timer.active),
    fire() {
      for (const timer of timers.filter((entry) => entry.active)) {
        timer.active = false;
        timer.callback();
      }
    },
  };
}

function register(
  fake = fakeService(),
  appUrl: string = DEV_URL,
  reports: "recorded" | "default" = "recorded",
) {
  const handlers = new Map<string, IpcInvokeListener>();
  const timers = fakeTimers();
  const errors: unknown[][] = [];
  const ipc = registerOwnershipNoticeIpc(
    { handle: (channel, listener) => handlers.set(channel, listener) },
    appUrl,
    {
      notices: fake.notices,
      scheduleTimer: timers.schedule,
      ...(reports === "recorded"
        ? { onError: (...args: unknown[]) => errors.push(args) }
        : {}),
    },
  );
  const call = <T>(
    channel: string,
    caller = receiver(appUrl),
    ...args: unknown[]
  ): T => {
    const handler = handlers.get(channel);
    if (handler === undefined) {
      throw new Error(`No handler for ${channel}.`);
    }
    return handler(event(caller, frame(appUrl)), ...args) as T;
  };
  return { handlers, call, timers, errors, ipc, fake };
}

test("the ownership notice channels are registered, and nothing else", () => {
  const { handlers } = register();
  expect([...handlers.keys()].sort()).toEqual(
    [
      INVOKE_CHANNELS.getOwnershipNotices,
      INVOKE_CHANNELS.subscribeOwnershipNotices,
      INVOKE_CHANNELS.dismissOwnershipNotices,
    ].sort(),
  );
});

test("every handler refuses a foreign sender and wrong arguments, and dismisses nothing then", () => {
  const { handlers, fake } = register(fakeService(), APP_ENTRY_URL);
  for (const [channel, handler] of handlers) {
    const dismisses = channel === INVOKE_CHANNELS.dismissOwnershipNotices;
    for (const sender of [
      null,
      frame("https://example.invalid/"),
      frame(APP_ENTRY_URL, frame(APP_ENTRY_URL)),
    ]) {
      expect(() =>
        handler(
          event(receiver(APP_ENTRY_URL), sender),
          ...(dismisses ? [[1]] : []),
        ),
      ).toThrow(
        `The call on ${channel} was refused: the sender is not the application.`,
      );
    }
    for (const args of [
      [undefined],
      [{}],
      [[]],
      [["1"]],
      [[0]],
      [[1.5]],
      [[1], 2],
      ...(dismisses ? [[]] : [[[1]]]),
    ]) {
      expect(() =>
        handler(event(receiver(APP_ENTRY_URL), frame(APP_ENTRY_URL)), ...args),
      ).toThrow(
        `The call on ${channel} was refused: the arguments do not match the contract.`,
      );
    }
  }
  expect(fake.dismissed).toEqual([]);
});

test("the view holds each notice's names, side, time and own number with the view's own revision, frozen", () => {
  const view = ownershipNoticesView(noticeState(), 3);
  expect(view).toEqual({ revision: 3, notices: [GAINED, GIVEN] });
  expect(Object.isFrozen(view)).toBe(true);
  expect(Object.isFrozen(view.notices)).toBe(true);
  expect(view.notices.every((notice) => Object.isFrozen(notice))).toBe(true);
  expect(
    ownershipNoticesView(noticeState([{ ...GIVEN, ownerName: null }]), 1)
      .notices,
  ).toEqual([{ ...GIVEN, ownerName: null }]);
});

test("a value that a notice holds beside them does not cross", () => {
  const held = { ...GIVEN, workspaceId: "hidden-1", ownerMemberId: "hidden-2" };
  const text = JSON.stringify(ownershipNoticesView(noticeState([held]), 1));
  expect(text).toContain("Grace");
  expect(text).not.toContain("hidden");
});

test("the view cuts long names by whole characters and keeps the newest notices, so that the contract takes it", () => {
  const long = "\u{1F600}".repeat(200);
  const many = Array.from(
    { length: OWNERSHIP_NOTICE_LIMITS.notices + 2 },
    (_, index) => ({
      ...GIVEN,
      id: index + 1,
      workspaceName: long,
      ownerName: long,
    }),
  );
  const view = ownershipNoticesView(noticeState(many), 1);
  expect(view.notices.map(({ id }) => id)).toEqual(
    many.slice(2).map(({ id }) => id),
  );
  expect(view.notices[0]).toMatchObject({
    workspaceName: "\u{1F600}".repeat(OWNERSHIP_NOTICE_LIMITS.workspaceName),
    ownerName: "\u{1F600}".repeat(OWNERSHIP_NOTICE_LIMITS.ownerName),
  });
  expect(OwnershipNoticesViewSchema.safeParse(view).success).toBe(true);
  expect(MAX_OWNERSHIP_NOTICES).toBe(OWNERSHIP_NOTICE_LIMITS.notices);
});

test("get answers without subscribing the caller, and changes publish once after the interval, with the latest view", () => {
  const fake = fakeService();
  const { call, timers } = register(fake);
  const reader = receiver();
  expect(
    call<OwnershipNoticesView>(INVOKE_CHANNELS.getOwnershipNotices, reader),
  ).toEqual({ revision: 0, notices: [GAINED, GIVEN] });
  const caller = receiver();
  call(INVOKE_CHANNELS.subscribeOwnershipNotices, caller);

  fake.change([GIVEN]);
  fake.change([]);
  expect(caller.sent).toEqual([]);
  expect(timers.pending().map((timer) => timer.delayMs)).toEqual([
    OWNERSHIP_NOTICE_PUBLISH_INTERVAL_MS,
  ]);
  timers.fire();
  expect(caller.sent).toEqual([
    [EVENT_CHANNELS.ownershipNoticesChanged, { revision: 2, notices: [] }],
  ]);
  expect(reader.sent).toEqual([]);
});

test("a dismissal passes on the numbers of the shown notices and answers whether one ended", () => {
  const { call, fake } = register();
  const dismiss = (ids: readonly number[]) =>
    call<boolean>(INVOKE_CHANNELS.dismissOwnershipNotices, receiver(), ids);
  expect(dismiss([1, 2])).toBe(true);
  expect(dismiss([9])).toBe(false);
  expect(fake.dismissed).toEqual([[1, 2], [9]]);
});

test("close cancels the waiting publish and stops listening", () => {
  const fake = fakeService();
  const { call, timers, ipc } = register(fake);
  const caller = receiver();
  call(INVOKE_CHANNELS.subscribeOwnershipNotices, caller);
  fake.change([]);
  ipc.close();
  ipc.close();
  timers.fire();
  expect(caller.sent).toEqual([]);
  expect(fake.listeners()).toBe(0);
});

afterEach(() => {
  vi.restoreAllMocks();
});

test("a view that the contract refuses is not sent and is reported with a fixed message only, also by the default report", () => {
  const broken = [{ ...GAINED, transferredAt: "hidden" }];
  const fake = fakeService();
  const { call, timers, errors } = register(fake);
  const caller = receiver();
  call(INVOKE_CHANNELS.subscribeOwnershipNotices, caller);
  fake.change(broken);
  timers.fire();
  expect(caller.sent).toEqual([]);
  expect(errors).toEqual([["Sending the ownership notices failed."]]);

  const printed: unknown[][] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    printed.push(args);
  });
  const quiet = fakeService();
  const registered = register(quiet, DEV_URL, "default");
  registered.call(INVOKE_CHANNELS.subscribeOwnershipNotices, receiver());
  quiet.change(broken);
  registered.timers.fire();
  expect(printed).toEqual([["Sending the ownership notices failed."]]);
});
