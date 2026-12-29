// The Git tools with a Git runner that answers a script, so that every
// refusal and every argument of every command is covered without a real
// repository. `git-tools-system.test.ts` runs the same tools on real
// repositories with the real `git`.
import path from "node:path";
import type { AgentId, RepositoryId } from "@mymandev/protocol";
import { expect, test } from "vitest";
import type { FileIdentity } from "../repository-links/identity.ts";
import type { GitLimits, GitOutcome, GitRunner } from "../git-process.ts";
import type { EnforcementRecord, HeldRun } from "../permissions/enforcement.ts";
import type { ToolActionRecord } from "../permissions/tool-action-record.ts";
import { attributesCommitToAi } from "./commit-attribution.ts";
import { FILTER_AND_HOOK_ARGS, MAX_CONFIGURED_HOOKS } from "./git-hooks.ts";
import {
  LOCAL_SETTINGS_ARGS,
  PLAIN_CREDENTIAL_SETTINGS,
  PUSH_STEERING_SETTINGS,
  SCOPED_SETTINGS_ARGS,
} from "./git-push-settings.ts";
import { GIT_TOOL_REFUSALS } from "./git-refusals.ts";
import {
  createGitTools,
  GIT_TOOL_LIMITS,
  GIT_TOOL_NAMES,
  NO_HOOKS_FOLDER,
  type GitToolFileSystem,
} from "./git-tools.ts";
import type { ToolFileStat } from "./read-tools.ts";
import {
  createToolDispatcher,
  createToolRegistry,
  type Tool,
  type ToolCallContext,
  type ToolRunContext,
  type ToolRunOutcome,
} from "./tool-dispatcher.ts";

const FOLDER = "/repo";
const IDENTITY: FileIdentity = Object.freeze({ dev: "7", ino: "11" });
const SHA = "a".repeat(40);
const OTHER_SHA = "b".repeat(40);

interface GitCall {
  readonly cwd: string;
  readonly args: readonly string[];
  readonly limits: GitLimits;
  readonly signal: AbortSignal | undefined;
}

function ok(stdout = ""): GitOutcome {
  return { ok: true, stdout };
}

function exited(exitCode: number, stderr = "", stdout = ""): GitOutcome {
  return { ok: false, failure: "exit", exitCode, stdout, stderr };
}

function broke(
  failure: "timeout" | "too-large" | "git-missing" | "aborted",
  stdout = "",
): GitOutcome {
  return { ok: false, failure, exitCode: null, stdout, stderr: "" };
}

/** A runner that answers the first matching reply, `ok("")` otherwise. */
function runnerDouble() {
  const calls: GitCall[] = [];
  const replies: {
    readonly holds: string;
    readonly reply: (call: GitCall) => GitOutcome;
  }[] = [];
  const runner: GitRunner = Object.freeze({
    run: (
      cwd: string,
      args: readonly string[],
      limits: GitLimits,
      signal?: AbortSignal,
    ): Promise<GitOutcome> => {
      const call: GitCall = { cwd, args: [...args], limits, signal };
      calls.push(call);
      for (const entry of replies) {
        if (args.includes(entry.holds)) {
          return Promise.resolve(entry.reply(call));
        }
      }
      return Promise.resolve(ok());
    },
  });
  return {
    runner,
    calls,
    /** Answers every command whose arguments hold `holds`. */
    answer(holds: string, reply: GitOutcome | ((call: GitCall) => GitOutcome)) {
      replies.push({
        holds,
        reply: typeof reply === "function" ? reply : () => reply,
      });
    },
    /** The one command whose arguments hold `holds`. */
    call(holds: string): GitCall {
      const found = calls.filter((entry) => entry.args.includes(holds));
      expect(found).toHaveLength(1);
      return found[0] as GitCall;
    },
  };
}

function statOf(over: Partial<ToolFileStat> = {}): ToolFileStat {
  return Object.freeze({
    kind: "file",
    dev: 7n,
    ino: 99n,
    nlink: 1n,
    size: 10n,
    ctime: 1n,
    ...over,
  });
}

const FOLDER_STAT = statOf({ kind: "directory", ino: 11n });

/**
 * A file system in which the repository's folder has the recorded identity
 * and every named path has the stat, or the error, that it is given; an
 * unnamed path is missing.
 * `reals` gives the real path of a path that is reached through a link or by
 * another spelling of a name; every other path is its own real path.
 */
function filesDouble(
  stats: Readonly<Record<string, ToolFileStat | Error>> = {},
  reals: Readonly<Record<string, string>> = {},
) {
  const files: GitToolFileSystem = Object.freeze({
    realpath: (target: string) => Promise.resolve(reals[target] ?? target),
    lstat: (target: string) => {
      if (target === FOLDER) {
        return Promise.resolve(FOLDER_STAT);
      }
      const stat = stats[target];
      if (stat === undefined) {
        const error: NodeJS.ErrnoException = new Error("missing");
        error.code = "ENOENT";
        return Promise.reject(error);
      }
      return stat instanceof Error
        ? Promise.reject(stat)
        : Promise.resolve(stat);
    },
  });
  return files;
}

interface Harness {
  readonly tools: ReadonlyMap<string, Tool>;
  readonly read: ReturnType<typeof runnerDouble>;
  readonly push: ReturnType<typeof runnerDouble>;
  readonly context: ToolRunContext;
}

function setup(
  stats: Readonly<Record<string, ToolFileStat | Error>> = {},
  identity: FileIdentity = IDENTITY,
  reals: Readonly<Record<string, string>> = {},
  newUuid: (() => string) | null = () => "uuid",
): Harness {
  const read = runnerDouble();
  const push = runnerDouble();
  const tools = createGitTools({
    runner: read.runner,
    pushRunner: push.runner,
    files: filesDouble(stats, reals),
    pathApi: path.posix,
    ...(newUuid === null ? {} : { newUuid }),
  });
  return {
    tools: new Map(tools.map((tool) => [tool.name, tool])),
    read,
    push,
    context: {
      folder: FOLDER,
      folderIdentity: identity,
      signal: new AbortController().signal,
    },
  };
}

async function call(
  harness: Harness,
  name: string,
  input: unknown = {},
): Promise<ToolRunOutcome> {
  const tool = harness.tools.get(name) as Tool;
  const parsed = tool.parse(input);
  if (!parsed.ok) {
    throw new Error("invalid input");
  }
  return parsed.run(harness.context);
}

/** Whether an input parses at all, which the dispatcher checks first. */
function parses(harness: Harness, name: string, input: unknown): boolean {
  return (harness.tools.get(name) as Tool).parse(input).ok;
}

/** The porcelain v2 output of a status with these records. */
function porcelain(
  records: readonly string[],
  headers: readonly string[] = [
    `branch.oid ${SHA}`,
    "branch.head main",
    "branch.upstream origin/main",
    "branch.ab +1 -0",
  ],
): string {
  return [...headers.map((header) => `# ${header}`), ...records]
    .map((record) => `${record}\0`)
    .join("");
}

/** A changed record of porcelain v2: `1 <XY> ... <path>`. */
function changed(code: string, file: string): string {
  return `1 ${code} N... 100644 100644 100644 ${SHA} ${OTHER_SHA} ${file}`;
}

/** The setting that turns every hook off in the test's folder. */
const HOOKS_OFF = `core.hooksPath=/repo/.git/${NO_HOOKS_FOLDER}-uuid`;

/** The settings that turn off a filter driver named `zz`. */
const ZZ_OFF = Object.freeze([
  "filter.zz.clean=",
  "filter.zz.smudge=",
  "filter.zz.process=",
  "filter.zz.required=false",
]);

/** Answers that the repository configures a filter driver named `zz`. */
function filterConfigured(harness: Harness): void {
  harness.read.answer(
    "--get-regexp",
    ok("filter.zz.clean\0filter.zz.smudge\0"),
  );
  filtersNamed(harness, {});
}

/**
 * Answers which driver the attribute `filter` names for a path, and
 * `unspecified`, as Git does, for a path that is not listed.
 */
function filtersNamed(
  harness: Harness,
  drivers: Readonly<Record<string, string>>,
): void {
  harness.read.answer("check-attr", ({ args }) =>
    ok(
      args
        .slice(args.indexOf("--") + 1)
        .map((name) => `${name}\0filter\0${drivers[name] ?? "unspecified"}\0`)
        .join(""),
    ),
  );
}

/**
 * The name of a call's Git command and the `-c` settings in front of it,
 * where `-c` with its setting and `--literal-pathspecs` are the only options
 * that these tools put before a command's name.
 */
function commandOf(one: GitCall): {
  readonly name: string;
  readonly settings: readonly string[];
} {
  const settings: string[] = [];
  let index = 0;
  while (index < one.args.length) {
    const option = one.args[index];
    if (option === "-c") {
      settings.push(one.args[index + 1] ?? "");
      index += 2;
    } else if (option === "--literal-pathspecs") {
      index += 1;
    } else {
      break;
    }
  }
  return { name: one.args[index] ?? "", settings };
}

test("the four tools name one capability each, and only a commit and a push are recorded before they act", () => {
  const harness = setup();
  const tools = [...harness.tools.values()];
  expect(tools.map((tool) => tool.name)).toEqual([
    "git_status",
    "git_diff",
    "git_commit",
    "git_push",
  ]);
  expect(
    tools.map((tool) => [tool.name, tool.capability, tool.subject]),
  ).toEqual([
    ["git_status", "repo.read", null],
    ["git_diff", "repo.read", null],
    ["git_commit", "git.commit", "path"],
    ["git_push", "git.push", "path"],
  ]);
  // The registry holds a tool of a mutating capability to a fitting subject.
  expect(() => createToolRegistry(tools)).not.toThrow();
  expect(GIT_TOOL_NAMES).toEqual({
    status: "git_status",
    diff: "git_diff",
    commit: "git_commit",
    push: "git_push",
  });
  expect(Object.isFrozen(GIT_TOOL_REFUSALS)).toBe(true);
});

test("the Git refusal codes are a closed list", () => {
  expect(GIT_TOOL_REFUSALS).toEqual([
    "git_unavailable",
    "not_a_repository",
    "untrusted",
    "timeout",
    "no_identity",
    "nothing_staged",
    "not_tracked",
    "filtered_path",
    "detached_head",
    "no_upstream",
    "behind_upstream",
    "repository_config",
    "push_rejected",
    "failed",
  ]);
  expect(Object.isFrozen(GIT_TOOL_REFUSALS)).toBe(true);
});

test("a commit's recorded subject is the one path it covers, and `.` for anything else; a push's is always `.`", () => {
  const harness = setup();
  const commit = harness.tools.get("git_commit") as Tool;
  const subject = (input: unknown) => {
    const parsed = commit.parse(input);
    return parsed.ok ? parsed.subject : null;
  };
  expect(subject({ message: "m" })).toEqual({ ok: true, text: "." });
  expect(subject({ message: "m", paths: ["src/a.ts"] })).toEqual({
    ok: true,
    text: "src/a.ts",
  });
  expect(subject({ message: "m", paths: ["a.ts", "b.ts"] })).toEqual({
    ok: true,
    text: ".",
  });
  const push = harness.tools.get("git_push") as Tool;
  const parsedPush = push.parse({});
  expect(parsedPush.ok && parsedPush.subject).toEqual({ ok: true, text: "." });
});

test("a message that breaks the rules, and an unknown field, do not parse", () => {
  const harness = setup();
  expect(parses(harness, "git_commit", { message: "feat: add" })).toBe(true);
  expect(parses(harness, "git_commit", { message: "" })).toBe(false);
  expect(parses(harness, "git_commit", { message: "   \n " })).toBe(false);
  expect(parses(harness, "git_commit", { message: "a\u0000b" })).toBe(false);
  expect(parses(harness, "git_commit", { message: "a\rb" })).toBe(false);
  expect(parses(harness, "git_commit", { message: "a\u001bb" })).toBe(false);
  expect(parses(harness, "git_commit", { message: "a\u007fb" })).toBe(false);
  expect(parses(harness, "git_commit", { message: "a\ud800b" })).toBe(false);
  // A line feed, and a message that starts with a dash, are ordinary text.
  expect(parses(harness, "git_commit", { message: "a\nb" })).toBe(true);
  expect(parses(harness, "git_commit", { message: "--amend" })).toBe(true);
  // A Persian zero-width non-joiner and a Hindi zero-width joiner are text,
  // not a refusal (Project Manager decision of 2026-12-14).
  expect(parses(harness, "git_commit", { message: "a\u200cb" })).toBe(true);
  expect(parses(harness, "git_commit", { message: "a\u200db" })).toBe(true);
  // A character that reorders text is refused: a message is the one text an
  // agent writes that a human reviewer reads without `displayText`.
  for (const reordering of [
    "\u202a",
    "\u202b",
    "\u202c",
    "\u202d",
    "\u202e",
    "\u2066",
    "\u2067",
    "\u2068",
    "\u2069",
    "\u200e",
    "\u200f",
  ]) {
    expect(
      parses(harness, "git_commit", { message: `fix: a${reordering}b` }),
    ).toBe(false);
  }
  // A message that a reader would see nothing of is refused, which `trim()`
  // alone does not catch: a zero-width character is no whitespace.
  expect(parses(harness, "git_commit", { message: "\u200b" })).toBe(false);
  expect(
    parses(harness, "git_commit", { message: " \u200c\u200d\ufeff\n" }),
  ).toBe(false);
  expect(parses(harness, "git_commit", { message: "\u200ba" })).toBe(true);
  expect(
    parses(harness, "git_commit", {
      message: "x".repeat(GIT_TOOL_LIMITS.maxMessageLength),
    }),
  ).toBe(true);
  expect(
    parses(harness, "git_commit", {
      message: "x".repeat(GIT_TOOL_LIMITS.maxMessageLength + 1),
    }),
  ).toBe(false);
  expect(parses(harness, "git_commit", { message: "m", paths: [] })).toBe(
    false,
  );
  expect(
    parses(harness, "git_commit", {
      message: "m",
      paths: Array.from(
        { length: GIT_TOOL_LIMITS.maxCommitPaths + 1 },
        (_value, index) => `f${String(index)}.ts`,
      ),
    }),
  ).toBe(false);
  expect(parses(harness, "git_commit", { message: "m", extra: 1 })).toBe(false);
  expect(parses(harness, "git_status", {})).toBe(true);
  expect(parses(harness, "git_status", { path: "." })).toBe(false);
  expect(parses(harness, "git_push", { force: true })).toBe(false);
  expect(parses(harness, "git_diff", { staged: "yes" })).toBe(false);
});

/**
 * Messages that attribute the commit to an AI, which the schema refuses
 * (Project Manager decision of 2026-12-16). The bypasses are here as well:
 * another case, extra spaces, another separator between a trailer's name and
 * its value, a look-alike letter of another script, an invisible character
 * (a default-ignorable letter or unassigned code point among them), a
 * character that shows as a blank, a diacritic, a full-width letter, a line
 * or a paragraph separator where a line feed would be, a trailer in a block
 * that is not the last one, and a value continued on an indented line.
 */
