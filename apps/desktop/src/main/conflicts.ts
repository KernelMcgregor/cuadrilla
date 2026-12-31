// The conflicts of a merge, a rebase, a cherry-pick or a revert that Git left unfinished, in your
// checkout or in a chat's worktree (docs/design/47, ADR 0033). Git holds the state: what is in
// conflict and what was marked resolved is in the index, and each file has both sides between
// markers until one is chosen. Each choice is written into the file at once, so nothing is lost with
// the window; which part of the file it was is kept here only, and a file changed by something else
// is read anew.
//
// "Yours" is the branch you are on, and "theirs" what comes into it. A rebase replays your commits
// on the other branch, so there Git's own "ours" is theirs: `sidesOf` puts that right.

import { constants } from "node:fs";
import { type FileHandle, open, readFile, realpath } from "node:fs/promises";
import { dirname, join, sep } from "node:path";

import { SIZE_LIMIT } from "./fileDiff";
import type { GitRunner } from "./git";
import { type SourceControl, type SyncResult, topOf } from "./source";

export type Operation = "merge" | "rebase" | "cherry-pick" | "revert";
export type WhichSide = "yours" | "theirs";

export interface ConflictFile {
  path: string;
  /** Marked resolved: staged. */
  resolved: boolean;
  /** How many conflicts it has and how many are left; a file to take from one side whole has one. In
   *  one that something else resolved there are none: it is only to review. */
  total: number;
  left: number;
}

export interface ConflictState {
  /** Null: files are in conflict with nothing to finish or abort, as after a stash is applied. */
  operation: Operation | null;
  /** The branches the sides are of, or a commit's short hash. */
  yours: string;
  theirs: string;
  /** Those left first, each in the order of their paths. */
  files: ConflictFile[];
}

export interface Conflict {
  yours: string;
  theirs: string;
  /** What the file has in its place; null: it isn't resolved. */
  result: string | null;
}

export type ConflictedFile = { about: Record<WhichSide, string | null> } & (
  | {
      kind: "text";
      conflicts: Conflict[];
    }
  /** Taken whole from one side: `missing`, the side that deleted it, when one did. */
  | { kind: "whole"; missing: WhichSide | null }
);

export type ConflictedFileResult = ConflictedFile | { kind: "gone" } | { kind: "failed"; error: string };

type Region = Conflict & { raw: string };
type Part = string | Region;

const START = /^<{7}( |\r?\n?$)/;
const BASE = /^\|{7}( |\r?\n?$)/;
const MIDDLE = /^={7}\r?\n?$/;
const END = /^>{7}( |\r?\n?$)/;

/** The file's text between and inside its conflicts; null when its markers can't be told for sure.
 *  `swapped`: the first side is theirs. `whole`: both sides' own files, Git's first one first: a line
 *  of seven equals signs may be a heading's in one of them, and only one split has each side's
 *  text in its file. */
export function parseConflicts(text: string, swapped = false, whole?: readonly [string, string]): Part[] | null {
  const parts: Part[] = [];
  let plain = "";
  let inside: string[] | null = null;
  let start = "";
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    if (inside === null) {
      if (END.test(line)) return null;
      if (!START.test(line)) {
        plain += line;
        continue;
      }
      if (plain !== "") parts.push(plain);
      [plain, start, inside] = ["", line, []];
    } else if (START.test(line)) return null;
    else if (!END.test(line)) inside.push(line);
    else {
      const sides = split(inside, whole);
      if (sides === null) return null;
      const [yours, theirs] = swapped ? sides.toReversed() : sides;
      parts.push({ yours, theirs, result: null, raw: start + inside.join("") + line });
      inside = null;
    }
  }
  if (inside !== null) return null;
  if (plain !== "") parts.push(plain);
  return parts;
}

