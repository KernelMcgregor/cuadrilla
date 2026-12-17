import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

// Defaults: src/main, src/preload and src/renderer, built to out/. Main and preload are CommonJS,
// which a sandboxed preload needs. The main process's dependencies stay external, except
// the workspace's own packages: they export TypeScript source, so they are bundled.
export default defineConfig({
  main: { build: { externalizeDeps: { exclude: ["@openfleet/browser-tools", "@openfleet/forge"] } } },
  preload: {},
  renderer: { plugins: [react()] },
});
