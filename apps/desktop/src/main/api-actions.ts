// The writes of the workspace screens of #95 that the main process may send
// to the API (the Project Manager's decision D1 of 2026-11-06), and the
// registration and removal of a project's repositories (#286), granting
// and revoking an agent's capabilities (#342), registering and removing
// a provider connection of this device (#32, #295), requesting a run
// of an agent from the project chat (#35), creating an agent on this
// device (#294), posting a run's answer as its agent's chat message
// (#30), and storing a run's question and a person's answer to it (#43):
// a frozen
// allowlist of `POST` routes, each with its path parameters, the protocol's
// request schema or none, and the protocol's answer schema or `empty` for a
// `204`. The account service sends them with the device session
// (`sendWorkspaceAction`). The renderer reaches each action through a strict
// IPC channel of its own, except `postRunAnswer` and `createDecision`, which
// only a run sends. The device actions are not here: they are fixed functions
// of the session, as sign-out and removal are.
//
// D2: an invitation code travels only in the body of a preview or an accept,
// as the text that the person pasted, and in the answer of a create, which
// goes back to the caller once. Nothing here keeps, logs, or repeats it: a
// refusal names a fixed reason only.
import {
  type AcceptInvitationRequest,
  AGENT_ROUTES,
  type AgentId,
  AgentIdSchema,
  type AnswerDecisionRequest,
  AnswerDecisionRequestSchema,
  type AnswerDecisionResponse,
  AnswerDecisionResponseSchema,
  AcceptInvitationRequestSchema,
  type AcceptInvitationResponse,
  AcceptInvitationResponseSchema,
  type ApiErrorCode,
  type ApiRoute,
  type ApproveJoinRequestRequest,
  ApproveJoinRequestRequestSchema,
  type ApproveJoinRequestResponse,
  ApproveJoinRequestResponseSchema,
  type CreateAgentRequest,
  CreateAgentRequestSchema,
  type CreateAgentResponse,
  CreateAgentResponseSchema,
  type CreateDecisionRequest,
  CreateDecisionRequestSchema,
  type CreateDecisionResponse,
  CreateDecisionResponseSchema,
  type CreateInvitationRequest,
  CreateInvitationRequestSchema,
  type CreateInvitationResponse,
  CreateInvitationResponseSchema,
  type CreateJoinRequestRequest,
  CreateJoinRequestRequestSchema,
  type CreateJoinRequestResponse,
  CreateJoinRequestResponseSchema,
  CreateProjectRequestSchema,
  type CreateProjectResponse,
  CreateProjectResponseSchema,
  type CreateRunRequest,
  CreateRunRequestSchema,
  type CreateRunResponse,
  type PostRunAnswerRequest,
  PostRunAnswerRequestSchema,
  type PostRunAnswerResponse,
  PostRunAnswerResponseSchema,
  CreateRunResponseSchema,
  type CreateWorkspaceRequest,
  CreateWorkspaceRequestSchema,
  type CreateWorkspaceResponse,
  CreateWorkspaceResponseSchema,
  DECISION_ROUTES,
  type DecisionId,
  DecisionIdSchema,
  type DefineMemberRequest,
  DefineMemberRequestSchema,
  type DefineMemberResponse,
  DefineMemberResponseSchema,
  GRANT_ROUTES,
  type GrantCapabilityRequest,
  GrantCapabilityRequestSchema,
  type GrantCapabilityResponse,
  GrantCapabilityResponseSchema,
  type InvitationId,
  InvitationIdSchema,
  type JoinRequestId,
  JoinRequestIdSchema,
  MEMBERSHIP_ROUTES,
  type MemberId,
  MemberIdSchema,
  type OfferOwnershipRequest,
  OfferOwnershipRequestSchema,
  type PermissionGrantId,
  PermissionGrantIdSchema,
  type PreviewInvitationRequest,
  PROVIDER_CONNECTION_ROUTES,
  type ProviderConnectionId,
  ProviderConnectionIdSchema,
  PreviewInvitationRequestSchema,
  type PreviewInvitationResponse,
  PreviewInvitationResponseSchema,
  type ProjectId,
  ProjectIdSchema,
  PROJECT_ROUTES,
  RegisterRepositoryRequestSchema,
  type RegisterRepositoryResponse,
  RegisterRepositoryResponseSchema,
  type RegisterProviderConnectionRequest,
  RegisterProviderConnectionRequestSchema,
  type RegisterProviderConnectionResponse,
  RegisterProviderConnectionResponseSchema,
  type RenameMemberRequest,
  RenameMemberRequestSchema,
  REPOSITORY_ROUTES,
  type RepositoryId,
  RepositoryIdSchema,
  RUN_ROUTES,
  type RunId,
  RunIdSchema,
  type WorkspaceId,
  WorkspaceIdSchema,
} from "@mymandev/protocol";
import type * as z from "zod";
import type { AuthorizedRequest, SessionFailure } from "./session/session.ts";

/**
 * The schema of each path parameter: every one is an ID, checked as a
 * lowercase UUIDv7 before it enters a path.
 */
