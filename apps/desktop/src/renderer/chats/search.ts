// History (ADR 0014): the folder's chats, archived ones too, whose title or record holds every
// word of a search (`GET /api/projects/<name>/chats/search?q=`, core/chats.py in
// services/agentd). The service keeps every chat's record itself, so a chat is found whatever
// program ran it and however long ago.

import { chatsPath } from "./api";
import type { ListedChat } from "./list";

/** How long the search waits after a key before it asks the service. */
export const SEARCH_MS = 250;

/** One entry of the record that holds the words. */
export interface Match {
  id: number;
  agent_id: string;
  kind: string;
  author: string;
  ts: string;
  /** One line around the first word. */
  snippet: string;
}

export interface Found {
  chat: ListedChat;
  /** How many entries hold the words; 0 when only the title does. */
  count: number;
  /** The newest few of them. */
  matches: Match[];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function asMatch(raw: unknown): Match | null {
  if (!isObject(raw) || typeof raw.snippet !== "string") return null;
  const text = (key: string) => (typeof raw[key] === "string" ? (raw[key] as string) : "");
  return {
    id: typeof raw.id === "number" ? raw.id : 0,
    agent_id: text("agent_id"),
    kind: text("kind"),
    author: text("author"),
    ts: text("ts"),
    snippet: raw.snippet,
  };
}

/** The results from the route's body; null for anything without them. */
export function asResults(raw: unknown): Found[] | null {
  if (!isObject(raw) || !Array.isArray(raw.results)) return null;
  const found: Found[] = [];
  for (const each of raw.results) {
    if (!isObject(each) || !isObject(each.chat) || typeof each.chat.id !== "string") continue;
    const matches = Array.isArray(each.matches) ? each.matches.map(asMatch) : [];
    found.push({
      chat: each.chat as unknown as ListedChat,
      count: typeof each.count === "number" ? each.count : 0,
      matches: matches.filter((match): match is Match => match !== null),
    });
  }
  return found;
}

/** The chats that hold every word of `query`, the last active first. */
export async function searchChats(project: string, query: string): Promise<Found[]> {
  const path = `${chatsPath(project)}/search?q=${encodeURIComponent(query)}`;
  const found = asResults(await window.openfleet.agentd.call("GET", path));
  if (found === null) throw new Error("The service sent no results");
  return found;
}

/** What a result's second line says: where the words are, or that only the title holds them. */
export function foundLine({ count, matches }: Found): string {
  const first = matches[0];
  if (first === undefined) return "In the title";
  return count > 1 ? `${first.snippet} · ${count} matches` : first.snippet;
}
