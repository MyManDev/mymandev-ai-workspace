// The AI provider section of the Account screen (#32). The components
// below the section use no hooks except the dialog's box and the section
// itself, so the tests render the markup and also call the components as
// functions, walk the returned elements, and invoke their event handlers.
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import type { ProviderConnectionsBridge } from "../shared/desktop-bridge.ts";
import type { ProviderConnectionListView } from "../shared/ipc-contract.ts";
import { AccountScreen } from "./AccountScreen.tsx";
import { deviceTimeFormat } from "./device-view.ts";
import {
  focusAfterProviderForm,
  PROVIDER_CONNECTION_MESSAGE_ID,
  PROVIDER_CONNECTION_STATUS_HINT_ID,
  PROVIDER_CONNECTIONS_TITLE_ID,
  PROVIDER_KEY_INPUT_ID,
  PROVIDER_MODEL_INPUT_ID,
  ProviderConnectionQuestionContent,
  ProviderConnectionsContent,
  focusAfterProviderRemoval,
  providerConnectionHandlers,
  providerConnectionNameId,
  providerFormOpenerId,
  REMOVE_KEY_QUESTION_MESSAGES,
  REMOVE_QUESTION_MESSAGES,
  type ProviderConnectionHandlers,
} from "./ProviderConnectionsSection.tsx";
import {
  createProviderConnectionActions,
  describeProviderConnections,
  IDLE_PROVIDER_CONNECTION_ACTIONS,
  PROVIDER_CONNECTION_MESSAGES,
  PROVIDER_CONNECTION_STATUS_TEXTS,
  type ProviderConnectionActions,
  type ProviderConnectionActionsView,
  type ProviderConnectionRow,
  type ProviderConnectionSectionView,
} from "./provider-connection-view.ts";

const ID_1 = "0192f0a0-7b3c-7d4e-8f50-000000000101";
const ID_2 = "0192f0a0-7b3c-7d4e-8f50-000000000102";
const AT = "2026-11-24T09:00:00.000Z";
const UTC_TIME = deviceTimeFormat({ locale: "en-GB", timeZone: "UTC" });

/** A label that a person typed as markup, and that must stay text. */
const MARKUP_LABEL = "<b>Work</b> account";

const READY: ProviderConnectionListView = {
  revision: 3,
  status: "ready",
  connections: [
    {
      id: ID_1,
      kind: "claude",
      label: MARKUP_LABEL,
      createdAt: AT,
      status: "credential_missing",
      model: null,
      checkedAt: null,
    },
    {
      id: ID_2,
      kind: "codex",
      label: "Home",
      createdAt: AT,
      status: "unknown",
      model: null,
      checkedAt: null,
    },
  ],
};

function known(
  state: ProviderConnectionListView = READY,
): ProviderConnectionSectionView {
  return { kind: "known", state };
}

interface HostProps {
  readonly children?: ReactNode;
  readonly id?: string;
  readonly autoFocus?: boolean;
  readonly type?: string;
  readonly value?: string;
  readonly role?: string;
  readonly htmlFor?: string;
  readonly disabled?: boolean;
  readonly "aria-describedby"?: string;
  readonly "aria-disabled"?: string;
  readonly "aria-labelledby"?: string;
  readonly onClick?: (event: { readonly currentTarget: unknown }) => void;
  readonly onSubmit?: (event: { readonly preventDefault: () => void }) => void;
  readonly onChange?: (event: {
    readonly currentTarget: { readonly value: string };
  }) => void;
  readonly onCancel?: (event: { readonly preventDefault: () => void }) => void;
  readonly onClose?: () => void;
}

/**
 * The element and every element below it. A component without hooks is
 * called to reach its elements; one with hooks stays a leaf.
 */
function elementsOf(node: ReactNode): ReactElement<HostProps>[] {
  if (Array.isArray(node)) {
    return node.flatMap((child: ReactNode) => elementsOf(child));
  }
  if (!isValidElement<HostProps>(node)) {
    return [];
  }
  if (typeof node.type === "function") {
    try {
      return elementsOf(
        (node.type as (props: HostProps) => ReactNode)(node.props),
      );
    } catch {
      return [node];
    }
  }
  return [node, ...elementsOf(node.props.children)];
}

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map((child: ReactNode) => textOf(child)).join("");
  }
  return isValidElement<HostProps>(node) ? textOf(node.props.children) : "";
}

/** A text as `renderToString` escapes it. */
function htmlText(text: string): string {
  return text.replaceAll("'", "&#x27;").replaceAll('"', "&quot;");
}

function recorder() {
  const calls: string[] = [];
  const handlers: ProviderConnectionHandlers = {
    onKind: (kind) => calls.push(`kind ${kind}`),
    onLabel: (text) => calls.push(`label ${text}`),
    onRegister: () => calls.push("register"),
    onRemove: (row: ProviderConnectionRow) => calls.push(`remove ${row.id}`),
    onAskKey: (row: ProviderConnectionRow) => calls.push(`askKey ${row.id}`),
    onKey: (text) => calls.push(`key ${text}`),
    onModel: (model) => calls.push(`model ${model}`),
    onSaveKey: () => calls.push("saveKey"),
    onCancelKey: () => calls.push("cancelKey"),
    onAskModel: (row: ProviderConnectionRow) =>
      calls.push(`askModel ${row.id}`),
    onSaveModel: () => calls.push("saveModel"),
    onCancelModel: () => calls.push("cancelModel"),
    onRemoveKey: (row: ProviderConnectionRow) =>
      calls.push(`removeKey ${row.id}`),
    onCheck: (row: ProviderConnectionRow) => calls.push(`check ${row.id}`),
    onConfirm: () => calls.push("confirm"),
    onCancel: () => calls.push("cancel"),
  };
  return { calls, handlers };
}

function content(
  view: ProviderConnectionSectionView,
  actions: ProviderConnectionActionsView = IDLE_PROVIDER_CONNECTION_ACTIONS,
  handlers: ProviderConnectionHandlers | undefined = recorder().handlers,
) {
  return (
    <ProviderConnectionsContent
      model={describeProviderConnections(view)}
      actions={actions}
      handlers={handlers}
      timeFormat={UTC_TIME}
    />
  );
}

