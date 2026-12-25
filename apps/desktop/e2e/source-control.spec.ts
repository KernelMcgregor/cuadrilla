// Source control in the built app, on a real repository: a changed file opens in Monaco's diff
// editor, whose worker runs under the page's own policy, then it is staged and
// committed, and found again in the commit graph.

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { freePort, launch, openFolder, repo } from "./helpers";

test("shows a file's diff, stages it and commits it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const path = repo(dir);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: path, encoding: "utf8" }).trim();
  git("config", "user.name", "Dev");
  git("config", "user.email", "dev@example.com");
  git("config", "commit.gpgsign", "false");
  const lines = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`);
  writeFileSync(join(path, "notes.txt"), `${lines.join("\n")}\n`);
  git("add", "notes.txt");
  git("commit", "-q", "-m", "notes");
  lines.splice(39, 1, "line forty", "and a half");
  writeFileSync(join(path, "notes.txt"), `${lines.join("\n")}\n`);

  const app = await launch(join(dir, "home"), await freePort());
  try {
    const page = await app.firstWindow();
    const refused: string[] = [];
    page.on("console", (message) => {
      if (message.text().includes("Content Security Policy")) refused.push(message.text());
    });
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });
    await openFolder(app, page, path);
    await page
      .getByRole("navigation", { name: "Views" })
      .getByRole("button", { name: "Source control" })
      .click();

    const changes = page.getByRole("region", { name: "Changes", exact: true });
    await changes.getByRole("button", { name: "notes.txt", exact: true }).click();
    const diff = page.getByRole("region", { name: "Diff of notes.txt" });
    await expect(diff.locator(".counts")).toHaveText("+2 −1", { timeout: 15_000 });
    // It opens at the change, with both sides there.
    await expect(diff.locator(".editor.modified")).toContainText("and a half");
    await expect(diff.locator(".editor.original")).toContainText("line 40");
    await expect(diff.locator(".editor.modified")).not.toContainText("line 38");
    await diff.getByRole("button", { name: "Inline" }).click();
    await expect(diff.locator(".monaco-diff-editor")).not.toHaveClass(/side-by-side/);

    await diff.getByRole("button", { name: "Stage" }).click();
    await expect(diff.getByRole("button", { name: "Unstage" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Staged" })).toContainText("notes.txt");

    const message = page.getByRole("textbox", { name: "Commit message" });
    await message.fill("Forty, and a half");
    await message.press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter");
    await expect(page.getByText("No uncommitted changes")).toBeVisible({ timeout: 15_000 });
    // With nothing left to compare, the graph is back.
    await expect(diff).toBeHidden();
    expect(git("log", "-1", "--format=%s")).toBe("Forty, and a half");
    expect(git("status", "--porcelain")).toBe("");

    // The commit in the graph, with the file it changed.
    const row = page.getByRole("list", { name: "Commits" }).getByRole("listitem").first();
    await row.getByRole("button", { name: "Forty, and a half" }).click();
    await row.getByRole("button", { name: "notes.txt", exact: true }).click();
    await expect(diff.locator(".counts")).toHaveText("+2 −1", { timeout: 15_000 });
    await expect(diff.getByRole("button", { name: "Unstage" })).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(row.getByRole("button", { name: "notes.txt", exact: true })).toBeFocused();
    expect(refused).toEqual([]);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
