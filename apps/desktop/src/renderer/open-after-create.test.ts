// "Open this workspace" and "Open this project" through the real `App`
// (the Project Manager's decision of 2026-11-12 on #95), and the focus once
// the home screen's form to create a workspace leaves. The tests run
// without a DOM, so React's hooks are replaced by a small synchronous
// stand-in: `App` is called as a function, its effects run after each
// call, and a state change calls it again. The returned elements are not
// rendered; the tests read the props that `App` passes to its children.
// This checks `App`'s wiring of the paths and the `useCreation` hook: the
// button offered, the click, and the focus once the button leaves, and the
// same for a project that the home screen lists. The last
// thirteen tests check when `App` forgets the texts of the chat composers,
// the forms that create an agent, the stops of the runs, the people action
// that waits, a pasted invitation code, and the answers for the join screen,
// for the devices section, and for the AI providers section, and when its
// header stops saying that a new sign-in must wait.
//
// The stand-in knows six hooks only: useState, useReducer, useMemo,
// useCallback, useRef, and useEffect. Any other hook of React throws a clear
// error here, so that a hook that `App` starts to use needs a stand-in
// first instead of reaching React without a renderer.
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type {
  AccountBridge,
  DeviceListBridge,
  InvitationActionsBridge,
  OwnJoinRequestActionsBridge,
  OwnJoinRequestsBridge,
  PeopleActionsBridge,
  ProviderConnectionsBridge,
  WorkspaceBridge,
} from "../shared/desktop-bridge.ts";
import type {
  AcceptInvitationResult,
  AccountStatus,
  CreateAgentResult,
  CreateJoinRequestResult,
  CreateProjectResult,
  CreateWorkspaceResult,
  DefinePersonResult,
  RegisterProviderConnectionResult,
  RevokeOtherDeviceResult,
  RunStopResult,
  WorkspaceView,
} from "../shared/ipc-contract.ts";

const hooks = vi.hoisted(() => {
  interface Slot {
    value?: unknown;
    deps?: readonly unknown[] | undefined;
    cleanup?: (() => void) | undefined;
    set?: (next: unknown) => void;
  }
  const store = {
    slots: [] as Slot[],
    index: 0,
    effects: [] as (() => void)[],
    dirty: false,
  };
  const changed = (
    before: readonly unknown[] | undefined,
    after: readonly unknown[] | undefined,
  ) =>
    before === undefined ||
    after === undefined ||
    before.length !== after.length ||
    before.some((value, index) => !Object.is(value, after[index]));
  const slot = (): Slot => {
    const index = store.index;
    store.index += 1;
    store.slots[index] ??= {};
    return store.slots[index];
  };
  const useState = (initial: unknown) => {
    const own = slot();
    if (own.set === undefined) {
      own.value = typeof initial === "function" ? initial() : initial;
      own.set = (next: unknown) => {
        const value =
          typeof next === "function"
            ? (next as (value: unknown) => unknown)(own.value)
            : next;
        if (!Object.is(value, own.value)) {
          own.value = value;
          store.dirty = true;
        }
      };
    }
    return [own.value, own.set];
  };
  const useReducer = (
    reducer: (state: unknown, action: unknown) => unknown,
    argument: unknown,
    init?: (argument: unknown) => unknown,
  ) => {
    const [value, set] = useState(() =>
      init === undefined ? argument : init(argument),
    ) as [unknown, (next: unknown) => void];
    const own = store.slots[store.index - 1] as Slot & {
      dispatch?: (action: unknown) => void;
    };
    own.dispatch ??= (action: unknown) =>
      set((state: unknown) => reducer(state, action));
    return [value, own.dispatch];
  };
  const useMemo = (make: () => unknown, deps?: readonly unknown[]) => {
    const own = slot();
    if (!("value" in own) || changed(own.deps, deps)) {
      own.value = make();
      own.deps = deps;
    }
    return own.value;
  };
  const useCallback = (callback: unknown, deps?: readonly unknown[]) =>
    useMemo(() => callback, deps);
  const useRef = (initial: unknown) => {
    const own = slot();
    if (!("value" in own)) {
      own.value = { current: initial };
    }
    return own.value;
  };
  const useEffect = (
    effect: () => void | (() => void),
    deps?: readonly unknown[],
  ) => {
    const own = slot();
    if ("deps" in own && !changed(own.deps, deps)) {
      return;
    }
    own.deps = deps;
    store.effects.push(() => {
      own.cleanup?.();
      const cleanup = effect();
      own.cleanup = typeof cleanup === "function" ? cleanup : undefined;
    });
  };
  return {
    store,
    api: { useState, useReducer, useMemo, useCallback, useRef, useEffect },
  };
});

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  const unknown = Object.fromEntries(
    Object.keys(react)
      .filter((name) => /^use([A-Z]|$)/.test(name) && !(name in hooks.api))
      .map((name) => [
        name,
        () => {
          throw new Error(
            `The React stand-in of open-after-create.test.ts has no ${name}; add one to its hooks first.`,
          );
        },
      ]),
  );
  return { ...react, ...unknown, ...hooks.api };
});

// `App` and its modules load afresh, with the stand-in.
vi.resetModules();
const { App } = await import("./App.tsx");
const {
  CREATE_DONE_MESSAGES,
  CREATE_DONE_SHORT_MESSAGES,
  CREATE_MESSAGES,
  CREATE_UNKNOWN_MESSAGES,
  describeCreateSentence,
} = await import("./creation-view.ts");
const {
  HOME_FORM_ID,
  HOME_TITLE_ID,
  PROJECTS_HEADING_ID,
  WORKSPACES_HEADING_ID,
} = await import("./Creation.tsx");
const { HomeScreen } = await import("./WorkspaceScreens.tsx");
const { describeProviderConnections, PROVIDER_CONNECTION_UNKNOWN_MESSAGES } =
  await import("./provider-connection-view.ts");
const {
  AGENT_CREATE_MESSAGES,
  agentCreateControls,
  idleAgentCreate,
  idleRunStop,
  RUN_STOP_MESSAGES,
  runStopControls,
} = await import("./agent-view.ts");

const WORKSPACE_A = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a1";
const WORKSPACE_B = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a2";
const NEW_WORKSPACE = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3";
const PROJECT = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192e1";
const NEW_PROJECT = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192e2";

let revision = 0;

function workspaceState(overrides: Partial<WorkspaceView> = {}): WorkspaceView {
  revision += 1;
  return {
    revision,
    status: "ready",
    workspaces: [
      { id: WORKSPACE_A, name: "Team Alpha" },
      { id: WORKSPACE_B, name: "Team Beta" },
    ],
    selectedWorkspaceId: WORKSPACE_A,
    projects: [{ id: PROJECT, name: "Launch Plan" }],
    openProjectId: null,
    ...overrides,
  } as WorkspaceView;
}

/** The elements that took the focus, by ID, and whether without a scroll. */
const focused: string[] = [];

