import { afterEach, expect, test, vi } from "vitest";
import type { AgentBridge } from "../shared/desktop-bridge.ts";
import {
  AGENT_ACTIVITY_PROBLEMS,
  AGENT_LIMITS,
  AGENT_RUN_STATES,
  CREATE_AGENT_REFUSALS,
  RUN_STOP_REFUSALS,
  type CreateAgentResult,
  type RunStopResult,
  type AgentActivityView,
  type AgentRunStateView,
  type AgentRunView,
} from "../shared/ipc-contract.ts";
import {
  AGENT_CREATE_MESSAGES,
  AGENT_CREATE_REFUSAL_MESSAGES,
  AGENT_MESSAGES,
  AGENT_PROBLEM_MESSAGES,
  agentCreateLeft,
  agentCreateShown,
  agentNamePrompt,
  agentNameToSend,
  closeAgentCreate,
  describeAgentCreateResult,
  editAgentDraft,
  idleAgentCreate,
  MAX_AGENT_NAME_LENGTH,
  NO_AGENT_CREATE_FORMS,
  openAgentCreate,
  startAgentCreate,
  type AgentCreateView,
  agentTimeFormat,
  describeAgentPanel,
  describeAgentRuns,
  describeMoreUnfinishedRuns,
  describeRunReason,
  followAgentActivity,
  formatAgentTime,
  initialAgentPanelView,
  RUN_CANCEL_MESSAGES,
  RUN_HOST_MESSAGES,
  RUN_STATE_LABELS,
  RUN_STOP_MESSAGES,
  RUN_STOP_REFUSAL_MESSAGES,
  describeRunStopResult,
  idleRunStop,
  NO_RUN_STOPS,
  runStopControls,
  runStopOf,
  runStopsAfter,
  runStopsLeft,
  startRunStop,
  type AgentPanelView,
  type RunStops,
  type RunStopView,
} from "./agent-view.ts";
import { runnableAgents } from "./run-request-view.ts";

afterEach(() => {
  vi.useRealTimers();
});

const WORKSPACE = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3";
const PROJECT = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192b1";
const OTHER_PROJECT = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192b2";
const BUILDER = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192c1";
const REVIEWER = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192c2";
const UNLISTED_AGENT = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192c3";

const CREATED_AT = "2026-11-06T08:00:00.000Z";
const FINISHED_AT = "2026-11-06T09:30:00.000Z";

function run(
  suffix: string,
  agentId: string,
  state: AgentRunStateView,
  reason: string | null = null,
): AgentRunView {
  const finished =
    state === "completed" || state === "failed" || state === "cancelled";
  return {
    id: `0192f2a0-7c3e-7a1b-8c4d-5e6f7081${suffix}`,
    agentId,
    state,
    reason,
    createdAt: CREATED_AT,
    finishedAt: finished ? FINISHED_AT : null,
  };
}

const READY: AgentActivityView = {
  revision: 4,
  status: "ready",
  workspaceId: WORKSPACE,
  projectId: PROJECT,
  agents: [
    {
      id: BUILDER,
      name: "Builder",
      ownerName: "Ada",
      disabledAt: null,
      ownedByMe: false,
      grantableHere: false,
      hostedElsewhere: false,
    },
    {
      id: REVIEWER,
      name: "Reviewer",
      ownerName: "Grace",
      disabledAt: "2026-11-05T12:00:00.000Z",
      ownedByMe: false,
      grantableHere: false,
      hostedElsewhere: false,
    },
  ],
  // The main process's order, which is not the order of the IDs.
  unfinishedRuns: [
    run("d102", BUILDER, "running"),
    run("d101", REVIEWER, "awaiting_input", "Which branch?"),
    run("d103", BUILDER, "queued"),
  ],
  moreUnfinishedRuns: 0,
  finishedRuns: [
    run("e102", REVIEWER, "cancelled", "member_removed"),
    run("e101", BUILDER, "failed", "The tests failed."),
    run("e103", BUILDER, "completed"),
  ],
};

function known(overrides: Partial<AgentActivityView> = {}): AgentPanelView {
  return {
    kind: "known",
    state: { ...READY, ...overrides } as AgentActivityView,
  };
}

const EMPTY_LISTS: Partial<AgentActivityView> = {
  agents: [],
  unfinishedRuns: [],
  moreUnfinishedRuns: 0,
  finishedRuns: [],
};

test("the view starts pending with the bridge and unavailable without it", () => {
  expect(initialAgentPanelView(true)).toEqual({ kind: "pending" });
  expect(initialAgentPanelView(false)).toEqual({ kind: "unavailable" });
});

test("following the agent activity reports every activity, a refused subscription, and ends the subscription", () => {
  const fake = {
    listener: undefined as ((state: AgentActivityView) => void) | undefined,
    onError: undefined as (() => void) | undefined,
    ended: 0,
  };
  const bridge: Pick<AgentBridge, "subscribeState"> = {
    subscribeState: (listener, onError) => {
      fake.listener = listener;
      fake.onError = onError;
      return () => {
        fake.ended += 1;
      };
    },
  };
  const views: AgentPanelView[] = [];

  const stop = followAgentActivity(bridge, (view) => views.push(view));
  const loading: AgentActivityView = {
    ...READY,
    revision: 1,
    status: "loading",
  };
  fake.listener?.(loading);
  fake.listener?.(READY);
  fake.onError?.();

  expect(views).toEqual([
    { kind: "known", state: loading },
    { kind: "known", state: READY },
    { kind: "unavailable" },
  ]);
  expect(fake.ended).toBe(0);
  stop();
  expect(fake.ended).toBe(1);
});

test("each state without lists has its own fixed text", () => {
  const cases: [AgentPanelView, string][] = [
    [{ kind: "unavailable" }, "Agents are not available."],
    [{ kind: "pending" }, "Checking the agents."],
    [
      known({
        status: "no_project",
        workspaceId: null,
        projectId: null,
        ...EMPTY_LISTS,
      }),
      "Agents appear once this device is signed in and the project is open.",
    ],
    [known({ status: "loading", ...EMPTY_LISTS }), "Loading the agents."],
  ];

  for (const [view, status] of cases) {
    expect(describeAgentPanel(view, PROJECT)).toEqual({ status, lists: null });
  }
});

test("the activity of another project shows the loading text and none of its agents or runs", () => {
  const unavailable = known({
    status: "unavailable",
    problem: "failed",
  } as Partial<AgentActivityView>);

  for (const view of [known(), unavailable]) {
    expect(describeAgentPanel(view, OTHER_PROJECT)).toEqual({
      status: AGENT_MESSAGES.loading,
      lists: null,
    });
  }
});

