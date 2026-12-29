import type {
  AcceptInvitationResult,
  AccountStatus,
  ApproveJoinRequestResult,
  AgentActivityView,
  AgentGrantsResult,
  AnswerDecisionResult,
  ChatLoadOlderResultView,
  ChatSendResultView,
  ChatView,
  CheckProviderConnectionResult,
  ClaimLoadResult,
  ClaimMarkSeenResult,
  ClaimMarksView,
  ClaimsView,
  ConnectionStatus,
  CopyWorkspaceIdResult,
  CreateAgentResult,
  CreateInvitationResult,
  CreateJoinRequestResult,
  CreateProjectResult,
  CreateWorkspaceResult,
  DecisionsView,
  DefinePersonResult,
  DeviceListLoadResult,
  DeviceListView,
  ForgetResult,
  GrantCapabilityResult,
  GrantRequestView,
  GrantsView,
  InvitationLoadResult,
  InvitationsView,
  JoinRequestActionResult,
  JoinRequestLoadResult,
  JoinRequestsView,
  LiftRegistrationLockResult,
  LinkRepositoryResult,
  MountResult,
  NewVersionView,
  OtherDeviceRevocation,
  OwnJoinRequestLoadResult,
  OwnJoinRequestsView,
  OwnershipNoticesView,
  PeopleView,
  PersonActionResult,
  PreviewInvitationResult,
  ProjectRepositoriesView,
  ProviderConnectionListView,
  ProviderConnectionsResult,
  ReconnectResult,
  RegisterProviderConnectionResult,
  RegisterRepositoryResult,
  RemoveDeviceResult,
  RemoveProviderConnectionResult,
  RemoveProviderKeyResult,
  SaveProviderKeyResult,
  SetProviderModelResult,
  RemoveRepositoryResult,
  RevokeGrantResult,
  RevokeInvitationResult,
  RevokeOtherDeviceResult,
  RepositoryList,
  RunRequestOutcome,
  RunRequestResult,
  RunRequestView,
  RunStopResult,
  RuntimeStatus,
  ShellActivityView,
  SignOutResult,
  StartSignInOptions,
  StartSignInResult,
  UnlinkRepositoryResult,
  UnlockResult,
  WorkspaceActionResult,
  WithdrawJoinRequestResult,
  WorkspaceSwitchOptions,
  WorkspaceView,
} from "./ipc-contract.ts";

/**
 * What the preload script exposes to the renderer as `window.desktop`.
 *
 * The renderer runs sandboxed, with context isolation and without Node.js. It
 * reaches the main process only through this object, whose functions call the
 * channels of the IPC contract (`ipc-contract.ts`). It holds no `ipcRenderer`
 * and no function that takes a channel name. The preload script freezes it.
 */
export interface DesktopBridge {
  /** The Electron version the application runs on, for example "45.0.0". */
  readonly electronVersion: string;
  /** The local runtime in the main process. */
  readonly runtime: RuntimeBridge;
  /** The repositories mounted on this device, read-only. */
  readonly repositories: RepositoryBridge;
  /**
   * The open project's registered repositories, and their links to the
   * folders mounted on this device.
   */
  readonly projectRepositories: ProjectRepositoriesBridge;
  /** The sign-in of this installation. */
  readonly account: AccountBridge;
  /** The status of the connection to the cloud API. */
  readonly connection: ConnectionBridge;
  /** The account's workspaces, the selected one's projects, and the open project. */
  readonly workspaces: WorkspaceBridge;
  /** The people of the selected workspace, read-only. */
  readonly people: PeopleBridge;
  /** The actions on the people of the selected workspace. */
  readonly peopleActions: PeopleActionsBridge;
  /** The live invitations of the selected workspace, read-only. */
  readonly invitations: InvitationsBridge;
  /** Creating and revoking invitations, and joining with a pasted code. */
  readonly invitationActions: InvitationActionsBridge;
  /** The join requests of the selected workspace, read-only. */
  readonly joinRequests: JoinRequestsBridge;
  /** Deciding on join requests, and pausing and resuming them. */
  readonly joinRequestActions: JoinRequestActionsBridge;
  /** The account's own join requests, read-only. */
  readonly ownJoinRequests: OwnJoinRequestsBridge;
  /** Asking to join a workspace by its ID, and withdrawing a request. */
  readonly ownJoinRequestActions: OwnJoinRequestActionsBridge;
  /** The recent claims of the selected workspace, and which are unseen. */
  readonly claims: ClaimsBridge;
  /** Which other workspaces hold a claim that the account has not seen. */
  readonly claimMarks: ClaimMarksBridge;
  /** The notices of ownership transfers, and dismissing them. */
  readonly ownershipNotices: OwnershipNoticesBridge;
  /** The notice of a new version, opening its page, and hiding it. */
  readonly newVersion: NewVersionBridge;
  /** The agent activity of the open project, and requesting a run. */
  readonly agents: AgentBridge;
  /** The commands of the shell tool that run now, and stopping one. */
  readonly shell: ShellBridge;
  /** The grants of the open project's agents, granting, and revoking. */
  readonly grants: GrantBridge;
  /** The chat of the open project. */
  readonly chat: ChatBridge;
  /** The decisions of the open project, and answering one. */
  readonly decisions: DecisionBridge;
  /** The account's devices, the registration lock, and new devices. */
  readonly devices: DeviceListBridge;
  /** This device's AI provider connections, never a credential. */
  readonly providerConnections: ProviderConnectionsBridge;
}

export interface RuntimeBridge {
  /** The current status of the local runtime. */
  readonly getStatus: () => Promise<RuntimeStatus>;
  /**
   * Calls `listener` with the current status and then after every change. A
   * status older than the last one delivered is dropped. `onError` is called
   * when the main process refuses the subscription. Returns a function that
   * ends the subscription.
   */
  readonly subscribeStatus: (
    listener: (status: RuntimeStatus) => void,
    onError?: () => void,
  ) => () => void;
}

