// The settings with which a repository's own Git configuration refuses a push
// (Project Manager decision of 2026-12-28, #450): `git_push` (`git-tools.ts`)
// is refused (`repository_config`) when that configuration holds one of the
// settings below, most of which can start a program during the push or change
// where it goes. The same setting in the person's global or system
// configuration is the person's own and keeps working. The known cost,
// accepted with the decision: a deploy key that one repository sets through
// `core.sshCommand` is refused as well.
//
// The repository's own configuration is `.git/config` (the common one, for a
// linked worktree), `config.worktree` where `extensions.worktreeConfig` turns
// it on, and every file that these include (`include.path`, `includeIf`). Git
// itself says which scope a setting has, so no file is looked for or parsed
// here.
//
// Only names are read, never a value: a setting that is there counts as set,
// also with an empty value, and no name or value leaves this module, because
// a value and the middle part of a name can hold a URL with a token.

/**
 * The settings that count whatever the part between the section and the
 * variable is (a remote's name, a URL), as Git writes the section and the
 * variable, in lower case. `steersPush` adds the ones that need more than
 * that: the section `credential`, `remote.<name>.pushurl`, and
 * `remotes.<group>`. Checked against the push that `git-tools.ts` runs, with
 * Git 2.53 and with the documentation of later versions:
 *
 * - `core.sshCommand`, `core.gitProxy`: the program that connects.
 *   `ssh.variant`: how that program is given the port, which decides where
 *   it connects.
 * - `core.askPass`: the program that asks for a credential.
 * - `remote.<name>.receivepack`: the program at the other end, which runs on
 *   this machine for a remote that is a local path. `remote.<name>.vcs`: the
 *   remote helper that replaces Git's own transport.
 * - `remote.<name>.uploadpack`, `core.alternateRefsCommand`,
 *   `gc.recentObjectsHook`: programs of the fetch that Git can run inside a
 *   push, to agree on common commits (`push.negotiate`) or, before Git 2.44,
 *   for a missing object of a partial clone.
 * - `hook.<name>.command`, `hook.<name>.event`: a hook that the configuration
 *   names, which Git knows since 2.54.
 * - `core.unsetEnvVars`: on Windows, takes variables away from the programs
 *   that Git starts, and with them the settings that the push is run with.
 * - `trace2.normalTarget`, `trace2.perfTarget`, `trace2.eventTarget`: files
 *   to write. Git reads them from the person's and the system's
 *   configuration alone, but Git Credential Manager, which a push can start,
 *   reads them from the repository's as well and writes to those paths.
 * - `push.pushOption`: a text that the push sends to the server, which can
 *   act on it. It refuses the push rather than being cleared, because
 *   `-c push.pushOption=` would drop the person's own options too.
 * - `url.<base>.insteadOf`, `url.<base>.pushInsteadOf`: another
 *   destination.
 * - `http.proxy`, `http.<url>.proxy`, `remote.<name>.proxy`,
 *   `http.curloptResolve`, `http.<url>.curloptResolve`: another machine that
 *   the push connects to.
 *
 * The `remote.<name>` settings of this list count for every remote, not for
 * the pushed one alone: the fetch inside a push looks its remote up by the
 * URL or takes it from a partial clone, and since Git 2.55 a group of the
 * person's own configuration can send a push to other remotes. The cost is
 * that such a setting of a remote that the push does not use refuses it too.
 *
 * Not in the list, because the command line or the environment of the push
 * decides them already: `push.gpgSign` with `gpg.*` (`--no-signed`),
 * `push.recurseSubmodules` and `submodule.recurse`
 * (`--recurse-submodules=no`), `push.followTags` (`--no-follow-tags`),
 * `core.hooksPath` and `core.fsmonitor` (`-c`), `core.pager` and
 * `pager.push` (`--no-pager`), `protocol.ext.allow` (`-c`), and
 * `push.default`, `remote.pushDefault`, `branch.<name>.pushRemote`, and
 * `remote.<name>.push` (the push names its remote and its refs). With
 * `remote.<name>.mirror`, Git refuses a push that names a ref.
 */
export const PUSH_STEERING_SETTINGS = Object.freeze([
  "core.sshcommand",
  "core.gitproxy",
  "core.askpass",
  "core.alternaterefscommand",
  "core.unsetenvvars",
  "ssh.variant",
  "gc.recentobjectshook",
  "hook.command",
  "hook.event",
  "trace2.normaltarget",
  "trace2.perftarget",
  "trace2.eventtarget",
  "push.pushoption",
  "http.proxy",
  "http.curloptresolve",
  "remote.receivepack",
  "remote.uploadpack",
  "remote.vcs",
  "remote.proxy",
  "url.insteadof",
  "url.pushinsteadof",
] as const);

