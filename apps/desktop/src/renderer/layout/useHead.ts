// What is checked out in the window's folder, for the top bar and the chat's tabs.

import { useEffect, useState } from "react";

import type { GitHead } from "../../main/git";
import { useGitChanges } from "../source/changed";
import type { LiveState } from "../tasks/state";

/** You commit and push outside the app too, so the branch is also read on a timer. */
export const HEAD_MS = 30_000;

/** The folder's branch, and whether it has a remote: read when an agent's branch or status
 *  changes, which is when commits land, after a Fetch, Pull or Push, when the window comes to the
 *  front, and every HEAD_MS. Null without Git, and until it is first read. */
export function useHead(state: LiveState | null): GitHead | null {
  const [head, setHead] = useState<GitHead | null>(null);
  const agents = state?.projects.flatMap((project) => project.agents) ?? [];
  const key = agents.map((agent) => `${agent.id}:${agent.branch}:${agent.status}`).join("\n");
  const changes = useGitChanges();

  useEffect(() => {
    let latest = 0;
    let gone = false;
    const read = () => {
      const ticket = ++latest;
      window.openfleet.git.head().then(
        (next) => {
          if (!gone && ticket === latest) setHead(next);
        },
        () => {}, // what is shown stays
      );
    };
    read();
    const timer = setInterval(read, HEAD_MS);
    window.addEventListener("focus", read);
    return () => {
      gone = true;
      clearInterval(timer);
      window.removeEventListener("focus", read);
    };
  }, [key, changes]);

  return head;
}
