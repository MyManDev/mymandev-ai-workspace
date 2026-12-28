import {
  Fragment,
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import type {
  AgentBridge,
  ChatBridge,
  ProjectRepositoriesBridge,
  ProviderConnectionsBridge,
} from "../shared/desktop-bridge.ts";
import type {
  AgentActivityView,
  ChatMessageView,
  ProviderConnectionListView,
} from "../shared/ipc-contract.ts";
import { stopFocusHandlers } from "./AgentPanel.tsx";
import { Avatar } from "./Avatar.tsx";
import {
  chatEnd,
  createChatScroll,
  type ChatPage,
  type ChatScroll,
} from "./chat-scroll.ts";
import {
  AUTHOR_KIND_LABELS,
  CHAT_MESSAGES,
  chatTimeFormats,
  composerKeyAction,
  createChatScreen,
  dayBefore,
  describeChatScreen,
  describeMorePending,
  describeOlder,
  formatChatTime,
  initialChatScreenView,
  type ChatComposer,
  type ChatDrafts,
  type ChatLists,
  type ChatScreenController,
  type ChatScreenView,
  type ChatTimeFormats,
  type PendingRow,
} from "./chat-view.ts";
import { keepHeldEnter } from "./held-enter.ts";
import { MarkdownText } from "./MarkdownText.tsx";
import {
  canRunWith,
  createRunFormFocus,
  createRunRequestController,
  describeRunForm,
  followRunRepositories,
  IDLE_RUN_REQUEST,
  NO_REPOSITORY,
  RUN_REQUEST_MESSAGES,
  type RunFormFocus,
  type RunFormModel,
  type RunRequestController,
  type RunRepositoriesSource,
  type RunRequestState,
} from "./run-request-view.ts";
import {
  followScreenScroll,
  screenScroller,
  scrollerTop,
  scrollScreen,
} from "./screen-scroll.ts";
import { useFocusAfterLeave, type FocusHandlers } from "./AgentPanel.tsx";

/**
 * The ID of the chat's title, which takes the focus once a button has left,
 * also one of the home screen or of the question before a switch.
 */
export const CHAT_TITLE_ID = "chat-title";
/** The IDs of the other elements that take the focus once a button has left. */
const COMPOSER_ID = "composer";
const OLDER_NOTE_ID = "chat-older-note";
const PENDING_HEADING_ID = "pending-heading";

/**
 * The chat of the open project: its messages, the person's messages that
 * wait to be sent, and the composer. The main process holds the chat and
 * sends it; this screen shows its state and passes the person's actions on.
 * The shell renders again with each key in one of its dialogs, so this
 * screen, with every message, renders again only for its own changes
 * (`memo`).
 */
export const ChatScreen = memo(function ChatScreen({
  chat,
  projectId,
  connected,
  drafts,
  agents,
  providerConnections,
  projectRepositories,
}: {
  /** The chat functions from the preload script; undefined outside Electron. */
  readonly chat: ChatBridge | undefined;
  /** The project that the shell shows. */
  readonly projectId: string;
  /** Whether the device is known to be connected, for the waiting messages. */
  readonly connected: boolean;
  /** The composer of each project, which the shell keeps. */
  readonly drafts: ChatDrafts;
  /**
   * The agent activity and the run request (#35); without it, no message
   * offers "Run with agent".
   */
  readonly agents?: AgentBridge | undefined;
  /** This device's AI provider connections, the choices of a run. */
  readonly providerConnections?: ProviderConnectionsBridge | undefined;
  /**
   * The open project's repositories and this device's links, whose linked
   * repositories a run can name (#362).
   */
  readonly projectRepositories?: ProjectRepositoriesBridge | undefined;
}) {
  const { scroll, end } = useChatScroll();
  const screen = useChatScreen(chat, projectId, drafts, scroll.beforeChange);
  // Nothing here reads the composer: each key changes it, and every message
  // would be rendered again.
  const keepFocus = {
    pending: useFocusAfterLeave(screen.view, focusAfterWaitingMessage),
    older: useFocusAfterLeave(screen.view, focusAfterOlderMessages),
    newest: useFocusAfterLeave(end.newMessages, focusAfterNewMessages),
  };
  const run = useRunRequest(
    agents,
    providerConnections,
    projectRepositories,
    projectId,
  );
  return (
    <>
      <ChatScreenContent
        {...screen}
        withComposer={(show) => (
          <KeptComposer drafts={drafts} projectId={projectId} show={show} />
        )}
        end={end}
        keepFocus={keepFocus}
        run={run}
        projectId={projectId}
        connected={connected}
      />
      <ChatScrollFollower
        scroll={scroll}
        view={screen.view}
        projectId={projectId}
        drafts={drafts}
        formMessageId={run?.state.messageId}
      />
    </>
  );
});

/** The person's actions, which the screen's controller carries out. */
export type ChatScreenActions = Omit<ChatScreenController, "start">;

export interface ChatScreenContentProps {
  readonly view: ChatScreenView;
  /** The project that the shell shows; another project's chat is not shown. */
  readonly projectId: string;
  /** Whether the device is known to be connected, for the waiting messages. */
  readonly connected: boolean;
  /**
   * Shows the composer's form with its text: calls `show` with the composer,
   * and again when only the composer changed. The component that does so must
   * stay the same one, or the text area is made anew and loses the caret.
   */
  readonly withComposer: (
    show: (composer: ChatComposer) => ReactNode,
  ) => ReactNode;
  /** The text of the last answer to loading older messages, or undefined. */
  readonly olderNotice: string | undefined;
  /** Undefined without the bridge, when nothing can be done. */
  readonly actions: ChatScreenActions | undefined;
  /**
   * "Run with agent" on the person's own messages (#35); undefined without
   * the agent bridge, when no message offers it.
   */
  readonly run?: ChatRunProps | undefined;
  /** The end of the chat (#575); optional, the hook passes it. */
  readonly end?: ChatEndProps | undefined;
  /**
   * Follow the focus of the buttons that leave the page with the next state
   * of the chat (`useFocusAfterLeave`); optional, the hook passes them.
   */
  readonly keepFocus?: ChatFocusHandlers | undefined;
}

/** Where the chat ends on the page, and "New messages", which goes there. */
export interface ChatEndProps {
  /** The chat's section, whose foot is the end. */
  readonly section: Ref<HTMLElement>;
  /** Whether messages came at the end while the person was further up. */
  readonly newMessages: boolean;
  readonly showNewest: () => void;
}

/**
 * The handlers of "Retry", "Discard", and the waiting messages' heading,
 * of "Load older messages" and the note that takes its place, and of "New
 * messages".
 */
export interface ChatFocusHandlers {
  readonly pending: FocusHandlers;
  readonly older: FocusHandlers;
  readonly newest: FocusHandlers;
}

/**
 * What takes the focus once a waiting message's button has left: the
 * heading of the waiting messages, and once none waits, the composer's
 * form. The text area in it does not, because a key that the person still
 * holds would then act on the text, and Enter would send it.
 */
export function focusAfterWaitingMessage(
  page: Pick<Document, "getElementById">,
): HTMLElement | null {
  return (
    page.getElementById(PENDING_HEADING_ID) ?? page.getElementById(COMPOSER_ID)
  );
}

/**
 * What takes the focus once "Load older messages" has left: the note in its
 * place, for example that the chat starts here, or without one the chat's
 * title.
 */
export function focusAfterOlderMessages(
  page: Pick<Document, "getElementById">,
): HTMLElement | null {
  return (
    page.getElementById(OLDER_NOTE_ID) ?? page.getElementById(CHAT_TITLE_ID)
  );
}

/**
 * What takes the focus once "New messages" has left: the composer's form,
 * and not the text area in it, as after a waiting message.
 */
export function focusAfterNewMessages(
  page: Pick<Document, "getElementById">,
): HTMLElement | null {
  return page.getElementById(COMPOSER_ID);
}

/** What the screen needs to offer "Run with agent" (#35). */
export interface ChatRunProps {
  readonly state: RunRequestState;
  /** The agent activity, for the agents that this device can run. */
  readonly activity: AgentActivityView | undefined;
  /** This device's provider connections. */
  readonly connections: ProviderConnectionListView | undefined;
  /**
   * The open project's repositories with this device's links (#362), or
   * `"unavailable"` when the main process refused the subscription.
   */
  readonly repositories: RunRepositoriesSource;
  readonly actions: RunRequestController;
  /** Where the hook puts the focus after the person's steps and an answer. */
  readonly focus?: RunFocus;
}

/**
 * The elements that take the focus: the "Run with agent" of the message
 * whose form closed, the sentence after an answer, and the first control of
 * the open form, whose box reports the focus in it (`createRunFormFocus`).
 */
export interface RunFocus extends Pick<RunFormFocus, "first" | "noted"> {
  readonly trigger: Ref<HTMLButtonElement>;
  readonly notice: Ref<HTMLParagraphElement>;
}

/**
 * The screen for a view, without state. The status paragraphs are always
 * rendered, empty when there is nothing to say, so that a screen reader
 * announces a new text. Names and bodies are text that people and agents
 * entered: each one takes its direction from its own content
 * (`dir="auto"`), and a body keeps its line breaks. A person's body shows as
 * it was typed, and an agent's with its format. "Retry", "Discard", and
 * "Load older messages" leave the page with a state of the chat, and "New
 * messages" once the end is reached or passed; when one has the focus then, the
 * element after it takes the focus without a tab stop (`tabIndex={-1}`,
 * `keepFocus`).
 */
export function ChatScreenContent({
  view,
  projectId,
  connected,
  withComposer,
  olderNotice,
  actions,
  run,
  end,
  keepFocus,
}: ChatScreenContentProps) {
  const { status, lists, canWrite } = describeChatScreen(
    view,
    projectId,
    connected,
  );
  // A run is requested only in the project that the main process has open,
  // as a message is sent there.
  const runs =
    run === undefined || !canWrite || lists === null
      ? undefined
      : {
          ...run,
          projectId,
          form: describeRunForm(
            run.state,
            lists.messages,
            run.activity,
            run.connections,
            run.repositories,
            projectId,
          ),
        };
  return (
    <section
      className="chat"
      aria-labelledby={CHAT_TITLE_ID}
      ref={end?.section}
    >
      <h2 id={CHAT_TITLE_ID} tabIndex={-1}>
        Chat
      </h2>
      <p className="chat-status" role="status">
        {status}
      </p>
      {lists === null ? null : (
        <Timeline
          lists={lists}
          olderNotice={olderNotice}
          actions={actions}
          runs={runs}
          keepFocus={keepFocus}
        />
      )}
      {run === undefined ? null : (
        <p
          className="run-request-status"
          role="status"
          tabIndex={-1}
          ref={run.focus?.notice}
        >
          {run.state.notice}
        </p>
      )}
      {withComposer((composer) => (
        <Composer
          composer={composer}
          canWrite={canWrite && actions !== undefined}
          actions={actions}
          onShowNewest={end?.newMessages === true ? end.showNewest : undefined}
          newestFocus={keepFocus?.newest}
        />
      ))}
    </section>
  );
}

/** The run request as the timeline shows it: the props and the open form. */
type TimelineRuns = ChatRunProps & {
  readonly projectId: string;
  readonly form: RunFormModel | null;
};

function Timeline({
  lists,
  olderNotice,
  actions,
  runs,
  keepFocus,
}: {
  readonly lists: ChatLists;
  readonly olderNotice: string | undefined;
  readonly actions: ChatScreenActions | undefined;
  readonly runs: TimelineRuns | undefined;
  readonly keepFocus: ChatFocusHandlers | undefined;
}) {
  const olderNote = describeOlder(lists);
  const formats = chatTimeFormats();
  const olderStatus = [lists.olderProblem, olderNotice].filter(
    (text) => text !== undefined,
  );
  return (
    <>
      <div className="chat-older">
        {olderNote === undefined ? null : (
          <p
            className="chat-note"
            id={OLDER_NOTE_ID}
            tabIndex={-1}
            {...keepFocus?.older}
          >
            {olderNote}
          </p>
        )}
        {lists.older === "available" || lists.older === "loading" ? (
          <LoadOlderButton
            loading={lists.older === "loading"}
            onLoadOlder={actions?.loadOlder}
            focusHandlers={keepFocus?.older}
          />
        ) : null}
        <p className="chat-older-status" role="status">
          {olderStatus.join(" ")}
        </p>
      </div>
      {lists.messages.length > 0 ? (
        <ol className="message-list" aria-label="Messages">
          {lists.messages.map((message, index) => {
            const day = dayBefore(
              message,
              lists.messages[index - 1],
              formats.day,
            );
            return (
              <Fragment key={message.id}>
                {day === undefined ? null : (
                  <li className="message-day" dir="auto">
                    {day}
                  </li>
                )}
                <MessageItem message={message} formats={formats} runs={runs} />
              </Fragment>
            );
          })}
        </ol>
      ) : lists.pending.length === 0 && lists.morePending === 0 ? (
        <p className="chat-empty">{CHAT_MESSAGES.empty}</p>
      ) : null}
      {lists.pending.length === 0 ? null : (
        <>
          <h3
            className="pending-heading"
            id={PENDING_HEADING_ID}
            tabIndex={-1}
            {...keepFocus?.pending}
          >
            {CHAT_MESSAGES.pendingHeading}
          </h3>
          <ol className="pending-list" aria-labelledby={PENDING_HEADING_ID}>
            {lists.pending.map((row) => (
              <PendingItem
                key={row.eventId}
                row={row}
                actions={actions}
                focusHandlers={keepFocus?.pending}
              />
            ))}
          </ol>
        </>
      )}
      {lists.morePending === 0 ? null : (
        <p className="chat-note">{describeMorePending(lists.morePending)}</p>
      )}
    </>
  );
}

/**
 * "Load older messages", or while a page is on its way a button that does
 * nothing (`aria-disabled`), so that the focus stays on it.
 */
function LoadOlderButton({
  loading,
  onLoadOlder,
  focusHandlers,
}: {
  readonly loading: boolean;
  readonly onLoadOlder: (() => void) | undefined;
  readonly focusHandlers: FocusHandlers | undefined;
}) {
  return (
    <button
      type="button"
      className="chat-load-older"
      aria-disabled={loading ? "true" : undefined}
      onClick={loading ? undefined : onLoadOlder}
      {...focusHandlers}
    >
      {loading ? CHAT_MESSAGES.loadingOlder : CHAT_MESSAGES.loadOlder}
    </button>
  );
}

/** The ID of a message's body, which describes its "Run with agent". */
export function messageBodyId(messageId: string): string {
  return `message-body-${messageId}`;
}

/** The ID of a message's run form. */
export function runFormId(messageId: string): string {
  return `run-form-${messageId}`;
}

function MessageItem({
  message,
  formats,
  runs,
}: {
  readonly message: ChatMessageView;
  readonly formats: ChatTimeFormats;
  readonly runs: TimelineRuns | undefined;
}) {
  const bodyId = messageBodyId(message.id);
  const offered = runs !== undefined && canRunWith(message);
  const form =
    offered && runs.form?.messageId === message.id ? runs.form : null;
  return (
    <li className="message" data-author-kind={message.authorKind}>
      <Avatar name={message.authorName} kind={message.authorKind} />
      <p className="message-meta">
        <span className="message-author" dir="auto">
          {message.authorName}
        </span>
        <span className="message-kind">
          {AUTHOR_KIND_LABELS[message.authorKind]}
        </span>
        <time
          className="message-time"
          dateTime={message.createdAt}
          title={formatChatTime(message.createdAt, formats.full)}
        >
          {formatChatTime(message.createdAt, formats.time)}
        </time>
      </p>
      {message.authorKind === "agent" ? (
        <div className="message-body message-markdown" id={bodyId}>
          <MarkdownText text={message.body} />
        </div>
      ) : (
        <p className="message-body" id={bodyId} dir="auto">
          {message.body}
        </p>
      )}
      {offered ? (
        <button
          type="button"
          className="button-quiet message-action"
          aria-describedby={bodyId}
          aria-expanded={form !== null}
          aria-controls={form === null ? undefined : runFormId(message.id)}
          disabled={runs.state.sending}
          ref={
            runs.state.returnFocusTo === message.id
              ? runs.focus?.trigger
              : undefined
          }
          onClick={() => {
            // On an open form, from either step, it closes the form.
            if (form === null) {
              runs.actions.open(message.id);
            } else {
              runs.actions.close();
            }
          }}
        >
          {RUN_REQUEST_MESSAGES.open}
        </button>
      ) : null}
      {form === null || runs === undefined ? null : (
        <RunForm form={form} runs={runs} bodyId={bodyId} />
      )}
    </li>
  );
}

/**
 * The run form of one message: the agent, the AI provider connection, and
 * the repository, labelled, then a separate confirmation that names all
 * three, with "Cancel" first, which takes the focus. The repository list
 * offers "No repository" first, then the project's repositories that the
 * account linked on this device, by name; its hint says which ones it
 * offers, or that they cannot be read, and a sentence below it says that a
 * run goes without a repository whose folder is not in this device's list.
 * While a repository is chosen, the list and the confirmation say that the
 * names of its files and folders are sent to the provider if the agent may
 * read it. Why nothing can be requested shows in its place. While a request
 * waits, nothing can change or be sent again.
 */
function RunForm({
  form,
  runs,
  bodyId,
}: {
  readonly form: RunFormModel;
  readonly runs: TimelineRuns;
  readonly bodyId: string;
}) {
  const id = runFormId(form.messageId);
  const titleId = `${id}-title`;
  const noteId = `${id}-note`;
  const agentId = `${id}-agent`;
  const connectionId = `${id}-connection`;
  const repositoryId = `${id}-repository`;
  const repositoryHintId = `${id}-repository-hint`;
  const repositoryNotMountedId = `${id}-repository-not-mounted`;
  const repositoryFilesId = `${id}-repository-files`;
  if (form.step === "confirm") {
    const textId = `${id}-confirm-text`;
    const summaryId = `${id}-confirm-summary`;
    const notMountedId = `${id}-confirm-not-mounted`;
    const filesId = `${id}-confirm-files`;
    const describedBy = [
      textId,
      summaryId,
      ...(form.repositoryNotMounted === undefined ? [] : [notMountedId]),
      ...(form.repositoryFiles === undefined ? [] : [filesId]),
      noteId,
      bodyId,
    ].join(" ");
    return (
      <div
        className="run-form run-confirmation"
        id={id}
        role="group"
        aria-labelledby={titleId}
        aria-describedby={describedBy}
        onKeyDown={keepHeldEnter}
        {...stopFocusHandlers(runs.focus?.noted)}
      >
        <h3 id={titleId}>{RUN_REQUEST_MESSAGES.confirmTitle}</h3>
        <p id={textId}>{RUN_REQUEST_MESSAGES.confirmText}</p>
        <dl id={summaryId} className="run-confirmation-summary">
          <dt>{RUN_REQUEST_MESSAGES.agentLabel}</dt>
          <dd dir="auto">{form.agentLabel}</dd>
          <dt>{RUN_REQUEST_MESSAGES.connectionLabel}</dt>
          <dd dir="auto">{form.connectionLabel}</dd>
          <dt>{RUN_REQUEST_MESSAGES.repositoryLabel}</dt>
          <dd dir="auto">{form.repositoryLabel}</dd>
        </dl>
        {form.repositoryNotMounted === undefined ? null : (
          <p className="run-hint" id={notMountedId}>
            {form.repositoryNotMounted}
          </p>
        )}
        {form.repositoryFiles === undefined ? null : (
          <p className="run-hint" id={filesId}>
            {form.repositoryFiles}
          </p>
        )}
        <p className="run-note" id={noteId}>
          {RUN_REQUEST_MESSAGES.note}
        </p>
        {form.sending ? (
          <p className="run-sending">{RUN_REQUEST_MESSAGES.sending}</p>
        ) : null}
        <div className="run-form-actions">
          <button
            type="button"
            ref={runs.focus?.first}
            disabled={form.sending}
            onClick={() => runs.actions.cancel(form)}
          >
            {RUN_REQUEST_MESSAGES.cancel}
          </button>
          <button
            type="button"
            className="button-primary"
            disabled={form.sending}
            onClick={() => runs.actions.confirm(form)}
          >
            {RUN_REQUEST_MESSAGES.confirm}
          </button>
        </div>
      </div>
    );
  }
  return (
    <form
      className="run-form"
      id={id}
      aria-labelledby={titleId}
      aria-describedby={`${noteId} ${bodyId}`}
      onSubmit={(event) => {
        event.preventDefault();
        runs.actions.continue(form);
      }}
      {...stopFocusHandlers(runs.focus?.noted)}
    >
      <h3 id={titleId}>{RUN_REQUEST_MESSAGES.formTitle}</h3>
      {form.problem === undefined ? (
        <>
          <label htmlFor={agentId}>{RUN_REQUEST_MESSAGES.agentLabel}</label>
          <select
            id={agentId}
            ref={runs.focus?.first}
            value={form.agentId ?? ""}
            onChange={(event) => runs.actions.chooseAgent(event.target.value)}
          >
            {form.agents.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.label}
              </option>
            ))}
          </select>
          <label htmlFor={connectionId}>
            {RUN_REQUEST_MESSAGES.connectionLabel}
          </label>
          <select
            id={connectionId}
            value={form.connectionId ?? ""}
            onChange={(event) =>
              runs.actions.chooseConnection(event.target.value)
            }
          >
            {form.connections.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.label}
              </option>
            ))}
          </select>
          <label htmlFor={repositoryId}>
            {RUN_REQUEST_MESSAGES.repositoryLabel}
          </label>
          <select
            id={repositoryId}
            aria-describedby={[
              repositoryHintId,
              ...(form.repositoryNotMounted === undefined
                ? []
                : [repositoryNotMountedId]),
              ...(form.repositoryFiles === undefined
                ? []
                : [repositoryFilesId]),
            ].join(" ")}
            value={form.repositoryId ?? NO_REPOSITORY}
            onChange={(event) =>
              runs.actions.chooseRepository(event.target.value)
            }
          >
            <option value={NO_REPOSITORY}>
              {RUN_REQUEST_MESSAGES.noRepository}
            </option>
            {form.repositories.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.label}
              </option>
            ))}
          </select>
          <p className="run-hint" id={repositoryHintId}>
            {form.repositoryHint}
          </p>
          {form.repositoryNotMounted === undefined ? null : (
            <p className="run-hint" id={repositoryNotMountedId}>
              {form.repositoryNotMounted}
            </p>
          )}
          {form.repositoryFiles === undefined ? null : (
            <p className="run-hint" id={repositoryFilesId}>
              {form.repositoryFiles}
            </p>
          )}
        </>
      ) : (
        <p className="run-problem">{form.problem}</p>
      )}
      <p className="run-note" id={noteId}>
        {RUN_REQUEST_MESSAGES.note}
      </p>
      <div className="run-form-actions">
        <button type="submit" disabled={!form.canContinue}>
          {RUN_REQUEST_MESSAGES.continue}
        </button>
        <button
          type="button"
          ref={form.problem === undefined ? undefined : runs.focus?.first}
          onClick={() => runs.actions.cancel(form)}
        >
          {RUN_REQUEST_MESSAGES.cancel}
        </button>
      </div>
    </form>
  );
}

