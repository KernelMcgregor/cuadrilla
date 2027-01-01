import { describe, expect, it } from "vitest";

import {
  asChecklists,
  asRecord,
  chatOf,
  counts,
  lines,
  filesOf,
  liveLines,
  mergeEntries,
  mergePage,
  outcome,
  passedTests,
  prependPage,
  type Checklist,
  talksOf,
  waitsFor,
} from "../src/renderer/chat/record";
import { agent } from "./fixtures/live";
import { entry, ran, said } from "./fixtures/record";

describe("asRecord", () => {
  it("reads a page, the commands of a batch and the files of an edit", () => {
    const page = asRecord({
      entries: [
        { ...entry(1, "commands"), commands: [ran(1, "npm test"), { junk: true }] },
        { ...entry(3, "edit"), edits: [{ path: "src/a.ts", change: "update" }, 7] },
        { kind: "reply" },
      ],
      more: true,
    });
    expect(page?.more).toBe(true);
    expect(page?.entries.map((each) => each.id)).toEqual([1, 3]);
    expect(page?.entries[0].commands?.map((each) => each.text)).toEqual(["npm test"]);
    expect(page?.entries[1].edits).toEqual([{ path: "src/a.ts", change: "update" }]);
  });

  it("refuses a body without entries", () => {
    expect(asRecord({ error: "unknown chat" })).toBeNull();
    expect(asRecord(null)).toBeNull();
  });
});

describe("asChecklists", () => {
  it("keeps the checklists with an agent, steps or none", () => {
    const lists = asChecklists({
      checklists: [{ agent_id: "lead-1a2b", name: "lead", steps: "?" }, { name: "x" }],
    });
    expect(lists).toEqual([{ agent_id: "lead-1a2b", name: "lead", steps: [] }]);
  });
});

describe("mergePage", () => {
  const page = (ids: number[], more: boolean) => ({
    entries: ids.map((id) => entry(id, "reply")),
    more,
  });

  it("takes the whole record when it is one page", () => {
    expect(mergePage(page([1, 2], true), page([1, 2, 3], false))).toEqual(page([1, 2, 3], false));
  });

  it("keeps the earlier pages read, and replaces what the latest page holds", () => {
    const shown = prependPage(page([5, 6], true), page([3, 4], false));
    const latest = page([6, 7], true);
    latest.entries[0].text = "changed";
    const merged = mergePage(shown, latest);
    expect(merged.entries.map((each) => each.id)).toEqual([3, 4, 5, 6, 7]);
    expect(merged.entries[3].text).toBe("changed");
    expect(merged.more).toBe(false);
  });

  it("keeps what the last read showed before the latest page", () => {
    expect(mergePage(page([5, 6], true), page([6, 7], true))).toEqual(page([5, 6, 7], true));
  });

  it("starts over with a page past all that is shown: entries between may be missing", () => {
    expect(mergePage(page([5, 6], false), page([8, 9], true))).toEqual(page([8, 9], true));
  });

  it("has more when nothing before the latest page was read", () => {
    expect(mergePage(page([7, 8], false), page([7, 8, 9], true))).toEqual(page([7, 8, 9], true));
  });
});

describe("mergeEntries", () => {
  it("replaces the changed entries, adds the new ones in order, and keeps the rest", () => {
    const shown = { entries: [entry(1, "message"), entry(4, "commands")], more: true };
    const merged = mergeEntries(shown, [entry(6, "reply"), entry(4, "commands", { ok: true })]);
    expect(merged.entries.map((each) => [each.id, each.ok])).toEqual([
      [1, null],
      [4, true],
      [6, null],
    ]);
    expect(merged.more).toBe(true);
  });
});

describe("chatOf", () => {
  const agents = [
    agent("lead-1a2b", { role: "lead" }),
    agent("core-3f2a", { parent_id: "lead-1a2b" }),
    agent("tests-9c1d", { parent_id: "core-3f2a" }),
    agent("loose-0e0e"),
  ];
  const chats = [{ id: "lead-1a2b", title: "fix login", state: "working", workflow: "default" }];

  it("finds the chat of a lead and of any agent below it", () => {
    expect(chatOf("lead-1a2b", agents, chats)?.id).toBe("lead-1a2b");
    expect(chatOf("tests-9c1d", agents, chats)?.id).toBe("lead-1a2b");
  });

  it("finds none for an agent outside every chat, or a loop", () => {
    expect(chatOf("loose-0e0e", agents, chats)).toBeNull();
    const loop = [agent("a", { parent_id: "b" }), agent("b", { parent_id: "a" })];
    expect(chatOf("a", loop, chats)).toBeNull();
  });
});

