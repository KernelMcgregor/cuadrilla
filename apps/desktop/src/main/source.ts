// The Source control view's data and its actions, as in VS Code (ADR 0013): the window's folder's
// branch, its uncommitted changes, the commits to push and to pull; Fetch, Pull and Push, and Add
// remote for a folder without one; and Stage and Unstage, a file or a hunk of it, Discard and
// Commit. Always the window's own folder; a file the renderer names must be one of its changes.
// `git` is injected, so the tests run it against a local bare remote.

import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { GitRunner } from "./git";
import { applyHunk, type Hunk } from "./hunks";

/** A place git can clone from or push to: a URL, `git@host:owner/my-app.git` or an absolute
 * path. Never an option (`--upload-pack=…`), nor `ext::…`, which is a command, not a place. */
export function isRepositoryUrl(url: string): boolean {
  const isUrl = /^(https?|ssh|git|file):\/\/[^\s/]*\/\S/i.test(url);
  const isScp = /^[^\s/:-][^\s/:]*:(?!:)\S+$/.test(url) && !url.includes("://");
  return isUrl || isScp || isAbsolute(url);
}

export type ChangeKind =
  "modified" | "added" | "deleted" | "renamed" | "copied" | "untracked" | "conflicted";

export interface Change {
  path: string;
  /** The path it was renamed or copied from. */
  from: string | null;
  /** What the next commit does to it; null when none of it is staged. */
  staged: ChangeKind | null;
  /** What changed in it since, or in all when none is staged; null when nothing did. */
  unstaged: ChangeKind | null;
}

export interface SourceCommit {
  hash: string;
  message: string;
  author: string;
  /** ISO 8601. */
  committerDate: string;
}

export interface Stash {
  hash: string;
  /** What it was named, else the commit it was made on. */
  message: string;
  /** The branch it was made on; null for a detached head, or when git doesn't say. */
  branch: string | null;
  /** ISO 8601. */
  date: string;
}

export interface SourceState {
  /** Null for a detached head. */
  branch: string | null;
  /** The short hash checked out; null before the first commit. */
  head: string | null;
  /** `origin/main`; null when the branch has none. */
  upstream: string | null;
  remotes: string[];
  /** Commits to push and to pull; null without an upstream. */
  ahead: number | null;
  behind: number | null;
  changes: Change[];
  /** The newest first, at most LIST_LIMIT of each. */
  toPush: SourceCommit[];
  toPull: SourceCommit[];
  /** The newest first. */
  stashes: Stash[];
}

/** How many commits each list shows; the counts say how many there are. */
export const LIST_LIMIT = 50;

const FIELD = "\x1f";
const RECORD = "\x1e";

/** Git's letters. */
export const KINDS: Record<string, ChangeKind> = {
  M: "modified",
  T: "modified",
  A: "added",
  D: "deleted",
  R: "renamed",
  C: "copied",
};

/** Splits `line` at its first `count` spaces: the fields, then the rest, since a path may hold
 *  spaces. */
function fields(line: string, count: number): string[] {
  const parts: string[] = [];
  let rest = line;
  for (let i = 0; i < count; i++) {
    const space = rest.indexOf(" ");
    if (space === -1) return [...parts, rest];
    parts.push(rest.slice(0, space));
    rest = rest.slice(space + 1);
  }
  return [...parts, rest];
}

export interface Status {
  branch: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  changes: Change[];
}

