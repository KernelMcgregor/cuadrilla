// A workflow run with steps as agentd's run view gives it (core/run_view.py): `three`, in its
// review step, with the spec and the build done.

import type { RunRow, WorkflowRun } from "../../src/renderer/workflows/runs";

export function runRow(fields: Partial<RunRow> = {}): RunRow {
  return {
    id: 1,
    step: "spec",
    position: 0,
    block: null,
    status: "done",
    outcome: null,
    result: null,
    note: null,
    why: null,
    started_at: "2026-12-20T10:00:00+00:00",
    ended_at: "2026-12-20T10:04:00+00:00",
    cost_usd: 0.5,
    agent: { role: "lead", program: "claude", model: "opus" },
    ...fields,
  };
}

export function workflowRun(fields: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id: 7,
    workflow: "three",
    status: "running",
    trial: false,
    task: "Fix the login",
    chat: { id: "lead-1a2b", title: "Fix the login" },
    created_at: "2026-12-20T10:00:00+00:00",
    ended_at: null,
    cost_usd: 0.75,
    steps: [
      { id: "spec", kind: "agent", state: "done", current: false },
      { id: "build", kind: "agent", state: "done", current: false },
      { id: "review", kind: "gate", state: "waiting", current: true },
    ],
    rows: [
      runRow(),
      runRow({
        id: 2,
        step: "build",
        position: 1,
        started_at: "2026-12-20T10:04:00+00:00",
        ended_at: "2026-12-20T10:16:00+00:00",
        cost_usd: 0.25,
        agent: { role: "lead", program: "claude", model: "haiku" },
      }),
      runRow({
        id: 3,
        step: "review",
        position: 2,
        status: "waiting",
        why: "your approval",
        started_at: "2026-12-20T10:16:00+00:00",
        ended_at: null,
        cost_usd: 0,
        agent: null,
      }),
    ],
    ...fields,
  };
}
