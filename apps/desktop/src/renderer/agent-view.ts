import type { AgentBridge } from "../shared/desktop-bridge.ts";
import type {
  AgentActivityProblem,
  AgentActivityView,
  AgentRunStateView,
  AgentRunView,
  AgentView,
  CreateAgentRefusal,
  CreateAgentResult,
  RunStopRefusal,
  RunStopResult,
} from "../shared/ipc-contract.ts";
import { ownAgentLabels } from "./repeated-names.ts";
import { afterWait, describeWait } from "./wait-text.ts";

/** What the agent panel knows about the open project's agent activity. */
export type AgentPanelView =
  /** Outside Electron, or the main process refused the subscription. */
  | { readonly kind: "unavailable" }
  /** Waiting for the first agent activity. */
  | { readonly kind: "pending" }
  | { readonly kind: "known"; readonly state: AgentActivityView };

export function initialAgentPanelView(
  bridgeAvailable: boolean,
): AgentPanelView {
  return bridgeAvailable ? { kind: "pending" } : { kind: "unavailable" };
}

/**
 * Subscribes to the agent activity and reports every one as the view; a
 * refused subscription makes the view unavailable. Returns the function
 * that ends the subscription.
 */
export function followAgentActivity(
  agents: Pick<AgentBridge, "subscribeState">,
  onView: (view: AgentPanelView) => void,
): () => void {
  return agents.subscribeState(
    (state) => onView({ kind: "known", state }),
    () => onView({ kind: "unavailable" }),
  );
}

/** The fixed texts of the agent panel. */
export const AGENT_MESSAGES = Object.freeze({
  unavailable: "Agents are not available.",
  pending: "Checking the agents.",
  noProject:
    "Agents appear once this device is signed in and the project is open.",
  loading: "Loading the agents.",
  noAgents: "No agents yet.",
  noFinishedRuns: "No finished runs yet.",
  /** The state of an agent without a run in progress. */
  noRun: "No run",
  /** The same while older runs in progress are not listed: one may be its own. */
  noRunShown: "No run shown",
  /** The name of a run's agent that the agent list does not hold. */
  unknownAgent: "Unknown agent",
});

/**
 * Why the agent activity is `unavailable`. What was loaded before stays
 * shown, and the main process loads again by itself.
 */
export const AGENT_PROBLEM_MESSAGES: Readonly<
  Record<AgentActivityProblem, string>
> = Object.freeze({
  not_signed_in: "The server did not accept this device's sign-in.",
  not_found: "The server did not find this project.",
  rate_limited: "The server asked to wait. Trying again in a minute.",
  unavailable: "The server could not be reached. Trying again later.",
  failed: "The agents could not be loaded. Trying again later.",
});

/**
 * The text of each run state. The panel also sets the state as the run's
 * `data-state`, and the stylesheet gives its dot the status color.
 */
export const RUN_STATE_LABELS: Readonly<Record<AgentRunStateView, string>> =
  Object.freeze({
    queued: "Queued",
    running: "Running",
    awaiting_input: "Waiting for input",
    completed: "Completed",
    failed: "Failed",
    cancelled: "Cancelled",
  });

/**
 * The texts of the codes that the server writes as the reason of a run that
 * it cancels itself (the protocol's `RUN_CANCEL_REASONS`): the person who
 * owns the agent or asked for the run left the workspace or was removed from
 * it, the device that hosts the agent was removed, or the agent was disabled
 * (#294).
 */
export const RUN_CANCEL_MESSAGES = Object.freeze({
  member_removed:
    "Cancelled because a person left the workspace or was removed from it.",
  device_revoked: "Cancelled because the agent's device was removed.",
  agent_disabled: "Cancelled because the agent was disabled.",
});
export type RunCancelCode = keyof typeof RUN_CANCEL_MESSAGES;

/** Where a person adds or changes an API key and a model. */
const AI_PROVIDERS = "on the Account screen under AI providers";

/**
 * The texts of the codes that the agent's host device writes as the reason
 * of a run that it ends as `failed` or `cancelled`, or of a run that waits
 * for its owner's answer: the host run supervisor's own codes
 * (`HOST_RUN_REASONS`), the codes of a run context that could not be built
 * (`RUN_CONTEXT_FAILURES`), and the codes of the provider executors, of the
 * credential of their connection, of the provider's answers, and of
 * posting the answer to the chat. Only codes that end a run are here, and
 * the supervisor's `waiting_for_answer` of a run that waits (#42): a
 * refusal that goes back to the AI during a run, such as
 * `tool_call_limit`, is never a run's reason. Each says what
 * happened and what a person can do. Every member of the workspace reads
 * them, so each one names the device that hosts the agent as "the agent's
 * device". The renderer cannot import the main process's lists, so the
 * codes are written out here; `run-reason-texts.test.ts` checks the main
 * process's lists against them both ways, so that a missing and a stale
 * code fail. A code that is not here shows as it is.
 */
