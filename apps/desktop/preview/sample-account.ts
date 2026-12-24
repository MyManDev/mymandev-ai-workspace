import type {
  AccountStatus,
  DeviceView,
  NewDeviceNoticeView,
  OwnershipNoticeView,
  OwnJoinRequestView,
  ProviderConnectionItemView,
} from "../src/shared/ipc-contract.ts";
import { inDays, inHours, inMinutes, newId } from "./world.ts";

export const DEVICE_IDS = { current: newId(), laptop: newId() };
export const CONNECTION_IDS = {
  claude: newId(),
  codex: newId(),
  old: newId(),
};

export function signedInStatus(): AccountStatus {
  return {
    revision: 0,
    account: {
      kind: "signed_in",
      login: "ayla-dev",
      displayName: "Ayla",
      deviceId: DEVICE_IDS.current,
      signInExpiresAt: inDays(19),
    },
    signIn: { kind: "idle" },
    lastOutcome: null,
    deviceKey: "ready",
    replacementPending: false,
    apiOrigin: "set",
    device: "signed_in",
  };
}

export function noDeviceStatus(): AccountStatus {
  return {
    ...signedInStatus(),
    account: { kind: "signed_out" },
    device: "no_device",
  };
}

const LAPTOP: NewDeviceNoticeView = {
  id: DEVICE_IDS.laptop,
  label: "Laptop",
  platform: "macos",
  createdAt: inHours(-5),
};

export const CURRENT_DEVICE: DeviceView = {
  id: DEVICE_IDS.current,
  label: "Studio desktop",
  platform: "windows",
  createdAt: inDays(-74),
  lastSeenAt: inMinutes(-1),
  lastSignInAt: inDays(-11),
  signInExpiresAt: inDays(19),
  revokedAt: null,
  current: true,
};

export const SAMPLE_DEVICES: readonly DeviceView[] = [
  {
    ...LAPTOP,
    lastSeenAt: inHours(-2),
    lastSignInAt: inHours(-5),
    signInExpiresAt: inDays(29),
    revokedAt: null,
    current: false,
  },
  CURRENT_DEVICE,
  {
    id: newId(),
    label: "Old test computer",
    platform: "linux",
    createdAt: inDays(-210),
    lastSeenAt: inDays(-95),
    lastSignInAt: inDays(-120),
    signInExpiresAt: inDays(-90),
    revokedAt: inDays(-90),
    current: false,
  },
];

export const SAMPLE_NEW_DEVICES: readonly NewDeviceNoticeView[] = [LAPTOP];

export const SAMPLE_CONNECTIONS: readonly ProviderConnectionItemView[] = [
  {
    id: CONNECTION_IDS.claude,
    kind: "claude",
    label: "Studio key",
    createdAt: inDays(-40),
    status: "accepted",
    model: "claude-sonnet-5-5",
    checkedAt: inHours(-3),
  },
  {
    id: CONNECTION_IDS.codex,
    kind: "codex",
    label: "Experiments",
    createdAt: inDays(-12),
    status: "unknown",
    model: "gpt-6.1-terra",
    checkedAt: null,
  },
  {
    id: CONNECTION_IDS.old,
    kind: "claude",
    label: "Second key",
    createdAt: inDays(-3),
    status: "credential_missing",
    model: null,
    checkedAt: null,
  },
];

export const SAMPLE_OWN_REQUESTS: readonly OwnJoinRequestView[] = [
  {
    joinRequestId: newId(),
    workspaceId: newId(),
    requestedName: "Ayla",
    createdAt: inHours(-7),
    expiresAt: inDays(13),
    decision: null,
    decidedAt: null,
  },
  {
    joinRequestId: newId(),
    workspaceId: newId(),
    requestedName: "Ayla (Studio Nord)",
    createdAt: inDays(-16),
    expiresAt: inDays(-2),
    decision: "denied",
    decidedAt: inDays(-15),
  },
];

/** Both sides of a transfer, each in a workspace of its own. */
export const SAMPLE_OWNERSHIP_NOTICES: readonly OwnershipNoticeView[] = [
  {
    id: 1,
    side: "former_owner",
    workspaceName: "Side projects",
    transferredAt: inHours(-3),
    ownerName: "Jonas",
  },
  {
    id: 2,
    side: "new_owner",
    workspaceName: "Studio Nord",
    transferredAt: inMinutes(-12),
  },
];
