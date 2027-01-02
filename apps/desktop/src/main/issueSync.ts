// One tracker of a project, kept in step (ADR 0015, "Updates from GitHub and Linear"). It is
// read every two minutes while the project's window is open, more slowly near its rate limit and
// then not until the limit is full again. A status changed here shows at once and goes out right
// after; it waits while the tracker can't be reached, and is dropped if the tracker's own status
// changed meanwhile: the source wins. The timer and the clock are injected.

import {
  ForgeAuthError,
  type IssueTracker,
  matchStatus,
  type NewTrackedIssue,
  type TrackedIssue,
  TrackerError,
  type TrackerKind,
  TrackerRateLimitError,
  TrackerUnreachableError,
} from "@openfleet/forge";

import { issueLabel } from "./issueRules";

export const POLL_MS = 120_000;
/** Below this share of the rate limit, the tracker is read less often; below the next, not at
 *  all until the limit is full again. What is left is for the changes made here. */
const SLOW_BELOW = 0.2;
const PAUSE_BELOW = 0.05;
const SLOWER = 4;
const NOTICES = 5;

const isTransient = (error: unknown) =>
  error instanceof TrackerUnreachableError || error instanceof TrackerRateLimitError;

/** A status changed here that the tracker doesn't have yet. */
export interface PendingStatus {
  key: string;
  status: string;
  /** The tracker's status it was changed from; absent when that wasn't known. */
  from?: string | null;
  /** It went out before and the tracker couldn't be reached. */
  waited: boolean;
}

export interface SyncedIssue extends TrackedIssue {
  source: TrackerKind;
  /** Its repository's directory, in a folder that holds repositories (ADR 0019). */
  repo?: string;
  /** Its status was changed here and isn't in the tracker yet. */
  pending: boolean;
}

export interface SourceState {
  source: TrackerKind;
  /** The repository whose issues they are, as in `SyncedIssue`. */
  repo?: string;
  statuses: string[];
  /** Who is signed in to it, as its issues' assignees name them; null when unknown, or it has
   *  no users. */
  me: string | null;
  /** When it was last read whole, in milliseconds since the epoch; null before the first time. */
  syncedAt: number | null;
  /** It couldn't be read since: what is shown may be old. */
  stale: boolean;
  /** Reading is slowed or paused, near the rate limit. */
  delayed: boolean;
  /** Why it couldn't be read, for the user. */
  error: string | null;
  warnings: string[];
}

export interface SyncDeps {
  now(): number;
  /** Runs `work` once after `ms`; returns how to call it off. */
  later(ms: number, work: () => void): () => void;
  /** The state or the issues changed. */
  changed(): void;
  /** Keeps the changes that wait, so that quitting doesn't lose them. */
  keep(pending: PendingStatus[]): void;
}

/** What came of a status change: the tracker has it, it waits for the tracker, or the tracker's
 *  own newer status was kept. */
export type ChangeOutcome = "saved" | "waiting" | "overtaken";

export class IssueSync {
  private issues = new Map<string, TrackedIssue>();
  private readonly pending = new Map<string, PendingStatus>();
  private readonly sent = new WeakMap<PendingStatus, Promise<ChangeOutcome>>();
  private statuses: string[] = [];
  private me: string | null = null;
  private syncedAt: number | null = null;
  private failed = false;
  private error: string | null = null;
  private warnings: string[] = [];
  private notices: string[] = [];
  private pausedUntil = 0;
  private running = false;
  private cancelTimer: (() => void) | null = null;
  private reading: Promise<void> | null = null;
  /** One request to the tracker's issues at a time: an answer from before a change must not
   *  arrive after it. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    readonly tracker: IssueTracker,
    private readonly deps: SyncDeps,
    waiting: PendingStatus[] = [],
    readonly repo?: string,
  ) {
    for (const change of waiting) this.pending.set(change.key, { ...change, waited: true });
  }

  /** Reads the tracker now, then every so often until `stop`. */
  start(): void {
    if (this.running) return;
    this.running = true;
    void this.refresh();
  }

