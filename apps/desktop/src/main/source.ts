// The Source control view's data and its three actions, as in VS Code (ADR 0013): the window's
// folder's branch, its uncommitted changes, the commits to push and to pull, and Fetch, Pull and
// Push, and Add remote for a folder without one. Always the window's own folder, never a path from
// the renderer. `git` is injected, so the tests run it against a local bare remote.

import { isAbsolute } from "node:path";
import type { GitRunner } from "./git";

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
  kind: ChangeKind;
  /** Some of it is staged, or none of it. */
  staged: boolean;
  /** Some of it is not staged yet. */
  unstaged: boolean;
}

export interface SourceCommit {
  hash: string;
  message: string;
  author: string;
  /** ISO 8601. */
  committerDate: string;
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
}

/** How many commits each list shows; the counts say how many there are. */
export const LIST_LIMIT = 50;

const FIELD = "\x1f";
const RECORD = "\x1e";

const KINDS: Record<string, ChangeKind> = {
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
        kind: KINDS[x] ?? KINDS[y] ?? "modified",
        staged: x !== ".",
        unstaged: y !== ".",
      });
    } else if (entry.startsWith("u ")) {
      const path = fields(entry, 10).at(-1)!;
      status.changes.push({ path, from: null, kind: "conflicted", staged: false, unstaged: true });
    } else if (entry.startsWith("? ")) {
      const path = entry.slice(2);
      status.changes.push({ path, from: null, kind: "untracked", staged: false, unstaged: true });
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

/** The folder's branch, changes and commits to push and pull, or null when it has no Git. */
export async function readSource(run: GitRunner, folder: string): Promise<SourceState | null> {
  let text: string;
  try {
    text = await run(["status", "--porcelain=v2", "--branch", "-z"], folder);
  } catch {
    return null;
  }
  const status = parseStatus(text);
  const log = (range: string) =>
    run(
      [
        "log",
        `--max-count=${LIST_LIMIT}`,
        `--format=%H${FIELD}%s${FIELD}%an${FIELD}%cI${RECORD}`,
        range,
        "--",
      ],
      folder,
    ).then(parseCommits, () => []);
  const tracked = status.upstream !== null && status.ahead !== null;
  const [remotes, toPush, toPull] = await Promise.all([
    run(["remote"], folder).then(
      (out) => out.split("\n").filter((name) => name !== ""),
      () => [],
    ),
    tracked && status.ahead! > 0 ? log("@{upstream}..HEAD") : [],
    tracked && status.behind! > 0 ? log("HEAD..@{upstream}") : [],
  ]);
  return { ...status, remotes, toPush, toPull };
}

export type SyncAction = "fetch" | "pull" | "push";

export const SYNC_ACTIONS: readonly SyncAction[] = ["fetch", "pull", "push"];

export type SyncResult = { ok: true } | { ok: false; error: string };

/** Removes the user and password a remote URL may carry (`https://user:token@host/…`). */
export const withoutCredentials = (text: string) =>
  text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, "$1");

/** What a failed `git` said, in a few lines, for the person who pressed the button: its
 *  `fatal:`, `error:` and rejected lines, without hints, progress or credentials. */
export function gitReason(stderr: string): string {
  const lines = withoutCredentials(stderr)
    .split(/\r?\n|\r/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("hint:"));
  const telling = lines.filter((line) => /^(fatal|error):|^! \[/.test(line));
  return (telling.length > 0 ? telling : lines.slice(-1)).slice(0, 3).join("\n");
}

/** Runs Fetch, Pull, Push and Add remote on a folder, one at a time per folder. */
export class SourceControl {
  private readonly busy = new Set<string>();

  /** `run` reads; `remote` talks to the remote: a longer wait, and git's reason when it fails. */
  constructor(
    private readonly run: GitRunner,
    private readonly remote: GitRunner,
  ) {}

  read(folder: string): Promise<SourceState | null> {
    return readSource(this.run, folder);
  }

  sync(folder: string, action: SyncAction): Promise<SyncResult> {
    return this.alone(folder, async () => {
      const args = await this.argsFor(folder, action);
      if (typeof args === "string") return args;
      await this.remote(args, folder);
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

  /** Runs `work` unless another runs in the folder: what it refused, or null when it ran. */
  private async alone(folder: string, work: () => Promise<string | null>): Promise<SyncResult> {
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
    const source = await this.read(folder);
    if (source === null) return "This folder has no Git.";
    const { branch } = source;
    if (source.remotes.length === 0)
      return `This folder has no remote to ${action} ${action === "push" ? "to" : "from"}.`;
    if (action === "fetch") return ["fetch", "--prune"];
    if (branch === null) return `No branch is checked out, so there is nothing to ${action}.`;
    if (action === "pull") {
      if (source.upstream === null)
        return `${branch} isn't on a remote yet, so there is nothing to pull. Push it first.`;
      // Only a fast-forward: a merge or a rebase is yours to choose.
      return ["pull", "--ff-only"];
    }
    if (source.upstream !== null) return ["push"];
    if (source.head === null) return `${branch} has no commits to push yet.`;
    const remote = source.remotes.includes("origin")
      ? "origin"
      : source.remotes.length === 1
        ? source.remotes[0]
        : null;
    if (remote === null)
      return (
        `${branch} isn't on a remote yet, and this folder has several remotes, none of them ` +
        `origin: push it once with git push -u <remote> ${branch}.`
      );
    return ["push", "--set-upstream", remote, "HEAD"];
  }
}
