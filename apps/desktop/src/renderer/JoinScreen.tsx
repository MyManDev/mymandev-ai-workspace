import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type {
  InvitationActionsBridge,
  OwnJoinRequestActionsBridge,
  OwnJoinRequestsBridge,
} from "../shared/desktop-bridge.ts";
import type { AccountView } from "./account-view.ts";
import {
  deviceTimeFormat,
  focusesTitleAfterAction,
  formatDeviceTime,
} from "./device-view.ts";
import { keepHeldEnter } from "./held-enter.ts";
import {
  createJoinInvitation,
  describeJoined,
  focusesTitleAfterLeave,
  IDLE_JOIN_INVITATION,
  JOIN_MESSAGES,
  JOIN_QUESTION,
  joinAvailability,
  nextJoinClockChange,
  type InvitationPreview,
  type JoinInvitation,
  type JoinInvitationView,
  type JoinedWorkspace,
} from "./join-invitation-view.ts";
import {
  JOIN_REQUEST_MESSAGE_ID,
  JoinRequestForm,
  OwnJoinRequestsPart,
  useOwnJoinRequestActions,
  useOwnJoinRequestsScreen,
  WithdrawQuestionBox,
  type OwnJoinRequestHandlers,
} from "./OwnJoinRequests.tsx";
import {
  createOwnJoinRequestActions,
  describeOwnJoinRequests,
  IDLE_OWN_JOIN_REQUEST_ACTIONS,
  JOIN_REQUEST_FORM_MESSAGES,
  type OwnJoinRequestActions,
  type OwnJoinRequestActionsView,
  type OwnJoinRequestsModel,
  type OwnJoinRequestsScreenView,
} from "./own-join-requests-view.ts";
import { clockDelay, watchClockReads } from "./people-actions-view.ts";
import { formatPeopleDate, peopleDateFormat } from "./people-view.ts";
import type { WorkspacePanelView } from "./workspace-view.ts";

/** The ID of the join screen's title, which takes the focus after an action. */
export const JOIN_TITLE_ID = "join-title";

/** The ID of the paragraph with the sentence of the last preview or accept. */
export const JOIN_MESSAGE_ID = "join-message";

/** What the join screen does on its invitation code; undefined without the bridge. */
export interface JoinInvitationHandlers {
  /** Changes the text of the code field. */
  readonly onCode: (text: string) => void;
  /** Previews the code of the field. */
  readonly onPreview: () => void;
  /** Opens the question before an accept. */
  readonly onAsk: () => void;
  /** Accepts the code after the question. */
  readonly onConfirm: () => void;
  /** Closes the question and keeps the code. */
  readonly onBack: () => void;
  /** Drops the code; gets the button that was clicked. */
  readonly onCancel: (button: Element | null) => void;
  /** Selects the joined workspace, like the sidebar. */
  readonly onOpen: (workspaceId: string) => void;
}

/**
 * The invitation code of the join screen (`createJoinInvitation`), which the
 * shell holds, with what it shows; the controller is undefined without the
 * bridge.
 */
export interface HeldJoinInvitation {
  readonly invitation: JoinInvitation | undefined;
  readonly invitationView: JoinInvitationView;
}

/**
 * The two ways of joining that the shell holds for the join screen, each
 * with what it shows; a controller is undefined without its bridges.
 */
export interface HeldJoinActions extends HeldJoinInvitation {
  readonly requests: OwnJoinRequestActions | undefined;
  readonly requestsView: OwnJoinRequestActionsView;
}

const NO_HELD_ACTIONS: HeldJoinActions = Object.freeze({
  invitation: undefined,
  invitationView: IDLE_JOIN_INVITATION,
  requests: undefined,
  requestsView: IDLE_OWN_JOIN_REQUEST_ACTIONS,
});

/**
 * Holds the invitation code of the join screen while the shell is mounted.
 * It is apart from the join requests (`useHeldJoinActions`), because the
 * shell ends its session with every state without a signed-in device as it
 * arrives, so it needs it before it follows the workspaces.
 */
