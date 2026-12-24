// The accent colour's arithmetic: any colour the user picks is moved, in lightness only, until it
// reads on each theme's surfaces (WCAG AA, 4.5:1) and is no colour that means something, and gets
// a text colour that reads on it.

export const CONTRAST = 4.5;

export const SWATCHES = [
  ["Graphite", "#18181b"],
  ["Slate", "#475569"],
  ["Red", "#dc2626"],
  ["Orange", "#ea580c"],
  ["Green", "#16a34a"],
  ["Teal", "#0d9488"],
  ["Blue", "#2563eb"],
  ["Violet", "#7c3aed"],
  ["Pink", "#db2777"],
] as const;

export const GRAPHITE: string = SWATCHES[0][1];

/** Graphite in dark: the text's own near-white, as the design has it. */
const GRAPHITE_DARK = "#ededf0";

const WHITE = "#ffffff";
const INK = "#18181b";

/** The surface of each theme that leaves the accent least contrast: the selected one. */
const HARDEST = { light: "#ededf0", dark: "#2b2b31" } as const;

/** The colours that mean something (tokens.css): working and passed, waiting, in review, failed.
 *  They stay fixed, so an accent that looks like one is the one to move (ADR 0015). */
export const MEANINGS = {
  light: ["#13763a", "#8a4b00", "#1d5bdc", "#c81e1e"],
  dark: ["#4ade80", "#f5b85c", "#7db0fb", "#f87171"],
} as const;

/** How far an accent stays from them, in OKLab: more than twice the least difference one sees (0.02). */
export const APART = 0.05;

type Rgb = [number, number, number];
type Hsl = [hue: number, saturation: number, lightness: number];

/** `#rrggbb` in lower case from `#rrggbb`, `rrggbb` or `#rgb`; null when it isn't a colour. */
export function parseHex(text: string): string | null {
  const digits = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text.trim())?.[1].toLowerCase();
  if (digits === undefined) return null;
  return `#${digits.length === 3 ? [...digits].map((d) => d + d).join("") : digits}`;
}

const toRgb = (hex: string): Rgb =>
  [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255) as Rgb;

function toHsl(hex: string): Hsl {
  const [r, g, b] = toRgb(hex);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  const range = max - min;
  if (range === 0) return [0, 0, lightness];
  const saturation = range / (1 - Math.abs(2 * lightness - 1));
  const sector =
    max === r ? ((g - b) / range + 6) % 6 : max === g ? (b - r) / range + 2 : (r - g) / range + 4;
  return [sector * 60, saturation, lightness];
}

function fromHsl([hue, saturation, lightness]: Hsl): string {
  const reach = saturation * Math.min(lightness, 1 - lightness);
  const channel = (n: number) => {
    const k = (n + hue / 30) % 12;
    const value = lightness - reach * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

/** The hue of a colour, 0 to 359, for the slider. */
export const hueOf = (hex: string): number => Math.round(toHsl(hex)[0]) % 360;

/** The slider's colour at a hue. */
export const fromHue = (hue: number): string => fromHsl([hue, 0.75, 0.5]);

function luminance(hex: string): number {
  const [r, g, b] = toRgb(hex).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** A colour in OKLab, where distances are about as large as they look. */
function toLab(hex: string): [number, number, number] {
  const [r, g, b] = toRgb(hex).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** How different two colours look: 0 for the same, 1 for black and white. */
export function difference(a: string, b: string): number {
  const other = toLab(b);
  return Math.hypot(...toLab(a).map((value, n) => value - other[n]));
}

/** The WCAG contrast ratio of two colours, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

/** The accent as `theme` shows it. A grey on the wrong side turns over (graphite is near-white in
 *  dark); a colour keeps its hue and only gets as much darker or lighter as it needs, to read and
 *  to look like none of the colours that mean something. */
export function accentFor(hex: string, theme: "light" | "dark"): string {
  if (hex === GRAPHITE && theme === "dark") return GRAPHITE_DARK;
  const surface = HARDEST[theme];
  let [hue, saturation, lightness] = toHsl(hex);
  const fits = (colour: string) =>
    contrast(colour, surface) >= CONTRAST &&
    MEANINGS[theme].every((meaning) => difference(colour, meaning) >= APART);
  if (fits(hex)) return hex;
  const [r, g, b] = toRgb(hex);
  if (Math.max(r, g, b) - Math.min(r, g, b) < 0.05) lightness = 1 - lightness;
  const step = theme === "light" ? -0.01 : 0.01;
  let found = fromHsl([hue, saturation, lightness]);
  while (!fits(found) && lightness > 0 && lightness < 1) {
    lightness = Math.min(1, Math.max(0, lightness + step));
    found = fromHsl([hue, saturation, lightness]);
  }
  return found;
}

/** The text colour that reads best on `background`. */
export const textOn = (background: string): string =>
  contrast(WHITE, background) >= contrast(INK, background) ? WHITE : INK;
