// The built app against the real Python service, in a temporary home on a free port.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { _electron as electron, expect, test } from "@playwright/test";
import electronPath from "electron";

import type { ServiceStatus } from "../src/main/service";

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.on("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => done(typeof address === "object" && address ? address.port : 0));
    });
  });
}

async function answers(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(1000) });
    return true;
  } catch {
    return false;
  }
}

test("shows the service's health and restarts the service when it dies", async () => {
  const home = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const port = await freePort();
  const app = await electron.launch({
    args: [resolve(__dirname, "..")],
    env: {
      ...process.env,
      ORCH_HOME: home,
      OPENFLEET_SERVICE_PORT: String(port),
      OPENFLEET_E2E: "1",
      ORCH_DESKTOP_NOTIFICATIONS: "off",
    },
  });
  try {
    const page = await app.firstWindow();
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { seen: string[] }).seen = seen;
      window.openfleet.service.onStatus((status) => seen.push(status.state));
    });

    const state = page.getByTestId("service-state");
    await expect(state).toHaveAttribute("data-state", "running", { timeout: 60_000 });
    await expect(page.getByTestId("service-version")).not.toBeEmpty();
    await expect(page.getByText("by this app")).toBeVisible();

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
  const app = await electron.launch({
    args: [resolve(__dirname, "..")],
    env: {
      ...process.env,
      ORCH_HOME: home,
      OPENFLEET_SERVICE_PORT: String(port),
      OPENFLEET_E2E: "1",
      ORCH_DESKTOP_NOTIFICATIONS: "off",
    },
  });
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

test("keeps the layout across restarts", async () => {
  const home = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const port = await freePort();
  const launch = () =>
    electron.launch({
      args: [resolve(__dirname, "..")],
      env: {
        ...process.env,
        ORCH_HOME: home,
        OPENFLEET_SERVICE_PORT: String(port),
        OPENFLEET_E2E: "1",
        ORCH_DESKTOP_NOTIFICATIONS: "off",
      },
    });
  try {
    let app = await launch();
    let page = await app.firstWindow();
    const splitter = page.getByRole("separator", { name: "Resize the left column" });
    const before = Number(await splitter.getAttribute("aria-valuenow"));
    await splitter.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.getByRole("button", { name: "Move Token ledger" }).click();
    await page.getByRole("menuitem", { name: "To the left" }).click();
    // Saved once the change settles.
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const saved = (await window.openfleet.layout.load("default")) as {
            areas?: { left?: { panels?: string[] } };
          } | null;
          return saved?.areas?.left?.panels ?? [];
        }),
      )
      .toContain("ledger");
    await app.close();

    app = await launch();
    try {
      page = await app.firstWindow();
      const left = page.getByRole("region", { name: "Left" });
      await expect(left.getByRole("region", { name: "Token ledger" })).toBeVisible();
      await expect(
        page.getByRole("separator", { name: "Resize the left column" }),
      ).toHaveAttribute("aria-valuenow", String(before + 32));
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
