// The Issues view's sidebar: the filter, List or Board, a tick per source and, in the list, the
// views with how many issues each has; on the board, the Live list instead. GitHub and Linear
// have a Connect while they aren't there. A source that can't be read says why under its tick.

import { useState } from "react";

import { sourceId } from "../../main/issueRules";
import type { IssueMove, TrackersState } from "../../main/trackers";
import { problem } from "../chats/api";
import { Button } from "../design/Button";
import { Icon } from "../design/Icon";
import { Segmented } from "../design/Segmented";
import { ForgeProblem, signInTarget } from "../forge/SignIn";
import type { IssuesLayout } from "../layout/model";
import { LAYOUTS } from "./board";
import { LiveList } from "./BoardView";
import { ConnectLinear } from "./ConnectLinear";
import { filterRows, type IssueRow, type Me, type Show, SHOWS, sourceTitle } from "./issues";

const readAgain = () => void window.openfleet.issues.refresh().catch(() => {});

export function IssuesSide({
  layout,
  onLayout,
  folder,
  sources,
  problems,
  loaded,
  rows,
  me,
  hidden,
  onHidden,
  show,
  onShow,
  filter,
  onFilter,
  moves,
  onColumns,
}: {
  layout: IssuesLayout;
  onLayout(layout: IssuesLayout): void;
  /** The project's name. */
  folder: string | undefined;
  sources: TrackersState["sources"];
  /** Why GitHub or Linear isn't among them, or not whole. */
  problems: TrackersState["problems"];
  /** The sources are known: one that isn't there can be connected. */
  loaded: boolean;
  rows: IssueRow[];
  me: Me;
  /** The sources (`sourceId`) whose tick is off. */
  hidden: string[];
  onHidden(hidden: string[]): void;
  show: Show;
  onShow(show: Show): void;
  filter: string;
  onFilter(filter: string): void;
  moves: IssueMove[];
  onColumns(): void;
}) {
  const open = (id: string) =>
    rows.filter(({ issue }) => issue.state === "open" && sourceId(issue) === id).length;
  const lacks = (kind: string) => loaded && !sources.some((source) => source.source === kind);

  const rowsFor = (kind: string) =>
    sources
      .filter((source) => source.source === kind)
      .map((source) => {
        const id = sourceId(source);
        return (
          <li key={id}>
            <label className="issue-source">
              <input
                type="checkbox"
                checked={!hidden.includes(id)}
                onChange={(event) =>
                  onHidden(
                    event.target.checked ? hidden.filter((each) => each !== id) : [...hidden, id],
                  )
                }
              />
              <span className="name">{sourceTitle(source, folder)}</span>
              {layout === "list" && (source.syncedAt !== null || open(id) > 0) && (
                <span className="count">{open(id)}</span>
              )}
            </label>
            {source.error !== null && <SourceProblem message={source.error} />}
          </li>
        );
      });

  return (
    <aside className="issues-side" aria-label="Issue sources">
      <h2 id="view-issues">Issues</h2>
      {layout === "list" && (
        <label className="issues-filter">
          <Icon name="search" size="sm" />
          <input
            type="search"
            aria-label="Filter issues"
            placeholder="Filter issues"
            value={filter}
            onChange={(event) => onFilter(event.target.value)}
          />
        </label>
      )}
      <Segmented label="Layout" options={LAYOUTS} value={layout} onChange={onLayout} />
      <h3>Sources</h3>
      <ul className="issue-sources" aria-label="Sources">
        {lacks("github") ? <GitHubMissing why={problems.github} /> : rowsFor("github")}
        {!lacks("github") && problems.github !== null && (
          <li>
            <SourceProblem message={problems.github} />
          </li>
        )}
        {lacks("linear") ? <LinearMissing why={problems.linear} /> : rowsFor("linear")}
        {rowsFor("local")}
      </ul>
      {layout === "list" ? (
        <>
          <h3>Views</h3>
          <div className="issue-views" role="group" aria-label="Views">
            {SHOWS.map(([view, name]) => (
              <button
                key={view}
                type="button"
                aria-pressed={view === show}
                onClick={() => onShow(view)}
              >
                {name}
                <span className="count">{filterRows(rows, view, hidden, me).length}</span>
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <Button variant="ghost" onClick={onColumns}>
            Columns and statuses…
          </Button>
          <LiveList moves={moves} />
        </>
      )}
    </aside>
  );
}

/** Why a source can't be read, with what mends it: the sign-in, or another try. */
function SourceProblem({ message }: { message: string }) {
  return (
    <div className="source-problem">
      <ForgeProblem className="source-error" message={message} onSignedIn={readAgain} />
      {signInTarget(message) === null && (
        <Button variant="link" onClick={readAgain}>
          Try again
        </Button>
      )}
    </div>
  );
}

function Missing({ name, onConnect }: { name: string; onConnect?(): void }) {
  return (
    <div className="issue-source">
      <input type="checkbox" aria-label={name} checked={false} disabled readOnly />
      <span className="name">{name}</span>
      {onConnect !== undefined && (
        <Button variant="link" aria-label={`Connect ${name}`} onClick={onConnect}>
          Connect
        </Button>
      )}
    </div>
  );
}

/** GitHub's issues come with a repository on GitHub: Connect looks for one again. */
function GitHubMissing({ why }: { why: string | null }) {
  const [error, setError] = useState<string | null>(null);

  async function connect() {
    setError(null);
    try {
      const { issues } = window.openfleet;
      const settings = await issues.settings();
      if (!settings.github.on) {
        await issues.saveSettings({ ...settings, github: { ...settings.github, on: true } });
      }
      await issues.refresh();
      // One found takes this row's place, and one that can't be read says why by itself.
      const { sources, problems } = await issues.state();
      if (problems.github === null && !sources.some(({ source }) => source === "github")) {
        setError("This folder has no repository on GitHub.");
      }
    } catch (failure) {
      setError(problem(failure));
    }
  }

  return (
    <li>
      <Missing name="GitHub" onConnect={why === null ? () => void connect() : undefined} />
      {why !== null ? (
        <SourceProblem message={why} />
      ) : (
        error !== null && (
          <p className="source-error" role="alert">
            {error}
          </p>
        )
      )}
    </li>
  );
}

function LinearMissing({ why }: { why: string | null }) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <Missing name="Linear" onConnect={open ? undefined : () => setOpen(true)} />
      {why !== null && !open && <p className="source-error">{why}</p>}
      {open && <ConnectLinear onClose={() => setOpen(false)} />}
    </li>
  );
}
