import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import {
  type AccountStatus,
  DEVICE_STATES,
  SIGN_IN_OUTCOME_CODES,
} from "../shared/ipc-contract.ts";
import {
  AccountPanelContent,
  movesFocusToTitle,
  type AccountPanelContentProps,
} from "./AccountPanel.tsx";
import type { ActionButtonRef } from "./JoinRequests.tsx";
import {
  AUTH_FAILED_WAIT_MESSAGE,
  DEVICE_KEY_PROBLEM_MESSAGES,
  LEFT_OVER_KEY_MESSAGE,
  DEVICE_NOTES_MESSAGES,
  DEVICE_NOTES_PENDING_MESSAGE,
  DEVICE_STATE_MESSAGES,
  REPLACEMENT_PENDING_ENDED_MESSAGE,
  SIGN_IN_BLOCKED_BY_NOTES_MESSAGE,
  SIGN_IN_OUTCOME_MESSAGES,
  RENEWAL_ENDS_RUNS_NOTE,
  SIGN_IN_RENEWAL_MESSAGES,
  signInEndFormat,
  signInTimeFormat,
  TWO_FACTOR_NOTE,
} from "./account-view.ts";

/** The panel's clock in the tests, and time formats that do not depend on the machine. */
const NOW = Date.parse("2026-11-06T10:00:00.000Z");
const UTC_TIME = signInTimeFormat({ locale: "en-GB", timeZone: "UTC" });
const UTC_DATE = signInEndFormat({ locale: "en-GB", timeZone: "UTC" });
const DAY_MS = 24 * 60 * 60 * 1000;

const AUTHORIZE_URL =
  "https://api.mymandev.example/auth/github/authorize?code_challenge=abc&state=def";
const WARNING =
  "Open this address in your own browser. Do not share it with anyone.";

const SIGNED_OUT: AccountStatus = {
  revision: 1,
  account: { kind: "signed_out" },
  signIn: { kind: "idle" },
  lastOutcome: null,
  deviceKey: "ready",
  replacementPending: false,
  apiOrigin: "set",
  device: "no_device",
};

const SIGNED_IN: AccountStatus = {
  ...SIGNED_OUT,
  account: {
    kind: "signed_in",
    login: "octocat",
    displayName: "The Octocat",
    deviceId: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3",
    signInExpiresAt: "2026-12-02T10:00:00.000Z",
  },
  device: "signed_in",
};

type Handler = keyof Pick<
  AccountPanelContentProps,
  | "onStartSignIn"
  | "onUseAnotherBrowser"
  | "onCancelSignIn"
  | "onUnlock"
  | "onForget"
  | "onSignOut"
  | "onRemoveDevice"
>;

function props(
  overrides: Partial<AccountPanelContentProps> = {},
  calls: string[] = [],
): AccountPanelContentProps {
  const record =
    (name: Handler) =>
    (...args: unknown[]) => {
      calls.push(args.length === 0 ? name : `${name} ${String(args[0])}`);
    };
  return {
    view: { kind: "known", status: SIGNED_OUT },
    busy: false,
    message: undefined,
    onStartSignIn: record("onStartSignIn"),
    onUseAnotherBrowser: record("onUseAnotherBrowser"),
    anotherBrowser: false,
    anotherBrowserReady: true,
    onCancelSignIn: record("onCancelSignIn"),
    onUnlock: record("onUnlock"),
    onForget: record("onForget"),
    onSignOut: record("onSignOut"),
    onRemoveDevice: record("onRemoveDevice"),
    now: NOW,
    timeFormat: UTC_TIME,
    endFormat: UTC_DATE,
    ...overrides,
  };
}

function render(overrides: Partial<AccountPanelContentProps> = {}): string {
  return renderToString(<AccountPanelContent {...props(overrides)} />);
}

function known(
  status: Partial<AccountStatus>,
): AccountPanelContentProps["view"] {
  return { kind: "known", status: { ...SIGNED_OUT, ...status } };
}

interface HostProps {
  readonly children?: ReactNode;
  readonly onClick?: () => void;
  readonly disabled?: boolean;
  readonly "aria-disabled"?: string;
}

/**
 * The elements below `node`. A component without hooks is called to reach
 * its elements; one with hooks cannot run outside React and stays a leaf.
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

/** Clicks every button and returns its label with the handlers it called. */
function clickEveryButton(
  overrides: Partial<AccountPanelContentProps>,
): [string, string[]][] {
  const calls: string[] = [];
  return elementsOf(AccountPanelContent(props(overrides, calls)))
    .filter((element) => element.type === "button")
    .map((button) => {
      button.props.onClick?.();
      return [textOf(button.props.children), calls.splice(0)];
    });
}

test("without the bridge or before the first status, the panel says so and offers nothing", () => {
  expect(render({ view: { kind: "unavailable" } })).toBe(
    '<section class="account-panel" aria-labelledby="account-title"><h3 id="account-title" tabindex="-1">This device</h3><p>Sign-in is not available.</p></section>',
  );
  expect(render({ view: { kind: "pending" } })).toContain(
    "<p>Checking the sign-in.</p>",
  );
  const loading = render({ view: known({ deviceKey: "loading" }) });
  expect(loading).toContain('<p role="status">Reading the device key.</p>');
  expect(loading).not.toContain("<button");
});

test("signed out, the panel offers to sign in with GitHub, in the default browser or in another one", () => {
  const html = render();

  expect(html).toContain("<p>Not signed in.</p>");
  expect(html).toContain(
    '<div class="account-actions"><button type="button" class="panel-action button-primary">Sign in with GitHub</button><button type="button" class="panel-action">Use another browser</button></div>',
  );
  expect(html).not.toContain('role="alert"');
  expect(clickEveryButton({})).toEqual([
    ["Sign in with GitHub", ["onStartSignIn"]],
    ["Use another browser", ["onUseAnotherBrowser"]],
  ]);
});

test("the sign-in buttons are disabled while the key is not ready and without a server address", () => {
  expect(
    render({ view: known({ deviceKey: "corrupt", device: "unavailable" }) }),
  ).toContain(
    '<button type="button" class="panel-action button-primary" disabled="">Sign in with GitHub</button><button type="button" class="panel-action" disabled="">Use another browser</button>',
  );
  for (const [apiOrigin, code] of [
    ["unset", "api_origin_unset"],
    ["invalid", "api_origin_invalid"],
  ] as const) {
    const html = render({ view: known({ apiOrigin }) });
    expect(html).toContain(
      '<button type="button" class="panel-action button-primary" disabled="" aria-describedby="sign-in-unavailable">Sign in with GitHub</button><button type="button" class="panel-action" disabled="" aria-describedby="sign-in-unavailable">Use another browser</button>',
    );
    expect(html).toContain(
      `<p class="placeholder-note" id="sign-in-unavailable">${SIGN_IN_OUTCOME_MESSAGES[code]}</p>`,
    );
  }
});