/** The IDs of the elements that are not on the page; every other one is. */
const missing = new Set<string>();

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  focused.length = 0;
  missing.clear();
  const body = { id: "body" };
  const page = {
    body,
    activeElement: body,
    getElementById: (id: string) =>
      missing.has(id)
        ? null
        : {
            get isConnected() {
              return !missing.has(id);
            },
            contains: () => false,
            focus: (options?: FocusOptions) => {
              focused.push(
                options?.preventScroll === true ? `${id}, no scroll` : id,
              );
              page.activeElement = { id };
            },
          },
  };
  vi.stubGlobal("document", page);
});

/**
 * A workspace bridge whose creates confirm, recording every call with its
 * arguments, while chat messages wait to be sent: a switch answers
 * `waiting` until it comes with `discardWaiting`, which answers `ok`. The
 * report that no project is open, which `App` sends at the start, answers
 * `ok` too, so that no question is open before a click, as in the app.
 */
function fakeWorkspaces(createResult: CreateWorkspaceResult) {
  const calls: string[] = [];
  let listener: ((state: WorkspaceView) => void) | undefined;
  const bridge: WorkspaceBridge = {
    getState: () => new Promise(() => undefined),
    subscribeState: (next) => {
      listener = next;
      return () => undefined;
    },
    select: (...args: Parameters<WorkspaceBridge["select"]>) => {
      calls.push(`select ${JSON.stringify(args)}`);
      return Promise.resolve(
        args[1]?.discardWaiting === true
          ? { outcome: "ok" as const }
          : { outcome: "waiting" as const, count: 2, mayBeStoredCount: 0 },
      );
    },
    openProject: (...args: Parameters<WorkspaceBridge["openProject"]>) => {
      calls.push(`openProject ${JSON.stringify(args)}`);
      return Promise.resolve(
        args[0] === null || args[1]?.discardWaiting === true
          ? { outcome: "ok" as const }
          : { outcome: "waiting" as const, count: 1, mayBeStoredCount: 0 },
      );
    },
    create: (name) => {
      calls.push(`create ${name}`);
      return Promise.resolve(createResult);
    },
    createProject: (workspaceId, name) => {
      calls.push(`createProject ${workspaceId} ${name}`);
      return Promise.resolve<CreateProjectResult>({
        outcome: "ok",
        projectId: NEW_PROJECT,
      });
    },
    copyId: (workspaceId) => {
      calls.push(`copyId ${workspaceId}`);
      return Promise.resolve({ outcome: "ok" as const });
    },
  };
  return {
    bridge,
    calls,
    publish: (state: WorkspaceView) => listener?.(state),
  };
}

/** The shell over the bridges, rendered again after every change. */
function shell(
  bridge: WorkspaceBridge,
  account?: AccountBridge,
  peopleActions?: PeopleActionsBridge,
  others: Partial<import("./App.tsx").AppProps> = {},
) {
  // A shell of the same test before this one leaves it no state.
  hooks.store.slots = [];
  hooks.store.effects = [];
  let tree: ReactElement | undefined;
  const render = () => {
    for (let round = 0; round < 50; round += 1) {
      hooks.store.dirty = false;
      hooks.store.index = 0;
      tree = App({
        workspaces: bridge,
        account,
        peopleActions,
        ...others,
      }) as ReactElement;
      const effects = hooks.store.effects;
      hooks.store.effects = [];
      for (const effect of effects) {
        effect();
      }
      if (!hooks.store.dirty) {
        return;
      }
    }
    throw new Error("The shell kept changing.");
  };
  /** The props of the first element that has `name` among its props. */
  const propsWith = <T>(name: string): T => {
    const search = (node: ReactNode): T | undefined => {
      if (Array.isArray(node)) {
        for (const child of node as ReactNode[]) {
          const found = search(child);
          if (found !== undefined) {
            return found;
          }
        }
        return undefined;
      }
      if (node === null || typeof node !== "object" || !("props" in node)) {
        return undefined;
      }
      const props = (node as ReactElement<Record<string, unknown>>).props;
      return name in props ? (props as T) : search(props.children as ReactNode);
    };
    const found = search(tree);
    if (found === undefined) {
      throw new Error(`No element has ${name}.`);
    }
    return found;
  };
  const creation = () =>
    propsWith<{
      creation: import("./Creation.tsx").CreationControls;
    }>("creation").creation;
  render();
  return {
    render,
    creation,
    /**
     * The sentence that the status paragraph shows by the controls that
     * `App` passes on, as one text.
     */
    sentence: () => {
      const { view, created } = creation();
      if (view.message === undefined) {
        return undefined;
      }
      const { start, rest } = describeCreateSentence(view.message, created);
      return `${start}${rest}`;
    },
    question: () =>
      propsWith<{
        question: import("./workspace-view.ts").SwitchQuestion | undefined;
        onKeep: () => void;
        onDiscard: () => void;
      }>("onDiscard"),
    openView: () =>
      propsWith<{ view: { screen: string; projectId?: string } }>(
        "electronVersion",
      ).view,
    /** The kept text of a project's chat composer, as its screen gets it. */
    chatDrafts: () =>
      propsWith<{ chatDrafts: import("./chat-view.ts").ChatDrafts }>(
        "chatDrafts",
      ).chatDrafts,
    /** Presses the row of a project on the home screen. */
    openFromHome: (name: string) => {
      const { home, dispatch, focusAfterShow } =
        propsWith<Parameters<typeof HomeScreen>[0]>("home");
      const search = (node: ReactNode): (() => void) | undefined => {
        if (Array.isArray(node)) {
          return (node as ReactNode[])
            .map(search)
            .find((found) => found !== undefined);
        }
        if (node === null || typeof node !== "object" || !("props" in node)) {
          return undefined;
        }
        const { type, props } = node as ReactElement<{
          children?: ReactNode;
          onClick?: () => void;
        }>;
        return typeof type === "function"
          ? search((type as (own: typeof props) => ReactNode)(props))
          : props.children === name
            ? props.onClick
            : search(props.children);
      };
      const press = search(
        HomeScreen({
          home,
          unseenClaims: false,
          signIn: "none",
          start: { running: false, message: undefined },
          onStartSignIn: () => undefined,
          dispatch,
          focusAfterShow,
        }),
      );
      if (press === undefined) {
        throw new Error(`The home screen does not list ${name}.`);
      }
      press();
      render();
    },
    /** Shows another screen, as the sidebar does. */
    show: (screen: "account" | "people" | "join" | "about") => {
      propsWith<{
        dispatch: (action: import("./screens.ts").ShellAction) => void;
      }>("dispatch").dispatch({ type: "show-screen", screen });
      render();
    },
    /** Opens a project, or shows a side panel of the open one. */
    dispatch: (action: import("./screens.ts").ShellAction) => {
      propsWith<{
        dispatch: (action: import("./screens.ts").ShellAction) => void;
      }>("dispatch").dispatch(action);
      render();
    },
    /** The forms that create an agent, as the open project's panel gets them. */
    agentForms: () =>
      propsWith<{
        agentForms: import("./AgentPanel.tsx").HeldAgentCreateForms;
      }>("agentForms").agentForms,
    /** The stops of the runs, as the open project's panel gets them. */
    runStops: () =>
      propsWith<{
        runStops: import("./AgentPanel.tsx").HeldRunStops;
      }>("runStops").runStops,
    /** The people actions and what they show, as the people screen gets them. */
    heldPeople: () => {
      const { people, peopleView } = propsWith<{
        heldPeopleActions: import("./PeopleScreen.tsx").HeldPeopleActions;
      }>("heldPeopleActions").heldPeopleActions;
      if (people === undefined) {
        throw new Error("The shell holds no people actions.");
      }
      return { people, view: peopleView };
    },
    /** The join screen's controllers and what they show, as it gets them. */
    heldJoin: () =>
      propsWith<{
        heldJoinActions: import("./JoinScreen.tsx").HeldJoinActions;
      }>("heldJoinActions").heldJoinActions,
    /** The device actions and what they show, as the account screen gets them. */
    heldDevices: () =>
      propsWith<{
        heldDeviceActions: import("./DevicesSection.tsx").HeldDeviceActions;
      }>("heldDeviceActions").heldDeviceActions,
    /** The provider connection actions and what they show, as the account screen gets them. */
    heldProviders: () => {
      const { controller, view } = propsWith<{
        heldProviderConnectionActions: import("./ProviderConnectionsSection.tsx").HeldProviderConnectionActions;
      }>("heldProviderConnectionActions").heldProviderConnectionActions;
      if (controller === undefined) {
        throw new Error("The shell holds no provider connection actions.");
      }
      return { controller, view };
    },
    /** Whether the header gets that a new sign-in cannot start yet. */
    signInWaits: () =>
      propsWith<{ signInWaits: boolean }>("signInWaits").signInWaits,
  };
}

