// The Issues view as a board (ADR 0015): your columns side by side, each with its cards, and
// Unmapped first while a status isn't placed. A card says its source, ID, title, sub-issue
// progress and the chat's lead working on it, with its state. Dragging a card to a column gives
// its issue the status placed there; the issue's detail does the same from the keyboard. A card
// that moved since the last read slides to its place with a short highlight, or only fades in
// with Reduce Motion; the Live list says who moved what.

import { type DragEvent, useLayoutEffect, useRef, useState } from "react";

import { issueLabel } from "../../main/issueRules";
import type { IssueMove } from "../../main/trackers";
import { problem } from "../chats/api";
import { Badge, Dot } from "../design/Badge";
import type { AgentView, LiveState } from "../tasks/state";
import { statusOf, statusTone } from "../tasks/tree";
import { useLiveState } from "../tasks/useLiveState";
import { columnsOf, highlightOf, movedCards, placesOf } from "./board";
import { issueId, type IssueRow, SOURCE_NAMES } from "./issues";

/** How long a moved card stays highlighted. */
export const HIGHLIGHT_MS = 1600;
const SLIDE_MS = 280;
const DRAGGED = "application/x-cuadrilla-issue";

const agentsOf = (state: LiveState | null): AgentView[] =>
  state?.projects.flatMap((project) => project.agents) ?? [];

export function Board({
  rows,
  columns,
  picked,
  onPick,
}: {
  rows: IssueRow[];
  columns: string[];
  picked: string | null;
  onPick(id: string): void;
}) {
  const { state } = useLiveState();
  const agents = agentsOf(state);
  const [moved, setMoved] = useState<ReadonlySet<string>>(new Set());
  const [over, setOver] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const places = useRef<Map<string, string | null> | null>(null);
  const cards = useRef(new Map<string, HTMLElement>());
  const rects = useRef(new Map<string, DOMRect>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Before the browser paints: a moved card starts where it was and slides to its place.
  useLayoutEffect(() => {
    const now = placesOf(rows);
    const changed = places.current === null ? [] : movedCards(places.current, now);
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
    setMoved(new Set(changed));
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => setMoved(new Set()), HIGHLIGHT_MS);
  }, [rows]);

  useLayoutEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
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

  return (
    <div className="board">
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="board-columns">
        {columnsOf(rows, columns).map(({ name, cards: inColumn }) => (
          <section
            key={name ?? "\u0000unmapped"}
            className="board-column"
            aria-label={name ?? "Unmapped"}
            data-unmapped={name === null || undefined}
            data-over={(name !== null && over === name) || undefined}
            onDragOver={(event) => {
              if (name === null || !event.dataTransfer.types.includes(DRAGGED)) return;
              event.preventDefault();
              setOver(name);
            }}
            onDragLeave={() => setOver((now) => (now === name ? null : now))}
            onDrop={(event) => name !== null && void drop(event, name)}
          >
            <header>
              <h3>{name ?? "Unmapped"}</h3>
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
                      selected={picked === id}
                      moved={moved.has(id) ? highlight : undefined}
                      onPick={() => onPick(id)}
                    />
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

function Card({
  row,
  agents,
  selected,
  moved,
  onPick,
}: {
  row: IssueRow;
  agents: AgentView[];
  selected: boolean;
  moved: "slide" | "fade" | undefined;
  onPick(): void;
}) {
  const { issue, chats } = row;
  const label = issueLabel(issue.key, issue.repo);
  const lead = chats.at(-1);
  const agent = lead === undefined ? undefined : agents.find((each) => each.id === lead);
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
        <span className="number">{label}</span>{" "}
        {issue.subIssues !== null && (
          <span className="progress" title="Sub-issues closed">
            {issue.subIssues.closed}/{issue.subIssues.total}
          </span>
        )}
      </span>
      <span className="board-card-title">{issue.title}</span>{" "}
      {agent !== undefined ? (
        <span className="board-card-agent">
          <Dot tone={statusTone(agent)} /> {agent.name} · {statusOf(agent)}
        </span>
      ) : (
        lead !== undefined && <Badge tone="accent">Chat</Badge>
      )}
    </button>
  );
}

const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** The cards moved here since the app started, the newest first: who, which, where to. */
export function LiveList({ moves }: { moves: IssueMove[] }) {
  const { state } = useLiveState();
  const agents = agentsOf(state);
  const who = (move: IssueMove) =>
    move.by === "you"
      ? "You"
      : (agents.find((agent) => agent.id === move.agent)?.name ?? move.agent ?? "An agent");
  return (
    <section className="board-live" aria-label="Live">
      <h3>Live</h3>
      {moves.length === 0 ? (
        <p className="placeholder">No card has moved yet.</p>
      ) : (
        <ol>
          {moves.map((move) => (
            <li key={`${move.at}:${issueId(move)}:${move.status}:${move.agent}`}>
              <span>
                {who(move)} moved{" "}
                <span className="number">{issueLabel(move.key, move.repo)}</span> to{" "}
                {move.to ?? "Unmapped"}
              </span>
              <time dateTime={new Date(move.at).toISOString()}>{clock(move.at)}</time>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
