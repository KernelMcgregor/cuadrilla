// A React app for the preview's end-to-end tests: e2e/select-element.spec.ts serves it with
// Vite's dev server, tagged by packages/source-tags.

import { createRoot } from "react-dom/client";

import { App } from "./App";

createRoot(document.getElementById("root")!).render(<App />);
