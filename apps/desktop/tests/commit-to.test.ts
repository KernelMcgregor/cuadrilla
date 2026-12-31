// Commit to any branch, in the repositories picked (#781), with real Git in temporary repositories:
// your changes carried to another branch, or refused before anything changes, a new branch from any
// commit, in several repositories at once, and commit and push to a local bare remote.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Branches, chatSwitchRefusal, remoteBranches } from "../src/main/branches";
import type { GitRunner } from "../src/main/git";
import { gitReason, SourceControl } from "../src/main/source";
import type { AgentStatus } from "../src/renderer/tasks/state";
import { agent, live } from "./fixtures/live";
import { GIT_ENV } from "./fixtures/repo";

const ENV = { ...GIT_ENV, LC_ALL: "C" };
const NONE: ReadonlySet<string> = new Set();
const OK = { ok: true };

const run: GitRunner = async (args, cwd) =>
  execFileSync("git", args, { cwd, env: ENV, encoding: "utf8", stdio: "pipe" });

const act: GitRunner = async (args, cwd) => {
  try {
    return await run(args, cwd);
  } catch (error) {
    throw new Error(gitReason(String((error as { stderr?: unknown }).stderr ?? "")));
  }
};

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, env: ENV, encoding: "utf8", stdio: "pipe" }).trim();

const LINES = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
/** The file's text with some of its lines, from 1, changed. */
const text = (changed: Record<number, string> = {}) =>
  `${LINES.map((line, i) => changed[i + 1] ?? line).join("\n")}\n`;

let root: string;
let repo: string;
let source: SourceControl;
let branches: Branches;

const write = (name: string, content: string, at = repo) => writeFileSync(join(at, name), content);
const read = (name: string) => readFileSync(join(repo, name), "utf8");
const on = (at = repo) => git(at, "branch", "--show-current");
const status = () => execFileSync("git", ["status", "--porcelain"], { cwd: repo, env: ENV, encoding: "utf8" });
const remoteTip = (branch: string) => git(join(root, "origin.git"), "log", "-1", "--format=%s", branch);

function commit(file: string, content: string, at = repo) {
  write(file, content, at);
  git(at, "add", file);
  git(at, "commit", "-q", "-m", `${file} on ${on(at)}`);
}

