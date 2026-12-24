// The workspace service (#27, #28): the account's workspaces, the selected
// workspace with its people and projects, and the open project, in the main
// process. It reads them over HTTP with the account service's
// `readWorkspaceData` and keeps them current with the workspace's events.
// It sends no write: creating a workspace or a project goes through the
// account service (`creation-ipc.ts`, #95, D7), which adds a new workspace
// here with `addWorkspace`; a new project comes as `workspace.project.created`.
//
// - The list (`GET /workspaces`) loads whenever a signed-in device's
//   connection reaches `connected`, because account frames sent while it was
//   offline are lost. One load at a time; a trigger during a load makes its
//   answer stale and loads again. A failed load is retried with a backoff.
//   A load that the account service held back without sending it, because an
//   account action or a sign-in is open (`heldBack`), or whose answer such
//   an action overtook (`overtaken`), is no failed load: it changes nothing
//   that is shown, and goes as soon as reads go on (`onReadsResumed`). The
//   reload of the selected workspace follows the same rule.
// - The selection is kept in memory only. It defaults to the first workspace
//   of the list, the most recently claimed (decided on #27 on 2026-11-05).
//   Only the selected workspace is subscribed.
// - After each `workspace.subscribed` of the selected workspace, its view and
//   its projects are reloaded through the service's own resync gate, and
//   the events that arrived meanwhile are applied after the reload.
// - The selected workspace's people come from its view and follow the
//   membership events (#95, decision D3): each person's display name, role,
//   whether it is claimed, the GitHub login with the time it was last
//   verified, and whether it was removed. The user IDs are never kept.
// - The selected workspace's live ownership offer, its limit of unclaimed
//   people, and the time when its join requests were paused come from its
//   view (#95, D3). No workspace event reports an offer or its end, or a
//   pause or its end, so the account frames of an offer, and the people and
//   join request actions after an offer, its withdrawal, a pause, or a
//   resume, reload the view.
// - `workspace.member.erased` tells that an account was erased that has a
//   person in the selected workspace, active or former, or a blocked join
//   request, and carries nothing else (#545): the view and the projects
//   reload, so that no name or login from before the erasure stays here. The
//   reload waits a random time of at most `ERASED_RELOAD_DELAY_MS`, and any
//   other reload that begins first takes its place. The subscription stays,
//   and so does everything that a reload keeps: the selection, the open
//   project, and the status `ready`.
// - When the membership ends or the subscription is refused, the
//   subscription is dropped from the connection client, which would
//   otherwise send it again after every `auth.ok`, the list is reloaded, and
//   the first remaining workspace is selected.
// - The selected workspace's presence (#29) is the set of its people who are
//   online, by member ID: the snapshot of each `workspace.subscribed`, then
//   the `presence.changed` frames, which apply at once, also during a
//   reload. It is unknown before that frame and again from the end of the
//   subscription (a lost connection, a switch, the end of the membership, a
//   sign-out, another device) until the next one, so that no one shows
//   online from an earlier subscription. A removal's event takes the person
//   out of it. A change of it raises no revision of the state: only the
//   `onPresenceChange` listeners hear of it, so that presence does not
//   republish the views that follow the state.
//
// Nothing secret, no user ID, and no name reaches the state or a log; the
// logs are fixed text with a failure code at most.
import {
  MAX_ANSWER_LIST_ITEMS,
  type MemberId,
  type MemberRole,
  type PresenceStatus,
  type ProjectId,
  type ProjectListResponse,
  type ReceivedServerEvent,
  type WorkspaceId,
  type WorkspaceListResponse,
  type WorkspaceMember,
  type WorkspaceViewResponse,
} from "@mymandev/protocol";
import type { AccountStatus } from "../../shared/ipc-contract.ts";
import type { AccountService } from "../account.ts";
import type {
  WorkspaceReadFailure,
  WorkspaceReadResult,
} from "../api-reads.ts";
import type { ConnectionClient, ServerMessage } from "../connection/client.ts";
import { isHeldBack } from "../held-back-reads.ts";
import { heldDevice } from "../held-device.ts";
import type { ScheduleTimer } from "../runtime.ts";
import { createResyncGate } from "./resync.ts";

/** The first delay after a failed load; it doubles with each failure. */
export const WORKSPACE_RETRY_BASE_MS = 2_000;
/** The longest delay after a failed load. */
export const WORKSPACE_RETRY_MAX_MS = 60_000;
/**
 * The delay after `rate_limited`. The reads do not read `Retry-After`, so
 * the wait is fixed (the API reads, decided on 2026-11-05).
 */
export const RATE_LIMITED_RETRY_MS = 60_000;

/**
 * How long the reload that `workspace.member.erased` asks for waits: a
 * random time between half of it and all of it, as the connection client
 * waits before it connects again. Every open desktop of the workspace gets
 * the event at the same moment, and an operator can erase several accounts
 * in a row, so the wait spreads the reads and merges the events into one
 * reload (#545).
 */
export const ERASED_RELOAD_DELAY_MS = 5_000;

/** The name shown for a person that the selected workspace does not hold. */
export const UNKNOWN_MEMBER_NAME = "Unknown person";

/**
 * The most people that the selected workspace's presence holds as online:
 * the most that the snapshot of `workspace.subscribed` lists (the
 * protocol's `MAX_ANSWER_LIST_ITEMS`), so that frames cannot grow it
 * without end. A `presence.changed` that would add one more is dropped.
 * The server sends a person's `presence.changed` only when their status
 * changes, so a person left out, by a dropped `online` frame or by a
 * snapshot cut at the limit, shows as offline until they go offline and
 * come back while there is room, or until the next subscription's snapshot
 * lists them.
 */
export const MAX_ONLINE_MEMBERS = MAX_ANSWER_LIST_ITEMS;

/**
 * The delay before the retry after `attempt` failures in a row (from 0):
 * `RATE_LIMITED_RETRY_MS` after `rate_limited`, otherwise
 * min(`WORKSPACE_RETRY_MAX_MS`, `WORKSPACE_RETRY_BASE_MS` x 2^attempt).
 */
