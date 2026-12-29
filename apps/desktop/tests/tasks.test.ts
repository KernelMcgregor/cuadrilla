import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { GitRunner } from "../src/main/git";
import { readRepos } from "../src/main/repos";
import { SourceControl } from "../src/main/source";
import { chatTree, TaskReader, unwatched } from "../src/main/tasks";
import { GIT_ENV } from "./fixtures/repo";

const runGit: GitRunner = async (args, cwd) =>
  execFileSync("git", args, { cwd, env: { ...GIT_ENV, LC_ALL: "C" }, encoding: "utf8", stdio: "pipe" });
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8", stdio: "pipe" }).trim();

const readTasks = (run: GitRunner, live: unknown, at: string) => new TaskReader(run).read(live, at);

let root: string;
let folder: string;

const write = (cwd: string, file: string, text: string) => writeFileSync(join(cwd, file), text);
function commit(cwd: string, file: string, message: string) {
  write(cwd, file, `${message}\n`);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", message);
}
function init(path: string) {
  mkdirSync(path, { recursive: true });
  git(path, "init", "-q", "-b", "main");
  commit(path, "README.md", "first");
}
function worktree(repo: string, path: string, branch: string) {
  git(repo, "worktree", "add", "-q", "-b", branch, path, "main");
  return path;
}

const lead = (id: string, more: object = {}) => ({ id, parent_id: null, role: "lead", branch: null, ...more });
const state = (agents: object[], more: object = {}, archived: string[] = []) => ({
  projects: [{ name: "my-app", path: folder, base_branch: "main", git: true, agents, ...more }],
  archived,
});
const names = (work: { path: string }[]) => work.map((each) => each.path);

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "tasks-")));
  folder = join(root, "my-app");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("a folder that is a repository", () => {
  let tree: string;
  const chat = lead("chat-1", { branch: "fix-login" });

  beforeEach(() => {
    init(folder);
    tree = worktree(folder, join(root, "tree"), "fix-login");
  });

  it("has a chat's changes and commits under the chat, not under your checkout", async () => {
    commit(tree, "login.ts", "Fix the login");
    write(tree, "draft.ts", "draft\n");
    write(folder, "mine.ts", "mine\n");

    const [work, ...others] = await readTasks(runGit, state([chat]), folder);
    expect(others).toEqual([]);
    expect(work.chat).toBe("chat-1");
    const [repo] = work.repos;
    expect(repo).toMatchObject({ repo: null, branch: "fix-login", base: "main", ahead: 1 });
    expect(names(repo.changes)).toEqual(["draft.ts"]);
    expect(repo.commits.map((each) => each.message)).toEqual(["Fix the login"]);

    const yours = await new SourceControl(runGit, runGit, async () => {}).read(folder);
    expect(names(yours!.changes)).toEqual(["mine.ts"]);
  });

  it("leaves out the commits that landed, merged or squashed, here or on the remote", async () => {
    const read = async () => (await readTasks(runGit, state([chat]), folder))[0].repos[0];
    commit(tree, "a.ts", "one");
    git(folder, "merge", "-q", "--no-ff", "-m", "merge", "fix-login");
    expect(await read()).toMatchObject({ ahead: 0, commits: [] });

    commit(tree, "b.ts", "two");
    commit(tree, "c.ts", "three");
    expect((await read()).ahead).toBe(2);
    git(folder, "merge", "-q", "--squash", "fix-login");
    git(folder, "commit", "-q", "-m", "squashed");
    expect(await read()).toMatchObject({ ahead: 0, commits: [] });

    git(tree, "reset", "-q", "--hard", "main");
    commit(tree, "d.ts", "four");
    git(root, "init", "-q", "--bare", "-b", "main", "origin.git");
    git(folder, "remote", "add", "origin", join(root, "origin.git"));
    git(folder, "push", "-q", "-u", "origin", "main", "fix-login");
    expect((await read()).ahead).toBe(1);
    git(tree, "push", "-q", "origin", "HEAD:main");
    git(folder, "fetch", "-q");
    expect((await read()).ahead).toBe(0);

    // Squashed into the remote's main by its host; yours is behind.
    commit(tree, "e.ts", "five");
    const other = join(root, "other");
    git(root, "clone", "-q", join(root, "origin.git"), other);
    commit(other, "e.ts", "five");
    git(other, "commit", "-q", "--amend", "-m", "five (#5)");
    git(other, "push", "-q");
    expect((await read()).ahead).toBe(1);
    git(folder, "fetch", "-q");
    expect((await read()).ahead).toBe(0);
  });

  it("counts from the branch the chat started from", async () => {
    commit(tree, "a.ts", "the other chat's");
    git(folder, "worktree", "add", "-q", "-b", "on-top", join(root, "top"), "fix-login");
    commit(join(root, "top"), "b.ts", "its own");
    const stacked = lead("chat-2", { branch: "on-top", base_ref: "fix-login" });
    const [work] = await readTasks(runGit, state([stacked]), folder);
    expect(work.repos[0]).toMatchObject({ base: "fix-login", ahead: 1 });
  });

  it("counts from the repository's base once the chat's own is gone, and says when none is there", async () => {
    commit(tree, "a.ts", "one");
    const read = async (base_ref: string, base_branch: string) => {
      const live = state([lead("chat-1", { branch: "fix-login", base_ref })], { base_branch });
      return (await readTasks(runGit, live, folder))[0].repos[0];
    };
    expect(await read("merged-and-deleted", "main")).toMatchObject({ base: "main", ahead: 1 });
    git(folder, "switch", "-q", "--detach");
    git(folder, "branch", "-q", "-D", "main");
    write(tree, "b.ts", "b\n");
    const unknown = await read("merged-and-deleted", "main");
    expect(unknown).toMatchObject({ ahead: null, commits: [] });
    expect(names(unknown.changes)).toEqual(["b.ts"]);
    expect(unknown.unreadable).toBeUndefined();
  });

  it("asks git little again while nothing moved", async () => {
    commit(tree, "a.ts", "one");
    let calls: string[] = [];
    const run: GitRunner = async (args, cwd) => (calls.push(args[2]), runGit(args, cwd));
    const reader = new TaskReader(run);
    const first = await reader.read(state([chat]), folder);
    calls = [];
    expect(await reader.read(state([chat]), folder)).toEqual(first);
    for (const costly of ["rev-list", "log", "merge-tree"]) expect(calls).not.toContain(costly);
    commit(tree, "b.ts", "two");
    expect((await reader.read(state([chat]), folder))[0].repos[0].ahead).toBe(2);
  });

  it("finds the worktree of a chat whose worker owns it, and passes over the rest", async () => {
    const agents = [
      lead("chat-1"),
      { id: "worker", parent_id: "chat-1", role: "worker", branch: "fix-login" },
      lead("answers-only"),
      lead("cleared", { branch: "worktree-gone" }),
      lead("old", { branch: "fix-login" }),
    ];
    const read = await readTasks(runGit, state(agents, {}, ["old"]), folder);
    expect(read.map((each) => each.chat)).toEqual(["chat-1"]);
  });

  it("stages, commits and discards in the chat's worktree alone", async () => {
    write(tree, "README.md", "the chat's\n");
    write(tree, "extra.md", "extra\n");
    write(folder, "README.md", "yours\n");
    const at = await chatTree(runGit, state([chat]), folder, "chat-1");
    expect(at).toBe(tree);
    const trashed: string[] = [];
    const source = new SourceControl(runGit, runGit, async (path) => void trashed.push(path));

    expect(await source.stage(at!, ["README.md"])).toEqual({ ok: true });
    expect(await source.commit(at!, "From the chat")).toEqual({ ok: true });
    expect(await source.discard(at!, "extra.md")).toEqual({ ok: true });

    expect(git(tree, "log", "-1", "--format=%s")).toBe("From the chat");
    expect(trashed).toEqual([join(tree, "extra.md")]);
    expect(git(folder, "log", "-1", "--format=%s")).toBe("first");
    expect(readFileSync(join(folder, "README.md"), "utf8")).toBe("yours\n");
    expect(git(folder, "status", "--porcelain")).toBe("M README.md");
  });

  it("never takes your checkout for a chat's worktree", async () => {
    const live = state([chat, lead("in-yours", { branch: "main" }), lead("old", { branch: "fix-login" })], {}, ["old"]);
    for (const id of ["nobody", "", 7, null, "in-yours", "old"]) {
      expect(await chatTree(runGit, live, folder, id)).toBeNull();
    }
    expect(await chatTree(runGit, live, join(root, "another"), "chat-1")).toBeNull();
    git(folder, "worktree", "remove", "--force", tree);
    expect(await chatTree(runGit, live, folder, "chat-1")).toBeNull();
  });

  it("does not run a file watcher that an agent set", async () => {
    const calls: string[][] = [];
    const run: GitRunner = async (args, cwd) => (calls.push(args), runGit(args, cwd));
    await readTasks(run, state([chat]), folder);
    expect(calls.length).toBeGreaterThan(0);
    for (const args of calls) expect(args.slice(0, 2)).toEqual(["-c", "core.fsmonitor=false"]);
    await unwatched(run)(["status"], folder);
    expect(calls.at(-1)).toEqual(["-c", "core.fsmonitor=false", "status"]);
  });
});

