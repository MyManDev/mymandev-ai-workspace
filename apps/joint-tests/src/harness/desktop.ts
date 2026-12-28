import { ORIGIN } from "@mymandev/api/src/auth/device-test-support.ts";
import {
  type AccountService,
  createAccountService,
} from "@mymandev/desktop/src/main/account.ts";
import {
  type AgentCreation,
  createAgentCreation,
} from "@mymandev/desktop/src/main/agent-creation-ipc.ts";
import {
  createRunAnswerPoster,
  type RunAnswerPoster,
} from "@mymandev/desktop/src/main/agents/run-answer.ts";
import {
  createRunExecutorRegistry,
  type RunExecutor,
} from "@mymandev/desktop/src/main/agents/run-executor.ts";
import {
  createRunRequests,
  type RunRequestService,
} from "@mymandev/desktop/src/main/agents/run-request.ts";
import { createProviderUseStartCheck } from "@mymandev/desktop/src/main/agents/run-start-check.ts";
import {
  createRunSupervisor,
  type RunSupervisor,
} from "@mymandev/desktop/src/main/agents/run-supervisor.ts";
import {
  type AgentActivityService,
  createAgentActivityService,
} from "@mymandev/desktop/src/main/agents/service.ts";
import {
  type ChatService,
  countWaitingMessages,
  createChatService,
} from "@mymandev/desktop/src/main/chat/service.ts";
import {
  type ConnectionClient,
  createConnectionClient,
} from "@mymandev/desktop/src/main/connection/client.ts";
import {
  type CreationActions,
  createCreationActions,
} from "@mymandev/desktop/src/main/creation-ipc.ts";
import {
  createDecisionService,
  type DecisionService,
} from "@mymandev/desktop/src/main/decisions/service.ts";
import {
  createDeviceKeyStore,
  type SystemKeyProtection,
} from "@mymandev/desktop/src/main/device-key/store.ts";
import { createDeviceRecordStore } from "@mymandev/desktop/src/main/device-record.ts";
import {
  createDeviceListService,
  type DeviceListService,
} from "@mymandev/desktop/src/main/devices/service.ts";
import {
  createInvitationActions,
  type InvitationActions,
} from "@mymandev/desktop/src/main/invitation-actions-ipc.ts";
import {
  createInvitationService,
  type InvitationService,
} from "@mymandev/desktop/src/main/invitations/service.ts";
import {
  createJoinRequestActions,
  type JoinRequestActions,
} from "@mymandev/desktop/src/main/join-request-actions-ipc.ts";
import {
  createJoinRequestService,
  type JoinRequestService,
} from "@mymandev/desktop/src/main/join-requests/service.ts";
import {
  createOwnJoinRequestActions,
  type OwnJoinRequestActions,
} from "@mymandev/desktop/src/main/own-join-request-actions-ipc.ts";
import {
  createOwnJoinRequestService,
  type OwnJoinRequestService,
} from "@mymandev/desktop/src/main/own-join-requests/service.ts";
import {
  createPeopleActions,
  type PeopleActions,
} from "@mymandev/desktop/src/main/people-actions-ipc.ts";
import { createPermissionEnforcement } from "@mymandev/desktop/src/main/permissions/enforcement.ts";
import {
  createGrantActions,
  type GrantActionsService,
} from "@mymandev/desktop/src/main/permissions/grant-actions.ts";
import {
  createGrantStore,
  signedInDevice,
} from "@mymandev/desktop/src/main/permissions/grant-store.ts";
import { createMemoryEnforcementRecorder } from "@mymandev/desktop/src/main/permissions/memory-recorder.ts";
import {
  createProviderConnectionService,
  type ProviderConnectionService,
} from "@mymandev/desktop/src/main/provider-connections/service.ts";
import { deletingProviderKeys } from "@mymandev/desktop/src/main/provider-keys/device-removal.ts";
import { createProviderKeyStore } from "@mymandev/desktop/src/main/provider-keys/store.ts";
import { createSessionNotesStore } from "@mymandev/desktop/src/main/session/session-notes.ts";
import { createDeviceSession } from "@mymandev/desktop/src/main/session/session.ts";
import { createSignOutMarkerStore } from "@mymandev/desktop/src/main/session/sign-out-marker.ts";
import { createSignInFlow } from "@mymandev/desktop/src/main/sign-in/flow.ts";
import { createRegistrationMarkerStore } from "@mymandev/desktop/src/main/sign-in/registration-marker.ts";
import {
  createWorkspaceActions,
  type WorkspaceActions,
} from "@mymandev/desktop/src/main/workspace-ipc.ts";
import {
  createWorkspaceService,
  type WorkspaceService,
} from "@mymandev/desktop/src/main/workspace/service.ts";
import type { DeviceId } from "@mymandev/protocol";
import type { SharedClock } from "./clock.ts";
import type { Network } from "./network.ts";

