import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type Dispatch,
} from "react";
import type {
  AccountBridge,
  AgentBridge,
  ChatBridge,
  ClaimMarksBridge,
  ClaimsBridge,
  ConnectionBridge,
  DecisionBridge,
  DeviceListBridge,
  GrantBridge,
  InvitationActionsBridge,
  InvitationsBridge,
  JoinRequestActionsBridge,
  JoinRequestsBridge,
  OwnJoinRequestActionsBridge,
  OwnJoinRequestsBridge,
  NewVersionBridge,
  OwnershipNoticesBridge,
  PeopleActionsBridge,
  PeopleBridge,
  ProjectRepositoriesBridge,
  ProviderConnectionsBridge,
  RepositoryBridge,
  RuntimeBridge,
  ShellBridge,
  WorkspaceBridge,
} from "../shared/desktop-bridge.ts";
import type {
  ClaimMarksView,
  ClaimsView,
  DecisionsView,
  WorkspaceView,
} from "../shared/ipc-contract.ts";
import { PRODUCT_NAME } from "../shared/product.ts";
import { AccountScreen } from "./AccountScreen.tsx";
import {
  RunningCommandsIndicator,
  useHeldAgentCreateForms,
  useHeldRunStops,
} from "./AgentPanel.tsx";
import {
  initialAccountView,
  signInMustWait,
  signInRetryAt,
  signInRetryReading,
  watchSignInRetry,
  type AccountView,
} from "./account-view.ts";
import { CHAT_TITLE_ID, ChatScreen } from "./ChatScreen.tsx";
import { createChatDrafts, type ChatDrafts } from "./chat-view.ts";
import {
  type ClaimMarksScreenView,
  followClaimMarks,
  initialClaimMarksView,
  markedWorkspaces,
} from "./claim-marks-view.ts";
import { hasUnseenClaims, isShellDialogOpen } from "./claims-view.ts";
import {
  CreateDialogBox,
  HOME_TITLE_ID,
  useCreation,
  type CreationControls,
} from "./Creation.tsx";
import { createdOpenPaths } from "./creation-view.ts";
import {
  DecisionsScreen,
  useHeldDecisions,
  type HeldDecisions,
} from "./DecisionsScreen.tsx";
import { decisionsWaitingForMe } from "./decisions-view.ts";
import {
  CONNECTION_ACTION_LABELS,
  CONNECTION_STATUS_TEXT_ID,
  createDeviceRemoval,
  createReconnector,
  describeConnectionView,
  focusesStatus,
  IDLE_DEVICE_REMOVAL,
  initialConnectionView,
  isConnected,
  type ConnectionAction,
  type ConnectionView,
  type DeviceRemovalView,
} from "./connection-status.ts";
import {
  useHeldDeviceActions,
  type HeldDeviceActions,
} from "./DevicesSection.tsx";
import { describeHome, type HomeView } from "./home-view.ts";
import {
  JoinScreen,
  useHeldJoinActions,
  useHeldJoinInvitation,
  type HeldJoinActions,
} from "./JoinScreen.tsx";
import {
  ProjectNav,
  WorkspaceNav,
  type WorkspaceSidebar,
} from "./Navigation.tsx";
import { NewVersionNotice } from "./NewVersionNotice.tsx";
import { OwnershipNotices } from "./OwnershipNotices.tsx";
import {
  PeopleScreen,
  useHeldPeople,
  useHeldPeopleActions,
  type HeldPeopleActions,
} from "./PeopleScreen.tsx";
import { watchClockReads } from "./people-actions-view.ts";
import {
  useHeldGrantActions,
  type HeldGrantActions,
} from "./PermissionGrants.tsx";
import { ProjectPanel } from "./ProjectPanel.tsx";
import {
  useHeldProviderConnectionActions,
  type HeldProviderConnectionActions,
} from "./ProviderConnectionsSection.tsx";
import { useClaimsScreen } from "./RecentClaims.tsx";
import { PermissionsScreen, TasksScreen } from "./ProjectScreens.tsx";
import {
  describeRuntimeView,
  initialRuntimeView,
  type RuntimeView,
} from "./runtime-status.ts";
import {
  followScreenKeys,
  holdScreenStart,
  keepScreenPlace,
  screenScroller,
  screenStart,
  scrollScreen,
} from "./screen-scroll.ts";
import {
  createShellState,
  HOME_VIEW,
  isProjectView,
  openProject,
  shellReducer,
  type ShellAction,
  type ShellView,
} from "./screens.ts";
import { SwitchQuestionDialog } from "./SwitchQuestion.tsx";
import {
  createHomeSignInStart,
  createWorkspaceSidebar,
  homeCaseForView,
  homeSignIn,
  IDLE_HOME_SIGN_IN_START,
  initialWorkspacePanelView,
  noDeviceSignedIn,
  type HomeSignIn,
  type HomeSignInStartView,
  type SwitchQuestion,
} from "./workspace-view.ts";
import {
  AboutScreen,
  HomeScreen,
  showAccountScreen,
  type FocusAfterShow,
} from "./WorkspaceScreens.tsx";

