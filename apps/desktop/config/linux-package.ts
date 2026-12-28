import type { CliOptions, Configuration } from "electron-builder";
import { REPOSITORY_URL } from "./license-notices.ts";
import { basePackageConfiguration, PACKAGE_NAME } from "./package-base.ts";

// The Linux test packages (#710): an AppImage and a deb package without a
// signature, for trying a build on another computer. They are not a release.

/** electron-builder's configuration, a new object for every call. */
export function linuxPackageConfiguration(): Configuration {
  const base = basePackageConfiguration();
  return {
    ...base,
    extraMetadata: {
      ...base.extraMetadata,
      // A deb package names a homepage. Without this, electron-builder would
      // take it from the Git remote of the folder that it runs in.
      homepage: REPOSITORY_URL,
      // The name of the menu entry's file. Electron and the menu entry both
      // use it, so the desktop shows a window under the right entry.
      desktopName: `${PACKAGE_NAME}.desktop`,
    },
    linux: {
      target: [
        { target: "AppImage", arch: ["x64"] },
        { target: "deb", arch: ["x64"] },
      ],
      artifactName: "${name}-linux-${version}-${arch}-unsigned.${ext}",
      // Debian asks for a name and an email address. The project has no
      // address for this, so only its name is here. Without a maintainer,
      // electron-builder would insist on the author's address.
      maintainer: "MyManDev",
      synopsis: "Local-first multi-agent development workspace",
      description:
        "An unsigned test package of the desktop application. It is not a release.",
      category: "Development",
    },
    deb: {
      // Debian's section for development tools.
      packageCategory: "devel",
    },
    appImage: {
      // Without this, electron-builder writes --no-sandbox, which turns off
      // Chromium's sandbox, into the menu entry inside the AppImage. Its
      // start script can still add it (development-and-testing.md).
      executableArgs: [],
    },
  };
}

/**
 * The options for electron-builder's `build`: these packages, only on disk.
 */
export function linuxPackageOptions(projectDir: string): CliOptions {
  return {
    projectDir,
    // Linux only; the configuration names the targets.
    linux: [],
    publish: "never",
    config: linuxPackageConfiguration(),
  };
}
