import { useEffect, useMemo, useRef, useState, type Ref } from "react";
import type {
  AgentBridge,
  ConnectionBridge,
  GrantBridge,
  ProjectRepositoriesBridge,
  ProviderConnectionsBridge,
} from "../shared/desktop-bridge.ts";
import type { GrantRequestView } from "../shared/ipc-contract.ts";
import {
  agentTimeFormat,
  followAgentActivity,
  initialAgentPanelView,
} from "./agent-view.ts";
import {
  agentGrantsToRead,
  askConfirmation,
  changeGrantForm,
  confirmedGrantOf,
  createGrantActions,
  describeGrantSection,
  endConfirmation,
  endHiddenConfirmation,
  focusAfterConfirmation,
  followAgentGrants,
  followGrants,
  followGrantConnections,
  GRANT_MESSAGES,
  IDLE_GRANT_ACTIONS,
  INITIAL_GRANT_FORM,
  initialConnectionsView,
  initialGrantsView,
  nextAgentGrantExpiry,
  NO_AGENT_GRANTS,
  selectActionAgent,
  shownAnswer,
  submitGrant,
  type AgentChoice,
  type AgentGrantsPanelView,
  type ConfirmationEnd,
  type GrantActions,
  type GrantActionsView,
  type GrantConfirmationView,
  type GrantFormState,
  type GrantFormView,
  type GrantSectionView,
} from "./grant-view.ts";
import { keepHeldEnter } from "./held-enter.ts";
import { decideFocusAfterLeave } from "./JoinRequests.tsx";
import type { PermissionCapability } from "./permission-view.ts";
import {
  followProjectRepositories,
  initialProjectRepositoriesView,
} from "./project-repositories-view.ts";
import { MAX_CLOCK_WAIT_MS } from "./device-view.ts";
import { StatementText } from "./StatementText.tsx";

// The grant form and the grant list of the permission screen (#342), with
// the presentation rules of ADR 0015 (#77), and the grants of the owner's
// agents that another device hosts, which can only be revoked here (#345).
// The components below `PermissionGrants` use no hooks, so the tests render
// the markup and also call the components as functions, walk the returned
// elements, and invoke their event handlers; `grantSectionHandlers` is the
// hook's wiring without the hook.

/** What the person can do in the grant section. */
export interface GrantSectionHandlers {
  readonly onAgent: (agentId: string) => void;
  readonly onCapability: (capability: PermissionCapability) => void;
  readonly onScope: (scopeId: string) => void;
  readonly onExpiry: (expiryId: string) => void;
  /** "Grant": sends, or asks for the confirmation of the shell. */
  readonly onGrant: (agentId: string, form: GrantFormView) => void;
  /** The person confirmed the grant that the confirmation shows. */
  readonly onConfirm: (form: GrantFormView) => void;
  /** The person cancelled the confirmation: nothing is sent. */
  readonly onCancel: () => void;
  /** "Revoke", with its button, for the focus once the grant's row leaves. */
  readonly onRevoke: (
    agentId: string,
    grantId: string,
    button: Element | null,
  ) => void;
}

/** The actions that the section's handlers call. */
export interface SectionGrantActions extends GrantActions {
  /**
   * The person chose the agent: a sentence that was drawn for another one
   * ends. An action that waits goes on.
   */
  readonly agentChosen: (agentId: string) => void;
}

/** The ID of the sentence after an action, which a screen reader announces. */
export const GRANT_RESULT_ID = "grant-result";

/**
 * The ID of the sentence on the read of the grants of an agent that another
 * device hosts, which a screen reader announces (#345).
 */
export const GRANT_LIST_STATUS_ID = "grant-list-status";

/**
 * The ID of the section's note at `index` while it describes the selected
 * agent, which has no form here because another device hosts it.
 */
export function grantAgentNoteId(index: number): string {
  return `grant-agent-note-${index}`;
}

/**
 * Where the hook puts the focus once a confirmation has closed
 * (`focusAfterConfirmation`): the form's "Grant" and the sentence after an
 * action, which takes it as well once the row of a revoked grant left the
 * page.
 */
