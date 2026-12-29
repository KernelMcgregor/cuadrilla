// The appearance a user picks is on the window at once, and still there after a reload: the
// main process keeps it in the service's home.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { freePort, launch, openFolder, repo } from "./helpers";

test("keeps the theme, the accent, the text size and the motion", async () => {
  const dir = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const app = await launch(join(dir, "home"), await freePort());
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });
    await openFolder(app, page, repo(dir));

    await page.getByRole("button", { name: "Settings" }).click();
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await dialog.getByRole("button", { name: "Dark" }).click();
    await dialog.getByRole("button", { name: "Violet" }).click();
    await dialog.getByRole("button", { name: "15" }).click();
    await dialog.getByRole("switch", { name: "Reduce motion" }).click();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    const movement = () =>
      page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--motion-shift"));
    expect(await movement()).toBe("0px");
    const look = () =>
      page.evaluate(() => {
        const { backgroundColor, fontSize } = getComputedStyle(document.body);
        return { backgroundColor, fontSize };
      });
    const dark = { backgroundColor: "rgb(24, 24, 27)", fontSize: "15px" };
    expect(await look()).toEqual(dark);
    // The code font is in the app, and loaded before a terminal can measure it.
    // Inter is there too; the part with rarer letters is read once a text has one.
    const loaded = () =>
      page.evaluate(() =>
        [...document.fonts].filter((font) => font.status === "loaded").map((font) => font.family),
      );
    expect(await loaded()).toEqual(expect.arrayContaining(["Inter", "JetBrains Mono"]));

    await page.reload();
    await expect(page.getByTestId("shell")).toBeVisible({ timeout: 60_000 });
    expect(await look()).toEqual(dark);
    expect(await movement()).toBe("0px");
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
