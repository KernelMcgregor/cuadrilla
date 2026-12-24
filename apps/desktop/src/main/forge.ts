// The Graph panel's pull requests: for a project's repo, the open pull or merge requests on its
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
  ResponseCache,
  tokenFromCli,
} from "@openfleet/forge";

import type { GitRunner } from "./git";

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
}

export type PullsResult =
  { ok: true; host: string; pulls: PullSummary[] } | { ok: false; error: string };

export interface PullDeps {
  run: GitRunner;
  /** A signed-in Forge for the host; throws `ForgeAuthError` when there is no sign-in. */
  forge(kind: ForgeKind, host: string): Promise<Forge>;
  now(): number;
}

/** How long a project's pull requests are kept before they are read again. */
export const PULLS_TTL_MS = 60_000;
const PULL_LIMIT = 100;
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
      const summaries = await inBatches(pulls, CONCURRENCY, async (pr): Promise<PullSummary> => {
        const [checks, unresolved] = await Promise.all([
          forge
            .listChecks(remote.repo, pr.headSha)
            .then(summariseChecks, (): ChecksState => "unknown"),
          forge.listReviewThreads(remote.repo, pr.number).then(
            (threads) => threads.filter((thread) => !thread.resolved).length,
            () => null,
          ),
        ]);
        return {
          branch: pr.sourceBranch,
          number: pr.number,
          title: pr.title,
          url: pr.url,
          draft: pr.draft,
          checks,
          unresolved,
        };
      });
      return { ok: true, host: remote.host, pulls: summaries };
    } catch (error) {
      const fallback = `Couldn't read the pull requests from ${remote.host}.`;
      return { ok: false, error: hostFailure(error, fallback) };
    }
  }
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
