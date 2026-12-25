import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Branches, chatBranches, readBranches } from "../src/main/branches";
import type { GitRunner } from "../src/main/git";
import { gitReason, SourceControl } from "../src/main/source";
import { GIT_ENV } from "./fixtures/repo";
import { agent, live } from "./fixtures/live";

const ENV = { ...GIT_ENV, LC_ALL: "C" };
const NONE: ReadonlySet<string> = new Set();

const run: GitRunner = async (args, cwd) =>
  execFileSync("git", args, { cwd, env: ENV, encoding: "utf8", stdio: "pipe" });

/** As `runGitRemote` in system.ts: git's reason when it fails. */
const act: GitRunner = async (args, cwd) => {
  try {
    return await run(args, cwd);
  } catch (error) {
    throw new Error(gitReason(String((error as { stderr?: unknown }).stderr ?? "")));
  }
};

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, env: ENV, encoding: "utf8", stdio: "pipe" }).trim();

let root: string;
let repo: string;
let branches: Branches;

function commit(cwd: string, file: string, text: string) {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", `${file}: ${text}`);
}

const on = () => git(repo, "branch", "--show-current");
const names = () => git(repo, "branch", "--format=%(refname:short)").split("\n");
const tip = (name: string) => git(repo, "rev-parse", `refs/heads/${name}`);

/** main pushed, `topic` with a commit only it has, `theirs` only on the remote. */
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "branches-")));
  git(root, "init", "-q", "--bare", "-b", "main", "origin.git");
  repo = join(root, "my-app");
  git(root, "init", "-q", "-b", "main", repo);
  commit(repo, "a.txt", "one");
  git(repo, "remote", "add", "origin", join(root, "origin.git"));
  git(repo, "push", "-q", "-u", "origin", "main");
  git(repo, "push", "-q", "origin", "main:theirs");
  git(repo, "fetch", "-q");
  git(repo, "remote", "set-head", "origin", "main");
  git(repo, "switch", "-q", "-c", "topic");
  commit(repo, "a.txt", "two");
  git(repo, "switch", "-q", "main");
  branches = new Branches(new SourceControl(run, act, async () => {}), run, act);
}, 30_000);

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("readBranches", () => {
  it("gives the local ones, and those only the remote has", async () => {
    const list = (await readBranches(run, repo))!;
    expect(list.local.toSorted((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: "main", head: tip("main"), current: true, worktree: false, pushed: "main" },
      { name: "topic", head: tip("topic"), current: false, worktree: false, pushed: "topic" },
    ]);
    // Neither origin/HEAD nor origin/main, which main is.
    expect(list.remote).toEqual([{ name: "origin/theirs", head: tip("main") }]);
  });

  it("gives the name of the branch one tracks on origin", async () => {
    git(repo, "branch", "-q", "--track", "mine", "origin/theirs");
    const list = (await readBranches(run, repo))!;
    expect(list.local.find(({ name }) => name === "mine")?.pushed).toBe("theirs");
  });

  it("says which are checked out in another worktree", async () => {
    git(repo, "worktree", "add", "-q", join(root, "tree"), "topic");
    const list = (await readBranches(run, repo))!;
    expect(list.local.find(({ name }) => name === "topic")?.worktree).toBe(true);
    expect(list.local.find(({ name }) => name === "main")?.worktree).toBe(false);
  });

  it("leaves out a name git would take for an option", async () => {
    git(repo, "update-ref", "refs/heads/-D", "HEAD");
    expect((await readBranches(run, repo))!.local.map(({ name }) => name)).not.toContain("-D");
  });

  it("gives none before the first commit, and null without Git", async () => {
    git(root, "init", "-q", "empty");
    expect(await readBranches(run, join(root, "empty"))).toEqual({ local: [], remote: [] });
    expect(await readBranches(run, tmpdir())).toBeNull();
  });
});

describe("switch", () => {
  it("checks out a local branch, and one only the remote has, tracking it", async () => {
    expect(await branches.switch(repo, "topic", NONE)).toEqual({ ok: true });
    expect(on()).toBe("topic");
    expect(await branches.switch(repo, "origin/theirs", NONE)).toEqual({ ok: true });
    expect(on()).toBe("theirs");
    expect(git(repo, "rev-parse", "--abbrev-ref", "@{upstream}")).toBe("origin/theirs");
  });

  it("changes nothing and names the files when your changes are in the way", async () => {
    writeFileSync(join(repo, "a.txt"), "mine");
    const result = await branches.switch(repo, "topic", NONE);
    expect(result).toEqual({
      ok: false,
      error:
        "error: Your local changes to the following files would be overwritten by checkout:\na.txt",
    });
    expect(on()).toBe("main");
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("mine");
  });

  it("refuses a chat's branch, one in a worktree, and a name that is no branch", async () => {
    expect(await branches.switch(repo, "topic", new Set(["topic"]))).toEqual({
      ok: false,
      error: "topic is a chat's branch.",
    });
    git(repo, "worktree", "add", "-q", join(root, "tree"), "topic");
    expect(await branches.switch(repo, "topic", NONE)).toEqual({
      ok: false,
      error: "topic is checked out in another worktree.",
    });
    for (const name of ["-f", "HEAD~0", "gone", tip("main")])
      expect(await branches.switch(repo, name, NONE)).toEqual({
        ok: false,
        error: `There is no branch ${name} now.`,
      });
    expect(on()).toBe("main");
  });

  it("leaves the chats' worktrees as they are", async () => {
    const tree = join(root, "tree");
    git(repo, "worktree", "add", "-q", "-b", "orch/lead-1a2b", tree, "main");
    writeFileSync(join(tree, "a.txt"), "the agent's");
    expect(await branches.switch(repo, "topic", new Set(["orch/lead-1a2b"]))).toEqual({ ok: true });
    expect(git(tree, "branch", "--show-current")).toBe("orch/lead-1a2b");
    expect(readFileSync(join(tree, "a.txt"), "utf8")).toBe("the agent's");
  });
});

