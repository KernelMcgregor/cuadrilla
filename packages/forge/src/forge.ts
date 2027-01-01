import type { RateLimit } from "./rateLimit.js";
import type {
  Check,
  Comment,
  ForgeKind,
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
} from "./types.js";

/**
 * One Git host: its issues, pull or merge requests, review threads and checks (ADR 0003).
 * Each host has one adapter. Where hosts differ, the adapter hides it; a feature its host lacks
 * throws `ForgeUnsupportedError` rather than being assumed.
 */
export interface Forge {
  readonly kind: ForgeKind;

  listIssues(repo: RepoRef, query?: IssueQuery): Promise<Issue[]>;
  getIssue(repo: RepoRef, number: number): Promise<Issue>;
  createIssue(repo: RepoRef, issue: NewIssue): Promise<Issue>;
  listIssueComments(repo: RepoRef, number: number): Promise<Comment[]>;
  addIssueComment(repo: RepoRef, number: number, body: string): Promise<Comment>;
  /** Replaces the issue's labels and returns them. */
  setIssueLabels(repo: RepoRef, number: number, labels: string[]): Promise<Label[]>;
  /** Replaces the issue's assignees, by login, and returns them. */
  setIssueAssignees(repo: RepoRef, number: number, logins: string[]): Promise<User[]>;
  /** The numbers of the open issues that block this one. */
  listBlockers(repo: RepoRef, number: number): Promise<number[]>;

  /** The user the Forge is signed in as. */
  currentUser(): Promise<User>;

  listPullRequests(repo: RepoRef, query?: PullRequestQuery): Promise<PullRequest[]>;
  getPullRequest(repo: RepoRef, number: number): Promise<PullRequest>;
  /** The pull request's changes as a unified diff. */
  getPullRequestDiff(repo: RepoRef, number: number): Promise<string>;
  createPullRequest(repo: RepoRef, pr: NewPullRequest): Promise<PullRequest>;
  /** Takes the pull request out of draft. */
  markPullRequestReady(repo: RepoRef, number: number): Promise<void>;
  /** Merges the pull request into its target branch as the signed-in user, in the way the
   *  repository allows (a merge commit first). `headSha`: the head the user saw; the host refuses
   *  any other. Throws `ForgeMergeError` when it refuses. */
  mergePullRequest(repo: RepoRef, number: number, headSha: string): Promise<void>;
  requestReview(repo: RepoRef, number: number, logins: string[]): Promise<void>;
  /** Posts a review with its line comments, as the signed-in user. */
  submitReview(repo: RepoRef, number: number, review: NewReview): Promise<SubmittedReview>;

  /** Where the reviews of these open pull requests stand; one nobody reviewed and that needs no
   *  review is left out. GitHub looks among the newest 100. */
  listReviewDecisions(repo: RepoRef, numbers: number[]): Promise<Map<number, ReviewDecision>>;
  listReviewThreads(repo: RepoRef, number: number): Promise<ReviewThread[]>;
  replyToThread(repo: RepoRef, number: number, threadId: string, body: string): Promise<Comment>;
  resolveThread(repo: RepoRef, number: number, threadId: string): Promise<void>;
  /** The comments outside the review threads, reviews' own texts among them, oldest first. */
  listPlainComments(repo: RepoRef, number: number): Promise<ReviewThread[]>;
  addPullRequestComment(repo: RepoRef, number: number, body: string): Promise<Comment>;

  listChecks(repo: RepoRef, sha: string): Promise<Check[]>;
  getCheckLog(repo: RepoRef, checkId: string): Promise<string>;

  /** The host's rate limit closest to its end, as of the last answers; null when unknown. */
  rateLimit(): RateLimit | null;
}

const REFUSED = {
  forbidden: "Your sign-in may not merge pull requests here.",
  moved: "The branch has commits you haven't seen. Look at them, then merge.",
  refused:
    "The host refused the merge: there may be a conflict, a protected branch, or a check or review still needed.",
} as const;

/** The host did not merge the pull request: its head `moved` on, its rules `refused` it, or
 *  the user is `forbidden` to. */
export class ForgeMergeError extends Error {
  override readonly name = "ForgeMergeError";

  constructor(readonly reason: keyof typeof REFUSED) {
    super(REFUSED[reason]);
  }

  /** The error a host's status means, or null when it is about something else. */
  static of(status: unknown): ForgeMergeError | null {
    if (status === 409) return new ForgeMergeError("moved");
    if (status === 403) return new ForgeMergeError("forbidden");
    return status === 405 || status === 406 || status === 422
      ? new ForgeMergeError("refused")
      : null;
  }
}

/** Thrown by an adapter for a feature its host does not have. */
export class ForgeUnsupportedError extends Error {
  override readonly name = "ForgeUnsupportedError";

  constructor(
    readonly forge: ForgeKind,
    readonly feature: string,
  ) {
    super(`${forge} does not support ${feature}`);
  }
}
