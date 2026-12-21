import { useEffect, useState } from "react";

import type { ReleaseStatus } from "../main/release";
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
  setup: "Setting up (first launch of this version)",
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
          <UpdateNotice />
        </dl>
      )}
    </footer>
  );
}

/** A newer release, when the last check found one: a link to its page, opened in the user's
 *  browser. Nothing otherwise, a failed check included (the app menu's check says why). */
function UpdateNotice() {
  const [release, setRelease] = useState<ReleaseStatus | null>(null);

  useEffect(() => {
    const unsubscribe = window.openfleet.release.onStatus(setRelease);
    window.openfleet.release.status().then((current) => setRelease((seen) => seen ?? current));
    return unsubscribe;
  }, []);

  if (release?.state !== "newer") return null;
  return (
    <>
      <dt>Update</dt>
      <dd>
        <a
          href={release.url}
          className="update"
          data-testid="release-notice"
          onClick={(event) => {
            event.preventDefault();
            void window.openfleet.release.open(release.url);
          }}
        >
          openfleet {release.latest} is out
        </a>
      </dd>
    </>
  );
}

export function App() {
  return <Shell repo={REPO} statusBar={<ServiceBar />} />;
}
