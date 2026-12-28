import type { DecisionBridge } from "../shared/desktop-bridge.ts";
import type {
  AnswerDecisionRefusal,
  AnswerDecisionResult,
  DecisionProblem,
  DecisionStateView,
  DecisionView,
  DecisionsView,
} from "../shared/ipc-contract.ts";
import { afterWait, describeWait } from "./wait-text.ts";

// What the decisions screen (#43) says and does, apart from React: the
// questions that agent runs ask, and the answer of the agent's owner.

/** What the shell knows about the open project's decisions. */
export type DecisionsScreenView =
  /** Outside Electron, or the main process refused the subscription. */
  | { readonly kind: "unavailable" }
  /** Waiting for the first state. */
  | { readonly kind: "pending" }
  | { readonly kind: "known"; readonly state: DecisionsView };

export function initialDecisionsScreenView(
  bridgeAvailable: boolean,
): DecisionsScreenView {
  return bridgeAvailable ? { kind: "pending" } : { kind: "unavailable" };
}

/** The fixed texts of the decisions screen. */
export const DECISION_MESSAGES = Object.freeze({
  intro:
    "An agent that needs a person's answer asks here, and its run waits. Only the agent's owner answers, on the device that hosts the agent.",
  unavailable: "The decisions are not available.",
  pending: "Checking the decisions.",
  noProject:
    "Decisions appear once this device is signed in and the project is open.",
  loading: "Loading the decisions.",
  empty: "No decisions yet.",
  openHeading: "Waiting for an answer",
  noneOpen: "No agent waits for an answer.",
  closedHeading: "Earlier decisions",
  questionLabel: "Text from the agent",
  choicesLabel: "Answers that the agent offers",
  otherChoice: "Write my own answer",
  answerLabel: "Your answer",
  /** The text field below the offers, whose group has the label above. */
  ownAnswerLabel: "Your own answer",
  /** What an answer is, and is not: shown with every form. */
  answerNote:
    "An answer gives the agent no permission. All members of the workspace can read it, and it goes to the agent's AI provider. It cannot be changed later.",
  send: "Send answer",
  sending: "Sending the answer.",
  choose: "Choose an answer first.",
  stored: "Your answer was stored.",
  /** For one whose result did not say so, but the list does. */
  storedEarlier: "Your answer was stored. It is with the earlier decisions.",
  unknown:
    "It is not known whether the server stored the answer. If it did, the question moves to the earlier decisions. Otherwise, send the answer again.",
  repositoryUnknown: "None known on this device",
  messageUnknown: "A message that this device has not loaded",
  messageCut: "Only the beginning is shown.",
});

/**
 * Why the decisions are `unavailable`. What was loaded before stays shown,
 * and the main process loads again by itself.
 */
export const DECISION_PROBLEM_MESSAGES: Readonly<
  Record<DecisionProblem, string>
> = Object.freeze({
  not_signed_in: "The server did not accept this device's sign-in.",
  not_found: "The server did not find this project.",
  rate_limited: "The server asked to wait. Trying again in a minute.",
  unavailable: "The server could not be reached. Trying again later.",
  failed: "The decisions could not be loaded. Trying again later.",
});

/** The state of a closed decision; an open one stands in its own list. */
export const DECISION_STATE_LABELS: Readonly<
  Record<DecisionStateView, string>
> = Object.freeze({
  open: "Waiting for an answer",
  answered: "Answered",
  expired: "Not answered in time",
  ended: "Not answered before the run ended",
});

/**
 * The longest answer, in characters (code points): the contract's
 * `DECISION_LIMITS.answer`. The renderer imports no values from the
 * contract, so a test checks that they match.
 */
export const ANSWER_LIMIT = 4_000;

/** Whether an answer is longer than the main process takes. */
export function isOverAnswerLimit(text: string): boolean {
  return text.length > ANSWER_LIMIT && Array.from(text).length > ANSWER_LIMIT;
}

