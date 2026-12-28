// The grant section of the permission screen (#342), with the presentation
// rules of #77. The components below `PermissionGrants` use no hooks, so the
// tests render the markup and also call the components as functions, walk
// the returned elements, and invoke their event handlers; the hook's wiring
// is `grantSectionHandlers`, which the tests drive with a form state of
// their own.
import {
  createRef,
  isValidElement,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { renderToString } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type {
  AgentBridge,
  GrantBridge,
  ProjectRepositoriesBridge,
} from "../shared/desktop-bridge.ts";
import type {
  AgentActivityView,
  GrantCapabilityResult,
  GrantView,
  RevokeGrantResult,
} from "../shared/ipc-contract.ts";
import { agentTimeFormat } from "./agent-view.ts";
import {
  createHeldGrantActions,
  GRANT_LIST_STATUS_ID,
  GRANT_RESULT_ID,
  grantAgentNoteId,
  GrantSectionContent,
  grantSectionHandlers,
  type GrantSectionHandlers,
  type HeldGrantActionsView,
  type SectionGrantActions,
  sectionGrantActions,
} from "./PermissionGrants.tsx";
import { PermissionsScreen } from "./ProjectScreens.tsx";
import {
  createGrantActions,
  describeGrantResult,
  describeGrantSection,
  describeRevokeResult,
  EXPIRY_CHOICES,
  expiryChoices,
  AGENT_GRANTS_PROBLEM_MESSAGES,
  focusAfterConfirmation,
  GRANT_MESSAGES,
  GRANT_REFUSAL_MESSAGES,
  GRANT_RESULT_MESSAGES,
  IDLE_GRANT_ACTIONS,
  INITIAL_GRANT_FORM,
  NO_AGENT_GRANTS,
  OFFERED_CAPABILITIES,
  type ConfirmationEnd,
  type GrantActions,
  type GrantActionsView,
  type GrantConfirmationView,
  type GrantFormState,
  type GrantFormView,
  type GrantSectionView,
  selectActionAgent,
} from "./grant-view.ts";
import {
  describeCapability,
  HIGHEST_RISK_CONFIRMATIONS,
  REPOSITORY_PROVIDER_STATEMENT,
  SHELL_STATEMENTS,
  shellGitStatement,
} from "./permission-view.ts";

const HERE = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192f1";
const SECOND = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192f2";
const WEB = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819201";
const GRANT_1 = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819401";

interface HostProps {
  readonly children?: ReactNode;
  readonly onClick?: (event: { readonly currentTarget: unknown }) => void;
  readonly onSubmit?: (event: { preventDefault: () => void }) => void;
  readonly onChange?: (event: { target: { value: string } }) => void;
  readonly id?: string;
  readonly type?: string;
  readonly disabled?: boolean;
  readonly "aria-disabled"?: string;
  readonly value?: string;
  readonly ref?: Ref<unknown>;
  readonly tabIndex?: number;
}

function elementsOf(node: ReactNode): ReactElement<HostProps>[] {
  if (Array.isArray(node)) {
    return node.flatMap((child: ReactNode) => elementsOf(child));
  }
  if (!isValidElement<HostProps>(node)) {
    return [];
  }
  if (typeof node.type === "function") {
    return elementsOf(
      (node.type as (props: HostProps) => ReactNode)(node.props),
    );
  }
  return [node, ...elementsOf(node.props.children)];
}

const FORM: GrantFormView = {
  agentId: HERE,
  agentLabel: "Builder",
  capabilities: OFFERED_CAPABILITIES.map((capability) => ({
    capability,
    riskLabel: describeCapability(capability).riskLabel,
  })),
  capability: "repo.read",
  risk: "standard",
  riskLabel: "Standard risk",
  meaning: "Read the files of the repository.",
  details: [],
  statements: [REPOSITORY_PROVIDER_STATEMENT],
  scopeKind: "repository",
  scopes: [{ id: WEB, label: "web" }],
  scopeId: WEB,
  scopeNote: undefined,
  expiries: EXPIRY_CHOICES,
  expiryId: "day",
  expiryNote: undefined,
  ready: true,
  needsConfirmation: false,
  confirmation: undefined,
};

const SHELL_REQUEST = {
  capability: "terminal.execute",
  scopeId: WEB,
  lifetimeSeconds: 86_400,
} as const;

/** The shell chosen on `web` for the proposed day. */
const SHELL_FORM: GrantFormView = {
  ...FORM,
  capability: "terminal.execute",
  risk: "highest",
  riskLabel: "Highest risk",
  meaning: "Run a shell that starts in the repository.",
  details: SHELL_STATEMENTS,
  statements: [],
  expiries: expiryChoices("terminal.execute"),
  expiryId: "day",
  expiryNote: GRANT_MESSAGES.shellExpiry,
  needsConfirmation: true,
};

/** The grant of the shell on `web` that waits for the confirmation. */
const SHELL_PENDING = {
  agentId: HERE,
  agentLabel: "Builder",
  scopeLabel: "web",
  request: SHELL_REQUEST,
} as const;

/** The same form while its confirmation waits. */
const CONFIRMING_FORM: GrantFormView = {
  ...SHELL_FORM,
  confirmation: {
    text: HIGHEST_RISK_CONFIRMATIONS["terminal.execute"],
    agent: "Builder",
    scope: "web",
    expiry: "1 day",
    statements: [shellGitStatement(["git.push"])!],
    pending: SHELL_PENDING,
  },
};

const VIEW: GrantSectionView = {
  kind: "form",
  agents: [
    { id: HERE, label: "Builder", grantable: true },
    { id: SECOND, label: "<b>Reviewer</b>", grantable: true },
  ],
  agentId: HERE,
  form: FORM,
  notes: [],
  grants: [
    {
      grantId: GRANT_1,
      capability: "repo.write",
      scope: "web",
      expiry: GRANT_MESSAGES.neverExpires,
      expired: false,
      statements: [],
    },
  ],
  grantsNote: undefined,
};

function recorder() {
  const calls: unknown[][] = [];
  const handlers: GrantSectionHandlers = {
    onAgent: (agentId) => calls.push(["agent", agentId]),
    onCapability: (capability) => calls.push(["capability", capability]),
    onScope: (scopeId) => calls.push(["scope", scopeId]),
    onExpiry: (expiryId) => calls.push(["expiry", expiryId]),
    onGrant: (agentId, form) => calls.push(["grant", agentId, form]),
    onConfirm: (form) => calls.push(["confirm", form]),
    onCancel: () => calls.push(["cancel"]),
    onRevoke: (agentId, grantId, button) =>
      calls.push(["revoke", agentId, grantId, button]),
  };
  return { calls, handlers };
}

function render(
  view: GrantSectionView,
  actions: GrantActionsView = IDLE_GRANT_ACTIONS,
): string {
  return renderToString(
    <GrantSectionContent
      view={view}
      actions={actions}
      handlers={recorder().handlers}
    />,
  );
}

test("the form offers the grantable agents, every capability with its risk label, the scopes, and the expiries, each with its label", () => {
  const html = render(VIEW);

  for (const [id, label] of [
    ["grant-agent", "Agent"],
    ["grant-capability", "Permission"],
    ["grant-scope", "Repository"],
    ["grant-expiry", "Expires"],
  ]) {
    expect(html).toContain(`<label for="${id}">${label}</label>`);
    expect(html).toContain(`<select id="${id}"`);
  }
  for (const capability of OFFERED_CAPABILITIES) {
    expect(html).toContain(`<option value="${capability}"`);
  }
  expect(html).toContain(
    '<option value="repo.read" selected="">repo.read (Standard risk)</option>',
  );
  expect(html).toContain(
    '<option value="terminal.execute">terminal.execute (Highest risk)</option>',
  );
  // The chosen capability: its risk, what it allows, and with repo.read
  // that it can reach the provider together with provider.use.
  expect(html).toContain(
    '<div id="grant-capability-about" class="grant-capability" data-risk="standard"><p class="capability-risk">Standard risk</p><p>Read the files of the repository.</p><p>With <code>repo.read</code> on a repository and <code>provider.use</code> on an AI provider connection, the agent can send that repository&#x27;s content to that connection&#x27;s provider.</p></div>',
  );
  expect(html).toContain('aria-describedby="grant-capability-about"');
  // Names are text, never markup.
  expect(html).toContain("&lt;b&gt;Reviewer&lt;/b&gt;");
  expect(html).not.toContain("<b>Reviewer</b>");
  expect(html).toContain('<button type="submit">Grant</button>');
  // The list names the capability, its scope, and its expiry, with a
  // revoke control of its own name.
  expect(html).toContain(
    '<li class="grant-item"><code>repo.write</code> <span>web</span> <span class="grant-expiry">Does not expire</span> <button type="button" aria-label="Revoke repo.write on web">Revoke</button></li>',
  );
  // Every ID is unique, and every label names an element.
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
  expect(new Set(ids).size).toBe(ids.length);
  for (const [, reference] of html.matchAll(
    /\s(?:for|aria-labelledby)="([^"]+)"/g,
  )) {
    expect(ids).toContain(reference);
  }
});

