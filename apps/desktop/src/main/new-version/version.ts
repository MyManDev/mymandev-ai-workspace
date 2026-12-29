// The versions of the notice of a new version (ADR 0017, decision 5): how
// the tag of a release is read, how two versions are compared, and the
// address of a release's page. Pure functions, without a request.
import * as z from "zod";
import { VERSION_NUMBER_PATTERN } from "../../shared/ipc-contract.ts";

/** The page of one release on GitHub, without its tag. */
const RELEASE_PAGE_BASE =
  "https://github.com/MyManDev/mymandev-ai-workspace/releases/tag/";

/**
 * A version that was checked: `MAJOR.MINOR.PATCH`, each number with at most
 * 6 digits and no leading zero. Only `parseVersion` and `versionOfRelease`
 * make one, so that a text that was not checked reaches no address.
 */
export type VersionNumber = string & { readonly __checked: "VersionNumber" };

/** `text` as a checked version, or null when it has another form. */
export function parseVersion(text: string): VersionNumber | null {
  return VERSION_NUMBER_PATTERN.test(text) ? (text as VersionNumber) : null;
}

/** The only parts of GitHub's answer that are read. */
const LatestReleaseSchema = z.object({
  tag_name: z.string(),
  draft: z.literal(false),
  prerelease: z.literal(false),
});

/**
 * The version of GitHub's answer about the latest release, or null. The tag
 * must have the exact form `vMAJOR.MINOR.PATCH`, and the answer must say
 * that the release is neither a draft nor a pre-release. Nothing else of the
 * answer is read, above all none of its addresses.
 */
export function versionOfRelease(answer: unknown): VersionNumber | null {
  const parsed = LatestReleaseSchema.safeParse(answer);
  if (!parsed.success || !parsed.data.tag_name.startsWith("v")) {
    return null;
  }
  return parseVersion(parsed.data.tag_name.slice(1));
}

/** Whether `version` is higher than `other`, compared number by number. */
export function isHigherVersion(
  version: VersionNumber,
  other: VersionNumber,
): boolean {
  const others = other.split(".").map(Number);
  for (const [index, number] of version.split(".").map(Number).entries()) {
    const difference = number - (others[index] ?? 0);
    if (difference !== 0) {
      return difference > 0;
    }
  }
  return false;
}

/** The address of the release's page, from a constant and a checked version. */
export function releasePageUrl(version: VersionNumber): string {
  return `${RELEASE_PAGE_BASE}v${version}`;
}
