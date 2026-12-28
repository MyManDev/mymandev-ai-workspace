import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import type {
  CreateAgentResult,
  RunStopResult,
} from "../shared/ipc-contract.ts";
import {
  AGENT_ACTIVITY_PROBLEMS,
  AGENT_RUN_STATES,
  type AgentActivityView,
  type AgentRunStateView,
  type AgentRunView,
  type ShellActivityView,
} from "../shared/ipc-contract.ts";
import {
  AgentCreateDialogContent,
  AgentPanelContent,
  focusAfterStoppedCommand,
  runsInProgressHeading,
  RunningCommands,
  type AgentCreateControls,
  type RunStopControls,
} from "./AgentPanel.tsx";
import {
  AGENT_CREATE_MESSAGES,
  AGENT_PROBLEM_MESSAGES,
  agentCreateControls,
  idleAgentCreate,
  NO_AGENT_CREATE_FORMS,
  type AgentCreateForms,
  agentTimeFormat,
  formatAgentTime,
  RUN_STATE_LABELS,
  RUN_STOP_MESSAGES,
  RUN_STOP_REFUSAL_MESSAGES,
  idleRunStop,
  NO_RUN_STOPS,
  runStopControls,
  runStopOf,
  runStopsAfter,
  type AgentPanelView,
  type RunStops,
} from "./agent-view.ts";
import { decideFocusAfterLeave } from "./JoinRequests.tsx";
import {
  describeMoreRunningCommands,
  NO_ANNOUNCEMENT,
  NO_STOPPING,
  RUNNING_COMMAND_MESSAGES,
  type RunningCommandsAnnouncement,
} from "./shell-activity-view.ts";

const WORKSPACE = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3";
const PROJECT = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192b1";
const OTHER_PROJECT = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192b2";
const BUILDER = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192c1";
const REVIEWER = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192c2";

const CREATED_AT = "2026-11-06T08:00:00.000Z";
const FINISHED_AT = "2026-11-06T09:30:00.000Z";
const DISABLED_AT = "2026-11-05T12:00:00.000Z";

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
      disabledAt: DISABLED_AT,
      ownedByMe: false,
      grantableHere: false,
      hostedElsewhere: false,
    },
  ],
  unfinishedRuns: [
    run("d101", BUILDER, "running"),
    run("d102", REVIEWER, "awaiting_input", "Which branch?"),
    run("d103", BUILDER, "queued"),
  ],
  moreUnfinishedRuns: 0,
  finishedRuns: [
    run("e101", REVIEWER, "cancelled", "device_revoked"),
    run("e102", BUILDER, "failed", "The tests failed."),
    run("e103", BUILDER, "completed"),
  ],
};

const EMPTY_LISTS: Partial<AgentActivityView> = {
  agents: [],
  unfinishedRuns: [],
  moreUnfinishedRuns: 0,
  finishedRuns: [],
};

function known(overrides: Partial<AgentActivityView> = {}): AgentPanelView {
  return {
    kind: "known",
    state: { ...READY, ...overrides } as AgentActivityView,
  };
}

/** A fixed locale and a time zone that is not UTC, whatever the machine's. */
const TOKYO_TIMES = agentTimeFormat({
  locale: "en-GB",
  timeZone: "Asia/Tokyo",
});

/** The times of the fixtures as `TOKYO_TIMES` shows them. */
const SHOWN_TIMES: Readonly<Record<string, string>> = {
  [CREATED_AT]: "6 Nov 2026, 17:00",
  [FINISHED_AT]: "6 Nov 2026, 18:30",
  [DISABLED_AT]: "5 Nov 2026, 21:00",
};

function render(view: AgentPanelView, projectId = PROJECT): string {
  return renderToString(
    <AgentPanelContent
      view={view}
      projectId={projectId}
      timeFormat={TOKYO_TIMES}
    />,
  );
}

/** The status paragraph with `text`, escaped as React escapes text. */
function status(text: string): string {
  return `<p class="agent-status" role="status">${text.replaceAll("'", "&#x27;")}</p>`;
}

function time(timestamp: string): string {
  return `<time dateTime="${timestamp}">${SHOWN_TIMES[timestamp] ?? ""}</time>`;
}

function attributeValues(html: string, name: string): string[] {
  return [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, "g"))].map(
    ([, value]) => value ?? "",
  );
}

test("each state without lists shows its text in the status paragraph and no list", () => {
  const cases: [AgentPanelView, string, string][] = [
    [{ kind: "unavailable" }, PROJECT, "Agents are not available."],
    [{ kind: "pending" }, PROJECT, "Checking the agents."],
    [
      known({
        status: "no_project",
        workspaceId: null,
        projectId: null,
        ...EMPTY_LISTS,
      }),
      PROJECT,
      "Agents appear once this device is signed in and the project is open.",
    ],
    [
      known({ status: "loading", ...EMPTY_LISTS }),
      PROJECT,
      "Loading the agents.",
    ],
    // Another project's agents never appear.
    [known(), OTHER_PROJECT, "Loading the agents."],
  ];

  for (const [view, projectId, text] of cases) {
    const html = render(view, projectId);
    expect(html).toBe(`<h2 id="panel-title">Agents</h2>${status(text)}`);
  }
});

/** The heading of the agents, which takes the focus after the last run. */
const AGENTS_HEADING =
  '<h3 class="agent-runs-heading" id="agents-heading" tabindex="-1">Agents</h3>';

/** An agent's mark: its first letters, hidden from a screen reader. */
function mark(letters: string): string {
  return `<span class="avatar" data-kind="agent" aria-hidden="true">${letters}</span>`;
}

/** The state of an agent's runs, as a dot and its text. */
function runState(state: string, label: string): string {
  return `<p class="agent-run-state agent-state" data-state="${state}"><span class="agent-run-dot" aria-hidden="true"></span>${label}</p>`;
}

test("a ready activity without agents or runs says so for the agents and the finished runs, with an empty status paragraph and without a part for runs in progress", () => {
  const html = render(known(EMPTY_LISTS));

  expect(html).toBe(
    '<h2 id="panel-title">Agents</h2>' +
      status("") +
      AGENTS_HEADING +
      '<p class="agent-note">No agents yet.</p>' +
      '<h3 class="agent-runs-heading" id="finished-runs-heading">Recently finished runs</h3>' +
      '<p class="agent-note">No finished runs yet.</p>',
  );
});

test("each agent shows its mark, its name, the state of its runs in progress as a dot and a text, and its owner's name, and a disabled one since when it is disabled instead of a state", () => {
  const html = render(known());

  expect(html).toContain(
    '<ul class="agent-list" aria-labelledby="agents-heading">' +
      '<li class="agent" data-state="enabled">' +
      mark("B") +
      '<p class="agent-name" dir="auto">Builder</p>' +
      '<div class="agent-facts">' +
      runState("running", "Running") +
      '<p class="agent-meta">Owner: <span dir="auto">Ada</span></p>' +
      "</div></li>" +
      '<li class="agent" data-state="disabled">' +
      mark("R") +
      '<p class="agent-name" dir="auto">Reviewer</p>' +
      '<div class="agent-facts">' +
      `<p class="agent-meta">Disabled since ${time(DISABLED_AT)}</p>` +
      '<p class="agent-meta">Owner: <span dir="auto">Grace</span></p>' +
      "</div></li></ul>",
  );
});

