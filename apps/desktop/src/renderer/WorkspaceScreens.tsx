import type { Dispatch } from "react";
import { PRODUCT_NAME } from "../shared/product.ts";
import { ACCOUNT_SCREEN_TITLE_ID } from "./AccountScreen.tsx";
import { CHAT_TITLE_ID } from "./ChatScreen.tsx";
import { CREATE_MESSAGES } from "./creation-view.ts";
import {
  CreateButton,
  CreatedOpenButton,
  CreateStatus,
  HOME_TITLE_ID,
  HomeCreateWorkspace,
  type CreationControls,
} from "./Creation.tsx";
import { HOME_MESSAGES, type HomeView } from "./home-view.ts";
import { JOIN_TITLE_ID } from "./JoinScreen.tsx";
import { projectTint } from "./name-mark.ts";
import { PEOPLE_TITLE_ID } from "./PeopleActions.tsx";
import type { ProjectSummary, ShellAction } from "./screens.ts";
import {
  HOME_SIGN_IN_MESSAGES,
  WORKSPACE_MESSAGES,
  type HomeSignIn,
  type HomeSignInStartView,
} from "./workspace-view.ts";

/**
 * Moves the focus to the element with this ID once the shell shows the next
 * view.
 */
export type FocusAfterShow = (id: string, options?: FocusOptions) => void;

/** The screens that the home screen leads to, with the IDs of their titles. */
const TITLE_IDS = Object.freeze({
  account: ACCOUNT_SCREEN_TITLE_ID,
  people: PEOPLE_TITLE_ID,
  join: JOIN_TITLE_ID,
});

/**
 * Shows another screen and then moves the focus to its title, because the
 * button that asked for it leaves the page with the home screen.
 */
function showScreen(
  screen: keyof typeof TITLE_IDS,
  dispatch: Dispatch<ShellAction>,
  focusAfterShow: FocusAfterShow,
): void {
  focusAfterShow(TITLE_IDS[screen]);
  dispatch({ type: "show-screen", screen });
}

/**
 * Shows the account screen (`showScreen`): "Go to Account", and a sign-in
 * started on the home screen (#219).
 */
export function showAccountScreen(
  dispatch: Dispatch<ShellAction>,
  focusAfterShow: FocusAfterShow,
): void {
  showScreen("account", dispatch, focusAfterShow);
}

/**
 * Opens a project from the home screen as the sidebar does, and moves the
 * focus to the chat's title, because the project's row leaves the page. The
 * chat goes to its newest message on its own, so the focus does not scroll.
 */
function openProjectFromHome(
  projectId: string,
  dispatch: Dispatch<ShellAction>,
  focusAfterShow: FocusAfterShow,
): void {
  focusAfterShow(CHAT_TITLE_ID, { preventScroll: true });
  dispatch({ type: "open-project", projectId });
}

/**
 * The home screen: where the person is, and what to do next (`HomeView`).
 *
 * While no device is signed in and ready, it says what the application is,
 * with a fixed sentence about the sign-in and a way to the account screen
 * (`homeSignIn`). While the account panel offers a sign-in that can start
 * now, without a wait, the screen offers "Sign in with GitHub" too (#219);
 * the sign-in then continues on the account screen. While its start runs,
 * the button stays focusable and does nothing (`aria-disabled`), like the
 * buttons of the connection indicator, so that the focus stays on it when
 * the start is refused or fails.
 *
 * While a device is signed in and the account has no workspace, the screen
 * offers to create one with a name field (#95, D7), beside the way to the
 * join screen, and its status paragraph says how the last create there
 * went, followed by "Open this workspace" while its sentence offers it. The
 * form leaves the page once the new workspace is listed, and the button
 * once the workspace is selected, so the title takes the focus without a
 * tab stop (`tabIndex={-1}`).
 *
 * With a workspace selected, it names it and lists its projects, and offers
 * "New project" exactly while the sidebar does. The button opens the same
 * dialog, and the status paragraph after it says how the create went, because
 * the sidebar's can be out of view in a small window. Both stand after
 * whatever the screen says of the projects, always at the same place, so that
 * the focus and the sentence stay when the first project is listed and when a
 * load fails.
 */
