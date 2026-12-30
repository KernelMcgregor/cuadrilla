// The built app on the demo project (services/agentd/tests/demo), as the shots and the end-to-end
// test of the widths open it: a scene of it, in its own home, at the moment it is about.

import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";

import { expect, type ElectronApplication, type Page } from "@playwright/test";

import { freePort, launch, stubPicker } from "../e2e/helpers";
import { size } from "./capture";
import type { Scene } from "./screens";

const AGENTD = resolve(__dirname, "../../../services/agentd");
const PYTHON = join(AGENTD, ".venv/bin/python");

export type Theme = "light" | "dark";

/** What the demo's seeder made (services/agentd/tests/demo/__main__.py). */
export interface Demo {
  home: string;
  user: string;
  folder: string | null;
  now: string;
  bin: string;
  env: Record<string, string>;
}

export function seed(dir: string, scene: Scene, theme: Theme): Demo {
  const out = execFileSync(PYTHON, ["-m", "tests.demo", dir, "--scene", scene, "--theme", theme], {
    cwd: AGENTD,
    encoding: "utf8",
  });
  return JSON.parse(out) as Demo;
}

export async function open(demo: Demo): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await launch(demo.home, await freePort(), {
    ...demo.env,
    PATH: `${demo.bin}:${process.env.PATH ?? ""}`,
    HOME: demo.user,
    TZ: "UTC",
    // The Terminal tab's shell: the demo's bash, quiet about macOS's default shell.
    SHELL: "/bin/bash",
    BASH_SILENCE_DEPRECATION_WARNING: "1",
  });
  const page = await app.firstWindow();
  // The window may be there before its page: `size` finds it by the page's address.
  await page.waitForURL(/^file:/);
  await size(app, 1440, 900);
  // The design's window is a Mac's: its shortcuts, and the room its top bar leaves the buttons.
  await app.context().addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "platform", { get: () => "MacIntel" });
  });
  await app.context().clock.setFixedTime(new Date(demo.now));
  await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
    timeout: 60_000,
  });
  if (demo.folder !== null) {
    await stubPicker(app, demo.folder);
    await page.getByRole("button", { name: "Open folder…" }).click();
    await expect(page.getByTestId("shell")).toBeVisible({ timeout: 60_000 });
  }
  return { app, page };
}

/** Back to the scene as it opened: no menu, dialog or view left over from the last screen. */
export async function reset(page: Page, demo: Demo): Promise<void> {
  await page.reload();
  const ready = demo.folder === null ? page.getByRole("button", { name: "Open folder…" }) : page.getByTestId("shell");
  await expect(ready).toBeVisible({ timeout: 60_000 });
}
