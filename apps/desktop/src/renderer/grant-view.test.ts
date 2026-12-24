import { CAPABILITY_RISK } from "@mymandev/permissions/capabilities";
import {
  CAPABILITIES,
  GRANT_LIFETIME_SECONDS,
  GRANT_ROUTE_ERRORS,
  SHELL_GRANT_MAX_LIFETIME_SECONDS,
} from "@mymandev/protocol";
import { afterEach, expect, test, vi } from "vitest";
import type {
  AgentActivityView,
  AgentGrantsResult,
  AgentView,
  ConnectionStatus,
  GrantCapabilityResult,
  GrantsView,
  GrantView,
  ProjectRepositoriesView,
  ProviderConnectionListView,
  RevokeGrantResult,
} from "../shared/ipc-contract.ts";
import {
  AGENT_GRANTS_READ_PROBLEMS,
  GRANT_CAPABILITY_REFUSALS,
  REVOKE_GRANT_REFUSALS,
} from "../shared/ipc-contract.ts";
import { agentTimeFormat } from "./agent-view.ts";
import {
  AGENT_GRANTS_PROBLEM_MESSAGES,
  AGENT_GRANTS_WAIT_MS,
  agentGrantsToRead,
  askConfirmation,
  bundleableCapabilities,
  changeGrantForm,
  confirmedGrantOf,
  CONNECTION_PROBLEM_MESSAGES,
  createGrantActions,
  describeGrantResult,
  describeGrantSection,
  describeRevokeResult,
  endConfirmation,
  endHiddenConfirmation,
  EXPIRY_CHOICES,
  expiryChoices,
  focusAfterConfirmation,
  followAgentGrants,
  followGrantConnections,
  GRANT_MESSAGES,
  GRANT_REFUSAL_MESSAGES,
  GRANT_RESULT_MESSAGES,
  grantRequestOf,
  IDLE_GRANT_ACTIONS,
  INITIAL_CAPABILITY,
  INITIAL_GRANT_FORM,
  missingShellGitCapabilities,
  missingShellGitCapabilitiesIn,
  nextAgentGrantExpiry,
  NO_AGENT_GRANTS,
  NO_EXPIRY_ID,
  OFFERED_CAPABILITIES,
  preselectableCapabilities,
  proposedExpiryId,
  grantConnectionsView,
  REVOKE_REFUSAL_MESSAGES,
  submitGrant,
  type ConnectionsPanelView,
  type GrantActionsView,
  type GrantFormState,
  type GrantFormView,
  type GrantSectionInput,
  type AgentGrantsChange,
  type AgentGrantsPanelView,
  type GrantSectionView,
  type GrantsPanelView,
} from "./grant-view.ts";
import type { ProjectRepositoriesPanelView } from "./project-repositories-view.ts";
import {
  describeCapability,
  HIGHEST_RISK_CONFIRMATIONS,
  REPOSITORY_PROVIDER_STATEMENT,
  REPOSITORY_READ_STATEMENT,
  RISK_LABELS,
  SHELL_PROPOSED_LIFETIME_SECONDS,
  SHELL_STATEMENTS,
  shellGitStatement,
} from "./permission-view.ts";
import {
  runConnections,
  runnableAgents,
  runRepositories,
} from "./run-request-view.ts";

afterEach(() => {
  vi.doUnmock("@mymandev/permissions/capabilities");
  vi.resetModules();
});

const PROJECT = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192e1";
const WORKSPACE = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a1";
const HERE = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192f1";
const SECOND = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192f2";
const ELSEWHERE = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192f3";
const THEIRS = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192f4";
const WEB = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819201";
const API = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819202";
const CONNECTION = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819301";
const GRANT_1 = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819401";
const GRANT_2 = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819402";
const GRANT_3 = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819403";
const AT = "2026-11-24T10:00:00.000Z";
const NOW = Date.parse("2026-11-24T12:00:00.000Z");
const FORMAT = agentTimeFormat({ locale: "en-US", timeZone: "UTC" });

function agent(
  id: string,
  name: string,
  flags: Partial<
    Pick<AgentView, "ownedByMe" | "grantableHere" | "hostedElsewhere">
  > = {},
): AgentView {
  return {
    id,
    name,
    ownerName: "Ada",
    disabledAt: null,
    ownedByMe: flags.ownedByMe ?? false,
    grantableHere: flags.grantableHere ?? false,
    hostedElsewhere: flags.hostedElsewhere ?? false,
  };
}

function agentsState(agents: readonly AgentView[]): AgentActivityView {
  return {
    status: "ready",
    revision: 1,
    workspaceId: WORKSPACE,
    projectId: PROJECT,
    agents,
    unfinishedRuns: [],
    moreUnfinishedRuns: 0,
    finishedRuns: [],
  };
}

const REPOSITORIES: ProjectRepositoriesView = {
  status: "ready",
  revision: 1,
  workspaceId: WORKSPACE,
  projectId: PROJECT,
  links: "ready",
  repositories: [
    {
      repositoryId: WEB,
      name: "web",
      linked: false,
      mountId: null,
      removable: true,
    },
    {
      repositoryId: API,
      name: "api",
      linked: false,
      mountId: null,
      removable: true,
    },
  ],
};

function grant(id: string, overrides: Partial<GrantView> = {}): GrantView {
  return {
    id,
    agentId: HERE,
    capability: "repo.read",
    repositoryId: WEB,
    providerConnectionId: null,
    createdAt: AT,
    expiresAt: null,
    expired: false,
    ...overrides,
  };
}

function grantsState(grants: readonly GrantView[], usable = true): GrantsView {
  return { revision: 1, projectId: PROJECT, usable, grants };
}

const CONNECTIONS: ConnectionsPanelView = {
  kind: "known",
  result: {
    outcome: "ok",
    connections: [{ id: CONNECTION, kind: "claude", label: "Work laptop" }],
  },
};

function input(overrides: Partial<GrantSectionInput> = {}): GrantSectionInput {
  return {
    agents: {
      kind: "known",
      state: agentsState([
        agent(HERE, "Builder", { ownedByMe: true, grantableHere: true }),
        agent(SECOND, "Reviewer", { ownedByMe: true, grantableHere: true }),
        agent(ELSEWHERE, "Laptop agent", {
          ownedByMe: true,
          hostedElsewhere: true,
        }),
        agent(THEIRS, "Their agent"),
      ]),
    },
    repositories: { kind: "known", state: REPOSITORIES },
    grants: { kind: "known", state: grantsState([]) },
    agentGrants: NO_AGENT_GRANTS,
    connections: CONNECTIONS,
    form: INITIAL_GRANT_FORM,
    now: NOW,
    timeFormat: FORMAT,
    ...overrides,
  };
}

function formOf(view: GrantSectionView) {
  if (view.kind !== "form" || view.form === null) {
    throw new Error("no form");
  }
  return view.form;
}

/** The form with the shell chosen on `web`, and the proposed expiry. */
const SHELL_FORM: GrantFormState = {
  ...INITIAL_GRANT_FORM,
  capability: "terminal.execute",
  scopeId: WEB,
};

function grantsOf(...grants: GrantView[]): GrantsPanelView {
  return { kind: "known", state: grantsState(grants) };
}

/** The form after "Grant" asked for the confirmation of what `form` shows. */
function confirming(
  state: GrantFormState,
  overrides: Partial<GrantSectionInput> = {},
): { readonly state: GrantFormState; readonly form: GrantFormView } {
  const shown = formOf(
    describeGrantSection(input({ ...overrides, form: state })),
  );
  const submission = submitGrant(shown);
  if (submission.kind !== "confirm") {
    throw new Error(`"Grant" did not ask for the confirmation`);
  }
  const next = askConfirmation(state, submission.pending);
  return {
    state: next,
    form: formOf(describeGrantSection(input({ ...overrides, form: next }))),
  };
}

test("the form offers every capability, the standard ones first and terminal.execute last, each with its risk label from CAPABILITY_RISK", () => {
  expect([...OFFERED_CAPABILITIES].sort()).toEqual([...CAPABILITIES].sort());
  expect(OFFERED_CAPABILITIES.at(-1)).toBe("terminal.execute");
  const form = formOf(describeGrantSection(input()));
  expect(form.capabilities).toEqual(
    OFFERED_CAPABILITIES.map((capability) => ({
      capability,
      riskLabel: RISK_LABELS[CAPABILITY_RISK[capability]],
    })),
  );
  expect(
    form.capabilities
      .filter((choice) => choice.riskLabel === RISK_LABELS.highest)
      .map((choice) => choice.capability),
  ).toEqual(["terminal.execute"]);
  // A standard capability: its label and what it allows, and no step of
  // its own.
  expect(form).toMatchObject({
    capability: "repo.read",
    risk: "standard",
    riskLabel: "Standard risk",
    meaning: "Read the files of the repository.",
    details: [],
    needsConfirmation: false,
    confirmation: undefined,
  });

  // The shell: the highest risk, what it allows, and what a shell can do.
  const shell = formOf(describeGrantSection(input({ form: SHELL_FORM })));
  expect(shell).toMatchObject({
    capability: "terminal.execute",
    risk: "highest",
    riskLabel: "Highest risk",
    meaning: "Run a shell that starts in the repository.",
    details: SHELL_STATEMENTS,
    statements: [REPOSITORY_READ_STATEMENT],
    scopeKind: "repository",
    needsConfirmation: true,
    confirmation: undefined,
  });
});

test("terminal.execute is never preselected and never bundled: the form starts with, and falls back to, a capability that may be preselected", () => {
  expect(preselectableCapabilities(OFFERED_CAPABILITIES)).toEqual(
    OFFERED_CAPABILITIES.filter(
      (capability) => capability !== "terminal.execute",
    ),
  );
  expect(bundleableCapabilities(OFFERED_CAPABILITIES)).not.toContain(
    "terminal.execute",
  );
  expect(bundleableCapabilities(CAPABILITIES)).toEqual(
    CAPABILITIES.filter((capability) => capability !== "terminal.execute"),
  );
  expect(INITIAL_CAPABILITY).toBe("repo.read");
  expect(describeCapability(INITIAL_CAPABILITY).mayBePreselected).toBe(true);
  expect(INITIAL_GRANT_FORM).toEqual({
    agentId: null,
    capability: "repo.read",
    scopeId: null,
    expiryId: null,
    confirming: null,
  });
  expect(formOf(describeGrantSection(input())).capability).toBe("repo.read");
  // A form state that names no offered capability falls back to the first
  // one that may be preselected, never to the shell.
  const unknown = formOf(
    describeGrantSection(
      input({
        form: {
          ...INITIAL_GRANT_FORM,
          capability: "repo.admin" as unknown as "repo.read",
        },
      }),
    ),
  );
  expect(unknown.capability).toBe(INITIAL_CAPABILITY);
});