const PATH_PARAMS = Object.freeze({
  workspaceId: WorkspaceIdSchema,
  memberId: MemberIdSchema,
  invitationId: InvitationIdSchema,
  joinRequestId: JoinRequestIdSchema,
  projectId: ProjectIdSchema,
  repositoryId: RepositoryIdSchema,
  agentId: AgentIdSchema,
  grantId: PermissionGrantIdSchema,
  providerConnectionId: ProviderConnectionIdSchema,
  runId: RunIdSchema,
  decisionId: DecisionIdSchema,
});
export type WorkspaceActionParam = keyof typeof PATH_PARAMS;

interface WorkspaceAction {
  readonly route: ApiRoute;
  /** The names of the route's path parameters, in order. */
  readonly params: readonly WorkspaceActionParam[];
  /** The protocol's request schema, or null for a route without a body. */
  readonly body: z.ZodType | null;
  /** The schema of the `200` answer, or `empty` for a `204` without a body. */
  readonly answer: z.ZodType | "empty";
}

function action(
  route: ApiRoute,
  params: readonly WorkspaceActionParam[],
  body: z.ZodType | null,
  answer: z.ZodType | "empty",
): WorkspaceAction {
  return Object.freeze({
    route,
    params: Object.freeze([...params]),
    body,
    answer,
  });
}

const M = MEMBERSHIP_ROUTES;

/**
 * The allowlist, named as the protocol names each route. Every answer is
 * small, so the default answer cap of the session holds it. Removing a
 * person, claimed or unclaimed, is one route; the API checks who may remove
 * whom.
 */
