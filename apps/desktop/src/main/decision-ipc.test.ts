import { readFileSync } from "node:fs";
import {
  type AgentListItem,
  AgentListItemSchema,
  type AgentRunListItem,
  AgentRunListItemSchema,
  type ChatMessage,
  type ChatMessageAuthor,
  ChatMessageSchema,
  type Decision,
  DECISION_CHOICES,
  DECISION_COUNT_LIMITS,
  DECISION_STATES,
  DecisionSchema,
  LIMITS,
  type MemberId,
  type ProjectId,
  RECENT_CLOSED_DECISIONS,
  type WorkspaceId,
} from "@mymandev/protocol";
import { expect, test } from "vitest";
import { EVENT_CHANNELS, INVOKE_CHANNELS } from "../shared/ipc-channels.ts";
import {
  type AccountStatus,
  type AnswerDecisionResult,
  DECISION_LIMITS,
  DECISION_PROBLEMS,
  DECISION_STATE_VIEWS,
  DECISION_STATUSES,
  type DecisionsView,
  DecisionsViewSchema,
} from "../shared/ipc-contract.ts";
import { WORKSPACE_READ_FAILURES } from "./api-reads.ts";
import { UNKNOWN_AGENT_NAME } from "./chat/service.ts";
import {
  DECISION_PUBLISH_INTERVAL_MS,
  type DecisionIpcOptions,
  registerDecisionIpc,
} from "./decision-ipc.ts";
import type { DecisionState } from "./decisions/service.ts";
import type { IpcFrame, IpcInvokeListener, StatusReceiver } from "./ipc.ts";
import { UNKNOWN_MEMBER_NAME } from "./workspace/service.ts";

const DEV_URL = "http://localhost:5173/";

/** A lowercase UUIDv7 that ends in `n`. */
function id(n: number): string {
  return `0192f0a0-7b3c-7d4e-8f50-${n.toString(16).padStart(12, "0")}`;
}

const WORKSPACE = id(0xa1) as WorkspaceId;
const PROJECT = id(0xe1) as ProjectId;
const OTHER_PROJECT = id(0xe2) as ProjectId;
const ME = id(0xc1);
const SOMEONE = id(0xc2);
const DEVICE = id(0xd1);
const OTHER_DEVICE = id(0xd2);
const AGENT = id(0xf1);
const AGENT_ELSEWHERE = id(0xf2);
const AGENT_OF_OTHER = id(0xf3);
const REPOSITORY = id(0x2000);
const AT = "2026-12-24T10:00:00.000Z";
const LATER = "2026-12-24T11:00:00.000Z";
const END = "2026-12-25T10:00:00.000Z";

function signedIn(device = "signed_in", deviceId = DEVICE): AccountStatus {
  return {
    apiOrigin: "set",
    device,
    deviceKey: "ready",
    account: { kind: "signed_in", deviceId, login: "octocat" },
  } as unknown as AccountStatus;
}

function agent(agentId: string, name = "Builder"): AgentListItem {
  return AgentListItemSchema.parse({
    id: agentId,
    projectId: PROJECT,
    name,
    ownerMemberId: agentId === AGENT_OF_OTHER ? SOMEONE : ME,
    disabledAt: null,
    hostDeviceId: agentId === AGENT_ELSEWHERE ? OTHER_DEVICE : DEVICE,
  });
}

/** The run of decision `n`, started by message `n` in the repository. */
function run(n: number, overrides: Record<string, unknown> = {}) {
  return AgentRunListItemSchema.parse({
    id: id(0x1000 + n),
    agentId: AGENT,
    projectId: PROJECT,
    repositoryId: REPOSITORY,
    state: "awaiting_input",
    reason: null,
    createdAt: AT,
    finishedAt: null,
    inputMessageId: id(0x3000 + n),
    ...overrides,
  });
}

function message(n: number, body: string): ChatMessage {
  return ChatMessageSchema.parse({
    id: id(0x3000 + n),
    projectId: PROJECT,
    seq: n,
    author: { kind: "member", memberId: SOMEONE },
    body,
    createdAt: AT,
  });
}

