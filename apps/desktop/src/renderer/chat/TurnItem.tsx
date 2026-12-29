// One agent's turn in the conversation (turns.ts): who it is and what for, how long it took and
// when. While it runs it is open; once over it is folded to its last message and what came of it.

import { useContext, type ReactNode } from "react";

import { Badge, Dot } from "../design/Badge";
import { Icon } from "../design/Icon";
import { Markdown } from "../design/Markdown";
import { took } from "../workflows/runs";
import type { Job } from "../team/team";
import { Face, type Who } from "./Lines";
import { ShortenContext } from "./paths";
import type { Line } from "./record";
import { resultOf } from "./result";
import { did, failed, lastOf, type Turn } from "./turns";
import { clock } from "./words";

/** What a lead is for, where it has others to lead. */
export const LEADS: Job = {
  role: "lead",
  purpose: "Plans the task, splits it and checks the result",
};

export function TurnItem({
  turn,
  who,
  job,
  open,
  kept,
  onFold,
  children,
}: {
  turn: Turn;
  who: Who;
  job: Job | null;
  open: boolean;
  /** What still shows of it once it is folded: its plan, the files it handed over. */
  kept: ReactNode;
  onFold(open: boolean): void;
  /** Draws one of its lines. */
  children(line: Line): ReactNode;
}) {
  const shorten = useContext(ShortenContext);
  const name = who.name(turn.agentId);
  const last = open ? null : lastOf(turn);
  const came = open ? [] : did(turn);
  return (
    <li className="turn" aria-label={`${name}'s turn`} data-open={open}>
      <div className="turn-head">
        <Face who={who} id={turn.agentId} size="lg" />
        <strong className="name">{name}</strong>
        {job !== null && <Badge>{job.role}</Badge>}
        {job !== null && (
          <span className="purpose" title={shorten(job.purpose)}>
            {shorten(job.purpose)}
          </span>
        )}
        <span className="turn-end">
          {turn.running ? (
            <span className="at-work">
              <Dot tone="working" />
              working
            </span>
          ) : (
            Date.parse(turn.ended ?? "") - Date.parse(turn.started) >= 1000 && (
              <span>{took(turn.started, turn.ended)}</span>
            )
          )}
          <time>{clock(turn.started)}</time>
          <button
            type="button"
            className="fold-toggle"
            aria-expanded={open}
            aria-label={`What ${name} did`}
            onClick={() => onFold(!open)}
          >
            <Icon name="collapsed" size="sm" />
          </button>
        </span>
      </div>
      {open ? (
        <ol className="turn-lines">{turn.lines.map(children)}</ol>
      ) : (
        <div className="turn-last">
          {last !== null && (
            <ol>
              {last.type === "reply" ? (
                <Said line={last} name={name}>
                  {children(last)}
                </Said>
              ) : (
                children(last)
              )}
            </ol>
          )}
          {kept}
          {(came.length > 0 || failed(turn)) && (
            <p className="came">
              {came.join(" · ")}
              {came.length > 0 && failed(turn) && " · "}
              {failed(turn) && <span data-outcome="failed">last command failed</span>}
            </p>
          )}
        </div>
      )}
    </li>
  );
}

/** The last message; of a structured answer its summary, as the card is what the turn holds. */
function Said({
  line,
  name,
  children,
}: {
  line: Extract<Line, { type: "reply" }>;
  name: string;
  children: ReactNode;
}) {
  const shorten = useContext(ShortenContext);
  const { answer } = line.entry;
  const { status, summary } = resultOf(answer?.data);
  if (answer === null || (status === null && summary === null)) return children;
  const text = [status && `**${status.text}.**`, summary].filter(Boolean).join(" ");
  return (
    <li className="line agent" aria-label={name}>
      <Markdown text={text} shorten={shorten} />
    </li>
  );
}
