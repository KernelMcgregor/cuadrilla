import { afterEach, describe, expect, it } from "vitest";

import { ForgeMergeError, ForgeUnsupportedError, GitHubForge } from "../src/index.js";
import type { RepoRef } from "../src/index.js";
import { type FakeFetch, fakeFetch, loadRecordings, type Recording } from "./fake-fetch.js";

const API = "https://api.github.com";
const REPO: RepoRef = { owner: "my-org", name: "my-app" };
const DEV_ONE = { login: "dev-one", isBot: false, url: "https://github.com/dev-one" };
const DEV_TWO = { login: "dev-two", isBot: false, url: "https://github.com/dev-two" };
const BASE = "0".repeat(40);
const HEAD = "3".repeat(40);

let fake: FakeFetch | undefined;

/** A GitHubForge whose requests are answered by one scenario of a fixture file, or by nothing. */
function forge(file?: string, scenario?: string): GitHubForge {
  const recordings =
    file && scenario ? loadRecordings(new URL(`fixtures/github/${file}.json`, import.meta.url), scenario) : [];
  fake = fakeFetch(API, recordings);
  return new GitHubForge({ token: "placeholder-token", fetch: fake.fetch });
}

afterEach(() => {
  fake?.assertAllUsed();
  fake = undefined;
});

describe("GitHubForge issues", () => {
  it("lists issues with the query's filters and leaves out pull requests", async () => {
    const issues = await forge("issues", "listIssues").listIssues(REPO, {
      labels: ["bug", "agent"],
      assignee: "dev-one",
    });
    expect(issues).toEqual([
      {
        number: 12,
        title: "Login fails after a password reset",
        body: "Steps: reset the password, then sign in.",
        state: "open",
        author: DEV_TWO,
        labels: [
          { name: "bug", color: "d73a4a" },
          { name: "agent", color: "0e8a16" },
        ],
        assignees: [DEV_ONE],
        milestone: "v1.0",
        createdAt: "2026-11-02T09:15:00Z",
        updatedAt: "2026-11-03T10:00:00Z",
        url: "https://github.com/my-org/my-app/issues/12",
      },
    ]);
  });

  it("gets an issue with a deleted author, no body, no milestone and labels given as names", async () => {
    const issue = await forge("issues", "getIssue").getIssue(REPO, 14);
    expect(issue).toMatchObject({
      number: 14,
      body: "",
      state: "closed",
      author: { login: "ghost", isBot: false },
      labels: [{ name: "enhancement" }],
      assignees: [],
      milestone: null,
    });
  });

  it("lists the open issues blocking an issue", async () => {
    expect(await forge("issues", "listBlockers").listBlockers(REPO, 12)).toEqual([8, 10]);
  });

  it("gets the signed-in user", async () => {
    expect(await forge("issues", "currentUser").currentUser()).toEqual(DEV_ONE);
  });

  it("creates an issue", async () => {
    const issue = await forge("issues", "createIssue").createIssue(REPO, {
      title: "Flaky login test",
      body: "Fails one run in ten.",
      labels: ["bug"],
      assignees: ["dev-one"],
    });
    expect(issue).toMatchObject({ number: 15, assignees: [DEV_ONE] });
  });

  it("lists comments and recognises a bot by its account type", async () => {
    const comments = await forge("issues", "listIssueComments").listIssueComments(REPO, 12);
    expect(comments.map((c) => [c.id, c.author])).toEqual([
      ["5000000001", DEV_ONE],
      ["5000000002", { login: "coderabbitai[bot]", isBot: true, url: "https://github.com/apps/coderabbitai" }],
    ]);
  });

  it("adds a comment", async () => {
    const comment = await forge("issues", "addIssueComment").addIssueComment(REPO, 12, "Picked up by an agent.");
    expect(comment).toEqual({
      id: "5000000003",
      author: DEV_ONE,
      body: "Picked up by an agent.",
      createdAt: "2026-11-03T09:00:00Z",
      url: "https://github.com/my-org/my-app/issues/12#issuecomment-5000000003",
    });
  });

  it("replaces labels and assignees", async () => {
    expect(await forge("issues", "setIssueLabels").setIssueLabels(REPO, 12, ["bug", "in progress"])).toEqual([
      { name: "bug", color: "d73a4a" },
      { name: "in progress", color: "fbca04" },
    ]);
    fake?.assertAllUsed();
    expect(await forge("issues", "setIssueAssignees").setIssueAssignees(REPO, 12, ["dev-two"])).toEqual([DEV_TWO]);
  });
});

