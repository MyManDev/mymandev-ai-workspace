import { expect, test } from "vitest";
import type {
  AgentActivityView,
  AgentView,
  ChatMessageView,
  ProjectRepositoriesView,
  ProjectRepositoryView,
  ProviderConnectionListView,
  RunRequestOutcome,
  RunRequestResult,
  RunRequestView,
} from "../shared/ipc-contract.ts";
import { RUN_REQUEST_REFUSALS } from "../shared/ipc-contract.ts";
import {
  cancelRunForm,
  canRunWith,
  closeRunForm,
  chooseRunAgent,
  chooseRunConnection,
  chooseRunRepository,
  confirmedRunRequest,
  continueRunForm,
  createRunFormFocus,
  createRunRequestController,
  describeRunForm,
  describeRunResult,
  followRunRepositories,
  IDLE_RUN_REQUEST,
  NO_REPOSITORY,
  openRunForm,
  RUN_REFUSAL_MESSAGES,
  RUN_REQUEST_MESSAGES,
  runConnections,
  runnableAgents,
  runRepositories,
  type RunRepositoriesSource,
  type RunRequestState,
  showKeptRunOutcome,
} from "./run-request-view.ts";

// The "Run with agent" action of the project chat (#35, part A), without a
// DOM: which agents and connections are offered, the form's steps, the
// sentence of every answer, and that a request goes once and never again
// on its own.

const PROJECT = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192b1";
const OTHER_PROJECT = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192b2";
const WORKSPACE = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3";
const RUNNABLE = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192f1";
const SECOND = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192f2";
const ELSEWHERE = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192f3";
const THEIRS = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192f4";
const DISABLED = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192f5";
const CONNECTION = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819301";
const OTHER_CONNECTION = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819302";
const MINE = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192d1";
const THEIR_MESSAGE = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192d2";
const RUN = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819401";
const WEB = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819501";
const API = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819502";
const DOCS = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819503";
/** The mount of a linked folder that is in this device's list. */
const MOUNT = "5f0c7b1e-7d0a-4b5e-9a34-0f2d6c1b8a11";
const AT = "2026-11-25T08:00:00.000Z";

function agent(overrides: Partial<AgentView>): AgentView {
  return {
    id: RUNNABLE,
    name: "Builder",
    ownerName: "Ada",
    disabledAt: null,
    ownedByMe: true,
    grantableHere: true,
    hostedElsewhere: false,
    ...overrides,
  };
}

function activity(
  overrides: Partial<AgentActivityView> = {},
): AgentActivityView {
  return {
    revision: 3,
    status: "ready",
    workspaceId: WORKSPACE,
    projectId: PROJECT,
    agents: [
      agent({}),
      agent({ id: SECOND, name: "Reviewer" }),
      agent({
        id: ELSEWHERE,
        name: "Tester",
        grantableHere: false,
        hostedElsewhere: true,
      }),
      agent({ id: THEIRS, ownedByMe: false, grantableHere: false }),
      agent({
        id: DISABLED,
        name: "Writer",
        disabledAt: AT,
        grantableHere: false,
      }),
    ],
    unfinishedRuns: [],
    moreUnfinishedRuns: 0,
    finishedRuns: [],
    ...overrides,
  } as AgentActivityView;
}

function connections(
  overrides: Partial<ProviderConnectionListView> = {},
): ProviderConnectionListView {
  return {
    revision: 2,
    status: "ready",
    connections: [
      {
        id: CONNECTION,
        kind: "claude",
        label: "Work laptop",
        createdAt: AT,
        status: "ready",
      },
      {
        id: OTHER_CONNECTION,
        kind: "codex",
        label: "Home",
        createdAt: AT,
        status: "unknown",
      },
    ],
    ...overrides,
  } as ProviderConnectionListView;
}

/** Three connections with the same label, the last two of one provider. */
function sameConnections(third: string): ProviderConnectionListView {
  const [claude, codex] = connections().connections;
  return connections({
    connections: [
      { ...claude!, label: "Work" },
      { ...codex!, label: "Work" },
      { ...codex!, id: third, label: "Work" },
    ],
  });
}

function repository(
  overrides: Partial<ProjectRepositoryView>,
): ProjectRepositoryView {
  return {
    repositoryId: WEB,
    name: "web",
    linked: true,
    mountId: overrides.linked === false ? null : MOUNT,
    removable: false,
    ...overrides,
  };
}

/**
 * The open project's repositories: `web` linked on this device, `api`
 * registered but not linked here (#362).
 */
function repositories(
  overrides: Partial<ProjectRepositoriesView> = {},
): ProjectRepositoriesView {
  return {
    revision: 4,
    status: "ready",
    workspaceId: WORKSPACE,
    projectId: PROJECT,
    links: "ready",
    repositories: [
      repository({}),
      repository({ repositoryId: API, name: "api", linked: false }),
    ],
    ...overrides,
  } as ProjectRepositoriesView;
}

/** Both `web` and `docs` linked on this device, `api` not. */
function twoLinked(): ProjectRepositoriesView {
  return repositories({
    repositories: [
      repository({}),
      repository({ repositoryId: API, name: "api", linked: false }),
      repository({ repositoryId: DOCS, name: "docs" }),
    ],
  });
}

function message(overrides: Partial<ChatMessageView> = {}): ChatMessageView {
  return {
    id: MINE,
    seq: 1,
    authorKind: "member",
    authorName: "Ada",
    writtenByMe: true,
    body: "Fix the build",
    createdAt: AT,
    ...overrides,
  };
}

const MESSAGES: readonly ChatMessageView[] = [
  message(),
  message({
    id: THEIR_MESSAGE,
    seq: 2,
    authorName: "Grace",
    writtenByMe: false,
  }),
];

function form(
  state: RunRequestState,
  overrides: {
    activity?: AgentActivityView | undefined;
    connections?: ProviderConnectionListView | undefined;
    repositories?: RunRepositoriesSource;
  } = {},
) {
  return describeRunForm(
    state,
    MESSAGES,
    "activity" in overrides ? overrides.activity : activity(),
    "connections" in overrides ? overrides.connections : connections(),
    "repositories" in overrides ? overrides.repositories : repositories(),
    PROJECT,
  );
}

test("only the person's own messages offer Run with agent", () => {
  expect(canRunWith(message())).toBe(true);
  expect(canRunWith(message({ writtenByMe: false }))).toBe(false);
  // An agent's message is never the person's, whatever its flag says.
  expect(canRunWith(message({ authorKind: "agent", writtenByMe: true }))).toBe(
    false,
  );
});

test("the agents offered are the enabled ones that the account owns and this device hosts, of the project that the chat shows", () => {
  expect(runnableAgents(activity(), PROJECT)).toEqual([
    { id: RUNNABLE, label: "Builder" },
    { id: SECOND, label: "Reviewer" },
  ]);
  // Not known: no activity, another project's, none open, or loading.
  expect(runnableAgents(undefined, PROJECT)).toBeNull();
  expect(
    runnableAgents(activity({ projectId: OTHER_PROJECT }), PROJECT),
  ).toBeNull();
  expect(
    runnableAgents(activity({ status: "no_project" }), PROJECT),
  ).toBeNull();
  expect(runnableAgents(activity({ status: "loading" }), PROJECT)).toBeNull();
  // An agent marked grantable but disabled is still not offered.
  expect(
    runnableAgents(activity({ agents: [agent({ disabledAt: AT })] }), PROJECT),
  ).toEqual([]);
});

test("the connections offered are this device's, each with its provider's name", () => {
  expect(runConnections(connections())).toEqual([
    { id: CONNECTION, label: "Work laptop (Claude)" },
    { id: OTHER_CONNECTION, label: "Home (Codex)" },
  ]);
  expect(runConnections(undefined)).toBeNull();
  expect(runConnections(connections({ status: "loading" }))).toBeNull();
  expect(runConnections(connections({ status: "signed_out" }))).toBeNull();
  // What was read before stays offered while a read fails.
  expect(
    runConnections({
      ...connections(),
      status: "unavailable",
      problem: "unavailable",
    } as ProviderConnectionListView),
  ).toHaveLength(2);
});

