// The servers that run on a chat's ports, in words: whose each is, and which one a page is of.

import type { ServerView } from "../tasks/state";
import { shownName } from "../team/team";
import type { OpenChat } from "./open";

/** "Your dev server", or "renderer's dev server" for one an agent started. */
export function serverName(chat: OpenChat, server: ServerView): string {
  const starter = chat.team.find((agent) => agent.id === server.started_by);
  const whose = starter ? `${shownName(starter, chat.id)}'s` : server.started_by === "user" ? "Your" : "A";
  return `${whose} dev server`;
}

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The chat's server that serves the page; null for a page of anywhere else. */
export function serverOf(chat: OpenChat, page: string): ServerView | null {
  try {
    const { hostname, port } = new URL(page);
    if (!LOCAL.has(hostname)) return null;
    return chat.servers.find((server) => String(server.port) === port) ?? null;
  } catch {
    return null;
  }
}
