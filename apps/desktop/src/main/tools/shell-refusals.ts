// Why the shell tool refuses a call (#36, third slice: the shell of the
// Project Manager's decision of 2026-11-25). The list lives in a module of
// its own, as `git-refusals.ts` does, so that the tool dispatcher can name
// the reason of its `shell_failed` refusal without importing the shell tool,
// and the shell tool can import `defineTool` from the dispatcher: neither
// module depends on the other at run time.
//
// A refusal is what an answer says when no command ran. A command that ran
// is answered, never refused: a command that exits non-zero, one that the
// wall-clock bound killed, and one that the output bound killed all answer
// what they wrote and say how they ended (`SHELL_COMMAND_ENDS` of
// `shell-process.ts`), because the output of a command that was killed is
// what an agent needs to say what happened. The error text of the system is
// never passed on.

/**
 * Why the shell tool refuses, a closed list (defaults until the Project
 * Manager decides, #450). It is the `reason` of the call refusal
 * `shell_failed`, as `GIT_TOOL_REFUSALS` is the reason of `git_failed`.
 *
 * - `shell_unavailable`: the system's command interpreter is not where it
 *   must be (`cmd.exe` under the system folder on Windows, `/bin/sh`
 *   elsewhere). Nothing ran.
 * - `network_folder`: on Windows, the repository's folder is on a network
 *   share (its real path begins with `\\`, also when the person reaches it
 *   through a drive letter that is mapped to the share), and `cmd.exe`
 *   cannot start a command in such a folder. Nothing ran, and every command
 *   in that repository is refused the same way. That such a repository
 *   stays refused, with a reason of its own, is a Project Manager decision
 *   of 2026-12-24.
 * - `failed`: the process could not be started in another way. Nothing ran.
 *
 * `failed` stays last, as it does in `GIT_TOOL_REFUSALS`, because it covers
 * every failed start that the reasons above it do not name.
 */
export const SHELL_TOOL_REFUSALS = Object.freeze([
  "shell_unavailable",
  "network_folder",
  "failed",
] as const);
export type ShellToolRefusal = (typeof SHELL_TOOL_REFUSALS)[number];
