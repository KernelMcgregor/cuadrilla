// What the Workflows library shows of each workflow: its steps in a line, where it comes from,
// and the name a duplicate gets. The fields are the workflow file's (docs/workflows.md).

import type { Origin, WorkflowRow } from "./workflows";

export type Source = "all" | Origin;

/** The library's filters, in order: where a workflow comes from, as the owner says it. */
export const SOURCES: readonly (readonly [Source, string])[] = [
  ["all", "All"],
  ["built-in", "Built in"],
  ["repo", "This repo"],
  ["user", "Mine"],
];

export const SOURCE_LABEL: Record<Origin, string> = {
  "built-in": "Built in",
  repo: "This repo",
  user: "Mine",
};

export function countSources(rows: readonly WorkflowRow[]): Record<Source, number> {
  const counts: Record<Source, number> = { all: rows.length, "built-in": 0, repo: 0, user: 0 };
  for (const row of rows) if (row.origin in counts) counts[row.origin] += 1;
  return counts;
}

export interface StepLabel {
  label: string;
  kind: "agent" | "gate" | "parallel" | "branch" | "end";
  /** A loop goes back from here. */
  loops: boolean;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `approve-spec` as `Approve spec`. */
export const titled = (id: string) => {
  const words = id.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const END_LABEL: Record<string, string> = {
  merge: "Merge",
  pull_request: "Pull request",
  report: "Report",
};

/** The workflow's steps as the card shows them. A file without `steps` is one team, so its
 *  steps are what its gates, review and finish say: a plan you approve, the build, a review, a
 *  pull request. */
export function stepLabels(data: Record<string, unknown>): StepLabel[] {
  const steps = data.steps;
  if (!Array.isArray(steps)) return teamLabels(data);
  const labels: StepLabel[] = [];
  for (const step of steps) {
    if (!isObject(step)) continue;
    const id = typeof step.id === "string" ? step.id : "";
    const loops = isObject(step.loop);
    if (isObject(step.gate)) labels.push({ label: "You approve", kind: "gate", loops });
    else if (isObject(step.parallel)) {
      const inner = Array.isArray(step.parallel.steps) ? step.parallel.steps.length : 0;
      labels.push({ label: `${inner} × ${titled(id)}`, kind: "parallel", loops });
    } else if (isObject(step.branch)) labels.push({ label: titled(id), kind: "branch", loops });
    else labels.push({ label: titled(id), kind: "agent", loops });
  }
  const end = isObject(data.end) ? data.end : {};
  const action = typeof end.action === "string" ? END_LABEL[end.action] : undefined;
  if (action !== undefined) {
    const label = end.otherwise === "ask" && end.when !== undefined ? `${action} or ask` : action;
    labels.push({ label, kind: "end", loops: false });
  }
  return labels;
}

function teamLabels(data: Record<string, unknown>): StepLabel[] {
  const gates = isObject(data.gates) ? data.gates : {};
  const review = isObject(data.review) ? data.review : {};
  const finish = isObject(data.finish) ? data.finish : {};
  const step = (label: string, kind: StepLabel["kind"] = "agent"): StepLabel => ({
    label,
    kind,
    loops: false,
  });
  return [
    ...(gates.plan === true ? [step("Plan"), step("You approve", "gate")] : []),
    step("Build"),
    ...(typeof review.reviewer === "string" ? [step("Review")] : []),
    ...(finish.pr === true ? [step("Pull request", "end")] : []),
  ];
}

/** A name for a copy of `name` that none of `taken` has: `fast-copy`, then `fast-copy-2`. */
export function copyName(name: string, taken: Iterable<string>): string {
  const names = new Set(taken);
  const base = `${name}-copy`;
  if (!names.has(base)) return base;
  let n = 2;
  while (names.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

/** "Used in 3 chats"; "Not used yet" for none. */
export function usedIn(count: number): string {
  if (count === 0) return "Not used yet";
  return count === 1 ? "Used in 1 chat" : `Used in ${count} chats`;
}
