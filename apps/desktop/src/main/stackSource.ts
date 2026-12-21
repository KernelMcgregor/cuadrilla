// Where a React 19 element was written, for an app that doesn't tag its elements (#56). React
// 19 keeps no `_debugSource`, but each fiber has a `_debugStack`: an Error made where its JSX
// ran. Its first frame in the app's own code points into the module the dev server served,
// whose source map gives the original file, line and column. The stack and the module come from the page,
// so only the page's own origin is read, within a size and a time limit.

import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";

/** The most a module or a source map may be. */
export const MODULE_LIMIT = 5 * 1024 * 1024;

/** How long a module or a source map may take. */
const FETCH_MS = 5_000;

export interface Frame {
  url: string;
  line: number;
  column: number;
}

/** A stack frame's location: `at name (url:line:col)` or `at url:line:col`. */
const FRAME = /^\s*at (?:.*? \()?(\S+?):(\d+):(\d+)\)?\s*$/;

/** Not the app's own code: dependencies, Vite's prebundled ones and its `/@…` modules. */
function isAppCode(url: URL): boolean {
  const path = url.pathname;
  if (path.includes("/node_modules/") || path.includes("/.vite/")) return false;
  return !path.startsWith("/@") || path.startsWith("/@fs/");
}

/** The frames of `stack` that may be the page's own code: on its origin, not a dependency. */
export function appFrames(stack: string, pageUrl: string): Frame[] {
  const origin = new URL(pageUrl).origin;
  const frames: Frame[] = [];
  for (const text of stack.split("\n")) {
    const match = FRAME.exec(text);
    if (match === null) continue;
    let url: URL;
    try {
      url = new URL(match[1]!);
    } catch {
      continue;
    }
    if (url.origin !== origin || !isAppCode(url)) continue;
    frames.push({ url: url.href, line: Number(match[2]), column: Number(match[3]) });
  }
  return frames;
}

/** How many of a stack's frames are tried: React's own come first, then the component's. */
const FRAMES_TRIED = 4;

/** The body of an http or https `url`, refused past `MODULE_LIMIT` or `timeout` ms. */
export async function fetchLimited(url: string, timeout = FETCH_MS): Promise<string> {
  if (!/^https?:/.test(url)) throw new Error(`only http and https are read, not ${url}`);
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout), redirect: "error" });
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > MODULE_LIMIT) throw new Error(`too large: ${url}`);
  const reader = response.body?.getReader();
  if (reader === undefined) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MODULE_LIMIT) {
      await reader.cancel();
      throw new Error(`too large: ${url}`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** The source map of `module`, served at `moduleUrl`: inline, or at a URL of the same origin. */
async function sourceMapOf(
  module: string,
  moduleUrl: string,
  fetchText: (url: string) => Promise<string>,
): Promise<string | null> {
  const link = /\/\/[#@] sourceMappingURL=(\S+)\s*$/.exec(module.trimEnd())?.[1];
  if (link === undefined) return null;
  const inline = /^data:application\/json[^,]*?(;base64)?,(.*)$/.exec(link);
  if (inline !== null) {
    return inline[1] ? Buffer.from(inline[2]!, "base64").toString("utf8") : decodeURIComponent(inline[2]!);
  }
  const url = new URL(link, moduleUrl);
  if (url.origin !== new URL(moduleUrl).origin) return null;
  return fetchText(url.href);
}

export interface StackSource {
  /** The original file, as the source map names it. */
  file: string;
  line: number;
  column: number;
}

/** The file a source map's source names, as the map writes it. An absolute path is the file's
 *  own (Vite's `/@fs/` taken off), as is a `file:` URL's. Anything else is a URL, relative to
 *  the module's: on its origin, the path from the dev server's root. */
function fileOf(source: string, moduleUrl: string): string {
  if (source.startsWith("/@fs/")) return source.slice("/@fs".length);
  if (source.startsWith("/")) return source;
  const url = new URL(source, moduleUrl);
  if (url.protocol === "file:") return decodeURIComponent(url.pathname);
  if (url.origin !== new URL(moduleUrl).origin) return source;
  const path = decodeURIComponent(url.pathname);
  return path.startsWith("/@fs/") ? path.slice("/@fs".length) : path.slice(1);
}

/** Where `frame` is in its original source, through its module's source map; null when it
 *  can't be told. */
async function original(
  frame: Frame,
  fetchText: (url: string) => Promise<string>,
): Promise<StackSource | null> {
  try {
    const json = await sourceMapOf(await fetchText(frame.url), frame.url, fetchText);
    if (json === null) return null;
    // Without a base URL, the sources come back as the map writes them (fileOf reads them).
    const map = new TraceMap(json);
    // Stack columns count from 1, source map columns from 0.
    const found = originalPositionFor(map, { line: frame.line, column: frame.column - 1 });
    if (found.source === null || found.line === null || found.column === null) return null;
    return { file: fileOf(found.source, frame.url), line: found.line, column: found.column + 1 };
  } catch {
    return null;
  }
}

/** Where the element of `stack` (a `_debugStack`) was written: the first of its frames that
 *  maps to the app's own source, not a dependency's; null when none does. */
export async function stackSource(
  stack: string | null,
  pageUrl: string,
  fetchText: (url: string) => Promise<string> = fetchLimited,
): Promise<StackSource | null> {
  if (stack === null) return null;
  for (const frame of appFrames(stack, pageUrl).slice(0, FRAMES_TRIED)) {
    const found = await original(frame, fetchText);
    if (found !== null && !found.file.split("/").includes("node_modules")) return found;
  }
  return null;
}
