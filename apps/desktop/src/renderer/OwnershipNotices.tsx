import { useEffect, useState } from "react";
import type { OwnershipNoticesBridge } from "../shared/desktop-bridge.ts";
import type { OwnershipNoticeView } from "../shared/ipc-contract.ts";
import { WORKSPACES_HEADING_ID } from "./Creation.tsx";
import { deviceTimeFormat, formatDeviceTime } from "./device-view.ts";

/** The fixed texts of the ownership notices. */
export const OWNERSHIP_NOTICE_MESSAGES = Object.freeze({
  label: "Ownership transfers",
  dismiss: "Dismiss",
});

const NO_NOTICES: readonly OwnershipNoticeView[] = Object.freeze([]);

/**
 * The notices of ownership transfers (#546), in the sidebar, which stays in
 * view on every screen and at every place of the chat. Nothing without the
 * bridge.
 */
export function OwnershipNotices({
  bridge,
}: {
  /** From the preload script; undefined outside Electron. */
  readonly bridge: OwnershipNoticesBridge | undefined;
}) {
  const [notices, setNotices] = useState(NO_NOTICES);
  useEffect(
    () =>
      bridge?.subscribeState(
        (state) => setNotices(state.notices),
        () => setNotices(NO_NOTICES),
      ),
    [bridge],
  );
  return bridge === undefined ? null : (
    <OwnershipNoticeList
      notices={notices}
      format={deviceTimeFormat()}
      onDismiss={() =>
        void dismissOwnershipNotices(bridge, notices, () =>
          document.getElementById(WORKSPACES_HEADING_ID)?.focus(),
        )
      }
    />
  );
}

/**
 * Dismisses the notices that are shown, by their IDs, and calls
 * `onDismissed` once the main process ended one: the button that had the
 * focus goes away with them. A call that failed ends nothing.
 */
export async function dismissOwnershipNotices(
  bridge: Pick<OwnershipNoticesBridge, "dismiss">,
  notices: readonly OwnershipNoticeView[],
  onDismissed: () => void,
): Promise<void> {
  const ended = await bridge
    .dismiss(notices.map(({ id }) => id))
    .catch(() => false);
  if (ended) {
    onDismissed();
  }
}

/**
 * Each notice names the workspace and says who became its owner. The log is
 * always rendered, also empty, so that a screen reader reads out a notice
 * that is added; the button stays outside it, so that it is not read out as
 * an entry. A name takes its direction from its own content.
 */
export function OwnershipNoticeList({
  notices,
  format,
  onDismiss,
}: {
  /** The oldest first. */
  readonly notices: readonly OwnershipNoticeView[];
  readonly format: Intl.DateTimeFormat;
  readonly onDismiss: () => void;
}) {
  return (
    <div className="ownership-notices">
      <div role="log" aria-label={OWNERSHIP_NOTICE_MESSAGES.label}>
        {notices.map((notice) => (
          <p key={notice.id}>
            <NoticeSentence notice={notice} />{" "}
            <time dateTime={notice.transferredAt}>
              {formatDeviceTime(notice.transferredAt, format)}
            </time>
          </p>
        ))}
      </div>
      {notices.length === 0 ? null : (
        <button type="button" onClick={onDismiss}>
          {OWNERSHIP_NOTICE_MESSAGES.dismiss}
        </button>
      )}
    </div>
  );
}

function NoticeSentence({ notice }: { readonly notice: OwnershipNoticeView }) {
  const workspace = <span dir="auto">{notice.workspaceName}</span>;
  if (notice.side === "new_owner") {
    return <>You became the owner of the workspace {workspace}.</>;
  }
  return (
    <>
      {notice.ownerName === null ? (
        "Another person"
      ) : (
        <span dir="auto">{notice.ownerName}</span>
      )}{" "}
      became the owner of the workspace {workspace}, and you became an admin.
    </>
  );
}