/** `git status --porcelain=v2 --branch -z`. */
export function parseStatus(text: string): Status {
  const status: Status = {
    branch: null,
    head: null,
    upstream: null,
    ahead: null,
    behind: null,
    changes: [],
  };
  const entries = text.split("\0");
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.startsWith("# ")) {
      const [, key, value] = fields(entry, 2);
      if (key === "branch.oid") status.head = value === "(initial)" ? null : value.slice(0, 7);
      else if (key === "branch.head") status.branch = value === "(detached)" ? null : value;
      else if (key === "branch.upstream") status.upstream = value;
      else if (key === "branch.ab") {
        const match = /^\+(\d+) -(\d+)$/.exec(value);
        if (match) [status.ahead, status.behind] = [Number(match[1]), Number(match[2])];
      }
    } else if (entry.startsWith("1 ") || entry.startsWith("2 ")) {
      const renamed = entry[0] === "2";
      const parts = fields(entry, renamed ? 9 : 8);
      const [x, y] = parts[1];
      const path = parts.at(-1)!;
      // A rename's old path is the next entry.
      const from = renamed ? entries[++i] : null;
      status.changes.push({
        path,
        from,
        staged: x === "." ? null : (KINDS[x] ?? "modified"),
        unstaged: y === "." ? null : (KINDS[y] ?? "modified"),
      });
    } else if (entry.startsWith("u ")) {
      const path = fields(entry, 10).at(-1)!;
      status.changes.push({ path, from: null, staged: null, unstaged: "conflicted" });
    } else if (entry.startsWith("? ")) {
      const path = entry.slice(2);
      // Deleted in the index and there again on disk: git gives it twice, tracked entries first.
      const deleted = status.changes.find((change) => change.staged === "deleted" && change.path === path);
      if (deleted) deleted.unstaged = "untracked";
      else status.changes.push({ path, from: null, staged: null, unstaged: "untracked" });
    }
  }
  return status;
}

function parseCommits(text: string): SourceCommit[] {
  return text
    .split(RECORD)
    .map((record) => record.replace(/^\n/, ""))
    .filter((record) => record !== "")
    .map((record) => {
      const [hash, message, author, committerDate] = record.split(FIELD);
      return { hash, message, author, committerDate };
    });
}

/** The commits that these arguments of `git log` select. */
export const readCommits = (run: GitRunner, folder: string, select: string[]): Promise<SourceCommit[]> =>
  run(
    ["log", `--format=%H${FIELD}%s${FIELD}%an${FIELD}%cI${RECORD}`, ...select, "--"],
    folder,
  ).then(parseCommits);

/** `git stash list -z --format=%H%x1f%gs%x1f%cI`: the newest first. */
export function parseStashes(text: string): Stash[] {
  return text
    .split("\0")
    .filter((record) => record !== "")
    .map((record) => {
      const [hash, subject, date] = record.split("\x1f");
      // `On main: a name`, or `WIP on main: 0123456 the commit's subject`.
      const match = /^(WIP on|On) (.+?): (.*)$/.exec(subject);
      if (match === null) return { hash, message: subject, branch: null, date };
      const [, kind, branch, rest] = match;
      const message = kind === "On" ? rest : rest.replace(/^[0-9a-f]{4,} /, "");
      return { hash, message, branch: branch === "(no branch)" ? null : branch, date };
    });
}

export const readStashes = (run: GitRunner, folder: string): Promise<Stash[]> =>
  run(["stash", "list", "-z", "--format=%H%x1f%gs%x1f%cI"], folder).then(parseStashes, () => []);

/** Every new file by its own path; by its folder's when there are too many to list. */
export function statusOf(run: GitRunner, folder: string): Promise<string> {
  const args = ["status", "--porcelain=v2", "--branch", "-z"];
  return run([...args, "--untracked-files=all"], folder).catch(() => run(args, folder));
}

/** The repository's top folder, which its changes' paths are from: it may be above the folder. */
export const topOf = async (run: GitRunner, folder: string) =>
  (await run(["rev-parse", "--show-toplevel"], folder)).replace(/\r?\n$/, "");

/** The repository's change of that path now, and its top folder; null when it has none. */
export async function findChange(
  run: GitRunner,
  folder: string,
  path: string,
): Promise<{ change: Change; top: string } | null> {
  const { changes } = parseStatus(await statusOf(run, folder));
  const change = changes.find((each) => each.path === path);
  return change ? { change, top: await topOf(run, folder) } : null;
}

/** The folder's branch, changes and commits to push and pull, or null when it has no Git. */
export async function readSource(run: GitRunner, folder: string): Promise<SourceState | null> {
  const text = await statusOf(run, folder).catch(() => null);
  if (text === null) return null;
  const status = parseStatus(text);
  const log = (range: string) =>
    readCommits(run, folder, [`--max-count=${LIST_LIMIT}`, range]).catch(() => []);
  const tracked = status.upstream !== null && status.ahead !== null;
  const [remotes, toPush, toPull, stashes] = await Promise.all([
    run(["remote"], folder).then(
      (out) => out.split("\n").filter((name) => name !== ""),
      () => [],
    ),
    tracked && status.ahead! > 0 ? log("@{upstream}..HEAD") : [],
    tracked && status.behind! > 0 ? log("HEAD..@{upstream}") : [],
    readStashes(run, folder),
  ]);
  return { ...status, remotes, toPush, toPull, stashes };
}

