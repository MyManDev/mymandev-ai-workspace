import { expect, test } from "vitest";
import { parseRepositoryPath } from "./repository-path.ts";
import {
  isDeniedWritePath,
  isNestedDenyParent,
  WRITE_DENY_NESTED_PARENTS,
  WRITE_DENY_RULES,
} from "./write-deny-list.ts";

/** The segments of a path, as the lexical rules give them. */
function segmentsOf(text: string): readonly string[] {
  const parsed = parseRepositoryPath(text);
  if (!parsed.ok) {
    // A path that the lexical rules refuse is never written either; the deny
    // list is asked about its segments all the same.
    return text.split("/");
  }
  return parsed.path.segments;
}

function denied(text: string): boolean {
  return isDeniedWritePath(segmentsOf(text));
}

test("every path of the Project Manager's deny list is denied, with everything under it", () => {
  const paths = [
    // `.git/**`, which the name rules refuse for reading too.
    ".git",
    ".git/config",
    ".git/hooks/pre-commit",
    // The hooks that Git runs; this repository sets `core.hooksPath` to
    // `.githooks`.
    ".githooks",
    ".githooks/pre-commit",
    ".husky",
    ".husky/pre-commit",
    ".husky/_/husky.sh",
    // The editor's tasks and launch configurations.
    ".vscode/tasks.json",
    ".vscode/launch.json",
    // The development container, in both of its places.
    ".devcontainer",
    ".devcontainer/devcontainer.json",
    ".devcontainer.json",
    // What GitHub runs.
    ".github/workflows",
    ".github/workflows/ci.yml",
    ".github/actions",
    ".github/actions/setup/action.yml",
    // The files that can run code when dependencies are installed.
    "package.json",
    ".npmrc",
    // The paths that the Project Manager added on 2026-12-14, because this
    // repository's own checks and its CI run them.
    ".claude",
    ".claude/settings.json",
    ".claude/agents/reviewer.md",
    ".github/CODEOWNERS",
    "scripts",
    "scripts/check-text.mjs",
    "scripts/nested/build.mjs",
    ".circleci",
    ".circleci/config.yml",
    "Makefile",
    "Dockerfile",
    ".gitlab-ci.yml",
    // The glob rules, each held as the text that a segment begins with.
    "eslint.config.mjs",
    "eslint.config.ts",
    "vitest.config.ts",
    "vite.config.js",
    ".mocharc",
    ".mocharc.json",
    "docker-compose.yml",
    "docker-compose.override.yaml",
  ];
  for (const path of paths) {
    expect(denied(path), path).toBe(true);
  }
});

test("a denied name is denied at any depth and in any case", () => {
  const paths = [
    "apps/desktop/package.json",
    "packages/protocol/.npmrc",
    "apps/desktop/.husky/pre-commit",
    "tools/.githooks/commit-msg",
    "apps/web/.github/workflows/deploy.yml",
    "apps/web/.vscode/tasks.json",
    "apps/web/.devcontainer/devcontainer.json",
    // Windows and macOS name files without regard to case by default, so
    // every rule compares one lower-cased segment.
    ".GITHOOKS/pre-commit",
    ".Husky/pre-commit",
    ".VSCode/Tasks.JSON",
    ".GitHub/Workflows/ci.yml",
    "PACKAGE.JSON",
    "apps/Desktop/Package.Json",
    // The paths of 2026-12-14, at depth and in another case.
    "apps/desktop/.claude/settings.json",
    "packages/protocol/scripts/build.mjs",
    "apps/api/Makefile",
    "apps/api/Dockerfile",
    "tools/.circleci/config.yml",
    "apps/web/.gitlab-ci.yml",
    "apps/desktop/eslint.config.mjs",
    "packages/database/vitest.config.ts",
    "apps/web/vite.config.ts",
    "apps/api/.mocharc.json",
    "apps/api/docker-compose.yml",
    "apps/web/.github/CODEOWNERS",
    ".CLAUDE/settings.json",
    "Scripts/Check-Text.mjs",
    "MAKEFILE",
    "DOCKERFILE",
    ".CircleCI/config.yml",
    ".GitLab-CI.yml",
    "ESLint.Config.MJS",
    "Vitest.Config.TS",
    "Vite.Config.TS",
    ".MochaRC.json",
    "Docker-Compose.YML",
    ".GitHub/Codeowners",
  ];
  for (const path of paths) {
    expect(denied(path), path).toBe(true);
  }
});

