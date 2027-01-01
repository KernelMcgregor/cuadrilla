// The tokens of tokens.css, as each theme resolves them.

import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(__dirname, "../../src/renderer/design/tokens.css"), "utf8");

function read(theme: "light" | "dark"): Record<string, string> {
  // The first value is the usual one; later ones are of a setting, such as less motion.
  const raw = new Map(
    [...css.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)].map(([, name, value]) => [name, value] as const).reverse(),
  );
  const resolve = (value: string): string => {
    const pair = /^light-dark\((.+?),\s*(.+)\)$/.exec(value);
    const side = pair === null ? value : theme === "light" ? pair[1] : pair[2];
    const other = /^var\((--[\w-]+)\)$/.exec(side);
    return other === null ? side : resolve(raw.get(other[1]) ?? "");
  };
  return Object.fromEntries([...raw].map(([name, value]) => [name, resolve(value)]));
}

export const tokens = { light: read("light"), dark: read("dark") };
