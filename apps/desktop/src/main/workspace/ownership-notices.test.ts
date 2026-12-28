import {
  decodeServerMessage,
  type MemberId,
  type WorkspaceId,
  type WorkspaceViewResponse,
} from "@mymandev/protocol";
import { expect, test } from "vitest";
import type { AccountStatus } from "../../shared/ipc-contract.ts";
import {
  workspaceReadHeldBack,
  type WorkspaceReadResult,
} from "../api-reads.ts";
import type { ServerMessage } from "../connection/client.ts";
import {
  createOwnershipNoticeService,
  MAX_OWNERSHIP_NOTICES,
  type OwnershipNotice,
  type OwnershipNoticeServiceOptions,
} from "./ownership-notices.ts";
import type { PersonState, WorkspaceState } from "./service.ts";

/** A lowercase UUIDv7 that ends in `n`. */
function id(n: number): string {
  return `0192f0a0-7b3c-7d4e-8f50-${n.toString(16).padStart(12, "0")}`;
}

const WS_A = id(0xa1) as WorkspaceId;
const WS_B = id(0xa2) as WorkspaceId;
/** The account's own person in every workspace of these tests. */
const OWN = id(0xc1) as MemberId;
const OTHER = id(0xc2) as MemberId;
const THIRD = id(0xc3) as MemberId;
const AT = "2026-11-09T09:00:00.000Z";
const LATER = "2026-11-09T10:00:00.000Z";

function accountStatus(
  device: AccountStatus["device"] = "signed_in",
  deviceId: string = id(4),
): AccountStatus {
  return Object.freeze({
    revision: 1,
    account:
      device === "signed_out"
        ? { kind: "hidden" }
        : {
            kind: "signed_in",
            login: "octocat",
            displayName: "The Octocat",
            deviceId,
            signInExpiresAt: "2026-12-02T10:00:00.000Z",
          },
    signIn: { kind: "idle" },
    lastOutcome: null,
    deviceKey: "ready",
    replacementPending: false,
    apiOrigin: "set",
    device,
  }) as AccountStatus;
}

/** The frame of a transfer, decoded as the connection decodes it. */
function transfer(
  workspaceId: WorkspaceId,
  previousOwnerMemberId: MemberId,
  ownerMemberId: MemberId,
  transferredAt: string = AT,
): ServerMessage {
  const decoded = decodeServerMessage({
    protocolVersion: 0,
    type: "account.ownership_transferred",
    workspaceId,
    previousOwnerMemberId,
    ownerMemberId,
    transferredAt,
  });
  if (!decoded.ok || decoded.kind !== "frame") {
    throw new Error("The test frame does not decode");
  }
  return { kind: "frame", frame: decoded.frame };
}

type ViewRead = WorkspaceReadResult<WorkspaceViewResponse>;

/** The answer of the workspace view, with the parts that the service reads. */
function viewOf(...people: readonly (readonly [MemberId, string])[]): ViewRead {
  return {
    ok: true,
    value: {
      members: people.map(([memberId, displayName]) => ({
        id: memberId,
        displayName,
      })),
    } as unknown as WorkspaceViewResponse,
  };
}

const FAILED: ViewRead = { ok: false, reason: "unavailable" };

class Harness {
  status = accountStatus();
  workspaces: { id: WorkspaceId; name: string }[] = [
    { id: WS_A, name: "Alpha" },
    { id: WS_B, name: "Beta" },
  ];
  selected: WorkspaceId | null = WS_A;
  people: PersonState[] = [];
  listLoaded = true;
  /** How often the service asked for the workspace list again. */
  listReloads = 0;
  /** The workspaces whose view was read, in order. */
  readonly asked: string[] = [];
  readonly answers: ((result: ViewRead) => void)[] = [];
  readonly logs: string[] = [];
  readonly published: (readonly OwnershipNotice[])[] = [];
  private readonly accountListeners = new Set<(s: AccountStatus) => void>();
  private readonly resumeListeners = new Set<() => void>();
  private readonly messageListeners = new Set<(m: ServerMessage) => void>();
  private readonly workspaceListeners = new Set<(s: WorkspaceState) => void>();

  readonly service;

