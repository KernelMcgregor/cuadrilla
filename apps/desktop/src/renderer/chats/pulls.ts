// The open pull requests of the folder by their branch, for what a chat's row and its review say
// of its own. The main process keeps them for a minute (src/main/forge.ts), so asking is cheap.

import { useEffect, useState } from "react";

import { useChatChanges } from "./api";

const NONE: ReadonlyMap<string, number> = new Map();

/** Each branch's pull request number; empty without a remote, or when they can't be read: the
 *  Pull request tab says why. `key`: read again when it changes. */
export function useBranchPulls(project: string | null, key: string): ReadonlyMap<string, number> {
  const [read, setRead] = useState<{ project: string; pulls: ReadonlyMap<string, number> } | null>(
    null,
  );
  const changes = useChatChanges();
  useEffect(() => {
    if (project === null) return;
    let current = true;
    const ask = () =>
      window.openfleet.git.pulls(project).then(
        (result) => {
          if (!current || !result.ok) return;
          const pulls = new Map(result.pulls.map((pull) => [pull.branch, pull.number]));
          setRead({ project, pulls });
        },
        () => {}, // what is shown stays
      );
    void ask();
    const stop = window.openfleet.git.onPullsChanged(() => void ask());
    return () => {
      current = false;
      stop();
    };
  }, [project, key, changes]);
  return read !== null && read.project === project ? read.pulls : NONE;
}
