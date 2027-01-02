import { afterEach, describe, expect, it } from "vitest";

import { ForgeUnsupportedError, GitLabError, GitLabForge } from "../src/index.js";
import type { RepoRef } from "../src/index.js";
import { type FakeFetch, fakeFetch, loadRecordings, type Recording } from "./fake-fetch.js";

const API = "https://gitlab.com/api/v4";
const REPO: RepoRef = { owner: "my-group", name: "my-app" };
const DEV_ONE = { login: "dev-one", isBot: false, url: "https://gitlab.com/dev-one" };
const DEV_TWO = { login: "dev-two", isBot: false, url: "https://gitlab.com/dev-two" };
const BOT = { login: "review-bot", isBot: true, url: "https://gitlab.com/review-bot" };
const MR_URL = "https://gitlab.com/my-group/my-app/-/merge_requests/7";

let fake: FakeFetch | undefined;

/** A GitLabForge whose requests are answered by one scenario of a fixture file, or by nothing. */
function forge(file?: string, scenario?: string): GitLabForge {
  const recordings =
    file && scenario ? loadRecordings(new URL(`fixtures/gitlab/${file}.json`, import.meta.url), scenario) : [];
  fake = fakeFetch(API, recordings);
  return new GitLabForge({ token: "placeholder-token", botUsernames: ["review-bot"], fetch: fake.fetch });
}

afterEach(() => {
  fake?.assertAllUsed();
  fake = undefined;
});

describe("GitLabForge issues", () => {
  it("lists every page of issues with the query's filters", async () => {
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
          { name: "bug", color: "#d9534f" },
          { name: "agent", color: "#5cb85c" },
        ],
        assignees: [DEV_ONE],
        milestone: "v1.0",
        createdAt: "2026-11-02T09:15:00.000Z",
        updatedAt: "2026-11-03T10:00:00.000Z",
        url: "https://gitlab.com/my-group/my-app/-/issues/12",
      },
      expect.objectContaining({ number: 11, body: "", author: { login: "ghost", isBot: false }, milestone: null }),
    ]);
  });

  it("lists the open issues blocking an issue, from its links", async () => {
    // Linked issues that relate to it, or that it blocks, are not its blockers.
    expect(await forge("issues", "listBlockers").listBlockers(REPO, 12)).toEqual([8]);
  });

  it("gets the signed-in user", async () => {
    expect(await forge("issues", "currentUser").currentUser()).toEqual(DEV_ONE);
  });

  it("asks for no more than the limit and stops there", async () => {
    const issues = await forge("issues", "listIssuesSmallLimit").listIssues(REPO, {
      labels: ["bug", "agent"],
      assignee: "dev-one",
      limit: 1,
    });
    expect(issues.map((i) => i.number)).toEqual([12]);
    expect(fake?.requests).toHaveLength(1);
  });

  it("creates an issue, assigning by user id", async () => {
    const issue = await forge("issues", "createIssue").createIssue(REPO, {
      title: "Flaky login test",
      body: "Fails one run in ten.",
      labels: ["bug"],
      assignees: ["dev-one"],
    });
    expect(issue).toMatchObject({ number: 15, labels: [{ name: "bug" }], assignees: [DEV_ONE] });
  });

  it("lists comments without system notes and recognises a configured bot", async () => {
    const comments = await forge("issues", "listIssueComments").listIssueComments(REPO, 12);
    expect(comments).toEqual([
      {
        id: "7002",
        author: DEV_ONE,
        body: "I can reproduce this on the staging build.",
        createdAt: "2026-11-02T10:00:00.000Z",
        url: "https://gitlab.com/my-group/my-app/-/issues/12#note_7002",
      },
      expect.objectContaining({ id: "7003", author: BOT }),
    ]);
  });

  it("adds a comment", async () => {
    const comment = await forge("issues", "addIssueComment").addIssueComment(REPO, 12, "Picked up by an agent.");
    expect(comment).toMatchObject({ id: "7004", author: DEV_ONE, url: expect.stringContaining("#note_7004") });
  });

  it("replaces labels and assignees", async () => {
    expect(await forge("issues", "setIssueLabels").setIssueLabels(REPO, 12, ["bug", "in progress"])).toEqual([
      { name: "bug" },
      { name: "in progress" },
    ]);
    fake?.assertAllUsed();
    expect(await forge("issues", "setIssueAssignees").setIssueAssignees(REPO, 12, ["dev-two"])).toEqual([DEV_TWO]);
  });

  it("fails on an unknown username", async () => {
    await expect(forge("issues", "unknownUser").setIssueAssignees(REPO, 12, ["nobody"])).rejects.toThrow(
      "No GitLab user nobody",
    );
  });

  it("turns an error response into a GitLabError without the token", async () => {
    const error = (await forge("issues", "notFound").getIssue(REPO, 99).catch((e: unknown) => e)) as GitLabError;
    expect(error).toBeInstanceOf(GitLabError);
    expect(error.status).toBe(404);
    expect(error.message).toBe('GitLab GET /projects/my-group%2Fmy-app/issues/99: 404 "404 Not found"');
    expect(error.message).not.toContain("placeholder-token");
  });
});

