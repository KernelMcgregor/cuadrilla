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
  parseRefs,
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

  it("lists the local branches with their head, the base first", async () => {
    const graph = await readGraph(runGit, fixture.repo, "main");
    const { hash } = fixture;
    expect(graph.base).toBe("main");
    expect(graph.branches).toEqual([
      { name: "main", head: hash.c6, upstream: null },
      { name: "fix/typo", head: hash.c4, upstream: null },
      { name: "orch/lead-1a2b", head: hash.l1, upstream: null },
      { name: "task/m5-git", head: hash.t2, upstream: null },
    ]);
    expect(graph.commits.find((c) => c.hash === hash.c6)?.refs).toEqual([
      { name: "main", kind: "branch" },
    ]);
  });

  it("stops at the limit, says so, and drops parents it didn't read", async () => {
    const graph = await readGraph(runGit, fixture.repo, "main", 4);
    expect(graph.commits).toHaveLength(4);
    expect(graph.truncated).toBe(true);
    const read = new Set(graph.commits.map((c) => c.hash));
    for (const commit of graph.commits)
      for (const parent of commit.parents) expect(read.has(parent)).toBe(true);
  });

  it("starts from the checked-out branch when the base branch doesn't exist", async () => {
    const graph = await readGraph(runGit, fixture.repo, "trunk");
    expect(graph.base).toBe("main");
    expect(graph.branches[0].name).toBe("main");
    expect(graph.commits).toHaveLength(9);
  });

  it("throws git's failure for a directory that isn't a repo", async () => {
    await expect(readGraph(runGit, fixture.root, "main")).rejects.toThrow();
  });
});

describe("readGraph with a remote", () => {
  let root: string;
  let repo: string;
  let tick = 0;
  const git = (...args: string[]) => {
    const date = new Date(Date.UTC(2026, 0, 1, 12, tick++)).toISOString();
    return execFileSync("git", args, {
      cwd: repo,
      env: { ...GIT_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      encoding: "utf8",
    }).trim();
  };
  const commit = (message: string) => git("commit", "-q", "--allow-empty", "-m", message);
  const read = async () => {
    const graph = await readGraph(runGit, repo, "main");
    return { graph, at: Object.fromEntries(graph.commits.map((c) => [c.message, c])) };
  };

  // main and origin/main have each moved on from "shared"; origin/stale is no branch of yours.
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "graph-remote-"));
    repo = join(root, "my-app");
    execFileSync("git", ["init", "-q", "-b", "main", repo], { env: GIT_ENV });
    git("remote", "add", "origin", join(root, "origin.git"));
    commit("shared");
    git("tag", "v1");
    git("switch", "-q", "-c", "elsewhere");
    commit("theirs");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    commit("stale");
    git("update-ref", "refs/remotes/origin/stale", "HEAD");
    git("switch", "-q", "main");
    git("branch", "-q", "-D", "elsewhere");
    git("branch", "-q", "--set-upstream-to=origin/main");
    commit("mine");
  }, 60_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("reads the remote branches yours track, and says what is to push and to pull", async () => {
    const { graph, at } = await read();
    expect(Object.keys(at).sort()).toEqual(["mine", "shared", "theirs"]);
    expect([at.mine.sync, at.theirs.sync, at.shared.sync]).toEqual(["outgoing", "incoming", null]);
    expect([at.mine.branch, at.theirs.branch]).toEqual(["main", "origin/main"]);
    expect(at.theirs.refs).toEqual([{ name: "origin/main", kind: "remote" }]);
    expect(at.shared.refs).toEqual([{ name: "v1", kind: "tag" }]);
    expect(graph.branches).toEqual([
      { name: "main", head: at.mine.hash, upstream: "origin/main" },
    ]);
  });

  it("knows your commits by the repository's email, and keeps the email to itself", async () => {
    expect((await read()).at.mine.yours).toBe(false);
    git("config", "user.email", "Dev@example.com");
    const { graph, at } = await read();
    expect(at.mine.yours).toBe(true);
    expect(JSON.stringify(graph)).not.toContain("example.com");
    git("config", "user.email", "someone@example.com");
    expect((await read()).at.mine.yours).toBe(false);
  });

  it("draws a detached head's own commits, and nothing to push or pull", async () => {
    git("checkout", "-q", "--detach");
    commit("loose");
    try {
      const { graph, at } = await read();
      expect(at.loose.branch).toBe("HEAD");
      expect(graph.base).toBe("main");
      expect(graph.commits.every((c) => c.sync === null)).toBe(true);
    } finally {
      git("switch", "-q", "main");
    }
  });

  it("leaves out a remote branch that is gone", async () => {
    git("branch", "-q", "gone", "main");
    git("config", "branch.gone.remote", "origin");
    git("config", "branch.gone.merge", "refs/heads/gone");
    const { graph } = await read();
    expect(graph.branches.find(({ name }) => name === "gone")?.upstream).toBeNull();
  });

  it("has nothing to draw before the first commit", async () => {
    const empty = join(root, "empty");
    execFileSync("git", ["init", "-q", "-b", "main", empty], { env: GIT_ENV });
    expect(await readGraph(runGit, empty, "main")).toEqual({
      base: "main",
      commits: [],
      branches: [],
      truncated: false,
    });
  });
});

describe("parseLog", () => {
  it("reads the records", () => {
    const text = [
      "a1\x1fb1 b2\x1fHEAD -> refs/heads/main, tag: refs/tags/v1\x1fMerge it\x1f2026-01-01T12:00:00Z\x1fDev\x1fdev@example.com\x1e",
      "b1\x1f\x1f\x1fFirst\x1f2026-01-01T11:00:00Z\x1fDev\x1f\x1e",
    ].join("\n");
    expect(parseLog(text)).toEqual([
      {
        hash: "a1",
        parents: ["b1", "b2"],
        refs: [
          { name: "main", kind: "branch" },
          { name: "v1", kind: "tag" },
        ],
        message: "Merge it",
        committerDate: "2026-01-01T12:00:00Z",
        author: "Dev",
        email: "dev@example.com",
      },
      {
        hash: "b1",
        parents: [],
        refs: [],
        message: "First",
        committerDate: "2026-01-01T11:00:00Z",
        author: "Dev",
        email: "",
      },
    ]);
  });
});

describe("parseRefs", () => {
  it("leaves out a detached head, a remote's head and the stash", () => {
    expect(parseRefs("HEAD, refs/remotes/origin/HEAD, refs/remotes/origin/fix/a, refs/stash")).toEqual([
      { name: "origin/fix/a", kind: "remote" },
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