describe("a folder of several repositories", () => {
  it("has each repository the chat changed, and finds each one's worktree by name", async () => {
    const work = join(root, "work");
    mkdirSync(work);
    for (const name of ["backend", "frontend", "docs"]) {
      init(join(folder, name));
      worktree(join(folder, name), join(work, name), "invoice-export");
    }
    commit(join(work, "backend"), "csv.py", "Add the route");
    write(join(work, "frontend"), "button.tsx", "button\n");
    const repo = (name: string, changed: boolean) => ({ name, branch: "invoice-export", base: "main", changed });
    const chat = lead("chat-1", { repos: [repo("backend", true), repo("frontend", true), repo("docs", false)] });
    const live = state([chat], { git: false, base_branch: "" });

    const [task] = await readTasks(runGit, live, folder);
    expect(task.repos.map((each) => [each.repo, names(each.changes), each.ahead])).toEqual([
      ["backend", [], 1],
      ["frontend", ["button.tsx"], 0],
    ]);
    expect((await readRepos(runGit, folder)).map((each) => each.changes)).toEqual([0, 0, 0]);

    expect(await chatTree(runGit, live, folder, "chat-1", "frontend")).toBe(join(work, "frontend"));
    for (const name of [undefined, "elsewhere", "../work/backend"]) {
      expect(await chatTree(runGit, live, folder, "chat-1", name)).toBeNull();
    }
  });
});
