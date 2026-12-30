// The Pull request panel's data: the pull or merge request of a task's branch, its diff split by
// file with each file's review threads under the lines they point at, its other comments, and its
// checks, with the log of one read on demand (ADR 0003); and the user's own replies, posted as
// them, and a reviewer's suggested change written into the task's worktree. As for the Graph
// panel's overlay (./forge.ts), neither the token nor a host's own error text reaches the
// renderer.

import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  type Check,
  type Forge,
  type ForgeKind,
  ForgeMergeError,
  type PullRequest,
  type PullRequestState,
  type RepoRef,
  type ReviewThread,
  type User,
} from "@openfleet/forge";

import { type DiffFile, splitDiff } from "./diff";
import { readText } from "./files";
import {
  type ChecksState,
  hostFailure,
  originOf,
  type PullDeps,
  type Remote,
  summariseChecks,
} from "./forge";
import { suggestedLines, suggestionsOf } from "./suggestion";
import { reposOf, type TaskAgent, taskOf } from "./task";

export interface PullFile extends DiffFile {
  /** Threads on the file but on no line of its diff: on the whole file, or outdated. */
  threads: ReviewThread[];
}

export interface PullInfo {
  number: number;
  title: string;
  url: string;
  state: PullRequestState;
  draft: boolean;
  author: User;
  sourceBranch: string;
  targetBranch: string;
  /** The commit its checks ran on. */
  headSha: string;
  /** How many it has; null when the repository here doesn't have them. */
  commits: number | null;
  /** The issues its text says it closes: `#64`, or an identifier such as `OT-42`. */
  closes: string[];
}

export interface PullView {
  kind: ForgeKind;
  host: string;
  repo: RepoRef;
  pull: PullInfo;
  files: PullFile[];
  /** On the pull request as a whole: its plain comments, then GitLab's general discussions. */
  general: ReviewThread[];
  /** Threads on files that are no longer in the diff. */
  elsewhere: ReviewThread[];
  /** Null when the threads couldn't be read. */
  unresolved: number | null;
  /** False when the plain comments couldn't be read. */
  commentsRead: boolean;
  /** Null when the checks couldn't be read. */
  checks: Check[] | null;
  checksState: ChecksState;
}

export type PullViewResult =
  | { ok: true; branch: string; view: PullView | null }
  | { ok: false; error: string };

/** The answer to a reply or a resolve. */
export type PostResult = { ok: true } | { ok: false; error: string };

/** GitHub's own limit on a comment. */
export const REPLY_LIMIT = 65_536;

export type CheckLogResult = { ok: true; log: string } | { ok: false; error: string };

/** How much of a check's log the panel shows: its end, where a failure is reported. */
export const LOG_LIMIT = 64 * 1024;

/** The files with their threads, each on the line it points at when the diff shows that line,
 *  and the threads on no file of the diff. */
export function placeThreads(
  files: DiffFile[],
  threads: ReviewThread[],
): { files: PullFile[]; general: ReviewThread[]; elsewhere: ReviewThread[] } {
  const placed: PullFile[] = files.map((file) => ({
    ...file,
    lines: file.lines.map((line) => ({ ...line })),
    threads: [],
  }));
  const general: ReviewThread[] = [];
  const elsewhere: ReviewThread[] = [];
  for (const thread of threads) {
    const position = thread.position;
    if (position === undefined) {
      general.push(thread);
      continue;
    }
    const file = placed.find(
      (f) =>
        f.path === position.path ||
        (position.oldPath !== undefined && f.oldPath === position.oldPath),
    );
    if (file === undefined) {
      elsewhere.push(thread);
      continue;
    }
    const line = file.lines.find((l) =>
      position.newLine !== undefined
        ? l.kind !== "del" && l.kind !== "hunk" && l.newLine === position.newLine
        : position.oldLine !== undefined && l.kind === "del" && l.oldLine === position.oldLine,
    );
    if (line === undefined) file.threads.push(thread);
    else line.threads = [...(line.threads ?? []), thread];
  }
  return { files: placed, general, elsewhere };
}

/** The end of a log that is longer than `limit` characters, saying so. */
export function logTail(log: string, limit = LOG_LIMIT): string {
  if (log.length <= limit) return log;
  const cut = log.slice(-limit);
  const start = cut.indexOf("\n") + 1; // start at a whole line
  const kb = Math.round(limit / 1024);
  return `[The start of the log is cut: the panel shows its last ${kb} KB.]\n${cut.slice(start)}`;
}

/** Check ids as the adapters make them: GitHub's `run:` and `status:`, GitLab's `job:`. */
const CHECK_ID = /^(?:run|status|job):\d+$/;

const NOT_THERE: { ok: false; error: string } = {
  ok: false,
  error: "The comment is no longer on this pull request. Refresh and try again.",
};

