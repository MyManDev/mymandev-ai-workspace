import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
} from "react";
import type { AgentBridge, ShellBridge } from "../shared/desktop-bridge.ts";
import type { AgentView } from "../shared/ipc-contract.ts";
import {
  AGENT_CREATE_MESSAGES,
  AGENT_MESSAGES,
  agentCreateControls,
  agentCreateShown,
  agentTimeFormat,
  describeAgentPanel,
  describeMoreUnfinishedRuns,
  followAgentActivity,
  formatAgentTime,
  initialAgentPanelView,
  NO_AGENT_CREATE_FORMS,
  NO_RUN_STOPS,
  RUN_STOP_MESSAGES,
  runStopControls,
  runStopsAfter,
  type AgentCreateControls,
  type AgentCreateForms,
  type AgentPanelView,
  type RunRow,
  type RunStopControls,
} from "./agent-view.ts";
import { decideFocusAfterLeave } from "./JoinRequests.tsx";
import {
  announceRunningCommands,
  describeMoreRunningCommands,
  describeRunningCommands,
  followRunningCommands,
  initialRunningCommandsView,
  NO_ANNOUNCEMENT,
  NO_STOPPING,
  RUNNING_COMMAND_MESSAGES,
  runningCommandsControls,
  stillStopping,
  type RunningCommandRow,
  type RunningCommandsAnnouncement,
  type RunningCommandsControls,
  type RunningCommandsView,
} from "./shell-activity-view.ts";

/** The IDs of the titles that take the focus once a stop button has left. */
const UNFINISHED_RUNS_TITLE_ID = "unfinished-runs-heading";
const RUNNING_COMMANDS_TITLE_ID = "running-commands-title";

/**
 * Gets the stop button, or the title of the running commands, that takes the
 * focus, and undefined once it loses it.
 */
type StopFocusReport = (element: Element | undefined) => void;

/**
 * The agents of the side panel: the open project's agents with their
 * owners, its runs in progress, and its recently finished runs, a form
 * that creates an agent on this device (#294), and a stop for each run in
 * progress that this device hosts (#35, third part). The main process
 * keeps them current with the run events of the workspace.
 */
export function AgentPanel({
  agents,
  agentForms,
  projectId,
  onOpenPermissions,
}: {
  /** The agent functions from the preload script; undefined outside Electron. */
  readonly agents: AgentBridge | undefined;
  /**
   * The forms that create an agent, which the shell holds
   * (`useHeldAgentCreateForms`); no form shows without them.
   */
  readonly agentForms: HeldAgentCreateForms | undefined;
  readonly projectId: string;
  /** Shows the Permissions screen of the open project. */
  readonly onOpenPermissions?: (() => void) | undefined;
}) {
  const { view, stop } = useAgentPanel(agents, projectId);
  const create = useAgentCreate(
    agents,
    agentForms,
    projectId,
    onOpenPermissions,
  );
  const onStopFocus = useFocusAfterStop(view, runsInProgressHeading);
  return (
    <AgentPanelContent
      view={view}
      projectId={projectId}
      create={create}
      stop={stop}
      onStopFocus={onStopFocus}
    />
  );
}

export type { AgentCreateControls, RunStopControls };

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
  /**
   * The stop of the runs in progress that this device hosts; none without
   * the bridge. Its status paragraph follows the runs in progress.
   */
  readonly stop?: RunStopControls | undefined;
  /** Follows the focus of the stop buttons (`useFocusAfterStop`). */
  readonly onStopFocus?: StopFocusReport | undefined;
}

/**
 * The panel for a view, without state. The status paragraph is always
 * rendered, empty when there is nothing to say, so that a screen reader
 * announces a new text. Names and reasons are text that people and agents
 * entered, so each one takes its direction from its own content
 * (`dir="auto"`). A run's state is text; its dot only repeats it in color.
 * A run in progress that this device hosts has a "Stop run" button, named
 * by its text and described by the run's agent and state; while its stop
 * waits for the answer, it stays focusable and does nothing
 * (`aria-disabled`). It leaves the page with its run, so the heading of the
 * runs in progress takes the focus without a tab stop (`tabIndex={-1}`,
 * `useFocusAfterStop`). The answer goes to the stop's status paragraph,
 * which is always rendered with the bridge, so that a screen reader
 * announces a new text.
 */
