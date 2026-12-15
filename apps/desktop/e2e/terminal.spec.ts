// A shell in an agent's worktree, opened from the agent tree, whose output survives a reload of
// the window (the terminal lives in the main process).

import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { expect, test } from "@playwright/test";

import { fakeClaude, freePort, launch, repo } from "./helpers";

test("opens a shell in the agent's worktree that survives a reload", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "desktop-e2e-")));
  const home = join(dir, "home");
  const bin = fakeClaude(dir);
  const path = repo(dir);
  const port = await freePort();
  // A plain shell, whatever the user's is: its prompt and startup files stay out of the test.
  const app = await launch(home, port, {
    PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    SHELL: "/bin/sh",
    PS1: "$ ",
  });
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });

    // Registering a repo and starting an agent are not this test's: the service's routes.
    const base = `http://127.0.0.1:${port}`;
    const post = (route: string, body: unknown) =>
      fetch(`${base}${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: base },
        body: JSON.stringify(body),
      });
    const added = await post("/api/projects", { path, name: "my-app", provider: "claude" });
    expect(added.status, await added.clone().text()).toBe(200);
    const spawned = await post("/api/agents", { project: "my-app", task: "hello", name: "builder" });
    expect(spawned.status, await spawned.clone().text()).toBe(200);

    const tasks = page.getByRole("region", { name: "Tasks" });
    const row = tasks.getByRole("listitem", { name: "builder" });
    await row.getByRole("button", { name: "Actions for builder" }).click({ timeout: 15_000 });
    await page.getByRole("menuitem", { name: "Open terminal" }).click();

    const terminals = page.getByRole("tablist", { name: "Terminals" });
    await expect(terminals.getByRole("tab", { name: "builder" })).toBeVisible();
    const view = page.getByTestId("terminal-view");
    await view.click();
    await page.keyboard.type("echo cwd=$(pwd)\n");
    const worktree = join(home, "worktrees", "my-app");
    await expect(view).toContainText(`cwd=${worktree}`, { timeout: 15_000 });

    await page.reload();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 30_000,
    });
    // The centre shows the Terminal tab again from the saved layout, with what it showed.
    await page.getByRole("tab", { name: "Terminal", exact: true }).click();
    await expect(page.getByTestId("terminal-view")).toContainText(`cwd=${worktree}`);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
