// Where the device key is stored: in the application's local data folder,
// which a roaming profile never copies to another machine (ADR 0014,
// "Storage and transport on the device").
import path from "node:path";
import { LOCAL_DATA_FOLDER_NAME } from "../../shared/product.ts";
import { isLocalDrivePath } from "../local-drive-path.ts";
import { DeviceKeyError } from "./errors.ts";

export interface DeviceKeyFolderOptions {
  /** `process.platform`. */
  readonly platform: NodeJS.Platform;
  /** `process.env`; only `LOCALAPPDATA` is read, and only on Windows. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Electron's `userData` path, the data folder that `data-folder.ts` sets. */
  readonly userData: string;
}

/**
 * The folder that holds the device key.
 *
 * - Windows: `%LOCALAPPDATA%\MyManDev`. The data folder there is
 *   `%APPDATA%\MyManDev`, which a roaming profile copies to every machine
 *   the person signs in to; `%LOCALAPPDATA%` stays on this machine. Throws a
 *   `DeviceKeyError` (`local_data_folder_missing`) when `LOCALAPPDATA` is
 *   not set to the full path of a folder on a local drive
 *   (`isLocalDrivePath`): a relative one would follow the working folder, a
 *   network share would carry the key and the provider keys off this
 *   machine, and falling back to the roaming folder would copy them.
 * - macOS and Linux: the data folder (`userData`), which does not roam.
 */
export function deviceKeyFolder(options: DeviceKeyFolderOptions): string {
  if (options.platform !== "win32") {
    return options.userData;
  }
  return localDataFolder(options.env["LOCALAPPDATA"]);
}

function localDataFolder(localAppData: string | undefined): string {
  if (
    localAppData === undefined ||
    localAppData === "" ||
    // Refuses `C:` alone and `\folder` without a drive, which depend on the
    // current drive or folder, and every root that begins with a separator:
    // the network paths `\\server\share` and `\\?\UNC\server\share` (#398),
    // and the device paths, `\\?\C:\...` deliberately included.
    !isLocalDrivePath(localAppData)
  ) {
    throw new DeviceKeyError("local_data_folder_missing");
  }
  return path.win32.join(localAppData, LOCAL_DATA_FOLDER_NAME);
}
