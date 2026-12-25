// The permission enforcement point of the main process (#55, ADR 0015,
// "Rules for the enforcement point"). This is its core: one synchronous
// check that every later tool call and process start of an agent passes
// through, immediately before it acts. The one exception is a call of
// `ask_person`, which reads and changes nothing on the device: no check is
// made for it, and it leaves no record (`ask-person.ts`).
//
// The check owns every input of the decision. The agent and the scope come
// from the run that the caller holds, the grant records from one read of
// the injected grant store, the time from the injected clock, read on every
// call, and the session and this device's identity from their injected
// readers. The request only names the capability: its agent and scope must
// equal the run's, or the check denies. Nothing is cached, and nothing is
// kept between calls.
//
// Every denial of a check, and every allowed start of `terminal.execute`,
// is passed to the injected recorder. `recheck` decides an action that is
// already running again (a held action, after a change of the grants): it
// decides exactly like `check` and records its denials, but it records no
// start, because nothing starts (#55, review of #348 on #35; accepted by the
// Project Manager on 2026-11-25). `offer` decides a request that nothing is
// about to take: whether a provider adapter may offer the tool of a
// capability to a model at all (#36, Project Manager decision of
// 2026-12-15). It decides exactly like `check` and records nothing, neither
// a denial nor a start, because no action is tried: a probe of what to offer
// would otherwise leave a `denied` record that cannot be told from the one
// an attempted write or push leaves, and a run that holds nothing would
// write up to one such line per capability per request into the same
// rotating series as the real denials. A record holds IDs, a capability
// name, a reason from a closed list, and a time, never a path, a command, or
// a value that the requester sent.
//
// The record of an allowed start also holds the ID of the tool call that
// the start is for (`callId`; #36, Project Manager decision of 2026-12-23),
// so that a reader matches it to the call's action and result lines. The
// tool dispatcher makes that ID before the check and passes it to `check`
// as an argument of its own, beside the request, so the request that is
// decided, compared, offered, and checked again stays the same. Only an
// allowed start of `terminal.execute` uses it: without an ID of
// `TOOL_CALL_ID_PATTERN` its record cannot be written, so the start is
// denied with `record_failed`, as when the recorder fails. A denial never
// holds a call ID, also when one was passed: a denied call writes only its
// denial, and checks that no tool call makes, such as the check of
// `provider.use` before a run starts and a re-check, write denials of the
// same kind.
//
// Not in this module: the grant store and the freshness of its records
// (`grant-store.ts`; P-76), the wiring into a tool and the IPC, and stopping
// work that runs when a grant becomes inactive or the sign-in ends.
import {
  AgentIdSchema,
  type AgentId,
  type Capability,
  DeviceIdSchema,
  type DeviceId,
  ProviderConnectionIdSchema,
  type ProviderConnectionId,
  RepositoryIdSchema,
  type RepositoryId,
  RunIdSchema,
  type RunId,
  UtcTimestampSchema,
} from "@mymandev/protocol";
import {
  CAPABILITY_SCOPE,
  type GrantRecord,
  hasGrant,
  type PermissionRequest,
  PermissionRequestSchema,
} from "@mymandev/permissions";
import * as z from "zod";
import type { DeviceSessionState } from "../session/session.ts";
import type { ContextWalkRecord } from "./context-walk-record.ts";
import type { ToolActionRecord } from "./tool-action-record.ts";
import {
  TOOL_CALL_ID_PATTERN,
  type ToolCallRecord,
} from "./tool-call-record.ts";

/**
 * Why a check denied, a closed list:
 *
 * - `run_invalid`: the run that the caller passed is malformed.
 * - `request_invalid`: the request does not parse with
 *   `PermissionRequestSchema`, or it is not plain data.
 * - `no_scope`: the run has no scope of the capability's kind, for example
 *   `terminal.execute` in a run without a repository.
 * - `request_mismatch`: the request names another agent or another scope
 *   than the run.
 * - `device_unknown`: this device's identity is not known.
 * - `not_this_device`: the run's agent is hosted on another device.
 * - `signed_out`: the person signed out on this device (P-65).
 * - `sign_in_invalid`: the device is not signed in for another reason, the
 *   session names another device, or the sign-in has expired.
 * - `store_unusable`: the grant store cannot give one consistent read.
 * - `clock_invalid`: the clock gave no valid time.
 * - `no_grant`: no active grant gives exactly this capability to the agent
 *   on exactly this scope (`hasGrant`).
 * - `record_failed`: an allowed start of `terminal.execute` could not be
 *   recorded: the recorder did not take its record, or the check was given
 *   no call ID of `TOOL_CALL_ID_PATTERN` to write in it.
 * - `check_failed`: the check failed in another way.
 */
