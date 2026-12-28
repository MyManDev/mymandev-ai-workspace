// The channels of the running commands: the state that the indicator reads,
// the event that carries every start and every end, and the stop that its
// button sends. The activity is the real one (`createShellActivity`), with
// the stop of each command as a function that notes the kill, so the race
// that matters is driven through the channels themselves.
import { afterEach, expect, test, vi } from "vitest";
import { EVENT_CHANNELS, INVOKE_CHANNELS } from "../shared/ipc-channels.ts";
import {
  SHELL_ACTIVITY_LIMITS,
  ShellActivityViewSchema,
  type ShellActivityView,
} from "../shared/ipc-contract.ts";
import { APP_ENTRY_URL } from "./app-protocol.ts";
import type {
  IpcFrame,
  IpcInvokeEvent,
  IpcInvokeListener,
  StatusReceiver,
} from "./ipc.ts";
import {
  createShellActivity,
  type ShellActivity,
  type ShellActivityState,
} from "./shell-activity.ts";
import {
  registerShellActivityIpc,
  shellActivityView,
} from "./shell-activity-ipc.ts";

const DEV_URL = "http://localhost:5173/";
const AT = "2026-12-22T10:00:00.000Z";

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

function register(
  activity: Pick<ShellActivity, "state" | "onChange" | "stop">,
  appUrl: string = DEV_URL,
  reports: "recorded" | "default" = "recorded",
) {
  const handlers = new Map<string, IpcInvokeListener>();
  const errors: unknown[][] = [];
  const ipc = registerShellActivityIpc(
    { handle: (channel, listener) => handlers.set(channel, listener) },
    appUrl,
    {
      activity,
      ...(reports === "recorded"
        ? { onError: (...args: unknown[]) => errors.push(args) }
        : {}),
    },
  );
  const call = <T>(
    channel: string,
    args: readonly unknown[] = [],
    caller = receiver(appUrl),
  ): T => {
    const handler = handlers.get(channel);
    if (handler === undefined) {
      throw new Error(`No handler for ${channel}.`);
    }
    return handler(event(caller, frame(appUrl)), ...args) as T;
  };
  return { handlers, call, errors, ipc };
}

/** The real activity, with a fixed clock and a note of every kill. */
function setup() {
  const killed: string[] = [];
  const activity = createShellActivity({ now: () => new Date(AT) });
  const start = (command: string) =>
    activity.start(command, () => killed.push(command));
  return { activity, killed, start, ...register(activity) };
}

test("the shell channels are registered, and nothing else", () => {
  const { handlers } = setup();
  expect([...handlers.keys()].sort()).toEqual(
    [
      INVOKE_CHANNELS.getShellActivity,
      INVOKE_CHANNELS.subscribeShellActivity,
      INVOKE_CHANNELS.stopShellCommand,
    ].sort(),
  );
});

test("every handler refuses a foreign sender, and each refuses the arguments that are not its own", () => {
  const activity = createShellActivity({ now: () => new Date(AT) });
  const { handlers } = register(activity, APP_ENTRY_URL);
  for (const [channel, handler] of handlers) {
    for (const sender of [
      null,
      frame("https://example.invalid/"),
      frame(APP_ENTRY_URL, frame(APP_ENTRY_URL)),
    ]) {
      expect(() =>
        handler(event(receiver(APP_ENTRY_URL), sender), "1"),
      ).toThrow(
        `The call on ${channel} was refused: the sender is not the application.`,
      );
    }
  }
  const refused = `the arguments do not match the contract.`;
  for (const channel of [
    INVOKE_CHANNELS.getShellActivity,
    INVOKE_CHANNELS.subscribeShellActivity,
  ]) {
    for (const args of [["1"], [undefined], [{}], [["1"]]]) {
      expect(() =>
        (handlers.get(channel) as IpcInvokeListener)(
          event(receiver(APP_ENTRY_URL), frame(APP_ENTRY_URL)),
          ...args,
        ),
      ).toThrow(refused);
    }
  }
  // The stop takes exactly one handle: a whole number as text, and nothing
  // else. A malformed message never reaches the activity.
  for (const args of [
    [],
    [undefined],
    [null],
    [1],
    [""],
    ["0"],
    ["01"],
    ["-1"],
    ["1.5"],
    ["1 "],
    ["abc"],
    [`${"9".repeat(33)}`],
    [{ id: "1" }],
    [["1"]],
    ["1", "2"],
  ]) {
    expect(() =>
      (handlers.get(INVOKE_CHANNELS.stopShellCommand) as IpcInvokeListener)(
        event(receiver(APP_ENTRY_URL), frame(APP_ENTRY_URL)),
        ...args,
      ),
    ).toThrow(refused);
  }
});