  constructor() {
    const options = {
      account: {
        status: () => this.status,
        onStatusChange: (listener: (status: AccountStatus) => void) => {
          this.accountListeners.add(listener);
          return () => this.accountListeners.delete(listener);
        },
        onReadsResumed: (listener: () => void) => {
          this.resumeListeners.add(listener);
          return () => this.resumeListeners.delete(listener);
        },
        readWorkspaceData: (read: string, args: { workspaceId: string }) => {
          this.asked.push(`${read} ${args.workspaceId}`);
          return new Promise((resolve) => {
            this.answers.push(resolve as (result: ViewRead) => void);
          });
        },
      },
      connection: {
        onMessage: (listener: (message: ServerMessage) => void) => {
          this.messageListeners.add(listener);
          return () => this.messageListeners.delete(listener);
        },
      },
      workspaces: {
        state: () => this.workspaceState(),
        onChange: (listener: (state: WorkspaceState) => void) => {
          this.workspaceListeners.add(listener);
          return () => this.workspaceListeners.delete(listener);
        },
        ownMemberId: (workspaceId: WorkspaceId) =>
          this.workspaces.some((entry) => entry.id === workspaceId)
            ? OWN
            : null,
        people: () => this.people,
        listLoaded: () => this.listLoaded,
        reloadList: () => {
          this.listReloads += 1;
          return true;
        },
      },
      log: (message: string) => {
        this.logs.push(message);
      },
    } as unknown as OwnershipNoticeServiceOptions;
    this.service = createOwnershipNoticeService(options);
    this.service.onChange((state) => this.published.push(state.notices));
  }

  private workspaceState(): WorkspaceState {
    return {
      revision: 0,
      status: "ready",
      workspaces: this.workspaces,
      selectedWorkspaceId: this.selected,
      projects: [],
      openProjectId: null,
    };
  }

  receive(message: ServerMessage): void {
    for (const listener of [...this.messageListeners]) {
      listener(message);
    }
  }

  setAccount(status: AccountStatus): void {
    this.status = status;
    for (const listener of [...this.accountListeners]) {
      listener(status);
    }
  }

  workspacesChanged(): void {
    for (const listener of [...this.workspaceListeners]) {
      listener(this.workspaceState());
    }
  }

  resumeReads(): void {
    for (const listener of [...this.resumeListeners]) {
      listener();
    }
  }

  /** Answers the read with `index` and lets the service take the answer. */
  async answer(index: number, result: ViewRead): Promise<void> {
    this.answers[index]?.(result);
    await settle();
  }

  notices(): readonly OwnershipNotice[] {
    return this.service.state().notices;
  }

  listeners(): number {
    return (
      this.accountListeners.size +
      this.messageListeners.size +
      this.workspaceListeners.size +
      this.resumeListeners.size
    );
  }
}

function person(memberId: MemberId, displayName: string): PersonState {
  return {
    id: memberId,
    displayName,
    role: "member",
    claimed: true,
    identity: null,
    removedAt: null,
  };
}

