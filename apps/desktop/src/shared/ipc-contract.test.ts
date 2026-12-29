import { expect, test } from "vitest";
import { EVENT_CHANNELS, INVOKE_CHANNELS } from "./ipc-channels.ts";
import {
  ACCOUNT_LIMITS,
  AccountStatusSchema,
  AGENT_ACTIVITY_PROBLEMS,
  AGENT_ACTIVITY_STATUSES,
  AGENT_LIMITS,
  AGENT_RUN_STATES,
  AgentActivityViewSchema,
  ANSWER_DECISION_REFUSALS,
  AnswerDecisionResultSchema,
  DECISION_LIMITS,
  DECISION_PROBLEMS,
  DECISION_STATE_VIEWS,
  DECISION_STATUSES,
  DecisionsViewSchema,
  SHELL_ACTIVITY_LIMITS,
  ShellActivityViewSchema,
  API_ORIGIN_STATES,
  GRANT_CAPABILITY_REFUSALS,
  GRANT_LIMITS,
  AGENT_GRANTS_READ_PROBLEMS,
  AgentGrantsResultSchema,
  GrantCapabilityResultSchema,
  GrantRequestViewSchema,
  GrantsViewSchema,
  PROVIDER_CONNECTION_READ_PROBLEMS,
  ProviderConnectionsResultSchema,
  REVOKE_GRANT_REFUSALS,
  RUN_REQUEST_LOCAL_REFUSALS,
  RUN_REQUEST_REFUSALS,
  RunRequestOutcomeSchema,
  RunRequestResultSchema,
  RunRequestViewSchema,
  RUN_STOP_REFUSALS,
  RunStopResultSchema,
  RevokeGrantResultSchema,
  CHAT_LIMITS,
  CHAT_LOAD_OLDER_RESULTS,
  CHAT_NOT_SENT_REASONS,
  CHAT_OLDER_STATES,
  CHAT_PROBLEMS,
  CHAT_SEND_REFUSALS,
  CHAT_STATUSES,
  ChatLoadOlderResultSchema,
  ChatSendResultSchema,
  ChatViewSchema,
  CLAIM_LIMITS,
  CLAIM_LOAD_REFUSALS,
  CLAIM_MARK_SEEN_REFUSALS,
  CLAIM_STATUSES,
  CLAIM_VIAS_VIEW,
  ClaimLoadResultSchema,
  ClaimMarkSeenResultSchema,
  ClaimMarksViewSchema,
  ClaimsViewSchema,
  CONNECTION_OFFLINE_REASONS,
  CONNECTION_STATES,
  CONNECTION_STOP_REASONS,
  CONNECTION_WAITING_REASONS,
  ConnectionStatusSchema,
  COPY_WORKSPACE_ID_REFUSALS,
  CopyWorkspaceIdResultSchema,
  CREATE_AGENT_REFUSALS,
  CREATE_PROJECT_REFUSALS,
  CREATE_WORKSPACE_REFUSALS,
  CreateAgentResultSchema,
  CreateProjectResultSchema,
  CreateWorkspaceResultSchema,
  DEVICE_ACTION_FAILURES,
  DEVICE_ACTION_REFUSALS,
  DEVICE_KEY_STATES,
  DEVICE_LIST_ACTION_FAILURES,
  DEVICE_LIST_LIMITS,
  DEVICE_LIST_LOAD_REFUSALS,
  DEVICE_LIST_PROBLEMS,
  DEVICE_LIST_STATUSES,
  DEVICE_NOTES_PROBLEMS,
  DEVICE_PLATFORMS,
  DEVICE_STATES,
  AcceptInvitationResultSchema,
  ApproveJoinRequestResultSchema,
  CreateInvitationResultSchema,
  CreateJoinRequestResultSchema,
  DefinePersonResultSchema,
  DeviceListLoadResultSchema,
  DeviceListViewSchema,
  EVENT_CONTRACT,
  FORGET_REFUSALS,
  ForgetResultSchema,
  INVITATION_ACTION_REFUSALS,
  INVITATION_LIMITS,
  INVITATION_LOAD_REFUSALS,
  INVITATION_STATUSES,
  InvitationCodeTextSchema,
  InvitationLoadResultSchema,
  InvitationsViewSchema,
  INVOKE_CONTRACT,
  JOIN_INVITATION_REFUSALS,
  JOIN_REQUEST_ACTION_REFUSALS,
  JOIN_REQUEST_LIMITS,
  JOIN_REQUEST_LOAD_REFUSALS,
  JOIN_REQUEST_STATUSES,
  JoinRequestActionResultSchema,
  JoinRequestLoadResultSchema,
  JoinRequestsViewSchema,
  LIFT_REGISTRATION_LOCK_REFUSALS,
  LiftRegistrationLockResultSchema,
  MAX_WAITING_CHAT_MESSAGES,
  MOUNT_REFUSALS,
  MountResultSchema,
  NewNameSchema,
  OTHER_DEVICE_REVOCATIONS,
  OWN_JOIN_REQUEST_ACTION_REFUSALS,
  OWN_JOIN_REQUEST_LIMITS,
  OWN_JOIN_REQUEST_LOAD_REFUSALS,
  OWN_JOIN_REQUEST_OUTCOMES,
  OWN_JOIN_REQUEST_STATUSES,
  OwnJoinRequestLoadResultSchema,
  OwnJoinRequestsViewSchema,
  NewVersionViewSchema,
  OWNERSHIP_NOTICE_LIMITS,
  OwnershipNoticesViewSchema,
  LINK_REPOSITORY_REFUSALS,
  LinkRepositoryResultSchema,
  PROJECT_REPOSITORY_LIMITS,
  PROJECT_REPOSITORY_PROBLEMS,
  ProjectRepositoriesViewSchema,
  REGISTER_REPOSITORY_REFUSALS,
  RegisterRepositoryResultSchema,
  REMOVE_REPOSITORY_REFUSALS,
  RemoveRepositoryResultSchema,
  REPOSITORY_LINK_STATES,
  UNLINK_REPOSITORY_REFUSALS,
  UnlinkRepositoryResultSchema,
  PEOPLE_LIMITS,
  PEOPLE_STATUSES,
  PeopleViewSchema,
  PERSON_ACTION_REFUSALS,
  PERSON_PRESENCES,
  PERSON_ROLES,
  PersonActionResultSchema,
  PersonNameSchema,
  PreviewInvitationResultSchema,
  ProtocolIdSchema,
  RECONNECT_REFUSALS,
  ReconnectResultSchema,
  REPOSITORY_LIMITS,
  REPOSITORY_PROBLEMS,
  RemoveDeviceResultSchema,
  RepositoryListSchema,
  RevokeInvitationResultSchema,
  REVOKE_DEVICE_REFUSALS,
  RevokeOtherDeviceResultSchema,
  RUNTIME_STATES,
  RuntimeStatusSchema,
  SIGN_IN_OUTCOME_CODES,
  SIGN_IN_RETRY_CODES,
  SignOutResultSchema,
  SIGN_IN_BROWSERS,
  START_SIGN_IN_REFUSALS,
  StartSignInOptionsSchema,
  StartSignInResultSchema,
  UNLOCK_REFUSALS,
  UnlockResultSchema,
  WithdrawJoinRequestResultSchema,
  WORKSPACE_ACTION_REFUSALS,
  WORKSPACE_LIMITS,
  WORKSPACE_PROBLEMS,
  WORKSPACE_STATUSES,
  WorkspaceActionResultSchema,
  WorkspaceSwitchOptionsSchema,
  WorkspaceViewSchema,
  type AccountStatus,
  type MountedRepository,
  type RepositoryList,
} from "./ipc-contract.ts";

test("every channel has exactly one schema entry, and no name is used twice", () => {
  const invokeChannels = Object.values(INVOKE_CHANNELS);
  const eventChannels = Object.values(EVENT_CHANNELS);

  expect(Object.keys(INVOKE_CONTRACT).sort()).toEqual(
    [...invokeChannels].sort(),
  );
  expect(Object.keys(EVENT_CONTRACT).sort()).toEqual([...eventChannels].sort());
  expect(new Set([...invokeChannels, ...eventChannels]).size).toBe(
    invokeChannels.length + eventChannels.length,
  );
});

test("the channel names and the contract cannot be changed at runtime", () => {
  expect(Object.isFrozen(INVOKE_CHANNELS)).toBe(true);
  expect(Object.isFrozen(EVENT_CHANNELS)).toBe(true);
  expect(Object.isFrozen(INVOKE_CONTRACT)).toBe(true);
  expect(Object.isFrozen(EVENT_CONTRACT)).toBe(true);
  expect(Object.isFrozen(RUNTIME_STATES)).toBe(true);
  expect(Object.isFrozen(REPOSITORY_LIMITS)).toBe(true);
  expect(Object.isFrozen(REPOSITORY_PROBLEMS)).toBe(true);
  expect(Object.isFrozen(MOUNT_REFUSALS)).toBe(true);
  for (const list of [
    ACCOUNT_LIMITS,
    SIGN_IN_OUTCOME_CODES,
    SIGN_IN_RETRY_CODES,
    DEVICE_KEY_STATES,
    API_ORIGIN_STATES,
    START_SIGN_IN_REFUSALS,
    UNLOCK_REFUSALS,
    FORGET_REFUSALS,
    CONNECTION_STATES,
    CONNECTION_OFFLINE_REASONS,
    CONNECTION_WAITING_REASONS,
    CONNECTION_STOP_REASONS,
    RECONNECT_REFUSALS,
    WORKSPACE_LIMITS,
    WORKSPACE_STATUSES,
    WORKSPACE_PROBLEMS,
    WORKSPACE_ACTION_REFUSALS,
    COPY_WORKSPACE_ID_REFUSALS,
    PEOPLE_LIMITS,
    PEOPLE_STATUSES,
    PERSON_ROLES,
    PERSON_ACTION_REFUSALS,
    AGENT_LIMITS,
    AGENT_ACTIVITY_STATUSES,
    AGENT_ACTIVITY_PROBLEMS,
    AGENT_RUN_STATES,
    SHELL_ACTIVITY_LIMITS,
    DEVICE_LIST_LIMITS,
    DEVICE_LIST_STATUSES,
    DEVICE_LIST_PROBLEMS,
    DEVICE_LIST_LOAD_REFUSALS,
    DEVICE_PLATFORMS,
    INVITATION_LIMITS,
    INVITATION_STATUSES,
    INVITATION_LOAD_REFUSALS,
    INVITATION_ACTION_REFUSALS,
    JOIN_INVITATION_REFUSALS,
    JOIN_REQUEST_LIMITS,
    JOIN_REQUEST_STATUSES,
    JOIN_REQUEST_LOAD_REFUSALS,
    JOIN_REQUEST_ACTION_REFUSALS,
    OWN_JOIN_REQUEST_LIMITS,
    OWN_JOIN_REQUEST_OUTCOMES,
    OWN_JOIN_REQUEST_STATUSES,
    OWN_JOIN_REQUEST_LOAD_REFUSALS,
    OWN_JOIN_REQUEST_ACTION_REFUSALS,
    CLAIM_LIMITS,
    CLAIM_VIAS_VIEW,
    CLAIM_STATUSES,
    CLAIM_LOAD_REFUSALS,
    CLAIM_MARK_SEEN_REFUSALS,
    ANSWER_DECISION_REFUSALS,
    DECISION_LIMITS,
    DECISION_PROBLEMS,
    DECISION_STATE_VIEWS,
    DECISION_STATUSES,
  ]) {
    expect(Object.isFrozen(list)).toBe(true);
  }
  for (const entry of Object.values(INVOKE_CONTRACT)) {
    expect(Object.isFrozen(entry)).toBe(true);
  }
});

test("a runtime status with every state is accepted", () => {
  for (const state of RUNTIME_STATES) {
    expect(RuntimeStatusSchema.parse({ state, revision: 3 })).toEqual({
      state,
      revision: 3,
    });
  }
});

test("a runtime status drops unknown keys, also __proto__ and constructor", () => {
  const parsed = RuntimeStatusSchema.parse(
    JSON.parse(
      '{"state":"running","revision":1,"token":"secret","__proto__":{"polluted":true},"constructor":{"x":1}}',
    ),
  );

  expect(parsed).toEqual({ state: "running", revision: 1 });
  expect(Object.keys(parsed).sort()).toEqual(["revision", "state"]);
  expect(Object.hasOwn(parsed, "__proto__")).toBe(false);
  expect(Object.hasOwn(parsed, "constructor")).toBe(false);
  expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
});

test("a runtime status with a wrong state or revision is refused", () => {
  for (const value of [
    undefined,
    null,
    "running",
    {},
    { state: "running" },
    { revision: 0 },
    { state: "paused", revision: 0 },
    { state: "RUNNING", revision: 0 },
    { state: "running", revision: -1 },
    { state: "running", revision: 1.5 },
    { state: "running", revision: "1" },
    { state: "running", revision: Number.MAX_SAFE_INTEGER + 1 },
    { state: "running", revision: Number.NaN },
  ]) {
    expect(RuntimeStatusSchema.safeParse(value).success).toBe(false);
  }
});

/** The people action channels, which take IDs and names. */
const PEOPLE_ACTION_CHANNELS: ReadonlySet<string> = new Set([
  INVOKE_CHANNELS.definePerson,
  INVOKE_CHANNELS.renamePerson,
  INVOKE_CHANNELS.removePerson,
  INVOKE_CHANNELS.promotePerson,
  INVOKE_CHANNELS.demotePerson,
  INVOKE_CHANNELS.leaveWorkspace,
  INVOKE_CHANNELS.offerOwnership,
  INVOKE_CHANNELS.withdrawOwnershipOffer,
  INVOKE_CHANNELS.acceptOwnershipOffer,
]);

/** The invitation action channels, which take IDs, a lifetime, or a code. */
const INVITATION_ACTION_CHANNELS: ReadonlySet<string> = new Set([
  INVOKE_CHANNELS.createInvitation,
  INVOKE_CHANNELS.revokeInvitation,
  INVOKE_CHANNELS.previewInvitation,
  INVOKE_CHANNELS.acceptInvitation,
]);

/** The join request action channels, which take IDs and a name. */
const JOIN_REQUEST_ACTION_CHANNELS: ReadonlySet<string> = new Set([
  INVOKE_CHANNELS.approveJoinRequest,
  INVOKE_CHANNELS.denyJoinRequest,
  INVOKE_CHANNELS.denyAllJoinRequests,
  INVOKE_CHANNELS.blockJoinRequest,
  INVOKE_CHANNELS.unblockJoinRequest,
  INVOKE_CHANNELS.pauseJoinRequests,
  INVOKE_CHANNELS.resumeJoinRequests,
]);

/** The own join request action channels, which take IDs and a name. */
const OWN_JOIN_REQUEST_ACTION_CHANNELS: ReadonlySet<string> = new Set([
  INVOKE_CHANNELS.createJoinRequest,
  INVOKE_CHANNELS.withdrawJoinRequest,
]);

/** The project repository action channels, which take IDs and a name. */
/** The grant channels that take arguments (#342, #345). */
const GRANT_ACTION_CHANNELS: ReadonlySet<string> = new Set([
  INVOKE_CHANNELS.grantCapability,
  INVOKE_CHANNELS.revokeGrant,
  INVOKE_CHANNELS.listAgentGrants,
]);

const PROJECT_REPOSITORY_ACTION_CHANNELS: ReadonlySet<string> = new Set([
  INVOKE_CHANNELS.registerRepository,
  INVOKE_CHANNELS.removeRepository,
  INVOKE_CHANNELS.linkRepository,
  INVOKE_CHANNELS.unlinkRepository,
]);

test("the invoke channels except unmount, unlock, the sign-in start, select, open, the creates, the copy of the workspace ID, the chat's send, retry, and discard, the answer of a decision, the dismissal of new devices, the dismissal of ownership notices, the revocation of a device, the people actions, the invitation actions, the join request actions, the own join request actions, the project repository actions, the grant actions, the provider connection actions, the run request, the run stop, the stop of a running command, and the report of seen claims take no arguments and refuse any", () => {
  const channels = Object.entries(INVOKE_CONTRACT).filter(
    ([channel]) =>
      channel !== INVOKE_CHANNELS.unmountRepository &&
      channel !== INVOKE_CHANNELS.unlockDeviceKey &&
      channel !== INVOKE_CHANNELS.startSignIn &&
      channel !== INVOKE_CHANNELS.selectWorkspace &&
      channel !== INVOKE_CHANNELS.openProject &&
      channel !== INVOKE_CHANNELS.createWorkspace &&
      channel !== INVOKE_CHANNELS.createProject &&
      channel !== INVOKE_CHANNELS.copyWorkspaceId &&
      channel !== INVOKE_CHANNELS.sendChatMessage &&
      channel !== INVOKE_CHANNELS.retryChatMessage &&
      channel !== INVOKE_CHANNELS.discardChatMessage &&
      channel !== INVOKE_CHANNELS.answerDecision &&
      channel !== INVOKE_CHANNELS.dismissNewDevices &&
      channel !== INVOKE_CHANNELS.dismissOwnershipNotices &&
      channel !== INVOKE_CHANNELS.revokeDevice &&
      channel !== INVOKE_CHANNELS.markClaimsSeen &&
      !PEOPLE_ACTION_CHANNELS.has(channel) &&
      !INVITATION_ACTION_CHANNELS.has(channel) &&
      !JOIN_REQUEST_ACTION_CHANNELS.has(channel) &&
      !OWN_JOIN_REQUEST_ACTION_CHANNELS.has(channel) &&
      !PROJECT_REPOSITORY_ACTION_CHANNELS.has(channel) &&
      !GRANT_ACTION_CHANNELS.has(channel) &&
      channel !== INVOKE_CHANNELS.registerProviderConnection &&
      channel !== INVOKE_CHANNELS.removeProviderConnection &&
      channel !== INVOKE_CHANNELS.saveProviderKey &&
      channel !== INVOKE_CHANNELS.setProviderModel &&
      channel !== INVOKE_CHANNELS.removeProviderKey &&
      channel !== INVOKE_CHANNELS.checkProviderConnection &&
      channel !== INVOKE_CHANNELS.requestRun &&
      channel !== INVOKE_CHANNELS.takeRunRequestOutcome &&
      channel !== INVOKE_CHANNELS.stopRun &&
      channel !== INVOKE_CHANNELS.createAgent &&
      channel !== INVOKE_CHANNELS.stopShellCommand,
  );
  expect(channels).toHaveLength(Object.keys(INVOKE_CONTRACT).length - 56);
  for (const [, { args }] of channels) {
    expect(args.parse([])).toEqual([]);
    for (const value of [
      [undefined],
      [null],
      ["runtime:get-status"],
      [{ state: "running" }],
      [1, 2],
      undefined,
      {},
      "",
    ]) {
      expect(args.safeParse(value).success).toBe(false);
    }
  }
});

test("an error message of the contract never contains the input", () => {
  const result = RuntimeStatusSchema.safeParse({
    state: "secret-value",
    revision: "secret-number",
  });

  expect(result.success).toBe(false);
  expect(JSON.stringify(result.error?.issues)).not.toContain("secret");
});

const MOUNT_ID = "0b9e2f7c-5d0a-4c8e-9f3b-2a1d6e4c8b70";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function repository(
  overrides: Partial<MountedRepository> = {},
): MountedRepository {
  return {
    mountId: MOUNT_ID,
    name: "project",
    path: "/home/user/project",
    watching: true,
    state: {
      kind: "ready",
      branch: {
        name: "main",
        commit: COMMIT,
        upstream: "origin/main",
        ahead: 1,
        behind: 0,
      },
      changes: { staged: 1, unstaged: 2, untracked: 3, conflicted: 0 },
      remotes: [
        {
          name: "origin",
          fetchUrl: "https://example.com/project.git",
          pushUrl: null,
        },
      ],
    },
    ...overrides,
  };
}

function list(repositories: MountedRepository[]): RepositoryList {
  return { revision: 4, repositories };
}

test("the sign-in start takes no argument or one option with a known browser and no other key", () => {
  const { args } = INVOKE_CONTRACT[INVOKE_CHANNELS.startSignIn];

  expect(SIGN_IN_BROWSERS).toEqual(["default", "other"]);
  expect(args.parse([])).toEqual([]);
  for (const browser of SIGN_IN_BROWSERS) {
    expect(args.parse([{ browser }])).toEqual([{ browser }]);
  }
  for (const value of [
    [undefined],
    [null],
    [{}],
    ["other"],
    [{ browser: "chrome" }],
    [{ browser: "Other" }],
    [{ browser: "other " }],
    [{ browser: true }],
    [{ browser: ["other"] }],
    [{ browser: "other", login: "octocat" }],
    [{ browser: "other", url: "https://evil.example" }],
    [{ browser: "other" }, { browser: "other" }],
    [{ browser: "other" }, "extra"],
    { browser: "other" },
    undefined,
    "",
  ]) {
    expect(args.safeParse(value).success).toBe(false);
  }
  // An unknown key is refused rather than stripped, also one of the prototype.
  expect(
    StartSignInOptionsSchema.safeParse(
      JSON.parse('{"browser":"other","__proto__":{"browser":"default"}}'),
    ).success,
  ).toBe(false);
});

test("unmount takes exactly one mount ID", () => {
  const { args } = INVOKE_CONTRACT[INVOKE_CHANNELS.unmountRepository];

  expect(args.parse([MOUNT_ID])).toEqual([MOUNT_ID]);
  for (const value of [
    [],
    [MOUNT_ID, MOUNT_ID],
    ["not-a-uuid"],
    ["/home/user/project"],
    [1],
    [null],
    [{ mountId: MOUNT_ID }],
    [`${MOUNT_ID} `],
    MOUNT_ID,
  ]) {
    expect(args.safeParse(value).success).toBe(false);
  }
});

test("a repository list with every state is accepted", () => {
  const value = list([
    repository(),
    repository({ state: { kind: "loading" }, watching: false }),
    ...REPOSITORY_PROBLEMS.map((problem) =>
      repository({ state: { kind: "unavailable", problem } }),
    ),
    repository({
      state: {
        kind: "ready",
        branch: {
          name: null,
          commit: "a".repeat(64),
          upstream: null,
          ahead: null,
          behind: null,
        },
        changes: { staged: 0, unstaged: 0, untracked: 0, conflicted: 1 },
        remotes: [],
      },
    }),
  ]);

  expect(RepositoryListSchema.parse(value)).toEqual(value);
});

test("a repository list drops unknown keys at every level", () => {
  const parsed = RepositoryListSchema.parse({
    revision: 1,
    secret: "x",
    repositories: [
      {
        ...repository(),
        gitDir: "/home/user/project/.git",
        state: {
          ...(repository().state as object),
          index: "raw",
          remotes: [
            { name: "origin", fetchUrl: null, pushUrl: null, token: "x" },
          ],
        },
      },
    ],
  });

  expect(JSON.stringify(parsed)).not.toMatch(/secret|gitDir|raw|token/);
});

test("a repository list over the limits or with wrong values is refused", () => {
  const many = Array.from({ length: REPOSITORY_LIMITS.mounted + 1 }, () =>
    repository(),
  );
  const ready = repository().state;
  if (ready.kind !== "ready") {
    throw new Error("expected a ready state");
  }
  for (const value of [
    list(many),
    list([repository({ mountId: "1" })]),
    list([repository({ name: "" })]),
    list([repository({ name: "x".repeat(REPOSITORY_LIMITS.name + 1) })]),
    list([repository({ path: "x".repeat(REPOSITORY_LIMITS.path + 1) })]),
    list([
      repository({ state: { kind: "unavailable", problem: "other" } as never }),
    ]),
    list([repository({ state: { kind: "paused" } as never })]),
    list([
      repository({
        state: { ...ready, branch: { ...ready.branch, commit: "ABC" } },
      }),
    ]),
    list([
      repository({
        state: { ...ready, branch: { ...ready.branch, ahead: -1 } },
      }),
    ]),
    list([
      repository({
        state: {
          ...ready,
          branch: {
            ...ready.branch,
            name: "x".repeat(REPOSITORY_LIMITS.ref + 1),
          },
        },
      }),
    ]),
    list([
      repository({
        state: {
          ...ready,
          remotes: Array.from(
            { length: REPOSITORY_LIMITS.remotes + 1 },
            () => ({
              name: "origin",
              fetchUrl: null,
              pushUrl: null,
            }),
          ),
        },
      }),
    ]),
    list([
      repository({
        state: {
          ...ready,
          remotes: [
            {
              name: "origin",
              fetchUrl: "x".repeat(REPOSITORY_LIMITS.url + 1),
              pushUrl: null,
            },
          ],
        },
      }),
    ]),
    { revision: -1, repositories: [] },
  ]) {
    expect(RepositoryListSchema.safeParse(value).success).toBe(false);
  }
});

test("a mount result is mounted with an ID, cancelled, or refused with a known reason", () => {
  expect(
    MountResultSchema.parse({ outcome: "mounted", mountId: MOUNT_ID }),
  ).toEqual({ outcome: "mounted", mountId: MOUNT_ID });
  expect(MountResultSchema.parse({ outcome: "cancelled", path: "/x" })).toEqual(
    { outcome: "cancelled" },
  );
  for (const reason of MOUNT_REFUSALS) {
    expect(MountResultSchema.parse({ outcome: "refused", reason })).toEqual({
      outcome: "refused",
      reason,
    });
  }
  for (const value of [
    { outcome: "mounted" },
    { outcome: "mounted", mountId: "x" },
    { outcome: "refused", reason: "fatal: not a git repository" },
    { outcome: "refused" },
    { outcome: "done" },
  ]) {
    expect(MountResultSchema.safeParse(value).success).toBe(false);
  }
});

const DEVICE_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3";
/** The end of the device's sign-in, as the device record keeps it (D4). */
const SIGN_IN_EXPIRES_AT = "2026-12-02T10:00:00.000Z";
const AUTHORIZE_URL =
  "https://api.mymandev.example/auth/github/authorize?code_challenge=x&state=y";

function accountStatus(overrides: Partial<AccountStatus> = {}): AccountStatus {
  return {
    revision: 3,
    account: {
      kind: "signed_in",
      login: "octocat",
      displayName: "The Octocat",
      deviceId: DEVICE_ID,
      signInExpiresAt: SIGN_IN_EXPIRES_AT,
    },
    signIn: { kind: "idle" },
    lastOutcome: null,
    deviceKey: "ready",
    replacementPending: false,
    apiOrigin: "set",
    device: "signed_in",
    ...overrides,
  };
}

