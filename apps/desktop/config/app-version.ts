import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DESKTOP = fileURLToPath(new URL("..", import.meta.url));

/** The digits of the commit that the version text shows. */
const COMMIT_DIGITS = 7;

/** The full ID of the commit that is checked out, as Git prints it. */
function readHeadCommit(): string {
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: DESKTOP,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 10_000,
    windowsHide: true,
  });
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
  let commit: string;
  try {
    commit = readCommit().trim();
  } catch {
    return version;
  }
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)
    ? `${version} (commit ${commit.slice(0, COMMIT_DIGITS)})`
    : version;
}

/** Vite's `define` for the renderer: `import.meta.env.APP_VERSION`. */
export function appVersionDefine(): Record<string, string> {
  return {
    "import.meta.env.APP_VERSION": JSON.stringify(
      appVersion(readPackageVersion()),
    ),
  };
}
