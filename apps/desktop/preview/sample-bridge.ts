import type { DesktopBridge } from "../src/shared/desktop-bridge.ts";
import { accountParts } from "./bridge-account.ts";
import { decisionParts } from "./bridge-decisions.ts";
import { peopleParts } from "./bridge-people.ts";
import { projectParts } from "./bridge-project.ts";
import { workspaceParts } from "./bridge-workspaces.ts";
import { createStore } from "./store.ts";
import type { World } from "./world.ts";

/**
 * A bridge without a main process: it answers from the sample world, and its
 * actions change that world.
 */
export function createSampleBridge(start: World): DesktopBridge {
  const store = createStore(start);
  return {
    electronVersion: "45.6.1",
    ...accountParts(store),
    ...workspaceParts(store),
    ...peopleParts(store),
    ...projectParts(store),
    ...decisionParts(store),
  };
}
