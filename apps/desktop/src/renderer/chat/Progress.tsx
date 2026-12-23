// The Progress panel beside the conversation: the chat's workflow with its steps and the current
// one marked (when it runs one with steps), then a card per agent with its model, a progress
// bar, its status and its checklist (`checklists.py` in services/agentd). A finished agent's
// card folds. A checklist step that gets done is also read out.

import { useState } from "react";

import { Announce } from "../design/Announce";
import { Badge, type Tone } from "../design/Badge";
import type { AgentView } from "../tasks/state";
import type { WorkflowRun } from "../workflows/runs";
import { useFold } from "./Lines";
import { PICKING, type Checklist, type ChatSummary, type Step } from "./record";
import { StepStrip } from "./StepStrip";

export const FINISHED = new Set(["done", "failed", "stopped", "skipped"]);
export const TONES: Record<string, Tone> = { running: "working", waiting: "waiting", failed: "failed" };

export function Progress({
  chat,
  checklists,
  agents,
  run = null,
}: {
  chat: ChatSummary;
  checklists: Checklist[];
  agents: ReadonlyMap<string, AgentView>;
  /** The chat's workflow run with steps; null: it runs none. */
  run?: WorkflowRun | null;
}) {
  const ticked = useTicked(checklists);
  return (
    <aside className="progress" aria-label="Progress">
      <h3>Progress</h3>
      <Announce label="Steps done" text={ticked} />
      <p className="workflow">
        Workflow <strong>{run?.workflow ?? chat.workflow ?? PICKING}</strong>
      </p>
      {run && run.steps.length > 0 && <StepStrip run={run} list />}
      {checklists.length === 0 ? (
        <p className="placeholder">No agents yet.</p>
      ) : (
        <ul className="cards">
          {checklists.map((checklist) => (
            <Card
              key={checklist.agent_id}
              checklist={checklist}
              model={agents.get(checklist.agent_id)?.model ?? null}
            />
          ))}
        </ul>
      )}
    </aside>
  );
}

/** The steps that got done with the latest change, in words; what was done before the panel
 *  showed is no news. */
function useTicked(checklists: Checklist[]): string {
  const [seen, setSeen] = useState(checklists);
  const [text, setText] = useState("");
  if (seen !== checklists) {
    setSeen(checklists);
    const news = ticks(seen, checklists);
    if (news !== "") setText(news);
  }
  return text;
}

function ticks(before: readonly Checklist[], now: readonly Checklist[]): string {
  return now
    .flatMap(({ agent_id, name, steps, done, total }) => {
      const old = before.find((each) => each.agent_id === agent_id);
      if (old === undefined) return [];
      const was = new Set(old.steps.filter((step) => step.state === "done").map((step) => step.text));
      const fresh = steps.filter((step) => step.state === "done" && !was.has(step.text));
      if (fresh.length === 0) return [];
      return [`${name}: ${fresh.map((step) => step.text).join(", ")}, ${done} of ${total} steps done`];
    })
    .join(". ");
}

function Card({ checklist, model }: { checklist: Checklist; model: string | null }) {
  const [open, setOpen] = useFold(!FINISHED.has(checklist.status));
  const { name, status, steps, done, total } = checklist;
  return (
    <li className="card" aria-label={name} data-status={status}>
      <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>
          <span className="name">{name}</span>
          {model && <span className="model">{model}</span>}
          <Badge tone={TONES[status]}>{status}</Badge>
          {total > 0 && (
            <progress
              value={done}
              max={total}
              aria-label={`${name}: ${done} of ${total} steps done`}
            />
          )}
        </summary>
        {steps.length === 0 ? (
          <p className="note">No checklist.</p>
        ) : (
          <Steps steps={steps} />
        )}
      </details>
    </li>
  );
}

export function Steps({ steps }: { steps: Step[] }) {
  return (
    <ol className="checklist">
      {steps.map((step, n) => (
        <li key={n} data-state={step.state}>
          {step.text}
        </li>
      ))}
    </ol>
  );
}
