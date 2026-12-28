import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";
import { appVersionDefine } from "./config/app-version.ts";
import { contentSecurityPolicy } from "./config/csp.ts";
import { LICENSE_OPTION } from "./config/license-notices.ts";

// electron-vite bundles three targets into out/: the main process
// (src/main, ES module), the preload script (src/preload), and the renderer
// (src/renderer/index.html). Workspace packages that the main process or the
// preload script import are bundled too (ADR 0001). Each target also writes
// down the licenses of the npm packages in it, for the packaged application.
export default defineConfig({
  main: { build: { license: LICENSE_OPTION } },
  preload: {
    build: {
      license: LICENSE_OPTION,
      rolldownOptions: {
        // A sandboxed preload script cannot be an ES module.
        output: { format: "cjs", entryFileNames: "[name].cjs" },
      },
    },
  },
  renderer: {
    build: { license: LICENSE_OPTION },
    // The About screen shows the version and the commit of the build.
    define: appVersionDefine(),
    plugins: [react(), contentSecurityPolicy()],
  },
});