const NOT_OPEN: { ok: false; error: string } = {
  ok: false,
  error: "This pull request is not open any more. Refresh to see it.",
};

/** The text with its lines `first` to `last` (from 1) replaced, in its own line endings; null
 *  when they aren't the head's lines there. A suggestion of nothing removes them. */
export function replaceLines(
  text: string,
  head: string,
  { first, last }: { first: number; last: number },
  suggestion: string,
): string | null {
  const lines = text.split("\n");
  const headLines = head.split("\n");
  const bare = (line: string) => line.replace(/\r$/, "");
  if (first < 1 || last < first || last > lines.length || last > headLines.length) return null;
  for (let at = first - 1; at < last; at++) {
    if (bare(lines[at]) !== bare(headLines[at])) return null;
  }
  const eol = lines[first - 1].endsWith("\r") ? "\r" : "";
  // The last line's ending stays as it was: a file without a final newline keeps none.
  const keep = last === lines.length && !lines[last - 1].endsWith("\r") ? "" : eol;
  const replacing = suggestion === "" ? [] : suggestion.split(/\r?\n/);
  const added = replacing.map((line, index) =>
    index === replacing.length - 1 ? line + keep : line + eol,
  );
  // Removing a file's unended last line leaves the line before it as it was, ended.
  const ended = added.length === 0 && last === lines.length && first > 1 ? [""] : [];
  lines.splice(first - 1, last - first + 1, ...added, ...ended);
  return lines.join("\n");
}

const HEAD_SHA = /^[0-9a-f]{7,64}$/;

