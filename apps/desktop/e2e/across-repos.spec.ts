// A chat across the repositories of a folder (#585, ADR 0024), in the built app against the real
// service and the suite's fake Claude CLI: it changes two of three repositories and the folder's
// own file; a repository's change is reverted in it, and the file is applied to the folder.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { expect, test } from "@playwright/test";

import { fakeClaude, freePort, launch, openFolder, startChat, teamWorkflow } from "./helpers";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd,
    encoding: "utf8",
  });

test("changes two of a folder's repositories in one chat", async () => {
  test.setTimeout(240_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "desktop-e2e-")));
  const bin = fakeClaude(dir);
  const folder = join(dir, "my-app");
  mkdirSync(folder);
  teamWorkflow(folder);
  writeFileSync(join(folder, "compose.yml"), "services: {}\n");
  for (const name of ["backend", "docs", "frontend"]) {
    const path = join(folder, name);
    git(folder, "init", "-q", "-b", "main", name);
    // Whose commits the service makes when a turn ends, on a machine without a Git identity.
    git(path, "config", "user.name", "t");
    git(path, "config", "user.email", "t@example.com");
    writeFileSync(join(path, "index.ts"), "export {};\n");
    git(path, "add", ".");
    git(path, "commit", "-q", "-m", "start");
  }
  const app = await launch(join(dir, "home"), await freePort(), {
    PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    FAKE_CLAUDE_LOG: join(dir, "fake-claude.jsonl"),
  });
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });
    await openFolder(app, page, folder);
    await expect(page.getByTestId("repos")).toHaveText("3 repositories");
    const writes = [
      'WRITE frontend/src/login.ts "export const login = 1;\\n"',
      'WRITE backend/index.ts "export const api = 1;\\n"',
      'WRITE compose.yml "services: {web: {}}\\n"',
    ];
    await startChat(page, `Add a login\n${writes.join("\n")}`);

    // The service checks the work and commits it before the chat is in review.
    const chats = page.getByRole("region", { name: "Chats", exact: true });
    await expect(
      chats.getByRole("list", { name: "In review" }).getByRole("listitem").first(),
    ).toBeVisible({ timeout: 90_000 });
    await page.getByRole("tab", { name: /^Changes/ }).click();
    const files = page.getByRole("region", { name: "Changed files" });
    await expect(files.getByRole("region", { name: "frontend · src" })).toBeVisible({ timeout: 60_000 });
    await expect(files.getByRole("region", { name: "backend" })).toBeVisible();
    await expect(files.getByRole("region", { name: "docs" })).toHaveCount(0);
    // Your own checkouts are as they were.
    expect(existsSync(join(folder, "frontend/src"))).toBe(false);

    // The chat is in review for a moment before the service's reviewer starts, and its commits come
    // after that one.
    const committed = (name: string) =>
      git(join(folder, name), "rev-list", "--count", "--branches=orch/*", "--not", "main").trim();
    await expect
      .poll(() => [committed("backend"), committed("frontend")], { timeout: 60_000 })
      .toEqual(["1", "1"]);
    // The list to commit from gives way to the committed files: a click before that could miss.
    await expect(files.getByRole("button", { name: "By file" })).toBeVisible({ timeout: 30_000 });
    await files.getByRole("button", { name: /index\.ts/ }).click();
    const diff = page.getByRole("region", { name: "Diff" });
    await expect(diff.getByText("backend · index.ts")).toBeVisible();
    await diff.getByRole("button", { name: "Revert file" }).click();
    // The service had committed the change, so its revert is one to commit too.
    await expect(files.getByRole("checkbox", { name: "Commit index.ts" })).toBeChecked({
      timeout: 30_000,
    });
    await files.getByRole("button", { name: "Commit to backend" }).click();
    await expect(files.getByRole("region", { name: "backend" })).toHaveCount(0, { timeout: 30_000 });

    // The header's chips say which repositories it changed, and show the files of one alone.
    const header = page.locator(".chat-header");
    await expect(header.getByRole("button", { name: "docs no changes" })).toBeVisible();
    await header.getByRole("button", { name: /^frontend \+1/ }).click();
    await expect(files.getByRole("button", { name: /compose\.yml/ })).toHaveCount(0);
    await files.getByRole("button", { name: "Show all changes" }).click();

    await expect(files.getByText("1 file in the folder, outside any repo: compose.yml")).toBeVisible();
    await files.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(files.getByRole("button", { name: /compose\.yml/ })).toHaveCount(0);
    expect(readFileSync(join(folder, "compose.yml"), "utf8")).toBe("services: {web: {}}\n");
    expect(git(join(folder, "backend"), "status", "--porcelain")).toBe("");

    // Its section has what it changed and where: the button's repository, and neither the one whose
    // change was reverted, with nothing left to land, nor the one it left alone.
    await page.getByRole("navigation", { name: "Views" }).getByRole("button", { name: "Source control" }).click();
    const chat = page.locator(".source-task").nth(1);
    const head = chat.locator("header > button").first();
    await expect(head).toContainText("1 commit", { timeout: 30_000 });
    await head.click();
    const frontend = chat.getByRole("group", { name: "frontend" });
    await expect(frontend.locator(".source-commit")).toHaveCount(1);
    await expect(chat.getByRole("group", { name: "backend" })).toContainText("Nothing to land");
    await expect(chat.getByRole("group", { name: "docs" })).toHaveCount(0);
    const yours = page.getByRole("region", { name: "Your checkout" });
    await expect(yours.getByRole("group")).toHaveCount(3);
    await expect(yours.locator(".change")).toHaveCount(0);

    // A file the chat's worktree has and yours doesn't is staged and committed there.
    const branch = git(join(folder, "frontend"), "branch", "--list", "orch/*", "--format=%(refname:short) %(worktreepath)").trim();
    const [name, ...place] = branch.split(" ");
    const tree = place.join(" ");
    writeFileSync(join(tree, "notes.txt"), "a note\n");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const note = frontend.locator(".change").filter({ hasText: "notes.txt" });
    await expect(note).toBeVisible({ timeout: 30_000 });
    await note.hover();
    await note.getByRole("button", { name: "Stage notes.txt" }).click();
    const message = frontend.getByRole("textbox", { name: "Commit message" });
    await message.fill("Add a note");
    await message.press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter");
    await expect(frontend.locator(".source-commit")).toHaveCount(2, { timeout: 30_000 });
    expect(git(tree, "log", "-1", "--format=%s", name).trim()).toBe("Add a note");
    expect(git(join(folder, "frontend"), "log", "-1", "--format=%s").trim()).toBe("start");
    expect(git(join(folder, "frontend"), "status", "--porcelain")).toBe("");

    // Nothing scrolls sideways, however wide the window.
    for (const width of [1280, 1600, 2560]) {
      await app.evaluate(({ BrowserWindow }, width) => {
        const [window] = BrowserWindow.getAllWindows();
        window.setContentSize(width, 900);
      }, width);
      await page.waitForFunction((width) => window.innerWidth === width, width);
      const over = () =>
        page.evaluate(() =>
          [document.documentElement, ...document.querySelectorAll(".source, .source-side, .source-main")].map(
            (each) => each.scrollWidth - each.clientWidth,
          ),
        );
      await expect.poll(over).toEqual([0, 0, 0, 0]);
    }
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