export const ENFORCEMENT_DENIAL_REASONS = Object.freeze([
  "run_invalid",
  "request_invalid",
  "no_scope",
  "request_mismatch",
  "device_unknown",
  "not_this_device",
  "signed_out",
  "sign_in_invalid",
  "store_unusable",
  "clock_invalid",
  "no_grant",
  "record_failed",
  "check_failed",
] as const);
export type EnforcementDenialReason =
  (typeof ENFORCEMENT_DENIAL_REASONS)[number];

/**
 * The run that the caller holds, as the caller knows it: never from the
 * requester, a message between processes, or the network.
 *
 * - `hostDeviceId`: the host device of the run's agent.
 * - `repositoryId`: the run's repository, or null for a run without one.
 * - `providerConnectionId`: the provider connection that the run uses, or
 *   null. The caller resolves it only from this device's own store
 *   (ADR 0015, P-82).
 */
export interface HeldRun {
  readonly runId: RunId;
  readonly agentId: AgentId;
  readonly hostDeviceId: DeviceId;
  readonly repositoryId: RepositoryId | null;
  readonly providerConnectionId: ProviderConnectionId | null;
}

const HeldRunSchema = z.object({
  runId: RunIdSchema,
  agentId: AgentIdSchema,
  hostDeviceId: DeviceIdSchema,
  repositoryId: RepositoryIdSchema.nullable(),
  providerConnectionId: ProviderConnectionIdSchema.nullable(),
});

/**
 * One read of the grant store. `usable` is true only when `records` is one
 * consistent read of the store (ADR 0015, P-76); an unusable read carries
 * no records.
 */
export interface GrantStoreRead {
  readonly usable: boolean;
  readonly records: readonly GrantRecord[];
}

/** The grant store of this device. The check reads it at most once. */
export interface GrantStore {
  read(): GrantStoreRead;
}

/** A denied check. */
export interface DenialRecord {
  readonly kind: "denied";
  readonly reason: EnforcementDenialReason;
  /** The requested capability, or null when the request is malformed. */
  readonly capability: Capability | null;
  /** The run's IDs, or null when the run is malformed. */
  readonly runId: RunId | null;
  readonly agentId: AgentId | null;
  readonly repositoryId: RepositoryId | null;
  readonly providerConnectionId: ProviderConnectionId | null;
  /** The time of the check, or null when the clock gave no valid time. */
  readonly at: string | null;
}

/** An allowed start of `terminal.execute` (ADR 0015, P-70). */
export interface ShellStartRecord {
  readonly kind: "shell_start_allowed";
  /**
   * The ID of the tool call that the start is for (`TOOL_CALL_ID_PATTERN`
   * of `tool-call-record.ts`; #36, Project Manager decision of 2026-12-23),
   * which the dispatcher made before the check and passed to it. The
   * `tool_action_started` and `tool_call_allowed` records of the same call
   * hold the same ID, so a reader matches the start to its call by it,
   * also for two starts of one run at once.
   */
  readonly callId: string;
  readonly runId: RunId;
  readonly agentId: AgentId;
  readonly repositoryId: RepositoryId;
  /** The time that the check used. */
  readonly at: string;
}

/**
 * What the recorder takes: what the check records (IDs, closed vocabularies,
 * and times only), the record of an allowed tool call that the tool
 * dispatcher makes (`ToolCallRecord`, #37, Project Manager decision of
 * 2026-11-26), which also holds a path relative to the repository, the
 * record of an action that the dispatcher is about to take
 * (`ToolActionRecord`, #36 and #37, Project Manager decision of
 * 2026-12-07), which also holds the subject that the action acts on, and the
 * record of the walk of a run's context that the context builder makes
 * (`ContextWalkRecord`, #366), which also holds two counts and a flag.
 */
export type EnforcementRecord =
  | DenialRecord
  | ShellStartRecord
  | ToolCallRecord
  | ToolActionRecord
  | ContextWalkRecord;