test("while an action runs, every action button of the panel stays focusable and does nothing, so that the focus stays on the pressed one through a native dialog, a cancel, and a refusal", () => {
  for (const [view, labels] of [
    [known({}), ["Sign in with GitHub", "Use another browser"]],
    [known({ signIn: { kind: "starting" } }), ["Cancel"]],
    [
      known({
        signIn: { kind: "waiting", pairingCode: "042137", opened: true },
      }),
      ["Use another browser", "Cancel"],
    ],
    [
      { kind: "known", status: SIGNED_IN },
      ["Renew the sign-in", "Sign out", "Remove this device", "This is not me"],
    ],
    [
      { kind: "known", status: { ...SIGNED_IN, device: "removal_pending" } },
      ["Remove this device", "This is not me"],
    ],
  ] as const) {
    for (const busy of [true, false]) {
      const buttons = elementsOf(
        AccountPanelContent(props({ view, busy })),
      ).filter((element) => element.type === "button");
      expect(buttons.map((button) => textOf(button.props.children))).toEqual(
        labels,
      );
      for (const button of buttons) {
        const label = textOf(button.props.children);
        expect(button.props.disabled ?? false, label).toBe(false);
        expect(button.props["aria-disabled"], label).toBe(
          busy ? "true" : undefined,
        );
      }
      expect(clickEveryButton({ view, busy })).toEqual(
        labels.map((label) => [label, busy ? [] : [expect.any(String)]]),
      );
    }
  }
});

test("a sign-in moves the focus to the part's title once, at the first step that takes the pressed button away, and never away from another control", () => {
  const body = { name: "body" } as unknown as Element;
  const other = { name: "a button of the sidebar" } as unknown as Element;
  for (const [active, moves] of [
    [body, true],
    [null, true],
    [other, false],
  ] as const) {
    const button = { isConnected: true };
    const acted: ActionButtonRef = { current: button };
    // The button is still there until the first status of the sign-in.
    expect(movesFocusToTitle(acted, true, active, body)).toBe(false);
    button.isConnected = false;
    expect(movesFocusToTitle(acted, true, active, body)).toBe(moves);
    // The pairing code, the completion, and the end move nothing again.
    for (let step = 0; step < 3; step += 1) {
      expect(movesFocusToTitle(acted, true, body, body)).toBe(false);
    }
  }
});

test("an action that changed nothing moves no focus, also when something else takes its button away later", () => {
  const body = { name: "body" } as unknown as Element;
  const button = { isConnected: true };
  const acted: ActionButtonRef = { current: button };
  // The person chose "Keep", or the action was refused: the button stays.
  expect(movesFocusToTitle(acted, false, body, body)).toBe(false);
  button.isConnected = false;
  expect(movesFocusToTitle(acted, false, body, body)).toBe(false);
  // A failed action whose status took the button away moves it, once.
  const failed: ActionButtonRef = { current: { isConnected: false } };
  expect(movesFocusToTitle(failed, false, body, body)).toBe(true);
  expect(movesFocusToTitle(failed, false, body, body)).toBe(false);
});

test("while the sign-in starts, the panel says so and offers to cancel", () => {
  const view = known({ signIn: { kind: "starting" } });

  expect(render({ view })).toContain(
    '<p role="status">Opening the browser.</p><div class="account-actions"><button type="button" class="panel-action">Cancel</button></div>',
  );
  expect(clickEveryButton({ view })).toEqual([["Cancel", ["onCancelSignIn"]]]);
});

test("while a sign-in in another browser starts, the panel says that it prepares the address, without another browser to choose", () => {
  const view = known({ signIn: { kind: "starting" } });

  expect(render({ view, anotherBrowser: true })).toContain(
    '<p role="status">Preparing the sign-in address.</p><div class="account-actions"><button type="button" class="panel-action">Cancel</button></div>',
  );
  expect(clickEveryButton({ view, anotherBrowser: true })).toEqual([
    ["Cancel", ["onCancelSignIn"]],
  ]);
});

test("once the browser posted to the application, the panel says that the sign-in completes, without a cancel", () => {
  const view = known({ signIn: { kind: "completing" } });
  const html = render({ view });

  expect(html).toContain('<p role="status">Completing the sign-in.</p>');
  expect(html).not.toContain("pairing-code");
  expect(clickEveryButton({ view })).toEqual([]);
});

test("while the browser is open, the pairing code is shown prominently with a cancel", () => {
  const view = known({
    signIn: { kind: "waiting", pairingCode: "042137", opened: true },
  });
  const html = render({ view });

  expect(html).toContain(
    '<p role="status">Continue in your browser, and only if it shows this pairing code:</p><p class="pairing-code">042137</p>',
  );
  expect(html).not.toContain("Sign in with GitHub");
  expect(html).not.toContain("<textarea");
  expect(html).toContain(
    '<div class="account-actions"><button type="button" class="panel-action">Use another browser</button><button type="button" class="panel-action">Cancel</button></div>',
  );
  expect(clickEveryButton({ view })).toEqual([
    ["Use another browser", ["onUseAnotherBrowser"]],
    ["Cancel", ["onCancelSignIn"]],
  ]);
});

test("another browser is offered for a waiting sign-in only once the main process accepts a new start", () => {
  const view = known({
    signIn: { kind: "waiting", pairingCode: "042137", opened: true },
  });

  expect(render({ view, anotherBrowserReady: false })).toContain(
    '<div class="account-actions"><button type="button" class="panel-action" disabled="">Use another browser</button><button type="button" class="panel-action">Cancel</button></div>',
  );
  // Without a waiting sign-in, nothing is cancelled, and it is offered at once.
  expect(render({ anotherBrowserReady: false })).toContain(
    '<div class="account-actions"><button type="button" class="panel-action button-primary">Sign in with GitHub</button><button type="button" class="panel-action">Use another browser</button></div>',
  );
});

test("when the browser did not open, the URL is in a read-only field with the warning and a button that selects it", () => {
  const view = known({
    signIn: {
      kind: "waiting",
      pairingCode: "042137",
      opened: false,
      authorizeUrl: AUTHORIZE_URL,
      warning: WARNING,
      browser: "default",
    },
  });
  const html = render({ view });

  expect(html).toContain('<p class="pairing-code">042137</p>');
  expect(html).toContain(
    '<label class="account-label" for="sign-in-url">Sign-in address</label><textarea id="sign-in-url" class="account-input account-url-text" rows="4" readOnly="" spellCheck="false" aria-describedby="sign-in-url-warning">https://api.mymandev.example/auth/github/authorize?code_challenge=abc&amp;state=def</textarea>',
  );
  expect(html).toContain(
    `<p class="account-warning" id="sign-in-url-warning">${WARNING}</p>`,
  );
  expect(html).toContain(
    '<button type="button" class="panel-action">Select the address</button>',
  );
  expect(html).toContain("Then copy it, for example with Ctrl+C");
  expect(html).toContain("<p>The browser did not open.</p>");
  expect(clickEveryButton({ view })).toEqual([["Cancel", ["onCancelSignIn"]]]);
});

