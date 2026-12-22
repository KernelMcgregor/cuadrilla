// The Session panel: the agent opened from the Tasks panel, its spawn record (routed skills,
// owned paths, the memory it reads) and its session: prompts and replies, tool calls folded into
// groups, and the bus messages and decisions in time order; and a composer to queue a message or
// send it now. New events stream in from the main process; the messages and decisions are read
// again with each live state and after a message is sent.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { Badge } from "../design/Badge";
import { asEntries, memoryPath, type MemoryEntry } from "../memory/memory";
import type { LiveState } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { Composer } from "./Composer";
import { onSelectAgent, selectedAgent } from "./selection";
import {
  appendEvents,
  asSession,
  timeline,
  type BusMessage,
  type DecisionRecord,
  type Session,
  type SessionEvent,
  type TimelineItem,
} from "./session";

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

const clock = (ts: string) => ts.slice(11, 19);

export function SessionPanel() {
  const { state, running, starts } = useLiveState();
  const [agentId, setAgentId] = useState(selectedAgent);
  useEffect(() => onSelectAgent(setAgentId), []);
  if (agentId === null) {
    return <p className="placeholder">Open an agent's session from the Tasks panel.</p>;
  }
  return (
    <AgentSession
      key={agentId}
      agentId={agentId}
      state={state}
      running={running}
      starts={starts}
    />
  );
}

