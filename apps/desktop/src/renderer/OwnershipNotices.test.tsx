import type { ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import type { OwnershipNoticeView } from "../shared/ipc-contract.ts";
import { deviceTimeFormat } from "./device-view.ts";
import {
  dismissOwnershipNotices,
  OwnershipNoticeList,
  OwnershipNotices,
} from "./OwnershipNotices.tsx";

const FORMAT = deviceTimeFormat({ locale: "en-US", timeZone: "UTC" });
const AT = "2026-11-09T09:00:00.000Z";
const TIME = `<time dateTime="${AT}">Nov 9, 2026, 9:00 AM</time>`;

const GAINED: OwnershipNoticeView = {
  id: 1,
  side: "new_owner",
  workspaceName: "Alpha",
  transferredAt: AT,
};
const GIVEN: OwnershipNoticeView = {
  id: 2,
  side: "former_owner",
  workspaceName: "Beta",
  transferredAt: AT,
  ownerName: "Grace",
};

/** The page's HTML without the comments between two texts, and plain spaces. */
function html(element: ReactElement): string {
  return renderToString(element)
    .replaceAll("<!-- -->", "")
    .replaceAll("\u202f", " ");
}

function list(notices: readonly OwnershipNoticeView[]): string {
  return html(
    <OwnershipNoticeList
      notices={notices}
      format={FORMAT}
      onDismiss={() => undefined}
    />,
  );
}

test("each notice names the workspace and says who became its owner, with the time, and the button stands outside the log", () => {
  expect(list([GAINED, GIVEN])).toBe(
    '<div class="ownership-notices"><div role="log" aria-label="Ownership transfers">' +
      `<p>You became the owner of the workspace <span dir="auto">Alpha</span>. ${TIME}</p>` +
      `<p><span dir="auto">Grace</span> became the owner of the workspace <span dir="auto">Beta</span>, and you became an admin. ${TIME}</p>` +
      '</div><button type="button">Dismiss</button></div>',
  );
});

test("a new owner whose name is not known is another person", () => {
  expect(list([{ ...GIVEN, ownerName: null }])).toContain(
    '<p>Another person became the owner of the workspace <span dir="auto">Beta</span>, and you became an admin.',
  );
});

test("without a notice the log is there, empty, and no button", () => {
  const empty =
    '<div class="ownership-notices"><div role="log" aria-label="Ownership transfers"></div></div>';
  expect(list([])).toBe(empty);
  expect(
    html(
      <OwnershipNotices
        bridge={{
          getState: () => Promise.reject(new Error("not called")),
          subscribeState: () => () => undefined,
          dismiss: () => Promise.reject(new Error("not called")),
        }}
      />,
    ),
  ).toBe(empty);
  expect(html(<OwnershipNotices bridge={undefined} />)).toBe("");
});

test("Dismiss names the shown notices and moves the focus only once one of them ended", async () => {
  const sent: (readonly number[])[] = [];
  const moved: string[] = [];
  const dismissWith = (answer: () => Promise<boolean>, name: string) =>
    dismissOwnershipNotices(
      {
        dismiss: (ids) => {
          sent.push(ids);
          return answer();
        },
      },
      [GAINED, GIVEN],
      () => moved.push(name),
    );
  await dismissWith(() => Promise.resolve(false), "none was held");
  await dismissWith(() => Promise.reject(new Error("refused")), "refused");
  expect(moved).toEqual([]);
  await dismissWith(() => Promise.resolve(true), "ended");
  expect(moved).toEqual(["ended"]);
  expect(sent).toEqual([
    [1, 2],
    [1, 2],
    [1, 2],
  ]);
});
