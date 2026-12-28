// Creating an agent from the agent panel (#294; the Project Manager's
// decisions of 2026-11-20, whose defaults were accepted on 2026-11-23), in
// the main process: `POST /projects/:projectId/agents`, sent once with the
// account service's `sendWorkspaceAction` (`createAgent` of the write
// allowlist).
//
// - Who creates. Any active member of the project's workspace; the API
//   checks it. The request names the project and the agent's name only:
//   the API makes the calling device, this one, the agent's host device and
//   the caller's person its owner. Nothing from the renderer chooses a
//   device, an owner, or a provider kind, and an agent has no provider kind
//   of its own: a run names its provider connection (ADR 0007, update of
//   2026-11-14).
// - Refused locally, without a request: a project ID that is not one, a
//   project that is not the open one of the selected workspace
//   (`not_open`), a name outside the protocol's rule (`invalid`, from the
//   allowlist's request schema), and a second creation while one waits
//   (`busy`).
// - Sent once. The same name sent again would create a second agent, so
//   nothing here ever sends it again, also not after `unknown`, a timeout,
//   or a thrown error. The person decides.
// - After every request that may have reached the API
//   (`workspaceActionMayHaveSent`), whatever its outcome, the agent
//   activity is asked to reload (`requestReload`), so that an agent whose
//   answer or `workspace.agent.created` event was lost still shows. The
//   agent itself shows only through the agent activity.
// - An answer whose agent does not name the project and the name that were
//   sent, whose owner is not the account's own person in the workspace, or
//   whose host device is another device, is not this request's answer: it
//   is `unknown`.
//
// The logs are fixed text, never an ID or a name.
import {
  type CreateAgentResponse,
  type DeviceId,
  type ProjectId,
  ProjectIdSchema,
  type WorkspaceId,
} from "@mymandev/protocol";
import { INVOKE_CHANNELS } from "../shared/ipc-channels.ts";
import type {
  CreateAgentRefusal,
  CreateAgentResult,
} from "../shared/ipc-contract.ts";
import type { AccountService } from "./account.ts";
import {
  type AgentCreationFailure,
  type WorkspaceActionResult,
  workspaceActionMayHaveSent,
} from "./api-actions.ts";
import type { AgentActivityService } from "./agents/service.ts";
import { pausedDevice, signedInDevice } from "./held-device.ts";
import { createInvokeHandler, type IpcRegistry } from "./ipc.ts";
import type { WorkspaceService } from "./workspace/service.ts";

/**
 * Each failure of an agent creation and what the panel gets: every code of
 * `AGENT_ROUTE_ERRORS.createAgent` beyond the common ones has its own
 * refusal; `bad_request` is `failed`, `unauthorized` `not_signed_in`, and
 * `internal_error` `unknown`, as for every write. The codes that no agent
 * creation answers are `failed`.
 */
const AGENT_OUTCOMES = {
  invalid: "invalid",
  too_soon: "too_soon",
  not_signed_in: "not_signed_in",
  unavailable: "unavailable",
  forbidden: "failed",
  not_found: "not_found",
  conflict: "conflict",
  already_member: "failed",
  invitation_invalid: "failed",
  join_requests_closed: "failed",
  workspace_not_found: "failed",
  device_too_new: "failed",
  unclaimed_limit: "failed",
  project_limit: "failed",
  repository_limit: "failed",
  grant_limit: "failed",
  provider_connection_limit: "failed",
  rate_limited: "rate_limited",
  unknown: "unknown",
  failed: "failed",
  agent_limit: "agent_limit",
} satisfies Record<AgentCreationFailure, CreateAgentRefusal | "unknown">;
Object.freeze(AGENT_OUTCOMES);

const UNKNOWN: CreateAgentResult = Object.freeze({ outcome: "unknown" });

function refused(
  reason: CreateAgentRefusal,
  retryAfterMs: number | null = null,
): CreateAgentResult {
  return Object.freeze({ outcome: "refused", reason, retryAfterMs });
}

/** The result of a failed creation, with its wait for the waits only. */
function failedResult(
  result: Extract<
    WorkspaceActionResult<unknown, AgentCreationFailure>,
    { ok: false }
  >,
): CreateAgentResult {
  const outcome = AGENT_OUTCOMES[result.reason];
  if (outcome === "unknown") {
    return UNKNOWN;
  }
  return "retryAfterMs" in result
    ? refused(outcome, result.retryAfterMs)
    : refused(outcome);
}

export interface AgentCreationOptions {
  readonly account: Pick<AccountService, "status" | "sendWorkspaceAction">;
  /** Asked to reload after every request that may have reached the API. */
  readonly agents: Pick<AgentActivityService, "requestReload">;
  /** The open project, and the account's own person in its workspace. */
  readonly workspaces: Pick<WorkspaceService, "state" | "ownMemberId">;
  /**
   * Receives fixed messages, never an ID or a name. An error that it
   * throws is ignored.
   */
  readonly log?: (message: string) => void;
}

