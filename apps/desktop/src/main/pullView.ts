// The Pull request panel's data: the pull or merge request of a task's branch, its diff split by
// file with each file's review threads under the lines they point at, and its checks, with the
// log of one read on demand (ADR 0003). As for the Graph panel's overlay (./forge.ts), neither
// the token nor a host's own error text reaches the renderer.

import {
  type Check,
  type Forge,
  ForgeAuthError,
  type ForgeKind,
  ForgeUnsupportedError,
  type PullRequestState,
  type RepoRef,
  type ReviewThread,
  type User,
} from "@openfleet/forge";

import { type ChecksState, originOf, type PullDeps, type Remote, summariseChecks } from "./forge";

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
  /** Threads on the pull request as a whole (GitLab's general discussions). */
  general: ReviewThread[];
  /** Threads on files that are no longer in the diff. */
  elsewhere: ReviewThread[];
  /** Null when the threads couldn't be read. */
  unresolved: number | null;
  /** Null when the checks couldn't be read. */
  checks: Check[] | null;
  checksState: ChecksState;
}

export type PullViewResult =
  | { ok: true; branch: string; view: PullView | null }
  | { ok: false; error: string };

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

export class PullViewReader {
  constructor(private readonly deps: PullDeps) {}

  /** The newest pull request from the branch, open ones first, or null when it has none. */
  async read(repoPath: string, branch: string): Promise<PullViewResult> {
    return this.withForge(repoPath, "pull request", async (forge, { kind, host, repo }) => {
      const listed = await forge.listPullRequests(repo, {
        sourceBranch: branch,
        state: "all",
        limit: 20,
      });
      // A fork's branch isn't the task's, even when it has the same name.
      const own = listed.filter((pr) => !pr.fromFork && pr.sourceBranch === branch);
      const pr = own.find((p) => p.state === "open") ?? own[0];
      if (pr === undefined) return { ok: true, branch, view: null };
      const [diff, threads, checks] = await Promise.all([
        forge.getPullRequestDiff(repo, pr.number),
        forge.listReviewThreads(repo, pr.number).catch(() => null),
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
    return this.withForge(repoPath, "log", async (forge, { repo }) => ({
      ok: true,
      log: logTail(await forge.getCheckLog(repo, checkId)),
    }));
  }

  private async withForge<T extends { ok: true }>(
    repoPath: string,
    what: string,
    work: (forge: Forge, remote: Remote) => Promise<T>,
  ): Promise<T | { ok: false; error: string }> {
    const remote = await originOf(this.deps.run, repoPath);
    if (typeof remote === "string") return { ok: false, error: remote };
    try {
      return await work(await this.deps.forge(remote.kind, remote.host), remote);
    } catch (error) {
      // The sign-in error says what to run and carries no token; an unsupported feature names
      // itself; a host's own error might carry anything.
      if (error instanceof ForgeAuthError || error instanceof ForgeUnsupportedError) {
        return { ok: false, error: error.message };
      }
      return { ok: false, error: `Couldn't read the ${what} from ${remote.host}.` };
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
    const byId = new Map<string, { branch?: unknown; parent_id?: unknown }>();
    for (const agent of agents) {
      const id = (agent as { id?: unknown } | null)?.id;
      if (typeof id === "string") byId.set(id, agent as { branch?: unknown; parent_id?: unknown });
    }
    let current = byId.get(agentId);
    if (current === undefined) continue;
    const seen = new Set<unknown>();
    while (current !== undefined && !seen.has(current)) {
      seen.add(current);
      if (typeof current.branch === "string" && current.branch !== "") {
        return { project: name, branch: current.branch };
      }
      current = typeof current.parent_id === "string" ? byId.get(current.parent_id) : undefined;
    }
    return null;
  }
  return null;
}
