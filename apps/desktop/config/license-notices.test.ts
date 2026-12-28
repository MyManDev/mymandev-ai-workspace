import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import type { AfterPackContext } from "electron-builder";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { headCommit, readPackageVersion } from "./app-version.ts";
import {
  addLicenseNotices,
  bundledPackages,
  type BundledPackage,
  sourceNotice,
  thirdPartyNotices,
} from "./license-notices.ts";

const DESKTOP = resolve(import.meta.dirname, "..");
const COMMIT = "1a2b3c4d5e6f708192a3b4c5d6e7f80912a3b4c5";

/** A project folder of its own, with the real application built in out/. */
let project: string;
let out: string;

beforeAll(() => {
  project = mkdtempSync(join(tmpdir(), "mymandev-notices-"));
  out = join(project, "out");
  // The real build takes about two seconds and needs no Electron binary.
  const { status, stderr } = spawnSync(
    process.execPath,
    [
      resolve(DESKTOP, "node_modules/electron-vite/bin/electron-vite.js"),
      "build",
      "--outDir",
      out,
    ],
    { cwd: DESKTOP, encoding: "utf8", windowsHide: true },
  );
  expect(status, stderr).toBe(0);
}, 60_000);

afterAll(() => {
  rmSync(project, { recursive: true, force: true });
});

function builtFiles(): string[] {
  return readdirSync(out, { recursive: true, encoding: "utf8" }).filter(
    (file) => extname(file) !== "",
  );
}

/** react as the build names it, with these changes. */
function react(changes: Partial<BundledPackage> = {}): BundledPackage {
  return {
    name: "react",
    version: "19.0.0",
    identifier: "MIT",
    text: "The text",
    folder: resolve(DESKTOP, "../../node_modules/react"),
    ...changes,
  };
}

describe("the real build", () => {
  test("names every npm package whose code is in the bundles, and the bundler", () => {
    // The bundles are not minified: a comment with the path of its file
    // stands before every module.
    const inBundles = new Set<string>();
    for (const file of builtFiles()) {
      if (/\.c?js$/.test(file)) {
        const code = readFileSync(join(out, file), "utf8");
        for (const [, name] of code.matchAll(
          /^\/\/ .*node_modules\/((?:@[^/\n]+\/)?[^/\n]+)\/.*$/gm,
        )) {
          inBundles.add(name ?? "");
        }
      }
    }
    expect([...inBundles]).toEqual(
      expect.arrayContaining(["react-dom", "zod", "openai"]),
    );

    const names = bundledPackages(out).map(({ name }) => name);
    expect(names.sort()).toEqual([...inBundles, "rolldown"].sort());
  });

  test("has a license text for every package, except the one that comes without", () => {
    const warnings: string[] = [];
    const notices = thirdPartyNotices(bundledPackages(out), (message) =>
      warnings.push(message),
    );

    expect(warnings).toEqual([
      "standardwebhooks@1.3.0 (MIT) comes without a license text.",
    ]);
    expect(notices).toContain("Copyright (c) Meta Platforms, Inc.");
    // Code of others inside the SDKs, whose licenses Vite does not read.
    expect(notices).toContain("Copyright (c) 2014, Nathan LaFreniere");
    expect(notices).toContain("Copyright (c) 2023 Promplate Dev Team");
  });

  test("holds no fonts, pictures, or styles of a package, which Vite would not write down", () => {
    expect(new Set(builtFiles().map((file) => extname(file)))).toEqual(
      new Set([".cjs", ".css", ".html", ".js", ".json"]),
    );
    const renderer = resolve(DESKTOP, "src/renderer");
    for (const file of readdirSync(renderer, {
      recursive: true,
      encoding: "utf8",
    })) {
      if (/\.(?:css|html)$/.test(file)) {
        expect(readFileSync(join(renderer, file), "utf8"), file).not.toMatch(
          /@import|node_modules/,
        );
      }
    }
  });
});

