// A chat in the Chat tab, followed while its lead's turn runs against the test suite's fake
// Claude CLI (services/agentd/tests/fakecli): your message shows at once; the file the lead
// writes as an edit card, the command it runs folded to one line, what it does now and
// its reply when the turn ends. Then follow-ups: a queued message waits for the next turn, and
// Send now runs one that reads it.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  chatList,
  fakeClaude,
  freePort,
  inTurns,
  launch,
  openChat,
  openFolder,
  repo,
  startTask,
} from "./helpers";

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

    await chatList(page);
    // The fake CLI writes the file and runs the command, then sleeps before it answers.
    const task = [
      'WRITE src/login.ts "export const login = 1;\\n"',
      "RUN echo checked",
      "SLEEP 8 build the login form",
    ];
    await startTask(page, task.join("\n"));

    await openChat(page);

    const chat = page.getByRole("tabpanel", { name: "Chat" });
    const log = chat.getByRole("list", { name: "Conversation" });
    await expect(log.locator(".line.you").first()).toContainText("build the login form", {
      timeout: 15_000,
    });
    await inTurns(log, log.locator(".line.edit"));
    await expect(log.locator(".line.edit")).toContainText("Lead edited", {
      timeout: 30_000,
    });
    const commands = log.locator(".line.commands");
    await expect(commands).toContainText("Ran 1 command");
    await expect(commands.locator(".last")).toHaveText("echo");
    // The command as it ran is in the details.
    await commands.getByRole("button", { name: "Output of 1 command" }).click();
    await expect(commands.locator(".command")).toHaveText("$ echo checked");
    // What it does now, while it works; alone and with no checklist, it has no Progress panel.
    await expect(log.locator(".line.live")).toContainText("Working");
    // The fake CLI answers `done: <prompt>` when the turn ends.
    await expect(log.locator(".line.agent")).toContainText("done:", { timeout: 60_000 });

    const box = chat.getByRole("textbox", { name: "Message to lead" });
    await box.fill("use the v2 API");
    await chat.getByRole("button", { name: "Attach" }).click();
    await page.getByRole("menuitem", { name: "Queue for its next turn" }).click();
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
