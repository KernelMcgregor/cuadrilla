// Beside the conversation once the chat rests: each agent of its team, what it was for, how long it
// worked and what it changed (`GET /api/projects/<name>/chats/<id>/team`, core/team_view.py in
// services/agentd). Picking one shows its own conversation, or its details in a pane beside this
// where there is room.

import { useContext } from "react";

import { Dot, type Tone } from "../design/Badge";
import { verdict, worked, type AgentWork } from "../team/work";
import { Face, type Who } from "./Lines";
import { ShortenContext } from "./paths";
import { TONES, type Worker } from "./Progress";
import { LEADS } from "./TurnItem";
import { spoken } from "./words";

/** What a lead with workers did: it planned their work, and checked it if it went on after them. */
function led(lead: Worker, workers: readonly Worker[]): string {
  const others = workers.filter((each) => each.id !== lead.id && each.last !== null);
  const after = others.every((each) => Date.parse(each.last!) <= Date.parse(lead.last ?? ""));
  return others.length > 0 && after ? "planned, checked" : "planned";
}

function standing(status: string, work: AgentWork | undefined): string {
  const files = work?.files.length ?? 0;
  return [
    spoken(status),
    work && worked(work.worked_seconds),
    work && files > 0 && work.repos.join(", "),
    files > 0 && `${files} ${files === 1 ? "file" : "files"}`,
    work && files === 0 && verdict(work),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function TeamAside({
  workers,
  lead,
  who,
  team,
  picked = null,
  onShow,
}: {
  workers: readonly Worker[];
  /** The chat's lead. */
  lead: string;
  who: Who;
  /** Null or undefined: not read, or an older agentd. */
  team: ReadonlyMap<string, AgentWork> | null | undefined;
  /** Whose details are beside it. */
  picked?: string | null;
  onShow(id: string): void;
}) {
  const shorten = useContext(ShortenContext);
  return (
    <aside className="progress team-aside" aria-label="Team">
      <header>
        <h3>Team</h3>
        <span>{workers.length} agents</span>
      </header>
      <div className="progress-body">
        <ul className="cards">
          {workers.map((worker) => {
            const { id, status } = worker;
            const name = who.name(id);
            const job = who.job(id) ?? (id === lead ? LEADS : null);
            const tone = (TONES[status] as Exclude<Tone, "merged"> | undefined) ?? "done";
            return (
              <li key={id} className="card" aria-label={name} data-picked={id === picked || undefined}>
                <div className="card-head">
                  <Face who={who} id={id} size="md" />
                  <button
                    type="button"
                    className="name"
                    title={`Show what ${name} did`}
                    aria-current={id === picked || undefined}
                    onClick={() => onShow(id)}
                  >
                    {name}
                  </button>
                  <Dot pulses tone={tone} />
                </div>
                {job !== null && <p className="purpose">{shorten(job.purpose)}</p>}
                <p className="standing">
                  {id === lead && status === "done"
                    ? `Done · ${led(worker, workers)}`
                    : standing(status, team?.get(id))}
                </p>
              </li>
            );
          })}
        </ul>
      </div>
    </aside>
  );
}