const ATTRIBUTING_MESSAGES: readonly string[] = [
  "chore: tidy\n\nCo-Authored-By: Claude <noreply@anthropic.com>",
  "chore: tidy\n\nCo-Authored-By: Claude Opus 5 <noreply@anthropic.com>",
  "chore: tidy\n\nCo-authored-by: Gemini <noreply@google.com>",
  "chore: tidy\n\nCo-Authored-By: <noreply@openai.com>",
  "chore: tidy\n\nSigned-off-by: Claude <noreply@anthropic.com>",
  "chore: tidy\n\nAssisted-by: GitHub Copilot",
  "chore: tidy\n\nAuthor: OpenAI Codex",
  "chore: tidy\n\nAuthored-by: GPT-5",
  "chore: tidy\n\nAI: Claude Code",
  "chore: tidy\n\nGenerated-with: Claude Code",
  "chore: tidy\n\n\u{1f916} Generated with [Claude Code](https://claude.com/claude-code)",
  "chore: tidy\n\nGenerated by ChatGPT",
  "chore: tidy\n\nGenerated using an LLM",
  "chore: tidy\n\nCreated by an AI.",
  "chore: tidy\n\nWritten with a large language model",
  "chore: tidy\n\nMade with artificial intelligence",
  // Every participle with every one of `by`, `with`, and `using`.
  "chore: tidy\n\nWritten using Claude Code",
  "chore: tidy\n\nMade using Claude",
  "chore: tidy\n\nAssisted with Claude Code",
  "chore: tidy\n\nAssisted using Claude Code",
  "chore: tidy\n\nCreated using Claude",
  // A model's name with the brand dropped, and another vendor's provider.
  "chore: tidy\n\nCo-Authored-By: Opus 5",
  "chore: tidy\n\nGenerated with Haiku 4.5",
  "chore: tidy\n\nCo-Authored-By: Sonnet 4.5",
  "chore: tidy\n\nCo-Authored-By: Cursor",
  "chore: tidy\n\nCo-Authored-By: Devin",
  "chore: tidy\n\nGenerated with Grok",
  "chore: tidy\n\nGenerated with Llama 4",
  "chore: tidy\n\nCo-Authored-By: Mistral",
  "chore: tidy\n\nCo-Authored-By: DeepSeek",
  "chore: tidy\n\nCo-Authored-By: Qwen",
  // A digit glued to a name is the name.
  "chore: tidy\n\nGenerated with GPT4",
  "chore: tidy\n\nGenerated with ChatGPT4",
  "chore: tidy\n\nCo-Authored-By: claude4",
  "chore: tidy\n\nCo-Authored-By: <noreply@anthropic2.com>",
  // A role alone on its line, with the name on the next plain line: Git
  // reads two lines, a person reading the log reads one trailer.
  "chore: tidy\n\nCo-Authored-By:\nClaude <noreply@anthropic.com>",
  "chore: tidy\n\nGenerated with:\n\nClaude Code",
  // The small-capital spelling, which reads as ASCII and decomposes to
  // nothing: CLAUDE and ANTHROPIC.
  "chore: tidy\n\nCo-Authored-By: \u1d04\u029f\u1d00\u1d1c\u1d05\u1d07",
  "chore: tidy\n\nCo-Authored-By: <noreply@\u1d00\u0274\u1d1b\u029c\u0280\u1d0f\u1d18\u026a\u1d04.com>",
  // The fold does not depend on the machine's locale: a Turkish dotless i
  // and a dotted capital I both read as `i`.
  "chore: tidy\n\nCo-Authored-By: Gem\u0131n\u0131",
  "chore: tidy\n\nCO-AUTHORED-BY: GEM\u0130N\u0130",
  "Generated with Claude Code: tidy the tools",
  "chore: tidy. Generated with Claude Code.",
  // The same trailer, written to get past the rule.
  "chore: tidy\n\nCO-AUTHORED-BY: CLAUDE <NOREPLY@ANTHROPIC.COM>",
  "chore: tidy\n\nCo-Authored-By  :  Claude",
  "chore: tidy\n\nCo-Authored-By= Claude",
  "chore: tidy\n\nCo_Authored_By Claude",
  "chore: tidy\n\nCoAuthoredBy: Claude",
  "chore: tidy\n\nco authored by claude",
  // A Cyrillic capital Es, then a whole word of Cyrillic letters.
  "chore: tidy\n\nCo-Authored-By: \u0421laude",
  "chore: tidy\n\nCo-Authored-By: \u0441l\u0430ud\u0435",
  // A zero-width space, a diacritic, and a full-width letter.
  "chore: tidy\n\nCo-Authored-By: Cl\u200baude",
  "chore: tidy\n\nCo-Authored-By: Cl\u00e0ud\u00e9",
  "chore: tidy\n\nCo-Authored-By: \uff23laude",
  // A default-ignorable code point that is no format character: the Hangul
  // fillers U+115F, U+1160, U+3164, and U+FFA0, which are letters to
  // Unicode, and U+2065 and U+E0080, which Unicode keeps unassigned. Each
  // splits the name, and the filler U+3164 splits the key as well.
  "chore: tidy\n\nCo-Authored-By: Cl\u115faude",
  "chore: tidy\n\nCo-Authored-By: Cl\u1160aude",
  "chore: tidy\n\nCo-Authored-By: Cl\u3164aude",
  "chore: tidy\n\nCo-Authored-By: Cl\uffa0aude",
  "chore: tidy\n\nCo-Authored-By: Cl\u2065aude",
  "chore: tidy\n\nCo-Authored-By: Cl\u{e0080}aude",
  "chore: tidy\n\nCo-Auth\u3164ored-By: Claude",
  // A line or a paragraph separator where a line feed would be, which a
  // viewer may break the line at, and a name behind a line separator on the
  // role's own line, which a terminal shows on that line.
  "fix: add the parser\u2029Generated with Claude Code",
  "chore: tidy\u2028Co-Authored-By: Claude",
  "chore: tidy\n\nCo-Authored-By: Jane\u2028Claude",
  // A role behind a line separator with its name on the next line that is
  // not blank, or on an indented line: the second reading takes both from
  // its own lines, which a line feed ends as well.
  "chore: tidy\u2028Co-Authored-By:\u2028Claude",
  "chore: tidy\u2028Co-Authored-By: Jane\u2028 Claude",
  "chore: tidy\u2028Co-Authored-By:\n\nClaude",
  // A character that shows as a blank but is neither whitespace nor
  // default-ignorable, read as a space: the Braille pattern blank U+2800 on
  // a line of its own between a role and its name, and the Egyptian
  // hieroglyph blanks U+13441 and U+13442, which are letters to Unicode,
  // before and after a name, between two names, before a key, and after a
  // role.
  "chore: tidy\n\nCo-Authored-By:\n\u2800\nClaude",
  "fix: x\n\nGenerated with\n\u2800\nClaude Code",
  "Co-Authored-By: \u{13441}Claude",
  "Co-Authored-By: Claude\u{13442}",
  "chore: tidy\n\nCo-Authored-By: Jane\u{13441}Claude",
  "\u{13441}Co-Authored-By: Claude",
  "Generated with\u{13441} Claude Code",
  // Not the last block of the message, and indented under its name.
  "chore: tidy\n\nCo-Authored-By: Claude\n\nThe body comes afterwards.",
  "chore: tidy\n\nCo-Authored-By:\n  Claude <noreply@anthropic.com>",
  "chore: tidy\n\n  Co-Authored-By: Claude",
  // Accepted collateral, and documented as such: a wrapped sentence whose
  // line begins with a role word and goes on to name an AI is refused too.
  // The message is the agent's own text and can be written again; a commit
  // in the log cannot. This very commit's first draft was refused for it.
  "chore: tidy\n\nThe schema refuses a message that gives the commit an\nauthor, a co-author, or a generator and names an AI as that author.",
];

/**
 * Messages that talk about this project's own work, which must pass: the
 * words are not the attribution. A provider's name in a subject or a body, a
 * co-author who is a person or a forge's bot, a role word in a sentence, a
 * role word behind a line separator with no AI named as its value, and a
 * character that shows as a blank beside a person's name are all ordinary
 * text.
 */
const PLAIN_MESSAGES: readonly string[] = [
  "feat(desktop): register the write and the Git tools of a run",
  "feat(desktop): the Claude adapter offers a tool",
  "docs(desktop): document the wired tools",
  "chore(tooling): report a byte order mark that is gone",
  "feat(agents): add the Codex provider to the connection list",
  "fix(git): refuse a message that names Claude as the commit's author",
  "docs: explain the prompt generated by the Claude adapter",
  "feat(api): add an AI provider column to the connections table",
  "fix(agents): read the stream that Anthropic's SDK returns\n\nThe Claude client names the model of the request, and the adapter\nreads the key from the environment.",
  "chore: tidy\n\nClaude's adapter reads the key from the environment.",
  "chore: tidy\n\nCo-Authored-By: Jane Doe <jane@example.com>",
  "chore(deps): bump a dependency\n\nCo-Authored-By: dependabot[bot] <support@github.com>",
  "chore: tidy\n\nAuthor of this change: Jane Doe",
  "chore: tidy\n\nAuthor: a maintainer who detailed the retail chain",
  "docs: say that the generator of the prompt is tested",
  // The boundaries ask for no letter and say nothing about a digit, so the
  // words that hold a name inside them must stay letter-adjacent.
  "chore: tidy\n\nAuthor: a maintainer who retailed the detailed chain",
  "fix(renderer): keep the cursor in the message box",
  // Line separators inside ordinary prose: the segment after the first
  // begins with a role word and names no AI there, and the AI named behind
  // the second is no value of that role, so a reading that took the next
  // segment, or the rest of the line, as the value would refuse it.
  "docs: describe the parser\u2028Written by hand\u2028Claude adapter untouched",
  // The same with a line feed in place of the second separator: the reading
  // that cuts a line at a line separator cuts it at a line feed as well, so
  // the AI named on the next line is no value of the role either.
  "docs: describe the parser\u2028Written by hand\nThe Claude adapter is untouched",
  // A character that shows as a blank, read as a space, with a person named
  // and no AI: on a line of its own between a role and the name, and before
  // a key and around the name.
  "chore: tidy\n\nCo-Authored-By:\n\u2800\nJane Doe <jane@example.com>",
  "chore: tidy\n\n\u{13441}Co-Authored-By: \u{13441}Jane Doe\u{13442}",
];

test("a message that attributes the commit to an AI does not parse, and one that only talks about the work does", () => {
  const harness = setup();
  for (const message of ATTRIBUTING_MESSAGES) {
    expect([message, parses(harness, "git_commit", { message })]).toEqual([
      message,
      false,
    ]);
  }
  for (const message of PLAIN_MESSAGES) {
    expect([message, parses(harness, "git_commit", { message })]).toEqual([
      message,
      true,
    ]);
  }
});

test("the attribution rule reads no text that UTF-8 cannot hold, and answers for any text at all", () => {
  const harness = setup();
  // The schema asks `isWellFormed()` before it asks the attribution rule, so
  // a message with a lone surrogate is refused for that and the rule never
  // reads it. The order is the protection; the rule answers rather than
  // throwing all the same, so that moving it cannot break a call.
  expect(
    parses(harness, "git_commit", {
      message: "a\ud800b\n\nCo-Authored-By: Claude",
    }),
  ).toBe(false);
  expect(parses(harness, "git_commit", { message: "a\ud800b" })).toBe(false);
  expect(attributesCommitToAi("a\ud800b")).toBe(false);
  expect(attributesCommitToAi("\ud800Co-Authored-By: Claude")).toBe(true);
  expect(attributesCommitToAi("")).toBe(false);
});

test("a long run of sentence ends parses in well under a second, and a role behind it is still refused", () => {
  const harness = setup();
  // 4,095 ellipses and a line separator: a message of the longest length,
  // which passes every rule and folds to 12,285 dots. The start of a role,
  // while it could run over a sentence end, read the run again from every
  // dot and held the main process for seconds; it takes milliseconds now,
  // and the bound lies far above those and far below the seconds.
  const message = `${"\u2026".repeat(4095)}\u2028`;
  expect(message.length).toBe(GIT_TOOL_LIMITS.maxMessageLength);
  // One parse first, so that the bound measures the rule and not the first
  // compilation of its patterns on a busy machine.
  expect(parses(harness, "git_commit", { message: "a\u2028b" })).toBe(true);
  const started = performance.now();
  expect(parses(harness, "git_commit", { message })).toBe(true);
  expect(performance.now() - started).toBeLessThan(1_000);
  expect(
    parses(harness, "git_commit", {
      message: `${"\u2026".repeat(4074)}\u2028Assisted-by: Claude`,
    }),
  ).toBe(false);
});

test("git_status answers the branch, the counts, and the changed paths, and leaves out a path that no tool could name", async () => {
  const harness = setup();
  harness.read.answer(
    "status",
    ok(
      porcelain([
        changed("M.", "src/a.ts"),
        changed(".M", ".env"),
        changed("M.", ".git/config"),
        `2 R. N... 100644 100644 100644 ${SHA} ${OTHER_SHA} R100 new.ts`,
        "old.ts",
        "? untracked.txt",
        "! ignored.txt",
        `u UU N... 100644 100644 100644 100644 ${SHA} ${SHA} ${SHA} both.ts`,
      ]),
    ),
  );
  const outcome = await call(harness, "git_status");
  expect(outcome).toEqual({
    ok: true,
    result: {
      branch: "main",
      detached: false,
      commit: SHA,
      upstream: "origin/main",
      ahead: 1,
      behind: 0,
      summary: { staged: 3, unstaged: 1, untracked: 1, conflicted: 1 },
      changes: [
        { path: "src/a.ts", index: "M", worktree: ".", renamedFrom: null },
        { path: "new.ts", index: "R", worktree: ".", renamedFrom: "old.ts" },
        { path: "untracked.txt", index: "?", worktree: "?", renamedFrom: null },
        { path: "both.ts", index: "U", worktree: "U", renamedFrom: null },
      ],
      // `.env` and `.git/config`; an ignored path is not a change.
      omitted: 2,
      truncated: false,
    },
  });
  // The status is read with the filter drivers of the repository turned off,
  // in the repository's own folder.
  const status = harness.read.call("status");
  expect(status.cwd).toBe(FOLDER);
  expect(status.args).toContain("--porcelain=v2");
  expect(status.args).toContain("--ignore-submodules=all");
});

test("git_status counts the changes it leaves out at the bound and says that it is truncated", async () => {
  const harness = setup();
  const many = Array.from(
    { length: GIT_TOOL_LIMITS.maxChanges + 2 },
    (_value, index) => changed("M.", `f${String(index)}.ts`),
  );
  harness.read.answer("status", ok(porcelain(many)));
  const outcome = await call(harness, "git_status");
  expect(outcome.ok).toBe(true);
  const result = (outcome as { result: { changes: unknown[] } }).result;
  expect(result.changes).toHaveLength(GIT_TOOL_LIMITS.maxChanges);
  expect(outcome).toMatchObject({
    result: { omitted: 0, truncated: true },
  });
});

test("a detached HEAD and a branch without an upstream are answered as such", async () => {
  const harness = setup();
  harness.read.answer(
    "status",
    ok(porcelain([], [`branch.oid ${SHA}`, "branch.head (detached)"])),
  );
  expect(await call(harness, "git_status")).toMatchObject({
    result: { branch: null, detached: true, upstream: null, behind: null },
  });
});

test("a repository folder that is not the folder the link recorded refuses every Git tool, and nothing runs", async () => {
  for (const name of Object.values(GIT_TOOL_NAMES)) {
    const harness = setup({}, { dev: "7", ino: "12" });
    const input = name === "git_commit" ? { message: "m" } : {};
    expect(await call(harness, name, input)).toEqual({
      ok: false,
      code: "path_refused",
      reason: "changed",
    });
    expect(harness.read.calls).toHaveLength(0);
    expect(harness.push.calls).toHaveLength(0);
  }
});

test("git_diff runs with every program of a diff turned off, and shows the working tree against the index by default", async () => {
  const harness = setup({ "/repo/src/a.ts": statOf() });
  harness.read.answer("--name-only", ok("src/a.ts\0"));
  harness.read.answer("-U3", (callArgs) =>
    callArgs.args.includes("--name-only") ? ok("src/a.ts\0") : ok("patch\n"),
  );
  const outcome = await call(harness, "git_diff");
  expect(outcome).toEqual({
    ok: true,
    result: {
      path: null,
      staged: false,
      patch: "patch\n",
      files: 1,
      omitted: 0,
      truncated: false,
    },
  });
  const patch = harness.read.calls.at(-1) as GitCall;
  expect(patch.args).toContain("--no-ext-diff");
  expect(patch.args).toContain("--no-textconv");
  expect(patch.args).toContain("--ignore-submodules=all");
  expect(patch.args).toContain("--submodule=short");
  // Every command of a diff takes its pathspecs literally, and runs with the
  // hooks off: a diff of the working tree writes the index when it finds a
  // file whose timestamp changed while its content did not, and Git runs
  // `post-index-change` for that.
  const diffs = harness.read.calls.filter((one) => one.args.includes("diff"));
  expect(diffs).toHaveLength(2);
  for (const entry of diffs) {
    expect(entry.args).toContain("--literal-pathspecs");
    expect(commandOf(entry).settings).toContain(HOOKS_OFF);
  }
  expect(patch.args).not.toContain("--staged");
  // The paths come after `--`, never as an option.
  expect(patch.args.slice(patch.args.indexOf("--"))).toEqual([
    "--",
    "src/a.ts",
  ]);
  expect(patch.limits.maxBytes).toBe(GIT_TOOL_LIMITS.maxDiffBytes);
});

test("git_diff shows the staged changes when asked, and narrows to one path", async () => {
  const harness = setup({ "/repo/src/a.ts": statOf() });
  harness.read.answer("--name-only", ok("src/a.ts\0"));
  harness.read.answer("-U3", (callArgs) =>
    callArgs.args.includes("--name-only") ? ok("src/a.ts\0") : ok("staged\n"),
  );
  expect(
    await call(harness, "git_diff", { staged: true, path: "src/a.ts" }),
  ).toMatchObject({
    ok: true,
    result: { path: "src/a.ts", staged: true, patch: "staged\n" },
  });
  for (const entry of harness.read.calls.filter((one) =>
    one.args.includes("diff"),
  )) {
    expect(entry.args).toContain("--staged");
  }
});

