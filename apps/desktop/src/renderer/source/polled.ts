// A read of the folder's Git for a view: made at first, when an agent's branch or status changes
// or the folder's repositories do, after a Fetch, Pull or Push, when the window comes to the front, and every HEAD_MS. What is
// shown stays when a later read fails.

import { useEffect, useRef, useState } from "react";

import type { BranchChecks } from "../../main/forge";
import { HEAD_MS } from "../layout/useHead";
import type { LiveState } from "../tasks/state";
import { useGitChanges } from "./changed";

/** The last answer; undefined until the first. The hook's user must be keyed by what it reads.
 *  `about`: read again too when this changes. */
export function usePolled<T>(
  state: LiveState | null,
  read: () => Promise<T>,
  about = "",
): T | undefined {
  const [answer, setAnswer] = useState<{ value: T }>();
  const reader = useRef(read);
  reader.current = read;
  const agents = state?.projects.flatMap((project) => project.agents) ?? [];
  const repos = state?.projects.flatMap((project) => project.repos ?? []) ?? [];
  const key = [
    ...agents.map((agent) => `${agent.id}:${agent.branch}:${agent.status}`),
    ...repos.map((repo) => `${repo.path}:${repo.branch}`),
  ].join("\n");
  const changes = useGitChanges();

  useEffect(() => {
    let latest = 0;
    let gone = false;
    const load = () => {
      const ticket = ++latest;
      reader.current().then(
        (value) => {
          if (!gone && ticket === latest) setAnswer({ value });
        },
        () => {},
      );
    };
    load();
    const timer = setInterval(load, HEAD_MS);
    window.addEventListener("focus", load);
    return () => {
      gone = true;
      clearInterval(timer);
      window.removeEventListener("focus", load);
    };
  }, [key, changes, about]);

  return answer?.value;
}

const NO_CHECKS: BranchChecks = {};

/** The checks of the pushed branches without a pull request, by name; none until they are read. */
export function useBranchChecks(
  state: LiveState | null,
  project: string | null,
  repo?: string,
): BranchChecks {
  const read = usePolled(state, async () => ({
    project,
    checks: project === null ? NO_CHECKS : await window.openfleet.git.branchChecks(project, repo),
  }));
  // Not another project's, picked since.
  return read?.project === project ? read.checks : NO_CHECKS;
}
