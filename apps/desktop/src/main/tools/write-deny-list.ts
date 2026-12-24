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
// The list is a default until the Project Manager decides (#450). It errs
// on the side of refusing, as the secret list does: every rule holds at any
// depth, so a nested package's `.husky` or `.github/workflows` is denied
// too, although only the repository's own top-level folder makes GitHub run
// a workflow. A denied folder is denied with everything under it, so a call
// can neither write into it nor create, delete, or move it.
//
// What the list does not do (independent security review of 2026-12-09, and
// the Project Manager's decision of 2026-12-14, which grew the list): it
// holds the paths that the Project Manager enumerated, which are
// declarations that another program reads and the files that this
// repository's own checks and its CI run. It does not close every way from a
// write to code that runs, and it must never be described as making
// `repo.write` unable to stand in for `terminal.execute`. It cannot be
// complete: this repository's `.github/workflows/check.yml` runs `npm run
// check`, which runs every test file of every workspace, so a write to a
// `*.test.ts` file, which an agent must be able to write, runs chosen code
// in CI on the next pull request and on a developer's machine at the next
// check, and so does the source that a build or a development run loads.
// What the list does cover is named below. Still outside it, and an open
// question for the Project Manager (`apps/desktop/docs/tool-execution.md`,
// "Write deny list", "Decided on 2026-12-14, and what is still open"; #450):
// `.gitattributes`, `tsconfig*.json`, `conftest.py`, `sitecustomize.py`,
// `setup.py`, `pyproject.toml`, `Cargo.toml`, and `gradlew`. Reading the
// change before a commit or a push is the control that does hold.

/**
 * The rules of the deny list (Project Manager decisions of 2026-12-08 and of
 * 2026-12-14, which grew it; the list itself is a default until the Project
 * Manager decides, #450).
 *
 * - `folders`: a segment of this name, at any depth, with everything under
 *   it: the Git folder (`.git`, which the name rules of
 *   `repository-path.ts` already refuse for reading and for writing), the
 *   Git hooks of this repository (`.githooks`) and of husky (`.husky`),
 *   each of which Git runs on a commit, the development container
 *   (`.devcontainer`), whose `devcontainer.json` names commands that run
 *   when the container is built, the instructions and settings that this
 *   assistant reads (`.claude`), the scripts that this repository's own
 *   checks run (`scripts`), and another forge's CI folder (`.circleci`).
 * - `nested`: a segment of one of these names directly under a segment of
 *   the parent's name, with everything under it: `.github/workflows` and
 *   `.github/actions`, which GitHub runs, `.github/codeowners`, which names
 *   who must review a change, and `.vscode/tasks.json` and
 *   `.vscode/launch.json`, which the editor runs. The rest of `.vscode` and
 *   of `.github` stays writable.
 * - `names`: a segment of this name, at any depth: a `package.json`, whose
 *   `scripts` npm runs (refused whole; see the note below), `.npmrc`, which
 *   can name a registry and an install script's environment and which the
 *   secret list already refuses for reading and for writing,
 *   `.devcontainer.json`, the second place where a development container is
 *   defined, a `makefile`, whose recipes a `make` runs, a `dockerfile`,
 *   whose steps a build runs, and `.gitlab-ci.yml`, another forge's CI file.
 * - `prefixes`: a segment that begins with this text, at any depth, which is
 *   how a rule that the decision wrote as a glob is held (`eslint.config.*`
 *   and the rest of the decision of 2026-12-14): the lint, test, and build
 *   configuration that a check loads and runs as code (`eslint.config.`,
 *   `vitest.config.`, `vite.config.`, `.mocharc`), and the container
 *   composition that a run starts (`docker-compose`). A prefix is the glob
 *   with its `*` cut off, so `eslint.config.` denies `eslint.config.mjs` and
 *   `eslint.config.ts` but not a document named `eslint.configuration.md`,
 *   while `.mocharc` denies `.mocharc` itself and `.mocharc.json`, as
 *   `.mocharc*` says.
 *
 * What a rule's class says about position: every rule holds at any depth,
 * which refuses more than the decision's own text, since `scripts/**` and
 * `.circleci/**` name the repository's own top-level folders while a
 * `folders` rule also refuses `apps/desktop/scripts`. That is this module's
 * rule for every class (see the note at the top), and the cost is that the
 * write tools write no `scripts` folder anywhere in the repository. A rule
 * for the top level alone would be a new class whose answer depends on where
 * a path starts, and `move_path` asks this module about paths that it builds
 * from a destination and from a moved tree, so that class would have to say
 * what position means for each of them. Two paths of the decision are held
 * narrowly instead, exactly as it wrote them: `.github/codeowners` is a
 * `nested` rule, so a `CODEOWNERS` at the repository's top level or under
 * `docs/` stays writable, and `dockerfile` is a whole name, so
 * `Dockerfile.dev` stays writable. Both are cases of the list not being
 * complete, which the note at the top states.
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
 * shape of the JSON. The cost is that the write tools cannot add a
 * dependency or change a version; the person does that, or a terminal
 * command does under `terminal.execute`, or a later decision of the Project
 * Manager narrows the rule.
 */
export const WRITE_DENY_RULES = Object.freeze({
  folders: Object.freeze([
    ".git",
    ".githooks",
    ".husky",
    ".devcontainer",
    ".claude",
    ".circleci",
    "scripts",
  ] as const),
  nested: Object.freeze([
    Object.freeze({
      parent: ".github",
      names: Object.freeze(["workflows", "actions", "codeowners"] as const),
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
    "makefile",
    "dockerfile",
    ".gitlab-ci.yml",
  ] as const),
  prefixes: Object.freeze([
    "eslint.config.",
    "vitest.config.",
    "vite.config.",
    ".mocharc",
    "docker-compose",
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
    if (WRITE_DENY_RULES.prefixes.some((prefix) => name.startsWith(prefix))) {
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
