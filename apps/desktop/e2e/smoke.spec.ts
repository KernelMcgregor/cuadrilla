// The built app against the real Python service, in a temporary home on a free port.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import electronPath from "electron";

import type { ServiceStatus } from "../src/main/service";
import { freePort, launch, openFolder, repo } from "./helpers";

async function answers(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(1000) });
    return true;
  } catch {
    return false;
  }
}

const splitterOf = (page: Page) => page.getByRole("separator", { name: "Resize the sidebar" });

test("shows the service's health and restarts the service when it dies", async () => {
  const home = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const port = await freePort();
  const app = await launch(home, port);
  try {
    const page = await app.firstWindow();
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { seen: string[] }).seen = seen;
      window.openfleet.service.onStatus((status) => seen.push(status.state));
    });

    const state = page.getByTestId("service-state");
    await expect(state).toHaveAttribute("data-state", "running", { timeout: 60_000 });
    expect(await page.evaluate(() => window.openfleet.service.status())).toMatchObject({
      version: expect.stringMatching(/^\d/),
    });
    await expect(page.getByTitle(/started by this app$/)).toBeVisible();

    const first = await page.evaluate(() => window.openfleet.service.status());
    expect(first.owned).toBe(true);
    expect(first.pid).not.toBeNull();
    // Kill the whole process group: uv and the Python service it runs.
    process.kill(-first.pid!, "SIGKILL");

    const restarted = async () => {
      const status = await page.evaluate(() => window.openfleet.service.status());
      return status.pid !== first.pid ? status : null;
    };
    await expect
      .poll(restarted, { timeout: 60_000 })
      .toMatchObject({ state: "running", owned: true } satisfies Partial<ServiceStatus>);
    const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
    expect(seen).toContain("restarting");
  } finally {
    await app.close();
    rmSync(home, { recursive: true, force: true });
  }
  // Quitting stops the service the app started.
  await expect.poll(() => answers(port), { timeout: 15_000 }).toBe(false);
});

test("reaches agentd through the main process: its routes and its live state", async () => {
  const home = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const port = await freePort();
  const app = await launch(home, port);
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });
    // The live state arrives from /api/live once the service runs.
    await expect
      .poll(() => page.evaluate(() => window.openfleet.agentd.current()), { timeout: 15_000 })
      .toMatchObject({ projects: [] });
    // A POST gets past LocalOnly (its Origin and JSON checks) and agentd's own message back.
    const refused = await page.evaluate(() =>
      window.openfleet.agentd.call("POST", "/api/agents", {}).then(
        () => "accepted",
        (error: Error) => error.message,
      ),
    );
    expect(refused).toContain("'project' is required");
    const outside = await page.evaluate(() =>
      window.openfleet.agentd
        .call("POST", "/api/settings", {})
        .catch((error: Error) => error.message),
    );
    expect(outside).toContain("not allowed: POST /api/settings");
  } finally {
    await app.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("keeps the open view, the tab and the sidebar across restarts", async () => {
  const home = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const port = await freePort();
  try {
    let app = await launch(home, port);
    let page = await app.firstWindow();
    const path = repo(home);
    await openFolder(app, page, path);
    // The folder's branch in the top bar, and every view of the left bar.
    await expect(page.getByTestId("branch")).toHaveText("main");
    for (const name of ["Source control", "Issues", "Memory", "Workflows", "Usage"]) {
      await page.getByRole("button", { name, exact: true }).click();
      await expect(page.getByRole("main", { name })).toBeVisible();
    }
    await page.getByRole("button", { name: "Chats", exact: true }).click();
    const splitter = splitterOf(page);
    const before = Number(await splitter.getAttribute("aria-valuenow"));
    await splitter.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.getByRole("tab", { name: "Terminal", exact: true }).click();
    await page.getByRole("button", { name: "Usage", exact: true }).click();
    // Saved once the change settles.
    const layout = {
      version: 2,
      view: "usage",
      tab: "terminal",
      added: [],
      sidebar: before + 32,
      issues: "list",
    };
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const folder = await window.openfleet.folder.current();
          return window.openfleet.layout.load(folder!.path);
        }),
      )
      .toEqual(layout);
    await app.close();

    app = await launch(home, port);
    try {
      page = await app.firstWindow();
      // From the recent folders, as the welcome screen of a second launch has it.
      await page.getByRole("button", { name: /^my-app/ }).click();
      await expect(page.getByRole("main", { name: "Usage" })).toBeVisible({ timeout: 60_000 });
      await page.getByRole("button", { name: "Chats", exact: true }).click();
      await expect(page.getByRole("tabpanel", { name: "Terminal" })).toBeVisible();
      await expect(splitterOf(page)).toHaveAttribute("aria-valuenow", String(layout.sidebar));
    } finally {
      await app.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("refuses to start in development without a temporary home and port", () => {
  const env: Record<string, string | undefined> = {
    ...process.env,
    OPENFLEET_E2E: "1",
    ORCH_DESKTOP_NOTIFICATIONS: "off",
  };
  delete env.ORCH_HOME;
  delete env.OPENFLEET_SERVICE_PORT;
  // Set by editors that run on Electron; it would start Electron as plain Node.
  delete env.ELECTRON_RUN_AS_NODE;
  const run = spawnSync(electronPath as unknown as string, [resolve(__dirname, "..")], {
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
  expect(run.status).toBe(1);
  expect(run.stderr).toContain("ORCH_HOME is not set; OPENFLEET_SERVICE_PORT is not set");
});
