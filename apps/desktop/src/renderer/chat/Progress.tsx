// The Progress panel beside the conversation: the chat's workflow, then a card per agent with
// its model, a progress bar, its status and its checklist (`checklists.py` in services/agentd).
// A finished agent's card folds.

import { Badge, type Tone } from "../design/Badge";
import type { AgentView } from "../tasks/state";
import { useFold } from "./Lines";
import type { Checklist, ChatSummary, Step } from "./record";

export const FINISHED = new Set(["done", "failed", "stopped", "skipped"]);
export const TONES: Record<string, Tone> = { running: "working", waiting: "waiting", failed: "failed" };

export function Progress({
  chat,
  checklists,
  agents,
}: {
  chat: ChatSummary;
  checklists: Checklist[];
  agents: ReadonlyMap<string, AgentView>;
}) {
  return (
    <aside className="progress" aria-label="Progress">
      <h3>Progress</h3>
      <p className="workflow">
        Workflow <strong>{chat.workflow}</strong>
      </p>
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
