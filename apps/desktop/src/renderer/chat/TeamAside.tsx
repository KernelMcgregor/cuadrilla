// Beside the conversation once the chat rests: each agent of its team, what it was for, how long it
// worked and what it changed (`GET /api/projects/<name>/chats/<id>/team`, core/team_view.py in
// services/agentd). Picking one shows its own conversation.

import { useContext } from "react";

import { Dot, type Tone } from "../design/Badge";
import { took } from "../workflows/runs";
import { Face, type Who } from "./Lines";
import { ShortenContext } from "./paths";
import { TONES, type Worker } from "./Progress";
import { isObject, resultOf } from "./result";
import { LEADS } from "./TurnItem";
import { spoken } from "./words";

/** What an agent did, of the route's fields those that show here. */
export interface Did {
  seconds: number;
  repos: string[];
  files: number;
  /** What its answer came to, for one that only judged: "approved". */
  verdict: string | null;
}

export function asTeam(raw: unknown): ReadonlyMap<string, Did> | null {
  if (!isObject(raw) || !Array.isArray(raw.agents)) return null;
  return new Map(
    raw.agents.filter(isObject).map((agent) => {
      const answer = isObject(agent.result) ? agent.result.answer : null;
      const status = resultOf(isObject(answer) ? answer.data : null).status?.text ?? null;
      const did: Did = {
        seconds: Number(agent.worked_seconds) || 0,
        repos: Array.isArray(agent.repos) ? agent.repos.map(String) : [],
        files: Array.isArray(agent.files) ? agent.files.length : 0,
        verdict: status === null || status === "Done" ? null : status.toLowerCase(),
      };
      return [String(agent.agent_id), did];
    }),
  );
}

const lasted = (seconds: number) =>
  took(new Date(0).toISOString(), new Date(seconds * 1000).toISOString());

function standing(status: string, did: Did | undefined): string {
  return [
    spoken(status),
    did && did.seconds > 0 && lasted(did.seconds),
    did && did.files > 0 && did.repos.join(", "),
    did && did.files > 0 && `${did.files} ${did.files === 1 ? "file" : "files"}`,
    did && did.files === 0 && did.verdict,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function TeamAside({
  workers,
  lead,
  who,
  team,
  onShow,
}: {
  workers: readonly Worker[];
  /** The chat's lead. */
  lead: string;
  who: Who;
  /** Null or undefined: not read, or an older agentd. */
  team: ReadonlyMap<string, Did> | null | undefined;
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
          {workers.map(({ id, status }) => {
            const name = who.name(id);
            const job = who.job(id) ?? (id === lead ? LEADS : null);
            const tone = (TONES[status] as Exclude<Tone, "merged"> | undefined) ?? "done";
            return (
              <li key={id} className="card" aria-label={name}>
                <div className="card-head">
                  <Face who={who} id={id} size="md" />
                  <button
                    type="button"
                    className="name"
                    title={`Show ${name}'s conversation`}
                    onClick={() => onShow(id)}
                  >
                    {name}
                  </button>
                  <Dot tone={tone} />
                </div>
                {job !== null && <p className="purpose">{shorten(job.purpose)}</p>}
                <p className="standing">{standing(status, team?.get(id))}</p>
              </li>
            );
          })}
        </ul>
      </div>
    </aside>
  );
}
