// The Issues view (ADR 0013, ADR 0015): the issues of every source the folder's trackers keep
// (src/main/trackers.ts), GitHub, Linear and the local ones, each marked with its source, as a
// list or as a board (BoardView.tsx). In the list, Open, Assigned to me, With a chat or Closed
// choose what shows; a tick per source does in both. Picking an issue shows its detail: Start a
// chat opens New chat with the issue attached (and Debug for a bug), Open chat the chat already
// working on it, and Column moves it on the board. Read again whenever the trackers change.

import { type FormEvent, useEffect, useState } from "react";

import { isTeamKey, issueLabel, sourceId } from "../../main/issueRules";
import type { ListedIssue, TrackersState, TrackerSettings } from "../../main/trackers";
import { problem } from "../chats/api";
import { Badge } from "../design/Badge";
import { Button, IconButton } from "../design/Button";
import { Field } from "../design/Field";
import { List, ListRow } from "../design/List";
import { Segmented } from "../design/Segmented";
import { ForgeProblem } from "../forge/SignIn";
import { useReveal } from "../layout/reveal";
import { selectAgent } from "../session/selection";
import { type View, VIEWS } from "./board";
import { Board, LiveList } from "./BoardView";
import { BoardColumns } from "./BoardColumns";
import {
  filterRows,
  issueId,
  type IssueRow,
  rowsOf,
  type Show,
  SHOWS,
  SOURCE_NAMES,
  sourceName,
  workflowFor,
} from "./issues";

export function IssuesPanel({
  onStartChat,
}: {
  onStartChat(issue: ListedIssue, workflow: string | null): void;
}) {
  const [tracked, setTracked] = useState<TrackersState | null>(null);
  const readAgain = () => void window.openfleet.issues.refresh().catch(() => {});
  const [error, setError] = useState<string | null>(null);
  const [show, setShow] = useState<Show>("open");
  const [hidden, setHidden] = useState<string[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const [view, setView] = useState<View>("list");
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    let current = true;
    const read = () =>
      Promise.resolve()
        .then(() => window.openfleet.issues.state())
        .then((state) => {
          if (!current) return;
          setTracked(state);
          setError(null);
        })
        .catch((failure: unknown) => current && setError(problem(failure)));
    void read();
    let stop = () => {};
    try {
      stop = window.openfleet.issues.onChange(() => void read());
    } catch {
      // No trackers in this window.
    }
    return () => {
      current = false;
      stop();
    };
  }, []);

  if (tracked === null) {
    return (
      <p className="placeholder" role={error === null ? undefined : "alert"}>
        {error ?? "Reading the issues…"}
      </p>
    );
  }

  const rows = rowsOf(tracked.issues, tracked.links);
  const shown =
    view === "board"
      ? rows.filter(({ issue }) => !hidden.includes(sourceId(issue)))
      : filterRows(
          rows,
          show,
          hidden,
          Object.fromEntries(tracked.sources.map((source) => [sourceId(source), source.me])),
        );
  const chosen = rows.find((row) => issueId(row.issue) === picked) ?? null;
  const counts = new Map<string, number>();
  for (const { issue } of rows) {
    counts.set(sourceId(issue), (counts.get(sourceId(issue)) ?? 0) + 1);
  }

  return (
    <div className="issues" data-view={view}>
      <aside className="issues-side" aria-label="Issue sources">
        <Segmented
          label="View"
          options={VIEWS}
          value={view}
          onChange={(value: View) => setView(value)}
        />
        {view === "list" && (
          <Segmented
            label="Show"
            options={SHOWS}
            value={show}
            onChange={(value) => setShow(value)}
          />
        )}
        <ul className="issue-sources" aria-label="Sources">
          {tracked.sources.map((source) => (
            <li key={sourceId(source)}>
              <label>
                <input
                  type="checkbox"
                  checked={!hidden.includes(sourceId(source))}
                  onChange={(event) =>
                    setHidden((now) =>
                      event.target.checked
                        ? now.filter((each) => each !== sourceId(source))
                        : [...now, sourceId(source)],
                    )
                  }
                />{" "}
                {sourceName(source)}
                <span className="count">{counts.get(sourceId(source)) ?? 0}</span>
              </label>
              {source.error !== null && (
                <ForgeProblem
                  className="source-error"
                  message={source.error}
                  onSignedIn={readAgain}
                />
              )}
            </li>
          ))}
        </ul>
        {tracked.problem !== null && (
          <ForgeProblem className="source-error" message={tracked.problem} onSignedIn={readAgain} />
        )}
        {!tracked.sources.some((source) => source.source === "linear") && <ConnectLinear />}
        <IconButton
          icon="reload"
          label="Read the issues again"
          onClick={readAgain}
        />
        {view === "board" && (
          <>
            <Button variant="ghost" onClick={() => setEditing(true)}>
              Columns and statuses…
            </Button>
            <LiveList moves={tracked.moves} />
          </>
        )}
      </aside>
      <section className="issues-list" aria-label="Issues">
        {error !== null && (
          <p className="notice" role="alert">
            {error}
          </p>
        )}
        {view === "board" ? (
          <Board
            rows={shown}
            columns={tracked.columns}
            picked={picked}
            onPick={setPicked}
          />
        ) : shown.length === 0 ? (
          <p className="placeholder">
            {rows.length === 0 ? "No issues yet." : "No issues match the filters."}
          </p>
        ) : (
          <List label="Issues">
            {shown.map((row) => (
              <IssueItem
                key={issueId(row.issue)}
                row={row}
                selected={chosen === row}
                onPick={() => setPicked(issueId(row.issue))}
              />
            ))}
          </List>
        )}
      </section>
      {chosen !== null && (
        <IssueDetail
          key={picked}
          row={chosen}
          columns={tracked.columns}
          onClose={() => setPicked(null)}
          onStartChat={() => onStartChat(chosen.issue, workflowFor(chosen.issue))}
        />
      )}
      {editing && <BoardColumns sources={tracked.sources} onClose={() => setEditing(false)} />}
    </div>
  );
}

