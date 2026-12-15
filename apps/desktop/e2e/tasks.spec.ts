// A task from the New task dialog, run by the real service against the test suite's fake
// Claude CLI (services/agentd/tests/fakecli), watched in the Tasks panel's tree and counted in
// the Token ledger panel.

import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

import { expect, test } from "@playwright/test";

import { freePort, launch } from "./helpers";

const AGENTD = resolve(__dirname, "../../../services/agentd");
const ENGINE = join(AGENTD, "tests/fakecli/engine.py");
const PYTHON = join(AGENTD, ".venv/bin/python");

/** A `claude` that answers the availability check itself and runs every other call (a turn,
 *  the model list) through the fake CLI's engine. */
function fakeClaude(dir: string): string {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const script = [
    "#!/bin/sh",
    'if [ "$1" = "--version" ]; then echo "2.1.0 (Claude Code)"; exit 0; fi',
    `exec "${PYTHON}" "${ENGINE}" claude "$@"`,
    "",
  ].join("\n");
  writeFileSync(join(bin, "claude"), script);
  chmodSync(join(bin, "claude"), 0o755);
  return bin;
}

/** A repo with one commit on `main`, for the task's worktree to branch from. */
function repo(dir: string): string {
  const path = join(dir, "my-app");
  mkdirSync(path);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: path,
    });
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "start");
  return path;
}

test("creates a task against the fake CLI and watches it run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const home = join(dir, "home");
  const log = join(dir, "fake-claude.jsonl");
  const bin = fakeClaude(dir);
  const path = repo(dir);
  const port = await freePort();
  const app = await launch(home, port, {
    PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    FAKE_CLAUDE_LOG: log,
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
    await expect(dialog.getByLabel("Base branch")).toHaveValue("main");
    await dialog.getByLabel("Task").fill("SLEEP 3 TOKENS 100000 build the login form");
    await dialog.getByRole("button", { name: "Start task" }).click();
    await expect(dialog).toBeHidden();

    const lead = tasks.getByRole("listitem", { name: "lead" });
    const status = lead.getByTestId("status");
    await expect(status).toHaveAttribute("data-status", "running", { timeout: 30_000 });
    await expect(status).toHaveAttribute("data-status", "done", { timeout: 60_000 });

    // The fake CLI ran the task's turn.
    const prompts = readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => (JSON.parse(line) as { prompt?: string }).prompt ?? "");
    expect(prompts.some((prompt) => prompt.includes("build the login form"))).toBe(true);

    // Its usage (TOKENS 100000: $1.00) reaches the ledger, under the task's lead.
    const ledger = page.getByRole("region", { name: "Token ledger" });
    const byTask = ledger.getByRole("table", { name: "Spend by task" });
    await expect(byTask.getByRole("row", { name: /^lead/ })).toContainText("$1.00", {
      timeout: 30_000,
    });
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
