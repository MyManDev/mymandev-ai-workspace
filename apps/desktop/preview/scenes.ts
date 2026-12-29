import type { ShellView } from "../src/renderer/screens.ts";
import {
  CURRENT_DEVICE,
  noDeviceStatus,
  SAMPLE_CONNECTIONS,
  SAMPLE_DEVICES,
  SAMPLE_NEW_DEVICES,
  SAMPLE_OWN_REQUESTS,
  SAMPLE_OWNERSHIP_NOTICES,
  signedInStatus,
} from "./sample-account.ts";
import { sideProjects, studioNord } from "./sample-people.ts";
import { SAMPLE_COMMANDS, SAMPLE_MOUNTS } from "./sample-project.ts";
import {
  changeProject,
  emptyProject,
  inMinutes,
  newId,
  type World,
} from "./world.ts";

export const SCENES = [
  "full",
  "signed-out",
  "signing-in",
  "empty",
  "empty-project",
  "offline",
  "notes-unreadable",
  "ownership-notices",
  "new-version",
] as const;
export type Scene = (typeof SCENES)[number];

function fullWorld(): World {
  const studio = studioNord();
  return {
    account: signedInStatus(),
    connection: { state: "connected", revision: 0 },
    workspaces: [studio, sideProjects()],
    selectedWorkspaceId: studio.id,
    openProjectId: studio.projects[0]?.id ?? null,
    mounts: SAMPLE_MOUNTS,
    commands: SAMPLE_COMMANDS,
    devices: SAMPLE_DEVICES,
    newDevices: SAMPLE_NEW_DEVICES,
    registrationLockedUntil: null,
    lostDeviceAdvice: false,
    providerConnections: SAMPLE_CONNECTIONS,
    ownJoinRequests: SAMPLE_OWN_REQUESTS,
    ownershipNotices: [],
    newVersion: null,
  };
}

/** Before a sign-in: the sample workspaces appear once it is finished. */
function signedOutWorld(): World {
  return {
    ...fullWorld(),
    account: noDeviceStatus(),
    openProjectId: null,
    commands: [],
  };
}

/** The first day of an account: this device and nothing else. */
function emptyWorld(): World {
  return {
    ...fullWorld(),
    workspaces: [],
    selectedWorkspaceId: null,
    openProjectId: null,
    mounts: [],
    commands: [],
    devices: [CURRENT_DEVICE],
    newDevices: [],
    providerConnections: [],
    ownJoinRequests: [],
  };
}

function emptyProjectWorld(): World {
  const project = emptyProject("Website");
  const studio = studioNord([project]);
  return {
    ...emptyWorld(),
    workspaces: [studio],
    selectedWorkspaceId: studio.id,
    openProjectId: project.id,
  };
}

function offlineWorld(): World {
  const world = fullWorld();
  const offline: World = {
    ...world,
    connection: {
      state: "waiting",
      reason: "connection_lost",
      retryAt: inMinutes(1),
      revision: 0,
    },
    commands: [],
  };
  return world.openProjectId === null
    ? offline
    : changeProject(offline, world.openProjectId, (project) => ({
        ...project,
        pending: [
          {
            // It went out just before the connection was lost.
            eventId: newId(),
            body: "The new price table is ready for a look.",
            status: "waiting",
            mayBeStored: true,
          },
          {
            eventId: newId(),
            body: "I am on the train, so I answer when the connection is back.",
            status: "waiting",
            mayBeStored: false,
          },
          {
            eventId: newId(),
            body: "Mert, can you check the price of the largest plan today?",
            status: "not_sent",
            reason: "rate_limited",
            mayBeStored: false,
          },
        ],
      }));
}

export function worldOf(scene: Scene): World {
  switch (scene) {
    case "full":
      return fullWorld();
    case "signed-out":
      return signedOutWorld();
    case "signing-in":
      return {
        ...signedOutWorld(),
        account: {
          ...noDeviceStatus(),
          signIn: { kind: "waiting", pairingCode: "482913", opened: true },
        },
      };
    case "empty":
      return emptyWorld();
    case "empty-project":
      return emptyProjectWorld();
    case "offline":
      return offlineWorld();
    case "notes-unreadable":
      return {
        ...signedOutWorld(),
        account: {
          ...signedInStatus(),
          device: "unavailable",
          deviceNotes: "unreadable",
        },
      };
    case "ownership-notices":
      return { ...fullWorld(), ownershipNotices: SAMPLE_OWNERSHIP_NOTICES };
    case "new-version":
      return {
        ...fullWorld(),
        newVersion: { availableVersion: "1.2.0", installedVersion: "1.1.3" },
      };
  }
}

/** The screen that shows what the scene is about. */
export function firstScreen(scene: Scene): ShellView["screen"] {
  switch (scene) {
    case "full":
    case "empty-project":
    case "offline":
      return "chat";
    case "signed-out":
    case "empty":
    case "ownership-notices":
    case "new-version":
      return "home";
    case "signing-in":
    case "notes-unreadable":
      return "account";
  }
}
