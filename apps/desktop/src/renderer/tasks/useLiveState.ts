// The live state from the main process (src/main/agentd.ts): the last one at once, then each
// change; and whether the service runs, since a state kept from before a stop may be stale.
// `starts` goes up each time the service comes up: a panel that reads from agentd reads again
// with it, since a read made before then has failed or may be out of date.

import { useEffect, useState } from "react";

import { asLiveState, type LiveState } from "./state";

export function useLiveState(): {
  state: LiveState | null;
  running: boolean;
  starts: number;
} {
  const [state, setState] = useState<LiveState | null>(null);
  const [running, setRunning] = useState(true);
  const [starts, setStarts] = useState(0);

  useEffect(() => {
    let pushed = false;
    const stopState = window.openfleet.agentd.onState((raw) => {
      const next = asLiveState(raw);
      if (next === null) return;
      pushed = true;
      setState(next);
    });
    // A failed first read leaves the panel waiting; the next pushed state or status fills it.
    window.openfleet.agentd
      .current()
      .then((raw) => {
        const first = asLiveState(raw);
        if (first !== null && !pushed) setState(first);
      })
      .catch(() => {});
    // Null until the status is known. A pushed Running then counts as a start: at worst, the
    // panel reads once more than it had to.
    let up: boolean | null = null;
    const stopStatus = window.openfleet.service.onStatus((status) => {
      const now = status.state === "running";
      if (now && up !== true) setStarts((count) => count + 1);
      up = now;
      setRunning(now);
    });
    window.openfleet.service
      .status()
      .then((status) => {
        if (up !== null) return; // a pushed status is newer
        up = status.state === "running";
        setRunning(up);
      })
      .catch(() => {});
    return () => {
      stopState();
      stopStatus();
    };
  }, []);

  return { state, running, starts };
}
