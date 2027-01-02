// A folder without Git: Source control offers to initialize it in place of its branches, and a
// chat there says what its agents work on.
// Initialize Git is agentd's (`POST /api/projects/<name>/init-git`, core/folders.py): it commits
// the folder's files and makes each chat's copy a worktree on a branch of its own, and the live
// state then says the project has Git, which shows the view.

import { useContext, useState } from "react";

import { ChangesContext } from "../changes/changes";
import { chatPath, problem } from "../chats/api";
import type { OpenChat } from "../chats/open";
import { Button } from "../design/Button";
import { Empty } from "../design/Empty";
import { Icon } from "../design/Icon";
import { useTerm } from "../design/Term";
import { childRepos, type LiveState } from "../tasks/state";
import { gitChanged } from "./changed";

/** A folder without Git has no branches and no pull requests (ADR 0015): its project, or null.
 *  One that holds repositories isn't one (ADR 0019), nor is one that can't be read. */
export const withoutGit = (state: LiveState | null) =>
  state?.projects.find(
    (project) => project.git === false && !project.refused && childRepos(project).length === 0,
  ) ?? null;

/** Whether the system refuses to let cuadrilla read the folder: what it holds is not known. */
export const isRefused = (state: LiveState | null) =>
  state?.projects.some((project) => project.refused) ?? false;

/** Makes the project's folder a repository; `error`: why the service did not. */
function useInitialize(project: string | null) {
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
      setError(problem(failed));
    } finally {
      setBusy(false);
      gitChanged();
    }
  };
  return { busy, error, initialize: () => void initialize() };
}

/** Beside the sidebar, where the branches would be. */
export function NoGit({ project }: { project: string | null }) {
  const { busy, error, initialize } = useInitialize(project);
  return (
    <Empty
      icon="source"
      error={error}
      action={
        <Button variant="primary" disabled={busy || project === null} onClick={initialize}>
          {busy ? "Initializing…" : "Initialize Git"}
        </Button>
      }
    >
      Branches, changes and pull requests show here once this folder has Git.
    </Empty>
  );
}

/** The same place in a folder the system does not let cuadrilla read: never "no Git". */
export function Refused() {
  return (
    <Empty
      icon="source"
      failed
      action={
        <Button variant="primary" onClick={() => void window.openfleet.folder.openPrivacy()}>
          Open Privacy & Security
        </Button>
      }
    >
      cuadrilla can't read this folder. Allow it under Files and Folders in System Settings ›
      Privacy & Security, then open cuadrilla again.
    </Empty>
  );
}

/** Over a chat's conversation in such a folder: what its agents work on, and the two ways on.
 *  Applying asks first when it would overwrite what changed in the folder meanwhile. */
export function NoGitBanner({ chat }: { chat: OpenChat }) {
  const git = useInitialize(chat.project);
  const changes = useContext(ChangesContext);
  const term = useTerm("apply to folder");
  const [applying, setApplying] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const apply = async (confirm: boolean) => {
    setApplying(true);
    setAsking(null);
    setError(null);
    try {
      const reply = (await window.openfleet.agentd.call(
        "POST",
        `${chatPath(chat.project, chat.id)}/apply`,
        { confirm },
      )) as { confirm?: string; too_large?: string[] } | null;
      if (reply?.confirm !== undefined) setAsking(reply.confirm);
      const large = reply?.too_large ?? [];
      if (large.length > 0) setError(`Too large to apply: ${large.join(", ")}.`);
      await changes?.refresh();
    } catch (failed) {
      setError(problem(failed));
    } finally {
      setApplying(false);
    }
  };

  const failed = error ?? git.error;
  return (
    <section className="no-git" aria-label="Folder without Git">
      <Icon name="folder" size="sm" />
      <div>
        <p>
          <strong>This folder isn't a Git repository.</strong> Agents work on a copy of it, and
          cuadrilla snapshots files before each change, so you can review and undo. No branches or
          pull requests.
        </p>
        {failed !== null && asking === null && (
          <p className="error" role="alert">
            {failed}
          </p>
        )}
        {asking !== null && (
          <p className="no-git-ask" role="alert">
            {asking}
          </p>
        )}
      </div>
      {asking !== null ? (
        <>
          <Button onClick={() => setAsking(null)}>Cancel</Button>
          <Button variant="primary" disabled={applying} onClick={() => void apply(true)}>
            Overwrite
          </Button>
        </>
      ) : (
        <>
          <Button disabled={git.busy} onClick={git.initialize}>
            {git.busy ? "Initializing…" : "Initialize Git"}
          </Button>
          <Button
            {...term.props}
            variant="primary"
            disabled={applying || (changes?.changes?.files.length ?? 0) === 0}
            onClick={() => void apply(false)}
          >
            Apply to folder
          </Button>
          {term.tip}
        </>
      )}
    </section>
  );
}
