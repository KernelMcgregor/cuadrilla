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

    // The branch is listed in the repository it changed, and in no other.
    await page.getByRole("navigation", { name: "Views" }).getByRole("button", { name: "Source control" }).click();
    const repos = page.getByRole("region", { name: "Repositories" });
    const branches = page.getByRole("region", { name: "Chats' branches" });
    await repos.getByRole("button", { name: /^frontend/ }).click();
    // Shown without `orch/`, and in full on hover.
    await expect(branches.getByTitle(/\(orch\/.+\)$/)).toBeVisible();
    await repos.getByRole("button", { name: /^docs/ }).click();
    await expect(branches).toHaveCount(0);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
