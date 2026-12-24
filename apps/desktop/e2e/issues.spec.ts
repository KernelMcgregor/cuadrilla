// The Issues view, on a folder with one of cuadrilla's own issues (`.agents/issues/`): the issue
// lists as a local one, Start a chat opens New chat with it attached and the Debug workflow for a
// bug, and Send starts a chat that the issue then lists. The lead runs on the test suite's fake
// Claude CLI, whose log shows what its first turn was sent.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { expect, test } from "@playwright/test";

import { fakeClaude, freePort, launch, openFolder, repo } from "./helpers";

const ISSUE = `---
title: Fix the login
status: Ready
labels: [bug]
created: 2026-12-01T09:00:00.000Z
updated: 2026-12-01T09:00:00.000Z
---
Signing in fails after a password reset.
`;

test("starts a chat from an issue, and lists the chat on it", async () => {
  // A cold service start (up to a minute) and one turn of the fake CLI.
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const home = join(dir, "home");
  const bin = fakeClaude(dir);
  const path = repo(dir);
  mkdirSync(join(path, ".agents", "issues"), { recursive: true });
  writeFileSync(join(path, ".agents", "issues", "T-1-fix-the-login.md"), ISSUE);
  const log = join(dir, "fake-claude.jsonl");
  const port = await freePort();
  const app = await launch(home, port, {
    PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    FAKE_CLAUDE_LOG: log,
  });
  const prompts = (): string => {
    try {
      return readFileSync(log, "utf8");
    } catch {
      return "";
    }
  };
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });
    await openFolder(app, page, path);
    await page.getByRole("button", { name: "Issues", exact: true }).click();
    const view = page.getByRole("main", { name: "Issues" });

    // The local issue, marked as one.
    const row = view.getByRole("button", { name: /T-1.*Fix the login/ });
    await expect(row).toContainText("Local", { timeout: 30_000 });
    await row.click();
    const detail = view.getByRole("region", { name: "T-1 Fix the login" });
    await expect(detail).toContainText("Signing in fails after a password reset.");
    await expect(detail.getByRole("button", { name: "Open chat" })).toHaveCount(0);
    await detail.getByRole("button", { name: "Start a chat for this issue" }).click();

    // New chat, with the issue attached and Debug for a bug.
    const main = page.getByRole("main", { name: "New chat" });
    const composer = main.getByRole("form", { name: "New chat" });
    await expect(composer.getByRole("list", { name: "Attachments" })).toContainText(
      "T-1 Fix the login",
    );
    await expect(composer.getByRole("button", { name: "Workflow: debug" })).toBeVisible({
      timeout: 15_000,
    });
    await composer.getByRole("button", { name: "Send" }).click();
    await expect(main).toBeHidden({ timeout: 15_000 });

    // The lead was sent the issue as untrusted data.
    await expect.poll(prompts, { timeout: 60_000 }).toContain("untrusted-data");
    expect(prompts()).toContain("This chat starts from issue T-1.");

    // Back in Issues, the issue has its chat.
    await page.getByRole("button", { name: "Issues", exact: true }).click();
    await view.getByRole("button", { name: /^With a chat/ }).click();
    await expect(row).toContainText("chat: ");
    await row.click();
    await detail.getByRole("button", { name: "Open chat" }).click();
    await expect(page.getByRole("tabpanel", { name: "Chat" })).toBeVisible();

    // The view opens in the layout used last, also in a new window.
    await page.getByRole("button", { name: "Issues", exact: true }).click();
    const board = view.getByRole("button", { name: "Board", exact: true });
    await board.click();
    await expect(view.getByRole("region", { name: "Ready", exact: true })).toBeVisible();
    await page.waitForTimeout(500); // the layout is saved 300 ms after a change
    await page.reload();
    await expect(board).toHaveAttribute("aria-pressed", "true", { timeout: 30_000 });
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
