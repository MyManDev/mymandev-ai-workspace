import {
  AGENT_ROUTE_ERRORS,
  type MemberId,
  type ProjectId,
  type WorkspaceId,
} from "@mymandev/protocol";
import { expect, test } from "vitest";
import { INVOKE_CHANNELS } from "../shared/ipc-channels.ts";
import {
  AGENT_LIMITS,
  CREATE_AGENT_REFUSALS,
  CreateAgentResultSchema,
  type AccountStatus,
  type CreateAgentResult,
} from "../shared/ipc-contract.ts";
import {
  createAgentCreation,
  registerAgentCreationIpc,
} from "./agent-creation-ipc.ts";
import {
  AGENT_CREATION_FAILURES,
  type AgentCreationFailure,
  workspaceActionFailed,
  workspaceActionFailureOf,
  workspaceActionRequest,
  type WorkspaceActionResult,
  workspaceActionSent,
} from "./api-actions.ts";
import { APP_ENTRY_URL } from "./app-protocol.ts";
import type {
  IpcFrame,
  IpcInvokeEvent,
  IpcInvokeListener,
  StatusReceiver,
} from "./ipc.ts";
import type { WorkspaceState } from "./workspace/service.ts";

// Creating an agent from the agent panel (#294): the renderer names the
// open project and the agent's name, and the main process checks both,
// sends the name only, once, and checks that the answer is its own.

const DEV_URL = "http://localhost:5173/";

/** A lowercase UUIDv7 that ends in `n`. */
function id(n: number): string {
  return `0192f0a0-7b3c-7d4e-8f50-${n.toString(16).padStart(12, "0")}`;
}

const WORKSPACE = id(0xa1) as WorkspaceId;
const PROJECT = id(0xe1) as ProjectId;
const OTHER_PROJECT = id(0xe2) as ProjectId;
const OWN_MEMBER = id(0xc1) as MemberId;
const OTHER_MEMBER = id(0xc2) as MemberId;
const DEVICE_ID = id(0xd1);
const OTHER_DEVICE_ID = id(0xd2);
const AGENT = id(0xf1);
const NAME = "Reviewer";

const SIGNED_IN: AccountStatus = Object.freeze({
  revision: 1,
  account: Object.freeze({
    kind: "signed_in",
    login: "octocat",
    displayName: "The Octocat",
    deviceId: DEVICE_ID,
    signInExpiresAt: "2026-12-02T10:00:00.000Z",
  }),
  signIn: Object.freeze({ kind: "idle" }),
  lastOutcome: null,
  deviceKey: "ready",
  replacementPending: false,
  apiOrigin: "set",
  device: "signed_in",
}) satisfies AccountStatus;

type Answer = WorkspaceActionResult<unknown, AgentCreationFailure>;

function created(overrides: Record<string, unknown> = {}): Answer {
  return {
    ok: true,
    value: {
      agent: {
        id: AGENT,
        projectId: PROJECT,
        name: NAME,
        ownerMemberId: OWN_MEMBER,
        disabledAt: null,
        hostDeviceId: DEVICE_ID,
        ...overrides,
      },
    },
  };
}

interface Sent {
  readonly name: string;
  readonly params: unknown;
  readonly body: unknown;
}

function harness() {
  let status: AccountStatus = SIGNED_IN;
  let workspace: Pick<WorkspaceState, "selectedWorkspaceId" | "openProjectId"> =
    { selectedWorkspaceId: WORKSPACE, openProjectId: PROJECT };
  let ownMember: MemberId | null = OWN_MEMBER;
  const sent: Sent[] = [];
  const answers: ((answer: Answer) => void)[] = [];
  const logs: string[] = [];
  let reloads = 0;
  let throwOnSend = false;
  /** When set, every send answers it at once. */
  let immediate: Answer | null = created();
  const creation = createAgentCreation({
    account: {
      status: () => status,
      sendWorkspaceAction: ((name: string, params: unknown, body: unknown) => {
        if (throwOnSend) {
          throw new Error(`secret ${NAME}`);
        }
        sent.push({ name, params, body });
        // As the account service: the allowlist refuses what is outside
        // the request schema before anything is sent.
        if (workspaceActionRequest("createAgent", params, body) === null) {
          return Promise.resolve(workspaceActionFailed("invalid"));
        }
        if (immediate !== null) {
          return Promise.resolve(immediate);
        }
        return new Promise<Answer>((resolve) => answers.push(resolve));
      }) as never,
    },
    agents: {
      requestReload: () => {
        reloads += 1;
      },
    },
    workspaces: {
      state: () => workspace as WorkspaceState,
      ownMemberId: (workspaceId: WorkspaceId) =>
        workspaceId === WORKSPACE ? ownMember : null,
    },
    log: (line) => logs.push(line),
  });
  return {
    creation,
    sent,
    answers,
    logs,
    reloads: () => reloads,
    setStatus(next: AccountStatus) {
      status = next;
    },
    setWorkspace(next: typeof workspace) {
      workspace = next;
    },
    setOwnMember(next: MemberId | null) {
      ownMember = next;
    },
    answerWith(next: Answer | null) {
      immediate = next;
    },
    throwOnSend() {
      throwOnSend = true;
    },
  };
}

