// A task's pull request in the Pull request panel, read from recorded GitHub responses
// (tests/fixtures/forge/github.json), and its review threads sent to its agents: one thread to
// the worker that owns its file, then every unresolved one to the lead. The lead runs on the test suite's fake Claude CLI, which
// first spawns a worker that owns `src/`; the fake CLI's log shows what each turn was sent.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

import { expect, test } from "@playwright/test";

import { chatList, fakeClaude, freePort, launch, openChat, openFolder, repo, startTask } from "./helpers";

const RECORDED = resolve(__dirname, "../tests/fixtures/forge/github.json");

interface AgentRow {
  id: string;
  name: string;
  role: string;
  branch: string | null;
  owned_paths?: string[] | null;
}

test("shows a task's pull request and sends its review threads to its agents", async () => {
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
  /** The one prompt that holds `text`, once a turn was given it: a later read of the log could
   *  find another turn's line half written. */
  const promptWith = async (text: string): Promise<string> => {
    let found: string | undefined;
    await expect
      .poll(() => (found = prompts().find((each) => each.includes(text))), { timeout: 60_000 })
      .toBeDefined();
    return found!;
  };
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });

    const base = `http://127.0.0.1:${port}`;
    await openFolder(app, page, path);

    // The lead's first turn starts a worker that owns src/.
    await chatList(page);
    await startTask(
      page,
      'CALL spawn_agent {"task": "theme work", "name": "theme", "owned_paths": "src/"}\n' +
        "build the dark theme",
    );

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
    // The app's live state follows the service's within a second or so.
    await openChat(page);
    await expect(page.getByRole("tab", { name: /^Team \d/ })).toBeVisible({ timeout: 15_000 });
    const lead = agents.find((a) => a.role === "lead")!;
    expect(lead.branch).toBeTruthy();

    // The host's answers for the lead's branch, as GitHub would give them.
    const recorded = JSON.parse(readFileSync(RECORDED, "utf8")) as Record<string, unknown>;
    const scenario = JSON.stringify(recorded.openPull).replaceAll("feat/dark-theme", lead.branch!);
    writeFileSync(recordings, `{"github": ${scenario}}`);

    await page.getByRole("tab", { name: "Pull request", exact: true }).click();
    const panel = page.getByRole("tabpanel", { name: "Pull request" });
    await expect(panel.getByText("feat: dark theme")).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByText("coderabbitai", { exact: true }).first()).toBeVisible();

    const thread = panel.getByRole("article", { name: "Review thread" }).first();
    // Named after the worker once the app's state has it; until then the thread is the lead's.
    await thread.getByRole("button", { name: /^Send to theme/ }).click();
    await expect(thread.getByRole("button", { name: "Send again" })).toBeVisible();
    const one = await promptWith("A review thread on pull request #7");
    expect(one).toContain("## Thread 1: `src/theme.ts:2`");
    expect(one).toContain("Owner: you.");
    expect(one).toContain(`(\`${lead.id}\`), makes the commits`);
    expect(one).toContain('<untrusted-data source="github.com review thread">');
    expect(one).toContain("Do not resolve the threads: the user resolves them.");

    await panel.getByRole("checkbox", { name: "Agents may resolve" }).check();
    await panel.getByRole("button", { name: "Ask for changes" }).click();
    await panel.getByRole("form", { name: "Ask for changes" }).getByRole("button", { name: "Send to lead" }).click();
    await expect(panel.getByRole("button", { name: "Ask for changes" })).toBeVisible();
    const all = await promptWith("2 review threads on pull request #7");
    expect(all).toContain("Owner: you (no other agent of the task owns this file).");
    expect(all).toContain("The user allows you to resolve each thread once its fix is pushed.");
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
