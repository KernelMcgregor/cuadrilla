// The Source control view (ADR 0013): the folder's Git as in VS Code, on two pages (Side.tsx).
// Changes, as docs/design/16-view-source-control.png and 29 draw its sidebar: the branch and Fetch, Pull
// and Push (Branch.tsx), the uncommitted changes to stage, discard and commit (Changes.tsx), the
// commits to push and to pull, and each chat's branch and the open pull requests
// (ChatsAndPulls.tsx); beside it, the diff of the file you picked (DiffView.tsx). History: the commits of
// every branch, by chat and by agent (graph/GraphPanel.tsx). A folder without Git gets Initialize
// Git (NoGit.tsx), and one that holds several repositories a list of them and a switcher
// (Repos.tsx), for one of them at a time or all. Everything comes from the window's folder
// (src/main/source.ts, src/main/forge.ts).

import { useCallback, useEffect, useRef, useState } from "react";

import type { Change, SourceCommit, SourceState } from "../../main/source";
import { Empty } from "../design/Empty";
import { useAskedCommit } from "../graph/asked";
import { GraphPanel } from "../graph/GraphPanel";
import { childRepos, type LiveState } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { Branch } from "./Branch";
import { Changes, type Picked } from "./Changes";
import { ChatsAndPulls, Pulls } from "./ChatsAndPulls";
import { DiffView, type Look } from "./DiffView";
import { NoGit, Refused, withoutGit } from "./NoGit";
import { usePolled } from "./polled";
import { RepoList, RepoSwitcher, UNREADABLE, useRepos } from "./Repos";
import { keepPage, lastPage, type Page, PageButton, Side } from "./Side";
import { Stashes } from "./Stashes";
import { IDLE, type Run, type RunIn, useRuns } from "./runs";

/** Where the file is now: on its side, or on the other after it was staged or unstaged; null
 *  once it has no change left. */
function follow({ path, side }: Picked, changes: readonly Change[]): Picked | null {
  const change = changes.find((each) => each.path === path);
  if (change === undefined) return null;
  if (change[side] !== null) return { path, side };
  return { path, side: side === "staged" ? "unstaged" : "staged" };
}

/** Whether a folder whose Git can't be read has some: it holds a repository. */
const unreadable = (state: LiveState | null) =>
  Boolean(state?.projects[0]?.repos?.length) && withoutGit(state) === null;

/** The view of a folder without Git: its frame, with nothing to list. */
export function SourceWithoutGit({ project }: { project: string }) {
  return (
    <div className="source">
      <Side>{null}</Side>
      <div className="source-main">
        <NoGit project={project} />
      </div>
    </div>
  );
}

/** The view of a folder that can't be read: what it holds is not known. */
export function SourceRefused() {
  return (
    <div className="source">
      <Side>{null}</Side>
      <div className="source-main">
        <Refused />
      </div>
    </div>
  );
}

/** The repository the view is about ("": the folder's own) and what was last read of it. */
interface Seen {
  repo: string;
  /** Null: it has no Git. */
  changes: readonly Change[] | null;
}

