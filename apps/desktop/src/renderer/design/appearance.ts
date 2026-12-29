// How the app looks for this user: theme, accent, density, text size, code font and motion. The main
// process keeps it in the service's home, as it does the layouts; here it is put on the root element for
// the tokens (tokens.css) to use.

import { useCallback, useSyncExternalStore } from "react";

import { accentFor, GRAPHITE, parseHex, textOn } from "./accent";

export const THEMES = ["light", "dark", "system"] as const;
export const DENSITIES = ["compact", "comfortable", "roomy"] as const;
export const TEXT_SIZES = [12, 13, 14, 15] as const;
/** The first comes with the app; tokens.css names the fonts of the others. */
export const CODE_FONTS = ["jetbrains", "system", "menlo", "courier"] as const;

/** `reduced`: nothing moves, things only fade. The system may ask for it too. */
export const MOTIONS = ["full", "reduced"] as const;

export interface Appearance {
  theme: (typeof THEMES)[number];
  /** `#rrggbb`, as picked; the tokens get it adjusted for contrast. */
  accent: string;
  density: (typeof DENSITIES)[number];
  textSize: (typeof TEXT_SIZES)[number];
  codeFont: (typeof CODE_FONTS)[number];
  motion: (typeof MOTIONS)[number];
}

export const DEFAULT_APPEARANCE: Appearance = {
  theme: "system",
  accent: GRAPHITE,
  density: "comfortable",
  textSize: 13,
  codeFont: "jetbrains",
  motion: "full",
};

const DARK = "(prefers-color-scheme: dark)";
const LESS_MOTION = "(prefers-reduced-motion: reduce)";

const oneOf = <T>(choices: readonly T[], value: unknown, otherwise: T): T =>
  choices.includes(value as T) ? (value as T) : otherwise;

/** A stored appearance, with the default for whatever is missing or not a choice. */
export function parseAppearance(stored: unknown): Appearance {
  const raw = (typeof stored === "object" && stored !== null ? stored : {}) as Record<
    string,
    unknown
  >;
  return {
    theme: oneOf(THEMES, raw.theme, DEFAULT_APPEARANCE.theme),
    accent: (typeof raw.accent === "string" && parseHex(raw.accent)) || DEFAULT_APPEARANCE.accent,
    density: oneOf(DENSITIES, raw.density, DEFAULT_APPEARANCE.density),
    textSize: oneOf(TEXT_SIZES, raw.textSize, DEFAULT_APPEARANCE.textSize),
    codeFont: oneOf(CODE_FONTS, raw.codeFont, DEFAULT_APPEARANCE.codeFont),
    motion: oneOf(MOTIONS, raw.motion, DEFAULT_APPEARANCE.motion),
  };
}

function apply({ theme, accent, density, textSize, codeFont, motion }: Appearance) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.density = density;
  root.dataset.codeFont = codeFont;
  root.dataset.motion = motion;
  root.style.setProperty("--text-size", `${textSize}px`);
  for (const side of ["light", "dark"] as const) {
    const shown = accentFor(accent, side);
    root.style.setProperty(`--accent-${side}`, shown);
    root.style.setProperty(`--on-accent-${side}`, textOn(shown));
  }
}

let current = DEFAULT_APPEARANCE;
const listeners = new Set<() => void>();

function show(next: Appearance) {
  current = next;
  apply(next);
  for (const listener of listeners) listener();
}

/** The code font comes with the app but loads on first use, and a terminal measures its cells once,
 *  when it opens: with the font not there yet, it would keep the fallback's widths. */
async function loadCodeFont() {
  await document.fonts?.load('1em "JetBrains Mono"').catch(() => []);
}

/** Shows the saved appearance, and follows the changes other windows make. Call it once, and
 *  render when it is done. One that can't be read is the default: the app must still open. */
export async function startAppearance() {
  const api = window.openfleet.appearance;
  api.onChanged((stored) => show(parseAppearance(stored)));
  const [stored] = await Promise.all([api.load().catch(() => null), loadCodeFont()]);
  show(parseAppearance(stored));
}

export function changeAppearance(change: Partial<Appearance>) {
  show({ ...current, ...change });
  window.openfleet.appearance
    .save(current)
    .catch((error: unknown) => console.error("The appearance was not saved:", error));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useAppearance = (): Appearance => useSyncExternalStore(subscribe, () => current);

const asks = (query: string) =>
  typeof window.matchMedia === "function" && window.matchMedia(query).matches;

/** Whether the system asks for something now, as a media query. */
function useSystem(query: string): boolean {
  const follow = useCallback(
    (listener: () => void) => {
      if (typeof window.matchMedia !== "function") return () => {};
      const asked = window.matchMedia(query);
      asked.addEventListener("change", listener);
      return () => asked.removeEventListener("change", listener);
    },
    [query],
  );
  return useSyncExternalStore(follow, () => asks(query));
}

/** Whether the window is dark now, for libraries that take their theme in code. */
export function useDark(): boolean {
  const { theme } = useAppearance();
  const system = useSystem(DARK);
  return theme === "system" ? system : theme === "dark";
}

/** Whether things may only fade: the user's switch, or the system, asks for less motion. */
export const lessMotion = (): boolean => current.motion === "reduced" || asks(LESS_MOTION);

/** Whether the system itself asks for less motion, whatever the switch says. */
export const useSystemLessMotion = (): boolean => useSystem(LESS_MOTION);

/** A colour token's value now, as `rgb(…)`, for libraries that draw outside CSS. */
export function tokenColour(token: `--${string}`): string {
  const probe = document.createElement("span");
  probe.style.color = `var(${token})`;
  document.body.append(probe);
  const { color } = getComputedStyle(probe);
  probe.remove();
  return color;
}