test("an own agent whose name repeats shows its number after its name, and its mark stays the letters of the name", () => {
  const html = render(
    known({
      agents: READY.agents.map((agent) => ({
        ...agent,
        name: "Twin",
        ownedByMe: true,
      })),
    }),
  );
  for (const label of ["Twin (1)", "Twin (2)"]) {
    expect(html).toContain(
      `${mark("T")}<p class="agent-name" dir="auto">${label}</p>`,
    );
  }
});

test("an agent without a run in progress says so, and only that none is shown while older runs are not listed", () => {
  const runs = [run("d102", REVIEWER, "queued")];
  expect(render(known({ unfinishedRuns: runs }))).toContain(
    runState("none", "No run"),
  );
  const cut = render(known({ unfinishedRuns: runs, moreUnfinishedRuns: 1 }));
  expect(cut).toContain(runState("none", "No run shown"));
  expect(cut).not.toContain(">No run<");
});

test("the runs in progress come first, then the agents, then the finished runs, and without a run in progress the agents come first", () => {
  const headings = (html: string) =>
    [...html.matchAll(/<h3 [^>]*>([^<]*)<\/h3>/g)].map(([, text]) => text);
  expect(headings(render(known()))).toEqual([
    "Runs in progress",
    "Agents",
    "Recently finished runs",
  ]);
  expect(headings(render(known({ unfinishedRuns: [] })))).toEqual([
    "Agents",
    "Recently finished runs",
  ]);
});

test("each run shows its agent, its state as text and as data-state, its reason, and its times", () => {
  const html = render(known());

  expect(html).toContain(
    '<ul class="agent-run-list" aria-labelledby="unfinished-runs-heading">' +
      '<li class="agent-run" data-state="running">' +
      '<p class="agent-run-agent" dir="auto">Builder</p>' +
      '<p class="agent-run-state"><span class="agent-run-dot" aria-hidden="true"></span>Running</p>' +
      `<p class="agent-run-time">Created ${time(CREATED_AT)}</p>` +
      "</li>" +
      '<li class="agent-run" data-state="awaiting_input">' +
      '<p class="agent-run-agent" dir="auto">Reviewer</p>' +
      '<p class="agent-run-state"><span class="agent-run-dot" aria-hidden="true"></span>Waiting for input</p>' +
      '<p class="agent-run-reason" dir="auto">Which branch?</p>' +
      `<p class="agent-run-time">Created ${time(CREATED_AT)}</p>` +
      "</li>",
  );
  expect(html).toContain(
    '<ul class="agent-run-list" aria-labelledby="finished-runs-heading">' +
      '<li class="agent-run" data-state="cancelled">' +
      '<p class="agent-run-agent" dir="auto">Reviewer</p>' +
      '<p class="agent-run-state"><span class="agent-run-dot" aria-hidden="true"></span>Cancelled</p>' +
      '<p class="agent-run-reason" data-cancel-code="device_revoked">Cancelled because the agent&#x27;s device was removed.</p>' +
      `<p class="agent-run-time">Created ${time(CREATED_AT)}</p>` +
      `<p class="agent-run-time">Finished ${time(FINISHED_AT)}</p>` +
      "</li>",
  );
  // The main process's order is kept in both lists.
  expect(
    [...html.matchAll(/<li class="agent-run" data-state="([^"]*)"/g)].map(
      ([, state]) => state,
    ),
  ).toEqual([
    "running",
    "awaiting_input",
    "queued",
    "cancelled",
    "failed",
    "completed",
  ]);
});

test("without a time format, the times are in the person's locale and the system's time zone", () => {
  const html = renderToString(
    <AgentPanelContent view={known()} projectId={PROJECT} />,
  );
  const system = agentTimeFormat();

  for (const timestamp of [CREATED_AT, FINISHED_AT, DISABLED_AT]) {
    expect(html).toContain(
      `<time dateTime="${timestamp}">${formatAgentTime(timestamp, system)}</time>`,
    );
  }
});

test("every one of the six run states is set as data-state with its own label", () => {
  const html = render(
    known({
      unfinishedRuns: AGENT_RUN_STATES.slice(0, 3).map((state, index) =>
        run(`d20${index}`, BUILDER, state),
      ),
      finishedRuns: AGENT_RUN_STATES.slice(3).map((state, index) =>
        run(`e20${index}`, BUILDER, state),
      ),
    }),
  );

  expect(AGENT_RUN_STATES).toHaveLength(6);
  for (const state of AGENT_RUN_STATES) {
    expect(html).toContain(
      `<li class="agent-run" data-state="${state}"><p class="agent-run-agent" dir="auto">Builder</p><p class="agent-run-state"><span class="agent-run-dot" aria-hidden="true"></span>${RUN_STATE_LABELS[state]}</p>`,
    );
  }
});

test("only a known cancellation code of a cancelled run is replaced by its own text", () => {
  const html = render(
    known({
      unfinishedRuns: [],
      finishedRuns: [
        run("e301", BUILDER, "cancelled", "member_removed"),
        run("e302", BUILDER, "failed", "member_removed"),
        run("e303", BUILDER, "cancelled", "account_erased"),
      ],
    }),
  );

  expect(attributeValues(html, "data-cancel-code")).toEqual(["member_removed"]);
  expect(html).toContain(
    '<p class="agent-run-reason" data-cancel-code="member_removed">Cancelled because a person left the workspace or was removed from it.</p>',
  );
  expect(html).toContain(
    '<p class="agent-run-reason" dir="auto">member_removed</p>',
  );
  expect(html).toContain(
    '<p class="agent-run-reason" dir="auto">account_erased</p>',
  );
});

test("a known code of the host device of a failed or cancelled run is replaced by its own text, and an unknown code stays as it is", () => {
  const html = render(
    known({
      unfinishedRuns: [run("e311", BUILDER, "running", "credential_missing")],
      finishedRuns: [
        run("e312", BUILDER, "failed", "credential_missing"),
        run("e313", BUILDER, "cancelled", "signed_out"),
        run("e314", BUILDER, "failed", "provider_exploded"),
      ],
    }),
  );

  expect(attributeValues(html, "data-reason-code")).toEqual([
    "credential_missing",
    "signed_out",
  ]);
  expect(html).toContain(
    '<p class="agent-run-reason" data-reason-code="credential_missing">Failed because no API key is saved for the AI provider connection. Add an API key on the Account screen under AI providers on the agent&#x27;s device, then ask again.</p>',
  );
  expect(html).toContain(
    '<p class="agent-run-reason" data-reason-code="signed_out">Stopped because the agent&#x27;s device signed out. Sign in again on that device, then ask again.</p>',
  );
  expect(html).toContain(
    '<p class="agent-run-reason" dir="auto">credential_missing</p>',
  );
  expect(html).toContain(
    '<p class="agent-run-reason" dir="auto">provider_exploded</p>',
  );
});