export interface AppProps {
  /** The Electron version from the preload script; undefined outside Electron. */
  /** The version and the commit of the build, for the About screen. */
  readonly appVersion?: string | undefined;
  readonly electronVersion?: string | undefined;
  /** The local runtime from the preload script; undefined outside Electron. */
  readonly runtime?: RuntimeBridge | undefined;
  /** The mounted repositories from the preload script; undefined outside Electron. */
  readonly repositories?: RepositoryBridge | undefined;
  /**
   * The open project's registered repositories and their links, from the
   * preload script; undefined outside Electron.
   */
  readonly projectRepositories?: ProjectRepositoriesBridge | undefined;
  /** The sign-in of this installation from the preload script; undefined outside Electron. */
  readonly account?: AccountBridge | undefined;
  /** The connection to the cloud API from the preload script; undefined outside Electron. */
  readonly connection?: ConnectionBridge | undefined;
  /** The account's workspaces from the preload script; undefined outside Electron. */
  readonly workspaces?: WorkspaceBridge | undefined;
  /** The selected workspace's people from the preload script; undefined outside Electron. */
  readonly people?: PeopleBridge | undefined;
  /** The people actions from the preload script; undefined outside Electron. */
  readonly peopleActions?: PeopleActionsBridge | undefined;
  /** The selected workspace's live invitations from the preload script; undefined outside Electron. */
  readonly invitations?: InvitationsBridge | undefined;
  /** The invitation actions from the preload script; undefined outside Electron. */
  readonly invitationActions?: InvitationActionsBridge | undefined;
  /** The selected workspace's join requests from the preload script; undefined outside Electron. */
  readonly joinRequests?: JoinRequestsBridge | undefined;
  /** The join request actions from the preload script; undefined outside Electron. */
  readonly joinRequestActions?: JoinRequestActionsBridge | undefined;
  /** The selected workspace's recent claims from the preload script; undefined outside Electron. */
  readonly claims?: ClaimsBridge | undefined;
  /** Which other workspaces hold an unseen claim, from the preload script; undefined outside Electron. */
  readonly claimMarks?: ClaimMarksBridge | undefined;
  /** The notices of ownership transfers; undefined outside Electron. */
  readonly ownershipNotices?: OwnershipNoticesBridge | undefined;
  /** The notice of a new version; undefined outside Electron. */
  readonly newVersion?: NewVersionBridge | undefined;
  /** The account's own join requests from the preload script; undefined outside Electron. */
  readonly ownJoinRequests?: OwnJoinRequestsBridge | undefined;
  /** The own join request actions from the preload script; undefined outside Electron. */
  readonly ownJoinRequestActions?: OwnJoinRequestActionsBridge | undefined;
  /** The open project's agent activity from the preload script; undefined outside Electron. */
  readonly agents?: AgentBridge | undefined;
  /** The commands of the shell tool that run on this device, from the preload script; undefined outside Electron. */
  readonly shell?: ShellBridge | undefined;
  /** The grants of the open project's agents from the preload script; undefined outside Electron. */
  readonly grants?: GrantBridge | undefined;
  /** The open project's chat from the preload script; undefined outside Electron. */
  readonly chat?: ChatBridge | undefined;
  /** The open project's decisions from the preload script; undefined outside Electron. */
  readonly decisions?: DecisionBridge | undefined;
  /** The account's devices from the preload script; undefined outside Electron. */
  readonly devices?: DeviceListBridge | undefined;
  /** This device's AI provider connections from the preload script; undefined outside Electron. */
  readonly providerConnections?: ProviderConnectionsBridge | undefined;
  /**
   * The workspace state shown until the bridge delivers one, for tests and
   * previews. Without it, the shell starts without projects.
   */
  readonly initialWorkspaceState?: WorkspaceView | undefined;
  /**
   * The claims shown until the bridge delivers them, for tests and
   * previews. Without it, the sidebar waits for the first state.
   */
  readonly initialClaimsState?: ClaimsView | undefined;
  /**
   * The claim marks of the other workspaces shown until the bridge delivers
   * them, for tests and previews. Without it, no other workspace is marked
   * until the first state.
   */
  readonly initialClaimMarksState?: ClaimMarksView | undefined;
  /**
   * The decisions shown until the bridge delivers them, for tests and
   * previews. Without it, the decisions screen waits for the first state.
   */
  readonly initialDecisionsState?: DecisionsView | undefined;
  /** The view shown first. An invalid view shows the home screen. */
  readonly initialView?: ShellView;
}

