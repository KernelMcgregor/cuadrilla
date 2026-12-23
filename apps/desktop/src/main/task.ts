// A task's lead, as the main process finds the task's pull request and the renderer sends its
// review threads: one walk, so both name the same agent; and an issue's lead. No imports: the
// renderer uses it too.

export interface TaskAgent {
  id: string;
  branch?: unknown;
  parent_id?: unknown;
  role?: unknown;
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

/** The agent's task: its lead and its branch. A chat's lead has no branch of its own while its
 *  workers share the worktree of the first one: the branch is then that worker's. A lead below
 *  it has a task of its own. */
export function taskOf<A extends TaskAgent>(
  agents: A[],
  agentId: string,
): { lead: A; branch: string } | null {
  const lead = taskLeadOf(agents, agentId);
  if (lead !== null) return { lead, branch: lead.branch as string };
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const seen = new Set<string>();
  let chat = byId.get(agentId);
  while (chat !== undefined && chat.role !== "lead" && !seen.has(chat.id)) {
    seen.add(chat.id);
    chat = typeof chat.parent_id === "string" ? byId.get(chat.parent_id) : undefined;
  }
  if (chat?.role !== "lead") return null;
  const team = new Set([chat.id]);
  for (let size = 0; size !== team.size; ) {
    size = team.size;
    for (const { id, parent_id, role } of agents) {
      if (role !== "lead" && typeof parent_id === "string" && team.has(parent_id)) team.add(id);
    }
  }
  const owner = agents.find(
    ({ id, branch }) => team.has(id) && typeof branch === "string" && branch !== "",
  );
  return owner === undefined ? null : { lead: chat, branch: owner.branch as string };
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
