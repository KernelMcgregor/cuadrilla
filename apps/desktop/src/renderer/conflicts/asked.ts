// The repository of your checkout whose conflicts another view asked Source control to show.

import { useSyncExternalStore } from "react";

import type { Place } from "../source/runs";

let asked: Place | null = null;
const listeners = new Set<() => void>();

export function askConflicts(place: Place | null): void {
  asked = place;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useAskedConflicts = (): Place | null => useSyncExternalStore(subscribe, () => asked);