test("the person's own agents with the same name get a number, also when only one of them is offered; another member's agent does not count", () => {
  const LAST = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192f6";
  expect(
    runnableAgents(
      activity({
        agents: [
          agent({ id: THEIRS, ownedByMe: false, grantableHere: false }),
          // Neither is offered, but both are the person's own.
          agent({ id: DISABLED, disabledAt: AT, grantableHere: false }),
          agent({}),
          agent({ id: SECOND, name: "Reviewer" }),
          agent({
            id: ELSEWHERE,
            grantableHere: false,
            hostedElsewhere: true,
          }),
          agent({ id: LAST }),
        ],
      }),
      PROJECT,
    ),
  ).toEqual([
    { id: RUNNABLE, label: "Builder (2)" },
    { id: SECOND, label: "Reviewer" },
    { id: LAST, label: "Builder (4)" },
  ]);
});

test("connections get a number only when their label and their provider both repeat", () => {
  const THIRD = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819303";
  expect(runConnections(sameConnections(THIRD))).toEqual([
    { id: CONNECTION, label: "Work (Claude)" },
    { id: OTHER_CONNECTION, label: "Work (Codex) (1)" },
    { id: THIRD, label: "Work (Codex) (2)" },
  ]);
});

test("a form opens on an own message only, with the first agent and connection chosen until the person chooses others", () => {
  expect(form(IDLE_RUN_REQUEST)).toBeNull();
  expect(form(openRunForm(IDLE_RUN_REQUEST, THEIR_MESSAGE))).toBeNull();
  // A message that the chat no longer shows closes the form.
  expect(
    form(openRunForm(IDLE_RUN_REQUEST, "0192f2a0-7c3e-7a1b-8c4d-5e6f708192d9")),
  ).toBeNull();

  const opened = openRunForm(IDLE_RUN_REQUEST, MINE);
  expect(form(opened)).toEqual({
    messageId: MINE,
    step: "choose",
    sending: false,
    agents: [
      { id: RUNNABLE, label: "Builder" },
      { id: SECOND, label: "Reviewer" },
    ],
    connections: [
      { id: CONNECTION, label: "Work laptop (Claude)" },
      { id: OTHER_CONNECTION, label: "Home (Codex)" },
    ],
    repositories: [{ id: WEB, label: "web", mounted: true }],
    agentId: RUNNABLE,
    connectionId: CONNECTION,
    repositoryId: WEB,
    problem: undefined,
    canContinue: true,
    agentLabel: "Builder",
    connectionLabel: "Work laptop (Claude)",
    repositoryLabel: "web",
    repositoryHint: RUN_REQUEST_MESSAGES.repositoryHint,
    repositoryNotMounted: undefined,
    repositoryFiles: RUN_REQUEST_MESSAGES.repositoryFiles,
  });
  const chosen = chooseRunAgent(opened, SECOND);
  expect(form(chosen)?.agentId).toBe(SECOND);
  // An agent that is not offered is never chosen.
  expect(form(chooseRunAgent(opened, ELSEWHERE))?.agentId).toBe(RUNNABLE);
});

test("each reason why nothing can be requested shows in the form, and Continue does nothing", () => {
  const opened = openRunForm(IDLE_RUN_REQUEST, MINE);
  const cases: [Parameters<typeof form>[1], string][] = [
    [{ activity: undefined }, RUN_REQUEST_MESSAGES.agentsPending],
    [
      { activity: activity({ status: "loading" }) },
      RUN_REQUEST_MESSAGES.agentsPending,
    ],
    [
      {
        activity: {
          ...activity(),
          agents: [],
          status: "unavailable",
          problem: "unavailable",
        } as AgentActivityView,
      },
      RUN_REQUEST_MESSAGES.agentsUnavailable,
    ],
    [
      { activity: activity({ agents: [agent({ grantableHere: false })] }) },
      RUN_REQUEST_MESSAGES.noAgents,
    ],
    [{ connections: undefined }, RUN_REQUEST_MESSAGES.connectionsPending],
    [
      { connections: connections({ status: "signed_out", connections: [] }) },
      RUN_REQUEST_MESSAGES.connectionsSignedOut,
    ],
    [
      { connections: connections({ connections: [] }) },
      RUN_REQUEST_MESSAGES.noConnections,
    ],
    // A list that could not be read is not a device without a connection.
    [
      {
        connections: {
          revision: 2,
          status: "unavailable",
          problem: "rate_limited",
          connections: [],
        },
      },
      RUN_REQUEST_MESSAGES.connectionsUnavailable,
    ],
    // The repositories or this device's links are not known yet (#362).
    [{ repositories: undefined }, RUN_REQUEST_MESSAGES.repositoriesPending],
    [
      { repositories: repositories({ status: "loading" }) },
      RUN_REQUEST_MESSAGES.repositoriesPending,
    ],
    [
      { repositories: repositories({ links: "loading" }) },
      RUN_REQUEST_MESSAGES.repositoriesPending,
    ],
    [
      { repositories: repositories({ projectId: OTHER_PROJECT }) },
      RUN_REQUEST_MESSAGES.repositoriesPending,
    ],
  ];
  for (const [overrides, problem] of cases) {
    const model = form(opened, overrides);
    expect(model?.problem, problem).toBe(problem);
    expect(model?.canContinue).toBe(false);
    expect(continueRunForm(opened, model)).toBe(opened);
  }
});

test("Continue asks for a confirmation that names the agent and the connection, Cancel goes back, and a second Cancel closes the form", () => {
  const opened = chooseRunAgent(openRunForm(IDLE_RUN_REQUEST, MINE), SECOND);
  const confirming = continueRunForm(opened, form(opened));
  const model = form(confirming);
  expect(model?.step).toBe("confirm");
  expect(model?.agentLabel).toBe("Reviewer");
  expect(model?.connectionLabel).toBe("Work laptop (Claude)");

  const back = cancelRunForm(confirming, model);
  expect(form(back)?.step).toBe("choose");
  expect(form(back)?.agentId).toBe(SECOND);
  const closed = cancelRunForm(back, form(back));
  expect(form(closed)).toBeNull();
  // The focus goes back to the message's action.
  expect(closed.returnFocusTo).toBe(MINE);
  expect(closed.focus).toBe("trigger");
});

test("Cancel decides by the shown step: a confirmation that fell back to the choice closes with one Cancel", () => {
  const opened = chooseRunAgent(openRunForm(IDLE_RUN_REQUEST, MINE), SECOND);
  const confirming = continueRunForm(opened, form(opened));
  expect(confirming.step).toBe("confirm");
  // The chosen agent is no longer offered: the choice shows.
  const shown = form(confirming, {
    activity: activity({ agents: [agent({})] }),
  });
  expect(shown?.step).toBe("choose");
  const closed = cancelRunForm(confirming, shown);
  expect(closed.messageId).toBeNull();
  expect(closed.focus).toBe("trigger");
  expect(closed.returnFocusTo).toBe(MINE);
  // Without a shown form, Cancel closes too.
  expect(cancelRunForm(confirming, null).messageId).toBeNull();
  // While a request waits, it changes nothing.
  const sending = { ...confirming, sending: true };
  expect(cancelRunForm(sending, form(sending))).toBe(sending);
});

