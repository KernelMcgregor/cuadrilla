import { defineConfig } from "@playwright/test";

// `pnpm shots`: the screenshot check of docs/design/README.md, apart from the end-to-end tests
// so that `pnpm test:e2e` never runs it.
export default defineConfig({
  testDir: "shots",
  timeout: 10 * 60_000,
  workers: 1,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
});
