// What the palette searches besides the commands: the project's chats, workflows and memory from
// agentd, and the folder's files from the main process. Read when the palette opens. A source
// that can't be read says why, and the others still work.

import { useEffect, useRef, useState } from "react";

import { asChats } from "../chat/record";
import { asEntries, memoryPath } from "../memory/memory";
import { asWorkflowList } from "../workflows/workflows";
import type { Item } from "./search";

const STATES: Record<string, string> = {
  working: "Working",
  waiting: "Waiting on you",
  in_review: "In review",
  done: "Done",
};

interface Read {
  items: Item[];
  note?: string;
}

const get = (path: string) => window.openfleet.agentd.call("GET", path);

async function chats(project: string): Promise<Read> {
  const found = asChats(await get(`/api/projects/${encodeURIComponent(project)}/chats`)) ?? [];
  return {
    items: found.map(({ id, title, state }) => ({
      key: `chat:${id}`,
      group: "Chats",
      icon: "chats",
      title,
      detail: STATES[state] ?? state,
      action: { kind: "chat", id, title },
    })),
  };
}

async function files(): Promise<Read> {
  const { paths, truncated } = await window.openfleet.folder.files();
  return {
    items: paths.map((path) => ({
      key: `file:${path}`,
      group: "Files",
      icon: "file",
      title: path,
      action: { kind: "file", path },
    })),
    note: truncated
      ? `Only the first ${paths.length.toLocaleString()} files of this folder are searched.`
      : undefined,
  };
}

async function workflows(project: string): Promise<Read> {
  const list = asWorkflowList(await get(`/api/workflows?${new URLSearchParams({ project })}`));
  return {
    items: (list?.workflows ?? []).map(({ name, description }) => ({
      key: `workflow:${name}`,
      group: "Workflows",
      icon: "workflows",
      title: name,
      detail: description,
      action: { kind: "workflow", project, name },
    })),
  };
}

async function memory(project: string): Promise<Read> {
  const path = memoryPath({ project, scope: "", type: "", q: "", all: false });
  return {
    items: (asEntries(await get(path)) ?? []).map(({ scope, id, title, type }) => ({
      key: `memory:${scope}:${id}`,
      group: "Memory",
      icon: "memory",
      title,
      detail: type,
      action: { kind: "memory", project, title },
    })),
  };
}

const FROM_AGENTD = { Chats: chats, Workflows: workflows, Memory: memory };

/** The items read so far; what to tell the user about them; and whether some are still read.
 *  Without a project (the service has not answered yet) only the files are there. */
export function useItems(project: string | null): {
  items: Item[];
  notes: string[];
  reading: boolean;
} {
  const [reads, setReads] = useState<Record<string, Read>>({});
  const closed = useRef(false);

  const add = (name: string, reading: Promise<Read>) =>
    void reading
      .catch((failure: unknown): Read => {
        const why = failure instanceof Error ? failure.message : String(failure);
        return { items: [], note: `${name} could not be read: ${why}` };
      })
      .then((read) => {
        if (!closed.current) setReads((now) => ({ ...now, [name]: read }));
      });

  useEffect(() => {
    closed.current = false;
    add("Files", files());
    return () => {
      closed.current = true;
    };
  }, []);

  useEffect(() => {
    if (project === null) return;
    for (const [name, read] of Object.entries(FROM_AGENTD)) add(name, read(project));
  }, [project]);

  const done = Object.values(reads);
  const waiting =
    project === null ? ["Waiting for the service: only files and commands are searched."] : [];
  return {
    items: done.flatMap((read) => read.items),
    notes: [...waiting, ...done.flatMap((read) => read.note ?? [])],
    reading: done.length < (project === null ? 1 : 4),
  };
}