describe("create", () => {
  it("makes a branch where you are and switches to it, with your changes", async () => {
    writeFileSync(join(repo, "a.txt"), "mine");
    expect(await branches.create(repo, " fix/login ")).toEqual({ ok: true });
    expect(on()).toBe("fix/login");
    expect(tip("fix/login")).toBe(tip("main"));
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("mine");
  });

  it.each(["", "-x", "a..b", "a b", "@{-1}", "HEAD"])("refuses the name %j", async (name) => {
    const before = names();
    const result = await branches.create(repo, name);
    expect(result.ok).toBe(false);
    expect(names()).toEqual(before);
    expect(on()).toBe("main");
  });

  it("says so when there is one of that name", async () => {
    expect(await branches.create(repo, "topic")).toEqual({
      ok: false,
      error: "There is a branch topic already.",
    });
  });
});

describe("rename", () => {
  it("renames a branch, the one checked out too", async () => {
    expect(await branches.rename(repo, "topic", "feature", NONE)).toEqual({ ok: true });
    expect(names()).toEqual(["feature", "main"]);
    expect(await branches.rename(repo, "main", "trunk", NONE)).toEqual({ ok: true });
    expect(on()).toBe("trunk");
    // Its upstream has the old name, which a push would refuse: it is to be published anew.
    expect(git(repo, "for-each-ref", "--format=%(upstream)", "refs/heads/trunk")).toBe("");
  });

  it("refuses a chat's branch, a taken name and a bad one", async () => {
    for (const [name, to, owned] of [
      ["topic", "feature", new Set(["topic"])],
      ["topic", "main", NONE],
      ["topic", "-D", NONE],
      ["gone", "feature", NONE],
      ["origin/theirs", "feature", NONE],
    ] as [string, string, ReadonlySet<string>][])
      expect((await branches.rename(repo, name, to, owned)).ok).toBe(false);
    expect(names()).toEqual(["main", "topic"]);
  });
});

describe("remove", () => {
  it("counts the commits that only the branch has", async () => {
    expect(await branches.onlyOn(repo, "topic")).toBe(1);
    git(repo, "branch", "copy", "main");
    expect(await branches.onlyOn(repo, "copy")).toBe(0);
    git(repo, "push", "-q", "origin", "topic");
    expect(await branches.onlyOn(repo, "topic")).toBe(0);
    expect(await branches.onlyOn(repo, "gone")).toBeNull();
  });

  it("deletes the local branch at the tip you saw, never the remote's", async () => {
    git(repo, "push", "-q", "-u", "origin", "topic");
    const seen = tip("topic");
    git(repo, "branch", "-f", "topic", "main");
    expect(await branches.remove(repo, "topic", seen, NONE)).toEqual({
      ok: false,
      error: "topic has moved: look at it again.",
    });
    expect(await branches.remove(repo, "topic", tip("topic"), NONE)).toEqual({ ok: true });
    expect(names()).toEqual(["main"]);
    // A new one of that name has no upstream left over.
    git(repo, "branch", "topic");
    expect(git(repo, "for-each-ref", "--format=%(upstream)", "refs/heads/topic")).toBe("");
    expect(git(repo, "ls-remote", "--heads", "origin", "topic")).not.toBe("");
  });

  it("refuses the one checked out here, a chat's, and one in a worktree", async () => {
    const topic = tip("topic");
    expect(await branches.remove(repo, "main", tip("main"), NONE)).toEqual({
      ok: false,
      error: "main is checked out.",
    });
    expect((await branches.remove(repo, "topic", topic, new Set(["topic"]))).ok).toBe(false);
    git(repo, "worktree", "add", "-q", join(root, "tree"), "topic");
    expect((await branches.remove(repo, "topic", topic, NONE)).ok).toBe(false);
    expect(names()).toEqual(["main", "topic"]);
  });
});

describe("chatBranches", () => {
  it("gives every agent's branches in the folder's project, and no other's", () => {
    const place = { name: "backend", base: "main", changed: true, added: 0, removed: 0 };
    const state = live([
      agent("lead-1a2b"),
      agent("lead-3c4d", { branch: "", repos: [{ ...place, branch: "chat/login" }] }),
      agent("lead-5e6f", { branch: null }),
    ]);
    const path = state.projects[0].path;
    expect([...chatBranches(state, path)]).toEqual(["orch/lead-1a2b", "chat/login"]);
    expect([...chatBranches(state, "/elsewhere")]).toEqual([]);
    expect([...chatBranches(null, path)]).toEqual([]);
  });
});