export interface RepositoryBridge {
  /** The mounted repositories. */
  readonly list: () => Promise<RepositoryList>;
  /**
   * Calls `listener` with the mounted repositories and then after every
   * change, including a new status after a file change. A list older than
   * the last one delivered is dropped. `onError` is called when the main
   * process refuses the subscription. Returns a function that ends the
   * subscription.
   */
  readonly subscribe: (
    listener: (list: RepositoryList) => void,
    onError?: () => void,
  ) => () => void;
  /**
   * Opens the folder dialog of the main process and mounts the selected
   * repository. The renderer never passes a path.
   */
  readonly mount: () => Promise<MountResult>;
  /**
   * Unmounts a repository: it leaves the list and is no longer watched.
   * Nothing in the folder changes. Resolves to false when it was not mounted.
   */
  readonly unmount: (mountId: string) => Promise<boolean>;
}

/**
 * The open project's registered repositories (#286), which the main process
 * holds, and the account's links from them to the folders of mounted
 * repositories. The renderer names a folder by its mount ID only; no path
 * crosses, and none goes to the cloud. The links stay on this device.
 */
export interface ProjectRepositoriesBridge {
  /** The current state. */
  readonly getState: () => Promise<ProjectRepositoriesView>;
  /**
   * Calls `listener` with the current state and then after changes, at most
   * once every 50 ms with the latest one. A state older than the last one
   * delivered is dropped. `onError` is called when the main process refuses
   * the subscription. Returns a function that ends the subscription.
   */
  readonly subscribeState: (
    listener: (state: ProjectRepositoriesView) => void,
    onError?: () => void,
  ) => () => void;
  /**
   * Registers a repository in the open project by its name: 1 to 100
   * characters without a slash or a backslash. `repository_limit`, without a
   * wait, means that the project is full until a repository is removed.
   * `busy` means that another registration of the project still waits for
   * its answer; nothing was sent.
   */
  readonly register: (
    projectId: string,
    name: string,
  ) => Promise<RegisterRepositoryResult>;
  /** Removes a repository from the open project. */
  readonly remove: (
    projectId: string,
    repositoryId: string,
  ) => Promise<RemoveRepositoryResult>;
  /**
   * Links a registered repository to the folder of a mounted repository,
   * once the person confirmed it in the main process's own dialog;
   * `cancelled` when they did not or the dialog was closed, and `busy`
   * while another link's dialog is open and for a few seconds after a
   * cancel.
   */
  readonly link: (
    repositoryId: string,
    mountId: string,
  ) => Promise<LinkRepositoryResult>;
  /** Ends the account's link of a repository. */
  readonly unlink: (repositoryId: string) => Promise<UnlinkRepositoryResult>;
}

/**
 * The sign-in and the device of this installation. The main process runs
 * them: the renderer gets the account, the pairing code, and fixed codes,
 * never a sign-in code, a verifier, a signature, a key, or a token
 * (ADR 0014). The account's devices come through `DeviceListBridge`.
 */
export interface AccountBridge {
  /** The current account status. */
  readonly getStatus: () => Promise<AccountStatus>;
  /**
   * Calls `listener` with the current status and then after every change. A
   * status older than the last one delivered is dropped. `onError` is called
   * when the main process refuses the subscription. Returns a function that
   * ends the subscription.
   */
  readonly subscribeStatus: (
    listener: (status: AccountStatus) => void,
    onError?: () => void,
  ) => () => void;
  /**
   * Starts a GitHub sign-in in the system browser. Call it only after the
   * person's action. With `{ browser: "other" }` the main process opens no
   * browser and offers the start address for copying into another one
   * (#175); the bridge passes on only that fixed choice, nothing else from
   * the renderer. The main process refuses a start within a few seconds of
   * the last one that opened the browser or offered its address
   * (`too_soon`).
   */
  readonly startSignIn: (
    options?: StartSignInOptions,
  ) => Promise<StartSignInResult>;
  /** Ends the open sign-in. Resolves to false when none was open. */
  readonly cancelSignIn: () => Promise<boolean>;
  /**
   * Loads a device key that a passphrase protects (Linux). The passphrase
   * goes to the main process and is never sent back.
   */
  readonly unlockDeviceKey: (passphrase: string) => Promise<UnlockResult>;
  /**
   * "This is not me": the main process asks the person to confirm in a
   * native dialog, removes the device at the API where it can, then deletes
   * the device key and the device record of this installation. Resolves to
   * `cancelled` when the person kept them.
   */
  readonly forgetAccount: () => Promise<ForgetResult>;
  /**
   * Signs out (P-65): the device and its key stay, and the next GitHub
   * sign-in is needed. Resolves to `pending` when the API learns it later.
   */
  readonly signOut: () => Promise<SignOutResult>;
  /**
   * Removes this device from its account: the main process asks the person
   * to confirm in a native dialog, and deletes the device key only after
   * the API confirmed. Resolves to `pending` while the API has not answered.
   */
  readonly removeDevice: () => Promise<RemoveDeviceResult>;
}

/**
 * The connection to the cloud API, which the main process keeps. The
 * renderer gets its status as fixed codes and can ask to connect again; it
 * never sees a frame, a nonce, a signature, or a key (ADR 0014).
 */
export interface ConnectionBridge {
  /** The current connection status. */
  readonly getStatus: () => Promise<ConnectionStatus>;
  /**
   * Calls `listener` with the current status and then after every change. A
   * status older than the last one delivered is dropped. `onError` is called
   * when the main process refuses the subscription. Returns a function that
   * ends the subscription.
   */
  readonly subscribeStatus: (
    listener: (status: ConnectionStatus) => void,
    onError?: () => void,
  ) => () => void;
  /**
   * Connects again at once, after the person's action: "Retry now" while
   * the connection waits, and "Reconnect here once" after another
   * installation took over the device's connection. It passes nothing from
   * the renderer on.
   */
  readonly reconnect: () => Promise<ReconnectResult>;
}

/**
 * The workspaces of the account, which the workspace service in the main
 * process holds. The renderer gets IDs, names, and fixed codes, and can
 * select a workspace, open a project, and copy a workspace's ID; it never
 * sees a member ID, a user ID, or anything secret.
 */
