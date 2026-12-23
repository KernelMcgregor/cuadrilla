// Which terminal the Terminal panel shows, and the text last selected in each terminal. Both
// outlive the panel, which unmounts while another tab or view is shown: an agent's menu sets
// the first when it opens the agent's terminal, and the Session composer attaches the second.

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

/** Open the agent's terminal (its live one, or a new shell in its worktree) and show it. */
export async function openTerminal(agentId: string, show: () => void): Promise<void> {
  const terminal = await window.openfleet.terminal.open(agentId);
  selectTerminal(terminal.id);
  show();
}

/** Take the agent's conversation over in a terminal and show it; agentd's refusal is thrown. */
export async function takeOverAgent(agentId: string, show: () => void): Promise<void> {
  const terminal = await window.openfleet.terminal.takeOver(agentId);
  selectTerminal(terminal.id);
  show();
}
