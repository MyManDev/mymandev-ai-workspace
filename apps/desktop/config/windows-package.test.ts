import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import electronChecksums from "electron/checksums.json" with { type: "json" };
import { Packager, WinPackager } from "electron-builder";
import { afterEach, expect, test, vi } from "vitest";
import { PRODUCT_NAME } from "../src/shared/product.ts";
import { addLicenseNotices } from "./license-notices.ts";
import {
  windowsPackageConfiguration,
  windowsPackageOptions,
} from "./windows-package.ts";

const PROJECT_DIR = resolve(import.meta.dirname, "..");

const PACKAGE_JSON = JSON.parse(
  readFileSync(resolve(PROJECT_DIR, "package.json"), "utf8"),
) as { version: string; devDependencies: Record<string, string> };

afterEach(() => {
  vi.unstubAllEnvs();
});

/** electron-builder's own Windows packager, with this configuration. */
async function windowsPackager(): Promise<WinPackager> {
  const packager = new Packager(windowsPackageOptions(PROJECT_DIR));
  // Also refuses an option that electron-builder does not know.
  await packager.validateConfig();
  return new WinPackager(packager);
}

test("the configuration is exactly this, so a change of the shared part cannot change the Windows package unseen", () => {
  expect(windowsPackageConfiguration()).toStrictEqual({
    appId: "com.mymandev.desktop",
    productName: PRODUCT_NAME,
    extraMetadata: {
      name: "mymandev-ai-workspace",
      author: { name: "MyManDev" },
    },
    directories: { output: "dist" },
    files: ["out/**", "package.json"],
    asar: true,
    afterPack: addLicenseNotices,
    electronFuses: {
      runAsNode: false,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      onlyLoadAppFromAsar: true,
      enableEmbeddedAsarIntegrityValidation: true,
    },
    npmRebuild: false,
    electronDownload: { checksums: electronChecksums },
    publish: null,
    cscLink: "",
    win: {
      target: [{ target: "nsis", arch: ["x64"] }],
      signExecutable: false,
    },
    nsis: {
      artifactName: "${name}-setup-${version}-${arch}-unsigned.${ext}",
      oneClick: true,
      perMachine: false,
      allowElevation: false,
      deleteAppDataOnUninstall: false,
      packElevateHelper: false,
      differentialPackage: false,
    },
  });
});

test("the package has the application's ID, product name, and version, its own company, and a name without a scope", async () => {
  const { appInfo } = await windowsPackager();

  expect(appInfo.id).toBe("com.mymandev.desktop");
  expect(appInfo.productName).toBe(PRODUCT_NAME);
  expect(appInfo.version).toBe(PACKAGE_JSON.version);
  expect(appInfo.companyName).toBe("MyManDev");
  // The installation folder.
  expect(appInfo.sanitizedName).toBe("mymandev-ai-workspace");
});

test("nothing is signed, also with a certificate in the environment", async () => {
  // electron-builder throws for a certificate that it cannot read, so it may
  // not even look at these.
  vi.stubEnv("CSC_LINK", "missing-certificate.pfx");
  vi.stubEnv("WIN_CSC_LINK", "missing-certificate.pfx");
  vi.stubEnv("CSC_KEY_PASSWORD", "unused");
  vi.stubEnv("WIN_CSC_KEY_PASSWORD", "unused");
  vi.stubEnv("CSC_NAME", "Somebody");
  const packager = await windowsPackager();

  expect(packager.platformSpecificBuildOptions.signExecutable).toBe(false);
  expect(await packager.signIf(resolve("setup.exe"))).toBe(false);
  const manager = await packager.signingManager.value;
  expect(await manager.cscInfo.value).toBeNull();
});

test("the Electron archive is checked against the checksum in the installed electron package", () => {
  const { electronDownload } = windowsPackageConfiguration();
  const archive = `electron-v${PACKAGE_JSON.devDependencies["electron"]}-win32-x64.zip`;

  // Nothing beside the checksums: another option could turn the check off.
  expect(electronDownload).toEqual({
    checksums: expect.objectContaining({
      [archive]: expect.stringMatching(/^[0-9a-f]{64}$/),
    }),
  });
});

test("nothing is published, and no provider is chosen", () => {
  const options = windowsPackageOptions(PROJECT_DIR);

  expect(options.publish).toBe("never");
  expect(options.config).toHaveProperty("publish", null);
});

test("only the built files and package.json go into the package, in an asar archive", () => {
  const configuration = windowsPackageConfiguration();

  expect(configuration.files).toEqual(["out/**", "package.json"]);
  expect(configuration.asar).toBe(true);
  expect(configuration.extraFiles).toBeUndefined();
  expect(configuration.extraResources).toBeUndefined();
  // electron-builder adds what this section names to the package as well.
  for (const option of ["files", "extraFiles", "extraResources", "asar"]) {
    expect(configuration.win).not.toHaveProperty(option);
  }
});

test("the packaged program is no Node.js, takes no Node.js options and no --inspect, and loads its code only from an unchanged archive", async () => {
  const packager = await windowsPackager();
  const { electronFuses } = packager.config;

  expect(electronFuses).toEqual({
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    onlyLoadAppFromAsar: true,
    enableEmbeddedAsarIntegrityValidation: true,
  });
  // Without the hash in the program, the check would refuse every start.
  expect(packager.config.disableAsarIntegrity ?? false).toBe(false);
  expect(packager.config.asar).toBe(true);
});

test("the installer is for 64-bit Windows, and its name says its version and that it is unsigned", () => {
  const { nsis, win } = windowsPackageConfiguration();

  expect(win?.target).toEqual([{ target: "nsis", arch: ["x64"] }]);
  expect(nsis?.artifactName).toContain("${version}");
  expect(nsis?.artifactName).toContain("unsigned");
});

test("the installer installs for the current user without elevation, and an uninstall keeps the data", () => {
  const { nsis } = windowsPackageConfiguration();

  // An installer with pages offers an installation for all users.
  expect(nsis?.oneClick).toBe(true);
  expect(nsis?.perMachine).toBe(false);
  expect(nsis?.allowElevation).toBe(false);
  expect(nsis?.packElevateHelper).toBe(false);
  expect(nsis?.deleteAppDataOnUninstall).toBe(false);
});
