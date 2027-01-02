// Which env files a chat's copy of your repos gets (ADR 0044), as the service keeps it for the project
// (`/api/projects/<name>/env-files`) and for one chat (`…/chats/<id>/env-files`). Paths and counts
// only: no value of them ever comes here.

import { useCallback, useEffect, useRef, useState } from "react";

import { chatPath, problem } from "../chats/api";
import type { MenuItem } from "../design/Menu";

export type EnvMode = "mine" | "own" | "lead";

export interface RepoEnv {
  /** "" for the folder itself. */
  repo: string;
  name: string;
  mode: EnvMode;
  /** Yours that Git ignores, and whether a new copy gets them. */
  files: { path: string; values: number; chosen: boolean }[];
  /** What its own start from, "" for nothing, and what was found for it. */
  start: string;
  starts: string[];
}

/** What a chat's copy of one repository has. */
export interface ChatEnv {
  repo: string;
  name: string;
  mode: "mine" | "own";
  /** Who picked it for this chat; null: the project's settings say so. */
  by: "lead" | "owner" | null;
  why: string;
  /** Whether there is a file for its own to start from. */
  own: boolean;
  files: string[];
  /** Those it didn't get, and why. */
  left: Record<string, string>;
  /** Yours that changed since they were copied. */
  outdated: string[];
  /** Those that an agent changed in the copy. */
  edited: string[];
}

const reposOf = <T>(raw: unknown): T[] | null => {
  const repos = (raw as { repos?: unknown } | null)?.repos;
  return Array.isArray(repos) ? (repos as T[]) : null;
};

const CHANGED = "env-files-changed";

/** What the project's new copies get, and how to change it for one repository; null: not read yet, or
 *  an older service. */
export function useProjectEnv(project: string, starts: number) {
  const path = `/api/projects/${encodeURIComponent(project)}/env-files`;
  const [repos, setRepos] = useState<RepoEnv[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The last call: an answer to one before it is out of date. */
  const latest = useRef(0);
  /** Changes go one after the other, and nothing is read until the last is kept. */
  const keeping = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const take = useCallback(async (call: Promise<unknown>) => {
    const ticket = ++latest.current;
    try {
      const next = reposOf<RepoEnv>(await call);
      if (ticket === latest.current) setRepos(next);
    } catch {
      // An older service has none; else the last ones stay.
    }
  }, []);

  useEffect(() => {
    const read = () => {
      if (keeping.current === 0) void take(window.openfleet.agentd.call("GET", path));
    };
    read();
    window.addEventListener("focus", read); // the files may have changed
    return () => {
      latest.current += 1;
      window.removeEventListener("focus", read);
    };
  }, [path, starts, take]);

  /** Shown at once, so that a second click builds on the first; taken back when it is refused. */
  const change = async (repo: string, what: Partial<{ mode: EnvMode; files: string[]; start: string }>) => {
    const { files, ...rest } = what;
    const before = repos;
    setRepos(
      (now) =>
        now?.map((each) =>
          each.repo !== repo
            ? each
            : {
                ...each,
                ...rest,
                files: files
                  ? each.files.map((file) => ({ ...file, chosen: files.includes(file.path) }))
                  : each.files,
              },
        ) ?? null,
    );
    const ticket = ++latest.current;
    keeping.current += 1;
    const call = queue.current.then(() => window.openfleet.agentd.call("POST", path, { repo, ...what }));
    queue.current = call.catch(() => {});
    try {
      const next = reposOf<RepoEnv>(await call);
      if (ticket !== latest.current) return;
      setRepos(next);
      setError(null);
    } catch (failure) {
      if (ticket !== latest.current) return;
      setRepos(before);
      setError(problem(failure));
    } finally {
      keeping.current -= 1;
    }
  };
  return { repos, error, change };
}

const WATCH_MS = 5000;

/** What the chat's copies have. Read again when `turn` changes and, with `watch`, every few seconds: its
 *  lead may pick while it works. */
export function useChatEnv(project: string, chat: string, turn: unknown, watch = false) {
  const path = `${chatPath(project, chat)}/env-files`;
  const [read, setRead] = useState<{ path: string; repos: ChatEnv[] } | null>(null);
  /** The last read: one before it may say what was there before a switch. */
  const latest = useRef(0);
  const load = useCallback(() => {
    const ticket = ++latest.current;
    return window.openfleet.agentd.call("GET", path).then(
      (raw) => {
        if (ticket === latest.current) setRead({ path, repos: reposOf<ChatEnv>(raw) ?? [] });
      },
      () => {}, // an older service has none; else the last ones stay
    );
  }, [path]);
  useEffect(() => {
    const again = () => void load();
    again();
    window.addEventListener("focus", again);
    window.addEventListener(CHANGED, again);
    const timer = watch ? setInterval(again, WATCH_MS) : undefined;
    return () => {
      window.removeEventListener("focus", again);
      window.removeEventListener(CHANGED, again);
      clearInterval(timer);
    };
  }, [load, turn, watch]);

  const give = async (repo: string, mode: "mine" | "own") => {
    await window.openfleet.agentd.call("POST", path, { repo, mode });
    window.dispatchEvent(new Event(CHANGED));
  };
  return { repos: read?.path === path ? read.repos : [], give };
}

/** In the chat's menu: the other env file, for each repository that has one to give. */
export function envItems(
  repos: readonly ChatEnv[],
  give: (repo: string, mode: "mine" | "own") => void,
): MenuItem[] {
  return repos
    .filter((each) => each.mode === "own" || each.own)
    .map((each) => {
      const where = repos.length > 1 ? ` in ${each.name}` : "";
      return each.mode === "own"
        ? [`Use my env file${where}`, () => give(each.repo, "mine")]
        : [`Give it its own env file${where}`, () => give(each.repo, "own")];
    });
}
