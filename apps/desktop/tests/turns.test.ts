import { describe, expect, it } from "vitest";

import { lines, type Doing, type RecordEntry } from "../src/renderer/chat/record";
import { did, failed, lastOf, turns, type Turn } from "../src/renderer/chat/turns";
import { entry, ran, said } from "./fixtures/record";

const LEAD = "lead-1a2b";
const CORE = { agent_id: "core-3f2a", author: "core-3f2a", run_id: 2 };
const UI = { agent_id: "ui-4b4b", author: "ui-4b4b", run_id: 3 };
const at = (time: string) => `2026-12-22T${time}:00+00:00`;

const doing = (agentId: string, entryId: number | null = null): Doing => ({
  ...{ agentId, entryId, verb: "running", what: "a command", step: null, where: null },
});

const rows = (record: RecordEntry[], live: Doing[] = [], more = false) =>
  turns(
    lines(record, {
      lead: LEAD,
      open: new Set(live.flatMap(({ entryId }) => (entryId === null ? [] : [entryId]))),
    }),
    record,
    live,
    more,
  );
const shape = (record: RecordEntry[], live: Doing[] = []) =>
  rows(record, live).map((row) =>
    row.type === "turn" ? [row.agentId, ...row.lines.map((line) => line.type)] : row.type,
  );
const only = (record: RecordEntry[], live: Doing[] = [], more = false) =>
  rows(record, live, more).find((row): row is Turn => row.type === "turn") as Turn;

const edit = (id: number, path: string, fields: Partial<RecordEntry> = {}) =>
  entry(id, "edit", {
    ...{ ...CORE, ok: true },
    edits: [{ path, change: "update", old_path: null, added: 1, removed: 0, diff: null, truncated: false }],
    ...fields,
  });

describe("turns", () => {
  it("groups what each agent's turn did, also of agents at work side by side", () => {
    const record = [
      entry(1, "message", { text: "fix it" }),
      entry(2, "reply", { text: "Split in two." }),
      entry(3, "tool", { ...CORE, tool: "Read" }),
      entry(4, "tool", { ...UI, tool: "Read" }),
      edit(5, "a.ts"),
      entry(6, "reply", { ...UI, text: "Done." }),
      entry(7, "commands", { ...CORE, commands: [ran(7, "pytest")] }),
      entry(8, "reply", { text: "All done.", run_id: 4 }),
    ];
    expect(shape(record)).toEqual([
      "message",
      [LEAD, "reply"],
      ["core-3f2a", "tools", "edit", "commands"],
      ["ui-4b4b", "tools", "reply"],
      [LEAD, "reply"],
    ]);
  });

  it("keeps the tools of two turns in a row apart", () => {
    const record = [
      entry(1, "tool", { ...CORE, tool: "Read" }),
      entry(2, "tool", { ...CORE, tool: "Read", run_id: 9 }),
    ];
    expect(shape(record)).toEqual([["core-3f2a", "tools"], ["core-3f2a", "tools"]]);
  });

  it("keeps out what is of no turn, and an error with the turn that failed", () => {
    const system = { author: "system" };
    const record = [
      entry(1, "notification", { ...system, text: "core finished" }),
      entry(2, "reply", { text: "Going on." }),
      entry(3, "note", { ...system, text: "Pushed.", run_id: null }),
      said(4, "core-3f2a", "ui-4b4b", "agreed?"),
      entry(5, "error", { ...system, text: "Time limit." }),
    ];
    expect(shape(record)).toEqual(["note", [LEAD, "reply", "note"], "note", "team"]);
  });

  it("takes an agent's lines in a row as one turn where the record names none", () => {
    const own = { run_id: null };
    const record = [entry(1, "reply", own), edit(2, "a", { agent_id: LEAD, ...own }), entry(3, "reply", { ...CORE, ...own })];
    expect(shape(record)).toEqual([[LEAD, "reply", "edit"], ["core-3f2a", "reply"]]);
  });

  it("times a turn from what started it to the end of its last command", () => {
    const record = [
      entry(1, "message", { ts: at("13:00") }),
      entry(2, "reply", { ts: at("13:02") }),
      entry(3, "commands", {
        ts: at("13:04"),
        commands: [ran(3, "pytest", { ts: at("13:04"), duration_ms: 60_000 })],
      }),
    ];
    const turn = only(record);
    expect(Date.parse(turn.started)).toBe(Date.parse(at("13:00")));
    expect(Date.parse(turn.ended as string)).toBe(Date.parse(at("13:05")));
    // Its start is among the entries that are not read yet.
    expect(only(record, [], true).ended).toBeNull();
  });

  it("marks the turn at work, and says in it what the agent does", () => {
    const before = [entry(1, "reply", { ...CORE, text: "First." })];
    const again = entry(2, "team", { ...CORE, author: LEAD, recipient: "core-3f2a", run_id: 9 });
    const [first, second] = rows([...before, again], [doing("core-3f2a")]) as Turn[];
    expect([first.running, second.running]).toEqual([false, true]);
    expect(second.lines.map((line) => line.type)).toEqual(["live"]);

    const open = edit(3, "a.ts", { run_id: 9, ok: null });
    const now = (rows([...before, again, open], [doing("core-3f2a", 3)]) as Turn[])[1];
    expect(now.lines.map((line) => line.type)).toEqual(["live"]); // in place, once
    expect(now.key).toBe(second.key);
  });
});

