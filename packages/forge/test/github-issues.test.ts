import { afterEach, describe, expect, it } from "vitest";

import {
  ForgeAuthError,
  GitHubIssueTracker,
  TrackerError,
  TrackerRateLimitError,
  TrackerUnreachableError,
  UnknownStatusError,
} from "../src/index.js";
import { type FakeFetch, fakeFetch, loadRecordings } from "./fake-fetch.js";

const NOW = Date.parse("2026-11-01T12:00:00Z");
const RESET = 1793610000_000;
const STATUS = { projectId: "P_one", fieldId: "F_status" };

let fake: FakeFetch | undefined;

/** A tracker answered by one scenario of the fixtures; `status`: from the Project's field. */
function tracker(scenario: string, status = false): GitHubIssueTracker {
  fake = fakeFetch(
    "https://api.github.com",
    loadRecordings(new URL("fixtures/github/tracker.json", import.meta.url), scenario),
  );
  return new GitHubIssueTracker({
    token: "placeholder-token",
    fetch: fake.fetch,
    repo: { owner: "my-org", name: "my-app" },
    now: () => NOW,
    ...(status && { status: STATUS }),
  });
}

/** What the work throws, checked to hold none of GitHub's own text. */
async function failure(work: Promise<unknown>): Promise<Error> {
  const error = await work.then(
    () => new Error("it did not fail"),
    (thrown: unknown) => thrown as Error,
  );
  expect(error.message).not.toContain("placeholder");
  return error;
}

afterEach(() => {
  fake?.assertAllUsed();
  fake = undefined;
});

