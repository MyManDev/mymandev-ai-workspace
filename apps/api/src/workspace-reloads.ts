import {
  activePeopleOf,
  type Database,
  LostCommitError,
} from "@mymandev/database";
import { PROTOCOL_VERSION, type WorkspaceId } from "@mymandev/protocol";
import type { FastifyBaseLogger } from "fastify";
import type { ConnectionRegistry, EventHandler } from "./gateway.ts";

/**
 * The wait after a lost commit: a server that is still there finishes the
 * COMMIT meanwhile. The wait doubles while the database does not answer.
 */
export const FIRST_RELOAD_WAIT_MS = 1_000;

/**
 * The longest wait between two attempts, and the shortest time between two
 * rounds of frames, however many commits are lost.
 */
export const MAX_RELOAD_WAIT_MS = 30_000;

declare module "fastify" {
  interface FastifyRequest {
    /**
     * The workspaces whose members can see what the request changes. The
     * membership check of the routes under `/workspaces/:workspaceId` and
     * `/projects/:projectId` sets it; every other route sets it inside its
     * transaction, once the change named them. It stays null when no other
     * member can see the change, such as a sign-out.
     */
    changedWorkspaces: readonly WorkspaceId[] | null;
  }
}

export type WorkspaceReloadsOptions = Readonly<{
  database: Database;
  connections: ConnectionRegistry;
  log: FastifyBaseLogger;
}>;

/**
 * Makes the subscribers of a workspace load it again after a commit that lost
 * its answer (`LostCommitError`): the change may be stored, but nobody can
 * send its event any more. Each subscribed connection gets a fresh
 * `workspace.subscribed`, after which a device always reloads the workspace
 * over HTTP. Only the workspaces of the change are told, because the reload
 * stops the agent runs that execute in the workspace on a subscribed device.
 *
 * Nothing is sent before the database answers again, because a reload would
 * fail as the change did, and one round serves every commit that was lost
 * until then, so an outage costs a connection one frame per workspace.
 */
export class WorkspaceReloads {
  readonly #options: WorkspaceReloadsOptions;
  #workspaces = new Set<WorkspaceId>();
  /** Set from the first lost commit until a round's rest ends with nothing to do. */
  #timer: NodeJS.Timeout | null = null;
  #closed = false;

  constructor(options: WorkspaceReloadsOptions) {
    this.#options = options;
  }

  /** Notes who loads again if `error` is a lost commit; any other error changes nothing. */
  afterError(error: unknown, changed: readonly WorkspaceId[]): void {
    if (!(error instanceof LostCommitError) || this.#closed) {
      return;
    }
    for (const workspaceId of changed) {
      this.#workspaces.add(workspaceId);
    }
    if (this.#timer === null && this.#workspaces.size > 0) {
      this.#runIn(FIRST_RELOAD_WAIT_MS, FIRST_RELOAD_WAIT_MS);
    }
  }

  /** `handler`, whose lost commits make the event's workspace load again. */
  afterEvents(handler: EventHandler): EventHandler {
    return async (event, context) => {
      try {
        return await handler(event, context);
      } catch (error) {
        this.afterError(error, [event.workspaceId]);
        throw error;
      }
    };
  }

  close(): void {
    this.#closed = true;
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
    }
  }

  #runIn(ms: number, retryMs: number): void {
    if (this.#closed) {
      return;
    }
    this.#timer = setTimeout(() => void this.#round(retryMs), ms);
    this.#timer.unref();
  }

  async #round(retryMs: number): Promise<void> {
    const workspaces = this.#workspaces;
    if (workspaces.size === 0) {
      this.#timer = null;
      return;
    }
    this.#workspaces = new Set();
    try {
      await this.#tell(workspaces);
    } catch (error) {
      if (this.#closed) {
        return;
      }
      for (const workspaceId of workspaces) {
        this.#workspaces.add(workspaceId);
      }
      this.#options.log.warn(
        { err: error, retryInMs: retryMs },
        "workspaces not told to load again after a lost commit",
      );
      this.#runIn(retryMs, Math.min(retryMs * 2, MAX_RELOAD_WAIT_MS));
      return;
    }
    this.#runIn(MAX_RELOAD_WAIT_MS, FIRST_RELOAD_WAIT_MS);
  }

  /** Reads the people first, so that a database that fails again sent nothing. */
  async #tell(workspaces: ReadonlySet<WorkspaceId>): Promise<void> {
    const { database, connections, log } = this.#options;
    const subscriptions = connections
      .subscriptions()
      .filter(({ workspaceId }) => workspaces.has(workspaceId));
    const people = await activePeopleOf(
      database,
      subscriptions.map(({ context, workspaceId }) => ({
        workspaceId,
        userId: context.identity.userId,
      })),
    );
    // The lost commit may have ended a membership. These end first, so that
    // the snapshots of the others no longer hold the person.
    const kept = subscriptions.filter((subscription) => {
      const { context, workspaceId, memberId } = subscription;
      const active =
        people.get(workspaceId)?.get(context.identity.userId) === memberId;
      if (!active) {
        connections.endSubscription(subscription);
      }
      return active;
    });
    let sent = 0;
    for (const subscription of kept) {
      const { context, workspaceId, memberId } = subscription;
      // A device that subscribed again meanwhile reloads for that.
      if (connections.subscriptionOf(context, workspaceId) !== subscription) {
        continue;
      }
      const onlineMemberIds = connections.subscribe(
        context,
        workspaceId,
        memberId,
      );
      if (
        onlineMemberIds !== null &&
        connections.sendFrame(context, {
          protocolVersion: PROTOCOL_VERSION,
          type: "workspace.subscribed",
          workspaceId,
          onlineMemberIds,
        })
      ) {
        sent += 1;
      }
    }
    log.warn(
      { workspaces: workspaces.size, sent },
      "workspaces told to load again after a lost commit",
    );
  }
}