export interface WorkspaceBridge {
  /** The current workspace state. */
  readonly getState: () => Promise<WorkspaceView>;
  /**
   * Calls `listener` with the current state and then after every change. A
   * state older than the last one delivered is dropped. `onError` is called
   * when the main process refuses the subscription. Returns a function that
   * ends the subscription.
   */
  readonly subscribeState: (
    listener: (state: WorkspaceView) => void,
    onError?: () => void,
  ) => () => void;
  /**
   * Selects a workspace of the list; the open project closes. Resolves to
   * `refused` with `not_found` for a workspace that the list does not hold,
   * and with `too_soon` beyond the main process's budget of switches to
   * another workspace (`WORKSPACE_SWITCH_BUDGET` per minute); selecting the
   * selected workspace is not counted. The main process accepts only a
   * lowercase UUIDv7.
   *
   * While chat messages wait to be sent, nothing changes and it resolves to
   * `waiting` with their counts: the renderer asks the person, and repeats
   * the switch with `{ discardWaiting: true }` to drop them. The bridge
   * passes on only that fixed option of its own, nothing else from the
   * renderer.
   *
   * While runs are at work on this device in the selected workspace, the
   * main process asks the person first, in a native dialog that also names
   * the waiting messages, and it resolves once they chose: to `stayed`, with
   * nothing changed, when they stay. Meanwhile, another call for the same
   * workspace resolves to the same result, and one for another workspace
   * that would end runs resolves to `stayed` at once.
   */
  readonly select: (
    workspaceId: string,
    options?: WorkspaceSwitchOptions,
  ) => Promise<WorkspaceActionResult>;
  /**
   * Opens a project of the selected workspace, or closes the open one with
   * null. Resolves to `refused` with `not_found` for a project that the
   * selected workspace does not hold, and to `waiting` while chat messages
   * wait to be sent, like `select`. The main process closes the open
   * project itself when a new page commits, also on a reload, when the page
   * fails to load, when the render process is gone, and when the window
   * closes.
   */
  readonly openProject: (
    projectId: string | null,
    options?: WorkspaceSwitchOptions,
  ) => Promise<WorkspaceActionResult>;
  /**
   * Creates a workspace with `name` (#95, D7); the account's own person in
   * it is the owner and has the account's display name. Resolves to `ok`
   * with the new workspace's ID and whether the main process selected it:
   * the new workspace joins the list at once, and it is selected unless
   * chat messages wait to be sent, a run is at work on this device in the
   * selected workspace, or another workspace was selected while the create
   * was on its way. An empty name, or one of more than 100
   * characters, is refused by the contract, and the call rejects; the main
   * process then refuses a blank name and control, format, and invisible
   * characters with `invalid`. It is sent once: `unknown` says that the
   * answer does not show whether the API acted, and nothing sends it again.
   * `too_soon` and `rate_limited` come with `retryAfterMs`. The bridge
   * passes on only a string.
   */
  readonly create: (name: string) => Promise<CreateWorkspaceResult>;
  /**
   * Creates a project with `name` in the selected workspace, by its ID; any
   * active member may. Another workspace is refused as `not_selected`, and
   * `conflict` means that a project of the workspace has the name, compared
   * without regard to case. `project_limit`, without a wait, means that the
   * workspace holds 100 projects that are not archived, which no time
   * changes (#255). The project list shows the new project once its
   * server event arrives. The name is checked as for `create`, after the
   * renderer normalized it to NFC and trimmed it, as the protocol does. It
   * is sent once, as `create` is. The bridge passes on only strings.
   */
  readonly createProject: (
    workspaceId: string,
    name: string,
  ) => Promise<CreateProjectResult>;
  /**
   * Copies the ID of a workspace of the list to the system clipboard (#95),
   * so that a member can pass it on to someone who then asks to join with
   * it. The main process writes that ID and nothing else, and only for a
   * workspace that the account's list holds: another one is refused as
   * `not_found`. The answer comes once the write settled: `ok` once the
   * system clipboard took the ID, `failed` when the system refused it. An ID
   * that is not a lowercase UUIDv7 is refused by the contract, and the call
   * rejects. The bridge passes on only a string.
   */
  readonly copyId: (workspaceId: string) => Promise<CopyWorkspaceIdResult>;
}

/**
 * The people of the selected workspace, which the workspace service in the
 * main process holds and keeps current with the membership events. The
 * renderer reads them and changes nothing: each person comes with its
 * member ID, display name, role, GitHub login, and whether it is claimed or
 * a former member, and the account's own person is named by its member ID.
 * No user ID crosses.
 */
export interface PeopleBridge {
  /** The current people of the selected workspace. */
  readonly getState: () => Promise<PeopleView>;
  /**
   * Calls `listener` with the current people and then after changes, at
   * most once every 50 ms with the latest ones. A state older than the last
   * one delivered is dropped. `onError` is called when the main process
   * refuses the subscription. Returns a function that ends the
   * subscription.
   */
  readonly subscribeState: (
    listener: (state: PeopleView) => void,
    onError?: () => void,
  ) => () => void;
}

/**
 * The actions on the people of the selected workspace (#95, D1), each
 * through its own channel. Every function takes the selected workspace's ID
 * and, where it names a person, the member ID from the people view, and the
 * main process refuses another workspace as `not_selected`. An empty name,
 * a name of more than 64 characters, or an ID that is not a lowercase
 * UUIDv7 is refused by the contract, and the call rejects; the main process
 * then refuses a blank name and control, format, and invisible characters
 * with the result `invalid`. Each action is
 * sent once: `unknown` says that the answer does not show whether the API
 * acted, and nothing sends it again, so the screen asks the person to check
 * the list. `too_soon` and `rate_limited` come with `retryAfterMs`. The
 * people view shows a confirmed change once its event arrives. The bridge
 * passes on only strings and refuses any other value without a call.
 */