test("a ready activity lists the agents and runs in the main process's order, each run with its agent's name", () => {
  expect(describeAgentPanel(known(), PROJECT)).toEqual({
    status: "",
    lists: {
      agents: [
        {
          id: BUILDER,
          name: "Builder",
          label: "Builder",
          ownerName: "Ada",
          disabledAt: null,
          runStatus: { state: "running", label: "Running" },
        },
        {
          id: REVIEWER,
          name: "Reviewer",
          label: "Reviewer",
          ownerName: "Grace",
          disabledAt: "2026-11-05T12:00:00.000Z",
          runStatus: null,
        },
      ],
      unfinishedRuns: [
        {
          id: READY.unfinishedRuns[0]?.id,
          agentName: "Builder",
          state: "running",
          stateLabel: "Running",
          reason: null,
          createdAt: CREATED_AT,
          finishedAt: null,
          stoppable: false,
        },
        {
          id: READY.unfinishedRuns[1]?.id,
          agentName: "Reviewer",
          state: "awaiting_input",
          stateLabel: "Waiting for input",
          reason: { kind: "text", text: "Which branch?" },
          createdAt: CREATED_AT,
          finishedAt: null,
          stoppable: false,
        },
        {
          id: READY.unfinishedRuns[2]?.id,
          agentName: "Builder",
          state: "queued",
          stateLabel: "Queued",
          reason: null,
          createdAt: CREATED_AT,
          finishedAt: null,
          stoppable: false,
        },
      ],
      moreUnfinishedRuns: 0,
      finishedRuns: [
        {
          id: READY.finishedRuns[0]?.id,
          agentName: "Reviewer",
          state: "cancelled",
          stateLabel: "Cancelled",
          reason: {
            kind: "cancel_code",
            code: "member_removed",
            text: "Cancelled because a person left the workspace or was removed from it.",
          },
          createdAt: CREATED_AT,
          finishedAt: FINISHED_AT,
          stoppable: false,
        },
        {
          id: READY.finishedRuns[1]?.id,
          agentName: "Builder",
          state: "failed",
          stateLabel: "Failed",
          reason: { kind: "text", text: "The tests failed." },
          createdAt: CREATED_AT,
          finishedAt: FINISHED_AT,
          stoppable: false,
        },
        {
          id: READY.finishedRuns[2]?.id,
          agentName: "Builder",
          state: "completed",
          stateLabel: "Completed",
          reason: null,
          createdAt: CREATED_AT,
          finishedAt: FINISHED_AT,
          stoppable: false,
        },
      ],
    },
  });
});

test("the account's own agents with the same name get the numbers of the run form, in the list and at their runs, and another person's agent of that name gets none", () => {
  const own = {
    name: "Twin",
    ownerName: "Bob",
    disabledAt: null,
    ownedByMe: true,
    grantableHere: true,
    hostedElsewhere: false,
  };
  const DISABLED = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192c4";
  const LAST = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192c5";
  const activity: Partial<AgentActivityView> = {
    agents: [
      { ...own, id: BUILDER },
      {
        ...own,
        id: REVIEWER,
        ownerName: "Ada",
        ownedByMe: false,
        grantableHere: false,
      },
      // Not offered in the run form, and counted there too.
      { ...own, id: DISABLED, disabledAt: CREATED_AT, grantableHere: false },
      { ...own, id: LAST },
    ],
    unfinishedRuns: [
      run("d101", LAST, "running"),
      run("d102", REVIEWER, "queued"),
    ],
    finishedRuns: [run("e101", DISABLED, "completed")],
  };
  const { lists } = describeAgentPanel(known(activity), PROJECT);
  expect(lists?.agents.map(({ id, label }) => [id, label])).toEqual([
    [BUILDER, "Twin (1)"],
    [REVIEWER, "Twin"],
    [DISABLED, "Twin (2)"],
    [LAST, "Twin (3)"],
  ]);
  expect(lists?.unfinishedRuns.map((row) => row.agentName)).toEqual([
    "Twin (3)",
    "Twin",
  ]);
  expect(lists?.finishedRuns.map((row) => row.agentName)).toEqual(["Twin (2)"]);
  expect(
    runnableAgents({ ...READY, ...activity } as AgentActivityView, PROJECT),
  ).toEqual([
    { id: BUILDER, label: "Twin (1)" },
    { id: LAST, label: "Twin (3)" },
  ]);
});

test("a run of an agent that the list does not hold shows a fixed name, and the count of older runs passes through", () => {
  const model = describeAgentPanel(
    known({
      unfinishedRuns: [run("d104", UNLISTED_AGENT, "running")],
      moreUnfinishedRuns: 7,
      finishedRuns: [run("e104", UNLISTED_AGENT, "completed")],
    }),
    PROJECT,
  );

  expect(model.lists?.unfinishedRuns.map((row) => row.agentName)).toEqual([
    "Unknown agent",
  ]);
  expect(model.lists?.finishedRuns.map((row) => row.agentName)).toEqual([
    "Unknown agent",
  ]);
  expect(model.lists?.moreUnfinishedRuns).toBe(7);
});

test("a ready activity without agents or runs has empty lists and no status text", () => {
  expect(describeAgentPanel(known(EMPTY_LISTS), PROJECT)).toEqual({
    status: "",
    lists: {
      agents: [],
      unfinishedRuns: [],
      moreUnfinishedRuns: 0,
      finishedRuns: [],
    },
  });
});

test("each problem has its own fixed text, and what was loaded before stays", () => {
  const texts = AGENT_ACTIVITY_PROBLEMS.map(
    (problem) => AGENT_PROBLEM_MESSAGES[problem],
  );
  expect(new Set(texts).size).toBe(AGENT_ACTIVITY_PROBLEMS.length);
  expect(AGENT_PROBLEM_MESSAGES).toEqual({
    not_signed_in: "The server did not accept this device's sign-in.",
    not_found: "The server did not find this project.",
    rate_limited: "The server asked to wait. Trying again in a minute.",
    unavailable: "The server could not be reached. Trying again later.",
    failed: "The agents could not be loaded. Trying again later.",
  });

  const ready = describeAgentPanel(known(), PROJECT);
  for (const problem of AGENT_ACTIVITY_PROBLEMS) {
    const view = known({
      status: "unavailable",
      problem,
    } as Partial<AgentActivityView>);
    expect(describeAgentPanel(view, PROJECT)).toEqual({
      status: AGENT_PROBLEM_MESSAGES[problem],
      lists: ready.lists,
    });
  }
});

test("an unavailable activity with nothing loaded shows only the problem, so no empty list claims what was never loaded", () => {
  const empty = known({
    status: "unavailable",
    problem: "unavailable",
    ...EMPTY_LISTS,
  } as Partial<AgentActivityView>);
  expect(describeAgentPanel(empty, PROJECT)).toEqual({
    status: AGENT_PROBLEM_MESSAGES.unavailable,
    lists: null,
  });

  // A count of older runs alone is something that was loaded.
  const onlyCount = known({
    status: "unavailable",
    problem: "unavailable",
    ...EMPTY_LISTS,
    moreUnfinishedRuns: 3,
  } as Partial<AgentActivityView>);
  expect(describeAgentPanel(onlyCount, PROJECT).lists).not.toBeNull();
});

