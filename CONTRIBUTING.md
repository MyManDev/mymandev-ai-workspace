# Contributing

MyManDev AI Workspace uses small, issue-driven changes and explicit ownership.

Read first:

- CLAUDE.md
- docs/process/OWNERSHIP.md
- docs/process/WORKFLOW.md
- docs/process/ROADMAP.md

## Branches

develop is the integration branch.
main is the release branch.

Do not implement features directly on develop or main.

Use task branches created from fresh origin/develop.

Allowed branch prefixes:

- feature/
- fix/
- docs/
- chore/
- test/

## Contributing without write access

The repository is public, and everybody can propose a change.

One thing is not ready yet: contributions need a contributor license agreement, and its text and the way to sign it are still being prepared (#438). Until then, a pull request from outside the team can be reviewed but not merged. Bug reports, questions, and ideas are welcome now.

1. **Agree on the work first.** Look for an open issue, or open one with the Task form. Write in the issue that you would like to do it. The Project Manager answers there and assigns it to you. A pull request without an agreed issue can be closed, even a good one.
2. **Fork the repository** on GitHub and clone your fork. Add this repository as `upstream`:

   ```sh
   git remote add upstream https://github.com/MyManDev/mymandev-ai-workspace.git
   ```

   In your clone, `origin` is your fork. Where this document or [WORKFLOW.md](docs/process/WORKFLOW.md) says `origin/develop`, use `upstream/develop`.

3. **Create a task branch** from the current `develop`, with one of the prefixes above:

   ```sh
   git fetch upstream
   git switch -c fix/short-description upstream/develop
   ```

4. **Enable the Git hooks** (see "Git hooks" below), then install and check, as [docs/development/WORKSPACE.md](docs/development/WORKSPACE.md) describes:

   ```sh
   npm ci
   npm run check
   ```

5. **Push the branch to your fork** and open a pull request to `develop` of this repository. Fill in the template.

   ```sh
   git push -u origin fix/short-description
   ```

6. **Wait for the checks.** Until a contribution of yours has been merged, GitHub starts them only after a maintainer has allowed it. They include a build of the desktop application, which `npm run check` does not make.
7. **Keep the branch in place.** Do not rebase or force-push a branch that you have pushed. Take in new changes with `git fetch upstream` and `git merge upstream/develop`.

The Project Manager decides about priorities, assignments, architecture, merges, and releases, for team members and for everybody else. Every rule in this document holds for all contributors, including the one on AI attribution.

Found a security problem? Do not describe it in an issue. [SECURITY.md](SECURITY.md) says how to report it privately. How we treat each other is in [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Pull requests

One topic per pull request.

Keep changes small enough to review without reconstructing unrelated work.

A pull request should explain:

- What this does
- Why
- What this does not do
- Checks
- Related issue

## Commits

Use Conventional Commits.

Examples:

- feat(protocol): define agent run events
- fix(runtime): reject unauthorized repository writes
- docs(workflow): document task handoff
- chore(database): establish migration baseline

Never add AI attribution or AI co-author trailers.

## Git hooks

The hooks in `.githooks/` reject AI Git identities and AI attribution in commit messages.
Enable them once per clone:

```sh
git config core.hooksPath .githooks
```

The Identity Guard workflow runs the same checks on pull requests and on pushes to develop and main.
It also checks the title and the description of a pull request, again after every edit.

The hook and the workflow take their rules for attribution from `scripts/check-attribution.sh`.

## Ownership

Ownership means default implementation responsibility and review authority.
It does not mean exclusive access.

The Project Manager may reassign tasks when needed.

## Verification

Every pull request must state what was actually checked.

A focused test may be used during implementation, but it must not be presented as full verification.
