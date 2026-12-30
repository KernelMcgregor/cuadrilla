// The Forge on GitHub (ADR 0003): REST through Octokit, and GraphQL for review threads, whose
// resolved state REST does not have.

import type { Octokit } from "@octokit/rest";

import { tokenFromCli } from "../auth.js";
import { type Forge, ForgeMergeError, ForgeUnsupportedError } from "../forge.js";
import { ForgeRateLimitError, type RateLimit, readRateLimit, retryTime } from "../rateLimit.js";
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
import { createOctokit, type GitHubOptions } from "./client.js";
import * as map from "./map.js";
import type { KeptResponse, ResponseCache } from "./responses.js";

export interface GitHubForgeOptions extends GitHubOptions {
  /** Keeps answers with their ETags, so that reading what hasn't changed costs nothing. */
  responses?: ResponseCache;
}

const DEFAULT_LIMIT = 100;
const PAGE = 100;

export class GitHubForge implements Forge {
  readonly kind = "github" as const;
  private readonly octokit: Octokit;
  /** REST and GraphQL are counted apart. */
  private readonly rates = new Map<string, RateLimit>();

  constructor(options: GitHubForgeOptions) {
    this.octokit = createOctokit(options);
    this.watchRequests(options.responses);
  }

  /** Every request, GraphQL's included: a GET asks only for what changed since its last answer,
   *  the rate limit is noted, and a refusal for it becomes a `ForgeRateLimitError`. */
  private watchRequests(responses?: ResponseCache): void {
    const note = (headers: KeptResponse["headers"]) => {
      const read = readRateLimit(headers);
      if (read) {
        this.rates.set(read.resource, read.rate);
      }
    };
    this.octokit.hook.wrap("request", async (request, options) => {
      const { method, url, headers } = this.octokit.request.endpoint(options);
      const key = responses && method === "GET" ? `${String(headers.accept)} ${url}` : null;
      // Taken now: another request may push it out before this one is answered.
      const kept = key === null ? null : responses!.read(key);
      if (kept !== null) {
        options.headers = { ...options.headers, "if-none-match": String(kept.headers.etag) };
      }
      try {
        const response = await request(options);
        note(response.headers);
        if (key !== null) {
          responses!.keep(key, response);
        }
        return response;
      } catch (error) {
        const { status = 0, response, message = "" } = error as {
          status?: number;
          response?: { headers: KeptResponse["headers"] };
          message?: string;
        };
        const answered = response?.headers ?? {};
        note(answered);
        if (status === 304 && kept !== null) {
          return kept as Awaited<ReturnType<typeof request>>;
        }
        const retryAt = retryTime(status, answered, message, Date.now());
        throw retryAt === null ? error : new ForgeRateLimitError("github", retryAt);
      }
    });
  }

