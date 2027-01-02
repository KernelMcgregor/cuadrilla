// Pull request sync: while a folder is open, its repo's open pull requests are asked about once
// a minute, so comments from people and bots, new commits and checks show without a Refresh
// (spec item 19, ADR 0015). It only finds out what changed; the panels then read it again.
//
// It is cheap: the list says when each pull request was last updated, which every comment,
// review and commit changes, and on GitHub an answer that is the same as the last one is free
// (packages/forge's ResponseCache). Only a thread resolved on the host changes none of that, so
// the threads themselves are read every ten minutes. Near the host's rate limit it slows down,
// then waits for the limit to start again, and says that sync is delayed; what you or an agent
// send to the host never waits for it.
//
// The checks of the chats' own pull requests are agentd's to read (serviceChecks.ts): they come
// from the live state, as soon as they change there.

import { type Check, type Forge, ForgeRateLimitError, type PullRequest } from "@openfleet/forge";

import { CONCURRENCY, inBatches, originOf, type PullDeps, type Remote } from "./forge";

export interface SyncStatus {
  /** The rate limit is near or reached: changes on the host show later than usual. */
  delayed: boolean;
  /** When it asks again, in milliseconds since the epoch; null while it is only slower. */
  until: number | null;
}

export const ON_TIME: SyncStatus = { delayed: false, until: null };

export interface SyncDeps extends PullDeps {
  /** The repos of the open folders: none, and nothing is asked. */
  folders(): Promise<string[]>;
  /** Pull requests from these branches changed, opened or closed. */
  changed(repoPath: string, branches: string[]): void;
  status(repoPath: string, status: SyncStatus): void;
}

export const POLL_MS = 60_000;
export const SLOW_POLL_MS = 5 * 60_000;
export const THREADS_MS = 10 * 60_000;
/** The part of the rate limit left below which it slows down, and below which it waits: the
 *  rest is for what you and the agents do. */
export const SLOW_BELOW = 0.2;
export const PAUSE_BELOW = 0.05;
const PULL_LIMIT = 100;

interface SeenPull {
  branch: string;
  head: string;
  /** When it was last updated, and its head commit. */
  stamp: string;
  /** Null until they could be read. */
  checks: string | null;
  threads: string | null;
  threadsAt: number;
}

interface SeenRepo {
  nextAt: number;
  status: SyncStatus;
  /** Null before the first answer, which is what later ones are compared with. */
  pulls: Map<number, SeenPull> | null;
}

const checksPrint = (checks: Check[]) =>
  JSON.stringify(checks.map((c) => [c.id, c.status, c.conclusion ?? ""]).sort());

export class PullSync {
  private readonly repos = new Map<string, SeenRepo>();
  /** Until when each host is left alone. */
  private readonly paused = new Map<string, number>();
  private polling = false;

  constructor(private readonly deps: SyncDeps) {}

  status(repoPath: string | null): SyncStatus {
    return (repoPath !== null && this.repos.get(repoPath)?.status) || ON_TIME;
  }

