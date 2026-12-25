// The Graph panel's data: a project's commits, branches and worktrees, read with `git` in the
// main process. The repo is the live state's project, found by name: never a path from the
// renderer. `git` is injected, so the tests run it in a fixture repo.

import { isAbsolute } from "node:path";

/** Runs `git` with these arguments in `cwd`: its stdout, or a thrown error when it fails. */
export type GitRunner = (args: string[], cwd: string) => Promise<string>;

export interface GraphCommit {
  hash: string;
  parents: string[];
  /** The branch the commit is drawn on (see `assignBranches`). */
  branch: string;
  /** Git's decorations: `HEAD -> main`, `origin/main`, `tag: v1`. */
  refs: string[];
  message: string;
  /** ISO 8601. */
  committerDate: string;
  author: string;
}

export interface GraphBranch {
  name: string;
  head: string;
  /** Commits on it and not on the base, and the other way; null without a base to count from. */
  ahead: number | null;
  behind: number | null;
  /** The worktree it is checked out in, or null. */
  worktree: string | null;
}

export interface Worktree {
  path: string;
  head: string;
  /** Null for a detached head. */
  branch: string | null;
}

export interface GitGraph {
  base: string;
  currentBranch: string;
  /** Children before parents. */
  commits: GraphCommit[];
  /** The local branches: the base first, then by name. */
  branches: GraphBranch[];
  worktrees: Worktree[];
  /** More commits than the limit: the oldest are left out. */
  truncated: boolean;
}

/** How many commits the graph reads; a panel has no use for more. */
export const LOG_LIMIT = 500;
/** How many `rev-list` counts run at once. */
const COUNT_CONCURRENCY = 8;

const FIELD = "\x1f";
const RECORD = "\x1e";

type LogRecord = Omit<GraphCommit, "branch">;

/** `git log` records in the format of `readGraph`. */
export function parseLog(text: string): LogRecord[] {
  return text
    .split(RECORD)
    .map((record) => record.replace(/^\n/, ""))
    .filter((record) => record !== "")
    .map((record) => {
      const [hash, parents, refs, message, committerDate, author] = record.split(FIELD);
      return {
        hash,
        parents: parents ? parents.split(" ") : [],
        refs: refs ? refs.split(", ") : [],
        message,
        committerDate,
        author,
      };
    });
}

