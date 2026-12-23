// A chat as the Chat tab draws it: its record (`GET /api/projects/<name>/chats/<id>/record`,
// `record.py` in services/agentd), its agents' checklists (`.../checklists`, `checklists.py`),
// and the lines of the conversation made from them (ADR 0013, ADR 0015). A chat's id is its
// lead's.

import type { AgentView, LiveState } from "../tasks/state";

export interface EditFile {
  path: string;
  /** `add`, `update` or `delete`. */
  change: string;
  /** Set for a moved file. */
  old_path: string | null;
  /** Lines added and removed; null when not known. */
  added: number | null;
  removed: number | null;
  /** Unified, from its first `@@`; null for a binary file, one too large, or one not known. */
  diff: string | null;
  truncated: boolean;
}

export interface RecordEntry {
  id: number;
  agent_id: string;
  ts: string;
  /** message (yours), reply, tool, edit, commands, team, notification, error or note; and in a
   *  `commands` entry, command or test. */
  kind: string;
  /** An agent's id, `user` or `system`. */
  author: string;
  text: string;
  run_id: number | null;
  recipient: string | null;
  tool: string | null;
  /** null: not known, or still running. */
  ok: boolean | null;
  output: string | null;
  exit_code: number | null;
  /** null until it ends. */
  duration_ms: number | null;
  edits: EditFile[] | null;
  commands: RecordEntry[] | null;
}

export interface Step {
  text: string;
  /** pending, in_progress or done. */
  state: string;
}

export interface Checklist {
  agent_id: string;
  name: string;
  status: string;
  steps: Step[];
  done: number;
  total: number;
  /** `agent` (its program's own list), `plan` (its lead's plan) or null (no steps). */
  source: string | null;
}

export interface ChatSummary {
  id: string;
  title: string;
  /** working, waiting, in_review or done. */
  state: string;
  /** Null while the lead of a chat on Auto picks it. */
  workflow: string | null;
}

/** What stands for the workflow of a chat on Auto until its lead has picked one. */
export const PICKING = "Auto (picking)";

const list = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function asEntry(raw: unknown): RecordEntry | null {
  if (!isObject(raw) || typeof raw.id !== "number" || typeof raw.kind !== "string") return null;
  const text = (key: string) => (typeof raw[key] === "string" ? (raw[key] as string) : null);
  const count = (key: string) => (typeof raw[key] === "number" ? (raw[key] as number) : null);
  return {
    id: raw.id,
    agent_id: text("agent_id") ?? "",
    ts: text("ts") ?? "",
    kind: raw.kind,
    author: text("author") ?? "",
    text: text("text") ?? "",
    run_id: count("run_id"),
    recipient: text("recipient"),
    tool: text("tool"),
    ok: typeof raw.ok === "boolean" ? raw.ok : null,
    output: text("output"),
    exit_code: count("exit_code"),
    duration_ms: count("duration_ms"),
    edits: Array.isArray(raw.edits) ? list<EditFile>(raw.edits).filter(isObject) : null,
    commands: Array.isArray(raw.commands) ? entries(raw.commands) : null,
  };
}

const entries = (raw: unknown[]): RecordEntry[] =>
  raw.map(asEntry).filter((entry): entry is RecordEntry => entry !== null);

/** A page of the record from the route's body; null for anything without entries. */
export function asRecord(raw: unknown): Page | null {
  if (!isObject(raw) || !Array.isArray(raw.entries)) return null;
  return { entries: entries(raw.entries), more: raw.more === true };
}

export function asChecklists(raw: unknown): Checklist[] | null {
  if (!isObject(raw) || !Array.isArray(raw.checklists)) return null;
  return list<Checklist>(raw.checklists)
    .filter((each) => isObject(each) && typeof each.agent_id === "string")
    .map((each) => ({ ...each, steps: list<Step>(each.steps) }));
}

export function asChats(raw: unknown): ChatSummary[] | null {
  if (!isObject(raw) || !Array.isArray(raw.chats)) return null;
  return list<ChatSummary>(raw.chats).filter((each) => isObject(each) && typeof each.id === "string");
}

export interface Page {
  entries: RecordEntry[];
  /** Whether there are entries before the first. */
  more: boolean;
}

/** The latest page again, after what was read of the earlier ones: an entry can change
 *  (a command ends, a batch grows), so the page replaces the entries it holds. A page that
 *  starts after all that is shown stands alone: entries between them may be missing, and Show
 *  earlier reads them. */
export function mergePage(shown: Page | null, page: Page): Page {
  const first = page.entries[0]?.id;
  if (shown === null || !page.more || first === undefined) return page;
  if ((shown.entries.at(-1)?.id ?? 0) < first) return page;
  const before = shown.entries.filter((entry) => entry.id < first);
  return { entries: before.concat(page.entries), more: before.length > 0 ? shown.more : true };
}

/** The entries agentd pushed, new or changed, in what is shown. */
export function mergeEntries(shown: Page, pushed: readonly RecordEntry[]): Page {
  const byId = new Map(shown.entries.map((entry) => [entry.id, entry]));
  for (const entry of pushed) byId.set(entry.id, entry);
  return { ...shown, entries: [...byId.values()].sort((a, b) => a.id - b.id) };
}