export function AgentPanelContent({
  view,
  projectId,
  timeFormat,
  create,
  stop,
  onStopFocus,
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
          <h3
            className="agent-runs-heading"
            id={UNFINISHED_RUNS_TITLE_ID}
            tabIndex={-1}
          >
            Runs in progress
          </h3>
          <RunList
            runs={lists.unfinishedRuns}
            labelledBy={UNFINISHED_RUNS_TITLE_ID}
            empty={AGENT_MESSAGES.noUnfinishedRuns}
            format={format}
            stop={stop}
            onStopFocus={onStopFocus}
          />
          {stop === undefined ? null : (
            <p className="agent-note" id="run-stop-status" role="status">
              {stop.view.sentence}
            </p>
          )}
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

/**
 * The indicator of the commands of the shell tool that run on this device,
 * for the shell itself (`App.tsx`), which renders it at the top of its main
 * area on every screen: the commands are of the device, not of a project or
 * a tab, and the Project Manager's decision is that while a command runs
 * there is a visible indicator. It follows the bridge for as long as the
 * shell is mounted, so its live region is mounted for as long as well.
 */
export function RunningCommandsIndicator({
  shell,
}: {
  /** The running commands from the preload script; undefined outside Electron. */
  readonly shell: ShellBridge | undefined;
}) {
  const { controls, announcement } = useRunningCommands(shell);
  const onStopFocus = useFocusAfterStop(
    controls?.view,
    focusAfterStoppedCommand,
  );
  return (
    <RunningCommands
      controls={controls}
      announcement={announcement}
      format={agentTimeFormat()}
      onStopFocus={onStopFocus}
    />
  );
}

/**
 * The commands of the shell tool that run on this device now, each with a
 * button that stops it (#36). The section is absent while nothing runs, so a
 * person sees it exactly while a command of theirs is running.
 *
 * What a screen reader hears is the live region before it, which is rendered
 * whenever the bridge is there, also while nothing runs, so that it is
 * mounted before the first command starts and stays after the last one
 * ends: it holds one short sentence, "A command started." or "A command
 * ended." (`announceRunningCommands`), and never the list, which is an
 * ordinary list and is not read out on every change. The live region is not
 * shown on the screen, where the list itself says what runs.
 *
 * A command's text is the agent's own input, so it takes its direction from
 * its own content (`dir="auto"`); a text that cannot be shown truthfully is
 * replaced by a fixed sentence and never by a guess. Each button is
 * described by its own command's text (`aria-describedby`), not labelled
 * with a copy of it, so a screen reader tells a column of buttons apart
 * without reading a kibibyte of command for each one.
 *
 * After it was pressed, the button says so and stays focusable and does
 * nothing (`aria-disabled`): the command leaving the list is the answer.
 * The button leaves with it, so the title takes the focus without a tab
 * stop (`tabIndex={-1}`, `focusAfterStoppedCommand`). The title leaves with
 * the last command, so it reports its focus as the buttons do. A press for
 * a command that ended a moment earlier is harmless whatever this component
 * does, because the handle it sends names no running command in the main
 * process and is never given to a later one (`shell-activity-view.ts`).
 */
export function RunningCommands({
  controls,
  announcement,
  format,
  onStopFocus,
}: {
  /** The running commands; none without the bridge. */
  readonly controls: RunningCommandsControls | undefined;
  /** What the live region says (`announceRunningCommands`). */
  readonly announcement: RunningCommandsAnnouncement;
  readonly format: Intl.DateTimeFormat;
  /** Follows the focus of the stop buttons (`useFocusAfterStop`). */
  readonly onStopFocus?: StopFocusReport | undefined;
}) {
  if (controls === undefined) {
    return null;
  }
  const list = describeRunningCommands(controls.view, controls.stopping);
  return (
    <>
      <p className="agent-commands-announcement" role="status">
        <span key={announcement.count}>{announcement.text}</span>
      </p>
      {list === null ? null : (
        <section
          className="agent-commands"
          aria-labelledby={RUNNING_COMMANDS_TITLE_ID}
        >
          <h3
            className="agent-runs-heading"
            id={RUNNING_COMMANDS_TITLE_ID}
            tabIndex={-1}
            {...stopFocusHandlers(onStopFocus)}
          >
            {RUNNING_COMMAND_MESSAGES.title}
          </h3>
          <p className="agent-note" id="running-commands-hint">
            {RUNNING_COMMAND_MESSAGES.hint}
          </p>
          <ul
            className="agent-run-list"
            aria-labelledby={RUNNING_COMMANDS_TITLE_ID}
          >
            {list.rows.map((row) => (
              <RunningCommandItem
                key={row.id}
                row={row}
                format={format}
                onStop={controls.onStop}
                onStopFocus={onStopFocus}
              />
            ))}
          </ul>
          {list.more === 0 ? null : (
            <p className="agent-note">
              {describeMoreRunningCommands(list.more)}
            </p>
          )}
        </section>
      )}
    </>
  );
}

function RunningCommandItem({
  row,
  format,
  onStop,
  onStopFocus,
}: {
  readonly row: RunningCommandRow;
  readonly format: Intl.DateTimeFormat;
  readonly onStop: (id: string) => void;
  readonly onStopFocus: StopFocusReport | undefined;
}) {
  const { command } = row;
  const textId = `running-command-${row.id}`;
  return (
    <li className="agent-run" data-state="running">
      {command === null ? (
        <p className="agent-run-reason" id={textId}>
          {RUNNING_COMMAND_MESSAGES.unknownCommand}
        </p>
      ) : (
        <p className="agent-command" id={textId} dir="auto">
          {command}
        </p>
      )}
      {row.truncated ? (
        <p className="agent-note">{RUNNING_COMMAND_MESSAGES.truncated}</p>
      ) : null}
      <p className="agent-run-time">
        Started <Time timestamp={row.startedAt} format={format} />
      </p>
      <div className="account-actions">
        <button
          type="button"
          className="panel-action"
          aria-disabled={row.stopping ? "true" : undefined}
          aria-describedby={textId}
          onClick={() => onStop(row.id)}
          {...stopFocusHandlers(onStopFocus)}
        >
          {row.stopping
            ? RUNNING_COMMAND_MESSAGES.stopping
            : RUNNING_COMMAND_MESSAGES.stop}
        </button>
      </div>
    </li>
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
  stop,
  onStopFocus,
}: {
  readonly runs: readonly RunRow[];
  readonly labelledBy: string;
  /** The text without runs. */
  readonly empty: string;
  readonly format: Intl.DateTimeFormat;
  /** The stop of the runs that this device hosts; none for finished runs. */
  readonly stop?: RunStopControls | undefined;
  readonly onStopFocus?: StopFocusReport | undefined;
}) {
  if (runs.length === 0) {
    return <p>{empty}</p>;
  }
  return (
    <ul className="agent-run-list" aria-labelledby={labelledBy}>
      {runs.map((run, index) => (
        <RunItem
          key={run.id}
          run={run}
          index={index}
          format={format}
          stop={stop}
          onStopFocus={onStopFocus}
        />
      ))}
    </ul>
  );
}

function RunItem({
  run,
  index,
  format,
  stop,
  onStopFocus,
}: {
  readonly run: RunRow;
  /** The run's place in its list, for the ids of its stop button. */
  readonly index: number;
  readonly format: Intl.DateTimeFormat;
  readonly stop?: RunStopControls | undefined;
  readonly onStopFocus?: StopFocusReport | undefined;
}) {
  const { reason } = run;
  const stoppable = stop !== undefined && run.stoppable;
  // The ids that describe the run's stop button, its agent and its state,
  // by its place in the list, so that no run ID is in the page.
  const agentId = `run-stop-${String(index)}-agent`;
  const stateId = `run-stop-${String(index)}-state`;
  const pending = stop?.view.pending.has(run.id) === true;
  return (
    <li className="agent-run" data-state={run.state}>
      <p
        className="agent-run-agent"
        dir="auto"
        id={stoppable ? agentId : undefined}
      >
        {run.agentName}
      </p>
      <p className="agent-run-state" id={stoppable ? stateId : undefined}>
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
      {stoppable ? (
        <div className="account-actions">
          <button
            type="button"
            className="panel-action"
            aria-describedby={`${agentId} ${stateId}`}
            aria-disabled={pending ? "true" : undefined}
            onClick={() => {
              if (!pending) {
                stop.onStop(run.id);
              }
            }}
            {...stopFocusHandlers(onStopFocus)}
          >
            {RUN_STOP_MESSAGES.stop}
          </button>
        </div>
      ) : null}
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
 * The forms that create an agent, which the shell holds for the agent
 * panel, one for each project (`agentCreateControls`).
 */
export interface HeldAgentCreateForms {
  readonly forms: AgentCreateForms;
  /**
   * Changes the forms. Once they ended, it changes nothing, so that an
   * answer that comes later reaches no form that was started since.
   */
  readonly update: (
    change: (current: AgentCreateForms) => AgentCreateForms,
  ) => void;
  /** The account's session ended: forgets the forms of all projects. */
  readonly sessionEnded: () => void;
}

/**
 * Holds the forms that create an agent while the shell is mounted, as the
 * chat drafts are kept (`createChatDrafts`), so that a name, a creation that
 * waits, and the sentence of its answer outlive the agent panel, which
 * leaves the page with every screen outside the project and with a switch of
 * the side panel to the repositories. The forms end with the account's
 * session only (Project Manager decision of 2026-12-24).
 */
export function useHeldAgentCreateForms(): HeldAgentCreateForms {
  const [held, setHeld] = useState({
    forms: NO_AGENT_CREATE_FORMS,
    session: 0,
  });
  const { forms, session } = held;
  const update = useCallback(
    (change: (current: AgentCreateForms) => AgentCreateForms) =>
      setHeld((now) => {
        const next = now.session === session ? change(now.forms) : now.forms;
        return next === now.forms ? now : { forms: next, session };
      }),
    [session],
  );
  const sessionEnded = useCallback(
    () =>
      setHeld((now) => ({
        forms: NO_AGENT_CREATE_FORMS,
        session: now.session + 1,
      })),
    [],
  );
  return { forms, update, sessionEnded };
}

/**
 * The form that creates an agent in `projectId` over the forms that the
 * shell holds, or undefined without them or without the bridge. When the
 * panel begins to show a project, the wait of its last refusal counts from
 * the answer (`agentCreateShown`).
 */
function useAgentCreate(
  bridge: AgentBridge | undefined,
  held: HeldAgentCreateForms | undefined,
  projectId: string,
  onOpenPermissions: (() => void) | undefined,
): AgentCreateControls | undefined {
  const update = held?.update;
  useEffect(
    () => update?.((forms) => agentCreateShown(forms, projectId, Date.now())),
    [update, projectId],
  );
  return bridge === undefined || held === undefined
    ? undefined
    : agentCreateControls(
        bridge,
        projectId,
        held.forms,
        held.update,
        onOpenPermissions,
      );
}

/**
 * The handlers that report the focus of a stop button or of the title of
 * the running commands. As for the connection status's buttons
 * (`ConnectionStatusIndicator`), a blur of an element that left the page is
 * not the person's, and neither is one while the window has no focus.
 */
export function stopFocusHandlers(onStopFocus: StopFocusReport | undefined): {
  readonly onFocus: (event: FocusEvent<HTMLElement>) => void;
  readonly onBlur: (event: FocusEvent<HTMLElement>) => void;
} {
  return {
    onFocus: (event) => onStopFocus?.(event.currentTarget),
    onBlur: ({ currentTarget: element }) => {
      if (element.isConnected && element.ownerDocument.hasFocus()) {
        onStopFocus?.(undefined);
      }
    },
  };
}

/**
 * Keeps the focus when a stop button that has it leaves the page with its
 * run or its command, with a new `state`: the focus moves to the title that
 * `titleOf` names, while it is on the page (`decideFocusAfterLeave`, #274).
 * It moves without scrolling, because the person can have scrolled on since
 * the press. A button that lost the focus to another place is forgotten, so
 * its leaving moves nothing. The title of the running commands counts as a
 * button here. Returns the function that notes the element with the focus.
 */
function useFocusAfterStop(
  state: unknown,
  titleOf: (page: Document) => HTMLElement | null,
): StopFocusReport {
  const focused = useRef<Element | null>(null);
  useEffect(() => {
    if (
      decideFocusAfterLeave(
        focused,
        false,
        false,
        document.activeElement,
        document.body,
      )
    ) {
      titleOf(document)?.focus({ preventScroll: true });
    }
  }, [state, titleOf]);
  return useCallback((element: Element | undefined) => {
    focused.current = element ?? null;
  }, []);
}

/** The handlers of an element whose focus is followed. */
export type FocusHandlers = ReturnType<typeof stopFocusHandlers>;

/**
 * `useFocusAfterStop` for the buttons of another part of the application
 * that leave the page with a new `state`, such as "Retry" in the chat.
 * Returns the handlers for each of them, and for a title that takes the
 * focus and can leave as well.
 */
export function useFocusAfterLeave(
  state: unknown,
  titleOf: (page: Document) => HTMLElement | null,
): FocusHandlers {
  return stopFocusHandlers(useFocusAfterStop(state, titleOf));
}

/** The heading that takes the focus once a "Stop run" has left. */
function runsInProgressHeading(page: Document): HTMLElement | null {
  return page.getElementById(UNFINISHED_RUNS_TITLE_ID);
}

/**
 * The title that takes the focus once the "Stop" of a running command has
 * left: the indicator's own while other commands run, and after the last
 * one, with which the whole section leaves, the title of the shown screen,
 * the first `h2` of the main area.
 */
export function focusAfterStoppedCommand(
  page: Pick<Document, "getElementById" | "querySelector">,
): HTMLElement | null {
  return (
    page.getElementById(RUNNING_COMMANDS_TITLE_ID) ??
    page.querySelector<HTMLElement>("main h2")
  );
}

/** The view of the running commands and what the live region says of it. */
interface FollowedRunningCommands {
  readonly view: RunningCommandsView;
  readonly announcement: RunningCommandsAnnouncement;
}

/**
 * Follows the commands that run on this device while the shell is mounted:
 * the controls, or undefined without the bridge, and the announcement of the
 * last change. The handles whose stop was pressed are kept beside the state
 * and pruned with every state, so that no handle outlives the command it
 * names (`stillStopping`).
 */
function useRunningCommands(bridge: ShellBridge | undefined): {
  readonly controls: RunningCommandsControls | undefined;
  readonly announcement: RunningCommandsAnnouncement;
} {
  const [followed, setFollowed] = useState((): FollowedRunningCommands => ({
    view: initialRunningCommandsView(bridge !== undefined),
    announcement: NO_ANNOUNCEMENT,
  }));
  const [stopping, setStopping] = useState(NO_STOPPING);
  useEffect(
    () =>
      bridge === undefined
        ? undefined
        : followRunningCommands(bridge, (next) => {
            setFollowed((held) => ({
              view: next,
              announcement: announceRunningCommands(
                held.view,
                next,
                held.announcement,
              ),
            }));
            setStopping((held) => stillStopping(held, next));
          }),
    [bridge],
  );
  return {
    controls:
      bridge === undefined
        ? undefined
        : runningCommandsControls(bridge, followed.view, stopping, setStopping),
    announcement: followed.announcement,
  };
}

/**
 * Follows the agent activity while the panel is shown: the view, and the
 * stop of the runs of `projectId`, or undefined without the bridge. Each
 * project keeps its own pending stops and sentence while the panel is
 * shown (`runStopControls`). Every activity passes through the stops as it
 * arrives, so that a sentence ends with its run in the same render as the
 * run leaves the list (`runStopsAfter`).
 */
function useAgentPanel(
  bridge: AgentBridge | undefined,
  projectId: string,
): {
  readonly view: AgentPanelView;
  readonly stop: RunStopControls | undefined;
} {
  const [view, setView] = useState(() =>
    initialAgentPanelView(bridge !== undefined),
  );
  const [stops, setStops] = useState(NO_RUN_STOPS);
  useEffect(
    () =>
      bridge === undefined
        ? undefined
        : followAgentActivity(bridge, (next) => {
            setView(next);
            setStops((held) => runStopsAfter(held, next));
          }),
    [bridge],
  );
  return {
    view,
    stop:
      bridge === undefined
        ? undefined
        : runStopControls(bridge, projectId, stops, setStops),
  };
}
