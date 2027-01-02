// What you can do with one agent: stop, compact or archive it, change its model, open a terminal
// in its worktree or take it over. The menu is on the agent's card in the Team tab, in the Chat
// tab's header for a chat with one agent, and on the card of an agent outside any chat.

import { useState, type FormEvent, type ReactNode } from "react";

import { Badge } from "../design/Badge";
import { Menu, type MenuItem } from "../design/Menu";
import { useReveal } from "../layout/reveal";
import { selectAgent } from "../session/selection";
import type { AgentView, LiveState, ProviderView } from "../tasks/state";
import { contextLabel } from "../tasks/tree";
import { openTerminal, takeOverAgent } from "../terminal/selection";

type Mode = { kind: "idle" } | { kind: "confirm-archive"; reason: string } | { kind: "model" };

/** The agent's menu, its items for a menu of more, and what they open below: a question, the model's form or an error. */
export function useAgentActions(
  agent: AgentView,
  state: LiveState | null,
  /** As the app calls it (team.ts, `shownName`). */
  name: string,
): { menu: ReactNode; items: MenuItem[]; below: ReactNode } {
  const [mode, setMode] = useState<Mode>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const reveal = useReveal();
  /** The Terminal tab is the open chat's: the agent's chat opens with it. */
  const showTerminal = () => {
    selectAgent(agent.id);
    reveal("terminal");
  };

  async function run(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  const call = (action: string, body: unknown = {}) =>
    window.openfleet.agentd.call(
      "POST",
      `/api/agents/${encodeURIComponent(agent.id)}/${action}`,
      body,
    );

  const archive = () =>
    run(async () => {
      const reply = (await call("archive")) as { confirm?: unknown } | null;
      if (typeof reply?.confirm === "string") {
        setMode({ kind: "confirm-archive", reason: reply.confirm });
      }
    });

  const items: MenuItem[] = [
    ["Stop", () => void run(() => call("stop"))],
    ["Compact", () => void run(() => call("compact"))],
    ["Archive", () => void archive()],
    ["Change model", () => setMode({ kind: "model" })],
    ["Open terminal", () => void run(() => openTerminal(agent.id, showTerminal))],
    ["Take over", () => void run(() => takeOverAgent(agent.id, showTerminal))],
  ];
  const menu = <Menu label={`Actions for ${name}`} items={items} />;
  const below = (
    <>
      {mode.kind === "confirm-archive" && (
        <div className="agent-ask" role="alertdialog" aria-label={`Archive ${name}?`}>
          <p>
            {mode.reason}. Archiving keeps the branch, worktree and conversation; it only hides
            the agent.
          </p>
          <button
            type="button"
            onClick={() =>
              void run(async () => {
                await call("archive", { confirm: true });
                setMode({ kind: "idle" });
              })
            }
          >
            Archive anyway
          </button>
          <button type="button" onClick={() => setMode({ kind: "idle" })}>
            Cancel
          </button>
        </div>
      )}
      {mode.kind === "model" && (
        <ModelForm
          agent={agent}
          name={name}
          provider={state?.providers.find((each) => each.name === agent.provider)}
          onCancel={() => setMode({ kind: "idle" })}
          onSave={(changes) =>
            void run(async () => {
              if (Object.keys(changes).length > 0) await call("model", changes);
              setMode({ kind: "idle" });
            })
          }
        />
      )}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
  return { menu, items, below };
}

/** How full the agent's conversation is, and whether you have taken it over. */
export function AgentMarks({ agent }: { agent: AgentView }) {
  const context = contextLabel(agent.context);
  return (
    <>
      {context !== null && <span className="note">{context}</span>}
      {agent.paused_by_user && (
        <Badge title="Its turns wait until it is handed back">Taken over</Badge>
      )}
    </>
  );
}

/** The model and effort the agent's next turns run with; empty means the default (null). */
function ModelForm({
  agent,
  name,
  provider,
  onSave,
  onCancel,
}: {
  agent: AgentView;
  name: string;
  provider: ProviderView | undefined;
  onSave(changes: { model?: string | null; effort?: string | null }): void;
  onCancel(): void;
}) {
  // The fields start at what the next turn runs with, which may be inherited (the project's,
  // the default). Only an edited field is sent: agentd keeps a missing one as it is, so an
  // untouched field doesn't pin an inherited value as the agent's own.
  const [model, setModel] = useState(agent.model ?? "");
  const [effort, setEffort] = useState(agent.effort ?? "");
  const listId = `agent-${agent.id}-models`;
  function submit(event: FormEvent) {
    event.preventDefault();
    const changes: { model?: string | null; effort?: string | null } = {};
    if (model.trim() !== (agent.model ?? "")) changes.model = model.trim() || null;
    if (effort !== (agent.effort ?? "")) changes.effort = effort || null;
    onSave(changes);
  }
  return (
    <form className="agent-ask" aria-label={`Model of ${name}`} onSubmit={submit}>
      <label>
        Model
        <input list={listId} value={model} onChange={(event) => setModel(event.target.value)} />
      </label>
      <datalist id={listId}>
        {provider?.models.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </datalist>
      <label>
        Effort
        <select value={effort} onChange={(event) => setEffort(event.target.value)}>
          <option value="">Default</option>
          {provider?.efforts.map((each) => (
            <option key={each} value={each}>
              {each}
            </option>
          ))}
        </select>
      </label>
      <button type="submit">Save</button>
      <button type="button" onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}
