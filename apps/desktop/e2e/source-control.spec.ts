// Source control in the built app, on a real repository: a changed file opens in Monaco's diff
// editor, whose worker runs under the page's own policy, then it is staged and committed, and found
// again in the history. One hunk of two is staged and committed alone. Changes are stashed and applied, and a branch is created, switched away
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
    await diff.getByRole("button", { name: "Split" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Inline" }).click();
    await expect(diff.locator(".monaco-diff-editor")).not.toHaveClass(/side-by-side/);

    await diff.getByRole("button", { name: "Stage", exact: true }).click();
    await expect(diff.getByRole("button", { name: "Unstage", exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Staged" })).toContainText("notes.txt");

    const message = page.getByRole("textbox", { name: "Commit message" });
    await message.fill("Forty, and a half");
    await message.press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter");
    await expect(page.getByText("No uncommitted changes")).toBeVisible({ timeout: 15_000 });
    // With nothing left to compare, the diff closes.
    await expect(diff).toBeHidden();
    expect(git("log", "-1", "--format=%s")).toBe("Forty, and a half");
    expect(git("status", "--porcelain")).toBe("");

    // The commit in the history, with the file it changed in the pane beside it.
    await page.getByRole("button", { name: "History", exact: true }).click();
    const row = page.getByRole("list", { name: "Commits" }).getByRole("listitem").first();
    await row.getByRole("button", { name: "Forty, and a half" }).click();
    const pane = page.getByRole("complementary", { name: "Commit" });
    const changed = pane.getByRole("button", { name: "notes.txt", exact: true });
    await expect(changed).toBeVisible();
    // At any width it fits: over the list where there is no room beside it.
    for (const [width, over] of [[1280, true], [1600, false], [2560, false]] as const) {
      await app.evaluate(({ BrowserWindow }, width) => {
        BrowserWindow.getAllWindows()[0].setContentSize(width, 800);
      }, width);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      const wide = await page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll(".source, .source-side, .graph, .commit-about")]
          .filter((each) => each.scrollWidth > each.clientWidth)
          .map((each) => each.className || each.tagName),
      );
      expect(wide, `at ${width}`).toEqual([]);
      const [list, beside] = [await page.locator(".graph").boundingBox(), await pane.boundingBox()];
      expect(list!.x + list!.width > beside!.x + 1, `over the list at ${width}`).toBe(over);
    }
    await changed.click();
    await expect(diff.locator(".counts")).toHaveText("+2 −1", { timeout: 15_000 });
    await expect(diff.getByRole("button", { name: /^Unstage/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(changed).toBeFocused();
    expect(refused).toEqual([]);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stages one hunk of a file and commits it without the other", async () => {
  const dir = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const path = repo(dir);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: path, encoding: "utf8" }).trim();
  git("config", "user.name", "Dev");
  git("config", "user.email", "dev@example.com");
  git("config", "commit.gpgsign", "false");
  const text = (fifth: string, last: string) =>
    Array.from({ length: 90 }, (_, i) =>
      i === 4 ? fifth : i === 79 ? last : `line ${i + 1}`,
    ).join("\n");
  writeFileSync(join(path, "notes.txt"), text("line 5", "line 80"));
  git("add", "notes.txt");
  git("commit", "-q", "-m", "notes");
  writeFileSync(join(path, "notes.txt"), text("five", "eighty"));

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
    const staged = page.getByRole("region", { name: "Staged" });
    await changes.getByRole("button", { name: "notes.txt", exact: true }).click();
    const diff = page.getByRole("region", { name: "Diff of notes.txt" });
    const first = diff.getByRole("button", { name: "Stage hunk 1" });
    const second = diff.getByRole("button", { name: "Stage hunk 2" });
    await expect(first).toBeInViewport({ timeout: 15_000 });
    await expect(second).not.toBeInViewport();
    // Tabbed to, the second scrolls into view; inline, both are there too.
    await second.focus();
    await expect(second).toBeInViewport();
    await expect(diff.locator(".editor.modified")).toContainText("eighty");
    await diff.getByRole("button", { name: "Split" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Inline" }).click();
    await second.focus();
    await second.click();
    await expect(staged).toContainText("notes.txt");
    await expect(second).toHaveCount(0);
    await expect(first).toHaveCount(1);
    expect(git("show", ":0:notes.txt")).toBe(text("line 5", "eighty"));

    // And out again, and in.
    await staged.getByRole("button", { name: "notes.txt", exact: true }).click();
    await diff.getByRole("button", { name: "Unstage hunk 1" }).click();
    await expect(staged).toBeHidden();
    expect(git("diff", "--cached", "--name-only")).toBe("");
    await second.focus();
    await second.click();
    await expect(staged).toContainText("notes.txt");

    const message = page.getByRole("textbox", { name: "Commit message" });
    await message.fill("Eighty");
    await message.press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter");
    await expect(staged).toBeHidden({ timeout: 15_000 });
    expect(git("show", "HEAD:notes.txt")).toBe(text("line 5", "eighty"));
    expect(git("show", ":0:notes.txt")).toBe(text("line 5", "eighty"));
    expect(git("status", "--porcelain")).toBe("M notes.txt");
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
    await expect(page.getByText("No uncommitted changes")).toBeVisible();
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
    await menu.getByRole("button", { name: "New branch from…" }).click();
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

test("commits to another branch with the changes and pushes it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const path = repo(dir);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: path, encoding: "utf8" }).trim();
  git("config", "user.name", "Dev");
  git("config", "user.email", "dev@example.com");
  git("config", "commit.gpgsign", "false");
  git("init", "-q", "--bare", join(dir, "origin.git"));
  git("remote", "add", "origin", join(dir, "origin.git"));
  git("branch", "release");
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
    await page.getByRole("button", { name: /^All tasks/ }).click();
    await page.getByRole("menuitemcheckbox", { name: "Your checkout" }).click();

    const commit = page.getByRole("group", { name: "Commit your checkout" });
    await commit.getByRole("checkbox", { name: "Commit notes.txt" }).click();
    const branch = commit.getByRole("button", { name: /^Commit .* to / });
    await branch.click();
    await page.getByRole("dialog", { name: "Branches" }).getByRole("button", { name: "release", exact: true }).click();
    await expect(branch).toContainText("release");
    await expect(commit.getByRole("checkbox", { name: "Commit notes.txt" })).toBeChecked();

    await commit.getByRole("textbox", { name: "Commit message" }).fill("A note");
    await commit.getByRole("button", { name: /^Commit and push/ }).click();
    await page.getByRole("menuitem", { name: /^Commit and push to origin\/release/ }).click();
    await expect(commit.getByText("No file ticked")).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => git("log", "-1", "--format=%s", "origin/release")).toBe("A note");
    expect(git("rev-parse", "--abbrev-ref", "@{upstream}")).toBe("origin/release");
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("merges a branch from its menu, and cherry-picks a commit dragged onto one", async () => {
  const dir = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const path = repo(dir);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: path, encoding: "utf8" }).trim();
  git("config", "user.name", "Dev");
  git("config", "user.email", "dev@example.com");
  git("config", "commit.gpgsign", "false");
  const commit = (file: string, text: string, message: string) => {
    writeFileSync(join(path, file), text);
    git("add", file);
    git("commit", "-q", "-m", message);
  };
  commit("title.txt", "start\n", "A title");
  git("switch", "-q", "-c", "fix");
  commit("fix.txt", "fixed\n", "The fix");
  git("switch", "-q", "-c", "other", "main");
  commit("title.txt", "of other\n", "Another title");
  git("switch", "-q", "main");
  commit("title.txt", "of main\n", "The title of main");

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
    await page.getByRole("button", { name: "History", exact: true }).click();
    const branches = page.getByRole("region", { name: "Branches" });

    // One that fits, into the branch checked out.
    await branches.getByRole("listitem").filter({ hasText: "fix" }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Merge into…" }).hover();
    await page.getByRole("menu", { name: "Merge into…" }).getByRole("menuitem", { name: /^main/ }).click();
    const merge = page.getByRole("dialog", { name: "Merge fix into main" });
    await expect(merge).toContainText("1 commit goes into main, with a merge commit.", { timeout: 15_000 });
    await merge.getByRole("button", { name: "Merge", exact: true }).click();
    await expect(merge).toBeHidden({ timeout: 15_000 });
    expect(git("log", "-1", "--format=%s")).toBe("Merge branch 'fix' into main");
    expect(git("show", "HEAD:fix.txt")).toBe("fixed");

    // One that conflicts goes on in Conflicts.
    const row = page.getByRole("list", { name: "Commits" }).getByRole("listitem");
    await row.filter({ hasText: "Another title" }).hover();
    await page.mouse.down();
    await branches.getByRole("listitem").filter({ hasText: "main" }).hover();
    await expect(page.getByText("Drop to cherry-pick onto main")).toBeVisible();
    await page.mouse.up();
    const pick = page.getByRole("dialog", { name: "Cherry-pick 1 commit onto main" });
    await expect(pick.getByRole("list", { name: "Files that conflict" })).toHaveText("title.txt", {
      timeout: 15_000,
    });
    await pick.getByRole("button", { name: "Cherry-pick and resolve" }).click();
    await expect(page.getByRole("region", { name: "Conflicts", exact: true })).toContainText("title.txt", {
      timeout: 15_000,
    });
    expect(git("rev-parse", "CHERRY_PICK_HEAD")).toBe(git("rev-parse", "other"));
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
