import { describe, expect, it } from "vitest";

import { asLiveState } from "../src/renderer/tasks/state";
import { agentTree, contextLabel, statusOf, waitingOnYou } from "../src/renderer/tasks/tree";
import { agent, live } from "./fixtures/live";

describe("agentTree", () => {
  it("lists each agent under its parent, depth first, in the state's order", () => {
    const agents = [
      agent("lead-1", { role: "lead" }),
      agent("w-1", { parent_id: "lead-1" }),
      agent("lead-2", { role: "lead" }),
      agent("t-1", { parent_id: "w-1" }),
      agent("w-2", { parent_id: "lead-1" }),
    ];
    expect(agentTree(agents, []).map((row) => [row.agent.id, row.depth])).toEqual([
      ["lead-1", 0],
      ["w-1", 1],
      ["t-1", 2],
      ["w-2", 1],
      ["lead-2", 0],
    ]);
  });

  it("makes an agent whose parent is elsewhere a root, and leaves out archived ones", () => {
    const agents = [
      agent("w-1", { parent_id: "orchestrator" }),
      agent("gone", { parent_id: "w-1" }),
      agent("w-2", { parent_id: "gone" }),
    ];
    expect(agentTree(agents, ["gone"]).map((row) => [row.agent.id, row.depth])).toEqual([
      ["w-1", 0],
      ["w-2", 0],
    ]);
  });

  it("survives a parent cycle", () => {
    const agents = [agent("a", { parent_id: "b" }), agent("b", { parent_id: "a" })];
    expect(agentTree(agents, []).map((row) => row.agent.id).sort()).toEqual(["a", "b"]);
  });
});

describe("waitingOnYou", () => {
  it("is the agents with an open decision", () => {
    const state = live([], {
      decisions: [
        { id: 1, agent_id: "w-1", state: "open" },
        { id: 2, agent_id: "w-2", state: "answered" },
        { id: 3, agent_id: "w-3" },
      ],
    });
    expect([...waitingOnYou(state)].sort()).toEqual(["w-1", "w-3"]);
  });
});

describe("statusOf", () => {
  it("is idle for a finished agent whose agents still work", () => {
    expect(statusOf(agent("a", { status: "done", children_running: 2 }))).toBe("idle");
    expect(statusOf(agent("a", { status: "failed", children_running: 2 }))).toBe("failed");
    expect(statusOf(agent("a", { status: "running" }))).toBe("running");
  });
});

describe("contextLabel", () => {
  it("shows the fill, or compacted, or nothing", () => {
    expect(contextLabel(null)).toBeNull();
    expect(
      contextLabel({ tokens: 48_000, window: 200_000, percent: 24, compacted: false }),
    ).toBe("ctx 24% · 48k of 200k");
    expect(contextLabel({ tokens: null, window: 200_000, percent: null, compacted: true })).toBe(
      "compacted",
    );
    expect(contextLabel({ tokens: 900, window: null, percent: null, compacted: false })).toBe(
      "ctx 900 tokens",
    );
  });
});

describe("asLiveState", () => {
  it("takes a state with projects, and fills what an older service leaves out", () => {
    const state = asLiveState({ projects: [] });
    expect(state).toEqual({
      projects: [],
      archived: [],
      decisions: [],
      providers: [],
      servers: [],
    });
  });

  it("refuses anything else", () => {
    expect(asLiveState(null)).toBeNull();
    expect(asLiveState({ projects: "no" })).toBeNull();
  });
});
