// The state of the commands that run now: a command appears and disappears,
// a stop reaches the command it names, and a stop for a command that is not
// running does nothing. No process is started here; the stop that the shell
// tool gives is a function, as it is in production, where it aborts the one
// command's signal.
import { expect, test } from "vitest";
import { SHELL_ACTIVITY_LIMITS } from "../shared/ipc-contract.ts";
import { MAX_RECORDED_COMMAND_BYTES } from "./permissions/tool-action-record.ts";
import { createShellActivity } from "./shell-activity.ts";

/** A clock that the test moves. */
function clock(start = Date.parse("2026-12-22T10:00:00.000Z")) {
  let at = start;
  return {
    now: () => new Date(at),
    pass(ms: number) {
      at += ms;
    },
  };
}

function setup() {
  const time = clock();
  const activity = createShellActivity({ now: time.now });
  const changes: number[] = [];
  const remove = activity.onChange(() => {
    changes.push(activity.state().commands.length);
  });
  return { activity, time, changes, remove };
}

test("the shown text of a command is cut by the rule of the action's record, and never by a rule of its own", () => {
  // A text of at most that many bytes of UTF-8 holds at most that many code
  // points, which is what the contract's length bounds.
  expect(SHELL_ACTIVITY_LIMITS.command).toBe(MAX_RECORDED_COMMAND_BYTES);
});

test("a command appears while it runs and disappears when its call is answered", () => {
  const { activity, changes } = setup();
  expect(activity.state()).toEqual({ commands: [] });

  const handle = activity.start("npm test", () => undefined);
  expect(handle.id).toBe("1");
  expect(activity.state()).toEqual({
    commands: [
      {
        id: "1",
        command: "npm test",
        commandTruncated: false,
        startedAt: "2026-12-22T10:00:00.000Z",
      },
    ],
  });
  expect(Object.isFrozen(activity.state().commands)).toBe(true);

  handle.end();
  expect(activity.state()).toEqual({ commands: [] });
  // One change for the start and one for the end, and no more for a second
  // end of the same command.
  handle.end();
  expect(changes).toEqual([1, 0]);
});

test("commands keep the order in which they started, each with its own handle, and one ending leaves the others alone", () => {
  const { activity, time } = setup();
  const first = activity.start("npm run build", () => undefined);
  time.pass(1_000);
  const second = activity.start("git status", () => undefined);
  time.pass(1_000);
  const third = activity.start("ls", () => undefined);

  expect(activity.state().commands.map((command) => command.id)).toEqual([
    "1",
    "2",
    "3",
  ]);
  expect(activity.state().commands.map((command) => command.startedAt)).toEqual(
    [
      "2026-12-22T10:00:00.000Z",
      "2026-12-22T10:00:01.000Z",
      "2026-12-22T10:00:02.000Z",
    ],
  );

  second.end();
  expect(activity.state().commands.map((command) => command.command)).toEqual([
    "npm run build",
    "ls",
  ]);
  first.end();
  third.end();
  expect(activity.state().commands).toEqual([]);
});

test("a stop kills the command of its handle, takes it out of the state before the stop runs, and answers true", () => {
  const { activity } = setup();
  const stopped: string[] = [];
  const handle = activity.start("sleep 100", () => {
    // The state is already without the command when the kill goes out, so
    // nothing can press the same button twice while the kill is in flight.
    stopped.push(
      activity.state().commands.length === 0 ? "gone" : "still there",
    );
  });

  expect(activity.stop(handle.id)).toBe(true);
  expect(stopped).toEqual(["gone"]);
  expect(activity.state().commands).toEqual([]);
  // The shell tool's own end of the call then finds nothing to remove.
  handle.end();
  expect(activity.state().commands).toEqual([]);
});

test("a stop for an unknown handle, for a command that ended, and a second stop in a row all do nothing and answer false", () => {
  const { activity } = setup();
  let kills = 0;
  const handle = activity.start("npm test", () => {
    kills += 1;
  });

  // A handle that was never given out.
  expect(activity.stop("4242")).toBe(false);
  expect(activity.stop("")).toBe(false);
  expect(kills).toBe(0);

  // The command ended by itself; the stop that the person pressed a moment
  // too late finds nothing.
  handle.end();
  expect(activity.stop(handle.id)).toBe(false);
  expect(kills).toBe(0);

  // Two stops in a row: the second finds nothing either.
  const second = activity.start("npm test", () => {
    kills += 1;
  });
  expect(activity.stop(second.id)).toBe(true);
  expect(activity.stop(second.id)).toBe(false);
  expect(kills).toBe(1);
});

