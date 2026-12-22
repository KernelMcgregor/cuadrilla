// What you have written and not sent: kept while its screen is off the window, since another
// view, another tab or a closed Inbox takes the screen away. The Shell holds the drafts, so they
// last as long as the window's folder does; without a Shell, a draft lasts as long as its screen.

import { createContext, useContext, useState } from "react";

export const DraftsContext = createContext<Map<string, unknown> | null>(null);

/** Like `useState`, kept under `key`. A change made after the screen has gone (a message sent
 *  meanwhile empties its box) counts too. */
export function useDraft<T>(
  key: string,
  initial: T,
): [T, (next: T | ((now: T) => T)) => void] {
  const [own] = useState(() => new Map<string, unknown>());
  const drafts = useContext(DraftsContext) ?? own;
  const [, redraw] = useState(0);
  const read = () => (drafts.has(key) ? (drafts.get(key) as T) : initial);
  const change = (next: T | ((now: T) => T)) => {
    drafts.set(key, typeof next === "function" ? (next as (now: T) => T)(read()) : next);
    redraw((count) => count + 1);
  };
  return [read(), change];
}