async function settle(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await Promise.resolve();
  }
}

test("App offers Open this workspace for an unselected new workspace, selects it through the sidebar's switch with the ID alone, and moves the focus once it leaves", async () => {
  const fake = fakeWorkspaces({
    outcome: "ok",
    workspaceId: NEW_WORKSPACE,
    selected: false,
  });
  const app = shell(fake.bridge);
  fake.publish(workspaceState());
  app.render();
  app.creation().onOpen("workspaces", null);
  app.render();
  app.creation().onDialogDraft("Team Gamma");
  app.render();
  app.creation().onConfirm();
  await settle();
  app.render();
  expect(fake.calls).toContain("create Team Gamma");
  // Not before the list holds it, and the long sentence says what to do.
  expect(app.creation().created).toBeUndefined();
  expect(app.sentence()).toBe(CREATE_DONE_MESSAGES.workspaceNotSelected);

  const listed = [
    { id: NEW_WORKSPACE, name: "Team Gamma" },
    { id: WORKSPACE_A, name: "Team Alpha" },
    { id: WORKSPACE_B, name: "Team Beta" },
  ];
  fake.publish(workspaceState({ workspaces: listed }));
  app.render();
  expect(app.creation().created).toEqual({
    kind: "workspace",
    place: "workspaces",
    workspaceId: NEW_WORKSPACE,
  });
  expect(CREATE_MESSAGES.openWorkspace).toBe("Open this workspace");
  // Next to the button, the sentence is the short one.
  expect(app.sentence()).toBe(CREATE_DONE_SHORT_MESSAGES.workspace);

  // No question is open before the click.
  expect(app.question().question).toBeUndefined();
  const before = fake.calls.length;
  app.creation().onOpenCreated();
  await settle();
  app.render();
  // The sidebar's switch, with the ID alone: messages wait, so it asks.
  expect(fake.calls.slice(before)).toEqual([`select ["${NEW_WORKSPACE}"]`]);
  expect(app.question().question).toEqual({
    kind: "workspace",
    count: 2,
    mayBeStoredCount: 0,
  });
  expect(focused).toEqual([]);

  // Only the person's answer drops the waiting messages.
  app.question().onDiscard();
  await settle();
  app.render();
  expect(fake.calls.slice(before)).toEqual([
    `select ["${NEW_WORKSPACE}"]`,
    `select ["${NEW_WORKSPACE}",{"discardWaiting":true}]`,
  ]);
  expect(app.question().question).toBeUndefined();
  expect(focused).toEqual([]);

  // Once it is selected, the button leaves, and the focus, which fell to
  // the page, moves to the Workspaces heading.
  fake.publish(
    workspaceState({
      workspaces: listed,
      selectedWorkspaceId: NEW_WORKSPACE,
      projects: [],
    }),
  );
  app.render();
  expect(app.creation().created).toBeUndefined();
  expect(focused).toEqual([WORKSPACES_HEADING_ID]);
});

test("App offers Open this project once its event lists it, and opens it through the shell's open-project, which the main process gets without a discard until the person's answer", async () => {
  const fake = fakeWorkspaces({
    outcome: "ok",
    workspaceId: NEW_WORKSPACE,
    selected: true,
  });
  const app = shell(fake.bridge);
  fake.publish(workspaceState());
  app.render();
  app.creation().onOpen("projects", null);
  app.render();
  app.creation().onDialogDraft("Roadmap");
  app.render();
  app.creation().onConfirm();
  await settle();
  app.render();
  expect(fake.calls).toContain(`createProject ${WORKSPACE_A} Roadmap`);
  expect(app.creation().created).toBeUndefined();
  expect(app.sentence()).toBe(CREATE_DONE_MESSAGES.project);

  // Its `workspace.project.created` event lists it.
  const projects = [
    { id: PROJECT, name: "Launch Plan" },
    { id: NEW_PROJECT, name: "Roadmap" },
  ];
  fake.publish(workspaceState({ projects }));
  app.render();
  expect(app.creation().created).toEqual({
    kind: "project",
    place: "projects",
    projectId: NEW_PROJECT,
  });
  expect(app.sentence()).toBe(CREATE_DONE_SHORT_MESSAGES.project);

  // No question is open before the click.
  expect(app.question().question).toBeUndefined();
  const before = fake.calls.length;
  app.creation().onOpenCreated();
  app.render();
  expect(app.openView()).toMatchObject({
    screen: "chat",
    projectId: NEW_PROJECT,
  });
  await settle();
  app.render();
  // The report of the open project, without a discard: messages wait, so
  // the shell asks.
  expect(fake.calls.slice(before)).toEqual([`openProject ["${NEW_PROJECT}"]`]);
  expect(app.question().question).toEqual({
    kind: "project",
    count: 1,
    mayBeStoredCount: 0,
  });
  expect(focused).toEqual([]);

  // Only the person's answer drops the waiting messages.
  app.question().onDiscard();
  await settle();
  app.render();
  expect(fake.calls.slice(before)).toEqual([
    `openProject ["${NEW_PROJECT}"]`,
    `openProject ["${NEW_PROJECT}",{"discardWaiting":true}]`,
  ]);
  expect(app.question().question).toBeUndefined();
  expect(focused).toEqual([]);

  // Once the main process opened it, the button leaves, and the focus
  // moves to the Projects heading.
  fake.publish(workspaceState({ projects, openProjectId: NEW_PROJECT }));
  app.render();
  expect(app.creation().created).toBeUndefined();
  expect(focused).toEqual([PROJECTS_HEADING_ID]);
  // The sentence stays short; it does not grow back.
  expect(app.sentence()).toBe(CREATE_DONE_SHORT_MESSAGES.project);
});

