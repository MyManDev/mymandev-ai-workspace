import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type RefObject,
} from "react";
import type { AgentBridge, ShellBridge } from "../shared/desktop-bridge.ts";
import {
  AGENT_CREATE_MESSAGES,
  AGENT_MESSAGES,
  agentCreateControls,
  agentCreateLeft,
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
  runStopsLeft,
  type AgentCreateControls,
  type AgentCreateForms,
  type AgentPanelView,
  type AgentRow,
  type RunRow,
  type RunStopControls,
  type RunStops,
} from "./agent-view.ts";
import { Avatar } from "./Avatar.tsx";
import { keepHeldEnter } from "./held-enter.ts";
import { decideFocusAfterLeave, syncModal } from "./JoinRequests.tsx";
import { focusesTitleAfterClose } from "./people-actions-view.ts";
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
const AGENTS_TITLE_ID = "agents-heading";
const RUNNING_COMMANDS_TITLE_ID = "running-commands-title";

/**
 * Gets the stop button, or another element that leaves the page with the
 * last run or command, that takes the focus, and undefined once it loses it.
 */
type StopFocusReport = (element: Element | undefined) => void;

/**
 * The agents of the side panel: the open project's runs in progress, with a
 * stop for each one that this device hosts (#35, third part), its agents
 * with their owners and the state of their runs, a dialog that creates an
 * agent on this device (#294), and its recently finished runs. The main
 * process keeps them current with the run events of the workspace.
 */
