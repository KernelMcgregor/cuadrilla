// A full plan review, against the test suite's fake Claude CLI (services/agentd/tests/fakecli):
// a task's lead plans first (the default workflow's plan gate), its plan waits
// in the Inbox, and the Plan tab sends it back with an inline comment. The lead plans
// again (the comment holds the fake's PLAN word), the earlier version is one click away, and
// Approve starts the lead on the plan.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { expect, test } from "@playwright/test";

import { chatList, fakeClaude, freePort, launch, openChat, openFolder, repo, startTask } from "./helpers";

test("reviews a plan: an inline comment, keep planning, a second version, approve", async () => {
  // A cold service start (up to a minute) and three turns of the fake CLI.
  test.setTimeout(240_000);
  const dir = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const home = join(dir, "home");
  const bin = fakeClaude(dir);
  const path = repo(dir);
  const port = await freePort();
  const app = await launch(home, port, {
    PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    FAKE_CLAUDE_LOG: join(dir, "fake-claude.jsonl"),
  });
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });

    await openFolder(app, page, path);

    await chatList(page);
    await startTask(page, "PLAN fix the login redirect");

    // The plan waits in the Inbox.
    await page.getByRole("button", { name: "Inbox 1" }).click({ timeout: 60_000 });
    const inbox = page.getByRole("dialog", { name: "Inbox" });
    const asked = inbox.getByRole("listitem").filter({ hasText: "plan ready" });
    await expect(asked).toBeVisible({ timeout: 60_000 });
    await asked.getByRole("button", { name: "Open plan" }).click();

    const review = page.getByRole("tabpanel", { name: "Plan" });
    await expect(review.getByRole("heading", { level: 2 })).toHaveText("Plan: fix the login");
    const line = review.getByRole("listitem").filter({ hasText: "Sessions stay as they are." });
    await line.hover();
    await line.getByRole("button", { name: /^Comment on/ }).click();
    await review
      .getByRole("textbox", { name: /Sessions stay as they are/ })
      .fill("PLAN again, and name what changes for the cookies.");
    await review.getByRole("button", { name: "Add to my answer" }).click();
    await page.getByRole("button", { name: "Ask for changes" }).click();
    await expect(review.getByText("Closed", { exact: true })).toBeVisible();

    // The comment reached the lead, which planned again: a newer plan replaces this review.
    await review.getByRole("button", { name: "Open the newer plan" }).click({ timeout: 60_000 });
    const version = async (name: string) => {
      await review.getByRole("button", { name: "Plan actions" }).click({ timeout: 15_000 });
      await review.getByRole("menuitemcheckbox", { name }).click();
    };
    const approve = page.getByRole("button", { name: "Approve plan" });
    await expect(approve).toBeVisible({ timeout: 15_000 });
    await version("Plan 1");
    await expect(approve).toHaveCount(0);
    await version("Plan 2 (under review)");
    // The header's title, branch and actions give way to each other: the window never scrolls
    // sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    await approve.click();
    await expect(review.getByText("Closed", { exact: true })).toBeVisible();
    // No plan waits in the Inbox any more. Its count may not be 0: the chat waits there once
    // the lead's turn on the plan has ended (In review).
    await page.getByRole("button", { name: /^Inbox/ }).click();
    await expect(inbox.getByRole("listitem").filter({ hasText: "plan ready" })).toHaveCount(0, {
      timeout: 30_000,
    });
    await page.keyboard.press("Escape");
    await expect(inbox).toBeHidden();

    // Approved: the lead's next turn starts from the plan.
    await openChat(page);
    const chat = page.getByRole("tabpanel", { name: "Chat" });
    await expect(chat.locator(".line.you").last()).toContainText("Your plan was approved", {
      timeout: 60_000,
    });
    // The comment went to the lead quoting its line.
    const sentBack = chat.locator(".line.you", { hasText: "name what changes for the cookies" });
    await expect(sentBack).toContainText("> Sessions stay as they are.");
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