export interface GrantSectionFocus {
  readonly submit: Ref<HTMLButtonElement>;
  readonly result: Ref<HTMLParagraphElement>;
}

/**
 * The handlers of the section for the form state `current`: every change
 * goes through `changeGrantForm`, which ends a confirmation that waits;
 * "Grant" sends only a capability without its own confirmation and asks
 * for the confirmation of one with it; only the confirmation of the grant
 * that the form shows sends it, with `confirmedHighestRisk`. Another agent
 * ends the sentence of the last answer as well. `onEnded` hears how the
 * person ended a confirmation that waited, and `onRevoking` the button of a
 * revocation before it is sent, both for the focus.
 */
export function grantSectionHandlers(
  current: GrantFormState,
  update: (change: (state: GrantFormState) => GrantFormState) => void,
  actions: SectionGrantActions | undefined,
  onEnded: (end: ConfirmationEnd) => void = () => {},
  onRevoking: (button: Element | null) => void = () => {},
): GrantSectionHandlers {
  return {
    onAgent: (agentId) => {
      update((state) => changeGrantForm(state, { agentId }));
      actions?.agentChosen(agentId);
    },
    onCapability: (capability) =>
      update((state) => changeGrantForm(state, { capability })),
    onScope: (scopeId) =>
      update((state) => changeGrantForm(state, { scopeId })),
    onExpiry: (expiryId) =>
      update((state) => changeGrantForm(state, { expiryId })),
    onGrant: (_agentId, shown) => {
      const submission = submitGrant(shown);
      if (submission.kind === "confirm") {
        const { pending } = submission;
        update((state) => askConfirmation(state, pending));
      } else if (submission.kind === "send" && actions !== undefined) {
        void actions.grant(submission.agentId, submission.request);
      }
    },
    onConfirm: (shown) => {
      const confirmed = confirmedGrantOf(current, shown);
      update(endConfirmation);
      const sent = confirmed !== null && actions !== undefined;
      if (sent) {
        void actions.grant(confirmed.agentId, confirmed.request);
      }
      // Only a confirmation that waited ends, and moves the focus.
      if (current.confirming !== null) {
        onEnded(sent ? "sent" : "not_sent");
      }
    },
    onCancel: () => {
      update(endConfirmation);
      if (current.confirming !== null) {
        onEnded("cancelled");
      }
    },
    onRevoke: (agentId, grantId, button) => {
      if (actions !== undefined) {
        onRevoking(button);
        void actions.revoke(agentId, grantId);
      }
    },
  };
}

/**
 * The form of an agent that this device may grant for. While an action
 * runs, "Grant" stays focusable and does nothing (`aria-disabled`), so that
 * the focus stays on it.
 */
