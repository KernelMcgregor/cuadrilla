// The diagrams of a chat or the views of a map, read again when `drawnAt` says one was drawn.

import { useEffect, useState } from "react";

import { problem } from "../chats/api";
import { asDiagrams, type Diagram } from "./diagrams";

export interface DiagramsRead {
  /** Null until they are read. */
  diagrams: Diagram[] | null;
  error: string | null;
  again(): void;
}

/** `path`: null while there is nothing to read. */
export function useDiagrams(path: string | null, drawnAt: string | null): DiagramsRead {
  const [read, setRead] = useState<{ path: string; diagrams: Diagram[] | null; error: string | null } | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (path === null) return;
    let current = true;
    window.openfleet.agentd.call("GET", path).then(
      (raw) => current && setRead({ path, diagrams: asDiagrams(raw), error: null }),
      (failure) =>
        current &&
        setRead((last) => ({
          path,
          diagrams: last?.path === path ? last.diagrams : null, // what is shown stays
          error: problem(failure),
        })),
    );
    return () => {
      current = false;
    };
  }, [path, drawnAt, tries]);
  const own = read !== null && read.path === path ? read : null;
  return { diagrams: own?.diagrams ?? null, error: own?.error ?? null, again: () => setTries(tries + 1) };
}
