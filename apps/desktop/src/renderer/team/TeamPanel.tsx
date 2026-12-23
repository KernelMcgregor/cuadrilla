// The Team tab (ADR 0013, ADR 0015), for a chat with more than one agent: on the left the
// agents, each under the one that started it, with its model, owned files, checklist and actions;
// on the right every message between them, with the contracts marked, and a box to message one agent.

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { FOLLOW_MS } from "../chat/ChatPanel";
import { clock } from "../chat/Lines";
import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import { useDraft } from "../layout/drafts";
import { useReveal } from "../layout/reveal";
import { Composer } from "../session/Composer";
import { selectAgent, useSelectedAgent } from "../session/selection";
import type { LiveState } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { MemberCard } from "./MemberCard";
import { readMessages, useTeam, type Member, type TeamMessage } from "./team";

const problem = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

const NOBODY: readonly string[] = [];

export function TeamPanel() {
  const { state, running, starts } = useLiveState();
  const found = useTeam(useSelectedAgent(), state, starts);
  if (found === null) return <p className="placeholder">Open a chat to see its team.</p>;
  if (found.team.length === 0) return <p className="placeholder">Reading the team…</p>;
  return <Team key={found.chatId} {...found} state={state} running={running} />;
}

function Team({
  chatId,
  team,
  refresh,
  state,
  running,
}: {
  chatId: string;
  team: Member[];
  refresh(): Promise<void>;
  state: LiveState | null;
  running: boolean;
}) {
  const reveal = useReveal();
  const [messages, setMessages] = useState<TeamMessage[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useDraft<string | null>(`team-to:${chatId}`, null);
  /** Whom the last message went to. */
  const [sent, setSent] = useState<string | null>(null);

  // The effects below read the team as it is when they run.
  const now = useRef(team);
  now.current = team;
  const latest = useRef(0);
  async function read() {
    const ticket = ++latest.current;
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
  // An archived agent takes no message.
  const takers = team.filter((each) => each.agent !== null);
  const to =
    takers.find((each) => each.id === picked) ??
    takers.find((each) => each.id !== chatId) ??
    takers[0];

  function open(id: string) {
    selectAgent(id);
    reveal("chat");
  }

  return (
    <div className="chat team-view" data-stale={!running}>
      <section className="roster" aria-label="Agents of this chat">
        <h3>
          {team.length} {team.length === 1 ? "agent" : "agents"}
        </h3>
        <ul>
          {team.map((member) => (
            <MemberCard
              key={member.id}
              member={member}
              state={state}
              onOpen={() => open(member.id)}
            />
          ))}
        </ul>
      </section>
      <section className="conversation-column" aria-label="Team messages">
        {!running && <p className="stale">The service is not running; this may be out of date.</p>}
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {messages === null ? (
          error === null && <p className="placeholder">Reading the messages…</p>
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
            {messages.length === 0 && (
              <li className="placeholder">The agents have not messaged each other yet.</li>
            )}
            {messages.map((each) => (
              <Said key={each.id} message={each} nameOf={nameOf} />
            ))}
          </ol>
        )}
        <p className="sent" role="status">
          {sent !== null && (
            <>
              Sent to {nameOf(sent)}.{" "}
              <Button variant="link" onClick={() => open(sent)}>
                Open its conversation
              </Button>
            </>
          )}
        </p>
        {to !== undefined && (
          <>
            <label className="to">
              To
              <select
                value={to.id}
                onChange={(event) => {
                  setPicked(event.target.value);
                  setSent(null);
                }}
              >
                {takers.map((each) => (
                  <option key={each.id} value={each.id}>
                    {each.name}
                  </option>
                ))}
              </select>
            </label>
            <Composer
              key={to.id}
              agentId={to.id}
              agentName={to.name}
              // What the Preview offers goes to the Chat tab's composer.
              takesFor={NOBODY}
              onSent={() => {
                setSent(to.id);
                pinned.current = true;
                void read();
              }}
            />
          </>
        )}
      </section>
    </div>
  );
}

function Said({ message, nameOf }: { message: TeamMessage; nameOf: (id: string) => string }) {
  const from = nameOf(message.sender_id);
  const to = nameOf(message.recipient_id);
  return (
    <li className="message" aria-label={`${from} to ${to}`} data-contract={message.contract}>
      <div className="top">
        <strong>{from}</strong>
        <span className="note">→ {to}</span>
        {message.contract && <Badge>contract</Badge>}
        {message.mode === "blocking" && <Badge tone="waiting">blocking</Badge>}
        <span className="when">
          {message.delivered_at === null && "not read yet · "}
          {clock(message.created_at)}
        </span>
      </div>
      <div className="body">{message.body}</div>
      {message.attachment_path && (
        <p className="note">
          Attached: <code>{message.attachment_path}</code>
        </p>
      )}
    </li>
  );
}
