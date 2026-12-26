// Which plan decision the open chat's Plan tab shows. The picks outlive the panel, which unmounts
// while another tab or view is shown. The Inbox picks one when a plan review is opened; a chat
// shows the last one picked of its agents, else the newest of its plans that waits for you, else
// the last one you answered: an answered plan waits no more, and must not go from under you.

import type { OpenChat } from "../chats/open";
import type { DecisionView } from "../tasks/state";

interface Pick {
  id: number;
  /** The agent whose plan it is. */
  agentId: string;
}

let picks: Pick[] = [];
let answered: Pick[] = [];
const listeners = new Set<(id: number) => void>();

/** The plan picked last, in any chat. */
export function selectedPlan(): number | null {
  return picks.at(-1)?.id ?? null;
}

export function selectPlan(id: number, agentId: string): void {
  picks = [...picks.filter((pick) => pick.id !== id), { id, agentId }];
  for (const listener of listeners) listener(id);
}

/** You are answering the plan. Said before the answer is sent: the live state can drop the plan
 *  before the answer's response arrives. */
export function answeringPlan(id: number, agentId: string): void {
  answered = [...answered.filter((plan) => plan.id !== id), { id, agentId }];
}

/** The plans with comments or edits not sent yet: approving one elsewhere would drop them. */
const written = new Set<number>();

export function writingPlan(id: number, writing: boolean): void {
  if (writing) written.add(id);
  else written.delete(id);
}

export const isWritingPlan = (id: number): boolean => written.has(id);

export function onSelectPlan(listener: (id: number) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The plan the chat's tab shows; null when it has none to show. */
export function chatPlan(chat: OpenChat, decisions: readonly DecisionView[]): number | null {
  const team = new Set(chat.team.map((agent) => agent.id));
  const picked = picks.findLast((pick) => team.has(pick.agentId));
  if (picked !== undefined) return picked.id;
  const waiting = decisions
    .filter(
      (each) =>
        each.kind === "plan" &&
        team.has(each.agent_id) &&
        (each.state === undefined || each.state === "open"),
    )
    .map((each) => each.id);
  if (waiting.length > 0) return Math.max(...waiting);
  return answered.findLast((plan) => team.has(plan.agentId))?.id ?? null;
}
