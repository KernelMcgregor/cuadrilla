// The draft review of a `review-<N>` lead, on the real GitHub adapter answering from recorded
// responses (./fixtures/forge/reviews.json): reading a draft only reads, and posting sends
// exactly the review the user confirmed.

import { type Forge, GitHubForge } from "@openfleet/forge";
import { type FakeFetch, fakeFetch, type Recording } from "@openfleet/forge/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  checkSubmission,
  type DraftDeps,
  parseDraft,
  placeComments,
  PostedReviews,
  readDraft,
  reviewTaskOf,
  submitDraft,
} from "../src/main/reviewDraft";
import { splitDiff } from "../src/main/diff";
import recordings from "./fixtures/forge/reviews.json";

const SCENARIOS = (recordings as unknown as { github: Record<string, Recording[]> }).github;
const HEAD = "4".repeat(40);
const TASK = { project: "my-app", leadId: "review-8-1a2b", branch: "orch/review-8-1a2b", number: 8 };

let fake: FakeFetch | null = null;

afterEach(() => {
  fake?.assertAllUsed();
  fake = null;
});

function deps(scenario: string | null, answer = { busy: false, text: ANSWER as string | null }): DraftDeps {
  return {
    // The origin remote, and the lead branch at the commit the team reviewed.
    run: vi.fn(async (args: string[]) =>
      args[0] === "rev-parse" ? `${HEAD}\n` : "git@github.com:my-org/my-app.git\n",
    ),
    forge: vi.fn(async (): Promise<Forge> => {
      fake = fakeFetch("https://api.github.com", scenario === null ? [] : SCENARIOS[scenario]!);
      return new GitHubForge({ token: "placeholder-token", fetch: fake.fetch });
    }),
    now: () => 0,
    answer: vi.fn(async () => answer),
    posted: new PostedReviews(),
  };
}

const ANSWER = [
  "I checked the login and its tests.",
  "",
  "```json",
  JSON.stringify({
    summary: "Resets the session, but not on a failed sign-in.",
    event: "REQUEST_CHANGES",
    comments: [
      { path: "src/login.ts", line: 11, body: "Reset after a failed sign-in too." },
      { path: "src/session.ts", line: 3, body: "This file isn't in the diff." },
    ],
  }),
  "```",
].join("\n");

describe("parseDraft", () => {
  it("takes the last json block", () => {
    const earlier = '```json\n{"summary": "An example.", "event": "APPROVE"}\n```\n';
    expect(parseDraft(earlier + ANSWER)).toEqual({
      event: "REQUEST_CHANGES",
      body: "Resets the session, but not on a failed sign-in.",
      comments: [
        { path: "src/login.ts", line: 11, body: "Reset after a failed sign-in too." },
        { path: "src/session.ts", line: 3, body: "This file isn't in the diff." },
      ],
    });
  });

  it("makes an answer without a block, or with a broken one, the body of a comment", () => {
    expect(parseDraft("  Looks fine to me.  ")).toEqual({
      event: "COMMENT",
      body: "Looks fine to me.",
      comments: [],
    });
    const broken = "Review:\n```json\n{ not json\n```";
    expect(parseDraft(broken)).toEqual({ event: "COMMENT", body: broken, comments: [] });
  });

  it("drops comments without a file, a line or text, and an unknown verdict", () => {
    const block = JSON.stringify({
      summary: "Some.",
      event: "MERGE",
      comments: [
        { path: "./src/a.ts", line: 2, body: "Kept." },
        { path: "", line: 2, body: "No file." },
        { path: "src/a.ts", line: 0, body: "No line." },
        { path: "src/a.ts", line: 2.5, body: "Not a line." },
        { path: "src/a.ts", line: 2, body: " " },
        "text",
      ],
    });
    expect(parseDraft("```json\n" + block + "\n```")).toEqual({
      event: "COMMENT",
      body: "Some.",
      comments: [{ path: "src/a.ts", line: 2, body: "Kept." }],
    });
  });
});

