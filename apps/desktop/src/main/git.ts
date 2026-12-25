// The commit graph's data: a project's commits and branches, read with `git` in the
// main process. The repo is the live state's project, found by name: never a path from the
// renderer. `git` is injected, so the tests run it in a fixture repo.

import { isAbsolute } from "node:path";

/** Runs `git` with these arguments in `cwd`: its stdout, or a thrown error when it fails. */
export type GitRunner = (args: string[], cwd: string) => Promise<string>;

export interface GraphRef {
  /** `main`, `origin/main`, `v1`. */
  name: string;
  kind: "branch" | "remote" | "tag";
}

export interface GraphCommit {
  hash: string;
  parents: string[];
  /** The branch the commit is drawn on (see `assignBranches`); a remote's, when only it has it. */
  branch: string;
  refs: GraphRef[];
  message: string;
  /** ISO 8601. */
  committerDate: string;
  author: string;
  /** Its author has the repository's own email: you, or an agent that commits as you. */
  yours: boolean;
  /** On the checked-out branch and not on its upstream (to push), or the other way (to pull). */
  sync: "outgoing" | "incoming" | null;
}

export interface GraphBranch {
  name: string;
  head: string;
  /** Its remote branch, `origin/main`, when it has one that is there. */
  upstream: string | null;
}

export interface Worktree {
  path: string;
  head: string;
  /** Null for a detached head. */
  branch: string | null;
}

export interface GitGraph {
  /** The project's base branch; the checked-out one where that isn't there. */
  base: string;
  /** The newest first, children always before parents. */
  commits: GraphCommit[];
  /** The local branches: the base first, then by name. */
  branches: GraphBranch[];
  /** More commits than the limit: the oldest are left out. */
  truncated: boolean;
}

/** How many commits the graph reads; a panel has no use for more. */
export const LOG_LIMIT = 500;
/** How many `rev-list` counts run at once. */
const COUNT_CONCURRENCY = 8;

const FIELD = "\x1f";
const RECORD = "\x1e";

const KINDS = [
  ["refs/heads/", "branch"],
  ["refs/remotes/", "remote"],
  ["tag: refs/tags/", "tag"],
] as const;

/** Git's decorations by their full names: `HEAD -> refs/heads/main, tag: refs/tags/v1`. */
export function parseRefs(text: string): GraphRef[] {
  return text.split(", ").flatMap((each) => {
    const full = each.replace(/^HEAD -> /, "");
    const found = KINDS.find(([prefix]) => full.startsWith(prefix));
    // A remote's HEAD only says which of its branches is the main one.
    if (found === undefined || /^refs\/remotes\/.+\/HEAD$/.test(full)) return [];
    return [{ name: full.slice(found[0].length), kind: found[1] }];
  });
}

type LogRecord = Omit<GraphCommit, "branch" | "sync" | "yours"> & { email: string };