function decision(
  n: number,
  overrides: Record<string, unknown> = {},
): Decision {
  return DecisionSchema.parse({
    id: id(0x4000 + n),
    projectId: PROJECT,
    runId: id(0x1000 + n),
    agentId: AGENT,
    question: "Which branch?",
    choices: [],
    answererMemberId: overrides["agentId"] === AGENT_OF_OTHER ? SOMEONE : ME,
    createdAt: AT,
    expiresAt: END,
    state: "open",
    closedAt: null,
    answer: null,
    ...overrides,
  });
}

function answered(n: number, body = "main"): Decision {
  return decision(n, {
    state: "answered",
    closedAt: LATER,
    answer: { body, memberId: ME, answeredAt: LATER },
  });
}

function state(overrides: Partial<DecisionState> = {}): DecisionState {
  return {
    revision: 1,
    status: "ready",
    workspaceId: WORKSPACE,
    projectId: PROJECT,
    open: [decision(1)],
    closed: [],
    ...overrides,
  };
}

/** A service with a state and listeners that the test calls. */
function followed<S>(initial: S) {
  const listeners = new Set<(state: S) => void>();
  let current = initial;
  return {
    listeners,
    state: () => current,
    onChange: (listener: (state: S) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next: S) {
      current = next;
      listeners.forEach((listener) => listener(next));
    },
  };
}

function frame(url: string): IpcFrame {
  return { url, parent: null, detached: false, isDestroyed: () => false };
}

function setUp(initial: DecisionState = state()) {
  const decisions = followed(initial);
  const agents = followed({
    projectId: PROJECT as ProjectId | null,
    agents: [
      agent(AGENT),
      agent(AGENT_ELSEWHERE, "Remote builder"),
      agent(AGENT_OF_OTHER, "Reviewer"),
    ],
    unfinishedRuns: [run(1)] as readonly AgentRunListItem[],
    finishedRuns: [] as readonly AgentRunListItem[],
  });
  const chat = followed({
    projectId: PROJECT as ProjectId | null,
    messages: [message(1, "Build it.\nThen ask.")],
  });
  const repositories = followed({
    projectId: PROJECT as ProjectId | null,
    repositories: [{ repositoryId: REPOSITORY, name: "website" }],
  });
  const account = followed(signedIn());
  const workspaces = followed({});
  const names = new Map([
    [ME, "Ada Lovelace"],
    [SOMEONE, "Grace Hopper"],
  ]);
  const memberName = (memberId: MemberId) =>
    names.get(memberId) ?? UNKNOWN_MEMBER_NAME;
  const answers: unknown[][] = [];
  let result: Promise<AnswerDecisionResult> = Promise.resolve({
    outcome: "ok",
  });
  let timers: { readonly callback: () => void; readonly delayMs: number }[] =
    [];
  const errors: string[] = [];
  const handlers = new Map<string, IpcInvokeListener>();
  const ipc = registerDecisionIpc(
    { handle: (channel, listener) => handlers.set(channel, listener) },
    DEV_URL,
    {
      decisions: {
        ...decisions,
        answer: (...args: unknown[]) => {
          answers.push(args);
          return result;
        },
      },
      agents,
      chat: {
        ...chat,
        authorName: (author: ChatMessageAuthor) =>
          author.kind === "member" ? memberName(author.memberId) : "An agent",
      },
      repositories,
      account: { status: account.state, onStatusChange: account.onChange },
      workspaces: {
        onChange: workspaces.onChange,
        memberName,
        ownMemberId: (workspaceId: WorkspaceId) =>
          workspaceId === WORKSPACE ? (ME as MemberId) : null,
      },
      scheduleTimer: (callback: () => void, delayMs: number) => {
        const timer = { callback, delayMs };
        timers.push(timer);
        return () => {
          timers = timers.filter((other) => other !== timer);
        };
      },
      onError: (text: string) => errors.push(text),
    } as unknown as DecisionIpcOptions,
  );
  const receiver = () => {
    const sent: unknown[][] = [];
    const value: StatusReceiver & { readonly sent: unknown[][] } = {
      mainFrame: frame(DEV_URL),
      sent,
      isDestroyed: () => false,
      send: (...args) => {
        sent.push(args);
      },
      once: () => undefined,
    };
    return value;
  };
  const invoke = (
    channel: string,
    args: readonly unknown[] = [],
    sender: StatusReceiver = receiver(),
    url = DEV_URL,
  ): unknown =>
    handlers.get(channel)?.({ senderFrame: frame(url), sender }, ...args);
  return {
    decisions,
    agents,
    chat,
    repositories,
    account,
    workspaces,
    names,
    answers,
    errors,
    handlers,
    ipc,
    receiver,
    invoke,
    timers: () => timers,
    setResult(next: Promise<AnswerDecisionResult>) {
      result = next;
    },
    view: () => invoke(INVOKE_CHANNELS.getDecisionState) as DecisionsView,
    /** Runs the waiting publish. */
    publish() {
      const waiting = timers;
      timers = [];
      waiting.forEach(({ callback }) => callback());
    },
  };
}

