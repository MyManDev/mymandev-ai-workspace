// The host run supervisor (#35, second part; the defaults of 2026-11-24 on
// #35, and the decision of 2026-11-19 on #55): it picks up the runs that
// this device hosts and runs them with the executor of their provider kind
// (`run-executor.ts`), sending each run's transitions as its agent through
// the model of a hosted run (`host-run.ts`).
//
// - Adoption. Only the unfinished runs of the open project whose agent this
//   signed-in device hosts (`hostDeviceId`, which only the owner's account
//   reads, #342) and that is not disabled, while the agent activity is live
//   (`gateLive`), the connection is open, and the membership of the
//   project's workspace has not ended (see "The end of a membership"). A run
//   of a closed project waits until the project is opened. The agents in
//   `reservedAgentIds` are left alone: the development agent switch of an
//   unpackaged build moves their runs, and the supervisor never sends for
//   them.
// - Order. One run of an agent at a time, the oldest `createdAt` first. An
//   agent is busy while the supervisor holds one of its runs, while an
//   executor of one of its runs has not settled (also after an abort), while
//   one of its runs waits for the next reload after a refusal, while one of
//   its queued runs waits after `beforeStart` (see below), and while the
//   activity shows one of its runs in `running` or `awaiting_input`.
// - A queued run is decided only once a reload of the runs listed it
//   (`reloadedRuns`): a run that an event created carries no provider
//   connection, so its agent waits for the reload that the creation asks
//   for. The run's provider connection and input message are taken from
//   that reload only.
// - A queued run that the reload lists without a provider connection is
//   skipped and stays queued: only the development seed creates such runs
//   (default 5 of 2026-11-24, as narrowed on the review of #348; accepted
//   by the Project Manager on 2026-11-25). For every other queued run, the
//   supervisor reads this device's provider connections
//   (`GET /provider-connections`), also with an empty executor registry. A
//   run whose provider connection is not in the list fails at once
//   (`queued -> failed`, `provider_connection_missing`); so does one whose
//   provider kind has no executor (`no_executor`), so that it does not hold
//   one of the agent's 10 unfinished places. Otherwise the start is due:
//   when the pace lets it go, `beforeStart` is asked immediately before
//   `queued -> running` is sent, every time, also after a wait behind
//   another run or a `rate_limited`; once the server acknowledged it, the
//   executor starts with the held run and an `AbortSignal`, and its outcome
//   becomes `running -> completed` or `running -> failed`.
// - `beforeStart` is the seam for the check of `provider.use` with the
//   enforcement point before `queued -> running` (decision D13 of
//   2026-11-25 on #35 and #55). The production check is
//   `createProviderUseStartCheck` (`run-start-check.ts`), which `index.ts`
//   passes in: a denial for a missing grant fails the run at once with
//   `provider_use_denied` (D13), and every other denial leaves the run
//   queued (decision of the Project Manager of 2026-11-25). The supervisor
//   itself keeps the hook injected and defaults to allowing every start, so
//   that it stays testable. Its answer is read defensively: a `wait`, an
//   answer that is not an object, a hook that throws, or a reason that is
//   not a code (`RUN_EXECUTOR_REASON_PATTERN`) or that only the server
//   gives sends nothing. The run stays queued and its agent waits until the
//   next change of the grants or the next reload of the runs, which the
//   supervisor asks for with the backoff of "Reload requests"; then the run
//   is decided and checked again, once per change or reload.
// - The check once the start is acknowledged. The grants may change while
//   `queued -> running` is on its way, and a re-check of the grants skips a
//   run that does not execute yet. So, once the server acknowledged the
//   start and before the executor starts, `beforeStart` is asked again. Any
//   answer but a start ends the run, which is already `running` on the
//   server, as a re-check would (`denialEnd` of the decision's `denial`,
//   `check_failed` without one): no grant is `cancelled` with
//   `grant_inactive`, and so on.
//   An executor also asks `RunExecution.offer`, which the enforcement
//   point's `offer` decides as it decides a check and records nothing,
//   because no action is tried: it says whether a capability is granted at
//   all, so that an adapter can decide which tools to offer a model (#36,
//   decision of 2026-12-15). Nothing is held by it, and no action may run
//   on it; the action's own `check` is what allows it.
// - Stops (#55, decision of 2026-11-19). An executor's action that it
//   checked with `RunExecution.check` stays held until it ends. On every
//   `onGrantsChanged`, each held action is checked again with the
//   enforcement point's `recheck` for the run that the supervisor holds,
//   which records denials but no shell start; at the first denial the run
//   is aborted and reported. While connected, a denial maps as follows
//   (`denialEnd`; accepted by the Project Manager on 2026-11-25, #55):
//   `no_grant` is `cancelled` with `grant_inactive`; a denial of the sign-in
//   (`signed_out`, `sign_in_invalid`, `device_unknown`, `not_this_device`)
//   is `cancelled` with `signed_out`; every other denial (`store_unusable`,
//   `clock_invalid`, `record_failed`, `check_failed`, and the malformed
//   inputs `run_invalid`, `request_invalid`, `no_scope`,
//   `request_mismatch`) is `failed` with `grant_check_unavailable`, because
//   the grant could not be checked, not shown inactive. A sign-out, or the
//   connection's close for the account (`offline`), aborts every run and
//   reports it `cancelled` with `signed_out`. `offline` also covers a
//   device key that is not ready and an API origin that is not set, so
//   those are reported `cancelled` with `signed_out` too. Another device
//   aborts every run and reports nothing, because only the host device may
//   send.
// - The end of the sign-in (#55, decision of 2026-11-19). The account's
//   `signInExpiresAt` ends the sign-in on this device, while the server
//   keeps the connection open for `SIGN_IN_GRACE_MS` more, so no change of
//   the account or the connection tells it. The supervisor keeps a timer for
//   it (in steps of at most `SIGN_IN_TIMER_STEP_MS`), set again on every
//   change of the account and cancelled at close. At the end, every run
//   that executes is aborted and reported `cancelled` with `signed_out`, a
//   start that is acknowledged afterwards is reported the same way instead
//   of starting, and no queued run is adopted until a new sign-in, or a
//   connection that brings a later end (`auth.ok`), moves the end. An end
//   that cannot be read counts as passed.
// - The end of a membership. When the account's person is removed from a
//   workspace or leaves it, the server disables the person's agents there
//   and cancels their runs, ends this device's subscription first, and sends
//   the cancelled runs only to the workspace's remaining subscribers; an
//   event of that workspace from this device would then close the whole
//   connection (`not_a_member`). The connection client records the end
//   (`membershipEnded`: `workspace.unsubscribed` with `membership_ended`, or
//   `account.removed_from_workspace`) before any listener hears the frame.
//   The supervisor then lets go of every run of that workspace, whatever its
//   stage, and reports nothing: an execution is aborted, a transition on its
//   way is abandoned (not sent again, and a late acknowledgement starts
//   nothing), and a due or owed one is dropped. It does so when its own
//   listener hears the frame, before it checks its held actions again, and
//   before every send: the workspace service, which hears the frame first,
//   selects another workspace, and the agent activity and the grant store
//   follow in the same call, before the supervisor's own listener hears it.
//   So, in every order, nothing is sent, and no denial is recorded or
//   logged. The activity of such a workspace is not live, so none of its
//   runs is adopted or stopped until its next `workspace.subscribed`. The
//   runs of other workspaces go on.
// - The server's end of a run. Once the supervisor hears that the server
//   finished a run, for example cancelled it when its agent was disabled, it
//   reports nothing of its own for the run: an execution is aborted without
//   a report, also while it waits for an answer, and a transition that is
//   due or owed is dropped. A transition of a wait that is on its way is
//   abandoned with its execution; any other transition on its way is left to
//   its answer. The supervisor hears the end from the run's
//   `agent.run.state_changed`, which the device gets for every project of
//   the selected workspace, so also when the run's project is not open, and
//   from the activity of the open project. The device gets no event of the
//   server or of another device from a workspace that is not selected, so
//   the end of a run there is heard only once its project is open again;
//   until then, a run there that waits for an answer goes on waiting, and
//   one whose answer came there is held, both at most until the end of the
//   wait (see "Questions"). The device's own report of a run's end comes
//   back as the same event while it is on its way, so it changes nothing.
// - Interrupted runs (default 6 of 2026-11-24). A lost connection aborts
//   every run, which is reported `failed` with `host_interrupted`. After
//   each reload of the runs, a run of an adopted agent in `running` or
//   `awaiting_input` that this process does not hold (a restart, a crash, a
//   connection lost mid-run, a run dropped after a refusal) is reported
//   `failed` with `host_interrupted`. There is no resume in v0.
// - Refusals. `rate_limited` is transient: the supervisor keeps the
//   transition and sends it again with a new event after a backoff
//   (`RUN_SUPERVISOR_RETRY_DELAY_MS`, doubling up to
//   `RUN_SUPERVISOR_RETRY_MAX_MS`), only when the run is then still in the
//   state that it starts from in the activity (the end of an execution, which
//   needs no activity, is checked only while its project is open, and is
//   otherwise sent from its known state); a reload meanwhile does not
//   report the run as interrupted. At `conflict` or `not_found`, the
//   supervisor drops the run and never retries it; the run and its agent
//   wait for the next reload, which brings the truth.
// - Reload requests. While the connection stays open, nothing else reloads
//   the runs, so a run that waits for a reload (a dropped run, a queued run
//   that `beforeStart` did not let start, a transient refusal, or a
//   transition owed after `no_acknowledgement` or a send that
//   went out nowhere) makes the supervisor ask the agent activity for one
//   (`requestReload`), after `RUN_SUPERVISOR_RELOAD_DELAY_MS`, doubling up
//   to `RUN_SUPERVISOR_RELOAD_MAX_MS` until a transition is acknowledged.
//   At most one request waits at a time, and any reload cancels it, so the
//   reloads stay bounded.
// - Owed transitions. A transition that could not be sent, or whose
//   acknowledgement did not come, because the connection closed or the
//   device signed out, stays in memory. After the next reload of its
//   project on the same device, it is sent with a new model, only when the
//   reloaded run is still in the state that it starts from; otherwise it is
//   dropped. Another device drops every owed transition. The owed
//   transitions of a project that is never opened again stay in memory
//   until the app quits, at most one for each of its unfinished runs.
// - Stops on this device (#35, third part). `stop(runId)` stops one run of
//   this device that is `queued` or `running`, also while it waits for an
//   answer here (see "Questions"), at its owner's request on the agent's
//   host device (the renderer's `agents:stop-run`). A running run's
//   executor is aborted at once, which ends its provider request and kills
//   its shell commands through the run's signal, and the run is reported
//   `running -> cancelled`, or `awaiting_input -> cancelled` while it
//   waits; a queued run is reported `queued -> cancelled`, and its agent is
//   busy while the stop is held, so it does not start meanwhile. Each
//   carries `stopped_on_host`. Every stop needs a signed-in device and an
//   open connection. A run that the
//   supervisor already holds is stopped without a look at the open
//   project, at whether its agent is still enabled, or at the activity: it
//   is always a run that this device took on, so a run of one project
//   stops while another is open. Any other run is stopped only when the
//   supervisor would adopt it: a queued run of the open project whose agent
//   this signed-in device hosts, that is not disabled or reserved, while
//   the activity is live. A run that is not this device's, not queued or
//   running here, not known, or whose end is already due, on its way, or
//   owed, is refused with a fixed code and nothing changes. A second stop
//   of the same run answers as the first and changes nothing. The races,
//   each with one terminal transition: the first that the supervisor sees
//   wins between a stop and the executor's own end (an outcome that comes
//   after the stop is ignored, as after every abort; a stop after the
//   outcome is refused as `ending`);
//   the server wins against a stop, because it records one transition and
//   refuses the other (a run that it finished is dropped, a stop that it
//   refuses waits for the next reload); and a stop wins against a start
//   that is on its way: once `queued -> running` is acknowledged the
//   executor never starts, and `running -> cancelled` is sent instead. A
//   stop of a queued run, or one whose start was on its way, that cannot be
//   sent because the connection closed is owed, and after the next reload it
//   is sent from the run's state then, `queued` or `running`. A stop that
//   waits (for the pace, behind a transition in flight, through a
//   `rate_limited` backoff, or owed) stays in memory only, like every owed
//   transition, until the server applies it; it does not survive the app's
//   quit or a crash (the Project Manager's decision of 2026-12-22). After
//   the restart, a queued run is still `queued` and starts, and a running
//   run is reported `failed` with `host_interrupted` after the next reload,
//   not `cancelled` with `stopped_on_host`. Another device drops a waiting
//   stop, as it drops every owed transition.
// - Questions (#42, part B; the Project Manager's decision of 2026-12-24 on
//   #42, its scope draft). An executor asks the agent's owner a question with
//   `RunExecution.ask`. It checks the text against the protocol's limits
//   before, and the supervisor passes it on. `ask` answers `ended` once the
//   run's signal aborted, `refused` with `unavailable` without `questions`
//   (`index.ts` passes the decision service's `runQuestions`), and with
//   `conflict` while another question of the run is stored or waits.
//   Otherwise the question is stored with `questions.ask`, whose answer is
//   read defensively: a rejection, or an answer that is not the contract's
//   (no `DecisionId`, or an unknown reason), is a refusal with `unavailable`.
//   A refusal changes no state, and the run goes on without a wait. With
//   `unavailable`, the question may have been stored all the same (the
//   server's replies to it were lost), but nothing waits for its answer. Only
//   a stored question, once its HTTP answer came, sends
//   `running -> awaiting_input` with `waiting_for_answer`, through the sends
//   below (the pace, the backoff of `rate_limited`, and a `conflict` or
//   `not_found` that drops the run, as for every transition; a dropped run's
//   execution is aborted without a report). The supervisor waits for
//   `questions.answerOf` with a signal that it aborts when the wait ends for
//   any reason. The answer may come before `running -> awaiting_input` is
//   acknowledged; once it is, `awaiting_input -> running` is sent, and once
//   that is acknowledged, `ask` answers with the answer and the same
//   execution goes on. An answer that is not the contract's, or a rejection
//   of `answerOf`, is ignored: `answerOf` answers once, so the run then waits
//   until the end of its wait or another end. The decision service cannot
//   give such an answer today: it builds each answer from a decision that the
//   protocol's schema read, and gives `null` only once the wait ended. The
//   wait is measured from the HTTP answer that stored the question, with the
//   supervisor's timer (in steps of at most `SIGN_IN_TIMER_STEP_MS`, cleared
//   when the wait ends): once `DECISION_LIFETIME_MS` and
//   `RUN_SUPERVISOR_ANSWER_MARGIN_MS` passed without an answer, the run is
//   aborted and reported `failed` with `no_answer`. The device never compares
//   the question's `expiresAt` with its own clock, which may be ahead of the
//   server's: `expiresAt` decides nothing here (how the wait is measured: the
//   review of 2026-12-24). Every other end of a waiting run is that of a
//   running run, from `awaiting_input`: the owner's stop is `cancelled` with
//   `stopped_on_host`; a sign-out, `offline`, and the end of the sign-in are
//   `cancelled` with `signed_out`; a lost connection is `failed` with
//   `host_interrupted`; and the server's end of the run, another device, and
//   the end of a membership abort it and report nothing. Each answers the
//   `ask` with `ended`. An end while a transition of the wait is due goes
//   instead of it, from the state that it starts from, and after the same
//   backoff when a `rate_limited` holds it, as the stop of a due start does;
//   an end while one is on its way goes once that transition's answer gives
//   the run's state; and an end that is owed goes from the run's state after
//   the next reload, `running` or `awaiting_input`. An executor that settles
//   while its question waits ends the wait, and its `completed` counts as
//   `failed` with `executor_failed`. The waiting run stays held: its agent is
//   busy, a reload never reports it as interrupted, and a change of the
//   grants checks its held actions as always (an executor holds none while it
//   waits), so the wait goes on. `awaiting_input -> running` is held while
//   the grant store cannot check the run's grants (`grantsCheckable`): until
//   the store is usable and holds the records of the run's workspace, which
//   it does only while that workspace is selected. The execution checks its
//   grants again before it goes on, and a check meanwhile would deny
//   (`store_unusable`, or `no_grant` in another workspace's records), so the
//   executor would fail the run, or leave its repository out, although
//   nothing was revoked. The answer can come meanwhile: after the owner
//   selected another workspace and back, the store is unusable until
//   `GET /grant-records` answers, and the answer can also come while another
//   workspace is selected (the reply to the owner's answer can come after
//   the switch, and the decision service reads the decisions of a waiting
//   run's project after every `workspace.subscribed`). While it is held,
//   nothing else is sent for the run, which stays `awaiting_input`, the
//   `ask` does not answer, the transitions of other runs go on, and every
//   other end of the run goes as for a waiting run; the store's change
//   signal, which also comes when the store becomes usable, sends it. The
//   hold ends with the time of the wait (the Project Manager's decision of
//   2026-12-28): the answer does not stop the timer, and a return that is
//   held at that time or later is given up. The run is then aborted and
//   reported `failed` with `grant_check_unavailable`. No wait survives a
//   restart, after which the run is reported interrupted.
// - Runs at work (#606). `runsAtWork(workspaceId)` gives the IDs of the
//   runs of a workspace that a switch to another one ends, because the grant
//   store holds the grants of the selected workspace only: a run that
//   executes, whose next check, or the re-check of an action that it holds,
//   then denies, and a run whose start is on its way, which `beforeStart`
//   denies once it is acknowledged. A run whose question is stored does not
//   count until its return to `running` is on its way, also when its answer
//   came: it holds no action, and until then the return is held while
//   another workspace is selected (see "Questions"), so it survives the
//   switch. One whose question is still being stored counts, because a
//   refused question lets it go on. A queued run, which stays queued, and a
//   run that already ended here and is only reported do not count either.
//   The supervisor does not see that an executor only posts its answer and
//   checks nothing more, so that short last step counts too, although a
//   switch does not end it. `index.ts` hands `runsAtWork` to the workspace
//   IPC, which asks the person before a switch and compares the IDs with
//   those that its question named, and to the creation IPC, which then does
//   not select a new workspace. The IDs stay in the main process.
// - Sends. One transition in flight at a time, at most one send every
//   `RUN_SUPERVISOR_SEND_INTERVAL_MS`, resends included. The host run model
//   checks every transition against `RUN_TRANSITIONS` and every reason
//   against `runReasonAllowed` and the protocol's limits before it sends.
//
// The host reasons are codes of this desktop, sent as plain `reason` text
// (`HOST_RUN_REASONS`), not a protocol list. The logs are fixed text with a
// code at most, never an ID.
import {
  DECISION_LIFETIME_MS,
  DecisionAnswerSchema,
  DecisionIdSchema,
  isTerminalRunState,
  newId,
  RUN_CANCEL_REASONS,
  type AgentId,
  type AgentListItem,
  type AgentRunListItem,
  type DecisionId,
  type DeviceId,
  type EventId,
  type ProjectId,
  type ProviderConnection,
  type RunId,
  type RunState,
  type WorkspaceId,
} from "@mymandev/protocol";
import type {
  AccountStatus,
  RunStopRefusal,
  RunStopResult,
} from "../../shared/ipc-contract.ts";
import type { AccountService } from "../account.ts";
import type { ConnectionClient } from "../connection/client.ts";
import {
  ENFORCEMENT_DENIAL_REASONS,
  type EnforcementDenialReason,
  type HeldRun,
  type PermissionEnforcement,
} from "../permissions/enforcement.ts";
import type { GrantStoreService } from "../permissions/grant-store.ts";
import type { ScheduleTimer } from "../runtime.ts";
import { workspaceRetryDelayMs } from "../workspace/service.ts";
import {
  createHostRun,
  HOST_RUN_ACK_TIMEOUT_MS,
  type HostRun,
  type HostRunState,
} from "./host-run.ts";
import {
  RUN_EXECUTOR_REASON_PATTERN,
  type RunActionCheck,
  type RunActionOffer,
  type RunAskedQuestion,
  type RunExecution,
  type RunExecutionOutcome,
  type RunExecutor,
  type RunExecutorRegistry,
  type RunQuestionOutcome,
} from "./run-executor.ts";
import type {
  RunAnswer,
  RunQuestion,
  RunQuestionRefusal,
  RunQuestions,
} from "./run-questions.ts";
import type { AgentActivityService, AgentActivityState } from "./service.ts";

