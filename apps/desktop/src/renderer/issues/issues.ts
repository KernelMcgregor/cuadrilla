// The Issues panel's rows: each open issue with its task and that task's pull request, and the
// filters and groups the panel shows them in. An issue's task is the lead named `issue-<N>`,
// which Assign to agent starts; its branch is the task's, and its pull request the one from
// that branch.

import type { PullSummary } from "../../main/forge";
import type { IssueSummary } from "../../main/issues";
import type { AgentView } from "../tasks/state";

/** Labels that stop an agent from taking an issue: work its sub-issues, or ask the owner. */
export const STOP_LABELS = ["epic", "needs owner"];

export interface IssueRow {
  issue: IssueSummary;
  task: AgentView | null;
  pull: PullSummary | null;
}

export interface Filters {
  /** Assigned to the signed-in user. */
  mine: boolean;
  ready: boolean;
  /** Not known to be blocked by an open issue. */
  unblocked: boolean;
}

export type GroupBy = "milestone" | "label";

export interface Group {
  name: string;
  rows: IssueRow[];
}

/** The name of the lead that works an issue. */
export const taskName = (number: number) => `issue-${number}`;

export function rowsOf(
  issues: IssueSummary[],
  agents: AgentView[],
  pulls: PullSummary[],
): IssueRow[] {
  return issues.map((issue) => {
    // The newest, when an issue was assigned more than once.
    const task =
      agents.findLast((a) => a.parent_id === null && a.name === taskName(issue.number)) ?? null;
    const pull =
      task?.branch != null ? (pulls.find((p) => p.branch === task.branch) ?? null) : null;
    return { issue, task, pull };
  });
}

/** An agent may take it: no task yet, no stop label, and no open blocker (known). */
export function isAgentReady({ issue, task }: IssueRow): boolean {
  return (
    task === null &&
    issue.blockedBy !== null &&
    issue.blockedBy.length === 0 &&
    !issue.labels.some((label) => STOP_LABELS.includes(label))
  );
}

export function filterRows(rows: IssueRow[], filters: Filters, me: string | null): IssueRow[] {
  return rows.filter(
    (row) =>
      (!filters.mine || (me !== null && row.issue.assignees.includes(me))) &&
      (!filters.ready || isAgentReady(row)) &&
      (!filters.unblocked || !row.issue.blockedBy?.length),
  );
}

/** Groups in name order, the issues with no milestone or no label last. An issue shows under
 *  each of its labels. */
export function groupRows(rows: IssueRow[], by: GroupBy): Group[] {
  const groups = new Map<string, IssueRow[]>();
  const none: IssueRow[] = [];
  for (const row of rows) {
    const names = by === "milestone" ? [row.issue.milestone ?? ""] : row.issue.labels;
    const kept = names.filter((name) => name !== "");
    if (kept.length === 0) none.push(row);
    for (const name of kept) groups.set(name, [...(groups.get(name) ?? []), row]);
  }
  const named = [...groups]
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
    .map(([name, grouped]) => ({ name, rows: grouped }));
  const rest = by === "milestone" ? "No milestone" : "No label";
  return none.length > 0 ? [...named, { name: rest, rows: none }] : named;
}
