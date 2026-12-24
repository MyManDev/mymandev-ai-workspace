# Website

The landing page and the download page of the website (#123): plain HTML and one stylesheet, without a dependency, a build, or a script. The website is not published. Its planned address is https://mymandev.com, and where it will be hosted is an open decision (#16).

| File            | Contents                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------ |
| `index.html`    | The landing page: what the application does, how it works, and what stays on a person's device.  |
| `download.html` | The download page: a file for each system, and what a person needs. There is no release yet.     |
| `styles.css`    | The stylesheet of both pages, with a dark and a light theme that follow the system.              |
| `icon.svg`      | The icon of the browser's tab: the first letter on the accent color, until there is a real logo. |

## Look at it

Open `index.html` in a browser. Nothing has to be installed or started.

## Rules

- **Texts.** The pages say only what the application does today. Change them when it changes, and never write a number, a date, or a promise that nobody can check.
- **Design.** The look is the one of the desktop application, as [its visual design](../desktop/docs/visual-design.md) describes it (#122). The color tokens in `styles.css` have the names and the values of the tokens in [the desktop's stylesheet](../desktop/src/renderer/styles.css); a test compares them. The font is the system's own.
- **Nothing from outside.** The pages load only the files of this folder. Their Content Security Policy refuses everything else, and scripts and inline styles too. It stands in a `<meta>` tag. A server that publishes the pages should send it as a header as well, with `frame-ancestors 'none'`, which a `<meta>` tag cannot hold.
- **Accessibility.** The pages work from a width of 320 px, by keyboard, at a zoom of 200%, with a text size of 200%, with forced colors, and with reduced motion. Text has a contrast of at least 4.5:1 in both themes.

This folder has no `package.json`, so it is not an npm workspace and has no entry in the lockfile. [`scripts/website.test.mjs`](../../scripts/website.test.mjs) checks the pages, and `npm test` runs it from the root of the repository.

## What a release must fill in

A value that is not known yet stands in brackets in a dashed frame (the class `placeholder`):

- On both pages, in the footer: `[YEAR]`, `[PRIVACY POLICY]`, and `[TERMS OF USE]`. The last two become links.
- On the download page, for the release: `[VERSION]`, `[DATE]`, and `[RELEASE NOTES]`, which becomes a link.
- On the download page, for each system:
  - Windows: `[WINDOWS VERSIONS]`, `[WINDOWS FILE]`, `[WINDOWS SIZE]`, and `[WINDOWS CHECKSUM]`.
  - macOS: `[MACOS VERSIONS]`, `[MACOS FILE]`, `[MACOS SIZE]`, and `[MACOS CHECKSUM]`.
  - Linux: `[LINUX VERSIONS]`, `[LINUX FILE]`, `[LINUX SIZE]`, and `[LINUX CHECKSUM]`.

A release also changes these parts:

- The three download buttons have no target. Give each one its `href`, and take away `role`, `aria-disabled`, the class `button-off`, and "No release yet".
- The sentences that say that there is no release yet: in the description, above and under the headline, and in the download part of the landing page, and in the description, the notice, and the last part of the download page.
