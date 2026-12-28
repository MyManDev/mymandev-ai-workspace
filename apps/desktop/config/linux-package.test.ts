import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  Arch,
  LinuxPackager,
  Packager,
  Platform,
  type Target,
} from "electron-builder";
import { afterEach, expect, test } from "vitest";
import { PRODUCT_NAME } from "../src/shared/product.ts";
import { linuxPackageOptions } from "./linux-package.ts";

const PROJECT_DIR = resolve(import.meta.dirname, "..");

const PACKAGE_JSON = JSON.parse(
  readFileSync(resolve(PROJECT_DIR, "package.json"), "utf8"),
) as { version: string };

const packagers: Packager[] = [];

afterEach(async () => {
  // A deb target writes its scripts to temporary files at once.
  for (const packager of packagers.splice(0)) {
    await packager.tempDirManager.cleanup();
  }
});

/** electron-builder's own Linux packager, with this configuration. */
async function linuxPackager(): Promise<LinuxPackager> {
  const packager = new Packager(linuxPackageOptions(PROJECT_DIR));
  packagers.push(packager);
  // Also refuses an option that electron-builder does not know.
  await packager.validateConfig();
  return new LinuxPackager(packager);
}

/** electron-builder's own target, which would make this kind of package. */
function targetOf(packager: LinuxPackager, name: string): Target {
  const targets: Target[] = [];
  packager.createTargets([name], (_name, create) => {
    targets.push(create(resolve(PROJECT_DIR, "dist")));
  });
  const [target] = targets;
  if (target === undefined) {
    throw new Error(`electron-builder has no target ${name}`);
  }
  return target;
}

test("the package has the application's product name and version, its own company, and a program name without a scope", async () => {
  const packager = await linuxPackager();

  expect(packager.platform).toBe(Platform.LINUX);
  expect(packager.appInfo.id).toBe("com.mymandev.desktop");
  expect(packager.appInfo.productName).toBe(PRODUCT_NAME);
  expect(packager.appInfo.version).toBe(PACKAGE_JSON.version);
  expect(packager.appInfo.companyName).toBe("MyManDev");
  expect(packager.executableName).toBe("mymandev-ai-workspace");
});

test("an AppImage and a deb package are made for 64-bit Linux, and their names say the version and that they are unsigned", async () => {
  const packager = await linuxPackager();
  const start = `mymandev-ai-workspace-linux-${PACKAGE_JSON.version}`;

  expect(packager.platformSpecificBuildOptions.target).toEqual([
    { target: "AppImage", arch: ["x64"] },
    { target: "deb", arch: ["x64"] },
  ]);
  expect(
    packager.expandArtifactNamePattern(
      packager.config.appImage,
      "AppImage",
      Arch.x64,
    ),
  ).toBe(`${start}-x86_64-unsigned.AppImage`);
  expect(
    packager.expandArtifactNamePattern(packager.config.deb, "deb", Arch.x64),
  ).toBe(`${start}-amd64-unsigned.deb`);
});

test("the deb package names the project as its maintainer, and no person and no email address", async () => {
  const packager = await linuxPackager();

  // electron-builder throws here when it misses a homepage or a maintainer.
  expect(await targetOf(packager, "deb").checkOptions()).toEqual({
    name: "mymandev-ai-workspace",
    maintainer: "MyManDev",
    vendor: "MyManDev",
    url: "https://github.com/MyManDev/mymandev-ai-workspace",
  });
  const { linux, deb, extraMetadata } = packager.config;
  expect(JSON.stringify({ linux, deb, extraMetadata })).not.toContain("@");
});

test("removing the deb package runs only electron-builder's script, which does not touch the person's data", async () => {
  const packager = await linuxPackager();
  const target = targetOf(packager, "deb") as unknown as {
    readonly scriptFiles: Promise<{ readonly afterRemove: string }>;
  };
  const script = readFileSync((await target.scriptFiles).afterRemove, "utf8");

  expect(script).toContain("/usr/bin/mymandev-ai-workspace");
  expect(script).not.toMatch(/\/home|HOME|~|\.config|XDG|MyManDev(?! AI)/);
});

test("the menu entry in the AppImage does not turn off Chromium's sandbox", async () => {
  const packager = await linuxPackager();
  const target = targetOf(packager, "appimage") as unknown as {
    readonly desktopEntry: { readonly value: Promise<string> };
  };
  const entry = await target.desktopEntry.value;

  expect(entry).toContain("\nExec=AppRun %U\n");
  expect(entry).not.toContain("sandbox");
  expect(entry).toContain("\nCategories=Development;\n");
  // The name that Electron gives its windows (`desktopName`).
  expect(entry).toContain("\nStartupWMClass=mymandev-ai-workspace\n");
});