export function AgentPanel({
  agents,
  agentForms,
  runStops,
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
  /**
   * The stops of the runs, which the shell holds (`useHeldRunStops`); no
   * run has a stop button without them.
   */
  readonly runStops: HeldRunStops | undefined;
  readonly projectId: string;
  /** Shows the Permissions screen of the open project. */
  readonly onOpenPermissions?: (() => void) | undefined;
}) {
  const { view, stop } = useAgentPanel(agents, runStops, projectId);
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
   * The form that creates an agent; none without the bridge. It is offered
   * with the agent list of the project that the shell shows.
   */
  readonly create?: AgentCreateControls | undefined;
  /**
   * The stop of the runs in progress that this device hosts; none without
   * the bridge or the stops that the shell holds. Its status paragraph follows the runs in progress.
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
 * (`aria-disabled`). It leaves the page with its run, so a heading takes
 * the focus without a tab stop (`tabIndex={-1}`, `useFocusAfterStop`).
 *
 * The runs in progress come first, because they are what a person can stop,
 * and their part is absent while there are none. Its heading leaves with
 * the last run, so it reports its focus as the buttons do, and the agents'
 * heading below takes it (`runsInProgressHeading`). The answer of a stop
 * goes to the stop's status paragraph, which is always rendered with the
 * bridge, also without runs, so that a screen reader announces a new text.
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
          {lists.unfinishedRuns.length === 0 ? null : (
            <>
              <h3
                className="agent-runs-heading"
                id={UNFINISHED_RUNS_TITLE_ID}
                tabIndex={-1}
                {...stopFocusHandlers(onStopFocus)}
              >
                Runs in progress
              </h3>
              <RunList
                runs={lists.unfinishedRuns}
                labelledBy={UNFINISHED_RUNS_TITLE_ID}
                format={format}
                stop={stop}
                onStopFocus={onStopFocus}
              />
            </>
          )}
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
          <h3 className="agent-runs-heading" id={AGENTS_TITLE_ID} tabIndex={-1}>
            Agents
          </h3>
          <AgentList agents={lists.agents} format={format} />
          {create === undefined ? null : <NewAgent {...create} />}
          <h3 className="agent-runs-heading" id="finished-runs-heading">
            Recently finished runs
          </h3>
          {lists.finishedRuns.length === 0 ? (
            <p className="agent-note">{AGENT_MESSAGES.noFinishedRuns}</p>
          ) : (
            <RunList
              runs={lists.finishedRuns}
              labelledBy="finished-runs-heading"
              format={format}
            />
          )}
        </>
      )}
      {create === undefined ? null : <AgentCreateDialogBox {...create} />}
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
 * What the commands are, and what a stop does and does not do, is in a
 * native `details`, closed at first, so that the section takes little of
 * the screen that it stands over.
 *
 * After it was pressed, the button says so and stays focusable and does
 * nothing (`aria-disabled`): the command leaving the list is the answer.
 * The button leaves with it, so the title takes the focus without a tab
 * stop (`tabIndex={-1}`, `focusAfterStoppedCommand`). The title and the
 * summary of the explanation leave with the last command, so they report
 * their focus as the buttons do. A press for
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
          <details className="agent-commands-hint">
            <summary {...stopFocusHandlers(onStopFocus)}>
              {RUNNING_COMMAND_MESSAGES.hintSummary}
            </summary>
            <p className="agent-note">{RUNNING_COMMAND_MESSAGES.hint}</p>
          </details>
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
      <div className="agent-command-facts">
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
      </div>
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

/**
 * The agents, each with its mark, its owner, and the state of its runs in
 * progress as a dot and a text (`describeAgentRuns`), or for a disabled one
 * since when it is disabled.
 */
function AgentList({
  agents,
  format,
}: {
  readonly agents: readonly AgentRow[];
  readonly format: Intl.DateTimeFormat;
}) {
  if (agents.length === 0) {
    return <p className="agent-note">{AGENT_MESSAGES.noAgents}</p>;
  }
  return (
    <ul className="agent-list" aria-labelledby={AGENTS_TITLE_ID}>
      {agents.map(({ id, name, label, ownerName, disabledAt, runStatus }) => (
        <li
          className="agent"
          key={id}
          data-state={disabledAt === null ? "enabled" : "disabled"}
        >
          <Avatar name={name} kind="agent" />
          <p className="agent-name" dir="auto">
            {label}
          </p>
          <div className="agent-facts">
            {runStatus === null ? null : (
              <p
                className="agent-run-state agent-state"
                data-state={runStatus.state ?? "none"}
              >
                <span className="agent-run-dot" aria-hidden="true" />
                {runStatus.label}
              </p>
            )}
            {disabledAt === null ? null : (
              <p className="agent-meta">
                {"Disabled since "}
                <Time timestamp={disabledAt} format={format} />
              </p>
            )}
            <p className="agent-meta">
              Owner: <span dir="auto">{ownerName}</span>
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * "New agent" after the agents, which opens the dialog that creates one, as
 * the sidebar's "New project" does. While a creation runs it stays
 * focusable and does nothing (`aria-disabled`). The answer goes to the
 * status paragraph below it, which is always rendered so that a screen
 * reader announces a new text. After a created agent, "Open Permissions"
 * shows the Permissions screen, where its owner grants it what it needs;
 * the button grants nothing itself.
 */
function NewAgent({ view, onOpen, onOpenPermissions }: AgentCreateControls) {
  const { running, sentence, created } = view;
  return (
    <div className="agent-create">
      <button
        type="button"
        className="panel-action button-quiet"
        aria-disabled={running ? "true" : undefined}
        onClick={running ? undefined : onOpen}
      >
        {AGENT_CREATE_MESSAGES.newAgent}
      </button>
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
    </div>
  );
}

/**
 * The dialog that asks for the name of a new agent (#294), as a modal
 * dialog of the page (`syncModal`), like the sidebar's dialogs: the rest of
 * the page is inert until the person answers, the focus moves to the name
 * field, and Escape cancels. "Create agent" creates at once and closes the
 * dialog, which returns the focus to "New agent". The dialog stays open
 * while the agents are loaded again and "New agent" is not on the page. The
 * focus then moves to the agents' heading, or without one to the side
 * panel's content (`focusesTitleAfterClose`).
 */
function AgentCreateDialogBox(props: AgentCreateControls) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  const wasOpen = useRef(false);
  const { open } = props.view;
  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && !wasOpen.current) {
      opener.current = document.activeElement;
    }
    syncModal(dialog, open);
    if (
      focusesTitleAfterClose(
        wasOpen.current,
        open,
        opener.current?.isConnected === false,
      )
    ) {
      (
        document.getElementById(AGENTS_TITLE_ID) ??
        dialog?.closest<HTMLElement>('[role="tabpanel"]')
      )?.focus();
    }
    wasOpen.current = open;
  }, [open]);
  return <AgentCreateDialogContent {...props} dialogRef={dialogRef} />;
}

/**
 * The dialog without state. The element stays in the page while the dialog
 * is closed, empty, so that closing it can return the focus. Its hint says
 * what creating an agent does: the agent runs on this device, the person
 * owns it, and its AI provider is chosen for each run. The field comes
 * first, so that it takes the focus, and is described by its alert, which
 * says why a name was not sent. The field has no `maxLength`: HTML counts
 * it in UTF-16 code units, while the limit of a name counts characters
 * (code points), so `agentNamePrompt` alone checks the length.
 */
export function AgentCreateDialogContent({
  view,
  onCancel,
  onDraft,
  onCreate,
  dialogRef,
}: AgentCreateControls & {
  readonly dialogRef?: RefObject<HTMLDialogElement | null>;
}) {
  const { open, draft, problem } = view;
  if (!open) {
    return <dialog ref={dialogRef} className="people-dialog" />;
  }
  return (
    <dialog
      ref={dialogRef}
      className="people-dialog"
      aria-labelledby="agent-create-title"
      aria-describedby="agent-create-hint"
      onCancel={(event) => {
        // Escape cancels; the dialog closes with the state.
        event.preventDefault();
        onCancel();
      }}
      // A dialog that the browser closed by itself cancels too.
      onClose={onCancel}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onCreate();
        }}
        onKeyDown={keepHeldEnter}
      >
        <h2 id="agent-create-title">{AGENT_CREATE_MESSAGES.title}</h2>
        <p id="agent-create-hint">{AGENT_CREATE_MESSAGES.hint}</p>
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
          aria-describedby="agent-create-problem"
          onChange={(event) => onDraft(event.currentTarget.value)}
        />
        <p className="panel-message" id="agent-create-problem" role="alert">
          {problem ?? ""}
        </p>
        <div className="people-dialog-actions">
          <button type="button" className="panel-action" onClick={onCancel}>
            {AGENT_CREATE_MESSAGES.cancel}
          </button>
          <button type="submit" className="panel-action">
            {AGENT_CREATE_MESSAGES.create}
          </button>
        </div>
      </form>
    </dialog>
  );
}