test("what the form may preselect or bundle follows CAPABILITY_RISK, not a list of its own", async () => {
  vi.resetModules();
  vi.doMock("@mymandev/permissions/capabilities", async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@mymandev/permissions/capabilities")
      >();
    return {
      ...actual,
      CAPABILITY_RISK: Object.freeze({
        ...actual.CAPABILITY_RISK,
        "repo.read": "highest",
      }),
    };
  });
  const model = await import("./grant-view.ts");

  expect(model.INITIAL_CAPABILITY).toBe("repo.write");
  expect(model.OFFERED_CAPABILITIES.slice(-2)).toEqual([
    "repo.read",
    "terminal.execute",
  ]);
  expect(
    model.preselectableCapabilities(model.OFFERED_CAPABILITIES),
  ).not.toContain("repo.read");
  expect(
    model.bundleableCapabilities(model.OFFERED_CAPABILITIES),
  ).not.toContain("repo.read");
  // A capability labelled highest needs the confirmation step too.
  const form = formOf(
    model.describeGrantSection(
      input({
        form: {
          ...model.INITIAL_GRANT_FORM,
          capability: "repo.read",
          scopeId: WEB,
        },
      }),
    ),
  );
  expect(form.needsConfirmation).toBe(true);
  expect(model.submitGrant(form).kind).toBe("confirm");
});

test("each expiry lies within the protocol's bounds, the shell's included, and the shell is offered none without an expiry", () => {
  for (const choice of EXPIRY_CHOICES) {
    if (choice.seconds !== null) {
      expect(choice.seconds).toBeGreaterThanOrEqual(GRANT_LIFETIME_SECONDS.min);
      expect(choice.seconds).toBeLessThanOrEqual(
        SHELL_GRANT_MAX_LIFETIME_SECONDS,
      );
      expect(Number.isInteger(choice.seconds)).toBe(true);
    }
  }
  expect(EXPIRY_CHOICES[0]?.seconds).toBeNull();
  expect(expiryChoices("repo.read")).toEqual(EXPIRY_CHOICES);
  expect(
    expiryChoices("terminal.execute").map((choice) => choice.seconds),
  ).toEqual([3_600, 86_400, 604_800, 2_592_000]);
  expect(new Set(EXPIRY_CHOICES.map((choice) => choice.id)).size).toBe(
    EXPIRY_CHOICES.length,
  );
  expect(
    expiryChoices("terminal.execute").every(
      (choice) =>
        choice.seconds !== null &&
        choice.seconds >= GRANT_LIFETIME_SECONDS.min &&
        choice.seconds <= SHELL_GRANT_MAX_LIFETIME_SECONDS,
    ),
  ).toBe(true);
});

test("the shell is proposed an expiry of 24 hours, which the person can change but not remove; the other capabilities keep an optional expiry and are proposed none", () => {
  expect(proposedExpiryId("terminal.execute")).toBe("day");
  expect(EXPIRY_CHOICES.find((choice) => choice.id === "day")?.seconds).toBe(
    SHELL_PROPOSED_LIFETIME_SECONDS,
  );
  for (const capability of CAPABILITIES) {
    if (capability !== "terminal.execute") {
      expect(proposedExpiryId(capability), capability).toBe(NO_EXPIRY_ID);
      expect(
        formOf(
          describeGrantSection(
            input({ form: { ...INITIAL_GRANT_FORM, capability } }),
          ),
        ).expiryId,
      ).toBe(NO_EXPIRY_ID);
    }
  }
  expect(NO_EXPIRY_ID).toBe(EXPIRY_CHOICES[0]?.id);

  // The shell: the proposed day, no choice without an expiry, and a note.
  const shell = formOf(describeGrantSection(input({ form: SHELL_FORM })));
  expect(shell.expiryId).toBe("day");
  expect(shell.expiries.map((choice) => choice.id)).toEqual([
    "hour",
    "day",
    "week",
    "month",
  ]);
  expect(shell.expiryNote).toBe(GRANT_MESSAGES.shellExpiry);
  expect(grantRequestOf(shell)).toEqual({
    capability: "terminal.execute",
    scopeId: WEB,
    lifetimeSeconds: SHELL_PROPOSED_LIFETIME_SECONDS,
  });
  // The person changes it.
  const week = formOf(
    describeGrantSection(
      input({ form: changeGrantForm(SHELL_FORM, { expiryId: "week" }) }),
    ),
  );
  expect(grantRequestOf(week)?.lifetimeSeconds).toBe(604_800);
  // The person cannot remove it: "none" is not offered, and a state that
  // names it gets the proposed day.
  const none = formOf(
    describeGrantSection(
      input({ form: changeGrantForm(SHELL_FORM, { expiryId: "none" }) }),
    ),
  );
  expect(none.expiryId).toBe("day");
  expect(grantRequestOf(none)?.lifetimeSeconds).toBe(86_400);
  // A view that offers "none" for the shell anyway sends nothing.
  expect(
    grantRequestOf({ ...shell, expiries: EXPIRY_CHOICES, expiryId: "none" }),
  ).toBeNull();
  expect(
    submitGrant({ ...shell, expiries: EXPIRY_CHOICES, expiryId: "none" }),
  ).toEqual({ kind: "none" });
  expect(formOf(describeGrantSection(input())).expiryNote).toBeUndefined();

  // Another capability is proposed none again; the shell its day again.
  const back = changeGrantForm(
    changeGrantForm(SHELL_FORM, { expiryId: "month" }),
    { capability: "repo.read" },
  );
  expect(formOf(describeGrantSection(input({ form: back }))).expiryId).toBe(
    "none",
  );
  const again = changeGrantForm(
    { ...INITIAL_GRANT_FORM, expiryId: "hour" },
    { capability: "terminal.execute" },
  );
  expect(formOf(describeGrantSection(input({ form: again }))).expiryId).toBe(
    "day",
  );
});

test("the shell is granted on its own after a separate confirmation: Grant only asks, and the confirmation sends exactly the grant shown, with confirmedHighestRisk", () => {
  // A standard capability goes at once, without the flag.
  const read = formOf(
    describeGrantSection(
      input({ form: { ...INITIAL_GRANT_FORM, scopeId: WEB } }),
    ),
  );
  expect(submitGrant(read)).toEqual({
    kind: "send",
    agentId: HERE,
    request: { capability: "repo.read", scopeId: WEB, lifetimeSeconds: null },
  });

  // The shell: "Grant" only asks for the confirmation.
  const shell = formOf(describeGrantSection(input({ form: SHELL_FORM })));
  expect(submitGrant(shell)).toEqual({
    kind: "confirm",
    pending: {
      agentId: HERE,
      agentLabel: "Builder",
      scopeLabel: "web",
      request: {
        capability: "terminal.execute",
        scopeId: WEB,
        lifetimeSeconds: 86_400,
      },
    },
  });
  // Without the confirmation, nothing would send it.
  expect(confirmedGrantOf(SHELL_FORM, shell)).toBeNull();

  const asked = confirming(SHELL_FORM);
  expect(asked.form.confirmation).toEqual({
    text: HIGHEST_RISK_CONFIRMATIONS["terminal.execute"],
    agent: "Builder",
    scope: "web",
    expiry: "1 day",
    statements: [shellGitStatement(["git.commit", "git.push"])],
    pending: asked.state.confirming,
  });
  // While it waits, "Grant" does nothing.
  expect(submitGrant(asked.form)).toEqual({ kind: "none" });
  expect(confirmedGrantOf(asked.state, asked.form)).toEqual({
    agentId: HERE,
    request: {
      capability: "terminal.execute",
      scopeId: WEB,
      lifetimeSeconds: 86_400,
      confirmedHighestRisk: true,
    },
  });
  // A standard capability never carries the flag.
  expect(
    confirmedGrantOf(
      askConfirmation(
        { ...INITIAL_GRANT_FORM, scopeId: WEB },
        {
          agentId: HERE,
          agentLabel: "Builder",
          scopeLabel: "web",
          request: grantRequestOf(read)!,
        },
      ),
      read,
    ),
  ).toBeNull();
});

test("cancelling, or changing the agent, the capability, the scope, or the expiry, ends the confirmation, and nothing can be sent for it", () => {
  const asked = confirming(SHELL_FORM);
  const changes = [
    endConfirmation(asked.state),
    changeGrantForm(asked.state, { agentId: SECOND }),
    changeGrantForm(asked.state, { capability: "repo.write" }),
    changeGrantForm(asked.state, { scopeId: API }),
    changeGrantForm(asked.state, { expiryId: "hour" }),
    // Choosing the same values again ends it as well.
    changeGrantForm(asked.state, { agentId: HERE }),
    changeGrantForm(asked.state, { scopeId: WEB }),
    changeGrantForm(asked.state, { expiryId: "day" }),
    changeGrantForm(asked.state, { capability: "terminal.execute" }),
  ];
  for (const state of changes) {
    expect(state.confirming).toBeNull();
    const form = formOf(describeGrantSection(input({ form: state })));
    expect(form.confirmation).toBeUndefined();
    expect(confirmedGrantOf(state, form)).toBeNull();
    // The view that showed the confirmation sends nothing either.
    expect(confirmedGrantOf(state, asked.form)).toBeNull();
  }
  // A grant that the form no longer shows, such as an agent that is no
  // longer grantable here, shows no confirmation.
  const gone = formOf(
    describeGrantSection(
      input({
        form: asked.state,
        agents: {
          kind: "known",
          state: agentsState([
            agent(SECOND, "Reviewer", { ownedByMe: true, grantableHere: true }),
          ]),
        },
      }),
    ),
  );
  expect(gone.confirmation).toBeUndefined();
  expect(confirmedGrantOf(asked.state, gone)).toBeNull();
  // A confirmation of another grant than the view shows sends nothing.
  const other = askConfirmation(SHELL_FORM, {
    agentId: HERE,
    agentLabel: "Builder",
    scopeLabel: "api",
    request: {
      capability: "terminal.execute",
      scopeId: API,
      lifetimeSeconds: 86_400,
    },
  });
  expect(confirmedGrantOf(other, asked.form)).toBeNull();
  expect(
    formOf(describeGrantSection(input({ form: other }))).confirmation,
  ).toBeUndefined();
});

test("a view that is not consistent never sends a confirmation: neither for a capability without its own, nor for another grant than the form shows", () => {
  const asked = confirming(SHELL_FORM);
  const pending = asked.state.confirming!;
  const request = {
    capability: "terminal.execute",
    scopeId: WEB,
    lifetimeSeconds: 86_400,
    confirmedHighestRisk: true,
  };
  expect(confirmedGrantOf(asked.state, asked.form)).toEqual({
    agentId: HERE,
    request,
  });

  // A standard capability with a confirmation that matches the state and
  // the form: only its own confirmation, which it has none of, could send.
  const readPending = {
    agentId: HERE,
    agentLabel: "Builder",
    scopeLabel: "web",
    request: { capability: "repo.read", scopeId: WEB, lifetimeSeconds: 86_400 },
  } as const;
  const standard: GrantFormView = {
    ...asked.form,
    capability: "repo.read",
    risk: "standard",
    needsConfirmation: true,
    confirmation: { ...asked.form.confirmation!, pending: readPending },
  };
  expect(grantRequestOf(standard)).toEqual(readPending.request);
  expect(
    confirmedGrantOf(askConfirmation(SHELL_FORM, readPending), standard),
  ).toBeNull();

  // A confirmation that matches the state but not the grant that the form
  // shows: another scope, another expiry, another agent, or another label.
  for (const other of [
    { ...pending, request: { ...pending.request, scopeId: API } },
    { ...pending, request: { ...pending.request, lifetimeSeconds: 3_600 } },
    { ...pending, agentId: SECOND },
    { ...pending, agentLabel: "Builder (1)" },
    { ...pending, scopeLabel: "web (1)" },
  ]) {
    const inconsistent: GrantFormView = {
      ...asked.form,
      confirmation: { ...asked.form.confirmation!, pending: other },
    };
    expect(
      confirmedGrantOf(askConfirmation(SHELL_FORM, other), inconsistent),
    ).toBeNull();
  }
});

