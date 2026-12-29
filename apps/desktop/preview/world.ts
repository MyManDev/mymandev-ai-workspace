import type {
  AccountStatus,
  AgentRunView,
  AgentView,
  BlockedJoinRequestView,
  ChatMessageView,
  ChatPendingView,
  ClaimView,
  ConnectionStatus,
  DecisionView,
  DeviceView,
  GrantView,
  InvitationView,
  MountedRepository,
  NewDeviceNoticeView,
  NewVersionView,
  OwnershipNoticeView,
  OwnJoinRequestView,
  PendingJoinRequestView,
  PersonView,
  ProjectRepositoryView,
  ProviderConnectionItemView,
  RunningCommandView,
} from "../src/shared/ipc-contract.ts";

// Everything that the sample bridge knows. The states that the renderer
// follows are computed from it (`sample-bridge.ts`).

export interface SampleProject {
  readonly id: string;
  readonly name: string;
  /** What "Load older messages" brings, the oldest first. */
  readonly olderMessages: readonly ChatMessageView[];
  readonly messages: readonly ChatMessageView[];
  readonly pending: readonly ChatPendingView[];
  readonly agents: readonly AgentView[];
  readonly unfinishedRuns: readonly AgentRunView[];
  readonly finishedRuns: readonly AgentRunView[];
  readonly repositories: readonly ProjectRepositoryView[];
  /** The grants of all agents, also of those on another device. */
  readonly grants: readonly GrantView[];
  /** The newest first, the open ones and the closed ones. */
  readonly decisions: readonly DecisionView[];
}

export interface SampleWorkspace {
  readonly id: string;
  readonly name: string;
  readonly ownMemberId: string;
  readonly people: readonly PersonView[];
  readonly ownershipOffer: {
    readonly memberId: string;
    readonly expiresAt: string;
  } | null;
  readonly invitations: readonly InvitationView[];
  readonly pendingRequests: readonly PendingJoinRequestView[];
  readonly blockedRequests: readonly BlockedJoinRequestView[];
  readonly requestsPausedAt: string | null;
  readonly claims: readonly ClaimView[];
  readonly projects: readonly SampleProject[];
}

export interface World {
  /** Its revision and the one of `connection` are not used. */
  readonly account: AccountStatus;
  /** The connection while a device is signed in. */
  readonly connection: ConnectionStatus;
  readonly workspaces: readonly SampleWorkspace[];
  readonly selectedWorkspaceId: string | null;
  readonly openProjectId: string | null;
  readonly mounts: readonly MountedRepository[];
  readonly commands: readonly RunningCommandView[];
  readonly devices: readonly DeviceView[];
  readonly newDevices: readonly NewDeviceNoticeView[];
  readonly registrationLockedUntil: string | null;
  readonly lostDeviceAdvice: boolean;
  readonly providerConnections: readonly ProviderConnectionItemView[];
  readonly ownJoinRequests: readonly OwnJoinRequestView[];
  readonly ownershipNotices: readonly OwnershipNoticeView[];
  readonly newVersion: NewVersionView["notice"];
}

export function isSignedIn(world: World): boolean {
  return (
    world.account.account.kind === "signed_in" &&
    world.account.device === "signed_in"
  );
}

export function isConnected(world: World): boolean {
  return isSignedIn(world) && world.connection.state === "connected";
}

export function selectedWorkspace(world: World): SampleWorkspace | undefined {
  return isSignedIn(world)
    ? world.workspaces.find(({ id }) => id === world.selectedWorkspaceId)
    : undefined;
}

export function openProject(world: World): SampleProject | undefined {
  return selectedWorkspace(world)?.projects.find(
    ({ id }) => id === world.openProjectId,
  );
}

/** Whether the account is the owner or an admin of the workspace. */
export function managesPeople(workspace: SampleWorkspace): boolean {
  const own = workspace.people.find(
    ({ memberId }) => memberId === workspace.ownMemberId,
  );
  return own !== undefined && own.role !== "member";
}

export function changeWorkspace(
  world: World,
  workspaceId: string,
  change: (workspace: SampleWorkspace) => SampleWorkspace,
): World {
  return {
    ...world,
    workspaces: world.workspaces.map((workspace) =>
      workspace.id === workspaceId ? change(workspace) : workspace,
    ),
  };
}

export function changeProject(
  world: World,
  projectId: string,
  change: (project: SampleProject) => SampleProject,
): World {
  return {
    ...world,
    workspaces: world.workspaces.map((workspace) => ({
      ...workspace,
      projects: workspace.projects.map((project) =>
        project.id === projectId ? change(project) : project,
      ),
    })),
  };
}

let lastId = 0;

/** A new ID in the protocol's form, a lowercase UUIDv7. */
export function newId(): string {
  lastId += 1;
  return `0198c0de-0000-7000-8000-${lastId.toString(16).padStart(12, "0")}`;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function fromNow(ms: number): string {
  return new Date(Date.now() + ms).toISOString();
}

/** A time from now, in the past when the number is negative. */
export const inMinutes = (count: number) => fromNow(count * MINUTE_MS);
export const inHours = (count: number) => fromNow(count * HOUR_MS);
export const inDays = (count: number) => fromNow(count * DAY_MS);

/** Yesterday at a local time of day. */
export function yesterdayAt(hours: number, minutes: number): string {
  const time = new Date();
  time.setDate(time.getDate() - 1);
  time.setHours(hours, minutes, 0, 0);
  return time.toISOString();
}

export function emptyProject(name: string): SampleProject {
  return {
    id: newId(),
    name,
    olderMessages: [],
    messages: [],
    pending: [],
    agents: [],
    unfinishedRuns: [],
    finishedRuns: [],
    repositories: [],
    grants: [],
    decisions: [],
  };
}