/**
 * The reasons that this device gives with a run's `failed` or `cancelled`,
 * and with `running -> awaiting_input`: codes of the desktop, sent as plain
 * `reason` text. None of them is a code of `RUN_CANCEL_REASONS`, which only
 * the server gives, and an executor's `failed` never gives one
 * (`executorReasonAllowed`).
 */
export const HOST_RUN_REASONS = Object.freeze({
  /** No executor for the provider kind of the run's connection. */
  noExecutor: "no_executor",
  /** The run has no provider connection, or it is not one of this device. */
  providerConnectionMissing: "provider_connection_missing",
  /** A restart, a crash, or a lost connection interrupted the run. */
  hostInterrupted: "host_interrupted",
  /** A grant that the run relies on is no longer active (#55). */
  grantInactive: "grant_inactive",
  /** The device signed out, or its sign-in is no longer valid (#55). */
  signedOut: "signed_out",
  /**
   * A grant could not be checked: the grant store was not usable, the clock
   * or the check failed, or an input was malformed (#55, accepted on
   * 2026-11-25). Also for an answered run whose grants the store could not
   * check until the end of its wait (the Project Manager's decision of
   * 2026-12-28; see "Questions").
   */
  grantCheckUnavailable: "grant_check_unavailable",
  /**
   * The check of `provider.use` before `queued -> running` found no active
   * grant for the run's provider connection (decision D13 of 2026-11-25 on
   * #35 and #55).
   */
  providerUseDenied: "provider_use_denied",
  /**
   * The agent's owner stopped the run on this device, its host device (#35,
   * third part): `queued -> cancelled`, `running -> cancelled` once the
   * executor's signal aborted, or `awaiting_input -> cancelled` while the run
   * waits for its owner's answer (#42).
   */
  stoppedOnHost: "stopped_on_host",
  /**
   * The run waits for its owner's answer to its question (#42; the Project
   * Manager's decision of 2026-12-24 on #42, its scope draft): the reason of
   * `running -> awaiting_input`, which tells this wait from another reason
   * to wait (ADR 0007).
   */
  waitingForAnswer: "waiting_for_answer",
  /**
   * No answer to the run's question came in time (#42): within
   * `DECISION_LIFETIME_MS` and `RUN_SUPERVISOR_ANSWER_MARGIN_MS` from the
   * HTTP answer that stored it, by the supervisor's timer:
   * `awaiting_input -> failed`.
   */
  noAnswer: "no_answer",
  /** The executor failed without a reason code that may be shown. */
  executorFailed: "executor_failed",
} as const);
export type HostRunReason =
  (typeof HOST_RUN_REASONS)[keyof typeof HOST_RUN_REASONS];

/**
 * The shortest time between two sends, resends included: at most 20 sends
 * in any 10 seconds, against the account's 30 transitions (decision of
 * 2026-11-05).
 */
export const RUN_SUPERVISOR_SEND_INTERVAL_MS = 500;

/**
 * How long a transition that the server refused with `rate_limited` waits
 * before it is sent again, the first time; it doubles with every further
 * `rate_limited` until an acknowledgement, up to
 * `RUN_SUPERVISOR_RETRY_MAX_MS`.
 */
export const RUN_SUPERVISOR_RETRY_DELAY_MS = 10_000;
export const RUN_SUPERVISOR_RETRY_MAX_MS = 60_000;

/**
 * How long the supervisor waits before it asks the agent activity for a
 * reload, the first time; it doubles with every request until a transition
 * is acknowledged, up to `RUN_SUPERVISOR_RELOAD_MAX_MS`.
 */
export const RUN_SUPERVISOR_RELOAD_DELAY_MS = 30_000;
export const RUN_SUPERVISOR_RELOAD_MAX_MS = 300_000;

/**
 * What `beforeStart` decides for a run that may start: start it, end it
 * with `failed` or `cancelled` and a reason instead, or leave it queued
 * (`wait`) to be checked again after the next change of the grants or the
 * next reload of the runs. A decision that does not start may name the
 * enforcement point's `denial`: when the hook is asked again once the
 * server acknowledged the start, that denial ends the running run as
 * `denialEnd` says.
 */
export type RunStartDecision =
  | { readonly start: true }
  | {
      readonly start: false;
      readonly state: "failed" | "cancelled";
      readonly reason: string;
      readonly denial?: EnforcementDenialReason;
    }
  | { readonly start: "wait"; readonly denial?: EnforcementDenialReason };

/**
 * The longest wait of the timers for the end of the sign-in and for the end
 * of a run's wait for an answer (see "Questions"); a longer wait is made of
 * steps, each of which reads the account, or the monotonic clock, again. It
 * stays far below the 2^31 - 1 ms that a timer can wait.
 */
export const SIGN_IN_TIMER_STEP_MS = 24 * 60 * 60_000;

/**
 * The margin of a run's wait for its owner's answer (#42; see
 * "Questions"). The run is reported `failed` with `no_answer` only once
 * `DECISION_LIFETIME_MS` and this margin passed since the HTTP answer that
 * stored its question, by the supervisor's monotonic timer, so that the
 * server's `expiresAt` passed before. The device never compares
 * `expiresAt` with its own clock: one a few seconds ahead would end the
 * run before the server's `expiresAt`, so that its decision would show
 * `ended` instead of `expired` for good, and one a day ahead would fail
 * the run at once (the review of 2026-12-24).
 */
export const RUN_SUPERVISOR_ANSWER_MARGIN_MS = 60_000;

/**
 * How long an aborted executor may take to settle before the supervisor logs
 * it, once. Its agent stays busy until it settles: an adapter must settle
 * promptly after an abort (`RunExecutor`).
 */