test("in another browser, the URL is shown with the warning for copying, and another browser is not offered again", () => {
  const view = known({
    signIn: {
      kind: "waiting",
      pairingCode: "042137",
      opened: false,
      authorizeUrl: AUTHORIZE_URL,
      warning: WARNING,
      browser: "other",
    },
  });
  // The status words the address, also when the panel is shown again and
  // no longer knows what the person asked for.
  const html = render({ view, anotherBrowser: false });

  expect(html).toContain(
    '<p role="status">Continue in your browser, and only if it shows this pairing code:</p><p class="pairing-code">042137</p>',
  );
  expect(html).toContain(
    '<div class="account-url"><p>Copy this address into the browser that you want to sign in with.</p><label class="account-label" for="sign-in-url">Sign-in address</label>',
  );
  expect(html).toContain(
    'aria-describedby="sign-in-url-warning">https://api.mymandev.example/auth/github/authorize?code_challenge=abc&amp;state=def</textarea>',
  );
  expect(html).toContain(
    `<p class="account-warning" id="sign-in-url-warning">${WARNING}</p>`,
  );
  expect(html).not.toContain("The browser did not open.");
  expect(clickEveryButton({ view })).toEqual([["Cancel", ["onCancelSignIn"]]]);
});

const SIGNED_IN_BUTTONS = [
  ["Renew the sign-in", ["onStartSignIn"]],
  ["Sign out", ["onSignOut"]],
  ["Remove this device", ["onRemoveDevice"]],
  ["This is not me", ["onForget"]],
];

test("signed in, the panel shows the login, the name, and the end of the sign-in with the device's actions and This is not me", () => {
  const html = render({ view: { kind: "known", status: SIGNED_IN } });

  expect(html).toContain(
    '<dl class="account-facts"><dt>GitHub login</dt><dd>octocat</dd><dt>Name</dt><dd>The Octocat</dd><dt>Signed in until</dt><dd><time dateTime="2026-12-02T10:00:00.000Z">2 December 2026 at 10:00</time></dd></dl>',
  );
  expect(html).not.toContain("0192f2a0");
  expect(html).not.toContain("Sign in with GitHub");
  expect(
    clickEveryButton({ view: { kind: "known", status: SIGNED_IN } }),
  ).toEqual(SIGNED_IN_BUTTONS);
});

test("This is not me asks the main process, which confirms in a native dialog, and waits while it is open", () => {
  const view = { kind: "known", status: SIGNED_IN } as const;

  expect(clickEveryButton({ view })).toContainEqual([
    "This is not me",
    ["onForget"],
  ]);
  const busy = render({ view, busy: true });
  expect(busy).toContain(
    '<button type="button" class="panel-action" aria-disabled="true">This is not me</button>',
  );
  // The renderer has no confirmation of its own.
  expect(busy).not.toContain("Remove from this installation");
});

test("after a sign-in, the panel names the login that the device is signed in to, with the way out", () => {
  const html = render({
    view: {
      kind: "known",
      status: { ...SIGNED_IN, lastOutcome: { code: "signed_in" } },
    },
  });

  expect(html).toContain(
    '<p class="account-message" role="status">This device is now signed in to GitHub as<!-- --> <strong>octocat</strong>. If this is not your account, choose &quot;This is not me&quot;.</p>',
  );
  expect(html).toContain(">This is not me</button>");
});

test("once the device is no longer signed in, the panel says what happened to it and not that it signed in", () => {
  const lastOutcome = { code: "signed_in" } as const;
  // As the main process sends them: a removed or revoked device has no
  // account, and the others keep it.
  const statuses: readonly AccountStatus[] = [
    { ...SIGNED_OUT, device: "removed", lastOutcome },
    { ...SIGNED_OUT, device: "revoked", lastOutcome },
    { ...SIGNED_IN, device: "removal_pending", lastOutcome },
    { ...SIGNED_IN, device: "sign_in_required", lastOutcome },
    { ...SIGNED_IN, device: "auth_failed", lastOutcome },
  ];
  for (const status of statuses) {
    const html = render({ view: { kind: "known", status } });

    expect(html, status.device).toContain(
      `>${DEVICE_STATE_MESSAGES[status.device]?.replaceAll("'", "&#x27;")}</p>`,
    );
    expect(html, status.device).not.toContain(
      `>${SIGN_IN_OUTCOME_MESSAGES.signed_in}</p>`,
    );
    expect(html, status.device).not.toContain("now signed in");
  }
});

test("while the device is signed out, the panel names no account and no earlier sign-in, and still offers This is not me (#195)", () => {
  for (const device of ["signed_out", "sign_out_report_pending"] as const) {
    // As the main process sends it: no account details and no outcome.
    const status: Partial<AccountStatus> = {
      account: { kind: "hidden" },
      device,
    };
    const view = known(status);
    const html = render({ view });

    expect(html, device).toContain("<p>Not signed in.</p>");
    expect(html, device).toContain(
      `<p class="account-message" role="status">${DEVICE_STATE_MESSAGES[device]}</p>`,
    );
    for (const text of [
      "account-facts",
      "GitHub login",
      "octocat",
      "The Octocat",
      "now signed in",
    ]) {
      expect(html, device).not.toContain(text);
    }
    expect(clickEveryButton({ view }), device).toEqual([
      ["Sign in with GitHub", ["onStartSignIn"]],
      ["Use another browser", ["onUseAnotherBrowser"]],
      ["This is not me", ["onForget"]],
    ]);
    // A later sign-in that did not finish still shows its outcome.
    expect(
      render({
        view: known({ ...status, lastOutcome: { code: "cancelled" } }),
      }),
      device,
    ).toContain(
      `<p class="account-message" role="status">${SIGN_IN_OUTCOME_MESSAGES.cancelled}</p>`,
    );
  }
});

test("a hidden account says nothing about the sign-in while the device is checked, and a refused sign-in after a sign-out names the login only (#195)", () => {
  const starting = known({ account: { kind: "hidden" }, device: "starting" });
  const html = render({ view: starting });

  expect(html).not.toContain("Not signed in.");
  expect(html).toContain(
    `<p class="account-message" role="status">${DEVICE_STATE_MESSAGES.starting}</p>`,
  );
  expect(clickEveryButton({ view: starting })).toEqual([
    ["This is not me", ["onForget"]],
  ]);

  // A signed-out device whose key waits for its passphrase.
  const locked = render({
    view: known({
      account: { kind: "hidden" },
      deviceKey: "passphrase_required",
      device: "key_not_loaded",
    }),
  });
  expect(locked).toContain("<p>Not signed in.</p>");
  expect(locked).toContain('type="password"');
  expect(locked).toContain(">This is not me</button>");

  // A sign-in with another GitHub account after a sign-out.
  const mismatch = render({
    view: known({
      account: { kind: "hidden" },
      device: "account_mismatch",
      lastOutcome: { code: "device_account_mismatch", deviceLogin: "octocat" },
    }),
  });
  expect(mismatch).toContain("<p>Not signed in.</p>");
  expect(mismatch).toContain(
    "This installation belongs to the GitHub account octocat. Sign in with that account.",
  );
  expect(mismatch).not.toContain("account-facts");
  expect(mismatch).not.toContain("The Octocat");
});