/**
 * Receives every record. A record is frozen.
 *
 * `record` is synchronous: it returns `undefined` once it took the record,
 * and throws when it cannot. Any other result, a promise among them, counts
 * as not taken, so an allowed start of `terminal.execute` is then denied,
 * and an action that a tool is about to take is refused before it runs.
 */
export interface EnforcementRecorder {
  record(entry: EnforcementRecord): undefined;
}

export interface PermissionEnforcementDependencies {
  /** The wall clock, read on every check. */
  readonly now: () => Date;
  readonly grantStore: GrantStore;
  /** The current state of the device session. */
  readonly sessionState: () => DeviceSessionState;
  /** The ID of this device, or null when it is not known. */
  readonly thisDevice: () => DeviceId | null;
  readonly recorder: EnforcementRecorder;
}

/**
 * The decision of one check. An allowed decision carries the request that
 * was checked, built from the run: act only on it, never on the raw
 * request. A denial stops the action; never retry with a looser request.
 */
export type EnforcementDecision =
  | { readonly allowed: true; readonly request: PermissionRequest }
  | { readonly allowed: false; readonly reason: EnforcementDenialReason };

export interface PermissionEnforcement {
  /**
   * Checks one request of the run's agent immediately before the action or
   * process start. It never throws: every failure denies.
   *
   * `callId` is the ID of the tool call that the check is for
   * (`TOOL_CALL_ID_PATTERN`), which the tool dispatcher makes before the
   * check; it is not part of the request. An allowed start of
   * `terminal.execute` writes it in its `shell_start_allowed` record, and
   * without a valid one that record cannot be written, so the start is
   * denied with `record_failed`. Every other check ignores it, and a denial
   * never records it. A check that no tool call makes, such as an
   * executor's check of `provider.use`, passes `undefined`. The argument
   * is required, so that a wrapper which drops it does not compile.
   */
  check(
    run: HeldRun,
    request: unknown,
    callId: string | undefined,
  ): EnforcementDecision;
  /**
   * Checks again a request whose action already runs, for example after a
   * change of the grants. It decides exactly like `check` and records every
   * denial, but an allowed `terminal.execute` records no shell start, since
   * no shell starts, so it is never denied with `record_failed`. Never
   * call it before an action or a process start. It never throws.
   */
  recheck(run: HeldRun, request: unknown): EnforcementDecision;
  /**
   * Decides a request that nothing is about to take, so that a caller can
   * ask whether a capability is granted at all: a provider adapter asks it
   * to decide which tools to offer a model (#36, Project Manager decision of
   * 2026-12-15). It decides exactly like `check`, from the same inputs and
   * with the same closed list of reasons, and records nothing: no denial,
   * because nothing was tried, and no shell start, because nothing starts,
   * so an allowed `terminal.execute` is never denied with `record_failed`.
   * Never call it before an action or a process start, and never act on its
   * allowed request: the action's own `check` is what allows it. It never
   * throws.
   */
  offer(run: HeldRun, request: unknown): EnforcementDecision;
}

/**
 * Why a request is decided: before an action (`start`), again while it runs
 * (`recheck`), or to decide what to offer, with no action behind it
 * (`offer`, which records nothing).
 */
type CheckPurpose = "start" | "recheck" | "offer";

/** Marks a value that could not be read or is not valid. */
const INVALID: unique symbol = Symbol("invalid");

/**
 * Whether the value is the ID of a tool call, exactly of
 * `TOOL_CALL_ID_PATTERN`. Only a primitive string can be one, so nothing of
 * the value is read but its type and its text.
 */
function isCallId(value: unknown): value is string {
  return typeof value === "string" && TOOL_CALL_ID_PATTERN.test(value);
}

/** `fn()`, or `INVALID` when it throws. */
function attempt<T>(fn: () => T): T | typeof INVALID {
  try {
    return fn();
  } catch {
    return INVALID;
  }
}

/** An object without a prototype that holds only plain own data. */
type PlainObject = Record<string, unknown>;

/**
 * A copy of the value's own enumerable data properties, each read once, in
 * an object without a prototype, or `INVALID` when the value is not a
 * non-array object, has an accessor, or cannot be read (a revoked proxy, a
 * trap that throws). A missing field is then never filled from a prototype,
 * and the copy is what is checked. One level only; it never throws.
 */
function plainObject(value: unknown): PlainObject | typeof INVALID {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return INVALID;
    }
    const copy: PlainObject = Object.create(null);
    for (const key of Object.keys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !Object.hasOwn(descriptor, "value")) {
        return INVALID;
      }
      copy[key] = descriptor.value;
    }
    return copy;
  } catch {
    return INVALID;
  }
}

