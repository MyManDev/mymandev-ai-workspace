// Makes the unsigned Linux test packages in dist/ from the built application
// in out/. Run it with `npm run package:linux`, which checks the system and
// builds out/ first.
import { dirname } from "node:path";
import { build } from "electron-builder";
import { linuxPackageOptions } from "./linux-package.ts";

const files = await build(linuxPackageOptions(dirname(import.meta.dirname)));
for (const file of files) {
  console.info(file);
}
