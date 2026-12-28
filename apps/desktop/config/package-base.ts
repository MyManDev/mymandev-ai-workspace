import electronChecksums from "electron/checksums.json" with { type: "json" };
import type { Configuration } from "electron-builder";
import { PRODUCT_NAME } from "../src/shared/product.ts";
import { addLicenseNotices } from "./license-notices.ts";

// What the test packages for Windows, macOS, and Linux share (#17, #710,
// ADR 0017). windows-package.ts, macos-package.ts, and linux-package.ts add
// the parts of their system.

/**
 * The application ID. The Windows installer finds an installed copy by it.
 * With another ID, it would not remove that copy: it would install over it
 * in the same folder, which is named after PACKAGE_NAME, and Windows would
 * list the application twice. macOS recognizes the application by it.
 */
const APP_ID = "com.mymandev.desktop";

/**
 * The application name inside the package. On Windows, the installation
 * folder is named after it; the name of the workspace, `@mymandev/desktop`,
 * would become the folder `@mymandevdesktop`. On Linux, it is the name of
 * the program and of the deb package. The data folder does not follow it
 * (src/main/data-folder.ts).
 */
export const PACKAGE_NAME = "mymandev-ai-workspace";

/**
 * The shared part of electron-builder's configuration. A new object for
 * every call, because electron-builder changes the one that it gets.
 */
export function basePackageConfiguration() {
  return {
    appId: APP_ID,
    productName: PRODUCT_NAME,
    // Without an author, the program would name GitHub, the maker of the
    // Electron binary, as its company.
    extraMetadata: { name: PACKAGE_NAME, author: { name: "MyManDev" } },
    directories: { output: "dist" },
    // electron-vite bundles everything that the application loads into out/.
    files: ["out/**", "package.json"],
    asar: true,
    // Puts the license notices into the package, and stops without them.
    afterPack: addLicenseNotices,
    // Switches in the Electron program itself, which nothing in its
    // environment or on its command line can turn back (#17, Project
    // Manager decision of 2026-12-28). Otherwise, another program could run
    // its own code as this application, with its name and its access to the
    // person's data.
    electronFuses: {
      // ELECTRON_RUN_AS_NODE, which makes the program a plain Node.js.
      runAsNode: false,
      // NODE_OPTIONS and NODE_EXTRA_CA_CERTS. Electron also takes both out
      // of its environment, so no command that it starts gets them.
      enableNodeOptionsEnvironmentVariable: false,
      // --inspect and the like, which open the main process to Node.js's
      // debugger.
      enableNodeCliInspectArguments: false,
      // The program loads its code only from resources/app.asar. The hash of
      // the archive's header is written into the program (on macOS, into its
      // Info.plist), which checks it as it opens the archive, and the header
      // holds the hash of each file, which is checked as the file is read.
      // Electron checks no hash on Linux: there, the last switch does
      // nothing.
      onlyLoadAppFromAsar: true,
      enableEmbeddedAsarIntegrityValidation: true,
    },
    npmRebuild: false,
    // The checksums of the electron npm package, which the lockfile covers
    // (ADR 0016), instead of the list beside the archive on the server.
    electronDownload: { checksums: electronChecksums },
    // With `null`, electron-builder looks for no provider: a GitHub token in
    // the environment would otherwise be enough to choose one.
    publish: null,
    // An empty link wins over CSC_LINK and WIN_CSC_LINK, which name a
    // certificate that electron-builder would load, also without signing.
    cscLink: "",
  } satisfies Configuration;
}