test("the contract's limits, states, and problems are the protocol's and the services'", () => {
  expect(DECISION_LIMITS).toMatchObject({
    open: DECISION_COUNT_LIMITS.openPerProject,
    closed: RECENT_CLOSED_DECISIONS,
    question: LIMITS.decisionQuestion,
    choices: DECISION_CHOICES.max,
    choice: LIMITS.decisionChoice,
    answer: LIMITS.decisionAnswer,
    agentName: LIMITS.agentName,
    personName: LIMITS.displayName,
    repositoryName: LIMITS.name,
  });
  // The longest answer fits the message, with every line break as CR LF.
  expect(DECISION_LIMITS.answerText).toBeGreaterThanOrEqual(
    LIMITS.decisionAnswer * 2,
  );
  expect([...DECISION_STATE_VIEWS]).toEqual([...DECISION_STATES]);
  expect([...DECISION_PROBLEMS]).toEqual([...WORKSPACE_READ_FAILURES]);
});

test("a decision shows its agent, its repository, and the message that started its run by name, and no other ID", () => {
  const { view } = setUp();
  expect(view()).toEqual({
    revision: 0,
    status: "ready",
    workspaceId: WORKSPACE,
    projectId: PROJECT,
    openDecisions: [
      {
        id: id(0x4001),
        state: "open",
        question: "Which branch?",
        choices: [],
        createdAt: AT,
        expiresAt: END,
        closedAt: null,
        agentName: "Builder",
        agentLabel: "Builder",
        agentOwnedByMe: true,
        answererName: "Ada Lovelace",
        answerableHere: true,
        repositoryName: "website",
        message: {
          authorName: "Grace Hopper",
          text: "Build it.\nThen ask.",
          cut: false,
        },
        answer: null,
      },
    ],
    moreOpenDecisions: 0,
    closedDecisions: [],
    moreClosedDecisions: 0,
    waitingForMe: 1,
  });
  const ids = JSON.stringify(view()).match(/0192f0a0[0-9a-f-]*/gu);
  expect(ids).toEqual([WORKSPACE, PROJECT, id(0x4001)]);
});