test("Run with agent on an open form closes it from either step, and keeps the last sentence", () => {
  const opened = openRunForm(
    { ...IDLE_RUN_REQUEST, notice: RUN_REQUEST_MESSAGES.requested },
    MINE,
  );
  const confirming = continueRunForm(opened, form(opened));
  for (const state of [opened, confirming]) {
    const closed = closeRunForm(state);
    expect(form(closed)).toBeNull();
    expect(closed.notice).toBe(RUN_REQUEST_MESSAGES.requested);
    expect(closed.returnFocusTo).toBe(MINE);
    expect(closed.focus).toBe("trigger");
  }
  expect(closeRunForm(IDLE_RUN_REQUEST)).toBe(IDLE_RUN_REQUEST);
  const sending = { ...confirming, sending: true };
  expect(closeRunForm(sending)).toBe(sending);
});

test("opening the form, Continue, and Cancel of the confirmation ask for the focus in the form; a choice in it does not", () => {
  const opened = openRunForm(IDLE_RUN_REQUEST, MINE);
  expect(opened.focus).toBe("form");
  for (const chosen of [
    chooseRunAgent(opened, SECOND),
    chooseRunConnection(opened, CONNECTION),
    chooseRunRepository(opened, NO_REPOSITORY),
  ]) {
    expect(chosen.focus).toBeNull();
  }
  const confirming = continueRunForm(opened, form(opened));
  expect(confirming.focus).toBe("form");
  expect(cancelRunForm(confirming, form(confirming)).focus).toBe("form");
});

/**
 * A page with a message field and the run form's box, whose controls the
 * test replaces as the form changes. `shows` renders the form with a first
 * control, or without the form, and says where the focus is then.
 */
function pageWithRunForm() {
  const focus = createRunFormFocus();
  const body = { name: "page" };
  const field = { name: "message field" };
  let active: object | null = field;
  let controls: object[] = [];
  /** How the sentence of an answer was scrolled into view, without focus. */
  const scrolled: ScrollIntoViewOptions[] = [];
  const box = {
    contains: (node: unknown) => controls.includes(node as object),
  };
  const nameOf = (element: object | null) =>
    (element as { name?: string } | null)?.name;
  return {
    focus,
    /** The person moves the focus to the field, the page, or the form. */
    goesTo: (place: "field" | "page" | "form") => {
      if (place === "form") {
        focus.noted(box as unknown as Element);
        active = controls.at(-1) ?? null;
      } else {
        // Only a form that is on the page reports that the focus left it.
        if (active !== null && controls.includes(active)) {
          focus.noted(undefined);
        }
        active = place === "field" ? field : body;
      }
    },
    shows: (first: string | null) => {
      const control = {
        name: first ?? "",
        focus: () => {
          focus.noted(box as unknown as Element);
          active = control;
        },
      };
      // The focus falls to the page with a control that leaves.
      if (active !== null && controls.includes(active)) {
        active = body;
      }
      controls = first === null ? [] : [control, { name: "last control" }];
      focus.first(null);
      if (first !== null) {
        focus.first(control as unknown as HTMLElement);
      }
      focus.changed(active as Element, body as unknown as Element);
      return nameOf(active);
    },
    /** Renders the same controls, as a new state of the chat does. */
    showsAgain: () => {
      focus.changed(active as Element, body as unknown as Element);
      return nameOf(active);
    },
    active: () => nameOf(active),
    scrolled,
    /** The answer closes the form, and its sentence shows. */
    answers: () => {
      if (active !== null && controls.includes(active)) {
        active = body;
      }
      controls = [];
      focus.first(null);
      const sentence = {
        name: "sentence",
        focus: () => {
          active = sentence;
        },
        scrollIntoView: (options: ScrollIntoViewOptions) => {
          scrolled.push(options);
        },
      };
      focus.answered(
        sentence as unknown as HTMLElement,
        active as Element,
        body as unknown as Element,
      );
      return nameOf(active);
    },
  };
}

test("the person's own step moves the focus to the first control of the form", () => {
  const page = pageWithRunForm();
  // A form that shows does not take the focus by itself.
  expect(page.shows("agents")).toBe("message field");
  page.focus.move();
  expect(page.active()).toBe("agents");
  // Without a form, nothing moves.
  page.goesTo("field");
  page.shows(null);
  page.focus.move();
  expect(page.active()).toBe("message field");
});

test("a form that changes on its own keeps the focus in it, and never takes it from another place", () => {
  for (const place of ["field", "page"] as const) {
    const page = pageWithRunForm();
    page.shows("cancel");
    page.focus.move();
    expect(page.active()).toBe("cancel");
    // The person goes on with a message, or clicks beside the form.
    page.goesTo(place);
    const outside = page.active();
    // The lists appear, a confirmation falls back to the choice, and the
    // form's message leaves the shown messages and comes back.
    expect(page.shows("agents")).toBe(outside);
    expect(page.shows(null)).toBe(outside);
    expect(page.shows("agents")).toBe(outside);
    // Inside the form again, its next change keeps the focus in it.
    page.goesTo("form");
    expect(page.shows("cancel")).toBe("cancel");
    expect(page.shows("agents")).toBe("agents");
  }
});

test("a form that renders again with the same first control leaves the focus on the control that has it", () => {
  const page = pageWithRunForm();
  page.shows("agents");
  page.focus.move();
  page.goesTo("form");
  expect(page.active()).toBe("last control");
  expect(page.showsAgain()).toBe("last control");
  expect(page.showsAgain()).toBe("last control");
});

test("a form that leaves with the focus and comes back takes it again, unless the person went elsewhere meanwhile", () => {
  const page = pageWithRunForm();
  page.shows("agents");
  page.focus.move();
  expect(page.shows(null)).toBe("page");
  expect(page.shows("agents")).toBe("agents");

  expect(page.shows(null)).toBe("page");
  page.goesTo("field");
  expect(page.shows(null)).toBe("message field");
  page.goesTo("page");
  expect(page.shows("agents")).toBe("page");
});

test("the sentence of an answer takes the focus from the form that closed, and only scrolls into view for a person who writes", () => {
  for (const [place, expected] of [
    ["form", "sentence"],
    ["page", "sentence"],
    ["field", "message field"],
  ] as const) {
    const page = pageWithRunForm();
    page.shows("cancel");
    page.focus.move();
    page.goesTo(place);
    expect(page.answers(), place).toBe(expected);
    expect(page.scrolled, place).toEqual(
      place === "field" ? [{ block: "nearest" }] : [],
    );
  }
});

test("the controller's close ends the form from the confirmation, where its Cancel steps back", () => {
  const c = controlled();
  c.controller.open(MINE);
  c.controller.continue(c.form());
  expect(c.form()?.step).toBe("confirm");
  c.controller.cancel(c.form());
  expect(c.form()?.step).toBe("choose");
  c.controller.continue(c.form());
  c.controller.close();
  expect(c.form()).toBeNull();
  expect(c.state().focus).toBe("trigger");
});

test("a confirmation whose agent or connection is no longer offered goes back to the choice, never to another agent", () => {
  const opened = chooseRunAgent(openRunForm(IDLE_RUN_REQUEST, MINE), SECOND);
  const confirming = continueRunForm(opened, form(opened));
  const gone = form(confirming, {
    activity: activity({ agents: [agent({})] }),
  });
  expect(gone?.step).toBe("choose");
  expect(confirmedRunRequest(confirming, gone, PROJECT)).toBeNull();
  const noConnection = form(confirming, {
    connections: connections({
      connections: [connections().connections[1]!],
    }),
  });
  expect(noConnection?.step).toBe("choose");
  expect(confirmedRunRequest(confirming, noConnection, PROJECT)).toBeNull();
});

test("only a shown confirmation yields the request, with the four IDs and the confirmed repository", () => {
  const opened = openRunForm(IDLE_RUN_REQUEST, MINE);
  expect(confirmedRunRequest(opened, form(opened), PROJECT)).toBeNull();
  const confirming = continueRunForm(opened, form(opened));
  expect(confirmedRunRequest(confirming, form(confirming), PROJECT)).toEqual({
    projectId: PROJECT,
    agentId: RUNNABLE,
    providerConnectionId: CONNECTION,
    inputMessageId: MINE,
    repositoryId: WEB,
  });
  expect(
    confirmedRunRequest(
      { ...confirming, sending: true },
      form(confirming),
      PROJECT,
    ),
  ).toBeNull();
});

