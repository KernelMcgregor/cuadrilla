// A project's branch flow as the service keeps it (`/api/projects/<name>/branch-flow`,
// core/branch_flow.py in services/agentd): in each repository the branch chats start from and land
// in, and the one releases go into. Every screen that shows it reads it again when it was changed in
// this window, when Git changed, and when the window gets the focus.

import { useCallback, useEffect, useRef, useState } from "react";

import { problem } from "../chats/api";
import { useGitChanges } from "../source/changed";

export interface Choice {
  /** null: the repository has no branch yet. */
  branch: string | null;
  source: "you" | "skill" | "default";
  /** What a skill of the project says otherwise than you; it holds where `source` is `skill`. */
  skill: { skill: string; file: string; line: string; branch: string } | null;
}

export interface RepoFlow {
  /** null: the project's only one. */
  name: string | null;
  work: Choice;
  release: Choice;
  branches: string[];
  /** The work branch it was to have, and doesn't. */
  lacks: string | null;
  /** The commits a release would bring, as last fetched. */
  ahead: number;
  /** Commits of the work branch that aren't pushed, which no release has. */
  unpushed: number;
}

export interface BranchFlow {
  repos: RepoFlow[];
  release_button: boolean;
  prefix: string;
  prefixes: string[];
  /** The release branches agents don't push to. */
  protected: string[];
}

export interface FlowChange {
  repo?: string | null;
  work?: string | null;
  release?: string | null;
  release_button?: boolean;
  prefix?: string;
}

/** What Release did in one repository. */
export interface Released {
  name: string | null;
  work: string;
  release: string;
  commits: number;
  url: string | null;
  number: number | null;
  /** false: it was open already. */
  opened: boolean;
  error: string | null;
}

const asFlow = (raw: unknown): BranchFlow | null => {
  const body = raw as BranchFlow | null;
  return Array.isArray(body?.repos) && Array.isArray(body?.prefixes) ? body : null;
};

const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};
const pathOf = (project: string, what: "branch-flow" | "release") =>
  `/api/projects/${encodeURIComponent(project)}/${what}`;

export async function changeFlow(project: string, change: FlowChange): Promise<void> {
  try {
    await window.openfleet.agentd.call("POST", pathOf(project, "branch-flow"), change);
  } finally {
    changed();
  }
}

/** Whether your branch wins over what the skill at `file` says. */
export async function flowWins(
  project: string,
  dial: "work_branch" | "release_branch",
  file: string,
  on: boolean,
): Promise<void> {
  try {
    await window.openfleet.agentd.call("POST", "/api/automation", {
      project,
      profile_wins: { dial, file, on },
    });
  } finally {
    changed();
  }
}

/** Opens a pull request in each repository with something to release. */
export async function release(project: string): Promise<Released[]> {
  const done = (await window.openfleet.agentd.call("POST", pathOf(project, "release"), {})) as {
    repos: Released[];
  };
  changed();
  return done.repos;
}

/** The project's flow; null until it is read, for no project, and from an older service. It is
 *  read again with each of the service's `starts` (useLiveState). */
export function useBranchFlow(
  project: string | null,
  starts: number,
): { flow: BranchFlow | null; error: string | null } {
  const [kept, setKept] = useState<{ project: string; flow: BranchFlow | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const changes = useGitChanges();
  /** The last read: an answer to one before it is out of date. */
  const latest = useRef(0);

  const read = useCallback(async () => {
    if (project === null) return;
    const ticket = ++latest.current;
    try {
      const flow = asFlow(
        await window.openfleet.agentd.call("GET", pathOf(project, "branch-flow")),
      );
      if (ticket !== latest.current) return;
      setKept({ project, flow });
      setError(null);
    } catch (failure) {
      if (ticket === latest.current) setError(problem(failure));
    }
  }, [project]);

  useEffect(() => {
    const again = () => void read();
    again();
    listeners.add(again);
    window.addEventListener("focus", again);
    return () => {
      latest.current += 1;
      listeners.delete(again);
      window.removeEventListener("focus", again);
    };
  }, [read, starts, changes]);

  return { flow: kept?.project === project ? kept.flow : null, error };
}

/** The repositories where work reaches the release branch by a release. */
export const releasing = (flow: BranchFlow): RepoFlow[] =>
  flow.repos.filter((each) => each.work.branch !== null && each.work.branch !== each.release.branch);

/** Those with something to release now. */
export const toRelease = (flow: BranchFlow): RepoFlow[] =>
  releasing(flow).filter((each) => each.ahead > 0);
