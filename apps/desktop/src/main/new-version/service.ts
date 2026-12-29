// The notice of a new version (ADR 0017, decision 5; #713): the packaged
// application asks GitHub which release is the latest and says when it is
// higher than the installed version. It downloads and installs nothing.
//
// The request carries no account, no cookie, no installed version, and
// nothing about the person. A check that fails, in whatever way, changes
// nothing, is not reported, and is made again at the next interval.
import type { ScheduleTimer } from "../runtime.ts";
import { type ApiFetch, readBodyText } from "../session/api-call.ts";
import {
  isHigherVersion,
  parseVersion,
  releasePageUrl,
  type VersionNumber,
  versionOfRelease,
} from "./version.ts";

/** GitHub's answer here leaves out drafts and pre-releases. */
export const LATEST_RELEASE_URL =
  "https://api.github.com/repos/MyManDev/mymandev-ai-workspace/releases/latest";

/** The wait between the start and the first check, so that the start goes first. */
export const FIRST_CHECK_DELAY_MS = 10_000;

/** The time from one check to the next. */
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** How long one check may take, with the whole answer. */
export const CHECK_TIMEOUT_MS = 10_000;

/**
 * A larger answer is not read. It holds the release's notes, which GitHub
 * limits to 125,000 characters, and a list of its files.
 */
export const MAX_RELEASE_ANSWER_BYTES = 256 * 1024;

/**
 * The headers of every check, the same on every device. GitHub asks for a
 * `User-Agent`; without one of its own, Electron would send one with the
 * versions of the application and of Electron. The fixed `Accept-Language`
 * keeps the languages of the system out of the request.
 */
export const CHECK_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  accept: "application/vnd.github+json",
  "accept-language": "en",
  "user-agent": "MyManDev-AI-Workspace",
  "x-github-api-version": "2022-11-28",
});

/** A higher version was released, and the person has not hidden the notice. */
export interface NewVersionNotice {
  readonly availableVersion: string;
  readonly installedVersion: string;
}

export interface NewVersionServiceDeps {
  /** Electron's `app.isPackaged`. A development run contacts nothing. */
  readonly isPackaged: boolean;
  /** Electron's `app.getVersion()`. */
  readonly installedVersion: string;
  /** Production passes Electron's `net.fetch`. */
  readonly fetch: ApiFetch;
  /** Opens an address in the system browser; false when that failed. */
  readonly openExternal: (url: string) => Promise<boolean>;
  /** Defaults to a `setTimeout` that keeps no process alive. */
  readonly scheduleTimer?: ScheduleTimer;
}

export interface NewVersionService {
  /**
   * Begins to check, once the application is ready: after
   * `FIRST_CHECK_DELAY_MS` and then every `CHECK_INTERVAL_MS`. Does nothing
   * when the application is not packaged, when its version is not
   * `MAJOR.MINOR.PATCH`, a second time, and after `close`.
   */
  readonly start: () => void;
  /** The notice to show, or null. */
  readonly notice: () => NewVersionNotice | null;
  /** Calls `listener` after every change. The result removes the listener. */
  readonly onChange: (listener: () => void) => () => void;
  /**
   * Hides the notice until the next start, or until a version that is higher
   * than the hidden one was found. False when none was shown.
   */
  readonly dismiss: () => boolean;
  /**
   * Opens the page of the shown version in the system browser. False when no
   * notice is shown or the browser did not open.
   */
  readonly openPage: () => Promise<boolean>;
  /** Ends the timer and a check that runs, for the quit. */
  readonly close: () => void;
}

function scheduleWithoutHold(
  callback: () => void,
  delayMs: number,
): () => void {
  const timer = setTimeout(callback, delayMs);
  timer.unref();
  return () => clearTimeout(timer);
}

export function createNewVersionService(
  deps: NewVersionServiceDeps,
): NewVersionService {
  const schedule = deps.scheduleTimer ?? scheduleWithoutHold;
  const installed = parseVersion(deps.installedVersion);
  const listeners = new Set<() => void>();
  let started = false;
  let closed = false;
  let cancelNext: (() => void) | null = null;
  let running: AbortController | null = null;
  // The version of the last answer when it is higher than the installed one,
  // and the version whose notice the person hid.
  let available: VersionNumber | null = null;
  let hidden: VersionNumber | null = null;
  let shown: NewVersionNotice | null = null;

  /** Sets the shown notice from the versions and reports a change of it. */
  function update(): void {
    const next =
      installed !== null &&
      available !== null &&
      (hidden === null || isHigherVersion(available, hidden))
        ? available
        : null;
    if (next === (shown?.availableVersion ?? null)) {
      return;
    }
    shown =
      next === null || installed === null
        ? null
        : Object.freeze({
            availableVersion: next,
            installedVersion: installed,
          });
    for (const listener of [...listeners]) {
      listener();
    }
  }

  /** The latest released version, or null for every other answer. */
  async function latestVersion(
    signal: AbortSignal,
  ): Promise<VersionNumber | null> {
    const response = await deps.fetch(LATEST_RELEASE_URL, {
      method: "GET",
      headers: { ...CHECK_HEADERS },
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      signal,
    });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    const text = await readBodyText(response, MAX_RELEASE_ANSWER_BYTES);
    return text === null ? null : versionOfRelease(JSON.parse(text));
  }

  async function check(): Promise<void> {
    const abort = new AbortController();
    running = abort;
    const cancelTimeout = schedule(() => abort.abort(), CHECK_TIMEOUT_MS);
    try {
      const latest = await latestVersion(abort.signal);
      if (latest !== null && installed !== null && !abort.signal.aborted) {
        available = isHigherVersion(latest, installed) ? latest : null;
        update();
      }
    } catch {
      // No answer: the notice stays as it is, and the next check asks again.
    } finally {
      cancelTimeout();
      running = null;
    }
  }

  function checkAfter(delayMs: number): void {
    cancelNext = schedule(() => {
      // The next check is planned first, so that nothing in this one can
      // end the checks. It never overlaps this one, which ends much earlier.
      checkAfter(CHECK_INTERVAL_MS);
      void check();
    }, delayMs);
  }

  return Object.freeze({
    start: () => {
      if (started || closed || !deps.isPackaged || installed === null) {
        return;
      }
      started = true;
      checkAfter(FIRST_CHECK_DELAY_MS);
    },
    notice: () => shown,
    onChange: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dismiss: () => {
      if (shown === null) {
        return false;
      }
      hidden = available;
      update();
      return true;
    },
    openPage: async () => {
      if (shown === null || available === null) {
        return false;
      }
      try {
        return await deps.openExternal(releasePageUrl(available));
      } catch {
        return false;
      }
    },
    close: () => {
      closed = true;
      cancelNext?.();
      cancelNext = null;
      running?.abort();
    },
  });
}
