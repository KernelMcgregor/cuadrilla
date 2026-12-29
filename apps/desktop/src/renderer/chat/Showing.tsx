// The bar over the conversation while it shows one agent's: everyone, or each of the chat's agents
// with where it is. Everyone puts the bar away.

import { useContext } from "react";

import { Badge } from "../design/Badge";
import type { AgentView } from "../tasks/state";
import { Face, type Who } from "./Lines";
import { ShortenContext } from "./paths";
import type { Worker } from "./Progress";

export function Showing({
  shown,
  workers,
  who,
  about,
  onShow,
}: {
  shown: string;
  workers: readonly Worker[];
  who: Who;
  /** What the agent shown runs on: "Codex · GPT-5.2"; null for an archived one. */
  about: { agent: AgentView; runsOn: string } | null;
  onShow(id: string | null): void;
}) {
  const shorten = useContext(ShortenContext);
  const job = who.job(shown);
  return (
    <div className="showing" role="group" aria-label="Showing">
      <span>Showing</span>
      <button type="button" className="pill" aria-pressed={false} onClick={() => onShow(null)}>
        Everyone
      </button>
      {workers.map((worker) => (
        <button
          key={worker.id}
          type="button"
          className="pill"
          aria-pressed={worker.id === shown}
          title={shorten(who.job(worker.id)?.purpose ?? "") || undefined}
          onClick={() => onShow(worker.id)}
        >
          <Face who={who} id={worker.id} size="line" />
          <span className="name">{who.name(worker.id)}</span>
          <RoleChip role={who.job(worker.id)?.role} />
          <span className="where">{where(worker)}</span>
        </button>
      ))}
      {about !== null && (
        <span className="about">
          {who.name(about.agent.id)} runs on {about.runsOn}
        </span>
      )}
      {job !== null && <p className="purpose">{shorten(job.purpose)}</p>}
    </div>
  );
}

const RoleChip = ({ role }: { role?: string }) => (role === undefined ? null : <Badge>{role}</Badge>);

/** Where the agent is, in a word: its step, waiting, or how it ended. */
function where({ status, waits, doing }: Worker): string {
  if (waits.length > 0) return "waiting";
  if (doing?.step) return `${doing.step.at}/${doing.step.of}`;
  return status === "running" ? "working" : status;
}