export type SyncAction = "fetch" | "pull" | "push";

export const SYNC_ACTIONS: readonly SyncAction[] = ["fetch", "pull", "push"];

/** `committed`: the commit was made, and what came after it failed. */
export type SyncResult = { ok: true } | { ok: false; error: string; committed?: true };

/** A name `git` takes for a branch. */
export async function isBranchName(run: GitRunner, folder: string, name: string): Promise<boolean> {
  // `check-ref-format --branch` would take `@{-1}` for the last branch: the ref says it whole.
  if (name.startsWith("-") || name === "HEAD") return false;
  return run(["check-ref-format", `refs/heads/${name}`], folder).then(
    () => true,
    () => false,
  );
}

/** Removes the user and password a remote URL may carry (`https://user:token@host/…`). */
export const withoutCredentials = (text: string) =>
  text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, "$1");

/** How many of the files in the way a reason names. */
const NAMED_FILES = 3;

/** What a failed `git` said, in a few lines, for the person who pressed the button: its
 *  `fatal:`, `error:` and rejected lines, with the files one lists under it, else its last
 *  `count`, without hints, progress or credentials. */
export function gitReason(stderr: string, count = 1): string {
  const lines = withoutCredentials(stderr)
    .split(/\r?\n|\r/)
    .filter((line) => line.trim() !== "" && !line.startsWith("hint:"));
  const telling: string[] = [];
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at].trim();
    if (!/^(fatal|error):|^! \[/.test(line)) continue;
    const files: string[] = [];
    while (line.endsWith(":") && lines[at + 1]?.startsWith("\t")) files.push(lines[++at].trim());
    const more = files.length - NAMED_FILES;
    telling.push(
      [line, ...files.slice(0, NAMED_FILES), ...(more > 0 ? [`and ${more} more`] : [])].join("\n"),
    );
  }
  const said = telling.length > 0 ? telling.slice(0, 3) : lines.slice(-count);
  return said.map((line) => line.trim()).join("\n");
}

/** A commit's hook says why it refused in words of its own, on several lines. */
export const reasonLines = (args: readonly string[]) => (args.includes("commit") ? 8 : 1);

/** The remote a branch without one is pushed to; null when there are several to choose from. */
const firstRemote = (remotes: readonly string[]): string | null =>
  remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0] : null;

/** How many files one `git` takes, as a command line has its limit. */
const FILES_AT_ONCE = 200;

export const conflicted = (path: string) => `${path} is in conflict: resolve it, then stage it.`;

/** Runs the view's actions on a folder, one at a time per folder. */
export class SourceControl {
  private readonly busy = new Set<string>();

  /** `run` reads; `act` changes something or talks to the remote: a longer wait, and git's reason
   *  when it fails. `trash` moves a file to the system's Trash. */
  constructor(
    private readonly run: GitRunner,
    private readonly act: GitRunner,
    private readonly trash: (path: string) => Promise<void>,
  ) {}

  read(folder: string): Promise<SourceState | null> {
    return readSource(this.run, folder);
  }

  sync(folder: string, action: SyncAction): Promise<SyncResult> {
    return this.alone(folder, async () => {
      const args = await this.argsFor(folder, action);
      if (typeof args === "string") return args;
      await this.act(args, folder);
      return null;
    });
  }

  /** Makes `url` the origin of a folder that has no remote yet, for its first Push. */
  addRemote(folder: string, url: string): Promise<SyncResult> {
    const trimmed = url.trim();
    if (trimmed === "") return Promise.resolve({ ok: false, error: "Give the remote's URL." });
    // The same places Clone takes: never an option for git, nor an `ext::` command.
    if (!isRepositoryUrl(trimmed))
      return Promise.resolve({ ok: false, error: "That isn't a remote URL." });
    return this.alone(folder, async () => {
      const source = await this.read(folder);
      if (source === null) return "This folder has no Git.";
      if (source.remotes.length > 0) return "This folder has a remote already.";
      await this.run(["remote", "add", "origin", trimmed], folder);
      return null;
    });
  }