/** An account without a workspace, whose home screen offers the form. */
function noWorkspace(overrides: Partial<WorkspaceView> = {}): WorkspaceView {
  return workspaceState({
    workspaces: [],
    selectedWorkspaceId: null,
    projects: [],
    ...overrides,
  });
}

/** The list after a read that failed. */
function unreadList(): WorkspaceView {
  return noWorkspace({ status: "unavailable", problem: "unavailable" });
}

/** The list once it holds the new workspace, which is selected by default. */
function newWorkspaceListed(): WorkspaceView {
  return noWorkspace({
    workspaces: [{ id: NEW_WORKSPACE, name: "Team Gamma" }],
    selectedWorkspaceId: NEW_WORKSPACE,
  });
}

/** The shell on the home screen with the form and a name in its field. */
function homeForm(createResult: CreateWorkspaceResult) {
  const fake = fakeWorkspaces(createResult);
  const app = shell(fake.bridge);
  fake.publish(noWorkspace());
  app.render();
  expect(app.openView().screen).toBe("home");
  expect(app.creation().offer.home).toBe(true);
  app.creation().onHomeDraft("Team Gamma");
  app.render();
  return {
    app,
    /** Shows `state`, which takes the form off the page. */
    formLeaves: (state: WorkspaceView) => {
      missing.add(HOME_FORM_ID);
      fake.publish(state);
      app.render();
      expect(app.creation().offer.home).toBe(false);
    },
  };
}

test.each([
  { list: "cannot be read", state: unreadList },
  { list: "holds the workspace", state: newWorkspaceListed },
])(
  "after an uncertain create at home, the focus moves to the home screen's title once the form leaves because the list $list",
  async ({ state }) => {
    const { app, formLeaves } = homeForm({ outcome: "unknown" });
    app.creation().onCreateFromHome();
    await settle();
    app.render();
    // The form is still there, and so is the focus.
    expect(app.sentence()).toBe(CREATE_UNKNOWN_MESSAGES.workspace);
    expect(focused).toEqual([]);

    formLeaves(state());
    expect(focused).toEqual([HOME_TITLE_ID]);
    // The name stays for the form's return.
    expect(app.creation().view.homeDraft).toBe("Team Gamma");
  },
);

test("without a create at home, no focus moves when the home screen's form leaves", () => {
  const { formLeaves } = homeForm({ outcome: "unknown" });
  formLeaves(unreadList());
  expect(focused).toEqual([]);
});

test("after an uncertain create at home, a focus that the person moved elsewhere stays when the form leaves", async () => {
  const { app, formLeaves } = homeForm({ outcome: "unknown" });
  app.creation().onCreateFromHome();
  await settle();
  app.render();
  vi.stubGlobal("document", {
    ...document,
    activeElement: { id: "a button of the sidebar" },
  });
  formLeaves(unreadList());
  expect(focused).toEqual([]);
});

test.each(["before", "after"])(
  "after a confirmed create at home, the focus moves to the home screen's title once, when the list holds the workspace %s the answer",
  async (order) => {
    const { app, formLeaves } = homeForm({
      outcome: "ok",
      workspaceId: NEW_WORKSPACE,
      selected: true,
    });
    app.creation().onCreateFromHome();
    app.render();
    if (order === "before") {
      formLeaves(newWorkspaceListed());
      expect(app.creation().view.running).toBe(true);
    }
    await settle();
    app.render();
    if (order === "after") {
      formLeaves(newWorkspaceListed());
    }
    expect(app.sentence()).toBe(CREATE_DONE_MESSAGES.workspaceSelected);
    expect(focused).toEqual([HOME_TITLE_ID]);
  },
);

test("App moves the focus to the Workspaces heading when Open this project leaves while the Projects heading is not on the page", async () => {
  const fake = fakeWorkspaces({
    outcome: "ok",
    workspaceId: NEW_WORKSPACE,
    selected: true,
  });
  const app = shell(fake.bridge);
  fake.publish(workspaceState());
  app.render();
  app.creation().onOpen("projects", null);
  app.render();
  app.creation().onDialogDraft("Roadmap");
  app.render();
  app.creation().onConfirm();
  await settle();
  app.render();
  fake.publish(
    workspaceState({
      projects: [
        { id: PROJECT, name: "Launch Plan" },
        { id: NEW_PROJECT, name: "Roadmap" },
      ],
    }),
  );
  app.render();
  expect(app.creation().created).toMatchObject({ place: "projects" });

  // The workspace is no longer selected, so the projects and their heading
  // leave the page with the button.
  missing.add(PROJECTS_HEADING_ID);
  fake.publish(
    workspaceState({
      workspaces: [{ id: WORKSPACE_B, name: "Team Beta" }],
      selectedWorkspaceId: null,
      projects: [],
    }),
  );
  app.render();
  expect(app.creation().created).toBeUndefined();
  expect(focused).toEqual([WORKSPACES_HEADING_ID]);
});

test("a project's row on the home screen opens it as the sidebar does, which asks while chat messages wait, and moves the focus to the chat's title", async () => {
  const fake = fakeWorkspaces({ outcome: "unknown" });
  const app = shell(fake.bridge);
  fake.publish(workspaceState());
  app.render();
  expect(app.openView().screen).toBe("home");
  const before = fake.calls.length;
  app.openFromHome("Launch Plan");
  expect(app.openView()).toMatchObject({ screen: "chat", projectId: PROJECT });
  expect(focused).toEqual(["chat-title, no scroll"]);
  await settle();
  app.render();
  expect(fake.calls.slice(before)).toEqual([`openProject ["${PROJECT}"]`]);
  expect(app.question().question).toEqual({
    kind: "project",
    count: 1,
    mayBeStoredCount: 0,
  });

  app.question().onDiscard();
  await settle();
  app.render();
  expect(fake.calls.at(-1)).toBe(
    `openProject ["${PROJECT}",{"discardWaiting":true}]`,
  );
  expect(app.question().question).toBeUndefined();
});

