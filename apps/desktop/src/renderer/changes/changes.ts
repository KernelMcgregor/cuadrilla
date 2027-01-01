// The open chat's changes, from the service's code view of the agent whose worktree is the chat's
// (`GET /api/agents/<id>/code/changes`, core/code_view.py in services/agentd): the files that
// differ from the base branch, committed or not; in a folder without Git, from the folder as the
// chat copied it. With them, the branch's commits and whether it is pushed (`code/commits`).
// The Shell reads them once, for the tab's counts and for the tab itself.

import { createContext, useCallback, useEffect, useRef, useState } from "react";

import { FOLLOW_MS, problem } from "../chats/api";
import type { OpenChat } from "../chats/open";
import { usePicked } from "./selection";

export interface ChangedFile {
  path: string;
  /** A, M, D or T (its type: a link in place of a file). */
  status: string;
  /** Null for a binary or a large file. */
  added: number | null;
  removed: number | null;
  binary: boolean;
  too_large: boolean;
  submodule: boolean;
}

/** What the chat changed in one repository of its folder. */
export interface RepoChanges {
  name: string;
  base: string;
  requested_base: string;
  base_fallback: boolean;
  added: number;
  removed: number;
}

export interface ChangeList {
  base: string;
  requested_base: string;
  /** Its own base is gone: `base` is the project's. */
  base_fallback: boolean;
  files: ChangedFile[];
  /** Null when not known. */
  total: number | null;
  /** There are more than `files`. */
  truncated: boolean;
  /** In a folder of several repositories, those the chat changed: a file of one has its name in
   *  front (`frontend/src/app.ts`). */
  repos: RepoChanges[];
  /** The repositories that could not be read. */
  unreadable: string[];
}

const rows = (raw: unknown): Record<string, unknown>[] =>
  Array.isArray(raw) ? raw.filter((each) => typeof each?.name === "string") : [];

/** The repository a file is in, among these; null for one of the folder's other files. */
export function repoOf(path: string, repos: readonly { name: string }[]): string | null {
  const [name, ...rest] = path.split("/");
  return rest.length > 0 && repos.some((repo) => repo.name === name) ? name : null;
}

/** A file or a folder as it is written: "frontend · src/app.ts" for one in a repository. */
export function written(path: string, repos: readonly { name: string }[]): string {
  const repo = repoOf(path, repos);
  return repo === null ? path : `${repo} · ${path.slice(repo.length + 1)}`;
}

export function asChangeList(raw: unknown): ChangeList | null {
  const list = raw as Partial<ChangeList> | null;
  if (typeof list !== "object" || list === null || !Array.isArray(list.files)) return null;
  const count = (value: unknown) => (typeof value === "number" ? value : null);
  return {
    base: String(list.base ?? ""),
    requested_base: String(list.requested_base ?? ""),
    base_fallback: list.base_fallback === true,
    files: list.files
      .filter((file) => typeof file?.path === "string")
      .map((file) => ({
        path: file.path,
        status: String(file.status ?? "M"),
        added: count(file.added),
        removed: count(file.removed),
        binary: file.binary === true,
        too_large: file.too_large === true,
        submodule: file.submodule === true,
      })),
    total: count(list.total),
    truncated: list.truncated === true,
    repos: rows(list.repos).map((repo) => ({
      name: String(repo.name),
      base: String(repo.base ?? ""),
      requested_base: String(repo.requested_base ?? ""),
      base_fallback: repo.base_fallback === true,
      added: count(repo.added) ?? 0,
      removed: count(repo.removed) ?? 0,
    })),
    unreadable: (Array.isArray(list.unreadable) ? list.unreadable : []).map(String),
  };
}

export interface BranchCommit {
  sha: string;
  author: string;
  /** ISO 8601. */
  date: string;
  subject: string;
  /** The paths it changed. */
  files: string[];
  /** The repository it is in, in a folder of several. */
  repo?: string;
}

export interface CommitList {
  /** Newest first. */
  commits: BranchCommit[];
  total: number;
  /** There are more than `commits`. */
  truncated: boolean;
  /** The remote-tracking branch it is compared with; null: none. */
  upstream: string | null;
  /** Its commits not there; null without one. */
  unpushed: number | null;
}

