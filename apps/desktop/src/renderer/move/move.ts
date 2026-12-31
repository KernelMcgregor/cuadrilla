// Moving work between branches (core/move.py in services/agentd): the branches there are to pick, what
// an action would do in each repository (its plan), the action itself, and the words of all three.

import { problem } from "../chats/api";
import type { MenuItem } from "../design/Menu";
import { usePolled } from "../source/polled";
import { shortBranch } from "../source/shortBranch";
import type { LiveState } from "../tasks/state";

export type Action = "merge" | "rebase" | "cherry-pick";

export interface Target {
  name: string;
  /** The project's work or release branch, or a chat's; null: another of yours. */
  is: "work" | "release" | "chat" | null;
  /** The chat it is of, and its title. */
  chat: string | null;
  title: string | null;
}

/** The branches of each repository, by its name; "" for the project's only one. */
export type Targets = ReadonlyMap<string, readonly Target[]>;

export interface Ask {
  action: Action;
  /** The branch it comes from; null for commits alone. */
  source: string | null;
  /** The one merged into, rebased onto or picked onto. */
  target: string;
  /** In a folder of several repositories, which; missing: each that has the branches. */
  repos?: string[];
  /** To pick; missing: the branch's own that the target lacks. */
  commits?: string[];
}

export interface Planned {
  name: string | null;
  tip: string | null;
  head: string | null;
  /** The oldest first; `count`: all of them, when they are too many to list. */
  commits: { commit: string; subject: string }[];
  count: number;
  /** Merge commits that a rebase leaves out. */
  merges: number;
  /** The files that conflict. */
  files: string[];
  /** Where it is done: the branch alone, your checkout, your checkout once it has gone to the
   *  branch, the chat's worktree or another one. */
  where: "branch" | "checkout" | "switch" | "chat" | "worktree";
  title: string | null;
  /** The remote has commits that a rebase makes again. */
  pushed: boolean;
  /** Where a rebased chat still lands, when that is another branch. */
  lands: string | null;
  /** The branch only moves on, with no merge commit. */
  ahead: boolean;
  /** Why it can't be done. */
  blocked: string | null;
}

export interface Plan {
  /** The branch that changes. */
  changes: string;
  repos: Planned[];
}

export interface Moved {
  name: string | null;
  /** In conflict, to be resolved; none once it is done. */
  files: string[];
  /** The chat whose worktree they are in; null: your checkout. */
  chat: string | null;
}

const OLD = "The service is older than the app: restart it to move work.";

const pathOf = (project: string, what: string) => `/api/projects/${encodeURIComponent(project)}/${what}`;

async function readBranches(project: string): Promise<Targets> {
  const raw = (await window.openfleet.agentd.call("GET", pathOf(project, "branches"))) as {
    repos?: { name: string | null; branches: Target[] }[];
  } | null;
  return new Map((raw?.repos ?? []).map(({ name, branches }) => [name ?? "", branches]));
}

const NONE: Targets = new Map();

/** The branches to pick from; undefined until they are read, and none from an older service. */
export const useTargets = (project: string | null, state: LiveState | null): Targets | undefined =>
  usePolled(
    state,
    () => (project === null ? Promise.resolve(NONE) : readBranches(project).catch(() => NONE)),
    project ?? "",
  );

export async function readPlan(project: string, ask: Ask): Promise<Plan> {
  const raw = (await window.openfleet.agentd.call("POST", pathOf(project, "move/plan"), ask)) as Plan | null;
  if (!Array.isArray(raw?.repos)) throw new Error(OLD);
  return raw;
}

/** Does it in these repositories, as they were seen. */
export async function moveWork(project: string, ask: Ask, repos: readonly Planned[]): Promise<Moved[]> {
  const seen = repos.map(({ name, tip, head }) => ({ name, tip, head }));
  const raw = (await window.openfleet.agentd.call("POST", pathOf(project, "move"), { ...ask, repos: seen })) as {
    moved?: Moved[];
  } | null;
  return raw?.moved ?? [];
}

export const failed = (error: unknown): string => problem(error);

// -- the words --------------------------------------------------------------------------------

