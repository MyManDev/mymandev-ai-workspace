import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import type { DecisionsView, DecisionView } from "../shared/ipc-contract.ts";
import { agentTimeFormat, formatAgentTime } from "./agent-view.ts";
import {
  DecisionsScreenContent,
  type HeldDecisions,
} from "./DecisionsScreen.tsx";
import {
  DECISION_MESSAGES,
  type AnswerForm,
  type DecisionsController,
} from "./decisions-view.ts";

const PROJECT = "project-a";

function decision(changes: Partial<DecisionView> = {}): DecisionView {
  return {
    id: "decision-1",
    state: "open",
    question: "Which license should the file carry?",
    choices: [],
    createdAt: "2026-11-06T09:00:00.000Z",
    expiresAt: "2026-11-07T09:00:00.000Z",
    closedAt: null,
    agentName: "Builder",
    agentLabel: "Builder",
    agentOwnedByMe: true,
    answererName: "Ada",
    answerableHere: true,
    repositoryName: "web",
    message: { authorName: "Ada", text: "Add a license.", cut: false },
    answer: null,
    ...changes,
  };
}

function known(changes: Partial<DecisionsView> = {}): DecisionsView {
  return {
    revision: 1,
    status: "ready",
    workspaceId: "workspace-a",
    projectId: PROJECT,
    openDecisions: [],
    moreOpenDecisions: 0,
    closedDecisions: [],
    moreClosedDecisions: 0,
    waitingForMe: 0,
    ...changes,
  } as DecisionsView;
}

function held(
  view: DecisionsView,
  forms: ReadonlyMap<string, AnswerForm> = new Map(),
  actions?: DecisionsController,
  announcement?: string,
): HeldDecisions {
  return {
    state: {
      view: { kind: "known", state: view },
      forms,
      announcement:
        announcement === undefined
          ? undefined
          : { projectId: PROJECT, text: announcement },
    },
    actions,
  };
}

function render(value: HeldDecisions): string {
  return renderToString(
    <DecisionsScreenContent projectId={PROJECT} held={value} />,
  ).replace(/<!-- -->/g, "");
}

/** The marked part of an agent's text: a group named by its own label. */
function agentPart(label: string, content: string): RegExp {
  return new RegExp(
    `<div class="agent-text-box" role="group" aria-labelledby="([^"]+)"><p class="agent-text-label" id="\\1">${label}</p>${content}</div>`,
  );
}

function form(changes: Partial<AnswerForm> = {}): Map<string, AnswerForm> {
  return new Map([
    [
      "decision-1",
      {
        projectId: PROJECT,
        choice: undefined,
        text: "",
        phase: "editing" as const,
        notice: undefined,
        refused: undefined,
        ...changes,
      },
    ],
  ]);
}

test("two own agents with one name are told apart in the titles and in the name of the answer's form", () => {
  const html = render(
    held(
      known({
        openDecisions: [decision({ agentLabel: "Builder (1)" })],
        closedDecisions: [
          decision({
            id: "decision-2",
            state: "expired",
            closedAt: "2026-11-05T09:00:00.000Z",
            agentLabel: "Builder (2)",
            answerableHere: false,
          }),
        ],
      }),
    ),
  );
  expect(html.match(/Question from <span dir="auto">[^<]*/g)).toEqual([
    'Question from <span dir="auto">Builder (1)',
    'Question from <span dir="auto">Builder (2)',
  ]);
  expect(html).toContain('aria-label="Answer to Builder (1)"');
});

