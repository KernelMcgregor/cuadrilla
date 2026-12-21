// A task's lead, as the main process finds the task's pull request and the renderer sends its
// review threads: one walk, so both name the same agent; and an issue's lead. No imports: the
// renderer uses it too.

export interface TaskAgent {
  id: string;
  branch?: unknown;
  parent_id?: unknown;
}

/** The agent's task lead: the agent itself or the nearest agent above it that has a branch
 *  (sub-agents share their lead's worktree); null when none has one. */
export function taskLeadOf<A extends TaskAgent>(agents: A[], agentId: string): A | null {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const seen = new Set<string>();
  let current = byId.get(agentId);
  while (current !== undefined && !seen.has(current.id)) {
    seen.add(current.id);
    if (typeof current.branch === "string" && current.branch !== "") return current;
    current = typeof current.parent_id === "string" ? byId.get(current.parent_id) : undefined;
  }
  return null;
}

/** The name of the lead that works an issue, which Assign to agent gives it: the Issues panel
 *  finds an issue's task by it: `issue-12`, or `issue-ENG-123` for a Linear issue. */
export const taskName = (key: string) => `issue-${key}`;

/** The name of the lead that reviews a pull request, which Review with agents gives it: the
 *  Pull request panel finds a request's review by it. */
export const reviewName = (number: number) => `review-${number}`;

/** The pull request a lead reviews, from its name; null for a lead that isn't a review's. */
export function reviewNumber(name: unknown): number | null {
  const match = typeof name === "string" ? /^review-([1-9]\d{0,8})$/.exec(name) : null;
  return match ? Number(match[1]) : null;
}
