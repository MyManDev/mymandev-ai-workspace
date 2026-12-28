// Turns off the hooks that Git's configuration defines (Git 2.54 and later),
// for one command of the Git tools (`git-tools.ts`). Hooks are off there
// (Project Manager decision of 2026-12-07), and `core.hooksPath` leaves Git
// no hook file, but a hook of the configuration is none:
// `hook.<name>.command` is a command and `hook.<name>.event` says when Git
// runs it. Each one is turned off by its name, `hook.<name>.enabled=false`,
// whatever configuration it comes from, the person's own included. Git has
// no setting that turns all of them off. `hook.<event>.enabled=false` turns
// off every hook of one event, but only since Git 2.55: Git 2.54 takes the
// event for the name of a hook. An older Git reads none of these settings.

import { overridesFit } from "../git-status.ts";

/**
 * Lists the names of the settings of every filter driver and of every hook
 * of the configuration, for a command that turns both off: the query of the
 * inspection (`FILTER_DRIVER_ARGS` of `git-inspector.ts`) with the section
 * `hook` as well.
 */
export const FILTER_AND_HOOK_ARGS = Object.freeze([
  "config",
  "-z",
  "--name-only",
  "--get-regexp",
  "^(filter|hook)\\.",
]);

/** The most hooks of the configuration that are turned off. */
export const MAX_CONFIGURED_HOOKS = 64;

/**
 * The `-c` options that turn off every hook that `output` names, a list of
 * settings' names with a NUL after each; a field that is no setting of a
 * hook is passed over. Undefined, which must stop the command, when there
 * are too many hooks, when their names are too long (`overridesFit`), or when
 * the name of one cannot be written as a `-c` option: with a "=", which ends
 * the key, or with U+FFFD, which stands in `output` for bytes that are no
 * UTF-8, so that the option would name another hook.
 */
export function hookOverrideArgs(output: string): string[] | undefined {
  const names = new Set<string>();
  for (const setting of output.split("\0")) {
    const last = setting.lastIndexOf(".");
    if (setting.startsWith("hook.") && last >= "hook.".length) {
      names.add(setting.slice("hook.".length, last));
    }
  }
  if (
    names.size > MAX_CONFIGURED_HOOKS ||
    [...names].some((name) => /[=\ufffd]/u.test(name))
  ) {
    return undefined;
  }
  const args = [...names].flatMap((name) => [
    "-c",
    `hook.${name}.enabled=false`,
  ]);
  return overridesFit(args) ? args : undefined;
}
