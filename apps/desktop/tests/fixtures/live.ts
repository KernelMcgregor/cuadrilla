// Live states as agentd's `/api/state` sends them, cut to the fields the IDE reads.

import type { AgentView, LiveState } from "../../src/renderer/tasks/state";

export function agent(id: string, fields: Partial<AgentView> = {}): AgentView {
  return {
    id,
    project: "my-app",
    name: id,
    role: "worker",
    provider: "claude",
    model: "sonnet",
    effort: null,
    parent_id: null,
    cwd: null,
    launch_config: false,
    branch: null,
    status: "done",
    cwd: `/work/my-app/.orch/worktrees/${id}`,
    branch: `orch/${id}`,
    session_id: null,
    paused_by_user: false,
    children_running: 0,
    queued_runs: 0,
    context: null,
    ...fields,
  };
}

export function live(agents: AgentView[], fields: Partial<LiveState> = {}): LiveState {
  return {
    projects: [{ name: "my-app", path: "~/src/my-app", base_branch: "main", agents }],
    archived: [],
    decisions: [],
    providers: [
      {
        name: "claude",
        models: [
          { value: "opus", label: "Opus" },
          { value: "sonnet", label: "Sonnet" },
        ],
        efforts: ["low", "medium", "high"],
      },
    ],
    ...fields,
  };
}
