import * as z from "zod";
import {
  Base64Url32BytesSchema,
  DeviceListItemSchema,
  DeviceRevocationReasonSchema,
  DeviceSignatureSchema,
  OwnershipOfferEndReasonSchema,
  OwnJoinRequestDecisionSchema,
} from "./account.ts";
import {
  decodeClientEvent,
  decodeEvent,
  type ClientDecodeErrorCode,
  type DecodeErrorCode,
  type UnverifiedEvent,
} from "./decode.ts";
import { UtcTimestampSchema } from "./entities.ts";
import {
  CLIENT_ONLY_EVENT_TYPES,
  type ClientOnlyEventType,
  type ProtocolEvent,
} from "./envelope.ts";
import {
  ConnectionIdSchema,
  DeviceIdSchema,
  EventIdSchema,
  JoinRequestIdSchema,
  MemberIdSchema,
  UserIdSchema,
  WorkspaceIdSchema,
} from "./ids.ts";
import { OwnershipOfferSchema } from "./membership-api.ts";
import {
  EVENT_REFUSAL_CODES,
  EVENT_TYPE_PATTERN,
  FRAME_TYPE_PATTERN,
  LIMITS,
  MAX_ANSWER_LIST_ITEMS,
  PRESENCE_STATUSES,
  PROTOCOL_VERSION,
  WORKSPACE_SUBSCRIBE_REFUSAL_CODES,
  WORKSPACE_UNSUBSCRIBE_REASONS,
} from "./model.ts";
import { privatePattern } from "./private-pattern.ts";

// The frame layer (ADR 0014, "Protocol"): WebSocket messages that are not
// events. A frame has a two-part `type`, an event a three-part one, so one
// field tells them apart. Frames are never stored, and the server never
// relays a frame that a device sent; it sends only frames of its own.

/**
 * Before authentication succeeds, a frame over this size closes the
 * connection with `protocol_violation`. The server measures the raw frame,
 * before it parses the JSON; the decoders below see parsed values and cannot
 * check it.
 */
export const MAX_AUTH_FRAME_BYTES = 1024;

/**
 * After authentication, the largest frame that the server accepts: 64 KiB,
 * measured on the raw frame. The WebSocket library closes the connection
 * with 1009 above it. The largest `chat.message.send` that `JSON.stringify`
 * writes stays below it (see the README).
 */
export const MAX_FRAME_BYTES = 64 * 1024;

/**
 * The time from the upgrade to `auth.response` (ADR 0014, "Lifetimes"). A
 * connection that has not authenticated by then closes with `auth_timeout`.
 */
export const WS_AUTH_TIMEOUT_MS = 10_000;

/**
 * How often the server sends `connection.heartbeat` to every connection
 * after `auth.ok` (#316). The heartbeat is a frame of the protocol, unlike
 * the gateway's WebSocket pings, which `net.WebSocket` answers without
 * showing them to the desktop.
 */
export const CONNECTION_HEARTBEAT_INTERVAL_MS = 15_000;

/**
 * After `auth.ok`, a device closes its connection and connects again when
 * no message of any kind arrived for this long (#316): three heartbeats
 * missed in a row. It lies below the gateway's own drop of a connection
 * that stopped answering pings, about 60 seconds.
 */
export const CONNECTION_LIVENESS_BOUND_MS =
  3 * CONNECTION_HEARTBEAT_INTERVAL_MS;

const frameHeaderShape = Object.freeze({
  protocolVersion: z.literal(PROTOCOL_VERSION),
});

/**
 * The server's first frame on a new connection. The device signs the nonce
 * and the connection ID with the purpose `ws` (see `deviceAuthInput`).
 */
export const AuthChallengeFrameSchema = z.object({
  ...frameHeaderShape,
  type: z.literal("auth.challenge"),
  nonce: Base64Url32BytesSchema,
  connectionId: ConnectionIdSchema,
});
export type AuthChallengeFrame = z.infer<typeof AuthChallengeFrameSchema>;

