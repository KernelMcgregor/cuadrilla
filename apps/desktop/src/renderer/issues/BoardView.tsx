// The Issues view as a board (ADR 0015): your columns side by side, each with its cards, and
// Unmapped first while a status isn't placed; grouped, a lane of them per source or assignee. A
// card says its source, ID, title, sub-issue progress and the agent at work on it. Dragging a
// card to a column gives its issue the status placed there; the issue's detail does the same from
// the keyboard. A card that moved since the last read slides to its place and stays outlined for
// a minute, or only fades in with Reduce Motion; the Live list says who moved what.

import { type DragEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { issueLabel } from "../../main/issueRules";
import type { IssueMove } from "../../main/trackers";
import { problem } from "../chats/api";
import { agentsOf } from "../chat/record";
import { ago, atWork, teamOf } from "../chats/list";
import { Avatar } from "../design/Avatar";
import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import { Icon } from "../design/Icon";
import { Menu } from "../design/Menu";
import type { AgentView } from "../tasks/state";
import { statusOf } from "../tasks/tree";
import { useLiveState } from "../tasks/useLiveState";
import { chatsWaiting, looks, shownName } from "../team/team";
import {
  columnsOf,
  type Grouping,
  GROUPINGS,
  highlightOf,
  lanesOf,
  isUnmapped,
  movedCards,
  type Place,
  placesOf,
  toneOf,
} from "./board";
import { issueId, type IssueRow, SOURCE_NAMES } from "./issues";

/** How long a card is one that just moved. */
export const HIGHLIGHT_MS = 60_000;
const SLIDE_MS = 280;
const DRAGGED = "application/x-cuadrilla-issue";

export function Board({
  rows: all,
  reads,
  columns,
  picked,
  onPick,
  onColumns,
  children,
}: {
  rows: IssueRow[];
  /** The sources it shows, as its header names them. */
  reads: string[];
  columns: string[];
  picked: string | null;
  onPick(id: string): void;
  /** Opens or closes Columns and statuses, which is given as `children`. */
  onColumns(): void;
  children?: ReactNode;
}) {
  const [grouping, setGrouping] = useState<Grouping>("none");
  const [subIssues, setSubIssues] = useState(true);
  const rows = subIssues ? all : all.filter(({ issue }) => issue.parent === null);
  const { state } = useLiveState();
  const agents = agentsOf(state);
  const waiting = state === null ? NOBODY : chatsWaiting(state);
  const [moved, setMoved] = useState<ReadonlyMap<string, number>>(new Map());
  const [over, setOver] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const places = useRef<ReadonlyMap<string, Place> | null>(null);
  const cards = useRef(new Map<string, HTMLElement>());
  const rects = useRef(new Map<string, DOMRect>());
  /** How many times cards have moved: which move a card's highlight is of. */
  const moves = useRef(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  // Before the browser paints: a moved card starts where it was and slides to its place.
  useLayoutEffect(() => {
    const now = placesOf(all);
    const changed = places.current === null ? [] : movedCards(places.current, now, columns);
    places.current = now;
    const highlight = highlightOf(window.matchMedia?.bind(window));
    for (const id of changed) {
      const card = cards.current.get(id);
      const was = rects.current.get(id);
      if (highlight !== "slide" || !card || !was || typeof card.animate !== "function") continue;
      const is = card.getBoundingClientRect();
      card.animate(
        [
          { transform: `translate(${was.left - is.left}px, ${was.top - is.top}px)` },
          { transform: "none" },
        ],
        { duration: SLIDE_MS, easing: "ease-out" },
      );
    }
    rects.current = new Map(
      [...cards.current].map(([id, card]) => [id, card.getBoundingClientRect()]),
    );
    if (changed.length === 0) return;
    const move = ++moves.current;
    setMoved((before) => new Map([...before, ...changed.map((id) => [id, move] as const)]));
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      // One that moved again since stands out for its own minute.
      setMoved((before) => new Map([...before].filter(([, its]) => its !== move)));
    }, HIGHLIGHT_MS);
    timers.current.add(timer);
  }, [all, columns, grouping, subIssues]);

  useLayoutEffect(
    () => () => {
      for (const timer of timers.current) clearTimeout(timer);
    },
    [],
  );

  const highlight = highlightOf(window.matchMedia?.bind(window));

  async function drop(event: DragEvent, column: string) {
    event.preventDefault();
    setOver(null);
    const id = event.dataTransfer.getData(DRAGGED);
    const row = rows.find((each) => issueId(each.issue) === id);
    if (!row || row.issue.column === column) return;
    try {
      await window.openfleet.issues.moveTo(row.issue.source, row.issue.key, column, row.issue.repo);
      setError(null);
    } catch (failure) {
      setError(problem(failure));
    }
  }

  const lanes = lanesOf(rows, grouping, ({ issue }) =>
    issue.repo === undefined
      ? SOURCE_NAMES[issue.source]
      : `${SOURCE_NAMES[issue.source]} · ${issue.repo}`,
  );

  const unmapped = rows.some((row) => isUnmapped(row, columns));

  /** A lane's columns. `lane`: its name, so that a column is told from the same one of others. */
  const columnsIn = (inLane: IssueRow[], lane: string | null) => (
    <div className="board-columns">
      {columnsOf(inLane, columns, unmapped).map(({ name, cards: inColumn }) => {
        const place = `${lane ?? ""}\n${name ?? ""}`;
        return (
          <section
            key={name ?? "\u0000unmapped"}
            className="board-column"
            aria-label={name ?? "Unmapped"}
            data-unmapped={name === null || undefined}
            data-over={(name !== null && over === place) || undefined}
            onDragOver={(event) => {
              if (name === null || !event.dataTransfer.types.includes(DRAGGED)) return;
              event.preventDefault();
              setOver(place);
            }}
            onDragLeave={(event) => {
              // Over one of its cards, it is still over it.
              if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
              setOver((now) => (now === place ? null : now));
            }}
            onDrop={(event) => name !== null && void drop(event, name)}
          >
            <header data-tone={name === null ? undefined : toneOf(name)}>
              <h4>{name ?? "Unmapped"}</h4>
              <span className="count">{inColumn.length}</span>
            </header>
            <ul aria-label={`${name ?? "Unmapped"} cards`}>
              {inColumn.map((row) => {
                const id = issueId(row.issue);
                return (
                  <li
                    key={id}
                    ref={(card) => {
                      if (card) cards.current.set(id, card);
                      else cards.current.delete(id);
                    }}
                  >
                    <Card
                      row={row}
                      agents={agents}
                      waiting={waiting}
                      selected={picked === id}
                      moved={moved.has(id) ? highlight : undefined}
                      onPick={() => onPick(id)}
                    />
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );

  return (
    <div className="board">
      <header className="issues-head">
        <h3>Board</h3>
        <span>
          {rows.length} {rows.length === 1 ? "issue" : "issues"}
          {reads.length > 0 && ` · ${reads.join(", ")}`}
        </span>
        <div className="board-actions">
          <Menu
            label="Group"
            text={
              <>
                Group: {grouping}
                <span className="opens" aria-hidden>
                  ▾
                </span>
              </>
            }
            items={GROUPINGS.map(([value, text]) => [
              text,
              () => setGrouping(value),
              value === grouping,
            ])}
          />
          <button
            type="button"
            className="board-toggle"
            aria-pressed={subIssues}
            onClick={() => setSubIssues(!subIssues)}
          >
            Show sub-issues
            {subIssues && <Icon name="check" size="sm" />}
          </button>
          <Button
            data-opens-columns
            aria-haspopup="dialog"
            aria-expanded={children !== undefined}
            onClick={onColumns}
          >
            Columns and statuses
          </Button>
        </div>
      </header>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="board-lanes">
        {lanes.map(({ name, rows: inLane }) =>
          name === null ? (
            <div key="all">{columnsIn(inLane, null)}</div>
          ) : (
            <section key={`lane ${name}`} aria-label={name}>
              <h3 className="board-lane">{name}</h3>
              {columnsIn(inLane, name)}
            </section>
          ),
        )}
      </div>
      {children}
    </div>
  );
}

const NOBODY: ReadonlySet<string> = new Set();
const WORDS: Record<string, string> = { running: "working", idle: "working" };

/** Who is at work in the issue's chats, else the last one's lead, with how it stands; null once
 *  that chat has left the live state. */
function workerOf(chats: string[], agents: AgentView[], waiting: ReadonlySet<string>) {
  const busy = chats.findLast((id) => atWork(id, teamOf(id, agents)).length > 0);
  const chat = busy ?? chats.at(-1);
  if (chat === undefined) return null;
  const team = teamOf(chat, agents);
  const agent = atWork(chat, team)[0] ?? team.find((each) => each.id === chat);
  if (agent === undefined) return null;
  const status = statusOf(agent);
  return {
    name: shownName(agent, chat),
    look: looks(team, chat).get(agent.id) ?? 0,
    does: agent.id === chat && waiting.has(chat) ? "waits on you" : (WORDS[status] ?? status),
  };
}

function Card({
  row,
  agents,
  waiting,
  selected,
  moved,
  onPick,
}: {
  row: IssueRow;
  agents: AgentView[];
  /** The chats that wait on you. */
  waiting: ReadonlySet<string>;
  selected: boolean;
  moved: "slide" | "fade" | undefined;
  onPick(): void;
}) {
  const { issue, chats } = row;
  const label = issueLabel(issue.key, issue.repo);
  const worker = workerOf(chats, agents, waiting);
  const done = issue.subIssues === null ? 0 : issue.subIssues.closed / issue.subIssues.total;
  return (
    <button
      type="button"
      className="board-card"
      aria-pressed={selected}
      data-moved={moved}
      data-pending={issue.pending || undefined}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData(DRAGGED, issueId(issue));
        event.dataTransfer.effectAllowed = "move";
      }}
      onClick={onPick}
    >
      <span className="board-card-head">
        <Badge data-source={issue.source}>{SOURCE_NAMES[issue.source]}</Badge>{" "}
        <span className="number">{label}</span>
      </span>{" "}
      <span className="board-card-title">{issue.title}</span>{" "}
      {issue.subIssues !== null && (
        <span className="board-card-progress">
          <span className="bar">
            <span style={{ width: `${Math.round(done * 100)}%` }} />
          </span>
          {issue.subIssues.closed}/{issue.subIssues.total} sub-issues
        </span>
      )}{" "}
      {(worker !== null || moved !== undefined) && (
        <span className="board-card-foot">
          {worker !== null && (
            <>
              <Avatar name={worker.name} look={worker.look} size="line" />
              <span>
                {worker.name} {worker.does}
              </span>
            </>
          )}
          {moved !== undefined && <span className="moved">moved just now</span>}
        </span>
      )}
    </button>
  );
}

/** Goes round every minute, so that what says how long ago it was stays true. */
function useMinutes(on: boolean): void {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => tick((count) => count + 1), 60_000);
    return () => clearInterval(timer);
  }, [on]);
}

const when = (at: number) => ago(new Date(at).toISOString()).replace(/^now$/, "just now");

/** The cards moved here since the app started, the newest first: who, which, where to. */
export function LiveList({ moves }: { moves: IssueMove[] }) {
  const { state } = useLiveState();
  const agents = agentsOf(state);
  useMinutes(moves.length > 0);
  const who = (move: IssueMove) => {
    if (move.by === "you") return "You";
    const agent = agents.find((each) => each.id === move.agent);
    return agent === undefined ? (move.agent ?? "An agent") : shownName(agent, agent.id);
  };
  return (
    <section className="board-live" aria-label="Live">
      <h3>Live</h3>
      {moves.length === 0 ? (
        <p>No card has moved yet.</p>
      ) : (
        <ol>
          {moves.map((move) => (
            <li key={`${move.at}:${issueId(move)}:${move.status}:${move.agent}`}>
              {who(move)} moved {issueLabel(move.key, move.repo)} to {move.to ?? "Unmapped"} ·{" "}
              <time dateTime={new Date(move.at).toISOString()}>{when(move.at)}</time>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