/** The two sides of one conflict, from the lines between its outer markers. */
function split(lines: readonly string[], whole?: readonly [string, string]): [string, string] | null {
  const base = lines.findIndex((line) => BASE.test(line));
  const found = lines.flatMap((line, at): [string, string][] =>
    MIDDLE.test(line) && at > base
      ? [[lines.slice(0, base === -1 ? at : base).join(""), lines.slice(at + 1).join("")]]
      : [],
  );
  if (found.length === 1) return found[0];
  if (whole === undefined) return null;
  const plain = (text: string) => text.replace(/\r\n/g, "\n");
  const files = whole.map(plain);
  const fit = found.filter((sides) => sides.every((side, at) => files[at].includes(plain(side))));
  return fit.length === 1 ? fit[0] : null;
}

const joined = (parts: readonly Part[]) =>
  parts.map((part) => (typeof part === "string" ? part : (part.result ?? part.raw))).join("");

const regionsOf = (parts: readonly Part[]) => parts.filter((part): part is Region => typeof part !== "string");

/** A file's stages in the index: 1 where both started, 2 Git's "ours", 3 its "theirs". */
type Stages = Partial<Record<1 | 2 | 3, { mode: string; oid: string }>>;

/** `git ls-files -z` with `--unmerged` or `--resolve-undo`: `<mode> <hash> <stage>\t<path>`. */
function parseStages(text: string): Map<string, Stages> {
  const files = new Map<string, Stages>();
  for (const entry of text.split("\0")) {
    const match = /^(\d+) ([0-9a-f]+) ([123])\t([\s\S]+)$/.exec(entry);
    if (match === null) continue;
    const [, mode, oid, stage, path] = match;
    const stages = files.get(path) ?? {};
    stages[Number(stage) as 1 | 2 | 3] = { mode, oid };
    files.set(path, stages);
  }
  return files;
}

const isFile = (mode: string | undefined) => mode === "100644" || mode === "100755";

/** What was read of an unfinished merge. */
interface Found {
  top: string;
  operation: Operation | null;
  /** The commit that comes in, or in a rebase the one that is replayed. */
  incoming: string | null;
  names: Record<WhichSide, string>;
  unmerged: Map<string, Stages>;
  /** Marked resolved, with what they had. */
  resolved: Map<string, Stages>;
}

/** Git's stage of each side. */
const sidesOf = (operation: Operation | null): Record<WhichSide, 2 | 3> =>
  operation === "rebase" ? { yours: 3, theirs: 2 } : { yours: 2, theirs: 3 };

const GONE = "There is nothing to resolve here now.";
const CHANGED = "The file has changed since: look at it again.";
const markers = (path: string) => `${path} still has a conflict: choose for each, then mark it resolved.`;

export class Conflicts {
  /** What each file was, while it holds only what was chosen here. */
  private readonly kept = new Map<string, Part[]>();

  /** `run` reads; `act` changes something, and gives git's reason when it fails. */
  constructor(
    private readonly source: SourceControl,
    private readonly run: GitRunner,
    private readonly act: GitRunner,
  ) {}

  /** Null while nothing is in conflict, and no merge or rebase is unfinished. */
  async read(folder: string): Promise<ConflictState | null> {
    const found = await this.find(folder);
    if (found === null) return null;
    const files: ConflictFile[] = [];
    for (const [path, stages] of found.unmerged) {
      const parts = await this.partsOf(found, path, stages);
      const regions = parts === null ? null : regionsOf(parts);
      const left = regions === null ? 1 : regions.filter(({ result }) => result === null).length;
      files.push({ path, resolved: false, total: regions?.length ?? 1, left });
    }
    for (const path of found.resolved.keys()) files.push({ path, resolved: true, total: 0, left: 0 });
    return { operation: found.operation, ...found.names, files };
  }

  /** One file in conflict, with both sides of each. */
  async file(folder: string, path: string): Promise<ConflictedFileResult> {
    try {
      const found = await this.find(folder);
      const stages = found?.unmerged.get(path);
      if (found === null || stages === undefined) return { kind: "gone" };
      const about = await this.about(found, path);
      const parts = await this.partsOf(found, path, stages);
      if (parts !== null) {
        const conflicts = regionsOf(parts).map(({ yours, theirs, result }) => ({ yours, theirs, result }));
        return { kind: "text", about, conflicts };
      }
      const side = sidesOf(found.operation);
      const missing = (["yours", "theirs"] as const).find((each) => stages[side[each]] === undefined);
      return { kind: "whole", about, missing: missing ?? null };
    } catch {
      return { kind: "failed", error: "This file can't be read." };
    }
  }