/**
 * The deepest object in a grant record: the record (0), the grant and the
 * facts (1), and each fact (2).
 */
const MAX_RECORD_DEPTH = 2;

/**
 * A deep copy of plain own data, as `plainObject` at every level, or
 * `INVALID` when any object in it is not plain data or is deeper than a
 * grant record. The depth bound also stops a cycle.
 */
function plainRecord(value: unknown, depth = 0): unknown {
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if (depth > MAX_RECORD_DEPTH) {
    return INVALID;
  }
  const copy = plainObject(value);
  if (copy === INVALID) {
    return INVALID;
  }
  for (const key of Object.keys(copy)) {
    const child = plainRecord(copy[key], depth + 1);
    if (child === INVALID) {
      return INVALID;
    }
    copy[key] = child;
  }
  return copy;
}

/**
 * Plain copies of the records of a store read, or `INVALID` when the list
 * is not an array, or its length or an element is not plain data, a hole
 * included. It never throws.
 */
function plainRecords(list: unknown): unknown[] | typeof INVALID {
  try {
    if (!Array.isArray(list)) {
      return INVALID;
    }
    const lengthDescriptor = Object.getOwnPropertyDescriptor(list, "length");
    const length: unknown = lengthDescriptor?.value;
    if (typeof length !== "number" || !Number.isSafeInteger(length)) {
      return INVALID;
    }
    const copies: unknown[] = [];
    for (let index = 0; index < length; index += 1) {
      const element = Object.getOwnPropertyDescriptor(list, index);
      if (element === undefined || !Object.hasOwn(element, "value")) {
        return INVALID;
      }
      const copy = plainRecord(element.value);
      if (copy === INVALID) {
        return INVALID;
      }
      copies.push(copy);
    }
    return copies;
  } catch {
    return INVALID;
  }
}

/** The value as a plain copy made by `plainRecord`, or null. */
function asCopy(value: unknown): PlainObject | null {
  return typeof value === "object" && value !== null
    ? (value as PlainObject)
    : null;
}

/**
 * Whether a plain record's facts put its agent, and its provider
 * connection if it has one, on this device. `hasGrant` only checks that the
 * facts agree with each other; this binds them to this device.
 */
function hostedHere(record: unknown, device: DeviceId): boolean {
  const facts = asCopy(asCopy(record)?.facts);
  const agent = asCopy(facts?.agent);
  if (facts === null || agent === null || agent.hostDeviceId !== device) {
    return false;
  }
  const connection = facts.providerConnection;
  return connection === null || asCopy(connection)?.hostDeviceId === device;
}

/** The time in milliseconds of a genuine, valid Date, or `INVALID`. */
function validTime(now: unknown): number | typeof INVALID {
  const ms = attempt(() => Date.prototype.getTime.call(now));
  return typeof ms === "number" && Number.isFinite(ms) ? ms : INVALID;
}

/**
 * The request that the check decides on: the run's agent, the capability,
 * and the run's scope of the capability's kind. Null when the run has no
 * such scope.
 */
function runRequest(
  run: HeldRun,
  capability: Capability,
): PermissionRequest | null {
  const kind = CAPABILITY_SCOPE[capability];
  let scope:
    | { repositoryId: RepositoryId }
    | {
        providerConnectionId: ProviderConnectionId;
      }
    | null;
  switch (kind) {
    case "repository":
      scope =
        run.repositoryId === null ? null : { repositoryId: run.repositoryId };
      break;
    case "provider_connection":
      scope =
        run.providerConnectionId === null
          ? null
          : { providerConnectionId: run.providerConnectionId };
      break;
    default: {
      // A new scope kind does not compile until it is handled here.
      const unknownKind: never = kind;
      return unknownKind;
    }
  }
  if (scope === null) {
    return null;
  }
  const parsed = PermissionRequestSchema.safeParse({
    agentId: run.agentId,
    capability,
    ...scope,
  });
  return parsed.success ? parsed.data : null;
}

/**
 * Whether the parsed request names the same agent and scope as `checked`.
 * Only own properties count, as in `sameScope` of `@mymandev/permissions`:
 * both are parsed copies with an ordinary prototype, so a scope key that
 * both inherit from a polluted `Object.prototype` is missing here, and it
 * never makes a request for another scope equal to the run's.
 */
