// Which agent the Chat tab opens the chat of. It outlives the panel, which unmounts while another
// tab or view is shown. The chat list and the Team tab set it when a chat or an agent is
// opened, and the commit graph when a chat's branch is clicked.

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

// The chat whose composer another tab or the Inbox sends you to: its Chat tab puts the cursor
// there as it opens, or at once when it is open.
let writing: string | null = null;
const writers = new Set<() => void>();

export function writeIn(chatId: string): void {
  writing = chatId;
  for (const listener of writers) listener();
}

export function onWriteIn(listener: () => void): () => void {
  writers.add(listener);
  return () => writers.delete(listener);
}

/** Whether you were sent to this chat's composer; once. */
export function takeWriting(chatId: string): boolean {
  const wanted = writing === chatId;
  if (wanted) writing = null;
  return wanted;
}

export const useSelectedAgent = (): string | null =>
  useSyncExternalStore(onSelectAgent, selectedAgent);
