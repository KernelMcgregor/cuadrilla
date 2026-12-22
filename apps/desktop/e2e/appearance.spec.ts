// The appearance a user picks is on the window at once, and still there after a reload: the
// main process keeps it in the service's home.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { freePort, launch, openFolder, repo } from "./helpers";

test("keeps the theme, the accent and the text size", async () => {
  const dir = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const app = await launch(join(dir, "home"), await freePort());
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });
    await openFolder(app, page, repo(dir));

    await page.getByRole("button", { name: "Appearance" }).click();
    const dialog = page.getByRole("dialog", { name: "Appearance" });
    await dialog.getByRole("button", { name: "Dark" }).click();
    await dialog.getByRole("button", { name: "Violet" }).click();
    await dialog.getByRole("button", { name: "15" }).click();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    const look = () =>
      page.evaluate(() => {
        const { backgroundColor, fontSize } = getComputedStyle(document.body);
        return { backgroundColor, fontSize };
      });
    const dark = { backgroundColor: "rgb(26, 26, 29)", fontSize: "15px" };
    expect(await look()).toEqual(dark);
    // The code font is in the app, and loaded before a terminal can measure it.
    expect(await page.evaluate(() => [...document.fonts].map((font) => font.status))).toEqual([
      "loaded",
    ]);

    await page.reload();
    await expect(page.getByTestId("shell")).toBeVisible({ timeout: 60_000 });
    expect(await look()).toEqual(dark);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