test("every outcome has a fixed message, announced as an alert unless it is a success or a cancel", () => {
  for (const code of SIGN_IN_OUTCOME_CODES) {
    if (code === "signed_in") {
      continue;
    }
    const html = render({ view: known({ lastOutcome: { code } }) });
    const role = code === "cancelled" ? "status" : "alert";
    const className =
      code === "cancelled" ? "account-message" : "panel-message";
    expect(html, code).toContain(
      `<p class="${className}" role="${role}">${SIGN_IN_OUTCOME_MESSAGES[code].replaceAll("'", "&#x27;")}</p>`,
    );
  }
  expect(
    render({
      view: known({
        lastOutcome: { code: "device_account_mismatch", deviceLogin: "hubot" },
      }),
    }),
  ).toContain(
    "This installation belongs to the GitHub account hubot. Sign in with that account.",
  );
});

test("an outcome is hidden while a new sign-in runs", () => {
  const html = render({
    view: known({
      lastOutcome: { code: "no_answer" },
      signIn: { kind: "starting" },
    }),
  });

  expect(html).not.toContain(SIGN_IN_OUTCOME_MESSAGES.no_answer);
});

test("a key that needs its passphrase shows a labelled password field and an unlock button", () => {
  const html = render({ view: known({ deviceKey: "passphrase_required" }) });

  expect(html).toContain(
    '<form class="account-form" aria-labelledby="unlock-title"><p id="unlock-title">The device key is protected by a passphrase. Enter it to use this device.</p><label class="account-label" for="account-passphrase">Passphrase</label><input id="account-passphrase" class="account-input" type="password" autoComplete="off" spellCheck="false" value=""/><div class="account-actions"><button type="submit" class="panel-action" disabled="">Unlock</button></div></form>',
  );
  expect(html).toContain(
    '<button type="button" class="panel-action button-primary" disabled="">Sign in with GitHub</button>',
  );
  // A signed-in account can still be removed, also without its passphrase.
  const status: AccountStatus = {
    ...SIGNED_IN,
    deviceKey: "passphrase_required",
    device: "key_not_loaded",
  };
  const signedIn = render({ view: { kind: "known", status } });
  expect(signedIn).toContain('type="password"');
  expect(signedIn).toContain(">This is not me</button>");
  // A key that is not loaded cannot sign out or remove the device.
  expect(signedIn).not.toContain(">Sign out</button>");
  expect(signedIn).not.toContain(">Remove this device</button>");
});

// The panel's source as text, for a part that needs a DOM to run.
const SOURCES = import.meta.glob<string>(["./AccountPanel.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
});

/** `source` without its comments, with every run of white space as one space and no space or comma inside a call's brackets. */
function wiringOf(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\s+/g, " ")
    .replace(/\( /g, "(")
    .replace(/,? \)/g, ")");
}

test("while the key is unlocked, the passphrase field is read-only and keeps the focus, and Unlock, which an empty field disables, gives it the focus, so that the next passphrase can be typed at once", () => {
  const html = render({
    view: known({ deviceKey: "passphrase_required" }),
    busy: true,
  });
  expect(html).toContain(
    '<input id="account-passphrase" class="account-input" type="password" autoComplete="off" spellCheck="false" readOnly="" value=""/>',
  );
  expect(html).toContain(
    '<button type="submit" class="panel-action" disabled="" aria-disabled="true">Unlock</button>',
  );
  const code = wiringOf(SOURCES["./AccountPanel.tsx"] ?? "");
  expect(code).toContain('if (passphrase === "" || busy) { return; }');
  expect(code).toContain(
    'onUnlock(passphrase); setPassphrase(""); field.current?.focus();',
  );
  expect(code).toContain('<input ref={field} id="account-passphrase"');
});

test("the panel remembers the control with the focus when an action starts, and looks after each status and each answer whether the title takes the focus", () => {
  // The hook needs a DOM to run.
  const code = wiringOf(SOURCES["./AccountPanel.tsx"] ?? "");
  expect(code).toContain(
    "useEffect(() => rememberRunningButton(acted, busy, pressed.current), [busy]);",
  );
  expect(code).toContain(
    "useEffect(() => { if (movesFocusToTitle(acted, mayLeave, document.activeElement, document.body)) { document.getElementById(ACCOUNT_TITLE_ID)?.focus(); } }, [view, mayLeave]);",
  );
  expect(code).toContain(
    "pressed.current = document.activeElement; setMayLeave(true); setBusy(true);",
  );
  expect(code).toContain(
    "(result) => { setMessage(messageFor(result)); setMayLeave(tookEffect(result)); }, () => { setMessage(failure); setMayLeave(false); }",
  );
});

const waiting: AccountStatus["signIn"] = {
  kind: "waiting",
  pairingCode: "042137",
  opened: true,
};

test('"Cancel" stays the same button from the start of a sign-in to its wait, so that it keeps the focus', () => {
  const cancelKey = (signIn: AccountStatus["signIn"]) =>
    elementsOf(AccountPanelContent(props({ view: known({ signIn }) }))).find(
      ({ props: { children } }) =>
        Array.isArray(children) &&
        children.some(
          (child: ReactNode) =>
            isValidElement<HostProps>(child) &&
            child.props.children === "Cancel",
        ),
    )?.key;
  expect(cancelKey({ kind: "starting" })).toBe("cancel");
  expect(cancelKey(waiting)).toBe("cancel");
  expect(cancelKey({ kind: "completing" })).toBeUndefined();
});

test("while a sign-in is open, the panel notes the control with the focus and forgets it when the person leaves it, but not when a step takes it away or the window loses the focus", () => {
  interface Control {
    readonly name: string;
    readonly isConnected: boolean;
    readonly ownerDocument: { readonly hasFocus: () => boolean };
  }
  interface Handlers {
    readonly onFocus?: (event: { readonly target: Control }) => void;
    readonly onBlur?: (event: { readonly target: Control }) => void;
  }
  const control = (isConnected: boolean, windowHasFocus: boolean): Control => ({
    name: "Cancel",
    isConnected,
    ownerDocument: { hasFocus: () => windowHasFocus },
  });
  const noted: unknown[] = [];
  const handlersIn = (signIn: AccountStatus["signIn"]) =>
    elementsOf(
      AccountPanelContent(
        props({
          view: known({ signIn }),
          onSignInFocus: (element) =>
            noted.push((element as unknown as Control | undefined)?.name),
        }),
      ),
    )[0]?.props as Handlers;

  const steps: AccountStatus["signIn"][] = [{ kind: "starting" }, waiting];
  for (const signIn of steps) {
    const { onFocus, onBlur } = handlersIn(signIn);
    onFocus?.({ target: control(true, true) });
    expect(noted.splice(0)).toEqual(["Cancel"]);
    onBlur?.({ target: control(false, true) });
    onBlur?.({ target: control(true, false) });
    expect(noted).toEqual([]);
    onBlur?.({ target: control(true, true) });
    expect(noted.splice(0)).toEqual([undefined]);
  }
  expect(handlersIn({ kind: "idle" })).toMatchObject({
    onFocus: undefined,
    onBlur: undefined,
  });
});