describe("GitLabForge merge requests", () => {
  it("lists merged merge requests by branch", async () => {
    const prs = await forge("merge-requests", "listPullRequests").listPullRequests(REPO, {
      state: "merged",
      sourceBranch: "fix-login-3f2a",
      targetBranch: "main",
    });
    // Lists carry no diff_refs: the head comes from `sha` and the base is unknown.
    expect(prs.map((pr) => [pr.number, pr.state, pr.headSha, pr.baseSha, pr.fromFork])).toEqual([
      [9, "merged", "1".repeat(40), "", false],
      [10, "merged", "2".repeat(40), "", true],
    ]);
  });

  it("gets a merge request with its diff refs", async () => {
    expect(await forge("merge-requests", "getPullRequest").getPullRequest(REPO, 7)).toEqual({
      number: 7,
      title: "Draft: feat: dark theme",
      body: "Adds a dark theme.",
      state: "open",
      draft: true,
      author: DEV_TWO,
      sourceBranch: "feat/dark-theme",
      targetBranch: "main",
      fromFork: false,
      headSha: "3".repeat(40),
      baseSha: "0".repeat(40),
      labels: [{ name: "ui", color: "#428bca" }],
      assignees: [DEV_TWO],
      reviewers: [DEV_ONE],
      createdAt: "2026-11-01T08:00:00.000Z",
      updatedAt: "2026-11-02T08:00:00.000Z",
      url: MR_URL,
    });
  });

  it("puts the file headers back to make one unified diff", async () => {
    // A file with no hunks (a pure rename, a binary, a collapsed file) gets no ---/+++, as in `git diff`.
    expect(await forge("merge-requests", "getPullRequestDiff").getPullRequestDiff(REPO, 7)).toBe(
      [
        "diff --git a/src/theme.ts b/src/theme.ts",
        "--- a/src/theme.ts",
        "+++ b/src/theme.ts",
        "@@ -1,3 +1,4 @@",
        ' export const themes = ["light"];',
        '+themes.push("dark");',
        "diff --git a/src/dark.css b/src/dark.css",
        "--- /dev/null",
        "+++ b/src/dark.css",
        "@@ -0,0 +1 @@",
        "+body { background: #000; }",
        "diff --git a/src/old-theme.ts b/src/themes.ts",
        "rename from src/old-theme.ts",
        "rename to src/themes.ts",
        "diff --git a/assets/logo.png b/assets/logo.png",
        "",
      ].join("\n"),
    );
  });

  it("creates a draft through the title prefix", async () => {
    const pr = await forge("merge-requests", "createPullRequest").createPullRequest(REPO, {
      title: "feat: dark theme",
      body: "Adds a dark theme.",
      sourceBranch: "feat/dark-theme",
      targetBranch: "main",
      draft: true,
    });
    expect(pr).toMatchObject({ number: 7, draft: true, state: "open", baseSha: "" });
  });

  it("adds reviewers to the ones already requested", async () => {
    await forge("merge-requests", "requestReview").requestReview(REPO, 7, ["dev-three"]);
  });

  it("takes a merge request out of draft by its title", async () => {
    const path = "/projects/my-group%2Fmy-app/merge_requests/7";
    fake = fakeFetch(API, [
      { method: "GET", path, response: { title: "Draft: feat: dark theme" } },
      { method: "PUT", path, body: { title: "feat: dark theme" }, response: {} },
    ]);
    await new GitLabForge({ token: "placeholder-token", fetch: fake.fetch }).markPullRequestReady(REPO, 7);
    fake.assertAllUsed();
  });

  it("merges at the head seen, and says why it did not", async () => {
    const sha = "3".repeat(40);
    const merging = (answer: Partial<Recording>) => {
      const path = "/projects/my-group%2Fmy-app/merge_requests/7/merge";
      fake = fakeFetch(API, [{ method: "PUT", path, body: { sha }, ...answer }]);
      return new GitLabForge({ token: "placeholder-token", fetch: fake.fetch }).mergePullRequest(REPO, 7, sha);
    };
    await merging({ response: { state: "merged" } });
    await expect(merging({ status: 409 })).rejects.toMatchObject({ reason: "moved" });
    await expect(merging({ status: 422 })).rejects.toMatchObject({ reason: "refused" });
    await expect(merging({ status: 404 })).rejects.toBeInstanceOf(GitLabError);
  });
});