describe("GitHubIssueTracker", () => {
  it("lists open and closed issues, without the pull requests", async () => {
    const { issues, warnings } = await tracker("list").list();
    expect(warnings).toEqual([]);
    expect(issues.map(({ key, status, state }) => [key, status, state])).toEqual([
      ["14", "Open", "open"],
      ["13", "Open", "open"],
      ["12", "Open", "open"],
      ["7", "Closed", "closed"],
    ]);
    expect(issues[2]).toEqual({
      key: "12",
      title: "Login fails after a password reset",
      body: "",
      state: "open",
      status: "Open",
      labels: ["bug"],
      assignees: ["dev-one"],
      milestone: "v1.0",
      parent: null,
      subIssues: { total: 4, closed: 1 },
      createdAt: "2026-11-02T09:15:00Z",
      updatedAt: "2026-11-03T10:00:00Z",
      url: "https://github.com/my-org/my-app/issues/12",
    });
    // A parent in another repository isn't issue 12 of this one.
    expect(issues.map((issue) => issue.parent)).toEqual([null, "12", null, null]);
  });

  it("lists every open issue of a repository with hundreds, page by page", async () => {
    const issue = (number: number) => ({
      number,
      title: `Issue ${number}`,
      state: "open",
      labels: [],
      created_at: "2026-10-01T00:00:00Z",
      updated_at: "2026-10-01T00:00:00Z",
      html_url: `https://github.com/my-org/my-app/issues/${number}`,
    });
    const page = (state: string, sort: string, at: number, response: unknown[]) => ({
      method: "GET",
      path: "/repos/my-org/my-app/issues",
      query: { state, sort, page: String(at), per_page: "100" },
      response,
    });
    const all = Array.from({ length: 250 }, (_, at) => issue(at + 1));
    fake = fakeFetch("https://api.github.com", [
      page("open", "created", 1, all.slice(0, 100)),
      page("open", "created", 2, all.slice(100, 200)),
      page("open", "created", 3, all.slice(200)),
      page("closed", "updated", 1, []),
    ]);
    const many = new GitHubIssueTracker({
      token: "placeholder-token",
      fetch: fake.fetch,
      repo: { owner: "my-org", name: "my-app" },
    });
    const { issues, warnings } = await many.list();
    expect(new Set(issues.map(({ key }) => key)).size).toBe(250);
    expect(warnings).toEqual([]);
  });

  it("asks again with the last ETags, and keeps what did not change", async () => {
    const github = tracker("unchanged");
    await github.list();
    // The open page answers 304; the closed page now has issue 12.
    const { issues } = await github.list();
    expect(issues.map(({ key, state }) => [key, state])).toEqual([
      ["12", "closed"],
      ["7", "closed"],
    ]);
  });

  it("takes the status from the Project's field, for this repository's issues only", async () => {
    const { issues } = await tracker("project", true).list();
    expect(issues.map(({ key, status }) => [key, status])).toEqual([
      ["14", null],
      ["13", null],
      ["12", "In progress"],
      ["7", "Done"],
    ]);
  });

  it("still lists the issues when the sign-in can't read Projects, and says how to allow it", async () => {
    const { issues, warnings } = await tracker("noScope", true).list();
    expect(issues.map(({ key, status }) => [key, status])).toEqual([["12", null]]);
    expect(warnings).toEqual([
      "Your GitHub sign-in can't use Projects. Run `gh auth refresh --scopes project` to allow it.",
    ]);
  });

  it("gets an issue with its status", async () => {
    expect(await tracker("get", true).get("12")).toMatchObject({ key: "12", status: "Todo" });
  });

  it("closes an issue when there is no Project", async () => {
    expect(await tracker("setState").setStatus("12", "closed")).toMatchObject({ status: "Closed", state: "closed" });
  });

  it("sets the Project's field, and reads what the Project did to the issue", async () => {
    expect(await tracker("setStatus", true).setStatus("12", "done")).toMatchObject({ status: "Done", state: "closed" });
  });

  it("adds an issue to the Project before setting its status", async () => {
    expect(await tracker("setStatusNew", true).setStatus("13", "In progress")).toMatchObject({ status: "In progress" });
  });

  it("refuses a status there is none of, before any write", async () => {
    const github = tracker("list");
    expect(await failure(github.setStatus("12", "Doing"))).toBeInstanceOf(UnknownStatusError);
    expect(fake?.requests).toEqual([]);
    fake = undefined; // its recordings were never meant to be used
  });

  it("creates an issue and comments on it", async () => {
    const github = tracker("write");
    expect(await github.create({ title: "New one", body: "Text" })).toMatchObject({ key: "20", status: "Open" });
    expect(await github.comment("20", "Hello")).toMatchObject({ id: "501", body: "Hello" });
  });

  it("lists the sub-issues in this repository", async () => {
    expect((await tracker("subIssues").subIssues("12")).map((issue) => issue.key)).toEqual(["13"]);
  });

  it("knows who is signed in, as an assignee is named, asking once", async () => {
    const github = tracker("me");
    expect(await github.me()).toBe("dev-one");
    expect(await github.me()).toBe("dev-one");
    expect(fake!.requests).toHaveLength(1);
  });

  it("asks who is signed in again after a failure", async () => {
    const github = tracker("meUnavailable");
    expect(await failure(github.me())).toBeInstanceOf(TrackerUnreachableError);
    expect(await github.me()).toBe("dev-one");
  });

  it("lists the single-select fields of the linked Projects", async () => {
    const common = { projectId: "P_one", project: "Roadmap" };
    expect(await tracker("projectFields").projectFields()).toEqual([
      { ...common, fieldId: "F_status", field: "Status", options: ["Todo", "Done"] },
      { ...common, fieldId: "F_area", field: "Area", options: [] },
    ]);
  });

  it("finds GitHub Enterprise Server's GraphQL beside its REST API", async () => {
    const asked: string[] = [];
    const github = new GitHubIssueTracker({
      token: "placeholder-token",
      baseUrl: "https://git.example.com/api/v3",
      repo: { owner: "my-org", name: "my-app" },
      fetch: async (input) => {
        asked.push(String(input));
        return Response.json({ data: { repository: { projectsV2: { nodes: [] } } } });
      },
    });
    expect(await github.projectFields()).toEqual([]);
    expect(asked).toEqual(["https://git.example.com/api/graphql"]);
  });

  it("tells what is left of the limit nearest its end", async () => {
    const github = tracker("project", true);
    expect(github.quota()).toBeNull();
    await github.list();
    expect(github.quota()).toEqual({ remaining: 4900, limit: 5000, resetAt: RESET });
  });

  it("says when to ask again once a limit is used up", async () => {
    const primary = await failure(tracker("rateLimited").list());
    expect(primary).toBeInstanceOf(TrackerRateLimitError);
    expect((primary as TrackerRateLimitError).retryAt).toBe(RESET);
    const secondary = await failure(tracker("secondaryLimit").list());
    expect((secondary as TrackerRateLimitError).retryAt).toBe(NOW + 30_000);
    const graphql = await failure(tracker("graphqlLimited", true).list());
    expect((graphql as TrackerRateLimitError).retryAt).toBe(RESET);
  });

  it("tells an unreachable host from a refusal, in its own words", async () => {
    expect(await failure(tracker("unavailable").list())).toBeInstanceOf(TrackerUnreachableError);
    expect(await failure(tracker("signedOut").list())).toBeInstanceOf(ForgeAuthError);
    const missing = await failure(tracker("missing").get("99"));
    expect(missing).toBeInstanceOf(TrackerError);
    expect(missing).not.toBeInstanceOf(TrackerUnreachableError);
    expect((await failure(tracker("list").get("T-1"))).message).toBe("T-1 isn't a GitHub issue's number.");
    fake = undefined;
  });
});
