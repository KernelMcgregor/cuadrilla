// The rule of the design system: colours, fonts, type sizes, radii, shadows, durations and easings
// come from tokens.css, and every other file only names them.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import { contrast, CONTRAST } from "../src/renderer/design/accent";
import { LANE_COLOURS } from "../src/renderer/graph/lanes";
import { tokens } from "./fixtures/tokens";

const RENDERER = join(__dirname, "../src/renderer");

const files = readdirSync(RENDERER, { recursive: true, encoding: "utf8" }).map((name) =>
  join(RENDERER, name),
);
const read = (file: string) => readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

const COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|light-dark)\(/i;
const NAMED =
  /\b(?:white|black|red|green|blue|gr[ae]y|orange|yellow|purple|pink|teal|violet|navy|silver)\b/i;

/** A duration or an easing; a unitless-looking `0s` is none. */
const TIMED = /\b(?!0s\b)[\d.]+m?s\b|(?<!-)\b(?:ease|linear|cubic-bezier|steps)\b/;

/** What a stylesheet sets by hand that a token should give. */
function mistakes(css: string): string[] {
  return [...css.matchAll(/(?:^|[{;])\s*([\w-]+)\s*:\s*([^;{}]+)(?=[;}])/g)]
    .filter(([, property, value]) => {
      if (COLOUR.test(value)) return true;
      if (/color|background|border|outline|shadow|fill|stroke/.test(property) && NAMED.test(value)) {
        return true;
      }
      if (/^font(-family|-size|-weight)?$/.test(property)) return !/^(inherit|var\(.+\))$/.test(value);
      if (/^(transition|animation)/.test(property)) return TIMED.test(value);
      if (/radius|^box-shadow$/.test(property)) return !/^(0|none|(var\([^)]+\)|0|\s)+)$/.test(value);
      return false;
    })
    .map(([, property, value]) => `${property}: ${value}`);
}