export const WORKSPACE_ACTIONS = Object.freeze({
  /** `POST /workspaces`: creates a workspace with the caller as its owner. */
  createWorkspace: action(
    M.createWorkspace,
    [],
    CreateWorkspaceRequestSchema,
    CreateWorkspaceResponseSchema,
  ),
  /** Defines an unclaimed person. */
  defineMember: action(
    M.defineMember,
    ["workspaceId"],
    DefineMemberRequestSchema,
    DefineMemberResponseSchema,
  ),
  /** Renames the caller's own person or an unclaimed person. */
  renameMember: action(
    M.renameMember,
    ["workspaceId", "memberId"],
    RenameMemberRequestSchema,
    "empty",
  ),
  /** Removes a person, unclaimed or claimed. */
  removeMember: action(
    M.removeMember,
    ["workspaceId", "memberId"],
    null,
    "empty",
  ),
  promoteMember: action(
    M.promoteMember,
    ["workspaceId", "memberId"],
    null,
    "empty",
  ),
  demoteMember: action(
    M.demoteMember,
    ["workspaceId", "memberId"],
    null,
    "empty",
  ),
  leaveWorkspace: action(M.leaveWorkspace, ["workspaceId"], null, "empty"),
  offerOwnership: action(
    M.offerOwnership,
    ["workspaceId"],
    OfferOwnershipRequestSchema,
    "empty",
  ),
  acceptOwnershipOffer: action(
    M.acceptOwnershipOffer,
    ["workspaceId"],
    null,
    "empty",
  ),
  withdrawOwnershipOffer: action(
    M.withdrawOwnershipOffer,
    ["workspaceId"],
    null,
    "empty",
  ),
  /** Its answer carries the invitation code once (D2). */
  createInvitation: action(
    M.createInvitation,
    ["workspaceId"],
    CreateInvitationRequestSchema,
    CreateInvitationResponseSchema,
  ),
  revokeInvitation: action(
    M.revokeInvitation,
    ["workspaceId", "invitationId"],
    null,
    "empty",
  ),
  /** The pasted code goes in the body only (D2). */
  previewInvitation: action(
    M.previewInvitation,
    [],
    PreviewInvitationRequestSchema,
    PreviewInvitationResponseSchema,
  ),
  /** The pasted code goes in the body only (D2). */
  acceptInvitation: action(
    M.acceptInvitation,
    [],
    AcceptInvitationRequestSchema,
    AcceptInvitationResponseSchema,
  ),
  createJoinRequest: action(
    M.createJoinRequest,
    [],
    CreateJoinRequestRequestSchema,
    CreateJoinRequestResponseSchema,
  ),
  withdrawJoinRequest: action(
    M.withdrawJoinRequest,
    ["joinRequestId"],
    null,
    "empty",
  ),
  /** With an optional display name that replaces the requested one. */
  approveJoinRequest: action(
    M.approveJoinRequest,
    ["workspaceId", "joinRequestId"],
    ApproveJoinRequestRequestSchema,
    ApproveJoinRequestResponseSchema,
  ),
  denyJoinRequest: action(
    M.denyJoinRequest,
    ["workspaceId", "joinRequestId"],
    null,
    "empty",
  ),
  denyAllJoinRequests: action(
    M.denyAllJoinRequests,
    ["workspaceId"],
    null,
    "empty",
  ),
  blockJoinRequest: action(
    M.blockJoinRequest,
    ["workspaceId", "joinRequestId"],
    null,
    "empty",
  ),
  unblockJoinRequest: action(
    M.unblockJoinRequest,
    ["workspaceId", "joinRequestId"],
    null,
    "empty",
  ),
  pauseJoinRequests: action(
    M.pauseJoinRequests,
    ["workspaceId"],
    null,
    "empty",
  ),
  resumeJoinRequests: action(
    M.resumeJoinRequests,
    ["workspaceId"],
    null,
    "empty",
  ),
  /** D7: project creation stays with #95, next to workspace creation. */
  createProject: action(
    PROJECT_ROUTES.createProject,
    ["workspaceId"],
    CreateProjectRequestSchema,
    CreateProjectResponseSchema,
  ),
  /**
   * Registers a repository in a project (#286): its name only. The body's
   * schema refuses a name with a slash or a backslash, so a folder's path
   * cannot travel as a name, and an extra field such as a path is refused
   * here before anything is sent.
   */
  registerRepository: action(
    REPOSITORY_ROUTES.registerRepository,
    ["projectId"],
    RegisterRepositoryRequestSchema,
    RegisterRepositoryResponseSchema,
  ),
  /** Removes a repository from its project (#286). */
  removeRepository: action(
    REPOSITORY_ROUTES.removeRepository,
    ["projectId", "repositoryId"],
    null,
    "empty",
  ),
  /**
   * Grants one capability on one scope to an agent (#342): the agent's owner,
   * on the agent's host device only. Its answer is the new grant, whole,
   * which names the granting account; it stays in the main process.
   */
  grantCapability: action(
    GRANT_ROUTES.grantCapability,
    ["agentId"],
    GrantCapabilityRequestSchema,
    GrantCapabilityResponseSchema,
  ),
  /** Revokes a grant of an agent (#342): the agent's owner, from any device. */
  revokeGrant: action(
    GRANT_ROUTES.revokeGrant,
    ["agentId", "grantId"],
    null,
    "empty",
  ),
  /**
   * Registers a provider connection of this device (#32, #295): its kind and
   * its label only. The body's schema knows no other key, so a credential,
   * a provider account, or a device sent beside them is refused here before
   * anything is sent. The calling device becomes the host device.
   */
  registerProviderConnection: action(
    PROVIDER_CONNECTION_ROUTES.registerProviderConnection,
    [],
    RegisterProviderConnectionRequestSchema,
    RegisterProviderConnectionResponseSchema,
  ),
  /**
   * Removes a provider connection of this device (#32, #295); the API
   * revokes its `provider.use` grants in the same transaction.
   */
  removeProviderConnection: action(
    PROVIDER_CONNECTION_ROUTES.removeProviderConnection,
    ["providerConnectionId"],
    null,
    "empty",
  ),
  /**
   * Requests a run of an agent of the project (#35; the Project Manager's
   * decisions of 2026-11-14 and 2026-11-25): IDs only, the agent, the
   * provider connection of this device, the caller's own chat message as
   * the input, and an optional repository. The body's schema knows no
   * other key, so a text, a state, or a requester sent beside them is
   * refused here before anything is sent. The request carries no
   * idempotency key: it is never sent again on its own, except for the
   * device session's one retry after a `401` with the API's error body,
   * for the same device and account only (`sendAuthorized`), which is safe
   * because the API authenticates before the handler runs, so such a `401`
   * committed nothing; a `401` without that body is `unknown` and is not
   * sent again. Its failures add
   * the two limits of a run, `run_limit` and `run_daily_limit`
   * (`RUN_CREATION_FAILURES`).
   */
  createRun: action(
    RUN_ROUTES.createRun,
    ["projectId"],
    CreateRunRequestSchema,
    CreateRunResponseSchema,
  ),
  /**
   * Creates an agent in the project (#294; the Project Manager's decisions
   * of 2026-11-20): its name only. The body's schema knows no other key, so
   * a host device, an owner, or a provider kind sent beside it is refused
   * here before anything is sent. The API makes the calling device the
   * agent's host device and the caller's person its owner. Its failures add
   * the project's count limits, `agent_limit`
   * (`AGENT_CREATION_FAILURES`).
   */
  createAgent: action(
    AGENT_ROUTES.createAgent,
    ["projectId"],
    CreateAgentRequestSchema,
    CreateAgentResponseSchema,
  ),
  /**
   * Posts the answer of a running run of this device's agent to the
   * project's chat as the agent's message (#30; a public contract change
   * approved by the Project Manager on 2026-11-27). Only the executor of
   * the run sends it, through `createRunAnswerPoster`
   * (`agents/run-answer.ts`), once: a second answer of a run is refused
   * with `conflict`, so it is never sent again on its own.
   */
  postRunAnswer: action(
    RUN_ROUTES.postRunAnswer,
    ["projectId", "runId"],
    PostRunAnswerRequestSchema,
    PostRunAnswerResponseSchema,
  ),
  /**
   * Stores the question of a running run of this device's agent (#43): its
   * text and its choices. Only the run sends it, through the decision
   * service (`decisions/service.ts`). The body carries a `clientEventId`,
   * with which the server answers the stored question again, so the service
   * may send the same body again after an `unknown`. Its failures add the
   * count limits of the decisions, `decision_limit`
   * (`DECISION_CREATION_FAILURES`).
   */
  createDecision: action(
    DECISION_ROUTES.createDecision,
    ["projectId", "runId"],
    CreateDecisionRequestSchema,
    CreateDecisionResponseSchema,
  ),
  /**
   * Stores a person's answer to an open decision (#43). The API takes it
   * from the agent's owner on the agent's host device only. The body
   * carries a `clientEventId`, as with `createDecision`.
   */
  answerDecision: action(
    DECISION_ROUTES.answerDecision,
    ["projectId", "decisionId"],
    AnswerDecisionRequestSchema,
    AnswerDecisionResponseSchema,
  ),
});
export type WorkspaceActionName = keyof typeof WORKSPACE_ACTIONS;