describe.each([
  { system: "win32", resources: "resources", electron: "." },
  {
    system: "darwin",
    resources: "A.app/Contents/Resources",
    electron: "A.app/Contents/Resources",
  },
  { system: "linux", resources: "resources", electron: "." },
])("a package for $system", ({ system, resources, electron }) => {
  /** The application's folder as electron-builder leaves it for the hook. */
  function unpacked(
    electronNotices = ["LICENSE.electron.txt", "LICENSES.chromium.html"],
  ) {
    const appOutDir = mkdtempSync(join(project, "unpacked-"));
    mkdirSync(join(appOutDir, resources), { recursive: true });
    for (const name of electronNotices) {
      writeFileSync(join(appOutDir, electron, name), name);
    }
    return {
      appOutDir,
      electronPlatformName: system,
      packager: {
        projectDir: project,
        getResourcesDir: (folder: string) => join(folder, resources),
      } as AfterPackContext["packager"],
    };
  }

  test("holds the application's license, the third-party notices, and the address of its source code", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const context = unpacked();
    addLicenseNotices(context);

    const folder = join(context.appOutDir, resources, "licenses");
    expect(readdirSync(folder).sort()).toEqual([
      "LICENSE.txt",
      "SOURCE-CODE.txt",
      "THIRD-PARTY-NOTICES.txt",
    ]);
    const read = (name: string) => readFileSync(join(folder, name), "utf8");
    expect(read("LICENSE.txt")).toBe(
      readFileSync(resolve(DESKTOP, "../../LICENSE"), "utf8"),
    );
    expect(read("LICENSE.txt")).toContain("GNU AFFERO GENERAL PUBLIC LICENSE");
    expect(read("THIRD-PARTY-NOTICES.txt")).toContain("\nreact-dom ");
    expect(read("SOURCE-CODE.txt")).toContain(
      `https://github.com/MyManDev/mymandev-ai-workspace/tree/${headCommit() ?? "(none)"}\n`,
    );
  });

  test.each(["LICENSE.electron.txt", "LICENSES.chromium.html"])(
    "is not made without %s",
    (missing) => {
      const context = unpacked(
        ["LICENSE.electron.txt", "LICENSES.chromium.html"].filter(
          (name) => name !== missing,
        ),
      );

      expect(() => addLicenseNotices(context)).toThrow(missing);
      expect(existsSync(join(context.appOutDir, resources, "licenses"))).toBe(
        false,
      );
    },
  );
});

test("a package without a license text, without a license, or with one that nobody accepted stops the script, and the error names all of them", () => {
  expect(() =>
    thirdPartyNotices([
      react({ text: undefined }),
      react({ name: "b", identifier: undefined }),
      react({ name: "c", identifier: "SSPL-1.0" }),
      react({ name: "d", identifier: "(MIT OR GPL-2.0-only)" }),
    ]),
  ).toThrow(
    [
      "react@19.0.0 has no license text.",
      "b@19.0.0 has the license (none), which nobody accepted yet.",
      "c@19.0.0 has the license SSPL-1.0, which nobody accepted yet.",
      "d@19.0.0 has the license (MIT OR GPL-2.0-only), which nobody accepted yet.",
    ].join("\n"),
  );
  // The same package with both is fine.
  expect(thirdPartyNotices([react()])).toContain("react 19.0.0\n");
});

test("a package that is known to come without a license text is accepted in that version only, and the notices say so", () => {
  const warn = vi.fn();
  const known = { name: "standardwebhooks", text: undefined };
  const notices = thirdPartyNotices(
    [react({ ...known, version: "1.3.0" })],
    warn,
  );

  expect(warn).toHaveBeenCalledOnce();
  expect(notices).toContain("comes without the text of it");
  expect(notices).toContain(
    "https://github.com/standard-webhooks/standard-webhooks",
  );
  expect(() =>
    thirdPartyNotices([react({ ...known, version: "1.4.0" })]),
  ).toThrow("standardwebhooks@1.4.0 has no license text.");
});

test("the source code's address names the full commit, and changes that are not in it are not hidden", () => {
  const notice = sourceNotice(COMMIT, false);

  expect(notice).toContain(`${readPackageVersion()} (commit 1a2b3c4)`);
  expect(notice).toContain("AGPL-3.0-only");
  expect(notice).toMatch(new RegExp(`/tree/${COMMIT}\n$`));
  expect(sourceNotice(COMMIT, true)).toContain(
    "changes that are not in this commit",
  );
  expect(() => sourceNotice(null, false)).toThrow("commit");
});
