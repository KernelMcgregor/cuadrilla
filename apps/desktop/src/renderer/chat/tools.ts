// What an agent did with a tool, in words. cuadrilla's own tools (the `orch` MCP server,
// services/agentd/src/agentd/mcp_server.py) say what they do; any other is called by its name.

/** Each own tool: what the agent did, what it is doing, and to what. */
const OWN: Record<string, [did: string, doing: string, what: string]> = {
  add_board_item: ["added", "adding", "a card to the board"],
  add_project: ["added", "adding", "a project"],
  agent_log: ["read", "reading", "an agent's log"],
  archive_agent: ["archived", "archiving", "an agent"],
  ask_project_lead: ["asked", "asking", "a project's lead"],
  choose_env_file: ["looked at", "looking at", "the chat's env file"],
  delete_board_item: ["removed", "removing", "a card from the board"],
  dispatch_board: ["started", "starting", "work from the board"],
  get_agent: ["checked on", "checking on", "an agent"],
  issue_action: ["worked on", "working on", "an issue"],
  list_agents: ["checked on", "checking on", "the agents"],
  list_board: ["read", "reading", "the board"],
  list_projects: ["looked at", "looking at", "the projects"],
  list_roles: ["looked at", "looking at", "the roles"],
  list_team: ["looked at", "looking at", "its team"],
  make_agent: ["wrote", "writing", "a role for an agent"],
  memory_read: ["read", "reading", "the memory"],
  pick_workflow: ["picked", "picking", "the workflow"],
  post_message: ["sent", "sending", "a message to its team"],
  propose_memory: ["proposed", "proposing", "something to remember"],
  describe_change: ["described", "describing", "a change outside the code"],
  quick_action: ["asked", "asking", "for a Git action"],
  read_git: ["read", "reading", "the repositories' Git"],
  draw_diagram: ["drew", "drawing", "a diagram"],
  draw_map: ["drew", "drawing", "the project map"],
  read_inbox: ["read", "reading", "its messages"],
  remove_project: ["removed", "removing", "a project"],
  request_decision: ["asked", "asking", "you a question"],
  review_plan: ["reviewed", "reviewing", "a plan"],
  send_message: ["gave", "giving", "an agent its task"],
  set_issue_status: ["set", "setting", "the issue's status"],
  set_project_provider: ["set", "setting", "a project's program"],
  set_task_estimate: ["estimated", "estimating", "what the task costs"],
  spawn_agent: ["started", "starting", "an agent"],
  step_result: ["reported", "reporting", "the step's result"],
  stop_agent: ["stopped", "stopping", "an agent"],
  update_board_item: ["updated", "updating", "a card on the board"],
  wait_for_agents: ["waited for", "waiting for", "its agents"],
  withdraw_decision: ["took back", "taking back", "a question"],
  withdraw_message: ["took back", "taking back", "a message"],
};

/** The own tool of that name, as each program writes it: `mcp__orch__step_result`,
 *  `orch.step_result`, `orch_step_result`. */
function own(tool: string) {
  const name = /^(?:mcp_+)?orch(?:_+|\.)(\w+)$/.exec(tool)?.[1];
  return name !== undefined && Object.hasOwn(OWN, name) ? OWN[name] : undefined;
}

/** Any other tool's name; one of an MCP server's, without the program's way of writing it. */
function named(tool: string): string {
  const [, server, name] = /^mcp__(.+?)__(.+)$/.exec(tool) ?? [];
  return name === undefined ? tool : `${name} (${server})`;
}

/** The file a use of a program's own reading tool is about; null: another tool, or not said. */
export function fileRead(tool: string | null, text: string): string | null {
  if (tool === null || !/^read(?:_?file)?$/i.test(tool)) return null;
  try {
    const given = JSON.parse(text) as Record<string, unknown> | null;
    const path = given?.file_path ?? given?.path ?? given?.filePath;
    return typeof path === "string" && path !== "" ? path : null;
  } catch {
    return null; // cut short
  }
}

/** Whether the tool starts another agent. */
export const started = (tool: string | null): boolean =>
  tool !== null && own(tool) === OWN.spawn_agent;

/** What the agent does with it now: a verb, and to what. */
export function toolNow(tool: string | null): [verb: string, what: string] {
  if (tool === null) return ["using", "a tool"];
  const [, doing, what] = own(tool) ?? [];
  return doing === undefined || what === undefined ? ["using", named(tool)] : [doing, what];
}

/** What the agent did with them, after its name, each once: "used Read, Grep and reported the
 *  step's result". */
export function toolsUsed(tools: readonly string[]): string {
  const used = new Set<string>();
  const did = new Set<string>();
  for (const tool of tools) {
    const words = own(tool);
    if (words === undefined) used.add(named(tool));
    else did.add(`${words[0]} ${words[2]}`);
  }
  const parts = [...(used.size > 0 ? [`used ${[...used].join(", ")}`] : []), ...did];
  const last = parts.pop() ?? "";
  return parts.length === 0 ? last : `${parts.join(", ")} and ${last}`;
}