export interface PeopleActionsBridge {
  /**
   * Defines an unclaimed person. Resolves to `ok` with the new person's
   * member ID. `unclaimed_limit`, without a wait, means that the workspace
   * holds as many active unclaimed people as its limit.
   */
  readonly define: (
    workspaceId: string,
    displayName: string,
  ) => Promise<DefinePersonResult>;
  /** Renames the account's own person or an unclaimed person. */
  readonly rename: (
    workspaceId: string,
    memberId: string,
    displayName: string,
  ) => Promise<PersonActionResult>;
  /** Removes a person; the API decides who may remove whom. */
  readonly remove: (
    workspaceId: string,
    memberId: string,
  ) => Promise<PersonActionResult>;
  /** Makes a claimed member an admin; the owner only. */
  readonly promote: (
    workspaceId: string,
    memberId: string,
  ) => Promise<PersonActionResult>;
  /** Makes an admin a member again; the owner only. */
  readonly demote: (
    workspaceId: string,
    memberId: string,
  ) => Promise<PersonActionResult>;
  /**
   * The account's own person leaves the workspace; the owner cannot. Once
   * the API confirmed it, the workspace leaves the workspace list.
   */
  readonly leave: (workspaceId: string) => Promise<PersonActionResult>;
  /** Offers the ownership to an active, claimed person; the owner only. */
  readonly offerOwnership: (
    workspaceId: string,
    memberId: string,
  ) => Promise<PersonActionResult>;
  /** Withdraws the live ownership offer; the owner only. */
  readonly withdrawOwnershipOffer: (
    workspaceId: string,
  ) => Promise<PersonActionResult>;
  /** Accepts the live ownership offer to the account's own person. */
  readonly acceptOwnershipOffer: (
    workspaceId: string,
  ) => Promise<PersonActionResult>;
}

/**
 * The live invitations of the selected workspace, which the main process
 * holds for its owner and admins (#95, D3): each invitation's ID, the
 * member ID of the unclaimed person that it claims, its creator's display
 * name, and its times. No invitation code and no user ID cross.
 */
export interface InvitationsBridge {
  /** The current live invitations. */
  readonly getState: () => Promise<InvitationsView>;
  /**
   * Calls `listener` with the current live invitations and then after
   * changes, at most once every 50 ms with the latest ones. A state older
   * than the last one delivered is dropped. `onError` is called when the
   * main process refuses the subscription. Returns a function that ends the
   * subscription.
   */
  readonly subscribeState: (
    listener: (state: InvitationsView) => void,
    onError?: () => void,
  ) => () => void;
  /**
   * Asks the main process to load the live invitations, when the screen
   * opens and on the person's refresh. From then on the main process loads
   * them again on its own after `workspace.subscribed`, a claim, and an
   * invitation action. Resolves to `refused` without a signed-in device, a
   * selected workspace, or the role of the owner or an admin, and with
   * `too_soon` within a few seconds of the last request. It passes nothing
   * from the renderer on.
   */
  readonly load: () => Promise<InvitationLoadResult>;
}

/**
 * The invitation actions (#95, D1 and D2), each through its own channel.
 * `create` and `revoke` take the selected workspace's ID, and the main
 * process refuses another workspace as `not_selected`. `preview` and
 * `accept` take the text that the person pasted, which must be an
 * invitation code exactly: the contract refuses any other text, and the
 * call rejects without repeating it. Each action is sent once: `unknown`
 * says that the answer does not show whether the API acted, and nothing
 * sends it again. `too_soon` and `rate_limited` come with `retryAfterMs`.
 * The bridge passes on only strings, and for `create` a whole number or
 * null, and refuses any other value without a call.
 */
export interface InvitationActionsBridge {
  /**
   * Creates an invitation for an unclaimed person, by its member ID, with a
   * lifetime of 1 hour to 7 days in seconds, or the API's 7 days when it is
   * left out or null. It revokes the person's previous live invitation.
   * Resolves to `ok` with the invitation's ID, its code, and when it
   * expires: the only time that the code is shown. Keep it only in the open
   * dialog; no channel returns it again.
   */
  readonly create: (
    workspaceId: string,
    memberId: string,
    lifetimeSeconds?: number | null,
  ) => Promise<CreateInvitationResult>;
  /** Revokes a live invitation, by its ID. */
  readonly revoke: (
    workspaceId: string,
    invitationId: string,
  ) => Promise<RevokeInvitationResult>;
  /**
   * Shows what a pasted code claims, without consuming it: the workspace's
   * name, the person's display name, the inviter's name and GitHub login,
   * and the expiry.
   */
  readonly preview: (code: string) => Promise<PreviewInvitationResult>;
  /**
   * Accepts a pasted code and claims its person. Resolves to `ok` with the
   * joined workspace's ID and name; the workspace list then loads again.
   */
  readonly accept: (code: string) => Promise<AcceptInvitationResult>;
}

/**
 * The join requests of the selected workspace, which the main process holds
 * for its owner and admins (#95, D3): the pending requests and the blocks in
 * force, each with its ID, the requested display name, the requester's
 * GitHub login with its verification time and the creation date of that
 * GitHub account, and its times, and when new requests were paused. No
 * user ID crosses.
 */
export interface JoinRequestsBridge {
  /** The current join requests. */
  readonly getState: () => Promise<JoinRequestsView>;
  /**
   * Calls `listener` with the current join requests and then after changes,
   * at most once every 50 ms with the latest ones. A state older than the
   * last one delivered is dropped. `onError` is called when the main
   * process refuses the subscription. Returns a function that ends the
   * subscription.
   */
  readonly subscribeState: (
    listener: (state: JoinRequestsView) => void,
    onError?: () => void,
  ) => () => void;
  /**
   * Asks the main process to load the join requests, when the screen opens
   * and on the person's refresh. From then on the main process keeps them
   * current with the join request events and loads them again on its own
   * after `workspace.subscribed`, a claim, a removal, and a decision.
   * Resolves to `refused` without a signed-in device, a selected workspace,
   * or the role of the owner or an admin, and with `too_soon` within a few
   * seconds of the last request. It passes nothing from the renderer on.
   */
  readonly load: () => Promise<JoinRequestLoadResult>;
}

/**
 * The join request actions of the owner and the admins (#95, D1), each
 * through its own channel. Each takes the selected workspace's ID, and the
 * main process refuses another workspace as `not_selected`. An ID that is
 * not a lowercase UUIDv7, or a display name that is empty or longer than 64
 * characters, is refused by the contract, and the call rejects; the main
 * process then refuses a blank name and control, format, and invisible
 * characters with the result `invalid`. Each action is sent once:
 * `unknown` says that the answer does not show whether the API acted, and
 * nothing sends it again, so the screen asks the person to check the list.
 * `too_soon` and `rate_limited` come with `retryAfterMs`. The bridge
 * passes on only strings, and for `approve` a string or null, and refuses
 * any other value without a call.
 */