test.each([
  {
    shown: "the main process's open project",
    openProjectId: PROJECT,
    view: { screen: "chat", projectId: PROJECT },
    gone: [],
    left: true,
    target: ["chat-title, no scroll"],
  },
  {
    shown: "the home screen, because the main process holds no open project",
    openProjectId: null,
    view: { screen: "home" },
    gone: ["chat-title"],
    left: true,
    target: [`${HOME_TITLE_ID}, no scroll`],
  },
  {
    shown: "a focus that the dialog gave back",
    openProjectId: PROJECT,
    view: { screen: "chat", projectId: PROJECT },
    gone: [],
    left: false,
    target: [],
  },
])(
  "Keep after a project's row on the home screen takes the shell back, and a focus that fell to the page with the other chat goes to the title of what is shown, and only such a one: $shown",
  async ({ openProjectId, view, gone, left, target }) => {
    const fake = fakeWorkspaces({ outcome: "unknown" });
    const app = shell(fake.bridge);
    // The report that no project is open has not reached the main process.
    fake.publish(
      workspaceState({
        projects: [
          { id: PROJECT, name: "Launch Plan" },
          { id: NEW_PROJECT, name: "Roadmap" },
        ],
        openProjectId,
      }),
    );
    app.render();
    app.openFromHome("Roadmap");
    await settle();
    app.render();
    expect(app.question().question).toEqual({
      kind: "project",
      count: 1,
      mayBeStoredCount: 0,
    });
    expect(focused).toEqual(["chat-title, no scroll"]);

    focused.length = 0;
    gone.forEach((id) => missing.add(id));
    Object.assign(document, {
      activeElement: left ? document.body : { id: "a project in the sidebar" },
    });
    app.question().onKeep();
    app.render();
    expect(app.question().question).toBeUndefined();
    expect(app.openView()).toMatchObject(view);
    expect(focused).toEqual(target);
  },
);

test("App keeps the text of each project's chat through a switch of the workspace, and forgets all of them with a state without a signed-in device, also when the next state comes before App renders again", () => {
  const fake = fakeWorkspaces({ outcome: "unknown" });
  const app = shell(fake.bridge);
  fake.publish(workspaceState());
  app.render();
  const texts = () =>
    [PROJECT, NEW_PROJECT].map((id) => app.chatDrafts().composer(id).text);
  const type = (projectId: string, text: string) =>
    app
      .chatDrafts()
      .setComposer(projectId, { text, sending: false, notice: undefined });
  type(PROJECT, "For the first project");
  type(NEW_PROJECT, "For the second project");

  fake.publish(
    workspaceState({
      status: "loading",
      selectedWorkspaceId: WORKSPACE_B,
      projects: [],
    }),
  );
  app.render();
  fake.publish(workspaceState());
  app.render();
  expect(texts()).toEqual(["For the first project", "For the second project"]);

  // One render follows both states, so it shows only the second one.
  fake.publish(
    workspaceState({
      status: "signed_out",
      workspaces: [],
      selectedWorkspaceId: null,
      projects: [],
    }),
  );
  fake.publish(workspaceState());
  app.render();
  expect(texts()).toEqual(["", ""]);
});

/** The shell, on the About screen, after a definition of Grace that waits. */
function definitionWaits() {
  const answers: ((result: DefinePersonResult) => void)[] = [];
  const calls: string[] = [];
  const peopleActions = {
    define: (workspaceId: string, name: string) => {
      calls.push(`${workspaceId} ${name}`);
      return new Promise<DefinePersonResult>((resolve) => {
        answers.push(resolve);
      });
    },
  } as unknown as PeopleActionsBridge;
  const fake = fakeWorkspaces({ outcome: "unknown" });
  const app = shell(fake.bridge, undefined, peopleActions);
  fake.publish(workspaceState());
  app.render();
  app.show("people");
  /** The people screen shows its first people, which the main process sends. */
  const peopleShown = () => {
    app.heldPeople().people.listChanged(peopleOf(WORKSPACE_A), Date.now());
    app.render();
  };
  peopleShown();
  app.heldPeople().people.editDefineDraft("Grace");
  void app.heldPeople().people.define(WORKSPACE_A);
  app.render();
  app.show("about");
  return {
    app,
    fake,
    calls,
    answer: async () => {
      answers[0]?.({
        outcome: "refused",
        reason: "rate_limited",
        retryAfterMs: 60_000,
      });
      await settle();
      app.render();
    },
    /** What the people screen shows of its actions once it is shown again. */
    returned: () => {
      app.show("people");
      peopleShown();
      return app.heldPeople().view;
    },
  };
}

function peopleOf(
  workspaceId: string,
): import("./people-view.ts").PeopleScreenView {
  return {
    kind: "known",
    state: {
      revision: 1,
      status: "ready",
      workspaceId,
      workspaceName: "Team Alpha",
      ownMemberId: null,
      people: [],
      morePeople: 0,
      ownershipOffer: null,
      maxUnclaimedMembers: null,
    },
  };
}

test("App keeps a people action that waits while another screen is shown, with its lock, its name, and its answer, and forgets them with another workspace and with a state without a signed-in device, also when the next state comes before App renders again", async () => {
  const start = Date.parse("2026-11-09T12:00:00.000Z");
  vi.useFakeTimers({ now: start, toFake: ["Date"] });
  const back = definitionWaits();
  expect(back.returned()).toMatchObject({
    running: true,
    defineDraft: "Grace",
  });
  await back.app.heldPeople().people.define(WORKSPACE_A);
  expect(back.calls).toEqual([`${WORKSPACE_A} Grace`]);

  const away = definitionWaits();
  await away.answer();
  // The wait of 1 minute counts from the answer.
  vi.setSystemTime(start + 20_000);
  expect(away.returned()).toMatchObject({
    running: false,
    defineDraft: "Grace",
    message:
      "The person could not be added. The server asked to wait. Try again in 40 seconds.",
  });

  for (const [name, between] of [
    ["another workspace", { selectedWorkspaceId: WORKSPACE_B }],
    [
      "a sign-out",
      { status: "signed_out", workspaces: [], selectedWorkspaceId: null },
    ],
  ] as const) {
    const ended = definitionWaits();
    await ended.answer();
    ended.fake.publish(workspaceState(between as Partial<WorkspaceView>));
    if (name === "another workspace") {
      ended.app.render();
    }
    ended.fake.publish(workspaceState());
    ended.app.render();
    expect(ended.returned(), name).toMatchObject({
      running: false,
      defineDraft: "",
      message: undefined,
    });
  }
});

const AGENT_REFUSED: CreateAgentResult = {
  outcome: "refused",
  reason: "failed",
  retryAfterMs: null,
};

/**
 * The shell with a project open and the form of its agent panel, which
 * creates an agent whose answer waits.
 */
