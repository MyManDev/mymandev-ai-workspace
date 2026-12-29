import type { ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import {
  hideNewVersion,
  NewVersionNotice,
  NewVersionNoticeText,
  openNewVersionPage,
} from "./NewVersionNotice.tsx";

const NOTICE = { availableVersion: "1.2.0", installedVersion: "1.1.0" };
const EMPTY = '<div class="new-version-notice"><div role="status"></div></div>';

/** The HTML without the comments between two texts. */
function html(element: ReactElement): string {
  return renderToString(element).replaceAll("<!-- -->", "");
}

function text(notice: typeof NOTICE | null, notOpened = false): string {
  return html(
    <NewVersionNoticeText
      notice={notice}
      notOpened={notOpened}
      onOpen={() => undefined}
      onHide={() => undefined}
    />,
  );
}

test("the notice names both versions in a status, and its buttons stand outside it and take no focus", () => {
  expect(text(NOTICE)).toBe(
    '<div class="new-version-notice"><div role="status">' +
      "<p>Version 1.2.0 is available. Version 1.1.0 is installed.</p></div>" +
      '<button type="button">Open the release page</button>' +
      '<button type="button">Hide this notice</button></div>',
  );
});

test("a browser that did not open is said in the status", () => {
  expect(text(NOTICE, true)).toContain(
    "<p>The browser did not open. Try again.</p></div>",
  );
  expect(text(null, true)).toBe(EMPTY);
});

test("without a notice the status is there, empty, and no button; without the bridge there is nothing", () => {
  expect(text(null)).toBe(EMPTY);
  const bridge = {
    subscribeState: () => () => undefined,
    openPage: () => Promise.reject(new Error("not called")),
    dismiss: () => Promise.reject(new Error("not called")),
  };
  expect(html(<NewVersionNotice bridge={bridge} />)).toBe(EMPTY);
  expect(html(<NewVersionNotice bridge={undefined} />)).toBe("");
});

test("opening the page passes nothing on and reports only a failure", async () => {
  const reportsOf = async (answer: () => Promise<boolean>) => {
    const reports: boolean[] = [];
    const passed: unknown[][] = [];
    await openNewVersionPage(
      {
        openPage: (...args: unknown[]) => {
          passed.push(args);
          return answer();
        },
      },
      (notOpened) => reports.push(notOpened),
    );
    expect(passed).toEqual([[]]);
    return reports;
  };
  expect(await reportsOf(() => Promise.resolve(true))).toEqual([false]);
  expect(await reportsOf(() => Promise.resolve(false))).toEqual([false, true]);
  expect(await reportsOf(() => Promise.reject(new Error("refused")))).toEqual([
    false,
    true,
  ]);
});

test("hiding moves the focus only once the main process hid the notice", async () => {
  const moved: string[] = [];
  const hideWith = (answer: () => Promise<boolean>, name: string) =>
    hideNewVersion({ dismiss: answer }, () => moved.push(name));
  await hideWith(() => Promise.resolve(false), "none was shown");
  await hideWith(() => Promise.reject(new Error("refused")), "refused");
  expect(moved).toEqual([]);
  await hideWith(() => Promise.resolve(true), "hidden");
  expect(moved).toEqual(["hidden"]);
});
