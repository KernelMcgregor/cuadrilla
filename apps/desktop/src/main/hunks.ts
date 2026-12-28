// The hunks of a changed file, for Stage hunk and Unstage hunk in Source control's diff. Git makes
// them, with one line of context, so that changes a few lines apart are chosen apart. The page
// names a hunk by its header and by what its lines are; it is looked up again when it is staged, so
// one that changed since is refused, and what is applied is always git's own patch, never the
// page's text.

import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Side } from "./fileDiff";
import type { GitRunner } from "./git";
import type { Change } from "./source";

export interface Hunk {
  /** Where it is on both sides: `@@ -14,3 +14,5 @@`. */
  header: string;
  /** What its lines are, hashed. */
  id: string;
}

interface Patch {
  /** The lines that name the file. */
  file: string;
  hunks: (Hunk & { text: string })[];
}

const HEADER = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/;

/** Whether the side has a text before and after to choose from. A new file and a deleted one are a
 *  single hunk, which Stage takes, and a conflict is staged once it is resolved. */
const hasHunks = (change: Change, side: Side): boolean =>
  ["modified", "renamed", "copied"].includes(change[side] ?? "");

/** The `git diff` of one side, the same whatever the user's settings for diffs are. */
function diffArgs({ path, from }: Change, side: Side, output: string[]): string[] {
  const how = [
    "--literal-pathspecs",
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--unified=1",
    "--inter-hunk-context=0",
    ...output,
  ];
  // By their contents, a renamed file is compared with its old name.
  return side === "staged"
    ? [...how, `HEAD:${from ?? path}`, `:0:${path}`]
    : [...how, "--", path];
}

/** One file's patch in its hunks; null when it isn't the change of one file's lines. `patch` has a
 *  character per byte, as a file may be in any encoding. */
export function splitPatch(patch: string): Patch | null {
  const lines = patch.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const start = lines.findIndex((line) => HEADER.test(line));
  if (start === -1 || lines.slice(start).some((line) => line.startsWith("diff --git "))) return null;
  const name = lines.slice(0, start).find((line) => line.startsWith("+++ "))?.slice(4);
  // `/dev/null` when it is deleted. Git quotes a name that has unusual characters.
  if (name === undefined || !/^"?b\//.test(name)) return null;
  const old = name.replace(/^("?)b\//, "$1a/");
  // Only the lines: a changed mode or name isn't the hunk's.
  const file = `diff --git ${old.replace(/\t$/, "")} ${name.replace(/\t$/, "")}\n--- ${old}\n+++ ${name}\n`;
  const hunks: Patch["hunks"] = [];
  let at = start;
  while (at < lines.length) {
    let end = at + 1;
    while (end < lines.length && !lines[end].startsWith("@@ ")) end++;
    const body = lines.slice(at + 1, end).join("\n");
    hunks.push({
      header: HEADER.exec(lines[at])?.[0] ?? lines[at],
      id: createHash("sha256").update(body, "latin1").digest("hex"),
      text: `${lines.slice(at, end).join("\n")}\n`,
    });
    at = end;
  }
  return { file, hunks };
}

/** Runs `work` with a folder of its own for a patch: through a file, its bytes stay as they are. */
async function withFolder<T>(work: (folder: string) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), "cuadrilla-hunk-"));
  try {
    return await work(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function readPatch(
  run: GitRunner,
  top: string,
  change: Change,
  side: Side,
  folder: string,
): Promise<Patch | null> {
  if (!hasHunks(change, side)) return null;
  const file = join(folder, "diff");
  await run(diffArgs(change, side, [`--output=${file}`]), top);
  return splitPatch(await readFile(file, "latin1"));
}

/** The file's hunks on that side, in order; none when it can only be staged whole. */
export async function readHunks(
  run: GitRunner,
  top: string,
  change: Change,
  side: Side,
): Promise<Hunk[]> {
  if (!hasHunks(change, side)) return [];
  const patch = await withFolder((folder) => readPatch(run, top, change, side, folder));
  return patch?.hunks.map(({ header, id }) => ({ header, id })) ?? [];
}

/** Stages one hunk of what isn't staged, or takes one out of what is. The file on the disk stays
 *  as it is. What it refused, or null when it is done. */
export function applyHunk(
  run: GitRunner,
  act: GitRunner,
  top: string,
  change: Change,
  side: Side,
  { header, id }: Hunk,
): Promise<string | null> {
  return withFolder(async (folder) => {
    const patch = await readPatch(run, top, change, side, folder);
    const hunk = patch?.hunks.find((each) => each.header === header && each.id === id);
    if (!patch || !hunk) return `That hunk of ${change.path} has changed since. Look at it again.`;
    const file = join(folder, "hunk");
    await writeFile(file, patch.file + hunk.text, "latin1");
    const reverse = side === "staged" ? ["--reverse"] : [];
    await act(["apply", "--cached", "--whitespace=nowarn", ...reverse, file], top);
    return null;
  });
}