function GrantForm({
  form,
  running,
  handlers,
  submitRef,
}: {
  readonly form: GrantFormView;
  readonly running: boolean;
  readonly handlers: GrantSectionHandlers;
  readonly submitRef: Ref<HTMLButtonElement> | undefined;
}) {
  const scopeLabel =
    form.scopeKind === "repository"
      ? GRANT_MESSAGES.repositoryLabel
      : GRANT_MESSAGES.connectionLabel;
  const choose =
    form.scopeKind === "repository"
      ? GRANT_MESSAGES.chooseRepository
      : GRANT_MESSAGES.chooseConnection;
  return (
    <form
      className="grant-form"
      aria-labelledby="grant-title"
      onSubmit={(event) => {
        event.preventDefault();
        if (!running) {
          handlers.onGrant(form.agentId, form);
        }
      }}
    >
      <label htmlFor="grant-capability">{GRANT_MESSAGES.capabilityLabel}</label>
      <select
        id="grant-capability"
        value={form.capability}
        disabled={running}
        aria-describedby="grant-capability-about"
        onChange={(event) =>
          handlers.onCapability(event.target.value as PermissionCapability)
        }
      >
        {form.capabilities.map((choice) => (
          <option key={choice.capability} value={choice.capability}>
            {`${choice.capability} (${choice.riskLabel})`}
          </option>
        ))}
      </select>
      <div
        id="grant-capability-about"
        className="grant-capability"
        data-risk={form.risk}
      >
        <p className="capability-risk">{form.riskLabel}</p>
        <p>{form.meaning}</p>
        {[...form.details, ...form.statements].map((statement, index) => (
          <p key={index}>
            <StatementText statement={statement} />
          </p>
        ))}
      </div>
      <label htmlFor="grant-scope">{scopeLabel}</label>
      <select
        id="grant-scope"
        value={form.scopeId ?? ""}
        disabled={running || form.scopes.length === 0}
        aria-describedby={
          form.scopeNote === undefined ? undefined : "grant-scope-note"
        }
        onChange={(event) => handlers.onScope(event.target.value)}
      >
        <option value="" disabled>
          {choose}
        </option>
        {form.scopes.map((scope) => (
          <option key={scope.id} value={scope.id}>
            {scope.label}
          </option>
        ))}
      </select>
      {form.scopeNote === undefined ? null : (
        <p id="grant-scope-note" className="grant-note">
          {form.scopeNote}
        </p>
      )}
      <label htmlFor="grant-expiry">{GRANT_MESSAGES.expiryLabel}</label>
      <select
        id="grant-expiry"
        value={form.expiryId}
        disabled={running}
        aria-describedby={
          form.expiryNote === undefined ? undefined : "grant-expiry-note"
        }
        onChange={(event) => handlers.onExpiry(event.target.value)}
      >
        {form.expiries.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.label}
          </option>
        ))}
      </select>
      {form.expiryNote === undefined ? null : (
        <p id="grant-expiry-note" className="grant-note">
          {form.expiryNote}
        </p>
      )}
      <button
        ref={submitRef}
        type="submit"
        disabled={!form.ready || form.confirmation !== undefined}
        aria-disabled={running ? "true" : undefined}
      >
        {form.needsConfirmation
          ? GRANT_MESSAGES.submitConfirmation
          : GRANT_MESSAGES.submit}
      </button>
    </form>
  );
}

/**
 * The account's own agents: those that this device may grant for, and
 * those that another device hosts, whose grants can only be revoked here.
 * It stands outside the form, so that an agent without a form can be
 * chosen as well.
 */
