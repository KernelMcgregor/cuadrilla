// The draft review of a `review-<N>` lead (./reviews.ts): its final answer turned into a review
// the user edits, then posted only when the user submits it. The answer's JSON block gives the
// summary, the verdict and the line comments; a comment on a line the pull request's diff
// doesn't show moves into the body, and an answer without the block becomes the body whole.
// Nothing here posts but `submitDraft`, which the renderer calls only once the user confirms,
// and it posts a review once: `PostedReviews` remembers it for the session.

import {
  type Forge,
  ForgeAuthError,
  type ForgeKind,
  ForgeUnsupportedError,
  type ReviewEvent,
} from "@openfleet/forge";

import { originOf, type PullDeps, type Remote } from "./forge";
import { type DiffFile, splitDiff } from "./diff";
import { reposOf, reviewOf, type TaskAgent, taskLeadOf } from "./task";

export interface DraftComment {
  path: string;
  /** A line of the new file, in the diff. */
  line: number;
  body: string;
}

export interface ReviewDraft {
  kind: ForgeKind;
  host: string;
  number: number;
  title: string;
  url: string;
  /** The head the review is of: the commit the team's worktree started at. */
  headSha: string;
  /** Why it can't be posted: the pull request has moved on since; null when it hasn't. */
  moved: string | null;
  event: ReviewEvent;
  body: string;
  comments: DraftComment[];
  /** The link of the review already posted from this draft, which then holds what was posted;
   *  null while it hasn't been. */
  posted: string | null;
}

/** The review the user edited and confirmed, as the renderer sends it to be posted. */
export interface ReviewSubmission {
  event: ReviewEvent;
  body: string;
  comments: DraftComment[];
  commitSha: string;
}

export type ReviewDraftResult =
  | { ok: true; draft: ReviewDraft }
  | { ok: true; draft: null; reason: string }
  | { ok: false; error: string };

export type SubmitReviewResult = { ok: true; url: string } | { ok: false; error: string };

/** The review lead's final answer, from agentd: null while the lead or its team still works. */
export interface Answer {
  busy: boolean;
  text: string | null;
}

/** A review posted from a draft: its link and what it said. */
export interface PostedReview {
  url: string;
  event: ReviewEvent;
  body: string;
  comments: DraftComment[];
}

/** The reviews posted in this session, per review lead and reviewed commit, so that a panel
 *  shown again finds its review posted, and the same review isn't posted twice. */
export class PostedReviews {
  private readonly posted = new Map<string, PostedReview>();
  private readonly posting = new Set<string>();

  private static key(leadId: string, sha: string): string {
    return `${leadId}\n${sha}`;
  }

  get(leadId: string, sha: string): PostedReview | null {
    return this.posted.get(PostedReviews.key(leadId, sha)) ?? null;
  }

  set(leadId: string, sha: string, review: PostedReview): void {
    this.posted.set(PostedReviews.key(leadId, sha), review);
  }

  /** Claims the post of a review, or false while another post of it is under way. */
  claim(leadId: string, sha: string): boolean {
    const key = PostedReviews.key(leadId, sha);
    if (this.posting.has(key)) return false;
    this.posting.add(key);
    return true;
  }

  release(leadId: string, sha: string): void {
    this.posting.delete(PostedReviews.key(leadId, sha));
  }
}

export interface PostedDeps extends PullDeps {
  posted: PostedReviews;
}

export interface DraftDeps extends PostedDeps {
  answer(agentId: string): Promise<Answer>;
}

export const EVENTS: readonly ReviewEvent[] = ["COMMENT", "APPROVE", "REQUEST_CHANGES"];
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
// What a submitted draft may hold: enough for any review, not a host's whole limit.
const MAX_BODY = 60_000;
const MAX_COMMENTS = 200;

export interface ReviewTask {
  project: string;
  leadId: string;
  /** The lead's branch: the commit the team reviewed, since a review commits nothing. */
  branch: string;
  number: number;
  /** The repository it is in, in a folder of several. */
  repo?: string;
}

