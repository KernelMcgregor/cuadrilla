// The agent tree from the live state: who sits under whom, who waits on you, and the words of
// a row. The old dashboard's sidebar (renderNav and stateOf in web/static/app.js) does the same.

import type { AgentView, ContextView, LiveState } from "./state";

export interface TreeRow {
  agent: AgentView;
  depth: number;
}

/** A project's agents, each under its parent, depth first in the state's order. An agent
 *  whose parent is not among them (the orchestrator, an archived agent) is a root. */
export function agentTree(agents: AgentView[], archived: string[]): TreeRow[] {
  const hidden = new Set(archived);
  const shown = agents.filter((agent) => !hidden.has(agent.id));
  const ids = new Set(shown.map((agent) => agent.id));
  const children = new Map<string | null, AgentView[]>();
  for (const agent of shown) {
    const parent = agent.parent_id !== null && ids.has(agent.parent_id) ? agent.parent_id : null;
    children.set(parent, [...(children.get(parent) ?? []), agent]);
  }
  const rows: TreeRow[] = [];
  const seen = new Set<string>();
  const add = (parent: string | null, depth: number) => {
    for (const agent of children.get(parent) ?? []) {
      if (seen.has(agent.id)) continue;
      seen.add(agent.id);
      rows.push({ agent, depth });
      add(agent.id, depth + 1);
    }
  };
  add(null, 0);
  // Agents in a parent cycle have no root above them: show them at the top.
  for (const agent of shown) {
    if (!seen.has(agent.id)) {
      seen.add(agent.id);
      rows.push({ agent, depth: 0 });
    }
  }
  return rows;
}

/** The agents with a question open for you. */
export function waitingOnYou(state: LiveState): Set<string> {
  return new Set(
    state.decisions
      .filter((decision) => decision.state === undefined || decision.state === "open")
      .map((decision) => decision.agent_id),
  );
}

/** The status a row shows: `idle` when its own turn went fine but its agents still work. */
export function statusOf(agent: AgentView): string {
  const finished = agent.status === "done" || agent.status === "new";
  return finished && agent.children_running > 0 ? "idle" : agent.status;
}

const STATUS_TONES = {
  running: "working",
  idle: "working",
  waiting: "waiting",
  failed: "failed",
  done: "done",
} as const;

/** The dot of `statusOf(agent)`; none for a state that asks for nothing, such as stopped. */
export function statusTone(agent: AgentView) {
  return STATUS_TONES[statusOf(agent) as keyof typeof STATUS_TONES];
}

function tokens(n: number): string {
  return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
}

/** How full the agent's conversation is, or null when nothing is known. */
export function contextLabel(context: ContextView | null): string | null {
  if (context === null) return null;
  if (context.compacted) return "compacted";
  if (context.tokens === null) return null;
  if (context.percent === null || context.window === null) return `ctx ${context.tokens} tokens`;
  return `ctx ${context.percent}% · ${tokens(context.tokens)} of ${tokens(context.window)}`;
}