export function App({
  appVersion,
  electronVersion,
  runtime,
  repositories,
  projectRepositories,
  account,
  connection,
  workspaces,
  people,
  peopleActions,
  invitations,
  invitationActions,
  joinRequests,
  joinRequestActions,
  claims,
  claimMarks,
  ownershipNotices,
  newVersion,
  ownJoinRequests,
  ownJoinRequestActions,
  agents,
  shell,
  grants,
  chat,
  decisions,
  devices,
  providerConnections,
  initialWorkspaceState,
  initialClaimsState,
  initialClaimMarksState,
  initialDecisionsState,
  initialView = HOME_VIEW,
}: AppProps) {
  const [state, dispatch] = useReducer(shellReducer, initialView, (view) =>
    createShellState(initialWorkspaceState?.projects ?? [], view),
  );
  // The composer of each project's chat, which outlives the chat screen.
  const [chatDrafts] = useState(createChatDrafts);
  // The open project's decisions, and the answers begun, which outlive the
  // decisions screen.
  const heldDecisions = useHeldDecisions(
    decisions,
    state.view.screen === "decisions" ? state.view.projectId : null,
    initialDecisionsState,
  );
  const endDecisions = heldDecisions.actions?.sessionEnded;
  // The forms that create an agent, which outlive the agent panel.
  const agentForms = useHeldAgentCreateForms();
  const endAgentForms = agentForms.sessionEnded;
  // The stops of the runs, which outlive the agent panel as well.
  const runStops = useHeldRunStops();
  const endRunStops = runStops.sessionEnded;
  // The grant and revoke actions, which outlive the permission screen.
  const heldGrantActions = useHeldGrantActions(grants);
  const endGrantActions = heldGrantActions?.sessionEnded;
  // The people actions, which outlive the people screen.
  const heldPeople = useHeldPeople(peopleActions);
  const endPeopleSession = heldPeople.people?.sessionEnded;
  // The invitation code of the join screen, whose answers outlive it.
  const heldJoinInvitation = useHeldJoinInvitation(invitationActions);
  const endJoinSession = heldJoinInvitation.invitation?.sessionEnded;
  const onSignedOut = useCallback(() => {
    chatDrafts.sessionEnded();
    endDecisions?.();
    endAgentForms();
    endRunStops();
    endGrantActions?.();
    endPeopleSession?.();
    endJoinSession?.();
  }, [
    chatDrafts,
    endDecisions,
    endAgentForms,
    endRunStops,
    endGrantActions,
    endPeopleSession,
    endJoinSession,
  ]);
  const { sidebar: workspaceSidebar, question } = useWorkspaces(
    workspaces,
    chat,
    initialWorkspaceState,
    dispatch,
    isProjectView(state.view) ? state.view.projectId : null,
    onSignedOut,
  );
  const runtimeView = useRuntimeView(runtime);
  const connectionView = useConnectionView(connection);
  const accountView = useAccountView(account);
  const signInWaits = useSignInWait(accountView);
  const removal = useDeviceRemoval(account, accountView);
  const reconnect = useReconnect(connection, connectionView);
  const onActionFocus = useConnectionStatusFocus(
    describeConnectionView(connectionView, accountView).actions,
  );
  const focusAfterShow = useFocusAfterShow(state.view);
  const onKeep = useFocusAfterKeep(question.question, question.onKeep);
  const homeCase = homeSignIn(workspaceSidebar.view, accountView, signInWaits);
  const homeStart = useHomeSignInStart(
    account,
    accountView,
    homeCaseForView(state.view, homeCase),
    dispatch,
    focusAfterShow,
  );
  const open = openProject(state);
  // "Open this workspace" and "Open this project" take the sidebar's own
  // paths, which ask before a switch drops waiting chat messages.
  const selectWorkspace = workspaceSidebar.onSelect;
  const openPaths = useMemo(
    () => createdOpenPaths(selectWorkspace, dispatch),
    [selectWorkspace],
  );
  const creation = useCreation(
    workspaces,
    workspaceSidebar.view,
    state.view.screen === "home",
    openPaths,
  );
  const heldPeopleActions = useHeldPeopleActions(
    heldPeople,
    { invitations, invitationActions, joinRequests, joinRequestActions },
    state.view.screen === "people",
    workspaceSidebar.view,
  );
  const heldJoinActions = useHeldJoinActions(
    heldJoinInvitation,
    { ownJoinRequests, ownJoinRequestActions },
    state.view.screen === "join",
    accountView,
    workspaceSidebar.view,
  );
  const heldDeviceActions = useHeldDeviceActions(
    devices,
    state.view.screen === "account",
    accountView,
  );
  const heldProviderConnectionActions = useHeldProviderConnectionActions(
    providerConnections,
    state.view.screen === "account",
    accountView,
  );
  // The shell follows the claims for the sidebar's marker; the people
  // screen follows them on its own while it is shown.
  const claimsView = useClaimsScreen(claims, initialClaimsState);
  const unseenClaims = hasUnseenClaims(claimsView, workspaceSidebar.view);
  // The workspaces in the sidebar's list with an unseen claim (#271): the
  // others from the main process, the selected one from its claims.
  const claimMarksView = useClaimMarks(claimMarks, initialClaimMarksState);
  const marked = markedWorkspaces(
    claimMarksView,
    claimsView,
    workspaceSidebar.view,
  );
  const shellDialogOpen = isShellDialogOpen(question.question, creation?.view);

  return (
    <div className={open === undefined ? "shell" : "shell shell-project"}>
      <div className="shell-side">
        <header className="shell-header">
          <h1>{PRODUCT_NAME}</h1>
        </header>
        <WorkspaceNav
          state={state}
          dispatch={dispatch}
          workspaces={workspaceSidebar}
          creation={creation}
          unseenClaims={unseenClaims}
          markedWorkspaces={marked}
        />
        <OwnershipNotices bridge={ownershipNotices} />
        <NewVersionNotice bridge={newVersion} />
        <footer className="shell-status">
          <ConnectionStatusIndicator
            view={connectionView}
            account={accountView}
            signInWaits={signInWaits}
            onReconnect={reconnect.onReconnect}
            reconnectNote={reconnect.note}
            onReconnecting={removal.onReconnecting}
            onRemoveDevice={removal.onRemove}
            onActionFocus={onActionFocus}
            removal={removal.view}
          />
          <RuntimeStatusIndicator view={runtimeView} />
        </footer>
      </div>
      {open === undefined ? null : (
        <ProjectNav
          project={open.project}
          screen={open.view.screen}
          decisionsWaiting={decisionsWaitingForMe(
            heldDecisions.state.view,
            open.project.id,
          )}
          dispatch={dispatch}
        />
      )}
      <main className="shell-main">
        {/*
         * The commands that run on this device (#36), above whichever screen
         * is shown, with a project open or not: while a command runs there
         * is a visible indicator and a stop button on every screen.
         */}
        <RunningCommandsIndicator shell={shell} />
        <ScreenContent
          view={state.view}
          appVersion={appVersion}
          electronVersion={electronVersion}
          workspaceBridge={workspaces}
          people={people}
          invitations={invitations}
          joinRequests={joinRequests}
          heldPeopleActions={heldPeopleActions}
          claims={claims}
          shellDialogOpen={shellDialogOpen}
          ownJoinRequests={ownJoinRequests}
          heldJoinActions={heldJoinActions}
          workspaces={workspaceSidebar}
          account={account}
          chat={chat}
          chatDrafts={chatDrafts}
          heldDecisions={heldDecisions}
          devices={devices}
          heldDeviceActions={heldDeviceActions}
          providerConnections={providerConnections}
          heldProviderConnectionActions={heldProviderConnectionActions}
          agents={agents}
          projectRepositories={projectRepositories}
          grants={grants}
          connection={connection}
          connected={isConnected(connectionView)}
          heldGrantActions={heldGrantActions}
          home={describeHome(workspaceSidebar.view, state.projects)}
          unseenClaims={unseenClaims}
          homeSignIn={homeCase}
          homeStart={homeStart.view}
          onStartSignIn={homeStart.onStart}
          dispatch={dispatch}
          focusAfterShow={focusAfterShow}
          creation={creation}
        />
      </main>
      {open === undefined ? null : (
        <ProjectPanel
          panel={open.view.panel}
          projectId={open.project.id}
          dispatch={dispatch}
          focusAfterShow={focusAfterShow}
          agents={agents}
          agentForms={agentForms}
          runStops={runStops}
          repositories={repositories}
          projectRepositories={projectRepositories}
        />
      )}
      <SwitchQuestionDialog {...question} onKeep={onKeep} />
      {creation === undefined ? null : (
        <CreateDialogBox
          dialog={creation.view.dialog}
          onConfirm={creation.onConfirm}
          onCancel={creation.onCancel}
          onDraft={creation.onDialogDraft}
        />
      )}
    </div>
  );
}

