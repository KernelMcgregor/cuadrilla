// Source control's pull requests: for a project's repo, the open pull or merge requests on its
// host, each with its checks and unresolved review threads (ADR 0003). The host comes from the
// repo's `origin` remote and the token from the user's CLI sign-in; neither the token nor a
// host's own error text reaches the renderer.

import {
  type Check,
  type Forge,
  ForgeAuthError,
  ForgeMergeError,
  type ForgeKind,
  ForgeRateLimitError,
  ForgeUnsupportedError,
  GitHubForge,
  GitLabForge,
  type RepoRef,
  type ReviewDecision,
  ResponseCache,
  tokenFromCli,
} from "@openfleet/forge";

import type { GitRunner } from "./git";
import type { KnownChecks } from "./serviceChecks";

export interface Remote {
  kind: ForgeKind;
  host: string;
  repo: RepoRef;
}

export type ChecksState = "passed" | "failed" | "pending" | "none" | "unknown";

export interface PullSummary {
  branch: string;
  number: number;
  title: string;
  url: string;
  draft: boolean;
  checks: ChecksState;
  /** Null when the threads couldn't be read. */
  unresolved: number | null;
  /** Null when nobody reviewed it and none has to, or when that couldn't be read. */
  review: ReviewDecision | null;
}

/** The checks of the branches a remote has and no open pull request is from, by the branch's
 *  name, both here (`fix-login`) and there (`origin/fix-login`). */
export type BranchChecks = Record<string, ChecksState>;

export type PullsResult =
  { ok: true; host: string; pulls: PullSummary[] } | { ok: false; error: string };

export interface PullDeps {
  run: GitRunner;
  /** A signed-in Forge for the host; throws `ForgeAuthError` when there is no sign-in. */
  forge(kind: ForgeKind, host: string): Promise<Forge>;
  now(): number;
  /** The checks of a commit that agentd watches, which the host isn't asked for again. */
  known?(head: string): KnownChecks | null;
}

/** How long a project's pull requests are kept before they are read again. */
export const PULLS_TTL_MS = 60_000;
const PULL_LIMIT = 100;
/** How many branches without a pull request have their checks read, the newest commits first. */
export const BRANCH_LIMIT = 20;
/** Checks that ended seldom change: only a re-run does it. */
export const ENDED_TTL_MS = 10 * 60_000;
export const CONCURRENCY = 6;

function kindOf(host: string): ForgeKind | null {
  if (host === "github.com") return "github";
  if (host === "gitlab.com" || host.split(".").includes("gitlab")) return "gitlab";
  return null;
}

/** The host and repo of a remote URL (`git@host:owner/name.git`, `https://host/owner/name`,
 *  `ssh://git@host/owner/name.git`), or null for a host that isn't GitHub or GitLab. */
export function parseRemote(url: string): Remote | null {
  const text = url.trim();
  const scp = /^[^@/\s]+@([^:/\s]+):(.+)$/.exec(text);
  const full = /^(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?([^:/\s]+)(?::\d+)?\/(.+)$/.exec(text);
  const match = scp ?? full;
  if (match === null) return null;
  const host = match[1].toLowerCase();
  const kind = kindOf(host);
  const parts = match[2]
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .split("/");
  if (kind === null || parts.length < 2 || parts.some((part) => part === "")) return null;
  return { kind, host, repo: { owner: parts.slice(0, -1).join("/"), name: parts.at(-1)! } };
}

/** The host and repo of the repo's `origin` remote, or why there is none to read; `what` names
 *  what was to be read from it. */
export async function originOf(
  run: GitRunner,
  repoPath: string,
  what = "pull requests",
): Promise<Remote | string> {
  let url: string;
  try {
    url = await run(["remote", "get-url", "origin"], repoPath);
  } catch {
    return `The repo has no origin remote, so it has no ${what} to show.`;
  }
  const remote = parseRemote(url);
  if (remote !== null) return remote;
  const host = /^(?:[a-z]+:\/\/)?(?:[^@/\s]+@)?([^:/\s]+)/i.exec(url.trim())?.[1] ?? "this host";
  return `${what[0].toUpperCase()}${what.slice(1)} from ${host} aren't supported yet.`;
}

/** What to say of a failure: a sign-in error says what to run and carries no token, and the
 *  rate limit and an unsupported feature name themselves; a host's own error might carry
 *  anything, so it gives the fallback. */
export function hostFailure(error: unknown, fallback: string): string {
  return error instanceof ForgeAuthError ||
    error instanceof ForgeRateLimitError ||
    error instanceof ForgeMergeError ||
    error instanceof ForgeUnsupportedError
    ? error.message
    : fallback;
}

const FAILED = new Set(["failure", "cancelled", "timed_out", "action_required"]);

/** One state for a commit's checks: any failure fails, any unfinished check waits. */
export function summariseChecks(checks: Check[]): ChecksState {
  if (checks.length === 0) return "none";
  if (checks.some((c) => c.conclusion !== undefined && FAILED.has(c.conclusion))) return "failed";
  if (checks.some((c) => c.status !== "completed")) return "pending";
  return "passed";
}

export async function inBatches<T, R>(
  items: T[],
  size: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += size) {
    results.push(...(await Promise.all(items.slice(start, start + size).map(work))));
  }
  return results;
}

