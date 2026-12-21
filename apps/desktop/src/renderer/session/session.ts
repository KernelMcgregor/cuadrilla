// An agent's session as agentd's `/api/agents/<id>/events` gives it (`events()` in
// services/agentd/src/agentd/web/app.py): its detail with the spawn record, its events, the bus
// messages it sent or received and the decisions it asked for; and the timeline the Session
// panel draws from them.

export interface SessionEvent {
  id: number;
  run_id: number;
  ts: string;
  /** prompt, notification, text, result, error; or a step: tool, tool_result, info, skill. */
  kind: string;
  text: string;
}

export interface BusMessage {
  id: number;
  sender_id: string;
  recipient_id: string;
  body: string;
  /** `queued` (read at the recipient's next turn) or `blocking` (starts one). */
  mode: string;
  created_at: string;
  delivered_at: string | null;
  withdrawn_at: string | null;
}

export interface DecisionRecord {
  id: number;
  agent_id: string;
  question: string;
  options: string[];
  recommendation: string | null;
  /** `open` while it waits for an answer. */
  state: string;
  answer: string | null;
  created_at: string;
  /** `plan`: a plan review; null: a question. */
  kind: string | null;
  /** Every question, the first one included; several for a question card. Older agentd: none. */
  questions?: DecisionQuestion[];
  /** One answer per question once answered. */
  answers?: string[];
}

export interface DecisionQuestion {
  question: string;
  options: string[];
  recommendation: string | null;
}

export interface SessionAgent {
  id: string;
  name: string;
  project?: string;
  role?: string;
  status?: string;
  model?: string | null;
  /** The skills routed to it; null: no routing, it sees every skill. */
  skills: string[] | null;
  /** The only paths it may edit; null: anywhere. */
  owned_paths: string[] | null;
}

export interface Session {
  agent: SessionAgent;
  events: SessionEvent[];
  messages: BusMessage[];
  decisions: DecisionRecord[];
}

export type TimelineItem =
  | { type: "turn"; key: string; ts: string; role: "you" | "agent" | "error" | "system"; text: string }
  | { type: "steps"; key: string; ts: string; steps: SessionEvent[] }
  | { type: "bus"; key: string; ts: string; message: BusMessage }
  | { type: "decision"; key: string; ts: string; decision: DecisionRecord };

const STEPS = new Set(["tool", "tool_result", "info", "skill"]);
const ROLES: Record<string, "you" | "error" | "system"> = {
  prompt: "you",
  error: "error",
  notification: "system",
};

const list = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
const names = (value: unknown): string[] | null =>
  Array.isArray(value) ? value.filter((each): each is string => typeof each === "string") : null;

/** The session from the route's body, or null for anything without an agent. */
export function asSession(raw: unknown): Session | null {
  if (typeof raw !== "object" || raw === null) return null;
  const body = raw as Record<string, unknown>;
  const agent = body.agent as Record<string, unknown> | undefined;
  if (typeof agent !== "object" || agent === null || typeof agent.id !== "string") return null;
  return {
    agent: {
      ...(agent as unknown as SessionAgent),
      skills: names(agent.skills),
      owned_paths: names(agent.owned_paths),
    },
    events: list<SessionEvent>(body.events),
    messages: list<BusMessage>(body.messages),
    decisions: list<DecisionRecord>(body.decisions),
  };
}

/** `rows` after the last of `events`: a stream and a fresh read can both bring an event. */
export function appendEvents(events: SessionEvent[], rows: SessionEvent[]): SessionEvent[] {
  const last = events.at(-1)?.id ?? 0;
  const fresh = rows.filter((row) => typeof row?.id === "number" && row.id > last);
  return fresh.length === 0 ? events : events.concat(fresh);
}

/** The events as messages, with each run of consecutive steps folded into one group; then the
 *  bus messages and decisions placed by time, after the events of the same second. agentd stamps
 *  all three alike (`store.now()`: UTC ISO 8601 to the second), so the strings sort as times. */
export function timeline(
  events: SessionEvent[],
  messages: BusMessage[],
  decisions: DecisionRecord[],
): TimelineItem[] {
  const fromEvents: TimelineItem[] = [];
  for (const event of events) {
    const last = fromEvents.at(-1);
    if (STEPS.has(event.kind)) {
      if (last?.type === "steps") last.steps.push(event);
      else fromEvents.push({ type: "steps", key: `e${event.id}`, ts: event.ts, steps: [event] });
      continue;
    }
    const role = ROLES[event.kind] ?? "agent";
    fromEvents.push({ type: "turn", key: `e${event.id}`, ts: event.ts, role, text: event.text });
  }
  const others: TimelineItem[] = [
    ...messages.map((message): TimelineItem => ({
      type: "bus",
      key: `m${message.id}`,
      ts: message.created_at,
      message,
    })),
    ...decisions.map((decision): TimelineItem => ({
      type: "decision",
      key: `d${decision.id}`,
      ts: decision.created_at,
      decision,
    })),
  ].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));

  const items: TimelineItem[] = [];
  let next = 0;
  for (const item of fromEvents) {
    while (next < others.length && others[next].ts < item.ts) items.push(others[next++]);
    items.push(item);
  }
  return items.concat(others.slice(next));
}
