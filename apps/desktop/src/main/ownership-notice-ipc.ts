import { EVENT_CHANNELS, INVOKE_CHANNELS } from "../shared/ipc-channels.ts";
import {
  OWNERSHIP_NOTICE_LIMITS,
  type OwnershipNoticesView,
  type OwnershipNoticeView,
} from "../shared/ipc-contract.ts";
import {
  createEventPublisher,
  createInvokeHandler,
  type IpcRegistry,
} from "./ipc.ts";
import type { ScheduleTimer } from "./runtime.ts";
import type {
  OwnershipNotice,
  OwnershipNoticeService,
  OwnershipNoticeState,
} from "./workspace/ownership-notices.ts";

/**
 * The shortest time between two publishes of the notices. A burst of
 * changes sends the latest view once at the end of it.
 */
export const OWNERSHIP_NOTICE_PUBLISH_INTERVAL_MS = 50;

/** `text`, cut to `maxLength` characters (code points), as zod counts them. */
function cut(text: string, maxLength: number): string {
  const characters = Array.from(text);
  return characters.length > maxLength
    ? characters.slice(0, maxLength).join("")
    : text;
}

function noticeView(notice: OwnershipNotice): OwnershipNoticeView {
  const fields = {
    id: notice.id,
    workspaceName: cut(
      notice.workspaceName,
      OWNERSHIP_NOTICE_LIMITS.workspaceName,
    ),
    transferredAt: notice.transferredAt,
  };
  return Object.freeze(
    notice.side === "new_owner"
      ? { side: notice.side, ...fields }
      : {
          side: notice.side,
          ...fields,
          ownerName:
            notice.ownerName === null
              ? null
              : cut(notice.ownerName, OWNERSHIP_NOTICE_LIMITS.ownerName),
        },
  );
}

/**
 * The frozen copy of the service's state that crosses IPC, with `revision`
 * as its revision: the newest `OWNERSHIP_NOTICE_LIMITS.notices` notices,
 * the oldest first, with names cut to their limits. No ID of the protocol
 * crosses.
 */
export function ownershipNoticesView(
  state: OwnershipNoticeState,
  revision: number,
): OwnershipNoticesView {
  return Object.freeze({
    revision,
    notices: Object.freeze(
      state.notices.slice(-OWNERSHIP_NOTICE_LIMITS.notices).map(noticeView),
    ),
  });
}

function scheduleWithSetTimeout(
  callback: () => void,
  delayMs: number,
): () => void {
  const handle = setTimeout(callback, delayMs);
  return () => clearTimeout(handle);
}

export interface OwnershipNoticeIpcOptions {
  readonly notices: Pick<
    OwnershipNoticeService,
    "state" | "onChange" | "dismiss"
  >;
  /** Defaults to `setTimeout`. */
  readonly scheduleTimer?: ScheduleTimer;
  /**
   * Receives a fixed message when a publish fails, never the error, so that
   * nothing that the error holds reaches a log. Defaults to
   * `console.error`.
   */
  readonly onError?: (message: string) => void;
}

export interface OwnershipNoticeIpc {
  /** Stops listening and cancels a publish that waits, for the quit. */
  readonly close: () => void;
}

/**
 * Registers the handlers of the ownership notice channels and sends the
 * notices to the frames that subscribed (#546). Every handler checks the
 * sender and the arguments first (`createInvokeHandler`) and answers with a
 * value parsed by the contract. `ownership-notices:dismiss` takes the IDs
 * of the notices that the renderer showed and ends only those.
 *
 * A change of the service raises the view's revision at once and publishes
 * the latest view after `OWNERSHIP_NOTICE_PUBLISH_INTERVAL_MS`. Call it
 * before the first window loads.
 */
export function registerOwnershipNoticeIpc(
  ipc: IpcRegistry,
  appUrl: string,
  options: OwnershipNoticeIpcOptions,
): OwnershipNoticeIpc {
  const { notices } = options;
  const schedule = options.scheduleTimer ?? scheduleWithSetTimeout;
  const onError =
    options.onError ?? ((message: string) => console.error(message));
  const publisher = createEventPublisher(
    EVENT_CHANNELS.ownershipNoticesChanged,
    appUrl,
  );

  let closed = false;
  let revision = 0;
  let cancelPublish: (() => void) | null = null;

  function view(): OwnershipNoticesView {
    return ownershipNoticesView(notices.state(), revision);
  }

  function publish(): void {
    cancelPublish = null;
    if (closed) {
      return;
    }
    try {
      publisher.publish(view());
    } catch {
      // A fixed message: the error is not logged, whatever it holds.
      onError("Sending the ownership notices failed.");
    }
  }

  function changed(): void {
    if (closed) {
      return;
    }
    revision += 1;
    // A publish that waits sends the latest view when its time comes.
    cancelPublish ??= schedule(publish, OWNERSHIP_NOTICE_PUBLISH_INTERVAL_MS);
  }

  ipc.handle(
    INVOKE_CHANNELS.getOwnershipNotices,
    createInvokeHandler(INVOKE_CHANNELS.getOwnershipNotices, appUrl, () =>
      view(),
    ),
  );
  ipc.handle(
    INVOKE_CHANNELS.subscribeOwnershipNotices,
    createInvokeHandler(
      INVOKE_CHANNELS.subscribeOwnershipNotices,
      appUrl,
      (event) => {
        publisher.add(event.sender);
        return view();
      },
    ),
  );
  ipc.handle(
    INVOKE_CHANNELS.dismissOwnershipNotices,
    createInvokeHandler(
      INVOKE_CHANNELS.dismissOwnershipNotices,
      appUrl,
      (_event, [ids]) => notices.dismiss(ids),
    ),
  );
  const remove = notices.onChange(changed);

  return Object.freeze({
    close: () => {
      if (closed) {
        return;
      }
      closed = true;
      remove();
      cancelPublish?.();
      cancelPublish = null;
    },
  });
}