/** Reads per repo path, each kept for a while: a read in flight, or the last good one. */
export class ReadCache<T extends { ok: boolean }> {
  private readonly kept = new Map<string, { at: number; result: Promise<T> }>();

  constructor(
    private readonly now: () => number,
    private readonly ttlMs: number,
  ) {}

  read(repoPath: string, fetch: () => Promise<T>): Promise<T> {
    const now = this.now();
    const kept = this.kept.get(repoPath);
    if (kept && now - kept.at < this.ttlMs) return kept.result;
    const result = fetch().then((value) => {
      // A failure is not kept: signing in, or the network coming back, shows at the next read.
      if (!value.ok) this.kept.delete(repoPath);
      return value;
    });
    this.kept.set(repoPath, { at: now, result });
    return result;
  }

  forget(repoPath: string): void {
    this.kept.delete(repoPath);
  }
}

export class PullReader {
  private readonly cache: ReadCache<PullsResult>;
  /** Each commit's checks, by its hash, and until when they are kept. */
  private readonly commits = new Map<string, { until: number; checks: Promise<ChecksState> }>();

  constructor(
    private readonly deps: PullDeps,
    ttlMs = PULLS_TTL_MS,
  ) {
    this.cache = new ReadCache(deps.now, ttlMs);
  }

  /** The open pull requests of the repo at this path; a failure comes back as a message. */
  read(repoPath: string): Promise<PullsResult> {
    return this.cache.read(repoPath, () => this.fetch(repoPath));
  }

  /** The checks of the pushed branches without a pull request; none when they can't be read, which
   *  the pull requests say. */
  async branchChecks(repoPath: string): Promise<BranchChecks> {
    const pulls = await this.read(repoPath);
    const remote = await originOf(this.deps.run, repoPath);
    if (!pulls.ok || typeof remote === "string") return {};
    const taken = new Set(pulls.pulls.map((pull) => pull.branch));
    const pushed = (await pushedBranches(this.deps.run, repoPath))
      .filter((branch) => !taken.has(branch.name))
      .slice(0, BRANCH_LIMIT);
    const forge = await this.deps.forge(remote.kind, remote.host).catch(() => null);
    if (forge === null) return {};
    const read = await inBatches(pushed, CONCURRENCY, async ({ name, local, head }) => {
      const checks = await this.checksOf(forge, remote.repo, head);
      return [`origin/${name}`, ...local].map((each) => [each, checks] as const);
    });
    return Object.fromEntries(read.flat());
  }

  /** A commit's checks, asked for once however many want them, and kept for a while. */
  private checksOf(forge: Forge, repo: RepoRef, head: string): Promise<ChecksState> {
    const now = this.deps.now();
    for (const [each, { until }] of this.commits)
      if (until + ENDED_TTL_MS <= now) this.commits.delete(each);
    const kept = this.commits.get(head);
    if (kept !== undefined && now < kept.until) return kept.checks;
    const checks = forge
      .listChecks(repo, head)
      .then(summariseChecks, (): ChecksState => "unknown")
      .then(async (state) => {
        // None at first may be checks yet to start; none again, a repository without CI.
        const settled =
          state === "passed" ||
          state === "failed" ||
          (state === "none" && (await kept?.checks) === "none");
        if (settled) this.commits.set(head, { until: now + ENDED_TTL_MS, checks });
        return state;
      });
    this.commits.set(head, { until: now + PULLS_TTL_MS, checks });
    return checks;
  }

