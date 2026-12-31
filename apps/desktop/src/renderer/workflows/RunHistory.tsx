// A workflow's runs in a project, in its editor's inspector: each run with its chat, status, time and
// cost, and the steps it ran with their agent, time, cost and result (core/run_view.py in
// services/agentd). Read again with each live state, so a running one keeps up.

import { useEffect, useRef, useState } from "react";

import { Badge, type Tone } from "../design/Badge";
import { money } from "../ledger/ledger";
import type { LiveState, ProviderView } from "../tasks/state";
import { titled } from "./library";
import { agentOf, asRuns, outcomeOf, took, type RunRow, type WorkflowRun } from "./runs";

const TONES: Record<string, Tone> = {
  running: "working",
  waiting: "waiting",
  done: "passed",
  stopped: "failed",
};

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

/** When, here: the date and time of the service's UTC timestamp. */
function when(ts: string): string {
  const at = new Date(ts);
  return Number.isNaN(at.getTime())
    ? ""
    : at.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

export function RunHistory({
  project,
  workflow,
  state,
}: {
  project: string;
  workflow: string;
  state: LiveState | null;
}) {
  const [runs, setRuns] = useState<WorkflowRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const path = `/api/projects/${encodeURIComponent(project)}/workflows/${encodeURIComponent(workflow)}/runs`;

  useEffect(() => setRuns(null), [path]);
  useEffect(() => {
    // Only the last read counts: an earlier one may answer after it.
    const ticket = ++latest.current;
    window.openfleet.agentd
      .call("GET", path)
      .then((raw) => {
        if (ticket !== latest.current) return;
        const found = asRuns(raw);
        if (found === null) throw new Error("The service sent no runs");
        setRuns(found);
        setError(null);
      })
      .catch((failure) => {
        if (ticket === latest.current) setError(message(failure));
      });
  }, [path, state]);

  return (
    <section className="runs" aria-label="Runs">
      <h4>Runs</h4>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {runs === null ? (
        error === null && <p className="ui-unseen">Reading the runs…</p>
      ) : runs.length === 0 ? (
        <p>No chat has run it yet.</p>
      ) : (
        <ul>
          {runs.map((run, n) => (
            <Run key={run.id} run={run} open={n === 0} providers={state?.providers ?? []} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Run({
  run,
  open,
  providers,
}: {
  run: WorkflowRun;
  open: boolean;
  providers: readonly ProviderView[];
}) {
  return (
    <li className="run" aria-label={run.chat.title}>
      <details open={open}>
        <summary>
          <span className="title" title={run.chat.title}>
            {run.chat.title}
          </span>
          <Badge tone={TONES[run.status]}>{run.status}</Badge>
          {run.trial && <Badge tone="accent">trial</Badge>}
          <span className="meta">
            {when(run.created_at)} · {took(run.created_at, run.ended_at)} · {money(run.cost_usd)}
          </span>
        </summary>
        <ol aria-label="Steps it ran">
          {run.rows.map((row) => (
            <Row key={row.id} row={row} providers={providers} />
          ))}
        </ol>
      </details>
    </li>
  );
}

function Row({ row, providers }: { row: RunRow; providers: readonly ProviderView[] }) {
  const agent = agentOf(row.agent, providers);
  return (
    <li data-status={row.status} data-inner={row.block !== null || undefined}>
      <strong>{titled(row.step)}</strong>
      <span className="meta">
        {took(row.started_at, row.ended_at)} · {money(row.cost_usd)}
      </span>
      <span className="outcome">{outcomeOf(row)}</span>
      {agent !== "" && <span className="meta">{agent}</span>}
    </li>
  );
}