  stage(folder: string, paths: string[]): Promise<SyncResult> {
    return this.onChanges(folder, paths, "unstaged", async (changes, top) => {
      await this.onFiles(["add", "-A"], changes.map((change) => change.path), top);
      return null;
    });
  }

  unstage(folder: string, paths: string[]): Promise<SyncResult> {
    return this.onChanges(folder, paths, "staged", async (changes, top, status) => {
      // A rename is two files: the new one leaves the commit, and the old one comes back to it.
      const files = changes.flatMap(({ path, from, staged }) =>
        from !== null && staged === "renamed" ? [path, from] : [path],
      );
      const args = status.head === null ? ["rm", "--cached", "-f", "-q"] : ["restore", "--staged"];
      await this.onFiles(args, files, top);
      return null;
    });
  }

  /** Stages one hunk of a file, as its diff lists them (hunks.ts). */
  stageHunk(folder: string, path: string, hunk: Hunk): Promise<SyncResult> {
    return this.onChanges(folder, [path], "unstaged", ([change], top) =>
      applyHunk(this.run, this.act, top, change, "unstaged", hunk),
    );
  }

  /** Takes one hunk of a file out of what is staged. */
  unstageHunk(folder: string, path: string, hunk: Hunk): Promise<SyncResult> {
    return this.onChanges(folder, [path], "staged", ([change], top) =>
      applyHunk(this.run, this.act, top, change, "staged", hunk),
    );
  }

  /** Puts a file back to what is staged of it, or to the last commit. A new one goes to the
   *  Trash. */
  discard(folder: string, path: string): Promise<SyncResult> {
    return this.onChanges(folder, [path], "unstaged", async ([change], top) => {
      if (change.unstaged === "conflicted") return conflicted(path);
      // Added with --intent-to-add: git knows its name and nothing else of it.
      const named = change.staged === null && change.unstaged === "added";
      if (named) await this.onFiles(["rm", "--cached", "-q"], [path], top);
      if (named || change.unstaged === "untracked") await this.trash(join(top, path));
      else await this.onFiles(["restore", "--worktree"], [path], top);
      return null;
    });
  }

  /** Commits what is staged, with the repository's hooks. `seen`: the branch it was asked for on
   *  (null: a detached head), refused once another is checked out. */
  commit(folder: string, message: string, seen?: string | null): Promise<SyncResult> {
    return this.alone(folder, () => this.commitStaged(folder, message, seen));
  }

  /** Pushes the branch to its remote, or to another branch there: one of `remoteBranches`, or a
   *  new name. */
  push(folder: string, to?: string): Promise<SyncResult> {
    return this.alone(folder, async () => {
      const args = await this.pushArgs(folder, to);
      if (typeof args === "string") return args;
      await this.act(args, folder);
      return null;
    });
  }

  /** Commits what is staged, then pushes it as `push` does. What can be known to stop the push
   *  stops the commit too. */
  async commitPush(folder: string, message: string, to?: string, seen?: string | null): Promise<SyncResult> {
    let committed = false;
    const result = await this.alone(folder, async () => {
      const args = await this.pushArgs(folder, to, true);
      if (typeof args === "string") return args;
      const refused = await this.commitStaged(folder, message, seen);
      if (refused !== null) return refused;
      committed = true;
      await this.act(args, folder);
      return null;
    });
    if (result.ok || !committed) return result;
    return { ok: false, error: `Committed, but not pushed:\n${result.error}`, committed: true };
  }

  private async commitStaged(folder: string, message: string, seen?: string | null): Promise<string | null> {
    const text = await statusOf(this.run, folder).catch(() => null);
    if (text === null) return "This folder has no Git.";
    const { branch, changes } = parseStatus(text);
    if (seen !== undefined && seen !== branch)
      return `${branch ?? "No branch"} is checked out now, not ${seen ?? "the commit you saw"}. Nothing was committed.`;
    const conflict = changes.find((change) => change.unstaged === "conflicted");
    if (conflict) return conflicted(conflict.path);
    if (!changes.some((change) => change.staged !== null)) return "Nothing is staged.";
    if (message.trim() === "") return "Write a message for the commit.";
    await this.act(["commit", "-q", `--message=${message.trim()}`], folder);
    return null;
  }