export function workspaceRetryDelayMs(
  attempt: number,
  reason: WorkspaceReadFailure,
): number {
  if (reason === "rate_limited") {
    return RATE_LIMITED_RETRY_MS;
  }
  return Math.min(
    WORKSPACE_RETRY_MAX_MS,
    WORKSPACE_RETRY_BASE_MS * 2 ** Math.min(attempt, 30),
  );
}

/**
 * - `signed_out`: no signed-in device with a ready key; the state is empty.
 * - `loading`: the list, or the selected workspace's people and projects,
 *   have not loaded yet for this device.
 * - `ready`: the list loaded, and so did the selected workspace, if any.
 *   It stays `ready` during later reloads, which `gateLive` reports.
 * - `unavailable`: the last load of the list or of the selected workspace
 *   failed; a retry waits, or, after a failure while offline, the next
 *   connection loads again. `problem` holds the failure. What was loaded
 *   before stays.
 */
export type WorkspaceServiceStatus =
  "signed_out" | "loading" | "ready" | "unavailable";

export interface WorkspaceSummary {
  readonly id: WorkspaceId;
  readonly name: string;
}

export interface ProjectSummary {
  readonly id: ProjectId;
  readonly name: string;
  readonly createdByMemberId: MemberId;
}

/** The GitHub account that claimed a person, as the service keeps it. */
export interface PersonIdentity {
  readonly login: string;
  /** When the login was last verified, an ISO 8601 time in UTC. */
  readonly verifiedAt: string;
}

/**
 * A person of the selected workspace (ADR 0014, "People and roles"), as the
 * service keeps it: never the user ID of the account that claimed it.
 */
export interface PersonState {
  readonly id: MemberId;
  readonly displayName: string;
  readonly role: MemberRole;
  /** Whether an account claimed the person. */
  readonly claimed: boolean;
  /**
   * The GitHub login of the account that claimed the person; null while it
   * is unclaimed, and for a former member whose account's data was erased.
   */
  readonly identity: PersonIdentity | null;
  /** When the person was removed or left; null while it is active. */
  readonly removedAt: string | null;
}

/**
 * The live ownership offer of the selected workspace (ADR 0014, "Removal
 * and ownership"), as the service keeps it: the target and when the offer
 * expires. An offer past `expiresAt` is no offer.
 */
export interface OwnershipOfferState {
  readonly memberId: MemberId;
  /** An ISO 8601 time in UTC. */
  readonly expiresAt: string;
}

/** The service's state. Every value is frozen. */
export interface WorkspaceState {
  /**
   * Grows by one with every change, also when only `gateLive`,
   * `memberName`, or `people` would answer differently. A change of
   * `onlineMemberIds` alone does not raise it; see `onPresenceChange`.
   */
  readonly revision: number;
  readonly status: WorkspaceServiceStatus;
  /** Only with `unavailable`. */
  readonly problem?: WorkspaceReadFailure;
  /** In the server's order, the most recently claimed first. */
  readonly workspaces: readonly WorkspaceSummary[];
  readonly selectedWorkspaceId: WorkspaceId | null;
  /** The selected workspace's projects, the oldest first. */
  readonly projects: readonly ProjectSummary[];
  readonly openProjectId: ProjectId | null;
}

/** The part of the account service that the workspace service uses. */
export type WorkspaceAccount = Pick<
  AccountService,
  "status" | "onStatusChange" | "onReadsResumed" | "readWorkspaceData"
>;

/** The part of the connection client that the workspace service uses. */
export type WorkspaceConnection = Pick<
  ConnectionClient,
  | "status"
  | "onStatusChange"
  | "onMessage"
  | "subscribeWorkspace"
  | "unsubscribeWorkspace"
>;

export interface WorkspaceServiceOptions {
  readonly account: WorkspaceAccount;
  readonly connection: WorkspaceConnection;
  /** Defaults to `setTimeout`. */
  readonly scheduleTimer?: ScheduleTimer;
  /** A number from 0 to below 1; defaults to `Math.random`. */
  readonly random?: () => number;
  /**
   * Receives fixed messages with a failure code at most, never a name or an
   * ID. An error that it throws is ignored.
   */
  readonly log?: (message: string) => void;
}

