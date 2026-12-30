// Every screen of the app under axe-core, in light and dark with two accents, and walked through
// with Tab (axe.ts). The chat runs on the test suite's fake Claude CLI (services/agentd/tests/
// fakecli) and its pull request comes from recorded GitHub responses.

import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

import { expect, test } from "@playwright/test";

import { checkScreen, walk } from "./axe";
import { fakeClaude, freePort, inTurns, launch, openFolder, repo, startChat } from "./helpers";

const RECORDED = resolve(__dirname, "../tests/fixtures/forge/github.json");

const ISSUE = `---
title: Fix the login
status: Ready
labels: [bug]
created: 2026-12-01T09:00:00.000Z
updated: 2026-12-01T09:00:00.000Z
---
Signing in fails after a password reset.
`;

const SKILL = `---
name: deploy
description: Ships it.
---
# Deploy

1. Run \`pnpm ship\`

| Don't | Because |
|---|---|
| Skip the tests | They find bugs |

\`\`\`sh
pnpm ship
\`\`\`
`;

const MEMORY = `## use-pnpm: Install with pnpm
- type: decision
- scope: learned
- source: "no, use pnpm"
- origin: chat
- created: 2026-12-01
- last_validated: 2026-12-01
- status: active

The lockfile is pnpm's, so npm would write a second one.
`;