function agentCreationWaits() {
  const sent: string[][] = [];
  const answers: ((result: CreateAgentResult) => void)[] = [];
  const agents = {
    createAgent: (projectId: string, name: string) => {
      sent.push([projectId, name]);
      return new Promise<CreateAgentResult>((resolve) => {
        answers.push(resolve);
      });
    },
  };
  const fake = fakeWorkspaces({ outcome: "unknown" });
  const app = shell(fake.bridge);
  fake.publish(workspaceState());
  app.render();
  /** The form of `projectId`, as the panel gets it while it shows the project. */
  const form = (projectId: string) => {
    const { forms, update } = app.agentForms();
    return agentCreateControls(agents, projectId, forms, update);
  };
  const open = (projectId: string) =>
    app.dispatch({ type: "open-project", projectId });
  const showPanel = (panel: "agents" | "repositories") =>
    app.dispatch({ type: "show-panel", panel });
  const create = (projectId: string, name: string) => {
    open(projectId);
    form(projectId).onDraft(name);
    app.render();
    form(projectId).onCreate();
    app.render();
  };
  create(PROJECT, "Work name");
  return {
    app,
    fake,
    form,
    open,
    showPanel,
    create,
    /** What was sent: the project and the name of each creation. */
    sent,
    answer: async (index: number, result = AGENT_REFUSED) => {
      answers[index]?.(result);
      await settle();
      app.render();
    },
  };
}

test("App keeps the form that creates an agent in each project while another screen is shown and through a switch of the workspace: its name, its waiting creation, and the sentence of its answer", async () => {
  for (const answered of [false, true]) {
    const { app, fake, form, open, answer } = agentCreationWaits();
    app.show("about");
    if (answered) {
      await answer(0);
    }
    fake.publish(
      workspaceState({
        status: "loading",
        selectedWorkspaceId: WORKSPACE_B,
        projects: [],
      }),
    );
    app.render();
    fake.publish(workspaceState());
    app.render();
    open(PROJECT);
    expect(form(PROJECT).view).toMatchObject({
      draft: "Work name",
      running: !answered,
    });
    await answer(0);
    expect(form(PROJECT).view).toMatchObject({
      draft: "Work name",
      running: false,
      sentence: "The agent could not be created. The server refused it.",
    });
    expect(form(NEW_PROJECT).view).toEqual(idleAgentCreate(NEW_PROJECT));
  }
});

test("App keeps the form that creates an agent in each project while the side panel shows the repositories: a typed name, a creation that still runs, and the sentence of a refusal or of an unknown result, and sends the creation once", async () => {
  for (const [result, sentence] of [
    [AGENT_REFUSED, "The agent could not be created. The server refused it."],
    [{ outcome: "unknown" }, AGENT_CREATE_MESSAGES.unknown],
  ] as const) {
    for (const answered of [false, true]) {
      const { app, fake, form, open, showPanel, sent, answer } =
        agentCreationWaits();
      fake.publish(
        workspaceState({
          projects: [
            { id: PROJECT, name: "Launch Plan" },
            { id: NEW_PROJECT, name: "Roadmap" },
          ],
        }),
      );
      app.render();
      open(NEW_PROJECT);
      form(NEW_PROJECT).onDraft("Only typed");
      app.render();
      open(PROJECT);

      showPanel("repositories");
      if (answered) {
        await answer(0, result);
      }
      showPanel("agents");
      expect(form(PROJECT).view).toMatchObject({
        draft: "Work name",
        running: !answered,
        sentence: answered ? sentence : AGENT_CREATE_MESSAGES.creating,
      });

      await answer(0, result);
      const last = { draft: "Work name", running: false, sentence };
      expect(form(PROJECT).view).toMatchObject(last);
      showPanel("repositories");
      showPanel("agents");
      expect(form(PROJECT).view).toMatchObject(last);
      expect(form(NEW_PROJECT).view).toEqual({
        ...idleAgentCreate(NEW_PROJECT),
        draft: "Only typed",
      });
      expect(sent).toEqual([[PROJECT, "Work name"]]);
    }
  }
});

test("App forgets the forms that create an agent with a state without a signed-in device, whichever tab the side panel shows and also when the next state comes before App renders again, and an answer that comes later changes no form", async () => {
  for (const panel of ["agents", "repositories"] as const) {
    const { app, fake, form, open, showPanel, create, answer } =
      agentCreationWaits();
    const signOut = () => {
      showPanel(panel);
      // One render follows both states, so it shows only the second one.
      fake.publish(
        workspaceState({
          status: "signed_out",
          workspaces: [],
          selectedWorkspaceId: null,
          projects: [],
        }),
      );
      fake.publish(workspaceState());
      app.render();
      open(PROJECT);
    };
    signOut();
    expect(form(PROJECT).view).toEqual(idleAgentCreate(PROJECT));
    await answer(0);
    expect(form(PROJECT).view).toEqual(idleAgentCreate(PROJECT));

    // Nor does it change a form that was started since.
    create(PROJECT, "Another name");
    signOut();
    create(PROJECT, "A third name");
    await answer(1);
    expect(form(PROJECT).view).toMatchObject({
      draft: "A third name",
      running: true,
    });
  }
});

/** An account bridge that names the signed-in device that the test sets. */
function fakeAccount() {
  let listener: (status: AccountStatus) => void = () => undefined;
  const bridge = {
    subscribeStatus: (next: (status: AccountStatus) => void) => {
      listener = next;
      return () => undefined;
    },
  } as unknown as AccountBridge;
  /** Signs in as `deviceId`, or signs out with null. */
  const publish = (deviceId: string | null) =>
    listener({
      device: { state: "ok" },
      signIn: { state: "idle" },
      account:
        deviceId === null
          ? { kind: "signed_out" }
          : {
              kind: "signed_in",
              login: "octocat",
              displayName: "Octo",
              deviceId,
              signInExpiresAt: "2026-12-06T10:00:00.000Z",
            },
      session: { state: "ready" },
      lastOutcome: null,
      retryAfter: null,
    } as unknown as AccountStatus);
  return { bridge, publish };
}

const DEVICE = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192d1";
const OTHER_DEVICE = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192d2";
const CODE = `mmdi_${"A".repeat(43)}`;

test("App drops a pasted invitation code when another workspace is selected while the join screen is shown", () => {
  const fake = fakeWorkspaces({ outcome: "unknown" });
  const app = shell(fake.bridge, undefined, undefined, {
    invitationActions: {} as InvitationActionsBridge,
  });
  fake.publish(workspaceState());
  app.render();
  app.show("join");
  app.heldJoin().invitation?.editCode(CODE);
  fake.publish(workspaceState());
  app.render();
  expect(app.heldJoin().invitationView.code).toBe(CODE);
  fake.publish(workspaceState({ selectedWorkspaceId: WORKSPACE_B }));
  app.render();
  expect(app.heldJoin().invitationView.code).toBe("");
});

/**
 * The shell on the About screen after three actions that wait for their
 * answers: an accept and a request to join on the join screen, and a
 * revocation of another device on the account screen. The person goes
 * straight from `last`, one of the two, to the About screen.
 */