  /** Puts `result` in the place of the file's conflict number `index`; null puts both sides back.
   *  `seen`: both its sides as they were shown, refused when another is there now. */
  choose(
    folder: string,
    path: string,
    index: number,
    result: string | null,
    seen: Pick<Conflict, WhichSide>,
  ): Promise<SyncResult> {
    return this.source.alone(folder, async () => {
      const found = await this.find(folder);
      const stages = found?.unmerged.get(path);
      if (found === null || stages === undefined) return GONE;
      const parts = await this.partsOf(found, path, stages);
      const region = parts === null ? undefined : regionsOf(parts)[index];
      if (parts === null || region?.yours !== seen.yours || region.theirs !== seen.theirs) return CHANGED;
      const next = parts.map((part) =>
        part === region ? { ...region, result: result === null ? null : fitted(result, region) } : part,
      );
      await write(found.top, path, joined(parts), joined(next));
      this.kept.set(this.key(found, path, stages), next);
      return null;
    });
  }

  /** Takes the whole file from one side, which deletes it where that side did, and marks it resolved. */
  keep(folder: string, path: string, which: WhichSide): Promise<SyncResult> {
    return this.source.alone(folder, async () => {
      const found = await this.find(folder);
      const stages = found?.unmerged.get(path);
      if (found === null || stages === undefined) return GONE;
      const stage = sidesOf(found.operation)[which];
      if (Object.values(stages).some(({ mode }) => mode === "160000"))
        return `${path} is a repository of its own: resolve it in a terminal.`;
      if (stages[stage] === undefined) {
        await this.act(["--literal-pathspecs", "rm", "-q", "-f", "--", path], found.top);
        return null;
      }
      const flag = stage === 2 ? "--ours" : "--theirs";
      await this.act(["--literal-pathspecs", "checkout", "-q", flag, "--", path], found.top);
      await this.act(["--literal-pathspecs", "add", "--", path], found.top);
      return null;
    });
  }

  /** Marks the file resolved, as it is on the disk. */
  resolve(folder: string, path: string): Promise<SyncResult> {
    return this.source.alone(folder, async () => {
      const found = await this.find(folder);
      const stages = found?.unmerged.get(path);
      if (found === null || stages === undefined) return GONE;
      const parts = await this.partsOf(found, path, stages);
      if (parts === null || regionsOf(parts).some(({ result }) => result === null)) return markers(path);
      await this.act(["--literal-pathspecs", "add", "-A", "--", path], found.top);
      return null;
    });
  }

  /** Puts the conflicts of these files back as Git made them, whatever they were resolved to. */
  reopen(folder: string, paths: readonly string[]): Promise<SyncResult> {
    return this.source.alone(folder, async () => {
      const found = await this.find(folder);
      if (found === null) return GONE;
      const known = paths.filter((path) => found.unmerged.has(path) || found.resolved.has(path));
      if (known.length === 0) return GONE;
      await this.act(["--literal-pathspecs", "checkout", "-q", "--merge", "--", ...known], found.top);
      return null;
    });
  }

  /** Commits the merge, or goes on with the rebase, which may stop at the next conflict. */
  finish(folder: string): Promise<SyncResult> {
    return this.source.alone(folder, async () => {
      const found = await this.find(folder);
      if (found === null || found.operation === null) return GONE;
      const [left] = found.unmerged.keys();
      if (left !== undefined) return `${left} is still in conflict: resolve it first.`;
      const resolved = [...found.resolved.keys()];
      if (resolved.length > 0) {
        const args = ["--literal-pathspecs", "diff", "--name-only", "-z", "--", ...resolved];
        const [changed] = (await this.run(args, found.top)).split("\0");
        if (changed) return `${changed} has changed since you marked it resolved: stage it again.`;
      }
      if (found.operation === "merge") {
        // Git's list of what was in conflict is a comment in the message: it is left out.
        await this.act(["commit", "-q", "--no-edit", "--cleanup=strip"], found.top);
        return null;
      }
      let at = found.incoming;
      for (let step = "--continue"; ; step = "--skip") {
        try {
          await this.act(["-c", "core.editor=true", found.operation, step], found.top);
          return null;
        } catch (error) {
          const next = await this.find(folder);
          if (next !== null && next.unmerged.size > 0) return null;
          // A pick stops too where nothing is left to commit, as when yours was kept: it goes on.
          const empty = next?.operation === "cherry-pick" && (await this.holdsNothing(found.top));
          // One that couldn't be skipped is still there.
          if (!empty || (step === "--skip" && next.incoming === at)) throw error;
          at = next.incoming;
        }
      }
    });
  }