function ScreenContent({
  view,
  appVersion,
  electronVersion,
  workspaceBridge,
  people,
  invitations,
  joinRequests,
  heldPeopleActions,
  claims,
  shellDialogOpen,
  ownJoinRequests,
  heldJoinActions,
  workspaces,
  account,
  chat,
  chatDrafts,
  heldDecisions,
  devices,
  heldDeviceActions,
  providerConnections,
  heldProviderConnectionActions,
  agents,
  projectRepositories,
  grants,
  connection,
  connected,
  heldGrantActions,
  home,
  unseenClaims,
  homeSignIn,
  homeStart,
  onStartSignIn,
  dispatch,
  focusAfterShow,
  creation,
}: {
  readonly view: ShellView;
  readonly appVersion: string | undefined;
  readonly electronVersion: string | undefined;
  /** The workspace functions, for the copy of the workspace ID. */
  readonly workspaceBridge: WorkspaceBridge | undefined;
  readonly people: PeopleBridge | undefined;
  readonly invitations: InvitationsBridge | undefined;
  readonly joinRequests: JoinRequestsBridge | undefined;
  /** The people screen's actions that outlive it. */
  readonly heldPeopleActions: HeldPeopleActions;
  readonly claims: ClaimsBridge | undefined;
  /** Whether a modal dialog of the shell is open, for the people screen. */
  readonly shellDialogOpen: boolean;
  readonly ownJoinRequests: OwnJoinRequestsBridge | undefined;
  /** The join screen's actions that outlive it. */
  readonly heldJoinActions: HeldJoinActions;
  /** The workspace part of the sidebar, for the join screen. */
  readonly workspaces: WorkspaceSidebar;
  readonly account: AccountBridge | undefined;
  readonly chat: ChatBridge | undefined;
  /** The composer of each project, which outlives the chat screen. */
  readonly chatDrafts: ChatDrafts;
  readonly heldDecisions: HeldDecisions;
  readonly devices: DeviceListBridge | undefined;
  /** The devices section's actions that outlive the account screen. */
  readonly heldDeviceActions: HeldDeviceActions;
  readonly providerConnections: ProviderConnectionsBridge | undefined;
  /** The AI providers section's actions that outlive the account screen. */
  readonly heldProviderConnectionActions: HeldProviderConnectionActions;
  /** For the permission screen (#342) and the chat's run request (#35). */
  readonly agents: AgentBridge | undefined;
  readonly projectRepositories: ProjectRepositoriesBridge | undefined;
  readonly grants: GrantBridge | undefined;
  /** For the permission screen's reads after a failed one (#559). */
  readonly connection: ConnectionBridge | undefined;
  /** Whether the device is known to be connected, for the chat. */
  readonly connected: boolean;
  /** The permission screen's actions that outlive it. */
  readonly heldGrantActions: HeldGrantActions | undefined;
  /** What the home screen shows of the workspaces and the projects. */
  readonly home: HomeView;
  /** Whether the selected workspace has a claim that the account has not seen. */
  readonly unseenClaims: boolean;
  /** What the home screen says about the sign-in. */
  readonly homeSignIn: HomeSignIn;
  /** The sign-in that the home screen started. */
  readonly homeStart: HomeSignInStartView;
  readonly onStartSignIn: () => void;
  readonly dispatch: Dispatch<ShellAction>;
  readonly focusAfterShow: FocusAfterShow;
  /** The creates, for the home screen; undefined without the bridge. */
  readonly creation: CreationControls | undefined;
}) {
  useEffect(() => followScreenKeys(document), []);
  useScreenStart(view);
  switch (view.screen) {
    case "home":
      return (
        <HomeScreen
          home={home}
          unseenClaims={unseenClaims}
          signIn={homeSignIn}
          start={homeStart}
          onStartSignIn={onStartSignIn}
          dispatch={dispatch}
          focusAfterShow={focusAfterShow}
          creation={creation}
        />
      );
    case "account":
      return (
        <AccountScreen
          account={account}
          devices={devices}
          heldDeviceActions={heldDeviceActions}
          providerConnections={providerConnections}
          heldProviderConnectionActions={heldProviderConnectionActions}
        />
      );
    case "people":
      return (
        <PeopleScreen
          workspaces={workspaceBridge}
          people={people}
          invitations={invitations}
          joinRequests={joinRequests}
          heldActions={heldPeopleActions}
          claims={claims}
          shellDialogOpen={shellDialogOpen}
        />
      );
    case "join":
      return (
        <JoinScreen
          ownJoinRequests={ownJoinRequests}
          heldActions={heldJoinActions}
          workspaces={workspaces.view}
          onOpenWorkspace={workspaces.onSelect}
        />
      );
    case "about":
      return (
        <AboutScreen
          appVersion={appVersion}
          electronVersion={electronVersion}
        />
      );
    case "chat":
      // Each project gets its own screen, so no run form moves to another
      // one; the drafts keep each project's composer.
      return (
        <ChatScreen
          key={view.projectId}
          chat={chat}
          projectId={view.projectId}
          connected={connected}
          drafts={chatDrafts}
          agents={agents}
          providerConnections={providerConnections}
          projectRepositories={projectRepositories}
        />
      );
    case "tasks":
      return <TasksScreen />;
    case "decisions":
      return (
        <DecisionsScreen
          key={view.projectId}
          projectId={view.projectId}
          held={heldDecisions}
        />
      );
    case "permissions":
      // Each project gets its own screen, so no choice of the form moves to
      // another one; the shell holds each project's actions.
      return (
        <PermissionsScreen
          key={view.projectId}
          agents={agents}
          projectRepositories={projectRepositories}
          grants={grants}
          providerConnections={providerConnections}
          connection={connection}
          heldGrantActions={heldGrantActions}
          projectId={view.projectId}
        />
      );
  }
}

