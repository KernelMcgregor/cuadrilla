// The Chat tab (ADR 0013, ADR 0015): the conversation of the chat the agent picked in the sidebar
// is in, from the chat's record, with the Progress panel beside it. Showing picks everyone or
// one agent; picking a worker in the sidebar opens its chat showing it. The composer sends
// follow-ups to the lead, and Stop stops the chat's agents at work. A chat with one agent has that
// agent's actions in its header; an agent outside any chat shows as its card, with its actions.
//
// agentd pushes the record and the checklists (`/api/live?chat=`): the latest page, then what is
// new or changed. Until the first push, and with an older agentd that has none, they are read
// with each live state. The workflow's steps are read with each live state and each push.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { openChange } from "../changes/selection";
import { chatPath, problem as message, readChats, useChatChanges } from "../chats/api";
import { stateOf, teamOf } from "../chats/list";
import { Announce, PAUSE_MS } from "../design/Announce";
import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import type { TabId } from "../layout/model";
import { useReveal } from "../layout/reveal";
import { Composer } from "../session/Composer";
import { onSelectAgent, selectAgent, selectedAgent } from "../session/selection";
import type { AgentView, LiveState } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { AgentMarks, useAgentActions } from "../team/AgentActions";
import { MemberCard } from "../team/MemberCard";
import { chatIdOf, members } from "../team/team";
import { asChatRun, type WorkflowRun } from "../workflows/runs";
import { LineItem } from "./Lines";
import { Progress } from "./Progress";
import { StepStrip } from "./StepStrip";
import {
  agentsOf,
  asChecklists,
  asRecord,
  chatOf,
  lines,
  liveLines,
  mergeEntries,
  mergePage,
  PICKING,
  prependPage,
  type ChatSummary,
  type Checklist,
  type Page,
} from "./record";

/** The chat of the agent picked in the sidebar, or of `agent` when one is given (a chat opened
 *  beside). */
export function ChatPanel({ agent }: { agent?: string }) {
  const { state, running, starts } = useLiveState();
  const [picked, setAgentId] = useState(selectedAgent);
  const agentId = agent ?? picked;
  useEffect(() => onSelectAgent(setAgentId), []);
  if (agentId === null) {
    return <p className="placeholder">Open a chat from the list.</p>;
  }
  // An archived chat's agents may not be in the live state; the window has one project.
  const project =
    agentsOf(state).find((agent) => agent.id === agentId)?.project ??
    state?.projects[0]?.name ??
    null;
  if (project === null) return <p className="placeholder">Reading the chat…</p>;
  return (
    <FindChat
      key={agentId}
      agentId={agentId}
      project={project}
      state={state}
      running={running}
      starts={starts}
    />
  );
}

/** The chat the agent is in, from the project's chats; also a snoozed or an archived one. */
function FindChat({
  agentId,
  project,
  state,
  running,
  starts,
}: {
  agentId: string;
  project: string;
  state: LiveState | null;
  running: boolean;
  starts: number;
}) {
  const [chats, setChats] = useState<ChatSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const agents = agentsOf(state);
  const changes = useChatChanges();
  const chat = chats === null ? null : chatOf(agentId, agents, chats);

  // Read again with each live state: a new chat, or this one's state.
  useEffect(() => {
    let current = true;
    const team = agentsOf(state);
    readChats(project)
      .then(async (listed) => {
        if (chatOf(agentId, team, listed) !== null) return listed;
        const hidden = await Promise.all([
          readChats(project, "snoozed"),
          readChats(project, "archived"),
        ]);
        return listed.concat(...hidden);
      })
      .then((found) => {
        if (!current) return;
        setChats(found);
        setError(null);
      })
      .catch((failure) => current && setError(message(failure)));
    return () => {
      current = false;
    };
  }, [agentId, project, state, starts, changes]);

  if (chat === null) {
    if (error !== null) {
      return (
        <p className="error" role="alert">
          {error}
        </p>
      );
    }
    if (chats === null) return <p className="placeholder">Reading the chat…</p>;
    return <Outside agentId={agentId} agents={agents} state={state} running={running} />;
  }
  return (
    <Conversation
      key={chat.id}
      chat={chat}
      project={project}
      showingFirst={agentId === chat.id ? null : agentId}
      agents={agents}
      state={state}
      running={running}
      starts={starts}
    />
  );
}

