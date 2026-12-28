import type { CliOptions, Configuration } from "electron-builder";
import { basePackageConfiguration } from "./package-base.ts";

// The macOS test packages (#710): a disk image and a ZIP archive without a
// signing identity and without notarization, for trying a build on another
// computer. They are not a release. Signing, the hardened runtime, and the
// entitlements come with #712.

/**
 * Both processors that Electron supports on macOS, each with packages of its
 * own. One universal application would hold both programs, so each person
 * would download the other processor's program as well.
 */
const ARCHITECTURES = ["arm64", "x64"] as const;

/** electron-builder's configuration, a new object for every call. */
export function macosPackageConfiguration(): Configuration {
  const base = basePackageConfiguration();
  return {
    ...base,
    electronFuses: {
      ...base.electronFuses,
      // Electron comes with an ad-hoc signature, which names nobody. The
      // new names, the hash of the archive, and the switches above change
      // the application, so that signature no longer matches, and Apple
      // silicon refuses to start such a program. This makes a new ad-hoc
      // signature after the last change, without a certificate and without
      // a keychain.
      resetAdHocDarwinSignature: true,
    },
    mac: {
      target: [
        { target: "dmg", arch: [...ARCHITECTURES] },
        { target: "zip", arch: [...ARCHITECTURES] },
      ],
      artifactName: "${name}-macos-${version}-${arch}-unsigned.${ext}",
      // `null` ends electron-builder's signing step before it reads CSC_LINK
      // or CSC_NAME or looks into a keychain. The identity "-", its own
      // ad-hoc signing, does not: it reads the certificate settings first,
      // and it takes a certificate of the keychain whose name holds a "-".
      identity: null,
      // Without this, a later signing step would read the APPLE_ variables.
      notarize: false,
    },
    dmg: {
      // It serves automatic updates, which the application does not have.
      writeUpdateInfo: false,
    },
  };
}

/**
 * The options for electron-builder's `build`: these packages, only on disk.
 */
export function macosPackageOptions(projectDir: string): CliOptions {
  return {
    projectDir,
    // macOS only; the configuration names the targets.
    mac: [],
    publish: "never",
    config: macosPackageConfiguration(),
  };
}
