// The one rule for a Windows folder that a variable of the environment names
// and that must be on a local drive: the device key's local data folder
// (`device-key/key-folder.ts`, from `LOCALAPPDATA`), the shell tool's
// system folder (`shell-process.ts`, from `SYSTEMROOT` or `WINDIR`), and the
// folders of `PATH` in which the Git executable is looked up
// (`findGitExecutable` of `git-process.ts`, #428) and that Git is given
// (`gitPathEntries` of `git-process.ts`, #430). The folder in which a command
// of the shell tool starts is held to it as well (`shell-process.ts`).
import path from "node:path";

/**
 * Whether `value` is the full path of a folder on a local drive, such as
 * `D:\Data\Local`, by the rules of `path.win32`. Refused:
 *
 * - a relative path, which follows the working folder, and a path without a
 *   drive or a separator at its start: `C:` alone and `C:folder` follow the
 *   current folder of that drive. `path.win32.isAbsolute` refuses these, so
 *   a path that passes it has a root of `X:\` or one that begins with a
 *   separator; the length test below is only a backstop for that;
 * - a root that begins with a separator, whatever its length. That is
 *   `\folder`, which follows the current drive, every network path,
 *   `\\server\share` and `//server/share` and their device form
 *   `\\?\UNC\server\share`, and every other device path, `\\.\...` and
 *   `\\?\...`. `path.win32.parse` answers the whole `\\server\share` as the
 *   root of such a path, so the length test alone accepts it (#398). This
 *   also refuses `\\?\C:\...`, which is a local drive in its long-path form:
 *   that is deliberate, because the separator is the only thing that tells a
 *   device path from a drive path, and the folders read through this rule
 *   are written by Windows in the ordinary form.
 *
 * It reads the string only. A drive letter that is mapped to a network
 * share, or a folder link on a local drive, still passes.
 */
export function isLocalDrivePath(value: string): boolean {
  if (!path.win32.isAbsolute(value)) {
    return false;
  }
  const root = path.win32.parse(value).root;
  return root.length >= 3 && !root.startsWith("\\") && !root.startsWith("/");
}
