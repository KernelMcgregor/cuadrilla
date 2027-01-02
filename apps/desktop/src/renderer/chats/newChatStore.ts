// Whether the Chats view's main area shows New chat instead of the open chat, the issue it
// starts from, the workflow it starts with and the branch it starts from. Like the selected
// agent, it outlives the screens; opening a chat leaves it.

import { useSyncExternalStore } from "react";

import type { ListedIssue } from "../../main/trackers";
import { onSelectAgent } from "../session/selection";

export interface NewChatShown {
  /** The issue the chat starts from, or none. */
  issue: ListedIssue | null;
  /** The workflow to pick when it opens (Debug, for an issue that is a bug); null: as it was. */
  workflow: string | null;
  /** The branch to pick when it opens (a pull request's, from Source control); null: as it was. */
  branch: string | null;
  /** The repository that branch is in, in a folder of several. */
  repo: string | null;
  /** What its message begins with, such as the part of the map it is about. */
  text?: string;
  /** Whether it opens at its list of workflows. */
  picksWorkflow?: boolean;
  /** Why the chat that was asked for elsewhere didn't start: it is here to try again. */
  error?: string;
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
  branch: string | null = null,
  repo: string | null = null,
): void => tell({ issue, workflow, branch, repo });

/** New chat, about something: its message begins with `text`. */
export const openNewChatAbout = (text: string): void =>
  tell({ issue: null, workflow: null, branch: null, repo: null, text });

/** New chat on an issue, after starting one on it elsewhere failed. */
export const openNewChatAgain = (issue: ListedIssue, workflow: string | null, error: string): void =>
  tell({ issue, workflow, branch: null, repo: null, error });

/** New chat, at its list of workflows. */
export const openWorkflowPick = (): void =>
  tell({ issue: null, workflow: null, branch: null, repo: null, picksWorkflow: true });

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
