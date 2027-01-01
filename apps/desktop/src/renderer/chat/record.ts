// A chat as the Chat tab draws it: its record (`GET /api/projects/<name>/chats/<id>/record`,
// `record.py` in services/agentd), its agents' checklists (`.../checklists`, `checklists.py`),
// and the lines of the conversation made from them (ADR 0013, ADR 0015). A chat's id is its
// lead's.

import type { AgentView, LiveState } from "../tasks/state";
import { commandNames } from "./commands";
import { toolNow } from "./tools";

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
  /** Of the reply that is its turn's structured answer: the data, and what the text says around
   *  it. Null for any other, and from an older agentd. */
  answer: { data: unknown; said: string } | null;
}

export interface Step {
  text: string;
  /** pending, in_progress or done. */
  state: string;
}

export interface Checklist {
  agent_id: string;
  name: string;
  /** Its role and what it is for (tasks/state.ts); missing from an older agentd. */
  role?: string;
  purpose?: string | null;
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

/** An agent whose turns are over. */
export const FINISHED: ReadonlySet<string> = new Set(["done", "failed", "stopped", "skipped"]);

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
    answer:
      isObject(raw.answer) && isObject(raw.answer.data)
        ? { data: raw.answer.data, said: typeof raw.answer.said === "string" ? raw.answer.said : "" }
        : null,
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
  /** What the lead told the worker shown. */
  | { type: "brief"; key: string; entry: RecordEntry }
  /** Consecutive messages between agents, as one quiet line. */
  | { type: "team"; key: string; entries: RecordEntry[] }
  /** Consecutive tool uses of an agent that are no edit and no command. */
  | { type: "tools"; key: string; entries: RecordEntry[] }
  /** What an agent does right now, in its place in the conversation. */
  | { type: "live"; key: string; agentId: string; entry?: RecordEntry }
  /** A notification, an error, or a line of cuadrilla's own. */
  | { type: "note"; key: string; entry: RecordEntry };

/** Whether the entry is of the agent's own conversation: its turns, and the messages it sent
 *  or got. */
export const isOf = (entry: RecordEntry, agentId: string) =>
  entry.agent_id === agentId || entry.author === agentId || entry.recipient === agentId;

export interface View {
  /** One agent's conversation; null: everyone's. */
  showing?: string | null;
  /** The chat's lead. What it and its workers tell each other is in the Team tab and in each
   *  worker's conversation, not in everyone's. */
  lead?: string | null;
  /** The entries of what agents do right now (Doing.entryId), which show as live lines. */
  open?: ReadonlySet<number>;
}

const NONE: ReadonlySet<number> = new Set();

/** The record as the conversation's lines, of everyone or of one agent (`showing`). */
export function lines(
  record: readonly RecordEntry[],
  { showing = null, lead = null, open = NONE }: View = {},
): Line[] {
  const out: Line[] = [];
  for (const entry of record) {
    if (showing !== null && !isOf(entry, showing)) continue;
    const key = `e${entry.id}`;
    if (open.has(entry.id)) {
      out.push({ type: "live", key, agentId: entry.agent_id, entry });
      continue;
    }
    const last = out.at(-1);
    switch (entry.kind) {
      case "message":
      case "reply":
      case "edit":
      case "commands":
        out.push({ type: entry.kind, key, entry } as Line);
        break;
      case "team":
        if (showing === null && lead !== null && [entry.author, entry.recipient].includes(lead)) {
          break;
        }
        if (showing !== null && showing !== lead && entry.author === lead) {
          out.push({ type: "brief", key, entry });
        } else if (last?.type === "team") last.entries.push(entry);
        else out.push({ type: "team", key, entries: [entry] });
        break;
      case "notification":
      case "error":
      case "note":
        out.push({ type: "note", key, entry });
        break;
      default:
        // tool, and a command or test outside a batch, which older records may hold
        if (
          last?.type === "tools" &&
          last.entries[0].agent_id === entry.agent_id &&
          last.entries[0].run_id === entry.run_id
        ) {
          last.entries.push(entry);
        } else out.push({ type: "tools", key, entries: [entry] });
    }
  }
  return out;
}

/** Whether a tool use, or a command of a batch, has not ended yet. */
export const isOpen = (entry: RecordEntry) => entry.ok === null && entry.duration_ms === null;

/** Whether it is an edit that is done, so that its lines are known. */
export const wroteFiles = (entry: RecordEntry) => entry.kind === "edit" && !isOpen(entry);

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

/** How the chat's last test run ended; null: none did. */
export function testsPass(entries: readonly RecordEntry[]): boolean | null {
  const runs = entries.flatMap((entry) => (entry.kind === "commands" ? (entry.commands ?? []) : [entry]));
  return runs.findLast(({ kind, ok }) => kind === "test" && typeof ok === "boolean")?.ok ?? null;
}

/** How many tests a test run's output says passed: "48 passed", "Tests 31 passed (31)". */
export function passedTests(entry: RecordEntry): number | null {
  if (entry.kind !== "test" || entry.ok !== true) return null;
  const counts = [...(entry.output ?? "").matchAll(/(\d+) passed\b/g)];
  const last = counts.at(-1);
  return last ? Number(last[1]) : null;
}

/** What a batch did: each command once, and how many tests passed: "cargo fmt, cargo test (48)". */
export function batchText(commands: readonly RecordEntry[]): string {
  const passed = new Map<string, number | null>();
  for (const command of commands) {
    const names = commandNames(command.text);
    for (const name of names) if (!passed.has(name)) passed.set(name, null);
    const last = names.at(-1);
    if (last !== undefined && command.kind === "test") passed.set(last, passedTests(command));
  }
  return [...passed].map(([name, tests]) => (tests === null ? name : `${name} (${tests})`)).join(", ");
}

/** What an agent does right now. */
export interface Doing {
  agentId: string;
  /** "editing", "running", "using" or what one of cuadrilla's tools does, and what; null when only its checklist's step is known,
   *  which is then `what`. */
  verb: string | null;
  what: string | null;
  /** The place of its step in progress, from 1, and how many there are. */
  step: { at: number; of: number } | null;
  /** The file it edits, from its worktree's top; null for anything else, or several. */
  where: string | null;
  /** The entry of a tool use or an edit under way; null for a command, whose batch shows. */
  entryId: number | null;
}

/** What each working agent does right now: its tool use that has not ended, else the step of
 *  its checklist in progress; in the order of `working`. */
export function liveLines(
  record: readonly RecordEntry[],
  checklists: readonly Checklist[],
  working: readonly string[],
): Doing[] {
  return working.map((agentId) => {
    const steps = checklists.find((each) => each.agent_id === agentId)?.steps ?? [];
    const at = steps.findIndex((each) => each.state === "in_progress");
    const step = at < 0 ? null : { at: at + 1, of: steps.length };
    const last = record.findLast((entry) => entry.agent_id === agentId);
    const open = last?.kind === "commands" ? last.commands?.findLast(isOpen) : last;
    if (last && open && USES.has(open.kind) && isOpen(open)) {
      const [verb, what] = doing(open);
      const edits = open.kind === "edit" ? (open.edits ?? []) : [];
      const where = edits.length === 1 ? edits[0].path : null;
      const entryId = last.kind === "commands" ? null : last.id;
      return { agentId, verb, what, step, where, entryId };
    }
    const what = steps[at]?.text ?? null;
    return { agentId, verb: null, what, step, where: null, entryId: null };
  });
}

const USES = new Set(["tool", "edit", "command", "test"]);

function doing(entry: RecordEntry): [verb: string, what: string] {
  if (entry.kind === "edit") {
    return ["editing", (entry.edits ?? []).map((file) => base(file.path)).join(", ") || "files"];
  }
  if (entry.kind === "tool") return toolNow(entry.tool);
  return ["running", commandNames(entry.text).join(", ") || "a command"];
}

/** "editing Ticker.ts"; the step in progress when that is all there is to say. */
export const doingText = ({ verb, what }: Doing): string =>
  what === null ? "working" : verb === null ? what : `${verb} ${what}`;

/** The working agents the lead waits for: the others, while it uses no tool itself. */
export function waitsFor(lead: string, live: readonly Doing[]): string[] {
  const own = live.find((each) => each.agentId === lead);
  if (own !== undefined && own.verb !== null) return [];
  return live.filter((each) => each.agentId !== lead).map((each) => each.agentId);
}

/** The files the agent changed in these entries, each with its lines added and removed. */
export function filesOf(record: readonly RecordEntry[], agentId: string): EditFile[] {
  const byPath = new Map<string, EditFile>();
  for (const entry of record) {
    if (entry.agent_id !== agentId || entry.ok === false) continue;
    for (const file of entry.edits ?? []) {
      const before = byPath.get(file.path);
      const sum = (key: "added" | "removed") =>
        before?.[key] == null && file[key] === null ? null : (before?.[key] ?? 0) + (file[key] ?? 0);
      byPath.set(file.path, { ...file, added: sum("added"), removed: sum("removed") });
    }
  }
  return [...byPath.values()];
}

/** How many messages the agent has with each other one, the most first; `only`: it got them all. */
export function talksOf(
  record: readonly RecordEntry[],
  agentId: string,
): { with: string; count: number; only: boolean }[] {
  const counts = new Map<string, { count: number; only: boolean }>();
  for (const { kind, author, recipient } of record) {
    if (kind !== "team" || recipient === null) continue;
    const other = author === agentId ? recipient : recipient === agentId ? author : null;
    if (other === null) continue;
    const { count = 0, only = true } = counts.get(other) ?? {};
    counts.set(other, { count: count + 1, only: only && author === other });
  }
  return [...counts]
    .map(([other, talk]) => ({ with: other, ...talk }))
    .sort((a, b) => b.count - a.count);
}