test("an open question shows the application's own facts first, then the agent's text under a label that says whose it is", () => {
  const html = render(held(known({ openDecisions: [decision()] })));
  const format = agentTimeFormat();
  const time = (at: string) =>
    `<time dateTime="${at}">${formatAgentTime(at, format)}</time>`;

  expect(html).toContain(
    'Question from <span dir="auto">Builder</span></span></h4>',
  );
  expect(html).toContain(
    `<dl class="decision-facts"><dt>Repository</dt><dd dir="auto">web</dd><dt>Run started by</dt><dd><span class="decision-message-author" dir="auto">Ada</span><span class="decision-message" dir="auto">Add a license.</span></dd><dt>Asked</dt><dd>${time("2026-11-06T09:00:00.000Z")}</dd><dt>Open until</dt><dd>${time("2026-11-07T09:00:00.000Z")}</dd></dl>`,
  );
  expect(html).toMatch(
    agentPart(
      "Text from the agent",
      '<p class="agent-text" dir="auto">Which license should the file carry\\?</p>',
    ),
  );
  expect(html.indexOf("decision-facts")).toBeLessThan(
    html.indexOf("agent-text-box"),
  );
  expect(html.indexOf("agent-text-box")).toBeLessThan(
    html.indexOf("answer-form"),
  );
});

test("what this device does not know is said as not known, and a cut message says so", () => {
  const html = render(
    held(
      known({
        openDecisions: [
          decision({ repositoryName: null, message: null }),
          decision({
            id: "decision-2",
            message: { authorName: "Bob", text: "Long", cut: true },
          }),
        ],
      }),
    ),
  );
  expect(html).toContain("<dd>None known on this device</dd>");
  expect(html).toContain("<dd>A message that this device has not loaded</dd>");
  expect(html.match(/Only the beginning is shown\./g)).toHaveLength(1);
});

test("texts of agents and people stay text: no markup and no link", () => {
  const text = 'See <a href="https://example.com">this</a> https://example.com';
  const html = render(
    held(
      known({
        openDecisions: [
          decision({ question: text, choices: [text, "No"] }),
          decision({
            id: "decision-2",
            question: text,
            choices: [text, "No"],
            answerableHere: false,
            message: { authorName: text, text, cut: false },
          }),
        ],
        closedDecisions: [
          decision({
            id: "decision-3",
            state: "answered",
            closedAt: "2026-11-06T10:00:00.000Z",
            question: text,
            answer: {
              authorName: "Ada",
              text,
              answeredAt: "2026-11-06T10:00:00.000Z",
            },
          }),
        ],
      }),
    ),
  );
  expect(html).not.toMatch(/<a[\s>]/);
  expect(html.match(/&lt;a href=/g)).toHaveLength(8);
});

test("the owner on the host device gets the form with the note about what an answer is, and nobody else does", () => {
  const mine = render(held(known({ openDecisions: [decision()] })));
  expect(mine).toContain("<textarea");
  expect(mine).toContain(
    "An answer gives the agent no permission. All members of the workspace can read it, and it goes to the agent&#x27;s AI provider. It cannot be changed later.",
  );
  expect(mine).toMatch(/<button type="submit"[^>]*>Send answer<\/button>/);

  const theirs = render(
    held(
      known({
        openDecisions: [
          decision({
            agentOwnedByMe: false,
            answererName: "Bob",
            answerableHere: false,
            choices: ["Yes", "No"],
          }),
        ],
      }),
    ),
  );
  expect(theirs).toContain(
    '<p class="decision-note">Only <span dir="auto">Bob</span>, the agent&#x27;s owner, can answer.</p>',
  );
  // The offers are still shown, as the agent's text.
  expect(theirs).toMatch(
    agentPart(
      "Answers that the agent offers",
      '<ul class="agent-text-choices"><li><span dir="auto">Yes</span></li><li><span dir="auto">No</span></li></ul>',
    ),
  );
  const elsewhere = render(
    held(known({ openDecisions: [decision({ answerableHere: false })] })),
  );
  expect(elsewhere).toContain(
    "You can answer on the device that hosts the agent.",
  );
  for (const html of [theirs, elsewhere]) {
    expect(html).not.toMatch(/<(?:form|textarea|button|input)[\s>]/);
  }
});

