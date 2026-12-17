// A project's graph as `window.openfleet.git.graph` gives it (src/main/git.ts), shaped like
// the fixture repo of tests/fixtures/repo.ts, with short made-up hashes.

import type { GitGraph, GraphBranch, GraphCommit } from "../../src/main/git";

function commit(hash: string, parents: string[], branch: string, refs: string[] = []): GraphCommit {
  return {
    hash,
    parents,
    branch,
    refs,
    message: `${hash} work`,
    committerDate: "2026-01-01T12:00:00Z",
    author: "Dev",
  };
}

export function graph(fields: Partial<GitGraph> = {}): GitGraph {
  const branches: GraphBranch[] = [
    { name: "main", head: "c6", ahead: 0, behind: 0, worktree: "/work/my-app" },
    { name: "fix/typo", head: "c4", ahead: 0, behind: 2, worktree: null },
    {
      name: "orch/lead-1a2b",
      head: "l1",
      ahead: 3,
      behind: 4,
      worktree: "/work/my-app/.orch/worktrees/lead-1a2b",
    },
    { name: "task/m5-git", head: "t2", ahead: 2, behind: 4, worktree: null },
  ];
  return {
    base: "main",
    currentBranch: "main",
    commits: [
      commit("l1", ["t2"], "orch/lead-1a2b", ["orch/lead-1a2b"]),
      commit("t2", ["t1"], "task/m5-git", ["task/m5-git"]),
      commit("t1", ["c2"], "task/m5-git"),
      commit("c6", ["c5"], "main", ["HEAD -> main"]),
      commit("c5", ["c3", "c4"], "main"),
      commit("c4", ["c3"], "fix/typo", ["fix/typo"]),
      commit("c3", ["c2"], "main"),
      commit("c2", ["c1"], "main"),
      commit("c1", [], "main"),
    ],
    branches,
    worktrees: [],
    truncated: false,
    ...fields,
  };
}
