// A chat's team (ADR 0013): its lead and every agent below it, from the live state and the
// chat's checklists (`GET /api/projects/<name>/chats/<id>/checklists`), which also name the
// archived ones; and the messages between them (`GET /api/teams/<lead>/messages`, `Message` in
// services/agentd/src/agentd/messages.py).

import { useCallback, useEffect, useRef, useState } from "react";

import { agentsOf, asChecklists, type Checklist } from "../chat/record";
import type { AgentView, LiveState } from "../tasks/state";
import { waitingOnYou } from "../tasks/tree";

export interface Member {
  id: string;
  name: string;
  status: string;
  /** How far below the lead it is; an archived agent counts as right below it. */
  depth: number;
  /** Null for an archived agent, which the live state leaves out. */
  agent: AgentView | null;
  checklist: Checklist | null;
}

export interface TeamMessage {
  id: number;
  sender_id: string;
  recipient_id: string;
  body: string;
  attachment_path: string | null;
  /** queued, or blocking: it wakes its reader. */
  mode: string;
  contract: boolean;
  created_at: string;
  delivered_at: string | null;
  /** Taken back before it was read. */
  withdrawn_at: string | null;
}

/** The agent at the top of the agent's chat: its id is the chat's. An agent the state does not
 *  have is taken as its own. */
export function chatIdOf(agentId: string, agents: readonly AgentView[]): string {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const seen = new Set<string>();
  let id = agentId;
  while (!seen.has(id)) {
    seen.add(id);
    const parent = byId.get(id)?.parent_id;
    if (!parent || !byId.has(parent)) break;
    id = parent;
  }
  return id;
}

/** The chats with a question open for you, by their ids. */
export function chatsWaiting(state: LiveState): Set<string> {
  const agents = agentsOf(state);
  const waiting = waitingOnYou(state);
  return new Set(
    agents.filter(({ id }) => waiting.has(id)).map(({ id }) => chatIdOf(id, agents)),
  );
}

/** The chat's agents as a tree, depth first: each under the one that started it. */
export function members(
  chatId: string,
  agents: readonly AgentView[],
  checklists: readonly Checklist[],
): Member[] {
  const lists = new Map(checklists.map((each) => [each.agent_id, each]));
  const out: Member[] = [];
  const seen = new Set<string>();
  const add = (agent: AgentView, depth: number) => {
    if (seen.has(agent.id)) return;
    seen.add(agent.id);
    const checklist = lists.get(agent.id) ?? null;
    out.push({ id: agent.id, name: agent.name, status: agent.status, depth, agent, checklist });
    for (const each of agents) if (each.parent_id === agent.id) add(each, depth + 1);
  };
  const lead = agents.find((agent) => agent.id === chatId);
  if (lead) add(lead, 0);
  for (const checklist of checklists) {
    const { agent_id: id, name, status } = checklist;
    if (seen.has(id)) continue;
    // Archived, or at work under an archived one.
    const agent = agents.find((each) => each.id === id) ?? null;
    if (agent) add(agent, 1);
    else out.push({ id, name, status, depth: id === chatId ? 0 : 1, agent, checklist });
  }
  return out;
}

/** The messages of the route's body, without those taken back; null for anything else. */
export function asMessages(raw: unknown): TeamMessage[] | null {
  const listed = (raw as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(listed)) return null;
  return (listed as TeamMessage[]).filter(
    (each) => typeof each?.id === "number" && !each.withdrawn_at,
  );
}

/** Every message between the chat's agents, oldest first. The service keeps them by the nearest
 *  lead above the sender, so each agent that has its own agents is asked for, and each
 *  archived one, which may have had some. */
export async function readMessages(
  chatId: string,
  team: readonly Member[],
): Promise<TeamMessage[]> {
  const parents = new Set(team.map((each) => each.agent?.parent_id));
  const leads = [
    chatId,
    ...team.filter((each) => each.agent === null || parents.has(each.id)).map((each) => each.id),
  ];
  const read = await Promise.all(
    [...new Set(leads)].map(async (id) => {
      const path = `/api/teams/${encodeURIComponent(id)}/messages`;
      const found = asMessages(await window.openfleet.agentd.call("GET", path));
      if (found === null) throw new Error("agentd sent no messages");
      return found;
    }),
  );
  return read.flat().sort((a, b) => a.id - b.id);
}

/** The team of the agent's chat, its checklists read again with each live state and on
 *  `refresh`; null while no agent is picked. Its agents show from the state alone until the
 *  checklists are read, and if they can't be. */
export function useTeam(
  agentId: string | null,
  state: LiveState | null,
  starts: number,
): { chatId: string; team: Member[]; refresh(): Promise<void> } | null {
  const [read, setRead] = useState<{ chatId: string; checklists: Checklist[] } | null>(null);
  const latest = useRef(0);
  const agents = agentsOf(state);
  const chatId = agentId === null ? null : chatIdOf(agentId, agents);
  const project =
    agents.find((agent) => agent.id === chatId)?.project ?? state?.projects[0]?.name ?? null;

  const refresh = useCallback(async () => {
    // Only the last read counts: an earlier one may answer after it.
    const ticket = ++latest.current;
    if (chatId === null || project === null) return;
    const chat = `/api/projects/${encodeURIComponent(project)}/chats/${encodeURIComponent(chatId)}`;
    try {
      const raw = await window.openfleet.agentd.call("GET", `${chat}/checklists`);
      const checklists = asChecklists(raw);
      if (ticket === latest.current && checklists !== null) setRead({ chatId, checklists });
    } catch {
      // What was read before stays; the next live state reads again.
    }
  }, [chatId, project]);

  useEffect(() => {
    void refresh();
    return () => {
      latest.current += 1;
    };
  }, [refresh, state, starts]);

  if (chatId === null) return null;
  return {
    chatId,
    team: members(chatId, agents, read?.chatId === chatId ? read.checklists : []),
    refresh,
  };
}