test("the view holds a handle, the command's text, whether it was cut, and the start time only, and is cut at the limit with a count of the rest", () => {
  const view = shellActivityView(
    {
      commands: [
        {
          id: "1",
          command: "npm test",
          commandTruncated: false,
          startedAt: AT,
        },
      ],
    },
    3,
  );
  expect(view).toEqual({
    revision: 3,
    commands: [
      { id: "1", command: "npm test", commandTruncated: false, startedAt: AT },
    ],
    moreCommands: 0,
  });
  expect(Object.isFrozen(view)).toBe(true);
  expect(Object.isFrozen(view.commands)).toBe(true);
  expect(ShellActivityViewSchema.safeParse(view).success).toBe(true);

  const many = Array.from(
    { length: SHELL_ACTIVITY_LIMITS.commands + 3 },
    (_, index) => ({
      id: String(index + 1),
      command: `echo ${String(index)}`,
      commandTruncated: false,
      startedAt: AT,
    }),
  );
  const cut = shellActivityView({ commands: many }, 1);
  expect(cut.commands).toHaveLength(SHELL_ACTIVITY_LIMITS.commands);
  expect(cut.commands[0]?.id).toBe("1");
  expect(cut.moreCommands).toBe(3);
  expect(ShellActivityViewSchema.safeParse(cut).success).toBe(true);

  // A state that held more would not carry it across.
  const extra = {
    commands: [
      {
        id: "1",
        command: "npm test",
        commandTruncated: false,
        startedAt: AT,
        folder: "/home/someone/code/web",
        pid: 4242,
        output: "a secret",
      },
    ],
  } as unknown as ShellActivityState;
  const { call } = register({
    state: () => extra,
    onChange: () => () => undefined,
    stop: () => false,
  });
  const answered = call<ShellActivityView>(INVOKE_CHANNELS.getShellActivity);
  expect(Object.keys(answered.commands[0] ?? {}).sort()).toEqual([
    "command",
    "commandTruncated",
    "id",
    "startedAt",
  ]);
  const text = JSON.stringify(answered);
  expect(text).not.toContain("/home/someone");
  expect(text).not.toContain("4242");
  expect(text).not.toContain("a secret");
});

test("a command that starts is published to the frames that subscribed, and so is its end; get answers without subscribing", () => {
  const { call, start } = setup();
  const reader = receiver();
  expect(
    call<ShellActivityView>(INVOKE_CHANNELS.getShellActivity, [], reader),
  ).toEqual({ revision: 0, commands: [], moreCommands: 0 });

  const caller = receiver();
  const first = call<ShellActivityView>(
    INVOKE_CHANNELS.subscribeShellActivity,
    [],
    caller,
  );
  expect(first).toEqual({ revision: 0, commands: [], moreCommands: 0 });

  const handle = start("npm test");
  expect(caller.sent).toEqual([
    [
      EVENT_CHANNELS.shellActivityChanged,
      {
        revision: 1,
        commands: [
          {
            id: "1",
            command: "npm test",
            commandTruncated: false,
            startedAt: AT,
          },
        ],
        moreCommands: 0,
      },
    ],
  ]);

  handle.end();
  expect(caller.sent[1]).toEqual([
    EVENT_CHANNELS.shellActivityChanged,
    { revision: 2, commands: [], moreCommands: 0 },
  ]);
  // The frame that only read is never sent anything.
  expect(reader.sent).toEqual([]);
});