test("names and reasons are rendered as text, never as markup", () => {
  const html = render(
    known({
      agents: [
        {
          id: BUILDER,
          name: "<b>Builder</b>",
          ownerName: '<img src="x" onerror="alert(1)">',
          disabledAt: null,
          ownedByMe: false,
          grantableHere: false,
          hostedElsewhere: false,
        },
      ],
      unfinishedRuns: [
        run("d301", BUILDER, "running", "<script>alert(1)</script>"),
      ],
      finishedRuns: [],
    }),
  );

  expect(html).not.toMatch(/<b>|<img|<script/);
  expect(html).toContain(
    '<p class="agent-name" dir="auto">&lt;b&gt;Builder&lt;/b&gt;</p>',
  );
  expect(html).toContain(
    '<span dir="auto">&lt;img src=&quot;x&quot; onerror=&quot;alert(1)&quot;&gt;</span>',
  );
  expect(html).toContain(
    '<p class="agent-run-reason" dir="auto">&lt;script&gt;alert(1)&lt;/script&gt;</p>',
  );
});

test("a run of an agent that the list does not hold shows a fixed name, and older runs in progress are counted", () => {
  const unlisted = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192c9";
  const html = render(
    known({
      unfinishedRuns: [run("d401", unlisted, "queued")],
      moreUnfinishedRuns: 12,
    }),
  );

  expect(html).toContain(
    '<p class="agent-run-agent" dir="auto">Unknown agent</p>',
  );
  expect(html).toContain(
    `</ul><p class="agent-note">12 more runs in progress are not shown.</p>${AGENTS_HEADING}`,
  );
  expect(render(known())).not.toContain("agent-note");
});

test("an unavailable activity shows its problem and keeps what was loaded before, or shows only the problem", () => {
  for (const problem of AGENT_ACTIVITY_PROBLEMS) {
    const withData = render(
      known({ status: "unavailable", problem } as Partial<AgentActivityView>),
    );
    expect(withData).toContain(status(AGENT_PROBLEM_MESSAGES[problem]));
    expect(withData).toContain('<p class="agent-name" dir="auto">Builder</p>');

    const withoutData = render(
      known({
        status: "unavailable",
        problem,
        ...EMPTY_LISTS,
      } as Partial<AgentActivityView>),
    );
    expect(withoutData).toBe(
      `<h2 id="panel-title">Agents</h2>${status(AGENT_PROBLEM_MESSAGES[problem])}`,
    );
  }
});

test("the panel's ids are unique, every reference points to one of them, and nothing uses a style attribute", () => {
  const html = render(known({ moreUnfinishedRuns: 2 }));

  const ids = attributeValues(html, "id");
  expect(ids).toEqual([
    "panel-title",
    "unfinished-runs-heading",
    "agents-heading",
    "finished-runs-heading",
  ]);
  for (const reference of attributeValues(html, "aria-labelledby")) {
    expect(ids).toContain(reference);
  }
  // The Content Security Policy allows no inline styles.
  expect(html).not.toMatch(/\sstyle=/);
  // No ID of an agent or a run is shown.
  for (const id of [
    BUILDER,
    REVIEWER,
    ...READY.unfinishedRuns.map((item) => item.id),
    ...READY.finishedRuns.map((item) => item.id),
  ]) {
    expect(html).not.toContain(id);
  }
});

// The dialog that creates an agent (#294).

function controls(
  overrides: Partial<AgentCreateControls["view"]> = {},
): AgentCreateControls {
  return {
    view: { ...idleAgentCreate(PROJECT), ...overrides },
    onOpen: () => undefined,
    onCancel: () => undefined,
    onDraft: () => undefined,
    onCreate: () => undefined,
  };
}

function renderWithCreate(
  view: AgentPanelView,
  create: AgentCreateControls | undefined,
  projectId = PROJECT,
): string {
  return renderToString(
    <AgentPanelContent
      view={view}
      projectId={projectId}
      timeFormat={TOKYO_TIMES}
      create={create}
    />,
  );
}

const CLOSED_DIALOG = '<dialog class="people-dialog"></dialog>';

const NEW_AGENT = (disabled = false) =>
  `<button type="button" class="panel-action button-quiet"${disabled ? ' aria-disabled="true"' : ""}>New agent</button>`;

test("New agent and the status of a creation follow the agent list, and the closed dialog is empty", () => {
  const html = renderWithCreate(known(), controls());

  expect(html).toContain(
    `</ul><div class="agent-create">${NEW_AGENT()}` +
      '<p class="agent-note" id="agent-create-status" role="status"></p></div>' +
      '<h3 class="agent-runs-heading" id="finished-runs-heading">',
  );
  expect(html.endsWith(CLOSED_DIALOG)).toBe(true);
  expect(html).not.toContain("<form");
});

test("the open dialog is labelled and described, and has its hint, its field, its alert, and its two buttons", () => {
  const html = renderWithCreate(known(), controls({ open: true }));

  expect(html).toContain(
    '<dialog class="people-dialog" aria-labelledby="agent-create-title" aria-describedby="agent-create-hint"><form>' +
      '<h2 id="agent-create-title">Create an agent</h2>' +
      `<p id="agent-create-hint">${AGENT_CREATE_MESSAGES.hint.replaceAll("'", "&#x27;")}</p>` +
      '<label class="account-label" for="agent-create-name">Name</label>' +
      '<input id="agent-create-name" class="account-input" type="text" dir="auto" autoComplete="off" spellCheck="false" aria-describedby="agent-create-problem" value=""/>' +
      '<p class="panel-message" id="agent-create-problem" role="alert"></p>' +
      '<div class="people-dialog-actions"><button type="button" class="panel-action">Cancel</button><button type="submit" class="panel-action">Create agent</button></div>' +
      "</form></dialog>",
  );
  // The hint says where the agent runs and how its provider is chosen.
  expect(AGENT_CREATE_MESSAGES.hint).toContain("runs on this device");
  expect(AGENT_CREATE_MESSAGES.hint).toContain("AI provider connections");
  // Nothing in the form chooses a device or a provider.
  expect(html).not.toContain("<select");
  expect(attributeValues(html, "type")).toEqual([
    "button",
    "text",
    "button",
    "submit",
  ]);
  const ids = attributeValues(html, "id");
  expect(new Set(ids).size).toBe(ids.length);
});

/** What the parts of the dialog do, found by their element types. */
interface DialogProps {
  readonly children?: ReactNode;
  readonly type?: string;
  readonly onClick?: () => void;
  readonly onClose?: () => void;
  readonly onCancel?: (event: { readonly preventDefault: () => void }) => void;
  readonly onSubmit?: (event: { readonly preventDefault: () => void }) => void;
  readonly onKeyDown?: (event: {
    readonly key: string;
    readonly repeat: boolean;
    readonly preventDefault: () => void;
  }) => void;
}

function elementsOf(node: ReactNode): ReactElement<DialogProps>[] {
  if (Array.isArray(node)) {
    return node.flatMap((child: ReactNode) => elementsOf(child));
  }
  return isValidElement<DialogProps>(node)
    ? [node, ...elementsOf(node.props.children)]
    : [];
}