test("an agent's row says the state of its own runs that matters most to a person: waiting for input, then running, then queued", () => {
  const status = (states: readonly AgentRunStateView[]) =>
    describeAgentRuns(BUILDER, {
      unfinishedRuns: [
        run("d110", REVIEWER, "awaiting_input"),
        ...states.map((state, index) =>
          run(`d12${String(index)}`, BUILDER, state),
        ),
      ],
      moreUnfinishedRuns: 0,
    });
  expect(status(["queued", "running", "awaiting_input"])).toEqual({
    state: "awaiting_input",
    label: "Waiting for input",
  });
  expect(status(["queued", "running", "queued"])).toEqual({
    state: "running",
    label: "Running",
  });
  expect(status(["queued"])).toEqual({ state: "queued", label: "Queued" });
  // The words are those of the runs themselves.
  for (const state of ["queued", "running", "awaiting_input"] as const) {
    expect(status([state]).label).toBe(RUN_STATE_LABELS[state]);
  }
  expect(status([])).toEqual({ state: null, label: "No run" });
});

test("an agent's row claims no more than the listed runs say while older ones are not listed", () => {
  const activity = {
    unfinishedRuns: [run("d110", REVIEWER, "running")],
    moreUnfinishedRuns: 1,
  };
  expect(describeAgentRuns(BUILDER, activity)).toEqual({
    state: null,
    label: "No run shown",
  });
  expect(describeAgentRuns(REVIEWER, activity)).toEqual({
    state: "running",
    label: "Running",
  });
});

test("every run state has its own label", () => {
  expect(Object.keys(RUN_STATE_LABELS).sort()).toEqual(
    [...AGENT_RUN_STATES].sort(),
  );
  const labels = AGENT_RUN_STATES.map((state) => RUN_STATE_LABELS[state]);
  expect(new Set(labels).size).toBe(AGENT_RUN_STATES.length);
});

// The renderer cannot import the protocol package, so the codes of its
// RUN_CANCEL_REASONS are written out here; config/renderer-protocol.test.ts
// checks them against the protocol.
test("each known cancellation code has its own text", () => {
  expect(RUN_CANCEL_MESSAGES).toEqual({
    member_removed:
      "Cancelled because a person left the workspace or was removed from it.",
    device_revoked: "Cancelled because the agent's device was removed.",
    agent_disabled: "Cancelled because the agent was disabled.",
  });
});

test("a known cancellation code of a cancelled run is its own text, and every other reason is the text it is", () => {
  const reason = (state: AgentRunStateView, text: string | null) =>
    describeRunReason(run("f101", BUILDER, state, text));

  expect(reason("cancelled", "device_revoked")).toEqual({
    kind: "cancel_code",
    code: "device_revoked",
    text: "Cancelled because the agent's device was removed.",
  });
  expect(reason("cancelled", "member_removed")).toEqual({
    kind: "cancel_code",
    code: "member_removed",
    text: "Cancelled because a person left the workspace or was removed from it.",
  });
  expect(reason("cancelled", "agent_disabled")).toEqual({
    kind: "cancel_code",
    code: "agent_disabled",
    text: "Cancelled because the agent was disabled.",
  });
  expect(reason("cancelled", null)).toBeNull();
  // A code in another state, an unknown code, another case, and the names
  // of the object's prototype are text.
  for (const [state, text] of [
    ["failed", "member_removed"],
    ["awaiting_input", "device_revoked"],
    ["cancelled", "account_erased"],
    ["cancelled", "MEMBER_REMOVED"],
    ["cancelled", " member_removed"],
    ["cancelled", "toString"],
    ["cancelled", "constructor"],
    ["cancelled", "__proto__"],
    ["cancelled", "Stopped by its owner."],
  ] as const) {
    expect(reason(state, text)).toEqual({ kind: "text", text });
  }
});

test("a known code of the host device of a failed or cancelled run is its own text, and every other reason is the text it is", () => {
  const reason = (state: AgentRunStateView, text: string | null) =>
    describeRunReason(run("f102", BUILDER, state, text));

  expect(reason("failed", "credential_missing")).toEqual({
    kind: "host_code",
    code: "credential_missing",
    text: "Failed because no API key is saved for the AI provider connection. Add an API key on the Account screen under AI providers on the agent's device, then ask again.",
  });
  expect(reason("cancelled", "grant_inactive")).toEqual({
    kind: "host_code",
    code: "grant_inactive",
    text: "Stopped because a permission that the run relied on was revoked or expired. Grant it again on the Permissions screen, then ask again.",
  });
  for (const code of Object.keys(RUN_HOST_MESSAGES)) {
    for (const state of ["failed", "cancelled"] as const) {
      expect(reason(state, code)).toEqual({
        kind: "host_code",
        code,
        text: RUN_HOST_MESSAGES[code],
      });
    }
    // A code of a run that has not ended, or that completed, is text, except
    // `waiting_for_answer` of a run that waits for input (see below).
    for (const state of [
      "queued",
      "running",
      "awaiting_input",
      "completed",
    ] as const) {
      if (state === "awaiting_input" && code === "waiting_for_answer") {
        continue;
      }
      expect(reason(state, code)).toEqual({ kind: "text", text: code });
    }
  }
  // An unknown code, another case, spaces, and the names of the object's
  // prototype are text.
  for (const text of [
    "provider_exploded",
    "CREDENTIAL_MISSING",
    " credential_missing",
    "credential_missing ",
    "toString",
    "constructor",
    "__proto__",
    "hasOwnProperty",
    "The key was wrong.",
  ]) {
    expect(reason("failed", text)).toEqual({ kind: "text", text });
  }
  // The server's cancellation codes keep their own texts.
  expect(reason("cancelled", "agent_disabled")?.kind).toBe("cancel_code");
});

test("a run that waits for its owner's answer shows `waiting_for_answer` as its own text, and one that got none in time `no_answer`", () => {
  const reason = (state: AgentRunStateView, text: string | null) =>
    describeRunReason(run("f103", BUILDER, state, text));

  expect(reason("awaiting_input", "waiting_for_answer")).toEqual({
    kind: "host_code",
    code: "waiting_for_answer",
    text: "The agent asked a question. Its owner can answer it on the Decisions screen within 24 hours.",
  });
  expect(reason("failed", "no_answer")).toEqual({
    kind: "host_code",
    code: "no_answer",
    text: "Failed because the agent's owner did not answer its question within 24 hours. Ask again to start a new run.",
  });
  // Another code of the host device while the run waits, another case, and
  // the code in another state that has not ended are text.
  for (const [state, text] of [
    ["awaiting_input", "no_answer"],
    ["awaiting_input", "stopped_on_host"],
    ["awaiting_input", "WAITING_FOR_ANSWER"],
    ["awaiting_input", " waiting_for_answer"],
    ["running", "waiting_for_answer"],
    ["queued", "waiting_for_answer"],
  ] as const) {
    expect(reason(state, text)).toEqual({ kind: "text", text });
  }
});

