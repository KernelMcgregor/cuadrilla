// The folder's chats as the sidebar lists them (ADR 0015): the four states, and what each row says
// about its chat. The service owns a chat's state (`GET /api/projects/<name>/chats`, core/chats.py
// in services/agentd); nothing here changes it.

import { chatOf, type Checklist, type ChatSummary } from "../chat/record";
import type { Dot, Tone } from "../design/Badge";
import type { AgentView, DecisionView } from "../tasks/state";
import { chatIdOf, shownName } from "../team/team";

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
  /** In a folder of several repositories, those it changed (ADR 0024); older agentd: none. */
  repos?: ChatRepo[];
  /** Its copy of a folder without Git, or of a folder's files outside its repositories. */
  copy?: { /** A turn ever changed it. */ changed?: boolean } | null;
  /** What you asked changes no file, so it runs no workflow yet; older agentd: none. */
  needs_no_workflow?: boolean;
  /** Its workflow has the lead plan for your review first; older agentd: none. */
  plans?: boolean;
  /** When its last diagram was drawn; null or missing: it has none, or an older agentd. */
  diagrams?: string | null;
  /** While its plan waits for you: the repositories its diagram changes something in; older agentd:
   *  none. */
  planned?: string[];
  /** The repositories whose copy could not be set up, until you say how to go on; older agentd: none. */
  setup_failed?: string[];
  last_activity?: string;
}

/** A repository the chat changed, as of its last edit or turn. */
export interface ChatRepo {
  name: string;
  /** The chat's branch in it. */
  branch: string;
  added: number;
  removed: number;
  /** Its base has all of the chat's work. */
  merged: boolean;
  /** The agent that edited it last. */
  edited_by: string | null;
  /** How the last test run in it since that edit ended; null: none did. */
  tests: boolean | null;
}