function AgentSession({
  agentId,
  state,
  running,
  starts,
}: {
  agentId: string;
  state: LiveState | null;
  running: boolean;
  starts: number;
}) {
  const [session, setSession] = useState<Session | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [memory, setMemory] = useState<MemoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  // The last event shown: a read after the first asks only for the newer ones.
  const lastEvent = useRef<number | null>(null);

  const read = useCallback(async () => {
    // Only the last read counts: an earlier one may answer after it.
    const ticket = ++latest.current;
    try {
      const after = lastEvent.current ? `?after=${lastEvent.current}` : "";
      const path = `/api/agents/${encodeURIComponent(agentId)}/events${after}`;
      const next = asSession(await window.openfleet.agentd.call("GET", path));
      if (ticket !== latest.current) return;
      if (next === null) throw new Error("agentd sent no session");
      // The events streamed since stay: a read only adds the ones the stream has not brought.
      setSession((now) =>
        now === null ? next : { ...next, events: appendEvents(now.events, next.events) },
      );
      setCursor((now) => now ?? next.events.at(-1)?.id ?? 0);
      setError(null);
    } catch (failure) {
      if (ticket === latest.current) setError(message(failure));
    }
  }, [agentId]);

  // Read on opening, and again with each live state: a message or decision changes no event.
  useEffect(() => {
    void read();
  }, [read, state, starts]);

  useEffect(() => {
    if (cursor === null) return;
    return window.openfleet.agentd.watchEvents(agentId, cursor, (rows) =>
      setSession((now) => now && { ...now, events: appendEvents(now.events, rows as SessionEvent[]) }),
    );
  }, [agentId, cursor]);

  const project =
    session?.agent.project ??
    state?.projects.find((each) => each.agents.some((agent) => agent.id === agentId))?.name ??
    "";
  const ready = session !== null;
  useEffect(() => {
    if (!ready) return;
    let current = true;
    const filters = { project, scope: "" as const, type: "", q: "", all: false };
    window.openfleet.agentd
      .call("GET", memoryPath(filters))
      .then((raw) => current && setMemory(asEntries(raw) ?? []))
      .catch(() => current && setMemory(null));
    return () => {
      current = false;
    };
  }, [project, ready, starts]);

  const names = new Map<string, string>([["user", "you"]]);
  for (const each of state?.projects ?? []) {
    for (const agent of each.agents) names.set(agent.id, agent.name);
  }
  const nameOf = (id: string) => names.get(id) ?? id;

  lastEvent.current = session?.events.at(-1)?.id ?? null;
  const items = session ? timeline(session.events, session.messages, session.decisions) : [];
  const log = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    if (log.current && pinned.current) log.current.scrollTop = log.current.scrollHeight;
  }, [items.length]);

  if (session === null) {
    return error !== null ? (
      <p className="error" role="alert">
        {error}
      </p>
    ) : (
      <p className="placeholder">Reading the session…</p>
    );
  }
  const { agent } = session;
  return (
    <div className="session" data-stale={!running}>
      {!running && <p className="stale">The service is not running; this may be out of date.</p>}
      <header>
        <h3>{agent.name}</h3>
        {agent.role && <span className="role">{agent.role}</span>}
        {agent.status && <span className="status">{agent.status}</span>}
        {agent.model && <span className="model">{agent.model}</span>}
      </header>
      <dl className="spawn" aria-label="Spawn record">
        <dt>Skills</dt>
        <dd>{agent.skills === null ? "Every skill" : agent.skills.join(", ") || "None"}</dd>
        <dt>Owns</dt>
        <dd>{agent.owned_paths === null ? "Anywhere" : agent.owned_paths.join(", ")}</dd>
        <dt>Memory</dt>
        <dd>
          {memory === null ? (
            "–"
          ) : memory.length === 0 ? (
            "No entries"
          ) : (
            <details>
              <summary>
                {memory.length} {memory.length === 1 ? "entry" : "entries"}
              </summary>
              <ul>
                {memory.map((entry) => (
                  <li key={`${entry.scope}:${entry.id}`}>
                    <span className="scope">{entry.scope}</span> {entry.title}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </dd>
      </dl>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {items.length === 0 ? (
        <p className="placeholder">Nothing yet.</p>
      ) : (
        <ol
          className="timeline"
          aria-label={`Session of ${agent.name}`}
          ref={log}
          onScroll={(event) => {
            const box = event.currentTarget;
            pinned.current = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
          }}
        >
          {items.map((item) => (
            <Item key={item.key} item={item} agentId={agentId} nameOf={nameOf} />
          ))}
        </ol>
      )}
      <Composer
        agentId={agentId}
        agentName={agent.name}
        onSent={() => {
          pinned.current = true;
          void read();
        }}
      />
    </div>
  );
}

const ROLE_NAMES = { you: "You", agent: "Agent", error: "Error", system: "Notification" };

function Item({
  item,
  agentId,
  nameOf,
}: {
  item: TimelineItem;
  agentId: string;
  nameOf: (id: string) => string;
}) {
  switch (item.type) {
    case "turn":
      return (
        <li className={`turn ${item.role}`}>
          <span className="when">
            {ROLE_NAMES[item.role]} · {clock(item.ts)}
          </span>
          <div className="body">{item.text}</div>
        </li>
      );
    case "steps":
      return (
        <li className="steps">
          <details>
            <summary>
              {item.steps.length} {item.steps.length === 1 ? "step" : "steps"}
              <span className="last">{item.steps.at(-1)?.text.slice(0, 120)}</span>
            </summary>
            {item.steps.map((step) => (
              <div key={step.id} className={`step ${step.kind}`}>
                {step.text}
              </div>
            ))}
          </details>
        </li>
      );
    case "bus":
      return <Bus message={item.message} agentId={agentId} nameOf={nameOf} />;
    case "decision":
      return <Decision decision={item.decision} />;
  }
}

function Bus({
  message,
  agentId,
  nameOf,
}: {
  message: BusMessage;
  agentId: string;
  nameOf: (id: string) => string;
}) {
  const sent = message.sender_id === agentId;
  const other = nameOf(sent ? message.recipient_id : message.sender_id);
  const state = message.withdrawn_at
    ? "withdrawn"
    : message.delivered_at
      ? null
      : sent
        ? "not read yet"
        : "for its next turn";
  return (
    <li className="bus" data-mode={message.mode}>
      <span className="when">
        {sent ? `To ${other}` : `From ${other}`} · {clock(message.created_at)}
        {message.mode === "blocking" && <Badge tone="waiting">Blocking</Badge>}
        {state !== null && <span className="note">{state}</span>}
      </span>
      <div className="body">{message.body}</div>
    </li>
  );
}

function Decision({ decision }: { decision: DecisionRecord }) {
  const card = decision.questions ?? [];
  return (
    <li className="decision" data-state={decision.state}>
      <span className="when">
        {decision.kind === "plan" ? "Plan review" : "Asked you"} · {clock(decision.created_at)}
        <span className="note">{decision.state}</span>
      </span>
      {card.length > 1 ? (
        <ol className="questions">
          {card.map((asked, n) => (
            <li key={n}>
              <div className="body">{asked.question}</div>
              <Options options={asked.options} recommended={asked.recommendation} />
              {decision.answers?.[n] !== undefined && (
                <div className="answer">Answer: {decision.answers[n]}</div>
              )}
            </li>
          ))}
        </ol>
      ) : (
        <>
          <div className="body">{decision.question}</div>
          <Options options={decision.options} recommended={decision.recommendation} />
          {decision.answer !== null && <div className="answer">Answer: {decision.answer}</div>}
        </>
      )}
    </li>
  );
}

function Options({ options, recommended }: { options: string[]; recommended: string | null }) {
  if (options.length === 0) return null;
  return (
    <ul className="options">
      {options.map((option) => (
        <li key={option} data-recommended={option === recommended}>
          {option}
        </li>
      ))}
    </ul>
  );
}