test("a confirmation that the section stops showing ends, so it never comes back when the form shows its grant again", () => {
  const asked = confirming(SHELL_FORM);
  const shown = describeGrantSection(input({ form: asked.state }));
  // While it is shown, it waits.
  expect(endHiddenConfirmation(asked.state, shown)).toBe(asked.state);
  // Without a confirmation, nothing changes.
  expect(endHiddenConfirmation(SHELL_FORM, shown)).toBe(SHELL_FORM);

  const hidings: [string, Partial<GrantSectionInput>][] = [
    [
      "the agents are read again",
      {
        agents: {
          kind: "known",
          state: { ...agentsState([]), status: "loading" },
        },
      },
    ],
    ["the agents are not known", { agents: { kind: "pending" } }],
    [
      "the agent is no longer grantable here",
      {
        agents: {
          kind: "known",
          state: agentsState([
            agent(HERE, "Builder", { ownedByMe: true }),
            agent(SECOND, "Reviewer", { ownedByMe: true, grantableHere: true }),
          ]),
        },
      },
    ],
    [
      "no agent is grantable here",
      { agents: { kind: "known", state: agentsState([]) } },
    ],
    [
      "the scope is gone",
      {
        repositories: {
          kind: "known",
          state: {
            ...REPOSITORIES,
            repositories: REPOSITORIES.repositories.filter(
              (repository) => repository.repositoryId !== WEB,
            ),
          },
        },
      },
    ],
    ["the repositories are not known", { repositories: { kind: "pending" } }],
  ];
  for (const [label, hiding] of hidings) {
    const hidden = describeGrantSection(
      input({ ...hiding, form: asked.state }),
    );
    expect(
      hidden.kind === "form" ? hidden.form?.confirmation : undefined,
      label,
    ).toBeUndefined();
    // Kept, it would come back with the form's grant.
    expect(
      formOf(describeGrantSection(input({ form: asked.state }))).confirmation,
      label,
    ).toBeDefined();
    const ended = endHiddenConfirmation(asked.state, hidden);
    expect(ended, label).toEqual({ ...asked.state, confirming: null });
    const back = formOf(describeGrantSection(input({ form: ended })));
    expect(back.confirmation, label).toBeUndefined();
    expect(confirmedGrantOf(ended, asked.form), label).toBeNull();
    // The person's choices stay.
    expect(back.capability, label).toBe("terminal.execute");
    expect(back.scopeId, label).toBe(WEB);
  }
});

test("after a confirmation closes, the focus goes back to Grant where it can be used, and to the sentence after an action otherwise", () => {
  const asked = confirming(SHELL_FORM);
  const closed = describeGrantSection(
    input({ form: endConfirmation(asked.state) }),
  );
  const running = { ...IDLE_GRANT_ACTIONS, running: true } as const;
  expect(formOf(closed).ready).toBe(true);

  // Cancelled, or confirmed without a request: back to "Grant".
  expect(focusAfterConfirmation("cancelled", closed, IDLE_GRANT_ACTIONS)).toBe(
    "submit",
  );
  expect(focusAfterConfirmation("not_sent", closed, IDLE_GRANT_ACTIONS)).toBe(
    "submit",
  );
  // Sent: "Grant" and every list wait, so the sentence takes it, also once
  // the answer came.
  expect(focusAfterConfirmation("sent", closed, running)).toBe("result");
  expect(
    focusAfterConfirmation("sent", closed, {
      ...IDLE_GRANT_ACTIONS,
      message: GRANT_RESULT_MESSAGES.granted,
    }),
  ).toBe("result");
  // "Grant" cannot be used: while another action waits, without a scope,
  // or without an agent to grant for.
  expect(focusAfterConfirmation("cancelled", closed, running)).toBe("result");
  const notReady = describeGrantSection(
    input({ form: { ...SHELL_FORM, scopeId: null } }),
  );
  expect(formOf(notReady).ready).toBe(false);
  expect(
    focusAfterConfirmation("cancelled", notReady, IDLE_GRANT_ACTIONS),
  ).toBe("result");
  const noAgent = describeGrantSection(
    input({ agents: { kind: "known", state: agentsState([]) } }),
  );
  expect(noAgent).toMatchObject({ kind: "form", form: null });
  expect(focusAfterConfirmation("cancelled", noAgent, IDLE_GRANT_ACTIONS)).toBe(
    "result",
  );
  // No place for it: a message instead of the form, or a confirmation
  // that is still shown.
  const message = describeGrantSection(input({ agents: { kind: "pending" } }));
  expect(message.kind).toBe("message");
  for (const end of ["cancelled", "sent", "not_sent"] as const) {
    expect(focusAfterConfirmation(end, message, IDLE_GRANT_ACTIONS)).toBeNull();
    expect(
      focusAfterConfirmation(
        end,
        describeGrantSection(input({ form: asked.state })),
        IDLE_GRANT_ACTIONS,
      ),
    ).toBeNull();
  }
});

test("the confirmation says that the shell can still commit and push only while the agent lacks git.commit or git.push on the repository, from its current grants", () => {
  const commit = grant(GRANT_1, { capability: "git.commit" });
  const push = grant(GRANT_2, { capability: "git.push" });
  const statementsWith = (grants: GrantsPanelView) =>
    confirming(SHELL_FORM, { grants }).form.confirmation?.statements;

  expect(statementsWith(grantsOf())).toEqual([
    shellGitStatement(["git.commit", "git.push"]),
  ]);
  expect(statementsWith(grantsOf(commit))).toEqual([
    shellGitStatement(["git.push"]),
  ]);
  expect(statementsWith(grantsOf(push))).toEqual([
    shellGitStatement(["git.commit"]),
  ]);
  // Both granted on this repository: nothing to say.
  expect(statementsWith(grantsOf(commit, push))).toEqual([]);
  // An expired grant, a grant on another repository, and a grant of
  // another agent do not count.
  for (const grants of [
    grantsOf(commit, { ...push, expired: true }),
    grantsOf(commit, { ...push, expiresAt: "2026-11-24T11:00:00.000Z" }),
    grantsOf(commit, { ...push, repositoryId: API }),
    grantsOf(commit, { ...push, agentId: SECOND }),
  ]) {
    expect(statementsWith(grants)).toEqual([shellGitStatement(["git.push"])]);
  }
  // Without the agent's grants, it is said as a condition.
  for (const grants of [
    { kind: "pending" } as const,
    { kind: "unavailable" } as const,
    { kind: "known", state: grantsState([commit, push], false) } as const,
  ]) {
    expect(statementsWith(grants)).toEqual([shellGitStatement("unknown")]);
    expect(missingShellGitCapabilities(grants, HERE, WEB, NOW)).toBe("unknown");
  }
  expect(
    missingShellGitCapabilities(grantsOf(commit, push), HERE, WEB, NOW),
  ).toEqual([]);
});

test("an active shell grant in the list says that the shell can still commit and push while the agent lacks git.commit or git.push on its repository", () => {
  const shell = grant(GRANT_1, {
    capability: "terminal.execute",
    expiresAt: "2026-11-25T12:00:00.000Z",
  });
  const statementsOf = (...grants: GrantView[]) => {
    const view = describeGrantSection(input({ grants: grantsOf(...grants) }));
    if (view.kind !== "form") {
      throw new Error("no form");
    }
    return Object.fromEntries(
      view.grants.map((item) => [item.grantId, item.statements]),
    );
  };

  expect(statementsOf(shell)).toEqual({
    [GRANT_1]: [shellGitStatement(["git.commit", "git.push"])],
  });
  expect(
    statementsOf(shell, grant(GRANT_2, { capability: "git.commit" })),
  ).toEqual({
    [GRANT_1]: [shellGitStatement(["git.push"])],
    [GRANT_2]: [],
  });
  expect(
    statementsOf(
      shell,
      grant(GRANT_2, { capability: "git.commit" }),
      grant(GRANT_3, { capability: "git.push" }),
    ),
  ).toEqual({ [GRANT_1]: [], [GRANT_2]: [], [GRANT_3]: [] });
  // A shell grant on another repository is judged by that repository.
  expect(
    statementsOf(
      { ...shell, repositoryId: API },
      grant(GRANT_2, { capability: "git.commit" }),
      grant(GRANT_3, { capability: "git.push" }),
    )[GRANT_1],
  ).toEqual([shellGitStatement(["git.commit", "git.push"])]);
  // An expired shell grant is not granted: nothing to say.
  expect(
    statementsOf({ ...shell, expiresAt: "2026-11-24T11:00:00.000Z" }),
  ).toEqual({ [GRANT_1]: [] });
});

test("the form says that repo.read with provider.use sends the repository's content to the provider wherever either is chosen, and that every other permission on a repository needs repo.read, as a statement and not a check", () => {
  for (const capability of CAPABILITIES) {
    const form = formOf(
      describeGrantSection(
        input({ form: { ...INITIAL_GRANT_FORM, capability } }),
      ),
    );
    expect(form.statements, capability).toEqual(
      capability === "repo.read" || capability === "provider.use"
        ? [REPOSITORY_PROVIDER_STATEMENT]
        : [REPOSITORY_READ_STATEMENT],
    );
  }
  // Whatever the agent holds: it is said, never checked.
  for (const grants of [
    grantsOf(),
    grantsOf(
      grant(GRANT_1, {
        capability: "provider.use",
        repositoryId: null,
        providerConnectionId: CONNECTION,
      }),
    ),
    { kind: "pending" } as const,
  ]) {
    expect(formOf(describeGrantSection(input({ grants }))).statements).toEqual([
      REPOSITORY_PROVIDER_STATEMENT,
    ]);
  }
});

