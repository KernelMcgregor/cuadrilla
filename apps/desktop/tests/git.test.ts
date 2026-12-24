import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  assignBranches,
  findProject,
  type GitRunner,
  parseLog,
  parseWorktrees,
  readGraph,
  readHead,
} from "../src/main/git";
import { agent, live } from "./fixtures/live";
import { buildFixtureRepo, type FixtureRepo, GIT_ENV } from "./fixtures/repo";

const runGit: GitRunner = async (args, cwd) =>
  execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" });

let fixture: FixtureRepo;

// About forty `git` calls: slow on a loaded machine.
beforeAll(() => {
  fixture = buildFixtureRepo();
}, 60_000);

afterAll(() => fixture.remove());

describe("readHead", () => {
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: GIT_ENV });

  it("gives the branch, whether there is a remote, and the commits to push once it has an upstream", async () => {
    const root = mkdtempSync(join(tmpdir(), "head-"));
    try {
      const repo = join(root, "my-app");
      git(root, "init", "-q", "-b", "main", repo);
      // Before the first commit, and without an upstream.
      expect(await readHead(runGit, repo)).toEqual({ branch: "main", toPush: null, remote: false });
      git(repo, "commit", "-q", "--allow-empty", "-m", "c1");
      git(root, "init", "-q", "--bare", "origin.git");
      git(repo, "remote", "add", "origin", join(root, "origin.git"));
      // A remote, and nothing pushed to it yet.
      expect(await readHead(runGit, repo)).toEqual({ branch: "main", toPush: null, remote: true });
      git(repo, "push", "-q", "-u", "origin", "main");
      expect(await readHead(runGit, repo)).toEqual({ branch: "main", toPush: 0, remote: true });
      git(repo, "commit", "-q", "--allow-empty", "-m", "c2");
      expect(await readHead(runGit, repo)).toEqual({ branch: "main", toPush: 1, remote: true });
      git(repo, "checkout", "-q", "--detach");
      const short = git(repo, "rev-parse", "--short", "HEAD").toString().trim();
      expect(await readHead(runGit, repo)).toEqual({ branch: short, toPush: null, remote: true });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("gives null for a folder without Git", async () => {
    const none: GitRunner = async () => Promise.reject(new Error("not a git repository"));
    expect(await readHead(none, "/src/notes")).toBeNull();
  });
});

describe("readGraph", () => {
  it("lists every commit of every branch once, children before parents", async () => {
    const graph = await readGraph(runGit, fixture.repo, "main");
    const { hash } = fixture;
    expect(graph.commits.map((c) => c.message).sort()).toEqual(
      ["c1", "c2", "c3", "c4", "c5", "c6", "t1", "t2", "l1"].sort(),
    );
    const index = new Map(graph.commits.map((c, i) => [c.hash, i]));
    for (const commit of graph.commits) {
      for (const parent of commit.parents)
        expect(index.get(parent)!).toBeGreaterThan(index.get(commit.hash)!);
    }
    const merge = graph.commits.find((c) => c.hash === hash.c5)!;
    expect(merge.parents).toEqual([hash.c3, hash.c4]);
    expect(merge.author).toBe("Dev");
    expect(merge.committerDate).toMatch(/^2026-01-01T12:00:0\d/);
    expect(graph.truncated).toBe(false);
  });

  it("gives each commit the branch whose first parents reach it, the base first", async () => {
    const graph = await readGraph(runGit, fixture.repo, "main");
    const branchOf = Object.fromEntries(graph.commits.map((c) => [c.message, c.branch]));
    expect(branchOf).toEqual({
      c1: "main",
      c2: "main",
      c3: "main",
      c4: "fix/typo",
      c5: "main",
      c6: "main",
      t1: "task/m5-git",
      t2: "task/m5-git",
      l1: "orch/lead-1a2b",
    });
  });

  it("lists the local branches with their head, worktree and ahead/behind against the base", async () => {
    const graph = await readGraph(runGit, fixture.repo, "main");
    const { hash, worktrees } = fixture;
    expect(graph.base).toBe("main");
    expect(graph.currentBranch).toBe("main");
    expect(graph.branches).toEqual([
      { name: "main", head: hash.c6, ahead: 0, behind: 0, worktree: fixture.repo },
      { name: "fix/typo", head: hash.c4, ahead: 0, behind: 2, worktree: null },
      { name: "orch/lead-1a2b", head: hash.l1, ahead: 3, behind: 4, worktree: worktrees.lead },
      { name: "task/m5-git", head: hash.t2, ahead: 2, behind: 4, worktree: worktrees.task },
    ]);
  });

  it("lists the worktrees", async () => {
    const graph = await readGraph(runGit, fixture.repo, "main");
    // The main worktree first; Git orders the others itself.
    expect(graph.worktrees[0]).toEqual({
      path: fixture.repo,
      head: fixture.hash.c6,
      branch: "main",
    });
    expect(graph.worktrees).toHaveLength(3);
    expect(graph.worktrees).toEqual(
      expect.arrayContaining([
        { path: fixture.worktrees.task, head: fixture.hash.t2, branch: "task/m5-git" },
        { path: fixture.worktrees.lead, head: fixture.hash.l1, branch: "orch/lead-1a2b" },
      ]),
    );
  });

  it("stops at the limit, says so, and drops parents it didn't read", async () => {
    const graph = await readGraph(runGit, fixture.repo, "main", 4);
    expect(graph.commits).toHaveLength(4);
    expect(graph.truncated).toBe(true);
    const read = new Set(graph.commits.map((c) => c.hash));
    for (const commit of graph.commits)
      for (const parent of commit.parents) expect(read.has(parent)).toBe(true);
  });

  it("leaves ahead/behind empty when the base branch doesn't exist", async () => {
    const graph = await readGraph(runGit, fixture.repo, "trunk");
    expect(graph.branches.every((b) => b.ahead === null && b.behind === null)).toBe(true);
    expect(graph.commits).toHaveLength(9);
  });

  it("throws git's failure for a directory that isn't a repo", async () => {
    await expect(readGraph(runGit, fixture.root, "main")).rejects.toThrow();
  });
});

describe("parseLog", () => {
  it("reads the records and the refs", () => {
    const text = [
      "a1\x1fb1 b2\x1fHEAD -> main, tag: v1\x1fMerge it\x1f2026-01-01T12:00:00Z\x1fDev\x1e",
      "b1\x1f\x1f\x1fFirst\x1f2026-01-01T11:00:00Z\x1fDev\x1e",
    ].join("\n");
    expect(parseLog(text)).toEqual([
      {
        hash: "a1",
        parents: ["b1", "b2"],
        refs: ["HEAD -> main", "tag: v1"],
        message: "Merge it",
        committerDate: "2026-01-01T12:00:00Z",
        author: "Dev",
      },
      {
        hash: "b1",
        parents: [],
        refs: [],
        message: "First",
        committerDate: "2026-01-01T11:00:00Z",
        author: "Dev",
      },
    ]);
  });
});

describe("parseWorktrees", () => {
  it("reads branches, detached heads and skips bare entries", () => {
    const text =
      "worktree /r\nHEAD aaa\nbranch refs/heads/main\n\nworktree /w\nHEAD bbb\ndetached\n\nworktree /b\nbare\n";
    expect(parseWorktrees(text)).toEqual([
      { path: "/r", head: "aaa", branch: "main" },
      { path: "/w", head: "bbb", branch: null },
    ]);
  });
});

describe("assignBranches", () => {
  it("gives a commit only a merged branch reaches the branch of its child", () => {
    // m2 merges x1, whose branch is gone: x1 takes m2's branch.
    const commits = [
      { hash: "m2", parents: ["m1", "x1"] },
      { hash: "x1", parents: ["m1"] },
      { hash: "m1", parents: [] },
    ];
    expect(assignBranches(commits, [["main", "m2"]])).toEqual(["main", "main", "main"]);
  });
});

describe("findProject", () => {
  it("finds the project's path and base branch in the live state", () => {
    const state = live([agent("lead-1a2b")]);
    state.projects[0].path = "/work/my-app";
    expect(findProject(state, "my-app")).toEqual({ path: "/work/my-app", base: "main" });
  });

  it("refuses an unknown project, a relative path, or a state without projects", () => {
    const state = live([]);
    expect(findProject(state, "other")).toBeNull();
    expect(findProject(state, "my-app")).toBeNull(); // "~/src/my-app" is not absolute
    expect(findProject(null, "my-app")).toBeNull();
    expect(findProject({ projects: "x" }, "my-app")).toBeNull();
  });

  it("refuses a base branch git would read as an option", () => {
    const state = live([]);
    state.projects[0].path = "/work/my-app";
    state.projects[0].base_branch = "--output=/tmp/x";
    expect(findProject(state, "my-app")).toBeNull();
  });
});
