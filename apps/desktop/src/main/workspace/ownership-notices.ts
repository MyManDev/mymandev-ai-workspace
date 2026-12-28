// The notices of ownership transfers (#546; ADR 0014, "Removal and
// ownership"): both people of a transfer are told on every device that is
// connected when it happens, whichever workspace the device shows. The API
// sends the account frame `account.ownership_transferred` to every
// connection of both accounts.
//
// - The frame carries IDs only: the workspace, the former owner's and the
//   new owner's person, and the time. The workspace's name and the
//   account's own person in it, which tells the side, come from the
//   workspace list. A frame that arrives before the list names the
//   workspace waits for it. A loaded list that does not hold the workspace
//   loads again once: no account frame reports a workspace that another
//   device of the account created or joined.
// - The new owner's name, which only the former owner's notice needs, comes
//   from the people of the selected workspace. For another workspace, its
//   view is read once (`GET /workspaces/:workspaceId`), and the notice shows
//   when that read ended, so that it is not read out twice. A read that
//   failed is not made again: the notice then names no one until the person
//   opens the workspace. While the workspace is selected, the name follows
//   its people.
// - A notice stays until the person dismisses it. A later transfer of the
//   same workspace takes its place, because it says who the owner is now.
//   A dismissal names the notices that the screen showed and ends only
//   those, so that one that arrived after the last published state is not
//   dismissed unseen.
// - A sign-out, another account, or another device drops all of them.
//   Account frames that were sent while the device was offline are lost.
//
// The state holds names, never an ID of the protocol. The logs are fixed
// text with a failure code at most.
import type {
  AccountOwnershipTransferredFrame,
  MemberId,
  WorkspaceId,
  WorkspaceViewResponse,
} from "@mymandev/protocol";
import type { AccountStatus } from "../../shared/ipc-contract.ts";
import type { AccountService } from "../account.ts";
import type { WorkspaceReadResult } from "../api-reads.ts";
import type { ConnectionClient, ServerMessage } from "../connection/client.ts";
import {
  answerOnceReadsGoOn,
  isHeldBack,
  type ReadingAccount,
} from "../held-back-reads.ts";
import { heldDevice } from "../held-device.ts";
import type { WorkspaceService } from "./service.ts";

/** The most notices that the service keeps, the newest ones. */
export const MAX_OWNERSHIP_NOTICES = 10;

interface NoticeBase {
  /** Names the notice in a dismissal; never used again while the application runs. */
  readonly id: number;
  readonly workspaceName: string;
  /** An ISO 8601 time in UTC. */
  readonly transferredAt: string;
}

/** A transfer as one of its two people sees it. */
export type OwnershipNotice =
  | (NoticeBase & { readonly side: "new_owner" })
  | (NoticeBase & {
      readonly side: "former_owner";
      /** The new owner's display name, or null when it is not known. */
      readonly ownerName: string | null;
    });

/** The service's state. Every value is frozen. */
export interface OwnershipNoticeState {
  /** Grows by one with every change. */
  readonly revision: number;
  /** The oldest first. */
  readonly notices: readonly OwnershipNotice[];
}

export interface OwnershipNoticeServiceOptions {
  readonly account: ReadingAccount &
    Pick<AccountService, "status" | "onStatusChange">;
  readonly connection: Pick<ConnectionClient, "onMessage">;
  readonly workspaces: Pick<
    WorkspaceService,
    | "state"
    | "onChange"
    | "ownMemberId"
    | "people"
    | "listLoaded"
    | "reloadList"
  >;
  /**
   * Receives fixed messages with a failure code at most, never a name or an
   * ID. An error that it throws is ignored.
   */
  readonly log?: (message: string) => void;
}