test("the agents that this device may grant for come first, with the form, then the owner's agents that another device hosts, without one; other members' and disabled agents never", () => {
  const view = describeGrantSection(input());
  if (view.kind !== "form") {
    throw new Error("no form");
  }
  expect(view.agents).toEqual([
    { id: HERE, label: "Builder", grantable: true },
    { id: SECOND, label: "Reviewer", grantable: true },
    {
      id: ELSEWHERE,
      label: `Laptop agent (${GRANT_MESSAGES.otherDevice})`,
      grantable: false,
    },
  ]);
  expect(view.agentId).toBe(HERE);
  expect(formOf(view).agentId).toBe(HERE);
  // An agent that is not offered falls back to the first one.
  for (const agentId of [THEIRS, "0192f2a0-7c3e-7a1b-8c4d-5e6f708192ff"]) {
    expect(
      formOf(
        describeGrantSection(
          input({ form: { ...INITIAL_GRANT_FORM, agentId } }),
        ),
      ).agentId,
    ).toBe(HERE);
  }
  expect(
    formOf(
      describeGrantSection(
        input({ form: { ...INITIAL_GRANT_FORM, agentId: SECOND } }),
      ),
    ).agentId,
  ).toBe(SECOND);
  // The owner's agent that another device hosts: no form, only its grants.
  const elsewhere = describeGrantSection(
    input({ form: { ...INITIAL_GRANT_FORM, agentId: ELSEWHERE } }),
  );
  expect(elsewhere).toEqual({
    kind: "form",
    agents: view.agents,
    agentId: ELSEWHERE,
    form: null,
    notes: [GRANT_MESSAGES.hostedElsewhere],
    grants: [],
    grantsNote: GRANT_MESSAGES.agentGrantsPending,
  });

  // On another device of the owner, only the agents that it hosts elsewhere
  // are offered, without a form; a disabled one is not.
  const onLaptop = describeGrantSection(
    input({
      agents: {
        kind: "known",
        state: agentsState([
          {
            ...agent(SECOND, "Old agent", { ownedByMe: true }),
            disabledAt: AT,
          },
          agent(ELSEWHERE, "Laptop agent", {
            ownedByMe: true,
            hostedElsewhere: true,
          }),
          agent(THEIRS, "Their agent"),
        ]),
      },
    }),
  );
  expect(onLaptop.kind === "form" && onLaptop.agents).toEqual([
    {
      id: ELSEWHERE,
      label: `Laptop agent (${GRANT_MESSAGES.otherDevice})`,
      grantable: false,
    },
  ]);
  expect(onLaptop.kind === "form" && onLaptop.form).toBeNull();
  expect(onLaptop.kind === "form" && onLaptop.agentId).toBe(ELSEWHERE);

  // For another member, a disabled agent, an agent whose host is not
  // known, which may be this device's own (an older server, or this
  // device's key not ready), or without agents: no agent and no form at all.
  for (const agents of [
    [agent(THEIRS, "Their agent")],
    [{ ...agent(ELSEWHERE, "Old agent", { ownedByMe: true }), disabledAt: AT }],
    [agent(ELSEWHERE, "Older server", { ownedByMe: true })],
    [],
  ]) {
    expect(
      describeGrantSection(
        input({ agents: { kind: "known", state: agentsState(agents) } }),
      ),
    ).toEqual({
      kind: "form",
      agents: [],
      agentId: null,
      form: null,
      notes: [GRANT_MESSAGES.noGrantableAgent],
      grants: [],
      grantsNote: undefined,
    });
  }
});

test("the screen reads the grants of the selected agent only while another device hosts it, as the section selects it", () => {
  const read = (overrides: Partial<GrantSectionInput>) => {
    const value = input(overrides);
    const view = describeGrantSection(value);
    const agentId = agentGrantsToRead(value.agents, value.form);
    // The same agent as the section shows without a form.
    expect(agentId).toBe(
      view.kind === "form" && view.form === null ? view.agentId : null,
    );
    return agentId;
  };
  expect(read({})).toBeNull();
  expect(read({ form: { ...INITIAL_GRANT_FORM, agentId: SECOND } })).toBeNull();
  expect(read({ form: { ...INITIAL_GRANT_FORM, agentId: ELSEWHERE } })).toBe(
    ELSEWHERE,
  );
  expect(
    read({
      agents: {
        kind: "known",
        state: agentsState([
          agent(THEIRS, "Their agent"),
          agent(ELSEWHERE, "Laptop agent", {
            ownedByMe: true,
            hostedElsewhere: true,
          }),
        ]),
      },
    }),
  ).toBe(ELSEWHERE);
  for (const agents of [
    { kind: "pending" } as const,
    { kind: "unavailable" } as const,
    {
      kind: "known",
      state: { ...agentsState([]), status: "loading" },
    } as const,
    {
      kind: "known",
      state: {
        ...agentsState([
          agent(ELSEWHERE, "Laptop agent", {
            ownedByMe: true,
            hostedElsewhere: true,
          }),
        ]),
        status: "no_project",
        projectId: null,
      },
    } as const,
    {
      kind: "known",
      state: agentsState([agent(THEIRS, "Their agent")]),
    } as const,
  ]) {
    expect(
      agentGrantsToRead(agents, {
        ...INITIAL_GRANT_FORM,
        agentId: ELSEWHERE,
      }),
    ).toBeNull();
  }
});

test("the section waits for the agents, and says when granting is not available or no project is open", () => {
  expect(
    describeGrantSection(input({ agents: { kind: "unavailable" } })),
  ).toEqual({ kind: "message", text: GRANT_MESSAGES.unavailable });
  expect(describeGrantSection(input({ agents: { kind: "pending" } }))).toEqual({
    kind: "message",
    text: GRANT_MESSAGES.pending,
  });
  expect(
    describeGrantSection(
      input({
        agents: {
          kind: "known",
          state: { ...agentsState([]), status: "no_project", projectId: null },
        },
      }),
    ),
  ).toEqual({ kind: "message", text: GRANT_MESSAGES.noProject });
  expect(
    describeGrantSection(
      input({
        agents: {
          kind: "known",
          state: { ...agentsState([]), status: "loading" },
        },
      }),
    ),
  ).toEqual({ kind: "message", text: GRANT_MESSAGES.pending });
});

/** This device's connections as the main process sends them. */
function connectionList(
  overrides: Partial<ProviderConnectionListView> = {},
): ProviderConnectionListView {
  return {
    status: "ready",
    revision: 1,
    connections: [
      {
        id: CONNECTION,
        kind: "claude",
        label: "Work laptop",
        createdAt: AT,
        status: "accepted",
        model: "claude-opus-5-5",
        checkedAt: AT,
      },
    ],
    ...overrides,
  } as ProviderConnectionListView;
}

test("the provider connections follow the main process's list: after a failed read the form offers them as soon as the list is read again, with what the person chose", () => {
  const listeners: ((list: ProviderConnectionListView) => void)[] = [];
  let ended = 0;
  let view: ConnectionsPanelView = { kind: "pending" };
  const stop = followGrantConnections(
    {
      subscribeState: (listener) => {
        listeners.push(listener);
        return () => {
          ended += 1;
        };
      },
    },
    (next) => {
      view = next;
    },
  );
  const chosen: GrantFormState = {
    ...INITIAL_GRANT_FORM,
    agentId: SECOND,
    capability: "provider.use",
    expiryId: "week",
  };
  const form = () =>
    formOf(describeGrantSection(input({ connections: view, form: chosen })));
  const send = (list: ProviderConnectionListView) => listeners[0]!(list);

  send(connectionList({ status: "loading", connections: [] }));
  expect(form().scopeNote).toBe(GRANT_MESSAGES.connectionsPending);
  for (const problem of ["unavailable", "rate_limited"] as const) {
    send(connectionList({ status: "unavailable", problem, connections: [] }));
    expect(form()).toMatchObject({
      scopes: [],
      scopeNote: CONNECTION_PROBLEM_MESSAGES[problem],
    });

    send(connectionList());
    expect(form()).toMatchObject({
      agentId: SECOND,
      capability: "provider.use",
      expiryId: "week",
      scopes: [{ id: CONNECTION, label: "Work laptop (Claude)" }],
      scopeNote: undefined,
    });
  }
  expect(listeners).toHaveLength(1);
  stop();
  expect(ended).toBe(1);
});

test("a later read of the provider connections that fails keeps the connections and the one that the person chose", () => {
  const chosen: GrantFormState = {
    ...INITIAL_GRANT_FORM,
    capability: "provider.use",
    scopeId: CONNECTION,
  };
  const form = formOf(
    describeGrantSection(
      input({
        connections: grantConnectionsView(
          connectionList({ status: "unavailable", problem: "unavailable" }),
        ),
        form: chosen,
      }),
    ),
  );
  expect(form).toMatchObject({
    scopeId: CONNECTION,
    scopeNote: undefined,
    ready: true,
  });
});

test("a refused subscription to the provider connections says that they could not be read", () => {
  const views: ConnectionsPanelView[] = [];
  followGrantConnections(
    {
      subscribeState: (_listener, onError) => {
        onError?.();
        return () => {};
      },
    },
    (view) => views.push(view),
  );
  expect(views).toEqual([
    { kind: "known", result: { outcome: "refused", reason: "failed" } },
  ]);
});

test("when the agents could not be read, the section says that it cannot check now, not that no agent is hosted here", () => {
  const unavailable = (agents: readonly AgentView[]) =>
    describeGrantSection(
      input({
        agents: {
          kind: "known",
          state: {
            ...agentsState(agents),
            status: "unavailable",
            problem: "unavailable",
          },
        },
      }),
    );
  const unknown = {
    kind: "form",
    agents: [],
    agentId: null,
    form: null,
    notes: [GRANT_MESSAGES.agentsUnknown],
    grants: [],
    grantsNote: undefined,
  };
  expect(unavailable([])).toEqual(unknown);
  expect(unavailable([agent(THEIRS, "Their agent")])).toEqual(unknown);
  expect(GRANT_MESSAGES.agentsUnknown).not.toBe(
    GRANT_MESSAGES.noGrantableAgent,
  );
  // Agents read before the failure that are grantable here keep the form;
  // the server still decides each grant.
  expect(
    formOf(
      unavailable([
        agent(HERE, "Builder", { ownedByMe: true, grantableHere: true }),
      ]),
    ).agentId,
  ).toBe(HERE);
  // A list that was read says that no agent is hosted here.
  expect(
    describeGrantSection(
      input({
        agents: {
          kind: "known",
          state: agentsState([agent(THEIRS, "Their agent")]),
        },
      }),
    ),
  ).toEqual({ ...unknown, notes: [GRANT_MESSAGES.noGrantableAgent] });
});

test("a repository capability offers the project's repositories, and provider.use this device's connections, each chosen by the person", () => {
  const form = formOf(describeGrantSection(input()));
  expect(form.scopeKind).toBe("repository");
  expect(form.scopes).toEqual([
    { id: WEB, label: "web" },
    { id: API, label: "api" },
  ]);
  // No scope is chosen before the person does.
  expect(form.scopeId).toBeNull();
  expect(form.ready).toBe(false);
  expect(grantRequestOf(form)).toBeNull();

  const chosen = formOf(
    describeGrantSection(
      input({ form: { ...INITIAL_GRANT_FORM, scopeId: API, expiryId: "day" } }),
    ),
  );
  expect(chosen.ready).toBe(true);
  expect(grantRequestOf(chosen)).toEqual({
    capability: "repo.read",
    scopeId: API,
    lifetimeSeconds: 86_400,
  });

  const provider = formOf(
    describeGrantSection(
      input({
        form: {
          ...INITIAL_GRANT_FORM,
          capability: "provider.use",
          // A repository is not a scope of provider.use.
          scopeId: API,
        },
      }),
    ),
  );
  expect(provider.scopeKind).toBe("provider_connection");
  expect(provider.scopes).toEqual([
    { id: CONNECTION, label: "Work laptop (Claude)" },
  ]);
  expect(provider.scopeId).toBeNull();
  expect(
    grantRequestOf(
      formOf(
        describeGrantSection(
          input({
            form: {
              ...INITIAL_GRANT_FORM,
              capability: "provider.use",
              scopeId: CONNECTION,
              expiryId: "not-a-choice",
            },
          }),
        ),
      ),
    ),
  ).toEqual({
    capability: "provider.use",
    scopeId: CONNECTION,
    lifetimeSeconds: null,
  });
});

/** The project's repositories, each `[ID, name]`, in the list's order. */
function repositoriesNamed(
  ...named: readonly (readonly [id: string, name: string])[]
): ProjectRepositoriesPanelView {
  return {
    kind: "known",
    state: {
      ...REPOSITORIES,
      repositories: named.map(([repositoryId, name]) => ({
        repositoryId,
        name,
        linked: true,
        mountId: null,
        removable: true,
      })),
    },
  };
}

