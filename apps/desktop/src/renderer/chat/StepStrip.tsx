// Where a chat is in its workflow: the run's steps in order, the current one marked (core/
// run_view.py in services/agentd). The chat shows it as a strip over the conversation, and the
// Progress panel as a list with each step's state in words.

import type { RunStep, WorkflowRun } from "../workflows/runs";

const STATE_LABEL: Record<string, string> = {
  running: "running",
  waiting: "waiting on you",
  done: "done",
  stopped: "stopped",
  pending: "to come",
};

const KIND_LABEL: Record<string, string> = { gate: "gate", parallel: "parallel", branch: "branch" };

/** `list`: one step a line, its state in words; otherwise a strip, its states told only to
 *  screen readers. */
export function StepStrip({ run, list = false }: { run: WorkflowRun; list?: boolean }) {
  const place = run.steps.findIndex((step) => step.current);
  const status = run.status === "running" ? null : run.status;
  return (
    <div className={list ? "step-list" : "step-strip"}>
      <ol aria-label={`Steps of ${run.workflow}`}>
        {run.steps.map((step) => (
          <Item key={step.id} step={step} list={list} />
        ))}
      </ol>
      {!list && (
        <span className="place">
          {place >= 0 ? `${place + 1} of ${run.steps.length}` : `${run.steps.length} steps`}
          {status && `, ${status}`}
        </span>
      )}
    </div>
  );
}

function Item({ step, list }: { step: RunStep; list: boolean }) {
  const state = STATE_LABEL[step.state] ?? step.state;
  const kind = KIND_LABEL[step.kind];
  return (
    <li data-state={step.state} aria-current={step.current ? "step" : undefined}>
      <span className="name">{step.id}</span>
      {kind && <span className="kind">{kind}</span>}
      <span className={list ? "state" : "state hidden"}>{list ? state : `: ${state}`}</span>
    </li>
  );
}