test("two repositories with the same name differ in the list to choose from and in the name of each Revoke", () => {
  const OTHER = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819202";
  const GRANT_2 = "0192f2a0-7c3e-7a1b-8c4d-5e6f70819402";
  const grant = (id: string, repositoryId: string): GrantView => ({
    id,
    agentId: HERE,
    capability: "repo.read",
    repositoryId,
    providerConnectionId: null,
    createdAt: "2026-11-24T10:00:00.000Z",
    expiresAt: null,
    expired: false,
  });
  const html = render(
    describeGrantSection({
      agents: { kind: "known", state: AGENTS },
      repositories: {
        kind: "known",
        state: {
          status: "ready",
          revision: 1,
          workspaceId: AGENTS.workspaceId,
          projectId: AGENTS.projectId,
          links: "ready",
          repositories: [WEB, OTHER].map((repositoryId) => ({
            repositoryId,
            name: "web",
            linked: false,
            mountId: null,
            removable: true,
          })),
        },
      },
      grants: {
        kind: "known",
        state: {
          revision: 1,
          projectId: AGENTS.projectId,
          usable: true,
          grants: [grant(GRANT_1, WEB), grant(GRANT_2, OTHER)],
        },
      },
      agentGrants: NO_AGENT_GRANTS,
      connections: { kind: "pending" },
      form: INITIAL_GRANT_FORM,
      now: Date.parse("2026-11-24T12:00:00.000Z"),
      timeFormat: agentTimeFormat({ locale: "en-US", timeZone: "UTC" }),
    }),
  );
  expect(html).toContain(
    `<option value="${WEB}">web (1)</option><option value="${OTHER}">web (2)</option>`,
  );
  expect(html).toContain('aria-label="Revoke repo.read on web (1)"');
  expect(html).toContain('aria-label="Revoke repo.read on web (2)"');
});

test("the form cannot be sent without a scope, and its lists wait while an action does", () => {
  const notReady = render({
    ...VIEW,
    form: { ...FORM, scopeId: null, ready: false },
  });
  expect(notReady).toContain(
    '<button type="submit" disabled="">Grant</button>',
  );
  const confirming = render({ ...VIEW, form: CONFIRMING_FORM });
  expect(confirming).toContain(
    `<button type="submit" disabled="">${GRANT_MESSAGES.submitConfirmation}</button>`,
  );
  const running = render(VIEW, { ...IDLE_GRANT_ACTIONS, running: true });
  expect(running.match(/<select [^>]*disabled=""/g)).toHaveLength(4);
  expect(running).toContain(
    `<p id="${GRANT_RESULT_ID}" role="status" tabindex="-1">${GRANT_MESSAGES.running}</p>`,
  );
  const done = render(VIEW, {
    running: false,
    agentId: HERE,
    message: "The permission was granted.",
  });
  expect(done).toContain(
    `<p id="${GRANT_RESULT_ID}" role="status" tabindex="-1">The permission was granted.</p>`,
  );
});

test("while an action runs, Grant and Revoke stay focusable and do nothing, so that the focus stays on the one that the person used", () => {
  for (const [view, labels] of [
    [VIEW, ["Grant", "Revoke"]],
    [
      { ...VIEW, form: SHELL_FORM },
      [GRANT_MESSAGES.submitConfirmation, "Revoke"],
    ],
    [ELSEWHERE_VIEW, ["Revoke"]],
  ] as const) {
    for (const running of [true, false]) {
      const { calls, handlers } = recorder();
      const elements = elementsOf(
        GrantSectionContent({
          view,
          actions: { ...IDLE_GRANT_ACTIONS, running },
          handlers,
        }),
      );
      const buttons = elements.filter((element) => element.type === "button");
      expect(buttons.map((button) => button.props.children)).toEqual(labels);
      for (const button of buttons) {
        expect(button.props.disabled ?? false).toBe(false);
        expect(button.props["aria-disabled"]).toBe(
          running ? "true" : undefined,
        );
        button.props.onClick?.({ currentTarget: "the button" });
      }
      // The browser submits the form for a button that is only inert.
      const form = elements.find((element) => element.type === "form");
      let prevented = false;
      form?.props.onSubmit?.({
        preventDefault: () => {
          prevented = true;
        },
      });
      expect(prevented).toBe(form !== undefined);
      expect(calls.map(([kind]) => kind)).toEqual(
        running ? [] : form === undefined ? ["revoke"] : ["revoke", "grant"],
      );
    }
  }
});

test("each control reports its choice, the form sends its agent and its form, and a revoke sends its grant with its button", () => {
  const { calls, handlers } = recorder();
  const elements = elementsOf(
    GrantSectionContent({ view: VIEW, actions: IDLE_GRANT_ACTIONS, handlers }),
  );
  const byId = (id: string) =>
    elements.find((element) => element.props.id === id)!;
  byId("grant-agent").props.onChange?.({ target: { value: SECOND } });
  byId("grant-capability").props.onChange?.({
    target: { value: "provider.use" },
  });
  byId("grant-scope").props.onChange?.({ target: { value: WEB } });
  byId("grant-expiry").props.onChange?.({ target: { value: "week" } });
  let prevented = false;
  elements
    .find((element) => element.type === "form")!
    .props.onSubmit?.({
      preventDefault: () => {
        prevented = true;
      },
    });
  elements
    .find(
      (element) => element.type === "button" && element.props.type === "button",
    )!
    .props.onClick?.({ currentTarget: "the button" });

  expect(prevented).toBe(true);
  expect(calls).toEqual([
    ["agent", SECOND],
    ["capability", "provider.use"],
    ["scope", WEB],
    ["expiry", "week"],
    ["grant", HERE, FORM],
    ["revoke", HERE, GRANT_1, "the button"],
  ]);
});

