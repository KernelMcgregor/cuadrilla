// Memory as agentd's `/api/memory` gives it (`_row` in services/agentd/src/agentd/core/memories.py):
// the user memory, and a project's project, learned (from the owner's corrections) and private
// memory, with the flags that need a look. The Memory view sorts it into kinds, and shows the
// memory cards that wait for the owner's OK beside it (ADR 0017).

import type { DecisionView, LiveState } from "../tasks/state";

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
  /** Kept from the owner's corrections; older agentd: none. */
  learned?: boolean;
  /** `stale` (not validated for 90 days) and `conflict` (a clashing title, another body). */
  flags: string[];
}

/** The listing's route for a project's memory, the user memory with it. */
export function memoryPath(project: string): string {
  // agentd's routes take neither as they are (`allowed` in src/main/agentd.ts).
  const query = new URLSearchParams({ project }).toString();
  return `/api/memory?${query.replaceAll("*", "%2A").replaceAll("..", "%2E%2E")}`;
}

/** The entries of a listing's body, or null for anything else. */
export function asEntries(raw: unknown): MemoryEntry[] | null {
  if (typeof raw !== "object" || raw === null) return null;
  const entries = (raw as { entries?: unknown }).entries;
  return Array.isArray(entries) ? (entries as MemoryEntry[]) : null;
}

/** The sidebar's kinds, in its order: everything, what was learned from the owner, and the
 *  entry types. */
export const KINDS = [
  ["all", "Everything"],
  ["learned", "Learned from you"],
  ["decision", "Decisions"],
  ["preference", "Preferences"],
  ["feedback", "Feedback"],
  ["fact", "Facts"],
] as const;

export type Kind = (typeof KINDS)[number][0];

/** The one kind an entry is shown under: learned before its type. */
export function kindOf(entry: MemoryEntry): Exclude<Kind, "all"> | null {
  if (entry.scope === "learned" || entry.learned) return "learned";
  return TYPES.find((type) => type === entry.type) ?? null;
}

export const kindTitle = (kind: Kind) => KINDS.find(([id]) => id === kind)?.[1] ?? kind;

/** The entries of a kind that hold the search's words, in title, body or source. */
export function entriesOf(entries: readonly MemoryEntry[], kind: Kind, q: string): MemoryEntry[] {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter((entry) => {
    if (kind !== "all" && kindOf(entry) !== kind) return false;
    const text = `${entry.title}\n${entry.body}\n${entry.source}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** How many entries each kind holds. */
export function countKinds(entries: readonly MemoryEntry[]): Record<Kind, number> {
  const counts = Object.fromEntries(KINDS.map(([id]) => [id, 0])) as Record<Kind, number>;
  for (const entry of entries) {
    counts.all += 1;
    const kind = kindOf(entry);
    if (kind !== null) counts[kind] += 1;
  }
  return counts;
}

/** Whom an entry is given to. */
export function appliesTo(entry: MemoryEntry): string {
  if (entry.scope === "user") return "All your projects";
  if (entry.scope === "private") return "This project, only you (not committed)";
  return "This project";
}

const FOLDERS: Record<MemoryScope, string> = {
  user: "~/.agents/memory",
  project: ".agents/memory",
  learned: ".knowledge/learned",
  private: ".agents/memory.local",
};

/** The file it is kept in, from the project's folder or the home folder. */
export const whereKept = (entry: MemoryEntry) => `${FOLDERS[entry.scope]}/${entry.file}`;

/** The words it was saved for: each correction of a learned entry on its own line. */
export const reasons = (entry: MemoryEntry) =>
  entry.source.split("\n").map((line) => line.trim()).filter(Boolean);

/** The memory cards of a project that wait for the owner's OK, oldest first. */
export function waitingCards(state: LiveState | null, project: string): DecisionView[] {
  return (state?.decisions ?? [])
    .filter(
      (decision) =>
        decision.kind === "memory" &&
        decision.project === project &&
        (decision.state === undefined || decision.state === "open"),
    )
    .sort((a, b) => a.id - b.id);
}
