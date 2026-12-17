# packages/source-tags

A Vite plugin that tags each JSX host element with the file, line and column that made it, so
an element you select in the desktop app's preview maps to its source
([apps/desktop/README.md](../../apps/desktop/README.md#selecting-an-element)):

```tsx
<button className="save">Save</button>
// is served as
<button data-source="src/App.tsx:12:7" className="save">Save</button>
```

```ts
// vite.config.ts of the app
import { sourceTags } from "@openfleet/source-tags";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({ plugins: [sourceTags(), react()] });
```

- **Dev server only** (`apply: "serve"`): a production build is left as it is.
- **Host elements only:** `<div>`, `<button>`, `<my-widget>`; not components (`<Card>`,
  `<ui.Button>`), fragments or namespaced names, which render no element of their own. An
  element that already has a `data-source` keeps it.
- **Paths** are relative to the repo's top: the nearest folder above Vite's root with a `.git`
  (a file, in a worktree), else Vite's root. `sourceTags({ root })` sets another. The line and
  column count from 1, as an editor does.
- It runs before the JSX transform (`enforce: "pre"`) on the app's `.jsx` and `.tsx` files, not
  on `node_modules`, and parses them with Vite's own parser. A file that doesn't parse is
  passed over, for the JSX transform to report. Its source maps stay right (`magic-string`).

The package is private to this workspace for now: an app outside it can't install it yet.

```sh
pnpm --filter @openfleet/source-tags lint   # tsc
pnpm --filter @openfleet/source-tags test   # Vitest
```

`apps/desktop/e2e/select-element.spec.ts` serves a React app (`apps/desktop/e2e/fixtures/react-app`)
with it, selects its button in the preview, and checks that the element maps to its file.
