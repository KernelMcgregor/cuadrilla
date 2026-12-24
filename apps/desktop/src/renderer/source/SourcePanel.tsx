// The Source control view (ADR 0013), as docs/design/16-view-source-control.png and 29 draw it: the
// folder's Git as in VS Code. A sidebar with the branch and Fetch, Pull and Push (Branch.tsx), the
// uncommitted changes to stage, discard and commit (Changes.tsx), the commits to push and to pull,
// and each chat's branch and the open pull requests (ChatsAndPulls.tsx); beside it, the branch
// graph with each chat's agents marked on its branch. A folder without Git gets Initialize Git
// (NoGit.tsx), and one that holds several repositories a list of them and a switcher (Repos.tsx),
// for one of them at a time or all. Everything comes from the window's folder (src/main/source.ts,
// src/main/forge.ts).

import { type ReactNode, useState } from "react";

import type { SourceCommit, SourceState } from "../../main/source";
import { GraphPanel } from "../graph/GraphPanel";
import { childRepos, type LiveState } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { Branch } from "./Branch";
import { Changes } from "./Changes";
import { ChatsAndPulls, Pulls } from "./ChatsAndPulls";
import { NoGit, withoutGit } from "./NoGit";
import { usePolled } from "./polled";
import { RepoList, RepoSwitcher, UNREADABLE, useRepos } from "./Repos";
import { IDLE, type Run, type RunIn, useRuns } from "./runs";

/** The sidebar, under the view's name: the Shell leaves the heading of this view to it. */
function Side({ several = false, children }: { several?: boolean; children: ReactNode }) {
  return (
    <section className="source-side" data-several={several} aria-label="Source control">
      <h2 id="view-source">Source control</h2>
      {children}
    </section>
  );
}

export function SourcePanel({ onStartChat }: { onStartChat(branch: string): void }) {
  const { state } = useLiveState();
  const repos = useRepos(state);
  const [picked, setPicked] = useState<{ repo: string | null } | null>(null);
  const [runs, run] = useRuns();
  // Until they are read, the live state says whether there are several to list.
  if (repos === undefined && (state === null || childRepos(state.projects[0]).length > 1)) {
    return (
      <div className="source">
        <Side>
          <p className="source-line placeholder">Reading Git…</p>
        </Side>
      </div>
    );
  }
  if (repos === undefined || repos.length < 2) {
    return (
      <div className="source">
        <Side>
          <SourceSide run={runs[""] ?? IDLE} onRun={run} onStartChat={onStartChat} />
        </Side>
        <div className="source-graph">
          <GraphPanel />
        </div>
      </div>
    );
  }
  // Null: all of them. One that is gone from the folder gives way to the first.
  const all = picked !== null && picked.repo === null;
  const current = all
    ? null
    : (repos.find((repo) => repo.name === picked?.repo) ?? repos[0]).name;
  const project = state?.projects[0]?.name ?? null;
  return (
    <div className="source">
      <Side several>
        <RepoList repos={repos} current={current} onPick={(repo) => setPicked({ repo })} />
        {current !== null && (
          <SourceSide
            key={current}
            repo={current}
            run={runs[current] ?? IDLE}
            onRun={run}
            onStartChat={onStartChat}
          />
        )}
      </Side>
      <div className="source-main">
        <header className="source-bar">
          <RepoSwitcher repos={repos} current={current} onPick={(repo) => setPicked({ repo })} />
        </header>
        <div className="source-graph">
          {current !== null ? (
            <GraphPanel key={current} repo={current} />
          ) : (
            repos.map(({ name }) => (
              <RepoOverview
                key={name}
                repo={name}
                project={project}
                run={runs[name] ?? IDLE}
                onRun={run}
              />
            ))
          )}
        </div>
      </div>
    </div>
  );
}

/** One of all the repositories: its changes and its open pull requests. */
function RepoOverview({
  repo,
  project,
  run,
  onRun,
}: {
  repo: string;
  project: string | null;
  run: Run;
  onRun: RunIn;
}) {
  const { state } = useLiveState();
  const read = useSource(state, repo);
  return (
    <section className="source-overview" aria-label={repo}>
      <h2>{repo}</h2>
      {read.kind === "reading" && <p className="source-line placeholder">Reading Git…</p>}
      {read.kind === "none" && (
        <p className="source-error" role="alert">
          {UNREADABLE}.
        </p>
      )}
      {read.kind === "read" && (
        <Changes repo={repo} changes={read.source.changes} run={run} onRun={onRun} commits={false} />
      )}
      {project !== null && <Pulls project={project} repo={repo} />}
    </section>
  );
}

/** What the last read gave: not read yet, no Git, or the folder's state. */
type Read = { kind: "reading" } | { kind: "none" } | { kind: "read"; source: SourceState };

/** The sidebar of the folder, or of one of the several repositories it holds. */
function SourceSide({
  repo,
  run,
  onRun,
  onStartChat,
}: {
  repo?: string;
  run: Run;
  onRun: RunIn;
  onStartChat(branch: string): void;
}) {
  const { state } = useLiveState();
  const read = useSource(state, repo);
  const git = window.openfleet.git;
  const several = repo !== undefined;

  return (
    <>
      {read.kind === "reading" && <p className="source-line placeholder">Reading Git…</p>}
      {read.kind === "none" &&
        (state?.projects[0]?.repos?.length && withoutGit(state) === null ? (
          <p className="source-error" role="alert">
            {UNREADABLE}.
          </p>
        ) : (
          <NoGit project={(withoutGit(state) ?? state?.projects[0])?.name ?? null} />
        ))}
      {read.kind === "read" && (
        <>
          <Branch
            source={read.source}
            short={several}
            run={run}
            onSync={(action) => void onRun(repo ?? "", action, () => git.sync(action, repo))}
            onAddRemote={(url) => void onRun(repo ?? "", "remote", () => git.addRemote(url, repo))}
          />
          <Changes repo={repo} changes={read.source.changes} run={run} onRun={onRun} />
          {/* Among several, the list and the branch say how many there are. */}
          {!several && (
            <>
              <Commits title="To push" commits={read.source.toPush} count={read.source.ahead} />
              <Commits title="To pull" commits={read.source.toPull} count={read.source.behind} />
            </>
          )}
        </>
      )}
      <ChatsAndPulls state={state} repo={repo} onStartChat={onStartChat} />
    </>
  );
}

/** The state of the folder, or of the repository of that name in it. */
function useSource(state: LiveState | null, repo?: string): Read {
  const source = usePolled(state, () => window.openfleet.git.source(repo));
  if (source === undefined) return { kind: "reading" };
  return source === null ? { kind: "none" } : { kind: "read", source };
}

/** The commits on one side; nothing while there are none. */
function Commits({
  title,
  commits,
  count,
}: {
  title: string;
  commits: SourceCommit[];
  /** How many there are; null without an upstream to count from. */
  count: number | null;
}) {
  if (!count) return null;
  return (
    <section className="source-list" aria-label={title}>
      <h3>{title}</h3>
      <ul>
        {commits.map(({ hash, message, author }) => (
          <li key={hash} className="row" title={`${message} · ${author}`}>
            <code>{hash.slice(0, 7)}</code>
            <span className="fact">{message}</span>
          </li>
        ))}
        {count > commits.length && (
          <li className="row placeholder">and {count - commits.length} more</li>
        )}
      </ul>
    </section>
  );
}