describe("a command that runs", () => {
  it("shows as what the agent does now, not as a batch of one too", () => {
    const open = ran(2, "pytest", { ok: null, duration_ms: null });
    const batch = (...commands: RecordEntry[]) => [entry(2, "commands", { ...CORE, commands })];
    expect(shape(batch(open), [doing("core-3f2a")])).toEqual([["core-3f2a", "live"]]);
    const both = batch(ran(1, "ls"), open);
    expect(shape(both, [doing("core-3f2a")])).toEqual([["core-3f2a", "commands", "live"]]);
  });
});

describe("a folded turn", () => {
  const answer = { data: { status: "done", commits: [{ hash: "1a2b3c4", subject: "x" }] }, said: "" };

  it("shows its last message, or how it failed", () => {
    const record = [entry(1, "reply", { text: "One." }), entry(2, "reply", { text: "Two." }), edit(3, "a", { agent_id: LEAD, run_id: 1 })];
    expect(lastOf(only(record))?.key).toBe("e2");
    record.push(entry(4, "error", { author: "system", text: "Time limit." }));
    expect(lastOf(only(record))?.key).toBe("e4");
    expect(lastOf(only([edit(1, "a")]))).toBeNull();
  });

  it("shows what the agent does now, while it runs", () => {
    const record = [entry(1, "reply", { ...CORE, text: "One." })];
    expect(lastOf(only(record, [doing("core-3f2a")]))?.type).toBe("live");
  });

  it("says that its last commands failed, but not those before", () => {
    const batch = (id: number, ok: boolean) => entry(id, "commands", { ok, commands: [ran(id, "pytest")] });
    const reply = entry(9, "reply", { text: "Done." });
    expect(failed(only([batch(1, true), batch(2, false), reply]))).toBe(true);
    expect(failed(only([batch(1, false), batch(2, true), reply]))).toBe(false);
    expect(failed(only([reply]))).toBe(false);
  });

  it("says what came of it", () => {
    const spawn = (id: number) => entry(id, "tool", { tool: "mcp__orch__spawn_agent", ok: true });
    const worker = [edit(1, "a.ts"), edit(2, "a.ts"), edit(3, "b.ts"), entry(4, "reply", { ...CORE, answer })];
    expect(did(only(worker))).toEqual(["2 files", "1 commit", "result"]);
    expect(did(only([spawn(1), spawn(2), entry(3, "reply")]))).toEqual(["started 2 workers"]);
    const more = { data: { commits: [{ hash: "1a2b3c4", subject: "x" }, { hash: "5d6e7f8", subject: "y" }] }, said: "" };
    const twice = [entry(1, "reply", { answer }), entry(2, "reply", { answer: more })];
    expect(did(only(twice))).toEqual(["2 commits", "result"]);
    const commands = entry(1, "commands", { commands: [ran(1, "ls"), ran(2, "pwd")] });
    expect(did(only([commands]))).toEqual(["2 commands"]);
    expect(did(only([edit(1, "a.ts", { ok: false })]))).toEqual([]);
    expect(did(only([entry(1, "reply")]))).toEqual([]);
  });
});
