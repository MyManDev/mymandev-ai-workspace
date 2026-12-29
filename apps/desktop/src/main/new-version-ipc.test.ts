import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { EVENT_CHANNELS, INVOKE_CHANNELS } from "../shared/ipc-channels.ts";
import { APP_ENTRY_URL } from "./app-protocol.ts";
import type {
  IpcFrame,
  IpcInvokeEvent,
  IpcInvokeListener,
  StatusReceiver,
} from "./ipc.ts";
import type { NewVersionNotice } from "./new-version/service.ts";
import { registerNewVersionIpc } from "./new-version-ipc.ts";

const NOTICE: NewVersionNotice = Object.freeze({
  availableVersion: "1.2.0",
  installedVersion: "1.1.0",
});

function frame(url: string, parent: IpcFrame | null = null): IpcFrame {
  return { url, parent, detached: false, isDestroyed: () => false };
}

function receiver() {
  const sent: unknown[][] = [];
  const caller: StatusReceiver & { sent: unknown[][] } = {
    sent,
    mainFrame: frame(APP_ENTRY_URL),
    isDestroyed: () => false,
    send: (channel, ...args) => {
      sent.push([channel, ...args]);
    },
    once: () => undefined,
  };
  return caller;
}

function register() {
  let notice: NewVersionNotice | null = null;
  const listeners = new Set<() => void>();
  const acted: string[] = [];
  const errors: string[] = [];
  const handlers = new Map<string, IpcInvokeListener>();
  const ipc = registerNewVersionIpc(
    { handle: (channel, listener) => handlers.set(channel, listener) },
    APP_ENTRY_URL,
    {
      newVersion: {
        notice: () => notice,
        onChange: (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        dismiss: () => {
          acted.push("dismiss");
          return true;
        },
        openPage: () => {
          acted.push("openPage");
          return Promise.resolve(false);
        },
      },
      onError: (message) => errors.push(message),
    },
  );
  const call = (
    channel: string,
    caller: StatusReceiver = receiver(),
    senderFrame: IpcFrame | null = frame(APP_ENTRY_URL),
    ...args: unknown[]
  ): unknown => {
    const handler = handlers.get(channel);
    if (handler === undefined) {
      throw new Error(`No handler for ${channel}.`);
    }
    const event: IpcInvokeEvent = { senderFrame, sender: caller };
    return handler(event, ...args);
  };
  return {
    ipc,
    handlers,
    call,
    acted,
    errors,
    listeners,
    change(next: NewVersionNotice | null) {
      notice = next;
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };
}

test("the channels of the new version are registered, and nothing else", () => {
  expect([...register().handlers.keys()].sort()).toEqual(
    [
      INVOKE_CHANNELS.subscribeNewVersion,
      INVOKE_CHANNELS.openNewVersionPage,
      INVOKE_CHANNELS.dismissNewVersion,
    ].sort(),
  );
});

test("every handler refuses a foreign sender and any argument, and does nothing then", () => {
  const { handlers, call, acted } = register();
  for (const channel of handlers.keys()) {
    for (const sender of [
      null,
      frame("https://example.invalid/"),
      frame(APP_ENTRY_URL, frame(APP_ENTRY_URL)),
    ]) {
      expect(() => call(channel, receiver(), sender)).toThrow(
        `The call on ${channel} was refused: the sender is not the application.`,
      );
    }
    for (const argument of [
      undefined,
      "https://example.invalid/",
      "1.2.0",
      {},
    ]) {
      expect(() =>
        call(channel, receiver(), frame(APP_ENTRY_URL), argument),
      ).toThrow(
        `The call on ${channel} was refused: the arguments do not match the contract.`,
      );
    }
  }
  expect(acted).toEqual([]);
});

test("a subscription answers the state and sends every later one, without an address", () => {
  const { call, change } = register();
  const caller = receiver();
  expect(call(INVOKE_CHANNELS.subscribeNewVersion, caller)).toEqual({
    revision: 0,
    notice: null,
  });
  change({ ...NOTICE, url: "https://example.invalid/" } as NewVersionNotice);
  change(null);
  expect(caller.sent).toEqual([
    [EVENT_CHANNELS.newVersionChanged, { revision: 1, notice: NOTICE }],
    [EVENT_CHANNELS.newVersionChanged, { revision: 2, notice: null }],
  ]);
  // A window that opens later sees the notice at once.
  change(NOTICE);
  expect(call(INVOKE_CHANNELS.subscribeNewVersion)).toEqual({
    revision: 3,
    notice: NOTICE,
  });
});

test("the actions reach the service and answer what it answers", async () => {
  const { call, acted } = register();
  expect(call(INVOKE_CHANNELS.dismissNewVersion)).toBe(true);
  await expect(call(INVOKE_CHANNELS.openNewVersionPage)).resolves.toBe(false);
  expect(acted).toEqual(["dismiss", "openPage"]);
});

test("a state that the contract refuses is not sent, and is reported", () => {
  const { call, change, errors } = register();
  const caller = receiver();
  call(INVOKE_CHANNELS.subscribeNewVersion, caller);
  change({ ...NOTICE, availableVersion: "latest" });
  expect(caller.sent).toEqual([]);
  expect(errors).toEqual(["Sending the notice of a new version failed."]);
});

test("close stops listening", () => {
  const { ipc, call, change, listeners } = register();
  const caller = receiver();
  call(INVOKE_CHANNELS.subscribeNewVersion, caller);
  ipc.close();
  expect(listeners.size).toBe(0);
  change(NOTICE);
  expect(caller.sent).toEqual([]);
});

test("the entry point starts the checks once the application is ready, and the service takes Electron's own values", () => {
  const source = (file: string) =>
    readFileSync(new URL(file, import.meta.url), "utf8");
  const entry = source("./index.ts");
  expect(entry.match(/\bnewVersion\.start\(\)/g)).toHaveLength(1);
  expect(entry.indexOf("newVersion.start()")).toBeGreaterThan(
    entry.indexOf(".whenReady()"),
  );
  const system = source("./new-version/system.ts");
  expect(system).toContain("isPackaged: app.isPackaged,");
  expect(system).toContain("installedVersion: app.getVersion(),");
});