function expectParsed(result: CreateAgentResult): CreateAgentResult {
  expect(CreateAgentResultSchema.parse(result)).toEqual(result);
  return result;
}

test("a creation sends the open project and the name only, once, and answers the new agent's ID", async () => {
  const h = harness();
  const result = await h.creation.create(PROJECT, NAME);

  expect(expectParsed(result)).toEqual({ outcome: "ok", agentId: AGENT });
  expect(h.sent).toEqual([
    {
      name: "createAgent",
      params: { projectId: PROJECT },
      body: { name: NAME },
    },
  ]);
  // The allowlist sends the name alone to the protocol's route.
  const request = workspaceActionRequest(
    "createAgent",
    h.sent[0]?.params,
    h.sent[0]?.body,
  );
  expect(request?.route).toEqual({
    method: "POST",
    path: "/projects/:projectId/agents",
  });
  expect(request?.body).toEqual({ name: NAME });
  expect(h.reloads()).toBe(1);
  expect(h.logs).toEqual([]);
});

test("a project that is not the open one, or no selected workspace, is refused without a request", async () => {
  const h = harness();
  expect(expectParsed(await h.creation.create(OTHER_PROJECT, NAME))).toEqual({
    outcome: "refused",
    reason: "not_open",
    retryAfterMs: null,
  });
  h.setWorkspace({ selectedWorkspaceId: null, openProjectId: PROJECT });
  expect(await h.creation.create(PROJECT, NAME)).toMatchObject({
    reason: "not_open",
  });
  h.setWorkspace({ selectedWorkspaceId: WORKSPACE, openProjectId: null });
  expect(await h.creation.create(PROJECT, NAME)).toMatchObject({
    reason: "not_open",
  });
  expect(h.sent).toEqual([]);
  expect(h.reloads()).toBe(0);
});

test("an ID that is not one is invalid without a request, and a name outside the protocol's rule is refused by the allowlist", async () => {
  const h = harness();
  for (const projectId of [
    "",
    "project",
    PROJECT.toUpperCase(),
    7 as unknown as string,
  ]) {
    expect(await h.creation.create(projectId, NAME)).toEqual({
      outcome: "refused",
      reason: "invalid",
      retryAfterMs: null,
    });
  }
  expect(
    await h.creation.create(PROJECT, { name: NAME } as unknown as string),
  ).toMatchObject({ reason: "invalid" });
  expect(h.sent).toEqual([]);
  for (const name of ["", "   ", "a\nb", "a\u202eb", "x".repeat(65)]) {
    expect(
      expectParsed(await h.creation.create(PROJECT, name)),
      JSON.stringify(name),
    ).toEqual({ outcome: "refused", reason: "invalid", retryAfterMs: null });
  }
  // Refused by the allowlist, which sent nothing: no reload is asked for.
  expect(h.reloads()).toBe(0);
  // A name of 64 characters, astral ones included, passes.
  const longest = "\u{1F600}".repeat(64);
  h.answerWith(created({ name: longest }));
  expect(await h.creation.create(PROJECT, longest)).toEqual({
    outcome: "ok",
    agentId: AGENT,
  });
});

test("while the device record cannot be read, a creation is unavailable rather than signed out, and nothing is sent", async () => {
  const h = harness();
  h.setStatus({ ...SIGNED_IN, device: "unavailable" });
  expect(expectParsed(await h.creation.create(PROJECT, NAME))).toEqual({
    outcome: "refused",
    reason: "unavailable",
    retryAfterMs: null,
  });
  expect(h.sent).toEqual([]);
});

test("without a signed-in device with a ready key, nothing is sent", async () => {
  const h = harness();
  for (const status of [
    { ...SIGNED_IN, account: { kind: "signed_out" } },
    { ...SIGNED_IN, deviceKey: "loading" },
    { ...SIGNED_IN, device: "none" },
    { ...SIGNED_IN, apiOrigin: "unset" },
  ]) {
    h.setStatus(status as AccountStatus);
    expect(await h.creation.create(PROJECT, NAME)).toEqual({
      outcome: "refused",
      reason: "not_signed_in",
      retryAfterMs: null,
    });
  }
  expect(h.sent).toEqual([]);
});

