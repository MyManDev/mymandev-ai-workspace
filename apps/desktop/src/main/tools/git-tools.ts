// The Git tools of an agent's run (#36, second slice; Project Manager
// decision of 2026-11-25: read tools first, then write and Git, then the
// shell). Four tools: `git_status` and `git_diff`, which need `repo.read`,
// and `git_commit` and `git_push`, which need `git.commit` and `git.push`.
// Each names exactly one capability, and the dispatcher
// (`tool-dispatcher.ts`) checks that one before the tool runs; no capability
// is inferred from another, so `git.commit` does not allow a push and
// `repo.read` does not allow a commit.
//
// The Project Manager's decisions of 2026-12-07 that these tools implement:
//
// - A commit uses the person's own Git identity in that repository, and the
//   agent cannot change it. No command of these tools ever sets `user.name`
//   or `user.email`, with `-c`, with an environment variable, or with
//   `--author`; a repository that configures no identity is refused
//   (`no_identity`) instead of letting Git invent one from the machine's
//   user and host name. The identity that is checked is the one Git would
//   really use, which it writes with `git var GIT_AUTHOR_IDENT` and
//   `GIT_COMMITTER_IDENT`: those read `author.*` and `committer.*` as well
//   as `user.*`, so neither a repository that configures only `author.*` is
//   refused for nothing nor one that configures it commits under an identity
//   that was never checked. Both of those commands, and the commit itself,
//   are passed `user.useConfigOnly=true` (`CONFIGURED_IDENTITY_ONLY`):
//   without it Git invents `user@host` from the machine wherever the host
//   name carries a domain, which `git var` then answers instead of failing,
//   and the commit would land under an identity that the repository never
//   configured. The read, write, and Git tools of an agent cannot change
//   the identity: `.git` is refused for reading and for writing at every
//   depth, and these tools set none. A terminal command can, under
//   `terminal.execute` (`shell-tools.ts`), as it can change any file that
//   the person can, with `git config user.name` for example, and a commit
//   then uses whatever identity the configuration names at that moment.
// - Hooks are off, because a hook runs code, which would need
//   `terminal.execute`. Three switches are used, and none covers another:
//   `--no-verify` turns off `pre-commit` and `commit-msg` for a commit and
//   `pre-push` for a push, and nothing else, so `prepare-commit-msg` and
//   `post-commit` would still run; `core.hooksPath` pointed at a folder that
//   does not exist leaves Git no hook file of any name; and
//   `hook.<name>.enabled=false` turns off each hook that the configuration
//   defines, which Git 2.54 and later run without a file (`git-hooks.ts`).
//   One that cannot be turned off this way stops the command
//   (`failed`). `core.hooksPath` and `hook.<name>.enabled` are passed to
//   every command that writes the index or a ref (`hooksOff`),
//   because Git runs `post-index-change` whenever it writes the index and
//   `reference-transaction` whenever it changes a ref: a diff of the working
//   tree, the `git add --intent-to-add` and the `git reset` of a commit as
//   well as the commit itself, and the push; a staged diff, which writes no
//   index, gets them as well. `--no-verify` is passed to the commit and the
//   push, the two commands that take it. The folder is a name under the
//   repository's `.git` that ends in a new random UUID for every command
//   (`NO_HOOKS_FOLDER`), so neither a folder that the repository came with
//   nor one that an earlier command made can hold hooks there. No
//   switch reaches the receiving side of a push to a remote that is a local
//   path or a `file://` URL: Git starts `git-receive-pack` for that
//   repository on this machine without the push's `-c` options, so its
//   `pre-receive`, `update`, `post-receive`, `post-update`, and
//   `reference-transaction` hooks run here. Whether such a push is refused
//   is an open question for the Project Manager.
// - A push goes only to the branch's configured upstream, with the person's
//   existing Git credentials, never a force, and no credential is stored.
//   The remote and the ref come from `branch.<name>.remote` and
//   `branch.<name>.merge`, never from the agent, and `--force`,
//   `--force-with-lease`, `--delete`, `--all`, `--mirror`, and `--tags` are
//   never passed. Nothing reads, writes, or stores a credential, and no
//   credential helper is added or removed: Git finds the person's own.
// - A push's record names the remote and the ref that it pushes to (Project
//   Manager decision of 2026-12-23 on #36). The push reads the remote's name
//   and the ref once, before its action is recorded (`preparePush`), the
//   dispatcher writes both into the action's record (`destination`), and the
//   push then names exactly those to Git (`runPush`), reading neither again:
//   after the record it reads only the names of the settings that would
//   refuse it (below). Git resolves the remote's URL or URLs when it pushes,
//   from the configuration at that moment, so the record does not tell a
//   remote that kept its name and was pointed elsewhere: a change of a
//   remote's URL settings, by a terminal command for example, is shown only
//   by that command's own record (`ToolActionDestination`). A
//   remote or a ref that the rules of `git-push-destination.ts` refuse is no
//   upstream, so a destination is never recorded cut or escaped. The URL is
//   read only to see that it is set, and is never answered or recorded.
//
// The Project Manager's decision of 2026-12-16: a commit that names paths
// may name a path that Git does not track yet, so that an agent holding
// `repo.write` and `git.commit` can commit a file it has just written
// without a person staging it, and without a staging tool of its own. Such
// a path is held to the lexical path rules, to the write deny list, to the
// file system (a regular file of this repository, reached through no link),
// and to Git's index: a name that Git tracks paths under is refused
// (`not_tracked`), because a file written where a tracked folder was would
// otherwise carry the deletion of everything that folder held into the
// commit. It then gets an index entry of its name alone
// (`--intent-to-add`), which is what `git commit --only` needs to take its
// content; the entries are removed again when no commit was made. Nothing
// else about a commit changes: no content is staged, the identity stays the
// repository's own, and the hooks stay off. The same refusal holds where a
// file and a folder of one name replaced each other and the commit would take
// a change of the one that the call does not name (`unnamedChange`).
//
// The Project Manager's second decision of 2026-12-16: the message that
// `git_commit` accepts refuses AI attribution, rather than only being asked
// for none in the prompt of a run. A co-author, a generated-by note, or any
// other line that names an AI as an author or a generator of the commit is
// refused by the message schema (`commit-attribution.ts`), which is where
// every other message rule is held, so that nothing runs and no action is
// recorded. What the rule refuses and what it lets through is in that
// module: a message that talks about this project's own work, the providers
// named in it included, passes.
//
// How a command is run, for all four:
//
// - In the repository's own folder only. The folder that the repository link
//   resolved for this call is held to the same check as a read
//   (`resolveRepositoryRoot` of `read-tools.ts`): it and its real path must
//   each be a folder, not a link, with the identity (device and file number)
//   that the resolution answered, or the call is refused (`path_refused`,
//   `changed`). Git then runs in that real path, with `cwd` and nothing
//   else; no `-C`, no `--git-dir`, and no `--work-tree` is ever passed.
//   Because Git discovers a repository by walking up from `cwd`, the folder
//   must also be the top level of the working tree that Git finds there
//   (`rev-parse --show-cdup` writes nothing), or the call is refused
//   (`not_a_repository`): were the folder's own `.git` to disappear between
//   the check and the command, Git would otherwise use an ancestor folder's
//   repository, and a status would list its paths or a commit would land in
//   it.
// - Never through a shell, and never with agent text in an option. Every
//   command is an argument array (`spawn` with `shell: false`, through
//   `git-exec.ts` for the runner of `git-process.ts`), a path argument comes
//   after `--` and passed `parseRepositoryPath` first, `--literal-pathspecs`
//   turns off pathspec magic, and a message reaches Git as the value of
//   `-m`, so a message that begins with a dash is a message and not an
//   option.
// - With the hardened environment of `git-process.ts`: a fixed executable
//   path, a minimal environment with no `GIT_` variable from the
//   application's own environment, `GIT_TERMINAL_PROMPT=0`, no pager, the C
//   locale, a timeout, and an output limit. The three read commands also
//   allow no transport at all. A push is the one command that needs one, so
//   it runs on a second runner built with `GIT_PUSH_GLOBAL_ARGS` and
//   `buildGitPushEnvironment`: the protocol policy `user` with `ext` still
//   refused, and `core.unsetEnvVars` not cleared, because a repository that
//   sets it is refused a push and the person's own is used. Nothing else
//   differs.
// - Without the maintenance that Git starts by itself after a commit
//   (`NO_AUTO_MAINTENANCE`), and with the configured programs that a command
//   would otherwise run turned off: the file system monitor
//   (`git-process.ts`), for every command; the filter drivers of the
//   repository (`filterOverrideArgs`, as the inspection does), for every
//   command that reads the working tree, which is the status, the diff, and
//   every command of a commit that writes the index: the commit itself,
//   because `git commit --only` re-stages the working-tree content and runs
//   a driver's `clean` or `process` program for it, and the intent-to-add
//   before it and the reset that puts the index back after it, because
//   whenever Git writes the index, whatever its version, it reads again
//   each tracked file whose timestamp is not older than the index (a racily
//   clean entry) and runs a `clean` program for it, and a reset of Git 2.36
//   or later also refreshes the index first, which does the same for a
//   tracked file whose timestamp changed;
//   `.gitattributes`, which chooses the driver, is a file an agent may
//   write. An external diff driver (`--no-ext-diff`) and a textconv filter
//   (`--no-textconv`), for the diff, the one command that writes a patch;
//   submodules (`--ignore-submodules=all`, and for the diff
//   `--submodule=short` as well, so no second Git runs with
//   another repository's configuration); and the hooks. The other commands
//   (`rev-parse`, `config`, `var`, `ls-files --cached`, `symbolic-ref`,
//   and `check-attr`) run none of these. Of the working tree, only
//   `check-attr` reads anything: the `.gitattributes` files.
// - A push that the repository's own configuration would steer does not run
//   (Project Manager decision of 2026-12-28, #450). A push needs a
//   transport, so Git starts the programs that its configuration names for
//   one, to connect and to answer for a credential, and sends the commits
//   where the configuration's URL settings point. Those of the person's
//   global and system configuration are the person's own and are used. When
//   `.git/config`, `config.worktree`, or a file that one of them includes
//   holds one of the settings of `git-push-settings.ts`, which says why each
//   is one, the push is refused (`repository_config`), whether that
//   configuration came with the folder, was written by the person, or was
//   written by a terminal command; a deploy key that one repository sets
//   through `core.sshCommand` is refused with it. The check is the last thing
//   before the push (`checkSettings`). `remote.<remote>.url` is the
//   destination itself and is taken as the repository names it: where it is a
//   local path or a `file://` URL, `git-receive-pack` and the receiving
//   repository's hooks run on this machine (above). The three read commands
//   need none of this: they allow no transport at all.
//
// What an answer holds: plain JSON data with no absolute path and no
// credential. Git's own text is never passed on. The one place where bytes
// that Git wrote reach the agent is the patch of `git_diff`, which holds the
// content of files that the agent may read anyway; every other answer is
// built from fields that this module parsed (the porcelain status, a commit
// ID, a branch name, a remote's name). A remote's URL is never answered,
// since it can hold a token. Every failure of a Git command maps to a fixed
// code (`GIT_TOOL_REFUSALS`); of Git's output, only two refusals are
// recognized by pattern, as the inspection recognizes them: a repository
// that Git calls another user's, and a folder that is no repository.
//
// What these tools do not do: they stage no content (the one `git add` they
// run is `--intent-to-add` over the new files that a commit names, which
// records their names and nothing of what is in them), never amend, never
// commit as another author, never sign a commit or a push, never fetch,
// pull, merge, rebase, or check anything out, never change a ref other than
// through the commit and the push above, and never write a configuration
// value.
import { randomUUID } from "node:crypto";
import path, { type PlatformPath } from "node:path";
import * as z from "zod";
import { REPOSITORY_LIMITS } from "../../shared/ipc-contract.ts";
import {
  displayText,
  FILTER_DRIVER_ARGS,
  STATUS_ARGS,
} from "../git-inspector.ts";
import type {
  GitFailureOutcome,
  GitLimits,
  GitOutcome,
  GitRunner,
} from "../git-process.ts";
import {
  filterOverrideArgs,
  parseFilterDrivers,
  parsePorcelainV2,
  summarizeChanges,
  type PorcelainStatus,
  type StatusEntry,
} from "../git-status.ts";
import { isInvisibleCharacter } from "../permissions/tool-action-record.ts";
import { attributesCommitToAi } from "./commit-attribution.ts";
import { FILTER_AND_HOOK_ARGS, hookOverrideArgs } from "./git-hooks.ts";
import { isBranchRef, isPushDestination } from "./git-push-destination.ts";
import {
  LOCAL_SETTINGS_ARGS,
  localSettingsSteerPush,
  SCOPED_SETTINGS_ARGS,
  scopedSettingsSteerPush,
  UNKNOWN_OPTION_EXIT_CODE,
} from "./git-push-settings.ts";
import type { GitToolRefusal } from "./git-refusals.ts";
import {
  isMissing,
  resolveRepositoryRoot,
  type ReadToolFileSystem,
  type ToolFileStat,
} from "./read-tools.ts";
import {
  MAX_REPOSITORY_PATH_LENGTH,
  parseRepositoryPath,
  type RepositoryPath,
} from "./repository-path.ts";
import { isDeniedWritePath } from "./write-deny-list.ts";
import {
  defineTool,
  type Tool,
  type ToolPrepared,
  type ToolRunContext,
  type ToolRunOutcome,
} from "./tool-dispatcher.ts";

