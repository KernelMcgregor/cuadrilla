// The Forge on GitHub (ADR 0003): REST through Octokit, and GraphQL for review threads, whose
// resolved state REST does not have.

import { Octokit } from "@octokit/rest";

import { tokenFromCli } from "../auth.js";
import { type Forge, ForgeUnsupportedError } from "../forge.js";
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
  ReviewThread,
  SubmittedReview,
  User,
} from "../types.js";
import * as map from "./map.js";

export interface GitHubForgeOptions {
  token: string;
  /** The API's base URL; GitHub Enterprise Server's is `https://<host>/api/v3`. */
  baseUrl?: string;
  /** Replaces the global `fetch`; tests pass one that answers from recorded responses. */
  fetch?: typeof fetch;
}

const DEFAULT_LIMIT = 100;
const PAGE = 100;

export class GitHubForge implements Forge {
  readonly kind = "github" as const;
  private readonly octokit: Octokit;

  constructor(options: GitHubForgeOptions) {
    this.octokit = new Octokit({
      auth: options.token,
      ...(options.baseUrl && { baseUrl: options.baseUrl }),
      ...(options.fetch && { request: { fetch: options.fetch } }),
      // Octokit logs failed requests to the console by default; the app reports errors itself.
      log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    });
  }

  /** Signs in with the user's `gh` login for the host. */
  static async fromCli(options: { hostname?: string; baseUrl?: string } = {}): Promise<GitHubForge> {
    const token = await tokenFromCli("github", options.hostname ? { hostname: options.hostname } : {});
    return new GitHubForge({ token, ...(options.baseUrl && { baseUrl: options.baseUrl }) });
  }

  // -- issues -----------------------------------------------------------------------------------

  async listIssues(repo: RepoRef, query: IssueQuery = {}): Promise<Issue[]> {
    const limit = query.limit ?? DEFAULT_LIMIT;
    const found: Issue[] = [];
    const pages = this.octokit.paginate.iterator(this.octokit.rest.issues.listForRepo, {
      ...this.repo(repo),
      state: query.state ?? "open",
      ...(query.labels?.length && { labels: query.labels.join(",") }),
      ...(query.assignee && { assignee: query.assignee }),
      per_page: PAGE,
    });
    for await (const page of pages) {
      // GitHub lists pull requests as issues too.
      for (const raw of page.data) {
        if (!raw.pull_request) {
          found.push(map.issue(raw));
        }
      }
      if (found.length >= limit) {
        break;
      }
    }
    return found.slice(0, limit);
  }

  async getIssue(repo: RepoRef, number: number): Promise<Issue> {
    const { data } = await this.octokit.rest.issues.get({ ...this.repo(repo), issue_number: number });
    return map.issue(data);
  }

  async createIssue(repo: RepoRef, issue: NewIssue): Promise<Issue> {
    const { data } = await this.octokit.rest.issues.create({ ...this.repo(repo), ...issue });
    return map.issue(data);
  }

  async listIssueComments(repo: RepoRef, number: number): Promise<Comment[]> {
    const data = await this.octokit.paginate(this.octokit.rest.issues.listComments, {
      ...this.repo(repo),
      issue_number: number,
      per_page: PAGE,
    });
    return data.map(map.comment);
  }

  async addIssueComment(repo: RepoRef, number: number, body: string): Promise<Comment> {
    const { data } = await this.octokit.rest.issues.createComment({ ...this.repo(repo), issue_number: number, body });
    return map.comment(data);
  }

  async setIssueLabels(repo: RepoRef, number: number, labels: string[]): Promise<Label[]> {
    const { data } = await this.octokit.rest.issues.setLabels({ ...this.repo(repo), issue_number: number, labels });
    return data.map(map.label);
  }

  async setIssueAssignees(repo: RepoRef, number: number, logins: string[]): Promise<User[]> {
    const { data } = await this.octokit.rest.issues.update({
      ...this.repo(repo),
      issue_number: number,
      assignees: logins,
    });
    return map.issue(data).assignees;
  }

  async listBlockers(repo: RepoRef, number: number): Promise<number[]> {
    const data = await this.octokit.paginate("GET /repos/{owner}/{repo}/issues/{issue_number}/dependencies/blocked_by", {
      ...this.repo(repo),
      issue_number: number,
      per_page: PAGE,
    });
    return (data as { number: number; state: string }[]).filter((i) => i.state === "open").map((i) => i.number);
  }

  async currentUser(): Promise<User> {
    const { data } = await this.octokit.rest.users.getAuthenticated();
    return map.user(data);
  }

  // -- pull requests ----------------------------------------------------------------------------

  async listPullRequests(repo: RepoRef, query: PullRequestQuery = {}): Promise<PullRequest[]> {
    const limit = query.limit ?? DEFAULT_LIMIT;
    const wanted = query.state ?? "open";
    const found: PullRequest[] = [];
    const pages = this.octokit.paginate.iterator(this.octokit.rest.pulls.list, {
      ...this.repo(repo),
      // GitHub has no merged state: merged pull requests are closed ones with a merge time.
      state: wanted === "merged" ? "closed" : wanted,
      ...(query.sourceBranch && { head: `${repo.owner}:${query.sourceBranch}` }),
      ...(query.targetBranch && { base: query.targetBranch }),
      per_page: PAGE,
    });
    for await (const page of pages) {
      for (const raw of page.data) {
        const pr = map.pullRequest(raw);
        if (wanted === "all" || wanted === "open" || pr.state === wanted) {
          found.push(pr);
        }
      }
      if (found.length >= limit) {
        break;
      }
    }
    return found.slice(0, limit);
  }

