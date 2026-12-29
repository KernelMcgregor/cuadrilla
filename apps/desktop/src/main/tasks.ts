// What each chat of the folder has in its worktree, for Source control's sections by task: its
// uncommitted changes and its commits that haven't landed, in each repository it changed. The page
// names a chat and a repository; where its worktree is, git says, by the branch the live state
// gives the chat. Your own checkout is never taken for one.

import { realpath } from "node:fs/promises";

import { worktreeOf } from "./branches";
import { folderState } from "./folders";
import { CONCURRENCY, inBatches } from "./forge";
import type { GitRunner } from "./git";
import { repoPath } from "./repos";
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
  /** How many there are. */
  ahead: number;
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
 *  worktree in. */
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

/** Where the chat's branch is checked out; null: nowhere now, or in the checkout itself. */
async function treeAt(run: GitRunner, checkout: string, branch: string): Promise<string | null> {
  if (branch === "") return null;
  const tree = await worktreeOf(run, checkout, branch);
  if (tree === null) return null;
  const [one, other] = await Promise.all([realpath(tree), realpath(checkout)]);
  return one === other ? null : tree;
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
  return checkout ? treeAt(unwatched(run), checkout, place.branch) : null;
}

/** The commits of what is checked out that the base doesn't have, here or on a remote as last
 *  fetched, and how many. None once merging them would change nothing: they landed squashed. */
async function unlanded(
  run: GitRunner,
  tree: string,
  base: string,
): Promise<{ commits: SourceCommit[]; ahead: number }> {
  const range = ["HEAD", "--not", base, `--remotes=*/${base}`];
  const ahead = Number(await run(["rev-list", "--count", ...range, "--"], tree));
  if (ahead === 0) return { commits: [], ahead };
  const line = (args: string[]) =>
    run(args, tree).then(
      (out) => out.trim(),
      () => "",
    );
  // A pull request lands on the remote first.
  for (const into of [base, `${base}@{upstream}`]) {
    const [merged, there] = await Promise.all([
      line(["merge-tree", "--write-tree", into, "HEAD"]),
      line(["rev-parse", "--verify", "--quiet", `${into}^{tree}`]),
    ]);
    if (merged !== "" && merged === there) return { commits: [], ahead: 0 };
  }
  return { commits: await readCommits(run, tree, [`--max-count=${LIST_LIMIT}`, ...range]), ahead };
}

async function readWork(run: GitRunner, tree: string, place: Place): Promise<WorkRepo> {
  const { repo, branch, base } = place;
  const none = { repo, branch, base, changes: [], commits: [], ahead: 0 };
  try {
    const { changes } = parseStatus(await statusOf(run, tree));
    // A base that is gone leaves nothing to count from; one like an option is none.
    const landed = base.startsWith("-") ? none : await unlanded(run, tree, base).catch(() => none);
    return { ...none, changes, commits: landed.commits, ahead: landed.ahead };
  } catch {
    return { ...none, unreadable: true };
  }
}

/** Every chat of the folder that has a worktree, with what it has in each repository it changed. */
export async function readTasks(run: GitRunner, state: unknown, folder: string): Promise<TaskWork[]> {
  const quiet = unwatched(run);
  const places = chatsOf(state, folder).flatMap(({ chat, places }) =>
    places.filter((place) => place.changed).map((place) => ({ chat, place })),
  );
  const read = await inBatches(places, CONCURRENCY, async ({ chat, place }) => {
    const checkout = await repoPath(folder, place.repo);
    const tree = checkout && (await treeAt(quiet, checkout, place.branch).catch(() => null));
    return tree ? [{ chat, work: await readWork(quiet, tree, place) }] : [];
  });
  const works = new Map<string, WorkRepo[]>();
  for (const { chat, work } of read.flat()) works.set(chat, [...(works.get(chat) ?? []), work]);
  return [...works].map(([chat, repos]) => ({ chat, repos }));
}