  /** Asks about the open folders that are due. Called every few seconds; one call at a time. */
  async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const open = new Set(await this.deps.folders());
      for (const path of this.repos.keys()) if (!open.has(path)) this.repos.delete(path);
      await Promise.all([...open].map((path) => this.pollRepo(path)));
    } finally {
      this.polling = false;
    }
  }

  private async pollRepo(path: string): Promise<void> {
    const now = this.deps.now();
    let repo = this.repos.get(path);
    if (repo === undefined) {
      repo = { nextAt: now, status: ON_TIME, pulls: null };
      this.repos.set(path, repo);
    }
    const heard = this.hear(repo);
    if (heard.length > 0) this.deps.changed(path, heard);
    if (now < repo.nextAt) return;
    repo.nextAt = now + POLL_MS;

    const remote = await originOf(this.deps.run, path);
    // No remote, or a host cuadrilla doesn't know: nothing to sync, unless one is added.
    if (typeof remote === "string") return this.tell(path, repo, ON_TIME);
    const until = this.paused.get(remote.host) ?? 0;
    if (now < until) return this.pause(path, repo, until);

    try {
      const forge = await this.deps.forge(remote.kind, remote.host);
      const branches = await this.compare(forge, remote, repo, now);
      if (branches.length > 0 && this.repos.has(path)) this.deps.changed(path, branches);
      this.pace(path, repo, remote.host, forge, now);
    } catch (error) {
      if (error instanceof ForgeRateLimitError) {
        // Never sooner than a usual poll, whatever the host's clock says.
        const resetAt = Math.max(error.resetAt, now + POLL_MS);
        this.paused.set(remote.host, resetAt);
        this.pause(path, repo, resetAt);
        return;
      }
      // Signed out or offline: the panels say so when they read, and it isn't the rate limit
      // that delays it any more. It asks again in a minute.
      this.tell(path, repo, ON_TIME);
    }
  }

  /** The branches whose checks agentd has seen change since the last look: the host isn't asked. */
  private hear(repo: SeenRepo): string[] {
    const changed = new Set<string>();
    for (const pull of repo.pulls?.values() ?? []) {
      const print = this.deps.known?.(pull.head)?.print;
      if (print === undefined || print === pull.checks) continue;
      pull.checks = print;
      changed.add(pull.branch);
    }
    return [...changed];
  }

  /** The branches whose pull requests aren't as they were at the last answer. */
  private async compare(
    forge: Forge,
    { repo: ref }: Remote,
    repo: SeenRepo,
    now: number,
  ): Promise<string[]> {
    const listed = await forge.listPullRequests(ref, { state: "open", limit: PULL_LIMIT });
    // A fork's branch isn't one of this repo's, even when the names match.
    const own = listed.filter((pr) => !pr.fromFork);
    const before = repo.pulls;
    const seen = await inBatches(own, CONCURRENCY, async (pr) => ({
      number: pr.number,
      pull: await this.look(forge, ref, pr, before?.get(pr.number), now),
    }));
    const after = new Map(seen.map(({ number, pull }) => [number, pull]));
    repo.pulls = after;
    if (before === null) return [];

    const changed = new Set<string>();
    for (const [number, pull] of after) {
      const last = before.get(number);
      const differs = (a: string | null, b: string | null) => a !== null && b !== null && a !== b;
      if (
        last === undefined ||
        last.stamp !== pull.stamp ||
        differs(last.checks, pull.checks) ||
        differs(last.threads, pull.threads)
      ) {
        changed.add(pull.branch);
      }
    }
    for (const [number, pull] of before) if (!after.has(number)) changed.add(pull.branch);
    return [...changed];
  }

  private async look(
    forge: Forge,
    ref: Remote["repo"],
    pr: PullRequest,
    last: SeenPull | undefined,
    now: number,
  ): Promise<SeenPull> {
    // One that can't be read keeps its last state; the rate limit stops the whole poll.
    const orLast = (kept: string | null) => (error: unknown) => {
      if (error instanceof ForgeRateLimitError) throw error;
      return kept;
    };
    const due = last === undefined || now - last.threadsAt >= THREADS_MS;
    const [checks, threads] = await Promise.all([
      this.deps.known?.(pr.headSha)?.print ??
        forge.listChecks(ref, pr.headSha).then(checksPrint, orLast(last?.checks ?? null)),
      due
        ? forge
            .listReviewThreads(ref, pr.number)
            .then(
              (all) => JSON.stringify(all.map((t) => [t.id, t.resolved]).sort()),
              orLast(last?.threads ?? null),
            )
        : last.threads,
    ]);
    return {
      branch: pr.sourceBranch,
      head: pr.headSha,
      stamp: `${pr.updatedAt} ${pr.headSha}`,
      checks,
      threads,
      threadsAt: due ? now : last.threadsAt,
    };
  }

  /** When to ask next, from what is left of the host's rate limit. */
  private pace(path: string, repo: SeenRepo, host: string, forge: Forge, now: number): void {
    const rate = forge.rateLimit();
    const known = rate !== null && rate.resetAt > now;
    const left = known ? rate.remaining / Math.max(rate.limit, 1) : 1;
    if (rate !== null && left < PAUSE_BELOW) {
      this.paused.set(host, rate.resetAt);
      this.pause(path, repo, rate.resetAt);
    } else if (left < SLOW_BELOW) {
      repo.nextAt = now + SLOW_POLL_MS;
      this.tell(path, repo, { delayed: true, until: null });
    } else {
      this.tell(path, repo, ON_TIME);
    }
  }

  private pause(path: string, repo: SeenRepo, until: number): void {
    repo.nextAt = until;
    this.tell(path, repo, { delayed: true, until });
  }

  private tell(path: string, repo: SeenRepo, status: SyncStatus): void {
    const { delayed, until } = repo.status;
    repo.status = status;
    if (!this.repos.has(path)) return; // closed meanwhile
    if (delayed !== status.delayed || until !== status.until) this.deps.status(path, status);
  }
}

/** One status for a folder's repositories: delayed when any is, until the last of them asks
 *  again. */
export function joinStatus(all: SyncStatus[]): SyncStatus {
  const delayed = all.filter((each) => each.delayed);
  const until = delayed.flatMap((each) => each.until ?? []);
  return { delayed: delayed.length > 0, until: until.length > 0 ? Math.max(...until) : null };
}

export interface FolderSyncDeps extends PullDeps {
  /** The folders whose windows are open, and the repositories in one (ADR 0019). */
  open(): string[];
  repos(folder: string): Promise<string[]>;
  /** The repository's pull requests from these branches changed; `folders`: the open ones it is
   *  in. */
  changed(folders: string[], repoPath: string, branches: string[]): void;
  /** The status of all the folder's repositories together. */
  status(folder: string, status: SyncStatus): void;
}

/** The sync of every repository of the open folders, told folder by folder. */
export class FolderSync {
  private readonly sync: PullSync;
  /** The repositories of each open folder, as of the last look. */
  private readonly repos = new Map<string, string[]>();

  constructor(private readonly deps: FolderSyncDeps) {
    this.sync = new PullSync({
      run: deps.run,
      forge: deps.forge,
      now: deps.now,
      known: deps.known,
      folders: () => this.look(),
      changed: (repo, branches) => deps.changed(this.foldersWith(repo), repo, branches),
      status: (repo) => {
        for (const folder of this.foldersWith(repo)) deps.status(folder, this.status(folder));
      },
    });
  }

  poll(): Promise<void> {
    return this.sync.poll();
  }

  status(folder: string): SyncStatus {
    return joinStatus((this.repos.get(folder) ?? []).map((repo) => this.sync.status(repo)));
  }

  private foldersWith(repo: string): string[] {
    return [...this.repos].flatMap(([folder, repos]) => (repos.includes(repo) ? [folder] : []));
  }

  private async look(): Promise<string[]> {
    const open = this.deps.open();
    const found = await Promise.all(open.map((folder) => this.deps.repos(folder)));
    const before = new Map(this.repos);
    this.repos.clear();
    open.forEach((folder, i) => this.repos.set(folder, found[i]));
    for (const [folder, repos] of this.repos) {
      // One that left may have been the delayed one.
      if (before.get(folder)?.some((repo) => !repos.includes(repo))) {
        this.deps.status(folder, this.status(folder));
      }
    }
    return [...this.repos.values()].flat();
  }
}
