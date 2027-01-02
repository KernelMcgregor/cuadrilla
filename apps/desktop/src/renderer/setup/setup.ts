// What makes a chat's copy of your repos ready to run (ADR 0043): the command per repository, as the
// service keeps it (`/api/projects/<name>/setup`), and how it went in a chat (`…/chats/<id>/setup`).

import { useCallback, useEffect, useRef, useState } from "react";

import { problem } from "../chats/api";

export interface RepoSetup {
  /** "" for a project that is one repository. */
  repo: string;
  name: string;
  /** "" for none. */
  command: string;
  /** You chose it: until then it is what was found, and doesn't run. */
  confirmed: boolean;
  found: string;
  /** The files it was found in. */
  found_in: string[];
}

/** How setting up the chat's copy of one repository went. */
export interface Setup {
  repo: string;
  name: string;
  command: string;
  /** running, ready, failed, skipped, stopped (the next turn starts it over) or again (so it does, as
   *  you asked). */
  state: string;
  seconds: number | null;
  why: string | null;
  /** The last lines of one that failed. */
  tail: string;
}

const isObject = (raw: unknown): raw is Record<string, unknown> =>
  typeof raw === "object" && raw !== null;

function asRepos(raw: unknown): RepoSetup[] | null {
  return isObject(raw) && Array.isArray(raw.repos) ? (raw.repos as RepoSetup[]) : null;
}

/** The setups of a chat, and the turn that the last of them ran before; null: none ran, or an older
 *  service. */
export function asSetups(raw: unknown): { setups: Setup[]; run: number | null } | null {
  const setups = isObject(raw) && Array.isArray(raw.repos) ? (raw.repos as Setup[]) : [];
  if (!isObject(raw) || setups.length === 0) return null;
  return { setups, run: typeof raw.run === "number" ? raw.run : null };
}

const pathOf = (project: string) => `/api/projects/${encodeURIComponent(project)}/setup`;

/** What sets up the project's copies, and how to keep another command for one: null finds it again. */
export function useProjectSetup(project: string, starts: number) {
  const [repos, setRepos] = useState<RepoSetup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The last call: an answer to one before it is out of date. */
  const latest = useRef(0);
  const keeping = useRef(false);

  /** Whether it came through: false when it was refused. */
  const take = useCallback(async (call: Promise<unknown>): Promise<boolean> => {
    const ticket = ++latest.current;
    try {
      const next = asRepos(await call);
      if (ticket === latest.current) {
        setRepos(next);
        setError(null);
      }
      return true;
    } catch (failure) {
      if (ticket === latest.current) setError(problem(failure));
      return false;
    }
  }, []);

  useEffect(() => {
    const read = () => {
      // What is being kept answers for itself.
      if (!keeping.current) void take(window.openfleet.agentd.call("GET", pathOf(project)));
    };
    read();
    // Another window may have changed it, or the files.
    window.addEventListener("focus", read);
    return () => {
      latest.current += 1;
      window.removeEventListener("focus", read);
    };
  }, [project, starts, take]);

  const keep = async (repo: string, command: string | null) => {
    keeping.current = true;
    const kept = await take(window.openfleet.agentd.call("POST", pathOf(project), { repo, command }));
    keeping.current = false;
    return kept;
  };
  return { repos, error, keep };
}

/** "11 s", "2 min 5 s". */
export function took(seconds: number | null): string {
  if (seconds === null) return "";
  const whole = Math.max(1, Math.round(seconds));
  if (whole < 60) return `${whole} s`;
  const rest = whole % 60;
  return `${Math.floor(whole / 60)} min${rest > 0 ? ` ${rest} s` : ""}`;
}

const WATCH_MS = 2000;

/** How setting up the chat's copies went, read again with each live state and, while one runs, every
 *  few seconds; `setups` null: none ran. */
export function useChatSetup(path: string, state: unknown, starts: number) {
  const [read, setRead] = useState<ReturnType<typeof asSetups>>(null);
  const [asked, setAsked] = useState(0);
  const again = useCallback(() => setAsked((n) => n + 1), []);
  useEffect(() => {
    let current = true;
    window.openfleet.agentd.call("GET", path).then(
      (raw) => current && setRead(asSetups(raw)),
      () => {}, // an older service has none; else the last one stays
    );
    return () => {
      current = false;
    };
  }, [path, state, starts, asked]);
  const setups = read?.setups ?? null;
  const runs = setups?.some((each) => each.state === "running") ?? false;
  useEffect(() => {
    if (!runs) return;
    const timer = setInterval(again, WATCH_MS);
    return () => clearInterval(timer);
  }, [runs, again]);
  return { setups, run: read?.run ?? null, again };
}