test("two repositories, agents, or connections with the same name are told apart in the choices, in the confirmation, and in the list of grants", () => {
  const CODEX = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819302";
  const OTHER_CODEX = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819303";
  const overrides: Partial<GrantSectionInput> = {
    agents: {
      kind: "known",
      state: agentsState([
        // Another member's agent is not offered, and does not count.
        agent(THEIRS, "Builder"),
        agent(HERE, "Builder", { ownedByMe: true, grantableHere: true }),
        agent(ELSEWHERE, "Builder", { ownedByMe: true, hostedElsewhere: true }),
        agent(SECOND, "Builder", { ownedByMe: true, grantableHere: true }),
      ]),
    },
    repositories: repositoriesNamed([WEB, "web"], [API, "web"]),
    connections: {
      kind: "known",
      result: {
        outcome: "ok",
        connections: [
          { id: CONNECTION, kind: "claude", label: "Work" },
          { id: CODEX, kind: "codex", label: "Work" },
          { id: OTHER_CODEX, kind: "codex", label: "Work" },
        ],
      },
    },
    grants: grantsOf(
      grant(GRANT_1),
      grant(GRANT_2, { repositoryId: API }),
      grant(GRANT_3, {
        capability: "provider.use",
        repositoryId: null,
        providerConnectionId: OTHER_CODEX,
      }),
    ),
  };
  const view = describeGrantSection(input(overrides));
  if (view.kind !== "form") {
    throw new Error("no form");
  }
  expect(view.agents.map(({ id, label }) => [id, label])).toEqual([
    [HERE, "Builder (1)"],
    [SECOND, "Builder (3)"],
    [ELSEWHERE, "Builder (2) (on another device)"],
  ]);
  expect(formOf(view).scopes).toEqual([
    { id: WEB, label: "web (1)" },
    { id: API, label: "web (2)" },
  ]);
  expect(view.grants.map((item) => [item.grantId, item.scope])).toEqual([
    [GRANT_1, "web (1)"],
    [GRANT_2, "web (2)"],
    [GRANT_3, "Work (Codex) (2)"],
  ]);
  expect(
    formOf(
      describeGrantSection(
        input({
          ...overrides,
          form: { ...INITIAL_GRANT_FORM, capability: "provider.use" },
        }),
      ),
    ).scopes,
  ).toEqual([
    // The provider tells this one apart.
    { id: CONNECTION, label: "Work (Claude)" },
    { id: CODEX, label: "Work (Codex) (1)" },
    { id: OTHER_CODEX, label: "Work (Codex) (2)" },
  ]);
  // The confirmation names the one that was chosen.
  const asked = confirming(
    { ...SHELL_FORM, agentId: SECOND, scopeId: API },
    overrides,
  );
  expect(asked.form.confirmation).toMatchObject({
    agent: "Builder (3)",
    scope: "web (2)",
  });
  expect(confirmedGrantOf(asked.state, asked.form)).toMatchObject({
    agentId: SECOND,
    request: { scopeId: API },
  });
  // So do the grants of an agent that another device hosts.
  const elsewhere = describeGrantSection(
    input({
      ...overrides,
      form: { ...INITIAL_GRANT_FORM, agentId: ELSEWHERE },
      agentGrants: {
        kind: "known",
        agentId: ELSEWHERE,
        refresh: 0,
        result: {
          outcome: "ok",
          agentId: ELSEWHERE,
          grants: [
            grant(GRANT_1, { agentId: ELSEWHERE }),
            grant(GRANT_2, { agentId: ELSEWHERE, repositoryId: API }),
          ],
        },
      },
    }),
  );
  expect(
    elsewhere.kind === "form" && elsewhere.grants.map((item) => item.scope),
  ).toEqual(["web (1)", "web (2)"]);
});

test("a disabled agent of the account's own keeps its number, so the number of another one does not move when it is disabled", () => {
  const agents = (first: AgentView): Partial<GrantSectionInput> => ({
    agents: {
      kind: "known",
      state: agentsState([
        first,
        agent(SECOND, "Builder", { ownedByMe: true, grantableHere: true }),
      ]),
    },
  });
  const form = { ...SHELL_FORM, agentId: SECOND };
  const asked = confirming(
    form,
    agents(agent(HERE, "Builder", { ownedByMe: true, grantableHere: true })),
  );
  expect(asked.form.confirmation?.agent).toBe("Builder (2)");
  const after = describeGrantSection(
    input({
      ...agents({
        ...agent(HERE, "Builder", { ownedByMe: true }),
        disabledAt: AT,
      }),
      form: asked.state,
    }),
  );
  expect(after.kind === "form" && after.agents).toEqual([
    { id: SECOND, label: "Builder (2)", grantable: true },
  ]);
  expect(formOf(after).confirmation?.agent).toBe("Builder (2)");
});

test("a repository has the same label in the run form and in the grant form, also when the run form offers only some of them", () => {
  const LAST = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819203";
  const state: ProjectRepositoriesView = {
    ...REPOSITORIES,
    repositories: (
      [
        [WEB, "web", false],
        [API, "web", true],
        [LAST, "web (1)", true],
      ] as const
    ).map(([repositoryId, name, linked]) => ({
      repositoryId,
      name,
      linked,
      mountId: null,
      removable: true,
    })),
  };
  const granted = formOf(
    describeGrantSection(input({ repositories: { kind: "known", state } })),
  ).scopes;
  expect(granted).toEqual([
    { id: WEB, label: "web (2)" },
    { id: API, label: "web (3)" },
    { id: LAST, label: "web (1)" },
  ]);
  expect(
    runRepositories(state, PROJECT)?.map(({ id, label }) => ({ id, label })),
  ).toEqual(granted.slice(1));
});

test("an agent of the account's own has the same label in the run form and in the grant form, also when neither offers all of them", () => {
  const state = agentsState([
    { ...agent(THEIRS, "Builder", { ownedByMe: true }), disabledAt: AT },
    agent(HERE, "Builder", { ownedByMe: true, grantableHere: true }),
    agent(ELSEWHERE, "Builder", { ownedByMe: true, hostedElsewhere: true }),
    agent(SECOND, "Builder", { ownedByMe: true, grantableHere: true }),
  ]);
  const view = describeGrantSection(
    input({ agents: { kind: "known", state } }),
  );
  const granted =
    view.kind === "form"
      ? view.agents
          .filter((choice) => choice.grantable)
          .map(({ id, label }) => ({ id, label }))
      : [];
  expect(granted).toEqual([
    { id: HERE, label: "Builder (2)" },
    { id: SECOND, label: "Builder (4)" },
  ]);
  expect(runnableAgents(state, PROJECT)).toEqual(granted);
});

test("two connections with the same label show their providers, and a number when the provider repeats too, as the run form names them", () => {
  const CODEX = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819302";
  const OTHER_CODEX = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819303";
  const connections = [
    { id: CONNECTION, kind: "claude", label: "Work" },
    { id: CODEX, kind: "codex", label: "Work" },
    { id: OTHER_CODEX, kind: "codex", label: "Work" },
  ] as const;
  const granted = formOf(
    describeGrantSection(
      input({
        connections: {
          kind: "known",
          result: { outcome: "ok", connections: [...connections] },
        },
        form: { ...INITIAL_GRANT_FORM, capability: "provider.use" },
      }),
    ),
  ).scopes;
  expect(granted).toEqual([
    { id: CONNECTION, label: "Work (Claude)" },
    { id: CODEX, label: "Work (Codex) (1)" },
    { id: OTHER_CODEX, label: "Work (Codex) (2)" },
  ]);
  expect(
    runConnections({
      revision: 1,
      status: "ready",
      connections: connections.map((connection) => ({
        ...connection,
        createdAt: AT,
        status: "accepted",
        checkedAt: AT,
        model: null,
      })),
    }),
  ).toEqual(granted);
});

test("a confirmation ends when the number of its repository or its agent changes, and the choice shows the same one under its new label", () => {
  const NEW = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819203";
  const own = (id: string) =>
    agent(id, "Builder", { ownedByMe: true, grantableHere: true });
  const agents = (...list: AgentView[]): Partial<GrantSectionInput> => ({
    agents: { kind: "known", state: agentsState(list) },
  });
  const cases: [
    label: string,
    before: Partial<GrantSectionInput>,
    after: Partial<GrantSectionInput>,
    names: { agent: [string, string]; scope: [string, string] },
  ][] = [
    [
      "a repository with the same name is registered",
      { repositories: repositoriesNamed([API, "web"]) },
      { repositories: repositoriesNamed([API, "web"], [NEW, "web"]) },
      { agent: ["Builder", "Builder"], scope: ["web", "web (1)"] },
    ],
    [
      "an older repository with the same name is removed",
      {
        repositories: repositoriesNamed(
          [WEB, "web"],
          [API, "web"],
          [NEW, "web"],
        ),
      },
      { repositories: repositoriesNamed([API, "web"], [NEW, "web"]) },
      { agent: ["Builder", "Builder"], scope: ["web (2)", "web (1)"] },
    ],
    [
      "a repository is registered whose name reads like the number",
      { repositories: repositoriesNamed([API, "web"], [WEB, "web"]) },
      {
        repositories: repositoriesNamed(
          [API, "web"],
          [WEB, "web"],
          [NEW, "web (1)"],
        ),
      },
      { agent: ["Builder", "Builder"], scope: ["web (1)", "web (2)"] },
    ],
    [
      "another agent with the same name is created",
      agents(own(HERE)),
      agents(own(HERE), own(SECOND)),
      { agent: ["Builder", "Builder (1)"], scope: ["api", "api"] },
    ],
  ];
  for (const [label, before, after, names] of cases) {
    const asked = confirming({ ...SHELL_FORM, scopeId: API }, before);
    expect(asked.form.confirmation, label).toMatchObject({
      agent: names.agent[0],
      scope: names.scope[0],
    });
    const changed = describeGrantSection(
      input({ ...after, form: asked.state }),
    );
    const form = formOf(changed);
    expect(form.confirmation, label).toBeUndefined();
    expect(confirmedGrantOf(asked.state, form), label).toBeNull();
    // It does not come back on its own when the label is the old one again.
    expect(endHiddenConfirmation(asked.state, changed), label).toEqual({
      ...asked.state,
      confirming: null,
    });
    // The choice is still the same repository of the same agent.
    expect(form.agentId, label).toBe(HERE);
    expect(form.scopeId, label).toBe(API);
    expect(form.scopes.find((scope) => scope.id === API)?.label, label).toBe(
      names.scope[1],
    );
    expect(
      confirming(asked.state, after).form.confirmation,
      label,
    ).toMatchObject({ agent: names.agent[1], scope: names.scope[1] });
  }
});

test("a grant on a repository that is no longer registered says so, and the one that is left has no number", () => {
  const both = grantsOf(grant(GRANT_1), grant(GRANT_2, { repositoryId: API }));
  const scopes = (repositories: ProjectRepositoriesPanelView) => {
    const view = describeGrantSection(input({ repositories, grants: both }));
    return view.kind === "form" ? view.grants.map((item) => item.scope) : [];
  };
  expect(scopes(repositoriesNamed([WEB, "web"], [API, "web"]))).toEqual([
    "web (1)",
    "web (2)",
  ]);
  expect(scopes(repositoriesNamed([API, "web"]))).toEqual([
    GRANT_MESSAGES.unknownRepository,
    "web",
  ]);
});