test("every code of the host device has a sentence that says what to do", () => {
  expect(Object.isFrozen(RUN_HOST_MESSAGES)).toBe(true);
  const codes = Object.keys(RUN_HOST_MESSAGES);
  // The codes that the task lists, at least.
  for (const code of [
    "provider_use_denied",
    "credential_missing",
    "model_missing",
    "not_listed",
    "not_claude",
    "not_codex",
    "not_signed_in",
    "invalid_connection",
    "unreadable",
    "credential_unavailable",
    "provider_auth_failed",
    "provider_billing",
    "provider_rate_limited",
    "provider_overloaded",
    "provider_unavailable",
    "provider_answer_invalid",
    "token_limit",
    "turn_limit",
    "repository_revoked",
    "answer_refused",
    "answer_unavailable",
    "answer_unknown",
    "answer_invalid",
    "no_executor",
    "context_failed",
    "message_unavailable",
    "aborted",
  ]) {
    expect(codes).toContain(code);
  }
  for (const code of codes) {
    expect(code).toMatch(/^[a-z][a-z0-9_]{0,63}$/);
    expect(Object.keys(RUN_CANCEL_MESSAGES)).not.toContain(code);
    const text = RUN_HOST_MESSAGES[code] ?? "";
    expect(text).toMatch(/^[A-Z].*\.$/);
    // Each one names a step that a person can take.
    expect(text).toMatch(
      code === "waiting_for_answer"
        ? /\bcan answer it on the Decisions screen\b/
        : /\b(Ask|Add|Choose|Grant|Sign in|Restart|Check|Replace|Raise|Wait|Save|Rephrase)\b/,
    );
    expect(text).not.toContain("_");
  }
});

test("the sentence of a request that the provider refused names a prompt that is too long and a spending limit, and a step for each", () => {
  // Claude answers both with a `400` without a code, the limit when the
  // organization set it itself, so the app cannot tell them apart.
  const text = RUN_HOST_MESSAGES.provider_request_invalid ?? "";
  expect(text).toContain("too long for the model");
  expect(text).toContain("Ask a narrower question");
  expect(text).toContain("a spending limit set with the provider");
  expect(text).toContain("check that limit");
});

test("the two checks of the use of a provider connection have sentences that a person can tell apart", () => {
  const denied = RUN_HOST_MESSAGES.provider_use_denied ?? "";
  const refused = RUN_HOST_MESSAGES.provider_use_refused ?? "";
  expect(denied).not.toBe(refused);
  // The supervisor's check before the start: the run never started.
  expect(denied).toContain("before the run started");
  expect(denied).not.toContain("during the run");
  // The executor's check before each request: the permission went away or
  // changed while the run was working.
  expect(refused).toContain("during the run");
  expect(refused).toContain("revoked, expired, or changed");
  expect(refused).not.toContain("before the run started");
  // Both say where the permission is granted again.
  for (const text of [denied, refused]) {
    expect(text).toContain("Permissions screen");
  }
});

test("the reasons that a selection of another workspace causes name it, and say to keep the workspace selected before a restart", () => {
  // The device can check the grants of the selected workspace only, so
  // selecting another one ends the runs at work in it (#606).
  const unchecked = RUN_HOST_MESSAGES.grant_check_unavailable ?? "";
  expect(unchecked).toContain("another workspace was selected there");
  expect(unchecked).toContain("keep this workspace selected on that device");
  expect(unchecked.indexOf("keep this workspace")).toBeLessThan(
    unchecked.indexOf("restart the app"),
  );
  // A run that had no check yet at the moment of the switch ends so.
  const refused = RUN_HOST_MESSAGES.provider_use_refused ?? "";
  expect(refused).toContain("another workspace was selected");
});

test("the note about older runs in progress counts them, with the digits grouped in the locale", () => {
  const english = new Intl.NumberFormat("en-US");

  expect(describeMoreUnfinishedRuns(1, english)).toBe(
    "1 more run in progress is not shown.",
  );
  expect(describeMoreUnfinishedRuns(2, english)).toBe(
    "2 more runs in progress are not shown.",
  );
  expect(describeMoreUnfinishedRuns(1200, english)).toBe(
    "1,200 more runs in progress are not shown.",
  );
  expect(describeMoreUnfinishedRuns(1200, new Intl.NumberFormat("de-DE"))).toBe(
    "1.200 more runs in progress are not shown.",
  );
  // Without a format, the person's locale groups the digits.
  expect(describeMoreUnfinishedRuns(1200)).toBe(
    `${new Intl.NumberFormat().format(1200)} more runs in progress are not shown.`,
  );
});

test("a time is shown in the time zone of the format, by default the system's, and a timestamp that is not a date stays as it is", () => {
  const at = (timeZone: string) =>
    formatAgentTime(
      FINISHED_AT,
      agentTimeFormat({ locale: "en-GB", timeZone }),
    );

  // 09:30 UTC; two zones that are not UTC, so a fixed UTC zone fails here
  // also on a machine whose zone is UTC.
  expect(at("UTC")).toBe("6 Nov 2026, 09:30");
  expect(at("Asia/Tokyo")).toBe("6 Nov 2026, 18:30");
  expect(at("America/New_York")).toBe("6 Nov 2026, 04:30");
  expect(
    formatAgentTime("not a time", agentTimeFormat({ timeZone: "Asia/Tokyo" })),
  ).toBe("not a time");

  // The defaults are the system's time zone and the person's locale.
  const system = new Intl.DateTimeFormat().resolvedOptions();
  const defaults = agentTimeFormat().resolvedOptions();
  expect(defaults.timeZone).toBe(system.timeZone);
  expect(defaults.locale).toBe(system.locale);
  expect(defaults.dateStyle).toBe("medium");
  expect(defaults.timeStyle).toBe("short");
  // Each call makes a new format, so a changed system zone is used.
  expect(agentTimeFormat()).not.toBe(agentTimeFormat());
});

// Creating an agent (#294).

test("an agent's name is trimmed, not normalized, and counted in characters up to the contract's limit", () => {
  expect(MAX_AGENT_NAME_LENGTH).toBe(AGENT_LIMITS.agentName);
  expect(agentNameToSend("  Reviewer \t")).toBe("Reviewer");
  // Not normalized: the API stores the name as sent.
  const decomposed = "Cafe\u0301";
  expect(agentNameToSend(decomposed)).toBe(decomposed);
  expect(agentNamePrompt("")).toBe(AGENT_CREATE_MESSAGES.nameMissing);
  expect(agentNamePrompt(agentNameToSend("   "))).toBe("Enter a name.");
  expect(agentNamePrompt("x".repeat(64))).toBeUndefined();
  expect(agentNamePrompt("\u{1F600}".repeat(64))).toBeUndefined();
  expect(agentNamePrompt("x".repeat(65))).toBe(
    "A name has at most 64 characters.",
  );
  expect(agentNamePrompt("\u{1F600}".repeat(65))).toBe(
    AGENT_CREATE_MESSAGES.nameTooLong,
  );
});

