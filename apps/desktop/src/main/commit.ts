// One commit of the graph, picked: who made it, its whole message and the files it changed, and one
// of those files before and after. A merge is compared with its first parent, and the first commit
// with nothing. The page names a commit by its full hash and a file by its path, and only a file
// that commit changed is read.

import { blob, compared, type FileDiff } from "./fileDiff";
import type { GitRunner } from "./git";
import { type ChangeKind, KINDS } from "./source";

export interface CommitFile {
  path: string;
  /** The path it was renamed or copied from. */
  from: string | null;
  kind: ChangeKind;
  /** Lines; null for a binary file. */
  added: number | null;
  removed: number | null;
}

export interface CommitDetails {
  hash: string;
  /** What it is compared with; null for the first commit. */
  parent: string | null;
  /** The whole message. */
  message: string;
  files: CommitFile[];
}

const HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** `git diff-tree --name-status -z`: a letter, then the path, or both paths of a rename. */
export function parseNames(text: string): Pick<CommitFile, "path" | "from" | "kind">[] {
  const parts = text.split("\0");
  const files: Pick<CommitFile, "path" | "from" | "kind">[] = [];
  for (let i = 0; i + 1 < parts.length; ) {
    const kind = KINDS[parts[i++][0]] ?? "modified";
    const from = kind === "renamed" || kind === "copied" ? parts[i++] : null;
    files.push({ path: parts[i++], from, kind });
  }
  return files;
}

/** `git diff-tree --numstat -z`: the lines of each path, a renamed one by its new path. */
export function parseLines(text: string): Map<string, [added: number | null, removed: number | null]> {
  const parts = text.split("\0");
  const lines = new Map<string, [number | null, number | null]>();
  const count = (field: string) => (field === "-" ? null : Number(field));
  for (let i = 0; i < parts.length; i++) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(parts[i]);
    if (match === null) continue;
    // A rename has both its paths after an empty one.
    const path = match[3] === "" ? parts[(i += 2)] : match[3];
    lines.set(path, [count(match[1]), count(match[2])]);
  }
  return lines;
}

async function read(run: GitRunner, folder: string, hash: string): Promise<CommitDetails> {
  if (!HASH.test(hash)) throw new Error("not a commit");
  const [parents, ...message] = (await run(["log", "-1", "--format=%P%n%B", hash, "--"], folder)).split("\n");
  const parent = parents.split(" ")[0] || null;
  const files = (form: string) =>
    run(
      [
        "diff-tree",
        "-r",
        "-M",
        "-z",
        "--no-commit-id",
        "--no-ext-diff",
        "--no-textconv",
        "--no-relative",
        form,
        ...(parent === null ? ["--root", hash] : [parent, hash]),
        "--",
      ],
      folder,
    );
  const [names, numbers] = await Promise.all([files("--name-status"), files("--numstat")]);
  const lines = parseLines(numbers);
  return {
    hash,
    parent,
    message: message.join("\n").trim(),
    files: parseNames(names).map((file) => {
      const [added, removed] = lines.get(file.path) ?? [null, null];
      return { ...file, added, removed };
    }),
  };
}

/** Null when it can't be read, as when it is gone. */
export const readCommit = (
  run: GitRunner,
  folder: string,
  hash: string,
): Promise<CommitDetails | null> => read(run, folder, hash).catch(() => null);

export function readCommitDiff(
  run: GitRunner,
  folder: string,
  hash: string,
  path: string,
): Promise<FileDiff> {
  return compared(async () => {
    const { parent, files } = await read(run, folder, hash);
    const file = files.find((each) => each.path === path);
    if (file === undefined) return { kind: "gone" };
    return Promise.all([
      file.kind === "added" || parent === null ? "" : blob(run, folder, `${parent}:${file.from ?? path}`),
      file.kind === "deleted" ? "" : blob(run, folder, `${hash}:${path}`),
    ]);
  });
}
