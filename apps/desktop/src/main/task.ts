// A task's lead, as the main process finds the task's pull request and the renderer sends its
// review threads: one walk, so both name the same agent; and an issue's lead. No imports: the
// renderer uses it too.

export interface TaskAgent {
  id: string;
  branch?: unknown;
  parent_id?: unknown;
  role?: unknown;
  /** The repositories of its workspace, in a folder that holds several (ADR 0024). */
  repos?: unknown;
}

/** A repository of a chat's workspace: the chat's branch in it, and what that started from. */
export interface TaskRepo {
  name: string;
  branch: string;
  base: string;
  /** The chat changed it: a commit, or a file. */
  changed: boolean;
}

/** The repositories of the agent's own workspace; none where its folder is one, or has no Git. */
export function reposOf(agent: TaskAgent): TaskRepo[] {
  if (!Array.isArray(agent.repos)) return [];
  return agent.repos.flatMap((each: Partial<TaskRepo> | null) =>
    typeof each?.name === "string" && typeof each.branch === "string"
      ? [
          {
            name: each.name,
            branch: each.branch,
            base: typeof each.base === "string" ? each.base : "",
            changed: each.changed === true,
          },
        ]
      : [],
  );
}

const hasBranch = (agent: TaskAgent) =>
  (typeof agent.branch === "string" && agent.branch !== "") || reposOf(agent).length > 0;

/** The agent's task lead: the agent itself or the nearest agent above it that has a branch, in
 *  its folder's repository or in those of its workspace
 *  (sub-agents share their lead's worktree); null when none has one. */
export function taskLeadOf<A extends TaskAgent>(agents: A[], agentId: string): A | null {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const seen = new Set<string>();
  let current = byId.get(agentId);
  while (current !== undefined && !seen.has(current.id)) {
    seen.add(current.id);
    if (hasBranch(current)) return current;
    current = typeof current.parent_id === "string" ? byId.get(current.parent_id) : undefined;
  }
  return null;
}

/** The agent's task: its lead and its branch ("" in a folder of several repositories: `reposOf`
 *  its lead has them). A chat's lead has no branch of its own while its
 *  workers share the worktree of the first one: the branch is then that worker's. A lead below
 *  it has a task of its own. */
export function taskOf<A extends TaskAgent>(
  agents: A[],
  agentId: string,
): { lead: A; branch: string } | null {
  const lead = taskLeadOf(agents, agentId);
  if (lead !== null) return { lead, branch: typeof lead.branch === "string" ? lead.branch : "" };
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

/** The name of the lead that reviews a pull request, which Review with agents gives it: the
 *  Pull request panel finds a request's review by it. `repo`: whose request it is, in a folder of
 *  several repositories. */
export const reviewName = (number: number, repo?: string) =>
  repo === undefined ? `review-${number}` : `review-${repo}-${number}`;

/** The pull request a lead reviews, from its name; null for a lead that isn't a review's. In a
 *  folder of several repositories the name says whose it is, and the lead has a branch in it. */
export function reviewOf(
  lead: TaskAgent & { name?: unknown },
): { number: number; repo?: string } | null {
  const name = typeof lead.name === "string" ? lead.name : "";
  const match = /^review-(?:(.+)-)?([1-9]\d{0,8})$/.exec(name);
  if (match === null) return null;
  const [, repo, number] = match;
  if (repo === undefined) return { number: Number(number) };
  return reposOf(lead).some((each) => each.name === repo) ? { number: Number(number), repo } : null;
}
