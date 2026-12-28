// The indicator's logic without a DOM: what it shows while commands run,
// what it shows while none do (nothing at all), and what pressing a stop
// sends. The bridge is a fake that notes every handle it was given and
// answers as the main process does: true for a command that ran, false for
// one that did not.
import { expect, test } from "vitest";
import type { ShellActivityView } from "../shared/ipc-contract.ts";
import {
  announceRunningCommands,
  describeMoreRunningCommands,
  describeRunningCommands,
  followRunningCommands,
  initialRunningCommandsView,
  NO_ANNOUNCEMENT,
  NO_STOPPING,
  RUNNING_COMMAND_MESSAGES,
  runningCommandsControls,
  stillStopping,
  type RunningCommandsView,
} from "./shell-activity-view.ts";

const AT = "2026-12-22T10:00:00.000Z";

function command(id: string, text = "npm test") {
  return { id, command: text, commandTruncated: false, startedAt: AT };
}

function state(
  commands: readonly ReturnType<typeof command>[],
  revision = 1,
  moreCommands = 0,
): ShellActivityView {
  return { revision, commands, moreCommands };
}

function known(
  commands: readonly ReturnType<typeof command>[],
  moreCommands = 0,
): RunningCommandsView {
  return { kind: "known", state: state(commands, 1, moreCommands) };
}

/** The shell bridge, as the main process answers it. */
function bridgeDouble(running: readonly string[] = []) {
  const left = new Set(running);
  const asked: string[] = [];
  return {
    asked,
    stopCommand: (id: string) => {
      asked.push(id);
      return Promise.resolve(left.delete(id));
    },
  };
}

test("the view starts pending with the bridge and unavailable without it", () => {
  expect(initialRunningCommandsView(true)).toEqual({ kind: "pending" });
  expect(initialRunningCommandsView(false)).toEqual({ kind: "unavailable" });
});

test("the subscription reports every state, and a refusal makes the view unavailable", () => {
  const views: RunningCommandsView[] = [];
  let deliver: ((state: ShellActivityView) => void) | undefined;
  let refuse: (() => void) | undefined;
  let ended = false;
  const end = followRunningCommands(
    {
      subscribeState: (listener, onError) => {
        deliver = listener;
        refuse = onError;
        return () => {
          ended = true;
        };
      },
    },
    (view) => views.push(view),
  );

  deliver?.(state([command("1")]));
  refuse?.();
  expect(views).toEqual([
    { kind: "known", state: state([command("1")]) },
    { kind: "unavailable" },
  ]);
  end();
  expect(ended).toBe(true);
});

test("nothing is shown without the bridge, before the first state, after a refusal, and while no command runs", () => {
  for (const view of [
    { kind: "unavailable" },
    { kind: "pending" },
    known([]),
  ] satisfies RunningCommandsView[]) {
    expect(describeRunningCommands(view, NO_STOPPING)).toBeNull();
  }
});

test("a command that runs is shown with its text, its start time, and a stop that was not pressed, and it is gone when it ends", () => {
  const list = describeRunningCommands(
    known([command("1", "npm run build"), command("2")]),
    NO_STOPPING,
  );
  expect(list).toEqual({
    rows: [
      {
        id: "1",
        command: "npm run build",
        truncated: false,
        startedAt: AT,
        stopping: false,
      },
      {
        id: "2",
        command: "npm test",
        truncated: false,
        startedAt: AT,
        stopping: false,
      },
    ],
    more: 0,
  });

  // The first command ends: only the second is left, and the last end takes
  // the whole indicator away.
  expect(
    describeRunningCommands(known([command("2")]), NO_STOPPING)?.rows.map(
      (row) => row.id,
    ),
  ).toEqual(["2"]);
  expect(describeRunningCommands(known([]), NO_STOPPING)).toBeNull();
});

test("a text the main process could not show truthfully comes as null, so the panel says so instead of guessing, and a cut text says it was cut", () => {
  const list = describeRunningCommands(
    known([
      { ...command("1"), command: "" },
      { ...command("2", "echo a"), commandTruncated: true },
    ]),
    NO_STOPPING,
  );
  expect(list?.rows[0]?.command).toBeNull();
  expect(list?.rows[1]).toEqual({
    id: "2",
    command: "echo a",
    truncated: true,
    startedAt: AT,
    stopping: false,
  });
  expect(RUNNING_COMMAND_MESSAGES.unknownCommand).toBe(
    "This command cannot be shown.",
  );
});

test("the commands that the state left out are counted in a sentence", () => {
  expect(
    describeRunningCommands(known([command("1")], 1), NO_STOPPING)?.more,
  ).toBe(1);
  expect(describeMoreRunningCommands(1)).toBe("One more command is running.");
  expect(describeMoreRunningCommands(3)).toBe("3 more commands are running.");
});

