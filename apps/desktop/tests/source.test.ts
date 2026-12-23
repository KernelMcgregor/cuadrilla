import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { GitRunner } from "../src/main/git";
import {
  gitReason,
  parseStatus,
  readSource,
  SourceControl,
  withoutCredentials,
} from "../src/main/source";
import { GIT_ENV } from "./fixtures/repo";

const ENV = { ...GIT_ENV, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };

const runGit: GitRunner = async (args, cwd) =>
  execFileSync("git", args, { cwd, env: ENV, encoding: "utf8", stdio: "pipe" });

/** As `runGitRemote` in system.ts: git's reason when it fails. */
const runRemote: GitRunner = async (args, cwd) => {
  try {
    return execFileSync("git", args, { cwd, env: ENV, encoding: "utf8", stdio: "pipe" });
  } catch (error) {
    throw new Error(gitReason(String((error as { stderr?: unknown }).stderr ?? "")));
  }
};

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, env: ENV, encoding: "utf8", stdio: "pipe" }).trim();

let root: string;
/** The folder of the window, a clone of `origin.git`. */
let repo: string;
/** Someone else's clone, who pushes to the same remote. */
let other: string;
let source: SourceControl;

function commit(cwd: string, file: string, text: string, message: string) {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", message);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "source-"));
  git(root, "init", "-q", "--bare", "-b", "main", "origin.git");
  repo = join(root, "my-app");
  git(root, "init", "-q", "-b", "main", repo);
  commit(repo, "README.md", "hello\n", "first");
  git(repo, "remote", "add", "origin", join(root, "origin.git"));
  git(repo, "push", "-q", "-u", "origin", "main");
  other = join(root, "other");
  git(root, "clone", "-q", join(root, "origin.git"), other);
  source = new SourceControl(runGit, runRemote);
}, 30_000);

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("readSource", () => {
  it("gives the branch, its upstream and nothing to do in a clean clone", async () => {
    const state = await readSource(runGit, repo);
    expect(state).toMatchObject({
      branch: "main",
      upstream: "origin/main",
      remotes: ["origin"],
      ahead: 0,
      behind: 0,
      changes: [],
      toPush: [],
      toPull: [],
    });
    expect(state!.head).toBe(git(repo, "rev-parse", "--short=7", "HEAD"));
  });

  it("lists the uncommitted changes: staged, not staged, renamed and untracked", async () => {
    commit(repo, "old name.txt", "a\n", "second");
    git(repo, "push", "-q");
    writeFileSync(join(repo, "README.md"), "changed\n");
    writeFileSync(join(repo, "new file.ts"), "x\n");
    git(repo, "mv", "old name.txt", "new name.txt");
    writeFileSync(join(repo, "added.ts"), "y\n");
    git(repo, "add", "added.ts");

    const { changes } = (await readSource(runGit, repo))!;
    expect(changes).toEqual(
      expect.arrayContaining([
        { path: "README.md", from: null, kind: "modified", staged: false, unstaged: true },
        { path: "added.ts", from: null, kind: "added", staged: true, unstaged: false },
        {
          path: "new name.txt",
          from: "old name.txt",
          kind: "renamed",
          staged: true,
          unstaged: false,
        },
        { path: "new file.ts", from: null, kind: "untracked", staged: false, unstaged: true },
      ]),
    );
    expect(changes).toHaveLength(4);
  });

  it("lists the commits to push and to pull, the newest first", async () => {
    commit(other, "theirs.txt", "1\n", "theirs");
    git(other, "push", "-q");
    commit(repo, "mine.txt", "1\n", "mine one");
    commit(repo, "mine2.txt", "2\n", "mine two");
    git(repo, "fetch", "-q");

    const state = (await readSource(runGit, repo))!;
    expect(state.ahead).toBe(2);
    expect(state.behind).toBe(1);
    expect(state.toPush.map((c) => c.message)).toEqual(["mine two", "mine one"]);
    expect(state.toPull.map((c) => c.message)).toEqual(["theirs"]);
    expect(state.toPull[0]).toMatchObject({ author: "Dev" });
  });

  it("gives no upstream for a branch that isn't on the remote, and a detached head", async () => {
    git(repo, "switch", "-q", "-c", "fix-login-3f2a");
    expect(await readSource(runGit, repo)).toMatchObject({
      branch: "fix-login-3f2a",
      upstream: null,
      ahead: null,
      behind: null,
    });
    git(repo, "switch", "-q", "--detach");
    expect(await readSource(runGit, repo)).toMatchObject({ branch: null, upstream: null });
  });

  it("gives null for a folder without Git", async () => {
    const plain = join(root, "notes");
    mkdirSync(plain);
    const none: GitRunner = async () => Promise.reject(new Error("not a git repository"));
    expect(await readSource(none, plain)).toBeNull();
  });
});

