// What each chat of the folder has in its worktree, for Source control's sections by task: its
// uncommitted changes and its commits that haven't landed, in each repository it changed. The page
// names a chat and a repository; where its worktree is, git says, by the branch the live state
// gives the chat. Your own checkout is never taken for one.

import { realpath } from "node:fs/promises";

import { folderState } from "./folders";
import { CONCURRENCY, inBatches } from "./forge";
import { type GitRunner, parseWorktrees } from "./git";
import { baseOf, repoPath } from "./repos";
import { type Change, LIST_LIMIT, parseStatus, readCommits, type SourceCommit, statusOf } from "./source";
import { reposOf, type TaskAgent, taskOf } from "./task";

/** What a chat has in one repository. */
export interface WorkRepo {
  /** Its name, in a folder that holds several; null: the folder's own. */
  repo: string | null;
  /** The chat's branch in it, and what that is counted from. */
  branch: string;
  base: string;
  changes: Change[];
  /** Those its base doesn't have, here or on a remote: the newest first, at most LIST_LIMIT. */
  commits: SourceCommit[];
  /** How many there are; null when nothing is left to count from: its base is gone. */
  ahead: number | null;
  /** Git can't read it now. */
  unreadable?: true;
}

export interface TaskWork {
  /** The chat's id. */
  chat: string;
  repos: WorkRepo[];
}

interface Agent extends TaskAgent {
  /** What its branch started from; older agentd: none. */
  base_ref?: unknown;
}

interface Project {
  base_branch?: unknown;
  git?: unknown;
  agents?: Agent[];
}

interface Place {
  repo: string | null;
  branch: string;
  base: string;
  /** The chat changed it. */
  changed: boolean;
}

/** Git as it is run where you didn't ask for it: a command that an agent, or a repository's own
 *  settings, gave as the file watcher is not run. */
export const unwatched =
  (run: GitRunner): GitRunner =>
  (args, cwd) =>
    run(["-c", "core.fsmonitor=false", ...args], cwd);

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** The folder's chats that aren't archived, each with its branch in every repository it may have a
 *  worktree in. A lead below another agent is part of that agent's chat, as in the chat list. */
function chatsOf(state: unknown, folder: string): { chat: string; places: Place[] }[] {
  const { projects = [], archived } = (folderState(state, folder) ?? {}) as {
    projects?: Project[];
    archived?: unknown;
  };
  const away = new Set(Array.isArray(archived) ? archived : []);
  return projects.flatMap((project) => {
    const agents = project.agents ?? [];
    const ids = new Set(agents.map((agent) => agent.id));
    return agents
      .filter(({ id, parent_id }) => !away.has(id) && !ids.has(text(parent_id)))
      .flatMap(({ id }): { chat: string; places: Place[] }[] => {
        const task = taskOf(agents, id);
        if (task === null) return [];
        if (project.git === false) {
          return [{ chat: id, places: reposOf(task.lead).map(({ name, ...each }) => ({ ...each, repo: name })) }];
        }
        const owner = agents.find((agent) => agent.branch === task.branch);
        const base = text(owner?.base_ref) || text(project.base_branch) || "main";
        return [{ chat: id, places: [{ repo: null, branch: task.branch, base, changed: true }] }];
      });
  });
}

/** Where each branch of the repository is checked out, but for the checkout itself. */
async function treesOf(run: GitRunner, checkout: string): Promise<Map<string, string>> {
  const listed = parseWorktrees(await run(["worktree", "list", "--porcelain"], checkout));
  const own = await realpath(checkout);
  const trees = new Map<string, string>();
  for (const { branch, path } of listed) {
    // One that is gone from the disk is still listed until git prunes it.
    const at = await realpath(path).catch(() => null);
    if (branch !== null && at !== null && at !== own) trees.set(branch, path);
  }
  return trees;
}

/** The chat's worktree, in the repository of that name when the folder holds several; null when it
 *  has none there. `chat` and `repo` come from the page. */
export async function chatTree(
  run: GitRunner,
  state: unknown,
  folder: string,
  chat: unknown,
  repo?: unknown,
): Promise<string | null> {
  const place = chatsOf(state, folder)
    .find((each) => each.chat === chat)
    ?.places.find((each) => each.repo === (repo ?? null));
  const checkout = place && (await repoPath(folder, place.repo));
  if (!checkout) return null;
  const trees = await treesOf(unwatched(run), checkout).catch(() => null);
  return trees?.get(place.branch) ?? null;
}

type Unlanded = Pick<WorkRepo, "commits" | "ahead">;

/** Reads what the chats of a folder have. It is asked often, so what a branch has that its base
 *  doesn't is kept while neither moves. */
export class TaskReader {
  private kept = new Map<string, Unlanded>();