// A task branch as agentd names it (`orch/<name>`, or `feature/<name>`), safe to give git.
const TASK_BRANCH = /^(?:orch|feature)\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The commit the team reviewed: its worktree's start, which is its lead branch's tip. */
async function reviewedCommit(deps: PullDeps, repoPath: string, branch: string): Promise<string | null> {
  if (!TASK_BRANCH.test(branch)) return null;
  try {
    const sha = (await deps.run(["rev-parse", "--verify", `refs/heads/${branch}^{commit}`], repoPath)).trim();
    return SHA.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

/** The review a selected agent belongs to: its task's lead, when that is a `review-<N>`. */
export function reviewTaskOf(
  state: unknown,
  agentId: string,
): ReviewTask | null {
  const projects = (state as { projects?: unknown } | null)?.projects;
  if (!Array.isArray(projects)) return null;
  for (const project of projects) {
    const { name, agents } = (project ?? {}) as { name?: unknown; agents?: unknown };
    if (typeof name !== "string" || !Array.isArray(agents)) continue;
    const listed = agents.filter(
      (agent): agent is TaskAgent & { name?: unknown } =>
        typeof (agent as { id?: unknown } | null)?.id === "string",
    );
    if (!listed.some((agent) => agent.id === agentId)) continue;
    const lead = taskLeadOf(listed, agentId);
    const review = lead ? reviewOf(lead) : null;
    if (lead === null || review === null) return null;
    const { number, repo } = review;
    if (repo === undefined) {
      // taskLeadOf only finds an agent with a branch.
      return lead.branch ? { project: name, leadId: lead.id, branch: lead.branch as string, number } : null;
    }
    const { branch } = reposOf(lead).find((each) => each.name === repo)!;
    return { project: name, leadId: lead.id, branch, number, repo };
  }
  return null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function asComment(value: unknown): DraftComment | null {
  if (!isRecord(value)) return null;
  const { path, line, body } = value;
  if (typeof path !== "string" || path.trim() === "") return null;
  if (typeof line !== "number" || !Number.isInteger(line) || line < 1) return null;
  if (typeof body !== "string" || body.trim() === "") return null;
  return { path: path.trim().replace(/^\.\//, ""), line, body };
}

/** The review in the answer's last `json` block; the whole answer as the body without one. */
export function parseDraft(answer: string): Pick<ReviewDraft, "event" | "body" | "comments"> {
  const blocks = [...answer.matchAll(/```json[^\n]*\n([\s\S]*?)\n\s*```/g)];
  const last = blocks.at(-1)?.[1];
  let parsed: unknown = null;
  if (last !== undefined) {
    try {
      parsed = JSON.parse(last);
    } catch {
      parsed = null;
    }
  }
  if (!isRecord(parsed)) return { event: "COMMENT", body: answer.trim(), comments: [] };
  const event = EVENTS.find((e) => e === parsed.event) ?? "COMMENT";
  const body = typeof parsed.summary === "string" ? parsed.summary.trim() : "";
  const comments = Array.isArray(parsed.comments)
    ? parsed.comments.map(asComment).filter((c): c is DraftComment => c !== null)
    : [];
  return { event, body, comments };
}

/** The comments on lines of the new files that the diff shows; the others go into the body,
 *  since a host refuses a comment on a line outside the diff. */
export function placeComments(
  files: DiffFile[],
  body: string,
  comments: DraftComment[],
): { body: string; comments: DraftComment[] } {
  const shown = new Set<string>();
  for (const file of files) {
    for (const line of file.lines) {
      if (line.newLine !== undefined) shown.add(`${file.path}\n${line.newLine}`);
    }
  }
  const placed = comments.filter((c) => shown.has(`${c.path}\n${c.line}`));
  const moved = comments.filter((c) => !shown.has(`${c.path}\n${c.line}`));
  if (moved.length === 0) return { body, comments: placed };
  const list = moved.map((c) => `- \`${c.path}:${c.line}\`: ${c.body.trim()}`);
  const outside = ["**On lines outside the diff:**", "", ...list].join("\n");
  return { body: body === "" ? outside : `${body}\n\n${outside}`, comments: placed };
}

/** A comment whose file the lead named from its workspace's top (`frontend/src/app.ts`), as the
 *  pull request names it. */
function inRepo(comment: DraftComment, files: DiffFile[], repo?: string): DraftComment {
  if (repo === undefined || !comment.path.startsWith(`${repo}/`)) return comment;
  if (files.some((file) => file.path === comment.path)) return comment;
  return { ...comment, path: comment.path.slice(repo.length + 1) };
}

function failure(error: unknown, fallback: string): string {
  if (error instanceof ForgeAuthError || error instanceof ForgeUnsupportedError) return error.message;
  return fallback;
}

async function withForge<T>(
  deps: PullDeps,
  repoPath: string,
  work: (forge: Forge, remote: Remote) => Promise<T>,
  fallback: (host: string) => string,
): Promise<T | { ok: false; error: string }> {
  const remote = await originOf(deps.run, repoPath);
  if (typeof remote === "string") return { ok: false, error: remote };
  try {
    return await work(await deps.forge(remote.kind, remote.host), remote);
  } catch (error) {
    return { ok: false, error: failure(error, fallback(remote.host)) };
  }
}

const moved = (number: number) =>
  `#${number} has new commits since the team reviewed it, so its line comments may no longer ` +
  "fit: review it again to post a review.";

/** The lead's review as a draft once it has answered; reads only. */
export async function readDraft(
  deps: DraftDeps,
  repoPath: string,
  review: ReviewTask,
): Promise<ReviewDraftResult> {
  let answer: Answer;
  try {
    answer = await deps.answer(review.leadId);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  if (answer.busy) return { ok: true, draft: null, reason: "The review team is still working." };
  if (answer.text === null || answer.text.trim() === "") {
    return { ok: true, draft: null, reason: "The review lead hasn't answered yet." };
  }
  const parsed = parseDraft(answer.text);
  const reviewed = await reviewedCommit(deps, repoPath, review.branch);
  if (reviewed === null) {
    return { ok: false, error: `Couldn't find the commit the team reviewed (${review.branch}).` };
  }
  return withForge(
    deps,
    repoPath,
    async (forge, remote): Promise<ReviewDraftResult> => {
      const [pr, diff] = await Promise.all([
        forge.getPullRequest(remote.repo, review.number),
        forge.getPullRequestDiff(remote.repo, review.number),
      ]);
      const files = splitDiff(diff);
      const comments = parsed.comments.map((each) => inRepo(each, files, review.repo));
      const placed = placeComments(files, parsed.body, comments);
      const posted = deps.posted.get(review.leadId, reviewed);
      return {
        ok: true,
        draft: {
          kind: remote.kind,
          host: remote.host,
          number: pr.number,
          title: pr.title,
          url: pr.url,
          headSha: reviewed,
          moved: pr.headSha === reviewed ? null : moved(review.number),
          event: posted?.event ?? parsed.event,
          body: posted?.body ?? placed.body,
          comments: posted?.comments ?? placed.comments,
          posted: posted?.url ?? null,
        },
      };
    },
    (host) => `Couldn't read #${review.number} from ${host}.`,
  );
}

/** The edited draft, as the renderer sent it, checked; or why it can't be posted. */
export function checkSubmission(value: unknown): ReviewSubmission | string {
  if (!isRecord(value)) return "Not a review.";
  const { event, body, comments, commitSha } = value;
  const known = EVENTS.find((e) => e === event);
  if (known === undefined) return "Not a review verdict.";
  if (typeof body !== "string" || body.length > MAX_BODY) return "The review's text is too long.";
  if (typeof commitSha !== "string" || !SHA.test(commitSha)) return "Not a commit to review.";
  if (!Array.isArray(comments) || comments.length > MAX_COMMENTS) return "Too many comments.";
  const checked = comments.map(asComment);
  if (checked.some((c) => c === null || c.body.length > MAX_BODY)) {
    return "Each comment needs a file, a line and some text.";
  }
  if (known !== "APPROVE" && body.trim() === "" && checked.length === 0) {
    return "The review is empty.";
  }
  return { event: known, body, comments: checked as DraftComment[], commitSha };
}

const already = (url: string) => `This review is already posted: ${url}`;

/** Posts the review the user confirmed, at the commit the team reviewed, while that is still
 *  the pull request's head, unless it has been posted already. */
export async function submitDraft(
  deps: PostedDeps,
  repoPath: string,
  task: ReviewTask,
  submission: unknown,
): Promise<SubmitReviewResult> {
  const review = checkSubmission(submission);
  if (typeof review === "string") return { ok: false, error: review };
  const reviewed = await reviewedCommit(deps, repoPath, task.branch);
  if (reviewed === null || reviewed !== review.commitSha) {
    return { ok: false, error: "The draft is not of the commit the team reviewed: refresh it." };
  }
  const earlier = deps.posted.get(task.leadId, reviewed);
  if (earlier !== null) return { ok: false, error: already(earlier.url) };
  if (!deps.posted.claim(task.leadId, reviewed)) {
    return { ok: false, error: "This review is being posted already." };
  }
  try {
    return await withForge(
      deps,
      repoPath,
      async (forge, remote): Promise<SubmitReviewResult> => {
        const pr = await forge.getPullRequest(remote.repo, task.number);
        if (pr.headSha !== reviewed) return { ok: false, error: moved(task.number) };
        const { url } = await forge.submitReview(remote.repo, task.number, review);
        const { event, body, comments } = review;
        deps.posted.set(task.leadId, reviewed, { url, event, body, comments });
        return { ok: true, url };
      },
      (host) => `Couldn't post the review of #${task.number} to ${host}.`,
    );
  } finally {
    deps.posted.release(task.leadId, reviewed);
  }
}