test("the section lists each connection's label as text, its provider, when it was added, and its status, and shows no key field until one is asked for", () => {
  const html = renderToString(content(known()));
  expect(html).toContain(
    `<h3 id="${PROVIDER_CONNECTIONS_TITLE_ID}" tabindex="-1">AI providers</h3>`,
  );
  expect(html).toContain(
    `<ul class="device-list" aria-labelledby="${PROVIDER_CONNECTIONS_TITLE_ID}">`,
  );
  // The label stays text, takes its direction from its content, and is
  // never translated.
  expect(html).toContain(
    '<p class="device-name" id="provider-connection-name-0"><span class="device-label" dir="auto" translate="no">&lt;b&gt;Work&lt;/b&gt; account</span> <span class="device-mark">Claude</span></p>',
  );
  expect(html).not.toContain("<b>Work</b>");
  expect(html).toContain('<span class="device-mark">Claude</span>');
  expect(html).toContain('<span class="device-mark">Codex</span>');
  expect(html).toContain(`<time dateTime="${AT}">24 Nov 2026, 09:00</time>`);
  expect(html).toContain(
    `No API key<!-- -->. <!-- -->${htmlText(PROVIDER_CONNECTION_STATUS_TEXTS.credential_missing.text)}`,
  );
  expect(html).toContain(
    `Unknown<!-- -->. <!-- -->${htmlText(PROVIDER_CONNECTION_STATUS_TEXTS.unknown.text)}`,
  );
  // Each button is described by its connection's label and provider, so that
  // two connections with one label and different providers are told apart. A
  // connection without a key offers to enter one; one whose key is unknown also offers
  // to remove it.
  expect(html).toContain(
    '<button id="provider-key-open-0" type="button" class="panel-action" aria-describedby="provider-connection-name-0">Enter an API key</button><button type="button" class="panel-action" aria-describedby="provider-connection-name-0">Remove</button>',
  );
  expect(html).toContain(
    '<button id="provider-key-open-1" type="button" class="panel-action" aria-describedby="provider-connection-name-1">Enter an API key</button><button type="button" class="panel-action" aria-describedby="provider-connection-name-1">Remove the API key</button>',
  );
  expect(html).toContain(
    '<button type="button" class="panel-action" aria-describedby="provider-connection-name-0">Remove</button>',
  );
  expect(html).toContain(
    '<button type="button" class="panel-action" aria-describedby="provider-connection-name-1">Remove</button>',
  );
  // The form: a provider and a label, both labelled, and nothing else.
  expect(html).toContain(
    '<label class="account-label" for="provider-connection-kind">Provider</label>',
  );
  expect(html).toContain(
    '<option value="claude" selected="">Claude</option><option value="codex">Codex</option>',
  );
  expect(html).toContain(
    '<label class="account-label" for="provider-connection-label">Label</label>',
  );
  expect(html).toContain(
    'aria-describedby="provider-connection-label-hint provider-connection-label-problem"',
  );
  expect(html.match(/<input /gu)).toHaveLength(1);
  expect(html).not.toContain('type="password"');
  expect(html).not.toContain("<textarea");
  expect(html.match(/<select /gu)).toHaveLength(1);
  expect(html).toContain(htmlText(PROVIDER_CONNECTION_MESSAGES.hint));
  // Both status paragraphs are always rendered.
  expect(html).toContain(
    `<p class="account-message" id="${PROVIDER_CONNECTION_MESSAGE_ID}" role="status"></p>`,
  );
});

test("one hint above the list says what a status means: what this device holds, and what the last check found", () => {
  const html = renderToString(content(known()));
  expect(html).toContain(
    `<p class="account-message" id="${PROVIDER_CONNECTION_STATUS_HINT_ID}">`,
  );
  // One hint for the whole list, and every status is described by it.
  expect(
    html.split(`<dd aria-describedby="${PROVIDER_CONNECTION_STATUS_HINT_ID}">`),
  ).toHaveLength(3);
  expect(html.split(`id="${PROVIDER_CONNECTION_STATUS_HINT_ID}"`)).toHaveLength(
    2,
  );
  const hint = PROVIDER_CONNECTION_MESSAGES.statusHint;
  expect(hint).toContain(
    "what the provider answered the last time you checked its key",
  );
  // Nothing watches the provider: a verdict is as old as its check.
  expect(hint).toContain("Nothing checks by itself");
  expect(html).toContain(htmlText(hint));
  // No status, no hint.
  expect(
    renderToString(
      content(known({ revision: 1, status: "ready", connections: [] })),
    ),
  ).not.toContain(PROVIDER_CONNECTION_STATUS_HINT_ID);
});

test("each state has its own status sentence, and the form shows only while a device is signed in", () => {
  const cases: [ProviderConnectionSectionView, string, boolean][] = [
    [{ kind: "unavailable" }, PROVIDER_CONNECTION_MESSAGES.unavailable, false],
    [{ kind: "pending" }, PROVIDER_CONNECTION_MESSAGES.pending, false],
    [
      known({ revision: 1, status: "signed_out", connections: [] }),
      PROVIDER_CONNECTION_MESSAGES.signedOut,
      false,
    ],
    [
      known({ revision: 1, status: "loading", connections: [] }),
      PROVIDER_CONNECTION_MESSAGES.loading,
      true,
    ],
    [
      known({ revision: 1, status: "ready", connections: [] }),
      PROVIDER_CONNECTION_MESSAGES.empty,
      true,
    ],
    [
      known({
        revision: 1,
        status: "unavailable",
        problem: "rate_limited",
        connections: [],
      }),
      "The server asked to wait.",
      true,
    ],
  ];
  for (const [view, status, form] of cases) {
    const html = renderToString(content(view));
    expect(html, status).toContain(status);
    expect(html.includes("<form"), status).toBe(form);
    expect(html.includes("<ul"), status).toBe(false);
  }
  // Without the bridge, nothing is offered.
  const bare = renderToString(
    <ProviderConnectionsContent
      model={describeProviderConnections(known())}
      actions={IDLE_PROVIDER_CONNECTION_ACTIONS}
      handlers={undefined}
      timeFormat={UTC_TIME}
    />,
  );
  expect(bare).not.toContain("<form");
  expect(bare).not.toContain("<button");
  expect(bare).not.toContain(PROVIDER_CONNECTION_MESSAGE_ID);
});