export interface JoinRequestActionsBridge {
  /**
   * Approves a pending request: the requester becomes a claimed member with
   * the requested display name, or with `displayName` when it is given.
   * Resolves to `ok` with the new person's member ID.
   */
  readonly approve: (
    workspaceId: string,
    joinRequestId: string,
    displayName?: string | null,
  ) => Promise<ApproveJoinRequestResult>;
  /** Denies a pending request. */
  readonly deny: (
    workspaceId: string,
    joinRequestId: string,
  ) => Promise<JoinRequestActionResult>;
  /** Denies every pending request of the workspace. */
  readonly denyAll: (workspaceId: string) => Promise<JoinRequestActionResult>;
  /**
   * Denies a pending request and keeps its account from asking the
   * workspace again until the block is lifted.
   */
  readonly block: (
    workspaceId: string,
    joinRequestId: string,
  ) => Promise<JoinRequestActionResult>;
  /** Lifts a block in force, by the blocked request's ID. */
  readonly unblock: (
    workspaceId: string,
    joinRequestId: string,
  ) => Promise<JoinRequestActionResult>;
  /** Pauses new requests; the pending ones stay. */
  readonly pause: (workspaceId: string) => Promise<JoinRequestActionResult>;
  /** Accepts new requests again. */
  readonly resume: (workspaceId: string) => Promise<JoinRequestActionResult>;
}

/**
 * The account's own join requests, which the main process holds (#95, D3):
 * each with its ID, the ID of the workspace that it asks to join, the
 * requested display name, its times, and how it ended, a block shown as a
 * denial. The API shows the requester nothing else about the workspace, so
 * no workspace name comes. A pending request past its expiry comes as
 * `expired`. No user ID crosses.
 */
export interface OwnJoinRequestsBridge {
  /** The current own join requests. */
  readonly getState: () => Promise<OwnJoinRequestsView>;
  /**
   * Calls `listener` with the current own join requests and then after
   * changes, at most once every 50 ms with the latest ones. A state older
   * than the last one delivered is dropped. `onError` is called when the
   * main process refuses the subscription. Returns a function that ends the
   * subscription.
   */
  readonly subscribeState: (
    listener: (state: OwnJoinRequestsView) => void,
    onError?: () => void,
  ) => () => void;
  /**
   * Asks the main process to load the own join requests, when the screen
   * opens and on the person's refresh. From then on the main process loads
   * them again on its own after a sign-in, a reconnect, a decision on one of
   * them (`account.join_request_decided`), an action, and a preview or an
   * accept of an invitation code that answers `already_member`. Resolves to
   * `refused` without a signed-in device, and with `too_soon` within a few
   * seconds of the last request. It passes nothing from the renderer on.
   */
  readonly load: () => Promise<OwnJoinRequestLoadResult>;
}

/**
 * The requester's actions (#95, D1), each through its own channel. An ID
 * that is not a lowercase UUIDv7, or a display name that is empty or longer
 * than 64 characters, is refused by the contract, and the call rejects; the
 * main process then refuses a blank name and control, format, and
 * invisible characters with the result `invalid`. Each action is sent
 * once: `unknown` says that the answer does not show whether the API
 * acted, and nothing sends it again, so the screen asks the person to
 * check the list. `too_soon` and `rate_limited` come with `retryAfterMs`.
 * The bridge passes on only strings, and for `create` a name string or
 * null, and refuses any other value without a call.
 */
export interface OwnJoinRequestActionsBridge {
  /**
   * Asks to join the workspace with the ID that the person typed, as a new
   * person with `displayName`, or with the account's display name when it
   * is left out or null; while no account is signed in, which would give
   * that name, it resolves to `refused` with `not_signed_in`. Resolves to
   * `ok` with the pending request: while one is pending for the workspace,
   * the API answers with it instead of creating another.
   */
  readonly create: (
    workspaceId: string,
    displayName?: string | null,
  ) => Promise<CreateJoinRequestResult>;
  /** Withdraws one of the account's own pending requests, by its ID. */
  readonly withdraw: (
    joinRequestId: string,
  ) => Promise<WithdrawJoinRequestResult>;
}

/**
 * The recent claims of the selected workspace, which the main process holds
 * for its owner and admins (#95, decision D8; ADR 0014, "Invitations"):
 * each with the claimed person's member ID, the claimer's GitHub login with
 * its verification time and the creation date of that GitHub account, how
 * the person was claimed, an invitation or a join request, when, and
 * whether the account has not seen it yet. The main process loads them on
 * its own, also while the people screen is closed, so that the sidebar can
 * mark unseen claims. No user ID crosses.
 */
export interface ClaimsBridge {
  /** The current claims. */
  readonly getState: () => Promise<ClaimsView>;
  /**
   * Calls `listener` with the current claims and then after changes, at
   * most once every 50 ms with the latest ones. A state older than the last
   * one delivered is dropped. `onError` is called when the main process
   * refuses the subscription. Returns a function that ends the
   * subscription.
   */
  readonly subscribeState: (
    listener: (state: ClaimsView) => void,
    onError?: () => void,
  ) => () => void;
  /**
   * Asks the main process to load the claims again, on the person's
   * refresh; it loads them on its own after `workspace.subscribed`, after
   * a claim, and once the role allows it. Resolves to `refused` without a
   * signed-in device, a selected workspace, or the role of the owner or an
   * admin, and with `too_soon` within a few seconds of the last request. It
   * passes nothing from the renderer on.
   */
  readonly load: () => Promise<ClaimLoadResult>;
  /**
   * Reports that the screen showed the claims of the selected workspace
   * with `memberIds`, the member IDs of the claimed people: those claims
   * are seen from then on, also after a restart, and a claim that the
   * screen did not report stays unseen while it is one of the 50 most
   * recent claims of the list. The main process counts only the claims
   * that it holds. Resolves to `ok` or `refused` with a reason. The
   * bridge passes on a workspace ID string and a new array of the member ID
   * strings, and refuses any other value without a call.
   */
  readonly markSeen: (
    workspaceId: string,
    memberIds: readonly string[],
  ) => Promise<ClaimMarkSeenResult>;
}

