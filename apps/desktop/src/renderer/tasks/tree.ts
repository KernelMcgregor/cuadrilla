// What an agent's row or card says, from the live state: its status, how full its conversation is
// and whether it waits on you. The old dashboard's sidebar (renderNav and stateOf in
// web/static/app.js) does the same.

import type { AgentView, ContextView, LiveState } from "./state";

/** The agents with a question open for you. */
export function waitingOnYou(state: LiveState): Set<string> {
  return new Set(
    state.decisions
      .filter((decision) => decision.state === undefined || decision.state === "open")
      .map((decision) => decision.agent_id),
  );
}

/** The status to show: `idle` when its own turn went fine but its agents still work. */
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
