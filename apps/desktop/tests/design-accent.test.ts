import { describe, expect, it } from "vitest";

import {
  accentFor,
  APART,
  contrast,
  CONTRAST,
  difference,
  fromHue,
  GRAPHITE,
  hueOf,
  MEANINGS,
  parseHex,
  SWATCHES,
  textOn,
} from "../src/renderer/design/accent";
import { tokens } from "./fixtures/tokens";

const THEMES = ["light", "dark"] as const;
const SURFACES = ["--surface", "--surface-side", "--surface-hover", "--surface-selected"];

describe("the accent", () => {
  const picked = [
    ...SWATCHES.map(([, colour]) => colour),
    ...Array.from({ length: 36 }, (_, n) => fromHue(n * 10)),
    "#ffffff",
    "#000000",
    "#808080",
    "#ffff00",
  ];

  it.each(THEMES)("reads on every %s surface, and its text reads on it, for any colour", (theme) => {
    for (const colour of picked) {
      const shown = accentFor(colour, theme);
      for (const surface of SURFACES) {
        expect(contrast(shown, tokens[theme][surface]), `${colour} on ${surface}`)
          .toBeGreaterThanOrEqual(CONTRAST);
      }
      expect(contrast(textOn(shown), shown), `text on ${colour}`).toBeGreaterThanOrEqual(CONTRAST);
    }
  });

  it.each(THEMES)("looks like no colour that means something in %s", (theme) => {
    for (const colour of picked) {
      const shown = accentFor(colour, theme);
      for (const meaning of MEANINGS[theme]) {
        expect(difference(shown, meaning), `${colour} as ${shown}, ${meaning}`)
          .toBeGreaterThanOrEqual(APART);
      }
    }
  });

  it("knows the colours of tokens.css that mean something", () => {
    const names = ["--working", "--waiting", "--review", "--failed"];
    for (const theme of THEMES) {
      expect([...MEANINGS[theme]]).toEqual(names.map((name) => tokens[theme][name]));
      expect(tokens[theme]["--passed"]).toBe(tokens[theme]["--working"]);
    }
  });

  it("moves away from the blue of In review, and stays blue", () => {
    const shown = accentFor("#2563eb", "light");
    expect(shown).not.toBe("#2563eb");
    expect(Math.abs(hueOf(shown) - hueOf("#2563eb"))).toBeLessThanOrEqual(2);
  });

  it("stays as picked when it already reads", () => {
    expect(accentFor("#7c3aed", "light")).toBe("#7c3aed");
    expect(accentFor(GRAPHITE, "light")).toBe(GRAPHITE);
  });

  it("turns graphite near-white in dark", () => {
    expect(contrast(accentFor(GRAPHITE, "dark"), "#ffffff")).toBeLessThan(1.5);
  });

  it("keeps the hue of a colour it adjusts", () => {
    for (const theme of THEMES) {
      expect(Math.abs(hueOf(accentFor("#ea580c", theme)) - hueOf("#ea580c"))).toBeLessThanOrEqual(2);
    }
  });

  it("matches the defaults in tokens.css", () => {
    for (const theme of THEMES) {
      const shown = accentFor(GRAPHITE, theme);
      expect(tokens[theme]["--accent"]).toBe(shown);
      expect(tokens[theme]["--on-accent"]).toBe(textOn(shown));
    }
  });
});

describe("hues and hex", () => {
  it("goes from a hue to a colour and back", () => {
    for (const hue of [0, 45, 120, 200, 359]) {
      expect(Math.abs(hueOf(fromHue(hue)) - hue)).toBeLessThanOrEqual(1);
    }
  });

  it("reads a hex colour, and nothing else", () => {
    expect(parseHex(" #18181B ")).toBe("#18181b");
    expect(parseHex("2563eb")).toBe("#2563eb");
    expect(parseHex("#abc")).toBe("#aabbcc");
    for (const text of ["", "#12", "#12345", "red", "#gggggg", "#18181b;"]) {
      expect(parseHex(text)).toBeNull();
    }
  });
});