export interface WorkspaceService {
  /** The current state. */
  readonly state: () => WorkspaceState;
  /** Calls `listener` after every change. The result removes the listener. */
  readonly onChange: (listener: (state: WorkspaceState) => void) => () => void;
  /**
   * Selects a workspace of the list and subscribes to it instead of the
   * previous one; the open project closes. False for a workspace that the
   * list does not hold. Selecting the selected workspace changes nothing.
   */
  readonly select: (workspaceId: WorkspaceId) => boolean;
  /**
   * Opens a project of the selected workspace, or closes the open one with
   * null. False for a project that the selected workspace does not hold.
   */
  readonly openProject: (projectId: ProjectId | null) => boolean;
  /**
   * The display name of a person of the selected workspace, also of a former
   * member, for a chat message's author; `UNKNOWN_MEMBER_NAME` for a person
   * that it does not hold.
   */
  readonly memberName: (memberId: MemberId) => string;
  /**
   * The people of the selected workspace, former members included, as a
   * frozen list: in the order of the last reload, which is the server's,
   * with the people that events added since at the end. Empty until the
   * selected workspace's view has loaded. The people screen reads it.
   */
  readonly people: () => readonly PersonState[];
  /**
   * The people of the selected workspace who are online (#29), by member ID,
   * as a frozen list: the snapshot of its last `workspace.subscribed`, cut
   * to `MAX_ONLINE_MEMBERS`, with the `presence.changed` frames since. Null
   * while the presence is unknown: until that frame, and from the end of
   * the subscription (a lost connection, a switch, the end of the
   * membership, a sign-out, another device, `close`) until the next one. It
   * may name a person that `people` does not hold yet, such as one whose
   * claim waits for a reload; the removal of a person takes it out. The
   * people screen reads it.
   */
  readonly onlineMemberIds: () => readonly MemberId[] | null;
  /**
   * Calls `listener` once after each entry point that changed what
   * `onlineMemberIds` answers, also when nothing else changed. Such a
   * change raises no revision of the state and calls no `onChange`
   * listener, so that presence does not republish the views that follow
   * the state. The result removes the listener.
   */
  readonly onPresenceChange: (listener: () => void) => () => void;
  /**
   * The selected workspace's live ownership offer from its last reload, or
   * null: none, or not loaded yet. A transfer to its target and the
   * target's removal end it at once; an offer, its withdrawal, and its
   * expiry show after the next reload, which the account frames of the
   * offer (the target's and the owner's) and `reload` begin. It may be past
   * its `expiresAt`.
   */
  readonly ownershipOffer: () => OwnershipOfferState | null;
  /**
   * How many active unclaimed people the selected workspace may hold, from
   * its last reload, or null until it loaded.
   */
  readonly unclaimedMemberLimit: () => number | null;
  /**
   * When new join requests to the selected workspace were paused, from its
   * last reload, as an ISO 8601 time in UTC; null while they are accepted
   * and until it loaded. No event reports a pause or its end, so it shows
   * after the next reload, which the join request actions begin after a
   * pause and a resume (`reload`).
   */
  readonly joinRequestsPausedAt: () => string | null;
  /**
   * Reloads the selected workspace's view and projects through the resync
   * gate, for a change that no workspace event reports, such as an
   * ownership offer or its withdrawal. Requests are merged: while a reload
   * is open, one more follows when it answers, however often this is
   * called, and while a retry waits out its backoff, the retry reads the
   * change. True when the workspace is read again; false, with nothing
   * read, for another workspace, and while it is not subscribed, because
   * the next `workspace.subscribed` reloads it anyway.
   */
  readonly reload: (workspaceId: WorkspaceId) => boolean;
  /**
   * Loads the workspace list again, for a membership that no account frame
   * reports, such as one that an accepted invitation began (#95). It is
   * merged with the other triggers of the list: a load on its way drops its
   * answer and loads again. False, with nothing read, without a signed-in
   * device.
   */
  readonly reloadList: () => boolean;
  /**
   * Adds a workspace that the account created (#95, D7) to the list at
   * once, from the API's confirmed answer, with the account's own person in
   * it, and loads the list again, like `reloadList`. No account frame or
   * workspace event reports a new workspace. It goes first, because the list
   * holds the most recently claimed workspace first and the creator's person
   * is claimed at the create; a list that holds it already keeps its place.
   * The selection does not change. False, with nothing changed, without a
   * signed-in device.
   */
  readonly addWorkspace: (
    workspace: WorkspaceSummary,
    ownMemberId: MemberId,
  ) => boolean;
  /**
   * Whether `workspaceId` is the selected workspace, subscribed, and
   * reloaded since its last `workspace.subscribed`, with no reload open. The
   * chat and agent services and the development switch send events for a
   * workspace only while this holds.
   */
  readonly gateLive: (workspaceId: WorkspaceId) => boolean;
  /** The selected workspace, or null. */
  readonly selectedWorkspaceId: () => WorkspaceId | null;
  /**
   * The account's own person in a workspace of the list, from the list's
   * answer, or null for a workspace that the list does not hold. The
   * development switch checks an agent's owner with it, and the people
   * screen marks the account's own person.
   */
  readonly ownMemberId: (workspaceId: WorkspaceId) => MemberId | null;
  /**
   * Whether the list answered since this device signed in. It stays true
   * during later loads and after a failed one, which keep what was loaded,
   * and is false after a sign-out or another device. Until then
   * `ownMemberId` knows at most a workspace that `addWorkspace` added, so
   * the repository links fail closed (#302).
   */
  readonly listLoaded: () => boolean;
  /**
   * The role of the account's own person in a workspace of the list, from
   * the list's last answer, or null for a workspace that it does not hold,
   * also one that `addWorkspace` added until the list holds it. It is the
   * role when the list loaded: a role change in the selected workspace
   * changes `people` and not this, and the other workspaces are not
   * subscribed, so no event reaches them. The claim marks of the other
   * workspaces (#271) read their claims with it.
   */
  readonly ownRole: (workspaceId: WorkspaceId) => MemberRole | null;
  /**
   * Grows by one with every answer of the list that loads, also one that
   * holds the same workspaces, and with every sign-out and every other
   * device, so that a reader knows when the list was read again: on every
   * `connected` of a signed-in device, among others. 0 before the first.
   */
  readonly listGeneration: () => number;
  /** Stops listening and cancels the timers, for the quit. */
  readonly close: () => void;
}

const WORKSPACE_EVENT_TYPES = Object.freeze([
  "workspace.member.defined",
  "workspace.member.claimed",
  "workspace.member.renamed",
  "workspace.member.removed",
  "workspace.member.role_changed",
  "workspace.ownership.transferred",
  "workspace.member.erased",
  "workspace.project.created",
  "workspace.project.renamed",
] as const);
type WorkspaceEventType = (typeof WORKSPACE_EVENT_TYPES)[number];
const workspaceEventTypes: ReadonlySet<string> = new Set(WORKSPACE_EVENT_TYPES);

/** The events that this service applies. */
export type WorkspaceEvent = Extract<
  ReceivedServerEvent,
  { type: WorkspaceEventType }
>;

function isWorkspaceEvent(event: ReceivedServerEvent): event is WorkspaceEvent {
  return workspaceEventTypes.has(event.type);
}

function projectSummary(project: {
  readonly id: ProjectId;
  readonly name: string;
  readonly createdByMemberId: MemberId;
}): ProjectSummary {
  return Object.freeze({
    id: project.id,
    name: project.name,
    createdByMemberId: project.createdByMemberId,
  });
}

/** A person of the protocol as the service keeps it, without the user ID. */
function personState(member: WorkspaceMember): PersonState {
  return Object.freeze({
    id: member.id,
    displayName: member.displayName,
    role: member.role,
    claimed: member.userId !== null,
    identity:
      member.identity === null
        ? null
        : Object.freeze({
            login: member.identity.login,
            verifiedAt: member.identity.verifiedAt,
          }),
    removedAt: member.removedAt,
  });
}

