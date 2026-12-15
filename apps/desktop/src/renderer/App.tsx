import { useEffect, useState } from "react";

import type { ServiceState, ServiceStatus } from "../main/service";
import type { OpenfleetApi } from "../preload";
import { Shell } from "./layout/Shell";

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

// The layout is saved per repo. Until the app can pick a repo, every layout uses this key.
const REPO = "default";

function ServiceBar() {
  const [status, setStatus] = useState<ServiceStatus | null>(null);

  useEffect(() => {
    const unsubscribe = window.openfleet.service.onStatus(setStatus);
    window.openfleet.service.status().then((current) => setStatus((seen) => seen ?? current));
    return unsubscribe;
  }, []);

  return (
    <footer className="statusbar" aria-label="Service">
      {status === null ? (
        <span>Connecting…</span>
      ) : (
        <dl>
          <dt>Service</dt>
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
    </footer>
  );
}

export function App() {
  return <Shell repo={REPO} statusBar={<ServiceBar />} />;
}
