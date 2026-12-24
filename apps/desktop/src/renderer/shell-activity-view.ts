// What the application shows while a command of the shell tool runs on this
// device, and what its stop button does (#36). The logic is here, apart from
// the elements, so that it is tested without a DOM, as the agent panel's own
// logic is (`agent-view.ts`).
//
// The indicator sits at the top of the application's main area, above the
// screen that is shown, so that it is there on every screen, with a project
// open or not and whichever tab the side panel shows: the Project Manager's
// decision is that while a command runs there is a visible indicator. It
// shows exactly while at least one command runs and is gone the moment the
// last one ends; a live region beside it, which stays mounted, says in one
// short sentence that a command started or ended (`announceRunningCommands`).
//
// The stop button stops one command, never the run: the main process kills
// that command's process tree and answers its tool call the way every
// stopped command is answered, and the agent carries on.
//
// **Why a late press is harmless.** A command is named by a handle that the
// main process never gives to a second command, so a stop can only ever
// reach the command it was shown for. A press for a command that has ended
// meanwhile, and a second press of the same button, both reach a handle that
// no longer runs, and the main process then does nothing and answers false.
// This module adds nothing to that guarantee and does not rely on hiding the
// button fast enough: it only stops asking twice for the same handle,
// because a person who pressed once should see that the press arrived.
import type { ShellBridge } from "../shared/desktop-bridge.ts";
import type { ShellActivityView } from "../shared/ipc-contract.ts";

/** What the indicator knows about the commands that run on this device. */
export type RunningCommandsView =
  /** Outside Electron, or the main process refused the subscription. */
  | { readonly kind: "unavailable" }
  /** Waiting for the first state. */
  | { readonly kind: "pending" }
  | { readonly kind: "known"; readonly state: ShellActivityView };

export function initialRunningCommandsView(
  bridgeAvailable: boolean,
): RunningCommandsView {
  return bridgeAvailable ? { kind: "pending" } : { kind: "unavailable" };
}

/**
 * Subscribes to the running commands and reports every state as the view; a
 * refused subscription makes the view unavailable. Returns the function that
 * ends the subscription.
 */
export function followRunningCommands(
  shell: Pick<ShellBridge, "subscribeState">,
  onView: (view: RunningCommandsView) => void,
): () => void {
  return shell.subscribeState(
    (state) => onView({ kind: "known", state }),
    () => onView({ kind: "unavailable" }),
  );
}

/** The fixed texts of the indicator. */
export const RUNNING_COMMAND_MESSAGES = Object.freeze({
  title: "Commands running now",
  /** What opens and closes the hint. */
  hintSummary: "What Stop does",
  /**
   * What the indicator is, for the person who reads it: the command runs on
   * this device, under the person's own user, because an agent of a run
   * asked for it. It also says what a stop does not do.
   */
  hint: "An agent of a run on this device is running these commands here. Stopping one sends a kill to that command and the programs it started, without waiting for them to end, and a program it left running in the background may not be reached. The run goes on and may run another command.",
  /** The command's text could not be shown truthfully. */
  unknownCommand: "This command cannot be shown.",
  truncated: "Only the beginning of this command is shown.",
  stop: "Stop",
  /** The button after it was pressed, while the command is still shown. */
  stopping: "Stopping",
});

/**
 * What the live region of the indicator says: one short sentence about the
 * last change, never the list itself, so that a screen reader reads a few
 * words and not up to 64 commands of a kibibyte each.
 */
export interface RunningCommandsAnnouncement {
  /** The sentence, or empty while nothing was announced yet. */
  readonly text: string;
  /**
   * Counted up with every new sentence. The element keys its text by it, so
   * the same sentence twice in a row is a new node and is read twice.
   */
  readonly count: number;
}

/** Nothing was announced yet. */
export const NO_ANNOUNCEMENT: RunningCommandsAnnouncement = Object.freeze({
  text: "",
  count: 0,
});

function countedSentence(count: number, verb: "started" | "ended"): string {
  return count === 1
    ? `A command ${verb}.`
    : `${String(count)} commands ${verb}.`;
}

/**
 * The announcement after the view went from `previous` to `next`: which
 * commands started and which ended, or `held` unchanged when nothing did.
 * Nothing is announced for the first state, which says what already runs
 * rather than what changed, or for a lost subscription.
 *
 * A shown command leaves the list only by ending, since the newest are the
 * ones left out, so the shown handles that are gone are the commands that
 * ended, and the change of the total says how many started. While the state
 * leaves commands out (more than 64 run), one of those that ends at the same
 * moment as another starts cannot be told apart and is not counted.
 */