/**
 * A waiting message: its body, its state, why it was not sent, and Retry
 * and Discard where they apply. Each button names the message through the
 * body (`aria-describedby`), because every row has the same labels.
 */
function PendingItem({
  row,
  actions,
  focusHandlers,
}: {
  readonly row: PendingRow;
  readonly actions: ChatScreenActions | undefined;
  readonly focusHandlers: FocusHandlers | undefined;
}) {
  const bodyId = `pending-body-${row.eventId}`;
  return (
    <li className="pending" data-status={row.status}>
      <p className="message-body" id={bodyId} dir="auto">
        {row.body}
      </p>
      <p className="pending-status">
        {row.statusLabel}
        {row.reason === undefined ? null : (
          <span className="pending-reason">{row.reason}</span>
        )}
      </p>
      {row.canRetry || row.canDiscard ? (
        <div className="pending-actions">
          {row.canRetry ? (
            <button
              type="button"
              className="pending-action"
              aria-describedby={bodyId}
              onClick={() => actions?.retry(row.eventId)}
              {...focusHandlers}
            >
              Retry
            </button>
          ) : null}
          {row.canDiscard ? (
            <button
              type="button"
              className="pending-action"
              aria-describedby={bodyId}
              onClick={() => actions?.discard(row.eventId)}
              {...focusHandlers}
            >
              Discard
            </button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/**
 * The composer: a labelled text area and Send, in a form that takes the
 * focus without a tab stop once the last waiting message has left
 * (`focusAfterWaitingMessage`). Enter sends, and Shift+Enter adds a line
 * (`composerKeyAction`). It is disabled while the shown project is not open
 * in the main process, which is also the case without a signed-in device,
 * and read-only while a send waits for its answer. "New messages" is in the
 * form, because it stands above it at every height of the text.
 */
function Composer({
  composer,
  canWrite,
  actions,
  onShowNewest,
  newestFocus,
}: {
  readonly composer: ChatComposer;
  readonly canWrite: boolean;
  readonly actions: ChatScreenActions | undefined;
  /** Goes to the new messages; undefined while there are none. */
  readonly onShowNewest: (() => void) | undefined;
  readonly newestFocus: FocusHandlers | undefined;
}) {
  const send = () => {
    if (canWrite) {
      actions?.send();
    }
  };
  return (
    <form
      className="composer"
      id={COMPOSER_ID}
      tabIndex={-1}
      aria-label="New message"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      {onShowNewest === undefined ? null : (
        <button
          type="button"
          className="composer-newest"
          onClick={onShowNewest}
          {...newestFocus}
        >
          {CHAT_MESSAGES.newMessages}
        </button>
      )}
      <label className="composer-label" htmlFor="composer-text">
        Message
      </label>
      <textarea
        id="composer-text"
        className="composer-text"
        rows={3}
        dir="auto"
        value={composer.text}
        disabled={!canWrite}
        readOnly={composer.sending}
        aria-describedby="composer-hint composer-status"
        onChange={(event) => actions?.textChanged(event.target.value)}
        onKeyDown={(event) => {
          if (
            composerKeyAction({
              key: event.key,
              shiftKey: event.shiftKey,
              isComposing: event.nativeEvent.isComposing,
            }) === "send"
          ) {
            event.preventDefault();
            send();
          }
        }}
      />
      <p className="composer-hint" id="composer-hint">
        {canWrite ? CHAT_MESSAGES.composerHint : CHAT_MESSAGES.composerDisabled}
      </p>
      <p className="composer-status" id="composer-status" role="status">
        {composer.notice}
      </p>
      <button type="submit" className="composer-send" disabled={!canWrite}>
        Send
      </button>
    </form>
  );
}

/**
 * Follows the agent activity, this device's provider connections, and the
 * open project's repositories with this device's links (#362) while the
 * screen is shown, and carries out the run request (#35) of the project.
 * The focus goes to the form as the person opens it and goes on in it, back
 * to a message's "Run with agent" after a cancel, and to the sentence after
 * an answer; neither an answer nor a form that changes on its own takes it
 * from another place (`createRunFormFocus`). The controller starts with
 * the effect and stops with its cleanup, so that it applies answers again
 * when React's development mode runs the effect a second time. Undefined
 * without the agent bridge.
 */
function useRunRequest(
  agents: AgentBridge | undefined,
  providerConnections: ProviderConnectionsBridge | undefined,
  projectRepositories: ProjectRepositoriesBridge | undefined,
  projectId: string,
): ChatRunProps | undefined {
  const [state, setState] = useState<RunRequestState>(IDLE_RUN_REQUEST);
  const [activity, setActivity] = useState<AgentActivityView | undefined>(
    undefined,
  );
  const [connections, setConnections] = useState<
    ProviderConnectionListView | undefined
  >(undefined);
  const [repositories, setRepositories] =
    useState<RunRepositoriesSource>(undefined);
  const controller = useMemo(
    () =>
      agents === undefined
        ? undefined
        : createRunRequestController(agents, projectId, setState),
    [agents, projectId],
  );
  useEffect(() => controller?.start(), [controller]);
  useEffect(
    () => agents?.subscribeState(setActivity, () => setActivity(undefined)),
    [agents],
  );
  useEffect(
    () =>
      providerConnections?.subscribeState(setConnections, () =>
        setConnections(undefined),
      ),
    [providerConnections],
  );
  useEffect(
    () =>
      projectRepositories === undefined
        ? undefined
        : followRunRepositories(projectRepositories, setRepositories),
    [projectRepositories],
  );
  const trigger = useRef<HTMLButtonElement>(null);
  const notice = useRef<HTMLParagraphElement>(null);
  const [formFocus] = useState(createRunFormFocus);
  useEffect(() => {
    if (state.focus === "form") {
      formFocus.move();
    } else if (state.focus === "trigger") {
      trigger.current?.focus();
    } else if (state.focus === "notice") {
      formFocus.answered(notice.current, document.activeElement, document.body);
    }
  }, [state, formFocus]);
  // After every render, because the form also changes with the chat, the
  // agents, the connections, and the repositories.
  useEffect(() => {
    formFocus.changed(document.activeElement, document.body);
  });
  // Also between two renders, for a form that left the page with the focus:
  // no blur says that the person went on in the composer.
  useEffect(() => {
    const focusMoved = () =>
      formFocus.changed(document.activeElement, document.body);
    document.addEventListener("focusin", focusMoved);
    return () => document.removeEventListener("focusin", focusMoved);
  }, [formFocus]);
  return controller === undefined
    ? undefined
    : {
        state,
        activity,
        connections,
        repositories,
        actions: controller,
        focus: {
          trigger,
          notice,
          first: formFocus.first,
          noted: formFocus.noted,
        },
      };
}

/** The page as `createChatScroll` reads and scrolls it. */
function chatPage(section: RefObject<HTMLElement | null>): ChatPage {
  return {
    scroller: () => screenScroller(document),
    top: () => screenScroller(document).scrollTop,
    last: () => {
      const { scrollHeight, clientHeight } = screenScroller(document);
      return scrollHeight - clientHeight;
    },
    height: () => screenScroller(document).clientHeight,
    end: () => {
      const { scrollTop, clientHeight, scrollHeight } =
        screenScroller(document);
      const bottom = section.current?.getBoundingClientRect().bottom ?? 0;
      return chatEnd({
        top: scrollTop,
        chatBottom: bottom - scrollerTop(document),
        windowHeight: clientHeight,
        pageHeight: scrollHeight,
      });
    },
    message: (messageId) =>
      document
        .getElementById(messageBodyId(messageId))
        ?.getBoundingClientRect(),
    scrollTo: (top) => scrollScreen(document, top),
  };
}

/**
 * Keeps the newest messages, or what the person reads, in view
 * (`createChatScroll`), and follows the scrolling and the size of the chat
 * while the screen is shown.
 */
function useChatScroll(): {
  readonly scroll: ChatScroll;
  readonly end: ChatEndProps;
} {
  const section = useRef<HTMLElement>(null);
  const [newMessages, setNewMessages] = useState(false);
  const [scroll] = useState(() =>
    createChatScroll(chatPage(section), setNewMessages),
  );
  useEffect(() => {
    // The page's height changes with the chat, the composer, and the
    // commands above the chat. The column keeps its height, so the chat's
    // own height counts there.
    const sizes = new ResizeObserver(scroll.resized);
    sizes.observe(document.body);
    if (section.current !== null) {
      sizes.observe(section.current);
    }
    window.addEventListener("resize", scroll.resized);
    const stop = followScreenScroll(document, scroll.scrolled);
    return () => {
      sizes.disconnect();
      window.removeEventListener("resize", scroll.resized);
      stop();
    };
  }, [scroll]);
  return {
    scroll,
    end: { section, newMessages, showNewest: scroll.showNewest },
  };
}

/** The project's composer in `drafts`, and each change of it. */
function useKeptComposer(drafts: ChatDrafts, projectId: string): ChatComposer {
  const kept = () => drafts.composer(projectId);
  return useSyncExternalStore(drafts.subscribe, kept, kept);
}

/**
 * Follows the project's composer for `show`, so that a key in it renders the
 * composer's form again, and not the messages.
 */
function KeptComposer({
  drafts,
  projectId,
  show,
}: {
  readonly drafts: ChatDrafts;
  readonly projectId: string;
  readonly show: (composer: ChatComposer) => ReactNode;
}) {
  return show(useKeptComposer(drafts, projectId));
}

/**
 * Tells the scroll what the page shows, in layout effects, so that the page
 * is painted at its right place at once. It shows nothing itself: it is a
 * component because it follows the composer, as `KeptComposer` does.
 */
function ChatScrollFollower({
  scroll,
  view,
  projectId,
  drafts,
  formMessageId,
}: {
  readonly scroll: ChatScroll;
  readonly view: ChatScreenView;
  readonly projectId: string;
  readonly drafts: ChatDrafts;
  readonly formMessageId: string | null | undefined;
}) {
  const composer = useKeptComposer(drafts, projectId);
  useLayoutEffect(
    () => scroll.changed(describeChatScreen(view, projectId).lists),
    [scroll, view, projectId],
  );
  useLayoutEffect(() => scroll.composerChanged(composer), [scroll, composer]);
  // A form leaves the page with its message (`describeRunForm`).
  const formShown =
    formMessageId != null &&
    describeChatScreen(view, projectId).lists?.messages.some(
      ({ id }) => id === formMessageId,
    ) === true;
  useLayoutEffect(() => scroll.formChanged(formShown), [scroll, formShown]);
  return null;
}

/**
 * Follows the chat while the screen is shown, and carries out the person's
 * actions. `beforeChange` is called before each new state is rendered.
 */
function useChatScreen(
  chat: ChatBridge | undefined,
  projectId: string,
  drafts: ChatDrafts,
  beforeChange: () => void,
): Omit<ChatScreenContentProps, "projectId" | "connected" | "withComposer"> {
  const [view, setView] = useState(() =>
    initialChatScreenView(chat !== undefined),
  );
  const [olderNotice, setOlderNotice] = useState<string | undefined>(undefined);
  const controller = useMemo(
    () =>
      chat === undefined
        ? undefined
        : createChatScreen(
            chat,
            projectId,
            drafts,
            (next) => {
              beforeChange();
              setView(next);
            },
            setOlderNotice,
          ),
    [chat, projectId, drafts, beforeChange],
  );
  useEffect(() => controller?.start(), [controller]);
  return { view, olderNotice, actions: controller };
}
