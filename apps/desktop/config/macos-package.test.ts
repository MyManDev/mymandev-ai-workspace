import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Arch, MacPackager, Packager } from "electron-builder";
import { afterEach, expect, test, vi } from "vitest";
import { PRODUCT_NAME } from "../src/shared/product.ts";
import {
  macosPackageConfiguration,
  macosPackageOptions,
} from "./macos-package.ts";

const PROJECT_DIR = resolve(import.meta.dirname, "..");

const PACKAGE_JSON = JSON.parse(
  readFileSync(resolve(PROJECT_DIR, "package.json"), "utf8"),
) as { version: string; devDependencies: Record<string, string> };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** electron-builder's own macOS packager, with this configuration. */
async function macosPackager(): Promise<MacPackager> {
  const packager = new Packager(macosPackageOptions(PROJECT_DIR));
  // Also refuses an option that electron-builder does not know.
  await packager.validateConfig();
  return new MacPackager(packager);
}

test("the package has the application's ID, product name, and version, and its own company", async () => {
  const { appInfo } = await macosPackager();

  expect(appInfo.macBundleIdentifier).toBe("com.mymandev.desktop");
  expect(appInfo.productName).toBe(PRODUCT_NAME);
  expect(appInfo.version).toBe(PACKAGE_JSON.version);
  expect(appInfo.companyName).toBe("MyManDev");
});

test("a disk image and a ZIP archive are made for each processor, and their names say the version, the processor, and that they are unsigned", async () => {
  const packager = await macosPackager();
  const name = (ext: string, arch: Arch) =>
    packager.expandArtifactNamePattern(undefined, ext, arch);
  const start = `mymandev-ai-workspace-macos-${PACKAGE_JSON.version}`;

  expect(packager.platformSpecificBuildOptions.target).toEqual([
    { target: "dmg", arch: ["arm64", "x64"] },
    { target: "zip", arch: ["arm64", "x64"] },
  ]);
  expect(name("dmg", Arch.arm64)).toBe(`${start}-arm64-unsigned.dmg`);
  expect(name("dmg", Arch.x64)).toBe(`${start}-x64-unsigned.dmg`);
  expect(name("zip", Arch.arm64)).toBe(`${start}-arm64-unsigned.zip`);
  expect(name("zip", Arch.x64)).toBe(`${start}-x64-unsigned.zip`);
  // A name of its own would win over the shared one.
  expect(packager.config.dmg).not.toHaveProperty("artifactName");
});

test("no identity signs, also with a certificate and an Apple account in the environment", async () => {
  // electron-builder signs on macOS only, and in a pull request's build only
  // with this variable.
  vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
  vi.stubEnv("CSC_FOR_PULL_REQUEST", "true");
  vi.stubEnv("CSC_LINK", "missing-certificate.p12");
  vi.stubEnv("CSC_KEY_PASSWORD", "unused");
  vi.stubEnv("CSC_NAME", "Somebody");
  vi.stubEnv("CSC_KEYCHAIN", "missing.keychain");
  vi.stubEnv("APPLE_ID", "unused");
  vi.stubEnv("APPLE_APP_SPECIFIC_PASSWORD", "unused");
  vi.stubEnv("APPLE_TEAM_ID", "unused");
  const packager = await macosPackager();
  const certificate = vi.spyOn(packager.codeSigningInfo, "value", "get");

  // The type hides the method that the packager calls for the application.
  const { sign } = packager as unknown as {
    sign(app: string, options: null, arch: Arch): Promise<boolean>;
  };
  expect(await sign.call(packager, resolve("A.app"), null, Arch.arm64)).toBe(
    false,
  );
  // It did not even look for a certificate.
  expect(certificate).not.toHaveBeenCalled();
  // With any other value, electron-builder would look for one.
  expect(packager.platformSpecificBuildOptions.identity).toBeNull();
  expect(packager.platformSpecificBuildOptions.notarize).toBe(false);
  expect(packager.config.dmg?.sign ?? false).toBe(false);
});

test("the application gets a new ad-hoc signature after its last change, without which Apple silicon would not start it", async () => {
  const { config } = await macosPackager();

  expect(config.electronFuses?.resetAdHocDarwinSignature).toBe(true);
  // These hooks could change the application after the signature. The one of
  // the license notices, afterPack, runs before it.
  for (const hook of ["afterSign", "afterAllArtifactBuild"]) {
    expect(config).not.toHaveProperty(hook);
  }
});

test("signing's parts are not here yet: no hardened runtime, entitlements, or provisioning profile", () => {
  const { mac } = macosPackageConfiguration();

  for (const option of [
    "hardenedRuntime",
    "entitlements",
    "entitlementsInherit",
    "provisioningProfile",
  ]) {
    expect(mac).not.toHaveProperty(option);
  }
});