export function announceRunningCommands(
  previous: RunningCommandsView,
  next: RunningCommandsView,
  held: RunningCommandsAnnouncement,
): RunningCommandsAnnouncement {
  if (previous.kind !== "known" || next.kind !== "known") {
    return held;
  }
  const still = new Set(next.state.commands.map((command) => command.id));
  const ended = previous.state.commands.filter(
    (command) => !still.has(command.id),
  ).length;
  const before = previous.state.commands.length + previous.state.moreCommands;
  const after = next.state.commands.length + next.state.moreCommands;
  const started = Math.max(0, after - before + ended);
  const text = [
    started === 0 ? "" : countedSentence(started, "started"),
    ended === 0 ? "" : countedSentence(ended, "ended"),
  ]
    .filter((sentence) => sentence !== "")
    .join(" ");
  return text === "" ? held : Object.freeze({ text, count: held.count + 1 });
}

/** How many running commands the state leaves out, as a sentence. */
export function describeMoreRunningCommands(count: number): string {
  return count === 1
    ? "One more command is running."
    : `${String(count)} more commands are running.`;
}

/** One running command, as the indicator shows it. */
export interface RunningCommandRow {
  /** The handle, which the stop sends back. */
  readonly id: string;
  /** The command's text, or null when it cannot be shown. */
  readonly command: string | null;
  /** Whether `command` is only the beginning of the text that runs. */
  readonly truncated: boolean;
  readonly startedAt: string;
  /** Whether a stop was already sent for this handle. */
  readonly stopping: boolean;
}

/** The indicator's content, or null while nothing runs. */
export interface RunningCommandsList {
  readonly rows: readonly RunningCommandRow[];
  /** How many running commands the state leaves out. */
  readonly more: number;
}

/**
 * What the indicator shows, or null when it is not shown at all: outside
 * Electron, before the first state, after a refused subscription, and while
 * no command runs. There is no text for those cases on purpose - a person who
 * is not running a command has nothing to be told about commands.
 */
export function describeRunningCommands(
  view: RunningCommandsView,
  stopping: ReadonlySet<string>,
): RunningCommandsList | null {
  if (view.kind !== "known" || view.state.commands.length === 0) {
    return null;
  }
  return {
    rows: view.state.commands.map((command) => ({
      id: command.id,
      command: command.command === "" ? null : command.command,
      truncated: command.commandTruncated,
      startedAt: command.startedAt,
      stopping: stopping.has(command.id),
    })),
    more: view.state.moreCommands,
  };
}

/**
 * The handles whose stop was pressed and whose command is still running. A
 * handle of a command that has ended is dropped, so that nothing grows
 * without end and no handle is remembered after the command it names is
 * gone. A handle is never reused, so a dropped handle can never come back.
 */
export function stillStopping(
  stopping: ReadonlySet<string>,
  view: RunningCommandsView,
): ReadonlySet<string> {
  if (stopping.size === 0) {
    return stopping;
  }
  const running =
    view.kind === "known"
      ? new Set(view.state.commands.map((command) => command.id))
      : new Set<string>();
  const kept = [...stopping].filter((id) => running.has(id));
  return kept.length === stopping.size ? stopping : new Set(kept);
}

/** No stop was pressed yet. */
export const NO_STOPPING: ReadonlySet<string> = new Set<string>();

/** The indicator and its stop button, for the shell. */
export interface RunningCommandsControls {
  readonly view: RunningCommandsView;
  /** The handles whose stop was pressed; the button then says `stopping`. */
  readonly stopping: ReadonlySet<string>;
  /** Stops the command of `id`. */
  readonly onStop: (id: string) => void;
}

/**
 * The indicator's controls. `onStop` sends the handle once: a second press
 * of the same button sends nothing, because the first stop either took the
 * command or found it ended already, and either way the command the person
 * pressed for is not running any more. The answer is not shown: the command
 * leaving the list is the answer, and a command that ended on its own a
 * moment earlier answers false and leaves the list for its own reason. A call
 * that fails on its way is swallowed for the same reason; the state is what
 * says what runs.
 */
export function runningCommandsControls(
  shell: Pick<ShellBridge, "stopCommand">,
  view: RunningCommandsView,
  stopping: ReadonlySet<string>,
  setStopping: (next: ReadonlySet<string>) => void,
): RunningCommandsControls {
  return {
    view,
    stopping,
    onStop: (id: string) => {
      if (stopping.has(id)) {
        return;
      }
      setStopping(new Set([...stopping, id]));
      void shell.stopCommand(id).then(
        () => undefined,
        () => undefined,
      );
    },
  };
}