function RunList({
  runs,
  labelledBy,
  format,
  stop,
  onStopFocus,
}: {
  readonly runs: readonly RunRow[];
  readonly labelledBy: string;
  readonly format: Intl.DateTimeFormat;
  /** The stop of the runs that this device hosts; none for finished runs. */
  readonly stop?: RunStopControls | undefined;
  readonly onStopFocus?: StopFocusReport | undefined;
}) {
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

/** What the shell holds for the agent panel until the account's session ends. */
interface HeldForPanel<T> {
  /**
   * Changes what is held. Once the session ended, it changes nothing, so
   * that an answer that comes later reaches nothing that was started since.
   */
  readonly update: (change: (current: T) => T) => void;
  /** The account's session ended: forgets what is held for all projects. */
  readonly sessionEnded: () => void;
}

/**
 * Holds a value while the shell is mounted, `none` at the start and after
 * the end of the account's session. `none` must be a constant.
 */
function useHeldForPanel<T>(none: T): HeldForPanel<T> & { readonly value: T } {
  const [held, setHeld] = useState({ value: none, session: 0 });
  const { value, session } = held;
  const update = useCallback(
    (change: (current: T) => T) =>
      setHeld((now) => {
        const next = now.session === session ? change(now.value) : now.value;
        return next === now.value ? now : { value: next, session };
      }),
    [session],
  );
  const sessionEnded = useCallback(
    () => setHeld((now) => ({ value: none, session: now.session + 1 })),
    [none],
  );
  return { value, update, sessionEnded };
}

/**
 * The forms that create an agent, which the shell holds for the agent
 * panel, one for each project (`agentCreateControls`).
 */
export interface HeldAgentCreateForms extends HeldForPanel<AgentCreateForms> {
  readonly forms: AgentCreateForms;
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
  const { value, update, sessionEnded } = useHeldForPanel(
    NO_AGENT_CREATE_FORMS,
  );
  return { forms: value, update, sessionEnded };
}

/**
 * The stops of the runs that this device hosts, which the shell holds for
 * the agent panel, for each project (`runStopControls`).
 */
export interface HeldRunStops extends HeldForPanel<RunStops> {
  readonly stops: RunStops;
}

/**
 * Holds the stops while the shell is mounted, as the forms above, so that a
 * stop that waits and the sentence of its answer outlive the agent panel
 * (#590, Project Manager decision of 2026-12-28). A sentence still ends with
 * its run: the panel ends one whose run is gone as it leaves the page
 * (`runStopsLeft`), and passes the first agent activity that it gets after
 * it opened again through the stops as well (`runStopsAfter`).
 */
export function useHeldRunStops(): HeldRunStops {
  const { value, update, sessionEnded } = useHeldForPanel(NO_RUN_STOPS);
  return { stops: value, update, sessionEnded };
}

/**
 * The form that creates an agent in `projectId` over the forms that the
 * shell holds, or undefined without them or without the bridge. When the
 * panel begins to show a project, the wait of its last refusal counts from
 * the answer (`agentCreateShown`), and when the panel leaves the project,
 * its dialog closes (`agentCreateLeft`).
 */
function useAgentCreate(
  bridge: AgentBridge | undefined,
  held: HeldAgentCreateForms | undefined,
  projectId: string,
  onOpenPermissions: (() => void) | undefined,
): AgentCreateControls | undefined {
  const update = held?.update;
  useEffect(
    () => () => update?.((forms) => agentCreateLeft(forms, projectId)),
    [update, projectId],
  );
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
 * The handlers that report the focus of a stop button, or of another element
 * that leaves the page with the last run or command. As for the connection status's buttons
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
 * its leaving moves nothing. What else leaves with the last run or command,
 * such as a title, counts as a button here. Returns the function that notes the element with the focus.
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

/**
 * The heading that takes the focus once a "Stop run" has left: the one of
 * the runs in progress while others run, and after the last one, with which
 * their part leaves, the one of the agents, which then takes its place.
 */
export function runsInProgressHeading(
  page: Pick<Document, "getElementById">,
): HTMLElement | null {
  return (
    page.getElementById(UNFINISHED_RUNS_TITLE_ID) ??
    page.getElementById(AGENTS_TITLE_ID)
  );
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
 * stop of the runs of `projectId` over the stops that the shell holds, or
 * undefined without them or without the bridge. Each project has its own
 * pending stops and sentence (`runStopControls`). Every activity passes
 * through the stops as it arrives, so that a sentence ends with its run in
 * the same render as the run leaves the list (`runStopsAfter`), and when
 * the panel leaves the project, a sentence whose run is gone ends
 * (`runStopsLeft`).
 */
function useAgentPanel(
  bridge: AgentBridge | undefined,
  held: HeldRunStops | undefined,
  projectId: string,
): {
  readonly view: AgentPanelView;
  readonly stop: RunStopControls | undefined;
} {
  const [view, setView] = useState(() =>
    initialAgentPanelView(bridge !== undefined),
  );
  const update = held?.update;
  useEffect(
    () =>
      bridge === undefined
        ? undefined
        : followAgentActivity(bridge, (next) => {
            setView(next);
            update?.((stops) => runStopsAfter(stops, next));
          }),
    [bridge, update],
  );
  useEffect(
    () => () => update?.((stops) => runStopsLeft(stops, projectId)),
    [update, projectId],
  );
  return {
    view,
    stop:
      bridge === undefined || held === undefined
        ? undefined
        : runStopControls(bridge, projectId, held.stops, held.update),
  };
}
