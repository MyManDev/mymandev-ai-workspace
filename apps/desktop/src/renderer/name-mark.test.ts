import { expect, test } from "vitest";
import { initials, PROJECT_TINTS, projectTint } from "./name-mark.ts";

test.each([
  ["Ada", "A"],
  ["ada lovelace", "AL"],
  ["Ada King Lovelace", "AL"],
  ["  Ada   Lovelace  ", "AL"],
  ["octo-cat", "O"],
  ["(new) Builder", "NB"],
  ["42 agents", "4A"],
  ["\u00e7a", "\u00c7"],
  ["e\u0301mile", "E\u0301"],
  ["\u{1f44d} Grace", "G"],
  ["\u674e", "\u674e"],
])("the first letters of %j are %j", (name, letters) => {
  expect(initials(name)).toBe(letters);
});

test("a name without a letter or digit has a question mark", () => {
  for (const name of ["", "   ", "\u{1f44d}", "- _"]) {
    expect(initials(name), name).toBe("?");
  }
});

test("a project's square keeps its color, and every color is in use", () => {
  const ids = Array.from(
    { length: 200 },
    (_, index) => `project-${String(index)}`,
  );
  const tints = ids.map(projectTint);

  expect(ids.map(projectTint)).toEqual(tints);
  expect([...new Set(tints)].sort()).toEqual(
    Array.from({ length: PROJECT_TINTS }, (_, index) => index + 1),
  );
});