  /** The push, or why it can't run. `committing`: a commit comes before it. */
  private async pushArgs(folder: string, to?: string, committing = false): Promise<string[] | string> {
    const source = await this.read(folder);
    if (source === null) return "This folder has no Git.";
    if (source.remotes.length === 0) return "This folder has no remote to push to.";
    const { branch, remotes } = source;
    if (branch === null) return "No branch is checked out, so there is nothing to push.";
    const isEmpty = source.head === null && !committing;
    const wanted = to?.trim();
    if (wanted === undefined || wanted === source.upstream) {
      if (source.upstream !== null) return ["push"];
      if (isEmpty) return `${branch} has no commits to push yet.`;
      const remote = firstRemote(remotes);
      if (remote === null)
        return (
          `${branch} isn't on a remote yet, and this folder has several remotes, none of them ` +
          `origin: push it once with git push -u <remote> ${branch}.`
        );
      return ["push", "--set-upstream", remote, "HEAD"];
    }
    if (isEmpty) return `${branch} has no commits to push yet.`;
    const own = remotes.find((each) => wanted.startsWith(`${each}/`));
    const remote = own ?? firstRemote(remotes);
    const name = own === undefined ? wanted : wanted.slice(own.length + 1);
    if (name === "") return "Give the remote branch a name.";
    if (remote === null) return `Start it with the remote's name: ${remotes[0]}/${name}.`;
    if (!(await isBranchName(this.run, folder, name))) return `${name} can't be a branch's name.`;
    // Its upstream only under its own name: a plain push refuses one of another name.
    const tracks = source.upstream === null && name === branch ? ["--set-upstream"] : [];
    return ["push", ...tracks, remote, `HEAD:refs/heads/${name}`];
  }

  /** Runs `work` on the changes of these paths, each with something on that side. They are read
   *  now: what the renderer names is only ever looked up. */
  private onChanges(
    folder: string,
    paths: string[],
    side: "staged" | "unstaged",
    work: (changes: Change[], top: string, status: Status) => Promise<string | null>,
  ): Promise<SyncResult> {
    return this.alone(folder, async () => {
      const text = await statusOf(this.run, folder).catch(() => null);
      if (text === null) return "This folder has no Git.";
      const status = parseStatus(text);
      const known = new Map(status.changes.map((change) => [change.path, change]));
      const changes: Change[] = [];
      const top = await topOf(this.run, folder);
      for (const path of paths) {
        const change = known.get(path);
        if (change === undefined || change[side] === null) return `${path} has no such change now.`;
        // Another repository in this one, such as a worktree, is not this one's to add or remove;
        // a folder with too many new files to list them (statusOf) is more than one click's.
        if (path.endsWith("/")) {
          return existsSync(join(top, path, ".git"))
            ? `${path} is a repository of its own.`
            : `${path} has too many new files to act on here.`;
        }
        changes.push(change);
      }
      return work(changes, top, status);
    });
  }

  /** The files' names are taken as they are, never as patterns. */
  private async onFiles(args: string[], files: string[], top: string): Promise<void> {
    for (let start = 0; start < files.length; start += FILES_AT_ONCE) {
      const some = files.slice(start, start + FILES_AT_ONCE);
      await this.act(["--literal-pathspecs", ...args, "--", ...some], top);
    }
  }

  /** Runs `work` unless another runs in the folder: what it refused, or null when it ran. */
  async alone(folder: string, work: () => Promise<string | null>): Promise<SyncResult> {
    if (this.busy.has(folder)) return { ok: false, error: "Git is still busy with this folder." };
    this.busy.add(folder);
    try {
      const refused = await work();
      return refused === null ? { ok: true } : { ok: false, error: refused };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      this.busy.delete(folder);
    }
  }

  /** The command for the action, or why it can't run. */
  private async argsFor(folder: string, action: SyncAction): Promise<string[] | string> {
    if (action === "push") return this.pushArgs(folder);
    const source = await this.read(folder);
    if (source === null) return "This folder has no Git.";
    const { branch } = source;
    if (source.remotes.length === 0) return `This folder has no remote to ${action} from.`;
    if (action === "fetch") return ["fetch", "--prune"];
    if (branch === null) return "No branch is checked out, so there is nothing to pull.";
    if (source.upstream === null)
      return `${branch} isn't on a remote yet, so there is nothing to pull. Push it first.`;
    // Only a fast-forward: a merge or a rebase is yours to choose.
    return ["pull", "--ff-only"];
  }
}
