import { describe, expect, it } from "vitest";

import { branchRows, FAR_BEHIND, headsByCommit, toEntries } from "../src/renderer/graph/overlay";
import { graph } from "./fixtures/graph";
import { agent } from "./fixtures/live";

describe("branchRows", () => {
  it("puts each agent on the branch it works on, leaving archived agents out", () => {
    const lead = agent("lead-1a2b", { branch: "orch/lead-1a2b", role: "lead" });
    const worker = agent("worker-3c4d", { branch: "orch/lead-1a2b", parent_id: "lead-1a2b" });
    const gone = agent("old-5e6f", { branch: "fix/typo" });
    const elsewhere = agent("other-7a8b", { branch: "orch/other-7a8b" });
    const rows = branchRows(graph(), [lead, worker, gone, elsewhere], ["old-5e6f"]);
    expect(rows.map((row) => [row.branch.name, row.agents.map((a) => a.id)])).toEqual([
      ["main", []],
      ["fix/typo", []],
      ["orch/lead-1a2b", ["lead-1a2b", "worker-3c4d"]],
      ["task/m5-git", []],
    ]);
  });

  it("flags a task branch that is far behind the base, and only a task branch", () => {
    const far = graph();
    far.branches[3] = { ...far.branches[3], behind: FAR_BEHIND + 1 };
    far.branches[1] = { ...far.branches[1], behind: FAR_BEHIND + 5 };
    const rows = branchRows(far, [], []);
    expect(rows.filter((row) => row.farBehind).map((row) => row.branch.name)).toEqual([
      "task/m5-git",
    ]);
    // At the limit is not yet far.
    const near = graph();
    near.branches[3] = { ...near.branches[3], behind: FAR_BEHIND };
    expect(branchRows(near, [], []).some((row) => row.farBehind)).toBe(false);
  });

  it("flags nothing without counts", () => {
    const unknown = graph();
    unknown.branches = unknown.branches.map((b) => ({ ...b, ahead: null, behind: null }));
    expect(branchRows(unknown, [], []).some((row) => row.farBehind)).toBe(false);
  });
});

describe("headsByCommit", () => {
  it("gives the rows whose head is each commit", () => {
    const rows = branchRows(graph(), [], []);
    const heads = headsByCommit(rows);
    expect(heads.get("t2")?.map((row) => row.branch.name)).toEqual(["task/m5-git"]);
    expect(heads.get("c6")?.map((row) => row.branch.name)).toEqual(["main"]);
    expect(heads.has("c5")).toBe(false);
  });
});

describe("toEntries", () => {
  it("gives react-git-log its entries", () => {
    const [first] = toEntries(graph());
    expect(first).toEqual({
      hash: "l1",
      parents: ["t2"],
      branch: "orch/lead-1a2b",
      message: "l1 work",
      committerDate: "2026-01-01T12:00:00Z",
      author: { name: "Dev" },
    });
  });
});