/** `git worktree list --porcelain`; bare entries are left out. */
export function parseWorktrees(text: string): Worktree[] {
  const worktrees: Worktree[] = [];
  for (const block of text.split("\n\n")) {
    const fields = new Map<string, string>();
    for (const line of block.split("\n")) {
      if (line === "") continue;
      const space = line.indexOf(" ");
      fields.set(
        space === -1 ? line : line.slice(0, space),
        space === -1 ? "" : line.slice(space + 1),
      );
    }
    const path = fields.get("worktree");
    const head = fields.get("HEAD");
    if (path === undefined || head === undefined || fields.has("bare")) continue;
    const ref = fields.get("branch");
    worktrees.push({ path, head, branch: ref ? ref.replace(/^refs\/heads\//, "") : null });
  }
  return worktrees;
}

/**
 * The branch each commit is drawn on, in the commits' order. Each head in turn claims the
 * commits its first parents reach and no earlier head claimed, so the heads go from the most
 * to the least important. A commit no first parent reaches (from a merged, deleted branch)
 * takes the branch of a child. The commits are children before parents.
 */
export function assignBranches(
  commits: { hash: string; parents: string[] }[],
  heads: [name: string, hash: string][],
): string[] {
  const byHash = new Map(commits.map((commit) => [commit.hash, commit]));
  const branch = new Map<string, string>();
  for (const [name, head] of heads) {
    let hash: string | undefined = head;
    while (hash !== undefined && byHash.has(hash) && !branch.has(hash)) {
      branch.set(hash, name);
      hash = byHash.get(hash)!.parents[0];
    }
  }
  const fallback = heads[0]?.[0] ?? "HEAD";
  const childBranch = new Map<string, string>();
  return commits.map((commit) => {
    const name = branch.get(commit.hash) ?? childBranch.get(commit.hash) ?? fallback;
    for (const parent of commit.parents)
      if (!childBranch.has(parent)) childBranch.set(parent, name);
    return name;
  });
}

async function inBatches<T, R>(
  items: T[],
  size: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += size) {
    results.push(...(await Promise.all(items.slice(start, start + size).map(work))));
  }
  return results;
}

/** The repo's graph: up to `limit` commits of every branch, its branches and its worktrees. */
export async function readGraph(
  run: GitRunner,
  repo: string,
  base: string,
  limit = LOG_LIMIT,
): Promise<GitGraph> {
  const [log, refs, worktreeText, head] = await Promise.all([
    run(
      [
        "log",
        "--exclude=refs/stash",
        "--all",
        "--topo-order",
        `--max-count=${limit + 1}`,
        `--format=%H${FIELD}%P${FIELD}%D${FIELD}%s${FIELD}%cI${FIELD}%an${RECORD}`,
      ],
      repo,
    ),
    run(
      ["for-each-ref", "--format=%(refname)%00%(objectname)", "refs/heads", "refs/remotes"],
      repo,
    ),
    run(["worktree", "list", "--porcelain"], repo),
    run(["symbolic-ref", "--quiet", "--short", "HEAD"], repo).catch(() => ""),
  ]);

  let records = parseLog(log);
  const truncated = records.length > limit;
  if (truncated) {
    records = records.slice(0, limit);
    const read = new Set(records.map((record) => record.hash));
    records = records.map((record) => ({
      ...record,
      parents: record.parents.filter((p) => read.has(p)),
    }));
  }

  const local: [string, string][] = [];
  const remote: [string, string][] = [];
  for (const line of refs.split("\n")) {
    const [ref, hash] = line.split("\0");
    if (!hash) continue;
    if (ref.startsWith("refs/heads/")) local.push([ref.slice("refs/heads/".length), hash]);
    else if (!ref.endsWith("/HEAD")) remote.push([ref.slice("refs/remotes/".length), hash]);
  }
  const worktrees = parseWorktrees(worktreeText);
  const checkedOut = new Map(
    worktrees.flatMap((w) => (w.branch ? [[w.branch, w.path] as const] : [])),
  );
  const hasBase = local.some(([name]) => name === base);

  const counts = await inBatches(local, COUNT_CONCURRENCY, async ([name]) => {
    if (!hasBase) return { ahead: null, behind: null };
    if (name === base) return { ahead: 0, behind: 0 };
    try {
      const out = await run(["rev-list", "--left-right", "--count", `${base}...${name}`], repo);
      const [behind, ahead] = out.trim().split(/\s+/).map(Number);
      return { ahead, behind };
    } catch {
      return { ahead: null, behind: null };
    }
  });

  const currentBranch = head.trim() || base;
  const branches: GraphBranch[] = local.map(([name, hash], i) => ({
    name,
    head: hash,
    ...counts[i],
    worktree: checkedOut.get(name) ?? null,
  }));
  branches.sort(
    (a, b) => Number(b.name === base) - Number(a.name === base) || a.name.localeCompare(b.name),
  );

  // The base and the checked-out branch claim their commits first, then the branches with the
  // fewest commits of their own: a task branch before the agent branches cut from it.
  const rank = (branch: GraphBranch) =>
    branch.name === base ? -2 : branch.name === currentBranch ? -1 : (branch.ahead ?? Infinity);
  const claimOrder = [...branches].sort(
    (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name),
  );
  const names = assignBranches(records, [
    ...claimOrder.map((branch): [string, string] => [branch.name, branch.head]),
    ...remote,
  ]);

  return {
    base,
    currentBranch,
    commits: records.map((record, i) => ({ ...record, branch: names[i] })),
    branches,
    worktrees,
    truncated,
  };
}

/** What is checked out in a folder. */
export interface GitHead {
  /** The branch, or the short hash of a detached head; null: a folder of several repositories. */
  branch: string | null;
  /** Commits its upstream doesn't have; null without an upstream. */
  toPush: number | null;
  /** The repository, or one of several, has a remote, whatever its name. */
  remote: boolean;
}

/** The folder's branch, its commits to push and whether it has a remote, or null when it has no
 *  Git. */
export async function readHead(run: GitRunner, folder: string): Promise<GitHead | null> {
  const read = (...args: string[]) =>
    run(args, folder).then(
      (out) => out.trim(),
      () => null,
    );
  const [name, count, remotes] = await Promise.all([
    read("symbolic-ref", "--quiet", "--short", "HEAD"),
    read("rev-list", "--count", "@{upstream}..HEAD"),
    read("remote"),
  ]);
  const branch = name || (await read("rev-parse", "--short", "HEAD"));
  return branch
    ? { branch, toPush: count ? Number(count) : null, remote: Boolean(remotes) }
    : null;
}

/** The project's repo and base branch from the live state (the body of `/api/state`), or null
 *  for an unknown project, a path that isn't absolute, or a base branch that `git` would read
 *  as an option (Git allows no branch name that starts with `-`). */
export function findProject(state: unknown, name: string): { path: string; base: string } | null {
  const projects = (state as { projects?: unknown } | null)?.projects;
  if (!Array.isArray(projects)) return null;
  const project = projects.find((p) => (p as { name?: unknown } | null)?.name === name) as
    { path?: unknown; base_branch?: unknown } | undefined;
  if (typeof project?.path !== "string" || !isAbsolute(project.path)) return null;
  const base =
    typeof project.base_branch === "string" && project.base_branch ? project.base_branch : "main";
  if (base.startsWith("-")) return null;
  return { path: project.path, base };
}
