import type { DesktopBridge } from "../src/shared/desktop-bridge.ts";
import {
  ClaimMarksViewSchema,
  ClaimsViewSchema,
  InvitationsViewSchema,
  JoinRequestsViewSchema,
  OwnershipNoticesViewSchema,
  OwnJoinRequestsViewSchema,
  PeopleViewSchema,
  type JoinRequestActionResult,
  type PersonActionResult,
  type PersonView,
  type ClaimMarksView,
  type ClaimsView,
  type InvitationsView,
  type JoinRequestsView,
  type OwnershipNoticesView,
  type OwnJoinRequestsView,
  type PeopleView,
} from "../src/shared/ipc-contract.ts";
import { answer, later, LOADING, OK, refused } from "./answers.ts";
import { newWorkspace, person } from "./sample-people.ts";
import type { Store, Topic } from "./store.ts";
import {
  changeWorkspace,
  inDays,
  isConnected,
  isSignedIn,
  managesPeople,
  newId,
  selectedWorkspace,
  type SampleWorkspace,
  type World,
} from "./world.ts";

/** An invitation code in the right form, which no server knows. */
const SAMPLE_CODE = `mmdi_${"sample-code-".repeat(4).slice(0, 42)}A`;

type PeopleParts = Pick<
  DesktopBridge,
  | "people"
  | "peopleActions"
  | "invitations"
  | "invitationActions"
  | "joinRequests"
  | "joinRequestActions"
  | "claims"
  | "claimMarks"
  | "ownJoinRequests"
  | "ownJoinRequestActions"
  | "ownershipNotices"
>;

/** The status of a list that only the owner and the admins see. */
function managedStatus(world: World) {
  const workspace = selectedWorkspace(world);
  if (!isSignedIn(world)) {
    return "signed_out";
  }
  if (workspace === undefined) {
    return "no_workspace";
  }
  return managesPeople(workspace) ? "ready" : "not_allowed";
}

/** The selected workspace when the account manages its people. */
function managed(world: World): SampleWorkspace | undefined {
  const workspace = selectedWorkspace(world);
  return workspace !== undefined && managesPeople(workspace)
    ? workspace
    : undefined;
}