async function answersWait(last: "account" | "join") {
  const answers: {
    accept?: (result: AcceptInvitationResult) => void;
    create?: (result: CreateJoinRequestResult) => void;
    revoke?: (result: RevokeOtherDeviceResult) => void;
  } = {};
  const fake = fakeWorkspaces({ outcome: "unknown" });
  const account = fakeAccount();
  const app = shell(fake.bridge, account.bridge, undefined, {
    invitationActions: {
      preview: () =>
        Promise.resolve({
          outcome: "ok",
          workspaceName: "Team Beta",
          displayName: "Kate",
          inviterName: "Ada",
          inviterLogin: "ada",
          inviterVerifiedAt: "2026-11-06T10:00:00.000Z",
          expiresAt: "2999-01-01T00:00:00.000Z",
        }),
      accept: () =>
        new Promise((resolve) => {
          answers.accept = resolve;
        }),
    } as unknown as InvitationActionsBridge,
    ownJoinRequests: {} as OwnJoinRequestsBridge,
    ownJoinRequestActions: {
      create: () =>
        new Promise((resolve) => {
          answers.create = resolve;
        }),
    } as unknown as OwnJoinRequestActionsBridge,
    devices: {
      revokeDevice: () =>
        new Promise((resolve) => {
          answers.revoke = resolve;
        }),
    } as unknown as DeviceListBridge,
  });
  fake.publish(workspaceState());
  account.publish(DEVICE);
  app.render();

  /** Shows a screen with its first list, after which it says its sentences. */
  const open = (screen: "account" | "join") => {
    app.show(screen);
    if (screen === "account") {
      app.heldDevices().controller?.listChanged({ kind: "unavailable" });
    } else {
      app.heldJoin().invitation?.screenShown();
      app.heldJoin().requests?.listChanged({ kind: "unavailable" });
    }
    app.render();
  };
  const start = {
    account: () => {
      void app.heldDevices().controller?.revoke(OTHER_DEVICE, "lost");
    },
    join: async () => {
      const { invitation, requests } = app.heldJoin();
      invitation?.editCode(CODE);
      await invitation?.preview();
      invitation?.ask();
      void invitation?.confirm();
      requests?.editWorkspaceId(WORKSPACE_B);
      void requests?.submit();
    },
  };
  for (const screen of [last === "join" ? "account" : "join", last] as const) {
    open(screen);
    await start[screen]();
    app.render();
  }
  app.show("about");
  /** The sentences that the two screens get now. */
  const held = () => [
    app.heldDevices().view.message,
    app.heldJoin().invitationView.message,
    app.heldJoin().requestsView.formMessage,
  ];
  return {
    app,
    fake,
    account,
    running: () => [
      app.heldDevices().view.running,
      app.heldJoin().invitationView.running,
      app.heldJoin().requestsView.running,
    ],
    answer: async () => {
      answers.accept?.({
        outcome: "refused",
        reason: "rate_limited",
        retryAfterMs: 60_000,
      });
      answers.create?.({
        outcome: "refused",
        reason: "rate_limited",
        retryAfterMs: 60_000,
      });
      answers.revoke?.({ outcome: "failed", reason: "failed" });
      await settle();
      app.render();
    },
    held,
    /** The sentences of the two screens once each is shown again with its first list. */
    sentences: () => {
      open("account");
      const [device] = held();
      open("join");
      return [device, ...held().slice(1)];
    },
  };
}

test("App keeps an accept, a request to join, and a revocation of another device that wait while another screen is shown, and their answers for the join screen and the devices section", async () => {
  const start = Date.parse("2026-11-09T12:00:00.000Z");
  const none = [undefined, undefined, undefined];
  for (const last of ["account", "join"] as const) {
    vi.useFakeTimers({ now: start, toFake: ["Date"] });
    const waits = await answersWait(last);
    expect(waits.running(), last).toEqual([true, true, true]);
    expect(waits.app.heldJoin().invitationView.code, last).toBe("");
    expect(waits.app.heldJoin().requestsView.workspaceId, last).toBe("");
    await waits.answer();
    expect(waits.running(), last).toEqual([false, false, false]);
    // A sentence waits until its screen has its first list, so that a
    // screen reader announces it.
    expect(waits.held(), last).toEqual(none);
    for (const screen of ["account", "join"] as const) {
      waits.app.show(screen);
      expect(waits.held(), last).toEqual(none);
    }
    // The wait of 1 minute counts from the answer.
    vi.setSystemTime(start + 20_000);
    expect(waits.sentences(), last).toEqual([
      expect.stringContaining("The device could not be revoked."),
      expect.stringMatching(
        /^You did not join the workspace\..* Try again in 40 seconds\.$/,
      ),
      expect.stringMatching(
        /^No request to join was made\..* Try again in 40 seconds\.$/,
      ),
    ]);
    // Each one shows once.
    expect(waits.sentences(), last).toEqual(none);
  }
});

test("App forgets the answers that wait for the join screen and the devices section with a sign-out and with another device, also when the next workspace state comes before App renders again", async () => {
  for (const next of [null, OTHER_DEVICE]) {
    for (const answered of [false, true]) {
      const waits = await answersWait("account");
      if (answered) {
        await waits.answer();
      }
      waits.account.publish(next);
      waits.fake.publish(
        workspaceState({
          status: "signed_out",
          workspaces: [],
          selectedWorkspaceId: null,
        }),
      );
      waits.fake.publish(workspaceState());
      waits.app.render();
      await waits.answer();
      expect(waits.sentences()).toEqual([undefined, undefined, undefined]);
    }
  }
});

const CONNECTIONS = describeProviderConnections({
  kind: "known",
  state: {
    revision: 1,
    status: "ready",
    connections: [
      {
        id: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192e1",
        kind: "claude",
        label: "Work",
        createdAt: "2026-11-24T09:00:00.000Z",
        status: "credential_missing",
        model: null,
        checkedAt: null,
      },
    ],
  },
});

/** The shell on the Account screen with a listed AI provider connection. */
function withConnections() {
  let answer: (result: RegisterProviderConnectionResult) => void = () =>
    undefined;
  const fake = fakeWorkspaces({ outcome: "unknown" });
  const account = fakeAccount();
  const app = shell(fake.bridge, account.bridge, undefined, {
    providerConnections: {
      register: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    } as unknown as ProviderConnectionsBridge,
  });
  fake.publish(workspaceState());
  account.publish(DEVICE);
  app.render();
  const open = () => {
    app.show("account");
    app.heldProviders().controller.follow(CONNECTIONS, "known");
    app.render();
  };
  open();
  return {
    app,
    account,
    open,
    answer: async (result: RegisterProviderConnectionResult) => {
      answer(result);
      await settle();
      app.render();
    },
  };
}

test("App keeps the adding of an AI provider connection that waits while another screen is shown, and its answer for the account screen, until a sign-out or another device", async () => {
  for (const [next, kept] of [
    [DEVICE, true],
    [null, false],
    [OTHER_DEVICE, false],
  ] as const) {
    for (const answered of [false, true]) {
      const { app, account, open, answer } = withConnections();
      app.heldProviders().controller.editLabel("Work name");
      void app.heldProviders().controller.register();
      app.show("about");
      expect(app.heldProviders().view).toMatchObject({
        running: true,
        draftLabel: "",
      });
      const unknown = () => answer({ outcome: "unknown" });
      if (answered) {
        await unknown();
      }
      account.publish(next);
      app.render();
      if (!answered) {
        await unknown();
      }
      expect(app.heldProviders().view).toMatchObject({
        running: false,
        message: undefined,
      });
      open();
      expect(app.heldProviders().view.message).toBe(
        kept ? PROVIDER_CONNECTION_UNKNOWN_MESSAGES.register : undefined,
      );
    }
  }
});

