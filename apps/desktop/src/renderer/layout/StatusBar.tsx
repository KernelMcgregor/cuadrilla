// The service's health and what goes with it: along the bottom of a folder's window, and under the
// recent folders of the welcome screen.

import { useEffect, useState } from "react";

import type { SyncStatus } from "../../main/pullSync";
import type { ReleaseStatus } from "../../main/release";
import type { ServiceState, ServiceStatus } from "../../main/service";
import { offered } from "../chats/models";
import { Dot, type Tone } from "../design/Badge";
import type { LiveState } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";

const SERVICE: Record<ServiceState, { label: string; tone: Exclude<Tone, "merged"> }> = {
  checking: { label: "Checking the service", tone: "waiting" },
  setup: { label: "Setting up (first launch of this version)", tone: "waiting" },
  starting: { label: "Service starting", tone: "waiting" },
  running: { label: "Service running", tone: "working" },
  restarting: { label: "Service restarting", tone: "waiting" },
  error: { label: "Service error", tone: "failed" },
};

function useService(): ServiceStatus | null {
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  useEffect(() => {
    const unsubscribe = window.openfleet.service.onStatus(setStatus);
    window.openfleet.service.status().then((current) => setStatus((seen) => seen ?? current));
    return unsubscribe;
  }, []);
  return status;
}

/** Along the bottom of a folder's window: the service, the folder's agents at work, the programs
 *  that can run a chat, notices, and the version. Spend is in the Usage view (ADR 0015). */
export function StatusBar() {
  const status = useService();
  const { state } = useLiveState();
  const running = status?.state === "running";
  const programs = running ? names(state) : [];

  return (
    <footer className="statusbar" aria-label="Status">
      <Service status={status} />
      {running && <AgentsWorking state={state} />}
      {programs.length > 0 && <span data-testid="programs">{programs.join(", ")} ready</span>}
      <SyncNotice />
      <UpdateNotice />
      {status !== null && status.version !== null && (
        <span className="version">
          cuadrilla <span data-testid="service-version">{status.version}</span>
        </span>
      )}
    </footer>
  );
}

/** The welcome screen's: the service, the programs found, and a newer release. */
export function WelcomeStatus() {
  const status = useService();
  const { state } = useLiveState();
  const programs = status?.state === "running" ? names(state) : [];
  return (
    <>
      <Service status={status} />
      {programs.length > 0 && <span data-testid="programs">{sentence(programs)} found</span>}
      <UpdateNotice />
    </>
  );
}

const names = (state: LiveState | null) =>
  offered(state).map((program) => program.label ?? program.name);

/** `A`, `A and B`, `A, B and C`. */
const sentence = (words: readonly string[]) =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

function Service({ status }: { status: ServiceStatus | null }) {
  if (status === null) return <span>Connecting…</span>;
  return (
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
    </>
  );
}

function AgentsWorking({ state }: { state: LiveState | null }) {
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
