import { describe, expect, it } from "vitest";

import { asOutcome, checksSaid, drawnSaid, round, stillOpen, type Outcome } from "../src/renderer/chat/outcome";
import { entry, ran } from "./fixtures/record";

const checks = (...given: [name: string, text: string, state: string][]) => ({
  ...{ id: 1, state: "passed", attempt: 1, tries: 3 },
  checks: given.map(([name, text, state]) => ({ name, text, state })),
});
const outcome = (fields: Record<string, unknown> = {}): Outcome =>
  asOutcome({ said: "", ended: "done", repos: [], checks: null, tests: null, next: null, ...fields }) as Outcome;
const words = (fields: Record<string, unknown>, record = [] as ReturnType<typeof entry>[]) =>
  checksSaid(outcome(fields), record).map(({ text, tone }) => [text, tone]);

describe("the outcome of a chat", () => {
  it("is none from an older agentd", () => {
    expect(asOutcome({ error: "not found" })).toBeNull();
    expect(asOutcome(null)).toBeNull();
  });

  it("says which checks passed, failed and did not run", () => {
    const test = { ...ran(2, "uv run pytest -q", { output: "54 passed in 2s" }), kind: "test" };
    const record = [entry(2, "commands", { commands: [test] })];
    const given = {
      tests: { command: "uv run pytest -q", ok: true },
      checks: checks(
        ["command", "pytest", "passed"],
        ["command", "pnpm lint", "passed"],
        ["command", "pnpm build", "failed"],
        ["review", "", "passed"],
        ["preview", "", "unchecked"],
        ["owner", "", "waiting"],
      ),
      next: "test",
    };
    expect(words(given, record)).toEqual([
      ["tests pass (54)", "good"],
      ["lint passes", "good"],
      ["build fails", "bad"],
      ["the reviewer approves", "good"],
      ["Preview without errors did not run", "waits"],
      ["not tested in the Preview yet", "waits"],
    ]);
  });

  it("says that tests fail, and that nothing ran", () => {
    expect(words({ tests: { command: "pytest", ok: false } })).toEqual([["tests fail", "bad"]]);
    expect(words({})).toEqual([["none ran", undefined]]);
  });

  it("says what the drawing of what changed has", () => {
    expect(outcome().diagram).toBeNull();
    const drawn = (diagram: unknown) => drawnSaid(outcome({ diagram }).diagram!);
    expect(drawn({ added: 2, modified: 1, removed: 0 })).toBe("2 new, 1 changed");
    expect(drawn({ removed: 1 })).toBe("1 removed");
    expect(drawn({})).toBe("no part changed");
  });

  it("has what each agent's last answer leaves open", () => {
    const answer = (open: unknown) => ({ answer: { data: { open }, said: "" } });
    const record = [
      entry(1, "reply", { agent_id: "a", ...answer(["old"]) }),
      entry(2, "reply", { agent_id: "a", ...answer(["No paging yet", " "]) }),
      entry(3, "reply", { agent_id: "b", ...answer("Ask about dates") }),
      entry(4, "reply", { agent_id: "c", ...answer([]) }),
    ];
    expect(stillOpen(record)).toEqual([
      { text: "No paging yet", agentId: "a" },
      { text: "Ask about dates", agentId: "b" },
    ]);
  });

  it("times the work since your last message", () => {
    const record = [entry(1, "message"), entry(2, "reply"), entry(3, "message"), entry(9, "reply")];
    expect(round(record, false)).toEqual([record[2].ts, record[3].ts]);
    expect(round(record.slice(1, 2), true)).toBeNull();
    expect(round([entry(1, "message")], false)).toBeNull();
  });
});