export function useHeldJoinInvitation(
  bridge: InvitationActionsBridge | undefined,
): HeldJoinInvitation {
  const [invitationView, setInvitationView] = useState(IDLE_JOIN_INVITATION);
  const invitation = useMemo(
    () =>
      bridge === undefined
        ? undefined
        : createJoinInvitation(bridge, setInvitationView),
    [bridge],
  );
  return { invitation, invitationView };
}

/**
 * Holds the join request actions of the join screen while the shell is
 * mounted, and joins them with its invitation code (`useHeldJoinInvitation`).
 * An answer can come after the person left the screen: the controllers then
 * know it, because `shown` says whether the shell shows the screen, and they
 * say it once the screen is shown again. The code, the texts of the fields,
 * and what else the screen showed end as the person leaves it. The code
 * follows every state of `workspaces`, for a switch, a sign-out, and the end
 * of the joined membership, and the join requests every status of `account`. The requests need both bridges
 * that their part uses: the own join requests, for the list and its refresh,
 * and their actions, for the create and the withdrawal.
 */
export function useHeldJoinActions(
  { invitation, invitationView }: HeldJoinInvitation,
  bridges: {
    readonly ownJoinRequests?: OwnJoinRequestsBridge | undefined;
    readonly ownJoinRequestActions?: OwnJoinRequestActionsBridge | undefined;
  },
  shown: boolean,
  account: AccountView,
  workspaces: WorkspacePanelView,
): HeldJoinActions {
  const { ownJoinRequests, ownJoinRequestActions } = bridges;
  const [requestsView, setRequestsView] = useState(
    IDLE_OWN_JOIN_REQUEST_ACTIONS,
  );
  const requests = useMemo(
    () =>
      ownJoinRequests === undefined || ownJoinRequestActions === undefined
        ? undefined
        : createOwnJoinRequestActions(
            { ownJoinRequests, ownJoinRequestActions },
            setRequestsView,
            Date.now,
          ),
    [ownJoinRequests, ownJoinRequestActions],
  );
  useEffect(() => {
    if (!shown) {
      invitation?.screenLeft();
      requests?.screenLeft();
    }
  }, [shown, invitation, requests]);
  useEffect(
    () => invitation?.workspacesChanged(workspaces),
    [invitation, workspaces],
  );
  useEffect(() => requests?.accountChanged(account), [requests, account]);
  return { invitation, invitationView, requests, requestsView };
}

/**
 * Joining a workspace (#95). A person whom a workspace already added
 * claims that person with an invitation code: the screen previews the
 * pasted code and then accepts it after a question (decision D2). Anyone
 * else asks to join a workspace by its ID, as a new person with a
 * requested display name, and sees the account's own join requests, with
 * the withdrawal of a pending one (ADR 0014, "Join requests").
 */
export function JoinScreen({
  ownJoinRequests,
  heldActions = NO_HELD_ACTIONS,
  workspaces,
  onOpenWorkspace,
}: {
  /** The account's own join requests from the preload script; undefined outside Electron. */
  readonly ownJoinRequests: OwnJoinRequestsBridge | undefined;
  /**
   * The invitation code and the join request actions, which the shell holds
   * (`useHeldJoinActions`); none without it.
   */
  readonly heldActions?: HeldJoinActions | undefined;
  /** The workspace state that the shell follows. */
  readonly workspaces: WorkspacePanelView;
  /** Selects a workspace, as the sidebar does. */
  readonly onOpenWorkspace: (workspaceId: string) => void;
}) {
  const list = useOwnJoinRequestsScreen(
    followedOwnJoinRequests(ownJoinRequests, heldActions.requests),
  );
  const { view, handlers } = useJoinInvitation(
    heldActions.invitation,
    heldActions.invitationView,
    list.kind !== "pending",
    workspaces,
    onOpenWorkspace,
  );
  const requests = useOwnJoinRequestActions(
    heldActions.requests,
    heldActions.requestsView,
    list,
    JOIN_TITLE_ID,
  );
  return (
    <JoinScreenContent
      workspaces={workspaces}
      view={view}
      handlers={handlers}
      requests={joinRequestPart(list, workspaces, requests)}
    />
  );
}

