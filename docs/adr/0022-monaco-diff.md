# ADR 0022: Monaco draws Source control's diff

**Status:** accepted, 2026-12-24; for [issue #586](https://github.com/KernelMcgregor/cuadrilla/issues/586)

## Context

Source control shows a changed file before and after, side by side or inline
(`docs/design/29-source-two-repos.png`). The app's own diff table (`design/DiffTable.tsx`) draws
the hunks of a patch, which suits a chat's changes and a pull request, where a line takes a
comment. Here you read a whole file: both sides scroll together, long files must stay fast, and
you search in them.

## Options

1. **The diff table**, given the whole file. It would need lines drawn only when in view, both
   sides scrolling together, and find.
2. **CodeMirror's merge view** (MIT). Smaller, but another editor's looks and keys than VS Code's,
   which the view follows.
3. **Monaco's diff editor** (MIT), VS Code's own, as the issue asks.

## Decision

Option 3, `monaco-editor` 0.58.0, pinned.

- **Only what a diff needs:** the editor, find, copy, and the worker that compares the texts. No
  language: the design draws the code in one colour.
- **Loaded with the first file you open**, not with the window: about 6.4 MB on disk, not
  minified, as the rest of the renderer is.
- **Read-only.** Editing files stays with your own editor and the agents.
- **The page's policy stays** `script-src 'self'`: the worker is a file of the app.
- Its colours come from the design tokens (`source/monaco.ts`), so both themes and the accent hold.
- A development dependency, since the build bundles it: the package itself doesn't ship.

The chat's Changes tab and the Pull request tab keep the diff table.