describe("GitHubForge pull requests", () => {
  it("lists merged pull requests as the closed ones with a merge time", async () => {
    const prs = await forge("pulls", "listPullRequests").listPullRequests(REPO, {
      state: "merged",
      sourceBranch: "fix-login-3f2a",
      targetBranch: "main",
    });
    expect(prs.map((pr) => [pr.number, pr.state])).toEqual([[9, "merged"]]);
  });

  it("marks a pull request from a fork, or from a deleted one", async () => {
    const prs = await forge("pulls", "listOpenPullRequests").listPullRequests(REPO);
    expect(prs.map((pr) => [pr.number, pr.sourceBranch, pr.fromFork])).toEqual([
      [10, "main", true],
      [11, "main", true],
    ]);
  });

  it("gets a pull request", async () => {
    expect(await forge("pulls", "getPullRequest").getPullRequest(REPO, 7)).toEqual({
      number: 7,
      title: "feat: dark theme",
      body: "Adds a dark theme.",
      state: "open",
      draft: true,
      author: DEV_TWO,
      sourceBranch: "feat/dark-theme",
      targetBranch: "main",
      fromFork: false,
      headSha: HEAD,
      baseSha: BASE,
      labels: [{ name: "ui", color: "1d76db" }],
      assignees: [DEV_TWO],
      reviewers: [DEV_ONE],
      createdAt: "2026-11-01T08:00:00Z",
      updatedAt: "2026-11-02T08:00:00Z",
      url: "https://github.com/my-org/my-app/pull/7",
    });
  });

  it("gets the diff as text", async () => {
    const diff = await forge("pulls", "getPullRequestDiff").getPullRequestDiff(REPO, 7);
    expect(diff).toMatch(/^diff --git a\/src\/theme.ts/);
    expect(diff).toContain('+themes.push("dark");');
  });

  it("creates a pull request and requests a review", async () => {
    const pr = await forge("pulls", "createPullRequest").createPullRequest(REPO, {
      title: "feat: dark theme",
      body: "Adds a dark theme.",
      sourceBranch: "feat/dark-theme",
      targetBranch: "main",
      draft: true,
    });
    expect(pr).toMatchObject({ number: 7, draft: true, state: "open" });
    fake?.assertAllUsed();
    await forge("pulls", "requestReview").requestReview(REPO, 7, ["dev-one"]);
  });

  /** A forge whose repository allows these ways of merging, and answers the merge so. */
  function merging(repository: object, merge: Partial<Recording>): GitHubForge {
    fake = fakeFetch(API, [
      { method: "GET", path: "/repos/my-org/my-app", response: repository },
      { method: "PUT", path: "/repos/my-org/my-app/pulls/7/merge", ...merge },
    ]);
    return new GitHubForge({ token: "placeholder-token", fetch: fake.fetch });
  }

  it("takes a pull request out of draft, by its node", async () => {
    fake = fakeFetch(API, [
      { method: "GET", path: "/repos/my-org/my-app/pulls/7", response: { node_id: "PR_1" } },
      {
        method: "POST",
        path: "/graphql",
        response: { data: { markPullRequestReadyForReview: { pullRequest: { id: "PR_1", isDraft: false } } } },
      },
    ]);
    await new GitHubForge({ token: "placeholder-token", fetch: fake.fetch }).markPullRequestReady(REPO, 7);
    fake.assertAllUsed();
  });

  it("merges at the head seen, in the first way the repository allows", async () => {
    const merged = { response: { merged: true, message: "merged", sha: HEAD } };
    await merging({}, { body: { sha: HEAD, merge_method: "merge" }, ...merged }).mergePullRequest(REPO, 7, HEAD);
    fake?.assertAllUsed();
    const squash = { allow_merge_commit: false, allow_squash_merge: true, allow_rebase_merge: true };
    await merging(squash, { body: { sha: HEAD, merge_method: "squash" }, ...merged }).mergePullRequest(REPO, 7, HEAD);
  });

  it("says why it did not merge", async () => {
    const failing = (status: number) =>
      merging({}, { status, response: { message: "no" } }).mergePullRequest(REPO, 7, HEAD);
    await expect(failing(409)).rejects.toMatchObject({ name: "ForgeMergeError", reason: "moved" });
    await expect(failing(405)).rejects.toMatchObject({ name: "ForgeMergeError", reason: "refused" });
    await expect(failing(403)).rejects.toMatchObject({ name: "ForgeMergeError", reason: "forbidden" });
    await expect(failing(404)).rejects.not.toBeInstanceOf(ForgeMergeError);
  });
});

describe("GitHubForge reviews", () => {
  it("says where the reviews of every pull request stand, in one request", async () => {
    const decisions = await forge("reviews", "listReviewDecisions").listReviewDecisions(REPO, [7, 8, 9, 10, 11]);
    // Without a rule that asks for a review, GitHub decides nothing: the reviews themselves say.
    expect([...decisions]).toEqual([
      [7, "approved"],
      [8, "review_required"],
      [9, "approved"],
      [10, "changes_requested"],
    ]);
    fake?.assertAllUsed();
    expect(await forge().listReviewDecisions(REPO, [])).toEqual(new Map());
  });

  it("submits one review with its comments on the new side at the reviewed head", async () => {
    const submitted = await forge("reviews", "submitReview").submitReview(REPO, 7, {
      event: "REQUEST_CHANGES",
      body: "The dark theme misses the contrast check.",
      comments: [{ path: "src/theme.ts", line: 12, body: "Check the contrast here." }],
      commitSha: HEAD,
    });
    expect(submitted).toEqual({ url: "https://github.com/my-org/my-app/pull/7#pullrequestreview-4001" });
  });
});

