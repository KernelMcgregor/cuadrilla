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

import type { KnownChecks } from "../src/main/serviceChecks";
import { FolderSync, joinStatus, ON_TIME, POLL_MS, PullSync, SLOW_POLL_MS, THREADS_MS } from "../src/main/pullSync";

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
    listChecks: vi.fn(async (_repo: unknown, _sha: string) => host.checks),
    listReviewThreads: vi.fn(async (_repo: unknown, _number: number) => host.threads),
  };
  const clock = { now: 1_000_000 };
  const folders = { open: [REPO] };
  const changed = vi.fn<(path: string, branches: string[]) => void>();
  const status = vi.fn();
  const forge = vi.fn(
    async () => ({ ...calls, rateLimit: () => host.rate }) as unknown as Forge,
  );
  const known = vi.fn<(head: string) => KnownChecks | null>(() => null);
  const sync = new PullSync({
    known,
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
  return { host, calls, clock, folders, changed, status, forge, sync, after, known };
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

  it("takes the checks agentd watches from there, as soon as they change, without asking", async () => {
    const { calls, sync, after, changed, known } = setup();
    const running: KnownChecks = { state: "pending", print: "running" };
    known.mockImplementation((head) => (head === "sha7" ? running : null));
    await sync.poll();
    expect(calls.listChecks.mock.calls).toEqual([[expect.anything(), "sha8"]]);
    await after(5000);
    expect(changed).not.toHaveBeenCalled();
    running.print = "failed";
    await after(5000);
    expect(changed.mock.calls).toEqual([[REPO, ["feat/a"]]]);
    expect(calls.listPullRequests).toHaveBeenCalledTimes(1);
    // The next look at the host finds nothing that was not told yet.
    await after(POLL_MS);
    expect(calls.listPullRequests).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenCalledTimes(1);
    // agentd no longer reads it: the app asks the host itself again.
    known.mockImplementation(() => null);
    await after(POLL_MS);
    expect(calls.listChecks).toHaveBeenLastCalledWith(expect.anything(), "sha8");
    expect(calls.listChecks.mock.calls.slice(-2).map((call: unknown[]) => call[1])).toContain("sha7");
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

describe("joinStatus", () => {
  it("is delayed when any repository is, until the last asks again", () => {
    const late = (until: number | null) => ({ delayed: true, until });
    const onTime = { delayed: false, until: null };
    expect(joinStatus([])).toEqual(onTime);
    expect(joinStatus([onTime, late(null)])).toEqual(late(null));
    expect(joinStatus([late(5), onTime, late(9)])).toEqual(late(9));
  });
});

describe("FolderSync", () => {
  const [FRONT, BACK] = ["/work/my-app/frontend", "/work/my-app/backend"];

  function open(repos: Record<string, string[]>) {
    const host = { pulls: { [FRONT]: "a", [BACK]: "a" } as Record<string, string>, late: "" };
    const clock = { now: 1_000_000 };
    const changed = vi.fn();
    const status = vi.fn();
    const sync = new FolderSync({
      // Each repository is on a host of its own, named by its directory.
      run: async (_args, cwd) => `https://github.com/my-org/${cwd.split("/").at(-1)}.git`,
      forge: async () =>
        ({
          listPullRequests: async ({ name }: { name: string }) => {
            if (host.late === name) throw new ForgeRateLimitError("github", clock.now + 10 * POLL_MS);
            return [pull(7, "feat/a", { headSha: host.pulls[`/work/my-app/${name}`] })];
          },
          listChecks: async () => [],
          listReviewThreads: async () => [],
          rateLimit: () => null,
        }) as unknown as Forge,
      now: () => clock.now,
      open: () => Object.keys(repos),
      repos: async (folder) => repos[folder],
      changed,
      status,
    });
    const after = async (ms: number) => {
      clock.now += ms;
      await sync.poll();
    };
    return { host, changed, status, sync, after };
  }

  it("tells the folders that hold the repository whose pull requests changed", async () => {
    const { host, changed, sync, after } = open({
      "/work/my-app": [BACK, FRONT],
      [FRONT]: [FRONT],
      "/work/notes": [],
    });
    await sync.poll();
    expect(changed).not.toHaveBeenCalled();
    host.pulls[BACK] = "b";
    await after(POLL_MS);
    expect(changed.mock.calls).toEqual([[["/work/my-app"], BACK, ["feat/a"]]]);
    host.pulls[FRONT] = "b";
    await after(POLL_MS);
    expect(changed).toHaveBeenLastCalledWith(["/work/my-app", FRONT], FRONT, ["feat/a"]);
  });

  it("is on time again when the delayed repository leaves the folder", async () => {
    const repos = { "/work/my-app": [BACK, FRONT] };
    const { host, status, sync, after } = open(repos);
    host.late = "backend";
    await sync.poll();
    expect(sync.status("/work/my-app").delayed).toBe(true);
    expect(status.mock.lastCall?.[1].delayed).toBe(true);
    repos["/work/my-app"] = [FRONT];
    await after(1);
    expect(status).toHaveBeenLastCalledWith("/work/my-app", ON_TIME);
    expect(sync.status("/work/other")).toEqual(ON_TIME);
  });
});
