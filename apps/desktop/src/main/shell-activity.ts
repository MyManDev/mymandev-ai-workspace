// What the person sees while a command of the shell tool runs (#36, the
// Project Manager's decision: while a command runs there is a visible
// indicator and a stop button). This module holds that state and nothing
// else: which commands run now, and how one of them is stopped.
//
// It is deliberately not in `shell-process.ts`, which starts the processes
// and says in its own header that showing a person what runs is a task of
// its own: the runner knows a child and its pipes, this knows what a person
// may be shown and what a button does. Nothing here starts, bounds, checks,
// or records a command. The shell tool (`tools/shell-tools.ts`) reports a
// command to it immediately before it hands the command to the runner, and
// takes it out again when the call is answered, whichever way it ended; the
// IPC registration (`shell-activity-ipc.ts`) publishes the state and carries
// the stop back.
//
// **What a stop means** (the Project Manager's decision taken with the
// task): it stops the command, not the run. The stop aborts the one command
// that the handle names, which kills that command's process tree through the
// runner's existing cancel path and answers its tool call the way every
// stopped command is answered; the agent's run then carries on and may call
// the tool again. Cancelling a whole run is #35 and is not here.
//
// **How a late stop cannot reach a later command.** Every command gets a
// handle that is counted up from one and is never given out twice while the
// application runs, and a command is taken out of the state the moment its
// call is answered. `stop` looks the handle up in the commands that run now:
// a handle it does not find stops nothing and answers false. So a stop that
// the person pressed for a command that ended meanwhile, a second press of
// the same button, and a stop that crossed IPC while the command was ending
// all do nothing, and none of them can reach the next command, which carries
// a handle that has never been shown to anyone.
//
// What the state does not hold: no field other than the command's text holds
// a path of this device, and there is no agent, run, or project, no process
// ID, and nothing of what a command wrote. The command's text is the agent's
// own text as the record of the action holds it, cut by that record's rule,
// and it can hold a path, a home folder, a token, or the content of a
// heredoc, as the record's own can; `startedCommand` says why showing it is
// safe.
import { recordableSubject } from "./permissions/tool-action-record.ts";

/** A command of the shell tool that runs on this device now. */
export interface RunningShellCommand {
  /** The handle of this command; never given to a second command. */
  readonly id: string;
  /**
   * The command's text as it may be shown, cut to the first
   * `MAX_RECORDED_COMMAND_BYTES` of its UTF-8, or empty when no truthful
   * beginning of it can be shown as it is (`startedCommand`).
   */
  readonly command: string;
  /** Whether `command` is only the beginning of the text that runs. */
  readonly commandTruncated: boolean;
  /** When the command was reported, as an ISO 8601 text. */
  readonly startedAt: string;
}

/** The commands that run now, the one that started first in front. */
export interface ShellActivityState {
  readonly commands: readonly RunningShellCommand[];
}

/** What the shell tool holds while one of its commands runs. */
export interface ShellCommandHandle {
  readonly id: string;
  /**
   * Takes the command out of the state, because its call was answered. Safe
   * to call more than once, and safe to call for a command that a stop took
   * out already.
   */
  readonly end: () => void;
}

export interface ShellActivity {
  /** The commands that run now. */
  readonly state: () => ShellActivityState;
  /** Calls `listener` after every start and every end; the result ends it. */
  readonly onChange: (listener: () => void) => () => void;
  /**
   * Reports a command that is about to run. `stop` is what the stop button
   * calls: the shell tool's abort of that one command, which kills its
   * process tree and answers its call. It is called at most once, and never
   * after the command ended.
   */
  readonly start: (command: string, stop: () => void) => ShellCommandHandle;
  /**
   * Stops the command that `id` names and answers whether one ran: false for
   * a handle that no running command carries, which is every handle of a
   * command that has ended and every handle that was never given out.
   */
  readonly stop: (id: string) => boolean;
  /**
   * Forgets every command and every listener, for the quit. It stops no
   * command: the shell runner's own close does that, and it is in the quit's
   * list of closables in its own right (`shell-process.ts`).
   */
  readonly close: () => void;
}

export interface ShellActivityOptions {
  /** The wall clock; `() => new Date()` in the entry point. */
  readonly now: () => Date;
}

interface Entry {
  readonly command: RunningShellCommand;
  readonly stop: () => void;
}

