// The steps of a run that every provider executor takes the same way (#30,
// #31): a failure with its code, settling at once on an abort, the check of
// `provider.use` before each request, the text of the run's first message,
// the size of a request's body, and the mark of a credential. One copy, so that the Claude executor
// (`claude-executor.ts`) and the Codex executor (`codex-executor.ts`) say the
// same thing to the model, check the same request, and stop the same way.
//
// Nothing here knows a wire: each executor puts the texts below in its own
// provider's blocks. This module must not import a provider SDK.
import { createHash } from "node:crypto";
import type { PermissionRequest } from "@mymandev/permissions";
import type { ProviderConnectionId } from "@mymandev/protocol";
import type { RunContext } from "./run-context.ts";
import type { RunExecution } from "./run-executor.ts";

/** A failure of the run with its code; never leaves the executor. */
export class RunFailure extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

/** Fails the run with `reason`. */
export function fail(reason: string): never {
  throw new RunFailure(reason);
}

/**
 * `promise`, or a failure with `aborted` as soon as `signal` aborts, so
 * that the executor settles at once after an abort, also while a step that
 * does not take the signal still runs.
 */
export function untilAborted<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new RunFailure("aborted"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new RunFailure("aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error("rejected"));
      },
    );
  });
}

/** The `provider.use` request of the run's agent on its connection. */
export function providerUseRequest(
  execution: RunExecution,
  providerConnectionId: ProviderConnectionId,
): PermissionRequest {
  return {
    agentId: execution.run.agentId,
    capability: "provider.use",
    providerConnectionId,
  } as PermissionRequest;
}

/** Whether an allowed check is the `provider.use` of the run's connection. */
export function checkedProviderUse(
  request: PermissionRequest,
  execution: RunExecution,
  providerConnectionId: ProviderConnectionId,
): boolean {
  return (
    request.capability === "provider.use" &&
    request.agentId === execution.run.agentId &&
    "providerConnectionId" in request &&
    request.providerConnectionId === providerConnectionId
  );
}

/** The first message's block of the file list. */
export function fileListText(
  repository: Extract<RunContext["repository"], { included: true }>,
): string {
  return [
    `<repository_files truncated="${repository.truncated ? "true" : "false"}">`,
    ...repository.files,
    "</repository_files>",
  ].join("\n");
}

/**
 * The first message's block of the request: `listed` while the file list
 * goes with it, false once a recheck of `repo.read` left it out. What it
 * says of the list holds for both listers: the files that Git tracks
 * (`../tools/tracked-files.ts`) and the walk where there is no repository.
 */
export function requestText(context: RunContext, listed: boolean): string {
  const repository = context.repository;
  const about = repository.included
    ? listed
      ? "The repository's files are listed above. A file that Git does not track yet can be missing from the list, and a deleted file can still be in it: list_directory shows a folder as it is now. You may read the files with the tools."
      : "The repository is no longer available to you; its tools answer as refused."
    : repository.reason === "no_repository"
      ? "This request has no repository."
      : "The repository is not available to you.";
  return [about, "<request>", context.message.body, "</request>"].join("\n");
}

/** The UTF-8 size of `value`'s JSON text. */
export function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

/** A count of tokens as a provider reports it, or 0 for anything else. */
export function tokenCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : 0;
}

/**
 * The mark of a credential: two credentials have the same one only when both
 * their key and their model are the same. While a run waits for a person, its
 * executor keeps this in the place of the key, to see afterwards whether the
 * history still holds what is bound to another key or model.
 */
export function credentialMark(apiKey: string, model: string): string {
  return createHash("sha256")
    .update(JSON.stringify([apiKey, model]))
    .digest("hex");
}

/**
 * A text as long as the longest model ID that either executor sends
 * (`CLAUDE_MODEL_PATTERN`, `CODEX_MODEL_PATTERN`), to measure a request whose
 * model is not known yet.
 */
export const LONGEST_MODEL_ID = "m".repeat(128);
