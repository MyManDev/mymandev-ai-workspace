import { useEffect, useState } from "react";
import type { NewVersionBridge } from "../shared/desktop-bridge.ts";
import type { NewVersionView } from "../shared/ipc-contract.ts";
import { WORKSPACES_HEADING_ID } from "./Creation.tsx";

/** The fixed texts of the notice of a new version. */
export const NEW_VERSION_MESSAGES = Object.freeze({
  open: "Open the release page",
  hide: "Hide this notice",
  notOpened: "The browser did not open. Try again.",
});

/**
 * The notice that a newer version was released (#713), in the sidebar, which
 * stays in view on every screen. Nothing without the bridge.
 */
export function NewVersionNotice({
  bridge,
}: {
  /** From the preload script; undefined outside Electron. */
  readonly bridge: NewVersionBridge | undefined;
}) {
  const [notice, setNotice] = useState<NewVersionView["notice"]>(null);
  const [notOpened, setNotOpened] = useState(false);
  useEffect(
    () =>
      bridge?.subscribeState(
        (state) => {
          setNotice(state.notice);
          setNotOpened(false);
        },
        () => setNotice(null),
      ),
    [bridge],
  );
  return bridge === undefined ? null : (
    <NewVersionNoticeText
      notice={notice}
      notOpened={notOpened}
      onOpen={() => void openNewVersionPage(bridge, setNotOpened)}
      onHide={() =>
        void hideNewVersion(bridge, () =>
          document.getElementById(WORKSPACES_HEADING_ID)?.focus(),
        )
      }
    />
  );
}

/**
 * Asks the main process to open the page of the shown version, and reports
 * whether that failed: false at once, so that a second failure is read out
 * again, and true after a refusal.
 */
export async function openNewVersionPage(
  bridge: Pick<NewVersionBridge, "openPage">,
  onNotOpened: (notOpened: boolean) => void,
): Promise<void> {
  onNotOpened(false);
  if (!(await bridge.openPage().catch(() => false))) {
    onNotOpened(true);
  }
}

/**
 * Hides the notice, and calls `onHidden` once the main process hid one: the
 * button that had the focus goes away with it. A call that failed hides
 * nothing.
 */
export async function hideNewVersion(
  bridge: Pick<NewVersionBridge, "dismiss">,
  onHidden: () => void,
): Promise<void> {
  if (await bridge.dismiss().catch(() => false)) {
    onHidden();
  }
}

/**
 * The status is always rendered, also empty, so that a screen reader reads
 * out a notice that comes later, without a change of the focus. The buttons
 * stay outside it, so that they are not read out with it.
 */
export function NewVersionNoticeText({
  notice,
  notOpened,
  onOpen,
  onHide,
}: {
  readonly notice: NewVersionView["notice"];
  /** Whether the browser did not open after the last press. */
  readonly notOpened: boolean;
  readonly onOpen: () => void;
  readonly onHide: () => void;
}) {
  return (
    <div className="new-version-notice">
      <div role="status">
        {notice === null ? null : (
          <p>
            Version {notice.availableVersion} is available. Version{" "}
            {notice.installedVersion} is installed.
          </p>
        )}
        {notice !== null && notOpened ? (
          <p>{NEW_VERSION_MESSAGES.notOpened}</p>
        ) : null}
      </div>
      {notice === null ? null : (
        <>
          <button type="button" onClick={onOpen}>
            {NEW_VERSION_MESSAGES.open}
          </button>
          <button type="button" onClick={onHide}>
            {NEW_VERSION_MESSAGES.hide}
          </button>
        </>
      )}
    </div>
  );
}