/** The device's only frame, sent once, before authentication succeeds. */
export const AuthResponseFrameSchema = z.object({
  ...frameHeaderShape,
  type: z.literal("auth.response"),
  deviceId: DeviceIdSchema,
  signature: DeviceSignatureSchema,
});
export type AuthResponseFrame = z.infer<typeof AuthResponseFrameSchema>;

/** Authentication succeeded; events may flow from now on. */
export const AuthOkFrameSchema = z.object({
  ...frameHeaderShape,
  type: z.literal("auth.ok"),
  userId: UserIdSchema,
  deviceId: DeviceIdSchema,
  /** 30 days after the device's last sign-in. */
  signInExpiresAt: UtcTimestampSchema,
});
export type AuthOkFrame = z.infer<typeof AuthOkFrameSchema>;

// Account frames go only to the connections of the account they concern. A
// device belongs to an account, not to a workspace, so they never use the
// event envelope and never reach other members. They reach only open
// connections, so after `auth.ok` the desktop reads its devices and
// workspaces over HTTP and never relies on a frame it may have missed.

/** Another device of the account registered. */
export const AccountDeviceRegisteredFrameSchema = z.object({
  ...frameHeaderShape,
  type: z.literal("account.device_registered"),
  /** Never the receiving device. */
  device: DeviceListItemSchema.extend({
    revokedAt: z.null(),
    current: z.literal(false),
  }),
});
export type AccountDeviceRegisteredFrame = z.infer<
  typeof AccountDeviceRegisteredFrameSchema
>;

/**
 * A device of the account was revoked. The revoked device itself is not told
 * with this frame: its connection closes with `device_revoked`.
 */
export const AccountDeviceRevokedFrameSchema = z.object({
  ...frameHeaderShape,
  type: z.literal("account.device_revoked"),
  deviceId: DeviceIdSchema,
  reason: DeviceRevocationReasonSchema,
  revokedAt: UtcTimestampSchema,
});
export type AccountDeviceRevokedFrame = z.infer<
  typeof AccountDeviceRevokedFrameSchema
>;

/**
 * The account's person was removed from a workspace, or left it. The desktop
 * stops the local execution of that workspace's agents.
 */
export const AccountRemovedFromWorkspaceFrameSchema = z.object({
  ...frameHeaderShape,
  type: z.literal("account.removed_from_workspace"),
  workspaceId: WorkspaceIdSchema,
  removedAt: UtcTimestampSchema,
});
export type AccountRemovedFromWorkspaceFrame = z.infer<
  typeof AccountRemovedFromWorkspaceFrameSchema
>;

/**
 * The owner of a workspace offered its ownership to a person. Both accounts
 * get it, the target's and the owner's (#241), on every open connection, also
 * one that subscribed to nothing; no other member does. `offer.memberId`
 * names the target, so a device tells from its own person which side it is
 * on.
 */
export const AccountOwnershipOfferedFrameSchema = z.object({
  ...frameHeaderShape,
  type: z.literal("account.ownership_offered"),
  workspaceId: WorkspaceIdSchema,
  offer: OwnershipOfferSchema,
});
export type AccountOwnershipOfferedFrame = z.infer<
  typeof AccountOwnershipOfferedFrameSchema
>;

/**
 * An ownership offer ended without a transfer, so the desktop stops showing
 * it. It reaches the same accounts as `account.ownership_offered`, the
 * target's and the owner's (#241). A transfer is reported by
 * `account.ownership_transferred` instead.
 */
export const AccountOwnershipOfferEndedFrameSchema = z.object({
  ...frameHeaderShape,
  type: z.literal("account.ownership_offer_ended"),
  workspaceId: WorkspaceIdSchema,
  reason: OwnershipOfferEndReasonSchema,
  endedAt: UtcTimestampSchema,
});
export type AccountOwnershipOfferEndedFrame = z.infer<
  typeof AccountOwnershipOfferEndedFrameSchema