  /** Puts everything back as it was before. */
  abort(folder: string): Promise<SyncResult> {
    return this.source.alone(folder, async () => {
      const found = await this.find(folder);
      if (found === null || found.operation === null) return GONE;
      const abort = () => this.act([found.operation!, "--abort"], found.top);
      try {
        await abort();
      } catch (error) {
        // Git won't throw away a file that changed after it was staged: these are the merge's own.
        const files = [...found.resolved.keys()];
        if (files.length === 0) throw error;
        await this.act(["--literal-pathspecs", "add", "-A", "--", ...files], found.top);
        await abort();
      }
      return null;
    });
  }

  /** Whether a commit now would change nothing. */
  private holdsNothing = (top: string) =>
    this.run(["diff", "--cached", "--quiet"], top).then(
      () => true,
      () => false,
    );

  private async find(folder: string): Promise<Found | null> {
    const top = await topOf(this.run, folder).catch(() => null);
    if (top === null) return null;
    const line = (...args: string[]) =>
      this.run(args, top).then(
        (out) => out.replace(/\r?\n$/, ""),
        () => "",
      );
    const [dir, unmerged, undone] = await Promise.all([
      line("rev-parse", "--absolute-git-dir"),
      this.run(["ls-files", "--unmerged", "-z"], top).then(parseStages),
      this.run(["ls-files", "--resolve-undo", "-z"], top).then(parseStages),
    ]);
    const text = (name: string) =>
      readFile(join(dir, name), "utf8").then(
        (content) => content.trim(),
        () => null,
      );
    const branch = (await line("symbolic-ref", "--quiet", "--short", "HEAD")) || (await line("rev-parse", "--short", "HEAD"));
    const by = (from: Partial<Found> & Pick<Found, "operation" | "incoming" | "names">): Found => {
      // What an earlier merge resolved may still be listed: only while one is unfinished is it of this.
      const resolved = from.operation === null ? [] : [...undone].filter(([path]) => !unmerged.has(path));
      return { top, unmerged, resolved: new Map(resolved), ...from };
    };
    const short = async (hash: string) => {
      const refs = await line("for-each-ref", "--count=1", "--format=%(refname:short)", `--points-at=${hash}`, "refs/heads", "refs/remotes");
      return refs || hash.slice(0, 7);
    };

    const merge = (await text("MERGE_HEAD"))?.split("\n")[0];
    if (merge) {
      const said = /^Merge (?:remote-tracking )?branch '([^']+)'/.exec((await text("MERGE_MSG")) ?? "")?.[1];
      return by({ operation: "merge", incoming: merge, names: { yours: branch, theirs: said ?? (await short(merge)) } });
    }
    for (const folder of ["rebase-merge", "rebase-apply"]) {
      const onto = await text(`${folder}/onto`);
      if (!onto) continue;
      const head = (await text(`${folder}/head-name`))?.replace(/^refs\/heads\//, "") ?? branch;
      return by({ operation: "rebase", incoming: await text("REBASE_HEAD"), names: { yours: head, theirs: await short(onto) } });
    }
    for (const [name, operation] of [["CHERRY_PICK_HEAD", "cherry-pick"], ["REVERT_HEAD", "revert"]] as const) {
      const commit = await text(name);
      if (commit) return by({ operation, incoming: commit, names: { yours: branch, theirs: commit.slice(0, 7) } });
    }
    if (unmerged.size === 0) return null;
    return by({ operation: null, incoming: null, names: { yours: branch, theirs: "the other side" } });
  }

  /** The subject of the last commit of each side that changed the file. */
  private async about(found: Found, path: string): Promise<Record<WhichSide, string | null>> {
    const { incoming, operation, top } = found;
    if (incoming === null) return { yours: null, theirs: null };
    const last = async (range: string[]) =>
      (await this.run(["--literal-pathspecs", "log", "-1", "--no-merges", "--format=%s", ...range, "--", path], top).catch(() => "")).trim() || null;
    if (operation === "merge")
      return { yours: await last([`${incoming}..HEAD`]), theirs: await last([`HEAD..${incoming}`]) };
    const picked = await last([incoming]);
    return operation === "rebase" ? { yours: picked, theirs: await last(["HEAD"]) } : { yours: await last(["HEAD"]), theirs: picked };
  }

  private key = ({ top }: Found, path: string, stages: Stages) =>
    [top, path, stages[1]?.oid, stages[2]?.oid, stages[3]?.oid].join("\0");

  /** The file as text with its conflicts; null for one to take whole from a side: one side deleted
   *  it, or it is no text, or Git was told not to merge it. */
  private async partsOf(found: Found, path: string, stages: Stages): Promise<Part[] | null> {
    if (!isFile(stages[2]?.mode) || !isFile(stages[3]?.mode)) return null;
    const text = await readText(found.top, path);
    if (text === null) return null;
    const key = this.key(found, path, stages);
    const kept = this.kept.get(key);
    if (kept !== undefined && joined(kept) === text) return kept;
    const swapped = found.operation === "rebase";
    const stage = (at: 2 | 3) => this.run(["cat-file", "blob", stages[at]!.oid], found.top);
    const parts = parseConflicts(text, swapped) ?? parseConflicts(text, swapped, [await stage(2), await stage(3)]);
    if (parts === null) return null;
    if (regionsOf(parts).length === 0) {
      // As Git leaves one that it doesn't merge: nobody has resolved it.
      const ours = await this.run(["rev-parse", `:2:${path}`], found.top);
      const own = await this.run(["hash-object", `--path=${path}`, "--", join(found.top, path)], found.top);
      if (ours.trim() === own.trim() && !(kept !== undefined && regionsOf(kept).length > 0)) return null;
    }
    this.kept.set(key, parts);
    return parts;
  }
}

