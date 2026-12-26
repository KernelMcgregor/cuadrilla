// The Issues view (ADR 0013, ADR 0015): the issues of every source the folder's trackers keep
// (src/main/trackers.ts), GitHub, Linear and the local ones, each marked with its source, as a
// list or as a board (BoardView.tsx); the folder's layout remembers which. The sidebar
// (IssuesSide.tsx) picks the sources, and in the list the view: Open, Assigned to me, With a chat
// or Closed. The list opens on its first issue's detail (IssueDetail.tsx); the board shows a
// card's once it is picked. Read again whenever the trackers change.

import { type ReactNode, useEffect, useMemo, useState } from "react";

import { sourceId } from "../../main/issueRules";
import type { TrackersState } from "../../main/trackers";
import { problem } from "../chats/api";
import { Button } from "../design/Button";
import { Empty } from "../design/Empty";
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
  SOURCE_NAMES,
} from "./issues";
import { IssuesSide } from "./IssuesSide";
import { NewIssue, NewIssueButton } from "./NewIssue";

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
}: {
  layout: IssuesLayout;
  onLayout(layout: IssuesLayout): void;
}) {
  const { tracked, error } = useTracked();
  const { state } = useLiveState();
  const [show, setShow] = useState<Show>("open");
  const [hidden, setHidden] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  /** The issue just written, and what had been read by then: the next read has it. */
  const [created, setCreated] = useState<{ id: string; read: TrackersState | null } | null>(
    null,
  );
  /** The source (`sourceId`) a new issue is being written for. */
  const [writing, setWriting] = useState<string | null>(null);
  const { sources, issues, links, columns, moves, problems } = tracked ?? NONE;
  const folder = state?.projects[0]?.name;
  const titles = useChatTitles(folder, links);

  const rows = useMemo(() => rowsOf(issues, links), [issues, links]);
  const me = Object.fromEntries(sources.map((source) => [sourceId(source), source.me]));
  const viewed = filterRows(rows, show, hidden, me);
  const listed = matching(viewed, filter);
  const ticked = sources.filter((source) => !hidden.includes(sourceId(source)));
  // The board measures its cards when they change: not with each live state.
  const onBoard = useMemo(
    () => rows.filter(({ issue }) => !hidden.includes(sourceId(issue))),
    [rows, hidden],
  );
  const isPicked = ({ issue }: (typeof rows)[number]) => issueId(issue) === picked;
  const awaited =
    created !== null &&
    created.read === tracked &&
    !rows.some(({ issue }) => issueId(issue) === created.id);
  const first = layout === "board" || awaited ? undefined : listed[0];
  const chosen = (layout === "board" ? onBoard : listed).find(isPicked) ?? first;
  const target =
    layout === "list" ? sources.find((source) => sourceId(source) === writing) : undefined;
  // A source that hasn't answered yet may still have some.
  const reading =
    tracked === null || ticked.some((source) => source.syncedAt === null && source.error === null);

  const unconnected =
    !reading && rows.length === 0 && sources.every(({ source }) => source === "local");

  const filtered =
    rows.length > 0 && (show !== "open" || filter.trim() !== "" || hidden.length > 0);
  // This project's own, which is always there; the header's menu has every source.
  const own = sources.find(({ source }) => source === "local") ?? sources[0];
  const newIssue = own && (
    <Button variant="primary" onClick={() => setWriting(sourceId(own))}>
      Write an issue
    </Button>
  );

  return (
    <div className="issues" data-layout={layout}>
      <IssuesSide
        layout={layout}
        onLayout={onLayout}
        folder={folder}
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
      />
      <section className="issues-main" aria-label={layout === "board" ? "Board" : "Issues"}>
        {layout === "list" && (
          <header className="issues-head">
            <h3>{headingOf(show)}</h3>
            {listed.length > 0 && <span>{countOf(listed.length, ticked.length)}</span>}
            <NewIssueButton
              sources={sources}
              folder={folder}
              onPick={(source) => setWriting(sourceId(source))}
            />
          </header>
        )}
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {layout === "board" && tracked !== null ? (
          <Board
            rows={onBoard}
            reads={[...new Set(ticked.map(({ source }) => source))].map((source) =>
              source === "local" ? "this project" : SOURCE_NAMES[source],
            )}
            columns={columns}
            picked={picked}
            onPick={setPicked}
            onColumns={() => setEditing(!editing)}
          >
            {editing ? (
              <BoardColumns sources={sources} onClose={() => setEditing(false)} />
            ) : undefined}
          </Board>
        ) : listed.length > 0 ? (
          <IssueList
            rows={listed}
            titles={titles}
            chosen={chosen}
            onPick={({ issue }) => {
              setPicked(issueId(issue));
              setCreated(null);
              setWriting(null);
            }}
          />
        ) : unconnected ? (
          <Unconnected canConnect={problems.github === null} newIssue={newIssue} />
        ) : viewed.length === 0 && reading ? (
          error === null && <p className="placeholder">Reading the issues…</p>
        ) : filtered ? (
          <Empty
            icon="issues"
            action={
              <Button
                variant="primary"
                onClick={() => {
                  setShow("open");
                  setFilter("");
                  setHidden([]);
                }}
              >
                Show open issues
              </Button>
            }
          >
            No issues match.
          </Empty>
        ) : (
          <Empty icon="issues" action={newIssue}>
            {rows.length === 0
              ? "Issues you write or your trackers hold show here."
              : "No open issues."}
          </Empty>
        )}
      </section>
      {target !== undefined ? (
        <NewIssue
          source={target}
          folder={folder}
          onClose={() => setWriting(null)}
          onCreated={(id) => {
            setWriting(null);
            setPicked(id);
            setCreated({ id, read: tracked });
            // Wherever it was written, it shows.
            setShow("open");
            setFilter("");
            setHidden((now) => now.filter((each) => each !== writing));
          }}
        />
      ) : chosen !== undefined && (
        <IssueDetail
          key={issueId(chosen.issue)}
          row={chosen}
          statuses={
            sources.find((source) => sourceId(source) === sourceId(chosen.issue))?.statuses ?? []
          }
          onClose={layout === "board" ? () => setPicked(null) : undefined}
        />
      )}
    </div>
  );
}

/** No issue and no tracker (docs/design/27). `canConnect`: no reason GitHub isn't there, which
 *  the sidebar would give with what mends it. */
function Unconnected({ canConnect, newIssue }: { canConnect: boolean; newIssue: ReactNode }) {
  const { error, connect } = useConnectGitHub();
  return (
    <Empty
      icon="issues"
      error={error}
      action={
        canConnect ? (
          <Button variant="primary" onClick={connect}>
            Connect GitHub
          </Button>
        ) : (
          newIssue
        )
      }
    >
      Connect GitHub or Linear to see their issues here, or write the first one for this project.
    </Empty>
  );
}
