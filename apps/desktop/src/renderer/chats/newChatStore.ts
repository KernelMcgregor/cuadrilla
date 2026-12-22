// Whether the Chats view's main area shows New chat instead of the open chat, the issue it
// starts from and the workflow it starts with. Like the selected agent, it outlives the screens;
// opening a chat leaves it.

import { useSyncExternalStore } from "react";

import type { ListedIssue } from "../../main/trackers";
import { onSelectAgent } from "../session/selection";

export interface NewChatShown {
  /** The issue the chat starts from, or none. */
  issue: ListedIssue | null;
  /** The workflow to pick when it opens (the Issues view's Debug for a bug); null: as it was. */
  workflow: string | null;
}

let shown: NewChatShown | null = null;
const listeners = new Set<() => void>();

function tell(next: NewChatShown | null) {
  shown = next;
  for (const listener of listeners) listener();
}

export const openNewChat = (
  issue: ListedIssue | null = null,
  workflow: string | null = null,
): void => tell({ issue, workflow });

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
