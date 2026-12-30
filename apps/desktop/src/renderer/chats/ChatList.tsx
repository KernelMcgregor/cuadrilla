// The Chats sidebar (ADR 0013, ADR 0015): New chat, then the folder's chats by state, each with a
// dot, when it last changed and one line of what is happening. A chat's menu (a right-click, or
// its ⋯ button) marks it done, snoozes, renames, archives and deletes it. The foot opens the
// snoozed chats and the archive in place of the list; the archive's search finds any chat by its
// title or its record, archived or not (ADR 0014), and opening one lets you continue it. Agents outside any chat,
// when there are some, are listed under the chats.

import { useEffect, useRef, useState } from "react";

import { agentsOf, asChecklists, chatOf, type Checklist } from "../chat/record";
import { Dot } from "../design/Badge";
import { Button } from "../design/Button";
import { List, ListRow } from "../design/List";
import { Menu, type MenuItem } from "../design/Menu";
import { Term } from "../design/Term";
import { useReveal } from "../layout/reveal";
import { readyOf } from "../preview/ReadyBar";
import { mac, shortcut } from "../palette/keys";
import { selectAgent, useSelectedAgent } from "../session/selection";
import { childRepos, type AgentView, type LiveState } from "../tasks/state";
import { statusOf, statusTone, waitingOnYou } from "../tasks/tree";
import { useLiveState } from "../tasks/useLiveState";
import { chatIdOf } from "../team/team";
import { useChatActions } from "./actions";
import { chatPath, problem, readChats, useChatChanges } from "./api";
import type { Action } from "./ChatDialog";
import { noteChats } from "./open";
import { ago, groupChats, outsideChats, stateOf, summary, teamOf, type ListedChat } from "./list";
import { openNewChat, useNewChat } from "./newChatStore";
import { pullsOf, useBranchPulls } from "./pulls";
import { foundLine, searchChats, SEARCH_MS, type Found } from "./search";

const NONE: ListedChat[] = [];

/** How often a working chat's steps are read: not with each live state, one read a chat. */
export const STEPS_MS = 10_000;

export function ChatList({ onPick }: { /** A chat, or New chat, was picked. */ onPick?(): void }) {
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
        onClick={() => {
          openNewChat();
          onPick?.();
        }}
        disabled={!running || project === undefined}
      >
        New chat
        <span className="keys" aria-hidden>
          {shortcut("N")}
        </span>
      </Button>
      {!running && <p className="stale">The service is not running; this may be out of date.</p>}
      {project !== undefined && (
        <ProjectChats
          key={project}
          project={project}
          state={state}
          starts={starts}
          onPick={onPick}
        />
      )}
    </div>
  );
}