// The repository of the run (#362; the Project Manager's decision of
// 2026-11-26).

test("the repositories offered are the project's that the account linked on this device, by name, in the list's order", () => {
  expect(runRepositories(twoLinked(), PROJECT)).toEqual([
    { id: WEB, label: "web", mounted: true },
    { id: DOCS, label: "docs", mounted: true },
  ]);
  // Not known: no view, another project's, none open, loading, or the
  // links not read yet.
  expect(runRepositories(undefined, PROJECT)).toBeNull();
  expect(
    runRepositories(repositories({ projectId: OTHER_PROJECT }), PROJECT),
  ).toBeNull();
  expect(
    runRepositories(repositories({ status: "no_project" }), PROJECT),
  ).toBeNull();
  expect(
    runRepositories(repositories({ status: "loading" }), PROJECT),
  ).toBeNull();
  expect(
    runRepositories(repositories({ links: "loading" }), PROJECT),
  ).toBeNull();
  // Links that cannot be read link nothing: none is offered.
  expect(
    runRepositories(
      repositories({
        links: "unavailable",
        repositories: [repository({ linked: false })],
      }),
      PROJECT,
    ),
  ).toEqual([]);
  // What was loaded stays offered while a reload fails.
  expect(
    runRepositories(
      {
        ...repositories(),
        status: "unavailable",
        problem: "unavailable",
      } as ProjectRepositoriesView,
      PROJECT,
    ),
  ).toEqual([{ id: WEB, label: "web", mounted: true }]);
  // A failed first load, or a refused subscription: none, and no wait.
  const failed = {
    ...repositories({ repositories: [] }),
    status: "unavailable",
    problem: "unavailable",
  } as ProjectRepositoriesView;
  expect(runRepositories(failed, PROJECT)).toEqual([]);
  expect(
    runRepositories(
      { ...failed, links: "loading" } as ProjectRepositoriesView,
      PROJECT,
    ),
  ).toEqual([]);
  expect(runRepositories("unavailable", PROJECT)).toEqual([]);
  // Another project's failed view is still not known.
  expect(
    runRepositories(
      { ...failed, projectId: OTHER_PROJECT } as ProjectRepositoriesView,
      PROJECT,
    ),
  ).toBeNull();
});

test("names that repeat among the registered repositories get a number in the list's order, also when only one of them is offered; other names stay as they are, and no path or mount ID shows", () => {
  const WEB_2 = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819504";
  const WEB_3 = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819505";
  const view = repositories({
    repositories: [
      repository({ mountId: "mount-1" }),
      // Not offered, but registered, so it counts.
      repository({ repositoryId: DOCS, name: "api", linked: false }),
      repository({ repositoryId: API, name: "api" }),
      repository({ repositoryId: WEB_2, name: "web" }),
      repository({ repositoryId: WEB_3, name: "Web" }),
    ],
  });
  expect(runRepositories(view, PROJECT)).toEqual([
    { id: WEB, label: "web (1)", mounted: true },
    { id: API, label: "api (2)", mounted: true },
    { id: WEB_2, label: "web (2)", mounted: true },
    { id: WEB_3, label: "Web", mounted: true },
  ]);
  // The confirmation shows the same label.
  const opened = chooseRunRepository(
    openRunForm(IDLE_RUN_REQUEST, MINE),
    WEB_2,
  );
  const confirming = continueRunForm(
    opened,
    form(opened, { repositories: view }),
  );
  const model = form(confirming, { repositories: view });
  expect(model?.step).toBe("confirm");
  expect(model?.repositoryLabel).toBe("web (2)");
  expect(JSON.stringify(model)).not.toContain("mount-1");
});

test("each repeated name is numbered on its own", () => {
  const API_2 = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819506";
  const WEB_2 = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819504";
  expect(
    runRepositories(
      repositories({
        repositories: [
          repository({ repositoryId: API, name: "api" }),
          repository({}),
          repository({ repositoryId: API_2, name: "api" }),
          repository({ repositoryId: DOCS, name: "docs" }),
          repository({ repositoryId: WEB_2, name: "web" }),
        ],
      }),
      PROJECT,
    ),
  ).toEqual([
    { id: API, label: "api (1)", mounted: true },
    { id: WEB, label: "web (1)", mounted: true },
    { id: API_2, label: "api (2)", mounted: true },
    { id: DOCS, label: "docs", mounted: true },
    { id: WEB_2, label: "web (2)", mounted: true },
  ]);
});

test("a confirmation whose repository's label changed since Continue goes back to the choice, which shows the new label", () => {
  const WEB_2 = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819504";
  const WEB_3 = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819505";
  const three = repositories({
    repositories: [
      repository({}),
      repository({ repositoryId: WEB_2, name: "web" }),
      repository({ repositoryId: WEB_3, name: "web" }),
    ],
  });
  const opened = chooseRunRepository(
    openRunForm(IDLE_RUN_REQUEST, MINE),
    WEB_2,
  );
  const confirming = continueRunForm(
    opened,
    form(opened, { repositories: three }),
  );
  expect(confirming.confirmedRepositoryLabel).toBe("web (2)");
  expect(form(confirming, { repositories: three })?.step).toBe("confirm");
  // The oldest is unlinked, but still registered: the label stays.
  const unlinked = repositories({
    repositories: [
      repository({ linked: false }),
      repository({ repositoryId: WEB_2, name: "web" }),
      repository({ repositoryId: WEB_3, name: "web" }),
    ],
  });
  expect(form(confirming, { repositories: unlinked })).toMatchObject({
    step: "confirm",
    repositoryLabel: "web (2)",
  });
  // The oldest is removed: the same repository is now "web (1)".
  const twoLeft = repositories({
    repositories: [
      repository({ repositoryId: WEB_2, name: "web" }),
      repository({ repositoryId: WEB_3, name: "web" }),
    ],
  });
  const changed = form(confirming, { repositories: twoLeft });
  expect(changed?.step).toBe("choose");
  expect(changed?.repositoryId).toBe(WEB_2);
  expect(changed?.repositoryLabel).toBe("web (1)");
  expect(confirmedRunRequest(confirming, changed, PROJECT)).toBeNull();
  // Continue again confirms the label shown now.
  const again = continueRunForm(confirming, changed);
  const model = form(again, { repositories: twoLeft });
  expect(model?.step).toBe("confirm");
  expect(model?.repositoryLabel).toBe("web (1)");
  expect(confirmedRunRequest(again, model, PROJECT)?.repositoryId).toBe(WEB_2);
});