test("while an action runs, the buttons do nothing and the fields are read-only; a label problem shows in the alert", () => {
  const { calls, handlers } = recorder();
  const running: ProviderConnectionActionsView = {
    ...IDLE_PROVIDER_CONNECTION_ACTIONS,
    running: true,
    draftLabel: "Work",
  };
  const html = renderToString(content(known(), running, handlers));
  // Enter (2), Remove the API key (1), Remove (2), and the submit.
  expect(html.match(/aria-disabled="true"/gu)).toHaveLength(6);
  expect(html).toContain('readOnly=""');
  expect(html).toContain('<select id="provider-connection-kind"');
  expect(html).toMatch(/<select [^>]*disabled=""/u);
  const elements = elementsOf(content(known(), running, handlers));
  for (const element of elements) {
    if (element.type === "button") {
      element.props.onClick?.({ currentTarget: null });
    }
    element.props.onSubmit?.({ preventDefault: () => undefined });
  }
  expect(calls).toEqual([]);
  const problem = renderToString(
    content(known(), {
      ...IDLE_PROVIDER_CONNECTION_ACTIONS,
      draftLabel: "a",
      labelProblem: PROVIDER_CONNECTION_MESSAGES.labelUnsafe,
      message: "The connection was not added.",
    }),
  );
  expect(problem).toContain('aria-invalid="true"');
  expect(problem).toContain(
    `<p class="panel-message" id="provider-connection-label-problem" role="alert">${PROVIDER_CONNECTION_MESSAGES.labelUnsafe}</p>`,
  );
  expect(problem).toContain(
    `id="${PROVIDER_CONNECTION_MESSAGE_ID}" role="status">The connection was not added.</p>`,
  );
});

test("the controls pass the person's input on: the kind, the label, a submit, and a removal of the row", () => {
  const { calls, handlers } = recorder();
  const elements = elementsOf(content(known(), undefined, handlers));
  const select = elements.find((element) => element.type === "select");
  select?.props.onChange?.({ currentTarget: { value: "codex" } });
  const input = elements.find((element) => element.type === "input");
  input?.props.onChange?.({ currentTarget: { value: " Home " } });
  let prevented = false;
  elements
    .find((element) => element.type === "form")
    ?.props.onSubmit?.({
      preventDefault: () => {
        prevented = true;
      },
    });
  for (const element of elements) {
    if (element.type === "button") {
      element.props.onClick?.({ currentTarget: null });
    }
  }
  expect(prevented).toBe(true);
  expect(calls).toEqual([
    "kind codex",
    "label  Home ",
    "register",
    `askKey ${ID_1}`,
    `remove ${ID_1}`,
    `askKey ${ID_2}`,
    `removeKey ${ID_2}`,
    `remove ${ID_2}`,
  ]);
});

test("the question names the connection as text, puts Cancel first, and confirms, cancels, or closes", () => {
  const { calls, handlers } = recorder();
  const closed = renderToString(
    <ProviderConnectionQuestionContent
      question={undefined}
      onConfirm={handlers.onConfirm}
      onCancel={handlers.onCancel}
    />,
  );
  expect(closed).toBe('<dialog class="people-dialog"></dialog>');
  const question = (
    <ProviderConnectionQuestionContent
      question={{
        id: ID_1,
        label: MARKUP_LABEL,
        kind: "claude",
        kindName: "Claude",
        needsModel: true,
        action: "remove",
      }}
      onConfirm={handlers.onConfirm}
      onCancel={handlers.onCancel}
    />
  );
  const html = renderToString(question);
  expect(html).toContain(
    'aria-labelledby="provider-connection-dialog-title" aria-describedby="provider-connection-dialog-name provider-connection-dialog-text"',
  );
  expect(html).toContain(REMOVE_QUESTION_MESSAGES.title);
  expect(html).toContain(
    '<span dir="auto" translate="no">&lt;b&gt;Work&lt;/b&gt; account</span>',
  );
  expect(html).toContain("(<!-- -->Claude<!-- -->)");
  expect(html.indexOf(">Cancel<")).toBeLessThan(
    html.indexOf(`>${REMOVE_QUESTION_MESSAGES.confirm}<`),
  );
  expect(html).toContain(
    `<button type="submit" class="panel-action button-danger">${REMOVE_QUESTION_MESSAGES.confirm}</button>`,
  );
  expect(html).not.toContain(ID_1);
  const elements = elementsOf(question);
  const dialog = elements.find((element) => element.type === "dialog");
  let prevented = false;
  dialog?.props.onCancel?.({
    preventDefault: () => {
      prevented = true;
    },
  });
  dialog?.props.onClose?.();
  elements
    .find((element) => element.type === "form")
    ?.props.onSubmit?.({ preventDefault: () => undefined });
  elements
    .find(
      (element) => element.type === "button" && textOf(element) === "Cancel",
    )
    ?.props.onClick?.({ currentTarget: null });
  expect(prevented).toBe(true);
  expect(calls).toEqual(["cancel", "cancel", "confirm", "cancel"]);
});

test("connections with the same label and provider show their number in the list, in what describes their buttons, in both questions, and in the titles of their forms, and their provider only once", () => {
  const work = {
    kind: "claude",
    label: "Work",
    createdAt: AT,
    status: "not_checked",
    model: "claude-opus-5-5",
    checkedAt: null,
  } as const;
  const list = (
    connections: ProviderConnectionListView["connections"],
  ): ProviderConnectionSectionView =>
    known({ revision: 6, status: "ready", connections });
  const both = list([
    { ...work, id: ID_1 },
    { ...work, id: ID_2 },
  ]);
  const html = renderToString(content(both));
  // The name with its number describes the buttons of its row.
  for (const [index, label] of [
    "Work (Claude) (1)",
    "Work (Claude) (2)",
  ].entries()) {
    expect(html).toContain(
      `<p class="device-name" id="${providerConnectionNameId(index)}"><span class="device-label" dir="auto" translate="no">${label}</span></p>`,
    );
  }
  expect(html).not.toContain("device-mark");

  let view = IDLE_PROVIDER_CONNECTION_ACTIONS;
  const unused = () => Promise.reject(new Error("Nothing is sent."));
  const actions = createProviderConnectionActions(
    {
      register: unused,
      remove: unused,
      saveKey: unused,
      setModel: unused,
      removeKey: unused,
      check: unused,
    },
    (next) => {
      view = next;
    },
  );
  const model = describeProviderConnections(both);
  actions.follow(model);
  const second = model.rows![1]!;
  for (const ask of [actions.askRemove, actions.askRemoveKey]) {
    ask(second);
    expect(
      renderToString(
        <ProviderConnectionQuestionContent
          question={view.question}
          onConfirm={() => undefined}
          onCancel={() => undefined}
        />,
      ),
    ).toContain(
      '<p class="people-dialog-name" id="provider-connection-dialog-name"><span dir="auto" translate="no">Work (Claude) (2)</span></p>',
    );
  }

  // The title of an open form follows the number, which can change under it.
  const one = list([{ ...work, id: ID_2 }]);
  for (const [open, id, title] of [
    [actions.askKey, "provider-key-title", "API key"],
    [actions.askModel, "provider-model-title", "Model"],
  ] as const) {
    open(second);
    expect(renderToString(content(both, view))).toContain(
      `<h4 id="${id}">${title}<!-- -->:<!-- --> <span dir="auto" translate="no">Work (Claude) (2)</span></h4>`,
    );
    expect(renderToString(content(one, view))).toContain(
      `<h4 id="${id}">${title}<!-- -->:<!-- --> <span dir="auto" translate="no">Work</span> (<!-- -->Claude<!-- -->)</h4>`,
    );
  }
});