/** The result with the file's own line ends, and one at its end where the sides have it. */
function fitted(result: string, { yours, theirs }: Region): string {
  const sides = yours + theirs;
  const ended = result !== "" && !result.endsWith("\n") && sides.endsWith("\n") ? `${result}\n` : result;
  // One that has some already, as in a file of both kinds, is as it should be.
  return sides.includes("\r\n") && !result.includes("\r\n") ? ended.replace(/\r?\n/g, "\r\n") : ended;
}

/** Opens a file of the repository, never through a link nor outside it. */
async function openInside(top: string, path: string, flags: number): Promise<FileHandle> {
  const file = join(top, path);
  const root = await realpath(top);
  const folder = await realpath(dirname(file));
  if (folder !== root && !folder.startsWith(root + sep)) throw new Error("outside the repository");
  return open(file, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK);
}

/** The file's text; null when it isn't there, is too large, or is no UTF-8 text. */
async function readText(top: string, path: string): Promise<string | null> {
  const handle = await openInside(top, path, constants.O_RDONLY).catch(() => null);
  if (handle === null) return null;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > SIZE_LIMIT) return null;
    const bytes = await handle.readFile();
    const text = bytes.toString("utf8");
    return text.includes("\0") || !Buffer.from(text, "utf8").equals(bytes) ? null : text;
  } finally {
    await handle.close();
  }
}

/** Writes the file in place, if it still is as it was read. */
async function write(top: string, path: string, before: string, after: string): Promise<void> {
  const handle = await openInside(top, path, constants.O_RDWR);
  try {
    if ((await handle.readFile("utf8")) !== before) throw new Error(CHANGED);
    const bytes = Buffer.from(after, "utf8");
    await handle.write(bytes, 0, bytes.length, 0);
    await handle.truncate(bytes.length);
  } finally {
    await handle.close();
  }
}
