// Makes the unsigned macOS test packages in dist/ from the built application
// in out/. Run it with `npm run package:macos`, which checks the system and
// builds out/ first.
import { dirname } from "node:path";
import { build } from "electron-builder";
import { macosPackageOptions } from "./macos-package.ts";

const files = await build(macosPackageOptions(dirname(import.meta.dirname)));
for (const file of files) {
  console.info(file);
}
