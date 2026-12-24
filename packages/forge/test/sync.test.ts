// What keeping pull requests in sync needs of GitHub: who a comment is from, comments outside
// the threads, answers that cost nothing when nothing changed, and the rate limit.

import { afterEach, describe, expect, it, vi } from "vitest";

import { ForgeRateLimitError, GitHubForge, GitLabForge, ResponseCache } from "../src/index.js";
import type { RepoRef } from "../src/index.js";
import { type FakeFetch, fakeFetch, loadRecordings } from "./fake-fetch.js";

const REPO: RepoRef = { owner: "my-org", name: "my-app" };
const RESET = 1_798_000_000_000;

let fake: FakeFetch | undefined;

function forge(scenario: string, responses?: ResponseCache): GitHubForge {
  const url = new URL("fixtures/github/sync.json", import.meta.url);
  fake = fakeFetch("https://api.github.com", loadRecordings(url, scenario));
  return new GitHubForge({ token: "placeholder-token", fetch: fake.fetch, ...(responses && { responses }) });
}

const tags = () => fake!.requests.map((r) => r.headers.get("if-none-match"));

afterEach(() => {
  fake?.assertAllUsed();
  fake = undefined;
  vi.useRealTimers();
});

describe("comments from people and bots", () => {
  it("reads a bot's suggestion on several lines, and who may be trusted", async () => {
    const [bot, visitor, outdated] = await forge("threads").listReviewThreads(REPO, 7);
    expect(bot?.position).toMatchObject({ path: "src/theme.ts", startLine: 2, newLine: 4 });
    expect(bot?.comments[0]?.author).toMatchObject({ login: "coderabbitai[bot]", isBot: true });
    expect(bot?.comments[0]?.body).toContain("```suggestion\n");
    expect(bot?.comments.map((c) => c.association)).toEqual(["outside", "collaborator"]);
    // A past contributor has no access to the repository.
    expect(visitor?.comments[0]?.association).toBe("outside");
    expect(visitor?.position).not.toHaveProperty("startLine");
    expect(outdated?.position).toMatchObject({ startLine: 7, newLine: 9 });
  });

  it("lists plain comments and reviews' texts by time, without empty or unsent reviews", async () => {
    const plain = await forge("plainComments").listPlainComments(REPO, 7);
    expect(plain.map((t) => [t.id, t.plain, t.comments[0]?.author.login, t.comments[0]?.association])).toEqual([
      ["comment:501", true, "coderabbitai[bot]", "outside"],
      ["review:601", true, "coderabbitai[bot]", "outside"],
      ["comment:502", true, "visitor", "outside"],
    ]);
  });

  it("comments on the pull request", async () => {
    const added = await forge("addComment").addPullRequestComment(REPO, 7, "Yes, it does.");
    expect(added).toMatchObject({ id: "503", body: "Yes, it does.", association: "collaborator" });
  });
});

describe("conditional requests", () => {
  it("asks with the last ETag, and gives the kept answer when nothing changed", async () => {
    const responses = new ResponseCache();
    const github = forge("unchanged", responses);
    const first = await github.getPullRequest(REPO, 7);
    expect(await github.getPullRequest(REPO, 7)).toEqual(first);
    expect(tags()).toEqual([null, '"abc"']);
  });

  it("takes a changed answer, and asks with its ETag next", async () => {
    const github = forge("changed", new ResponseCache());
    await github.getPullRequest(REPO, 7);
    const title = "feat: dark and dim themes";
    expect((await github.getPullRequest(REPO, 7)).title).toBe(title);
    expect((await github.getPullRequest(REPO, 7)).title).toBe(title);
    expect(tags()).toEqual([null, '"abc"', '"def"']);
  });

  it("gives a paged list again whole", async () => {
    const github = forge("unchangedList", new ResponseCache());
    const first = await github.listChecks(REPO, "3".repeat(40));
    expect(first).toHaveLength(1);
    expect(await github.listChecks(REPO, "3".repeat(40))).toEqual(first);
  });

  it("keeps the answers used last, and none without an ETag or too long", () => {
    const cache = new ResponseCache(2);
    const answer = (data: unknown, etag?: string) => ({ status: 200, url: "", headers: { etag }, data });
    cache.keep("a", answer(1, "a"));
    cache.keep("b", answer(2, "b"));
    cache.read("a");
    cache.keep("c", answer(3, "c"));
    expect(["a", "b", "c"].map((key) => cache.read(key)?.headers.etag ?? null)).toEqual(["a", null, "c"]);
    cache.keep("a", answer(4));
    cache.keep("c", answer("x".repeat(600 * 1024), "c2"));
    expect(["a", "c"].map((key) => cache.read(key)?.headers.etag ?? null)).toEqual([null, null]);
  });
});

