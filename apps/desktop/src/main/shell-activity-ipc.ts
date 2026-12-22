// The channels of the running commands of the shell tool (#36): the state
// that the indicator shows, and the stop that its button sends. It follows
// `agent-ipc.ts`, the neighbouring live state, in every part - one `get`,
// one `subscribe` that also answers the current state, one event channel
// with a revision, every handler through `createInvokeHandler`, and every
// payload parsed by the contract - and adds one action channel in the shape
// of the chat's `retry`: one argument that the contract validates, and a
// boolean answer.
//
// It publishes on every change instead of at most one view per interval, as
// the agent activity does: a start and an end are at most two events per
// tool call, and a call runs a process, so they cannot burst the way a
// reload of a list of runs can. The person is waiting for the indicator, so
// nothing is gained by holding it back.
import { EVENT_CHANNELS, INVOKE_CHANNELS } from "../shared/ipc-channels.ts";
import {
  SHELL_ACTIVITY_LIMITS,
  type ShellActivityView,
} from "../shared/ipc-contract.ts";
import {
  createEventPublisher,
  createInvokeHandler,
  type IpcRegistry,
} from "./ipc.ts";
import type { ShellActivity, ShellActivityState } from "./shell-activity.ts";

/**
 * The frozen copy of the running commands that crosses IPC, with `revision`
 * as its revision. The commands that started first are kept, up to
 * `SHELL_ACTIVITY_LIMITS.commands`, and `moreCommands` counts the ones left
 * out, so a view never says that fewer commands run than do. Each command
 * carries its handle, its text as the record of the action keeps it, and its
 * start time, and nothing else: no folder of this device, no agent, no run,
 * and nothing a command wrote.
 */
export function shellActivityView(
  state: ShellActivityState,
  revision: number,
): ShellActivityView {
  const shown = state.commands.slice(0, SHELL_ACTIVITY_LIMITS.commands);
  return Object.freeze({
    revision,
    commands: Object.freeze(
      shown.map((command) => Object.freeze({ ...command })),
    ),
    moreCommands: state.commands.length - shown.length,
  });
}

export interface ShellActivityIpcOptions {
  readonly activity: Pick<ShellActivity, "state" | "onChange" | "stop">;
  /** Defaults to `console.error`. */
  readonly onError?: (message: string, error: unknown) => void;
}

export interface ShellActivityIpc {
  /** Stops listening, for the quit. */
  readonly close: () => void;
}

/**
 * Registers the handlers of the shell channels and sends the running
 * commands to the frames that subscribed. Every handler checks the sender
 * and the arguments first (`createInvokeHandler`) and answers with a view
 * that the contract parsed, so only handles, command texts, times, and a
 * count reach the renderer.
 *
 * The stop channel takes one handle and answers whether a command of that
 * handle ran: a handle of a command that has ended, which is every stop that
 * the person pressed a moment too late and every second press of the same
 * button, stops nothing and answers false, and can never reach a later
 * command, which carries a handle of its own (`shell-activity.ts`). It
 * cancels no run.
 *
 * Call it before the first window loads.
 */
export function registerShellActivityIpc(
  ipc: IpcRegistry,
  appUrl: string,
  options: ShellActivityIpcOptions,
): ShellActivityIpc {
  const { activity } = options;
  const onError =
    options.onError ??
    ((message: string, error: unknown) => console.error(message, error));
  const publisher = createEventPublisher(
    EVENT_CHANNELS.shellActivityChanged,
    appUrl,
  );

  let closed = false;
  let revision = 0;

  function view(): ShellActivityView {
    return shellActivityView(activity.state(), revision);
  }

  function changed(): void {
    if (closed) {
      return;
    }
    revision += 1;
    try {
      publisher.publish(view());
    } catch (error) {
      onError("Sending the running commands failed.", error);
    }
  }

  ipc.handle(
    INVOKE_CHANNELS.getShellActivity,
    createInvokeHandler(INVOKE_CHANNELS.getShellActivity, appUrl, () => view()),
  );
  ipc.handle(
    INVOKE_CHANNELS.subscribeShellActivity,
    createInvokeHandler(
      INVOKE_CHANNELS.subscribeShellActivity,
      appUrl,
      (event) => {
        publisher.add(event.sender);
        return view();
      },
    ),
  );
  ipc.handle(
    INVOKE_CHANNELS.stopShellCommand,
    createInvokeHandler(
      INVOKE_CHANNELS.stopShellCommand,
      appUrl,
      (_event, [id]) => activity.stop(id),
    ),
  );
  const removeListener = activity.onChange(changed);

  return Object.freeze({
    close: () => {
      if (closed) {
        return;
      }
      closed = true;
      removeListener();
    },
  });
}
