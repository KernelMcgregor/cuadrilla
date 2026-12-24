import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { GitRunner } from "../src/main/git";
import { baseOf, findRepos, readRepos, repoPath } from "../src/main/repos";

let root: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@localhost", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
const run: GitRunner = async (args, cwd) => git(cwd, ...args);

function repo(name: string, branch = "main"): string {
  const path = join(root, name);
  mkdirSync(path, { recursive: true });
  git(path, "init", "-q", "-b", branch);
  git(path, "commit", "-q", "--allow-empty", "-m", "one");
  return path;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "repos-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the repositories of a folder", () => {
  it("are those one level down, by name, without node_modules", async () => {
    const [front, back] = [repo("frontend"), repo("backend")];
    repo("node_modules");
    repo("docs/deep");
    writeFileSync(join(root, "notes.txt"), "");
    expect(await findRepos(root)).toEqual([
      { name: "backend", path: back },
      { name: "frontend", path: front },
    ]);
    // A worktree's .git is a file.
    git(front, "worktree", "add", "-q", "-b", "fix", join(root, "tree"));
    expect((await findRepos(root)).map((each) => each.name)).toContain("tree");
  });

  it("is the folder alone when it is one itself, and none in a plain or missing folder", async () => {
    const own = repo("my-app");
    repo("my-app/vendored");
    expect(await findRepos(own)).toEqual([{ name: "my-app", path: own }]);
    mkdirSync(join(root, "plain"));
    expect(await findRepos(join(root, "plain"))).toEqual([]);
    expect(await findRepos(join(root, "gone"))).toEqual([]);
  });

  it("are found by name only, never by a path", async () => {
    const front = repo("frontend");
    expect(await repoPath(root)).toBe(front); // its only one
    repo("backend");
    expect(await repoPath(root)).toBe(root);
    expect(await repoPath(root, "frontend")).toBe(front);
    for (const name of ["../frontend", front, "gone", 7, ""])
      expect(await repoPath(root, name)).toBeNull();
  });

  it("each say their branch, commits to push and changes", async () => {
    const front = repo("frontend");
    repo("backend", "feat/auth");
    git(root, "init", "-q", "--bare", "hub.git");
    git(front, "remote", "add", "origin", join(root, "hub.git"));
    git(front, "push", "-q", "-u", "origin", "main");
    git(front, "commit", "-q", "--allow-empty", "-m", "two");
    writeFileSync(join(front, "new.ts"), "");
    const head = expect.stringMatching(/^[0-9a-f]{7}$/);
    expect(await readRepos(run, root)).toEqual([
      { name: "backend", branch: "feat/auth", head, ahead: null, behind: null, changes: 0 },
      { name: "frontend", branch: "main", head, ahead: 1, behind: 0, changes: 1 },
    ]);
  });

  it("are listed also when git can't read them", async () => {
    mkdirSync(join(root, "damaged", ".git"), { recursive: true });
    expect(await readRepos(run, root)).toMatchObject([{ name: "damaged", unreadable: true }]);
  });

  it("compare with origin's default branch, else the one checked out", async () => {
    const back = repo("backend", "trunk");
    git(back, "switch", "-q", "-c", "feat/auth");
    expect(await baseOf(run, back)).toBe("feat/auth");
    git(back, "update-ref", "refs/remotes/origin/trunk", "HEAD");
    git(back, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
    expect(await baseOf(run, back)).toBe("trunk");
  });

  it("runs no file watcher that a repository's own settings name", async () => {
    const path = repo("frontend");
    const ran = join(root, "ran");
    git(path, "config", "core.fsmonitor", `touch '${ran}'; false`);
    expect((await readRepos(run, root)).map(({ name }) => name)).toEqual(["frontend"]);
    expect(existsSync(ran)).toBe(false);
    git(path, "status");
    expect(existsSync(ran)).toBe(true); // git itself would have run it
  });
});