describe("Fetch, Pull and Push", () => {
  it("fetches what the remote has, and pulls it", async () => {
    commit(other, "theirs.txt", "1\n", "theirs");
    git(other, "push", "-q");

    expect(await source.sync(repo, "fetch")).toEqual({ ok: true });
    expect((await source.read(repo))!.behind).toBe(1);

    expect(await source.sync(repo, "pull")).toEqual({ ok: true });
    expect(await source.read(repo)).toMatchObject({ ahead: 0, behind: 0 });
    expect(git(repo, "log", "-1", "--format=%s")).toBe("theirs");
  });

  it("pushes commits to the remote", async () => {
    commit(repo, "mine.txt", "1\n", "mine");
    expect((await source.read(repo))!.ahead).toBe(1);

    expect(await source.sync(repo, "push")).toEqual({ ok: true });
    expect((await source.read(repo))!.ahead).toBe(0);
    expect(git(join(root, "origin.git"), "log", "-1", "--format=%s", "main")).toBe("mine");
  });

  it("publishes a new branch the first time it is pushed", async () => {
    git(repo, "switch", "-q", "-c", "fix-login-3f2a");
    commit(repo, "fix.txt", "1\n", "fix");

    expect(await source.sync(repo, "push")).toEqual({ ok: true });
    expect((await source.read(repo))!).toMatchObject({
      upstream: "origin/fix-login-3f2a",
      ahead: 0,
    });
  });

  it("says why a push is rejected when the remote moved on", async () => {
    commit(other, "theirs.txt", "1\n", "theirs");
    git(other, "push", "-q");
    commit(repo, "mine.txt", "1\n", "mine");

    const result = await source.sync(repo, "push");
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toMatch(/rejected|failed to push/);
    expect(git(join(root, "origin.git"), "log", "-1", "--format=%s", "main")).toBe("theirs");
  });

  it("pulls only a fast-forward: diverged work is left for you to merge or rebase", async () => {
    commit(other, "theirs.txt", "1\n", "theirs");
    git(other, "push", "-q");
    commit(repo, "mine.txt", "1\n", "mine");
    const before = git(repo, "rev-parse", "HEAD");

    const result = await source.sync(repo, "pull");
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toMatch(/fast-forward/i);
    expect(git(repo, "rev-parse", "HEAD")).toBe(before);
  });

  it("explains instead of running git when there is no remote, upstream or branch", async () => {
    const lonely = join(root, "lonely");
    git(root, "init", "-q", "-b", "main", lonely);
    commit(lonely, "a.txt", "1\n", "a");
    expect(await source.sync(lonely, "push")).toEqual({
      ok: false,
      error: "This folder has no remote to push to.",
    });
    expect(await source.sync(lonely, "fetch")).toEqual({
      ok: false,
      error: "This folder has no remote to fetch from.",
    });

    git(repo, "switch", "-q", "-c", "fix-login-3f2a");
    expect(await source.sync(repo, "pull")).toEqual({
      ok: false,
      error: "fix-login-3f2a isn't on a remote yet, so there is nothing to pull. Push it first.",
    });

    git(repo, "switch", "-q", "--detach");
    expect(await source.sync(repo, "push")).toEqual({
      ok: false,
      error: "No branch is checked out, so there is nothing to push.",
    });
  });

  it("says when the remote is out of reach", async () => {
    renameSync(join(root, "origin.git"), join(root, "gone.git"));
    const result = await source.sync(repo, "fetch");
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toMatch(/^fatal:/);
  });

  it("runs one action at a time per folder", async () => {
    let release!: () => void;
    const slow = new SourceControl(runGit, (args, cwd) =>
      new Promise((resolve) => (release = () => resolve(runRemote(args, cwd)))),
    );
    const first = slow.sync(repo, "fetch");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await slow.sync(repo, "push")).toEqual({
      ok: false,
      error: "Git is still busy with this folder.",
    });
    release();
    expect(await first).toEqual({ ok: true });
  });
});

