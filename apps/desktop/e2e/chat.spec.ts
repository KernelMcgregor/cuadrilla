// A chat in the Chat tab, followed while its lead's turn runs against the test suite's fake
// Claude CLI (services/agentd/tests/fakecli): your message shows at once; the file the lead
// writes as an edit card, the command it runs folded to one line, its checklist in Progress and
// its reply when the turn ends. Then follow-ups: a queued message waits for the next turn, and
// Send now runs one that reads it.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { expect, test } from "@playwright/test";

import { fakeClaude, freePort, launch, openFolder, repo } from "./helpers";

test("follows a chat: its message, edits, commands, progress and reply, then a follow-up", async () => {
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

    await openFolder(app, page, path);

    const tasks = page.getByRole("region", { name: "Tasks" });
    await expect(tasks.getByRole("region", { name: "my-app" })).toBeVisible({ timeout: 15_000 });
    await tasks.getByRole("button", { name: "New task" }).click();
    const dialog = page.getByRole("dialog", { name: "New task" });
    // The fake CLI writes the file and runs the command, then sleeps before it answers.
    const task = [
      'WRITE src/login.ts "export const login = 1;\\n"',
      "RUN echo checked",
      "SLEEP 8 build the login form",
    ];
    await dialog.getByLabel("Task").fill(task.join("\n"));
    await dialog.getByRole("button", { name: "Start task" }).click();
    await expect(dialog).toBeHidden();

    const lead = tasks.getByRole("listitem", { name: "lead" });
    await expect(lead.getByTestId("status")).toHaveAttribute("data-status", "running", {
      timeout: 30_000,
    });
    await lead.getByRole("button", { name: "lead", exact: true }).click();

    const chat = page.getByRole("tabpanel", { name: "Chat" });
    const log = chat.getByRole("list", { name: "Conversation" });
    await expect(log.locator(".line.you").first()).toContainText("build the login form", {
      timeout: 15_000,
    });
    await expect(log.locator(".line.edit")).toContainText("lead edited login.ts", {
      timeout: 30_000,
    });
    const commands = log.locator(".line.commands");
    await expect(commands).toContainText("lead ran 1 command");
    await expect(commands).toContainText("echo checked");
    // The lead's card in Progress, open while it works.
    const progress = chat.getByRole("complementary", { name: "Progress" });
    await expect(progress.getByRole("listitem", { name: "lead" })).toBeVisible();
    // The fake CLI answers `done: <prompt>` when the turn ends.
    await expect(log.locator(".line.agent")).toContainText("done:", { timeout: 60_000 });

    const box = chat.getByRole("textbox", { name: "Message to lead" });
    await box.fill("use the v2 API");
    await chat.getByRole("button", { name: "Queue" }).click();
    await expect(log.locator(".line.you", { hasText: "use the v2 API" })).toBeVisible({
      timeout: 15_000,
    });

    await box.fill("add a logout button");
    await chat.getByRole("button", { name: "Send now" }).click();
    await expect(log.locator(".line.you").last()).toContainText("add a logout button", {
      timeout: 30_000,
    });
    // The turn read the queued message: the fake CLI echoes the prompt it got.
    await expect(log.locator(".line.agent").last()).toContainText("[from user]: use the v2 API", {
      timeout: 60_000,
    });
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
