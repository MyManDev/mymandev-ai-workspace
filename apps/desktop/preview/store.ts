import type * as z from "zod";
import type { World } from "./world.ts";

/** A state that the renderer follows, with the shape of the bridge. */
export interface Topic<T> {
  readonly get: () => Promise<T>;
  readonly subscribe: (
    listener: (state: T) => void,
    onError?: () => void,
  ) => () => void;
  /** Sends the state again with a new revision, as after a load. */
  readonly publish: () => void;
}

export interface Store {
  readonly world: () => World;
  /** Changes the world and sends each state that changed with it. */
  readonly change: (next: (world: World) => World) => void;
  /**
   * A state computed from the world. The schema of the IPC contract checks
   * it, as the main process does with every state that it sends.
   */
  readonly topic: <T>(
    schema: z.ZodType<T>,
    describe: (world: World, revision: number) => T,
  ) => Topic<T>;
}

export function createStore(start: World): Store {
  let world = start;
  const changed: (() => void)[] = [];

  return {
    world: () => world,
    change: (next) => {
      world = next(world);
      for (const check of changed) {
        check();
      }
    },
    topic: <T>(
      schema: z.ZodType<T>,
      describe: (world: World, revision: number) => T,
    ): Topic<T> => {
      const listeners = new Set<(state: T) => void>();
      const read = (revision: number) =>
        schema.parse(describe(world, revision));
      const contentOf = () => JSON.stringify(describe(world, 0));
      let state = read(1);
      let content = contentOf();
      let revision = 1;
      const publish = () => {
        revision += 1;
        content = contentOf();
        state = read(revision);
        for (const listener of [...listeners]) {
          listener(state);
        }
      };
      changed.push(() => {
        if (contentOf() !== content) {
          publish();
        }
      });
      return {
        get: () => Promise.resolve(state),
        subscribe: (listener) => {
          let active = true;
          queueMicrotask(() => {
            if (active) {
              listeners.add(listener);
              listener(state);
            }
          });
          return () => {
            active = false;
            listeners.delete(listener);
          };
        },
        publish,
      };
    },
  };
}
