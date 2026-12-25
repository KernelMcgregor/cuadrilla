// Host-neutral shapes of issues, pull or merge requests, review threads and checks (ADR 0003).
// Screens and agent messages use these, never a host's own API shapes.

export type ForgeKind = "github" | "gitlab";

/** A repository on a host. On GitLab, `owner` is the full namespace path (`my-group/sub`). */
export interface RepoRef {
  owner: string;
  name: string;
}

export interface User {
  login: string;
  /** Bots, CodeRabbit included, are recognised by account, never by the text they write. */
  isBot: boolean;
  url?: string;
}

export interface Label {
  name: string;
  color?: string;
}

/** Who a comment's author is to the repository: someone the repository or its owner let in, or
 *  anyone else. */
export type Association = "collaborator" | "outside";

export interface Comment {
  id: string;
  author: User;
  /** Absent when the host doesn't say. */
  association?: Association;
  body: string;
  createdAt: string;
  url?: string;
}

export type IssueState = "open" | "closed";

export interface Issue {
  number: number;
  title: string;
  body: string;
  state: IssueState;
  author: User;
  labels: Label[];
  assignees: User[];
  /** The milestone's title, or null for none. */
  milestone: string | null;
  createdAt: string;
  updatedAt: string;
  url: string;
}

export interface IssueQuery {
  state?: IssueState | "all";
  labels?: string[];
  assignee?: string;
  limit?: number;
}

export interface NewIssue {
  title: string;
  body?: string;
  labels?: string[];
  assignees?: string[];
}

/** A GitHub pull request or a GitLab merge request. */
export type PullRequestState = "open" | "closed" | "merged";

/** Where the reviews of a pull request stand, taken together. */
export type ReviewDecision = "approved" | "changes_requested" | "review_required";

export interface PullRequest {
  number: number;
  title: string;
  body: string;
  state: PullRequestState;
  draft: boolean;
  author: User;
  sourceBranch: string;
  targetBranch: string;
  /** The source branch is in another repo (a fork, or one since deleted), not this one. */
  fromFork: boolean;
  headSha: string;
  baseSha: string;
  /** Only when the host's list says it by itself; `listReviewDecisions` has the rest. */
  review?: ReviewDecision;
  labels: Label[];
  assignees: User[];
  reviewers: User[];
  createdAt: string;
  updatedAt: string;
  url: string;
}

export interface PullRequestQuery {
  state?: PullRequestState | "all";
  sourceBranch?: string;
  targetBranch?: string;
  limit?: number;
}

export interface NewPullRequest {
  title: string;
  body?: string;
  sourceBranch: string;
  targetBranch: string;
  draft?: boolean;
}

/** What a review asks of the pull request. GitLab has no request for changes. */
export type ReviewEvent = "COMMENT" | "APPROVE" | "REQUEST_CHANGES";

/** A comment of a new review, on a line of the new file. */
export interface NewReviewComment {
  path: string;
  line: number;
  body: string;
}

export interface NewReview {
  event: ReviewEvent;
  body: string;
  comments: NewReviewComment[];
  /** The head the review was written against; the comments' lines are in that commit. */
  commitSha: string;
}

export interface SubmittedReview {
  url: string;
}

/** Where a review thread sits in the diff, with the commits it was written against. */
export interface ThreadPosition {
  path: string;
  oldPath?: string;
  /** The first line of a comment on several, on the same side as its last (below). */
  startLine?: number;
  /** Line in the new file; absent for a comment on a removed line. */
  newLine?: number;
  /** Line in the old file; absent for a comment on an added line. */
  oldLine?: number;
  baseSha: string;
  headSha: string;
  /** GitLab's start SHA; GitHub has none. */
  startSha?: string;
}

export interface ReviewThread {
  id: string;
  resolved: boolean;
  /** False when the thread no longer applies to the latest diff. */
  current: boolean;
  /** Absent for a general comment on the pull request. */
  position?: ThreadPosition;
  /** A comment on the pull request outside any thread: there is nothing to resolve, and an
   *  answer to it is a new comment. */
  plain?: true;
  comments: Comment[];
}

export type CheckStatus = "queued" | "in_progress" | "completed";

export type CheckConclusion =
  | "success"
  | "failure"
  | "neutral"
  | "cancelled"
  | "skipped"
  | "timed_out"
  | "action_required";

/** One check on a commit: a GitHub check run or commit status, or a GitLab pipeline job. */
export interface Check {
  id: string;
  name: string;
  status: CheckStatus;
  conclusion?: CheckConclusion;
  url?: string;
  startedAt?: string;
  completedAt?: string;
  /** What the check says of itself in a line: host text. */
  summary?: string;
}
