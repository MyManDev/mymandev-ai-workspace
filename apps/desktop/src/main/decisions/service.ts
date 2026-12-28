// The decision service (#43): the questions that agent runs ask, and their
// answers, in the main process. It follows the decisions of the workspace
// service's open project, sends a person's answer, and gives the host run
// supervisor its `RunQuestions` (`asked.ts`).
//
// - The service owns its own resync gate. After each `workspace.subscribed`
//   of the selected workspace, whenever another project opens, and after an
//   answer that was refused or lost, it loads the open project's decisions.
//   The events that arrived meanwhile apply after the load, in order. A
//   failed load is retried with the workspace service's backoff.
// - `workspace.decision.created` and `workspace.decision.answered` change
//   the list at once. An open decision closes without an event of its own.
//   When an `agent.run.state_changed` reports that its run finished, the
//   service closes it and loads the list again: the host device's clock
//   wrote the time of that event, so the server's list has the final state.
// - Only the server decides that a decision's time ended. This device's
//   clock can be wrong, so it never closes a decision and never refuses an
//   answer. When it passes an `expiresAt`, the list loads again, and again
//   after a growing wait while the server still lists the decision as open
//   (`followEnds`).
// - A sign-out, another device, another workspace, or another project clears
//   the list and drops the answers on their way. While the device is paused,
//   everything stays (`heldDevice`).
// - `answer` sends one answer of a person. It checks first what the server
//   checks: that the decision is open in the list, that the account owns the
//   agent, and that this device hosts it. One answer to a decision is on its
//   way at a time, and the same one goes again after a lost reply
//   (`send.ts`).
//
// An answer gives no permission: nothing here reaches the grants or the
// enforcement point. The question, the choices, and the answer are text of
// an agent and of a person. The logs are fixed text with a failure code at
// most, never such a text, a name, or an ID.
import {
  type Decision,
  type DecisionId,
  DecisionIdSchema,
  type DecisionListResponse,
  type EventId,
  isTerminalRunState,
  newId,
  type ProjectId,
  ProjectIdSchema,
  type ReceivedServerEvent,
  type RunId,
  type WorkspaceId,
} from "@mymandev/protocol";
import type {
  AccountStatus,
  AnswerDecisionRefusal,
  AnswerDecisionResult,
} from "../../shared/ipc-contract.ts";
import type { AccountService } from "../account.ts";
import type { RunQuestions } from "../agents/run-questions.ts";
import type { AgentActivityService } from "../agents/service.ts";
import { workspaceActionMayHaveSent } from "../api-actions.ts";
import type {
  WorkspaceReadFailure,
  WorkspaceReadResult,
} from "../api-reads.ts";
import type { ConnectionClient, ServerMessage } from "../connection/client.ts";
import { answerOnceReadsGoOn, isHeldBack } from "../held-back-reads.ts";
import { heldDevice } from "../held-device.ts";
import type { ScheduleTimer } from "../runtime.ts";
import {
  createResyncGate,
  type ResyncGeneration,
} from "../workspace/resync.ts";
import {
  workspaceRetryDelayMs,
  type WorkspaceService,
  type WorkspaceState,
} from "../workspace/service.ts";
import { ANSWER_OUTCOMES, decisionAccess, prepareAnswer } from "./answer.ts";
import { type AskingAccount, createAskedDecisions } from "./asked.ts";
import {
  applyDecision,
  closeOfRun,
  type DecisionList,
  decisionsFromSnapshot,
  findDecision,
  nextExpiry,
} from "./list.ts";
import { sendDecisionWrite } from "./send.ts";

/**
 * How long after an `expiresAt`, by this device's clock, the list loads
 * again, so that the first load finds the decision closed also with a clock
 * that is a little ahead of the server's.
 */
export const DECISION_END_MARGIN_MS = 5_000;

/**
 * The first wait before the list loads again while the server still lists a
 * decision as open whose `expiresAt` this device's clock has passed. It
 * doubles with each of these loads, up to `DECISION_END_WAIT_MAX_MS`.
 */
