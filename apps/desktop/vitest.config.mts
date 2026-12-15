import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Unit and component tests; the Playwright tests in e2e/ run with `pnpm test:e2e`. A component
// test picks jsdom with a `@vitest-environment jsdom` comment. react-git-log imports its own
// CSS, which only Vite can load, so it is inlined rather than loaded by Node.
export default defineConfig({
  plugins: [react()],
  test: {
    include: ["tests/**/*.test.{ts,tsx}"],
    server: { deps: { inline: ["@tomplum/react-git-log"] } },
  },
});