/**
 * Which workspaces of the list hold a claim that the account has not seen
 * (#271), so that the sidebar can mark them: the main process reads the
 * recent claims of the other workspaces where the account is the owner or
 * an admin, one read a second at most, and compares them with the seen
 * claims kept on this device. The selected workspace is named only until
 * its claims have loaded or failed to, with the mark held for it before. Only the workspace IDs cross, never a claim or a user ID. Read
 * only: it takes nothing from the renderer.
 */
export interface ClaimMarksBridge {
  /** The current marks. */
  readonly getState: () => Promise<ClaimMarksView>;
  /**
   * Calls `listener` with the current marks and then after changes, at
   * most once every 50 ms with the latest ones. A state older than the last
   * one delivered is dropped. `onError` is called when the main process
   * refuses the subscription. Returns a function that ends the
   * subscription.
   */
  readonly subscribeState: (
    listener: (state: ClaimMarksView) => void,
    onError?: () => void,
  ) => () => void;
}

/**
 * The notices of ownership transfers (#546): each names the workspace and
 * says who the owner is now, for both people of the transfer, and stays
 * until the person dismisses it. No ID of the protocol crosses.
 */
export interface OwnershipNoticesBridge {
  /** The current notices. */
  readonly getState: () => Promise<OwnershipNoticesView>;
  /**
   * Calls `listener` with the current notices and then after changes, at
   * most once every 50 ms with the latest ones. A state older than the last
   * one delivered is dropped. `onError` is called when the main process
   * refuses the subscription. Returns a function that ends the
   * subscription.
   */
  readonly subscribeState: (
    listener: (state: OwnershipNoticesView) => void,
    onError?: () => void,
  ) => () => void;
  /**
   * Dismisses the notices that the renderer showed, by their IDs; a notice
   * that arrived since stays. The bridge passes on only a new array of the
   * numbers. Resolves to false when none of them was held.
   */
  readonly dismiss: (ids: readonly number[]) => Promise<boolean>;
}

/**
 * The notice that a newer version of the application was released (#713).
 * The main process looks for it, holds it, and knows its page; the renderer
 * passes no address and no version. Nothing is downloaded or installed.
 */
export interface NewVersionBridge {
  /**
   * Calls `listener` with the current state and then after every change. A
   * state older than the last one delivered is dropped. `onError` is called
   * when the main process refuses the subscription. Returns a function that
   * ends the subscription.
   */
  readonly subscribeState: (
    listener: (state: NewVersionView) => void,
    onError?: () => void,
  ) => () => void;
  /**
   * Opens the page of the shown version in the system browser. Resolves to
   * false when no notice is shown or the browser did not open.
   */
  readonly openPage: () => Promise<boolean>;
  /**
   * Hides the notice until the next start of the application, or until a
   * still newer version was found. Resolves to false when none was shown.
   */
  readonly dismiss: () => Promise<boolean>;
}

/**
 * The agents and runs of the open project, which the main process holds.
 * The renderer reads them: an agent's owner comes as a display name, never
 * as a member ID, and nothing names a device. The newest runs come, with a
 * count of the unfinished ones left out. Its writes request a run from
 * the project chat (#35), whose new run then shows in the agent activity,
 * the only list of runs, and create an agent on this device (#294).
 */
export interface AgentBridge {
  /** The current agent activity. */
  readonly getState: () => Promise<AgentActivityView>;
  /**
   * Calls `listener` with the current agent activity and then after
   * changes, at most once every 50 ms with the latest one. An activity
   * older than the last one delivered is dropped. `onError` is called when
   * the main process refuses the subscription. Returns a function that ends
   * the subscription.
   */
  readonly subscribeState: (
    listener: (state: AgentActivityView) => void,
    onError?: () => void,
  ) => () => void;
  /**
   * Requests a run of an agent of the open project (#35): the project that
   * the chat screen shows, an agent that the account owns, that this
   * device hosts, and that is enabled (`grantableHere`), a provider
   * connection of this device, one of the person's own messages
   * (`writtenByMe`) as its input, and the repository that the person chose
   * (#362), one of the project's repositories that the account linked on
   * this device (`linked` of the project repositories), or null for a run
   * without one. The bridge passes on a new object with only the four IDs,
   * each a string, and the repository ID, a string or null; the main
   * process checks each one against what it holds and sends the request
   * once. `unknown` says that the run may have been created: it is never
   * sent again on its own.
   */
  readonly requestRun: (request: RunRequestView) => Promise<RunRequestResult>;
  /**
   * The outcome of the project's last run request that the main process
   * keeps (#35), taken once: the chat screen shows it when it opens for
   * that project, so that an answer that came while it was not shown is
   * not lost, and takes it after it showed an answer itself. While a
   * request of the project is on its way, the answer waits for its
   * outcome. Null when nothing is kept. No ID comes with it.
   */
  readonly takeRunRequestOutcome: (
    projectId: string,
  ) => Promise<RunRequestOutcome | null>;
  /**
   * Stops a run that this device hosts and that is queued, running, or
   * waiting here for its owner's answer (#35, third part; #42), by the
   * run's ID, a string: the agent panel offers it for a run of an agent
   * that the account owns, that this device hosts, and that is enabled
   * (`grantableHere`). The main process decides from what it holds whether
   * the run is this device's to stop, and answers `ok`, also for a second
   * stop of the same run, or a fixed refusal. The run shows as `cancelled`
   * once the server acknowledged the stop.
   */
  readonly stopRun: (runId: string) => Promise<RunStopResult>;
  /**
   * Creates an agent in the open project (#294): the project that the
   * panel shows and the agent's name, two strings. The main process sends
   * it from this device, which becomes the agent's host device, as the
   * signed-in account, which owns it; nothing here names a device, an
   * owner, or a provider. The new agent shows in the agent activity once
   * it reloads. `unknown` says that the agent may have been created: it is
   * never sent again on its own.
   */
  readonly createAgent: (
    projectId: string,
    name: string,
  ) => Promise<CreateAgentResult>;
}

