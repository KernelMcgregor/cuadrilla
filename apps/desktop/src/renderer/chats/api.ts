// The service's chat routes the renderer uses, and a word to every screen that shows chats when
// one was changed here: the live state does not hold what you set on a chat (done, snoozed), so
// no push of it follows.

import { useEffect, useState } from "react";

import type { ListedChat } from "./list";
import { asChats } from "../chat/record";

/** How often a tab reads again what no stream pushes, while an agent of its chat works. */
export const FOLLOW_MS = 2500;

export const chatsPath = (project: string) => `/api/projects/${encodeURIComponent(project)}/chats`;

export const chatPath = (project: string, chatId: string) =>
  `${chatsPath(project)}/${encodeURIComponent(chatId)}`;

/** The project's chats: the listed ones, or only the snoozed or the archived ones. */
export async function readChats(
  project: string,
  which?: "snoozed" | "archived",
): Promise<ListedChat[]> {
  const query = which === undefined ? "" : `?${which}=1`;
  return asChats(await window.openfleet.agentd.call("GET", chatsPath(project) + query)) ?? [];
}

const listeners = new Set<() => void>();

export function chatsChanged(): void {
  for (const listener of listeners) listener();
}

/** Goes up with each change of a chat made in this window, for the reads that depend on it. */
export function useChatChanges(): number {
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    const listener = () => setChanges((count) => count + 1);
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, []);
  return changes;
}

export const problem = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);
