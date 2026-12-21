// An agent's session in the Session panel, opened from the agent tree while its turn runs
// against the test suite's fake Claude CLI (services/agentd/tests/fakecli): the prompt shows at
// once, and the reply streams in when the turn ends. Then the composer: a queued message waits
// for the next turn, and Send now runs one that reads it.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { expect, test } from "@playwright/test";

import { fakeClaude, freePort, launch, repo } from "./helpers";

test("shows a running agent's session, streams its reply and sends it a message", async () => {
  // A cold service start (up to a minute) and two turns of the fake CLI.
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const home = join(dir, "home");
  const bin = fakeClaude(dir);
  const path = repo(dir);
  const port = await freePort();
  const app = await launch(home, port, {
    PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    FAKE_CLAUDE_LOG: join(dir, "fake-claude.jsonl"),
  });
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });

    // Registering a repo is not the IDE's yet: through the service's own route.
    const base = `http://127.0.0.1:${port}`;
    const added = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify({ path, name: "my-app", provider: "claude" }),
    });
    expect(added.status, await added.clone().text()).toBe(200);

    const tasks = page.getByRole("region", { name: "Tasks" });
    await expect(tasks.getByRole("region", { name: "my-app" })).toBeVisible({ timeout: 15_000 });
    await tasks.getByRole("button", { name: "New task" }).click();
    const dialog = page.getByRole("dialog", { name: "New task" });
    await dialog.getByLabel("Task").fill("SLEEP 8 build the login form");
    await dialog.getByRole("button", { name: "Start task" }).click();
    await expect(dialog).toBeHidden();

    const lead = tasks.getByRole("listitem", { name: "lead" });
    await expect(lead.getByTestId("status")).toHaveAttribute("data-status", "running", {
      timeout: 30_000,
    });
    await lead.getByRole("button", { name: "lead", exact: true }).click();

    const session = page.getByRole("tabpanel", { name: "Session" });
    const log = session.getByRole("list", { name: "Session of lead" });
    await expect(log.locator(".turn.you")).toContainText("build the login form", {
      timeout: 15_000,
    });
    // The fake CLI answers `done: <prompt>` when the turn ends.
    await expect(log.locator(".turn.agent")).toContainText("done:", { timeout: 60_000 });
    await expect(session.getByLabel("Spawn record")).toContainText("Skills");

    const box = session.getByRole("textbox", { name: "Message to lead" });
    await box.fill("use the v2 API");
    await session.getByRole("button", { name: "Queue" }).click();
    const queued = log.locator(".bus", { hasText: "use the v2 API" });
    await expect(queued).toContainText("From you");
    await expect(queued).toContainText("for its next turn");

    await box.fill("add a logout button");
    await session.getByRole("button", { name: "Send now" }).click();
    await expect(log.locator(".turn.you").last()).toContainText("add a logout button", {
      timeout: 30_000,
    });
    // The turn read the queued message: the fake CLI echoes the prompt it got.
    await expect(log.locator(".turn.agent").last()).toContainText("[from user]: use the v2 API", {
      timeout: 60_000,
    });
    await expect(queued).not.toContainText("for its next turn");
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
