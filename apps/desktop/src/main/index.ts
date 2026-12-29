import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  protocol,
  session,
} from "electron";
import { readFile, realpath } from "node:fs/promises";
import path, { join } from "node:path";
import type { DeviceId } from "@mymandev/protocol";
import {
  FORGET_CONFIRMATION,
  forgetConfirmationDetail,
  forgetConfirmationMessage,
  forgetConfirmed,
} from "./account.ts";
import { registerAccountIpc } from "./account-ipc.ts";
import { registerAgentIpc } from "./agent-ipc.ts";
import {
  dialogTimeFormat,
  LIFT_REGISTRATION_LOCK_CONFIRMATION,
  liftRegistrationLockConfirmationMessage,
  liftRegistrationLockConfirmed,
  REMOVE_DEVICE_CONFIRMATION,
  removeDeviceConfirmationMessage,
  removeDeviceConfirmed,
  REVOKE_DEVICE_CONFIRMATIONS,
  revokeDeviceConfirmationMessage,
  revokeDeviceConfirmed,
} from "./account-session.ts";
import { createSystemAccountService } from "./account-system.ts";
import {
  createDevAgentSwitch,
  devAgentSwitchSettings,
} from "./agents/dev-switch.ts";
import { createAnthropicClientFactory } from "./agents/claude-client.ts";
import {
  providerFetchFrom,
  providerSessionFetch,
} from "./agents/provider-request.ts";
import { createClaudeExecutor } from "./agents/claude-executor.ts";
import { createOpenAIClientFactory } from "./agents/codex-client.ts";
import { createCodexExecutor } from "./agents/codex-executor.ts";
import { createRunAnswerPoster } from "./agents/run-answer.ts";
import { createRunContextBuilder } from "./agents/run-context.ts";
import { createRunExecutorRegistry } from "./agents/run-executor.ts";
import { createProviderUseStartCheck } from "./agents/run-start-check.ts";
import { createRunRequests } from "./agents/run-request.ts";
import { createRunSupervisor } from "./agents/run-supervisor.ts";
import { createAgentActivityService } from "./agents/service.ts";
import {
  APP_SCHEME,
  APP_SCHEME_PRIVILEGES,
  createAppProtocolHandler,
} from "./app-protocol.ts";
import { registerChatIpc } from "./chat-ipc.ts";
import { countWaitingMessages, createChatService } from "./chat/service.ts";
import { registerClaimIpc } from "./claim-ipc.ts";
import { registerClaimMarksIpc } from "./claim-marks-ipc.ts";
import { createClaimMarkService } from "./claims/marks.ts";
import { createClaimService } from "./claims/service.ts";
import { createSystemClaimSeenStore } from "./claims/system.ts";
import { closeAfterDrain, closeOnQuit } from "./close-on-quit.ts";
import {
  createSystemConnectionClient,
  followSystemResume,
} from "./connection/system.ts";
import { registerConnectionIpc } from "./connection-ipc.ts";
import { registerCreationIpc } from "./creation-ipc.ts";
import { claimDataFolder } from "./data-folder.ts";
import { registerDecisionIpc } from "./decision-ipc.ts";
import { createDecisionService } from "./decisions/service.ts";
import { registerDeviceIpc } from "./device-ipc.ts";
import { createDeviceListService } from "./devices/service.ts";
import {
  createSessionGuardInstaller,
  installContentsGuards,
} from "./guards.ts";
import { registerRuntimeIpc } from "./ipc.ts";
import { isAppNavigation, resolveRendererUrl } from "./navigation.ts";
import { createSystemNewVersionService } from "./new-version/system.ts";
import { registerNewVersionIpc } from "./new-version-ipc.ts";
import { registerInvitationActionsIpc } from "./invitation-actions-ipc.ts";
import { registerInvitationIpc } from "./invitation-ipc.ts";
import { createInvitationService } from "./invitations/service.ts";
import { registerJoinRequestActionsIpc } from "./join-request-actions-ipc.ts";
import { registerJoinRequestIpc } from "./join-request-ipc.ts";
import { createJoinRequestService } from "./join-requests/service.ts";
import { registerOwnJoinRequestActionsIpc } from "./own-join-request-actions-ipc.ts";
import { registerOwnJoinRequestIpc } from "./own-join-request-ipc.ts";
import { registerOwnershipNoticeIpc } from "./ownership-notice-ipc.ts";
import { createOwnJoinRequestService } from "./own-join-requests/service.ts";
import { registerPeopleActionsIpc } from "./people-actions-ipc.ts";
import { registerPeopleIpc } from "./people-ipc.ts";
import { registerGrantIpc } from "./grant-ipc.ts";
import { createGrantActions } from "./permissions/grant-actions.ts";
import { createPermissionEnforcement } from "./permissions/enforcement.ts";
import { createGrantStore, signedInDevice } from "./permissions/grant-store.ts";
import { createSystemEnforcementRecorder } from "./permissions/file-recorder-system.ts";
import { registerProviderConnectionIpc } from "./provider-connection-ipc.ts";
import { registerRunRequestIpc } from "./run-request-ipc.ts";
import { registerRunStopIpc } from "./run-stop-ipc.ts";
import {
  createAgentCreation,
  registerAgentCreationIpc,
} from "./agent-creation-ipc.ts";
import { createClaudeKeyCheck } from "./provider-connections/claude-check.ts";
import { createCodexKeyCheck } from "./provider-connections/codex-check.ts";
import { createProviderKeyCheckRegistry } from "./provider-connections/key-check.ts";
import { createProviderConnectionService } from "./provider-connections/service.ts";
import { createSystemProviderCheckStore } from "./provider-connections/system.ts";
import {
  createClaudeCredentialLoader,
  createCodexCredentialLoader,
} from "./provider-keys/credential.ts";
import { createSystemProviderKeyStore } from "./provider-keys/system.ts";
import { registerProjectRepositoryIpc } from "./project-repository-ipc.ts";
import { registerRepositoryIpc } from "./repository-ipc.ts";
import {
  LINK_CONFIRMATION,
  linkConfirmationMessage,
  linkConfirmed,
} from "./repository-links/confirmation.ts";
import {
  readFolderIdentity,
  systemLstat,
} from "./repository-links/identity.ts";
import { createProjectRepositoryService } from "./repository-links/service.ts";
import { createSystemRepositoryLinkStore } from "./repository-links/system.ts";
import {
  createSystemGitPushRunner,
  createSystemGitRunner,
  createSystemRepositoryService,
  FOLDER_DIALOG_OPTIONS,
  selectedFolder,
} from "./repository-system.ts";
import { createLocalRuntime } from "./runtime.ts";
import { stopRuntimeOnQuit } from "./runtime-lifecycle.ts";
import { createShellActivity } from "./shell-activity.ts";
import { registerShellActivityIpc } from "./shell-activity-ipc.ts";
import { createSystemShellRunner, endOfRunningKills } from "./shell-process.ts";
import { createGitTools } from "./tools/git-tools.ts";
import {
  createReadTools,
  createSystemReadToolFileSystem,
} from "./tools/read-tools.ts";
import { createRepositoryWalkLister } from "./tools/repository-files.ts";
import { createShellTools } from "./tools/shell-tools.ts";
import {
  createToolDispatcher,
  createToolRegistry,
} from "./tools/tool-dispatcher.ts";
import { createTrackedFilesLister } from "./tools/tracked-files.ts";
import {
  createSystemWriteToolFileSystem,
  createWriteTools,
} from "./tools/write-tools.ts";
import { createMainWindowOptions } from "./window.ts";
import { createWorkspaceService } from "./workspace/service.ts";
import { createOwnershipNoticeService } from "./workspace/ownership-notices.ts";
import { registerWorkspaceIdIpc } from "./workspace-id-ipc.ts";
import {
  askBeforeClosingWithWaitingMessages,
  CLOSE_WITH_WAITING_CONFIRMATION,
  closeProjectWithPage,
  closeWithWaitingConfirmed,
  closeWithWaitingTexts,
  confirmInWindow,
  followQuitRequests,
  LEAVE_WORKSPACE_CONFIRMATION,
  leaveWorkspaceConfirmed,
  leaveWorkspaceTexts,
  registerWorkspaceIpc,
} from "./workspace-ipc.ts";

