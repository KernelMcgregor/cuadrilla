// The branch checked out in a repository of your checkout, which opens the others
// (BranchMenu.tsx), with its upstream or what is to push and pull, Publish for one that isn't on a
// remote yet among several repositories, and a remote URL to add when the repository has none.
// SyncBar is the top of Source control's sidebar: Fetch, Pull and Push for all of them at once.

import { useState } from "react";

import type { SourceState, SyncAction } from "../../main/source";
import { Button } from "../design/Button";
import { Field } from "../design/Field";
import type { LiveState } from "../tasks/state";
import { BranchMenu } from "./BranchMenu";
import { type Doing, IDLE, type Run, type RunIn } from "./runs";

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

/** A repository of your checkout as it was last read. */
export interface Yours {
  /** Its name, in a folder that holds several. */
  repo?: string;
  source: SourceState;
}

const isNew = ({ source }: Yours) =>
  source.branch !== null && source.upstream === null && source.remotes.length > 0;

/** Why the repository has nothing to do for the action, or null. */
function why(action: SyncAction, { source }: Yours): string | null {
  if (source.remotes.length === 0) return "This folder has no remote.";
  if (action === "fetch") return null;
  if (source.branch === null) return "No branch is checked out.";
  if (action === "pull" && source.upstream === null) return "This branch isn't on a remote yet.";
  return null;
}

/** Fetch, Pull and Push of your checkout. Of several repositories, each is done in those it is for:
 *  Push only where there is something to push, and never for a branch that is new to the remote. */
export function SyncBar({
  repos,
  runs,
  onRun,
}: {
  /** None until they are read. */
  repos: readonly Yours[];
  runs: Partial<Record<string, Run>>;
  onRun: RunIn;
}) {
  const several = repos.length > 1;
  const runOf = ({ repo = "" }: Yours) => runs[repo] ?? IDLE;
  const isBusy = repos.some((each) => runOf(each).busy !== null);
  const isDoing = (action: SyncAction) => repos.some((each) => runOf(each).busy === action);
  const sum = (side: "ahead" | "behind") => repos.reduce((all, each) => all + (each.source[side] ?? 0), 0);
  const button = (action: SyncAction, name: string, many = 0) => {
    const able = repos.filter((each) => why(action, each) === null);
    // One whose upstream is gone from the remote has no count: git says what there is.
    const those =
      action === "push"
        ? able.filter((each) => (isNew(each) ? !several : (each.source.ahead ?? 1) > 0))
        : able;
    const reason =
      those.length > 0 || repos.length === 0
        ? undefined
        : able.length > 0
          ? "Nothing to push."
          : several
            ? "No repository can do this now."
            : (why(action, repos[0]) ?? undefined);
    const isMain = action === "push" && those.length > 0 && (many > 0 || (!several && isNew(repos[0])));
    return (
      <Button
        variant={isMain ? "primary" : "secondary"}
        disabled={isBusy || those.length === 0}
        title={reason}
        onClick={() => {
          for (const { repo } of those) {
            void onRun(repo ?? "", action, () => window.openfleet.git.sync(action, repo));
          }
        }}
      >
        {isDoing(action) ? DOING[action] : many > 0 ? `${name} ${many}` : name}
      </Button>
    );
  };
  return (
    <div className="source-sync-bar">
      <div className="source-actions">
        {button("fetch", "Fetch")}
        {button("pull", "Pull", sum("behind"))}
        {button("push", repos.length === 1 && isNew(repos[0]) ? "Publish" : "Push", sum("ahead"))}
      </div>
      {repos.map((each) => {
        const { failed } = runOf(each);
        return (
          failed !== null &&
          SYNCS.includes(failed.doing) && (
            <p key={each.repo ?? ""} className="source-error" role="alert">
              {several ? `${each.repo}: ${failed.error}` : failed.error}
            </p>
          )
        );
      })}
    </div>
  );
}

/** `repo`: its name, in a folder that holds several. */
export function Branch({
  source,
  state,
  repo,
  repos,
  run,
  onRun,
}: Yours & {
  state: LiveState | null;
  repos: readonly (string | undefined)[];
  run: Run;
  onRun: RunIn;
}) {
  const { ahead, behind, upstream } = source;
  const several = repo !== undefined;
  const isDetached = source.branch === null;
  const git = window.openfleet.git;
  const arrows = [ahead ? `↑${ahead}` : "", behind ? `↓${behind}` : ""].filter(Boolean).join(" ");
  const where = several
    ? arrows
    : (upstream ?? (isDetached ? "" : source.remotes.length === 0 ? "No remote" : "Not on a remote yet"));
  return (
    <div className="source-branch">
      <div className="source-head">
        <BranchMenu
          text={source.branch ?? `Detached at ${source.head ?? "no commit"}`}
          state={state}
          repo={repo}
          repos={repos}
          run={run}
          onRun={onRun}
        />
        {where !== "" && (
          <span className="upstream" title={upstream ?? undefined}>
            {where}
          </span>
        )}
        {several && isNew({ source }) && (
          <Button
            aria-label={`Publish ${source.branch}`}
            disabled={run.busy !== null}
            onClick={() => void onRun(repo, "push", () => git.sync("push", repo))}
          >
            Publish
          </Button>
        )}
      </div>
      {!several && ahead !== null && behind !== null && (
        <p className="source-sync">{toSync(ahead, behind)}</p>
      )}
      {source.remotes.length === 0 && (
        <AddRemote
          busy={run.busy}
          onAdd={(url) => void onRun(repo ?? "", "remote", () => git.addRemote(url, repo))}
        />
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