export interface AgentCreation {
  /**
   * Creates an agent in the open project, after the checks above; sent at
   * most once, and never again on its own. Never rejects.
   */
  readonly create: (
    projectId: string,
    name: string,
  ) => Promise<CreateAgentResult>;
  /** Refuses every later creation, for the quit. */
  readonly close: () => void;
}

/** Whether an answer is the one of this request. */
function isOwnAnswer(
  agent: CreateAgentResponse["agent"],
  sent: {
    readonly projectId: ProjectId;
    readonly name: string;
    readonly ownMemberId: string | null;
    readonly deviceId: string;
  },
): boolean {
  return (
    agent.projectId === sent.projectId &&
    agent.name === sent.name &&
    // A null own person matches no owner.
    agent.ownerMemberId === sent.ownMemberId &&
    // A server between #325 and #344 (#342) sends no host device; any
    // other device is another request's agent. Remove the exception once
    // no server of that range can answer (see
    // `apps/desktop/docs/projects-and-chat.md#creating-an-agent`).
    (agent.hostDeviceId === undefined ||
      agent.hostDeviceId === (sent.deviceId as DeviceId))
  );
}

export function createAgentCreation(
  options: AgentCreationOptions,
): AgentCreation {
  const { account, agents, workspaces } = options;

  function log(message: string): void {
    try {
      options.log?.(message);
    } catch {
      // A failing log changes nothing.
    }
  }

  let closed = false;
  /** A creation is waiting for its answer. */
  let creating = false;

  async function create(
    projectValue: string,
    name: string,
  ): Promise<CreateAgentResult> {
    if (closed) {
      return refused("unavailable");
    }
    // The contract checked both already; the types do not hold at runtime.
    const parsed = ProjectIdSchema.safeParse(projectValue);
    if (!parsed.success || typeof name !== "string") {
      return refused("invalid");
    }
    const projectId = parsed.data;
    const state = workspaces.state();
    const workspaceId: WorkspaceId | null = state.selectedWorkspaceId;
    if (workspaceId === null || state.openProjectId !== projectId) {
      return refused("not_open");
    }
    if (creating) {
      return refused("busy");
    }
    const status = account.status();
    const deviceId = signedInDevice(status);
    if (deviceId === null) {
      return refused(
        pausedDevice(status) === null ? "not_signed_in" : "unavailable",
      );
    }
    creating = true;
    let answer: WorkspaceActionResult<
      CreateAgentResponse,
      AgentCreationFailure
    >;
    try {
      answer = await account.sendWorkspaceAction(
        "createAgent",
        { projectId },
        { name },
      );
    } catch {
      // A fixed message: never the error, which might hold the name.
      log("Creating an agent could not be sent.");
      agents.requestReload();
      return UNKNOWN;
    } finally {
      creating = false;
    }
    if (workspaceActionMayHaveSent(answer)) {
      agents.requestReload();
    }
    if (!answer.ok) {
      return failedResult(answer);
    }
    const { agent } = answer.value;
    if (
      !isOwnAnswer(agent, {
        projectId,
        name,
        ownMemberId: workspaces.ownMemberId(workspaceId),
        deviceId,
      })
    ) {
      log("An agent creation was answered for another request.");
      return UNKNOWN;
    }
    return Object.freeze({ outcome: "ok", agentId: agent.id });
  }

  return Object.freeze({
    create: async (projectId: string, name: string) => {
      try {
        return await create(projectId, name);
      } catch {
        log("Creating an agent failed.");
        return UNKNOWN;
      }
    },
    close: () => {
      closed = true;
    },
  });
}

export interface AgentCreationIpcOptions {
  readonly creation: Pick<AgentCreation, "create">;
}

/**
 * Registers the handler of `agents:create` (#294). It checks the sender
 * and the arguments first (`createInvokeHandler`): the project ID as a
 * lowercase UUIDv7 and a name of 1 to 64 characters, with no extra
 * argument. The result is parsed by the contract, so only fixed codes, a
 * wait, or the new agent's ID reach the renderer. The creation is sent at
 * most once; this handler never calls it again. Call it before the first
 * window loads.
 */
export function registerAgentCreationIpc(
  ipc: IpcRegistry,
  appUrl: string,
  options: AgentCreationIpcOptions,
): void {
  const { creation } = options;
  ipc.handle(
    INVOKE_CHANNELS.createAgent,
    createInvokeHandler(
      INVOKE_CHANNELS.createAgent,
      appUrl,
      (_event, [projectId, name]) => creation.create(projectId, name),
    ),
  );
}