test("git_diff refuses a path that the lexical rules refuse, with the rules' reason, and runs nothing", async () => {
  const harness = setup();
  expect(await call(harness, "git_diff", { path: ".git/config" })).toEqual({
    ok: false,
    code: "path_refused",
    reason: "git",
  });
  expect(await call(harness, "git_diff", { path: "../outside" })).toEqual({
    ok: false,
    code: "path_refused",
    reason: "dot_dot",
  });
  expect(await call(harness, "git_diff", { path: ".env" })).toEqual({
    ok: false,
    code: "path_refused",
    reason: "secret_path",
  });
  expect(harness.read.calls).toHaveLength(0);
});

test("git_diff leaves out a secret path, a hard link, a file on another device, and a link, and counts them", async () => {
  const harness = setup({
    "/repo/src/a.ts": statOf(),
    "/repo/linked.ts": statOf({ nlink: 2n }),
    "/repo/mounted.ts": statOf({ dev: 8n }),
    "/repo/pointer.ts": statOf({ kind: "link" }),
    "/repo/gone.ts": statOf(),
  });
  harness.read.answer(
    "--name-only",
    ok(".env\0src/a.ts\0linked.ts\0mounted.ts\0pointer.ts\0deleted.ts\0"),
  );
  const outcome = await call(harness, "git_diff");
  expect(outcome).toMatchObject({
    ok: true,
    // A deleted path has no file left to check, so it stays.
    result: { files: 2, omitted: 4, truncated: false },
  });
  const patch = harness.read.calls.at(-1) as GitCall;
  expect(patch.args.slice(patch.args.indexOf("--"))).toEqual([
    "--",
    "src/a.ts",
    "deleted.ts",
  ]);
});

test("git_diff leaves out a path when something below it is left out, since Git takes a path as everything below it", async () => {
  for (const [names, paths, omitted] of [
    // One of the two replaced the other, so both are changes.
    ["conf\0conf/.env\0conf/x\0b.ts\0", ["conf/x", "b.ts"], 2],
    ["a\0a/b\0a/b/.env\0a/bc\0", ["a/bc"], 3],
    ["conf\0conf/linked.ts\0", [], 2],
    ["conf\0conf/x\0config/.env\0", ["conf", "conf/x"], 1],
    // A conflicted path is listed twice.
    ["b.ts\0b.ts\0.env\0.env\0", ["b.ts"], 1],
  ] as const) {
    const harness = setup({ "/repo/conf/linked.ts": statOf({ nlink: 2n }) });
    harness.read.answer("--name-only", ok(names));
    expect(await call(harness, "git_diff", { staged: true })).toMatchObject({
      ok: true,
      result: { files: paths.length, omitted },
    });
    const [first, second] = harness.read.calls.filter((one) =>
      one.args.includes("--no-ext-diff"),
    ) as GitCall[];
    expect(first?.args).toContain("--no-renames");
    expect(second?.args.slice(second.args.indexOf("--") + 1) ?? []).toEqual(
      paths,
    );
  }
});

test("git_diff leaves out a path above a refused name that is longer than a tool takes", async () => {
  // Each of these names has thousands of folders, and `a` is above them all.
  const names = Array.from(
    { length: 60 },
    (_, index) => `a/${String(index)}${"/b".repeat(8000)}/.env`,
  );
  const harness = setup();
  harness.read.answer("--name-only", ok(["a", ...names, ""].join("\0")));
  expect(await call(harness, "git_diff", { staged: true })).toMatchObject({
    ok: true,
    result: { files: 0, omitted: names.length + 1 },
  });
});

test("git_diff leaves out a path when the bound of the pathspec cut something below it away", async () => {
  const many = Array.from(
    { length: GIT_TOOL_LIMITS.maxDiffPaths - 1 },
    (_, index) => `f${String(index)}`,
  );
  const harness = setup();
  harness.read.answer(
    "--name-only",
    ok([...many, "conf", "conf/x", ""].join("\0")),
  );
  expect(await call(harness, "git_diff", { staged: true })).toMatchObject({
    ok: true,
    result: { files: many.length, omitted: 0, truncated: true },
  });
  expect((harness.read.calls.at(-1) as GitCall).args).not.toContain("conf");
});

/** The stats of a file at `/repo/dir/sub/a.ts`, one folder of which is this. */
function behind(folder: ToolFileStat | Error, at = "/repo/dir") {
  return {
    "/repo/dir": statOf({ kind: "directory" }),
    "/repo/dir/sub": statOf({ kind: "directory" }),
    "/repo/dir/sub/a.ts": statOf(),
    [at]: folder,
  };
}

const NOT_OF_THE_REPOSITORY = [
  [statOf({ kind: "link" }), { code: "path_refused", reason: "alias" }],
  [
    statOf({ kind: "directory", dev: 8n }),
    { code: "path_refused", reason: "other_device" },
  ],
  [
    Object.assign(new Error("denied"), { code: "EACCES" }),
    { code: "read_failed" },
  ],
] as const;

test("git_diff leaves out a path that no folder of the repository leads to, and counts it", async () => {
  for (const [dir] of NOT_OF_THE_REPOSITORY) {
    const harness = setup({ ...behind(dir), "/repo/b.ts": statOf() });
    // The deleted file is below the link too, so nothing says it is gone.
    harness.read.answer(
      "--name-only",
      ok("dir/sub/a.ts\0dir/deleted.ts\0b.ts\0"),
    );
    expect(await call(harness, "git_diff")).toMatchObject({
      ok: true,
      result: { files: 1, omitted: 2 },
    });
    const patch = harness.read.calls.at(-1) as GitCall;
    expect(patch.args.slice(patch.args.indexOf("--"))).toEqual(["--", "b.ts"]);
  }
});

test("git_commit refuses a tracked path that no folder of the repository leads to, and writes nothing", async () => {
  for (const [dir, refusal] of NOT_OF_THE_REPOSITORY) {
    const harness = setup({ ...behind(dir), "/repo/b.ts": statOf() });
    readyToCommit(harness, [
      changed(".M", "b.ts"),
      changed(".M", "dir/sub/a.ts"),
    ]);
    expect(
      await call(harness, "git_commit", {
        message: "m",
        paths: ["b.ts", "dir/sub/a.ts"],
      }),
    ).toEqual({ ok: false, ...refusal });
    const ran = harness.read.calls.map((one) => commandOf(one).name);
    for (const writes of ["add", "commit", "reset"]) {
      expect(ran).not.toContain(writes);
    }
  }

  // The folder of the repository itself, and a folder that is gone.
  for (const stats of [behind(statOf({ kind: "directory" })), {}]) {
    const harness = setup(stats);
    readyToCommit(harness, [changed(".M", "dir/sub/a.ts")]);
    expect(
      await call(harness, "git_commit", {
        message: "m",
        paths: ["dir/sub/a.ts"],
      }),
    ).toMatchObject({ ok: true });
  }
});

test("a diff and a commit hold every folder above a tracked path to its real path, and take another case of it", async () => {
  const real = statOf({ kind: "directory" });
  for (const [stats, reals, allowed] of [
    // The link is not the first folder.
    [behind(statOf({ kind: "link" }), "/repo/dir/sub"), {}, false],
    // A junction to a volume's GUID path is a folder for Node.js.
    [behind(real), { "/repo/dir": "/outside" }, false],
    [behind(real), { "/repo/dir/sub": "/repo/other" }, false],
    [
      behind(real),
      { "/repo/dir": "/repo/Dir", "/repo/dir/sub": "/repo/Dir/SUB" },
      true,
    ],
  ] as const) {
    const diff = setup(stats, IDENTITY, reals);
    diff.read.answer("--name-only", ok("dir/sub/a.ts\0"));
    expect(await call(diff, "git_diff")).toMatchObject({
      ok: true,
      result: allowed ? { files: 1, omitted: 0 } : { files: 0, omitted: 1 },
    });

    const commit = setup(stats, IDENTITY, reals);
    readyToCommit(commit, [changed(".M", "dir/sub/a.ts")]);
    expect(
      await call(commit, "git_commit", {
        message: "m",
        paths: ["dir/sub/a.ts"],
      }),
    ).toMatchObject(
      allowed
        ? { ok: true }
        : { ok: false, code: "path_refused", reason: "alias" },
    );
  }
});

test("a diff takes a folder that the file system names in the other Unicode form", async () => {
  const composed = String.fromCodePoint(0xe9);
  const folder = `/repo/${composed}`;
  const harness = setup(
    {
      [folder]: statOf({ kind: "directory" }),
      [`${folder}/a.ts`]: statOf(),
    },
    IDENTITY,
    { [folder]: folder.normalize("NFD") },
  );
  harness.read.answer("--name-only", ok(`${composed}/a.ts\0`));
  expect(await call(harness, "git_diff")).toMatchObject({
    ok: true,
    result: { files: 1, omitted: 0 },
  });
});

test("git_diff answers nothing to show without running a patch command", async () => {
  const harness = setup();
  harness.read.answer("--name-only", ok(""));
  expect(await call(harness, "git_diff")).toMatchObject({
    ok: true,
    result: { patch: "", files: 0, omitted: 0, truncated: false },
  });
  expect(
    harness.read.calls.filter((one) => one.args.includes("diff")),
  ).toHaveLength(1);
});

test("a diff larger than the bound is refused with the size code, since the command was killed", async () => {
  const harness = setup({ "/repo/src/a.ts": statOf() });
  harness.read.answer("--name-only", ok("src/a.ts\0"));
  harness.read.answer("-U3", (callArgs) =>
    callArgs.args.includes("--name-only")
      ? ok("src/a.ts\0")
      : broke("too-large"),
  );
  expect(await call(harness, "git_diff")).toEqual({
    ok: false,
    code: "answer_too_large",
  });
});

test("a diff over more paths than the bound covers the first of them and says that it is truncated", async () => {
  const stats: Record<string, ToolFileStat> = {};
  const names: string[] = [];
  for (let index = 0; index < GIT_TOOL_LIMITS.maxDiffPaths + 3; index += 1) {
    const name = `f${String(index)}.ts`;
    names.push(name);
    stats[`/repo/${name}`] = statOf();
  }
  const harness = setup(stats);
  harness.read.answer("--name-only", ok(names.map((n) => `${n}\0`).join("")));
  expect(await call(harness, "git_diff")).toMatchObject({
    ok: true,
    result: {
      files: GIT_TOOL_LIMITS.maxDiffPaths,
      omitted: 0,
      truncated: true,
    },
  });
});

test("git_commit refuses a repository without the identity Git would use, and never sets one", async () => {
  // `git var` answers the identity Git would really write, from `author.*`
  // and `committer.*` as well as `user.*`, and exits non-zero rather than
  // answer one it guessed from the machine's user and host name.
  for (const missing of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"]) {
    const harness = setup();
    harness.read.answer("var", (callArgs) =>
      callArgs.args.includes(missing)
        ? exited(128, "fatal: unable to auto-detect email address")
        : ok(IDENT),
    );
    harness.read.answer("--get", ok("set\0"));
    expect(await call(harness, "git_commit", { message: "feat: x" })).toEqual({
      ok: false,
      code: "git_failed",
      reason: "no_identity",
    });
    // Nothing was committed, and no identity was passed to Git.
    expect(harness.read.calls.some((one) => one.args.includes("commit"))).toBe(
      false,
    );
    for (const one of harness.read.calls) {
      expect(one.args.join(" ")).not.toContain("user.name=");
      expect(one.args.join(" ")).not.toContain("user.email=");
    }
  }
});

/** The identity that `git var` writes in a test repository. Nobody's own. */
const IDENT = "Repository Tester <repository-tester@example.invalid> 1 +0000\n";

/** Answers an identity and a status with one staged path. */
function readyToCommit(
  harness: Harness,
  records: readonly string[] = [changed("M.", "a.ts")],
) {
  harness.read.answer("var", ok(IDENT));
  harness.read.answer("--get", ok("set\0"));
  harness.read.answer("status", ok(porcelain(records)));
  harness.read.answer("--verify", ok(`${SHA}\n`));
  harness.read.answer("symbolic-ref", ok("refs/heads/main\n"));
}

test("git_commit commits what is staged with the hooks off, never amends, never signs, and never names an author", async () => {
  const harness = setup();
  readyToCommit(harness);
  expect(await call(harness, "git_commit", { message: "feat: add a" })).toEqual(
    {
      ok: true,
      result: { commit: SHA, branch: "main", paths: null },
    },
  );
  const commit = harness.read.call("commit");
  expect(commit.cwd).toBe(FOLDER);
  expect(commit.args).toEqual([
    "--literal-pathspecs",
    "-c",
    `core.hooksPath=/repo/.git/${NO_HOOKS_FOLDER}-uuid`,
    "-c",
    "user.useConfigOnly=true",
    "-c",
    "maintenance.auto=false",
    "-c",
    "gc.auto=0",
    "commit",
    "--no-verify",
    "--no-gpg-sign",
    "--quiet",
    "--cleanup=whitespace",
    "-m",
    "feat: add a",
  ]);
  const everything = harness.read.calls.flatMap((one) => one.args);
  expect(everything).not.toContain("--amend");
  expect(everything).not.toContain("--author");
  expect(everything).not.toContain("add");
  expect(everything).not.toContain("-S");
  expect(everything).not.toContain("--gpg-sign");
});

test("git_commit commits the named paths after `--`, and what is staged for another path stays staged", async () => {
  const harness = setup();
  readyToCommit(harness, [changed(".M", "src/a.ts"), changed(".M", "b.ts")]);
  expect(
    await call(harness, "git_commit", {
      message: "fix: two",
      paths: ["src/a.ts", "b.ts"],
    }),
  ).toEqual({
    ok: true,
    result: { commit: SHA, branch: "main", paths: ["src/a.ts", "b.ts"] },
  });
  const commit = harness.read.call("commit");
  expect(commit.args).toContain("--only");
  expect(commit.args.slice(commit.args.indexOf("--"))).toEqual([
    "--",
    "src/a.ts",
    "b.ts",
  ]);
});

test("git_commit refuses when nothing is staged, and when no named path changed, and stages nothing", async () => {
  const empty = setup();
  readyToCommit(empty, []);
  expect(await call(empty, "git_commit", { message: "chore: none" })).toEqual({
    ok: false,
    code: "git_failed",
    reason: "nothing_staged",
  });
  expect(empty.read.calls.some((one) => one.args.includes("commit"))).toBe(
    false,
  );

  const unstaged = setup();
  readyToCommit(unstaged, [changed(".M", "a.ts")]);
  expect(
    await call(unstaged, "git_commit", { message: "chore: unstaged" }),
  ).toMatchObject({ ok: false, reason: "nothing_staged" });

  const other = setup();
  readyToCommit(other, [changed("M.", "a.ts")]);
  expect(
    await call(other, "git_commit", { message: "chore: x", paths: ["b.ts"] }),
  ).toMatchObject({ ok: false, reason: "nothing_staged" });
});

test("git_commit commits a file that Git does not track yet: only its name goes into the index, and only for the paths the call named", async () => {
  const harness = setup({
    "/repo/fresh.ts": statOf(),
    "/repo/untouched.ts": statOf(),
  });
  // Another new file that the call does not name: nothing of it may reach
  // the index or the commit.
  readyToCommit(harness, [
    "? fresh.ts",
    "? untouched.ts",
    changed(".M", "other.ts"),
  ]);
  expect(
    await call(harness, "git_commit", {
      message: "feat: fresh",
      paths: ["fresh.ts"],
    }),
  ).toEqual({
    ok: true,
    result: { commit: SHA, branch: "main", paths: ["fresh.ts"] },
  });
  // The one `git add` these tools run: the name of the new file and nothing
  // of its content, over the paths of this call alone, with the hooks off.
  const add = harness.read.call("add");
  expect(add.cwd).toBe(FOLDER);
  expect(add.args).toEqual([
    "--literal-pathspecs",
    "-c",
    `core.hooksPath=/repo/.git/${NO_HOOKS_FOLDER}-uuid`,
    "add",
    "--intent-to-add",
    "--",
    "fresh.ts",
  ]);
  // The index is not put back once the commit is made: Git filled the entry
  // with what was committed, and that is where it stays.
  expect(harness.read.calls.some((one) => one.args.includes("reset"))).toBe(
    false,
  );
  // The commit still covers the named path only.
  const commit = harness.read.call("commit");
  expect(commit.args).toContain("--only");
  expect(commit.args.slice(commit.args.indexOf("--"))).toEqual([
    "--",
    "fresh.ts",
  ]);
  // The add runs after the identity check and immediately before the commit.
  const order = harness.read.calls.map((one) =>
    one.args.includes("add")
      ? "add"
      : one.args.includes("commit")
        ? "commit"
        : one.args.includes("var")
          ? "var"
          : "other",
  );
  expect(order.indexOf("add")).toBe(order.indexOf("commit") - 1);
  expect(order.indexOf("var")).toBeLessThan(order.indexOf("add"));
});