test("Create agent creates, and Cancel, Escape, and a dialog that the browser closed cancel", () => {
  const done: string[] = [];
  const parts = elementsOf(
    AgentCreateDialogContent({
      ...controls({ open: true }),
      onCreate: () => done.push("create"),
      onCancel: () => done.push("cancel"),
    }),
  );
  const event = { preventDefault: () => done.push("prevented") };
  const part = (type: string) => parts.find((item) => item.type === type);
  part("form")?.props.onSubmit?.(event);
  expect(done.splice(0)).toEqual(["prevented", "create"]);
  part("dialog")?.props.onCancel?.(event);
  expect(done.splice(0)).toEqual(["prevented", "cancel"]);
  part("dialog")?.props.onClose?.();
  part("button")?.props.onClick?.();
  expect(done).toEqual(["cancel", "cancel"]);
});

test("an Enter that is still held from opening the dialog does not send its form, and a new press does", () => {
  const form = elementsOf(
    AgentCreateDialogContent(controls({ open: true, draft: "Reviewer" })),
  ).find((item) => item.type === "form");
  const prevented: string[] = [];
  const press = (key: string, repeat: boolean) =>
    form?.props.onKeyDown?.({
      key,
      repeat,
      preventDefault: () => prevented.push(`${repeat ? "held" : "new"} ${key}`),
    });
  press("Enter", true);
  press("Enter", false);
  // Another held key still edits the name.
  press("Backspace", true);
  expect(prevented).toEqual(["held Enter"]);
});

test("the dialog shows its problem, and names as text", () => {
  const html = renderWithCreate(
    known(),
    controls({
      open: true,
      draft: '<img src="x" onerror="alert(1)">',
      problem: AGENT_CREATE_MESSAGES.nameTooLong,
    }),
  );

  expect(html).toContain('aria-invalid="true"');
  expect(html).toContain(
    '<p class="panel-message" id="agent-create-problem" role="alert">A name has at most 64 characters.</p>',
  );
  expect(html).toContain(
    'value="&lt;img src=&quot;x&quot; onerror=&quot;alert(1)&quot;&gt;"',
  );
  expect(html).not.toContain("<img");
});

test("while a creation runs, New agent stays focusable and does nothing, and the sentence shows below it", () => {
  const html = renderWithCreate(
    known(),
    controls({ running: true, sentence: AGENT_CREATE_MESSAGES.creating }),
  );
  expect(html).toContain(
    `${NEW_AGENT(true)}<p class="agent-note" id="agent-create-status" role="status">Creating the agent.</p>`,
  );
});

test("New agent shows only with the agent list of the shown project and with the bridge", () => {
  const without = renderWithCreate(known(), undefined);
  expect(without).not.toContain("agent-create");
  expect(without).not.toContain("<dialog");
  for (const view of [
    { kind: "unavailable" },
    { kind: "pending" },
    known({ status: "no_project", projectId: null }),
    known({ status: "loading" }),
  ] as AgentPanelView[]) {
    expect(renderWithCreate(view, controls())).not.toContain("agent-create");
  }
  expect(renderWithCreate(known(), controls(), OTHER_PROJECT)).not.toContain(
    "agent-create",
  );
  // Also an empty project gets the button, after "No agents yet.".
  const empty = renderWithCreate(
    known({ agents: [], unfinishedRuns: [], finishedRuns: [] }),
    controls(),
  );
  expect(empty).toContain(
    `<p class="agent-note">No agents yet.</p><div class="agent-create">${NEW_AGENT()}`,
  );
});

test("an open dialog stays with what the person typed while the agents are not listed", () => {
  const html = renderWithCreate(
    { kind: "pending" },
    controls({ open: true, draft: "Reviewer" }),
  );
  expect(fieldValue(html)).toBe("Reviewer");
  expect(html).not.toContain("New agent");
});

test("after a created agent, Open Permissions follows the sentence and only calls onOpenPermissions", () => {
  let opened = 0;
  const created = {
    ...controls({ sentence: AGENT_CREATE_MESSAGES.done, created: true }),
    onOpenPermissions: () => {
      opened += 1;
    },
  };
  const html = renderWithCreate(known(), created);
  expect(html).toContain(
    '<p class="agent-note" id="agent-create-status" role="status">' +
      AGENT_CREATE_MESSAGES.done +
      '</p><div class="account-actions"><button type="button" class="panel-action">Open Permissions</button></div></div>',
  );
  expect(attributeValues(html, "type")).toEqual(["button", "button"]);
  // Without a created agent, or outside the shell, there is no button.
  for (const create of [
    { ...created, view: { ...created.view, created: false } },
    { ...created, onOpenPermissions: undefined },
  ]) {
    expect(renderWithCreate(known(), create)).not.toContain("Open Permissions");
  }
  expect(opened).toBe(0);
  created.onOpenPermissions();
  expect(opened).toBe(1);
});

// The form's controls over every project's form, driven as the panel's
// state would drive them (`agentCreateControls` with a stand-in for React's
// state setter), and rendered as the panel renders them.

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function formsHarness() {
  const answers: ReturnType<typeof deferred<CreateAgentResult>>[] = [];
  const calls: unknown[][] = [];
  let forms: AgentCreateForms = NO_AGENT_CREATE_FORMS;
  let openedPermissions = 0;
  const bridge = {
    createAgent: (...args: unknown[]) => {
      calls.push(args);
      const answer = deferred<CreateAgentResult>();
      answers.push(answer);
      return answer.promise;
    },
  };
  /** The controls that the panel gets while it shows `projectId`. */
  const shown = (projectId: string) =>
    agentCreateControls(
      bridge,
      projectId,
      forms,
      (change) => {
        forms = change(forms);
      },
      () => {
        openedPermissions += 1;
      },
    );
  /**
   * The form as the panel renders it while it shows `projectId`, with its
   * dialog open, so that its field is on the page.
   */
  const html = (projectId: string) => {
    const create = shown(projectId);
    return renderWithCreate(
      known({ projectId }),
      { ...create, view: { ...create.view, open: true } },
      projectId,
    );
  };
  return {
    answers,
    calls,
    shown,
    html,
    opened: () => openedPermissions,
  };
}

function fieldValue(html: string): string | undefined {
  return /<input id="agent-create-name"[^>]* value="([^"]*)"/.exec(html)?.[1];
}

function formStatus(html: string): string | undefined {
  return /<p class="agent-note" id="agent-create-status" role="status">([^<]*)<\/p>/.exec(
    html,
  )?.[1];
}

async function settled(): Promise<void> {
  await new Promise((done) => setTimeout(done, 0));
}

