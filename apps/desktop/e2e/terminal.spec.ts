// A shell in an agent's worktree, opened from the agent's card, whose output survives a reload of
// the window (the terminal lives in the main process); and a take-over of the agent's
// conversation, during which its turns wait.

import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { expect, test } from "@playwright/test";

import { fakeClaude, freePort, launch, openFolder, outsideRow, repo } from "./helpers";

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

    // Starting an agent is not this test's: the service's route.
    const base = `http://127.0.0.1:${port}`;
    const post = (route: string, body: unknown) =>
      fetch(`${base}${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: base },
        body: JSON.stringify(body),
      });
    await openFolder(app, page, path);
    const spawned = await post("/api/agents", { project: "my-app", task: "hello", name: "builder" });
    expect(spawned.status, await spawned.clone().text()).toBe(200);

    await outsideRow(page, "builder").getByRole("button").click({ timeout: 15_000 });
    await page.getByRole("button", { name: "Actions for builder" }).click({ timeout: 15_000 });
    await page.getByRole("menuitem", { name: "Open terminal" }).click();

    // Open terminal waits for the worktree, which the new agent may not have yet.
    const terminals = page.getByRole("tabpanel", { name: "Terminal" });
    await expect(terminals.getByRole("tab", { name: "sh", exact: true })).toBeVisible({ timeout: 15_000 });
    const view = page.getByTestId("terminal-view");
    await view.click();
    await page.keyboard.type("echo cwd=$(pwd)\n");
    const worktree = join(home, "worktrees", "my-app");
    await expect(view).toContainText(`cwd=${worktree}`, { timeout: 15_000 });

    await page.reload();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 30_000,
    });
    // The Terminal tab is in front again from the saved layout, with what it showed, once the
    // agent's chat is open: its terminals are the chat's.
    await outsideRow(page, "builder").getByRole("button").click({ timeout: 15_000 });
    await page.getByRole("tab", { name: "Terminal", exact: true }).click();
    await expect(page.getByTestId("terminal-view")).toContainText(`cwd=${worktree}`);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("takes an agent over and hands it back, with no lost or duplicate turn", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "desktop-e2e-")));
  const home = join(dir, "home");
  const log = join(dir, "fake-claude.jsonl");
  const bin = fakeClaude(dir);
  const path = repo(dir);
  const port = await freePort();
  const app = await launch(home, port, {
    PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    FAKE_CLAUDE_LOG: log,
  });
  const prompts = (text: string) =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .filter((line) => ((JSON.parse(line) as { prompt?: string }).prompt ?? "").includes(text))
          .length
      : 0;
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });
    const base = `http://127.0.0.1:${port}`;
    const post = (route: string, body: unknown) =>
      fetch(`${base}${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: base },
        body: JSON.stringify(body),
      });
    await openFolder(app, page, path);
    const spawned = await post("/api/agents", { project: "my-app", task: "hello", name: "builder" });
    const { agent_id: id } = (await spawned.json()) as { agent_id: string };

    // Its first turn gives it a session to continue.
    const row = outsideRow(page, "builder");
    await expect(row.getByTestId("status")).toHaveAttribute("data-status", "done", {
      timeout: 60_000,
    });

    await row.getByRole("button").click();
    await page.getByRole("button", { name: "Actions for builder" }).click({ timeout: 15_000 });
    await page.getByRole("menuitem", { name: "Take over" }).click();
    const tab = page.getByRole("tab", { name: "builder (take-over)" });
    await expect(tab).toBeVisible();
    const view = page.getByTestId("terminal-view");
    await expect(view).toContainText("interactive session", { timeout: 15_000 });
    await expect(row.getByText("Taken over")).toBeVisible();

    // A message sent meanwhile waits for the hand-back.
    expect((await post(`/api/agents/${id}/messages`, { message: "again please" })).status).toBe(200);
    await view.click();
    await page.keyboard.type("hello there\n");
    await expect(view).toContainText("you said: hello there");
    await page.waitForTimeout(3000);
    expect(prompts("again please")).toBe(0);
    await expect(row.getByTestId("status")).toHaveAttribute("data-status", "waiting");

    await page.getByRole("button", { name: "Hand back" }).click();
    await expect(page.getByRole("tab", { name: /builder \(take-over\)\s*\(exited\)/ })).toBeVisible();
    await expect(row.getByText("Taken over")).toBeHidden({ timeout: 15_000 });
    await expect(row.getByTestId("status")).toHaveAttribute("data-status", "done", {
      timeout: 60_000,
    });
    expect(prompts("again please")).toBe(1);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runs the project's commands once they are confirmed, each with its port", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "desktop-e2e-")));
  const home = join(dir, "home");
  const bin = fakeClaude(dir);
  const path = repo(dir);
  const port = await freePort();
  // A server that is a child of what the shell runs, as a script's is.
  writeFileSync(
    join(path, "Procfile"),
    `web: echo starting && "${process.execPath}" -e 'require("http").createServer((_, r) => r.end("hi")).listen(process.env.PORT, "127.0.0.1", () => console.log("up on " + process.env.PORT))'\n`,
  );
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
    const base = `http://127.0.0.1:${port}`;
    await openFolder(app, page, path);
    const spawned = await fetch(`${base}/api/agents`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify({ project: "my-app", task: "hello", name: "builder" }),
    });
    expect(spawned.status, await spawned.clone().text()).toBe(200);
    await outsideRow(page, "builder").getByRole("button").click({ timeout: 15_000 });
    await page.getByRole("tab", { name: "Terminal", exact: true }).click();

    await page.getByRole("button", { name: "Run commands" }).click();
    await page.getByRole("button", { name: "Confirm and run" }).click();
    const pane = page.getByRole("region", { name: "my-app" });
    await expect(pane.getByTestId("terminal-view")).toContainText("up on ", { timeout: 30_000 });
    // The service finds the server and says which command it is.
    const badge = pane.getByRole("button", { name: /^:\d+$/ });
    await expect(badge).toBeVisible({ timeout: 30_000 });
    const served = Number((await badge.textContent())!.slice(1));
    const answers = () => fetch(`http://127.0.0.1:${served}`).then((r) => r.text(), () => null);
    expect(await answers()).toBe("hi");

    // Restarted, it has the same port: the one before had ended.
    await pane.getByRole("button", { name: "Restart" }).click();
    await expect(pane.getByRole("button", { name: "Restart" })).toBeEnabled({ timeout: 15_000 });
    await expect(pane.getByTestId("terminal-view")).toContainText(`up on ${served}`, { timeout: 15_000 });
    await expect.poll(answers).toBe("hi");

    await page.getByRole("tab", { name: /Run commands/ }).hover();
    await page.getByRole("button", { name: "Stop the run commands" }).click();
    await expect(page.getByRole("button", { name: "Run", exact: true })).toBeVisible();
    await expect.poll(answers, { timeout: 15_000 }).toBeNull();
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