export const DECISION_END_WAIT_MIN_MS = 60_000;

/**
 * The longest wait for the end of a decision. A timer for a later end looks
 * at the clock again after it, because the clock may have been set.
 */
export const DECISION_END_WAIT_MAX_MS = 3_600_000;

/**
 * How many finished runs the service remembers for the open project, so
 * that a question whose event comes after the end of its run shows as ended.
 */
export const MAX_REMEMBERED_RUNS = 200;

/**
 * - `no_project`: no project is open, or no device is signed in; the state
 *   is empty.
 * - `loading`: the open project's decisions have not loaded yet.
 * - `ready`: they loaded. It stays `ready` during later loads.
 * - `unavailable`: the last load failed; `problem` holds the failure until a
 *   load succeeds. What was loaded before stays.
 */
export type DecisionServiceStatus =
  "no_project" | "loading" | "ready" | "unavailable";

/** The service's state. Every value is frozen. */
export interface DecisionState {
  /** Grows by one with every change. */
  readonly revision: number;
  readonly status: DecisionServiceStatus;
  /** Only with `unavailable`. */
  readonly problem?: WorkspaceReadFailure;
  /** The selected workspace while a project is open, else null. */
  readonly workspaceId: WorkspaceId | null;
  readonly projectId: ProjectId | null;
  /** The open decisions, the most recently created first. */
  readonly open: readonly Decision[];
  /** The last closed decisions, the last closed first. */
  readonly closed: readonly Decision[];
}

/** The part of the account service that the decision service uses. */
export type DecisionAccount = AskingAccount &
  Pick<AccountService, "status" | "onStatusChange">;

/** The part of the connection client that it uses. It holds no way to send. */
export type DecisionConnection = Pick<
  ConnectionClient,
  "status" | "onStatusChange" | "onMessage"
>;

export interface DecisionServiceOptions {
  readonly account: DecisionAccount;
  readonly connection: DecisionConnection;
  readonly workspaces: Pick<
    WorkspaceService,
    "state" | "onChange" | "ownMemberId"
  >;
  /** The open project's agents, for the host device of a decision's agent. */
  readonly agents: Pick<AgentActivityService, "state">;
  /** Defaults to `setTimeout`. */
  readonly scheduleTimer?: ScheduleTimer;
  /** A monotonic clock in milliseconds; defaults to `performance.now`. */
  readonly now?: () => number;
  /**
   * The system clock in milliseconds, only to tell when an `expiresAt` may
   * have passed; defaults to `Date.now`.
   */
  readonly clock?: () => number;
  /**
   * Receives fixed messages with a failure code at most. An error that it
   * throws is ignored.
   */
  readonly log?: (message: string) => void;
}

export interface DecisionService {
  /** The current state. */
  readonly state: () => DecisionState;
  /** Calls `listener` after every change. The result removes the listener. */
  readonly onChange: (listener: (state: DecisionState) => void) => () => void;
  /**
   * Sends a person's answer to an open decision of the open project, once for
   * each call. The values are the renderer's, so every one is checked. Never
   * rejects.
   */
  readonly answer: (
    projectId: string,
    decisionId: string,
    text: string,
  ) => Promise<AnswerDecisionResult>;
  /** For the host run supervisor: the questions of this device's runs. */
  readonly runQuestions: RunQuestions;
  /** Stops listening, cancels the timers, and ends what is on its way. */
  readonly close: () => void;
}

/** The events that this service passes through its gate. */
type DecisionEvent = Extract<
  ReceivedServerEvent,
  {
    type:
      | "workspace.decision.created"
      | "workspace.decision.answered"
      | "agent.run.state_changed";
  }
>;

const NO_DECISIONS: readonly Decision[] = Object.freeze([]);
const ANSWERED: AnswerDecisionResult = Object.freeze({ outcome: "ok" });
const UNKNOWN: AnswerDecisionResult = Object.freeze({ outcome: "unknown" });

