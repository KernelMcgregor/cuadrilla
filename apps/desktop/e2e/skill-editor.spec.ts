// Editing a skill as it will look (#677), in the built app against the real service: what you type
// is saved to its SKILL.md as Markdown, and what you leave alone keeps the file's own characters.

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { freePort, launch, openFolder, repo } from "./helpers";

const SKILL = `---
# The team's.
name: deploy
description: Ships it.
---

# Deploy

Takes <5 minutes.

* build
* push

| Don't | Because |
|---|---|
| Skip the tests | They find bugs |

\`\`\`sh
pnpm ship
\`\`\`

The end.
`;

test("edits a skill's text, table and code, and leaves the rest of the file as it is", async () => {
  test.setTimeout(180_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "desktop-e2e-")));
  const path = repo(dir);
  const file = join(path, ".claude", "skills", "deploy", "SKILL.md");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, SKILL);
  const app = await launch(join(dir, "home"), await freePort());
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });
    await openFolder(app, page, path);
    await page.getByRole("navigation", { name: "Views" }).getByRole("button", { name: "Workflows" }).click();
    await page.getByRole("button", { name: "Skills", exact: true }).click();
    await page.getByRole("button", { name: /^deploy/ }).click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();

    const editor = page.getByRole("form", { name: "deploy" });
    const tools = editor.getByRole("toolbar", { name: "Formatting" });
    await editor.getByText("The end.").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Then ");
    await tools.getByRole("button", { name: "Bold" }).click();
    await page.keyboard.type("rest");
    await expect(tools.getByRole("button", { name: "Bold" })).toHaveAttribute("aria-pressed", "true");
    await tools.getByRole("button", { name: "Bold" }).click();
    await page.keyboard.press("Enter");
    await page.keyboard.type("## Later");
    await expect(editor.getByRole("heading", { name: "Later", level: 2 })).toBeVisible();

    await editor.getByText("They find bugs").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" early");
    const code = editor.getByRole("textbox", { name: "Code: sh" });
    await code.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" --now");

    await editor.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
    expect(readFileSync(file, "utf8")).toBe(
      SKILL.replace("|---|---|", "| --- | --- |")
        .replace("bugs", "bugs early")
        .replace("ship\n", "ship --now\n")
        .replace("The end.", "The end. Then **rest**\n\n## Later"),
    );
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