test("the title takes the focus, without scrolling, once a step of the sign-in took the noted control away", () => {
  // The hook needs a DOM to run.
  const code = wiringOf(SOURCES["./AccountPanel.tsx"] ?? "");
  expect(code).toContain(
    "const onSignInFocus = useCallback((control: Element | undefined) => { inSignIn.current = control ?? null; }, []);",
  );
  expect(code).toContain(
    "useEffect(() => { if (decideFocusAfterLeave(inSignIn, false, false, document.activeElement, document.body)) { document.getElementById(ACCOUNT_TITLE_ID)?.focus({ preventScroll: true }); } }, [view]);",
  );
  expect(code).toContain("onCancelSignIn, onSignInFocus, onUnlock,");
});

test("a key that cannot be used shows why", () => {
  for (const [deviceKey, text] of Object.entries(DEVICE_KEY_PROBLEM_MESSAGES)) {
    expect(
      render({
        view: known({
          deviceKey: deviceKey as AccountStatus["deviceKey"],
          device: "key_not_loaded",
        }),
      }),
    ).toContain(`<p class="panel-message" role="alert">${text}</p>`);
  }
});

test("a key that is left over without a device record offers the sign-in and does not ask for a restart", () => {
  for (const [deviceKey, text] of [
    ["corrupt", DEVICE_KEY_PROBLEM_MESSAGES.corrupt],
    ["unreadable", LEFT_OVER_KEY_MESSAGE],
  ] as const) {
    const view = known({ deviceKey, device: "no_device" });
    const html = render({ view });
    expect(html).toContain(`<p class="panel-message" role="alert">${text}</p>`);
    expect(html).not.toContain("Restart the application");
    expect(clickEveryButton({ view })).toEqual([
      ["Sign in with GitHub", ["onStartSignIn"]],
      ["Use another browser", ["onUseAnotherBrowser"]],
    ]);
  }
});

test("a refused action and a pending key replacement are shown", () => {
  const html = render({
    message: "The passphrase does not open the device key.",
    view: known({ replacementPending: true }),
  });

  expect(html).toContain(
    '<p class="panel-message" role="alert">The passphrase does not open the device key.</p>',
  );
  expect(html).toContain(
    '<p class="placeholder-note">The device key of the last sign-in is not confirmed yet.</p>',
  );
});

test("a start refused during the grace period of an uncertain sign-in shows when a new sign-in can start, until then (#199)", () => {
  const refusal = `<p class="panel-message" role="alert">${SIGN_IN_OUTCOME_MESSAGES.replacement_pending}</p>`;
  const note =
    '<p class="account-message" role="status">A new sign-in can start after 10:10.</p>';
  const graced = known({
    ...SIGNED_IN,
    replacementPending: true,
    lastOutcome: {
      code: "replacement_pending",
      retryAfter: "2026-11-06T10:09:30.000Z",
    },
  });

  // Next to the refusal, in the local time of the format.
  const html = render({ view: graced });
  expect(html).toContain(refusal + note);
  expect(
    render({
      view: graced,
      timeFormat: signInTimeFormat({ locale: "en-GB", timeZone: "Asia/Tokyo" }),
    }),
  ).toContain("A new sign-in can start after 19:10.");
  expect(render({ view: graced, now: NOW + 9 * 60_000 + 29_999 })).toContain(
    note,
  );

  // The note goes away when the period ends, and the refusal then says that
  // a new sign-in can start (#303).
  const endedRefusal = `<p class="account-message" role="status">${REPLACEMENT_PENDING_ENDED_MESSAGE}</p>`;
  for (const now of [Date.parse("2026-11-06T10:09:30.000Z"), NOW + 3_600_000]) {
    const ended = render({ view: graced, now });
    expect(ended).toContain(endedRefusal);
    expect(ended).not.toContain(refusal);
    expect(ended).not.toContain("A new sign-in can start after");
  }

  // No note without the time, or while a sign-in runs.
  const plain = render({
    view: known({
      ...SIGNED_IN,
      replacementPending: true,
      lastOutcome: { code: "replacement_pending" },
    }),
  });
  expect(plain).toContain(refusal);
  expect(plain).not.toContain("A new sign-in can start");
  // Nor once the replacement is no longer pending, for example when it was
  // resolved before that time; the refusal no longer holds then and is not
  // shown either (#303).
  const resolved = render({
    view: known({
      ...SIGNED_IN,
      replacementPending: false,
      lastOutcome: {
        code: "replacement_pending",
        retryAfter: "2026-11-06T10:09:30.000Z",
      },
    }),
  });
  expect(resolved).not.toContain(refusal);
  expect(resolved).not.toContain(endedRefusal);
  expect(resolved).not.toContain("A new sign-in can start");
  expect(
    render({
      view: known({
        ...SIGNED_IN,
        replacementPending: true,
        signIn: { kind: "starting" },
        lastOutcome: {
          code: "replacement_pending",
          retryAfter: "2026-11-06T10:09:30.000Z",
        },
      }),
    }),
  ).not.toContain("A new sign-in can start");
});

