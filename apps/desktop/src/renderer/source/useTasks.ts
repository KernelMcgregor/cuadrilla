// What Source control's sections by task read: each chat's worktree (src/main/tasks.ts), the
// chats as their list has them, who made what in a chat, and the files you applied from one.

import { useEffect, useState } from "react";

import type { TaskWork } from "../../main/tasks";
import { chatPath, readChats, useChatChanges } from "../chats/api";
import type { ListedChat } from "../chats/list";
import { useChatRows } from "../chats/open";
import type { LiveState } from "../tasks/state";
import { looks, shownName } from "../team/team";
import { usePolled } from "./polled";

/** Undefined until it is read. */
export const useTasks = (state: LiveState | null): TaskWork[] | undefined =>
  usePolled(state, () => window.openfleet.git.tasks());

/** The project's chats, read again with the live state. Read here too, as the chat list may not
 *  have been open yet. */
export function useChats(project: string | null, state: LiveState | null): readonly ListedChat[] {
  const noted = useChatRows();
  const [read, setRead] = useState<readonly ListedChat[] | null>(null);
  const changes = useChatChanges();
  useEffect(() => {
    if (project === null) return;
    let gone = false;
    readChats(project).then(
      (chats) => !gone && setRead(chats),
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [project, state, changes]);
  return read ?? noted;
}

const list = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

const NONE: ReadonlyMap<string, string> = new Map();

/** The chat's id of each file of the folder that you applied from one and that is still as the
 *  chat left it, by its path from the folder. `changed`: your checkout's changed files, which it
 *  could be about. */
export function useApplied(
  state: LiveState | null,
  project: string | null,
  changed: readonly string[],
): ReadonlyMap<string, string> {
  const read = async () => {
    // The service compares each file, so not while nothing is changed.
    if (project === null || changed.length === 0) return NONE;
    const path = `/api/projects/${encodeURIComponent(project)}/applied`;
    const body = (await window.openfleet.agentd.call("GET", path)) as { files?: unknown } | null;
    const files = list<{ path?: unknown; chat_id?: unknown }>(body?.files);
    return new Map(files.map((file) => [String(file.path), String(file.chat_id)]));
  };
  return usePolled(state, read, changed.join("\n")) ?? NONE;
}

export interface Maker {
  name: string;
  /** Its avatar's colour. */
  look: number;
}

export interface Made {
  /** The agent that made the commit; undefined: not known. */
  commit(hash: string): Maker | undefined;
  /** Those that changed the file, by its path in the repository. */
  file(path: string, repo?: string): Maker[];
}

interface TeamAgent {
  agent_id: string;
  name: string;
  role: string;
  parent_id: string | null;
  commits?: { sha?: string }[];
  files?: { path?: string }[];
}

const NOBODY: Made = { commit: () => undefined, file: () => [] };

/** Who made what in the chat, by its record (core/team_view.py in services/agentd). It asks git,
 *  so only for a section that is open; the hook's user must be keyed by the chat. */
export function useMade(state: LiveState | null, project: string | null, chat: string): Made {
  const agents = usePolled(state, async () => {
    if (project === null) return [];
    const body = (await window.openfleet.agentd.call("GET", `${chatPath(project, chat)}/team`)) as {
      agents?: unknown;
    } | null;
    return list<TeamAgent>(body?.agents);
  });
  if (agents === undefined || agents.length === 0) return NOBODY;
  const colours = looks(
    agents.map(({ agent_id: id, name, role }) => ({ id, name: shownName({ id, name, role }, chat) })),
    chat,
  );
  const maker = ({ agent_id: id, name, role }: TeamAgent): Maker => ({
    name: shownName({ id, name, role }, chat),
    look: colours.get(id) ?? 0,
  });
  return {
    commit(hash) {
      const agent = agents.find((each) => each.commits?.some(({ sha }) => sha === hash));
      return agent && maker(agent);
    },
    file(path, repo) {
      const whole = repo === undefined ? path : `${repo}/${path}`;
      return agents
        .filter((each) => each.files?.some((file) => file.path === whole))
        .map(maker);
    },
  };
}