export function asCommitList(raw: unknown): CommitList | null {
  const list = raw as Partial<CommitList> | null;
  if (typeof list !== "object" || list === null || !Array.isArray(list.commits)) return null;
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const commits = list.commits
    .filter((each) => typeof each?.sha === "string")
    .map((each) => ({
      sha: each.sha,
      author: text(each.author),
      date: text(each.date),
      subject: text(each.subject),
      files: Array.isArray(each.files) ? each.files.filter((path) => typeof path === "string") : [],
      ...(typeof each.repo === "string" && { repo: each.repo }),
    }));
  // Several branches count as one: pushed when each is, and not when one never was.
  const repos = rows((list as { repos?: unknown }).repos);
  if (repos.length > 0) {
    const left = repos.map(({ unpushed }) => (typeof unpushed === "number" ? unpushed : null));
    const pushed = !left.includes(null);
    return {
      commits,
      total: typeof list.total === "number" ? list.total : commits.length,
      truncated: list.truncated === true,
      upstream: pushed ? repos.map(({ upstream }) => upstream ?? "").filter(Boolean).join(", ") : null,
      unpushed: pushed ? left.reduce<number>((sum, each) => sum + (each ?? 0), 0) : null,
    };
  }
  return {
    commits,
    total: typeof list.total === "number" ? list.total : commits.length,
    truncated: list.truncated === true,
    upstream: typeof list.upstream === "string" ? list.upstream : null,
    unpushed: typeof list.unpushed === "number" ? list.unpushed : null,
  };
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The list's footer: "5 files · 3 commits · not pushed". */
export function branchLine(changes: ChangeList, commits: CommitList | null): string {
  const files = count(changes.total ?? changes.files.length, "file");
  if (commits === null) return files;
  const pushed =
    commits.upstream === null || commits.unpushed === null
      ? "not pushed"
      : commits.unpushed === 0
        ? "pushed"
        : `${commits.unpushed} not pushed`;
  return `${files} · ${count(commits.total, "commit")} · ${pushed}`;
}

const NOTE = /\.(md|markdown|mdx|txt|rst)$/i; // as core/step_end.py's NOTES in services/agentd
const NAMED = 3;

/** The changed files in no repository, in words: "2 notes in the folder, outside any repo:
 *  PLAN.md, docs/api.md". */
export function folderLine(paths: readonly string[]): string {
  const what = count(paths.length, paths.every((path) => NOTE.test(path)) ? "note" : "file");
  const more = paths.length > NAMED ? ` and ${paths.length - NAMED} more` : "";
  return `${what} in the folder, outside any repo: ${paths.slice(0, NAMED).join(", ")}${more}`;
}

/** The lines added and removed by all the files; null without a changed file. */
export function totals(list: ChangeList | null): { added: number; removed: number } | null {
  if (list === null || list.files.length === 0) return null;
  return {
    added: list.files.reduce((sum, file) => sum + (file.added ?? 0), 0),
    removed: list.files.reduce((sum, file) => sum + (file.removed ?? 0), 0),
  };
}

/** The files by their folder ("" for the top one), in the list's order. */
export function byFolder(files: readonly ChangedFile[]): [folder: string, files: ChangedFile[]][] {
  const folders = new Map<string, ChangedFile[]>();
  for (const file of files) {
    const folder = file.path.split("/").slice(0, -1).join("/");
    folders.set(folder, [...(folders.get(folder) ?? []), file]);
  }
  return [...folders];
}

/** The files by the commits that changed them, newest first (a file under each of its commits),
 *  then those no commit changed: changes not committed yet. Only files the list has. */
export function byCommit(
  files: readonly ChangedFile[],
  commits: CommitList,
): { commit: BranchCommit | null; files: ChangedFile[] }[] {
  const found = new Map(files.map((file) => [file.path, file]));
  const committed = new Set<string>();
  const groups = commits.commits.map((commit) => {
    const own = commit.files.flatMap((path) => found.get(path) ?? []);
    for (const file of own) committed.add(file.path);
    return { commit, files: own };
  });
  const rest = files.filter((file) => !committed.has(file.path));
  return [
    ...groups.filter((group) => group.files.length > 0),
    ...(rest.length > 0 ? [{ commit: null, files: rest }] : []),
  ];
}

export interface OpenChanges {
  /** The agent whose worktree they are in; null while the chat has none. */
  owner: string | null;
  /** Null until they are read. */
  changes: ChangeList | null;
  /** The branch's commits; null until read, without Git, or when they could not be. */
  commits: CommitList | null;
  error: string | null;
  refresh(): Promise<void>;
}

export const ChangesContext = createContext<OpenChanges | null>(null);

/** The chat's changes, read again when one of its agents starts or stops and, while one works
 *  and the tab is `shown`, every few seconds. */
export function useReadChanges(
  chat: OpenChat | null,
  starts: number,
  shown: boolean,
): OpenChanges {
  const picked = usePicked(chat?.id ?? null).agent;
  const owners = chat?.owners ?? [];
  const owner = owners.find((id) => id === picked) ?? owners[0] ?? null;
  const git = chat !== null && (chat.git || chat.repos.length > 0);
  const [read, setRead] = useState<{
    owner: string;
    changes: ChangeList | null;
    commits: CommitList | null;
    error: string | null;
  } | null>(null);
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    // Only the last read counts: an earlier one may answer after it.
    const ticket = ++latest.current;
    if (owner === null) return;
    const code = `/api/agents/${encodeURIComponent(owner)}/code`;
    const listed = window.openfleet.agentd.call("GET", `${code}/changes`);
    // The commits only add to the list: without them it still shows.
    const commits = git
      ? window.openfleet.agentd.call("GET", `${code}/commits`).then(asCommitList, () => null)
      : Promise.resolve(null);
    try {
      const changes = asChangeList(await listed);
      if (changes === null) throw new Error("The service sent no changes");
      const branch = await commits;
      if (ticket === latest.current) setRead({ owner, changes, commits: branch, error: null });
    } catch (failure) {
      if (ticket !== latest.current) return;
      const error = problem(failure);
      setRead((last) => ({
        owner,
        changes: last?.owner === owner ? last.changes : null,
        commits: last?.owner === owner ? last.commits : null,
        error,
      }));
    }
  }, [owner, git]);

  const team = chat?.team ?? [];
  const statuses = team.map((agent) => `${agent.id}:${agent.status}`).join(" ");
  useEffect(() => {
    void refresh();
  }, [refresh, statuses, starts, shown]);

  const following = shown && team.some((agent) => agent.status === "running");
  useEffect(() => {
    if (!following) return;
    const timer = setInterval(() => void refresh(), FOLLOW_MS);
    return () => clearInterval(timer);
  }, [following, refresh]);

  const current = read?.owner === owner ? read : null;
  return {
    owner,
    changes: current?.changes ?? null,
    commits: current?.commits ?? null,
    error: current?.error ?? null,
    refresh,
  };
}