test("a confirmation whose agent's or connection's label changed since Continue goes back to the choice, which shows the new label; the request holds IDs only", () => {
  const THIRD = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819303";
  const before = {
    activity: activity({
      agents: [agent({}), agent({ id: SECOND })],
    }),
    connections: sameConnections(THIRD),
  };
  const opened = chooseRunConnection(
    chooseRunAgent(openRunForm(IDLE_RUN_REQUEST, MINE), SECOND),
    THIRD,
  );
  const confirming = continueRunForm(opened, form(opened, before));
  const asked = form(confirming, before);
  expect(asked).toMatchObject({
    step: "confirm",
    agentLabel: "Builder (2)",
    connectionLabel: "Work (Codex) (2)",
  });
  expect(confirmedRunRequest(confirming, asked, PROJECT)).toEqual({
    projectId: PROJECT,
    agentId: SECOND,
    providerConnectionId: THIRD,
    inputMessageId: MINE,
    repositoryId: WEB,
  });
  const cases = [
    [
      // The older agent goes: the chosen one has no number now.
      { ...before, activity: activity({ agents: [agent({ id: SECOND })] }) },
      { agentLabel: "Builder", connectionLabel: "Work (Codex) (2)" },
    ],
    [
      // The older connection of the same provider was removed.
      {
        ...before,
        connections: connections({
          connections: before.connections.connections.filter(
            (connection) => connection.id !== OTHER_CONNECTION,
          ),
        }),
      },
      { agentLabel: "Builder (2)", connectionLabel: "Work (Codex)" },
    ],
  ] as const;
  for (const [after, labels] of cases) {
    const changed = form(confirming, after);
    expect(changed).toMatchObject({
      step: "choose",
      agentId: SECOND,
      connectionId: THIRD,
      ...labels,
    });
    expect(confirmedRunRequest(confirming, changed, PROJECT)).toBeNull();
    // Continue again confirms the labels shown now.
    const again = continueRunForm(confirming, changed);
    expect(form(again, after)).toMatchObject({ step: "confirm", ...labels });
  }
  // Disabling the older agent moves no number, so the confirmation stays.
  expect(
    form(confirming, {
      ...before,
      activity: activity({
        agents: [
          agent({ disabledAt: AT, grantableHere: false }),
          agent({ id: SECOND }),
        ],
      }),
    }),
  ).toMatchObject({ step: "confirm", agentLabel: "Builder (2)" });
});

test("exactly one linked repository is preselected; with none or several, no repository is, and the form can still continue", () => {
  const opened = openRunForm(IDLE_RUN_REQUEST, MINE);
  // One: preselected.
  expect(form(opened)?.repositoryId).toBe(WEB);
  expect(form(opened)?.repositoryLabel).toBe("web");
  // Several: none, until the person chooses.
  const several = form(opened, { repositories: twoLinked() });
  expect(several?.repositoryId).toBeNull();
  expect(several?.repositoryLabel).toBe(RUN_REQUEST_MESSAGES.noRepository);
  expect(several?.canContinue).toBe(true);
  // None linked here: no repository, and nothing blocks the run.
  const none = form(opened, {
    repositories: repositories({
      repositories: [repository({ linked: false })],
    }),
  });
  expect(none?.repositories).toEqual([]);
  expect(none?.repositoryId).toBeNull();
  expect(none?.problem).toBeUndefined();
  expect(none?.canContinue).toBe(true);
});

test("the person chooses a repository among several, or no repository although one is preselected, and the request carries that choice", () => {
  const opened = openRunForm(IDLE_RUN_REQUEST, MINE);
  const docs = chooseRunRepository(opened, DOCS);
  const withDocs = continueRunForm(
    docs,
    form(docs, { repositories: twoLinked() }),
  );
  const docsModel = form(withDocs, { repositories: twoLinked() });
  expect(docsModel?.step).toBe("confirm");
  expect(docsModel?.repositoryLabel).toBe("docs");
  expect(confirmedRunRequest(withDocs, docsModel, PROJECT)?.repositoryId).toBe(
    DOCS,
  );
  // A repository that is not offered is never chosen, and once the person
  // chose, the preselection no longer applies: none.
  expect(form(chooseRunRepository(opened, API))?.repositoryId).toBeNull();

  // No repository, although one is linked and preselected.
  const none = chooseRunRepository(opened, NO_REPOSITORY);
  expect(form(none)?.repositoryId).toBeNull();
  const confirmingNone = continueRunForm(none, form(none));
  expect(confirmingNone.repositoryChoice).toBe(NO_REPOSITORY);
  const noneModel = form(confirmingNone);
  expect(noneModel?.step).toBe("confirm");
  expect(noneModel?.repositoryLabel).toBe(RUN_REQUEST_MESSAGES.noRepository);
  expect(confirmedRunRequest(confirmingNone, noneModel, PROJECT)).toEqual({
    projectId: PROJECT,
    agentId: RUNNABLE,
    providerConnectionId: CONNECTION,
    inputMessageId: MINE,
    repositoryId: null,
  });
  // A repository linked meanwhile does not enter a run without one.
  const linkedMeanwhile = form(confirmingNone, { repositories: twoLinked() });
  expect(linkedMeanwhile?.step).toBe("confirm");
  expect(linkedMeanwhile?.repositoryId).toBeNull();
  // While a request waits, the choice does not change.
  const sending = { ...confirmingNone, sending: true };
  expect(chooseRunRepository(sending, WEB)).toBe(sending);
});

test("a chosen repository that is unlinked or removed is not sent: the choice falls back to No repository, never to another repository, and a confirmation goes back to the choice", () => {
  const opened = openRunForm(IDLE_RUN_REQUEST, MINE);
  // Chosen among two, then unlinked before Continue: "No repository", not
  // the one left, although one alone would be preselected.
  const docs = chooseRunRepository(opened, DOCS);
  expect(form(docs, { repositories: twoLinked() })?.repositoryId).toBe(DOCS);
  const unlinkedBefore = form(docs);
  expect(unlinkedBefore?.repositoryId).toBeNull();
  expect(unlinkedBefore?.repositoryLabel).toBe(
    RUN_REQUEST_MESSAGES.noRepository,
  );
  expect(unlinkedBefore?.repositoryFiles).toBeUndefined();
  // The same for the one repository, chosen while it was the only one.
  const web = chooseRunRepository(opened, WEB);
  expect(
    form(web, {
      repositories: repositories({
        repositories: [
          repository({ linked: false }),
          repository({ repositoryId: DOCS, name: "docs" }),
        ],
      }),
    })?.repositoryId,
  ).toBeNull();
  // Unlinked after Continue: back to the choice, with "No repository".
  const confirming = continueRunForm(
    docs,
    form(docs, { repositories: twoLinked() }),
  );
  expect(confirming.repositoryChoice).toBe(DOCS);
  const gone = form(confirming);
  expect(gone?.step).toBe("choose");
  expect(gone?.repositoryId).toBeNull();
  expect(confirmedRunRequest(confirming, gone, PROJECT)).toBeNull();
  // Choosing a repository there keeps the form at the choice: the person
  // continues to a new confirmation.
  const again = chooseRunRepository(confirming, WEB);
  expect(again.step).toBe("choose");
  const againModel = form(again);
  expect(againModel?.step).toBe("choose");
  expect(againModel?.repositoryId).toBe(WEB);
  expect(confirmedRunRequest(again, againModel, PROJECT)).toBeNull();
  // The preselected repository confirmed, then unlinked: back to the
  // choice, with no repository; none is put in its place.
  const preselected = continueRunForm(opened, form(opened));
  expect(preselected.repositoryChoice).toBe(WEB);
  const unlinked = form(preselected, {
    repositories: repositories({
      repositories: [repository({ linked: false })],
    }),
  });
  expect(unlinked?.step).toBe("choose");
  expect(unlinked?.repositoryId).toBeNull();
  expect(confirmedRunRequest(preselected, unlinked, PROJECT)).toBeNull();
  // Removed from the project: the same.
  const removed = form(preselected, {
    repositories: repositories({ repositories: [] }),
  });
  expect(removed?.step).toBe("choose");
  // The main process's refusal of a repository unlinked after the
  // confirmation has its own sentence.
  expect(
    describeRunResult({
      outcome: "refused",
      reason: "repository_not_linked",
      retryAfterMs: null,
    }),
  ).toBe(
    `${RUN_REQUEST_MESSAGES.notRequested} ${RUN_REFUSAL_MESSAGES.repository_not_linked}`,
  );
});

test("the controller sends the repository that the person chose", async () => {
  const fake = fakeAgents();
  let state = IDLE_RUN_REQUEST;
  const controller = createRunRequestController(
    fake.bridge,
    PROJECT,
    (next) => {
      state = next;
    },
  );
  controller.start();
  const shown = () => form(state, { repositories: twoLinked() });
  controller.open(MINE);
  controller.chooseRepository(DOCS);
  controller.continue(shown());
  controller.confirm(shown());
  expect(fake.calls.map((call) => call.repositoryId)).toEqual([DOCS]);
  fake.answers[0]?.resolve({ outcome: "ok", runId: RUN });
  await settle();
  // The next form starts without a choice: the preselection again.
  controller.open(MINE);
  expect(state.repositoryChoice).toBeNull();
});