/** An earlier page before what is shown. */
export const prependPage = (shown: Page, page: Page): Page => ({
  entries: page.entries.concat(shown.entries),
  more: page.more,
});

/** The chat the agent is in: the agent itself or the nearest of its parents that is one. */
export function chatOf(
  agentId: string,
  agents: readonly AgentView[],
  chats: readonly ChatSummary[],
): ChatSummary | null {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const seen = new Set<string>();
  let id: string | null = agentId;
  while (id !== null && !seen.has(id)) {
    const chat = chats.find((each) => each.id === id);
    if (chat) return chat;
    seen.add(id);
    id = byId.get(id)?.parent_id ?? null;
  }
  return null;
}

export const agentsOf = (state: LiveState | null): AgentView[] =>
  state?.projects.flatMap((project) => project.agents) ?? [];

export type Line =
  | { type: "message"; key: string; entry: RecordEntry }
  | { type: "reply"; key: string; entry: RecordEntry }
  | { type: "edit"; key: string; entry: RecordEntry }
  | { type: "commands"; key: string; entry: RecordEntry }
  /** Consecutive messages between agents, folded into one quiet line. */
  | { type: "team"; key: string; entries: RecordEntry[] }
  /** Consecutive tool uses of an agent that are no edit and no command. */
  | { type: "tools"; key: string; entries: RecordEntry[] }
  /** A notification, an error, or a line of cuadrilla's own. */
  | { type: "note"; key: string; entry: RecordEntry };

/** Whether the entry is of the agent's own conversation: its turns, and the messages it sent
 *  or got. */
export const isOf = (entry: RecordEntry, agentId: string) =>
  entry.agent_id === agentId || entry.author === agentId || entry.recipient === agentId;

/** The record as the conversation's lines, of everyone or of one agent (`showing`). */
export function lines(record: readonly RecordEntry[], showing: string | null = null): Line[] {
  const out: Line[] = [];
  for (const entry of record) {
    if (showing !== null && !isOf(entry, showing)) continue;
    const key = `e${entry.id}`;
    const last = out.at(-1);
    switch (entry.kind) {
      case "message":
      case "reply":
      case "edit":
      case "commands":
        out.push({ type: entry.kind, key, entry } as Line);
        break;
      case "team":
        if (last?.type === "team") last.entries.push(entry);
        else out.push({ type: "team", key, entries: [entry] });
        break;
      case "notification":
      case "error":
      case "note":
        out.push({ type: "note", key, entry });
        break;
      default:
        // tool, and a command or test outside a batch, which older records may hold
        if (last?.type === "tools" && last.entries[0].agent_id === entry.agent_id) {
          last.entries.push(entry);
        } else out.push({ type: "tools", key, entries: [entry] });
    }
  }
  return out;
}

/** Whether a tool use, or a command of a batch, has not ended yet. */
export const isOpen = (entry: RecordEntry) => entry.ok === null && entry.duration_ms === null;

/** A command line's first line, cut short. */
export function short(text: string, chars = 60): string {
  const first = text.trim().split("\n", 1)[0] ?? "";
  return first.length > chars ? `${first.slice(0, chars - 1)}…` : first;
}

/** What a batch of commands came to: failed, passed (all succeeded), running, or "" when not
 *  known. */
export function outcome(entry: RecordEntry): "failed" | "passed" | "running" | "" {
  if (entry.ok === false) return "failed";
  if (entry.ok === true) return "passed";
  return (entry.commands ?? []).some(isOpen) ? "running" : "";
}

/** A file's name without its folders. */
export const base = (path: string) => path.split("/").filter(Boolean).at(-1) ?? path;

/** The lines added and removed by all of an edit's files; null when none are known. */
export function counts(files: readonly EditFile[]): { added: number; removed: number } | null {
  const known = files.filter((file) => file.added !== null || file.removed !== null);
  if (known.length === 0) return null;
  return {
    added: known.reduce((sum, file) => sum + (file.added ?? 0), 0),
    removed: known.reduce((sum, file) => sum + (file.removed ?? 0), 0),
  };
}

/** What each working agent does right now: its tool use that has not ended, else the step of
 *  its checklist in progress; in the order of `working`. */
export function liveLines(
  record: readonly RecordEntry[],
  checklists: readonly Checklist[],
  working: readonly string[],
): { agentId: string; doing: string | null }[] {
  return working.map((agentId) => {
    const last = record.findLast((entry) => entry.agent_id === agentId);
    const open = last?.kind === "commands" ? last.commands?.findLast(isOpen) : last;
    if (open && USES.has(open.kind) && isOpen(open)) return { agentId, doing: doing(open) };
    const step = checklists
      .find((each) => each.agent_id === agentId)
      ?.steps.find((each) => each.state === "in_progress");
    return { agentId, doing: step?.text ?? null };
  });
}

const USES = new Set(["tool", "edit", "command", "test"]);

function doing(entry: RecordEntry): string {
  if (entry.kind === "edit") {
    return `editing ${(entry.edits ?? []).map((file) => base(file.path)).join(", ") || "files"}`;
  }
  if (entry.kind === "tool") return `using ${entry.tool ?? "a tool"}`;
  return `running ${short(entry.text)}`;
}