  constructor(private readonly run: GitRunner) {}

  /** Every chat of the folder that has a worktree, with what it has in each repository it
   *  changed. */
  async read(state: unknown, folder: string): Promise<TaskWork[]> {
    const run = unwatched(this.run);
    const used = new Map<string, Unlanded>();
    const repos = new Map<string | null, Promise<{ checkout: string; trees: Map<string, string> } | null>>();
    const repoOf = (name: string | null) => {
      const known = repos.get(name);
      if (known !== undefined) return known;
      const found = (async () => {
        const checkout = await repoPath(folder, name);
        return checkout === null ? null : { checkout, trees: await treesOf(run, checkout) };
      })().catch(() => null);
      repos.set(name, found);
      return found;
    };
    const places = chatsOf(state, folder).flatMap(({ chat, places }) =>
      places.filter((place) => place.changed).map((place) => ({ chat, place })),
    );
    const read = await inBatches(places, CONCURRENCY, async ({ chat, place }) => {
      const repo = await repoOf(place.repo);
      const tree = repo?.trees.get(place.branch);
      return repo && tree ? [{ chat, work: await this.work(run, repo.checkout, tree, place, used) }] : [];
    });
    this.kept = used;
    const works = new Map<string, WorkRepo[]>();
    for (const { chat, work } of read.flat()) works.set(chat, [...(works.get(chat) ?? []), work]);
    return [...works].map(([chat, repos]) => ({ chat, repos }));
  }

  private async work(
    run: GitRunner,
    checkout: string,
    tree: string,
    { repo, branch, base }: Place,
    used: Map<string, Unlanded>,
  ): Promise<WorkRepo> {
    const none = { repo, branch, base, changes: [], commits: [], ahead: null };
    try {
      const { changes } = parseStatus(await statusOf(run, tree));
      const from = await basesOf(run, checkout, branch, base);
      if (from === null) return { ...none, changes };
      const key = [checkout, from.head, ...from.bases].join("\0");
      const unlanded = this.kept.get(key) ?? (await readUnlanded(run, tree, from));
      used.set(key, unlanded);
      return { ...none, base: from.base, changes, ...unlanded };
    } catch {
      return { ...none, unreadable: true };
    }
  }
}

/** What to count a branch's commits from, by their hashes. */
interface From {
  /** The branch's own last commit. */
  head: string;
  base: string;
  /** The base's, here and on each remote as last fetched. */
  bases: string[];
}

/** The branch's base or, once that is gone (another chat's branch, merged since), the
 *  repository's own; null: neither is there. */
async function basesOf(run: GitRunner, checkout: string, branch: string, base: string): Promise<From | null> {
  for (const known of [base, null]) {
    const name = known ?? (await baseOf(run, checkout));
    if (name === "" || name.startsWith("-")) continue;
    const own = `refs/heads/${branch}`;
    const refs = [own, `refs/heads/${name}`, `refs/remotes/*/${name}`];
    const listed = await run(["for-each-ref", "--format=%(objectname) %(refname)", ...refs], checkout);
    const found = listed
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => [line.slice(line.indexOf(" ") + 1), line.slice(0, line.indexOf(" "))] as const);
    const head = found.find(([ref]) => ref === own)?.[1];
    if (head === undefined) return null;
    // A pattern takes what is below a name too: `refs/heads/main/old`.
    const bases = found.filter(([ref]) => ref !== own && ref.endsWith(`/${name}`)).map(([, hash]) => hash);
    // It may be a commit: what a detached head was at.
    if (bases.length === 0 && /^[0-9a-f]{40,64}$/.test(name)) bases.push(name);
    if (bases.length > 0) return { head, base: name, bases: [...new Set(bases)] };
  }
  return null;
}

/** The branch's commits that no base has. None once merging them into one would change nothing:
 *  they landed squashed. When a base changed the same lines since, they count as not landed; so
 *  they do with a git before 2.38, which can't tell. */
async function readUnlanded(run: GitRunner, tree: string, { head, bases }: From): Promise<Unlanded> {
  const range = [head, "--not", ...bases];
  const ahead = Number(await run(["rev-list", "--count", ...range, "--"], tree));
  if (ahead === 0) return { commits: [], ahead };
  const line = (...args: string[]) =>
    run(args, tree).then(
      (out) => out.trim(),
      () => "",
    );
  for (const base of bases) {
    const merged = await line("merge-tree", "--write-tree", base, head);
    if (merged !== "" && merged === (await line("rev-parse", `${base}^{tree}`))) return { commits: [], ahead: 0 };
  }
  return { commits: await readCommits(run, tree, [`--max-count=${LIST_LIMIT}`, ...range]), ahead };
}