test("another project shown while a creation waits shows its own empty form, its own typing, and none of the first project's draft, creation, or answer", async () => {
  const harness = formsHarness();
  harness.shown(PROJECT).onDraft("Reviewer");
  harness.shown(PROJECT).onCreate();
  expect(harness.calls).toEqual([[PROJECT, "Reviewer"]]);
  const waiting = harness.html(PROJECT);
  expect(fieldValue(waiting)).toBe("Reviewer");
  expect(formStatus(waiting)).toBe(AGENT_CREATE_MESSAGES.creating);
  expect(waiting).toContain('aria-disabled="true"');

  // Project B, while A's answer is pending: an empty form that is not
  // running.
  const other = harness.html(OTHER_PROJECT);
  expect(fieldValue(other)).toBe("");
  expect(formStatus(other)).toBe("");
  expect(other).not.toContain('aria-disabled="true"');
  expect(harness.shown(OTHER_PROJECT).view).toEqual(
    idleAgentCreate(OTHER_PROJECT),
  );

  // Typing on B changes B's form only.
  harness.shown(OTHER_PROJECT).onDraft("Builder");
  expect(fieldValue(harness.html(OTHER_PROJECT))).toBe("Builder");
  expect(fieldValue(harness.html(PROJECT))).toBe("Reviewer");
  expect(formStatus(harness.html(PROJECT))).toBe(
    AGENT_CREATE_MESSAGES.creating,
  );

  // B creates its own agent while A's answer still waits.
  harness.shown(OTHER_PROJECT).onCreate();
  expect(harness.calls).toEqual([
    [PROJECT, "Reviewer"],
    [OTHER_PROJECT, "Builder"],
  ]);

  // A's answer, while B is shown, changes A's form only.
  harness.answers[0]?.resolve({ outcome: "ok", agentId: BUILDER });
  await settled();
  const stillB = harness.html(OTHER_PROJECT);
  expect(fieldValue(stillB)).toBe("Builder");
  expect(formStatus(stillB)).toBe(AGENT_CREATE_MESSAGES.creating);
  expect(stillB).not.toContain("Open Permissions");
  harness.answers[1]?.resolve({ outcome: "unknown" });
  await settled();

  // Back on each project, its own last sentence, and the Permissions
  // button only where an agent was created.
  const backOnA = harness.html(PROJECT);
  expect(fieldValue(backOnA)).toBe("");
  expect(formStatus(backOnA)).toBe(AGENT_CREATE_MESSAGES.done);
  expect(backOnA).toContain("Open Permissions");
  expect(backOnA).not.toContain('aria-disabled="true"');
  const backOnB = harness.html(OTHER_PROJECT);
  expect(fieldValue(backOnB)).toBe("Builder");
  expect(formStatus(backOnB)).toBe(AGENT_CREATE_MESSAGES.unknown);
  expect(backOnB).not.toContain("Open Permissions");

  // The button only shows the screen: nothing more is sent.
  harness.shown(PROJECT).onOpenPermissions?.();
  expect(harness.opened()).toBe(1);
  expect(harness.calls).toHaveLength(2);
});

test("a field that changed while the creation waited keeps its text after the agent is created", async () => {
  const harness = formsHarness();
  harness.shown(PROJECT).onDraft("Reviewer");
  harness.shown(PROJECT).onCreate();
  harness.shown(PROJECT).onDraft("Reviewer 2");
  harness.answers[0]?.resolve({ outcome: "ok", agentId: BUILDER });
  await settled();
  const html = harness.html(PROJECT);
  expect(fieldValue(html)).toBe("Reviewer 2");
  expect(formStatus(html)).toBe(AGENT_CREATE_MESSAGES.done);
});

// The hook's wiring, which needs a DOM to run.

