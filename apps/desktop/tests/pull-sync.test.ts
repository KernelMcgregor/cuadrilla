import {
  type Check,
  type Forge,
  ForgeAuthError,
  ForgeRateLimitError,
  type PullRequest,
  type RateLimit,
  type ReviewThread,
} from "@openfleet/forge";
import { describe, expect, it, vi } from "vitest";

import { ON_TIME, POLL_MS, PullSync, SLOW_POLL_MS, THREADS_MS } from "../src/main/pullSync";

const REPO = "/work/my-app";

const pull = (number: number, branch: string, fields: Partial<PullRequest> = {}) =>
  ({
    number,
    sourceBranch: branch,
    fromFork: false,
    headSha: `sha${number}`,
    updatedAt: "2026-11-01T08:00:00Z",
    ...fields,
  }) as PullRequest;

const thread = (id: string, resolved = false): ReviewThread => ({
  id,
  resolved,
  current: true,
  comments: [],
});

const check = (conclusion?: Check["conclusion"]): Check => ({
  id: "run:1",
  name: "test",
  status: conclusion ? "completed" : "in_progress",
  ...(conclusion && { conclusion }),
});

/** A host whose answers the test changes, and a sync on it with a clock of its own. */
function setup(remote = "git@github.com:my-org/my-app.git") {
  const host = {
    pulls: [pull(7, "feat/a"), pull(8, "feat/b")],
    checks: [check()],
    threads: [thread("T1")],
    rate: null as RateLimit | null,
  };
  const calls = {
    listPullRequests: vi.fn(async () => host.pulls),
    listChecks: vi.fn(async () => host.checks),
    listReviewThreads: vi.fn(async (_repo: unknown, _number: number) => host.threads),
  };
  const clock = { now: 1_000_000 };
  const folders = { open: [REPO] };
  const changed = vi.fn<(path: string, branches: string[]) => void>();
  const status = vi.fn();
  const forge = vi.fn(
    async () => ({ ...calls, rateLimit: () => host.rate }) as unknown as Forge,
  );
  const sync = new PullSync({
    run: async () => {
      if (remote === "") throw new Error("no such remote");
      return remote;
    },
    forge,
    now: () => clock.now,
    folders: async () => folders.open,
    changed,
    status,
  });
  const after = async (ms: number) => {
    clock.now += ms;
    await sync.poll();
  };
  return { host, calls, clock, folders, changed, status, forge, sync, after };
}

