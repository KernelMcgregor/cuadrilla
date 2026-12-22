// Memory as agentd's `/api/memory` gives it (`_row` in services/agentd/src/agentd/core/memories.py):
// the user memory, and a project's project, learned (from the owner's corrections) and private memory, with the flags that need a look.

export type MemoryScope = "user" | "project" | "learned" | "private";

export const TYPES = ["preference", "feedback", "decision", "fact"] as const;

export interface MemoryEntry {
  scope: MemoryScope;
  id: string;
  file: string;
  title: string;
  type: string;
  body: string;
  /** The exact words it came from. */
  source: string;
  origin: string;
  created: string;
  last_validated: string;
  /** The last day it holds, or null. */
  expires: string | null;
  /** A glob of the files it is about, or null. */
  paths: string | null;
  status: string;
  superseded_by: string | null;
  /** Neither superseded nor expired today. */
  active: boolean;
  /** `stale` (not validated for 90 days) and `conflict` (a clashing title, another body). */
  flags: string[];
}

export interface MemoryFilters {
  /** A registered project's name, or "" for the user memory only. */
  project: string;
  scope: "" | MemoryScope;
  type: string;
  q: string;
  /** Superseded and expired entries too. */
  all: boolean;
}

/** The listing's route for these filters; empty filters are left out. */
export function memoryPath(filters: MemoryFilters): string {
  const query = new URLSearchParams();
  if (filters.project) query.set("project", filters.project);
  if (filters.scope) query.set("scope", filters.scope);
  if (filters.type) query.set("type", filters.type);
  if (filters.q.trim()) query.set("q", filters.q.trim());
  if (filters.all) query.set("all", "1");
  // agentd's routes take neither as they are (`allowed` in src/main/agentd.ts).
  const text = query.toString().replaceAll("*", "%2A").replaceAll("..", "%2E%2E");
  return text ? `/api/memory?${text}` : "/api/memory";
}

/** The entries of a listing's body, or null for anything else. */
export function asEntries(raw: unknown): MemoryEntry[] | null {
  if (typeof raw !== "object" || raw === null) return null;
  const entries = (raw as { entries?: unknown }).entries;
  return Array.isArray(entries) ? (entries as MemoryEntry[]) : null;
}