function samePerson(held: PersonState, next: PersonState): boolean {
  return (
    held.displayName === next.displayName &&
    held.role === next.role &&
    held.claimed === next.claimed &&
    held.removedAt === next.removedAt &&
    held.identity?.login === next.identity?.login &&
    held.identity?.verifiedAt === next.identity?.verifiedAt
  );
}

function scheduleWithSetTimeout(
  callback: () => void,
  delayMs: number,
): () => void {
  const handle = setTimeout(callback, delayMs);
  return () => clearTimeout(handle);
}

const NO_WORKSPACES: readonly WorkspaceSummary[] = Object.freeze([]);
const NO_PROJECTS: readonly ProjectSummary[] = Object.freeze([]);
const NO_PEOPLE: readonly PersonState[] = Object.freeze([]);

export function createWorkspaceService(
  options: WorkspaceServiceOptions,
): WorkspaceService {
  const { account, connection } = options;
  const schedule = options.scheduleTimer ?? scheduleWithSetTimeout;
  const random = options.random ?? (() => Math.random());

  function log(message: string): void {
    try {
      options.log?.(message);
    } catch {
      // A failing log changes nothing.
    }
  }

  let closed = false;
  /** The device that the service works for, compared only; see `heldDevice`. */
  let device: string | null = null;
  /** Changes with every reset, so that an answer for an earlier device is dropped. */
  let epoch = 0;
  let connected = false;
  /**
   * How often reads went on after one was held back (`onReadsResumed`), so
   * that a load whose held-back answer comes after that does not wait.
   */
  let resumes = 0;

  let workspaces = NO_WORKSPACES;
  /** The account's own person in each listed workspace. */
  let ownMembers = new Map<WorkspaceId, MemberId>();
  /** Its role in each listed workspace, from the list's last answer. */
  let ownRoles = new Map<WorkspaceId, MemberRole>();
  /** See `listGeneration`. */
  let listGeneration = 0;
  let listLoaded = false;
  let listProblem: WorkspaceReadFailure | null = null;
  let listInFlight = false;
  /** A trigger arrived during the load: its answer is stale. */
  let listAgain = false;
  let listAttempt = 0;
  let cancelListRetry: (() => void) | null = null;
  /** The last load was held back and waits for `onReadsResumed`. */
  let listHeldBack = false;
  /**
   * Workspaces that refused the subscription. They are never selected by
   * default, so that a list that still holds one does not subscribe to it
   * again and again; the person can still select it. A list without one
   * drops it, so that a later listing, a new membership, counts again.
   */
  const refused = new Set<WorkspaceId>();

  let selected: WorkspaceId | null = null;
  const gate = createResyncGate<WorkspaceEvent>({
    sizeOf: (event) => Buffer.byteLength(JSON.stringify(event), "utf8"),
  });
  let viewLoaded = false;
  let viewProblem: WorkspaceReadFailure | null = null;
  let viewAttempt = 0;
  let cancelViewRetry: (() => void) | null = null;
  /** The last reload was held back and waits for `onReadsResumed`. */
  let viewHeldBack = false;
  /**
   * The wait before the reload that `workspace.member.erased` asked for.
   * Unlike `cancelViewRetry` it holds back no other reload.
   */
  let cancelErasedWait: (() => void) | null = null;
  /**
   * `reload` was asked while a reload was open, whose answer may be older
   * than the change: one more reload follows that answer.
   */
  let reloadAgain = false;
  /**
   * Each person of the selected workspace, former members included, in the
   * order of the last reload, with the people that events added since at
   * the end. Never a user ID.
   */
  let members = new Map<MemberId, PersonState>();
  /** The frozen list of `members` for `people`, or null after a change. */
  let peopleList: readonly PersonState[] | null = NO_PEOPLE;
  /**
   * The selected workspace's people who are online, or null while the
   * presence is unknown; see `onlineMemberIds`. Only member IDs.
   */
  let online: Set<MemberId> | null = null;
  /** The frozen list of `online` for `onlineMemberIds`, or null after a change. */
  let onlineList: readonly MemberId[] | null = null;
  let ownershipOffer: OwnershipOfferState | null = null;
  let unclaimedMemberLimit: number | null = null;
  let joinRequestsPausedAt: string | null = null;
  let projects = NO_PROJECTS;
  let openProjectId: ProjectId | null = null;

  let revision = 0;
  let dirty = false;
  /** Whether `onlineMemberIds` changed since the last `flush`. */
  let presenceDirty = false;
  let current = buildState();
  const listeners = new Set<(state: WorkspaceState) => void>();
  const presenceListeners = new Set<() => void>();

  function buildState(): WorkspaceState {
    const base = {
      revision,
      workspaces,
      selectedWorkspaceId: selected,
      projects,
      openProjectId,
    };
    if (device === null) {
      return Object.freeze({ ...base, status: "signed_out" });
    }
    const problem = listProblem ?? viewProblem;
    if (problem !== null) {
      return Object.freeze({ ...base, status: "unavailable", problem });
    }
    const loading = !listLoaded || (selected !== null && !viewLoaded);
    return Object.freeze({ ...base, status: loading ? "loading" : "ready" });
  }

  function touch(): void {
    dirty = true;
  }

  /** The presence changed: for the `onPresenceChange` listeners only. */
  function touchPresence(): void {
    presenceDirty = true;
  }

  function flush(): void {
    if (closed) {
      return;
    }
    if (dirty) {
      dirty = false;
      revision += 1;
      const state = buildState();
      current = state;
      for (const listener of [...listeners]) {
        // A listener that changed the state again has notified everyone of
        // the newer state already.
        if (current !== state) {
          break;
        }
        try {
          listener(state);
        } catch {
          log("A workspace state listener failed.");
        }
      }
    }
    // Also when nothing else changed. A nested flush, of an entry point
    // that a state listener called, may have taken the flag already.
    if (presenceDirty && !closed) {
      presenceDirty = false;
      for (const listener of [...presenceListeners]) {
        try {
          listener();
        } catch {
          log("A presence listener failed.");
        }
      }
    }
  }

  /** Runs one entry point and then publishes what it changed. */
  function run<T>(action: () => T): T {
    try {
      return action();
    } finally {
      flush();
    }
  }

  function stopListRetry(): void {
    cancelListRetry?.();
    cancelListRetry = null;
    listHeldBack = false;
  }

  /**
   * Ends every wait for a reload of the selected workspace: one begins now
   * or is scheduled anew, or the subscription ended.
   */
  function stopViewRetry(): void {
    cancelViewRetry?.();
    cancelViewRetry = null;
    viewHeldBack = false;
    cancelErasedWait?.();
    cancelErasedWait = null;
  }

  function endSubscription(): void {
    gate.end();
    stopViewRetry();
    forgetPresence();
    touch();
  }

  // The presence.

  /**
   * The presence is unknown until the next `workspace.subscribed`, so that
   * no one shows online from an ended subscription.
   */
  function forgetPresence(): void {
    if (online !== null) {
      online = null;
      onlineList = null;
      touchPresence();
    }
  }

  /** The snapshot of `workspace.subscribed` replaces what was held. */
  function presenceSubscribed(onlineMemberIds: readonly MemberId[]): void {
    online = new Set(onlineMemberIds.slice(0, MAX_ONLINE_MEMBERS));
    onlineList = null;
    touchPresence();
  }

  /**
   * Applies a person's new status, only while the presence is known: before
   * the subscription's `workspace.subscribed`, its snapshot tells. A status
   * that the set holds already changes nothing.
   */
  function presenceChanged(memberId: MemberId, status: PresenceStatus): void {
    if (online === null) {
      return;
    }
    if (status === "online") {
      if (online.has(memberId) || online.size >= MAX_ONLINE_MEMBERS) {
        return;
      }
      online.add(memberId);
    } else if (!online.delete(memberId)) {
      return;
    }
    onlineList = null;
    touchPresence();
  }

  /** Forgets everything: a sign-out, or another device. */
  function reset(): void {
    epoch += 1;
    stopListRetry();
    stopViewRetry();
    if (selected !== null) {
      connection.unsubscribeWorkspace(selected);
    }
    gate.end();
    workspaces = NO_WORKSPACES;
    ownMembers = new Map();
    ownRoles = new Map();
    listGeneration += 1;
    listLoaded = false;
    listProblem = null;
    listInFlight = false;
    listAgain = false;
    listAttempt = 0;
    refused.clear();
    selected = null;
    clearWorkspaceData();
    touch();
  }

  function clearWorkspaceData(): void {
    reloadAgain = false;
    viewLoaded = false;
    viewProblem = null;
    viewAttempt = 0;
    members = new Map();
    peopleList = NO_PEOPLE;
    forgetPresence();
    ownershipOffer = null;
    unclaimedMemberLimit = null;
    joinRequestsPausedAt = null;
    projects = NO_PROJECTS;
    openProjectId = null;
  }

  function listed(workspaceId: WorkspaceId): boolean {
    return workspaces.some((workspace) => workspace.id === workspaceId);
  }

  function defaultWorkspace(): WorkspaceId | null {
    return (
      workspaces.find((workspace) => !refused.has(workspace.id))?.id ?? null
    );
  }

  /** Subscribes to `workspaceId` instead of the selected workspace. */
  function selectWorkspace(workspaceId: WorkspaceId | null): void {
    if (workspaceId === selected) {
      return;
    }
    if (selected !== null) {
      connection.unsubscribeWorkspace(selected);
    }
    gate.end();
    stopViewRetry();
    clearWorkspaceData();
    selected = workspaceId;
    if (workspaceId !== null) {
      // Sent at once while connected, otherwise after the next `auth.ok`.
      connection.subscribeWorkspace(workspaceId);
    }
    touch();
  }

  // The list.

  function loadList(): void {
    if (closed || device === null) {
      return;
    }
    stopListRetry();
    if (listInFlight) {
      listAgain = true;
      return;
    }
    listInFlight = true;
    const at = epoch;
    const resumesBefore = resumes;
    account.readWorkspaceData("listWorkspaces", {}).then(
      (result) => run(() => listAnswered(at, resumesBefore, result)),
      () =>
        run(() =>
          listAnswered(at, resumesBefore, { ok: false, reason: "unavailable" }),
        ),
    );
  }

  function listAnswered(
    at: number,
    resumesBefore: number,
    result: WorkspaceReadResult<WorkspaceListResponse>,
  ): void {
    if (closed || at !== epoch) {
      return;
    }
    listInFlight = false;
    if (listAgain) {
      listAgain = false;
      loadList();
      return;
    }
    if (isHeldBack(result)) {
      // Held back or overtaken: not a failed load. Offline, the next
      // `connected` loads anyway.
      listHeldBack = connected;
      if (resumes !== resumesBefore) {
        loadHeldBack();
      }
      return;
    }
    if (!result.ok) {
      listProblem = result.reason;
      touch();
      log(`The workspace list did not load (${result.reason}).`);
      const delay = workspaceRetryDelayMs(listAttempt, result.reason);
      listAttempt += 1;
      if (connected) {
        // Offline, the next `connected` loads anyway.
        cancelListRetry = schedule(() => {
          run(() => {
            cancelListRetry = null;
            loadList();
          });
        }, delay);
      }
      return;
    }
    listAttempt = 0;
    listProblem = null;
    listLoaded = true;
    workspaces = Object.freeze(
      result.value.workspaces.map(({ workspace }) =>
        Object.freeze({ id: workspace.id, name: workspace.name }),
      ),
    );
    ownMembers = new Map(
      result.value.workspaces.map(({ workspace, member }) => [
        workspace.id,
        member.id,
      ]),
    );
    ownRoles = new Map(
      result.value.workspaces.map(({ workspace, member }) => [
        workspace.id,
        member.role,
      ]),
    );
    listGeneration += 1;
    // A refused workspace that the list no longer holds is forgotten, so
    // that a later listing, a new membership, is selected by default again.
    // One that the list still holds stays refused, so that it is not
    // subscribed to in a loop.
    for (const workspaceId of [...refused]) {
      if (!listed(workspaceId)) {
        refused.delete(workspaceId);
      }
    }
    touch();
    if (selected === null || !listed(selected)) {
      selectWorkspace(defaultWorkspace());
    }
  }

  // The selected workspace's people and projects.

  function startReload(generation: number): void {
    const workspaceId = selected;
    if (workspaceId === null) {
      return;
    }
    stopViewRetry();
    // This reload reads every change made so far.
    reloadAgain = false;
    touch();
    const at = epoch;
    const resumesBefore = resumes;
    Promise.all([
      account.readWorkspaceData("getWorkspace", { workspaceId }),
      account.readWorkspaceData("listProjects", { workspaceId }),
    ]).then(
      ([view, list]) =>
        run(() =>
          reloadAnswered(
            at,
            workspaceId,
            generation,
            resumesBefore,
            view,
            list,
          ),
        ),
      () =>
        run(() =>
          reloadAnswered(
            at,
            workspaceId,
            generation,
            resumesBefore,
            { ok: false, reason: "unavailable" },
            { ok: false, reason: "unavailable" },
          ),
        ),
    );
  }

  function reloadAnswered(
    at: number,
    workspaceId: WorkspaceId,
    generation: number,
    resumesBefore: number,
    view: WorkspaceReadResult<WorkspaceViewResponse>,
    list: WorkspaceReadResult<ProjectListResponse>,
  ): void {
    if (closed || at !== epoch || workspaceId !== selected) {
      return;
    }
    const failed = [view, list].filter((result) => !result.ok);
    if (failed.length > 0 && failed.every(isHeldBack)) {
      // Held back or overtaken, as for the list. The events keep waiting in
      // the gate.
      if (gate.reloadFailed(generation)) {
        viewHeldBack = true;
        if (resumes !== resumesBefore) {
          loadHeldBack();
        }
      }
      return;
    }
    if (
      !view.ok ||
      !list.ok ||
      view.value.workspace.id !== workspaceId ||
      list.value.projects.some((project) => project.workspaceId !== workspaceId)
    ) {
      // A read that was held back or overtaken beside one that failed gives
      // no reason.
      const reason =
        !view.ok && !isHeldBack(view)
          ? view.reason
          : !list.ok
            ? list.reason
            : "failed";
      if (!gate.reloadFailed(generation)) {
        return;
      }
      viewProblem = reason;
      touch();
      log(`The selected workspace did not load (${reason}).`);
      if (reason === "not_found") {
        // Most likely the membership ended; the list tells.
        loadList();
      }
      scheduleReload(workspaceRetryDelayMs(viewAttempt, reason));
      viewAttempt += 1;
      return;
    }
    const events = gate.reloaded(generation);
    if (events === null) {
      return;
    }
    members = new Map(
      view.value.members.map((member) => [member.id, personState(member)]),
    );
    peopleList = null;
    const offer = view.value.ownershipOffer;
    ownershipOffer =
      offer === null
        ? null
        : Object.freeze({
            memberId: offer.memberId,
            expiresAt: offer.expiresAt,
          });
    unclaimedMemberLimit = view.value.maxUnclaimedMembers;
    joinRequestsPausedAt = view.value.joinRequestsPausedAt;
    projects = Object.freeze(list.value.projects.map(projectSummary));
    for (const event of events) {
      // The reload is newer than an event that it already holds, and an
      // event that names something unknown here cannot be resolved by
      // another reload, so it is skipped.
      applyEvent(event);
    }
    viewLoaded = true;
    viewProblem = null;
    viewAttempt = 0;
    closeVanishedProject();
    touch();
    if (reloadAgain) {
      startReload(gate.begin("all").generation);
    }
  }

  /** Begins a reload after `delayMs`, unless the workspace changed. */
  function scheduleReload(delayMs: number): void {
    stopViewRetry();
    const workspaceId = selected;
    cancelViewRetry = schedule(() => {
      run(() => {
        cancelViewRetry = null;
        const state = gate.state();
        if (
          workspaceId === selected &&
          (state === "failed" || state === "overflowed")
        ) {
          startReload(gate.begin("all").generation);
        }
      });
    }, delayMs);
  }

  /**
   * Reloads the selected workspace after a random wait (`random`), once for
   * all the calls until then; see `ERASED_RELOAD_DELAY_MS`.
   */
  function scheduleErasedReload(): void {
    const workspaceId = selected;
    if (workspaceId === null || cancelErasedWait !== null) {
      return;
    }
    const half = ERASED_RELOAD_DELAY_MS / 2;
    cancelErasedWait = schedule(
      () => {
        run(() => {
          cancelErasedWait = null;
          reloadSelected(workspaceId);
        });
      },
      Math.round(half + random() * half),
    );
  }

  function closeVanishedProject(): void {
    if (
      openProjectId !== null &&
      !projects.some((project) => project.id === openProjectId)
    ) {
      openProjectId = null;
    }
  }

  // The events.

  /**
   * Keeps `person`, in its place when it is held and at the end otherwise,
   * and touches the state only when it changes.
   */
  function setPerson(person: PersonState): void {
    const held = members.get(person.id);
    if (held !== undefined && samePerson(held, person)) {
      return;
    }
    members.set(person.id, person);
    peopleList = null;
    touch();
  }

  /** Changes a held person; false when the workspace does not hold it. */
  function changePerson(
    memberId: MemberId,
    change: Partial<Pick<PersonState, "displayName" | "role" | "removedAt">>,
  ): boolean {
    const held = members.get(memberId);
    if (held === undefined) {
      return false;
    }
    setPerson(Object.freeze({ ...held, ...change }));
    return true;
  }

  /** Ends the held ownership offer when it names `memberId`. */
  function endOfferTo(memberId: MemberId): void {
    if (ownershipOffer?.memberId === memberId) {
      ownershipOffer = null;
      touch();
    }
  }

  /**
   * Applies one event. Every event sets the state that it reports, so
   * applying one again changes nothing. False, with nothing changed, when it
   * names a person or a project that the workspace does not hold. A removed
   * person stays as a former member with their name and role. An erasure
   * reports no state: it asks for a reload, also when it waited during one,
   * whose answer may be older than the erasure.
   *
   * The removal of an offer's target and the transfer to it end the held
   * offer, because an offer names an active person who is not the owner. A
   * removed person never becomes active again, so a replayed removal never
   * ends a newer offer. A replayed transfer can: when the ownership went to
   * the target and back, and the target got a new offer, all while one
   * reload was open. The offer then shows again after the next reload.
   *
   * The replay rule: `defined` is the first event of a person's life, and a
   * claim happens once, so `defined` for a person that the service holds,
   * and `claimed` for a person held as claimed, can only be replays, for
   * example events that waited during a reload whose answer is newer. They
   * change nothing, so a replay never undoes a removal, a role change, a
   * rename, a newer verification of the login, or the erasure of a former
   * member's account. A claim of a held unclaimed person, or of a person
   * that the service does not hold, sets the whole person from the event.
   */
  function applyEvent(event: WorkspaceEvent): boolean {
    switch (event.type) {
      case "workspace.member.defined":
        if (!members.has(event.payload.member.id)) {
          setPerson(personState(event.payload.member));
        }
        return true;
      case "workspace.member.claimed":
        if (members.get(event.payload.member.id)?.claimed !== true) {
          setPerson(personState(event.payload.member));
        }
        return true;
      case "workspace.member.renamed":
        return changePerson(event.payload.memberId, {
          displayName: event.payload.displayName,
        });
      case "workspace.member.removed":
        // A removed person is offline: the API ended their subscriptions.
        // That holds also for a person that the workspace does not hold.
        presenceChanged(event.payload.memberId, "offline");
        if (!members.has(event.payload.memberId)) {
          return false;
        }
        endOfferTo(event.payload.memberId);
        return changePerson(event.payload.memberId, {
          removedAt: event.payload.removedAt,
        });
      case "workspace.member.role_changed":
        return changePerson(event.payload.memberId, {
          role: event.payload.role,
        });
      case "workspace.ownership.transferred": {
        const { previousOwnerMemberId, ownerMemberId } = event.payload;
        if (
          !members.has(previousOwnerMemberId) ||
          !members.has(ownerMemberId)
        ) {
          return false;
        }
        // The transfer demotes the owner to admin and promotes the target.
        changePerson(previousOwnerMemberId, { role: "admin" });
        changePerson(ownerMemberId, { role: "owner" });
        endOfferTo(ownerMemberId);
        return true;
      }
      case "workspace.member.erased":
        scheduleErasedReload();
        return true;
      case "workspace.project.created": {
        const project = projectSummary(event.payload.project);
        const held = projects.find((entry) => entry.id === project.id);
        if (
          held?.name === project.name &&
          held.createdByMemberId === project.createdByMemberId
        ) {
          return true;
        }
        touch();
        projects = Object.freeze(
          projects.some((held) => held.id === project.id)
            ? projects.map((held) => (held.id === project.id ? project : held))
            : [...projects, project],
        );
        return true;
      }
      case "workspace.project.renamed": {
        const { projectId, name } = event.payload;
        const held = projects.find((entry) => entry.id === projectId);
        if (held === undefined) {
          return false;
        }
        if (held.name === name) {
          return true;
        }
        projects = Object.freeze(
          projects.map((held) =>
            held.id === projectId ? Object.freeze({ ...held, name }) : held,
          ),
        );
        touch();
        return true;
      }
    }
  }

  function eventReceived(event: ReceivedServerEvent): void {
    if (!isWorkspaceEvent(event) || event.workspaceId !== selected) {
      return;
    }
    switch (gate.push(event)) {
      case "apply":
        if (!applyEvent(event)) {
          // Something was missed: the workspace reloads.
          startReload(gate.begin("all").generation);
        }
        return;
      case "overflowed":
        log("Too many workspace events waited; the workspace reloads.");
        scheduleReload(workspaceRetryDelayMs(viewAttempt, "unavailable"));
        viewAttempt += 1;
        return;
      case "buffered":
      case "dropped":
      case "ignored":
        return;
    }
  }

  // The frames.

  /** Reloads the selected workspace while it is subscribed; see `reload`. */
  function reloadSelected(workspaceId: WorkspaceId): boolean {
    const state = gate.state();
    if (workspaceId !== selected || state === "inactive") {
      return false;
    }
    if (state === "reloading") {
      // The open reload may have read before the change.
      reloadAgain = true;
      return true;
    }
    if (cancelViewRetry !== null || viewHeldBack) {
      // A failed reload or an overflow waits out its backoff, also the
      // wait after `rate_limited`, and one that was held back waits until
      // reads go on; it then reads everything.
      return true;
    }
    startReload(gate.begin("all").generation);
    return true;
  }

  /**
   * The membership ended or the subscription was refused: the subscription
   * leaves the connection client's set, so that it is not sent again after
   * the next `auth.ok`. For the selected workspace, the first remaining one
   * is selected. The list then reloads.
   */
  function membershipLost(workspaceId: WorkspaceId): void {
    connection.unsubscribeWorkspace(workspaceId);
    ownMembers.delete(workspaceId);
    ownRoles.delete(workspaceId);
    if (listed(workspaceId)) {
      workspaces = Object.freeze(
        workspaces.filter((workspace) => workspace.id !== workspaceId),
      );
      touch();
    }
    if (workspaceId === selected) {
      selectWorkspace(defaultWorkspace());
    }
    loadList();
  }

  function messageReceived(message: ServerMessage): void {
    if (device === null) {
      return;
    }
    if (message.kind === "event") {
      eventReceived(message.event);
      return;
    }
    const frame = message.frame;
    switch (frame.type) {
      case "workspace.subscribed":
        if (frame.workspaceId === selected) {
          presenceSubscribed(frame.onlineMemberIds);
          startReload(gate.subscribed());
        }
        return;
      case "presence.changed":
        // Presence is not an event: it applies at once, also during a
        // reload, and never waits in the gate. A frame of another
        // workspace, a late one for an earlier selection, changes nothing.
        if (frame.workspaceId === selected) {
          presenceChanged(frame.memberId, frame.status);
        }
        return;
      case "workspace.subscribe_refused":
        if (frame.workspaceId === selected) {
          log(`The workspace subscription was refused (${frame.code}).`);
          refused.add(frame.workspaceId);
          membershipLost(frame.workspaceId);
        } else {
          // A late answer for an earlier selection.
          connection.unsubscribeWorkspace(frame.workspaceId);
        }
        return;
      case "workspace.unsubscribed":
        if (frame.reason === "membership_ended") {
          membershipLost(frame.workspaceId);
        } else if (frame.workspaceId === selected) {
          // The answer to an earlier unsubscribe of a workspace that was
          // selected again; its `workspace.subscribed` follows.
          endSubscription();
        }
        return;
      case "account.removed_from_workspace":
        membershipLost(frame.workspaceId);
        return;
      case "account.join_request_decided":
        if (frame.decision === "approved") {
          refused.delete(frame.workspaceId);
          loadList();
        }
        return;
      case "account.ownership_offered":
      case "account.ownership_offer_ended":
        // The target's account and the owner's account get them (#241),
        // and no workspace event follows. Either side reads the view again
        // rather than set it from the frame, so that an older reload answer
        // can never undo it.
        reloadSelected(frame.workspaceId);
        return;
      default:
        // Event refusals (the chat and agent services), and the other
        // account frames.
        return;
    }
  }

  // The account and the connection.

  /** Loads what was held back, now that reads go on. */
  function loadHeldBack(): void {
    if (listHeldBack) {
      loadList();
    }
    if (viewHeldBack) {
      startReload(gate.begin("all").generation);
    }
  }

  function readsResumed(): void {
    resumes += 1;
    loadHeldBack();
  }

  function accountChanged(status: AccountStatus): void {
    const next = heldDevice(device, status);
    if (next === device) {
      return;
    }
    if (device !== null) {
      reset();
    }
    device = next;
    touch();
    if (device !== null && connected) {
      loadList();
    }
  }

  function connectionChanged(state: string): void {
    const now = state === "connected";
    if (now === connected) {
      return;
    }
    connected = now;
    if (!now) {
      // A lost connection ends the subscription; the next
      // `workspace.subscribed` reloads.
      stopListRetry();
      endSubscription();
      return;
    }
    // Account frames sent while offline are lost: the list reloads.
    loadList();
  }

  const removers = [
    account.onStatusChange((status) => run(() => accountChanged(status))),
    account.onReadsResumed(() => run(readsResumed)),
    connection.onStatusChange((status) =>
      run(() => connectionChanged(status.state)),
    ),
    connection.onMessage((message) => run(() => messageReceived(message))),
  ];
  accountChanged(account.status());
  connectionChanged(connection.status().state);
  // The first state is revision 0.
  current = buildState();
  dirty = false;
  presenceDirty = false;

  return Object.freeze({
    state: () => current,
    onChange: (listener: (state: WorkspaceState) => void) => {
      const entry = (state: WorkspaceState) => listener(state);
      listeners.add(entry);
      return () => {
        listeners.delete(entry);
      };
    },
    onPresenceChange: (listener: () => void) => {
      const entry = () => listener();
      presenceListeners.add(entry);
      return () => {
        presenceListeners.delete(entry);
      };
    },
    select: (workspaceId: WorkspaceId) =>
      run(() => {
        if (closed || device === null || !listed(workspaceId)) {
          return false;
        }
        refused.delete(workspaceId);
        selectWorkspace(workspaceId);
        return true;
      }),
    openProject: (projectId: ProjectId | null) =>
      run(() => {
        if (closed || device === null) {
          return false;
        }
        if (
          projectId !== null &&
          !projects.some((project) => project.id === projectId)
        ) {
          return false;
        }
        if (projectId !== openProjectId) {
          openProjectId = projectId;
          touch();
        }
        return true;
      }),
    ownershipOffer: () => ownershipOffer,
    unclaimedMemberLimit: () => unclaimedMemberLimit,
    joinRequestsPausedAt: () => joinRequestsPausedAt,
    reload: (workspaceId: WorkspaceId) =>
      run(() => !closed && device !== null && reloadSelected(workspaceId)),
    reloadList: () =>
      run(() => {
        if (closed || device === null) {
          return false;
        }
        loadList();
        return true;
      }),
    addWorkspace: (workspace: WorkspaceSummary, ownMemberId: MemberId) =>
      run(() => {
        if (closed || device === null) {
          return false;
        }
        if (!listed(workspace.id)) {
          workspaces = Object.freeze([
            Object.freeze({ id: workspace.id, name: workspace.name }),
            ...workspaces,
          ]);
          touch();
        }
        if (ownMembers.get(workspace.id) !== ownMemberId) {
          // The role of the list's answer is another person's.
          ownRoles.delete(workspace.id);
        }
        ownMembers.set(workspace.id, ownMemberId);
        // A load on its way may have read before the create: its answer is
        // dropped, and the list loads again.
        loadList();
        return true;
      }),
    memberName: (memberId: MemberId) =>
      members.get(memberId)?.displayName ?? UNKNOWN_MEMBER_NAME,
    people: () => {
      peopleList ??= Object.freeze([...members.values()]);
      return peopleList;
    },
    onlineMemberIds: () => {
      if (closed || online === null) {
        return null;
      }
      onlineList ??= Object.freeze([...online]);
      return onlineList;
    },
    gateLive: (workspaceId: WorkspaceId) =>
      !closed && workspaceId === selected && gate.state() === "live",
    selectedWorkspaceId: () => selected,
    ownMemberId: (workspaceId: WorkspaceId) =>
      closed ? null : (ownMembers.get(workspaceId) ?? null),
    listLoaded: () => !closed && listLoaded,
    ownRole: (workspaceId: WorkspaceId) =>
      closed ? null : (ownRoles.get(workspaceId) ?? null),
    listGeneration: () => listGeneration,
    close: () => {
      if (closed) {
        return;
      }
      closed = true;
      for (const remove of removers) {
        remove();
      }
      listeners.clear();
      presenceListeners.clear();
      stopListRetry();
      stopViewRetry();
      gate.end();
    },
  });
}