>;

/**
 * The ownership of a workspace moved from one person to another: the target
 * accepted the offer, the previous owner is an `admin` now, and the offer is
 * gone. Both accounts get it, the previous owner's and the new owner's, on
 * every open connection, also on one that subscribed to nothing (ADR 0014,
 * "Removal and ownership"). The workspace's subscribers get the
 * `workspace.ownership.transferred` event as well.
 */
export const AccountOwnershipTransferredFrameSchema = z
  .object({
    ...frameHeaderShape,
    type: z.literal("account.ownership_transferred"),
    workspaceId: WorkspaceIdSchema,
    /** The former owner, an `admin` now. */
    previousOwnerMemberId: MemberIdSchema,
    /** The target of the offer, the `owner` now. */
    ownerMemberId: MemberIdSchema,
    transferredAt: UtcTimestampSchema,
  })
  .superRefine((frame, ctx) => {
    if (frame.previousOwnerMemberId === frame.ownerMemberId) {
      ctx.addIssue({
        code: "custom",
        message: "Ownership moves to another person",
        path: ["ownerMemberId"],
      });
    }
  });
export type AccountOwnershipTransferredFrame = z.infer<
  typeof AccountOwnershipTransferredFrameSchema
>;

/**
 * An owner or admin decided on one of the account's join requests (#92).
 * After `approved` the account is an active member, and the desktop reloads
 * its workspaces over HTTP. A block arrives as `denied`, as the list shows
 * it; a new request after a block answers `join_requests_closed`, as for a
 * pause. A withdrawal, which the requester makes, and an expiry send no
 * frame; `GET /join-requests` shows every outcome.
 */
export const AccountJoinRequestDecidedFrameSchema = z.object({
  ...frameHeaderShape,
  type: z.literal("account.join_request_decided"),
  joinRequestId: JoinRequestIdSchema,
  workspaceId: WorkspaceIdSchema,
  decision: OwnJoinRequestDecisionSchema.extract(["approved", "denied"]),
  decidedAt: UtcTimestampSchema,
});
export type AccountJoinRequestDecidedFrame = z.infer<
  typeof AccountJoinRequestDecidedFrameSchema
>;

// Workspace subscriptions and presence (#110). After `auth.ok` a connection
// receives a workspace's events and presence only while it is subscribed to
// that workspace, and only while its account is an active member of it. The
// server answers each `workspace.subscribe` and `workspace.unsubscribe` in
// the order they arrived. No frame names a device: presence is per person.

export const PresenceStatusSchema = z.enum(PRESENCE_STATUSES);
export const WorkspaceSubscribeRefusalCodeSchema = z.enum(
  WORKSPACE_SUBSCRIBE_REFUSAL_CODES,
);
export const WorkspaceUnsubscribeReasonSchema = z.enum(
  WORKSPACE_UNSUBSCRIBE_REASONS,
);

/**
 * The device asks for a workspace's events and presence. Subscribing again
 * keeps one subscription and gets a fresh `workspace.subscribed`, also when
 * the connection holds as many subscriptions as the server allows.
 */
export const WorkspaceSubscribeFrameSchema = z.object({
  ...frameHeaderShape,
  type: z.literal("workspace.subscribe"),
  workspaceId: WorkspaceIdSchema,
});
export type WorkspaceSubscribeFrame = z.infer<
  typeof WorkspaceSubscribeFrameSchema
>;

/**
 * The device no longer wants a workspace's events. The server answers with
 * `workspace.unsubscribed` also when the connection was not subscribed, so
 * the answer says nothing about the workspace.
 */
export const WorkspaceUnsubscribeFrameSchema = z.object({
  ...frameHeaderShape,
  type: z.literal("workspace.unsubscribe"),
  workspaceId: WorkspaceIdSchema,
});
export type WorkspaceUnsubscribeFrame = z.infer<
  typeof WorkspaceUnsubscribeFrameSchema
>;