test("an account status with every sign-in state, outcome, and key state is accepted", () => {
  const values: AccountStatus[] = [
    accountStatus(),
    accountStatus({ account: { kind: "signed_out" } }),
    accountStatus({ account: { kind: "hidden" }, device: "signed_out" }),
    accountStatus({ signIn: { kind: "starting" } }),
    accountStatus({ signIn: { kind: "completing" } }),
    accountStatus({
      signIn: { kind: "waiting", pairingCode: "012345", opened: true },
    }),
    accountStatus({
      signIn: {
        kind: "waiting",
        pairingCode: "999999",
        opened: false,
        authorizeUrl: AUTHORIZE_URL,
        warning: "Do not share this address.",
        browser: "default",
      },
    }),
    accountStatus({
      signIn: {
        kind: "waiting",
        pairingCode: "999999",
        opened: false,
        authorizeUrl: AUTHORIZE_URL,
        warning: "Do not share this address.",
        browser: "other",
      },
    }),
    accountStatus({
      lastOutcome: { code: "device_account_mismatch", deviceLogin: "hubot" },
    }),
    accountStatus({
      lastOutcome: {
        code: "replacement_pending",
        retryAfter: "2026-11-06T10:10:00.000Z",
      },
    }),
    ...SIGN_IN_OUTCOME_CODES.map((code) =>
      accountStatus({ lastOutcome: { code } }),
    ),
    ...DEVICE_KEY_STATES.map((deviceKey) => accountStatus({ deviceKey })),
    ...API_ORIGIN_STATES.map((apiOrigin) => accountStatus({ apiOrigin })),
    accountStatus({ replacementPending: true }),
    // The end of the wait after a first refusal of both keys (#303).
    accountStatus({
      replacementPending: true,
      device: "auth_failed",
      lostKeyWaitEnd: "2026-11-06T10:10:00.000Z",
    }),
    ...DEVICE_STATES.map((device) => accountStatus({ device })),
    ...DEVICE_NOTES_PROBLEMS.map((deviceNotes) =>
      accountStatus({ device: "unavailable", deviceNotes }),
    ),
  ];

  for (const value of values) {
    expect(AccountStatusSchema.parse(value)).toEqual(value);
  }
});

test("an account status keeps only the narrow fields", () => {
  const parsed = AccountStatusSchema.parse({
    ...accountStatus({
      signIn: {
        kind: "waiting",
        pairingCode: "123456",
        opened: false,
        authorizeUrl: AUTHORIZE_URL,
        warning: "Do not share this address.",
        browser: "other",
      },
    }),
    account: {
      kind: "signed_in",
      login: "octocat",
      displayName: "The Octocat",
      deviceId: DEVICE_ID,
      userId: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a4",
      publicKey: "ab".repeat(32),
      signInExpiresAt: SIGN_IN_EXPIRES_AT,
    },
    lastOutcome: { code: "signed_in", account: { login: "octocat" } },
    code: "mmdc_secret",
    codeVerifier: "verifier",
    accessToken: "mmda_secret",
  });

  // The sign-in expiry (D4 on #95) is the only time of the account.
  expect(Object.keys(parsed.account).sort()).toEqual([
    "deviceId",
    "displayName",
    "kind",
    "login",
    "signInExpiresAt",
  ]);
  expect(parsed.account).toMatchObject({ signInExpiresAt: SIGN_IN_EXPIRES_AT });
  expect(JSON.stringify(parsed)).not.toMatch(
    /userId|publicKey|mmdc_|verifier|mmda_|accessToken/,
  );

  // The end of the wait after a first refusal of both keys (#303) is a
  // time and nothing else, and it is absent without a wait.
  expect(
    Object.keys(AccountStatusSchema.parse(accountStatus({}))),
  ).not.toContain("lostKeyWaitEnd");

  // The time after which a new sign-in can start (#199) comes alone.
  expect(
    AccountStatusSchema.parse({
      ...accountStatus({}),
      lastOutcome: {
        code: "replacement_pending",
        retryAfter: "2026-11-06T10:10:00.000Z",
        publicKey: "ab".repeat(32),
        deviceId: DEVICE_ID,
      },
    }).lastOutcome,
  ).toEqual({
    code: "replacement_pending",
    retryAfter: "2026-11-06T10:10:00.000Z",
  });

  // The end of the wait of an uncertain `rate_limited` and of the daily
  // limit of new devices (#269) comes alone too: no API code, no header,
  // and no duration, which would go stale on screen.
  for (const code of ["uncertain_refusal", "device_daily_limit"] as const) {
    expect(
      AccountStatusSchema.parse({
        ...accountStatus({}),
        lastOutcome: {
          code,
          retryAfter: "2026-11-15T09:53:20.000Z",
          retryAfterMs: 86_000_000,
          retryAfterSeconds: 86_000,
          apiError: "rate_limited",
        },
      }).lastOutcome,
      code,
    ).toEqual({ code, retryAfter: "2026-11-15T09:53:20.000Z" });
    // Without a usable `Retry-After`, the code comes without a time.
    expect(
      AccountStatusSchema.parse(accountStatus({ lastOutcome: { code } }))
        .lastOutcome,
      code,
    ).toEqual({ code });
  }
  expect(SIGN_IN_RETRY_CODES).toEqual([
    "replacement_pending",
    "device_daily_limit",
    "uncertain_refusal",
  ]);

  // A hidden account (#195) carries nothing but its kind.
  expect(
    AccountStatusSchema.parse({
      ...accountStatus({ device: "signed_out" }),
      account: {
        kind: "hidden",
        login: "octocat",
        displayName: "The Octocat",
        deviceId: DEVICE_ID,
      },
    }).account,
  ).toEqual({ kind: "hidden" });
});

test("an account status with a wrong value is refused", () => {
  const waiting = {
    kind: "waiting",
    pairingCode: "123456",
    opened: false,
    authorizeUrl: AUTHORIZE_URL,
    warning: "Do not share this address.",
    browser: "other",
  } as const;
  for (const value of [
    accountStatus({ revision: -1 }),
    accountStatus({ deviceKey: "lost" as never }),
    accountStatus({ apiOrigin: "maybe" as never }),
    accountStatus({ device: "lost" as never }),
    accountStatus({ device: undefined as never }),
    accountStatus({ lastOutcome: { code: "fatal: no answer" as never } }),
    accountStatus({
      lastOutcome: { code: "device_account_mismatch", deviceLogin: "a b" },
    }),
    // `retryAfter` belongs to `replacement_pending` (#199), to
    // `device_daily_limit`, and to `uncertain_refusal` (#269) only. Every
    // other code refuses it, among them `device_limit`, which no wait
    // frees.
    ...SIGN_IN_OUTCOME_CODES.filter(
      (code) =>
        code !== "replacement_pending" &&
        code !== "device_daily_limit" &&
        code !== "uncertain_refusal",
    ).map((code) =>
      accountStatus({
        lastOutcome: { code, retryAfter: "2026-11-06T10:10:00.000Z" },
      }),
    ),
    // With each of the three, it is a time in UTC, never a duration.
    ...(
      [
        "replacement_pending",
        "device_daily_limit",
        "uncertain_refusal",
      ] as const
    ).flatMap((code) =>
      [
        "2026-11-06T13:10:00.000+03:00",
        "2026-11-06T10:10:00",
        "2026-11-06",
        "in 10 minutes",
        "",
        1_793_000_000_000,
        86_000_000,
        null,
      ].map((retryAfter) =>
        accountStatus({
          lastOutcome: { code, retryAfter: retryAfter as never },
        }),
      ),
    ),
    accountStatus({
      account: {
        kind: "signed_in",
        login: "-".repeat(40),
        displayName: "x",
        deviceId: DEVICE_ID,
        signInExpiresAt: SIGN_IN_EXPIRES_AT,
      },
    }),
    accountStatus({
      account: {
        kind: "signed_in",
        login: "octocat",
        displayName: "",
        deviceId: DEVICE_ID,
        signInExpiresAt: SIGN_IN_EXPIRES_AT,
      },
    }),
    accountStatus({
      account: {
        kind: "signed_in",
        login: "octocat",
        displayName: "x".repeat(ACCOUNT_LIMITS.displayName + 1),
        deviceId: DEVICE_ID,
        signInExpiresAt: SIGN_IN_EXPIRES_AT,
      },
    }),
    accountStatus({
      account: {
        kind: "signed_in",
        login: "octocat",
        displayName: "x",
        deviceId: "not-a-uuid",
        signInExpiresAt: SIGN_IN_EXPIRES_AT,
      },
    }),
    // The sign-in expiry (D4 on #95) is required, in UTC with milliseconds,
    // as the protocol and the device record write it, and a real time.
    ...[
      "2026-12-02T13:00:00.000+03:00",
      "2026-12-02T10:00:00Z",
      "2026-12-02T10:00:00.000000Z",
      "2026-12-02T10:00:00.000",
      "2026-02-30T10:00:00.000Z",
      "2026-12-02",
      `2026-12-02T10:00:00.000Z${" ".repeat(1000)}`,
      "in 30 days",
      "",
      1_796_205_600_000,
      null,
      undefined,
    ].map((signInExpiresAt) =>
      accountStatus({
        account: {
          kind: "signed_in",
          login: "octocat",
          displayName: "The Octocat",
          deviceId: DEVICE_ID,
          signInExpiresAt: signInExpiresAt as never,
        },
      }),
    ),
    accountStatus({ signIn: { ...waiting, pairingCode: "12345" } }),
    accountStatus({ signIn: { ...waiting, pairingCode: "abcdef" } }),
    accountStatus({
      signIn: { kind: "waiting", pairingCode: "123456" } as never,
    }),
    accountStatus({
      signIn: {
        kind: "waiting",
        pairingCode: "123456",
        opened: false,
      } as never,
    }),
    accountStatus({
      signIn: { ...waiting, authorizeUrl: "javascript:alert(1)" },
    }),
    accountStatus({
      signIn: { ...waiting, authorizeUrl: "file:///etc/passwd" },
    }),
    accountStatus({
      signIn: {
        ...waiting,
        authorizeUrl: `${AUTHORIZE_URL}${"x".repeat(ACCOUNT_LIMITS.authorizeUrl)}`,
      },
    }),
    accountStatus({
      signIn: { ...waiting, warning: "x".repeat(ACCOUNT_LIMITS.warning + 1) },
    }),
    accountStatus({ signIn: { ...waiting, browser: "Other" as never } }),
    accountStatus({ signIn: { ...waiting, browser: undefined as never } }),
    accountStatus({ signIn: { kind: "open" } as never }),
    // The end of the wait after a first refusal of both keys (#303) is a
    // time in UTC too, never a duration.
    ...[
      "2026-11-06T13:10:00.000+03:00",
      "2026-11-06T10:10:00",
      "in 10 minutes",
      "",
      600_000,
      null,
    ].map((lostKeyWaitEnd) =>
      accountStatus({ lostKeyWaitEnd: lostKeyWaitEnd as never }),
    ),
    // Why the device waits for its notes is a fixed code, never what they
    // hold.
    ...["corrupt", "", null, { removal: { deviceId: DEVICE_ID } }].map(
      (deviceNotes) =>
        accountStatus({
          device: "unavailable",
          deviceNotes: deviceNotes as never,
        }),
    ),
  ]) {
    expect(AccountStatusSchema.safeParse(value).success).toBe(false);
  }
});

test("unlock takes exactly one passphrase string within the limit", () => {
  const { args } = INVOKE_CONTRACT[INVOKE_CHANNELS.unlockDeviceKey];

  expect(args.parse(["correct horse"])).toEqual(["correct horse"]);
  expect(args.parse(["x".repeat(ACCOUNT_LIMITS.passphrase)])).toHaveLength(1);
  for (const value of [
    [],
    [""],
    ["x".repeat(ACCOUNT_LIMITS.passphrase + 1)],
    ["a", "b"],
    [1],
    [null],
    [{ passphrase: "x" }],
    "correct horse",
  ]) {
    expect(args.safeParse(value).success).toBe(false);
  }
});

test("a refused passphrase is not repeated in the error", () => {
  const { args } = INVOKE_CONTRACT[INVOKE_CHANNELS.unlockDeviceKey];
  const result = args.safeParse([`secret-passphrase${"x".repeat(5000)}`]);

  expect(result.success).toBe(false);
  expect(JSON.stringify(result.error?.issues)).not.toContain(
    "secret-passphrase",
  );
});

test("the results of start, unlock, and forget hold only fixed values", () => {
  for (const value of [
    { outcome: "started" },
    ...START_SIGN_IN_REFUSALS.map((reason) => ({ outcome: "refused", reason })),
    ...SIGN_IN_OUTCOME_CODES.map((code) => ({ outcome: "failed", code })),
  ]) {
    expect(StartSignInResultSchema.parse(value)).toEqual(value);
  }
  for (const value of [
    { outcome: "unlocked" },
    { outcome: "failed" },
    ...UNLOCK_REFUSALS.map((reason) => ({ outcome: "refused", reason })),
  ]) {
    expect(UnlockResultSchema.parse(value)).toEqual(value);
  }
  for (const value of [
    { outcome: "forgotten", removedAtServer: true },
    { outcome: "forgotten", removedAtServer: false },
    { outcome: "cancelled" },
    { outcome: "failed" },
    ...FORGET_REFUSALS.map((reason) => ({ outcome: "refused", reason })),
  ]) {
    expect(ForgetResultSchema.parse(value)).toEqual(value);
  }
  expect(
    UnlockResultSchema.parse({ outcome: "unlocked", passphrase: "secret" }),
  ).toEqual({ outcome: "unlocked" });
  for (const [schema, value] of [
    [StartSignInResultSchema, { outcome: "refused", reason: "other" }],
    [StartSignInResultSchema, { outcome: "failed", code: "other" }],
    [UnlockResultSchema, { outcome: "refused", reason: "other" }],
    [ForgetResultSchema, { outcome: "refused", reason: "other" }],
    [ForgetResultSchema, { outcome: "deleted" }],
    [ForgetResultSchema, { outcome: "forgotten" }],
  ] as const) {
    expect(schema.safeParse(value).success).toBe(false);
  }
});

test("the results of sign-out and removal hold only fixed values", () => {
  const refusals = DEVICE_ACTION_REFUSALS.map((reason) => ({
    outcome: "refused",
    reason,
  }));
  const failures = DEVICE_ACTION_FAILURES.map((reason) => ({
    outcome: "failed",
    reason,
  }));
  for (const value of [
    { outcome: "signed_out" },
    { outcome: "pending" },
    ...refusals,
    ...failures,
  ]) {
    expect(SignOutResultSchema.parse(value)).toEqual(value);
  }
  for (const value of [
    { outcome: "removed" },
    { outcome: "pending" },
    { outcome: "cancelled" },
    ...refusals,
    ...failures,
  ]) {
    expect(RemoveDeviceResultSchema.parse(value)).toEqual(value);
  }
  expect(
    SignOutResultSchema.parse({ outcome: "pending", accessToken: "mmda_x" }),
  ).toEqual({ outcome: "pending" });

  for (const [schema, value] of [
    [SignOutResultSchema, { outcome: "failed", reason: "other" }],
    [SignOutResultSchema, { outcome: "refused", reason: "other" }],
    // The device list has its own channels, so no device action is refused
    // as too soon.
    [SignOutResultSchema, { outcome: "refused", reason: "too_soon" }],
    [RemoveDeviceResultSchema, { outcome: "refused", reason: "too_soon" }],
    [SignOutResultSchema, { outcome: "removed" }],
    [RemoveDeviceResultSchema, { outcome: "signed_out" }],
    [RemoveDeviceResultSchema, { outcome: "failed" }],
  ] as const) {
    expect(schema.safeParse(value).success).toBe(false);
  }
});

test("sign-out, removal, and the device list's reads and load take no argument", () => {
  for (const channel of [
    INVOKE_CHANNELS.signOut,
    INVOKE_CHANNELS.removeDevice,
    INVOKE_CHANNELS.getDeviceList,
    INVOKE_CHANNELS.subscribeDeviceList,
    INVOKE_CHANNELS.loadDeviceList,
  ]) {
    const { args } = INVOKE_CONTRACT[channel];
    expect(args.parse([])).toEqual([]);
    for (const value of [[undefined], [true], [{ deviceId: DEVICE_ID }]]) {
      expect(args.safeParse(value).success).toBe(false);
    }
  }
});

test("the dismissal of new devices takes 1 to 10 device IDs, each a lowercase UUIDv7", () => {
  const { args } = INVOKE_CONTRACT[INVOKE_CHANNELS.dismissNewDevices];
  const most = Array.from(
    { length: DEVICE_LIST_LIMITS.newDevices },
    (_, n) =>
      `0192f2a0-7c3e-7a1b-8c4d-5e6f7081${n.toString(16).padStart(4, "0")}`,
  );
  expect(args.parse([[DEVICE_ID]])).toEqual([[DEVICE_ID]]);
  expect(args.parse([most])).toEqual([most]);
  for (const value of [
    [],
    [[]],
    [DEVICE_ID],
    [[DEVICE_ID], [DEVICE_ID]],
    [[DEVICE_ID.toUpperCase()]],
    [["0192f2a0-7c3e-4a1b-8c4d-5e6f708192a3"]],
    [[`${DEVICE_ID} `]],
    [[null]],
    [[...most, DEVICE_ID]],
  ]) {
    expect(args.safeParse(value).success, JSON.stringify(value)).toBe(false);
  }
});

const DEVICE_VIEW = Object.freeze({
  id: DEVICE_ID,
  label: "Mac",
  platform: "macos",
  createdAt: "2026-10-01T10:00:00.000Z",
  lastSeenAt: "2026-11-02T09:00:00.000Z",
  lastSignInAt: "2026-11-02T08:00:00.000Z",
  signInExpiresAt: "2026-12-02T08:00:00.000Z",
  revokedAt: null,
  current: true,
});

const NEW_DEVICE = Object.freeze({
  id: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192b4",
  label: "Work laptop",
  platform: "windows",
  createdAt: "2026-11-09T09:00:00.000Z",
});

const DEVICE_LIST = Object.freeze({
  revision: 4,
  devices: [
    DEVICE_VIEW,
    {
      ...DEVICE_VIEW,
      id: NEW_DEVICE.id,
      platform: "windows",
      lastSeenAt: null,
      revokedAt: "2026-11-09T10:00:00.000Z",
      current: false,
    },
  ],
  registrationLockedUntil: "2026-11-16T10:00:00.000Z",
  newDevices: [NEW_DEVICE],
  lostDeviceAdvice: false,
});

test("a device list view holds the devices, the lock, and the notices, and a problem only while unavailable", () => {
  for (const status of ["signed_out", "loading", "ready"] as const) {
    const value = { status, ...DEVICE_LIST };
    expect(DeviceListViewSchema.parse(value)).toEqual(value);
  }
  for (const problem of DEVICE_LIST_PROBLEMS) {
    const value = { status: "unavailable", problem, ...DEVICE_LIST };
    expect(DeviceListViewSchema.parse(value)).toEqual(value);
  }
  const empty = {
    status: "ready",
    revision: 0,
    devices: [],
    registrationLockedUntil: null,
    newDevices: [],
    lostDeviceAdvice: true,
  };
  expect(DeviceListViewSchema.parse(empty)).toEqual(empty);
  // A label counts characters, as the protocol does: 64 characters outside
  // the Basic Multilingual Plane fit.
  const astral = "\u{1F4BB}".repeat(DEVICE_LIST_LIMITS.label);
  expect(
    DeviceListViewSchema.safeParse({
      status: "ready",
      ...DEVICE_LIST,
      devices: [{ ...DEVICE_VIEW, label: astral }],
      newDevices: [{ ...NEW_DEVICE, label: astral }],
    }).success,
  ).toBe(true);

  // Unknown fields are dropped, also inside a device and a notice: no user
  // ID or token crosses.
  const parsed = DeviceListViewSchema.parse({
    status: "ready",
    ...DEVICE_LIST,
    devices: [{ ...DEVICE_VIEW, publicKey: "ab".repeat(32), userId: "x" }],
    newDevices: [{ ...NEW_DEVICE, userId: "x" }],
    accessToken: "mmda_secret",
  });
  expect(JSON.stringify(parsed)).not.toMatch(/publicKey|userId|mmda_/);

  const ready = { status: "ready", ...DEVICE_LIST };
  for (const value of [
    { ...DEVICE_LIST, status: "unavailable" },
    { ...DEVICE_LIST, status: "unavailable", problem: "not_found" },
    { ...DEVICE_LIST, status: "idle" },
    { ...ready, revision: -1 },
    { ...ready, registrationLockedUntil: "next week" },
    {
      ...ready,
      devices: Array.from(
        { length: DEVICE_LIST_LIMITS.devices + 1 },
        () => DEVICE_VIEW,
      ),
    },
    {
      ...ready,
      newDevices: Array.from(
        { length: DEVICE_LIST_LIMITS.newDevices + 1 },
        () => NEW_DEVICE,
      ),
    },
    // A device ID crosses as a lowercase UUIDv7 only.
    { ...ready, devices: [{ ...DEVICE_VIEW, id: "x" }] },
    {
      ...ready,
      devices: [{ ...DEVICE_VIEW, id: DEVICE_ID.toUpperCase() }],
    },
    {
      ...ready,
      devices: [{ ...DEVICE_VIEW, id: "0192f2a0-7c3e-4a1b-8c4d-5e6f708192a3" }],
    },
    { ...ready, devices: [{ ...DEVICE_VIEW, label: "" }] },
    {
      ...ready,
      devices: [{ ...DEVICE_VIEW, label: `${astral}x` }],
    },
    { ...ready, devices: [{ ...DEVICE_VIEW, platform: "android" }] },
    { ...ready, devices: [{ ...DEVICE_VIEW, lastSeenAt: "yesterday" }] },
    { ...ready, devices: [{ ...DEVICE_VIEW, createdAt: null }] },
    { ...ready, devices: [{ ...DEVICE_VIEW, lastSignInAt: undefined }] },
    { ...ready, devices: [{ ...DEVICE_VIEW, signInExpiresAt: null }] },
    { ...ready, devices: [{ ...DEVICE_VIEW, revokedAt: "removed" }] },
    { ...ready, devices: [{ ...DEVICE_VIEW, current: "yes" }] },
    { ...ready, newDevices: [{ ...NEW_DEVICE, id: "x" }] },
    { ...ready, newDevices: [{ ...NEW_DEVICE, label: "" }] },
    { ...ready, newDevices: [{ ...NEW_DEVICE, platform: "ios" }] },
    { ...ready, newDevices: [{ ...NEW_DEVICE, createdAt: "today" }] },
    // The advice is a flag of the list, never missing.
    { ...ready, lostDeviceAdvice: "yes" },
    { ...ready, lostDeviceAdvice: undefined },
  ]) {
    expect(
      DeviceListViewSchema.safeParse(value).success,
      JSON.stringify(value).slice(0, 120),
    ).toBe(false);
  }
  expect(DEVICE_LIST_STATUSES).toEqual([
    "signed_out",
    "loading",
    "ready",
    "unavailable",
  ]);
  expect(DEVICE_PLATFORMS).toEqual(["windows", "macos", "linux"]);
});

test("the device list's load answers loading or a fixed refusal, and its dismissal a boolean", () => {
  const load = INVOKE_CONTRACT[INVOKE_CHANNELS.loadDeviceList].result;
  expect(load).toBe(DeviceListLoadResultSchema);
  expect(load.parse({ outcome: "loading" })).toEqual({ outcome: "loading" });
  for (const reason of DEVICE_LIST_LOAD_REFUSALS) {
    expect(load.parse({ outcome: "refused", reason })).toEqual({
      outcome: "refused",
      reason,
    });
  }
  for (const value of [
    { outcome: "listed" },
    { outcome: "refused", reason: "busy" },
    { outcome: "refused" },
    "loading",
  ]) {
    expect(load.safeParse(value).success).toBe(false);
  }
  const dismiss = INVOKE_CONTRACT[INVOKE_CHANNELS.dismissNewDevices].result;
  expect(dismiss.parse(true)).toBe(true);
  expect(dismiss.safeParse("yes").success).toBe(false);
  // The dismissal of the advice takes nothing and answers a boolean.
  const advice = INVOKE_CONTRACT[INVOKE_CHANNELS.dismissLostDeviceAdvice];
  expect(advice.args.parse([])).toEqual([]);
  for (const value of [[true], [{ force: true }], [undefined]]) {
    expect(advice.args.safeParse(value).success).toBe(false);
  }
  expect(advice.result.parse(false)).toBe(false);
  expect(advice.result.safeParse("yes").success).toBe(false);
  for (const channel of [
    INVOKE_CHANNELS.getDeviceList,
    INVOKE_CHANNELS.subscribeDeviceList,
  ]) {
    expect(INVOKE_CONTRACT[channel].result).toBe(DeviceListViewSchema);
  }
  expect(EVENT_CONTRACT[EVENT_CHANNELS.deviceListChanged]).toBe(
    DeviceListViewSchema,
  );
});

test("the revocation of another device takes one device ID, a lowercase UUIDv7, and the reason removed or lost", () => {
  const { args } = INVOKE_CONTRACT[INVOKE_CHANNELS.revokeDevice];
  expect(OTHER_DEVICE_REVOCATIONS).toEqual(["removed", "lost"]);
  for (const reason of OTHER_DEVICE_REVOCATIONS) {
    expect(args.parse([DEVICE_ID, reason])).toEqual([DEVICE_ID, reason]);
  }
  for (const value of [
    [],
    [DEVICE_ID],
    ["lost"],
    [DEVICE_ID, "lost", "extra"],
    [DEVICE_ID, "replaced"],
    [DEVICE_ID, "account_erased"],
    [DEVICE_ID, "LOST"],
    [DEVICE_ID, undefined],
    [DEVICE_ID.toUpperCase(), "lost"],
    // A UUID of another version.
    ["0192f2a0-7c3e-4a1b-8c4d-5e6f708192a3", "lost"],
    [`${DEVICE_ID} `, "removed"],
    [[DEVICE_ID], "removed"],
    [{ id: DEVICE_ID }, "removed"],
    [null, "removed"],
  ]) {
    expect(args.safeParse(value).success, JSON.stringify(value)).toBe(false);
  }
});

