// What the view's buttons run in a repository, and how the last one failed. The runs are the
// view's, not a repository's own part of it, so that one goes on after you pick another
// repository, and its error waits for you there.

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

/** Runs one in a repository ("": the folder's own); whether it worked. */
export type RunIn = (repo: string, doing: Doing, work: () => Promise<SyncResult>) => Promise<boolean>;

export const failure = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function useRuns(): [Partial<Record<string, Run>>, RunIn] {
  const [runs, setRuns] = useState<Partial<Record<string, Run>>>({});
  const run: RunIn = async (repo, doing, work) => {
    const set = (now: Run) => setRuns((all) => ({ ...all, [repo]: now }));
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