describe("placeComments", () => {
  const files = splitDiff(
    "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n",
  );

  it("keeps comments on the new file's lines the diff shows and moves the rest into the body", () => {
    const comments = [
      { path: "src/a.ts", line: 1, body: "Context line." },
      { path: "src/a.ts", line: 2, body: "Added line." },
      { path: "src/a.ts", line: 9, body: "Far away." },
      { path: "src/b.ts", line: 1, body: "Other file." },
    ];
    expect(placeComments(files, "Summary.", comments)).toEqual({
      body: "Summary.\n\n**On lines outside the diff:**\n\n- `src/a.ts:9`: Far away.\n- `src/b.ts:1`: Other file.",
      comments: comments.slice(0, 2),
    });
  });
});

describe("reviewTaskOf", () => {
  const state = {
    projects: [
      {
        name: "my-app",
        agents: [
          { id: "review-8-1a2b", name: "review-8", branch: "orch/review-8-1a2b", parent_id: null },
          { id: "reviewer-3f2a", name: "reviewer", branch: null, parent_id: "review-8-1a2b" },
          { id: "issue-12-9c0d", name: "issue-12", branch: "orch/issue-12-9c0d", parent_id: null },
        ],
      },
    ],
  };

  it("finds the review of the lead and of its team, and nothing for other tasks", () => {
    const review = TASK;
    expect(reviewTaskOf(state, "review-8-1a2b")).toEqual(review);
    expect(reviewTaskOf(state, "reviewer-3f2a")).toEqual(review);
    expect(reviewTaskOf(state, "issue-12-9c0d")).toBeNull();
    expect(reviewTaskOf(state, "missing")).toBeNull();
  });

  it("finds whose pull request it is in a folder of several repositories", () => {
    const repos = [{ name: "front-end", branch: "orch/r", base: "a".repeat(40), changed: false }];
    const lead = (name: string) => ({ id: "r", name, role: "lead", branch: "", repos });
    const state = (name: string) => ({ projects: [{ name: "my-app", agents: [lead(name)] }] });
    expect(reviewTaskOf(state("review-front-end-8"), "r")).toEqual({
      ...{ project: "my-app", leadId: "r", branch: "orch/r", number: 8, repo: "front-end" },
    });
    // A lead that only sounds like one.
    expect(reviewTaskOf(state("review-login-8"), "r")).toBeNull();
    expect(reviewTaskOf(state("review-8"), "r")).toBeNull();
  });
});

describe("readDraft", () => {
  it("makes the draft from the answer and the pull request, reading only", async () => {
    const result = await readDraft(deps("draft"), "/work/my-app", TASK);
    expect(result).toEqual({
      ok: true,
      draft: {
        kind: "github",
        host: "github.com",
        number: 8,
        title: "fix: login after reset",
        url: "https://github.com/my-org/my-app/pull/8",
        headSha: HEAD,
        moved: null,
        event: "REQUEST_CHANGES",
        body:
          "Resets the session, but not on a failed sign-in.\n\n**On lines outside the diff:**\n\n" +
          "- `src/session.ts:3`: This file isn't in the diff.",
        comments: [{ path: "src/login.ts", line: 11, body: "Reset after a failed sign-in too." }],
        posted: null,
      },
    });
    expect(fake?.requests.map((r) => r.method)).toEqual(["GET", "GET"]);
  });

  it("keeps the reviewed commit, and says so when the pull request has moved on since", async () => {
    const d = deps("draft");
    vi.mocked(d.run).mockImplementation(async (args: string[]) =>
      args[0] === "rev-parse" ? `${"3".repeat(40)}\n` : "git@github.com:my-org/my-app.git\n",
    );
    const result = await readDraft(d, "/work/my-app", TASK);
    expect(result).toMatchObject({
      ok: true,
      draft: { headSha: "3".repeat(40), moved: expect.stringContaining("#8 has new commits") },
    });
    expect(d.run).toHaveBeenCalledWith(
      ["rev-parse", "--verify", "refs/heads/orch/review-8-1a2b^{commit}"],
      "/work/my-app",
    );
  });

  it("has no draft while the team works or before the lead answers, and asks the host nothing", async () => {
    const working = deps(null, { busy: true, text: ANSWER });
    expect(await readDraft(working, "/work/my-app", TASK)).toEqual({
      ok: true,
      draft: null,
      reason: "The review team is still working.",
    });
    const silent = deps(null, { busy: false, text: null });
    expect(await readDraft(silent, "/work/my-app", TASK)).toEqual({
      ok: true,
      draft: null,
      reason: "The review lead hasn't answered yet.",
    });
    expect(working.forge).not.toHaveBeenCalled();
    expect(silent.forge).not.toHaveBeenCalled();
  });
});