test("the form says why no scope can be chosen", () => {
  const providerForm = {
    ...INITIAL_GRANT_FORM,
    capability: "provider.use" as const,
  };
  const note = (overrides: Partial<GrantSectionInput>) =>
    formOf(describeGrantSection(input(overrides))).scopeNote;
  expect(note({})).toBeUndefined();
  expect(
    note({
      repositories: {
        kind: "known",
        state: { ...REPOSITORIES, repositories: [] },
      },
    }),
  ).toBe(GRANT_MESSAGES.noRepositories);
  expect(note({ repositories: { kind: "pending" } })).toBe(
    GRANT_MESSAGES.repositoriesUnknown,
  );
  expect(note({ form: providerForm, connections: { kind: "pending" } })).toBe(
    GRANT_MESSAGES.connectionsPending,
  );
  expect(
    note({
      form: providerForm,
      connections: {
        kind: "known",
        result: { outcome: "ok", connections: [] },
      },
    }),
  ).toBe(GRANT_MESSAGES.noConnections);
  for (const reason of Object.keys(CONNECTION_PROBLEM_MESSAGES) as (
    "not_signed_in" | "rate_limited" | "unavailable" | "failed"
  )[]) {
    expect(
      note({
        form: providerForm,
        connections: { kind: "known", result: { outcome: "refused", reason } },
      }),
    ).toBe(CONNECTION_PROBLEM_MESSAGES[reason]);
  }
});

test("the list holds the selected agent's grants with their scope and expiry, and says when they cannot be shown", () => {
  const view = describeGrantSection(
    input({
      grants: {
        kind: "known",
        state: grantsState([
          grant(GRANT_1),
          grant(GRANT_2, {
            capability: "provider.use",
            repositoryId: null,
            providerConnectionId: CONNECTION,
            expiresAt: "2026-11-25T12:00:00.000Z",
          }),
          grant(GRANT_3, {
            repositoryId: "0192f2a0-7c3e-7a1b-8c4d-5e6f70819299",
            expiresAt: "2026-11-24T12:00:00.000Z",
          }),
          grant("0192f2a0-7c3e-7a1b-8c4d-5e6f70819404", { agentId: SECOND }),
        ]),
      },
    }),
  );
  if (view.kind !== "form") {
    throw new Error("no form");
  }
  expect(view.grants).toEqual([
    {
      grantId: GRANT_1,
      capability: "repo.read",
      scope: "web",
      expiry: GRANT_MESSAGES.neverExpires,
      expired: false,
      statements: [],
    },
    {
      grantId: GRANT_2,
      capability: "provider.use",
      scope: "Work laptop (Claude)",
      expiry: `Expires ${FORMAT.format(new Date("2026-11-25T12:00:00.000Z"))}`,
      expired: false,
      statements: [],
    },
    {
      // Expired at its time, by the screen's clock too.
      grantId: GRANT_3,
      capability: "repo.read",
      scope: GRANT_MESSAGES.unknownRepository,
      expiry: `Expired ${FORMAT.format(new Date("2026-11-24T12:00:00.000Z"))}`,
      expired: true,
      statements: [],
    },
  ]);
  expect(view.grantsNote).toBeUndefined();

  const none = describeGrantSection(input());
  expect(none.kind === "form" && none.grantsNote).toBe(GRANT_MESSAGES.noGrants);
  for (const grants of [
    { kind: "pending" } as const,
    { kind: "unavailable" } as const,
    { kind: "known", state: grantsState([grant(GRANT_1)], false) } as const,
  ]) {
    const unusable = describeGrantSection(input({ grants }));
    expect(unusable.kind === "form" && unusable.grantsNote).toBe(
      GRANT_MESSAGES.grantsUnavailable,
    );
    expect(unusable.kind === "form" && unusable.grants).toEqual([]);
  }
});

test("the list of grants calls a repository or a connection no longer listed only when its own list was read", () => {
  const scopeOf = (
    listed: GrantView,
    overrides: Partial<GrantSectionInput>,
  ): string | undefined => {
    const view = describeGrantSection(
      input({ grants: grantsOf(listed), ...overrides }),
    );
    return view.kind === "form" ? view.grants[0]?.scope : undefined;
  };
  const onConnection = grant(GRANT_1, {
    capability: "provider.use",
    repositoryId: null,
    providerConnectionId: CONNECTION,
  });

  // The connections: not read yet, refused for any reason, and read.
  expect(scopeOf(onConnection, { connections: { kind: "pending" } })).toBe(
    "An AI provider connection whose name is not known yet",
  );
  for (const reason of Object.keys(CONNECTION_PROBLEM_MESSAGES) as (
    "not_signed_in" | "rate_limited" | "unavailable" | "failed"
  )[]) {
    expect(
      scopeOf(onConnection, {
        connections: { kind: "known", result: { outcome: "refused", reason } },
      }),
      reason,
    ).toBe("An AI provider connection whose name could not be read");
  }
  expect(
    scopeOf(onConnection, {
      connections: {
        kind: "known",
        result: { outcome: "ok", connections: [] },
      },
    }),
  ).toBe("An AI provider connection that is no longer listed");
  expect(scopeOf(onConnection, {})).toBe("Work laptop (Claude)");

  // The repositories: without a state, with a state that is not ready, and
  // ready. The names of an earlier state still count.
  const unavailable = {
    ...REPOSITORIES,
    status: "unavailable",
    problem: "unavailable",
  } as const;
  const elsewhereScopeOf = (
    repositories: GrantSectionInput["repositories"],
  ): string | undefined => {
    const view = describeGrantSection(
      input({
        repositories,
        form: { ...INITIAL_GRANT_FORM, agentId: ELSEWHERE },
        agentGrants: readOf(ELSEWHERE, [
          grant(GRANT_1, { agentId: ELSEWHERE }),
        ]),
      }),
    );
    return view.kind === "form" ? view.grants[0]?.scope : undefined;
  };
  const cases: readonly (readonly [
    GrantSectionInput["repositories"],
    string,
  ])[] = [
    [{ kind: "pending" }, "A repository whose name is not known yet"],
    [{ kind: "unavailable" }, "A repository whose name is not known yet"],
    [
      {
        kind: "known",
        state: { ...REPOSITORIES, status: "loading", repositories: [] },
      },
      "A repository whose name is not known yet",
    ],
    [
      { kind: "known", state: { ...unavailable, repositories: [] } },
      "A repository whose name is not known yet",
    ],
    [{ kind: "known", state: unavailable }, "web"],
    [
      { kind: "known", state: { ...REPOSITORIES, repositories: [] } },
      "A repository that is no longer listed",
    ],
  ];
  for (const [repositories, scope] of cases) {
    expect(scopeOf(grant(GRANT_1), { repositories })).toBe(scope);
    // The same for the grants of an agent that another device hosts.
    expect(elsewhereScopeOf(repositories)).toBe(scope);
  }
});

/** A read of the grants of `agentId`, which another device hosts. */
function readOf(
  agentId: string,
  grants: readonly GrantView[],
): AgentGrantsPanelView {
  return {
    kind: "known",
    agentId,
    refresh: 0,
    result: { outcome: "ok", agentId, grants },
  };
}

/** The section with the owner's agent that another device hosts selected. */
function elsewhereView(agentGrants: AgentGrantsPanelView, grants = grantsOf()) {
  const view = describeGrantSection(
    input({
      form: { ...INITIAL_GRANT_FORM, agentId: ELSEWHERE },
      agentGrants,
      grants,
    }),
  );
  if (view.kind !== "form" || view.agentId !== ELSEWHERE) {
    throw new Error("the agent is not selected");
  }
  expect(view.form).toBeNull();
  expect(view.notes).toEqual([GRANT_MESSAGES.hostedElsewhere]);
  return view;
}

test("the grants of an agent that another device hosts come from its own read, each with its scope and expiry, and the list says while they are read or why they cannot be", () => {
  const view = elsewhereView(
    readOf(ELSEWHERE, [
      grant(GRANT_1, { agentId: ELSEWHERE }),
      grant(GRANT_2, {
        agentId: ELSEWHERE,
        capability: "provider.use",
        repositoryId: null,
        providerConnectionId: CONNECTION,
        expiresAt: "2026-11-25T12:00:00.000Z",
      }),
      grant(GRANT_3, {
        agentId: ELSEWHERE,
        repositoryId: "0192f2a0-7c3e-7a1b-8c4d-5e6f70819299",
        expiresAt: "2026-11-24T11:00:00.000Z",
        expired: true,
      }),
    ]),
    // The grant state of this device holds no grant of that agent, and its
    // other agents' grants are not listed.
    grantsOf(grant("0192f2a0-7c3e-7a1b-8c4d-5e6f70819404")),
  );
  expect(view.grants).toEqual([
    {
      grantId: GRANT_1,
      capability: "repo.read",
      scope: "web",
      expiry: GRANT_MESSAGES.neverExpires,
      expired: false,
      statements: [],
    },
    {
      // A connection of the host device, which this device cannot name,
      // also when this device has a connection with the same ID.
      grantId: GRANT_2,
      capability: "provider.use",
      scope: GRANT_MESSAGES.hostConnection,
      expiry: `Expires ${FORMAT.format(new Date("2026-11-25T12:00:00.000Z"))}`,
      expired: false,
      statements: [],
    },
    {
      grantId: GRANT_3,
      capability: "repo.read",
      scope: GRANT_MESSAGES.unknownRepository,
      expiry: `Expired ${FORMAT.format(new Date("2026-11-24T11:00:00.000Z"))}`,
      expired: true,
      statements: [],
    },
  ]);
  expect(view.grantsNote).toBeUndefined();
  expect(elsewhereView(readOf(ELSEWHERE, [])).grantsNote).toBe(
    GRANT_MESSAGES.noGrants,
  );

  // While the read waits, and a read of another agent, show nothing.
  for (const agentGrants of [
    NO_AGENT_GRANTS,
    { kind: "pending", agentId: ELSEWHERE } as const,
    readOf(HERE, [grant(GRANT_1)]),
    {
      kind: "known",
      agentId: ELSEWHERE,
      refresh: 0,
      result: { outcome: "ok", agentId: HERE, grants: [grant(GRANT_1)] },
    } as const,
  ]) {
    const waiting = elsewhereView(agentGrants);
    expect(waiting.grants).toEqual([]);
    expect(waiting.grantsNote).toBe(GRANT_MESSAGES.agentGrantsPending);
  }
  for (const reason of AGENT_GRANTS_READ_PROBLEMS) {
    const result: AgentGrantsResult = { outcome: "refused", reason };
    const refused = elsewhereView({
      kind: "known",
      agentId: ELSEWHERE,
      refresh: 0,
      result,
    });
    expect(refused.grants).toEqual([]);
    expect(refused.grantsNote, reason).toBe(
      AGENT_GRANTS_PROBLEM_MESSAGES[reason],
    );
    expect(AGENT_GRANTS_PROBLEM_MESSAGES[reason], reason).toMatch(/\.$/);
  }
  // As a grant's sentence: a paused device answers `unavailable` too.
  expect(AGENT_GRANTS_PROBLEM_MESSAGES.unavailable).toBe(
    "The permissions of this agent cannot be read now: the server could not be reached, or this device is busy with the account.",
  );
  // A selected agent without a form ends a confirmation that waits.
  const { state } = confirming(SHELL_FORM);
  const moved = changeGrantForm(state, { agentId: ELSEWHERE });
  expect(moved.confirming).toBeNull();
  expect(
    endHiddenConfirmation(
      state,
      describeGrantSection(input({ form: { ...state, agentId: ELSEWHERE } })),
    ).confirming,
  ).toBeNull();
});

