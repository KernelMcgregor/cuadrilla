// A small Git repo built with real `git` in a temporary directory, for the graph tests:
//
//   main:          c1 - c2 - c3 - c5 (merge of fix/typo) - c6
//   fix/typo:            \- c4 -/
//   task/m5-git:      c1 - c2 - t1 - t2          (behind main by 4, ahead by 2), in a worktree
//   orch/lead-1a2b:   t2 - l1                     (on task/m5-git), in a worktree
//
// Dates and author are fixed, and the user's Git configuration is kept out, so every run gives
// the same commits.

import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Dev",
  GIT_AUTHOR_EMAIL: "dev@example.com",
  GIT_COMMITTER_NAME: "Dev",
  GIT_COMMITTER_EMAIL: "dev@example.com",
};

export interface FixtureRepo {
  /** The temporary directory: the repo is `<root>/my-app`, its worktrees beside it. */
  root: string;
  repo: string;
  worktrees: { task: string; lead: string };
  /** Each commit's hash by its subject. */
  hash: Record<string, string>;
  remove(): void;
}

export function buildFixtureRepo(): FixtureRepo {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "graph-")));
  const repo = join(root, "my-app");
  let tick = 0;
  const git = (args: string[], cwd = repo): string => {
    // One second apart, so the committer dates order the commits.
    const date = new Date(Date.UTC(2026, 0, 1, 12, 0, tick)).toISOString();
    return execFileSync("git", args, {
      cwd,
      env: { ...GIT_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      encoding: "utf8",
    }).trim();
  };
  const hash: Record<string, string> = {};
  const commit = (subject: string, cwd = repo) => {
    tick += 1;
    writeFileSync(join(cwd, `${subject}.txt`), subject);
    git(["add", "."], cwd);
    git(["commit", "-q", "-m", subject], cwd);
    hash[subject] = git(["rev-parse", "HEAD"], cwd);
  };

  execFileSync("git", ["init", "-q", "-b", "main", repo], { env: GIT_ENV });
  commit("c1");
  commit("c2");
  git(["branch", "task/m5-git"]);
  commit("c3");
  git(["switch", "-q", "-c", "fix/typo"]);
  commit("c4");
  git(["switch", "-q", "main"]);
  tick += 1;
  git(["merge", "-q", "--no-ff", "-m", "c5", "fix/typo"]);
  hash.c5 = git(["rev-parse", "HEAD"]);
  commit("c6");

  const task = join(root, "task");
  git(["worktree", "add", "-q", task, "task/m5-git"]);
  commit("t1", task);
  commit("t2", task);
  const lead = join(root, "lead");
  git(["worktree", "add", "-q", "-b", "orch/lead-1a2b", lead, "task/m5-git"]);
  commit("l1", lead);

  return {
    root,
    repo,
    worktrees: { task, lead },
    hash,
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}
