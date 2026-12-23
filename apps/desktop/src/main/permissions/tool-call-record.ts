// The record of an allowed tool call (#37, Project Manager decision of
// 2026-11-26): the `tool_call_allowed` kind of the enforcement records, which
// the tool dispatcher (`tools/tool-dispatcher.ts`) makes and the recorder
// (`file-recorder.ts`) writes. It lives with the format of the records, so
// that the format does not depend on the tools; the dispatcher imports it
// from here.
//
// Its field `callId` (Project Manager decisions of 2026-12-23 on #36) is the
// ID that the dispatcher gives each call, which the `tool_action_started`
// line of the same call carries as well (`tool-action-record.ts`), and so
// does the `shell_start_allowed` line that the enforcement point writes for
// an allowed `run_command` (`enforcement.ts`), so that a reader matches an
// action and a shell start to their call. It joined format version 2 before
// any release had written a line of version 2 (`file-recorder.ts`).
import type {
  AgentId,
  Capability,
  ProviderConnectionId,
  RepositoryId,
  RunId,
} from "@mymandev/protocol";
import { holdsInvisibleCharacter } from "./tool-action-record.ts";

/**
 * The form of a tool's name: lowercase letters, digits, and underscores,
 * starting with a letter, at most 64 characters, which every provider's
 * tool names accept.
 */
export const TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * The form of a call's ID (`callId`), which the Project Manager's decision
 * of 2026-12-23 on #36 gives every tool call: a UUID of version 4 and the
 * variant of RFC 9562, in lower case, exactly as `crypto.randomUUID()`
 * writes it, which is how the dispatcher makes one for every call that
 * reaches the check, before the check. The enforcement point holds the ID
 * that a check gets to this form before it writes it in the record of an
 * allowed shell start. The recorder refuses any other text, an upper-case
 * UUID and a UUID of another version included. It is the dispatcher's own
 * random ID, never the tool-use ID of the AI provider, whose form varies by
 * provider, which the provider controls, and which need not be unique. A
 * reader compares two call IDs for equality only and reads nothing else
 * into one: unlike the UUIDv7 IDs of the protocol beside it, it holds no
 * time.
 */
export const TOOL_CALL_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/**
 * The result code of a recorded call, a closed list: `ok` for an answer with
 * a result, or the refusal of a call that the enforcement point allowed.
 * `unknown_tool` and `denied` come before or at the check, and
 * `record_failed` is the record's own failure, so none is ever recorded.
 * A value may be added under the same format version; a reader accepts a
 * value that it does not know: the refusals of the write tools
 * (`path_denied`, `not_empty`, `exists`, `write_failed`,
 * `content_too_large`, #36, second slice), of the Git tools (`git_failed`),
 * and of `edit_file` (`text_not_found`, `text_not_unique`, #36, Project
 * Manager decision of 2026-12-14) were added this way, and the lines written
 * before them stay readable, as was `shell_failed` of the shell tool (#36,
 * third slice). For a Git tool the record holds the result only, never the
 * reason of `GIT_TOOL_REFUSALS` that the answer carries, and for the shell
 * tool never the reason of `SHELL_TOOL_REFUSALS`.
 *
 * `record_refused` is the one result that is not the code of an answer: the
 * call was refused (`record_failed`) because the record of the action it was
 * about to take could not be made, so nothing ran (`tool-action-record.ts`).
 * Its line is what an attempt with a subject that cannot be recorded leaves
 * on the device; without it such attempts left nothing at all. The line
 * holds no path, since the input named nothing that may be recorded.
 */
export const TOOL_CALL_RECORD_RESULTS = Object.freeze([
  "ok",
  "aborted",
  "invalid_input",
  "repository_unavailable",
  "path_refused",
  "path_denied",
  "not_found",
  "not_a_file",
  "not_a_directory",
  "not_empty",
  "exists",
  "read_failed",
  "write_failed",
  "content_too_large",
  "text_not_found",
  "text_not_unique",
  "git_failed",
  "shell_failed",
  "answer_too_large",
  "answer_has_path",
  "tool_failed",
  "record_refused",
] as const);
export type ToolCallRecordResult = (typeof TOOL_CALL_RECORD_RESULTS)[number];

/**
 * A tool call that the enforcement point allowed, as the dispatcher records
 * it once the call has its answer (#37, Project Manager decision of
 * 2026-11-26). It holds IDs, the tool's name, a capability, a path relative
 * to the repository, a result code, and a time: never the input, the
 * answer, a file's content, or an absolute path.
 */
export interface ToolCallRecord {
  readonly kind: "tool_call_allowed";
  /**
   * The call's ID (`TOOL_CALL_ID_PATTERN`), made by the dispatcher once for
   * the call before the check, and so before anything of the call is
   * recorded. The `tool_action_started` record of the same call holds the
   * same ID, and so does the `shell_start_allowed` record of an allowed
   * `run_command`, so a reader matches them by it, also for two calls of
   * one tool in one run at once. Every line of this kind carries one, also
   * a call that recorded no action: a tool without a subject, such as a
   * read tool, an input that did not parse, a path that the lexical rules
   * refused, and a `record_refused` line, whose ID then matches no action's
   * line.
   */
  readonly callId: string;
  /** The tool's name (`TOOL_NAME_PATTERN`). */
  readonly tool: string;
  /** The capability that the tool needs, which the check allowed. */
  readonly capability: Capability;
  /**
   * The path that the call names, relative to the repository's top-level
   * folder in POSIX form, as it passed `parseRepositoryPath` (`.` for the
   * folder itself), or null when the call names none, or none that passed,
   * or one that `isRecordablePathText` refuses.
   */
  readonly path: string | null;
  readonly result: ToolCallRecordResult;
  readonly runId: RunId;
  readonly agentId: AgentId;
  /** The repository of the allowed request. */
  readonly repositoryId: RepositoryId;
  readonly providerConnectionId: ProviderConnectionId | null;
  /** The time of the answer. */
  readonly at: string;
}

/**
 * Whether a path's text may be recorded: it is well-formed UTF-16 (no lone
 * surrogate, which UTF-8 cannot hold) and holds no character that a reader
 * would not see (`isInvisibleCharacter` of `tool-action-record.ts`:
 * `\p{Cf}`, such as a bidi override, a zero-width character, or the BOM,
 * `\p{DI}`, such as a variation selector or a Hangul filler, and the line
 * and paragraph separators U+2028 and U+2029), which would show a reader of
 * the record another path than the one it holds. The set is the one that an
 * action's subject escapes (Project Manager decision of 2026-12-23 on #36);
 * a tool call's path is not escaped but recorded as null. The read tools'
 * own path rules do not change: such a path is still read, and its record
 * holds a null path.
 */
export function isRecordablePathText(text: string): boolean {
  return text.isWellFormed() && !holdsInvisibleCharacter(text);
}

/**
 * The path of a call's record: `path`, or null when it is text that
 * `isRecordablePathText` refuses. Anything else is given as it is, for the
 * recorder to validate.
 */
export function recordablePath(path: string | null): string | null {
  return typeof path === "string" && !isRecordablePathText(path) ? null : path;
}
