// What the chat's lead runs on, in the composer: its program and model, and a menu of the
// program's models. A choice counts from its next turn on.

import { useState } from "react";

import { runsOn } from "../chats/models";
import { Menu } from "../design/Menu";
import type { AgentView, LiveState } from "../tasks/state";

export function LeadModel({ agent, state }: { agent: AgentView; state: LiveState | null }) {
  const [error, setError] = useState<string | null>(null);
  const models = state?.providers.find((each) => each.name === agent.provider)?.models ?? [];
  const words = runsOn(state, agent);
  if (models.length === 0) return <span className="when">{words}</span>;

  async function pick(model: string) {
    setError(null);
    try {
      const path = `/api/agents/${encodeURIComponent(agent.id)}/model`;
      await window.openfleet.agentd.call("POST", path, { model });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  return (
    <>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <Menu
        label={`Model: ${words}`}
        text={
          <>
            {words} <span className="caret" aria-hidden="true">
              ▾
            </span>
          </>
        }
        items={models.map((each) => [
          each.label,
          () => void pick(each.value),
          each.value === agent.model,
        ])}
      />
    </>
  );
}
