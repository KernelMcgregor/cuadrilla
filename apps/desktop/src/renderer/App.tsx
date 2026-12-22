import { useEffect, useState } from "react";

import type { Folder } from "../main/folders";
import type { SyncStatus } from "../main/pullSync";
import type { ReleaseStatus } from "../main/release";
import type { ServiceState, ServiceStatus } from "../main/service";
import type { OpenfleetApi } from "../preload";
import { Shell } from "./layout/Shell";
import { Welcome } from "./welcome/Welcome";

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
          <SyncNotice />
          <UpdateNotice />
        </dl>
      )}
    </footer>
  );
}

/** Pull requests are looked at less often, or not until a time, because the host's rate limit is
 *  near or reached. Nothing while they are on time. */
function SyncNotice() {
  const [sync, setSync] = useState<SyncStatus | null>(null);

  useEffect(() => {
    const unsubscribe = window.openfleet.git.onSyncStatus(setSync);
    window.openfleet.git.syncStatus().then((current) => setSync((seen) => seen ?? current));
    return unsubscribe;
  }, []);

  if (!sync?.delayed) return null;
  const time =
    sync.until === null
      ? ""
      : ` until ${new Date(sync.until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  return (
    <>
      <dt>Pull request sync</dt>
      <dd data-testid="sync-delayed">delayed{time} by the host's rate limit</dd>
    </>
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
          cuadrilla {release.latest} is out
        </a>
      </dd>
    </>
  );
}

/** The window's folder: undefined until the main process has said, null while it has none. */
function useFolder(): Folder | null | undefined {
  const [folder, setFolder] = useState<Folder | null | undefined>(undefined);
  useEffect(() => {
    const unsubscribe = window.openfleet.folder.onChanged(setFolder);
    window.openfleet.folder.current().then((current) => setFolder((seen) => seen ?? current));
    return unsubscribe;
  }, []);
  return folder;
}

export function App() {
  const folder = useFolder();
  const name = folder?.name;
  useEffect(() => {
    document.title = name === undefined ? "cuadrilla" : `${name} · cuadrilla`;
  }, [name]);
  if (folder === undefined) return null;
  if (folder === null) return <Welcome statusBar={<ServiceBar />} />;
  return <Shell key={folder.path} folder={folder} statusBar={<ServiceBar />} />;
}
