import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, resolve, sep } from "node:path";
import type { AfterPackContext } from "electron-builder";
import {
  appVersion,
  hasUncommittedChanges,
  headCommit,
  readPackageVersion,
} from "./app-version.ts";
import { PRODUCT_NAME } from "../src/shared/product.ts";

// The license notices of every package (#710, ADR 0017, decision 8). Vite
// writes down which packages it bundled, and addLicenseNotices makes the
// files from it while electron-builder makes the package.

const DESKTOP = resolve(import.meta.dirname, "..");
const REPOSITORY = resolve(DESKTOP, "../..");

/** Where the source code of the application is published. */
export const REPOSITORY_URL =
  "https://github.com/MyManDev/mymandev-ai-workspace";

/**
 * Vite's `build.license`: each of the three builds writes this file into its
 * folder of out/, with the name, version, license identifier, and license
 * text of every npm package whose modules it bundled. The packages of this
 * repository are not in it: they are the application, under its license.
 */
export const LICENSE_OPTION = { fileName: "licenses.json" };

const TARGETS = ["main", "preload", "renderer"] as const;

/** The folder of the notices, inside the package's resources folder. */
const NOTICES_FOLDER = "licenses";

/** One entry of Vite's file. It leaves out what a package does not have. */
interface LicenseEntry {
  readonly name: string;
  readonly version: string;
  readonly identifier?: string;
  readonly text?: string;
}

/** A package whose code is in the application, and where npm put it. */
export interface BundledPackage extends LicenseEntry {
  readonly folder: string;
}

/**
 * The licenses that a bundled package may have beside the application's
 * AGPL-3.0-only. Another one stops the package script until a person has
 * looked at it and added it here.
 */
const ACCEPTED_LICENSES: ReadonlySet<string> = new Set([
  "Apache-2.0",
  "MIT",
  "Unlicense",
]);

/**
 * Packages that name an accepted license and come without its text, each in
 * the version that was looked at, with the address of their source. The
 * notices say that the text is missing, and the package script warns.
 */
const WITHOUT_LICENSE_TEXT: ReadonlyMap<string, string> = new Map([
  [
    "standardwebhooks@1.3.0",
    "https://github.com/standard-webhooks/standard-webhooks",
  ],
]);

/** Electron's own notices, under the names that electron-builder gives. */
const ELECTRON_NOTICES = ["LICENSE.electron.txt", "LICENSES.chromium.html"];

const NOTICE_FILE =
  /^(?:(?:third-?party-?)?(?:licen[cs]es?|notices?)|copying)(?:-[\w-]+)?(?:\.(?:md|txt))?$/i;

/** The folder in which npm installed this version of the package. */
function packageFolder(name: string, version: string): string {
  for (const root of [DESKTOP, REPOSITORY]) {
    const folder = resolve(root, "node_modules", name);
    const manifest = resolve(folder, "package.json");
    if (
      existsSync(manifest) &&
      (JSON.parse(readFileSync(manifest, "utf8")) as { version?: string })
        .version === version
    ) {
      return folder;
    }
  }
  throw new Error(`The folder of ${name} ${version} was not found.`);
}

/**
 * The texts of every license file in the package. Vite reads only one, in
 * the package's own folder; some packages have a second one there, or hold
 * code of others with its license beside it.
 */
function licenseTexts(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter(
      (file) =>
        NOTICE_FILE.test(basename(file)) &&
        !file.split(sep).includes("node_modules"),
    )
    .sort()
    .map((file) => readFileSync(resolve(folder, file), "utf8").trim());
}

/**
 * Rolldown, the bundler inside Vite. It writes small functions of its own
 * into the bundles, and Vite's file leaves them out, because they belong to
 * no package that the application imports.
 */
function bundler(): BundledPackage {
  const vite = createRequire(import.meta.url).resolve("vite/package.json");
  const file = createRequire(vite).resolve("rolldown/package.json");
  const { name, version, license } = JSON.parse(readFileSync(file, "utf8")) as {
    name: string;
    version: string;
    license: string;
  };
  const text = readFileSync(resolve(file, "../LICENSE"), "utf8").trim();
  return { name, version, identifier: license, text, folder: dirname(file) };
}

/** Every package whose code is in the built application in `outDir`. */
export function bundledPackages(outDir: string): BundledPackage[] {
  const packages = new Map<string, BundledPackage>();
  for (const target of TARGETS) {
    const file = resolve(outDir, target, LICENSE_OPTION.fileName);
    for (const entry of JSON.parse(
      readFileSync(file, "utf8"),
    ) as LicenseEntry[]) {
      packages.set(`${entry.name}@${entry.version}`, {
        ...entry,
        folder: packageFolder(entry.name, entry.version),
      });
    }
  }
  const tool = bundler();
  packages.set(`${tool.name}@${tool.version}`, tool);
  return [...packages.keys()].sort().flatMap((key) => packages.get(key) ?? []);
}