test("a late stop cannot reach a later command: a handle is never given out twice", () => {
  const { activity } = setup();
  const killed: string[] = [];
  const first = activity.start("rm -rf build", () => killed.push("first"));
  first.end();
  const second = activity.start("npm test", () => killed.push("second"));

  // The stop that the person pressed for the first command, which ended
  // while the press was on its way.
  expect(activity.stop(first.id)).toBe(false);
  expect(killed).toEqual([]);
  expect(second.id).not.toBe(first.id);
  expect(activity.state().commands.map((command) => command.id)).toEqual([
    second.id,
  ]);

  // Only the handle of the command that runs stops it.
  expect(activity.stop(second.id)).toBe(true);
  expect(killed).toEqual(["second"]);
});

test("a stop that throws is answered all the same: the command's own abort path answers its call", () => {
  const { activity } = setup();
  const handle = activity.start("npm test", () => {
    throw new Error("the kill failed");
  });
  expect(activity.stop(handle.id)).toBe(true);
  expect(activity.state().commands).toEqual([]);
});

test("a listener that throws still lets the stop reach the command, and the other listeners still hear of it", () => {
  const activity = createShellActivity({ now: clock().now });
  const order: string[] = [];
  activity.onChange(() => {
    order.push("throwing listener");
    throw new Error("the listener failed");
  });
  activity.onChange(() => {
    order.push("other listener");
  });
  // Each throw of the start is the listener's own: the command is reported.
  const handle = activity.start("sleep 100", () => {
    order.push("stopped");
  });
  expect(activity.state().commands).toHaveLength(1);
  order.length = 0;

  expect(activity.stop(handle.id)).toBe(true);
  // The command is stopped first, and then every listener is told.
  expect(order).toEqual(["stopped", "throwing listener", "other listener"]);
  expect(activity.state().commands).toEqual([]);
});

test("a command's text is cut as the record cuts it, and says that it was cut", () => {
  const { activity } = setup();
  const long = `echo ${"a".repeat(MAX_RECORDED_COMMAND_BYTES)}`;
  activity.start(long, () => undefined);
  const shown = activity.state().commands[0];
  expect(shown?.command).toBe(long.slice(0, MAX_RECORDED_COMMAND_BYTES));
  expect(shown?.commandTruncated).toBe(true);
  expect(Buffer.byteLength(shown?.command ?? "", "utf8")).toBeLessThanOrEqual(
    MAX_RECORDED_COMMAND_BYTES,
  );
});

test("a command whose text the record escapes is still stoppable, and its text is left empty instead of shown escaped or guessed", () => {
  const { activity } = setup();
  // A zero-width character would show a reader another command than the one
  // that runs, so the record writes the text escaped while the command runs
  // (Project Manager decisions of 2026-12-14 and 2026-12-23); the indicator
  // shows neither the text nor its escaped form.
  let killed = false;
  const handle = activity.start("echo \u200bhidden", () => {
    killed = true;
  });
  expect(activity.state().commands[0]).toEqual({
    id: handle.id,
    command: "",
    commandTruncated: false,
    startedAt: "2026-12-22T10:00:00.000Z",
  });
  expect(activity.stop(handle.id)).toBe(true);
  expect(killed).toBe(true);
});

test("every character of the escaped set leaves the shown text empty, also beyond the cut, and the command stays stoppable", () => {
  const { activity } = setup();
  const long = "a".repeat(MAX_RECORDED_COMMAND_BYTES);
  for (const text of [
    // A default ignorable character that is not a format character: the
    // Hangul filler, and a variation selector, which is a combining mark.
    'node -e "const \u3164 = 1"',
    "echo \u2764\ufe0f",
    // The line and the paragraph separators.
    "echo a\u2028b",
    "echo a\u2029b",
    // A character of the set beyond the cut of the record.
    `echo ${long}\u3164`,
  ]) {
    let killed = false;
    const handle = activity.start(text, () => {
      killed = true;
    });
    expect(
      activity.state().commands.find((command) => command.id === handle.id),
      JSON.stringify(text),
    ).toMatchObject({ command: "", commandTruncated: false });
    expect(activity.stop(handle.id)).toBe(true);
    expect(killed).toBe(true);
    handle.end();
  }
  // A blank character outside the set is shown as it is.
  activity.start("echo \u2800", () => undefined);
  expect(activity.state().commands.at(-1)?.command).toBe("echo \u2800");
});

test("a listener is called on every change and not after it is removed", () => {
  const { activity, changes, remove } = setup();
  const handle = activity.start("npm test", () => undefined);
  remove();
  handle.end();
  expect(changes).toEqual([1]);
});

test("close forgets every command and every listener, and stops none of them: the runner's own close does that", () => {
  const { activity, changes } = setup();
  let killed = false;
  const handle = activity.start("npm test", () => {
    killed = true;
  });
  activity.close();
  expect(killed).toBe(false);
  expect(activity.state().commands).toEqual([]);
  expect(activity.stop(handle.id)).toBe(false);
  // A command that the tool reports after the close is not shown, and its
  // handle is still a new one, so no handle is ever used twice.
  const after = activity.start("npm test", () => undefined);
  expect(after.id).toBe("2");
  expect(activity.state().commands).toEqual([]);
  after.end();
  activity.close();
  expect(changes).toEqual([1]);
});
