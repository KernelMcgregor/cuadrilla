// GitLab's API shapes to the Forge's host-neutral ones. The raw types list only the fields used.

import type {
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

export interface RawUser {
  id: number;
  username: string;
  web_url?: string;
}

type RawLabel = string | { name: string; color?: string };

export interface RawIssue {
  iid: number;
  title: string;
  description: string | null;
  state: "opened" | "closed";
  author: RawUser | null;
  labels: RawLabel[];
  assignees: RawUser[] | null;
  milestone?: { title: string } | null;
  created_at: string;
  updated_at: string;
  web_url: string;
}

/** An issue linked to another, as `issues/:iid/links` lists it. */
export interface RawIssueLink {
  iid: number;
  state: "opened" | "closed";
  link_type: "relates_to" | "blocks" | "is_blocked_by";
}

export interface RawNote {
  id: number;
  body: string;
  author: RawUser | null;
  created_at: string;
  system: boolean;
  resolvable?: boolean;
  resolved?: boolean;
  position?: RawPosition | null;
}

export interface RawPosition {
  base_sha: string;
  start_sha: string;
  head_sha: string;
  old_path: string;
  new_path: string;
  old_line: number | null;
  new_line: number | null;
}

export interface RawDiscussion {
  id: string;
  individual_note: boolean;
  notes: RawNote[];
}

export interface RawMergeRequest {
  iid: number;
  title: string;
  description: string | null;
  state: "opened" | "closed" | "merged" | "locked";
  draft?: boolean;
  author: RawUser | null;
  source_branch: string;
  target_branch: string;
  source_project_id: number;
  target_project_id: number;
  sha: string;
  /** `requested_changes` when a reviewer asked for some; older instances: none. */
  detailed_merge_status?: string;
  /** Only on a single merge request, not in lists. */
  diff_refs?: { base_sha: string; head_sha: string; start_sha: string } | null;
  labels: RawLabel[];
  assignees: RawUser[] | null;
  reviewers?: RawUser[] | null;
  created_at: string;
  updated_at: string;
  web_url: string;
}

export interface RawJob {
  id: number;
  name: string;
  status: string;
  allow_failure: boolean;
  web_url: string;
  started_at: string | null;
  finished_at: string | null;
}

export type BotCheck = (username: string) => boolean;

const GHOST: User = { login: "ghost", isBot: false };

export function user(raw: RawUser | null | undefined, isBot: BotCheck): User {
  if (!raw) {
    return GHOST;
  }
  return { login: raw.username, isBot: isBot(raw.username), ...(raw.web_url && { url: raw.web_url }) };
}

function label(raw: RawLabel): Label {
  return typeof raw === "string" ? { name: raw } : { name: raw.name, ...(raw.color && { color: raw.color }) };
}

export function issue(raw: RawIssue, isBot: BotCheck): Issue {
  return {
    number: raw.iid,
    title: raw.title,
    body: raw.description ?? "",
    state: raw.state === "closed" ? "closed" : "open",
    author: user(raw.author, isBot),
    labels: raw.labels.map(label),
    assignees: (raw.assignees ?? []).map((a) => user(a, isBot)),
    milestone: raw.milestone?.title ?? null,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
    url: raw.web_url,
  };
}

/** `parentUrl` is the issue's or merge request's page; a note's link is an anchor on it. */
export function note(raw: RawNote, parentUrl: string, isBot: BotCheck): Comment {
  return {
    id: String(raw.id),
    author: user(raw.author, isBot),
    body: raw.body,
    createdAt: raw.created_at,
    url: `${parentUrl}#note_${raw.id}`,
  };
}

export function mergeRequest(raw: RawMergeRequest, isBot: BotCheck): PullRequest {
  return {
    number: raw.iid,
    title: raw.title,
    body: raw.description ?? "",
    state: raw.state === "merged" ? "merged" : raw.state === "opened" ? "open" : "closed",
    draft: raw.draft ?? false,
    author: user(raw.author, isBot),
    sourceBranch: raw.source_branch,
    targetBranch: raw.target_branch,
    fromFork: raw.source_project_id !== raw.target_project_id,
    headSha: raw.diff_refs?.head_sha ?? raw.sha,
    baseSha: raw.diff_refs?.base_sha ?? "",
    ...(raw.detailed_merge_status === "requested_changes" && { review: "changes_requested" as const }),
    labels: raw.labels.map(label),
    assignees: (raw.assignees ?? []).map((a) => user(a, isBot)),
    reviewers: (raw.reviewers ?? []).map((r) => user(r, isBot)),
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
    url: raw.web_url,
  };
}

export interface RawApprovals {
  /** Every rule is met: true too when there is none and nobody approved. */
  approved?: boolean;
  approvals_left?: number;
  approved_by: unknown[];
}

export function reviewDecision(raw: RawApprovals): ReviewDecision | null {
  if ((raw.approvals_left ?? 0) > 0) {
    return "review_required";
  }
  return raw.approved_by.length > 0 && raw.approved !== false ? "approved" : null;
}

/**
 * A resolvable discussion as a thread. `latestHeadSha` is the head of the merge request's newest
 * version: a diff thread written against an older head no longer matches the latest diff.
 */
export function thread(raw: RawDiscussion, mrUrl: string, latestHeadSha: string, isBot: BotCheck): ReviewThread {
  const notes = raw.notes.filter((n) => !n.system);
  const first = notes[0];
  const p = first?.position;
  return {
    id: raw.id,
    resolved: first?.resolved ?? false,
    current: !p || p.head_sha === latestHeadSha,
    ...(p && {
      position: {
        path: p.new_path,
        ...(p.old_path !== p.new_path && { oldPath: p.old_path }),
        ...(p.new_line !== null && { newLine: p.new_line }),
        ...(p.old_line !== null && { oldLine: p.old_line }),
        baseSha: p.base_sha,
        headSha: p.head_sha,
        startSha: p.start_sha,
      },
    }),
    comments: notes.map((n) => note(n, mrUrl, isBot)),
  };
}

/** A note outside the threads, as a comment on the merge request; null for an event's. */
export function plainNote(raw: RawDiscussion, mrUrl: string, isBot: BotCheck): ReviewThread | null {
  const comments = raw.notes.filter((n) => !n.system).map((n) => note(n, mrUrl, isBot));
  if (comments.length === 0 || isThread(raw)) {
    return null;
  }
  return { id: `note:${raw.id}`, resolved: false, current: true, plain: true, comments };
}

/** Only discussions that can be resolved are review threads; plain comments are not. */
export function isThread(raw: RawDiscussion): boolean {
  const first = raw.notes.find((n) => !n.system);
  return first?.resolvable === true;
}

const JOB_STATES: Record<string, { status: CheckStatus; conclusion?: CheckConclusion }> = {
  created: { status: "queued" },
  pending: { status: "queued" },
  preparing: { status: "queued" },
  scheduled: { status: "queued" },
  waiting_for_resource: { status: "queued" },
  running: { status: "in_progress" },
  success: { status: "completed", conclusion: "success" },
  failed: { status: "completed", conclusion: "failure" },
  canceled: { status: "completed", conclusion: "cancelled" },
  skipped: { status: "completed", conclusion: "skipped" },
  manual: { status: "completed", conclusion: "action_required" },
};

export function job(raw: RawJob): Check {
  const state = JOB_STATES[raw.status] ?? { status: "queued" };
  // A job allowed to fail does not fail the pipeline.
  const conclusion = state.conclusion === "failure" && raw.allow_failure ? "neutral" : state.conclusion;
  return {
    id: `job:${raw.id}`,
    name: raw.name,
    status: state.status,
    ...(conclusion && { conclusion }),
    url: raw.web_url,
    ...(raw.started_at && { startedAt: raw.started_at }),
    ...(raw.finished_at && { completedAt: raw.finished_at }),
  };
}

export interface RawDiffFile {
  old_path: string;
  new_path: string;
  new_file: boolean;
  renamed_file: boolean;
  deleted_file: boolean;
  diff: string;
}

/**
 * GitLab gives each file's hunks; put the file headers back to make one unified diff. A file
 * with no hunks (a pure rename, a binary, one too large to show) gets no `---`/`+++` lines, as
 * in `git diff`.
 */
export function unifiedDiff(files: RawDiffFile[]): string {
  return files
    .map((f) => {
      const rename = f.renamed_file ? `rename from ${f.old_path}\nrename to ${f.new_path}\n` : "";
      const header = `diff --git a/${f.old_path} b/${f.new_path}\n${rename}`;
      if (f.diff === "") {
        return header;
      }
      const from = f.new_file ? "/dev/null" : `a/${f.old_path}`;
      const to = f.deleted_file ? "/dev/null" : `b/${f.new_path}`;
      const hunks = f.diff.endsWith("\n") ? f.diff : `${f.diff}\n`;
      return `${header}--- ${from}\n+++ ${to}\n${hunks}`;
    })
    .join("");
}
