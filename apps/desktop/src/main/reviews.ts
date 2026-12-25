// Review requests: the open pull or merge requests of a project's repo on which the signed-in
// user is a requested reviewer, and Review with agents, which gives one of them a first pass by
// the read-only `review-pr` team. Its head is fetched (a fork's too) and the team works in a
// worktree of its own at that commit. Nothing goes to the host here: the lead answers with a
// draft review, which the user edits and submits (spec principle 11 for the host's text).

import { type Forge, ForgeAuthError, type ForgeKind, type PullRequest } from "@openfleet/forge";
import { asUntrusted } from "@openfleet/forge/untrusted";

import { originOf, type PullDeps, PULLS_TTL_MS, ReadCache, type Remote } from "./forge";
import { reviewName } from "./task";

export interface ReviewRequest {
  number: number;
  title: string;
  url: string;
  author: string;
  draft: boolean;
}

export type ReviewRequestsResult =
  | { ok: true; host: string; requests: ReviewRequest[] }
  | { ok: false; error: string };

export type StartReviewResult = { ok: true; agentId: string } | { ok: false; error: string };

export interface ReviewDeps extends PullDeps {
  /** Starts a task with agentd's `POST /api/agents`. */
  spawn(body: Record<string, unknown>): Promise<{ agent_id: string }>;
}

/** The built-in workflow a review runs (services/agentd/src/agentd/workflows/review-pr.yaml). */
export const REVIEW_WORKFLOW = "review-pr";

const LIMIT = 100;
// A commit id as git prints it (SHA-1 or SHA-256): anything else never reaches git.
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
// A host's branch name that may be quoted outside the untrusted blocks.
const SAFE_BRANCH = /^[A-Za-z0-9._/-]+$/;

/** Where the host keeps a pull request's head, fetchable even when it comes from a fork. */
export function headRef(kind: ForgeKind, number: number): string {
  return kind === "github" ? `pull/${number}/head` : `merge-requests/${number}/head`;
}

/** Host errors carry no token, but may carry the host's own text: only the sign-in's is shown. */
function failure(error: unknown, fallback: string): string {
  return error instanceof ForgeAuthError ? error.message : fallback;
}

export class ReviewRequestReader {
  private readonly cache: ReadCache<ReviewRequestsResult>;

  constructor(
    private readonly deps: PullDeps,
    ttlMs = PULLS_TTL_MS,
  ) {
    this.cache = new ReadCache(deps.now, ttlMs);
  }

  /** The open pull requests waiting for the user's review; a failure comes back as a message. */
  read(repoPath: string): Promise<ReviewRequestsResult> {
    return this.cache.read(repoPath, () => this.fetch(repoPath));
  }

  private async fetch(repoPath: string): Promise<ReviewRequestsResult> {
    const remote = await originOf(this.deps.run, repoPath, "review requests");
    if (typeof remote === "string") return { ok: false, error: remote };
    try {
      const forge = await this.deps.forge(remote.kind, remote.host);
      const [me, pulls] = await Promise.all([
        forge.currentUser(),
        forge.listPullRequests(remote.repo, { state: "open", limit: LIMIT }),
      ]);
      // `reviewers` are the pending requests: a review the user already gave takes them off.
      const requests = pulls
        .filter((pr) => pr.reviewers.some((reviewer) => reviewer.login === me.login))
        .map((pr) => ({
          number: pr.number,
          title: pr.title,
          url: pr.url,
          author: pr.author.login,
          draft: pr.draft,
        }));
      return { ok: true, host: remote.host, requests };
    } catch (error) {
      return { ok: false, error: failure(error, `Couldn't read the review requests from ${remote.host}.`) };
    }
  }
}

/** The answer the lead is asked for, which the draft review is made from. */
export const DRAFT_FORMAT = [
  "```json",
  "{",
  '  "summary": "What the pull request does and the review\'s verdict, in Markdown.",',
  '  "event": "COMMENT | APPROVE | REQUEST_CHANGES",',
  '  "comments": [{ "path": "src/file.ts", "line": 12, "body": "The finding and its fix." }]',
  "}",
  "```",
].join("\n");

/** The lead's first message: what to review, where, and the answer to give. The host's text is
 *  quoted as untrusted data; everything else is the IDE's own. */
export function reviewTask(remote: Remote, pr: PullRequest, repo?: string): string {
  const kind = remote.kind === "github" ? "pull request" : "merge request";
  const mark = remote.kind === "github" ? "#" : "!";
  const target = SAFE_BRANCH.test(pr.targetBranch) ? `\`${pr.targetBranch}\`` : "its base branch";
  const diff = SHA.test(pr.baseSha)
    ? `The changes to review: \`git diff ${pr.baseSha}...HEAD\`.`
    : `The changes to review: \`git diff\` from where it leaves ${target} to HEAD.`;
  return [
    `Review ${kind} ${mark}${pr.number} on ${remote.host}, which targets ${target}. Your`,
    `worktree is at its head, \`${pr.headSha}\`. ${diff}`,
    ...(repo === undefined
      ? []
      : [
          `It is in the repository \`${repo}\`: run git in that folder of your working directory,`,
          "and name files from its top.",
        ]),
    "",
    "Its title and description, written by its author:",
    "",
    asUntrusted(`${kind} title`, pr.title),
    "",
    asUntrusted(`${kind} description`, pr.body),
    "",
    "This is a review only: change no files, make no commits, and post nothing to the host.",
    "The user reads your review as a draft, edits it and submits it.",
    "",
    "End your final answer with the review as one JSON block, and nothing after it:",
    "",
    DRAFT_FORMAT,
    "",
    "Each comment is on a line of the new file that the diff changes or shows. Leave the",
    "comments empty when there is nothing to say about a particular line.",
  ].join("\n");
}

/** Fetches the pull request's head and starts the review team on it, as `review-<N>`. */
export async function startReview(
  deps: ReviewDeps,
  repoPath: string,
  project: string,
  number: number,
  /** Its name, in a folder of several repositories. */
  repo?: string,
): Promise<StartReviewResult> {
  const remote = await originOf(deps.run, repoPath);
  if (typeof remote === "string") return { ok: false, error: remote };
  let forge: Forge;
  let pr: PullRequest;
  try {
    forge = await deps.forge(remote.kind, remote.host);
    pr = await forge.getPullRequest(remote.repo, number);
  } catch (error) {
    return { ok: false, error: failure(error, `Couldn't read #${number} from ${remote.host}.`) };
  }
  if (pr.state !== "open") return { ok: false, error: `#${number} is ${pr.state}: nothing to review.` };
  if (!SHA.test(pr.headSha)) return { ok: false, error: `#${number} has no head commit to review.` };

  try {
    await deps.run(["fetch", "--no-tags", "origin", headRef(remote.kind, number)], repoPath);
  } catch {
    return { ok: false, error: `Couldn't fetch the head of #${number} from origin.` };
  }
  try {
    // The head as the host named it: had it moved since, the fetch brought a newer one.
    await deps.run(["cat-file", "-e", `${pr.headSha}^{commit}`], repoPath);
  } catch {
    return { ok: false, error: `#${number} changed while it was fetched: try again.` };
  }

  try {
    const { agent_id: agentId } = await deps.spawn({
      project,
      task: reviewTask(remote, pr, repo),
      name: reviewName(number, repo),
      role: "lead",
      worktree: true,
      base: pr.headSha,
      ...(repo !== undefined && { repo }),
      workflow: REVIEW_WORKFLOW,
    });
    return { ok: true, agentId };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
