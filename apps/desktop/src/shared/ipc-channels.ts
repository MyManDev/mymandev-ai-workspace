// The names of the IPC channels between the renderer and the main process.
// This module imports nothing, so the preload script can use the names without
// bundling zod. The schemas of every channel are in ipc-contract.ts.

/** Channels the renderer calls with `ipcRenderer.invoke`; the main process answers. */
export const INVOKE_CHANNELS = Object.freeze({
  /** The current status of the local runtime. */
  getRuntimeStatus: "runtime:get-status",
  /**
   * The current status of the local runtime. The calling frame then receives
   * every later status on `EVENT_CHANNELS.runtimeStatusChanged`.
   */
  subscribeRuntimeStatus: "runtime:subscribe-status",
  /** The mounted repositories. */
  listRepositories: "repositories:list",
  /**
   * The mounted repositories. The calling frame then receives every later
   * list on `EVENT_CHANNELS.repositoriesChanged`.
   */
  subscribeRepositories: "repositories:subscribe",
  /**
   * Opens the folder dialog of the main process and mounts the selected
   * repository. The renderer never sends a path.
   */
  mountRepository: "repositories:mount",
  /** Unmounts a repository by its mount ID. Nothing in the folder changes. */
  unmountRepository: "repositories:unmount",
  /**
   * What the renderer may know of the open project's registered
   * repositories (#286): each one's ID and name, whether the account linked
   * it to a folder on this device, and the mount of that folder. Never a
   * path.
   */
  getProjectRepositoryState: "project-repositories:get-state",
  /**
   * The open project's registered repositories. The calling frame then
   * receives every later state on `EVENT_CHANNELS.projectRepositoriesChanged`.
   */
  subscribeProjectRepositoryState: "project-repositories:subscribe",
  /**
   * Registers a repository in the open project, by the project ID and a
   * name. Only the name goes to the cloud, never a path.
   */
  registerRepository: "project-repositories:register",
  /** Removes a repository from the open project, by the project ID and its ID. */
  removeRepository: "project-repositories:remove",
  /**
   * Links a registered repository of the open project to the folder of a
   * mounted repository, by the repository ID and the mount ID. The renderer
   * never sends a path, and the link stays on this device.
   */
  linkRepository: "project-repositories:link",
  /** Ends the account's link of a repository, by the repository ID. */
  unlinkRepository: "project-repositories:unlink",
  /**
   * The account status: the account, an open sign-in, the device key, and
   * the state of the device.
   */
  getAccountStatus: "account:get-status",
  /**
   * The account status. The calling frame then receives every later status
   * on `EVENT_CHANNELS.accountStatusChanged`.
   */
  subscribeAccountStatus: "account:subscribe-status",
  /**
   * Starts a GitHub sign-in in the system browser, after the person's
   * action. The renderer sends nothing.
   */
  startSignIn: "account:start-sign-in",
  /** Ends the open sign-in. */
  cancelSignIn: "account:cancel-sign-in",
  /**
   * Loads a device key that a passphrase protects (Linux). The renderer
   * sends the passphrase; no channel ever sends it back.
   */
  unlockDeviceKey: "account:unlock-key",
  /**
   * "This is not me": the main process asks the person to confirm in a
   * native dialog, then deletes the device key and the device record of
   * this installation.
   */
  forgetAccount: "account:forget",
  /**
   * Signs out (P-65): the device and its key stay, and the next GitHub
   * sign-in is needed before the key is used again.
   */
  signOut: "account:sign-out",
  /**
   * Removes this device from its account: the main process asks the person
   * to confirm in a native dialog, and deletes the device key only after
   * the API confirmed the removal.
   */
  removeDevice: "account:remove-device",
  /** The status of the connection to the cloud API. */
  getConnectionStatus: "connection:get-status",
  /**
   * The status of the connection to the cloud API. The calling frame then
   * receives every later status on `EVENT_CHANNELS.connectionStatusChanged`.
   */
  subscribeConnectionStatus: "connection:subscribe-status",
  /**
   * Connects again after the person's action: "Retry now" while the
   * connection waits, or "Reconnect here once" after another installation
   * took over the device's connection. The renderer sends nothing.
   */
  reconnect: "connection:reconnect",
  /**
   * What the renderer may know of the workspace service's state: the
   * workspaces, the selected workspace's projects, and the open project.
   */
  getWorkspaceState: "workspaces:get-state",
  /**
   * The workspace state. The calling frame then receives every later state
   * on `EVENT_CHANNELS.workspaceStateChanged`.
   */
  subscribeWorkspaceState: "workspaces:subscribe-state",
  /**
   * Selects a workspace of the list by its ID. While chat messages wait to
   * be sent, it changes nothing and answers how many wait, unless the
   * option says to discard them. While runs are at work in the selected
   * workspace, the main process asks the person first, in its own dialog.
   */
  selectWorkspace: "workspaces:select",
  /**
   * Opens a project of the selected workspace by its ID, or closes it with
   * null. Chat messages that wait hold the switch, as with `selectWorkspace`.
   */
  openProject: "workspaces:open-project",
  /**
   * Creates a workspace by its name; the account's display name names the
   * account's own person in it, its owner. The new workspace joins the list
   * and is selected, unless chat messages wait to be sent, a run is at work
   * in the selected workspace, or another one was selected meanwhile.
   */
  createWorkspace: "workspaces:create",
  /**
   * Creates a project in the selected workspace, by the workspace ID and
   * the project's name. Its server event brings it to the project list.
   */
  createProject: "workspaces:create-project",
  /**
   * Copies the ID of a workspace of the account's list to the system
   * clipboard, by that ID, so that a member can pass it on to someone who
   * then asks to join with it (#95). The main process writes that ID and
   * nothing else; the renderer itself never uses the clipboard.
   */
  copyWorkspaceId: "workspaces:copy-id",
  /**
   * What the renderer may know of the selected workspace's people: each
   * person's member ID, display name, role, GitHub login, and whether it is
   * claimed or a former member, and the account's own member ID. Read-only.
   */
  getPeopleState: "people:get-state",
  /**
   * The people of the selected workspace. The calling frame then receives
   * every later state on `EVENT_CHANNELS.peopleStateChanged`.
   */
  subscribePeopleState: "people:subscribe-state",
  /**
   * Defines an unclaimed person in the selected workspace, by the
   * workspace ID and a display name.
   */
  definePerson: "people:define",
  /**
   * Renames the account's own person or an unclaimed person, by the
   * workspace ID, the member ID, and a display name.
   */
  renamePerson: "people:rename",
  /** Removes a person, by the workspace ID and the member ID. */
  removePerson: "people:remove",
  /** Makes a claimed member an admin, by the workspace ID and the member ID. */
  promotePerson: "people:promote",
  /** Makes an admin a member again, by the workspace ID and the member ID. */
  demotePerson: "people:demote",
  /** The account's own person leaves the selected workspace, by its ID. */
  leaveWorkspace: "people:leave",
  /**
   * Offers the ownership of the selected workspace to a person, by the
   * workspace ID and the target's member ID.
   */
  offerOwnership: "people:offer-ownership",
  /** Withdraws the live ownership offer, by the workspace ID. */
  withdrawOwnershipOffer: "people:withdraw-offer",
  /** Accepts the live ownership offer to the account's person, by the workspace ID. */
  acceptOwnershipOffer: "people:accept-offer",
  /**
   * What the renderer may know of the selected workspace's live
   * invitations, for its owner and admins only: each invitation's ID, its
   * person's member ID, its creator's display name, and its times. Never an
   * invitation code.
   */
  getInvitationState: "invitations:get-state",
  /**
   * The live invitations. The calling frame then receives every later state
   * on `EVENT_CHANNELS.invitationStateChanged`.
   */
  subscribeInvitationState: "invitations:subscribe-state",
  /**
   * Loads the live invitations again, when the screen opens and on the
   * person's refresh; not within a few seconds of the last time. The
   * renderer sends nothing.
   */
  loadInvitations: "invitations:load",
  /**
   * Creates an invitation for an unclaimed person of the selected
   * workspace, by the workspace ID, the person's member ID, and a lifetime
   * or null. The answer carries the invitation code once.
   */
  createInvitation: "invitations:create",
  /** Revokes a live invitation, by the workspace ID and the invitation ID. */
  revokeInvitation: "invitations:revoke",
  /** Shows what a pasted invitation code claims, without consuming it. */
  previewInvitation: "invitations:preview",
  /** Accepts a pasted invitation code and claims its person. */
  acceptInvitation: "invitations:accept",
  /**
   * What the renderer may know of the selected workspace's join requests,
   * for its owner and admins only: the pending requests and the blocks in
   * force, each with its ID, the requested display name, the requester's
   * GitHub login with its verification time and the creation date of that
   * GitHub account, and its times, and when new requests were paused. Never
   * a user ID.
   */
  getJoinRequestState: "join-requests:get-state",
  /**
   * The join requests. The calling frame then receives every later state on
   * `EVENT_CHANNELS.joinRequestStateChanged`.
   */
  subscribeJoinRequestState: "join-requests:subscribe-state",
  /**
   * Loads the join requests again, when the screen opens and on the
   * person's refresh; not within a few seconds of the last time. The
   * renderer sends nothing.
   */
  loadJoinRequests: "join-requests:load",
  /**
   * Approves a pending join request, by the workspace ID, the request ID,
   * and a display name that replaces the requested one, or null.
   */
  approveJoinRequest: "join-requests:approve",
  /** Denies a pending join request, by the workspace ID and the request ID. */
  denyJoinRequest: "join-requests:deny",
  /** Denies every pending join request of the workspace, by its ID. */
  denyAllJoinRequests: "join-requests:deny-all",
  /**
   * Denies a pending join request and blocks its account from asking again,
   * by the workspace ID and the request ID.
   */
  blockJoinRequest: "join-requests:block",
  /** Lifts a block in force, by the workspace ID and the request ID. */
  unblockJoinRequest: "join-requests:unblock",
  /** Pauses new join requests to the workspace, by its ID. */
  pauseJoinRequests: "join-requests:pause",
  /** Accepts new join requests to the workspace again, by its ID. */
  resumeJoinRequests: "join-requests:resume",
  /**
   * What the renderer may know of the account's own join requests: each
   * with its ID, the ID of the workspace that it asks to join, the
   * requested display name, how it ended, and its times. Never a user ID,
   * and nothing about the workspace but its ID.
   */
  getOwnJoinRequestState: "own-join-requests:get-state",
  /**
   * The own join requests. The calling frame then receives every later
   * state on `EVENT_CHANNELS.ownJoinRequestStateChanged`.
   */
  subscribeOwnJoinRequestState: "own-join-requests:subscribe-state",
  /**
   * Loads the own join requests again, when the screen opens and on the
   * person's refresh; not within a few seconds of the last time. The
   * renderer sends nothing.
   */
  loadOwnJoinRequests: "own-join-requests:load",
  /**
   * Asks to join a workspace, by its ID and a requested display name, or
   * null for the account's display name.
   */
  createJoinRequest: "own-join-requests:create",
  /** Withdraws one of the account's own pending join requests, by its ID. */
  withdrawJoinRequest: "own-join-requests:withdraw",
  /**
   * What the renderer may know of the selected workspace's recent claims,
   * for its owner and admins only: each claimed person's member ID, the
   * claimer's GitHub login with its verification time and the creation date
   * of that GitHub account, how and when the person was claimed, and whether
   * the account has not seen the claim yet. Never a user ID.
   */
  getClaimState: "claims:get-state",
  /**
   * The recent claims. The calling frame then receives every later state on
   * `EVENT_CHANNELS.claimStateChanged`.
   */
  subscribeClaimState: "claims:subscribe-state",
  /**
   * Loads the recent claims again, on the person's refresh; not within a
   * few seconds of the last time. The renderer sends nothing.
   */
  loadClaims: "claims:load",
  /**
   * Reports that the screen showed claims of the selected workspace, by the
   * workspace ID and the member IDs of the claimed people: those claims are
   * seen from then on, also after a restart.
   */
  markClaimsSeen: "claims:mark-seen",
  /**
   * Which workspaces of the list hold a claim that the account has not seen
   * (#271): the other workspaces, and the selected one only while its claims
   * load. Their workspace IDs only, never a claim or a user ID.
   */
  getClaimMarks: "claims:get-marks",
  /**
   * The claim marks. The calling frame then receives every later state on
   * `EVENT_CHANNELS.claimMarksChanged`.
   */
  subscribeClaimMarks: "claims:subscribe-marks",
  /**
   * The notices of ownership transfers (#546), each until the person
   * dismisses it: the workspace's name, who the owner is now, and when.
   * Never an ID of the protocol.
   */
  getOwnershipNotices: "ownership-notices:get-state",
  /**
   * The notices of ownership transfers. The calling frame then receives
   * every later state on `EVENT_CHANNELS.ownershipNoticesChanged`.
   */
  subscribeOwnershipNotices: "ownership-notices:subscribe-state",
  /** Dismisses the notices that the renderer showed, by their IDs. */
  dismissOwnershipNotices: "ownership-notices:dismiss",
  /**
   * The notice that a newer version of the application was released (#713),
   * or none. The calling frame then receives every later state on
   * `EVENT_CHANNELS.newVersionChanged`.
   */
  subscribeNewVersion: "new-version:subscribe-state",
  /**
   * Opens the page of the shown version in the system browser. The renderer
   * sends nothing: the main process builds the address.
   */
  openNewVersionPage: "new-version:open-page",
  /**
   * Hides the notice until the next start or a still newer version. The
   * renderer sends nothing.
   */
  dismissNewVersion: "new-version:dismiss",
  /**
   * What the renderer may know of the open project's agent activity: its
   * agents with their owners' names, and its newest runs. Read-only.
   */
  getAgentState: "agents:get-state",
  /**
   * The agent activity. The calling frame then receives every later state
   * on `EVENT_CHANNELS.agentStateChanged`.
   */
  subscribeAgentState: "agents:subscribe-state",
  /**
   * Requests a run of an agent of the open project (#35), by the project
   * ID, the agent ID, the ID of a provider connection of this device, the
   * ID of one of the person's own chat messages, its input, and the ID of
   * the repository that the person chose, one that the account linked on
   * this device, or null for none (#362). Only the agent's owner, on the
   * agent's host device. Sent once; never again on its own.
   */
  requestRun: "agents:request-run",
  /**
   * The outcome of the last run request of a project that the main process
   * keeps (#35), by the project ID, taken once: the chat screen shows it
   * when it opens for that project, so that an answer that came while the
   * screen was not shown is not lost. Waits for a request of that project
   * that is still on its way. No ID crosses.
   */
  takeRunRequestOutcome: "agents:take-run-request-outcome",
  /**
   * Stops a run that this device hosts and that is queued, running, or
   * waiting here for its owner's answer (#35, third part; #42), by the
   * run's ID alone. The main process decides from what it holds whether the
   * run is this device's to stop; the answer is a fixed result.
   */
  stopRun: "agents:stop-run",
  /**
   * Creates an agent in the open project (#294), by the project ID and the
   * agent's name. The main process sends it from this device, which the
   * API makes the agent's host device, as the signed-in account, which
   * owns it. The renderer never names a device, an owner, or a provider.
   */
  createAgent: "agents:create",
  /**
   * What the renderer may know of the commands of the shell tool that run
   * on this device now (#36): a handle, the command's text as the record of
   * the action keeps it, and the start time of each. No field other than
   * the command's text holds a folder, which the agent's own text can; never
   * an agent or a run.
   */
  getShellActivity: "shell:get-state",
  /**
   * The running commands. The calling frame then receives every later state
   * on `EVENT_CHANNELS.shellActivityChanged`.
   */
  subscribeShellActivity: "shell:subscribe-state",
  /**
   * Stops one running command after the person pressed the stop button, by
   * the handle that the state carried: the kill of its process tree is
   * started, not awaited, unless its process has already exited, and its
   * tool call is answered as a stopped command is. A handle that names no
   * running command stops nothing, and the run itself is never cancelled
   * here.
   */
  stopShellCommand: "shell:stop-command",
  /**
   * What the renderer may know of the grants of the open project's agents
   * (#342), from this device's grant records: never an account or a host
   * device.
   */
  getGrantState: "grants:get-state",
  /**
   * The grants of the open project's agents. The calling frame then
   * receives every later state on `EVENT_CHANNELS.grantStateChanged`.
   */
  subscribeGrantState: "grants:subscribe-state",
  /**
   * Reads this device's provider connections (#342), the scopes of
   * `provider.use`: an ID, a kind, and a label each, never a credential.
   */
  listProviderConnections: "grants:list-provider-connections",
  /**
   * Grants one capability on one scope to an agent of the open project
   * (#342). Only the agent's owner, on the agent's host device.
   */
  grantCapability: "grants:grant",
  /** Revokes a grant of an agent of the open project (#342). */
  revokeGrant: "grants:revoke",
  /**
   * Reads the grants of one of the account's agents of the open project
   * that another device hosts (#345), so that the owner can revoke them
   * here: never an account or a host device.
   */
  listAgentGrants: "grants:list-agent-grants",
  /**
   * What the renderer may know of the open project's chat: the newest
   * messages that fit the view's limits, with their authors' names, and the
   * person's messages that are not known to be stored.
   */
  getChatState: "chat:get-state",
  /**
   * The chat state. The calling frame then receives every later state on
   * `EVENT_CHANNELS.chatStateChanged`.
   */
  subscribeChatState: "chat:subscribe-state",
  /** Sends the person's message to the open project's chat. */
  sendChatMessage: "chat:send",
  /** Tries a message that shows as not sent again, by its event ID. */
  retryChatMessage: "chat:retry",
  /** Drops a message that waits or shows as not sent, by its event ID. */
  discardChatMessage: "chat:discard",
  /**
   * Loads the page of chat messages older than the held ones, not again
   * within the backoff after a page did not load.
   */
  loadOlderChatMessages: "chat:load-older",
  /**
   * What the renderer may know of the open project's decisions (#43): the
   * open and the last closed ones, with names instead of member IDs, and how
   * many this device may answer.
   */
  getDecisionState: "decisions:get-state",
  /**
   * The decisions. The calling frame then receives every later state on
   * `EVENT_CHANNELS.decisionStateChanged`.
   */
  subscribeDecisionState: "decisions:subscribe-state",
  /**
   * Answers an open decision of the open project, by the project ID, the
   * decision ID, and a text (#43): only the agent's owner, on the agent's
   * host device. The main process checks all of them before it sends the
   * answer.
   */
  answerDecision: "decisions:answer",
  /**
   * What the renderer may know of the account's devices: the device list,
   * the end of a registration lock in force, and the notices of new devices
   * (#95, D4 and D5b). Never a user ID or a token.
   */
  getDeviceList: "devices:get-state",
  /**
   * The device list state. The calling frame then receives every later state
   * on `EVENT_CHANNELS.deviceListChanged`.
   */
  subscribeDeviceList: "devices:subscribe-state",
  /**
   * Loads the device list again, when the Account screen shows it; not
   * within a few seconds of the last time. The renderer sends nothing.
   */
  loadDeviceList: "devices:load",
  /**
   * Dismisses the notices of new devices that the renderer showed, by the
   * device IDs that they name.
   */
  dismissNewDevices: "devices:dismiss-new-devices",
  /**
   * Revokes another active device of the account's list, by its device ID,
   * as removed or as lost: the main process asks the person to confirm in a
   * native dialog first.
   */
  revokeDevice: "devices:revoke",
  /**
   * Lifts the account's registration lock while the list reports one: the
   * main process asks the person to confirm in a native dialog first. The
   * renderer sends nothing.
   */
  liftRegistrationLock: "devices:lift-lock",
  /**
   * Ends the advice after a revocation as lost, which the device list holds
   * until then. The renderer sends nothing.
   */
  dismissLostDeviceAdvice: "devices:dismiss-advice",
  /**
   * What the renderer may know of this device's AI provider connections
   * (#32): each one's ID, kind, label, registration time, status with the
   * time of the check that decided it, and model, never a credential.
   */
  getProviderConnections: "provider-connections:get-state",
  /**
   * This device's provider connections. The calling frame then receives
   * every later state on `EVENT_CHANNELS.providerConnectionsChanged`.
   */
  subscribeProviderConnections: "provider-connections:subscribe-state",
  /**
   * Registers a provider connection of this device by its kind and label.
   * No credential is sent.
   */
  registerProviderConnection: "provider-connections:register",
  /**
   * Removes a provider connection of this device by its ID; the server
   * revokes its `provider.use` grants.
   */
  removeProviderConnection: "provider-connections:remove",
  /**
   * Checks the stored key of a provider connection of this device against
   * its provider (#32): one request with that key, whose verdict becomes
   * the connection's status. The renderer sends the connection's ID only,
   * and no key crosses in either direction.
   */
  checkProviderConnection: "provider-connections:check",
  /**
   * Stores the API key of a provider connection of this device, encrypted
   * with the system's protection (#33). The renderer sends the key once;
   * no channel ever sends it back.
   */
  saveProviderKey: "provider-connections:save-key",
  /**
   * Changes the model of a provider connection whose key is stored on this
   * device, without the key, to a model of that connection's own kind
   * (#30, #31).
   */
  setProviderModel: "provider-connections:set-model",
  /** Deletes the stored API key of a provider connection of this device. */
  removeProviderKey: "provider-connections:remove-key",
} as const);