// The data folder is set first, before anything reads it, and the
// single-instance lock is then taken in it (data-folder.ts). ADR 0014: the
// main process takes the single-instance lock before anything touches the
// device key, so two instances never share one key. A second instance quits
// at once and the first one shows its window.
if (claimDataFolder(app)) {
  start();
} else {
  app.quit();
}

function start(): void {
  // Custom schemes must be registered before the "ready" event.
  protocol.registerSchemesAsPrivileged([APP_SCHEME_PRIVILEGES]);

  const rendererUrl = resolveRendererUrl({
    isPackaged: app.isPackaged,
    devServerUrl: process.env["ELECTRON_RENDERER_URL"],
  });
  const rendererDir = join(import.meta.dirname, "../renderer");
  const preloadPath = join(import.meta.dirname, "../preload/index.cjs");
  let mainWindow: BrowserWindow | undefined;

  // The local runtime starts when the application is ready and stops before
  // it quits. The quit also waits until the commands of Git and of the shell
  // that it kills have ended (`endOfRunningKills`). The handlers are
  // registered before the first window loads, so that the renderer's first
  // call finds them.
  const runtime = createLocalRuntime({
    onError: (message, error) => console.error(message, error),
  });
  runtime.onStatusChange((status) => {
    console.info(`The local runtime is ${status.state}.`);
  });
  registerRuntimeIpc(ipcMain, rendererUrl, runtime);
  stopRuntimeOnQuit(app, runtime, { endOfKills: endOfRunningKills });

  // Every service and IPC registration below that ends at quit is added to
  // this list right after it is created, and closes with the list's one
  // `will-quit` listener in the reverse order (close-on-quit.ts): an IPC
  // registration before its service, and a service before the services that
  // it uses. The listener comes after the runtime's, which holds back the
  // first quit until the runtime has stopped and the commands that this list
  // kills have ended; the list closes in that first `will-quit`, once. A close
  // that throws is reported with fixed text, and the rest still close.
  const closables = closeOnQuit(app, (message, error) =>
    console.error(message, error),
  );

  // Mounted repositories: read with Git and watched, never written. The
  // folder comes from the dialog of the main process, never from the
  // renderer. Watchers stop and Git commands in them are cancelled at quit.
  const repositories = createSystemRepositoryService((message, error) =>
    console.error(message, error),
  );
  registerRepositoryIpc(ipcMain, rendererUrl, repositories, async () => {
    const options = {
      ...FOLDER_DIALOG_OPTIONS,
      properties: [...FOLDER_DIALOG_OPTIONS.properties],
    };
    return selectedFolder(
      mainWindow === undefined
        ? await dialog.showOpenDialog(options)
        : await dialog.showOpenDialog(mainWindow, options),
    );
  });
  // A folder that was replaced at its path may give its watcher no event, so
  // the mounted folders are checked when the person comes back to a window.
  app.on("browser-window-focus", () => {
    void repositories.checkFolders();
  });
  closables.add(repositories);

  // The shell of an agent's run (#36, third slice): the one runner that
  // starts a command of `run_command`, with Node.js's `spawn`, the system's
  // kill of a whole process tree, and this process's environment. It is
  // created here, before the account service, because that service stops
  // local execution when the API revokes this device (ADR 0014) and the
  // runner is what stops: `stopAll` kills the process tree of every command
  // that runs at that moment. It starts nothing until a tool call that the
  // enforcement point allowed.
  //
  // It is in the list of closables, added here like every other entry, so
  // that the quit closes it in the reverse order: after the run supervisor,
  // whose close aborts every execution and whose kill goes out in the same
  // tick. Nothing is therefore left behind without this line; it is here so
  // that "no command outlives the application" holds in the runner's own
  // right, as the owner of the child processes, and not only because another
  // service aborted its runs first. `close` is `stopAll` itself
  // (`shell-process.ts`).
  const shellRunner = createSystemShellRunner();
  closables.add(shellRunner);

  // What a person sees while one of those commands runs (#36, the Project
  // Manager's decision: while a command runs there is a visible indicator
  // and a stop button). The state is its own service, not the runner's: the
  // runner owns the child processes, this owns what may be shown of them and
  // what the stop button reaches. The shell tool reports each command to it
  // and takes it out again when the call is answered, and the stop of one
  // command aborts that command alone, which kills its process tree through
  // the runner's own cancel path and leaves the run and every other command
  // alone. It is registered here, before the first window loads, so that the
  // renderer's first call finds its handler.
  const shellActivity = createShellActivity({ now: () => new Date() });
  closables.add(shellActivity);
  const shellActivityIpc = registerShellActivityIpc(ipcMain, rendererUrl, {
    activity: shellActivity,
  });
  closables.add(shellActivityIpc);

  // The account: the device key, the sign-in, and the device session (ADR
  // 0014). This instance holds the single-instance lock, so no other
  // instance touches the key. The key store needs a ready application, so
  // it is opened and the key is loaded once when the application is ready;
  // until then the status says that the key is loading. The device session
  // is created and refreshed after the load. The sign-in, the sign-out, and
  // the removal start only on the person's action in the renderer. The
  // messages are fixed text, and the key store's errors hold no secret.
  //
  // The provider key store (#33) keeps each provider connection's API key
  // encrypted with `safeStorage` in the `provider-keys` folder of the device
  // key's local data folder, bound to this device and the connection. It
  // touches the disk and `safeStorage` only when a key is stored, checked,
  // read, or deleted, after the application is ready. Every deletion of the
  // device key deletes every provider key file with it; a sign-out keeps
  // them. Its errors are fixed text and never hold a key.
  const providerKeys = createSystemProviderKeyStore((message, error) =>
    console.error(message, error),
  );
  const account = createSystemAccountService({
    focusWindow: () => focusMainWindow(),
    // "This is not me" is confirmed in a native dialog of the main process,
    // like the folder dialog of the repositories. Its detail says what
    // happens to the device at the server in this case (#198).
    confirmForget: async (login, removal) => {
      const options = {
        ...FORGET_CONFIRMATION,
        buttons: [...FORGET_CONFIRMATION.buttons],
        message: forgetConfirmationMessage(login),
        detail: forgetConfirmationDetail(removal),
      };
      return forgetConfirmed(
        mainWindow === undefined
          ? await dialog.showMessageBox(options)
          : await dialog.showMessageBox(mainWindow, options),
      );
    },
    // Removing this device is confirmed the same way.
    confirmRemoveDevice: async (login) => {
      const options = {
        ...REMOVE_DEVICE_CONFIRMATION,
        buttons: [...REMOVE_DEVICE_CONFIRMATION.buttons],
        message: removeDeviceConfirmationMessage(login),
      };
      return removeDeviceConfirmed(
        mainWindow === undefined
          ? await dialog.showMessageBox(options)
          : await dialog.showMessageBox(mainWindow, options),
      );
    },
    // Revoking another device of the account (#95) is confirmed the same
    // way, with the device's label and platform and, for a lost device, the
    // 7-day registration lock that it starts.
    confirmRevokeDevice: async (login, device, reason) => {
      const confirmation = REVOKE_DEVICE_CONFIRMATIONS[reason];
      const options = {
        ...confirmation,
        buttons: [...confirmation.buttons],
        message: revokeDeviceConfirmationMessage(login, device, reason),
      };
      return revokeDeviceConfirmed(
        mainWindow === undefined
          ? await dialog.showMessageBox(options)
          : await dialog.showMessageBox(mainWindow, options),
      );
    },
    // And lifting the registration lock, with the end of the lock in the
    // application's locale and the system's time zone.
    confirmLiftRegistrationLock: async (login, lockedUntil) => {
      const options = {
        ...LIFT_REGISTRATION_LOCK_CONFIRMATION,
        buttons: [...LIFT_REGISTRATION_LOCK_CONFIRMATION.buttons],
        message: liftRegistrationLockConfirmationMessage(
          login,
          lockedUntil,
          dialogTimeFormat(app.getLocale()),
        ),
      };
      return liftRegistrationLockConfirmed(
        mainWindow === undefined
          ? await dialog.showMessageBox(options)
          : await dialog.showMessageBox(mainWindow, options),
      );
    },
    // ADR 0014: a revoked device stops local execution. The local runtime
    // is a placeholder that executes nothing (runtime.ts), so there is
    // nothing to stop; stopping it would only leave it stopped with no way
    // back after the next sign-in. What does execute is the shell of an
    // agent's run (#36, third slice): every command that runs now is killed
    // here, with the whole process tree it started, and its tool call is
    // answered as aborted. The host run supervisor aborts its runs itself,
    // when the account status names no signed-in device or the connection
    // closes.
    stopLocalExecution: () => shellRunner.stopAll(),
    providerKeys,
    onError: (message, error) =>
      error === undefined
        ? console.error(message)
        : console.error(message, error),
  });
  registerAccountIpc(ipcMain, rendererUrl, account);
  closables.add(account);

  // The connection to the cloud API (#26): one WebSocket in the main process
  // while the account reports a signed-in device with a loaded key. The
  // device session signs its challenge, and its close reasons reach the
  // session through the account service, which stops local execution after
  // `device_revoked`. The logs hold fixed text and close codes only, never
  // a frame, a nonce, a signature, or a key. It closes (1000) at quit.
  const connection = createSystemConnectionClient(account, (message) =>
    console.info(message),
  );
  connection.onStatusChange((status) => {
    console.info(
      "reason" in status && status.reason !== undefined
        ? `The connection to the API is ${status.state} (${status.reason}).`
        : `The connection to the API is ${status.state}.`,
    );
  });
  registerConnectionIpc(ipcMain, rendererUrl, connection);
  closables.add(connection);

  // The account's devices and the end of a registration lock in force (#95,
  // D4 and D5b), read over HTTP once the Account screen asked for them and
  // again after the account frames, a reconnect, and the person's device
  // actions, with the notices of new devices from the live frame. It
  // revokes another device of its list or of a notice and lifts a lock
  // that its list reported, through the account service, which confirms
  // each in a native dialog, and it keeps the advice after a revocation as
  // lost until the person dismisses it. It
  // reaches the renderer through its own channels, at most one publish every
  // 50 ms. The logs are fixed text with a failure code at most, never a
  // label or an ID.
  const devices = createDeviceListService({
    account,
    connection,
    log: (message) => console.info(message),
  });
  closables.add(devices);
  const deviceIpc = registerDeviceIpc(ipcMain, rendererUrl, { devices });
  closables.add(deviceIpc);

  // The account's workspaces and the selected one's people and projects
  // (#27, #28), read over HTTP and kept current with the workspace's events.
  // It subscribes to the selected workspace only. The renderer reads its
  // IDs and names and selects a workspace or opens a project over IPC,
  // through the chat service below; the chat and agent services read it in
  // the main process. The logs are fixed text with a failure code at most,
  // never a name or an ID.
  const workspaces = createWorkspaceService({
    account,
    connection,
    log: (message) => console.info(message),
  });
  closables.add(workspaces);

  // The agents and runs of the open project (#28), read over HTTP and kept
  // current with the selected workspace's run events through its own resync
  // gate. It never sends an event. It is created right after the workspace
  // service, so that it sees the first `workspace.subscribed`. The logs are
  // fixed text with a failure code at most, never a name or an ID.
  const agents = createAgentActivityService({
    account,
    connection,
    workspaces,
    log: (message) => console.info(message),
  });
  closables.add(agents);

  // The questions that agent runs ask, and their answers (#43): the open
  // project's decisions, read over HTTP and kept current through their own
  // resync gate, a person's answer, and `runQuestions`, with which the host
  // run supervisor below asks and waits. It is created before the
  // supervisor, so that it closes after it. The logs are fixed text with a
  // failure code at most, never a name, an ID, a question, or an answer.
  const decisions = createDecisionService({
    account,
    connection,
    workspaces,
    agents,
    log: (message) => console.info(message),
  });
  closables.add(decisions);

  // The grant store of the permission enforcement point (#55): the last
  // answer of `GET /grant-records`, usable only while the selected
  // workspace's connection is live and the records were read again since its
  // last `workspace.subscribed`. The host run supervisor below listens to
  // `onGrantsChanged` and re-checks every held action with the enforcement
  // point. The logs are fixed text with a failure code at most, never an ID.
  const grantStore = createGrantStore({
    account,
    connection,
    workspaces,
    log: (message) => console.info(message),
  });
  closables.add(grantStore);

  // The records of the permission enforcement point (#37, first slice:
  // local first, cloud later): every denial and every allowed shell start
  // is appended to a JSON Lines file in the `enforcement-records` folder of
  // the data folder, which the single-instance lock keeps to this instance.
  // The record of a shell start is flushed to disk before the check allows
  // it; when a record cannot be written, the check denies the start
  // (`record_failed`). The files rotate at 2 MiB, and the newest 5 are kept.
  // The recorder touches the disk at the first record only, and it closes,
  // flushing its file, after every service that checks, and only once the
  // microtasks of the quit have drained (`closeAfterDrain`): the tool call
  // or the context walk that the run supervisor's close aborted writes its
  // record two microtask turns later, which a close in the same loop would
  // refuse. The logs are fixed text with a failure code at most, never a
  // record, an ID, or a path.
  const enforcementRecorder = createSystemEnforcementRecorder((message) =>
    console.info(message),
  );
  closables.add(
    closeAfterDrain(enforcementRecorder, (message, error) =>
      console.error(message, error),
    ),
  );

  // The permission enforcement point (#55): every check reads the grant
  // store once, the device session's state, this device's ID from the
  // account status (a signed-in device with a ready key and an API origin),
  // and the wall clock. Its denials and allowed shell starts go to the
  // recorder above.
  const enforcement = createPermissionEnforcement({
    now: () => new Date(),
    grantStore,
    sessionState: () => account.sessionState(),
    thisDevice: () => signedInDevice(account.status()) as DeviceId | null,
    recorder: enforcementRecorder,
  });

  // The development agent switch's settings (#28), read here because the
  // host run supervisor leaves that agent's runs to the switch: null in a
  // packaged build and without MYMANDEV_DEV_AGENT_SWITCH.
  const devAgentSettings = app.isPackaged
    ? null
    : devAgentSwitchSettings(app.isPackaged, process.env, (message) =>
        console.info(message),
      );

  // The agent activity reaches the renderer read-only, with the owners'
  // names resolved in the main process, whether the account owns each agent
  // and may grant it from this device (#342), and the newest runs only, at
  // most one publish every 50 ms. Its waiting publish is cancelled at quit.
  const agentIpc = registerAgentIpc(ipcMain, rendererUrl, {
    agents,
    workspaces,
    account,
  });
  closables.add(agentIpc);

  // Granting and revoking capabilities from the permission screen (#342):
  // the grants of the open project's agents from the grant store's
  // records, this device's provider connections, and the two writes. Only
  // the agent's owner grants, from the agent's host device; the main
  // process compares the host device and never sends it to the renderer.
  // After every grant request, whatever the outcome, the grant store reads
  // its records again (`ownGrantAnswered`). The logs are fixed text, never
  // an ID.
  const grantActions = createGrantActions({
    account,
    agents,
    workspaces,
    grants: grantStore,
    log: (message) => console.info(message),
  });
  closables.add(grantActions);
  const grantIpc = registerGrantIpc(ipcMain, rendererUrl, {
    service: grantActions,
  });
  closables.add(grantIpc);

  // The one `fetch` of every request to an AI provider (#30, #31): the
  // `fetch` of an in-memory Electron session of their own
  // (`PROVIDER_SESSION_PARTITION`, taken from Electron at the first request,
  // once the application is ready), never the default session's, so that no
  // cookie, cache, or HTTP authentication of the default session goes with
  // them. It is Chromium's network stack, which follows the system's proxy
  // settings, as the device session's requests do; `providerFetchFrom`
  // adapts its type, which takes no `URL`. It is built once and shared by
  // the client factory of each provider adapter below, so that there is one
  // session and one way to the providers.
  const providerFetch = providerFetchFrom(
    providerSessionFetch((partition) => session.fromPartition(partition)),
  );

  // The one client factory of the Claude adapter (#30), which holds no key
  // itself: it builds a client for the key of one run, or for the key of
  // one check of the Account screen (#32), with every option of the SDK set
  // in code, over the shared `fetch` above. The client forces on every
  // request that no redirect is followed and that neither credentials nor a
  // cache are used (`PROVIDER_REQUEST_OPTIONS`). There is one such factory
  // per provider, so there is one way to each provider and no second one to
  // harden.
  const claudeClients = createAnthropicClientFactory({
    fetch: providerFetch,
  });

  // The one client factory of the Codex adapter (#31), built as the Claude
  // one is, over the same shared `fetch`: a client for the key of one run,
  // or for the key of one check of the Account screen (#32), every option
  // of the SDK set in code, and `PROVIDER_REQUEST_OPTIONS` on every request.
  const codexClients = createOpenAIClientFactory({
    fetch: providerFetch,
  });

  // Checking a connection's key against its provider (#32, the Project
  // Manager's decision of 2026-12-22), one adapter for each kind: a kind
  // without one here answers `unsupported` and sends nothing. The Claude
  // and the Codex adapters each read the connection's credential with
  // their kind's loader below and send the cheapest request that proves
  // that the provider accepts the key. It is the connection owner's own
  // device-local setup action, not a `provider.use` action, so it asks the
  // enforcement point nothing; it is a request to the provider all the
  // same, so it goes through the client factory of its kind above like a
  // run's requests.
  const checkProviderKey = createProviderKeyCheckRegistry({
    claude: createClaudeKeyCheck({
      credentials: (id) => claudeCredentials(id),
      client: claudeClients,
    }),
    codex: createCodexKeyCheck({
      credentials: (id) => codexCredentials(id),
      client: codexClients,
    }),
  });

  // This device's AI provider connections (#32): the list that the server
  // holds for this device, a status for each from a closed list, and
  // registering and removing one, one write at a time. Only metadata
  // reaches the server. Each connection's API key (#33) is entered on the
  // Account screen once and stored by the provider key store above; no
  // channel sends it back. Its status says what this device knows of the
  // key file and what the provider answered the last time the person
  // checked it; the verdicts are kept in the data folder, so that a status
  // still says something after a restart. A removal that the server
  // confirmed deletes the key file. A removal tells the grant store,
  // because the server revokes the connection's `provider.use` grants. The
  // logs are fixed text, never a label, an ID, or a key.
  const providerConnections = createProviderConnectionService({
    account,
    connection,
    grants: grantStore,
    keys: providerKeys,
    check: checkProviderKey,
    checks: createSystemProviderCheckStore(),
    log: (message) => console.info(message),
  });
  closables.add(providerConnections);
  const providerConnectionIpc = registerProviderConnectionIpc(
    ipcMain,
    rendererUrl,
    { service: providerConnections },
  );
  closables.add(providerConnectionIpc);

  // The open project's registered repositories (#286), read over HTTP and
  // kept current with the selected workspace's repository events through
  // its own resync gate, and the account's links from them to the mounted
  // folders. The links are kept in the local data folder of the device key,
  // which never roams; no path leaves the main process. The resolution of a
  // repository to its folder is for the enforcement point's callers in the
  // main process and has no channel. The logs are fixed text with a failure
  // code at most, never a name, an ID, or a path.
  const projectRepositories = createProjectRepositoryService({
    account,
    connection,
    workspaces,
    mounts: repositories,
    store: createSystemRepositoryLinkStore(),
    // A link inside, or around, another of the account's linked folders is
    // refused (#302). Folders compare without regard to case on Windows and
    // on macOS, whose volumes ignore case by default.
    pathApi: path,
    caseInsensitivePaths:
      process.platform === "win32" || process.platform === "darwin",
    // macOS and Linux can give a disk another number at the next start.
    deviceNumbersChange: process.platform !== "win32",
    // The identity of a linked folder and of its common Git folder, read
    // with `lstat` when it is linked and at each resolution.
    identify: (folders) => readFolderIdentity(systemLstat, folders),
    // A link is confirmed in a native dialog of the main process on the
    // main window, like the folder dialog of the repositories, so that the
    // renderer alone cannot link a folder. The dialog names the registered
    // repository and the folder; the path stays in the main process. The
    // service's signal closes it as a Cancel when the main window closes
    // (below), the device signs out or changes, or the service closes.
    confirmLink: async (request, signal) => {
      const options = {
        ...LINK_CONFIRMATION,
        buttons: [...LINK_CONFIRMATION.buttons],
        message: linkConfirmationMessage(request),
        signal,
      };
      return linkConfirmed(
        mainWindow === undefined
          ? await dialog.showMessageBox(options)
          : await dialog.showMessageBox(mainWindow, options),
      );
    },
    log: (message) => console.info(message),
  });
  closables.add(projectRepositories);
  const projectRepositoryIpc = registerProjectRepositoryIpc(
    ipcMain,
    rendererUrl,
    { service: projectRepositories },
  );
  closables.add(projectRepositoryIpc);
  // The development agent switch (#28): only in an unpackaged build, and
  // only when MYMANDEV_DEV_AGENT_SWITCH holds the agent ID that
  // `db:dev-seed` printed and MYMANDEV_DEV_AGENT_DEVICE the device ID that
  // it was given. It moves that agent's runs as the agent, from its host
  // device, and has no IPC channel, so a packaged build sends nothing. The
  // logs are fixed text with a code at most, never an ID.
  // The host run supervisor below leaves this agent's runs alone.
  if (!app.isPackaged && devAgentSettings !== null) {
    const devSwitch = createDevAgentSwitch({
      settings: devAgentSettings,
      account,
      connection,
      workspaces,
      agents,
      log: (message) => console.info(message),
    });
    closables.add(devSwitch);
  }

  // The tools of a run (#36: the read tools `list_directory` and
  // `read_file`, the five write tools, the four Git tools, wired into
  // the one registry on 2026-12-15, `edit_file` added to it on 2026-12-16,
  // and the shell tool `run_command` on 2026-12-17) and the context of a
  // run (#34), for the Claude and the Codex executor below. They read the
  // repository's folder through the file system functions of `node:fs`, the
  // write tools through the one that can also write, resolve a repository to
  // its folder through the repository links above for each call, and record to
  // the enforcement point's own recorder with the wall clock: every allowed
  // tool call, the action of a write or a commit before it is taken, and
  // every walk of a context's file list (#37, #366). The Git tools get two
  // runners of the same `git`: the one of every other command of the
  // desktop, whose environment allows no protocol at all, and the one of the
  // push alone, which allows a transport (`createSystemGitPushRunner`). The
  // file list of a context asks Git with the first of the two, and walks the
  // folder only where Git cannot be asked: there is no Git repository, or
  // Git cannot be started in the folder. The shell tool gets the one shell
  // runner created above, which the account service's `stopLocalExecution`
  // stops, and the one shell activity, which shows the person the commands
  // that run and carries the stop of one of them. They hold nothing that
  // closes.
  // `enforcement-wiring.test.ts` guards this wiring.
  const readToolFiles = createSystemReadToolFileSystem();
  const writeToolFiles = createSystemWriteToolFileSystem();
  const gitRunner = createSystemGitRunner();
  const toolDispatcher = createToolDispatcher({
    registry: createToolRegistry([
      ...createReadTools({ files: readToolFiles }),
      ...createWriteTools({ files: writeToolFiles }),
      ...createGitTools({
        runner: gitRunner,
        pushRunner: createSystemGitPushRunner(),
        files: readToolFiles,
      }),
      ...createShellTools({
        runner: shellRunner,
        files: readToolFiles,
        activity: shellActivity,
      }),
    ]),
    resolveFolder: (id) => projectRepositories.resolveFolder(id),
    realpath: (folder) => readToolFiles.realpath(folder),
    recorder: enforcementRecorder,
    now: () => new Date(),
  });
  const runContextBuilder = createRunContextBuilder({
    account,
    resolveFolder: (id) => projectRepositories.resolveFolder(id),
    listFiles: createTrackedFilesLister({
      runner: gitRunner,
      files: readToolFiles,
      fallback: createRepositoryWalkLister({ files: readToolFiles }),
    }),
    recorder: enforcementRecorder,
    now: () => new Date(),
  });

  // The API key and the model of a Claude connection for a run (#30, second
  // slice), read from the provider key store at the run's start and again
  // after each question to the agent's owner (#42), only for a connection
  // that the provider connection service lists now as a Claude connection,
  // and only for the device signed in now. A run that starts before that
  // service read its first list waits for it. Nothing caches the key. The
  // key check above reads the same loader, through a call that is
  // made when the person presses the button and never while this starts,
  // because the check needs the service that needs the loader.
  const claudeCredentials = createClaudeCredentialLoader({
    keys: providerKeys,
    deviceId: () => signedInDevice(account.status()),
    connectionKind: (id) => providerConnections.connectionKind(id),
    listKnown: () => providerConnections.listKnown(),
  });

  // The API key and the model of a Codex connection for a run (#31), read
  // the same way, only for a connection that the provider connection
  // service lists now as a Codex connection (`not_codex` otherwise). The
  // Codex key check above reads it as the Claude one reads its own loader,
  // through a call that is made only when the person presses the button.
  const codexCredentials = createCodexCredentialLoader({
    keys: providerKeys,
    deviceId: () => signedInDevice(account.status()),
    connectionKind: (id) => providerConnections.connectionKind(id),
    listKnown: () => providerConnections.listKnown(),
  });

  // The executor of the runs of a Claude connection (#30): it builds the
  // run's context, reads the credential, calls Claude through the official
  // SDK, runs the tools through the dispatcher, and posts the final
  // answer as the agent's chat message through the account service. Every
  // request to Claude is checked with `provider.use`, and every request that
  // carries repository content with `repo.read`, through the supervisor's
  // `check`. Which tools a request offers is decided the same way: before
  // each request the executor asks that `check` once for each of
  // `repo.write`, `git.commit`, and `git.push`, and offers the tools of a
  // capability only while it is granted (decided on 2026-12-15). Its
  // requests go through the one hardened client factory above, which the
  // key check of the Account screen uses too.
  const runAnswerPoster = createRunAnswerPoster(account);
  const claudeExecutor = createClaudeExecutor({
    context: runContextBuilder,
    dispatcher: toolDispatcher,
    credentials: claudeCredentials,
    client: claudeClients,
    postAnswer: runAnswerPoster,
  });

  // The executor of the runs of a Codex connection (#31): the same context
  // builder, the same tool dispatcher with its records, the same checks of
  // `provider.use` and `repo.read`, the same tools by the same rule, and
  // the same answer poster as the Claude executor, over the Codex client
  // factory above. Every request sends `store: false`.
  const codexExecutor = createCodexExecutor({
    context: runContextBuilder,
    dispatcher: toolDispatcher,
    credentials: codexCredentials,
    client: codexClients,
    postAnswer: runAnswerPoster,
  });

  // The host run supervisor (#35, second part): it picks up the open
  // project's runs whose agent this device hosts and runs them with the
  // executor of their provider kind. Production registers the Claude
  // executor (#30) and the Codex executor (#31); a queued run of this device
  // whose provider kind has no executor fails with `no_executor`, and one whose
  // provider connection is not this device's with
  // `provider_connection_missing` (default 5 of 2026-11-24, accepted by
  // the Project Manager on 2026-11-25), a seeded run without one stays queued,
  // and the runs that a restart, a crash, or a lost connection interrupted are
  // reported `failed`. An executor checks each action with the enforcement
  // point, and every change of the grants re-checks the held actions. Before
  // each `queued -> running`, the run's agent must hold `provider.use` on the
  // run's provider connection (D13 of 2026-11-25 on #35 and #55): without a
  // grant the run fails with `provider_use_denied`, and every other denial
  // leaves it queued to be checked again (decision of 2026-11-25). The check
  // is made again once the start is acknowledged, before the executor
  // starts. It is created after every service that its executor uses, so
  // that it closes first at quit and aborts its runs while they still work.
  // Its close only aborts: what an aborted run still does settles in later
  // microtasks, after the other services closed in the same loop. Only the
  // enforcement recorder waits for that (`closeAfterDrain`), so that the
  // record of a tool call or a context walk that the abort ended is still
  // written. A run asks its agent's owner a question with the decision
  // service's `runQuestions` (#42), created above, and waits for the answer
  // in `awaiting_input`, at most `DECISION_LIFETIME_MS` and one minute from
  // the reply that stored the question.
  // `enforcement-wiring.test.ts` guards this wiring. It never touches the
  // runs of the development switch's agent. The logs are fixed text with a
  // code at most, never an ID.
  const runSupervisor = createRunSupervisor({
    account,
    connection,
    agents,
    grants: grantStore,
    executors: createRunExecutorRegistry({
      claude: claudeExecutor,
      codex: codexExecutor,
    }),
    enforcement,
    beforeStart: createProviderUseStartCheck(enforcement),
    questions: decisions.runQuestions,
    reservedAgentIds:
      devAgentSettings === null ? [] : [devAgentSettings.agentId],
    log: (message) => console.info(message),
  });
  closables.add(runSupervisor);
  // Stopping a run on this device from the agent panel (#35, third part):
  // one strict channel with the run ID alone. The supervisor decides from
  // what it holds whether the run is this device's to stop.
  registerRunStopIpc(ipcMain, rendererUrl, { supervisor: runSupervisor });

  // The open project's chat (#27): its history, read over HTTP, its
  // `chat.message.created` events, and the person's messages, sent with the
  // connection's `sendAs`. Messages that wait for the connection stay in
  // memory only. The logs are fixed text with a failure code at most, never
  // a name, an ID, or a message body.
  // The agent activity's list names the agents that wrote messages.
  const chat = createChatService({
    account,
    connection,
    workspaces,
    agents,
    log: (message) => console.info(message),
  });
  closables.add(chat);

  // Every switch of the project or the workspace that the renderer asks for
  // goes through the chat service's `switchProject` and `selectWorkspace`,
  // which answer `waiting` while chat messages wait to be sent, so that the
  // person is asked first.
  // Selecting another workspace also ends the runs at work in the selected
  // one, because the grant store holds the selected workspace's grants only,
  // so a native dialog asks first (the Project Manager's decision of
  // 2026-12-28 on #606).
  registerWorkspaceIpc(ipcMain, rendererUrl, workspaces, chat, {
    runsAtWork: runSupervisor.runsAtWork,
    waitingMessages: () => countWaitingMessages(chat.state().pending),
    accountStatus: account.status,
    confirm: (leaving) =>
      confirmInWindow(mainWindow, async (window) =>
        leaveWorkspaceConfirmed(
          await dialog.showMessageBox(window, {
            ...LEAVE_WORKSPACE_CONFIRMATION,
            buttons: [...LEAVE_WORKSPACE_CONFIRMATION.buttons],
            ...leaveWorkspaceTexts(leaving),
          }),
        ),
      ),
  });
  // Creating a workspace and a project (#95, D7) has one strict channel
  // each, and each sends one write of the allowlist with the account
  // service, once. A new workspace joins the list at once and is selected
  // through the chat service's switch, which never drops waiting messages,
  // unless a run is at work in the selected one, and an uncertain create
  // loads the list again; a new project comes with its workspace event.
  registerCreationIpc(ipcMain, rendererUrl, {
    account,
    workspaces,
    switcher: chat,
    runsAtWork: runSupervisor.runsAtWork,
  });
  // Copying the workspace ID (#95; the Project Manager's decision of
  // 2026-11-13) is the only way to the clipboard: the session denies the
  // renderer's clipboard permissions, and the main process writes the ID of
  // a workspace of the account's list and nothing else. A refused write is
  // reported with a fixed message that names no ID.
  registerWorkspaceIdIpc(ipcMain, rendererUrl, {
    workspaces,
    clipboard,
    onError: (message, error) => console.error(message, error),
  });

  // The selected workspace's people (#95, D3) reach the renderer read-only:
  // member IDs, names, roles, and logins, never a user ID, at most one
  // publish every 50 ms. Its waiting publish is cancelled at quit.
  const peopleIpc = registerPeopleIpc(ipcMain, rendererUrl, { workspaces });
  closables.add(peopleIpc);
  // The people actions (#95, D1) have one strict channel each. Each sends
  // one write of the allowlist with the account service, once, and only for
  // the selected workspace; its membership event then changes the people,
  // and the offer actions reload the workspace.
  registerPeopleActionsIpc(ipcMain, rendererUrl, { account, workspaces });

  // The selected workspace's live invitations (#95, D3), for its owner and
  // admins only, read over HTTP once the screen asked and again after
  // `workspace.subscribed`, a claim, a removal or a leave, a demotion to
  // member, and an invitation action. The API's list holds no invitation
  // code. They reach the renderer with their creators' names resolved in the
  // main process, at most one publish every 50 ms. The logs are fixed text
  // with a failure code at most.
  const invitations = createInvitationService({
    account,
    connection,
    workspaces,
    log: (message) => console.info(message),
  });
  closables.add(invitations);
  const invitationIpc = registerInvitationIpc(ipcMain, rendererUrl, {
    invitations,
    workspaces,
  });
  closables.add(invitationIpc);

  // The selected workspace's join requests (#95, D3), for its owner and
  // admins only: the pending requests and the blocks in force, read over
  // HTTP once the screen asked and again after `workspace.subscribed`, a
  // claim, a removal or a leave, and a decision, and kept current with the
  // join request events in between, which a member's device ignores. A
  // pending request leaves the list at its expiry. They reach the renderer
  // with the pause from the workspace's view, at most one publish every
  // 50 ms. The logs are fixed text with a failure code at most.
  const joinRequests = createJoinRequestService({
    account,
    connection,
    workspaces,
    log: (message) => console.info(message),
  });
  closables.add(joinRequests);
  const joinRequestIpc = registerJoinRequestIpc(ipcMain, rendererUrl, {
    joinRequests,
  });
  closables.add(joinRequestIpc);
  // The join request actions (#95, D1) have one strict channel each, and
  // each is sent once, only for the selected workspace. A decision loads
  // the join requests again, and a pause or a resume the workspace's view.
  registerJoinRequestActionsIpc(ipcMain, rendererUrl, {
    account,
    workspaces,
    joinRequests,
  });

  // The account's own join requests (#95, D3), as their requester sees
  // them: each with the ID of the workspace that it asks to join, the
  // requested name, its times, and how it ended, read over HTTP once the
  // screen asked and again after a sign-in, a reconnect,
  // `account.join_request_decided`, an action, and a preview or an accept of
  // an invitation code that answers `already_member`. A pending request
  // becomes `expired` at its expiry and stays. They reach the renderer at
  // most once every 50 ms. The logs are fixed text with a failure code at
  // most.
  const ownJoinRequests = createOwnJoinRequestService({
    account,
    connection,
    log: (message) => console.info(message),
  });
  closables.add(ownJoinRequests);
  const ownJoinRequestIpc = registerOwnJoinRequestIpc(ipcMain, rendererUrl, {
    ownJoinRequests,
  });
  closables.add(ownJoinRequestIpc);
  // The requester's actions (#95, D1) have one strict channel each, and
  // each is sent once. A create takes the account's display name when the
  // screen gives none. Both load the own join requests again, and a create
  // that answers that the account is a member already the workspace list.
  registerOwnJoinRequestActionsIpc(ipcMain, rendererUrl, {
    account,
    ownJoinRequests,
    workspaces,
  });

  // The invitation actions (#95, D1 and D2) have one strict channel each,
  // and each is sent once. The code of a new invitation goes to the
  // renderer once, in the answer of the create, and a pasted code goes on
  // in the body of a preview or an accept only: the main process never
  // keeps, logs, or publishes either. An accept loads the workspace list
  // again, as does an answer that the account is a member already, which
  // loads the own join requests again too.
  registerInvitationActionsIpc(ipcMain, rendererUrl, {
    account,
    workspaces,
    invitations,
    ownJoinRequests,
  });

  // The selected workspace's recent claims (#95, D8), for its owner and
  // admins only, read over HTTP once the role allows it and again after
  // `workspace.subscribed` and a claim, also while the people screen is
  // closed, so that the sidebar marks unseen claims. The claims that the
  // account has seen in each workspace are kept in the data folder, as IDs
  // only, so that a claim made while the application was closed is new at
  // the next start. They reach the renderer at most once
  // every 50 ms. The logs are fixed text with a failure code at most.
  const claims = createClaimService({
    account,
    connection,
    workspaces,
    seen: createSystemClaimSeenStore(),
    log: (message) => console.info(message),
  });
  closables.add(claims);
  const claimIpc = registerClaimIpc(ipcMain, rendererUrl, { claims });
  closables.add(claimIpc);

  // The unseen claims of the other workspaces (#271): after each answer of
  // the workspace list, the recent claims of each other workspace where the
  // list names the account's own person as the owner or an admin are read
  // once, one at a time and at most one a second, and compared with the
  // seen claims of the claim service. Only the IDs of the workspaces with an unseen claim reach the
  // renderer, at most once every 50 ms.
  const claimMarks = createClaimMarkService({
    account,
    connection,
    workspaces,
    claims,
    log: (message) => console.info(message),
  });
  closables.add(claimMarks);
  const claimMarksIpc = registerClaimMarksIpc(ipcMain, rendererUrl, {
    marks: claimMarks,
  });
  closables.add(claimMarksIpc);

  // The notices of ownership transfers (#546): both people of a transfer
  // see who owns the workspace now, until they dismiss it. The former
  // owner's notice names the new owner, whose name is read once when the
  // workspace is not the selected one. Names reach the renderer, never an
  // ID, at most once every 50 ms. The logs are fixed text with a failure
  // code at most.
  const ownershipNotices = createOwnershipNoticeService({
    account,
    connection,
    workspaces,
    log: (message) => console.info(message),
  });
  closables.add(ownershipNotices);
  const ownershipNoticeIpc = registerOwnershipNoticeIpc(ipcMain, rendererUrl, {
    notices: ownershipNotices,
  });
  closables.add(ownershipNoticeIpc);

  // The notice of a new version (#713; ADR 0017, decision 5): the packaged
  // application asks GitHub for the latest release shortly after the start
  // and then every 24 hours, without an account and without the installed
  // version. It downloads and installs nothing. The renderer learns the two
  // version numbers only, and the main process opens the release's page. A
  // failed check is not logged.
  const newVersion = createSystemNewVersionService();
  closables.add(newVersion);
  const newVersionIpc = registerNewVersionIpc(ipcMain, rendererUrl, {
    newVersion,
  });
  closables.add(newVersionIpc);

  // The chat reaches the renderer with the authors' names resolved in the
  // main process, within the view's limits and text budget, at most one
  // publish every 50 ms. Its waiting publish is cancelled at quit.
  const chatIpc = registerChatIpc(ipcMain, rendererUrl, {
    chat,
    workspaces,
    agents,
  });
  closables.add(chatIpc);

  // The open project's decisions reach the renderer with the names, the
  // repository, and the message that the other services hold, and one strict
  // channel answers a decision (#43): only the agent's owner, on the agent's
  // host device, which the service checks before anything is sent. Its
  // waiting publish is cancelled at quit.
  const decisionIpc = registerDecisionIpc(ipcMain, rendererUrl, {
    decisions,
    agents,
    workspaces,
    chat,
    repositories: projectRepositories,
    account,
  });
  closables.add(decisionIpc);

  // Requesting a run from the project chat (#35): one strict channel, and
  // one write of the allowlist, sent once and never again on its own. Only
  // the agent's owner, on the agent's host device, with one of the person's
  // own messages and one of this device's provider connections, and the
  // repository that the person chose, one linked on this device, or none
  // (#362); the main process checks each before anything is sent. The new
  // run shows through the agent activity. The logs are fixed text, never an
  // ID.
  const runRequests = createRunRequests({
    account,
    agents,
    chat,
    workspaces,
    providerConnections,
    repositories: projectRepositories,
    log: (message) => console.info(message),
  });
  closables.add(runRequests);
  registerRunRequestIpc(ipcMain, rendererUrl, { service: runRequests });

  // Creating an agent from the agent panel (#294): one strict channel, and
  // one write of the allowlist with the name only, sent once and never
  // again on its own. The API makes this device the agent's host device and
  // the signed-in account its owner; the renderer chooses neither. The new
  // agent shows through the agent activity. The logs are fixed text, never
  // an ID or a name.
  const agentCreation = createAgentCreation({
    account,
    agents,
    workspaces,
    log: (message) => console.info(message),
  });
  closables.add(agentCreation);
  registerAgentCreationIpc(ipcMain, rendererUrl, { creation: agentCreation });

  // A quit, for example with Cmd+Q on macOS, closes the window first. When
  // the person confirms closing it with waiting chat messages, the quit is
  // carried out once the window has closed, because the held close ended it.
  const quits = followQuitRequests(app);

  function showMainWindow(): void {
    if (mainWindow !== undefined) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
      return;
    }
    const window = new BrowserWindow(
      createMainWindowOptions(preloadPath, app.isPackaged),
    );
    mainWindow = window;
    window.once("ready-to-show", () => window.show());
    // The open project closes with the page that opened it: when a new
    // document commits, also on a reload, when the page fails to load, when
    // the render process is gone, and when the window closes.
    closeProjectWithPage(window, workspaces);
    // Closing the window while chat messages wait to be sent asks first, in
    // a native dialog (the Project Manager's decision of 2026-11-06 on #27).
    askBeforeClosingWithWaitingMessages(
      window,
      () => countWaitingMessages(chat.state().pending),
      async (waiting) =>
        closeWithWaitingConfirmed(
          await dialog.showMessageBox(window, {
            ...CLOSE_WITH_WAITING_CONFIRMATION,
            buttons: [...CLOSE_WITH_WAITING_CONFIRMATION.buttons],
            ...closeWithWaitingTexts(waiting),
          }),
        ),
      quits,
    );
    window.on("closed", () => {
      mainWindow = undefined;
      // A link's confirmation belongs to this window: it ends as a Cancel,
      // so that a dialog that never settles does not hold the next link.
      projectRepositories.cancelConfirmation();
    });
    window.loadURL(rendererUrl).catch((error: unknown) => {
      console.error("The application window failed to load.", error);
    });
  }

  // ADR 0014, "Sign-in", step 6: after the browser posted to the sign-in
  // listener, the window comes to the front so that the person sees the
  // result. On macOS the application must also become the active one.
  function focusMainWindow(): void {
    if (!app.isReady()) {
      return;
    }
    showMainWindow();
    if (process.platform === "darwin") {
      app.focus({ steal: true });
    }
  }

  // Every session, including partitions that later code creates.
  const guardSession = createSessionGuardInstaller();
  app.on("session-created", guardSession);

  // Every web contents, including windows that later code creates.
  app.on("web-contents-created", (_event, contents) => {
    installContentsGuards(contents, (url) => isAppNavigation(url, rendererUrl));
  });

  app.on("second-instance", () => {
    if (app.isReady()) {
      showMainWindow();
    }
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  app
    .whenReady()
    .then(() => {
      guardSession(session.defaultSession);
      protocol.handle(
        APP_SCHEME,
        createAppProtocolHandler(rendererDir, { readFile, realpath }),
      );
      void runtime.start();
      // The key is loaded before anything uses it; the device session then
      // refreshes, which retries a pending removal or sign-out report.
      void account.initialize();
      followSystemResume(account, connection);
      showMainWindow();
      app.on("activate", showMainWindow);
      newVersion.start();
    })
    .catch((error: unknown) => {
      console.error("The application failed to start.", error);
      app.exit(1);
    });
}
