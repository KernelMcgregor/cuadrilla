// The Chats sidebar (ADR 0013, ADR 0015): New chat, then the folder's chats by state, each with a
// dot, when it last changed and one line of what is happening. A chat's menu (its ⋯ button, or
// a right-click) marks it done, snoozes, renames, archives and deletes it; the snoozed and the
// archived chats are at the foot.

import { useCallback, useEffect, useRef, useState } from "react";

import { asChecklists, chatOf, type Checklist } from "../chat/record";
import { Dot } from "../design/Badge";
import { Button } from "../design/Button";
import { List, ListRow } from "../design/List";
import { Menu, type MenuItem } from "../design/Menu";
import { useReveal } from "../layout/reveal";
import { mac, shortcut } from "../palette/keys";
import { selectAgent, useSelectedAgent } from "../session/selection";
import type { LiveState } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { chatPath, chatsChanged, problem, readChats, useChatChanges } from "./api";
import { noteChats } from "./open";
import { ChatDialog, type Action, type Ask } from "./ChatDialog";
import { ago, groupChats, stateOf, summary, type ListedChat } from "./list";
import { openNewChat, useNewChat } from "./newChatStore";

/** How often a working chat's steps are read: not with each live state, one read a chat. */
export const STEPS_MS = 10_000;

export function ChatList() {
  const { state, running, starts } = useLiveState();
  const creating = useNewChat() !== null;
  if (state === null) return <p className="placeholder">Waiting for the service…</p>;
  // The window's folder is one project (main/folders.ts).
  const project = state.projects[0]?.name;
  return (
    <div className="chats" data-stale={!running}>
      <Button
        className="new-chat"
        aria-pressed={creating}
        aria-keyshortcuts={mac() ? "Meta+N" : "Control+N"}
        onClick={() => openNewChat()}
        disabled={!running || project === undefined}
      >
        New chat
        <span className="keys" aria-hidden>
          {shortcut("N")}
        </span>
      </Button>
      {!running && <p className="stale">The service is not running; this may be out of date.</p>}
      {project !== undefined && (
        <ProjectChats key={project} project={project} state={state} starts={starts} />
      )}
    </div>
  );
}

function ProjectChats({
  project,
  state,
  starts,
}: {
  project: string;
  state: LiveState;
  starts: number;
}) {
  const changes = useChatChanges();
  const [chats, setChats] = useState<ListedChat[] | null>(null);
  const [snoozed, setSnoozed] = useState<ListedChat[]>([]);
  const [archived, setArchived] = useState<ListedChat[]>([]);
  const [shown, setShown] = useState<"snoozed" | "archived" | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [failed, setFailed] = useState<{ id: string; text: string } | null>(null);
  const agentId = useSelectedAgent();
  const reveal = useReveal();

  // A snooze ends, and the idle rule moves a chat, with no push: look again when you come back.
  const [visits, setVisits] = useState(0);
  useEffect(() => {
    const visit = () => setVisits((count) => count + 1);
    window.addEventListener("focus", visit);
    return () => window.removeEventListener("focus", visit);
  }, []);

  useEffect(() => {
    let current = true;
    Promise.all([readChats(project), readChats(project, "snoozed")])
      .then(([listed, hidden]) => {
        if (!current) return;
        setChats(listed);
        setSnoozed(hidden);
        setUnread(null);
      })
      .catch((failure) => current && setUnread(problem(failure)));
    return () => {
      current = false;
    };
  }, [project, state, starts, changes, visits]);

  // The open chat's tabs read its row from here.
  useEffect(() => {
    noteChats(project, [...(chats ?? []), ...snoozed, ...archived]);
  }, [project, chats, snoozed, archived]);

  // The archive can be long and changes seldom: read when it does, not with each live state.
  const archive = state.archived.join();
  useEffect(() => {
    let current = true;
    readChats(project, "archived")
      .then((hidden) => current && setArchived(hidden))
      .catch((failure) => current && setUnread(problem(failure)));
    return () => {
      current = false;
    };
  }, [project, archive, starts, changes]);

  const act = useCallback(
    async (chat: ListedChat, action: Action, body: Record<string, unknown> = {}) => {
      setFailed(null);
      const path =
        action === "restore"
          ? `/api/agents/${encodeURIComponent(chat.id)}/restore`
          : `${chatPath(project, chat.id)}/${action}`;
      try {
        const reply = (await window.openfleet.agentd.call("POST", path, body)) as {
          confirm?: unknown;
        } | null;
        if (
          typeof reply?.confirm === "string" &&
          (action === "done" || action === "archive" || action === "delete")
        ) {
          setAsk({ kind: action, chat, text: reply.confirm });
          return;
        }
        setAsk(null);
        chatsChanged();
      } catch (failure) {
        setFailed({ id: chat.id, text: problem(failure) });
      }
    },
    [project],
  );

  const agents = state.projects.flatMap((each) => each.agents);
  const everyChat = [...(chats ?? []), ...snoozed, ...archived];
  const open = agentId === null ? null : (chatOf(agentId, agents, everyChat) as ListedChat | null);

  // ⌘D marks the open chat done, as its menu says.
  const latest = useRef(open);
  latest.current = open;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "d" || event.repeat) return;
      const chat = latest.current;
      if (chat === null || !canMarkDone(chat)) return;
      if (document.querySelector('[aria-modal="true"]') !== null) return;
      event.preventDefault();
      void act(chat, "done");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [act]);

  const row = (chat: ListedChat) => (
    <ChatRow
      key={chat.id}
      chat={chat}
      project={project}
      state={state}
      starts={starts}
      selected={chat.id === open?.id}
      error={ask === null && failed?.id === chat.id ? failed.text : null}
      onOpen={() => {
        selectAgent(chat.id);
        reveal("chat");
      }}
      onAct={(action, body) => void act(chat, action, body)}
      onAsk={(kind) => {
        setFailed(null);
        setAsk({ kind, chat });
      }}
    />
  );
  const toggle = (which: "snoozed" | "archived") =>
    setShown((current) => (current === which ? null : which));

  return (
    <>
      {unread !== null && (
        <p className="error" role="alert">
          {unread}
        </p>
      )}
      {chats === null
        ? unread === null && <p className="placeholder">Reading the chats…</p>
        : groupChats(chats).map((group) => (
            <section key={group.state.id} className="chat-group">
              <h3>{group.state.label}</h3>
              <List label={group.state.label}>{group.chats.map(row)}</List>
            </section>
          ))}
      {chats?.length === 0 && (
        <p className="placeholder">No chats here. New chat starts one.</p>
      )}
      {(snoozed.length > 0 || archived.length > 0) && (
        <div className="chat-foot">
          {snoozed.length > 0 && (
            <Button
              variant="ghost"
              aria-expanded={shown === "snoozed"}
              onClick={() => toggle("snoozed")}
            >
              Snoozed {snoozed.length}
            </Button>
          )}
          {archived.length > 0 && (
            <Button
              variant="ghost"
              aria-expanded={shown === "archived"}
              onClick={() => toggle("archived")}
            >
              Archive {archived.length}
            </Button>
          )}
        </div>
      )}
      {shown === "snoozed" && snoozed.length > 0 && (
        <List label="Snoozed">{snoozed.map(row)}</List>
      )}
      {shown === "archived" && archived.length > 0 && (
        <List label="Archive">{archived.map(row)}</List>
      )}
      {ask !== null && (
        <ChatDialog
          key={`${ask.kind}:${ask.chat.id}`}
          ask={ask}
          error={failed?.id === ask.chat.id ? failed.text : null}
          onAct={act}
          onClose={() => {
            setAsk(null);
            setFailed(null);
          }}
        />
      )}
    </>
  );
}