test("each result of a creation has its own sentence, with the wait of a wait", () => {
  expect(describeAgentCreateResult({ outcome: "ok", agentId: BUILDER })).toBe(
    AGENT_CREATE_MESSAGES.done,
  );
  expect(describeAgentCreateResult({ outcome: "unknown" })).toBe(
    AGENT_CREATE_MESSAGES.unknown,
  );
  const sentences = new Set<string>();
  for (const reason of CREATE_AGENT_REFUSALS) {
    const wait = reason === "too_soon" || reason === "rate_limited";
    const sentence = describeAgentCreateResult({
      outcome: "refused",
      reason,
      retryAfterMs: wait ? 90_000 : null,
    } as CreateAgentResult);
    expect(sentence, reason).toMatch(/^The agent could not be created\. \S/);
    if (wait) {
      expect(sentence, reason).toContain("2 minutes");
    }
    sentences.add(sentence);
  }
  expect(sentences.size).toBe(CREATE_AGENT_REFUSALS.length);
  // The messages cover the refusals of the contract, and no other.
  expect(
    [
      ...Object.keys(AGENT_CREATE_REFUSAL_MESSAGES).filter(
        (key) => key !== "tooSoon" && key !== "rateLimited",
      ),
      "too_soon",
      "rate_limited",
    ].sort(),
  ).toEqual([...CREATE_AGENT_REFUSALS].sort());
  expect(
    describeAgentCreateResult({
      outcome: "refused",
      reason: "agent_limit",
      retryAfterMs: null,
    }),
  ).toBe(
    "The agent could not be created. This project has reached one of its limits on agents: at most 20 enabled agents at a time, and at most 500 agents created in it over its lifetime, disabled ones included. Ask one of its enabled agents instead, or create the agent in another project.",
  );
});

function fakeCreate(answer: () => Promise<CreateAgentResult>) {
  const calls: unknown[][] = [];
  return {
    calls,
    agents: {
      createAgent: (...args: unknown[]) => {
        calls.push(args);
        return answer();
      },
    },
  };
}

function draftOf(text: string, projectId = PROJECT): AgentCreateView {
  return editAgentDraft(idleAgentCreate(projectId), text);
}

test("a creation sends the open project and the trimmed name once, and its answer clears the field only after a created agent", async () => {
  const fake = fakeCreate(() =>
    Promise.resolve({ outcome: "ok", agentId: BUILDER }),
  );
  const { next, answer } = startAgentCreate(
    fake.agents,
    openAgentCreate(draftOf("  Reviewer ")),
  );
  expect(fake.calls).toEqual([[PROJECT, "Reviewer"]]);
  expect(next).toEqual({
    projectId: PROJECT,
    open: false,
    draft: "  Reviewer ",
    problem: undefined,
    running: true,
    sentence: AGENT_CREATE_MESSAGES.creating,
    created: false,
  });
  // While it runs, another start sends nothing.
  expect(startAgentCreate(fake.agents, next)).toEqual({
    next,
    answer: null,
  });
  expect(fake.calls).toHaveLength(1);
  const settle = await answer;
  expect(settle?.(next)).toEqual({
    projectId: PROJECT,
    open: false,
    draft: "",
    problem: undefined,
    running: false,
    sentence: AGENT_CREATE_MESSAGES.done,
    created: true,
  });
  // The answer for a form of another project changes nothing.
  const other = draftOf("Builder", OTHER_PROJECT);
  expect(settle?.(other)).toBe(other);

  // A refusal keeps the name, so that the person can correct it.
  const refusing = fakeCreate(() =>
    Promise.resolve({
      outcome: "refused",
      reason: "invalid",
      retryAfterMs: null,
    }),
  );
  const refused = startAgentCreate(refusing.agents, draftOf("Reviewer"));
  expect((await refused.answer)?.(refused.next)).toMatchObject({
    draft: "Reviewer",
    running: false,
    sentence: `${AGENT_CREATE_MESSAGES.notDone} ${AGENT_CREATE_REFUSAL_MESSAGES.invalid}`,
    created: false,
  });
  // A call that fails on its way says that nothing was sent.
  const failing = fakeCreate(() => Promise.reject(new Error("secret")));
  const failed = startAgentCreate(failing.agents, draftOf("Reviewer"));
  expect((await failed.answer)?.(failed.next)).toMatchObject({
    draft: "Reviewer",
    running: false,
    sentence: AGENT_CREATE_MESSAGES.notSent,
    created: false,
  });
  // An unknown answer created nothing that is known.
  const unknowing = fakeCreate(() => Promise.resolve({ outcome: "unknown" }));
  const unknown = startAgentCreate(unknowing.agents, draftOf("Reviewer"));
  expect((await unknown.answer)?.(unknown.next)).toMatchObject({
    draft: "Reviewer",
    sentence: AGENT_CREATE_MESSAGES.unknown,
    created: false,
  });
  // A new creation starts without the earlier one's created agent.
  const again = startAgentCreate(
    fake.agents,
    editAgentDraft(settle?.(next) ?? next, "Builder"),
  );
  expect(again.next.created).toBe(false);
});

test("a created agent's name leaves the field only while the field still holds the name that was sent", async () => {
  const fake = fakeCreate(() =>
    Promise.resolve({ outcome: "ok", agentId: BUILDER }),
  );
  const { next, answer } = startAgentCreate(fake.agents, draftOf(" Reviewer "));
  const settle = await answer;
  // The same name, with other white space around it, still leaves.
  expect(settle?.(editAgentDraft(next, "Reviewer  "))).toMatchObject({
    draft: "",
    created: true,
  });
  // Another text in the field stays, and so does an emptied field.
  for (const typed of ["Reviewer 2", "Review", ""]) {
    expect(settle?.(editAgentDraft(next, typed))).toMatchObject({
      draft: typed,
      running: false,
      sentence: AGENT_CREATE_MESSAGES.done,
      created: true,
    });
  }
});

test("the wait of a refused creation counts from its answer when the panel begins to show the project again, and every other sentence stays as it is", async () => {
  vi.useFakeTimers({ now: 1_000_000, toFake: ["Date"] });
  for (const [reason, retryAfterMs, later] of [
    ["too_soon", 60_000, "Try again in 40 seconds."],
    ["rate_limited", 10_000, "Try again in 1 second."],
    ["failed", null, "The server refused it."],
  ] as const) {
    vi.setSystemTime(1_000_000);
    const fake = fakeCreate(() =>
      Promise.resolve({
        outcome: "refused",
        reason,
        retryAfterMs,
      } as CreateAgentResult),
    );
    const { next, answer } = startAgentCreate(fake.agents, draftOf("Reviewer"));
    const refused = (await answer)?.(next) ?? next;
    const other = draftOf("Builder", OTHER_PROJECT);
    const forms = new Map([
      [PROJECT, refused],
      [OTHER_PROJECT, other],
    ]);
    const shown = (projectId: string) =>
      agentCreateShown(forms, projectId, 1_020_000);
    expect(shown(PROJECT).get(PROJECT)).toEqual({
      ...refused,
      sentence: expect.stringContaining(later) as string,
    });
    expect(shown(PROJECT).get(OTHER_PROJECT)).toBe(other);
    // A form without a wait is not changed at all.
    expect(shown(OTHER_PROJECT)).toBe(forms);
    // A new creation ends the wait of the one before it.
    const again = startAgentCreate(fake.agents, refused).next;
    const running = new Map([[PROJECT, again]]);
    expect(agentCreateShown(running, PROJECT, 1_020_000)).toBe(running);
  }
});