/**
 * The text of the third-party notices. Throws, with every reason, when a
 * package has no accepted license or no license text, unless a person wrote
 * it down in WITHOUT_LICENSE_TEXT. `warn` hears of each of those.
 */
export function thirdPartyNotices(
  packages: readonly BundledPackage[],
  warn: (message: string) => void = console.warn,
): string {
  const problems: string[] = [];
  const sections: string[] = [];
  for (const { name, version, identifier, text, folder } of packages) {
    const key = `${name}@${version}`;
    if (identifier === undefined || !ACCEPTED_LICENSES.has(identifier)) {
      problems.push(
        `${key} has the license ${identifier ?? "(none)"}, which nobody accepted yet.`,
      );
      continue;
    }
    const texts: string[] = [];
    if (text !== undefined) {
      texts.push(...new Set([text, ...licenseTexts(folder)]));
    } else {
      const source = WITHOUT_LICENSE_TEXT.get(key);
      if (source === undefined) {
        problems.push(`${key} has no license text.`);
        continue;
      }
      warn(`${key} (${identifier}) comes without a license text.`);
      texts.push(
        `This package names its license and comes without the text of it.\nIts source code: ${source}`,
      );
    }
    sections.push(
      `${"=".repeat(76)}\n${name} ${version}\nLicense: ${identifier}\n${"=".repeat(76)}\n\n${texts.join(`\n\n${"-".repeat(76)}\n\n`)}\n`,
    );
  }
  if (problems.length > 0) {
    throw new Error(
      `The license notices cannot be made (apps/desktop/config/license-notices.ts):\n${problems.join("\n")}`,
    );
  }
  return `${PRODUCT_NAME} contains code of these packages.\n\n${sections.join("\n")}`;
}

/**
 * The address of the source code that this package was built from, which the
 * AGPL asks for. Throws without a commit: there would be no address.
 */
export function sourceNotice(
  commit: string | null,
  uncommittedChanges: boolean,
): string {
  if (commit === null) {
    throw new Error(
      "The license notices need the commit that the package is built from, and Git gave none.",
    );
  }
  const lines = [
    `${PRODUCT_NAME} ${appVersion(readPackageVersion(), () => commit)}`,
    "License: AGPL-3.0-only (LICENSE.txt in this folder)",
    "",
    "The source code of this version:",
    `${REPOSITORY_URL}/tree/${commit}`,
  ];
  if (uncommittedChanges) {
    lines.push(
      "",
      "This package was built with changes that are not in this commit.",
    );
  }
  return `${lines.join("\n")}\n`;
}

/**
 * electron-builder's `afterPack` hook, which the packages of every system
 * share. It runs when the application's folder is complete and before the
 * switches, the ad-hoc signature on macOS, and the installer, so all of them
 * include these files. The hash of app.asar does not cover them. An error
 * here ends the package script before it makes a package.
 *
 * electron-builder's `extraResources` would only warn about a missing file.
 */
export function addLicenseNotices({
  appOutDir,
  electronPlatformName,
  packager,
}: Pick<
  AfterPackContext,
  "appOutDir" | "electronPlatformName" | "packager"
>): void {
  const resources = packager.getResourcesDir(appOutDir);
  // Electron's archive holds both files. electron-builder keeps them beside
  // the program and, on macOS, moves them into the application's resources.
  // It says nothing when one is missing.
  const electron = electronPlatformName === "darwin" ? resources : appOutDir;
  for (const name of ELECTRON_NOTICES) {
    if (!existsSync(resolve(electron, name))) {
      throw new Error(`Electron's notices are not in the package: ${name}.`);
    }
  }

  const commit = headCommit();
  const changed = commit !== null && hasUncommittedChanges();
  if (changed) {
    console.warn(
      "This package is built with changes that are not committed. Its SOURCE-CODE.txt says so.",
    );
  }
  const source = sourceNotice(commit, changed);
  const notices = thirdPartyNotices(
    bundledPackages(resolve(packager.projectDir, "out")),
  );
  const folder = resolve(resources, NOTICES_FOLDER);
  mkdirSync(folder, { recursive: true });
  copyFileSync(resolve(REPOSITORY, "LICENSE"), resolve(folder, "LICENSE.txt"));
  writeFileSync(resolve(folder, "SOURCE-CODE.txt"), source);
  writeFileSync(resolve(folder, "THIRD-PARTY-NOTICES.txt"), notices);
}