function sameRequest(
  parsed: PermissionRequest,
  checked: PermissionRequest,
): boolean {
  if (parsed.agentId !== checked.agentId) {
    return false;
  }
  if ("repositoryId" in checked && Object.hasOwn(checked, "repositoryId")) {
    return (
      "repositoryId" in parsed &&
      Object.hasOwn(parsed, "repositoryId") &&
      parsed.repositoryId === checked.repositoryId
    );
  }
  return (
    "providerConnectionId" in checked &&
    Object.hasOwn(checked, "providerConnectionId") &&
    "providerConnectionId" in parsed &&
    Object.hasOwn(parsed, "providerConnectionId") &&
    parsed.providerConnectionId === checked.providerConnectionId
  );
}

/**
 * The signed-in account of this device as a plain copy, or the denial
 * reason. The state and the account are each read once, as plain own data.
 * Only `signed_in` for this device passes; the expiry is checked against
 * the clock later.
 */
function signedInAccount(
  state: unknown,
  device: DeviceId,
): PlainObject | EnforcementDenialReason {
  const plainState = plainObject(state);
  if (plainState === INVALID) {
    return "sign_in_invalid";
  }
  if (plainState.kind === "signed_out" || plainState.signedOut === true) {
    return "signed_out";
  }
  if (plainState.kind !== "signed_in") {
    return "sign_in_invalid";
  }
  const account = plainObject(plainState.account);
  if (account === INVALID || account.deviceId !== device) {
    return "sign_in_invalid";
  }
  return account;
}

/**
 * Handles the rejection of a thenable, so that a recorder that returned a
 * promise leaves no unhandled rejection. It never throws.
 */
function settleQuietly(value: unknown): void {
  attempt(() => {
    if (
      (typeof value === "object" && value !== null) ||
      typeof value === "function"
    ) {
      const then: unknown = (value as { then?: unknown }).then;
      if (typeof then === "function") {
        then.call(value, undefined, () => undefined);
      }
    }
  });
}

/**
 * Creates the enforcement point. The dependencies are taken once, here, so
 * that changing the object afterwards changes nothing.
 */
