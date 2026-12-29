// The Team tab (ADR 0013, ADR 0015), for a chat with more than one agent, as docs/design/
// 04-tab-team.png draws it: on the left a card per agent, each under the one that started it; on
// the right every message between them, with the contracts marked, and a box to message one.

import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

import { ShortenContext, useShortener } from "../chat/paths";
import { clock } from "../chat/words";
import type { RecordEntry } from "../chat/record";
import { NoChat } from "../chats/NoChat";
import { FOLLOW_MS, problem } from "../chats/api";
import { Avatar } from "../design/Avatar";
import { Badge } from "../design/Badge";
import { Rows } from "../design/List";
import { Markdown } from "../design/Markdown";
import { useDraft } from "../layout/drafts";
import { useReveal } from "../layout/reveal";
import { selectAgent, useSelectedAgent } from "../session/selection";
import type { LiveState } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { MemberCard } from "./MemberCard";
import { MessageBox } from "./MessageBox";
import {
  gathered,
  looks,
  readLatest,
  readMessages,
  treeLines,
  usesNow,
  useTeam,
  type Member,
  type Said as SaidMessage,
  type TeamMessage,
} from "./team";
import { shortBranch } from "../source/shortBranch";

export function TeamPanel() {
  const { state, running, starts } = useLiveState();
  const shorten = useShortener(state);
  const found = useTeam(useSelectedAgent(), state, starts);
  if (found === null) return <NoChat>A chat's agents show here.</NoChat>;
  if (found.team.length === 0) return <p className="pane-state">Reading the team…</p>;
  return (
    <ShortenContext value={shorten}>
      <Team key={found.chatId} {...found} state={state} running={running} />
    </ShortenContext>
  );
}

function Team({
  chatId,
  project,
  team,
  refresh,
  state,
  running,
}: {
  chatId: string;
  project: string | null;
  team: Member[];
  refresh(): Promise<void>;
  state: LiveState | null;
  running: boolean;
}) {
  const reveal = useReveal();
  const [messages, setMessages] = useState<TeamMessage[] | null>(null);
  const [record, setRecord] = useState<RecordEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useDraft<string | null>(`team-to:${chatId}`, null);

  // The effects below read the team as it is when they run.
  const now = useRef(team);
  now.current = team;
  const latest = useRef(0);
  async function read() {
    const ticket = ++latest.current;
    void readLatest(chatId, project).then((entries) => {
      if (ticket === latest.current) setRecord(entries);
    });
    try {
      const listed = await readMessages(chatId, now.current);
      if (ticket !== latest.current) return;
      setMessages(listed);
      setError(null);
    } catch (failure) {
      if (ticket === latest.current) setError(problem(failure));
    }
  }

  // With each change of the team, and every few seconds while one of it works: a message
  // changes no agent's state.
  const shape = team.map((each) => `${each.id}:${each.status}`).join(" ");
  useEffect(() => {
    void read();
  }, [shape, running]);
  const busy = team.some((each) => each.status === "running");
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => {
      void read();
      void refresh();
    }, FOLLOW_MS);
    return () => clearInterval(timer);
  }, [busy, refresh]);

  const log = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    if (log.current && pinned.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages?.length]);

  const names = new Map(team.map((each) => [each.id, each.name]));
  const nameOf = (id: string) => (id === "user" ? "you" : (names.get(id) ?? id));
  const colours = looks(team, chatId);
  const lines = treeLines(team);
  const uses = usesNow(record, team);
  // An archived agent takes no message. A worker that is at work comes first.
  const takers = team.filter((each) => each.agent !== null);
  const workers = takers.filter((each) => each.id !== chatId);
  const to =
    takers.find((each) => each.id === picked) ??
    workers.find((each) => each.status === "running") ??
    workers[0] ??
    takers[0];
  const branch = team[0].agent?.branch ?? null;

  function open(id: string) {
    selectAgent(id);
    reveal("chat");
  }

  return (
    <div className="chat team-view" data-stale={!running}>
      <section className="roster" aria-label="Agents of this chat">
        <h3>
          Team · {team.length} {team.length === 1 ? "agent" : "agents"}
          {branch !== null && (
            <>
              {" · "}Worktree{" "}
              <span className="roster-branch" title={branch}>
                {shortBranch(branch)}
              </span>
            </>
          )}
        </h3>
        <Rows>
          {team.map((member, n) => (
            <MemberCard
              key={member.id}
              member={member}
              team={team}
              state={state}
              look={colours.get(member.id)}
              using={uses.get(member.id) ?? null}
              lines={lines[n]}
              onOpen={() => open(member.id)}
            />
          ))}
        </Rows>
      </section>
      <section className="conversation-column" aria-label="Team messages">
        {!running && <p className="stale">The service is not running; this may be out of date.</p>}
        {error !== null && messages !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {messages === null ? (
          <p
            className="pane-state"
            role={error === null ? undefined : "alert"}
            data-failed={error !== null}
          >
            {error ?? "Reading the messages…"}
          </p>
        ) : messages.length === 0 ? (
          <p className="pane-state">The agents have not messaged each other yet.</p>
        ) : (
          <ol
            className="conversation"
            aria-label="Messages"
            ref={log}
            onScroll={(event) => {
              const box = event.currentTarget;
              pinned.current = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
            }}
          >
            {gathered(messages).map((each) => (
              <Said
                key={each.id}
                message={each}
                nameOf={nameOf}
                look={colours.get(each.sender_id) ?? null}
              />
            ))}
          </ol>
        )}
        {to !== undefined && (
          <MessageBox
            to={to}
            takers={takers}
            onTo={setPicked}
            onSent={() => {
              pinned.current = true;
              void read();
            }}
          />
        )}
      </section>
    </div>
  );
}

function Said({
  message,
  nameOf,
  look,
}: {
  message: SaidMessage;
  nameOf: (id: string) => string;
  look: number | null;
}) {
  const shorten = useContext(ShortenContext);
  const from = nameOf(message.sender_id);
  const to = message.recipients.map(nameOf).join(", ");
  return (
    <li className="message" aria-label={`${from} to ${to}`} data-contract={message.contract}>
      <Avatar name={from} look={look} />
      <div className="message-text">
        <div className="message-top">
          <strong>{from}</strong>
          <span className="message-to">→ {to}</span>
          {message.contract && <Badge>contract</Badge>}
          {message.mode === "blocking" && <Badge>blocking</Badge>}
          <span className="when">
            {message.delivered_at === null && "not read yet · "}
            {clock(message.created_at)}
          </span>
        </div>
        <div className="body">
          <Markdown text={message.body} shorten={shorten} />
        </div>
        {message.attachment_path && (
          <p className="message-file">
            <code>{shorten(message.attachment_path)}</code>
          </p>
        )}
      </div>
    </li>
  );
}
