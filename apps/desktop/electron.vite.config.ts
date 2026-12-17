import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

// Defaults: src/main, src/preload and src/renderer, built to out/. Main and preload are CommonJS,
// which a sandboxed preload needs. The main process's dependencies stay external, except
// @openfleet/forge: it exports TypeScript source, so it is bundled.
export default defineConfig({
  main: { build: { externalizeDeps: { exclude: ["@openfleet/forge"] } } },
  preload: {},
  renderer: { plugins: [react()] },
});
