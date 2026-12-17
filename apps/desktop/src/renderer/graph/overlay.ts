// What the Graph panel lays over the repo's graph: the agents working on each branch, and
// whether a task branch has fallen far behind the base.

import type { GitLogEntry } from "@tomplum/react-git-log";

import type { GitGraph, GraphBranch } from "../../main/git";
import type { AgentView } from "../tasks/state";

/** More commits behind the base than this, and a task branch gets a warning: merging the base
 *  in is due before its conflicts pile up. */
export const FAR_BEHIND = 20;

export interface BranchRow {
  branch: GraphBranch;
  /** The agents whose branch it is, in the live state's order. */
  agents: AgentView[];
  farBehind: boolean;
}

const isTaskBranch = (name: string) => name.startsWith("task/");

/** The graph's branches, each with its agents; archived agents are left out. */
export function branchRows(graph: GitGraph, agents: AgentView[], archived: string[]): BranchRow[] {
  const hidden = new Set(archived);
  return graph.branches.map((branch) => ({
    branch,
    agents: agents.filter((agent) => agent.branch === branch.name && !hidden.has(agent.id)),
    farBehind: isTaskBranch(branch.name) && (branch.behind ?? 0) > FAR_BEHIND,
  }));
}

/** The rows by their head commit: several branches can share one. */
export function headsByCommit(rows: BranchRow[]): Map<string, BranchRow[]> {
  const heads = new Map<string, BranchRow[]>();
  for (const row of rows) heads.set(row.branch.head, [...(heads.get(row.branch.head) ?? []), row]);
  return heads;
}

export function toEntries(graph: GitGraph): GitLogEntry[] {
  return graph.commits.map((commit) => ({
    hash: commit.hash,
    parents: commit.parents,
    branch: commit.branch,
    message: commit.message,
    committerDate: commit.committerDate,
    author: { name: commit.author },
  }));
}
