import {
  ForgeAuthError,
  type Check,
  type Forge,
  type PullRequest,
  type ReviewThread,
} from "@openfleet/forge";
import { describe, expect, it, vi } from "vitest";

import { parseRemote, PullReader, type PullDeps, summariseChecks } from "../src/main/forge";
import { serviceChecks } from "../src/main/serviceChecks";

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
    markPullRequestReady: unused,
    mergePullRequest: unused,
    requestReview: unused,
    submitReview: unused,
    replyToThread: unused,
    resolveThread: unused,
    getCheckLog: unused,
    listPlainComments: unused,
    listReviewDecisions: vi.fn(async () => new Map([[7, "approved" as const]])),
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

describe("serviceChecks", () => {
  const watched = (state: string, error: string | null = null, head = "sha7") => ({
    pull_checks: [{ chat: "lead-1", head, state, checks: [{ id: "run:1", state }], error }],
  });

  it("gives what agentd knows of a commit's checks", () => {
    const states = ["not_started", "running", "passed", "failed", "none"];
    expect(states.map((state) => serviceChecks(watched(state), "sha7")?.state)).toEqual([
      "pending",
      "pending",
      "passed",
      "failed",
      "none",
    ]);
    const print = (state: string) => serviceChecks(watched(state), "sha7")?.print;
    expect(print("not_started")).not.toBe(print("running"));
  });

  it("gives null for what agentd doesn't watch or couldn't read, and for an older agentd", () => {
    expect(serviceChecks(watched("passed"), "sha8")).toBeNull();
    expect(serviceChecks(watched("passed", "offline"), "sha7")).toBeNull();
    expect(serviceChecks(watched("unheard of"), "sha7")).toBeNull();
    expect(serviceChecks({ projects: [] }, "sha7")).toBeNull();
    expect(serviceChecks(null, "sha7")).toBeNull();
  });
});

