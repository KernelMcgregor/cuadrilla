// The Issues panel's issues: for a project, the open issues of its source, each with its labels,
// assignees, milestone and the open issues that block it, and the signed-in user, for "assigned
// to me" (ADR 0003). The source is the repo's host, read as the pull requests are
// (src/main/forge.ts): the host from the `origin` remote and the token from the CLI sign-in; or
// a Linear team, with the key from `LINEAR_API_KEY`. No host error text reaches the renderer.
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
import type { IssueKey } from "./issueRules";
import type { IssueSource, LinearSource } from "./issueSource";

export interface IssueSummary {
  key: IssueKey;
  title: string;
  url: string;
  labels: string[];
  /** Logins; in Linear, display names. */
  assignees: string[];
  milestone: string | null;
  /** The open issues blocking it; null when they couldn't be read. */
  blockedBy: IssueKey[] | null;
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

export interface IssueDeps extends PullDeps {
  /** A signed-in Linear; throws `ForgeAuthError` when there is no key. */
  linear(): Promise<LinearSource>;
}

export const LINEAR_HOST = "linear.app";

const ISSUE_LIMIT = 100;

export class IssueReader {
  private readonly cache: ReadCache<IssuesResult>;

  constructor(
    private readonly deps: IssueDeps,
    ttlMs = PULLS_TTL_MS,
  ) {
    this.cache = new ReadCache(deps.now, ttlMs);
  }

  /** The open issues of the repo at this path, from its source; a failure comes back as a
   *  message. */
  read(repoPath: string, source: IssueSource): Promise<IssuesResult> {
    if (source.kind === "linear") {
      const { team } = source;
      return this.cache.read(`${repoPath}\nlinear:${team}`, () => this.fetchLinear(team));
    }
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
        key: String(issue.number),
        title: issue.title,
        url: issue.url,
        labels: issue.labels.map((label) => label.name),
        assignees: issue.assignees.map((user) => user.login),
        milestone: issue.milestone,
        blockedBy: await forge.listBlockers(remote.repo, issue.number).then(
          (numbers) => numbers.map(String),
          () => null,
        ),
      }));
      return { ok: true, host: remote.host, me, issues };
    } catch (error) {
      // The sign-in error says what to run and carries no token; a host's own error might.
      if (error instanceof ForgeAuthError) return { ok: false, error: error.message };
      return { ok: false, error: `Couldn't read the issues from ${remote.host}.` };
    }
  }

  private async fetchLinear(team: string): Promise<IssuesResult> {
    try {
      const linear = await this.deps.linear();
      const [listed, me] = await Promise.all([
        linear.listIssues(team, { state: "open", limit: ISSUE_LIMIT }),
        linear.currentUser().then(
          (user) => user.login,
          () => null,
        ),
      ]);
      const issues = await inBatches(listed, CONCURRENCY, async (issue): Promise<IssueSummary> => ({
        key: issue.identifier,
        title: issue.title,
        url: issue.url,
        labels: issue.labels.map((label) => label.name),
        assignees: issue.assignees.map((user) => user.login),
        milestone: issue.milestone,
        blockedBy: await linear.listBlockers(issue.identifier).catch(() => null),
      }));
      return { ok: true, host: LINEAR_HOST, me, issues };
    } catch (error) {
      if (error instanceof ForgeAuthError) return { ok: false, error: error.message };
      return { ok: false, error: `Couldn't read team ${team}'s issues from Linear.` };
    }
  }
}