const PANEL_SOURCES = import.meta.glob<string>("./AgentPanel.tsx", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** The code of the panel without its comments and its line breaks. */
function sourceOfPanel(): string {
  return (PANEL_SOURCES["./AgentPanel.tsx"] ?? "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\s+/g, " ")
    .replace(/\( /g, "(")
    .replace(/,? \)/g, ")");
}

test("the dialog keeps the name when it is cancelled, and closes once the creation is sent", async () => {
  const harness = formsHarness();
  const dialogOpen = () => harness.shown(PROJECT).view.open;
  harness.shown(PROJECT).onOpen();
  expect(dialogOpen()).toBe(true);
  expect(harness.shown(OTHER_PROJECT).view.open).toBe(false);

  // Without a name nothing is sent, and the dialog says why.
  harness.shown(PROJECT).onCreate();
  expect(dialogOpen()).toBe(true);
  expect(harness.html(PROJECT)).toContain(AGENT_CREATE_MESSAGES.nameMissing);

  harness.shown(PROJECT).onDraft("Reviewer");
  harness.shown(PROJECT).onCancel();
  expect(dialogOpen()).toBe(false);
  harness.shown(PROJECT).onOpen();
  expect(fieldValue(harness.html(PROJECT))).toBe("Reviewer");

  harness.shown(PROJECT).onCreate();
  expect(harness.calls).toEqual([[PROJECT, "Reviewer"]]);
  expect(dialogOpen()).toBe(false);
  harness.shown(PROJECT).onOpen();
  expect(dialogOpen()).toBe(false);

  // A refusal opens nothing, and keeps the name for the next time.
  harness.answers[0]?.resolve({
    outcome: "refused",
    reason: "invalid",
    retryAfterMs: null,
  });
  await settled();
  expect(dialogOpen()).toBe(false);
  expect(fieldValue(harness.html(PROJECT))).toBe("Reviewer");
});

test("the dialog opens and closes with the form, and the focus moves only when the button that opened it has left the page", () => {
  const code = sourceOfPanel();
  expect(code).toContain(
    "if (open && !wasOpen.current) { opener.current = document.activeElement; } syncModal(dialog, open); if (focusesTitleAfterClose(wasOpen.current, open, opener.current?.isConnected === false)) { (document.getElementById(AGENTS_TITLE_ID) ?? dialog?.closest<HTMLElement>('[role=\"tabpanel\"]'))?.focus(); } wasOpen.current = open; }, [open]);",
  );
});

test("the hook hands the forms that the shell holds to the controls of the shown project, counts the wait of a refusal as it begins to show one, and closes the dialog as it leaves one", () => {
  const code = sourceOfPanel();
  expect(code).toContain(
    "useEffect(() => () => update?.((forms) => agentCreateLeft(forms, projectId)), [update, projectId]);",
  );
  expect(code).toContain(
    "useEffect(() => update?.((forms) => agentCreateShown(forms, projectId, Date.now())), [update, projectId]); return bridge === undefined || held === undefined ? undefined : agentCreateControls(bridge, projectId, held.forms, held.update, onOpenPermissions);",
  );
  expect(code).toContain(
    "const create = useAgentCreate(agents, agentForms, projectId, onOpenPermissions);",
  );
});

// The indicator of the commands that run on this device and its stop
// button (#36). The logic is tested in `shell-activity-view.test.ts`; these
// read the elements.

const RUNNING_AT = "2026-11-06T08:00:00.000Z";

function runningCommands(
  rows: readonly {
    readonly id: string;
    readonly command: string;
    readonly commandTruncated?: boolean;
  }[],
  moreCommands = 0,
): ShellActivityView {
  return {
    revision: 1,
    commands: rows.map((row) => ({
      id: row.id,
      command: row.command,
      commandTruncated: row.commandTruncated ?? false,
      startedAt: RUNNING_AT,
    })),
    moreCommands,
  };
}

function renderCommands(
  state: ShellActivityView,
  stopping: ReadonlySet<string> = NO_STOPPING,
  announcement: RunningCommandsAnnouncement = NO_ANNOUNCEMENT,
): string {
  return renderToString(
    <RunningCommands
      controls={{
        view: { kind: "known", state },
        stopping,
        onStop: () => undefined,
      }}
      announcement={announcement}
      format={TOKYO_TIMES}
    />,
  );
}

// Stopping a run on this device (#35, third part).

/** The activity with the builder's runs hosted here. */
function hostedHere(
  overrides: Partial<AgentActivityView> = {},
): AgentPanelView {
  return known({
    agents: READY.agents.map((agent) =>
      agent.id === BUILDER ? { ...agent, grantableHere: true } : agent,
    ),
    ...overrides,
  });
}

function stopControls(
  pending: readonly string[] = [],
  sentence = "",
  onStop: (runId: string) => void = () => undefined,
): RunStopControls {
  return {
    view: { ...idleRunStop(PROJECT), pending: new Set(pending), sentence },
    onStop,
  };
}

function renderWithStop(
  view: AgentPanelView,
  stop: RunStopControls | undefined,
): string {
  return renderToString(
    <AgentPanelContent
      view={view}
      projectId={PROJECT}
      timeFormat={TOKYO_TIMES}
      stop={stop}
    />,
  );
}

/** The live region of the indicator, with `text` in it. */
function liveRegion(text = ""): string {
  return `<p class="agent-commands-announcement" role="status"><span>${text}</span></p>`;
}

test("the indicator shows each running command with its text, its start time, and a stop button that its own command describes", () => {
  const html = renderCommands(
    runningCommands([
      { id: "1", command: "npm run build" },
      { id: "2", command: "git status", commandTruncated: true },
    ]),
  );
  expect(html).toContain(RUNNING_COMMAND_MESSAGES.title);
  // What a stop does and does not do is one press away, and complete.
  expect(html).toContain(
    `<details class="agent-commands-hint"><summary>What Stop does</summary><p class="agent-note">${RUNNING_COMMAND_MESSAGES.hint}</p></details>`,
  );
  expect(html).toContain("npm run build");
  expect(html).toContain("git status");
  expect(html).toContain(RUNNING_COMMAND_MESSAGES.truncated);
  expect(html).toContain(`<time dateTime="${RUNNING_AT}">`);
  expect(html).toContain(SHOWN_TIMES[CREATED_AT]);
  // One button per command, each described by that command's own text.
  expect(html.match(/<button/g)).toHaveLength(2);
  expect(html).toContain('aria-describedby="running-command-1"');
  expect(html).toContain('aria-describedby="running-command-2"');
  expect(html).not.toContain("aria-disabled");
  expect(html.match(/>Stop<\/button>/g)).toHaveLength(2);
});

test("the indicator is gone while no command runs, leaving its empty live region mounted, and is nothing without the bridge", () => {
  expect(renderCommands(runningCommands([]))).toBe(liveRegion());
  expect(
    renderToString(
      <RunningCommands
        controls={undefined}
        announcement={NO_ANNOUNCEMENT}
        format={TOKYO_TIMES}
      />,
    ),
  ).toBe("");
  expect(
    renderToString(
      <RunningCommands
        controls={{
          view: { kind: "pending" },
          stopping: NO_STOPPING,
          onStop: () => undefined,
        }}
        announcement={NO_ANNOUNCEMENT}
        format={TOKYO_TIMES}
      />,
    ),
  ).toBe(liveRegion());
});

test("the live region holds the short announcement and never the list, which is an ordinary list", () => {
  const html = renderCommands(
    runningCommands([
      { id: "1", command: "npm run build" },
      { id: "2", command: "npm test" },
    ]),
    NO_STOPPING,
    { text: "A command started.", count: 2 },
  );
  // The region comes first and says the one sentence.
  expect(html.startsWith(liveRegion("A command started."))).toBe(true);
  expect(html.match(/role="status"/g)).toHaveLength(1);
  expect(html).toContain(
    '<ul class="agent-run-list" aria-labelledby="running-commands-title">',
  );
  // After the last command ended, the region stays and says so.
  expect(
    renderCommands(runningCommands([]), NO_STOPPING, {
      text: "A command ended.",
      count: 3,
    }),
  ).toBe(liveRegion("A command ended."));
});

test("a button that was pressed says so and does nothing, and stays focusable", () => {
  const html = renderCommands(
    runningCommands([
      { id: "1", command: "sleep 100" },
      { id: "2", command: "npm test" },
    ]),
    new Set(["1"]),
  );
  expect(html).toContain(RUNNING_COMMAND_MESSAGES.stopping);
  expect(html.match(/aria-disabled="true"/g)).toHaveLength(1);
  expect(html).not.toContain('disabled=""');
});

test("a command whose text cannot be shown says so and is still stoppable, and the commands left out are counted", () => {
  const html = renderCommands(runningCommands([{ id: "1", command: "" }], 2));
  expect(html).toContain(RUNNING_COMMAND_MESSAGES.unknownCommand);
  expect(html).toContain(describeMoreRunningCommands(2));
  expect(html.match(/<button/g)).toHaveLength(1);
});

const STOP_BUTTON = (index: number, disabled = false) =>
  `<div class="account-actions"><button type="button" class="panel-action" aria-describedby="run-stop-${String(index)}-agent run-stop-${String(index)}-state"${disabled ? ' aria-disabled="true"' : ""}>Stop run</button></div>`;

test("a run in progress that this device hosts has a Stop run button, described by its agent and its state, and the stop's status follows the runs in progress", () => {
  const html = renderWithStop(hostedHere(), stopControls());
  // The builder's running and queued runs, not the reviewer's.
  expect(html.match(/>Stop run</g)).toHaveLength(2);
  expect(html).toContain(
    '<li class="agent-run" data-state="running"><p class="agent-run-agent" dir="auto" id="run-stop-0-agent">Builder</p>' +
      '<p class="agent-run-state" id="run-stop-0-state"><span class="agent-run-dot" aria-hidden="true"></span>Running</p>',
  );
  expect(html).toContain(`${STOP_BUTTON(0)}</li>`);
  expect(html).toContain(`${STOP_BUTTON(2)}</li>`);
  expect(html).not.toContain("run-stop-1-");
  // The status paragraph, always rendered, after the runs in progress and
  // before the finished runs.
  const statusAt = html.indexOf(
    '<p class="agent-note" id="run-stop-status" role="status"></p>',
  );
  expect(statusAt).toBeGreaterThan(html.indexOf('class="agent-run-list"'));
  expect(statusAt).toBeLessThan(html.indexOf('id="finished-runs-heading"'));
  // Every id is unique, every reference points to one, and no run ID is in
  // the page.
  const ids = attributeValues(html, "id");
  expect(new Set(ids).size).toBe(ids.length);
  for (const reference of attributeValues(html, "aria-describedby").flatMap(
    (value) => value.split(" "),
  )) {
    expect(ids).toContain(reference);
  }
  for (const item of [...READY.unfinishedRuns, ...READY.finishedRuns]) {
    expect(html).not.toContain(item.id);
  }
  expect(html).not.toMatch(/\sstyle=/);
});

test("a stop that waits keeps its button focusable and inert, and the sentence shows in the status paragraph", () => {
  let stopped: string[] = [];
  const runningId = READY.unfinishedRuns[0]?.id ?? "";
  const html = renderWithStop(
    hostedHere(),
    stopControls([runningId], "Stopping the run.", (runId) => {
      stopped = [...stopped, runId];
    }),
  );
  expect(html).toContain(STOP_BUTTON(0, true));
  expect(html).toContain(STOP_BUTTON(2));
  expect(html).toContain(
    '<p class="agent-note" id="run-stop-status" role="status">Stopping the run.</p>',
  );
  // A button, not a link or a disabled control, so the keyboard reaches it.
  expect(html).not.toMatch(/<button[^>]*\sdisabled[=\s>]/);
  expect(stopped).toEqual([]);
});

interface FocusProps {
  readonly children?: ReactNode;
  readonly onFocus?: (event: { readonly currentTarget: OnPage }) => void;
  readonly onBlur?: (event: { readonly currentTarget: OnPage }) => void;
}

/** What the focus handlers read of an element. */
interface OnPage {
  isConnected: boolean;
  readonly ownerDocument: { hasFocus: () => boolean };
}

/** The elements of a part that take `onFocus`, found by calling its components, which use no hooks. */
function focusReporters(node: ReactNode): ReactElement<FocusProps>[] {
  if (Array.isArray(node)) {
    return node.flatMap((child: ReactNode) => focusReporters(child));
  }
  if (!isValidElement<FocusProps>(node)) {
    return [];
  }
  if (typeof node.type === "function") {
    return focusReporters(
      (node.type as (props: FocusProps) => ReactNode)(node.props),
    );
  }
  return node.props.onFocus === undefined
    ? focusReporters(node.props.children)
    : [node];
}

/** What leaves the page with a run or a command, and reports its focus. */
const LEAVING: readonly (readonly [
  string,
  readonly unknown[],
  (
    onStopFocus?: (element: Element | undefined) => void,
  ) => ReactElement<FocusProps>[],
])[] = [
  [
    "Stop run, and the heading that leaves with the last run",
    ["h3", "button", "button"],
    (onStopFocus) =>
      focusReporters(
        AgentPanelContent({
          view: hostedHere(),
          projectId: PROJECT,
          timeFormat: TOKYO_TIMES,
          stop: stopControls(),
          onStopFocus,
        }),
      ),
  ],
  [
    "Stop of a running command, and the title and the summary that leave with the last one",
    ["h3", "summary", "button", "button"],
    (onStopFocus) =>
      focusReporters(
        RunningCommands({
          controls: {
            view: {
              kind: "known",
              state: runningCommands([
                { id: "1", command: "npm run build" },
                { id: "2", command: "npm test" },
              ]),
            },
            stopping: NO_STOPPING,
            onStop: () => undefined,
          },
          announcement: NO_ANNOUNCEMENT,
          format: TOKYO_TIMES,
          onStopFocus,
        }),
      ),
  ],
];

test.each(LEAVING)(
  "%s: when the one that has the focus leaves the page, the focus moves, and not when the person had left it",
  (_name, types, reporters) => {
    const body = {} as Element;
    const noted: { current: Element | null } = { current: null };
    const parts = reporters((element) => {
      noted.current = element ?? null;
    });
    expect(parts.map((part) => part.type)).toEqual(types);
    const [first, second] = parts;
    let windowFocused = true;
    const element = (): OnPage => ({
      isConnected: true,
      ownerDocument: { hasFocus: () => windowFocused },
    });
    /** Whether the focus moves with the next state, with the focus on the page. */
    const moves = () => decideFocusAfterLeave(noted, false, false, body, body);

    // Nothing moves while it is on the page. Once it left, the focus
    // moves, once, also when the browser reports a blur of the gone element.
    const gone = element();
    first?.props.onFocus?.({ currentTarget: gone });
    expect(moves()).toBe(false);
    gone.isConnected = false;
    first?.props.onBlur?.({ currentTarget: gone });
    expect(moves()).toBe(true);
    expect(moves()).toBe(false);

    // The focus went from the first to the second and back: the one that has
    // it counts, not the one that the person used last.
    const [one, other] = [element(), element()];
    first?.props.onFocus?.({ currentTarget: one });
    first?.props.onBlur?.({ currentTarget: one });
    second?.props.onFocus?.({ currentTarget: other });
    second?.props.onBlur?.({ currentTarget: other });
    first?.props.onFocus?.({ currentTarget: one });
    one.isConnected = false;
    expect(moves()).toBe(true);

    // The person clicked beside it, and it leaves later.
    const left = element();
    first?.props.onFocus?.({ currentTarget: left });
    first?.props.onBlur?.({ currentTarget: left });
    left.isConnected = false;
    expect(moves()).toBe(false);

    // Another window is in front: it stays the focused element of the page.
    const behind = element();
    first?.props.onFocus?.({ currentTarget: behind });
    windowFocused = false;
    first?.props.onBlur?.({ currentTarget: behind });
    behind.isConnected = false;
    expect(moves()).toBe(true);

    // Without the callback, focus and blur do nothing.
    const [plain] = reporters();
    plain?.props.onFocus?.({ currentTarget: element() });
    plain?.props.onBlur?.({ currentTarget: element() });
    expect(noted.current).toBeNull();
  },
);

test("the title that stays when a stop button leaves takes the focus: the runs in progress, the agents after the last run, the running commands, or the shown screen after the last command", () => {
  // The heading of the runs leaves with the last one, and the heading of
  // the agents is on the page in both cases.
  const heading =
    '<h3 class="agent-runs-heading" id="unfinished-runs-heading" tabindex="-1">Runs in progress</h3>';
  const running = renderWithStop(hostedHere(), stopControls());
  expect(running).toContain(heading);
  expect(running).toContain(AGENTS_HEADING);
  const after = renderWithStop(known({ unfinishedRuns: [] }), stopControls());
  expect(after).not.toContain("unfinished-runs-heading");
  expect(after).toContain(AGENTS_HEADING);
  expect(
    renderCommands(runningCommands([{ id: "1", command: "npm run build" }])),
  ).toContain(
    '<h3 class="agent-runs-heading" id="running-commands-title" tabindex="-1">Commands running now</h3>',
  );

  // App.test.tsx checks that the first `h2` of the main area is the title
  // of the shown screen, and that it can take the focus.
  const own = { id: "running-commands-title" } as HTMLElement;
  const screen = { id: "home-title" } as HTMLElement;
  const page = (elements: readonly HTMLElement[]) => ({
    getElementById: (id: string) =>
      elements.find((element) => element.id === id) ?? null,
    querySelector: <E extends Element>(selector: string) =>
      (selector === "main h2" ? screen : null) as unknown as E | null,
  });
  expect(focusAfterStoppedCommand(page([own, screen]))).toBe(own);
  expect(focusAfterStoppedCommand(page([screen]))).toBe(screen);

  const runs = { id: "unfinished-runs-heading" } as HTMLElement;
  const agents = { id: "agents-heading" } as HTMLElement;
  expect(runsInProgressHeading(page([runs, agents]))).toBe(runs);
  expect(runsInProgressHeading(page([agents]))).toBe(agents);
  expect(runsInProgressHeading(page([]))).toBeNull();
});

test("the status of a stop stays on the page when the last run in progress has left, right after the panel's status", () => {
  const region =
    '<p class="agent-note" id="run-stop-status" role="status"></p>';
  expect(
    renderWithStop(known({ unfinishedRuns: [] }), stopControls()),
  ).toContain(status("") + region + AGENTS_HEADING);
});

test("the hooks note the stop button that has the focus, decide with every new state, and move the focus without scrolling", () => {
  // They need a DOM to run. `decideFocusAfterLeave` has its own tests in
  // JoinRequests.test.tsx.
  const code = sourceOfPanel();
  for (const part of [
    "const focused = useRef<Element | null>(null); useEffect(() => { if (decideFocusAfterLeave(focused, false, false, document.activeElement, document.body)) { titleOf(document)?.focus({ preventScroll: true }); } }, [state, titleOf]); return useCallback((element: Element | undefined) => { focused.current = element ?? null; }, []);",
    "const onStopFocus = useFocusAfterStop(view, runsInProgressHeading);",
    "const onStopFocus = useFocusAfterStop(controls?.view, focusAfterStoppedCommand);",
  ]) {
    expect(code).toContain(part);
  }
  expect(code.match(/onStopFocus=\{onStopFocus\} \/>\);/g)).toHaveLength(2);
});

test("no Stop run without the bridge, for runs that this device does not host, or for finished runs", () => {
  // Without the bridge: neither the buttons nor the status paragraph.
  const without = renderWithStop(hostedHere(), undefined);
  expect(without).not.toContain("Stop run");
  expect(without).not.toContain("run-stop-status");
  // No agent hosted here.
  const elsewhere = renderWithStop(known(), stopControls());
  expect(elsewhere).not.toContain("Stop run");
  expect(elsewhere).toContain(
    '<p class="agent-note" id="run-stop-status" role="status"></p>',
  );
  const finished = renderWithStop(
    known({
      agents: READY.agents.map((agent) => ({ ...agent, grantableHere: true })),
      unfinishedRuns: [],
    }),
    stopControls(),
  );
  expect(finished).not.toContain("Stop run");
});

test("a run that waits for input can be stopped, named by its agent and its state", () => {
  const html = renderWithStop(
    known({
      agents: READY.agents.map((agent) => ({ ...agent, grantableHere: true })),
      unfinishedRuns: [run("d102", REVIEWER, "awaiting_input")],
    }),
    stopControls(),
  );
  expect(html.split("Stop run")).toHaveLength(2);
  const described = /aria-describedby="([^"]+)"[^>]*>Stop run/u.exec(html);
  const texts = (described?.[1] ?? "")
    .split(" ")
    .map((id) => html.split(`id="${id}"`)[1]?.split("</p>")[0]);
  expect(texts.join(" ")).toContain("Reviewer");
  expect(texts.join(" ")).toContain("Waiting for input");
});

