// Chat record entries as agentd's `/api/projects/<name>/chats/<id>/record` sends them.

import type { RecordEntry } from "../../src/renderer/chat/record";

const at = (s: number) => `2026-12-22T10:00:${String(s).padStart(2, "0")}+00:00`;

/** An entry of the lead's first turn, with what the test gives. */
export function entry(id: number, kind: string, fields: Partial<RecordEntry> = {}): RecordEntry {
  return {
    id,
    agent_id: "lead-1a2b",
    ts: at(id % 60),
    kind,
    author: kind === "message" ? "user" : "lead-1a2b",
    text: "",
    run_id: 1,
    recipient: null,
    tool: null,
    ok: null,
    output: null,
    exit_code: null,
    duration_ms: null,
    edits: null,
    commands: null,
    answer: null,
    ...fields,
  };
}

export const ran = (id: number, text: string, fields: Partial<RecordEntry> = {}) =>
  entry(id, "command", { text, tool: "Bash", ok: true, exit_code: 0, duration_ms: 40, ...fields });

export const said = (id: number, from: string, to: string, text: string) =>
  entry(id, "team", { agent_id: from, author: from, recipient: to, text });