test("the device actions of the device list answer from a fixed set, and an uncertain answer is unknown, never a failure", () => {
  const revoke = INVOKE_CONTRACT[INVOKE_CHANNELS.revokeDevice].result;
  const lift = INVOKE_CONTRACT[INVOKE_CHANNELS.liftRegistrationLock].result;
  expect(revoke).toBe(RevokeOtherDeviceResultSchema);
  expect(lift).toBe(LiftRegistrationLockResultSchema);
  expect(REVOKE_DEVICE_REFUSALS).toEqual([
    "unavailable",
    "not_signed_in",
    "current_device",
    "not_listed",
  ]);
  expect(LIFT_REGISTRATION_LOCK_REFUSALS).toEqual([
    "unavailable",
    "not_signed_in",
    "no_lock",
  ]);
  // The failures of the other device actions without the uncertain
  // answers, and the revoke route's own refusals.
  const uncertain = ["no_answer", "server_error", "unexpected_response"];
  expect([...DEVICE_LIST_ACTION_FAILURES].sort()).toEqual(
    [
      ...DEVICE_ACTION_FAILURES.filter((code) => !uncertain.includes(code)),
      "not_found",
      "conflict",
    ].sort(),
  );

  const revokeAccepted: unknown[] = [
    ...OTHER_DEVICE_REVOCATIONS.map((reason) => ({
      outcome: "revoked",
      reason,
    })),
    { outcome: "cancelled" },
    { outcome: "unknown" },
    ...REVOKE_DEVICE_REFUSALS.map((reason) => ({ outcome: "refused", reason })),
    ...DEVICE_LIST_ACTION_FAILURES.map((reason) => ({
      outcome: "failed",
      reason,
    })),
  ];
  for (const value of revokeAccepted) {
    expect(revoke.parse(value), JSON.stringify(value)).toEqual(value);
  }
  const liftAccepted: unknown[] = [
    { outcome: "lifted" },
    { outcome: "cancelled" },
    { outcome: "unknown" },
    ...LIFT_REGISTRATION_LOCK_REFUSALS.map((reason) => ({
      outcome: "refused",
      reason,
    })),
    ...DEVICE_LIST_ACTION_FAILURES.map((reason) => ({
      outcome: "failed",
      reason,
    })),
  ];
  for (const value of liftAccepted) {
    expect(lift.parse(value), JSON.stringify(value)).toEqual(value);
  }
  for (const value of [
    { outcome: "revoked" },
    { outcome: "revoked", reason: "replaced" },
    { outcome: "refused", reason: "no_lock" },
    { outcome: "refused", reason: "busy" },
    ...uncertain.map((reason) => ({ outcome: "failed", reason })),
    { outcome: "lifted" },
    "revoked",
  ]) {
    expect(revoke.safeParse(value).success, JSON.stringify(value)).toBe(false);
  }
  for (const value of [
    { outcome: "revoked", reason: "lost" },
    { outcome: "refused", reason: "not_listed" },
    { outcome: "refused", reason: "current_device" },
    ...uncertain.map((reason) => ({ outcome: "failed", reason })),
  ]) {
    expect(lift.safeParse(value).success, JSON.stringify(value)).toBe(false);
  }
  // Unknown keys are dropped.
  expect(
    revoke.parse({ outcome: "revoked", reason: "lost", deviceId: DEVICE_ID }),
  ).toEqual({ outcome: "revoked", reason: "lost" });
  expect(lift.parse({ outcome: "lifted", until: "later" })).toEqual({
    outcome: "lifted",
  });
});

test("a connection status holds a reason and a retry time only where its state has them", () => {
  const accepted: unknown[] = [
    { state: "offline", revision: 0 },
    ...CONNECTION_OFFLINE_REASONS.map((reason) => ({
      state: "offline",
      reason,
      revision: 1,
    })),
    { state: "connecting", revision: 2 },
    { state: "authenticating", revision: 3 },
    { state: "connected", revision: 4 },
    ...CONNECTION_WAITING_REASONS.map((reason) => ({
      state: "waiting",
      reason,
      retryAt: "2026-11-03T10:00:01.000Z",
      revision: 5,
    })),
    ...CONNECTION_STOP_REASONS.map((reason) => ({
      state: "stopped",
      reason,
      revision: 6,
    })),
  ];
  for (const value of accepted) {
    expect(ConnectionStatusSchema.parse(value)).toEqual(value);
  }
  expect(
    new Set(accepted.map((value) => (value as { state: string }).state)),
  ).toEqual(new Set(CONNECTION_STATES));

  // Unknown keys are dropped, also a reason or a time where the state has none.
  expect(
    ConnectionStatusSchema.parse({
      state: "connected",
      reason: "connection_lost",
      retryAt: "2026-11-03T10:00:01.000Z",
      nonce: "secret",
      revision: 7,
    }),
  ).toEqual({ state: "connected", revision: 7 });

  for (const value of [
    { state: "waiting", reason: "connection_lost", revision: 1 },
    { state: "waiting", retryAt: "2026-11-03T10:00:01.000Z", revision: 1 },
    {
      state: "waiting",
      reason: "auth_failed",
      retryAt: "2026-11-03T10:00:01.000Z",
      revision: 1,
    },
    {
      state: "waiting",
      reason: "timeout",
      retryAt: "tomorrow",
      revision: 1,
    },
    { state: "stopped", revision: 1 },
    { state: "stopped", reason: "timeout", revision: 1 },
    { state: "offline", reason: "auth_failed", revision: 1 },
    { state: "online", revision: 1 },
    { state: "connected", revision: -1 },
    { state: "connected", revision: 1.5 },
    { state: "connected" },
  ]) {
    expect(ConnectionStatusSchema.safeParse(value).success).toBe(false);
  }
});

test("a reconnect result is reconnecting or refused with a known reason", () => {
  expect(ReconnectResultSchema.parse({ outcome: "reconnecting" })).toEqual({
    outcome: "reconnecting",
  });
  for (const reason of RECONNECT_REFUSALS) {
    expect(
      ReconnectResultSchema.parse({ outcome: "refused", reason, extra: 1 }),
    ).toEqual({ outcome: "refused", reason });
  }
  for (const value of [
    { outcome: "refused" },
    { outcome: "refused", reason: "busy" },
    { outcome: "connected" },
    true,
  ]) {
    expect(ReconnectResultSchema.safeParse(value).success).toBe(false);
  }
});

const WORKSPACE_ID = "019a5b2c-3d4e-7f60-8a1b-2c3d4e5f6a7b";
const PROJECT_ID = "019a5b2c-3d4e-7f60-9a1b-2c3d4e5f6a7c";

function workspaceView(overrides: Record<string, unknown> = {}) {
  return {
    revision: 3,
    status: "ready",
    workspaces: [{ id: WORKSPACE_ID, name: "Team" }],
    selectedWorkspaceId: WORKSPACE_ID,
    projects: [{ id: PROJECT_ID, name: "Desktop" }],
    openProjectId: PROJECT_ID,
    ...overrides,
  };
}

/** IDs that are not a lowercase UUIDv7, and values that are not strings. */
const NOT_PROTOCOL_IDS: readonly unknown[] = [
  "",
  "workspace",
  // A UUID of version 4, and of version 7 with a wrong variant.
  "0b9e2f7c-5d0a-4c8e-9f3b-2a1d6e4c8b70",
  "019a5b2c-3d4e-7f60-ca1b-2c3d4e5f6a7b",
  WORKSPACE_ID.toUpperCase(),
  `${WORKSPACE_ID} `,
  ` ${WORKSPACE_ID}`,
  `{${WORKSPACE_ID}}`,
  WORKSPACE_ID.replaceAll("-", ""),
  `${WORKSPACE_ID}${"0".repeat(10_000)}`,
  "x".repeat(1_000_000),
  1,
  true,
  {},
  { id: WORKSPACE_ID },
  [WORKSPACE_ID],
  undefined,
];

test("select takes exactly one lowercase UUIDv7 and refuses anything else", () => {
  const { args } = INVOKE_CONTRACT[INVOKE_CHANNELS.selectWorkspace];

  expect(args.parse([WORKSPACE_ID])).toEqual([WORKSPACE_ID]);
  for (const value of NOT_PROTOCOL_IDS) {
    expect(args.safeParse([value]).success, String(value)).toBe(false);
  }
  for (const value of [
    [],
    [null],
    [WORKSPACE_ID, WORKSPACE_ID],
    [WORKSPACE_ID, undefined],
    [WORKSPACE_ID, { force: true }],
    WORKSPACE_ID,
    undefined,
  ]) {
    expect(args.safeParse(value).success).toBe(false);
  }
});

test("open takes exactly one lowercase UUIDv7 or null and refuses anything else", () => {
  const { args } = INVOKE_CONTRACT[INVOKE_CHANNELS.openProject];

  expect(args.parse([PROJECT_ID])).toEqual([PROJECT_ID]);
  expect(args.parse([null])).toEqual([null]);
  for (const value of NOT_PROTOCOL_IDS) {
    expect(args.safeParse([value]).success, String(value)).toBe(false);
  }
  for (const value of [
    [],
    [PROJECT_ID, PROJECT_ID],
    [null, null],
    [PROJECT_ID, "extra"],
    PROJECT_ID,
    null,
  ]) {
    expect(args.safeParse(value).success).toBe(false);
  }
});

test("select and open also take the switch option, a strict object with a boolean, and nothing else", () => {
  const select = INVOKE_CONTRACT[INVOKE_CHANNELS.selectWorkspace].args;
  const open = INVOKE_CONTRACT[INVOKE_CHANNELS.openProject].args;
  const discard = { discardWaiting: true };
  const keep = { discardWaiting: false };

  expect(select.parse([WORKSPACE_ID, discard])).toEqual([
    WORKSPACE_ID,
    discard,
  ]);
  expect(select.parse([WORKSPACE_ID, keep])).toEqual([WORKSPACE_ID, keep]);
  expect(open.parse([PROJECT_ID, discard])).toEqual([PROJECT_ID, discard]);
  expect(open.parse([null, discard])).toEqual([null, discard]);
  for (const option of [
    {},
    { discardWaiting: "true" },
    { discardWaiting: 1 },
    { discardWaiting: null },
    { discardWaiting: true, force: true },
    [true],
    true,
    null,
  ]) {
    expect(WorkspaceSwitchOptionsSchema.safeParse(option).success).toBe(false);
    expect(select.safeParse([WORKSPACE_ID, option]).success).toBe(false);
    expect(open.safeParse([PROJECT_ID, option]).success).toBe(false);
  }
  expect(select.safeParse([WORKSPACE_ID, discard, discard]).success).toBe(
    false,
  );
  expect(open.safeParse([null, discard, "extra"]).success).toBe(false);
  expect(select.safeParse([discard]).success).toBe(false);
  expect(open.safeParse([discard, PROJECT_ID]).success).toBe(false);
});

test("a refused ID is not repeated in the error", () => {
  const { args } = INVOKE_CONTRACT[INVOKE_CHANNELS.selectWorkspace];
  const result = args.safeParse(["secret-workspace"]);

  expect(result.success).toBe(false);
  expect(JSON.stringify(result.error?.issues)).not.toContain("secret");
});

test("a workspace view with every status is accepted, with a problem only while unavailable", () => {
  for (const status of ["signed_out", "loading", "ready"]) {
    expect(WorkspaceViewSchema.parse(workspaceView({ status }))).toEqual(
      workspaceView({ status }),
    );
  }
  for (const problem of WORKSPACE_PROBLEMS) {
    const value = workspaceView({ status: "unavailable", problem });
    expect(WorkspaceViewSchema.parse(value)).toEqual(value);
  }
  expect(WORKSPACE_STATUSES).toEqual([
    "signed_out",
    "loading",
    "ready",
    "unavailable",
  ]);
  const empty = workspaceView({
    status: "signed_out",
    workspaces: [],
    selectedWorkspaceId: null,
    projects: [],
    openProjectId: null,
  });
  expect(WorkspaceViewSchema.parse(empty)).toEqual(empty);

  // A problem where the status has none is dropped.
  expect(
    WorkspaceViewSchema.parse(workspaceView({ problem: "failed" })),
  ).toEqual(workspaceView());
});

test("a workspace view keeps only IDs and names, also of each workspace and project", () => {
  const parsed = WorkspaceViewSchema.parse(
    workspaceView({
      workspaces: [{ id: WORKSPACE_ID, name: "Team", role: "owner" }],
      projects: [
        {
          id: PROJECT_ID,
          name: "Desktop",
          createdByMemberId: WORKSPACE_ID,
          workspaceId: WORKSPACE_ID,
        },
      ],
      members: [{ displayName: "Someone" }],
      token: "secret",
    }),
  );

  expect(parsed).toEqual(workspaceView());
  expect(Object.keys(parsed).sort()).toEqual([
    "openProjectId",
    "projects",
    "revision",
    "selectedWorkspaceId",
    "status",
    "workspaces",
  ]);
});

test("a workspace view over the limits or with wrong values is refused", () => {
  const workspace = { id: WORKSPACE_ID, name: "Team" };
  const project = { id: PROJECT_ID, name: "Desktop" };
  expect(
    WorkspaceViewSchema.safeParse(
      workspaceView({
        workspaces: Array.from(
          { length: WORKSPACE_LIMITS.workspaces },
          () => workspace,
        ),
        projects: Array.from(
          { length: WORKSPACE_LIMITS.projects },
          () => project,
        ),
      }),
    ).success,
  ).toBe(true);
  // At the name limit in characters, also outside the Basic Multilingual Plane.
  expect(
    WorkspaceViewSchema.safeParse(
      workspaceView({
        workspaces: [
          { id: WORKSPACE_ID, name: "\u{1F600}".repeat(WORKSPACE_LIMITS.name) },
        ],
      }),
    ).success,
  ).toBe(true);

  for (const overrides of [
    {
      workspaces: Array.from(
        { length: WORKSPACE_LIMITS.workspaces + 1 },
        () => workspace,
      ),
    },
    {
      projects: Array.from(
        { length: WORKSPACE_LIMITS.projects + 1 },
        () => project,
      ),
    },
    {
      workspaces: [
        { id: WORKSPACE_ID, name: "x".repeat(WORKSPACE_LIMITS.name + 1) },
      ],
    },
    {
      projects: [
        { id: PROJECT_ID, name: "x".repeat(WORKSPACE_LIMITS.name + 1) },
      ],
    },
    { workspaces: [{ id: WORKSPACE_ID, name: "" }] },
    { workspaces: [{ id: WORKSPACE_ID.toUpperCase(), name: "Team" }] },
    { projects: [{ id: "0b9e2f7c-5d0a-4c8e-9f3b-2a1d6e4c8b70", name: "A" }] },
    { workspaces: [{ id: WORKSPACE_ID }] },
    { workspaces: {} },
    { selectedWorkspaceId: "workspace" },
    { selectedWorkspaceId: undefined },
    { openProjectId: 1 },
    { status: "unavailable" },
    { status: "unavailable", problem: "busy" },
    { status: "offline" },
    { revision: -1 },
    { revision: 1.5 },
  ]) {
    expect(
      WorkspaceViewSchema.safeParse(workspaceView(overrides)).success,
    ).toBe(false);
  }
});

test("a workspace action result is ok or refused with a known reason, without anything else", () => {
  expect(WorkspaceActionResultSchema.parse({ outcome: "ok", id: 1 })).toEqual({
    outcome: "ok",
  });
  expect(WORKSPACE_ACTION_REFUSALS).toEqual(["not_found", "too_soon"]);
  for (const reason of WORKSPACE_ACTION_REFUSALS) {
    expect(
      WorkspaceActionResultSchema.parse({
        outcome: "refused",
        reason,
        workspaceId: WORKSPACE_ID,
      }),
    ).toEqual({ outcome: "refused", reason });
  }
  for (const value of [
    { outcome: "refused" },
    { outcome: "refused", reason: "busy" },
    { outcome: "cancelled" },
    {},
    true,
    "ok",
  ]) {
    expect(WorkspaceActionResultSchema.safeParse(value).success).toBe(false);
  }
});

test("copying the workspace ID takes exactly one lowercase UUIDv7 and refuses anything else, without repeating it", () => {
  const { args } = INVOKE_CONTRACT[INVOKE_CHANNELS.copyWorkspaceId];

  expect(INVOKE_CHANNELS.copyWorkspaceId).toBe("workspaces:copy-id");
  expect(args.parse([WORKSPACE_ID])).toEqual([WORKSPACE_ID]);
  for (const value of NOT_PROTOCOL_IDS) {
    expect(args.safeParse([value]).success, String(value)).toBe(false);
  }
  for (const value of [
    [],
    [null],
    [WORKSPACE_ID, WORKSPACE_ID],
    [WORKSPACE_ID, undefined],
    [WORKSPACE_ID, "text for the clipboard"],
    [WORKSPACE_ID, { text: "text for the clipboard" }],
    WORKSPACE_ID,
    undefined,
  ]) {
    expect(args.safeParse(value).success).toBe(false);
  }
  const refused = args.safeParse(["secret-text-for-the-clipboard"]);
  expect(refused.success).toBe(false);
  expect(JSON.stringify(refused.error?.issues)).not.toContain("secret");
});

test("the copy of the workspace ID answers ok, refused with a known reason, or failed, without anything else", () => {
  expect(COPY_WORKSPACE_ID_REFUSALS).toEqual(["invalid", "not_found"]);
  const { result } = INVOKE_CONTRACT[INVOKE_CHANNELS.copyWorkspaceId];
  expect(result).toBe(CopyWorkspaceIdResultSchema);
  // Unknown keys are dropped, so not even the ID goes back.
  expect(
    CopyWorkspaceIdResultSchema.parse({
      outcome: "ok",
      workspaceId: WORKSPACE_ID,
      text: WORKSPACE_ID,
    }),
  ).toEqual({ outcome: "ok" });
  expect(
    CopyWorkspaceIdResultSchema.parse({ outcome: "failed", reason: "x" }),
  ).toEqual({ outcome: "failed" });
  for (const reason of COPY_WORKSPACE_ID_REFUSALS) {
    expect(
      CopyWorkspaceIdResultSchema.parse({
        outcome: "refused",
        reason,
        workspaceId: WORKSPACE_ID,
      }),
    ).toEqual({ outcome: "refused", reason });
  }
  for (const value of [
    { outcome: "refused" },
    { outcome: "refused", reason: "too_soon" },
    { outcome: "refused", reason: "failed" },
    { outcome: "copied" },
    { outcome: "unknown" },
    {},
    true,
    "ok",
    null,
  ]) {
    expect(CopyWorkspaceIdResultSchema.safeParse(value).success).toBe(false);
  }
});

test("a switch whose question the person answered with staying says only that", () => {
  expect(
    WorkspaceActionResultSchema.parse({ outcome: "stayed", runs: 1 }),
  ).toEqual({ outcome: "stayed" });
});

test("a switch that waits answers the count of waiting chat messages, from 1 to the most that can wait, and how many of them may be stored, and nothing else", () => {
  for (const count of [1, 7, MAX_WAITING_CHAT_MESSAGES]) {
    for (const mayBeStoredCount of [0, count]) {
      expect(
        WorkspaceActionResultSchema.parse({
          outcome: "waiting",
          count,
          mayBeStoredCount,
          eventIds: [WORKSPACE_ID],
        }),
      ).toEqual({ outcome: "waiting", count, mayBeStoredCount });
    }
  }
  expect(MAX_WAITING_CHAT_MESSAGES).toBe(CHAT_LIMITS.pending);
  for (const wrong of [-1, 1.5, MAX_WAITING_CHAT_MESSAGES + 1, "3", null]) {
    for (const counts of [
      { count: wrong, mayBeStoredCount: 0 },
      { count: 1, mayBeStoredCount: wrong },
    ]) {
      expect(
        WorkspaceActionResultSchema.safeParse({ outcome: "waiting", ...counts })
          .success,
      ).toBe(false);
    }
  }
  for (const counts of [
    { count: 0, mayBeStoredCount: 0 },
    { count: 1 },
    { mayBeStoredCount: 0 },
  ]) {
    expect(
      WorkspaceActionResultSchema.safeParse({ outcome: "waiting", ...counts })
        .success,
    ).toBe(false);
  }
});

const PERSON_ID = "0192f0a0-7b3c-7d4e-8f50-0000000000c1";
const OTHER_PERSON_ID = "0192f0a0-7b3c-7d4e-8f50-0000000000c2";
const PERSON_USER_ID = "0192f0a0-7b3c-7d4e-8f50-0000000000b1";
const VERIFIED_AT = "2026-11-05T10:00:00.000Z";

function personValue(overrides: Record<string, unknown> = {}) {
  return {
    memberId: PERSON_ID,
    displayName: "Ada Lovelace",
    role: "owner",
    claimed: true,
    login: "octocat",
    verifiedAt: VERIFIED_AT,
    former: false,
    presence: "unknown",
    ...overrides,
  };
}

function peopleValue(overrides: Record<string, unknown> = {}) {
  return {
    status: "ready",
    revision: 3,
    workspaceId: WORKSPACE_ID,
    workspaceName: "Team",
    ownMemberId: PERSON_ID,
    people: [
      personValue(),
      personValue({
        memberId: OTHER_PERSON_ID,
        displayName: "Linus Newcomer",
        role: "member",
        claimed: false,
        login: null,
        verifiedAt: null,
      }),
    ],
    morePeople: 0,
    ownershipOffer: null,
    maxUnclaimedMembers: 500,
    ...overrides,
  };
}

test("a people view with every status, problem, and role is accepted and frozen", () => {
  for (const status of PEOPLE_STATUSES) {
    if (status === "unavailable") {
      for (const problem of WORKSPACE_PROBLEMS) {
        const value = peopleValue({ status, problem });
        expect(PeopleViewSchema.parse(value)).toEqual(value);
      }
      continue;
    }
    const value = peopleValue({ status });
    expect(PeopleViewSchema.parse(value)).toEqual(value);
  }
  const value = peopleValue({
    workspaceId: null,
    workspaceName: null,
    ownMemberId: null,
    people: PERSON_ROLES.map((role) => personValue({ role, former: true })),
    morePeople: 12,
    maxUnclaimedMembers: null,
  });
  const parsed = PeopleViewSchema.parse(value);
  expect(parsed).toEqual(value);
  expect(Object.isFrozen(parsed.people)).toBe(true);
  const offered = peopleValue({
    ownershipOffer: { memberId: OTHER_PERSON_ID, expiresAt: VERIFIED_AT },
    maxUnclaimedMembers: 1,
  });
  expect(PeopleViewSchema.parse(offered)).toEqual(offered);
  // Every presence (#29).
  expect(PERSON_PRESENCES).toEqual(["online", "offline", "unknown"]);
  const present = peopleValue({
    people: PERSON_PRESENCES.map((presence) => personValue({ presence })),
  });
  expect(PeopleViewSchema.parse(present)).toEqual(present);
});

test("a people view drops unknown keys at every level, so no user ID crosses", () => {
  const parsed = PeopleViewSchema.parse(
    peopleValue({
      problem: "failed",
      userId: PERSON_USER_ID,
      people: [
        personValue({
          userId: PERSON_USER_ID,
          identity: { login: "octocat", userId: PERSON_USER_ID },
          removedAt: VERIFIED_AT,
        }),
      ],
      ownershipOffer: {
        memberId: OTHER_PERSON_ID,
        expiresAt: VERIFIED_AT,
        offeredAt: VERIFIED_AT,
        userId: PERSON_USER_ID,
      },
    }),
  );

  expect(parsed).toEqual(
    peopleValue({
      people: [personValue()],
      ownershipOffer: { memberId: OTHER_PERSON_ID, expiresAt: VERIFIED_AT },
    }),
  );
  expect(JSON.stringify(parsed)).not.toContain(PERSON_USER_ID);
});

test("a people view over the limits or with wrong values is refused", () => {
  const many = <T>(item: T, count: number) =>
    Array.from({ length: count }, () => item);
  for (const value of [
    peopleValue({ status: "unavailable" }),
    peopleValue({ status: "unavailable", problem: "busy" }),
    peopleValue({ status: "paused" }),
    peopleValue({ revision: -1 }),
    peopleValue({ revision: 1.5 }),
    peopleValue({ morePeople: -1 }),
    peopleValue({ morePeople: 0.5 }),
    peopleValue({ morePeople: undefined }),
    peopleValue({ workspaceId: "workspace" }),
    peopleValue({ ownMemberId: PERSON_ID.toUpperCase() }),
    peopleValue({ ownMemberId: undefined }),
    peopleValue({ workspaceName: undefined }),
    peopleValue({ workspaceName: "" }),
    peopleValue({ workspaceName: "a".repeat(WORKSPACE_LIMITS.name + 1) }),
    peopleValue({ people: many(personValue(), PEOPLE_LIMITS.people + 1) }),
    peopleValue({ people: [personValue({ memberId: MOUNT_ID })] }),
    peopleValue({ people: [personValue({ memberId: null })] }),
    peopleValue({ people: [personValue({ displayName: "" })] }),
    peopleValue({
      people: [
        personValue({
          displayName: "a".repeat(PEOPLE_LIMITS.displayName + 1),
        }),
      ],
    }),
    peopleValue({ people: [personValue({ role: "guest" })] }),
    peopleValue({ people: [personValue({ claimed: "yes" })] }),
    peopleValue({ people: [personValue({ former: undefined })] }),
    peopleValue({ people: [personValue({ presence: undefined })] }),
    peopleValue({ people: [personValue({ presence: null })] }),
    peopleValue({ people: [personValue({ presence: "away" })] }),
    peopleValue({ people: [personValue({ presence: true })] }),
    peopleValue({ people: [personValue({ login: "" })] }),
    peopleValue({ people: [personValue({ login: "octo cat" })] }),
    peopleValue({ people: [personValue({ login: "a".repeat(40) })] }),
    peopleValue({ people: [personValue({ login: "<b>octocat</b>" })] }),
    peopleValue({ people: [personValue({ verifiedAt: "yesterday" })] }),
    peopleValue({ people: [personValue({ verifiedAt: undefined })] }),
    peopleValue({ ownershipOffer: undefined }),
    peopleValue({ ownershipOffer: { memberId: OTHER_PERSON_ID } }),
    peopleValue({
      ownershipOffer: { memberId: "member", expiresAt: VERIFIED_AT },
    }),
    peopleValue({
      ownershipOffer: { memberId: OTHER_PERSON_ID, expiresAt: "next week" },
    }),
    peopleValue({ maxUnclaimedMembers: undefined }),
    peopleValue({ maxUnclaimedMembers: 0 }),
    peopleValue({
      maxUnclaimedMembers: PEOPLE_LIMITS.maxUnclaimedMembers + 1,
    }),
    peopleValue({ maxUnclaimedMembers: 1.5 }),
    peopleValue({ maxUnclaimedMembers: "500" }),
  ]) {
    expect(PeopleViewSchema.safeParse(value).success).toBe(false);
  }

  // At the limits, everything is accepted.
  expect(
    PeopleViewSchema.safeParse(
      peopleValue({
        workspaceName: "\u{1F600}".repeat(WORKSPACE_LIMITS.name),
        people: many(
          personValue({
            displayName: "\u{1F600}".repeat(PEOPLE_LIMITS.displayName),
            login: "a".repeat(39),
          }),
          PEOPLE_LIMITS.people,
        ),
      }),
    ).success,
  ).toBe(true);
});

