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
 * - `not_a_repository`: the folder that the repository link resolved is not a
 *   Git working tree any more.
 * - `untrusted`: Git refuses the repository as another user's
 *   (`safe.directory`).
 * - `timeout`: the command ran longer than its limit and was killed.
 * - `no_identity`: the repository configures no `user.name` or no
 *   `user.email`, so a commit would be made under an identity that Git
 *   invented. The agent never sets one (Project Manager decision of
 *   2026-12-07).
 * - `nothing_staged`: a commit of what is staged found nothing staged, or a
 *   commit of named paths found no change in any of them. The Git tools
 *   never stage.
 * - `not_tracked`: a commit names a path that Git does not track yet. A
 *   commit of named paths takes their working-tree content without touching
 *   the index (`--only`), which Git allows only for a path it already knows,
 *   and these tools never stage one. Whoever created the file stages it, or
 *   it is committed with what is staged.
 * - `detached_head`: `HEAD` is not a branch, so there is no branch whose
 *   upstream a push could go to.
 * - `no_upstream`: the branch configures no upstream
 *   (`branch.<name>.remote` and `branch.<name>.merge`). A push goes only
 *   there (Project Manager decision of 2026-12-07).
 * - `behind_upstream`: the branch is behind its upstream as the local
 *   remote-tracking ref knows it. The push is refused rather than brought up
 *   to date, because merging or rebasing changes the working tree (default
 *   until the Project Manager decides).
 * - `push_rejected`: the remote refused the update. Nothing is retried, and
 *   a force is never offered.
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
