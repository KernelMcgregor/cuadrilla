// The commit another view asked the graph to open, until the graph has it, and which of an agent's
// repositories a commit is in.

import { useSyncExternalStore } from "react";

export interface AskedCommit {
  /** Whole or short, as an agent wrote it. */
  hash: string;
  /** In a folder of several repositories; undefined: the folder's own. */
  repo?: string;
}

let asked: AskedCommit | null = null;
const listeners = new Set<() => void>();

export function askCommit(commit: AskedCommit | null): void {
  asked = commit;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useAskedCommit = (): AskedCommit | null => useSyncExternalStore(subscribe, () => asked);

export const findCommit = <T extends { hash: string }>(
  commits: readonly T[],
  hash: string,
): T | undefined => commits.find((each) => each.hash.startsWith(hash.toLowerCase()));

/** The one of the repositories whose graph has the commit; the first when none has. */
export async function repoOfCommit(
  project: string,
  hash: string,
  repos: readonly string[],
): Promise<string | undefined> {
  if (repos.length < 2) return repos[0];
  const has = await Promise.all(
    repos.map((repo) =>
      window.openfleet.git.graph(project, repo).then(
        ({ commits }) => findCommit(commits, hash) !== undefined,
        () => false,
      ),
    ),
  );
  return repos[Math.max(0, has.indexOf(true))];
}