describe("the rate limit", () => {
  const refusal = async (scenario: string) => {
    try {
      await forge(scenario).getPullRequest(REPO, 7);
    } catch (error) {
      return error;
    }
    throw new Error("not refused");
  };

  it("says when a used-up limit starts again", async () => {
    const error = await refusal("rateLimited");
    expect(error).toBeInstanceOf(ForgeRateLimitError);
    expect((error as ForgeRateLimitError).resetAt).toBe(RESET);
    expect((error as Error).message).toBe("GitHub's rate limit is reached until 2026-12-23 04:26 UTC.");
  });

  it("waits as long as it is told to when it went too fast", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 1000 });
    expect(await refusal("tooFast")).toMatchObject({ name: "ForgeRateLimitError", resetAt: 121_000 });
  });

  it("leaves a refusal about permissions as it is", async () => {
    expect(await refusal("forbidden")).not.toBeInstanceOf(ForgeRateLimitError);
  });

  it("knows GraphQL's refusal, which comes as a 200", async () => {
    const error = await forge("graphqlLimited")
      .listReviewThreads(REPO, 7)
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ name: "ForgeRateLimitError", resetAt: RESET });
  });

  it("gives the limit closest to its end, REST's or GraphQL's", async () => {
    const github = forge("twoLimits");
    expect(github.rateLimit()).toBeNull();
    await github.getPullRequest(REPO, 7);
    expect(github.rateLimit()).toEqual({ limit: 5000, remaining: 4000, resetAt: RESET });
    await github.resolveThread(REPO, 7, "T");
    expect(github.rateLimit()?.remaining).toBe(900);
  });

  it("knows GitLab's refusal", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 1000 });
    fake = fakeFetch("https://gitlab.com/api/v4", [
      { method: "GET", path: "/user", status: 429, headers: { "retry-after": "30" }, response: "Retry later" },
    ]);
    const gitlab = new GitLabForge({ token: "placeholder-token", fetch: fake.fetch });
    await expect(gitlab.currentUser()).rejects.toMatchObject({ forge: "gitlab", resetAt: 31_000 });
  });
});

describe("GitLab's plain comments", () => {
  it("lists the notes outside the threads, without events", async () => {
    const url = new URL("fixtures/gitlab/threads.json", import.meta.url);
    const recordings = loadRecordings(url, "listReviewThreads").filter((r) => !r.path.endsWith("/versions"));
    fake = fakeFetch("https://gitlab.com/api/v4", recordings);
    const gitlab = new GitLabForge({ token: "placeholder-token", fetch: fake.fetch });
    const plain = await gitlab.listPlainComments({ owner: "my-group", name: "my-app" }, 7);
    expect(plain.every((t) => t.plain && t.id.startsWith("note:"))).toBe(true);
    expect(plain.flatMap((t) => t.comments.map((c) => c.body))).toEqual(["Looks good overall."]);
    // GitLab doesn't say who is a member of the project here.
    expect(plain[0]?.comments[0]).not.toHaveProperty("association");
  });
});