/** The names of the Git tools. */
export const GIT_TOOL_NAMES = Object.freeze({
  status: "git_status",
  diff: "git_diff",
  commit: "git_commit",
  push: "git_push",
} as const);

/**
 * The start of the name of the folder that `core.hooksPath` points at while a
 * Git tool runs: `<repository>/.git/<NO_HOOKS_FOLDER>-<UUID>`, with a new
 * random UUID for every command, which the desktop never creates, so Git
 * finds no hook file there. A fixed name could be there already, with hooks
 * in it, in a repository that the person got from somebody else. A `.git`
 * that is a file, as a linked worktree has, makes the path unreachable as
 * well.
 */
export const NO_HOOKS_FOLDER = "mymandev-tools-no-hooks";

/**
 * The settings of a commit that keep Git from starting its maintenance
 * (`git maintenance run --auto`, and `git gc --auto` before Git 2.29) after
 * it. Maintenance is a process of its own, which can outlast the commit and
 * runs programs that the repository's configuration names, and a commit
 * needs none of it. The person's own commits still start it.
 */
const NO_AUTO_MAINTENANCE = Object.freeze([
  "-c",
  "maintenance.auto=false",
  "-c",
  "gc.auto=0",
]);

/**
 * The bounds of the Git tools:
 *
 * - `maxChanges`: at most this many changed paths are answered by
 *   `git_status`; more is answered with `truncated: true`. The counts of the
 *   summary are of every change, the ones left out included.
 * - `maxDiffBytes`: the most output that one `git_diff` takes. Git writes a
 *   patch as one stream and is killed when it passes the bound, so a larger
 *   diff is refused (`answer_too_large`), not shortened: there is nothing
 *   left to shorten.
 * - `maxDiffPaths` and `maxPathspecBytes`: at most this many paths, and this
 *   many bytes of them, go into one diff's pathspec. A diff over more paths
 *   covers the first of them and is answered with `truncated: true`, because
 *   a command line has a length of its own on Windows.
 * - `maxMessageLength`: the longest commit message, in UTF-16 code units.
 * - `maxCommitPaths`: the most paths that one commit names.
 */
export const GIT_TOOL_LIMITS = Object.freeze({
  maxChanges: 1_000,
  maxDiffBytes: 128 * 1024,
  maxDiffPaths: 200,
  maxPathspecBytes: 16 * 1024,
  maxMessageLength: 4_096,
  maxCommitPaths: 64,
});

/**
 * What one Git command of a tool may take. A command that runs longer is
 * killed (`timeout`), and one that writes more output is killed as well
 * (`answer_too_large`). A push reaches a remote over the network, so it gets
 * the longest time; every other command is local.
 */
export const GIT_TOOL_GIT_LIMITS: Readonly<
  Record<"query" | "status" | "names" | "diff" | "commit" | "push", GitLimits>
> = Object.freeze({
  query: { timeoutMs: 10_000, maxBytes: 64 * 1024 },
  status: { timeoutMs: 30_000, maxBytes: 8 * 1024 * 1024 },
  names: { timeoutMs: 30_000, maxBytes: 1024 * 1024 },
  diff: { timeoutMs: 30_000, maxBytes: GIT_TOOL_LIMITS.maxDiffBytes },
  commit: { timeoutMs: 30_000, maxBytes: 256 * 1024 },
  push: { timeoutMs: 120_000, maxBytes: 256 * 1024 },
});

type Failure = Extract<ToolRunOutcome, { ok: false }>;

/**
 * The names of the folders above a path, the nearest first. A name that is
 * longer than a tool takes is left out: Git answers paths of any length, and
 * all the names above one of them could be a large part of the memory.
 */
function* namesAbove(path: string): Generator<string> {
  for (
    let end = path.lastIndexOf("/", MAX_REPOSITORY_PATH_LENGTH);
    end > 0;
    end = path.lastIndexOf("/", end - 1)
  ) {
    yield path.slice(0, end);
  }
}

function failed(code: Failure["code"], reason?: Failure["reason"]): Failure {
  return Object.freeze(
    reason === undefined ? { ok: false, code } : { ok: false, code, reason },
  );
}

/** A refusal of a Git command, with its own reason. */
function gitFailed(reason: GitToolRefusal): Failure {
  return failed("git_failed", reason);
}

const ABORTED = failed("aborted");

/**
 * Git refuses a repository that belongs to another user (`safe.directory`),
 * and names a folder that is no repository; the inspection
 * (`git-inspector.ts`) recognizes the same two. These are the only two
 * things that any of Git's text decides here, and neither text is passed on.
 */
const UNTRUSTED = /dubious ownership/i;
const NOT_A_REPOSITORY = /not a git repository/i;
/**
 * A remote that refused an update, as Git's advice hints say it. Those hints
 * can be turned off in the repository's configuration
 * (`advice.pushNonFastForward`, `advice.pushUpdateRejected`), so this is only
 * the fallback of `hasRejectedRef`, which reads the flag that `--porcelain`
 * always writes.
 */
const REJECTED = /\brejected\b/i;

/**
 * Whether the porcelain output of a push holds a ref that was rejected: `!`
 * is the flag of such a ref, and a tab follows every flag. Git writes these
 * lines whether the push succeeds or fails, so they are read on both paths.
 */
function hasRejectedRef(stdout: string): boolean {
  return stdout.split("\n").some((line) => line.startsWith("!\t"));
}

/** The code that a failed Git command answers. */
export function outcomeFailure(outcome: GitFailureOutcome): Failure {
  switch (outcome.failure) {
    case "git-missing":
    case "git-unsupported":
      return gitFailed("git_unavailable");
    case "timeout":
      return gitFailed("timeout");
    case "too-large":
      return failed("answer_too_large");
    case "aborted":
      return ABORTED;
    case "exit":
      if (UNTRUSTED.test(outcome.stderr)) {
        return gitFailed("untrusted");
      }
      return NOT_A_REPOSITORY.test(outcome.stderr)
        ? gitFailed("not_a_repository")
        : gitFailed("failed");
    case "spawn":
      return gitFailed("failed");
  }
}

/** The file system that the Git tools read: the read tools' own, in part. */
export type GitToolFileSystem = Pick<ReadToolFileSystem, "realpath" | "lstat">;

export interface GitToolOptions {
  /** The runner of every command but the push (`createSystemGitRunner`). */
  readonly runner: GitRunner;
  /**
   * The runner of the push alone, which allows a transport
   * (`createSystemGitPushRunner`). It must be a second runner: the
   * environment of the first allows no protocol at all.
   */
  readonly pushRunner: GitRunner;
  /** Reads the repository's folder, to hold it to its recorded identity. */
  readonly files: GitToolFileSystem;
  /** The system's path functions, `node:path` by default. */
  readonly pathApi?: PlatformPath;
  /**
   * A new random UUID for the folder of `core.hooksPath` (`hooksOff`),
   * `randomUUID` of `node:crypto` by default.
   */
  readonly newUuid?: () => string;
}

