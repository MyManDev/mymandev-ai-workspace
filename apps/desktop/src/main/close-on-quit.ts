/** A service or an IPC registration of the main process that ends at quit. */
export interface Closable {
  readonly close: () => void;
}

/** The part of Electron's `app` that `closeOnQuit` uses. */
export interface ClosingHost {
  on(event: "will-quit", listener: () => void): unknown;
}

/** The closables that `closeOnQuit` closes at quit. */
export interface QuitClosables {
  /**
   * Adds `closable`. At quit it closes before every closable that was added
   * earlier. After the first `will-quit` it closes at once.
   */
  readonly add: (closable: Closable) => void;
}

/** The fixed text that reports a closable whose `close` threw. */
export const CLOSE_FAILED_MESSAGE =
  "A service of the main process failed to close at quit.";

/**
 * Closes the closables of the main process with one `will-quit` listener,
 * instead of one listener each, so that their number never reaches Node's
 * limit of listeners and the order is stated in one place (#304).
 *
 * At the first `will-quit` it closes each closable once, in the reverse order
 * of `add`. The entry point adds each service and each IPC registration
 * right after it creates them, so an IPC registration closes before its
 * service, and a service before the services that it uses, such as the
 * workspace service before the connection: none of them reacts to the close
 * of another. Each `close` runs in its own `try`, so that one that throws
 * does not skip the rest; it is reported with `CLOSE_FAILED_MESSAGE`, and a
 * report that throws is ignored, so it skips nothing either. A later
 * `will-quit`, after the runtime held back the first one, closes nothing
 * again. A closable added after the first `will-quit` closes at once, in the
 * same way.
 *
 * The entry point registers it right after `stopRuntimeOnQuit`, so the
 * runtime's listener runs first at every `will-quit`: it holds back the first
 * quit and starts the runtime's stop, and the closables then close in the
 * same event, while the stop settles. It then also waits for the commands that
 * the closables killed.
 */
export function closeOnQuit(
  host: ClosingHost,
  onError: (message: string, error: unknown) => void,
): QuitClosables {
  const closables: Closable[] = [];
  let closed = false;
  function closeOne(closable: Closable): void {
    try {
      closable.close();
    } catch (error: unknown) {
      try {
        onError(CLOSE_FAILED_MESSAGE, error);
      } catch {
        // A failing report skips no other closable.
      }
    }
  }
  host.on("will-quit", () => {
    if (closed) {
      return;
    }
    closed = true;
    for (const closable of closables.toReversed()) {
      closeOne(closable);
    }
  });
  return Object.freeze({
    add: (closable: Closable) => {
      if (closed) {
        closeOne(closable);
        return;
      }
      closables.push(closable);
    },
  });
}

/**
 * The microtask turns that `closeAfterDrain` lets pass before it closes. A
 * run that an earlier close aborted settles every wait on the abort at
 * once, and the tool dispatcher and the run's context builder then write
 * the record of the call or the walk that the abort ended two turns later
 * (`quit-drain.test.ts`); the rest is margin.
 */
export const QUIT_DRAIN_MICROTASK_TURNS = 16;

/**
 * `closable`, closed more than `turns` microtask turns after its `close`
 * was called instead of at once, so that work that an earlier close aborted can still
 * take its last synchronous step with it, such as writing its record to
 * the enforcement recorder. Microtasks run before control returns from the
 * `will-quit` listener to Electron, so the close never waits for a timer
 * or I/O and is never skipped by the quit. A `close` that throws is
 * reported with `CLOSE_FAILED_MESSAGE`, and a report that throws is
 * ignored. A second `close` does nothing.
 */
export function closeAfterDrain(
  closable: Closable,
  onError: (message: string, error: unknown) => void,
  turns: number = QUIT_DRAIN_MICROTASK_TURNS,
): Closable {
  let draining = false;
  return Object.freeze({
    close: () => {
      if (draining) {
        return;
      }
      draining = true;
      let left = turns;
      const step = () => {
        if (left > 0) {
          left -= 1;
          queueMicrotask(step);
          return;
        }
        try {
          closable.close();
        } catch (error: unknown) {
          try {
            onError(CLOSE_FAILED_MESSAGE, error);
          } catch {
            // A failing report changes nothing.
          }
        }
      };
      queueMicrotask(step);
    },
  });
}
