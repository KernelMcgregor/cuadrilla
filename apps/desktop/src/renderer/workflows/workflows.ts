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

/** A chat of the project whose workflow run has not ended. */
export interface RunningChat {
  chat: string;
  title: string;
  workflow: string;
  /** The step it is on, `end` at the end; null before its first. */
  step: string | null;
  /** `2 of 3`, of the steps that do work. */
  place: string | null;
  /** The step waits on you. */
  waiting: boolean;
}

export interface WorkflowList {
  workflows: WorkflowRow[];
  problems: { file: string; reason: string }[];
  /** Where a save may go: `user`, and `repo` with a project. */
  targets: Target[];
  /** The project's chats by workflow name; older agentd and no project: none. */
  uses: Record<string, number>;
  running: RunningChat[];
  /** The repo's default workflow (`.agents/config.yaml`); null: the built-in `default`. */
  default: string | null;
}

export interface Checked {
  text: string;
  /** null for text that is no YAML mapping. */
  data: Record<string, unknown> | null;
  error: FieldError | null;
  /** Why a chat cannot start on it (agentd's steps.unsupported); null: one can, or no steps. */
  refused: string | null;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function asWorkflowList(raw: unknown): WorkflowList | null {
  if (!isObject(raw) || !Array.isArray(raw.workflows)) return null;
  return {
    workflows: raw.workflows as WorkflowRow[],
    problems: Array.isArray(raw.problems) ? (raw.problems as WorkflowList["problems"]) : [],
    targets: Array.isArray(raw.targets) ? (raw.targets as Target[]) : ["user"],
    uses: isObject(raw.uses) ? (raw.uses as Record<string, number>) : {},
    running: Array.isArray(raw.running) ? (raw.running as RunningChat[]) : [],
    default: typeof raw.default === "string" ? raw.default : null,
  };
}

export function asChecked(raw: unknown): Checked {
  const body = isObject(raw) ? raw : {};
  return {
    text: typeof body.text === "string" ? body.text : "",
    data: isObject(body.data) ? body.data : null,
    error: isObject(body.error) ? (body.error as unknown as FieldError) : null,
    refused: typeof body.refused === "string" ? body.refused : null,
  };
}

/** What an import or a copy says did not carry over, or needs a look. */
export function asNotes(raw: unknown): string[] {
  const notes = isObject(raw) ? raw.notes : undefined;
  return Array.isArray(notes) ? notes.filter((note) => typeof note === "string") : [];
}

/** A new workflow's fields: what the schema requires, a lead with its defaults. */
export function blank(): Record<string, unknown> {
  return { name: "", description: "", roles: { lead: {} } };
}
