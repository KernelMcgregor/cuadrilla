// Source control in a folder without Git: one screen that offers to initialize it, not an error.
// Initialize Git is agentd's (`POST /api/projects/<name>/init-git`, core/folders.py): it commits
// the folder's files and makes each chat's copy a worktree on a branch of its own, and the live
// state then says the project has Git, which shows the view.

import { useState } from "react";

import { Button } from "../design/Button";
import { childRepos, type LiveState } from "../tasks/state";
import { gitChanged } from "./changed";

/** A folder without Git has no branches and no pull requests (ADR 0015): its project, or null.
 *  One that holds repositories isn't one (ADR 0019). */
export const withoutGit = (state: LiveState | null) =>
  state?.projects.find(
    (project) => project.git === false && childRepos(project).length === 0,
  ) ?? null;

export function NoGit({ project }: { project: string | null }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const initialize = async () => {
    if (project === null) return;
    setBusy(true);
    setError(null);
    try {
      await window.openfleet.agentd.call(
        "POST",
        `/api/projects/${encodeURIComponent(project)}/init-git`,
      );
    } catch (failed) {
      setError(failed instanceof Error ? failed.message : String(failed));
    } finally {
      setBusy(false);
      gitChanged();
    }
  };

  return (
    <div className="source-none">
      <p>This folder has no Git, so it has no branches, commits or pull requests to show.</p>
      <p className="placeholder">
        Initialize Git makes it a repository and commits its files. Each chat's copy becomes a
        worktree on a branch of its own.
      </p>
      <div className="source-actions">
        <Button variant="primary" disabled={busy || project === null} onClick={initialize}>
          {busy ? "Initializing…" : "Initialize Git"}
        </Button>
      </div>
      {error !== null && (
        <p className="source-said error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