/** No path parameter. */
type NoParams = Readonly<Record<string, never>>;
type InWorkspace = { readonly workspaceId: WorkspaceId };
type OfMember = InWorkspace & { readonly memberId: MemberId };
type OfJoinRequest = InWorkspace & { readonly joinRequestId: JoinRequestId };

/** The path parameters of each write. */
export interface WorkspaceActionParams {
  readonly createWorkspace: NoParams;
  readonly defineMember: InWorkspace;
  readonly renameMember: OfMember;
  readonly removeMember: OfMember;
  readonly promoteMember: OfMember;
  readonly demoteMember: OfMember;
  readonly leaveWorkspace: InWorkspace;
  readonly offerOwnership: InWorkspace;
  readonly acceptOwnershipOffer: InWorkspace;
  readonly withdrawOwnershipOffer: InWorkspace;
  readonly createInvitation: InWorkspace;
  readonly revokeInvitation: InWorkspace & {
    readonly invitationId: InvitationId;
  };
  readonly previewInvitation: NoParams;
  readonly acceptInvitation: NoParams;
  readonly createJoinRequest: NoParams;
  readonly withdrawJoinRequest: { readonly joinRequestId: JoinRequestId };
  readonly approveJoinRequest: OfJoinRequest;
  readonly denyJoinRequest: OfJoinRequest;
  readonly denyAllJoinRequests: InWorkspace;
  readonly blockJoinRequest: OfJoinRequest;
  readonly unblockJoinRequest: OfJoinRequest;
  readonly pauseJoinRequests: InWorkspace;
  readonly resumeJoinRequests: InWorkspace;
  readonly createProject: InWorkspace;
  readonly registerRepository: { readonly projectId: ProjectId };
  readonly removeRepository: {
    readonly projectId: ProjectId;
    readonly repositoryId: RepositoryId;
  };
  readonly grantCapability: { readonly agentId: AgentId };
  readonly revokeGrant: {
    readonly agentId: AgentId;
    readonly grantId: PermissionGrantId;
  };
  readonly registerProviderConnection: NoParams;
  readonly removeProviderConnection: {
    readonly providerConnectionId: ProviderConnectionId;
  };
  readonly createRun: { readonly projectId: ProjectId };
  readonly createAgent: { readonly projectId: ProjectId };
  readonly postRunAnswer: {
    readonly projectId: ProjectId;
    readonly runId: RunId;
  };
  readonly createDecision: {
    readonly projectId: ProjectId;
    readonly runId: RunId;
  };
  readonly answerDecision: {
    readonly projectId: ProjectId;
    readonly decisionId: DecisionId;
  };
}

/** The body of each write, as the caller passes it; `never` for none. */
export interface WorkspaceActionBody {
  readonly createWorkspace: CreateWorkspaceRequest;
  readonly defineMember: DefineMemberRequest;
  readonly renameMember: RenameMemberRequest;
  readonly removeMember: never;
  readonly promoteMember: never;
  readonly demoteMember: never;
  readonly leaveWorkspace: never;
  readonly offerOwnership: OfferOwnershipRequest;
  readonly acceptOwnershipOffer: never;
  readonly withdrawOwnershipOffer: never;
  readonly createInvitation: CreateInvitationRequest;
  readonly revokeInvitation: never;
  /** The code as pasted; it must match `INVITATION_CODE_PATTERN` exactly. */
  readonly previewInvitation: PreviewInvitationRequest;
  /** The code as pasted; it must match `INVITATION_CODE_PATTERN` exactly. */
  readonly acceptInvitation: AcceptInvitationRequest;
  readonly createJoinRequest: CreateJoinRequestRequest;
  readonly withdrawJoinRequest: never;
  readonly approveJoinRequest: ApproveJoinRequestRequest;
  readonly denyJoinRequest: never;
  readonly denyAllJoinRequests: never;
  readonly blockJoinRequest: never;
  readonly unblockJoinRequest: never;
  readonly pauseJoinRequests: never;
  readonly resumeJoinRequests: never;
  /** The name as typed; it is sent normalized (`normalizeProjectName`). */
  readonly createProject: z.input<typeof CreateProjectRequestSchema>;
  /** The name as typed; it is sent as it is (a label, ADR 0005). */
  readonly registerRepository: z.input<typeof RegisterRepositoryRequestSchema>;
  readonly removeRepository: never;
  readonly grantCapability: GrantCapabilityRequest;
  readonly revokeGrant: never;
  /** The kind and the label only; never a credential (#33). */
  readonly registerProviderConnection: RegisterProviderConnectionRequest;
  readonly removeProviderConnection: never;
  /** IDs only; never a text (#35). */
  readonly createRun: CreateRunRequest;
  readonly createAgent: CreateAgentRequest;
  readonly postRunAnswer: PostRunAnswerRequest;
  /** An agent's text: never keep it in a log. */
  readonly createDecision: CreateDecisionRequest;
  readonly answerDecision: AnswerDecisionRequest;
}

/**
 * The body argument of a write: required for a write with a body, also when
 * every key of it is optional (`approveJoinRequest` takes `{}`), and not
 * allowed for a write without one.
 */
export type WorkspaceActionBodyArgument<N extends WorkspaceActionName> = [
  WorkspaceActionBody[N],
] extends [never]
  ? []
  : [body: WorkspaceActionBody[N]];