export function SourcePanel({ onStartChat }: { onStartChat(branch: string, repo?: string): void }) {
  const { state } = useLiveState();
  const repos = useRepos(state);
  const [picked, setPicked] = useState<{ repo: string | null } | null>(null);
  const [runs, run] = useRuns();
  const [page, setPage] = useState<Page>(lastPage);
  const went = useRef(false);
  const go = (next: Page) => {
    went.current = true;
    keepPage(next);
    setPage(next);
  };
  // The file whose diff shows, and how its diff is drawn.
  const [file, setFile] = useState<Picked | null>(null);
  const [look, setLook] = useState<Look>("split");
  const [seen, setSeen] = useState<Seen | null>(null);
  const onRead = useCallback((repo: string, changes: readonly Change[] | null) => {
    setSeen({ repo, changes });
    setFile((now) => now && follow(now, changes ?? []));
  }, []);
  // The history it is in shows.
  const asked = useAskedCommit();
  useEffect(() => {
    if (asked === null) return;
    setPicked(asked.repo === undefined ? null : { repo: asked.repo });
    setFile(null);
    keepPage("history");
    setPage("history");
  }, [asked]);
  /** The same file again closes it. */
  const pickFile = (next: Picked) =>
    setFile((now) => (now?.path === next.path && now.side === next.side ? null : next));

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
  const several = repos !== undefined && repos.length > 1 ? repos : null;
  // Null: all of them. One that is gone from the folder gives way to the first.
  const all = several !== null && picked !== null && picked.repo === null;
  const current =
    several === null || all
      ? undefined
      : (several.find((repo) => repo.name === picked?.repo) ?? several[0]).name;
  const pickRepo = (repo: string | null) => {
    setPicked({ repo });
    setFile(null);
  };
  const project = state?.projects[0]?.name ?? null;
  const switcher = several && (
    <RepoSwitcher repos={several} current={current ?? null} onPick={pickRepo} />
  );
  const change =
    file !== null && seen?.repo === (current ?? "")
      ? seen.changes?.find((each) => each.path === file.path)
      : undefined;

  const main = () => {
    if (several === null && seen?.changes === null && !unreadable(state)) {
      return (
        <div className="source-main">
          <NoGit project={project} />
        </div>
      );
    }
    if (file !== null && !all) {
      return change === undefined ? (
        <section className="source-main">
          <header className="source-bar">{switcher}</header>
          <p className="pane-state">Reading the diff…</p>
        </section>
      ) : (
        <DiffView
          key={`${current ?? ""}:${file.side}:${file.path}`}
          repo={current}
          switcher={switcher}
          picked={file}
          change={change}
          look={look}
          onLook={setLook}
          run={runs[current ?? ""] ?? IDLE}
          onRun={run}
        />
      );
    }
    if (!all) {
      return (
        <section className="source-main">
          {switcher && <header className="source-bar">{switcher}</header>}
          <Empty icon="document">Pick a file to see its changes.</Empty>
        </section>
      );
    }
    return (
      <div className="source-main">
        <header className="source-bar">{switcher}</header>
        <div className="source-all">
          {several.map(({ name }) => (
            <RepoOverview
              key={name}
              repo={name}
              project={project}
              run={runs[name] ?? IDLE}
              onRun={run}
              onPick={(next) => {
                setPicked({ repo: name });
                setFile(next);
              }}
            />
          ))}
        </div>
      </div>
    );
  };

  // Without Git there is no history to go to.
  const git = seen?.changes !== null || unreadable(state);
  if (page === "history" && git) {
    return (
      <div className="source">
        <GraphPanel
          state={state}
          repos={several?.map(({ name }) => name)}
          repo={current ?? several?.[0].name}
          onRepo={pickRepo}
          page={<PageButton to="changes" focused={went.current} onGo={go} />}
          look={look}
          onLook={setLook}
        />
      </div>
    );
  }
  return (
    <div
      className="source"
      onKeyDown={(event) => {
        // Escape closes the diff, unless it is a dialog's, a menu's, or the diff's own search.
        if (event.key !== "Escape" || event.defaultPrevented) return;
        if ((event.target as Element).closest(".ui-dialog, .ui-menu, .find-widget")) return;
        setFile(null);
      }}
    >
      <Side
        several={several !== null}
        action={
          // Not before it is known that there is Git.
          git &&
          (seen !== null || several !== null) && (
            <PageButton to="history" focused={went.current} onGo={go} />
          )
        }
      >
        {several && <RepoList repos={several} current={current ?? null} onPick={pickRepo} />}
        {!all && (
          <SourceSide
            key={current}
            repo={current}
            run={runs[current ?? ""] ?? IDLE}
            onRun={run}
            onStartChat={onStartChat}
            file={file}
            onPick={pickFile}
            onRead={onRead}
          />
        )}
      </Side>
      {main()}
    </div>
  );
}

/** One of all the repositories: its changes and its open pull requests. */
function RepoOverview({
  repo,
  project,
  run,
  onRun,
  onPick,
}: {
  repo: string;
  project: string | null;
  run: Run;
  onRun: RunIn;
  onPick(file: Picked): void;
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
        <Changes
          repo={repo}
          changes={read.source.changes}
          run={run}
          onRun={onRun}
          picked={null}
          onPick={onPick}
          commits={false}
        />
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
  file,
  onPick,
  onRead,
}: {
  repo?: string;
  run: Run;
  onRun: RunIn;
  onStartChat(branch: string, repo?: string): void;
  /** The file open beside it. */
  file: Picked | null;
  onPick(file: Picked): void;
  /** Its changes were read; keep it the same between renders. */
  onRead(repo: string, changes: readonly Change[] | null): void;
}) {
  const { state } = useLiveState();
  const read = useSource(state, repo);
  // Undefined until it is read.
  const changes =
    read.kind === "read" ? read.source.changes : read.kind === "none" ? null : undefined;
  useEffect(() => {
    if (changes !== undefined) onRead(repo ?? "", changes);
  }, [repo, changes, onRead]);
  const git = window.openfleet.git;
  const several = repo !== undefined;

  return (
    <>
      {read.kind === "reading" && <p className="source-line placeholder">Reading Git…</p>}
      {read.kind === "none" && unreadable(state) && (
        <p className="source-error" role="alert">
          {UNREADABLE}.
        </p>
      )}
      {read.kind === "read" && (
        <>
          <Branch
            source={read.source}
            short={several}
            state={state}
            repo={repo}
            run={run}
            onRun={onRun}
            onSync={(action) => void onRun(repo ?? "", action, () => git.sync(action, repo))}
            onAddRemote={(url) => void onRun(repo ?? "", "remote", () => git.addRemote(url, repo))}
          />
          <Changes
            repo={repo}
            changes={read.source.changes}
            run={run}
            onRun={onRun}
            picked={file}
            onPick={onPick}
          />
          <Stashes repo={repo} stashes={read.source.stashes} run={run} onRun={onRun} />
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