/**
 * The subscription is live. `onlineMemberIds` is the presence snapshot: the
 * people who are online, the subscriber's own person included; everyone
 * else is offline. `presence.changed` reports every later change.
 * Events are not replayed. After this frame the device reloads the workspace
 * over HTTP and buffers the workspace's events until the reload answers,
 * then applies the buffered events in order on top of the reloaded state.
 * An event that the reloaded state already contains changes nothing,
 * because every event sets the state it reports and chat messages are
 * deduplicated by message ID. Applying the reloaded state over events that
 * arrived first would lose them, because the HTTP answer carries no event
 * IDs. Presence comes only over the connection and applies at once.
 * The server may send a fresh one for a live subscription without a new
 * `workspace.subscribe`, and the device reloads after it as after any other.
 */
export const WorkspaceSubscribedFrameSchema = z
  .object({
    ...frameHeaderShape,
    type: z.literal("workspace.subscribed"),
    workspaceId: WorkspaceIdSchema,
    onlineMemberIds: z.array(MemberIdSchema).max(MAX_ANSWER_LIST_ITEMS),
  })
  .superRefine((frame, ctx) => {
    if (new Set(frame.onlineMemberIds).size !== frame.onlineMemberIds.length) {
      ctx.addIssue({
        code: "custom",
        message: "A person is listed once",
        path: ["onlineMemberIds"],
      });
    }
  });
export type WorkspaceSubscribedFrame = z.infer<
  typeof WorkspaceSubscribedFrameSchema
>;

/**
 * The server refused `workspace.subscribe`. An unknown workspace and one
 * that the account is not an active member of get the same `not_found`.
 */
export const WorkspaceSubscribeRefusedFrameSchema = z.object({
  ...frameHeaderShape,
  type: z.literal("workspace.subscribe_refused"),
  workspaceId: WorkspaceIdSchema,
  code: WorkspaceSubscribeRefusalCodeSchema,
});
export type WorkspaceSubscribeRefusedFrame = z.infer<
  typeof WorkspaceSubscribeRefusedFrameSchema
>;

/**
 * The subscription ended: the device asked (`requested`), or the account's
 * person was removed or left (`membership_ended`), in which case
 * `account.removed_from_workspace` also reaches the account.
 */
export const WorkspaceUnsubscribedFrameSchema = z.object({
  ...frameHeaderShape,
  type: z.literal("workspace.unsubscribed"),
  workspaceId: WorkspaceIdSchema,
  reason: WorkspaceUnsubscribeReasonSchema,
});
export type WorkspaceUnsubscribedFrame = z.infer<
  typeof WorkspaceUnsubscribedFrameSchema
>;

/**
 * A person of a subscribed workspace came online or went offline. Sent only
 * when the person's status changes, not for each of their devices.
 */
export const PresenceChangedFrameSchema = z.object({
  ...frameHeaderShape,
  type: z.literal("presence.changed"),
  workspaceId: WorkspaceIdSchema,
  memberId: MemberIdSchema,
  status: PresenceStatusSchema,
});
export type PresenceChangedFrame = z.infer<typeof PresenceChangedFrameSchema>;

export const EventRefusalCodeSchema = z.enum(EVENT_REFUSAL_CODES);

/**
 * The server refused an event that this connection sent (#27, #28), and the
 * connection stays open. Sent only to the sending connection, also when it
 * is not subscribed to the event's workspace; the server stored and relayed
 * nothing. `eventId` is the ID of the refused event; the codes are
 * described at `EVENT_REFUSAL_CODES`. A protocol violation is
 * never answered with this frame: a message that `decodeClientMessage`
 * refuses, an identity mismatch, and an account that is not an active member
 * of the event's workspace close the connection, as a device or an account
 * that may no longer act does.
 */
export const EventRefusedFrameSchema = z.object({
  ...frameHeaderShape,
  type: z.literal("event.refused"),
  eventId: EventIdSchema,
  code: EventRefusalCodeSchema,
});
export type EventRefusedFrame = z.infer<typeof EventRefusedFrameSchema>;