/** An agent outside any chat (the project's lead, or one started on its own), with those below it. */
function Outside({
  agentId,
  agents,
  state,
  running,
}: {
  agentId: string;
  agents: AgentView[];
  state: LiveState | null;
  running: boolean;
}) {
  const team = members(chatIdOf(agentId, agents), agents, []);
  return (
    <div className="chat outside" data-stale={!running}>
      {!running && <p className="stale">The service is not running; this may be out of date.</p>}
      <p className="placeholder">This agent is in no chat.</p>
      {team.length > 0 && (
        <ul aria-label="Agents outside chats">
          {team.map((member) => (
            <MemberCard key={member.id} member={member} state={state} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** The chat's header with the actions of its only agent, and what they open under it. */
function WithActions({
  agent,
  state,
  header,
}: {
  agent: AgentView;
  state: LiveState | null;
  header(actions: ReactNode): ReactNode;
}) {
  const { menu, below } = useAgentActions(agent, state);
  return (
    <>
      {header(
        <>
          <AgentMarks agent={agent} />
          {menu}
        </>,
      )}
      {below}
    </>
  );
}

function Conversation({
  chat,
  project,
  showingFirst,
  agents,
  state,
  running,
  starts,
}: {
  chat: ChatSummary;
  project: string;
  showingFirst: string | null;
  agents: AgentView[];
  state: LiveState | null;
  running: boolean;
  starts: number;
}) {
  const [record, setRecord] = useState<Page | null>(null);
  const [checklists, setChecklists] = useState<Checklist[]>([]);
  const [run, setRun] = useState<WorkflowRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showing, setShowing] = useState<string | null>(showingFirst);
  const [stopping, setStopping] = useState(false);
  // Kept apart from `error`, which the next good read clears.
  const [unstopped, setUnstopped] = useState<string | null>(null);
  const latest = useRef(0);
  // What agentd pushes, which a read must not replace: its answer may be older.
  const pushed = useRef({ record: false, checklists: false });
  const reveal = useReveal();
  const base = chatPath(project, chat.id);
  const { label, tone } = stateOf(chat);

  const read = useCallback(async () => {
    // Only the last read counts: an earlier one may answer after it.
    const ticket = ++latest.current;
    try {
      const [page, lists, steps] = await Promise.all([
        pushed.current.record
          ? null
          : window.openfleet.agentd.call("GET", `${base}/record`).then(asRecord),
        pushed.current.checklists
          ? null
          : window.openfleet.agentd.call("GET", `${base}/checklists`).then(asChecklists),
        // An older agentd has no run view: the chat shows without its steps.
        window.openfleet.agentd.call("GET", `${base}/steps`).then(asChatRun, () => null),
      ]);
      if (ticket !== latest.current) return;
      if (!pushed.current.record) {
        if (page === null) throw new Error("agentd sent no record");
        setRecord((shown) => mergePage(shown, page));
      }
      if (!pushed.current.checklists) setChecklists(lists ?? []);
      setRun(steps);
      setError(null);
    } catch (failure) {
      if (ticket === latest.current) setError(message(failure));
    }
  }, [base]);

  async function earlier() {
    const first = record?.entries[0]?.id;
    if (first === undefined) return;
    try {
      const path = `${base}/record?before=${first}`;
      const page = asRecord(await window.openfleet.agentd.call("GET", path));
      if (page === null) throw new Error("agentd sent no record");
      setRecord((shown) => (shown === null ? page : prependPage(shown, page)));
    } catch (failure) {
      setError(message(failure));
    }
  }

  // Again when the service comes up, rather than when the old stream next tries to reconnect.
  useEffect(() => {
    pushed.current = { record: false, checklists: false };
    return window.openfleet.agentd.watchChat(chat.id, ({ event, data }) => {
      if (event === "checklists") {
        const lists = asChecklists(data);
        if (lists === null) return;
        pushed.current.checklists = true;
        setChecklists(lists);
      } else {
        const page = asRecord(data);
        if (page === null) return;
        if ("more" in data) {
          pushed.current.record = true;
          setRecord((shown) => mergePage(shown, page));
        } else {
          setRecord((shown) => shown && mergeEntries(shown, page.entries));
        }
      }
      void read();
    });
  }, [chat.id, read, starts]);

  useEffect(() => {
    void read();
  }, [read, state, starts]);

  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const team = checklists.length > 0 ? checklists.map((each) => each.agent_id) : [chat.id];
  // With more agents, each has its actions on its card in the Team tab.
  const alone = team.length === 1 && teamOf(chat.id, agents).length === 1;
  const only = alone ? byId.get(chat.id) : undefined;
  const working = team.filter((id) => byId.get(id)?.status === "running");
  const busy = working.length > 0;

  const names = new Map<string, string>([["user", "you"]]);
  for (const agent of agents) names.set(agent.id, agent.name);
  for (const each of checklists) names.set(each.agent_id, each.name);
  const nameOf = (id: string) => names.get(id) ?? id;
  const leadName = nameOf(chat.id);

  const entries = record?.entries ?? [];
  const shown = lines(entries, showing);
  const newestEdit = shown.findLast((line) => line.type === "edit")?.key;
  const live = liveLines(entries, checklists, working).filter(
    (each) => showing === null || each.agentId === showing,
  );

  const log = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);
  const size = `${shown.length}:${entries.at(-1)?.id ?? 0}`;
  useLayoutEffect(() => {
    if (log.current && pinned.current) log.current.scrollTop = log.current.scrollHeight;
  }, [size]);

  async function stop() {
    setStopping(true);
    setUnstopped(null);
    // The workers first: a stopped worker could wake its lead. One that won't stop doesn't keep
    // the others going.
    const lead = working.includes(chat.id) ? [chat.id] : [];
    const failures: string[] = [];
    for (const id of working.filter((each) => each !== chat.id).concat(lead)) {
      try {
        await window.openfleet.agentd.call("POST", `/api/agents/${encodeURIComponent(id)}/stop`, {});
      } catch (failure) {
        failures.push(`${nameOf(id)}: ${message(failure)}`);
      }
    }
    setUnstopped(failures.length > 0 ? failures.join("; ") : null);
    setStopping(false);
    void read();
  }

  /** The tabs follow the agent picked in the sidebar, which a chat opened beside may not
   *  have. */
  function show(tab: TabId) {
    if (!team.includes(selectedAgent() ?? "")) selectAgent(chat.id);
    reveal(tab);
  }

  function showChange(path: string, agentId: string) {
    openChange(chat.id, path, agentId);
    show("changes");
  }

  const header = (actions: ReactNode) => (
    <header>
      <h3>{chat.title}</h3>
      <Badge tone={tone}>{label}</Badge>
      {run === null && chat.workflow === null && <Badge>{PICKING}</Badge>}
      <label className="showing">
        Showing
        <select
          value={showing ?? ""}
          onChange={(event) => setShowing(event.target.value || null)}
        >
          <option value="">Everyone</option>
          {team.map((id) => (
            <option key={id} value={id}>
              {nameOf(id)}
            </option>
          ))}
        </select>
      </label>
      {actions}
    </header>
  );

  return (
    <div className="chat" data-stale={!running}>
      <div className="conversation-column">
        {!running && <p className="stale">The service is not running; this may be out of date.</p>}
        {only === undefined ? (
          header(null)
        ) : (
          <WithActions key={only.id} agent={only} state={state} header={header} />
        )}
        {run && run.steps.length > 0 && <StepStrip run={run} />}
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {record === null ? (
          error === null && <p className="placeholder">Reading the conversation…</p>
        ) : (
          <ol
            className="conversation"
            aria-label="Conversation"
            ref={log}
            onScroll={(event) => {
              const box = event.currentTarget;
              pinned.current = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
            }}
          >
            {record.more && (
              <li className="earlier">
                <Button variant="link" onClick={() => void earlier()}>
                  Show earlier
                </Button>
              </li>
            )}
            {shown.length === 0 && <li className="placeholder">Nothing yet.</li>}
            {shown.map((line) => (
              <LineItem
                key={line.key}
                line={line}
                nameOf={nameOf}
                fresh={line.key === newestEdit}
                onTeam={team.length > 1 ? () => show("team") : undefined}
                onChanges={byId.has(chat.id) ? showChange : undefined}
              />
            ))}
          </ol>
        )}
        <Announce
          label="What agents are doing"
          text={live
            .map(({ agentId, doing }) => `${nameOf(agentId)} ${doing ?? "is working"}`)
            .join(". ")}
          pause={PAUSE_MS}
        />
        <div className="live">
          {live.map(({ agentId, doing }) => (
            <span key={agentId}>
              <strong>{nameOf(agentId)}</strong> {doing ?? "is working"}
            </span>
          ))}
        </div>
        <div className="follow-up">
          {unstopped !== null && (
            <p className="error" role="alert">
              {unstopped}
            </p>
          )}
          {busy && (
            <Button onClick={() => void stop()} disabled={stopping}>
              {stopping ? "Stopping…" : "Stop"}
            </Button>
          )}
        </div>
        <Composer
          agentId={chat.id}
          agentName={leadName}
          takesFor={team}
          onSent={() => {
            pinned.current = true;
            void read();
          }}
        />
      </div>
      <Progress chat={chat} checklists={checklists} agents={byId} run={run} />
    </div>
  );
}
