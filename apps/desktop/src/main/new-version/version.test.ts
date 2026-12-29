import { expect, test } from "vitest";
import {
  isHigherVersion,
  parseVersion,
  releasePageUrl,
  type VersionNumber,
  versionOfRelease,
} from "./version.ts";

function version(text: string): VersionNumber {
  const parsed = parseVersion(text);
  if (parsed === null) {
    throw new Error(`${text} is not a version.`);
  }
  return parsed;
}

const RELEASE = { tag_name: "v1.2.3", draft: false, prerelease: false };

test("a version has three numbers of at most 6 digits without a leading zero, and nothing else", () => {
  for (const text of ["0.0.0", "1.2.3", "10.20.30", "999999.999999.999999"]) {
    expect(parseVersion(text)).toBe(text);
  }
  for (const text of [
    "",
    "1",
    "1.2",
    "1.2.3.4",
    "01.2.3",
    "1.02.3",
    "1.2.03",
    "1.2.00",
    "1000000.0.0",
    "1.2.1000000",
    "v1.2.3",
    "1.2.3-beta.1",
    "1.2.3+build",
    " 1.2.3",
    "1.2.3 ",
    "1.2.3\n",
    "\n1.2.3",
    "1.2.3/../../x",
    "1.-2.3",
    "1.2.x",
    "\u0661.2.3",
  ]) {
    expect(parseVersion(text), JSON.stringify(text)).toBeNull();
  }
});

test("a release's version comes from a tag of the exact form v and a version", () => {
  expect(versionOfRelease(RELEASE)).toBe("1.2.3");
  for (const tag of [
    "1.2.3",
    "vv1.2.3",
    "V1.2.3",
    "v1.2",
    "v01.2.3",
    "v1.2.3-rc.1",
    "v1.2.3\n",
    "desktop-v1.2.3",
    "https://example.invalid/v1.2.3",
    "",
    null,
    123,
    ["v1.2.3"],
  ]) {
    expect(
      versionOfRelease({ ...RELEASE, tag_name: tag }),
      JSON.stringify(tag),
    ).toBeNull();
  }
});

test("a draft, a pre-release, and an answer that does not say so give no version", () => {
  for (const answer of [
    { ...RELEASE, draft: true },
    { ...RELEASE, prerelease: true },
    { ...RELEASE, draft: undefined },
    { ...RELEASE, prerelease: undefined },
    { ...RELEASE, prerelease: "false" },
    { message: "Not Found" },
    [RELEASE],
    "v1.2.3",
    null,
    undefined,
  ]) {
    expect(versionOfRelease(answer), JSON.stringify(answer)).toBeNull();
  }
});

test("versions are compared number by number, not as text", () => {
  for (const [higher, lower] of [
    ["1.0.1", "1.0.0"],
    ["1.0.10", "1.0.9"],
    ["1.10.0", "1.9.9"],
    ["10.0.0", "9.99.99"],
    ["2.0.0", "1.999999.999999"],
    ["0.1.0", "0.0.0"],
  ] as const) {
    expect(isHigherVersion(version(higher), version(lower))).toBe(true);
    expect(isHigherVersion(version(lower), version(higher))).toBe(false);
  }
  expect(isHigherVersion(version("1.2.3"), version("1.2.3"))).toBe(false);
});

test("the page's address is a constant with the version's tag", () => {
  expect(releasePageUrl(version("1.2.3"))).toBe(
    "https://github.com/MyManDev/mymandev-ai-workspace/releases/tag/v1.2.3",
  );
});