/** The answer of each write, as its schema parsed it; null for a `204`. */
export interface WorkspaceActionAnswer {
  readonly createWorkspace: CreateWorkspaceResponse;
  readonly defineMember: DefineMemberResponse;
  readonly renameMember: null;
  readonly removeMember: null;
  readonly promoteMember: null;
  readonly demoteMember: null;
  readonly leaveWorkspace: null;
  readonly offerOwnership: null;
  readonly acceptOwnershipOffer: null;
  readonly withdrawOwnershipOffer: null;
  /** Holds the invitation code: pass it on once, and never keep or log it. */
  readonly createInvitation: CreateInvitationResponse;
  readonly revokeInvitation: null;
  readonly previewInvitation: PreviewInvitationResponse;
  readonly acceptInvitation: AcceptInvitationResponse;
  readonly createJoinRequest: CreateJoinRequestResponse;
  readonly withdrawJoinRequest: null;
  readonly approveJoinRequest: ApproveJoinRequestResponse;
  readonly denyJoinRequest: null;
  readonly denyAllJoinRequests: null;
  readonly blockJoinRequest: null;
  readonly unblockJoinRequest: null;
  readonly pauseJoinRequests: null;
  readonly resumeJoinRequests: null;
  readonly createProject: CreateProjectResponse;
  readonly registerRepository: RegisterRepositoryResponse;
  readonly removeRepository: null;
  readonly grantCapability: GrantCapabilityResponse;
  readonly revokeGrant: null;
  readonly registerProviderConnection: RegisterProviderConnectionResponse;
  readonly removeProviderConnection: null;
  readonly createRun: CreateRunResponse;
  readonly createAgent: CreateAgentResponse;
  readonly postRunAnswer: PostRunAnswerResponse;
  readonly createDecision: CreateDecisionResponse;
  readonly answerDecision: AnswerDecisionResponse;
}

/**
 * The write budget of an installation: at most `writes` writes are sent
 * within any `windowMs`, far below the API's 300 requests a minute, so that
 * even a renderer that misbehaves cannot send writes in a loop. A write over
 * it is refused as `too_soon` without a request. A write counts once the
 * account service hands it to the session, also when the session then sends
 * nothing (for example while signed out, while a removal is pending, without
 * a loaded key or an API origin, or when its token cannot be minted),
 * because the budget also limits the token requests. Only a write that the
 * service refuses itself (`invalid`, `unavailable`, `not_signed_in`, or
 * `too_soon`) does not count. A session's `invalid_request`, which the
 * service also answers as `invalid`, has counted already.
 */
export const WORKSPACE_ACTION_BUDGET = Object.freeze({
  writes: 30,
  windowMs: 60_000,
});

/**
 * The wait after `rate_limited` when the answer held no valid `Retry-After`;
 * the wait of the reads (`RATE_LIMITED_RETRY_MS`) is the same.
 */
export const ACTION_RATE_LIMITED_WAIT_MS = 60_000;

/**
 * The wait after `run_daily_limit` when the answer held no valid
 * `Retry-After` (#35): the whole 24 hours, the longest that the limit can
 * hold an agent. The API always sends the time until the oldest of the
 * agent's runs leaves the 24 hours; a shorter guess could only offer a try
 * that the API refuses again.
 */
export const RUN_DAILY_LIMIT_WAIT_MS = 24 * 60 * 60 * 1000;

/**
 * Why a write failed, a closed set that the screens can show. Only
 * `unknown` leaves open whether the API acted; after every other failure it
 * did not.
 *
 * - `invalid`: the name is not on the allowlist, a path parameter is missing,
 *   extra, or not an ID, or the body is outside its request schema, for
 *   example a pasted text that is not an invitation code; or the session
 *   found a value outside the protocol's format (`invalid_request`). Nothing
 *   was sent.
 * - `too_soon`: the write budget is spent (`WORKSPACE_ACTION_BUDGET`);
 *   `retryAfterMs` says when the next write may go. Nothing was sent.
 * - `not_signed_in`: as for the reads: no device of this installation is
 *   signed in or its key is not usable, or the API refused its key or token.
 * - `unavailable`: try again later; nothing was sent, or the API refused it
 *   before it acted: a sign-in, a sign-out, "This is not me", a device
 *   removal, or an unlock runs, or the API origin, the key store, or the
 *   device record is not usable.
 * - `forbidden`, `not_found`, `conflict`, `already_member`,
 *   `invitation_invalid`, `join_requests_closed`, `workspace_not_found`,
 *   `device_too_new`, `unclaimed_limit`, `project_limit`,
 *   `repository_limit`, `grant_limit`, `provider_connection_limit`: the
 *   API's refusal with that code (`MEMBERSHIP_ROUTE_ERRORS`,
 *   `PROJECT_ROUTE_ERRORS`, `REPOSITORY_ROUTE_ERRORS`, `GRANT_ROUTE_ERRORS`,
 *   `PROVIDER_CONNECTION_ROUTE_ERRORS`). `unclaimed_limit`
 *   carries no wait: only removing an unclaimed person, or a claim of one,
 *   frees a place for a definition (#242). Neither does `project_limit`:
 *   only archiving a project frees a place for a creation (#255). Nor
 *   `repository_limit`: only removing a repository frees a place for a
 *   registration (#286). Nor `grant_limit`: only revoking a grant frees a
 *   place (#75, #342). Nor `provider_connection_limit`: only removing a
 *   connection of the device frees a place (#295).
 * - `rate_limited`: the API's limit; `retryAfterMs` follows its
 *   `Retry-After`, or `ACTION_RATE_LIMITED_WAIT_MS` without one.
 * - `unknown`: whether the API acted is not known: it gave no answer, failed,
 *   or answered outside its schema, or the account or the device changed
 *   while the write was on its way, so that its answer is not passed on.
 *   The write is never sent again on its own; the screen reloads what it
 *   shows, and the person decides.
 * - `failed`: the API refused it otherwise, for example as `bad_request`.
 *
 * A run creation adds its two limits (`RUN_CREATION_FAILURES`), an agent
 * creation the project's limits (`AGENT_CREATION_FAILURES`), and a run's
 * question the limits of the decisions (`DECISION_CREATION_FAILURES`);
 * every other write answers them as `failed`, as before #35.
 */