/**
 * Shows each screen from its start, not from where the last one was scrolled
 * to; a new screen is never scrolled down. When another width of the window
 * changes what scrolls, a screen that the person scrolled keeps its place
 * (`keepScreenPlace`). The chat goes to its newest message on its own.
 */
function useScreenStart(view: ShellView): void {
  const { screen } = view;
  const projectId = isProjectView(view) ? view.projectId : undefined;
  useLayoutEffect(() => {
    if (screen === "chat") {
      return undefined;
    }
    const start = screenStart(document);
    if (screenScroller(document).scrollTop > start) {
      scrollScreen(document, start);
    }
    const stops = [holdScreenStart(document), keepScreenPlace(document)];
    return () => stops.forEach((stop) => stop());
  }, [screen, projectId]);
}

/**
 * Follows the workspace state while the shell is mounted, reports the open
 * project to the main process at the start and after every change,
 * switches workspaces, and asks the person before a switch while chat
 * messages wait to be sent. The question follows the chat while it is
 * open. The logic is in `createWorkspaceSidebar`.
 * `onSignedOut` is called with every state without a signed-in device as it
 * arrives, because a render can skip a state that the next one follows.
 */
function useWorkspaces(
  workspaces: WorkspaceBridge | undefined,
  chat: ChatBridge | undefined,
  initialState: WorkspaceView | undefined,
  dispatch: Dispatch<ShellAction>,
  openProjectId: string | null,
  onSignedOut: () => void,
): {
  readonly sidebar: WorkspaceSidebar;
  readonly question: {
    readonly question: SwitchQuestion | undefined;
    readonly onKeep: () => void;
    readonly onDiscard: () => void;
  };
} {
  const [view, setView] = useState(() =>
    initialState === undefined
      ? initialWorkspacePanelView(workspaces !== undefined)
      : { kind: "known" as const, state: initialState },
  );
  const [message, setMessage] = useState<string | undefined>(undefined);
  const [question, setQuestion] = useState<SwitchQuestion | undefined>(
    undefined,
  );
  const controller = useMemo(
    () =>
      workspaces === undefined
        ? undefined
        : createWorkspaceSidebar(
            workspaces,
            dispatch,
            (next) => {
              if (noDeviceSignedIn(next)) {
                onSignedOut();
              }
              setView(next);
            },
            setMessage,
            setQuestion,
            chat,
          ),
    [workspaces, chat, dispatch, onSignedOut],
  );

  useEffect(() => controller?.start(), [controller]);
  useEffect(
    () => controller?.openProjectChanged(openProjectId),
    [controller, openProjectId],
  );
  const onSelect = useCallback(
    (workspaceId: string) => controller?.select(workspaceId),
    [controller],
  );

  const onKeep = useCallback(() => controller?.keepWaiting(), [controller]);
  const onDiscard = useCallback(
    () => controller?.discardWaiting(),
    [controller],
  );

  return {
    sidebar: { view, message, onSelect },
    question: { question, onKeep, onDiscard },
  };
}

