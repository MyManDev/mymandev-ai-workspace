import { expect, test } from "vitest";
import { keepHeldEnter } from "./held-enter.ts";

const SOURCES = import.meta.glob<string>(["./*.tsx", "!./*.test.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
});

test("only an Enter that is still held is kept from sending a form", () => {
  const kept = (key: string, repeat: boolean) => {
    let prevented = false;
    keepHeldEnter({
      key,
      repeat,
      preventDefault: () => {
        prevented = true;
      },
    });
    return prevented;
  };
  expect(kept("Enter", true)).toBe(true);
  expect(kept("Enter", false)).toBe(false);
  // Another held key still edits a name or moves in a list.
  expect(kept("Backspace", true)).toBe(false);
  expect(kept("ArrowDown", true)).toBe(false);
});

// The places that a button opens and whose own button or field then takes the
// focus: the dialogs, and the questions that show inside a screen.
test("every dialog, and every question inside a screen, holds back an Enter that is still held from opening it", () => {
  const HANDLER = "onKeyDown={keepHeldEnter}";
  const count = (text: string, part: string) => text.split(part).length - 1;
  const dialogs: string[] = [];
  for (const [path, source] of Object.entries(SOURCES)) {
    for (const start of source.split(/<dialog\b/u).slice(1)) {
      // The closed dialog of the same component is one empty element.
      const [tag = ""] = start.split(/(?<!=)>/u);
      if (tag.endsWith("/")) {
        continue;
      }
      const [dialog = ""] = start.split("</dialog>");
      expect(count(dialog, HANDLER), `${path}: ${tag}`).toBe(1);
      dialogs.push(path);
    }
  }
  expect(dialogs.length).toBeGreaterThanOrEqual(11);

  for (const [path, question] of [
    ["./ChatScreen.tsx", 'className="run-form run-confirmation"'],
    ["./PermissionGrants.tsx", 'className="grant-confirmation"'],
  ] as const) {
    const [, tag = ""] = SOURCES[path]?.split(question) ?? [];
    expect(tag.split(/(?<!=)>/u)[0], path).toContain(HANDLER);
  }
});