/** `main`, pushed; `release` has another first line of a.txt and a file of its own. */
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "commit-to-")));
  git(root, "init", "-q", "--bare", "-b", "main", "origin.git");
  repo = join(root, "my-app");
  git(root, "init", "-q", "-b", "main", repo);
  commit("a.txt", text());
  commit("b.txt", "one\n");
  git(repo, "remote", "add", "origin", join(root, "origin.git"));
  git(repo, "push", "-q", "-u", "origin", "main");
  git(repo, "switch", "-q", "-c", "release");
  commit("a.txt", text({ 1: "released" }));
  commit("own.txt", "release's\n");
  git(repo, "switch", "-q", "main");
  source = new SourceControl(run, act, async () => {});
  branches = new Branches(source, run, act);
}, 30_000);

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("your changes, carried to another branch", () => {
  it("commits there what was staged here, and keeps the rest uncommitted", async () => {
    write("b.txt", "two\n");
    git(repo, "add", "b.txt");
    // On a file that differs between the two, so git alone would refuse the switch.
    write("a.txt", text({ 20: "mine" }));
    write("new.txt", "new\n");
    expect(await branches.switch(repo, "release", NONE)).toEqual(OK);
    expect(on()).toBe("release");
    expect(read("a.txt")).toBe(text({ 1: "released", 20: "mine" }));
    expect(status()).toBe(" M a.txt\nM  b.txt\n?? new.txt\n");
    expect(git(repo, "stash", "list")).toBe("");

    expect(await source.commit(repo, "To the release")).toEqual(OK);
    expect(git(repo, "log", "-1", "--format=%s", "release")).toBe("To the release");
    expect(git(repo, "show", "--name-only", "--format=", "release")).toBe("b.txt");
    expect(git(repo, "log", "-1", "--format=%s", "main")).toBe("b.txt on main");
  });

  it("keeps a file staged in part as it was", async () => {
    write("a.txt", text({ 10: "staged" }));
    git(repo, "add", "a.txt");
    write("a.txt", text({ 10: "staged", 20: "not staged" }));
    expect(await branches.switch(repo, "release", NONE)).toEqual(OK);
    expect(git(repo, "show", ":a.txt")).toBe(text({ 1: "released", 10: "staged" }).trim());
    expect(read("a.txt")).toBe(text({ 1: "released", 10: "staged", 20: "not staged" }));
  });

  it("says first when they conflict, and changes nothing", async () => {
    write("a.txt", text({ 1: "mine" }));
    write("b.txt", "two\n");
    git(repo, "add", "b.txt");
    const before = status();
    expect(await branches.switch(repo, "release", NONE)).toEqual({
      ok: false,
      error: "Your changes can't go to release: it has other changes to a.txt. Nothing was changed.",
    });
    expect([on(), status(), read("a.txt")]).toEqual(["main", before, text({ 1: "mine" })]);
    expect(git(repo, "stash", "list")).toBe("");
  });

  it("says first when a new file is in the way of one there", async () => {
    write("own.txt", "mine\n");
    expect(await branches.switch(repo, "release", NONE)).toEqual({
      ok: false,
      error: "Your changes can't go to release: it has its own own.txt. Nothing was changed.",
    });
    expect([on(), read("own.txt")]).toEqual(["main", "mine\n"]);
  });

  it("puts everything back when they don't fit after all", async () => {
    write("a.txt", text({ 20: "mine" }));
    git(repo, "add", "a.txt");
    write("new.txt", "new\n");
    const before = status();
    // What the look ahead can't see: the stash can't be put back there.
    let failed = false;
    const failing: GitRunner = (args, cwd) => {
      if (!failed && args[0] === "stash" && args[1] === "apply") {
        failed = true;
        writeFileSync(join(cwd, "a.txt"), "half applied");
        writeFileSync(join(cwd, "new.txt"), "new\n");
        return Promise.reject(new Error("error: could not apply"));
      }
      return act(args, cwd);
    };
    const result = await new Branches(source, run, failing).switch(repo, "release", NONE);
    expect(result).toEqual({ ok: false, error: "error: could not apply\nYour changes are as they were, on main." });
    expect([on(), status(), read("a.txt")]).toEqual(["main", before, text({ 20: "mine" })]);
    expect(git(repo, "stash", "list")).toBe("");
  });

  it("names the stash that has them when they can't be put back either", async () => {
    write("a.txt", text({ 20: "mine" }));
    const failing: GitRunner = (args, cwd) =>
      args[0] === "stash" && args[1] === "apply" ? Promise.reject(new Error("error: no")) : act(args, cwd);
    const result = await new Branches(source, run, failing).switch(repo, "release", NONE);
    const label = git(repo, "stash", "list", "--format=%gs").replace("On main: ", "");
    expect((result as { error: string }).error).toContain(`You are on main, and your changes are in the stash "${label}".`);
    git(repo, "stash", "pop", "-q");
    expect(read("a.txt")).toBe(text({ 20: "mine" }));
  });

  it("leaves your own stashes alone", async () => {
    write("b.txt", "stashed\n");
    git(repo, "stash", "push", "-q", "-m", "mine");
    write("a.txt", text({ 20: "mine" }));
    expect(await branches.switch(repo, "release", NONE)).toEqual(OK);
    expect(git(repo, "stash", "list", "--format=%gs")).toBe("On main: mine");
  });

  it("never stashes a merge that isn't finished", async () => {
    git(repo, "switch", "-q", "-c", "other");
    commit("b.txt", "other\n");
    git(repo, "switch", "-q", "main");
    git(repo, "merge", "-q", "--no-commit", "--no-ff", "other");
    const result = await branches.switch(repo, "release", NONE);
    expect(result.ok).toBe(false);
    expect(on()).toBe("main");
    expect(git(repo, "rev-parse", "MERGE_HEAD")).toBe(git(repo, "rev-parse", "other"));
  });
});

describe("a chat's worktree", () => {
  const LEAD = agent("lead-1a2b", { name: "fix-login", role: "lead", branch: "fix-login-3f2a" });
  const worker = (status: AgentStatus) =>
    agent("worker-9c8d", { name: "Export route", parent_id: "lead-1a2b", branch: "", status });

  it("is never switched, and the refusal says why: who works there, or whose it is", () => {
    const refusal = (status: AgentStatus) => chatSwitchRefusal(live([LEAD, worker(status)]), "~/src/my-app", "lead-1a2b");
    expect(refusal("running")).toBe(
      "Export route is working in this chat's worktree: switching its branch would change the files under it.",
    );
    expect(refusal("done")).toBe(
      "This worktree is the chat's, and stays on its branch. Land the chat to bring its work to another one.",
    );
  });
});

describe("a new branch from any branch or commit", () => {
  it("starts at a branch, a remote one or a commit, with your changes and no upstream", async () => {
    write("b.txt", "two\n");
    expect(await branches.create(repo, "hotfix", "release")).toEqual(OK);
    expect([on(), git(repo, "rev-parse", "hotfix"), read("b.txt")]).toEqual([
      "hotfix",
      git(repo, "rev-parse", "release"),
      "two\n",
    ]);
    expect(await branches.create(repo, "from-remote", "origin/main")).toEqual(OK);
    expect(git(repo, "for-each-ref", "--format=%(upstream)", "refs/heads/from-remote")).toBe("");
    const first = git(repo, "rev-list", "--max-parents=0", "main");
    git(repo, "checkout", "-q", "b.txt");
    expect(await branches.create(repo, "from-first", first.slice(0, 10))).toEqual(OK);
    expect(git(repo, "rev-parse", "HEAD")).toBe(first);
  });

  it("refuses what is no commit, an option too, and leaves no branch behind when it can't", async () => {
    for (const from of ["nowhere", "--orphan"])
      expect(await branches.create(repo, "hotfix", from)).toEqual({
        ok: false,
        error: `There is no branch or commit ${from}.`,
      });
    write("a.txt", text({ 1: "mine" }));
    expect((await branches.create(repo, "hotfix", "release")).ok).toBe(false);
    expect(git(repo, "branch", "--list", "hotfix")).toBe("");
  });

  it("makes the same name in several repositories, or in none of them", async () => {
    const backend = join(root, "backend");
    git(root, "init", "-q", "-b", "main", backend);
    commit("c.txt", "one\n", backend);
    const places = [
      { name: "frontend", path: repo },
      { name: "backend", path: backend },
    ];
    // Only one of them has a release.
    expect(await branches.createIn(places, "hotfix", "release")).toEqual({
      ok: false,
      error: "backend: There is no branch or commit release. No branch was made.",
    });
    expect([on(), on(backend)]).toEqual(["main", "main"]);
    expect(await branches.createIn(places, "hotfix", "main")).toEqual(OK);
    expect([on(), on(backend)]).toEqual(["hotfix", "hotfix"]);
  });
});

