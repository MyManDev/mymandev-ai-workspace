// The production wiring of the permission enforcement point, the check of
// `provider.use` before a start (#55, D13 of 2026-11-25), the Claude and
// Codex executors of the host run supervisor (#30, #31), and the questions
// of its runs (#42), read from the entry point's source: the entry point
// starts Electron, so no test runs it. The behaviour of the wired parts is
// tested in `agents/run-supervisor.test.ts` ("wired:"), on a harness wired
// as here, and in `agents/claude-executor.test.ts` and
// `agents/codex-executor.test.ts`, with the real dispatcher and the key
// store's real credential loaders; the questions with a fake decision
// service in `agents/run-supervisor.test.ts`, and the decision service in
// `decisions/service.test.ts`.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";

/** `source` without its block and line comments. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

const ENTRY = withoutComments(
  readFileSync(new URL("./index.ts", import.meta.url), "utf8"),
);

/** The object literal passed to the one call `const name = create(...)`. */
function callArguments(name: string, create: string): string {
  expect(ENTRY.match(new RegExp(`\\b${create}\\(`, "g"))).toHaveLength(1);
  const match = new RegExp(
    `\\bconst ${name} = ${create}\\(\\{\\n([\\s\\S]*?)\\n {2}\\}\\);`,
  ).exec(ENTRY);
  if (match === null) {
    throw new Error(`The entry point does not call ${create} as expected.`);
  }
  return match[1] ?? "";
}

/** The trimmed lines of `block`, without the empty ones. */
function lines(block: string): string[] {
  return block
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/** Whether the entry point imports `name` from `module`. */
function imports(name: string, module: string): boolean {
  return [...ENTRY.matchAll(/import \{([^}]*)\} from "([^"]+)";/g)].some(
    (match) =>
      match[2] === module &&
      (match[1] ?? "")
        .split(",")
        .map((part) => part.trim())
        .includes(name),
  );
}

