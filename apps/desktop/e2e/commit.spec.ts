// Committing what you choose (#672), in the built app against the real service and the suite's fake
// Claude CLI: a project worked hands-on, where one file is committed and the other stays.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { expect, test } from "@playwright/test";

import { fakeClaude, freePort, launch, openFolder, startChat, teamWorkflow } from "./helpers";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });

test("commits the files you tick, and leaves the others", async () => {
  test.setTimeout(240_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "desktop-e2e-")));
  const bin = fakeClaude(dir);
  const folder = join(dir, "my-app");
  mkdirSync(folder);
  git(folder, "init", "-q", "-b", "main");
  git(folder, "config", "user.name", "t");
  git(folder, "config", "user.email", "t@example.com");
  teamWorkflow(folder);
  writeFileSync(join(folder, "index.ts"), "export {};\n");
  git(folder, "add", ".");
  git(folder, "commit", "-q", "-m", "start");
  const port = await freePort();
  const app = await launch(join(dir, "home"), port, {
    PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    FAKE_CLAUDE_LOG: join(dir, "fake-claude.jsonl"),
  });
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });
    await openFolder(app, page, folder);
    // Its page in the settings comes with #669.
    const service = `http://127.0.0.1:${port}`;
    const set = await fetch(`${service}/api/automation`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: service },
      body: JSON.stringify({ project: "my-app", preset: "hands-on", dials: { plan_first: "no" } }),
    });
    expect(set.status, await set.text()).toBe(200);
    // The lead has no worktree until a worker needs one.
    const task = 'WRITE src/login.ts "export const a = 1;\\n"\nWRITE src/debug.ts "log();\\n"';
    const spawn = { task, name: "login", owned_paths: "src/" };
    await startChat(page, `Add a login\nCALL spawn_agent ${JSON.stringify(spawn)}`);

    await page.getByRole("tab", { name: /^Changes/ }).click();
    const files = page.getByRole("region", { name: "Changed files" });
    await files.getByRole("checkbox", { name: "Commit src/debug.ts" }).click({ timeout: 60_000 });
    await expect(files.getByText("1 of 2 files")).toBeVisible();
    await expect(files.getByRole("textbox", { name: "Commit message" })).toHaveValue("Add a login");
    await files.getByRole("button", { name: "Commit", exact: true }).click();

    await expect(files.getByRole("region", { name: "Committed", exact: true })).toContainText("src/login.ts");
    await expect(files.getByRole("checkbox", { name: "Commit src/debug.ts" })).not.toBeChecked();
    const branch = git(folder, "for-each-ref", "--format=%(refname)", "refs/heads/orch/").trim();
    expect(git(folder, "show", "--format=%s", "--name-only", branch).split("\n").filter(Boolean)).toEqual([
      "Add a login",
      "src/login.ts",
    ]);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