test("git_commit commits a new file and a changed one together, and names only the new one to the index", async () => {
  const harness = setup({ "/repo/src/fresh.ts": statOf() });
  readyToCommit(harness, ["? src/fresh.ts", changed(".M", "b.ts")]);
  expect(
    await call(harness, "git_commit", {
      message: "feat: both",
      paths: ["src/fresh.ts", "b.ts"],
    }),
  ).toMatchObject({
    ok: true,
    result: { paths: ["src/fresh.ts", "b.ts"] },
  });
  expect(harness.read.call("add").args.slice(-2)).toEqual([
    "--",
    "src/fresh.ts",
  ]);
  const commit = harness.read.call("commit");
  expect(commit.args.slice(commit.args.indexOf("--"))).toEqual([
    "--",
    "src/fresh.ts",
    "b.ts",
  ]);
});

test("git_commit commits a new file that the status collapsed into its folder", async () => {
  const harness = setup({ "/repo/new/deep/fresh.ts": statOf() });
  readyToCommit(harness, ["? new/"]);
  expect(
    await call(harness, "git_commit", {
      message: "feat: deep",
      paths: ["new/deep/fresh.ts"],
    }),
  ).toMatchObject({ ok: true, result: { paths: ["new/deep/fresh.ts"] } });
  expect(harness.read.call("add").args.slice(-2)).toEqual([
    "--",
    "new/deep/fresh.ts",
  ]);
  // A path beside that folder is no change of this repository.
  const other = setup({ "/repo/newer/fresh.ts": statOf() });
  readyToCommit(other, ["? new/"]);
  expect(
    await call(other, "git_commit", {
      message: "feat: beside",
      paths: ["newer/fresh.ts"],
    }),
  ).toEqual({ ok: false, code: "git_failed", reason: "nothing_staged" });
});

test("git_commit refuses a new file of the write deny list, and reads nothing before it does", async () => {
  for (const named of [
    ".husky/pre-commit",
    ".github/workflows/ci.yml",
    "scripts/build.mjs",
    "packages/app/eslint.config.mjs",
  ]) {
    const harness = setup({ [`/repo/${named}`]: statOf() });
    readyToCommit(harness, [`? ${named}`]);
    expect(
      await call(harness, "git_commit", {
        message: "chore: x",
        paths: [named],
      }),
      named,
    ).toEqual({ ok: false, code: "path_denied" });
    // Nothing was added to the index, and nothing was committed.
    expect(harness.read.calls.some((one) => one.args.includes("add"))).toBe(
      false,
    );
    expect(harness.read.calls.some((one) => one.args.includes("commit"))).toBe(
      false,
    );
  }
});

test("git_commit refuses a new file that the path rules refuse, whether or not it is there", async () => {
  const harness = setup({ "/repo/.env": statOf() });
  readyToCommit(harness, ["? .env"]);
  expect(
    await call(harness, "git_commit", { message: "chore: x", paths: [".env"] }),
  ).toEqual({ ok: false, code: "path_refused", reason: "secret_path" });
  // The lexical rules run before anything is read or run.
  expect(harness.read.calls).toHaveLength(0);
});

test("git_commit refuses a new file that is not a regular file of this repository", async () => {
  const cases: readonly (readonly [
    string,
    Partial<ToolFileStat> | null,
    ToolRunOutcome,
  ])[] = [
    [
      "a link",
      { kind: "link" },
      { ok: false, code: "path_refused", reason: "alias" },
    ],
    [
      "a hard-linked file",
      { nlink: 2n },
      { ok: false, code: "path_refused", reason: "hard_link" },
    ],
    [
      "a file on another device",
      { dev: 9n },
      { ok: false, code: "path_refused", reason: "other_device" },
    ],
    [
      "a folder",
      { kind: "directory" },
      { ok: false, code: "git_failed", reason: "nothing_staged" },
    ],
    [
      "nothing",
      null,
      { ok: false, code: "git_failed", reason: "nothing_staged" },
    ],
  ];
  for (const [what, stat, expected] of cases) {
    const harness = setup(
      stat === null ? {} : { "/repo/fresh.ts": statOf(stat) },
    );
    readyToCommit(harness, ["? fresh.ts"]);
    expect(
      await call(harness, "git_commit", {
        message: "feat: fresh",
        paths: ["fresh.ts"],
      }),
      what,
    ).toEqual(expected);
    expect(
      harness.read.calls.some((one) => one.args.includes("add")),
      what,
    ).toBe(false);
  }
});

test("git_commit refuses a new file whose folder above it is reached through a link, and one whose own name is spelled otherwise", async () => {
  // The real path of the folder above the file is not that folder: a link, a
  // junction, or a name in another case on the way to it.
  const above = setup({ "/repo/new/fresh.ts": statOf() }, IDENTITY, {
    "/repo/new": "/repo/elsewhere",
  });
  readyToCommit(above, ["? new/"]);
  expect(
    await call(above, "git_commit", {
      message: "feat: linked",
      paths: ["new/fresh.ts"],
    }),
  ).toEqual({ ok: false, code: "path_refused", reason: "alias" });
  expect(above.read.calls.some((one) => one.args.includes("add"))).toBe(false);

  // The file is there, but under a name of another spelling: a short name, or
  // another case on a file system that folds case.
  const leaf = setup({ "/repo/new/Fresh.ts": statOf() }, IDENTITY, {
    "/repo/new/Fresh.ts": "/repo/new/fresh.ts",
  });
  readyToCommit(leaf, ["? new/"]);
  expect(
    await call(leaf, "git_commit", {
      message: "feat: spelled otherwise",
      paths: ["new/Fresh.ts"],
    }),
  ).toEqual({ ok: false, code: "path_refused", reason: "alias" });
  expect(leaf.read.calls.some((one) => one.args.includes("add"))).toBe(false);
});

test("git_commit refuses a new file that Git tracks paths under, and asks Git itself", async () => {
  // A tracked folder that was deleted and replaced by a file of its name:
  // `git add` would replace the entries under it and the commit would record
  // their deletion, so one named path would commit a whole folder away.
  const harness = setup({ "/repo/lib": statOf() });
  // Here no change of the status lists the entries (`assume-unchanged`).
  readyToCommit(harness, ["? lib"]);
  harness.read.answer("ls-files", ok("lib/a.ts\0lib/b.ts\0"));
  expect(
    await call(harness, "git_commit", { message: "feat: lib", paths: ["lib"] }),
  ).toEqual({ ok: false, code: "git_failed", reason: "not_tracked" });
  // Git's own index is asked, not the status, so an entry that no change
  // lists (`assume-unchanged`, `skip-worktree`) counts as well.
  const listed = harness.read.call("ls-files");
  expect(listed.args).toEqual([
    "--literal-pathspecs",
    "ls-files",
    "-z",
    "--cached",
    "--",
    "lib/",
  ]);
  expect(harness.read.calls.some((one) => one.args.includes("add"))).toBe(
    false,
  );
  expect(harness.read.calls.some((one) => one.args.includes("commit"))).toBe(
    false,
  );

  // A listing that could not be read refuses the commit as well.
  const unread = setup({ "/repo/lib": statOf() });
  readyToCommit(unread, ["? lib"]);
  unread.read.answer("ls-files", broke("too-large"));
  expect(
    await call(unread, "git_commit", { message: "feat: lib", paths: ["lib"] }),
  ).toMatchObject({ ok: false, code: "answer_too_large" });
  expect(unread.read.calls.some((one) => one.args.includes("add"))).toBe(false);
});

test("git_commit refuses a path when a change above or below it is not named", async () => {
  for (const [records, paths, allowed] of [
    // A file replaced a folder, and both are staged.
    [["A. conf", "D. conf/x", "D. conf/.env"], ["conf"], false],
    [["A. conf", "D. conf/x", "D. conf/.env"], ["conf", "conf/x"], false],
    [["A. conf", "D. conf/x"], ["conf", "conf/x"], true],
    // A folder replaced a file.
    [["D. conf", "A. conf/sub/x"], ["conf/sub/x"], false],
    [["D. conf", "A. conf/sub/x"], ["conf"], false],
    // Nothing lies at the path, so its commit touches nothing above it.
    [["A. conf", "D. conf/x", "D. conf/y"], ["conf/x"], true],
    // A name that only begins alike is another path.
    [["M. conf", "M. conf.ts", "M. config/x"], ["conf"], true],
  ] as const) {
    const harness = setup({ "/repo/conf/sub/x": statOf() });
    readyToCommit(
      harness,
      records.map((record) => changed(record.slice(0, 2), record.slice(3))),
    );
    expect(await call(harness, "git_commit", { message: "m", paths })).toEqual(
      allowed
        ? expect.objectContaining({ ok: true })
        : { ok: false, code: "git_failed", reason: "not_tracked" },
    );
    expect(harness.read.calls.some((one) => one.args.includes("commit"))).toBe(
      allowed,
    );
  }

  // A submodule is in no change of the status, only in the staged changes.
  for (const [record, submodule, named] of [
    ["A. lib/x", "lib", "lib/x"],
    ["A. lib", "lib/sub", "lib"],
  ] as const) {
    const harness = setup({ "/repo/lib/x": statOf() });
    readyToCommit(harness, [changed(record.slice(0, 2), record.slice(3))]);
    harness.read.answer("--staged", ok(`${named}\0${submodule}\0`));
    expect(
      await call(harness, "git_commit", { message: "m", paths: [named] }),
    ).toEqual({ ok: false, code: "git_failed", reason: "not_tracked" });
    const { args } = harness.read.call("--staged");
    expect(args.lastIndexOf("--ignore-submodules=none")).toBeGreaterThan(
      args.lastIndexOf("--ignore-submodules=all"),
    );
  }
  const unread = setup();
  readyToCommit(unread);
  unread.read.answer("--staged", broke("too-large"));
  expect(
    await call(unread, "git_commit", { message: "m", paths: ["a.ts"] }),
  ).toMatchObject({ ok: false, code: "answer_too_large" });
  // It may list as much as the status before it.
  expect(unread.read.call("--staged").limits).toEqual(
    unread.read.call("status").limits,
  );

  // The new file of a folder that replaced a file whose deletion is staged,
  // and the old name of a rename.
  for (const records of [
    [changed("D.", "conf"), "? conf/"],
    [
      `2 R. N... 100644 100644 100644 ${SHA} ${SHA} R100 new.ts\0conf`,
      "? conf/",
    ],
  ]) {
    const harness = setup({ "/repo/conf/x": statOf() });
    readyToCommit(harness, records);
    expect(
      await call(harness, "git_commit", { message: "m", paths: ["conf/x"] }),
    ).toEqual({ ok: false, code: "git_failed", reason: "not_tracked" });
  }
});

test("a commit that failed while HEAD moved puts the index back as well, without reading which commit it was", async () => {
  // Either this commit was written and the command was killed afterwards, or
  // another window's commit landed in that instant; both are answered as this
  // commit, as before, and neither is read, because the index is put back to
  // what `HEAD` holds for the named paths in both states. What `HEAD` holds
  // is a committed file where a commit holds the path and nothing where none
  // does, so nothing is staged for those paths either way.
  const harness = setup({ "/repo/fresh.ts": statOf() });
  let reads = 0;
  harness.read.answer("--verify", () => {
    reads += 1;
    return ok(`${reads === 1 ? SHA : OTHER_SHA}\n`);
  });
  readyToCommit(harness, ["? fresh.ts"]);
  harness.read.answer("commit", exited(1, "fatal: something"));
  expect(
    await call(harness, "git_commit", {
      message: "feat: fresh",
      paths: ["fresh.ts"],
    }),
  ).toMatchObject({ ok: true, result: { commit: OTHER_SHA } });
  expect(harness.read.call("reset").args).toEqual([
    "--literal-pathspecs",
    "-c",
    `core.hooksPath=/repo/.git/${NO_HOOKS_FOLDER}-uuid`,
    "reset",
    "-q",
    "HEAD",
    "--",
    "fresh.ts",
  ]);
  // Nothing asks which commit `HEAD` holds, or what it holds: `HEAD` itself
  // is the measure, and the one command reads and writes it.
  const asked = harness.read.calls.flatMap((one) => one.args);
  expect(asked).not.toContain("ls-tree");
  expect(asked).not.toContain("diff-index");
  // A commit that was made answers itself and puts nothing back.
  const made = setup({ "/repo/fresh.ts": statOf() });
  readyToCommit(made, ["? fresh.ts"]);
  expect(
    await call(made, "git_commit", {
      message: "feat: fresh",
      paths: ["fresh.ts"],
    }),
  ).toMatchObject({ ok: true });
  expect(made.read.calls.some((one) => one.args.includes("reset"))).toBe(false);
});

test("git_commit refuses a name that the status lists as a change and as an untracked file", async () => {
  const harness = setup({ "/repo/a.ts": statOf() });
  // A staged deletion of a file that is there again: Git tracks no such
  // path, and an entry of the name would commit it back as HEAD holds it.
  readyToCommit(harness, [changed("D.", "a.ts"), "? a.ts"]);
  expect(
    await call(harness, "git_commit", { message: "chore: x", paths: ["a.ts"] }),
  ).toEqual({ ok: false, code: "git_failed", reason: "not_tracked" });
  expect(harness.read.calls.some((one) => one.args.includes("add"))).toBe(
    false,
  );
  expect(harness.read.calls.some((one) => one.args.includes("commit"))).toBe(
    false,
  );
});

test("every command that turns the hooks off names a folder of its own, so none can be there before it", async () => {
  let made = 0;
  const harness = setup({ "/repo/fresh.ts": statOf() }, IDENTITY, {}, () => {
    made += 1;
    return `uuid-${String(made)}`;
  });
  readyToCommit(harness, ["? fresh.ts"]);
  harness.read.answer("commit", exited(1, "fatal: something"));
  await call(harness, "git_commit", {
    message: "feat: fresh",
    paths: ["fresh.ts"],
  });
  const folders = harness.read.calls.flatMap((one) =>
    commandOf(one)
      .settings.filter((setting) => setting.startsWith("core.hooksPath="))
      .map((setting) => [commandOf(one).name, setting]),
  );
  const folder = `core.hooksPath=/repo/.git/${NO_HOOKS_FOLDER}`;
  expect(folders).toEqual([
    ["diff", `${folder}-uuid-1`],
    ["add", `${folder}-uuid-2`],
    ["commit", `${folder}-uuid-3`],
    ["reset", `${folder}-uuid-4`],
  ]);

  // Without a source of its own, the tools take a random UUID each time.
  const random = setup({ "/repo/fresh.ts": statOf() }, IDENTITY, {}, null);
  readyToCommit(random, ["? fresh.ts"]);
  await call(random, "git_commit", {
    message: "feat: fresh",
    paths: ["fresh.ts"],
  });
  const names = random.read.calls.flatMap((one) =>
    commandOf(one).settings.filter((setting) => setting.startsWith(folder)),
  );
  expect(names).toHaveLength(3);
  expect(new Set(names).size).toBe(3);
  for (const name of names) {
    expect(name.slice(folder.length)).toMatch(
      /^-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u,
    );
  }
});

// Git 2.54 and later run hooks that the configuration defines, which
// `core.hooksPath` does not turn off.

/** The settings of three hooks of a configuration, as Git lists them. */
const HOOK_NAMES = Object.freeze([
  "hook.Lint.command",
  "hook.Lint.event",
  "hook.a b.c.event",
  "hook..command",
  // No hook of a name of its own.
  "hook.jobs",
  "hooks.other.command",
]);
/** The settings that turn those hooks off. */
const CONFIGURED_OFF = Object.freeze([
  "hook.Lint.enabled=false",
  "hook.a b.c.enabled=false",
  "hook..enabled=false",
]);

