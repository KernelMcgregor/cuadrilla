// The diagrams of a chat or the project's map, read again when `drawnAt` says one was drawn.

import { useEffect, useState } from "react";

import { problem } from "../chats/api";
import { asDiagrams, asMap, type Diagram, type ProjectMap } from "./diagrams";

export interface DiagramsRead {
  /** Null until they are read. */
  diagrams: Diagram[] | null;
  error: string | null;
  again(): void;
}

export function useDiagrams(path: string | null, drawnAt: string | null): DiagramsRead {
  const { found, error, again } = useRead(path, drawnAt, asDiagrams);
  return { diagrams: found, error, again };
}

/** `turn`: how the chat that draws it is doing, which says when it began or ended. */
export function useMap(
  path: string | null,
  drawnAt: string | null,
  turn: string,
): { map: ProjectMap | null; error: string | null; again(): void } {
  const { found, error, again } = useRead(path, `${drawnAt} ${turn}`, asMap);
  return { map: found, error, again };
}

/** `path`: null while there is nothing to read; `as` is one of this file's own, so always the same. */
function useRead<T>(path: string | null, key: string | null, as: (raw: unknown) => T) {
  const [read, setRead] = useState<{ path: string; found: T | null; error: string | null } | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (path === null) return;
    let current = true;
    window.openfleet.agentd.call("GET", path).then(
      (raw) => current && setRead({ path, found: as(raw), error: null }),
      (failure) =>
        current &&
        setRead((last) => ({
          path,
          found: last?.path === path ? last.found : null, // what is shown stays
          error: problem(failure),
        })),
    );
    return () => {
      current = false;
    };
  }, [path, key, tries, as]);
  const own = read !== null && read.path === path ? read : null;
  return { found: own?.found ?? null, error: own?.error ?? null, again: () => setTries((count) => count + 1) };
}
