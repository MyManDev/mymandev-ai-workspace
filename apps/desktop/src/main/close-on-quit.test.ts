import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import {
  CLOSE_FAILED_MESSAGE,
  closeOnQuit,
  type Closable,
  type ClosingHost,
} from "./close-on-quit.ts";
import { createLocalRuntime } from "./runtime.ts";
import { createShellRunner } from "./shell-process.ts";
import {
  stopRuntimeOnQuit,
  type Defer,
  type QuitHost,
} from "./runtime-lifecycle.ts";

/** An application whose `will-quit` listeners the test calls. */
function fakeHost() {
  const listeners: (() => void)[] = [];
  const host: ClosingHost = {
    on: (event, listener) => {
      expect(event).toBe("will-quit");
      listeners.push(listener);
    },
  };
  function emitWillQuit(): void {
    for (const listener of listeners) {
      listener();
    }
  }
  return { host, listeners, emitWillQuit };
}

/** A closable that notes its name in `closed` when it closes. */
function noting(name: string, closed: string[]): Closable {
  return { close: () => void closed.push(name) };
}

/** A closable whose `close` throws `error`. */
function throwing(error: Error): Closable {
  return {
    close: () => {
      throw error;
    },
  };
}

test("one will-quit listener closes every closable once, in the reverse order of adding", () => {
  const app = fakeHost();
  const errors: unknown[] = [];
  const closables = closeOnQuit(app.host, (message, error) =>
    errors.push([message, error]),
  );
  const closed: string[] = [];
  for (const name of ["service", "service ipc", "other", "other ipc"]) {
    closables.add(noting(name, closed));
  }

  expect(app.listeners).toHaveLength(1);
  expect(closed).toEqual([]);
  app.emitWillQuit();
  expect(closed).toEqual(["other ipc", "other", "service ipc", "service"]);
  app.emitWillQuit();
  expect(closed).toHaveLength(4);
  expect(app.listeners).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("a close that throws is reported with fixed text and the rest still close", () => {
  const app = fakeHost();
  const errors: [string, unknown][] = [];
  const closables = closeOnQuit(app.host, (message, error) =>
    errors.push([message, error]),
  );
  const closed: string[] = [];
  const first = new Error("first");
  const second = new Error("second");
  closables.add(noting("a", closed));
  closables.add(throwing(first));
  closables.add(noting("b", closed));
  closables.add(throwing(second));
  closables.add(noting("c", closed));

  app.emitWillQuit();

  expect(closed).toEqual(["c", "b", "a"]);
  expect(errors).toEqual([
    [CLOSE_FAILED_MESSAGE, second],
    [CLOSE_FAILED_MESSAGE, first],
  ]);
  expect(CLOSE_FAILED_MESSAGE).toBe(
    "A service of the main process failed to close at quit.",
  );
});

test("a report that throws skips no other closable", () => {
  const app = fakeHost();
  const reported: unknown[] = [];
  const closables = closeOnQuit(app.host, (_message, error) => {
    reported.push(error);
    throw new Error("The report failed.");
  });
  const closed: string[] = [];
  const first = new Error("first");
  const second = new Error("second");
  closables.add(noting("a", closed));
  closables.add(throwing(first));
  closables.add(noting("b", closed));
  closables.add(throwing(second));
  closables.add(noting("c", closed));

  expect(() => app.emitWillQuit()).not.toThrow();

  expect(closed).toEqual(["c", "b", "a"]);
  expect(reported).toEqual([second, first]);
});

test("a closable added after the first will-quit closes at once, and only once", () => {
  const app = fakeHost();
  const errors: [string, unknown][] = [];
  const closables = closeOnQuit(app.host, (message, error) =>
    errors.push([message, error]),
  );
  const closed: string[] = [];
  closables.add(noting("before", closed));
  app.emitWillQuit();
  expect(closed).toEqual(["before"]);

  closables.add(noting("after", closed));
  expect(closed).toEqual(["before", "after"]);
  const late = new Error("late");
  expect(() => closables.add(throwing(late))).not.toThrow();
  expect(errors).toEqual([[CLOSE_FAILED_MESSAGE, late]]);

  app.emitWillQuit();
  expect(closed).toEqual(["before", "after"]);
  expect(errors).toHaveLength(1);
});

async function settle(): Promise<void> {
  for (let index = 0; index < 10; index += 1) {
    await Promise.resolve();
  }
}

test("with Electron's listener order, the runtime holds back the first quit, the closables close in that quit while it stops, and the second quit closes nothing again", async () => {
  // A real emitter with Node's default limit of 10 listeners, like
  // Electron's `app`.
  const emitter = new EventEmitter();
  const deferred: (() => void)[] = [];
  const defer: Defer = (callback) => {
    deferred.push(callback);
  };
  const events: string[] = [];
  let exited = false;
  function emitWillQuit(): void {
    let prevented = false;
    emitter.emit("will-quit", {
      preventDefault: () => {
        prevented = true;
      },
    });
    if (!prevented) {
      exited = true;
    }
  }
  const host: QuitHost = {
    on: (event, listener) => emitter.on(event, listener),
    quit: () => {
      events.push("quit");
      emitWillQuit();
    },
  };
  const runtime = createLocalRuntime();
  runtime.onStatusChange((status) => events.push(`runtime ${status.state}`));
  stopRuntimeOnQuit(
    host,
    {
      status: () => runtime.status(),
      stop: () => {
        events.push("runtime stop called");
        return runtime.stop();
      },
    },
    { defer },
  );
  const closables = closeOnQuit(host, () => undefined);
  const names = Array.from({ length: 30 }, (_, index) => `closable ${index}`);
  for (const name of names) {
    closables.add({ close: () => events.push(`closed ${name}`) });
  }
  await runtime.start();
  events.length = 0;

  expect(emitter.listenerCount("will-quit")).toBe(2);
  expect(emitter.getMaxListeners()).toBe(10);
  emitWillQuit();
  expect(exited).toBe(false);
  await settle();
  expect(deferred).toHaveLength(1);
  for (const callback of deferred.splice(0)) {
    callback();
  }

  // The runtime's listener runs first and starts the stop; the closables
  // close in the same event, before the stop settles, and the second quit,
  // after the stop, closes nothing again.
  expect(events).toEqual([
    "runtime stop called",
    ...names.toReversed().map((name) => `closed ${name}`),
    "runtime stopping",
    "runtime stopped",
    "quit",
  ]);
  expect(exited).toBe(true);
});

test("the shell runner in the list stops a live command at the quit, with its whole process tree", async () => {
  // The entry point adds the runner to this very list
  // (`enforcement-wiring.test.ts` guards the line), so what the quit does to
  // a running command is what `close` does. The runner's `close` is its
  // `stopAll`, so a revoked device and a quit stop a command the same way.
  const app = fakeHost();
  const errors: unknown[] = [];
  const closables = closeOnQuit(app.host, (message, error) =>
    errors.push([message, error]),
  );
  const killed: number[] = [];
  const runner = createShellRunner({
    spawn: () => ({
      pid: 4242,
      onStdout: () => undefined,
      onStderr: () => undefined,
      onError: () => undefined,
      onExit: () => undefined,
      onClose: () => undefined,
    }),
    killTree: (pid) => killed.push(pid),
    environment: { PATH: "/usr/bin" },
    platform: "linux",
    scheduleTimer: () => () => undefined,
  });
  const closed: string[] = [];
  closables.add(runner);
  closables.add(noting("the run supervisor", closed));

  const running = runner.run("/repo", "npm test", {
    timeoutMs: 600_000,
    maxBytes: 1024,
  });
  expect(killed).toEqual([]);

  app.emitWillQuit();

  // The list closes in reverse, so the supervisor closes before the runner;
  // the command's tree is killed either way, because the runner owns it.
  expect(closed).toEqual(["the run supervisor"]);
  expect(killed).toEqual([4242]);
  await expect(running).resolves.toEqual({ ok: false, failure: "aborted" });
  expect(errors).toEqual([]);
  // A second quit kills nothing again: the command already answered.
  app.emitWillQuit();
  expect(killed).toEqual([4242]);
});

/** `source` without its block and line comments. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

function mainSource(file: string): string {
  return readFileSync(new URL(file, import.meta.url), "utf8");
}

const ENTRY = withoutComments(mainSource("./index.ts"));

/**
 * The values that the entry point creates and does not add to the list, each
 * with the reason. Every other `const … = create…(` or `register…(` of the
 * entry point is added.
 */
const NOT_ADDED: Readonly<Record<string, string>> = {
  runtime: "stopRuntimeOnQuit stops it and holds back the first quit",
  account: "the account service has no close",
  providerKeys:
    "the provider key store holds no file, timer, or listener open and has no close",
  enforcement: "the enforcement point keeps nothing and has no close",
  readToolFiles:
    "the read tools' file system opens a file or folder only for one call and has no close",
  writeToolFiles:
    "the write tools' file system opens or creates a file only for one call and has no close",
  gitRunner:
    "the Git runner starts a process only for one call, which has a time limit, and has no close",
  toolDispatcher:
    "the tool dispatcher keeps nothing between calls and has no close",
  runContextBuilder:
    "the run context builder keeps nothing between builds and has no close",
  claudeClients:
    "the client factory holds nothing: each client it builds lives for one run or one key check",
  checkProviderKey:
    "the key check is a function that sends one request for one call; the service it serves closes",
  claudeCredentials:
    "the credential loader is a function that reads a key for one call",
  claudeExecutor:
    "the Claude executor keeps nothing between runs and has no close; the supervisor, which closes, aborts its runs",
  codexClients:
    "the client factory holds nothing: each client it builds lives for one run or one key check",
  codexCredentials:
    "the credential loader is a function that reads a key for one call",
  runAnswerPoster:
    "the answer poster is a function that posts one answer for one call",
  codexExecutor:
    "the Codex executor keeps nothing between runs and has no close; the supervisor, which closes, aborts its runs",
  guardSession: "a function that guards a session",
};

/** The module that the entry point imports `name` from. */
function importedFrom(name: string): string {
  for (const match of ENTRY.matchAll(
    /import \{([^}]*)\} from "(\.\/[^"]+)";/g,
  )) {
    const names = (match[1] ?? "").split(",").map((part) => part.trim());
    if (names.includes(name)) {
      return match[2] ?? "";
    }
  }
  throw new Error(`The entry point does not import ${name}.`);
}

