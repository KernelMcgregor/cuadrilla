// The hands-on loop (#678), in the built app against the real service and the suite's fake Claude
// CLI: a change is ready, its Preview starts by itself, a comment changes the same branch and loads
// the page again, and nothing is committed or pushed before you do it.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { expect, test } from "@playwright/test";

import { fakeClaude, freePort, launch, openFolder, startChat, teamWorkflow } from "./helpers";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });

test("a change is ready to test, takes a comment, and ends with your OK", async () => {
  test.setTimeout(240_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "desktop-e2e-")));
  const bin = fakeClaude(dir);
  const folder = join(dir, "my-app");
  mkdirSync(folder);
  git(folder, "init", "-q", "-b", "main");
  git(folder, "config", "user.name", "t");
  git(folder, "config", "user.email", "t@example.com");
  teamWorkflow(folder);
  writeFileSync(join(folder, "index.html"), "<p>start</p>\n");
  git(folder, "add", ".");
  git(folder, "commit", "-q", "-m", "start");
  const port = await freePort();
  const app = await launch(join(dir, "home"), port, {
    PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    FAKE_CLAUDE_LOG: join(dir, "fake-claude.jsonl"),
  });
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });
    await openFolder(app, page, folder);
    const service = `http://127.0.0.1:${port}`;
    // The run commands are the owner's to confirm: the service wants the app's secret (#694).
    const owner = await app.evaluate(
      () => (globalThis as { openfleetOwnerSecret?: string }).openfleetOwnerSecret ?? "",
    );
    const post = async (path: string, body: object) => {
      const reply = await fetch(`${service}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: service, "x-openfleet-owner": owner },
        body: JSON.stringify(body),
      });
      expect(reply.status, await reply.clone().text()).toBeLessThan(300);
    };
    await post("/api/automation", { project: "my-app", preset: "hands-on", dials: { plan_first: "no" } });
    const command = "python3 -m http.server $PORT --bind 127.0.0.1";
    await post("/api/projects/my-app/run-commands", {
      commands: [{ repo: "", name: "web", command, port: null }],
    });
    const spawn = { task: 'WRITE index.html "<p>first</p>\\n"', name: "web", owned_paths: "index.html" };
    await startChat(page, `Say first\nCALL spawn_agent ${JSON.stringify(spawn)}`);

    // Nobody asked for the Preview.
    const bar = page.getByRole("region", { name: "Ready to test" });
    await expect(bar).toContainText(/web :\d+/, { timeout: 90_000 });
    const shown = () =>
      app.evaluate(async ({ webContents }) => {
        const site = webContents.getAllWebContents().find((c) => /^http:\/\/localhost:/.test(c.getURL()));
        return site ? ((await site.executeJavaScript("document.body.innerText")) as string).trim() : null;
      });
    await expect.poll(shown, { timeout: 60_000 }).toBe("first");
    await page.getByRole("tab", { name: "Preview" }).click();
    await expect(bar).toBeVisible();

    // A comment to the agent that owns the file, as Pick an element sends it.
    const state = (await (await fetch(`${service}/api/state`)).json()) as {
      projects: { agents: { id: string; name: string }[] }[];
    };
    const worker = state.projects[0].agents.find(({ name }) => name === "web")!;
    await post(`/api/agents/${worker.id}/messages`, { message: 'WRITE index.html "<p>second</p>\\n"' });
    await expect.poll(shown, { timeout: 90_000 }).toBe("second");

    await bar.getByRole("button", { name: "Looks good" }).click();
    await expect(page.getByRole("tab", { name: /^Changes/ })).toHaveAttribute("aria-selected", "true");
    await expect(bar).toHaveCount(0);
    const branch = git(folder, "for-each-ref", "--format=%(refname)", "refs/heads/orch/").trim();
    expect(git(folder, "rev-list", "--count", `main..${branch}`).trim()).toBe("0");
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