  stop(): void {
    this.running = false;
    this.cancelTimer?.();
    this.cancelTimer = null;
  }

  state(): SourceState {
    return {
      source: this.tracker.kind,
      ...this.named(),
      statuses: this.statuses,
      me: this.me,
      syncedAt: this.syncedAt,
      stale: this.failed,
      delayed: this.wait() > POLL_MS || this.pausedUntil > this.deps.now(),
      error: this.error,
      warnings: [...this.warnings, ...this.notices],
    };
  }

  /** The issues as they are here: the tracker's, with the changes it doesn't have yet. */
  list(): SyncedIssue[] {
    return [...this.issues.values()].map((issue) => {
      const change = this.pending.get(issue.key);
      return {
        ...issue,
        source: this.tracker.kind,
        ...this.named(),
        status: change ? change.status : issue.status,
        pending: change !== undefined,
      };
    });
  }

  private named(): { repo?: string } {
    return this.repo === undefined ? {} : { repo: this.repo };
  }

  /** The changes the tracker doesn't have yet. */
  waiting(): PendingStatus[] {
    return [...this.pending.values()];
  }

  /** Reads the tracker now; a read under way is the one. */
  refresh(): Promise<void> {
    this.reading ??= this.inTurn(() => this.read()).finally(() => {
      this.reading = null;
      this.schedule();
    });
    return this.reading;
  }

  /** Shows the status at once and sends it. Throws when there is no such status, or when the
   *  tracker refuses it: the issue then shows the tracker's again. */
  async setStatus(key: string, status: string): Promise<ChangeOutcome> {
    let wanted = status.trim();
    try {
      if (this.statuses.length === 0) this.statuses = await this.tracker.statuses();
      wanted = matchStatus(status, this.statuses);
    } catch (error) {
      if (!isTransient(error)) throw error; // else it waits, and is checked when it goes out
    }
    const known = this.issues.get(key);
    const before = this.pending.get(key);
    const change: PendingStatus = {
      key,
      status: wanted,
      waited: before?.waited ?? false,
      ...(before ? "from" in before && { from: before.from } : known && { from: known.status }),
    };
    if (!before && known?.status === change.status) return "saved";
    this.pending.set(key, change);
    this.keep();
    this.deps.changed();
    return this.inTurn(() => this.send(change)).finally(() => this.schedule());
  }

  async create(issue: NewTrackedIssue): Promise<TrackedIssue> {
    return this.write((tracker) => tracker.create(issue));
  }

  /** Changes an issue in the tracker, in turn with the reads; it shows here at once. */
  write(work: (tracker: IssueTracker) => Promise<TrackedIssue>): Promise<TrackedIssue> {
    return this.inTurn(async () => this.put(await work(this.tracker)));
  }

  /** The issues, read now unless they were within the last read's time; throws when they can't be. */
  async current(): Promise<SyncedIssue[]> {
    if (this.syncedAt === null || this.deps.now() - this.syncedAt > POLL_MS) await this.refresh();
    if (this.failed) throw new TrackerError(this.error ?? "The issues couldn't be read.");
    return this.list();
  }

  // -- one at a time ----------------------------------------------------------------------------

  private async read(): Promise<void> {
    // What was changed here goes first, and the read then has it.
    for (const change of this.waiting()) {
      const outcome = await this.send(change).catch((error: unknown) => {
        this.notice(messageOf(error)); // nobody waits for this one's answer any more
        return null;
      });
      if (outcome === "waiting") return this.deps.changed();
    }
    try {
      const { issues, warnings } = await this.tracker.list();
      this.statuses = await this.tracker.statuses().catch((error: unknown) => {
        if (isTransient(error) || error instanceof ForgeAuthError) throw error;
        return []; // a Project that can't be used: the list has a warning of it
      });
      // Asked until it answers: without it, only Assigned to me is empty. A source without users
      // answers null each time, at no cost, and GitHub and Linear keep their answer.
      this.me ??= await this.tracker.me().catch(() => null);
      this.issues = new Map(issues.map((issue) => [issue.key, issue]));
      this.warnings = warnings;
      this.syncedAt = this.deps.now();
      this.failed = false;
      this.error = null;
    } catch (error) {
      this.note(error);
    }
    this.deps.changed();
  }