test("the paths beside the deny list stay writable", () => {
  const paths = [
    ".gitignore",
    ".gitattributes",
    ".github/dependabot.yml",
    ".github/ISSUE_TEMPLATE/task.yml",
    ".github/pull_request_template.md",
    ".vscode/settings.json",
    ".vscode/extensions.json",
    "package-lock.json",
    "apps/desktop/src/main/index.ts",
    "docs/architecture/decisions/0015.md",
    "README.md",
    // A longer name is another name: the rules compare a whole segment.
    ".huskyrc",
    "package.json.md",
    "my.npmrc.example",
    "workflows/ci.yml",
    "actions/run.ts",
    "tasks.json",
    "launch.json",
    "devcontainer.json",
    // An ordinary file whose name only begins or ends like a denied one: the
    // whole-name rules compare a whole segment, and a prefix that ends with
    // a dot stops at that dot.
    "eslint.configuration.md",
    "vite.configuration-notes.md",
    "vitest.config-notes.md",
    "docs/my-makefile.md",
    "docs/dockerfile.md",
    "Dockerfile.dev",
    "src/scripts.ts",
    "src/script/run.ts",
    "docs/claude.md",
    ".claude.md",
    "docs/gitlab-ci.yml",
    "src/compose/docker.ts",
    "CODEOWNERS",
    "docs/CODEOWNERS",
    // The build configuration that the decision of 2026-12-14 left out, and
    // that `apps/desktop/docs/tool-execution.md` ("Write deny list") states
    // as still open.
    "tsconfig.json",
    "apps/desktop/tsconfig.json",
  ];
  for (const path of paths) {
    expect(denied(path), path).toBe(false);
  }
});

test("the repository's own folder is not denied by the list, which decides on segments only", () => {
  // The write tools refuse the folder itself on their own: no write names it.
  expect(isDeniedWritePath([])).toBe(false);
});

test("the parents of the nested rules are derived from the rules themselves", () => {
  // A folder that a move would put at one of these names would hold the
  // children that the rules deny, so `move_path` refuses such a destination
  // for a folder (`write-tools.ts`). The names are never written out twice.
  expect(WRITE_DENY_NESTED_PARENTS).toEqual([
    ...new Set(WRITE_DENY_RULES.nested.map((rule) => rule.parent)),
  ]);
  expect(WRITE_DENY_NESTED_PARENTS).toEqual([".github", ".vscode"]);
  expect(Object.isFrozen(WRITE_DENY_NESTED_PARENTS)).toBe(true);
  for (const name of [".github", ".vscode", ".GitHub", ".VSCODE"]) {
    expect(isNestedDenyParent(name), name).toBe(true);
  }
  for (const name of ["", "github", ".githubs", ".git", "workflows", "src"]) {
    expect(isNestedDenyParent(name), name).toBe(false);
  }
});

test("the rules are frozen data", () => {
  expect(Object.isFrozen(WRITE_DENY_RULES)).toBe(true);
  expect(Object.isFrozen(WRITE_DENY_RULES.folders)).toBe(true);
  expect(Object.isFrozen(WRITE_DENY_RULES.names)).toBe(true);
  expect(Object.isFrozen(WRITE_DENY_RULES.prefixes)).toBe(true);
  expect(Object.isFrozen(WRITE_DENY_RULES.nested)).toBe(true);
  for (const rule of WRITE_DENY_RULES.nested) {
    expect(Object.isFrozen(rule)).toBe(true);
    expect(Object.isFrozen(rule.names)).toBe(true);
  }
  // Every rule is a lower-cased name, so that one comparison decides.
  const names = [
    ...WRITE_DENY_RULES.folders,
    ...WRITE_DENY_RULES.names,
    ...WRITE_DENY_RULES.prefixes,
    ...WRITE_DENY_RULES.nested.flatMap((rule) => [rule.parent, ...rule.names]),
  ];
  for (const name of names) {
    expect(name, name).toBe(name.toLowerCase());
  }
  // A prefix is a glob with its `*` cut off, never a whole name that the
  // `names` rules already hold, and never empty, which would deny every
  // path.
  for (const prefix of WRITE_DENY_RULES.prefixes) {
    expect(prefix, prefix).not.toBe("");
    expect(prefix, prefix).not.toContain("*");
    expect(prefix, prefix).not.toContain("/");
  }
});
