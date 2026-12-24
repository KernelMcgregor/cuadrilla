import { afterEach, describe, expect, it } from "vitest";

import {
  ForgeAuthError,
  LinearIssueTracker,
  TrackerError,
  TrackerRateLimitError,
  TrackerUnreachableError,
  UnknownStatusError,
} from "../src/index.js";
import { type FakeFetch, fakeFetch, loadRecordings } from "./fake-fetch.js";

const API = "https://api.linear.app/graphql";
const NOW = Date.parse("2026-11-01T12:00:00Z");
const RESET = 1793610000_000;

let fake: FakeFetch | undefined;

/** A tracker of team ENG answered by one scenario of the fixtures. */
function tracker(scenario: string, team = "ENG"): LinearIssueTracker {
  fake = fakeFetch(API, loadRecordings(new URL("fixtures/linear/tracker.json", import.meta.url), scenario));
  return new LinearIssueTracker({ token: "lin_api_placeholderKey", team, fetch: fake.fetch, now: () => NOW });
}

/** What the work throws, checked to hold none of Linear's own text. */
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

describe("LinearIssueTracker", () => {
  it("lists the team's states in Linear's order", async () => {
    const linear = tracker("statuses");
    expect(await linear.statuses()).toEqual([
      "Triage",
      "Backlog",
      "Todo",
      "In Progress",
      "In Review",
      "Done",
      "Canceled",
    ]);
  });

  it("keeps each state's type", async () => {
    const states = await tracker("statuses").states();
    expect(states.slice(0, 2)).toEqual([
      { name: "Triage", type: "triage" },
      { name: "Backlog", type: "backlog" },
    ]);
  });

  it("lists every page of open issues and the closed ones changed last", async () => {
    const { issues, warnings } = await tracker("list").list();
    expect(warnings).toEqual([]);
    expect(issues.map(({ key, status, state }) => [key, status, state])).toEqual([
      ["ENG-12", "In Review", "open"],
      ["ENG-11", "Todo", "open"],
      ["ENG-10", "Triage", "open"],
      ["ENG-9", "Done", "closed"],
    ]);
    expect(issues[0]).toEqual({
      key: "ENG-12",
      title: "Login fails after a password reset",
      body: "Steps: reset the password, then sign in.",
      state: "open",
      status: "In Review",
      labels: ["bug", "agent"],
      assignees: ["dev-one"],
      milestone: "v1.0",
      parent: "ENG-10",
      subIssues: { total: 3, closed: 1 },
      createdAt: "2026-11-02T09:15:00.000Z",
      updatedAt: "2026-11-03T10:00:00.000Z",
      url: "https://linear.app/my-team/issue/ENG-12/login-fails-after-a-password-reset",
      // Only a GitHub issue is the same issue; a pull request or a design isn't.
      links: ["https://github.com/my-org/my-app/issues/12"],
    });
    // A parent in another team is another tracker's issue.
    expect(issues[1]).toEqual(expect.objectContaining({ body: "", parent: null, subIssues: null, assignees: [] }));
    expect(issues[1]).not.toHaveProperty("links");
  });

  it("knows what is left of the rate limit from the last answer", async () => {
    const linear = tracker("list");
    expect(linear.quota()).toBeNull();
    await linear.list();
    expect(linear.quota()).toEqual({ remaining: 2488, limit: 2500, resetAt: RESET });
  });

  it("reads a reset given in seconds as well", async () => {
    const headers = {
      "x-ratelimit-requests-limit": "2500",
      "x-ratelimit-requests-remaining": "10",
      "x-ratelimit-requests-reset": String(RESET / 1000),
    };
    fake = fakeFetch(API, [
      { method: "POST", path: "", operation: "TeamStates", headers, response: { data: { teams: { nodes: [] } } } },
    ]);
    const linear = new LinearIssueTracker({ token: "lin_api_placeholderKey", team: "ENG", fetch: fake.fetch, now: () => NOW });
    await linear.statuses().catch(() => {});
    expect(linear.quota()).toEqual({ remaining: 10, limit: 2500, resetAt: RESET });
  });

  it("gets one issue; a canceled one is closed", async () => {
    expect(await tracker("get").get("eng-9")).toEqual(
      expect.objectContaining({ key: "ENG-9", status: "Canceled", state: "closed" }),
    );
  });

  it("refuses another team's issue without asking Linear", async () => {
    fake = fakeFetch(API, []);
    const linear = new LinearIssueTracker({ token: "lin_api_placeholderKey", team: "ENG", fetch: fake.fetch });
    const error = await failure(linear.get("OPS-3"));
    expect(error).toBeInstanceOf(TrackerError);
    expect(error.message).toBe("OPS-3 isn't an issue of the Linear team ENG.");
    expect(await failure(linear.get("12"))).toBeInstanceOf(TrackerError);
    expect(fake.requests).toEqual([]);
  });

  it("reads every page of comments, oldest first", async () => {
    const comments = await tracker("comments").comments("ENG-12");
    expect(comments).toEqual([
      {
        id: "comment-1",
        author: { login: "unknown", isBot: false },
        body: "Seen in production too.",
        createdAt: "2026-11-02T10:00:00.000Z",
        url: "https://linear.app/my-team/issue/ENG-12#comment-1",
      },
      expect.objectContaining({
        id: "comment-2",
        author: { login: "dev-one", isBot: false, url: "https://linear.app/my-team/profiles/dev-one" },
      }),
    ]);
  });

  it("comments on the issue by its ID", async () => {
    const comment = await tracker("comment").comment("ENG-12", "Working on it.");
    expect(comment).toEqual(expect.objectContaining({ id: "comment-3", body: "Working on it." }));
  });

  it("creates an issue with the team's labels, whatever their case", async () => {
    const issue = await tracker("create").create({
      title: "Add a logout button",
      body: "In the header.",
      labels: ["bug", "Agent"],
    });
    expect(issue).toEqual(expect.objectContaining({ key: "ENG-13", status: "Triage", labels: ["Bug", "agent"] }));
  });

  it("creates nothing when a label isn't the team's", async () => {
    const error = await failure(tracker("createUnknownLabel").create({ title: "One", labels: ["bug", "urgent"] }));
    expect(error).toBeInstanceOf(TrackerError);
    expect(error.message).toBe("Team ENG has no label urgent. Create it in Linear first.");
  });

  it("sets a status by its name, whatever the case", async () => {
    const issue = await tracker("setStatus").setStatus("ENG-11", "in review");
    expect(issue).toEqual(expect.objectContaining({ key: "ENG-11", status: "In Review", state: "open" }));
  });

  it("refuses a status the team doesn't have", async () => {
    const error = await failure(tracker("setUnknownStatus").setStatus("ENG-11", "Shipped"));
    expect(error).toBeInstanceOf(UnknownStatusError);
    expect(error.message).toBe('There is no status "Shipped". The statuses are: Todo.');
  });

  it("lists the sub-issues in the team", async () => {
    const children = await tracker("subIssues").subIssues("ENG-10");
    expect(children.map((child) => [child.key, child.parent])).toEqual([["ENG-12", "ENG-10"]]);
  });

  it("knows who is signed in, as an assignee is named, asking once", async () => {
    const linear = tracker("me");
    expect(await linear.me()).toBe("dev-one");
    expect(await linear.me()).toBe("dev-one");
    expect(fake!.requests).toHaveLength(1);
  });

  it("asks who is signed in again after a failure", async () => {
    const linear = tracker("meDown");
    expect(await failure(linear.me())).toBeInstanceOf(TrackerUnreachableError);
    expect(await linear.me()).toBe("dev-one");
  });

  it("says when the team isn't there", async () => {
    const error = await failure(tracker("noTeam").statuses());
    expect(error).toBeInstanceOf(TrackerError);
    expect(error.message).toBe("Linear has no team ENG, or the API key can't see it.");
  });

  it("waits for the rate limit's reset", async () => {
    const error = await failure(tracker("rateLimited").get("ENG-12"));
    expect(error).toBeInstanceOf(TrackerRateLimitError);
    expect((error as TrackerRateLimitError).retryAt).toBe(RESET);
  });

  it("asks for a new key when Linear refuses it", async () => {
    const error = await failure(tracker("unauthorized").get("ENG-12"));
    expect(error).toBeInstanceOf(ForgeAuthError);
  });

  it("keeps Linear's own words out of an error", async () => {
    const error = await failure(tracker("notFound").get("ENG-12"));
    expect(error).toBeInstanceOf(TrackerError);
    expect(error.message).toBe("Linear couldn't read ENG-12.");
  });

  it("is unreachable when Linear is down or there is no answer", async () => {
    expect(await failure(tracker("down").get("ENG-12"))).toBeInstanceOf(TrackerUnreachableError);
    const offline = new LinearIssueTracker({
      token: "lin_api_placeholderKey",
      team: "ENG",
      fetch: () => Promise.reject(new TypeError("fetch failed: placeholder")),
    });
    expect(await failure(offline.get("ENG-12"))).toBeInstanceOf(TrackerUnreachableError);
  });
});
