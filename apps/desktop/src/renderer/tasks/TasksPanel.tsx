// The Tasks panel: every project's agents as a live tree, each with its status, model, context
// and whether it waits on you, the actions agentd already has for one agent, its session, a
// terminal in its worktree, and a new task.

import { useState, type FormEvent } from "react";

import { useReveal } from "../layout/reveal";
import { Badge, Dot } from "../design/Badge";
import { Button } from "../design/Button";
import { Menu } from "../design/Menu";
import { selectAgent } from "../session/selection";
import { openTerminal, takeOverAgent } from "../terminal/selection";
import { NewTaskDialog } from "./NewTaskDialog";
import type { AgentView, LiveState, ProviderView } from "./state";
import { agentTree, contextLabel, statusOf, statusTone, waitingOnYou } from "./tree";
import { useLiveState } from "./useLiveState";

const agentPath = (agent: AgentView, action: string) =>
  `/api/agents/${encodeURIComponent(agent.id)}/${action}`;

export function TasksPanel() {
  const { state, running, starts } = useLiveState();
  const [creating, setCreating] = useState(false);
  if (state === null) return <p className="placeholder">Waiting for the service…</p>;
  return (
    <div className="tasks" data-stale={!running}>
      <div className="tasks-bar">
        <Button variant="primary" onClick={() => setCreating(true)} disabled={!running}>
          New task
        </Button>
      </div>
      {creating && (
        <NewTaskDialog state={state} starts={starts} onClose={() => setCreating(false)} />
      )}
      {!running && (
        <p className="stale">The service is not running; this may be out of date.</p>
      )}
      {state.projects.length === 0 ? (
        <p className="placeholder">No projects yet.</p>
      ) : (
        state.projects.map((project) => (
          <ProjectTree
            key={project.name}
            name={project.name}
            agents={project.agents}
            state={state}
          />
        ))
      )}
    </div>
  );
}

function ProjectTree({
  name,
  agents,
  state,
}: {
  name: string;
  agents: AgentView[];
  state: LiveState;
}) {
  const rows = agentTree(agents, state.archived);
  const waiting = waitingOnYou(state);
  return (
    <section className="project" aria-label={name}>
      <h3>{name}</h3>
      {rows.length === 0 ? (
        <p className="placeholder">No agents yet.</p>
      ) : (
        <ul className="agents" aria-label={`Agents of ${name}`}>
          {rows.map(({ agent, depth }) => (
            <AgentRow
              key={agent.id}
              agent={agent}
              depth={depth}
              waiting={waiting.has(agent.id)}
              provider={state.providers.find((p) => p.name === agent.provider)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

type Mode = { kind: "idle" } | { kind: "confirm-archive"; reason: string } | { kind: "model" };

function AgentRow({
  agent,
  depth,
  waiting,
  provider,
}: {
  agent: AgentView;
  depth: number;
  waiting: boolean;
  provider: ProviderView | undefined;
}) {
  const [mode, setMode] = useState<Mode>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const reveal = useReveal();
  const status = statusOf(agent);
  const context = contextLabel(agent.context);
  const nameId = `agent-${agent.id}-name`;
  const openSession = () => {
    selectAgent(agent.id);
    reveal("session");
  };

  async function run(action: () => Promise<void>) {
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  const call = (action: string, body: unknown = {}) =>
    window.openfleet.agentd.call("POST", agentPath(agent, action), body);

  const archive = () =>
    run(async () => {
      const reply = (await call("archive")) as { confirm?: unknown } | null;
      if (typeof reply?.confirm === "string") {
        setMode({ kind: "confirm-archive", reason: reply.confirm });
      }
    });

  return (
    <li
      className="agent"
      aria-labelledby={nameId}
      data-depth={depth}
      style={{ paddingLeft: `${4 + depth * 16}px` }}
    >
      <div className="line">
        <Dot tone={statusTone(agent)} data-testid="status" data-status={status} title={status} />
        <button type="button" className="name" id={nameId} onClick={openSession}>
          {agent.name}
        </button>
        <span className="role">{agent.role}</span>
        {agent.model !== null && <span className="model">{agent.model}</span>}
        {context !== null && <span className="context">{context}</span>}
        {waiting && <Badge tone="waiting">Waiting on you</Badge>}
        {agent.paused_by_user && (
          <Badge title="Its turns wait until it is handed back">Taken over</Badge>
        )}
        <Menu
          label={`Actions for ${agent.name}`}
          items={[
            ["Open session", openSession],
            ["Stop", () => run(async () => void (await call("stop")))],
            ["Compact", () => run(async () => void (await call("compact")))],
            ["Archive", archive],
            ["Change model", () => setMode({ kind: "model" })],
            ["Open terminal", () => run(() => openTerminal(agent.id, () => reveal("terminal")))],
            ["Take over", () => run(() => takeOverAgent(agent.id, () => reveal("terminal")))],
          ]}
        />
      </div>
      {mode.kind === "confirm-archive" && (
        <div className="ask" role="alertdialog" aria-label={`Archive ${agent.name}?`}>
          <p>
            {mode.reason}. Archiving keeps the branch, worktree and conversation; it only hides
            the agent.
          </p>
          <button
            type="button"
            onClick={() =>
              run(async () => {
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
          provider={provider}
          onCancel={() => setMode({ kind: "idle" })}
          onSave={(changes) =>
            run(async () => {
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
    </li>
  );
}

/** The model and effort the agent's next turns run with; empty means the default (null). */
function ModelForm({
  agent,
  provider,
  onSave,
  onCancel,
}: {
  agent: AgentView;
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
    <form className="model-form" aria-label={`Model of ${agent.name}`} onSubmit={submit}>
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
          {provider?.efforts.map((name) => (
            <option key={name} value={name}>
              {name}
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
