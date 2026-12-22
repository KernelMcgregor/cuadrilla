// Whether the Chats view's main area shows New chat instead of the open chat, and the issue it
// starts from. Like the selected agent, it outlives the screens; opening a chat leaves it.

import { useSyncExternalStore } from "react";

import type { ListedIssue } from "../../main/trackers";
import { onSelectAgent } from "../session/selection";

export interface NewChatShown {
  /** The issue the chat starts from, or none. */
  issue: ListedIssue | null;
}

let shown: NewChatShown | null = null;
const listeners = new Set<() => void>();

function tell(next: NewChatShown | null) {
  shown = next;
  for (const listener of listeners) listener();
}

export const openNewChat = (issue: ListedIssue | null = null): void => tell({ issue });

export function closeNewChat(): void {
  if (shown !== null) tell(null);
}

onSelectAgent(closeNewChat);

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const newChatShown = (): NewChatShown | null => shown;

export const useNewChat = (): NewChatShown | null => useSyncExternalStore(subscribe, newChatShown);