describe("submitDraft", () => {
  const confirmed = {
    event: "REQUEST_CHANGES",
    body: "Resets the session, but not on a failed sign-in.",
    comments: [{ path: "src/login.ts", line: 11, body: "Reset after a failed sign-in too." }],
    commitSha: HEAD,
  };

  it("posts the confirmed review at the reviewed head", async () => {
    expect(await submitDraft(deps("submitDraft"), "/work/my-app", TASK, confirmed)).toEqual({
      ok: true,
      url: "https://github.com/my-org/my-app/pull/8#pullrequestreview-4002",
    });
  });

  it("remembers the posted review: a read shows it as posted, and it isn't posted twice", async () => {
    const d = deps("submitDraft");
    const url = "https://github.com/my-org/my-app/pull/8#pullrequestreview-4002";
    expect(await submitDraft(d, "/work/my-app", TASK, confirmed)).toEqual({ ok: true, url });
    fake?.assertAllUsed();

    const again = deps(null);
    again.posted = d.posted;
    expect(await submitDraft(again, "/work/my-app", TASK, confirmed)).toEqual({
      ok: false,
      error: `This review is already posted: ${url}`,
    });
    expect(again.forge).not.toHaveBeenCalled();

    const read = deps("draft");
    read.posted = d.posted;
    expect(await readDraft(read, "/work/my-app", TASK)).toMatchObject({
      ok: true,
      // What was posted, not the answer again: its text has no lines outside the diff.
      draft: { posted: url, event: confirmed.event, body: confirmed.body, comments: confirmed.comments },
    });
  });

  it("remembers a review per lead and commit, and not one the host refused", async () => {
    const d = deps("movedPullRequest");
    expect(await submitDraft(d, "/work/my-app", TASK, confirmed)).toMatchObject({ ok: false });
    expect(d.posted.get(TASK.leadId, HEAD)).toBeNull();
    d.posted.set(TASK.leadId, HEAD, { url: "https://example.invalid/r/1", event: "COMMENT", body: "x", comments: [] });
    expect(d.posted.get("review-9-3f2a", HEAD)).toBeNull();
    expect(d.posted.get(TASK.leadId, "3".repeat(40))).toBeNull();
  });

  it("posts nothing once the pull request has new commits", async () => {
    const result = await submitDraft(deps("movedPullRequest"), "/work/my-app", TASK, confirmed);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("#8 has new commits") });
    expect(fake?.requests.map((r) => r.method)).toEqual(["GET"]);
  });

  it("posts nothing for a draft of another commit than the one the team reviewed", async () => {
    const d = deps(null);
    const result = await submitDraft(d, "/work/my-app", TASK, { ...confirmed, commitSha: "5".repeat(40) });
    expect(result).toEqual({
      ok: false,
      error: "The draft is not of the commit the team reviewed: refresh it.",
    });
    expect(d.forge).not.toHaveBeenCalled();
  });

  it("posts nothing that isn't a whole review", async () => {
    const d = deps(null);
    for (const bad of [
      null,
      { ...confirmed, event: "MERGE" },
      { ...confirmed, commitSha: "main" },
      { ...confirmed, comments: [{ path: "src/login.ts", line: -1, body: "x" }] },
      { ...confirmed, event: "COMMENT", body: " ", comments: [] },
    ]) {
      expect(await submitDraft(d, "/work/my-app", TASK, bad)).toMatchObject({ ok: false });
    }
    expect(d.forge).not.toHaveBeenCalled();
  });

  it("takes an approval without text", () => {
    expect(checkSubmission({ event: "APPROVE", body: "", comments: [], commitSha: HEAD })).toEqual({
      event: "APPROVE",
      body: "",
      comments: [],
      commitSha: HEAD,
    });
  });
});
