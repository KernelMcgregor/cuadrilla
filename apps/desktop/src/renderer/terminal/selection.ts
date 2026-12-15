// Which terminal the Terminal panel shows. It outlives the panel, which unmounts while another
// centre tab is shown, and the agent tree sets it when it opens an agent's terminal.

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