test("during the wait after a first refusal of both keys, the panel says when a new sign-in can start and asks for none before then, also after a refused start, and asks for it once that time has come (#303)", () => {
  const html = (text: string) =>
    text.replaceAll("'", "&#x27;").replaceAll('"', "&quot;");
  const waitSentence = `<p class="panel-message" role="alert">${html(AUTH_FAILED_WAIT_MESSAGE)}</p>`;
  const signInSentence = `<p class="panel-message" role="alert">${html(DEVICE_STATE_MESSAGES.auth_failed ?? "")}</p>`;
  const note =
    '<p class="account-message" role="status">A new sign-in can start after 10:10.</p>';
  const refusal = `<p class="panel-message" role="alert">${SIGN_IN_OUTCOME_MESSAGES.replacement_pending}</p>`;
  const endedRefusal = `<p class="account-message" role="status">${REPLACEMENT_PENDING_ENDED_MESSAGE}</p>`;
  const pendingNote =
    '<p class="placeholder-note">The device key of the last sign-in is not confirmed yet.</p>';
  const end = "2026-11-06T10:09:30.000Z";
  const waiting = known({
    ...SIGNED_IN,
    device: "auth_failed",
    replacementPending: true,
    lostKeyWaitEnd: end,
  });

  // Before any start: what happened, when a new sign-in can start, and no
  // sentence that asks for one now. The buttons stay; a start before the
  // time is refused with the same time.
  const before = render({ view: waiting });
  expect(before).toContain(waitSentence);
  expect(before).toContain(note);
  expect(before).toContain(pendingNote);
  expect(before).not.toContain(signInSentence);
  expect(before).not.toContain("cannot start");
  expect(before).not.toContain("Sign in with GitHub again");
  expect(before).toContain("Sign in with GitHub</button>");
  expect(before).toContain("This is not me</button>");
  expect(before.indexOf(waitSentence)).toBeLessThan(before.indexOf(note));
  expect(render({ view: waiting, now: NOW + 9 * 60_000 + 29_999 })).toContain(
    note,
  );

  // A start during the wait: the refusal and the note agree.
  const refused = known({
    ...SIGNED_IN,
    device: "auth_failed",
    replacementPending: true,
    lostKeyWaitEnd: end,
    lastOutcome: { code: "replacement_pending", retryAfter: end },
  });
  const afterStart = render({ view: refused });
  expect(afterStart).toContain(waitSentence);
  expect(afterStart).toContain(refusal + note);
  expect(afterStart).not.toContain(signInSentence);
  expect(afterStart.match(/A new sign-in can start after/gu)).toHaveLength(1);

  // Once the time has come, the panel asks for the sign-in, which now
  // tries the keys once more, and nothing says that it cannot start.
  for (const now of [Date.parse(end), NOW + 3_600_000]) {
    for (const view of [waiting, refused]) {
      const ended = render({ view, now });
      expect(ended).toContain(signInSentence);
      expect(ended).not.toContain(waitSentence);
      expect(ended).not.toContain("A new sign-in can start after");
      expect(ended).not.toContain("cannot start");
    }
    expect(render({ view: refused, now })).toContain(endedRefusal);
  }

  // After a restart during the wait, the device can be signed in until its
  // first round: the panel offers no sign-in, so it names no time.
  const restarted = render({
    view: known({
      ...SIGNED_IN,
      device: "signed_in",
      replacementPending: true,
      lostKeyWaitEnd: end,
    }),
  });
  expect(restarted).toContain(pendingNote);
  expect(restarted).not.toContain("A new sign-in can start");
  expect(restarted).not.toContain(waitSentence);
  expect(restarted).not.toContain("Sign in with GitHub</button>");

  // Once a key authenticated and the device is signed in again, the
  // refusal no longer holds and is not shown, before the time and after.
  for (const now of [NOW, NOW + 3_600_000]) {
    const resolved = render({
      view: known({
        ...SIGNED_IN,
        device: "signed_in",
        replacementPending: false,
        lastOutcome: { code: "replacement_pending", retryAfter: end },
      }),
      now,
    });
    expect(resolved).not.toContain(refusal);
    expect(resolved).not.toContain(endedRefusal);
    expect(resolved).not.toContain("A new sign-in can start");
  }

  // While a sign-in runs, none of it shows.
  const running = render({
    view: known({
      ...SIGNED_IN,
      device: "auth_failed",
      replacementPending: true,
      lostKeyWaitEnd: end,
      signIn: { kind: "starting" },
    }),
  });
  expect(running).not.toContain(waitSentence);
  expect(running).not.toContain("A new sign-in can start");
});

test("a sign-in that a limit of the server ended shows what is left of the wait by the panel's clock, and the sentence without a wait once it has ended (#269)", () => {
  const alert = (text: string) =>
    `<p class="panel-message" role="alert">${text.replaceAll("'", "&#x27;")}</p>`;
  const retryAfter = "2026-11-06T10:10:00.000Z";

  // The daily limit of new devices: a certain refusal.
  const daily = known({
    lastOutcome: { code: "device_daily_limit", retryAfter },
  });
  const dailyPlain =
    "This account has added as many new devices as it may in one day.";
  expect(render({ view: daily })).toContain(
    alert(`${dailyPlain} Try again in about 10 minutes.`),
  );
  expect(render({ view: daily, now: NOW + 7 * 60_000 + 1 })).toContain(
    alert(`${dailyPlain} Try again in about 3 minutes.`),
  );
  for (const now of [NOW + 10 * 60_000, NOW + 3_600_000]) {
    expect(render({ view: daily, now })).toContain(alert(dailyPlain));
  }
  expect(
    render({ view: known({ lastOutcome: { code: "device_daily_limit" } }) }),
  ).toContain(alert(dailyPlain));
  expect(
    render({
      view: known({
        lastOutcome: {
          code: "device_daily_limit",
          retryAfter: "2026-11-07T09:53:20.000Z",
        },
      }),
    }),
  ).toContain(alert(`${dailyPlain} Try again in about 24 hours.`));

  // The route's limit: an uncertain refusal, which names no device limit.
  const route = known({
    lastOutcome: { code: "uncertain_refusal", retryAfter },
  });
  const limitedText = (wait: string) =>
    `The server is limiting sign-ins for now: too many sign-ins came from this network. Its answer does not show whether the sign-in was completed. Try again in about ${wait}; starting it again then is safe.`;
  expect(render({ view: route })).toContain(alert(limitedText("10 minutes")));
  expect(render({ view: route, now: NOW + 9 * 60_000 + 30_000 })).toContain(
    alert(limitedText("1 minute")),
  );
  for (const now of [NOW + 10 * 60_000, NOW + 3_600_000]) {
    const ended = render({ view: route, now });
    expect(ended).toContain(alert(SIGN_IN_OUTCOME_MESSAGES.uncertain_refusal));
    expect(ended).not.toContain("Try again in about");
  }

  // Neither shows the note of a pending replacement, or anything while a
  // sign-in runs.
  expect(render({ view: daily })).not.toContain("A new sign-in can start");
  expect(render({ view: route })).not.toContain("A new sign-in can start");
  expect(
    render({
      view: known({
        signIn: { kind: "starting" },
        lastOutcome: { code: "device_daily_limit", retryAfter },
      }),
    }),
  ).not.toContain("Try again in about");
});

test("logins, names, URLs, and warnings are rendered as text, not as markup, and no style attribute is used", () => {
  const html = render({
    view: {
      kind: "known",
      status: {
        ...SIGNED_IN,
        account: {
          kind: "signed_in",
          login: "octocat",
          displayName: "<b>name</b>",
          deviceId: "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3",
          signInExpiresAt: "2026-12-02T10:00:00.000Z",
        },
        signIn: {
          kind: "waiting",
          pairingCode: "042137",
          opened: false,
          authorizeUrl: 'https://x.example/"><script>x</script>',
          warning: "<img src=x>",
          browser: "default",
        },
      },
    },
  });

  expect(html).not.toMatch(/<(?:b|img|script)[\s>]/);
  expect(html).toContain("&lt;b&gt;name&lt;/b&gt;");
  expect(html).not.toMatch(/\sstyle=/);
});

test("every state of the device has its message, announced at once when the device cannot be used", () => {
  for (const device of DEVICE_STATES) {
    const html = render({
      view: { kind: "known", status: { ...SIGNED_IN, device } },
    });
    const text = DEVICE_STATE_MESSAGES[device];
    if (text === undefined) {
      expect(["no_device", "signed_in", "key_not_loaded"]).toContain(device);
      continue;
    }
    const alert = [
      "auth_failed",
      "account_mismatch",
      "key_lost",
      "unavailable",
      "revoked",
    ].includes(device);
    expect(html, device).toContain(
      `<p class="${alert ? "panel-message" : "account-message"}" role="${alert ? "alert" : "status"}">${text.replaceAll("'", "&#x27;")}</p>`,
    );
  }
  // While a sign-in runs, the panel shows the sign-in instead.
  expect(
    render({
      view: known({ device: "auth_failed", signIn: { kind: "starting" } }),
    }),
  ).not.toContain(DEVICE_STATE_MESSAGES.auth_failed?.replaceAll("'", "&#x27;"));
});