const ELSEWHERE = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192f3";

/** The owner's agent that another device hosts, selected, with its grants. */
const ELSEWHERE_VIEW: GrantSectionView = {
  kind: "form",
  agents: [
    { id: HERE, label: "Builder", grantable: true },
    {
      id: ELSEWHERE,
      label: "Laptop agent (on another device)",
      grantable: false,
    },
  ],
  agentId: ELSEWHERE,
  form: null,
  notes: [GRANT_MESSAGES.hostedElsewhere],
  grants: [
    {
      grantId: GRANT_1,
      capability: "terminal.execute",
      scope: "web",
      expiry: "Expires soon",
      expired: false,
      statements: [shellGitStatement(["git.push"])!],
    },
  ],
  grantsNote: undefined,
};

test("for the owner's agent that another device hosts, the section offers the agents and its grants with Revoke and the commit and push statement, but no form", () => {
  const html = render(ELSEWHERE_VIEW);
  expect(html).toContain('<label for="grant-agent">Agent</label>');
  expect(html).toContain(
    `<option value="${ELSEWHERE}" selected="">Laptop agent (on another device)</option>`,
  );
  expect(html).toContain(`<option value="${HERE}">Builder</option>`);
  // No grant control: only the host device grants.
  expect(html).not.toMatch(/<form[\s>]/);
  expect(html).not.toContain('id="grant-capability"');
  expect(html).not.toContain('type="submit"');
  // The note on the agent describes the agent list while it shows.
  expect(html).toContain(
    `<p id="${grantAgentNoteId(0)}" class="grant-note">${GRANT_MESSAGES.hostedElsewhere.replaceAll("'", "&#x27;")}</p>`,
  );
  expect(html).toMatch(
    new RegExp(
      `<select id="grant-agent" [^>]*aria-describedby="${grantAgentNoteId(0)}"`,
    ),
  );
  expect(html).toContain(
    'aria-label="Revoke terminal.execute on web">Revoke</button>',
  );
  expect(html).toContain('class="grant-warning"');
  // The sentence on the read is always there, and announced as it changes.
  expect(html).toContain(`<p id="${GRANT_LIST_STATUS_ID}" role="status"></p>`);
  for (const note of [
    GRANT_MESSAGES.agentGrantsPending,
    GRANT_MESSAGES.noGrants,
    AGENT_GRANTS_PROBLEM_MESSAGES.not_found,
  ]) {
    expect(
      render({ ...ELSEWHERE_VIEW, grants: [], grantsNote: note }),
    ).toContain(
      `<p id="${GRANT_LIST_STATUS_ID}" class="grant-note" role="status">${note}</p>`,
    );
  }
  // Every ID is unique, and every label and description names an element.
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
  expect(new Set(ids).size).toBe(ids.length);
  for (const [, references] of html.matchAll(
    /\s(?:for|aria-labelledby|aria-describedby)="([^"]+)"/g,
  )) {
    for (const reference of references!.split(" ")) {
      expect(ids).toContain(reference);
    }
  }

  const { calls, handlers } = recorder();
  const elements = elementsOf(
    GrantSectionContent({
      view: ELSEWHERE_VIEW,
      actions: IDLE_GRANT_ACTIONS,
      handlers,
    }),
  );
  elements
    .find((element) => element.props.id === "grant-agent")!
    .props.onChange?.({ target: { value: HERE } });
  elements
    .find(
      (element) => element.type === "button" && element.props.type === "button",
    )!
    .props.onClick?.({ currentTarget: "the button" });
  expect(calls).toEqual([
    ["agent", HERE],
    ["revoke", ELSEWHERE, GRANT_1, "the button"],
  ]);
  // While an action waits, the agents wait too.
  const running = render(ELSEWHERE_VIEW, {
    ...IDLE_GRANT_ACTIONS,
    running: true,
  });
  expect(running.match(/<select [^>]*disabled=""/g)).toHaveLength(1);
});

test("without a grantable agent, or while the agents are not known, the section shows its sentence and no control", () => {
  for (const view of [
    {
      kind: "form",
      agents: [],
      agentId: null,
      form: null,
      notes: [GRANT_MESSAGES.noGrantableAgent],
      grants: [],
      grantsNote: undefined,
    } as const,
    { kind: "message", text: GRANT_MESSAGES.pending } as const,
  ]) {
    const html = render(view);
    expect(html).not.toMatch(/<(?:button|input|select|form)[\s>]/);
  }
  expect(
    render({
      kind: "form",
      agents: [],
      agentId: null,
      form: null,
      notes: [GRANT_MESSAGES.noGrantableAgent],
      grants: [],
      grantsNote: undefined,
    }),
  ).toContain(GRANT_MESSAGES.noGrantableAgent.replaceAll("'", "&#x27;"));
});

test("with the bridges, the screen subscribes once it is shown and first says that it checks the agents", () => {
  const unused = () => {
    throw new Error("not called while rendering on the server");
  };
  const html = renderToString(
    <PermissionsScreen
      agents={
        {
          getState: unused,
          subscribeState: unused,
          requestRun: unused,
          takeRunRequestOutcome: unused,
          stopRun: unused,
          createAgent: unused,
        } as AgentBridge
      }
      projectRepositories={
        {
          getState: unused,
          subscribeState: unused,
        } as unknown as ProjectRepositoriesBridge
      }
      grants={
        {
          getState: unused,
          subscribeState: unused,
          listProviderConnections: unused,
          grant: unused,
          revoke: unused,
          listAgentGrants: unused,
        } as GrantBridge
      }
    />,
  );
  expect(html).toContain(
    `<section class="grant-section"><h3 id="grant-title">Grant a permission</h3><p class="placeholder-note">${GRANT_MESSAGES.pending}</p></section>`,
  );
});

test("the shell is shown as the highest risk with what a shell can do, an expiry that cannot be removed, and a Grant that asks for the confirmation", () => {
  const html = render({ ...VIEW, form: SHELL_FORM });

  expect(html).toContain(
    '<option value="terminal.execute" selected="">terminal.execute (Highest risk)</option>',
  );
  expect(html).toContain(
    '<div id="grant-capability-about" class="grant-capability" data-risk="highest"><p class="capability-risk">Highest risk</p><p>Run a shell that starts in the repository.</p><p>A shell runs as the user of the agent&#x27;s device. The repository is only where it starts: it is not a sandbox.</p><p>A shell can read and change files outside the repository, use the network, run <code>git commit</code> and <code>git push</code>, and read the credentials stored for that user, including local AI provider credentials.</p><p>So a shell can send files and those credentials over the network.</p></div>',
  );
  // No choice without an expiry, and a note that says why.
  expect(html).not.toContain('<option value="none"');
  expect(html).toContain(
    '<select id="grant-expiry" aria-describedby="grant-expiry-note">',
  );
  expect(html).toContain(
    `<p id="grant-expiry-note" class="grant-note">${GRANT_MESSAGES.shellExpiry}</p>`,
  );
  expect(html).toContain(
    `<button type="submit">${GRANT_MESSAGES.submitConfirmation}</button>`,
  );
  // No confirmation before the person asks for it.
  expect(html).not.toContain("grant-confirmation");
  expect(html).not.toContain(GRANT_MESSAGES.confirm);
});