/** Where the chat works, in a folder of several repositories. */
export interface Across {
  /** How many the folder holds. */
  total: number;
  /** The chat's open pull requests, each with its repository. */
  pulls: readonly { repo: string; number: number }[];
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

/** "backend", "both repos", "all 3 repos", or "api, web and docs". */
export function whereOf(repos: readonly { name: string }[], total: number): string {
  if (repos.length > 1 && repos.length === total) {
    return total === 2 ? "both repos" : `all ${total} repos`;
  }
  return listed(repos.map((repo) => repo.name));
}

/** "api, web and docs". */
const listed = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** What the tests of these repositories say, once each was tested since its last edit. */
export function tested(repos: readonly ChatRepo[]): "tests pass" | "tests fail" | null {
  if (repos.some((repo) => repo.tests === false)) return "tests fail";
  return repos.length > 0 && repos.every((repo) => repo.tests) ? "tests pass" : null;
}

/** `summary` in a folder of several repositories, where it says which; "" for what is said as
 *  anywhere. */
function across(chat: ListedChat, team: readonly AgentView[], { total, pulls }: Across): string {
  const repos = chat.repos ?? [];
  const where = whereOf(repos, total);
  if (chat.state === "done") {
    if (repos.length === 0) return chat.copy?.changed ? "" : "Answered, no changes";
    return repos.every((repo) => repo.merged) ? `${where} · merged` : "";
  }
  if (repos.length === 0) return "";
  if (chat.state === "in_review" && pulls.length > 0 && chat.lead?.status !== "failed") {
    // The same number in two repositories is two pull requests.
    const alike = new Set(pulls.map(({ number }) => number)).size < pulls.length;
    const said = pulls.map(({ repo, number }) => (alike ? `${repo} #${number}` : `#${number}`));
    return `${where} · PR ${said.join(", ")}`;
  }
  if (chat.state !== "working" || chat.marked_done) return "";
  const busy = team.filter((agent) => agent.status === "running");
  const edited = repos.filter(
    (repo) => repo.tests === null && busy.some(({ id }) => id === repo.edited_by),
  );
  if (edited.length > 0) {
    const names = busy
      .filter(({ id }) => edited.some((repo) => repo.edited_by === id))
      .map(({ name }) => name);
    const who = names.length > 2 ? `${names.length} agents` : names.join(" and ");
    return `${who} editing · ${whereOf(edited, total)}`;
  }
  const tests = tested(repos);
  return tests === null ? "" : `${where} · ${tests}`;
}

/** One line of what is happening in the chat. `checklists`: its agents', when they are known;
 *  `pull`: the number of its open pull request; `several`: set in a folder of several
 *  repositories; `ready`: its change waits for you to try it. */
export function summary(
  chat: ListedChat,
  agents: readonly AgentView[],
  decisions: readonly DecisionView[],
  checklists: readonly Checklist[] = [],
  pull: number | null = null,
  several: Across | null = null,
  ready = false,
): string {
  if (ready) return "Ready to test";
  const team = teamOf(chat.id, agents);
  const said = several === null ? "" : across(chat, team, several);
  if (said !== "") return said;
  switch (chat.state) {
    case "working": {
      const busy = atWork(chat.id, team);
      return [
        working(chat.id, busy, team),
        steps(busy, checklists),
        chat.marked_done ? "done once finished" : "",
      ]
        .filter(Boolean)
        .join(" · ");
    }
    case "waiting":
      if (chat.setup_failed?.length) return `Setup failed in ${listed(chat.setup_failed)}`;
      return asked(
        decisions.filter((each) => isOpen(each) && team.some(({ id }) => id === each.agent_id)),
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
export function atWork(chatId: string, team: readonly AgentView[]): AgentView[] {
  const running = team.filter((agent) => agent.status === "running");
  const workers = running.filter((agent) => agent.id !== chatId);
  return workers.length > 0 ? workers : running;
}

function working(
  chatId: string,
  busy: readonly AgentView[],
  team: readonly AgentView[],
): string {
  const names = busy.map((agent) => shownName(agent, chatId));
  if (names.length > 2) return `${names.length} agents working`;
  if (names.length > 0) return `${names.join(" and ")} working`;
  // Nobody runs: a turn is about to start, or you moved the chat back to working.
  return team.some((agent) => agent.queued_runs > 0) ? "Starting" : "Back to working";
}

/** How far the chat's agents at work are: "3 of 5 steps"; "" without a checklist. */
export const stepsOf = (
  chatId: string,
  agents: readonly AgentView[],
  checklists: readonly Checklist[],
): string => steps(atWork(chatId, teamOf(chatId, agents)), checklists);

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

function asked([decision, ...more]: readonly DecisionView[]): string {
  if (decision?.kind === "plan") return "Plan ready for review";
  if (decision?.kind === "outside_change") {
    const changes = 1 + more.filter((each) => each.kind === "outside_change").length;
    return changes === 1 ? "1 change needs your OK" : `${changes} changes need your OK`;
  }
  if (decision?.kind === "quick_action") return "Waiting for your OK";
  if (decision?.kind === "issue_action") return "An issue needs your OK";
  if (decision?.kind === "memory") return "A memory waits for your OK";
  return decision?.question ? "Question for you" : "Waits for your answer";
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** When it was, in a word: now, 4m, 2h, 3d, the weekday within a week, else the date. `days`: from
 *  how many days on it is the weekday. */
export function ago(iso: string | null | undefined, now = Date.now(), days = 4): string {
  const at = Date.parse(iso ?? "");
  if (Number.isNaN(at)) return "";
  const past = now - at;
  if (past < MINUTE) return "now";
  if (past < HOUR) return `${Math.floor(past / MINUTE)}m`;
  if (past < DAY) return `${Math.floor(past / HOUR)}h`;
  if (past < days * DAY) return `${Math.floor(past / DAY)}d`;
  const day = new Date(at);
  return past < 6 * DAY
    ? day.toLocaleDateString(undefined, { weekday: "short" })
    : day.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