/**
 * Moves the focus to an element of the next view once the shell shows it,
 * for a button that leaves the page with its own screen, where the focus
 * would drop to the page. The returned function names the element by its
 * ID before the button changes the view; each change of the view takes the
 * request, also when the element is not there. A request for a view that is
 * shown already changes no view and is taken at once. A screen that scrolls on
 * its own is not scrolled by the focus (`preventScroll`).
 */
function useFocusAfterShow(view: ShellView): FocusAfterShow {
  const pending = useRef<Parameters<FocusAfterShow> | undefined>(undefined);
  const [requests, setRequests] = useState(0);
  useEffect(() => {
    const request = pending.current;
    pending.current = undefined;
    if (request !== undefined) {
      const [id, options] = request;
      document.getElementById(id)?.focus(options);
    }
  }, [view, requests]);
  return useCallback((...request: Parameters<FocusAfterShow>) => {
    pending.current = request;
    setRequests((count) => count + 1);
  }, []);
}

/**
 * `keep`, the answer "Keep" to the question before a switch, with the focus
 * after it. The dialog gives the focus back as it closes, but a row of the
 * home screen had moved it to the chat's title, and that chat leaves the page
 * as the shell goes back. So a focus that fell to the page goes to the title
 * of the chat or the home screen that the shell then shows. The effect of the
 * dialog runs before this one.
 */
function useFocusAfterKeep(
  question: SwitchQuestion | undefined,
  keep: () => void,
): () => void {
  const kept = useRef(false);
  useEffect(() => {
    const active = document.activeElement;
    if (kept.current && (active === null || active === document.body)) {
      const title =
        document.getElementById(CHAT_TITLE_ID) ??
        document.getElementById(HOME_TITLE_ID);
      title?.focus({ preventScroll: true });
    }
    kept.current = false;
  }, [question]);
  return useCallback(() => {
    kept.current = true;
    keep();
  }, [keep]);
}

/**
 * "Sign in with GitHub" on the home screen (#219), through the account
 * bridge, while the shell is mounted. The logic is in
 * `createHomeSignInStart`; the account status shows the account screen
 * once the sign-in runs, and the start's message ends when the shell
 * leaves the home screen or the home screen's case changes (`home`,
 * undefined on another screen).
 */
function useHomeSignInStart(
  account: AccountBridge | undefined,
  accountView: AccountView,
  home: HomeSignIn | undefined,
  dispatch: Dispatch<ShellAction>,
  focusAfterShow: FocusAfterShow,
): {
  readonly view: HomeSignInStartView;
  readonly onStart: () => void;
} {
  const [view, setView] = useState(IDLE_HOME_SIGN_IN_START);
  const start = useMemo(
    () =>
      account === undefined
        ? undefined
        : createHomeSignInStart(
            account,
            () => showAccountScreen(dispatch, focusAfterShow),
            setView,
          ),
    [account, dispatch, focusAfterShow],
  );
  useEffect(() => start?.accountChanged(accountView), [start, accountView]);
  useEffect(() => start?.homeChanged(home), [start, home]);
  const onStart = useCallback(() => start?.start(), [start]);
  return { view, onStart };
}

/**
 * Follows the account status while the shell is mounted, for the home
 * screen and the connection indicator. The account panel follows it on its
 * own while it is shown.
 */
function useAccountView(account: AccountBridge | undefined): AccountView {
  const [view, setView] = useState(() =>
    initialAccountView(account !== undefined),
  );
  useEffect(() => {
    if (account === undefined) {
      return undefined;
    }
    return account.subscribeStatus(
      (status) => setView({ kind: "known", status }),
      () => setView({ kind: "unavailable" }),
    );
  }, [account]);
  return view;
}

