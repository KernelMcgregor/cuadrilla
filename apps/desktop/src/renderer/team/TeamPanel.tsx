// The Team tab (ADR 0013, ADR 0015), for a chat with more than one agent, as docs/design/
// 43-team-agent-detail.png draws it: on the left a card per agent, each under the one that started
// it; on the right what the picked one did, or every message between them, and a box to message one.

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { ShortenContext, useShortener } from "../chat/paths";
import type { RecordEntry } from "../chat/record";
import { NoChat } from "../chats/NoChat";
import { FOLLOW_MS, problem } from "../chats/api";
import { Button } from "../design/Button";
import { Icon } from "../design/Icon";
import { Rows } from "../design/List";
import { useDraft } from "../layout/drafts";
import { useReveal } from "../layout/reveal";
import { selectAgent, useSelectedAgent } from "../session/selection";
import { childRepos, type LiveState } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { AgentDetail, Messages } from "./AgentDetail";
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
  type TeamMessage,
} from "./team";
import { inAll, readWork, type AgentWork } from "./work";

/** What the agents did asks Git, so it is read less often than the messages while they work. */
const WORK_MS = 4 * FOLLOW_MS;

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
  const [work, setWork] = useState<ReadonlyMap<string, AgentWork> | null>(null);
  const [workError, setWorkError] = useState<string | null>(null);
  const [picked, setPicked] = useDraft<string | null>(`team-to:${chatId}`, null);
  const [all, setAll] = useState(false);
  const [asking, setAsking] = useState(false);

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

  const latestWork = useRef(0);
  async function readDid() {
    if (project === null) return;
    const ticket = ++latestWork.current;
    try {
      const did = await readWork(chatId, project);
      if (ticket !== latestWork.current) return;
      setWork(did);
      setWorkError(null);
    } catch (failure) {
      // What was read before stays.
      if (ticket === latestWork.current) setWorkError(problem(failure));
    }
  }

  // With each change of the team, and every few seconds while one of it works: a message
  // changes no agent's state.
  const shape = team.map((each) => `${each.id}:${each.status}`).join(" ");
  useEffect(() => {
    void read();
    void readDid();
  }, [shape, running]);
  const busy = team.some((each) => each.status === "running");
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => {
      void read();
      void refresh();
    }, FOLLOW_MS);
    const slower = setInterval(() => void readDid(), WORK_MS);
    return () => {
      clearInterval(timer);
      clearInterval(slower);
    };
  }, [busy, refresh]);

  const log = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    if (log.current && pinned.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages?.length, all]);

  const names = new Map(team.map((each) => [each.id, each.name]));
  const nameOf = (id: string) => (id === "user" ? "you" : (names.get(id) ?? id));
  const colours = looks(team, chatId);
  const lines = treeLines(team);
  const uses = usesNow(record, team);
  // At first a worker that is at work.
  const workers = team.filter((each) => each.id !== chatId && each.agent !== null);
  const shown =
    team.find((each) => each.id === picked) ??
    workers.find((each) => each.status === "running") ??
    workers[0] ??
    team[0];
  // An archived agent takes no message.
  const takers = team.filter((each) => each.agent !== null);
  const said = gathered(messages ?? []);
  const repos = childRepos(state?.projects.find((each) => each.name === project)).length;

  function pick(id: string) {
    setPicked(id);
    setAll(false);
  }
  function open(id: string) {
    selectAgent(id);
    reveal("chat");
  }

  return (
    <div className="chat team-view" data-stale={!running}>
      <section className="roster" aria-label="Agents of this chat">
        <h3>
          <span>
            Team · {team.length} {team.length === 1 ? "agent" : "agents"}
          </span>
          {work !== null && <span className="roster-sum">{inAll(work.values())}</span>}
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
              work={work?.get(member.id) ?? null}
              repos={repos}
              picked={!all && member.id === shown.id}
              onPick={() => pick(member.id)}
            />
          ))}
        </Rows>
        {team[0].agent !== null && (
          <Button
            variant="ghost"
            className="roster-add"
            title="Ask the lead for one: it starts the agents of its chat"
            onClick={() => {
              pick(chatId);
              setAsking(true);
            }}
          >
            <Icon name="add" /> Add an agent
          </Button>
        )}
      </section>
      <section className="conversation-column" aria-label="What the agent did">
        {!running && <p className="stale">The service is not running; this may be out of date.</p>}
        {[error, workError].map(
          (each, n) =>
            each !== null && (
              <p key={n} className="error" role="alert">
                {each}
              </p>
            ),
        )}
        {all ? (
          <article className="agent-detail" aria-label="All messages">
            <header>
              <h3>All messages</h3>
              <Button onClick={() => setAll(false)}>Back to {shown.name}</Button>
            </header>
            <div
              className="agent-did"
              ref={log}
              onScroll={(event) => {
                const box = event.currentTarget;
                pinned.current = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
              }}
            >
              <Messages messages={said} nameOf={nameOf} looks={colours} />
            </div>
          </article>
        ) : (
          <AgentDetail
            key={shown.id}
            member={shown}
            team={team}
            chatId={chatId}
            project={project}
            state={state}
            work={work?.get(shown.id) ?? null}
            using={uses.get(shown.id) ?? null}
            looks={colours}
            nameOf={nameOf}
            messages={said.filter(
              (each) => each.sender_id === shown.id || each.recipients.includes(shown.id),
            )}
            onAll={said.length === 0 ? undefined : () => setAll(true)}
            onOpen={() => open(shown.id)}
          />
        )}
        {shown.agent !== null && (
          <MessageBox
            to={shown}
            takers={takers}
            onTo={pick}
            asking={asking}
            onAsked={() => setAsking(false)}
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
