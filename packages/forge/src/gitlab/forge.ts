// The Forge on GitLab (ADR 0003): merge requests stand for pull requests, resolvable discussions
// for review threads, and the jobs of a commit's latest pipeline for its checks.

import { tokenFromCli } from "../auth.js";
import { type Forge, ForgeMergeError, ForgeUnsupportedError } from "../forge.js";
import type { RateLimit } from "../rateLimit.js";
import type {
  Check,
  Comment,
  Issue,
  IssueQuery,
  Label,
  NewIssue,
  NewPullRequest,
  NewReview,
  PullRequest,
  PullRequestQuery,
  RepoRef,
  ReviewDecision,
  ReviewThread,
  SubmittedReview,
  User,
} from "../types.js";
import { GitLabError, GitLabClient } from "./client.js";
import * as map from "./map.js";

export interface GitLabForgeOptions {
  token: string;
  /** The API's base URL; a self-managed instance's is `https://<host>/api/v4`. */
  baseUrl?: string;
  /** Usernames of bots (GitLab marks none in these APIs), such as the account CodeRabbit posts as. */
  botUsernames?: string[];
  /** Replaces the global `fetch`; tests pass one that answers from recorded responses. */
  fetch?: typeof fetch;
}

const DEFAULT_LIMIT = 100;
const APPROVALS_AT_ONCE = 6;

const STATES = { open: "opened", closed: "closed", merged: "merged", all: "all" } as const;

export class GitLabForge implements Forge {
  readonly kind = "gitlab" as const;
  private readonly api: GitLabClient;
  private readonly isBot: map.BotCheck;

  constructor(options: GitLabForgeOptions) {
    this.api = new GitLabClient(options.baseUrl ?? "https://gitlab.com/api/v4", options.token, options.fetch);
    const bots = new Set(options.botUsernames ?? []);
    this.isBot = (username) => bots.has(username);
  }

  /** Signs in with the user's `glab` login for the host. */
  static async fromCli(options: { hostname?: string; botUsernames?: string[] } = {}): Promise<GitLabForge> {
    const hostname = options.hostname ?? "gitlab.com";
    const token = await tokenFromCli("gitlab", { hostname });
    return new GitLabForge({
      token,
      baseUrl: `https://${hostname}/api/v4`,
      ...(options.botUsernames && { botUsernames: options.botUsernames }),
    });
  }

  // -- issues -----------------------------------------------------------------------------------

  async listIssues(repo: RepoRef, query: IssueQuery = {}): Promise<Issue[]> {
    const raw = await this.api.list<map.RawIssue>(
      `${project(repo)}/issues`,
      {
        state: STATES[query.state ?? "open"],
        labels: query.labels?.join(","),
        assignee_username: query.assignee,
        with_labels_details: true,
      },
      query.limit ?? DEFAULT_LIMIT,
    );
    return raw.map((i) => map.issue(i, this.isBot));
  }

  async getIssue(repo: RepoRef, number: number): Promise<Issue> {
    return map.issue(await this.rawIssue(repo, number), this.isBot);
  }

  async createIssue(repo: RepoRef, issue: NewIssue): Promise<Issue> {
    const raw = await this.api.request<map.RawIssue>("POST", `${project(repo)}/issues`, {
      body: {
        title: issue.title,
        ...(issue.body !== undefined && { description: issue.body }),
        ...(issue.labels && { labels: issue.labels.join(",") }),
        ...(issue.assignees && { assignee_ids: await this.userIds(issue.assignees) }),
      },
    });
    return map.issue(raw, this.isBot);
  }

  async listIssueComments(repo: RepoRef, number: number): Promise<Comment[]> {
    const [issue, notes] = await Promise.all([
      this.rawIssue(repo, number),
      this.api.list<map.RawNote>(`${project(repo)}/issues/${number}/notes`, { sort: "asc", order_by: "created_at" }),
    ]);
    // System notes record events (label changes, mentions); they are not comments.
    return notes.filter((n) => !n.system).map((n) => map.note(n, issue.web_url, this.isBot));
  }

