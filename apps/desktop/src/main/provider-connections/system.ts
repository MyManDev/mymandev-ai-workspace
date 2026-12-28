// Connects the provider check file to Electron: the data folder
// (`userData`, which `claimDataFolder` sets first, in index.ts) and the
// platform. It stays thin and is not tested directly, like claims/system.ts
// and device-key/system.ts.
import { app } from "electron";
import {
  createProviderCheckStore,
  type ProviderCheckStore,
} from "./check-store.ts";

export function createSystemProviderCheckStore(): ProviderCheckStore {
  return createProviderCheckStore({
    folder: app.getPath("userData"),
    platform: process.platform,
  });
}
