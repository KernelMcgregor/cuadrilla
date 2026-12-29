// What is not committed in the chat's worktree, to choose from and commit (core/commit_files.py in
// services/agentd): per repository its files, each whole or by hunks. Everything is ticked but a new
// file whose name says that it holds a secret. What you untick stays so, also once the rest is
// committed: a hunk is known by its changed lines, not by its number, which a commit moves.

import { useCallback, useEffect, useRef, useState } from "react";

import { FOLLOW_MS, problem } from "../chats/api";
import { useDraft } from "../layout/drafts";
import { asChangeList, type ChangedFile, type ChangeList } from "./changes";

export interface UncommittedFile extends ChangedFile {
  /** Its state on disk: a commit names the one you saw, and is refused when it is another now. */
  version: string;
  /** A new file whose name says that it holds a secret. */
  secret: boolean;
}

export interface UncommittedRepo {
  /** Null: the project is one repository. */
  name: string | null;
  files: UncommittedFile[];
  truncated: boolean;
}

export interface UncommittedList {
  /** A commit's message, drafted from the chat. */
  message: string;
  /** Those with something to commit; without files when the list was full before it. */
  repos: UncommittedRepo[];
}

export interface Hunk {
  header: string;
  /** Each with its mark in front. */
  lines: string[];
}

export interface FileHunks {
  version: string;
  binary: boolean;
  tooLarge: boolean;
  truncated: boolean;
  /** Some of them can be committed without the others. */
  splits: boolean;
  hunks: Hunk[];
}

type Raw = Record<string, unknown>;
const objects = (raw: unknown): Raw[] =>
  Array.isArray(raw) ? raw.filter((each) => typeof each === "object" && each !== null) : [];

export function asUncommitted(raw: unknown): UncommittedList | null {
  const list = raw as Raw | null;
  if (typeof list !== "object" || list === null || !Array.isArray(list.repos)) return null;
  const repos = objects(list.repos).map((repo) => {
    const about = new Map(objects(repo.files).map((file) => [file.path, file]));
    return {
      name: typeof repo.name === "string" ? repo.name : null,
      files: (asChangeList(repo)?.files ?? []).map((file) => ({
        ...file,
        version: String(about.get(file.path)?.version ?? ""),
        secret: about.get(file.path)?.secret === true,
      })),
      truncated: repo.truncated === true,
    };
  });
  return {
    message: typeof list.message === "string" ? list.message : "",
    repos: repos.filter((repo) => repo.files.length > 0 || repo.truncated),
  };
}

export function asHunks(raw: unknown): FileHunks | null {
  const read = raw as Raw | null;
  if (typeof read !== "object" || read === null || !Array.isArray(read.hunks)) return null;
  return {
    version: String(read.version ?? ""),
    binary: read.binary === true,
    tooLarge: read.too_large === true,
    truncated: read.truncated === true,
    splits: read.splits === true,
    hunks: objects(read.hunks).map((hunk) => ({
      header: String(hunk.header ?? ""),
      lines: Array.isArray(hunk.lines) ? hunk.lines.map(String) : [],
    })),
  };
}

/** What names each hunk: the lines it changes, and which of the hunks with those lines it is. */
export function hunkKeys(hunks: readonly Hunk[]): string[] {
  const seen = new Map<string, number>();
  return hunks.map(({ lines }) => {
    const changed = lines.filter((line) => /^[+-]/.test(line)).join("\n");
    const nth = seen.get(changed) ?? 0;
    seen.set(changed, nth + 1);
    return `${nth}\n${changed}`;
  });
}

/** What was ticked of a file: all of it, none, or all but the hunks with these keys. */
export type Pick = boolean | string[];

/** Of a file: whether each of its hunks is ticked, and it. `ticks` is empty while they are not read. */
export function ticked(
  file: UncommittedFile,
  pick: Pick | undefined,
  read: FileHunks | undefined,
): { file: "all" | "some" | "none"; ticks: boolean[] } {
  const chosen = pick ?? !file.secret;
  const keys = hunkKeys(read?.hunks ?? []);
  if (typeof chosen === "boolean") {
    return { file: chosen ? "all" : "none", ticks: keys.map(() => chosen) };
  }
  if (read === undefined) return { file: "some", ticks: [] };
  const ticks = keys.map((key) => !chosen.includes(key));
  if (ticks.every(Boolean)) return { file: "all", ticks };
  // One that can no longer be split is left whole rather than taken whole.
  if (!read.splits || !ticks.includes(true)) return { file: "none", ticks: ticks.map(() => false) };
  return { file: "some", ticks };
}

