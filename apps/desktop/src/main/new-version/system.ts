// Connects the notice of a new version to Electron: `net.fetch`, which
// follows the system proxy settings, `shell.openExternal`, `app.isPackaged`,
// and `app.getVersion()`. It stays thin and is not tested directly; the type
// check proves that Electron's APIs fit the service. Call `start` once the
// application is ready, because `net.fetch` needs it.
import { app, net, shell } from "electron";
import { createNewVersionService, type NewVersionService } from "./service.ts";

export function createSystemNewVersionService(): NewVersionService {
  return createNewVersionService({
    isPackaged: app.isPackaged,
    installedVersion: app.getVersion(),
    fetch: (url, init) => net.fetch(url, init),
    openExternal: async (url) => {
      try {
        await shell.openExternal(url);
        return true;
      } catch {
        return false;
      }
    },
  });
}