export function HomeScreen({
  home,
  unseenClaims,
  signIn,
  start,
  onStartSignIn,
  dispatch,
  focusAfterShow,
  creation,
}: {
  /** What the screen shows of the workspaces and the projects (`describeHome`). */
  readonly home: HomeView;
  /**
   * Whether the selected workspace has a claim that the account has not
   * seen, as the sidebar's people item marks it (`hasUnseenClaims`).
   */
  readonly unseenClaims: boolean;
  /** What the screen says about the sign-in (`homeSignIn`). */
  readonly signIn: HomeSignIn;
  /** The sign-in that the screen started (`createHomeSignInStart`). */
  readonly start: HomeSignInStartView;
  /** Starts the sign-in, and shows the account screen once it runs. */
  readonly onStartSignIn: () => void;
  readonly dispatch: Dispatch<ShellAction>;
  /** Every way to another screen leaves the page with this one. */
  readonly focusAfterShow: FocusAfterShow;
  /** The creates; undefined without the bridge. */
  readonly creation?: CreationControls | undefined;
}) {
  const workspaceName =
    home.kind === "projects" || home.kind === "unknown"
      ? home.workspaceName
      : undefined;
  return (
    <section className="home" aria-labelledby={HOME_TITLE_ID}>
      <h2 id={HOME_TITLE_ID} tabIndex={-1}>
        Home
      </h2>
      {workspaceName === undefined ? null : (
        <p className="people-workspace">
          {"Workspace: "}
          <span dir="auto">{workspaceName}</span>
        </p>
      )}
      {home.kind === "signed_out" ? <p>{HOME_MESSAGES.product}</p> : null}
      {signIn === "none" ? null : (
        <>
          <p>{HOME_SIGN_IN_MESSAGES[signIn]}</p>
          <div className="account-actions">
            {signIn === "sign_in" ? (
              <button
                type="button"
                className="panel-action button-primary"
                aria-disabled={start.running ? "true" : undefined}
                onClick={start.running ? undefined : onStartSignIn}
              >
                Sign in with GitHub
              </button>
            ) : null}
            <button
              type="button"
              className="panel-action"
              onClick={() => showAccountScreen(dispatch, focusAfterShow)}
            >
              Go to Account
            </button>
          </div>
          {start.message === undefined ? null : (
            <p className="panel-message" role="alert">
              {start.message}
            </p>
          )}
        </>
      )}
      {creation === undefined ? null : (
        <>
          {creation.offer.home ? (
            <>
              <div className="home-way">
                <p>{CREATE_MESSAGES.homeIntro}</p>
                <button
                  type="button"
                  className="panel-action"
                  onClick={() => showScreen("join", dispatch, focusAfterShow)}
                >
                  {HOME_MESSAGES.goToJoin}
                </button>
              </div>
              <HomeCreateWorkspace
                draft={creation.view.homeDraft}
                problem={creation.view.homeProblem}
                running={creation.view.running}
                onDraft={creation.onHomeDraft}
                onCreate={creation.onCreateFromHome}
              />
            </>
          ) : null}
          <CreateStatus
            place="home"
            message={creation.view.message}
            created={creation.created}
            className="account-message"
          />
          <CreatedOpenButton
            place="home"
            created={creation.created}
            running={creation.view.running}
            onOpen={creation.onOpenCreated}
            className="account-actions"
          />
        </>
      )}
      {unseenClaims ? (
        <div className="home-way">
          <p>
            <span className="nav-marker" aria-hidden="true" />
            {HOME_MESSAGES.newClaims}
          </p>
          <button
            type="button"
            className="panel-action"
            onClick={() => showScreen("people", dispatch, focusAfterShow)}
          >
            {HOME_MESSAGES.goToPeople}
          </button>
        </div>
      ) : null}
      {home.kind === "none_selected" ? (
        <p>{WORKSPACE_MESSAGES.noneSelected}</p>
      ) : null}
      {home.kind === "unknown" ? <p>{HOME_MESSAGES.openProject}</p> : null}
      {home.kind === "projects" ? (
        <HomeProjects
          projects={home.projects}
          onOpen={(projectId) =>
            openProjectFromHome(projectId, dispatch, focusAfterShow)
          }
        />
      ) : null}
      {creation === undefined || creation.offer.projectIn === null ? null : (
        <>
          <CreateButton
            place="home-projects"
            running={creation.view.running}
            onOpen={creation.onOpen}
            primary={home.kind === "projects" && home.projects.length === 0}
            className="account-actions"
          />
          <CreateStatus
            place="home-projects"
            message={creation.view.message}
            created={creation.created}
            className="account-message"
          />
        </>
      )}
    </section>
  );
}

/**
 * The selected workspace's projects as rows, each one button that opens its
 * project, or what a project is for while there is none.
 */
function HomeProjects({
  projects,
  onOpen,
}: {
  readonly projects: readonly ProjectSummary[];
  readonly onOpen: (projectId: string) => void;
}) {
  return (
    <>
      <h3 className="people-heading" id="home-projects-title">
        {HOME_MESSAGES.projects}
      </h3>
      {projects.length === 0 ? (
        <p>{`${WORKSPACE_MESSAGES.noProjects} ${HOME_MESSAGES.projectPurpose}`}</p>
      ) : (
        <ul className="home-projects" aria-labelledby="home-projects-title">
          {projects.map((project) => (
            <li key={project.id} data-tint={projectTint(project.id)}>
              <button
                type="button"
                className="home-project"
                dir="auto"
                onClick={() => onOpen(project.id)}
              >
                {project.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function AboutScreen({
  appVersion,
  electronVersion,
}: {
  /** The version and the commit, for example "0.0.0 (commit 1a2b3c4)". */
  readonly appVersion: string | undefined;
  readonly electronVersion: string | undefined;
}) {
  return (
    <section aria-labelledby="about-title">
      <h2 id="about-title" tabIndex={-1}>
        About
      </h2>
      <p>{PRODUCT_NAME}</p>
      <p>
        {appVersion === undefined ? "Version unknown" : `Version ${appVersion}`}
      </p>
      <p>
        {electronVersion === undefined
          ? "Electron version unknown"
          : `Electron ${electronVersion}`}
      </p>
    </section>
  );
}
