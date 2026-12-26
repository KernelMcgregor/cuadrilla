// A project's graph as `window.openfleet.git.graph` gives it (src/main/git.ts), shaped like
// the fixture repo of tests/fixtures/repo.ts, with short made-up hashes.

import type { GitGraph, GraphBranch, GraphCommit, GraphRef } from "../../src/main/git";

const ref = (name: string, kind: GraphRef["kind"] = "branch"): GraphRef => ({ name, kind });

function commit(hash: string, parents: string[], branch: string, refs: GraphRef[] = []): GraphCommit {
  return {
    hash,
    parents,
    branch,
    refs,
    message: `${hash} work`,
    committerDate: "2026-01-01T12:00:00Z",
    author: "Dev",
    yours: false,
    sync: null,
  };
}

export function graph(fields: Partial<GitGraph> = {}): GitGraph {
  const branches: GraphBranch[] = [
    { name: "main", head: "c6", upstream: null },
    { name: "fix/typo", head: "c4", upstream: null },
    { name: "orch/lead-1a2b", head: "l1", upstream: null },
    { name: "task/m5-git", head: "t2", upstream: null },
  ];
  return {
    base: "main",
    commits: [
      commit("l1", ["t2"], "orch/lead-1a2b", [ref("orch/lead-1a2b")]),
      commit("t2", ["t1"], "task/m5-git", [ref("task/m5-git")]),
      commit("t1", ["c2"], "task/m5-git"),
      commit("c6", ["c5"], "main", [ref("main")]),
      commit("c5", ["c3", "c4"], "main"),
      commit("c4", ["c3"], "fix/typo", [ref("fix/typo")]),
      commit("c3", ["c2"], "main"),
      commit("c2", ["c1"], "main"),
      commit("c1", [], "main"),
    ],
    branches,
    truncated: false,
    ...fields,
  };
}
