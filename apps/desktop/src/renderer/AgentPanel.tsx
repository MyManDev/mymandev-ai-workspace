import { useEffect, useState } from "react";
import type { AgentBridge } from "../shared/desktop-bridge.ts";
import type { AgentView } from "../shared/ipc-contract.ts";
import {
  AGENT_CREATE_MESSAGES,
  AGENT_MESSAGES,
  agentCreateControls,
  agentTimeFormat,
  describeAgentPanel,
  describeMoreUnfinishedRuns,
  followAgentActivity,
  formatAgentTime,
  initialAgentPanelView,
  NO_AGENT_CREATE_FORMS,
  type AgentCreateControls,
  type AgentPanelView,
  type RunRow,
} from "./agent-view.ts";

/**
 * The agents of the side panel: the open project's agents with their
 * owners, its runs in progress, and its recently finished runs, and a form
 * that creates an agent on this device (#294). The main process keeps them
 * current with the run events of the workspace.
 */
export function AgentPanel({
  agents,
  projectId,
  onOpenPermissions,
}: {
  /** The agent functions from the preload script; undefined outside Electron. */
  readonly agents: AgentBridge | undefined;
  readonly projectId: string;
  /** Shows the Permissions screen of the open project. */
  readonly onOpenPermissions?: (() => void) | undefined;
}) {
  const view = useAgentPanel(agents);
  const create = useAgentCreate(agents, projectId, onOpenPermissions);
  return (
    <AgentPanelContent view={view} projectId={projectId} create={create} />
  );
}

export type { AgentCreateControls };

export interface AgentPanelContentProps {
  readonly view: AgentPanelView;
  /** The project that the shell shows; another project's activity is not shown. */
  readonly projectId: string;
  /**
   * The format of the times, for tests. By default, a new `agentTimeFormat`
   * for each render, in the person's locale and the system's time zone.
   */
  readonly timeFormat?: Intl.DateTimeFormat | undefined;
  /**
   * The form that creates an agent; none without the bridge. It shows
   * with the agent list of the project that the shell shows.
   */
  readonly create?: AgentCreateControls | undefined;
}

/**
 * The panel for a view, without state. The status paragraph is always
 * rendered, empty when there is nothing to say, so that a screen reader
 * announces a new text. Names and reasons are text that people and agents
 * entered, so each one takes its direction from its own content
 * (`dir="auto"`). A run's state is text; its dot only repeats it in color.
 */
export function AgentPanelContent({
  view,
  projectId,
  timeFormat,
  create,
}: AgentPanelContentProps) {
  const { status, lists } = describeAgentPanel(view, projectId);
  const format = timeFormat ?? agentTimeFormat();
  return (
    <>
      <h2 id="panel-title">Agents</h2>
      <p className="agent-status" role="status">
        {status}
      </p>
      {lists === null ? null : (
        <>
          <AgentList agents={lists.agents} format={format} />
          {create === undefined ? null : (
            <AgentCreateForm
              view={create.view}
              onDraft={create.onDraft}
              onCreate={create.onCreate}
              onOpenPermissions={create.onOpenPermissions}
            />
          )}
          <h3 className="agent-runs-heading" id="unfinished-runs-heading">
            Runs in progress
          </h3>
          <RunList
            runs={lists.unfinishedRuns}
            labelledBy="unfinished-runs-heading"
            empty={AGENT_MESSAGES.noUnfinishedRuns}
            format={format}
          />
          {lists.moreUnfinishedRuns === 0 ? null : (
            <p className="agent-note">
              {describeMoreUnfinishedRuns(lists.moreUnfinishedRuns)}
            </p>
          )}
          <h3 className="agent-runs-heading" id="finished-runs-heading">
            Recently finished runs
          </h3>
          <RunList
            runs={lists.finishedRuns}
            labelledBy="finished-runs-heading"
            empty={AGENT_MESSAGES.noFinishedRuns}
            format={format}
          />
        </>
      )}
    </>
  );
}

