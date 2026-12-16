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
 * Why a Git tool refuses, a closed list (defaults until the Project Manager
 * decides). It is the `reason` of the call refusal `git_failed`, as
 * `REPOSITORY_PATH_REFUSALS` is the reason of `path_refused`.
 *
 * - `git_unavailable`: no `git` was found, or it is older than
 *   `MIN_GIT_VERSION`. Nothing ran.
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
 *   `committer.*` as well as `user.*`. The agent never sets one (Project
 *   Manager decision of 2026-12-07).
 * - `nothing_staged`: a commit of what is staged found nothing staged, or a
 *   commit of named paths found a named path that is no change of its own:
 *   every named path must be a non-ignored change that the status lists,
 *   either the exact path of a change that Git tracks or a file that Git
 *   does not track yet, so a folder, which Git would expand over everything
 *   under it, and a path with no change are both refused. The Git tools
 *   stage no content.
 * - `not_tracked`: a commit names a path that the status lists twice, as a
 *   change of the index and as an untracked file, which is what a staged
 *   deletion of a file that is there again looks like. Git tracks no such
 *   path, so `--only` cannot take it, and an index entry of the name would
 *   commit the file back as `HEAD` already holds it. A path that is only
 *   untracked is committed by name since the Project Manager's decision of
 *   2026-12-16: it is the new file that the commit covers.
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
 *   to date, because merging or rebasing changes the working tree (default
 *   until the Project Manager decides).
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
  "detached_head",
  "no_upstream",
  "behind_upstream",
  "push_rejected",
  "failed",
] as const);
export type GitToolRefusal = (typeof GIT_TOOL_REFUSALS)[number];