// The people actions.

/** Each people action channel and its argument kinds, in order. */
const PEOPLE_ACTION_ARGUMENTS = Object.freeze({
  [INVOKE_CHANNELS.definePerson]: ["id", "name"],
  [INVOKE_CHANNELS.renamePerson]: ["id", "id", "name"],
  [INVOKE_CHANNELS.removePerson]: ["id", "id"],
  [INVOKE_CHANNELS.promotePerson]: ["id", "id"],
  [INVOKE_CHANNELS.demotePerson]: ["id", "id"],
  [INVOKE_CHANNELS.leaveWorkspace]: ["id"],
  [INVOKE_CHANNELS.offerOwnership]: ["id", "id"],
  [INVOKE_CHANNELS.withdrawOwnershipOffer]: ["id"],
  [INVOKE_CHANNELS.acceptOwnershipOffer]: ["id"],
} as const);

function actionArguments(
  kinds: readonly ("id" | "name")[],
): readonly unknown[] {
  return kinds.map((kind, index) =>
    kind === "name" ? "Linus Newcomer" : index === 0 ? WORKSPACE_ID : PERSON_ID,
  );
}

test("each people action takes exactly its IDs, each a lowercase UUIDv7, and its name, and refuses anything else", () => {
  expect(Object.keys(PEOPLE_ACTION_ARGUMENTS).sort()).toEqual(
    [...PEOPLE_ACTION_CHANNELS].sort(),
  );
  for (const [channel, kinds] of Object.entries(PEOPLE_ACTION_ARGUMENTS)) {
    const { args } = INVOKE_CONTRACT[channel as keyof typeof INVOKE_CONTRACT];
    const valid = actionArguments(kinds);
    expect(args.parse(valid), channel).toEqual(valid);
    // Missing, extra, and no arguments.
    for (const value of [
      [],
      valid.slice(0, -1),
      [...valid, PERSON_ID],
      [...valid, undefined],
      undefined,
      {},
      valid[0],
    ]) {
      expect(args.safeParse(value).success, channel).toBe(false);
    }
    for (const [index, kind] of kinds.entries()) {
      const at = (value: unknown) =>
        valid.map((v, i) => (i === index ? value : v));
      if (kind === "id") {
        for (const value of NOT_PROTOCOL_IDS) {
          expect(args.safeParse(at(value)).success, channel).toBe(false);
        }
      } else {
        for (const value of [
          "",
          "a".repeat(PEOPLE_LIMITS.displayName + 1),
          "x".repeat(1_000_000),
          1,
          null,
          undefined,
          ["Linus"],
          { displayName: "Linus" },
        ]) {
          expect(args.safeParse(at(value)).success, channel).toBe(false);
        }
        // At the limit, in characters, it is accepted.
        expect(
          args.safeParse(at("\u{1F600}".repeat(PEOPLE_LIMITS.displayName)))
            .success,
        ).toBe(true);
      }
    }
  }
});

test("a display name is checked by its length only, and a too long one is refused with one issue", () => {
  // The protocol's text rule runs in the main process.
  expect(PersonNameSchema.parse(" ")).toBe(" ");
  const result = PersonNameSchema.safeParse("secret".repeat(1_000));
  expect(result.success).toBe(false);
  expect(result.error?.issues).toHaveLength(1);
  expect(JSON.stringify(result.error?.issues)).not.toContain("secret");
});

test("a people action answers ok, refused with a known reason and a wait only for a wait, or unknown, and a definition the new member ID", () => {
  const waits = new Set(["too_soon", "rate_limited"]);
  for (const schema of [PersonActionResultSchema, DefinePersonResultSchema]) {
    expect(schema.parse({ outcome: "unknown" })).toEqual({
      outcome: "unknown",
    });
    for (const reason of PERSON_ACTION_REFUSALS) {
      const retryAfterMs = waits.has(reason) ? 1_500 : null;
      const value = { outcome: "refused", reason, retryAfterMs };
      expect(schema.parse(value), reason).toEqual(value);
      // A wait needs its time, and nothing else has one.
      expect(
        schema.safeParse({
          ...value,
          retryAfterMs: retryAfterMs === null ? 1_500 : null,
        }).success,
        reason,
      ).toBe(false);
      expect(
        schema.safeParse({ outcome: "refused", reason }).success,
        reason,
      ).toBe(false);
    }
    for (const value of [
      undefined,
      null,
      "ok",
      {},
      { outcome: "done" },
      { outcome: "failed" },
      { outcome: "refused", reason: "busy", retryAfterMs: null },
      { outcome: "refused", reason: "forbidden", retryAfterMs: null },
      { outcome: "refused", reason: "too_soon", retryAfterMs: 0 },
      { outcome: "refused", reason: "too_soon", retryAfterMs: 1.5 },
      { outcome: "refused", reason: "rate_limited", retryAfterMs: -1 },
      { outcome: "refused", reason: "rate_limited", retryAfterMs: "60" },
    ]) {
      expect(schema.safeParse(value).success).toBe(false);
    }
  }
  expect(PersonActionResultSchema.parse({ outcome: "ok" })).toEqual({
    outcome: "ok",
  });
  expect(
    DefinePersonResultSchema.parse({ outcome: "ok", memberId: PERSON_ID }),
  ).toEqual({ outcome: "ok", memberId: PERSON_ID });
  for (const memberId of [undefined, null, "member", MOUNT_ID]) {
    expect(
      DefinePersonResultSchema.safeParse({ outcome: "ok", memberId }).success,
    ).toBe(false);
  }
  // Unknown keys are dropped, so no user ID crosses.
  const parsed = DefinePersonResultSchema.parse({
    outcome: "ok",
    memberId: PERSON_ID,
    userId: PERSON_USER_ID,
    member: { id: PERSON_ID, userId: PERSON_USER_ID },
  });
  expect(parsed).toEqual({ outcome: "ok", memberId: PERSON_ID });
  expect(
    PersonActionResultSchema.parse({ outcome: "ok", memberId: PERSON_ID }),
  ).toEqual({ outcome: "ok" });
  // Each action channel answers with one of the two.
  for (const channel of PEOPLE_ACTION_CHANNELS) {
    const { result } = INVOKE_CONTRACT[channel as keyof typeof INVOKE_CONTRACT];
    expect(result, channel).toBe(
      channel === INVOKE_CHANNELS.definePerson
        ? DefinePersonResultSchema
        : PersonActionResultSchema,
    );
  }
});

const AGENT_ID = "0192f0a0-7b3c-7d4e-8f50-0000000000f1";
const RUN_ID = "0192f0a0-7b3c-7d4e-8f50-000000001001";
const AGENT_PROJECT_ID = "0192f0a0-7b3c-7d4e-8f50-0000000000e1";
const AGENT_WORKSPACE_ID = "0192f0a0-7b3c-7d4e-8f50-0000000000a1";
const MEMBER_ID = "0192f0a0-7b3c-7d4e-8f50-0000000000c1";
const AGENT_DEVICE_ID = "0192f0a0-7b3c-7d4e-8f50-0000000000d1";
const RUN_AT = "2026-11-05T10:00:00.000Z";

function agentRun(overrides: Record<string, unknown> = {}) {
  return {
    id: RUN_ID,
    agentId: AGENT_ID,
    state: "running",
    reason: null,
    createdAt: RUN_AT,
    finishedAt: null,
    ...overrides,
  };
}

function agentActivity(overrides: Record<string, unknown> = {}) {
  return {
    status: "ready",
    revision: 3,
    workspaceId: AGENT_WORKSPACE_ID,
    projectId: AGENT_PROJECT_ID,
    agents: [
      {
        id: AGENT_ID,
        name: "Agent Alpha",
        ownerName: "Ada Lovelace",
        disabledAt: null,
        ownedByMe: true,
        grantableHere: true,
        hostedElsewhere: false,
      },
    ],
    unfinishedRuns: [agentRun()],
    moreUnfinishedRuns: 0,
    finishedRuns: [
      agentRun({
        state: "failed",
        reason: "Out of memory",
        finishedAt: RUN_AT,
      }),
    ],
    ...overrides,
  };
}

// The creates.

test("create takes exactly one name and createProject a lowercase UUIDv7 and a name, each name 1 to 100 characters, and refuse anything else", () => {
  const name = "Team Alpha";
  const cases = [
    [INVOKE_CHANNELS.createWorkspace, [name]],
    [INVOKE_CHANNELS.createProject, [WORKSPACE_ID, name]],
  ] as const;
  for (const [channel, valid] of cases) {
    const { args } = INVOKE_CONTRACT[channel];
    expect(args.parse(valid), channel).toEqual(valid);
    for (const value of [
      [],
      valid.slice(0, -1),
      [...valid, name],
      [...valid, undefined],
      undefined,
      {},
      name,
    ]) {
      expect(args.safeParse(value).success, channel).toBe(false);
    }
    const at = (index: number, value: unknown) =>
      valid.map((v, i) => (i === index ? value : v));
    const nameAt = valid.length - 1;
    for (const value of [
      "",
      "a".repeat(WORKSPACE_LIMITS.name + 1),
      "\u{1F600}".repeat(WORKSPACE_LIMITS.name + 1),
      "x".repeat(1_000_000),
      1,
      null,
      undefined,
      [name],
      { name },
    ]) {
      expect(args.safeParse(at(nameAt, value)).success, channel).toBe(false);
    }
    // At the limit, in characters, it is accepted.
    expect(
      args.safeParse(at(nameAt, "\u{1F600}".repeat(WORKSPACE_LIMITS.name)))
        .success,
      channel,
    ).toBe(true);
  }
  for (const value of NOT_PROTOCOL_IDS) {
    expect(
      INVOKE_CONTRACT[INVOKE_CHANNELS.createProject].args.safeParse([
        value,
        name,
      ]).success,
    ).toBe(false);
  }
});

test("a new name is checked by its length only, and a too long one is refused with one issue", () => {
  // The protocol's text rule runs in the main process.
  expect(NewNameSchema.parse(" ")).toBe(" ");
  const result = NewNameSchema.safeParse("secret".repeat(1_000));
  expect(result.success).toBe(false);
  expect(result.error?.issues).toHaveLength(1);
  expect(JSON.stringify(result.error?.issues)).not.toContain("secret");
});

test("a create answers ok with its own fields, refused with a known reason and a wait only for a wait, or unknown, and never a member ID or a user ID", () => {
  const waits = new Set(["too_soon", "rate_limited"]);
  const cases = [
    [
      CreateWorkspaceResultSchema,
      CREATE_WORKSPACE_REFUSALS,
      { outcome: "ok", workspaceId: WORKSPACE_ID, selected: true },
      INVOKE_CHANNELS.createWorkspace,
    ],
    [
      CreateProjectResultSchema,
      CREATE_PROJECT_REFUSALS,
      { outcome: "ok", projectId: PROJECT_ID },
      INVOKE_CHANNELS.createProject,
    ],
  ] as const;
  for (const [schema, refusals, ok, channel] of cases) {
    expect(INVOKE_CONTRACT[channel].result).toBe(schema);
    expect(schema.parse({ outcome: "unknown" })).toEqual({
      outcome: "unknown",
    });
    expect(schema.parse(ok)).toEqual(ok);
    // Unknown keys are dropped, so no member ID or user ID crosses.
    expect(
      schema.parse({ ...ok, memberId: PERSON_ID, userId: PERSON_USER_ID }),
    ).toEqual(ok);
    for (const reason of refusals) {
      const retryAfterMs = waits.has(reason) ? 1_500 : null;
      const value = { outcome: "refused", reason, retryAfterMs };
      expect(schema.parse(value), reason).toEqual(value);
      expect(
        schema.safeParse({
          ...value,
          retryAfterMs: retryAfterMs === null ? 1_500 : null,
        }).success,
        reason,
      ).toBe(false);
    }
    for (const value of [
      undefined,
      null,
      "ok",
      {},
      { outcome: "ok" },
      { outcome: "done" },
      { outcome: "refused", reason: "busy", retryAfterMs: null },
      { outcome: "refused", reason: "forbidden", retryAfterMs: null },
      { outcome: "refused", reason: "too_soon", retryAfterMs: 0 },
      { outcome: "refused", reason: "rate_limited", retryAfterMs: "60" },
    ]) {
      expect(schema.safeParse(value).success).toBe(false);
    }
  }
  // A workspace create cannot be refused for a reason of a project.
  for (const reason of [
    "not_selected",
    "not_found",
    "conflict",
    "project_limit",
  ]) {
    expect(
      CreateWorkspaceResultSchema.safeParse({
        outcome: "refused",
        reason,
        retryAfterMs: null,
      }).success,
    ).toBe(false);
  }
  for (const value of [
    { outcome: "ok", workspaceId: WORKSPACE_ID },
    { outcome: "ok", workspaceId: WORKSPACE_ID, selected: "yes" },
    { outcome: "ok", workspaceId: MOUNT_ID, selected: true },
  ]) {
    expect(CreateWorkspaceResultSchema.safeParse(value).success).toBe(false);
  }
  expect(
    CreateProjectResultSchema.safeParse({ outcome: "ok", projectId: "p" })
      .success,
  ).toBe(false);
});

// The open project's registered repositories and their links (#286).

const REPOSITORY_ID = "019a5b2c-3d4e-7f60-8a1b-2c3d4e5f6a8d";

const PROJECT_REPOSITORY = Object.freeze({
  repositoryId: REPOSITORY_ID,
  name: "web",
  linked: true,
  mountId: MOUNT_ID,
  removable: true,
});

const PROJECT_REPOSITORIES = Object.freeze({
  revision: 4,
  status: "ready",
  workspaceId: WORKSPACE_ID,
  projectId: PROJECT_ID,
  links: "ready",
  repositories: [PROJECT_REPOSITORY],
});

test("a project repositories view with every status, problem, and link state is accepted, with a problem only while unavailable", () => {
  expect(EVENT_CONTRACT[EVENT_CHANNELS.projectRepositoriesChanged]).toBe(
    ProjectRepositoriesViewSchema,
  );
  for (const channel of [
    INVOKE_CHANNELS.getProjectRepositoryState,
    INVOKE_CHANNELS.subscribeProjectRepositoryState,
  ]) {
    expect(INVOKE_CONTRACT[channel].result).toBe(ProjectRepositoriesViewSchema);
  }
  for (const status of ["no_project", "loading", "ready"]) {
    for (const links of REPOSITORY_LINK_STATES) {
      const value = { ...PROJECT_REPOSITORIES, status, links };
      expect(ProjectRepositoriesViewSchema.parse(value)).toEqual(value);
      // A problem is dropped outside `unavailable`.
      expect(
        ProjectRepositoriesViewSchema.parse({ ...value, problem: "failed" }),
      ).toEqual(value);
    }
  }
  for (const problem of PROJECT_REPOSITORY_PROBLEMS) {
    const value = { ...PROJECT_REPOSITORIES, status: "unavailable", problem };
    expect(ProjectRepositoriesViewSchema.parse(value)).toEqual(value);
  }
  expect(
    ProjectRepositoriesViewSchema.safeParse({
      ...PROJECT_REPOSITORIES,
      status: "unavailable",
    }).success,
  ).toBe(false);
  // Linked, and linked without a mount; and not linked. Removable, and not
  // (#309).
  for (const repository of [
    PROJECT_REPOSITORY,
    { ...PROJECT_REPOSITORY, mountId: null },
    { ...PROJECT_REPOSITORY, linked: false, mountId: null },
    { ...PROJECT_REPOSITORY, removable: false },
  ]) {
    expect(
      ProjectRepositoriesViewSchema.safeParse({
        ...PROJECT_REPOSITORIES,
        repositories: [repository],
      }).success,
    ).toBe(true);
  }
});

test("a project repositories view drops unknown keys at every level, so no path, member ID, or user ID crosses", () => {
  const parsed = ProjectRepositoriesViewSchema.parse({
    ...PROJECT_REPOSITORIES,
    path: "/home/user/web",
    userId: PERSON_USER_ID,
    repositories: [
      {
        ...PROJECT_REPOSITORY,
        folder: "/home/user/web",
        path: "/home/user/web",
        createdByMemberId: PERSON_ID,
      },
    ],
  });
  expect(parsed).toEqual(PROJECT_REPOSITORIES);
  expect(JSON.stringify(parsed)).not.toContain("/home/user/web");
});

test("a project repositories view over the limits or with wrong values is refused", () => {
  const repositories = (count: number) =>
    Array.from({ length: count }, () => PROJECT_REPOSITORY);
  expect(
    ProjectRepositoriesViewSchema.safeParse({
      ...PROJECT_REPOSITORIES,
      repositories: repositories(PROJECT_REPOSITORY_LIMITS.repositories),
    }).success,
  ).toBe(true);
  const invalid: Record<string, unknown>[] = [
    { repositories: repositories(PROJECT_REPOSITORY_LIMITS.repositories + 1) },
    { status: "done" },
    { links: "broken" },
    { revision: -1 },
    { projectId: MOUNT_ID },
    { workspaceId: "w" },
    {
      repositories: [
        {
          ...PROJECT_REPOSITORY,
          name: "a".repeat(PROJECT_REPOSITORY_LIMITS.name + 1),
        },
      ],
    },
    { repositories: [{ ...PROJECT_REPOSITORY, name: "" }] },
    { repositories: [{ ...PROJECT_REPOSITORY, repositoryId: MOUNT_ID }] },
    {
      repositories: [
        { ...PROJECT_REPOSITORY, mountId: REPOSITORY_ID.slice(1) },
      ],
    },
    // A repository that is not linked names no mount.
    { repositories: [{ ...PROJECT_REPOSITORY, linked: false }] },
    { repositories: [{ ...PROJECT_REPOSITORY, linked: "yes" }] },
    // Whether the account may remove it is always said, as a boolean.
    { repositories: [{ ...PROJECT_REPOSITORY, removable: "yes" }] },
    { repositories: [{ ...PROJECT_REPOSITORY, removable: null }] },
    {
      repositories: [
        {
          repositoryId: REPOSITORY_ID,
          name: "web",
          linked: true,
          mountId: MOUNT_ID,
        },
      ],
    },
  ];
  for (const change of invalid) {
    expect(
      ProjectRepositoriesViewSchema.safeParse({
        ...PROJECT_REPOSITORIES,
        ...change,
      }).success,
      JSON.stringify(Object.keys(change)),
    ).toBe(false);
  }
  expect(PROJECT_REPOSITORY_LIMITS).toEqual({ repositories: 1_000, name: 100 });
});

test("register takes a project ID and a name, remove two IDs, link a repository ID and a mount ID, and unlink one ID, never a path", () => {
  const cases = [
    [INVOKE_CHANNELS.registerRepository, [PROJECT_ID, "web"]],
    [INVOKE_CHANNELS.removeRepository, [PROJECT_ID, REPOSITORY_ID]],
    [INVOKE_CHANNELS.linkRepository, [REPOSITORY_ID, MOUNT_ID]],
    [INVOKE_CHANNELS.unlinkRepository, [REPOSITORY_ID]],
  ] as const;
  for (const [channel, valid] of cases) {
    const { args } = INVOKE_CONTRACT[channel];
    expect(args.parse(valid), channel).toEqual(valid);
    for (const value of [
      [],
      valid.slice(0, -1),
      [...valid, "/home/user/web"],
      undefined,
      {},
    ]) {
      expect(args.safeParse(value).success, channel).toBe(false);
    }
  }
  const register = INVOKE_CONTRACT[INVOKE_CHANNELS.registerRepository].args;
  const remove = INVOKE_CONTRACT[INVOKE_CHANNELS.removeRepository].args;
  const link = INVOKE_CONTRACT[INVOKE_CHANNELS.linkRepository].args;
  const unlink = INVOKE_CONTRACT[INVOKE_CHANNELS.unlinkRepository].args;
  for (const value of NOT_PROTOCOL_IDS) {
    expect(register.safeParse([value, "web"]).success).toBe(false);
    expect(remove.safeParse([PROJECT_ID, value]).success).toBe(false);
    expect(remove.safeParse([value, REPOSITORY_ID]).success).toBe(false);
    expect(link.safeParse([value, MOUNT_ID]).success).toBe(false);
    expect(unlink.safeParse([value]).success).toBe(false);
  }
  for (const value of ["/home/user/web", "C:\\Users\\web", "", 7, null]) {
    expect(link.safeParse([REPOSITORY_ID, value]).success).toBe(false);
  }
  for (const value of ["", "a".repeat(WORKSPACE_LIMITS.name + 1), 7, null]) {
    expect(register.safeParse([PROJECT_ID, value]).success).toBe(false);
  }
});

test("register and remove answer ok, refused with a known reason and a wait only for a wait, or unknown; link and unlink answer their outcome or a known refusal", () => {
  const waits = new Set(["too_soon", "rate_limited"]);
  const writes = [
    [
      RegisterRepositoryResultSchema,
      REGISTER_REPOSITORY_REFUSALS,
      { outcome: "ok", repositoryId: REPOSITORY_ID },
      INVOKE_CHANNELS.registerRepository,
    ],
    [
      RemoveRepositoryResultSchema,
      REMOVE_REPOSITORY_REFUSALS,
      { outcome: "ok" },
      INVOKE_CHANNELS.removeRepository,
    ],
  ] as const;
  for (const [schema, refusals, ok, channel] of writes) {
    expect(INVOKE_CONTRACT[channel].result).toBe(schema);
    expect(schema.parse({ outcome: "unknown" })).toEqual({
      outcome: "unknown",
    });
    expect(schema.parse({ ...ok, path: "/home/user/web" })).toEqual(ok);
    for (const reason of refusals) {
      const retryAfterMs = waits.has(reason) ? 1_500 : null;
      const value = { outcome: "refused", reason, retryAfterMs };
      expect(schema.parse(value), reason).toEqual(value);
      expect(
        schema.safeParse({
          ...value,
          retryAfterMs: retryAfterMs === null ? 1_500 : null,
        }).success,
        reason,
      ).toBe(false);
    }
    expect(
      schema.safeParse({
        outcome: "refused",
        reason: "cancelled",
        retryAfterMs: null,
      }).success,
    ).toBe(false);
  }
  // Another registration of the project on its way (#317) is `busy`,
  // without a wait; a removal is never held by it.
  expect(REGISTER_REPOSITORY_REFUSALS).toContain("busy");
  expect(
    RegisterRepositoryResultSchema.safeParse({
      outcome: "refused",
      reason: "busy",
      retryAfterMs: 1_000,
    }).success,
  ).toBe(false);
  expect(REMOVE_REPOSITORY_REFUSALS).not.toContain("busy");
  // The limit of a project has its own refusal, without a wait.
  expect(REGISTER_REPOSITORY_REFUSALS).toContain("repository_limit");
  expect(
    RegisterRepositoryResultSchema.safeParse({
      outcome: "refused",
      reason: "repository_limit",
      retryAfterMs: 1_000,
    }).success,
  ).toBe(false);
  expect(REMOVE_REPOSITORY_REFUSALS).not.toContain("repository_limit");
  expect(REGISTER_REPOSITORY_REFUSALS).not.toContain("forbidden");
  expect(
    RegisterRepositoryResultSchema.safeParse({
      outcome: "ok",
      repositoryId: "r",
    }).success,
  ).toBe(false);

  const outcomes = [
    [
      LinkRepositoryResultSchema,
      LINK_REPOSITORY_REFUSALS,
      "linked",
      INVOKE_CHANNELS.linkRepository,
    ],
    [
      UnlinkRepositoryResultSchema,
      UNLINK_REPOSITORY_REFUSALS,
      "unlinked",
      INVOKE_CHANNELS.unlinkRepository,
    ],
  ] as const;
  for (const [schema, refusals, outcome, channel] of outcomes) {
    expect(INVOKE_CONTRACT[channel].result).toBe(schema);
    expect(schema.parse({ outcome, folder: "/home/user/web" })).toEqual({
      outcome,
    });
    for (const reason of refusals) {
      expect(schema.parse({ outcome: "refused", reason })).toEqual({
        outcome: "refused",
        reason,
      });
    }
    for (const value of [
      undefined,
      { outcome: "ok" },
      { outcome: "refused", reason: "not_open" },
      { outcome: "refused", reason: "changed_folder" },
      { outcome: "refused" },
    ]) {
      expect(schema.safeParse(value).success).toBe(false);
    }
  }
  // The person confirms each link in the main process: cancelling it, a
  // second confirmation, a folder that cannot be linked, and a folder inside
  // or around another linked folder (#302) have their own refusals;
  // unlinking needs none of them.
  expect(LINK_REPOSITORY_REFUSALS).toEqual(
    expect.arrayContaining([
      "cancelled",
      "busy",
      "symbolic_link",
      "folder_missing",
      "folder_linked",
      "nested_link",
    ]),
  );
  for (const reason of ["cancelled", "busy", "symbolic_link", "nested_link"]) {
    expect(UNLINK_REPOSITORY_REFUSALS).not.toContain(reason);
  }
});

test("a link or unlink result drops unknown keys in every branch, so no path or identity crosses", () => {
  const extra = {
    folder: "/home/user/web",
    path: "/home/user/web",
    identity: { folder: { dev: "2049", ino: "77" } },
    mountId: MOUNT_ID,
  };
  const outcomes = [
    [LinkRepositoryResultSchema, LINK_REPOSITORY_REFUSALS, "linked"],
    [UnlinkRepositoryResultSchema, UNLINK_REPOSITORY_REFUSALS, "unlinked"],
  ] as const;
  for (const [schema, refusals, outcome] of outcomes) {
    const values = [
      { outcome },
      ...refusals.map((reason) => ({ outcome: "refused", reason })),
    ];
    for (const value of values) {
      const parsed = schema.parse({ ...extra, ...value });
      expect(parsed, JSON.stringify(value)).toEqual(value);
      expect(JSON.stringify(parsed)).not.toContain("/home/user/web");
      expect(JSON.stringify(parsed)).not.toContain("2049");
    }
  }
});

test("a protocol ID that is too long is refused with one issue, before the pattern runs", () => {
  const result = ProtocolIdSchema.safeParse("x".repeat(10_000));

  expect(result.success).toBe(false);
  expect(result.error?.issues).toHaveLength(1);
  expect(result.error?.issues[0]?.code).toBe("too_big");
});

