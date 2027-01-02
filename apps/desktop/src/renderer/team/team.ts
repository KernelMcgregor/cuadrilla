// A chat's team (ADR 0013): its lead and every agent below it, from the live state and the
// chat's checklists (`GET /api/projects/<name>/chats/<id>/checklists`), which also name the
// archived ones; and the messages between them (`GET /api/teams/<lead>/messages`, `Message` in
// services/agentd/src/agentd/messages.py).

import { useCallback, useEffect, useRef, useState } from "react";

import {
  agentsOf,
  asChecklists,
  asRecord,
  doingText,
  liveLines,
  type Checklist,
  type RecordEntry,
} from "../chat/record";
import { spoken } from "../chat/words";
import { chatPath } from "../chats/api";
import type { AgentView, LiveState } from "../tasks/state";
import { LEAD, LOOKS } from "../design/Avatar";
import { statusOf, statusTone, waitingOnYou } from "../tasks/tree";

/** What an agent is for, as its name's chip and the line under it say it. */
export interface Job {
  /** Its role, in words. */
  role: string;
  purpose: string;
}

/** The job of an agent or of its checklist; null when it has no purpose: only its name shows. */
export function jobOf(of: { role?: string; purpose?: string | null } | null): Job | null {
  if (!of?.role || !of.purpose) return null;
  // A role its lead wrote for it alone is named after its id (`own.build.fix-odds-3f2a`).
  return { role: of.role.startsWith("own.") ? "Own role" : spoken(of.role), purpose: of.purpose };
}

export interface Member {
  id: string;
  /** As the app calls it (`shownName`). */
  name: string;
  /** Its role and what it is for; null: whoever started it did not say. */
  job: Job | null;
  /** By its id; "" when an older service does not say it of an archived one. */
  role: string;
  status: string;
  /** How far below the lead it is; an archived agent counts as right below it. */
  depth: number;
  /** Null for an archived agent, which the live state leaves out. */
  agent: AgentView | null;
  checklist: Checklist | null;
}

export interface TeamMessage {
  id: number;
  sender_id: string;
  recipient_id: string;
  body: string;
  attachment_path: string | null;
  /** queued, or blocking: it wakes its reader. */
  mode: string;
  contract: boolean;
  created_at: string;
  delivered_at: string | null;
  /** Taken back before it was read. */
  withdrawn_at: string | null;
}

/** The agent at the top of the agent's chat: its id is the chat's. An agent the state does not
 *  have is taken as its own. */
export function chatIdOf(agentId: string, agents: readonly AgentView[]): string {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const seen = new Set<string>();
  let id = agentId;
  while (!seen.has(id)) {
    seen.add(id);
    const parent = byId.get(id)?.parent_id;
    if (!parent || !byId.has(parent)) break;
    id = parent;
  }
  return id;
}

/** The chats with a question open for you, by their ids. */
export function chatsWaiting(state: LiveState): Set<string> {
  const agents = agentsOf(state);
  const waiting = waitingOnYou(state);
  return new Set(
    agents.filter(({ id }) => waiting.has(id)).map(({ id }) => chatIdOf(id, agents)),
  );
}

/** The chat's agents as a tree, depth first: each under the one that started it. */
export function members(
  chatId: string,
  agents: readonly AgentView[],
  checklists: readonly Checklist[],
): Member[] {
  const lists = new Map(checklists.map((each) => [each.agent_id, each]));
  const out: Member[] = [];
  const seen = new Set<string>();
  const add = (agent: AgentView, depth: number) => {
    if (seen.has(agent.id)) return;
    seen.add(agent.id);
    const checklist = lists.get(agent.id) ?? null;
    const { id, status } = agent;
    out.push({ id, name: shownName(agent, chatId), job: jobOf(agent), role: agent.role, status, depth, agent, checklist });
    for (const each of agents) if (each.parent_id === agent.id) add(each, depth + 1);
  };
  const lead = agents.find((agent) => agent.id === chatId);
  if (lead) add(lead, 0);
  for (const checklist of checklists) {
    const { agent_id: id, name, status } = checklist;
    if (seen.has(id)) continue;
    // Archived, or at work under an archived one.
    const agent = agents.find((each) => each.id === id) ?? null;
    if (agent) add(agent, 1);
    else {
      const depth = id === chatId ? 0 : 1;
      out.push({ id, name: id === chatId ? LEAD : name, job: jobOf(checklist), role: checklist.role ?? "", status, depth, agent, checklist });
    }
  }
  return out;
}

