// The Issues panel's issues: for a project's repo, the open issues on its host, each with its
// labels, assignees, milestone and the open issues that block it, and the signed-in user, for
// "assigned to me" (ADR 0003). Read as the pull requests are (src/main/forge.ts): the host from
// the `origin` remote, the token from the CLI sign-in, and no host error text to the renderer.
// Issue bodies are left out: they are untrusted text, read only when an issue is assigned.

import { ForgeAuthError } from "@openfleet/forge";

import {
  CONCURRENCY,
  inBatches,
  originOf,
  type PullDeps,
  PULLS_TTL_MS,
  ReadCache,
} from "./forge";

export interface IssueSummary {
  number: number;
  title: string;
  url: string;
  labels: string[];
  /** Logins. */
  assignees: string[];
  milestone: string | null;
  /** The open issues blocking it; null when they couldn't be read. */
  blockedBy: number[] | null;
}

export type IssuesResult =
  | {
      ok: true;
      host: string;
      /** The signed-in user's login; null when it couldn't be read. */
      me: string | null;
      issues: IssueSummary[];
    }
  | { ok: false; error: string };

const ISSUE_LIMIT = 100;

export class IssueReader {
  private readonly cache: ReadCache<IssuesResult>;

  constructor(
    private readonly deps: PullDeps,
    ttlMs = PULLS_TTL_MS,
  ) {
    this.cache = new ReadCache(deps.now, ttlMs);
  }

  /** The open issues of the repo at this path; a failure comes back as a message. */
  read(repoPath: string): Promise<IssuesResult> {
    return this.cache.read(repoPath, () => this.fetch(repoPath));
  }

  private async fetch(repoPath: string): Promise<IssuesResult> {
    const remote = await originOf(this.deps.run, repoPath, "issues");
    if (typeof remote === "string") return { ok: false, error: remote };
    try {
      const forge = await this.deps.forge(remote.kind, remote.host);
      const [listed, me] = await Promise.all([
        forge.listIssues(remote.repo, { state: "open", limit: ISSUE_LIMIT }),
        forge.currentUser().then(
          (user) => user.login,
          () => null,
        ),
      ]);
      const issues = await inBatches(listed, CONCURRENCY, async (issue): Promise<IssueSummary> => ({
        number: issue.number,
        title: issue.title,
        url: issue.url,
        labels: issue.labels.map((label) => label.name),
        assignees: issue.assignees.map((user) => user.login),
        milestone: issue.milestone,
        blockedBy: await forge.listBlockers(remote.repo, issue.number).catch(() => null),
      }));
      return { ok: true, host: remote.host, me, issues };
    } catch (error) {
      // The sign-in error says what to run and carries no token; a host's own error might.
      if (error instanceof ForgeAuthError) return { ok: false, error: error.message };
      return { ok: false, error: `Couldn't read the issues from ${remote.host}.` };
    }
  }
}