const CLOSES =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?\s+((?:#\d+|[A-Z][A-Z0-9]{0,9}-\d+)(?:\s*,\s*(?:#\d+|[A-Z][A-Z0-9]{0,9}-\d+))*)/gi;

/** The issues a pull request's text closes when it merges, by the words GitHub, GitLab and Linear
 *  read, each once. */
export function closedBy(text: string): string[] {
  const found = [...text.matchAll(CLOSES)].flatMap(([, named]) => named.split(/\s*,\s*/));
  return [...new Set(found.map((name) => name.toUpperCase()))];
}

/** The newest pull request from the branch, open ones first, or null when it has none. */
async function pullOf(forge: Forge, { repo }: Remote, branch: string): Promise<PullRequest | null> {
  const listed = await forge.listPullRequests(repo, {
    sourceBranch: branch,
    state: "all",
    limit: 20,
  });
  // A fork's branch isn't the task's, even when it has the same name.
  const own = listed.filter((pr) => !pr.fromFork && pr.sourceBranch === branch);
  return own.find((pr) => pr.state === "open") ?? own[0] ?? null;
}

export class PullViewReader {
  constructor(private readonly deps: PullDeps) {}

  /** The newest pull request from the branch, open ones first, or null when it has none. */
  async read(repoPath: string, branch: string): Promise<PullViewResult> {
    return this.withForge(repoPath, "read the pull request from", async (forge, remote) => {
      const { kind, host, repo } = remote;
      const pr = await pullOf(forge, remote, branch);
      if (pr === null) return { ok: true, branch, view: null };
      const [diff, threads, plain, checks] = await Promise.all([
        forge.getPullRequestDiff(repo, pr.number),
        forge.listReviewThreads(repo, pr.number).catch(() => null),
        forge.listPlainComments(repo, pr.number).catch(() => null),
        forge.listChecks(repo, pr.headSha).catch(() => null),
      ]);
      const commits = await this.deps
        .run(["rev-list", "--count", `${pr.baseSha}..${pr.headSha}`], repoPath)
        .then(Number, () => NaN);
      const placed = placeThreads(splitDiff(diff), threads ?? []);
      return {
        ok: true,
        branch,
        view: {
          kind,
          host,
          repo,
          pull: {
            number: pr.number,
            title: pr.title,
            url: pr.url,
            state: pr.state,
            draft: pr.draft,
            author: pr.author,
            sourceBranch: pr.sourceBranch,
            targetBranch: pr.targetBranch,
            headSha: pr.headSha,
            commits: Number.isInteger(commits) ? commits : null,
            closes: closedBy(`${pr.title}\n${pr.body}`),
          },
          ...placed,
          general: [...(plain ?? []), ...placed.general],
          commentsRead: plain !== null,
          unresolved: threads === null ? null : threads.filter((t) => !t.resolved).length,
          checks,
          checksState: checks === null ? "unknown" : summariseChecks(checks),
        },
      };
    });
  }

  /** The end of a check's log. */
  async checkLog(repoPath: string, checkId: string): Promise<CheckLogResult> {
    if (!CHECK_ID.test(checkId)) return { ok: false, error: `Not a check: ${checkId}` };
    return this.withForge(repoPath, "read the log from", async (forge, { repo }) => ({
      ok: true,
      log: logTail(await forge.getCheckLog(repo, checkId)),
    }));
  }

  /** Posts the user's answer to a thread of the branch's pull request, or to a plain comment,
   *  as a new one. The thread is looked for first: an id alone could name any on the host. */
  async reply(
    repoPath: string,
    branch: string,
    threadId: string,
    text: string,
  ): Promise<PostResult> {
    const body = text.trim();
    if (body === "") return { ok: false, error: "Write a reply first." };
    if (body.length > REPLY_LIMIT) return { ok: false, error: "The reply is too long to post." };
    return this.withForge(repoPath, "post the reply to", async (forge, remote) => {
      const pr = await pullOf(forge, remote, branch);
      if (pr === null) return NOT_THERE;
      const has = (threads: ReviewThread[]) => threads.some((thread) => thread.id === threadId);
      if (has(await forge.listReviewThreads(remote.repo, pr.number))) {
        await forge.replyToThread(remote.repo, pr.number, threadId, body);
      } else if (has(await forge.listPlainComments(remote.repo, pr.number))) {
        await forge.addPullRequestComment(remote.repo, pr.number, body);
      } else {
        return NOT_THERE;
      }
      return { ok: true };
    });
  }

  /** Resolves a thread of the branch's pull request. */
  async resolve(repoPath: string, branch: string, threadId: string): Promise<PostResult> {
    return this.withForge(repoPath, "resolve the thread on", async (forge, remote) => {
      const pr = await pullOf(forge, remote, branch);
      const threads = pr === null ? [] : await forge.listReviewThreads(remote.repo, pr.number);
      if (pr === null || !threads.some((thread) => thread.id === threadId)) return NOT_THERE;
      await forge.resolveThread(remote.repo, pr.number, threadId);
      return { ok: true };
    });
  }

  /** Merges the branch's open pull request as the user, at the head they saw (`headSha`): a
   *  newer push is refused, by us or by the host. A draft is marked ready first. */
  async merge(repoPath: string, branch: string, headSha: string): Promise<PostResult> {
    if (!HEAD_SHA.test(headSha)) return { ok: false, error: "Not a commit to merge." };
    return this.withForge(repoPath, "merge the pull request on", async (forge, remote) => {
      const pr = await pullOf(forge, remote, branch);
      if (pr === null || pr.state !== "open") return NOT_OPEN;
      if (pr.headSha !== headSha) throw new ForgeMergeError("moved");
      if (pr.draft) await forge.markPullRequestReady(remote.repo, pr.number);
      try {
        await forge.mergePullRequest(remote.repo, pr.number, headSha);
      } catch (failure) {
        if (!pr.draft || !(failure instanceof ForgeMergeError)) throw failure;
        return { ok: false, error: `${failure.message} It is no longer a draft.` };
      }
      return { ok: true };
    });
  }

  /** Writes the `index`th suggestion of a comment into the task's worktree, in place of the
   *  lines its thread is on, and leaves it uncommitted. The comment is read again from the
   *  host, so the renderer names only it. Refused while an agent works in the worktree, and
   *  when the worktree's lines are no longer the pull request head's (an agent changed or moved
   *  them since). */
  async applySuggestion(
    repoPath: string,
    task: { branch: string; worktree: string; busy: string[] },
    threadId: string,
    commentId: string,
    index: number,
  ): Promise<PostResult> {
    const refused = (error: string) => ({ ok: false as const, error });
    const failed = (failure: unknown) =>
      failure instanceof Error ? failure.message : String(failure);
    if (task.busy.length > 0) {
      const verb = task.busy.length === 1 ? "is" : "are";
      return refused(
        `${task.busy.join(", ")} ${verb} working in the task's worktree. ` +
          "Apply it once the turn ends.",
      );
    }
    const reading = "read the suggestion from";
    const read = await this.withForge(repoPath, reading, async (forge, remote) => {
      const pr = await pullOf(forge, remote, task.branch);
      if (pr === null) return NOT_THERE;
      const thread = (await forge.listReviewThreads(remote.repo, pr.number)).find(
        (t) => t.id === threadId,
      );
      const comment = thread?.comments.find((c) => c.id === commentId);
      const suggestion = comment && suggestionsOf(comment.body)[index];
      if (!thread?.position || suggestion === undefined) return NOT_THERE;
      return { ok: true as const, headSha: pr.headSha, thread, suggestion };
    });
    if (!read.ok) return read;
    const { headSha, thread, suggestion } = read;
    const { path } = thread.position!;
    if (!thread.current) {
      return refused("The comment is on an earlier version of the file. Nothing was changed.");
    }
    const lines = suggestedLines(thread.position!, suggestion.range);
    if (lines === null) {
      return refused("The comment is on removed lines: there is nothing to replace.");
    }
    if (!HEAD_SHA.test(headSha)) return NOT_THERE;
    let head: string;
    try {
      head = await this.deps.run(["show", `${headSha}:${path}`], task.worktree);
    } catch {
      return refused(
        "The pull request's head isn't in the task's worktree. Fetch it, then try again.",
      );
    }
    try {
      const next = replaceLines(await readText(task.worktree, path), head, lines, suggestion.text);
      if (next === null) {
        return refused(
          `Those lines of ${path} changed since the pull request's head. Nothing was changed.`,
        );
      }
      await writeFile(join(await realpath(task.worktree), path), next);
    } catch (failure) {
      return refused(`${failed(failure)} Nothing was changed.`);
    }
    return { ok: true };
  }

  private async withForge<T extends { ok: boolean }>(
    repoPath: string,
    doing: string,
    work: (forge: Forge, remote: Remote) => Promise<T>,
  ): Promise<T | { ok: false; error: string }> {
    const remote = await originOf(this.deps.run, repoPath);
    if (typeof remote === "string") return { ok: false, error: remote };
    try {
      return await work(await this.deps.forge(remote.kind, remote.host), remote);
    } catch (error) {
      return { ok: false, error: hostFailure(error, `Couldn't ${doing} ${remote.host}.`) };
    }
  }
}

/** A task's branch, and its repository's name in a folder that holds several. */
export interface TaskBranch {
  project: string;
  branch: string;
  repo?: string;
}

interface StateAgent extends TaskAgent {
  name?: unknown;
  cwd?: unknown;
  status?: unknown;
  queued_runs?: unknown;
}

/** The agent's task in the live state, with the project's agents. */
function taskIn(state: unknown, agentId: string) {
  const projects = (state as { projects?: unknown } | null)?.projects;
  if (!Array.isArray(projects)) return null;
  for (const project of projects) {
    const { name, agents } = (project ?? {}) as { name?: unknown; agents?: unknown };
    if (typeof name !== "string" || !Array.isArray(agents)) continue;
    const listed = agents.filter(
      (agent): agent is StateAgent => typeof (agent as { id?: unknown } | null)?.id === "string",
    );
    if (!listed.some((agent) => agent.id === agentId)) continue;
    const task = taskOf(listed, agentId);
    return task === null ? null : { project: name, agents: listed, ...task };
  }
  return null;
}

/** The branch of the task in the repository `repo`; without a name, in the first it changed. */
function branchIn(task: { lead: TaskAgent; branch: string }, repo?: string) {
  const repos = reposOf(task.lead);
  if (repos.length === 0) return repo === undefined ? { branch: task.branch } : null;
  const found =
    repo === undefined
      ? repos.find((each) => each.changed)
      : repos.find((each) => each.name === repo);
  return found === undefined ? null : { branch: found.branch, repo: found.name };
}

/** The project and branch of the agent's task: the agent's own branch, else that of the
 *  nearest agent above it that has one (sub-agents share their lead's worktree). In a folder of
 *  several repositories, the one in `repo`. */
export function taskBranch(state: unknown, agentId: string, repo?: string): TaskBranch | null {
  const task = taskIn(state, agentId);
  const found = task && branchIn(task, repo);
  return task && found ? { project: task.project, ...found } : null;
}

/** The worktree of the agent's task, where Apply suggestion writes: that of the agent whose
 *  branch the task's is, or `repo`'s in its workspace; and the names of the project's agents at
 *  work in it (a turn running or queued). Null without a task branch, or when the live state
 *  doesn't give its worktree. */
export function taskWorktree(
  state: unknown,
  agentId: string,
  repo?: string,
): (TaskBranch & { worktree: string; busy: string[] }) | null {
  const task = taskIn(state, agentId);
  const found = task && branchIn(task, repo);
  if (!task || !found) return null;
  const owner =
    "repo" in found ? task.lead : task.agents.find((agent) => agent.branch === found.branch);
  const cwd = owner?.cwd;
  if (typeof cwd !== "string" || cwd === "") return null;
  const busy = task.agents
    .filter(
      (agent) =>
        agent.cwd === cwd && (agent.status === "running" || Number(agent.queued_runs ?? 0) > 0),
    )
    .map((agent) =>
      // Its own name is made from the task's text.
      agent.id === task.lead.id
        ? "The lead"
        : typeof agent.name === "string"
          ? agent.name
          : "An agent",
    );
  const worktree = "repo" in found && found.repo !== undefined ? join(cwd, found.repo) : cwd;
  return { project: task.project, ...found, worktree, busy };
}
