import { describe, expect, test } from "vitest";
import { isLocalDrivePath } from "./local-drive-path.ts";

// The rule is that of `path.win32` on every host, so these tables hold on
// Linux and macOS as they do on Windows, without a platform double. A rule
// that followed the host's own path module would accept `/folder` and
// refuse `C:\` off Windows.
describe("isLocalDrivePath", () => {
  test.each([
    ["the root of a drive", "C:\\"],
    ["a folder of a drive", "C:\\ProgramData\\MyManDev"],
    ["a lower-case drive letter", "d:\\data"],
    ["forward slashes", "C:/mixed/sep"],
    ["a mix of separators", "C:\\mixed/sep"],
    ["a folder name with spaces", "C:\\Program Files\\Git\\cmd"],
    ["a short 8.3 folder name", "C:\\PROGRA~1\\Git\\cmd"],
    // `..` above the root stays on the drive: it names `C:\x`.
    ["a parent step above the root", "C:\\..\\x"],
  ])("accepts %s: %j", (_name, value) => {
    expect(isLocalDrivePath(value)).toBe(true);
  });

  test.each([
    ["an empty string", ""],
    ["a relative folder", "folder"],
    ["a folder relative to the working folder", ".\\x"],
    ["a folder above the working folder", "..\\x"],
    // The current folder of drive C:, not its root.
    ["a drive alone", "C:"],
    ["a drive-relative folder", "C:folder"],
    // The current drive, whichever it is.
    ["a root-relative folder", "\\folder"],
    ["a root-relative folder with a forward slash", "/folder"],
    ["a network share", "\\\\server\\share"],
    ["a network share with forward slashes", "//server/share"],
    ["a network share with mixed separators", "\\/server\\share"],
    ["a network server with mixed separators", "/\\server"],
    ["a network server without a share", "\\\\server"],
    ["a network share in device form", "\\\\?\\UNC\\server\\share"],
    ["a device path", "\\\\.\\pipe\\x"],
    // A local drive in long-path form, refused on purpose (#398): only the
    // separator tells a device path from a drive path.
    ["a local drive in long-path form", "\\\\?\\C:\\x"],
    ["an object manager path", "\\??\\C:\\x"],
    ["a volume device path", "\\\\?\\GLOBALROOT\\Device\\HarddiskVolume1\\x"],
    ["a drive after a leading space", " C:\\x"],
    ["a digit in place of a drive letter", "1:\\x"],
    ["a fullwidth colon and backslash", "C\uff1a\uff3cx"],
  ])("refuses %s: %j", (_name, value) => {
    expect(isLocalDrivePath(value)).toBe(false);
  });

  test("reads the string only: a drive letter that may be mapped to a network share still passes", () => {
    expect(isLocalDrivePath("Z:\\share")).toBe(true);
  });
});
