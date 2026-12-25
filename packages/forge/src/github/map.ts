// GitHub's API shapes to the Forge's host-neutral ones.

import type { RestEndpointMethodTypes } from "@octokit/rest";

import type {
  Association,
  Check,
  CheckConclusion,
  CheckStatus,
  Comment,
  Issue,
  Label,
  PullRequest,
  ReviewDecision,
  ReviewThread,
  User,
} from "../types.js";

type Rest = RestEndpointMethodTypes;
type RawIssue = Rest["issues"]["get"]["response"]["data"];
type RawComment = Rest["issues"]["getComment"]["response"]["data"];
type RawReview = Rest["pulls"]["listReviews"]["response"]["data"][number];
type RawPull = Rest["pulls"]["get"]["response"]["data"];
type RawPullListItem = Rest["pulls"]["list"]["response"]["data"][number];
type RawCheckRun = Rest["checks"]["get"]["response"]["data"];
type RawStatus = Rest["repos"]["getCombinedStatusForRef"]["response"]["data"]["statuses"][number];
type RawUser = { login: string; type?: string; html_url?: string } | null | undefined;
type RawLabel = string | { name?: string; color?: string | null };

const GHOST: User = { login: "ghost", isBot: false };

export function user(raw: RawUser): User {
  if (!raw) {
    return GHOST;
  }
  return { login: raw.login, isBot: raw.type === "Bot", ...(raw.html_url && { url: raw.html_url }) };
}

function users(raw: RawUser[] | null | undefined): User[] {
  return (raw ?? []).map(user);
}

export function label(raw: RawLabel): Label {
  if (typeof raw === "string") {
    return { name: raw };
  }
  return { name: raw.name ?? "", ...(raw.color && { color: raw.color }) };
}

export function issue(raw: RawIssue): Issue {
  return {
    number: raw.number,
    title: raw.title,
    body: raw.body ?? "",
    state: raw.state === "closed" ? "closed" : "open",
    author: user(raw.user),
    labels: raw.labels.map(label),
    assignees: users(raw.assignees),
    milestone: raw.milestone?.title ?? null,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
    url: raw.html_url,
  };
}

/** Owners, members of the owning organization and invited collaborators are inside. A past
 *  contributor is not: having had a change merged gives no access. */
const INSIDE = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

function association(raw: string | undefined): { association?: Association } {
  return raw ? { association: INSIDE.has(raw) ? "collaborator" : "outside" } : {};
}

export function comment(raw: RawComment): Comment {
  return {
    id: String(raw.id),
    author: user(raw.user),
    ...association(raw.author_association),
    body: raw.body ?? "",
    createdAt: raw.created_at,
    url: raw.html_url,
  };
}

const plain = (id: string, of: Comment): ReviewThread => ({
  id,
  resolved: false,
  current: true,
  plain: true,
  comments: [of],
});

export function plainComment(raw: RawComment): ReviewThread {
  return plain(`comment:${raw.id}`, comment(raw));
}

/** A review's own text (its line comments are threads); null for one without text, or one its
 *  author hasn't submitted. */
export function reviewText(raw: RawReview): ReviewThread | null {
  if (!raw.body || raw.state === "PENDING") {
    return null;
  }
  return plain(`review:${raw.id}`, {
    id: String(raw.id),
    author: user(raw.user),
    ...association(raw.author_association),
    body: raw.body,
    createdAt: raw.submitted_at ?? "",
    url: raw.html_url,
  });
}

export function pullRequest(raw: RawPull | RawPullListItem): PullRequest {
  return {
    number: raw.number,
    title: raw.title,
    body: raw.body ?? "",
    state: raw.merged_at ? "merged" : raw.state === "closed" ? "closed" : "open",
    draft: raw.draft ?? false,
    author: user(raw.user),
    sourceBranch: raw.head.ref,
    targetBranch: raw.base.ref,
    // A deleted fork leaves the head with no repo.
    fromFork: raw.head.repo?.id !== raw.base.repo.id,
    headSha: raw.head.sha,
    baseSha: raw.base.sha,
    labels: raw.labels.map(label),
    assignees: users(raw.assignees),
    reviewers: users(raw.requested_reviewers),
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
    url: raw.html_url,
  };
}

/** The part of a GraphQL `PullRequest` that says where its reviews stand. */
export interface RawDecision {
  number: number;
  /** Null when the branch's rules ask for no review, even when somebody gave one. */
  reviewDecision: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  latestOpinionatedReviews: { nodes: { state: string }[] } | null;
}