/**
 * Why an answer was not stored. Those that end with a wait take it as
 * words (`describeWait`).
 */
export const ANSWER_REFUSAL_MESSAGES: Readonly<
  Record<AnswerDecisionRefusal, string | ((wait: string) => string)>
> = Object.freeze({
  invalid: "The question could not be named to the server.",
  blank: "Write an answer first.",
  too_long: "The answer is too long. It holds at most 4,000 characters.",
  invalid_characters:
    "The answer holds a character that cannot be sent, such as a control character.",
  not_open: "The project is not open any more.",
  closed: "The question is not open any more.",
  not_owner: "Only the agent's owner answers.",
  not_hosted_here:
    "This device does not host the agent, or it does not know yet which device does.",
  disabled: "The agent is disabled.",
  busy: "An answer to this question is already on its way.",
  not_found:
    "The question was not found for your account, for example because you are no longer a member of the workspace.",
  forbidden:
    "The server refused: only the agent's owner answers, and only on the device that hosts the agent.",
  conflict:
    "The question is not open any more, the agent is disabled, or the project or its workspace is archived.",
  not_signed_in:
    "This device is not signed in, or the server did not accept its sign-in.",
  unavailable:
    "The server could not be reached, or this device is busy with the account. Try again later.",
  too_soon: (wait: string) =>
    `This device sent too many changes. Try again in ${wait}.`,
  rate_limited: (wait: string) =>
    `The server asked to wait: too many requests. Try again in ${wait}.`,
  failed: "The server refused the answer.",
});

/** The sentence after a refused answer. */
export function describeAnswerRefusal(result: RefusedAnswer): string {
  const entry = ANSWER_REFUSAL_MESSAGES[result.reason];
  return typeof entry === "function"
    ? entry(describeWait(result.retryAfterMs ?? 0))
    : entry;
}

/** What the "Decisions" item of a project's navigation adds to its label. */
export const DECISION_COUNT_MESSAGES = Object.freeze({
  /** The item's accessible name; it begins with the shown label. */
  label: (label: string, waiting: number): string =>
    `${label}, ${String(waiting)} ${
      waiting === 1 ? "question waits" : "questions wait"
    } for an answer from this device`,
});

/**
 * How many questions of the project `projectId` wait for an answer that this
 * device can give: the number in the project's navigation, and 0 while it is
 * not known.
 */
export function decisionsWaitingForMe(
  view: DecisionsScreenView,
  projectId: string,
): number {
  return view.kind === "known" && view.state.projectId === projectId
    ? view.state.waitingForMe
    : 0;
}

/**
 * The status sentence of the screen of `projectId`, or undefined when the
 * lists say everything.
 */
export function describeDecisionsStatus(
  view: DecisionsScreenView,
  projectId: string,
): string | undefined {
  switch (view.kind) {
    case "unavailable":
      return DECISION_MESSAGES.unavailable;
    case "pending":
      return DECISION_MESSAGES.pending;
    case "known":
      break;
  }
  const { state } = view;
  if (state.projectId !== projectId) {
    return DECISION_MESSAGES.noProject;
  }
  switch (state.status) {
    case "no_project":
      return DECISION_MESSAGES.noProject;
    case "loading":
      return DECISION_MESSAGES.loading;
    case "unavailable":
      return DECISION_PROBLEM_MESSAGES[state.problem];
    case "ready":
      return undefined;
  }
}

/** The sentence below a list that leaves some decisions out. */
export function describeMoreDecisions(
  more: number,
  kind: "open" | "closed",
): string | undefined {
  if (more === 0) {
    return undefined;
  }
  const questions =
    kind === "open"
      ? more === 1
        ? "more question waits"
        : "more questions wait"
      : more === 1
        ? "more earlier decision"
        : "more earlier decisions";
  return kind === "open"
    ? `${String(more)} ${questions} for an answer and cannot be shown here.`
    : `${String(more)} ${questions} cannot be shown here.`;
}