export const RUN_HOST_MESSAGES: Readonly<Record<string, string>> =
  Object.freeze({
    // The host run supervisor.
    no_executor:
      "Failed because the agent's device cannot run agents with this AI provider. Ask again with a connection of another AI provider, or update the app on the agent's device.",
    provider_connection_missing: `Failed because the AI provider connection of the run is no longer on the agent's device. Add a connection ${AI_PROVIDERS} on that device, then ask again.`,
    host_interrupted:
      "Stopped because the agent's device restarted, quit the app, or lost its connection during the run. Ask again to start a new run.",
    grant_inactive:
      "Stopped because a permission that the run relied on was revoked or expired. Grant it again on the Permissions screen, then ask again.",
    signed_out:
      "Stopped because the agent's device signed out. Sign in again on that device, then ask again.",
    // Most often because another workspace was selected on that device: it
    // can check the grants of the selected workspace only (#606).
    grant_check_unavailable:
      "Failed because the agent's device could not check the agent's permissions, for example because another workspace was selected there during the run. Ask again, and keep this workspace selected on that device while the run works. If it keeps failing, restart the app there.",
    // The supervisor's check before the start (D13): the agent was never
    // allowed to start this run. `provider_use_refused` below is the
    // check before each request of a run that did start.
    provider_use_denied:
      "Failed before the run started because the agent may not use this AI provider connection. Grant it the use of the connection on the Permissions screen, then ask again.",
    // The agent's owner stopped the run on the agent's device (#35, third
    // part).
    stopped_on_host:
      "Stopped on the agent's device by the agent's owner. Ask again to start a new run.",
    // The run waits for its owner's answer (#42). It has not ended, so the
    // text says what happens while it waits. It is short, because each
    // waiting run shows it in the narrow side panel; the Decisions screen
    // says that only the device that hosts the agent takes the answer.
    waiting_for_answer:
      "The agent asked a question. Its owner can answer it on the Decisions screen within 24 hours.",
    // No answer came in time (#42).
    no_answer:
      "Failed because the agent's owner did not answer its question within 24 hours. Ask again to start a new run.",
    executor_failed:
      "Failed on the agent's device for an unexpected reason. Ask again; if it keeps failing, restart the app on that device.",
    // The run context.
    aborted: "Stopped before it finished. Ask again to start a new run.",
    message_missing:
      "Failed because the run has no chat message to answer. Ask for a run from a message in the chat.",
    message_not_found:
      "Failed because the chat message of the run was not found. Ask again from a message that is still in the chat.",
    message_unavailable:
      "Failed because the agent's device could not read the chat message of the run. Check that device's connection, then ask again.",
    context_failed:
      "Failed while the agent's device prepared the run. Ask again; if it keeps failing, restart the app on that device.",
    // The credential of the run's provider connection.
    invalid_connection:
      "Failed because the AI provider connection of the run is not valid. Ask again with another connection.",
    not_signed_in:
      "Failed because the agent's device is not signed in. Sign in on that device on the Account screen, then ask again.",
    not_listed:
      "Failed because the AI provider connection is not one of the agent's device. Ask again with a connection of that device.",
    not_claude:
      "Failed because the AI provider connection is not a Claude connection. Ask again with a Claude connection.",
    not_codex:
      "Failed because the AI provider connection is not a Codex connection. Ask again with a Codex connection.",
    credential_missing: `Failed because no API key is saved for the AI provider connection. Add an API key ${AI_PROVIDERS} on the agent's device, then ask again.`,
    model_missing: `Failed because no model is chosen for the AI provider connection. Choose a model ${AI_PROVIDERS} on the agent's device, then ask again.`,
    unreadable: `Failed because the agent's device could not read the saved API key. Save the key again ${AI_PROVIDERS} on that device, then ask again.`,
    credential_unavailable: `Failed because the API key could not be loaded on the agent's device. Check the key ${AI_PROVIDERS} on that device, then ask again.`,
    // The provider executor.
    executor_mismatch:
      "Failed because the run reached the executor of another AI provider. Ask again.",
    no_provider_connection:
      "Failed because the run has no AI provider connection. Ask again and choose a connection.",
    // The executor's check before each request: the run did start, and
    // the permission went away or changed while it was working, unlike
    // `provider_use_denied` above. A run that had not made its first check
    // when another workspace was selected on the device ends so too (#606).
    provider_use_refused:
      "Stopped during the run because the agent's permission to use this AI provider connection was revoked, expired, or changed, or because another workspace was selected on the agent's device. Grant it the use of the connection again on the Permissions screen if it is missing or expired there, then ask again.",
    repository_revoked:
      "Stopped because the agent's permission to read the repository was revoked during the run. Grant it again on the Permissions screen if the agent should read it, then ask again.",
    turn_limit:
      "Stopped because the agent reached the most steps that one run may take. Ask a narrower question, or split the work into several requests.",
    token_limit:
      "Stopped because the run reached its limit of AI tokens. Ask a narrower question, or split the work into several requests.",
    output_limit:
      "Stopped because the AI's answer was longer than one run allows. Ask for a shorter answer.",
    provider_refused:
      "The AI declined the request. Rephrase the request, then ask again.",
    provider_answer_invalid:
      "Failed because the AI provider gave an answer that the app cannot use. Ask again.",
    answer_empty:
      "Failed because the AI's answer was empty. Ask again, with more detail if you can.",
    // The provider's answers.
    provider_auth_failed: `Failed because the AI provider did not accept the API key. Replace the key ${AI_PROVIDERS} on the agent's device, then ask again.`,
    provider_billing:
      "Failed because of a billing problem with the AI provider account. Check the plan and the credits with the provider, then ask again.",
    provider_forbidden: `Failed because the API key may not use this model. Check the key with the provider, or choose another model ${AI_PROVIDERS} on the agent's device.`,
    provider_model_unavailable: `Failed because the chosen model is not available. Choose another model ${AI_PROVIDERS} on the agent's device, then ask again.`,
    provider_context_too_long:
      "Failed because the request was too long for the model. Ask a narrower question, or choose a model with a larger context.",
    provider_spend_limit:
      "Failed because the AI provider account reached its spending limit. Raise the limit with the provider, then ask again.",
    provider_rate_limited:
      "Failed because the AI provider asked to slow down. Wait a minute, then ask again.",
    provider_overloaded:
      "Failed because the AI provider is overloaded. Wait a few minutes, then ask again.",
    provider_unavailable:
      "Failed because the AI provider is not available right now. Wait a few minutes, then ask again.",
    provider_timeout:
      "Failed because the AI provider took too long to answer. Ask again, with a narrower question if you can.",
    provider_unreachable:
      "Failed because the agent's device could not reach the AI provider. Check that device's internet connection, then ask again.",
    provider_request_invalid:
      "Failed because the AI provider refused the request, for example because it was too long for the model or a spending limit set with the provider was reached. Ask a narrower question, choose another model, or check that limit.",
    provider_failed:
      "Failed because of an error at the AI provider. Ask again later.",
    // Posting the answer to the chat.
    answer_refused:
      "The agent finished, but the server refused its answer to the chat, for example because the run had already ended. Ask again if the answer is missing.",
    answer_unavailable:
      "The agent finished, but its answer could not be sent to the server (the agent's device was offline, signed out, or sending too many changes). Ask again.",
    answer_unknown:
      "The agent finished, but it is not known whether its answer reached the chat. Check the chat, and ask again if the answer is missing.",
    answer_invalid:
      "The agent finished, but its answer could not be posted to the chat. Ask again.",
  });

