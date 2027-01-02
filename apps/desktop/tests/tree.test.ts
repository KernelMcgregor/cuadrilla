import { describe, expect, it } from "vitest";

import { asLiveState } from "../src/renderer/tasks/state";
import { contextLabel, statusOf, waitingOnYou } from "../src/renderer/tasks/tree";
import { agent, live } from "./fixtures/live";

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
      ready: [],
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