describe("GitHubForge review threads", () => {
  it("lists every page of threads with their resolved state and position", async () => {
    const threads = await forge("threads", "listReviewThreads").listReviewThreads(REPO, 7);
    expect(threads).toHaveLength(3);
    const [open, resolved, fileLevel] = threads;

    expect(open).toMatchObject({
      id: "PRRT_kwDOAAAAAc4AAAAB",
      resolved: false,
      current: true,
      position: { path: "src/theme.ts", newLine: 2, baseSha: BASE, headSha: HEAD },
    });
    // GraphQL drops the `[bot]` suffix that REST has; the adapter puts it back.
    expect(open?.comments.map((c) => c.author)).toEqual([
      { login: "coderabbitai[bot]", isBot: true, url: "https://github.com/apps/coderabbitai" },
      DEV_TWO,
    ]);

    expect(resolved).toMatchObject({ resolved: true, current: false });
    expect(resolved?.position).toEqual({ path: "src/old-theme.ts", oldLine: 10, baseSha: BASE, headSha: "4".repeat(40) });

    expect(fileLevel?.position).toEqual({ path: "README.md", baseSha: BASE, headSha: HEAD });
    expect(fileLevel?.comments[0]?.author).toEqual({ login: "ghost", isBot: false });
  });

  it("replies to a thread and resolves it", async () => {
    const reply = await forge("threads", "replyToThread").replyToThread(REPO, 7, "PRRT_kwDOAAAAAc4AAAAB", "Fixed in 5555555.");
    expect(reply).toMatchObject({ id: "PRRC_kwDOAAAAAc4AAAAF", body: "Fixed in 5555555.", author: DEV_TWO });
    fake?.assertAllUsed();
    await forge("threads", "resolveThread").resolveThread(REPO, 7, "PRRT_kwDOAAAAAc4AAAAB");
  });
});

describe("GitHubForge checks", () => {
  it("lists check runs and commit statuses of a commit", async () => {
    expect(await forge("checks", "listChecks").listChecks(REPO, HEAD)).toEqual([
      {
        id: "run:60000001",
        name: "test",
        status: "completed",
        conclusion: "failure",
        url: "https://github.com/my-org/my-app/actions/runs/700/job/60000001",
        startedAt: "2026-11-01T08:01:00Z",
        completedAt: "2026-11-01T08:05:00Z",
      },
      {
        id: "run:60000002",
        name: "lint",
        status: "in_progress",
        url: "https://github.com/my-org/my-app/actions/runs/700/job/60000002",
        startedAt: "2026-11-01T08:01:00Z",
      },
      {
        id: "status:80000001",
        name: "ci/legacy",
        status: "completed",
        conclusion: "failure",
        url: "https://ci.example.com/builds/1",
        startedAt: "2026-11-01T08:00:00Z",
        completedAt: "2026-11-01T08:03:00Z",
        summary: "The build errored",
      },
      { id: "status:80000002", name: "deploy/preview", status: "in_progress", startedAt: "2026-11-01T08:00:00Z" },
    ]);
  });

  it("gets the log of a GitHub Actions job", async () => {
    const log = await forge("checks", "getCheckLog").getCheckLog(REPO, "run:60000001");
    expect(log).toContain("FAIL test/login.test.ts");
  });

  it("reports logs it cannot get as unsupported", async () => {
    await expect(forge("checks", "getCheckLogOfAnApp").getCheckLog(REPO, "run:60000009")).rejects.toBeInstanceOf(
      ForgeUnsupportedError,
    );
    fake?.assertAllUsed();
    // A commit status has only a link: refused without a request.
    await expect(forge().getCheckLog(REPO, "status:80000001")).rejects.toThrow(
      /does not support logs of commit statuses/,
    );
    expect(fake?.requests).toEqual([]);
  });
});

describe("GitHubForge requests", () => {
  it("never reaches the network: an unrecorded request fails", async () => {
    await expect(forge().getIssue(REPO, 99)).rejects.toThrow(
      /Unrecorded request: GET \/repos\/my-org\/my-app\/issues\/99/,
    );
  });

  it("sends the token in the authorization header only", async () => {
    await forge("issues", "getIssue").getIssue(REPO, 14);
    const [request] = fake?.requests ?? [];
    expect(request?.headers.get("authorization")).toBe("token placeholder-token");
    expect(request?.url).toBe(`${API}/repos/my-org/my-app/issues/14`);
  });
});