/** Who answers an open decision that this device cannot answer. */
export function describeAnswerer(
  decision: Pick<DecisionView, "agentOwnedByMe" | "answererName">,
): { readonly before: string; readonly name?: string; readonly after: string } {
  return decision.agentOwnedByMe
    ? {
        before:
          "You can answer on the device that hosts the agent. This is not that device, or this device does not know yet which one it is.",
        after: "",
      }
    : {
        before: "Only ",
        name: decision.answererName,
        after: ", the agent's owner, can answer.",
      };
}

/** The index of an offered answer, or another one that the person writes. */
export type AnswerChoice = number | "other";

/** What the person has put into the form of one open decision. */
export interface AnswerForm {
  readonly projectId: string;
  /** Undefined before a choice; a question without choices needs none. */
  readonly choice: AnswerChoice | undefined;
  readonly text: string;
  /**
   * `sending` until the main process answers, and `stored` from then until
   * the decision leaves the open ones; the form does not change in either.
   */
  readonly phase: "editing" | "sending" | "stored";
  /** Why the last answer was not sent or stored, or undefined. */
  readonly notice: string | undefined;
  /**
   * The refusal of `notice` and the time of its answer, so that the screen
   * says what is left of its wait when it is shown again; undefined
   * otherwise.
   */
  readonly refused:
    { readonly result: RefusedAnswer; readonly at: number } | undefined;
}

type RefusedAnswer = Extract<
  AnswerDecisionResult,
  { readonly outcome: "refused" }
>;

/** The form of a decision that nobody has touched. */
export function emptyAnswerForm(projectId: string): AnswerForm {
  return {
    projectId,
    choice: undefined,
    text: "",
    phase: "editing",
    notice: undefined,
    refused: undefined,
  };
}

/** A sentence for the screen of `projectId`, and for no other project's. */
export interface DecisionsAnnouncement {
  readonly projectId: string;
  readonly text: string;
}

/** The state of the decisions, which the shell holds. */
export interface DecisionsState {
  readonly view: DecisionsScreenView;
  /** The forms that the person has touched, by the decision's ID. */
  readonly forms: ReadonlyMap<string, AnswerForm>;
  /**
   * What became of the last answer, or of the last question that closed
   * while the person was answering it; undefined when there is none.
   */
  readonly announcement: DecisionsAnnouncement | undefined;
}

export function initialDecisionsState(
  view: DecisionsScreenView,
): DecisionsState {
  return { view, forms: new Map(), announcement: undefined };
}

/**
 * The answer that a form gives to `decision`: the text of the chosen offer,
 * or the written one; or why there is none yet.
 */
export function answerOf(
  decision: Pick<DecisionView, "choices">,
  form: Pick<AnswerForm, "choice" | "text">,
): { readonly text: string } | { readonly notice: string } {
  if (decision.choices.length > 0 && form.choice !== "other") {
    const chosen =
      form.choice === undefined ? undefined : decision.choices[form.choice];
    return chosen === undefined
      ? { notice: DECISION_MESSAGES.choose }
      : { text: chosen };
  }
  return isOverAnswerLimit(form.text)
    ? { notice: refusalText("too_long") }
    : { text: form.text };
}

function refusalText(reason: AnswerDecisionRefusal): string {
  return describeAnswerRefusal({
    outcome: "refused",
    reason,
    retryAfterMs: null,
  });
}

/**
 * What the screen says when a question closed while the person was
 * answering it, by the state it closed with, or without one that this
 * device knows. Only this device can answer a question that it has a form
 * for, so an answered one has an answer of this person: one whose result
 * did not say that it was stored.
 */
export function describeClosedWhileAnswering(
  state: DecisionStateView | undefined,
): string {
  const start = "A question closed while you were answering it";
  switch (state) {
    case "answered":
      return DECISION_MESSAGES.storedEarlier;
    case "expired":
      return `${start}: its time ended.`;
    case "ended":
      return `${start}: the run ended.`;
    case "open":
    case undefined:
      return `${start}.`;
  }
}

