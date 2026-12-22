import { useEffect, useState } from "react";

import type { Folder } from "../main/folders";
import type { SyncStatus } from "../main/pullSync";
import type { ReleaseStatus } from "../main/release";
import type { ServiceState, ServiceStatus } from "../main/service";
import type { OpenfleetApi } from "../preload";
import { Dot, type Tone } from "./design/Badge";
import { Shell } from "./layout/Shell";
import { useLiveState } from "./tasks/useLiveState";
import { Welcome } from "./welcome/Welcome";

declare global {
  interface Window {
    openfleet: OpenfleetApi;
  }
}

const SERVICE: Record<ServiceState, { label: string; tone: Exclude<Tone, "merged"> }> = {
  checking: { label: "Checking the service", tone: "waiting" },
  setup: { label: "Setting up (first launch of this version)", tone: "waiting" },
  starting: { label: "Service starting", tone: "waiting" },
  running: { label: "Service running", tone: "working" },
  restarting: { label: "Service restarting", tone: "waiting" },
  error: { label: "Service error", tone: "failed" },
};

/** Along the bottom of every window: the service, the folder's agents at work, notices, and the
 *  version. Spend is in the Usage view (ADR 0015). */
function StatusBar() {
  const [status, setStatus] = useState<ServiceStatus | null>(null);

  useEffect(() => {
    const unsubscribe = window.openfleet.service.onStatus(setStatus);
    window.openfleet.service.status().then((current) => setStatus((seen) => seen ?? current));
    return unsubscribe;
  }, []);

  return (
    <footer className="statusbar" aria-label="Status">
      {status === null ? (
        <span>Connecting…</span>
      ) : (
        <>
          <span
            className="service"
            title={`http://127.0.0.1:${status.port}${
              status.state !== "running"
                ? ""
                : status.owned
                  ? ", started by this app"
                  : ", already running when the app started"
            }`}
          >
            <Dot tone={SERVICE[status.state].tone} />
            <span data-testid="service-state" data-state={status.state}>
              {SERVICE[status.state].label}
            </span>
          </span>
          {status.error !== null && (
            <span className="error" data-testid="service-error">
              {status.error}
            </span>
          )}
          {status.state === "running" && <AgentsWorking />}
          <SyncNotice />
          <UpdateNotice />
          {status.version !== null && (
            <span className="version">
              cuadrilla <span data-testid="service-version">{status.version}</span>
            </span>
          )}
        </>
      )}
    </footer>
  );
}

function AgentsWorking() {
  const { state } = useLiveState();
  const agents = state?.projects.flatMap((project) => project.agents) ?? [];
  const working = agents.filter((agent) => agent.status === "running").length;
  if (working === 0) return null;
  return (
    <span data-testid="agents-working">
      {working} {working === 1 ? "agent" : "agents"} working
    </span>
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
    <span data-testid="sync-delayed">
      Pull request sync delayed{time} by the host's rate limit
    </span>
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
  if (folder === null) return <Welcome statusBar={<StatusBar />} />;
  return <Shell key={folder.path} folder={folder} statusBar={<StatusBar />} />;
}
