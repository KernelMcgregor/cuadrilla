// What each chat's Changes tab shows: the file picked there or from an edit card, and the agent
// whose worktree it is in, for a chat whose agents have one each. It outlives the tab.

import { useSyncExternalStore } from "react";

export interface Picked {
  path: string | null;
  agent: string | null;
  /** In a folder of several repositories, the only one whose files show; null: all. */
  repo: string | null;
}

const NOTHING: Picked = { path: null, agent: null, repo: null };
const byChat = new Map<string, Picked>();
const listeners = new Set<() => void>();

export function openChange(
  chatId: string,
  path: string | null,
  agent: string | null,
  repo: string | null = null,
): void {
  byChat.set(chatId, { path, agent, repo });
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const usePicked = (chatId: string | null): Picked =>
  useSyncExternalStore(subscribe, () => (chatId !== null && byChat.get(chatId)) || NOTHING);