/**
 * The commands of the shell tool that run on this device, and stopping one
 * of them (#36). The renderer reads a handle, the command's text as the
 * record of the action on the device keeps it, and a start time. No field
 * other than the command's text holds a path of the device, and none names
 * an agent, a run, or a process; the command's text is the agent's own text
 * as recorded, cut to its first kibibyte, and can hold a path, a home
 * folder, a token, or the content of a heredoc. The state is of the device,
 * not of a project: it shows while any run of this device has a command
 * running.
 */
export interface ShellBridge {
  /** The commands that run now. */
  readonly getState: () => Promise<ShellActivityView>;
  /**
   * Calls `listener` with the commands that run now and then after every
   * start and every end. A state older than the last one delivered is
   * dropped. `onError` is called when the main process refuses the
   * subscription. Returns a function that ends the subscription.
   */
  readonly subscribeState: (
    listener: (state: ShellActivityView) => void,
    onError?: () => void,
  ) => () => void;
  /**
   * Stops one running command after the person pressed its stop button, by
   * the handle that the state carried, a string. The kill of the command's
   * process tree is started and not awaited, and its tool call is answered
   * the way every stopped command is; a command whose process has already
   * exited is not killed and is answered as it ended. On Windows a program
   * that the command left running after its own parent exited is not
   * reached. The run carries on and may call the tool again, and no other
   * command is touched. It answers false, and nothing happens, for the
   * handle of a command that has ended, which is every press a moment too
   * late and every second press of the same button: a handle is never given
   * to a second command, so a late stop can never reach a later one.
   */
  readonly stopCommand: (id: string) => Promise<boolean>;
}

/**
 * The grants of the open project's agents, and granting and revoking them
 * (#342). The grants come from this device's grant records, which only an
 * agent's host device holds: each names its agent, capability, scope, and
 * times, never an account or a device. Whether this device may grant an
 * agent comes with the agent (`grantableHere` of the agent activity); the
 * main process checks it again before it sends a grant. The grants of the
 * account's agents that another device is known to host
 * (`hostedElsewhere`) are read one agent at a time (`listAgentGrants`,
 * #345).
 */
export interface GrantBridge {
  /** The current grants. */
  readonly getState: () => Promise<GrantsView>;
  /**
   * Calls `listener` with the current grants and then after changes, at
   * most once every 50 ms with the latest ones. A state older than the last
   * one delivered is dropped. `onError` is called when the main process
   * refuses the subscription. Returns a function that ends the
   * subscription.
   */
  readonly subscribeState: (
    listener: (state: GrantsView) => void,
    onError?: () => void,
  ) => () => void;
  /**
   * Reads this device's provider connections, the scopes of
   * `provider.use`: an ID, a kind, and a label each.
   */
  readonly listProviderConnections: () => Promise<ProviderConnectionsResult>;
  /** Grants one capability on one scope to an agent of the open project. */
  readonly grant: (
    agentId: string,
    request: GrantRequestView,
  ) => Promise<GrantCapabilityResult>;
  /** Revokes a grant of an agent of the open project. */
  readonly revoke: (
    agentId: string,
    grantId: string,
  ) => Promise<RevokeGrantResult>;
  /**
   * Reads the grants of an agent of the open project that the account owns
   * and that another device hosts (#345), each in the form of the grant
   * state: never an account or a device.
   */
  readonly listAgentGrants: (agentId: string) => Promise<AgentGrantsResult>;
}

/**
 * The chat of the open project, which the main process holds. The renderer
 * gets the newest messages that fit the view's limits, each author as a
 * display name, never as a member ID, and the person's messages that are
 * not known to be stored, by their event IDs. It can send a message, retry
 * or discard one that waits, and load older messages.
 */
export interface ChatBridge {
  /** The current chat state. */
  readonly getState: () => Promise<ChatView>;
  /**
   * Calls `listener` with the current chat state and then after changes,
   * at most once every 50 ms with the latest one. A state older than the
   * last one delivered is dropped. `onError` is called when the main
   * process refuses the subscription. Returns a function that ends the
   * subscription.
   */
  readonly subscribeState: (
    listener: (state: ChatView) => void,
    onError?: () => void,
  ) => () => void;
  /**
   * Sends a message to the open project's chat. Resolves to `accepted`
   * with its event ID, after which it shows in `pending` until the server
   * stores it, or to `refused` with a reason. The main process applies the
   * protocol's rules to the text: a carriage return becomes a line feed,
   * and a blank text, a body of more than 16,000 characters (code points;
   * `too_long`), or a control, format, or invisible character is refused.
   * A text of more than 64,000 characters is refused by the contract
   * before that, and the call rejects. The bridge passes on only a string.
   */
  readonly send: (text: string) => Promise<ChatSendResultView>;
  /**
   * Tries a message that shows as not sent again, by its event ID.
   * Resolves to false for any other message.
   */
  readonly retry: (eventId: string) => Promise<boolean>;
  /**
   * Drops a message that waits or shows as not sent, by its event ID.
   * Resolves to false for a message that is being sent and for an unknown
   * one.
   */
  readonly discard: (eventId: string) => Promise<boolean>;
  /**
   * Loads the page of messages older than the held ones. Resolves to
   * `none` when there is nothing older to load or the view cannot show
   * more, to `busy` while a page is on its way, and to `too_soon` within
   * the backoff after an older page did not load: 2 s after the first
   * failure, doubling with each failure in a row up to 60 s, and 60 s after
   * the server asked to wait.
   */
  readonly loadOlder: () => Promise<ChatLoadOlderResultView>;
}

/**
 * The decisions of the open project, which the main process holds (#43): the
 * questions that agent runs ask, and their answers. The questions and the
 * choices are an agent's text and the answers a person's: show them as plain
 * text, never as markup or as links. People and agents come as names, never
 * as IDs. Only the agent's owner answers, on the agent's host device; an
 * answer gives no permission.
 */
