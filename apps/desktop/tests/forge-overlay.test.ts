import {
  ForgeAuthError,
  type Check,
  type Forge,
  type PullRequest,
  type ReviewThread,
} from "@openfleet/forge";
import { describe, expect, it, vi } from "vitest";

import { parseRemote, PullReader, type PullDeps, summariseChecks } from "../src/main/forge";

describe("parseRemote", () => {
  it("reads GitHub and GitLab remotes over SSH and HTTPS", () => {
    expect(parseRemote("git@github.com:my-org/my-app.git")).toEqual({
      kind: "github",
      host: "github.com",
      repo: { owner: "my-org", name: "my-app" },
    });
    expect(parseRemote("https://github.com/my-org/my-app")).toEqual({
      kind: "github",
      host: "github.com",
      repo: { owner: "my-org", name: "my-app" },
    });
    expect(parseRemote("ssh://git@gitlab.com/my-group/sub/my-app.git")).toEqual({
      kind: "gitlab",
      host: "gitlab.com",
      repo: { owner: "my-group/sub", name: "my-app" },
    });
    expect(parseRemote("https://token@gitlab.example.com/my-group/my-app.git\n")).toEqual({
      kind: "gitlab",
      host: "gitlab.example.com",
      repo: { owner: "my-group", name: "my-app" },
    });
  });

  it("gives null for another host or something that isn't a remote URL", () => {
    expect(parseRemote("git@git.example.com:my-org/my-app.git")).toBeNull();
    expect(parseRemote("/srv/git/my-app.git")).toBeNull();
    expect(parseRemote("https://github.com/my-app")).toBeNull();
  });
});

const check = (status: Check["status"], conclusion?: Check["conclusion"]): Check => ({
  id: "1",
  name: "test",
  status,
  conclusion,
});

describe("summariseChecks", () => {
  it("fails on any failure, waits on any running check, and passes otherwise", () => {
    expect(summariseChecks([])).toBe("none");
    expect(summariseChecks([check("completed", "success"), check("completed", "skipped")])).toBe(
      "passed",
    );
    expect(summariseChecks([check("completed", "success"), check("in_progress")])).toBe("pending");
    expect(summariseChecks([check("queued"), check("completed", "failure")])).toBe("failed");
    expect(summariseChecks([check("completed", "timed_out")])).toBe("failed");
  });
});

function pull(number: number, branch: string, fromFork = false): PullRequest {
  const user = { login: "dev", isBot: false };
  return {
    number,
    title: `Change ${number}`,
    body: "",
    state: "open",
    draft: number === 8,
    author: user,
    sourceBranch: branch,
    targetBranch: "main",
    fromFork,
    headSha: `sha${number}`,
    baseSha: "base",
    labels: [],
    assignees: [],
    reviewers: [],
    createdAt: "2026-01-01T12:00:00Z",
    updatedAt: "2026-01-01T12:00:00Z",
    url: `https://github.com/my-org/my-app/pull/${number}`,
  };
}

const thread = (id: string, resolved: boolean): ReviewThread => ({
  id,
  resolved,
  current: true,
  comments: [],
});

function fakeForge(overrides: Partial<Forge> = {}): Forge {
  const unused = () => Promise.reject(new Error("not used"));
  return {
    kind: "github",
    listPullRequests: vi.fn(async () => [pull(7, "task/m5-git"), pull(8, "orch/lead-1a2b")]),
    listChecks: vi.fn(async (_repo, sha: string) =>
      sha === "sha7" ? [check("completed", "success")] : [check("in_progress")],
    ),
    listReviewThreads: vi.fn(async (_repo, number: number) =>
      number === 7 ? [thread("a", false), thread("b", true), thread("c", false)] : [],
    ),
    listIssues: unused,
    getIssue: unused,
    createIssue: unused,
    listIssueComments: unused,
    addIssueComment: unused,
    setIssueLabels: unused,
    setIssueAssignees: unused,
    listBlockers: unused,
    currentUser: unused,
    getPullRequest: unused,
    getPullRequestDiff: unused,
    createPullRequest: unused,
    mergePullRequest: unused,
    requestReview: unused,
    submitReview: unused,
    replyToThread: unused,
    resolveThread: unused,
    getCheckLog: unused,
    listPlainComments: unused,
    addPullRequestComment: unused,
    rateLimit: () => null,
    ...overrides,
  };
}

function deps(
  forge: Forge,
  remote = "git@github.com:my-org/my-app.git",
): PullDeps & {
  clock: { now: number };
} {
  const clock = { now: 0 };
  return {
    clock,
    run: vi.fn(async (args: string[]) => {
      if (args.join(" ") !== "remote get-url origin") throw new Error("unexpected git call");
      return `${remote}\n`;
    }),
    forge: vi.fn(async () => forge),
    now: () => clock.now,
  };
}