/** The pick once the hunk `index` is ticked or unticked. */
export function togglingHunk(ticks: readonly boolean[], read: FileHunks, index: number): Pick {
  if (!read.splits) return !ticks[index];
  const next = ticks.map((on, each) => (each === index ? !on : on));
  if (next.every(Boolean)) return true;
  if (!next.includes(true)) return false;
  return hunkKeys(read.hunks).filter((_, each) => !next[each]);
}

export interface Message {
  subject: string;
  body: string;
}

export const splitMessage = (message: string): Message => {
  const [subject = "", ...rest] = message.trim().split("\n");
  return { subject, body: rest.join("\n").trim() };
};

export interface Uncommitted {
  /** Null until it is read, and while it is not `wanted`. */
  list: UncommittedList | null;
  /** It is being read for the first time. */
  reading: boolean;
  /** Why it could not be read. */
  unread: string | null;
  hunksOf(path: string): { read?: FileHunks; error?: string };
  ticksOf(file: UncommittedFile): ReturnType<typeof ticked>;
  toggle(file: UncommittedFile): void;
  toggleHunk(file: UncommittedFile, index: number): void;
  message: Message;
  setMessage(message: Message): void;
  /** Whether something is ticked, its hunks are read and it has a message. */
  ready: boolean;
  busy: boolean;
  /** Why the last commit was not made. */
  error: string | null;
  commit(): void;
}

interface Found {
  owner: string;
  list: UncommittedList | null;
  error: string | null;
}

const same = (a: UncommittedList | null, b: UncommittedList | null) =>
  JSON.stringify(a) === JSON.stringify(b);

interface ReadHunks {
  owner: string;
  /** The list they were read for. */
  of: UncommittedList;
  read?: FileHunks;
  error?: string;
}

/** `shown`: the file whose hunks are on screen, given the list. `changes`: it is read again each
 *  time these are; `refresh` reads both. `only`: the repository to choose from and commit in; null:
 *  every one. */
