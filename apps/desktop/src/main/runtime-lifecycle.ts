import type { LocalRuntime, ScheduleTimer } from "./runtime.ts";

/** The part of Electron's `app` that ends the runtime with the application. */
export interface QuitHost {
  on(
    event: "will-quit",
    listener: (event: { preventDefault(): void }) => void,
  ): unknown;
  quit(): void;
}

/** Runs `callback` in a later task. */
export type Defer = (callback: () => void) => void;

const deferWithSetTimeout: Defer = (callback) => {
  setTimeout(callback, 0);
};

const scheduleWithSetTimeout: ScheduleTimer = (callback, delayMs) => {
  const timer = setTimeout(callback, delayMs);
  return () => clearTimeout(timer);
};

/**
 * The longest time, from the first `will-quit`, that the quit waits for the
 * kills of running commands, so that a kill that hangs cannot keep the
 * application open. A default until the Project Manager decides (#450).
 */
export const QUIT_KILL_WAIT_MS = 5_000;

export interface QuitOptions {
  /**
   * Settles when the kills of process trees that run now have ended, or
   * undefined when none runs (`endOfRunningKills`). Without it, the quit
   * waits for the runtime alone.
   */
  readonly endOfKills?: () => Promise<void> | undefined;
  /** `setTimeout` with no delay by default. */
  readonly defer?: Defer;
  /** `setTimeout` by default. */
  readonly scheduleTimer?: ScheduleTimer;
}

/**
 * Stops the runtime before the application quits. While the runtime is not
 * `stopped`, the first `will-quit` is held back until `stop` has settled, and
 * the application then quits again; a `failed` runtime is stopped too, so its
 * stop hook can clean up. The quit waits up to about two hook timeouts: a
 * start that is still running, then the stop.
 *
 * The services close in the first `will-quit` as well (`closeOnQuit`), after
 * this listener, and kill the commands that still run. On Windows such a kill
 * goes on after the call and ends with the application, so the quit is held
 * until those kills have ended too, or `QUIT_KILL_WAIT_MS` after it began.
 * They are looked for once the runtime has stopped, in a later task, when
 * every close has sent out its own; without any, the quit goes on at once.
 *
 * Every `will-quit` while the first one is held is held back as well, also one
 * of the person's, and starts nothing. The application's own second quit
 * passes. A `will-quit` never comes when Windows ends the session, which ends
 * the commands too.
 *
 * The second `quit` runs in a later task. When a quit starts outside
 * JavaScript, for example on SIGINT or SIGTERM, Electron runs the promise
 * callbacks of the listener before the `will-quit` event returns; a `quit`
 * from there is ignored, because Electron is still quitting, and the
 * application would stay open without a window.
 */
export function stopRuntimeOnQuit(
  host: QuitHost,
  runtime: Pick<LocalRuntime, "status" | "stop">,
  options: QuitOptions = {},
): void {
  const {
    endOfKills = () => undefined,
    defer = deferWithSetTimeout,
    scheduleTimer = scheduleWithSetTimeout,
  } = options;
  let phase: "running" | "stopping" | "stopped" = "running";
  host.on("will-quit", (event) => {
    if (
      phase === "stopped" ||
      (phase === "running" && runtime.status().state === "stopped")
    ) {
      return;
    }
    event.preventDefault();
    if (phase === "stopping") {
      return;
    }
    phase = "stopping";
    let cancelLimit: () => void = () => undefined;
    const limit = new Promise<void>((resolve) => {
      cancelLimit = scheduleTimer(resolve, QUIT_KILL_WAIT_MS);
    });
    const quit = () => {
      cancelLimit();
      phase = "stopped";
      host.quit();
    };
    const waitForKills = () => {
      const kills = endOfKills();
      if (kills === undefined) {
        quit();
        return;
      }
      const goOn = () => defer(quit);
      Promise.race([kills, limit]).then(goOn, goOn);
    };
    const stopped = () => defer(waitForKills);
    runtime.stop().then(stopped, stopped);
  });
}
