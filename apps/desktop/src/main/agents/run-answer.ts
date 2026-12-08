// The answer of a run in the project's chat (#30; the Project Manager's
// decision of 2026-11-26: the final answer is written to the chat as the
// agent's message). An executor turns its provider's final text into the
// body of a chat message (`chatAnswerBody`) and posts it with a
// `RunAnswerPoster` while the run is still `running`, before the
// supervisor sends `running -> completed`. The production poster
// (`createRunAnswerPoster`) sends `POST /projects/:projectId/runs/:runId/answer`
// (`RUN_ROUTES.postRunAnswer`) through the account service with the device
// session, so that the API stores the message with the run's agent as its
// author. The route is a public contract change that waits for the Project
// Manager's approval.
import {
  LIMITS,
  PostRunAnswerRequestSchema,
  type AgentId,
  type ProjectId,
  type RunId,
} from "@mymandev/protocol";
import type { AccountService } from "../account.ts";

/**
 * The note that ends an answer cut to fit `LIMITS.messageBody` (default
 * until the Project Manager decides: cut and say so, rather than fail).
 */
export const RUN_ANSWER_CUT_NOTE = "\n\n[The answer was cut to fit the chat.]";

/**
 * One character that a chat message may hold: the protocol's
 * `SAFE_MULTILINE_TEXT_PATTERN`, for a single code point.
 */
const ALLOWED_CHARACTER =
  /^(?:[^\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}\p{DI}]|\n|\t|\u200c|\u200d|\ufe0e|\ufe0f)$/u;

/** A line or paragraph separator, which becomes a line feed. */
const LINE_SEPARATOR = /^[\p{Zl}\p{Zp}]$/u;

/**
 * The body of the chat message that holds `text`, or null when nothing of
 * it fits a message: a carriage return (alone or before a line feed) and a
 * line or paragraph separator become a line feed; every other character
 * that a message may not hold (a control, format, private use, or
 * default-ignorable character, or a lone surrogate) is left out; white
 * space at both ends is trimmed; and a text longer than
 * `LIMITS.messageBody` UTF-16 code units is cut and ends with
 * `RUN_ANSWER_CUT_NOTE`. The result always parses with
 * `PostRunAnswerRequestSchema`. Never throws.
 */
export function chatAnswerBody(text: string): string | null {
  try {
    const kept: string[] = [];
    for (const character of text.replace(/\r\n?/gu, "\n")) {
      if (LINE_SEPARATOR.test(character)) {
        kept.push("\n");
      } else if (ALLOWED_CHARACTER.test(character)) {
        kept.push(character);
      }
    }
    let body = kept.join("").trim();
    if (body.length > LIMITS.messageBody) {
      // Cut in UTF-16 code units, never inside a surrogate pair, so that
      // the body fits whether the limit counts code units or code points.
      const room = LIMITS.messageBody - RUN_ANSWER_CUT_NOTE.length;
      let cut = "";
      for (const character of body) {
        if (cut.length + character.length > room) {
          break;
        }
        cut += character;
      }
      body = cut.trimEnd() + RUN_ANSWER_CUT_NOTE;
    }
    return PostRunAnswerRequestSchema.safeParse({ body }).success ? body : null;
  } catch {
    return null;
  }
}

/** What a poster posts: the run, its agent, and the body. */
export interface RunAnswerPost {
  readonly projectId: ProjectId;
  readonly runId: RunId;
  readonly agentId: AgentId;
  /** A body from `chatAnswerBody`. */
  readonly body: string;
}

/**
 * Why an answer was not posted, a closed list of codes that fit
 * `RUN_EXECUTOR_REASON_PATTERN`:
 *
 * - `answer_refused`: the API refused it (`not_found`, `forbidden`,
 *   `conflict`, or another refusal): for example the run is no longer
 *   `running`, or it already has its answer.
 * - `answer_unavailable`: it was not sent or not answered: the device is
 *   signed out, the API is not reachable, the writes of the account are
 *   too many (`too_soon`, `rate_limited`).
 * - `answer_unknown`: it may have been stored (`unknown`), or the API's
 *   answer names another project, author, or body.
 * - `answer_invalid`: the account service refused the request itself.
 */
export const RUN_ANSWER_POST_FAILURES = Object.freeze([
  "answer_refused",
  "answer_unavailable",
  "answer_unknown",
  "answer_invalid",
] as const);
export type RunAnswerPostFailure = (typeof RUN_ANSWER_POST_FAILURES)[number];

export type RunAnswerPostResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: RunAnswerPostFailure };

/** Posts the answer of a run. Never rejects. */
export type RunAnswerPoster = (
  post: RunAnswerPost,
) => Promise<RunAnswerPostResult>;

const POSTED: RunAnswerPostResult = Object.freeze({ ok: true });

function notPosted(reason: RunAnswerPostFailure): RunAnswerPostResult {
  return Object.freeze({ ok: false, reason });
}

/**
 * The production poster: `postRunAnswer` of the account service's writes.
 * It is sent once: the route has no idempotency key, and a second answer
 * of a run is refused, so a failure is never sent again on its own. The
 * answer must name the project, the run's agent as its author, and the
 * body that was sent.
 *
 * It takes no `AbortSignal`, because the account service's writes have
 * none: `sendWorkspaceAction` waits for the account's background work and
 * then sends with the device session's `callApi`, which stops only at its
 * own timeout (`API_REQUEST_TIMEOUT_MS`). The executor checks the run's
 * abort right before it posts, and stops waiting for the post at the
 * abort, failing the run with `aborted`; a post that was already on its
 * way when the run was aborted still goes, and the API may store the
 * answer of a run that then fails.
 */
export function createRunAnswerPoster(
  account: Pick<AccountService, "sendWorkspaceAction">,
): RunAnswerPoster {
  return async (post: RunAnswerPost): Promise<RunAnswerPostResult> => {
    try {
      const result = await account.sendWorkspaceAction(
        "postRunAnswer",
        { projectId: post.projectId, runId: post.runId },
        { body: post.body },
      );
      if (result.ok) {
        const { message } = result.value;
        return message.projectId === post.projectId &&
          message.author.kind === "agent" &&
          message.author.agentId === post.agentId &&
          message.body === post.body
          ? POSTED
          : notPosted("answer_unknown");
      }
      switch (result.reason) {
        case "invalid":
          return notPosted("answer_invalid");
        case "unknown":
          return notPosted("answer_unknown");
        case "too_soon":
        case "rate_limited":
        case "unavailable":
        case "not_signed_in":
          return notPosted("answer_unavailable");
        default:
          return notPosted("answer_refused");
      }
    } catch {
      return notPosted("answer_unknown");
    }
  };
}
