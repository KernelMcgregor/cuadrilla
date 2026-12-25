// The Issues view (ADR 0013, ADR 0015): the issues of every source the folder's trackers keep
// (src/main/trackers.ts), GitHub, Linear and the local ones, each marked with its source, as a
// list or as a board (BoardView.tsx); the folder's layout remembers which. The sidebar
// (IssuesSide.tsx) picks the sources, and in the list the view: Open, Assigned to me, With a chat
// or Closed. The list opens on its first issue's detail (IssueDetail.tsx); the board shows a
// card's once it is picked. Read again whenever the trackers change.

import { useEffect, useState } from "react";

import { sourceId } from "../../main/issueRules";
import type { ListedIssue, TrackersState } from "../../main/trackers";
import { problem } from "../chats/api";
import { Button } from "../design/Button";
import type { IssuesLayout } from "../layout/model";
import { useLiveState } from "../tasks/useLiveState";
import { BoardColumns } from "./BoardColumns";
import { Board } from "./BoardView";
import { useChatTitles } from "./chatTitles";
import { useConnectGitHub } from "./connectGitHub";
import { IssueDetail } from "./IssueDetail";
import { IssueList } from "./IssueList";
import {
  countOf,
  filterRows,
  headingOf,
  issueId,
  matching,
  rowsOf,
  type Show,
  workflowFor,
} from "./issues";
import { IssuesSide } from "./IssuesSide";

const NONE: TrackersState = {
  sources: [],
  issues: [],
  links: [],
  problems: { github: null, linear: null },
  columns: [],
  moves: [],
};

/** The folder's issues, read again when they change; null before the first read. */
function useTracked(): { tracked: TrackersState | null; error: string | null } {
  const [tracked, setTracked] = useState<TrackersState | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    let reads = 0;
    const read = () => {
      const mine = ++reads;
      const latest = () => current && mine === reads;
      void Promise.resolve()
        .then(() => window.openfleet.issues.state())
        .then((state) => {
          if (!latest()) return;
          setTracked(state);
          setError(null);
        })
        .catch((failure: unknown) => latest() && setError(problem(failure)));
    };
    read();
    let stop = () => {};
    try {
      stop = window.openfleet.issues.onChange(read);
    } catch {
      // No trackers in this window.
    }
    return () => {
      current = false;
      stop();
    };
  }, []);
  return { tracked, error };
}

export function IssuesPanel({
  layout,
  onLayout,
  onStartChat,
}: {
  layout: IssuesLayout;
  onLayout(layout: IssuesLayout): void;
  onStartChat(issue: ListedIssue, workflow: string | null): void;
}) {
  const { tracked, error } = useTracked();
  const { state } = useLiveState();
  const [show, setShow] = useState<Show>("open");
  const [hidden, setHidden] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const { sources, issues, links, columns, moves, problems } = tracked ?? NONE;
  const titles = useChatTitles(state?.projects[0]?.name, links);

  const rows = rowsOf(issues, links);
  const me = Object.fromEntries(sources.map((source) => [sourceId(source), source.me]));
  const viewed = filterRows(rows, show, hidden, me);
  const listed = matching(viewed, filter);
  const ticked = sources.filter((source) => !hidden.includes(sourceId(source)));
  const onBoard = rows.filter(({ issue }) => !hidden.includes(sourceId(issue)));
  const isPicked = ({ issue }: (typeof rows)[number]) => issueId(issue) === picked;
  const chosen =
    layout === "board" ? onBoard.find(isPicked) : (listed.find(isPicked) ?? listed[0]);
  // A source that hasn't answered yet may still have some.
  const reading =
    tracked === null || ticked.some((source) => source.syncedAt === null && source.error === null);

  const unconnected =
    !reading && rows.length === 0 && sources.every(({ source }) => source === "local");

  return (
    <div className="issues" data-layout={layout}>
      <IssuesSide
        layout={layout}
        onLayout={onLayout}
        folder={state?.projects[0]?.name}
        sources={sources}
        problems={problems}
        loaded={tracked !== null}
        rows={rows}
        me={me}
        hidden={hidden}
        onHidden={setHidden}
        show={show}
        onShow={setShow}
        filter={filter}
        onFilter={setFilter}
        moves={moves}
        onColumns={() => setEditing(true)}
      />
      <section className="issues-main" aria-label={layout === "board" ? "Board" : "Issues"}>
        {layout === "list" && (
          <header className="issues-head">
            <h3>{headingOf(show)}</h3>
            {listed.length > 0 && <span>{countOf(listed.length, ticked.length)}</span>}
          </header>
        )}
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {layout === "board" && tracked !== null ? (
          <Board rows={onBoard} columns={columns} picked={picked} onPick={setPicked} />
        ) : listed.length > 0 ? (
          <IssueList
            rows={listed}
            titles={titles}
            chosen={chosen}
            onPick={({ issue }) => setPicked(issueId(issue))}
          />
        ) : unconnected ? (
          <Unconnected canConnect={problems.github === null} />
        ) : (
          error === null && (
            <p className="placeholder">
              {viewed.length === 0 && reading
                ? "Reading the issues…"
                : rows.length === 0
                  ? "No issues yet."
                  : "No issues match."}
            </p>
          )
        )}
      </section>
      {chosen !== undefined && (
        <IssueDetail
          key={issueId(chosen.issue)}
          row={chosen}
          statuses={
            sources.find((source) => sourceId(source) === sourceId(chosen.issue))?.statuses ?? []
          }
          onClose={layout === "board" ? () => setPicked(null) : undefined}
          onStartChat={() => onStartChat(chosen.issue, workflowFor(chosen.issue))}
        />
      )}
      {editing && <BoardColumns sources={sources} onClose={() => setEditing(false)} />}
    </div>
  );
}

/** No issue and no tracker (screen 27; its drawing comes with #579). `canConnect`: no
 *  reason GitHub isn't there, which the sidebar would give with what mends it. */
function Unconnected({ canConnect }: { canConnect: boolean }) {
  const { error, connect } = useConnectGitHub();
  return (
    <div className="issues-none">
      <p>
        Connect GitHub or Linear to see their issues here, or write the first one for this project.
      </p>
      {canConnect && (
        <Button variant="primary" onClick={connect}>
          Connect GitHub
        </Button>
      )}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
