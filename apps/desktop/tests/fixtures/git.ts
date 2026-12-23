// `window.openfleet.git` for tests whose screens don't read the graph.

import type { OpenfleetApi } from "../../src/preload";

export function noGit(): OpenfleetApi["git"] {
  return {
    graph: async () => Promise.reject(new Error("no graph")),
    head: async () => null,
    source: async () => null,
    sync: async () => ({ ok: false, error: "no git" }),
    pulls: async () => ({ ok: false, error: "no pull requests" }),
    issueSource: async () => ({ kind: "host" }),
    setIssueSource: async () => {},
    issues: async () => ({ ok: false, error: "no issues" }),
    issue: async () => ({ ok: false, error: "no issue" }),
    assignIssue: async () => ({ ok: false, error: "no issue" }),
    reviewRequests: async () => ({ ok: false, error: "no review requests" }),
    startReview: async () => ({ ok: false, error: "no review" }),
    openPull: async () => ({ ok: false, error: "no pull request" }),
    reviewDraft: async () => ({ ok: false, error: "no review" }),
    submitReview: async () => ({ ok: false, error: "no review" }),
    pull: async () => ({ ok: false, error: "no pull request" }),
    checkLog: async () => ({ ok: false, error: "no log" }),
    reply: async () => ({ ok: false, error: "no reply" }),
    resolve: async () => ({ ok: false, error: "no thread" }),
    onPullsChanged: () => () => {},
    syncStatus: async () => ({ delayed: false, until: null }),
    onSyncStatus: () => () => {},
  };
}

/** No trackers: a panel under test here reads none. */
export const noIssues = () => ({}) as typeof window.openfleet.issues;