/**
 * A run's reason: a known cancellation code of the server or a known code of
 * the agent's host device, each with its own text, or text.
 */
export type RunReason =
  | {
      readonly kind: "cancel_code";
      readonly code: RunCancelCode;
      readonly text: string;
    }
  | {
      readonly kind: "host_code";
      readonly code: string;
      readonly text: string;
    }
  | { readonly kind: "text"; readonly text: string };

/** A run as the panel shows it, with its agent's name. */
export interface RunRow {
  readonly id: string;
  /** The agent's label (`AgentRow.label`), or a fixed name. */
  readonly agentName: string;
  readonly state: AgentRunStateView;
  readonly stateLabel: string;
  readonly reason: RunReason | null;
  readonly createdAt: string;
  readonly finishedAt: string | null;
  /**
   * Whether the panel offers to stop the run on this device (#35, third
   * part): it is queued, running, or waiting for input, and its agent is one
   * that the account owns, that this device hosts, and that is enabled
   * (`grantableHere`).
   * The main process decides the stop itself.
   */
  readonly stoppable: boolean;
}

/** What an agent's row says of the agent's runs in progress. */
export interface AgentRunStatus {
  /** The state that its dot repeats, or null without a listed run. */
  readonly state: AgentRunStateView | null;
  readonly label: string;
}

/** An agent as the panel shows it. */
export interface AgentRow {
  readonly id: string;
  /** The name itself, for the agent's mark. */
  readonly name: string;
  /**
   * What the panel calls it: its name, with a number when another of the
   * account's own agents has the same one (`ownAgentLabels`).
   */
  readonly label: string;
  readonly ownerName: string;
  readonly disabledAt: string | null;
  /** Null for a disabled agent, whose row says since when it is disabled. */
  readonly runStatus: AgentRunStatus | null;
}

/** What the panel lists, in the order of the main process. */
export interface AgentPanelLists {
  readonly agents: readonly AgentRow[];
  readonly unfinishedRuns: readonly RunRow[];
  /** How many older unfinished runs are not listed. */
  readonly moreUnfinishedRuns: number;
  readonly finishedRuns: readonly RunRow[];
}

export interface AgentPanelModel {
  /** The text of the panel's status paragraph; empty when there is none. */
  readonly status: string;
  /** The agents and runs, or null when there is nothing to list. */
  readonly lists: AgentPanelLists | null;
}

function isRunCancelCode(reason: string): reason is RunCancelCode {
  return Object.hasOwn(RUN_CANCEL_MESSAGES, reason);
}

/**
 * The host device's code of a run that waits for its owner's answer (#42),
 * the one code of `RUN_HOST_MESSAGES` that a run that has not ended shows.
 */
const WAITING_FOR_ANSWER = "waiting_for_answer";

/**
 * The reason of a run: a known cancellation code of a cancelled run, a
 * known code of the host device of a failed or cancelled run, and
 * `waiting_for_answer` of a run that waits for input, as its own text; any
 * other reason as the text it is, or null without one.
 */
export function describeRunReason(run: AgentRunView): RunReason | null {
  if (run.reason === null) {
    return null;
  }
  if (run.state === "cancelled" && isRunCancelCode(run.reason)) {
    return {
      kind: "cancel_code",
      code: run.reason,
      text: RUN_CANCEL_MESSAGES[run.reason],
    };
  }
  if (
    ((run.state === "failed" || run.state === "cancelled") &&
      Object.hasOwn(RUN_HOST_MESSAGES, run.reason)) ||
    (run.state === "awaiting_input" && run.reason === WAITING_FOR_ANSWER)
  ) {
    return {
      kind: "host_code",
      code: run.reason,
      text: RUN_HOST_MESSAGES[run.reason] ?? run.reason,
    };
  }
  return { kind: "text", text: run.reason };
}

