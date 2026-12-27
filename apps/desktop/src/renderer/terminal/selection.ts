// Which terminal the Terminal panel shows, and the text last selected in each terminal. Both
// outlive the panel, which unmounts while another tab or view is shown: an agent's menu sets
// the first when it opens the agent's terminal, and the Session composer attaches the second.

import { useSyncExternalStore } from "react";

import type { ServerView } from "../tasks/state";

let selected: string | null = null;
const listeners = new Set<(id: string) => void>();

export function selectedTerminal(): string | null {
  return selected;
}

export function selectTerminal(id: string): void {
  selected = id;
  for (const listener of listeners) listener(id);
}

export function onSelectTerminal(listener: (id: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** What stands for the chat's run commands among the terminals: they show together. */
export const runsOf = (chatId: string): string => `runs:${chatId}`;

const selections = new Map<string, string>();

/** Note the text now selected in a terminal ("" when nothing is). */
export function noteSelection(id: string, text: string): void {
  if (text === "") selections.delete(id);
  else selections.set(id, text);
}

/** The text last selected in the terminal, kept after its view closes; "" for none. */
export function terminalSelection(id: string): string {
  return selections.get(id) ?? "";
}

/** Open the agent's terminal (its live one, or a new shell in its worktree; with `another`,
 *  always a new one, in `repo` of a folder of several) and show it. */
export async function openTerminal(
  agentId: string,
  show: () => void,
  another = false,
  repo: string | null = null,
): Promise<void> {
  const api = window.openfleet.terminal;
  const terminal = await (repo !== null
    ? api.open(agentId, another, repo)
    : another
      ? api.open(agentId, true)
      : api.open(agentId));
  selectTerminal(terminal.id);
  show();
}

/** Take the agent's conversation over in a terminal and show it; agentd's refusal is thrown. */
export async function takeOverAgent(agentId: string, show: () => void): Promise<void> {
  const terminal = await window.openfleet.terminal.takeOver(agentId);
  selectTerminal(terminal.id);
  show();
}

// The servers whose card was closed: it stays closed while that server runs.
let closed: ReadonlySet<string> = new Set();
const closers = new Set<() => void>();
const serverKey = ({ port, pid }: ServerView) => `${port}:${pid}`;

export function closeServerCard(server: ServerView): void {
  closed = new Set([...closed, serverKey(server)]);
  for (const listener of closers) listener();
}

function onClosed(listener: () => void): () => void {
  closers.add(listener);
  return () => void closers.delete(listener);
}

/** The servers whose card is not closed. */
export function useServerCards(servers: readonly ServerView[]): ServerView[] {
  const gone = useSyncExternalStore(onClosed, () => closed);
  return servers.filter((server) => !gone.has(serverKey(server)));
}