/**
 * The own join requests that the screen subscribes to: only with their
 * actions, which need both bridges, because the part shows only then;
 * otherwise none, and nothing is read.
 */
export function followedOwnJoinRequests(
  ownJoinRequests: OwnJoinRequestsBridge | undefined,
  actions: OwnJoinRequestActions | undefined,
): OwnJoinRequestsBridge | undefined {
  return actions === undefined ? undefined : ownJoinRequests;
}

/**
 * What the screen shows of the join requests, or undefined without the
 * handlers: the own join requests with the names of the workspaces that the
 * workspace state lists, the actions' view, and their handlers.
 */
export function joinRequestPart(
  list: OwnJoinRequestsScreenView,
  workspaces: WorkspacePanelView,
  actions: {
    readonly view: OwnJoinRequestActionsView;
    readonly handlers: OwnJoinRequestHandlers | undefined;
  },
): JoinRequestPartProps | undefined {
  return actions.handlers === undefined
    ? undefined
    : {
        model: describeOwnJoinRequests(list, workspaces),
        view: actions.view,
        handlers: actions.handlers,
      };
}

/** What the screen shows of the join requests, with their handlers. */
export interface JoinRequestPartProps {
  /** The account's own join requests. */
  readonly model: OwnJoinRequestsModel;
  /** The form, the question, and the sentences of the actions. */
  readonly view: OwnJoinRequestActionsView;
  readonly handlers: OwnJoinRequestHandlers;
}

export interface JoinScreenContentProps {
  readonly workspaces: WorkspacePanelView;
  /** What the screen shows of its invitation code; idle by default. */
  readonly view?: JoinInvitationView | undefined;
  /** The handlers; undefined without the bridge, with no form shown. */
  readonly handlers?: JoinInvitationHandlers | undefined;
  /**
   * The request to join by a workspace ID and the account's own join
   * requests; undefined without their two bridges, with neither shown.
   */
  readonly requests?: JoinRequestPartProps | undefined;
  /**
   * The format of the inviter's verification date, for tests. By default, a
   * new `peopleDateFormat` for each render.
   */
  readonly dateFormat?: Intl.DateTimeFormat | undefined;
  /**
   * The format of the invitation's expiry, for tests. By default, a new
   * `deviceTimeFormat` for each render.
   */
  readonly timeFormat?: Intl.DateTimeFormat | undefined;
}

/**
 * The screen for a view, without state. The status paragraphs are always
 * rendered with the handlers, empty when there is nothing to say, so that
 * a screen reader announces a new sentence; none ever holds the code.
 * Names are text that people entered, so each one takes its direction from
 * its own content (`dir="auto"`), and the inviter's GitHub login is shown
 * in a monospace font, so that a name cannot pass for it. The title takes
 * the focus without a tab stop (`tabIndex={-1}`) after an action whose
 * control leaves the page. Both ways of joining say that a person whom a
 * workspace already added joins with an invitation code (ADR 0014, "Join
 * requests").
 */