function runRows(
  runs: readonly AgentRunView[],
  agents: ReadonlyMap<string, AgentView>,
  labels: ReadonlyMap<string, string>,
): RunRow[] {
  return runs.map((run) => {
    const agent = agents.get(run.agentId);
    return {
      id: run.id,
      agentName:
        labels.get(run.agentId) ?? agent?.name ?? AGENT_MESSAGES.unknownAgent,
      state: run.state,
      stateLabel: RUN_STATE_LABELS[run.state],
      reason: describeRunReason(run),
      createdAt: run.createdAt,
      finishedAt: run.finishedAt,
      stoppable:
        (run.state === "queued" ||
          run.state === "running" ||
          run.state === "awaiting_input") &&
        agent?.grantableHere === true,
    };
  });
}

/**
 * The states of a run in progress, the one that matters most to a person
 * first: a run that waits for input goes on only once somebody answers, a
 * running one works and needs nobody, and a queued one did nothing yet.
 */
const RUN_STATES_BY_ATTENTION: readonly AgentRunStateView[] = [
  "awaiting_input",
  "running",
  "queued",
];

/**
 * What the row of the agent `agentId` says of its runs in progress: of
 * several runs, the state that matters most. It speaks of the listed runs
 * only. While older ones are not listed, an agent without a listed run may
 * still have one, so its text says no more than that none is shown.
 */
export function describeAgentRuns(
  agentId: string,
  {
    unfinishedRuns,
    moreUnfinishedRuns,
  }: Pick<AgentActivityView, "unfinishedRuns" | "moreUnfinishedRuns">,
): AgentRunStatus {
  const state = RUN_STATES_BY_ATTENTION.find((candidate) =>
    unfinishedRuns.some(
      (run) => run.agentId === agentId && run.state === candidate,
    ),
  );
  if (state !== undefined) {
    return { state, label: RUN_STATE_LABELS[state] };
  }
  return {
    state: null,
    label:
      moreUnfinishedRuns === 0
        ? AGENT_MESSAGES.noRun
        : AGENT_MESSAGES.noRunShown,
  };
}

function listsOf(state: AgentActivityView): AgentPanelLists {
  const agents = new Map(
    state.agents.map((agent) => [agent.id, agent] as const),
  );
  const labels = ownAgentLabels(state.agents);
  return {
    agents: state.agents.map(({ id, name, ownerName, disabledAt }) => ({
      id,
      name,
      label: labels.get(id) ?? name,
      ownerName,
      disabledAt,
      runStatus: disabledAt === null ? describeAgentRuns(id, state) : null,
    })),
    unfinishedRuns: runRows(state.unfinishedRuns, agents, labels),
    moreUnfinishedRuns: state.moreUnfinishedRuns,
    finishedRuns: runRows(state.finishedRuns, agents, labels),
  };
}

function isEmpty(state: AgentActivityView): boolean {
  return (
    state.agents.length === 0 &&
    state.unfinishedRuns.length === 0 &&
    state.moreUnfinishedRuns === 0 &&
    state.finishedRuns.length === 0
  );
}

/**
 * What the panel shows for the project that the shell shows:
 *
 * - a fixed text without the bridge, before the first agent activity, while
 *   no project is open in the main process or no device is signed in, and
 *   while the activity loads;
 * - the same loading text while the activity belongs to another project,
 *   for example right after the person opened this one, so that no other
 *   project's agents appear here;
 * - when `ready`, the agents and runs, in the main process's order;
 * - when `unavailable`, the problem as a fixed text, with what was loaded
 *   before. Without any of it, only the problem shows, because an empty
 *   list would claim what was never loaded.
 */
export function describeAgentPanel(
  view: AgentPanelView,
  projectId: string,
): AgentPanelModel {
  switch (view.kind) {
    case "unavailable":
      return { status: AGENT_MESSAGES.unavailable, lists: null };
    case "pending":
      return { status: AGENT_MESSAGES.pending, lists: null };
    case "known":
      break;
  }
  const { state } = view;
  if (state.status === "no_project") {
    return { status: AGENT_MESSAGES.noProject, lists: null };
  }
  if (state.projectId !== projectId || state.status === "loading") {
    return { status: AGENT_MESSAGES.loading, lists: null };
  }
  if (state.status === "unavailable") {
    return {
      status: AGENT_PROBLEM_MESSAGES[state.problem],
      lists: isEmpty(state) ? null : listsOf(state),
    };
  }
  return { status: "", lists: listsOf(state) };
}

/**
 * The note below the unfinished runs when older ones are not listed, with
 * the count's digits grouped as `format` groups them, by default in the
 * person's locale ("1,200" in English).
 */
export function describeMoreUnfinishedRuns(
  count: number,
  format: Intl.NumberFormat = new Intl.NumberFormat(),
): string {
  const shown = format.format(count);
  return count === 1
    ? `${shown} more run in progress is not shown.`
    : `${shown} more runs in progress are not shown.`;
}

export interface AgentTimeFormatOptions {
  /** Defaults to the person's locale. */
  readonly locale?: string;
  /** An IANA time zone such as "Europe/Istanbul"; defaults to the system's. */
  readonly timeZone?: string;
}