test("an own agent whose name repeats is called with its number, counted over all own agents, and another person's agent by its name", () => {
  const elsewhere = agent(AGENT_ELSEWHERE);
  const fake = setUp(
    state({
      open: [
        decision(1),
        decision(2, { agentId: AGENT_ELSEWHERE }),
        decision(3, { agentId: AGENT_OF_OTHER }),
      ],
      closed: [{ ...answered(4), agentId: elsewhere.id }],
    }),
  );
  fake.agents.set({
    ...fake.agents.state(),
    agents: [agent(AGENT_OF_OTHER), agent(AGENT), elsewhere],
  });
  const labels = (views: DecisionsView["openDecisions"]) =>
    Object.fromEntries(
      views.map((view) => [view.id, [view.agentName, view.agentLabel]]),
    );
  expect(labels(fake.view().openDecisions)).toEqual({
    [id(0x4001)]: ["Builder", "Builder (1)"],
    [id(0x4002)]: ["Builder", "Builder (2)"],
    [id(0x4003)]: ["Builder", "Builder"],
  });
  expect(labels(fake.view().closedDecisions)).toEqual({
    [id(0x4004)]: ["Builder", "Builder (2)"],
  });

  // The longest name keeps its number.
  const longest = "x".repeat(LIMITS.agentName);
  fake.agents.set({
    ...fake.agents.state(),
    agents: [agent(AGENT, longest), agent(AGENT_ELSEWHERE, longest)],
  });
  expect(fake.view().openDecisions).toContainEqual(
    expect.objectContaining({
      agentName: longest,
      agentLabel: `${longest} (2)`,
    }),
  );
});

test("an answered decision shows its answer, its author, and the time", () => {
  const { view } = setUp(state({ open: [], closed: [answered(1)] }));
  expect(view().closedDecisions).toMatchObject([
    {
      state: "answered",
      closedAt: LATER,
      answerableHere: false,
      answer: { authorName: "Ada Lovelace", text: "main", answeredAt: LATER },
    },
  ]);
  expect(view().waitingForMe).toBe(0);
});

test("what the main process does not know is null or a fixed name", () => {
  const fake = setUp();
  const first = () => fake.view().openDecisions[0];

  fake.chat.set({ projectId: PROJECT, messages: [message(2, "Another")] });
  expect(first()).toMatchObject({ message: null, repositoryName: "website" });
  // What a service holds of another project never mixes in.
  fake.chat.set({ projectId: OTHER_PROJECT, messages: [message(1, "Hi")] });
  expect(first()).toMatchObject({ message: null });
  fake.repositories.set({ ...fake.repositories.state(), projectId: null });
  expect(first()).toMatchObject({ repositoryName: null });

  fake.repositories.set({ projectId: PROJECT, repositories: [] });
  expect(first()).toMatchObject({ repositoryName: null });
  fake.agents.set({
    ...fake.agents.state(),
    unfinishedRuns: [run(1, { repositoryId: null, inputMessageId: undefined })],
  });
  expect(first()).toMatchObject({ message: null, repositoryName: null });

  fake.agents.set({ ...fake.agents.state(), projectId: OTHER_PROJECT });
  fake.names.clear();
  expect(first()).toMatchObject({
    agentName: UNKNOWN_AGENT_NAME,
    agentLabel: UNKNOWN_AGENT_NAME,
    answererName: UNKNOWN_MEMBER_NAME,
    agentOwnedByMe: true,
    answerableHere: false,
  });
});

test("only an open decision of this person's agent on this device is answerable here and counted", () => {
  const fake = setUp(
    state({
      open: [
        decision(1),
        decision(2, { agentId: AGENT_ELSEWHERE }),
        decision(3, { agentId: AGENT_OF_OTHER }),
      ],
      closed: [
        decision(4, { state: "expired", closedAt: END }),
        decision(5, { state: "ended", closedAt: LATER }),
      ],
    }),
  );
  const flags = () => {
    const view = fake.view();
    return [...view.openDecisions, ...view.closedDecisions].map(
      ({ agentOwnedByMe, answerableHere }) => [agentOwnedByMe, answerableHere],
    );
  };
  expect(flags()).toEqual([
    [true, true],
    [true, false],
    [false, false],
    [true, false],
    [true, false],
  ]);
  expect(fake.view().waitingForMe).toBe(1);

  // A pause keeps them; another device hosts another agent.
  fake.account.set(signedIn("unavailable"));
  expect(fake.view().waitingForMe).toBe(1);
  fake.account.set(signedIn("signed_in", OTHER_DEVICE));
  expect(flags().slice(0, 2)).toEqual([
    [true, false],
    [true, true],
  ]);
});