function refused(
  reason: AnswerDecisionRefusal,
  retryAfterMs: number | null = null,
): AnswerDecisionResult {
  return Object.freeze({
    outcome: "refused",
    reason,
    retryAfterMs,
  }) as AnswerDecisionResult;
}

function scheduleWithSetTimeout(
  callback: () => void,
  delayMs: number,
): () => void {
  const handle = setTimeout(callback, delayMs);
  return () => clearTimeout(handle);
}

export function createDecisionService(
  options: DecisionServiceOptions,
): DecisionService {
  const { account, connection, workspaces, agents } = options;
  const schedule = options.scheduleTimer ?? scheduleWithSetTimeout;
  const now = options.now ?? (() => performance.now());
  const clock = options.clock ?? Date.now;

  function log(message: string): void {
    try {
      options.log?.(message);
    } catch {
      // A failing log changes nothing.
    }
  }

  const asked = createAskedDecisions({ account, schedule, now, log });

  let closed = false;
  /** The device that the service works for, compared only; see `heldDevice`. */
  let device: string | null = null;
  let connected = false;
  /** Ends the answers on their way with the device that sends them. */
  let session = new AbortController();
  /** The decisions with an answer of this device on its way. */
  let answering = new Set<DecisionId>();

  let workspaceId: WorkspaceId | null = null;
  let projectId: ProjectId | null = null;
  const gate = createResyncGate<DecisionEvent>({
    sizeOf: (event) => Buffer.byteLength(JSON.stringify(event), "utf8"),
  });
  let list: DecisionList | null = null;
  let problem: WorkspaceReadFailure | null = null;
  let attempt = 0;
  let cancelRetry: (() => void) | null = null;
  /** A load that began and waits for the one in flight. */
  let wanted: ResyncGeneration | null = null;
  /** The load in flight; another object after a reset. */
  let inFlight: object | null = null;

  /**
   * The decisions that this device answered in the open project, so that a
   * load that was read before the answer does not open them again.
   */
  const answeredHere = new Map<DecisionId, Decision>();
  /** The runs that finished, with their times, the oldest first. */
  const finishedRuns = new Map<RunId, string>();

  /**
   * What the timer of `followEnds` waits for: the end of the next open
   * decision, or the next load while an end is `overdue`; null without one.
   */
  let endWait: number | "overdue" | null = null;
  let cancelEndWait: (() => void) | null = null;
  /** The end that is `overdue`, and how many waits passed for it in a row. */
  let overdueAt: number | null = null;
  let overdueWaits = 0;

  let revision = 0;
  let dirty = false;
  let current = buildState();
  const listeners = new Set<(state: DecisionState) => void>();

  function buildState(): DecisionState {
    const base = {
      revision,
      workspaceId: projectId === null ? null : workspaceId,
      projectId,
      open: list?.open ?? NO_DECISIONS,
      closed: list?.closed ?? NO_DECISIONS,
    };
    if (projectId === null) {
      return Object.freeze({ ...base, status: "no_project" });
    }
    if (problem !== null) {
      return Object.freeze({ ...base, status: "unavailable", problem });
    }
    return Object.freeze({
      ...base,
      status: list === null ? "loading" : "ready",
    });
  }

  function touch(): void {
    dirty = true;
  }

  function flush(): void {
    if (!dirty || closed) {
      return;
    }
    dirty = false;
    revision += 1;
    const state = buildState();
    current = state;
    for (const listener of [...listeners]) {
      // A listener that changed the state again has notified everyone of
      // the newer state already.
      if (current !== state) {
        return;
      }
      try {
        listener(state);
      } catch {
        log("A decision state listener failed.");
      }
    }
  }

  /** Runs one entry point and then publishes what it changed. */
  function run<T>(action: () => T): T {
    try {
      return action();
    } finally {
      followEnds();
      flush();
    }
  }

  function setList(next: DecisionList): void {
    if (next !== list) {
      list = next;
      touch();
    }
  }

  // The end of a decision's time.

  function stopEndWait(): void {
    cancelEndWait?.();
    cancelEndWait = null;
    endWait = null;
  }

  /** How long the next open decision has left, by this device's clock. */
  function nextEnd(): { readonly at: number; readonly leftMs: number } | null {
    const at = list === null ? null : nextExpiry(list);
    return at === null
      ? null
      : { at, leftMs: at + DECISION_END_MARGIN_MS - clock() };
  }

  function waitForEnd(target: number | "overdue", delayMs: number): void {
    stopEndWait();
    endWait = target;
    cancelEndWait = schedule(
      () => {
        cancelEndWait = null;
        endWait = null;
        run(() => {
          if (target === "overdue") {
            overdueWaits += 1;
          }
          const next = nextEnd();
          if (next !== null && next.leftMs <= 0) {
            load();
          } else if (next !== null && target !== "overdue") {
            // The timer fired early, or in the middle of a long wait. It is
            // set again here, so that `followEnds`, which reads the clock
            // once more, knows of a wait when the end passes in between.
            waitForEnd(next.at, next.leftMs);
          }
        });
      },
      Math.min(delayMs, DECISION_END_WAIT_MAX_MS),
    );
  }

  /**
   * Loads the list again once the next open decision's time ended by this
   * device's clock. The decision stays open until the server says otherwise.
   * While it does not, the clock is ahead, and each next load waits longer:
   * a clock that is a day ahead costs one load an hour, and no loop.
   */
  function followEnds(): void {
    const next = closed ? null : nextEnd();
    if (next === null) {
      stopEndWait();
      overdueAt = null;
      return;
    }
    if (!connected || inFlight !== null || cancelRetry !== null) {
      // A load is on its way, or comes with the retry or the subscription.
      stopEndWait();
      return;
    }
    if (next.leftMs > 0) {
      overdueAt = null;
      if (endWait !== next.at) {
        waitForEnd(next.at, next.leftMs);
      }
      return;
    }
    if (overdueAt !== next.at) {
      // The decision before it closed: the waits start anew.
      overdueAt = next.at;
      overdueWaits = 0;
      if (endWait === "overdue") {
        stopEndWait();
      }
    }
    if (endWait === "overdue") {
      return;
    }
    if (endWait !== null) {
      // The clock passed the end before the timer fired.
      stopEndWait();
      load();
      return;
    }
    // The server reported the decision as open, and its time had ended here.
    waitForEnd("overdue", DECISION_END_WAIT_MIN_MS * 2 ** overdueWaits);
  }

  // The open project.

  function stopRetry(): void {
    cancelRetry?.();
    cancelRetry = null;
  }

  /** Forgets the open project's decisions and every load of them. */
  function clearProject(): void {
    if (projectId !== null) {
      touch();
    }
    stopRetry();
    list = null;
    problem = null;
    attempt = 0;
    wanted = null;
    answeredHere.clear();
    finishedRuns.clear();
  }

  /** Forgets everything: a sign-out, or another device. */
  function reset(): void {
    session.abort();
    session = new AbortController();
    answering = new Set();
    asked.forget();
    // Its answer is dropped, so the next load need not wait for it.
    inFlight = null;
    gate.end();
    clearProject();
    workspaceId = null;
    projectId = null;
  }

  /** Follows the workspace service's selected workspace and open project. */
  function follow(state: WorkspaceState): void {
    const nextWorkspace = device === null ? null : state.selectedWorkspaceId;
    const nextProject = nextWorkspace === null ? null : state.openProjectId;
    if (nextWorkspace !== workspaceId) {
      // The subscription, if any, belonged to the previous workspace.
      gate.end();
      clearProject();
      workspaceId = nextWorkspace;
      projectId = null;
    }
    if (nextProject !== projectId) {
      clearProject();
      projectId = nextProject;
      touch();
      load();
    }
  }

  // The loads.

  /**
   * Begins a load and sends it once no other one is in flight. A load that
   * began and was not sent yet covers every later reason.
   */
  function load(): void {
    if (closed || projectId === null) {
      return;
    }
    stopRetry();
    if (wanted === null || wanted !== gate.generation()) {
      wanted = gate.begin("all").generation;
    }
    sendWanted();
  }

  function sendWanted(): void {
    if (inFlight !== null || wanted === null) {
      return;
    }
    const generation = wanted;
    wanted = null;
    const project = projectId;
    if (generation !== gate.generation() || project === null) {
      // Stale: an overflow or the end of the subscription came after it.
      return;
    }
    const request = {};
    inFlight = request;
    void answerOnceReadsGoOn(account, () =>
      account.readWorkspaceData("listDecisions", { projectId: project }),
    )
      .catch(() => ({ ok: false, reason: "unavailable" }) as const)
      .then((result) => {
        if (closed || inFlight !== request) {
          return;
        }
        run(() => {
          inFlight = null;
          loaded(project, generation, result);
          sendWanted();
        });
      });
  }

  function loaded(
    project: ProjectId,
    generation: ResyncGeneration,
    result: WorkspaceReadResult<DecisionListResponse>,
  ): void {
    if (project !== projectId) {
      return;
    }
    if (isHeldBack(result)) {
      // Held back or overtaken: no failure. The events keep waiting, and
      // reads go on now.
      if (gate.reloadFailed(generation)) {
        load();
      }
      return;
    }
    const next = result.ok
      ? decisionsFromSnapshot(project, result.value)
      : null;
    if (next === null) {
      // An answer with another project's decisions is a failure too.
      loadFailed(generation, result.ok ? "failed" : result.reason);
      return;
    }
    const events = gate.reloaded(generation);
    if (events === null) {
      return;
    }
    list = next;
    problem = null;
    attempt = 0;
    touch();
    for (const decision of [...next.open, ...next.closed]) {
      asked.reported(decision);
    }
    for (const decision of answeredHere.values()) {
      setList(applyDecision(list, decision));
    }
    applyEvents(events);
  }

  function loadFailed(
    generation: ResyncGeneration,
    reason: WorkspaceReadFailure,
  ): void {
    if (!gate.reloadFailed(generation)) {
      return;
    }
    problem = reason;
    touch();
    log(`The decisions did not load (${reason}).`);
    retryLater(reason);
  }

  function retryLater(reason: WorkspaceReadFailure): void {
    stopRetry();
    cancelRetry = schedule(
      () => {
        cancelRetry = null;
        run(load);
      },
      workspaceRetryDelayMs(attempt, reason),
    );
    attempt += 1;
  }

  // The events.

  function rememberFinished(runId: RunId, at: string): void {
    finishedRuns.set(runId, at);
    if (finishedRuns.size > MAX_REMEMBERED_RUNS) {
      for (const oldest of finishedRuns.keys()) {
        finishedRuns.delete(oldest);
        break;
      }
    }
  }

  function applyEvents(events: readonly DecisionEvent[]): void {
    let closedWithRun = false;
    for (const event of events) {
      if (list === null) {
        return;
      }
      let runId: RunId;
      if (event.type === "agent.run.state_changed") {
        ({ runId } = event.payload);
        rememberFinished(runId, event.occurredAt);
      } else {
        const { decision } = event.payload;
        ({ runId } = decision);
        setList(applyDecision(list, decision));
      }
      const finishedAt = finishedRuns.get(runId);
      if (finishedAt !== undefined) {
        const next = closeOfRun(list, runId, finishedAt);
        closedWithRun ||= next !== list;
        setList(next);
      }
    }
    if (closedWithRun && cancelRetry === null) {
      // The host device's clock wrote the time of the run's end, so whether
      // that was before the end of the decision's time is the server's word.
      load();
    }
  }

  function eventReceived(event: ReceivedServerEvent): void {
    switch (event.type) {
      case "workspace.decision.created":
      case "workspace.decision.answered":
        // The runs of every project wait for their answers.
        asked.reported(event.payload.decision);
        if (event.payload.decision.projectId !== projectId) {
          return;
        }
        break;
      case "agent.run.state_changed":
        if (!isTerminalRunState(event.payload.state)) {
          return;
        }
        asked.runFinished(event.payload.runId);
        break;
      default:
        return;
    }
    if (event.workspaceId !== workspaceId || projectId === null) {
      return;
    }
    switch (gate.push(event)) {
      case "apply":
        applyEvents([event]);
        return;
      case "overflowed":
        log("Too many decision events waited; the decisions load again.");
        wanted = null;
        retryLater("unavailable");
        return;
      case "buffered":
      case "dropped":
      case "ignored":
        return;
    }
  }

  // The frames, the account, the connection, and the workspace service.

  /**
   * The subscription ended: the next `workspace.subscribed` loads again. The
   * gate dropped the answer of a load on its way, so a list that is missing
   * or failed to load is asked for again now, because a subscription that
   * the server ended for good brings no `workspace.subscribed`.
   */
  function endSubscription(): void {
    gate.end();
    wanted = null;
    if (list !== null && problem === null) {
      stopRetry();
    } else if (cancelRetry === null) {
      load();
    }
  }

  function messageReceived(message: ServerMessage): void {
    if (device === null) {
      return;
    }
    if (message.kind === "event") {
      eventReceived(message.event);
      return;
    }
    const frame = message.frame;
    switch (frame.type) {
      case "workspace.subscribed":
        asked.missed();
        if (frame.workspaceId === workspaceId) {
          wanted = gate.subscribed();
          stopRetry();
          sendWanted();
        }
        return;
      case "workspace.subscribe_refused":
      case "workspace.unsubscribed":
        if (frame.workspaceId === workspaceId) {
          endSubscription();
        }
        return;
      default:
        // The workspace service follows the membership and the selection.
        return;
    }
  }

  function followConnection(): void {
    if (connected && device !== null) {
      asked.connected();
    } else {
      asked.disconnected();
    }
  }

  function accountChanged(status: AccountStatus): void {
    const next = heldDevice(device, status);
    if (next === device) {
      return;
    }
    if (device !== null) {
      reset();
    }
    device = next;
    followConnection();
    follow(workspaces.state());
  }

  function connectionChanged(state: string): void {
    const isConnected = state === "connected";
    if (isConnected === connected) {
      return;
    }
    connected = isConnected;
    followConnection();
    if (!isConnected) {
      endSubscription();
    }
  }

  // The person's answer.

  /** Why the answer is not sent, or the decision and the text to send. */
  function checkAnswer(
    projectValue: string,
    decisionValue: string,
    text: string,
  ):
    | { readonly refusal: AnswerDecisionRefusal }
    | { readonly decision: Decision; readonly answer: string } {
    const project = ProjectIdSchema.safeParse(projectValue);
    const decisionId = DecisionIdSchema.safeParse(decisionValue);
    if (!project.success || !decisionId.success) {
      return { refusal: "invalid" };
    }
    const prepared = prepareAnswer(text);
    if (prepared.kind === "refused") {
      return { refusal: prepared.reason };
    }
    if (closed) {
      return { refusal: "unavailable" };
    }
    if (device === null) {
      return { refusal: "not_signed_in" };
    }
    if (project.data !== projectId || workspaceId === null) {
      return { refusal: "not_open" };
    }
    if (list === null) {
      return { refusal: "unavailable" };
    }
    const decision = findDecision(list, decisionId.data);
    if (decision === null) {
      return { refusal: "not_found" };
    }
    if (decision.state !== "open") {
      // The server or an event closed it. That its time ended by this
      // device's clock is no reason: the server decides that.
      return { refusal: "closed" };
    }
    const activity = agents.state();
    const { refusal } = decisionAccess(
      decision,
      activity.projectId === projectId ? activity.agents : [],
      { ownMemberId: workspaces.ownMemberId(workspaceId), deviceId: device },
    );
    if (refusal !== null) {
      return { refusal };
    }
    if (answering.has(decision.id)) {
      return { refusal: "busy" };
    }
    if (!connected) {
      return { refusal: "unavailable" };
    }
    return { decision, answer: prepared.answer };
  }

  async function sendAnswer(
    decision: Decision,
    answer: string,
  ): Promise<AnswerDecisionResult> {
    const params = { projectId: decision.projectId, decisionId: decision.id };
    const body = { clientEventId: newId<EventId>(), answer };
    const { signal } = session;
    const write = await sendDecisionWrite({ account, schedule, signal }, () =>
      account.sendWorkspaceAction("answerDecision", params, body),
    );
    if (write.kind === "stopped" || signal.aborted) {
      return write.kind === "stopped" && !write.mayHaveSent
        ? refused("unavailable")
        : UNKNOWN;
    }
    /**
     * What the server holds is not known, or not what the list shows. A
     * retry that waits already loads it.
     */
    const loadAgain = () =>
      run(() => {
        if (decision.projectId === projectId && cancelRetry === null) {
          load();
        }
      });
    const { result, lost } = write;
    if (result.ok) {
      const stored = result.value.decision;
      asked.reported(stored);
      if (
        stored.id !== decision.id ||
        stored.projectId !== decision.projectId ||
        stored.answer?.body !== answer
      ) {
        log("The reply to an answer names another decision or answer.");
        loadAgain();
        return UNKNOWN;
      }
      run(() => {
        if (list !== null && stored.projectId === projectId) {
          answeredHere.set(stored.id, stored);
          setList(applyDecision(list, stored));
        }
      });
      return ANSWERED;
    }
    log(`An answer to a decision was not confirmed (${result.reason}).`);
    // `rate_limited` says that nothing was stored, and a load would be
    // refused as well.
    if (
      lost ||
      (workspaceActionMayHaveSent(result) && result.reason !== "rate_limited")
    ) {
      loadAgain();
    }
    // After a lost reply, only `conflict` says that this answer was not
    // stored: the server looks for it before it answers `conflict`.
    const outcome =
      lost && result.reason !== "conflict"
        ? "unknown"
        : ANSWER_OUTCOMES[result.reason];
    if (outcome === "unknown") {
      asked.recheck(decision.projectId);
      return UNKNOWN;
    }
    return refused(
      outcome,
      "retryAfterMs" in result ? result.retryAfterMs : null,
    );
  }

  async function answer(
    projectValue: string,
    decisionValue: string,
    text: string,
  ): Promise<AnswerDecisionResult> {
    const own = answering;
    let sending: DecisionId | null = null;
    try {
      const checked = run(() => checkAnswer(projectValue, decisionValue, text));
      if ("refusal" in checked) {
        return refused(checked.refusal);
      }
      sending = checked.decision.id;
      own.add(sending);
      return await sendAnswer(checked.decision, checked.answer);
    } catch {
      log("An answer to a decision failed.");
      return UNKNOWN;
    } finally {
      if (sending !== null) {
        own.delete(sending);
      }
    }
  }

  const removers = [
    account.onStatusChange((status) => run(() => accountChanged(status))),
    connection.onStatusChange((status) =>
      run(() => connectionChanged(status.state)),
    ),
    connection.onMessage((message) => run(() => messageReceived(message))),
    workspaces.onChange((state) => run(() => follow(state))),
  ];
  accountChanged(account.status());
  connectionChanged(connection.status().state);
  // The first state is revision 0.
  current = buildState();
  dirty = false;

  return Object.freeze({
    state: () => current,
    onChange: (listener: (state: DecisionState) => void) => {
      const entry = (state: DecisionState) => listener(state);
      listeners.add(entry);
      return () => {
        listeners.delete(entry);
      };
    },
    answer,
    runQuestions: asked.questions,
    close: () => {
      if (closed) {
        return;
      }
      closed = true;
      for (const remove of removers) {
        remove();
      }
      listeners.clear();
      session.abort();
      asked.close();
      stopRetry();
      stopEndWait();
      gate.end();
    },
  });
}