test("another message's form starts without the repository chosen in the open one", () => {
  const MORE = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192d3";
  const messages = [...MESSAGES, message({ id: MORE, seq: 3 })];
  const shown = (state: RunRequestState) =>
    describeRunForm(
      state,
      messages,
      activity(),
      connections(),
      repositories(),
      PROJECT,
    );
  const none = chooseRunRepository(
    openRunForm(IDLE_RUN_REQUEST, MINE),
    NO_REPOSITORY,
  );
  expect(shown(none)?.repositoryId).toBeNull();
  const other = openRunForm(none, MORE);
  expect(other.repositoryChoice).toBeNull();
  // The one linked repository is preselected again.
  expect(shown(other)?.messageId).toBe(MORE);
  expect(shown(other)?.repositoryId).toBe(WEB);
});

test("repositories that cannot be read say so, and a run without a repository can still be requested", () => {
  const failed = {
    ...repositories({ repositories: [] }),
    status: "unavailable",
    problem: "not_found",
  } as ProjectRepositoriesView;
  const opened = openRunForm(IDLE_RUN_REQUEST, MINE);
  for (const source of [failed, "unavailable"] as const) {
    const model = form(opened, { repositories: source });
    expect(model?.problem).toBeUndefined();
    expect(model?.repositories).toEqual([]);
    expect(model?.repositoryId).toBeNull();
    expect(model?.repositoryHint).toBe(
      RUN_REQUEST_MESSAGES.repositoriesUnavailable,
    );
    expect(model?.canContinue).toBe(true);
    const confirming = continueRunForm(opened, model);
    expect(
      confirmedRunRequest(
        confirming,
        form(confirming, { repositories: source }),
        PROJECT,
      )?.repositoryId,
    ).toBeNull();
  }
  // What was read before stays offered with the usual hint.
  expect(
    form(opened, {
      repositories: {
        ...repositories(),
        status: "unavailable",
        problem: "unavailable",
      } as ProjectRepositoriesView,
    })?.repositoryHint,
  ).toBe(RUN_REQUEST_MESSAGES.repositoryHint);
  expect(form(opened)?.repositoryHint).toBe(
    RUN_REQUEST_MESSAGES.repositoryHint,
  );
  // A project that has no repository is read, not unreadable.
  expect(
    form(opened, { repositories: repositories({ repositories: [] }) })
      ?.repositoryHint,
  ).toBe(RUN_REQUEST_MESSAGES.repositoryHint);

  // A refused subscription becomes "unavailable"; a later state replaces
  // it.
  const seen: RunRepositoriesSource[] = [];
  let deliver: ((state: ProjectRepositoriesView) => void) | undefined;
  let refuse: (() => void) | undefined;
  const stopped: string[] = [];
  const stop = followRunRepositories(
    {
      subscribeState: (listener, onError) => {
        deliver = listener;
        refuse = onError;
        return () => stopped.push("stop");
      },
    },
    (source) => seen.push(source),
  );
  refuse?.();
  deliver?.(repositories());
  expect(seen).toEqual(["unavailable", repositories()]);
  stop();
  expect(stopped).toEqual(["stop"]);
});

test("while a repository is chosen, the form and the confirmation say that the names of its files and folders are sent if the agent may read it", () => {
  const opened = openRunForm(IDLE_RUN_REQUEST, MINE);
  expect(form(opened)?.repositoryFiles).toBe(
    RUN_REQUEST_MESSAGES.repositoryFiles,
  );
  const confirming = continueRunForm(opened, form(opened));
  expect(form(confirming)?.step).toBe("confirm");
  expect(form(confirming)?.repositoryFiles).toBe(
    RUN_REQUEST_MESSAGES.repositoryFiles,
  );
  // None chosen, or none preselected: nothing is said.
  expect(
    form(chooseRunRepository(opened, NO_REPOSITORY))?.repositoryFiles,
  ).toBeUndefined();
  expect(
    form(opened, { repositories: twoLinked() })?.repositoryFiles,
  ).toBeUndefined();
});

test("the one linked repository is not preselected while its folder is not in this device's list, as after every start, and the form says how to use it", () => {
  const opened = openRunForm(IDLE_RUN_REQUEST, MINE);
  const source = repositories({
    repositories: [repository({ mountId: null })],
  });
  const model = form(opened, { repositories: source });
  // It stays in the form, and the person can go on without it.
  expect(model?.repositories.map((choice) => choice.label)).toEqual(["web"]);
  expect(model?.repositoryId).toBeNull();
  expect(model?.repositoryLabel).toBe(RUN_REQUEST_MESSAGES.noRepository);
  expect(model?.canContinue).toBe(true);
  expect(model?.repositoryNotMounted).toBe(
    RUN_REQUEST_MESSAGES.repositoriesNotMounted,
  );
  for (const text of [
    RUN_REQUEST_MESSAGES.repositoriesNotMounted,
    RUN_REQUEST_MESSAGES.repositoryNotMounted,
  ]) {
    // The words of the Repositories panel for the same state.
    expect(text).toContain("not in the list of this device's repositories");
    expect(text).toContain('"Add a repository"');
  }
  // Once the folder is added, the repository is preselected as before.
  const added = form(opened);
  expect(added?.repositoryId).toBe(WEB);
  expect(added?.repositoryNotMounted).toBeUndefined();
  // A person who chose "No repository" is told nothing about it.
  expect(
    form(chooseRunRepository(opened, NO_REPOSITORY), { repositories: source })
      ?.repositoryNotMounted,
  ).toBeUndefined();
});

test("a chosen repository whose folder is not in this device's list can be requested, and the form and the confirmation say that the run goes without it", () => {
  const opened = openRunForm(IDLE_RUN_REQUEST, MINE);
  const source = repositories({
    repositories: [
      repository({}),
      repository({ repositoryId: DOCS, name: "docs", mountId: null }),
    ],
  });
  // Before a choice, the form says that such a repository is offered.
  expect(form(opened, { repositories: source })).toMatchObject({
    repositoryId: null,
    repositoryNotMounted: RUN_REQUEST_MESSAGES.repositoriesNotMounted,
  });
  const web = chooseRunRepository(opened, WEB);
  expect(form(web, { repositories: source })).toMatchObject({
    repositoryId: WEB,
    repositoryNotMounted: undefined,
  });
  const docs = chooseRunRepository(opened, DOCS);
  const model = form(docs, { repositories: source });
  expect(model).toMatchObject({
    repositoryId: DOCS,
    repositoryNotMounted: RUN_REQUEST_MESSAGES.repositoryNotMounted,
    // The folder may be added before the run starts.
    repositoryFiles: RUN_REQUEST_MESSAGES.repositoryFiles,
    canContinue: true,
  });
  const confirming = continueRunForm(docs, model);
  const confirmation = form(confirming, { repositories: source });
  expect(confirmation?.step).toBe("confirm");
  expect(confirmation?.repositoryNotMounted).toBe(
    RUN_REQUEST_MESSAGES.repositoryNotMounted,
  );
  expect(
    confirmedRunRequest(confirming, confirmation, PROJECT)?.repositoryId,
  ).toBe(DOCS);
  // A folder that leaves the list after Continue shows there too.
  const confirmingWeb = continueRunForm(web, form(web));
  expect(form(confirmingWeb)?.repositoryNotMounted).toBeUndefined();
  expect(
    form(confirmingWeb, {
      repositories: repositories({
        repositories: [repository({ mountId: null })],
      }),
    }),
  ).toMatchObject({
    step: "confirm",
    repositoryNotMounted: RUN_REQUEST_MESSAGES.repositoryNotMounted,
  });
});