function IssueItem({
  row,
  selected,
  onPick,
}: {
  row: IssueRow;
  selected: boolean;
  onPick(): void;
}) {
  const { issue, chats } = row;
  const label = issueLabel(issue.key, issue.repo);
  return (
    <ListRow
      title={issue.title}
      selected={selected}
      leading={<Badge data-source={issue.source}>{SOURCE_NAMES[issue.source]}</Badge>}
      detail={[label, issue.status, ...issue.labels].filter(Boolean).join(" · ")}
      meta={
        <>
          {issue.subIssues !== null && (
            <span title="Sub-issues closed">
              {issue.subIssues.closed}/{issue.subIssues.total}
            </span>
          )}
          {chats.length > 0 && <Badge tone="accent">Chat</Badge>}
        </>
      }
      onClick={onPick}
    />
  );
}

function IssueDetail({
  row,
  columns,
  onClose,
  onStartChat,
}: {
  row: IssueRow;
  columns: string[];
  onClose(): void;
  onStartChat(): void;
}) {
  const reveal = useReveal();
  const [moveError, setMoveError] = useState<string | null>(null);
  const { issue, chats } = row;
  const label = issueLabel(issue.key, issue.repo);
  const chat = chats.at(-1);
  const facts = [
    SOURCE_NAMES[issue.source],
    issue.state === "open" ? "Open" : "Closed",
    issue.status,
    issue.milestone,
    issue.assignees.length > 0 ? `Assigned to ${issue.assignees.join(", ")}` : null,
    ...(issue.also ?? []).map(
      (twin) => `Also ${SOURCE_NAMES[twin.source]} ${issueLabel(twin.key, twin.repo)}`,
    ),
  ].filter(Boolean);
  return (
    <section className="issue-detail" aria-label={`${label} ${issue.title}`}>
      <header>
        <h3>
          <span className="number">{label}</span> {issue.title}
        </h3>
        <IconButton icon="close" label="Close the issue" onClick={onClose} />
      </header>
      <p className="issue-facts">{facts.join(" · ")}</p>
      {issue.labels.length > 0 && (
        <p className="issue-labels">
          {issue.labels.map((name) => (
            <Badge key={name}>{name}</Badge>
          ))}
        </p>
      )}
      {columns.length > 0 && (
        <Field label="Column" error={moveError}>
          <select
            value={issue.column ?? ""}
            onChange={(event) => {
              const column = event.target.value;
              setMoveError(null);
              window.openfleet.issues
                .moveTo(issue.source, issue.key, column, issue.repo)
                .catch((failure: unknown) => setMoveError(problem(failure)));
            }}
          >
            {(issue.column ?? null) === null && (
              <option value="" disabled>
                Unmapped
              </option>
            )}
            {columns.map((column) => (
              <option key={column} value={column}>
                {column}
              </option>
            ))}
          </select>
        </Field>
      )}
      <div className="issue-actions">
        <Button variant="primary" onClick={onStartChat}>
          Start a chat for this issue
        </Button>
        {chat !== undefined && (
          <Button
            onClick={() => {
              selectAgent(chat);
              reveal("chat");
            }}
          >
            Open chat
          </Button>
        )}
      </div>
      {/* The tracker's text, shown as text: never markup. */}
      <div className="issue-body">{issue.body.trim() || "No description."}</div>
    </section>
  );
}

/** Linear isn't on: its team's key and an API key turn it on (ADR 0015). The key goes to the
 *  keychain and never comes back; one already kept needn't be given again. */
function ConnectLinear() {
  const [open, setOpen] = useState(false);
  const [team, setTeam] = useState("");
  const [key, setKey] = useState("");
  const [kept, setKept] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let current = true;
    window.openfleet.issues
      .hasLinearKey()
      .then((has) => current && setKept(has))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [open]);

  if (!open) {
    return (
      <Button variant="ghost" onClick={() => setOpen(true)}>
        Connect Linear…
      </Button>
    );
  }

  async function connect(event: FormEvent) {
    event.preventDefault();
    const name = team.trim().toUpperCase();
    if (!isTeamKey(name)) {
      setError(`${name || "An empty key"} isn't a Linear team key, such as ENG.`);
      return;
    }
    if (!kept && key.trim() === "") {
      setError("Linear needs an API key.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (key.trim() !== "") await window.openfleet.issues.saveLinearKey(key.trim());
      const settings: TrackerSettings = await window.openfleet.issues.settings();
      await window.openfleet.issues.saveSettings({
        ...settings,
        linear: { ...settings.linear, on: true, team: name },
      });
      await window.openfleet.issues.refresh();
      setOpen(false);
    } catch (failure) {
      setError(problem(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="connect-linear" aria-label="Connect Linear" onSubmit={connect}>
      <Field label="Team key">
        <input value={team} placeholder="ENG" onChange={(event) => setTeam(event.target.value)} />
      </Field>
      <Field label="API key" hint={kept ? "A key is kept: leave this empty to use it." : undefined}>
        <input
          type="password"
          value={key}
          autoComplete="off"
          onChange={(event) => setKey(event.target.value)}
        />
      </Field>
      {error !== null && (
        <p className="source-error" role="alert">
          {error}
        </p>
      )}
      <div className="issue-actions">
        <Button variant="primary" type="submit" disabled={busy}>
          Connect
        </Button>
        <Button variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