/** The changes of each agent of the chat with a worktree of its own, read once when `wanted`
 *  (By agent) and again when the shown agent's are: `shown` (already read) for its own, and
 *  what was last read of each while it is read again. */
export function useEveryOwner(
  chat: OpenChat,
  owner: string,
  shown: ChangeList | null,
  wanted: boolean,
): Map<string, ChangeList | null> {
  const [read, setRead] = useState<Map<string, ChangeList | null>>(new Map());
  const others = chat.owners.filter((id) => id !== owner).join(" ");
  // The shown agent's list is kept too, so that it stays while another agent is picked.
  useEffect(() => {
    if (shown !== null) setRead((last) => new Map(last).set(owner, shown));
  }, [owner, shown]);
  useEffect(() => {
    if (!wanted || others === "") return;
    let current = true;
    void Promise.all(
      others.split(" ").map(async (id) => {
        const path = `/api/agents/${encodeURIComponent(id)}/code/changes`;
        const list = await window.openfleet.agentd.call("GET", path).then(asChangeList, () => null);
        return [id, list] as const;
      }),
    ).then((found) => current && setRead((last) => new Map([...last, ...found])));
    return () => {
      current = false;
    };
  }, [wanted, others, shown]);
  return new Map(
    chat.owners.map((id) => [id, (id === owner ? shown : null) ?? read.get(id) ?? null]),
  );
}
