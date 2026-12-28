# Workspace and Tooling

This document describes the npm workspaces monorepo, the shared root tooling, and the package boundary rules.

## Requirements

- Node.js `^24.16.0` (Node.js 24, version 24.16.0 or newer). `.nvmrc` records the major version for version managers. Node.js 24.15.0 is not enough on Windows: its libuv can end the process at a TCP connection to `127.0.0.1` ([desktop tests](../../apps/desktop/docs/development-and-testing.md#nodejs-version-on-windows)).
- npm `^11.12.1` (npm 11, version 11.12.1 or newer). Node.js 24.16.0 and newer ship a matching npm.
- Git.

The root `.npmrc` sets two options:

- `engine-strict=true`: `npm install` and `npm ci` fail when Node.js or npm does not match the `engines` field in `package.json`. `npm run` does not check `engines`.
- `save-exact=true`: new dependencies are saved with exact versions.

The `packageManager` field in `package.json` records the npm version used to create the lockfile. npm itself ignores this field. It only takes effect for developers who enabled Corepack for npm (`corepack enable npm`).

## Setup

From the repository root:

```sh
npm ci
npm run check
```

`npm ci` installs exactly the versions recorded in `package-lock.json`. Use `npm install` only when changing dependencies, and commit the updated `package-lock.json` together with that change.

## Root scripts

| Script                 | Runs                                                        | Purpose                                                                       |
| ---------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `npm run format`       | `prettier --write .`                                        | Format every file that Prettier supports.                                     |
| `npm run format:check` | `prettier --check .`                                        | Fail if any file is not formatted.                                            |
| `npm run text:check`   | `node scripts/check-text.mjs`                               | Fail if a text file contains invisible, bidirectional, or control characters. |
| `npm run lint`         | `eslint .`                                                  | Lint JavaScript and TypeScript files.                                         |
| `npm run lint:fix`     | `eslint . --fix`                                            | Lint and apply automatic fixes.                                               |
| `npm run typecheck`    | `tsc -p tsconfig.json`, then `typecheck` in every workspace | Type-check the root tooling files and every workspace.                        |
| `npm test`             | `node --test` in `scripts/`, then `test` in every workspace | Run the tests of the root scripts and of every workspace.                     |
| `npm run check`        | `format:check`, `text:check`, `lint`, `typecheck`, `test`   | Run all five in order; stop at the first failure.                             |

npm runs scripts with `cmd.exe` on Windows and `sh` on other systems. Keep root scripts portable: chain commands with `&&`, quote arguments with double quotes, and do not use single quotes, `VAR=value` prefixes, `rm`, or `cp`.

`npm run text:check` reads every file that Git tracks or would add, except the files that `.gitattributes` marks as binary, and reports format characters such as bidirectional controls and zero-width characters, control characters other than tab, line feed, and carriage return, the Unicode line and paragraph separators, and invalid UTF-8. These characters can make code look different from what runs, and Prettier, ESLint, and `tsc` do not report them. Write such a character as an escape (for example `\u202e`) in source code and tests. Only the files listed in `scripts/check-text.mjs` may start with a UTF-8 byte order mark. A new type of binary file needs a line in `.gitattributes`, or the check reads it as text. The script is linted, but not type-checked, because the root type check has no Node.js types.

`npm run lint` lints the whole repository, including every workspace. Files inside a workspace that has its own `eslint.config.mjs` are linted with that config. Do not add workspace lint delegation to the root scripts; it would lint workspaces twice.

`npm run typecheck` first checks the root tooling files (`tsconfig.json` includes the root-level `*.mjs` files) and then runs the `typecheck` script of every workspace; see [Root typecheck delegation](#root-typecheck-delegation). `npm test` runs the tests in `scripts/` and then the `test` script of every workspace; see [Root test delegation](#root-test-delegation).

## Continuous integration

`.github/workflows/check.yml` runs `npm ci` and `npm run check` on Linux, Windows, and macOS for every pull request and for every push to `develop` and `main`, and then builds the desktop application with `npm run build -w @mymandev/desktop`. On Linux only, it then runs the [joint tests](#joint-tests). It installs the latest Node.js release that matches `.nvmrc` and does not use a dependency cache. These checks never download the Electron binary and never launch Electron ([ADR 0016](../architecture/decisions/0016-desktop-toolchain.md)). A pull request is ready for review only when all three jobs pass.

`.github/workflows/database.yml` runs when a pull request, or a push to `develop` or `main`, changes `apps/api`, `packages/database`, `packages/protocol`, the lockfile, or the workflow itself. It applies the migrations to a PostgreSQL 18 service container on Linux, compares the schema with PGlite, and runs the database and API tests on that server; see [packages/database/README.md](../../packages/database/README.md).

`.github/workflows/release.yml` makes the unsigned [test packages](../../apps/desktop/docs/development-and-testing.md#test-packages) of the desktop application, each on its own system ([ADR 0017](../architecture/decisions/0017-desktop-packaging-signing-updates.md), #711). It runs only when a person with write access starts it, on the Actions page or with `gh workflow run release.yml --ref <branch>`, and never for a pull request. It reads no secret, signs with no identity, and publishes nothing. The packages stay with the run for 7 days, where everybody with a GitHub account can download them, because the repository is public. The run downloads Electron and does not start it. Signing and publishing are not in it yet (#712).

The other workflows also run for pull requests whose base is another task branch (stacked pull requests), and so does `.github/workflows/identity-guard.yml`. Changing the base branch of an open pull request does not start `check.yml` and `database.yml` again; push a commit, for example a merge of `origin/develop`, to get checks for the new base.

`identity-guard.yml` also runs when the title, the description, or the base branch of a pull request is edited. It checks the title and the description that the pull request has at that moment, also when an old job runs again.

A ruleset on `develop` requires the three `check` jobs and `identity-guard` to pass before a pull request is merged.

## Dependency updates

Dependabot opens pull requests against `develop` every Monday for the npm dependencies of the root and every workspace (one root lockfile) and for the GitHub Actions in `.github/workflows/`. `.github/dependabot.yml` holds the settings:

- Versions stay exact: an update replaces the pinned version.
- A release waits before it is proposed, by what it changes: a patch 3 days, a minor 7, a major 14. A patch waits least because it is often the fix for a bad minor; a minor waits long enough for a bad release to be found and pulled, which in practice happens within days; a major waits longest, because that is where behaviour changes. GitHub Actions wait 14 days whatever the release changes: an action runs in the workflow with its credentials, and actions move slowly enough that waiting costs almost nothing. Security updates do not wait at all, because the cooldown applies to version updates only. Treat it as a cheap extra filter rather than the defence: the checks on three platforms, the version guards, and review are that. A release of a `0.x` package that breaks its callers counts as a minor and so waits the shorter time.
- Minor and patch updates of packages that belong together arrive in one pull request: the shared tooling, the `@types` packages, Fastify, Drizzle, and zod (the same exact version in every workspace, [ADR 0003](../architecture/decisions/0003-zod-runtime-validation.md)). Major updates of npm packages arrive one per pull request, except for two groups whose packages work only at matching versions, which also arrive together for a major update: `react` with `react-dom`, and the desktop build tools Vite, Vitest, `@vitejs/plugin-react`, and electron-vite ([ADR 0016](../architecture/decisions/0016-desktop-toolchain.md)). The updates of all GitHub Actions arrive together in one pull request, major updates included.
- `@types/node` gets no major updates; it follows the Node.js major version in `.nvmrc`.
- `typescript` stays below 6.1 while typescript-eslint supports only that range. Remove the rule from `dependabot.yml` when a typescript-eslint release supports newer versions.
- `@electric-sql/pglite` stays below 0.6. It embeds the PostgreSQL that the tests run against, and 0.6 moved that engine to PostgreSQL 19 while the database workflow runs PostgreSQL 18; a test engine of another major version than the server's is the drift that the version guard in `packages/database` refuses. Remove the rule from `dependabot.yml` when both engines move together (#409).
- `@mymandev/*` packages are ignored. Workspaces are private and never come from the registry, and this keeps a public package with the same name from being proposed.

Review a Dependabot pull request like any other: the checks must pass, read the release notes, and for a major update check the ADR of the dependency. Electron, `@anthropic-ai/sdk`, and `openai` are adopted only at 14 days old whatever the release changes ([ADR 0016](../architecture/decisions/0016-desktop-toolchain.md), Dependency policy); the cooldown cannot hold them that long on its own, because it takes no per-package period, so leave such a pull request open until the release is old enough. A security release waits no time under either rule. For updates of drizzle-kit, Electron, or the desktop build tools, also check the install-script inventory ([ADR 0011](../architecture/decisions/0011-drizzle-sql-migrations.md), [ADR 0016](../architecture/decisions/0016-desktop-toolchain.md)). Never run `npm audit fix --force`.

`npm audit` reports findings in development tools only, moderate and, through electron-builder, high; `npm audit --omit=dev` reports none. They are accepted until a release of the package that brings them allows the fix:

- GHSA-67mh-4wv8-2f99, an old esbuild through the deprecated `@esbuild-kit/*` dependencies of drizzle-kit ([ADR 0011](../architecture/decisions/0011-drizzle-sql-migrations.md)).
- The findings in `tar` 7 (high), and in `minimatch` 9 and 10 and `semver` 7.7 (moderate), through electron-builder, which makes the [test packages](../../apps/desktop/docs/development-and-testing.md#test-packages) (#17, #710). They are about reading an archive or a pattern that an attacker wrote. electron-builder unpacks only its own tools with `tar`, and checks each against a fixed SHA-256 first. None of these packages is in the application.

Dependabot branches start with `dependabot/`, an exception to the branch prefixes in `CLAUDE.md`, and its commits are made by the Dependabot bot, which the Identity Guard allows. Pull requests for security updates also need two repository settings, "Dependabot alerts" and "Dependabot security updates".

## Editor setup

Editors that support EditorConfig follow the basic rules in `.editorconfig`.

For Visual Studio Code, `.vscode/extensions.json` recommends the ESLint, Prettier, and EditorConfig extensions. `.vscode/settings.json` formats files with Prettier on save, applies ESLint fixes on explicit saves, and points Visual Studio Code to the TypeScript version in `node_modules`. Run **TypeScript: Select TypeScript Version** and choose **Use Workspace Version** once.

Files listed in `.prettierignore` are not formatted, including on save.

## Line endings

All text files use LF line endings, in the repository and in working trees, on every operating system.

- `.gitattributes` sets `* text=auto eol=lf`. Git stores text files with LF and checks them out with LF, whatever `core.autocrlf` is set to. Files in `.githooks/` and `*.sh` files are always treated as text with LF. Common binary file types are marked `binary`.
- `.editorconfig` tells editors to use LF, a final newline, and two-space indentation. It does not set `charset`, so files that start with a UTF-8 byte order mark keep it.
- Prettier writes LF (`"endOfLine": "lf"` in `.prettierrc.json`).

A checkout created before `.gitattributes` existed may still have CRLF working files. Git reports no changes for them, because their stored content is already LF, and new clones get LF.

## Workspace layout

```text
apps/       applications
packages/   libraries shared by applications and other packages
docs/       project documentation
```

The root `package.json` declares the workspace globs `apps/*` and `packages/*`. A directory becomes a workspace when it contains a `package.json`. The first workspace is `packages/protocol` (`@mymandev/protocol`); each further workspace is created by the task that needs it.

[`apps/website`](../../apps/website/README.md) holds the pages of the website and is not a workspace. The pages are plain HTML and CSS, without a dependency or a build, so the folder has no `package.json` and no entry in the lockfile.

The repository has a single `package-lock.json`, at the root. Shared tooling configuration also lives at the root:

- `tsconfig.base.json`: compiler options shared by every workspace. It does not set `module`, `moduleResolution`, `target`, `lib`, `jsx`, `types`, or `include`; each workspace `tsconfig.json` sets those for its own runtime.
- `tsconfig.json`: type-checks the root tooling files.
- `eslint.config.mjs`: the ESLint and typescript-eslint recommended rules, without type-aware rules, followed by eslint-config-prettier.
- `.prettierrc.json` and `.prettierignore`: Prettier with its default options.
- `.editorconfig`, `.gitattributes`, `.gitignore`, `.npmrc`, and `.nvmrc`.

## Package boundaries

These rules apply to every workspace. They are enforced in review; lint does not enforce them yet.

- `apps/*` contains applications. `packages/*` contains libraries.
- Applications may depend on packages, and packages may depend on other packages. Packages never depend on applications.
- Applications never import from other applications. Code shared between applications lives in a package. The one exception is `apps/joint-tests`, which holds only tests and imports the API and the desktop; nothing imports from it. See [Joint tests](#joint-tests).
- Dependencies between workspaces must not form cycles.
- Import another workspace only by its package name, for example `@mymandev/<name>`. Do not use relative paths into another workspace's directory.
- Every workspace declares the dependencies it uses in its own `package.json`: runtime and build dependencies, type packages, and workspace-specific ESLint plugins. The shared tools (`typescript`, `eslint`, `@eslint/js`, `typescript-eslint`, `eslint-config-prettier`, and `prettier`) are declared only in the root `package.json` and are not declared again in workspaces.
- Every workspace is named `@mymandev/<directory-name>` and sets `"private": true` by default. Publishing a package is a separate decision.
- Shared contracts, such as the protocol, event schemas, permission and capability contracts, and shared TypeScript types, require explicit coordination as described in [OWNERSHIP.md](../process/OWNERSHIP.md).

## Internal packages

Internal workspace packages export their TypeScript source. There is no build step, no `dist` directory, and no TypeScript project references; see [ADR 0001](../architecture/decisions/0001-internal-packages-export-typescript-source.md). Node.js 24 runs `.ts` files through built-in type stripping. Node.js, `tsc`, `node --test`, and bundlers load a package from its source through the npm workspace link, so a clean checkout type-checks, tests, and runs directly after `npm ci`.

Every `packages/*` workspace follows these rules:

- `package.json` sets `"type": "module"`, `"private": true`, and `"exports": { ".": "./src/index.ts" }`. Further subpaths are added only as deliberate public API when a consumer needs them. A package without side effects also sets `"sideEffects": false`.
- The version stays `0.0.0`, and every dependent records exactly `"0.0.0"`. If the two differ, npm looks the package up on the public npm registry instead of linking the workspace.
- Relative imports include the `.ts` extension, for example `./envelope.ts`. An import of `./envelope.js` fails at runtime with `ERR_MODULE_NOT_FOUND`.
- Type-only imports use `import type`. `verbatimModuleSyntax` enforces this.
- Only erasable TypeScript syntax: no `enum`, no runtime `namespace`, no parameter properties, and no decorators. `erasableSyntaxOnly` enforces this.
- No `paths` in `tsconfig.json`. Workspaces import each other only by package name.
- A workspace package never becomes a real directory under `node_modules`: it is not published, not packed, not copied with dereferenced links, and not run with `--preserve-symlinks`. Node.js does not strip types under `node_modules` and fails with `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`. A deployment keeps the workspace layout or bundles the application.

Every Node-side workspace uses these compiler options in its `tsconfig.json`:

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "target": "es2025",
    "lib": ["es2025"],
    "module": "nodenext",
    "moduleResolution": "nodenext",
    "types": ["node"],
    "verbatimModuleSyntax": true,
    "erasableSyntaxOnly": true,
    "allowImportingTsExtensions": true,
    "noEmit": true
  },
  "include": ["src"]
}
```

A package that the desktop renderer imports, such as `packages/protocol`, must not depend on Node.js. It adds a `tsconfig.src.json` that extends its `tsconfig.json`, sets `"types": []` and `lib` to the agreed renderer language level (proposed: `["es2024"]`), and excludes the tests. Its `typecheck` script runs both configurations, `"tsc -p tsconfig.json && tsc -p tsconfig.src.json"`, so a Node.js global such as `process`, or a language feature newer than the renderer level, fails in the package's own check.

Consumers of an internal package:

- A Node.js application runs its source directly, for example `node src/server.ts`.
- A bundled consumer, such as the desktop renderer, sets `moduleResolution` to `bundler` together with `allowImportingTsExtensions` and `noEmit`. Its `target` and `lib` stay at or above the level in the package's `tsconfig.src.json`. Electron main and preload code that imports a workspace package is bundled too. Package source is never compiled with an emitting `tsc` build.

A bundled consumer's `tsconfig.json` can start from this example; `jsx` and `types` are the consumer's choice:

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "target": "es2024",
    "lib": ["es2024", "dom"],
    "module": "esnext",
    "moduleResolution": "bundler",
    "types": ["vite/client"],
    "noEmit": true,
    "allowImportingTsExtensions": true,
    "verbatimModuleSyntax": true
  },
  "include": ["src"]
}
```

## Tests

Node-side workspaces use the built-in Node.js test runner, `node:test`; see [ADR 0002](../architecture/decisions/0002-node-test-runner.md).

- Tests sit next to the code as `src/**/*.test.ts`.
- The workspace script is `"test": "node --test --test-timeout=120000 \"src/**/*.test.ts\""`. Node.js runs the TypeScript tests directly, and the quoted glob also works through `cmd.exe`. The timeout of 120 seconds per test makes a test that hangs, for example on a promise that never settles, fail instead of blocking `npm run check`; the runner has no timeout by default.
- Tests use dependency injection instead of module mocks.
- `node --test` exits with 0 when its pattern matches no file. When you add or remove tests, check the `tests` count in the summary.
- A workspace `test` script runs once and exits. A bundled workspace, such as `apps/desktop`, may use Vitest in its own `devDependencies`, matched to its Vite version. With Vitest, use `"test": "vitest run"`: plain `vitest` starts watch mode in an interactive terminal and would block `npm run check`.
- The pages of the website are checked by `scripts/website.test.mjs`, because `apps/website` is not a workspace and has no `test` script.
- Vitest is never added to the root `package.json`, and nobody runs `node --test` at the root without a path: it would also run the Vitest files. The root `test` script names `scripts/*.test.mjs`.
- Coverage (`--experimental-test-coverage`) is optional and not a gate.

### Joint tests

`apps/joint-tests` (`@mymandev/joint-tests`) runs the real API and the real main-process services of the desktop in one process, over loopback connections and an embedded database. It finds what the tests of each side with their fakes cannot: a request, an event, or a refusal that the two sides understand differently. Electron, GitHub, the browser, and the AI providers are played by the test. It holds a small set of named scenarios; a case that one side can show alone belongs in the tests of that side.

Run them from the repository root with `npm run test:joint -w @mymandev/joint-tests`, or one file with `node --test apps/joint-tests/src/chat.test.ts`. A joint test waits for conditions, never for a fixed time, and moves the shared clock forward instead of waiting for an expiry.

The workspace has no `test` script, so `npm test` and `npm run check` do not run the joint tests on any system; its files are formatted, linted, and type-checked like all others. CI runs the joint tests on Linux only, as a step of the `check` job.

## Adding a workspace

1. Create `apps/<name>/` or `packages/<name>/` with a `package.json` that sets `"name": "@mymandev/<name>"` and `"private": true`. A package also follows [Internal packages](#internal-packages).
2. Install dependencies from the repository root. Run a plain `npm install` once after creating the new `package.json`, then `npm install <package>@<version> -w @mymandev/<name>`. Without the plain `npm install`, the first `-w` install links the workspace but does not save the dependency; check the workspace `package.json` after every install. Do not create a nested `package-lock.json` or a workspace `.npmrc`; npm ignores workspace `.npmrc` files.
3. Add a `tsconfig.json` that extends `../../tsconfig.base.json` and sets the options for the workspace runtime, following [TypeScript](#typescript).
4. Add a `typecheck` script that type-checks the workspace without emitting files. If the workspace has tests, add a `test` script that runs them once; see [Tests](#tests).
5. If the workspace needs its own lint rules, add an `eslint.config.mjs` that imports the root config, as shown in [ESLint](#eslint). Otherwise the root config applies.
6. Make sure Git, Prettier, and ESLint ignore the workspace build output. The root `.gitignore` ignores `node_modules/`, `dist/`, `out/`, and `coverage/` at any depth, and the root ESLint config ignores `**/dist/`, `**/out/`, and `**/coverage/`. Any other output directory is added in two places: the root `.gitignore`, because root Prettier reads only the root `.gitignore` and `.prettierignore`, not nested ignore files; and the ESLint ignores, with `globalIgnores([...])` in the workspace `eslint.config.mjs` or in the root config with a `**/` prefix, because ESLint does not read `.gitignore`.
7. If this is the first workspace, apply the [root typecheck delegation](#root-typecheck-delegation).
8. Run `npm run check` from the repository root.

### Root typecheck delegation

The delegation is applied. The pull request that added the first workspace, `packages/protocol`, changed the root `typecheck` script to:

```json
{
  "scripts": {
    "typecheck": "tsc -p tsconfig.json && npm run typecheck --workspaces --if-present"
  }
}
```

It could not exist earlier, because `npm run <script> --workspaces` fails with `No workspaces found!` when there are no workspaces. `--if-present` skips workspaces that have no `typecheck` script. npm runs workspace scripts in directory order (`apps/*` before `packages/*`), not in dependency order. No build order is needed, because internal packages export their source; see [Internal packages](#internal-packages).

### Root test delegation

The root `test` script runs the tests of the root scripts (`scripts/*.test.mjs`) and then the `test` script of every workspace, and `npm run check` runs the tests last:

```json
{
  "scripts": {
    "test": "node --test --test-timeout=120000 \"scripts/*.test.mjs\" && npm run test --workspaces --if-present",
    "check": "npm run format:check && npm run text:check && npm run lint && npm run typecheck && npm test"
  }
}
```

`--if-present` skips workspaces that have no `test` script. Every workspace `test` script runs once and exits; see [Tests](#tests).

### TypeScript

Each workspace `tsconfig.json` extends `../../tsconfig.base.json` and sets its own `module`, `moduleResolution`, `target`, `lib`, `jsx`, and `types`.

- `strict`, `noImplicitAny`, and `noUncheckedIndexedAccess` are binding. No workspace sets a strict-family option to `false`, including through another base configuration. An array `extends` is allowed; list other base configurations before `../../tsconfig.base.json`, because later entries override earlier ones. Check the effective options with `npx tsc -p <tsconfig> --showConfig`.
- Do not use options that TypeScript 6 deprecates, and do not set `ignoreDeprecations`. In particular, do not set `baseUrl`; write `paths` entries relative to the `tsconfig.json` file, for example `"@app/*": ["./src/*"]`.
- `types` defaults to `[]`. List global type packages explicitly, for example `["node"]` for Node.js code, and declare the type package in the workspace.
- Side-effect imports are checked. Imports of non-code assets, such as `import "./styles.css"`, need type declarations, usually the client types of the bundler.
- Set `target` explicitly.

### ESLint

ESLint uses the `eslint.config.mjs` closest to each linted file and does not merge it with configs in parent directories. A workspace config therefore imports and extends the root config:

```js
// @ts-check
import { defineConfig } from "eslint/config";
import eslintConfigPrettier from "eslint-config-prettier/flat";
import rootConfig from "../../eslint.config.mjs";

export default defineConfig(
  rootConfig,
  {
    files: ["**/*.{ts,tsx}"],
    // Workspace-specific plugin configs and rules go here.
    rules: {},
  },
  eslintConfigPrettier,
);
```

- Pass `rootConfig` as a top-level argument, not inside `extends`.
- Keep `eslintConfigPrettier` last, so plugin configs cannot re-enable rules that conflict with Prettier.
- `files` and ignore patterns in this file are relative to the workspace directory. Add workspace-only ignores with `globalIgnores([...])` from `eslint/config`.

## Desktop workspace contract

The desktop application shell (issue #3) builds on this baseline; the toolchain is recorded in [ADR 0016](../architecture/decisions/0016-desktop-toolchain.md), and [apps/desktop/README.md](../../apps/desktop/README.md) describes how to run it. This section is a shared boundary: it changes only by agreement, as described in [OWNERSHIP.md](../process/OWNERSHIP.md).

- Directory `apps/desktop`, package name `@mymandev/desktop`, `"private": true`, `"type": "module"`.
- Dependencies are installed from the repository root with `-w @mymandev/desktop` and recorded in the root `package-lock.json`.
- Electron, React, electron-vite, Vite, the React plugin, Vitest, and their type packages are declared in `apps/desktop/package.json`. Shared tooling versions stay in the root `package.json`.
- Every package that the bundles contain, including workspace packages, is a `devDependency`. electron-vite loads packages listed in `dependencies` from `node_modules` at runtime instead of bundling them into the main process and the preload script.
- Scripts: `dev` (`install-electron`, then `electron-vite dev`), `build` (`electron-vite build`), `package:windows`, `package:macos`, and `package:linux` (`electron-vite build`, then the [test packages](../../apps/desktop/docs/development-and-testing.md#test-packages) of that system; the last two stop on another system), `typecheck`, and `test` (`vitest run`).
- The root `typecheck` and `test` delegation already exists; do not change the root scripts.
- The [TypeScript](#typescript) and [ESLint](#eslint) rules above apply. `apps/desktop/tsconfig.json` covers the main process, the preload script, the shared code, and the configuration files with the Node-side options. `apps/desktop/src/renderer/tsconfig.json` covers the renderer and its tests: `target` and `lib` at ES2024 with `dom`, `moduleResolution` `bundler`, `jsx` `react-jsx`, and `types: ["vite/client"]`. The desktop has no own `eslint.config.mjs`; the root config applies.
- No Prettier configuration in `apps/desktop`. The build output goes to `apps/desktop/out/`, and the test packages to `apps/desktop/dist/`; the root `.gitignore` and the root ESLint ignores already cover both. A further output directory is added to both, as described in [Adding a workspace](#adding-a-workspace).
- Electron 42 and later have no install script; the Electron binary is downloaded on first use. A clean `npm ci` downloads nothing, and the type check, the tests, and the build need no binary.

## Planned workspaces

This list records the expected direction and is not binding. `packages/protocol`, `apps/api`, `packages/database`, `packages/permissions`, `apps/desktop`, and `apps/joint-tests` exist so far. Each other one is created by the task that needs it, as decided by the project manager; see [ROADMAP.md](../process/ROADMAP.md).

- `apps/desktop`
- `apps/api`
- `packages/protocol`
- `packages/database`
- `packages/permissions`
- `packages/agent-core`
- `packages/provider-adapters`
- `packages/repo-tools`
- `packages/ui`