test("the confirmation shows its text, the grant as the form shows it, and the warning where it applies, with Cancel first and Confirm and grant", () => {
  const html = render({ ...VIEW, form: CONFIRMING_FORM });

  expect(html).toContain(
    '<div class="grant-confirmation" role="group" aria-labelledby="grant-confirm-title" aria-describedby="grant-confirm-text grant-confirm-grant grant-confirm-warning-0" data-risk="highest"><h4 id="grant-confirm-title">Confirm the highest-risk permission</h4><p id="grant-confirm-text">Allow this agent to run a shell in this repository? The shell runs as the user of the agent&#x27;s device and is not limited to the repository: it can read and change files outside the repository, use the network, commit and push, and read the credentials stored for that user, including local AI provider credentials.</p><dl id="grant-confirm-grant" class="grant-confirmation-grant"><dt>Agent</dt><dd>Builder</dd><dt>Permission</dt><dd><code>terminal.execute</code></dd><dt>Repository</dt><dd>web</dd><dt>Expires</dt><dd>1 day</dd></dl><p id="grant-confirm-warning-0" class="grant-warning">This agent does not have <code>git.push</code> on this repository, but the shell can still commit and push.</p><button type="button" autofocus="">Cancel</button> <button type="button">Confirm and grant</button></div>',
  );
  // Every ID is unique, and every reference, each of a list, names an
  // element.
  const references = (markup: string) => {
    const ids = [...markup.matchAll(/\sid="([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(new Set(ids).size).toBe(ids.length);
    const named = [
      ...markup.matchAll(
        /\s(?:for|aria-labelledby|aria-describedby)="([^"]+)"/g,
      ),
    ].flatMap(([, reference]) => reference!.split(" "));
    for (const reference of named) {
      expect(ids).toContain(reference);
    }
    return named;
  };
  references(html);
  // A screen reader reads the text, the grant, and every warning when the
  // focus enters the group on "Cancel", with no warning or with several.
  const describedBy = (statements: GrantConfirmationView["statements"]) => {
    const markup = render({
      ...VIEW,
      form: {
        ...CONFIRMING_FORM,
        confirmation: { ...CONFIRMING_FORM.confirmation!, statements },
      },
    });
    references(markup);
    return /<div class="grant-confirmation"[^>]* aria-describedby="([^"]+)"/.exec(
      markup,
    )?.[1];
  };
  expect(describedBy([])).toBe("grant-confirm-text grant-confirm-grant");
  expect(
    describedBy([
      shellGitStatement(["git.push"])!,
      shellGitStatement("unknown")!,
    ]),
  ).toBe(
    "grant-confirm-text grant-confirm-grant grant-confirm-warning-0 grant-confirm-warning-1",
  );
  // While an action runs, the confirmation waits too.
  expect(
    render(
      { ...VIEW, form: CONFIRMING_FORM },
      { ...IDLE_GRANT_ACTIONS, running: true },
    ),
  ).toContain(
    '<button type="button" autofocus="" disabled="">Cancel</button> <button type="button" disabled="">Confirm and grant</button>',
  );

  const { calls, handlers } = recorder();
  const elements = elementsOf(
    GrantSectionContent({
      view: { ...VIEW, form: CONFIRMING_FORM },
      actions: IDLE_GRANT_ACTIONS,
      handlers,
    }),
  );
  const button = (text: string) =>
    elements.find(
      (element) => element.type === "button" && element.props.children === text,
    )!;
  expect(button(GRANT_MESSAGES.cancel).props).toMatchObject({
    autoFocus: true,
  });
  button(GRANT_MESSAGES.cancel).props.onClick?.({ currentTarget: null });
  button(GRANT_MESSAGES.confirm).props.onClick?.({ currentTarget: null });
  expect(calls).toEqual([["cancel"], ["confirm", CONFIRMING_FORM]]);
});

test("an active shell grant in the list says that the shell can still commit and push", () => {
  const html = render({
    ...VIEW,
    grants: [
      {
        grantId: GRANT_1,
        capability: "terminal.execute",
        scope: "web",
        expiry: "Expires soon",
        expired: false,
        statements: [shellGitStatement(["git.commit", "git.push"])!],
      },
    ],
  });
  expect(html).toContain(
    '<li class="grant-item"><code>terminal.execute</code> <span>web</span> <span class="grant-expiry">Expires soon</span> <button type="button" aria-label="Revoke terminal.execute on web">Revoke</button><p class="grant-warning">This agent has neither <code>git.commit</code> nor <code>git.push</code> on this repository, but the shell can still commit and push.</p></li>',
  );
});

/** The open project's agents for the wiring tests: one grantable here. */
const AGENTS: AgentActivityView = {
  status: "ready",
  revision: 1,
  workspaceId: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a1",
  projectId: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192e1",
  agents: [
    {
      id: HERE,
      name: "Builder",
      ownerName: "Ada",
      disabledAt: null,
      ownedByMe: true,
      grantableHere: true,
      hostedElsewhere: false,
    },
    {
      id: SECOND,
      name: "Reviewer",
      ownerName: "Ada",
      disabledAt: null,
      ownedByMe: true,
      grantableHere: true,
      hostedElsewhere: false,
    },
  ],
  unfinishedRuns: [],
  moreUnfinishedRuns: 0,
  finishedRuns: [],
};

/** The section that the form state gives, with the agents `agents`. */
function sectionOf(
  form: GrantFormState,
  agents: AgentActivityView["agents"] = AGENTS.agents,
): GrantSectionView {
  return describeGrantSection({
    agents: { kind: "known", state: { ...AGENTS, agents } },
    repositories: {
      kind: "known",
      state: {
        status: "ready",
        revision: 1,
        workspaceId: AGENTS.workspaceId,
        projectId: AGENTS.projectId,
        links: "ready",
        repositories: [
          {
            repositoryId: WEB,
            name: "web",
            linked: false,
            mountId: null,
            removable: true,
          },
        ],
      },
    },
    grants: { kind: "pending" },
    agentGrants: NO_AGENT_GRANTS,
    connections: { kind: "pending" },
    form,
    now: Date.parse("2026-11-24T12:00:00.000Z"),
    timeFormat: agentTimeFormat({ locale: "en-US", timeZone: "UTC" }),
  });
}

/**
 * The hook's loop without the hook: a form state, the view that it gives,
 * the handlers for it, and the grants that reached the actions.
 */
