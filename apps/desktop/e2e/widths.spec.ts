// No view scrolls sideways, from the narrowest window to a wide screen: every view and every tab
// of a chat, on the demo project (services/agentd/tests/demo). 800 is the least the window can be.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { size } from "../shots/capture";
import { open, seed } from "../shots/demo";
import type { Scene } from "../shots/screens";
import { wider } from "../shots/sideways";

const WIDTHS = [800, 1024, 1280, 1600, 2560];

const views = (page: Page) => page.getByRole("navigation", { name: "Views" });

/** Runs `walk` on a scene of the demo, and fails with every place it measured that scrolls. */
async function onDemo(scene: Scene, walk: (page: Page, measure: (what: string) => Promise<void>) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const { app, page } = await open(seed(dir, scene, "light"));
  const found: string[] = [];
  /** Measures what shows at every width, and goes on: one run names all there is to fix. */
  async function measure(what: string) {
    for (const width of WIDTHS) {
      await size(app, width, 900);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      // A panel that opens or folds with the width has a moment to settle.
      let wide: string[] = [];
      for (let tries = 0; tries < 5; tries++) {
        await page.waitForTimeout(100);
        wide = await wider(page, "body", true);
        if (wide.length === 0) break;
      }
      if (wide.length > 0) found.push(`${what} at ${width}: ${wide.join(", ")}`);
    }
    await size(app, 1440, 900);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1440);
  }
  try {
    await walk(page, measure);
    expect(found).toEqual([]);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

async function view(page: Page, title: string) {
  await views(page).getByRole("button", { name: title }).click();
  await expect(page.getByRole("heading", { name: title, level: 2 }).first()).toBeVisible();
}

async function openChat(page: Page, title: string) {
  const list = page.getByRole("region", { name: "Chats", exact: true });
  await list.getByRole("listitem").filter({ hasText: title }).getByRole("button").first().click();
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
}

async function openTab(page: Page, name: RegExp) {
  const tab = page.getByRole("tab", { name });
  if ((await tab.count()) === 0) {
    await page.getByRole("button", { name: "Add a tab" }).click();
    await page.getByRole("menuitem", { name }).click();
  }
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

test("no tab of a chat, and no page of Source control, scrolls sideways at any width", async () => {
  test.setTimeout(6 * 60_000);
  await onDemo("easy", async (page, measure) => {
    await measure("New chat");

    await openChat(page, "Invoice export to CSV");
    const shows: [RegExp, Locator][] = [
      [/^Chat$/, page.getByRole("region", { name: "What happened" }).getByText("tests pass")],
      [/^Team/, page.getByRole("region", { name: "Files it changed" })],
      [/^Changes/, page.getByRole("button", { name: /invoices\.py/ }).first()],
      [/^Terminal$/, page.getByRole("tabpanel", { name: "Terminal" })],
      [/^Preview$/, page.getByRole("tabpanel", { name: "Preview" })],
      [/^Plan$/, page.getByRole("tabpanel", { name: "Plan" })],
    ];
    for (const [name, content] of shows) {
      await openTab(page, name);
      await expect(content).toBeVisible();
      await measure(`Chats, ${name.source}`);
    }

    await view(page, "Source control");
    await measure("Source control, Changes");
    await page.getByRole("button", { name: "History", exact: true }).click();
    const commit = page.getByRole("list", { name: "Commits" }).getByRole("listitem").first();
    await commit.getByRole("button").first().click();
    await expect(page.getByRole("list", { name: "Files changed" })).toBeVisible();
    await measure("Source control, History");
  });
});

test("no other view, and no pull request, scrolls sideways at any width", async () => {
  test.setTimeout(6 * 60_000);
  await onDemo("later", async (page, measure) => {
    await openChat(page, "Number roll for scores");
    await openTab(page, /^Pull request/);
    await expect(page.getByRole("region", { name: "Merge or ask for changes" })).toBeVisible();
    await measure("Chats, Pull request");

    await view(page, "Issues");
    await expect(page.getByRole("button", { name: /#70/ })).toBeVisible();
    await measure("Issues, list");
    await page.getByRole("button", { name: "Board", exact: true }).click();
    await expect(page.getByRole("button", { name: /#70/ })).toBeVisible();
    await measure("Issues, board");

    await view(page, "Memory");
    await measure("Memory");

    await view(page, "Workflows");
    const pages = page.getByRole("group", { name: "Page" });
    for (const name of ["Workflows", "Roles", "Skills"]) {
      await pages.getByRole("button", { name, exact: true }).click();
      await measure(`Workflows, ${name}`);
    }

    await view(page, "Usage");
    await measure("Usage");

    await views(page).getByRole("button", { name: "Settings" }).click();
    await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
    await measure("Settings");
  });
});

test("Memory uses a wide window: cards in columns, and details in lines short enough to read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const { app, page } = await open(seed(dir, "later", "light"));
  try {
    await view(page, "Memory");
    const cards = page.getByRole("list", { name: "Memory entries" }).getByRole("button");
    await expect(cards.first()).toBeVisible();
    for (const [width, columns] of [[1440, 1], [1600, 1], [2560, 2]] as const) {
      await size(app, width, 900);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      const lefts = () =>
        cards.evaluateAll((all) => new Set(all.map((each) => each.getBoundingClientRect().left)).size);
      await expect.poll(lefts).toBe(columns);
      expect((await cards.first().boundingBox())!.width).toBeLessThanOrEqual(675);
      const list = (await page.locator(".memory-list").boundingBox())!;
      const detail = (await page.locator(".memory-detail").boundingBox())!;
      expect(detail.x).toBeCloseTo(list.x + list.width, 0);
      expect(detail.x + detail.width).toBeCloseTo(width, 0);
      expect((await page.locator(".memory-body").boundingBox())!.width).toBeLessThanOrEqual(580);
      if (width === 1440) expect(detail.width).toBeCloseTo(1440 * 0.3174, 0);
    }
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