test("pressing a stop sends the handle once; a second press of the same button sends nothing", async () => {
  const bridge = bridgeDouble(["1"]);
  let stopping = NO_STOPPING;
  const first = runningCommandsControls(
    bridge,
    known([command("1"), command("2")]),
    stopping,
    (next) => {
      stopping = next;
    },
  );

  first.onStop("1");
  expect(bridge.asked).toEqual(["1"]);
  expect([...stopping]).toEqual(["1"]);
  // The row then says that the stop is on its way.
  expect(
    describeRunningCommands(first.view, stopping)?.rows.map(
      (row) => row.stopping,
    ),
  ).toEqual([true, false]);

  // The next render carries the handles that were pressed.
  const again = runningCommandsControls(
    bridge,
    known([command("1"), command("2")]),
    stopping,
    (next) => {
      stopping = next;
    },
  );
  again.onStop("1");
  expect(bridge.asked).toEqual(["1"]);
  await Promise.resolve();
});

test("a stop for a command that has just ended answers false and changes nothing else; the handle is never reused, so it cannot reach the next command", async () => {
  // The main process holds no command of this handle any more.
  const bridge = bridgeDouble([]);
  let stopping = NO_STOPPING;
  const controls = runningCommandsControls(
    bridge,
    known([command("1")]),
    stopping,
    (next) => {
      stopping = next;
    },
  );
  controls.onStop("1");
  await Promise.resolve();
  expect(bridge.asked).toEqual(["1"]);

  // The command left the list, so the handle is dropped and the next
  // command, which carries another handle, is shown with a fresh button.
  const next = known([command("2")]);
  stopping = stillStopping(stopping, next);
  expect([...stopping]).toEqual([]);
  expect(
    describeRunningCommands(next, stopping)?.rows.map((row) => ({
      id: row.id,
      stopping: row.stopping,
    })),
  ).toEqual([{ id: "2", stopping: false }]);
});

test("a stop whose call fails on its way changes nothing: the state is what says what runs", async () => {
  const failing = {
    stopCommand: () => Promise.reject(new Error("the call did not arrive")),
  };
  let stopping = NO_STOPPING;
  const controls = runningCommandsControls(
    failing,
    known([command("1")]),
    stopping,
    (next) => {
      stopping = next;
    },
  );
  expect(() => controls.onStop("1")).not.toThrow();
  await Promise.resolve();
  await Promise.resolve();
  expect([...stopping]).toEqual(["1"]);
});

test("the pressed handles are pruned to the commands that still run, and emptied when the state is lost", () => {
  const pressed: ReadonlySet<string> = new Set(["1", "2"]);
  expect([
    ...stillStopping(pressed, known([command("2"), command("3")])),
  ]).toEqual(["2"]);
  expect(stillStopping(pressed, known([command("1"), command("2")]))).toBe(
    pressed,
  );
  expect([...stillStopping(pressed, { kind: "unavailable" })]).toEqual([]);
  expect([...stillStopping(pressed, { kind: "pending" })]).toEqual([]);
  // Nothing pressed stays nothing, without a new set.
  expect(stillStopping(NO_STOPPING, known([command("1")]))).toBe(NO_STOPPING);
});

test("the live region says that a command started or ended, in one short sentence, and never lists the commands", () => {
  const none = known([]);
  const one = known([command("1")]);
  const two = known([command("1"), command("2", "x".repeat(1024))]);

  const started = announceRunningCommands(none, one, NO_ANNOUNCEMENT);
  expect(started).toEqual({ text: "A command started.", count: 1 });
  // The same sentence again is a new announcement, so it is read again.
  const again = announceRunningCommands(one, two, started);
  expect(again).toEqual({ text: "A command started.", count: 2 });
  // The text of a command is never in it.
  expect(again.text).not.toContain("x");
  expect(announceRunningCommands(two, one, again)).toEqual({
    text: "A command ended.",
    count: 3,
  });
  expect(announceRunningCommands(two, none, again)).toEqual({
    text: "2 commands ended.",
    count: 3,
  });
  expect(announceRunningCommands(none, two, NO_ANNOUNCEMENT)).toEqual({
    text: "2 commands started.",
    count: 1,
  });
  // One ended and another started between two states.
  expect(
    announceRunningCommands(one, known([command("2")]), NO_ANNOUNCEMENT),
  ).toEqual({ text: "A command started. A command ended.", count: 1 });
  // A command that the state left out and now shows, because an older one
  // ended, did not start.
  expect(
    announceRunningCommands(
      known([command("1")], 1),
      known([command("2")]),
      NO_ANNOUNCEMENT,
    ),
  ).toEqual({ text: "A command ended.", count: 1 });
});

test("the live region says nothing new for a state that changed nothing, for the first state, or for a lost subscription", () => {
  const held = { text: "A command started.", count: 4 };
  const one = known([command("1")]);
  expect(announceRunningCommands(one, known([command("1")]), held)).toBe(held);
  expect(announceRunningCommands({ kind: "pending" }, one, held)).toBe(held);
  expect(announceRunningCommands(one, { kind: "unavailable" }, held)).toBe(
    held,
  );
});
