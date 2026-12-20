// Linear's API shapes to the host-neutral ones. The raw types list only the fields the queries ask for.

import type { Issue, IssueState, User } from "../types.js";

/** A workflow state's type; the names of states are each team's own. */
export type RawStateType = "triage" | "backlog" | "unstarted" | "started" | "completed" | "canceled";

export const CLOSED_STATES: RawStateType[] = ["completed", "canceled"];

export interface RawUser {
  displayName: string;
  url?: string;
  /** Linear marks integrations' accounts as apps. */
  app: boolean;
}

export interface RawIssue {
  identifier: string;
  title: string;
  description: string | null;
  url: string;
  createdAt: string;
  updatedAt: string;
  state: { type: RawStateType };
  creator: RawUser | null;
  assignee: RawUser | null;
  labels: { nodes: { name: string; color?: string }[] };
  projectMilestone: { name: string } | null;
}

export interface RawRelation {
  type: "blocks" | "duplicate" | "related" | "similar";
  issue: { identifier: string; state: { type: RawStateType } };
}

/** A Linear issue: Linear names it by its identifier (`ENG-123`), not a number in a repo. */
export interface LinearIssue extends Omit<Issue, "number"> {
  identifier: string;
}

/** The creator of an issue made by an integration, or by an account since removed. */
const UNKNOWN: User = { login: "unknown", isBot: false };

export function state(type: RawStateType): IssueState {
  return CLOSED_STATES.includes(type) ? "closed" : "open";
}

export function user(raw: RawUser | null): User {
  if (!raw) {
    return UNKNOWN;
  }
  return { login: raw.displayName, isBot: raw.app, ...(raw.url && { url: raw.url }) };
}

export function issue(raw: RawIssue): LinearIssue {
  return {
    identifier: raw.identifier,
    title: raw.title,
    body: raw.description ?? "",
    state: state(raw.state.type),
    author: user(raw.creator),
    labels: raw.labels.nodes.map((l) => ({ name: l.name, ...(l.color && { color: l.color }) })),
    // Linear has one assignee at most.
    assignees: raw.assignee ? [user(raw.assignee)] : [],
    milestone: raw.projectMilestone?.name ?? null,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    url: raw.url,
  };
}
