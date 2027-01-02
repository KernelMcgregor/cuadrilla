// The whole path of M8, from the app alone, against the test suite's fake Claude CLI
// (services/agentd/tests/fakecli) and recorded GitHub responses: open a folder, start a chat,
// review its plan, follow the work, see its changes and open its pull request. Then the same
// window's second folder, without Git: a chat works on a copy, a file is undone and put back,
// and the changes are applied to the folder.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

import { expect, test } from "@playwright/test";

import {
  fakeClaude,
  freePort,
  inTurns,
  launch,
  openFolder,
  repo,
  startChat,
  stubPicker,
  teamWorkflow,
} from "./helpers";

const RECORDED = resolve(__dirname, "../tests/fixtures/forge/github.json");

test("goes from a folder to a pull request, and works without Git", async () => {
  // A cold service start (up to a minute) and six turns of the fake CLI.
  test.setTimeout(300_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "desktop-e2e-")));
  const bin = fakeClaude(dir);
  const path = repo(dir);
  execFileSync("git", ["remote", "add", "origin", "git@github.com:my-org/my-app.git"], {
    cwd: path,
  });
  const notes = join(dir, "notes");
  mkdirSync(notes);
  writeFileSync(join(notes, "todo.md"), "buy milk\n");
  teamWorkflow(notes);
  const recordings = join(dir, "forge.json");
  writeFileSync(recordings, "{}");
  const port = await freePort();
  const app = await launch(join(dir, "home"), port, {
    PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    FAKE_CLAUDE_LOG: join(dir, "fake-claude.jsonl"),
    OPENFLEET_FORGE_RECORDINGS: recordings,
  });
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });

    await test.step("open a folder and start a chat", async () => {
      await openFolder(app, page, path);
      await startChat(page, "PLAN fix the login redirect");
    });

    await test.step("review its plan", async () => {
      await page.getByRole("tab", { name: "Plan", exact: true }).click({ timeout: 15_000 });
      const review = page.getByRole("tabpanel", { name: "Plan", exact: true });
      await expect(review.getByRole("heading", { level: 2 })).toHaveText("Plan: fix the login", {
        timeout: 60_000,
      });
      await page.getByRole("button", { name: "Approve plan" }).click();
      await expect(review.getByText("Closed", { exact: true })).toBeVisible({ timeout: 60_000 });
    });

    const chat = page.getByRole("tabpanel", { name: "Chat" });
    const log = chat.getByRole("list", { name: "Conversation" });
    await test.step("follow the work", async () => {
      await page.getByRole("tab", { name: "Chat", exact: true }).click();
      await expect(log.locator(".line.you").last()).toContainText("Your plan was approved", {
        timeout: 60_000,
      });
      // The fake lead starts no worker of its own accord: told to, as a model would decide it.
      const task = 'WRITE src/login.ts "export const login = 1;\\n"\nbuild the login form';
      const spawn = { task, name: "login", owned_paths: "src/" };
      await chat
        .getByRole("textbox", { name: /^Message to/ })
        .fill(`CALL spawn_agent ${JSON.stringify(spawn)}`);
      await chat.getByRole("button", { name: "Send now" }).click();
      // In one wait: the worker's turn may end, and fold, between two.
      await inTurns(log, log.locator(".line.edit").filter({ hasText: "src/login.ts" }));
      // The worker; also the review agent, once it checks the work.
      await expect(page.getByRole("tab", { name: /^Team [23]$/ })).toBeVisible();
    });

    await test.step("see its changes", async () => {
      const changes = page.getByRole("tabpanel", { name: "Changes" });
      // The worker's turn may end, and fold, as it is clicked. On a loaded machine a click that
      // worked may still time out: the chat is then hidden, and there is nothing left to click.
      const file = log.getByRole("button", { name: "src/login.ts" });
      await expect(async () => {
        if (await changes.isVisible()) return;
        await inTurns(log, file, 5_000);
        await file.click({ timeout: 2_000 });
      }).toPass({ timeout: 60_000 });
      // With the branch's commits, which come from a route of their own; once the chat rests, what
      // is not committed, to choose from.
      const what = changes.getByText(/^1 file · \d+ commits? · not pushed$/);
      await expect(what.or(changes.getByText("1 of 1 file"))).toBeVisible({ timeout: 15_000 });
      await expect(changes.getByRole("table").first()).toContainText("export const login = 1;");
      await expect(page.getByRole("tab", { name: "Changes +1 −0" })).toBeVisible();
    });

    await test.step("open its pull request", async () => {
      const reply = await fetch(`http://127.0.0.1:${port}/api/projects/my-app/chats`);
      const { chats } = (await reply.json()) as { chats: { branch: string }[] };
      // The host's answers for the chat's branch, as GitHub would give them.
      const recorded = JSON.parse(readFileSync(RECORDED, "utf8")) as Record<string, unknown>;
      const scenario = JSON.stringify(recorded.openPull);
      const named = scenario.replaceAll("feat/dark-theme", chats[0].branch);
      writeFileSync(recordings, `{"github": ${named}}`);
      await page.getByRole("tab", { name: "Pull request", exact: true }).click();
      const pull = page.getByRole("tabpanel", { name: "Pull request" });
      await expect(pull.getByText("feat: dark theme")).toBeVisible({ timeout: 30_000 });
      await expect(pull.getByRole("button", { name: "Ask for changes" })).toBeEnabled();
    });

    await test.step("work in a folder without Git", async () => {
      await stubPicker(app, notes);
      const opening = app.waitForEvent("window");
      await app.evaluate(({ Menu }) =>
        Menu.getApplicationMenu()!.getMenuItemById("open-folder")!.click(),
      );
      const second = await opening;
      await expect(second.getByRole("button", { name: "New chat" })).toBeEnabled({
        timeout: 60_000,
      });
      await startChat(second, 'WRITE todo.md "buy milk\\nbuy bread\\n"');
      await second.getByRole("tab", { name: /^Changes/ }).click();
      const changes = second.getByRole("tabpanel", { name: "Changes" });
      const diff = changes.getByRole("table", { name: "Changes to todo.md" });
      await expect(diff).toContainText("+buy bread", { timeout: 60_000 });
      await expect(second.getByRole("tab", { name: "Pull request" })).toHaveCount(0);
      // The folder itself is as it was.
      expect(readFileSync(join(notes, "todo.md"), "utf8")).toBe("buy milk\n");

      const none = changes.getByText("No changes against the folder.");
      await changes.getByRole("button", { name: "Undo changes" }).click();
      await expect(none).toBeVisible({ timeout: 30_000 });
      await changes.getByRole("button", { name: "Put todo.md back" }).click();
      await expect(diff).toContainText("+buy bread", { timeout: 30_000 });
      await changes.getByRole("button", { name: "Apply to folder" }).click();
      await expect(none).toBeVisible({ timeout: 30_000 });
      expect(readFileSync(join(notes, "todo.md"), "utf8")).toBe("buy milk\nbuy bread\n");
    });
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