describe("commit and push", () => {
  const stage = (name: string, content: string) => {
    write(name, content);
    git(repo, "add", name);
  };

  it("commits and pushes to the branch's remote", async () => {
    stage("b.txt", "two\n");
    expect(await source.commitPush(repo, "Two")).toEqual(OK);
    expect(remoteTip("main")).toBe("Two");
  });

  it("gives a branch without an upstream one, the first time", async () => {
    git(repo, "switch", "-q", "release");
    stage("b.txt", "two\n");
    expect(await source.commitPush(repo, "Two")).toEqual(OK);
    expect(git(repo, "rev-parse", "--abbrev-ref", "@{upstream}")).toBe("origin/release");
  });

  it("pushes to another remote branch, or a new one, and keeps its own upstream", async () => {
    stage("b.txt", "two\n");
    expect(await source.commitPush(repo, "Two", "try/two")).toEqual(OK);
    expect([remoteTip("try/two"), remoteTip("main")]).toEqual(["Two", "b.txt on main"]);
    expect(await source.push(repo, "origin/try/two")).toEqual(OK);
    expect(git(repo, "rev-parse", "--abbrev-ref", "@{upstream}")).toBe("origin/main");
    expect((await source.read(repo))!.ahead).toBe(1);
    expect(await remoteBranches(run, repo)).toEqual(["origin/main", "origin/try/two"]);
  });

  it("commits nothing when it could not push", async () => {
    stage("b.txt", "two\n");
    const head = git(repo, "rev-parse", "HEAD");
    expect(await source.commitPush(repo, "Two", "a..b")).toEqual({
      ok: false,
      error: "a..b can't be a branch's name.",
    });
    git(repo, "remote", "remove", "origin");
    expect(await source.commitPush(repo, "Two")).toEqual({
      ok: false,
      error: "This folder has no remote to push to.",
    });
    expect(git(repo, "rev-parse", "HEAD")).toBe(head);
  });

  it("commits nothing once another branch is checked out than the one you saw", async () => {
    stage("b.txt", "two\n");
    const refused = { ok: false, error: "main is checked out now, not release. Nothing was committed." };
    expect(await source.commit(repo, "Two", undefined)).toEqual(OK);
    stage("b.txt", "three\n");
    expect(await source.commit(repo, "Three", "release")).toEqual(refused);
    expect(await source.commitPush(repo, "Three", undefined, "release")).toEqual(refused);
    expect(git(repo, "log", "-1", "--format=%s")).toBe("Two");
    expect(await source.commitPush(repo, "Three", undefined, "main")).toEqual(OK);
  });

  it("says that it committed when the push is refused", async () => {
    git(repo, "push", "-q", "origin", "release:main");
    stage("b.txt", "two\n");
    const result = await source.commitPush(repo, "Two");
    expect(result).toMatchObject({ ok: false, committed: true });
    expect((result as { error: string }).error).toMatch(/^Committed, but not pushed:\n[\s\S]*rejected/);
    expect(git(repo, "log", "-1", "--format=%s")).toBe("Two");
  });

  it("commits in the repositories picked and leaves the others as they are", async () => {
    const backend = join(root, "backend");
    git(root, "init", "-q", "-b", "main", backend);
    commit("c.txt", "one\n", backend);
    write("c.txt", "two\n", backend);
    git(backend, "add", "c.txt");
    stage("b.txt", "two\n");
    expect(await source.commit(repo, "Only frontend")).toEqual(OK);
    expect(git(repo, "log", "-1", "--format=%s")).toBe("Only frontend");
    expect(git(backend, "log", "-1", "--format=%s")).toBe("c.txt on main");
    expect(git(backend, "diff", "--cached", "--name-only")).toBe("c.txt");
  });
});

it("carries a new file in a new folder", async () => {
  write("a.txt", text({ 20: "mine" }));
  mkdirSync(join(repo, "docs"));
  write("docs/new.md", "new\n");
  expect(await branches.switch(repo, "release", NONE)).toEqual(OK);
  expect(existsSync(join(repo, "docs/new.md"))).toBe(true);
});
