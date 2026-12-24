// That the window's folder changed in Git from inside the app (a Fetch, Pull or Push), so that
// the top bar and the Source control view read it again at once rather than on their timers.

import { useSyncExternalStore } from "react";

let count = 0;
const listeners = new Set<() => void>();

export function gitChanged(): void {
  count++;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** A number that grows with each change. */
export const useGitChanges = (): number => useSyncExternalStore(subscribe, () => count);
