// The files of a window's folder, for the command palette: their paths, and the text of one. The
// folder is the main process's own; the page names only a path in it, checked here.

import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

import type { GitRunner } from "./git";

export interface FileList {
  /** Relative to the folder, with `/`. */
  paths: string[];
  /** There are more than the limit: the rest are left out. */
  truncated: boolean;
}

export const MAX_FILES = 50_000;
/** The largest file shown. */
export const MAX_BYTES = 1024 * 1024;

/** In a repository, what Git tracks and what is new, without what it ignores. Without Git, a
 *  walk that leaves out hidden folders and installed dependencies. */
export async function listFiles(
  run: GitRunner,
  folder: string,
  limit = MAX_FILES,
): Promise<FileList> {
  const list = async (...which: string[]) =>
    (await run(["ls-files", "-z", ...which], folder)).split("\0").filter((path) => path !== "");
  const paths = await Promise.all([
    list("--cached", "--others", "--exclude-standard"),
    list("--deleted"),
  ]).then(
    // A set: a file in a merge conflict is listed once per side.
    ([listed, deleted]) => {
      const gone = new Set(deleted);
      return [...new Set(listed)].filter((path) => !gone.has(path));
    },
    () => walk(folder, limit + 1),
  );
  return { paths: paths.slice(0, limit), truncated: paths.length > limit };
}

const SKIPPED = new Set(["node_modules", "__pycache__"]);

/** Up to `limit` files, those nearest the top first. Links are not followed. */
async function walk(folder: string, limit: number): Promise<string[]> {
  const paths: string[] = [];
  const queue = [""];
  for (const dir of queue) {
    // A folder that can't be read is left out.
    const entries = await readdir(join(folder, dir), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
      if (entry.isFile()) paths.push(path);
      else if (entry.isDirectory() && !entry.name.startsWith(".") && !SKIPPED.has(entry.name)) {
        queue.push(path);
      }
      if (paths.length === limit) return paths;
    }
  }
  return paths;
}

/** The text of a file in the folder; a thrown error says why not, in words for the user. */
export async function readText(folder: string, path: string): Promise<string> {
  const outside = new Error(`${path} is outside the folder.`);
  if (isAbsolute(path)) throw outside;
  const root = await realpath(folder);
  // Without links, so one that leads out of the folder is refused too.
  const file = await realpath(join(root, path)).catch(() => {
    throw new Error(`${path} is no longer there.`);
  });
  const inside = relative(root, file);
  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw outside;
  const found = await stat(file);
  if (!found.isFile()) throw new Error(`${path} is not a file.`);
  if (found.size > MAX_BYTES) {
    const size = (found.size / MAX_BYTES).toFixed(1);
    throw new Error(`${path} is too large to show here (${size} MB).`);
  }
  const bytes = await readFile(file);
  if (bytes.includes(0)) throw new Error(`${path} is not a text file.`);
  return bytes.toString("utf8");
}