function ProjectChats({
  project,
  state,
  starts,
  onPick,
}: {
  project: string;
  state: LiveState;
  starts: number;
  onPick?(): void;
}) {
  const changes = useChatChanges();
  const [chats, setChats] = useState<ListedChat[] | null>(null);
  const [snoozed, setSnoozed] = useState<ListedChat[]>([]);
  const [archive, setArchive] = useState<ListedChat[] | null>(null);
  const archived = archive ?? NONE;
  /** The agents there were when the chats were read: a newer one may be in a chat not read yet. */
  const [known, setKnown] = useState<ReadonlySet<string>>(new Set());
  const [shown, setShown] = useState<"snoozed" | "archived" | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const { act, rename, failed, dialog } = useChatActions(project);
  const [query, setQuery] = useState("");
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
        setKnown(new Set(agentsOf(state).map((agent) => agent.id)));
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
  const archivedIds = state.archived.join();
  useEffect(() => {
    let current = true;
    readChats(project, "archived")
      .then((hidden) => current && setArchive(hidden))
      .catch((failure) => current && setUnread(problem(failure)));
    return () => {
      current = false;
    };
  }, [project, archivedIds, starts, changes]);

  const branches = (chats ?? [])
    .map((chat) => `${chat.branch}:${chat.state}:${chat.repos?.map((repo) => repo.name)}`)
    .join(" ");
  const repos = childRepos(state.projects.find((each) => each.name === project));
  const names = repos.map((repo) => repo.name);
  const pulls = useBranchPulls(project, branches, names);

  const agents = agentsOf(state);
  const everyChat = [...(chats ?? []), ...snoozed, ...archived];
  const outside =
    chats === null || archive === null
      ? []
      : outsideChats(agents, everyChat).filter((agent) => known.has(agent.id));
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

  const openChat = (chat: ListedChat) => {
    selectAgent(chat.id);
    reveal("chat");
    onPick?.();
  };
  const row = (chat: ListedChat) => (
    <ChatRow
      key={chat.id}
      chat={chat}
      project={project}
      state={state}
      starts={starts}
      selected={chat.id === open?.id}
      pulls={pullsOf(chat, pulls)}
      repos={repos.length}
      error={failed?.id === chat.id ? failed.text : null}
      onOpen={() => openChat(chat)}
      onAct={(action, body) => void act(chat, action, body)}
      onRename={() => rename(chat)}
    />
  );
  const toggle = (which: "snoozed" | "archived") => {
    setQuery("");
    setShown((current) => (current === which ? null : which));
  };
  // Emptied by its last chat's leaving, a list of the foot gives way to the chats.
  const listing = shown === "snoozed" && snoozed.length === 0 ? null : shown;
  const searching = listing === "archived" && query.trim() !== "";

  return (
    <>
      <div className="chat-scroll">
        {listing === "archived" && (
          <input
            type="search"
            className="chat-search"
            aria-label="Search chats"
            placeholder="Search every chat"
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              if (query !== "") setQuery("");
              else setShown(null);
            }}
          />
        )}
        {searching && (
          <SearchResults
            project={project}
            query={query.trim()}
            changes={changes}
            openId={open?.id ?? null}
            onOpen={openChat}
          />
        )}
        {!searching && unread !== null && (
          <p className="error" role="alert">
            {unread}
          </p>
        )}
        {listing === "snoozed" && (
          <section className="chat-group">
            <h2>Snoozed</h2>
            <List label="Snoozed">{snoozed.map(row)}</List>
          </section>
        )}
        {listing === "archived" && !searching && archived.length > 0 && (
          <section className="chat-group">
            <h2>Archive</h2>
            <List label="Archive">{archived.map(row)}</List>
          </section>
        )}
        {listing === "archived" && !searching && archive !== null && archived.length === 0 && (
          <p className="placeholder">No archived chats.</p>
        )}
        {listing === null &&
          (chats === null
            ? unread === null && <p className="placeholder">Reading the chats…</p>
            : groupChats(chats).map((group) => (
                <section key={group.state.id} className="chat-group">
                  <h2>
                    <Term
                      word={group.state.id === "in_review" ? "review" : null}
                      marked={false}
                      stop={false}
                    >
                      {group.state.label}
                    </Term>
                  </h2>
                  <List label={group.state.label}>{group.chats.map(row)}</List>
                </section>
              )))}
        {listing === null && outside.length > 0 && (
          <section className="chat-group">
            <h2>Outside chats</h2>
            <List label="Outside chats">
              {outside.map((agent) => (
                <ListRow
                  key={agent.id}
                  title={agent.name}
                  leading={
                    <Dot
                      tone={statusTone(agent)}
                      title={statusOf(agent)}
                      data-testid="status"
                      data-status={statusOf(agent)}
                    />
                  }
                  detail={outsideLine(agent, state)}
                  selected={
                    agentId !== null && open === null && chatIdOf(agentId, agents) === agent.id
                  }
                  onClick={() => {
                    selectAgent(agent.id);
                    reveal("chat");
                    onPick?.();
                  }}
                />
              ))}
            </List>
          </section>
        )}
      </div>
      {chats !== null && (
        <div className="chat-foot">
          {snoozed.length > 0 && (
            <Button
              variant="ghost"
              aria-expanded={listing === "snoozed"}
              onClick={() => toggle("snoozed")}
            >
              Snoozed {snoozed.length}
            </Button>
          )}
          <Button
            variant="ghost"
            aria-expanded={listing === "archived"}
            onClick={() => toggle("archived")}
          >
            {archived.length > 0 ? `Archive ${archived.length}` : "Archive"}
          </Button>
        </div>
      )}
      {dialog}
    </>
  );
}

