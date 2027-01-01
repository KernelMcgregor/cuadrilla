// The first chat's guide, in the built app: it covers the window until it is skipped, and does not
// come back when the folder opens again.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { fakeClaude, freePort, launch, openChat, openFolder, repo, startChat } from "./helpers";

test("guides you over the first chat, once", async () => {
  test.setTimeout(180_000);
  const home = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const env = { PATH: `${fakeClaude(home)}:${process.env.PATH ?? ""}` };
  const port = await freePort();
  const path = repo(home);
  let app = await launch(home, port, env);
  try {
    let page = await app.firstWindow();
    await openFolder(app, page, path, true);
    await startChat(page, "Say hello");
    const guide = page.getByRole("dialog", { name: "This is a chat" });
    await expect(guide).toBeVisible({ timeout: 30_000 });
    await guide.getByRole("button", { name: "Next: who's working" }).click();
    await page.getByRole("button", { name: "Skip the guide" }).click();
    await expect(page.locator(".guide")).toHaveCount(0);
    await page.waitForTimeout(500); // the layout is saved 300 ms after a change
    await app.close();

    app = await launch(home, port, env);
    page = await app.firstWindow();
    await openFolder(app, page, path, true);
    await openChat(page);
    await expect(page.getByRole("list", { name: "Conversation" })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator(".guide")).toHaveCount(0);
  } finally {
    await app.close();
    rmSync(home, { recursive: true, force: true });
  }
});