  /** Something changed on the host: the next read asks it again. */
  forget(repoPath: string): void {
    this.cache.forget(repoPath);
  }

  private async fetch(repoPath: string): Promise<PullsResult> {
    const remote = await originOf(this.deps.run, repoPath);
    if (typeof remote === "string") return { ok: false, error: remote };
    try {
      const forge = await this.deps.forge(remote.kind, remote.host);
      const listed = await forge.listPullRequests(remote.repo, { state: "open", limit: PULL_LIMIT });
      // A fork's branch isn't one of this repo's, even when its name matches a local branch.
      const pulls = listed.filter((pr) => !pr.fromFork);
      const undecided = pulls.filter((pr) => pr.review === undefined).map((pr) => pr.number);
      const decisions = forge
        .listReviewDecisions(remote.repo, undecided)
        .catch(() => new Map<number, ReviewDecision>());
      const summaries = await inBatches(pulls, CONCURRENCY, async (pr): Promise<PullSummary> => {
        const [checks, unresolved] = await Promise.all([
          this.deps.known?.(pr.headSha)?.state ??
            forge
              .listChecks(remote.repo, pr.headSha)
              .then(summariseChecks, (): ChecksState => "unknown"),
          forge.listReviewThreads(remote.repo, pr.number).then(
            (threads) => threads.filter((thread) => !thread.resolved).length,
            () => null,
          ),
        ]);
        const review = pr.review ?? (await decisions).get(pr.number) ?? null;
        return {
          branch: pr.sourceBranch,
          number: pr.number,
          title: pr.title,
          url: pr.url,
          draft: pr.draft,
          checks,
          unresolved,
          review,
        };
      });
      return { ok: true, host: remote.host, pulls: summaries };
    } catch (error) {
      const fallback = `Couldn't read the pull requests from ${remote.host}.`;
      return { ok: false, error: hostFailure(error, fallback) };
    }
  }
}

interface Pushed {
  /** Its name on origin. */
  name: string;
  head: string;
  /** The local branches that track it, or have its name and track nothing. */
  local: string[];
}

/** Origin's branches as of the last fetch or push, the newest commit first. */
async function pushedBranches(run: GitRunner, repoPath: string): Promise<Pushed[]> {
  const format = "--format=%(refname)%00%(objectname)%00%(symref)%00%(upstream)";
  const args = ["for-each-ref", "--sort=-committerdate", format, "refs/heads", "refs/remotes/origin"];
  const refs = (await run(args, repoPath).catch(() => ""))
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => line.split("\0"));
  const origin = "refs/remotes/origin/";
  const local = new Map<string, string[]>();
  for (const [ref, , , upstream] of refs) {
    if (!ref.startsWith("refs/heads/")) continue;
    const name = ref.slice("refs/heads/".length);
    const tracked = upstream || `${origin}${name}`;
    local.set(tracked, [...(local.get(tracked) ?? []), name]);
  }
  return refs
    .filter(([ref, , symref]) => ref.startsWith(origin) && symref === "")
    .map(([ref, head]) => ({ name: ref.slice(origin.length), head, local: local.get(ref) ?? [] }));
}

/** The GitLab usernames whose comments are a bot's: CodeRabbit's `coderabbitai`, and those in
 *  `OPENFLEET_GITLAB_BOTS` (comma-separated). GitLab doesn't mark a bot's notes as GitHub does,
 *  so a bot is known by its account, never by what it writes. */
export function gitlabBots(env: Record<string, string | undefined>): string[] {
  const listed = (env.OPENFLEET_GITLAB_BOTS ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  return [...new Set(["coderabbitai", ...listed])];
}

/** GitHub's last answers, per host: kept here, since each sign-in makes a new Forge. */
const responses = new Map<string, ResponseCache>();

function responsesOf(host: string): ResponseCache {
  const kept = responses.get(host) ?? new ResponseCache();
  responses.set(host, kept);
  return kept;
}

/** A Forge signed in with the user's `gh` or `glab` token for the host. */
export async function cliForge(kind: ForgeKind, host: string): Promise<Forge> {
  const token = await tokenFromCli(kind, { hostname: host });
  if (kind === "github") return new GitHubForge({ token, responses: responsesOf(host) });
  return new GitLabForge({
    token,
    botUsernames: gitlabBots(process.env),
    ...(host !== "gitlab.com" && { baseUrl: `https://${host}/api/v4` }),
  });
}
