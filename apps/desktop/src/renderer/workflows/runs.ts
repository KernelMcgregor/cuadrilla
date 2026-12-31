// A workflow run with steps as agentd's run view gives it (services/agentd/src/agentd/core/
// run_view.py): a chat's latest run (`/api/projects/<p>/chats/<id>/steps`) and a workflow's
// runs in a project (`/api/projects/<p>/workflows/<name>/runs`).

import { modelName, programLabel } from "../chats/models";
import type { ProviderView } from "../tasks/state";
import { roleTitle } from "./roles";

/** A step of the workflow: `state` is its latest row's status, or pending. */
export interface RunStep {
  id: string;
  /** agent, gate, parallel or branch. */
  kind: string;
  /** running, waiting, done, stopped or pending. */
  state: string;
  current: boolean;
  /** An agent step's; an older agentd says none of the rest. */
  role?: string | null;
  /** null: its program's own. */
  model?: string | null;
  /** The file it hands over. */
  output?: string | null;
  /** The file a gate shows for your approval. */
  shows?: string | null;
  read_only?: boolean;
  /** It starts sub-agents. */
  splits?: boolean;
  /** The saved roles it may start. */
  sub_roles?: string[];
  /** The chat's agents started during it, oldest first. */
  agents?: string[];
}

export interface RunAgent {
  role: string;
  program: string;
  model: string | null;
}

/** One run of a step: a step that ran again has a row per round. */
export interface RunRow {
  id: number;
  step: string;
  position: number;
  /** The row of the parallel block it ran in; null for a step of the workflow. */
  block: number | null;
  status: string;
  /** What its loop, gate or block came to: passed, failed, again, approved, sent_back. */
  outcome: string | null;
  /** The result it gave with step_result. */
  result: string | null;
  note: string | null;
  /** What it waits on. */
  why: string | null;
  started_at: string;
  ended_at: string | null;
  cost_usd: number;
  /** null for a gate, a parallel block or the end. */
  agent: RunAgent | null;
}

export interface WorkflowRun {
  id: number;
  workflow: string;
  /** running, done or stopped. */
  status: string;
  /** A try of the workflow on an issue, whose end delivered nothing; older agentd: false. */
  trial: boolean;
  task: string;
  chat: { id: string; title: string };
  created_at: string;
  ended_at: string | null;
  cost_usd: number;
  steps: RunStep[];
  /** What the workflow's end does: pull_request, merge or none; older agentd: absent. */
  end?: string | null;
  /** `ask`: it waits on you when a rule fails. */
  otherwise?: string | null;
  /** The most rounds a loop of it runs. */
  rounds?: number | null;
  rows: RunRow[];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isObject) : [];

function asRun(raw: unknown): WorkflowRun | null {
  if (!isObject(raw) || typeof raw.id !== "number" || !isObject(raw.chat)) return null;
  return {
    ...(raw as unknown as WorkflowRun),
    trial: raw.trial === true,
    cost_usd: typeof raw.cost_usd === "number" ? raw.cost_usd : 0,
    steps: list(raw.steps).filter((step) => typeof step.id === "string") as unknown as RunStep[],
    rows: list(raw.rows).filter((row) => typeof row.id === "number") as unknown as RunRow[],
  };
}

/** The workflow every chat runs unless you pick one: its chats show its steps in the Progress
 *  panel, and those on any other show the run itself over the conversation (screens 1 and 11). */
const DEFAULT = "default";

/** Whether the chat shows its workflow's run: a workflow of its own, in one repository. */
export const showsRun = (chat: { workflow: string | null; repos?: readonly unknown[] }) =>
  chat.workflow !== null && chat.workflow !== DEFAULT && (chat.repos ?? []).length === 0;

/** The chat's run from `{run}`: null when it has none, or the reply is no run view. */
export function asChatRun(raw: unknown): WorkflowRun | null {
  return isObject(raw) ? asRun(raw.run) : null;
}

/** A workflow's runs from `{runs}`; null when the reply has none. */
export function asRuns(raw: unknown): WorkflowRun[] | null {
  if (!isObject(raw) || !Array.isArray(raw.runs)) return null;
  return raw.runs.map(asRun).filter((run): run is WorkflowRun => run !== null);
}

/** How long from `start` to `end` (or `now`), in a few characters: 45 s, 12 min, 2 h 5 min. */
export function took(start: string, end: string | null, now: number = Date.now()): string {
  const from = Date.parse(start);
  const to = end === null ? now : Date.parse(end);
  if (Number.isNaN(from) || Number.isNaN(to)) return "";
  const seconds = Math.max(0, Math.round((to - from) / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ""}`;
}

/** What a row came to, in words: its status, then its result or outcome and why. */
export function outcomeOf(row: RunRow): string {
  const said = (row.result ?? row.outcome)?.replaceAll("_", " ") ?? null;
  const why = row.status === "waiting" ? row.why : row.note;
  return [row.status, said].filter(Boolean).join(": ") + (why ? ` (${why})` : "");
}

/** Who ran a row: its role and its model, or its program when that picks the model. */
export function agentOf(agent: RunAgent | null, providers: readonly ProviderView[]): string {
  if (agent === null) return "";
  const provider = providers.find((each) => each.name === agent.program);
  const on = agent.model ? modelName(provider, agent.model) : programLabel(provider, agent.program);
  return `${roleTitle(agent.role)} · ${on}`;
}