/**
 * The declared return type of the exported function `name` of `source`, read
 * from its own signature: the match stops at the first `{`, which opens the
 * body. A function without a declared return type throws, and so does one
 * with a `{` in its parameters, which needs a reader that skips them.
 */
function declaredReturnType(source: string, name: string): string {
  const match = new RegExp(
    `export function ${name}\\b[^{]*?\\n\\): ([^\\n]+) \\{\\n`,
  ).exec(source);
  if (match === null) {
    throw new Error(`No declared return type in the signature of ${name}.`);
  }
  return match[1] ?? "";
}

test("the entry point registers no will-quit listener of its own and adds every service and IPC registration that it creates to one list, right after the runtime's listener", () => {
  expect(ENTRY).not.toMatch(/will-quit/);
  expect(ENTRY.match(/\bstopRuntimeOnQuit\(/g)).toHaveLength(1);
  expect(ENTRY.match(/\bcloseOnQuit\(/g)).toHaveLength(1);
  expect(ENTRY).toMatch(
    /stopRuntimeOnQuit\(app, runtime, \{ endOfKills: endOfRunningKills \}\);\s*const closables = closeOnQuit\(app, \(message, error\) =>\s*console\.error\(message, error\),?\s*\);/,
  );

  const created = [
    ...ENTRY.matchAll(/\bconst (\w+) = (?:create|register)\w*\(/g),
  ].map((match) => match[1] ?? "");
  // A closable is added as it is, or closed after the drain of the quit's
  // microtasks (`closeAfterDrain`).
  const added = [
    ...ENTRY.matchAll(
      /\bclosables\.add\((?:\s*closeAfterDrain\(\s*(\w+),[^;]*?\)\s*,?\s*|(\w+))\);/g,
    ),
  ].map((match) => match[1] ?? match[2] ?? "");
  // In the order of creation, so that the list closes them in reverse.
  expect(added).toEqual(created.filter((name) => !(name in NOT_ADDED)));
  expect(added).toEqual(expect.arrayContaining(["connection", "devSwitch"]));
  expect(added.length).toBeGreaterThanOrEqual(23);
  expect(ENTRY.match(/\bclosables\.add\(/g)).toHaveLength(added.length);
  for (const name of Object.keys(NOT_ADDED)) {
    expect(created).toContain(name);
  }
  // Each reason holds.
  expect(ENTRY).toMatch(/const runtime = createLocalRuntime\(/);
  const accountService = /export interface AccountService \{[\s\S]*?\n\}/.exec(
    mainSource("./account.ts"),
  );
  expect(accountService?.[0]).toMatch(/readonly status:/);
  expect(accountService?.[0]).not.toMatch(/^\s*(?:readonly )?close\b/m);
  const enforcementPoint =
    /export interface PermissionEnforcement \{[\s\S]*?\n\}/.exec(
      mainSource("./permissions/enforcement.ts"),
    );
  expect(enforcementPoint?.[0]).toMatch(/\brecheck\(/);
  expect(enforcementPoint?.[0]).not.toMatch(/^\s*(?:readonly )?close\b/m);
  const providerKeyStore =
    /export interface ProviderKeyStore \{[\s\S]*?\n\}/.exec(
      mainSource("./provider-keys/store.ts"),
    );
  expect(providerKeyStore?.[0]).toMatch(/readonly removeAll:/);
  expect(providerKeyStore?.[0]).not.toMatch(/^\s*(?:readonly )?close\b/m);
  expect(
    declaredReturnType(
      mainSource("./guards.ts"),
      "createSessionGuardInstaller",
    ),
  ).toBe("(session: GuardedSession) => void");
  for (const [file, name, member] of [
    ["./tools/read-tools.ts", "ReadToolFileSystem", "readdir"],
    ["./git-process.ts", "GitRunner", "run"],
    ["./tools/tool-dispatcher.ts", "ToolDispatcher", "call"],
    ["./agents/run-context.ts", "RunContextBuilder", "build"],
    ["./agents/run-executor.ts", "RunExecutor", "start"],
  ] as const) {
    const declared = new RegExp(
      `export interface ${name} \\{[\\s\\S]*?\\n\\}`,
    ).exec(mainSource(file));
    expect(declared?.[0], name).toMatch(new RegExp(`\\b${member}\\b`));
    expect(declared?.[0], name).not.toMatch(/^\s*(?:readonly )?close\b/m);
  }
  expect(
    declaredReturnType(
      mainSource("./provider-keys/credential.ts"),
      "createClaudeCredentialLoader",
    ),
  ).toBe("LoadClaudeCredential");
  expect(mainSource("./provider-keys/credential.ts")).toMatch(
    /export type LoadClaudeCredential = \(\n {2}providerConnectionId: string,\n\) => Promise<ClaudeCredentialResult>;/,
  );
  expect(
    declaredReturnType(
      mainSource("./provider-keys/credential.ts"),
      "createCodexCredentialLoader",
    ),
  ).toBe("LoadCodexCredential");
  expect(mainSource("./provider-keys/credential.ts")).toMatch(
    /export type LoadCodexCredential = \(\n {2}providerConnectionId: string,\n\) => Promise<CodexCredentialResult>;/,
  );
  // The answer poster is a function, with nothing to close.
  expect(
    declaredReturnType(
      mainSource("./agents/run-answer.ts"),
      "createRunAnswerPoster",
    ),
  ).toBe("RunAnswerPoster");

  // A creation or registration whose result is not kept returns nothing to
  // close. This covers every `create…(` or `register…(` call that is not a
  // method, not kept in a `const`, and not passed on as a value right after
  // `(`, `,` or `:`, such as an argument or a property: at the start of a
  // statement, after `void`, or anywhere else.
  const dropped = [
    ...ENTRY.matchAll(
      /(?<!\bconst \w+ = |[(,:.]\s*)\b((?:create|register)\w*)\(/g,
    ),
  ].map((match) => match[1] ?? "");
  expect(dropped).toEqual(
    expect.arrayContaining(["registerRuntimeIpc", "registerWorkspaceIpc"]),
  );
  expect(dropped.length).toBeGreaterThanOrEqual(11);
  for (const name of dropped) {
    expect([
      name,
      declaredReturnType(mainSource(importedFrom(name)), name),
    ]).toEqual([name, "void"]);
  }
});