test("the panel hands the stop of the shown project's runs to the bridge, once per press", async () => {
  const calls: string[] = [];
  const agents = {
    stopRun: (runId: string) => {
      calls.push(runId);
      return Promise.resolve({ outcome: "ok" as const });
    },
  };
  let stops = NO_RUN_STOPS;
  const controls = runStopControls(agents, PROJECT, stops, (change) => {
    stops = change(stops);
  });
  const runningId = READY.unfinishedRuns[0]?.id ?? "";
  controls.onStop(runningId);
  expect(calls).toEqual([runningId]);
  const waiting = renderWithStop(hostedHere(), {
    view: runStopOf(stops, PROJECT),
    onStop: () => undefined,
  });
  expect(waiting).toContain(STOP_BUTTON(0, true));
  await Promise.resolve();
  await Promise.resolve();
  const answered = renderWithStop(hostedHere(), {
    view: runStopOf(stops, PROJECT),
    onStop: () => undefined,
  });
  expect(answered).toContain(STOP_BUTTON(0));
  expect(answered).toContain(
    `<p class="agent-note" id="run-stop-status" role="status">${RUN_STOP_MESSAGES.done}</p>`,
  );
});

/** The text of the stop's status paragraph, found by its id. */
function stopStatus(html: string): string | undefined {
  return /<p [^>]*id="run-stop-status"[^>]*>([^<]*)<\/p>/.exec(html)?.[1];
}