test("a confirmed removal moves the focus to the title only once the connection was removed", async () => {
  const focused: string[] = [];
  let removed = true;
  const controller: ProviderConnectionActions = {
    editKind: () => undefined,
    editLabel: () => undefined,
    register: () => Promise.resolve(),
    askRemove: () => undefined,
    askKey: () => undefined,
    editKey: () => undefined,
    editModel: () => undefined,
    saveKey: () => Promise.resolve(),
    cancelKey: () => undefined,
    askModel: () => undefined,
    saveModel: () => Promise.resolve(),
    cancelModel: () => undefined,
    askRemoveKey: () => undefined,
    check: () => Promise.resolve(),
    confirm: () => Promise.resolve(removed),
    cancel: () => undefined,
    follow: () => undefined,
    followKey: () => () => undefined,
    screenLeft: () => undefined,
    accountChanged: () => undefined,
  };
  const handlers = providerConnectionHandlers(
    controller,
    () => focused.push("title"),
    { current: null },
  );
  handlers.onConfirm();
  await Promise.resolve();
  await Promise.resolve();
  removed = false;
  handlers.onConfirm();
  await Promise.resolve();
  await Promise.resolve();
  expect(focused).toEqual(["title"]);
});

test("a confirmed removal moves the focus from its button or the page to the title, and leaves a focus on another control alone", () => {
  const body = {} as HTMLElement;
  const button = {} as HTMLElement;
  const after = (active: Element | null) => {
    const focused: string[] = [];
    focusAfterProviderRemoval(
      {
        activeElement: active,
        body,
        getElementById: (id: string) =>
          ({ focus: () => focused.push(id) }) as unknown as HTMLElement,
      },
      button,
    );
    return focused;
  };
  for (const active of [button, body, null]) {
    expect(after(active)).toEqual([PROVIDER_CONNECTIONS_TITLE_ID]);
  }
  expect(after({} as HTMLElement)).toEqual([]);
});

test("a form that opens takes the focus on its first field: the model of a connection that needs one, otherwise the key", () => {
  const focused = (actions: Partial<ProviderConnectionActionsView>) =>
    elementsOf(
      content(known(), { ...IDLE_PROVIDER_CONNECTION_ACTIONS, ...actions }),
    )
      .filter((element) => element.props.autoFocus === true)
      .map((element) => element.props.id);
  const target = {
    id: ID_1,
    label: "Work",
    kind: "claude",
    kindName: "Claude",
    needsModel: true,
  } as const;
  expect(focused({ keyFor: target })).toEqual([PROVIDER_MODEL_INPUT_ID]);
  expect(focused({ keyFor: { ...target, needsModel: false } })).toEqual([
    PROVIDER_KEY_INPUT_ID,
  ]);
  expect(focused({ modelFor: target })).toEqual([PROVIDER_MODEL_INPUT_ID]);
  expect(focused({})).toEqual([]);
});

test("a form that closes gives the focus that fell to the page to the button that opened it, or to the title without that button, and leaves the focus on another control alone", () => {
  const rows = describeProviderConnections(known()).rows;
  const opener = providerFormOpenerId("key", 1);
  // The page knows the button by the place of its row in the list.
  const html = renderToString(content(known()));
  expect(html).toContain(`<button id="${opener}" `);
  expect(html).not.toContain(providerFormOpenerId("model", 1));

  const body = {} as HTMLElement;
  const after = (
    form: "key" | "model",
    connectionId: string,
    active: Element | null,
    shown = rows,
  ) => {
    const focused: string[] = [];
    const root = {
      activeElement: active,
      body,
      getElementById: (id: string) =>
        id === opener || id === PROVIDER_CONNECTIONS_TITLE_ID
          ? ({ focus: () => focused.push(id) } as unknown as HTMLElement)
          : null,
    };
    focusAfterProviderForm(root, { form, connectionId }, shown);
    return focused;
  };
  expect(after("key", ID_2, body)).toEqual([opener]);
  expect(after("key", ID_2, null)).toEqual([opener]);
  // The model can no longer be changed, the connection left, or the list did.
  const title = [PROVIDER_CONNECTIONS_TITLE_ID];
  expect(after("model", ID_2, body)).toEqual(title);
  expect(after("key", "gone", body)).toEqual(title);
  expect(after("key", ID_2, body, null)).toEqual(title);
  // The person moved on meanwhile.
  expect(after("key", ID_2, {} as Element)).toEqual([]);
});

test("each action whose button can leave the page remembers the pressed button", () => {
  const calls: unknown[][] = [];
  const quiet = recorder().handlers;
  const elements = elementsOf(
    content(claudeWithKey("not_checked", "claude-opus-5-5"), undefined, {
      ...quiet,
      onCheck: (row, button) => calls.push(["check", row.id, button]),
      onRemoveKey: (row, button) => calls.push(["removeKey", row.id, button]),
      onRemove: (row, button) => calls.push(["remove", row.id, button]),
    }),
  );
  const pressed = {} as HTMLButtonElement;
  for (const element of elements) {
    if (
      element.type === "button" &&
      element.props["aria-describedby"] === "provider-connection-name-0"
    ) {
      element.props.onClick?.({ currentTarget: pressed });
    }
  }
  expect(calls).toEqual([
    ["check", ID_1, pressed],
    ["removeKey", ID_1, pressed],
    ["remove", ID_1, pressed],
  ]);

  const asked: string[] = [];
  const acted: { current: Element | null } = { current: null };
  const handlers = providerConnectionHandlers(
    {
      askRemove: (row) => asked.push(`remove ${row.id}`),
      askRemoveKey: (row) => asked.push(`removeKey ${row.id}`),
    } as Partial<ProviderConnectionActions> as ProviderConnectionActions,
    () => undefined,
    acted,
  );
  const row = describeProviderConnections(known()).rows![1]!;
  for (const press of [handlers.onRemoveKey, handlers.onRemove]) {
    const button = {} as Element;
    press(row, button);
    expect(acted.current).toBe(button);
  }
  expect(asked).toEqual([`removeKey ${ID_2}`, `remove ${ID_2}`]);
});

