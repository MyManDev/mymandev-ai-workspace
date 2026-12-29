import { EVENT_CHANNELS, INVOKE_CHANNELS } from "../shared/ipc-channels.ts";
import type { NewVersionView } from "../shared/ipc-contract.ts";
import {
  createEventPublisher,
  createInvokeHandler,
  type IpcRegistry,
} from "./ipc.ts";
import type { NewVersionService } from "./new-version/service.ts";

export interface NewVersionIpcOptions {
  readonly newVersion: Pick<
    NewVersionService,
    "notice" | "onChange" | "dismiss" | "openPage"
  >;
  /** Defaults to `console.error`. */
  readonly onError?: (message: string, error: unknown) => void;
}

export interface NewVersionIpc {
  /** Stops listening, for the quit. */
  readonly close: () => void;
}

/**
 * Registers the handlers of the channels of the new version's notice (#713)
 * and sends each change to the frames that subscribed. Every handler checks
 * the sender and the arguments first (`createInvokeHandler`) and answers with
 * a value parsed by the contract. No channel takes an argument: the main
 * process alone knows which version it shows, and builds the address of its
 * page. Call it before the first window loads.
 */
export function registerNewVersionIpc(
  ipc: IpcRegistry,
  appUrl: string,
  options: NewVersionIpcOptions,
): NewVersionIpc {
  const { newVersion } = options;
  const onError =
    options.onError ??
    ((message: string, error: unknown) => console.error(message, error));
  const publisher = createEventPublisher(
    EVENT_CHANNELS.newVersionChanged,
    appUrl,
  );
  let revision = 0;

  function view(): NewVersionView {
    return Object.freeze({ revision, notice: newVersion.notice() });
  }

  ipc.handle(
    INVOKE_CHANNELS.subscribeNewVersion,
    createInvokeHandler(
      INVOKE_CHANNELS.subscribeNewVersion,
      appUrl,
      (event) => {
        publisher.add(event.sender);
        return view();
      },
    ),
  );
  ipc.handle(
    INVOKE_CHANNELS.openNewVersionPage,
    createInvokeHandler(INVOKE_CHANNELS.openNewVersionPage, appUrl, () =>
      newVersion.openPage(),
    ),
  );
  ipc.handle(
    INVOKE_CHANNELS.dismissNewVersion,
    createInvokeHandler(INVOKE_CHANNELS.dismissNewVersion, appUrl, () =>
      newVersion.dismiss(),
    ),
  );
  const remove = newVersion.onChange(() => {
    revision += 1;
    try {
      publisher.publish(view());
    } catch (error) {
      onError("Sending the notice of a new version failed.", error);
    }
  });

  return Object.freeze({ close: remove });
}