test("the stop's sentence leaves the page with its run, and an answer for a run that had already left shows until the runs in progress change", async () => {
  const answers: ((result: RunStopResult) => void)[] = [];
  const agents = {
    stopRun: () =>
      new Promise<RunStopResult>((resolve) => {
        answers.push(resolve);
      }),
  };
  let stops: RunStops = NO_RUN_STOPS;
  const update = (change: (current: RunStops) => RunStops) => {
    stops = change(stops);
  };
  /** The panel as it shows `view`, which passes through the stops first. */
  const shown = (view: AgentPanelView) => {
    stops = runStopsAfter(stops, view);
    return renderWithStop(
      view,
      runStopControls(agents, PROJECT, stops, update),
    );
  };
  const stopped = run("d101", BUILDER, "running");
  const next = run("d104", BUILDER, "running");
  const cancelled = run("d101", BUILDER, "cancelled", "stopped_on_host");

  // The run is being stopped, and the server has not confirmed it yet.
  const running = hostedHere({ unfinishedRuns: [stopped] });
  shown(running);
  runStopControls(agents, PROJECT, stops, update).onStop(stopped.id);
  answers[0]?.({ outcome: "ok" });
  await settled();
  expect(stopStatus(shown(running))).toBe(RUN_STOP_MESSAGES.done);

  // It shows as cancelled, and the next run is running: no sentence, and
  // the next run's button does not wait.
  const after = shown(
    hostedHere({ unfinishedRuns: [next], finishedRuns: [cancelled] }),
  );
  expect(stopStatus(after)).toBe("");
  expect(after.match(/>Stop run<\/button>/g)).toHaveLength(1);
  expect(after).not.toContain("aria-disabled");

  // The next run finishes before its stop's answer: the refusal shows,
  // until a run starts.
  runStopControls(agents, PROJECT, stops, update).onStop(next.id);
  const finished = hostedHere({
    unfinishedRuns: [],
    finishedRuns: [run("d104", BUILDER, "completed"), cancelled],
  });
  shown(finished);
  answers[1]?.({ outcome: "refused", reason: "not_found" });
  await settled();
  expect(stopStatus(shown(finished))).toBe(
    `${RUN_STOP_MESSAGES.notDone} ${RUN_STOP_REFUSAL_MESSAGES.not_found}`,
  );
  expect(
    stopStatus(
      shown(
        hostedHere({
          unfinishedRuns: [run("d105", BUILDER, "queued")],
          finishedRuns: [run("d104", BUILDER, "completed"), cancelled],
        }),
      ),
    ),
  ).toBe("");
});

test("the panel passes every agent activity through the stops as it shows it", () => {
  // The hook needs a DOM to run; `runStopsAfter` has its own tests in
  // agent-view.test.ts.
  const code = sourceOfPanel();
  for (const part of [
    "const { view, stop } = useAgentPanel(agents, runStops, projectId);",
    "followAgentActivity(bridge, (next) => { setView(next); update?.((stops) => runStopsAfter(stops, next)); }), [bridge, update]);",
    "useEffect(() => () => update?.((stops) => runStopsLeft(stops, projectId)), [update, projectId]);",
    ": runStopControls(bridge, projectId, held.stops, held.update)",
  ]) {
    expect(code).toContain(part);
  }
});
