// Why a Git tool refuses a call (#36, second slice: the Git tools of the
// Project Manager's decision of 2026-11-25). The list lives in a module of
// its own, so that the tool dispatcher can name the reason of its
// `git_failed` refusal without importing the Git tools, and the Git tools
// can import `defineTool` from the dispatcher: neither module depends on
// the other at run time.
//
// Git's own text never reaches an agent. Every failure of a Git command maps
// to one of these codes, and the code is all that an answer and the on-device
// record hold (the record holds the result `git_failed`, never the reason).

/**
 * Why a Git tool refuses, a closed list. It is the `reason` of the call
 * refusal `git_failed`, as `REPOSITORY_PATH_REFUSALS` is the reason of
 * `path_refused`.
 *
 * - `git_unavailable`: no `git` was found, it is older than
 *   `MIN_GIT_VERSION`, or its version check failed: `git version` could not
 *   run, failed, or wrote no version that can be read (one that passed its
 *   time limit is `timeout`). Nothing ran.
 * - `not_a_repository`: the folder that the repository link resolved is not
 *   a Git working tree any more, or it is no longer the top level of the one
 *   Git finds when it starts there, which would be a folder above it.
 * - `untrusted`: Git refuses the repository as another user's
 *   (`safe.directory`).
 * - `timeout`: the command ran longer than its limit and was killed.
 * - `no_identity`: the repository configures no identity, so a commit would
 *   be made under one that Git invented from the machine's user and host
 *   name. What is checked is the identity Git would really write (`git var
 *   GIT_AUTHOR_IDENT` and `GIT_COMMITTER_IDENT`), which reads `author.*` and
 *   `committer.*` as well as `user.*`. The Git tools never set one (Project
 *   Manager decision of 2026-12-07); a terminal command can, under
 *   `terminal.execute`.
 * - `nothing_staged`: a commit of what is staged found nothing staged, or a
 *   commit of named paths found a named path that is no change of its own:
 *   every named path must be the exact path of a non-ignored change that
 *   the status lists and that Git tracks, or a file that Git does not track
 *   yet, which the status lists by its own path or, where it collapsed a
 *   folder whose every entry is untracked, as that folder. A folder, which
 *   Git would expand over everything under it, a path with no change, and a
 *   new file that is gone or is a folder when it is read are all refused.
 *   The Git tools stage no content.
 * - `not_tracked`: a commit names a path that it cannot take alone, because
 *   Git holds something else under that name. Three states, and no other
 *   reaches it: the status lists the name
 *   twice, as a change of the index and as an untracked file, which is what
 *   a staged deletion of a file that is there again looks like, where
 *   `--only` can take no such path and an entry of the name would commit the
 *   file back as `HEAD` already holds it; a file replaced a folder of its
 *   name, or a submodule, or the reverse, and the commit would take a change
 *   of the other one that the call does not name; or Git tracks paths under
 *   the name
 *   (`ls-files --cached`), which a tracked folder deleted and replaced by a
 *   file of its name does, where the commit would record the deletion of
 *   every one of them. A path that is only untracked is committed by name
 *   since the Project Manager's decision of 2026-12-16: it is the new file
 *   that the commit covers.
 * - `filtered_path`: a commit names a path that a filter driver of Git
 *   stores in another form, as Git LFS and git-crypt do. The Git tools turn
 *   every driver off, because it is a program that the configuration names,
 *   so the commit would store the file as it lies in the working tree.
 *   Nothing was written. A commit without paths is not refused: it takes
 *   the content as it was staged.
 * - `detached_head`: `HEAD` is not a branch, so there is no branch whose
 *   upstream a push could go to.
 * - `no_upstream`: the branch configures no upstream
 *   (`branch.<name>.remote` and `branch.<name>.merge`), or what it
 *   configures is no destination of this repository: a remote that is not a
 *   plain name, a remote with no `remote.<name>.url`, or a ref that is not a
 *   branch ref in a spelling Git accepts. A push goes only to the branch's
 *   upstream (Project Manager decision of 2026-12-07).
 * - `behind_upstream`: the branch is behind its upstream as the local
 *   remote-tracking ref knows it. The push is refused rather than brought up
 *   to date, because merging or rebasing changes the working tree.
 * - `repository_config`: the repository's own Git configuration holds one of
 *   the settings of `git-push-settings.ts`, which can start a program during
 *   the push or change where the push goes (Project Manager decision of
 *   2026-12-28, #450). The same setting in the person's global or system
 *   configuration refuses nothing. The answer names neither the setting nor
 *   its value, since both can hold a URL with a token. Nothing was pushed.
 * - `push_rejected`: the remote refused the update, as the `!` flag of the
 *   ref in the output of `git push --porcelain` says. Nothing is retried,
 *   and a force is never offered.
 * - `failed`: Git failed in a way that none of the codes above names.
 */
export const GIT_TOOL_REFUSALS = Object.freeze([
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
] as const);
export type GitToolRefusal = (typeof GIT_TOOL_REFUSALS)[number];