test("an agent activity with every status, problem, and run state is accepted and frozen", () => {
  for (const status of AGENT_ACTIVITY_STATUSES) {
    if (status === "unavailable") {
      for (const problem of AGENT_ACTIVITY_PROBLEMS) {
        const value = agentActivity({ status, problem });
        expect(AgentActivityViewSchema.parse(value)).toEqual(value);
      }
      continue;
    }
    const value = agentActivity({ status });
    expect(AgentActivityViewSchema.parse(value)).toEqual(value);
  }
  const value = agentActivity({
    workspaceId: null,
    projectId: null,
    unfinishedRuns: AGENT_RUN_STATES.map((state) => agentRun({ state })),
    moreUnfinishedRuns: 12,
  });
  const parsed = AgentActivityViewSchema.parse(value);
  expect(parsed).toEqual(value);
  expect(Object.isFrozen(parsed.agents)).toBe(true);
  expect(Object.isFrozen(parsed.unfinishedRuns)).toBe(true);
  expect(Object.isFrozen(parsed.finishedRuns)).toBe(true);
});

test("an agent activity drops unknown keys at every level, so no member ID or device ID crosses", () => {
  const parsed = AgentActivityViewSchema.parse(
    agentActivity({
      problem: "failed",
      hostDeviceId: AGENT_DEVICE_ID,
      agents: [
        {
          id: AGENT_ID,
          name: "Agent Alpha",
          ownerName: "Ada Lovelace",
          ownerMemberId: MEMBER_ID,
          hostDeviceId: AGENT_DEVICE_ID,
          disabledAt: null,
          ownedByMe: true,
          grantableHere: true,
          hostedElsewhere: false,
        },
      ],
      unfinishedRuns: [
        agentRun({ projectId: AGENT_PROJECT_ID, repositoryId: MEMBER_ID }),
      ],
    }),
  );

  expect(parsed).toEqual(agentActivity());
  expect(JSON.stringify(parsed)).not.toContain(MEMBER_ID);
  expect(JSON.stringify(parsed)).not.toContain(AGENT_DEVICE_ID);
});

test("an agent activity over the limits or with wrong values is refused", () => {
  const agent = (overrides: Record<string, unknown>) => ({
    id: AGENT_ID,
    name: "Agent Alpha",
    ownerName: "Ada Lovelace",
    disabledAt: null,
    ownedByMe: false,
    grantableHere: false,
    hostedElsewhere: false,
    ...overrides,
  });
  const many = <T>(item: T, count: number) =>
    Array.from({ length: count }, () => item);
  for (const value of [
    agentActivity({ status: "unavailable" }),
    agentActivity({ status: "unavailable", problem: "busy" }),
    agentActivity({ status: "paused" }),
    agentActivity({ revision: -1 }),
    agentActivity({ revision: 1.5 }),
    agentActivity({ moreUnfinishedRuns: -1 }),
    agentActivity({ moreUnfinishedRuns: 0.5 }),
    agentActivity({ moreUnfinishedRuns: undefined }),
    agentActivity({ workspaceId: "workspace" }),
    agentActivity({ projectId: AGENT_PROJECT_ID.toUpperCase() }),
    agentActivity({
      agents: many(agent({}), AGENT_LIMITS.agents + 1),
    }),
    agentActivity({
      unfinishedRuns: many(agentRun(), AGENT_LIMITS.unfinishedRuns + 1),
    }),
    agentActivity({
      finishedRuns: many(
        agentRun({ state: "completed", finishedAt: RUN_AT }),
        AGENT_LIMITS.finishedRuns + 1,
      ),
    }),
    agentActivity({ agents: [agent({ name: "" })] }),
    agentActivity({
      agents: [agent({ name: "a".repeat(AGENT_LIMITS.agentName + 1) })],
    }),
    agentActivity({ agents: [agent({ ownerName: "" })] }),
    agentActivity({
      agents: [agent({ ownerName: "a".repeat(AGENT_LIMITS.ownerName + 1) })],
    }),
    agentActivity({ agents: [agent({ ownerName: undefined })] }),
    agentActivity({ agents: [agent({ disabledAt: "yesterday" })] }),
    agentActivity({ agents: [agent({ ownedByMe: undefined })] }),
    agentActivity({ agents: [agent({ grantableHere: "yes" })] }),
    agentActivity({ agents: [agent({ hostedElsewhere: "yes" })] }),
    agentActivity({ agents: [agent({ hostedElsewhere: undefined })] }),
    agentActivity({ agents: [agent({ id: MOUNT_ID })] }),
    agentActivity({ unfinishedRuns: [agentRun({ state: "paused" })] }),
    agentActivity({ unfinishedRuns: [agentRun({ reason: "" })] }),
    agentActivity({
      unfinishedRuns: [
        agentRun({ reason: "a".repeat(AGENT_LIMITS.runReason + 1) }),
      ],
    }),
    agentActivity({ unfinishedRuns: [agentRun({ agentId: null })] }),
    agentActivity({ unfinishedRuns: [agentRun({ createdAt: "now" })] }),
  ]) {
    expect(AgentActivityViewSchema.safeParse(value).success).toBe(false);
  }

  // At the limits, everything is accepted.
  expect(
    AgentActivityViewSchema.safeParse(
      agentActivity({
        agents: [
          agent({
            name: "\u{1F600}".repeat(AGENT_LIMITS.agentName),
            ownerName: "a".repeat(AGENT_LIMITS.ownerName),
          }),
        ],
        unfinishedRuns: many(
          agentRun({ reason: "a".repeat(AGENT_LIMITS.runReason) }),
          AGENT_LIMITS.unfinishedRuns,
        ),
      }),
    ).success,
  ).toBe(true);
});

const GRANT_ID = "0192f0a0-7b3c-7d4e-8f50-000000004001";
const GRANT_REPOSITORY_ID = "0192f0a0-7b3c-7d4e-8f50-000000002001";
const GRANT_CONNECTION_ID = "0192f0a0-7b3c-7d4e-8f50-000000003001";

function grantView(overrides: Record<string, unknown> = {}) {
  return {
    id: GRANT_ID,
    agentId: AGENT_ID,
    capability: "repo.read",
    repositoryId: GRANT_REPOSITORY_ID,
    providerConnectionId: null,
    createdAt: RUN_AT,
    expiresAt: null,
    expired: false,
    ...overrides,
  };
}

test("the grants view holds each grant with exactly the scope of its capability, frozen, and drops an account or a device", () => {
  const value = {
    revision: 2,
    projectId: AGENT_PROJECT_ID,
    usable: true,
    grants: [
      grantView(),
      grantView({
        capability: "provider.use",
        repositoryId: null,
        providerConnectionId: GRANT_CONNECTION_ID,
        expiresAt: RUN_AT,
        expired: true,
      }),
    ],
  };
  const parsed = GrantsViewSchema.parse({
    ...value,
    grants: value.grants.map((grant) => ({
      ...grant,
      grantedByUserId: MEMBER_ID,
      hostDeviceId: AGENT_DEVICE_ID,
    })),
  });
  expect(parsed).toEqual(value);
  expect(Object.isFrozen(parsed.grants)).toBe(true);
  expect(JSON.stringify(parsed)).not.toContain(AGENT_DEVICE_ID);
  expect(
    GrantsViewSchema.safeParse({
      ...value,
      projectId: null,
      usable: false,
      grants: [],
    }).success,
  ).toBe(true);
  for (const grant of [
    grantView({ capability: "repo.admin" }),
    grantView({ repositoryId: null }),
    grantView({ providerConnectionId: GRANT_CONNECTION_ID }),
    grantView({
      capability: "provider.use",
      repositoryId: GRANT_REPOSITORY_ID,
    }),
    grantView({ expired: undefined }),
    grantView({ expiresAt: "tomorrow" }),
  ]) {
    expect(
      GrantsViewSchema.safeParse({ ...value, grants: [grant] }).success,
      JSON.stringify(grant),
    ).toBe(false);
  }
  expect(
    GrantsViewSchema.safeParse({
      ...value,
      grants: Array.from({ length: GRANT_LIMITS.grants + 1 }, () =>
        grantView(),
      ),
    }).success,
  ).toBe(false);
});

test("a grant request names a capability, a scope ID, a positive lifetime or null, and the person's confirmation only as true, and nothing else crosses", () => {
  const request = {
    capability: "repo.write",
    scopeId: GRANT_REPOSITORY_ID,
    lifetimeSeconds: 3_600,
  };
  expect(
    GrantRequestViewSchema.parse({ ...request, agentId: AGENT_ID }),
  ).toEqual(request);
  expect(
    GrantRequestViewSchema.safeParse({ ...request, lifetimeSeconds: null })
      .success,
  ).toBe(true);
  // The confirmation of a highest-risk capability (#77) crosses as true.
  const shell = {
    capability: "terminal.execute",
    scopeId: GRANT_REPOSITORY_ID,
    lifetimeSeconds: 86_400,
    confirmedHighestRisk: true,
  };
  expect(GrantRequestViewSchema.parse(shell)).toEqual(shell);
  for (const value of [
    { ...shell, confirmedHighestRisk: false },
    { ...shell, confirmedHighestRisk: "true" },
    { ...shell, confirmedHighestRisk: 1 },
    { ...shell, confirmedHighestRisk: null },
    { ...request, capability: "repo.admin" },
    { ...request, scopeId: "../x" },
    { ...request, lifetimeSeconds: 0 },
    { ...request, lifetimeSeconds: 1.5 },
    { ...request, lifetimeSeconds: undefined },
  ]) {
    expect(GrantRequestViewSchema.safeParse(value).success).toBe(false);
  }
});

test("a grant or revocation result is ok, refused with a fixed reason and a wait for a wait only, or unknown", () => {
  for (const [schema, refusals, ok] of [
    [
      GrantCapabilityResultSchema,
      GRANT_CAPABILITY_REFUSALS,
      { outcome: "ok", grantId: GRANT_ID },
    ],
    [RevokeGrantResultSchema, REVOKE_GRANT_REFUSALS, { outcome: "ok" }],
  ] as const) {
    expect(schema.parse(ok)).toEqual(ok);
    expect(schema.parse({ outcome: "unknown", grantId: GRANT_ID })).toEqual({
      outcome: "unknown",
    });
    for (const reason of refusals) {
      const wait = reason === "too_soon" || reason === "rate_limited";
      const value = {
        outcome: "refused",
        reason,
        retryAfterMs: wait ? 1_000 : null,
      };
      expect(schema.parse(value), reason).toEqual(value);
      expect(
        schema.safeParse({ ...value, retryAfterMs: wait ? null : 1_000 })
          .success,
        reason,
      ).toBe(false);
    }
    expect(
      schema.safeParse({
        outcome: "refused",
        reason: "teapot",
        retryAfterMs: null,
      }).success,
    ).toBe(false);
  }
  expect(GRANT_CAPABILITY_REFUSALS).toContain("grant_limit");
  expect(REVOKE_GRANT_REFUSALS).not.toContain("grant_limit");
});

test("the grants of an agent that another device hosts cross as grant views of that agent, frozen, at most an agent's limit, without an account or a device, or as a fixed problem", () => {
  const value = {
    outcome: "ok",
    agentId: AGENT_ID,
    grants: [
      grantView(),
      grantView({
        id: AGENT_ID,
        capability: "provider.use",
        repositoryId: null,
        providerConnectionId: GRANT_CONNECTION_ID,
        expiresAt: RUN_AT,
        expired: true,
      }),
    ],
  };
  const parsed = AgentGrantsResultSchema.parse({
    ...value,
    hostDeviceId: AGENT_DEVICE_ID,
    grants: value.grants.map((grant) => ({
      ...grant,
      grantedByUserId: MEMBER_ID,
      hostDeviceId: AGENT_DEVICE_ID,
    })),
  });
  expect(parsed).toEqual(value);
  expect(parsed.outcome === "ok" && Object.isFrozen(parsed.grants)).toBe(true);
  expect(JSON.stringify(parsed)).not.toContain(AGENT_DEVICE_ID);
  expect(JSON.stringify(parsed)).not.toContain(MEMBER_ID);
  expect(
    AgentGrantsResultSchema.parse({
      outcome: "ok",
      agentId: AGENT_ID,
      grants: [],
    }),
  ).toEqual({ outcome: "ok", agentId: AGENT_ID, grants: [] });
  for (const [label, invalid] of [
    [
      "a grant of another agent",
      { ...value, grants: [grantView({ agentId: GRANT_ID })] },
    ],
    ["no agent", { outcome: "ok", grants: [] }],
    [
      "a grant outside its form",
      { ...value, grants: [grantView({ repositoryId: null })] },
    ],
    [
      "more grants than an agent holds",
      {
        ...value,
        grants: Array.from({ length: GRANT_LIMITS.agentGrants + 1 }, () =>
          grantView(),
        ),
      },
    ],
  ] as const) {
    expect(AgentGrantsResultSchema.safeParse(invalid).success, label).toBe(
      false,
    );
  }
  for (const reason of AGENT_GRANTS_READ_PROBLEMS) {
    expect(
      AgentGrantsResultSchema.parse({
        outcome: "refused",
        reason,
        retryAfterMs: 5,
      }),
    ).toEqual({ outcome: "refused", reason });
  }
  for (const reason of ["forbidden", "teapot"]) {
    expect(
      AgentGrantsResultSchema.safeParse({ outcome: "refused", reason }).success,
    ).toBe(false);
  }
});

const RUN_MESSAGE_ID = "0192f0a0-7b3c-7d4e-8f50-000000001101";

test("a run request takes exactly a project ID, an agent ID, a provider connection ID, a message ID, and a repository ID or null, and refuses every other key (#35, #362)", () => {
  const request = {
    projectId: AGENT_PROJECT_ID,
    agentId: AGENT_ID,
    providerConnectionId: GRANT_CONNECTION_ID,
    inputMessageId: RUN_MESSAGE_ID,
    repositoryId: null,
  };
  const { args } = INVOKE_CONTRACT[INVOKE_CHANNELS.requestRun];
  expect(args.parse([request])).toEqual([request]);
  expect(RunRequestViewSchema.parse(request)).toEqual(request);
  // The repository that the person chose.
  const withRepository = { ...request, repositoryId: REPOSITORY_ID };
  expect(args.parse([withRepository])).toEqual([withRepository]);
  for (const value of [
    // The choice is never left out: no repository is a null.
    {
      projectId: AGENT_PROJECT_ID,
      agentId: AGENT_ID,
      providerConnectionId: GRANT_CONNECTION_ID,
      inputMessageId: RUN_MESSAGE_ID,
    },
    { ...request, repositoryId: undefined },
    { ...request, repositoryId: "web" },
    { ...request, repositoryId: REPOSITORY_ID.toUpperCase() },
    { ...request, repositoryId: 7 },
    // An extra key is refused, not dropped: a text, a state, a retry key,
    // a path, or a device never crosses.
    { ...request, body: "Fix the build" },
    { ...request, repositoryPath: "/home/ada/web" },
    { ...request, state: "running" },
    { ...request, idempotencyKey: RUN_MESSAGE_ID },
    { ...request, hostDeviceId: AGENT_DEVICE_ID },
    // Each ID is a lowercase UUIDv7, and none may be missing.
    { ...request, projectId: undefined },
    { ...request, agentId: AGENT_ID.toUpperCase() },
    { ...request, providerConnectionId: "connection" },
    { ...request, inputMessageId: MOUNT_ID },
    { ...request, inputMessageId: 7 },
    {},
    null,
  ]) {
    expect(RunRequestViewSchema.safeParse(value).success).toBe(false);
    expect(args.safeParse([value]).success).toBe(false);
  }
  // One argument only.
  expect(args.safeParse([]).success).toBe(false);
  expect(args.safeParse([request, request]).success).toBe(false);
});

// The commands of the shell tool that run on this device (#36).

const RUNNING_AT = "2026-12-22T10:00:00.000Z";

const runningCommand = (id: string, command = "npm test") => ({
  id,
  command,
  commandTruncated: false,
  startedAt: RUNNING_AT,
});

test("a shell activity view holds a handle, the command's text, whether it was cut, and the start time, frozen, and drops every other key, so no folder, process ID, or output crosses (#36)", () => {
  const view = ShellActivityViewSchema.parse({
    revision: 3,
    commands: [
      runningCommand("1"),
      { ...runningCommand("12", "echo one"), commandTruncated: true },
    ],
    moreCommands: 2,
  });
  expect(view).toEqual({
    revision: 3,
    commands: [
      runningCommand("1"),
      { ...runningCommand("12", "echo one"), commandTruncated: true },
    ],
    moreCommands: 2,
  });

  const stripped = ShellActivityViewSchema.parse({
    revision: 0,
    commands: [
      {
        ...runningCommand("1"),
        folder: "/home/someone/code/web",
        pid: 4242,
        stdout: "a secret",
        agentId: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192c1",
      },
    ],
    moreCommands: 0,
    runId: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192d1",
  });
  expect(Object.keys(stripped).sort()).toEqual([
    "commands",
    "moreCommands",
    "revision",
  ]);
  expect(Object.keys(stripped.commands[0] ?? {}).sort()).toEqual([
    "command",
    "commandTruncated",
    "id",
    "startedAt",
  ]);

  // The text may be empty, which says that no truthful beginning of the
  // command can be shown; the renderer then says so.
  expect(
    ShellActivityViewSchema.safeParse({
      revision: 1,
      commands: [{ ...runningCommand("1"), command: "" }],
      moreCommands: 0,
    }).success,
  ).toBe(true);
});

test("a malformed shell activity view is refused: a handle that is not a whole number, a command over the limit, a bad time, more commands than the limit, and a negative count (#36)", () => {
  const good = {
    revision: 1,
    commands: [runningCommand("1")],
    moreCommands: 0,
  };
  expect(ShellActivityViewSchema.safeParse(good).success).toBe(true);
  for (const broken of [
    { ...good, revision: -1 },
    { ...good, revision: 1.5 },
    { ...good, moreCommands: -1 },
    { ...good, commands: [{ ...runningCommand("1"), id: "0" }] },
    { ...good, commands: [{ ...runningCommand("1"), id: "01" }] },
    { ...good, commands: [{ ...runningCommand("1"), id: "1.0" }] },
    { ...good, commands: [{ ...runningCommand("1"), id: "-1" }] },
    { ...good, commands: [{ ...runningCommand("1"), id: "" }] },
    { ...good, commands: [{ ...runningCommand("1"), id: 1 }] },
    {
      ...good,
      commands: [
        {
          ...runningCommand("1"),
          command: "a".repeat(SHELL_ACTIVITY_LIMITS.command + 1),
        },
      ],
    },
    {
      ...good,
      commands: [{ ...runningCommand("1"), commandTruncated: "yes" }],
    },
    { ...good, commands: [{ ...runningCommand("1"), startedAt: "yesterday" }] },
    { ...good, commands: [{ ...runningCommand("1"), startedAt: null }] },
    {
      ...good,
      commands: Array.from(
        { length: SHELL_ACTIVITY_LIMITS.commands + 1 },
        (_, index) => runningCommand(String(index + 1)),
      ),
    },
    { ...good, commands: {} },
    { revision: 1, commands: [runningCommand("1")] },
  ]) {
    expect(ShellActivityViewSchema.safeParse(broken).success).toBe(false);
  }
  // The event carries the same view as the two reads.
  expect(EVENT_CONTRACT[EVENT_CHANNELS.shellActivityChanged]).toBe(
    ShellActivityViewSchema,
  );
  for (const channel of [
    INVOKE_CHANNELS.getShellActivity,
    INVOKE_CHANNELS.subscribeShellActivity,
  ] as const) {
    expect(INVOKE_CONTRACT[channel].result).toBe(ShellActivityViewSchema);
  }
});

test("the stop of a running command takes exactly one handle and answers a boolean (#36)", () => {
  const { args, result } = INVOKE_CONTRACT[INVOKE_CHANNELS.stopShellCommand];
  expect(args.parse(["12"])).toEqual(["12"]);
  for (const value of [
    [],
    ["1", "2"],
    [undefined],
    [null],
    [1],
    [""],
    ["0"],
    ["007"],
    ["-1"],
    ["1.5"],
    [" 1"],
    ["1 "],
    ["1e3"],
    ["abc"],
    ["9".repeat(33)],
    [{ id: "1" }],
    [["1"]],
    "1",
  ]) {
    expect(args.safeParse(value).success).toBe(false);
  }
  expect(result.parse(true)).toBe(true);
  expect(result.parse(false)).toBe(false);
  expect(result.safeParse("true").success).toBe(false);
});

test("an agent creation takes exactly the project ID and a name of 1 to 64 characters, and nothing that names a device, an owner, or a provider (#294)", () => {
  const { args } = INVOKE_CONTRACT[INVOKE_CHANNELS.createAgent];
  expect(INVOKE_CHANNELS.createAgent).toBe("agents:create");
  expect(args.parse([AGENT_PROJECT_ID, "Reviewer"])).toEqual([
    AGENT_PROJECT_ID,
    "Reviewer",
  ]);
  // Counted in code points, as the protocol counts them.
  const longest = "\u{1F600}".repeat(AGENT_LIMITS.agentName);
  expect(args.parse([AGENT_PROJECT_ID, longest])).toEqual([
    AGENT_PROJECT_ID,
    longest,
  ]);
  expect(AGENT_LIMITS.agentName).toBe(64);
  for (const value of [
    [],
    [AGENT_PROJECT_ID],
    ["Reviewer"],
    [AGENT_PROJECT_ID, ""],
    [AGENT_PROJECT_ID, "x".repeat(AGENT_LIMITS.agentName + 1)],
    [AGENT_PROJECT_ID, 7],
    [AGENT_PROJECT_ID, null],
    [AGENT_PROJECT_ID, { name: "Reviewer" }],
    [AGENT_PROJECT_ID.toUpperCase(), "Reviewer"],
    ["project", "Reviewer"],
    [{ projectId: AGENT_PROJECT_ID, name: "Reviewer" }],
    // A third argument is refused, not dropped: no device, owner, or
    // provider kind crosses.
    [AGENT_PROJECT_ID, "Reviewer", "claude"],
    [AGENT_PROJECT_ID, "Reviewer", { hostDeviceId: AGENT_DEVICE_ID }],
    [AGENT_PROJECT_ID, "Reviewer", null],
  ]) {
    expect(args.safeParse(value).success, JSON.stringify(value)).toBe(false);
  }
});

test("an agent creation result is ok with the agent's ID, refused with a fixed reason and a wait for a wait only, or unknown (#294)", () => {
  const schema = CreateAgentResultSchema;
  expect(Object.isFrozen(CREATE_AGENT_REFUSALS)).toBe(true);
  const ok = { outcome: "ok", agentId: AGENT_ID };
  expect(schema.parse(ok)).toEqual(ok);
  // Nothing else of the agent crosses.
  expect(
    schema.parse({ ...ok, hostDeviceId: AGENT_DEVICE_ID, name: "Reviewer" }),
  ).toEqual(ok);
  expect(schema.parse({ outcome: "unknown", agentId: AGENT_ID })).toEqual({
    outcome: "unknown",
  });
  for (const reason of CREATE_AGENT_REFUSALS) {
    const wait = reason === "too_soon" || reason === "rate_limited";
    const value = {
      outcome: "refused",
      reason,
      retryAfterMs: wait ? 1_000 : null,
    };
    expect(schema.parse(value), reason).toEqual(value);
    expect(
      schema.safeParse({ ...value, retryAfterMs: wait ? null : 1_000 }).success,
      reason,
    ).toBe(false);
  }
  for (const value of [
    { outcome: "refused", reason: "teapot", retryAfterMs: null },
    { outcome: "refused", reason: "run_limit", retryAfterMs: null },
    { outcome: "ok" },
    { outcome: "ok", agentId: "agent" },
    { outcome: "created", agentId: AGENT_ID },
  ]) {
    expect(schema.safeParse(value).success, JSON.stringify(value)).toBe(false);
  }
  // Every refusal of the server's agent creation is one of them.
  for (const reason of [
    "not_found",
    "conflict",
    "agent_limit",
    "rate_limited",
  ]) {
    expect(CREATE_AGENT_REFUSALS).toContain(reason);
  }
});

test("a run request result is ok with the run's ID, refused with a fixed reason and a wait for a wait only, or unknown (#35)", () => {
  const schema = RunRequestResultSchema;
  const ok = { outcome: "ok", runId: RUN_ID };
  expect(schema.parse(ok)).toEqual(ok);
  expect(schema.parse({ outcome: "unknown", runId: RUN_ID })).toEqual({
    outcome: "unknown",
  });
  for (const reason of RUN_REQUEST_REFUSALS) {
    const wait =
      reason === "too_soon" ||
      reason === "rate_limited" ||
      reason === "run_daily_limit";
    const value = {
      outcome: "refused",
      reason,
      retryAfterMs: wait ? 1_000 : null,
    };
    expect(schema.parse(value), reason).toEqual(value);
    expect(
      schema.safeParse({ ...value, retryAfterMs: wait ? null : 1_000 }).success,
      reason,
    ).toBe(false);
  }
  for (const value of [
    { outcome: "refused", reason: "teapot", retryAfterMs: null },
    { outcome: "ok" },
    { outcome: "ok", runId: "run" },
    { outcome: "queued", runId: RUN_ID },
  ]) {
    expect(schema.safeParse(value).success).toBe(false);
  }
  // Every refusal of the server's run creation is one of them.
  for (const reason of [
    "forbidden",
    "not_found",
    "conflict",
    "run_limit",
    "run_daily_limit",
    "rate_limited",
  ]) {
    expect(RUN_REQUEST_REFUSALS).toContain(reason);
  }
});