/** Channels the main process sends on with `webContents.send`. */
export const EVENT_CHANNELS = Object.freeze({
  /** The new status after every change, to the frames that subscribed. */
  runtimeStatusChanged: "runtime:status-changed",
  /** The mounted repositories after every change, to the frames that subscribed. */
  repositoriesChanged: "repositories:changed",
  /**
   * The open project's registered repositories after changes, at most one
   * every 50 ms, to the frames that subscribed.
   */
  projectRepositoriesChanged: "project-repositories:changed",
  /** The account status after every change, to the frames that subscribed. */
  accountStatusChanged: "account:status-changed",
  /** The connection status after every change, to the frames that subscribed. */
  connectionStatusChanged: "connection:status-changed",
  /** The workspace state after every change, to the frames that subscribed. */
  workspaceStateChanged: "workspaces:state-changed",
  /**
   * The people of the selected workspace after changes, at most one every
   * 50 ms, to the frames that subscribed.
   */
  peopleStateChanged: "people:state-changed",
  /**
   * The live invitations of the selected workspace after changes, at most
   * one every 50 ms, to the frames that subscribed.
   */
  invitationStateChanged: "invitations:state-changed",
  /**
   * The join requests of the selected workspace after changes, at most one
   * every 50 ms, to the frames that subscribed.
   */
  joinRequestStateChanged: "join-requests:state-changed",
  /**
   * The account's own join requests after changes, at most one every
   * 50 ms, to the frames that subscribed.
   */
  ownJoinRequestStateChanged: "own-join-requests:state-changed",
  /**
   * The recent claims of the selected workspace after changes, at most one
   * every 50 ms, to the frames that subscribed.
   */
  claimStateChanged: "claims:state-changed",
  /**
   * The claim marks of the other workspaces after changes, at most one
   * every 50 ms, to the frames that subscribed.
   */
  claimMarksChanged: "claims:marks-changed",
  /**
   * The notices of ownership transfers after changes, at most one every
   * 50 ms, to the frames that subscribed.
   */
  ownershipNoticesChanged: "ownership-notices:state-changed",
  /**
   * The notice of a new version after every change, to the frames that
   * subscribed (#713).
   */
  newVersionChanged: "new-version:state-changed",
  /**
   * The agent activity after changes, at most one every 50 ms, to the
   * frames that subscribed.
   */
  agentStateChanged: "agents:state-changed",
  /**
   * The commands of the shell tool that run on this device, after every
   * start and every end, to the frames that subscribed (#36).
   */
  shellActivityChanged: "shell:state-changed",
  /**
   * The grants of the open project's agents after changes, at most one
   * every 50 ms, to the frames that subscribed (#342).
   */
  grantStateChanged: "grants:state-changed",
  /**
   * The chat state after changes, at most one every 50 ms, to the frames
   * that subscribed.
   */
  chatStateChanged: "chat:state-changed",
  /**
   * The open project's decisions after changes, at most one every 50 ms, to
   * the frames that subscribed (#43).
   */
  decisionStateChanged: "decisions:state-changed",
  /**
   * The device list state after changes, at most one every 50 ms, to the
   * frames that subscribed.
   */
  deviceListChanged: "devices:state-changed",
  /**
   * This device's provider connections after changes, at most one every
   * 50 ms, to the frames that subscribed (#32).
   */
  providerConnectionsChanged: "provider-connections:state-changed",
} as const);

export type InvokeChannel =
  (typeof INVOKE_CHANNELS)[keyof typeof INVOKE_CHANNELS];

export type EventChannel = (typeof EVENT_CHANNELS)[keyof typeof EVENT_CHANNELS];
