// Open Folder on a fresh home, from the app alone: the welcome screen, a folder that isn't in a
// git repository and `git init`, a second folder in a second window, a folder already open, and
// each window with its own project. The system's picker is stubbed.

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { freePort, launch, repo, stubPicker } from "./helpers";

test("opens folders from the app alone, one window each", async () => {
  test.setTimeout(180_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "desktop-e2e-")));
  const path = repo(dir);
  const notes = join(dir, "notes");
  mkdirSync(notes);
  const app = await launch(join(dir, "home"), await freePort());
  const openFromMenu = () =>
    app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById("open-folder")!.click());
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole("heading", { name: "Open a folder to start" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Recent folders" })).toBeHidden();

    // Not a repository: why not, and git init, which opens it here.
    await stubPicker(app, notes);
    await page.getByRole("button", { name: "Open Folder…" }).click();
    await expect(page.getByRole("alert")).toContainText("notes is not in a git repository.");
    expect(existsSync(join(notes, ".git"))).toBe(false);
    await page.getByRole("button", { name: "Run git init" }).click();
    const tasks = page.getByRole("region", { name: "Tasks" });
    await expect(tasks.getByRole("region", { name: "notes" })).toBeVisible({ timeout: 60_000 });
    expect(existsSync(join(notes, ".git"))).toBe(true);

    // A second folder, from the menu, gets a window of its own.
    await stubPicker(app, path);
    const opening = app.waitForEvent("window");
    await openFromMenu();
    const second = await opening;
    const others = second.getByRole("region", { name: "Tasks" });
    await expect(others.getByRole("region", { name: "my-app" })).toBeVisible({ timeout: 30_000 });
    await expect(others.getByRole("region", { name: "notes" })).toHaveCount(0);
    await expect(tasks.getByRole("region", { name: "my-app" })).toHaveCount(0);
    await expect(second).toHaveTitle("my-app · openfleet");

    // A folder that is open already gets no second window, and is registered once.
    const windows = app.windows().length;
    await stubPicker(app, notes);
    await openFromMenu();
    // It is the latest recent folder again once it has opened.
    await expect
      .poll(() => second.evaluate(() => window.openfleet.folder.recent()))
      .toEqual([
        { path: notes, name: "notes" },
        { path, name: "my-app" },
      ]);
    expect(app.windows()).toHaveLength(windows);

    const projects = await second.evaluate(async () => {
      const state = (await window.openfleet.agentd.call("GET", "/api/state")) as {
        projects: { name: string }[];
      };
      return state.projects.map((project) => project.name).sort();
    });
    expect(projects).toEqual(["my-app", "notes"]);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
