# Release

How the packages of the desktop application are made, and what the Project Manager sets up before the first signed release. The decisions behind it are in [ADR 0017](../architecture/decisions/0017-desktop-packaging-signing-updates.md).

There is no release yet. Today the [release workflow](../../.github/workflows/release.yml) makes unsigned packages for tests only.

## Make test packages

A person with write access starts the workflow, on the Actions page under "Release" with "Run workflow", or with:

```sh
gh workflow run release.yml --ref develop
```

The page of the run then lists the packages of each system under "Artifacts", for 7 days. Everybody with a GitHub account can download them. The log shows the SHA-256 of each package, under "Show the packages and their SHA-256". What to know before you use one is in [Test packages](../../apps/desktop/docs/development-and-testing.md#test-packages).

## The version and the tag

The tag of a release is `v` and the version in `apps/desktop/package.json`, for example `v1.2.0`. The installed application looks for the latest release on GitHub and says when its version is higher than its own ([The notice of a new version](../../apps/desktop/docs/shell.md)). It takes a tag of exactly this form, and says nothing about a release with another tag, a draft, or a pre-release.

## Steps of the Project Manager

Signing and publishing do not exist yet (#712). These steps need an account, an identity check, a payment, or a setting of the repository, so only the Project Manager does them.

### 1. Accounts

1. Decide who enrolls at Apple. Apple converts the membership to a company only for a founder or co-founder of it.
2. Confirm that `mymandev.com` is under the project's control. The application ID names it and must not change after the first release.
3. Enroll in the Apple Developer Program as an individual.
4. Ask SSL.com whether its signing from GitHub covers individual certificates, and whether it accepts the person's country. Buy the certificate and its cloud key only when the date of the first public Windows release is fixed.

### 2. The environment `release`

Create the environment before a workflow names it. GitHub creates a missing environment by itself, without any protection.

1. Open the repository's Settings, then Environments, then "New environment". Name it `release`.
2. Select "Required reviewers" and enter two people. GitHub asks for the approval of one of them.
3. Select "Prevent self-review", so that the person who starts a run cannot approve it. With two people in the list, each can start a run that the other one approves.
4. Clear "Allow administrators to bypass configured protection rules". It is selected by default.
5. Under "Deployment branches", choose "Selected branches and tags" and add the branch that releases are built from. #712 names it.
6. Save the protection rules.

A job that names the environment waits for the approval. It cannot read a secret before that.

### 3. Secrets

Wait for the change that adds the signing job (#712): it lists the names of the secrets. Enter each one in the environment `release`, under "Environment secrets" with "Add environment secret".

- Never enter one as a repository secret. A job without the approval could read it there.
- Never put one into a file, an issue, a pull request, or a chat.

### 4. Immutable releases

In the repository's Settings, in the section "Releases", select "Enable release immutability". It applies only to releases that are published afterwards, so turn it on before the first one.