  async addIssueComment(repo: RepoRef, number: number, body: string): Promise<Comment> {
    // Read first, so a failed read never follows a comment that was posted.
    const issue = await this.rawIssue(repo, number);
    const note = await this.api.request<map.RawNote>("POST", `${project(repo)}/issues/${number}/notes`, {
      body: { body },
    });
    return map.note(note, issue.web_url, this.isBot);
  }

  async setIssueLabels(repo: RepoRef, number: number, labels: string[]): Promise<Label[]> {
    const raw = await this.updateIssue(repo, number, { labels: labels.join(",") });
    return map.issue(raw, this.isBot).labels;
  }

  async setIssueAssignees(repo: RepoRef, number: number, logins: string[]): Promise<User[]> {
    const raw = await this.updateIssue(repo, number, { assignee_ids: await this.userIds(logins) });
    return map.issue(raw, this.isBot).assignees;
  }

  async listBlockers(repo: RepoRef, number: number): Promise<number[]> {
    // The links come in one unpaginated list, whatever their kind.
    const links = await this.api.request<map.RawIssueLink[]>("GET", `${project(repo)}/issues/${number}/links`);
    return links.filter((l) => l.link_type === "is_blocked_by" && l.state === "opened").map((l) => l.iid);
  }

  async currentUser(): Promise<User> {
    return map.user(await this.api.request<map.RawUser>("GET", "/user"), this.isBot);
  }

  // -- merge requests ---------------------------------------------------------------------------

  async listPullRequests(repo: RepoRef, query: PullRequestQuery = {}): Promise<PullRequest[]> {
    const raw = await this.api.list<map.RawMergeRequest>(
      `${project(repo)}/merge_requests`,
      {
        state: STATES[query.state ?? "open"],
        source_branch: query.sourceBranch,
        target_branch: query.targetBranch,
        with_labels_details: true,
      },
      query.limit ?? DEFAULT_LIMIT,
    );
    // Lists carry no diff_refs, so their baseSha is empty; getPullRequest has it.
    return raw.map((mr) => map.mergeRequest(mr, this.isBot));
  }

  async getPullRequest(repo: RepoRef, number: number): Promise<PullRequest> {
    return map.mergeRequest(await this.rawMergeRequest(repo, number), this.isBot);
  }

  async getPullRequestDiff(repo: RepoRef, number: number): Promise<string> {
    const files = await this.api.list<map.RawDiffFile>(`${project(repo)}/merge_requests/${number}/diffs`);
    return map.unifiedDiff(files);
  }

  async createPullRequest(repo: RepoRef, pr: NewPullRequest): Promise<PullRequest> {
    const raw = await this.api.request<map.RawMergeRequest>("POST", `${project(repo)}/merge_requests`, {
      body: {
        // GitLab has no draft flag on create: a merge request is a draft by its title.
        title: pr.draft ? `Draft: ${pr.title}` : pr.title,
        source_branch: pr.sourceBranch,
        target_branch: pr.targetBranch,
        ...(pr.body !== undefined && { description: pr.body }),
      },
    });
    return map.mergeRequest(raw, this.isBot);
  }

  /** A merge request is a draft by its title. */
  async markPullRequestReady(repo: RepoRef, number: number): Promise<void> {
    const { title } = await this.rawMergeRequest(repo, number);
    await this.api.request("PUT", `${project(repo)}/merge_requests/${number}`, {
      body: { title: title.replace(/^(?:\s*(?:draft:|\[draft\]|\(draft\)))+\s*/i, "") },
    });
  }

  async mergePullRequest(repo: RepoRef, number: number, headSha: string): Promise<void> {
    // The project's own way of merging is GitLab's default.
    try {
      await this.api.request("PUT", `${project(repo)}/merge_requests/${number}/merge`, {
        body: { sha: headSha },
      });
    } catch (error) {
      throw (error instanceof GitLabError ? ForgeMergeError.of(error.status) : null) ?? error;
    }
  }

  /** Adds reviewers; GitLab's update replaces the list, so the current reviewers are kept. */
  async requestReview(repo: RepoRef, number: number, logins: string[]): Promise<void> {
    const [mr, ids] = await Promise.all([this.rawMergeRequest(repo, number), this.userIds(logins)]);
    const current = (mr.reviewers ?? []).map((r) => r.id);
    await this.api.request("PUT", `${project(repo)}/merge_requests/${number}`, {
      body: { reviewer_ids: [...new Set([...current, ...ids])] },
    });
  }