test("every command that is passed `core.hooksPath` turns off each hook of the configuration by its name as well", async () => {
  const hooksOffIn = (calls: readonly GitCall[]) =>
    calls
      .map(commandOf)
      .filter(({ settings }) => settings.includes(HOOKS_OFF))
      .map(({ name, settings }) => [
        name,
        settings.filter((setting) => setting.startsWith("hook.")),
      ]);
  const listed = ok(HOOK_NAMES.map((name) => `${name}\0`).join(""));

  const commit = setup({ "/repo/fresh.ts": statOf() });
  commit.read.answer("--get-regexp", listed);
  readyToCommit(commit, ["? fresh.ts"]);
  commit.read.answer("commit", exited(1, "fatal: something"));
  await call(commit, "git_commit", { message: "feat: x", paths: ["fresh.ts"] });
  expect(hooksOffIn(commit.read.calls)).toEqual([
    ["diff", CONFIGURED_OFF],
    ["add", CONFIGURED_OFF],
    ["commit", CONFIGURED_OFF],
    ["reset", CONFIGURED_OFF],
  ]);

  const diff = setup({ "/repo/a.ts": statOf() });
  diff.read.answer("--get-regexp", listed);
  diff.read.answer("--name-only", ok("a.ts\0"));
  expect(await call(diff, "git_diff")).toMatchObject({ ok: true });
  expect(hooksOffIn(diff.read.calls)).toEqual([
    ["diff", CONFIGURED_OFF],
    ["diff", CONFIGURED_OFF],
  ]);
  expect(diff.read.call("--get-regexp").args).toEqual(FILTER_AND_HOOK_ARGS);

  // A push takes the names from the check of the settings, and so also the
  // hooks of the person's own configuration, which do not refuse it.
  const { harness, outcome } = await pushWith(
    scoped(...HOOK_NAMES.map((name) => ["global", name] as const)),
  );
  expect(outcome).toMatchObject({ ok: true });
  expect(hooksOffIn(harness.push.calls)).toEqual([["push", CONFIGURED_OFF]]);
});

test("a hook of the configuration that cannot be turned off stops the diff, the commit, and the push, and not the status", async () => {
  const many = Array.from(
    { length: MAX_CONFIGURED_HOOKS + 1 },
    (_value, index) => `hook.h${String(index)}.event`,
  );
  const failure = { ok: false, code: "git_failed", reason: "failed" };
  for (const names of [
    ["hook.a=b.event"],
    ["hook.a\ufffd.event"],
    many,
    // Git writes each `'` as four characters, so the option is too long.
    [`hook.${"'".repeat(3100)}.event`],
  ]) {
    const harness = setup();
    harness.read.answer("--get-regexp", ({ args }) =>
      args.includes("^filter\\.")
        ? exited(1)
        : ok(names.map((name) => `${name}\0`).join("")),
    );
    readyToCommit(harness);
    expect(await call(harness, "git_status")).toMatchObject({ ok: true });
    expect(await call(harness, "git_diff")).toEqual(failure);
    expect(await call(harness, "git_commit", { message: "feat: x" })).toEqual(
      failure,
    );
    const ran = harness.read.calls.map((one) => commandOf(one).name);
    expect(ran).not.toContain("diff");
    expect(ran).not.toContain("commit");

    const pushed = await pushWith(
      scoped(...names.map((name) => ["global", name] as const)),
    );
    expect(pushed.outcome).toEqual(failure);
    expect(pushed.harness.push.calls).toEqual([]);
  }
});

test("a commit of what is staged that was not made runs no reset", async () => {
  // `reset` with no pathspec would set the whole index back to HEAD, so the
  // command runs only where this call wrote an entry. A commit that names no
  // path writes none, and a failure of it must leave what a person staged
  // exactly as they staged it.
  const failing = setup({});
  readyToCommit(failing, [changed("M.", "other.ts")]);
  failing.read.answer("commit", exited(1, "fatal: cannot do a partial commit"));
  expect(await call(failing, "git_commit", { message: "chore: x" })).toEqual({
    ok: false,
    code: "git_failed",
    reason: "failed",
  });
  expect(failing.read.calls.some((one) => one.args.includes("add"))).toBe(
    false,
  );
  expect(failing.read.calls.some((one) => one.args.includes("reset"))).toBe(
    false,
  );
});

test("a commit that was not made leaves no index entry of a new file behind", async () => {
  const failing = setup({ "/repo/fresh.ts": statOf() });
  readyToCommit(failing, ["? fresh.ts"]);
  failing.read.answer("commit", exited(1, "fatal: cannot do a partial commit"));
  expect(
    await call(failing, "git_commit", {
      message: "feat: fresh",
      paths: ["fresh.ts"],
    }),
  ).toEqual({ ok: false, code: "git_failed", reason: "failed" });
  // One command puts the index back: the entries of exactly these paths are
  // set to what `HEAD` holds for them, which is nothing for a path that was
  // untracked. With a pathspec `reset` moves no ref and touches no file.
  const undone = failing.read.call("reset");
  expect(undone.args).toEqual([
    "--literal-pathspecs",
    "-c",
    `core.hooksPath=/repo/.git/${NO_HOOKS_FOLDER}-uuid`,
    "reset",
    "-q",
    "HEAD",
    "--",
    "fresh.ts",
  ]);

  // The same when the entry itself could not be written.
  const unaddable = setup({ "/repo/fresh.ts": statOf() });
  readyToCommit(unaddable, ["? fresh.ts"]);
  unaddable.read.answer("add", exited(1, "fatal: unable to write index"));
  expect(
    await call(unaddable, "git_commit", {
      message: "feat: fresh",
      paths: ["fresh.ts"],
    }),
  ).toEqual({ ok: false, code: "git_failed", reason: "failed" });
  expect(unaddable.read.calls.some((one) => one.args.includes("commit"))).toBe(
    false,
  );
  expect(unaddable.read.call("reset").args).toContain("HEAD");

  // An aborted run still has the entry removed: the commit may have been
  // killed, and the index must not keep what the call put in it.
  const aborting = setup({ "/repo/fresh.ts": statOf() });
  readyToCommit(aborting, ["? fresh.ts"]);
  const controller = new AbortController();
  aborting.read.answer("commit", () => {
    controller.abort();
    return broke("timeout");
  });
  expect(
    await call(
      {
        ...aborting,
        context: { ...aborting.context, signal: controller.signal },
      },
      "git_commit",
      { message: "feat: fresh", paths: ["fresh.ts"] },
    ),
  ).toMatchObject({ ok: false, code: "git_failed" });
  expect(aborting.read.call("reset").args).toContain("HEAD");
});

test("a commit whose HEAD cannot be read afterwards puts the index back all the same", async () => {
  // Whether the commit was made is not known here, and the one command does
  // not need it: it asks `HEAD` itself, which holds the file where the commit
  // landed and nothing where it did not.
  const harness = setup({ "/repo/fresh.ts": statOf() });
  // Registered first, so that it answers before the ready-made reply.
  let reads = 0;
  harness.read.answer("--verify", () => {
    reads += 1;
    return reads === 2 ? broke("timeout") : ok(`${SHA}\n`);
  });
  readyToCommit(harness, ["? fresh.ts"]);
  expect(
    await call(harness, "git_commit", {
      message: "feat: fresh",
      paths: ["fresh.ts"],
    }),
  ).toEqual({ ok: false, code: "git_failed", reason: "timeout" });
  expect(harness.read.call("reset").args).toEqual([
    "--literal-pathspecs",
    "-c",
    `core.hooksPath=/repo/.git/${NO_HOOKS_FOLDER}-uuid`,
    "reset",
    "-q",
    "HEAD",
    "--",
    "fresh.ts",
  ]);
  // `HEAD` is read twice, before the commit and after it, and no third time:
  // nothing of the undo depends on reading it again.
  expect(
    harness.read.calls.filter((one) => one.args.includes("--verify")),
  ).toHaveLength(2);
});

test("the intent-to-add and the reset that puts the index back run with the hooks and the filter drivers off, on every path that puts the index back", async () => {
  // Both write the index, for which Git runs `post-index-change`, and
  // whenever Git writes the index, whatever its version, it reads again each
  // tracked file whose timestamp is not older than the index and runs a
  // filter driver's `clean` program for it; a reset of Git 2.36 or later also
  // refreshes the index first, which does the same for a tracked file whose
  // timestamp changed.
  const failures: readonly ((harness: Harness) => void)[] = [
    // The commit failed and `HEAD` did not move.
    (harness) => harness.read.answer("commit", exited(1, "fatal: x")),
    // The commit failed while `HEAD` moved.
    (harness) => {
      let reads = 0;
      harness.read.answer("--verify", () => {
        reads += 1;
        return ok(`${reads === 1 ? SHA : OTHER_SHA}\n`);
      });
      harness.read.answer("commit", exited(1, "fatal: x"));
    },
    // `HEAD` could not be read after the commit.
    (harness) => {
      let reads = 0;
      harness.read.answer("--verify", () => {
        reads += 1;
        return reads === 2 ? broke("timeout") : ok(`${SHA}\n`);
      });
    },
    // The intent-to-add failed, after Git had written the index.
    (harness) =>
      harness.read.answer("add", exited(1, "fatal: unable to write index")),
  ];
  for (const fail of failures) {
    const harness = setup({ "/repo/fresh.ts": statOf() });
    // Registered first, so that it answers before the ready-made replies.
    fail(harness);
    readyToCommit(harness, ["? fresh.ts"]);
    filterConfigured(harness);
    await call(harness, "git_commit", {
      message: "feat: fresh",
      paths: ["fresh.ts"],
    });
    for (const name of ["add", "reset"]) {
      const { settings } = commandOf(harness.read.call(name));
      expect(settings, name).toContain(HOOKS_OFF);
      for (const setting of ZZ_OFF) {
        expect(settings, name).toContain(setting);
      }
    }
  }
});

test("git_commit refuses a named path that the lexical rules refuse before anything runs", async () => {
  const harness = setup();
  readyToCommit(harness);
  expect(
    await call(harness, "git_commit", {
      message: "chore: x",
      paths: ["src/a.ts", "../outside.ts"],
    }),
  ).toEqual({ ok: false, code: "path_refused", reason: "dot_dot" });
  expect(harness.read.calls).toHaveLength(0);
});

test("git_commit may commit a change of a tracked path that the write tools refuse, because a commit writes no file", async () => {
  const harness = setup();
  readyToCommit(harness, [changed(".M", ".github/workflows/ci.yml")]);
  expect(
    await call(harness, "git_commit", {
      message: "ci: update",
      paths: [".github/workflows/ci.yml"],
    }),
  ).toMatchObject({ ok: true, result: { commit: SHA } });
});

test("a commit whose ID Git does not write as an ID is a failure", async () => {
  const harness = setup();
  // Registered first, so that it answers before the ready-made reply.
  harness.read.answer("--verify", ok("not-a-commit-id\n"));
  readyToCommit(harness);
  expect(await call(harness, "git_commit", { message: "feat: x" })).toEqual({
    ok: false,
    code: "git_failed",
    reason: "failed",
  });
});

/** A run of the dispatcher's own harness below. Made-up identifiers. */
const AGENT_ID = "0192f0a0-7b3c-7d4e-8f50-000000000002" as AgentId;
const REPOSITORY_ID = "0192f0a0-7b3c-7d4e-8f50-000000000009" as RepositoryId;
const RUN = Object.freeze({
  runId: "0192f0a0-7b3c-7d4e-8f50-000000000001",
  agentId: AGENT_ID,
  hostDeviceId: "0192f0a0-7b3c-7d4e-8f50-000000000004",
  repositoryId: REPOSITORY_ID,
  providerConnectionId: "0192f0a0-7b3c-7d4e-8f50-00000000000b",
}) as HeldRun;

/**
 * The Git tools behind a dispatcher that allows `capability` and notes every
 * record and every folder it resolves, so that a refused message can be
 * followed all the way: an allowed call, then the schema, then nothing. For
 * each record it also notes how many commands of each runner had run when
 * the record was taken (`marks`).
 */
function dispatched(
  harness: Harness,
  capability: "git.commit" | "git.push" = "git.commit",
) {
  const records: EnforcementRecord[] = [];
  const marks: {
    readonly kind: EnforcementRecord["kind"];
    readonly reads: number;
    readonly pushes: number;
  }[] = [];
  const resolutions: string[] = [];
  const dispatcher = createToolDispatcher({
    registry: createToolRegistry([...harness.tools.values()]),
    resolveFolder: (repositoryId) => {
      resolutions.push(repositoryId);
      return Promise.resolve({
        ok: true,
        repositoryId,
        folder: FOLDER,
        identity: IDENTITY,
      });
    },
    recorder: {
      record: (entry) => {
        records.push(entry);
        marks.push({
          kind: entry.kind,
          reads: harness.read.calls.length,
          pushes: harness.push.calls.length,
        });
        return undefined;
      },
    },
    now: () => new Date("2026-12-16T12:00:00.000Z"),
  });
  const checks: string[] = [];
  const context: ToolCallContext = {
    run: RUN,
    check: () => {
      checks.push(capability);
      return {
        allowed: true,
        request: {
          agentId: AGENT_ID,
          capability,
          repositoryId: REPOSITORY_ID,
        },
        end: () => undefined,
      };
    },
    signal: harness.context.signal,
  };
  return { dispatcher, context, records, marks, resolutions, checks };
}

test("a commit of a file whose name holds a format character happens, and its action's record holds the name escaped", async () => {
  const harness = setup();
  // A Persian file name with the zero-width non-joiner (Project Manager
  // decision of 2026-12-23): no longer refused with `record_failed`.
  const name = "docs/\u0646\u0627\u0645\u0647\u200c\u0647\u0627.md";
  readyToCommit(harness, [changed(".M", name)]);
  const run = dispatched(harness);
  expect(
    await run.dispatcher.call(run.context, "git_commit", {
      message: "docs: add a letter",
      paths: [name],
    }),
  ).toEqual({
    ok: true,
    tool: "git_commit",
    result: { commit: SHA, branch: "main", paths: [name] },
  });
  // Git got the name as it is, the character included.
  const commit = harness.read.call("commit");
  expect(commit.args.slice(commit.args.indexOf("--"))).toEqual(["--", name]);
  expect(run.records.map((entry) => entry.kind)).toEqual([
    "tool_action_started",
    "tool_call_allowed",
  ]);
  expect(run.records[0]).toMatchObject({
    tool: "git_commit",
    subjectKind: "path",
    subject: "docs/\u0646\u0627\u0645\u0647<200C>\u0647\u0627.md",
    subjectTruncated: false,
    subjectEscaped: true,
  });
});

test("a message that attributes the commit to an AI runs no Git command and records no action", async () => {
  const harness = setup();
  readyToCommit(harness);
  const run = dispatched(harness);
  expect(
    await run.dispatcher.call(run.context, "git_commit", {
      message: "chore: tidy\n\nCo-Authored-By: Claude <noreply@anthropic.com>",
    }),
  ).toEqual({ ok: false, code: "invalid_input" });
  // The schema refused before Git ran and before any record of an action: no
  // Git command, no folder resolved. It is **not** refused before the
  // capability check, which the dispatcher makes first and records: the
  // check was made, and the one record is of the call itself.
  expect(harness.read.calls).toEqual([]);
  expect(harness.push.calls).toEqual([]);
  expect(run.resolutions).toEqual([]);
  expect(run.checks).toEqual(["git.commit"]);
  expect(run.records).toHaveLength(1);
  expect(run.records[0]).toMatchObject({
    kind: "tool_call_allowed",
    tool: "git_commit",
    capability: "git.commit",
    path: null,
    result: "invalid_input",
  });

  // The same message without the trailer commits, through the same
  // dispatcher: the refusal is of the attribution, not of the call.
  expect(
    await run.dispatcher.call(run.context, "git_commit", {
      message: "chore: tidy",
    }),
  ).toEqual({
    ok: true,
    tool: "git_commit",
    result: { commit: SHA, branch: "main", paths: null },
  });
  expect(harness.read.calls.some((one) => one.args.includes("commit"))).toBe(
    true,
  );
  expect(run.records.map((entry) => entry.kind)).toEqual([
    "tool_call_allowed",
    "tool_action_started",
    "tool_call_allowed",
  ]);
});

