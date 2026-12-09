// The paths that the write tools never write (#36, second slice; Project
// Manager decision of 2026-12-08). A security review found that writing a
// hidden file would let an agent write the files that run code in this
// repository, which this repository itself uses (`core.hooksPath` points at
// `.githooks`), so a `repo.write` grant would give what only
// `terminal.execute` is meant to give. These paths stay readable and are
// never written.
//
// This module is lexical only: it reads no file, and it decides on the
// segments of a path, each compared in lower case, as the name rules of
// `repository-path.ts` do, because Windows and macOS name files without
// regard to case by default. The write tools run it twice: over the
// segments that the call names, and again over the segments of the real path
// of the deepest existing ancestor, so that a name which the file system
// resolves to a denied entry by another spelling (a Windows 8.3 short name
// such as `GIT~1`) is denied as well (`write-tools.ts`).
//
// The list is a default until the Project Manager decides otherwise. It errs
// on the side of refusing, as the secret list does: every rule holds at any
// depth, so a nested package's `.husky` or `.github/workflows` is denied
// too, although only the repository's own top-level folder makes GitHub run
// a workflow. A denied folder is denied with everything under it, so a call
// can neither write into it nor create, delete, or move it.

/**
 * The rules of the deny list (Project Manager decision of 2026-12-08; the
 * list itself is a default until the Project Manager decides).
 *
 * - `folders`: a segment of this name, at any depth, with everything under
 *   it: the Git folder (`.git`, which the name rules of
 *   `repository-path.ts` already refuse for reading and for writing), the
 *   Git hooks of this repository (`.githooks`) and of husky (`.husky`),
 *   each of which Git runs on a commit, and the development container
 *   (`.devcontainer`), whose `devcontainer.json` names commands that run
 *   when the container is built.
 * - `nested`: a segment of one of these names directly under a segment of
 *   the parent's name, with everything under it: `.github/workflows` and
 *   `.github/actions`, which GitHub runs, and `.vscode/tasks.json` and
 *   `.vscode/launch.json`, which the editor runs. The rest of `.vscode` and
 *   of `.github` stays writable.
 * - `names`: a segment of this name, at any depth, a file that can run code
 *   when dependencies are installed: a `package.json`, whose `scripts` npm
 *   runs (refused whole; see the note below), `.npmrc`, which can name a
 *   registry and an install script's environment and which the secret list
 *   already refuses for reading and for writing, and `.devcontainer.json`,
 *   the second place where a development container is defined.
 *
 * Why a `package.json` is refused whole, rather than only a write that
 * changes a script field (the Project Manager left the choice to the write
 * slice): a rule on the file's content would have to compare the script
 * fields of the text on disk with those of the text to write, which means
 * parsing both, agreeing on what a script field is (`scripts`, and the
 * `npm` lifecycle fields that run on an install), and reading the file that
 * is about to be replaced, so the decision would rest on a read that a
 * later change can invalidate, and on JSON that can hold the same key twice
 * or spell it with escapes. Refusing the file is one comparison of one
 * segment, it is provable by a test, and it cannot be worked around by the
 * shape of the JSON. The cost is that an agent cannot add a dependency or
 * change a version; the person does that, or a later decision of the
 * Project Manager narrows the rule.
 */
export const WRITE_DENY_RULES = Object.freeze({
  folders: Object.freeze([
    ".git",
    ".githooks",
    ".husky",
    ".devcontainer",
  ] as const),
  nested: Object.freeze([
    Object.freeze({
      parent: ".github",
      names: Object.freeze(["workflows", "actions"] as const),
    }),
    Object.freeze({
      parent: ".vscode",
      names: Object.freeze(["tasks.json", "launch.json"] as const),
    }),
  ] as const),
  names: Object.freeze([
    "package.json",
    ".npmrc",
    ".devcontainer.json",
  ] as const),
});

/**
 * Whether these path segments name a path that is never written: the
 * segments of a path relative to the repository's top-level folder, as
 * `parseRepositoryPath` gives them, or the segments of a real path under
 * the repository's real folder. The repository's folder itself, with no
 * segment, is not denied here; the write tools refuse it on their own,
 * since no write names the folder itself.
 */
export function isDeniedWritePath(segments: readonly string[]): boolean {
  const names = segments.map((segment) => segment.toLowerCase());
  for (const [index, name] of names.entries()) {
    if (WRITE_DENY_RULES.folders.some((folder) => folder === name)) {
      return true;
    }
    if (WRITE_DENY_RULES.names.some((denied) => denied === name)) {
      return true;
    }
    const next = names[index + 1];
    if (
      next !== undefined &&
      WRITE_DENY_RULES.nested.some(
        (rule) =>
          rule.parent === name && rule.names.some((child) => child === next),
      )
    ) {
      return true;
    }
  }
  return false;
}
