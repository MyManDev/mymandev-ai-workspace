import { expect, test } from "vitest";
import { INVOKE_CHANNELS } from "../shared/ipc-channels.ts";
import type { RunStopResult } from "../shared/ipc-contract.ts";
import { APP_ENTRY_URL } from "./app-protocol.ts";
import type {
  IpcFrame,
  IpcInvokeEvent,
  IpcInvokeListener,
  StatusReceiver,
} from "./ipc.ts";
import { registerRunStopIpc } from "./run-stop-ipc.ts";

// The stop channel of #35, third part: the renderer asks the main process
// to stop a run of this device, by the run's ID alone. The main process
// checks the sender and the argument first, the supervisor decides the
// rest, and the result is parsed by the contract.

const DEV_URL = "http://localhost:5173/";
const RUN_ID = "0192f0a0-7b3c-7d4e-8f50-000000005001";

function frame(url: string, parent: IpcFrame | null = null): IpcFrame {
  return { url, parent, detached: false, isDestroyed: () => false };
}

function receiver(url: string = DEV_URL): StatusReceiver {
  return {
    mainFrame: frame(url),
    isDestroyed: () => false,
    send: () => undefined,
    once: () => undefined,
  };
}

function event(senderFrame: IpcFrame | null): IpcInvokeEvent {
  return { senderFrame, sender: receiver() };
}

function register(
  answer: () => RunStopResult = () => ({ outcome: "ok" }),
  appUrl: string = DEV_URL,
) {
  const calls: string[] = [];
  const handlers = new Map<string, IpcInvokeListener>();
  registerRunStopIpc(
    { handle: (channel, listener) => handlers.set(channel, listener) },
    appUrl,
    {
      supervisor: {
        stop: (runId) => {
          calls.push(runId);
          return answer();
        },
      },
    },
  );
  const handler = handlers.get(INVOKE_CHANNELS.stopRun);
  if (handler === undefined) {
    throw new Error("No handler for the stop of a run.");
  }
  return {
    handlers,
    calls,
    call: (...args: unknown[]) => handler(event(frame(appUrl)), ...args),
    handler,
  };
}

test("the stop channel is registered, and nothing else", () => {
  const { handlers } = register();
  expect([...handlers.keys()]).toEqual([INVOKE_CHANNELS.stopRun]);
  expect(INVOKE_CHANNELS.stopRun).toBe("agents:stop-run");
});

test("the handler refuses a foreign sender, and any argument but one run ID, before the supervisor is asked", () => {
  const { handler, calls } = register(undefined, APP_ENTRY_URL);
  for (const sender of [
    null,
    frame("https://example.invalid/"),
    frame(APP_ENTRY_URL, frame(APP_ENTRY_URL)),
  ]) {
    expect(() => handler(event(sender), RUN_ID)).toThrow(
      `The call on ${INVOKE_CHANNELS.stopRun} was refused: the sender is not the application.`,
    );
  }
  for (const args of [
    [],
    [RUN_ID, RUN_ID],
    [RUN_ID, "stopped_on_host"],
    [RUN_ID, { force: true }],
    [RUN_ID.toUpperCase()],
    ["run"],
    // A UUID of another version.
    ["0192f0a0-7b3c-4d4e-8f50-000000005001"],
    [{ runId: RUN_ID }],
    [7],
    [null],
  ] as unknown[][]) {
    expect(
      () => handler(event(frame(APP_ENTRY_URL)), ...args),
      JSON.stringify(args),
    ).toThrow(
      `The call on ${INVOKE_CHANNELS.stopRun} was refused: the arguments do not match the contract.`,
    );
  }
  expect(calls).toEqual([]);
});

test("a stop reaches the supervisor once with the run ID, and its answer crosses as the contract parses it", () => {
  const { call, calls } = register();
  expect(call(RUN_ID)).toEqual({ outcome: "ok" });
  expect(calls).toEqual([RUN_ID]);
  for (const reason of [
    "unavailable",
    "not_found",
    "not_hosted_here",
    "not_active",
    "ending",
  ] as const) {
    const { call: refusedCall } = register(() => ({
      outcome: "refused",
      reason,
    }));
    expect(refusedCall(RUN_ID)).toEqual({ outcome: "refused", reason });
  }
});

test("a result outside the contract is refused, not passed on, and an ID beside it is dropped", () => {
  const { call } = register(
    () =>
      ({
        outcome: "ok",
        runId: RUN_ID,
        hostDeviceId: RUN_ID,
      }) as unknown as RunStopResult,
  );
  expect(call(RUN_ID)).toEqual({ outcome: "ok" });
  for (const result of [
    { outcome: "refused", reason: "conflict" },
    { outcome: "refused" },
    { outcome: "stopped" },
    null,
  ]) {
    const { call: outOfContract } = register(
      () => result as unknown as RunStopResult,
    );
    expect(() => outOfContract(RUN_ID), JSON.stringify(result)).toThrow();
  }
});