test("a second creation while one waits is busy, and the next one after the answer goes", async () => {
  const h = harness();
  h.answerWith(null);
  const first = h.creation.create(PROJECT, NAME);
  expect(await h.creation.create(PROJECT, "Builder")).toEqual({
    outcome: "refused",
    reason: "busy",
    retryAfterMs: null,
  });
  expect(h.sent).toHaveLength(1);
  h.answers[0]?.(created());
  expect(await first).toEqual({ outcome: "ok", agentId: AGENT });
  h.answerWith(created({ name: "Builder" }));
  expect(await h.creation.create(PROJECT, "Builder")).toEqual({
    outcome: "ok",
    agentId: AGENT,
  });
  expect(h.sent).toHaveLength(2);
  // A failed creation frees the line too.
  h.answerWith(workspaceActionSent(workspaceActionFailed("unknown")));
  expect(await h.creation.create(PROJECT, NAME)).toEqual({
    outcome: "unknown",
  });
  h.answerWith(created());
  expect(await h.creation.create(PROJECT, NAME)).toMatchObject({
    outcome: "ok",
  });
});

test("each failure of the write maps to its refusal, a wait only for the waits, and every request that may have been sent reloads the agents", async () => {
  const expected: Record<AgentCreationFailure, string> = {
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
  };
  expect(Object.keys(expected).sort()).toEqual(
    [...AGENT_CREATION_FAILURES].sort(),
  );
  for (const reason of AGENT_CREATION_FAILURES) {
    for (const sent of [false, true]) {
      const h = harness();
      const failure: WorkspaceActionResult<never, AgentCreationFailure> =
        reason === "too_soon" || reason === "rate_limited"
          ? workspaceActionFailed(reason, 1_500)
          : workspaceActionFailed(reason);
      h.answerWith(
        sent ? workspaceActionSent<AgentCreationFailure>(failure) : failure,
      );
      const result = expectParsed(await h.creation.create(PROJECT, NAME));
      const outcome = expected[reason];
      if (outcome === "unknown") {
        expect(result, reason).toEqual({ outcome: "unknown" });
      } else {
        expect(result, reason).toEqual({
          outcome: "refused",
          reason: outcome,
          retryAfterMs:
            reason === "too_soon" || reason === "rate_limited" ? 1_500 : null,
        });
      }
      expect(h.reloads(), `${reason} ${String(sent)}`).toBe(sent ? 1 : 0);
      expect(h.sent).toHaveLength(1);
    }
  }
  // Every refusal of the contract but the main process's own comes from a
  // failure of the write.
  const fromWrites = new Set(Object.values(expected));
  for (const refusal of CREATE_AGENT_REFUSALS) {
    expect(
      fromWrites.has(refusal) || refusal === "not_open" || refusal === "busy",
      refusal,
    ).toBe(true);
  }
  // Every code that the route answers beyond the common ones is its own
  // refusal.
  for (const code of AGENT_ROUTE_ERRORS.createAgent) {
    if (code === "bad_request" || code === "internal_error") {
      continue;
    }
    const failure = workspaceActionFailureOf(
      { ok: false, reason: "refused", code },
      "createAgent",
    );
    expect(expected[failure], code).not.toBe("failed");
  }
});

test("an answer that is not this request's is unknown", async () => {
  const cases: [string, Answer, (h: ReturnType<typeof harness>) => void][] = [
    ["another project", created({ projectId: OTHER_PROJECT }), () => undefined],
    ["another name", created({ name: "Builder" }), () => undefined],
    [
      "another owner",
      created({ ownerMemberId: OTHER_MEMBER }),
      () => undefined,
    ],
    [
      "no own person",
      created(),
      (h) => {
        h.setOwnMember(null);
      },
    ],
    [
      "another host",
      created({ hostDeviceId: OTHER_DEVICE_ID }),
      () => undefined,
    ],
  ];
  for (const [label, answer, prepare] of cases) {
    const h = harness();
    prepare(h);
    h.answerWith(answer);
    expect(await h.creation.create(PROJECT, NAME), label).toEqual({
      outcome: "unknown",
    });
    // It may have created an agent: the agents reload.
    expect(h.reloads(), label).toBe(1);
    expect(h.logs, label).toEqual([
      "An agent creation was answered for another request.",
    ]);
  }
  // A server before #342 sends no host device.
  const h = harness();
  h.answerWith(created({ hostDeviceId: undefined }));
  expect(await h.creation.create(PROJECT, NAME)).toEqual({
    outcome: "ok",
    agentId: AGENT,
  });
});

test("a send that throws is unknown, reloads the agents, and logs fixed text; after close nothing is sent", async () => {
  const h = harness();
  h.throwOnSend();
  expect(await h.creation.create(PROJECT, NAME)).toEqual({
    outcome: "unknown",
  });
  expect(h.reloads()).toBe(1);
  expect(h.logs).toEqual(["Creating an agent could not be sent."]);
  for (const line of h.logs) {
    for (const hidden of [NAME, PROJECT, WORKSPACE, DEVICE_ID, "secret"]) {
      expect(line).not.toContain(hidden);
    }
  }

  const g = harness();
  g.creation.close();
  expect(await g.creation.create(PROJECT, NAME)).toEqual({
    outcome: "refused",
    reason: "unavailable",
    retryAfterMs: null,
  });
  expect(g.sent).toEqual([]);
});

