import { expect, test } from "vitest";
import {
  appVersion,
  appVersionDefine,
  readPackageVersion,
} from "./app-version.ts";

const COMMIT = "1a2b3c4d5e6f708192a3b4c5d6e7f80912a3b4c5";

test("the version text names the package's version and the first seven digits of the commit", () => {
  expect(appVersion("0.0.0", () => `${COMMIT}\n`)).toBe(
    "0.0.0 (commit 1a2b3c4)",
  );
  // A repository that uses SHA-256 has longer IDs.
  expect(appVersion("1.2.3", () => COMMIT.padEnd(64, "0"))).toBe(
    "1.2.3 (commit 1a2b3c4)",
  );
});

test("without a commit the text is the version alone", () => {
  expect(
    appVersion("0.0.0", () => {
      throw new Error("Git is not installed.");
    }),
  ).toBe("0.0.0");
  for (const answer of ["", "HEAD", "1a2b3c4", `${COMMIT} <b>`]) {
    expect(appVersion("0.0.0", () => answer)).toBe("0.0.0");
  }
});

test("the renderer's build gets the text as a string literal, with this package's version", () => {
  const define = appVersionDefine();
  expect(Object.keys(define)).toEqual(["import.meta.env.APP_VERSION"]);
  const text: unknown = JSON.parse(
    define["import.meta.env.APP_VERSION"] ?? "null",
  );
  expect(text).toMatch(/^\d+\.\d+\.\d+(?: \(commit [0-9a-f]{7}\))?$/);
  expect(String(text).split(" ")[0]).toBe(readPackageVersion());
});