describe("lines", () => {
  const record = [
    entry(1, "message", { text: "fix the login" }),
    said(2, "lead-1a2b", "core-3f2a", "take the API"),
    said(3, "core-3f2a", "lead-1a2b", "on it"),
    entry(4, "tool", { agent_id: "core-3f2a", tool: "Read" }),
    entry(5, "tool", { agent_id: "core-3f2a", tool: "Grep" }),
    entry(6, "edit", { agent_id: "core-3f2a", edits: [] }),
    entry(7, "commands", { agent_id: "core-3f2a", commands: [ran(7, "npm test")] }),
    entry(8, "error", { author: "system", text: "rate limited" }),
    entry(9, "reply", { text: "done" }),
  ];

  it("gives each kind its line, and folds team messages and tool uses", () => {
    const shown = lines(record);
    expect(shown.map((line) => line.type)).toEqual([
      "message",
      "team",
      "tools",
      "edit",
      "commands",
      "note",
      "reply",
    ]);
    expect(shown[1].type === "team" && shown[1].entries).toHaveLength(2);
    expect(shown[2].type === "tools" && shown[2].entries).toHaveLength(2);
  });

  it("starts a new quiet line for another agent's tool uses", () => {
    const shown = lines([
      entry(1, "tool", { tool: "Read" }),
      entry(2, "tool", { agent_id: "core-3f2a", tool: "Read" }),
    ]);
    expect(shown).toHaveLength(2);
  });

  it("shows one agent's own conversation, with the messages it sent and got", () => {
    const shown = lines(record, { showing: "core-3f2a" });
    expect(shown.map((line) => line.type)).toEqual(["team", "tools", "edit", "commands"]);
  });

  it("keeps the lead's briefs and its workers' reports to the workers' conversations", () => {
    const talk = [...record, said(10, "core-3f2a", "ui-4b4b", "agreed")];
    const lead = "lead-1a2b";
    const everyone = lines(talk, { lead }).filter((line) => line.type === "team");
    expect(everyone.map((line) => line.type === "team" && line.entries.map(({ id }) => id))).toEqual([[10]]);
    expect(lines(talk, { lead, showing: "core-3f2a" }).map((line) => line.type)).toEqual([
      "brief",
      "team",
      "tools",
      "edit",
      "commands",
      "team",
    ]);
  });

  it("shows what an agent does now in its place", () => {
    const shown = lines(record, { open: new Set([6]) });
    expect(shown[3]).toMatchObject({ type: "live", key: "e6", agentId: "core-3f2a" });
  });
});

describe("outcome and counts", () => {
  it("says how a batch went", () => {
    expect(outcome(entry(1, "commands", { ok: false }))).toBe("failed");
    expect(outcome(entry(1, "commands", { ok: true }))).toBe("passed");
    const open = ran(2, "npm test", { ok: null, duration_ms: null });
    expect(outcome(entry(1, "commands", { commands: [ran(1, "ls"), open] }))).toBe("running");
    expect(outcome(entry(1, "commands", { commands: [ran(1, "ls", { ok: null })] }))).toBe("");
  });

  it("adds up the lines of an edit's files that are known", () => {
    const file = { change: "update", old_path: null, diff: null, truncated: false };
    expect(
      counts([
        { ...file, path: "a", added: 3, removed: 1 },
        { ...file, path: "b", added: null, removed: null },
        { ...file, path: "c", added: 2, removed: 0 },
      ]),
    ).toEqual({ added: 5, removed: 1 });
    expect(counts([{ ...file, path: "b", added: null, removed: null }])).toBeNull();
  });
});

