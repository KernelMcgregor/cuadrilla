// Which plan decision the Plan review panel shows. It outlives the panel, which unmounts while
// another tab or view is shown. The Inbox sets it when a plan review is opened.

let selected: number | null = null;
const listeners = new Set<(id: number) => void>();

export function selectedPlan(): number | null {
  return selected;
}

export function selectPlan(id: number): void {
  selected = id;
  for (const listener of listeners) listener(id);
}

export function onSelectPlan(listener: (id: number) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
