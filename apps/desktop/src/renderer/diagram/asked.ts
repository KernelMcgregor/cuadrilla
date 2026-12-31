// The diagram that another view opens the Diagram tab on, such as What changed from What happened:
// the tab takes it when it shows, or at once where it is open.

import { useEffect } from "react";

let asked: { chat: string; name: string } | null = null;
const listeners = new Set<() => void>();

export function askDiagram(chat: string, name: string): void {
  asked = { chat, name };
  for (const listener of listeners) listener();
}

export function useAskedDiagram(chat: string, pick: (name: string) => void): void {
  useEffect(() => {
    const take = () => {
      if (asked?.chat !== chat) return;
      pick(asked.name);
      asked = null;
    };
    take();
    listeners.add(take);
    return () => void listeners.delete(take);
  }, [chat, pick]);
}