/**
 * The format of the panel's times: the date and the time, for example
 * "Nov 6, 2026, 9:30 AM". The panel makes a new one for each render, so
 * that a changed time zone of the system shows at the next change.
 */
export function agentTimeFormat(
  options: AgentTimeFormatOptions = {},
): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(options.locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: options.timeZone,
  });
}

/**
 * A time of the agent activity in `format`. A timestamp that is not a date
 * stays as it is.
 */
export function formatAgentTime(
  timestamp: string,
  format: Intl.DateTimeFormat,
): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? timestamp : format.format(date);
}

// Stopping a run on this device (#35, third part).

/** The fixed texts of stopping a run on this device. */
export const RUN_STOP_MESSAGES = Object.freeze({
  stop: "Stop run",
  stopping: "Stopping the run.",
  done: "The run is being stopped. It shows as cancelled once the server confirms it.",
  notDone: "The run could not be stopped.",
  /** After a call that failed on its way; nothing was stopped. */
  notSent: "The run could not be stopped. It was not sent. Try again.",
});

/** Why a stop was refused, after "The run could not be stopped." */
export const RUN_STOP_REFUSAL_MESSAGES: Readonly<
  Record<RunStopRefusal, string>
> = Object.freeze({
  unavailable:
    "This device is not connected or not signed in, or the agents are still loading. Try again once the runs show.",
  not_found: "It is no longer in progress.",
  not_hosted_here:
    "This device does not run this agent's runs, so it cannot stop them.",
  not_active:
    "It is not queued, running, or waiting for input on this device. A run that this device stopped running, for example after a restart, shows as failed once the agents reload.",
  ending: "It is already ending on this device.",
});

/** The sentence after a result of a stop. */
export function describeRunStopResult(result: RunStopResult): string {
  return result.outcome === "ok"
    ? RUN_STOP_MESSAGES.done
    : `${RUN_STOP_MESSAGES.notDone} ${RUN_STOP_REFUSAL_MESSAGES[result.reason]}`;
}

/**
 * The stops of one project's runs: the runs whose stop waits for its
 * answer, and the sentence while one waits or after the last answer, with
 * the run that it is about and the runs in progress that the panel listed
 * last (`runStopsAfter`).
 */
export interface RunStopView {
  readonly projectId: string;
  readonly pending: ReadonlySet<string>;
  readonly sentence: string;
  /** The run that the sentence is about; null without a sentence. */
  readonly sentenceRunId: string | null;
  /**
   * The IDs of the project's runs in progress in the last agent activity
   * that listed them, in its order; null before the first one.
   */
  readonly runsInProgress: readonly string[] | null;
}

export function idleRunStop(projectId: string): RunStopView {
  return {
    projectId,
    pending: new Set(),
    sentence: "",
    sentenceRunId: null,
    runsInProgress: null,
  };
}

/** A change of the stops of one project, applied to the view as it is then. */
export type RunStopChange = (current: RunStopView) => RunStopView;

/**
 * Starts the stop of `runId` in `view`, unless one of it waits, in which
 * case nothing is sent and both are null. Otherwise the call is made once,
 * and never again on its own: `begin` marks the run pending with the
 * sentence that says so, and `answer` settles with the change after the
 * answer, which takes the run off the pending ones and shows the answer's
 * sentence. Both sentences are about `runId` and end with it
 * (`runStopsAfter`). Each applies to the view as it is then, and changes
 * nothing in a view of another project.
 */
export function startRunStop(
  agents: Pick<AgentBridge, "stopRun">,
  view: RunStopView,
  runId: string,
): {
  readonly begin: RunStopChange | null;
  readonly answer: Promise<RunStopChange> | null;
} {
  if (view.pending.has(runId)) {
    return { begin: null, answer: null };
  }
  const { projectId } = view;
  const change =
    (pendingAfter: boolean, sentence: string): RunStopChange =>
    (current) => {
      if (current.projectId !== projectId) {
        return current;
      }
      const pending = new Set(current.pending);
      if (pendingAfter) {
        pending.add(runId);
      } else {
        pending.delete(runId);
      }
      return { ...current, pending, sentence, sentenceRunId: runId };
    };
  const answer = agents.stopRun(runId).then(
    (result) => change(false, describeRunStopResult(result)),
    () => change(false, RUN_STOP_MESSAGES.notSent),
  );
  return { begin: change(true, RUN_STOP_MESSAGES.stopping), answer };
}

/**
 * The stops of the projects that the panel showed, by project ID, so that
 * one project's pending stops and sentence never show on another project.
 */
export type RunStops = ReadonlyMap<string, RunStopView>;

export const NO_RUN_STOPS: RunStops = new Map();

/** The stops of `projectId`, or none. */
export function runStopOf(stops: RunStops, projectId: string): RunStopView {
  return stops.get(projectId) ?? idleRunStop(projectId);
}

function withRunStop(stops: RunStops, view: RunStopView): RunStops {
  return new Map(stops).set(view.projectId, view);
}

