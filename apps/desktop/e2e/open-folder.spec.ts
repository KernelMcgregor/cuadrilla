// Open Folder on a fresh home, from the app alone: the welcome screen, a folder without
// Git, a second folder in a second window, a folder already open, and
// each window with its own project. The system's picker is stubbed.

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { chatList, freePort, launch, repo, stubPicker } from "./helpers";

/** The projects the window's own live state has. */
const projectsOf = (page: Page) =>
  page.evaluate(async () => {
    const state = (await window.openfleet.agentd.current()) as {
      projects: { name: string }[];
    } | null;
    return state?.projects.map((project) => project.name) ?? [];
  });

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
    await expect(page.getByRole("heading", { name: "cuadrilla" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Recent folders" })).toBeHidden();

    // Without Git it opens as it is, here, with nothing of Git to see.
    await stubPicker(app, notes);
    await page.getByRole("button", { name: "Open Folder…" }).click();
    await expect(page.getByRole("button", { name: "New chat" })).toBeEnabled({ timeout: 60_000 });
    await expect.poll(() => projectsOf(page), { timeout: 60_000 }).toEqual(["notes"]);
    expect(existsSync(join(notes, ".git"))).toBe(false);
    await expect(page.getByRole("tab", { name: "Chat" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Pull request" })).toHaveCount(0);

    // A second folder, from the menu, gets a window of its own.
    await stubPicker(app, path);
    const opening = app.waitForEvent("window");
    await openFromMenu();
    const second = await opening;
    await chatList(second);
    await expect.poll(() => projectsOf(second), { timeout: 30_000 }).toEqual(["my-app"]);
    expect(await projectsOf(page)).toEqual(["notes"]);
    await expect(second).toHaveTitle("my-app · cuadrilla");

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
