// `pnpm shots`: every screen of docs/design/ shot from the built app at 1440 x 900, in light and
// dark, with the demo project as its content (services/agentd/tests/demo). The shots land in
// shots/ at the repo's root, beside a report of how far each is from its design image.
// SCREENS=02,17 shoots only those; CHANGED_FILES=<file> those that the files it lists, one per
// line, can change (CI: a pull request's); nothing is shown on the desktop. Some are shot at other
// widths too (screens.ts, `widths`), which have no design image to match.

import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { expect, test } from "@playwright/test";

import { capture, size } from "./capture";
import { open, reset, seed, type Theme } from "./demo";
import { compare, type Score } from "./score";
import { wider } from "./sideways";
import { changedScreens, SCREENS, WIDTHS, type Context, type Screen } from "./screens";

const ROOT = resolve(__dirname, "../../..");
const OUT = join(ROOT, "shots");
const DESIGN = join(ROOT, "docs/design");
const THEMES = ["light", "dark"] as const;

function wanted(): Screen[] {
  const only = process.env.SCREENS?.split(",").map((n) => n.trim().padStart(2, "0"));
  if (only) return SCREENS.filter((screen) => only.includes(screen.name.slice(0, 2)));
  const changed = process.env.CHANGED_FILES;
  if (changed) return changedScreens(readFileSync(changed, "utf8").split("\n").filter(Boolean));
  return SCREENS;
}

/** The screens that change the project come last. */
const turn = (screen: Screen): number => (screen.changes ? 1 : 0);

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
      const { app, page } = await open(demo);
      const context: Context = { app };
      const failed: string[] = [];
      const record = async (screen: Screen, file: string, error?: string) => {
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
      };
      try {
        const own = screens.filter((s) => s.scene === scene);
        const shot = new Map<string, string>();
        for (const screen of own.sort((a, b) => turn(a) - turn(b))) {
          const file = join(OUT, `${screen.name}${theme === "dark" ? ".dark" : ""}.png`);
          // Its steps would not work twice: the terminals and the page of the first time are open.
          const like = screen.like === undefined ? undefined : shot.get(screen.like);
          if (like !== undefined) {
            copyFileSync(like, file);
            await record(screen, file);
            continue;
          }
          await size(app, 1440, 900);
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
          await capture(app, page, file);
          if (error === undefined) shot.set(screen.name, file);
          await record(screen, file, error);
          for (const width of screen.widths && error === undefined ? WIDTHS : []) {
            await size(app, width, 900);
            await page.waitForTimeout(700);
            const sideways = await wider(page, "body", true);
            if (sideways.length > 0) failed.push(`${screen.name}: scrolls sideways at ${width}: ${sideways.join(", ")}`);
            await capture(app, page, file.replace(/\.png$/, `.${width}.png`));
          }
        }
      } finally {
        await app.close();
        rmSync(dir, { recursive: true, force: true });
      }
      expect(failed, "screens the shots could not reach").toEqual([]);
    });
  }
}