export function createPermissionEnforcement(
  dependencies: PermissionEnforcementDependencies,
): PermissionEnforcement {
  const { now, grantStore, sessionState, thisDevice, recorder } = dependencies;

  /**
   * Passes a frozen record to the recorder. True only when the recorder
   * returned `undefined`; a promise or any other result is not taken.
   */
  function record(entry: EnforcementRecord): boolean {
    const result: unknown = attempt(() =>
      recorder.record(Object.freeze(entry)),
    );
    if (result === undefined) {
      return true;
    }
    settleQuietly(result);
    return false;
  }

  /** The time as an ISO string, read from the clock now, or null. */
  function timeNow(): string | null {
    const ms = validTime(attempt(now));
    return ms === INVALID ? null : new Date(ms).toISOString();
  }

  function decide(
    heldRun: HeldRun,
    request: unknown,
    purpose: CheckPurpose,
    callId?: unknown,
  ): EnforcementDecision {
    // Each step below names what it learned, so that the denial record holds
    // what is known and nothing that the requester sent.
    let run: HeldRun | null = null;
    let capability: Capability | null = null;
    // The time of the decision, once the clock was read for it.
    let at: string | null | undefined;

    const deny = (reason: EnforcementDenialReason): EnforcementDecision => {
      // An offering has no action behind it, so its denial is not recorded:
      // nothing was tried, and a probe must not leave the line that an
      // attempted write, commit, or push leaves (decision of 2026-12-15).
      if (purpose === "offer") {
        return Object.freeze({ allowed: false, reason });
      }
      // A denial that the recorder does not take is dropped; it still denies.
      record({
        kind: "denied",
        reason,
        capability,
        runId: run?.runId ?? null,
        agentId: run?.agentId ?? null,
        repositoryId: run?.repositoryId ?? null,
        providerConnectionId: run?.providerConnectionId ?? null,
        // The clock is read once per check: here only when the check did not
        // read it yet.
        at: at === undefined ? timeNow() : at,
      });
      return Object.freeze({ allowed: false, reason });
    };

    try {
      // Only the parsed copy of the run is used from here on.
      const plainRun = plainObject(heldRun);
      const parsedRun =
        plainRun === INVALID
          ? INVALID
          : attempt(() => HeldRunSchema.safeParse(plainRun));
      if (parsedRun === INVALID || !parsedRun.success) {
        return deny("run_invalid");
      }
      run = parsedRun.data;

      const plain = plainObject(request);
      const parsedRequest =
        plain === INVALID
          ? INVALID
          : attempt(() => PermissionRequestSchema.safeParse(plain));
      if (parsedRequest === INVALID || !parsedRequest.success) {
        return deny("request_invalid");
      }
      capability = parsedRequest.data.capability;

      // The shell is never offered. No adapter needs to ask whether to list a
      // tool of `terminal.execute`: the shell tool asks for a start, which is
      // what writes the record of it. An offering records nothing, so a
      // caller that reached for `offer` where it needed `check` would start a
      // process that nothing on the device remembers. Refusing it here makes
      // that mistake impossible rather than merely unused (Project Manager
      // decision of 2026-12-16). The reason says the request is not one this
      // entry point takes; it reaches the caller only, since an offering's
      // denial is not recorded.
      if (purpose === "offer" && capability === "terminal.execute") {
        return deny("request_invalid");
      }

      // The agent and the scope come from the run, never from the request.
      const checked = runRequest(run, capability);
      if (checked === null) {
        return deny("no_scope");
      }
      if (!sameRequest(parsedRequest.data, checked)) {
        return deny("request_mismatch");
      }

      const device = attempt(() => DeviceIdSchema.safeParse(thisDevice()));
      if (device === INVALID || !device.success) {
        return deny("device_unknown");
      }
      if (run.hostDeviceId !== device.data) {
        return deny("not_this_device");
      }

      const state = attempt(sessionState);
      const account =
        state === INVALID
          ? "sign_in_invalid"
          : signedInAccount(state, device.data);
      if (typeof account === "string") {
        return deny(account);
      }
      const signInExpiresAt = attempt(() =>
        UtcTimestampSchema.safeParse(account.signInExpiresAt),
      );

      // One read of the store per check, read as plain own data.
      const answer = plainObject(attempt(() => grantStore.read()));
      if (answer === INVALID || answer.usable !== true) {
        return deny("store_unusable");
      }
      const records = plainRecords(answer.records);
      if (records === INVALID) {
        return deny("store_unusable");
      }
      // Only records whose facts put the agent on this device count.
      const hostedRecords = records.filter((entry) =>
        hostedHere(entry, device.data),
      );

      // The clock, read immediately before `hasGrant`.
      const nowMs = validTime(attempt(now));
      if (nowMs === INVALID) {
        at = null;
        return deny("clock_invalid");
      }
      const decisionTime = new Date(nowMs);
      at = decisionTime.toISOString();

      // Expiry is half-open, as for grants: at the end, the sign-in is over.
      if (
        signInExpiresAt === INVALID ||
        !signInExpiresAt.success ||
        !(nowMs < Date.parse(signInExpiresAt.data))
      ) {
        return deny("sign_in_invalid");
      }

      // `hasGrant` parses every record; the copies are plain data.
      if (
        !hasGrant(
          hostedRecords as readonly unknown[] as readonly GrantRecord[],
          checked,
          decisionTime,
        )
      ) {
        return deny("no_grant");
      }

      if (checked.capability === "terminal.execute" && purpose === "start") {
        // The start's record holds the ID of the call that it is for (#36,
        // decision of 2026-12-23). Without a valid ID the record cannot be
        // written, so the start is denied as when the recorder fails, and
        // the recorder never sees a start without one. The denial holds no
        // ID.
        const recorded =
          isCallId(callId) &&
          record({
            kind: "shell_start_allowed",
            callId,
            runId: run.runId,
            agentId: run.agentId,
            repositoryId: checked.repositoryId,
            at,
          });
        if (!recorded) {
          return deny("record_failed");
        }
      }
      return Object.freeze({
        allowed: true,
        request: Object.freeze(checked),
      });
    } catch {
      // Not reachable: every dependency call and every read of an input is
      // wrapped above. It stays so that a future change fails closed.
      return deny("check_failed");
    }
  }

  return Object.freeze({
    check: (heldRun: HeldRun, request: unknown, callId: string | undefined) =>
      decide(heldRun, request, "start", callId),
    recheck: (heldRun: HeldRun, request: unknown) =>
      decide(heldRun, request, "recheck"),
    offer: (heldRun: HeldRun, request: unknown) =>
      decide(heldRun, request, "offer"),
  });
}