/** A text of a repository, shortened and with invisible characters removed. */
function shown(text: string): string {
  return displayText(text, REPOSITORY_LIMITS.ref);
}

/** A commit ID as Git writes it: 40 or 64 lowercase hexadecimal digits. */
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * What a push resolved before its action is recorded (`preparePush`): the
 * destination, which the record holds, and what the push runs with besides
 * it. Frozen, so that the push reads the destination that was recorded.
 */
interface PushPrepared extends ToolPrepared {
  /** The repository's checked folder (`resolveGitFolder`). */
  readonly root: string;
  /** The branch that `HEAD` is on. */
  readonly branch: string;
  /** The branch's own ref, which the push names for the local side. */
  readonly localRef: string;
}

/**
 * Whether the text holds a control character other than the line feed: NUL,
 * the other C0 controls, DEL, and the C1 controls. A commit message may hold
 * line feeds and nothing else of them, so that it is one text in the log and
 * no carriage return or escape sequence travels in it.
 */
function hasForbiddenControl(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 0x0a) {
      continue;
    }
    if ((code >= 0x00 && code < 0x20) || (code >= 0x7f && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

/**
 * The characters that reorder text: the bidi embeddings and overrides
 * (U+202A to U+202E), the bidi isolates (U+2066 to U+2069), and the two
 * marks (U+200E, U+200F). A commit message is the one text an agent writes
 * that reaches `git log`, a pull request, and the forge without passing
 * `displayText`, so one of these would show a human reviewer another text
 * than the one the commit holds — and reading the change is the control that
 * is relied on elsewhere. The joiners U+200C and U+200D are **not** here:
 * Persian and Hindi need them (Project Manager decision of 2026-12-14).
 */
const REORDERING_CHARACTERS = /[\u202a-\u202e\u2066-\u2069\u200e\u200f]/u;

/** One whitespace character. */
const WHITESPACE = /^\s$/u;

/**
 * Whether the text holds a character a reader can see: anything that is
 * neither whitespace nor a character that the record of an action writes
 * escaped because a reader would not see it (`isInvisibleCharacter` of
 * `tool-action-record.ts`: `\p{Cf}`, such as a zero-width character,
 * `\p{DI}`, such as a variation selector or the Hangul filler U+3164, and
 * the line and paragraph separators), the set that the command of the
 * shell tool is held to as well (`shell-tools.ts`; Project Manager decision
 * of 2026-12-23 on #36). `trim()` alone does not say this, because U+200B
 * and the other zero-width characters are not whitespace, so a message of
 * nothing but them would pass it. A message is never recorded, so this rule
 * protects the readers of `git log` alone. Such a character beside one a
 * reader can see is text and stays: the U+FE0F of an emoji, a zero-width
 * joiner, the U+200C of a Persian word.
 */
function hasVisibleCharacter(text: string): boolean {
  for (const character of text) {
    if (!WHITESPACE.test(character) && !isInvisibleCharacter(character)) {
      return true;
    }
  }
  return false;
}

/**
 * A commit message: text of at most `maxMessageLength` UTF-16 code units
 * that is well-formed (no lone surrogate, which UTF-8 cannot hold), holds no
 * control character but the line feed, holds no character that reorders text
 * (`REORDERING_CHARACTERS`), and holds at least one character a reader can
 * see. A message that these rules refuse is an invalid input
 * (`invalid_input`), as any other input that does not parse. A zero-width
 * joiner or non-joiner is **not** refused: a message in Persian with U+200C
 * is ordinary text, and a message is not recorded on the device, unlike an
 * action's subject.
 *
 * A message that attributes the commit to an AI is refused here as well
 * (`attributesCommitToAi` of `commit-attribution.ts`, Project Manager
 * decision of 2026-12-16): a co-author, a generated-by note, or any other
 * line that names an AI as an author or a generator of this commit. It is
 * refused as the other message rules are (`invalid_input`), so that nothing
 * runs and no action is recorded: the rule belongs in the code and not in
 * the prompt alone, because the history that the attribution would land in
 * may not be rewritten. What the rule refuses and what it deliberately lets
 * through is in that module; a message that merely talks about this
 * project's own work, Claude and the other providers named in it included,
 * passes.
 *
 * **The order of the checks below is part of the rules.** `isWellFormed()`
 * stands before `attributesCommitToAi`, so that the attribution rule reads
 * no text with a lone surrogate in it: it folds and normalizes the message,
 * and normalizing text that UTF-8 cannot hold is a question nobody should
 * have to answer. Moving the attribution call ahead of it would take that
 * protection away without any test turning red for the move alone, which is
 * why the rule itself answers `false` for such a message rather than
 * throwing (`commit-attribution.ts`); a message that is ill-formed is
 * refused by this schema either way.
 */
const CommitMessageSchema = z
  .string()
  .max(GIT_TOOL_LIMITS.maxMessageLength)
  .refine(
    (value) =>
      hasVisibleCharacter(value) &&
      value.isWellFormed() &&
      !hasForbiddenControl(value) &&
      !REORDERING_CHARACTERS.test(value) &&
      !attributesCommitToAi(value),
  );

const StatusInputSchema = z.strictObject({});

/**
 * `git_diff`: no field shows the changes of the working tree against the
 * index, which is what an agent has just written; `staged: true` shows the
 * changes of the index against `HEAD`, which is what a commit without paths
 * would commit; `path` narrows both to one path of the repository.
 */
const DiffInputSchema = z.strictObject({
  path: z.string().optional(),
  staged: z.boolean().optional(),
});

/**
 * `git_commit`: a message, and optionally the paths to commit. Without
 * paths, exactly what is staged is committed. With paths, the working-tree
 * content of those paths is committed, and what is staged for any other path
 * stays staged and uncommitted (`--only`), which is the one way these tools
 * reach a change that nothing staged. A named path may be a file that Git
 * does not track yet (Project Manager decision of 2026-12-16), which is the
 * only thing these tools add to the index, and only its name
 * (`--intent-to-add`); no content is ever staged.
 */
const CommitInputSchema = z.strictObject({
  message: CommitMessageSchema,
  paths: z
    .array(z.string())
    .min(1)
    .max(GIT_TOOL_LIMITS.maxCommitPaths)
    .optional(),
});

const PushInputSchema = z.strictObject({});

type DiffInput = z.infer<typeof DiffInputSchema>;
type CommitInput = z.infer<typeof CommitInputSchema>;

/** One changed path of `git_status`. */
interface StatusChange {
  readonly path: string;
  /** The status of the path in the index, as porcelain v2 writes it. */
  readonly index: string;
  /** The status of the path in the working tree. */
  readonly worktree: string;
  /** Where a renamed or copied path came from, or null. */
  readonly renamedFrom: string | null;
}

/** The path of a status entry, and where a rename came from. */
function entryPaths(entry: StatusEntry): {
  readonly path: string;
  readonly index: string;
  readonly worktree: string;
  readonly renamedFrom: string | null;
} {
  switch (entry.kind) {
    case "changed":
      return {
        path: entry.path,
        index: entry.index,
        worktree: entry.worktree,
        renamedFrom: null,
      };
    case "renamed":
      return {
        path: entry.path,
        index: entry.index,
        worktree: entry.worktree,
        renamedFrom: entry.originalPath,
      };
    case "conflicted":
      return {
        path: entry.path,
        index: entry.code.charAt(0),
        worktree: entry.code.charAt(1),
        renamedFrom: null,
      };
    case "untracked":
    case "ignored":
      return {
        path: entry.path,
        index: "?",
        worktree: "?",
        renamedFrom: null,
      };
  }
}

/** Whether a path of Git's output may be named again by a tool. */
function namable(value: string): boolean {
  return parseRepositoryPath(value).ok;
}

/** The checked folder of `resolveGitFolder`, or why there is none. */
export type GitFolder =
  { readonly root: string; readonly dev: bigint } | Failure;

/** Where Git holds the branches. */
const BRANCHES = "refs/heads/";

/**
 * The repository's folder for one call, held to the identity that the
 * resolution answered, the device that its files lie on, and Git's own view: the
 * folder must be the top level of the working tree that Git finds when it
 * starts there. The Git tools and the file list of a run's context
 * (`tracked-files.ts`) both run Git only in a folder that passed it.
 *
 * The identity check reads the folder alone, so a `.git` that disappears
 * between the check and the command would leave Git to discover an
 * ancestor folder's repository instead, and a status would list that
 * repository's paths, or a commit would land in it. `rev-parse
 * --show-cdup` writes what Git walked up from `cwd` to reach the top
 * level: nothing when the folder is the top level itself, and a relative
 * path when Git found a repository above it, which is refused
 * (`not_a_repository`), as a folder that is no repository at all is.
 */
export async function resolveGitFolder(
  runner: GitRunner,
  files: GitToolFileSystem,
  context: ToolRunContext,
): Promise<GitFolder> {
  const checked = await resolveRepositoryRoot(files, context);
  if (!("root" in checked)) {
    return checked;
  }
  const cdup = await runner.run(
    checked.root,
    ["rev-parse", "--show-cdup"],
    GIT_TOOL_GIT_LIMITS.query,
    context.signal,
  );
  if (!cdup.ok) {
    return outcomeFailure(cdup);
  }
  if (cdup.stdout.trim() !== "") {
    return gitFailed("not_a_repository");
  }
  return { root: checked.root, dev: checked.dev };
}

export function createGitTools(options: GitToolOptions): readonly Tool[] {
  const { runner, pushRunner, files } = options;
  const pathApi = options.pathApi ?? path;
  const newUuid = options.newUuid ?? randomUUID;

  /** The repository's folder for this call (`resolveGitFolder`). */
  function repositoryFolder(context: ToolRunContext): Promise<GitFolder> {
    return resolveGitFolder(runner, files, context);
  }

  /** Runs one command of the read runner in the repository's folder. */
  async function git(
    cwd: string,
    args: readonly string[],
    limits: GitLimits,
    context: ToolRunContext,
  ): Promise<GitOutcome> {
    return runner.run(cwd, args, limits, context.signal);
  }

  /**
   * The `-c` options that turn off the configured programs that `query`
   * lists, for one command. With `FILTER_DRIVER_ARGS`, every filter driver,
   * as the inspection builds the options: `git status` and `git diff` run a
   * driver's program when they compare a file with the index, and a
   * repository's own configuration can name any program there. With
   * `FILTER_AND_HOOK_ARGS`, every hook that the configuration defines as
   * well, for the commands that `hooksOff` names.
   */
  async function programOverrides(
    cwd: string,
    query: readonly string[],
    context: ToolRunContext,
  ): Promise<
    | {
        readonly ok: true;
        readonly args: readonly string[];
        /** The names of the filter drivers that the options turn off. */
        readonly drivers: readonly string[];
      }
    | Failure
  > {
    const outcome = await git(cwd, query, GIT_TOOL_GIT_LIMITS.query, context);
    let names: string;
    if (outcome.ok) {
      names = outcome.stdout;
    } else if (outcome.failure === "exit" && outcome.exitCode === 1) {
      // `git config --get-regexp` exits with 1 when nothing matches.
      names = "";
    } else {
      return outcomeFailure(outcome);
    }
    const drivers = parseFilterDrivers(names);
    const filters = filterOverrideArgs(drivers);
    const hooks = hookOverrideArgs(names);
    // A driver or a hook whose name cannot be written as a `-c` option, too
    // many of them, or names that are too long: the command would run a
    // program, so it does not run.
    return filters === undefined || hooks === undefined
      ? gitFailed("failed")
      : { ok: true, args: [...filters, ...hooks], drivers };
  }

  /**
   * The option that leaves Git no hook file for one command:
   * `core.hooksPath` pointed at a folder that is not there
   * (`NO_HOOKS_FOLDER`), under a name of its own for each command. It does
   * not reach a hook that the configuration defines, so every command that
   * is passed it is also passed the options of `hookOverrideArgs`. Every
   * command of these tools that writes the index or a ref is passed both,
   * because Git runs `post-index-change` whenever it writes the index and
   * `reference-transaction` whenever it changes a ref: both commands of a
   * diff of the working tree, which write the index when they find a file
   * whose timestamp changed while its content did not
   * (`diff.autoRefreshIndex`), the `git add --intent-to-add` of a commit,
   * the commit, the `git reset` that puts the index back after a commit that
   * was not made, and the push, which updates the remote-tracking ref. A
   * staged diff writes no index and is passed them all the same, which
   * changes nothing for it. The status writes no index
   * (`GIT_OPTIONAL_LOCKS=0` of `git-process.ts`), and the other commands
   * (`rev-parse`, `config`, `var`, `ls-files --cached`, `symbolic-ref`,
   * `check-attr`) write neither.
   */
  function hooksOff(root: string): readonly string[] {
    return [
      "-c",
      `core.hooksPath=${pathApi.join(root, ".git", `${NO_HOOKS_FOLDER}-${newUuid()}`)}`,
    ];
  }

  /** Reads the porcelain status of the repository. */
  async function readStatus(
    cwd: string,
    context: ToolRunContext,
  ): Promise<PorcelainStatus | Failure> {
    const overrides = await programOverrides(cwd, FILTER_DRIVER_ARGS, context);
    if (!overrides.ok) {
      return overrides;
    }
    const outcome = await git(
      cwd,
      [...overrides.args, ...STATUS_ARGS],
      GIT_TOOL_GIT_LIMITS.status,
      context,
    );
    if (!outcome.ok) {
      return outcomeFailure(outcome);
    }
    try {
      return parsePorcelainV2(outcome.stdout);
    } catch {
      return gitFailed("failed");
    }
  }

  /** The value of one configuration key, or null when it is not set. */
  async function configValue(
    cwd: string,
    key: string,
    context: ToolRunContext,
  ): Promise<string | null | Failure> {
    const outcome = await git(
      cwd,
      ["config", "-z", "--get", key],
      GIT_TOOL_GIT_LIMITS.query,
      context,
    );
    if (!outcome.ok) {
      // `git config --get` exits with 1 when the key is not set.
      return outcome.failure === "exit" && outcome.exitCode === 1
        ? null
        : outcomeFailure(outcome);
    }
    const value = outcome.stdout.split("\0")[0] ?? "";
    return value.trim() === "" ? null : value;
  }

  /**
   * Null when the repository has the identity that a commit would be made
   * under, and a refusal otherwise. Both idents are asked for, because Git
   * takes the author from `author.*` or `user.*` and the committer from
   * `committer.*` or `user.*`, and a commit needs both; `git var` answers
   * the one Git would really write, and with `user.useConfigOnly=true` it
   * fails instead of answering one it invented from the machine's user and
   * host name or took from the `EMAIL` variable. Neither identity is
   * answered to the agent or recorded: only whether Git has one.
   */
  async function identityIsSet(
    cwd: string,
    context: ToolRunContext,
  ): Promise<Failure | null> {
    for (const ident of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"]) {
      const outcome = await git(
        cwd,
        [...CONFIGURED_IDENTITY_ONLY, "var", ident],
        GIT_TOOL_GIT_LIMITS.query,
        context,
      );
      if (!outcome.ok) {
        // `git var` exits non-zero when there is no identity to write.
        return outcome.failure === "exit"
          ? gitFailed("no_identity")
          : outcomeFailure(outcome);
      }
      if (outcome.stdout.trim() === "") {
        return gitFailed("no_identity");
      }
    }
    return null;
  }

  /**
   * The commit that `HEAD` names, or null when it names none: a branch with
   * no commit yet, or an answer that is not a commit ID.
   */
  async function headCommit(
    cwd: string,
    context: ToolRunContext,
  ): Promise<string | null | Failure> {
    const outcome = await git(
      cwd,
      ["rev-parse", "--verify", "HEAD"],
      GIT_TOOL_GIT_LIMITS.query,
      context,
    );
    if (!outcome.ok) {
      // `rev-parse --verify HEAD` exits non-zero on a branch without a
      // commit, which is a repository where the first commit is still to be
      // made, not a failure.
      return outcome.failure === "exit" ? null : outcomeFailure(outcome);
    }
    const id = outcome.stdout.trim();
    return COMMIT_ID.test(id) ? id : null;
  }

  // ---------------------------------------------------------------- status

  async function status(
    _input: unknown,
    context: ToolRunContext,
  ): Promise<ToolRunOutcome> {
    const folder = await repositoryFolder(context);
    if (!("root" in folder)) {
      return folder;
    }
    const read = await readStatus(folder.root, context);
    if (!("entries" in read)) {
      return read;
    }
    if (context.signal.aborted) {
      return ABORTED;
    }
    const changes: StatusChange[] = [];
    let omitted = 0;
    for (const entry of read.entries) {
      if (entry.kind === "ignored") {
        continue;
      }
      const paths = entryPaths(entry);
      // A path that a tool could not name again is left out and counted, as
      // a listing leaves out `.git` and a secret name: the same rule, so an
      // answer never carries such a name.
      if (
        !namable(paths.path) ||
        (paths.renamedFrom !== null && !namable(paths.renamedFrom))
      ) {
        omitted += 1;
        continue;
      }
      if (changes.length >= GIT_TOOL_LIMITS.maxChanges) {
        continue;
      }
      changes.push(paths);
    }
    const shownChanges = changes.length;
    const kept = read.entries.filter((entry) => entry.kind !== "ignored");
    return {
      ok: true,
      result: {
        branch: read.branch.name === null ? null : shown(read.branch.name),
        detached: read.branch.name === null,
        commit: read.branch.commit,
        upstream:
          read.branch.upstream === null ? null : shown(read.branch.upstream),
        ahead: read.branch.ahead,
        behind: read.branch.behind,
        // The counts cover every change, the ones left out included.
        summary: summarizeChanges(read.entries),
        changes,
        omitted,
        truncated: kept.length - omitted > shownChanges,
      },
    };
  }

  /** A path without the differences of case and of Unicode form. */
  function foldedPath(value: string): string {
    return value.normalize("NFC").toLowerCase().normalize("NFC");
  }

  /**
   * Whether every folder above a path is a folder of this repository: null
   * when it is, a refusal when one of them is a link (`alias`), lies on
   * another device (`other_device`), or cannot be read. Git for Windows does
   * not take a junction for a link: where a tracked folder was replaced by
   * one, it lists the files behind the junction as changes, and it would show
   * and commit their content, which may lie outside the repository.
   *
   * The real path is compared as well, because Node.js calls a junction a
   * folder when its target is not written with a drive letter (a volume's
   * GUID path). The comparison ignores case and the Unicode form, in which
   * Git may hold a tracked path otherwise than the file system does.
   *
   * Below a name that holds nothing there is nothing to read, so the path is
   * a deletion. `seen` keeps the answer for a folder during one call.
   */
  async function linkedFolderRefusal(
    root: string,
    dev: bigint,
    target: RepositoryPath,
    seen: Map<string, Failure | null>,
  ): Promise<Failure | null> {
    let folder = root;
    for (const segment of target.segments.slice(0, -1)) {
      folder = pathApi.join(folder, segment);
      let refusal = seen.get(folder);
      if (refusal === undefined) {
        try {
          const stat = await files.lstat(folder);
          refusal =
            stat.kind === "link" ||
            foldedPath(await files.realpath(folder)) !== foldedPath(folder)
              ? failed("path_refused", "alias")
              : stat.dev !== dev
                ? failed("path_refused", "other_device")
                : null;
        } catch (error) {
          if (isMissing(error)) {
            return null;
          }
          refusal = failed("read_failed");
        }
        seen.set(folder, refusal);
      }
      if (refusal !== null) {
        return refusal;
      }
    }
    return null;
  }

  // ------------------------------------------------------------------ diff

  /**
   * The changed paths that a diff may show: each must pass the lexical path
   * rules, be reached through folders of the repository only
   * (`linkedFolderRefusal`), and, where it still exists in the working tree,
   * be a regular file with one hard link on the repository's device. A hard-linked file is
   * left out for the reason that `read_file` refuses one: another name of it
   * may lie outside the repository, and the diff would show its content.
   * Everything left out this way is counted in `omitted`; a path that the
   * bound of the pathspec cut away is not a refusal and says `truncated`
   * instead.
   *
   * Git takes a path of the pathspec as everything below it as well. Where a
   * file and a folder of one name both changed, one replacing the other, the
   * name `conf` would bring the content of `conf/.env` with it. So a path is
   * left out too when anything below it was, for the same reason as that.
   */
  async function diffablePaths(
    root: string,
    dev: bigint,
    candidates: readonly string[],
  ): Promise<{
    readonly paths: string[];
    readonly omitted: number;
    readonly truncated: boolean;
  }> {
    const paths: string[] = [];
    const seen = new Map<string, Failure | null>();
    /** Every name above a path that was refused, and above one cut away. */
    const aboveRefused = new Set<string>();
    const aboveCut = new Set<string>();
    const addNamesAbove = (names: Set<string>, candidate: string): void => {
      for (const name of namesAbove(candidate)) {
        names.add(name);
      }
    };
    let omitted = 0;
    let truncated = false;
    let bytes = 0;
    for (const candidate of candidates) {
      const parsed = parseRepositoryPath(candidate);
      if (!parsed.ok) {
        omitted += 1;
        addNamesAbove(aboveRefused, candidate);
        continue;
      }
      if ((await linkedFolderRefusal(root, dev, parsed.path, seen)) !== null) {
        omitted += 1;
        addNamesAbove(aboveRefused, candidate);
        continue;
      }
      let stat: ToolFileStat | null;
      try {
        stat = await files.lstat(pathApi.join(root, ...parsed.path.segments));
      } catch {
        // A path that the working tree no longer holds: a deletion, whose
        // content comes from the index or from `HEAD`, not from a file.
        stat = null;
      }
      if (
        stat !== null &&
        (stat.kind !== "file" || stat.nlink !== 1n || stat.dev !== dev)
      ) {
        omitted += 1;
        addNamesAbove(aboveRefused, candidate);
        continue;
      }
      const size = Buffer.byteLength(candidate, "utf8") + 1;
      if (
        paths.length >= GIT_TOOL_LIMITS.maxDiffPaths ||
        bytes + size > GIT_TOOL_LIMITS.maxPathspecBytes
      ) {
        truncated = true;
        addNamesAbove(aboveCut, candidate);
        continue;
      }
      bytes += size;
      paths.push(parsed.path.text);
    }
    const kept = paths.filter((name) => !aboveRefused.has(name));
    return {
      paths: kept.filter((name) => !aboveCut.has(name)),
      omitted: omitted + paths.length - kept.length,
      truncated,
    };
  }

  /** The options of a diff that turn off every program it could run. */
  const DIFF_ARGS = Object.freeze([
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--ignore-submodules=all",
    // Where a file replaced a submodule, or the reverse, the option above
    // does not apply. With `diff.submodule=diff` or `log` in the
    // configuration, Git would then start a second Git in the submodule, which
    // gets none of these options.
    "--submodule=short",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "-U3",
  ]);

  async function diff(
    input: DiffInput,
    context: ToolRunContext,
  ): Promise<ToolRunOutcome> {
    const named = input.path === undefined ? null : input.path;
    if (named !== null) {
      const parsed = parseRepositoryPath(named);
      if (!parsed.ok) {
        return failed("path_refused", parsed.reason);
      }
    }
    const folder = await repositoryFolder(context);
    if (!("root" in folder)) {
      return folder;
    }
    const staged = input.staged === true;
    const overrides = await programOverrides(
      folder.root,
      FILTER_AND_HOOK_ARGS,
      context,
    );
    if (!overrides.ok) {
      return overrides;
    }
    const selection = staged ? ["--staged"] : [];
    // Both commands run with the hooks off: a diff of the working tree writes
    // the index when it finds a file whose timestamp changed while its
    // content did not, and Git runs `post-index-change` for that. A staged
    // diff writes no index, and the options change nothing for it. Without
    // `--no-renames`, Git would name a renamed file by its new name alone, and
    // the old one would reach the patch without a check.
    const names = await git(
      folder.root,
      [
        "--literal-pathspecs",
        ...hooksOff(folder.root),
        ...overrides.args,
        "diff",
        "--name-only",
        "--no-renames",
        "-z",
        ...DIFF_ARGS,
        ...selection,
        ...(named === null ? [] : ["--", named]),
      ],
      GIT_TOOL_GIT_LIMITS.names,
      context,
    );
    if (!names.ok) {
      return outcomeFailure(names);
    }
    if (context.signal.aborted) {
      return ABORTED;
    }
    // Git names a conflicted path more than once.
    const candidates = [...new Set(names.stdout.split("\0"))].filter(
      (name) => name !== "",
    );
    const allowed = await diffablePaths(folder.root, folder.dev, candidates);
    if (context.signal.aborted) {
      return ABORTED;
    }
    let patch = "";
    if (allowed.paths.length > 0) {
      const outcome = await git(
        folder.root,
        [
          "--literal-pathspecs",
          ...hooksOff(folder.root),
          ...overrides.args,
          "diff",
          ...DIFF_ARGS,
          ...selection,
          "--",
          ...allowed.paths,
        ],
        GIT_TOOL_GIT_LIMITS.diff,
        context,
      );
      if (!outcome.ok) {
        return outcomeFailure(outcome);
      }
      patch = outcome.stdout;
    }
    return {
      ok: true,
      result: {
        path: named,
        staged,
        patch,
        files: allowed.paths.length,
        omitted: allowed.omitted,
        truncated: allowed.truncated,
      },
    };
  }

  // ---------------------------------------------------------------- commit

  /**
   * The option that forbids Git to invent an identity: without it Git takes
   * `user@host` from the machine, and the `EMAIL` variable, when the
   * configuration sets none, and `git var` then answers that invented
   * identity rather than failing, wherever the host name carries a domain. It
   * is passed to the check and to the commit itself, so that a repository
   * without an identity is refused on every machine (Project Manager decision
   * of 2026-12-07: a commit uses the person's own Git identity in that
   * repository). It forbids nothing that the configuration sets, `author.*`
   * and `committer.*` included.
   */
  const CONFIGURED_IDENTITY_ONLY = Object.freeze([
    "-c",
    "user.useConfigOnly=true",
  ]);

  /**
   * Whether a named path that Git does not track yet may go into a commit,
   * read from the file system after the lexical rules and the write deny
   * list passed over it: null when it may, a refusal when it may not. It is
   * the leaf of a path under the repository's real folder, so the real path
   * of the folder above it must be that folder itself, which refuses every
   * link, junction, and other spelling on the way (`alias`), and the file
   * itself must be a regular file with one name, on the repository's own
   * device, and reached by the name it has (`other_device`, `hard_link`,
   * `alias`), as the read tools and the write tools hold every path. A path
   * that is gone, or that is a folder, is `nothing_staged`, as a named path
   * with no change of its own is.
   */
  async function newFileRefusal(
    root: string,
    dev: bigint,
    target: RepositoryPath,
  ): Promise<Failure | null> {
    const leaf = pathApi.join(root, ...target.segments);
    const above = pathApi.dirname(leaf);
    let real: string;
    try {
      real = await files.realpath(above);
    } catch (error) {
      return isMissing(error)
        ? gitFailed("nothing_staged")
        : failed("read_failed");
    }
    if (real !== above) {
      return failed("path_refused", "alias");
    }
    let stat: ToolFileStat;
    try {
      stat = await files.lstat(leaf);
    } catch (error) {
      return isMissing(error)
        ? gitFailed("nothing_staged")
        : failed("read_failed");
    }
    if (stat.kind === "link") {
      return failed("path_refused", "alias");
    }
    if (stat.dev !== dev) {
      return failed("path_refused", "other_device");
    }
    if (stat.kind !== "file") {
      return gitFailed("nothing_staged");
    }
    if (stat.nlink !== 1n) {
      return failed("path_refused", "hard_link");
    }
    try {
      if ((await files.realpath(leaf)) !== leaf) {
        // The file's own name in another case, or by a short name.
        return failed("path_refused", "alias");
      }
    } catch (error) {
      return isMissing(error)
        ? gitFailed("nothing_staged")
        : failed("read_failed");
    }
    return null;
  }

  /**
   * Whether Git tracks anything under the name of a new file, which refuses
   * the commit (`not_tracked`). A tracked folder that was deleted and
   * replaced by a regular file of the same name is a path the status reports
   * untracked while the entries under it are still in the index, each listed
   * as a deleted change of its own: `git add --intent-to-add -- lib` then
   * replaces those entries with the one of the file, and `git commit --only
   * -- lib` expands the pathspec over them and records their deletion, so one
   * named path would commit the removal of a whole tracked folder. Git itself
   * is asked (`ls-files --cached` under `<name>/`) rather than the status,
   * because an entry marked `assume-unchanged` or `skip-worktree` is in the
   * index and in no change the status lists. One command covers every new file
   * of the call; a listing that passes the output bound refuses the commit as
   * well, since what it holds was not read.
   */
  async function tracksUnderName(
    root: string,
    fresh: readonly RepositoryPath[],
    context: ToolRunContext,
  ): Promise<Failure | null> {
    const listed = await git(
      root,
      [
        "--literal-pathspecs",
        "ls-files",
        "-z",
        "--cached",
        "--",
        ...fresh.map((target) => `${target.text}/`),
      ],
      GIT_TOOL_GIT_LIMITS.names,
      context,
    );
    if (!listed.ok) {
      return outcomeFailure(listed);
    }
    return listed.stdout === "" ? null : gitFailed("not_tracked");
  }

  /**
   * Refuses the commit when it would take a change that the call does not name
   * (`not_tracked`). A file and a folder of one name cannot both be in a
   * commit, so where one replaced the other, a commit of the one that is there
   * records the deletion of the other, or drops what is staged of it, and the
   * record of the commit would name one path only.
   *
   * A change below a named path always counts. One above it counts when
   * something lies at the named path: a commit of a deletion touches nothing
   * above. That is the way for a file that replaced a folder: the deletions
   * first, in as many commits as they need, and then the file. Git takes no
   * name of a deleted file where a folder is now, so a folder that replaced a
   * file is committed without paths, once it is staged.
   *
   * The status of these tools leaves submodules out, so the staged changes are
   * listed once more with them. This command compares the index with `HEAD`
   * and starts no Git in a submodule. The names are for this check only: they
   * do not make a submodule a path that a call may name.
   */
  async function unnamedChange(
    root: string,
    targets: readonly RepositoryPath[],
    tracked: ReadonlySet<string>,
    overrides: readonly string[],
    context: ToolRunContext,
  ): Promise<Failure | null> {
    const staged = await git(
      root,
      [
        "--literal-pathspecs",
        ...hooksOff(root),
        ...overrides,
        "diff",
        "--staged",
        "--name-only",
        "--no-renames",
        "-z",
        ...DIFF_ARGS,
        // The last one of these options counts.
        "--ignore-submodules=none",
      ],
      // As much as the status may list, so that a large staged change does
      // not refuse a commit of other paths.
      GIT_TOOL_GIT_LIMITS.status,
      context,
    );
    if (!staged.ok) {
      return outcomeFailure(staged);
    }
    const named = new Set(targets.map((target) => target.text));
    const aboveNamed = new Set<string>();
    for (const target of targets) {
      const above = [...namesAbove(target.text)];
      if (above.length === 0) {
        continue;
      }
      try {
        await files.lstat(pathApi.join(root, ...target.segments));
      } catch (error) {
        if (isMissing(error)) {
          continue;
        }
        // What cannot be read may be there.
      }
      for (const name of above) {
        aboveNamed.add(name);
      }
    }
    for (const names of [tracked, staged.stdout.split("\0")]) {
      for (const name of names) {
        if (named.has(name)) {
          continue;
        }
        if (aboveNamed.has(name)) {
          return gitFailed("not_tracked");
        }
        for (const above of namesAbove(name)) {
          if (named.has(above)) {
            return gitFailed("not_tracked");
          }
        }
      }
    }
    return null;
  }

  /**
   * Refuses the commit when the attribute `filter` of one of these paths
   * names a driver that the configuration holds. Such a file is stored in
   * another form than it has in the working tree: Git LFS stores a pointer,
   * and git-crypt the encrypted content. The commit turns every driver off,
   * so it would store the file as it lies there, a secret in the clear among
   * them, and a push would send it.
   *
   * `git check-attr` reads the attributes from the same files as this commit
   * and starts no program. A name that no driver of the configuration has is
   * no reason to refuse: the person's own commit stores such a file as it
   * lies there as well. For a path without a driver Git answers a word such
   * as `unspecified`, which a driver can be named too; its commits are then
   * refused, because the two cannot be told apart.
   *
   * A path with nothing at its name is left out, since a commit of a deletion
   * stores no content. The file system says so and not the status: a file
   * that was taken out of the index only (`git rm --cached`) is listed as
   * deleted, and is not listed as untracked where the repository ignores it,
   * while `--only` stores what lies there.
   */
  async function filteredPath(
    root: string,
    targets: readonly RepositoryPath[],
    drivers: readonly string[],
    context: ToolRunContext,
  ): Promise<Failure | null> {
    if (drivers.length === 0) {
      return null;
    }
    const paths: string[] = [];
    for (const target of targets) {
      try {
        await files.lstat(pathApi.join(root, ...target.segments));
      } catch (error) {
        if (isMissing(error)) {
          continue;
        }
        // What cannot be read may be there, so its attribute decides.
      }
      paths.push(target.text);
    }
    if (paths.length === 0) {
      return null;
    }
    const read = await git(
      root,
      ["check-attr", "-z", "filter", "--", ...paths],
      GIT_TOOL_GIT_LIMITS.names,
      context,
    );
    if (!read.ok) {
      return outcomeFailure(read);
    }
    // The path, the attribute, and its value, each ended by a NUL byte. An
    // answer of another form names no driver that could be trusted.
    const fields = read.stdout.split("\0");
    if (fields.length !== paths.length * 3 + 1) {
      return gitFailed("failed");
    }
    return paths.some((_, index) =>
      drivers.includes(fields[index * 3 + 2] ?? ""),
    )
      ? gitFailed("filtered_path")
      : null;
  }

  /**
   * The same call with a signal of its own, for the command that puts the
   * index back after a commit that was not made: the run's own signal may
   * have aborted while the commit ran, and the runner answers `aborted`
   * without running anything then, which would leave the index holding what
   * this call put in it. That command changes nothing the call answers.
   */
  function settled(context: ToolRunContext): ToolRunContext {
    return { ...context, signal: new AbortController().signal };
  }

  /**
   * Puts the index back after a commit that was not made: the entries that
   * `--intent-to-add` wrote are the only thing this call put in it, and one
   * command sets exactly those paths back to what `HEAD` holds for them
   * (`git reset -q HEAD -- <paths>`).
   *
   * That is the state the path was in before the call wherever `HEAD` has not
   * moved, and the state that leaves nothing staged for it wherever `HEAD`
   * has; which of them it is need not be known. `HEAD` holds no such path
   * when it has not moved, because a path a commit holds while the
   * index holds no entry for it is a staged deletion, which is refused
   * (`not_tracked`), so the entry goes and the file is untracked again. Where
   * `HEAD` moved although the command failed, it holds the path if this
   * commit was written and the command was killed afterwards, and it can hold
   * it if another window's commit landed in that instant; `HEAD`'s content
   * then becomes the entry, so nothing is staged for the path either way and
   * no commit of anyone's is undone. Removing the entry instead would stage
   * the deletion of a file that `HEAD` holds in both of those states, and
   * keeping it would stage that deletion in the second, which is why neither
   * is done and the tree is the measure.
   *
   * With a pathspec, `reset` can do nothing else: Git refuses a mode with
   * paths (`Cannot do hard reset with paths`), so no ref moves, no branch
   * changes, and no file of the working tree is touched; it writes index
   * entries of the named paths and nothing more. A named path is a regular
   * file of the repository (`newFileRefusal`) that Git tracks nothing under
   * (`tracksUnderName`), so a pathspec of it reaches that one entry, where a
   * pathspec that named a folder would reach every entry under it. An unborn
   * `HEAD` is no special case, since Git takes the empty tree for it. It runs
   * with a signal of its own, so that an abort of the run while the commit
   * ran does not keep it from running, and nothing is answered from it: what
   * the call answers is the commit's own refusal. It fails where the commit
   * was stopped while Git held `index.lock`, and the entries then stay: a
   * killed Git cannot remove the lock, and a reset that starts before the
   * kill has ended meets the lock of the commit that still runs.
   *
   * It runs with the hooks and the filter drivers off, as the intent-to-add
   * and the commit do, with the options that the commit read
   * (`overrides`): Git runs `post-index-change` when it writes the index,
   * and whenever it writes the index, whatever its version, it reads again
   * each tracked file whose timestamp is not older than the index (a racily
   * clean entry) and runs a filter driver's `clean` program for it, with or
   * without a refresh, which `-q` skipped before Git 2.36. Git 2.36 and
   * later also refresh the index first, which reads a tracked file whose
   * timestamp changed and runs the program for it as well.
   *
   * It runs no command for an empty list of paths, which is the one form of
   * this command that would not be harmless: `reset` with no pathspec sets
   * the whole index back to `HEAD`, so a commit of what a person staged that
   * failed would unstage it. The callers ask after any commit that was not
   * made, whether or not this call wrote an entry, and this holds them to it.
   */
  async function putIndexBack(
    root: string,
    fresh: readonly RepositoryPath[],
    overrides: readonly string[],
    context: ToolRunContext,
  ): Promise<void> {
    if (fresh.length === 0) {
      return;
    }
    await git(
      root,
      [
        "--literal-pathspecs",
        ...hooksOff(root),
        ...overrides,
        "reset",
        "-q",
        "HEAD",
        "--",
        ...fresh.map((target) => target.text),
      ],
      GIT_TOOL_GIT_LIMITS.commit,
      settled(context),
    );
  }

  async function commit(
    input: CommitInput,
    context: ToolRunContext,
  ): Promise<ToolRunOutcome> {
    const named = input.paths ?? null;
    const paths: string[] = [];
    /** The named paths as the lexical rules read them, in the same order. */
    const targets: RepositoryPath[] = [];
    if (named !== null) {
      for (const value of named) {
        const parsed = parseRepositoryPath(value);
        if (!parsed.ok) {
          return failed("path_refused", parsed.reason);
        }
        // A commit names files, never the whole repository: `.` passes the
        // lexical rules as the root, and `git commit --only -- .` would
        // commit every tracked change, a secret file that the rules refuse
        // to name among them.
        if (parsed.path.segments.length === 0) {
          return failed("path_refused", "dot_segment");
        }
        paths.push(parsed.path.text);
        targets.push(parsed.path);
      }
    }
    const folder = await repositoryFolder(context);
    if (!("root" in folder)) {
      return folder;
    }
    const root = folder.root;

    // The person's own identity in this repository, as Git resolves it: the
    // identity Git would really write, which `git var` answers from
    // `author.*` and `committer.*` as well as `user.*`, and which it refuses
    // to answer at all when it would have to invent one from the machine's
    // user and host name. These tools never set one; a terminal command can,
    // under `terminal.execute`.
    const identity = await identityIsSet(root, context);
    if (identity !== null) {
      return identity;
    }
    if (context.signal.aborted) {
      return ABORTED;
    }

    // These tools stage no content, so a commit of what is staged with
    // nothing staged is refused rather than made empty, and a commit of
    // named paths with no change in any of them is refused as well.
    const read = await readStatus(root, context);
    if (!("entries" in read)) {
      return read;
    }
    /**
     * The named paths that Git does not track yet, in the order they were
     * named: the new files of this commit, which get an index entry of their
     * name alone before it (`--intent-to-add`).
     */
    const fresh: RepositoryPath[] = [];
    /** Every path of a change that the status lists and that Git tracks. */
    const tracked = new Set<string>();
    if (paths.length === 0) {
      if (summarizeChanges(read.entries).staged === 0) {
        return gitFailed("nothing_staged");
      }
    } else {
      // Every named path must be a change that the status lists: either the
      // exact path of a change that Git tracks, or a file that Git does not
      // track yet (Project Manager decision of 2026-12-16). Git expands a
      // pathspec that names a folder, so `["README.md", "src"]` would commit
      // everything under `src`, and a path that matches nothing at all is no
      // reason to commit the others: one such path refuses the whole commit,
      // so a commit can never reach a path that these tools may not name, a
      // tracked `.env` among them.
      const untracked = new Set<string>();
      // The folders that the status collapsed: with `--untracked-files=normal`
      // Git answers a folder whose every entry is untracked as that folder
      // alone (`new/`), so a path named under one of them is a file that Git
      // does not track either. The folder's own name never passes the lexical
      // rules, since it ends with a slash, so only a path under it can be
      // named, and the checks below hold that path to being a regular file of
      // this repository.
      const collapsed: string[] = [];
      for (const entry of read.entries) {
        if (entry.kind === "ignored") {
          continue;
        }
        const entryPath = entryPaths(entry);
        if (entry.kind === "untracked") {
          if (entryPath.path.endsWith("/")) {
            collapsed.push(entryPath.path);
          } else {
            untracked.add(entryPath.path);
          }
          continue;
        }
        tracked.add(entryPath.path);
        if (entryPath.renamedFrom !== null) {
          tracked.add(entryPath.renamedFrom);
        }
      }
      for (const target of targets) {
        const isTracked = tracked.has(target.text);
        const isNew =
          untracked.has(target.text) ||
          collapsed.some((folder) => target.text.startsWith(folder));
        if (isTracked && isNew) {
          // A state that stays `not_tracked`: the status lists the name
          // twice, as a change of the index and as an untracked file, which
          // is what a staged deletion of a file that is there again looks
          // like. Git tracks no such path, so `--only` cannot take it, and an
          // entry of the name would commit the file back as `HEAD` already
          // holds it.
          return gitFailed("not_tracked");
        }
        if (!isTracked && !isNew) {
          return gitFailed("nothing_staged");
        }
        if (isNew) {
          fresh.push(target);
        }
      }
      // The write deny list over a new file, before anything is read. A
      // commit may still carry a change of a tracked
      // `.github/workflows/ci.yml`, which is in the repository already and
      // which the read, write, and Git tools of an agent cannot write,
      // although a terminal command can, under `terminal.execute`; a commit
      // of named paths never adds a file of the deny list to the repository.
      for (const target of fresh) {
        if (isDeniedWritePath(target.segments)) {
          return failed("path_denied");
        }
      }
      // Then the file system, for each new file: a regular file of this
      // repository, reached through no link.
      for (const target of fresh) {
        const refusal = await newFileRefusal(root, folder.dev, target);
        if (refusal !== null) {
          return refusal;
        }
      }
      // A path that Git tracks may be a deletion, and may be spelled in
      // another case than the file system has, so it is not held to all of
      // that. But no link may lead to it: the commit would store the content
      // of a file that may lie outside the repository.
      const seen = new Map<string, Failure | null>();
      for (const target of targets) {
        const refusal = await linkedFolderRefusal(
          root,
          folder.dev,
          target,
          seen,
        );
        if (refusal !== null) {
          return refusal;
        }
      }
      // And Git's own index: a name that holds tracked paths under it would
      // carry their deletion into the commit, also those that no change of the
      // status lists.
      if (fresh.length > 0) {
        const refusal = await tracksUnderName(root, fresh, context);
        if (refusal !== null) {
          return refusal;
        }
      }
    }
    if (context.signal.aborted) {
      return ABORTED;
    }

    // `git commit --only` re-stages the working-tree content of the named
    // paths, which runs a filter driver's `clean` or `process` program, and
    // `.gitattributes`, which chooses the driver, is a file an agent may
    // write. Every command of these tools that reads the working tree turns
    // the drivers off, this one included, and so do the intent-to-add before
    // it and the reset that puts the index back after it, with these same
    // options.
    const overrides = await programOverrides(
      root,
      FILTER_AND_HOOK_ARGS,
      context,
    );
    if (!overrides.ok) {
      return overrides;
    }
    if (targets.length > 0) {
      const refusal = await unnamedChange(
        root,
        targets,
        tracked,
        overrides.args,
        context,
      );
      if (refusal !== null) {
        return refusal;
      }
    }
    const filtered = await filteredPath(
      root,
      targets,
      overrides.drivers,
      context,
    );
    if (filtered !== null) {
      return filtered;
    }
    // What `HEAD` was before the commit, so that the commit can be told from
    // the exit status of a command that was killed after it had written the
    // commit.
    const before = await headCommit(root, context);
    if (typeof before === "object" && before !== null) {
      return before;
    }

    // What lets `--only` take a new file: `git commit --only` is refused for
    // a path that Git does not track, so each new file of this commit gets an
    // index entry of its name alone first (`--intent-to-add`), which records
    // no content and stages nothing. It is the last thing before the commit,
    // it names exactly the new files that this call named and no other path,
    // and the entries are taken out again when no commit was made
    // (`putIndexBack`). After a refusal nothing of the index was written at
    // all; after a failure nothing staged and nothing tracked is left changed,
    // unless `putIndexBack` itself fails, as it does where the commit was
    // stopped while Git held `index.lock`: a killed Git leaves the lock
    // behind, and the reset fails at that same lock.
    // Git writes an entry of one name only, with the one exception that
    // `tracksUnderName` refuses before this: a name that tracked paths lie
    // under, whose entries Git replaces with the file's. What the commit
    // covers is still decided by `--only` with the same paths, so a change
    // that another window stages or writes in that instant cannot reach it.
    // It runs with the hooks and the filter drivers off, as the commit does:
    // Git runs `post-index-change` when it writes the index, and whenever it
    // writes the index it reads again each tracked file whose timestamp is
    // not older than the index (a racily clean entry) and runs a filter
    // driver's `clean` program for it.
    if (fresh.length > 0) {
      const added = await git(
        root,
        [
          "--literal-pathspecs",
          ...hooksOff(root),
          ...overrides.args,
          "add",
          "--intent-to-add",
          "--",
          ...fresh.map((target) => target.text),
        ],
        GIT_TOOL_GIT_LIMITS.commit,
        context,
      );
      if (!added.ok) {
        // Git writes the index before it refuses an ignored path, so an entry
        // of this call can be there even now.
        await putIndexBack(root, fresh, overrides.args, context);
        return outcomeFailure(added);
      }
    }

    const outcome = await git(
      root,
      [
        "--literal-pathspecs",
        ...hooksOff(root),
        ...CONFIGURED_IDENTITY_ONLY,
        ...NO_AUTO_MAINTENANCE,
        ...overrides.args,
        "commit",
        // `--no-verify` alone leaves `prepare-commit-msg` and `post-commit`
        // running; `core.hooksPath` above leaves no hook file, and the
        // overrides turn off the hooks of the configuration. All are passed,
        // because none covers another.
        "--no-verify",
        "--no-gpg-sign",
        // Nothing is read from what a commit writes: the new ID is read with
        // `rev-parse`. Without this, Git writes a summary of the commit,
        // and a large one would pass the output bound of the command, which
        // kills Git after the commit and the ref are already written.
        "--quiet",
        // The documented default of `-m`, passed so that `commit.cleanup`
        // cannot change what the message becomes. It strips trailing
        // whitespace and keeps a line that begins with `#`.
        "--cleanup=whitespace",
        ...(paths.length === 0 ? [] : ["--only"]),
        "-m",
        input.message,
        ...(paths.length === 0 ? [] : ["--", ...paths]),
      ],
      GIT_TOOL_GIT_LIMITS.commit,
      context,
    );

    // Whether the commit was made is read from `HEAD`, not from the exit
    // status: a command that is killed by the timeout or the output bound
    // can have written the commit object and moved the ref already, and
    // answering a failure for a commit that is in the log would have the
    // agent commit it again.
    const after = await headCommit(root, context);
    if (typeof after === "object" && after !== null) {
      // `HEAD` could not be read, so whether the commit was made is not known
      // here; the index is put back all the same, because that asks `HEAD`
      // itself and is right whether or not the commit landed. What the call
      // answers is this failure.
      await putIndexBack(root, fresh, overrides.args, context);
      return after;
    }
    if (after === null || (!outcome.ok && after === before)) {
      await putIndexBack(root, fresh, overrides.args, context);
      return outcome.ok ? gitFailed("failed") : outcomeFailure(outcome);
    }
    const id = after;
    // The command failed while `HEAD` moved, which is answered as this commit,
    // as it was before: either it was written and the command was killed
    // afterwards, or another window's commit landed in that instant and this
    // one failed. Which of the two it was is not read, because the index is
    // put back to what `HEAD` holds either way, which leaves nothing staged
    // for the named paths in both states.
    if (!outcome.ok) {
      await putIndexBack(root, fresh, overrides.args, context);
    }
    const branch = await currentBranch(root, context);
    if (typeof branch === "object" && branch !== null) {
      return branch;
    }
    return {
      ok: true,
      result: {
        commit: id,
        branch: branch === null ? null : shown(branch),
        paths: paths.length === 0 ? null : paths,
      },
    };
  }

  // ------------------------------------------------------------------ push

  /**
   * The branch that `HEAD` is on, null when `HEAD` is not a branch. The full
   * ref is read, and only the line feed that Git writes after it is taken
   * off: Git allows characters in a branch name that JavaScript counts as
   * white space, and its short form of a ref can be the name of another
   * branch. A push of the wrong name would push that other branch.
   */
  async function currentBranch(
    cwd: string,
    context: ToolRunContext,
  ): Promise<string | null | Failure> {
    const outcome = await git(
      cwd,
      ["symbolic-ref", "-q", "HEAD"],
      GIT_TOOL_GIT_LIMITS.query,
      context,
    );
    if (!outcome.ok) {
      // `symbolic-ref -q` exits with 1 when `HEAD` is not a symbolic ref.
      return outcome.failure === "exit" && outcome.exitCode === 1
        ? null
        : outcomeFailure(outcome);
    }
    const ref = outcome.stdout.replace(/\n$/, "");
    return ref.startsWith(BRANCHES) && ref !== BRANCHES
      ? ref.slice(BRANCHES.length)
      : null;
  }

  /**
   * What a push reads before its action is recorded, and every refusal that
   * comes before that record (#36, Project Manager decision of
   * 2026-12-23: the record of a push holds its destination): the
   * repository's checked folder, the branch that `HEAD` is on, and the
   * destination that the branch's upstream configuration names, once the
   * remote is found configured and the branch is not behind it. The
   * dispatcher records the destination, and the push then runs with a
   * frozen copy of this object (`runPush`), reading none of these values
   * again: the record names the remote and the ref that the push names to
   * Git, which resolves the remote's URL or URLs itself when it pushes. A
   * refusal here leaves only the call's record, which holds the refusal, as
   * any refusal before an action's record does: nothing was about to be
   * pushed.
   */
  async function preparePush(
    _input: unknown,
    context: ToolRunContext,
  ): Promise<PushPrepared | Failure> {
    const folder = await repositoryFolder(context);
    if (!("root" in folder)) {
      return folder;
    }
    const root = folder.root;
    const branch = await currentBranch(root, context);
    if (typeof branch === "object" && branch !== null) {
      return branch;
    }
    if (branch === null) {
      return gitFailed("detached_head");
    }
    // The ref that the push names for the local side is built from this
    // name, so the name must make a branch ref that Git accepts.
    const localRef = `${BRANCHES}${branch}`;
    if (!isBranchRef(localRef)) {
      return gitFailed("failed");
    }

    // The destination comes from the branch's own upstream configuration,
    // never from the agent and never from `push.default`, which could push
    // another branch or every matching one.
    const remote = await configValue(root, `branch.${branch}.remote`, context);
    if (typeof remote === "object" && remote !== null) {
      return remote;
    }
    const merge = await configValue(root, `branch.${branch}.merge`, context);
    if (typeof merge === "object" && merge !== null) {
      return merge;
    }
    if (remote === null || merge === null) {
      return gitFailed("no_upstream");
    }
    if (!isPushDestination(remote, merge)) {
      // A remote named like an option, or a ref that is not a branch ref:
      // the push does not run rather than guess what Git would make of it.
      // The same rules bound what the record holds, so a destination that
      // passes them is recorded whole and as it is, and one that does not
      // is never recorded in part (`git-push-destination.ts`).
      return gitFailed("no_upstream");
    }
    // The name must be a remote that the repository configures, so that a
    // push can never be read as a URL or as a ref: `git push <name>` takes
    // anything it can make a destination of. The URL itself is read only to
    // see that it is set, and is never answered.
    const url = await configValue(root, `remote.${remote}.url`, context);
    if (typeof url === "object" && url !== null) {
      return url;
    }
    if (url === null) {
      return gitFailed("no_upstream");
    }
    if (context.signal.aborted) {
      return ABORTED;
    }

    // A branch that is behind its upstream, as the local remote-tracking ref
    // knows it, is refused: bringing it up to date would merge or rebase,
    // which changes the working tree, and no Git tool does that.
    const read = await readStatus(root, context);
    if (!("entries" in read)) {
      return read;
    }
    if (read.branch.behind !== null && read.branch.behind > 0) {
      return gitFailed("behind_upstream");
    }
    if (context.signal.aborted) {
      return ABORTED;
    }
    return Object.freeze({
      ok: true,
      destination: Object.freeze({ remote, ref: merge }),
      root,
      branch,
      localRef,
    } as const);
  }

  /**
   * The `-c` options that turn off every hook that the configuration defines
   * (`hookOverrideArgs`), when the repository's own configuration holds none
   * of the settings that refuse a push to `remote` (`git-push-settings.ts`),
   * and a refusal otherwise (`repository_config`; Project Manager decision of
   * 2026-12-28, #450). Both are read from the same answer. One query, and a
   * second one only for a Git before 2.26, which does not know the first. A
   * query that fails in any other way, and an answer that cannot be read,
   * refuse the push too. Neither the setting nor its value is answered.
   */
  async function checkSettings(
    cwd: string,
    remote: string,
    context: ToolRunContext,
  ): Promise<
    { readonly ok: true; readonly args: readonly string[] } | Failure
  > {
    let steers = scopedSettingsSteerPush;
    let outcome = await git(
      cwd,
      SCOPED_SETTINGS_ARGS,
      GIT_TOOL_GIT_LIMITS.names,
      context,
    );
    if (
      !outcome.ok &&
      outcome.failure === "exit" &&
      outcome.exitCode === UNKNOWN_OPTION_EXIT_CODE
    ) {
      steers = localSettingsSteerPush;
      outcome = await git(
        cwd,
        LOCAL_SETTINGS_ARGS,
        GIT_TOOL_GIT_LIMITS.names,
        context,
      );
    }
    if (!outcome.ok) {
      return outcomeFailure(outcome);
    }
    switch (steers(outcome.stdout, remote)) {
      case false: {
        const hooks = hookOverrideArgs(outcome.stdout);
        return hooks === undefined
          ? gitFailed("failed")
          : { ok: true, args: hooks };
      }
      case true:
        return gitFailed("repository_config");
      case null:
        return gitFailed("failed");
    }
  }

  /**
   * Pushes the branch to the remote and the ref that `preparePush` resolved
   * and the dispatcher recorded, and names no other: neither is read again
   * here, so a change of the branch's upstream after the record changes
   * neither. Git resolves the remote's URL or URLs when it pushes, which the
   * record does not hold (`ToolActionDestination`).
   *
   * Right before the push, the repository's own configuration is checked
   * (`checkSettings`). The check comes after the action's record, so the
   * record of the call holds its refusal.
   */
  async function runPush(
    _input: unknown,
    context: ToolRunContext,
    prepared: PushPrepared,
  ): Promise<ToolRunOutcome> {
    if (context.signal.aborted) {
      return ABORTED;
    }
    const { root, branch, localRef, destination } = prepared;
    const hooks = await checkSettings(root, destination.remote, context);
    if (!hooks.ok) {
      return hooks;
    }
    const outcome = await pushRunner.run(
      root,
      [
        ...hooksOff(root),
        ...hooks.args,
        "push",
        // Machine-readable output, so that a rejection is read from a flag
        // and not from Git's text.
        "--porcelain",
        "--no-verify",
        "--no-signed",
        "--no-follow-tags",
        "--recurse-submodules=no",
        destination.remote,
        `${localRef}:${destination.ref}`,
      ],
      GIT_TOOL_GIT_LIMITS.push,
      context.signal,
    );
    if (!outcome.ok) {
      // A remote that refused the update: Git writes the porcelain lines of
      // every ref it tried to standard output, the `!` flag of a rejected one
      // among them, and only then exits non-zero, so the flag decides here as
      // it does for a push that exits zero. Git's advice hints, which repeat
      // the word "rejected" on standard error, are read only as a fallback:
      // `advice.pushNonFastForward=false` of the repository turns them off,
      // while the flag is always written. No text is passed on.
      return outcome.failure === "exit" &&
        (hasRejectedRef(outcome.stdout) || REJECTED.test(outcome.stderr))
        ? gitFailed("push_rejected")
        : outcomeFailure(outcome);
    }
    if (hasRejectedRef(outcome.stdout)) {
      return gitFailed("push_rejected");
    }
    // `=` is the flag of a ref that was already up to date.
    const upToDate = outcome.stdout
      .split("\n")
      .some((line) => line.startsWith("=\t"));
    return {
      ok: true,
      result: {
        branch: shown(branch),
        remote: shown(destination.remote),
        ref: shown(destination.ref),
        result: upToDate ? "up_to_date" : "pushed",
      },
    };
  }

  return Object.freeze([
    defineTool({
      name: GIT_TOOL_NAMES.status,
      capability: "repo.read",
      input: StatusInputSchema,
      run: status,
    }),
    defineTool({
      name: GIT_TOOL_NAMES.diff,
      capability: "repo.read",
      input: DiffInputSchema,
      recordPath: (input) => {
        if (input.path === undefined) {
          return null;
        }
        const parsed = parseRepositoryPath(input.path);
        return parsed.ok ? parsed.path.text : null;
      },
      run: diff,
    }),
    defineTool({
      name: GIT_TOOL_NAMES.commit,
      capability: "git.commit",
      input: CommitInputSchema,
      recordPath: (input) => {
        const parsed = parseRepositoryPath(commitSubject(input));
        return parsed.ok ? parsed.path.text : null;
      },
      // The part of the working tree that the commit covers: the one path
      // when it covers exactly one, `.` otherwise (`MUTATING_SUBJECT_KINDS`).
      recordSubject: { kind: "path", of: (input) => commitSubject(input) },
      run: commit,
    }),
    defineTool({
      name: GIT_TOOL_NAMES.push,
      capability: "git.push",
      input: PushInputSchema,
      // A push covers whatever the commits hold, so its subject is the whole
      // repository.
      recordSubject: { kind: "path", of: () => "." },
      // The remote and the ref that the push names are resolved before the
      // action is recorded, and the record holds them (Project Manager
      // decision of 2026-12-23).
      prepare: preparePush,
      run: runPush,
    }),
  ]);
}

/**
 * What a commit's action covers, for the record before it
 * (`MUTATING_SUBJECT_KINDS`): the one path when the commit names exactly
 * one, and `.` for the whole repository otherwise, so that two tools never
 * choose differently. The dispatcher holds the value to the lexical path
 * rules before anything is recorded.
 */
function commitSubject(input: CommitInput): string {
  const paths = input.paths;
  return paths !== undefined && paths.length === 1 ? (paths[0] ?? ".") : ".";
}