test("the entry point gives the enforcement point the wall clock, the grant store, the account's session, the signed-in device, and the file recorder", () => {
  const given = lines(
    callArguments("enforcement", "createPermissionEnforcement"),
  );
  expect(given).toEqual(
    expect.arrayContaining([
      "now: () => new Date(),",
      "grantStore,",
      "sessionState: () => account.sessionState(),",
      "thisDevice: () => signedInDevice(account.status()) as DeviceId | null,",
      "recorder: enforcementRecorder,",
    ]),
  );
  expect(
    imports("createPermissionEnforcement", "./permissions/enforcement.ts"),
  ).toBe(true);
  expect(imports("signedInDevice", "./permissions/grant-store.ts")).toBe(true);
  // The grant store is the one that the supervisor listens to.
  expect(ENTRY).toMatch(/\bconst grantStore = createGrantStore\(\{/);
});

test("the entry point records to the append-only file recorder in the local data folder of the device key, closes it at quit, and wires no recorder in memory", () => {
  expect(ENTRY.match(/\bcreateSystemEnforcementRecorder\(/g)).toHaveLength(1);
  expect(ENTRY).toMatch(
    /\n {2}const enforcementRecorder = createSystemEnforcementRecorder\(\(message\) =>\n {4}console\.info\(message\),\n {2}\);\n/,
  );
  expect(
    imports(
      "createSystemEnforcementRecorder",
      "./permissions/file-recorder-system.ts",
    ),
  ).toBe(true);
  // The system module records to the record folder of the local data folder
  // that the device key and the repository links use (`deviceKeyFolder`,
  // decision of 2026-11-25), resolved whenever a file is opened.
  const system = withoutComments(
    readFileSync(
      new URL("./permissions/file-recorder-system.ts", import.meta.url),
      "utf8",
    ),
  );
  expect(system).toContain(
    [
      "  return createFileEnforcementRecorder({",
      "    folder: () =>",
      "      path.join(",
      "        deviceKeyFolder({",
      "          platform: process.platform,",
      "          env: process.env,",
      '          userData: app.getPath("userData"),',
      "        }),",
      "        ENFORCEMENT_RECORD_FOLDER,",
      "      ),",
      "    platform: process.platform,",
      "    log,",
      "  });",
    ].join("\n"),
  );
  expect(system).toContain(
    'import { deviceKeyFolder } from "../device-key/key-folder.ts";',
  );
  // One way of choosing the folder: no path of its own.
  expect(system.match(/getPath\(/g)).toHaveLength(1);
  expect(system).not.toMatch(/LOCALAPPDATA|APPDATA|appData|homedir/);
  // It closes at quit, after the services that check, which are added
  // later, and only after the drain, so that the record of a tool call or a
  // context walk that the run's abort ended is still written
  // (quit-drain.test.ts). It is added once, and only drained.
  const added = [
    "closables.add(",
    "  closeAfterDrain(enforcementRecorder, (message, error) =>",
    "    console.error(message, error),",
    "  ),",
    ");",
  ]
    .map((line) => `  ${line}`)
    .join("\n");
  expect(ENTRY).toContain(`\n${added}\n`);
  expect(ENTRY.indexOf(added)).toBeLessThan(
    ENTRY.indexOf("const enforcement = "),
  );
  expect(ENTRY).not.toMatch(/closables\.add\(enforcementRecorder\)/);
  expect(ENTRY.match(/\bcloseAfterDrain\(/g)).toHaveLength(1);
  expect(imports("closeAfterDrain", "./close-on-quit.ts")).toBe(true);
  // The recorder in memory never fails, so it would never deny a start.
  expect(ENTRY).not.toMatch(/memory-recorder|MemoryEnforcementRecorder/);
});

test("the entry point gives the host run supervisor the enforcement point and the check of provider.use before a start", () => {
  const given = lines(callArguments("runSupervisor", "createRunSupervisor"));
  expect(given).toEqual(
    expect.arrayContaining([
      "grants: grantStore,",
      "enforcement,",
      "beforeStart: createProviderUseStartCheck(enforcement),",
    ]),
  );
  expect(
    imports("createProviderUseStartCheck", "./agents/run-start-check.ts"),
  ).toBe(true);
  // The enforcement point is created before the supervisor that uses it.
  expect(ENTRY.indexOf("const enforcement = ")).toBeLessThan(
    ENTRY.indexOf("const runSupervisor = "),
  );
});

test("the entry point gives the host run supervisor the questions of its runs from the one decision service, created before it so that it closes after it", () => {
  const given = lines(callArguments("runSupervisor", "createRunSupervisor"));
  expect(given).toContain("questions: decisions.runQuestions,");
  // One decision service, and no other part of the entry point asks with
  // its questions.
  callArguments("decisions", "createDecisionService");
  expect(imports("createDecisionService", "./decisions/service.ts")).toBe(true);
  expect(ENTRY.match(/\.runQuestions\b/g)).toHaveLength(1);
  // Created and added to the closables before the supervisor: the
  // supervisor closes first at quit, and ends its waits while the service
  // still works.
  const created = ENTRY.indexOf("const decisions = createDecisionService({");
  const closed = ENTRY.indexOf("closables.add(decisions);");
  expect(created).toBeGreaterThan(-1);
  expect(closed).toBeGreaterThan(created);
  expect(closed).toBeLessThan(ENTRY.indexOf("const runSupervisor = "));
});

test("the entry point asks before a switch and does not select a new workspace by the supervisor's own count of the runs at work (#606)", () => {
  expect(ENTRY).toMatch(
    /registerWorkspaceIpc\(ipcMain, rendererUrl, workspaces, chat, \{\n {4}runsAtWork: runSupervisor\.runsAtWork,\n/,
  );
  expect(ENTRY).toMatch(
    /registerCreationIpc\(ipcMain, rendererUrl, \{\n {4}account,\n {4}workspaces,\n {4}switcher: chat,\n {4}runsAtWork: runSupervisor\.runsAtWork,\n/,
  );
  // It names the messages that wait, and it ends with the account.
  expect(ENTRY).toMatch(
    /\n {4}waitingMessages: \(\) => countWaitingMessages\(chat\.state\(\)\.pending\),\n {4}accountStatus: account\.status,\n {4}confirm: \(leaving\) =>\n/,
  );
  // The question belongs to the main window, with its own answers, and its
  // texts name what the switch ends.
  expect(ENTRY).toMatch(
    /confirmInWindow\(mainWindow, async \(window\) =>\n {8}leaveWorkspaceConfirmed\(\n {10}await dialog\.showMessageBox\(window, \{\n {12}\.\.\.LEAVE_WORKSPACE_CONFIRMATION,\n {12}buttons: \[\.\.\.LEAVE_WORKSPACE_CONFIRMATION\.buttons\],\n {12}\.\.\.leaveWorkspaceTexts\(leaving\),\n {10}\}\),\n/,
  );
});

/**
 * Requires that `create` is called in the entry point only, outside its own
 * module and the tests, and that every call there gives it the enforcement
 * point's recorder: a second file recorder on the same folder would be a
 * second writer of its files, and a recorder in memory would keep nothing on
 * the device.
 */
function expectOwnRecorder(create: string, module: string): void {
  const sources = readdirSync(new URL(".", import.meta.url), {
    recursive: true,
    encoding: "utf8",
  }).filter(
    (name) =>
      name.endsWith(".ts") &&
      !name.endsWith(".test.ts") &&
      path.basename(name) !== module,
  );
  const creating = sources.filter((name) =>
    new RegExp(`\\b${create}\\(`).test(
      withoutComments(
        readFileSync(
          new URL(name.replaceAll("\\", "/"), import.meta.url),
          "utf8",
        ),
      ),
    ),
  );
  expect(creating.every((name) => name === "index.ts")).toBe(true);
  const calls = [
    ...ENTRY.matchAll(
      new RegExp(`\\b${create}\\(\\{\\n([\\s\\S]*?)\\n {2}\\}\\);`, "g"),
    ),
  ];
  expect(ENTRY.match(new RegExp(`\\b${create}\\(`, "g")) ?? []).toHaveLength(
    calls.length,
  );
  for (const call of calls) {
    expect(lines(call[1] ?? "")).toContain("recorder: enforcementRecorder,");
  }
  // The entry point has one recorder: the file recorder of the system.
  expect(ENTRY).not.toMatch(/\bcreateFileEnforcementRecorder\(/);
  expect(ENTRY.match(/\bcreateSystemEnforcementRecorder\(/g)).toHaveLength(1);
}

test("a tool dispatcher records to the enforcement point's own recorder: it is created in the entry point only, with that recorder", () => {
  expectOwnRecorder("createToolDispatcher", "tool-dispatcher.ts");
  // The entry point creates exactly one.
  expect(ENTRY.match(/\bcreateToolDispatcher\(/g)).toHaveLength(1);
});

test("a run context builder records its walks to the enforcement point's own recorder: it is created in the entry point only, with that recorder", () => {
  expectOwnRecorder("createRunContextBuilder", "run-context.ts");
  // The entry point creates exactly one (#366).
  expect(ENTRY.match(/\bcreateRunContextBuilder\(/g)).toHaveLength(1);
});

/** How often `name` occurs in the entry point as a whole word. */
function uses(name: string): number {
  return ENTRY.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0;
}

test("the dispatcher runs the read, write, Git, and shell tools and the builder lists the files that Git tracks, with the walk where there is no repository, all on the system's file system, resolving each repository with the repository links, with the wall clock", () => {
  const dispatcher = lines(
    callArguments("toolDispatcher", "createToolDispatcher"),
  );
  // One registry of all twelve tools (#36, wired on 2026-12-15, with
  // `edit_file` added on 2026-12-16 and `run_command` on 2026-12-17): the
  // read tools, the five write tools on the file system that can write, the
  // four Git tools with the two runners, the second of which is the only one
  // that allows a transport, for the push, and the shell tool with the one
  // shell runner, which the account service stops, and the one shell
  // activity, which shows the person the commands that run and carries the
  // stop of one of them.
  expect(dispatcher).toEqual([
    "registry: createToolRegistry([",
    "...createReadTools({ files: readToolFiles }),",
    "...createWriteTools({ files: writeToolFiles }),",
    "...createGitTools({",
    "runner: gitRunner,",
    "pushRunner: createSystemGitPushRunner(),",
    "files: readToolFiles,",
    "}),",
    "...createShellTools({",
    "runner: shellRunner,",
    "files: readToolFiles,",
    "activity: shellActivity,",
    "}),",
    "]),",
    "resolveFolder: (id) => projectRepositories.resolveFolder(id),",
    // The real path of a call's folder, read with the same `realpath` that
    // the tools check the folder with, so that the check of an answer
    // (`answer_has_path`) knows it as well as the folder the resolution
    // named: a dispatcher without it would check the named folder only.
    "realpath: (folder) => readToolFiles.realpath(folder),",
    "recorder: enforcementRecorder,",
    "now: () => new Date(),",
  ]);
  const builder = lines(
    callArguments("runContextBuilder", "createRunContextBuilder"),
  );
  expect(builder).toEqual([
    "account,",
    "resolveFolder: (id) => projectRepositories.resolveFolder(id),",
    // The files that Git tracks, with the runner that allows no protocol,
    // and the walk only where Git cannot be asked.
    "listFiles: createTrackedFilesLister({",
    "runner: gitRunner,",
    "files: readToolFiles,",
    "fallback: createRepositoryWalkLister({ files: readToolFiles }),",
    "}),",
    "recorder: enforcementRecorder,",
    "now: () => new Date(),",
  ]);
  expect(ENTRY).toMatch(
    /\n {2}const readToolFiles = createSystemReadToolFileSystem\(\);\n/,
  );
  expect(ENTRY).toMatch(
    /\n {2}const writeToolFiles = createSystemWriteToolFileSystem\(\);\n/,
  );
  expect(ENTRY.match(/\bcreateSystemReadToolFileSystem\(/g)).toHaveLength(1);
  expect(ENTRY.match(/\bcreateSystemWriteToolFileSystem\(/g)).toHaveLength(1);
  expect(ENTRY.match(/\bcreateReadTools\(/g)).toHaveLength(1);
  expect(ENTRY.match(/\bcreateWriteTools\(/g)).toHaveLength(1);
  expect(ENTRY.match(/\bcreateGitTools\(/g)).toHaveLength(1);
  expect(ENTRY.match(/\bcreateShellTools\(/g)).toHaveLength(1);
  expect(ENTRY.match(/\bcreateToolRegistry\(/g)).toHaveLength(1);
  // The push runner is created once, for the Git tools alone: every other
  // command of the desktop runs with the runner that allows no protocol.
  expect(ENTRY.match(/\bcreateSystemGitPushRunner\(/g)).toHaveLength(1);
  expect(ENTRY.match(/\bcreateSystemGitRunner\(/g)).toHaveLength(1);
  expect(ENTRY).toMatch(/\n {2}const gitRunner = createSystemGitRunner\(\);\n/);
  expect(ENTRY.match(/\bcreateTrackedFilesLister\(/g)).toHaveLength(1);
  expect(ENTRY.match(/\bcreateRepositoryWalkLister\(/g)).toHaveLength(1);
  expect(imports("createToolDispatcher", "./tools/tool-dispatcher.ts")).toBe(
    true,
  );
  expect(imports("createToolRegistry", "./tools/tool-dispatcher.ts")).toBe(
    true,
  );
  expect(imports("createReadTools", "./tools/read-tools.ts")).toBe(true);
  expect(
    imports("createSystemReadToolFileSystem", "./tools/read-tools.ts"),
  ).toBe(true);
  expect(imports("createWriteTools", "./tools/write-tools.ts")).toBe(true);
  expect(
    imports("createSystemWriteToolFileSystem", "./tools/write-tools.ts"),
  ).toBe(true);
  expect(imports("createGitTools", "./tools/git-tools.ts")).toBe(true);
  expect(imports("createShellTools", "./tools/shell-tools.ts")).toBe(true);
  expect(imports("createSystemGitRunner", "./repository-system.ts")).toBe(true);
  expect(imports("createSystemGitPushRunner", "./repository-system.ts")).toBe(
    true,
  );
  expect(
    imports("createRepositoryWalkLister", "./tools/repository-files.ts"),
  ).toBe(true);
  expect(imports("createTrackedFilesLister", "./tools/tracked-files.ts")).toBe(
    true,
  );
  expect(imports("createRunContextBuilder", "./agents/run-context.ts")).toBe(
    true,
  );
  // The repository links resolve, so they come first.
  expect(ENTRY.indexOf("const projectRepositories = ")).toBeLessThan(
    ENTRY.indexOf("const toolDispatcher = "),
  );
  expect(ENTRY.indexOf("const projectRepositories = ")).toBeLessThan(
    ENTRY.indexOf("const runContextBuilder = "),
  );
});

test("the one shell runner starts every command of the shell tool, and the account service stops it when the API revokes this device", () => {
  // One runner, created before the account service that stops it, with
  // nothing of its own: the spawn, the kill of a process tree, and this
  // process's environment are the module's (`shell-process.ts`). It goes
  // into the list of closables right after it is created, as every entry of
  // that list does, so that the quit stops every command it started without
  // depending on the run supervisor's close
  // (`close-on-quit.test.ts`).
  expect(ENTRY).toMatch(
    /\n {2}const shellRunner = createSystemShellRunner\(\);\n {2}closables\.add\(shellRunner\);\n/,
  );
  expect(ENTRY.match(/\bcreateSystemShellRunner\(/g)).toHaveLength(1);
  expect(imports("createSystemShellRunner", "./shell-process.ts")).toBe(true);
  // ADR 0014: a revoked device stops local execution, which is the shell's
  // running commands and their process trees.
  expect(
    lines(callArguments("account", "createSystemAccountService")),
  ).toContain("stopLocalExecution: () => shellRunner.stopAll(),");
  expect(ENTRY).not.toMatch(/stopLocalExecution: \(\) => undefined/);
  // The runner is created before the account service and before the
  // dispatcher, and it is used by exactly those two and nowhere else.
  expect(ENTRY.indexOf("const shellRunner = ")).toBeLessThan(
    ENTRY.indexOf("const account = "),
  );
  expect(ENTRY.indexOf("const shellRunner = ")).toBeLessThan(
    ENTRY.indexOf("const toolDispatcher = "),
  );
  expect(uses("shellRunner")).toBe(4);
});

test("the one shell activity shows the commands of the shell tool and carries the stop of one of them: the tool reports to it, the renderer reads it through its own channels, and it reaches the runner through nothing but the tool", () => {
  expect(ENTRY).toMatch(
    /\n {2}const shellActivity = createShellActivity\(\{ now: \(\) => new Date\(\) \}\);\n {2}closables\.add\(shellActivity\);\n/,
  );
  expect(ENTRY.match(/\bcreateShellActivity\(/g)).toHaveLength(1);
  expect(imports("createShellActivity", "./shell-activity.ts")).toBe(true);
  expect(ENTRY).toMatch(
    /\n {2}const shellActivityIpc = registerShellActivityIpc\(ipcMain, rendererUrl, \{\n {4}activity: shellActivity,\n {2}\}\);\n {2}closables\.add\(shellActivityIpc\);\n/,
  );
  expect(ENTRY.match(/\bregisterShellActivityIpc\(/g)).toHaveLength(1);
  expect(imports("registerShellActivityIpc", "./shell-activity-ipc.ts")).toBe(
    true,
  );
  // The activity is created before the dispatcher that gives it to the tool,
  // and it is used by exactly those two places and nowhere else: it never
  // holds the runner, and the runner never holds it.
  expect(ENTRY.indexOf("const shellActivity = ")).toBeLessThan(
    ENTRY.indexOf("const toolDispatcher = "),
  );
  expect(uses("shellActivity")).toBe(4);
  expect(uses("shellActivityIpc")).toBe(2);
});

test("the host run supervisor registers the Claude and Codex executors, which get the one dispatcher, the one builder, the key store's credential loader of their kind, the SDK's client of their provider over the one fetch of the provider requests' own session, and the one answer poster", () => {
  const executor = lines(
    callArguments("claudeExecutor", "createClaudeExecutor"),
  );
  expect(executor).toEqual([
    "context: runContextBuilder,",
    "dispatcher: toolDispatcher,",
    "credentials: claudeCredentials,",
    "client: claudeClients,",
    "postAnswer: runAnswerPoster,",
  ]);
  expect(lines(callArguments("codexExecutor", "createCodexExecutor"))).toEqual([
    "context: runContextBuilder,",
    "dispatcher: toolDispatcher,",
    "credentials: codexCredentials,",
    "client: codexClients,",
    "postAnswer: runAnswerPoster,",
  ]);
  // The one `fetch` of the provider requests' own session, built once and
  // shared by the client factory of each adapter, so that there is one way
  // to the providers and no second one to harden.
  expect(ENTRY).toMatch(
    /\bconst providerFetch = providerFetchFrom\(\n\s*providerSessionFetch\(\(partition\) => session\.fromPartition\(partition\)\),\n\s*\);/,
  );
  expect(uses("providerFetch")).toBe(3);
  // The one client factory of each adapter, which a run's requests and
  // the Account screen's key check (#32) share.
  expect(
    lines(callArguments("claudeClients", "createAnthropicClientFactory")),
  ).toEqual(["fetch: providerFetch,"]);
  expect(
    lines(callArguments("codexClients", "createOpenAIClientFactory")),
  ).toEqual(["fetch: providerFetch,"]);
  expect(uses("claudeClients")).toBe(3);
  expect(uses("codexClients")).toBe(3);
  // The executors are the only users of the dispatcher and the builder:
  // each is named where it is created and where each executor gets it. The
  // credential loader of each kind is also that kind's key check's, so it
  // is named once more (#32): the check reads a key the same way a run
  // does. The answer poster is created once and given to both executors.
  expect(uses("toolDispatcher")).toBe(3);
  expect(uses("runContextBuilder")).toBe(3);
  expect(uses("claudeCredentials")).toBe(3);
  expect(uses("codexCredentials")).toBe(3);
  expect(uses("claudeExecutor")).toBe(2);
  expect(uses("codexExecutor")).toBe(2);
  expect(uses("runAnswerPoster")).toBe(3);
  for (const [name, create] of [
    ["claudeCredentials", "createClaudeCredentialLoader"],
    ["codexCredentials", "createCodexCredentialLoader"],
  ] as const) {
    expect(lines(callArguments(name, create)), name).toEqual([
      "keys: providerKeys,",
      "deviceId: () => signedInDevice(account.status()),",
      "connectionKind: (id) => providerConnections.connectionKind(id),",
      "listKnown: () => providerConnections.listKnown(),",
    ]);
  }
  expect(ENTRY).toMatch(
    /\bconst runAnswerPoster = createRunAnswerPoster\(account\);/,
  );
  expect(ENTRY.match(/\bcreateAnthropicClientFactory\(/g)).toHaveLength(1);
  expect(ENTRY.match(/\bcreateOpenAIClientFactory\(/g)).toHaveLength(1);
  expect(ENTRY.match(/\bcreateRunAnswerPoster\(/g)).toHaveLength(1);
  // The supervisor registers the Claude executor under `claude` and the
  // Codex executor under `codex`, and nothing else.
  const supervisor = lines(
    callArguments("runSupervisor", "createRunSupervisor"),
  );
  const registry = supervisor.indexOf("executors: createRunExecutorRegistry({");
  expect(registry).toBeGreaterThan(-1);
  expect(supervisor.slice(registry, registry + 4)).toEqual([
    "executors: createRunExecutorRegistry({",
    "claude: claudeExecutor,",
    "codex: codexExecutor,",
    "}),",
  ]);
  expect(ENTRY.match(/\bcreateRunExecutorRegistry\(/g)).toHaveLength(1);
  expect(ENTRY).not.toMatch(/PRODUCTION_RUN_EXECUTORS/);
  for (const [name, module] of [
    ["createClaudeExecutor", "./agents/claude-executor.ts"],
    ["createCodexExecutor", "./agents/codex-executor.ts"],
    ["createAnthropicClientFactory", "./agents/claude-client.ts"],
    ["createOpenAIClientFactory", "./agents/codex-client.ts"],
    ["providerFetchFrom", "./agents/provider-request.ts"],
    ["providerSessionFetch", "./agents/provider-request.ts"],
    ["createRunAnswerPoster", "./agents/run-answer.ts"],
    ["createRunExecutorRegistry", "./agents/run-executor.ts"],
    ["createClaudeCredentialLoader", "./provider-keys/credential.ts"],
    ["createCodexCredentialLoader", "./provider-keys/credential.ts"],
  ] as const) {
    expect(imports(name, module), name).toBe(true);
  }
  expect(ENTRY).toMatch(/import \{[^}]*\bsession,[^}]*\} from "electron";/);
  // No request to the provider goes through the default session: the
  // entry point uses neither `net.fetch` nor the default session's `fetch`,
  // and takes the provider requests' session only through
  // `providerSessionFetch`.
  expect(ENTRY).not.toMatch(/\bnet\.fetch\(/);
  expect(ENTRY).not.toMatch(/defaultSession\.fetch\(/);
  // Exactly one of each, and that is the point rather than a count to keep
  // current: the two provider adapters share this one session and this one
  // `fetch` (`providerFetch` above), built once and passed to both client
  // factories, rather than taking a second of each. If this fails because an
  // adapter calls them again, share the value instead of allowing two.
  expect(ENTRY.match(/\bsession\.fromPartition\(/g)).toHaveLength(1);
  expect(ENTRY.match(/\bproviderSessionFetch\(/g)).toHaveLength(1);
  expect(ENTRY.match(/\bproviderFetchFrom\(/g)).toHaveLength(1);
  // The provider key store and the provider connection service are the
  // ones that the Account screen uses.
  expect(ENTRY).toMatch(
    /\bconst providerKeys = createSystemProviderKeyStore\(/,
  );
  expect(ENTRY).toMatch(
    /\bconst providerConnections = createProviderConnectionService\(\{/,
  );
});

test("the key check of the Account screen has the Claude and the Codex adapters, each with its own kind's credential loader and client factory", () => {
  // The key check of the Account screen (#32) has an adapter for each kind
  // that a run has an executor for, and nothing else: the Claude check
  // under `claude` and the Codex check under `codex`, each with its own
  // kind's credential loader and its own kind's one client factory, so
  // that a check reads a key and reaches its provider the way a run of
  // that kind does.
  expect(
    lines(callArguments("checkProviderKey", "createProviderKeyCheckRegistry")),
  ).toEqual([
    "claude: createClaudeKeyCheck({",
    "credentials: (id) => claudeCredentials(id),",
    "client: claudeClients,",
    "}),",
    "codex: createCodexKeyCheck({",
    "credentials: (id) => codexCredentials(id),",
    "client: codexClients,",
    "}),",
  ]);
  expect(ENTRY.match(/\bcreateClaudeKeyCheck\(/g)).toHaveLength(1);
  expect(ENTRY.match(/\bcreateCodexKeyCheck\(/g)).toHaveLength(1);
  for (const [name, module] of [
    ["createProviderKeyCheckRegistry", "./provider-connections/key-check.ts"],
    ["createClaudeKeyCheck", "./provider-connections/claude-check.ts"],
    ["createCodexKeyCheck", "./provider-connections/codex-check.ts"],
  ] as const) {
    expect(imports(name, module), name).toBe(true);
  }
});

test("the supervisor and its executor's parts come after every service that they use, so that the supervisor closes first at quit, and after the enforcement point and its recorder", () => {
  const supervisor = ENTRY.indexOf("const runSupervisor = ");
  const closed = ENTRY.indexOf("closables.add(runSupervisor);");
  expect(supervisor).toBeGreaterThan(-1);
  expect(closed).toBeGreaterThan(supervisor);
  for (const [service, closing] of [
    ["connection", "closables.add(connection);"],
    ["agents", "closables.add(agents);"],
    ["grantStore", "closables.add(grantStore);"],
    ["enforcementRecorder", "closeAfterDrain(enforcementRecorder,"],
    ["providerConnections", "closables.add(providerConnections);"],
    ["projectRepositories", "closables.add(projectRepositories);"],
  ] as const) {
    const added = ENTRY.indexOf(closing);
    expect(added, service).toBeGreaterThan(-1);
    expect(added, service).toBeLessThan(
      ENTRY.indexOf("const toolDispatcher = "),
    );
    expect(added, service).toBeLessThan(supervisor);
  }
  for (const part of [
    "const readToolFiles = ",
    "const writeToolFiles = ",
    "const toolDispatcher = ",
    "const runContextBuilder = ",
    "const claudeCredentials = ",
    "const claudeExecutor = ",
    "const codexCredentials = ",
    "const codexExecutor = ",
    "const runAnswerPoster = ",
    "const enforcement = ",
    "const devAgentSettings = ",
  ]) {
    expect(ENTRY.indexOf(part), part).toBeGreaterThan(-1);
    expect(ENTRY.indexOf(part), part).toBeLessThan(supervisor);
  }
});