test("a message of nothing but whitespace and invisible characters is invalid input, and one with them beside its text parses", async () => {
  // The set is the one that an action's record escapes and that the shell
  // tool holds a command to (`isInvisibleCharacter`: `\p{Cf}`, `\p{DI}`,
  // `\p{Zl}`, `\p{Zp}`; Project Manager decision of 2026-12-23 on #36), so
  // a message of Hangul fillers or of a variation selector shows a reader
  // of `git log` as little as one of zero-width characters does.
  const harness = setup();
  readyToCommit(harness);
  const run = dispatched(harness);
  const refused = [
    ["the Hangul filler U+3164", "\u3164"],
    ["the variation selector U+FE0F", "\ufe0f"],
    ["whitespace and the Hangul choseong filler U+115F", " \u115f\n"],
    ["the line separator U+2028", "\u2028"],
  ] as const;
  for (const [label, message] of refused) {
    expect(
      await run.dispatcher.call(run.context, "git_commit", { message }),
      label,
    ).toEqual({ ok: false, code: "invalid_input" });
  }
  // Refused by the schema: no Git command ran, no folder was resolved, and
  // the one record of each call is of the call itself.
  expect(harness.read.calls).toEqual([]);
  expect(run.resolutions).toEqual([]);
  expect(run.records).toMatchObject(
    refused.map(() => ({
      kind: "tool_call_allowed",
      tool: "git_commit",
      result: "invalid_input",
    })),
  );

  // A character of the set beside a visible one is text and parses: the
  // U+FE0F of an emoji, the zero-width joiner of an emoji sequence, and the
  // zero-width non-joiner of a Persian word.
  for (const [label, message] of [
    ["an emoji with U+FE0F", "docs: \u2764\ufe0f the guide"],
    ["an emoji sequence with U+200D", "feat: \u{1f468}\u200d\u{1f4bb} setup"],
    [
      "a Persian word with U+200C",
      "docs: \u0646\u0627\u0645\u0647\u200c\u0647\u0627",
    ],
  ] as const) {
    expect(parses(harness, "git_commit", { message }), label).toBe(true);
  }
});

test("git_push goes only to the branch's configured upstream, with no force of any kind", async () => {
  const harness = setup();
  harness.read.answer("symbolic-ref", ok("refs/heads/main\n"));
  harness.read.answer("--get", (callArgs) =>
    callArgs.args.includes("branch.main.remote")
      ? ok("origin\0")
      : ok("refs/heads/main\0"),
  );
  harness.read.answer("status", ok(porcelain([])));
  harness.push.answer(
    "push",
    ok(`To remote\n\trefs/heads/main:refs/heads/main\tok\nDone\n`),
  );
  expect(await call(harness, "git_push")).toEqual({
    ok: true,
    result: {
      branch: "main",
      remote: "origin",
      ref: "refs/heads/main",
      result: "pushed",
    },
  });
  const push = harness.push.call("push");
  expect(push.cwd).toBe(FOLDER);
  expect(push.args).toEqual([
    "-c",
    `core.hooksPath=/repo/.git/${NO_HOOKS_FOLDER}-uuid`,
    "push",
    "--porcelain",
    "--no-verify",
    "--no-signed",
    "--no-follow-tags",
    "--recurse-submodules=no",
    "origin",
    "refs/heads/main:refs/heads/main",
  ]);
  for (const forbidden of [
    "--force",
    "--force-with-lease",
    "--delete",
    "--all",
    "--mirror",
    "--tags",
    "-f",
  ]) {
    expect(push.args).not.toContain(forbidden);
  }
  // The push runs on its own runner; the read runner never pushes.
  expect(harness.read.calls.some((one) => one.args.includes("push"))).toBe(
    false,
  );
});

test("git_push answers that the upstream was already up to date", async () => {
  const harness = setup();
  harness.read.answer("symbolic-ref", ok("refs/heads/main\n"));
  harness.read.answer("--get", (callArgs) =>
    callArgs.args.includes("branch.main.remote")
      ? ok("origin\0")
      : ok("refs/heads/main\0"),
  );
  harness.push.answer(
    "push",
    ok("To remote\n=\trefs/heads/main:refs/heads/main\tup to date\nDone\n"),
  );
  expect(await call(harness, "git_push")).toMatchObject({
    result: { result: "up_to_date" },
  });
});

test("git_push refuses a detached HEAD, a branch with no upstream, and a remote that is not a name", async () => {
  const detached = setup();
  detached.read.answer("symbolic-ref", exited(1));
  expect(await call(detached, "git_push")).toEqual({
    ok: false,
    code: "git_failed",
    reason: "detached_head",
  });
  expect(detached.push.calls).toHaveLength(0);

  for (const missing of ["branch.main.remote", "branch.main.merge"]) {
    const harness = setup();
    harness.read.answer("symbolic-ref", ok("refs/heads/main\n"));
    harness.read.answer("--get", (callArgs) =>
      callArgs.args.includes(missing) ? exited(1) : ok("origin\0"),
    );
    expect(await call(harness, "git_push")).toEqual({
      ok: false,
      code: "git_failed",
      reason: "no_upstream",
    });
    expect(harness.push.calls).toHaveLength(0);
  }

  const odd = setup();
  odd.read.answer("symbolic-ref", ok("refs/heads/main\n"));
  odd.read.answer("--get", (callArgs) =>
    callArgs.args.includes("branch.main.remote")
      ? ok("--upload-pack=touch x\0")
      : ok("refs/heads/main\0"),
  );
  expect(await call(odd, "git_push")).toMatchObject({ reason: "no_upstream" });
  expect(odd.push.calls).toHaveLength(0);
});

test("git_push takes the branch that HEAD names and no other one that is written almost alike", async () => {
  const space = String.fromCodePoint(0xa0);
  const mark = String.fromCodePoint(0xfeff);
  for (const [ref, reason] of [
    // Git allows these characters; JavaScript trims them.
    [`refs/heads/main${space}`, "failed"],
    [`refs/heads/${mark}main`, "failed"],
    [`refs/heads/main${mark}`, "failed"],
    // Not branches: the short form of these is the name of one.
    ["refs/remotes/main", "detached_head"],
    ["refs/heads/", "detached_head"],
    ["main", "detached_head"],
  ] as const) {
    const harness = setup();
    harness.read.answer("symbolic-ref", ok(`${ref}\n`));
    expect(await call(harness, "git_push")).toEqual({
      ok: false,
      code: "git_failed",
      reason,
    });
    expect(harness.push.calls).toHaveLength(0);
  }
});

test("git_push refuses a branch that is behind its upstream instead of bringing it up to date", async () => {
  const harness = setup();
  harness.read.answer("symbolic-ref", ok("refs/heads/main\n"));
  harness.read.answer("--get", (callArgs) =>
    callArgs.args.includes("branch.main.remote")
      ? ok("origin\0")
      : ok("refs/heads/main\0"),
  );
  harness.read.answer(
    "status",
    ok(
      porcelain(
        [],
        [
          `branch.oid ${SHA}`,
          "branch.head main",
          "branch.upstream origin/main",
          "branch.ab +1 -2",
        ],
      ),
    ),
  );
  expect(await call(harness, "git_push")).toEqual({
    ok: false,
    code: "git_failed",
    reason: "behind_upstream",
  });
  expect(harness.push.calls).toHaveLength(0);
  // Nothing was fetched, merged, rebased, or checked out.
  const everything = [...harness.read.calls, ...harness.push.calls].flatMap(
    (one) => one.args,
  );
  for (const forbidden of ["fetch", "pull", "merge", "rebase", "checkout"]) {
    expect(everything).not.toContain(forbidden);
  }
});

test("a remote that refuses the update is a rejection, whether Git says so in its output or on exit", async () => {
  const ready = (harness: Harness) => {
    harness.read.answer("symbolic-ref", ok("refs/heads/main\n"));
    harness.read.answer("--get", (callArgs) =>
      callArgs.args.includes("branch.main.remote")
        ? ok("origin\0")
        : ok("refs/heads/main\0"),
    );
  };
  const flagged = setup();
  ready(flagged);
  flagged.push.answer(
    "push",
    ok("To remote\n!\trefs/heads/main:refs/heads/main\t[rejected]\nDone\n"),
  );
  expect(await call(flagged, "git_push")).toEqual({
    ok: false,
    code: "git_failed",
    reason: "push_rejected",
  });

  const exitedPush = setup();
  ready(exitedPush);
  exitedPush.push.answer(
    "push",
    exited(1, "! [rejected] main -> main (non-fast-forward)\n"),
  );
  expect(await call(exitedPush, "git_push")).toMatchObject({
    reason: "push_rejected",
  });

  const broken = setup();
  ready(broken);
  broken.push.answer("push", exited(128, "fatal: could not read from remote"));
  expect(await call(broken, "git_push")).toMatchObject({ reason: "failed" });
});

test("every failure of Git maps to a fixed code, and none of Git's text is answered", async () => {
  const cases: readonly [GitOutcome, string][] = [
    [broke("git-missing"), "git_unavailable"],
    [broke("timeout"), "timeout"],
    [
      exited(128, "fatal: detected dubious ownership in repository"),
      "untrusted",
    ],
    [
      exited(128, "fatal: not a git repository (or any parent up to /)"),
      "not_a_repository",
    ],
    [exited(1, "fatal: something else"), "failed"],
    [
      { ok: false, failure: "spawn", exitCode: null, stdout: "", stderr: "" },
      "failed",
    ],
  ];
  for (const [outcome, reason] of cases) {
    const harness = setup();
    harness.read.answer("status", outcome);
    const answer = await call(harness, "git_status");
    expect(answer).toEqual({ ok: false, code: "git_failed", reason });
    expect(GIT_TOOL_REFUSALS).toContain(reason);
    expect(JSON.stringify(answer)).not.toContain("fatal");
  }
});

test("a filter driver that cannot be turned off stops the command", async () => {
  const harness = setup();
  harness.read.answer("--get-regexp", ok("filter.a=b.clean\0"));
  expect(await call(harness, "git_status")).toEqual({
    ok: false,
    code: "git_failed",
    reason: "failed",
  });
  expect(harness.read.calls.some((one) => one.args.includes("status"))).toBe(
    false,
  );
});

test("an aborted run answers `aborted` and runs nothing more", async () => {
  const harness = setup();
  const controller = new AbortController();
  const context: ToolRunContext = {
    ...harness.context,
    signal: controller.signal,
  };
  harness.read.answer("status", () => {
    controller.abort();
    return ok(porcelain([]));
  });
  const tool = harness.tools.get("git_status") as Tool;
  const parsed = tool.parse({});
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) {
    return;
  }
  expect(await parsed.run(context)).toEqual({ ok: false, code: "aborted" });
});

test("git_commit refuses unless every named path is itself a change, so no pathspec sweeps another path in", async () => {
  // A secret path cannot be named at all, which is where the rule starts.
  const secret = setup();
  readyToCommit(secret, [changed(".M", ".env")]);
  expect(
    await call(secret, "git_commit", {
      message: "chore: env",
      paths: [".env"],
    }),
  ).toEqual({ ok: false, code: "path_refused", reason: "secret_path" });
  expect(secret.read.calls).toHaveLength(0);

  // `.` passes the lexical rules as the repository's root, and Git would
  // commit every tracked change with it, the modified `.env` included.
  const root = setup();
  readyToCommit(root, [changed(".M", "README.md"), changed(".M", ".env")]);
  expect(
    await call(root, "git_commit", {
      message: "chore: all",
      paths: ["README.md", "."],
    }),
  ).toEqual({ ok: false, code: "path_refused", reason: "dot_segment" });
  expect(root.read.calls).toHaveLength(0);

  // A folder is a pathspec that Git expands over everything under it, so a
  // path that is no change of its own refuses the commit.
  const folder = setup();
  readyToCommit(folder, [
    changed(".M", "README.md"),
    changed(".M", "src/a.ts"),
  ]);
  expect(
    await call(folder, "git_commit", {
      message: "chore: src",
      paths: ["README.md", "src"],
    }),
  ).toEqual({ ok: false, code: "git_failed", reason: "nothing_staged" });
  expect(folder.read.calls.some((one) => one.args.includes("commit"))).toBe(
    false,
  );

  // The same for a path that names nothing at all beside one that changed.
  const unknown = setup();
  readyToCommit(unknown, [changed(".M", "README.md")]);
  expect(
    await call(unknown, "git_commit", {
      message: "chore: two",
      paths: ["README.md", "gone.ts"],
    }),
  ).toMatchObject({ ok: false, reason: "nothing_staged" });
  expect(unknown.read.calls.some((one) => one.args.includes("commit"))).toBe(
    false,
  );

  // What the documentation promises is unchanged: one named path that
  // changed commits, beside a change that nothing named.
  const one = setup();
  readyToCommit(one, [changed(".M", "README.md"), changed(".M", ".env")]);
  expect(
    await call(one, "git_commit", {
      message: "docs: readme",
      paths: ["README.md"],
    }),
  ).toMatchObject({ ok: true, result: { paths: ["README.md"] } });
  const commit = one.read.call("commit");
  expect(commit.args.slice(commit.args.indexOf("--"))).toEqual([
    "--",
    "README.md",
  ]);

  // Several paths that each changed commit, and a rename may be named by
  // either of its two paths.
  const several = setup();
  readyToCommit(several, [
    changed(".M", "a.ts"),
    changed(".M", "b.ts"),
    `2 R. N... 100644 100644 100644 ${SHA} ${OTHER_SHA} R100 new.ts`,
    "old.ts",
  ]);
  expect(
    await call(several, "git_commit", {
      message: "chore: three",
      paths: ["a.ts", "b.ts", "old.ts"],
    }),
  ).toMatchObject({ ok: true, result: { paths: ["a.ts", "b.ts", "old.ts"] } });
});

test("git_commit turns the filter drivers of the repository off, as every other command does", async () => {
  // `git commit --only` re-stages the working-tree content, which runs a
  // driver's `clean` or `process` program, and `.gitattributes` chooses the
  // driver.
  const harness = setup();
  readyToCommit(harness, [changed(".M", "a.ts")]);
  harness.read.answer(
    "--get-regexp",
    ok("filter.zz.clean\0filter.zz.smudge\0"),
  );
  filtersNamed(harness, {});
  expect(
    await call(harness, "git_commit", { message: "fix: a", paths: ["a.ts"] }),
  ).toMatchObject({ ok: true });
  const commit = harness.read.call("commit");
  const before = commit.args.slice(0, commit.args.indexOf("commit"));
  for (const setting of [
    "filter.zz.clean=",
    "filter.zz.smudge=",
    "filter.zz.process=",
    "filter.zz.required=false",
  ]) {
    expect(before).toContain(setting);
  }
});

test("git_commit refuses a named path that a configured filter driver stores in another form, before anything is written", async () => {
  // The drivers are off, so the commit would store the file as it lies in
  // the working tree: for git-crypt, the secret in the clear.
  for (const [records, paths] of [
    [
      [changed(".M", "a.ts"), changed(".M", "b.ts")],
      ["a.ts", "b.ts"],
    ],
    [["? b.ts"], ["b.ts"]],
    [[changed("M.", "b.ts")], ["b.ts"]],
    // Taken out of the index only, and ignored: the file still lies there.
    [[changed("D.", "b.ts")], ["b.ts"]],
  ] as const) {
    const harness = setup({
      "/repo/a.ts": statOf(),
      "/repo/b.ts": statOf(),
    });
    readyToCommit(harness, records);
    harness.read.answer("--get-regexp", ok("filter.zz.clean\0"));
    filtersNamed(harness, { "b.ts": "zz" });
    expect(await call(harness, "git_commit", { message: "m", paths })).toEqual({
      ok: false,
      code: "git_failed",
      reason: "filtered_path",
    });
    const ran = harness.read.calls.map((one) => commandOf(one).name);
    expect(ran).toContain("check-attr");
    for (const writes of ["add", "commit", "reset"]) {
      expect(ran).not.toContain(writes);
    }
  }
});

test("git_commit asks for the attribute of a path that the file system does not let it read", async () => {
  const denied = Object.assign(new Error("denied"), { code: "EACCES" });
  const harness = setup({ "/repo/a.ts": denied });
  readyToCommit(harness, [changed(".M", "a.ts")]);
  harness.read.answer("--get-regexp", ok("filter.zz.clean\0"));
  filtersNamed(harness, { "a.ts": "zz" });
  expect(
    await call(harness, "git_commit", { message: "m", paths: ["a.ts"] }),
  ).toEqual({ ok: false, code: "git_failed", reason: "filtered_path" });
});

