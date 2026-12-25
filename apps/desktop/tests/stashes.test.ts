import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { worktreeOf } from "../src/main/branches";
import type { GitRunner } from "../src/main/git";
import {
  gitReason,
  parseStashes,
  readSource,
  readStashes,
  SourceControl,
} from "../src/main/source";
import { Stashes } from "../src/main/stashes";
import { GIT_ENV } from "./fixtures/repo";

const ENV = { ...GIT_ENV, LC_ALL: "C" };

const run: GitRunner = async (args, cwd) =>
  execFileSync("git", args, { cwd, env: ENV, encoding: "utf8", stdio: "pipe" });

const act: GitRunner = async (args, cwd) => {
  try {
    return await run(args, cwd);
  } catch (error) {
    throw new Error(gitReason(String((error as { stderr?: unknown }).stderr ?? "")));
  }
};

let root: string;
let repo: string;
let source: SourceControl;
let stashes: Stashes;

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: repo, env: ENV, encoding: "utf8", stdio: "pipe" }).trimEnd();
const write = (file: string, text: string) => writeFileSync(join(repo, file), text);
const read = (file: string) => readFileSync(join(repo, file), "utf8");
const list = () => readStashes(run, repo);

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "stashes-")));
  repo = join(root, "my-app");
  execFileSync("git", ["init", "-q", "-b", "main", repo], { env: ENV });
  write("a.txt", "one\n");
  write("b.txt", "one\n");
  git("add", ".");
  git("commit", "-q", "-m", "first");
  source = new SourceControl(run, act, async () => {});
  stashes = new Stashes(source, run, act);
}, 30_000);

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("parseStashes", () => {
  it("tells a name from the commit it was made on", () => {
    const of = (subject: string) => parseStashes(`abc\x1f${subject}\x1f2026-01-01T12:00:00Z\0`)[0];
    expect(of("On fix/login: try: again")).toMatchObject({ message: "try: again", branch: "fix/login" });
    expect(of("WIP on main: 0123abc first")).toMatchObject({ message: "first", branch: "main" });
    expect(of("WIP on (no branch): 0123abc first").branch).toBeNull();
    expect(of("something else")).toMatchObject({ message: "something else", branch: null });
    expect(parseStashes("")).toEqual([]);
  });
});

describe("push", () => {
  it("puts away what is staged, what isn't and new files", async () => {
    write("a.txt", "two\n");
    git("add", "a.txt");
    write("b.txt", "two\n");
    write("new.txt", "new\n");
    expect(await stashes.push(repo)).toEqual({ ok: true });
    expect(git("status", "--porcelain")).toBe("");
    expect((await readSource(run, repo))?.stashes).toMatchObject([
      { message: "first", branch: "main" },
    ]);
  });

  it("leaves the worktrees and repositories inside the folder as they are", async () => {
    git("worktree", "add", "-q", "-b", "chat/login", join(repo, ".trees", "login"));
    write(".trees/login/a.txt", "the agent's\n");
    write(".trees/login/new.txt", "the agent's\n");
    git("init", "-q", "inner");
    write("inner/mine.txt", "mine\n");
    write("a.txt", "two\n");
    expect(await stashes.push(repo)).toEqual({ ok: true });
    expect(read("a.txt")).toBe("one\n");
    expect(read(".trees/login/a.txt")).toBe("the agent's\n");
    expect(read(".trees/login/new.txt")).toBe("the agent's\n");
    expect(read("inner/mine.txt")).toBe("mine\n");
    // Those alone are nothing to stash.
    expect(await stashes.push(repo)).toEqual({ ok: false, error: "There is nothing to stash." });
    expect(await list()).toHaveLength(1);
  });
});

describe("apply", () => {
  it("puts the changes back, the staged ones staged, and keeps the stash", async () => {
    write("a.txt", "two\n");
    git("add", "a.txt");
    write("new.txt", "new\n");
    await stashes.push(repo);
    const [{ hash }] = await list();
    expect(await stashes.apply(repo, hash)).toEqual({ ok: true });
    expect(git("status", "--porcelain")).toBe("M  a.txt\n?? new.txt");
    expect(await list()).toHaveLength(1);
  });

  it("names the file in conflict, and won't put another on top", async () => {
    write("a.txt", "two\n");
    await stashes.push(repo);
    write("a.txt", "three\n");
    git("commit", "-q", "-a", "-m", "second");
    const [{ hash }] = await list();
    const error = "a.txt is in conflict: resolve it, then stage it.";
    expect(await stashes.apply(repo, hash)).toEqual({ ok: false, error });
    expect(read("a.txt")).toContain("<<<<<<<");
    expect(await stashes.apply(repo, hash)).toEqual({ ok: false, error });
    expect(await stashes.push(repo)).toEqual({ ok: false, error });
    expect(await list()).toHaveLength(1);
  });

  it("applies unstaged what can't be staged any more", async () => {
    write("a.txt", "one\ntwo\n");
    git("add", "a.txt");
    write("a.txt", "one\n");
    write("b.txt", "two\n");
    await stashes.push(repo);
    write("a.txt", "three\n");
    git("commit", "-q", "-a", "-m", "second");
    const [{ hash }] = await list();
    expect(await stashes.apply(repo, hash)).toEqual({ ok: true });
    expect(read("b.txt")).toBe("two\n");
  });

  it("changes nothing when your own changes are in the way", async () => {
    write("a.txt", "two\n");
    await stashes.push(repo);
    write("a.txt", "mine\n");
    const [{ hash }] = await list();
    const result = await stashes.apply(repo, hash);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("a.txt") });
    expect(read("a.txt")).toBe("mine\n");
  });
});

describe("drop", () => {
  const two = async () => {
    for (const text of ["two\n", "three\n"]) {
      write("a.txt", text);
      await stashes.push(repo);
    }
    return list();
  };

  it("deletes the one you named, wherever it is in the list now", async () => {
    const [newest, oldest] = await two();
    expect(await stashes.drop(repo, oldest.hash)).toEqual({ ok: true });
    expect((await list()).map(({ hash }) => hash)).toEqual([newest.hash]);
    expect(await stashes.drop(repo, oldest.hash)).toEqual({ ok: false, error: "That stash is gone." });
    expect(await stashes.apply(repo, "stash@{0}")).toEqual({ ok: false, error: "That stash is gone." });
  });

  it("puts back another that took its place in between", async () => {
    const before = await two();
    const late: GitRunner = async (args, cwd) => {
      if (args[1] === "drop") {
        write("a.txt", "an agent's\n");
        git("stash", "push", "-q", "-m", "agent");
      }
      return act(args, cwd);
    };
    const result = await new Stashes(source, run, late).drop(repo, before[0].hash);
    expect(result).toEqual({ ok: false, error: "The stashes have changed: look at them again." });
    const after = await list();
    expect(after).toHaveLength(3);
    expect(after[0]).toMatchObject({ message: "agent", branch: "main" });
  });
});

describe("worktreeOf", () => {
  it("gives the worktree a branch is checked out in, while it is there", async () => {
    const tree = join(root, "login");
    git("worktree", "add", "-q", "-b", "chat/login", tree);
    git("branch", "loose");
    expect(await worktreeOf(run, repo, "chat/login")).toBe(tree);
    expect(await worktreeOf(run, repo, "loose")).toBeNull();
    rmSync(tree, { recursive: true });
    expect(existsSync(tree)).toBe(false);
    expect(await worktreeOf(run, repo, "chat/login")).toBeNull();
  });
});
