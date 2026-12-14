import { useEffect, useState } from "react";

import type { ServiceState, ServiceStatus } from "../main/service";
import type { OpenfleetApi } from "../preload";

declare global {
  interface Window {
    openfleet: OpenfleetApi;
  }
}

const LABELS: Record<ServiceState, string> = {
  checking: "Checking",
  starting: "Starting",
  running: "Running",
  restarting: "Restarting",
  error: "Error",
};

export function App() {
  const [status, setStatus] = useState<ServiceStatus | null>(null);

  useEffect(() => {
    const unsubscribe = window.openfleet.service.onStatus(setStatus);
    window.openfleet.service.status().then((current) => setStatus((seen) => seen ?? current));
    return unsubscribe;
  }, []);

  return (
    <main>
      <h1>openfleet</h1>
      <section className="service" aria-label="Service">
        <h2>Service</h2>
        {status === null ? (
          <p>Connecting…</p>
        ) : (
          <dl>
            <dt>State</dt>
            <dd data-testid="service-state" data-state={status.state} className={status.state}>
              {LABELS[status.state]}
            </dd>
            <dt>Address</dt>
            <dd>http://127.0.0.1:{status.port}</dd>
            {status.version !== null && (
              <>
                <dt>Version</dt>
                <dd data-testid="service-version">{status.version}</dd>
              </>
            )}
            {status.state === "running" && (
              <>
                <dt>Started</dt>
                <dd>{status.owned ? "by this app" : "already running"}</dd>
              </>
            )}
            {status.error !== null && (
              <>
                <dt>Problem</dt>
                <dd data-testid="service-error">{status.error}</dd>
              </>
            )}
          </dl>
        )}
      </section>
    </main>
  );
}
