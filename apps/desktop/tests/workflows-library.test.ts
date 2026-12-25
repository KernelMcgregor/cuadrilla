import { describe, expect, it } from "vitest";

import {
  copyName,
  countSources,
  listed,
  stepLabels,
  summary,
  usedIn,
  workflowTitle,
} from "../src/renderer/workflows/library";
import type { WorkflowRow } from "../src/renderer/workflows/workflows";

const labels = (data: Record<string, unknown>) => stepLabels(data).map((step) => step.label);

describe("stepLabels", () => {
  it("names each step, a gate as yours, a parallel block by its size, and the end", () => {
    expect(
      labels({
        steps: [
          { id: "spec", agent: { role: "spec-writer" } },
          { id: "approve-spec", gate: { ask: "Approve the spec?" } },
          {
            id: "try",
            parallel: { steps: [{ id: "a", agent: {} }, { id: "b", agent: {} }, { id: "c" }] },
          },
          { id: "route", branch: { cases: [] } },
          {
            id: "approve",
            agent: { role: "approver" },
            loop: { back_to: "try", until: { step: "approve", result: "approved" }, max_rounds: 2 },
          },
        ],
        end: { action: "merge", when: ["checks_pass"], otherwise: "ask" },
      }),
    ).toEqual(["Spec", "You approve", "3 × Try", "Route", "Approve", "Merge or ask"]);
  });

  it("shows a loop until a check passes as a repeat", () => {
    const loop = { back_to: "build", until: "checks_pass", max_rounds: 8 };
    expect(
      labels({
        steps: [{ id: "build", agent: {} }, { id: "test", agent: {}, loop }],
        end: { action: "none" },
      }),
    ).toEqual(["Build", "Test", "repeat"]);
  });

  it("leaves out an end that does nothing", () => {
    expect(labels({ steps: [{ id: "explore", agent: {} }], end: { action: "none" } })).toEqual([
      "Explore",
    ]);
    expect(labels({ steps: [{ id: "x", agent: {} }], end: { action: "report" } })).toEqual([
      "X",
      "Report",
    ]);
  });

  it("reads a file without steps as one team: plan, build, review, pull request", () => {
    expect(
      labels({
        gates: { plan: true },
        review: { reviewer: "reviewer" },
        finish: { pr: true },
      }),
    ).toEqual(["Plan", "You approve", "Build", "Review", "PR"]);
    expect(labels({ roles: { lead: {} } })).toEqual(["Build"]);
  });
});

describe("a card's words", () => {
  it("reads a file name as people do", () => {
    expect(["spec-build-approve", "review-pr", "loop-until-green"].map(workflowTitle)).toEqual([
      "Spec, build, approve",
      "Review a PR",
      "Loop until green",
    ]);
  });

  it("says a description's first paragraph", () => {
    expect(summary("One agent. No plan.\nUse it for small issues.")).toBe("One agent. No plan.");
  });

  it("lists the default first, then the repo's, yours and the built-in ones", () => {
    const rows = [
      { name: "budget", origin: "built-in" as const },
      { name: "default", origin: "built-in" as const },
      { name: "mine", origin: "user" as const },
      { name: "ours", origin: "repo" as const },
    ];
    const names = (source: "all" | "built-in") =>
      listed(rows, source, "default").map((row) => row.name);
    expect(names("all")).toEqual(["default", "ours", "mine", "budget"]);
    expect(names("built-in")).toEqual(["default", "budget"]);
  });
});

describe("copyName", () => {
  it("finds a name no workflow has", () => {
    expect(copyName("fast", ["fast"])).toBe("fast-copy");
    expect(copyName("fast", ["fast", "fast-copy", "fast-copy-2"])).toBe("fast-copy-3");
  });
});

describe("countSources and usedIn", () => {
  it("counts by origin and says how often a workflow was used", () => {
    const rows = (["built-in", "built-in", "repo", "user"] as const).map(
      (origin, n) => ({ name: `w${n}`, origin }) as WorkflowRow,
    );
    expect(countSources(rows)).toEqual({ all: 4, "built-in": 2, repo: 1, user: 1 });
    expect([0, 1, 5].map(usedIn)).toEqual(["Not used yet", "Used in 1 chat", "Used in 5 chats"]);
  });
});