test("a name with a problem is not sent, and typing clears the problem", () => {
  const fake = fakeCreate(() => Promise.resolve({ outcome: "unknown" }));
  for (const [text, problem] of [
    ["", AGENT_CREATE_MESSAGES.nameMissing],
    ["  \t ", AGENT_CREATE_MESSAGES.nameMissing],
    ["x".repeat(65), AGENT_CREATE_MESSAGES.nameTooLong],
  ] as const) {
    const { next, answer } = startAgentCreate(fake.agents, draftOf(text));
    expect(answer).toBeNull();
    expect(next).toMatchObject({ draft: text, problem, running: false });
    expect(editAgentDraft(next, "R").problem).toBeUndefined();
  }
  expect(fake.calls).toEqual([]);
});

test("the dialog stays open with a problem, keeps the name without it when it closes, and does not open while a creation runs", () => {
  const fake = fakeCreate(() => Promise.resolve({ outcome: "unknown" }));
  const long = "x".repeat(65);
  const opened = openAgentCreate(draftOf(long));
  const { next } = startAgentCreate(fake.agents, opened);
  expect(next).toMatchObject({
    open: true,
    draft: long,
    problem: AGENT_CREATE_MESSAGES.nameTooLong,
  });
  const closed = closeAgentCreate(next);
  expect(closed).toMatchObject({
    open: false,
    draft: long,
    problem: undefined,
  });
  expect(closeAgentCreate(closed)).toBe(closed);

  const running = startAgentCreate(
    fake.agents,
    openAgentCreate(draftOf("Reviewer")),
  ).next;
  expect(running.open).toBe(false);
  expect(openAgentCreate(running)).toBe(running);
});

test("leaving a project closes its dialog and keeps its name, and changes no other form", () => {
  const typed = openAgentCreate(draftOf("Reviewer"));
  const other = openAgentCreate(draftOf("Builder", OTHER_PROJECT));
  const forms = new Map([
    [PROJECT, typed],
    [OTHER_PROJECT, other],
  ]);
  const left = agentCreateLeft(forms, PROJECT);
  expect(left.get(PROJECT)).toEqual({ ...typed, open: false });
  expect(left.get(OTHER_PROJECT)).toBe(other);
  // Nothing changes without an open dialog, also for an unknown project.
  expect(agentCreateLeft(left, PROJECT)).toBe(left);
  expect(agentCreateLeft(NO_AGENT_CREATE_FORMS, PROJECT)).toBe(
    NO_AGENT_CREATE_FORMS,
  );
});

// Stopping a run on this device (#35, third part).

test("a run's stop is offered while it is queued, running, or waiting for input, and only if its agent is grantable here", () => {
  // The builder is grantable here; the reviewer, disabled, is not.
  const [builder, reviewer] = READY.agents;
  const hosted = { ...builder!, grantableHere: true };
  const model = describeAgentPanel(
    known({
      agents: [hosted, reviewer!],
      unfinishedRuns: [
        run("d101", BUILDER, "running"),
        run("d102", BUILDER, "queued"),
        run("d103", BUILDER, "awaiting_input"),
        run("d104", REVIEWER, "running"),
        run("d105", REVIEWER, "queued"),
        run("d106", REVIEWER, "awaiting_input"),
        run("d107", UNLISTED_AGENT, "running"),
      ],
      finishedRuns: [
        run("e101", BUILDER, "completed"),
        run("e102", BUILDER, "failed"),
        run("e103", BUILDER, "cancelled", "stopped_on_host"),
      ],
    }),
    PROJECT,
  );
  expect(model.lists?.unfinishedRuns.map((row) => row.stoppable)).toEqual([
    true,
    true,
    true,
    false,
    false,
    false,
    false,
  ]);
  expect(model.lists?.finishedRuns.map((row) => row.stoppable)).toEqual([
    false,
    false,
    false,
  ]);
});

test("a run stopped on its agent's device shows its own sentence", () => {
  expect(
    describeRunReason(run("e101", BUILDER, "cancelled", "stopped_on_host")),
  ).toEqual({
    kind: "host_code",
    code: "stopped_on_host",
    text: "Stopped on the agent's device by the agent's owner. Ask again to start a new run.",
  });
  // The sentence names the agent's device, which every member reads.
  expect(RUN_HOST_MESSAGES.stopped_on_host).toContain("the agent's device");
  expect(RUN_HOST_MESSAGES.stopped_on_host).not.toContain("this device");
});

test("each result of a stop has its own sentence", () => {
  expect(describeRunStopResult({ outcome: "ok" })).toBe(RUN_STOP_MESSAGES.done);
  expect(Object.keys(RUN_STOP_REFUSAL_MESSAGES).sort()).toEqual(
    [...RUN_STOP_REFUSALS].sort(),
  );
  const sentences = new Set<string>();
  for (const reason of RUN_STOP_REFUSALS) {
    const sentence = describeRunStopResult({ outcome: "refused", reason });
    expect(sentence).toBe(
      `${RUN_STOP_MESSAGES.notDone} ${RUN_STOP_REFUSAL_MESSAGES[reason]}`,
    );
    expect(sentence).toMatch(/^[A-Z].*\.$/);
    expect(sentence).not.toContain("_");
    sentences.add(sentence);
  }
  expect(sentences.size).toBe(RUN_STOP_REFUSALS.length);
});

function fakeStop(answer: () => Promise<RunStopResult>) {
  const calls: string[] = [];
  const agents: Pick<AgentBridge, "stopRun"> = {
    stopRun: (runId: string) => {
      calls.push(runId);
      return answer();
    },
  };
  return { agents, calls };
}

const RUN_A = run("d101", BUILDER, "running").id;
const RUN_B = run("d102", BUILDER, "queued").id;

test("a stop sends the run ID once, shows that it waits, and its answer's sentence; a second press while it waits sends nothing", async () => {
  const fake = fakeStop(() => Promise.resolve({ outcome: "ok" }));
  const idle = idleRunStop(PROJECT);
  const { begin, answer } = startRunStop(fake.agents, idle, RUN_A);
  expect(fake.calls).toEqual([RUN_A]);
  const waiting = begin?.(idle);
  expect(waiting).toEqual({
    projectId: PROJECT,
    pending: new Set([RUN_A]),
    sentence: RUN_STOP_MESSAGES.stopping,
    sentenceRunId: RUN_A,
    runsInProgress: null,
  });
  // While it waits, another press sends nothing.
  expect(startRunStop(fake.agents, waiting!, RUN_A)).toEqual({
    begin: null,
    answer: null,
  });
  expect(fake.calls).toHaveLength(1);
  const settle = await answer;
  expect(settle?.(waiting!)).toEqual({
    projectId: PROJECT,
    pending: new Set(),
    sentence: RUN_STOP_MESSAGES.done,
    sentenceRunId: RUN_A,
    runsInProgress: null,
  });
  // The answer for the stops of another project changes nothing.
  const other = idleRunStop(OTHER_PROJECT);
  expect(settle?.(other)).toBe(other);

  // A refusal, and a call that failed on its way.
  const refusing = fakeStop(() =>
    Promise.resolve({ outcome: "refused", reason: "ending" }),
  );
  const refused = startRunStop(refusing.agents, idle, RUN_A);
  expect((await refused.answer)?.(refused.begin!(idle))).toEqual({
    projectId: PROJECT,
    pending: new Set(),
    sentence: `${RUN_STOP_MESSAGES.notDone} ${RUN_STOP_REFUSAL_MESSAGES.ending}`,
    sentenceRunId: RUN_A,
    runsInProgress: null,
  });
  const failing = fakeStop(() => Promise.reject(new Error("secret")));
  const failed = startRunStop(failing.agents, idle, RUN_A);
  expect((await failed.answer)?.(failed.begin!(idle))).toEqual({
    projectId: PROJECT,
    pending: new Set(),
    sentence: RUN_STOP_MESSAGES.notSent,
    sentenceRunId: RUN_A,
    runsInProgress: null,
  });
});