/** The decisions of the shell, apart from React: `createDecisions`. */
export interface DecisionsController {
  /** Follows the state. Returns the function that ends it. */
  readonly start: () => () => void;
  readonly choose: (decision: DecisionView, choice: AnswerChoice) => void;
  readonly textChanged: (decision: DecisionView, text: string) => void;
  /** Sends the answer once; nothing while one is on its way. */
  readonly send: (decision: DecisionView) => void;
  /**
   * The shell shows the screen of `projectId` now, or none (null). The
   * sentence that the screen before it showed ends. One that comes while the
   * screen of its project is not shown waits for the next visit.
   */
  readonly screenShown: (projectId: string | null) => void;
  /** The account's session ended: forgets every form. */
  readonly sessionEnded: () => void;
}

/**
 * The logic of the decisions, which the shell drives while it is mounted: the
 * navigation shows how many questions wait, and a started answer outlives the
 * screen, which leaves the page with every other screen and project.
 *
 * - An answer goes to the main process as the person wrote or chose it, once
 *   per press, and never again on its own. The form does not change until the
 *   result.
 * - The text stays in the form until the server stored the answer or the
 *   question closed: a refusal and an uncertain result keep it.
 * - A question can close while the person answers it: an answer whose result
 *   was lost is stored after all, its time ended, or its run did. Its form
 *   then goes, and the screen says so. Only a loaded list of the same project
 *   says that a question closed, because an empty one can also mean a lost
 *   connection, and only one that leaves no open question out.
 * - The end of the account's session forgets the forms and drops the result
 *   of an answer on its way, because another account on this device can open
 *   the same project.
 */