export function JoinScreenContent({
  workspaces,
  view = IDLE_JOIN_INVITATION,
  handlers,
  requests,
  dateFormat,
  timeFormat,
}: JoinScreenContentProps) {
  const availability = joinAvailability(handlers !== undefined, workspaces);
  return (
    <section aria-labelledby={JOIN_TITLE_ID}>
      <h2 id={JOIN_TITLE_ID} tabIndex={-1}>
        Join a workspace
      </h2>
      <section aria-labelledby="join-code-title">
        <h3 className="people-heading" id="join-code-title">
          {JOIN_MESSAGES.title}
        </h3>
        {availability === "unavailable" || handlers === undefined ? (
          <p>{JOIN_MESSAGES.unavailable}</p>
        ) : (
          <>
            <p id="join-code-hint">{JOIN_MESSAGES.hint}</p>
            {availability === "signed_out" ? (
              <p>{JOIN_MESSAGES.signedOut}</p>
            ) : (
              <JoinCodeForm view={view} handlers={handlers} />
            )}
            <p className="people-status" id={JOIN_MESSAGE_ID} role="status">
              {view.message ?? ""}
            </p>
            {view.preview === undefined ? null : (
              <InvitationPreviewFacts
                preview={view.preview}
                expired={view.expired}
                inert={view.running}
                onAsk={handlers.onAsk}
                dateFormat={dateFormat ?? peopleDateFormat()}
                timeFormat={timeFormat ?? deviceTimeFormat()}
              />
            )}
            {view.joined === undefined ? null : (
              <JoinedWorkspaceLine
                joined={view.joined}
                offer={describeJoined(view.joined, workspaces)}
                onOpen={handlers.onOpen}
              />
            )}
          </>
        )}
      </section>
      <JoinRequestSection
        availability={joinAvailability(requests !== undefined, workspaces)}
        part={requests}
      />
      {requests === undefined ? null : (
        <OwnJoinRequestsPart
          model={requests.model}
          view={requests.view}
          handlers={requests.handlers}
          timeFormat={timeFormat ?? deviceTimeFormat()}
        />
      )}
      {handlers === undefined ? null : (
        <JoinQuestionBox
          preview={view.asking ? view.preview : undefined}
          onConfirm={handlers.onConfirm}
          onBack={handlers.onBack}
        />
      )}
      {requests === undefined ? null : (
        <WithdrawQuestionBox
          request={requests.view.withdrawal}
          onConfirm={requests.handlers.onConfirmWithdraw}
          onCancel={requests.handlers.onCancelWithdraw}
        />
      )}
    </section>
  );
}

/**
 * The request to join by a workspace ID: its heading, and without the two
 * bridges only a sentence that it is not available. Otherwise a hint about
 * what a request does, the sentence that a person whom the workspace
 * already added joins with an invitation code instead, the form, or while
 * no device is signed in and ready a sentence that asks for that, and the
 * status paragraph with the sentence of the last request.
 */
export function JoinRequestSection({
  availability,
  part,
}: {
  readonly availability: ReturnType<typeof joinAvailability>;
  readonly part: JoinRequestPartProps | undefined;
}) {
  return (
    <section aria-labelledby="join-request-title">
      <h3 className="people-heading" id="join-request-title">
        {JOIN_REQUEST_FORM_MESSAGES.title}
      </h3>
      {availability === "unavailable" || part === undefined ? (
        <p>{JOIN_REQUEST_FORM_MESSAGES.unavailable}</p>
      ) : (
        <>
          <p id="join-request-hint">{JOIN_REQUEST_FORM_MESSAGES.hint}</p>
          <p id="join-request-claim-hint">
            {JOIN_REQUEST_FORM_MESSAGES.claimHint}
          </p>
          {availability === "signed_out" ? (
            <p>{JOIN_REQUEST_FORM_MESSAGES.signedOut}</p>
          ) : (
            <JoinRequestForm view={part.view} handlers={part.handlers} />
          )}
          <p
            className="people-status"
            id={JOIN_REQUEST_MESSAGE_ID}
            role="status"
          >
            {part.view.formMessage ?? ""}
          </p>
        </>
      )}
    </section>
  );
}

/**
 * The code field with "Preview", and "Cancel" while there is something to
 * drop. The field is described by the hint and its own alert, which says
 * why a text was not sent; the results go to the status paragraph. It
 * takes no spelling check, no completion, and no translation, because the
 * code is a credential. While a request runs, it is read-only and the
 * buttons do nothing.
 */