test("an active shell grant of an agent that another device hosts says that the shell can still commit and push while that agent lacks git.commit or git.push, judged from its own read", () => {
  const shell = grant(GRANT_1, {
    agentId: ELSEWHERE,
    capability: "terminal.execute",
    expiresAt: "2026-11-25T12:00:00.000Z",
  });
  const commit = grant(GRANT_2, {
    agentId: ELSEWHERE,
    capability: "git.commit",
  });
  const push = grant(GRANT_3, { agentId: ELSEWHERE, capability: "git.push" });
  const statementsOf = (
    grants: readonly GrantView[],
    state: GrantsPanelView = grantsOf(),
  ) =>
    Object.fromEntries(
      elsewhereView(readOf(ELSEWHERE, grants), state).grants.map((item) => [
        item.grantId,
        item.statements,
      ]),
    );

  expect(statementsOf([shell])).toEqual({
    [GRANT_1]: [shellGitStatement(["git.commit", "git.push"])],
  });
  expect(statementsOf([shell, commit])[GRANT_1]).toEqual([
    shellGitStatement(["git.push"]),
  ]);
  expect(statementsOf([shell, commit, push])[GRANT_1]).toEqual([]);
  // The grant state of this device, unusable or holding the same agent's
  // grants, plays no part: only the agent's own read does.
  expect(
    statementsOf([shell], { kind: "known", state: grantsState([], false) })[
      GRANT_1
    ],
  ).toEqual([shellGitStatement(["git.commit", "git.push"])]);
  expect(statementsOf([shell], grantsOf(commit, push))[GRANT_1]).toEqual([
    shellGitStatement(["git.commit", "git.push"]),
  ]);
  // An expired git grant does not count, and an expired shell grant says
  // nothing.
  expect(
    statementsOf([
      shell,
      commit,
      { ...push, expiresAt: "2026-11-24T11:00:00.000Z" },
    ])[GRANT_1],
  ).toEqual([shellGitStatement(["git.push"])]);
  expect(
    statementsOf([{ ...shell, expiresAt: "2026-11-24T11:00:00.000Z" }])[
      GRANT_1
    ],
  ).toEqual([]);
  expect(
    missingShellGitCapabilitiesIn([shell, commit], ELSEWHERE, WEB, NOW),
  ).toEqual(["git.push"]);
  expect(missingShellGitCapabilitiesIn("unknown", ELSEWHERE, WEB, NOW)).toBe(
    "unknown",
  );
});

test("every refusal of a grant and a revocation has its sentence, every code of the grant routes its own, and a wait names its time", () => {
  for (const reason of GRANT_CAPABILITY_REFUSALS) {
    const text = describeGrantResult({
      outcome: "refused",
      reason,
      retryAfterMs:
        reason === "too_soon" || reason === "rate_limited" ? 90_000 : null,
    });
    expect(text, reason).toMatch(
      /^The permission was not granted\. [A-Z].*\.$/,
    );
  }
  for (const reason of REVOKE_GRANT_REFUSALS) {
    const text = describeRevokeResult({
      outcome: "refused",
      reason,
      retryAfterMs:
        reason === "too_soon" || reason === "rate_limited" ? 90_000 : null,
    });
    expect(text, reason).toMatch(
      /^The permission was not revoked\. [A-Z].*\.$/,
    );
  }
  // The codes of the routes beyond the common ones have their own sentence.
  const common = [
    "bad_request",
    "unauthorized",
    "rate_limited",
    "internal_error",
  ];
  for (const code of GRANT_ROUTE_ERRORS.grantCapability) {
    if (!common.includes(code)) {
      expect(Object.hasOwn(GRANT_REFUSAL_MESSAGES, code), code).toBe(true);
    }
  }
  for (const code of GRANT_ROUTE_ERRORS.revokeGrant) {
    if (!common.includes(code)) {
      expect(Object.hasOwn(REVOKE_REFUSAL_MESSAGES, code), code).toBe(true);
    }
  }
  expect(
    describeGrantResult({
      outcome: "refused",
      reason: "rate_limited",
      retryAfterMs: 90_000,
    }),
  ).toBe(
    "The permission was not granted. The server asked to wait: too many requests, or too many permissions granted in 24 hours. Try again in 2 minutes.",
  );
  expect(
    describeGrantResult({
      outcome: "refused",
      reason: "grant_limit",
      retryAfterMs: null,
    }),
  ).toBe(
    "The permission was not granted. The agent or this device has as many permissions as it may have. Revoke one first.",
  );
  expect(describeGrantResult({ outcome: "ok", grantId: GRANT_1 })).toBe(
    GRANT_RESULT_MESSAGES.granted,
  );
  expect(describeGrantResult({ outcome: "unknown" })).toBe(
    GRANT_RESULT_MESSAGES.grantUnknown,
  );
  expect(describeRevokeResult({ outcome: "ok" })).toBe(
    GRANT_RESULT_MESSAGES.revoked,
  );
  expect(describeRevokeResult({ outcome: "unknown" })).toBe(
    GRANT_RESULT_MESSAGES.revokeUnknown,
  );
});

test("the actions run one at a time and say how each went, also when the bridge fails", async () => {
  const views: GrantActionsView[] = [];
  let resolveGrant: (result: GrantCapabilityResult) => void = () => undefined;
  const calls: unknown[][] = [];
  const actions = createGrantActions(
    {
      grant: (...args) => {
        calls.push(["grant", ...args]);
        return new Promise((resolve) => {
          resolveGrant = resolve;
        });
      },
      revoke: (...args) => {
        calls.push(["revoke", ...args]);
        return Promise.reject(new Error("refused"));
      },
    },
    (view) => views.push(view),
  );
  const request = {
    capability: "repo.read" as const,
    scopeId: WEB,
    lifetimeSeconds: null,
  };
  const first = actions.grant(HERE, request);
  // A second action while the first waits sends nothing.
  await actions.revoke(HERE, GRANT_1);
  expect(calls).toEqual([["grant", HERE, request]]);
  resolveGrant({ outcome: "refused", reason: "conflict", retryAfterMs: null });
  await first;
  await actions.revoke(HERE, GRANT_1);
  expect(views).toEqual([
    { running: true, agentId: HERE, message: undefined },
    {
      running: false,
      agentId: HERE,
      message: `${GRANT_RESULT_MESSAGES.notGranted} ${GRANT_REFUSAL_MESSAGES.conflict}`,
    },
    { running: true, agentId: HERE, message: undefined },
    {
      running: false,
      agentId: HERE,
      message: `${GRANT_RESULT_MESSAGES.notRevoked} ${GRANT_RESULT_MESSAGES.notSent}`,
    },
  ]);
  const revoked: RevokeGrantResult = { outcome: "ok" };
  expect(describeRevokeResult(revoked)).toBe("The permission was revoked.");
});

test("every revocation that ran, whatever its outcome, tells the screen its agent, so that the agent's grants are read again; a grant and a press while an action waits do not", async () => {
  const revokedAgents: string[] = [];
  const answers: (() => Promise<RevokeGrantResult>)[] = [
    () => Promise.resolve({ outcome: "ok" }),
    () =>
      Promise.resolve({
        outcome: "refused",
        reason: "conflict",
        retryAfterMs: null,
      }),
    () => Promise.resolve({ outcome: "unknown" }),
    () => Promise.reject(new Error("refused")),
  ];
  let resolveGrant: (result: GrantCapabilityResult) => void = () => undefined;
  const actions = createGrantActions(
    {
      grant: () =>
        new Promise((resolve) => {
          resolveGrant = resolve;
        }),
      revoke: () => answers.shift()!(),
    },
    () => undefined,
    (agentId) => revokedAgents.push(agentId),
  );
  for (let index = 0; index < 4; index += 1) {
    await actions.revoke(ELSEWHERE, GRANT_1);
  }
  expect(revokedAgents).toEqual([ELSEWHERE, ELSEWHERE, ELSEWHERE, ELSEWHERE]);
  const granting = actions.grant(HERE, {
    capability: "repo.read",
    scopeId: WEB,
    lifetimeSeconds: null,
  });
  // Dropped while the grant waits: nothing ran, nothing to read again.
  await actions.revoke(ELSEWHERE, GRANT_1);
  resolveGrant({ outcome: "ok", grantId: GRANT_1 });
  await granting;
  expect(revokedAgents).toHaveLength(4);
});

/** Lets the promises that wait settle. */
async function settled(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await Promise.resolve();
  }
}

/**
 * A bridge whose reads of an agent's grants wait until the test answers
 * them, and the view that `followAgentGrants` keeps through its changes.
 */
function agentGrantsHarness() {
  const reads: {
    readonly agentId: string;
    readonly resolve: (result: AgentGrantsResult) => void;
    readonly reject: (error: unknown) => void;
  }[] = [];
  const bridge = {
    listAgentGrants: (agentId: string) =>
      new Promise<AgentGrantsResult>((resolve, reject) => {
        reads.push({ agentId, resolve, reject });
      }),
  };
  let view: AgentGrantsPanelView = NO_AGENT_GRANTS;
  let changes = 0;
  const onView = (change: AgentGrantsChange) => {
    changes += 1;
    view = change(view);
  };
  return {
    bridge,
    reads,
    onView,
    view: () => view,
    changes: () => changes,
  };
}

function okRead(agentId: string, grants: readonly GrantView[]) {
  return { outcome: "ok", agentId, grants } as const;
}

test("the grants of an agent on another device are read only for an agent, and a late answer after a switch of the agent is dropped", async () => {
  const harness = agentGrantsHarness();
  // No agent: nothing is read.
  const none = followAgentGrants(harness.bridge, null, 0, harness.onView);
  expect(harness.reads).toEqual([]);
  expect(harness.view()).toEqual(NO_AGENT_GRANTS);
  none();

  const first = followAgentGrants(harness.bridge, ELSEWHERE, 0, harness.onView);
  expect(harness.reads.map((read) => read.agentId)).toEqual([ELSEWHERE]);
  expect(harness.view()).toEqual({ kind: "pending", agentId: ELSEWHERE });
  // The section selects another agent before the answer comes.
  first();
  followAgentGrants(harness.bridge, SECOND, 0, harness.onView);
  expect(harness.view()).toEqual({ kind: "pending", agentId: SECOND });
  harness.reads[0]!.resolve(
    okRead(ELSEWHERE, [grant(GRANT_1, { agentId: ELSEWHERE })]),
  );
  await settled();
  expect(harness.view()).toEqual({ kind: "pending", agentId: SECOND });
  const answer = okRead(SECOND, [grant(GRANT_2, { agentId: SECOND })]);
  harness.reads[1]!.resolve(answer);
  await settled();
  expect(harness.view()).toEqual({
    kind: "known",
    agentId: SECOND,
    refresh: 0,
    result: answer,
  });
});

