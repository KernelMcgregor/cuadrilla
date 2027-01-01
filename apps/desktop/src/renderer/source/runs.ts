// What the view's buttons run in a repository, or in a chat's worktree of it, and how the last one
// failed. The runs are the view's, not a section's own, so that one goes on after you fold its
// section, and its error waits for you there.

import { useState } from "react";

import type { SyncAction, SyncResult } from "../../main/source";
import { gitChanged } from "./changed";

/** What runs: Fetch, Pull, Push, Add remote, something done to the changes or a branch, Stash, or
 *  something done to the stashes there are. */
export type Doing = SyncAction | "remote" | "changes" | "commit" | "branch" | "stash" | "stashes";

export interface Run {
  busy: Doing | null;
  /** Why the last one failed, and which it was: it shows by its own buttons. */
  failed: { doing: Doing; error: string } | null;
}

export const IDLE: Run = { busy: null, failed: null };

/** Where changes are: in your checkout, or with a chat's id in that chat's worktree. */
export interface Place {
  /** The repository's name, in a folder that holds several. */
  repo?: string;
  chat?: string;
}

/** What the place's run is kept under. A repository of your checkout has its name alone. */
export const placeKey = ({ repo = "", chat }: Place): string =>
  chat === undefined ? repo : `${chat}\n${repo}`;

/** The place as the last arguments of a call to the main process. */
export const at = ({ repo, chat }: Place): [repo?: string, chat?: string] =>
  chat === undefined ? [repo] : [repo, chat];

/** Runs one in a place (`placeKey`); whether it worked. */
export type RunIn = (key: string, doing: Doing, work: () => Promise<SyncResult>) => Promise<boolean>;

export const failure = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function useRuns(): [Partial<Record<string, Run>>, RunIn] {
  const [runs, setRuns] = useState<Partial<Record<string, Run>>>({});
  const run: RunIn = async (key, doing, work) => {
    const set = (now: Run) => setRuns((all) => ({ ...all, [key]: now }));
    set({ busy: doing, failed: null });
    const result = await work().catch(
      (error: unknown): SyncResult => ({ ok: false, error: failure(error) }),
    );
    set({ busy: null, failed: result.ok ? null : { doing, error: result.error } });
    gitChanged();
    return result.ok;
  };
  return [runs, run];
}