  /**
   * GitLab has no review object: a discussion for each comment, placed in the version whose head
   * is `commitSha`, then a note for the body, then an approval. It has no request for changes,
   * which is refused before anything is posted.
   */
  async submitReview(repo: RepoRef, number: number, review: NewReview): Promise<SubmittedReview> {
    if (review.event === "REQUEST_CHANGES") {
      throw new ForgeUnsupportedError("gitlab", "requesting changes in a review (comment or approve instead)");
    }
    const path = `${project(repo)}/merge_requests/${number}`;
    const [mr, versions] = await Promise.all([
      this.rawMergeRequest(repo, number),
      this.api.request<RawVersion[]>("GET", `${path}/versions`),
    ]);
    const version = versions.find((v) => v.head_commit_sha === review.commitSha);
    if (review.comments.length > 0 && !version) {
      throw new Error(`Merge request !${number} has no version at ${review.commitSha}`);
    }
    for (const comment of review.comments) {
      await this.api.request("POST", `${path}/discussions`, {
        body: {
          body: comment.body,
          position: {
            position_type: "text",
            base_sha: version?.base_commit_sha,
            start_sha: version?.start_commit_sha,
            head_sha: version?.head_commit_sha,
            old_path: comment.path,
            new_path: comment.path,
            new_line: comment.line,
          },
        },
      });
    }
    if (review.body.trim() !== "") {
      await this.api.request("POST", `${path}/notes`, { body: { body: review.body } });
    }
    if (review.event === "APPROVE") {
      await this.api.request("POST", `${path}/approve`, { body: { sha: review.commitSha } });
    }
    return { url: mr.web_url };
  }

  /** The approvals of each: a list of merge requests doesn't have them. */
  async listReviewDecisions(repo: RepoRef, numbers: number[]): Promise<Map<number, ReviewDecision>> {
    const decisions = new Map<number, ReviewDecision>();
    for (let start = 0; start < numbers.length; start += APPROVALS_AT_ONCE) {
      await Promise.all(
        numbers.slice(start, start + APPROVALS_AT_ONCE).map(async (number) => {
          const path = `${project(repo)}/merge_requests/${number}/approvals`;
          const decision = map.reviewDecision(await this.api.request<map.RawApprovals>("GET", path));
          if (decision !== null) {
            decisions.set(number, decision);
          }
        }),
      );
    }
    return decisions;
  }

  // -- review threads ---------------------------------------------------------------------------

  async listReviewThreads(repo: RepoRef, number: number): Promise<ReviewThread[]> {
    const path = `${project(repo)}/merge_requests/${number}`;
    const [mr, versions, discussions] = await Promise.all([
      this.rawMergeRequest(repo, number),
      // Newest first: a thread against an older version's head is no longer current.
      this.api.request<{ head_commit_sha: string }[]>("GET", `${path}/versions`),
      this.api.list<map.RawDiscussion>(`${path}/discussions`),
    ]);
    const latestHead = versions[0]?.head_commit_sha ?? mr.sha;
    return discussions.filter(map.isThread).map((d) => map.thread(d, mr.web_url, latestHead, this.isBot));
  }

  async replyToThread(repo: RepoRef, number: number, threadId: string, body: string): Promise<Comment> {
    const path = `${project(repo)}/merge_requests/${number}`;
    const mr = await this.rawMergeRequest(repo, number);
    const note = await this.api.request<map.RawNote>("POST", `${path}/discussions/${threadId}/notes`, {
      body: { body },
    });
    return map.note(note, mr.web_url, this.isBot);
  }

  async resolveThread(repo: RepoRef, number: number, threadId: string): Promise<void> {
    await this.api.request("PUT", `${project(repo)}/merge_requests/${number}/discussions/${threadId}`, {
      query: { resolved: true },
    });
  }

  async listPlainComments(repo: RepoRef, number: number): Promise<ReviewThread[]> {
    const [mr, discussions] = await Promise.all([
      this.rawMergeRequest(repo, number),
      this.api.list<map.RawDiscussion>(`${project(repo)}/merge_requests/${number}/discussions`),
    ]);
    return discussions.map((d) => map.plainNote(d, mr.web_url, this.isBot)).filter((c) => c !== null);
  }