test("a kept run request outcome takes one project ID, and crosses without a run ID: ok, a refusal with a wait for a wait only, or unknown (#35)", () => {
  const { args, result } =
    INVOKE_CONTRACT[INVOKE_CHANNELS.takeRunRequestOutcome];
  expect(args.parse([AGENT_PROJECT_ID])).toEqual([AGENT_PROJECT_ID]);
  for (const value of [
    [],
    [AGENT_PROJECT_ID, AGENT_PROJECT_ID],
    [AGENT_PROJECT_ID.toUpperCase()],
    [{ projectId: AGENT_PROJECT_ID }],
    [null],
  ]) {
    expect(args.safeParse(value).success).toBe(false);
  }
  expect(result.parse(null)).toBeNull();
  // The run's ID never crosses.
  expect(result.parse({ outcome: "ok", runId: RUN_ID })).toEqual({
    outcome: "ok",
  });
  expect(RunRequestOutcomeSchema.parse({ outcome: "unknown" })).toEqual({
    outcome: "unknown",
  });
  expect(
    RunRequestOutcomeSchema.parse({
      outcome: "refused",
      reason: "run_daily_limit",
      retryAfterMs: 1,
    }),
  ).toEqual({ outcome: "refused", reason: "run_daily_limit", retryAfterMs: 1 });
  for (const value of [
    { outcome: "refused", reason: "run_limit", retryAfterMs: 1_000 },
    { outcome: "refused", reason: "run_daily_limit", retryAfterMs: null },
    { outcome: "refused", reason: "run_daily_limit", retryAfterMs: 0 },
    { outcome: "queued" },
  ]) {
    expect(RunRequestOutcomeSchema.safeParse(value).success).toBe(false);
  }
  // The main process's own refusals, which it never keeps, are refusals of
  // the contract, and none of the server's.
  for (const reason of RUN_REQUEST_LOCAL_REFUSALS) {
    expect(RUN_REQUEST_REFUSALS).toContain(reason);
  }
  for (const reason of [
    "not_signed_in",
    "unavailable",
    "too_soon",
    "rate_limited",
    "forbidden",
    "not_found",
    "conflict",
    "run_limit",
    "run_daily_limit",
    "failed",
  ] as const) {
    expect(RUN_REQUEST_LOCAL_REFUSALS.has(reason)).toBe(false);
  }
  // A repository that is no longer linked here is refused before a send.
  expect(RUN_REQUEST_LOCAL_REFUSALS.has("repository_not_linked")).toBe(true);
});

test("a stop of a run takes the run's ID alone, and answers ok or a fixed refusal without an ID (#35)", () => {
  const { args, result } = INVOKE_CONTRACT[INVOKE_CHANNELS.stopRun];
  expect(INVOKE_CHANNELS.stopRun).toBe("agents:stop-run");
  expect(args.parse([RUN_ID])).toEqual([RUN_ID]);
  for (const value of [
    [],
    [RUN_ID, RUN_ID],
    [RUN_ID, "stopped_on_host"],
    [RUN_ID, AGENT_PROJECT_ID],
    [RUN_ID.toUpperCase()],
    [{ runId: RUN_ID }],
    ["run"],
    [null],
    [7],
  ]) {
    expect(args.safeParse(value).success, JSON.stringify(value)).toBe(false);
  }
  expect(RUN_STOP_REFUSALS).toEqual([
    "unavailable",
    "not_found",
    "not_hosted_here",
    "not_active",
    "ending",
  ]);
  expect(Object.isFrozen(RUN_STOP_REFUSALS)).toBe(true);
  expect(result).toBe(RunStopResultSchema);
  expect(result.parse({ outcome: "ok" })).toEqual({ outcome: "ok" });
  for (const reason of RUN_STOP_REFUSALS) {
    expect(result.parse({ outcome: "refused", reason })).toEqual({
      outcome: "refused",
      reason,
    });
  }
  // No ID crosses beside an answer.
  expect(
    result.parse({ outcome: "ok", runId: RUN_ID, hostDeviceId: RUN_ID }),
  ).toEqual({ outcome: "ok" });
  // A reason beside ok is dropped too.
  expect(result.parse({ outcome: "ok", reason: "ending" })).toEqual({
    outcome: "ok",
  });
  for (const value of [
    { outcome: "refused", reason: "conflict" },
    { outcome: "refused", reason: "stopped_on_host" },
    { outcome: "refused" },
    { outcome: "stopped" },
    null,
  ]) {
    expect(result.safeParse(value).success, JSON.stringify(value)).toBe(false);
  }
});

test("the provider connections cross with an ID, a kind, and a label only", () => {
  const connection = {
    id: GRANT_CONNECTION_ID,
    kind: "claude",
    label: "Work laptop",
  };
  const parsed = ProviderConnectionsResultSchema.parse({
    outcome: "ok",
    connections: [
      { ...connection, apiKey: "sk-secret", hostDeviceId: AGENT_DEVICE_ID },
    ],
  });
  expect(parsed).toEqual({ outcome: "ok", connections: [connection] });
  expect(JSON.stringify(parsed)).not.toContain("sk-secret");
  for (const reason of PROVIDER_CONNECTION_READ_PROBLEMS) {
    expect(
      ProviderConnectionsResultSchema.parse({ outcome: "refused", reason }),
    ).toEqual({ outcome: "refused", reason });
  }
  for (const value of [
    { ...connection, kind: "gemini" },
    { ...connection, label: "" },
    {
      ...connection,
      label: "a".repeat(GRANT_LIMITS.providerConnectionLabel + 1),
    },
  ]) {
    expect(
      ProviderConnectionsResultSchema.safeParse({
        outcome: "ok",
        connections: [value],
      }).success,
    ).toBe(false);
  }
});

const CHAT_MESSAGE_ID = "0192f0a0-7b3c-7d4e-8f50-000000001001";
const CHAT_EVENT_ID = "0192f0a0-7b3c-7d4e-8f50-000000003001";
const CHAT_USER_ID = "0192f0a0-7b3c-7d4e-8f50-0000000000b1";

function chatMessage(overrides: Record<string, unknown> = {}) {
  return {
    id: CHAT_MESSAGE_ID,
    seq: 1,
    authorKind: "member",
    authorName: "Ada Lovelace",
    writtenByMe: true,
    body: "Hello",
    createdAt: RUN_AT,
    ...overrides,
  };
}

function chatPending(overrides: Record<string, unknown> = {}) {
  return {
    eventId: CHAT_EVENT_ID,
    body: "Waiting",
    status: "waiting",
    mayBeStored: false,
    ...overrides,
  };
}

function chatViewValue(overrides: Record<string, unknown> = {}) {
  return {
    status: "ready",
    revision: 4,
    workspaceId: AGENT_WORKSPACE_ID,
    projectId: AGENT_PROJECT_ID,
    messages: [chatMessage()],
    moreMessages: 0,
    older: "available",
    pending: [chatPending()],
    morePending: 0,
    mayBeStoredCount: 0,
    ...overrides,
  };
}

test("a chat view with every status, problem, older state, and pending state is accepted and frozen", () => {
  for (const status of CHAT_STATUSES) {
    if (status === "unavailable") {
      for (const problem of CHAT_PROBLEMS) {
        const value = chatViewValue({ status, problem });
        expect(ChatViewSchema.parse(value)).toEqual(value);
      }
      continue;
    }
    const value = chatViewValue({ status });
    expect(ChatViewSchema.parse(value)).toEqual(value);
  }
  for (const older of CHAT_OLDER_STATES) {
    for (const olderProblem of [undefined, ...CHAT_PROBLEMS]) {
      const value = chatViewValue(
        olderProblem === undefined ? { older } : { older, olderProblem },
      );
      expect(ChatViewSchema.parse(value)).toEqual(value);
    }
  }
  const value = chatViewValue({
    status: "no_project",
    workspaceId: null,
    projectId: null,
    messages: [
      chatMessage(),
      chatMessage({ seq: 2, authorKind: "agent", authorName: "Unknown agent" }),
    ],
    moreMessages: 9,
    pending: [
      chatPending(),
      chatPending({ mayBeStored: true }),
      chatPending({ status: "sending", mayBeStored: true }),
      ...CHAT_NOT_SENT_REASONS.map((reason) =>
        chatPending({ status: "not_sent", reason }),
      ),
    ],
    morePending: 3,
    mayBeStoredCount: 4,
  });
  const parsed = ChatViewSchema.parse(value);
  expect(parsed).toEqual(value);
  expect(Object.isFrozen(parsed.messages)).toBe(true);
  expect(Object.isFrozen(parsed.pending)).toBe(true);
});

test("a chat view drops unknown keys at every level, so no member ID, user ID, or device ID crosses", () => {
  const parsed = ChatViewSchema.parse(
    chatViewValue({
      problem: "failed",
      userId: CHAT_USER_ID,
      deviceId: AGENT_DEVICE_ID,
      messages: [
        chatMessage({
          author: { kind: "member", memberId: MEMBER_ID },
          memberId: MEMBER_ID,
          projectId: AGENT_PROJECT_ID,
        }),
      ],
      pending: [
        chatPending({ userId: CHAT_USER_ID, deviceId: AGENT_DEVICE_ID }),
      ],
    }),
  );

  expect(parsed).toEqual(chatViewValue());
  for (const hidden of [MEMBER_ID, CHAT_USER_ID, AGENT_DEVICE_ID]) {
    expect(JSON.stringify(parsed)).not.toContain(hidden);
  }
});

test("a chat body is bounded by its length only, because the main process checked it with the protocol's rules", () => {
  // A character that the protocol refuses passes here: no pattern runs over
  // the bodies on every publish.
  const unchecked = "Tab\there";
  expect(
    ChatViewSchema.safeParse(
      chatViewValue({
        messages: [chatMessage({ body: unchecked })],
        pending: [chatPending({ body: unchecked })],
      }),
    ).success,
  ).toBe(true);

  // A body over the limit is refused with one issue.
  const result = ChatViewSchema.safeParse(
    chatViewValue({
      messages: [chatMessage({ body: "x".repeat(CHAT_LIMITS.body + 1) })],
    }),
  );
  expect(result.success).toBe(false);
  expect(result.error?.issues).toHaveLength(1);
  expect(result.error?.issues[0]?.code).toBe("too_big");
});

test("a chat view over the limits or with wrong values is refused", () => {
  const many = <T>(item: T, count: number) =>
    Array.from({ length: count }, () => item);
  for (const value of [
    chatViewValue({ status: "unavailable" }),
    chatViewValue({ status: "unavailable", problem: "busy" }),
    chatViewValue({ status: "paused" }),
    chatViewValue({ revision: -1 }),
    chatViewValue({ revision: 1.5 }),
    chatViewValue({ moreMessages: -1 }),
    chatViewValue({ moreMessages: undefined }),
    chatViewValue({ morePending: 0.5 }),
    chatViewValue({ morePending: undefined }),
    chatViewValue({ mayBeStoredCount: -1 }),
    chatViewValue({ mayBeStoredCount: undefined }),
    chatViewValue({ older: "more" }),
    chatViewValue({ older: undefined }),
    chatViewValue({ olderProblem: "busy" }),
    chatViewValue({ workspaceId: "workspace" }),
    chatViewValue({ projectId: AGENT_PROJECT_ID.toUpperCase() }),
    chatViewValue({
      messages: many(chatMessage(), CHAT_LIMITS.messages + 1),
    }),
    chatViewValue({ pending: many(chatPending(), CHAT_LIMITS.pending + 1) }),
    chatViewValue({ messages: [chatMessage({ id: MOUNT_ID })] }),
    chatViewValue({ messages: [chatMessage({ seq: 0 })] }),
    chatViewValue({ messages: [chatMessage({ seq: 1.5 })] }),
    chatViewValue({ messages: [chatMessage({ authorKind: "device" })] }),
    chatViewValue({ messages: [chatMessage({ authorName: "" })] }),
    chatViewValue({
      messages: [
        chatMessage({ authorName: "a".repeat(CHAT_LIMITS.authorName + 1) }),
      ],
    }),
    chatViewValue({ messages: [chatMessage({ authorName: undefined })] }),
    // Whether the account wrote it is a flag (#35), never left out.
    chatViewValue({ messages: [chatMessage({ writtenByMe: undefined })] }),
    chatViewValue({ messages: [chatMessage({ writtenByMe: "yes" })] }),
    chatViewValue({ messages: [chatMessage({ writtenByMe: 1 })] }),
    chatViewValue({ messages: [chatMessage({ body: "" })] }),
    chatViewValue({
      messages: [
        chatMessage({ body: "\u{1F600}".repeat(CHAT_LIMITS.body + 1) }),
      ],
    }),
    chatViewValue({ messages: [chatMessage({ createdAt: "now" })] }),
    chatViewValue({ pending: [chatPending({ eventId: "event" })] }),
    chatViewValue({ pending: [chatPending({ body: "" })] }),
    chatViewValue({
      pending: [chatPending({ body: "x".repeat(CHAT_LIMITS.body + 1) })],
    }),
    chatViewValue({ pending: [chatPending({ status: "stored" })] }),
    // Whether it may be stored is a flag of every state, never left out.
    chatViewValue({ pending: [chatPending({ mayBeStored: undefined })] }),
    chatViewValue({
      pending: [
        chatPending({
          status: "not_sent",
          reason: "conflict",
          mayBeStored: undefined,
        }),
      ],
    }),
    chatViewValue({ pending: [chatPending({ status: "not_sent" })] }),
    chatViewValue({
      pending: [chatPending({ status: "not_sent", reason: "too_large" })],
    }),
  ]) {
    expect(ChatViewSchema.safeParse(value).success).toBe(false);
  }

  // At the limits, everything is accepted.
  expect(
    ChatViewSchema.safeParse(
      chatViewValue({
        messages: many(
          chatMessage({
            authorName: "\u{1F600}".repeat(CHAT_LIMITS.authorName),
            body: "\u{1F600}".repeat(CHAT_LIMITS.body),
          }),
          CHAT_LIMITS.messages,
        ),
        pending: many(
          chatPending({ body: "x".repeat(CHAT_LIMITS.body) }),
          CHAT_LIMITS.pending,
        ),
      }),
    ).success,
  ).toBe(true);
});

test("send takes exactly one string within the limit, counted in characters", () => {
  const { args } = INVOKE_CONTRACT[INVOKE_CHANNELS.sendChatMessage];
  const longest = "\u{1F600}".repeat(CHAT_LIMITS.sendText);

  expect(args.parse(["Hello"])).toEqual(["Hello"]);
  expect(args.parse([""])).toEqual([""]);
  expect(args.parse([longest])).toEqual([longest]);
  for (const value of [
    [],
    ["x".repeat(CHAT_LIMITS.sendText + 1)],
    [`${longest}x`],
    [null],
    [1],
    [{ text: "Hello" }],
    ["Hello", "again"],
    ["Hello", undefined],
    "Hello",
  ]) {
    expect(args.safeParse(value).success).toBe(false);
  }
  const result = args.safeParse(["secret-".repeat(10_000)]);
  expect(JSON.stringify(result.error?.issues)).not.toContain("secret");
});

test("retry and discard take exactly one lowercase UUIDv7, and the other chat channels nothing", () => {
  for (const channel of [
    INVOKE_CHANNELS.retryChatMessage,
    INVOKE_CHANNELS.discardChatMessage,
  ]) {
    const { args } = INVOKE_CONTRACT[channel];
    expect(args.parse([CHAT_EVENT_ID])).toEqual([CHAT_EVENT_ID]);
    for (const value of NOT_PROTOCOL_IDS) {
      expect(args.safeParse([value]).success, String(value)).toBe(false);
    }
    for (const value of [[], [null], [CHAT_EVENT_ID, CHAT_EVENT_ID]]) {
      expect(args.safeParse(value).success).toBe(false);
    }
  }
  for (const channel of [
    INVOKE_CHANNELS.getChatState,
    INVOKE_CHANNELS.subscribeChatState,
    INVOKE_CHANNELS.loadOlderChatMessages,
  ]) {
    const { args } = INVOKE_CONTRACT[channel];
    expect(args.parse([])).toEqual([]);
    expect(args.safeParse([CHAT_EVENT_ID]).success).toBe(false);
  }
  expect(EVENT_CONTRACT[EVENT_CHANNELS.chatStateChanged]).toBe(ChatViewSchema);
});

test("the results of send, retry, discard, and load-older hold only fixed values and an event ID", () => {
  expect(
    ChatSendResultSchema.parse({
      outcome: "accepted",
      eventId: CHAT_EVENT_ID,
      body: "Hello",
    }),
  ).toEqual({ outcome: "accepted", eventId: CHAT_EVENT_ID });
  for (const reason of CHAT_SEND_REFUSALS) {
    expect(
      ChatSendResultSchema.parse({ outcome: "refused", reason, text: "x" }),
    ).toEqual({ outcome: "refused", reason });
  }
  for (const value of [
    { outcome: "accepted" },
    { outcome: "accepted", eventId: "event" },
    { outcome: "refused", reason: "busy" },
    { outcome: "sent" },
    "accepted",
  ]) {
    expect(ChatSendResultSchema.safeParse(value).success).toBe(false);
  }
  for (const result of CHAT_LOAD_OLDER_RESULTS) {
    expect(ChatLoadOlderResultSchema.parse(result)).toBe(result);
  }
  expect(ChatLoadOlderResultSchema.safeParse("loading").success).toBe(false);
  for (const channel of [
    INVOKE_CHANNELS.retryChatMessage,
    INVOKE_CHANNELS.discardChatMessage,
  ]) {
    const { result } = INVOKE_CONTRACT[channel];
    expect(result.parse(true)).toBe(true);
    expect(result.safeParse("true").success).toBe(false);
  }
});

// The invitations (#95).

/** A valid invitation code of the protocol. */
const INVITATION_CODE = `mmdi_${"Inv1tat10nC0de-_".repeat(3).slice(0, 42)}Q`;
const INVITATION_ID = "0192f0a0-7b3c-7d4e-8f50-0000000000e1";

function invitationsView(overrides: Record<string, unknown> = {}) {
  return {
    status: "ready",
    revision: 2,
    workspaceId: WORKSPACE_ID,
    invitations: [
      {
        invitationId: INVITATION_ID,
        memberId: PERSON_ID,
        creatorName: "Ada Owner",
        createdAt: VERIFIED_AT,
        expiresAt: VERIFIED_AT,
      },
    ],
    ...overrides,
  };
}

test("an invitations view with every status and problem is accepted and frozen, with a problem only while unavailable", () => {
  for (const status of INVITATION_STATUSES) {
    if (status === "unavailable") {
      for (const problem of WORKSPACE_PROBLEMS) {
        const value = invitationsView({ status, problem });
        expect(InvitationsViewSchema.parse(value)).toEqual(value);
      }
      expect(
        InvitationsViewSchema.safeParse(invitationsView({ status })).success,
      ).toBe(false);
    } else {
      const value = invitationsView({ status });
      expect(InvitationsViewSchema.parse(value), status).toEqual(value);
      expect(
        InvitationsViewSchema.safeParse(
          invitationsView({ status, problem: "failed" }),
        ).success,
      ).toBe(true);
    }
  }
  const parsed = InvitationsViewSchema.parse(invitationsView());
  expect(Object.isFrozen(parsed.invitations)).toBe(true);
});

test("an invitations view drops unknown keys at every level, so no code, user ID, or creator's member ID crosses", () => {
  const parsed = InvitationsViewSchema.parse(
    invitationsView({
      code: INVITATION_CODE,
      userId: PERSON_USER_ID,
      invitations: [
        {
          invitationId: INVITATION_ID,
          memberId: PERSON_ID,
          creatorName: "Ada Owner",
          createdAt: VERIFIED_AT,
          expiresAt: VERIFIED_AT,
          code: INVITATION_CODE,
          createdByMemberId: OTHER_PERSON_ID,
          userId: PERSON_USER_ID,
        },
      ],
    }),
  );
  expect(parsed).toEqual(invitationsView());
  const text = JSON.stringify(parsed);
  for (const hidden of [INVITATION_CODE, PERSON_USER_ID, OTHER_PERSON_ID]) {
    expect(text).not.toContain(hidden);
  }
});

test("an invitations view over the limits or with wrong values is refused", () => {
  const item = invitationsView().invitations[0];
  for (const value of [
    invitationsView({ status: "busy" }),
    invitationsView({ revision: -1 }),
    invitationsView({ workspaceId: "workspace" }),
    invitationsView({ invitations: null }),
    invitationsView({
      invitations: Array.from(
        { length: INVITATION_LIMITS.invitations + 1 },
        () => item,
      ),
    }),
    invitationsView({ invitations: [{ ...item, invitationId: "x" }] }),
    invitationsView({ invitations: [{ ...item, memberId: MOUNT_ID }] }),
    invitationsView({ invitations: [{ ...item, creatorName: "" }] }),
    invitationsView({
      invitations: [
        {
          ...item,
          creatorName: "a".repeat(INVITATION_LIMITS.displayName + 1),
        },
      ],
    }),
    invitationsView({ invitations: [{ ...item, createdAt: "yesterday" }] }),
    invitationsView({ invitations: [{ ...item, expiresAt: null }] }),
    invitationsView({ status: "unavailable", problem: "secret" }),
  ]) {
    expect(InvitationsViewSchema.safeParse(value).success).toBe(false);
  }
  expect(
    InvitationsViewSchema.safeParse(
      invitationsView({
        invitations: Array.from(
          { length: INVITATION_LIMITS.invitations },
          () => item,
        ),
      }),
    ).success,
  ).toBe(true);
});

test("the invitations' get, subscribe, and load take no argument, and load answers loading or a fixed refusal", () => {
  for (const channel of [
    INVOKE_CHANNELS.getInvitationState,
    INVOKE_CHANNELS.subscribeInvitationState,
    INVOKE_CHANNELS.loadInvitations,
  ]) {
    expect(INVOKE_CONTRACT[channel].args.parse([])).toEqual([]);
    expect(
      INVOKE_CONTRACT[channel].args.safeParse([WORKSPACE_ID]).success,
    ).toBe(false);
  }
  expect(INVOKE_CONTRACT[INVOKE_CHANNELS.loadInvitations].result).toBe(
    InvitationLoadResultSchema,
  );
  expect(EVENT_CONTRACT[EVENT_CHANNELS.invitationStateChanged]).toBe(
    InvitationsViewSchema,
  );
  expect(InvitationLoadResultSchema.parse({ outcome: "loading" })).toEqual({
    outcome: "loading",
  });
  for (const reason of INVITATION_LOAD_REFUSALS) {
    expect(
      InvitationLoadResultSchema.parse({ outcome: "refused", reason }),
    ).toEqual({ outcome: "refused", reason });
  }
  for (const value of [
    { outcome: "loaded" },
    { outcome: "refused", reason: "busy" },
    { outcome: "refused" },
    null,
  ]) {
    expect(InvitationLoadResultSchema.safeParse(value).success).toBe(false);
  }
});

test("create takes two IDs and a lifetime of 1 hour to 7 days or null, revoke two IDs, and preview and accept exactly one invitation code", () => {
  const create = INVOKE_CONTRACT[INVOKE_CHANNELS.createInvitation].args;
  const revoke = INVOKE_CONTRACT[INVOKE_CHANNELS.revokeInvitation].args;
  for (const lifetime of [null, 3_600, 86_400, 604_800]) {
    const valid = [WORKSPACE_ID, PERSON_ID, lifetime];
    expect(create.parse(valid)).toEqual(valid);
  }
  for (const value of [
    [WORKSPACE_ID, PERSON_ID],
    [WORKSPACE_ID, PERSON_ID, undefined],
    [WORKSPACE_ID, PERSON_ID, null, null],
    [WORKSPACE_ID, PERSON_ID, 3_599],
    [WORKSPACE_ID, PERSON_ID, 604_801],
    [WORKSPACE_ID, PERSON_ID, 3_600.5],
    [WORKSPACE_ID, PERSON_ID, "3600"],
    [WORKSPACE_ID, "member", null],
    [WORKSPACE_ID.toUpperCase(), PERSON_ID, null],
    [],
  ]) {
    expect(create.safeParse(value).success, JSON.stringify(value)).toBe(false);
  }
  expect(revoke.parse([WORKSPACE_ID, INVITATION_ID])).toEqual([
    WORKSPACE_ID,
    INVITATION_ID,
  ]);
  for (const value of NOT_PROTOCOL_IDS) {
    expect(revoke.safeParse([WORKSPACE_ID, value]).success).toBe(false);
    expect(revoke.safeParse([value, INVITATION_ID]).success).toBe(false);
  }
  expect(
    revoke.safeParse([WORKSPACE_ID, INVITATION_ID, INVITATION_ID]).success,
  ).toBe(false);

  for (const channel of [
    INVOKE_CHANNELS.previewInvitation,
    INVOKE_CHANNELS.acceptInvitation,
  ]) {
    const { args } = INVOKE_CONTRACT[channel];
    expect(args.parse([INVITATION_CODE])).toEqual([INVITATION_CODE]);
    for (const value of [
      [],
      [INVITATION_CODE, INVITATION_CODE],
      [` ${INVITATION_CODE}`],
      [`${INVITATION_CODE} `],
      [INVITATION_CODE.toUpperCase()],
      [INVITATION_CODE.slice(0, -1)],
      [`${INVITATION_CODE.slice(0, -1)}R`],
      [`mmdc_${INVITATION_CODE.slice(5)}`],
      [""],
      [1],
      [null],
      [{ code: INVITATION_CODE }],
    ]) {
      expect(args.safeParse(value).success, channel).toBe(false);
    }
  }
});

test("a refused code is not repeated in the error, and a long text is refused with one issue", () => {
  for (const text of [
    `${INVITATION_CODE} `,
    INVITATION_CODE.toUpperCase(),
    `${INVITATION_CODE}${"x".repeat(100_000)}`,
  ]) {
    const result = INVOKE_CONTRACT[
      INVOKE_CHANNELS.acceptInvitation
    ].args.safeParse([text]);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).not.toContain(
      INVITATION_CODE.slice(5, 20),
    );
    expect(JSON.stringify(result.error?.issues)).not.toContain(
      INVITATION_CODE.toUpperCase().slice(5, 20),
    );
  }
  const long = InvitationCodeTextSchema.safeParse("x".repeat(100_000));
  expect(long.error?.issues).toHaveLength(1);
});

