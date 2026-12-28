import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CliOptions, Configuration } from "electron-builder";
import { describe, expect, test } from "vitest";
import { addLicenseNotices } from "./license-notices.ts";
import { linuxPackageOptions } from "./linux-package.ts";
import { macosPackageOptions } from "./macos-package.ts";

// What the macOS and Linux packages share with the Windows package, whose
// own test holds its whole configuration.

const PROJECT_DIR = resolve(import.meta.dirname, "..");

const PACKAGE_JSON = JSON.parse(
  readFileSync(resolve(PROJECT_DIR, "package.json"), "utf8"),
) as { devDependencies: Record<string, string> };

const SYSTEMS = [
  {
    system: "macOS",
    platform: "darwin",
    optionsFor: macosPackageOptions,
    section: "mac",
    archives: ["darwin-arm64", "darwin-x64"],
  },
  {
    system: "Linux",
    platform: "linux",
    optionsFor: linuxPackageOptions,
    section: "linux",
    archives: ["linux-x64"],
  },
] as const;

function configurationOf(options: CliOptions): Configuration {
  return options.config as Configuration;
}

describe.each(SYSTEMS)(
  "the packages for $system",
  ({ system, platform, optionsFor, section, archives }) => {
    test("only this system is built, nothing is published, and no provider is chosen", () => {
      const options = optionsFor(PROJECT_DIR);

      expect(["mac", "linux", "win"].filter((name) => name in options)).toEqual(
        [section],
      );
      expect(options.publish).toBe("never");
      expect(options.config).toHaveProperty("publish", null);
      expect(configurationOf(options)[section]).not.toHaveProperty("publish");
    });

    test("the packaged program is no Node.js, takes no Node.js options and no --inspect, and loads its code only from the archive", () => {
      const configuration = configurationOf(optionsFor(PROJECT_DIR));

      expect(configuration.electronFuses).toMatchObject({
        runAsNode: false,
        enableNodeOptionsEnvironmentVariable: false,
        enableNodeCliInspectArguments: false,
        onlyLoadAppFromAsar: true,
        enableEmbeddedAsarIntegrityValidation: true,
      });
      // Without the hash in the program, the check would refuse every start.
      expect(configuration.disableAsarIntegrity ?? false).toBe(false);
    });

    test("only the built files and package.json go into the package, in an asar archive", () => {
      const configuration = configurationOf(optionsFor(PROJECT_DIR));

      expect(configuration.files).toEqual(["out/**", "package.json"]);
      expect(configuration.asar).toBe(true);
      expect(configuration.extraFiles).toBeUndefined();
      expect(configuration.extraResources).toBeUndefined();
      // electron-builder adds what this section names as well.
      for (const option of ["files", "extraFiles", "extraResources", "asar"]) {
        expect(configuration[section]).not.toHaveProperty(option);
      }
    });

    test("the license notices are put into the package", () => {
      const { afterPack } = configurationOf(optionsFor(PROJECT_DIR));

      expect(afterPack).toBe(addLicenseNotices);
    });

    test("each Electron archive is checked against the checksum in the installed electron package", () => {
      const { electronDownload } = configurationOf(optionsFor(PROJECT_DIR));
      const version = PACKAGE_JSON.devDependencies["electron"];

      // Nothing beside the checksums: another option could turn the check
      // off.
      expect(Object.keys(electronDownload ?? {})).toEqual(["checksums"]);
      for (const archive of archives) {
        expect(electronDownload).toHaveProperty(
          ["checksums", `electron-v${version}-${archive}.zip`],
          expect.stringMatching(/^[0-9a-f]{64}$/),
        );
      }
    });

    test("every call gives a new configuration, because electron-builder changes it", () => {
      const first = configurationOf(optionsFor(PROJECT_DIR));
      const second = configurationOf(optionsFor(PROJECT_DIR));

      expect(first).toEqual(second);
      expect(first.electronFuses).not.toBe(second.electronFuses);
      expect(first.extraMetadata).not.toBe(second.extraMetadata);
      expect(first[section]).not.toBe(second[section]);
    });

    test("the script stops on another system before it builds, and says why", () => {
      const { status, stderr } = spawnSync(
        process.execPath,
        [resolve(import.meta.dirname, "check-system.ts"), platform],
        { encoding: "utf8" },
      );

      if (process.platform === platform) {
        expect(status).toBe(0);
      } else {
        expect(status).toBe(1);
        expect(stderr).toContain(
          `The ${system} test packages can only be made on ${system}.`,
        );
      }
    });
  },
);