export function JoinCodeForm({
  view,
  handlers,
}: {
  readonly view: JoinInvitationView;
  readonly handlers: JoinInvitationHandlers;
}) {
  const inert = view.running;
  const cancellable =
    view.code !== "" ||
    view.problem !== undefined ||
    view.preview !== undefined;
  return (
    <form
      className="account-form"
      aria-labelledby="join-code-title"
      onSubmit={(event) => {
        event.preventDefault();
        if (!inert) {
          handlers.onPreview();
        }
      }}
    >
      <label className="account-label" htmlFor="join-code">
        {JOIN_MESSAGES.codeLabel}
      </label>
      <input
        id="join-code"
        className="account-input"
        type="text"
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        translate="no"
        readOnly={inert}
        value={view.code}
        aria-invalid={view.problem === undefined ? undefined : "true"}
        aria-describedby="join-code-hint join-code-problem"
        onChange={(event) => handlers.onCode(event.currentTarget.value)}
      />
      <p className="panel-message" id="join-code-problem" role="alert">
        {view.problem ?? ""}
      </p>
      <div className="account-actions">
        <button
          type="submit"
          className="panel-action"
          aria-disabled={inert ? "true" : undefined}
        >
          {JOIN_MESSAGES.preview}
        </button>
        {cancellable ? (
          <button
            type="button"
            className="panel-action"
            aria-disabled={inert ? "true" : undefined}
            onClick={
              inert
                ? undefined
                : (event: { readonly currentTarget: Element | null }) =>
                    handlers.onCancel(event.currentTarget)
            }
          >
            {JOIN_MESSAGES.cancel}
          </button>
        ) : null}
      </div>
    </form>
  );
}

/** A time in `format`. A timestamp that is not a date stays as it is. */
function timeOf(timestamp: string, format: Intl.DateTimeFormat) {
  return (
    <time dateTime={timestamp}>{formatDeviceTime(timestamp, format)}</time>
  );
}

/**
 * What a preview shows: the workspace's name, the person whom the account
 * will be, the inviter's name and GitHub login with the date it was last
 * verified, and the expiry, with "Join the workspace", which the facts
 * describe. Once the invitation has expired by the clock, the facts stay
 * and the join goes; the status paragraph says why.
 */