/**
 * Whether a new sign-in cannot start yet (`signInMustWait`), for the
 * connection indicator, which shows on every screen, and the home screen.
 * The clock is read as in the account panel, so that all of them change
 * their sentences at the same time and by themselves: when the time of the wait changes
 * (`signInRetryReading`), when it comes (`watchSignInRetry`), and, while
 * there is one, when the window gets the focus or becomes visible, because
 * a timer can fire late after the computer slept.
 */
function useSignInWait(account: AccountView): boolean {
  const retryAt =
    account.kind === "known" ? signInRetryAt(account.status) : undefined;
  const [heldReading, setReading] = useState(() =>
    signInRetryReading(undefined, retryAt),
  );
  const reading = signInRetryReading(heldReading, retryAt);
  if (reading !== heldReading) {
    setReading(reading);
  }
  const { now } = reading;
  useEffect(
    () =>
      watchSignInRetry(retryAt, now, (later) =>
        setReading(Object.freeze({ retryAt, now: later })),
      ),
    [retryAt, now],
  );
  const timed = retryAt !== undefined;
  useEffect(
    () =>
      timed
        ? watchClockReads(window, document, () =>
            setReading((last) => Object.freeze({ ...last, now: Date.now() })),
          )
        : undefined,
    [timed],
  );
  return signInMustWait(account, now);
}

/**
 * Follows the claim marks of the other workspaces while the shell is
 * mounted, starting with `initialState` when there is one, for tests and
 * previews.
 */
function useClaimMarks(
  bridge: ClaimMarksBridge | undefined,
  initialState: ClaimMarksView | undefined,
): ClaimMarksScreenView {
  const [view, setView] = useState((): ClaimMarksScreenView =>
    initialState === undefined
      ? initialClaimMarksView(bridge !== undefined)
      : { kind: "known", state: initialState },
  );
  useEffect(
    () =>
      bridge === undefined ? undefined : followClaimMarks(bridge, setView),
    [bridge],
  );
  return view;
}

/** Follows the status of the local runtime while the shell is mounted. */
function useRuntimeView(runtime: RuntimeBridge | undefined): RuntimeView {
  const [view, setView] = useState(() =>
    initialRuntimeView(runtime !== undefined),
  );
  useEffect(() => {
    if (runtime === undefined) {
      return undefined;
    }
    return runtime.subscribeStatus(
      (status) => setView({ kind: "known", status }),
      () => setView({ kind: "unavailable" }),
    );
  }, [runtime]);
  return view;
}

export function RuntimeStatusIndicator({
  view,
}: {
  readonly view: RuntimeView;
}) {
  const { tone, label } = describeRuntimeView(view);
  return (
    <p className="runtime-status" role="status" data-state={tone}>
      <span className="runtime-status-dot" aria-hidden="true" />
      {label}
    </p>
  );
}

/** Follows the status of the connection to the cloud API while the shell is mounted. */
function useConnectionView(
  connection: ConnectionBridge | undefined,
): ConnectionView {
  const [view, setView] = useState(() =>
    initialConnectionView(connection !== undefined),
  );
  useEffect(() => {
    if (connection === undefined) {
      return undefined;
    }
    return connection.subscribeStatus(
      (status) => setView({ kind: "known", status }),
      () => setView({ kind: "unavailable" }),
    );
  }, [connection]);
  return view;
}

/**
 * The reconnect of the connection indicator and the note of one that was
 * refused as `too_soon`, while the shell is mounted. The logic is in
 * `createReconnector`; a new connection status ends the note.
 */
function useReconnect(
  connection: ConnectionBridge | undefined,
  connectionView: ConnectionView,
): {
  readonly note: string | undefined;
  readonly onReconnect: (() => void) | undefined;
} {
  const [note, setNote] = useState<string | undefined>(undefined);
  const reconnector = useMemo(
    () =>
      connection === undefined
        ? undefined
        : createReconnector(connection, setNote),
    [connection],
  );
  useEffect(() => reconnector?.statusChanged(), [reconnector, connectionView]);
  return { note, onReconnect: reconnector?.reconnect };
}

/**
 * "Remove this device and register again" for the connection indicator,
 * through the account bridge, while the shell is mounted. The logic is in
 * `createDeviceRemoval`; the account status and a reconnect from the
 * sidebar end the message of the last removal.
 */
function useDeviceRemoval(
  account: AccountBridge | undefined,
  accountView: AccountView,
): {
  readonly view: DeviceRemovalView;
  readonly onRemove: (() => void) | undefined;
  readonly onReconnecting: (() => void) | undefined;
} {
  const [view, setView] = useState(IDLE_DEVICE_REMOVAL);
  const removal = useMemo(
    () =>
      account === undefined ? undefined : createDeviceRemoval(account, setView),
    [account],
  );
  useEffect(() => removal?.accountChanged(accountView), [removal, accountView]);
  return {
    view,
    onRemove: removal?.remove,
    onReconnecting: removal?.reconnecting,
  };
}