test("each state of the device offers its actions", () => {
  const labels = (status: AccountStatus) =>
    clickEveryButton({ view: { kind: "known", status } }).map(
      ([label]) => label,
    );

  // The account's devices are listed beside the panel, without a button.
  expect(labels(SIGNED_IN)).toEqual([
    "Renew the sign-in",
    "Sign out",
    "Remove this device",
    "This is not me",
  ]);
  for (const device of [
    "signed_out",
    "sign_out_report_pending",
    "sign_in_required",
    "auth_failed",
    "account_mismatch",
    "key_lost",
  ] as const) {
    expect(labels({ ...SIGNED_IN, device }), device).toEqual([
      "Sign in with GitHub",
      "Use another browser",
      "This is not me",
    ]);
  }
  expect(labels({ ...SIGNED_IN, device: "removal_pending" })).toEqual([
    "Remove this device",
    "This is not me",
  ]);
  for (const device of ["removed", "revoked", "no_device"] as const) {
    expect(labels({ ...SIGNED_OUT, device }), device).toEqual([
      "Sign in with GitHub",
      "Use another browser",
    ]);
  }
  for (const device of ["starting", "unavailable"] as const) {
    expect(labels({ ...SIGNED_IN, device }), device).toEqual([
      "This is not me",
    ]);
  }
  const busy = render({
    view: { kind: "known", status: SIGNED_IN },
    busy: true,
  });
  expect(busy).not.toContain("Show devices");
  expect(busy).not.toContain("devices-title");
});

test("while the device's notes cannot be read, the panel names them and offers the sign-in that ends them", () => {
  const unread = {
    ...SIGNED_IN,
    device: "unavailable",
    deviceNotes: "unreadable",
  } as const satisfies AccountStatus;
  const shown = (status: AccountStatus) => {
    const view = { kind: "known", status } as const;
    return {
      html: render({ view }),
      buttons: clickEveryButton({ view }).map(([label]) => label),
    };
  };
  const alert = (text: string) =>
    `<p class="panel-message" role="alert">${text.replaceAll("'", "&#x27;")}</p>`;

  const offered = shown(unread);
  expect(offered.html).toContain(alert(DEVICE_NOTES_MESSAGES.unreadable));
  expect(offered.html).not.toContain(DEVICE_STATE_MESSAGES.unavailable);
  expect(offered.buttons).toEqual([
    "Sign in with GitHub",
    "Use another browser",
    "This is not me",
  ]);

  // A pending replacement refuses a sign-in, so no sentence asks for one.
  const pending = shown({ ...unread, replacementPending: true });
  expect(pending.html).toContain(alert(DEVICE_NOTES_PENDING_MESSAGE));
  expect(pending.html).not.toContain("Sign in with GitHub");
  expect(pending.buttons).toEqual(["This is not me"]);

  // Also when the offered sign-in itself ended without an answer.
  const unanswered = shown({
    ...unread,
    replacementPending: true,
    lastOutcome: { code: "no_answer" },
  });
  expect(unanswered.html).toContain(alert(DEVICE_NOTES_PENDING_MESSAGE));
  expect(unanswered.html).toContain(alert(SIGN_IN_BLOCKED_BY_NOTES_MESSAGE));
  expect(unanswered.html).not.toContain("start the sign-in again");
  expect(unanswered.buttons).toEqual(["This is not me"]);

  // After a record that could not be saved, a new sign-in can start: it
  // writes that record first.
  const notSaved = shown({
    ...unread,
    replacementPending: true,
    lastOutcome: { code: "record_not_saved" },
  });
  expect(notSaved.html).toContain(alert(DEVICE_NOTES_MESSAGES.unreadable));
  expect(notSaved.html).toContain(
    alert(SIGN_IN_OUTCOME_MESSAGES.record_not_saved),
  );
  expect(notSaved.buttons).toEqual([
    "Sign in with GitHub",
    "Use another browser",
    "This is not me",
  ]);

  // The API took the sign-in, but the earlier notes still lie there: the
  // person learns that the device waits, and that a removal can come back.
  const waiting = shown({
    ...unread,
    deviceNotes: "not_replaced",
    lastOutcome: { code: "signed_in" },
  });
  expect(waiting.html).toContain(alert(DEVICE_NOTES_MESSAGES.not_replaced));
  expect(waiting.html).not.toContain("now signed in to GitHub");
  expect(waiting.buttons).toEqual(["This is not me"]);
});

type SignedInAccount = Extract<AccountStatus["account"], { kind: "signed_in" }>;

/** The signed-in status whose sign-in ends at `endsAt`. */
function endingAt(endsAt: number, base: AccountStatus = SIGNED_IN) {
  return {
    ...base,
    account: {
      ...(base.account as SignedInAccount),
      signInExpiresAt: new Date(endsAt).toISOString(),
    },
  } satisfies AccountStatus;
}

test("before day 25 of the sign-in, the end shows and the renewal is offered without a prompt (D4)", () => {
  for (const left of [29 * DAY_MS, 7 * DAY_MS, 6 * DAY_MS + 1]) {
    const view = { kind: "known", status: endingAt(NOW + left) } as const;
    const html = render({ view });

    expect(html, String(left)).toContain("<dt>Signed in until</dt>");
    expect(html, String(left)).toContain(
      '<div class="account-actions"><button type="button" class="panel-action" aria-describedby="renewal-ends-runs">Renew the sign-in</button><button type="button" class="panel-action">Sign out</button>',
    );
    expect(html, String(left)).toContain(
      `</div><p class="placeholder-note" id="renewal-ends-runs">${RENEWAL_ENDS_RUNS_NOTE}</p>`,
    );
    expect(html, String(left)).not.toContain("sign-in-renewal");
    expect(html, String(left)).not.toContain("Renew it");
    expect(clickEveryButton({ view })[0]).toEqual([
      "Renew the sign-in",
      ["onStartSignIn"],
    ]);
  }
});