function sameRuns(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/**
 * The stops after the agent activity `view`, through which the panel
 * passes every new one (#560). Once the runs in progress that the panel
 * lists for the activity's project change, a sentence whose run is not
 * among them any more ends: that run was stopped, finished, or left the
 * list, and the sentence would otherwise stand under the runs that remain
 * or start later. So an answer that comes after its run had already left
 * them, such as "It is no longer in progress.", shows until they change
 * next, or until the next stop replaces it. The pending stops stay as they
 * are, and an activity that lists no runs, such as one that loads, changes
 * nothing. Returns `stops` itself while the runs stay the same.
 */
export function runStopsAfter(stops: RunStops, view: AgentPanelView): RunStops {
  if (view.kind !== "known" || view.state.projectId === null) {
    return stops;
  }
  const { projectId } = view.state;
  const { lists } = describeAgentPanel(view, projectId);
  if (lists === null) {
    return stops;
  }
  const runs = lists.unfinishedRuns.map((run) => run.id);
  const current = runStopOf(stops, projectId);
  if (
    current.runsInProgress !== null &&
    sameRuns(current.runsInProgress, runs)
  ) {
    return stops;
  }
  const ended =
    current.sentenceRunId !== null && !runs.includes(current.sentenceRunId);
  return withRunStop(
    stops,
    ended
      ? { ...current, runsInProgress: runs, sentence: "", sentenceRunId: null }
      : { ...current, runsInProgress: runs },
  );
}

/**
 * The stops after the panel left `projectId` or the page: a sentence whose
 * run had already left the runs in progress ends, because the panel has
 * shown it, and nobody sees the change of the runs that would end it. The
 * sentence of an answer that comes later is kept for the next time that
 * the panel shows the project. Returns `stops` itself without such a
 * sentence.
 */
export function runStopsLeft(stops: RunStops, projectId: string): RunStops {
  const current = runStopOf(stops, projectId);
  return current.sentenceRunId === null ||
    current.runsInProgress === null ||
    current.runsInProgress.includes(current.sentenceRunId)
    ? stops
    : withRunStop(stops, { ...current, sentence: "", sentenceRunId: null });
}

/** What the stop of the panel's runs shows, and what it does. */
export interface RunStopControls {
  readonly view: RunStopView;
  readonly onStop: (runId: string) => void;
}

/**
 * The stop controls of `projectId` over the stops of every project, which
 * `update` changes (`useHeldRunStops`). An answer changes the stops of the
 * project that it was sent for, also while another project is shown.
 */
export function runStopControls(
  agents: Pick<AgentBridge, "stopRun">,
  projectId: string,
  stops: RunStops,
  update: (change: (current: RunStops) => RunStops) => void,
): RunStopControls {
  const view = runStopOf(stops, projectId);
  return {
    view,
    onStop: (runId: string) => {
      const { begin, answer } = startRunStop(agents, view, runId);
      const apply = (change: RunStopChange) =>
        update((current) =>
          withRunStop(current, change(runStopOf(current, projectId))),
        );
      if (begin !== null) {
        apply(begin);
      }
      void answer?.then(apply);
    },
  };
}

// Creating an agent from the panel (#294).

/**
 * The longest name of an agent in characters (Unicode code points), as the
 * contract and the protocol count it (`AGENT_LIMITS.agentName` and
 * `LIMITS.agentName`). The renderer imports no value of the contract, so
 * the tests check that the two match.
 */
export const MAX_AGENT_NAME_LENGTH = 64;

/**
 * The most enabled agents of a project, of agents created in a project over
 * its lifetime, disabled ones included, and of new agents of an account in
 * 24 hours (the protocol's `AGENT_COUNT_LIMITS`), for the sentences of
 * `agent_limit` and `rate_limited`; the tests check them against the
 * protocol.
 */
export const MAX_ENABLED_AGENTS_PER_PROJECT = 20;
export const MAX_AGENTS_PER_PROJECT = 500;
export const MAX_NEW_AGENTS_PER_DAY = 20;

/** The fixed texts of the dialog that creates an agent. */
export const AGENT_CREATE_MESSAGES = Object.freeze({
  /** The button after the agents, which opens the dialog. */
  newAgent: "New agent",
  title: "Create an agent",
  /**
   * What creating an agent does (#294): this device becomes its host
   * device, the person owns it, and an agent has no AI provider of its own
   * (ADR 0007, update of 2026-11-14): a run names one of the host device's
   * provider connections.
   */
  hint: "The agent runs on this device, and you own it. Everyone in the workspace sees it. You choose one of this device's AI provider connections each time you ask it for a run in the chat.",
  nameLabel: "Name",
  create: "Create agent",
  cancel: "Cancel",
  nameMissing: "Enter a name.",
  nameTooLong: `A name has at most ${String(MAX_AGENT_NAME_LENGTH)} characters.`,
  creating: "Creating the agent.",
  done: "The agent was created. It shows in the list once the agents reload. Grant it permissions on the Permissions screen before you ask it for a run.",
  unknown:
    "It is not known whether the agent was created. Check the list of agents before you create it again; the request is not sent again on its own.",
  notDone: "The agent could not be created.",
  /** After a call that failed on its way; nothing was sent. */
  notSent: "The agent could not be created. It was not sent. Try again.",
  /**
   * The button after a created agent, which only shows the Permissions
   * screen: it grants nothing.
   */
  openPermissions: "Open Permissions",
});

/**
 * Why creating an agent was refused, after "The agent could not be
 * created." `too_soon` and `rate_limited` say how long to wait.
 */
export const AGENT_CREATE_REFUSAL_MESSAGES: Readonly<
  Record<Exclude<CreateAgentRefusal, "too_soon" | "rate_limited">, string>
> & {
  readonly tooSoon: (wait: string) => string;
  readonly rateLimited: (wait: string) => string;
} = Object.freeze({
  invalid:
    "The name is not allowed. Use visible characters, without line breaks.",
  not_open:
    "The project was closed before it was sent. Open the project, then try again.",
  busy: "Another agent is being created. Wait for its answer, then try again.",
  not_signed_in:
    "This device is not signed in, or the server did not accept its sign-in. Sign in on the Account screen, then try again.",
  unavailable:
    "This device cannot send it now. Wait until the sign-in or the current change of the account is finished, then try again.",
  tooSoon: (wait: string) =>
    `This device sent many changes in a short time. Try again in ${wait}.`,
  rateLimited: (wait: string) =>
    `The server asked to wait. Try again in ${wait}. An account creates at most ${String(MAX_NEW_AGENTS_PER_DAY)} agents in 24 hours.`,
  agent_limit: `This project has reached one of its limits on agents: at most ${String(MAX_ENABLED_AGENTS_PER_PROJECT)} enabled agents at a time, and at most ${String(MAX_AGENTS_PER_PROJECT)} agents created in it over its lifetime, disabled ones included. Ask one of its enabled agents instead, or create the agent in another project.`,
  not_found:
    "The server does not know this project for your account. Check the list of projects.",
  conflict:
    "The project or its workspace is archived, so it takes no new agents.",
  failed: "The server refused it.",
});

/** The sentence after a result of creating an agent. */
export function describeAgentCreateResult(result: CreateAgentResult): string {
  switch (result.outcome) {
    case "ok":
      return AGENT_CREATE_MESSAGES.done;
    case "unknown":
      return AGENT_CREATE_MESSAGES.unknown;
    case "refused": {
      const { reason, retryAfterMs } = result;
      const text =
        reason === "too_soon"
          ? AGENT_CREATE_REFUSAL_MESSAGES.tooSoon(
              describeWait(retryAfterMs ?? 1_000),
            )
          : reason === "rate_limited"
            ? AGENT_CREATE_REFUSAL_MESSAGES.rateLimited(
                describeWait(retryAfterMs ?? 60_000),
              )
            : AGENT_CREATE_REFUSAL_MESSAGES[reason];
      return `${AGENT_CREATE_MESSAGES.notDone} ${text}`;
    }
  }
}

/**
 * The name as the renderer sends it: trimmed of white space at the start
 * and the end, which nobody sees. It is not normalized: the API stores an
 * agent's name as sent (ADR 0005, update of 2026-11-02).
 */
export function agentNameToSend(text: string): string {
  return text.trim();
}

/**
 * The problem of a name before it is sent, or undefined: none after
 * `agentNameToSend`, or longer than the limit in characters (code points),
 * as the contract and the protocol count it. The main process refuses
 * both. The characters are counted only when the name is longer in UTF-16
 * code units.
 */
export function agentNamePrompt(name: string): string | undefined {
  if (name === "") {
    return AGENT_CREATE_MESSAGES.nameMissing;
  }
  return name.length > MAX_AGENT_NAME_LENGTH &&
    Array.from(name).length > MAX_AGENT_NAME_LENGTH
    ? AGENT_CREATE_MESSAGES.nameTooLong
    : undefined;
}

/**
 * The form that creates an agent, for one project: whether its dialog is
 * open, the field's text, why the last name was not sent, whether a
 * creation waits for its answer, the sentence after the last answer, and
 * whether that answer created an agent, which offers the Permissions
 * screen.
 */
export interface AgentCreateView {
  readonly projectId: string;
  readonly open: boolean;
  readonly draft: string;
  readonly problem: string | undefined;
  readonly running: boolean;
  readonly sentence: string;
  readonly created: boolean;
  /**
   * The last answer and its time by the renderer's clock, while it is a
   * refusal that says how long to wait (`agentCreateShown`); undefined
   * otherwise.
   */
  readonly refusedWait:
    { readonly result: CreateAgentResult; readonly at: number } | undefined;
}

export function idleAgentCreate(projectId: string): AgentCreateView {
  return {
    projectId,
    open: false,
    draft: "",
    problem: undefined,
    running: false,
    sentence: "",
    created: false,
    refusedWait: undefined,
  };
}

/** The form with its dialog open, unless a creation waits for its answer. */
export function openAgentCreate(view: AgentCreateView): AgentCreateView {
  return view.running ? view : { ...view, open: true };
}

/**
 * The form with its dialog closed without a creation: the name stays for
 * the next time, and its problem goes.
 */
export function closeAgentCreate(view: AgentCreateView): AgentCreateView {
  return view.open ? { ...view, open: false, problem: undefined } : view;
}

/** The form after the person typed `text`: the old problem goes. */
export function editAgentDraft(
  view: AgentCreateView,
  text: string,
): AgentCreateView {
  return { ...view, draft: text, problem: undefined };
}

/**
 * Starts creating the agent of the form's draft, unless one is running.
 * `next` is the form at once: with the name's problem, its dialog as it is,
 * and nothing sent, or running, with its dialog closed. `answer`, when
 * something is sent, settles with a function that gives the form after the
 * answer, applied to the form as it is then; for a form of another project
 * it changes nothing. A created agent's name leaves the field only while the
 * field still holds that name. This is only a safeguard, because the dialog
 * is closed while a creation runs. The call is made once, and never again on
 * its own; a rejected call says that nothing was sent.
 */
export function startAgentCreate(
  agents: Pick<AgentBridge, "createAgent">,
  view: AgentCreateView,
): {
  readonly next: AgentCreateView;
  readonly answer: Promise<
    (current: AgentCreateView) => AgentCreateView
  > | null;
} {
  if (view.running) {
    return { next: view, answer: null };
  }
  const name = agentNameToSend(view.draft);
  const problem = agentNamePrompt(name);
  if (problem !== undefined) {
    return { next: { ...view, problem }, answer: null };
  }
  const { projectId } = view;
  const settle =
    (
      sentence: string,
      created: boolean,
      refusedWait?: AgentCreateView["refusedWait"],
    ) =>
    (current: AgentCreateView): AgentCreateView =>
      current.projectId !== projectId
        ? current
        : {
            ...current,
            running: false,
            sentence,
            created,
            refusedWait,
            // A created agent's name leaves the field, unless the field
            // holds another one; any other answer keeps it, so that the
            // person can correct it or try again.
            draft:
              created && agentNameToSend(current.draft) === name
                ? ""
                : current.draft,
          };
  const answer = agents.createAgent(projectId, name).then(
    (result) =>
      settle(
        describeAgentCreateResult(result),
        result.outcome === "ok",
        result.outcome === "refused" && result.retryAfterMs !== null
          ? { result, at: Date.now() }
          : undefined,
      ),
    () => settle(AGENT_CREATE_MESSAGES.notSent, false),
  );
  return {
    next: {
      ...view,
      open: false,
      problem: undefined,
      running: true,
      sentence: AGENT_CREATE_MESSAGES.creating,
      created: false,
      refusedWait: undefined,
    },
    answer,
  };
}

/**
 * The forms of the projects that the panel showed, by project ID, so that
 * one project's draft, running creation, and sentence never show on
 * another project, and returning to a project shows its own form with the
 * sentence of its last answer.
 */
export type AgentCreateForms = ReadonlyMap<string, AgentCreateView>;

export const NO_AGENT_CREATE_FORMS: AgentCreateForms = new Map();

/** The form of `projectId`, or an empty one. */
export function agentCreateOf(
  forms: AgentCreateForms,
  projectId: string,
): AgentCreateView {
  return forms.get(projectId) ?? idleAgentCreate(projectId);
}

function withAgentCreate(
  forms: AgentCreateForms,
  view: AgentCreateView,
): AgentCreateForms {
  return new Map(forms).set(view.projectId, view);
}

/**
 * The forms as the panel begins to show the one of `projectId` at `now`:
 * the wait that a refusal names counts from its answer. A wait that is over
 * is the shortest one.
 */
export function agentCreateShown(
  forms: AgentCreateForms,
  projectId: string,
  now: number,
): AgentCreateForms {
  const view = forms.get(projectId);
  if (view?.refusedWait === undefined) {
    return forms;
  }
  const { result, at } = view.refusedWait;
  return withAgentCreate(forms, {
    ...view,
    sentence: describeAgentCreateResult(afterWait(result, now - at)),
  });
}

/**
 * The forms after the panel left `projectId`: its dialog does not open by
 * itself when the panel shows the project again.
 */
export function agentCreateLeft(
  forms: AgentCreateForms,
  projectId: string,
): AgentCreateForms {
  const view = agentCreateOf(forms, projectId);
  const left = closeAgentCreate(view);
  return left === view ? forms : withAgentCreate(forms, left);
}

/** What the form that creates an agent shows, and what it does. */
export interface AgentCreateControls {
  readonly view: AgentCreateView;
  /** Opens the dialog. */
  readonly onOpen: () => void;
  /** Closes the dialog without a creation; the name stays. */
  readonly onCancel: () => void;
  readonly onDraft: (text: string) => void;
  readonly onCreate: () => void;
  /**
   * Shows the Permissions screen of the open project after a created
   * agent; none outside the shell.
   */
  readonly onOpenPermissions?: (() => void) | undefined;
}

/**
 * The controls of the form of `projectId` over the forms of every project,
 * which `update` changes (`useHeldAgentCreateForms`). Typing changes the
 * shown project's form only, and an answer changes the form of the project
 * that it was sent for, also while another project or another screen is
 * shown.
 */
export function agentCreateControls(
  agents: Pick<AgentBridge, "createAgent">,
  projectId: string,
  forms: AgentCreateForms,
  update: (change: (current: AgentCreateForms) => AgentCreateForms) => void,
  onOpenPermissions?: () => void,
): AgentCreateControls {
  const view = agentCreateOf(forms, projectId);
  return {
    view,
    onOpen: () =>
      update((current) =>
        withAgentCreate(
          current,
          openAgentCreate(agentCreateOf(current, projectId)),
        ),
      ),
    onCancel: () => update((current) => agentCreateLeft(current, projectId)),
    onDraft: (text: string) =>
      update((current) =>
        withAgentCreate(
          current,
          editAgentDraft(agentCreateOf(current, projectId), text),
        ),
      ),
    onCreate: () => {
      const { next, answer } = startAgentCreate(agents, view);
      update((current) => withAgentCreate(current, next));
      void answer?.then((settle) =>
        update((current) =>
          withAgentCreate(current, settle(agentCreateOf(current, projectId))),
        ),
      );
    },
    onOpenPermissions,
  };
}