// The sources of the section and of the shell as text, for the parts of the
// hooks that need a DOM to run.
const SOURCES = import.meta.glob<string>(
  ["./ProviderConnectionsSection.tsx", "./App.tsx"],
  { query: "?raw", import: "default", eager: true },
);

test("the section looks after each change whether a form closed or the pressed button left, and where the focus goes then", () => {
  const code = (SOURCES["./ProviderConnectionsSection.tsx"] ?? "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\s+/g, " ")
    .replace(/\( /g, "(")
    .replace(/,? \)/g, ")");
  expect(code).toContain(
    "useEffect(() => { const before = openForm.current; openForm.current = openProviderForm(actions); if (before !== undefined && openForm.current === undefined) { focusAfterProviderForm(document, before, model.rows); } }, [actions, model]);",
  );
  // `decideFocusAfterLeave` has its own tests in JoinRequests.test.tsx.
  expect(code).toContain(
    "useEffect(() => { if (decideFocusAfterLeave(acted, actions.question !== undefined, actions.running, document.activeElement, document.body)) { focusProviderConnectionsTitle(document); } }, [actions, model]);",
  );
  expect(code).toContain(
    "providerConnectionHandlers(controller, () => focusAfterProviderRemoval(document, acted.current), acted)",
  );
  // The actions that the shell holds follow every view of the section, and
  // the section alone follows the typed key.
  expect(code).toContain(
    "useEffect(() => controller?.follow(model, view.kind), [controller, model, view.kind]);",
  );
  expect(code).toContain(
    "useEffect(() => controller?.followKey(setDraftKey), [controller]);",
  );
  // The shell's view never holds the key, so the field gets it from here.
  expect(code).toContain(
    "const actions = useMemo(() => ({ ...heldActions.view, draftKey }), [heldActions.view, draftKey]);",
  );
});

test("the Account screen shows the section after the devices, also without the bridge", () => {
  const html = renderToString(<AccountScreen />);
  expect(html).toContain(
    `<h3 id="${PROVIDER_CONNECTIONS_TITLE_ID}" tabindex="-1">AI providers</h3>`,
  );
  expect(html.indexOf("Devices")).toBeLessThan(html.indexOf("AI providers"));
  expect(html).toContain(PROVIDER_CONNECTION_MESSAGES.unavailable);
  // With a bridge and the actions that the shell holds, the section waits
  // for the first state, and offers the question's dialog closed.
  const bridge: ProviderConnectionsBridge = {
    getState: () => new Promise(() => undefined),
    subscribeState: () => () => undefined,
    register: () => new Promise(() => undefined),
    remove: () => new Promise(() => undefined),
    saveKey: () => new Promise(() => undefined),
    setModel: () => new Promise(() => undefined),
    removeKey: () => new Promise(() => undefined),
    check: () => new Promise(() => undefined),
  };
  const withBridge = renderToString(
    <AccountScreen
      providerConnections={bridge}
      heldProviderConnectionActions={{
        controller: createProviderConnectionActions(bridge, () => undefined),
        view: IDLE_PROVIDER_CONNECTION_ACTIONS,
      }}
    />,
  );
  expect(withBridge).toContain(PROVIDER_CONNECTION_MESSAGES.pending);
  expect(withBridge).toContain('<dialog class="people-dialog"></dialog>');
  // The sentence that the shell held for the screen gets to the section.
  const late = "The check failed.";
  expect(withBridge).not.toContain(late);
  expect(
    renderToString(
      <AccountScreen
        providerConnections={bridge}
        heldProviderConnectionActions={{
          controller: createProviderConnectionActions(bridge, () => undefined),
          view: { ...IDLE_PROVIDER_CONNECTION_ACTIONS, message: late },
        }}
      />,
    ),
  ).toContain(late);
  // The shell passes the actions that it holds on to the screen.
  expect((SOURCES["./App.tsx"] ?? "").replace(/\s+/g, " ")).toContain(
    "heldProviderConnectionActions={heldProviderConnectionActions} />",
  );
});

/** An obvious fake key that the markup may hold only while it is typed. */
const SENTINEL_KEY = "FAKE-PROVIDER-KEY-SENTINEL-0123456789";

test("the key form is one password field, never prefilled, under its connection, with its hint and alert", () => {
  const { calls, handlers } = recorder();
  const open: ProviderConnectionActionsView = {
    ...IDLE_PROVIDER_CONNECTION_ACTIONS,
    keyFor: {
      id: ID_1,
      label: MARKUP_LABEL,
      kind: "claude",
      kindName: "Claude",
      needsModel: true,
    },
  };
  const html = renderToString(content(known(), open, handlers));
  expect(html.match(/type="password"/gu)).toHaveLength(1);
  expect(html).toContain(
    `<label class="account-label" for="${PROVIDER_KEY_INPUT_ID}">API key</label>`,
  );
  // The field opens empty and never offers a stored key.
  expect(html).toMatch(
    new RegExp(
      `<input id="${PROVIDER_KEY_INPUT_ID}" class="account-input" type="password" autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck="false" aria-describedby="provider-key-hint provider-key-problem" value=""/>`,
      "u",
    ),
  );
  expect(html).toContain(
    'aria-describedby="provider-key-hint provider-key-problem"',
  );
  expect(html).toContain(htmlText(PROVIDER_CONNECTION_MESSAGES.keyHint));
  // The label of the connection stays text in the form's title.
  expect(html).toContain(
    '<span dir="auto" translate="no">&lt;b&gt;Work&lt;/b&gt; account</span>',
  );
  // Its "Enter an API key" button gives way to the form; the other row
  // keeps its own.
  expect(html).not.toContain(
    'aria-describedby="provider-connection-name-0">Enter an API key</button>',
  );
  expect(html).toContain(
    'aria-describedby="provider-connection-name-1">Enter an API key</button>',
  );
  const elements = elementsOf(content(known(), open, handlers));
  const input = elements.find(
    (element) =>
      element.type === "input" && element.props.id === PROVIDER_KEY_INPUT_ID,
  );
  input?.props.onChange?.({ currentTarget: { value: SENTINEL_KEY } });
  const form = elements.find(
    (element) =>
      element.type === "form" &&
      element.props["aria-labelledby"] === "provider-key-title",
  );
  form?.props.onSubmit?.({ preventDefault: () => undefined });
  elements
    .find(
      (element) =>
        element.type === "button" &&
        textOf(element) === PROVIDER_CONNECTION_MESSAGES.cancel,
    )
    ?.props.onClick?.({ currentTarget: null });
  expect(calls).toEqual([`key ${SENTINEL_KEY}`, "saveKey", "cancelKey"]);

  // A typed key is in the field only; once sent, the field is empty again.
  const typed = renderToString(
    content(known(), { ...open, draftKey: SENTINEL_KEY }, handlers),
  );
  expect(typed.match(new RegExp(SENTINEL_KEY, "gu"))).toHaveLength(1);
  const sent = renderToString(
    content(
      known(),
      {
        ...open,
        draftKey: "",
        keyProblem: PROVIDER_CONNECTION_MESSAGES.keyUnsafe,
      },
      handlers,
    ),
  );
  expect(sent).not.toContain(SENTINEL_KEY);
  expect(sent).toContain('aria-invalid="true"');
  expect(sent).toContain(
    `<p class="panel-message" id="provider-key-problem" role="alert">${PROVIDER_CONNECTION_MESSAGES.keyUnsafe}</p>`,
  );
  // While an action runs the field is read-only and its buttons do nothing.
  const running = renderToString(
    content(known(), { ...open, running: true }, handlers),
  );
  expect(running).toMatch(
    new RegExp(`<input id="${PROVIDER_KEY_INPUT_ID}"[^>]*readOnly=""`, "u"),
  );
});

test("a ready connection offers to replace and remove its key, and the key question has its own texts", () => {
  const ready = known({
    revision: 4,
    status: "ready",
    connections: [
      {
        id: ID_1,
        kind: "claude",
        label: "Work",
        createdAt: AT,
        status: "not_checked",
        model: "claude-opus-5-5",
        checkedAt: null,
      },
    ],
  });
  const html = renderToString(content(ready));
  expect(html).toContain(
    `Not checked<!-- -->. <!-- -->${htmlText(PROVIDER_CONNECTION_STATUS_TEXTS.not_checked.text)}`,
  );
  expect(html).toContain(">Replace the API key</button>");
  expect(html).toContain(">Remove the API key</button>");
  expect(html).not.toContain(">Enter an API key</button>");
  expect(html).not.toContain('type="password"');

  const question = renderToString(
    <ProviderConnectionQuestionContent
      question={{
        id: ID_1,
        label: "Work",
        kind: "claude",
        kindName: "Claude",
        needsModel: true,
        action: "removeKey",
      }}
      onConfirm={() => undefined}
      onCancel={() => undefined}
    />,
  );
  expect(question).toContain(htmlText(REMOVE_KEY_QUESTION_MESSAGES.title));
  expect(question).toContain(htmlText(REMOVE_KEY_QUESTION_MESSAGES.text));
  expect(question).toContain(
    `<button type="submit" class="panel-action button-danger">${REMOVE_KEY_QUESTION_MESSAGES.confirm}</button>`,
  );
  expect(question).not.toContain(REMOVE_QUESTION_MESSAGES.title);
});

// ---- The model of a connection, of its own kind (#30, #31) ---------------

/**
 * One Claude connection with a stored key, with a model or without one,
 * beside a Codex connection with a key and a model of its own kind.
 */
function claudeWithKey(
  status: "not_checked" | "model_missing",
  model: "claude-opus-5-5" | null,
): ProviderConnectionSectionView {
  return known({
    revision: 5,
    status: "ready",
    connections: [
      {
        id: ID_1,
        kind: "claude",
        label: "Work",
        createdAt: AT,
        status,
        model,
        checkedAt: null,
      },
      {
        id: ID_2,
        kind: "codex",
        label: "Home",
        createdAt: AT,
        status: "not_checked",
        model: "gpt-6.3-astra",
        checkedAt: null,
      },
    ],
  });
}

const CLAUDE_TARGET = Object.freeze({
  id: ID_1,
  label: "Work",
  kind: "claude" as const,
  kindName: "Claude",
  needsModel: true,
});

const CODEX_TARGET = Object.freeze({
  id: ID_2,
  label: "Home",
  kind: "codex" as const,
  kindName: "Codex",
  needsModel: true,
});

test("the key form of a Claude connection asks for a model first: a required, labelled select with no model chosen in advance", () => {
  const { calls, handlers } = recorder();
  const open: ProviderConnectionActionsView = {
    ...IDLE_PROVIDER_CONNECTION_ACTIONS,
    keyFor: CLAUDE_TARGET,
  };
  const html = renderToString(content(known(), open, handlers));
  expect(html).toContain(
    `<label class="account-label" for="${PROVIDER_MODEL_INPUT_ID}">Model</label>`,
  );
  expect(html).toMatch(
    new RegExp(
      `<select id="${PROVIDER_MODEL_INPUT_ID}" class="account-input" autofocus="" required="" aria-required="true" aria-describedby="provider-model-hint provider-model-problem">`,
      "u",
    ),
  );
  // The first option is no model, and it is the one shown: nothing is
  // chosen for the person.
  expect(html).toContain(
    '<option value="" selected="">Choose a model</option><option value="claude-fable-5-2">Claude Fable 5.2</option><option value="claude-opus-5-6">Claude Opus 5.6</option><option value="claude-sonnet-5-6">Claude Sonnet 5.6</option><option value="claude-haiku-5-5">Claude Haiku 5.5</option><option value="claude-opus-5-5">Claude Opus 5.5</option><option value="claude-sonnet-5-5">Claude Sonnet 5.5</option>',
  );
  expect(html).toContain(htmlText(PROVIDER_CONNECTION_MESSAGES.modelHint));
  expect(html).toContain(
    '<p class="panel-message" id="provider-model-problem" role="alert"></p>',
  );
  // The select comes before the key field, and the form checks it itself.
  expect(html.indexOf(PROVIDER_MODEL_INPUT_ID)).toBeLessThan(
    html.indexOf(PROVIDER_KEY_INPUT_ID),
  );
  expect(html).toMatch(
    /<form[^>]*aria-labelledby="provider-key-title"[^>]*noValidate=""/u,
  );

  const elements = elementsOf(content(known(), open, handlers));
  const select = elements.find(
    (element) =>
      element.type === "select" && element.props.id === PROVIDER_MODEL_INPUT_ID,
  );
  select?.props.onChange?.({ currentTarget: { value: "claude-sonnet-5-5" } });
  expect(calls).toEqual(["model claude-sonnet-5-5"]);

  // A chosen model is shown as chosen; a missing one shows its problem.
  const chosen = renderToString(
    content(known(), { ...open, draftModel: "claude-haiku-5-5" }, handlers),
  );
  expect(chosen).toContain(
    '<option value="claude-haiku-5-5" selected="">Claude Haiku 5.5</option>',
  );
  const missing = renderToString(
    content(
      known(),
      { ...open, modelProblem: PROVIDER_CONNECTION_MESSAGES.modelMissing },
      handlers,
    ),
  );
  expect(missing).toMatch(
    new RegExp(
      `<select id="${PROVIDER_MODEL_INPUT_ID}"[^>]*aria-invalid="true"`,
      "u",
    ),
  );
  expect(missing).toContain(
    `<p class="panel-message" id="provider-model-problem" role="alert">${PROVIDER_CONNECTION_MESSAGES.modelMissing}</p>`,
  );

  // A Codex connection's key form offers exactly its own four models, in
  // order, and no Claude one (#31).
  const codex = renderToString(
    content(
      known(),
      { ...IDLE_PROVIDER_CONNECTION_ACTIONS, keyFor: CODEX_TARGET },
      handlers,
    ),
  );
  expect(codex).toContain('type="password"');
  expect(codex).toContain(PROVIDER_MODEL_INPUT_ID);
  expect(codex).toContain(
    '<option value="" selected="">Choose a model</option><option value="gpt-6.3-astra">GPT-6.3 Astra</option><option value="gpt-6.2-sol">GPT-6.2 Sol</option><option value="gpt-6.1-terra">GPT-6.1 Terra</option><option value="gpt-6-luna">GPT-6 Luna</option>',
  );
  for (const model of [
    "claude-fable-5-2",
    "claude-opus-5-6",
    "claude-sonnet-5-6",
    "claude-haiku-5-5",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
  ]) {
    expect(codex, model).not.toContain(`value="${model}"`);
  }
  // And the Claude form offers no Codex model.
  const claude = renderToString(
    content(
      known(),
      { ...IDLE_PROVIDER_CONNECTION_ACTIONS, keyFor: CLAUDE_TARGET },
      handlers,
    ),
  );
  for (const model of [
    "gpt-6.3-astra",
    "gpt-6.2-sol",
    "gpt-6.1-terra",
    "gpt-6-luna",
  ]) {
    expect(claude, model).not.toContain(`value="${model}"`);
  }
});

test("a Claude connection shows its model, and offers to change it without the key, or to choose one when its key has none", () => {
  const { calls, handlers } = recorder();
  const ready = renderToString(
    content(
      claudeWithKey("not_checked", "claude-opus-5-5"),
      undefined,
      handlers,
    ),
  );
  expect(ready).toContain(
    '<dt>Model</dt><dd translate="no">Claude Opus 5.5</dd>',
  );
  expect(ready).toContain(
    'aria-describedby="provider-connection-name-0">Change the model</button>',
  );
  // The Codex connection shows the model of its own kind, and offers to
  // change it the same way (#31).
  expect(ready).toContain(
    '<dt>Model</dt><dd translate="no">GPT-6.3 Astra</dd>',
  );
  expect(ready.match(/<dt>Model<\/dt>/gu)).toHaveLength(2);
  expect(ready.match(/the model<\/button>/gu)).toHaveLength(2);

  const missing = renderToString(
    content(claudeWithKey("model_missing", null), undefined, handlers),
  );
  expect(missing).toContain(
    `No model chosen<!-- -->. <!-- -->${htmlText(PROVIDER_CONNECTION_STATUS_TEXTS.model_missing.text)}`,
  );
  expect(missing).toContain(
    '<dt>Model</dt><dd translate="no">None chosen</dd>',
  );
  expect(missing).toContain(
    'aria-describedby="provider-connection-name-0">Choose the model</button>',
  );
  expect(missing).toContain(">Replace the API key</button>");

  // Without a key, nothing to change.
  const none = renderToString(content(known(), undefined, handlers));
  expect(none).toContain('<dt>Model</dt><dd translate="no">None chosen</dd>');
  expect(none).not.toContain("the model</button>");

  const elements = elementsOf(
    content(
      claudeWithKey("not_checked", "claude-opus-5-5"),
      undefined,
      handlers,
    ),
  );
  elements
    .find(
      (element) =>
        element.type === "button" &&
        textOf(element) === PROVIDER_CONNECTION_MESSAGES.changeModel,
    )
    ?.props.onClick?.({ currentTarget: null });
  expect(calls).toEqual([`askModel ${ID_1}`]);
});

test("the model form holds the select only, with no key field, and submits, cancels, and does nothing while an action runs", () => {
  const { calls, handlers } = recorder();
  const open: ProviderConnectionActionsView = {
    ...IDLE_PROVIDER_CONNECTION_ACTIONS,
    modelFor: CLAUDE_TARGET,
    draftModel: "claude-opus-5-5",
  };
  const view = claudeWithKey("not_checked", "claude-opus-5-5");
  const html = renderToString(content(view, open, handlers));
  expect(html).not.toContain('type="password"');
  expect(html).toContain(
    '<h4 id="provider-model-title">Model<!-- -->:<!-- --> <span dir="auto" translate="no">Work</span> (<!-- -->Claude<!-- -->)</h4>',
  );
  expect(html).toContain(
    '<option value="claude-opus-5-5" selected="">Claude Opus 5.5</option>',
  );
  expect(html).toContain(">Store the model</button>");
  // Its "Change the model" button gives way to the form; the other
  // connection, of the other kind, keeps its own.
  expect(html).not.toContain(
    'aria-describedby="provider-connection-name-0">Change the model</button>',
  );
  expect(html).toContain(
    'aria-describedby="provider-connection-name-1">Change the model</button>',
  );

  const elements = elementsOf(content(view, open, handlers));
  elements
    .find(
      (element) =>
        element.type === "form" &&
        element.props["aria-labelledby"] === "provider-model-title",
    )
    ?.props.onSubmit?.({ preventDefault: () => undefined });
  elements
    .find(
      (element) =>
        element.type === "button" &&
        textOf(element) === PROVIDER_CONNECTION_MESSAGES.cancel,
    )
    ?.props.onClick?.({ currentTarget: null });
  expect(calls).toEqual(["saveModel", "cancelModel"]);

  const runningElements = elementsOf(
    content(view, { ...open, running: true }, handlers),
  );
  runningElements
    .find(
      (element) =>
        element.type === "form" &&
        element.props["aria-labelledby"] === "provider-model-title",
    )
    ?.props.onSubmit?.({ preventDefault: () => undefined });
  expect(calls).toEqual(["saveModel", "cancelModel"]);
});

test("while an action runs, the model select of both forms can keep the focus, and a choice changes nothing", () => {
  const { calls, handlers } = recorder();
  const forms: Partial<ProviderConnectionActionsView>[] = [
    { keyFor: CLAUDE_TARGET },
    { modelFor: CLAUDE_TARGET },
  ];
  for (const form of forms) {
    const select = (running: boolean) =>
      elementsOf(
        content(
          claudeWithKey("not_checked", "claude-opus-5-5"),
          {
            ...IDLE_PROVIDER_CONNECTION_ACTIONS,
            ...form,
            draftModel: "claude-opus-5-5",
            running,
          },
          handlers,
        ),
      ).find(
        (element) =>
          element.type === "select" &&
          element.props.id === PROVIDER_MODEL_INPUT_ID,
      )?.props;
    const choose = (running: boolean) =>
      select(running)?.onChange?.({
        currentTarget: { value: "claude-haiku-5-5" },
      });

    // A `disabled` select would drop the focus to the page.
    expect(select(true)?.disabled).toBeUndefined();
    expect(select(true)?.["aria-disabled"]).toBe("true");
    choose(true);
    expect(calls).toEqual([]);

    expect(select(false)?.["aria-disabled"]).toBeUndefined();
    choose(false);
    expect(calls.splice(0)).toEqual(["model claude-haiku-5-5"]);
  }
});

// ---- The check of a key against its provider (#32) -------------------------

const CHECKED_AT = "2026-12-22T10:00:00.000Z";

test("a connection with a key and a model offers a check first, and a checked one shows when it was checked", () => {
  const { calls, handlers } = recorder();
  const checked = known({
    revision: 6,
    status: "ready",
    connections: [
      {
        id: ID_1,
        kind: "claude",
        label: "Work",
        createdAt: AT,
        status: "key_refused",
        model: "claude-opus-5-5",
        checkedAt: CHECKED_AT,
      },
      {
        id: ID_2,
        kind: "codex",
        label: "Home",
        createdAt: AT,
        status: "credential_missing",
        model: null,
        checkedAt: null,
      },
    ],
  });
  const html = renderToString(content(checked, undefined, handlers));
  expect(html).toContain(
    `Key refused<!-- -->. <!-- -->${htmlText(PROVIDER_CONNECTION_STATUS_TEXTS.key_refused.text)}`,
  );
  expect(html).toContain(
    `<dt>Checked</dt><dd><time dateTime="${CHECKED_AT}">22 Dec 2026, 10:00</time></dd>`,
  );
  // One "Checked" for the one connection that a check decided, and one
  // check button for the one connection with something to send.
  expect(html.split("<dt>Checked</dt>")).toHaveLength(2);
  expect(html.split(">Check the connection</button>")).toHaveLength(2);
  expect(html).toContain(
    '<div class="account-actions"><button type="button" class="panel-action" aria-describedby="provider-connection-name-0">Check the connection</button>',
  );
  const elements = elementsOf(content(checked, undefined, handlers));
  for (const element of elements) {
    if (
      element.type === "button" &&
      textOf(element) === "Check the connection"
    ) {
      element.props.onClick?.({ currentTarget: null });
    }
  }
  expect(calls).toEqual([`check ${ID_1}`]);

  // While an action runs the check does nothing.
  const { calls: idle, handlers: quiet } = recorder();
  const running = elementsOf(
    content(
      checked,
      { ...IDLE_PROVIDER_CONNECTION_ACTIONS, running: true },
      quiet,
    ),
  );
  const button = running.find(
    (element) =>
      element.type === "button" && textOf(element) === "Check the connection",
  );
  expect(button?.props["aria-disabled"]).toBe("true");
  button?.props.onClick?.({ currentTarget: null });
  expect(idle).toEqual([]);
});

test("the handler of a check passes the row to the actions", async () => {
  const checkedRows: string[] = [];
  const controller: ProviderConnectionActions = {
    editKind: () => undefined,
    editLabel: () => undefined,
    register: () => Promise.resolve(),
    askRemove: () => undefined,
    askKey: () => undefined,
    editKey: () => undefined,
    editModel: () => undefined,
    saveKey: () => Promise.resolve(),
    cancelKey: () => undefined,
    askModel: () => undefined,
    saveModel: () => Promise.resolve(),
    cancelModel: () => undefined,
    askRemoveKey: () => undefined,
    check: (row) => {
      checkedRows.push(row.id);
      return Promise.resolve();
    },
    confirm: () => Promise.resolve(false),
    cancel: () => undefined,
    follow: () => undefined,
    followKey: () => () => undefined,
    screenLeft: () => undefined,
    accountChanged: () => undefined,
  };
  const acted = { current: null };
  const handlers = providerConnectionHandlers(
    controller,
    () => undefined,
    acted,
  );
  const row = describeProviderConnections(
    known({
      revision: 1,
      status: "ready",
      connections: [
        {
          id: ID_1,
          kind: "claude",
          label: "Work",
          createdAt: AT,
          status: "not_checked",
          model: "claude-opus-5-5",
          checkedAt: null,
        },
      ],
    }),
  ).rows![0]!;
  const button = {} as Element;
  handlers.onCheck(row, button);
  expect(acted.current).toBe(button);
  await Promise.resolve();
  expect(checkedRows).toEqual([ID_1]);
});