export function useUncommitted(
  owner: string,
  wanted: boolean,
  changes: ChangeList | null,
  picked: string | null,
  refresh: () => Promise<void>,
  only: string | null = null,
): Uncommitted {
  const code = `/api/agents/${encodeURIComponent(owner)}/code`;
  const [found, setFound] = useState<Found | null>(null);
  useEffect(() => {
    if (!wanted || changes === null) return;
    let current = true;
    window.openfleet.agentd
      .call("GET", `${code}/uncommitted`)
      .then((raw) => {
        const list = asUncommitted(raw);
        if (list === null) throw new Error("The service did not say what is not committed");
        // The same list stays the same object: its hunks are not read again.
        const kept = (last: Found | null) =>
          last?.owner === owner && same(last.list, list) ? last.list : list;
        if (current) setFound((last) => ({ owner, list: kept(last), error: null }));
      })
      .catch((failure) => current && setFound({ owner, list: null, error: problem(failure) }));
    return () => {
      current = false;
    };
  }, [code, owner, wanted, changes]);
  const own = wanted && found?.owner === owner ? found : null;
  const list = own?.list ?? null;
  const repos = list?.repos.filter((repo) => only === null || repo.name === only) ?? [];
  const files = repos.flatMap((repo) => repo.files);

  // Nothing says when the service commits a turn's work, just after the turn, or when you change a
  // file yourself: while the tab shows a chat at rest, it is asked for again. So are hunks that
  // could not be read.
  const working = useRef(false);
  const failed = useRef(false);
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (list === null) return;
    let current = true;
    const timer = setInterval(() => {
      if (working.current || document.hidden) return;
      if (failed.current) setAgain((count) => count + 1);
      window.openfleet.agentd
        .call("GET", `${code}/uncommitted`)
        .then((raw) => {
          const now = asUncommitted(raw);
          if (current && !working.current && now !== null && !same(now, list)) void refresh();
        })
        .catch(() => {}); // the next read of the changes says why
    }, FOLLOW_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [list, code, refresh]);

  const [picks, setPicks] = useDraft<Record<string, Pick>>(`commit-picks:${owner}`, {});
  const [written, setWritten] = useDraft<Message | null>(`commit-message:${owner}`, null);

  // The hunks of the file on screen, and of each that is not taken whole.
  const [hunks, setHunks] = useState<ReadonlyMap<string, ReadHunks>>(new Map());
  const shown = files.find((file) => file.path === picked)?.path ?? files[0]?.path;
  const needed = files
    .map((file) => file.path)
    .filter((path) => path === shown || Array.isArray(picks[path]));
  const asked = useRef<{ of: UncommittedList | null; paths: Set<string> }>({
    of: null,
    paths: new Set(),
  });
  useEffect(() => {
    if (list === null) return;
    if (asked.current.of !== list) asked.current = { of: list, paths: new Set() };
    failed.current = false;
    for (const path of needed) {
      if (asked.current.paths.has(path)) continue;
      asked.current.paths.add(path);
      const keep = (read: Omit<ReadHunks, "of" | "owner">) => {
        if (asked.current.of !== list) return;
        setHunks((last) => new Map(last).set(path, { owner, of: list, ...read }));
      };
      window.openfleet.agentd
        .call("GET", `${code}/uncommitted/patch?${new URLSearchParams({ path })}`)
        .then((raw) => {
          const read = asHunks(raw);
          if (read === null) throw new Error("The service sent no changes of this file");
          keep({ read });
        })
        .catch((failure) => {
          keep({ error: problem(failure) });
          if (asked.current.of !== list) return;
          asked.current.paths.delete(path);
          failed.current = true;
        });
    }
  }, [list, needed.join("\0"), code, owner, again]);
  // Another agent's worktree may have a file of the same path.
  const hunksAt = (path: string) => {
    const read = hunks.get(path);
    return read?.owner === owner ? read : undefined;
  };

  const ticksOf = (file: UncommittedFile) => ticked(file, picks[file.path], hunksAt(file.path)?.read);
  const message = written ?? splitMessage(list?.message ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fresh = needed.every((path) => {
    const read = hunksAt(path);
    return read?.of === list && (read.read !== undefined || !Array.isArray(picks[path]));
  });
  const any = files.some((file) => ticksOf(file).file !== "none");

  async function commit() {
    if (working.current || list === null) return;
    working.current = true;
    setBusy(true);
    setError(null);
    const { subject, body } = message;
    const text = [subject.trim(), body.trim()].filter(Boolean).join("\n\n");
    let at: string | null = null;
    try {
      for (const repo of repos) {
        const chosen = repo.files.flatMap((file) => {
          const { file: how, ticks } = ticksOf(file);
          if (how === "none") return [];
          // The version you saw: that of the hunks, when they were read for this list.
          const seen = hunksAt(file.path);
          const version = (seen?.of === list && seen.read?.version) || file.version;
          const some = ticks.flatMap((on, index) => (on ? [index] : []));
          return [{ path: file.path, version, ...(how === "some" && { hunks: some }) }];
        });
        if (chosen.length === 0) continue;
        at = repo.name;
        await window.openfleet.agentd.call("POST", `${code}/commit`, { message: text, files: chosen });
        // What was taken whole is done with: a later file there starts as any other.
        const whole = new Set(chosen.filter((each) => !("hunks" in each)).map((each) => each.path));
        setPicks((last) => Object.fromEntries(Object.entries(last).filter(([path]) => !whole.has(path))));
      }
      setWritten(null);
    } catch (failure) {
      setError(at === null ? problem(failure) : `${at}: ${problem(failure)}`);
    } finally {
      // Also after a refusal: what changed since shows, and what was committed goes.
      await refresh();
      working.current = false;
      setBusy(false);
    }
  }

  const toggle = useCallback(
    (path: string, pick: Pick) => setPicks((last) => ({ ...last, [path]: pick })),
    [setPicks],
  );
  return {
    list: list && { ...list, repos },
    reading: wanted && own === null,
    unread: own?.error ?? null,
    hunksOf: (path) => hunksAt(path) ?? {},
    ticksOf,
    toggle: (file) => toggle(file.path, ticksOf(file).file !== "all"),
    toggleHunk: (file, index) => {
      const read = hunksAt(file.path)?.read;
      if (read) toggle(file.path, togglingHunk(ticksOf(file).ticks, read, index));
    },
    message,
    setMessage: setWritten,
    ready: any && fresh && message.subject.trim() !== "",
    busy,
    error,
    commit: () => void commit(),
  };
}
