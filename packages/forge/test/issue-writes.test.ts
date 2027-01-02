// What a lead's `issue_action` does in each source (ADR 0043), against recorded answers of each host
// and against files for cuadrilla's own issues.

import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  ForgeAuthError,
  GitHubIssueTracker,
  GitLabIssues,
  type IssueChange,
  LinearIssueTracker,
  LocalIssueTracker,
  TrackerError,
  TrackerUnreachableError,
} from "../src/index.js";
import { type FakeFetch, fakeFetch, type Recording } from "./fake-fetch.js";

const AT = "2026-11-02T09:15:00Z";
let fake: FakeFetch | undefined;

afterEach(() => {
  fake?.assertAllUsed();
  fake = undefined;
});

describe("GitHub", () => {
  const ISSUES = "/repos/my-org/my-app/issues";
  const raw = (number: number, more: object = {}) => ({
    id: number + 1000,
    number,
    title: `Issue ${number}`,
    body: null,
    state: "open",
    labels: [{ name: "bug" }, { name: "P1" }],
    assignees: [],
    milestone: null,
    user: null,
    created_at: AT,
    updated_at: AT,
    html_url: `https://github.com/my-org/my-app/issues/${number}`,
    ...more,
  });
  const tracker = (recordings: Recording[]) => {
    fake = fakeFetch("https://api.github.com", recordings);
    return new GitHubIssueTracker({
      token: "placeholder-token",
      fetch: fake.fetch,
      repo: { owner: "my-org", name: "my-app" },
    });
  };

  it("says whether the repository is public, has issues, and its labels", async () => {
    const repo = { method: "GET", path: "/repos/my-org/my-app", response: { private: false, has_issues: false } };
    const labels = {
      method: "GET",
      path: "/repos/my-org/my-app/labels",
      query: { per_page: "100" },
      response: [{ name: "bug" }],
    };
    expect(await tracker([repo, labels]).about()).toEqual({ public: true, enabled: false, labels: ["bug"] });
  });

  it("changes only what it is given, and keeps the other labels", async () => {
    const github = tracker([
      { method: "GET", path: `${ISSUES}/12`, response: raw(12) },
      { method: "PATCH", path: `${ISSUES}/12`, response: raw(12, { title: "Now", state: "closed" }) },
    ]);
    const change: IssueChange = { title: "Now", addLabels: ["ui", "BUG"], removeLabels: ["p1"], state: "closed" };
    const issue = await github.update("12", change);
    expect([issue.title, issue.status]).toEqual(["Now", "Closed"]);
    expect(fake!.requests[1]!.body).toEqual({ title: "Now", labels: ["bug", "ui"], state: "closed" });
  });

  it("links issues by their ID", async () => {
    const github = tracker([
      { method: "GET", path: `${ISSUES}/13`, response: raw(13) },
      { method: "POST", path: `${ISSUES}/12/sub_issues`, body: { sub_issue_id: 1013 }, response: raw(12) },
      { method: "GET", path: `${ISSUES}/12`, response: raw(12) },
      { method: "POST", path: `${ISSUES}/13/dependencies/blocked_by`, body: { issue_id: 1012 }, response: raw(13) },
    ]);
    expect(await github.addSubIssue("12", "13")).toBe(true);
    expect(await github.addBlocker("13", "12")).toBe(true);
  });
});