  async addPullRequestComment(repo: RepoRef, number: number, body: string): Promise<Comment> {
    const mr = await this.rawMergeRequest(repo, number);
    const note = await this.api.request<map.RawNote>("POST", `${project(repo)}/merge_requests/${number}/notes`, {
      body: { body },
    });
    return map.note(note, mr.web_url, this.isBot);
  }

  /** Not read: GitLab's limits are per minute, and a refusal says when to ask again. */
  rateLimit(): RateLimit | null {
    return null;
  }

  // -- checks -----------------------------------------------------------------------------------

  /**
   * The jobs of the commit's latest pipeline, or else of the latest pipeline of the merge request
   * it heads; none when neither has one.
   */
  async listChecks(repo: RepoRef, sha: string): Promise<Check[]> {
    const pipeline = (await this.latestPipeline(repo, sha)) ?? (await this.latestMergeRequestPipeline(repo, sha));
    if (!pipeline) {
      return [];
    }
    const jobs = await this.api.list<map.RawJob>(`${project(repo)}/pipelines/${pipeline.id}/jobs`);
    return jobs.map(map.job);
  }

  async getCheckLog(repo: RepoRef, checkId: string): Promise<string> {
    const [kind, id] = checkId.split(":");
    if (kind !== "job" || !id) {
      throw new ForgeUnsupportedError("gitlab", `logs of check ${checkId}`);
    }
    return this.api.request<string>("GET", `${project(repo)}/jobs/${id}/trace`, { text: true });
  }

  // -- helpers ----------------------------------------------------------------------------------

  private rawIssue(repo: RepoRef, number: number): Promise<map.RawIssue> {
    return this.api.request("GET", `${project(repo)}/issues/${number}`);
  }

  private updateIssue(repo: RepoRef, number: number, body: object): Promise<map.RawIssue> {
    return this.api.request("PUT", `${project(repo)}/issues/${number}`, { body });
  }

  private rawMergeRequest(repo: RepoRef, number: number): Promise<map.RawMergeRequest> {
    return this.api.request("GET", `${project(repo)}/merge_requests/${number}`);
  }

  private async latestPipeline(repo: RepoRef, sha: string): Promise<{ id: number } | undefined> {
    const [pipeline] = await this.api.request<{ id: number }[]>("GET", `${project(repo)}/pipelines`, {
      query: { sha, order_by: "id", sort: "desc", per_page: 1 },
    });
    return pipeline;
  }

  /**
   * Merged-results and merge-train pipelines run on a merge ref's SHA, not the head's: find them
   * through the merge request whose current head is the commit. That endpoint takes no sort and
   * lists newest first.
   */
  private async latestMergeRequestPipeline(repo: RepoRef, sha: string): Promise<{ id: number } | undefined> {
    const mrs = await this.api.request<map.RawMergeRequest[]>(
      "GET",
      `${project(repo)}/repository/commits/${sha}/merge_requests`,
    );
    const mr = mrs.find((m) => m.state === "opened" && m.sha === sha);
    if (!mr) {
      return undefined;
    }
    const [pipeline] = await this.api.request<{ id: number }[]>(
      "GET",
      `${project(repo)}/merge_requests/${mr.iid}/pipelines`,
      { query: { per_page: 1 } },
    );
    return pipeline;
  }

  /** GitLab assigns by user id; the Forge speaks in logins. */
  private userIds(logins: string[]): Promise<number[]> {
    return Promise.all(
      logins.map(async (login) => {
        const [found] = await this.api.request<map.RawUser[]>("GET", "/users", { query: { username: login } });
        if (!found) {
          throw new Error(`No GitLab user ${login}`);
        }
        return found.id;
      }),
    );
  }
}

interface RawVersion {
  head_commit_sha: string;
  base_commit_sha: string;
  start_commit_sha: string;
}

/** A project by its full path, URL-encoded as GitLab wants (`my-group%2Fmy-app`). */
function project(repo: RepoRef): string {
  return `/projects/${encodeURIComponent(`${repo.owner}/${repo.name}`)}`;
}
