import { defineConfig } from "@playwright/test";

// End-to-end tests of the built app (`pnpm test:e2e` builds it first).
export default defineConfig({
  testDir: "e2e",
  timeout: 120_000,
  workers: 1,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
});
