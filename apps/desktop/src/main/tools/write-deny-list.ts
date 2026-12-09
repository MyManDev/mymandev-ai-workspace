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
// A move of a folder carries its whole content to a new path, so the write
// tools ask this module about more than the two paths that the call names:
// the destination's segments together with every relative path inside the
// moved folder, and the source's segments with the same paths, so that a
// move neither brings a path into a denied place nor takes a denied path out
// of one. A folder whose destination is named like the parent of a `nested`
// rule is refused on its own (`WRITE_DENY_NESTED_PARENTS` below), because an
// entry created in the moved folder after the walk would land under that
// name. The walk is bounded, and a tree that cannot be read whole is refused
// (`write-tools.ts`, `movedFolderRefusal`).
//
// The list is a default until the Project Manager decides otherwise. It errs
// on the side of refusing, as the secret list does: every rule holds at any
// depth, so a nested package's `.husky` or `.github/workflows` is denied
// too, although only the repository's own top-level folder makes GitHub run
// a workflow. A denied folder is denied with everything under it, so a call
// can neither write into it nor create, delete, or move it.
//
// What the list does not do (independent security review of 2026-12-09): it
// holds the paths that the Project Manager enumerated on 2026-12-08, which
// are declarations that another program runs, and not the files that those
// declarations run. It does not close every way from a write to code that
// runs, and it must never be described as making `repo.write` unable to
// stand in for `terminal.execute`. In this repository
// `.github/workflows/check.yml` runs `npm run check`, so a write to
// `eslint.config.mjs` or to `scripts/check-text.mjs`, neither of which is on
// the list, runs chosen code in CI on the next pull request and on a
// developer's machine at the next `npm run check`. The same holds for
// `.claude/**`, for lint, test, and build configuration at any depth, for
// `scripts/**`, `.github/CODEOWNERS`, and `.gitattributes`, and for a
// `Makefile`, a `Dockerfile`, `docker-compose.yml`, another forge's CI file
// (`.gitlab-ci.yml`, `.circleci/config.yml`), `conftest.py`,
// `sitecustomize.py`, `setup.py`, `pyproject.toml`, `Cargo.toml`, and
// `gradlew`. Reading the diff before a commit or a push is the control that
// does hold. Whether the list should grow to cover these is the Project
// Manager's decision and is open; the desktop README holds the question
// ("Write deny list").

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
 * The names of the folders that a `nested` rule names as a parent, derived
 * from `WRITE_DENY_RULES.nested` and never written out again here, in lower
 * case: today `.github` and `.vscode`. A folder that a move would put at one
 * of these names would hold the children that the rules deny, so `move_path`
 * refuses such a destination for a folder outright (`write-tools.ts`), which
 * also covers an entry that appears in the moved folder after its tree was
 * read.
 */
export const WRITE_DENY_NESTED_PARENTS: readonly string[] = Object.freeze([
  ...new Set(WRITE_DENY_RULES.nested.map((rule) => rule.parent)),
]);

/**
 * Whether this one segment is the parent of a `nested` rule, compared in
 * lower case as every rule of this module is.
 */
export function isNestedDenyParent(segment: string): boolean {
  const name = segment.toLowerCase();
  return WRITE_DENY_NESTED_PARENTS.some((parent) => parent === name);
}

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