test("the stop controls keep each project's stops, and two stops at once each end on their own answer", async () => {
  const answers: ((result: RunStopResult) => void)[] = [];
  const fake = fakeStop(
    () =>
      new Promise((resolve) => {
        answers.push(resolve);
      }),
  );
  let stops: RunStops = NO_RUN_STOPS;
  const update = (change: (current: RunStops) => RunStops) => {
    stops = change(stops);
  };
  // Both presses come from the same render, before either answer.
  const controls = runStopControls(fake.agents, PROJECT, stops, update);
  expect(controls.view).toEqual(idleRunStop(PROJECT));
  controls.onStop(RUN_A);
  controls.onStop(RUN_B);
  expect(fake.calls).toEqual([RUN_A, RUN_B]);
  expect(runStopOf(stops, PROJECT).pending).toEqual(new Set([RUN_A, RUN_B]));
  // A press of a pending run, from a render after the first press.
  runStopControls(fake.agents, PROJECT, stops, update).onStop(RUN_A);
  expect(fake.calls).toHaveLength(2);

  answers[0]?.({ outcome: "ok" });
  await Promise.resolve();
  await Promise.resolve();
  expect(runStopOf(stops, PROJECT)).toEqual({
    projectId: PROJECT,
    pending: new Set([RUN_B]),
    sentence: RUN_STOP_MESSAGES.done,
    sentenceRunId: RUN_A,
    runsInProgress: null,
  });
  answers[1]?.({ outcome: "refused", reason: "not_found" });
  await Promise.resolve();
  await Promise.resolve();
  const view: RunStopView = runStopOf(stops, PROJECT);
  expect(view.pending).toEqual(new Set());
  expect(view.sentence).toBe(
    `${RUN_STOP_MESSAGES.notDone} ${RUN_STOP_REFUSAL_MESSAGES.not_found}`,
  );
  // Another project has its own, untouched stops.
  expect(runStopOf(stops, OTHER_PROJECT)).toEqual(idleRunStop(OTHER_PROJECT));
});

// The sentence of a stop belongs to its run (#560).

/**
 * The stops as `AgentPanel` holds them: each press goes through
 * `runStopControls` over the stops as they are then, each answer comes
 * when the test gives it, and each agent activity that the panel shows
 * goes through `runStopsAfter`.
 */
function panelStops() {
  const answers: {
    readonly resolve: (result: RunStopResult) => void;
    readonly reject: (error: Error) => void;
  }[] = [];
  const fake = fakeStop(
    () =>
      new Promise<RunStopResult>((resolve, reject) => {
        answers.push({ resolve, reject });
      }),
  );
  let stops: RunStops = NO_RUN_STOPS;
  const update = (change: (current: RunStops) => RunStops) => {
    stops = change(stops);
  };
  return {
    calls: fake.calls,
    press: (runId: string, projectId = PROJECT) => {
      runStopControls(fake.agents, projectId, stops, update).onStop(runId);
    },
    /** Answers the stop that was sent as the `index`th, or fails its call. */
    answer: async (index: number, result: RunStopResult | Error) => {
      if (result instanceof Error) {
        answers[index]?.reject(result);
      } else {
        answers[index]?.resolve(result);
      }
      await new Promise((done) => setTimeout(done, 0));
    },
    show: (view: AgentPanelView) => {
      stops = runStopsAfter(stops, view);
    },
    /** The panel leaves the project or the page. */
    leave: (projectId = PROJECT) => {
      stops = runStopsLeft(stops, projectId);
    },
    view: (projectId = PROJECT) => runStopOf(stops, projectId),
    stops: () => stops,
  };
}

/** The activity of `PROJECT` with these runs in progress and finished. */
function withRuns(
  unfinishedRuns: readonly AgentRunView[],
  finishedRuns: readonly AgentRunView[] = [],
): AgentPanelView {
  return known({ unfinishedRuns, finishedRuns });
}

test("a sentence whose run is gone ends when the panel leaves, and the others stay for the next time", async () => {
  const pressed = run("d101", BUILDER, "running");
  const other = run("d102", BUILDER, "running");
  const refusal: RunStopResult = { outcome: "refused", reason: "not_found" };

  // Nothing to end, and a run that is still in progress keeps its sentence.
  const panel = panelStops();
  panel.leave();
  expect(panel.stops()).toBe(NO_RUN_STOPS);
  panel.show(withRuns([other, pressed]));
  panel.press(pressed.id);
  const waiting = panel.stops();
  panel.leave();
  expect(panel.stops()).toBe(waiting);

  // The run left before its answer came: the panel showed the answer, and
  // a later run that came and went while it was away does not bring it back.
  panel.show(withRuns([other]));
  await panel.answer(0, refusal);
  expect(panel.view().sentence).toBe(describeRunStopResult(refusal));
  panel.leave(OTHER_PROJECT);
  expect(panel.view().sentence).toBe(describeRunStopResult(refusal));
  panel.leave();
  expect(panel.view()).toMatchObject({ sentence: "", sentenceRunId: null });
  panel.show(withRuns([other]));
  expect(panel.view().sentence).toBe("");

  // An answer that comes while the panel is away shows when it is back.
  const away = panelStops();
  away.show(withRuns([other, pressed]));
  away.press(pressed.id);
  away.show(withRuns([other]));
  away.leave();
  expect(away.view().sentence).toBe("");
  await away.answer(0, refusal);
  away.show(withRuns([other]));
  expect(away.view().sentence).toBe(describeRunStopResult(refusal));
});

test("a stop's sentence ends once its run has left the runs in progress, so that it never stands under the next run", async () => {
  const stopped = run("d101", BUILDER, "running");
  const next = run("d102", BUILDER, "running");
  const cases: [RunStopResult, AgentRunView][] = [
    [{ outcome: "ok" }, run("d101", BUILDER, "cancelled", "stopped_on_host")],
    [
      { outcome: "refused", reason: "ending" },
      run("d101", BUILDER, "completed"),
    ],
  ];
  for (const [result, ended] of cases) {
    const panel = panelStops();
    panel.show(withRuns([stopped]));
    panel.press(stopped.id);
    await panel.answer(0, result);
    const sentence = describeRunStopResult(result);
    expect(panel.view().sentence).toBe(sentence);
    // While the run is in progress, a reload and a new run keep it.
    panel.show(withRuns([stopped]));
    panel.show(withRuns([next, stopped]));
    expect(panel.view().sentence).toBe(sentence);

    // The run has ended, and another run is running: no sentence.
    panel.show(withRuns([next], [ended]));
    expect(panel.view()).toEqual({
      ...idleRunStop(PROJECT),
      runsInProgress: [next.id],
    });
    // Nor once a third run starts.
    panel.show(withRuns([run("d103", BUILDER, "queued"), next], [ended]));
    expect(panel.view().sentence).toBe("");
  }
});