describe("GitLabForge reviews", () => {
  it("says where the reviews stand from the approvals", async () => {
    const decisions = await forge("reviews", "listReviewDecisions").listReviewDecisions(REPO, [7, 8, 9]);
    // GitLab calls one with no rule approved, though nobody approved it.
    expect(decisions).toEqual(
      new Map([
        [7, "approved"],
        [8, "review_required"],
      ]),
    );
  });

  const HEAD = "5".repeat(40);

  it("posts each comment as a discussion at the reviewed version, then the body, then the approval", async () => {
    const submitted = await forge("reviews", "submitReview").submitReview(REPO, 7, {
      event: "APPROVE",
      body: "Looks good apart from the contrast.",
      comments: [{ path: "src/themes.ts", line: 12, body: "Check the contrast here." }],
      commitSha: HEAD,
    });
    expect(submitted).toEqual({ url: MR_URL });
    expect(fake?.requests.map((r) => r.url.replace(`${API}/projects/my-group%2Fmy-app/merge_requests/7`, ""))).toEqual([
      "",
      "/versions",
      "/discussions",
      "/notes",
      "/approve",
    ]);
  });

  it("refuses to request changes before posting anything", async () => {
    const review = { event: "REQUEST_CHANGES" as const, body: "No.", comments: [], commitSha: HEAD };
    await expect(forge().submitReview(REPO, 7, review)).rejects.toBeInstanceOf(ForgeUnsupportedError);
    expect(fake?.requests).toEqual([]);
  });

  it("posts nothing when the comments' head is not a version of the merge request", async () => {
    const review = {
      event: "COMMENT" as const,
      body: "Comments.",
      comments: [{ path: "src/themes.ts", line: 12, body: "Here." }],
      commitSha: "9".repeat(40),
    };
    await expect(forge("reviews", "submitReviewAtUnknownHead").submitReview(REPO, 7, review)).rejects.toThrow(
      /no version at 9{40}/,
    );
    expect(fake?.requests.every((r) => r.method === "GET")).toBe(true);
  });
});

