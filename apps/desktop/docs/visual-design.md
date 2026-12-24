# Visual design

The look of the desktop application (#122): the colors, the type, the spacing, the base components, and the rules that a screen follows. All of it lives in [`src/renderer/styles.css`](../src/renderer/styles.css), because the Content Security Policy allows no inline styles.

## Direction

The Project Manager chose the direction "dark and minimal" on 2026-11-02 and accepted the main screen in its dark and its light theme:

- a near-black, slightly blue-grey ground, and a light theme with the same structure;
- one accent color, for the main action, the agent's mark, and the focus;
- thin dividers instead of boxes: a box is only for one thing that waits for the person's answer, such as a form or a confirmation;
- a status is a small colored dot beside a text that says it.

## Themes and colors

The theme follows the system (`prefers-color-scheme`). A `data-theme` attribute of `light` or `dark` on the root element overrides it, so that a later setting can switch it by hand. Every color is a token on `:root`, and no rule writes a color itself; [`config/renderer-stylesheet.test.ts`](../config/renderer-stylesheet.test.ts) checks this, that the two dark blocks are equal, and that each theme sets every token.

| Tokens                                                                | Use                                                                                                   |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `--color-background`, `--color-sidebar`, `--color-panel`              | The grounds of the screen, the sidebar, and a project's side panel.                                   |
| `--color-raised`                                                      | A field, a box, and a dialog.                                                                         |
| `--color-hover`, `--color-selected`                                   | A control under the pointer, and the selected item.                                                   |
| `--color-divider`, `--color-border`, `--color-border-field`           | The line between parts, the border of a button or a box, and the border of a field.                   |
| `--color-text`, `--color-text-secondary`, `--color-text-muted`        | The text, an item that is not selected, and a note, a time, or a heading of a list.                   |
| `--color-accent`, `--color-accent-hover`, `--color-on-accent`         | The main action, a link, and the text on the accent color.                                            |
| `--color-danger`, `--color-danger-hover`, `--color-on-danger`         | An action that takes something away.                                                                  |
| `--color-status-neutral`, `-ok`, `-running`, `-transition`, `-failed` | The dots: at rest, connected or online, a run that works, something that waits, and something failed. |
| `--color-avatar`, `--color-tint-1` to `--color-tint-5`                | The circle of a person's first letters, and the square before a project's name.                       |
| `--color-focus`, `--color-backdrop`, `--color-shadow`                 | The focus outline, the page behind a dialog, and the dialog's shadow.                                 |

## Type, spacing, and shape

- The font is the system's own (`system-ui`), and for a login, an ID, a path, a command, and code the system's monospace font, so that similar characters stay apart. No font file is bundled.
- The sizes are in `rem`, so they follow the browser's text size: 14px for text, 13px for controls and facts, 12px for times and hints, 11px in spaced capitals for the heading of a list, 15px for a dialog's title and the project's name, and 20px for a screen's title.
- The spacing has steps of 4px (`--space-1` to `--space-8`), and one of 2px (`--space-half`) for lines that belong together.
- A control has a radius of 6px, a box and a dialog 10px, and an agent's mark 8px, or 6px where the mark is small. A dot and a person's mark are round, and a project's square has 2px.

## Layout

- **The sidebar** holds the product's name, the screens of the workspace, the workspaces, the projects, the notices of ownership transfers, and at its foot the status of the connection and the local runtime. It stays in view and scrolls inside itself.
- **The screen** is in the middle. In a wide window it scrolls by itself, with its scrollbar at its own right edge, and the page does not scroll. So a scrollbar always stands beside what it moves, and every part that scrolls has the same thin one. On a screen of the workspace the middle column is as tall as the window, which the check that counts a claim as seen (#276) needs.
- **A project** has a bar with its name and its screens, and a side panel with its agents and repositories. The bar stays above the screen, and the side panel scrolls inside itself. The chat's form stands at the foot of the middle column.
- Below 64rem the side panel moves under the screen, and the page scrolls both with one scrollbar. Below 44rem, which is also a zoom of 200% in a common window, everything stands in one column.

## Base components

| Component     | Rule                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Button        | Every `button` is a secondary one: text on a thin border. The button that submits a form, and `button-primary`, has the accent color. `button-danger` marks an action that ends or removes something; in a dialog, its confirming button is filled with the danger color. `button-quiet` is for an action that repeats in every row, or that opens a form after a list in the side panel.                  |
| Field         | `input`, `select`, and `textarea` look the same everywhere, with a label above them.                                                                                                                                                                                                                                                                                                                       |
| List          | Rows between thin dividers, without boxes. A row that opens something is one button over its whole width.                                                                                                                                                                                                                                                                                                  |
| Part          | A heading in small capitals, and a divider above it.                                                                                                                                                                                                                                                                                                                                                       |
| Box           | One thing that waits for an answer: a run request, a permission's confirmation, an offer, an agent's question.                                                                                                                                                                                                                                                                                             |
| Dialog        | A native `dialog` with its actions at the end, the main one last. An Enter that is still held from opening it answers nothing, as in a question inside a screen ([`held-enter.ts`](../src/renderer/held-enter.ts)). It leaves a small margin on every side of a narrow or low window, and scrolls inside when it is taller.                                                                                |
| Status dot    | A dot and its text. The dot never stands alone.                                                                                                                                                                                                                                                                                                                                                            |
| Agent's text  | What an agent wrote stands behind a mark, on the screen's ground, under a label that says whose text it is, apart from the application's own facts.                                                                                                                                                                                                                                                        |
| Chat answer   | An agent's message ([`MarkdownText`](../src/renderer/MarkdownText.tsx)): its blocks stand closer together than two messages, in the text size, also a heading. A code block and a table are monospace, in the size of a control, and wrap. A code block has a quiet ground and a thin border with a small radius, unlike a button, and a quote stands behind a line. It holds no link and no status color. |
| Count         | A small number on the accent color after a navigation item: things that wait for this person on this device. The item's accessible name says it in words.                                                                                                                                                                                                                                                  |
| First letters | [`Avatar`](../src/renderer/Avatar.tsx): a circle for a person and a square in the accent color for an agent, beside the name and hidden from a screen reader. In the list of agents the mark is small, so that the states stand out.                                                                                                                                                                       |

## Accessibility

- Text has a contrast of at least 4.5:1 against its ground in both themes, and a field's border, a dot, a project's square, and the focus outline at least 3:1. The accepted drawing had a fainter border on fields; it is stronger here for this reason.
- A color is never the only sign: a status, a risk, and an expiry are always text too.
- Every control shows an outline when the keyboard gives it the focus. It scrolls clear of the parts that stay in view over the screen: the running commands, the chat's form, and, where the page scrolls, the bar. The upper edge of the middle column does not cut its outline off.
- The only movement is the change of a button's ground under the pointer, and it stays away for a person who asked for less movement (`prefers-reduced-motion`).
- With forced colors, for example a Windows contrast theme, the selected item is underlined, because its ground goes away. The project rows of the home screen show their borders then, with a small gap instead of the dividers. A code block in an agent's message keeps its border. The dots, the projects' squares, and the product's mark take the color of the text beside them. So every state has the same dot, and only its text says which one it is.

## Preview

The folder [`preview`](../preview/README.md) shows the screens in a browser with sample data, without Electron, an API, or an account. It is for looking at the design and is not part of the built application.