function wiring(
  sending: Pick<GrantActions, "grant" | "revoke"> | undefined = undefined,
) {
  let state: GrantFormState = INITIAL_GRANT_FORM;
  const granted: unknown[][] = [];
  const ends: ConfirmationEnd[] = [];
  const actions: SectionGrantActions = {
    ...(sending ?? {
      grant: async (agentId, request) => {
        granted.push([agentId, request]);
      },
      revoke: async () => {},
    }),
    agentChosen: () => {},
  };
  const section = () => sectionOf(state);
  const form = () => {
    const view = section();
    if (view.kind !== "form" || view.form === null) {
      throw new Error("no form");
    }
    return view.form;
  };
  const handlers = () =>
    grantSectionHandlers(
      state,
      (change) => {
        state = change(state);
      },
      actions,
      (end) => ends.push(end),
    );
  return { section, form, handlers, granted, ends, state: () => state };
}

test("a standard capability is granted at once, without the confirmation flag", () => {
  const { form, handlers, granted } = wiring();
  handlers().onScope(WEB);
  handlers().onGrant(HERE, form());
  expect(granted).toEqual([
    [HERE, { capability: "repo.read", scopeId: WEB, lifetimeSeconds: null }],
  ]);
});

test("no grant of the shell is sent without the person's confirmation, and the confirmation sends it with confirmedHighestRisk", () => {
  const { form, handlers, granted, state } = wiring();
  handlers().onCapability("terminal.execute");
  handlers().onScope(WEB);
  expect(form().expiryId).toBe("day");
  // "Grant" only asks.
  handlers().onGrant(HERE, form());
  expect(granted).toEqual([]);
  expect(state().confirming).toEqual(SHELL_PENDING);
  expect(form().confirmation?.text).toBe(
    HIGHEST_RISK_CONFIRMATIONS["terminal.execute"],
  );
  // A second "Grant" while it waits sends nothing either.
  handlers().onGrant(HERE, form());
  expect(granted).toEqual([]);
  // The confirmation sends it once, and ends.
  handlers().onConfirm(form());
  expect(granted).toEqual([
    [HERE, { ...SHELL_REQUEST, confirmedHighestRisk: true }],
  ]);
  expect(state().confirming).toBeNull();
  expect(form().confirmation).toBeUndefined();
  // A confirmation of the view that is gone sends nothing again.
  handlers().onConfirm(CONFIRMING_FORM);
  expect(granted).toHaveLength(1);
});

test("cancelling the confirmation, or changing the agent, the capability, the scope, or the expiry during it, sends nothing", () => {
  const changes: [string, (handlers: GrantSectionHandlers) => void][] = [
    ["cancel", (handlers) => handlers.onCancel()],
    ["agent", (handlers) => handlers.onAgent(SECOND)],
    ["capability", (handlers) => handlers.onCapability("repo.write")],
    ["scope", (handlers) => handlers.onScope(WEB)],
    ["expiry", (handlers) => handlers.onExpiry("week")],
  ];
  for (const [label, change] of changes) {
    const { form, handlers, granted, state } = wiring();
    handlers().onCapability("terminal.execute");
    handlers().onScope(WEB);
    handlers().onGrant(HERE, form());
    const asked = form();
    expect(asked.confirmation, label).toBeDefined();

    change(handlers());
    expect(state().confirming, label).toBeNull();
    expect(form().confirmation, label).toBeUndefined();
    // Neither the confirmation that was shown nor the form now sends it.
    handlers().onConfirm(asked);
    handlers().onConfirm(form());
    expect(granted, label).toEqual([]);
  }
});

test("once the person ends the confirmation, the focus goes back to Grant after Cancel, and to the sentence after an action after a confirmation that sent", () => {
  const asking = () => {
    const wired = wiring();
    wired.handlers().onCapability("terminal.execute");
    wired.handlers().onScope(WEB);
    wired.handlers().onGrant(HERE, wired.form());
    expect(wired.form().confirmation).toBeDefined();
    return wired;
  };

  const cancelled = asking();
  cancelled.handlers().onCancel();
  expect(cancelled.ends).toEqual(["cancelled"]);
  expect(
    focusAfterConfirmation(
      "cancelled",
      cancelled.section(),
      IDLE_GRANT_ACTIONS,
    ),
  ).toBe("submit");

  const sent = asking();
  sent.handlers().onConfirm(sent.form());
  expect(sent.granted).toHaveLength(1);
  expect(sent.ends).toEqual(["sent"]);
  // "Grant" does nothing while the request waits.
  expect(
    focusAfterConfirmation("sent", sent.section(), {
      ...IDLE_GRANT_ACTIONS,
      running: true,
    }),
  ).toBe("result");

  // A confirmation of another grant than the one that waits sends
  // nothing, and leaves "Grant" to use again.
  const other = asking();
  const asked = other.form();
  other.handlers().onConfirm({
    ...asked,
    confirmation: {
      ...asked.confirmation!,
      pending: { ...SHELL_PENDING, agentId: SECOND },
    },
  });
  expect(other.granted).toEqual([]);
  expect(other.ends).toEqual(["not_sent"]);
  expect(other.state().confirming).toBeNull();

  // Once nothing waits, the handlers end nothing, so a later render
  // does not move the focus.
  const stale = asking();
  const shown = stale.form();
  stale.handlers().onExpiry("week");
  stale.handlers().onConfirm(shown);
  stale.handlers().onCancel();
  expect(stale.granted).toEqual([]);
  expect(stale.ends).toEqual([]);

  // Every other change ends nothing that moves the focus.
  const changed = asking();
  changed.handlers().onScope(WEB);
  changed.handlers().onAgent(SECOND);
  expect(changed.ends).toEqual([]);

  // The two places take the hook's refs, and the sentence can take the
  // focus without being in the tab order.
  const focus = {
    submit: createRef<HTMLButtonElement>(),
    result: createRef<HTMLParagraphElement>(),
  };
  const elements = elementsOf(
    GrantSectionContent({
      view: { ...VIEW, form: SHELL_FORM },
      actions: IDLE_GRANT_ACTIONS,
      handlers: recorder().handlers,
      focus,
    }),
  );
  const submit = elements.filter(
    (element) => element.type === "button" && element.props.type === "submit",
  );
  expect(submit).toHaveLength(1);
  expect(submit[0]!.props.ref).toBe(focus.submit);
  const result = elements.find(
    (element) => element.props.id === GRANT_RESULT_ID,
  )!;
  expect(result.props.ref).toBe(focus.result);
  expect(result.props.tabIndex).toBe(-1);
});

// The section's source as text, for the hook's part that needs a DOM to run.
const SOURCES = import.meta.glob<string>(["./PermissionGrants.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
});

/** `source` without its comments, with every run of white space as one space and no space or comma inside a call's brackets. */
function wiringOf(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\s+/g, " ")
    .replace(/\( /g, "(")
    .replace(/,? \)/g, ")");
}

