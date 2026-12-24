import type { PersonView } from "../src/shared/ipc-contract.ts";
import { mobileProject, websiteProject } from "./sample-project.ts";
import {
  emptyProject,
  inDays,
  inHours,
  inMinutes,
  newId,
  type SampleProject,
  type SampleWorkspace,
} from "./world.ts";

export function person(
  displayName: string,
  login: string | null,
  fields: Partial<PersonView> = {},
): PersonView {
  return {
    memberId: newId(),
    displayName,
    role: "member",
    claimed: login !== null,
    login,
    verifiedAt: login === null ? null : inDays(-6),
    former: false,
    presence: "offline",
    ...fields,
  };
}

/** A workspace that the account just made: only its owner. */
export function newWorkspace(name: string): SampleWorkspace {
  const own = person("Ayla", "ayla-dev", { role: "owner", presence: "online" });
  return {
    id: newId(),
    name,
    ownMemberId: own.memberId,
    people: [own],
    ownershipOffer: null,
    invitations: [],
    pendingRequests: [],
    blockedRequests: [],
    requestsPausedAt: null,
    claims: [],
    projects: [],
  };
}

export function studioNord(
  projects: readonly SampleProject[] = [
    websiteProject(),
    mobileProject(),
    emptyProject("API"),
  ],
): SampleWorkspace {
  const base = newWorkspace("Studio Nord");
  const mert = person("Mert", "mert-codes", {
    role: "admin",
    presence: "online",
  });
  const deniz = person("Deniz", "deniz-draws", { presence: "online" });
  const jonas = person("Jonas", "jonas-builds");
  const lena = person("Lena", "lena-ui", { verifiedAt: inMinutes(-50) });
  const noor = person("Noor", null);
  const sam = person("Sam", null);
  const tomas = person("Tomas", "tomas-old", { former: true });
  return {
    ...base,
    people: [...base.people, mert, deniz, jonas, lena, noor, sam, tomas],
    invitations: [
      {
        invitationId: newId(),
        memberId: noor.memberId,
        creatorName: "Mert",
        createdAt: inDays(-1),
        expiresAt: inDays(6),
      },
      {
        invitationId: newId(),
        memberId: sam.memberId,
        creatorName: "Ayla",
        createdAt: inDays(-6),
        expiresAt: inHours(9),
      },
    ],
    pendingRequests: [
      {
        joinRequestId: newId(),
        requestedName: "Kaan",
        login: "kaan-writes",
        verifiedAt: inHours(-4),
        accountCreatedAt: inDays(-1900),
        createdAt: inHours(-4),
        expiresAt: inDays(13),
      },
    ],
    blockedRequests: [
      {
        joinRequestId: newId(),
        requestedName: "Riley",
        login: "riley-9f3",
        verifiedAt: inDays(-20),
        accountCreatedAt: inDays(-21),
        createdAt: inDays(-20),
        blockedAt: inDays(-19),
      },
    ],
    claims: [
      {
        memberId: lena.memberId,
        login: "lena-ui",
        verifiedAt: inMinutes(-50),
        accountCreatedAt: inDays(-2400),
        via: "invitation",
        claimedAt: inMinutes(-50),
        unseen: true,
      },
      {
        memberId: jonas.memberId,
        login: "jonas-builds",
        verifiedAt: inDays(-6),
        accountCreatedAt: inDays(-1100),
        via: "join_request",
        claimedAt: inDays(-18),
        unseen: false,
      },
      {
        memberId: deniz.memberId,
        login: "deniz-draws",
        verifiedAt: inDays(-6),
        accountCreatedAt: inDays(-3200),
        via: "invitation",
        claimedAt: inDays(-33),
        unseen: false,
      },
    ],
    projects,
  };
}

/** The account is an admin here, and the owner offers the ownership to it. */
export function sideProjects(): SampleWorkspace {
  const base = newWorkspace("Side projects");
  const jonas = person("Jonas", "jonas-builds", {
    role: "owner",
    presence: "online",
  });
  const mila = person("Mila", "mila-makes", { verifiedAt: inHours(-20) });
  return {
    ...base,
    people: [
      ...base.people.map((own) => ({ ...own, role: "admin" as const })),
      jonas,
      mila,
    ],
    ownershipOffer: { memberId: base.ownMemberId, expiresAt: inDays(5) },
    claims: [
      {
        memberId: mila.memberId,
        login: "mila-makes",
        verifiedAt: inHours(-20),
        accountCreatedAt: inDays(-900),
        via: "invitation",
        claimedAt: inHours(-20),
        unseen: true,
      },
    ],
    projects: [emptyProject("Recipe box"), emptyProject("Garden sensors")],
  };
}
