// The top of Source control's sidebar: the branch checked out, which opens the others
// (BranchMenu.tsx), and its upstream, Fetch, Pull and Push, and a remote URL to add when the
// repository has none.

import { useState } from "react";

import type { SourceState, SyncAction } from "../../main/source";
import { Button } from "../design/Button";
import { Field } from "../design/Field";
import type { LiveState } from "../tasks/state";
import { BranchMenu } from "./BranchMenu";
import type { Doing, Run, RunIn } from "./runs";

const DOING: Record<SyncAction, string> = {
  fetch: "Fetching…",
  pull: "Pulling…",
  push: "Pushing…",
};

const SYNCS: readonly Doing[] = ["fetch", "pull", "push", "remote"];

/** `2 commits to push, 1 to pull`. */
function toSync(ahead: number, behind: number): string {
  const commits = (count: number) => (count === 1 ? "1 commit" : `${count} commits`);
  if (ahead > 0 && behind > 0) return `${commits(ahead)} to push, ${behind} to pull`;
  if (ahead > 0) return `${commits(ahead)} to push`;
  if (behind > 0) return `${commits(behind)} to pull`;
  return "Up to date";
}

export function Branch({
  source,
  short,
  state,
  repo,
  run,
  onRun,
  onSync,
  onAddRemote,
}: {
  source: SourceState;
  /** What to push and pull as arrows after the upstream, rather than on a line of its own. */
  short: boolean;
  state: LiveState | null;
  /** The repository's name, in a folder that holds several. */
  repo?: string;
  run: Run;
  onRun: RunIn;
  onSync(action: SyncAction): void;
  onAddRemote(url: string): void;
}) {
  const { busy, failed } = run;
  const { ahead, behind, upstream } = source;
  const noRemote = source.remotes.length === 0;
  const detached = source.branch === null;
  const why = (action: SyncAction): string | undefined => {
    if (noRemote) return "This folder has no remote.";
    if (action === "fetch") return undefined;
    if (detached) return "No branch is checked out.";
    if (action === "pull" && upstream === null) return "This branch isn't on a remote yet.";
    return undefined;
  };
  const button = (action: SyncAction, label: string, count: number | null = null) => {
    const reason = why(action);
    return (
      <Button
        variant={action === "push" && (ahead ?? 1) > 0 && !reason ? "primary" : "secondary"}
        disabled={busy !== null || reason !== undefined}
        title={reason}
        onClick={() => onSync(action)}
      >
        {busy === action ? DOING[action] : count ? `${label} ${count}` : label}
      </Button>
    );
  };
  const arrows = [ahead ? `↑${ahead}` : "", behind ? `↓${behind}` : ""].filter(Boolean).join(" ");

  return (
    <div className="source-branch">
      <div className="source-head">
        <BranchMenu
          text={source.branch ?? `Detached at ${source.head ?? "no commit"}`}
          state={state}
          repo={repo}
          run={run}
          onRun={onRun}
        />
        {upstream !== null ? (
          <span className="upstream">{short && arrows ? `${upstream} · ${arrows}` : upstream}</span>
        ) : (
          !detached && (
            <span className="upstream">{noRemote ? "No remote" : "Not on a remote yet"}</span>
          )
        )}
      </div>
      {!short && ahead !== null && behind !== null && (
        <p className="source-sync">{toSync(ahead, behind)}</p>
      )}
      <div className="source-actions">
        {button("fetch", "Fetch")}
        {button("pull", "Pull", behind)}
        {button("push", upstream === null && !detached && !noRemote ? "Publish" : "Push", ahead)}
      </div>
      {noRemote && <AddRemote busy={busy} onAdd={onAddRemote} />}
      {failed !== null && SYNCS.includes(failed.doing) && (
        <p className="source-error" role="alert">
          {failed.error}
        </p>
      )}
    </div>
  );
}

/** A remote URL for a repository that has none: it becomes origin, and Push publishes to it. */
function AddRemote({ busy, onAdd }: { busy: Doing | null; onAdd(url: string): void }) {
  const [url, setUrl] = useState("");
  return (
    <form
      className="source-remote"
      onSubmit={(event) => {
        event.preventDefault();
        onAdd(url);
      }}
    >
      <Field label="Remote URL">
        <input
          type="text"
          value={url}
          placeholder="https://github.com/my-org/my-app.git"
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setUrl(event.target.value)}
        />
      </Field>
      <Button type="submit" disabled={busy !== null || url.trim() === ""}>
        {busy === "remote" ? "Adding the remote…" : "Add remote"}
      </Button>
    </form>
  );
}