test("a revocation tells its button before it is sent, and once the grant's row left the page and the focus fell to the page, the hook moves the focus to the sentence after an action", () => {
  const calls: unknown[][] = [];
  const revoke = (actions: SectionGrantActions | undefined) =>
    grantSectionHandlers(
      INITIAL_GRANT_FORM,
      () => {},
      actions,
      () => {},
      (button) => calls.push(["button", button]),
    ).onRevoke(HERE, GRANT_1, null);
  revoke({
    grant: async () => {},
    revoke: async (agentId, grantId) => {
      calls.push(["revoke", agentId, grantId]);
    },
    agentChosen: () => {},
  });
  expect(calls).toEqual([
    ["button", null],
    ["revoke", HERE, GRANT_1],
  ]);
  // Without the bridge nothing is sent, so nothing is remembered.
  calls.length = 0;
  revoke(undefined);
  expect(calls).toEqual([]);

  // `decideFocusAfterLeave` has its own tests in JoinRequests.test.tsx.
  // The effect runs after every render, because each view and the end of
  // the action can be the one that decides.
  const code = wiringOf(SOURCES["./PermissionGrants.tsx"] ?? "");
  expect(code).toContain("const revoked = useRef<Element | null>(null);");
  expect(code).toContain("(button) => { revoked.current = button; }");
  expect(code).toContain(
    "useEffect(() => { if (decideFocusAfterLeave(revoked, false, actionsView.running, document.activeElement, document.body)) { resultRef.current?.focus(); } });",
  );
});

