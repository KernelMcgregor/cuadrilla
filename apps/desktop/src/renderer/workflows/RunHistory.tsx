// A workflow's runs in a project, under its editor: each run with its chat, status, time and cost,
// and a row per step it ran with the agent, time, cost and result (core/run_view.py in
// services/agentd). Read again with each live state, so a running one keeps up.

import { useEffect, useRef, useState } from "react";

import { Badge, type Tone } from "../design/Badge";
import { money } from "../ledger/ledger";
import type { LiveState } from "../tasks/state";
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
        if (found === null) throw new Error("agentd sent no runs");
        setRuns(found);
        setError(null);
      })
      .catch((failure) => {
        if (ticket === latest.current) setError(message(failure));
      });
  }, [path, state]);

  return (
    <section className="runs" aria-label="Runs">
      <h4>Runs in {project}</h4>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {runs === null ? (
        error === null && <p className="placeholder">Reading the runs…</p>
      ) : runs.length === 0 ? (
        <p className="placeholder">No chat in {project} has run this workflow yet.</p>
      ) : (
        <ul>
          {runs.map((run, n) => (
            <Run key={run.id} run={run} open={n === 0} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Run({ run, open }: { run: WorkflowRun; open: boolean }) {
  return (
    <li className="run" aria-label={run.chat.title}>
      <details open={open}>
        <summary>
          <span className="title">{run.chat.title}</span>
          <Badge tone={TONES[run.status]}>{run.status}</Badge>
          {run.trial && <Badge tone="accent">trial</Badge>}
          <span className="meta">
            {when(run.created_at)} · {took(run.created_at, run.ended_at)} · {money(run.cost_usd)}
          </span>
        </summary>
        <table>
          <thead>
            <tr>
              <th scope="col">Step</th>
              <th scope="col">Agent</th>
              <th scope="col">Time</th>
              <th scope="col">Cost</th>
              <th scope="col">Result</th>
            </tr>
          </thead>
          <tbody>
            {run.rows.map((row) => (
              <Row key={row.id} row={row} />
            ))}
          </tbody>
        </table>
      </details>
    </li>
  );
}

function Row({ row }: { row: RunRow }) {
  return (
    <tr data-status={row.status} data-inner={row.block !== null || undefined}>
      <th scope="row">{row.step}</th>
      <td>{agentOf(row.agent)}</td>
      <td>{took(row.started_at, row.ended_at)}</td>
      <td>{money(row.cost_usd)}</td>
      <td>{outcomeOf(row)}</td>
    </tr>
  );
}