test("an answer for a run that had already left the runs in progress shows until they change next, or until the next stop", async () => {
  const pressed = run("d101", BUILDER, "running");
  const other = run("d102", BUILDER, "running");
  const completed = run("d101", BUILDER, "completed");
  const panel = panelStops();
  panel.show(withRuns([other, pressed]));
  panel.press(pressed.id);
  expect(panel.view().sentence).toBe(RUN_STOP_MESSAGES.stopping);

  // The run finishes before the answer: the sentence that its stop waits
  // ends with it, and the stop still waits.
  panel.show(withRuns([other], [completed]));
  expect(panel.view().sentence).toBe("");
  expect(panel.view().pending).toEqual(new Set([pressed.id]));
  // The refusal that comes then shows.
  await panel.answer(0, { outcome: "refused", reason: "not_found" });
  const notFound = `${RUN_STOP_MESSAGES.notDone} ${RUN_STOP_REFUSAL_MESSAGES.not_found}`;
  expect(panel.view().sentence).toBe(notFound);
  expect(panel.view().pending).toEqual(new Set());
  // Activities with the same runs in progress keep it: a reload, and one
  // more finished run.
  const shown = panel.stops();
  panel.show(withRuns([other], [completed]));
  panel.show(withRuns([other], [run("e101", BUILDER, "failed"), completed]));
  expect(panel.stops()).toBe(shown);
  // A run that starts ends it.
  const started = run("d103", BUILDER, "queued");
  panel.show(withRuns([started, other], [completed]));
  expect(panel.view().sentence).toBe("");

  // A call that failed on its way, for a run that had left meanwhile, stays
  // until the next stop, which says that it waits.
  panel.press(started.id);
  panel.show(withRuns([other], [run("d103", BUILDER, "cancelled"), completed]));
  await panel.answer(1, new Error("lost on its way"));
  expect(panel.view().sentence).toBe(RUN_STOP_MESSAGES.notSent);
  panel.press(other.id);
  expect(panel.view()).toMatchObject({
    sentence: RUN_STOP_MESSAGES.stopping,
    sentenceRunId: other.id,
  });
  expect(panel.calls).toEqual([pressed.id, started.id, other.id]);
});

test("with two runs in progress, the sentence follows the run that it is about, and the pending stops stay as they are", async () => {
  const first = run("d101", BUILDER, "running");
  const second = run("d102", BUILDER, "running");
  const cancelled = run("d101", BUILDER, "cancelled", "stopped_on_host");
  const panel = panelStops();
  panel.show(withRuns([second, first]));
  panel.press(first.id);
  panel.press(second.id);
  expect(panel.calls).toEqual([first.id, second.id]);

  // The first is stopped while the second's stop still waits.
  await panel.answer(0, { outcome: "ok" });
  expect(panel.view().sentence).toBe(RUN_STOP_MESSAGES.done);
  expect(panel.view().sentenceRunId).toBe(first.id);
  // The first is cancelled: no sentence stands under the second, whose
  // stop still waits.
  panel.show(withRuns([second], [cancelled]));
  expect(panel.view().sentence).toBe("");
  expect(panel.view().pending).toEqual(new Set([second.id]));

  // The second's own refusal stays while its run is in progress, also
  // while it waits for input, and ends once it has left.
  await panel.answer(1, { outcome: "refused", reason: "not_active" });
  const notActive = describeRunStopResult({
    outcome: "refused",
    reason: "not_active",
  });
  expect(panel.view().sentence).toBe(notActive);
  panel.show(withRuns([run("d102", BUILDER, "awaiting_input")], [cancelled]));
  expect(panel.view().sentence).toBe(notActive);
  panel.show(withRuns([], [run("d102", BUILDER, "failed"), cancelled]));
  expect(panel.view().sentence).toBe("");
});

test("only an activity that lists a project's runs changes that project's sentence, which outlasts a visit to another project while its runs stay the same", async () => {
  const pressed = run("d101", BUILDER, "running");
  const other = run("d102", BUILDER, "running");
  const completed = run("d101", BUILDER, "completed");
  const panel = panelStops();
  panel.show(withRuns([other, pressed]));
  panel.press(pressed.id);
  panel.show(withRuns([other], [completed]));
  await panel.answer(0, { outcome: "refused", reason: "not_found" });
  const notFound = describeRunStopResult({
    outcome: "refused",
    reason: "not_found",
  });
  const shown = panel.stops();

  // Without the bridge, before the first activity, without a project,
  // while loading, and while unavailable with nothing loaded, nothing is
  // listed, and nothing changes.
  const unlisted: AgentPanelView[] = [
    { kind: "unavailable" },
    { kind: "pending" },
    known({
      status: "no_project",
      workspaceId: null,
      projectId: null,
      ...EMPTY_LISTS,
    }),
    known({ status: "loading", ...EMPTY_LISTS }),
    known({
      status: "unavailable",
      problem: "failed",
      ...EMPTY_LISTS,
    } as Partial<AgentActivityView>),
  ];
  for (const view of unlisted) {
    expect(runStopsAfter(shown, view)).toBe(shown);
  }

  // Another project loads and lists its own runs: its stops note them, and
  // this project's stay as they are.
  const elsewhere = run("d109", REVIEWER, "running");
  panel.show(
    known({ projectId: OTHER_PROJECT, status: "loading", ...EMPTY_LISTS }),
  );
  panel.show(known({ projectId: OTHER_PROJECT, unfinishedRuns: [elsewhere] }));
  expect(panel.view()).toBe(shown.get(PROJECT));
  expect(panel.view(OTHER_PROJECT)).toEqual({
    ...idleRunStop(OTHER_PROJECT),
    runsInProgress: [elsewhere.id],
  });

  // Back with the same runs in progress, the sentence is still there; once
  // they change, it ends.
  panel.show(known({ status: "loading", ...EMPTY_LISTS }));
  panel.show(withRuns([other], [completed]));
  expect(panel.view().sentence).toBe(notFound);
  panel.show(withRuns([], [run("d102", BUILDER, "completed"), completed]));
  expect(panel.view().sentence).toBe("");
});

test("an answer that comes while another project is shown shows on the return while its run is in progress, and not once it has left", async () => {
  const stopped = run("d101", BUILDER, "running");
  const cancelled = run("d101", BUILDER, "cancelled", "stopped_on_host");
  for (const [back, sentence] of [
    [withRuns([stopped]), RUN_STOP_MESSAGES.done],
    [withRuns([], [cancelled]), ""],
  ] as const) {
    const panel = panelStops();
    panel.show(withRuns([stopped]));
    panel.press(stopped.id);
    panel.show(known({ projectId: OTHER_PROJECT, ...EMPTY_LISTS }));
    await panel.answer(0, { outcome: "ok" });
    expect(panel.view(OTHER_PROJECT).sentence).toBe("");
    panel.show(back);
    expect(panel.view().sentence).toBe(sentence);
  }
});