export const commitsOf = (count: number): string => (count === 1 ? "1 commit" : `${count} commits`);

const NOTES = { work: "work branch", release: "release", chat: "chat" } as const;

/** The branches in a menu, without `own`. */
const listed = (targets: readonly Target[], own: readonly string[], pick: (name: string) => void): MenuItem[] =>
  targets
    .filter(({ name }) => !own.includes(name))
    .map(({ name, is }) => [
      name,
      () => pick(name),
      undefined,
      { icon: "source", code: true, note: is === null ? undefined : NOTES[is] },
    ]);

/** What the menu of a branch offers. `count`: how many commits of its own it has, where that is known. */
export function branchItems(
  source: string,
  targets: readonly Target[],
  ask: (ask: Ask) => void,
  { repos, count }: { repos?: string[]; count?: number } = {},
): MenuItem[] {
  const onto = (action: Action) => listed(targets, [source], (target) => ask({ action, source, target, repos }));
  const none = () => {};
  const picks = `Cherry-pick ${count === undefined ? "commits" : commitsOf(count)} onto…`;
  return [
    ["Merge into…", none, undefined, { icon: "merge", sub: onto("merge") }],
    ["Rebase onto…", none, undefined, { icon: "source", sub: onto("rebase") }],
    ...(count === 0
      ? []
      : [[picks, none, undefined, { icon: "commit", sub: onto("cherry-pick") }] satisfies MenuItem]),
  ];
}

/** What the menu of a commit offers. `on`: the branches that have it. */
export const commitItem = (
  commit: string,
  on: readonly string[],
  targets: readonly Target[],
  ask: (ask: Ask) => void,
  repo?: string,
): MenuItem => [
  "Cherry-pick onto…",
  () => {},
  undefined,
  { icon: "commit", sub: listed(targets, on, (target) => ask(pickOf(commit, target, repo))) },
];

export const pickOf = (commit: string, target: string, repo?: string): Ask => ({
  action: "cherry-pick",
  source: null,
  target,
  repos: repo === undefined ? undefined : [repo],
  commits: [commit],
});

export function titleOf({ action, source, target, commits }: Ask): string {
  const [from, to] = [shortBranch(source ?? ""), shortBranch(target)];
  if (action === "merge") return `Merge ${from} into ${to}`;
  if (action === "rebase") return `Rebase ${from} onto ${to}`;
  return `Cherry-pick ${commits === undefined ? `from ${from}` : commitsOf(commits.length)} onto ${to}`;
}

/** What it does in one repository, a sentence each. */
export function saysOf({ action, target }: Ask, changes: string, plan: Planned): string[] {
  const { count, where, files } = plan;
  const many = commitsOf(count);
  const [are, them] = count === 1 ? ["is", "it"] : ["are", "them"];
  const said = [
    action === "merge"
      ? plan.ahead
        ? `\`${target}\` moves on by ${many}, with no merge commit.`
        : `${many} ${count === 1 ? "goes" : "go"} into \`${target}\`, with a merge commit.`
      : action === "rebase"
        ? count === 0
          ? `\`${changes}\` goes to where \`${target}\` is: it has no other commit of its own.`
          : `${many} ${are} made again on top of \`${target}\`.`
        : `${many} ${are} copied onto \`${target}\`.`,
  ];
  if (where === "checkout") said.push("The files of your checkout follow.");
  if (where === "chat") said.push(`The files in the worktree of “${plan.title}” follow.`);
  if (where === "worktree") said.push(`The files of the worktree that has \`${changes}\` follow.`);
  if (plan.merges > 0) said.push(`${plan.merges === 1 ? "1 merge commit is" : `${plan.merges} merge commits are`} left out.`);
  if (plan.pushed) said.push(`The remote has ${them} already: after this, a plain push of \`${changes}\` is refused there.`);
  if (plan.lands !== null) said.push(`The chat still lands in \`${plan.lands}\`: change that in Land.`);
  if (files.length > 0 && where === "switch") said.push(`Your checkout goes to \`${changes}\` to resolve the conflicts.`);
  return said;
}

export const actOf: Record<Action, string> = { merge: "Merge", rebase: "Rebase", "cherry-pick": "Cherry-pick" };