export const WORKSPACE_ACTION_FAILURES = Object.freeze([
  "invalid",
  "too_soon",
  "not_signed_in",
  "unavailable",
  "forbidden",
  "not_found",
  "conflict",
  "already_member",
  "invitation_invalid",
  "join_requests_closed",
  "workspace_not_found",
  "device_too_new",
  "unclaimed_limit",
  "project_limit",
  "repository_limit",
  "grant_limit",
  "provider_connection_limit",
  "rate_limited",
  "unknown",
  "failed",
] as const);
export type WorkspaceActionFailure = (typeof WORKSPACE_ACTION_FAILURES)[number];

/**
 * Why a run creation failed (#35): every failure of a write, and the API's
 * two limits of a run (`RUN_ROUTE_ERRORS.createRun`).
 *
 * - `run_limit`: the agent already has as many unfinished runs as the
 *   server allows. No wait: only a run of the agent that finishes frees a
 *   place.
 * - `run_daily_limit`: the agent got as many new runs within 24 hours as
 *   the server allows; `retryAfterMs` follows the answer's `Retry-After`,
 *   the time until the oldest of them leaves the 24 hours, or
 *   `RUN_DAILY_LIMIT_WAIT_MS` without one.
 *
 * They are a set of their own, so that the other writes, whose maps cover
 * `WORKSPACE_ACTION_FAILURES` exactly, never meet them.
 */
export const RUN_CREATION_FAILURES = Object.freeze([
  ...WORKSPACE_ACTION_FAILURES,
  "run_limit",
  "run_daily_limit",
] as const);
export type RunCreationFailure = (typeof RUN_CREATION_FAILURES)[number];

/**
 * Why an agent creation failed (#294): every failure of a write, and the
 * API's count limits of a project (`AGENT_ROUTE_ERRORS.createAgent`).
 *
 * - `agent_limit`: the project holds as many enabled agents, or as many
 *   agents in all, as the server allows (`AGENT_COUNT_LIMITS`). No wait:
 *   only disabling an agent frees a place of the enabled ones.
 *
 * The account's limit of new agents in 24 hours is `rate_limited`, with
 * its wait. A set of its own, as the run's limits are.
 */
export const AGENT_CREATION_FAILURES = Object.freeze([
  ...WORKSPACE_ACTION_FAILURES,
  "agent_limit",
] as const);
export type AgentCreationFailure = (typeof AGENT_CREATION_FAILURES)[number];

/**
 * Why a run's question was not stored (#43): every failure of a write, and
 * the API's count limits of the decisions
 * (`DECISION_ROUTE_ERRORS.createDecision`).
 *
 * - `decision_limit`: the run asked as many questions, or the project has
 *   as many open decisions, as the server allows (`DECISION_COUNT_LIMITS`).
 *   No wait: a run's questions stay counted, and only a decision that
 *   closes frees a place in the project.
 *
 * A set of its own, as the run's limits are.
 */
export const DECISION_CREATION_FAILURES = Object.freeze([
  ...WORKSPACE_ACTION_FAILURES,
  "decision_limit",
] as const);
export type DecisionCreationFailure =
  (typeof DECISION_CREATION_FAILURES)[number];

/** Every failure that any write can have. */
export type AnyWorkspaceActionFailure =
  RunCreationFailure | AgentCreationFailure | DecisionCreationFailure;

/**
 * The failures of the write `N`: a run creation's, an agent creation's, and
 * those of a run's question include their limits.
 */
export type WorkspaceActionFailureOf<N extends WorkspaceActionName> =
  N extends "createRun"
    ? RunCreationFailure
    : N extends "createAgent"
      ? AgentCreationFailure
      : N extends "createDecision"
        ? DecisionCreationFailure
        : WorkspaceActionFailure;

/** The failures that say when the next write may go. */
type WaitFailure = "too_soon" | "rate_limited" | "run_daily_limit";

/**
 * The result of a write: its answer, or a failure of `F`, the failures
 * that the write can have (`WorkspaceActionFailureOf`).
 */
export type WorkspaceActionResult<
  T,
  F extends AnyWorkspaceActionFailure = WorkspaceActionFailure,
> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly reason: Exclude<F, WaitFailure>;
      /** See `workspaceActionMayHaveSent`. */
      readonly sent?: true;
      /**
       * Set only on an `unavailable` that the account service gave without
       * sending anything, because an action of the person, a sign-in, the
       * key's load, or a pause of the device (`pausedDevice`) held the
       * writes back (`workspaceActionHeldBack`). Its `onWritesResumed` tells
       * when they may go on.
       */
      readonly heldBack?: true;
    }
  | {
      readonly ok: false;
      readonly reason: Extract<F, WaitFailure>;
      /** How long to wait before the next try, in milliseconds. */
      readonly retryAfterMs: number;
      /** See `workspaceActionMayHaveSent`. */
      readonly sent?: true;
    };

/** `failure` as one that came after the write was handed to the session. */
export function workspaceActionSent(
  failure: WorkspaceActionResult<never>,
): WorkspaceActionResult<never>;
export function workspaceActionSent<F extends AnyWorkspaceActionFailure>(
  failure: WorkspaceActionResult<never, F>,
): WorkspaceActionResult<never, F>;
export function workspaceActionSent(
  failure: WorkspaceActionResult<never, AnyWorkspaceActionFailure>,
): WorkspaceActionResult<never, AnyWorkspaceActionFailure> {
  return failure.ok ? failure : Object.freeze({ ...failure, sent: true });
}

/**
 * The `unavailable` of a write that the account service held back locally
 * and never sent, like `workspaceReadHeldBack` for a read.
 */
export function workspaceActionHeldBack(): WorkspaceActionResult<
  never,
  "unavailable"
> {
  return Object.freeze({ ok: false, reason: "unavailable", heldBack: true });
}

/**
 * Whether a write may have reached the API (#342). A successful answer was
 * sent. The account service sets `sent: true` on every failure after it
 * handed the write to the device session: the write, or the token request
 * before it, may have reached the API, whatever the failure, also an
 * `unavailable` or a `not_signed_in` that the session answered. A failure
 * without it was refused by the service itself, without a request:
 * `invalid`, `too_soon`, and an `unavailable` or a `not_signed_in` found
 * before the request.
 */
export function workspaceActionMayHaveSent(
  result: WorkspaceActionResult<unknown, AnyWorkspaceActionFailure>,
): boolean {
  return result.ok || result.sent === true;
}

function isWaitFailure(
  reason: AnyWorkspaceActionFailure,
): reason is WaitFailure {
  return (
    reason === "too_soon" ||
    reason === "rate_limited" ||
    reason === "run_daily_limit"
  );
}

export function workspaceActionFailed<
  R extends Exclude<AnyWorkspaceActionFailure, WaitFailure>,