describe("the design tokens", () => {
  const sheets = files.filter((file) => file.endsWith(".css") && !file.endsWith("tokens.css"));

  it.each(sheets.map((file) => [relative(RENDERER, file), file]))(
    "are the only source of %s's colours and fonts",
    (_, file) => {
      // The hue slider's rainbow is every colour there is, so it is no token.
      const css = read(file).replace(/linear-gradient\([\s\S]*?\n  \)/, "none");
      expect(mistakes(css)).toEqual([]);
    },
  );

  it("are the only source of the components' colours and fonts", () => {
    const found = files
      .filter((file) => file.endsWith(".tsx"))
      .filter((file) =>
        /["'`]#(?:[0-9a-f]{3}|[0-9a-f]{6})["'`]|["'`](?:rgb|hsl)a?\(|\bfont(?:Family|Size|Weight)[:=]\s*["'`{]?\d/i.test(
          read(file),
        ),
      );
    expect(found.map((file) => relative(RENDERER, file))).toEqual([]);
  });

  it("exist wherever they are used", () => {
    const used = files
      .filter((file) => /\.(css|tsx?)$/.test(file))
      .flatMap((file) => [...read(file).matchAll(/var\((--[\w-]+)\)/g)].map(([, name]) => name));
    const unknown = new Set(used.filter((name) => !(name in tokens.light) && !["--swatch", "--lane"].includes(name)));
    expect([...unknown]).toEqual([]);
  });

  it("are not thinned out: text that is dimmed as a whole loses its contrast", () => {
    // Only a disabled control is (WCAG lets it), and what a moving card fades in from.
    const dimmed = sheets.flatMap((file) =>
      [...read(file).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter(([, , rule]) => /(?:^|[;\s])opacity:\s*0?\.\d/.test(rule))
        .map(([, selector]) => selector.trim()),
    );
    expect(dimmed.filter((selector) => !/:disabled|^from$/.test(selector))).toEqual([]);
  });

  it("catch what is set by hand", () => {
    expect(
      mistakes("a { color: #fff; background: white; font-size: 12px; border-radius: 4px; }"),
    ).toHaveLength(4);
    expect(mistakes("a { transition: color 0.2s; animation: rise var(--motion-base) ease-out; }")).toHaveLength(2);
    expect(mistakes("a { transition: overflow 0s var(--motion-move), color var(--motion-base) var(--ease-out); }")).toEqual([]);
    expect(mistakes("a { color: var(--text); font: inherit; border: 1px solid var(--line); }")).toEqual(
      [],
    );
  });
});

describe("the motion tokens", () => {
  const css = read(join(RENDERER, "design/tokens.css"));
  const inRule = (selector: string) => {
    const rule = css.slice(css.indexOf(selector) + selector.length);
    return Object.fromEntries(
      [...rule.slice(0, rule.indexOf("}")).matchAll(/(--motion-[\w-]+):\s*([^;]+);/g)].map(
        ([, name, value]) => [name, value],
      ),
    );
  };

  const spec = readFileSync(join(__dirname, "../../../docs/design/motion.md"), "utf8");
  /** The cells after a row's first, by that first one. */
  const rows = new Map(
    [...spec.matchAll(/^\| (.+) \|$/gm)].map(([, row]) => {
      const [name, ...cells] = row.split(" | ");
      return [name, cells];
    }),
  );
  const motion = inRule(":root {\n  color-scheme: light dark;");

  it("are the durations and the easings of docs/design/motion.md", () => {
    const ms = (name: string) => motion[name].replace("ms", " ms");
    expect(rows.get("Fast")).toEqual([ms("--motion-fast")]);
    expect(rows.get("Base")).toEqual([ms("--motion-base")]);
    expect(rows.get("Slow")).toEqual([ms("--motion-slow")]);
    expect(rows.get("Popover, menu, Land")![1]).toBe(ms("--motion-quick"));
    expect(rows.get("Close a pane, Esc")![1]).toBe(ms("--motion-quick"));
    expect(rows.get("List item removed")![1]).toBe(`${ms("--motion-quick")} + ${ms("--motion-quick")}`);
    expect(rows.get("Open a details pane")![1]).toBe(ms("--motion-open"));
    const curve = (name: string) =>
      `\`${new RegExp(`${name}: ([^;]+);`).exec(css)![1].replaceAll("0.", ".")}\``;
    expect(rows.get("Ease out")).toEqual([curve("--ease-out")]);
    expect(rows.get("Ease in-out")).toEqual([curve("--ease-in-out")]);
    expect([...css.matchAll(/(--ease-[\w-]+):/g)].map(([, name]) => name)).toEqual(["--ease-out", "--ease-in-out"]);
  });

  it("move as far as docs/design/motion.md says", () => {
    const px = (name: string) => motion[name].replace("px", " px");
    expect(rows.get("Switch view or tab")![0]).toContain(`rises ${px("--motion-shift")};`);
    expect(rows.get("Dialog")![0]).toContain(`rises ${px("--motion-rise")} `);
    expect(rows.get("Open a details pane")![0]).toContain(` ${px("--motion-slide")} `);
    expect(rows.get("Popover, menu, Land")![0]).toContain(`${Number(motion["--motion-scale"]) * 100} %`);
  });

  it("pulse a live dot as docs/design/motion.md says: a state's change long, then at rest", () => {
    const [what, time] = rows.get("Agent status changes")!;
    const [pulse, slow] = ["--motion-pulse", "--motion-slow"].map((name) => parseFloat(motion[name]));
    expect(what).toContain(`pulses every ${pulse / 1000} s`);
    expect(time).toBe(`${slow} ms`);
    const frames = /@keyframes pulse \{([\s\S]*?\})\s*\}/.exec(read(join(RENDERER, "design/motion.css")))![1];
    const ends = [...frames.matchAll(/([\d.]+)%/g)].map(([, percent]) => Number(percent));
    expect(Math.max(...ends)).toBe((slow / pulse) * 100);
  });

  it("take movement away and make every fade a fast one when the switch or the system asks", () => {
    expect(spec).toContain(`fades of ${motion["--motion-fast"].replace("ms", " ms")}.`);
    const fast = "var(--motion-fast)";
    const still = { "--motion-quick": fast, "--motion-base": fast, "--motion-open": fast, "--motion-slow": fast, "--motion-shift": "0px", "--motion-rise": "0px", "--motion-scale": "1", "--motion-roll": "0px", "--motion-move": "0ms", "--motion-guide": "0ms", "--motion-pulse": "0ms", "--motion-slide": "0px" };
    expect(inRule(':root[data-motion="reduced"] {')).toEqual(still);
    expect(inRule("@media (prefers-reduced-motion: reduce) {\n  :root {")).toEqual(still);
  });
});

describe("text and meaning colours", () => {
  const READ = ["--text", "--text-muted", "--text-faint", "--working", "--waiting", "--review", "--failed"];
  const MORE = ["--passed", "--merged"];

  it.each(["light", "dark"] as const)("read on the %s surfaces", (theme) => {
    for (const name of [...READ, ...MORE]) {
      for (const surface of ["--surface", "--surface-side", "--surface-hover", "--surface-selected"]) {
        expect(contrast(tokens[theme][name], tokens[theme][surface]), `${name} on ${surface}`)
          .toBeGreaterThanOrEqual(CONTRAST);
      }
    }
    for (let lane = 0; lane <= LANE_COLOURS; lane++) {
      for (const surface of ["--surface", "--surface-hover"]) {
        expect(contrast(tokens[theme][`--lane-${lane}`], tokens[theme][surface]), `lane ${lane} on ${surface}`)
          .toBeGreaterThanOrEqual(CONTRAST);
      }
    }
    expect(contrast(tokens[theme]["--linear"], tokens[theme]["--surface"])).toBeGreaterThanOrEqual(CONTRAST);
    for (const chip of ["--track", "--diff-del"]) {
      const name = chip === "--track" ? "--text" : "--failed";
      expect(contrast(tokens[theme][name], tokens[theme][chip])).toBeGreaterThanOrEqual(CONTRAST);
    }
    for (const surface of ["--surface-bar", "--surface-waiting", "--surface-waiting-strong"]) {
      for (const name of ["--text", "--text-muted", "--text-faint", "--waiting"]) {
        expect(contrast(tokens[theme][name], tokens[theme][surface]), `${name} on ${surface}`)
          .toBeGreaterThanOrEqual(CONTRAST);
      }
    }
    for (const diff of ["--diff-add", "--diff-del"]) {
      expect(contrast(tokens[theme]["--text"], tokens[theme][diff])).toBeGreaterThanOrEqual(7);
    }
  });
});