test("from day 25, 6 days before the end, a fixed sentence asks to renew the sign-in and describes its button; after the end it says that the sign-in ended (D4)", () => {
  for (const [left, sentence] of [
    [6 * DAY_MS, SIGN_IN_RENEWAL_MESSAGES.due],
    [5 * DAY_MS, SIGN_IN_RENEWAL_MESSAGES.due],
    [DAY_MS, SIGN_IN_RENEWAL_MESSAGES.due],
    [1, SIGN_IN_RENEWAL_MESSAGES.due],
    [0, SIGN_IN_RENEWAL_MESSAGES.ended],
    [-DAY_MS, SIGN_IN_RENEWAL_MESSAGES.ended],
  ] as const) {
    const view = { kind: "known", status: endingAt(NOW + left) } as const;

    expect(render({ view }), String(left)).toContain(
      `<p class="account-warning" id="sign-in-renewal">${sentence}</p><div class="account-actions"><button type="button" class="panel-action" aria-describedby="sign-in-renewal renewal-ends-runs">Renew the sign-in</button>`,
    );
    expect(clickEveryButton({ view })[0]).toEqual([
      "Renew the sign-in",
      ["onStartSignIn"],
    ]);
    expect(render({ view, busy: true })).toContain(
      '<button type="button" class="panel-action" aria-disabled="true" aria-describedby="sign-in-renewal renewal-ends-runs">Renew the sign-in</button>',
    );
  }
  // The date and the time in the person's locale and time zone: an end at
  // 23:30 UTC is the next day in Istanbul.
  expect(
    render({
      view: {
        kind: "known",
        status: endingAt(Date.parse("2026-12-09T23:30:00.000Z")),
      },
      endFormat: signInEndFormat({
        locale: "en-GB",
        timeZone: "Europe/Istanbul",
      }),
    }),
  ).toContain(
    '<dt>Signed in until</dt><dd><time dateTime="2026-12-09T23:30:00.000Z">10 December 2026 at 02:30</time></dd>',
  );
});

test("the end of the sign-in and its renewal show only while the device is signed in; once the server asks for a sign-in, the panel offers Sign in with GitHub instead (D4)", () => {
  const due = endingAt(NOW + 2 * DAY_MS);
  for (const device of [
    "starting",
    "signed_out",
    "sign_out_report_pending",
    "sign_in_required",
    "auth_failed",
    "account_mismatch",
    "key_lost",
    "key_not_loaded",
    "unavailable",
    "removal_pending",
  ] as const) {
    const html = render({
      view: { kind: "known", status: { ...due, device } },
    });
    expect(html, device).not.toContain("Signed in until");
    expect(html, device).not.toContain("Renew");
    expect(html, device).not.toContain("sign-in-renewal");
  }
  // After the end, the server refuses the device with sign_in_required: the
  // panel says so and offers a GitHub sign-in.
  const required = render({
    view: {
      kind: "known",
      status: { ...endingAt(NOW - DAY_MS), device: "sign_in_required" },
    },
  });
  expect(required).toContain(DEVICE_STATE_MESSAGES.sign_in_required);
  expect(required).toContain(">Sign in with GitHub</button>");
  // While a sign-in runs, a renewal too, the panel shows its progress and
  // no prompt; without a usable key or server address no renewal is
  // offered.
  for (const status of [
    { ...due, signIn: { kind: "starting" } },
    { ...due, signIn: { kind: "completing" } },
    {
      ...due,
      signIn: { kind: "waiting", pairingCode: "042137", opened: true },
    },
    { ...due, deviceKey: "corrupt" },
    { ...due, apiOrigin: "unset" },
    { ...due, apiOrigin: "invalid" },
  ] satisfies AccountStatus[]) {
    const html = render({ view: { kind: "known", status } });
    expect(html, JSON.stringify(status)).not.toContain("Renew");
    expect(html, JSON.stringify(status)).not.toContain("sign-in-renewal");
  }
  // A hidden account names no end (#195).
  expect(
    render({
      view: {
        kind: "known",
        status: { ...due, account: { kind: "hidden" }, device: "signed_out" },
      },
    }),
  ).not.toContain("Signed in until");
});

test("after a renewal that the API refused for another GitHub account, the device stays signed in, and the panel asks to sign in with the installation's account, never to remove the device (D4)", () => {
  const view = {
    kind: "known",
    status: {
      ...endingAt(NOW + 2 * DAY_MS),
      lastOutcome: { code: "device_account_mismatch", deviceLogin: "octocat" },
    },
  } as const;
  const html = render({ view });

  expect(html).toContain(
    '<p class="panel-message" role="alert">This installation belongs to the GitHub account octocat. Sign in with that account.</p>',
  );
  expect(html).not.toContain(DEVICE_STATE_MESSAGES.account_mismatch);
  expect(html).not.toMatch(/remove this device so that/i);
  expect(html).toContain("<dt>Signed in until</dt>");
  expect(clickEveryButton({ view }).map(([label]) => label)).toEqual([
    "Renew the sign-in",
    "Sign out",
    "Remove this device",
    "This is not me",
  ]);
});

test("the note on two-factor authentication shows as plain text after the panel's actions while the panel offers a sign-in or the device is signed in, and not while a sign-in runs (D6)", () => {
  const note = `<p class="placeholder-note">${TWO_FACTOR_NOTE}</p>`;
  const signedOut = render();
  const signedIn = render({ view: known(SIGNED_IN) });
  expect(signedOut).toContain(note);
  expect(signedIn).toContain(note);
  // It is the panel's last paragraph, after the actions, and it holds no
  // link and no style.
  for (const html of [signedOut, signedIn]) {
    expect(html.endsWith(`${note}</section>`)).toBe(true);
    expect(html.indexOf("account-actions")).toBeLessThan(html.indexOf(note));
    expect(html).not.toMatch(/<a[\s>]|\shref=|\sstyle=/);
  }
  // A renewal from day 25 and every device state that offers a sign-in keep it.
  expect(render({ view: known(endingAt(NOW + DAY_MS)) })).toContain(note);
  for (const device of [
    "signed_out",
    "sign_out_report_pending",
    "sign_in_required",
    "auth_failed",
    "account_mismatch",
    "key_lost",
    "removed",
    "revoked",
  ] as const) {
    expect(render({ view: known({ ...SIGNED_IN, device }) }), device).toContain(
      note,
    );
  }
  // Without a known status, while the device or its key is checked, while the
  // key waits for its passphrase, and while a removal waits, it does not show.
  for (const overrides of [
    { view: { kind: "unavailable" } },
    { view: { kind: "pending" } },
    { view: known({ deviceKey: "loading" }) },
    { view: known({ ...SIGNED_IN, device: "starting" }) },
    { view: known({ ...SIGNED_IN, device: "unavailable" }) },
    { view: known({ ...SIGNED_IN, device: "removal_pending" }) },
    {
      view: known({
        ...SIGNED_IN,
        deviceKey: "passphrase_required",
        device: "key_not_loaded",
      }),
    },
  ] as const) {
    expect(render(overrides), JSON.stringify(overrides.view)).not.toContain(
      TWO_FACTOR_NOTE,
    );
  }
  // Nor next to the progress or the pairing code of a running sign-in.
  for (const signIn of [
    { kind: "starting" },
    { kind: "waiting", pairingCode: "042137", opened: true },
    {
      kind: "waiting",
      pairingCode: "042137",
      opened: false,
      authorizeUrl: AUTHORIZE_URL,
      warning: WARNING,
      browser: "other",
    },
    { kind: "completing" },
  ] as const) {
    expect(render({ view: known({ signIn }) }), signIn.kind).not.toContain(
      TWO_FACTOR_NOTE,
    );
    expect(
      render({ view: known({ ...SIGNED_IN, signIn }) }),
      signIn.kind,
    ).not.toContain(TWO_FACTOR_NOTE);
  }
});
