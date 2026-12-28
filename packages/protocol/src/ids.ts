import { v7 as uuidv7 } from "uuid";
import * as z from "zod";
import { UUIDV7_PATTERN } from "./model.ts";
import { privatePattern } from "./private-pattern.ts";

const uuidV7Pattern = privatePattern(UUIDV7_PATTERN);

// z.uuidv7() is case-insensitive, so IDs use the strict lowercase pattern.
function uuidV7String() {
  return z.string().regex(uuidV7Pattern, "Expected a lowercase UUIDv7");
}

export const UserIdSchema = uuidV7String().brand<"UserId">();
export type UserId = z.infer<typeof UserIdSchema>;

export const DeviceIdSchema = uuidV7String().brand<"DeviceId">();
export type DeviceId = z.infer<typeof DeviceIdSchema>;

export const WorkspaceIdSchema = uuidV7String().brand<"WorkspaceId">();
export type WorkspaceId = z.infer<typeof WorkspaceIdSchema>;

export const ProjectIdSchema = uuidV7String().brand<"ProjectId">();
export type ProjectId = z.infer<typeof ProjectIdSchema>;

export const RepositoryIdSchema = uuidV7String().brand<"RepositoryId">();
export type RepositoryId = z.infer<typeof RepositoryIdSchema>;

export const AgentIdSchema = uuidV7String().brand<"AgentId">();
export type AgentId = z.infer<typeof AgentIdSchema>;

export const RunIdSchema = uuidV7String().brand<"RunId">();
export type RunId = z.infer<typeof RunIdSchema>;

export const EventIdSchema = uuidV7String().brand<"EventId">();
export type EventId = z.infer<typeof EventIdSchema>;

export const CorrelationIdSchema = uuidV7String().brand<"CorrelationId">();
export type CorrelationId = z.infer<typeof CorrelationIdSchema>;

/** One permission grant. The server generates it (ADR 0004). */
export const PermissionGrantIdSchema =
  uuidV7String().brand<"PermissionGrantId">();
export type PermissionGrantId = z.infer<typeof PermissionGrantIdSchema>;

/**
 * One provider connection registered by a host device. It names connection
 * metadata only, never a credential. The server generates it. The connection
 * entity is added by a later task (ADR 0015).
 */
export const ProviderConnectionIdSchema =
  uuidV7String().brand<"ProviderConnectionId">();
export type ProviderConnectionId = z.infer<typeof ProviderConnectionIdSchema>;

/**
 * One person of a workspace (ADR 0014). A person exists before an account
 * claims it. The server generates it.
 */
export const MemberIdSchema = uuidV7String().brand<"MemberId">();
export type MemberId = z.infer<typeof MemberIdSchema>;

/** One invitation for an unclaimed person. The server generates it. */
export const InvitationIdSchema = uuidV7String().brand<"InvitationId">();
export type InvitationId = z.infer<typeof InvitationIdSchema>;

/** One request to join a workspace. The server generates it. */
export const JoinRequestIdSchema = uuidV7String().brand<"JoinRequestId">();
export type JoinRequestId = z.infer<typeof JoinRequestIdSchema>;

/**
 * One WebSocket connection. The server generates it and sends it in
 * `auth.challenge`; the device signs it, so a signature never fits another
 * connection.
 */
export const ConnectionIdSchema = uuidV7String().brand<"ConnectionId">();
export type ConnectionId = z.infer<typeof ConnectionIdSchema>;

/**
 * One chat message (#110). The server generates it when it stores the
 * message; the device's event ID is only the idempotency key of the send.
 */
export const MessageIdSchema = uuidV7String().brand<"MessageId">();
export type MessageId = z.infer<typeof MessageIdSchema>;

/**
 * One decision: a question of an agent's run that one person answers (#43).
 * The server generates it when it stores the question; the device's event ID
 * in the request is only the idempotency key.
 */
export const DecisionIdSchema = uuidV7String().brand<"DecisionId">();
export type DecisionId = z.infer<typeof DecisionIdSchema>;

/** Every branded ID kind. */
export type AnyId =
  | UserId
  | DeviceId
  | WorkspaceId
  | ProjectId
  | RepositoryId
  | AgentId
  | RunId
  | EventId
  | CorrelationId
  | PermissionGrantId
  | ProviderConnectionId
  | MemberId
  | InvitationId
  | JoinRequestId
  | ConnectionId
  | MessageId
  | DecisionId;

/**
 * Generates a new lowercase UUIDv7 string, for IDs that have no branded kind
 * yet. Never use it for a secret: an ID is not a capability, and a UUIDv7
 * reveals its creation time.
 */
export function newUuidV7(): string {
  return uuidv7();
}

/**
 * Generates a new lowercase UUIDv7 for one ID kind, for example
 * `newId<EventId>()`. Never use it for a secret: an ID is not a capability,
 * and a UUIDv7 reveals its creation time.
 */
export function newId<T extends AnyId>(): T {
  return uuidv7() as T;
}