test("every answer has one sentence; the waits say how long, and an uncertain answer says that the run may have been created", () => {
  expect(describeRunResult({ outcome: "ok", runId: RUN })).toBe(
    RUN_REQUEST_MESSAGES.requested,
  );
  expect(describeRunResult({ outcome: "unknown" })).toBe(
    RUN_REQUEST_MESSAGES.unknown,
  );
  expect(RUN_REQUEST_MESSAGES.unknown).toContain("may have been");
  // Nothing promises that the run will run.
  for (const text of [
    RUN_REQUEST_MESSAGES.requested,
    RUN_REQUEST_MESSAGES.note,
    RUN_REQUEST_MESSAGES.confirmText,
  ]) {
    expect(text).not.toMatch(/\bwill (run|start|execute)\b/i);
  }
  expect(RUN_REQUEST_MESSAGES.note).toContain("does not start it");
  // The supervisor takes up only the runs of the open project.
  expect(RUN_REQUEST_MESSAGES.note).toContain(
    "only while this project is open here",
  );
  // The note names no AI provider and calls none unsupported: a run of a
  // Claude connection (#30) and one of a Codex connection (#31) run on this
  // device, and a run of a kind without an executor fails with its own
  // reason.
  expect(RUN_REQUEST_MESSAGES.note).not.toMatch(/\b(Claude|Codex)\b/u);
  expect(RUN_REQUEST_MESSAGES.note).not.toContain("does not support");
  expect(RUN_REQUEST_MESSAGES.note).toContain(
    'cannot carry out fails with a reason on the "Agents" tab',
  );
  expect(Object.keys(RUN_REFUSAL_MESSAGES).sort()).toEqual(
    [...RUN_REQUEST_REFUSALS].sort(),
  );
  const sentences = new Set<string>();
  for (const reason of RUN_REQUEST_REFUSALS) {
    const wait =
      reason === "too_soon" ||
      reason === "rate_limited" ||
      reason === "run_daily_limit";
    const text = describeRunResult({
      outcome: "refused",
      reason,
      retryAfterMs: wait ? 3 * 60 * 60 * 1000 : null,
    } as RunRequestResult);
    expect(text.startsWith(`${RUN_REQUEST_MESSAGES.notRequested} `)).toBe(true);
    if (wait) {
      expect(text, reason).toContain("Try again in 3 hours.");
    }
    sentences.add(text);
  }
  // Each refusal has its own sentence.
  expect(sentences.size).toBe(RUN_REQUEST_REFUSALS.length);
  expect(
    describeRunResult({
      outcome: "refused",
      reason: "run_limit",
      retryAfterMs: null,
    }),
  ).toContain("unfinished runs");
  expect(
    describeRunResult({
      outcome: "refused",
      reason: "run_daily_limit",
      retryAfterMs: 90_000,
    }),
  ).toBe(
    `${RUN_REQUEST_MESSAGES.notRequested} The agent got as many new runs in 24 hours as it may get (100). Try again in 2 minutes.`,
  );
  // The server's 404 also answers for the project: an unknown project, or
  // an account that is not or no longer a member of its workspace.
  expect(RUN_REFUSAL_MESSAGES.not_found).toContain(
    "did not find the project for your account",
  );
  expect(RUN_REFUSAL_MESSAGES.not_found).toContain("not or no longer a member");
  // A kept outcome has no run ID and says the same.
  expect(describeRunResult({ outcome: "ok" })).toBe(
    RUN_REQUEST_MESSAGES.requested,
  );
});

test("the sentence after a request stays true when the run has gone on, because it can show until the next request and on a later visit", () => {
  for (const result of [
    { outcome: "ok", runId: RUN },
    // The outcome that the main process kept, possibly for hours.
    { outcome: "ok" },
  ] as const) {
    // It names no state of the run, which only the agent activity follows.
    expect(describeRunResult(result)).toBe(
      'The run was requested. Its state shows on the "Agents" tab.',
    );
  }
});

/** A bridge whose answers the test gives. */
function fakeAgents() {
  const calls: RunRequestView[] = [];
  const answers: {
    resolve: (result: RunRequestResult) => void;
    reject: (error: unknown) => void;
  }[] = [];
  /** The project of each take, and its answer. */
  const takes: string[] = [];
  const taken: {
    resolve: (outcome: RunRequestOutcome | null) => void;
    reject: (error: unknown) => void;
  }[] = [];
  return {
    calls,
    answers,
    takes,
    taken,
    bridge: {
      requestRun: (request: RunRequestView) => {
        calls.push(request);
        return new Promise<RunRequestResult>((resolve, reject) => {
          answers.push({ resolve, reject });
        });
      },
      takeRunRequestOutcome: (projectId: string) => {
        takes.push(projectId);
        return new Promise<RunRequestOutcome | null>((resolve, reject) => {
          taken.push({ resolve, reject });
        });
      },
    },
  };
}

async function settle(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await Promise.resolve();
  }
}

/**
 * A started controller whose state the test reads, with its form for the
 * project. Nothing is kept for the project.
 */
function controlled() {
  const fake = fakeAgents();
  let state = IDLE_RUN_REQUEST;
  const controller = createRunRequestController(
    fake.bridge,
    PROJECT,
    (next) => {
      state = next;
    },
  );
  const stop = controller.start();
  fake.taken[0]?.resolve(null);
  return {
    fake,
    controller,
    stop,
    state: () => state,
    form: () => form(state),
  };
}

test("the confirmation sends the request once; while it waits, nothing else changes or is sent; the answer closes the form with its sentence", async () => {
  const c = controlled();
  c.controller.open(MINE);
  // Nothing is sent from the choice.
  c.controller.confirm(c.form());
  expect(c.fake.calls).toEqual([]);
  c.controller.continue(c.form());
  const shown = c.form();
  c.controller.confirm(shown);
  // A second press, and every other action, while it waits.
  c.controller.confirm(shown);
  c.controller.cancel(shown);
  c.controller.close();
  c.controller.open(MINE);
  c.controller.chooseAgent(SECOND);
  expect(c.fake.calls).toEqual([
    {
      projectId: PROJECT,
      agentId: RUNNABLE,
      providerConnectionId: CONNECTION,
      inputMessageId: MINE,
      repositoryId: WEB,
    },
  ]);
  expect(c.state().sending).toBe(true);
  expect(c.form()?.canContinue).toBe(false);

  c.fake.answers[0]?.resolve({ outcome: "ok", runId: RUN });
  await settle();
  expect(c.state().notice).toBe(RUN_REQUEST_MESSAGES.requested);
  expect(c.form()).toBeNull();
  expect(c.state().focus).toBe("notice");
  expect(c.fake.calls).toHaveLength(1);
});

test("a confirmed request that waits keeps its confirmation when a label in it changes; nothing more is sent, and the answer closes the form", async () => {
  const c = controlled();
  c.controller.open(MINE);
  c.controller.continue(c.form());
  c.controller.confirm(c.form());
  const [claude, codex] = connections().connections;
  // Meanwhile each of the three gets a second one with the same name.
  const waiting = form(c.state(), {
    activity: activity({ agents: [agent({}), agent({ id: SECOND })] }),
    connections: connections({
      connections: [
        claude!,
        { ...codex!, kind: "claude", label: claude!.label },
      ],
    }),
    repositories: repositories({
      repositories: [
        repository({}),
        repository({ repositoryId: DOCS, linked: false }),
      ],
    }),
  });
  expect(waiting).toMatchObject({
    step: "confirm",
    sending: true,
    agentId: RUNNABLE,
    agentLabel: "Builder (1)",
    connectionId: CONNECTION,
    connectionLabel: "Work laptop (Claude) (1)",
    repositoryId: WEB,
    repositoryLabel: "web (1)",
  });
  c.controller.confirm(waiting);
  expect(c.fake.calls).toHaveLength(1);

  c.fake.answers[0]?.resolve({ outcome: "ok", runId: RUN });
  await settle();
  expect(c.form()).toBeNull();
  expect(c.state().notice).toBe(RUN_REQUEST_MESSAGES.requested);
});

