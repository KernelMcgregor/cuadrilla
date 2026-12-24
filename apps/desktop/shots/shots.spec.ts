// `pnpm shots`: every screen of docs/design/ shot from the built app at 1440 x 900, in light and
// dark, with the demo project as its content (services/agentd/tests/demo). The shots land in
// shots/ at the repo's root, beside a report of how far each is from its design image.
// SCREENS=02,17 shoots only those; CHANGED_FILES=<file> those that the files it lists, one per
// line, can change (CI: a pull request's); nothing is shown on the desktop.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import { freePort, launch, stubPicker } from "../e2e/helpers";
import { capture, size } from "./capture";
import { compare, type Score } from "./score";
import { changedScreens, SCREENS, type Context, type Scene, type Screen } from "./screens";

const ROOT = resolve(__dirname, "../../..");
const OUT = join(ROOT, "shots");
const DESIGN = join(ROOT, "docs/design");
const AGENTD = join(ROOT, "services/agentd");
const PYTHON = join(AGENTD, ".venv/bin/python");
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

/** What the demo's seeder made (services/agentd/tests/demo/__main__.py). */
interface Demo {
  home: string;
  user: string;
  folder: string | null;
  now: string;
  bin: string;
  site: string;
  env: Record<string, string>;
}

/** The demo's page, as its dev server would serve it, for the Preview tab. */
async function serve(site: string): Promise<{ server: Server; address: string }> {
  const page = readFileSync(join(site, "index.html"));
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(page);
  });
  const port = await freePort();
  await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
  return { server, address: `localhost:${port}` };
}

function wanted(): Screen[] {
  const only = process.env.SCREENS?.split(",").map((n) => n.trim().padStart(2, "0"));
  if (only) return SCREENS.filter((screen) => only.includes(screen.name.slice(0, 2)));
  const changed = process.env.CHANGED_FILES;
  if (changed) return changedScreens(readFileSync(changed, "utf8").split("\n").filter(Boolean));
  return SCREENS;
}

function seed(dir: string, scene: Scene, theme: Theme): Demo {
  const out = execFileSync(PYTHON, ["-m", "tests.demo", dir, "--scene", scene, "--theme", theme], {
    cwd: AGENTD,
    encoding: "utf8",
  });
  return JSON.parse(out) as Demo;
}

async function open(demo: Demo): Promise<{ app: ElectronApplication; page: Page }> {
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
async function reset(page: Page, demo: Demo): Promise<void> {
  await page.reload();
  const ready = demo.folder === null ? page.getByRole("button", { name: "Open folder…" }) : page.getByTestId("shell");
  await expect(ready).toBeVisible({ timeout: 60_000 });
}

/** The theme scored against the design: its images are light, except the one dark screen. */
const scored = (screen: Screen): Theme => (screen.name.startsWith("24-") ? "dark" : "light");

const report: (Score & { name: string; theme: Theme; missing?: string; error?: string })[] = [];

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  mkdirSync(OUT, { recursive: true });
});

test.afterAll(() => {
  report.sort((a, b) => a.name.localeCompare(b.name) || a.theme.localeCompare(b.theme));
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
});

const screens = wanted();
const scenes = [...new Set(screens.map((screen) => screen.scene))];

// A change no screen draws on: an empty report, and nothing to shoot.
if (screens.length === 0) test("no screen changed", () => {});

for (const scene of scenes) {
  for (const theme of THEMES) {
    test(`${scene}, ${theme}`, async () => {
      test.setTimeout(10 * 60_000);
      const dir = mkdtempSync(join(tmpdir(), "desktop-shots-"));
      const demo = seed(dir, scene, theme);
      const { server, address } = await serve(demo.site);
      const context: Context = { preview: address };
      const { app, page } = await open(demo);
      const failed: string[] = [];
      try {
        const own = screens.filter((s) => s.scene === scene);
        for (const screen of [...own.filter((s) => !s.overlays), ...own.filter((s) => s.overlays)]) {
          await reset(page, demo);
          // A screen the app can't reach is still shot as it stands, and fails the run after
          // the others are shot.
          let error: string | undefined;
          try {
            await screen.show(page, context);
          } catch (caught) {
            error = (caught instanceof Error ? caught.message : String(caught))
              .split("\n")
              .filter((line) => line.trim() !== "")
              .slice(0, 4)
              .join(" / ");
            failed.push(`${screen.name}: ${error}`);
          }
          // Let the panels settle: fonts, the live state's next poll, transitions.
          await page.waitForTimeout(1_500);
          const file = join(OUT, `${screen.name}${theme === "dark" ? ".dark" : ""}.png`);
          await capture(app, page, file);
          const score =
            theme === scored(screen)
              ? await compare(app, join(DESIGN, `${screen.name}.png`), file, join(OUT, `${screen.name}.side.png`))
              : { file, differs: null, side: null };
          report.push({
            name: screen.name,
            theme,
            ...score,
            ...(screen.missing ? { missing: screen.missing } : {}),
            ...(error ? { error } : {}),
          });
        }
      } finally {
        await app.close();
        server.close();
        rmSync(dir, { recursive: true, force: true });
      }
      expect(failed, "screens the shots could not reach").toEqual([]);
    });
  }
}
