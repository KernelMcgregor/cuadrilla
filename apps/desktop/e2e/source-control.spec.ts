// Source control in the built app, on a real repository: a changed file opens in Monaco's diff
// editor, whose worker runs under the page's own policy, then it is staged and committed, and found
// again in the commit graph. Changes are stashed and applied, and a branch is created, switched away
// from and deleted.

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

test("stashes the changes, applies them and drops the stash", async () => {
  const dir = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const path = repo(dir);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: path, encoding: "utf8" }).trim();
  git("config", "user.name", "Dev");
  git("config", "user.email", "dev@example.com");
  writeFileSync(join(path, "notes.txt"), "a note\n");

  const app = await launch(join(dir, "home"), await freePort());
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });
    await openFolder(app, page, path);
    await page
      .getByRole("navigation", { name: "Views" })
      .getByRole("button", { name: "Source control" })
      .click();

    const changes = page.getByRole("region", { name: "Changes", exact: true });
    const stashes = page.getByRole("region", { name: "Stashes" });
    await expect(changes).toContainText("notes.txt");
    await expect(stashes).toBeHidden();
    await changes.hover();
    await changes.getByRole("button", { name: "Stash all changes" }).click();
    await expect(changes).toContainText("No uncommitted changes");
    expect(git("status", "--porcelain")).toBe("");

    const row = stashes.getByRole("listitem");
    await row.hover();
    await row.getByRole("button", { name: /^Apply/ }).click();
    await expect(changes).toContainText("notes.txt");
    await row.hover();
    await row.getByRole("button", { name: /^Drop/ }).click();
    await page
      .getByRole("dialog", { name: "Drop this stash?" })
      .getByRole("button", { name: "Drop", exact: true })
      .click();
    await expect(stashes).toBeHidden();
    expect(git("stash", "list")).toBe("");
    expect(git("status", "--porcelain")).toBe("?? notes.txt");
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("creates a branch, switches back and deletes it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const path = repo(dir);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: path, encoding: "utf8" }).trim();
  const base = git("branch", "--show-current");

  const app = await launch(join(dir, "home"), await freePort());
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });
    await openFolder(app, page, path);
    await page
      .getByRole("navigation", { name: "Views" })
      .getByRole("button", { name: "Source control" })
      .click();

    const current = page.getByTestId("source-branch");
    const menu = page.getByRole("dialog", { name: "Branches" });
    await current.click();
    await menu.getByRole("textbox", { name: "Filter branches" }).fill("fix/login");
    await menu.getByRole("button", { name: "New branch…" }).click();
    await page
      .getByRole("dialog", { name: "New branch" })
      .getByRole("button", { name: "Create" })
      .click();
    await expect(current).toHaveText("fix/login");
    expect(git("branch", "--show-current")).toBe("fix/login");

    await current.click();
    await menu.getByRole("button", { name: base, exact: true }).click();
    await expect(current).toHaveText(base);

    await current.click();
    const row = menu.getByRole("listitem").filter({ hasText: "fix/login" });
    await row.hover();
    await row.getByRole("button", { name: "Delete fix/login" }).click();
    const ask = page.getByRole("dialog", { name: "Delete fix/login?" });
    await expect(ask).toContainText("Its commits are on another branch too.");
    await ask.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(ask).toBeHidden();
    expect(git("branch", "--list", "fix/login")).toBe("");
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