function AgentList({
  agents,
  format,
}: {
  readonly agents: readonly AgentView[];
  readonly format: Intl.DateTimeFormat;
}) {
  if (agents.length === 0) {
    return <p>{AGENT_MESSAGES.noAgents}</p>;
  }
  return (
    <ul className="agent-list" aria-labelledby="panel-title">
      {agents.map((agent) => (
        <li
          className="agent"
          key={agent.id}
          data-state={agent.disabledAt === null ? "enabled" : "disabled"}
        >
          <p className="agent-name" dir="auto">
            {agent.name}
          </p>
          <p className="agent-meta">
            Owner: <span dir="auto">{agent.ownerName}</span>
          </p>
          {agent.disabledAt === null ? null : (
            <p className="agent-meta">
              {"Disabled since "}
              <Time timestamp={agent.disabledAt} format={format} />
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * The form that creates an agent in the open project (#294), after the
 * agent list. Its hint says what creating one does: the agent runs on this
 * device, the person owns it, and its AI provider is chosen for each run.
 * The field is described by the hint and by its own alert, which says why
 * a name was not sent; the answer goes to the form's status paragraph,
 * which is always rendered so that a screen reader announces a new text.
 * While a creation runs, the field keeps its text and the button stays
 * focusable and does nothing (`aria-disabled`). The field has no
 * `maxLength`: HTML counts it in UTF-16 code units, while the limit of a
 * name counts characters (code points), so `agentNamePrompt` alone checks
 * the length. After a created agent, "Open Permissions" shows the
 * Permissions screen, where its owner grants it what it needs; the button
 * grants nothing itself.
 */
export function AgentCreateForm({
  view,
  onDraft,
  onCreate,
  onOpenPermissions,
}: AgentCreateControls) {
  const { draft, problem, running, sentence, created } = view;
  return (
    <form
      className="agent-create"
      aria-labelledby="agent-create-title"
      onSubmit={(event) => {
        event.preventDefault();
        if (!running) {
          onCreate();
        }
      }}
    >
      <h3 className="agent-runs-heading" id="agent-create-title">
        {AGENT_CREATE_MESSAGES.title}
      </h3>
      <p className="agent-note" id="agent-create-hint">
        {AGENT_CREATE_MESSAGES.hint}
      </p>
      <label className="account-label" htmlFor="agent-create-name">
        {AGENT_CREATE_MESSAGES.nameLabel}
      </label>
      <input
        id="agent-create-name"
        className="account-input"
        type="text"
        dir="auto"
        autoComplete="off"
        spellCheck={false}
        value={draft}
        aria-invalid={problem === undefined ? undefined : "true"}
        aria-describedby="agent-create-hint agent-create-problem"
        onChange={(event) => onDraft(event.currentTarget.value)}
      />
      <p className="panel-message" id="agent-create-problem" role="alert">
        {problem ?? ""}
      </p>
      <div className="account-actions">
        <button
          type="submit"
          className="panel-action"
          aria-disabled={running ? "true" : undefined}
        >
          {AGENT_CREATE_MESSAGES.create}
        </button>
      </div>
      <p className="agent-note" id="agent-create-status" role="status">
        {sentence}
      </p>
      {created && onOpenPermissions !== undefined ? (
        <div className="account-actions">
          <button
            type="button"
            className="panel-action"
            onClick={onOpenPermissions}
          >
            {AGENT_CREATE_MESSAGES.openPermissions}
          </button>
        </div>
      ) : null}
    </form>
  );
}

function RunList({
  runs,
  labelledBy,
  empty,
  format,
}: {
  readonly runs: readonly RunRow[];
  readonly labelledBy: string;
  /** The text without runs. */
  readonly empty: string;
  readonly format: Intl.DateTimeFormat;
}) {
  if (runs.length === 0) {
    return <p>{empty}</p>;
  }
  return (
    <ul className="agent-run-list" aria-labelledby={labelledBy}>
      {runs.map((run) => (
        <RunItem key={run.id} run={run} format={format} />
      ))}
    </ul>
  );
}

function RunItem({
  run,
  format,
}: {
  readonly run: RunRow;
  readonly format: Intl.DateTimeFormat;
}) {
  const { reason } = run;
  return (
    <li className="agent-run" data-state={run.state}>
      <p className="agent-run-agent" dir="auto">
        {run.agentName}
      </p>
      <p className="agent-run-state">
        <span className="agent-run-dot" aria-hidden="true" />
        {run.stateLabel}
      </p>
      {reason === null ? null : reason.kind === "cancel_code" ? (
        <p className="agent-run-reason" data-cancel-code={reason.code}>
          {reason.text}
        </p>
      ) : reason.kind === "host_code" ? (
        <p className="agent-run-reason" data-reason-code={reason.code}>
          {reason.text}
        </p>
      ) : (
        <p className="agent-run-reason" dir="auto">
          {reason.text}
        </p>
      )}
      <p className="agent-run-time">
        Created <Time timestamp={run.createdAt} format={format} />
      </p>
      {run.finishedAt === null ? null : (
        <p className="agent-run-time">
          Finished <Time timestamp={run.finishedAt} format={format} />
        </p>
      )}
    </li>
  );
}

function Time({
  timestamp,
  format,
}: {
  readonly timestamp: string;
  readonly format: Intl.DateTimeFormat;
}) {
  return <time dateTime={timestamp}>{formatAgentTime(timestamp, format)}</time>;
}

/**
 * The form that creates an agent in `projectId`, or undefined without the
 * bridge. Each project keeps its own form while the panel is shown
 * (`agentCreateControls`).
 */
function useAgentCreate(
  bridge: AgentBridge | undefined,
  projectId: string,
  onOpenPermissions: (() => void) | undefined,
): AgentCreateControls | undefined {
  const [forms, setForms] = useState(NO_AGENT_CREATE_FORMS);
  return bridge === undefined
    ? undefined
    : agentCreateControls(
        bridge,
        projectId,
        forms,
        setForms,
        onOpenPermissions,
      );
}

/** Follows the agent activity while the panel is shown. */
function useAgentPanel(bridge: AgentBridge | undefined): AgentPanelView {
  const [view, setView] = useState(() =>
    initialAgentPanelView(bridge !== undefined),
  );
  useEffect(
    () =>
      bridge === undefined ? undefined : followAgentActivity(bridge, setView),
    [bridge],
  );
  return view;
}
