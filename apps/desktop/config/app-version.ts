import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DESKTOP = fileURLToPath(new URL("..", import.meta.url));

/** The digits of the commit that the version text shows. */
const COMMIT_DIGITS = 7;

function git(...args: string[]): string {
  return execFileSync("git", args, {
    cwd: DESKTOP,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 10_000,
    windowsHide: true,
  });
}

/** The full ID of the commit that is checked out, as Git prints it. */
function readHeadCommit(): string {
  return git("rev-parse", "HEAD");
}

/**
 * The full ID of the commit that is checked out, or null without Git or
 * outside a repository.
 */
export function headCommit(
  readCommit: () => string = readHeadCommit,
): string | null {
  let commit: string;
  try {
    commit = readCommit().trim();
  } catch {
    return null;
  }
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit) ? commit : null;
}

/** Whether a file of the repository, also a new one, is not committed. */
export function hasUncommittedChanges(): boolean {
  return git("status", "--porcelain").trim() !== "";
}

/** The desktop package's version, from its package.json. */
export function readPackageVersion(): string {
  const manifest = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { readonly version: string };
  return manifest.version;
}

/**
 * The version that the About screen shows, for example
 * "0.0.0 (commit 1a2b3c4)". The commit is the one that is checked out when
 * the build or the development server starts; changes that are not committed
 * do not show. Without Git, or outside a repository, the text is the
 * version alone, and the build goes on.
 */
export function appVersion(
  version: string,
  readCommit: () => string = readHeadCommit,
): string {
  const commit = headCommit(readCommit);
  return commit === null
    ? version
    : `${version} (commit ${commit.slice(0, COMMIT_DIGITS)})`;
}

/** Vite's `define` for the renderer: `import.meta.env.APP_VERSION`. */
export function appVersionDefine(): Record<string, string> {
  return {
    "import.meta.env.APP_VERSION": JSON.stringify(
      appVersion(readPackageVersion()),
    ),
  };
}
