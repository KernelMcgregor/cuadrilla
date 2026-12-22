// A task with a worktree of its own (as Assign to agent starts one), run by the real service
// against the test suite's fake Claude CLI (services/agentd/tests/fakecli), watched in the agent
// tree and counted in the Usage view.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { expect, test } from "@playwright/test";

import { agentTree, fakeClaude, freePort, launch, openFolder, repo, startTask } from "./helpers";

test("creates a task against the fake CLI and watches it run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const home = join(dir, "home");
  const log = join(dir, "fake-claude.jsonl");
  const bin = fakeClaude(dir);
  const path = repo(dir);
  const port = await freePort();
  const app = await launch(home, port, {
    PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    FAKE_CLAUDE_LOG: log,
  });
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });

    await openFolder(app, page, path);

    const tasks = await agentTree(page);
    await expect(tasks.getByRole("region", { name: "my-app" })).toBeVisible({ timeout: 15_000 });
    await startTask(page, "SLEEP 3 TOKENS 100000 build the login form");

    const lead = tasks.getByRole("listitem", { name: "lead" });
    const status = lead.getByTestId("status");
    await expect(status).toHaveAttribute("data-status", "running", { timeout: 30_000 });
    await expect(status).toHaveAttribute("data-status", "done", { timeout: 60_000 });

    // Its chat is in review, where it is renamed, marked done, archived and restored.
    const chats = page.getByRole("region", { name: "Chats", exact: true });
    const inReview = chats.getByRole("list", { name: "In review" });
    await expect(inReview.getByRole("listitem")).toContainText("build the login form");
    await expect(inReview.getByRole("listitem")).toContainText("Agent finished", {
      timeout: 15_000,
    });
    const choose = async (item: string) => {
      await chats
        .getByRole("list", { name: /^(In review|Done|Archive)$/ })
        .getByRole("button", { name: /^Actions for/ })
        .click();
      await page.getByRole("menuitem", { name: item }).click();
    };
    await choose("Rename…");
    const rename = page.getByRole("dialog", { name: "Rename chat" });
    await rename.getByLabel("Title").fill("The login form");
    await rename.getByRole("button", { name: "Rename" }).click();
    await expect(inReview.getByText("The login form")).toBeVisible();
    await choose("Mark done");
    await expect(chats.getByRole("list", { name: "Done" })).toContainText("The login form");
    // The fake CLI leaves a file in the worktree, so archiving asks first.
    await choose("Archive");
    await page
      .getByRole("dialog", { name: "Archive chat?" })
      .getByRole("button", { name: "Archive anyway" })
      .click();
    await chats.getByRole("button", { name: "Archive 1" }).click();
    await expect(chats.getByRole("list", { name: "Archive" })).toContainText("The login form");
    await choose("Restore");
    await expect(chats.getByRole("list", { name: "Done" })).toContainText("The login form");

    // The fake CLI ran the task's turn.
    const prompts = readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => (JSON.parse(line) as { prompt?: string }).prompt ?? "");
    expect(prompts.some((prompt) => prompt.includes("build the login form"))).toBe(true);

    // Its usage (TOKENS 100000: $1.00) reaches the Usage view, under the task's chat.
    const usage = page.getByRole("main", { name: "Usage" });
    await page.getByRole("button", { name: "Usage" }).click();
    await usage.getByRole("list", { name: "Show" }).getByRole("button", { name: "By chat" }).click();
    const byChat = usage.getByRole("table", { name: "Spend by chat" });
    await expect(byChat.getByRole("row", { name: /^The login form/ })).toContainText("$1.00", {
      timeout: 30_000,
    });
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