test("a question with offers shows them as choices in the agent's marked part, the own answer outside it, and the text field only for that", () => {
  const view = known({
    openDecisions: [decision({ choices: ["MIT", "Apache 2.0"] })],
  });
  const untouched = render(held(view));
  expect(untouched).toMatch(
    /<legend>Your answer<\/legend><div class="agent-text-box" role="group" aria-labelledby="([^"]+)"><p class="agent-text-label" id="\1">Answers that the agent offers<\/p>(?:<label class="answer-choice"><input type="radio"[^>]*\/><span dir="auto">(?:MIT|Apache 2\.0)<\/span><\/label>){2}<\/div><label class="answer-choice"><input type="radio"[^>]*\/><span>Write my own answer<\/span><\/label><\/fieldset>/,
  );
  expect(untouched.match(/<input type="radio"/g)).toHaveLength(3);
  expect(untouched).not.toMatch(/ checked=/);
  expect(untouched).not.toContain("<textarea");

  const chosen = render(held(view, form({ choice: 1 })));
  expect(chosen).toMatch(
    /<input[^>]* checked=""[^>]*\/><span dir="auto">Apache 2\.0<\/span>/,
  );
  expect(chosen).not.toContain("<textarea");

  const other = render(held(view, form({ choice: "other", text: "GPL" })));
  expect(other).toMatch(
    /<label for="([^"]+)">Your own answer<\/label><textarea id="\1"[^>]*>GPL<\/textarea>/,
  );
});

test("while an answer is on its way the form stays, says so, and does nothing", () => {
  const view = known({ openDecisions: [decision()] });
  const sending = render(held(view, form({ text: "MIT", phase: "sending" })));
  expect(sending).toMatch(/<textarea[^>]* readOnly=""[^>]*>MIT<\/textarea>/);
  expect(sending).toMatch(
    /<button type="submit"[^>]* aria-disabled="true"[^>]*>Send answer/,
  );
  // A disabled button would drop the focus to the page.
  expect(sending).not.toMatch(/ disabled=/);
  expect(sending).toMatch(/role="status">Sending the answer\.<\/p>/);
  expect(sending).not.toContain("data-status");

  const refused = render(
    held(view, form({ text: "MIT", notice: "The agent is disabled." })),
  );
  expect(refused).toMatch(
    /role="status" data-status="not_sent">The agent is disabled\.<\/p>/,
  );
  expect(refused).toContain('aria-disabled="false"');

  // A stored one says so beside its button, and aloud only once: in the
  // screen's own status.
  const stored = render(
    held(
      view,
      form({ text: "MIT", phase: "stored" }),
      undefined,
      DECISION_MESSAGES.stored,
    ),
  );
  expect(stored).toContain(
    '<p class="answer-status">Your answer was stored.</p><button',
  );
  expect(stored.match(/role="status">Your answer was stored\./g)).toHaveLength(
    1,
  );
  expect(stored).toMatch(/<button type="submit"[^>]* aria-disabled="true"/);
});

test("the form hands each change on for its own question, and only its submit sends", () => {
  const asked = decision({ choices: ["Yes", "No"] });
  const calls: unknown[] = [];
  const actions = {
    choose: (...args: unknown[]) => calls.push(["choose", ...args]),
    textChanged: (...args: unknown[]) => calls.push(["text", ...args]),
    send: (...args: unknown[]) => calls.push(["send", ...args]),
  } as unknown as DecisionsController;
  const page = rendered(
    held(
      known({ openDecisions: [asked] }),
      form({ choice: "other", text: "Hm" }),
      actions,
    ),
  );
  const [yes, , other] = page.filter(({ type }) => type === "input");
  yes?.props.onChange?.({ target: { value: "" } });
  other?.props.onChange?.({ target: { value: "" } });
  page
    .find(({ type }) => type === "textarea")
    ?.props.onChange?.({ target: { value: "Hmm" } });
  // Enter adds a line: the field has no key of its own.
  expect(
    page.find(({ type }) => type === "textarea")?.props.onKeyDown,
  ).toBeUndefined();
  expect(calls).toEqual([
    ["choose", asked, 0],
    ["choose", asked, "other"],
    ["text", asked, "Hmm"],
  ]);
  let prevented = false;
  page
    .find(({ type }) => type === "form")
    ?.props.onSubmit?.({
      preventDefault: () => {
        prevented = true;
      },
    });
  expect(prevented).toBe(true);
  expect(calls.at(-1)).toEqual(["send", asked]);
});