describe("PullSync", () => {
  it("asks about each open pull request once a minute, and only while a folder is open", async () => {
    const { calls, folders, sync, after, changed } = setup();
    await sync.poll();
    expect(calls.listPullRequests).toHaveBeenCalledTimes(1);
    expect(calls.listChecks).toHaveBeenCalledTimes(2);
    await after(5000);
    expect(calls.listPullRequests).toHaveBeenCalledTimes(1);
    await after(POLL_MS);
    expect(calls.listPullRequests).toHaveBeenCalledTimes(2);
    expect(changed).not.toHaveBeenCalled();
    folders.open = [];
    await after(POLL_MS);
    expect(calls.listPullRequests).toHaveBeenCalledTimes(2);
    // Opened again: at once.
    folders.open = [REPO];
    await after(5000);
    expect(calls.listPullRequests).toHaveBeenCalledTimes(3);
  });

  it("tells of a new comment, a finished check, and one opened or closed", async () => {
    const { host, sync, after, changed } = setup();
    await sync.poll();
    host.pulls = [pull(7, "feat/a", { updatedAt: "2026-11-01T09:00:00Z" }), host.pulls[1]];
    await after(POLL_MS);
    expect(changed.mock.calls).toEqual([[REPO, ["feat/a"]]]);
    host.checks = [check("success")];
    await after(POLL_MS);
    expect(changed).toHaveBeenLastCalledWith(REPO, ["feat/a", "feat/b"]);
    host.pulls = [host.pulls[1], pull(9, "feat/c")];
    await after(POLL_MS);
    expect(changed).toHaveBeenLastCalledWith(REPO, ["feat/c", "feat/a"]);
    await after(POLL_MS);
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it("finds a thread resolved on the host within ten minutes, without asking each time", async () => {
    const { host, calls, sync, after, changed } = setup();
    await sync.poll();
    host.threads = [thread("T1", true)];
    await after(POLL_MS);
    expect(calls.listReviewThreads).toHaveBeenCalledTimes(2);
    expect(changed).not.toHaveBeenCalled();
    await after(THREADS_MS);
    expect(calls.listReviewThreads).toHaveBeenCalledTimes(4);
    expect(changed).toHaveBeenCalledWith(REPO, ["feat/a", "feat/b"]);
  });

  it("leaves out forks, and keeps what it knew of checks it can't read", async () => {
    const { host, calls, sync, after, changed } = setup();
    host.pulls = [pull(7, "feat/a"), pull(9, "main", { fromFork: true })];
    await sync.poll();
    expect(calls.listChecks).toHaveBeenCalledTimes(1);
    calls.listChecks.mockRejectedValueOnce(new Error("502"));
    await after(POLL_MS);
    await after(POLL_MS);
    expect(changed).not.toHaveBeenCalled();
  });

  it("slows down near the rate limit, and says so once", async () => {
    const { host, calls, clock, sync, after, status } = setup();
    const resetAt = clock.now + 60 * 60_000;
    host.rate = { limit: 5000, remaining: 900, resetAt };
    await sync.poll();
    expect(status.mock.calls).toEqual([[REPO, { delayed: true, until: null }]]);
    expect(sync.status(REPO)).toEqual({ delayed: true, until: null });
    await after(POLL_MS);
    expect(calls.listPullRequests).toHaveBeenCalledTimes(1);
    host.rate = { limit: 5000, remaining: 4900, resetAt };
    await after(SLOW_POLL_MS);
    expect(calls.listPullRequests).toHaveBeenCalledTimes(2);
    expect(status).toHaveBeenLastCalledWith(REPO, ON_TIME);
    expect(status).toHaveBeenCalledTimes(2);
  });

  it("waits for the limit to start again when little is left", async () => {
    const { host, calls, clock, sync, after, status } = setup();
    const resetAt = clock.now + 30 * 60_000;
    host.rate = { limit: 5000, remaining: 100, resetAt };
    await sync.poll();
    expect(status).toHaveBeenCalledWith(REPO, { delayed: true, until: resetAt });
    await after(29 * 60_000);
    expect(calls.listPullRequests).toHaveBeenCalledTimes(1);
    host.rate = null;
    await after(60_000);
    expect(calls.listPullRequests).toHaveBeenCalledTimes(2);
    expect(sync.status(REPO)).toEqual(ON_TIME);
  });

  it("waits when the host refuses, for every folder on that host", async () => {
    const { calls, clock, folders, sync, after, status } = setup();
    const resetAt = clock.now + 20 * 60_000;
    calls.listChecks.mockRejectedValue(new ForgeRateLimitError("github", resetAt));
    await sync.poll();
    expect(status).toHaveBeenCalledWith(REPO, { delayed: true, until: resetAt });
    folders.open = [REPO, "/work/other"];
    await after(5000);
    expect(calls.listPullRequests).toHaveBeenCalledTimes(1);
    expect(sync.status("/work/other")).toEqual({ delayed: true, until: resetAt });
    calls.listChecks.mockResolvedValue([]);
    await after(20 * 60_000);
    expect(calls.listPullRequests).toHaveBeenCalledTimes(3);
    expect(sync.status(REPO)).toEqual(ON_TIME);
  });

  it("stops blaming the rate limit when it is over and the host can't be reached", async () => {
    const { calls, clock, sync, after } = setup();
    const resetAt = clock.now + 20 * 60_000;
    calls.listPullRequests.mockRejectedValueOnce(new ForgeRateLimitError("github", resetAt));
    await sync.poll();
    expect(sync.status(REPO).until).toBe(resetAt);
    calls.listPullRequests.mockRejectedValueOnce(new Error("offline"));
    await after(20 * 60_000);
    expect(sync.status(REPO)).toEqual(ON_TIME);
  });

  it("asks nothing without a remote, and tries again when signed out", async () => {
    const none = setup("");
    await none.sync.poll();
    expect(none.forge).not.toHaveBeenCalled();

    const { forge, calls, sync, after, status } = setup();
    forge.mockRejectedValueOnce(new ForgeAuthError("Sign in with `gh auth login`."));
    await sync.poll();
    expect(status).not.toHaveBeenCalled();
    await after(POLL_MS);
    expect(calls.listPullRequests).toHaveBeenCalledTimes(1);
  });
});