test("an invitation action answers ok with its own fields, refused with a known reason and a wait only for a wait, or unknown", () => {
  const waits = new Set(["too_soon", "rate_limited"]);
  const cases = [
    [
      INVOKE_CHANNELS.createInvitation,
      CreateInvitationResultSchema,
      INVITATION_ACTION_REFUSALS,
      {
        outcome: "ok",
        invitationId: INVITATION_ID,
        code: INVITATION_CODE,
        expiresAt: VERIFIED_AT,
      },
    ],
    [
      INVOKE_CHANNELS.revokeInvitation,
      RevokeInvitationResultSchema,
      INVITATION_ACTION_REFUSALS,
      { outcome: "ok" },
    ],
    [
      INVOKE_CHANNELS.previewInvitation,
      PreviewInvitationResultSchema,
      JOIN_INVITATION_REFUSALS,
      {
        outcome: "ok",
        workspaceName: "Workspace Alpha",
        displayName: "Grace Invitee",
        inviterName: "Ada Owner",
        inviterLogin: "octocat",
        inviterVerifiedAt: VERIFIED_AT,
        expiresAt: VERIFIED_AT,
      },
    ],
    [
      INVOKE_CHANNELS.acceptInvitation,
      AcceptInvitationResultSchema,
      JOIN_INVITATION_REFUSALS,
      {
        outcome: "ok",
        workspaceId: WORKSPACE_ID,
        workspaceName: "Workspace Alpha",
      },
    ],
  ] as const;
  for (const [channel, schema, refusals, ok] of cases) {
    expect(INVOKE_CONTRACT[channel].result).toBe(schema);
    expect(schema.parse(ok)).toEqual(ok);
    expect(schema.parse({ outcome: "unknown" })).toEqual({
      outcome: "unknown",
    });
    for (const reason of refusals) {
      const retryAfterMs = waits.has(reason) ? 1_500 : null;
      const value = { outcome: "refused", reason, retryAfterMs };
      expect(schema.parse(value), reason).toEqual(value);
      expect(
        schema.safeParse({
          ...value,
          retryAfterMs: retryAfterMs === null ? 1_500 : null,
        }).success,
        reason,
      ).toBe(false);
    }
    for (const value of [
      null,
      {},
      { outcome: "refused", reason: "busy", retryAfterMs: null },
      { outcome: "refused", reason: "forbidden", retryAfterMs: null },
      { outcome: "refused", reason: "too_soon", retryAfterMs: 0 },
      { outcome: "failed" },
    ]) {
      expect(schema.safeParse(value).success, channel).toBe(false);
    }
    // Unknown keys are dropped, so no user ID or other value crosses.
    expect(
      schema.parse({
        ...ok,
        userId: PERSON_USER_ID,
        member: { id: PERSON_ID },
      }),
    ).toEqual(ok);
  }
  // Only a create's answer holds a code, and only a valid one.
  for (const code of [
    undefined,
    "",
    `${INVITATION_CODE} `,
    INVITATION_CODE.slice(0, -1),
  ]) {
    expect(
      CreateInvitationResultSchema.safeParse({ ...cases[0][3], code }).success,
    ).toBe(false);
  }
  expect(
    PreviewInvitationResultSchema.parse({
      ...cases[2][3],
      code: INVITATION_CODE,
    }),
  ).toEqual(cases[2][3]);
  // The refusals of a selected workspace's actions and of a join differ.
  expect(JOIN_INVITATION_REFUSALS).not.toContain("not_selected");
  expect(INVITATION_ACTION_REFUSALS).not.toContain("invitation_invalid");
  expect(
    PreviewInvitationResultSchema.safeParse({
      ...cases[2][3],
      inviterLogin: "not a login",
    }).success,
  ).toBe(false);
});

// The join requests of the owner and the admins (#95).

const JOIN_REQUEST_ID = "0192f0a0-7b3c-7d4e-8f50-0000000000f1";

function pendingRequest(overrides: Record<string, unknown> = {}) {
  return {
    joinRequestId: JOIN_REQUEST_ID,
    requestedName: "Linus Requester",
    login: "linus",
    verifiedAt: VERIFIED_AT,
    accountCreatedAt: VERIFIED_AT,
    createdAt: VERIFIED_AT,
    expiresAt: VERIFIED_AT,
    ...overrides,
  };
}

function blockedRequest(overrides: Record<string, unknown> = {}) {
  return {
    joinRequestId: JOIN_REQUEST_ID,
    requestedName: "Grace Blocked",
    login: "grace",
    verifiedAt: VERIFIED_AT,
    accountCreatedAt: VERIFIED_AT,
    createdAt: VERIFIED_AT,
    blockedAt: VERIFIED_AT,
    ...overrides,
  };
}

function joinRequestsView(overrides: Record<string, unknown> = {}) {
  return {
    status: "ready",
    revision: 2,
    workspaceId: WORKSPACE_ID,
    pending: [pendingRequest()],
    blocked: [blockedRequest()],
    pausedAt: null,
    ...overrides,
  };
}

test("a join requests view with every status and problem is accepted and frozen, with a problem only while unavailable, and a pause time or null", () => {
  for (const status of JOIN_REQUEST_STATUSES) {
    if (status === "unavailable") {
      for (const problem of WORKSPACE_PROBLEMS) {
        const value = joinRequestsView({ status, problem });
        expect(JoinRequestsViewSchema.parse(value)).toEqual(value);
      }
      expect(
        JoinRequestsViewSchema.safeParse(joinRequestsView({ status })).success,
      ).toBe(false);
    } else {
      const value = joinRequestsView({ status });
      expect(JoinRequestsViewSchema.parse(value), status).toEqual(value);
    }
  }
  const paused = joinRequestsView({ pausedAt: VERIFIED_AT });
  expect(JoinRequestsViewSchema.parse(paused)).toEqual(paused);
  // A block of an erased account has no login and no times of it.
  const erased = joinRequestsView({
    blocked: [
      blockedRequest({ login: null, verifiedAt: null, accountCreatedAt: null }),
    ],
  });
  expect(JoinRequestsViewSchema.parse(erased)).toEqual(erased);
  const parsed = JoinRequestsViewSchema.parse(joinRequestsView());
  expect(Object.isFrozen(parsed.pending)).toBe(true);
  expect(Object.isFrozen(parsed.blocked)).toBe(true);
});

test("a join requests view drops unknown keys at every level, so no user ID crosses", () => {
  const parsed = JoinRequestsViewSchema.parse(
    joinRequestsView({
      userId: PERSON_USER_ID,
      pending: [
        pendingRequest({
          userId: PERSON_USER_ID,
          requester: { userId: PERSON_USER_ID },
          workspaceId: WORKSPACE_ID,
          decision: null,
        }),
      ],
      blocked: [
        blockedRequest({
          userId: PERSON_USER_ID,
          decidedByMemberId: PERSON_ID,
        }),
      ],
    }),
  );
  expect(parsed).toEqual(joinRequestsView());
  const text = JSON.stringify(parsed);
  for (const hidden of [PERSON_USER_ID, PERSON_ID]) {
    expect(text).not.toContain(hidden);
  }
});

test("a join requests view over the limits or with wrong values is refused", () => {
  const item = pendingRequest();
  const block = blockedRequest();
  for (const value of [
    joinRequestsView({ status: "busy" }),
    joinRequestsView({ revision: -1 }),
    joinRequestsView({ workspaceId: "workspace" }),
    joinRequestsView({ pending: null }),
    joinRequestsView({ blocked: undefined }),
    joinRequestsView({ pausedAt: undefined }),
    joinRequestsView({ pausedAt: "yesterday" }),
    joinRequestsView({
      pending: Array.from(
        { length: JOIN_REQUEST_LIMITS.requests + 1 },
        () => item,
      ),
    }),
    joinRequestsView({
      blocked: Array.from(
        { length: JOIN_REQUEST_LIMITS.requests + 1 },
        () => block,
      ),
    }),
    joinRequestsView({ pending: [{ ...item, joinRequestId: "x" }] }),
    joinRequestsView({ pending: [{ ...item, requestedName: "" }] }),
    joinRequestsView({
      pending: [
        {
          ...item,
          requestedName: "a".repeat(JOIN_REQUEST_LIMITS.displayName + 1),
        },
      ],
    }),
    // A pending request always shows its requester.
    joinRequestsView({ pending: [{ ...item, login: null }] }),
    joinRequestsView({ pending: [{ ...item, accountCreatedAt: null }] }),
    joinRequestsView({ pending: [{ ...item, login: "not a login" }] }),
    joinRequestsView({ pending: [{ ...item, expiresAt: null }] }),
    joinRequestsView({ blocked: [{ ...block, blockedAt: null }] }),
    joinRequestsView({ blocked: [{ ...block, login: "not a login" }] }),
    joinRequestsView({ status: "unavailable", problem: "secret" }),
  ]) {
    expect(JoinRequestsViewSchema.safeParse(value).success).toBe(false);
  }
  expect(
    JoinRequestsViewSchema.safeParse(
      joinRequestsView({
        pending: Array.from(
          { length: JOIN_REQUEST_LIMITS.requests },
          () => item,
        ),
        blocked: Array.from(
          { length: JOIN_REQUEST_LIMITS.requests },
          () => block,
        ),
      }),
    ).success,
  ).toBe(true);
});

test("the join requests' get, subscribe, and load take no argument, and load answers loading or a fixed refusal", () => {
  for (const channel of [
    INVOKE_CHANNELS.getJoinRequestState,
    INVOKE_CHANNELS.subscribeJoinRequestState,
    INVOKE_CHANNELS.loadJoinRequests,
  ]) {
    expect(INVOKE_CONTRACT[channel].args.parse([])).toEqual([]);
    expect(
      INVOKE_CONTRACT[channel].args.safeParse([WORKSPACE_ID]).success,
    ).toBe(false);
  }
  expect(INVOKE_CONTRACT[INVOKE_CHANNELS.loadJoinRequests].result).toBe(
    JoinRequestLoadResultSchema,
  );
  expect(EVENT_CONTRACT[EVENT_CHANNELS.joinRequestStateChanged]).toBe(
    JoinRequestsViewSchema,
  );
  for (const reason of JOIN_REQUEST_LOAD_REFUSALS) {
    expect(
      JoinRequestLoadResultSchema.parse({ outcome: "refused", reason }),
    ).toEqual({ outcome: "refused", reason });
  }
  for (const value of [
    { outcome: "loaded" },
    { outcome: "refused", reason: "busy" },
    null,
  ]) {
    expect(JoinRequestLoadResultSchema.safeParse(value).success).toBe(false);
  }
});

test("approve takes two IDs and a display name of 1 to 64 characters or null; deny, block, and unblock two IDs; deny all, pause, and resume one", () => {
  const approve = INVOKE_CONTRACT[INVOKE_CHANNELS.approveJoinRequest].args;
  for (const name of [
    null,
    "Linus",
    "\u{1F600}".repeat(PEOPLE_LIMITS.displayName),
  ]) {
    const valid = [WORKSPACE_ID, JOIN_REQUEST_ID, name];
    expect(approve.parse(valid)).toEqual(valid);
  }
  for (const value of [
    [WORKSPACE_ID, JOIN_REQUEST_ID],
    [WORKSPACE_ID, JOIN_REQUEST_ID, undefined],
    [WORKSPACE_ID, JOIN_REQUEST_ID, ""],
    [WORKSPACE_ID, JOIN_REQUEST_ID, "a".repeat(PEOPLE_LIMITS.displayName + 1)],
    [WORKSPACE_ID, JOIN_REQUEST_ID, 1],
    [WORKSPACE_ID, JOIN_REQUEST_ID, null, null],
    [WORKSPACE_ID, "request", null],
    [WORKSPACE_ID.toUpperCase(), JOIN_REQUEST_ID, null],
    [],
  ]) {
    expect(approve.safeParse(value).success, JSON.stringify(value)).toBe(false);
  }
  for (const channel of [
    INVOKE_CHANNELS.denyJoinRequest,
    INVOKE_CHANNELS.blockJoinRequest,
    INVOKE_CHANNELS.unblockJoinRequest,
  ]) {
    const { args } = INVOKE_CONTRACT[channel];
    expect(args.parse([WORKSPACE_ID, JOIN_REQUEST_ID])).toEqual([
      WORKSPACE_ID,
      JOIN_REQUEST_ID,
    ]);
    for (const value of NOT_PROTOCOL_IDS) {
      expect(args.safeParse([WORKSPACE_ID, value]).success).toBe(false);
      expect(args.safeParse([value, JOIN_REQUEST_ID]).success).toBe(false);
    }
    expect(
      args.safeParse([WORKSPACE_ID, JOIN_REQUEST_ID, JOIN_REQUEST_ID]).success,
    ).toBe(false);
    expect(args.safeParse([WORKSPACE_ID]).success).toBe(false);
  }
  for (const channel of [
    INVOKE_CHANNELS.denyAllJoinRequests,
    INVOKE_CHANNELS.pauseJoinRequests,
    INVOKE_CHANNELS.resumeJoinRequests,
  ]) {
    const { args } = INVOKE_CONTRACT[channel];
    expect(args.parse([WORKSPACE_ID])).toEqual([WORKSPACE_ID]);
    for (const value of NOT_PROTOCOL_IDS) {
      expect(args.safeParse([value]).success).toBe(false);
    }
    expect(args.safeParse([WORKSPACE_ID, WORKSPACE_ID]).success).toBe(false);
    expect(args.safeParse([]).success).toBe(false);
  }
});

test("a join request action answers ok, for an approval with a member ID only, refused with a known reason and a wait only for a wait, or unknown", () => {
  const waits = new Set(["too_soon", "rate_limited"]);
  const cases: readonly (readonly [
    keyof typeof INVOKE_CONTRACT,
    (
      | typeof ApproveJoinRequestResultSchema
      | typeof JoinRequestActionResultSchema
    ),
    Record<string, unknown>,
  ])[] = [
    [
      INVOKE_CHANNELS.approveJoinRequest,
      ApproveJoinRequestResultSchema,
      { outcome: "ok", memberId: PERSON_ID },
    ],
    ...[
      INVOKE_CHANNELS.denyJoinRequest,
      INVOKE_CHANNELS.denyAllJoinRequests,
      INVOKE_CHANNELS.blockJoinRequest,
      INVOKE_CHANNELS.unblockJoinRequest,
      INVOKE_CHANNELS.pauseJoinRequests,
      INVOKE_CHANNELS.resumeJoinRequests,
    ].map(
      (channel) =>
        [channel, JoinRequestActionResultSchema, { outcome: "ok" }] as const,
    ),
  ];
  for (const [channel, schema, ok] of cases) {
    expect(INVOKE_CONTRACT[channel].result, channel).toBe(schema);
    expect(schema.parse(ok)).toEqual(ok);
    expect(schema.parse({ outcome: "unknown" })).toEqual({
      outcome: "unknown",
    });
    for (const reason of JOIN_REQUEST_ACTION_REFUSALS) {
      const retryAfterMs = waits.has(reason) ? 1_500 : null;
      const value = { outcome: "refused", reason, retryAfterMs };
      expect(schema.parse(value), reason).toEqual(value);
      expect(
        schema.safeParse({
          ...value,
          retryAfterMs: retryAfterMs === null ? 1_500 : null,
        }).success,
        reason,
      ).toBe(false);
    }
    for (const value of [
      null,
      {},
      { outcome: "refused", reason: "busy", retryAfterMs: null },
      { outcome: "refused", reason: "forbidden", retryAfterMs: null },
      { outcome: "refused", reason: "too_soon", retryAfterMs: 0 },
      { outcome: "failed" },
    ]) {
      expect(schema.safeParse(value).success, channel).toBe(false);
    }
    // Unknown keys are dropped, so no user ID or other value crosses.
    expect(
      schema.parse({
        ...ok,
        userId: PERSON_USER_ID,
        member: { id: PERSON_ID },
      }),
    ).toEqual(ok);
  }
  expect(
    ApproveJoinRequestResultSchema.safeParse({ outcome: "ok", memberId: "x" })
      .success,
  ).toBe(false);
  expect(
    ApproveJoinRequestResultSchema.safeParse({ outcome: "ok" }).success,
  ).toBe(false);
  expect(JOIN_REQUEST_ACTION_REFUSALS).toContain("not_selected");
  expect(JOIN_REQUEST_ACTION_REFUSALS).toContain("already_member");
});

// The account's own join requests (#95).

const OWN_JOIN_REQUEST_ID = "0192f0a0-7b3c-7d4e-8f50-0000000000f2";
const DECIDED_AT = "2026-11-06T10:00:00.000Z";

function ownRequest(overrides: Record<string, unknown> = {}) {
  return {
    joinRequestId: OWN_JOIN_REQUEST_ID,
    workspaceId: WORKSPACE_ID,
    requestedName: "Linus Requester",
    createdAt: VERIFIED_AT,
    expiresAt: VERIFIED_AT,
    decision: null,
    decidedAt: null,
    ...overrides,
  };
}

function ownJoinRequestsView(overrides: Record<string, unknown> = {}) {
  return {
    status: "ready",
    revision: 2,
    requests: [
      ownRequest(),
      ownRequest({ decision: "denied", decidedAt: DECIDED_AT }),
    ],
    ...overrides,
  };
}

test("an own join requests view with every status, problem, and decision is accepted and frozen, with a problem only while unavailable", () => {
  for (const status of OWN_JOIN_REQUEST_STATUSES) {
    if (status === "unavailable") {
      for (const problem of WORKSPACE_PROBLEMS) {
        const value = ownJoinRequestsView({ status, problem });
        expect(OwnJoinRequestsViewSchema.parse(value)).toEqual(value);
      }
      expect(
        OwnJoinRequestsViewSchema.safeParse(ownJoinRequestsView({ status }))
          .success,
      ).toBe(false);
    } else {
      const value = ownJoinRequestsView({ status });
      expect(OwnJoinRequestsViewSchema.parse(value), status).toEqual(value);
    }
  }
  for (const decision of OWN_JOIN_REQUEST_OUTCOMES) {
    const value = ownJoinRequestsView({
      requests: [ownRequest({ decision, decidedAt: DECIDED_AT })],
    });
    expect(OwnJoinRequestsViewSchema.parse(value), decision).toEqual(value);
  }
  expect(OWN_JOIN_REQUEST_OUTCOMES).toEqual([
    "approved",
    "denied",
    "withdrawn",
    "expired",
  ]);
  const parsed = OwnJoinRequestsViewSchema.parse(ownJoinRequestsView());
  expect(Object.isFrozen(parsed.requests)).toBe(true);
});

test("an own join requests view drops unknown keys at every level, so no user ID or workspace name crosses", () => {
  const parsed = OwnJoinRequestsViewSchema.parse(
    ownJoinRequestsView({
      userId: PERSON_USER_ID,
      requests: [
        ownRequest({
          userId: PERSON_USER_ID,
          requesterUserId: PERSON_USER_ID,
          workspaceName: "Hidden workspace",
        }),
        ownRequest({ decision: "denied", decidedAt: DECIDED_AT }),
      ],
    }),
  );
  expect(parsed).toEqual(ownJoinRequestsView());
  const text = JSON.stringify(parsed);
  expect(text).not.toContain(PERSON_USER_ID);
  expect(text).not.toContain("Hidden workspace");
});

test("an own join requests view over the limits or with wrong values is refused", () => {
  const item = ownRequest();
  for (const value of [
    ownJoinRequestsView({ status: "no_workspace" }),
    ownJoinRequestsView({ status: "not_allowed" }),
    ownJoinRequestsView({ revision: -1 }),
    ownJoinRequestsView({ requests: null }),
    ownJoinRequestsView({
      requests: Array.from(
        { length: OWN_JOIN_REQUEST_LIMITS.requests + 1 },
        () => item,
      ),
    }),
    ownJoinRequestsView({ requests: [{ ...item, joinRequestId: "x" }] }),
    ownJoinRequestsView({
      requests: [{ ...item, workspaceId: WORKSPACE_ID.toUpperCase() }],
    }),
    ownJoinRequestsView({ requests: [{ ...item, workspaceId: null }] }),
    ownJoinRequestsView({ requests: [{ ...item, requestedName: "" }] }),
    ownJoinRequestsView({
      requests: [
        {
          ...item,
          requestedName: "a".repeat(OWN_JOIN_REQUEST_LIMITS.displayName + 1),
        },
      ],
    }),
    ownJoinRequestsView({ requests: [{ ...item, expiresAt: null }] }),
    ownJoinRequestsView({ requests: [{ ...item, createdAt: "yesterday" }] }),
    // A block shows as denied.
    ownJoinRequestsView({
      requests: [{ ...item, decision: "blocked", decidedAt: DECIDED_AT }],
    }),
    // A decision has a time, and only a decision.
    ownJoinRequestsView({ requests: [{ ...item, decision: "denied" }] }),
    ownJoinRequestsView({ requests: [{ ...item, decidedAt: DECIDED_AT }] }),
    ownJoinRequestsView({ requests: [{ ...item, decision: undefined }] }),
    ownJoinRequestsView({ status: "unavailable", problem: "secret" }),
  ]) {
    expect(OwnJoinRequestsViewSchema.safeParse(value).success).toBe(false);
  }
  expect(
    OwnJoinRequestsViewSchema.safeParse(
      ownJoinRequestsView({
        requests: Array.from(
          { length: OWN_JOIN_REQUEST_LIMITS.requests },
          () => item,
        ),
      }),
    ).success,
  ).toBe(true);
  // The name's limit counts characters (code points).
  expect(
    OwnJoinRequestsViewSchema.safeParse(
      ownJoinRequestsView({
        requests: [
          {
            ...item,
            requestedName: "\u{1F600}".repeat(
              OWN_JOIN_REQUEST_LIMITS.displayName,
            ),
          },
        ],
      }),
    ).success,
  ).toBe(true);
});

test("the own join requests' get, subscribe, and load take no argument, and load answers loading or a fixed refusal", () => {
  for (const channel of [
    INVOKE_CHANNELS.getOwnJoinRequestState,
    INVOKE_CHANNELS.subscribeOwnJoinRequestState,
    INVOKE_CHANNELS.loadOwnJoinRequests,
  ]) {
    expect(INVOKE_CONTRACT[channel].args.parse([])).toEqual([]);
    expect(
      INVOKE_CONTRACT[channel].args.safeParse([WORKSPACE_ID]).success,
    ).toBe(false);
  }
  expect(INVOKE_CONTRACT[INVOKE_CHANNELS.getOwnJoinRequestState].result).toBe(
    OwnJoinRequestsViewSchema,
  );
  expect(
    INVOKE_CONTRACT[INVOKE_CHANNELS.subscribeOwnJoinRequestState].result,
  ).toBe(OwnJoinRequestsViewSchema);
  expect(INVOKE_CONTRACT[INVOKE_CHANNELS.loadOwnJoinRequests].result).toBe(
    OwnJoinRequestLoadResultSchema,
  );
  expect(EVENT_CONTRACT[EVENT_CHANNELS.ownJoinRequestStateChanged]).toBe(
    OwnJoinRequestsViewSchema,
  );
  expect(OwnJoinRequestLoadResultSchema.parse({ outcome: "loading" })).toEqual({
    outcome: "loading",
  });
  for (const reason of OWN_JOIN_REQUEST_LOAD_REFUSALS) {
    expect(
      OwnJoinRequestLoadResultSchema.parse({ outcome: "refused", reason }),
    ).toEqual({ outcome: "refused", reason });
  }
  for (const value of [
    { outcome: "loaded" },
    { outcome: "refused", reason: "no_workspace" },
    { outcome: "refused", reason: "busy" },
    null,
  ]) {
    expect(OwnJoinRequestLoadResultSchema.safeParse(value).success).toBe(false);
  }
});

test("create takes a workspace ID and a display name of 1 to 64 characters or null; withdraw takes a request ID", () => {
  const create = INVOKE_CONTRACT[INVOKE_CHANNELS.createJoinRequest].args;
  for (const name of [
    null,
    "Linus",
    "\u{1F600}".repeat(PEOPLE_LIMITS.displayName),
  ]) {
    const valid = [WORKSPACE_ID, name];
    expect(create.parse(valid)).toEqual(valid);
  }
  for (const value of [
    [WORKSPACE_ID],
    [WORKSPACE_ID, undefined],
    [WORKSPACE_ID, ""],
    [WORKSPACE_ID, "a".repeat(PEOPLE_LIMITS.displayName + 1)],
    [WORKSPACE_ID, "\u{1F600}".repeat(PEOPLE_LIMITS.displayName + 1)],
    [WORKSPACE_ID, 1],
    [WORKSPACE_ID, ["Linus"]],
    [WORKSPACE_ID, null, null],
    [null, "Linus"],
    [],
  ]) {
    expect(create.safeParse(value).success, JSON.stringify(value)).toBe(false);
  }
  for (const value of NOT_PROTOCOL_IDS) {
    expect(create.safeParse([value, null]).success).toBe(false);
  }
  const withdraw = INVOKE_CONTRACT[INVOKE_CHANNELS.withdrawJoinRequest].args;
  expect(withdraw.parse([OWN_JOIN_REQUEST_ID])).toEqual([OWN_JOIN_REQUEST_ID]);
  for (const value of NOT_PROTOCOL_IDS) {
    expect(withdraw.safeParse([value]).success).toBe(false);
  }
  expect(withdraw.safeParse([OWN_JOIN_REQUEST_ID, WORKSPACE_ID]).success).toBe(
    false,
  );
  expect(withdraw.safeParse([]).success).toBe(false);
});

test("an own join request action answers ok, a create with its pending request only, refused with a known reason and a wait only for a wait, or unknown", () => {
  const waits = new Set(["too_soon", "rate_limited"]);
  const created = {
    outcome: "ok",
    joinRequestId: OWN_JOIN_REQUEST_ID,
    workspaceId: WORKSPACE_ID,
    requestedName: "Linus Requester",
    createdAt: VERIFIED_AT,
    expiresAt: VERIFIED_AT,
  };
  const cases = [
    [INVOKE_CHANNELS.createJoinRequest, CreateJoinRequestResultSchema, created],
    [
      INVOKE_CHANNELS.withdrawJoinRequest,
      WithdrawJoinRequestResultSchema,
      { outcome: "ok" },
    ],
  ] as const;
  for (const [channel, schema, ok] of cases) {
    expect(INVOKE_CONTRACT[channel].result, channel).toBe(schema);
    expect(schema.parse(ok)).toEqual(ok);
    expect(schema.parse({ outcome: "unknown" })).toEqual({
      outcome: "unknown",
    });
    for (const reason of OWN_JOIN_REQUEST_ACTION_REFUSALS) {
      const retryAfterMs = waits.has(reason) ? 1_500 : null;
      const value = { outcome: "refused", reason, retryAfterMs };
      expect(schema.parse(value), reason).toEqual(value);
      expect(
        schema.safeParse({
          ...value,
          retryAfterMs: retryAfterMs === null ? 1_500 : null,
        }).success,
        reason,
      ).toBe(false);
    }
    for (const value of [
      null,
      {},
      { outcome: "refused", reason: "busy", retryAfterMs: null },
      { outcome: "refused", reason: "forbidden", retryAfterMs: null },
      { outcome: "refused", reason: "not_selected", retryAfterMs: null },
      { outcome: "refused", reason: "too_soon", retryAfterMs: 0 },
      { outcome: "failed" },
    ]) {
      expect(schema.safeParse(value).success, channel).toBe(false);
    }
    // Unknown keys are dropped, so no user ID or other value crosses.
    expect(
      schema.parse({
        ...ok,
        userId: PERSON_USER_ID,
        requesterDeviceId: PERSON_ID,
        workspaceName: "Hidden workspace",
      }),
    ).toEqual(ok);
  }
  for (const wrong of [
    { joinRequestId: "x" },
    { workspaceId: null },
    { requestedName: "" },
    { requestedName: "a".repeat(OWN_JOIN_REQUEST_LIMITS.displayName + 1) },
    { expiresAt: undefined },
  ]) {
    expect(
      CreateJoinRequestResultSchema.safeParse({ ...created, ...wrong }).success,
      JSON.stringify(wrong),
    ).toBe(false);
  }
  for (const reason of [
    "invalid",
    "not_signed_in",
    "already_member",
    "workspace_not_found",
    "join_requests_closed",
    "rate_limited",
    "not_found",
    "conflict",
    "failed",
  ]) {
    expect(OWN_JOIN_REQUEST_ACTION_REFUSALS).toContain(reason);
  }
  // A create without a name while signed out is `not_signed_in`, and
  // `device_too_new` is `failed` (the decisions of 2026-11-12).
  expect(OWN_JOIN_REQUEST_ACTION_REFUSALS).not.toContain("name_required");
  expect(OWN_JOIN_REQUEST_ACTION_REFUSALS).not.toContain("device_too_new");
  for (const reason of ["name_required", "device_too_new"]) {
    expect(
      CreateJoinRequestResultSchema.safeParse({
        outcome: "refused",
        reason,
        retryAfterMs: null,
      }).success,
      reason,
    ).toBe(false);
  }
});