/** Lets every answer that is there run its callbacks. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

test("the new owner's notice names the workspace, says that they are the owner, and needs no read", () => {
  const harness = new Harness();
  harness.receive(transfer(WS_B, OTHER, OWN));
  expect(harness.notices()).toEqual([
    { id: 1, side: "new_owner", workspaceName: "Beta", transferredAt: AT },
  ]);
  expect(harness.published).toHaveLength(1);
  expect(harness.asked).toEqual([]);
  expect(harness.listReloads).toBe(0);
});

test("a transfer of a workspace that the loaded list does not hold loads the list again once, and shows with its answer", () => {
  const harness = new Harness();
  harness.workspaces = [{ id: WS_A, name: "Alpha" }];
  harness.receive(transfer(WS_B, OTHER, OWN));
  expect(harness.listReloads).toBe(1);
  // A list that still does not hold it asks for no further load.
  harness.workspacesChanged();
  expect(harness.listReloads).toBe(1);
  expect(harness.notices()).toEqual([]);

  harness.workspaces = [
    { id: WS_B, name: "Beta" },
    { id: WS_A, name: "Alpha" },
  ];
  harness.workspacesChanged();
  expect(harness.notices()).toEqual([
    { id: 1, side: "new_owner", workspaceName: "Beta", transferredAt: AT },
  ]);
  expect(harness.listReloads).toBe(1);
});

test("a transfer that arrives before the first list asks for no load of its own", () => {
  const harness = new Harness();
  harness.workspaces = [];
  harness.listLoaded = false;
  harness.receive(transfer(WS_B, OTHER, OWN));
  expect(harness.listReloads).toBe(0);
});

test("the former owner's notice names the new owner from the people of the selected workspace, without a read, and follows a new name there", () => {
  const harness = new Harness();
  harness.people = [person(OWN, "Ada"), person(OTHER, "Grace")];
  harness.receive(transfer(WS_A, OWN, OTHER));
  expect(harness.notices()).toEqual([
    {
      id: 1,
      side: "former_owner",
      workspaceName: "Alpha",
      transferredAt: AT,
      ownerName: "Grace",
    },
  ]);
  expect(harness.asked).toEqual([]);

  harness.people = [person(OWN, "Ada"), person(OTHER, "Grace H.")];
  harness.workspacesChanged();
  expect(harness.notices()).toMatchObject([{ id: 1, ownerName: "Grace H." }]);
  // The name stays once another workspace is selected.
  harness.selected = WS_B;
  harness.people = [];
  harness.workspacesChanged();
  expect(harness.notices()).toMatchObject([{ id: 1, ownerName: "Grace H." }]);
  expect(harness.asked).toEqual([]);
});

test("for a workspace that is not selected, the new owner's name is read once, and the notice shows once, with the name", async () => {
  const harness = new Harness();
  harness.receive(transfer(WS_B, OWN, OTHER));
  harness.workspacesChanged();
  expect(harness.asked).toEqual([`getWorkspace ${WS_B}`]);
  expect(harness.published).toEqual([]);

  await harness.answer(0, viewOf([OWN, "Ada"], [OTHER, "Grace"]));
  expect(harness.published).toEqual([
    [
      {
        id: 1,
        side: "former_owner",
        workspaceName: "Beta",
        transferredAt: AT,
        ownerName: "Grace",
      },
    ],
  ]);
  harness.workspacesChanged();
  expect(harness.asked).toHaveLength(1);
  expect(harness.logs).toEqual([]);
});

test("a failed read of the name still shows the notice, without a name and with a fixed log line, and the name comes when the person opens the workspace", async () => {
  const harness = new Harness();
  harness.receive(transfer(WS_B, OWN, OTHER));
  await harness.answer(0, FAILED);
  expect(harness.notices()).toMatchObject([
    { side: "former_owner", workspaceName: "Beta", ownerName: null },
  ]);
  expect(harness.logs).toEqual([
    "The new owner's name did not load (unavailable).",
  ]);
  harness.workspacesChanged();
  expect(harness.asked).toHaveLength(1);

  harness.selected = WS_B;
  harness.people = [person(OTHER, "Grace")];
  harness.workspacesChanged();
  expect(harness.notices()).toMatchObject([{ id: 1, ownerName: "Grace" }]);
});

test("a view that no longer holds the new owner shows the notice without a name", async () => {
  const harness = new Harness();
  harness.receive(transfer(WS_B, OWN, OTHER));
  await harness.answer(0, viewOf([OWN, "Ada"]));
  expect(harness.notices()).toMatchObject([{ id: 1, ownerName: null }]);
});

test("a read of the name that the account service held back is made again when reads go on", async () => {
  const harness = new Harness();
  harness.receive(transfer(WS_B, OWN, OTHER));
  await harness.answer(0, workspaceReadHeldBack());
  expect(harness.notices()).toEqual([]);
  expect(harness.asked).toHaveLength(1);

  harness.resumeReads();
  await settle();
  expect(harness.asked).toHaveLength(2);
  await harness.answer(1, viewOf([OTHER, "Grace"]));
  expect(harness.notices()).toMatchObject([{ id: 1, ownerName: "Grace" }]);
  expect(harness.logs).toEqual([]);
});

test("a transfer of a workspace that the list does not name yet shows once the list names it", () => {
  const harness = new Harness();
  harness.workspaces = [];
  harness.receive(transfer(WS_B, OTHER, OWN));
  expect(harness.notices()).toEqual([]);
  harness.workspaces = [{ id: WS_B, name: "Beta" }];
  harness.workspacesChanged();
  expect(harness.notices()).toMatchObject([
    { side: "new_owner", workspaceName: "Beta" },
  ]);
  // The notice stays when the workspace leaves the list.
  harness.workspaces = [];
  harness.workspacesChanged();
  expect(harness.notices()).toMatchObject([{ workspaceName: "Beta" }]);
});

test("a transfer between two other people shows nothing", () => {
  const harness = new Harness();
  harness.receive(transfer(WS_A, OTHER, THIRD));
  harness.workspacesChanged();
  expect(harness.notices()).toEqual([]);
  expect(harness.asked).toEqual([]);
});

test("a later transfer of the same workspace takes the place of its notice, and an answer for the replaced one changes nothing", async () => {
  const harness = new Harness();
  harness.receive(transfer(WS_A, OTHER, OWN));
  harness.receive(transfer(WS_B, OWN, OTHER));
  harness.receive(transfer(WS_B, OTHER, OWN, LATER));
  await harness.answer(0, viewOf([OTHER, "Grace"]));
  expect(harness.notices()).toEqual([
    { id: 1, side: "new_owner", workspaceName: "Alpha", transferredAt: AT },
    { id: 3, side: "new_owner", workspaceName: "Beta", transferredAt: LATER },
  ]);
});

test("a dismissal ends only the notices that it names, and none of them comes back", async () => {
  const harness = new Harness();
  harness.receive(transfer(WS_A, OTHER, OWN));
  harness.receive(transfer(WS_B, OTHER, OWN));
  expect(harness.service.dismiss([1])).toBe(true);
  expect(harness.notices()).toMatchObject([{ id: 2 }]);
  expect(harness.service.dismiss([1])).toBe(false);
  expect(harness.service.dismiss([2])).toBe(true);
  harness.workspacesChanged();
  expect(harness.notices()).toEqual([]);

  // Also when its name was still on its way.
  harness.receive(transfer(WS_B, OWN, OTHER));
  expect(harness.service.dismiss([3])).toBe(true);
  await harness.answer(0, viewOf([OTHER, "Grace"]));
  expect(harness.notices()).toEqual([]);
});

test("only the newest notices are kept", () => {
  const harness = new Harness();
  const many = Array.from({ length: MAX_OWNERSHIP_NOTICES + 2 }, (_, n) => ({
    id: id(0x1000 + n) as WorkspaceId,
    name: `Workspace ${n}`,
  }));
  harness.workspaces = many;
  for (const { id: workspaceId } of many) {
    harness.receive(transfer(workspaceId, OTHER, OWN));
  }
  expect(harness.notices().map((notice) => notice.workspaceName)).toEqual(
    many.slice(2).map(({ name }) => name),
  );
});

test("a pause keeps the notices, and a sign-out or another device drops them, with an answer that is still on its way", async () => {
  for (const next of [
    accountStatus("signed_out"),
    accountStatus("signed_in", id(5)),
  ]) {
    const harness = new Harness();
    harness.receive(transfer(WS_A, OTHER, OWN));
    harness.receive(transfer(WS_B, OWN, OTHER));
    harness.setAccount(accountStatus("unavailable"));
    expect(harness.notices()).toMatchObject([{ id: 1 }]);
    harness.setAccount(next);
    expect(harness.notices()).toEqual([]);
    await harness.answer(0, viewOf([OTHER, "Grace"]));
    expect(harness.notices()).toEqual([]);
  }
});

test("a frame without a signed-in device shows nothing, and an ID is not used again after a sign-out", () => {
  const harness = new Harness();
  harness.receive(transfer(WS_A, OTHER, OWN));
  harness.setAccount(accountStatus("signed_out"));
  harness.receive(transfer(WS_A, OTHER, OWN));
  expect(harness.notices()).toEqual([]);
  harness.setAccount(accountStatus());
  harness.receive(transfer(WS_A, OTHER, OWN));
  expect(harness.service.dismiss([1])).toBe(false);
  expect(harness.notices()).toMatchObject([{ id: 2 }]);
});

test("the state is frozen, holds no ID of the protocol, and grows by one revision with each change", async () => {
  const harness = new Harness();
  harness.receive(transfer(WS_A, OTHER, OWN));
  harness.receive(transfer(WS_B, OWN, OTHER));
  await harness.answer(0, viewOf([OTHER, "Grace"]));
  const state = harness.service.state();
  expect(state.revision).toBe(2);
  expect(Object.isFrozen(state)).toBe(true);
  expect(Object.isFrozen(state.notices)).toBe(true);
  expect(state.notices.every((notice) => Object.isFrozen(notice))).toBe(true);
  for (const hidden of [WS_A, WS_B, OWN, OTHER]) {
    expect(JSON.stringify(state)).not.toContain(hidden);
  }
  harness.workspacesChanged();
  expect(harness.service.state()).toBe(state);
});

test("close stops listening, and an answer that comes later changes nothing", async () => {
  const harness = new Harness();
  harness.receive(transfer(WS_B, OWN, OTHER));
  harness.service.close();
  harness.service.close();
  await harness.answer(0, viewOf([OTHER, "Grace"]));
  expect(harness.listeners()).toBe(0);
  expect(harness.published).toEqual([]);
  expect(harness.service.dismiss([1])).toBe(false);
});