test("a read again of the same agent keeps its list until its own answer, and drops the answer of an older read", async () => {
  const harness = agentGrantsHarness();
  const listed = okRead(ELSEWHERE, [
    grant(GRANT_1, { agentId: ELSEWHERE }),
    grant(GRANT_2, { agentId: ELSEWHERE }),
  ]);
  const stop0 = followAgentGrants(harness.bridge, ELSEWHERE, 0, harness.onView);
  harness.reads[0]!.resolve(listed);
  await settled();
  const known = {
    kind: "known",
    agentId: ELSEWHERE,
    refresh: 0,
    result: listed,
  };
  expect(harness.view()).toEqual(known);
  // A revocation reads again: the list stays while the read waits.
  stop0();
  const stop1 = followAgentGrants(harness.bridge, ELSEWHERE, 1, harness.onView);
  expect(harness.view()).toEqual(known);
  // Another revocation before its answer: the older read is dropped.
  stop1();
  followAgentGrants(harness.bridge, ELSEWHERE, 2, harness.onView);
  harness.reads[1]!.resolve(
    okRead(ELSEWHERE, [grant(GRANT_2, { agentId: ELSEWHERE })]),
  );
  await settled();
  expect(harness.view()).toEqual(known);
  const last = okRead(ELSEWHERE, []);
  harness.reads[2]!.resolve(last);
  await settled();
  expect(harness.view()).toEqual({
    kind: "known",
    agentId: ELSEWHERE,
    refresh: 2,
    result: last,
  });
  expect(harness.reads.map((read) => read.agentId)).toEqual([
    ELSEWHERE,
    ELSEWHERE,
    ELSEWHERE,
  ]);
});

test("an agent selected again, after none or with the same refresh, waits for its own read instead of showing its old list", async () => {
  const harness = agentGrantsHarness();
  const listed = okRead(ELSEWHERE, [grant(GRANT_1, { agentId: ELSEWHERE })]);
  const stop = followAgentGrants(harness.bridge, ELSEWHERE, 0, harness.onView);
  harness.reads[0]!.resolve(listed);
  await settled();
  expect(harness.view()).toEqual({
    kind: "known",
    agentId: ELSEWHERE,
    refresh: 0,
    result: listed,
  });
  // An agent that this device hosts is selected: the list is dropped.
  stop();
  followAgentGrants(harness.bridge, null, 0, harness.onView);
  expect(harness.view()).toEqual(NO_AGENT_GRANTS);
  // Selected again: the list waits for the new read, without Revoke.
  followAgentGrants(harness.bridge, ELSEWHERE, 0, harness.onView);
  expect(harness.view()).toEqual({ kind: "pending", agentId: ELSEWHERE });
  expect(harness.reads).toHaveLength(2);

  // Read again for the same refresh, without a revocation: it waits too.
  const again = agentGrantsHarness();
  followAgentGrants(again.bridge, ELSEWHERE, 4, again.onView);
  again.reads[0]!.resolve(listed);
  await settled();
  followAgentGrants(again.bridge, ELSEWHERE, 4, again.onView);
  expect(again.view()).toEqual({ kind: "pending", agentId: ELSEWHERE });
});

test("a rejected read of an agent's grants, or a bridge that throws, is failed, and an answer after the end is dropped", async () => {
  const harness = agentGrantsHarness();
  followAgentGrants(harness.bridge, ELSEWHERE, 0, harness.onView);
  harness.reads[0]!.reject(new Error("gone"));
  await settled();
  const failed = {
    kind: "known",
    agentId: ELSEWHERE,
    refresh: 0,
    result: { outcome: "refused", reason: "failed" },
  };
  expect(harness.view()).toEqual(failed);

  const throwing = agentGrantsHarness();
  followAgentGrants(
    {
      listAgentGrants: () => {
        throw new Error("no bridge");
      },
    },
    ELSEWHERE,
    0,
    throwing.onView,
  );
  await settled();
  expect(throwing.view()).toEqual(failed);

  // The section is gone before the answer: nothing changes after it.
  const gone = agentGrantsHarness();
  const stop = followAgentGrants(gone.bridge, ELSEWHERE, 0, gone.onView);
  stop();
  const changes = gone.changes();
  gone.reads[0]!.reject(new Error("late"));
  await settled();
  expect(gone.changes()).toBe(changes);
  expect(gone.view()).toEqual({ kind: "pending", agentId: ELSEWHERE });
});

/** A connection to the cloud API whose status the test changes. */
function connectionHarness(state: ConnectionStatus["state"]) {
  const listeners = new Set<(status: ConnectionStatus) => void>();
  let current = state;
  const status = () => ({ state: current, revision: 1 }) as ConnectionStatus;
  return {
    connection: {
      subscribeStatus: (listener: (status: ConnectionStatus) => void) => {
        listeners.add(listener);
        listener(status());
        return () => listeners.delete(listener);
      },
    },
    listeners,
    /** Every state that the connection goes through. */
    go: (...states: readonly ConnectionStatus["state"][]) => {
      for (const next of states) {
        current = next;
        for (const listener of listeners) {
          listener(status());
        }
      }
    },
  };
}

const RETURNING = ["connecting", "authenticating", "connected"] as const;

test("after a failed read, the grants of an agent on another device are read again once the connection is back, once for each return", async () => {
  const harness = agentGrantsHarness();
  const { connection, go } = connectionHarness("waiting");
  followAgentGrants(harness.bridge, ELSEWHERE, 0, harness.onView, connection);
  const failed = { outcome: "refused", reason: "unavailable" } as const;
  harness.reads[0]!.resolve(failed);
  await settled();
  // The connection is still away: nothing is read.
  go("connecting", "waiting");
  expect(harness.reads).toHaveLength(1);

  go(...RETURNING);
  expect(harness.reads.map((read) => read.agentId)).toEqual([
    ELSEWHERE,
    ELSEWHERE,
  ]);
  // The sentence of the failed read stays until the answer.
  expect(harness.view()).toEqual({
    kind: "known",
    agentId: ELSEWHERE,
    refresh: 0,
    result: failed,
  });
  // That read fails as well: only the next return reads once more.
  harness.reads[1]!.resolve(failed);
  await settled();
  go("connected");
  expect(harness.reads).toHaveLength(2);
  go("waiting", ...RETURNING);
  expect(harness.reads).toHaveLength(3);

  const listed = okRead(ELSEWHERE, [grant(GRANT_1, { agentId: ELSEWHERE })]);
  harness.reads[2]!.resolve(listed);
  await settled();
  expect(harness.view()).toEqual({
    kind: "known",
    agentId: ELSEWHERE,
    refresh: 0,
    result: listed,
  });
  // A read that worked is not repeated.
  go("waiting", ...RETURNING);
  expect(harness.reads).toHaveLength(3);
});

test("a read that fails after the connection came back during it is made again at once, and only once", async () => {
  const harness = agentGrantsHarness();
  const { connection, go } = connectionHarness("waiting");
  followAgentGrants(harness.bridge, ELSEWHERE, 0, harness.onView, connection);
  go(...RETURNING);
  expect(harness.reads).toHaveLength(1);
  harness.reads[0]!.resolve({ outcome: "refused", reason: "unavailable" });
  await settled();
  expect(harness.reads).toHaveLength(2);
  harness.reads[1]!.resolve({ outcome: "refused", reason: "unavailable" });
  await settled();
  expect(harness.reads).toHaveLength(2);
});

test("after the server asked to wait, the grants of an agent on another device are read again once the wait is over, not when the connection returns before", async () => {
  vi.useFakeTimers();
  try {
    const harness = agentGrantsHarness();
    const { connection, go } = connectionHarness("connected");
    const limited = { outcome: "refused", reason: "rate_limited" } as const;
    followAgentGrants(harness.bridge, ELSEWHERE, 0, harness.onView, connection);
    harness.reads[0]!.resolve(limited);
    await settled();
    go("waiting", ...RETURNING);
    await vi.advanceTimersByTimeAsync(AGENT_GRANTS_WAIT_MS - 1);
    expect(harness.reads).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(harness.reads).toHaveLength(2);

    // Each wait of the server is followed by one read.
    harness.reads[1]!.resolve(limited);
    await vi.advanceTimersByTimeAsync(AGENT_GRANTS_WAIT_MS);
    expect(harness.reads).toHaveLength(3);
    harness.reads[2]!.resolve(okRead(ELSEWHERE, []));
    await vi.advanceTimersByTimeAsync(10 * AGENT_GRANTS_WAIT_MS);
    expect(harness.reads).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("once another agent is selected or the section is gone, neither the connection's return nor the end of a wait reads again", async () => {
  vi.useFakeTimers();
  try {
    for (const reason of ["unavailable", "rate_limited"] as const) {
      const harness = agentGrantsHarness();
      const { connection, go, listeners } = connectionHarness("waiting");
      const stop = followAgentGrants(
        harness.bridge,
        ELSEWHERE,
        0,
        harness.onView,
        connection,
      );
      harness.reads[0]!.resolve({ outcome: "refused", reason });
      await settled();
      stop();
      expect(listeners.size, reason).toBe(0);
      go(...RETURNING);
      await vi.advanceTimersByTimeAsync(2 * AGENT_GRANTS_WAIT_MS);
      expect(harness.reads, reason).toHaveLength(1);
    }
  } finally {
    vi.useRealTimers();
  }
});

test("an answer that says why this device does not show an agent's grants is not a failed read: it is not read again", async () => {
  for (const reason of [
    "invalid",
    "not_open",
    "not_owner",
    "hosted_here",
    "host_unknown",
    "disabled",
    "not_found",
  ] as const) {
    const harness = agentGrantsHarness();
    const { connection, go } = connectionHarness("waiting");
    followAgentGrants(harness.bridge, ELSEWHERE, 0, harness.onView, connection);
    harness.reads[0]!.resolve({ outcome: "refused", reason });
    await settled();
    go(...RETURNING);
    expect(harness.reads, reason).toHaveLength(1);
  }
});

test("the section renders again at the next expiry of a grant of an agent on another device, and not for a grant without one or already expired", () => {
  const hour = 60 * 60 * 1000;
  const at = (offset: number) => new Date(NOW + offset).toISOString();
  const read = readOf(ELSEWHERE, [
    grant(GRANT_1, { agentId: ELSEWHERE }),
    grant(GRANT_2, { agentId: ELSEWHERE, expiresAt: at(2 * hour) }),
    grant(GRANT_3, { agentId: ELSEWHERE, expiresAt: at(hour) }),
    // Expired by this device's clock, or as the main process judged it.
    grant("0192f2a0-7c3e-7a1b-8c4d-5e6f70819404", {
      agentId: ELSEWHERE,
      expiresAt: at(-hour),
    }),
    grant("0192f2a0-7c3e-7a1b-8c4d-5e6f70819405", {
      agentId: ELSEWHERE,
      expiresAt: at(hour / 2),
      expired: true,
    }),
  ]);
  expect(nextAgentGrantExpiry(read, NOW)).toBe(NOW + hour);
  // At that expiry, the grant is expired, and the next one follows.
  expect(nextAgentGrantExpiry(read, NOW + hour)).toBe(NOW + 2 * hour);
  expect(nextAgentGrantExpiry(read, NOW + 2 * hour)).toBeUndefined();
  expect(
    nextAgentGrantExpiry(
      readOf(ELSEWHERE, [grant(GRANT_1, { agentId: ELSEWHERE })]),
      NOW,
    ),
  ).toBeUndefined();
  for (const view of [
    NO_AGENT_GRANTS,
    { kind: "pending", agentId: ELSEWHERE } as const,
    {
      kind: "known",
      agentId: ELSEWHERE,
      refresh: 0,
      result: { outcome: "refused", reason: "failed" },
    } as const,
  ]) {
    expect(nextAgentGrantExpiry(view, NOW)).toBeUndefined();
  }
});
