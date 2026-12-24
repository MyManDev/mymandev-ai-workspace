// The executor interface of the host run supervisor (#35, second part): what
// runs a run on this device, one implementation for each provider kind. The
// provider adapters (#30 for Claude, #31 for Codex) implement it; `index.ts`
// registers the Claude executor (`claude-executor.ts`) and the Codex executor
// (`codex-executor.ts`), and a run of a provider kind without one fails with
// `no_executor`.
//
// The supervisor (`run-supervisor.ts`) owns the run's lifecycle: it sends
// `queued -> running` and starts the executor only after the server's
// acknowledgement, and it sends the terminal transition from the executor's
// outcome. An executor never sends a transition, never reads the network on
// the run's behalf without a check, and never decides which run comes next.
import type {
  MessageId,
  ProjectId,
  ProviderKind,
  WorkspaceId,
} from "@mymandev/protocol";
import type {
  EnforcementDenialReason,
  HeldRun,
} from "../permissions/enforcement.ts";
import type { PermissionRequest } from "@mymandev/permissions";

/**
 * The outcome of one execution. A `failed` reason must be a code: lowercase
 * letters, digits, and underscores, starting with a letter, at most 64
 * characters (`RUN_EXECUTOR_REASON_PATTERN`). Every member of the workspace
 * reads a run's reason, so an executor never puts a message, a path, a
 * command, or a provider's answer in it. A reason outside the pattern, one
 * that only the server gives, or one of the supervisor's own
 * `HOST_RUN_REASONS`, is sent as `executor_failed`.
 */
export type RunExecutionOutcome =
  | { readonly outcome: "completed" }
  | { readonly outcome: "failed"; readonly reason: string };

/**
 * The form of an executor's `failed` reason. A code of `RUN_CANCEL_REASONS`
 * fits it, but only the server gives one, so it is sent as `executor_failed`.
 */
export const RUN_EXECUTOR_REASON_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * The check of one action, as `RunExecution.check` answers it. An allowed
 * check carries the request that was checked, built from the held run: act
 * only on it. Its `end` tells the supervisor that the action is over. The
 * supervisor holds each distinct request once, counting the allowed checks
 * of it that have not ended, so checking the same request again and again
 * never grows what it holds.
 */
export type RunActionCheck =
  | {
      readonly allowed: true;
      readonly request: PermissionRequest;
      /** The action ended; the supervisor stops checking it again. Idempotent. */
      readonly end: () => void;
    }
  | { readonly allowed: false; readonly reason: EnforcementDenialReason };

/**
 * The decision of one offering, as `RunExecution.offer` answers it: the same
 * decision as a check's, with nothing held and nothing recorded, so there is
 * no `end`. Its allowed request says what was decided, never what may be
 * acted on: the action's own `check` is what allows it.
 */
export type RunActionOffer =
  | { readonly allowed: true; readonly request: PermissionRequest }
  | { readonly allowed: false; readonly reason: EnforcementDenialReason };