test("Enter on a choice sends nothing, because a browser would submit the form with it, and every other key keeps its meaning", () => {
  const page = rendered(
    held(known({ openDecisions: [decision({ choices: ["Yes", "No"] })] })),
  );
  const fieldset = page.find(({ type }) => type === "fieldset");
  const prevents = (key: string) => {
    let prevented = false;
    fieldset?.props.onKeyDown?.({
      key,
      preventDefault: () => {
        prevented = true;
      },
    });
    return prevented;
  };
  expect(prevents("Enter")).toBe(true);
  for (const key of [" ", "ArrowDown", "ArrowUp", "Tab"]) {
    expect(prevents(key)).toBe(false);
  }
  const inside: ReactElement<Props, string>[] = [];
  collect(fieldset?.props.children, inside);
  expect(inside.filter(({ type }) => type === "input")).toHaveLength(3);
  expect(inside.filter(({ type }) => type === "button")).toHaveLength(0);
});

test("the title comes into view with the focus, because the form that it takes it from can stand far below", () => {
  const page = rendered(held(known()));
  const title = page.find(({ type }) => type === "h2");
  const scrolled: unknown[] = [];
  title?.props.onFocus?.({
    currentTarget: {
      scrollIntoView: (options: unknown) => scrolled.push(options),
    },
  });
  expect(scrolled).toEqual([{ block: "nearest" }]);
});

test("the earlier decisions say how each closed, in text beside its mark, with the answer and its author", () => {
  const closed = (id: string, state: DecisionView["state"]) =>
    decision({
      id,
      state,
      closedAt: "2026-11-06T10:00:00.000Z",
      answer:
        state === "answered"
          ? {
              authorName: "Ada",
              text: "MIT\nfor all files",
              answeredAt: "2026-11-06T10:00:00.000Z",
            }
          : null,
    });
  const html = render(
    held(
      known({
        closedDecisions: [
          closed("decision-1", "answered"),
          closed("decision-2", "expired"),
          closed("decision-3", "ended"),
        ],
        moreClosedDecisions: 2,
      }),
    ),
  );
  for (const [state, label] of [
    ["answered", "Answered"],
    ["expired", "Not answered in time"],
    ["ended", "Not answered before the run ended"],
  ] as const) {
    expect(html).toMatch(
      new RegExp(
        `<li class="decision-closed" data-state="${state}">.*?<span class="decision-dot" aria-hidden="true"></span>${label}<time`,
      ),
    );
  }
  expect(html).toContain(
    '<p class="decision-answer-label">Answer from <span dir="auto">Ada</span></p><p class="decision-answer-text" dir="auto">MIT\nfor all files</p>',
  );
  expect(html.match(/class="decision-answer"/g)).toHaveLength(1);
  expect(html).toContain("No agent waits for an answer.");
  expect(html).toContain("2 more earlier decisions cannot be shown here.");
  expect(html).not.toMatch(/<(?:form|button|input|textarea)[\s>]/);
});

test("only a loaded list says that there is nothing, and the lists of a lost connection stay", () => {
  expect(render(held(known()))).toContain("<p>No decisions yet.</p>");
  for (const status of ["loading", "no_project"] as const) {
    const html = render(held(known({ status })));
    expect(html).not.toContain("No decisions yet.");
    expect(html).not.toContain("<h3");
  }
  const lost = render(
    held({
      ...known({ openDecisions: [decision()] }),
      status: "unavailable",
      problem: "unavailable",
    } as DecisionsView),
  );
  expect(lost).toContain(
    '<p class="decisions-status" role="status">The server could not be reached. Trying again later.</p>',
  );
  expect(lost).toContain("Which license should the file carry?");
  // Without a loaded list nobody knows whether an agent waits.
  const lostWithClosedOnes = render(
    held({
      ...known({ closedDecisions: [decision({ state: "ended" })] }),
      status: "unavailable",
      problem: "unavailable",
    } as DecisionsView),
  );
  expect(lostWithClosedOnes).toContain("Earlier decisions");
  expect(lostWithClosedOnes).not.toContain("Waiting for an answer");
  expect(lostWithClosedOnes).not.toContain("No agent waits for an answer.");
  // A list that leaves out all of its open ones does not say it either.
  const more = render(held(known({ moreOpenDecisions: 2 })));
  expect(more).not.toContain("No agent waits for an answer.");
  expect(more).toContain("2 more questions wait for an answer");
  // Another project's decisions are never shown under this one's name.
  const other = render(
    held(known({ projectId: "project-b", openDecisions: [decision()] })),
  );
  expect(other).not.toContain("Which license");
});

