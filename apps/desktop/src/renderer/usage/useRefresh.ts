// Spend changes when turns end, which the live state shows: `read` runs at first, whenever the
// service starts, and after the live state changes, at most once per REFRESH_MS since the state
// changes with every event of every agent.

import { useEffect, useRef } from "react";

import { useLiveState } from "../tasks/useLiveState";

export const REFRESH_MS = 10_000;

export function useRefresh(read: () => Promise<void>): { running: boolean } {
  const { state, running, starts } = useLiveState();
  const lastRead = useRef(0);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    lastRead.current = Date.now();
    void read();
  }, [read, starts]);

  useEffect(
    () => () => {
      if (pending.current !== null) clearTimeout(pending.current);
    },
    [],
  );

  useEffect(() => {
    if (state === null || pending.current !== null) return;
    const wait = Math.max(0, lastRead.current + REFRESH_MS - Date.now());
    pending.current = setTimeout(() => {
      pending.current = null;
      lastRead.current = Date.now();
      void read();
    }, wait);
  }, [state, read]);

  return { running };
}