export interface OwnershipNoticeService {
  /** The current state. */
  readonly state: () => OwnershipNoticeState;
  /** Calls `listener` after every change. The result removes the listener. */
  readonly onChange: (
    listener: (state: OwnershipNoticeState) => void,
  ) => () => void;
  /**
   * Ends the notices that `ids` names, the ones that the screen showed.
   * False when none of them was held.
   */
  readonly dismiss: (ids: readonly number[]) => boolean;
  /** Stops listening, for the quit. */
  readonly close: () => void;
}

/** A transfer whose notice is held, with what is known of it so far. */
interface HeldTransfer {
  readonly id: number;
  readonly workspaceId: WorkspaceId;
  readonly previousOwnerMemberId: MemberId;
  readonly ownerMemberId: MemberId;
  readonly transferredAt: string;
  /** From the workspace list; null until it names the workspace. */
  readonly known: {
    readonly workspaceName: string;
    readonly side: OwnershipNotice["side"];
  } | null;
  readonly ownerName: string | null;
  /** The read of the new owner's name: not needed yet, on its way, or ended. */
  readonly read: "none" | "running" | "ended";
}

const NO_NOTICES: readonly OwnershipNotice[] = Object.freeze([]);

/** The notice of a held transfer, or null while it waits for a name. */
function noticeOf(held: HeldTransfer): OwnershipNotice | null {
  const { id, transferredAt, known, ownerName, read } = held;
  if (known === null) {
    return null;
  }
  const { workspaceName, side } = known;
  if (side === "new_owner") {
    return Object.freeze({ id, workspaceName, transferredAt, side });
  }
  return ownerName === null && read !== "ended"
    ? null
    : Object.freeze({ id, workspaceName, transferredAt, side, ownerName });
}

