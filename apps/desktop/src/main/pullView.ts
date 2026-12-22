// The Pull request panel's data: the pull or merge request of a task's branch, its diff split by
// file with each file's review threads under the lines they point at, its other comments, and its
// checks, with the log of one read on demand (ADR 0003); and the user's own replies, posted as
// them. As for the Graph panel's overlay (./forge.ts), neither the token nor a host's own error
// text reaches the renderer.

import {
  type Check,
  type Forge,
  type ForgeKind,
  type PullRequest,
  type PullRequestState,
  type RepoRef,
  type ReviewThread,
  type User,
} from "@openfleet/forge";

import {
  type ChecksState,
  hostFailure,
  originOf,
  type PullDeps,
  type Remote,
  summariseChecks,
} from "./forge";
import { type TaskAgent, taskLeadOf } from "./task";

export type FileStatus = "added" | "deleted" | "renamed" | "modified";

export interface DiffLine {
  kind: "hunk" | "context" | "add" | "del";
  text: string;
  oldLine?: number;
  newLine?: number;
  /** The review threads on this line. */
  threads?: ReviewThread[];
}

export interface DiffFile {
  path: string;
  /** The path before a rename. */
  oldPath?: string;
  status: FileStatus;
  binary: boolean;
  lines: DiffLine[];
}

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

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** The files of a unified diff, as `git diff` and both hosts' adapters write it. */
export function splitDiff(diff: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  const lines = diff.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      const names = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
      file = {
        path: names?.[2] ?? line.slice("diff --git ".length),
        status: "modified",
        binary: false,
        lines: [],
      };
      if (names && names[1] !== names[2]) {
        file.oldPath = names[1];
        file.status = "renamed";
      }
      files.push(file);
      inHunk = false;
      continue;
    }
    if (file === null) continue;
    const hunk = HUNK.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      inHunk = true;
      file.lines.push({ kind: "hunk", text: line });
    } else if (inHunk && line.startsWith("+")) {
      file.lines.push({ kind: "add", text: line.slice(1), newLine: newLine++ });
    } else if (inHunk && line.startsWith("-")) {
      file.lines.push({ kind: "del", text: line.slice(1), oldLine: oldLine++ });
    } else if (inHunk && (line.startsWith(" ") || line === "")) {
      file.lines.push({
        kind: "context",
        text: line.slice(1),
        oldLine: oldLine++,
        newLine: newLine++,
      });
    } else if (inHunk && line.startsWith("\\")) {
      continue; // "\ No newline at end of file"
    } else {
      headerLine(file, line);
    }
  }
  return files;
}

function headerLine(file: DiffFile, line: string): void {
  if (line.startsWith("new file mode")) file.status = "added";
  else if (line.startsWith("deleted file mode")) file.status = "deleted";
  else if (line === "--- /dev/null") file.status = "added";
  else if (line === "+++ /dev/null") file.status = "deleted";
  else if (line.startsWith("rename from ")) {
    file.oldPath = line.slice("rename from ".length);
    file.status = "renamed";
  } else if (line.startsWith("rename to ")) file.path = line.slice("rename to ".length);
  else if (line.startsWith("+++ b/")) file.path = line.slice("+++ b/".length);
  else if (line.startsWith("Binary files ") || line === "GIT binary patch") file.binary = true;
}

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

/** The project and branch of the agent's task: the agent's own branch, else that of the
 *  nearest agent above it that has one (sub-agents share their lead's worktree). */
export function taskBranch(
  state: unknown,
  agentId: string,
): { project: string; branch: string } | null {
  const projects = (state as { projects?: unknown } | null)?.projects;
  if (!Array.isArray(projects)) return null;
  for (const project of projects) {
    const { name, agents } = (project ?? {}) as { name?: unknown; agents?: unknown };
    if (typeof name !== "string" || !Array.isArray(agents)) continue;
    const listed = agents.filter(
      (agent): agent is TaskAgent => typeof (agent as { id?: unknown } | null)?.id === "string",
    );
    if (!listed.some((agent) => agent.id === agentId)) continue;
    const lead = taskLeadOf(listed, agentId);
    return lead === null ? null : { project: name, branch: lead.branch as string };
  }
  return null;
}
