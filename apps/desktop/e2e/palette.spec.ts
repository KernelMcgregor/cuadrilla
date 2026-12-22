// The command palette against the real service: a file of the folder, found and opened with the
// keyboard alone, then another one beside it. The menu's item opens the palette too.

import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { freePort, launch, openFolder, repo } from "./helpers";

test("finds and opens files with the keyboard", async () => {
  test.setTimeout(180_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "desktop-e2e-")));
  const path = repo(dir);
  writeFileSync(join(path, ".gitignore"), "ignored-notes.md\n");
  writeFileSync(join(path, "ignored-notes.md"), "not listed");
  writeFileSync(join(path, "notes.md"), "The first note.");
  writeFileSync(join(path, "more-notes.md"), "The second note.");
  const app = await launch(join(dir, "home"), await freePort());
  try {
    const page = await app.firstWindow();
    await openFolder(app, page, path);
    const palette = page.getByRole("dialog", { name: "Command palette" });

    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.type("notes");
    await expect(palette.getByRole("option")).toHaveText(["notes.md", "more-notes.md"]);
    await page.keyboard.press("Enter");
    await expect(palette).toHaveCount(0);
    await expect(page.getByRole("tabpanel", { name: "notes.md" })).toHaveText("The first note.");

    await app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()!.getMenuItemById("command-palette")!.click(),
    );
    await expect(palette).toBeVisible();
    await page.keyboard.type("more");
    await expect(palette.getByRole("option")).toHaveText(["more-notes.md"]);
    await page.keyboard.press("ControlOrMeta+Enter");
    const beside = page.getByRole("region", { name: "Beside: more-notes.md" });
    await expect(beside).toContainText("The second note.");
    await expect(page.getByRole("tabpanel", { name: "notes.md" })).toBeVisible();

    // The built-in workflows come from the service.
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.type("default");
    await expect(palette.getByRole("group", { name: "Workflows" })).toBeVisible();
    if (process.env.PALETTE_SHOT) await page.screenshot({ path: process.env.PALETTE_SHOT });
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
