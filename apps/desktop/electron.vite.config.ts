import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

// Defaults: src/main, src/preload and src/renderer, built to out/. Main and preload are CommonJS,
// which a sandboxed preload needs. The workspace's own packages are TypeScript source: bundled
// into main, not left for Node to load.
export default defineConfig({
  main: { build: { externalizeDeps: { exclude: ["@openfleet/browser-tools"] } } },
  preload: {},
  renderer: { plugins: [react()] },
});