  /** A GraphQL call. Over its limit GitHub answers 200 with an error of this type. */
  private async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    try {
      return await this.octokit.graphql<T>(query, variables);
    } catch (error) {
      const { errors } = error as { errors?: { type?: string }[] };
      if (Array.isArray(errors) && errors.some((e) => e.type === "RATE_LIMITED")) {
        const resetAt = this.rates.get("graphql")?.resetAt ?? Date.now() + 60_000;
        throw new ForgeRateLimitError("github", resetAt);
      }
      throw error;
    }
  }

  rateLimit(): RateLimit | null {
    const left = (rate: RateLimit) => rate.remaining / Math.max(rate.limit, 1);
    return [...this.rates.values()].sort((a, b) => left(a) - left(b))[0] ?? null;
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

  /** Only GraphQL can. */
  async markPullRequestReady(repo: RepoRef, number: number): Promise<void> {
    const { data } = await this.octokit.rest.pulls.get({ ...this.repo(repo), pull_number: number });
    await this.graphql(READY_MUTATION, { id: data.node_id });
  }

  async mergePullRequest(repo: RepoRef, number: number, headSha: string): Promise<void> {
    const { data } = await this.octokit.rest.repos.get(this.repo(repo));
    // Said only to those who may push: without it, the host decides.
    const ways = [
      ["merge", data.allow_merge_commit],
      ["squash", data.allow_squash_merge],
      ["rebase", data.allow_rebase_merge],
    ] as const;
    const way = ways.find(([, allowed]) => allowed !== false)?.[0] ?? "merge";
    try {
      await this.octokit.rest.pulls.merge({
        ...this.repo(repo),
        pull_number: number,
        sha: headSha,
        merge_method: way,
      });
    } catch (error) {
      throw ForgeMergeError.of((error as { status?: number }).status) ?? error;
    }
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

  /** One request, however many pull requests there are. */
  async listReviewDecisions(repo: RepoRef, numbers: number[]): Promise<Map<number, ReviewDecision>> {
    const decisions = new Map<number, ReviewDecision>();
    if (numbers.length === 0) {
      return decisions;
    }
    const { repository } = await this.graphql<DecisionsResponse>(DECISIONS_QUERY, {
      owner: repo.owner,
      name: repo.name,
    });
    for (const raw of repository.pullRequests.nodes) {
      const decision = map.reviewDecision(raw);
      if (decision !== null && numbers.includes(raw.number)) {
        decisions.set(raw.number, decision);
      }
    }
    return decisions;
  }

  // -- review threads ---------------------------------------------------------------------------

  async listReviewThreads(repo: RepoRef, number: number): Promise<ReviewThread[]> {
    const threads: ReviewThread[] = [];
    let cursor: string | undefined;
    do {
      const { repository } = await this.graphql<ThreadsResponse>(THREADS_QUERY, {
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
    const { addPullRequestReviewThreadReply } = await this.graphql<ReplyResponse>(REPLY_MUTATION, {
      threadId,
      body,
    });
    return map.threadComment(addPullRequestReviewThreadReply.comment);
  }

  async resolveThread(_repo: RepoRef, _number: number, threadId: string): Promise<void> {
    await this.graphql(RESOLVE_MUTATION, { threadId });
  }

  /** The conversation's comments and the reviews' own texts, where CodeRabbit writes its
   *  walkthrough and its summary. */
  async listPlainComments(repo: RepoRef, number: number): Promise<ReviewThread[]> {
    const [comments, reviews] = await Promise.all([
      this.octokit.paginate(this.octokit.rest.issues.listComments, {
        ...this.repo(repo),
        issue_number: number,
        per_page: PAGE,
      }),
      this.octokit.paginate(this.octokit.rest.pulls.listReviews, {
        ...this.repo(repo),
        pull_number: number,
        per_page: PAGE,
      }),
    ]);
    const texts = reviews.map(map.reviewText).filter((text) => text !== null);
    const at = (thread: ReviewThread) => thread.comments[0]?.createdAt ?? "";
    return [...comments.map(map.plainComment), ...texts].sort((a, b) => at(a).localeCompare(at(b)));
  }

  /** GitHub keeps a pull request's conversation as an issue's. */
  async addPullRequestComment(repo: RepoRef, number: number, body: string): Promise<Comment> {
    return this.addIssueComment(repo, number, body);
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

interface DecisionsResponse {
  repository: { pullRequests: { nodes: map.RawDecision[] } };
}

interface ReplyResponse {
  addPullRequestReviewThreadReply: { comment: map.RawThreadComment };
}

const COMMENT_FIELDS = `id body createdAt url authorAssociation author { __typename login url } originalCommit { oid }`;

// A thread holds up to 100 comments here; longer threads are cut at 100.
const THREADS_QUERY = `query ReviewThreads($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      baseRefOid
      headRefOid
      reviewThreads(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id isResolved isOutdated path line originalLine startLine originalStartLine diffSide
          comments(first: 100) { nodes { ${COMMENT_FIELDS} } }
        }
      }
    }
  }
}`;

const DECISIONS_QUERY = `query ReviewDecisions($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 100, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes {
        number
        reviewDecision
        latestOpinionatedReviews(first: 20, writersOnly: true) { nodes { state } }
      }
    }
  }
}`;

const REPLY_MUTATION = `mutation ReplyToThread($threadId: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $threadId, body: $body }) {
    comment { ${COMMENT_FIELDS} }
  }
}`;

const READY_MUTATION = `mutation MarkReady($id: ID!) {
  markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { id isDraft } }
}`;

const RESOLVE_MUTATION = `mutation ResolveThread($threadId: ID!) {
  resolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } }
}`;
