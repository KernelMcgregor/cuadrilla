// History (ADR 0014): a chat run by the real service against the test suite's fake Claude CLI
// (services/agentd/tests/fakecli) is archived, found again by a word of its record in the Chats
// search, reopened and continued. The fake CLI has lost the session (FAKE_LOST_SESSION), so the
// follow-up goes on in a new one from a summary of the record, and the chat says so.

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
  openFolder,
  repo,
  startTask,
} from "./helpers";

test("finds an archived chat by its record, reopens it and continues it", async () => {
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
    FAKE_LOST_SESSION: "1",
  });
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });

    await openFolder(app, page, path);

    const chats = await chatList(page);
    await startTask(page, "build the zebra dashboard");

    const inReview = chats.getByRole("list", { name: "In review" });
    await expect(inReview.getByRole("listitem")).toContainText("Agent finished", {
      timeout: 60_000,
    });
    await inReview.getByRole("button", { name: /^Actions for/ }).click();
    await page.getByRole("menuitem", { name: "Archive" }).click();
    // The fake CLI leaves a file in the worktree, so archiving asks first.
    await page
      .getByRole("dialog", { name: "Archive chat?" })
      .getByRole("button", { name: "Archive anyway" })
      .click();
    await expect(inReview).toBeHidden();

    // The search finds it by a word of its record, archived as it is.
    await chats.getByRole("button", { name: "Archive 1" }).click();
    const search = chats.getByRole("searchbox", { name: "Search chats" });
    await search.fill("zebra");
    const results = chats.getByRole("list", { name: "Search results" });
    const found = results.getByRole("listitem");
    await expect(found).toHaveCount(1, { timeout: 15_000 });
    await expect(found).toContainText("Archived");
    await found.getByRole("button").first().click();

    const chat = page.getByRole("tabpanel", { name: "Chat" });
    const log = chat.getByRole("list", { name: "Conversation" });
    await expect(log.locator(".line.you").first()).toContainText("build the zebra dashboard", {
      timeout: 15_000,
    });
    await expect(log.locator(".line.agent").first()).toContainText("done:");

    // A follow-up continues it: the lost session gives way to a new one, from a summary.
    await chat.getByRole("textbox", { name: "Message to lead" }).fill("add a legend");
    await chat.getByRole("button", { name: "Send now" }).click();
    await inTurns(log, log.locator(".line.note"));
    await expect(log.locator(".line.note")).toContainText("no longer exists", { timeout: 60_000 });
    await expect(log.locator(".line.agent").last()).toContainText("add a legend", {
      timeout: 60_000,
    });

    // The message brought it back from the archive.
    await chats.getByRole("button", { name: /^Archive/ }).click();
    await expect(chats.getByRole("list", { name: /^(Working|In review)$/ })).toContainText(
      "build the zebra dashboard",
      { timeout: 15_000 },
    );
    await expect(chats.getByRole("button", { name: /^Archive \d/ })).toBeHidden();
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