/**
 * Moves the focus to the connection indicator's status paragraph, without
 * scrolling, when the status button that had the focus went away with its
 * action (`focusesStatus`), for example once a removal is confirmed and
 * the status becomes `offline`, so that the focus does not drop to the
 * page. The returned function notes which button has the focus. Chromium
 * fires no blur when it removes the focused element, so the note still
 * names the button when its action goes. A blur while the window has no
 * focus, as when the main process opens its native dialog, keeps the note
 * too: the button stays the page's focused element, whether the status
 * removes it before the window comes back or Chromium focuses it again
 * first. The actions are the frozen lists of `describeConnectionView`, so
 * only a change runs the check.
 */
function useConnectionStatusFocus(
  actions: readonly ConnectionAction[],
): (action: ConnectionAction | undefined) => void {
  const focused = useRef<ConnectionAction | undefined>(undefined);
  useEffect(() => {
    const action = focused.current;
    const active = document.activeElement;
    if (
      focusesStatus(
        action,
        actions,
        active === null || active === document.body,
      )
    ) {
      document
        .getElementById(CONNECTION_STATUS_TEXT_ID)
        ?.focus({ preventScroll: true });
    }
    if (action !== undefined && !actions.includes(action)) {
      // The focused button went away with its action.
      focused.current = undefined;
    }
  }, [actions]);
  return useCallback((action: ConnectionAction | undefined) => {
    focused.current = action;
  }, []);
}

/**
 * The connection status in the sidebar: the state, a fixed sentence about
 * the reason, and "Retry now", or "Reconnect here once" and "Remove this
 * device and register again", where the person can act. An action shows
 * only with its handler. A reconnect that was refused because the last one
 * was a moment ago says so (`reconnectNote`). The main process confirms a
 * removal in a native dialog; the result's message joins the status. While
 * a removal runs, the buttons stay focusable and do nothing
 * (`aria-disabled`), so the dialog gives the focus back to the button (the
 * Project Manager's decision of 2026-11-06). A sign-in starts only from the
 * account panel or the home screen, on the person's click.
 */
export function ConnectionStatusIndicator({
  view,
  account,
  signInWaits = false,
  onReconnect,
  reconnectNote,
  onReconnecting,
  onRemoveDevice,
  onActionFocus,
  removal = IDLE_DEVICE_REMOVAL,
}: {
  readonly view: ConnectionView;
  /** The account status: it decides the sign-in sentence and the actions after `connection_replaced`. */
  readonly account: AccountView;
  /** Whether a new sign-in cannot start yet, so that no sentence asks for one. */
  readonly signInWaits?: boolean | undefined;
  readonly onReconnect?: (() => void) | undefined;
  /** Why the last reconnect did nothing, while the status is the same. */
  readonly reconnectNote?: string | undefined;
  /**
   * The removal's `reconnecting`: "Retry now" and "Reconnect here once"
   * call it before `onReconnect`, so the message of the last removal ends.
   */
  readonly onReconnecting?: (() => void) | undefined;
  readonly onRemoveDevice?: (() => void) | undefined;
  /**
   * Gets the action of the button that takes the focus, and undefined when
   * a button that is still in the page loses it while the window has the
   * focus.
   */
  readonly onActionFocus?:
    ((action: ConnectionAction | undefined) => void) | undefined;
  readonly removal?: DeviceRemovalView | undefined;
}) {
  const { tone, label, detail, actions } = describeConnectionView(
    view,
    account,
    removal.message,
    signInWaits,
  );
  const reconnect =
    onReconnect === undefined
      ? undefined
      : () => {
          onReconnecting?.();
          onReconnect();
        };
  const handlers: Readonly<Record<ConnectionAction, (() => void) | undefined>> =
    {
      retry_now: reconnect,
      reconnect_here: reconnect,
      remove_and_register: onRemoveDevice,
    };
  return (
    <div className="connection-status" data-state={tone}>
      <p
        className="connection-status-text"
        id={CONNECTION_STATUS_TEXT_ID}
        role="status"
        tabIndex={-1}
      >
        <span className="connection-status-dot" aria-hidden="true" />
        {label}
        {detail === null ? null : (
          <span className="connection-status-detail">{detail}</span>
        )}
        {removal.message === undefined ? null : (
          <span className="connection-status-detail">{removal.message}</span>
        )}
        {reconnectNote === undefined ? null : (
          <span className="connection-status-detail">{reconnectNote}</span>
        )}
      </p>
      {actions.map((action) => {
        const handler = handlers[action];
        return handler === undefined ? null : (
          <button
            key={action}
            type="button"
            aria-disabled={removal.running ? "true" : undefined}
            onClick={removal.running ? undefined : handler}
            onFocus={() => onActionFocus?.(action)}
            onBlur={(event) => {
              // A blur of a button that left the page is not the person's,
              // and neither is one while the window has no focus, as when
              // the removal's native dialog opens: the button stays the
              // page's focused element.
              const button = event.currentTarget;
              if (button.isConnected && button.ownerDocument.hasFocus()) {
                onActionFocus?.(undefined);
              }
            }}
          >
            {CONNECTION_ACTION_LABELS[action]}
          </button>
        );
      })}
    </div>
  );
}
