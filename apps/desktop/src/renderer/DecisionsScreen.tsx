import {
  useEffect,
  useId,
  useMemo,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { DecisionBridge } from "../shared/desktop-bridge.ts";
import type { DecisionView, DecisionsView } from "../shared/ipc-contract.ts";
import { agentTimeFormat, formatAgentTime } from "./agent-view.ts";
import { useFocusAfterLeave, type FocusHandlers } from "./AgentPanel.tsx";
import { Avatar } from "./Avatar.tsx";
import {
  createDecisions,
  DECISION_MESSAGES,
  DECISION_STATE_LABELS,
  describeAnswerer,
  describeDecisionsStatus,
  describeMoreDecisions,
  emptyAnswerForm,
  initialDecisionsScreenView,
  initialDecisionsState,
  type AnswerChoice,
  type AnswerForm,
  type DecisionsController,
  type DecisionsState,
} from "./decisions-view.ts";

// The decisions of the open project (#43): the questions that agent runs ask
// (#42), first the open ones with a form for the agent's owner, then the
// earlier ones with their answers.

const DECISIONS_TITLE_ID = "decisions-title";

/** What the shell holds of the decisions, while it is mounted. */
export interface HeldDecisions {
  readonly state: DecisionsState;
  /** Undefined without the bridge, so outside Electron. */
  readonly actions: DecisionsController | undefined;
}

/**
 * Follows the decisions while the shell is mounted, for the number in the
 * navigation and for the screen, and holds the answers that the person has
 * begun, which outlive the screen. `shownProject` is the project whose
 * decisions screen the shell shows, or null. It starts with `initialState`
 * when there is one, for tests and previews.
 */
export function useHeldDecisions(
  bridge: DecisionBridge | undefined,
  shownProject: string | null,
  initialState?: DecisionsView | undefined,
): HeldDecisions {
  const [state, setState] = useState(() =>
    initialDecisionsState(
      initialState === undefined
        ? initialDecisionsScreenView(bridge !== undefined)
        : { kind: "known", state: initialState },
    ),
  );
  const controller = useMemo(
    () =>
      bridge === undefined ? undefined : createDecisions(bridge, setState),
    [bridge],
  );
  useEffect(() => controller?.start(), [controller]);
  useEffect(
    () => controller?.screenShown(shownProject),
    [controller, shownProject],
  );
  return { state, actions: controller };
}

/** The screen's title, which takes the focus once a form has left. */
function decisionsTitle(page: Document): HTMLElement | null {
  return page.getElementById(DECISIONS_TITLE_ID);
}

/** A time in the person's locale and time zone, also machine-readable. */
function Time({
  at,
  format,
}: {
  readonly at: string;
  readonly format: Intl.DateTimeFormat;
}) {
  return <time dateTime={at}>{formatAgentTime(at, format)}</time>;
}

/**
 * The part that holds what an agent wrote, behind a mark and under a label
 * that says so. It is a group with this name, so that a screen reader says
 * where the agent's words begin and end.
 */
function AgentPart({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="agent-text-box" role="group" aria-labelledby={id}>
      <p className="agent-text-label" id={id}>
        {label}
      </p>
      {children}
    </div>
  );
}

/** A question: plain text with its line breaks, never markup or a link. */
function AgentQuestion({ text }: { readonly text: string }) {
  return (
    <AgentPart label={DECISION_MESSAGES.questionLabel}>
      <p className="agent-text" dir="auto">
        {text}
      </p>
    </AgentPart>
  );
}

/** The facts of a question, which come from the application itself. */
function DecisionFacts({
  decision,
  format,
}: {
  readonly decision: DecisionView;
  readonly format: Intl.DateTimeFormat;
}) {
  const { message, repositoryName } = decision;
  return (
    <dl className="decision-facts">
      <dt>Repository</dt>
      {repositoryName === null ? (
        <dd>{DECISION_MESSAGES.repositoryUnknown}</dd>
      ) : (
        <dd dir="auto">{repositoryName}</dd>
      )}
      <dt>Run started by</dt>
      {message === null ? (
        <dd>{DECISION_MESSAGES.messageUnknown}</dd>
      ) : (
        <dd>
          <span className="decision-message-author" dir="auto">
            {message.authorName}
          </span>
          <span className="decision-message" dir="auto">
            {message.text}
          </span>
          {message.cut ? (
            <span className="decision-message-cut">
              {DECISION_MESSAGES.messageCut}
            </span>
          ) : null}
        </dd>
      )}
      <dt>Asked</dt>
      <dd>
        <Time at={decision.createdAt} format={format} />
      </dd>
      <dt>Open until</dt>
      <dd>
        <Time at={decision.expiresAt} format={format} />
      </dd>
    </dl>
  );
}

/**
 * Keeps Enter on a choice from sending the form, as browsers do for a radio
 * button: an answer cannot be changed later, so only the button sends.
 */
function keepEnter(event: KeyboardEvent) {
  if (event.key === "Enter") {
    event.preventDefault();
  }
}

/**
 * The answer of the agent's owner: the offered answers, if any, with one
 * that the person writes, or the text alone. The offers are the agent's
 * words, so they stand in its marked part, and the application's own choice
 * outside it. In the text, Enter adds a line. While an answer is on its way
 * the form stays where it is and does not change, so that the focus stays on
 * the button.
 */
function AnswerFormFields({
  decision,
  form,
  actions,
  focusHandlers,
}: {
  readonly decision: DecisionView;
  readonly form: AnswerForm;
  readonly actions: DecisionsController | undefined;
  readonly focusHandlers: FocusHandlers | undefined;
}) {
  const id = useId();
  const fixed = form.phase !== "editing";
  const writes = decision.choices.length === 0 || form.choice === "other";
  const option = (choice: AnswerChoice, label: ReactNode) => (
    <label className="answer-choice" key={choice}>
      <input
        type="radio"
        name={`${id}-choice`}
        checked={form.choice === choice}
        aria-disabled={fixed}
        onChange={() => actions?.choose(decision, choice)}
        {...focusHandlers}
      />
      {label}
    </label>
  );
  return (
    <form
      className="answer-form"
      aria-label={`Answer to ${decision.agentName}`}
      onSubmit={(event) => {
        event.preventDefault();
        actions?.send(decision);
      }}
    >
      {decision.choices.length === 0 ? null : (
        <fieldset
          className="answer-choices"
          aria-describedby={`${id}-status`}
          onKeyDown={keepEnter}
        >
          <legend>{DECISION_MESSAGES.answerLabel}</legend>
          <AgentPart label={DECISION_MESSAGES.choicesLabel}>
            {decision.choices.map((text, index) =>
              option(index, <span dir="auto">{text}</span>),
            )}
          </AgentPart>
          {option("other", <span>{DECISION_MESSAGES.otherChoice}</span>)}
        </fieldset>
      )}
      {writes ? (
        <>
          <label htmlFor={`${id}-text`}>
            {decision.choices.length === 0
              ? DECISION_MESSAGES.answerLabel
              : DECISION_MESSAGES.ownAnswerLabel}
          </label>
          <textarea
            id={`${id}-text`}
            className="answer-text"
            rows={3}
            dir="auto"
            value={form.text}
            readOnly={fixed}
            aria-describedby={`${id}-note ${id}-status`}
            onChange={(event) =>
              actions?.textChanged(decision, event.target.value)
            }
            {...focusHandlers}
          />
        </>
      ) : null}
      <p className="answer-note" id={`${id}-note`}>
        {DECISION_MESSAGES.answerNote}
      </p>
      <p
        className="answer-status"
        id={`${id}-status`}
        role="status"
        data-status={form.notice === undefined ? undefined : "not_sent"}
      >
        {form.phase === "sending" ? DECISION_MESSAGES.sending : form.notice}
      </p>
      {form.phase === "stored" ? (
        // For the eye until the question moves away; the screen's own status
        // says it aloud.
        <p className="answer-status">{DECISION_MESSAGES.stored}</p>
      ) : null}
      <button
        type="submit"
        aria-describedby={`${id}-note`}
        aria-disabled={fixed}
        {...focusHandlers}
      >
        {DECISION_MESSAGES.send}
      </button>
    </form>
  );
}

/** Who answers a question that this device cannot answer. */
function Answerer({ decision }: { readonly decision: DecisionView }) {
  const answerer = describeAnswerer(decision);
  return (
    <p className="decision-note">
      {answerer.before}
      {answerer.name === undefined ? null : (
        <span dir="auto">{answerer.name}</span>
      )}
      {answerer.after}
    </p>
  );
}

/**
 * An open question in a box, because it waits for an answer: first what the
 * application knows, then the agent's own text in its marked part, and then
 * the form, or who answers instead.
 */
function OpenDecision({
  decision,
  form,
  format,
  actions,
  focusHandlers,
}: {
  readonly decision: DecisionView;
  readonly form: AnswerForm;
  readonly format: Intl.DateTimeFormat;
  readonly actions: DecisionsController | undefined;
  readonly focusHandlers: FocusHandlers | undefined;
}) {
  return (
    <li className="decision">
      <h4 className="decision-agent">
        <Avatar name={decision.agentName} kind="agent" />
        <span>
          Question from <span dir="auto">{decision.agentName}</span>
        </span>
      </h4>
      <DecisionFacts decision={decision} format={format} />
      <AgentQuestion text={decision.question} />
      {decision.answerableHere || decision.choices.length === 0 ? null : (
        <AgentPart label={DECISION_MESSAGES.choicesLabel}>
          <ul className="agent-text-choices">
            {decision.choices.map((choice, index) => (
              <li key={index}>
                <span dir="auto">{choice}</span>
              </li>
            ))}
          </ul>
        </AgentPart>
      )}
      {decision.answerableHere ? (
        <AnswerFormFields
          decision={decision}
          form={form}
          actions={actions}
          focusHandlers={focusHandlers}
        />
      ) : (
        <Answerer decision={decision} />
      )}
    </li>
  );
}

/** An earlier decision: how it closed, the question, and the answer. */
function ClosedDecision({
  decision,
  format,
}: {
  readonly decision: DecisionView;
  readonly format: Intl.DateTimeFormat;
}) {
  const { answer, closedAt, state } = decision;
  return (
    <li className="decision-closed" data-state={state}>
      <h4 className="decision-agent">
        <span>
          Question from <span dir="auto">{decision.agentName}</span>
        </span>
      </h4>
      <p className="decision-state">
        <span className="decision-dot" aria-hidden="true" />
        {DECISION_STATE_LABELS[state]}
        {closedAt === null ? null : <Time at={closedAt} format={format} />}
      </p>
      <AgentQuestion text={decision.question} />
      {answer === null ? null : (
        <div className="decision-answer">
          <p className="decision-answer-label">
            Answer from <span dir="auto">{answer.authorName}</span>
          </p>
          <p className="decision-answer-text" dir="auto">
            {answer.text}
          </p>
        </div>
      )}
    </li>
  );
}

/** A sentence below a list, or nothing. */
function ListNote({ text }: { readonly text: string | undefined }) {
  return text === undefined ? null : <p className="decision-note">{text}</p>;
}

/**
 * The lists of the open project. While they are not loaded, the status says
 * why, so only a loaded list says that there is nothing.
 */
function DecisionLists({
  view,
  held,
  focusHandlers,
}: {
  readonly view: DecisionsView;
  readonly held: HeldDecisions;
  readonly focusHandlers: FocusHandlers | undefined;
}) {
  const { openDecisions, closedDecisions, projectId } = view;
  const loaded = view.status === "ready";
  const none = openDecisions.length === 0 && closedDecisions.length === 0;
  if (projectId === null || (none && !loaded)) {
    return null;
  }
  if (none && view.moreOpenDecisions + view.moreClosedDecisions === 0) {
    return <p>{DECISION_MESSAGES.empty}</p>;
  }
  const format = agentTimeFormat();
  const noneOpen = openDecisions.length === 0 && view.moreOpenDecisions === 0;
  return (
    <>
      {noneOpen && !loaded ? null : (
        <section className="decision-section">
          <h3 id="open-decisions-title">{DECISION_MESSAGES.openHeading}</h3>
          <ListNote text={noneOpen ? DECISION_MESSAGES.noneOpen : undefined} />
          {openDecisions.length === 0 ? null : (
            <ul
              className="decision-list"
              aria-labelledby="open-decisions-title"
            >
              {openDecisions.map((decision) => (
                <OpenDecision
                  key={decision.id}
                  decision={decision}
                  form={
                    held.state.forms.get(decision.id) ??
                    emptyAnswerForm(projectId)
                  }
                  format={format}
                  actions={held.actions}
                  focusHandlers={focusHandlers}
                />
              ))}
            </ul>
          )}
          <ListNote
            text={describeMoreDecisions(view.moreOpenDecisions, "open")}
          />
        </section>
      )}
      {closedDecisions.length === 0 && view.moreClosedDecisions === 0 ? null : (
        <section className="decision-section">
          <h3 id="closed-decisions-title">{DECISION_MESSAGES.closedHeading}</h3>
          <ul
            className="decision-list"
            aria-labelledby="closed-decisions-title"
          >
            {closedDecisions.map((decision) => (
              <ClosedDecision
                key={decision.id}
                decision={decision}
                format={format}
              />
            ))}
          </ul>
          <ListNote
            text={describeMoreDecisions(view.moreClosedDecisions, "closed")}
          />
        </section>
      )}
    </>
  );
}

/**
 * The decisions screen of `projectId`, without its state. When the title
 * takes the focus from a form that left, it comes into view with the
 * sentence below it that says why: the form can have stood far below.
 */
export function DecisionsScreenContent({
  projectId,
  held,
  focusHandlers,
}: {
  readonly projectId: string;
  readonly held: HeldDecisions;
  readonly focusHandlers?: FocusHandlers | undefined;
}) {
  const { view, announcement } = held.state;
  return (
    <section className="decisions" aria-labelledby={DECISIONS_TITLE_ID}>
      <h2
        id={DECISIONS_TITLE_ID}
        tabIndex={-1}
        onFocus={(event) => {
          focusHandlers?.onFocus(event);
          event.currentTarget.scrollIntoView({ block: "nearest" });
        }}
        onBlur={focusHandlers?.onBlur}
      >
        Decisions
      </h2>
      <p className="decision-note">{DECISION_MESSAGES.intro}</p>
      <p className="decisions-status" role="status">
        {describeDecisionsStatus(view, projectId)}
      </p>
      <p className="decisions-status" role="status">
        {announcement?.projectId === projectId ? announcement.text : undefined}
      </p>
      {view.kind === "known" && view.state.projectId === projectId ? (
        <DecisionLists
          view={view.state}
          held={held}
          focusHandlers={focusHandlers}
        />
      ) : null}
    </section>
  );
}

/**
 * The decisions screen. A form leaves the page when its question closes,
 * also from below the focus; the title then takes it.
 */
export function DecisionsScreen({
  projectId,
  held,
}: {
  readonly projectId: string;
  readonly held: HeldDecisions;
}) {
  const focusHandlers = useFocusAfterLeave(held.state, decisionsTitle);
  return (
    <DecisionsScreenContent
      projectId={projectId}
      held={held}
      focusHandlers={focusHandlers}
    />
  );
}