/** What a row says of an agent outside any chat, and of the agents below it. */
function outsideLine(agent: AgentView, state: LiveState): string {
  const waiting = waitingOnYou(state);
  if (teamOf(agent.id, agentsOf(state)).some(({ id }) => waiting.has(id))) return "Waiting on you";
  return agent.paused_by_user ? "Taken over" : statusOf(agent);
}

/** The chats that hold the search's words, in place of the list while there is a search. */
function SearchResults({
  project,
  query,
  changes,
  openId,
  onOpen,
}: {
  project: string;
  query: string;
  changes: number;
  openId: string | null;
  onOpen(chat: ListedChat): void;
}) {
  const [found, setFound] = useState<{ query: string; results: Found[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Asked once the keys stop; an answer to an earlier search is dropped.
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      setError(null);
      searchChats(project, query)
        .then((results) => {
          if (!current) return;
          setFound({ query, results });
          setError(null);
        })
        .catch((failure) => current && setError(problem(failure)));
    }, SEARCH_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [project, query, changes]);

  if (error !== null) {
    return (
      <p className="error" role="alert">
        {error}
      </p>
    );
  }
  if (found === null) return <p className="placeholder">Searching…</p>;
  if (found.results.length === 0) {
    return <p className="placeholder">No chat holds “{found.query}”.</p>;
  }
  return (
    <section className="chat-group">
      <h2>{found.results.length === 1 ? "1 chat" : `${found.results.length} chats`}</h2>
      <List label="Search results">
        {found.results.map((each) => {
          const { chat } = each;
          const { id, label, dot } = stateOf(chat);
          const line = foundLine(each);
          const away = chat.archived ? "Archived" : chat.snoozed_until ? "Snoozed" : null;
          return (
            <ListRow
              key={chat.id}
              title={chat.title}
              leading={<Dot tone={dot} title={label} data-state={id} />}
              detail={
                <span title={line}>
                  {away !== null && <span className="chat-away">{away} · </span>}
                  {line}
                </span>
              }
              meta={ago(chat.last_activity)}
              selected={chat.id === openId}
              onClick={() => onOpen(chat)}
            />
          );
        })}
      </List>
    </section>
  );
}

const canMarkDone = (chat: ListedChat) => !chat.archived && !chat.marked_done;

function ChatRow({
  chat,
  project,
  state,
  starts,
  selected,
  pulls,
  repos,
  error,
  onOpen,
  onAct,
  onRename,
}: {
  chat: ListedChat;
  project: string;
  state: LiveState;
  starts: number;
  selected: boolean;
  /** Its open pull requests. */
  pulls: ReturnType<typeof pullsOf>;
  /** How many repositories the folder holds, when it is none itself. */
  repos: number;
  error: string | null;
  onOpen(): void;
  onAct(action: Action, body?: Record<string, unknown>): void;
  onRename(): void;
}) {
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const agents = state.projects.flatMap((each) => each.agents);
  const checklists = useChecklists(project, chat, starts);
  const { id, label, dot } = stateOf(chat);
  const line = chat.snoozed_until
    ? `${label} · until ${new Date(chat.snoozed_until).toLocaleDateString()}`
    : summary(
        chat,
        agents,
        state.decisions,
        checklists,
        pulls[0]?.number ?? null,
        repos === 0
          ? null
          : { total: repos, pulls: pulls.flatMap(({ number, repo }) => (repo ? [{ number, repo }] : [])) },
        readyOf(state, chat.id) !== null,
      );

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
    else items.push(["Snooze for a week", () => onAct("snooze")]);
  }
  items.push(["Rename", onRename]);
  if (!chat.archived) items.push(["Archive", () => onAct("archive")]);
  items.push(["Delete chat…", () => onAct("delete"), undefined, { danger: true }]);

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
        setMenuAt({ x: event.clientX, y: event.clientY });
      }}
      actions={<Menu label={`Actions for ${chat.title}`} items={items} at={menuAt} />}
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