export function createOwnershipNoticeService(
  options: OwnershipNoticeServiceOptions,
): OwnershipNoticeService {
  const { account, connection, workspaces } = options;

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
  let lastId = 0;
  let transfers: readonly HeldTransfer[] = [];
  let current: OwnershipNoticeState = Object.freeze({
    revision: 0,
    notices: NO_NOTICES,
  });
  const listeners = new Set<(state: OwnershipNoticeState) => void>();

  /** Runs one entry point and then publishes the notices if they changed. */
  function run<T>(action: () => T): T {
    try {
      return action();
    } finally {
      flush();
    }
  }

  function flush(): void {
    if (closed) {
      return;
    }
    const notices = transfers.map(noticeOf).filter((notice) => notice !== null);
    if (JSON.stringify(notices) === JSON.stringify(current.notices)) {
      return;
    }
    const state: OwnershipNoticeState = Object.freeze({
      revision: current.revision + 1,
      notices: Object.freeze(notices),
    });
    current = state;
    for (const listener of [...listeners]) {
      // A listener that changed the state again has notified everyone of
      // the newer state already.
      if (current !== state) {
        return;
      }
      try {
        listener(state);
      } catch {
        log("An ownership notice listener failed.");
      }
    }
  }

  function change(id: number, changes: Partial<HeldTransfer>): void {
    transfers = transfers.map((held) =>
      held.id === id ? { ...held, ...changes } : held,
    );
  }

  /** What the workspace list says of the workspace of a transfer. */
  function knownOf(held: HeldTransfer): HeldTransfer["known"] {
    const listed = workspaces
      .state()
      .workspaces.find((workspace) => workspace.id === held.workspaceId);
    const own = workspaces.ownMemberId(held.workspaceId);
    if (listed === undefined) {
      return null;
    }
    const workspaceName = listed.name;
    switch (own) {
      case held.ownerMemberId:
        return Object.freeze({ workspaceName, side: "new_owner" });
      case held.previousOwnerMemberId:
        return Object.freeze({ workspaceName, side: "former_owner" });
      default:
        return null;
    }
  }

  /** The new owner's name while the workspace is selected and loaded. */
  function selectedOwnerName(held: HeldTransfer): string | null {
    return workspaces.state().selectedWorkspaceId === held.workspaceId
      ? (workspaces.people().find(({ id }) => id === held.ownerMemberId)
          ?.displayName ?? null)
      : null;
  }

  /** Takes what the workspace service knows into the held transfers. */
  function followWorkspaces(): void {
    for (const held of transfers) {
      const known = held.known ?? knownOf(held);
      if (known === null) {
        continue;
      }
      const ownerName = selectedOwnerName(held) ?? held.ownerName;
      change(held.id, { known, ownerName });
      if (
        known.side === "former_owner" &&
        ownerName === null &&
        held.read === "none"
      ) {
        readOwnerName(held);
      }
    }
  }

  function readOwnerName({ id, workspaceId }: HeldTransfer): void {
    change(id, { read: "running" });
    void answerOnceReadsGoOn(account, () =>
      account.readWorkspaceData("getWorkspace", { workspaceId }),
    )
      .catch((): WorkspaceReadResult<never> => ({
        ok: false,
        reason: "unavailable",
      }))
      .then((result) => run(() => answered(id, result)));
  }

  function answered(
    id: number,
    result: WorkspaceReadResult<WorkspaceViewResponse>,
  ): void {
    // No ID is used again, so the answer for a notice that was dismissed,
    // replaced, or dropped finds none.
    const held = transfers.find((transfer) => transfer.id === id);
    if (closed || held === undefined) {
      return;
    }
    if (isHeldBack(result) && held.ownerName === null) {
      // Held back or overtaken: the server was not asked, and reads go on.
      readOwnerName(held);
      return;
    }
    if (!result.ok) {
      log(`The new owner's name did not load (${result.reason}).`);
    }
    const read = result.ok
      ? result.value.members.find((member) => member.id === held.ownerMemberId)
      : undefined;
    change(id, {
      read: "ended",
      // The selected workspace's people are newer than the read.
      ownerName: held.ownerName ?? read?.displayName ?? null,
    });
  }

  function transferred(frame: AccountOwnershipTransferredFrame): void {
    lastId += 1;
    transfers = [
      ...transfers.filter((held) => held.workspaceId !== frame.workspaceId),
      {
        id: lastId,
        workspaceId: frame.workspaceId,
        previousOwnerMemberId: frame.previousOwnerMemberId,
        ownerMemberId: frame.ownerMemberId,
        transferredAt: frame.transferredAt,
        known: null,
        ownerName: null,
        read: "none" as const,
      },
    ].slice(-MAX_OWNERSHIP_NOTICES);
    followWorkspaces();
    if (
      workspaces.listLoaded() &&
      workspaces.ownMemberId(frame.workspaceId) === null
    ) {
      // Once for each frame, so that a workspace that the list never holds
      // costs one load.
      workspaces.reloadList();
    }
  }

  function messageReceived(message: ServerMessage): void {
    if (
      device !== null &&
      message.kind === "frame" &&
      message.frame.type === "account.ownership_transferred"
    ) {
      transferred(message.frame);
    }
  }

  function accountChanged(status: AccountStatus): void {
    const next = heldDevice(device, status);
    if (next !== device) {
      device = next;
      transfers = [];
    }
  }

  function dismiss(ids: readonly number[]): boolean {
    const before = transfers.length;
    transfers = transfers.filter((held) => !ids.includes(held.id));
    return transfers.length !== before;
  }

  const removers = [
    account.onStatusChange((status) => run(() => accountChanged(status))),
    connection.onMessage((message) => run(() => messageReceived(message))),
    workspaces.onChange(() => run(followWorkspaces)),
  ];
  accountChanged(account.status());

  return Object.freeze({
    state: () => current,
    onChange: (listener: (state: OwnershipNoticeState) => void) => {
      const entry = (state: OwnershipNoticeState) => listener(state);
      listeners.add(entry);
      return () => {
        listeners.delete(entry);
      };
    },
    dismiss: (ids: readonly number[]) => run(() => !closed && dismiss(ids)),
    close: () => {
      if (closed) {
        return;
      }
      closed = true;
      for (const remove of removers) {
        remove();
      }
      listeners.clear();
    },
  });
}