describe("Add remote", () => {
  it("adds origin to a repository without a remote, and Push then publishes to it", async () => {
    git(root, "init", "-q", "--bare", "-b", "main", "empty.git");
    const lonely = join(root, "lonely");
    git(root, "init", "-q", "-b", "main", lonely);
    commit(lonely, "a.txt", "1\n", "a");

    expect(await source.addRemote(lonely, ` ${join(root, "empty.git")} `)).toEqual({ ok: true });
    expect(git(lonely, "remote", "get-url", "origin")).toBe(join(root, "empty.git"));
    expect((await source.read(lonely))!.remotes).toEqual(["origin"]);

    expect(await source.sync(lonely, "push")).toEqual({ ok: true });
    expect((await source.read(lonely))!).toMatchObject({ upstream: "origin/main", ahead: 0 });
    expect(git(join(root, "empty.git"), "log", "-1", "--format=%s", "main")).toBe("a");
  });

  it("refuses no URL, an option, a folder with a remote and a folder without Git", async () => {
    const lonely = join(root, "lonely");
    git(root, "init", "-q", "-b", "main", lonely);
    expect(await source.addRemote(lonely, "  ")).toEqual({
      ok: false,
      error: "Give the remote's URL.",
    });
    for (const url of ["--mirror=fetch", "two words", "a\nb", "ext::sh -c id", "ext::git-x"]) {
      expect(await source.addRemote(lonely, url)).toEqual({
        ok: false,
        error: "That isn't a remote URL.",
      });
    }
    expect(git(lonely, "remote")).toBe("");

    expect(await source.addRemote(repo, join(root, "other.git"))).toEqual({
      ok: false,
      error: "This folder has a remote already.",
    });
    expect(git(repo, "remote", "get-url", "origin")).toBe(join(root, "origin.git"));

    const plain = join(root, "notes");
    mkdirSync(plain);
    const none = new SourceControl(async () => Promise.reject(new Error("no git")), runRemote);
    expect(await none.addRemote(plain, join(root, "origin.git"))).toEqual({
      ok: false,
      error: "This folder has no Git.",
    });
  });
});

describe("parseStatus", () => {
  it("reads a conflict, a type change and a copy", () => {
    const text = [
      "# branch.oid 0123456789abcdef0123456789abcdef01234567",
      "# branch.head main",
      "u UU N... 100644 100644 100644 100644 a b c src/both changed.ts",
      "1 .T N... 100644 120000 120000 a b src/link",
      "2 C. N... 100644 100644 100644 a b C100 copy.ts",
      "orig.ts",
      "",
    ].join("\0");
    expect(parseStatus(text)).toEqual({
      branch: "main",
      head: "0123456",
      upstream: null,
      ahead: null,
      behind: null,
      changes: [
        {
          path: "src/both changed.ts",
          from: null,
          kind: "conflicted",
          staged: false,
          unstaged: true,
        },
        { path: "src/link", from: null, kind: "modified", staged: false, unstaged: true },
        { path: "copy.ts", from: "orig.ts", kind: "copied", staged: true, unstaged: false },
      ],
    });
  });

  it("reads a repo before its first commit", () => {
    const text = "# branch.oid (initial)\0# branch.head main\0? a.txt\0";
    expect(parseStatus(text)).toMatchObject({
      branch: "main",
      head: null,
      changes: [{ path: "a.txt" }],
    });
  });
});

describe("gitReason", () => {
  it("keeps git's fatal, error and rejected lines, without hints or credentials", () => {
    const stderr = [
      "To https://dev:ghp_secret@github.com/my-org/my-app.git",
      " ! [rejected]        main -> main (fetch first)",
      "error: failed to push some refs to 'https://dev:ghp_secret@github.com/my-org/my-app.git'",
      "hint: Updates were rejected because the remote contains work that you do not",
      "hint: have locally.",
      "",
    ].join("\n");
    expect(gitReason(stderr)).toBe(
      "! [rejected]        main -> main (fetch first)\n" +
        "error: failed to push some refs to 'https://github.com/my-org/my-app.git'",
    );
  });

  it("falls back to the last line", () => {
    expect(gitReason("Counting objects: 3\rsomething odd happened\n")).toBe(
      "something odd happened",
    );
  });

  it("removes a user and password from any URL", () => {
    expect(withoutCredentials("ssh://git:pw@host/x and https://token@host/y")).toBe(
      "ssh://host/x and https://host/y",
    );
  });
});
