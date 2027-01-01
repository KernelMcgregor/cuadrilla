// Memory as agentd's `/api/memory` gives it (`_row` in services/agentd/src/agentd/core/memories.py):
// the user memory, and a project's project, learned (from the owner's corrections) and private
// memory, with the flags that need a look. The Memory view sorts it into kinds, and shows the
// memory cards that wait for the owner's OK beside it (ADR 0017).

import { GLOSSARY, wordOf } from "../design/glossary";
import { memoryEntry, type DecisionView, type LiveState } from "../tasks/state";

export type MemoryScope = "user" | "project" | "learned" | "private";

/** The types a note or an edit may take, by the name each shows under (ADR 0025). */
export const TYPES = [
  ["convention", "Convention"],
  ["decision", "Decision"],
  ["gotcha", "Gotcha"],
  ["map", "Code map"],
] as const;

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
  /** The owner's corrections it was kept from, oldest first, with the title of the chat each was said
   *  in (null once deleted). Not in the file, so empty on another computer; older agentd: none. */
  evidence?: { words: string; ts: string; chat: string | null }[];
  /** How many times it was corrected; null for one not learned. */
  corrected?: number | null;
  /** The titles of the chats it came from. */
  chats?: string[];
  /** How many of the project's agents had it in a turn. */
  given?: number;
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

/** The sidebar's kinds, in the design's order. Facts are an older type, of no kind the design has:
 *  their row shows only while there are some. */
export const KINDS = [
  ["all", "Everything"],
  ["learned", "Learned from you"],
  ["decision", "Decisions"],
  ["convention", "Conventions"],
  ["gotcha", "Gotchas"],
  ["map", "Code map"],
  ["fact", "Facts"],
] as const;

export type Kind = (typeof KINDS)[number][0];

const KIND_OF_TYPE: Record<string, Exclude<Kind, "all"> | undefined> = {
  decision: "decision",
  convention: "convention",
  // Both say how things are done.
  preference: "convention",
  feedback: "convention",
  gotcha: "gotcha",
  map: "map",
  fact: "fact",
};

/** The one kind an entry is shown under: learned before its type. */
export function kindOf(entry: MemoryEntry): Exclude<Kind, "all"> | null {
  if (entry.scope === "learned" || entry.learned) return "learned";
  return KIND_OF_TYPE[entry.type] ?? null;
}

export const kindTitle = (kind: Kind) => KINDS.find(([id]) => id === kind)?.[1] ?? kind;

/** The kind of one entry, on its badge: "Decision". */
export const kindName = (kind: Exclude<Kind, "all">): string =>
  kind === "learned" ? "Learned from you" : kind === "fact" ? "Fact" : typeName(kind);

export const typeName = (type: string): string =>
  TYPES.find(([id]) => id === type)?.[1] ?? `${type.charAt(0).toUpperCase()}${type.slice(1)}`;

/** What a type a note may take means; null for an older one, which the glossary leaves out. */
export function typeMeaning(type: string): string | null {
  const word = wordOf(typeName(type));
  return word === null ? null : GLOSSARY[word];
}

/** A day as an entry says it: today, the weekday within a week, else the date. */
export function dayOf(date: string, now = new Date()): string {
  // A date alone is a day here, not midnight in UTC.
  const at = new Date(/^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date}T00:00` : date);
  if (Number.isNaN(at.getTime())) return "";
  const start = (day: Date) => new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const days = Math.round((start(now) - start(at)) / 86_400_000);
  if (days <= 0) return "today";
  if (days < 7) return at.toLocaleDateString("en", { weekday: "short" });
  return at.toLocaleDateString("en", {
    month: "short",
    day: "numeric",
    ...(at.getFullYear() !== now.getFullYear() && { year: "numeric" }),
  });
}

/** Where an entry came from and when: "From Fix ESPN adapter · today". */
export function cameFrom(entry: MemoryEntry): string {
  const chats = entry.chats ?? [];
  const who =
    chats.length > 2
      ? `${chats.slice(0, 2).join(", ")} and ${chats.length - 2} more`
      : chats.join(", ") ||
        (/^curator\b/.test(entry.origin) ? "Curator" : /^owner\b/.test(entry.origin) ? "you" : "an agent");
  return `From ${who} · ${dayOf(entry.created)}`;
}

/** What a row says of the entry: how often you corrected it, else what it says. */
export const lineOf = (entry: MemoryEntry): string =>
  entry.corrected ? `You corrected this ${entry.corrected} times.` : entry.body;

/** Newest first; of one day, what you taught before the rest. */
export function inOrder(entries: readonly MemoryEntry[]): MemoryEntry[] {
  const learned = (entry: MemoryEntry) => (kindOf(entry) === "learned" ? 0 : 1);
  return [...entries].sort(
    (a, b) => b.created.localeCompare(a.created) || learned(a) - learned(b),
  );
}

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

/** Whom an entry applies to, as the choices that move it (`POST /api/memory/move`). */
export const APPLIES = [
  ["project", "This project"],
  ["user", "All my projects"],
] as const;

export const appliesTo = (entry: MemoryEntry): "project" | "user" | "private" =>
  entry.scope === "learned" ? "project" : entry.scope;

/** Who gets it, and how many agents did. */
export function usedBy(entry: MemoryEntry): string {
  const where = entry.scope === "user" ? "in all your projects" : "here";
  const who =
    entry.paths === null
      ? `Given to every agent ${where}.`
      : `Given to the agents ${where} that work on ${entry.paths}.`;
  const given = entry.given ?? 0;
  if (given === 0) return who;
  return `${who} ${given} ${given === 1 ? "has" : "have"} had it.`;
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

/** What waits for your OK, by where it came from: "1 from your corrections, 2 from the curator". */
export function waitingWords(cards: readonly DecisionView[]): string {
  const from = (card: DecisionView) =>
    memoryEntry(card)?.learned
      ? "your corrections"
      : memoryEntry(card)?.run !== undefined
        ? "the curator"
        : "your agents";
  return ["your corrections", "the curator", "your agents"]
    .map((source) => [cards.filter((card) => from(card) === source).length, source] as const)
    .filter(([count]) => count > 0)
    .map(([count, source]) => `${count} from ${source}`)
    .join(", ");
}