describe("PullReader", () => {
  it("gives each open pull request's number, checks and unresolved threads", async () => {
    const forge = fakeForge();
    const d = deps(forge);
    const result = await new PullReader(d).read("/work/my-app");
    expect(d.forge).toHaveBeenCalledWith("github", "github.com");
    expect(forge.listPullRequests).toHaveBeenCalledWith(
      { owner: "my-org", name: "my-app" },
      { state: "open", limit: 100 },
    );
    expect(result).toEqual({
      ok: true,
      host: "github.com",
      pulls: [
        {
          branch: "task/m5-git",
          number: 7,
          title: "Change 7",
          url: "https://github.com/my-org/my-app/pull/7",
          draft: false,
          checks: "passed",
          unresolved: 2,
        },
        {
          branch: "orch/lead-1a2b",
          number: 8,
          title: "Change 8",
          url: "https://github.com/my-org/my-app/pull/8",
          draft: true,
          checks: "pending",
          unresolved: 0,
        },
      ],
    });
  });

  it("leaves out a pull request from a fork, even one whose branch matches a local one", async () => {
    const forge = fakeForge({
      listPullRequests: vi.fn(async () => [pull(7, "task/m5-git"), pull(9, "main", true)]),
    });
    const result = await new PullReader(deps(forge)).read("/work/my-app");
    expect(result.ok && result.pulls.map((p) => [p.number, p.branch])).toEqual([[7, "task/m5-git"]]);
    expect(forge.listChecks).toHaveBeenCalledTimes(1);
  });

  it("keeps a pull request whose checks or threads can't be read", async () => {
    const forge = fakeForge({
      listChecks: vi.fn(async () => Promise.reject(new Error("boom"))),
      listReviewThreads: vi.fn(async () => Promise.reject(new Error("boom"))),
    });
    const result = await new PullReader(deps(forge)).read("/work/my-app");
    expect(result.ok && result.pulls.map((p) => [p.number, p.checks, p.unresolved])).toEqual([
      [7, "unknown", null],
      [8, "unknown", null],
    ]);
  });

  it("reads again only after a minute", async () => {
    const forge = fakeForge();
    const d = deps(forge);
    const reader = new PullReader(d);
    await reader.read("/work/my-app");
    d.clock.now = 59_000;
    await reader.read("/work/my-app");
    expect(forge.listPullRequests).toHaveBeenCalledTimes(1);
    d.clock.now = 61_000;
    await reader.read("/work/my-app");
    expect(forge.listPullRequests).toHaveBeenCalledTimes(2);
  });

  it("says when there is no origin remote", async () => {
    const d = deps(fakeForge());
    d.run = vi.fn(async () => Promise.reject(new Error("git remote failed")));
    expect(await new PullReader(d).read("/work/my-app")).toEqual({
      ok: false,
      error: "The repo has no origin remote, so it has no pull requests to show.",
    });
  });

  it("says when the host isn't supported", async () => {
    const d = deps(fakeForge(), "git@git.example.com:my-org/my-app.git");
    expect(await new PullReader(d).read("/work/my-app")).toEqual({
      ok: false,
      error: "Pull requests from git.example.com aren't supported yet.",
    });
  });

  it("passes on how to sign in, and nothing of other failures", async () => {
    const d = deps(fakeForge());
    d.forge = vi.fn(async () =>
      Promise.reject(new ForgeAuthError("Sign in with `gh auth login`.")),
    );
    expect(await new PullReader(d).read("/work/my-app")).toEqual({
      ok: false,
      error: "Sign in with `gh auth login`.",
    });

    const failing = fakeForge({
      listPullRequests: vi.fn(async () => Promise.reject(new Error("401 Bad credentials: ghp_x"))),
    });
    const result = await new PullReader(deps(failing)).read("/work/my-app");
    expect(result).toEqual({
      ok: false,
      error: "Couldn't read the pull requests from github.com.",
    });
  });

  it("reads again after a failure without waiting", async () => {
    const forge = fakeForge();
    const d = deps(forge);
    const flaky = vi
      .fn<Forge["listPullRequests"]>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue([]);
    forge.listPullRequests = flaky;
    const reader = new PullReader(d);
    expect((await reader.read("/work/my-app")).ok).toBe(false);
    expect(await reader.read("/work/my-app")).toEqual({ ok: true, host: "github.com", pulls: [] });
  });
});