export const RUN_SUPERVISOR_ABORT_WATCHDOG_MS = 30_000;

/** The default of `beforeStart`: every start is allowed. */
export const ALLOW_RUN_START: RunStartDecision = Object.freeze({
  start: true,
});

/** What the supervisor read from an answer of `beforeStart`. */
type StartAnswer =
  | { readonly kind: "start" }
  | {
      readonly kind: "end";
      readonly transition: Transition;
      readonly denial: EnforcementDenialReason | null;
    }
  | { readonly kind: "wait"; readonly denial: EnforcementDenialReason | null };

const WAIT_WITHOUT_DENIAL: StartAnswer = Object.freeze({
  kind: "wait",
  denial: null,
});

/** The part of the account service that the supervisor uses. */
export type RunSupervisorAccount = Pick<
  AccountService,
  "status" | "onStatusChange" | "readWorkspaceData"
>;
/** The part of the connection client that the supervisor uses. */
export type RunSupervisorConnection = Pick<
  ConnectionClient,
  "sendAs" | "onMessage" | "status" | "onStatusChange" | "membershipEnded"
>;
/** The part of the agent activity service that the supervisor uses. */
export type RunSupervisorAgents = Pick<
  AgentActivityService,
  | "state"
  | "onChange"
  | "gateLive"
  | "runsReloaded"
  | "reloadedRuns"
  | "requestReload"
>;
/**
 * The part of the grant store that the supervisor uses: its change signal,
 * and `read` and `workspaceId`, to tell whether it can check the grants of
 * a run whose answer came (see "Questions").
 */
export type RunSupervisorGrants = Pick<
  GrantStoreService,
  "onGrantsChanged" | "read" | "workspaceId"
>;

export interface RunSupervisorOptions {
  readonly account: RunSupervisorAccount;
  readonly connection: RunSupervisorConnection;
  readonly agents: RunSupervisorAgents;
  readonly grants: RunSupervisorGrants;
  readonly executors: RunExecutorRegistry;
  /**
   * The enforcement point: `check` for `RunExecution.check`, `offer` for
   * `RunExecution.offer`, which decides without holding or recording
   * anything, and `recheck` for the checks of held actions after a change
   * of the grants. Without one, every check and every offering of an
   * executor denies.
   */
  readonly enforcement?: Pick<
    PermissionEnforcement,
    "check" | "recheck" | "offer"
  >;
  /**
   * Where a run's question to its agent's owner is stored and where its
   * answer comes from (`RunExecution.ask`, #42; see "Questions"). Without
   * one, every question is refused with `unavailable`. `index.ts` passes
   * the decision service's `runQuestions` (`decisions/service.ts`).
   */
  readonly questions?: RunQuestions;
  /**
   * Asked immediately before each send of `queued -> running`, for a run
   * that has an executor and a provider connection of this device. In
   * production it is the check of `provider.use` (D13 of 2026-11-25 on #35
   * and #55; `createProviderUseStartCheck`); it defaults to
   * `ALLOW_RUN_START`. A `wait`, a hook that throws, or an answer outside
   * `RunStartDecision` (not an object, or a reason that is not a code of
   * `RUN_EXECUTOR_REASON_PATTERN`, or one that only the server gives) sends
   * nothing: the run stays queued and is checked again after the next
   * change of the grants or the next reload. A host reason such as
   * `grant_inactive` may be given. The hook is asked a second time once the
   * server acknowledged `queued -> running`, before the executor starts:
   * any answer but a start then ends the running run as `denialEnd` says
   * for its `denial` (`check_failed` without one).
   */
  readonly beforeStart?: (run: HeldRun) => RunStartDecision;
  /** Agents whose runs another sender moves; the supervisor leaves them alone. */
  readonly reservedAgentIds?: readonly AgentId[];
  /** Defaults to `HOST_RUN_ACK_TIMEOUT_MS`. */
  readonly ackTimeoutMs?: number;
  /** Defaults to `setTimeout`. */
  readonly scheduleTimer?: ScheduleTimer;
  /** A monotonic clock in milliseconds; defaults to `performance.now`. */
  readonly now?: () => number;
  /** The wall clock in milliseconds, for `occurredAt`; defaults to `Date.now`. */
  readonly wallClock?: () => number;
  /** Defaults to a new UUIDv7. */
  readonly newEventId?: () => EventId;
  /**
   * Receives fixed messages with a code at most, never an ID. An error that
   * it throws is ignored.
   */
  readonly log?: (message: string) => void;
}

export interface RunSupervisor {
  /**
   * Stops one run of this device that is `queued` or `running`, also while
   * it waits for an answer here, by its ID (#35, third part); see "Stops on
   * this device" and "Questions". `ok` when the stop is taken, also for a
   * second stop of the same run, which changes nothing; otherwise a fixed
   * refusal, and nothing changes. The run shows as `cancelled` once the
   * server acknowledged it. Never throws.
   */
  readonly stop: (runId: string) => RunStopResult;
  /**
   * The runs of `workspaceId` that are at work on this device, so that
   * selecting another workspace ends them; see "Runs at work". It changes
   * nothing. An agent has at most one such run at a time, so their number is
   * also that of the agents at work. The IDs are for the main process only.
   */
  readonly runsAtWork: (workspaceId: WorkspaceId) => readonly RunId[];
  /**
   * Stops listening, cancels the timers, and aborts every execution without
   * a report: after the next start, the runs are reported as interrupted.
   */
  readonly close: () => void;
}

interface Transition {
  readonly from: RunState;
  readonly to: RunState;
  readonly reason?: string;
  /**
   * The other state that the run may be in instead of `from`: on an end
   * that came while a transition of the run's wait for an answer was on its
   * way, so that the run's state is not known (see "Questions"). It goes
   * from the run's state then.
   */
  readonly alsoFrom?: RunState;
}

/** What a start needs once `queued -> running` is acknowledged. */
interface StartPlan {
  readonly held: HeldRun;
  readonly executor: RunExecutor;
  readonly providerKind: ProviderConnection["kind"];
  readonly inputMessageId: NonNullable<
    AgentRunListItem["inputMessageId"]
  > | null;
}

/** A queued run that may be decided, with the reload that listed it. */
interface Candidate {
  readonly run: AgentRunListItem;
  /** The run as the last reload of the runs listed it. */
  readonly listed: AgentRunListItem;
}

/** An action that an executor checked and that has not ended. */
interface Lease {
  readonly request: unknown;
  /** How many allowed checks of this request have not ended. */
  open: number;
}

interface Execution {
  readonly runId: RunId;
  readonly agentId: AgentId;
  readonly held: HeldRun;
  readonly controller: AbortController;
  /**
   * The held actions by their canonical request (`leaseKey`): the same
   * request checked many times is held once, so an executor that never
   * calls `end()` cannot grow it beyond the run's few requests.
   */
  readonly leases: Map<string, Lease>;
  aborted: boolean;
  /** Cancels the watchdog of an abort; see `RUN_SUPERVISOR_ABORT_WATCHDOG_MS`. */
  cancelWatchdog: (() => void) | null;
  /** Its question, from `ask` until the `ask` answers; see "Questions". */
  wait: Wait | null;
  /**
   * The run's end that came with the abort while a transition of its wait
   * was on its way: it goes from the state that the transition's answer
   * gives.
   */
  end: Transition | null;
}

/** A question of an execution, from `RunExecution.ask` until it answers. */
interface Wait {
  /** Answers the `ask`. */
  readonly settle: (outcome: RunQuestionOutcome) => void;
  /** The signal of `answerOf`, aborted when the wait ends for any reason. */
  readonly controller: AbortController;
  /**
   * `storing` while `RunQuestions.ask` stores the question, `entering` while
   * `running -> awaiting_input` is due or on its way, `waiting` once it was
   * acknowledged, and `resuming` while `awaiting_input -> running` is due or
   * on its way.
   */
  phase: "storing" | "entering" | "waiting" | "resuming";
  /**
   * The monotonic time at which the wait ends without an answer, once the
   * question is stored: `DECISION_LIFETIME_MS` and
   * `RUN_SUPERVISOR_ANSWER_MARGIN_MS` after the HTTP answer that stored it.
   * From then on, an answered run whose return is held ends as well.
   */
  endsAt: number | null;
  /** The answer, once `answerOf` gave one. */
  answer: RunAnswer | null;
  /** Cancels the timer of `endsAt`. */
  cancelTimer: (() => void) | null;
}

/**
 * Why a transition is due: `start` and `refuse` for a queued run, `orphan`
 * for an interrupted one, `owed` for a transition held over a reload,
 * `finish` for the end of an execution or of an abort, `stop` for a stop on
 * this device of a run that does not execute here, and `wait` and `resume`
 * for `running -> awaiting_input` and `awaiting_input -> running` of a run
 * that waits for an answer, whose execution goes on.
 */
type Purpose =
  | "start"
  | "refuse"
  | "orphan"
  | "owed"
  | "finish"
  | "stop"
  | "wait"
  | "resume";

type Stage =
  | {
      readonly kind: "due";
      readonly transition: Transition;
      readonly purpose: Purpose;
      readonly start: StartPlan | null;
      /** The monotonic time before which it is not sent, after `rate_limited`. */
      readonly notBefore?: number;
      /** For `wait` and `resume`: the execution that waits. */
      readonly execution?: Execution;
    }
  | {
      readonly kind: "sending";
      readonly transition: Transition;
      readonly purpose: Purpose;
      readonly model: HostRun;
      readonly start: StartPlan | null;
      /** For `wait` and `resume`: the execution that waits. */
      readonly execution?: Execution;
    }
  | { readonly kind: "executing"; readonly execution: Execution }
  | { readonly kind: "owed"; readonly transition: Transition };

interface Entry {
  readonly runId: RunId;
  readonly agentId: AgentId;
  readonly workspaceId: WorkspaceId;
  readonly projectId: ProjectId;
  /** The device that adopted the run; only it sends for the run. */
  readonly deviceId: DeviceId;
  /**
   * Whether the run was stopped on this device (`stop`): its next
   * transition is its stop, and a second stop changes nothing.
   */
  stopRequested: boolean;
  stage: Stage;
}

/** Why every run is interrupted at once. */
type Interruption = "signed_out" | "connection_lost" | "device_changed";

/** The live activity of the open project, when every guard holds. */
interface Live {
  readonly device: DeviceId;
  readonly state: AgentActivityState;
  readonly workspaceId: WorkspaceId;
  readonly projectId: ProjectId;
}

/** The denials of the enforcement point that concern the sign-in. */
const SIGN_IN_DENIALS: ReadonlySet<EnforcementDenialReason> = new Set([
  "signed_out",
  "sign_in_invalid",
  "device_unknown",
  "not_this_device",
]);

const CHECK_FAILED: RunActionCheck = Object.freeze({
  allowed: false,
  reason: "check_failed",
});

/** The same denial for an offering, which holds nothing. */
const OFFER_FAILED: RunActionOffer = Object.freeze({
  allowed: false,
  reason: "check_failed",
});

/**
 * The end of the signed-in device's sign-in in wall-clock milliseconds, or
 * null without a signed-in device. An end that cannot be read is 0, so it
 * counts as passed.
 */
function signInEndOf(status: AccountStatus): number | null {
  if (signedInDevice(status) === null || status.account.kind !== "signed_in") {
    return null;
  }
  const end = Date.parse(status.account.signInExpiresAt);
  return Number.isFinite(end) ? end : 0;
}

/** The signed-in device, or null, under the same condition as the services. */
function signedInDevice(status: AccountStatus): DeviceId | null {
  if (
    status.apiOrigin === "set" &&
    status.device === "signed_in" &&
    status.deviceKey === "ready" &&
    status.account.kind === "signed_in"
  ) {
    return status.account.deviceId as DeviceId;
  }
  return null;
}

function scheduleWithSetTimeout(
  callback: () => void,
  delayMs: number,
): () => void {
  const handle = setTimeout(callback, delayMs);
  return () => clearTimeout(handle);
}

