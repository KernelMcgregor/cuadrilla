// The accessibility check of one screen: axe-core's rules on the page as it is, in both themes and
// with an accent of the user's own, then a walk through it with Tab.

import { readFileSync } from "node:fs";

import { expect, type ElectronApplication, type Page } from "@playwright/test";
import type { AxeResults } from "axe-core";

const AXE = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");

/** Graphite is the default; the other is a colour each theme has to adjust. */
const LOOKS = [
  { theme: "light", accent: "#18181b" },
  { theme: "light", accent: "#eab308" },
  { theme: "dark", accent: "#18181b" },
  { theme: "dark", accent: "#1d4ed8" },
] as const;

/** What axe finds on the page, a line per element, in each look. `checked` gathers it over the
 *  screens of a test, so that one run names everything. */
export async function checkScreen(
  app: ElectronApplication,
  page: Page,
  screen: string,
  checked: string[],
): Promise<void> {
  // The page's policy allows no inline script; this runs outside it.
  if (!(await page.evaluate(() => "axe" in window))) {
    await page.evaluate(AXE);
    await page.evaluate(() => {
      // The handle between the sidebar and the main area belongs to neither.
      const rules = [{ id: "region", selector: "body *:not(.splitter)" }];
      (window as unknown as { axe: { configure(spec: object): void } }).axe.configure({ rules });
    });
  }
  // Nothing moves; the fades that are left are waited for below.
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const look of LOOKS) {
    // As another window's change of the appearance arrives.
    await app.evaluate(({ BrowserWindow }, look) => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send("appearance:changed", look);
      }
    }, look);
    await expect(page.locator(":root")).toHaveAttribute("data-theme", look.theme);
    const { violations } = await page.evaluate(async () => {
      // What takes its theme in code draws again after the root has changed.
      await new Promise((drawn) => setTimeout(drawn, 50));
      // Colours that are still changing would be judged half way. Waiting once is not enough: inside
      // a parent that fades too, a fade can start again when the parent's ends.
      // The terminal's cursor blinks without end.
      const ending = () =>
        document
          .getAnimations()
          .filter(
            (each) =>
              each.playState !== "finished" &&
              each.effect?.getComputedTiming().endTime !== Infinity,
          );
      for (let left = ending(); left.length > 0; left = ending()) {
        await Promise.allSettled(left.map((each) => each.finished));
      }
      const { axe } = window as unknown as {
        axe: { run(options: object): Promise<AxeResults> };
      };
      return axe.run({ resultTypes: ["violations"], iframes: false });
    });
    for (const { id, nodes } of violations) {
      for (const { target, failureSummary, html } of nodes) {
        const why = failureSummary?.split("\n").slice(1).join(" ").trim();
        checked.push(
          `${screen} (${look.theme}, ${look.accent}) ${id}: ${target.join(" ")}\n    ${why}\n    ${html.slice(0, 160)}`,
        );
      }
    }
  }
}

/** Goes through the page with Tab from its start: every stop is on the screen and shows that it
 *  has the focus. Gives the stops' names, in order. */
export async function walk(page: Page, screen: string, checked: string[]): Promise<string[]> {
  await page.evaluate(() => {
    const modal = document.querySelector<HTMLElement>('[aria-modal="true"]');
    if (modal !== null) return modal.focus(); // it keeps the focus in itself
    (document.activeElement as HTMLElement | null)?.blur();
    getSelection()?.removeAllRanges();
  });
  const stops: string[] = [];
  for (let at = 0; at < 200; at++) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate((at) => {
      const focused = document.activeElement as HTMLElement | null;
      if (focused === null || focused === document.body) return null;
      if (focused.dataset.walked !== undefined) return null;
      focused.dataset.walked = String(at);
      // Monaco's focus is on a point of the text; the side of the diff it is in shows it, drawn
      // over its layers, which would hide an outline of its own.
      const shown = focused.closest<HTMLElement>(".monaco-editor") ?? focused;
      const box = shown.getBoundingClientRect();
      const ringed = (of: Element | null, over?: "::after"): boolean => {
        if (of === null) return false;
        const { outlineStyle, outlineWidth } = getComputedStyle(of, over);
        return outlineStyle !== "none" && parseFloat(outlineWidth) >= 2;
      };
      // A bare field shows the ring on the box it sits in.
      const field = focused.matches("input, textarea");
      const name =
        focused.getAttribute("aria-label") ?? (focused.textContent?.trim().slice(0, 40) || focused.tagName);
      return {
        name: `${focused.tagName.toLowerCase()}.${focused.className} "${name}"`,
        ring: ringed(shown, shown === focused ? undefined : "::after") || (field && ringed(focused.parentElement)),
        seen:
          box.width > 0 && box.height > 0 && shown.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
      };
    }, at);
    if (stop === null) break;
    stops.push(stop.name);
    if (!stop.ring) checked.push(`${screen} focus: ${stop.name} shows no ring`);
    if (!stop.seen) checked.push(`${screen} focus: ${stop.name} is not on the screen`);
  }
  await page.evaluate(() => {
    for (const each of document.querySelectorAll<HTMLElement>("[data-walked]")) {
      delete each.dataset.walked;
    }
  });
  return stops;
}
