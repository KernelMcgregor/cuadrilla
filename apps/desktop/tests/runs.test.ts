import { describe, expect, it } from "vitest";

import type { ProviderView } from "../src/renderer/tasks/state";
import { agentOf, asChatRun, asRuns, outcomeOf, took } from "../src/renderer/workflows/runs";
import { runRow, workflowRun } from "./fixtures/run";

describe("the run view's replies", () => {
  it("reads a chat's run, and none from a chat without one or an odd reply", () => {
    const run = workflowRun();
    expect(asChatRun({ run })).toEqual(run);
    expect(asChatRun({ run: null })).toBeNull();
    expect(asChatRun({ error: "unknown chat" })).toBeNull();
    expect(asChatRun(null)).toBeNull();
  });

  it("keeps the steps and rows that have ids, and a cost of 0 for none", () => {
    const raw = { ...workflowRun(), cost_usd: undefined, steps: [{ id: "spec" }, 3], rows: [{}] };
    const run = asChatRun({ run: raw });
    expect(run?.steps).toEqual([{ id: "spec" }]);
    expect(run?.rows).toEqual([]);
    expect(run?.cost_usd).toBe(0);
  });

  it("reads a workflow's runs", () => {
    expect(asRuns({ runs: [workflowRun(), { id: "x" }] })).toHaveLength(1);
    expect(asRuns({})).toBeNull();
  });
});

describe("a row in words", () => {
  it("says how long it took", () => {
    expect(took("2026-12-20T10:00:00Z", "2026-12-20T10:00:45Z")).toBe("45 s");
    expect(took("2026-12-20T10:00:00Z", "2026-12-20T10:12:10Z")).toBe("12 min");
    expect(took("2026-12-20T10:00:00Z", "2026-12-20T12:05:00Z")).toBe("2 h 5 min");
    expect(took("2026-12-20T10:00:00Z", "2026-12-20T11:00:00Z")).toBe("1 h");
    expect(took("2026-12-20T10:00:00Z", null, Date.parse("2026-12-20T10:03:00Z"))).toBe("3 min");
    expect(took("never", null)).toBe("");
  });

  it("says what it came to", () => {
    expect(outcomeOf(runRow())).toBe("done");
    expect(outcomeOf(runRow({ result: "approved" }))).toBe("done: approved");
    expect(outcomeOf(runRow({ outcome: "sent_back", note: "add a test" }))).toBe(
      "done: sent back (add a test)",
    );
    expect(outcomeOf(runRow({ result: "changes_needed_again" }))).toBe("done: changes needed again");
    expect(outcomeOf(runRow({ status: "waiting", why: "your approval", note: "old" }))).toBe(
      "waiting (your approval)",
    );
  });

  it("says who ran it", () => {
    const codex = { name: "codex", label: "Codex" } as ProviderView;
    expect(agentOf(runRow().agent, [])).toBe("lead · Opus");
    expect(agentOf({ role: "spec-writer", program: "claude", model: "claude-opus-5-5" }, [])).toBe(
      "spec writer · Opus 5.5",
    );
    // On its program's own model.
    expect(agentOf({ role: "reviewer", program: "codex", model: null }, [codex])).toBe("reviewer · Codex");
    expect(agentOf(null, [])).toBe("");
  });
});
