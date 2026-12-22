// The open chat, as its tabs see it (ADR 0013): its team, the worktree its work is in, whether its
// workflow plans and the servers that run for it. The Shell works it out once from the selected
// agent, the live state and the chat list's rows, and gives it to the tabs, which show that chat
// and nothing of another.

import { createContext, useContext, useSyncExternalStore } from "react";

import { agentsOf } from "../chat/record";
import { useSelectedAgent } from "../session/selection";
import type { AgentView, LiveState, ServerView } from "../tasks/state";
import { chatIdOf } from "../team/team";
import { teamOf, type ListedChat } from "./list";

export interface OpenChat {
  /** Its lead's id. */
  id: string;
  project: string;
  /** The lead and every agent below it. */
  team: AgentView[];
  /** Where its work is: the chat's worktree, else its lead's directory. */
  worktree: string;
  /** The agent working in that directory, whose shells open there. */
  host: string;
  /** Its workflow has the lead plan for your review first. */
  plans: boolean;
  /** What runs on its ports. */
  servers: ServerView[];
}

/** The chat of the agent; null while none is picked, or the live state does not have it. */
export function openChat(
  agentId: string | null,
  state: LiveState | null,
  rows: readonly ListedChat[],
): OpenChat | null {
  if (agentId === null || state === null) return null;
  const agents = agentsOf(state);
  const id = chatIdOf(agentId, agents);
  const lead = agents.find((agent) => agent.id === id);
  if (lead === undefined) return null;
  const team = teamOf(id, agents);
  const row = rows.find((each) => each.id === id);
  const worktree = row?.worktree ?? lead.cwd;
  return {
    id,
    project: lead.project,
    team,
    worktree,
    host: (team.find((agent) => agent.cwd === worktree) ?? lead).id,
    plans: row?.plans === true,
    servers: state.servers.filter((server) => server.chat === id),
  };
}

/** The selected agent's chat, from the live state and the chat list's rows. */
export const useSelectedChat = (state: LiveState | null): OpenChat | null =>
  openChat(useSelectedAgent(), state, useChatRows());

export const OpenChatContext = createContext<OpenChat | null>(null);

/** The open chat; null while none is. */
export const useOpenChat = (): OpenChat | null => useContext(OpenChatContext);

// The chat list's last rows, so that the Shell needn't read them again.
const byProject = new Map<string, readonly ListedChat[]>();
let rows: readonly ListedChat[] = [];
const listeners = new Set<() => void>();

/** The chat list read the project's rows: its listed, snoozed and archived chats. */
export function noteChats(project: string, next: readonly ListedChat[]): void {
  byProject.set(project, next);
  rows = [...byProject.values()].flat();
  for (const listener of listeners) listener();
}

function onChats(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useChatRows = (): readonly ListedChat[] => useSyncExternalStore(onChats, () => rows);
