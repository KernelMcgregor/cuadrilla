// Settings > Worktrees (docs/design/68): what sets up each chat's own copy of a repository. What was
// found in its files is there to choose or edit, and nothing runs before you choose it.

import { useId, useState, type FormEvent } from "react";

import { Button } from "../design/Button";
import { Icon } from "../design/Icon";
import { useLiveState } from "../tasks/useLiveState";
import { useProjectSetup, type RepoSetup } from "./setup";

export function WorktreeSettings({ project }: { project: string }) {
  const { running, starts } = useLiveState();
  const { repos, error, keep } = useProjectSetup(project, starts);
  const alert = error !== null && (
    <p className="error" role="alert">
      {error}
    </p>
  );
  if (repos === null) return alert || <p className="placeholder">Loading the worktrees…</p>;
  return (
    <div className="worktree-settings">
      {alert}
      <p>
        Each chat works in its own copy of your repos. This makes a new copy ready to run before an
        agent starts.
      </p>
      {repos.length === 0 && (
        <p className="placeholder">This folder has no Git repository, so there is nothing to set up.</p>
      )}
      {repos.map((each) => (
        <Repo key={each.repo} setup={each} disabled={!running} keep={keep} />
      ))}
    </div>
  );
}

function Repo({
  setup,
  disabled,
  keep,
}: {
  setup: RepoSetup;
  disabled: boolean;
  keep(repo: string, command: string | null): Promise<void>;
}) {
  /** What was typed and not chosen yet; null: nothing. */
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const title = useId();
  const line = draft ?? setup.command;
  const chosen = setup.confirmed && line.trim() === setup.command;
  const off = disabled || busy;

  async function choose(command: string | null) {
    setBusy(true);
    await keep(setup.repo, command);
    setDraft(null);
    setBusy(false);
  }

  return (
    <form
      className="worktree-repo"
      aria-labelledby={title}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (!chosen && !off) void choose(line);
      }}
    >
      <h3 id={title}>
        <Icon name="folder" size="sm" /> {setup.name}
      </h3>
      <label>
        <span>Set up with</span>
        <input
          aria-label={`Set up ${setup.name} with`}
          placeholder="Nothing"
          spellCheck={false}
          value={line}
          disabled={off}
          onChange={(event) => setDraft(event.target.value)}
        />
      </label>
      {chosen ? (
        <span className="worktree-chosen">
          <Icon name="check" size="sm" /> You chose this
        </span>
      ) : (
        <Button type="submit" variant="primary" disabled={off}>
          Use this
        </Button>
      )}
      {!setup.confirmed && setup.found !== "" && (
        <p className="worktree-found">
          <Icon name="warning" size="sm" />
          <span>
            Found in {setup.found_in.join(" and ")}. It won’t run until you choose{" "}
            <strong>Use this</strong>.
          </span>
        </p>
      )}
      {chosen && setup.found !== setup.command && setup.found !== "" && (
        <p className="worktree-other">
          {setup.found_in.join(" and ")} {setup.found_in.length > 1 ? "say" : "says"}{" "}
          <code>{setup.found}</code>.{" "}
          <Button variant="link" disabled={off} onClick={() => setDraft(setup.found)}>
            Take that
          </Button>
        </p>
      )}
    </form>
  );
}
