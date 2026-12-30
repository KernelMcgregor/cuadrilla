// The line over a repository's changes in Source control while a merge or a rebase is unfinished
// there: what it is, what is left, and the ways to resolve and to abort it.

import { useState } from "react";

import { Button } from "../design/Button";
import { Icon } from "../design/Icon";
import type { Place } from "../source/runs";
import { shortBranch } from "../source/shortBranch";
import { useLiveState } from "../tasks/useLiveState";
import { AbortButton } from "./AbortButton";
import { doing, leftIn, unresolved, usePlaceConflicts } from "./conflicts";

export function Merging({ place, working, onOpen }: { place: Place; working: boolean; onOpen(): void }) {
  const { state } = useLiveState();
  const found = usePlaceConflicts(place, state);
  const [error, setError] = useState<string | null>(null);
  if (!found) return null;
  const all = [found];
  const left = leftIn(all);
  const project = state?.projects[0]?.name ?? null;
  const what = doing(all);
  const stands = left > 0 ? `${left} left` : unresolved(all) > 0 ? "to review" : "all resolved";
  return (
    <div className="source-merging" role="group" aria-label="Conflicts">
      <Icon name="warning" size="sm" />
      <p title={what ?? undefined}>
        {what === null ? "Conflicts" : what.replace(found.state.theirs, shortBranch(found.state.theirs))} · {stands}
      </p>
      <Button onClick={onOpen}>{unresolved(all) > 0 ? "Resolve" : "Finish…"}</Button>
      {what !== null && (
        <AbortButton all={all} project={project} disabled={working} short variant="ghost" onDone={setError} />
      )}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