test("an uncertain answer and a rejected call say that the run may have been created, and nothing is sent again", async () => {
  for (const settleWith of [
    (answer: { resolve: (r: RunRequestResult) => void }) =>
      answer.resolve({ outcome: "unknown" }),
    (answer: { reject: (error: unknown) => void }) =>
      answer.reject(new Error("lost")),
  ]) {
    const c = controlled();
    c.controller.open(MINE);
    c.controller.continue(c.form());
    c.controller.confirm(c.form());
    settleWith(c.fake.answers[0]!);
    await settle();
    expect(c.state().notice).toBe(RUN_REQUEST_MESSAGES.unknown);
    expect(c.state().sending).toBe(false);
    await settle();
    expect(c.fake.calls).toHaveLength(1);
  }
});

test("a refusal closes the form with its sentence, and only a new confirmation sends again", async () => {
  const c = controlled();
  c.controller.open(MINE);
  c.controller.continue(c.form());
  c.controller.confirm(c.form());
  c.fake.answers[0]?.resolve({
    outcome: "refused",
    reason: "run_limit",
    retryAfterMs: null,
  });
  await settle();
  expect(c.state().notice).toBe(
    `${RUN_REQUEST_MESSAGES.notRequested} ${RUN_REFUSAL_MESSAGES.run_limit}`,
  );
  expect(c.fake.calls).toHaveLength(1);
  // The person asks again: open, continue, and confirm once more.
  c.controller.open(MINE);
  expect(c.state().notice).toBe(
    `${RUN_REQUEST_MESSAGES.notRequested} ${RUN_REFUSAL_MESSAGES.run_limit}`,
  );
  c.controller.continue(c.form());
  c.controller.confirm(c.form());
  expect(c.fake.calls).toHaveLength(2);
});

test("an answer after the screen stopped changes nothing, and stays in the main process for the next screen", async () => {
  const c = controlled();
  c.controller.open(MINE);
  c.controller.continue(c.form());
  c.controller.confirm(c.form());
  const before = c.state();
  c.stop();
  c.fake.answers[0]?.resolve({ outcome: "ok", runId: RUN });
  await settle();
  expect(c.state()).toBe(before);
  // Not taken: the next screen of the project shows it.
  expect(c.fake.takes).toEqual([PROJECT]);
});

test("React's development mode stops and starts the controller again, and an answer still shows (StrictMode)", async () => {
  const fake = fakeAgents();
  let state = IDLE_RUN_REQUEST;
  const controller = createRunRequestController(
    fake.bridge,
    PROJECT,
    (next) => {
      state = next;
    },
  );
  // The effect, its cleanup, and the effect again, with the same controller.
  const stopFirst = controller.start();
  stopFirst();
  const stop = controller.start();
  // The kept outcome is asked for once, and its answer still shows.
  expect(fake.takes).toEqual([PROJECT]);
  fake.taken[0]?.resolve({ outcome: "unknown" });
  await settle();
  expect(state.notice).toBe(RUN_REQUEST_MESSAGES.unknown);

  controller.open(MINE);
  controller.continue(form(state));
  controller.confirm(form(state));
  fake.answers[0]?.resolve({ outcome: "ok", runId: RUN });
  await settle();
  expect(state.notice).toBe(RUN_REQUEST_MESSAGES.requested);
  expect(state.sending).toBe(false);
  expect(form(state)).toBeNull();
  stop();
});

test("the first start shows the outcome that the main process kept for the project once, without moving the focus", async () => {
  const fake = fakeAgents();
  let state = IDLE_RUN_REQUEST;
  const controller = createRunRequestController(
    fake.bridge,
    PROJECT,
    (next) => {
      state = next;
    },
  );
  // Nothing is asked before the screen shows.
  expect(fake.takes).toEqual([]);
  const stop = controller.start();
  expect(fake.takes).toEqual([PROJECT]);
  // The person opened a form and cancelled it meanwhile: the focus went
  // back to the message's action, and the kept outcome does not move it.
  controller.open(MINE);
  controller.cancel(form(state));
  expect(state.focus).toBe("trigger");
  fake.taken[0]?.resolve({
    outcome: "refused",
    reason: "run_daily_limit",
    retryAfterMs: 90_000,
  });
  await settle();
  expect(state.notice).toBe(
    `${RUN_REQUEST_MESSAGES.notRequested} ${RUN_REFUSAL_MESSAGES.run_daily_limit("2 minutes")}`,
  );
  expect(state.focus).toBeNull();
  // Started again, it does not ask again.
  stop();
  controller.start();
  expect(fake.takes).toEqual([PROJECT]);
});

test("a kept outcome that arrives after the screen stopped, nothing kept, or a failed take changes nothing", async () => {
  const cases: [boolean, (fake: ReturnType<typeof fakeAgents>) => void][] = [
    [true, (fake) => fake.taken[0]?.resolve({ outcome: "unknown" })],
    [false, (fake) => fake.taken[0]?.resolve(null)],
    [false, (fake) => fake.taken[0]?.reject(new Error("lost"))],
  ];
  for (const [stopFirst, finish] of cases) {
    const fake = fakeAgents();
    const states: RunRequestState[] = [];
    const controller = createRunRequestController(
      fake.bridge,
      PROJECT,
      (next) => states.push(next),
    );
    const stop = controller.start();
    if (stopFirst) {
      stop();
    }
    finish(fake);
    await settle();
    expect(states).toEqual([]);
  }
});

test("a kept outcome never replaces the wait of a request of the screen itself", () => {
  const sending = { ...IDLE_RUN_REQUEST, messageId: MINE, sending: true };
  expect(showKeptRunOutcome(sending, { outcome: "unknown" })).toBe(sending);
  const open = {
    ...openRunForm(IDLE_RUN_REQUEST, MINE),
    focus: "notice" as const,
  };
  expect(showKeptRunOutcome(open, { outcome: "ok" })).toEqual({
    ...open,
    notice: RUN_REQUEST_MESSAGES.requested,
    focus: null,
  });
});

test("an answer that the screen showed is taken from the main process, except a refusal of the main process's own checks, which it never keeps", async () => {
  const cases: [RunRequestResult, boolean][] = [
    [{ outcome: "ok", runId: RUN }, true],
    [{ outcome: "unknown" }, true],
    [{ outcome: "refused", reason: "run_limit", retryAfterMs: null }, true],
    [{ outcome: "refused", reason: "not_signed_in", retryAfterMs: null }, true],
    [{ outcome: "refused", reason: "busy", retryAfterMs: null }, false],
    [
      { outcome: "refused", reason: "message_not_found", retryAfterMs: null },
      false,
    ],
  ];
  for (const [result, takes] of cases) {
    const c = controlled();
    c.controller.open(MINE);
    c.controller.continue(c.form());
    c.controller.confirm(c.form());
    c.fake.answers[0]?.resolve(result);
    await settle();
    expect(c.state().notice, JSON.stringify(result)).toBe(
      describeRunResult(result),
    );
    // The first take is the start's.
    expect(c.fake.takes, JSON.stringify(result)).toEqual(
      takes ? [PROJECT, PROJECT] : [PROJECT],
    );
    // What that take answers changes nothing on the screen.
    const shown = c.state();
    c.fake.taken[1]?.resolve({ outcome: "unknown" });
    await settle();
    expect(c.state()).toBe(shown);
  }
  // A rejected call is not taken: what the main process kept shows on the
  // next screen.
  const c = controlled();
  c.controller.open(MINE);
  c.controller.continue(c.form());
  c.controller.confirm(c.form());
  c.fake.answers[0]?.reject(new Error("lost"));
  await settle();
  expect(c.fake.takes).toEqual([PROJECT]);
});