describe("Linear", () => {
  const API = "https://api.linear.app/graphql";
  const raw = (identifier: string, state = { name: "Todo", type: "unstarted" }) => ({
    identifier,
    title: "Issue",
    description: null,
    url: `https://linear.app/my-team/issue/${identifier}`,
    createdAt: AT,
    updatedAt: AT,
    team: { key: "ENG" },
    state,
    assignee: null,
    labels: { nodes: [] },
    projectMilestone: null,
    parent: null,
    children: { nodes: [] },
    attachments: { nodes: [] },
  });
  const states = [
    { id: "s-canceled", name: "Canceled", type: "canceled", position: 0 },
    { id: "s-done", name: "Done", type: "completed", position: 1 },
    { id: "s-todo", name: "Todo", type: "unstarted", position: 1 },
    { id: "s-backlog", name: "Backlog", type: "backlog", position: 0 },
  ];
  const ask = (operation: string, data: unknown, body?: unknown): Recording => ({
    method: "POST",
    path: "",
    operation,
    ...(body !== undefined && { body }),
    response: { data },
  });
  const team = ask("TeamStates", { teams: { nodes: [{ id: "team-1", states: { nodes: states } }] } });
  const labels = ask("TeamLabels", { issueLabels: { nodes: [{ id: "l-bug", name: "Bug" }, { id: "l-ui", name: "UI" }] } });
  const tracker = (recordings: Recording[]) => {
    fake = fakeFetch(API, recordings);
    return new LinearIssueTracker({ token: "lin_api_placeholderKey", team: "ENG", fetch: fake.fetch });
  };
  const changed = (input: object, issue = raw("ENG-1")) =>
    ask("UpdateIssue", { issueUpdate: { issue } }, { variables: { id: "ENG-1", input } });

  it("is never public, and has the team's labels", async () => {
    expect(await tracker([team, labels]).about()).toEqual({ public: false, enabled: true, labels: ["Bug", "UI"] });
  });

  it("edits, and adds and removes labels without touching the others", async () => {
    const input = { title: "Now", description: "Why", addedLabelIds: ["l-ui"], removedLabelIds: ["l-bug"] };
    const linear = tracker([team, labels, labels, changed(input)]);
    await linear.update("ENG-1", { title: "Now", body: "Why", addLabels: ["ui"], removeLabels: ["bug"] });
  });

  it("closes as done, never as canceled, and opens again as to do", async () => {
    const done = raw("ENG-1", { name: "Done", type: "completed" });
    const linear = tracker([team, changed({ stateId: "s-done" }, done), team, changed({ stateId: "s-todo" })]);
    expect((await linear.update("ENG-1", { state: "closed" })).state).toBe("closed");
    expect((await linear.update("ENG-1", { state: "open" })).state).toBe("open");
  });

  it("puts an issue under another and says what blocks it", async () => {
    const id = (key: string) => ask("IssueId", { issue: { id: `id-${key}` } }, { variables: { id: key } });
    const linear = tracker([
      id("ENG-9"),
      changed({ parentId: "id-ENG-9" }),
      id("ENG-2"),
      id("ENG-1"),
      ask(
        "CreateRelation",
        { issueRelationCreate: { success: true } },
        { variables: { input: { type: "blocks", issueId: "id-ENG-2", relatedIssueId: "id-ENG-1" } } },
      ),
    ]);
    expect(await linear.addSubIssue("ENG-9", "ENG-1")).toBe(true);
    expect(await linear.addBlocker("ENG-1", "ENG-2")).toBe(true);
  });
});