test("git_commit commits where the filter driver changes nothing that is stored", async () => {
  // No driver of that name is configured, so the person's own commit stores
  // the file as it lies there too.
  const there = { "/repo/a.ts": statOf() };
  const unknown = setup(there);
  readyToCommit(unknown, [changed(".M", "a.ts")]);
  unknown.read.answer("--get-regexp", ok("filter.other.clean\0"));
  filtersNamed(unknown, { "a.ts": "zz" });
  expect(
    await call(unknown, "git_commit", { message: "m", paths: ["a.ts"] }),
  ).toMatchObject({ ok: true });

  // Without a driver in the configuration, the attributes are not read.
  const none = setup(there);
  readyToCommit(none, [changed(".M", "a.ts")]);
  expect(
    await call(none, "git_commit", { message: "m", paths: ["a.ts"] }),
  ).toMatchObject({ ok: true });
  expect(none.read.calls.map((one) => commandOf(one).name)).not.toContain(
    "check-attr",
  );

  // A deleted file has no content, and what is staged went through the
  // driver when it was staged.
  for (const [code, paths, stats] of [
    [".D", ["a.ts"], {}],
    ["D.", ["a.ts"], {}],
    ["M.", undefined, there],
  ] as const) {
    const harness = setup(stats);
    readyToCommit(harness, [changed(code, "a.ts")]);
    harness.read.answer("--get-regexp", ok("filter.zz.clean\0"));
    filtersNamed(harness, { "a.ts": "zz" });
    expect(
      await call(harness, "git_commit", { message: "m", paths }),
    ).toMatchObject({ ok: true });
  }
});

test("git_commit asks for the attributes of the paths that are there, whatever the status calls them", async () => {
  for (const [stats, asked] of [
    [{ "/repo/new.ts": statOf() }, ["new.ts"]],
    // The old name of the rename holds a file again.
    [
      { "/repo/new.ts": statOf(), "/repo/old.ts": statOf() },
      ["new.ts", "old.ts"],
    ],
  ] as const) {
    const harness = setup(stats);
    readyToCommit(harness, [
      `2 R. N... 100644 100644 100644 ${SHA} ${SHA} R100 new.ts\0old.ts`,
    ]);
    filterConfigured(harness);
    expect(
      await call(harness, "git_commit", {
        message: "m",
        paths: ["new.ts", "old.ts"],
      }),
    ).toMatchObject({ ok: true });
    const { args } = harness.read.call("check-attr");
    expect(args.slice(args.indexOf("--") + 1)).toEqual(asked);
  }
});

test("git_commit is refused when the attributes cannot be read", async () => {
  for (const reply of [exited(128, "fatal: x"), ok(""), ok("a.ts\0filter\0")]) {
    const harness = setup({ "/repo/a.ts": statOf() });
    readyToCommit(harness, [changed(".M", "a.ts")]);
    harness.read.answer("--get-regexp", ok("filter.zz.clean\0"));
    harness.read.answer("check-attr", reply);
    expect(
      await call(harness, "git_commit", { message: "m", paths: ["a.ts"] }),
    ).toEqual({ ok: false, code: "git_failed", reason: "failed" });
    expect(harness.read.calls.map((one) => commandOf(one).name)).not.toContain(
      "commit",
    );
  }
});

test("every command of the four tools that writes the index or a ref runs with the hooks off, and every one that reads the working tree with the filter drivers off", async () => {
  // The audit of every Git command these tools run. Git runs
  // `post-index-change` whenever it writes the index, `reference-transaction`
  // whenever it changes a ref, and a filter driver's `clean` program whenever
  // it reads a file of the working tree to compare it with the index or to
  // stage it, which a command that writes the index does for each tracked
  // file whose timestamp is not older than the index. The status writes no
  // index (`GIT_OPTIONAL_LOCKS=0`), a staged diff writes none either and is
  // held to the hooks off all the same, as every diff is, and the other
  // commands neither write the index or a ref nor read the working tree. A
  // command that this table does not place fails the test, so that a new one
  // is placed before it runs.
  const writes = ["diff", "add", "commit", "reset", "push"];
  const readsWorkingTree = ["status", "diff", "add", "commit", "reset"];
  const neither = [
    "rev-parse",
    "config",
    "var",
    "ls-files",
    "symbolic-ref",
    "check-attr",
  ];
  const calls: GitCall[] = [];

  const status = setup();
  filterConfigured(status);
  status.read.answer("status", ok(porcelain([])));
  expect(await call(status, "git_status")).toMatchObject({ ok: true });
  calls.push(...status.read.calls);

  for (const staged of [false, true]) {
    const diff = setup({ "/repo/src/a.ts": statOf() });
    filterConfigured(diff);
    diff.read.answer("--name-only", ok("src/a.ts\0"));
    expect(await call(diff, "git_diff", { staged })).toMatchObject({
      ok: true,
      result: { files: 1 },
    });
    calls.push(...diff.read.calls);
  }

  // A commit of a new file that fails, so that the index is put back, and
  // one that is made.
  for (const fails of [true, false]) {
    const commit = setup({ "/repo/fresh.ts": statOf() });
    readyToCommit(commit, ["? fresh.ts"]);
    filterConfigured(commit);
    if (fails) {
      commit.read.answer("commit", exited(1, "fatal: x"));
    }
    expect(
      await call(commit, "git_commit", {
        message: "feat: fresh",
        paths: ["fresh.ts"],
      }),
    ).toMatchObject({ ok: !fails });
    calls.push(...commit.read.calls);
  }

  const push = setup();
  filterConfigured(push);
  push.read.answer("symbolic-ref", ok("refs/heads/main\n"));
  push.read.answer("--get", (callArgs) =>
    callArgs.args.includes("branch.main.remote")
      ? ok("origin\0")
      : ok("refs/heads/main\0"),
  );
  push.read.answer("status", ok(porcelain([])));
  push.push.answer(
    "push",
    ok(`To remote\n\trefs/heads/main:refs/heads/main\tok\nDone\n`),
  );
  expect(await call(push, "git_push")).toMatchObject({ ok: true });
  calls.push(...push.read.calls, ...push.push.calls);

  const seen = new Set<string>();
  for (const one of calls) {
    const { name, settings } = commandOf(one);
    seen.add(name);
    if (writes.includes(name)) {
      expect(settings, name).toContain(HOOKS_OFF);
    }
    if (readsWorkingTree.includes(name)) {
      for (const setting of ZZ_OFF) {
        expect(settings, name).toContain(setting);
      }
    }
  }
  expect([...seen].sort()).toEqual(
    [...new Set([...writes, ...readsWorkingTree, ...neither])].sort(),
  );
});

test("a commit that Git wrote before it was killed is answered as made, and one that moved nothing is the failure", async () => {
  // The output bound kills Git after the commit object and the ref are
  // written, so whether the commit was made is read from `HEAD`.
  const made = setup();
  let reads = 0;
  made.read.answer("--verify", () => {
    reads += 1;
    return ok(reads === 1 ? `${OTHER_SHA}\n` : `${SHA}\n`);
  });
  made.read.answer("commit", broke("too-large"));
  readyToCommit(made);
  expect(await call(made, "git_commit", { message: "feat: big" })).toEqual({
    ok: true,
    result: { commit: SHA, branch: "main", paths: null },
  });

  // A commit that failed with `HEAD` where it was is the failure it is.
  const nothing = setup();
  nothing.read.answer("commit", broke("too-large"));
  readyToCommit(nothing);
  expect(await call(nothing, "git_commit", { message: "feat: big" })).toEqual({
    ok: false,
    code: "answer_too_large",
  });

  const refused = setup();
  refused.read.answer("commit", exited(1, "fatal: something else"));
  readyToCommit(refused);
  expect(
    await call(refused, "git_commit", { message: "feat: x" }),
  ).toMatchObject({ ok: false, code: "git_failed", reason: "failed" });
});

/** Answers a branch with a configured upstream and a remote that exists. */
function readyToPush(
  harness: Harness,
  values: Readonly<Record<string, GitOutcome>> = {},
) {
  harness.read.answer("symbolic-ref", ok("refs/heads/main\n"));
  harness.read.answer("--get", (callArgs) => {
    for (const [key, reply] of Object.entries(values)) {
      if (callArgs.args.includes(key)) {
        return reply;
      }
    }
    if (callArgs.args.includes("branch.main.remote")) {
      return ok("origin\0");
    }
    if (callArgs.args.includes("remote.origin.url")) {
      return ok("https://example.invalid/project.git\0");
    }
    return ok("refs/heads/main\0");
  });
}

test("a push that the remote refused is a rejection although the repository turned Git's advice hints off", async () => {
  // `--porcelain` writes the `!` flag of a rejected ref to standard output
  // and Git exits non-zero; `advice.pushNonFastForward=false` of the
  // repository leaves no "rejected" in the text on standard error.
  const harness = setup();
  readyToPush(harness);
  harness.push.answer(
    "push",
    exited(
      1,
      "error: failed to push some refs to 'remote'\n",
      "To remote\n!\trefs/heads/main:refs/heads/main\t[rejected] (fetch first)\nDone\n",
    ),
  );
  expect(await call(harness, "git_push")).toEqual({
    ok: false,
    code: "git_failed",
    reason: "push_rejected",
  });
});

test("git_push refuses a remote that the repository does not configure", async () => {
  const harness = setup();
  readyToPush(harness, { "remote.origin.url": exited(1) });
  expect(await call(harness, "git_push")).toEqual({
    ok: false,
    code: "git_failed",
    reason: "no_upstream",
  });
  expect(harness.push.calls).toHaveLength(0);
  // The URL of a remote is never answered, also when it is set.
  const set = setup();
  readyToPush(set);
  set.push.answer("push", ok("To remote\n\tdone\n"));
  expect(JSON.stringify(await call(set, "git_push"))).not.toContain(
    "example.invalid",
  );
});

test("git_push takes only a full branch ref as the upstream, in a spelling Git accepts", async () => {
  for (const refused of [
    "refs/tags/v1",
    "refs/remotes/origin/main",
    "main",
    "refs/heads/",
    "refs/heads/a//b",
    "refs/heads/a/",
    "refs/heads/a..b",
    "refs/heads/..",
    "refs/heads/.hidden",
    "refs/heads/trailing.",
    "refs/heads/sub/.hidden",
    "refs/heads/x.lock",
    "refs/heads/sub/x.lock",
    "refs/heads/@",
    "refs/heads/a@{1}",
  ]) {
    const harness = setup();
    readyToPush(harness, { "branch.main.merge": ok(`${refused}\0`) });
    expect(await call(harness, "git_push")).toEqual({
      ok: false,
      code: "git_failed",
      reason: "no_upstream",
    });
    expect(harness.push.calls).toHaveLength(0);
  }
  for (const accepted of [
    "refs/heads/main",
    "refs/heads/feature/git-tools",
    "refs/heads/v1.2",
    "refs/heads/release_2",
    "refs/heads/a@b",
  ]) {
    const harness = setup();
    readyToPush(harness, { "branch.main.merge": ok(`${accepted}\0`) });
    harness.push.answer("push", ok("To remote\n\tdone\n"));
    expect(await call(harness, "git_push")).toMatchObject({
      ok: true,
      result: { ref: accepted },
    });
    expect(harness.push.call("push").args.at(-1)).toBe(
      `refs/heads/main:${accepted}`,
    );
  }
});

test("every Git tool refuses a folder whose repository Git finds above it", async () => {
  // The folder's own `.git` can disappear after the folder was checked, and
  // Git would then discover an ancestor folder's repository.
  for (const name of Object.values(GIT_TOOL_NAMES)) {
    const harness = setup();
    harness.read.answer("--show-cdup", ok("../\n"));
    const input = name === "git_commit" ? { message: "feat: x" } : {};
    expect(await call(harness, name, input)).toEqual({
      ok: false,
      code: "git_failed",
      reason: "not_a_repository",
    });
    for (const command of ["status", "diff", "commit", "push"]) {
      expect(
        [...harness.read.calls, ...harness.push.calls].some((one) =>
          one.args.includes(command),
        ),
      ).toBe(false);
    }
  }
  // The folder that is the top level itself passes: `--show-cdup` writes an
  // empty line there.
  const top = setup();
  top.read.answer("--show-cdup", ok("\n"));
  top.read.answer("status", ok(porcelain([])));
  expect(await call(top, "git_status")).toMatchObject({ ok: true });
});

test("git_commit forbids Git to invent an identity, in the check and in the commit itself", async () => {
  // Without `user.useConfigOnly=true` Git invents `user@host` from the
  // machine wherever the host name carries a domain, and `git var` answers
  // that instead of failing, so a repository that configures no identity
  // would be committed to under an identity that was never checked.
  const harness = setup();
  readyToCommit(harness);
  expect(
    await call(harness, "git_commit", { message: "feat: x" }),
  ).toMatchObject({ ok: true });
  expect(
    harness.read.calls
      .filter((one) => one.args.includes("var"))
      .map((one) => one.args),
  ).toEqual([
    ["-c", "user.useConfigOnly=true", "var", "GIT_AUTHOR_IDENT"],
    ["-c", "user.useConfigOnly=true", "var", "GIT_COMMITTER_IDENT"],
  ]);
  const commit = harness.read.call("commit");
  expect(commit.args.slice(0, commit.args.indexOf("commit"))).toEqual([
    "--literal-pathspecs",
    "-c",
    `core.hooksPath=/repo/.git/${NO_HOOKS_FOLDER}-uuid`,
    "-c",
    "user.useConfigOnly=true",
    "-c",
    "maintenance.auto=false",
    "-c",
    "gc.auto=0",
  ]);
  // Nothing of it sets an identity, here or anywhere else.
  for (const one of harness.read.calls) {
    expect(one.args.join(" ")).not.toContain("user.name=");
    expect(one.args.join(" ")).not.toContain("user.email=");
  }
});

// The record of a push holds the remote and the ref that it pushes to (#36,
// Project Manager decision of 2026-12-23): the remote's name and the ref,
// resolved before the record and named to Git exactly.

/** The action's record of the one push that `run` recorded. */
function pushAction(run: ReturnType<typeof dispatched>): ToolActionRecord {
  const actions = run.records.filter(
    (entry) => entry.kind === "tool_action_started",
  );
  expect(actions).toHaveLength(1);
  return actions[0] as ToolActionRecord;
}

test("a push's action record holds the remote's name and the ref, and the push names exactly those: only the check of the repository's own settings runs between the record and the push", async () => {
  const harness = setup();
  readyToPush(harness);
  harness.read.answer("status", ok(porcelain([])));
  harness.push.answer(
    "push",
    ok("To remote\n\trefs/heads/main:refs/heads/main\tok\nDone\n"),
  );
  const run = dispatched(harness, "git.push");
  expect(await run.dispatcher.call(run.context, "git_push", {})).toEqual({
    ok: true,
    tool: "git_push",
    result: {
      branch: "main",
      remote: "origin",
      ref: "refs/heads/main",
      result: "pushed",
    },
  });
  expect(run.records.map((entry) => entry.kind)).toEqual([
    "tool_action_started",
    "tool_call_allowed",
  ]);
  const action = pushAction(run);
  expect(action).toMatchObject({
    tool: "git_push",
    capability: "git.push",
    subjectKind: "path",
    subject: ".",
    subjectTruncated: false,
    subjectEscaped: false,
    destination: { remote: "origin", ref: "refs/heads/main" },
  });
  // The push names exactly the recorded destination.
  expect(harness.push.call("push").args.slice(-2)).toEqual([
    action.destination?.remote,
    `refs/heads/main:${action.destination?.ref}`,
  ]);
  // Every command of the read runner ran before the record, but for the one
  // query of the repository's own settings, which is the last thing before
  // the push.
  expect(run.marks[0]).toEqual({
    kind: "tool_action_started",
    reads: harness.read.calls.length - 1,
    pushes: 0,
  });
  expect(harness.read.calls.at(-1)).toMatchObject({
    cwd: FOLDER,
    args: SCOPED_SETTINGS_ARGS,
  });
  expect(
    harness.read.calls.filter((one) => one.args.includes("--get")),
  ).toHaveLength(3);
  expect(harness.push.calls).toHaveLength(1);
  // The remote's URL is read only to see that it is set, and no record holds
  // it.
  expect(JSON.stringify(run.records)).not.toContain("example.invalid");
  // The folder resolved once, before the record.
  expect(run.resolutions).toEqual([REPOSITORY_ID]);
});

test("a push reads its upstream once, before the record: a configuration that changes after it does not change the remote and the ref that it names", async () => {
  const harness = setup();
  // The branch's remote is `origin` at the first read, and another remote
  // of the repository at any later one.
  let reads = 0;
  harness.read.answer("branch.main.remote", () => {
    reads += 1;
    return ok(reads === 1 ? "origin\0" : "elsewhere\0");
  });
  readyToPush(harness, {
    "remote.elsewhere.url": ok("https://example.invalid/elsewhere.git\0"),
  });
  harness.push.answer("push", ok("To remote\n\tdone\n"));
  const run = dispatched(harness, "git.push");
  expect(await run.dispatcher.call(run.context, "git_push", {})).toMatchObject({
    ok: true,
    result: { remote: "origin" },
  });
  expect(reads).toBe(1);
  expect(pushAction(run).destination).toEqual({
    remote: "origin",
    ref: "refs/heads/main",
  });
  expect(harness.push.call("push").args.slice(-2)).toEqual([
    "origin",
    "refs/heads/main:refs/heads/main",
  ]);
});