export function peopleParts(store: Store): PeopleParts {
  const people = store.topic(
    PeopleViewSchema,
    (world, revision): PeopleView => {
      const workspace = selectedWorkspace(world);
      return {
        status: !isSignedIn(world)
          ? "signed_out"
          : workspace === undefined
            ? "no_workspace"
            : "ready",
        revision,
        workspaceId: workspace?.id ?? null,
        workspaceName: workspace?.name ?? null,
        ownMemberId: workspace?.ownMemberId ?? null,
        people: (workspace?.people ?? []).map((item) =>
          isConnected(world) ? item : { ...item, presence: "unknown" },
        ),
        morePeople: 0,
        ownershipOffer: workspace?.ownershipOffer ?? null,
        maxUnclaimedMembers: managed(world) === undefined ? null : 25,
      };
    },
  );
  const invitations = store.topic(
    InvitationsViewSchema,
    (world, revision): InvitationsView => ({
      status: managedStatus(world),
      revision,
      workspaceId: selectedWorkspace(world)?.id ?? null,
      invitations: managed(world)?.invitations ?? [],
    }),
  );
  const joinRequests = store.topic(
    JoinRequestsViewSchema,
    (world, revision): JoinRequestsView => ({
      status: managedStatus(world),
      revision,
      workspaceId: selectedWorkspace(world)?.id ?? null,
      pending: managed(world)?.pendingRequests ?? [],
      blocked: managed(world)?.blockedRequests ?? [],
      pausedAt: managed(world)?.requestsPausedAt ?? null,
    }),
  );
  const claims = store.topic(
    ClaimsViewSchema,
    (world, revision): ClaimsView => ({
      status: managedStatus(world),
      revision,
      workspaceId: selectedWorkspace(world)?.id ?? null,
      claims: managed(world)?.claims ?? [],
    }),
  );
  const claimMarks = store.topic(
    ClaimMarksViewSchema,
    (world, revision): ClaimMarksView => ({
      revision,
      workspaceIds: world.workspaces
        .filter(
          (workspace) =>
            isSignedIn(world) &&
            workspace.id !== world.selectedWorkspaceId &&
            managesPeople(workspace) &&
            workspace.claims.some(({ unseen }) => unseen),
        )
        .map(({ id }) => id),
    }),
  );
  const ownJoinRequests = store.topic(
    OwnJoinRequestsViewSchema,
    (world, revision): OwnJoinRequestsView => ({
      status: isSignedIn(world) ? "ready" : "signed_out",
      revision,
      requests: isSignedIn(world) ? world.ownJoinRequests : [],
    }),
  );
  const ownershipNotices = store.topic(
    OwnershipNoticesViewSchema,
    (world, revision): OwnershipNoticesView => ({
      revision,
      notices: isSignedIn(world) ? world.ownershipNotices : [],
    }),
  );

  /** Answers that a load began, and sends its state a little later. */
  function load(topic: Topic<unknown>) {
    later(500, topic.publish);
    return answer(LOADING);
  }

  function act(
    workspaceId: string,
    change: (workspace: SampleWorkspace) => SampleWorkspace,
  ): Promise<PersonActionResult & JoinRequestActionResult> {
    if (selectedWorkspace(store.world())?.id !== workspaceId) {
      return answer(refused("not_selected"));
    }
    store.change((world) => changeWorkspace(world, workspaceId, change));
    return answer(OK);
  }

  function changePerson(
    workspaceId: string,
    memberId: string,
    change: (person: PersonView) => PersonView,
  ) {
    return act(workspaceId, (workspace) => ({
      ...workspace,
      people: workspace.people.map((item) =>
        item.memberId === memberId ? change(item) : item,
      ),
    }));
  }

  const setRole = (role: PersonView["role"]) => (item: PersonView) => ({
    ...item,
    role,
  });

  const withoutRequest = (
    workspace: SampleWorkspace,
    joinRequestId: string,
  ): SampleWorkspace => ({
    ...workspace,
    pendingRequests: workspace.pendingRequests.filter(
      (request) => request.joinRequestId !== joinRequestId,
    ),
  });

  return {
    people: { getState: people.get, subscribeState: people.subscribe },
    peopleActions: {
      define: async (workspaceId, displayName) => {
        const added = person(displayName, null);
        const result = await act(workspaceId, (workspace) => ({
          ...workspace,
          people: [...workspace.people, added],
        }));
        return result.outcome === "ok"
          ? { outcome: "ok", memberId: added.memberId }
          : result;
      },
      rename: (workspaceId, memberId, displayName) =>
        changePerson(workspaceId, memberId, (item) => ({
          ...item,
          displayName,
        })),
      remove: (workspaceId, memberId) =>
        act(workspaceId, (workspace) => ({
          ...workspace,
          people: workspace.people.map((item) =>
            item.memberId === memberId
              ? { ...item, former: true, presence: "offline" }
              : item,
          ),
          invitations: workspace.invitations.filter(
            (invitation) => invitation.memberId !== memberId,
          ),
        })),
      promote: (workspaceId, memberId) =>
        changePerson(workspaceId, memberId, setRole("admin")),
      demote: (workspaceId, memberId) =>
        changePerson(workspaceId, memberId, setRole("member")),
      leave: (workspaceId) => {
        store.change((world) => {
          const left = world.workspaces.filter(({ id }) => id !== workspaceId);
          return {
            ...world,
            workspaces: left,
            selectedWorkspaceId: left[0]?.id ?? null,
            openProjectId: null,
          };
        });
        return answer(OK);
      },
      offerOwnership: (workspaceId, memberId) =>
        act(workspaceId, (workspace) => ({
          ...workspace,
          ownershipOffer: { memberId, expiresAt: inDays(7) },
        })),
      withdrawOwnershipOffer: (workspaceId) =>
        act(workspaceId, (workspace) => ({
          ...workspace,
          ownershipOffer: null,
        })),
      acceptOwnershipOffer: (workspaceId) =>
        act(workspaceId, (workspace) => ({
          ...workspace,
          ownershipOffer: null,
          people: workspace.people.map((item) =>
            item.memberId === workspace.ownMemberId
              ? { ...item, role: "owner" }
              : item.role === "owner"
                ? { ...item, role: "admin" }
                : item,
          ),
        })),
    },
    invitations: {
      getState: invitations.get,
      subscribeState: invitations.subscribe,
      load: () => load(invitations),
    },
    invitationActions: {
      create: async (workspaceId, memberId, lifetimeSeconds) => {
        const invitationId = newId();
        const expiresAt = inDays((lifetimeSeconds ?? 604_800) / 86_400);
        const result = await act(workspaceId, (workspace) => ({
          ...workspace,
          invitations: [
            ...workspace.invitations.filter(
              (invitation) => invitation.memberId !== memberId,
            ),
            {
              invitationId,
              memberId,
              creatorName: "Ayla",
              createdAt: inDays(0),
              expiresAt,
            },
          ],
        }));
        return result.outcome === "ok"
          ? { outcome: "ok", invitationId, code: SAMPLE_CODE, expiresAt }
          : refused("not_selected");
      },
      revoke: async (workspaceId, invitationId) => {
        const result = await act(workspaceId, (workspace) => ({
          ...workspace,
          invitations: workspace.invitations.filter(
            (invitation) => invitation.invitationId !== invitationId,
          ),
        }));
        return result.outcome === "ok" ? OK : refused("not_selected");
      },
      preview: () =>
        answer({
          outcome: "ok",
          workspaceName: "Harbor team",
          displayName: "Ayla",
          inviterName: "Elif",
          inviterLogin: "elif-plans",
          inviterVerifiedAt: inDays(-2),
          expiresAt: inDays(4),
        }),
      accept: () => {
        const joined = newWorkspace("Harbor team");
        const elif = person("Elif", "elif-plans", {
          role: "owner",
          presence: "online",
        });
        store.change((world) => ({
          ...world,
          workspaces: [
            {
              ...joined,
              people: [
                elif,
                ...joined.people.map((own) => ({
                  ...own,
                  role: "member" as const,
                })),
              ],
            },
            ...world.workspaces,
          ],
        }));
        return answer({
          outcome: "ok",
          workspaceId: joined.id,
          workspaceName: joined.name,
        });
      },
    },
    joinRequests: {
      getState: joinRequests.get,
      subscribeState: joinRequests.subscribe,
      load: () => load(joinRequests),
    },
    joinRequestActions: {
      approve: async (workspaceId, joinRequestId, displayName) => {
        const request = selectedWorkspace(store.world())?.pendingRequests.find(
          (item) => item.joinRequestId === joinRequestId,
        );
        if (request === undefined) {
          return answer(refused("not_found"));
        }
        const added = person(
          displayName ?? request.requestedName,
          request.login,
          { verifiedAt: request.verifiedAt },
        );
        const result = await act(workspaceId, (workspace) => ({
          ...withoutRequest(workspace, joinRequestId),
          people: [...workspace.people, added],
          claims: [
            {
              memberId: added.memberId,
              login: request.login,
              verifiedAt: request.verifiedAt,
              accountCreatedAt: request.accountCreatedAt,
              via: "join_request",
              claimedAt: inDays(0),
              unseen: false,
            },
            ...workspace.claims,
          ],
        }));
        return result.outcome === "ok"
          ? { outcome: "ok", memberId: added.memberId }
          : refused("not_selected");
      },
      deny: (workspaceId, joinRequestId) =>
        act(workspaceId, (workspace) =>
          withoutRequest(workspace, joinRequestId),
        ),
      denyAll: (workspaceId) =>
        act(workspaceId, (workspace) => ({
          ...workspace,
          pendingRequests: [],
        })),
      block: (workspaceId, joinRequestId) =>
        act(workspaceId, (workspace) => ({
          ...withoutRequest(workspace, joinRequestId),
          blockedRequests: [
            ...workspace.blockedRequests,
            ...workspace.pendingRequests
              .filter((request) => request.joinRequestId === joinRequestId)
              .map((request) => ({ ...request, blockedAt: inDays(0) })),
          ],
        })),
      unblock: (workspaceId, joinRequestId) =>
        act(workspaceId, (workspace) => ({
          ...workspace,
          blockedRequests: workspace.blockedRequests.filter(
            (request) => request.joinRequestId !== joinRequestId,
          ),
        })),
      pause: (workspaceId) =>
        act(workspaceId, (workspace) => ({
          ...workspace,
          requestsPausedAt: inDays(0),
        })),
      resume: (workspaceId) =>
        act(workspaceId, (workspace) => ({
          ...workspace,
          requestsPausedAt: null,
        })),
    },
    claims: {
      getState: claims.get,
      subscribeState: claims.subscribe,
      load: () => load(claims),
      markSeen: async (workspaceId, memberIds) => {
        const result = await act(workspaceId, (workspace) => ({
          ...workspace,
          claims: workspace.claims.map((claim) =>
            memberIds.includes(claim.memberId)
              ? { ...claim, unseen: false }
              : claim,
          ),
        }));
        return result.outcome === "ok"
          ? OK
          : { outcome: "refused", reason: "not_selected" };
      },
    },
    claimMarks: {
      getState: claimMarks.get,
      subscribeState: claimMarks.subscribe,
    },
    ownJoinRequests: {
      getState: ownJoinRequests.get,
      subscribeState: ownJoinRequests.subscribe,
      load: () => load(ownJoinRequests),
    },
    ownJoinRequestActions: {
      create: (workspaceId, displayName) => {
        const request = {
          joinRequestId: newId(),
          workspaceId,
          requestedName: displayName ?? "Ayla",
          createdAt: inDays(0),
          expiresAt: inDays(14),
        };
        store.change((world) => ({
          ...world,
          ownJoinRequests: [
            { ...request, decision: null, decidedAt: null },
            ...world.ownJoinRequests,
          ],
        }));
        return answer({ outcome: "ok", ...request });
      },
      withdraw: (joinRequestId) => {
        store.change((world) => ({
          ...world,
          ownJoinRequests: world.ownJoinRequests.map((request) =>
            request.joinRequestId === joinRequestId
              ? { ...request, decision: "withdrawn", decidedAt: inDays(0) }
              : request,
          ),
        }));
        return answer(OK);
      },
    },
    ownershipNotices: {
      getState: ownershipNotices.get,
      subscribeState: ownershipNotices.subscribe,
      dismiss: (ids) => {
        const held = store.world().ownershipNotices;
        const left = held.filter(({ id }) => !ids.includes(id));
        store.change((world) => ({ ...world, ownershipNotices: left }));
        return answer(left.length < held.length);
      },
    },
  };
}