describe("GitLabForge review threads", () => {
  it("lists resolvable discussions as threads with their positions", async () => {
    const threads = await forge("threads", "listReviewThreads").listReviewThreads(REPO, 7);
    expect(threads.map((t) => t.id)).toEqual([
      "6a9c1750b37d513a43987b574953fceb50b03ce7",
      "87805b7c09016a7058e91bdbe7b29d1f284a39e6",
      "3f2a0000000000000000000000000000000000aa",
    ]);
    const [open, onOldVersion, general] = threads;

    expect(open).toEqual({
      id: "6a9c1750b37d513a43987b574953fceb50b03ce7",
      resolved: false,
      current: true,
      position: {
        path: "src/theme.ts",
        newLine: 2,
        baseSha: "0".repeat(40),
        headSha: "5".repeat(40),
        startSha: "0".repeat(40),
      },
      comments: [
        {
          id: "1201",
          author: BOT,
          body: "Pushing onto a shared array changes it for every caller.",
          createdAt: "2026-11-02T09:00:00.000Z",
          url: `${MR_URL}#note_1201`,
        },
        expect.objectContaining({ id: "1202", author: DEV_TWO }),
      ],
    });

    // Written against version 301's head; the newest version is 302.
    expect(onOldVersion).toMatchObject({
      resolved: true,
      current: false,
      position: { path: "src/themes.ts", oldPath: "src/old-theme.ts", oldLine: 10, newLine: 10, headSha: "3".repeat(40) },
    });

    expect(general).toMatchObject({ resolved: false, current: true });
    expect(general?.position).toBeUndefined();
  });

  it("replies to a thread and resolves it", async () => {
    const reply = await forge("threads", "replyToThread").replyToThread(
      REPO,
      7,
      "6a9c1750b37d513a43987b574953fceb50b03ce7",
      "Fixed in 6666666.",
    );
    expect(reply).toEqual({
      id: "1203",
      author: DEV_TWO,
      body: "Fixed in 6666666.",
      createdAt: "2026-11-03T09:00:00.000Z",
      url: `${MR_URL}#note_1203`,
    });
    fake?.assertAllUsed();
    await forge("threads", "resolveThread").resolveThread(REPO, 7, "6a9c1750b37d513a43987b574953fceb50b03ce7");
  });
});

describe("GitLabForge checks", () => {
  it("lists the jobs of the commit's latest pipeline", async () => {
    expect(await forge("checks", "listChecks").listChecks(REPO, "3".repeat(40))).toEqual([
      {
        id: "job:9001",
        name: "test",
        status: "completed",
        conclusion: "failure",
        url: "https://gitlab.com/my-group/my-app/-/jobs/9001",
        startedAt: "2026-11-01T08:01:00.000Z",
        completedAt: "2026-11-01T08:05:00.000Z",
      },
      // Allowed to fail: it does not fail the pipeline.
      expect.objectContaining({ id: "job:9002", status: "completed", conclusion: "neutral" }),
      expect.objectContaining({ id: "job:9003", status: "in_progress" }),
      expect.objectContaining({ id: "job:9004", status: "completed", conclusion: "action_required" }),
    ]);
  });

  it("finds a merged-results pipeline through the merge request whose head is the commit", async () => {
    // The pipeline ran on the merge ref's SHA, so the head SHA's lookup finds none.
    expect(await forge("checks", "mergedResults").listChecks(REPO, "6".repeat(40))).toEqual([
      expect.objectContaining({ id: "job:9101", name: "test", status: "completed", conclusion: "success" }),
    ]);
  });

  it("has no checks for a commit without a pipeline", async () => {
    expect(await forge("checks", "noPipeline").listChecks(REPO, "4".repeat(40))).toEqual([]);
  });

  it("gets a job's log", async () => {
    expect(await forge("checks", "getCheckLog").getCheckLog(REPO, "job:9001")).toContain("FAIL test/login.test.ts");
  });

  it("reports a check that is not a job as unsupported", async () => {
    await expect(forge().getCheckLog(REPO, "run:1")).rejects.toBeInstanceOf(ForgeUnsupportedError);
    expect(fake?.requests).toEqual([]);
  });
});

describe("GitLabForge requests", () => {
  it("never reaches the network: an unrecorded request fails", async () => {
    await expect(forge().getIssue(REPO, 1)).rejects.toThrow(/Unrecorded request: GET \/projects\/my-group%2Fmy-app\/issues\/1/);
  });

  it("sends the token in the authorization header only", async () => {
    await forge("merge-requests", "getPullRequest").getPullRequest(REPO, 7);
    const [request] = fake?.requests ?? [];
    expect(request?.headers.get("authorization")).toBe("Bearer placeholder-token");
    expect(request?.url).toBe(`${API}/projects/my-group%2Fmy-app/merge_requests/7`);
  });
});
