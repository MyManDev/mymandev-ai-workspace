// Makes the unsigned Windows test package in dist/ from the built
// application in out/. Run it with `npm run package:windows`, which builds
// out/ first.
import { dirname } from "node:path";
import { build } from "electron-builder";
import { windowsPackageOptions } from "./windows-package.ts";

const files = await build(windowsPackageOptions(dirname(import.meta.dirname)));
for (const file of files) {
  console.info(file);
}