// The channel.

function frame(url: string, parent: IpcFrame | null = null): IpcFrame {
  return { url, parent, detached: false, isDestroyed: () => false };
}

function receiver(url: string = DEV_URL): StatusReceiver {
  return {
    mainFrame: frame(url),
    isDestroyed: () => false,
    send: () => undefined,
    once: () => undefined,
  };
}

function event(senderFrame: IpcFrame | null): IpcInvokeEvent {
  return { senderFrame, sender: receiver() };
}

function register(
  answer: () => Promise<CreateAgentResult> = () =>
    Promise.resolve({ outcome: "ok", agentId: AGENT }),
  appUrl: string = DEV_URL,
) {
  const calls: [string, string][] = [];
  const handlers = new Map<string, IpcInvokeListener>();
  registerAgentCreationIpc(
    { handle: (channel, listener) => handlers.set(channel, listener) },
    appUrl,
    {
      creation: {
        create: (projectId, name) => {
          calls.push([projectId, name]);
          return answer();
        },
      },
    },
  );
  const call = (args: unknown[], sender: IpcFrame | null = frame(appUrl)) => {
    const handler = handlers.get(INVOKE_CHANNELS.createAgent);
    if (handler === undefined) {
      throw new Error("No handler for the agent creation.");
    }
    return handler(event(sender), ...args);
  };
  return { handlers, calls, call };
}

test("the agent creation channel is registered, and nothing else", () => {
  const { handlers } = register();
  expect([...handlers.keys()]).toEqual([INVOKE_CHANNELS.createAgent]);
  expect(INVOKE_CHANNELS.createAgent).toBe("agents:create");
});

test("the handler takes exactly a project ID and a name from the application, and its result is parsed by the contract", async () => {
  const { calls, call } = register(undefined, APP_ENTRY_URL);
  expect(() => call([PROJECT, NAME], null)).toThrow(
    `The call on ${INVOKE_CHANNELS.createAgent} was refused: the sender is not the application.`,
  );
  expect(() => call([PROJECT, NAME], frame("https://example.com/"))).toThrow();
  for (const args of [
    [],
    [PROJECT],
    [PROJECT, NAME, "claude"],
    [PROJECT, NAME, { hostDeviceId: DEVICE_ID }],
    [PROJECT.toUpperCase(), NAME],
    ["project", NAME],
    [7, NAME],
    [PROJECT, ""],
    [PROJECT, "x".repeat(AGENT_LIMITS.agentName + 1)],
    [PROJECT, 7],
    [PROJECT, { name: NAME }],
    [{ projectId: PROJECT, name: NAME }],
  ]) {
    expect(() => call(args), JSON.stringify(args)).toThrow();
  }
  expect(calls).toEqual([]);

  await expect(call([PROJECT, NAME])).resolves.toEqual({
    outcome: "ok",
    agentId: AGENT,
  });
  await expect(
    call([PROJECT, "\u{1F600}".repeat(AGENT_LIMITS.agentName)]),
  ).resolves.toMatchObject({ outcome: "ok" });
  expect(calls).toEqual([
    [PROJECT, NAME],
    [PROJECT, "\u{1F600}".repeat(AGENT_LIMITS.agentName)],
  ]);
});

test("a result outside the contract does not reach the renderer", async () => {
  for (const result of [
    { outcome: "ok", agentId: "agent" },
    { outcome: "ok", agentId: AGENT, hostDeviceId: DEVICE_ID, extra: 1 },
    { outcome: "refused", reason: "agent_limit", retryAfterMs: 1_000 },
    { outcome: "refused", reason: "rate_limited", retryAfterMs: null },
    { outcome: "refused", reason: "secret", retryAfterMs: null },
  ]) {
    const { call } = register(() =>
      Promise.resolve(result as unknown as CreateAgentResult),
    );
    const answer = Promise.resolve(call([PROJECT, NAME]));
    if (result.outcome === "ok" && "extra" in result) {
      // Unknown keys are dropped: only the fields of the contract cross.
      await expect(answer).resolves.toEqual({ outcome: "ok", agentId: AGENT });
    } else {
      await expect(answer, JSON.stringify(result)).rejects.toThrow();
    }
  }
});

test("the contract's limit of a name is the protocol's", async () => {
  const { LIMITS } = await import("@mymandev/protocol");
  expect(AGENT_LIMITS.agentName).toBe(LIMITS.agentName);
});
