import { INVOKE_CHANNELS } from "../shared/ipc-channels.ts";
import type { RunSupervisor } from "./agents/run-supervisor.ts";
import { createInvokeHandler, type IpcRegistry } from "./ipc.ts";

export interface RunStopIpcOptions {
  readonly supervisor: Pick<RunSupervisor, "stop">;
}

/**
 * Registers the handler of `agents:stop-run` (#35, third part): a stop of a
 * run that this device hosts and that is queued, running, or waiting here
 * for its owner's answer (#42), from the agent panel. The handler checks
 * the sender and the argument first (`createInvokeHandler`): exactly one
 * run ID, a lowercase UUIDv7, and nothing else. The host run supervisor
 * then decides from what it holds whether the run is this device's to stop,
 * never from the renderer's word; the result is parsed by the contract, so
 * only `ok` or a fixed refusal reaches the renderer. Call it before the
 * first window loads.
 */
export function registerRunStopIpc(
  ipc: IpcRegistry,
  appUrl: string,
  options: RunStopIpcOptions,
): void {
  const { supervisor } = options;
  ipc.handle(
    INVOKE_CHANNELS.stopRun,
    createInvokeHandler(INVOKE_CHANNELS.stopRun, appUrl, (_event, [runId]) =>
      supervisor.stop(runId),
    ),
  );
}
