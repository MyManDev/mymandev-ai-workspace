# ADR 0017: Desktop packaging, code signing, and updates

- Status: Accepted (2026-12-28)
- Date: 2026-12-28
- Decided by: Project Manager

## Context

People who download the desktop application need an installer for Windows, macOS, or Linux, and later a new version. macOS blocks a downloaded application that is not signed and notarized, and Windows warns about one. An update installs code on a person's computer, so the way to it must be protected (#17).

MyManDev is not a company yet. The Project Manager decided to begin with a person's accounts and to hand over to the company once it exists. The unsigned [Windows test package](../../../apps/desktop/docs/development-and-testing.md#test-packages) (update of 2026-12-24 in [ADR 0016](0016-desktop-toolchain.md)) is the first part, and it is not a release.

## Options considered

The [decision paper on #17](https://github.com/MyManDev/mymandev-ai-workspace/issues/17#issuecomment-7999259129) of 2026-12-23 compares them with their prices and sources.

- Tool: electron-builder with electron-updater (chosen), or Electron Forge. Forge makes no AppImage, and its Windows installer (Squirrel) can install into the folder of the device key and remove it on an uninstall.
- macOS signing: a person's membership that is converted to the company later (chosen), or a new membership for the company. A new one has another Team ID, so an installed application would refuse the update, and everybody would have to download it again.
- Windows signing: a certificate in a person's name whose key lies in the certificate authority's cloud (chosen); Certum's open source certificate, which is cheaper, but no official way to sign automatically was found; Azure Artifact Signing, which accepts individuals only in the United States and Canada; the SignPath Foundation; the Microsoft Store; or no signature.
- Linux updates: only a notice of a new version (chosen), or an automatic installation, which nothing but a checksum beside the file would protect.

## Decision

1. **Tool.** electron-builder 26 makes the packages, and electron-updater installs the updates.
2. **Packages.** DMG and ZIP for macOS, an NSIS installer for Windows, and AppImage and deb for Linux. The application ID is `com.mymandev.desktop`. Each system builds its own packages on GitHub's machines.
3. **macOS.** The application is signed with a Developer ID certificate and notarized. The Apple membership is one person's at first and is later converted to the company; a second membership is never opened. Because Apple converts a membership only for a founder or co-founder, the person who enrolls must be one later.
4. **Windows.** The application is signed with an individual certificate of SSL.com and its cloud key. It is bought shortly before the first public Windows release, not earlier.
5. **Updates.** They come from GitHub Releases. The application installs them itself on macOS and on signed Windows. On Linux it only says that there is a new version, with a link. It never installs an older version: a bad release is repaired with a higher version number.
6. **Release workflow.** Only a protected workflow signs and publishes. The signing secrets lie in a GitHub environment named `release`, never in the repository. A second person approves each run before it can read a secret. The workflow never runs for a pull request, `pull_request_target` included, and it pins every action to a full commit. Published releases are immutable.
7. **Data.** An installation or an uninstall never touches `%LOCALAPPDATA%\MyManDev`, where the device key lies ([ADR 0014](0014-accounts-devices-and-invitations.md)).
8. **Notices.** Every package holds the license notices of what it bundles, of Electron, and of Chromium, and links the source code of its version, as the AGPL requires.

## Consequences

- The signatures show the person's legal name to everybody until the handover.
- The estimate of 2026-12-23 is about 408 USD a year without tax: 99 for Apple, and 309 for the Windows certificate with its cloud key. GitHub's machines cost nothing for a public repository.
- No certificate removes the Windows warning on the first day. The trust in a signer grows with the downloads.
- Without the accounts, everything except the signatures can be built and tested: the packages for macOS and Linux, the notices, the notice of a new version, and the workflow without its secrets. Such packages are for tests only.
- An unsigned Windows package must not update itself: electron-updater checks no signature there.
- The handover is a plan of its own. A last release that is signed with the person's certificate accepts the names of both signers, and later releases carry the company's signature. No release date should depend on Apple's conversion, which can take weeks.
- The [paper](https://github.com/MyManDev/mymandev-ai-workspace/issues/17#issuecomment-7999259129) lists what is not confirmed, among it whether SSL.com's signing from GitHub covers individual certificates. This is asked before anything is bought.

## Dependency policy

- electron-builder: as in [ADR 0016](0016-desktop-toolchain.md).
- electron-updater 6: exact pin, in `@mymandev/desktop` only, added with the first update task. It runs in the application, so a new version of it is reviewed like the application's own code.

## Evidence

- [`apps/desktop/config/windows-package.ts`](../../../apps/desktop/config/windows-package.ts) and its test: the Windows test package, with the application ID, the installation for one person, `deleteAppDataOnUninstall: false`, and the switches in the packaged program.
- [`macos-package.ts`](../../../apps/desktop/config/macos-package.ts) and [`linux-package.ts`](../../../apps/desktop/config/linux-package.ts) beside it, and their tests: the configuration of the unsigned test packages for macOS and Linux (#710). They were built for the first time on 2026-12-28, by the release workflow. Nobody has started them yet.
- [`license-notices.ts`](../../../apps/desktop/config/license-notices.ts) and its test: the license notices of every package (decision 8, #710). The test packages of all three systems have been made with them.
- [`release.yml`](../../../.github/workflows/release.yml): the part of the release workflow that makes the unsigned packages on the machines of GitHub (decisions 2 and 6, #711). The part that signs and publishes comes with #712.
- [`new-version/`](../../../apps/desktop/src/main/new-version/service.ts) and its tests: the notice of a new version with a link (decision 5, #713), added on 2026-12-29. It shows on every system until the application installs updates itself.
- The rest is not built yet.

## Needs Project Manager decision

The Project Manager accepted the paper's recommendations on 2026-12-28 and starts every step that costs money. These points stay open, and none blocks the work without accounts:

- Who enrolls at Apple and whose name the certificates carry.
- That the domain `mymandev.com`, which the application ID names, is under the project's control. The ID must not change after the first release, because the systems recognize an installed application by it.
- In which country the company will be. It decides whether Azure Artifact Signing, which is cheaper, is possible after the handover.
- When the first public release is.