// The recent claims of the owner and the admins (#95, D8).

const CLAIM_MEMBER_ID = "0192f0a0-7b3c-7d4e-8f50-0000000000d1";
const CLAIMED_AT = "2026-11-05T11:00:00.000Z";

function claimItem(overrides: Record<string, unknown> = {}) {
  return {
    memberId: CLAIM_MEMBER_ID,
    login: "linus",
    verifiedAt: VERIFIED_AT,
    accountCreatedAt: VERIFIED_AT,
    via: "invitation",
    claimedAt: CLAIMED_AT,
    unseen: true,
    ...overrides,
  };
}

function claimsView(overrides: Record<string, unknown> = {}) {
  return {
    status: "ready",
    revision: 2,
    workspaceId: WORKSPACE_ID,
    claims: [claimItem(), claimItem({ via: "join_request", unseen: false })],
    ...overrides,
  };
}

test("a claims view with every status and problem is accepted and frozen, with a problem only while unavailable, and a claim of an erased account", () => {
  for (const status of CLAIM_STATUSES) {
    if (status === "unavailable") {
      for (const problem of WORKSPACE_PROBLEMS) {
        const value = claimsView({ status, problem });
        expect(ClaimsViewSchema.parse(value)).toEqual(value);
      }
      expect(ClaimsViewSchema.safeParse(claimsView({ status })).success).toBe(
        false,
      );
    } else {
      const value = claimsView({ status });
      expect(ClaimsViewSchema.parse(value), status).toEqual(value);
    }
  }
  expect([...CLAIM_STATUSES]).toEqual([...JOIN_REQUEST_STATUSES]);
  const erased = claimsView({
    claims: [
      claimItem({ login: null, verifiedAt: null, accountCreatedAt: null }),
    ],
  });
  expect(ClaimsViewSchema.parse(erased)).toEqual(erased);
  for (const via of CLAIM_VIAS_VIEW) {
    const value = claimsView({ claims: [claimItem({ via })] });
    expect(ClaimsViewSchema.parse(value)).toEqual(value);
  }
  const parsed = ClaimsViewSchema.parse(claimsView());
  expect(Object.isFrozen(parsed.claims)).toBe(true);
});

test("a claims view drops unknown keys at every level, so no user ID crosses", () => {
  const parsed = ClaimsViewSchema.parse(
    claimsView({
      userId: PERSON_USER_ID,
      claims: [
        claimItem({
          userId: PERSON_USER_ID,
          claimer: { userId: PERSON_USER_ID },
          workspaceId: WORKSPACE_ID,
          seenAt: CLAIMED_AT,
        }),
        claimItem({ via: "join_request", unseen: false }),
      ],
    }),
  );
  expect(parsed).toEqual(claimsView());
  expect(JSON.stringify(parsed)).not.toContain(PERSON_USER_ID);
});

test("a claims view over the limit or with wrong values is refused", () => {
  const item = claimItem();
  for (const value of [
    claimsView({ status: "busy" }),
    claimsView({ revision: -1 }),
    claimsView({ workspaceId: "workspace" }),
    claimsView({ claims: null }),
    claimsView({
      claims: Array.from({ length: CLAIM_LIMITS.claims + 1 }, () => item),
    }),
    claimsView({ claims: [{ ...item, memberId: "x" }] }),
    claimsView({ claims: [{ ...item, memberId: PERSON_ID.toUpperCase() }] }),
    claimsView({ claims: [{ ...item, login: "not a login" }] }),
    claimsView({ claims: [{ ...item, via: "accepted" }] }),
    claimsView({ claims: [{ ...item, via: null }] }),
    claimsView({ claims: [{ ...item, unseen: "yes" }] }),
    claimsView({ claims: [{ ...item, unseen: undefined }] }),
    claimsView({ claims: [{ ...item, claimedAt: null }] }),
    claimsView({ claims: [{ ...item, claimedAt: "2026-11-05T11:00:00Z" }] }),
    // The login and its times come together.
    claimsView({ claims: [{ ...item, login: null }] }),
    claimsView({ claims: [{ ...item, accountCreatedAt: null }] }),
    claimsView({ claims: [{ ...item, verifiedAt: null }] }),
    claimsView({
      claims: [{ ...item, login: null, accountCreatedAt: null }],
    }),
    claimsView({ claims: [{ ...item, login: null, verifiedAt: null }] }),
    claimsView({ status: "unavailable", problem: "secret" }),
  ]) {
    expect(ClaimsViewSchema.safeParse(value).success).toBe(false);
  }
  expect(
    ClaimsViewSchema.safeParse(
      claimsView({
        claims: Array.from({ length: CLAIM_LIMITS.claims }, () => item),
      }),
    ).success,
  ).toBe(true);
});

test("the claims' get, subscribe, and load take no argument, and load answers loading or a fixed refusal", () => {
  for (const channel of [
    INVOKE_CHANNELS.getClaimState,
    INVOKE_CHANNELS.subscribeClaimState,
    INVOKE_CHANNELS.loadClaims,
  ]) {
    expect(INVOKE_CONTRACT[channel].args.parse([])).toEqual([]);
    expect(
      INVOKE_CONTRACT[channel].args.safeParse([WORKSPACE_ID]).success,
    ).toBe(false);
  }
  expect(INVOKE_CONTRACT[INVOKE_CHANNELS.getClaimState].result).toBe(
    ClaimsViewSchema,
  );
  expect(INVOKE_CONTRACT[INVOKE_CHANNELS.subscribeClaimState].result).toBe(
    ClaimsViewSchema,
  );
  expect(INVOKE_CONTRACT[INVOKE_CHANNELS.loadClaims].result).toBe(
    ClaimLoadResultSchema,
  );
  expect(EVENT_CONTRACT[EVENT_CHANNELS.claimStateChanged]).toBe(
    ClaimsViewSchema,
  );
  expect(ClaimLoadResultSchema.parse({ outcome: "loading" })).toEqual({
    outcome: "loading",
  });
  for (const reason of CLAIM_LOAD_REFUSALS) {
    expect(ClaimLoadResultSchema.parse({ outcome: "refused", reason })).toEqual(
      { outcome: "refused", reason },
    );
  }
  for (const value of [
    { outcome: "loaded" },
    { outcome: "refused", reason: "busy" },
    null,
  ]) {
    expect(ClaimLoadResultSchema.safeParse(value).success).toBe(false);
  }
});

test("the report of seen claims takes a workspace ID and 1 to 1,000 member IDs, and answers ok or a fixed refusal", () => {
  const { args, result } = INVOKE_CONTRACT[INVOKE_CHANNELS.markClaimsSeen];
  expect(result).toBe(ClaimMarkSeenResultSchema);
  const shown = [CLAIM_MEMBER_ID, PERSON_ID];
  expect(args.parse([WORKSPACE_ID, shown])).toEqual([WORKSPACE_ID, shown]);
  const full = Array.from({ length: CLAIM_LIMITS.claims }, () => PERSON_ID);
  expect(args.safeParse([WORKSPACE_ID, full]).success).toBe(true);
  for (const value of NOT_PROTOCOL_IDS) {
    expect(args.safeParse([value, shown]).success).toBe(false);
    expect(args.safeParse([WORKSPACE_ID, [value]]).success).toBe(false);
    expect(args.safeParse([WORKSPACE_ID, [PERSON_ID, value]]).success).toBe(
      false,
    );
  }
  for (const memberIds of [
    [],
    [...full, PERSON_ID],
    PERSON_ID,
    null,
    { 0: PERSON_ID, length: 1 },
    [CLAIMED_AT],
  ]) {
    expect(
      args.safeParse([WORKSPACE_ID, memberIds]).success,
      JSON.stringify(memberIds).slice(0, 80),
    ).toBe(false);
  }
  for (const value of [
    [],
    [WORKSPACE_ID],
    [shown, WORKSPACE_ID],
    [WORKSPACE_ID, shown, shown],
  ]) {
    expect(args.safeParse(value).success, JSON.stringify(value)).toBe(false);
  }

  expect(ClaimMarkSeenResultSchema.parse({ outcome: "ok" })).toEqual({
    outcome: "ok",
  });
  for (const reason of CLAIM_MARK_SEEN_REFUSALS) {
    expect(
      ClaimMarkSeenResultSchema.parse({ outcome: "refused", reason }),
    ).toEqual({ outcome: "refused", reason });
  }
  for (const value of [
    null,
    {},
    { outcome: "refused", reason: "busy" },
    { outcome: "unknown" },
  ]) {
    expect(ClaimMarkSeenResultSchema.safeParse(value).success).toBe(false);
  }
  // Unknown keys are dropped, so no mark or other value crosses.
  expect(
    ClaimMarkSeenResultSchema.parse({ outcome: "ok", seenAt: CLAIMED_AT }),
  ).toEqual({ outcome: "ok" });
});

// The notices of ownership transfers (#546).

const TRANSFER_NOTICE = {
  id: 1,
  side: "former_owner",
  workspaceName: "Beta",
  transferredAt: "2026-11-09T09:00:00.000Z",
  ownerName: "Grace",
};

test("the ownership notices' get and subscribe take no argument and answer the notices, which the event carries too", () => {
  for (const channel of [
    INVOKE_CHANNELS.getOwnershipNotices,
    INVOKE_CHANNELS.subscribeOwnershipNotices,
  ]) {
    expect(INVOKE_CONTRACT[channel].args.parse([])).toEqual([]);
    expect(INVOKE_CONTRACT[channel].args.safeParse([[1]]).success).toBe(false);
    expect(INVOKE_CONTRACT[channel].result).toBe(OwnershipNoticesViewSchema);
  }
  expect(EVENT_CONTRACT[EVENT_CHANNELS.ownershipNoticesChanged]).toBe(
    OwnershipNoticesViewSchema,
  );
});

test("an ownership notice holds names and never an ID of the protocol, and only the former owner's names the new owner", () => {
  const gained = {
    id: 2,
    side: "new_owner",
    workspaceName: "Alpha",
    transferredAt: TRANSFER_NOTICE.transferredAt,
  };
  const parsed = OwnershipNoticesViewSchema.parse({
    revision: 3,
    notices: [
      { ...TRANSFER_NOTICE, workspaceId: WORKSPACE_ID, userId: PERSON_USER_ID },
      { ...gained, ownerName: "Ada", ownerMemberId: PERSON_ID },
      { ...TRANSFER_NOTICE, ownerName: null },
    ],
  });
  expect(parsed).toEqual({
    revision: 3,
    notices: [TRANSFER_NOTICE, gained, { ...TRANSFER_NOTICE, ownerName: null }],
  });
  expect(Object.isFrozen(parsed.notices)).toBe(true);
});

test("ownership notices beyond a limit or with wrong values are refused", () => {
  const { notices, workspaceName, ownerName } = OWNERSHIP_NOTICE_LIMITS;
  const accepts = (value: unknown) =>
    OwnershipNoticesViewSchema.safeParse({ revision: 1, notices: value })
      .success;
  const full = Array.from({ length: notices }, () => TRANSFER_NOTICE);
  expect(accepts(full)).toBe(true);
  expect(accepts([...full, TRANSFER_NOTICE])).toBe(false);
  for (const change of [
    { id: 0 },
    { id: "1" },
    { side: "other" },
    { workspaceName: "" },
    { workspaceName: "x".repeat(workspaceName + 1) },
    { ownerName: "" },
    { ownerName: "x".repeat(ownerName + 1) },
    { ownerName: undefined },
    { transferredAt: "yesterday" },
  ]) {
    expect(
      accepts([{ ...TRANSFER_NOTICE, ...change }]),
      JSON.stringify(change).slice(0, 80),
    ).toBe(false);
  }
});

test("the dismissal of ownership notices takes one list of the shown notices' numbers and answers a boolean", () => {
  const { args, result } =
    INVOKE_CONTRACT[INVOKE_CHANNELS.dismissOwnershipNotices];
  const most = Array.from(
    { length: OWNERSHIP_NOTICE_LIMITS.notices },
    (_, index) => index + 1,
  );
  expect(args.parse([most])).toEqual([most]);
  for (const value of [
    [],
    [[]],
    [[...most, 11]],
    [[0]],
    [[1.5]],
    [["1"]],
    [WORKSPACE_ID],
    [[1], [2]],
  ]) {
    expect(args.safeParse(value).success, JSON.stringify(value)).toBe(false);
  }
  expect(result.parse(true)).toBe(true);
  expect(result.safeParse("true").success).toBe(false);
});

// The notice of a new version (#713).

test("the new version's subscription answers the state, which the event carries too, and its actions answer a boolean", () => {
  expect(INVOKE_CONTRACT[INVOKE_CHANNELS.subscribeNewVersion].result).toBe(
    NewVersionViewSchema,
  );
  expect(EVENT_CONTRACT[EVENT_CHANNELS.newVersionChanged]).toBe(
    NewVersionViewSchema,
  );
  for (const channel of [
    INVOKE_CHANNELS.openNewVersionPage,
    INVOKE_CHANNELS.dismissNewVersion,
  ]) {
    expect(INVOKE_CONTRACT[channel].args.safeParse(["1.2.0"]).success).toBe(
      false,
    );
    expect(INVOKE_CONTRACT[channel].result.parse(true)).toBe(true);
    expect(INVOKE_CONTRACT[channel].result.safeParse("true").success).toBe(
      false,
    );
  }
});

test("the notice of a new version holds the two version numbers only, or is null", () => {
  const notice = { availableVersion: "1.2.0", installedVersion: "0.0.0" };
  expect(
    NewVersionViewSchema.parse({
      revision: 1,
      notice: { ...notice, url: "https://example.invalid/" },
    }),
  ).toEqual({ revision: 1, notice });
  expect(NewVersionViewSchema.parse({ revision: 0, notice: null })).toEqual({
    revision: 0,
    notice: null,
  });
  for (const change of [
    { availableVersion: "v1.2.0" },
    { availableVersion: "1.2" },
    { availableVersion: "<b>1</b>" },
    { installedVersion: "1.2.0-beta.1" },
    { installedVersion: undefined },
  ]) {
    expect(
      NewVersionViewSchema.safeParse({
        revision: 1,
        notice: { ...notice, ...change },
      }).success,
      JSON.stringify(change),
    ).toBe(false);
  }
});

// The claim marks of the other workspaces (#271).

test("the claim marks' get and subscribe take no argument and answer the marks, which the event carries too", () => {
  for (const channel of [
    INVOKE_CHANNELS.getClaimMarks,
    INVOKE_CHANNELS.subscribeClaimMarks,
  ]) {
    expect(INVOKE_CONTRACT[channel].args.parse([])).toEqual([]);
    for (const args of [[WORKSPACE_ID], [[WORKSPACE_ID]], [undefined]]) {
      expect(INVOKE_CONTRACT[channel].args.safeParse(args).success).toBe(false);
    }
    expect(INVOKE_CONTRACT[channel].result).toBe(ClaimMarksViewSchema);
  }
  expect(EVENT_CONTRACT[EVENT_CHANNELS.claimMarksChanged]).toBe(
    ClaimMarksViewSchema,
  );
});

test("a claim marks view holds a revision and workspace IDs only, frozen, and drops every other key, so no claim or user ID crosses", () => {
  const value = { revision: 3, workspaceIds: [WORKSPACE_ID, PERSON_ID] };
  expect(ClaimMarksViewSchema.parse(value)).toEqual(value);
  expect(ClaimMarksViewSchema.parse({ revision: 0, workspaceIds: [] })).toEqual(
    { revision: 0, workspaceIds: [] },
  );
  expect(Object.isFrozen(ClaimMarksViewSchema.parse(value).workspaceIds)).toBe(
    true,
  );
  const parsed = ClaimMarksViewSchema.parse({
    ...value,
    userId: PERSON_USER_ID,
    claims: [{ memberId: CLAIM_MEMBER_ID, login: "linus", unseen: true }],
    unseen: { [WORKSPACE_ID]: [CLAIM_MEMBER_ID] },
  });
  expect(parsed).toEqual(value);
  for (const hidden of [PERSON_USER_ID, CLAIM_MEMBER_ID, "linus"]) {
    expect(JSON.stringify(parsed)).not.toContain(hidden);
  }
});

test("a claim marks view over the limit of the workspace list or with wrong values is refused", () => {
  const full = Array.from(
    { length: WORKSPACE_LIMITS.workspaces },
    () => WORKSPACE_ID,
  );
  expect(
    ClaimMarksViewSchema.safeParse({ revision: 1, workspaceIds: full }).success,
  ).toBe(true);
  for (const value of NOT_PROTOCOL_IDS) {
    expect(
      ClaimMarksViewSchema.safeParse({ revision: 1, workspaceIds: [value] })
        .success,
    ).toBe(false);
  }
  for (const value of [
    { revision: 1, workspaceIds: [...full, WORKSPACE_ID] },
    { revision: -1, workspaceIds: [] },
    { revision: 1.5, workspaceIds: [] },
    { revision: 1 },
    { workspaceIds: [] },
    { revision: 1, workspaceIds: WORKSPACE_ID },
    { revision: 1, workspaceIds: { [WORKSPACE_ID]: true } },
    { revision: 1, workspaceIds: [{ id: WORKSPACE_ID, unseen: true }] },
    null,
  ]) {
    expect(
      ClaimMarksViewSchema.safeParse(value).success,
      JSON.stringify(value)?.slice(0, 80),
    ).toBe(false);
  }
});

/** One decision of the view, open and answerable here. */
function decisionView(overrides: Record<string, unknown> = {}) {
  return {
    id: "0192f0a0-7b3c-7d4e-8f50-000000004001",
    state: "open",
    question: "Which branch?\nSay its name.",
    choices: ["main", "develop"],
    createdAt: "2026-12-24T10:00:00.000Z",
    expiresAt: "2026-12-25T10:00:00.000Z",
    closedAt: null,
    agentName: "Builder",
    agentLabel: "Builder (2)",
    agentOwnedByMe: true,
    answererName: "Ada Lovelace",
    answerableHere: true,
    repositoryName: "website",
    message: { authorName: "Ada Lovelace", text: "Build it.", cut: false },
    answer: null,
    ...overrides,
  };
}

function decisionsView(overrides: Record<string, unknown> = {}) {
  return {
    status: "ready",
    revision: 4,
    workspaceId: "0192f0a0-7b3c-7d4e-8f50-0000000000a1",
    projectId: "0192f0a0-7b3c-7d4e-8f50-0000000000e1",
    openDecisions: [decisionView()],
    moreOpenDecisions: 0,
    closedDecisions: [
      decisionView({
        id: "0192f0a0-7b3c-7d4e-8f50-000000004002",
        state: "answered",
        closedAt: "2026-12-24T11:00:00.000Z",
        answerableHere: false,
        repositoryName: null,
        message: null,
        answer: {
          authorName: "Ada Lovelace",
          text: "main",
          answeredAt: "2026-12-24T11:00:00.000Z",
        },
      }),
    ],
    moreClosedDecisions: 0,
    waitingForMe: 1,
    ...overrides,
  };
}

test("a decision view is accepted in every status and state, with a problem only while unavailable", () => {
  for (const status of ["no_project", "loading", "ready"]) {
    expect(DecisionsViewSchema.parse(decisionsView({ status }))).toEqual(
      decisionsView({ status }),
    );
  }
  for (const problem of DECISION_PROBLEMS) {
    const value = decisionsView({ status: "unavailable", problem });
    expect(DecisionsViewSchema.parse(value)).toEqual(value);
  }
  for (const state of DECISION_STATE_VIEWS) {
    const value = decisionsView({ openDecisions: [decisionView({ state })] });
    expect(DecisionsViewSchema.parse(value)).toEqual(value);
  }
  expect(DECISION_STATUSES).toEqual([
    "no_project",
    "loading",
    "ready",
    "unavailable",
  ]);
  expect(
    DecisionsViewSchema.safeParse(decisionsView({ status: "unavailable" }))
      .success,
  ).toBe(false);
  expect(EVENT_CONTRACT[EVENT_CHANNELS.decisionStateChanged]).toBe(
    DecisionsViewSchema,
  );
});

test("a decision view drops every key that names a run, an agent, a person, or a device", () => {
  const parsed = DecisionsViewSchema.parse(
    decisionsView({
      deviceId: "secret",
      openDecisions: [
        decisionView({
          runId: "secret",
          agentId: "secret",
          answererMemberId: "secret",
          hostDeviceId: "secret",
        }),
      ],
    }),
  );
  expect(JSON.stringify(parsed)).not.toContain("secret");
});

test("a decision view holds its texts, names, and lists up to their limits, and nothing over them", () => {
  const astral = "\u{1f600}";
  const person = astral.repeat(DECISION_LIMITS.personName);
  const full = decisionView({
    question: astral.repeat(DECISION_LIMITS.question),
    choices: Array.from({ length: DECISION_LIMITS.choices }, () =>
      astral.repeat(DECISION_LIMITS.choice),
    ),
    agentName: astral.repeat(DECISION_LIMITS.agentName),
    agentLabel: astral.repeat(DECISION_LIMITS.agentLabel),
    answererName: person,
    repositoryName: astral.repeat(DECISION_LIMITS.repositoryName),
    message: {
      authorName: person,
      text: astral.repeat(DECISION_LIMITS.messageText),
      cut: true,
    },
    answer: {
      authorName: person,
      text: astral.repeat(DECISION_LIMITS.answer),
      answeredAt: "2026-12-24T11:00:00.000Z",
    },
  });
  expect(
    DecisionsViewSchema.safeParse(decisionsView({ openDecisions: [full] }))
      .success,
  ).toBe(true);

  const over = (limit: number) => "x".repeat(limit + 1);
  for (const change of [
    { question: "" },
    { question: over(DECISION_LIMITS.question) },
    { choices: [""] },
    { choices: [over(DECISION_LIMITS.choice)] },
    { choices: ["a", "b", "c", "d", "e"] },
    { agentName: over(DECISION_LIMITS.agentName) },
    { agentLabel: over(DECISION_LIMITS.agentLabel) },
    { agentLabel: undefined },
    { answererName: over(DECISION_LIMITS.personName) },
    { repositoryName: over(DECISION_LIMITS.repositoryName) },
    { repositoryName: undefined },
    {
      message: {
        authorName: "Ada",
        text: over(DECISION_LIMITS.messageText),
        cut: true,
      },
    },
    {
      answer: {
        authorName: "Ada",
        text: over(DECISION_LIMITS.answer),
        answeredAt: "2026-12-24T11:00:00.000Z",
      },
    },
    { state: "withdrawn" },
    { closedAt: "yesterday" },
    { answerableHere: "yes" },
  ]) {
    expect(
      DecisionsViewSchema.safeParse(
        decisionsView({ openDecisions: [decisionView(change)] }),
      ).success,
      JSON.stringify(Object.keys(change)),
    ).toBe(false);
  }
  const many = (count: number) =>
    Array.from({ length: count }, () => decisionView());
  expect(
    DecisionsViewSchema.safeParse(
      decisionsView({
        openDecisions: many(DECISION_LIMITS.open),
        closedDecisions: many(DECISION_LIMITS.closed),
      }),
    ).success,
  ).toBe(true);
  for (const change of [
    { openDecisions: many(DECISION_LIMITS.open + 1) },
    { closedDecisions: many(DECISION_LIMITS.closed + 1) },
    { waitingForMe: -1 },
    { moreOpenDecisions: 0.5 },
    { moreClosedDecisions: undefined },
  ]) {
    expect(DecisionsViewSchema.safeParse(decisionsView(change)).success).toBe(
      false,
    );
  }
});

test("an answer of a decision takes exactly the project ID, the decision ID, and a bounded text", () => {
  const { args } = INVOKE_CONTRACT[INVOKE_CHANNELS.answerDecision];
  const project = "0192f0a0-7b3c-7d4e-8f50-0000000000e1";
  const decision = "0192f0a0-7b3c-7d4e-8f50-000000004001";
  for (const text of ["Yes", "", "x".repeat(DECISION_LIMITS.answerText)]) {
    expect(args.parse([project, decision, text])).toEqual([
      project,
      decision,
      text,
    ]);
  }
  for (const value of [
    [],
    [project],
    [project, decision],
    [project, decision, null],
    [project, decision, "x".repeat(DECISION_LIMITS.answerText + 1)],
    [project, decision, "Yes", "extra"],
    [project.toUpperCase(), decision, "Yes"],
    [project, "1", "Yes"],
    [{ projectId: project, decisionId: decision, text: "Yes" }],
  ]) {
    expect(args.safeParse(value).success).toBe(false);
  }
  const refused = args.safeParse([project, "secret", "secret"]);
  expect(JSON.stringify(refused.error?.issues)).not.toContain("secret");
});

test("the result of an answer is ok, unknown, or a fixed refusal with a retry time for a wait only", () => {
  expect(AnswerDecisionResultSchema.parse({ outcome: "ok", id: "x" })).toEqual({
    outcome: "ok",
  });
  expect(AnswerDecisionResultSchema.parse({ outcome: "unknown" })).toEqual({
    outcome: "unknown",
  });
  for (const reason of ANSWER_DECISION_REFUSALS) {
    const wait = reason === "too_soon" || reason === "rate_limited";
    const value = {
      outcome: "refused",
      reason,
      retryAfterMs: wait ? 1_000 : null,
    };
    expect(AnswerDecisionResultSchema.parse(value)).toEqual(value);
    expect(
      AnswerDecisionResultSchema.safeParse({
        ...value,
        retryAfterMs: wait ? null : 1_000,
      }).success,
    ).toBe(false);
  }
  expect(
    AnswerDecisionResultSchema.safeParse({
      outcome: "refused",
      reason: "The run is finished.",
      retryAfterMs: null,
    }).success,
  ).toBe(false);
});