export interface DesktopOptions {
  /** The folder with the application's files, which outlives a restart. */
  readonly folder: string;
  readonly network: Network;
  readonly systemProtection: SystemKeyProtection;
  /** Works on the agent runs in the place of a provider's executor. */
  readonly executor: (postAnswer: RunAnswerPoster) => RunExecutor;
  readonly clock: SharedClock;
  readonly openBrowser: (url: string) => Promise<void>;
}

/** The main-process services of one start of the application. */
export interface Desktop {
  readonly account: AccountService;
  readonly connection: ConnectionClient;
  readonly devices: DeviceListService;
  readonly workspaces: WorkspaceService;
  readonly agents: AgentActivityService;
  readonly decisions: DecisionService;
  readonly grants: GrantActionsService;
  readonly grantsUsable: () => boolean;
  readonly providerConnections: ProviderConnectionService;
  readonly supervisor: RunSupervisor;
  readonly chat: ChatService;
  readonly invitations: InvitationService;
  readonly joinRequests: JoinRequestService;
  readonly ownJoinRequests: OwnJoinRequestService;
  readonly runRequests: RunRequestService;
  readonly agentCreation: AgentCreation;
  /** What the person does on the screens, by the screen's name. */
  readonly actions: Readonly<{
    workspaces: WorkspaceActions;
    creation: CreationActions;
    people: PeopleActions;
    invitations: InvitationActions;
    joinRequests: JoinRequestActions;
    ownJoinRequests: OwnJoinRequestActions;
  }>;
  /** What `powerMonitor` tells the application when the system wakes up. */
  readonly systemResumed: () => void;
  /** Closes every service, the last created first, as a quit does. */
  readonly quit: () => Promise<void>;
  /** The state and the last log lines, for the message of a failed wait. */
  readonly describe: () => string;
}

/**
 * Starts the application's main-process services as `main/index.ts` of the
 * desktop does, in its order, without Electron: the network, the system's
 * key protection, the browser, and the native dialogs come from the test.
 * The parts that never talk to the server, such as the repositories and the
 * tools of an agent, are left out.
 */