describe("PullReader", () => {
  it("takes the checks agentd watches from there, without asking the host", async () => {
    const forge = fakeForge();
    const known = (head: string) =>
      head === "sha7" ? { state: "failed" as const, print: "" } : null;
    const result = await new PullReader({ ...deps(forge), known }).read("/work/my-app");
    expect(result.ok && result.pulls.map((each) => each.checks)).toEqual(["failed", "pending"]);
    expect(vi.mocked(forge.listChecks).mock.calls.map(([, sha]) => sha)).toEqual(["sha8"]);
  });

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
          review: "approved",
        },
        {
          branch: "orch/lead-1a2b",
          number: 8,
          title: "Change 8",
          url: "https://github.com/my-org/my-app/pull/8",
          draft: true,
          checks: "pending",
          unresolved: 0,
          review: null,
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

describe("PullReader's reviews", () => {
  it("asks only about those the list says nothing of, and does without an answer", async () => {
    const forge = fakeForge({
      listPullRequests: vi.fn(async () => [
        { ...pull(7, "a"), review: "changes_requested" as const },
        pull(9, "b"),
      ]),
      listReviewDecisions: vi.fn(async () => Promise.reject(new Error("boom"))),
    });
    const result = await new PullReader(deps(forge)).read("/work/my-app");
    expect(forge.listReviewDecisions).toHaveBeenCalledWith(expect.anything(), [9]);
    expect(result.ok && result.pulls.map((each) => each.review)).toEqual(["changes_requested", null]);
  });
});

describe("PullReader.branchChecks", () => {
  /** `refs`: each ref with its commit, and what a local branch tracks. */
  const withRefs = (forge: Forge, refs: [ref: string, head: string, upstream?: string][]) => {
    const d = deps(forge);
    const origin = d.run;
    d.run = vi.fn(async (args: string[], cwd: string) =>
      args[0] === "for-each-ref"
        ? refs
            .map(([ref, head, upstream = ""]) =>
              [ref, head, ref.endsWith("/HEAD") ? "refs/remotes/origin/main" : "", upstream].join("\0"),
            )
            .join("\n")
        : origin(args, cwd),
    );
    return d;
  };
  const O = "refs/remotes/origin/";
  const REFS: [string, string, string?][] = [
    ["refs/heads/main", "local", `${O}main`],
    ["refs/heads/mine", "local", `${O}theirs`],
    ["refs/heads/same", "local"],
    ["refs/heads/never-pushed", "local"],
    ["refs/heads/orch/lead-1a2b", "local"],
    [`${O}HEAD`, "sha7"],
    [`${O}main`, "sha7"],
    [`${O}theirs`, "running"],
    [`${O}same`, "empty"],
    [`${O}orch/lead-1a2b`, "sha8"],
  ];
  const answers = () =>
    vi.fn(async (_repo: unknown, sha: string) =>
      sha === "sha7" ? [check("completed", "success")] : sha === "empty" ? [] : [check("in_progress")],
    );

  it("gives the pushed commit's checks, by the names here and there", async () => {
    const forge = fakeForge({ listChecks: answers() });
    // orch/lead-1a2b has a pull request, which has its checks; never-pushed has none to show.
    expect(await new PullReader(withRefs(forge, REFS)).branchChecks("/work/my-app")).toEqual({
      "origin/main": "passed",
      main: "passed",
      "origin/theirs": "pending",
      mine: "pending",
      "origin/same": "none",
      same: "none",
    });
  });

  it("asks again soon about checks that run, and later about those that ended", async () => {
    const listChecks = answers();
    const d = withRefs(fakeForge({ listChecks, listPullRequests: async () => [] }), REFS.slice(0, 8));
    const reader = new PullReader(d);
    await reader.branchChecks("/work/my-app");
    await reader.branchChecks("/work/my-app");
    expect(listChecks.mock.calls.map(([, sha]) => sha)).toEqual(["sha7", "running"]);
    d.clock.now = 61_000;
    await reader.branchChecks("/work/my-app");
    expect(listChecks.mock.calls.map(([, sha]) => sha).slice(2)).toEqual(["running"]);
    d.clock.now = 11 * 60_000;
    await reader.branchChecks("/work/my-app");
    expect(listChecks.mock.calls.map(([, sha]) => sha).slice(3)).toEqual(["sha7", "running"]);
  });

  it("asks once for a commit two readers want, and seldom when there is no CI", async () => {
    const listChecks = answers();
    const d = withRefs(fakeForge({ listChecks, listPullRequests: async () => [] }), [[`${O}same`, "empty"]]);
    const reader = new PullReader(d);
    const both = [reader.branchChecks("/work/my-app"), reader.branchChecks("/work/my-app")];
    expect(await Promise.all(both)).toEqual([{ "origin/same": "none" }, { "origin/same": "none" }]);
    expect(listChecks).toHaveBeenCalledTimes(1);
    d.clock.now = 61_000; // the checks may not have started: asked again soon
    await reader.branchChecks("/work/my-app");
    expect(listChecks).toHaveBeenCalledTimes(2);
    d.clock.now = 300_000; // it has none
    await reader.branchChecks("/work/my-app");
    expect(listChecks).toHaveBeenCalledTimes(2);
  });

  it("asks about 20 branches at most, and nothing without a sign-in", async () => {
    const many = Array.from({ length: 30 }, (_, i): [string, string] => [`${O}b${i}`, `c${i}`]);
    const listChecks = answers();
    const d = withRefs(fakeForge({ listChecks }), many);
    expect(Object.keys(await new PullReader(d).branchChecks("/work/my-app"))).toHaveLength(20);
    expect(listChecks).toHaveBeenCalledTimes(22); // the two pull requests' too
    d.forge = vi.fn(async () => Promise.reject(new ForgeAuthError("Sign in.")));
    expect(await new PullReader(d).branchChecks("/work/my-app")).toEqual({});
  });
});