function AgentPicker({
  agents,
  agentId,
  running,
  describedBy,
  onAgent,
}: {
  readonly agents: readonly AgentChoice[];
  readonly agentId: string;
  readonly running: boolean;
  /** The IDs of the notes on the selected agent, if any. */
  readonly describedBy: string | undefined;
  readonly onAgent: (agentId: string) => void;
}) {
  return (
    <div className="grant-agent">
      <label htmlFor="grant-agent">{GRANT_MESSAGES.agentLabel}</label>
      <select
        id="grant-agent"
        value={agentId}
        disabled={running}
        aria-describedby={describedBy}
        onChange={(event) => onAgent(event.target.value)}
      >
        {agents.map((agent) => (
          <option key={agent.id} value={agent.id}>
            {agent.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** The ID of the confirmation's text. */
export const GRANT_CONFIRM_TEXT_ID = "grant-confirm-text";
/** The ID of the grant that the confirmation shows. */
export const GRANT_CONFIRM_GRANT_ID = "grant-confirm-grant";

/** The ID of the confirmation's warning at `index`. */
export function grantConfirmWarningId(index: number): string {
  return `grant-confirm-warning-${index}`;
}

/**
 * The separate step of a highest-risk capability: what the person is asked
 * to confirm, the grant as the form shows it, and "Cancel" first, which
 * takes the focus. The group is described by its text, the grant, and its
 * warnings, so that a screen reader reads them when the focus enters it,
 * not only the group's name and "Cancel".
 */
function GrantConfirmation({
  form,
  confirmation,
  running,
  handlers,
}: {
  readonly form: GrantFormView;
  readonly confirmation: GrantConfirmationView;
  readonly running: boolean;
  readonly handlers: GrantSectionHandlers;
}) {
  const scopeLabel =
    form.scopeKind === "repository"
      ? GRANT_MESSAGES.repositoryLabel
      : GRANT_MESSAGES.connectionLabel;
  const described = [
    GRANT_CONFIRM_TEXT_ID,
    GRANT_CONFIRM_GRANT_ID,
    ...confirmation.statements.map((_, index) => grantConfirmWarningId(index)),
  ].join(" ");
  return (
    <div
      className="grant-confirmation"
      role="group"
      aria-labelledby="grant-confirm-title"
      aria-describedby={described}
      data-risk={form.risk}
      onKeyDown={keepHeldEnter}
    >
      <h4 id="grant-confirm-title">{GRANT_MESSAGES.confirmTitle}</h4>
      <p id={GRANT_CONFIRM_TEXT_ID}>{confirmation.text}</p>
      <dl id={GRANT_CONFIRM_GRANT_ID} className="grant-confirmation-grant">
        <dt>{GRANT_MESSAGES.agentLabel}</dt>
        <dd>{confirmation.agent}</dd>
        <dt>{GRANT_MESSAGES.capabilityLabel}</dt>
        <dd>
          <code>{confirmation.pending.request.capability}</code>
        </dd>
        <dt>{scopeLabel}</dt>
        <dd>{confirmation.scope}</dd>
        <dt>{GRANT_MESSAGES.expiryLabel}</dt>
        <dd>{confirmation.expiry}</dd>
      </dl>
      {confirmation.statements.map((statement, index) => (
        <p
          key={index}
          id={grantConfirmWarningId(index)}
          className="grant-warning"
        >
          <StatementText statement={statement} />
        </p>
      ))}
      <button
        type="button"
        autoFocus
        disabled={running}
        onClick={() => handlers.onCancel()}
      >
        {GRANT_MESSAGES.cancel}
      </button>{" "}
      <button
        type="button"
        disabled={running}
        onClick={() => handlers.onConfirm(form)}
      >
        {GRANT_MESSAGES.confirm}
      </button>
    </div>
  );
}

/**
 * The grant section: the account's own agents, the form for an agent that
 * this device may grant for, the confirmation of a highest-risk capability
 * while it waits, the selected agent's grants with a revoke control each,
 * also for an agent that another device hosts, and the sentence after the
 * last action.
 */
export function GrantSectionContent({
  view,
  actions,
  handlers,
  focus,
}: {
  readonly view: GrantSectionView;
  readonly actions: GrantActionsView;
  readonly handlers: GrantSectionHandlers;
  /** Where the hook puts the focus after a confirmation or a revocation; optional, the hook passes it. */
  readonly focus?: GrantSectionFocus;
}) {
  // The selected agent without a form is hosted on another device: the
  // notes say so, and describe the agent list while they show.
  const agentNotes =
    view.kind === "form" &&
    view.agentId !== null &&
    view.form === null &&
    view.notes.length > 0;
  // A subsection without a name, so that it adds no landmark region.
  return (
    <section className="grant-section">
      <h3 id="grant-title">{GRANT_MESSAGES.title}</h3>
      {view.kind === "message" ? (
        <p className="placeholder-note">{view.text}</p>
      ) : (
        <>
          {view.agentId === null ? null : (
            <AgentPicker
              agents={view.agents}
              agentId={view.agentId}
              running={actions.running}
              describedBy={
                agentNotes
                  ? view.notes
                      .map((_, index) => grantAgentNoteId(index))
                      .join(" ")
                  : undefined
              }
              onAgent={handlers.onAgent}
            />
          )}
          {view.form === null ? null : (
            <GrantForm
              form={view.form}
              running={actions.running}
              handlers={handlers}
              submitRef={focus?.submit}
            />
          )}
          {view.form?.confirmation === undefined ? null : (
            <GrantConfirmation
              form={view.form}
              confirmation={view.form.confirmation}
              running={actions.running}
              handlers={handlers}
            />
          )}
          {view.notes.map((note, index) => (
            <p
              key={note}
              id={agentNotes ? grantAgentNoteId(index) : undefined}
              className="grant-note"
            >
              {note}
            </p>
          ))}
          <p
            id={GRANT_RESULT_ID}
            ref={focus?.result}
            role="status"
            tabIndex={-1}
          >
            {actions.running
              ? GRANT_MESSAGES.running
              : shownAnswer(view, actions)}
          </p>
          {view.agentId === null ? null : (
            <GrantList
              agentId={view.agentId}
              view={view}
              running={actions.running}
              onRevoke={handlers.onRevoke}
            />
          )}
        </>
      )}
    </section>
  );
}

/**
 * The selected agent's grants. While an action runs, "Revoke" stays
 * focusable and does nothing (`aria-disabled`), like "Grant".
 */
function GrantList({
  agentId,
  view,
  running,
  onRevoke,
}: {
  readonly agentId: string;
  readonly view: Extract<GrantSectionView, { kind: "form" }>;
  readonly running: boolean;
  readonly onRevoke: GrantSectionHandlers["onRevoke"];
}) {
  return (
    <>
      <h4 id="grant-list-title">{GRANT_MESSAGES.grantsTitle}</h4>
      {view.form === null ? (
        // The read of an agent on another device: always present, so that a
        // screen reader announces each of its sentences as it changes.
        <p
          id={GRANT_LIST_STATUS_ID}
          className={view.grantsNote === undefined ? undefined : "grant-note"}
          role="status"
        >
          {view.grantsNote}
        </p>
      ) : view.grantsNote === undefined ? null : (
        <p className="grant-note">{view.grantsNote}</p>
      )}
      {view.grants.length === 0 ? null : (
        <ul className="grant-list" aria-labelledby="grant-list-title">
          {view.grants.map((grant) => (
            <li
              key={grant.grantId}
              className="grant-item"
              data-expired={grant.expired ? "true" : undefined}
            >
              <code>{grant.capability}</code> <span>{grant.scope}</span>{" "}
              <span className="grant-expiry">{grant.expiry}</span>{" "}
              <button
                type="button"
                aria-disabled={running ? "true" : undefined}
                aria-label={`${GRANT_MESSAGES.revoke} ${grant.capability} on ${grant.scope}`}
                onClick={
                  running
                    ? undefined
                    : (event: { readonly currentTarget: Element | null }) =>
                        onRevoke(agentId, grant.grantId, event.currentTarget)
                }
              >
                {GRANT_MESSAGES.revoke}
              </button>
              {grant.statements.map((statement, index) => (
                <p key={index} className="grant-warning">
                  <StatementText statement={statement} />
                </p>
              ))}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Follows a bridge's subscription while the section is shown. */
function useFollow<V>(
  available: boolean,
  initial: (available: boolean) => V,
  follow: ((onView: (view: V) => void) => () => void) | undefined,
): V {
  const [view, setView] = useState(() => initial(available));
  useEffect(
    () => (follow === undefined ? undefined : follow(setView)),
    [follow],
  );
  return view;
}

/**
 * Reads the grants of `agentId`, an agent that another device hosts, while
 * the section shows it (`agentGrantsToRead`), and again for each new
 * `refresh`, after a revocation (#345), with `followAgentGrants`, which
 * also reads again after a failed read (#559). An answer that comes after
 * the section is gone, after another agent was selected, or after a later
 * read began, is dropped.
 */
function useAgentGrants(
  grants: GrantBridge | undefined,
  agentId: string | null,
  refresh: number,
  connection: ConnectionBridge | undefined,
): AgentGrantsPanelView {
  const [view, setView] = useState<AgentGrantsPanelView>(NO_AGENT_GRANTS);
  useEffect(
    () =>
      grants === undefined
        ? undefined
        : followAgentGrants(grants, agentId, refresh, setView, connection),
    [grants, agentId, refresh, connection],
  );
  return view;
}

/**
 * Renders the section again at `at`, the next expiry of a grant of an
 * agent on another device (`nextAgentGrantExpiry`), so that its list says
 * "Expired" without a new read. The timer ends with a change of `at` and
 * when the section is gone; a timer that fires before `at` sets another.
 */
function useRenderAt(at: number | undefined): void {
  const [renders, setRenders] = useState(0);
  useEffect(() => {
    if (at === undefined) {
      return undefined;
    }
    const timer = setTimeout(
      () => setRenders((count) => count + 1),
      Math.min(Math.max(at - Date.now(), 0), MAX_CLOCK_WAIT_MS),
    );
    return () => clearTimeout(timer);
  }, [at, renders]);
}

/**
 * The section's grant and revoke actions: every revocation that ended,
 * whatever its outcome, bumps the section's `refresh`, so that the grants
 * of an agent that another device hosts are read again (#345).
 */
export function sectionGrantActions(
  grants: Pick<GrantBridge, "grant" | "revoke">,
  onView: (view: GrantActionsView) => void,
  setRefresh: (change: (count: number) => number) => void,
): GrantActions {
  return createGrantActions(grants, onView, () =>
    setRefresh((count) => count + 1),
  );
}

/** The actions of one project, as its permission screen shows them. */
export interface HeldGrantActionsView extends GrantActionsView {
  /**
   * How many revocations ended: with each one, the grants of an agent that
   * another device hosts are read again.
   */
  readonly revocations: number;
}

const IDLE_HELD_GRANT_ACTIONS: HeldGrantActionsView = Object.freeze({
  ...IDLE_GRANT_ACTIONS,
  revocations: 0,
});

/** The grant and revoke actions of each project: see `createHeldGrantActions`. */
export interface HeldGrantActions {
  /** The project's actions, one at a time also after a return. */
  readonly actions: (projectId: string) => SectionGrantActions;
  /**
   * Calls `onView` with the project's view and after every change while its
   * screen shows. Returns the function that the screen calls as it leaves.
   */
  readonly show: (
    projectId: string,
    onView: (view: HeldGrantActionsView) => void,
  ) => () => void;
  /**
   * The project's screen drew the sentence of the last answer, which
   * therefore ends with the screen, or once the person chooses another
   * agent. The section draws none while the agents load, for example, or
   * while the answer's agent is not the selected one.
   */
  readonly answerShown: (projectId: string) => void;
  /** The account's session ended: forgets the actions of all projects. */
  readonly sessionEnded: () => void;
}

/**
 * Holds the grant and revoke actions of each project while the shell is
 * mounted, so that an action that waits and the sentence of its answer
 * outlive the permission screen, as the forms that create an agent do
 * (`useHeldAgentCreateForms`).
 *
 * An answer that came while the screen was away shows when the person comes
 * back to the project, with its agent selected (`selectActionAgent`); the
 * wait that it names counts from the answer. An answer that the screen drew
 * (`answerShown`) ends with the screen, or once the person chooses another
 * agent (`agentChosen`); one that it did not draw, also because its agent is
 * no longer offered, waits for the next return. All of them end with the
 * account's session, because another account on this device can see the same
 * project: an answer that comes later changes nothing.
 */
export function createHeldGrantActions(
  grants: Pick<GrantBridge, "grant" | "revoke">,
): HeldGrantActions {
  interface Held {
    view: HeldGrantActionsView;
    /** Whether the screen drew the sentence of the last answer. */
    shown: boolean;
    readonly actions: GrantActions;
    readonly change: (view: HeldGrantActionsView) => void;
  }
  const held = new Map<string, Held>();
  const screens = new Set<{
    readonly projectId: string;
    readonly onView: (view: HeldGrantActionsView) => void;
  }>();

  function heldOf(projectId: string): Held {
    const known = held.get(projectId);
    if (known !== undefined) {
      return known;
    }
    const change = (view: HeldGrantActionsView) => {
      created.view = view;
      if (view.running) {
        // The answer of this action is a new one.
        created.shown = false;
      }
      // Once the session ended, it is no longer the project's.
      if (held.get(projectId) === created) {
        for (const screen of screens) {
          if (screen.projectId === projectId) {
            screen.onView(view);
          }
        }
      }
    };
    const created: Held = {
      view: IDLE_HELD_GRANT_ACTIONS,
      shown: false,
      change,
      actions: sectionGrantActions(
        grants,
        (view) => change({ ...view, revocations: created.view.revocations }),
        (count) =>
          change({
            ...created.view,
            revocations: count(created.view.revocations),
          }),
      ),
    };
    held.set(projectId, created);
    return created;
  }

  return Object.freeze({
    actions: (projectId: string) =>
      Object.freeze({
        grant: (agentId: string, request: GrantRequestView) =>
          heldOf(projectId).actions.grant(agentId, request),
        revoke: (agentId: string, grantId: string) =>
          heldOf(projectId).actions.revoke(agentId, grantId),
        agentChosen: (agentId: string) => {
          const last = held.get(projectId);
          if (last?.shown === true && last.view.agentId !== agentId) {
            last.change({
              ...IDLE_HELD_GRANT_ACTIONS,
              revocations: last.view.revocations,
            });
          }
        },
      }),
    show: (projectId: string, onView: (view: HeldGrantActionsView) => void) => {
      const screen = { projectId, onView };
      screens.add(screen);
      const { view } = held.get(projectId) ?? { view: IDLE_HELD_GRANT_ACTIONS };
      onView({
        ...view,
        message: view.messageAt?.(Date.now()) ?? view.message,
      });
      return () => {
        screens.delete(screen);
        const left = held.get(projectId);
        const over = ({ view: last, shown }: Held) =>
          !last.running && (shown || last.message === undefined);
        if (left === undefined || !over(left)) {
          return;
        }
        // Not at once: React's development mode ends an effect and starts
        // it again in one step, and the person did not leave then.
        queueMicrotask(() => {
          if (
            held.get(projectId) === left &&
            over(left) &&
            ![...screens].some((other) => other.projectId === projectId)
          ) {
            held.delete(projectId);
          }
        });
      };
    },
    answerShown: (projectId: string) => {
      const drawn = held.get(projectId);
      if (drawn !== undefined && !drawn.view.running) {
        drawn.shown = true;
      }
    },
    sessionEnded: () => {
      held.clear();
      for (const screen of screens) {
        screen.onView(IDLE_HELD_GRANT_ACTIONS);
      }
    },
  });
}

/**
 * The actions that the shell holds for the permission screen
 * (`createHeldGrantActions`), or undefined without the bridge.
 */
export function useHeldGrantActions(
  grants: GrantBridge | undefined,
): HeldGrantActions | undefined {
  return useMemo(
    () => (grants === undefined ? undefined : createHeldGrantActions(grants)),
    [grants],
  );
}

/**
 * The grant section of the permission screen, with the open project's
 * agents, its registered repositories, the grants of its agents, the
 * grants of the account's agents that another device hosts, and this
 * device's provider connections. `connection` tells when a failed read can
 * be made again. The shell holds the actions of the project `projectId`.
 * Without the bridges, outside Electron, it says that granting is not
 * available.
 */
export function PermissionGrants({
  agents,
  projectRepositories,
  grants,
  providerConnections,
  connection,
  heldActions,
  projectId,
}: {
  readonly agents: AgentBridge | undefined;
  readonly projectRepositories: ProjectRepositoriesBridge | undefined;
  readonly grants: GrantBridge | undefined;
  readonly providerConnections: ProviderConnectionsBridge | undefined;
  readonly connection: ConnectionBridge | undefined;
  /** Nothing can be granted or revoked without them. */
  readonly heldActions: HeldGrantActions | undefined;
  readonly projectId: string;
}) {
  const available = agents !== undefined && grants !== undefined;
  const agentView = useFollow(
    available,
    initialAgentPanelView,
    useMemo(
      () =>
        agents === undefined || grants === undefined
          ? undefined
          : (onView: Parameters<typeof followAgentActivity>[1]) =>
              followAgentActivity(agents, onView),
      [agents, grants],
    ),
  );
  const repositoryView = useFollow(
    projectRepositories !== undefined,
    initialProjectRepositoriesView,
    useMemo(
      () =>
        projectRepositories === undefined
          ? undefined
          : (onView: Parameters<typeof followProjectRepositories>[1]) =>
              followProjectRepositories(projectRepositories, onView),
      [projectRepositories],
    ),
  );
  const grantView = useFollow(
    grants !== undefined,
    initialGrantsView,
    useMemo(
      () =>
        grants === undefined
          ? undefined
          : (onView: Parameters<typeof followGrants>[1]) =>
              followGrants(grants, onView),
      [grants],
    ),
  );
  const connections = useFollow(
    providerConnections !== undefined,
    initialConnectionsView,
    useMemo(
      () =>
        providerConnections === undefined
          ? undefined
          : (onView: Parameters<typeof followGrantConnections>[1]) =>
              followGrantConnections(providerConnections, onView),
      [providerConnections],
    ),
  );
  const [chosen, setForm] = useState<GrantFormState>(INITIAL_GRANT_FORM);
  const [actionsView, setActionsView] = useState(IDLE_HELD_GRANT_ACTIONS);
  const form = selectActionAgent(chosen, actionsView);
  useEffect(
    () => heldActions?.show(projectId, setActionsView),
    [heldActions, projectId],
  );
  const agentGrants = useAgentGrants(
    grants,
    agentGrantsToRead(agentView, form),
    // Each revocation reads the agent's grants again when another device
    // hosts it; the grant state follows the main process on its own.
    actionsView.revocations,
    connection,
  );
  const now = Date.now();
  useRenderAt(nextAgentGrantExpiry(agentGrants, now));
  const view = describeGrantSection({
    agents: agentView,
    repositories: repositoryView,
    grants: grantView,
    agentGrants,
    connections,
    form,
    now,
    timeFormat: agentTimeFormat(),
  });
  const drawsAnswer = shownAnswer(view, actionsView) !== undefined;
  useEffect(() => {
    if (drawsAnswer) {
      heldActions?.answerShown(projectId);
    }
  }, [drawsAnswer, actionsView, heldActions, projectId]);
  // Once the person ends a confirmation, the focus goes where
  // `focusAfterConfirmation` says, rather than being lost with its buttons.
  const ended = useRef<ConfirmationEnd | null>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const resultRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const end = ended.current;
    if (end === null) {
      return;
    }
    ended.current = null;
    const target = focusAfterConfirmation(end, view, actionsView);
    if (target === "submit") {
      submitRef.current?.focus();
    } else if (target === "result") {
      resultRef.current?.focus();
    }
  });
  // Once the row of the last revocation has left the page with its button,
  // the focus goes to the sentence, while it fell to the page.
  const revoked = useRef<Element | null>(null);
  useEffect(() => {
    if (
      decideFocusAfterLeave(
        revoked,
        false,
        actionsView.running,
        document.activeElement,
        document.body,
      )
    ) {
      resultRef.current?.focus();
    }
  });
  // A confirmation that the section no longer shows ends, so that it does
  // not come back and take the focus once the form shows its grant again.
  const hidden =
    endHiddenConfirmation(form, view) === form ? null : form.confirming;
  useEffect(() => {
    if (hidden !== null) {
      setForm((state) =>
        state.confirming === hidden ? endConfirmation(state) : state,
      );
    }
  }, [hidden]);
  return (
    <GrantSectionContent
      view={view}
      actions={actionsView}
      handlers={grantSectionHandlers(
        form,
        setForm,
        heldActions?.actions(projectId),
        (end) => {
          ended.current = end;
        },
        (button) => {
          revoked.current = button;
        },
      )}
      focus={{ submit: submitRef, result: resultRef }}
    />
  );
}