test("App never holds a typed API key in what it shows, and the key ends as the person leaves the account screen", () => {
  const { app, open } = withConnections();
  const typed: string[] = [];
  app.heldProviders().controller.followKey((key) => typed.push(key));
  app.heldProviders().controller.askKey(CONNECTIONS.rows![0]!);
  app.heldProviders().controller.editKey("FAKE-PROVIDER-KEY-SENTINEL");
  app.render();
  expect(typed.at(-1)).toBe("FAKE-PROVIDER-KEY-SENTINEL");
  expect(app.heldProviders().view).toMatchObject({
    keyFor: { label: "Work" },
    draftKey: "",
  });
  app.show("about");
  expect(typed.at(-1)).toBe("");
  open();
  expect(app.heldProviders().view.keyFor).toBeUndefined();
});

test("App tells its header that a new sign-in must wait until the time that the account panel names, and stops by itself at that time, or on the window's focus when the timer is late", () => {
  vi.useFakeTimers({ now: Date.parse("2026-11-06T10:00:00.000Z") });
  const win = new EventTarget();
  const doc = new EventTarget();
  vi.stubGlobal("window", win);
  Object.assign(document, {
    addEventListener: doc.addEventListener.bind(doc),
    removeEventListener: doc.removeEventListener.bind(doc),
  });
  let publish: (status: AccountStatus) => void = () => undefined;
  const account = {
    subscribeStatus: (next: (status: AccountStatus) => void) => {
      publish = next;
      return () => undefined;
    },
  } as unknown as AccountBridge;
  const waiting = (lostKeyWaitEnd: string): AccountStatus => ({
    revision: 1,
    account: {
      kind: "signed_in",
      login: "octocat",
      displayName: "The Octocat",
      deviceId: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a9",
      signInExpiresAt: "2026-12-02T10:00:00.000Z",
    },
    deviceKey: "ready",
    replacementPending: true,
    lostKeyWaitEnd,
    apiOrigin: "set",
    device: "auth_failed",
    signIn: { kind: "idle" },
    lastOutcome: null,
  });
  const app = shell(fakeWorkspaces({ outcome: "unknown" }).bridge, account);
  expect(app.signInWaits()).toBe(false);

  publish(waiting("2026-11-06T10:09:30.000Z"));
  app.render();
  expect(app.signInWaits()).toBe(true);
  vi.advanceTimersByTime(569_999);
  app.render();
  expect(app.signInWaits()).toBe(true);
  // No status and no click: the time alone.
  vi.advanceTimersByTime(1);
  app.render();
  expect(app.signInWaits()).toBe(false);

  // The computer slept past the time of the next wait: the timer has not
  // fired yet when the window gets the focus.
  publish(waiting("2026-11-06T10:20:00.000Z"));
  app.render();
  expect(app.signInWaits()).toBe(true);
  vi.setSystemTime(Date.parse("2026-11-06T10:20:00.000Z"));
  app.render();
  expect(app.signInWaits()).toBe(true);
  win.dispatchEvent(new Event("focus"));
  app.render();
  expect(app.signInWaits()).toBe(false);
});

const STOPPED_RUN = "0191d8a0-0000-7000-8000-00000000d101";

/** The shell with a project open and a stop of one of its runs that waits. */
function runStopWaits() {
  const sent: string[] = [];
  const answers: ((result: RunStopResult) => void)[] = [];
  const agents = {
    stopRun: (runId: string) => {
      sent.push(runId);
      return new Promise<RunStopResult>((resolve) => {
        answers.push(resolve);
      });
    },
  };
  const fake = fakeWorkspaces({ outcome: "unknown" });
  const app = shell(fake.bridge);
  fake.publish(workspaceState());
  app.render();
  /** The stops of `projectId`, as the panel gets them while it shows it. */
  const stops = (projectId: string) => {
    const held = app.runStops();
    return runStopControls(agents, projectId, held.stops, held.update);
  };
  const open = (projectId: string) =>
    app.dispatch({ type: "open-project", projectId });
  const stop = () => {
    open(PROJECT);
    stops(PROJECT).onStop(STOPPED_RUN);
    app.render();
  };
  stop();
  return {
    app,
    fake,
    stops,
    open,
    stop,
    showPanel: (panel: "agents" | "repositories") =>
      app.dispatch({ type: "show-panel", panel }),
    /** The runs whose stop was sent. */
    sent,
    answer: async (index: number) => {
      answers[index]?.({ outcome: "ok" });
      await settle();
      app.render();
    },
  };
}

test("App keeps the stops of the runs in each project while another screen or the repositories tab is shown: a stop that waits, which is not sent again, and the sentence of its answer (#590)", async () => {
  for (const place of ["screen", "tab"] as const) {
    for (const answered of [false, true]) {
      const { app, stops, open, showPanel, sent, answer } = runStopWaits();
      if (place === "screen") {
        app.show("about");
      } else {
        showPanel("repositories");
      }
      if (answered) {
        await answer(0);
      }
      if (place === "screen") {
        open(PROJECT);
      } else {
        showPanel("agents");
      }
      expect(stops(PROJECT).view).toMatchObject({
        pending: new Set(answered ? [] : [STOPPED_RUN]),
        sentence: answered
          ? RUN_STOP_MESSAGES.done
          : RUN_STOP_MESSAGES.stopping,
        sentenceRunId: STOPPED_RUN,
      });
      expect(stops(NEW_PROJECT).view).toEqual(idleRunStop(NEW_PROJECT));

      if (!answered) {
        stops(PROJECT).onStop(STOPPED_RUN);
        app.render();
        await answer(0);
        expect(stops(PROJECT).view).toMatchObject({
          pending: new Set(),
          sentence: RUN_STOP_MESSAGES.done,
        });
      }
      expect(sent).toEqual([STOPPED_RUN]);
    }
  }
});

test("App forgets the stops of the runs with a state without a signed-in device, also when the next state comes before App renders again, and an answer that comes later changes no stop", async () => {
  const { app, fake, stops, open, stop, answer } = runStopWaits();
  // One render follows both states, so it shows only the second one.
  fake.publish(
    workspaceState({
      status: "signed_out",
      workspaces: [],
      selectedWorkspaceId: null,
      projects: [],
    }),
  );
  fake.publish(workspaceState());
  app.render();
  open(PROJECT);
  expect(stops(PROJECT).view).toEqual(idleRunStop(PROJECT));

  // Nor does it end a stop that was sent since.
  stop();
  await answer(0);
  expect(stops(PROJECT).view).toMatchObject({
    pending: new Set([STOPPED_RUN]),
    sentence: RUN_STOP_MESSAGES.stopping,
  });
});
