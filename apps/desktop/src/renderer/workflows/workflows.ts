// Workflow files as agentd's `/api/workflows` routes give them
// (services/agentd/src/agentd/core/workflow_editor.py).

import type { FieldError } from "./SchemaForm";

export type Origin = "repo" | "user" | "built-in";
export type Target = "repo" | "user";

export interface WorkflowRow {
  name: string;
  description: string;
  origin: Origin;
  /** The file it was read from. */
  file: string;
  /** The file as written, with its comments. */
  text: string;
  data: Record<string, unknown>;
}

export interface WorkflowList {
  workflows: WorkflowRow[];
  problems: { file: string; reason: string }[];
  /** Where a save may go: `user`, and `repo` with a project. */
  targets: Target[];
}

export interface Checked {
  text: string;
  /** null for text that is no YAML mapping. */
  data: Record<string, unknown> | null;
  error: FieldError | null;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function asWorkflowList(raw: unknown): WorkflowList | null {
  if (!isObject(raw) || !Array.isArray(raw.workflows)) return null;
  return {
    workflows: raw.workflows as WorkflowRow[],
    problems: Array.isArray(raw.problems) ? (raw.problems as WorkflowList["problems"]) : [],
    targets: Array.isArray(raw.targets) ? (raw.targets as Target[]) : ["user"],
  };
}

export function asChecked(raw: unknown): Checked {
  const body = isObject(raw) ? raw : {};
  return {
    text: typeof body.text === "string" ? body.text : "",
    data: isObject(body.data) ? body.data : null,
    error: isObject(body.error) ? (body.error as unknown as FieldError) : null,
  };
}

/** A new workflow's fields: what the schema requires, a lead with its defaults. */
export function blank(): Record<string, unknown> {
  return { name: "", description: "", roles: { lead: {} } };
}

export const ORIGIN_LABEL: Record<Origin, string> = {
  repo: "this repo",
  user: "your user folder",
  "built-in": "built in",
};
