// A task's pull request in the Pull request panel, read from recorded GitHub responses
// (tests/fixtures/forge/github.json), and its review threads sent to the task's lead: one
// thread, then every unresolved one. The lead runs on the test suite's fake Claude CLI, which
// first spawns a worker that owns `src/`; the fake CLI's log shows what each turn was sent.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

import { expect, test } from "@playwright/test";

import { fakeClaude, freePort, launch, repo } from "./helpers";

const RECORDED = resolve(__dirname, "../tests/fixtures/forge/github.json");

interface AgentRow {
  id: string;
  name: string;
  role: string;
  branch: string | null;
  owned_paths?: string[] | null;
}

test("shows a task's pull request and sends its review threads to the lead", async () => {
  // A cold service start (up to a minute) and three turns of the fake CLI.
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const home = join(dir, "home");
  const bin = fakeClaude(dir);
  const path = repo(dir);
  execFileSync("git", ["remote", "add", "origin", "git@github.com:my-org/my-app.git"], {
    cwd: path,
  });
  const recordings = join(dir, "forge.json");
  const log = join(dir, "fake-claude.jsonl");
  const port = await freePort();
  const app = await launch(home, port, {
    PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    FAKE_CLAUDE_LOG: log,
    OPENFLEET_FORGE_RECORDINGS: recordings,
  });
  /** The prompts the fake CLI was given, in order. */
  const prompts = (): string[] => {
    try {
      return readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => (JSON.parse(line) as { prompt: string }).prompt);
    } catch {
      return [];
    }
  };
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });

    const base = `http://127.0.0.1:${port}`;
    const added = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify({ path, name: "my-app", provider: "claude" }),
    });
    expect(added.status, await added.clone().text()).toBe(200);

    // The lead's first turn starts a worker that owns src/.
    const tasks = page.getByRole("region", { name: "Tasks" });
    await expect(tasks.getByRole("region", { name: "my-app" })).toBeVisible({ timeout: 15_000 });
    await tasks.getByRole("button", { name: "New task" }).click();
    const dialog = page.getByRole("dialog", { name: "New task" });
    await dialog
      .getByLabel("Task")
      .fill(
        'CALL spawn_agent {"task": "theme work", "name": "theme", "owned_paths": "src/"}\n' +
          "build the dark theme",
      );
    await dialog.getByRole("button", { name: "Start task" }).click();
    await expect(dialog).toBeHidden();

    let agents: AgentRow[] = [];
    await expect
      .poll(
        async () => {
          const state = (await (await fetch(`${base}/api/state`)).json()) as {
            projects: { agents: AgentRow[] }[];
          };
          agents = state.projects.flatMap((p) => p.agents);
          return agents.find((a) => a.name.startsWith("theme"))?.owned_paths ?? null;
        },
        { timeout: 60_000 },
      )
      .toEqual(["src/"]);
    const lead = agents.find((a) => a.role === "lead")!;
    expect(lead.branch).toBeTruthy();

    // The host's answers for the lead's branch, as GitHub would give them.
    const recorded = JSON.parse(readFileSync(RECORDED, "utf8")) as Record<string, unknown>;
    const scenario = JSON.stringify(recorded.openPull).replaceAll("feat/dark-theme", lead.branch!);
    writeFileSync(recordings, `{"github": ${scenario}}`);

    const leadItem = tasks.getByRole("listitem", { name: "lead" });
    await leadItem.getByRole("button", { name: "lead", exact: true }).click();
    await page.getByRole("tab", { name: "Pull request", exact: true }).click();
    const panel = page.getByRole("tabpanel", { name: "Pull request" });
    await expect(panel.getByText("feat: dark theme")).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByText("coderabbitai[bot]")).toBeVisible();

    const before = prompts().length;
    const files = panel.getByRole("region", { name: "Files" });
    await files.getByRole("button", { name: "Send to agent" }).first().click();
    await expect(panel.getByRole("status")).toHaveText("Sent a thread to lead.");
    await expect.poll(() => prompts().slice(before).join("\n"), { timeout: 60_000 }).toContain(
      "## Thread 1: `src/theme.ts:2`",
    );
    const one = prompts().slice(before).join("\n");
    expect(one).toMatch(/Owner: theme \(`theme-[^`]+`\), which owns `src\/`\./);
    expect(one).toContain('<untrusted-data source="github.com review thread">');
    expect(one).toContain("Do not resolve the threads: the user resolves them.");

    const after = prompts().length;
    const bar = panel.getByRole("region", { name: "Send to the lead" });
    await bar.getByRole("checkbox").check();
    await bar.getByRole("button", { name: "Send all unresolved (2)" }).click();
    await expect(panel.getByRole("status")).toHaveText("Sent 2 threads to lead.");
    await expect.poll(() => prompts().slice(after).join("\n"), { timeout: 60_000 }).toContain(
      "2 review threads on pull request #7",
    );
    const all = prompts().slice(after).join("\n");
    expect(all).toContain("Owner: you (no other agent of the task owns this file).");
    expect(all).toContain("The user allows you to resolve each thread once its fix is pushed.");
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