const canMarkDone = (chat: ListedChat) => !chat.archived && !chat.marked_done;

function ChatRow({
  chat,
  project,
  state,
  starts,
  selected,
  error,
  onOpen,
  onAct,
  onAsk,
}: {
  chat: ListedChat;
  project: string;
  state: LiveState;
  starts: number;
  selected: boolean;
  error: string | null;
  onOpen(): void;
  onAct(action: Action, body?: Record<string, unknown>): void;
  onAsk(kind: "rename" | "snooze"): void;
}) {
  const agents = state.projects.flatMap((each) => each.agents);
  const checklists = useChecklists(project, chat, starts);
  const { id, label, dot } = stateOf(chat);
  const line = chat.snoozed_until
    ? `${label} · until ${new Date(chat.snoozed_until).toLocaleDateString()}`
    : summary(chat, agents, state.decisions, checklists);

  const items: MenuItem[] = [];
  if (chat.archived) items.push(["Restore", () => onAct("restore")]);
  else {
    if (canMarkDone(chat)) {
      items.push(["Mark done", () => onAct("done"), undefined, { keys: "⌘D" }]);
    }
    if (chat.marked_done || id === "in_review") {
      items.push(["Back to working", () => onAct("working")]);
    }
    if (chat.snoozed_until) items.push(["End snooze", () => onAct("snooze", { until: null })]);
    else {
      items.push(["Snooze for a week", () => onAct("snooze")]);
      items.push(["Snooze until…", () => onAsk("snooze")]);
    }
  }
  items.push(["Rename…", () => onAsk("rename")]);
  if (!chat.archived) items.push(["Archive", () => onAct("archive")]);
  items.push(["Delete…", () => onAct("delete"), undefined, { danger: true }]);

  return (
    <ListRow
      title={chat.title}
      leading={<Dot tone={dot} title={label} data-state={id} />}
      detail={
        <span data-state={id} title={line}>
          {line}
        </span>
      }
      meta={ago(chat.last_activity)}
      selected={selected}
      onClick={onOpen}
      onContextMenu={(event) => {
        event.preventDefault();
        const row = event.currentTarget.closest("li");
        row?.querySelector<HTMLElement>('[aria-haspopup="menu"][aria-expanded="false"]')?.click();
      }}
      actions={<Menu label={`Actions for ${chat.title}`} items={items} />}
      below={
        error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )
      }
    />
  );
}

/** The checklists of a chat at work, for its steps; none for any other. A failed read keeps
 *  what was read: the row says enough without them. */
function useChecklists(
  project: string,
  chat: ListedChat,
  starts: number,
): Checklist[] {
  const [checklists, setChecklists] = useState<Checklist[]>([]);
  const works = chat.state === "working" && !chat.archived;
  const path = `${chatPath(project, chat.id)}/checklists`;
  useEffect(() => {
    if (!works) return;
    let current = true;
    const read = () =>
      window.openfleet.agentd
        .call("GET", path)
        .then((raw) => current && setChecklists(asChecklists(raw) ?? []))
        .catch(() => {});
    void read();
    const timer = setInterval(() => void read(), STEPS_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [works, path, starts]);
  return works ? checklists : [];
}
