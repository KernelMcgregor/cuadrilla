// The folder's chats as the sidebar lists them (ADR 0015): the four states, and what each row says
// about its chat. The service owns a chat's state (`GET /api/projects/<name>/chats`, core/chats.py
// in services/agentd); nothing here changes it.

import { chatOf, short, type Checklist, type ChatSummary } from "../chat/record";
import type { Dot, Tone } from "../design/Badge";
import type { AgentView, DecisionView } from "../tasks/state";
import { chatIdOf } from "../team/team";

export interface ListedChat extends ChatSummary {
  /** Set once you (`manual`) or the idle rule (`auto`) marked it done, also while its agents
   *  still finish. */
  marked_done?: { at: string | null; how: string | null } | null;
  snoozed_until?: string | null;
  archived?: boolean;
  /** `status`: how its lead's last turn ended. */
  lead?: { status?: string };
  /** How many, the lead included. */
  agents?: number;
  /** Its branch; null while it has none, and without Git. */
  branch?: string | null;
  /** Where its work is; null while it has no worktree of its own. */
  worktree?: string | null;
  /** Whose that worktree is, maybe an archived agent's; older agentd: none. */
  worktree_agent?: string | null;
  /** Its workflow has the lead plan for your review first; older agentd: none. */
  plans?: boolean;
  last_activity?: string;
}

export interface ChatState {
  id: string;
  label: string;
  /** The badge's; none for a state that asks for nothing. */
  tone: Tone | undefined;
  dot: Parameters<typeof Dot>[0]["tone"];
}

/** In the order of the list. */
export const CHAT_STATES: readonly ChatState[] = [
  { id: "working", label: "Working", tone: "working", dot: "working" },
  { id: "waiting", label: "Waiting on you", tone: "waiting", dot: "waiting" },
  { id: "in_review", label: "In review", tone: "review", dot: "review" },
  { id: "done", label: "Done", tone: undefined, dot: "done" },
];

/** The chat's state; one a newer service may add shows by its own name. */
export const stateOf = (chat: ChatSummary): ChatState =>
  CHAT_STATES.find((each) => each.id === chat.state) ?? {
    id: chat.state,
    label: chat.state,
    tone: undefined,
    dot: undefined,
  };

export interface Group {
  state: ChatState;
  chats: ListedChat[];
}

/** The chats by state, without the empty states; in a state, in the service's order (the last
 *  active first). */
export function groupChats(chats: readonly ListedChat[]): Group[] {
  const groups: Group[] = CHAT_STATES.map((state) => ({ state, chats: [] }));
  for (const chat of chats) {
    const state = stateOf(chat);
    const group = groups.find((each) => each.state.id === state.id);
    if (group) group.chats.push(chat);
    else groups.push({ state, chats: [chat] });
  }
  return groups.filter((group) => group.chats.length > 0);
}

/** The chat's lead and every agent below it. */
export function teamOf(chatId: string, agents: readonly AgentView[]): AgentView[] {
  const ids = new Set([chatId]);
  for (let size = 0; size !== ids.size; ) {
    size = ids.size;
    for (const { id, parent_id } of agents) {
      if (parent_id !== null && ids.has(parent_id)) ids.add(id);
    }
  }
  return agents.filter((agent) => ids.has(agent.id));
}

/** The lead's name in its chat: "Lead", unless it was given one of its own. */
export const leadName = (agent: { id: string; name: string }, chatId: string): string =>
  agent.id === chatId && agent.name === "lead" ? "Lead" : agent.name;

/** The agents in none of the chats (every one of them, archived and snoozed too) that no other
 *  agent here started: the project's own lead, or an agent started on its own. */
export function outsideChats(
  agents: readonly AgentView[],
  chats: readonly ChatSummary[],
): AgentView[] {
  return agents.filter(
    (agent) => chatIdOf(agent.id, agents) === agent.id && chatOf(agent.id, agents, chats) === null,
  );
}

/** One line of what is happening in the chat. `checklists`: its agents', when they are known;
 *  `pull`: the number of its open pull request. */
export function summary(
  chat: ListedChat,
  agents: readonly AgentView[],
  decisions: readonly DecisionView[],
  checklists: readonly Checklist[] = [],
  pull: number | null = null,
): string {
  const team = teamOf(chat.id, agents);
  switch (chat.state) {
    case "working": {
      const busy = atWork(chat.id, team);
      return [
        working(busy, team),
        steps(busy, checklists),
        chat.marked_done ? "done once finished" : "",
      ]
        .filter(Boolean)
        .join(" · ");
    }
    case "waiting":
      return asked(
        decisions.find((each) => isOpen(each) && team.some(({ id }) => id === each.agent_id)),
      );
    case "in_review":
      if (chat.lead?.status === "failed") return "The lead's last turn failed";
      if (chat.lead?.status === "stopped") return "The lead was stopped";
      if (pull !== null) {
        return `PR #${pull} · ${(chat.agents ?? 1) > 1 ? "agents" : "agent"} finished`;
      }
      return (chat.agents ?? 1) > 1 ? `${chat.agents} agents finished` : "Agent finished";
    case "done":
      return chat.marked_done?.how === "auto"
        ? "Done by itself, left untouched"
        : "You marked it done";
    default:
      return "";
  }
}

const isOpen = ({ state }: DecisionView) => state === undefined || state === "open";

/** The agents at work: the lead only while no worker is, as it waits for them. */
function atWork(chatId: string, team: readonly AgentView[]): AgentView[] {
  const running = team.filter((agent) => agent.status === "running");
  const workers = running.filter((agent) => agent.id !== chatId);
  return workers.length > 0 ? workers : running;
}

function working(busy: readonly AgentView[], team: readonly AgentView[]): string {
  const names = busy.map((agent) => agent.name);
  if (names.length > 2) return `${names.length} agents working`;
  if (names.length > 0) return `${names.join(" and ")} working`;
  // Nobody runs: a turn is about to start, or you moved the chat back to working.
  return team.some((agent) => agent.queued_runs > 0) ? "Starting" : "Back to working";
}

/** The step the one agent at work is on; with more at work, the steps done by all. */
function steps(busy: readonly AgentView[], checklists: readonly Checklist[]): string {
  if (busy.length === 1) {
    const own = checklists.find((each) => each.agent_id === busy[0].id);
    const at = own?.steps.findIndex((step) => step.state === "in_progress") ?? -1;
    if (own && at >= 0) return `${at + 1} of ${own.total} steps`;
    if (own && own.total > 0) return `${own.done} of ${own.total} steps`;
  }
  const total = checklists.reduce((sum, each) => sum + each.total, 0);
  const done = checklists.reduce((sum, each) => sum + each.done, 0);
  return total > 0 ? `${done} of ${total} steps` : "";
}

function asked(decision: DecisionView | undefined): string {
  if (decision?.kind === "plan") return "Plan ready for review";
  if (decision?.kind === "memory") return "A memory waits for your OK";
  return decision?.question ? short(decision.question, 80) : "Waits for your answer";
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** When it was, in a word: now, 4m, 2h, the weekday within a week, else the date. */
export function ago(iso: string | null | undefined, now = Date.now()): string {
  const at = Date.parse(iso ?? "");
  if (Number.isNaN(at)) return "";
  const past = now - at;
  if (past < MINUTE) return "now";
  if (past < HOUR) return `${Math.floor(past / MINUTE)}m`;
  if (past < DAY) return `${Math.floor(past / HOUR)}h`;
  const day = new Date(at);
  return past < 6 * DAY
    ? day.toLocaleDateString(undefined, { weekday: "short" })
    : day.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
