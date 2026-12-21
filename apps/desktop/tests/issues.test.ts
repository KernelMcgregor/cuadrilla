import { describe, expect, it } from "vitest";

import type { PullSummary } from "../src/main/forge";
import type { IssueSummary } from "../src/main/issues";
import {
  filterRows,
  groupRows,
  isAgentReady,
  type IssueRow,
  rowsOf,
} from "../src/renderer/issues/issues";
import { taskName } from "../src/main/task";
import { agent } from "./fixtures/live";

function issue(number: number, fields: Partial<IssueSummary> = {}): IssueSummary {
  return {
    key: String(number),
    title: `Issue ${number}`,
    url: `https://github.com/my-org/my-app/issues/${number}`,
    labels: [],
    assignees: [],
    milestone: null,
    blockedBy: [],
    ...fields,
  };
}

const pull = (number: number, branch: string): PullSummary => ({
  branch,
  number,
  title: `Change ${number}`,
  url: `https://github.com/my-org/my-app/pull/${number}`,
  draft: false,
  checks: "passed",
  unresolved: 0,
});

describe("rowsOf", () => {
  it("finds an issue's task by the lead's name, and its pull request by the task's branch", () => {
    const lead = agent("issue-12-1a2b", { name: taskName("12"), role: "lead" });
    const worker = agent("issue-14-3c4d", { name: "issue-14", parent_id: "other-lead" });
    const rows = rowsOf([issue(12), issue(14)], [lead, worker], [pull(7, "orch/issue-12-1a2b")]);
    expect(rows.map((r) => [Number(r.issue.key), r.task?.id ?? null, r.pull?.number ?? null])).toEqual([
      [12, "issue-12-1a2b", 7],
      // Only a lead is an issue's task: a worker of that name is part of another one.
      [14, null, null],
    ]);
  });

  it("takes the newest task when an issue was assigned more than once", () => {
    const first = agent("issue-12-1a2b", { name: "issue-12" });
    const second = agent("issue-12-5e6f", { name: "issue-12" });
    expect(rowsOf([issue(12)], [first, second], [])[0].task?.id).toBe("issue-12-5e6f");
  });
});

describe("isAgentReady", () => {
  const row = (fields: Partial<IssueSummary>, task = false): IssueRow => ({
    issue: issue(1, fields),
    task: task ? agent("issue-1-1a2b", { name: "issue-1" }) : null,
    pull: null,
  });

  it("is ready when open, unblocked, with no task and no label that stops an agent", () => {
    expect(isAgentReady(row({ labels: ["bug"] }))).toBe(true);
    expect(isAgentReady(row({ labels: ["epic"] }))).toBe(false);
    expect(isAgentReady(row({ labels: ["needs owner"] }))).toBe(false);
    expect(isAgentReady(row({ blockedBy: ["3"] }))).toBe(false);
    expect(isAgentReady(row({}, true))).toBe(false);
  });

  it("isn't ready while its blockers are unknown", () => {
    expect(isAgentReady(row({ blockedBy: null }))).toBe(false);
  });
});

describe("filterRows", () => {
  const rows = rowsOf(
    [
      issue(1, { assignees: ["dev-one"] }),
      issue(2, { assignees: ["dev-two"], blockedBy: ["1"] }),
      issue(3, { labels: ["needs owner"] }),
      issue(4, { blockedBy: null }),
    ],
    [],
    [],
  );
  const numbers = (kept: IssueRow[]) => kept.map((r) => Number(r.issue.key));
  const none = { mine: false, ready: false, unblocked: false };

  it("keeps every issue with no filter on", () => {
    expect(numbers(filterRows(rows, none, "dev-one"))).toEqual([1, 2, 3, 4]);
  });

  it("keeps the issues assigned to the signed-in user", () => {
    expect(numbers(filterRows(rows, { ...none, mine: true }, "dev-one"))).toEqual([1]);
    expect(numbers(filterRows(rows, { ...none, mine: true }, null))).toEqual([]);
  });

  it("keeps the agent-ready issues, and the ones not known to be blocked", () => {
    expect(numbers(filterRows(rows, { ...none, ready: true }, null))).toEqual([1]);
    expect(numbers(filterRows(rows, { ...none, unblocked: true }, null))).toEqual([1, 3, 4]);
  });
});

describe("groupRows", () => {
  const rows = rowsOf(
    [
      issue(1, { milestone: "v2.0", labels: ["bug", "ui"] }),
      issue(2, { milestone: null, labels: [] }),
      issue(3, { milestone: "v1.0", labels: ["bug"] }),
    ],
    [],
    [],
  );
  const shape = (groups: ReturnType<typeof groupRows>) =>
    groups.map((g) => [g.name, g.rows.map((r) => Number(r.issue.key))]);

  it("groups by milestone, with the issues that have none last", () => {
    expect(shape(groupRows(rows, "milestone"))).toEqual([
      ["v1.0", [3]],
      ["v2.0", [1]],
      ["No milestone", [2]],
    ]);
  });

  it("groups by label, an issue under each of its labels", () => {
    expect(shape(groupRows(rows, "label"))).toEqual([
      ["bug", [1, 3]],
      ["ui", [1]],
      ["No label", [2]],
    ]);
  });
});