describe("GitLab", () => {
  const PROJECT = "/projects/my-org%2Fteam%2Fmy-app";
  const raw = (iid: number, more: object = {}) => ({
    iid,
    title: `Issue ${iid}`,
    description: "Text",
    state: "opened",
    author: { id: 1, username: "dev-one" },
    labels: [{ name: "bug" }],
    assignees: [],
    created_at: AT,
    updated_at: AT,
    web_url: `https://gitlab.com/my-org/team/my-app/-/issues/${iid}`,
    ...more,
  });
  const issues = (recordings: Recording[]) => {
    fake = fakeFetch("https://gitlab.com/api/v4", recordings);
    return new GitLabIssues({
      token: "placeholder-token",
      fetch: fake.fetch,
      repo: { owner: "my-org/team", name: "my-app" },
    });
  };
  const labels = {
    method: "GET",
    path: `${PROJECT}/labels`,
    query: { per_page: "100", page: "1" },
    response: [{ name: "bug" }],
  };

  it.each([
    [{ visibility: "public", issues_access_level: "enabled" }, true, true],
    [{ visibility: "public", issues_access_level: "private" }, false, true],
    [{ visibility: "internal", issues_access_level: "disabled" }, false, false],
    [{ visibility: "private", issues_enabled: false }, false, false],
  ])("says who reads the issues of %j", async (project, open, enabled) => {
    const gitlab = issues([{ method: "GET", path: PROJECT, response: project }, labels]);
    expect(await gitlab.about()).toEqual({ public: open, enabled, labels: ["bug"] });
  });

  it("files, changes and closes an issue", async () => {
    const gitlab = issues([
      {
        method: "POST",
        path: `${PROJECT}/issues`,
        body: { title: "New", description: "Why", labels: "bug,ui" },
        response: raw(3, { title: "New" }),
      },
      {
        method: "PUT",
        path: `${PROJECT}/issues/3`,
        body: { title: "Now", add_labels: "ui", remove_labels: "bug" },
        response: raw(3),
      },
      { method: "PUT", path: `${PROJECT}/issues/3`, body: { state_event: "close" }, response: raw(3, { state: "closed" }) },
    ]);
    const made = await gitlab.create({ title: "New", body: "Why", labels: ["bug", "ui"] });
    expect(made).toMatchObject({ key: "3", title: "New", body: "Text", state: "open", status: "Open", labels: ["bug"] });
    await gitlab.update("3", { title: "Now", addLabels: ["ui"], removeLabels: ["bug"] });
    expect((await gitlab.update("3", { state: "closed" })).status).toBe("Closed");
  });

  it("has no sub-issues, and says so when the plan has no blockers", async () => {
    const link = { method: "POST", path: `${PROJECT}/issues/3/links`, body: { target_issue_iid: 2 } };
    const project = { method: "GET", path: PROJECT, response: { id: 7 } };
    const gitlab = issues([project, { ...link, status: 403, response: { message: "placeholder" } }, project, link]);
    expect(await gitlab.addSubIssue()).toBe(false);
    expect(await gitlab.addBlocker("3", "2")).toBe(false);
    expect(await gitlab.addBlocker("3", "2")).toBe(true);
  });

  it("fails in its own words", async () => {
    const answer = (status: number) =>
      issues([{ method: "GET", path: `${PROJECT}/issues/3`, status, response: { message: "placeholder" } }]).get("3");
    await expect(answer(404)).rejects.toThrow("GitLab has nothing there: couldn't read #3.");
    await expect(answer(401)).rejects.toThrow(ForgeAuthError);
    await expect(answer(502)).rejects.toThrow(TrackerUnreachableError);
    await expect(issues([]).get("../3")).rejects.toThrow(TrackerError);
  });
});

describe("cuadrilla's own issues", () => {
  let project: string;
  afterEach(() => rm(project, { recursive: true, force: true }));

  const file = async (key: string) => {
    const folder = join(project, ".agents", "issues");
    const name = (await readdir(folder)).find((each) => each.startsWith(`${key}-`))!;
    return readFile(join(folder, name), "utf8");
  };

  it("edits, closes and reopens an issue, and keeps its comments", async () => {
    project = await mkdtemp(join(tmpdir(), "issue-writes-"));
    const local = new LocalIssueTracker({ project });
    await local.create({ title: "One", body: "Old", labels: ["bug"] });
    await local.comment("T-1", "Seen");

    const change = { title: "Now", body: "New\n<!-- comment {} -->", addLabels: ["ui"], removeLabels: ["bug"] };
    expect(await local.update("T-1", change)).toMatchObject({ title: "Now", labels: ["ui"], status: "Backlog" });
    expect((await local.comments("T-1")).map(({ body }) => body)).toEqual(["Seen"]);
    expect((await local.get("T-1")).body).toBe("New\n&lt;!-- comment {} -->");

    expect((await local.update("T-1", { state: "closed" })).status).toBe("Done");
    expect((await local.update("T-1", { state: "open" })).status).toBe("Backlog");
    await local.setStatus("T-1", "In review");
    expect((await local.update("T-1", { state: "open" })).status).toBe("In review"); // open already
    await expect(local.update("T-1", { title: " " })).rejects.toThrow("An issue needs a title.");
  });

  it("writes the epic and the blockers in the files", async () => {
    project = await mkdtemp(join(tmpdir(), "issue-writes-"));
    const local = new LocalIssueTracker({ project });
    for (const title of ["Epic", "First", "Second"]) await local.create({ title });
    await local.addSubIssue("T-1", "T-2");
    await local.addBlocker("T-3", "T-2");
    await local.addBlocker("T-3", "T-2");
    expect((await local.get("T-1")).subIssues).toEqual({ total: 1, closed: 0 });
    expect(await file("T-3")).toContain("blocked_by: [ T-2 ]");
    await expect(local.addBlocker("T-3", "T-9")).rejects.toThrow("There is no local issue T-9.");
  });
});
