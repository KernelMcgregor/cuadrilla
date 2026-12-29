// The bar over the conversation once the chat rests, or while it shows one agent's: everyone, the
// lead alone, or one of its workers. While they work, each is with where it is.

import { useContext } from "react";

import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import type { AgentView } from "../tasks/state";
import { Face, type Who } from "./Lines";
import { ShortenContext } from "./paths";
import type { Worker } from "./Progress";

export function Showing({
  shown,
  lead,
  workers,
  who,
  about,
  resting,
  folds,
  onShow,
}: {
  /** Null: everyone. */
  shown: string | null;
  /** The chat's lead. */
  lead: string;
  workers: readonly Worker[];
  who: Who;
  /** What the agent shown runs on: "Codex · GPT-5.2"; null for an archived one. */
  about: { agent: AgentView; runsOn: string } | null;
  /** Nobody is at work: the names are enough. */
  resting: boolean;
  /** Folds every turn, or opens them all when they are folded; null: no turns show. */
  folds: { folded: boolean; toggle(): void } | null;
  onShow(id: string | null): void;
}) {
  const shorten = useContext(ShortenContext);
  const job = shown === null ? null : who.job(shown);
  return (
    <div className="showing" role="group" aria-label="Showing" data-resting={resting}>
      <span>Showing</span>
      <button
        type="button"
        className="pill"
        aria-pressed={shown === null}
        onClick={() => onShow(null)}
      >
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
          {!resting && <Face who={who} id={worker.id} size="line" />}
          <span className="name">
            {worker.id === lead ? `${who.name(lead)} only` : who.name(worker.id)}
          </span>
          {!resting && <RoleChip role={who.job(worker.id)?.role} />}
          {!resting && <span className="where">{where(worker)}</span>}
        </button>
      ))}
      <span className="showing-end">
        {about !== null && (
          <span>
            {who.name(about.agent.id)} runs on {about.runsOn}
          </span>
        )}
        {folds !== null && (
          <Button variant="link" onClick={folds.toggle}>
            {folds.folded ? "Unfold all" : "Fold all"}
          </Button>
        )}
      </span>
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