/**
 * The settings of the section `credential` that do not refuse a push, for
 * every URL or for one: which account is asked for, and whether the path is
 * a part of the question. Every other name of the section counts, one that
 * this code does not know included, because the section is not Git's alone: a
 * credential helper reads settings of its own there, from the repository as
 * well. Git Credential Manager, the default of Git for Windows, takes from it
 * a program to start (`uiHelper`), files to write (`trace`), a proxy, and the
 * addresses that it signs in at.
 */
export const PLAIN_CREDENTIAL_SETTINGS = Object.freeze([
  "username",
  "usehttppath",
] as const);

/**
 * The scopes that are not the repository's: the person's configuration, the
 * system's, and the `-c` options of the command itself. Every other scope
 * counts as the repository's, one that a later Git adds included.
 */
const OTHER_SCOPES: readonly string[] = Object.freeze([
  "system",
  "global",
  "command",
]);

/**
 * Lists the name of every setting that Git would read in the repository, each
 * with its scope (`--show-scope`, Git 2.26 and later). It lists the whole
 * configuration rather than the repository's file alone, so that Git decides
 * each `includeIf` as it does for the push.
 */
export const SCOPED_SETTINGS_ARGS = Object.freeze([
  "config",
  "--show-scope",
  "--includes",
  "-z",
  "--name-only",
  "--list",
]);

/** The exit code of a Git command that does not know an option. */
export const UNKNOWN_OPTION_EXIT_CODE = 129;

/**
 * The same for a Git before 2.26, which knows no `--show-scope`: the names of
 * `.git/config` and of the files that it includes. `includeIf` has no
 * condition there that reads another file of the configuration
 * (`hasconfig`, Git 2.36), so this list is complete but for
 * `config.worktree` (`localSettingsSteerPush`).
 */
export const LOCAL_SETTINGS_ARGS = Object.freeze([
  "config",
  "--local",
  "--includes",
  "-z",
  "--name-only",
  "--list",
]);

/**
 * Whether a setting of this name steers a push to `remote`, the name that the
 * push gives to Git. Git writes the section and the variable in lower case
 * and keeps the case of the part between them, which can hold dots, so the
 * section ends at the first dot and the variable begins after the last one.
 *
 * `remote.<name>.pushurl` counts for the pushed remote alone, whose name Git
 * compares with its case: a push to one remote does not read another's, which
 * a repository often holds to prevent a push to that other remote.
 * `remotes.<group>` counts for a group with the pushed remote's name: since
 * Git 2.55 a push to such a name goes to the remotes of the group. The case
 * is ignored there, because Git writes a group's name in lower case.
 */
function steersPush(name: string, remote: string): boolean {
  const first = name.indexOf(".");
  const last = name.lastIndexOf(".");
  const section = name.slice(0, first).toLowerCase();
  const variable = name.slice(last + 1).toLowerCase();
  if (section === "credential") {
    return !(PLAIN_CREDENTIAL_SETTINGS as readonly string[]).includes(variable);
  }
  if (section === "remotes") {
    return name.slice(first + 1).toLowerCase() === remote.toLowerCase();
  }
  if (section === "remote" && variable === "pushurl") {
    return name.slice(first + 1, last) === remote;
  }
  return (PUSH_STEERING_SETTINGS as readonly string[]).includes(
    `${section}.${variable}`,
  );
}

/** The fields of a `-z` output, or null when the last one is cut. */
function fieldsOf(output: string): string[] | null {
  const fields = output.split("\0");
  return fields.pop() === "" ? fields : null;
}

/**
 * Whether the repository's own configuration steers a push to `remote`, by
 * the output of `SCOPED_SETTINGS_ARGS`: a scope and a name for each setting.
 * Null when the output is not that, which must refuse the push as well.
 */
export function scopedSettingsSteerPush(
  output: string,
  remote: string,
): boolean | null {
  const fields = fieldsOf(output);
  if (fields === null || fields.length % 2 !== 0) {
    return null;
  }
  return fields.some(
    (name, index) =>
      index % 2 === 1 &&
      !OTHER_SCOPES.includes(fields[index - 1] ?? "") &&
      steersPush(name, remote),
  );
}

/**
 * The same by the output of `LOCAL_SETTINGS_ARGS`, a name for each setting,
 * all of them the repository's own. `extensions.worktreeConfig` counts as
 * well, whatever its value: it can turn on `config.worktree`, which this
 * output does not hold.
 */
export function localSettingsSteerPush(
  output: string,
  remote: string,
): boolean | null {
  const fields = fieldsOf(output);
  return (
    fields?.some(
      (name) =>
        name.toLowerCase() === "extensions.worktreeconfig" ||
        steersPush(name, remote),
    ) ?? null
  );
}
