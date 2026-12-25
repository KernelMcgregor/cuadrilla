// What the palette searches besides the commands: the project's chats, workflows and memory from
// agentd, and the folder's files from the main process. Read when the palette opens. A source
// that can't be read says why, and the others still work. What only adds to a row, the steps of a
// chat at work and who changed a file in the open chat, comes after it, or not at all.

import { useEffect, useMemo, useRef, useState } from "react";

import type { ChangeList } from "../changes/changes";
import { asChecklists, asRecord, filesOf, type Checklist, type RecordEntry } from "../chat/record";
import { chatPath, readChats } from "../chats/api";
import { stateOf, stepsOf } from "../chats/list";
import { asEntries, memoryPath, typeName } from "../memory/memory";
import { asWorkflowList } from "../workflows/workflows";
import type { AgentView } from "../tasks/state";
import type { Item } from "./search";

interface Read {
  items: Item[];
  note?: string;
  /** The chats at work, whose steps are read next. */
  working?: string[];
}

/** The open chat, whose changed files say so. */
export interface OpenFiles {
  id: string;
  changes: ChangeList | null;
}

const NOBODY: readonly AgentView[] = [];

const get = (path: string) => window.openfleet.agentd.call("GET", path);

async function chats(project: string): Promise<Read> {
  const found = await readChats(project);
  return {
    items: found.map((chat) => ({
      key: `chat:${chat.id}`,
      group: "Chats",
      icon: "chats",
      title: chat.title,
      detail: stateOf(chat).label.toLowerCase(),
      action: { kind: "chat", id: chat.id, title: chat.title },
    })),
    working: found.filter((chat) => chat.state === "working").map((chat) => chat.id),
  };
}

async function files(): Promise<Read> {
  const { paths, truncated } = await window.openfleet.folder.files();
  return {
    items: paths.map((path) => ({
      key: `file:${path}`,
      group: "Files",
      icon: "page",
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
  const path = memoryPath(project);
  return {
    items: (asEntries(await get(path)) ?? []).map(({ scope, id, title, type, body }) => ({
      key: `memory:${scope}:${id}`,
      group: "Memory",
      icon: "memory",
      title,
      detail: typeName(type).toLowerCase(),
      text: body,
      action: { kind: "memory", project, title },
    })),
  };
}

const FROM_AGENTD = { Chats: chats, Workflows: workflows, Memory: memory };

/** The items read so far; what to tell the user about them; and whether some are still read.
 *  Without a project (the service has not answered yet) only the files are there; without a
 *  folder, nothing is. */
export function useItems(
  project: string | null,
  folder: boolean,
  agents: readonly AgentView[] = NOBODY,
  open: OpenFiles | null = null,
): {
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
    if (folder) add("Files", files());
    return () => {
      closed.current = true;
    };
  }, [folder]);

  useEffect(() => {
    if (project === null) return;
    for (const [name, read] of Object.entries(FROM_AGENTD)) add(name, read(project));
  }, [project]);

  // The steps of the chats at work, and who edited what in the open one.
  const [checklists, setChecklists] = useState<Record<string, Checklist[]>>({});
  const [record, setRecord] = useState<RecordEntry[]>([]);
  const working = reads.Chats?.working;
  useEffect(() => {
    if (project === null) return;
    for (const id of working ?? []) {
      get(`${chatPath(project, id)}/checklists`).then(
        (raw) => {
          const read = asChecklists(raw);
          if (!closed.current && read !== null) setChecklists((now) => ({ ...now, [id]: read }));
        },
        () => {},
      );
    }
  }, [project, working]);
  const openId = open?.id ?? null;
  const edited = (open?.changes?.files.length ?? 0) > 0;
  useEffect(() => {
    setRecord([]);
    if (project === null || openId === null || !edited) return;
    let current = true;
    get(`${chatPath(project, openId)}/record`).then(
      (raw) => {
        if (current) setRecord(asRecord(raw)?.entries ?? []);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [project, openId, edited]);

  const done = Object.values(reads);
  const changes = open?.changes ?? null;
  const items = useMemo(() => {
    const changed = changedFiles(changes, agents, record);
    return done.flatMap((read) => read.items).map((item): Item => {
      const { action } = item;
      const more =
        action.kind === "chat"
          ? stepsOf(action.id, agents, checklists[action.id] ?? [])
          : action.kind === "file"
            ? changed.get(action.path)
            : undefined;
      return more ? { ...item, detail: [item.detail, more].filter(Boolean).join(" · ") } : item;
    });
    // `done` is made of `reads` each time.
  }, [reads, checklists, changes, agents, record]);
  const waiting =
    folder && project === null ? ["Waiting for the service: only files and commands are searched."] : [];
  return {
    items,
    notes: [...waiting, ...done.flatMap((read) => read.note ?? [])],
    reading: folder && done.length < (project === null ? 1 : 4),
  };
}

/** What the open chat did to its files, by path: "renderer +48 −6". */
function changedFiles(
  changes: ChangeList | null,
  agents: readonly AgentView[],
  record: readonly RecordEntry[],
): Map<string, string> {
  const editors = new Map<string, string>();
  for (const id of new Set(record.map((entry) => entry.agent_id))) {
    const name = agents.find((agent) => agent.id === id)?.name;
    // Edited by several, it is nobody's.
    for (const { path } of name === undefined ? [] : filesOf(record, id)) {
      editors.set(path, editors.has(path) ? "" : name!);
    }
  }
  return new Map(
    (changes?.files ?? []).map(({ path, added, removed }) => [
      path,
      [editors.get(path), added === null ? "" : `+${added}`, removed === null ? "" : `−${removed}`]
        .filter(Boolean)
        .join(" "),
    ]),
  );
}
