// `window.openfleet.git` for tests whose screens don't read the graph.

import type { OpenfleetApi } from "../../src/preload";

export function noGit(): OpenfleetApi["git"] {
  return {
    repos: async () => [],
    graph: async () => Promise.reject(new Error("no graph")),
    head: async () => null,
    source: async () => null,
    tasks: async () => [],
    sync: async () => ({ ok: false, error: "no git" }),
    addRemote: async () => ({ ok: false, error: "no git" }),
    commitDetails: async () => null,
    commitDiff: async () => ({ kind: "gone" }),
    diff: async () => ({ kind: "gone" }),
    stage: async () => ({ ok: false, error: "no git" }),
    unstage: async () => ({ ok: false, error: "no git" }),
    stageHunk: async () => ({ ok: false, error: "no git" }),
    unstageHunk: async () => ({ ok: false, error: "no git" }),
    discard: async () => ({ ok: false, error: "no git" }),
    commit: async () => ({ ok: false, error: "no git" }),
    branches: async () => null,
    switchBranch: async () => ({ ok: false, error: "no git" }),
    createBranch: async () => ({ ok: false, error: "no git" }),
    renameBranch: async () => ({ ok: false, error: "no git" }),
    onlyOnBranch: async () => null,
    deleteBranch: async () => ({ ok: false, error: "no git" }),
    showWorktree: async () => ({ ok: false, error: "no git" }),
    stash: async () => ({ ok: false, error: "no git" }),
    applyStash: async () => ({ ok: false, error: "no git" }),
    dropStash: async () => ({ ok: false, error: "no git" }),
    pulls: async () => ({ ok: false, error: "no pull requests" }),
    branchChecks: async () => ({}),
    reviewRequests: async () => ({ ok: false, error: "no review requests" }),
    startReview: async () => ({ ok: false, error: "no review" }),
    openPull: async () => ({ ok: false, error: "no pull request" }),
    reviewDraft: async () => ({ ok: false, error: "no review" }),
    submitReview: async () => ({ ok: false, error: "no review" }),
    pull: async () => ({ ok: false, error: "no pull request" }),
    checkLog: async () => ({ ok: false, error: "no log" }),
    reply: async () => ({ ok: false, error: "no reply" }),
    merge: async () => ({ ok: false, error: "no merge" }),
    resolve: async () => ({ ok: false, error: "no thread" }),
    applySuggestion: async () => ({ ok: false, error: "no suggestion" }),
    onPullsChanged: () => () => {},
    syncStatus: async () => ({ delayed: false, until: null }),
    onSyncStatus: () => () => {},
  };
}

/** No trackers: a panel under test here reads none. */
export const noIssues = () => ({}) as typeof window.openfleet.issues;