test("the regions that speak are always on the page, also empty, and every reference meets its element", () => {
  const html = render(
    held(
      known({
        openDecisions: [
          decision({ choices: ["Yes", "No"] }),
          decision({ id: "decision-2" }),
        ],
        closedDecisions: [decision({ id: "decision-3", state: "ended" })],
      }),
      form({ choice: "other" }),
      undefined,
      DECISION_MESSAGES.stored,
    ),
  );
  expect(html).toContain(
    '<p class="decisions-status" role="status"></p><p class="decisions-status" role="status">Your answer was stored.</p>',
  );
  expect(html.match(/class="answer-status"[^>]* role="status"/g)).toHaveLength(
    2,
  );
  const values = (attribute: string) =>
    [...html.matchAll(new RegExp(`\\s${attribute}="([^"]+)"`, "g"))].flatMap(
      ([, value]) => (value ?? "").split(" "),
    );
  const ids = values("id");
  expect(new Set(ids).size).toBe(ids.length);
  for (const reference of [
    ...values("aria-labelledby"),
    ...values("aria-describedby"),
    ...values("for"),
  ]) {
    expect(ids).toContain(reference);
  }
  // The Content Security Policy allows no inline styles.
  expect(html).not.toMatch(/\sstyle=/);
});

test("a sentence about an answer in another project is not shown on this one's screen", () => {
  const html = render({
    state: {
      ...held(known()).state,
      announcement: { projectId: "project-b", text: DECISION_MESSAGES.stored },
    },
    actions: undefined,
  });
  expect(html).not.toContain(DECISION_MESSAGES.stored);
});

// The tests render without effects, so these read the source.
const SOURCES = import.meta.glob<string>("./DecisionsScreen.tsx", {
  query: "?raw",
  import: "default",
  eager: true,
});

test("the title takes the focus that leaves with a form, and the shell's hook reports the screen that it shows", () => {
  const code = (SOURCES["./DecisionsScreen.tsx"] ?? "").replace(/\s+/g, " ");
  expect(code).toContain(
    "const focusHandlers = useFocusAfterLeave(held.state, decisionsTitle);",
  );
  expect(code).toContain(
    "useEffect( () => controller?.screenShown(shownProject), [controller, shownProject], );",
  );
});

interface Props {
  readonly children?: ReactNode;
  readonly onChange?: (event: unknown) => void;
  readonly onSubmit?: (event: unknown) => void;
  readonly onKeyDown?: (event: unknown) => void;
  readonly onFocus?: (event: unknown) => void;
}

/**
 * Notes the elements below `node` with their handlers: `renderToString`
 * calls every component, and each host element is noted while it does.
 */
function collect(node: ReactNode, found: ReactElement<Props, string>[]): void {
  if (Array.isArray(node)) {
    for (const child of node as ReactNode[]) {
      collect(child, found);
    }
  } else if (isValidElement<Props>(node)) {
    if (typeof node.type === "string") {
      found.push(node as ReactElement<Props, string>);
      collect(node.props.children, found);
    } else if (typeof node.type === "function") {
      const type = node.type as (props: Props) => ReactNode;
      const Noted = () => {
        collect(type(node.props), found);
        return null;
      };
      renderToString(<Noted />);
    } else {
      collect(node.props.children, found);
    }
  }
}

function rendered(value: HeldDecisions): ReactElement<Props, string>[] {
  const found: ReactElement<Props, string>[] = [];
  collect(<DecisionsScreenContent projectId={PROJECT} held={value} />, found);
  return found;
}
