// The conversation by turns: what one agent did from the message that started it to its last word is
// one group, though the agents beside it worked at the same time. What is of no turn (your messages,
// talks between agents, cuadrilla's own lines) stands between them.

import { resultOf } from "./result";
import { started } from "./tools";
import { isOpen, type Doing, type Line, type RecordEntry } from "./record";

export interface Turn {
  type: "turn";
  key: string;
  agentId: string;
  /** Null: its record names no turn. */
  runId: number | null;
  lines: Line[];
  started: string;
  /** Null: not over, or its start is not read, so how long it took is not known. */
  ended: string | null;
  running: boolean;
  /** Its record names no turn: the agent's lines in a row are one. */
  unnamed: boolean;
}

export type Row = Line | Turn;

/** The entry that says whose turn the line is of; null: of none. */
function ofTurn(line: Line): RecordEntry | null {
  switch (line.type) {
    case "reply":
    case "edit":
    case "commands":
    case "live":
      return line.entry ?? null;
    case "tools":
      return line.entries[0];
    case "note":
      // A notification starts a turn; a note without one is about the chat.
      return line.entry.kind === "notification" || line.entry.run_id === null ? null : line.entry;
    default:
      return null;
  }
}

const keyOf = (agentId: string, runId: number) => `t${runId}-${agentId}`;

const endOf = (entry: RecordEntry): number =>
  Math.max(
    Date.parse(entry.ts) + (entry.duration_ms ?? 0),
    ...(entry.commands ?? []).map((each) => endOf(each)),
  );

/** When each turn began and ended, by its key. */
function times(record: readonly RecordEntry[]) {
  const found = new Map<string, { started: string; ended: number }>();
  for (const entry of record) {
    if (entry.run_id === null) continue;
    const key = keyOf(entry.agent_id, entry.run_id);
    const before = found.get(key);
    const ended = Math.max(before?.ended ?? 0, endOf(entry));
    found.set(key, { started: before?.started ?? entry.ts, ended });
  }
  return found;
}

/** The lines as rows, each turn in the place of its first line. `doing`: what the agents at work do
 *  now, each in its latest turn. `more`: the record has earlier entries that are not read. */
export function turns(
  shown: readonly Line[],
  record: readonly RecordEntry[],
  doing: readonly Doing[],
  more = false,
): Row[] {
  const out: Row[] = [];
  const byKey = new Map<string, Turn>();
  const known = times(record);
  const cut = more && record[0]?.run_id != null ? keyOf(record[0].agent_id, record[0].run_id) : null;

  function open(key: string, agentId: string, ts: string, runId: number | null): Turn {
    const time = known.get(key);
    const ended = time && key !== cut && !Number.isNaN(time.ended) ? time.ended : null;
    const turn: Turn = {
      type: "turn",
      ...{ key, agentId, runId, lines: [], running: false, unnamed: runId === null },
      started: time?.started ?? ts,
      ended: ended === null ? null : new Date(ended).toISOString(),
    };
    byKey.set(key, turn);
    out.push(turn);
    return turn;
  }

  for (const line of shown) {
    const entry = ofTurn(line);
    if (entry === null) {
      out.push(line);
      continue;
    }
    const { agent_id: id, run_id: run } = entry;
    if (run !== null) {
      const key = keyOf(id, run);
      (byKey.get(key) ?? open(key, id, entry.ts, run)).lines.push(line);
      continue;
    }
    // Of a record that doesn't say the turn: what the agent did in a row.
    const last = out.at(-1);
    const same = last?.type === "turn" && last.agentId === id && last.unnamed;
    (same ? last : open(line.key, id, entry.ts, null)).lines.push(line);
  }

  for (const { agentId } of doing) {
    const latest = record.findLast((each) => each.agent_id === agentId && each.run_id !== null);
    const key = latest ? keyOf(agentId, latest.run_id as number) : `live-${agentId}`;
    const turn = byKey.get(key) ?? open(key, agentId, latest?.ts ?? "", latest?.run_id ?? null);
    turn.running = true;
    turn.ended = null;
    // A command that runs is what it does now: its batch of one shows once it has ended.
    turn.lines = turn.lines.filter(
      (line) => line.type !== "commands" || !(line.entry.commands ?? []).every(isOpen),
    );
    if (!turn.lines.some((line) => line.type === "live")) {
      turn.lines.push({ type: "live", key: `live-${agentId}`, agentId });
    }
  }
  return out;
}

/** What shows of a folded turn: what the agent does now, else its last message, or how it failed;
 *  null: neither. */
export const lastOf = (turn: Turn): Line | null =>
  turn.lines.findLast((line) =>
    turn.running
      ? line.type === "live"
      : line.type === "reply" || (line.type === "note" && line.entry.kind === "error"),
  ) ?? null;

/** Whether its last commands failed, which its last message may not say. */
export const failed = (turn: Turn): boolean => {
  const last = turn.lines.findLast((line) => line.type === "commands");
  return last?.type === "commands" && last.entry.ok === false;
};

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** What came of a turn, in a few words: "3 files", "2 commits", "result". */
export function did(turn: Turn): string[] {
  const files = new Set<string>();
  let workers = 0;
  let commands = 0;
  const commits = new Set<string>();
  let result = false;
  for (const line of turn.lines) {
    if (line.type === "edit" && line.entry.ok !== false) {
      for (const file of line.entry.edits ?? []) files.add(file.path);
    } else if (line.type === "commands") commands += line.entry.commands?.length ?? 0;
    else if (line.type === "tools") {
      workers += line.entries.filter((each) => each.ok !== false && started(each.tool)).length;
    } else if (line.type === "reply" && line.entry.answer !== null) {
      result = true;
      for (const { hash } of resultOf(line.entry.answer.data).commits) commits.add(hash);
    }
  }
  const parts = [
    files.size > 0 && count(files.size, "file"),
    commits.size > 0 && count(commits.size, "commit"),
    workers > 0 && `started ${count(workers, "worker")}`,
    result && "result",
  ].filter((part) => typeof part === "string");
  return parts.length === 0 && commands > 0 ? [count(commands, "command")] : parts;
}