  /** Sends a change once: a read may send it before its own turn comes, and whoever made it
   *  must still hear what came of it. */
  private send(change: PendingStatus): Promise<ChangeOutcome> {
    let sent = this.sent.get(change);
    if (sent === undefined) {
      sent = this.attempt(change);
      this.sent.set(change, sent);
      sent.then(
        (outcome) => outcome === "waiting" && this.sent.delete(change),
        () => {},
      );
    }
    return sent;
  }

  private async attempt(change: PendingStatus): Promise<ChangeOutcome> {
    // A later change to the same issue took its place, or it went out already.
    if (this.pending.get(change.key) !== change) return "saved";
    try {
      if (change.waited && "from" in change) {
        const current = await this.tracker.get(change.key);
        if (current.status !== change.from && current.status !== change.status) {
          this.settle(change, current);
          const kept = current.status ?? "no status";
          const label =
            this.repo === undefined ? change.key : issueLabel(change.key, this.repo);
          this.notice(
            `${label} was moved to ${change.status} here while its source couldn't be reached,` +
              ` and changed there too: it stays at ${kept}.`,
          );
          return "overtaken";
        }
      }
      this.settle(change, await this.tracker.setStatus(change.key, change.status));
      return "saved";
    } catch (error) {
      if (isTransient(error)) {
        change.waited = true;
        this.keep();
        this.note(error);
        this.deps.changed();
        return "waiting";
      }
      this.settle(change, null);
      throw error;
    }
  }

  /** The change is over: the tracker has it, or never will. */
  private settle(change: PendingStatus, issue: TrackedIssue | null): void {
    const next = this.pending.get(change.key);
    if (next === change) this.pending.delete(change.key);
    else if (next && issue) next.from = issue.status; // made while this one was on its way
    this.keep();
    if (issue) this.put(issue);
    else this.deps.changed();
  }

  private put(issue: TrackedIssue): TrackedIssue {
    // An answer for one issue doesn't count its sub-issues everywhere.
    const subIssues = issue.subIssues ?? this.issues.get(issue.key)?.subIssues ?? null;
    this.issues.set(issue.key, { ...issue, subIssues });
    this.deps.changed();
    return issue;
  }

  private note(error: unknown): void {
    this.failed = true;
    this.error = messageOf(error);
    if (error instanceof TrackerRateLimitError) this.pausedUntil = error.retryAt;
  }

  /** Something the user should know that no later read says again: the last few are kept. */
  private notice(text: string): void {
    this.notices = [...this.notices, text].slice(-NOTICES);
  }

  private keep(): void {
    this.deps.keep(this.waiting());
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work);
    this.queue = next.catch(() => {});
    return next;
  }

  // -- when to read -----------------------------------------------------------------------------

  /** How long until the next read. */
  private wait(): number {
    const now = this.deps.now();
    if (this.pausedUntil > now) return Math.max(this.pausedUntil - now, POLL_MS);
    const quota = this.tracker.quota();
    if (quota === null || quota.resetAt <= now) return POLL_MS;
    const left = quota.remaining / quota.limit;
    const full = Math.max(quota.resetAt - now, POLL_MS);
    if (left < PAUSE_BELOW) return full;
    return left < SLOW_BELOW ? Math.min(POLL_MS * SLOWER, full) : POLL_MS;
  }

  private schedule(): void {
    this.cancelTimer?.();
    this.cancelTimer = this.running ? this.deps.later(this.wait(), () => void this.refresh()) : null;
  }
}

/** A tracker's errors are written for the user; anything else might carry a host's text. */
export function messageOf(error: unknown): string {
  if (error instanceof TrackerError || error instanceof ForgeAuthError) return error.message;
  return "The issues couldn't be read.";
}