describe("liveLines", () => {
  const checklist = (agentId: string, steps: Checklist["steps"]): Checklist => ({
    agent_id: agentId,
    name: agentId,
    status: "running",
    steps,
    done: 0,
    total: steps.length,
    source: "agent",
  });

  it("says what each working agent does: a tool use that runs, else its step", () => {
    const record = [
      entry(1, "commands", {
        agent_id: "core-3f2a",
        commands: [ran(1, "npm ci"), ran(2, "npm test\n--watch", { ok: null, duration_ms: null })],
      }),
      entry(3, "edit", { agent_id: "ui-4b4b", edits: [{ path: "src/ui/Login.tsx" } as never] }),
      entry(4, "tool", { agent_id: "docs-5c5c", tool: "WebFetch" }),
      entry(5, "reply", { text: "thinking about it" }),
    ];
    const lists = [checklist("lead-1a2b", [{ text: "Plan the fix", state: "in_progress" }])];
    expect(
      liveLines(record, lists, ["core-3f2a", "ui-4b4b", "docs-5c5c", "lead-1a2b", "idle-6d6d"]),
    ).toEqual([
      { agentId: "core-3f2a", verb: "running", what: "npm test", step: null, where: null, entryId: null },
      { agentId: "ui-4b4b", verb: "editing", what: "Login.tsx", step: null, where: "src/ui/Login.tsx", entryId: 3 },
      { agentId: "docs-5c5c", verb: "using", what: "WebFetch", step: null, where: null, entryId: 4 },
      { agentId: "lead-1a2b", verb: null, what: "Plan the fix", step: { at: 1, of: 1 }, where: null, entryId: null },
      { agentId: "idle-6d6d", verb: null, what: null, step: null, where: null, entryId: null },
    ]);
  });

  it("does not take a tool use that ended for what runs now", () => {
    const record = [entry(1, "tool", { tool: "Read", ok: true, duration_ms: 3 })];
    expect(liveLines(record, [], ["lead-1a2b"])[0]).toMatchObject({ verb: null, what: null });
  });

  it("has the lead wait for the others at work, unless it does something itself", () => {
    const open = entry(1, "tool", { tool: "Read" });
    expect(waitsFor("lead-1a2b", liveLines([], [], ["lead-1a2b", "core-3f2a"]))).toEqual(["core-3f2a"]);
    expect(waitsFor("lead-1a2b", liveLines([], [], ["core-3f2a"]))).toEqual(["core-3f2a"]);
    expect(waitsFor("lead-1a2b", liveLines([open], [], ["lead-1a2b", "core-3f2a"]))).toEqual([]);
  });
});

describe("one agent, from the record", () => {
  const file = (path: string, added: number | null, removed: number | null) => ({
    path,
    change: "update",
    old_path: null,
    added,
    removed,
    diff: null,
    truncated: false,
  });

  it("adds up the lines of each file it changed, without edits that failed", () => {
    const record = [
      entry(1, "edit", { ok: true, edits: [file("a.ts", 3, 1), file("b.ts", null, null)] }),
      entry(2, "edit", { ok: true, edits: [file("a.ts", 2, 0)] }),
      entry(3, "edit", { ok: false, edits: [file("c.ts", 9, 9)] }),
      entry(4, "edit", { agent_id: "core-3f2a", ok: true, edits: [file("d.ts", 1, 1)] }),
    ];
    expect(filesOf(record, "lead-1a2b").map(({ path, added, removed }) => [path, added, removed])).toEqual([
      ["a.ts", 5, 1],
      ["b.ts", null, null],
    ]);
  });

  it("counts its messages with each other agent", () => {
    const record = [
      said(1, "lead-1a2b", "core-3f2a", "take the API"),
      said(2, "core-3f2a", "ui-4b4b", "this shape?"),
      said(3, "ui-4b4b", "core-3f2a", "yes"),
      said(4, "lead-1a2b", "ui-4b4b", "go on"),
    ];
    expect(talksOf(record, "core-3f2a")).toEqual([
      { with: "ui-4b4b", count: 2, only: false },
      { with: "lead-1a2b", count: 1, only: true },
    ]);
  });

  it("reads how many tests passed from a test run's output", () => {
    const test = (output: string, ok = true) => passedTests({ ...ran(1, "t", { output, ok }), kind: "test" });
    expect(test("test result: ok. 48 passed; 0 failed")).toBe(48);
    expect(test("Test Files  2 passed (2)\nTests  31 passed (31)")).toBe(31);
    expect(test("all good")).toBeNull();
    expect(test("1 passed, 2 failed", false)).toBeNull();
  });
});