export async function startDesktop(options: DesktopOptions): Promise<Desktop> {
  const { folder, network, systemProtection, clock } = options;
  const { platform } = process;
  const apiOrigin = { ok: true, origin: ORIGIN } as const;
  const logs: string[] = [];
  const log = (message: string) => {
    logs.push(message);
  };
  const closables: { close: () => void }[] = [];
  function closing<T extends { close: () => void }>(service: T): T {
    closables.push(service);
    return service;
  }

  const providerKeys = createProviderKeyStore({
    folder: () => folder,
    platform,
    systemProtection,
    onError: log,
  });
  const account = closing(
    createAccountService({
      apiOrigin,
      openSystem: () => {
        const keyStore = deletingProviderKeys(
          createDeviceKeyStore({
            folder,
            platform,
            systemProtection,
            onError: log,
          }),
          providerKeys,
          log,
        );
        const deviceRecords = createDeviceRecordStore({ folder, platform });
        const registrationMarkers = createRegistrationMarkerStore({
          folder,
          platform,
        });
        return {
          keyStore,
          deviceRecords,
          registrationMarkers,
          createFlow: () =>
            createSignInFlow({
              apiOrigin,
              keyStore,
              deviceRecords,
              registrationMarkers,
              providerKeys,
              platform,
              fetch: network.fetch,
              wallClock: clock.now,
              onError: log,
              openExternal: async (url) => {
                // The browser is another program: the desktop does not wait
                // for it, and learns of a failure from its listener only.
                options
                  .openBrowser(url)
                  .catch((error: unknown) => log(`browser: ${String(error)}`));
                return true;
              },
            }),
          createSession: () =>
            createDeviceSession({
              apiOrigin,
              keyStore,
              deviceRecords,
              signOutMarkers: createSignOutMarkerStore({ folder, platform }),
              sessionNotes: createSessionNotesStore({ folder, platform }),
              fetch: network.fetch,
              wallClock: clock.now,
              onError: log,
            }),
        };
      },
      focusWindow: () => {},
      // The person confirms every native dialog.
      confirmForget: async () => true,
      confirmRemoveDevice: async () => true,
      confirmRevokeDevice: async () => true,
      confirmLiftRegistrationLock: async () => true,
      now: clock.now,
      onError: log,
    }),
  );
  const connection = closing(
    createConnectionClient({
      apiOrigin,
      account,
      openSocket: network.openSocket,
      wallClock: clock.now,
      log,
    }),
  );
  const devices = closing(
    createDeviceListService({ account, connection, log }),
  );
  const workspaces = closing(
    createWorkspaceService({ account, connection, log }),
  );
  const agents = closing(
    createAgentActivityService({ account, connection, workspaces, log }),
  );
  const decisions = closing(
    createDecisionService({
      account,
      connection,
      workspaces,
      agents,
      clock: clock.now,
      log,
    }),
  );
  const grantStore = closing(
    createGrantStore({
      account,
      connection,
      workspaces,
      wallClock: clock.now,
      log,
    }),
  );
  const enforcement = createPermissionEnforcement({
    now: () => new Date(clock.now()),
    grantStore,
    sessionState: () => account.sessionState(),
    thisDevice: () => signedInDevice(account.status()) as DeviceId | null,
    recorder: createMemoryEnforcementRecorder(),
  });
  const grants = closing(
    createGrantActions({
      account,
      agents,
      workspaces,
      grants: grantStore,
      wallClock: clock.now,
      log,
    }),
  );
  const providerConnections = closing(
    createProviderConnectionService({
      account,
      connection,
      grants: grantStore,
      keys: providerKeys,
      clock: () => new Date(clock.now()),
      log,
    }),
  );
  const supervisor = closing(
    createRunSupervisor({
      account,
      connection,
      agents,
      grants: grantStore,
      executors: createRunExecutorRegistry({
        claude: options.executor(createRunAnswerPoster(account)),
      }),
      enforcement,
      beforeStart: createProviderUseStartCheck(enforcement),
      questions: decisions.runQuestions,
      wallClock: clock.now,
      log,
    }),
  );
  const chat = closing(
    createChatService({
      account,
      connection,
      workspaces,
      agents,
      wallClock: clock.now,
      log,
    }),
  );
  const invitations = closing(
    createInvitationService({ account, connection, workspaces, log }),
  );
  const joinRequests = closing(
    createJoinRequestService({
      account,
      connection,
      workspaces,
      clock: clock.now,
      log,
    }),
  );
  const ownJoinRequests = closing(
    createOwnJoinRequestService({
      account,
      connection,
      clock: clock.now,
      log,
    }),
  );
  const runRequests = closing(
    createRunRequests({
      account,
      agents,
      chat,
      workspaces,
      providerConnections,
      // The runs of the joint tests work without a repository.
      repositories: {
        state: () => ({
          revision: 0,
          status: "no_project",
          workspaceId: null,
          projectId: null,
          links: "ready",
          repositories: [],
        }),
      },
      now: clock.now,
      log,
    }),
  );
  const agentCreation = closing(
    createAgentCreation({ account, agents, workspaces, log }),
  );

  await account.initialize();

  return {
    account,
    connection,
    devices,
    workspaces,
    agents,
    decisions,
    grants,
    grantsUsable: () => grantStore.read().usable,
    providerConnections,
    supervisor,
    chat,
    invitations,
    joinRequests,
    ownJoinRequests,
    runRequests,
    agentCreation,
    actions: {
      workspaces: createWorkspaceActions(workspaces, chat, {
        runsAtWork: supervisor.runsAtWork,
        waitingMessages: () => countWaitingMessages(chat.state().pending),
        accountStatus: account.status,
        // No scenario leaves a workspace while a run is at work there, so a
        // question is a failure and gets no answer.
        confirm: () =>
          Promise.reject(new Error("the switch asked about runs at work")),
      }),
      creation: createCreationActions({
        account,
        workspaces,
        switcher: chat,
        runsAtWork: supervisor.runsAtWork,
      }),
      people: createPeopleActions({ account, workspaces }),
      invitations: createInvitationActions({
        account,
        workspaces,
        invitations,
        ownJoinRequests,
      }),
      joinRequests: createJoinRequestActions({
        account,
        workspaces,
        joinRequests,
      }),
      ownJoinRequests: createOwnJoinRequestActions({
        account,
        ownJoinRequests,
        workspaces,
      }),
    },
    systemResumed: () => {
      account.systemResumed();
      connection.systemResumed();
    },
    quit: async () => {
      for (const service of closables.splice(0).reverse()) {
        service.close();
      }
    },
    describe: () =>
      JSON.stringify({
        account: account.status(),
        connection: connection.status(),
        logs: logs.slice(-8),
      }),
  };
}