/** `git log` records in the format of `readGraph`. */
export function parseLog(text: string): LogRecord[] {
  return text
    .split(RECORD)
    .map((record) => record.replace(/^\n/, ""))
    .filter((record) => record !== "")
    .map((record) => {
      const [hash, parents, refs, message, committerDate, author, email] = record.split(FIELD);
      return {
        hash,
        parents: parents ? parents.split(" ") : [],
        refs: parseRefs(refs),
        message,
        committerDate,
        author,
        email,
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

/** The repo's graph: up to `limit` commits of the local branches, of the remote branches they
 *  track and of what is checked out. */
export async function readGraph(
  run: GitRunner,
  repo: string,
  base: string,
  limit = LOG_LIMIT,
): Promise<GitGraph> {
  const quiet = (...args: string[]) =>
    run(args, repo).then(
      (out) => out.trim(),
      () => "",
    );
  const [refs, current, head, email, sides] = await Promise.all([
    run(
      [
        "for-each-ref",
        "--format=%(refname)%00%(objectname)%00%(upstream)",
        "refs/heads",
        "refs/remotes",
      ],
      repo,
    ),
    // By its full name: the short one says heads/v1 when a tag is called v1 too.
    quiet("symbolic-ref", "--quiet", "HEAD").then((ref) => ref.replace(/^refs\/heads\//, "")),
    quiet("rev-parse", "--quiet", "--verify", "HEAD"),
    quiet("config", "user.email"),
    quiet("rev-list", "--left-right", `--max-count=${limit + 1}`, "HEAD...@{upstream}", "--"),
  ]);

  const remote = new Map<string, string>();
  const local: { name: string; head: string; tracks: string }[] = [];
  for (const line of refs.split("\n")) {
    const [ref, hash, tracks] = line.split("\0");
    if (!hash) continue;
    if (ref.startsWith("refs/heads/"))
      local.push({ name: ref.slice("refs/heads/".length), head: hash, tracks });
    else remote.set(ref, hash);
  }
  const has = (name: string) => local.some((branch) => branch.name === name);
  const from = has(base) ? base : has(current) ? current : (local[0]?.name ?? base);
  const branches: GraphBranch[] = local
    .map(({ name, head, tracks }) => ({
      name,
      head,
      upstream: remote.has(tracks) ? tracks.slice("refs/remotes/".length) : null,
    }))
    .sort(
      (a, b) => Number(b.name === from) - Number(a.name === from) || a.name.localeCompare(b.name),
    );
  // Before the first commit there is no history to read.
  if (branches.length === 0 && head === "")
    return { base: from, commits: [], branches, truncated: false };

  const upstreams = [...new Set(branches.flatMap(({ upstream }) => upstream ?? []))];
  const log = await run(
    [
      "log",
      "--date-order",
      "--decorate=full",
      `--max-count=${limit + 1}`,
      `--format=%H${FIELD}%P${FIELD}%D${FIELD}%s${FIELD}%cI${FIELD}%an${FIELD}%ae${RECORD}`,
      "--branches",
      ...upstreams.map((name) => `refs/remotes/${name}`),
      ...(head === "" ? [] : ["HEAD"]),
      "--",
    ],
    repo,
  );
  const read = parseLog(log);
  const truncated = read.length > limit;
  const kept = read.slice(0, limit);
  const known = new Set(kept.map((record) => record.hash));
  // A parent that wasn't read has no row to lead to.
  const records = kept.map((record) => ({
    ...record,
    parents: record.parents.filter((parent) => known.has(parent)),
  }));

  // The base and the checked-out branch claim their commits first, then the branches with the
  // fewest commits of their own: a task branch before the agent branches cut from it.
  const own = await inBatches(branches, COUNT_CONCURRENCY, async ({ name }) => {
    if (name === from) return -2;
    if (name === current) return -1;
    const count = await quiet("rev-list", "--count", `refs/heads/${from}..refs/heads/${name}`, "--");
    return count === "" ? Infinity : Number(count);
  });
  const rank = new Map(branches.map((branch, i) => [branch, own[i]]));
  const claimOrder = branches.toSorted(
    (a, b) => rank.get(a)! - rank.get(b)! || a.name.localeCompare(b.name),
  );
  const names = assignBranches(records, [
    ...claimOrder.map((branch): [string, string] => [branch.name, branch.head]),
    ...upstreams.map((name): [string, string] => [name, remote.get(`refs/remotes/${name}`)!]),
    ...(head === "" ? [] : [["HEAD", head] as [string, string]]),
  ]);
  const sync = new Map(
    sides
      .split("\n")
      .map((line) => [line.slice(1), line[0] === "<" ? "outgoing" : "incoming"] as const),
  );

  return {
    base: from,
    commits: records.map(({ email: by, ...record }, i) => ({
      ...record,
      branch: names[i],
      yours: email !== "" && by.toLowerCase() === email.toLowerCase(),
      sync: sync.get(record.hash) ?? null,
    })),
    branches,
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