/** Older first: the creation time, then the ID, which is a UUIDv7. */
function olderFirst(a: AgentRunListItem, b: AgentRunListItem): number {
  const at = Date.parse(a.createdAt) - Date.parse(b.createdAt);
  if (at !== 0) {
    return at;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * The canonical form of an allowed request, built from the run by the
 * enforcement point: its capability, its agent, and its scope.
 */
function leaseKey(request: unknown): string {
  const value = request as {
    capability?: unknown;
    agentId?: unknown;
    repositoryId?: unknown;
    providerConnectionId?: unknown;
  };
  return JSON.stringify([
    value.capability ?? null,
    value.agentId ?? null,
    value.repositoryId ?? null,
    value.providerConnectionId ?? null,
  ]);
}

/** The reasons that only the server gives. */
const SERVER_REASONS: readonly string[] = RUN_CANCEL_REASONS;

/** The reasons that only the supervisor gives. */
const HOST_REASONS: readonly string[] = Object.values(HOST_RUN_REASONS);

/**
 * Whether `reason` may end a run as `beforeStart` gives it: a code of
 * `RUN_EXECUTOR_REASON_PATTERN` that only the server does not give. A host
 * reason is allowed, so that a check before the start can report, for
 * example, `grant_inactive`.
 */
function startReasonAllowed(reason: unknown): reason is string {
  return (
    typeof reason === "string" &&
    RUN_EXECUTOR_REASON_PATTERN.test(reason) &&
    !SERVER_REASONS.includes(reason)
  );
}

/**
 * Whether `reason` may end a run as an executor's `failed` gives it: as
 * `startReasonAllowed`, and none of the host's own reasons, which only the
 * supervisor gives.
 */
function executorReasonAllowed(reason: unknown): reason is string {
  return startReasonAllowed(reason) && !HOST_REASONS.includes(reason);
}

/** The terminal transition of an executor's outcome. */
function finishOf(outcome: unknown): Transition {
  if (typeof outcome === "object" && outcome !== null) {
    const value = outcome as { outcome?: unknown; reason?: unknown };
    if (value.outcome === "completed") {
      return { from: "running", to: "completed" };
    }
    const reason = value.reason;
    if (value.outcome === "failed" && executorReasonAllowed(reason)) {
      return { from: "running", to: "failed", reason };
    }
  }
  return {
    from: "running",
    to: "failed",
    reason: HOST_RUN_REASONS.executorFailed,
  };
}

/** How a denial of the enforcement point ends a run. */
export interface DenialEnd {
  readonly state: "failed" | "cancelled";
  readonly reason: HostRunReason;
}

/**
 * How a denial of the enforcement point ends a run, the one mapping of the
 * supervisor (#55, accepted by the Project Manager on 2026-11-25): `no_grant`
 * is `cancelled` with `grant_inactive`; a denial of the sign-in is
 * `cancelled` with `signed_out`; every other denial, and a reason that is
 * not one of `ENFORCEMENT_DENIAL_REASONS`, is `failed` with
 * `grant_check_unavailable`, because the grant could not be checked. It
 * maps the denials of running runs only: before a start, `no_grant` fails
 * the run with `provider_use_denied` and every other denial leaves it
 * queued (`run-start-check.ts`); once a start is acknowledged, the second
 * check before the executor starts uses it.
 */
export function denialEnd(reason: EnforcementDenialReason): DenialEnd {
  if (reason === "no_grant") {
    return { state: "cancelled", reason: HOST_RUN_REASONS.grantInactive };
  }
  if (SIGN_IN_DENIALS.has(reason)) {
    return { state: "cancelled", reason: HOST_RUN_REASONS.signedOut };
  }
  return { state: "failed", reason: HOST_RUN_REASONS.grantCheckUnavailable };
}

/** How a denial of a held action while connected ends its run; see "Stops". */
function stopOfDenial(reason: EnforcementDenialReason): Transition {
  const end = denialEnd(reason);
  return { from: "running", to: end.state, reason: end.reason };
}

/** The stop on this device of a run in `from`; see "Stops on this device". */
function stopTransition(from: "queued" | "running"): Transition {
  return { from, to: "cancelled", reason: HOST_RUN_REASONS.stoppedOnHost };
}

const STOP_TAKEN: RunStopResult = Object.freeze({ outcome: "ok" });

function stopRefused(reason: RunStopRefusal): RunStopResult {
  return Object.freeze({ outcome: "refused", reason });
}

/** The transition that reports a run that an interruption stopped. */
function interruptedTransition(
  cause: Exclude<Interruption, "device_changed">,
): Transition {
  return cause === "signed_out"
    ? { from: "running", to: "cancelled", reason: HOST_RUN_REASONS.signedOut }
    : {
        from: "running",
        to: "failed",
        reason: HOST_RUN_REASONS.hostInterrupted,
      };
}

/** `transition` from `from`, without another state to go from. */
function rebased(transition: Transition, from: RunState): Transition {
  return transition.reason === undefined
    ? { from, to: transition.to }
    : { from, to: transition.to, reason: transition.reason };
}

/**
 * The run's end `end` while `sent`, a transition of its wait for an answer,
 * was on its way: from the state that `sent` starts from, or from the one
 * that it goes to.
 */
function eitherState(end: Transition, sent: Transition): Transition {
  return { ...rebased(end, sent.from), alsoFrom: sent.to };
}

/** The state that `transition` goes from when the run is in `state`, if any. */
function fromOf(transition: Transition, state: RunState): RunState | null {
  return state === transition.from || state === transition.alsoFrom
    ? state
    : null;
}

/**
 * The execution of `entry` that was not aborted: one that executes, also
 * while it waits for an answer and a transition of its wait is due or on
 * its way.
 */
function liveExecutionOf(entry: Entry): Execution | null {
  const stage = entry.stage;
  const execution = stage.kind === "owed" ? undefined : stage.execution;
  return execution === undefined || execution.aborted ? null : execution;
}

/**
 * Whether `entry` is at work, so that selecting another workspace ends it;
 * see "Runs at work".
 */
function atWork(entry: Entry): boolean {
  const { stage } = entry;
  const execution = liveExecutionOf(entry);
  if (execution !== null) {
    const { wait } = execution;
    return (
      wait === null ||
      wait.phase === "storing" ||
      // Until its return to `running` is sent, a switch holds it.
      (stage.kind === "sending" && stage.purpose === "resume")
    );
  }
  // A start that was stopped on this device ends without the switch.
  return (
    stage.kind === "sending" && stage.start !== null && !entry.stopRequested
  );
}

/** The run's state, as the supervisor knows it, while `execution` executes. */
function executingState(execution: Execution): RunState {
  return execution.wait?.phase === "waiting" ? "awaiting_input" : "running";
}

/** `running -> awaiting_input` of `execution`, whose question was stored. */
function waitStage(execution: Execution): Stage {
  return {
    kind: "due",
    transition: {
      from: "running",
      to: "awaiting_input",
      reason: HOST_RUN_REASONS.waitingForAnswer,
    },
    purpose: "wait",
    start: null,
    execution,
  };
}

/** `awaiting_input -> running` of `execution`, whose answer came. */
function resumeStage(execution: Execution): Stage {
  return {
    kind: "due",
    transition: { from: "awaiting_input", to: "running" },
    purpose: "resume",
    start: null,
    execution,
  };
}

const QUESTION_ENDED: RunQuestionOutcome = Object.freeze({ outcome: "ended" });

function questionRefused(reason: RunQuestionRefusal): RunQuestionOutcome {
  return Object.freeze({ outcome: "refused", reason });
}

const QUESTION_UNAVAILABLE = questionRefused("unavailable");

function questionAnswered(answer: RunAnswer): RunQuestionOutcome {
  return Object.freeze({
    outcome: "answered",
    body: answer.body,
    answeredAt: answer.answeredAt,
  });
}

/**
 * Ends the wait of `execution` for an answer, if it has one: cancels its
 * timer, aborts the signal of its `answerOf`, and answers its `ask` with
 * `outcome`.
 */
function endWait(execution: Execution, outcome: RunQuestionOutcome): void {
  const wait = execution.wait;
  if (wait === null) {
    return;
  }
  execution.wait = null;
  wait.cancelTimer?.();
  wait.cancelTimer = null;
  try {
    wait.controller.abort();
  } catch {
    // A listener of the signal that throws changes nothing.
  }
  wait.settle(outcome);
}

/** Every `RunQuestionRefusal`, to read an answer of `RunQuestions.ask`. */
const QUESTION_REFUSALS: Readonly<Record<RunQuestionRefusal, true>> =
  Object.freeze({
    decision_limit: true,
    conflict: true,
    forbidden: true,
    not_found: true,
    unavailable: true,
  });

/** What the supervisor read from an answer of `RunQuestions.ask`. */
type QuestionStore =
  | { readonly outcome: "stored"; readonly decisionId: DecisionId }
  | { readonly outcome: "refused"; readonly reason: RunQuestionRefusal };

const STORE_UNAVAILABLE: QuestionStore = Object.freeze({
  outcome: "refused",
  reason: "unavailable",
});

/**
 * Reads an answer of `RunQuestions.ask` defensively: a stored decision with
 * a `DecisionId`, or a refusal with a reason of `RunQuestionRefusal`.
 * Anything else, a rejection (`null`) included, is a refusal with
 * `unavailable`. The `expiresAt` of a stored decision is not read: it
 * decides nothing here, so one that is not a time refuses nothing (see
 * "Questions").
 */
function storedOf(value: unknown): QuestionStore {
  try {
    if (typeof value !== "object" || value === null) {
      return STORE_UNAVAILABLE;
    }
    const answer = value as {
      outcome?: unknown;
      decisionId?: unknown;
      reason?: unknown;
    };
    if (answer.outcome === "stored") {
      const decisionId = DecisionIdSchema.safeParse(answer.decisionId);
      return decisionId.success
        ? Object.freeze({ outcome: "stored", decisionId: decisionId.data })
        : STORE_UNAVAILABLE;
    }
    const reason = answer.reason;
    if (
      answer.outcome === "refused" &&
      typeof reason === "string" &&
      Object.hasOwn(QUESTION_REFUSALS, reason)
    ) {
      return Object.freeze({
        outcome: "refused",
        reason: reason as RunQuestionRefusal,
      });
    }
  } catch {
    // A value that throws when it is read is no answer.
  }
  return STORE_UNAVAILABLE;
}

/** The contract's `RunAnswer`, as the protocol has the answer of a decision. */
const RunAnswerSchema = DecisionAnswerSchema.pick({
  body: true,
  answeredAt: true,
});

/**
 * Reads an answer of `RunQuestions.answerOf` defensively: the contract's
 * `RunAnswer`, whose body and time have the protocol's form, or null.
 */
function answerFrom(value: unknown): RunAnswer | null {
  try {
    const parsed = RunAnswerSchema.safeParse(value);
    return parsed.success
      ? Object.freeze({
          body: parsed.data.body,
          answeredAt: parsed.data.answeredAt,
        })
      : null;
  } catch {
    return null;
  }
}

/** A promise of what `call` gives, whose throw is a rejection. */
function attempt<T>(call: () => T | PromiseLike<T>): Promise<T> {
  try {
    return Promise.resolve(call());
  } catch (error: unknown) {
    return Promise.reject(error);
  }
}

export function createRunSupervisor(
  options: RunSupervisorOptions,
): RunSupervisor {
  const { account, connection, agents, grants, executors } = options;
  const enforcement = options.enforcement ?? null;
  const beforeStart = options.beforeStart ?? (() => ALLOW_RUN_START);
  const questions = options.questions ?? null;
  const reserved: ReadonlySet<AgentId> = new Set(
    options.reservedAgentIds ?? [],
  );
  const ackTimeoutMs = options.ackTimeoutMs ?? HOST_RUN_ACK_TIMEOUT_MS;
  const schedule = options.scheduleTimer ?? scheduleWithSetTimeout;
  const now = options.now ?? (() => performance.now());
  const wallClock = options.wallClock ?? (() => Date.now());
  const newEventId = options.newEventId ?? (() => newId<EventId>());

  function log(message: string): void {
    try {
      options.log?.(message);
    } catch {
      // A failing log changes nothing.
    }
  }

  let closed = false;
  let device: DeviceId | null = signedInDevice(account.status());
  let connected = connection.status().state === "connected";
  /** The runs that the supervisor holds, in the order they were adopted. */
  const entries = new Map<RunId, Entry>();
  /** Executions whose executor has not settled, aborted ones included. */
  const executions = new Set<Execution>();
  /** Runs dropped after a refusal, with their agent, until the next reload. */
  const dropped = new Map<RunId, AgentId>();
  /**
   * Queued runs that `beforeStart` did not let start, with their agent,
   * until the next change of the grants or the next reload.
   */
  const startWaits = new Map<RunId, AgentId>();
  /** The entry whose transition is in flight. */
  let inFlight: Entry | null = null;
  /** The monotonic time of the last send, or null before the first. */
  let lastSend: number | null = null;
  let cancelPace: (() => void) | null = null;
  /** The value of `runsReloaded` that the last scan saw. */
  let scannedReload: number | null = null;
  /**
   * The unfinished runs of the last reload of the runs that the supervisor
   * saw, by ID: a queued run is decided only once it is here.
   */
  let listedRuns = new Map<RunId, AgentRunListItem>();
  /** Changes with every change of the device, so that a read for an earlier one is dropped. */
  let epoch = 0;
  let providerReadInFlight = false;
  let cancelProviderRetry: (() => void) | null = null;
  let providerAttempt = 0;
  /** How many `rate_limited` refusals came since the last acknowledgement. */
  let retryAttempt = 0;
  let cancelWake: (() => void) | null = null;
  /** When the wake-up of `cancelWake` comes, on the monotonic clock. */
  let wakeAt: number | null = null;
  /** How many reloads the supervisor asked for since the last acknowledgement. */
  let reloadAttempt = 0;
  let cancelReloadRequest: (() => void) | null = null;

  // The guards.

  function liveActivity(): Live | null {
    if (closed || device === null || !connected) {
      return null;
    }
    const state = agents.state();
    if (
      state.status !== "ready" ||
      state.workspaceId === null ||
      state.projectId === null ||
      !agents.gateLive() ||
      connection.membershipEnded(state.workspaceId)
    ) {
      return null;
    }
    return {
      device,
      state,
      workspaceId: state.workspaceId,
      projectId: state.projectId,
    };
  }

  /** Whether the supervisor adopts the runs of `agent` on `live`. */
  function adoptable(agent: AgentListItem | undefined, live: Live): boolean {
    return (
      agent !== undefined &&
      agent.projectId === live.projectId &&
      agent.hostDeviceId !== undefined &&
      agent.hostDeviceId === live.device &&
      agent.disabledAt === null &&
      !reserved.has(agent.id)
    );
  }

  function agentOf(live: Live, agentId: AgentId): AgentListItem | undefined {
    return live.state.agents.find((agent) => agent.id === agentId);
  }

  /** Whether `agentId` may not start another run now; see "Order". */
  function agentBusy(agentId: AgentId, live: Live): boolean {
    for (const entry of entries.values()) {
      if (entry.agentId === agentId) {
        return true;
      }
    }
    for (const execution of executions) {
      if (execution.agentId === agentId) {
        return true;
      }
    }
    for (const agent of [...dropped.values(), ...startWaits.values()]) {
      if (agent === agentId) {
        return true;
      }
    }
    return live.state.unfinishedRuns.some(
      (run) => run.agentId === agentId && run.state !== "queued",
    );
  }

  /**
   * The oldest queued run of each adoptable agent that is not busy, once a
   * reload listed it; see "A queued run". A run that the reload listed
   * without a provider connection is skipped; a run that no reload listed
   * yet makes its agent wait.
   */
  function candidates(live: Live): Candidate[] {
    const found: Candidate[] = [];
    if (signInOver()) {
      // Nothing starts after the end of the sign-in.
      return found;
    }
    for (const agent of live.state.agents) {
      if (!adoptable(agent, live) || agentBusy(agent.id, live)) {
        continue;
      }
      const queued = live.state.unfinishedRuns
        .filter((run) => run.agentId === agent.id && run.state === "queued")
        .sort(olderFirst);
      for (const run of queued) {
        const listed = listedRuns.get(run.id);
        if (listed === undefined) {
          // Created by an event: the reload that it asked for tells more.
          break;
        }
        if (listed.providerConnectionId === undefined) {
          // A run of the development seed: it stays queued.
          continue;
        }
        found.push({ run, listed });
        break;
      }
    }
    return found;
  }

  // The executions.

  function releaseLeases(execution: Execution): void {
    execution.leases.clear();
  }

  /**
   * Aborts the execution of `entry`, and then reports `next` (`due` now, or
   * `owed` after the next reload), or nothing when `next` is null. `next`
   * goes from the run's state as the supervisor knows it, whatever its own
   * `from`: `running`, `awaiting_input` while the run waits for an answer, or
   * the state that a due transition of the wait starts from. A `due` end in
   * place of such a transition keeps its backoff after a `rate_limited`, as
   * the stop of a due start does. While a transition of the wait is on its
   * way, that state is not known: a `due` end then waits for the transition's
   * answer, and an `owed` one goes from either state after the next reload.
   * See "Questions".
   */
  function abortExecution(
    entry: Entry,
    next: Transition | null,
    mode: "due" | "owed",
  ): void {
    const execution = liveExecutionOf(entry);
    if (execution === null) {
      return;
    }
    const stage = entry.stage;
    if (next === null) {
      if (stage.kind === "sending") {
        // A transition of its wait: abandoned, so that its answer changes
        // nothing.
        stage.model.close();
        if (inFlight === entry) {
          inFlight = null;
        }
      }
      entries.delete(entry.runId);
    } else if (stage.kind === "sending" && mode === "due") {
      execution.end = next;
    } else if (stage.kind === "sending") {
      stage.model.close();
      if (inFlight === entry) {
        inFlight = null;
      }
      entry.stage = {
        kind: "owed",
        transition: eitherState(next, stage.transition),
      };
    } else {
      const end = rebased(
        next,
        stage.kind === "due"
          ? stage.transition.from
          : executingState(execution),
      );
      entry.stage =
        mode === "owed"
          ? { kind: "owed", transition: end }
          : {
              kind: "due",
              transition: end,
              purpose: "finish",
              start: null,
              ...(stage.kind === "due" && stage.notBefore !== undefined
                ? { notBefore: stage.notBefore }
                : {}),
            };
    }
    haltExecution(execution);
  }

  /**
   * Stops `execution` for good, once its entry holds what is reported: lets
   * go of its held actions, ends its wait for an answer (`ended`), watches
   * an executor that has not settled, and aborts the run's signal.
   */
  function haltExecution(execution: Execution): void {
    execution.aborted = true;
    releaseLeases(execution);
    if (
      !closed &&
      execution.cancelWatchdog === null &&
      executions.has(execution)
    ) {
      execution.cancelWatchdog = schedule(() => {
        execution.cancelWatchdog = null;
        if (executions.has(execution)) {
          log(
            "An aborted run executor did not settle within 30 seconds; its agent waits.",
          );
        }
      }, RUN_SUPERVISOR_ABORT_WATCHDOG_MS);
    }
    endWait(execution, QUESTION_ENDED);
    try {
      execution.controller.abort();
    } catch {
      // A listener of the signal that throws changes nothing.
    }
  }

  /**
   * One offering of an executor (`RunExecution.offer`): the enforcement
   * point decides it as it decides a check, and records nothing, because no
   * action is tried. Nothing is held either, so there is no lease and no
   * `end`; a closed supervisor, an aborted run, and a missing enforcement
   * point all deny, as they do for a check.
   */
  function offerAction(execution: Execution, request: unknown): RunActionOffer {
    if (closed || execution.aborted || enforcement === null) {
      return OFFER_FAILED;
    }
    try {
      const decision = enforcement.offer(execution.held, request);
      return decision.allowed
        ? Object.freeze({ allowed: true, request: decision.request })
        : Object.freeze({ allowed: false, reason: decision.reason });
    } catch {
      return OFFER_FAILED;
    }
  }

  /**
   * One check of an executor (`RunExecution.check`). The call's ID goes to
   * the enforcement point as it came, beside the request, for the record of
   * an allowed shell start; the held action is the checked request alone,
   * so a re-check never needs the ID.
   */
  function checkAction(
    execution: Execution,
    request: unknown,
    callId: string | undefined,
  ): RunActionCheck {
    if (closed || execution.aborted || enforcement === null) {
      return CHECK_FAILED;
    }
    let decision;
    let key: string;
    try {
      decision = enforcement.check(execution.held, request, callId);
      if (!decision.allowed) {
        return Object.freeze({ allowed: false, reason: decision.reason });
      }
      key = leaseKey(decision.request);
    } catch {
      return CHECK_FAILED;
    }
    let lease = execution.leases.get(key);
    if (lease === undefined) {
      lease = { request: decision.request, open: 0 };
      execution.leases.set(key, lease);
    }
    lease.open += 1;
    const held = lease;
    let ended = false;
    return Object.freeze({
      allowed: true,
      request: decision.request,
      end: () => {
        if (ended) {
          return;
        }
        ended = true;
        held.open -= 1;
        if (held.open <= 0 && execution.leases.get(key) === held) {
          execution.leases.delete(key);
        }
      },
    });
  }

  function startExecution(entry: Entry, plan: StartPlan): void {
    const execution: Execution = {
      runId: entry.runId,
      agentId: entry.agentId,
      held: plan.held,
      controller: new AbortController(),
      leases: new Map(),
      aborted: false,
      cancelWatchdog: null,
      wait: null,
      end: null,
    };
    executions.add(execution);
    entry.stage = { kind: "executing", execution };
    const context: RunExecution = Object.freeze({
      run: plan.held,
      workspaceId: entry.workspaceId,
      projectId: entry.projectId,
      inputMessageId: plan.inputMessageId ?? null,
      providerKind: plan.providerKind,
      signal: execution.controller.signal,
      check: (request: unknown, callId: string | undefined) =>
        checkAction(execution, request, callId),
      offer: (request: unknown) => offerAction(execution, request),
      ask: (question: RunAskedQuestion) =>
        askQuestion(entry, execution, question),
    });
    log("The host run supervisor started a run.");
    let outcome: Promise<RunExecutionOutcome>;
    try {
      outcome = Promise.resolve(plan.executor.start(context));
    } catch (error: unknown) {
      outcome = Promise.reject(error);
    }
    outcome.then(
      (value) => settled(entry, execution, value),
      () => settled(entry, execution, null),
    );
  }

  function settled(entry: Entry, execution: Execution, outcome: unknown): void {
    executions.delete(execution);
    releaseLeases(execution);
    execution.cancelWatchdog?.();
    execution.cancelWatchdog = null;
    if (closed) {
      return;
    }
    if (
      !execution.aborted &&
      entries.get(entry.runId) === entry &&
      liveExecutionOf(entry) === execution
    ) {
      const finish = finishOf(outcome);
      if (execution.wait === null) {
        execution.aborted = true;
        entry.stage = {
          kind: "due",
          transition: finish,
          purpose: "finish",
          start: null,
        };
        log(`A run ended on this device (${finish.reason ?? finish.to}).`);
      } else {
        // It settled while its question waits: the wait ends, and the end
        // goes from the run's state. The question was not answered, so the
        // run did not complete.
        const end: Transition =
          finish.to === "completed"
            ? {
                from: "running",
                to: "failed",
                reason: HOST_RUN_REASONS.executorFailed,
              }
            : finish;
        log(`A run ended on this device (${end.reason ?? end.to}).`);
        abortExecution(entry, end, "due");
      }
    }
    evaluate();
  }

  // The interruptions.

  /**
   * What is owed for a send that an interruption ended: the transition
   * itself, or for a start, the report of the interruption, unless the run
   * was stopped on this device meanwhile, whose stop is owed instead; after
   * the next reload it goes from the run's state then (`afterReload`). For
   * a transition of a wait for an answer, the run's end is owed, the one
   * that came with its abort or the report of the interruption, from the
   * state that the transition starts from or the one that it goes to.
   */
  function owedAfterSending(
    entry: Entry,
    stage: Extract<Stage, { kind: "sending" }>,
    cause: Exclude<Interruption, "device_changed">,
  ): Transition {
    if (stage.execution !== undefined) {
      return eitherState(
        stage.execution.end ?? interruptedTransition(cause),
        stage.transition,
      );
    }
    if (stage.start === null) {
      return stage.transition;
    }
    return entry.stopRequested
      ? stopTransition("queued")
      : interruptedTransition(cause);
  }

  /** Reports every run that an interruption stopped, or drops them all. */
  function interruptAll(cause: Interruption): void {
    if (cause !== "device_changed" && entries.size > 0) {
      log(
        `The host run supervisor holds its runs' transitions until the next reload (${cause}).`,
      );
    }
    for (const entry of [...entries.values()]) {
      const stage = entry.stage;
      if (cause === "device_changed") {
        if (liveExecutionOf(entry) !== null) {
          // Also closes a transition of its wait that is on its way.
          abortExecution(entry, null, "owed");
          continue;
        }
        if (stage.kind === "sending") {
          stage.model.close();
        }
        entries.delete(entry.runId);
        continue;
      }
      switch (stage.kind) {
        case "sending":
          stage.model.close();
          entry.stage = {
            kind: "owed",
            transition: owedAfterSending(entry, stage, cause),
          };
          if (stage.execution !== undefined && !stage.execution.aborted) {
            // A transition of its wait was on its way: the wait cannot go
            // on.
            haltExecution(stage.execution);
          }
          break;
        case "executing":
          abortExecution(entry, interruptedTransition(cause), "owed");
          break;
        case "due":
          if (stage.execution !== undefined) {
            // A transition of its wait that was not sent: the end goes from
            // the state that it starts from.
            abortExecution(entry, interruptedTransition(cause), "owed");
          } else if (
            stage.purpose === "finish" ||
            stage.purpose === "owed" ||
            stage.purpose === "stop"
          ) {
            entry.stage = { kind: "owed", transition: stage.transition };
          } else {
            // Computed from the activity: the next reload computes it again.
            entries.delete(entry.runId);
          }
          break;
        case "owed":
          break;
      }
    }
    inFlight = null;
    if (cause === "device_changed") {
      dropped.clear();
      startWaits.clear();
    }
  }

  // The end of the sign-in.

  /** The end of the sign-in of `device`; see `signInEndOf`. */
  let signInEnd: number | null = null;
  let cancelSignInTimer: (() => void) | null = null;

  function signInOver(): boolean {
    return signInEnd !== null && wallClock() >= signInEnd;
  }

  /** Follows the account's end of the sign-in, and stops the runs at it. */
  function followSignIn(status: AccountStatus): void {
    cancelSignInTimer?.();
    cancelSignInTimer = null;
    signInEnd = closed ? null : signInEndOf(status);
    if (signInEnd === null) {
      return;
    }
    const wait = signInEnd - wallClock();
    if (wait <= 0) {
      signInEnded();
      return;
    }
    cancelSignInTimer = schedule(
      () => {
        cancelSignInTimer = null;
        followSignIn(account.status());
        evaluate();
      },
      Math.min(wait, SIGN_IN_TIMER_STEP_MS),
    );
  }

  /** The sign-in ended: every execution stops and is reported cancelled. */
  function signInEnded(): void {
    for (const entry of [...entries.values()]) {
      if (liveExecutionOf(entry) !== null) {
        log(
          `A run was stopped on this device (${HOST_RUN_REASONS.signedOut}).`,
        );
        abortExecution(entry, signInEndedTransition(), "due");
      }
    }
  }

  function signInEndedTransition(): Transition {
    return {
      from: "running",
      to: "cancelled",
      reason: HOST_RUN_REASONS.signedOut,
    };
  }

  // The end of a membership.

  /**
   * Lets go of every run of a workspace whose membership the connection
   * recorded as ended, whatever its stage, and reports nothing; see "The end
   * of a membership". Returns whether there was one.
   */
  function letGoOfEndedMemberships(): boolean {
    let found = false;
    for (const entry of [...entries.values()]) {
      if (!connection.membershipEnded(entry.workspaceId)) {
        continue;
      }
      found = true;
      if (liveExecutionOf(entry) !== null) {
        // Also abandons a transition of its wait that is on its way.
        abortExecution(entry, null, "due");
        continue;
      }
      const stage = entry.stage;
      if (stage.kind === "sending") {
        // A late acknowledgement must not start the executor or move the
        // run on, and a resend would close the connection.
        stage.model.close();
        if (inFlight === entry) {
          inFlight = null;
        }
      }
      entries.delete(entry.runId);
    }
    if (found) {
      log(
        "A workspace membership ended; its runs on this device stop without a report.",
      );
    }
    return found;
  }

  function accountChanged(status: AccountStatus): void {
    const next = signedInDevice(status);
    if (next === device) {
      followSignIn(status);
      return;
    }
    const previous = device;
    device = next;
    epoch += 1;
    providerReadInFlight = false;
    if (previous !== null) {
      interruptAll(next === null ? "signed_out" : "device_changed");
    }
    listedRuns = new Map();
    if (next !== null) {
      // Only the device that adopted a run sends for it.
      for (const entry of [...entries.values()]) {
        if (entry.deviceId !== next) {
          entries.delete(entry.runId);
        }
      }
    }
    followSignIn(status);
  }

  function connectionChanged(state: string): void {
    const was = connected;
    connected = state === "connected";
    if (was && !connected) {
      interruptAll(state === "offline" ? "signed_out" : "connection_lost");
    }
  }

  /**
   * Checks every held action again; the first denial stops its run. A
   * queued run that waits after `beforeStart` is decided again by the
   * evaluation that follows. The runs of a workspace whose membership ended
   * are let go of first, unchecked.
   */
  function grantsChanged(): void {
    accountChanged(account.status());
    connectionChanged(connection.status().state);
    // The change may come from the end of a membership before the
    // supervisor's own listener heard its frame: a re-check would record and
    // log a denial for a run that reports nothing.
    letGoOfEndedMemberships();
    startWaits.clear();
    for (const entry of [...entries.values()]) {
      // Also while it waits for an answer.
      const execution = liveExecutionOf(entry);
      if (execution === null) {
        continue;
      }
      for (const lease of [...execution.leases.values()]) {
        let reason: EnforcementDenialReason | null;
        if (enforcement === null) {
          reason = "check_failed";
        } else {
          try {
            const decision = enforcement.recheck(execution.held, lease.request);
            reason = decision.allowed ? null : decision.reason;
          } catch {
            reason = "check_failed";
          }
        }
        if (reason === null) {
          continue;
        }
        const stop = stopOfDenial(reason);
        log(`A run was stopped on this device (${stop.reason ?? stop.to}).`);
        abortExecution(entry, stop, "due");
        break;
      }
    }
  }

  // The reloads and the adoption.

  // The reload requests.

  /**
   * A run waits for a reload: unless a request already waits, ask the agent
   * activity for one after the backoff. See "Reload requests".
   */
  function wantReload(): void {
    if (closed || cancelReloadRequest !== null) {
      return;
    }
    const delay = Math.min(
      RUN_SUPERVISOR_RELOAD_DELAY_MS * 2 ** reloadAttempt,
      RUN_SUPERVISOR_RELOAD_MAX_MS,
    );
    cancelReloadRequest = schedule(() => {
      cancelReloadRequest = null;
      if (closed) {
        return;
      }
      reloadAttempt = Math.min(reloadAttempt + 1, 16);
      log("The host run supervisor asks for a reload of the runs.");
      try {
        agents.requestReload();
      } catch {
        // A failing request changes nothing; the next one may go.
      }
    }, delay);
  }

  function stopReloadRequest(): void {
    cancelReloadRequest?.();
    cancelReloadRequest = null;
  }

  /**
   * Drops `entry` until the next reload, and asks for one. A run whose
   * transition of its wait for an answer was dropped stops its execution
   * without a report.
   */
  function dropUntilReload(entry: Entry): void {
    abortExecution(entry, null, "due");
    entries.delete(entry.runId);
    dropped.set(entry.runId, entry.agentId);
    wantReload();
  }

  /**
   * Leaves the queued run of `entry` queued after `beforeStart` did not let
   * it start: it is decided again after the next change of the grants or
   * the next reload, which the supervisor asks for.
   */
  function waitBeforeStart(entry: Pick<Entry, "runId" | "agentId">): void {
    entries.delete(entry.runId);
    startWaits.set(entry.runId, entry.agentId);
    wantReload();
  }

  /** After a reload of the runs: owed transitions, then interrupted runs. */
  function afterReload(live: Live): void {
    // The reload came: a request that waits is not needed any more.
    stopReloadRequest();
    dropped.clear();
    startWaits.clear();
    listedRuns = new Map(
      agents.reloadedRuns().map((item) => [item.id, item] as const),
    );
    for (const entry of [...entries.values()]) {
      if (
        entry.stage.kind !== "owed" ||
        entry.workspaceId !== live.workspaceId ||
        entry.projectId !== live.projectId
      ) {
        continue;
      }
      const { transition } = entry.stage;
      const run = live.state.unfinishedRuns.find(
        (item) => item.id === entry.runId,
      );
      if (
        entry.stopRequested &&
        run !== undefined &&
        (run.state === "queued" || run.state === "running")
      ) {
        // A stop goes from the run's state now: its start may or may not
        // have been applied.
        entry.stage = {
          kind: "due",
          transition: stopTransition(run.state),
          purpose: "stop",
          start: null,
        };
        continue;
      }
      const from = run === undefined ? null : fromOf(transition, run.state);
      if (from === null) {
        // The run moved on without it, or ended.
        entries.delete(entry.runId);
        continue;
      }
      // An end whose state was not known goes from the run's state now.
      entry.stage = {
        kind: "due",
        transition: rebased(transition, from),
        purpose: "owed",
        start: null,
      };
    }
    // An aborted execution that has not settled yet holds no run: its run
    // is reported, while its agent stays busy until it settles.
    for (const run of [...live.state.unfinishedRuns].sort(olderFirst)) {
      if (
        (run.state !== "running" && run.state !== "awaiting_input") ||
        entries.has(run.id) ||
        !adoptable(agentOf(live, run.agentId), live)
      ) {
        continue;
      }
      log("The host run supervisor reports an interrupted run.");
      entries.set(run.id, {
        runId: run.id,
        agentId: run.agentId,
        workspaceId: live.workspaceId,
        projectId: live.projectId,
        deviceId: live.device,
        stopRequested: false,
        stage: {
          kind: "due",
          transition: {
            from: run.state,
            to: "failed",
            reason: HOST_RUN_REASONS.hostInterrupted,
          },
          purpose: "orphan",
          start: null,
        },
      });
    }
  }

  /**
   * Drops what the server already finished in the open project. A
   * transition on its way is left to its answer, unless it is one of a
   * wait for an answer, which is abandoned with its execution.
   */
  function followFinished(live: Live): void {
    for (const entry of [...entries.values()]) {
      if (
        entry.workspaceId !== live.workspaceId ||
        entry.projectId !== live.projectId ||
        !live.state.finishedRuns.some((run) => run.id === entry.runId)
      ) {
        continue;
      }
      if (liveExecutionOf(entry) !== null) {
        log("The server finished a run that ran on this device.");
        abortExecution(entry, null, "due");
      } else if (entry.stage.kind !== "sending") {
        entries.delete(entry.runId);
      }
    }
  }

  /**
   * Follows the server's end of a run from the run's own
   * `agent.run.state_changed`, as `followFinished` does from the activity of
   * the open project: the device gets these events for every project of the
   * selected workspace, so a run whose project is not open is followed too.
   * The device's own report of a run's end comes back as the same event
   * while it is on its way, so it changes nothing. Answers whether anything
   * was dropped.
   */
  function followServerEnd(workspaceId: WorkspaceId, runId: RunId): boolean {
    const entry = entries.get(runId);
    if (entry === undefined || entry.workspaceId !== workspaceId) {
      return false;
    }
    if (liveExecutionOf(entry) !== null) {
      log("The server finished a run that ran on this device.");
      abortExecution(entry, null, "due");
      return true;
    }
    if (entry.stage.kind === "sending") {
      return false;
    }
    entries.delete(entry.runId);
    return true;
  }

  function readProviderConnections(): void {
    providerReadInFlight = true;
    const asked = epoch;
    void account
      .readWorkspaceData("listProviderConnections", {})
      .catch(() => ({ ok: false, reason: "unavailable" }) as const)
      .then((result) => {
        if (closed || asked !== epoch) {
          return;
        }
        providerReadInFlight = false;
        if (!result.ok) {
          log(`The provider connections could not be read (${result.reason}).`);
          cancelProviderRetry = schedule(
            () => {
              cancelProviderRetry = null;
              evaluate();
            },
            workspaceRetryDelayMs(providerAttempt, result.reason),
          );
          providerAttempt += 1;
          return;
        }
        providerAttempt = 0;
        decideStarts(result.value.providerConnections);
        evaluate();
      });
  }

  /** Decides each candidate with this device's provider connections. */
  function decideStarts(connections: readonly ProviderConnection[]): void {
    const live = liveActivity();
    if (live === null) {
      return;
    }
    for (const { run, listed } of candidates(live)) {
      const due = (
        transition: Transition,
        purpose: Purpose,
        start: StartPlan | null,
      ) => {
        entries.set(run.id, {
          runId: run.id,
          agentId: run.agentId,
          workspaceId: live.workspaceId,
          projectId: live.projectId,
          deviceId: live.device,
          stopRequested: false,
          stage: { kind: "due", transition, purpose, start },
        });
      };
      const found = connections.find(
        (item) => item.id === listed.providerConnectionId,
      );
      if (found === undefined) {
        log(
          `A run cannot run on this device (${HOST_RUN_REASONS.providerConnectionMissing}).`,
        );
        due(
          {
            from: "queued",
            to: "failed",
            reason: HOST_RUN_REASONS.providerConnectionMissing,
          },
          "refuse",
          null,
        );
        continue;
      }
      const executor = executors.get(found.kind);
      if (executor === null) {
        log(
          `A run cannot run on this device (${HOST_RUN_REASONS.noExecutor}).`,
        );
        due(
          {
            from: "queued",
            to: "failed",
            reason: HOST_RUN_REASONS.noExecutor,
          },
          "refuse",
          null,
        );
        continue;
      }
      const held: HeldRun = Object.freeze({
        runId: run.id,
        agentId: run.agentId,
        hostDeviceId: live.device,
        repositoryId: run.repositoryId,
        providerConnectionId: found.id,
      });
      // `beforeStart` is asked when the start is sent; see `pump`.
      due({ from: "queued", to: "running" }, "start", {
        held,
        executor,
        providerKind: found.kind,
        inputMessageId: listed.inputMessageId ?? null,
      });
    }
  }

  /**
   * Asks `beforeStart` for `held`: a start, the transition to send instead
   * of `queued -> running`, or a wait (a `wait`, a hook that throws, or any
   * answer outside `RunStartDecision`, a reason that `startReasonAllowed`
   * refuses included). The `denial` is kept only when it is one of
   * `ENFORCEMENT_DENIAL_REASONS`.
   */
  function askBeforeStart(held: HeldRun): StartAnswer {
    try {
      const decision: unknown = beforeStart(held);
      if (typeof decision !== "object" || decision === null) {
        return WAIT_WITHOUT_DENIAL;
      }
      const value = decision as {
        start?: unknown;
        state?: unknown;
        reason?: unknown;
        denial?: unknown;
      };
      const start = value.start;
      if (start === true) {
        return { kind: "start" };
      }
      const given = value.denial;
      const denial = ENFORCEMENT_DENIAL_REASONS.find((item) => item === given);
      const state = value.state;
      const reason = value.reason;
      if (
        start === false &&
        (state === "failed" || state === "cancelled") &&
        startReasonAllowed(reason)
      ) {
        return {
          kind: "end",
          transition: { from: "queued", to: state, reason },
          denial: denial ?? null,
        };
      }
      return { kind: "wait", denial: denial ?? null };
    } catch {
      return WAIT_WITHOUT_DENIAL;
    }
  }

  // The sends.

  /** Whether the pace allows a send now; otherwise the pump is scheduled. */
  function paceAllows(): boolean {
    if (lastSend === null) {
      return true;
    }
    const delay = lastSend + RUN_SUPERVISOR_SEND_INTERVAL_MS - now();
    if (delay <= 0) {
      return true;
    }
    cancelPace ??= schedule(() => {
      cancelPace = null;
      evaluate();
    }, delay);
    return false;
  }

  /** Evaluates again at the monotonic time `at`, unless a wake-up comes first. */
  function wakeUpAt(at: number): void {
    if (wakeAt !== null && wakeAt <= at) {
      return;
    }
    cancelWake?.();
    wakeAt = at;
    cancelWake = schedule(
      () => {
        cancelWake = null;
        wakeAt = null;
        evaluate();
      },
      Math.max(0, at - now()),
    );
  }

  /**
   * Whether the grant store can check the grants of a run of `workspaceId`
   * now: it is usable, and it holds that workspace's records, which it does
   * only while the workspace is selected. Otherwise a check for the run
   * denies (`store_unusable`, or `no_grant` in another workspace's records),
   * though nothing was revoked. See "Questions".
   */
  function grantsCheckable(workspaceId: WorkspaceId): boolean {
    return grants.read().usable && grants.workspaceId() === workspaceId;
  }

  /** The next due entry that may go now, or null. */
  function nextDue(): Entry | null {
    const live = liveActivity();
    for (const entry of [...entries.values()]) {
      const stage = entry.stage;
      if (stage.kind !== "due" || entry.deviceId !== device) {
        continue;
      }
      if (stage.notBefore !== undefined && stage.notBefore > now()) {
        // Sent again after the backoff of a `rate_limited`.
        wakeUpAt(stage.notBefore);
        continue;
      }
      if (stage.purpose === "resume" && !grantsCheckable(entry.workspaceId)) {
        // The execution checks its grants again before it goes on: the
        // resume waits until the grant store can check them, and the
        // store's change signal evaluates again, or until the time of the
        // wait is over (`endOverdueReturns`). See "Questions".
        continue;
      }
      if (stage.purpose === "finish" || stage.execution !== undefined) {
        // The end of an execution, or a transition of its wait for an
        // answer.
        const open =
          live !== null &&
          live.workspaceId === entry.workspaceId &&
          live.projectId === entry.projectId;
        if (stage.notBefore !== undefined && open) {
          // Sent again after a `rate_limited`, while its project is open:
          // only when the activity still shows the state that it starts from,
          // or the other state of an end whose state was not known.
          const run = live.state.unfinishedRuns.find(
            (item) => item.id === entry.runId,
          );
          const from =
            run === undefined ? null : fromOf(stage.transition, run.state);
          if (from === null) {
            if (stage.execution === undefined) {
              entries.delete(entry.runId);
            } else {
              // A run that waits for an answer stops until the next reload.
              dropUntilReload(entry);
            }
            continue;
          }
          if (from !== stage.transition.from) {
            entry.stage = {
              ...stage,
              transition: rebased(stage.transition, from),
            };
          }
        }
        // Otherwise from the run's known state: it needs no activity, and the
        // server checks the state that it starts from.
        return entry;
      }
      if (stage.purpose === "start" && signInOver()) {
        // Nothing starts after the end of the sign-in.
        entries.delete(entry.runId);
        continue;
      }
      if (
        live === null ||
        live.workspaceId !== entry.workspaceId ||
        live.projectId !== entry.projectId
      ) {
        if (live !== null || agents.state().projectId !== entry.projectId) {
          // Another project is open, or none: an owed transition or a stop
          // waits for its project's next reload, the others are computed
          // again then.
          if (stage.purpose === "owed" || stage.purpose === "stop") {
            entry.stage = { kind: "owed", transition: stage.transition };
          } else {
            entries.delete(entry.runId);
          }
        }
        continue;
      }
      const run = live.state.unfinishedRuns.find(
        (item) => item.id === entry.runId,
      );
      if (
        stage.purpose === "stop" &&
        run !== undefined &&
        run.state !== stage.transition.from &&
        (run.state === "queued" || run.state === "running")
      ) {
        // A start that was sent once more after `rate_limited` may have
        // been applied: the stop goes from the run's state.
        entry.stage = { ...stage, transition: stopTransition(run.state) };
        return entry;
      }
      if (run === undefined || run.state !== stage.transition.from) {
        // The run moved on meanwhile.
        entries.delete(entry.runId);
        continue;
      }
      return entry;
    }
    return null;
  }

  function pump(): void {
    if (closed || device === null || !connected) {
      return;
    }
    // Nothing goes for a workspace whose membership ended, also when the
    // change that led here came before the supervisor's own listener heard
    // the frame that ended it.
    letGoOfEndedMemberships();
    if (inFlight !== null) {
      const stage = inFlight.stage;
      if (
        stage.kind === "sending" &&
        stage.model.state().phase === "resend_due" &&
        paceAllows()
      ) {
        lastSend = now();
        stage.model.resend();
      }
      return;
    }
    for (;;) {
      const entry = nextDue();
      if (entry === null || entry.stage.kind !== "due" || !paceAllows()) {
        return;
      }
      const { transition, purpose, start, execution } = entry.stage;
      if (purpose !== "start" || start === null) {
        send(entry, transition, purpose, start, execution);
        return;
      }
      // Asked immediately before each start (ADR 0015), also after a wait
      // behind another run or a `rate_limited`.
      const decided = askBeforeStart(start.held);
      if (decided.kind === "wait") {
        log(
          `The check before a run start did not allow it (${decided.denial ?? "no_decision"}); the run waits.`,
        );
        waitBeforeStart(entry);
        continue;
      }
      if (decided.kind === "start") {
        send(entry, transition, purpose, start);
      } else {
        send(entry, decided.transition, "refuse", null);
      }
      return;
    }
  }

  function send(
    entry: Entry,
    transition: Transition,
    purpose: Purpose,
    start: StartPlan | null,
    execution?: Execution,
  ): void {
    const model: HostRun = createHostRun({
      workspaceId: entry.workspaceId,
      agentId: entry.agentId,
      hostDeviceId: entry.deviceId,
      runId: entry.runId,
      runState: transition.from,
      connection,
      ackTimeoutMs,
      scheduleTimer: schedule,
      wallClock,
      newEventId,
      onChange: (state) => modelChanged(entry, model, state),
    });
    entry.stage = {
      kind: "sending",
      transition,
      purpose,
      model,
      start,
      execution,
    };
    inFlight = entry;
    lastSend = now();
    const result = model.transition(transition.to, transition.reason);
    if (result === "sent" || result === "stopped") {
      // A stop has been handled by `modelChanged`.
      return;
    }
    // The model refused the transition before a send: never retried. A run
    // that waits for an answer stops (`dropUntilReload`).
    log(`A run transition was not sent (${result}); the run waits.`);
    model.close();
    inFlight = null;
    dropUntilReload(entry);
  }

  function modelChanged(
    entry: Entry,
    model: HostRun,
    state: HostRunState,
  ): void {
    if (
      closed ||
      inFlight !== entry ||
      entry.stage.kind !== "sending" ||
      entry.stage.model !== model
    ) {
      return;
    }
    switch (state.phase) {
      case "idle":
        acknowledged(entry, entry.stage, state.runState);
        return;
      case "stopped":
        stopped(entry, entry.stage, state);
        return;
      case "resend_due":
        log("A run transition got no acknowledgement; it is sent once more.");
        pump();
        return;
      case "awaiting_ack":
      case "closed":
        return;
    }
  }

  function acknowledged(
    entry: Entry,
    stage: Extract<Stage, { kind: "sending" }>,
    runState: RunState,
  ): void {
    stage.model.close();
    inFlight = null;
    retryAttempt = 0;
    reloadAttempt = 0;
    if (stage.execution !== undefined) {
      waitAcknowledged(entry, stage.execution, stage.purpose, runState);
    } else if (
      stage.start !== null &&
      runState === "running" &&
      entry.stopRequested
    ) {
      // Stopped on this device while the start was on its way: the
      // executor never starts.
      log(
        `A run was stopped on this device (${HOST_RUN_REASONS.stoppedOnHost}).`,
      );
      entry.stage = {
        kind: "due",
        transition: stopTransition("running"),
        purpose: "finish",
        start: null,
      };
    } else if (stage.start !== null && runState === "running" && signInOver()) {
      // The sign-in ended while the start was on its way.
      log(`A run was stopped on this device (${HOST_RUN_REASONS.signedOut}).`);
      entry.stage = {
        kind: "due",
        transition: signInEndedTransition(),
        purpose: "finish",
        start: null,
      };
    } else if (stage.start !== null && runState === "running") {
      // The grants may have changed while the start was on its way: asked
      // again before the executor starts. See "The check once the start is
      // acknowledged".
      const decided = askBeforeStart(stage.start.held);
      if (decided.kind === "start") {
        startExecution(entry, stage.start);
      } else {
        const stop = stopOfDenial(decided.denial ?? "check_failed");
        log(`A run was stopped on this device (${stop.reason ?? stop.to}).`);
        entry.stage = {
          kind: "due",
          transition: stop,
          purpose: "finish",
          start: null,
        };
      }
    } else if (isTerminalRunState(runState)) {
      entries.delete(entry.runId);
    } else {
      // Another state than the one sent: the next reload tells.
      dropUntilReload(entry);
    }
    evaluate();
  }

  function stopped(
    entry: Entry,
    stage: Extract<Stage, { kind: "sending" }>,
    state: HostRunState,
  ): void {
    inFlight = null;
    const stop = state.stop;
    if (stop?.cause === "refused" && stop.code === "rate_limited") {
      // Transient: the same transition again, with a new event, after the
      // backoff, once the activity still shows the state that it starts
      // from. The end of an execution keeps its purpose: it is checked
      // against the activity while its project is open, and otherwise sent
      // from its known state, as before the refusal.
      const delay = Math.min(
        RUN_SUPERVISOR_RETRY_DELAY_MS * 2 ** retryAttempt,
        RUN_SUPERVISOR_RETRY_MAX_MS,
      );
      retryAttempt = Math.min(retryAttempt + 1, 16);
      log(
        "The server limited a run transition (rate_limited); it is sent again later.",
      );
      const end = stage.execution?.end ?? null;
      entry.stage =
        end !== null
          ? {
              // A transition of a wait that the run's end waits for: the end
              // goes instead, from either state.
              kind: "due",
              transition: eitherState(end, stage.transition),
              purpose: "finish",
              start: null,
              notBefore: now() + delay,
            }
          : stage.start !== null && entry.stopRequested
            ? {
                // A start that a stop waits for: the stop goes instead.
                kind: "due",
                transition: stopTransition("queued"),
                purpose: "stop",
                start: null,
                notBefore: now() + delay,
              }
            : {
                kind: "due",
                transition: stage.transition,
                purpose: stage.purpose,
                start: stage.start,
                notBefore: now() + delay,
                execution: stage.execution,
              };
      wantReload();
    } else if (stop === null || stop.cause === "refused") {
      log(
        `The server refused a run transition (${stop?.cause === "refused" ? stop.code : "unknown"}); the run waits for the next reload.`,
      );
      dropUntilReload(entry);
    } else {
      const cause =
        stop.cause === "signed_out" ? "signed_out" : "connection_lost";
      log(`A run transition is held until the next reload (${stop.cause}).`);
      entry.stage = {
        kind: "owed",
        transition: owedAfterSending(entry, stage, cause),
      };
      if (stage.execution !== undefined && !stage.execution.aborted) {
        // A transition of its wait: the wait cannot go on.
        haltExecution(stage.execution);
      }
      if (stop.cause === "no_acknowledgement" || stop.cause === "not_sent") {
        // The connection may stay open: nothing else reloads.
        wantReload();
      }
    }
    evaluate();
  }

  // The stops on this device.

  /** Stops `runId` on this device; see "Stops on this device". */
  function stop(runId: string): RunStopResult {
    if (closed || device === null || !connected) {
      return stopRefused("unavailable");
    }
    const entry = entries.get(runId as RunId);
    if (entry !== undefined) {
      // Held: always a run that this device took on, so neither the open
      // project, nor its agent's state, nor the activity is looked at.
      if (entry.deviceId !== device) {
        return stopRefused("not_hosted_here");
      }
      if (entry.stopRequested) {
        // A second stop of the same run: one stop.
        return STOP_TAKEN;
      }
      const stage = entry.stage;
      if (liveExecutionOf(entry) !== null) {
        // It executes, also while it waits for an answer: the stop goes from
        // the run's state (`abortExecution`).
        entry.stopRequested = true;
        log(
          `A run was stopped on this device (${HOST_RUN_REASONS.stoppedOnHost}).`,
        );
        abortExecution(entry, stopTransition("running"), "due");
        evaluate();
        return STOP_TAKEN;
      }
      if (stage.kind === "due" && stage.purpose === "start") {
        // Not sent yet: the stop goes instead, after the same wait.
        entry.stopRequested = true;
        entry.stage = {
          kind: "due",
          transition: stopTransition("queued"),
          purpose: "stop",
          start: null,
          ...(stage.notBefore === undefined
            ? {}
            : { notBefore: stage.notBefore }),
        };
        evaluate();
        return STOP_TAKEN;
      }
      if (stage.kind === "sending" && stage.start !== null) {
        // The start is on its way: its acknowledgement sends the stop
        // instead of starting the executor (`acknowledged`).
        entry.stopRequested = true;
        return STOP_TAKEN;
      }
      // Its end is due, on its way, or owed.
      return stopRefused("ending");
    }
    const live = liveActivity();
    if (live === null) {
      return stopRefused("unavailable");
    }
    const run = live.state.unfinishedRuns.find((item) => item.id === runId);
    if (run === undefined) {
      return stopRefused("not_found");
    }
    if (!adoptable(agentOf(live, run.agentId), live)) {
      return stopRefused("not_hosted_here");
    }
    if (run.state !== "queued") {
      // Awaiting input or running without an execution here (a run that
      // waits for an answer here is held): an interrupted run, which the
      // next reload reports, or one whose aborted executor has not settled
      // yet.
      return stopRefused("not_active");
    }
    log(
      `A run was stopped on this device (${HOST_RUN_REASONS.stoppedOnHost}).`,
    );
    // Its agent is busy while the entry is held, so the run does not start
    // meanwhile.
    startWaits.delete(run.id);
    dropped.delete(run.id);
    entries.set(run.id, {
      runId: run.id,
      agentId: run.agentId,
      workspaceId: live.workspaceId,
      projectId: live.projectId,
      deviceId: live.device,
      stopRequested: true,
      stage: {
        kind: "due",
        transition: stopTransition("queued"),
        purpose: "stop",
        start: null,
      },
    });
    evaluate();
    return STOP_TAKEN;
  }

  // The questions.

  /** One question of an executor (`RunExecution.ask`); never rejects. */
  function askQuestion(
    entry: Entry,
    execution: Execution,
    asked: RunAskedQuestion,
  ): Promise<RunQuestionOutcome> {
    if (
      closed ||
      entries.get(entry.runId) !== entry ||
      liveExecutionOf(entry) !== execution
    ) {
      return Promise.resolve(QUESTION_ENDED);
    }
    if (questions === null) {
      return Promise.resolve(QUESTION_UNAVAILABLE);
    }
    if (execution.wait !== null) {
      return Promise.resolve(questionRefused("conflict"));
    }
    let question: RunQuestion;
    try {
      // The executor checked the text against the protocol's limits: it
      // goes on as it came.
      question = Object.freeze({
        projectId: entry.projectId,
        runId: entry.runId,
        question: asked.question,
        choices: Object.freeze([...asked.choices]),
      });
    } catch {
      return Promise.resolve(QUESTION_UNAVAILABLE);
    }
    const service = questions;
    return new Promise((resolve) => {
      const wait: Wait = {
        settle: resolve,
        controller: new AbortController(),
        phase: "storing",
        endsAt: null,
        answer: null,
        cancelTimer: null,
      };
      execution.wait = wait;
      attempt(() => service.ask(question)).then(
        (value) => questionStored(entry, execution, wait, service, value),
        () => questionStored(entry, execution, wait, service, null),
      );
    });
  }

  /**
   * The answer of `RunQuestions.ask` for `wait`, or `null` for its
   * rejection. A refusal answers the `ask`, changes no state, and leaves
   * nothing waiting, also with `unavailable`, whose question may have been
   * stored; a stored question sends `running -> awaiting_input`, waits for
   * the answer, and starts the timer of the wait, which is measured from
   * now, the HTTP answer that stored it.
   */
  function questionStored(
    entry: Entry,
    execution: Execution,
    wait: Wait,
    service: RunQuestions,
    value: unknown,
  ): void {
    if (execution.wait !== wait) {
      // The run ended meanwhile, and the `ask` answered `ended`.
      return;
    }
    const stored = storedOf(value);
    if (stored.outcome === "refused") {
      log(
        `A run's question is not waited for (${stored.reason}); the run goes on.`,
      );
      endWait(execution, questionRefused(stored.reason));
      return;
    }
    wait.phase = "entering";
    // Never by the question's `expiresAt`: this device's clock may be ahead
    // of the server's.
    wait.endsAt =
      now() + DECISION_LIFETIME_MS + RUN_SUPERVISOR_ANSWER_MARGIN_MS;
    entry.stage = waitStage(execution);
    log("A run asked its owner a question; it waits for the answer.");
    attempt(() =>
      service.answerOf(stored.decisionId, wait.controller.signal),
    ).then(
      (answer) => answerCame(entry, execution, wait, answer),
      () => answerCame(entry, execution, wait, null),
    );
    followAnswerWait(entry, execution, wait);
    evaluate();
  }

  /**
   * What `RunQuestions.answerOf` gave for `wait`, or `null` for its
   * rejection. The answer wins over the end of the wait, whose timer goes on
   * for a return that is held (`endOverdueReturns`). An answer that is not
   * the contract's, or a rejection, is ignored: `answerOf` answers once, so
   * the run then waits until the end of its wait or another end. The
   * decision service cannot give such an answer today (see "Questions").
   */
  function answerCame(
    entry: Entry,
    execution: Execution,
    wait: Wait,
    value: unknown,
  ): void {
    if (execution.wait !== wait) {
      // The wait ended, which aborted the signal of `answerOf`.
      return;
    }
    const answer = answerFrom(value);
    if (answer === null) {
      log(
        "A run's question got an answer that could not be read; the run waits on.",
      );
      return;
    }
    wait.answer = answer;
    log("A run's question was answered.");
    if (wait.phase !== "waiting") {
      // `running -> awaiting_input` is due or on its way: its
      // acknowledgement sends `awaiting_input -> running`.
      return;
    }
    wait.phase = "resuming";
    entry.stage = resumeStage(execution);
    evaluate();
  }

  /**
   * Follows the end of `wait`, `endsAt`, by the monotonic clock, with a
   * timer in steps of at most `SIGN_IN_TIMER_STEP_MS`; never by the
   * question's `expiresAt`. Once it passed without an answer, the run is
   * aborted and reported `failed` with `no_answer`; with one, the evaluation
   * after it ends a return that is still held (`endOverdueReturns`).
   */
  function followAnswerWait(
    entry: Entry,
    execution: Execution,
    wait: Wait,
  ): void {
    wait.cancelTimer?.();
    wait.cancelTimer = null;
    if (execution.wait !== wait || wait.endsAt === null) {
      return;
    }
    const left = wait.endsAt - now();
    if (left <= 0) {
      if (wait.answer !== null) {
        return;
      }
      log(
        `A run got no answer to its question in time (${HOST_RUN_REASONS.noAnswer}).`,
      );
      abortExecution(
        entry,
        { from: "running", to: "failed", reason: HOST_RUN_REASONS.noAnswer },
        "due",
      );
      return;
    }
    wait.cancelTimer = schedule(
      () => {
        wait.cancelTimer = null;
        followAnswerWait(entry, execution, wait);
        evaluate();
      },
      Math.min(left, SIGN_IN_TIMER_STEP_MS),
    );
  }

  /**
   * Ends every answered run whose `awaiting_input -> running` is held
   * (`grantsCheckable`) once the time of its wait is over: the run is
   * aborted and reported `failed` with `grant_check_unavailable`. That is
   * also so when the grant store stops being able to check only after that
   * time, so no return is ever held without an end. See "Questions".
   */
  function endOverdueReturns(): void {
    for (const entry of [...entries.values()]) {
      const stage = entry.stage;
      if (
        stage.kind !== "due" ||
        stage.purpose !== "resume" ||
        entry.deviceId !== device ||
        grantsCheckable(entry.workspaceId)
      ) {
        continue;
      }
      const endsAt = stage.execution?.wait?.endsAt ?? null;
      if (endsAt === null || now() < endsAt) {
        continue;
      }
      log(
        `An answered run could not go on in time (${HOST_RUN_REASONS.grantCheckUnavailable}).`,
      );
      abortExecution(
        entry,
        {
          from: "awaiting_input",
          to: "failed",
          reason: HOST_RUN_REASONS.grantCheckUnavailable,
        },
        "due",
      );
    }
  }

  /**
   * The server acknowledged a transition of the wait of `execution`. After
   * `running -> awaiting_input` (`wait`), the run waits for its answer, or
   * sends `awaiting_input -> running` when the answer came first. After
   * `awaiting_input -> running` (`resume`), the `ask` answers with the
   * answer, and the same execution goes on. An end that came while the
   * transition was on its way goes from the acknowledged state.
   */
  function waitAcknowledged(
    entry: Entry,
    execution: Execution,
    purpose: Purpose,
    runState: RunState,
  ): void {
    if (execution.aborted) {
      const { end } = execution;
      if (end === null || isTerminalRunState(runState)) {
        entries.delete(entry.runId);
      } else {
        entry.stage = {
          kind: "due",
          transition: rebased(end, runState),
          purpose: "finish",
          start: null,
        };
      }
      return;
    }
    const wait = execution.wait;
    const answer = wait?.answer ?? null;
    const expected: RunState =
      purpose === "resume" ? "running" : "awaiting_input";
    if (
      wait === null ||
      runState !== expected ||
      (purpose === "resume" && answer === null)
    ) {
      // Another state than the one sent: the next reload tells.
      dropUntilReload(entry);
      return;
    }
    if (answer === null) {
      wait.phase = "waiting";
      entry.stage = { kind: "executing", execution };
      return;
    }
    if (purpose === "wait") {
      // The answer came first.
      wait.phase = "resuming";
      entry.stage = resumeStage(execution);
      return;
    }
    entry.stage = { kind: "executing", execution };
    log("A run goes on with its owner's answer.");
    endWait(execution, questionAnswered(answer));
  }

  // The evaluation.

  let evaluating = false;
  let again = false;

  /** Applies what changed and sends what is due. Never re-entered. */
  function evaluate(): void {
    if (closed) {
      return;
    }
    if (evaluating) {
      again = true;
      return;
    }
    evaluating = true;
    try {
      do {
        again = false;
        const live = liveActivity();
        if (live !== null) {
          followFinished(live);
          const reloads = agents.runsReloaded();
          if (reloads !== scannedReload) {
            scannedReload = reloads;
            afterReload(live);
          }
          if (
            !providerReadInFlight &&
            cancelProviderRetry === null &&
            candidates(live).length > 0
          ) {
            readProviderConnections();
          }
        }
        endOverdueReturns();
        pump();
      } while (again && !closed);
    } finally {
      evaluating = false;
    }
  }

  const removers = [
    account.onStatusChange((status) => {
      accountChanged(status);
      evaluate();
    }),
    connection.onStatusChange((status) => {
      connectionChanged(status.state);
      evaluate();
    }),
    agents.onChange(() => evaluate()),
    grants.onGrantsChanged(() => {
      grantsChanged();
      evaluate();
    }),
    connection.onMessage((message) => {
      // The connection recorded the end of a membership before any listener
      // heard its frame: the executions of that workspace stop at once.
      if (message.kind === "frame" && letGoOfEndedMemberships()) {
        evaluate();
      }
      // A run that the server finished, also one whose project is not open.
      if (
        message.kind === "event" &&
        message.event.type === "agent.run.state_changed" &&
        isTerminalRunState(message.event.payload.state) &&
        followServerEnd(message.event.workspaceId, message.event.payload.runId)
      ) {
        evaluate();
      }
    }),
  ];

  followSignIn(account.status());
  evaluate();

  return Object.freeze({
    stop: (runId: string): RunStopResult => {
      try {
        return stop(runId);
      } catch {
        log("A stop of a run on this device failed.");
        return stopRefused("unavailable");
      }
    },
    runsAtWork: (workspaceId: WorkspaceId): readonly RunId[] =>
      [...entries.values()]
        .filter((entry) => entry.workspaceId === workspaceId && atWork(entry))
        .map((entry) => entry.runId),
    close: () => {
      if (closed) {
        return;
      }
      closed = true;
      for (const remove of removers.splice(0)) {
        remove();
      }
      cancelPace?.();
      cancelPace = null;
      cancelProviderRetry?.();
      cancelProviderRetry = null;
      cancelWake?.();
      cancelWake = null;
      cancelSignInTimer?.();
      cancelSignInTimer = null;
      stopReloadRequest();
      if (inFlight?.stage.kind === "sending") {
        inFlight.stage.model.close();
      }
      inFlight = null;
      for (const entry of [...entries.values()]) {
        if (liveExecutionOf(entry) !== null) {
          abortExecution(entry, null, "due");
        }
      }
      for (const execution of executions) {
        execution.cancelWatchdog?.();
        execution.cancelWatchdog = null;
      }
      entries.clear();
      dropped.clear();
      startWaits.clear();
    },
  });
}
