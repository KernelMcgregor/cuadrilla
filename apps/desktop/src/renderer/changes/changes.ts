// The open chat's changes, from the service's code view of the agent whose worktree is the chat's
// (`GET /api/agents/<id>/code/changes`, core/code_view.py in services/agentd): the files that
// differ from the base branch, committed or not; in a folder without Git, from the folder as the
// chat copied it. The Shell reads them once, for the tab's counts and for the tab itself.

import { createContext, useCallback, useEffect, useRef, useState } from "react";

import { FOLLOW_MS } from "../chat/ChatPanel";
import { problem } from "../chats/api";
import type { OpenChat } from "../chats/open";
import { usePicked } from "./selection";

export interface ChangedFile {
  path: string;
  /** A, M, D or T (its type: a link in place of a file). */
  status: string;
  /** Null for a binary or a large file. */
  added: number | null;
  removed: number | null;
  binary: boolean;
  too_large: boolean;
  submodule: boolean;
}

export interface ChangeList {
  base: string;
  requested_base: string;
  /** Its own base is gone: `base` is the project's. */
  base_fallback: boolean;
  files: ChangedFile[];
  /** Null when not known. */
  total: number | null;
  /** There are more than `files`. */
  truncated: boolean;
}

export function asChangeList(raw: unknown): ChangeList | null {
  const list = raw as Partial<ChangeList> | null;
  if (typeof list !== "object" || list === null || !Array.isArray(list.files)) return null;
  const count = (value: unknown) => (typeof value === "number" ? value : null);
  return {
    base: String(list.base ?? ""),
    requested_base: String(list.requested_base ?? ""),
    base_fallback: list.base_fallback === true,
    files: list.files
      .filter((file) => typeof file?.path === "string")
      .map((file) => ({
        path: file.path,
        status: String(file.status ?? "M"),
        added: count(file.added),
        removed: count(file.removed),
        binary: file.binary === true,
        too_large: file.too_large === true,
        submodule: file.submodule === true,
      })),
    total: count(list.total),
    truncated: list.truncated === true,
  };
}

/** The lines added and removed by all the files; null without a changed file. */
export function totals(list: ChangeList | null): { added: number; removed: number } | null {
  if (list === null || list.files.length === 0) return null;
  return {
    added: list.files.reduce((sum, file) => sum + (file.added ?? 0), 0),
    removed: list.files.reduce((sum, file) => sum + (file.removed ?? 0), 0),
  };
}

/** The files by their folder ("" for the top one), in the list's order. */
export function byFolder(files: readonly ChangedFile[]): [folder: string, files: ChangedFile[]][] {
  const folders = new Map<string, ChangedFile[]>();
  for (const file of files) {
    const folder = file.path.split("/").slice(0, -1).join("/");
    folders.set(folder, [...(folders.get(folder) ?? []), file]);
  }
  return [...folders];
}

export interface OpenChanges {
  /** The agent whose worktree they are in; null while the chat has none. */
  owner: string | null;
  /** Null until they are read. */
  changes: ChangeList | null;
  error: string | null;
  refresh(): Promise<void>;
}

export const ChangesContext = createContext<OpenChanges | null>(null);

/** The chat's changes, read again when one of its agents starts or stops and, while one works
 *  and the tab is `shown`, every few seconds. */
export function useReadChanges(
  chat: OpenChat | null,
  starts: number,
  shown: boolean,
): OpenChanges {
  const picked = usePicked(chat?.id ?? null).agent;
  const owners = chat?.owners ?? [];
  const owner = owners.find((id) => id === picked) ?? owners[0] ?? null;
  const [read, setRead] = useState<{
    owner: string;
    changes: ChangeList | null;
    error: string | null;
  } | null>(null);
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    // Only the last read counts: an earlier one may answer after it.
    const ticket = ++latest.current;
    if (owner === null) return;
    try {
      const path = `/api/agents/${encodeURIComponent(owner)}/code/changes`;
      const changes = asChangeList(await window.openfleet.agentd.call("GET", path));
      if (changes === null) throw new Error("agentd sent no changes");
      if (ticket === latest.current) setRead({ owner, changes, error: null });
    } catch (failure) {
      if (ticket !== latest.current) return;
      const error = problem(failure);
      setRead((last) => ({
        owner,
        changes: last?.owner === owner ? last.changes : null,
        error,
      }));
    }
  }, [owner]);

  const team = chat?.team ?? [];
  const statuses = team.map((agent) => `${agent.id}:${agent.status}`).join(" ");
  useEffect(() => {
    void refresh();
  }, [refresh, statuses, starts, shown]);

  const following = shown && team.some((agent) => agent.status === "running");
  useEffect(() => {
    if (!following) return;
    const timer = setInterval(() => void refresh(), FOLLOW_MS);
    return () => clearInterval(timer);
  }, [following, refresh]);

  const current = read?.owner === owner ? read : null;
  return { owner, changes: current?.changes ?? null, error: current?.error ?? null, refresh };
}
