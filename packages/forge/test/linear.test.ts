import { afterEach, describe, expect, it } from "vitest";

import { ForgeAuthError, LinearError, LinearIssueSource } from "../src/index.js";
import { type FakeFetch, fakeFetch, loadRecordings } from "./fake-fetch.js";

const API = "https://api.linear.app/graphql";
const KEY = "lin_api_placeholderSecretValue123";
const DEV_ONE = { login: "dev-one", isBot: false, url: "https://linear.app/my-team/profiles/dev-one" };
const DEV_TWO = { login: "dev-two", isBot: false, url: "https://linear.app/my-team/profiles/dev-two" };
const BOT = { login: "triage-bot", isBot: true, url: "https://linear.app/my-team/profiles/triage-bot" };

let fake: FakeFetch | undefined;

/** A LinearIssueSource whose requests are answered by one scenario of the fixture file. */
function source(scenario: string): LinearIssueSource {
  fake = fakeFetch(API, loadRecordings(new URL("fixtures/linear/issues.json", import.meta.url), scenario));
  return new LinearIssueSource({ token: KEY, fetch: fake.fetch });
}

afterEach(() => {
  fake?.assertAllUsed();
  fake = undefined;
});

describe("LinearIssueSource", () => {
  it("lists every page of a team's open issues with the query's filters", async () => {
    const issues = await source("listIssues").listIssues("ENG", { labels: ["bug", "agent"], assignee: "dev-one" });
    expect(issues).toEqual([
      {
        identifier: "ENG-12",
        title: "Login fails after a password reset",
        body: "Steps: reset the password, then sign in.",
        state: "open",
        author: DEV_TWO,
        labels: [
          { name: "bug", color: "#d9534f" },
          { name: "agent", color: "#5cb85c" },
        ],
        assignees: [DEV_ONE],
        milestone: "v1.0",
        createdAt: "2026-11-02T09:15:00.000Z",
        updatedAt: "2026-11-03T10:00:00.000Z",
        url: "https://linear.app/my-team/issue/ENG-12/login-fails-after-a-password-reset",
      },
      expect.objectContaining({
        identifier: "ENG-11",
        body: "",
        state: "open",
        author: BOT,
        assignees: [],
        labels: [],
        milestone: null,
      }),
    ]);
  });

  it("sends the key as Linear's authorization header", async () => {
    await source("listIssues").listIssues("ENG", { labels: ["bug", "agent"], assignee: "dev-one" });
    expect(fake?.requests[0]?.headers.get("authorization")).toBe(KEY);
  });

  it("stops at the limit and leaves the state unfiltered for all", async () => {
    const issues = await source("listIssuesSmallLimit").listIssues("ENG", { state: "all", limit: 1 });
    expect(issues).toEqual([
      expect.objectContaining({ identifier: "ENG-9", state: "closed", author: { login: "unknown", isBot: false } }),
    ]);
    const filter = (fake?.requests[0]?.body as { variables: { filter: object } }).variables.filter;
    expect(filter).toEqual({ team: { key: { eq: "ENG" } } });
  });

  it("gets one issue by its identifier, closed when completed", async () => {
    const issue = await source("getIssue").getIssue("ENG-12");
    expect(issue).toEqual(expect.objectContaining({ identifier: "ENG-12", state: "closed", assignees: [DEV_ONE] }));
  });

  it("lists the open issues blocking an issue", async () => {
    // Related and duplicate issues are not blockers, and a finished blocker no longer blocks.
    expect(await source("listBlockers").listBlockers("ENG-12")).toEqual(["ENG-8"]);
  });

  it("reads the signed-in user, as issues name their assignees", async () => {
    expect(await source("viewer").currentUser()).toEqual(DEV_ONE);
  });

  it("reports a GraphQL error with Linear's message", async () => {
    const error = await source("notFound").getIssue("ENG-404").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LinearError);
    expect((error as LinearError).message).toBe("Linear GetIssue: Could not find referenced Issue.");
  });

  it("reports a failed request without the key", async () => {
    const error = await source("unauthorized").getIssue("ENG-12").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LinearError);
    expect((error as LinearError).status).toBe(400);
    expect((error as Error).message).toContain("Authentication required");
    expect((error as Error).message).not.toContain(KEY);
  });
});

describe("LinearIssueSource.fromEnv", () => {
  it("reads the key from LINEAR_API_KEY", () => {
    expect(LinearIssueSource.fromEnv({ LINEAR_API_KEY: ` ${KEY}\n` })).toBeInstanceOf(LinearIssueSource);
  });

  it("asks for a key when there is none", () => {
    expect(() => LinearIssueSource.fromEnv({ LINEAR_API_KEY: " " })).toThrow(ForgeAuthError);
    expect(() => LinearIssueSource.fromEnv({})).toThrow(/LINEAR_API_KEY/);
  });
});
