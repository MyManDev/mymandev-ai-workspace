// Stops a package script on the wrong system before it builds anything: each
// system makes its own packages (ADR 0017). Run as
// `node config/check-system.ts <platform>`, with a value of
// `process.platform`.
const NAMES: Readonly<Record<string, string>> = {
  darwin: "macOS",
  linux: "Linux",
  win32: "Windows",
};

function nameOf(platform: string): string {
  return NAMES[platform] ?? platform;
}

const required = process.argv[2] ?? "";
if (required !== process.platform) {
  console.error(
    `The ${nameOf(required)} test packages can only be made on ${nameOf(required)}. This computer runs ${nameOf(process.platform)}. Nothing was built.`,
  );
  process.exitCode = 1;
}
