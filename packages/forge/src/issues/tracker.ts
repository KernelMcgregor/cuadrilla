// One interface for everything that holds a project's issues (ADR 0015): GitHub, a Linear team,
// and cuadrilla's own issues in `.agents/issues/`. Several can be on at once. Unlike a Forge, whose
// issues are only open or closed, a tracker's issues have a status, and the tracker says which
// statuses there are. Which chat works on an issue is kept by the app, for every tracker alike.

import type { Comment, IssueState } from "../types.js";

export type TrackerKind = "github" | "linear" | "local";

export interface TrackedIssue {
  /** The key within its tracker: `12` on GitHub, `ENG-12` on Linear, `T-12` for a local issue. */
  key: string;
  title: string;
  /** Untrusted text when it comes from a host (untrusted.ts). */
  body: string;
  state: IssueState;
  /** One of the tracker's statuses, or one it no longer has; null when it has none. */
  status: string | null;
  labels: string[];
  assignees: string[];
  milestone: string | null;
  /** The parent issue's key, when it is in the same tracker. */
  parent: string | null;
  /** How many sub-issues it has and how many are closed; null for none. */
  subIssues: { total: number; closed: number } | null;
  createdAt: string;
  updatedAt: string;
  /** The issue's page; null for a local issue. */
  url: string | null;
  /** The pages of the same issue in another tracker, such as the GitHub issue a Linear issue
   *  is linked to. */
  links?: string[];
}

export interface NewTrackedIssue {
  title: string;
  body?: string;
  labels?: string[];
}

export interface TrackerList {
  issues: TrackedIssue[];
  /** What could not be read although the rest was, in words for the user. */
  warnings: string[];
}

/** What is left of the tracker's rate limit, as its last answers said. */
export interface Quota {
  remaining: number;
  limit: number;
  /** When it is full again, in milliseconds since the epoch. */
  resetAt: number;
}

/** What of an issue to change; what is absent stays as it is. */
export interface IssueChange {
  title?: string;
  body?: string;
  addLabels?: string[];
  removeLabels?: string[];
  state?: IssueState;
}

/** Where a source's issues are read, and what can be written there. */
export interface SourceAbout {
  /** Whether anyone can read them; null for the project's own, which go where its files go. */
  public: boolean | null;
  /** False where the repository has its issues turned off. */
  enabled: boolean;
  /** The labels an issue can be given; null: any. */
  labels: string[] | null;
}

/** What a lead's `issue_action` needs of a source (ADR 0043): more than the board does, and GitLab
 *  has it too. */
export interface IssueWriter {
  about(): Promise<SourceAbout>;
  get(key: string): Promise<TrackedIssue>;
  comments(key: string): Promise<Comment[]>;
  create(issue: NewTrackedIssue): Promise<TrackedIssue>;
  comment(key: string, body: string): Promise<Comment>;
  update(key: string, change: IssueChange): Promise<TrackedIssue>;
  /** Puts `child` under `parent`; false where the source has no sub-issues. */
  addSubIssue(parent: string, child: string): Promise<boolean>;
  /** Says that `blocker` blocks `key`; false where the source can't say so. */
  addBlocker(key: string, blocker: string): Promise<boolean>;
}

export interface IssueTracker extends IssueWriter {
  readonly kind: TrackerKind;

  /** The statuses an issue can be given, in the tracker's order. */
  statuses(): Promise<string[]>;
  /** Every open issue, and the closed ones changed last. Asking again when nothing changed
   *  costs a host as little as it allows. */
  list(): Promise<TrackerList>;
  /** Gives the issue one of `statuses()`, whatever the case it is written in; throws
   *  `UnknownStatusError` for any other. */
  setStatus(key: string, status: string): Promise<TrackedIssue>;
  subIssues(key: string): Promise<TrackedIssue[]>;
  /** Who is signed in, as `assignees` names them; null for a tracker without users. */
  me(): Promise<string | null>;

  /** Null when there is no limit, or none is known yet. */
  quota(): Quota | null;
}

/** A single-select field of a GitHub Project linked to the repo: a possible source of status. */
export interface ProjectField {
  projectId: string;
  project: string;
  fieldId: string;
  field: string;
  options: string[];
}

/** The board's columns until the project names its own: a local issue's statuses. An issue in
 *  the last one is closed. */
export const DEFAULT_COLUMNS = ["Backlog", "Ready", "In progress", "In review", "Done"];

/** A tracker refused or failed. The message is for the user and never holds a host's own text,
 *  which might carry a token. */
export class TrackerError extends Error {
  override readonly name: string = "TrackerError";
}

/** The tracker could not be reached; the same request may work later. */
export class TrackerUnreachableError extends TrackerError {
  override readonly name = "TrackerUnreachableError";
}

export class TrackerRateLimitError extends TrackerError {
  override readonly name = "TrackerRateLimitError";

  constructor(
    message: string,
    /** When to ask again, in milliseconds since the epoch. */
    readonly retryAt: number,
  ) {
    super(message);
  }
}

export class UnknownStatusError extends TrackerError {
  override readonly name = "UnknownStatusError";

  constructor(status: string, statuses: string[]) {
    super(`There is no status "${status}". The statuses are: ${statuses.join(", ")}.`);
  }
}

/** The labels as the source writes them; throws for one that it doesn't have. */
export function matchLabels(names: string[], labels: string[]): string[] {
  const byName = new Map(labels.map((label) => [label.trim().toLowerCase(), label]));
  const missing = names.filter((name) => !byName.has(name.trim().toLowerCase()));
  if (missing.length > 0) {
    throw new TrackerError(
      `There is no label ${missing.join(", ")} here. The labels are: ${labels.join(", ") || "none"}.`,
    );
  }
  return [...new Set(names.map((name) => byName.get(name.trim().toLowerCase())!))];
}

/** An issue's labels after the change, each once. */
export function changedLabels(labels: string[], { addLabels = [], removeLabels = [] }: IssueChange): string[] {
  const gone = new Set(removeLabels.map((label) => label.trim().toLowerCase()));
  const kept = labels.filter((label) => !gone.has(label.toLowerCase()));
  const has = new Set(kept.map((label) => label.toLowerCase()));
  return [...kept, ...addLabels.filter((label) => !has.has(label.toLowerCase()))];
}

/** The status as the tracker writes it. */
export function matchStatus(status: string, statuses: string[]): string {
  const wanted = status.trim().toLowerCase();
  const found =
    statuses.find((each) => each === status) ?? statuses.find((each) => each.trim().toLowerCase() === wanted);
  if (found === undefined) {
    throw new UnknownStatusError(status, statuses);
  }
  return found;
}
