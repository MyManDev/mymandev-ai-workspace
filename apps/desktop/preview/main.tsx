import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../src/renderer/App.tsx";
import {
  PANEL_IDS,
  PROJECT_SCREEN_IDS,
  SCREEN_IDS,
  WORKSPACE_SCREEN_IDS,
  type ShellView,
} from "../src/renderer/screens.ts";
import "../src/renderer/styles.css";
import { createSampleBridge } from "./sample-bridge.ts";
import { firstScreen, SCENES, worldOf } from "./scenes.ts";

const parameters = new URLSearchParams(window.location.search);

/** The value of a parameter when it is one of `values`. */
function parameter<T extends string>(
  name: string,
  values: readonly T[],
): T | undefined {
  const given = parameters.get(name);
  const known = values.find((value) => value === given);
  if (given !== null && known === undefined) {
    console.warn(`?${name}=${given} is not one of: ${values.join(", ")}.`);
  }
  return known;
}

const scene = parameter("scene", SCENES) ?? "full";
const theme = parameter("theme", ["light", "dark"]);
const panel = parameter("panel", PANEL_IDS) ?? "agents";
const screen = parameter("screen", SCREEN_IDS) ?? firstScreen(scene);

if (theme !== undefined) {
  document.documentElement.dataset["theme"] = theme;
}

const bridge = createSampleBridge(worldOf(scene));
const workspaces = await bridge.workspaces.getState();

function initialView(): ShellView {
  const workspaceScreen = WORKSPACE_SCREEN_IDS.find((id) => id === screen);
  const projectScreen = PROJECT_SCREEN_IDS.find((id) => id === screen);
  const projectId = workspaces.openProjectId ?? workspaces.projects[0]?.id;
  return projectScreen !== undefined && projectId !== undefined
    ? { screen: projectScreen, projectId, panel }
    : { screen: workspaceScreen ?? "home" };
}

const container = document.getElementById("root");
if (container === null) {
  throw new Error("index.html has no element with the id root.");
}

// The parts of the bridge have the names of the properties of App.
createRoot(container).render(
  <StrictMode>
    <App
      {...bridge}
      initialWorkspaceState={workspaces}
      initialView={initialView()}
    />
  </StrictMode>,
);