/**
 * The server's heartbeat (#316): sent to every connection after `auth.ok`
 * every `CONNECTION_HEARTBEAT_INTERVAL_MS`, and never before it. It carries
 * nothing; any message that arrives shows that the connection is live. A
 * device never passes it on to the code that follows its messages, and
 * never answers it. A device built before this frame existed refuses it as
 * `unknown_type` and closes its connection, so both peers of protocol
 * version 0 run the same version (ADR 0006). A device built after #334
 * ignores a server frame of a type that it does not know
 * (`unknownServerFrameType`), so later frame types do not need that.
 */
export const ConnectionHeartbeatFrameSchema = z.object({
  ...frameHeaderShape,
  type: z.literal("connection.heartbeat"),
});
export type ConnectionHeartbeatFrame = z.infer<
  typeof ConnectionHeartbeatFrameSchema
>;

/** Every frame that the server sends. */
export const ServerFrameSchema = z.discriminatedUnion("type", [
  AuthChallengeFrameSchema,
  AuthOkFrameSchema,
  AccountDeviceRegisteredFrameSchema,
  AccountDeviceRevokedFrameSchema,
  AccountRemovedFromWorkspaceFrameSchema,
  AccountOwnershipOfferedFrameSchema,
  AccountOwnershipOfferEndedFrameSchema,
  AccountOwnershipTransferredFrameSchema,
  AccountJoinRequestDecidedFrameSchema,
  WorkspaceSubscribedFrameSchema,
  WorkspaceSubscribeRefusedFrameSchema,
  WorkspaceUnsubscribedFrameSchema,
  PresenceChangedFrameSchema,
  EventRefusedFrameSchema,
  ConnectionHeartbeatFrameSchema,
]);
export type ServerFrame = z.infer<typeof ServerFrameSchema>;

/**
 * The frames that a device sends after `auth.ok`. Before it, `auth.response`
 * is the only frame a device may send.
 */
export const AuthenticatedClientFrameSchema = z.discriminatedUnion("type", [
  WorkspaceSubscribeFrameSchema,
  WorkspaceUnsubscribeFrameSchema,
]);
export type AuthenticatedClientFrame = z.infer<
  typeof AuthenticatedClientFrameSchema
>;

/** Every frame that a device sends. */
export const ClientFrameSchema = z.discriminatedUnion("type", [
  AuthResponseFrameSchema,
  ...AuthenticatedClientFrameSchema.options,
]);
export type ClientFrame = z.infer<typeof ClientFrameSchema>;

export type FrameType = ServerFrame["type"] | ClientFrame["type"];

export const SERVER_FRAME_TYPES: readonly ServerFrame["type"][] = Object.freeze(
  ServerFrameSchema.options.map((schema) => schema.shape.type.value),
);

export const CLIENT_FRAME_TYPES: readonly ClientFrame["type"][] = Object.freeze(
  ClientFrameSchema.options.map((schema) => schema.shape.type.value),
);

const serverFrameTypes: ReadonlySet<string> = new Set(SERVER_FRAME_TYPES);
const clientFrameTypes: ReadonlySet<string> = new Set(CLIENT_FRAME_TYPES);
const framePattern = privatePattern(FRAME_TYPE_PATTERN);
const eventPattern = privatePattern(EVENT_TYPE_PATTERN);

const VersionProbeSchema = z.object({
  protocolVersion: z.int().nonnegative(),
});

/** A `type` over the limit stops validation before a pattern runs. */
const TypeProbeSchema = z.object({
  type: z.string().max(LIMITS.eventType, { abort: true }),
});

