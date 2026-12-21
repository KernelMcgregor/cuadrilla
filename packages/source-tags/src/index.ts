// A Vite plugin that tags each JSX host element (`<div>`, `<button>`, not `<Card>`) with the
// file, line and column that made it: `data-source="src/App.tsx:12:7"`. The desktop app's
// preview reads it when you select an element, so an agent is told where to change it (#56).
// It runs in the dev server only, before the JSX transform, and parses with Vite's own parser.

import { existsSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

import MagicString, { type SourceMap } from "magic-string";
import { parseAst, type Plugin } from "vite";

export const ATTRIBUTE = "data-source";

export interface SourceTagsOptions {
  /** What the paths are relative to: by default the repo's top (the nearest folder with a
   *  `.git`, which in a worktree is a file), else Vite's root. */
  root?: string;
}

/** The nearest folder from `dir` up that has a `.git`, or null. */
export function repoRoot(dir: string): string | null {
  for (let at = dir; ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) return null;
  }
}

interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && typeof (value as Node).type === "string";

/** Every node under `node`, depth first. */
function* walk(node: Node): Generator<Node> {
  yield node;
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const each of value) if (isNode(each)) yield* walk(each);
    } else if (isNode(value)) {
      yield* walk(value);
    }
  }
}

/** A host element's name: lowercase, as React renders it to the DOM itself. */
function hostName(opening: Node): Node | null {
  const name = opening.name;
  if (!isNode(name) || name.type !== "JSXIdentifier") return null;
  return /^[a-z]/.test(String(name.name)) ? name : null;
}

function tagged(opening: Node): boolean {
  const attributes = Array.isArray(opening.attributes) ? opening.attributes : [];
  return attributes.some(
    (attribute) =>
      isNode(attribute) &&
      attribute.type === "JSXAttribute" &&
      isNode(attribute.name) &&
      attribute.name.name === ATTRIBUTE,
  );
}

const escaped = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** `code` with each untagged host element tagged as made at `path:line:col`, with its source
 *  map; null when there is nothing to tag. `filename` tells the parser JSX from TSX. Throws
 *  when the code doesn't parse. */
export function tagSource(
  code: string,
  filename: string,
  path: string,
): { code: string; map: SourceMap } | null {
  const lang = /\.tsx$/.test(filename) ? "tsx" : "jsx";
  const program = parseAst(code, { lang }) as unknown as Node;
  // The line starts, to turn an offset into a line and column (both from 1).
  const lineStarts = [0];
  for (let at = code.indexOf("\n"); at !== -1; at = code.indexOf("\n", at + 1)) {
    lineStarts.push(at + 1);
  }
  const position = (offset: number) => {
    let line = lineStarts.length - 1;
    while (lineStarts[line]! > offset) line -= 1;
    return `${line + 1}:${offset - lineStarts[line]! + 1}`;
  };
  const out = new MagicString(code);
  let changed = false;
  for (const node of walk(program)) {
    if (node.type !== "JSXOpeningElement" || tagged(node)) continue;
    const name = hostName(node);
    if (name === null) continue;
    out.appendLeft(name.end, ` ${ATTRIBUTE}="${escaped(`${path}:${position(node.start)}`)}"`);
    changed = true;
  }
  if (!changed) return null;
  return { code: out.toString(), map: out.generateMap({ hires: true, source: filename }) };
}

/** The plugin. Add it to the app's Vite config: `plugins: [sourceTags(), react()]`. */
export function sourceTags(options: SourceTagsOptions = {}): Plugin {
  let root = options.root ?? "";
  return {
    name: "openfleet-source-tags",
    apply: "serve",
    enforce: "pre",
    configResolved(config) {
      if (options.root === undefined) root = repoRoot(config.root) ?? config.root;
    },
    transform(code, id) {
      const file = id.split("?")[0]!;
      if (file.startsWith("\0") || !/\.[jt]sx$/.test(file)) return null;
      if (file.split(/[\\/]/).includes("node_modules")) return null;
      const path = relative(root, file).split(sep).join("/");
      try {
        return tagSource(code, file, path);
      } catch {
        // Not ours to report: the JSX transform after this says what is wrong with it.
        return null;
      }
    },
  };
}
