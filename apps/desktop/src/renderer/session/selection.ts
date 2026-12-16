// Which agent the Session panel shows. It outlives the panel, which unmounts while another
// centre tab is shown, and the agent tree sets it when an agent's session is opened.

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