test("each status crosses, with the problem only while unavailable", () => {
  for (const status of DECISION_STATUSES) {
    for (const problem of WORKSPACE_READ_FAILURES) {
      const { view } = setUp(
        state({
          status,
          ...(status === "unavailable" ? { problem } : {}),
        }),
      );
      const shown = view();
      expect(shown.status).toBe(status);
      expect("problem" in shown ? shown.problem : null).toBe(
        status === "unavailable" ? problem : null,
      );
      expect(DecisionsViewSchema.parse(shown)).toEqual(shown);
    }
  }
});

test("a long message is cut and says so, also between characters of two code units", () => {
  const fake = setUp();
  const wide = "\u{1f600}".repeat(DECISION_LIMITS.messageText);
  for (const [body, text, cut] of [
    [wide, wide, false],
    [`${wide}!`, wide, true],
  ] as const) {
    fake.chat.set({ projectId: PROJECT, messages: [message(1, body)] });
    expect(fake.view().openDecisions[0]?.message).toMatchObject({ text, cut });
  }
});

test("the view keeps its budget of text: first what this device may answer, then the other open ones, then the closed ones", () => {
  const wide = "\u{1f600}";
  const long = {
    question: wide.repeat(LIMITS.decisionQuestion),
    choices: Array.from(
      { length: DECISION_CHOICES.max },
      (_, index) => `${index}${wide.repeat(LIMITS.decisionChoice - 1)}`,
    ),
  };
  const size =
    long.question.length +
    long.choices.reduce((sum, choice) => sum + choice.length, 0);
  const fits = Math.floor(DECISION_LIMITS.text / size);
  const others = 60;
  const mine = fits - 10;
  const { view } = setUp(
    state({
      open: [
        ...Array.from({ length: others }, (_, index) =>
          decision(100 + index, { ...long, agentId: AGENT_OF_OTHER }),
        ),
        ...Array.from({ length: mine }, (_, index) =>
          decision(200 + index, long),
        ),
      ],
      closed: [answered(1)],
    }),
  );
  const shown = view();
  expect(shown.openDecisions).toHaveLength(fits);
  expect(shown.moreOpenDecisions).toBe(others + mine - fits);
  // The first of the others, and all of this device's, in the list's order.
  expect(shown.openDecisions.map((entry) => entry.id)).toEqual([
    ...Array.from({ length: 10 }, (_, index) => id(0x4000 + 100 + index)),
    ...Array.from({ length: mine }, (_, index) => id(0x4000 + 200 + index)),
  ]);
  expect(shown.closedDecisions).toEqual([]);
  expect(shown.moreClosedDecisions).toBe(1);
  expect(shown.waitingForMe).toBe(mine);
});

test("the view keeps its counts, and counts what waits beyond them", () => {
  const { view } = setUp(
    state({
      open: Array.from({ length: DECISION_LIMITS.open + 5 }, (_, index) =>
        decision(100 + index),
      ),
      closed: Array.from({ length: DECISION_LIMITS.closed + 3 }, (_, index) =>
        answered(1_000 + index),
      ),
    }),
  );
  const shown = view();
  expect(shown.openDecisions).toHaveLength(DECISION_LIMITS.open);
  expect(shown.moreOpenDecisions).toBe(5);
  expect(shown.waitingForMe).toBe(DECISION_LIMITS.open + 5);
  expect(shown.closedDecisions).toHaveLength(DECISION_LIMITS.closed);
  expect(shown.moreClosedDecisions).toBe(3);
});

test("a subscribed frame gets the latest view once after a burst, with a higher revision", () => {
  const fake = setUp();
  const subscriber = fake.receiver();
  expect(
    fake.invoke(INVOKE_CHANNELS.subscribeDecisionState, [], subscriber),
  ).toEqual(fake.view());
  fake.decisions.set(state({ open: [decision(1), decision(2)] }));
  fake.names.set(ME, "Ada King");
  fake.workspaces.set({});
  expect(fake.timers().map(({ delayMs }) => delayMs)).toEqual([
    DECISION_PUBLISH_INTERVAL_MS,
  ]);
  fake.publish();
  expect(subscriber.sent).toEqual([
    [EVENT_CHANNELS.decisionStateChanged, fake.view()],
  ]);
  expect(fake.view()).toMatchObject({
    revision: 1,
    openDecisions: [{ answererName: "Ada King" }, {}],
  });

  // A view that was asked for before the publish is sent to the others too.
  fake.decisions.set(state({ open: [] }));
  expect(fake.view().revision).toBe(2);
  fake.publish();
  expect(subscriber.sent).toHaveLength(2);
});

