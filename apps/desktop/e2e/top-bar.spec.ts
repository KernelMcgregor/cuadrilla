// The top bar follows the window's width: the search field narrows first, then the branch is cut
// short, and Overnight and the Inbox stay whole at the right edge.

import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { size } from "../shots/capture";
import { freePort, launch, openFolder, repo } from "./helpers";

const BRANCH = "feat/a-branch-with-a-name-that-is-much-longer-than-a-narrow-window-has-room-for";

test("the top bar fits the window at every width", async () => {
  test.setTimeout(120_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "desktop-e2e-")));
  const path = repo(dir);
  const app = await launch(join(dir, "home"), await freePort());
  try {
    const page = await app.firstWindow();
    await openFolder(app, page, path);
    await expect(page.getByTestId("branch")).toHaveText("main");

    /** The bar's parts at a window's width, as macOS lays them out unless in full screen. */
    const measure = async (width: number, { full = false } = {}) => {
      await size(app, width, 800);
      await page.waitForFunction((width) => window.innerWidth === width, width);
      return page.evaluate((full) => {
        document.documentElement.dataset.platform = "mac";
        document.documentElement.toggleAttribute("data-full-screen", full);
        const box = (selector: string) => {
          const { left, right, width } = document.querySelector(selector)!.getBoundingClientRect();
          return { left, right, width };
        };
        const branch = document.querySelector(".topbar .branch")!;
        return {
          name: box(".topbar h1"),
          folder: box(".topbar-folder"),
          search: box(".topbar-search"),
          overnight: box(".overnight-button"),
          inbox: box(".inbox-button"),
          cut: branch.scrollWidth > branch.clientWidth,
          scrolls: document.documentElement.scrollWidth > window.innerWidth,
        };
      }, full);
    };

    for (const width of [1440, 1280, 1180, 1024]) {
      const bar = await measure(width);
      expect(bar.name.left, `${width}: the window's buttons`).toBe(90);
      expect(bar.search.width, `${width}: the search`).toBe(420);
      expect((bar.search.left + bar.search.right) / 2).toBeCloseTo((width + 76) / 2, 0);
      expect(bar.inbox.right, `${width}: the Inbox`).toBe(width - 14);
      expect(bar.cut).toBe(false);
    }
    expect((await measure(1440, { full: true })).name.left).toBe(14);

    execFileSync("git", ["switch", "-q", "-c", BRANCH], { cwd: path });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByTestId("branch")).toHaveText(BRANCH);
    let least = Infinity;
    for (const width of [1440, 1280, 1180, 1024, 800]) {
      const bar = await measure(width);
      expect(bar.inbox.right, `${width}: the Inbox`).toBe(width - 14);
      expect(bar.scrolls, `${width}: nothing is off the window`).toBe(false);
      expect(bar.folder.right).toBeLessThan(bar.search.left);
      expect(bar.search.right).toBeLessThan(bar.overnight.left);
      expect(bar.search.width).toBeLessThanOrEqual(least);
      expect(bar.search.width).toBeGreaterThanOrEqual(140);
      // The branch is whole until the search has given what it can.
      if (bar.cut) expect(bar.search.width, `${width}: the search first`).toBeLessThan(300);
      least = bar.search.width;
    }
    expect((await measure(800)).cut).toBe(true);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