/**
 * The command as it may be shown: its text cut by `recordableSubject`, the
 * one rule in this application for how much of a command's text is kept and
 * whether the text may be read at all. No second rule is invented here, so
 * what a person sees in the indicator and what the audit trail holds are the
 * same beginning of the same command.
 *
 * **Why showing it is safe.** The text is the agent's own input for this
 * device, it is already written to the device's records in exactly this
 * form before the command starts (`ToolActionRecord`), and the person who is
 * shown it is the owner of the device that is running it: the indicator
 * tells them what their own machine is doing right now, which is the whole
 * point of showing it, and it tells them nothing the records on the same
 * machine do not already hold. It is shown in the renderer of this
 * application and goes nowhere else: no channel sends it to the cloud, to a
 * provider, or to another device. A command may hold a secret that the agent
 * typed into it, and a secret that the person can read on their own screen
 * is not a secret that was disclosed to anyone.
 *
 * A text that the rule escapes comes out empty, and the renderer says that
 * the command cannot be shown: a text that holds a character a reader would
 * not see (`isInvisibleCharacter` of the record: a zero-width or
 * bidirectional format character, a variation selector, a Hangul filler, a
 * line separator), which would show a reader another command than the one
 * that runs. Such a command does run in production: the dispatcher records
 * its action with the subject escaped (`subjectEscaped`; Project Manager
 * decisions of 2026-12-14 and 2026-12-23), and its row here can still be
 * stopped. The indicator does not show the escaped form, by the Project
 * Manager's decision of 2026-12-23 on #36, which kept its behaviour from
 * before the escaping: that form is the record's notation, in which a `<`
 * of the command reads `<003C>`, and a person reading the indicator would
 * take it for the command's own text. A text that the rule refuses, a lone
 * surrogate or nothing but combining marks, comes out empty as well; such a
 * command never reaches the runner in production, since the shell tool or
 * the dispatcher refuses the call before it.
 */
function startedCommand(
  id: string,
  command: string,
  startedAt: string,
): RunningShellCommand {
  const subject = recordableSubject("command", command);
  const shown = subject.ok && !subject.escaped;
  return Object.freeze({
    id,
    command: shown ? subject.subject : "",
    commandTruncated: shown && subject.truncated,
    startedAt,
  });
}

/**
 * The state of the running commands of this device. One of these is created
 * in the entry point, beside the one shell runner, and the shell tool is the
 * only caller of `start`.
 */
export function createShellActivity(
  options: ShellActivityOptions,
): ShellActivity {
  // Insertion order is the order of the state, so the command that started
  // first is in front and the list does not jump while a person reads it.
  const running = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  let nextId = 1;
  let closed = false;

  /**
   * Tells every listener. Each one is guarded, so a listener that throws
   * neither keeps the others from hearing of the change nor ends the start,
   * the end, or the stop that changed the state.
   */
  function changed(): void {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // A listener's own failure is its own; the state is already right.
      }
    }
  }

  return Object.freeze({
    state: () =>
      Object.freeze({
        commands: Object.freeze(
          [...running.values()].map((entry) => entry.command),
        ),
      }),
    onChange: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start: (command: string, stop: () => void) => {
      const id = String(nextId);
      // Counted up even for a closed activity, so that no handle is ever
      // given out twice, whatever happens between a start and an end.
      nextId += 1;
      if (closed) {
        return Object.freeze({ id, end: () => undefined });
      }
      running.set(id, {
        command: startedCommand(id, command, options.now().toISOString()),
        stop,
      });
      changed();
      return Object.freeze({
        id,
        end: () => {
          if (running.delete(id)) {
            changed();
          }
        },
      });
    },
    stop: (id: string) => {
      const entry = running.get(id);
      if (entry === undefined) {
        // The command ended, or the handle was never given out: nothing is
        // stopped, and the next command, which carries another handle, is
        // never reached.
        return false;
      }
      // Out of the state before the stop runs, so that the stop's own end of
      // the call finds nothing left to remove and no second press of the
      // button finds this command again. The stop is made before the
      // listeners hear of it, so that nothing a listener does can leave the
      // command out of the state and still running.
      running.delete(id);
      try {
        entry.stop();
      } catch {
        // The command's own abort path answers its call; a stop that threw
        // changes nothing that this state can put right.
      }
      changed();
      return true;
    },
    close: () => {
      closed = true;
      running.clear();
      listeners.clear();
    },
  });
}
