// The Issues view's rows: every source's issues with their chats, the newest change first, and
// the filters.

import { describe, expect, it } from "vitest";

import type { IssueLink, ListedIssue } from "../src/main/trackers";
import { filterRows, rowsOf, workflowFor } from "../src/renderer/issues/issues";

function issue(key: string, fields: Partial<ListedIssue> = {}): ListedIssue {
  return {
    key,
    title: `Issue ${key}`,
    body: "",
    state: "open",
    status: null,
    labels: [],
    assignees: [],
    milestone: null,
    parent: null,
    subIssues: null,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    url: null,
    source: "github",
    pending: false,
    ...fields,
  };
}

const link = (source: IssueLink["source"], key: string, chat: string): IssueLink => ({
  source,
  key,
  url: null,
  chat,
});

const keys = (rows: { issue: ListedIssue }[]) =>
  rows.map(({ issue }) => `${issue.source}:${issue.key}`);

describe("rowsOf", () => {
  it("lists every source's issues, the last changed first", () => {
    const rows = rowsOf(
      [
        issue("12", { updatedAt: "2026-12-02T00:00:00Z" }),
        issue("T-1", { source: "local", updatedAt: "2026-12-05T00:00:00Z" }),
        issue("ENG-3", { source: "linear", updatedAt: "2026-12-03T00:00:00Z" }),
      ],
      [],
    );
    expect(keys(rows)).toEqual(["local:T-1", "linear:ENG-3", "github:12"]);
  });

  it("gives each issue the chats linked to it, by source and key", () => {
    const rows = rowsOf(
      [issue("12"), issue("12", { source: "local" })],
      [link("github", "12", "a"), link("github", "12", "b"), link("linear", "12", "c")],
    );
    expect(rows.map((row) => row.chats)).toEqual([["a", "b"], []]);
  });

  it("counts a chat linked to the GitHub twin of a Linear issue", () => {
    const linear = issue("ENG-3", {
      source: "linear",
      also: [{ source: "github", key: "12", url: null }],
    });
    const [row] = rowsOf([linear], [link("github", "12", "a"), link("linear", "ENG-3", "a")]);
    expect(row!.chats).toEqual(["a"]);
  });
});

describe("filterRows", () => {
  const rows = rowsOf(
    [
      issue("1"),
      issue("2", { state: "closed" }),
      issue("T-3", { source: "local" }),
      issue("4", { state: "closed" }),
    ],
    [link("github", "4", "a"), link("local", "T-3", "b")],
  );

  it("shows the open, the closed, or those with a chat whatever their state", () => {
    expect(keys(filterRows(rows, "open", []))).toEqual(["github:1", "local:T-3"]);
    expect(keys(filterRows(rows, "closed", []))).toEqual(["github:2", "github:4"]);
    expect(keys(filterRows(rows, "chat", []))).toEqual(["local:T-3", "github:4"]);
  });

  it("shows the open issues assigned to you, as each source names you", () => {
    const mine = rowsOf(
      [
        issue("1", { assignees: ["Dev-One"] }),
        issue("2", { assignees: ["dev-one"], state: "closed" }),
        issue("3", { assignees: ["Dev One"] }),
        issue("ENG-4", { source: "linear", assignees: ["Dev One"] }),
        issue("ENG-5", { source: "linear", assignees: ["dev-one"] }),
        issue("T-6", { source: "local", assignees: ["dev-one"] }),
      ],
      [],
    );
    const me = { github: "dev-one", linear: "Dev One", local: null };
    expect(keys(filterRows(mine, "mine", [], me))).toEqual(["github:1", "linear:ENG-4"]);
    expect(keys(filterRows(mine, "mine", ["linear"], me))).toEqual(["github:1"]);
    // Signed in nowhere: nothing is yours.
    expect(filterRows(mine, "mine", [])).toEqual([]);
  });

  it("leaves out the sources whose tick is off", () => {
    expect(keys(filterRows(rows, "open", ["github"]))).toEqual(["local:T-3"]);
    expect(keys(filterRows(rows, "chat", ["local"]))).toEqual(["github:4"]);
  });
});

describe("workflowFor", () => {
  it("starts a bug with Debug, and anything else with the folder's workflow", () => {
    expect(workflowFor(issue("1", { labels: ["bug"] }))).toBe("debug");
    expect(workflowFor(issue("1", { labels: ["type: Bug"] }))).toBe("debug");
    expect(workflowFor(issue("1", { labels: ["kind/bug"] }))).toBe("debug");
    expect(workflowFor(issue("1", { labels: ["enhancement", "debugger"] }))).toBeNull();
    expect(
      workflowFor(issue("1", { labels: ["not-a-bug", "bug-bash", "bug: fixed"] })),
    ).toBeNull();
    expect(workflowFor(issue("1"))).toBeNull();
  });
});

describe("issues of several repositories", () => {
  const front = issue("12", { repo: "frontend", assignees: ["dev-one"] });
  const back = issue("12", { repo: "backend", assignees: ["dev-one"] });

  it("gives each its own chats", () => {
    const rows = rowsOf([front, back], [{ ...link("github", "12", "a"), repo: "backend" }]);
    expect(rows.map(({ issue, chats }) => [issue.repo, chats])).toEqual([
      ["frontend", []],
      ["backend", ["a"]],
    ]);
  });

  it("hides one's by its own tick, and knows you in each by its own answer", () => {
    const rows = rowsOf([front, back], []);
    const repos = (shown: typeof rows) => shown.map(({ issue }) => issue.repo);
    expect(repos(filterRows(rows, "open", ["github:frontend"]))).toEqual(["backend"]);
    const me = { "github:frontend": "dev-one", "github:backend": null };
    expect(repos(filterRows(rows, "mine", [], me))).toEqual(["frontend"]);
  });
});