test("a stop kills the command of its handle, publishes the state without it, and answers true", () => {
  const { call, start, killed } = setup();
  const caller = receiver();
  call(INVOKE_CHANNELS.subscribeShellActivity, [], caller);
  const handle = start("sleep 100");
  start("npm test");

  expect(call<boolean>(INVOKE_CHANNELS.stopShellCommand, [handle.id])).toBe(
    true,
  );
  expect(killed).toEqual(["sleep 100"]);
  expect(
    call<ShellActivityView>(INVOKE_CHANNELS.getShellActivity).commands.map(
      (command) => command.command,
    ),
  ).toEqual(["npm test"]);
});

test("a stop for an unknown handle, for a command that ended, and a second stop in a row answer false and kill nothing", () => {
  const { call, start, killed } = setup();
  const stop = (id: string) =>
    call<boolean>(INVOKE_CHANNELS.stopShellCommand, [id]);

  expect(stop("4242")).toBe(false);
  const ended = start("npm run build");
  ended.end();
  expect(stop(ended.id)).toBe(false);
  expect(killed).toEqual([]);

  const running = start("npm test");
  expect(stop(running.id)).toBe(true);
  expect(stop(running.id)).toBe(false);
  expect(killed).toEqual(["npm test"]);
});

test("a stop pressed for a command that ended does not reach the command that started after it", () => {
  const { call, start, killed } = setup();
  const first = start("rm -rf build");
  first.end();
  const second = start("npm test");

  expect(call<boolean>(INVOKE_CHANNELS.stopShellCommand, [first.id])).toBe(
    false,
  );
  expect(killed).toEqual([]);
  expect(
    call<ShellActivityView>(INVOKE_CHANNELS.getShellActivity).commands,
  ).toHaveLength(1);
  expect(call<boolean>(INVOKE_CHANNELS.stopShellCommand, [second.id])).toBe(
    true,
  );
  expect(killed).toEqual(["npm test"]);
});

test("close stops listening, so a later start publishes nothing", () => {
  const { call, start, ipc } = setup();
  const caller = receiver();
  call(INVOKE_CHANNELS.subscribeShellActivity, [], caller);
  ipc.close();
  ipc.close();
  start("npm test");
  expect(caller.sent).toEqual([]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** A state that the test switches from a valid one to a malformed one. */
function switchable() {
  const listeners = new Set<() => void>();
  let state: ShellActivityState = { commands: [] };
  return {
    listeners,
    activity: {
      state: () => state,
      onChange: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      stop: () => false,
    },
    breakIt() {
      state = {
        commands: [
          {
            id: "not-a-handle",
            command: "npm test",
            commandTruncated: false,
            startedAt: AT,
          },
        ],
      };
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };
}

test("a view that the contract refuses is reported with a fixed message only and not sent, also by the default report", () => {
  const fake = switchable();
  const { call, errors } = register(fake.activity);
  const caller = receiver();
  call(INVOKE_CHANNELS.subscribeShellActivity, [], caller);
  fake.breakIt();
  expect(caller.sent).toEqual([]);
  expect(errors.map(([message]) => message)).toEqual([
    "Sending the running commands failed.",
  ]);

  const printed: unknown[][] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    printed.push(args);
  });
  const quiet = switchable();
  const registered = register(quiet.activity, DEV_URL, "default");
  registered.call(INVOKE_CHANNELS.subscribeShellActivity, [], receiver());
  quiet.breakIt();
  expect(printed.map(([message]) => message)).toEqual([
    "Sending the running commands failed.",
  ]);
});
