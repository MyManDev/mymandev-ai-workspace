import type { CliOptions, Configuration } from "electron-builder";
import { basePackageConfiguration } from "./package-base.ts";

// The Windows test package (#17): an installer without a signature, for
// trying a build on another computer. It is not a release.

/** electron-builder's configuration, a new object for every call. */
export function windowsPackageConfiguration(): Configuration {
  return {
    ...basePackageConfiguration(),
    win: {
      target: [{ target: "nsis", arch: ["x64"] }],
      signExecutable: false,
    },
    nsis: {
      artifactName: "${name}-setup-${version}-${arch}-unsigned.${ext}",
      // Installs for the current user and never asks for an administrator.
      oneClick: true,
      perMachine: false,
      allowElevation: false,
      deleteAppDataOnUninstall: false,
      // Both serve automatic updates, which the application does not have.
      packElevateHelper: false,
      differentialPackage: false,
    },
  };
}

/** The options for electron-builder's `build`: this package, only on disk. */
export function windowsPackageOptions(projectDir: string): CliOptions {
  return {
    projectDir,
    // Windows only; the configuration names the target.
    win: [],
    publish: "never",
    config: windowsPackageConfiguration(),
  };
}
