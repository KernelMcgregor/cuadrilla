// The browser is an add-on: the open chat's Preview tab shows while a server runs for the chat,
// while one of its worktrees has a `.claude/launch.json`, or while a preview tab of its worktrees
// is open (one an agent opened with its browser tools, say).

import type { PreviewTab } from "../../main/previews";
import type { OpenChat } from "../chats/open";

/** The chat's own preview tabs: those of its worktree and of its agents' worktrees. */
export function chatTabs(chat: OpenChat | null, tabs: readonly PreviewTab[]): PreviewTab[] {
  if (chat === null) return [];
  const worktrees = new Set([chat.worktree, ...chat.team.map((agent) => agent.cwd)]);
  return tabs.filter((tab) => worktrees.has(tab.worktree));
}

export function previewShown(chat: OpenChat | null, tabs: readonly PreviewTab[]): boolean {
  if (chat === null) return false;
  return (
    chat.servers.length > 0 ||
    chatTabs(chat, tabs).length > 0 ||
    chat.team.some((agent) => agent.launch_config === true)
  );
}