test("every screen passes axe in both themes and shows the focus", async () => {
  // A cold service start (up to a minute), four turns of the fake CLI and every screen four times:
  // close to 7 minutes in CI.
  test.setTimeout(600_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "desktop-e2e-")));
  const bin = fakeClaude(dir);
  const path = repo(dir);
  execFileSync("git", ["remote", "add", "origin", "git@github.com:my-org/my-app.git"], {
    cwd: path,
  });
  mkdirSync(join(path, ".agents", "issues"), { recursive: true });
  writeFileSync(join(path, ".agents", "issues", "T-1-fix-the-login.md"), ISSUE);
  mkdirSync(join(path, ".knowledge", "learned"), { recursive: true });
  writeFileSync(join(path, ".knowledge", "learned", "tools.md"), MEMORY);
  mkdirSync(join(path, ".claude", "skills", "deploy"), { recursive: true });
  writeFileSync(join(path, ".claude", "skills", "deploy", "SKILL.md"), SKILL);
  writeFileSync(join(path, "notes.md"), "The first note.");
  const recordings = join(dir, "forge.json");
  writeFileSync(recordings, "{}");
  const web = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<!doctype html><title>my-app</title><p>my-app</p>");
  });
  const webPort = await freePort();
  await new Promise<void>((done) => web.listen(webPort, "127.0.0.1", done));
  const port = await freePort();
  const app = await launch(join(dir, "home"), port, {
    PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    FAKE_CLAUDE_LOG: join(dir, "fake-claude.jsonl"),
    OPENFLEET_FORGE_RECORDINGS: recordings,
  });
  const problems: string[] = [];
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });
    /** Both checks of what the window shows. */
    const check = async (screen: string) => {
      await test.step(screen, async () => {
        await checkScreen(app, page, screen, problems);
        const stops = await walk(page, screen, problems);
        if (process.env.A11Y_STOPS) console.log(screen, stops);
        expect(stops.length, `${screen}: Tab reaches its controls`).toBeGreaterThan(0);
      });
    };
    const tab = (name: string | RegExp) => page.getByRole("tab", { name }).click({ timeout: 15_000 });
    const panel = (name: string) => page.getByRole("tabpanel", { name });
    const view = async (name: string) => {
      await page
        .getByRole("navigation", { name: "Views" })
        .getByRole("button", { name, exact: true })
        .click();
      return page.getByRole("main", { name });
    };

    await check("Welcome");
    await openFolder(app, page, path);

    await page.getByRole("button", { name: "New chat" }).click({ timeout: 15_000 });
    await expect(page.getByRole("form", { name: "New chat" })).toBeVisible();
    await check("New chat");
    await page.getByRole("button", { name: /^Runs with: / }).click();
    await expect(page.getByRole("dialog", { name: "Chat settings" })).toBeVisible();
    await checkScreen(app, page, "New chat's settings", problems); // no walk: Tab leaves it
    await page.keyboard.press("Escape");

    await startChat(page, "PLAN fix the login redirect");
    await page.getByRole("tab", { name: "Plan", exact: true }).click({ timeout: 30_000 });
    await expect(panel("Plan").getByRole("heading", { level: 2 })).toHaveText(
      "Plan: fix the login",
      { timeout: 60_000 },
    );
    await check("Plan");

    await page.getByRole("button", { name: /^Inbox/ }).click();
    const inbox = page.getByRole("dialog", { name: "Inbox" });
    await expect(inbox.getByRole("listitem").first()).toBeVisible({ timeout: 30_000 });
    await check("Inbox");
    await page.getByRole("button", { name: /^Inbox/ }).focus(); // Escape is heard in its corner
    await page.keyboard.press("Escape");
    await expect(inbox).toBeHidden();

    await page.getByRole("button", { name: "Approve plan" }).click();
    await tab("Chat");
    const chat = panel("Chat");
    const log = chat.getByRole("list", { name: "Conversation" });
    await expect(log.locator(".line.you").last()).toContainText("Your plan was approved", {
      timeout: 60_000,
    });
    const task = 'WRITE src/login.ts "export const login = 1;\\n"\nRUN echo checked\nbuild the form';
    const spawn = { task, name: "login", owned_paths: "src/" };
    await chat
      .getByRole("textbox", { name: /^Message to/ })
      .fill(`CALL spawn_agent ${JSON.stringify(spawn)}`);
    await chat.getByRole("button", { name: "Send now" }).click();
    await inTurns(log, log.locator(".line.edit"));
    await expect(log.locator(".line.edit")).toContainText("src/login.ts", { timeout: 60_000 });
    await inTurns(log, log.locator(".line.commands"));
    await expect(log.locator(".line.commands")).toBeVisible({ timeout: 30_000 });
    await check("Chat");

    const sidebar = page.getByRole("region", { name: "Chats", exact: true });
    // A chat that changes state moves to another list, which closes its menu: let it finish, and
    // open the menu again if a late turn moved it all the same.
    await expect(
      sidebar.getByRole("list", { name: "In review" }).getByRole("listitem").first(),
    ).toBeVisible({ timeout: 60_000 });
    const actions = sidebar.getByRole("button", { name: /^Actions for/ }).first();
    const rename = page.getByRole("menuitem", { name: "Rename" });
    const openMenu = async () => {
      if (!(await rename.isVisible())) await actions.click({ timeout: 5_000 });
      await expect(rename).toBeVisible({ timeout: 5_000 });
    };
    await expect(openMenu).toPass({ timeout: 30_000 });
    await checkScreen(app, page, "A chat's menu", problems); // no walk: Tab closes it
    await expect(async () => {
      await openMenu();
      await rename.click({ timeout: 5_000 });
    }).toPass({ timeout: 30_000 });
    await expect(page.getByRole("dialog")).toBeVisible();
    await check("Rename a chat");
    await page.keyboard.press("Escape");
    await sidebar.getByRole("button", { name: /^Archive/ }).click();
    await sidebar.getByRole("searchbox", { name: "Search chats" }).fill("login");
    await expect(sidebar.getByRole("list", { name: "Search results" })).toBeVisible({
      timeout: 15_000,
    });
    await check("Search chats");
    await sidebar.getByRole("button", { name: /^Archive/ }).click();

    await tab(/^Team/);
    await expect(panel("Team")).toBeVisible();
    await check("Team");
    const agentActions = panel("Team").getByRole("button", { name: /^Actions for/ }).first();
    await agentActions.click();
    await expect(page.getByRole("menuitem", { name: "Take over" })).toBeVisible();
    await checkScreen(app, page, "An agent's menu", problems); // no walk: Tab closes it
    await page.getByRole("menuitem", { name: "Change model" }).click();
    await expect(panel("Team").getByRole("form", { name: /^Model of/ })).toBeVisible();
    await check("An agent's model");
    await panel("Team").getByRole("button", { name: "Cancel" }).click();

    await tab(/^Changes/);
    await expect(panel("Changes").getByRole("table")).toBeVisible({ timeout: 30_000 });
    await check("Changes");

    await tab("Terminal");
    await expect(panel("Terminal")).toBeVisible();
    await check("Terminal, none open");
    await panel("Terminal").getByRole("button", { name: "Open a terminal" }).click();
    await expect(page.getByTestId("terminal-view")).toBeVisible({ timeout: 15_000 });
    await checkScreen(app, page, "Terminal", problems); // no walk: Tab is the shell's

    const reply = await fetch(`http://127.0.0.1:${port}/api/projects/my-app/chats`);
    const { chats } = (await reply.json()) as { chats: { branch: string }[] };
    const recorded = JSON.parse(readFileSync(RECORDED, "utf8")) as Record<string, unknown>;
    const named = JSON.stringify(recorded.openPull).replaceAll("feat/dark-theme", chats[0].branch);
    writeFileSync(recordings, `{"github": ${named}}`);
    await tab("Pull request");
    await expect(panel("Pull request").getByText("feat: dark theme")).toBeVisible({
      timeout: 30_000,
    });
    await check("Pull request");

    // Preview has nothing to show yet, so it is among the tabs to add.
    await page.getByRole("button", { name: "Add a tab" }).click();
    await expect(page.getByRole("menuitem", { name: "Preview" })).toBeVisible();
    await checkScreen(app, page, "Add a tab", problems); // no walk: Tab closes it
    await page.keyboard.press("Escape");
    // Its tab comes by itself with the page.
    await page.evaluate(
      ([worktree, url]) => window.openfleet.preview.open(worktree, url),
      [path, `http://127.0.0.1:${webPort}/`] as const,
    );
    await tab("Preview");
    await expect(panel("Preview")).toBeVisible();
    await check("Preview");

    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await page.keyboard.type("notes");
    await expect(palette.getByRole("option").first()).toHaveText("notes.md");
    await check("Command palette");
    await palette.getByRole("option").first().click();
    await expect(panel("notes.md")).toBeVisible();
    await check("File");

    writeFileSync(join(path, "draft.txt"), "one\ntwo\n");
    const source = await view("Source control");
    const draft = source.getByRole("button", { name: "draft.txt", exact: true });
    await expect(draft).toBeVisible({ timeout: 30_000 });
    await check("Source control");
    await source.getByRole("button", { name: "History", exact: true }).click();
    await source.getByRole("list", { name: "Commits" }).getByRole("button").first().click();
    await expect(source.getByRole("list", { name: "Files changed" })).toBeVisible();
    await check("Source control's history");
    await source.getByRole("button", { name: "Changes", exact: true }).click();
    await draft.click();
    await expect(source.locator(".counts")).toHaveText("+2 −0", { timeout: 15_000 });
    await check("Source control's diff");

    const issues = await view("Issues");
    await issues.getByRole("button", { name: /T-1.*Fix the login/ }).click({ timeout: 30_000 });
    await expect(issues.getByRole("region", { name: "T-1 Fix the login" })).toBeVisible();
    await check("Issues");
    await issues.getByRole("button", { name: "Board", exact: true }).click();
    await check("Board");
    await issues.getByRole("button", { name: "Columns and statuses" }).click();
    await expect(page.getByRole("dialog", { name: "Columns and statuses" })).toBeVisible();
    await check("Columns and statuses");
    await page.keyboard.press("Escape");

    const memory = await view("Memory");
    await memory.getByRole("button", { name: /Install with pnpm/ }).click({ timeout: 15_000 });
    await check("Memory");

    const workflows = await view("Workflows");
    const standard = workflows.getByRole("button", { name: "Default", exact: true });
    await expect(standard).toBeVisible({ timeout: 15_000 });
    await check("Workflows");
    await workflows.getByRole("button", { name: "Roles", exact: true }).click();
    await expect(workflows.getByRole("form", { name: "lead" })).toBeVisible();
    await check("Roles");
    await workflows.getByRole("button", { name: "Skills", exact: true }).click();
    await workflows.getByRole("button", { name: /^Tools/ }).click();
    await expect(workflows.getByRole("region", { name: "Tools: Claude Code" })).toBeVisible();
    await check("Skills and tools");
    await workflows.getByRole("button", { name: /^Skills/ }).last().click();
    await workflows.getByRole("button", { name: /^deploy/ }).click();
    await check("A skill");
    await workflows.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(workflows.getByRole("toolbar", { name: "Formatting" })).toBeVisible();
    await page.mouse.move(0, 0); // off Save, which is where Edit was
    await check("A skill's editor");
    await workflows.getByRole("button", { name: "Cancel" }).click();
    await workflows.getByRole("tab", { name: "Workflows" }).click();
    await standard.click();
    await check("Workflow editor");
    await workflows.getByLabel("Workflow canvas").getByText("Build", { exact: true }).click();
    await workflows.getByRole("button", { name: "Sub-agents", exact: true }).click();
    await workflows.getByText("Instructions and more").click();
    await expect(workflows.getByLabel("Step name")).toBeVisible();
    await check("Workflow editor: a step");
    await workflows.getByRole("button", { name: "YAML", exact: true }).click();
    await check("Workflow editor: YAML");
    await workflows.getByRole("button", { name: "Try on an issue" }).click();
    await expect(page.getByRole("dialog", { name: "Try on an issue" })).toBeVisible();
    await check("Try on an issue");
    await page.keyboard.press("Escape");

    await view("Usage");
    await check("Usage");

    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "Settings" });
    for (const section of [
      "Automation",
      "General",
      "Appearance",
      "Agents and models",
      "Automation defaults",
      "Workflows",
      "Chats",
      "Git and GitHub",
      "Notifications",
      "Keyboard",
      "Usage and limits",
      "Advanced",
    ]) {
      await settings.getByRole("button", { name: section, exact: true }).click();
      await check(`Settings: ${section}`);
    }
  } finally {
    // Also when a step fails: what was found until then.
    if (problems.length > 0) console.log(problems.join("\n"));
    await app.close();
    web.close();
    rmSync(dir, { recursive: true, force: true });
  }
  expect(problems).toEqual([]);
});