>(reason: R): WorkspaceActionResult<never, R>;
export function workspaceActionFailed<R extends WaitFailure>(
  reason: R,
  retryAfterMs: number,
): WorkspaceActionResult<never, R>;
export function workspaceActionFailed(
  reason: AnyWorkspaceActionFailure,
  retryAfterMs?: number,
): WorkspaceActionResult<never, AnyWorkspaceActionFailure> {
  return isWaitFailure(reason)
    ? Object.freeze({
        ok: false,
        reason,
        retryAfterMs: Math.max(1, Math.ceil(retryAfterMs ?? 0)),
      })
    : Object.freeze({ ok: false, reason });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The body as its schema parsed it, null for a route without one, or
 * undefined when it is outside the schema or holds a key that the schema
 * does not know (the protocol's objects drop such keys instead of refusing
 * them).
 */
function parsedBody(
  schema: z.ZodType | null,
  body: unknown,
): Readonly<Record<string, unknown>> | null | undefined {
  if (schema === null) {
    return body === undefined ? null : undefined;
  }
  if (!isRecord(body)) {
    return undefined;
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success || !isRecord(parsed.data)) {
    return undefined;
  }
  const known = parsed.data;
  return Object.keys(body).every((key) => Object.hasOwn(known, key))
    ? known
    : undefined;
}

/**
 * The session's request for one write of the allowlist, or null when the
 * name is not on it, a path parameter is missing, extra, or not an ID, or
 * the body is outside its schema. The values are checked at runtime as
 * well, because a caller's types do not hold there. The body is sent as its
 * schema parsed it, so a project's name goes normalized.
 */
export function workspaceActionRequest<N extends WorkspaceActionName>(
  name: N,
  params: unknown,
  body: unknown,
): AuthorizedRequest<WorkspaceActionAnswer[N]> | null {
  if (typeof name !== "string" || !Object.hasOwn(WORKSPACE_ACTIONS, name)) {
    return null;
  }
  const entry: WorkspaceAction = WORKSPACE_ACTIONS[name];
  if (!isRecord(params)) {
    return null;
  }
  const names = Object.keys(params);
  if (names.length !== entry.params.length) {
    return null;
  }
  const filled: Record<string, string> = {};
  for (const param of entry.params) {
    const value = Object.hasOwn(params, param) ? params[param] : undefined;
    if (
      typeof value !== "string" ||
      !PATH_PARAMS[param].safeParse(value).success
    ) {
      return null;
    }
    filled[param] = value;
  }
  const sent = parsedBody(entry.body, body);
  if (sent === undefined) {
    return null;
  }
  return Object.freeze({
    route: entry.route,
    params: Object.freeze(filled),
    ...(sent === null ? {} : { body: sent }),
    answer: entry.answer as AuthorizedRequest<
      WorkspaceActionAnswer[N]
    >["answer"],
  });
}

/** The API's codes that mean that the device or its token is refused. */
const NOT_SIGNED_IN_CODES: ReadonlySet<ApiErrorCode> = new Set<ApiErrorCode>([
  "unauthorized",
  "auth_failed",
  "device_revoked",
  "sign_in_required",
  "device_account_mismatch",
]);

/** The API's codes that a screen shows as they are. */
const SHOWN_CODES: ReadonlySet<ApiErrorCode> = new Set<ApiErrorCode>([
  "forbidden",
  "not_found",
  "conflict",
  "already_member",
  "invitation_invalid",
  "join_requests_closed",
  "workspace_not_found",
  "device_too_new",
  "unclaimed_limit",
  "project_limit",
  "repository_limit",
  "grant_limit",
  "provider_connection_limit",
]);

/**
 * The API's codes that only a run creation shows as they are (#35); every
 * other write answers them as `failed`.
 */
const RUN_CREATION_CODES: ReadonlySet<ApiErrorCode> = new Set<ApiErrorCode>([
  "run_limit",
  "run_daily_limit",
]);

/**
 * The closed failure of a write for a failure of the device session. With
 * `name`, the failure of that write: a run creation (`createRun`) keeps
 * `run_limit` and `run_daily_limit`, an agent creation (`createAgent`)
 * keeps `agent_limit`, and a run's question (`createDecision`) keeps
 * `decision_limit`, which every other write, and a call without a name,
 * answers as `failed`.
 */
export function workspaceActionFailureOf(
  failure: SessionFailure,
): WorkspaceActionFailure;
export function workspaceActionFailureOf<N extends WorkspaceActionName>(
  failure: SessionFailure,
  name: N,
): WorkspaceActionFailureOf<N>;
export function workspaceActionFailureOf(
  failure: SessionFailure,
  name?: WorkspaceActionName,
): AnyWorkspaceActionFailure {
  switch (failure.reason) {
    case "no_device":
    case "key_lost":
    case "key_not_loaded":
    case "signed_out":
    case "removal_pending":
      return "not_signed_in";
    case "refused": {
      const code = failure.code;
      if (code === undefined) {
        return "failed";
      }
      if (code === "rate_limited") {
        return "rate_limited";
      }
      if (SHOWN_CODES.has(code)) {
        return code as WorkspaceActionFailure;
      }
      if (RUN_CREATION_CODES.has(code)) {
        return name === "createRun" ? (code as RunCreationFailure) : "failed";
      }
      if (code === "agent_limit") {
        return name === "createAgent" ? "agent_limit" : "failed";
      }
      if (code === "decision_limit") {
        return name === "createDecision" ? "decision_limit" : "failed";
      }
      if (NOT_SIGNED_IN_CODES.has(code)) {
        return "not_signed_in";
      }
      // Defensive only: the session never refuses with `internal_error`.
      // The error body allows it only with a 5xx (`ApiErrorBodySchema`), and
      // `callApi` answers every 5xx as `server_error` before it reads a
      // body. Should one come, the API may have acted.
      return code === "internal_error" ? "unknown" : "failed";
    }
    // Nothing was sent, or the write itself was refused with a 401 before
    // the session failed to mint a new token.
    case "api_origin_unset":
    case "api_origin_invalid":
    case "record_unreadable":
    case "key_store_failed":
    case "sign_in_running":
    case "replacement_pending":
    case "record_not_saved":
      return "unavailable";
    // Nothing was sent: a value of the call is outside the protocol's
    // format, as with `invalid`. The allowlist checks every value first, so
    // the session should never find one.
    case "invalid_request":
      return "invalid";
    // The write, or the token request before it, may have reached the API.
    case "no_answer":
    case "server_error":
    case "unexpected_response":
      return "unknown";
  }
}

/**
 * The failed result of a write for a failure of the device session, with
 * `name` as for `workspaceActionFailureOf`. `rate_limited` waits as long
 * as the answer's `Retry-After`, or `ACTION_RATE_LIMITED_WAIT_MS` without
 * one; a run creation's `run_daily_limit` as long as its `Retry-After`, or
 * `RUN_DAILY_LIMIT_WAIT_MS` without one.
 */
export function workspaceActionFailedFor(
  failure: SessionFailure,
): WorkspaceActionResult<never>;
export function workspaceActionFailedFor<N extends WorkspaceActionName>(
  failure: SessionFailure,
  name: N,
): WorkspaceActionResult<never, WorkspaceActionFailureOf<N>>;
export function workspaceActionFailedFor(
  failure: SessionFailure,
  name?: WorkspaceActionName,
): WorkspaceActionResult<never, AnyWorkspaceActionFailure> {
  const reason =
    name === undefined
      ? workspaceActionFailureOf(failure)
      : workspaceActionFailureOf(failure, name);
  if (reason === "rate_limited" || reason === "run_daily_limit") {
    const fallback =
      reason === "rate_limited"
        ? ACTION_RATE_LIMITED_WAIT_MS
        : RUN_DAILY_LIMIT_WAIT_MS;
    return workspaceActionFailed(
      reason,
      failure.retryAfterSeconds === undefined
        ? fallback
        : failure.retryAfterSeconds * 1000,
    );
  }
  // `too_soon` is the service's own refusal, never the session's.
  return workspaceActionFailed(reason as Exclude<typeof reason, WaitFailure>);
}
