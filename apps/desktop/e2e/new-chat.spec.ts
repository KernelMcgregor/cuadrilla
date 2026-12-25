// New chat, against the test suite's fake Claude CLI (services/agentd/tests/fakecli): the folder
// opens on the composer, a workflow and another branch are picked, and Send starts a chat that opens at
// once, lists in the sidebar and gets the lead's reply.

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { expect, test } from "@playwright/test";

import { fakeClaude, freePort, launch, openFolder, repo } from "./helpers";

test("starts a chat from New chat with a workflow and a branch, and opens it", async () => {
  // A cold service start (up to a minute) and one turn of the fake CLI.
  test.setTimeout(150_000);
  const dir = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const home = join(dir, "home");
  const bin = fakeClaude(dir);
  const path = repo(dir);
  execFileSync("git", ["branch", "release"], { cwd: path });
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
    const chats = page.getByRole("region", { name: "Chats", exact: true });
    await expect(chats.getByRole("button", { name: "New chat" })).toBeEnabled({ timeout: 15_000 });

    const main = page.getByRole("main", { name: "New chat" });
    const heading = main.getByRole("heading", { name: "What should we work on in my-app?" });
    await expect(heading).toBeVisible();
    const composer = main.getByRole("form", { name: "New chat" });
    await composer.getByRole("button", { name: /^Runs with: .*Auto$/ }).click();
    const settings = page.getByRole("dialog", { name: "Chat settings" });
    await settings.getByRole("button", { name: /^Workflow/ }).click();
    // A long list scrolls in the panel; the page never does.
    const overflow = await page
      .locator(".new-chat-screen")
      .evaluate((screen) => screen.scrollHeight - screen.clientHeight);
    expect(overflow).toBeLessThanOrEqual(0);
    await settings.getByRole("menuitemradio", { name: "Solo" }).click();
    await settings.getByRole("button", { name: /^Branch/ }).click();
    await settings.getByRole("menuitemradio", { name: "release" }).click({ timeout: 15_000 });
    await expect(settings.getByRole("button", { name: /^Branch/ })).toContainText("from release");
    await composer.getByRole("textbox", { name: "Message" }).fill("build the login form");
    await composer.getByRole("button", { name: "Send" }).click();

    // The chat opens at once, with your message, and lists in the sidebar.
    await expect(main).toBeHidden({ timeout: 15_000 });
    const chat = page.getByRole("tabpanel", { name: "Chat" });
    const log = chat.getByRole("list", { name: "Conversation" });
    await expect(log.locator(".line.you").first()).toContainText("build the login form", {
      timeout: 15_000,
    });
    const row = chats.getByRole("listitem").filter({ hasText: "build the login form" });
    await expect(row).toBeVisible();
    // The fake CLI answers `done: <prompt>` when the turn ends.
    await expect(log.locator(".line.agent")).toContainText("done:", { timeout: 60_000 });

    const reply = await fetch(`http://127.0.0.1:${port}/api/projects/my-app/chats`);
    const listed = (await reply.json()) as { chats: { title: string; workflow: string }[] };
    expect(listed.chats.map(({ title, workflow }) => [title, workflow])).toEqual([
      ["build the login form", "solo"],
    ]);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
