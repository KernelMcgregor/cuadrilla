import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

// Defaults: src/main, src/preload and src/renderer, built to out/. Main and preload are CommonJS,
// which a sandboxed preload needs.
export default defineConfig({
  main: {},
  preload: {},
  renderer: { plugins: [react()] },
});