  async getPullRequest(repo: RepoRef, number: number): Promise<PullRequest> {
    const { data } = await this.octokit.rest.pulls.get({ ...this.repo(repo), pull_number: number });
    return map.pullRequest(data);
  }

  async getPullRequestDiff(repo: RepoRef, number: number): Promise<string> {
    const { data } = await this.octokit.rest.pulls.get({
      ...this.repo(repo),
      pull_number: number,
      mediaType: { format: "diff" },
    });
    return data as unknown as string;
  }

  async createPullRequest(repo: RepoRef, pr: NewPullRequest): Promise<PullRequest> {
    const { data } = await this.octokit.rest.pulls.create({
      ...this.repo(repo),
      title: pr.title,
      head: pr.sourceBranch,
      base: pr.targetBranch,
      ...(pr.body !== undefined && { body: pr.body }),
      ...(pr.draft !== undefined && { draft: pr.draft }),
    });
    return map.pullRequest(data);
  }

  async requestReview(repo: RepoRef, number: number, logins: string[]): Promise<void> {
    await this.octokit.rest.pulls.requestReviewers({ ...this.repo(repo), pull_number: number, reviewers: logins });
  }

  /** One review, its comments on the new side of the diff at `commitSha`. */
  async submitReview(repo: RepoRef, number: number, review: NewReview): Promise<SubmittedReview> {
    const { data } = await this.octokit.rest.pulls.createReview({
      ...this.repo(repo),
      pull_number: number,
      commit_id: review.commitSha,
      event: review.event,
      body: review.body,
      comments: review.comments.map((c) => ({ path: c.path, line: c.line, side: "RIGHT", body: c.body })),
    });
    return { url: data.html_url };
  }

  // -- review threads ---------------------------------------------------------------------------

  async listReviewThreads(repo: RepoRef, number: number): Promise<ReviewThread[]> {
    const threads: ReviewThread[] = [];
    let cursor: string | undefined;
    do {
      const { repository } = await this.octokit.graphql<ThreadsResponse>(THREADS_QUERY, {
        owner: repo.owner,
        name: repo.name,
        number,
        ...(cursor && { cursor }),
      });
      const pr = repository.pullRequest;
      for (const raw of pr.reviewThreads.nodes) {
        threads.push(map.reviewThread(raw, pr.baseRefOid, pr.headRefOid));
      }
      cursor = pr.reviewThreads.pageInfo.hasNextPage ? pr.reviewThreads.pageInfo.endCursor : undefined;
    } while (cursor);
    return threads;
  }

  async replyToThread(_repo: RepoRef, _number: number, threadId: string, body: string): Promise<Comment> {
    const { addPullRequestReviewThreadReply } = await this.octokit.graphql<ReplyResponse>(REPLY_MUTATION, {
      threadId,
      body,
    });
    return map.threadComment(addPullRequestReviewThreadReply.comment);
  }

  async resolveThread(_repo: RepoRef, _number: number, threadId: string): Promise<void> {
    await this.octokit.graphql(RESOLVE_MUTATION, { threadId });
  }

  // -- checks -----------------------------------------------------------------------------------

  /** Check runs (GitHub Actions and apps) and commit statuses (older integrations) together. */
  async listChecks(repo: RepoRef, sha: string): Promise<Check[]> {
    const [runs, combined] = await Promise.all([
      this.octokit.paginate(this.octokit.rest.checks.listForRef, { ...this.repo(repo), ref: sha, per_page: PAGE }),
      this.octokit.rest.repos.getCombinedStatusForRef({ ...this.repo(repo), ref: sha, per_page: PAGE }),
    ]);
    return [...runs.map(map.checkRun), ...combined.data.statuses.map(map.commitStatus)];
  }

  async getCheckLog(repo: RepoRef, checkId: string): Promise<string> {
    const [kind, id] = checkId.split(":");
    if (kind !== "run" || !id) {
      throw new ForgeUnsupportedError("github", "logs of commit statuses (open the check's link instead)");
    }
    try {
      // A check run made by GitHub Actions has the id of its job.
      const { data } = await this.octokit.rest.actions.downloadJobLogsForWorkflowRun({
        ...this.repo(repo),
        job_id: Number(id),
      });
      return data as unknown as string;
    } catch (error) {
      if ((error as { status?: number }).status === 404) {
        throw new ForgeUnsupportedError("github", "logs of check runs outside GitHub Actions, or expired logs");
      }
      throw error;
    }
  }

  private repo(repo: RepoRef): { owner: string; repo: string } {
    return { owner: repo.owner, repo: repo.name };
  }
}

interface ThreadsResponse {
  repository: {
    pullRequest: {
      baseRefOid: string;
      headRefOid: string;
      reviewThreads: {
        pageInfo: { hasNextPage: boolean; endCursor: string };
        nodes: map.RawThread[];
      };
    };
  };
}

interface ReplyResponse {
  addPullRequestReviewThreadReply: { comment: map.RawThreadComment };
}

const COMMENT_FIELDS = `id body createdAt url author { __typename login url } originalCommit { oid }`;

// A thread holds up to 100 comments here; longer threads are cut at 100.
const THREADS_QUERY = `query ReviewThreads($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      baseRefOid
      headRefOid
      reviewThreads(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id isResolved isOutdated path line originalLine diffSide
          comments(first: 100) { nodes { ${COMMENT_FIELDS} } }
        }
      }
    }
  }
}`;

const REPLY_MUTATION = `mutation ReplyToThread($threadId: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $threadId, body: $body }) {
    comment { ${COMMENT_FIELDS} }
  }
}`;

const RESOLVE_MUTATION = `mutation ResolveThread($threadId: ID!) {
  resolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } }
}`;
