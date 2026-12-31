// What the commit view of your checkout works out from what was read of each repository: which are
// in the commit, what is left to push and where a push goes.

import type { Change, SourceState } from "../../main/source";
import { count } from "./Section";

/** A repository of your checkout. `repo`: its name, in a folder that holds several. */
export interface Mine {
  repo?: string;
  source: SourceState;
}

export const stagedOf = (changes: readonly Change[]) => changes.filter((change) => change.staged !== null);

/** Whether a file is in the commit: all of it, some of it, or none. */
export function tickOf({ staged, unstaged }: Change): "all" | "some" | "none" {
  if (staged === null) return "none";
  return unstaged === null ? "all" : "some";
}

/** What can be staged of them: not a file in conflict, which is resolved first. */
export const stageable = (changes: readonly Change[]) =>
  changes.filter(({ unstaged }) => unstaged !== null && unstaged !== "conflicted").map(({ path }) => path);

/** Where a push of the branch goes (`origin/main`); null: no branch, no remote, or several to
 *  choose from. */
export function pushTarget({ branch, upstream, remotes }: SourceState): string | null {
  if (branch === null) return null;
  if (upstream !== null) return upstream;
  const remote = remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0] : null;
  return remote === null ? null : `${remote}/${branch}`;
}

/** What the repository has to push besides the next commit, in words; null: nothing. */
export function toPush(source: SourceState): string | null {
  const target = pushTarget(source);
  if (target === null || source.head === null) return null;
  if (source.upstream === null) return `${source.branch} isn't on ${target.split("/")[0]} yet`;
  // No count: its upstream is gone from the remote, and a push makes it again.
  if (source.ahead === null) return `${target} is gone from the remote`;
  return source.ahead > 0 ? `↑${count(source.ahead, "commit")} not pushed to ${target}` : null;
}

/** `2 files in frontend`, `3 files in 2 repositories`. */
export function tally(mine: readonly Mine[]): string {
  const files = mine.reduce((sum, { source }) => sum + stagedOf(source.changes).length, 0);
  if (files === 0) return "No file ticked";
  const [first] = mine;
  if (mine.length > 1) return `${count(files, "file")} in ${mine.length} repositories`;
  return first.repo === undefined ? count(files, "file") : `${count(files, "file")} in ${first.repo}`;
}

/** The base to start from for a pull request, among the remote's branches: `next` where there is
 *  one, as for a chat's. */
export function likelyBase(bases: readonly string[]): string {
  return ["next", "main", "master"].find((name) => bases.includes(name)) ?? bases[0] ?? "";
}