/** Whether a pattern of an agent's owned paths covers the file: a file, a folder with all below
 *  it, or a glob (`src/**`). */
export function covers(pattern: string, path: string): boolean {
  const plain = pattern.replace(/^\.\//, "").replace(/\/+$/, "");
  if (!/[*?]/.test(plain)) return path === plain || path.startsWith(`${plain}/`);
  const source = plain
    .split(/(\*\*\/|\*\*|\*|\?)/)
    .map((part) => {
      if (part === "**/") return "(?:.*/)?";
      if (part === "**") return ".*";
      if (part === "*") return "[^/]*";
      if (part === "?") return "[^/]";
      return part.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    })
    .join("");
  return new RegExp(`^${source}$`).test(path);
}

/** The agent a changed file is of, for a chat whose agents share a worktree: the one of
 *  `owner`'s worktree whose owned paths cover it, the closest if several do; else `owner`. */
export function agentOfFile(path: string, owner: string, team: readonly AgentView[]): string {
  const cwd = team.find((agent) => agent.id === owner)?.cwd;
  let found = { id: owner, length: 0 };
  for (const { id, cwd: place, owned_paths: owned } of team) {
    if (cwd === undefined || place !== cwd || !owned) continue;
    if (owned.some((each) => each.startsWith("!") && covers(each.slice(1), path))) continue;
    for (const each of owned) {
      if (each.startsWith("!") || !covers(each, path)) continue;
      if (each.length > found.length) found = { id, length: each.length };
    }
  }
  return found.id;
}

/** What the agent may edit, in words: "src/** except model/"; null when the service does not say. */
export function ownsLabel(owned: string[] | null | undefined, lead: boolean): string | null {
  if (owned === undefined) return null;
  if (owned === null) return lead ? "owns shared files" : "any file";
  if (owned.length === 0) return "owns no files";
  const own = owned.filter((each) => !each.startsWith("!"));
  const bases = own.map((each) => each.replace(/\*.*$/, ""));
  const not = owned
    .filter((each) => each.startsWith("!"))
    .map((each) => {
      const path = each.slice(1).replace(/\*\*$/, "");
      const base = bases.find((folder) => folder.endsWith("/") && path.startsWith(folder));
      return base === undefined ? path : path.slice(base.length);
    });
  return own.join(", ") + (not.length > 0 ? ` except ${not.join(", ")}` : "");
}

/** What an agent of the chat is at, in a few words, and what the words mean: its open tool use
 *  (`using`), else the agents it started that still work, else its current step. */
export function activity(
  member: Member,
  team: readonly Member[],
  state: LiveState | null,
  using: string | null,
): { text: string; tone?: "waiting" | "failed" } {
  const { agent } = member;
  if (agent === null) return { text: "Archived" };
  const yours = [
    ...(state !== null && waitingOnYou(state).has(agent.id) ? ["Waiting on you"] : []),
    ...(agent.paused_by_user ? ["Taken over"] : []),
  ];
  if (yours.length > 0) return { text: yours.join(" · "), tone: "waiting" };
  const status = statusOf(agent);
  if (status === "running" && using) return { text: `${using[0].toUpperCase()}${using.slice(1)}` };
  if (status === "running" || status === "idle") {
    const names = team
      .filter((each) => each.agent?.parent_id === agent.id && each.status === "running")
      .map((each) => each.name);
    if (names.length > 0) return { text: `Waiting for ${names.join(", ")}` };
    if (status === "idle") return { text: "Waiting for its agents" };
    const step = member.checklist?.steps.find((each) => each.state === "in_progress");
    return { text: step?.text ?? "Working" };
  }
  if (status === "failed") return { text: "Failed", tone: "failed" };
  if (status === "new") return { text: "Not started" };
  return { text: `${status[0].toUpperCase()}${status.slice(1)}` };
}

/** How an agent of the chat stands, in a word, and what it is at while it works. */
export function standing(
  member: Member,
  team: readonly Member[],
  state: LiveState | null,
  using: string | null,
): { word: string; tone?: "working" | "waiting" | "failed" | "done"; doing: string | null } {
  const { text, tone } = activity(member, team, state, using);
  if (member.agent === null || tone !== undefined) return { word: text, tone, doing: null };
  const status = statusOf(member.agent);
  if (status !== "running" && status !== "idle") {
    return { word: text, tone: statusTone(member.agent), doing: null };
  }
  return { word: "Working", tone: "working", doing: text === "Working" ? null : text };
}

/** Its role as its chip says it: "worker". */
export const roleWord = (role: string): string =>
  role === "" ? "agent" : role.startsWith("own.") ? "own role" : spoken(role).toLowerCase();

/** What it is for; a chat's lead always is for the same, and says none. */
export const purposeOf = (member: Member, chatId: string): string | null =>
  member.job?.purpose ??
  (member.id === chatId && member.role === "lead"
    ? "Plans the task, splits it and checks the result"
    : null);

/** The colour of each agent's square: the lead's, then its workers' in the tree's order. Workers
 *  called by a number (w1, w2) have its colour, and the others those left. The Team and Changes
 *  tabs read it from the same live agents, so an agent has one colour. */
export function looks(
  team: readonly { id: string; name?: string }[],
  chatId: string,
): Map<string, number> {
  const workers = team.filter((each) => each.id !== chatId);
  const numbers = workers.map(({ name }) => {
    const n = Number(/^w(?:orker)?[ -]?(\d)$/i.exec(name ?? "")?.[1] ?? 0);
    return n >= 1 && n <= LOOKS ? n : null;
  });
  const free = numbers.some((n) => n !== null)
    ? BESIDE_NUMBERS.filter((look) => !numbers.includes(look))
    : [];
  const order = free.length > 0 ? free : Array.from({ length: LOOKS }, (_, n) => n + 1);
  let next = 0;
  return new Map([
    [chatId, 0],
    ...workers.map((each, at) => [each.id, numbers[at] ?? order[next++ % order.length]] as const),
  ]);
}

/** The colours the others have beside numbered workers, whose first two are the most used. */
const BESIDE_NUMBERS = [3, 5, 4, 6, 1, 2];

/** What the app calls an agent of the chat. Its lead is "Lead": the lead's own name is made from
 *  the task's text. An agent at the top that leads nothing, outside any chat, keeps its name. */
export function shownName(
  { id, name, role, title }: Pick<AgentView, "id" | "name" | "role" | "title">,
  chatId: string,
): string {
  // Only a chat's lead has a title; one started from the command line may have none.
  const leads = title != null || (id === chatId && role === "lead");
  return leads || name === "lead" ? LEAD : name;
}

/** The chat an agent is of, to open it: by its title, else the agent by its name. */
export const chatName = ({ name, title }: Pick<AgentView, "name" | "title">) => title ?? name;

/** For each agent of the list, the lines that join it to those above: the depths they are at,
 *  and whether each goes on to the next agent. */
export function treeLines(team: readonly { depth: number }[]): { depth: number; on: boolean }[][] {
  return team.map((member, at) => {
    const goesOn = (depth: number) => {
      const next = team.slice(at + 1).find((each) => each.depth <= depth);
      return next?.depth === depth;
    };
    return Array.from({ length: member.depth }, (_, n) => ({ depth: n + 1, on: goesOn(n + 1) }))
      .filter((line) => line.on || line.depth === member.depth);
  });
}

/** A message as the list shows it: one the sender sent to several agents at once shows once. */
export interface Said extends TeamMessage {
  recipients: string[];
}

/** Messages with the same words from the same agent, one after the other, as one. */
export function gathered(messages: readonly TeamMessage[]): Said[] {
  const out: Said[] = [];
  for (const each of messages) {
    const last = out.at(-1);
    if (
      last !== undefined &&
      last.sender_id === each.sender_id &&
      last.body === each.body &&
      last.mode === each.mode &&
      last.contract === each.contract &&
      last.attachment_path === each.attachment_path &&
      !last.recipients.includes(each.recipient_id)
    ) {
      last.recipients.push(each.recipient_id);
      // Read once all of them have.
      if (each.delivered_at === null) last.delivered_at = null;
    } else out.push({ ...each, recipients: [each.recipient_id] });
  }
  return out;
}

/** The messages of the route's body, without those taken back; null for anything else. */
export function asMessages(raw: unknown): TeamMessage[] | null {
  const listed = (raw as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(listed)) return null;
  return (listed as TeamMessage[]).filter(
    (each) => typeof each?.id === "number" && !each.withdrawn_at,
  );
}

/** Every message between the chat's agents, oldest first. The service keeps them by the nearest
 *  lead above the sender, so each agent that has its own agents is asked for, and each
 *  archived one, which may have had some. */
export async function readMessages(
  chatId: string,
  team: readonly Member[],
): Promise<TeamMessage[]> {
  const parents = new Set(team.map((each) => each.agent?.parent_id));
  const leads = [
    chatId,
    ...team.filter((each) => each.agent === null || parents.has(each.id)).map((each) => each.id),
  ];
  const read = await Promise.all(
    [...new Set(leads)].map(async (id) => {
      const path = `/api/teams/${encodeURIComponent(id)}/messages`;
      const found = asMessages(await window.openfleet.agentd.call("GET", path));
      if (found === null) throw new Error("The service sent no messages");
      return found;
    }),
  );
  return read.flat().sort((a, b) => a.id - b.id);
}

/** The last page of the chat's record; none when it can't be read: the cards then go by the
 *  checklists alone. */
export async function readLatest(chatId: string, project: string | null): Promise<RecordEntry[]> {
  if (project === null) return [];
  const path = `${chatPath(project, chatId)}/record`;
  const page = await window.openfleet.agentd.call("GET", path).then(asRecord, () => null);
  return page?.entries ?? [];
}

/** What each working agent uses right now ("editing Ticker.ts"); null for one with no open use. */
export function usesNow(
  record: readonly RecordEntry[],
  team: readonly Member[],
): Map<string, string | null> {
  const working = team.filter((each) => each.status === "running").map((each) => each.id);
  return new Map(
    liveLines(record, [], working).map((each) => [
      each.agentId,
      each.verb === null ? null : doingText(each),
    ]),
  );
}

/** The team of the agent's chat, its checklists read again with each live state and on
 *  `refresh`; null while no agent is picked. Its agents show from the state alone until the
 *  checklists are read, and if they can't be. */
export function useTeam(
  agentId: string | null,
  state: LiveState | null,
  starts: number,
): { chatId: string; project: string | null; team: Member[]; refresh(): Promise<void> } | null {
  const [read, setRead] = useState<{ chatId: string; checklists: Checklist[] } | null>(null);
  const latest = useRef(0);
  const agents = agentsOf(state);
  const chatId = agentId === null ? null : chatIdOf(agentId, agents);
  const project =
    agents.find((agent) => agent.id === chatId)?.project ?? state?.projects[0]?.name ?? null;

  const refresh = useCallback(async () => {
    // Only the last read counts: an earlier one may answer after it.
    const ticket = ++latest.current;
    if (chatId === null || project === null) return;
    const chat = `/api/projects/${encodeURIComponent(project)}/chats/${encodeURIComponent(chatId)}`;
    try {
      const raw = await window.openfleet.agentd.call("GET", `${chat}/checklists`);
      const checklists = asChecklists(raw);
      if (ticket === latest.current && checklists !== null) setRead({ chatId, checklists });
    } catch {
      // What was read before stays; the next live state reads again.
    }
  }, [chatId, project]);

  useEffect(() => {
    void refresh();
    return () => {
      latest.current += 1;
    };
  }, [refresh, state, starts]);

  if (chatId === null) return null;
  return {
    chatId,
    project,
    team: members(chatId, agents, read?.chatId === chatId ? read.checklists : []),
    refresh,
  };
}
