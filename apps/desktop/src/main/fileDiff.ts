// One changed file for Source control's side-by-side diff: its text before and after, on the side
// picked. What is staged is compared with the last commit; the rest, with what is staged, which
// is the last commit's when nothing is. The page names the file, and only one that is a change of
// the repository now is read; a link is shown as where it points, never followed.

import { constants } from "node:fs";
import { open, readlink, realpath } from "node:fs/promises";
import { dirname, join, sep } from "node:path";

import type { GitRunner } from "./git";
import { type Hunk, readHunks } from "./hunks";
import { type Change, findChange } from "./source";

export type Side = "staged" | "unstaged";

export type FileDiff =
  | {
      kind: "text";
      before: string;
      after: string;
      /** Those that can be staged, or unstaged, one by one; a commit's file has none. */
      hunks?: Hunk[];
    }
  | { kind: "binary" }
  | { kind: "large" }
  /** It has no change on that side now. */
  | { kind: "gone" }
  | { kind: "failed"; error: string };

/** The largest file shown, on either side. */
export const SIZE_LIMIT = 2 * 1024 * 1024;

class TooLarge extends Error {}

/** A file as git keeps it: `HEAD:src/a.ts`, or `:0:src/a.ts` for what is staged. */
export async function blob(run: GitRunner, top: string, name: string): Promise<string> {
  if (Number(await run(["cat-file", "-s", name], top)) > SIZE_LIMIT) throw new TooLarge();
  return run(["cat-file", "blob", name], top);
}

/** A file on the disk, inside the repository. */
async function onDisk(top: string, path: string): Promise<string> {
  const file = join(top, path);
  const root = await realpath(top);
  const folder = await realpath(dirname(file));
  if (folder !== root && !folder.startsWith(root + sep)) throw new Error("outside the repository");
  // Not through a link, and without waiting on a pipe.
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const handle = await open(file, flags).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ELOOP" || error.code === "EMLINK") return null;
    throw error;
  });
  if (handle === null) return readlink(file);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error("not a file");
    if (stat.size > SIZE_LIMIT) throw new TooLarge();
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

function sides(run: GitRunner, top: string, change: Change, side: Side) {
  const none = async () => "";
  const { path, from, staged, unstaged } = change;
  if (side === "staged") {
    return [
      staged === "added" ? none : () => blob(run, top, `HEAD:${from ?? path}`),
      staged === "deleted" ? none : () => blob(run, top, `:0:${path}`),
    ] as const;
  }
  const isNew = unstaged === "untracked" || (unstaged === "added" && staged === null);
  return [
    isNew
      ? none
      : unstaged === "conflicted"
        ? // Yours; there is none when only the other side has the file.
          () => blob(run, top, `:2:${path}`).catch((error) => {
            if (error instanceof TooLarge) throw error;
            return "";
          })
        : () => blob(run, top, `:0:${path}`),
    unstaged === "deleted"
      ? none
      : () =>
          onDisk(top, path).catch((error: NodeJS.ErrnoException) => {
            // A conflict where one side deleted it.
            if (unstaged === "conflicted" && error.code === "ENOENT") return "";
            throw error;
          }),
  ] as const;
}

/** The two texts as a diff, or why there is none to show. */
export async function compared(
  read: () => Promise<readonly [before: string, after: string] | FileDiff>,
): Promise<FileDiff> {
  try {
    const texts = await read();
    if ("kind" in texts) return texts;
    const [before, after] = texts;
    if (before.includes("\0") || after.includes("\0")) return { kind: "binary" };
    return { kind: "text", before, after };
  } catch (error) {
    if (error instanceof TooLarge) return { kind: "large" };
    return { kind: "failed", error: "This change can't be shown." };
  }
}

export async function readFileDiff(
  run: GitRunner,
  folder: string,
  path: string,
  side: Side,
): Promise<FileDiff> {
  let hunks: Hunk[] = [];
  const read = await compared(async () => {
    const found = await findChange(run, folder, path);
    if (found === null || found.change[side] === null) return { kind: "gone" };
    // Another repository in this one, or a folder with too many new files to list.
    if (path.endsWith("/")) return { kind: "failed", error: "A folder, not a file." };
    const [before, after] = sides(run, found.top, found.change, side);
    const texts = await Promise.all([before(), after()]);
    // Without them the file can still be staged whole. One read of a file that changed since the
    // texts were is right at the next read, and refused until then (hunks.ts).
    hunks = await readHunks(run, found.top, found.change, side).catch(() => []);
    return texts;
  });
  return read.kind === "text" ? { ...read, hunks } : read;
}