export function createDecisions(
  bridge: Pick<DecisionBridge, "subscribeState" | "answer">,
  onState: (state: DecisionsState) => void,
  now: () => number = Date.now,
): DecisionsController {
  let state = initialDecisionsState({ kind: "pending" });
  /** The project whose screen the shell shows, or null. */
  let shown: string | null = null;
  const set = (next: Partial<DecisionsState>) => {
    state = { ...state, ...next };
    onState(state);
  };
  const withForm = (
    decisionId: string,
    form: AnswerForm | undefined,
  ): ReadonlyMap<string, AnswerForm> => {
    const forms = new Map(state.forms);
    if (form === undefined) {
      forms.delete(decisionId);
    } else {
      forms.set(decisionId, form);
    }
    return forms;
  };
  /** The open project's ID, while its decisions are on the screen. */
  const projectOf = (decision: DecisionView): string | undefined => {
    const { view } = state;
    return view.kind === "known" &&
      view.state.projectId !== null &&
      view.state.openDecisions.some(({ id }) => id === decision.id)
      ? view.state.projectId
      : undefined;
  };
  /** Whether a question of a form is closed, as the last state says. */
  const closing = (
    decisionId: string,
    form: AnswerForm,
  ):
    | { readonly closed: false }
    | { readonly closed: true; readonly as: DecisionStateView | undefined } => {
    const { view } = state;
    if (
      view.kind !== "known" ||
      view.state.status !== "ready" ||
      view.state.projectId !== form.projectId ||
      view.state.openDecisions.some(({ id }) => id === decisionId)
    ) {
      return { closed: false };
    }
    const as = view.state.closedDecisions.find(
      ({ id }) => id === decisionId,
    )?.state;
    // A list that leaves open questions out can leave this one out.
    return as === undefined && view.state.moreOpenDecisions > 0
      ? { closed: false }
      : { closed: true, as };
  };
  const change = (
    decision: DecisionView,
    changed: Pick<AnswerForm, "choice"> | Pick<AnswerForm, "text">,
  ) => {
    const projectId = projectOf(decision);
    if (projectId === undefined) {
      return;
    }
    const form = state.forms.get(decision.id) ?? emptyAnswerForm(projectId);
    if (form.phase === "editing") {
      set({
        forms: withForm(decision.id, {
          ...form,
          ...changed,
          notice: undefined,
          refused: undefined,
        }),
      });
    }
  };
  const viewChanged = (view: DecisionsScreenView) => {
    state = { ...state, view };
    const forms = new Map(state.forms);
    let { announcement } = state;
    for (const [decisionId, form] of state.forms) {
      const end = closing(decisionId, form);
      // The result of an answer on its way says what became of it.
      if (end.closed && form.phase !== "sending") {
        forms.delete(decisionId);
        if (form.phase === "editing" && hasContent(form)) {
          announcement = {
            projectId: form.projectId,
            text: describeClosedWhileAnswering(end.as),
          };
        }
      }
    }
    set({ forms, announcement });
  };

  return Object.freeze({
    start: () =>
      bridge.subscribeState(
        (next) => viewChanged({ kind: "known", state: next }),
        () => viewChanged({ kind: "unavailable" }),
      ),
    choose: (decision: DecisionView, choice: AnswerChoice) =>
      change(decision, { choice }),
    textChanged: (decision: DecisionView, text: string) =>
      change(decision, { text }),
    send: (decision: DecisionView) => {
      const projectId = projectOf(decision);
      if (projectId === undefined) {
        return;
      }
      const form = state.forms.get(decision.id) ?? emptyAnswerForm(projectId);
      if (form.phase !== "editing") {
        return;
      }
      const answer = answerOf(decision, form);
      if ("notice" in answer) {
        set({
          forms: withForm(decision.id, {
            ...form,
            notice: answer.notice,
            refused: undefined,
          }),
          announcement: undefined,
        });
        return;
      }
      const sent: AnswerForm = {
        ...form,
        phase: "sending",
        notice: undefined,
        refused: undefined,
      };
      set({ forms: withForm(decision.id, sent), announcement: undefined });
      const answered = (result: AnswerDecisionResult) => {
        // Only the end of the session replaces the form meanwhile.
        if (state.forms.get(decision.id) !== sent) {
          return;
        }
        const end = closing(decision.id, sent);
        if (result.outcome === "ok") {
          set({
            forms: withForm(
              decision.id,
              end.closed ? undefined : { ...sent, phase: "stored" },
            ),
            announcement: { projectId, text: DECISION_MESSAGES.stored },
          });
          return;
        }
        if (end.closed) {
          set({
            forms: withForm(decision.id, undefined),
            announcement: {
              projectId,
              text: describeClosedWhileAnswering(end.as),
            },
          });
          return;
        }
        set({
          forms: withForm(decision.id, {
            ...form,
            ...(result.outcome === "refused"
              ? {
                  notice: describeAnswerRefusal(result),
                  refused: { result, at: now() },
                }
              : { notice: DECISION_MESSAGES.unknown, refused: undefined }),
          }),
        });
      };
      bridge.answer(projectId, decision.id, answer.text).then(
        answered,
        // The call itself failed, so nothing says whether it was stored.
        () => answered({ outcome: "unknown" }),
      );
    },
    screenShown: (projectId: string | null) => {
      const before = shown;
      shown = projectId;
      if (projectId === before) {
        return;
      }
      const { announcement } = state;
      const forms = new Map(state.forms);
      for (const [decisionId, form] of forms) {
        if (form.projectId === projectId && form.refused !== undefined) {
          const { result, at } = form.refused;
          const notice = describeAnswerRefusal(afterWait(result, now() - at));
          forms.set(decisionId, { ...form, notice });
        }
      }
      set({
        forms,
        announcement:
          announcement?.projectId === before ? undefined : announcement,
      });
    },
    sessionEnded: () => set({ forms: new Map(), announcement: undefined }),
  });
}

/** Whether a form holds something that the person would lose with it. */
function hasContent(form: AnswerForm): boolean {
  return form.choice !== undefined || form.text.trim() !== "";
}