const DECISIONS = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
  REVIEW_REQUIRED: "review_required",
} as const;

export function reviewDecision(raw: RawDecision): ReviewDecision | null {
  if (raw.reviewDecision !== null) {
    return DECISIONS[raw.reviewDecision];
  }
  const states = (raw.latestOpinionatedReviews?.nodes ?? []).map((review) => review.state);
  if (states.includes("CHANGES_REQUESTED")) {
    return "changes_requested";
  }
  return states.includes("APPROVED") ? "approved" : null;
}

/** The part of a GraphQL `PullRequestReviewThread` the adapter asks for. */
export interface RawThread {
  id: string;
  isResolved: boolean;
  isOutdated: boolean;
  path: string;
  line: number | null;
  originalLine: number | null;
  startLine?: number | null;
  originalStartLine?: number | null;
  diffSide: "LEFT" | "RIGHT";
  comments: { nodes: RawThreadComment[] };
}

export interface RawThreadComment {
  id: string;
  body: string;
  createdAt: string;
  url: string;
  author: { __typename: string; login: string; url: string } | null;
  authorAssociation?: string;
  originalCommit: { oid: string } | null;
}

/** GraphQL names a bot `coderabbitai`; REST names it `coderabbitai[bot]`. Screens see the REST name. */
function graphqlUser(raw: RawThreadComment["author"]): User {
  if (!raw) {
    return GHOST;
  }
  const isBot = raw.__typename === "Bot";
  return { login: isBot ? `${raw.login}[bot]` : raw.login, isBot, url: raw.url };
}

export function threadComment(raw: RawThreadComment): Comment {
  return {
    id: raw.id,
    author: graphqlUser(raw.author),
    ...association(raw.authorAssociation),
    body: raw.body,
    createdAt: raw.createdAt,
    url: raw.url,
  };
}

export function reviewThread(raw: RawThread, baseSha: string, headSha: string): ReviewThread {
  const line = raw.line ?? raw.originalLine;
  // The start goes with the line it was read beside: an outdated thread has only the original's.
  const start = (raw.line === null ? raw.originalStartLine : raw.startLine) ?? null;
  const side = raw.diffSide === "LEFT" ? "oldLine" : "newLine";
  return {
    id: raw.id,
    resolved: raw.isResolved,
    current: !raw.isOutdated,
    position: {
      path: raw.path,
      ...(line !== null && { [side]: line }),
      ...(line !== null && start !== null && start < line && { startLine: start }),
      baseSha,
      headSha: raw.comments.nodes[0]?.originalCommit?.oid ?? headSha,
    },
    comments: raw.comments.nodes.map(threadComment),
  };
}

const CONCLUSIONS: Record<string, CheckConclusion> = {
  success: "success",
  failure: "failure",
  neutral: "neutral",
  cancelled: "cancelled",
  skipped: "skipped",
  timed_out: "timed_out",
  action_required: "action_required",
  stale: "neutral",
  startup_failure: "failure",
};

export function checkRun(raw: RawCheckRun): Check {
  const status: CheckStatus =
    raw.status === "completed" ? "completed" : raw.status === "in_progress" ? "in_progress" : "queued";
  const conclusion = raw.conclusion ? CONCLUSIONS[raw.conclusion] : undefined;
  return {
    id: `run:${raw.id}`,
    name: raw.name,
    status,
    ...(status === "completed" && conclusion && { conclusion }),
    ...(raw.html_url && { url: raw.html_url }),
    ...(raw.started_at && { startedAt: raw.started_at }),
    ...(raw.completed_at && { completedAt: raw.completed_at }),
    ...summary(raw.output?.title),
  };
}

const SUMMARY_LIMIT = 80;

/** What a check says of itself, as one short line. */
function summary(text: string | null | undefined): { summary?: string } {
  const line = (text ?? "").replace(/\s+/g, " ").trim();
  if (line === "") return {};
  return { summary: line.length > SUMMARY_LIMIT ? `${line.slice(0, SUMMARY_LIMIT)}…` : line };
}

export function commitStatus(raw: RawStatus): Check {
  const pending = raw.state === "pending";
  return {
    id: `status:${raw.id}`,
    name: raw.context,
    status: pending ? "in_progress" : "completed",
    ...(!pending && { conclusion: raw.state === "success" ? "success" : "failure" }),
    ...(raw.target_url && { url: raw.target_url }),
    startedAt: raw.created_at,
    ...(!pending && { completedAt: raw.updated_at }),
    ...summary(raw.description),
  };
}