/** The `type` of a message of this protocol version, or a decode error. */
function probe(
  input: unknown,
):
  | { ok: true; type: string }
  | { ok: false; code: "malformed" | "unsupported_version" } {
  const version = VersionProbeSchema.safeParse(input);
  if (!version.success) {
    return { ok: false, code: "malformed" };
  }
  if (version.data.protocolVersion !== PROTOCOL_VERSION) {
    return { ok: false, code: "unsupported_version" };
  }
  const type = TypeProbeSchema.safeParse(input);
  if (!type.success) {
    return { ok: false, code: "malformed" };
  }
  return { ok: true, type: type.data.type };
}

/**
 * The checks of a client frame's `type` that hold in both phases: a frame
 * type, not one that only the server sends, and a known one.
 */
function clientFrameType(
  type: string,
): { ok: true } | { ok: false; code: ClientFrameDecodeErrorCode } {
  if (!framePattern.test(type)) {
    return { ok: false, code: "malformed" };
  }
  if (serverFrameTypes.has(type)) {
    return { ok: false, code: "not_allowed_from_device" };
  }
  if (!clientFrameTypes.has(type)) {
    return { ok: false, code: "unknown_type" };
  }
  return { ok: true };
}

/**
 * `unexpected_frame`: a frame that a device may send, but not now. Before
 * `auth.ok` that is every frame other than `auth.response`; after it,
 * `auth.response`.
 */
export type ClientFrameDecodeErrorCode =
  | Exclude<DecodeErrorCode, "invalid_actor">
  | "not_allowed_from_device"
  | "unexpected_frame";

export type ClientFrameDecodeResult =
  | { ok: true; frame: AuthResponseFrame }
  | { ok: false; code: ClientFrameDecodeErrorCode };

/**
 * Decodes the frame that a device sends before authentication succeeds:
 * `auth.response`, and nothing else. An event, or any other message, is not
 * a client frame. Unknown fields are stripped; the input is never returned
 * or mutated.
 */
export function decodeClientFrame(input: unknown): ClientFrameDecodeResult {
  const header = probe(input);
  if (!header.ok) {
    return header;
  }
  const known = clientFrameType(header.type);
  if (!known.ok) {
    return known;
  }
  if (header.type !== "auth.response") {
    return { ok: false, code: "unexpected_frame" };
  }
  const frame = AuthResponseFrameSchema.safeParse(input);
  if (!frame.success) {
    return { ok: false, code: "invalid_payload" };
  }
  return { ok: true, frame: frame.data };
}

export type ClientMessageDecodeErrorCode =
  ClientDecodeErrorCode | "unexpected_frame";

export type ClientMessageDecodeResult =
  | { ok: true; kind: "event"; event: UnverifiedEvent }
  | { ok: true; kind: "frame"; frame: AuthenticatedClientFrame }
  | { ok: false; code: ClientMessageDecodeErrorCode };

/**
 * Decodes a message that a device sends after `auth.ok`: an event, with the
 * rules of `decodeClientEvent`, or a frame other than `auth.response`. The
 * event stays an `UnverifiedEvent` until the server's identity binding has
 * bound it to the connection. Unknown fields are stripped; the input is
 * never returned or mutated.
 */
export function decodeClientMessage(input: unknown): ClientMessageDecodeResult {
  const header = probe(input);
  if (!header.ok) {
    return header;
  }
  if (eventPattern.test(header.type)) {
    const result = decodeClientEvent(input);
    return result.ok
      ? { ok: true, kind: "event", event: result.event }
      : result;
  }
  const known = clientFrameType(header.type);
  if (!known.ok) {
    return known;
  }
  if (header.type === "auth.response") {
    return { ok: false, code: "unexpected_frame" };
  }
  const frame = AuthenticatedClientFrameSchema.safeParse(input);
  if (!frame.success) {
    return { ok: false, code: "invalid_payload" };
  }
  return { ok: true, kind: "frame", frame: frame.data };
}

const clientOnlyEventTypes: ReadonlySet<string> = new Set(
  CLIENT_ONLY_EVENT_TYPES,
);

