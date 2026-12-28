import { expect, test } from "vitest";
import { numberedNames } from "./numbered-names.ts";

/** The labels of items with these names, in the names' order. */
function labelsOf(...names: string[]): (string | undefined)[] {
  const items = names.map((name, index) => ({ id: `id-${index}`, name }));
  const labels = numberedNames(items);
  expect(labels.size).toBe(items.length);
  return items.map((item) => labels.get(item.id));
}

test("a name that repeats gets a number in the list's order, each name on its own; every other name stays as it is", () => {
  expect(labelsOf()).toEqual([]);
  expect(labelsOf("web", "api", "docs")).toEqual(["web", "api", "docs"]);
  expect(labelsOf("api", "web", "api", "docs", "Web", "web", "api")).toEqual([
    "api (1)",
    "web (1)",
    "api (2)",
    "docs",
    "Web",
    "web (2)",
    "api (3)",
  ]);
});

test("a number that would read like the name of another item is left out, so no two items read the same", () => {
  expect(labelsOf("web", "web (1)", "web", "web (3)")).toEqual([
    "web (2)",
    "web (1)",
    "web (4)",
    "web (3)",
  ]);
  const labels = labelsOf("web", "web (1)", "web", "web (1)", "web (1) (1)");
  expect(labels).toEqual([
    "web (2)",
    "web (1) (2)",
    "web (3)",
    "web (1) (3)",
    "web (1) (1)",
  ]);
  expect(new Set(labels).size).toBe(labels.length);
});