test("a change of another service that leaves the decisions as they are sends nothing", () => {
  const fake = setUp();
  const subscriber = fake.receiver();
  fake.invoke(INVOKE_CHANNELS.subscribeDecisionState, [], subscriber);
  fake.chat.set({
    projectId: PROJECT,
    messages: [...fake.chat.state().messages, message(9, "Unrelated")],
  });
  fake.account.set(signedIn());
  fake.publish();
  expect(subscriber.sent).toEqual([]);
  expect(fake.view().revision).toBe(0);
});

test("an answer passes its three values on and its fixed result back", async () => {
  const fake = setUp();
  const args = [PROJECT, id(0x4001), "main,\r\nplease"];
  await expect(
    fake.invoke(INVOKE_CHANNELS.answerDecision, args),
  ).resolves.toEqual({ outcome: "ok" });
  expect(fake.answers).toEqual([args]);
  const refused = {
    outcome: "refused",
    reason: "rate_limited",
    retryAfterMs: 5,
  } as const;
  fake.setResult(Promise.resolve({ ...refused, text: "secret" }));
  await expect(
    fake.invoke(INVOKE_CHANNELS.answerDecision, args),
  ).resolves.toEqual(refused);
});

test("another page, and arguments outside the contract, reach no handler", () => {
  const fake = setUp();
  const args = [PROJECT, id(0x4001), "main"];
  for (const [channel, given] of [
    [INVOKE_CHANNELS.getDecisionState, []],
    [INVOKE_CHANNELS.subscribeDecisionState, []],
    [INVOKE_CHANNELS.answerDecision, args],
  ] as const) {
    expect(() =>
      fake.invoke(channel, given, fake.receiver(), "https://example.com/"),
    ).toThrow();
    expect(() => fake.invoke(channel, [...given, "extra"])).toThrow();
  }
  expect(() =>
    fake.invoke(INVOKE_CHANNELS.answerDecision, [
      PROJECT,
      id(0x4001),
      "x".repeat(DECISION_LIMITS.answerText + 1),
    ]),
  ).toThrow();
  expect(fake.answers).toEqual([]);
});

test("a view that cannot be sent is reported with fixed text only", () => {
  const fake = setUp();
  fake.invoke(INVOKE_CHANNELS.subscribeDecisionState);
  fake.decisions.set(
    state({
      open: [{ ...decision(1), question: "secret".repeat(1_000) }],
    }),
  );
  fake.publish();
  expect(fake.errors).toEqual(["Sending the decisions failed."]);
});

test("the close stops listening and cancels the publish that waits", () => {
  const fake = setUp();
  fake.decisions.set(state({ open: [] }));
  fake.ipc.close();
  fake.ipc.close();
  expect(fake.timers()).toEqual([]);
  for (const { listeners } of [
    fake.decisions,
    fake.agents,
    fake.chat,
    fake.repositories,
    fake.account,
    fake.workspaces,
  ]) {
    expect(listeners.size).toBe(0);
  }
});

test("the application creates the service before the supervisor and closes both parts at quit", () => {
  const entry = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  const order = [
    "closables.add(agents);",
    "const decisions = createDecisionService({",
    "closables.add(decisions);",
    "const runSupervisor = createRunSupervisor({",
    "const decisionIpc = registerDecisionIpc(ipcMain, rendererUrl, {",
    "closables.add(decisionIpc);",
  ].map((line) => entry.indexOf(line));
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((a, b) => a - b));
});