export interface DecisionBridge {
  /** The current decisions. */
  readonly getState: () => Promise<DecisionsView>;
  /**
   * Calls `listener` with the current decisions and then after changes, at
   * most once every 50 ms with the latest ones. A state older than the last
   * one delivered is dropped. `onError` is called when the main process
   * refuses the subscription. Returns a function that ends the
   * subscription.
   */
  readonly subscribeState: (
    listener: (state: DecisionsView) => void,
    onError?: () => void,
  ) => () => void;
  /**
   * Answers an open decision of the open project (`answerableHere`): the
   * project that the screen shows, the decision's ID, and the text, three
   * strings. To pick a choice, send its text. The main process applies the
   * protocol's rules to the text as for a chat message: a carriage return
   * becomes a line feed, and a blank text, one of more than 4,000 characters
   * (code points; `too_long`), or a control, format, or invisible character
   * is refused. A text of more than 16,000 characters is refused by the
   * contract before that, and the call rejects. The first stored answer is
   * final. The call can take a while, because the main process sends the
   * same answer again when the server's reply is lost; `unknown` says that
   * it may have been stored.
   */
  readonly answer: (
    projectId: string,
    decisionId: string,
    text: string,
  ) => Promise<AnswerDecisionResult>;
}

/**
 * The account's devices, which the main process holds (#95, D4 and D5b):
 * each device with its ID, label, platform, and times, the device of this
 * installation marked, the end of a registration lock in force, and the
 * notices of new devices. It never holds a user ID or a token.
 */
export interface DeviceListBridge {
  /** The current device list state. */
  readonly getState: () => Promise<DeviceListView>;
  /**
   * Calls `listener` with the current device list state and then after
   * changes, at most once every 50 ms with the latest one. A state older
   * than the last one delivered is dropped. `onError` is called when the
   * main process refuses the subscription. Returns a function that ends the
   * subscription.
   */
  readonly subscribeState: (
    listener: (state: DeviceListView) => void,
    onError?: () => void,
  ) => () => void;
  /**
   * Asks the main process to load the list, when the Account screen shows
   * it. From then on the main process loads it again on its own after the
   * account's device frames, a reconnect, and a device action. Resolves to
   * `refused` without a signed-in device, and with `too_soon` within a few
   * seconds of the last request. It passes nothing from the renderer on.
   */
  readonly load: () => Promise<DeviceListLoadResult>;
  /**
   * Dismisses the notices of new devices that the renderer showed, by the
   * device IDs that they name; a notice that arrived since stays. The
   * bridge passes on only a new array of the strings, and the main process
   * accepts 1 to 10 lowercase UUIDv7s. Resolves to false when none of them
   * was held.
   */
  readonly dismissNewDevices: (
    deviceIds: readonly string[],
  ) => Promise<boolean>;
  /**
   * Revokes another active device of the list, by its device ID, as
   * `removed` or as `lost`, which starts the account's 7-day registration
   * lock. The main process asks the person to confirm in a native dialog,
   * accepts only a lowercase UUIDv7 of an active device that its list holds
   * and that is not this one, and sends the request once; `unknown` says
   * that the answer does not show whether the server revoked it. The bridge
   * passes on only a string and one of the two reasons.
   */
  readonly revokeDevice: (
    deviceId: string,
    reason: OtherDeviceRevocation,
  ) => Promise<RevokeOtherDeviceResult>;
  /**
   * Lifts the account's registration lock while the list reports one. The
   * main process asks the person to confirm in a native dialog, which names
   * the end of the lock. It passes nothing from the renderer on.
   */
  readonly liftRegistrationLock: () => Promise<LiftRegistrationLockResult>;
  /**
   * Ends the advice after a revocation as lost, which the device list
   * holds until then (`lostDeviceAdvice`). Resolves to false when it did
   * not show. It passes nothing from the renderer on.
   */
  readonly dismissLostDeviceAdvice: () => Promise<boolean>;
}

/**
 * This device's AI provider connections, which the main process holds
 * (#32): each connection's ID, kind, label, registration time, and status,
 * never a credential. The renderer registers one by its kind and label and
 * removes one by its ID. It sends a connection's API key once to store it
 * on this device (#33); no function ever returns a key.
 */
export interface ProviderConnectionsBridge {
  /** The current state of the connections. */
  readonly getState: () => Promise<ProviderConnectionListView>;
  /**
   * Calls `listener` with the current state and then after changes, at
   * most once every 50 ms with the latest one. A state older than the last
   * one delivered is dropped. `onError` is called when the main process
   * refuses the subscription. Returns a function that ends the
   * subscription.
   */
  readonly subscribeState: (
    listener: (state: ProviderConnectionListView) => void,
    onError?: () => void,
  ) => () => void;
  /**
   * Registers a connection of this device. The bridge passes on a new
   * object with only the kind and the label, each a string; the main
   * process accepts a known kind and a label of 1 to 64 characters by the
   * protocol's text rule, one write at a time.
   */
  readonly register: (
    kind: string,
    label: string,
  ) => Promise<RegisterProviderConnectionResult>;
  /**
   * Removes a connection of this device by its ID, a string; the server
   * revokes its `provider.use` grants.
   */
  readonly remove: (
    providerConnectionId: string,
  ) => Promise<RemoveProviderConnectionResult>;
  /**
   * Stores the API key of a connection of this device, encrypted on this
   * device with the model chosen for it, over any key stored before. The
   * bridge passes on a new object with only the ID and the key, each a
   * string, and the model, a string or null; the main process requires a
   * model of the closed list of the connection's own kind when that kind
   * needs one, and null otherwise.
   * The result is `ok` or a refusal, never the key.
   */
  readonly saveKey: (
    providerConnectionId: string,
    key: string,
    model: string | null,
  ) => Promise<SaveProviderKeyResult>;
  /**
   * Changes the model of a connection whose key is stored on this device,
   * without the key, to a model of that connection's own kind. The bridge
   * passes on a new object with only the ID and the model, each a string.
   */
  readonly setModel: (
    providerConnectionId: string,
    model: string,
  ) => Promise<SetProviderModelResult>;
  /** Deletes the stored API key of a connection of this device by its ID, a string. */
  readonly removeKey: (
    providerConnectionId: string,
  ) => Promise<RemoveProviderKeyResult>;
  /**
   * Checks the stored key of a connection of this device against its
   * provider (#32): the main process sends one request with the key and the
   * model that are stored here and answers the verdict, which becomes the
   * connection's status. The bridge passes on the ID, a string, and
   * nothing else; no key crosses in either direction, and the result never
   * holds the provider's own text.
   */
  readonly check: (
    providerConnectionId: string,
  ) => Promise<CheckProviderConnectionResult>;
}