/** What an executor gets for one run. Every value is frozen. */
export interface RunExecution {
  /**
   * The run as the supervisor holds it, for the enforcement point: its
   * agent, this device as the agent's host, its repository, and its
   * provider connection, which the supervisor found in this device's own
   * list of provider connections.
   */
  readonly run: HeldRun;
  readonly workspaceId: WorkspaceId;
  readonly projectId: ProjectId;
  /** The chat message that holds the run's instruction, or null without one. */
  readonly inputMessageId: MessageId | null;
  /** The kind of the run's provider connection. */
  readonly providerKind: ProviderKind;
  /**
   * Aborted when the run must stop at once: a grant that the run relies on
   * stopped being active, the device signed out or changed, the connection
   * was lost, the server finished the run (for example a cancellation), the
   * server refused one of the run's transitions, the agent's owner stopped
   * the run on this device (#35, third part), or the app quits (#55,
   * decision of 2026-11-19). See `RunExecutor`.
   */
  readonly signal: AbortSignal;
  /**
   * Checks one request of the run's agent with the enforcement point,
   * immediately before the action or process start, for the held run; the
   * agent and the scope come from the run, never from the request
   * (ADR 0015). An allowed action stays held until its `end`: on every
   * change of the grants, the supervisor checks each held action again and
   * aborts the run at the first denial, reporting it `cancelled`. Every
   * check after the abort, and every check without an enforcement point,
   * denies with `check_failed`. Never throws.
   *
   * `callId` is the ID of the tool call that the check is for, which the
   * tool dispatcher makes before the check and passes beside the request
   * (#36, Project Manager decision of 2026-12-23); it is neither part of
   * the request nor of the held action. The enforcement point writes it in
   * the record of an allowed shell start, and denies such a start without
   * a valid one (`record_failed`). A check that no tool call makes, such as
   * the executor's own check of `provider.use`, passes `undefined`. The
   * argument is required, so that a wrapper which drops it does not
   * compile.
   */
  readonly check: (
    request: unknown,
    callId: string | undefined,
  ) => RunActionCheck;
  /**
   * Decides one request of the run's agent with the enforcement point
   * without acting on it: whether the capability is granted at all, which a
   * provider adapter asks to decide which tools to offer a model (#36,
   * Project Manager decision of 2026-12-15). It decides exactly as `check`
   * does, from the same inputs, but nothing is held, so there is no `end`,
   * and nothing is recorded, because nothing was tried. Never call it
   * before an action or a process start, and never act on the request it
   * answers: the action's own `check` is what allows it. Every offering
   * after the abort, and every one without an enforcement point, denies
   * with `check_failed`. Never throws.
   */
  readonly offer: (request: unknown) => RunActionOffer;
}

/**
 * Runs one run of its provider kind.
 *
 * `start` begins the work and settles once it is over: `completed`, or
 * `failed` with a reason code. A rejection counts as `failed` with
 * `executor_failed`. The supervisor starts at most one run of an agent at a
 * time and never starts an agent's next run before the promise of its
 * previous one settled, also after an abort.
 *
 * On abort (`execution.signal`), the executor stops at once (decision of
 * 2026-11-19 on #55): it kills the process tree of every process that it
 * started, aborts the provider calls in flight, starts nothing more, and
 * then settles its promise promptly, with any outcome. The supervisor has
 * already reported the run (or the server already finished it), so the
 * outcome after an abort is ignored. An adapter must settle promptly after
 * an abort: one that never settles keeps its agent's next run waiting until
 * the app quits, and after `RUN_SUPERVISOR_ABORT_WATCHDOG_MS` (30 seconds)
 * the supervisor logs it once, with no ID.
 *
 * Before each action and each process start, the executor calls
 * `execution.check`, and acts only when it is allowed.
 */
export interface RunExecutor {
  readonly start: (execution: RunExecution) => Promise<RunExecutionOutcome>;
}

/** The executors of this device, keyed by provider kind. Frozen. */
export interface RunExecutorRegistry {
  /** The executor for `kind`, or null without one. */
  readonly get: (kind: ProviderKind) => RunExecutor | null;
  /** The provider kinds that have an executor. */
  readonly kinds: () => readonly ProviderKind[];
}

export function createRunExecutorRegistry(
  executors: Readonly<Partial<Record<ProviderKind, RunExecutor>>>,
): RunExecutorRegistry {
  const held = new Map<ProviderKind, RunExecutor>();
  for (const [kind, executor] of Object.entries(executors) as [
    ProviderKind,
    RunExecutor | undefined,
  ][]) {
    if (executor !== undefined) {
      held.set(kind, executor);
    }
  }
  const kinds = Object.freeze([...held.keys()]);
  return Object.freeze({
    get: (kind: ProviderKind) => held.get(kind) ?? null,
    kinds: () => kinds,
  });
}
