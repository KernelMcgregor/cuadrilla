// The live state from the main process (src/main/agentd.ts): the last one at once, then each
// change; and whether the service runs, since a state kept from before a stop may be stale.

import { useEffect, useState } from "react";

import { asLiveState, type LiveState } from "./state";

export function useLiveState(): { state: LiveState | null; running: boolean } {
  const [state, setState] = useState<LiveState | null>(null);
  const [running, setRunning] = useState(true);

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
    const stopStatus = window.openfleet.service.onStatus((status) =>
      setRunning(status.state === "running"),
    );
    window.openfleet.service
      .status()
      .then((status) => setRunning(status.state === "running"))
      .catch(() => {});
    return () => {
      stopState();
      stopStatus();
    };
  }, []);

  return { state, running };
}