test("a push refused before anything is pushed answers as before and leaves no action's record: a detached HEAD, no upstream, a remote that is not a name or not configured, a ref that is not a branch ref, and a branch behind its upstream", async () => {
  const behind = porcelain(
    [],
    [
      `branch.oid ${SHA}`,
      "branch.head main",
      "branch.upstream origin/main",
      "branch.ab +0 -1",
    ],
  );
  const cases: readonly (readonly [
    string,
    (harness: Harness) => void,
    string,
  ])[] = [
    [
      "detached",
      (harness) => harness.read.answer("symbolic-ref", exited(1)),
      "detached_head",
    ],
    [
      "no remote",
      (harness) => readyToPush(harness, { "branch.main.remote": exited(1) }),
      "no_upstream",
    ],
    [
      "no merge",
      (harness) => readyToPush(harness, { "branch.main.merge": exited(1) }),
      "no_upstream",
    ],
    [
      "an option",
      (harness) =>
        readyToPush(harness, {
          "branch.main.remote": ok("--upload-pack=touch x\0"),
        }),
      "no_upstream",
    ],
    [
      "no URL",
      (harness) => readyToPush(harness, { "remote.origin.url": exited(1) }),
      "no_upstream",
    ],
    [
      "a tag",
      (harness) =>
        readyToPush(harness, { "branch.main.merge": ok("refs/tags/v1\0") }),
      "no_upstream",
    ],
    [
      "behind",
      (harness) => {
        readyToPush(harness);
        harness.read.answer("status", ok(behind));
      },
      "behind_upstream",
    ],
  ];
  for (const [label, ready, reason] of cases) {
    const harness = setup();
    ready(harness);
    const run = dispatched(harness, "git.push");
    expect(
      await run.dispatcher.call(run.context, "git_push", {}),
      label,
    ).toEqual({ ok: false, code: "git_failed", reason });
    expect(run.records, label).toHaveLength(1);
    expect(run.records[0], label).toMatchObject({
      kind: "tool_call_allowed",
      tool: "git_push",
      capability: "git.push",
      path: null,
      result: "git_failed",
    });
    expect(harness.push.calls, label).toEqual([]);
  }
});

test("a destination is recorded whole up to the push's own bounds, 100 characters of a remote's name and 241 of a ref, and one beyond them is refused before anything is recorded or pushed", async () => {
  const longestRemote = `r${"e".repeat(99)}`;
  const longestRef = `refs/heads/${"b".repeat(230)}`;
  expect([longestRemote.length, longestRef.length]).toEqual([100, 241]);
  const harness = setup();
  readyToPush(harness, {
    "branch.main.remote": ok(`${longestRemote}\0`),
    "branch.main.merge": ok(`${longestRef}\0`),
    [`remote.${longestRemote}.url`]: ok("https://example.invalid/a.git\0"),
  });
  harness.push.answer("push", ok("To remote\n\tdone\n"));
  const run = dispatched(harness, "git.push");
  expect(await run.dispatcher.call(run.context, "git_push", {})).toMatchObject({
    ok: true,
  });
  expect(pushAction(run).destination).toEqual({
    remote: longestRemote,
    ref: longestRef,
  });
  expect(harness.push.call("push").args.slice(-2)).toEqual([
    longestRemote,
    `refs/heads/main:${longestRef}`,
  ]);

  const tooLong: readonly Readonly<Record<string, GitOutcome>>[] = [
    {
      "branch.main.remote": ok(`${longestRemote}e\0`),
      [`remote.${longestRemote}e.url`]: ok("https://example.invalid/a.git\0"),
    },
    { "branch.main.merge": ok(`${longestRef}b\0`) },
  ];
  for (const values of tooLong) {
    const refused = setup();
    readyToPush(refused, values);
    const call = dispatched(refused, "git.push");
    expect(await call.dispatcher.call(call.context, "git_push", {})).toEqual({
      ok: false,
      code: "git_failed",
      reason: "no_upstream",
    });
    expect(call.records.map((entry) => entry.kind)).toEqual([
      "tool_call_allowed",
    ]);
    expect(refused.push.calls).toEqual([]);
  }
});

test("a ref or a remote's name that holds a character a reader would not see, a `<`, or any character outside ASCII is refused before anything is recorded or pushed, so a destination is never escaped", async () => {
  const unseen: readonly Readonly<Record<string, GitOutcome>>[] = [
    { "branch.main.merge": ok("refs/heads/ma\u200cin\0") },
    { "branch.main.merge": ok("refs/heads/main\u2028\0") },
    { "branch.main.merge": ok("refs/heads/ma\ufe0fin\0") },
    { "branch.main.merge": ok("refs/heads/a<b\0") },
    { "branch.main.merge": ok("refs/heads/caf\u00e9\0") },
    { "branch.main.remote": ok("orig\u200bin\0") },
    { "branch.main.remote": ok("orig<in\0") },
  ];
  for (const values of unseen) {
    const harness = setup();
    readyToPush(harness, values);
    const run = dispatched(harness, "git.push");
    const label = JSON.stringify(Object.keys(values));
    expect(
      await run.dispatcher.call(run.context, "git_push", {}),
      label,
    ).toEqual({ ok: false, code: "git_failed", reason: "no_upstream" });
    expect(
      run.records.map((entry) => entry.kind),
      label,
    ).toEqual(["tool_call_allowed"]);
    expect(harness.push.calls, label).toEqual([]);
  }
});

// A push that the repository's own configuration would steer does not run
// (Project Manager decision of 2026-12-28, #450).

/** The settings that refuse a push, as Git writes their names. */
const STEERING_NAMES = Object.freeze([
  "core.sshcommand",
  "core.gitproxy",
  "core.askpass",
  "core.alternaterefscommand",
  "core.unsetenvvars",
  "ssh.variant",
  "credential.helper",
  "credential.https://example.invalid/A.b.helper",
  // Settings that a credential helper reads, not Git.
  "credential.uihelper",
  "credential.https://example.invalid/A.b.uihelper",
  "credential.provider",
  "credential.trace",
  "credential.tracesecrets",
  "credential.httpproxy",
  "credential.httpsproxy",
  "credential.https://example.invalid.oauthtokenendpoint",
  "credential.plaintextstorepath",
  // A name that nobody knows, and an allowed one that is not the variable.
  "credential.somethingnew",
  "credential.username.somethingnew",
  "gc.recentobjectshook",
  "hook.Lint.command",
  "hook.Lint.event",
  "trace2.normaltarget",
  "trace2.perftarget",
  "trace2.eventtarget",
  "push.pushoption",
  "http.proxy",
  "http.https://example.invalid/.proxy",
  "http.curloptresolve",
  "http.https://example.invalid/.curloptresolve",
  "remote.origin.pushurl",
  "remote.origin.receivepack",
  "remote.origin.uploadpack",
  "remote.origin.vcs",
  "remote.origin.proxy",
  // These count for every remote.
  "remote.Another.One.receivepack",
  "remote.Another.One.uploadpack",
  "remote.Another.One.vcs",
  "remote.Another.One.proxy",
  "remotes.origin",
  "url.https://token@example.invalid/.insteadof",
  "url.https://token@example.invalid/.pushinsteadof",
]);

/** Settings of a repository that neither start a program nor move a push. */
const PLAIN_NAMES = Object.freeze([
  "core.repositoryformatversion",
  "core.autocrlf",
  "remote.origin.url",
  "remote.origin.fetch",
  "remote.pushdefault",
  // Another remote than the pushed one, `origin`: Git compares the case.
  "remote.upstream.pushurl",
  "remote.Origin.pushurl",
  "remote.origin.pushurl.pushurl",
  "remote.pushurl",
  "remotes.all",
  "remotes.origin.all",
  "branch.main.remote",
  "branch.main.merge",
  "trace2.eventbrief",
  "push.default",
  "http.sslverify",
  "http.extraheader",
  "credential.username",
  "credential.usehttppath",
  "credential.https://example.invalid/A.b.username",
  "credential.https://example.invalid/A.b.usehttppath",
  "user.email",
  // A listed variable's name as the middle part or in another section.
  "branch.core.sshcommand.remote",
  "alias.proxy",
]);

/** The output of the scoped query: a scope and a name for each setting. */
function scoped(...settings: readonly (readonly [string, string])[]) {
  return ok(settings.map(([scope, name]) => `${scope}\0${name}\0`).join(""));
}

/** Makes `remote` the remote of the branch, instead of `origin`. */
function pushingTo(remote: string): Readonly<Record<string, GitOutcome>> {
  return {
    "branch.main.remote": ok(`${remote}\0`),
    [`remote.${remote}.url`]: ok("https://example.invalid/project.git\0"),
  };
}

/** Runs a push whose settings query answers `reply`. */
async function pushWith(reply: GitOutcome) {
  const harness = setup();
  readyToPush(harness);
  harness.read.answer("--show-scope", reply);
  harness.push.answer("push", ok("To remote\n\tdone\n"));
  return { harness, outcome: await call(harness, "git_push") };
}

test("git_push refuses each setting of the repository's own configuration that steers a push, in every scope of the repository, and takes it from the person's", async () => {
  // Every setting of the list has a name here, so none is untested. The
  // names that a rule of their own refuses are not in the list.
  const named = new Set(
    STEERING_NAMES.map(
      (name) =>
        `${name.slice(0, name.indexOf("."))}${name.slice(name.lastIndexOf("."))}`,
    ).filter(
      (name) =>
        !name.startsWith("credential.") &&
        name !== "remotes.origin" &&
        name !== "remote.pushurl",
    ),
  );
  expect([...named].sort()).toEqual([...PUSH_STEERING_SETTINGS].sort());
  expect(PLAIN_CREDENTIAL_SETTINGS).toEqual(["username", "usehttppath"]);
  const plain = PLAIN_NAMES.map((name) => ["local", name] as const);
  for (const name of STEERING_NAMES) {
    // A scope that this code does not know counts as the repository's.
    for (const scope of ["local", "worktree", "submodule", "unknown", ""]) {
      const { harness, outcome } = await pushWith(
        scoped(...plain, [scope, name], ["command", "protocol.allow"]),
      );
      // The answer holds the code alone: neither the name nor a value.
      expect(outcome, `${scope} ${name}`).toEqual({
        ok: false,
        code: "git_failed",
        reason: "repository_config",
      });
      expect(harness.push.calls, `${scope} ${name}`).toEqual([]);
    }
    for (const scope of ["system", "global", "command"]) {
      const { harness, outcome } = await pushWith(
        scoped([scope, name], ...plain),
      );
      expect(outcome, `${scope} ${name}`).toMatchObject({ ok: true });
      expect(harness.push.calls, `${scope} ${name}`).toHaveLength(1);
    }
  }
});

test("git_push counts a push URL and a group of the pushed remote alone, on an old Git as well", async () => {
  const cases: readonly (readonly [string, string, boolean])[] = [
    ["upstream", "remote.upstream.pushurl", true],
    ["upstream", "remote.origin.pushurl", false],
    ["upstream", "remotes.upstream", true],
    ["upstream", "remotes.origin", false],
    // A remote's name keeps its case, and a group's is written in lower case.
    ["Team.Fork", "remote.Team.Fork.pushurl", true],
    ["Team.Fork", "remote.team.fork.pushurl", false],
    ["Team.Fork", "remote.Fork.pushurl", false],
    ["Team.Fork", "remote.Team.pushurl", false],
    ["Fork", "remotes.fork", true],
  ];
  for (const [remote, name, refused] of cases) {
    for (const old of [false, true]) {
      const label = `${remote} ${name} ${old}`;
      const harness = setup();
      readyToPush(harness, pushingTo(remote));
      harness.read.answer(
        "--show-scope",
        old ? exited(129) : scoped(["local", name]),
      );
      harness.read.answer("--local", ok(`${name}\0`));
      harness.push.answer("push", ok("To remote\n\tdone\n"));
      const outcome = await call(harness, "git_push");
      if (refused) {
        expect(outcome, label).toMatchObject({ reason: "repository_config" });
        expect(harness.push.calls, label).toEqual([]);
      } else {
        expect(outcome, label).toMatchObject({ ok: true, result: { remote } });
        expect(harness.push.calls, label).toHaveLength(1);
      }
    }
  }
});

test("an abort during the check of the repository's own settings reaches its query, and nothing is pushed", async () => {
  for (const old of [false, true]) {
    const harness = setup();
    readyToPush(harness);
    const controller = new AbortController();
    // As the real runner: only a signal that it was given stops the query.
    const abortedQuery = (query: GitCall): GitOutcome => {
      controller.abort();
      return query.signal?.aborted === true ? broke("aborted") : ok();
    };
    harness.read.answer("--show-scope", old ? exited(129) : abortedQuery);
    harness.read.answer("--local", abortedQuery);
    harness.push.answer("push", ok("To remote\n\tdone\n"));
    expect(
      await call(
        {
          ...harness,
          context: { ...harness.context, signal: controller.signal },
        },
        "git_push",
      ),
    ).toEqual({ ok: false, code: "aborted" });
    expect(harness.push.calls).toEqual([]);
  }
});

test("git_push checks the repository's own settings with one query, and with a second one only where Git does not know the first", async () => {
  const { harness } = await pushWith(scoped(["local", "remote.origin.url"]));
  const queries = (of: Harness) =>
    of.read.calls.filter((one) => one.args.includes("--list"));
  expect(queries(harness).map((one) => one.args)).toEqual([
    SCOPED_SETTINGS_ARGS,
  ]);

  // Git before 2.26: every name of the second answer is the repository's.
  const old = async (names: readonly string[]) => {
    const one = setup();
    readyToPush(one);
    one.read.answer("--show-scope", exited(129, "error: unknown option"));
    one.read.answer("--local", ok(names.map((name) => `${name}\0`).join("")));
    one.push.answer("push", ok("To remote\n\tdone\n"));
    const outcome = await call(one, "git_push");
    expect(queries(one).map((entry) => entry.args)).toEqual([
      SCOPED_SETTINGS_ARGS,
      LOCAL_SETTINGS_ARGS,
    ]);
    return { outcome, pushes: one.push.calls.length };
  };
  expect(await old(PLAIN_NAMES)).toMatchObject({
    outcome: { ok: true },
    pushes: 1,
  });
  for (const name of [...STEERING_NAMES, "extensions.worktreeconfig"]) {
    expect(await old([...PLAIN_NAMES, name]), name).toEqual({
      outcome: { ok: false, code: "git_failed", reason: "repository_config" },
      pushes: 0,
    });
  }
});

test("git_push does not push when the repository's own settings cannot be read", async () => {
  const cases: readonly (readonly [GitOutcome, object])[] = [
    [exited(128, "fatal: bad config line 3"), { reason: "failed" }],
    [exited(1), { reason: "failed" }],
    [broke("timeout"), { reason: "timeout" }],
    [broke("too-large"), { code: "answer_too_large" }],
    // An answer that is cut, or that is no list of pairs.
    [ok("local\0remote.origin.url"), { reason: "failed" }],
    [ok("local\0remote.origin.url\0local\0"), { reason: "failed" }],
  ];
  for (const [reply, refusal] of cases) {
    const { harness, outcome } = await pushWith(reply);
    expect(outcome).toMatchObject({ ok: false, ...refusal });
    expect(harness.push.calls).toEqual([]);
  }
  for (const reply of [exited(128), exited(129), ok("remote.origin.url")]) {
    const harness = setup();
    readyToPush(harness);
    harness.read.answer("--show-scope", exited(129));
    harness.read.answer("--local", reply);
    expect(await call(harness, "git_push")).toMatchObject({ reason: "failed" });
    expect(harness.push.calls).toEqual([]);
  }
});

test("a push refused for the repository's own settings leaves its action's record and its call's, which hold no setting", async () => {
  const harness = setup();
  readyToPush(harness);
  harness.read.answer(
    "--show-scope",
    scoped(["local", "url.https://token@example.invalid/.insteadof"]),
  );
  const run = dispatched(harness, "git.push");
  expect(await run.dispatcher.call(run.context, "git_push", {})).toEqual({
    ok: false,
    code: "git_failed",
    reason: "repository_config",
  });
  expect(run.records.map((entry) => entry.kind)).toEqual([
    "tool_action_started",
    "tool_call_allowed",
  ]);
  expect(run.records[1]).toMatchObject({ result: "git_failed" });
  expect(JSON.stringify(run.records)).not.toMatch(/token|insteadof/i);
  expect(harness.push.calls).toEqual([]);
});