test("confirming twice with the same handlers sends the grant once", async () => {
  // A bridge whose answer waits, as while the server has not answered.
  const sent: unknown[][] = [];
  let answer: (result: GrantCapabilityResult) => void = () => {};
  const views: GrantActionsView[] = [];
  const actions = createGrantActions(
    {
      grant: (agentId, request) => {
        sent.push([agentId, request]);
        return new Promise((resolve) => {
          answer = resolve;
        });
      },
      revoke: () => Promise.reject(new Error("not called")),
    },
    (view) => views.push(view),
  );
  const { form, handlers } = wiring(actions);
  handlers().onCapability("terminal.execute");
  handlers().onScope(WEB);
  handlers().onGrant(HERE, form());
  const shown = form();

  // A double click reaches the same handlers, made for the state that
  // waits for the confirmation, before the section is drawn again.
  const same = handlers();
  same.onConfirm(shown);
  same.onConfirm(shown);
  expect(sent).toEqual([
    [HERE, { ...SHELL_REQUEST, confirmedHighestRisk: true }],
  ]);
  answer({ outcome: "ok", grantId: GRANT_1 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(sent).toHaveLength(1);
  expect(views.at(-1)).toEqual({
    running: false,
    agentId: HERE,
    message: GRANT_RESULT_MESSAGES.granted,
  });
});

test("every revocation that ended, whatever its outcome, bumps the section's refresh, so that an agent on another device is read again; a grant does not", async () => {
  const bumps: ((count: number) => number)[] = [];
  let revoked: () => Promise<{ readonly outcome: "ok" }> = () =>
    Promise.resolve({ outcome: "ok" });
  const actions = sectionGrantActions(
    {
      grant: () => Promise.resolve({ outcome: "ok", grantId: GRANT_1 }),
      revoke: () => revoked(),
    },
    () => {},
    (change) => bumps.push(change),
  );
  await actions.grant(HERE, {
    capability: "repo.read",
    scopeId: WEB,
    lifetimeSeconds: null,
  });
  expect(bumps).toEqual([]);
  await actions.revoke(HERE, GRANT_1);
  expect(bumps).toHaveLength(1);
  revoked = () => Promise.reject(new Error("lost"));
  await actions.revoke(HERE, GRANT_1);
  expect(bumps).toHaveLength(2);
  // Each bump counts one more, from whatever count the section holds.
  expect(bumps.map((bump) => bump(3))).toEqual([4, 4]);
});

const PROJECT = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192e1";
const OTHER_PROJECT = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192e2";
const READ_WEB = {
  capability: "repo.read",
  scopeId: WEB,
  lifetimeSeconds: null,
} as const;

/** The actions that the shell holds, over calls that the test answers. */
function heldHarness() {
  const answers: ((result: unknown) => void)[] = [];
  const calls: string[] = [];
  const call = (name: string) => () =>
    new Promise<never>((resolve) => {
      calls.push(name);
      answers.push(resolve as (result: unknown) => void);
    });
  const held = createHeldGrantActions({
    grant: call("grant"),
    revoke: call("revoke"),
  });
  return {
    held,
    calls,
    answer: async (result: GrantCapabilityResult | RevokeGrantResult) => {
      answers.shift()!(result);
      await settled();
    },
    /**
     * Opens the project's screen; `view` is what it gets last. With `draws`
     * false, the section draws no sentence, as while the agents load.
     */
    open: (projectId: string, draws = true) => {
      let view: HeldGrantActionsView | undefined;
      const leave = held.show(projectId, (next) => {
        view = next;
        if (draws && next.message !== undefined) {
          held.answerShown(projectId);
        }
      });
      return {
        view: () => view,
        leave: async () => {
          leave();
          await settled();
        },
      };
    },
  };
}

/** Lets the promises that wait settle. */
async function settled(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await Promise.resolve();
  }
}

test("the answer of a grant or a revocation that comes after the person left the screen shows when the person comes back, once", async () => {
  const harness = heldHarness();
  const granted: GrantCapabilityResult = { outcome: "ok", grantId: GRANT_1 };
  const refused: RevokeGrantResult = {
    outcome: "refused",
    reason: "conflict",
    retryAfterMs: null,
  };
  for (const [act, result, message] of [
    [
      () => harness.held.actions(PROJECT).grant(HERE, READ_WEB),
      granted,
      describeGrantResult(granted),
    ],
    [
      () => harness.held.actions(PROJECT).revoke(HERE, GRANT_1),
      refused,
      describeRevokeResult(refused),
    ],
  ] as const) {
    const first = harness.open(PROJECT);
    void act();
    expect(first.view()).toMatchObject({ running: true });
    await first.leave();
    await harness.answer(result);

    const second = harness.open(PROJECT);
    expect(second.view()).toMatchObject({ running: false, message });
    await second.leave();
    // The person saw it: the next opening starts without it.
    const third = harness.open(PROJECT);
    expect(third.view()).toMatchObject({ running: false, message: undefined });
    await third.leave();
  }
});

test("an action that still runs when the person comes back waits on, sends no second one, and shows its answer there", async () => {
  const harness = heldHarness();
  const first = harness.open(PROJECT);
  void harness.held.actions(PROJECT).revoke(HERE, GRANT_1);
  await first.leave();

  const second = harness.open(PROJECT);
  expect(second.view()).toMatchObject({ running: true, message: undefined });
  void harness.held.actions(PROJECT).grant(HERE, READ_WEB);
  expect(harness.calls).toEqual(["revoke"]);
  // The end of the revocation tells the screen to read the grants again.
  const { revocations } = second.view()!;
  await harness.answer({ outcome: "ok" });
  expect(second.view()).toMatchObject({
    running: false,
    message: GRANT_RESULT_MESSAGES.revoked,
    revocations: revocations + 1,
  });
});

test("an answer that the person saw ends with the screen, also when the screen starts its effects twice", async () => {
  const harness = heldHarness();
  const first = harness.open(PROJECT);
  void harness.held.actions(PROJECT).grant(HERE, READ_WEB);
  await harness.answer({ outcome: "ok", grantId: GRANT_1 });
  expect(first.view()).toMatchObject({
    message: GRANT_RESULT_MESSAGES.granted,
  });
  await first.leave();
  const second = harness.open(PROJECT);
  expect(second.view()).toMatchObject({ message: undefined });

  // An answer that came while the person was away stays for the whole
  // opening, although React's development mode starts each effect twice.
  void harness.held.actions(PROJECT).grant(HERE, READ_WEB);
  await second.leave();
  await harness.answer({ outcome: "ok", grantId: GRANT_1 });
  harness.held.show(PROJECT, () => {})();
  const third = harness.open(PROJECT);
  await settled();
  expect(third.view()).toMatchObject({
    message: GRANT_RESULT_MESSAGES.granted,
  });
  await third.leave();
  expect(harness.open(PROJECT).view()).toMatchObject({ message: undefined });
});

test("an answer that the screen got but did not draw, as while the agents load, waits for the next return", async () => {
  const harness = heldHarness();
  const first = harness.open(PROJECT);
  void harness.held.actions(PROJECT).grant(HERE, READ_WEB);
  await first.leave();
  await harness.answer({ outcome: "ok", grantId: GRANT_1 });

  const loading = harness.open(PROJECT, false);
  await loading.leave();
  const drawn = harness.open(PROJECT);
  expect(drawn.view()).toMatchObject({
    message: GRANT_RESULT_MESSAGES.granted,
  });
  // The next action's answer is a new one, which was not drawn yet.
  void harness.held.actions(PROJECT).revoke(HERE, GRANT_1);
  await drawn.leave();
  await harness.answer({ outcome: "ok" });
  await harness.open(PROJECT, false).leave();
  const revoked = harness.open(PROJECT);
  expect(revoked.view()).toMatchObject({
    message: GRANT_RESULT_MESSAGES.revoked,
  });
  await revoked.leave();
  expect(harness.open(PROJECT).view()).toMatchObject({ message: undefined });
});

test("the answer shows in its own project only", async () => {
  const harness = heldHarness();
  const first = harness.open(PROJECT);
  void harness.held.actions(PROJECT).grant(HERE, READ_WEB);
  await first.leave();
  const other = harness.open(OTHER_PROJECT);
  expect(other.view()).toMatchObject({ running: false, message: undefined });
  await harness.answer({ outcome: "unknown" });
  expect(other.view()).toMatchObject({ running: false, message: undefined });
  await other.leave();
  expect(harness.open(PROJECT).view()).toMatchObject({
    message: GRANT_RESULT_MESSAGES.grantUnknown,
  });
});

test("a sign-out ends the answers of every project, and one that comes later shows nowhere", async () => {
  const harness = heldHarness();
  const answered = harness.open(PROJECT);
  void harness.held.actions(PROJECT).grant(HERE, READ_WEB);
  await answered.leave();
  await harness.answer({ outcome: "ok", grantId: GRANT_1 });
  const waiting = harness.open(OTHER_PROJECT);
  void harness.held.actions(OTHER_PROJECT).revoke(HERE, GRANT_1);

  harness.held.sessionEnded();
  expect(waiting.view()).toMatchObject({ running: false, message: undefined });
  await harness.answer({ outcome: "ok" });
  expect(waiting.view()).toMatchObject({ running: false, message: undefined });
  await waiting.leave();
  for (const projectId of [PROJECT, OTHER_PROJECT]) {
    expect(harness.open(projectId).view()).toMatchObject({
      running: false,
      message: undefined,
    });
  }
});

test("the wait that a refusal names counts from its answer when the person comes back", async () => {
  vi.useFakeTimers();
  try {
    const harness = heldHarness();
    const first = harness.open(PROJECT);
    void harness.held.actions(PROJECT).grant(HERE, READ_WEB);
    await first.leave();
    const refused = (retryAfterMs: number) =>
      ({ outcome: "refused", reason: "rate_limited", retryAfterMs }) as const;
    await harness.answer(refused(600_000));
    vi.advanceTimersByTime(240_000);
    expect(harness.open(PROJECT).view()).toMatchObject({
      message: describeGrantResult(refused(360_000)),
    });
  } finally {
    vi.useRealTimers();
  }
});

/**
 * The project's permission screen as the hook runs it, over the actions of
 * `harness`: a form state that starts new with each opening, the section
 * that is drawn from it, and its handlers. `draw` gives the selected agent
 * and the sentence of the section, and tells the actions once an answer is
 * drawn.
 */
function openScreen(
  harness: ReturnType<typeof heldHarness>,
  offered: AgentActivityView["agents"] = AGENTS.agents,
) {
  let chosen: GrantFormState = INITIAL_GRANT_FORM;
  let agents = offered;
  let actions: HeldGrantActionsView = { ...IDLE_GRANT_ACTIONS, revocations: 0 };
  const leave = harness.held.show(PROJECT, (next) => {
    actions = next;
  });
  const form = () => selectActionAgent(chosen, actions);
  const section = () => sectionOf(form(), agents);
  const handlers = () =>
    grantSectionHandlers(
      form(),
      (change) => {
        chosen = change(chosen);
      },
      harness.held.actions(PROJECT),
    );
  return {
    form,
    handlers,
    /** "Grant" of the form as it is drawn. */
    grant: () => {
      const view = section();
      if (view.kind !== "form" || view.form === null) {
        throw new Error("no form");
      }
      handlers().onGrant(view.form.agentId, view.form);
    },
    /** The confirmation as it is drawn. */
    confirm: () => {
      const view = section();
      if (view.kind !== "form" || view.form?.confirmation === undefined) {
        throw new Error("no confirmation");
      }
      handlers().onConfirm(view.form);
    },
    offer: (next: AgentActivityView["agents"]) => {
      agents = next;
    },
    draw: () => {
      const view = section();
      const sentence = elementsOf(
        GrantSectionContent({ view, actions, handlers: handlers() }),
      ).find((element) => element.props.id === GRANT_RESULT_ID)?.props.children;
      if (!actions.running && sentence !== undefined) {
        harness.held.answerShown(PROJECT);
      }
      return {
        agent: view.kind === "form" ? view.agentId : undefined,
        sentence,
      };
    },
    leave: async () => {
      leave();
      await settled();
    },
  };
}

/** Every kind of answer to a grant and to a revocation, with its sentence. */
const ANSWERS: readonly {
  readonly act: "grant" | "revoke";
  readonly result: GrantCapabilityResult | RevokeGrantResult;
  readonly sentence: string;
}[] = [
  ...(
    [
      { outcome: "ok", grantId: GRANT_1 },
      { outcome: "refused", reason: "conflict", retryAfterMs: null },
      { outcome: "refused", reason: "rate_limited", retryAfterMs: 60_000 },
      { outcome: "unknown" },
    ] as const
  ).map((result) => ({
    act: "grant" as const,
    result,
    sentence: describeGrantResult(result),
  })),
  ...(
    [
      { outcome: "ok" },
      { outcome: "refused", reason: "not_found", retryAfterMs: null },
      { outcome: "unknown" },
    ] as const
  ).map((result) => ({
    act: "revoke" as const,
    result,
    sentence: describeRevokeResult(result),
  })),
];

/** Grants or revokes for the second agent, which the person chooses first. */
function actForSecond(
  screen: ReturnType<typeof openScreen>,
  act: "grant" | "revoke",
): void {
  screen.handlers().onAgent(SECOND);
  if (act === "grant") {
    screen.handlers().onScope(WEB);
    screen.grant();
  } else {
    screen.handlers().onRevoke(SECOND, GRANT_1, null);
  }
}

test("choosing another agent ends the sentence of the last answer, whatever it says, and it does not come back with its agent", async () => {
  for (const { act, result, sentence } of ANSWERS) {
    const harness = heldHarness();
    const screen = openScreen(harness);
    actForSecond(screen, act);
    expect(screen.draw()).toEqual({
      agent: SECOND,
      sentence: GRANT_MESSAGES.running,
    });
    await harness.answer(result);
    expect(screen.draw()).toEqual({ agent: SECOND, sentence });
    // Another choice of the form leaves it.
    screen.handlers().onCapability("repo.write");
    expect(screen.draw()).toEqual({ agent: SECOND, sentence });

    screen.handlers().onAgent(HERE);
    expect(screen.draw()).toEqual({ agent: HERE, sentence: undefined });
    screen.handlers().onAgent(SECOND);
    expect(screen.draw()).toEqual({ agent: SECOND, sentence: undefined });
  }
});

test("an answer that comes while the person is away shows on the return with its agent selected, whatever it says, until the person chooses another one", async () => {
  for (const { act, result, sentence } of ANSWERS) {
    const harness = heldHarness();
    const first = openScreen(harness);
    actForSecond(first, act);
    first.draw();
    await first.leave();
    await harness.answer(result);

    const second = openScreen(harness);
    expect(second.draw()).toEqual({ agent: SECOND, sentence });
    second.handlers().onAgent(HERE);
    expect(second.draw()).toEqual({ agent: HERE, sentence: undefined });
    await second.leave();

    // Nothing is left of it: the next opening selects the first agent.
    const third = openScreen(harness);
    expect(third.draw()).toEqual({ agent: HERE, sentence: undefined });
  }
});

test("an action that still waits on the return has its agent selected, and its answer shows there", async () => {
  for (const { act, result, sentence } of ANSWERS) {
    const harness = heldHarness();
    const first = openScreen(harness);
    actForSecond(first, act);
    first.draw();
    await first.leave();

    const second = openScreen(harness);
    expect(second.draw()).toEqual({
      agent: SECOND,
      sentence: GRANT_MESSAGES.running,
    });
    await harness.answer(result);
    expect(second.draw()).toEqual({ agent: SECOND, sentence });
  }
});

test("an answer never shows under an agent that was chosen while its request waited, and shows once its own agent is selected", async () => {
  for (const { act, result, sentence } of ANSWERS) {
    const harness = heldHarness();
    const screen = openScreen(harness);
    actForSecond(screen, act);
    screen.handlers().onAgent(HERE);
    // The request goes on, and the lists wait for it.
    expect(screen.draw()).toEqual({
      agent: HERE,
      sentence: GRANT_MESSAGES.running,
    });
    await harness.answer(result);
    expect(screen.draw()).toEqual({ agent: HERE, sentence: undefined });
    screen.handlers().onAgent(SECOND);
    expect(screen.draw()).toEqual({ agent: SECOND, sentence });
  }
});

test("the answer for an agent that is no longer offered shows under no other agent, and waits until its agent is offered again", async () => {
  const [builder, reviewer] = AGENTS.agents;
  const harness = heldHarness();
  const first = openScreen(harness);
  actForSecond(first, "grant");
  first.draw();
  await first.leave();
  await harness.answer({ outcome: "unknown" });

  const without = openScreen(harness, [builder!]);
  expect(without.draw()).toEqual({ agent: HERE, sentence: undefined });
  await without.leave();
  const again = openScreen(harness, [builder!]);
  again.draw();
  again.offer([builder!, reviewer!]);
  expect(again.draw()).toEqual({
    agent: SECOND,
    sentence: GRANT_RESULT_MESSAGES.grantUnknown,
  });
  // Drawn, it ends with the screen.
  await again.leave();
  expect(openScreen(harness).draw()).toEqual({
    agent: HERE,
    sentence: undefined,
  });
});

test("while no agent is offered, the answer shows, because it can be read as no other agent's", async () => {
  const [builder, reviewer] = AGENTS.agents;
  const harness = heldHarness();
  const screen = openScreen(harness);
  actForSecond(screen, "grant");
  // Its agent is disabled while the request waits, and it was the only one.
  screen.offer([]);
  await harness.answer({
    outcome: "refused",
    reason: "conflict",
    retryAfterMs: null,
  });
  const sentence = `${GRANT_RESULT_MESSAGES.notGranted} ${GRANT_REFUSAL_MESSAGES.conflict}`;
  expect(screen.draw()).toEqual({ agent: null, sentence });
  screen.offer([builder!]);
  expect(screen.draw()).toEqual({ agent: HERE, sentence: undefined });
  screen.offer([builder!, reviewer!]);
  expect(screen.draw()).toEqual({ agent: SECOND, sentence });
});

test("the confirmation of a grant for an agent that a return selected is that agent's, and choosing another agent ends it with the sentence", async () => {
  const harness = heldHarness();
  const first = openScreen(harness);
  actForSecond(first, "revoke");
  await first.leave();
  await harness.answer({ outcome: "ok" });

  const second = openScreen(harness);
  second.handlers().onCapability("terminal.execute");
  second.handlers().onScope(WEB);
  second.grant();
  expect(second.form().confirming).toMatchObject({ agentId: SECOND });
  expect(second.draw()).toEqual({
    agent: SECOND,
    sentence: GRANT_RESULT_MESSAGES.revoked,
  });
  second.handlers().onAgent(HERE);
  expect(second.form().confirming).toBeNull();
  expect(second.draw()).toEqual({ agent: HERE, sentence: undefined });
  expect(harness.calls).toEqual(["revoke"]);

  // Confirmed, the answer belongs to the agent that the person confirmed.
  second.handlers().onAgent(SECOND);
  second.grant();
  second.confirm();
  expect(harness.calls).toEqual(["revoke", "grant"]);
  await second.leave();
  await harness.answer({ outcome: "ok", grantId: GRANT_1 });
  expect(openScreen(harness).draw()).toEqual({
    agent: SECOND,
    sentence: GRANT_RESULT_MESSAGES.granted,
  });
});

test("the hook draws the section with the agent of the action selected, and counts an answer as drawn only while its sentence shows", () => {
  const code = wiringOf(SOURCES["./PermissionGrants.tsx"] ?? "");
  expect(code).toContain(
    "const form = selectActionAgent(chosen, actionsView);",
  );
  expect(code).toContain(
    "const drawsAnswer = shownAnswer(view, actionsView) !== undefined;",
  );
  expect(code).toContain(
    "useEffect(() => { if (drawsAnswer) { heldActions?.answerShown(projectId); } }, [drawsAnswer, actionsView, heldActions, projectId]);",
  );
});
