// A full plan review, against the test suite's fake Claude CLI (services/agentd/tests/fakecli):
// a lead started from New task plans first (the default workflow's plan gate), its plan waits
// in the Inbox, and the Plan review tab sends it back with an inline comment. The lead plans
// again (the comment holds the fake's PLAN word), the earlier version is one click away, and
// Approve starts the lead on the plan.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { expect, test } from "@playwright/test";

import { fakeClaude, freePort, launch, repo } from "./helpers";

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

    const base = `http://127.0.0.1:${port}`;
    const added = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify({ path, name: "my-app", provider: "claude" }),
    });
    expect(added.status, await added.clone().text()).toBe(200);

    const tasks = page.getByRole("region", { name: "Tasks" });
    await expect(tasks.getByRole("region", { name: "my-app" })).toBeVisible({ timeout: 15_000 });
    await tasks.getByRole("button", { name: "New task" }).click();
    const dialog = page.getByRole("dialog", { name: "New task" });
    await dialog.getByLabel("Task").fill("PLAN fix the login redirect");
    await dialog.getByRole("button", { name: "Start task" }).click();
    await expect(dialog).toBeHidden();

    // The plan waits in the Inbox, saying who asks and what happens meanwhile.
    const inbox = page.getByRole("region", { name: "Inbox" });
    const asked = inbox.getByRole("listitem").filter({ hasText: "Plan review" });
    await expect(asked).toBeVisible({ timeout: 60_000 });
    await expect(asked).toContainText("stays in plan mode");
    await asked.getByRole("button", { name: "Review plan" }).click();

    const review = page.getByRole("tabpanel", { name: "Plan review" });
    await expect(review.getByRole("heading", { level: 2 })).toHaveText("Plan: fix the login");
    const line = review.getByRole("listitem").filter({ hasText: "Sessions stay as they are." });
    await line.hover();
    await line.getByRole("button", { name: /^Comment on line/ }).click();
    await review
      .getByRole("textbox", { name: /Sessions stay as they are/ })
      .fill("PLAN again, and name what changes for the cookies.");
    await review.getByRole("button", { name: "Done" }).click();
    await review.getByRole("button", { name: "Keep planning" }).click();
    await expect(review.getByText("Sent: Keep planning.")).toBeVisible();

    // The comment reached the lead, which planned again: a newer plan replaces this review.
    await review.getByRole("button", { name: "Open the newer plan" }).click({ timeout: 60_000 });
    await expect(review.getByRole("button", { name: "Plan 2 (under review)" })).toBeVisible({
      timeout: 15_000,
    });
    await review.getByRole("button", { name: "Plan 1" }).click();
    await expect(review.getByText("An earlier version, read only.")).toBeVisible();
    await review.getByRole("button", { name: "Plan 2 (under review)" }).click();
    await review.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(review.getByText("Sent: Approve.")).toBeVisible();
    await expect(inbox.getByText("Nothing is waiting on you.")).toBeVisible({ timeout: 30_000 });

    // Approved: the lead's next turn starts from the plan.
    const lead = tasks.getByRole("listitem", { name: "lead" });
    await lead.getByRole("button", { name: "lead", exact: true }).click();
    const session = page.getByRole("tabpanel", { name: "Session" });
    await expect(session.locator(".turn.you").last()).toContainText("Your plan was approved", {
      timeout: 60_000,
    });
    // The comment went to the lead quoting its line.
    const sentBack = session.locator(".turn.you", { hasText: "name what changes for the cookies" });
    await expect(sentBack).toContainText("> Sessions stay as they are.");
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