export function InvitationPreviewFacts({
  preview,
  expired,
  inert,
  onAsk,
  dateFormat,
  timeFormat,
}: {
  readonly preview: InvitationPreview;
  /** Whether the invitation has expired by the clock. */
  readonly expired: boolean;
  readonly inert: boolean;
  readonly onAsk: JoinInvitationHandlers["onAsk"];
  readonly dateFormat: Intl.DateTimeFormat;
  readonly timeFormat: Intl.DateTimeFormat;
}) {
  return (
    <div className="people-offer">
      <dl className="account-facts" id="join-preview">
        <dt>{JOIN_MESSAGES.workspace}</dt>
        <dd>
          <span dir="auto">{preview.workspaceName}</span>
        </dd>
        <dt>{JOIN_MESSAGES.person}</dt>
        <dd>
          <span dir="auto">{preview.displayName}</span>
        </dd>
        <dt>{JOIN_MESSAGES.inviter}</dt>
        <dd>
          <span dir="auto">{preview.inviterName}</span>
          {JOIN_MESSAGES.inviterLogin}
          <span className="person-login" dir="auto" translate="no">
            {preview.inviterLogin}
          </span>
          {JOIN_MESSAGES.inviterVerified}
          <time dateTime={preview.inviterVerifiedAt}>
            {formatPeopleDate(preview.inviterVerifiedAt, dateFormat)}
          </time>
        </dd>
        <dt>{JOIN_MESSAGES.expires}</dt>
        <dd>{timeOf(preview.expiresAt, timeFormat)}</dd>
      </dl>
      {expired ? null : (
        <>
          <p>{JOIN_MESSAGES.loginCheck}</p>
          <div className="account-actions">
            <button
              type="button"
              className="panel-action"
              aria-describedby="join-preview"
              aria-disabled={inert ? "true" : undefined}
              onClick={inert ? undefined : onAsk}
            >
              {JOIN_MESSAGES.join}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * The workspace that the last accept joined, by its name as text, with
 * "Open this workspace" while the list holds it and it is not selected, or
 * a sentence while it is selected or not listed yet.
 */
export function JoinedWorkspaceLine({
  joined,
  offer,
  onOpen,
}: {
  readonly joined: JoinedWorkspace;
  readonly offer: "selected" | "open" | "not_listed";
  readonly onOpen: JoinInvitationHandlers["onOpen"];
}) {
  return (
    <div className="people-offer">
      <p id="join-joined">
        {JOIN_MESSAGES.joinedWorkspace}
        <span dir="auto">{joined.workspaceName}</span>
      </p>
      {offer === "open" ? (
        <div className="account-actions">
          <button
            type="button"
            className="panel-action"
            aria-describedby="join-joined"
            onClick={() => onOpen(joined.workspaceId)}
          >
            {JOIN_MESSAGES.open}
          </button>
        </div>
      ) : (
        <p>
          {offer === "selected"
            ? JOIN_MESSAGES.joinedSelected
            : JOIN_MESSAGES.joinedNotListed}
        </p>
      )}
    </div>
  );
}

export interface JoinQuestionProps {
  /** The preview that the open question is about, or undefined when none is open. */
  readonly preview: InvitationPreview | undefined;
  readonly onConfirm: () => void;
  readonly onBack: () => void;
}

/**
 * The question before an accept, as a modal dialog of the page
 * (`showModal`), like the question before a people action: the rest of the
 * page is inert until the person answers, and Escape goes back. Closing
 * the dialog returns the focus to "Join the workspace".
 */
export function JoinQuestionBox(props: JoinQuestionProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const open = props.preview !== undefined;
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) {
      return;
    }
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);
  return <JoinQuestionContent {...props} dialogRef={dialogRef} />;
}

/**
 * The dialog for the question, without state. The element stays in the
 * page while no question is open, empty and closed, so that closing it can
 * return the focus. The workspace's and the person's names are text with
 * `dir="auto"` and describe the dialog before the sentence. "Back" comes
 * first, so that joining is not the default focus.
 */
export function JoinQuestionContent({
  preview,
  onConfirm,
  onBack,
  dialogRef,
}: JoinQuestionProps & {
  readonly dialogRef?: RefObject<HTMLDialogElement | null>;
}) {
  if (preview === undefined) {
    return <dialog ref={dialogRef} className="people-dialog" />;
  }
  return (
    <dialog
      ref={dialogRef}
      className="people-dialog"
      aria-labelledby="join-dialog-title"
      aria-describedby="join-dialog-workspace join-dialog-person join-dialog-text"
      onCancel={(event) => {
        // Escape goes back; the dialog closes with the question.
        event.preventDefault();
        onBack();
      }}
      // A dialog that the browser closed by itself goes back too.
      onClose={onBack}
    >
      <form
        onKeyDown={keepHeldEnter}
        onSubmit={(event) => {
          event.preventDefault();
          onConfirm();
        }}
      >
        <h2 id="join-dialog-title">{JOIN_QUESTION.title}</h2>
        <p className="people-dialog-name" id="join-dialog-workspace">
          <span dir="auto">{preview.workspaceName}</span>
        </p>
        <p id="join-dialog-person">
          {JOIN_QUESTION.person}
          <span dir="auto">{preview.displayName}</span>
        </p>
        <p id="join-dialog-text">{JOIN_QUESTION.text}</p>
        <div className="people-dialog-actions">
          <button type="button" className="panel-action" onClick={onBack}>
            {JOIN_QUESTION.back}
          </button>
          <button type="submit" className="panel-action">
            {JOIN_QUESTION.confirm}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** Moves the focus to the screen's title, which takes it without a tab stop. */
function focusTitle(): void {
  document.getElementById(JOIN_TITLE_ID)?.focus();
}

/** Whether the focus is on `button` or fell to the page. */
function focusOnButtonOrPage(button: Element | null): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || active === button;
}

/**
 * The invitation code of the screen while it is shown (`controller`, which
 * the shell holds, with its view); undefined handlers without the bridge.
 * `listShown` says that the screen has its first own join requests, or
 * follows none: only then does it say a sentence that waited for it, so
 * that both ways of joining say theirs at the same time, after their
 * paragraphs are on the page.
 *
 * The focus moves to the screen's title when the control that had it
 * leaves the page: "Cancel" after a click, while the focus is still on it
 * or on the page; "Join the workspace" when the preview ends with an
 * accept's answer, a switch, or a sign-out, or the invitation expires, and
 * "Open this workspace" once the joined workspace is selected, both while
 * the focus fell to the page. The question's dialog returns the focus to
 * "Join the workspace" first.
 *
 * The controller reads the clock again at the shown invitation's expiry
 * (`nextJoinClockChange`) and when the window gets the focus or becomes
 * visible, because a timer can fire late after the computer slept.
 */
export function useJoinInvitation(
  controller: JoinInvitation | undefined,
  view: JoinInvitationView,
  listShown: boolean,
  workspaces: WorkspacePanelView,
  onOpenWorkspace: (workspaceId: string) => void,
): {
  readonly view: JoinInvitationView;
  readonly handlers: JoinInvitationHandlers | undefined;
} {
  useEffect(() => {
    if (listShown) {
      controller?.screenShown();
    }
  }, [controller, listShown]);
  // A timer that fired before the change, after a change of the system's
  // clock, sets another one.
  const [reads, setReads] = useState(0);
  const at = nextJoinClockChange(view);
  useEffect(() => {
    if (controller === undefined || at === undefined) {
      return undefined;
    }
    const timer = setTimeout(
      () => {
        controller.clockChanged();
        setReads((count) => count + 1);
      },
      clockDelay(at, Date.now()),
    );
    return () => clearTimeout(timer);
  }, [controller, at, reads]);
  useEffect(
    () =>
      controller === undefined
        ? undefined
        : watchClockReads(window, document, controller.clockChanged),
    [controller],
  );
  const joinOffered = view.preview !== undefined && !view.expired;
  const wasShown = useRef(joinOffered);
  useEffect(() => {
    if (
      focusesTitleAfterLeave(
        wasShown.current,
        joinOffered,
        focusOnButtonOrPage(null),
      )
    ) {
      focusTitle();
    }
    wasShown.current = joinOffered;
  }, [joinOffered]);
  const offersOpen =
    view.joined !== undefined &&
    describeJoined(view.joined, workspaces) === "open";
  const wasOffered = useRef(offersOpen);
  useEffect(() => {
    if (
      focusesTitleAfterLeave(
        wasOffered.current,
        offersOpen,
        focusOnButtonOrPage(null),
      )
    ) {
      focusTitle();
    }
    wasOffered.current = offersOpen;
  }, [offersOpen]);
  const handlers = useMemo(
    (): JoinInvitationHandlers | undefined =>
      controller === undefined
        ? undefined
        : {
            onCode: controller.editCode,
            onPreview: () => {
              void controller.preview();
            },
            onAsk: controller.ask,
            onConfirm: () => {
              void controller.confirm();
            },
            onBack: controller.back,
            onCancel: (button: Element | null) => {
              if (
                focusesTitleAfterAction(
                  controller.cancel(),
                  focusOnButtonOrPage(button),
                )
              ) {
                focusTitle();
              }
            },
            onOpen: onOpenWorkspace,
          },
    [controller, onOpenWorkspace],
  );
  return { view, handlers };
}