function isClientOnlyEvent(
  event: ProtocolEvent,
): event is Extract<ProtocolEvent, { type: ClientOnlyEventType }> {
  return clientOnlyEventTypes.has(event.type);
}

/** An event that the server sends: never one of `CLIENT_ONLY_EVENT_TYPES`. */
export type ServerEvent = Exclude<ProtocolEvent, { type: ClientOnlyEventType }>;

/**
 * An event that a device received from the server and decoded: a
 * `ServerEvent` whose `deviceId` is null. The server originates its events
 * with a null device, and relays an agent's run transition with a null
 * device as well (#28), so no device ID ever reaches other members.
 */
export type ReceivedServerEvent = ServerEvent & { deviceId: null };

function hasNoDevice(event: ServerEvent): event is ReceivedServerEvent {
  return event.deviceId === null;
}

export type ServerMessageDecodeResult =
  | { ok: true; kind: "event"; event: ReceivedServerEvent }
  | { ok: true; kind: "frame"; frame: ServerFrame }
  | { ok: false; code: DecodeErrorCode };

/**
 * Decodes a message that the server sent: an event or a server frame. A
 * device uses it; the server decodes with `decodeClientFrame` before
 * authentication and with `decodeClientMessage` after it. An event or a
 * frame that only a device sends, such as `chat.message.send` or
 * `auth.response`, is `unknown_type` here. An event with a `deviceId` is
 * `invalid_actor`: the server sends every event with a null device.
 * `unknownServerFrameType` and `unknownServerEventType` tell a frame and an
 * event of a type that no peer of this build knows apart from the other
 * messages refused as `unknown_type`.
 */
export function decodeServerMessage(input: unknown): ServerMessageDecodeResult {
  const header = probe(input);
  if (!header.ok) {
    return header;
  }
  if (eventPattern.test(header.type)) {
    // Refused by its type, before its fields are checked, as a frame is.
    if (clientOnlyEventTypes.has(header.type)) {
      return { ok: false, code: "unknown_type" };
    }
    const result = decodeEvent(input);
    if (!result.ok) {
      return result;
    }
    // Never true after the check above; it narrows the type.
    if (isClientOnlyEvent(result.event)) {
      return { ok: false, code: "unknown_type" };
    }
    // The server never sends a device ID with an event, also not with a
    // run transition that it relays from the agent's host device.
    if (!hasNoDevice(result.event)) {
      return { ok: false, code: "invalid_actor" };
    }
    return { ok: true, kind: "event", event: result.event };
  }
  if (!framePattern.test(header.type)) {
    return { ok: false, code: "malformed" };
  }
  if (!serverFrameTypes.has(header.type)) {
    return { ok: false, code: "unknown_type" };
  }
  const frame = ServerFrameSchema.safeParse(input);
  if (!frame.success) {
    return { ok: false, code: "invalid_payload" };
  }
  return { ok: true, kind: "frame", frame: frame.data };
}

/**
 * The `type` of a message from the server that is a well-formed frame of a
 * type that this build does not know (#334): a `protocolVersion` of
 * `PROTOCOL_VERSION`, and a `type` of at most `LIMITS.eventType` characters
 * that matches `FRAME_TYPE_PATTERN` and is neither a server frame type nor a
 * client frame type. `decodeServerMessage` refuses every such message as
 * `unknown_type`; after `auth.ok` a device drops it and keeps the
 * connection open, so that a new server frame type is additive. Null for
 * every other message: an event, also of an unknown type; a frame that only
 * a device sends; a known type, also one that fails its schema; another
 * protocol version; and a malformed message. The fields beside `type` are
 * never read. The type returned is lowercase ASCII letters, digits,
 * underscores, and one dot, so it may be logged.
 */
export function unknownServerFrameType(input: unknown): string | null {
  const header = probe(input);
  if (
    !header.ok ||
    !framePattern.test(header.type) ||
    serverFrameTypes.has(header.type) ||
    clientFrameTypes.has(header.type)
  ) {
    return null;
  }
  return header.type;
}
