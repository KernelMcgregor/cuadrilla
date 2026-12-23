// Which agent the Chat tab opens the chat of. It outlives the panel, which unmounts while another
// tab or view is shown. The chat list and the Team tab set it when a chat or an agent is
// opened, and the Graph panel when an agent's badge is clicked.

import { useSyncExternalStore } from "react";

let selected: string | null = null;
const listeners = new Set<(id: string) => void>();

export function selectedAgent(): string | null {
  return selected;
}

export function selectAgent(id: string): void {
  selected = id;
  for (const listener of listeners) listener(id);
}

export function onSelectAgent(listener: (id: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useSelectedAgent = (): string | null =>
  useSyncExternalStore(onSelectAgent, selectedAgent);
