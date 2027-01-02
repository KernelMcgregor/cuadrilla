// The Chat tab (ADR 0013, ADR 0015): the conversation of the chat the agent picked in the sidebar
// is in, from the chat's record. While its agents work, the Progress panel is beside it; picking an
// agent there, in the Team tab or in the bar this opens (Showing) shows that agent's conversation
// alone. Once the chat rests, it starts with what happened (OutcomeCard) and has its team beside it;
// one that waits for you, to test it or to answer, has a bar that says so. The composer sends follow-ups to the lead. The chat's
// header is over the tabs (chats/ChatHeader.tsx); an agent outside any chat shows as its card,
// with its actions.
//
// agentd pushes the record and the checklists (`/api/live?chat=`): the latest page, then what is
// new or changed. Until the first push, and with an older agentd that has none, they are read
// with each live state. A chat on a workflow of its own shows that run over the conversation, in
// place of the panel (RunStrip), and where there is room the details of its step at work beside it.
// The workflow's steps are read with each live state and each push.

import { Fragment, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

import { ChangesContext, repoOf, totals } from "../changes/changes";
import { ChatFolderFiles } from "../changes/copy";
import { openChange } from "../changes/selection";
import { chatPath, problem as message, readChats, useChatChanges } from "../chats/api";
import { ChatHeader } from "../chats/ChatHeader";
import { HeaderActions } from "../chats/HeaderActions";
import { chipsOf } from "../chats/RepoChips";
import { teamOf, type ListedChat } from "../chats/list";
import { runsOn } from "../chats/models";
import { NoChat } from "../chats/NoChat";
import { Announce, PAUSE_MS } from "../design/Announce";
import { LEAD } from "../design/Avatar";
import { Button } from "../design/Button";
import { Icon } from "../design/Icon";
import { useNewEdits } from "../design/motion";
import { repoOfCommit } from "../graph/asked";
import { openDecisions } from "../inbox/inbox";
import { actionCard } from "./ActionCard";
import type { TabId } from "../layout/model";
import { useOpenCommit, useReveal, useTry } from "../layout/reveal";
import { opensOver, useNarrow, useOver, useRoom } from "../layout/width";
import { ReadyBar, readyOf } from "../preview/ReadyBar";
import { Composer } from "../session/Composer";
import { LeadModel } from "../session/LeadModel";
import { onSelectAgent, onWriteIn, selectAgent, selectedAgent, takeWriting } from "../session/selection";
import { childRepos, type AgentView, type LiveState } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { MemberCard } from "../team/MemberCard";
import { asWork } from "../team/work";
import { chatIdOf, chatName, jobOf, looks, members, shownName } from "../team/team";
import { asChatRun, showsRun, type RunRow, type WorkflowRun } from "../workflows/runs";
import { DetailPane, type Detail } from "./DetailPane";
import { FileChip, LineItem, LiveLine, PlanCard, type Who } from "./Lines";
import {
  AgentPanel,
  Progress,
  StepsDone,
  type Changed,
  type Worker,
} from "./Progress";
import {
  agentsOf,
  asChecklists,
  asRecord,
  chatOf,
  doingText,
  filesOf,
  lines,
  liveLines,
  mergeEntries,
  mergePage,
  prependPage,
  talksOf,
  testsPass,
  waitsFor,
  wroteFiles,
  type Checklist,
  type Line,
  type Page,
} from "./record";
import { asChecks, type Checks } from "./checks";
import { ShortenContext, useShortener } from "./paths";
import { asOutcome, useRead } from "./outcome";
import { OutcomeCard } from "./OutcomeCard";
import { RunStrip, stepAtWork } from "./RunStrip";
import { Showing } from "./Showing";
import { EnvNews, gotNone, hasNews, isPicked, PickedEnv } from "../setup/EnvBar";
import { useChatEnv } from "../setup/envFiles";
import { SetupCard } from "../setup/SetupCard";
import { asksInPlace, SetupQuestion } from "../setup/SetupQuestion";
import { useChatSetup } from "../setup/setup";
import { TeamAside } from "./TeamAside";
import { LEADS, TurnItem } from "./TurnItem";
import { turns, type Turn } from "./turns";
import { WaitsBar } from "./WaitsBar";

/** The least a conversation, its team and a pane of details take side by side. */
const PANES_PX = 1440;
/** The same beside a run, which has no team or progress there: 1140 of a window of
 *  about 1500, as the chats take the rest. */
const RUN_PANES_PX = 1140;

/** The chat of the agent picked in the sidebar, or of `agent` when one is given (a chat opened
 *  beside). */
export function ChatPanel({ agent }: { agent?: string }) {
  const { state, running, starts } = useLiveState();
  const [picked, setAgentId] = useState(selectedAgent);
  const agentId = agent ?? picked;
  const shorten = useShortener(state);
  useEffect(() => onSelectAgent(setAgentId), []);
  if (agentId === null) return <NoChat />;
  // An archived chat's agents may not be in the live state; the window has one project.
  const project =
    agentsOf(state).find((agent) => agent.id === agentId)?.project ??
    state?.projects[0]?.name ??
    null;
  if (project === null) return <p className="placeholder">Reading the chat…</p>;
  return (
    <ShortenContext value={shorten}>
      <FindChat
        key={agentId}
        agentId={agentId}
        project={project}
        state={state}
        running={running}
        starts={starts}
        beside={agent !== undefined}
      />
    </ShortenContext>
  );
}

/** The chat the agent is in, from the project's chats; also a snoozed or an archived one. */
function FindChat({
  agentId,
  project,
  state,
  running,
  starts,
  beside,
}: {
  agentId: string;
  project: string;
  state: LiveState | null;
  running: boolean;
  starts: number;
  /** Opened beside the main area, without the tabs' header over it. */
  beside: boolean;
}) {
  const [chats, setChats] = useState<ListedChat[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const agents = agentsOf(state);
  const changes = useChatChanges();
  const chat = chats === null ? null : (chatOf(agentId, agents, chats) as ListedChat | null);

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
      beside={beside}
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
  // With no chat over them to say which it is, each goes by its title or its own name.
  const team = members(chatIdOf(agentId, agents), agents, []).map((member) => ({
    ...member,
    name: member.agent ? chatName(member.agent) : member.name,
  }));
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

function Conversation({
  chat,
  project,
  showingFirst,
  agents,
  state,
  running,
  starts,
  beside,
}: {
  chat: ListedChat;
  project: string;
  showingFirst: string | null;
  agents: AgentView[];
  state: LiveState | null;
  running: boolean;
  starts: number;
  beside: boolean;
}) {
  const [record, setRecord] = useState<Page | null>(null);
  const [checklists, setChecklists] = useState<Checklist[]>([]);
  const [run, setRun] = useState<WorkflowRun | null>(null);
  const [checks, setChecks] = useState<Checks | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setShowing] = useState<string | null>(showingFirst);
  // The turns you folded or opened, by their key; any other is open while it runs.
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(new Map());
  // On a small window the team, or the progress, opens over the conversation; on a wide one, details
  // open beside it: `undefined` until you pick or close them.
  const root = useRef<HTMLDivElement>(null);
  const aside = useRef<HTMLDivElement>(null);
  const narrow = useNarrow();
  const threePanes = useRoom(root, PANES_PX);
  const twoPanes = useRoom(root, RUN_PANES_PX);
  const [asideOpen, setAsideOpen] = useState(false);
  const [detail, setDetail] = useState<Detail | null | undefined>(undefined);
  const over = narrow && !beside && asideOpen;
  // It does not open by itself when the window gets small again.
  if (asideOpen && !narrow) setAsideOpen(false);
  useOver("aside", aside, over, () => setAsideOpen(false));
  const latest = useRef(0);
  // What agentd pushes, which a read must not replace: its answer may be older.
  const pushed = useRef({ record: false, checklists: false });
  const reveal = useReveal();
  const tryIt = useTry();
  const openCommit = useOpenCommit();
  const base = chatPath(project, chat.id);

  const read = useCallback(async () => {
    // Only the last read counts: an earlier one may answer after it.
    const ticket = ++latest.current;
    try {
      const [page, lists, progress] = await Promise.all([
        pushed.current.record
          ? null
          : window.openfleet.agentd.call("GET", `${base}/record`).then(asRecord),
        pushed.current.checklists
          ? null
          : window.openfleet.agentd.call("GET", `${base}/checklists`).then(asChecklists),
        // An older agentd has no run view: the chat shows without its steps.
        window.openfleet.agentd.call("GET", `${base}/steps`).catch(() => null),
      ]);
      if (ticket !== latest.current) return;
      if (!pushed.current.record) {
        if (page === null) throw new Error("The service sent no record");
        setRecord((shown) => mergePage(shown, page));
      }
      if (!pushed.current.checklists) setChecklists(lists ?? []);
      setRun(asChatRun(progress));
      setChecks(asChecks(progress));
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
      if (page === null) throw new Error("The service sent no record");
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
  // An agent that is not among them (not read yet, or gone since) would leave an empty conversation
  // with no way out of it.
  const showing = picked !== null && team.includes(picked) ? picked : null;
  const working = team.filter((id) => byId.get(id)?.status === "running");

  const names = new Map<string, string>([["user", "you"]]);
  for (const agent of agents) names.set(agent.id, shownName(agent, chat.id));
  for (const each of checklists) names.set(each.agent_id, each.name);
  // The chat's id is its lead's.
  names.set(chat.id, LEAD);
  const workersOnly = team.filter((id) => id !== chat.id);
  const colours = looks(members(chat.id, agents, checklists), chat.id);
  const who: Who = {
    name: (id) => names.get(id) ?? id,
    look: (id) => colours.get(id) ?? 0,
    job: (id) => jobOf(byId.get(id) ?? checklists.find((each) => each.agent_id === id) ?? null),
  };

  const entries = record?.entries ?? [];
  useNewEdits(root, record?.entries ?? null, wroteFiles);
  const live = liveLines(entries, checklists, working);
  const waits = waitsFor(chat.id, live);
  // The lead that waits for its workers does nothing worth a line of its own.
  const doing = live.filter((each) => each.agentId !== chat.id || waits.length === 0);
  const seen = doing.filter((each) => showing === null || each.agentId === showing);
  const shown = lines(entries, {
    showing,
    lead: chat.id,
    open: new Set(seen.flatMap(({ entryId }) => (entryId === null ? [] : [entryId]))),
  });
  // A worker's own conversation is one agent's already.
  const grouped = showing === null || showing === chat.id;
  const rows = grouped ? turns(shown, entries, seen, record?.more) : shown;
  const groups = rows.filter((row): row is Turn => row.type === "turn");
  // The card of a quick action, an issue or a change outside the code is in the conversation, under the latest turn of who asks for it.
  const family = new Set(teamOf(chat.id, agents).map((each) => each.id));
  const waiting =
    chat.state === "waiting" && !chat.archived
      ? openDecisions(state).filter((each) => family.has(each.agent_id))
      : [];
  const actions = waiting.flatMap((decision) => {
    const card = actionCard(decision);
    return card ? [{ decision, card }] : [];
  });
  const lastTurn = new Map(groups.map((turn) => [turn.agentId, turn.key]));
  const { setups, run: setUpFor, again: readSetup } = useChatSetup(`${base}/setup`, state, starts);
  const { repos: envs, give: applyEnv } = useChatEnv(project, chat.id, chat.state, chat.state === "working");
  const notSetUp = setups?.some((each) => each.state === "failed") ?? false;
  // What the lead asks about a copy that isn't set up is in its turn, under the card.
  const aboutSetup = notSetUp
    ? waiting.find((each) => each.agent_id === chat.id && lastTurn.has(chat.id) && asksInPlace(each))
    : undefined;
  const asking = (turn: Turn) =>
    lastTurn.get(turn.agentId) === turn.key &&
    (actions.some(({ decision }) => decision.agent_id === turn.agentId) ||
      aboutSetup?.agent_id === turn.agentId);
  // The card stands over the turn that waited for it. Of one further back than what is read, only a
  // failure shows, at the end.
  const unread =
    (record?.more ?? false) && (entries.find((each) => each.run_id !== null)?.run_id ?? 0) > (setUpFor ?? Infinity);
  const afterSetup = unread
    ? undefined
    : rows.find((row) => row.type === "turn" && (row.runId ?? -1) >= (setUpFor ?? Infinity));
  // What was picked stands over the card, or else over the first turn that is read.
  const afterPick = setups === null ? rows.find((row) => row.type === "turn") : afterSetup;
  const isOpen = (turn: Turn) => folds.get(turn.key) ?? (turn.running || asking(turn));
  const inPlace = new Set(shown.flatMap((line) => (line.type === "live" ? [line.agentId] : [])));

  const lead = byId.get(chat.id);
  const workers: Worker[] = team.map((id) => {
    const agent = byId.get(id);
    const checklist = checklists.find((each) => each.agent_id === id) ?? null;
    const own = entries.filter((entry) => entry.agent_id === id);
    return {
      id,
      status: agent?.status ?? checklist?.status ?? "done",
      runsOn: agent ? runsOn(state, agent, lead) : "",
      checklist,
      doing: live.find((each) => each.agentId === id) ?? null,
      waits: id === chat.id ? waits : [],
      since: own[0]?.ts ?? null,
      last: own.at(-1)?.ts ?? null,
    };
  });
  const one = showing === null ? undefined : workers.find((each) => each.id === showing);
  const oneAgent = one && byId.get(one.id);

  // The Shell reads the open chat's changes; a chat beside may be another.
  const opened = useContext(ChangesContext);
  const total = opened?.owner && team.includes(opened.owner) ? totals(opened.changes) : null;
  const changed: Changed | null =
    total && opened?.changes
      ? { files: opened.changes.total ?? opened.changes.files.length, ...total }
      : null;
  const reviewing = chat.state === "in_review" && !chat.archived;
  const ready = chat.archived ? null : readyOf(state, chat.id);
  const asked = waiting.find(
    (each) => each !== aboutSetup && !actions.some(({ decision }) => decision === each),
  );
  const cardsOf = (these: typeof actions) => these.map(({ card }) => card);
  const loose = actions.filter(({ decision }) => !lastTurn.has(decision.agent_id));
  const inRepos = chat.repos ?? [];
  // A file may be in a repository the chat did not change when its list was read.
  const places = lead?.repos ?? inRepos;
  // What the chat changed in no repository, once it rests: yours to apply to the folder.
  const resting = (chat.state === "in_review" || chat.state === "done") && !chat.archived;
  // Read again once something of the chat changed: each read asks the Git host.
  const now = `${starts} ${chat.state} ${chat.last_activity} ${entries.at(-1)?.id} ${ready?.round} ${total?.added} ${total?.removed}`;
  const several = team.length > 1;
  const outcome = useRead(resting ? `${base}/outcome` : null, now, asOutcome);
  // While something is under way: the workflow, or an agent's steps. A chat of one agent without
  // either has nothing to follow but its conversation.
  const following =
    (chat.state === "working" || chat.state === "waiting") &&
    !chat.archived &&
    (team.length > 1 ||
      (chat.workflow === null && !chat.needs_no_workflow) ||
      run !== null ||
      checks !== null ||
      checklists.some(({ total }) => total > 0));
  // A workflow of the chat's own shows its run over the conversation, in place of the panel.
  const strip = following && showsRun(chat) && run !== null && run.steps.length > 0 ? run : null;

  const roomy = !beside && (strip === null ? threePanes : twoPanes);
  // The details are at first a worker's once the chat rests, as in the Team tab; beside a run, those
  // of the step at work, and of the next one when its turn comes.
  const first: Detail | null =
    strip !== null
      ? stepAtWork(strip, chat.id, agents, who)
      : resting && several
        ? { agent: workersOnly[0] ?? chat.id }
        : null;
  const pane = roomy && one === undefined ? (detail === undefined ? first : detail) : null;
  const paneAgent = pane !== null && "agent" in pane ? pane.agent : null;
  // What each agent did asks Git: while they work, only for the one picked, as it stands anew.
  const did = useRead(
    (several && resting) || paneAgent !== null ? `${base}/team` : null,
    resting ? now : `${paneAgent} ${byId.get(paneAgent ?? "")?.status}`,
    asWork,
  );
  const outside =
    resting && places.length > 0 && opened?.owner === chat.id
      ? (opened.changes?.files ?? [])
          .map((each) => each.path)
          .filter((path) => repoOf(path, places) === null)
      : [];
  // Asked for, and not started while others are at work.
  const queued = team.filter(
    (id) =>
      ["new", "waiting"].includes(byId.get(id)?.status ?? "") &&
      !entries.some((entry) => entry.agent_id === id),
  );
  const busy = working.filter((id) => id !== chat.id);
  const planned = approvedPlan(run);
  const replies = shown.filter(
    (line) => line.type === "reply" && line.entry.agent_id === chat.id,
  );
  // Under the reply that brought the plan; a lead that wrote none before it: under its first.
  const planAfter =
    replies.findLast(
      (line) =>
        line.type === "reply" &&
        Date.parse(line.entry.ts) <= Date.parse(planned?.ended_at ?? ""),
    ) ?? replies[0];

  // Any other file a gate shows, under the last reply before it opened.
  const handed = (run?.steps ?? []).flatMap((step) => {
    const row = run?.rows.findLast((each) => each.step === step.id && each.block === null);
    if (step.shows == null || row === undefined || row.step === planned?.step) return [];
    const under = shown.findLast(
      (line) => line.type === "reply" && Date.parse(line.entry.ts) <= Date.parse(row.started_at),
    );
    return [{ step: step.id, name: step.shows, under }];
  });

  const shorten = useContext(ShortenContext);
  const box = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);
  useEffect(() => {
    const take = () => {
      if (takeWriting(chat.id)) box.current?.focus();
    };
    take();
    return onWriteIn(take);
  }, [chat.id]);
  // A chat that rests starts with what happened; one at work, with its latest line.
  useLayoutEffect(() => {
    if (resting && log.current && pinned.current) log.current.scrollTop = 0;
    pinned.current = !resting;
  }, [resting]);
  const size = `${showing}:${shown.length}:${entries.at(-1)?.id ?? 0}`;
  useLayoutEffect(() => {
    if (log.current && pinned.current) log.current.scrollTop = log.current.scrollHeight;
  }, [size]);

  /** The tabs follow the agent picked in the sidebar, which a chat opened beside may not
   *  have. */
  function show(tab: TabId) {
    if (!team.includes(selectedAgent() ?? "")) selectAgent(chat.id);
    if (tab === "preview") tryIt();
    else reveal(tab);
  }

  function showChange(path: string, agentId: string) {
    openChange(chat.id, path, agentId);
    show("changes");
  }

  /** A file's edits beside the conversation where there is room, else its changes in their tab. */
  function showFile(path: string, agentId: string) {
    if (roomy && one === undefined) setDetail({ file: path, by: agentId });
    else showChange(path, agentId);
  }

  function pickAgent(id: string) {
    setAsideOpen(false);
    if (roomy) setDetail({ agent: id });
    else showOnly(id);
  }

  function showRepo(name: string | null) {
    const chips = chipsOf(chat, teamOf(chat.id, agents));
    if (name !== null) {
      openChange(chat.id, null, chips.find((chip) => chip.name === name)?.agent ?? chat.id, name);
    }
    show("changes");
  }

  function showCommit(hash: string, agentId: string) {
    const trees = (byId.get(agentId) ?? lead)?.repos ?? inRepos;
    const changed = trees.filter((repo) => !("changed" in repo) || repo.changed);
    const names = (changed.length > 0 ? changed : trees).map((repo) => repo.name);
    void repoOfCommit(project, hash, names).then((repo) => openCommit(hash, repo));
  }

  function showOnly(id: string | null) {
    pinned.current = !resting || id !== null;
    if (!pinned.current && log.current) log.current.scrollTop = 0;
    setShowing(id);
  }

  function foldAll(folded: boolean) {
    setFolds(new Map(groups.map(({ key }) => [key, !folded])));
  }

  function ask() {
    showOnly(null);
    box.current?.focus();
  }

  // A folder without Git has no graph, unless it holds repositories.
  const folder = state?.projects.find((each) => each.name === project);
  const hasGit = folder !== undefined && (folder.git !== false || childRepos(folder).length > 0);

  const folded = !groups.some(isOpen);

  const setupCard = setups !== null && showing === null && (!unread || notSetUp) && (
    <li key="setup" className="setup">
      <SetupCard
        key={setUpFor}
        setups={setups}
        ownEnv={new Set(envs.filter((each) => each.mode === "own" && !gotNone(each)).map((each) => each.repo))}
        path={`${base}/setup`}
        started={workersOnly.some((id) => ["running", "done"].includes(byId.get(id)?.status ?? ""))}
        onAnswer={readSetup}
      />
    </li>
  );
  const pickedEnvs =
    showing === null &&
    !chat.archived &&
    envs.filter(isPicked).map((env) => (
      <li key={`env:${env.repo}`} className="setup">
        <PickedEnv env={env} onUse={applyEnv} />
      </li>
    ));
  const lastSaid = entries.findLast((each) => each.kind === "reply" && each.agent_id === chat.id);

  /** What stands under a reply: the plan it brought, a file it handed over. */
  const under = (line: Line) => (
    <Fragment key={line.key}>
      {planned && line === planAfter && (
        <PlanCard
          steps={checklists.find((each) => each.agent_id === chat.id)?.total ?? 0}
          workers={workersOnly.length}
          approved={planned.note === null ? "approved by you" : planned.note}
          read={() => readPlan(base, planned.step)}
        />
      )}
      {handed
        .filter((file) => file.under === line)
        .map(({ step, name }) => (
          <FileChip key={step} name={name} read={() => readPlan(base, step)} />
        ))}
    </Fragment>
  );

  /** `inTurn`: in its agent's turn; `whole`: with what stands under it. */
  const draw = (line: Line, inTurn = false, whole = true) => (
    <LineItem
      key={line.key}
      line={line}
      who={who}
      live={live}
      unfolded={one !== undefined}
      inTurn={inTurn}
      repos={places}
      onTeam={several ? () => show("team") : undefined}
      onChanges={byId.has(chat.id) ? showFile : undefined}
      onCommit={hasGit ? showCommit : undefined}
    >
      {whole && under(line)}
    </LineItem>
  );

  // What is beside the conversation, and the button that opens it on a small window.
  const [side, sideTitle] = one
    ? [
        <AgentPanel
          worker={one}
          lead={chat.id}
          who={who}
          files={filesOf(entries, one.id)}
          owned={oneAgent?.owned_paths ?? null}
          talks={talksOf(entries, one.id)}
          more={record?.more ?? false}
        />,
        `About ${who.name(one.id)}`,
      ]
    : resting && several
      ? [
          <TeamAside
            workers={workers}
            lead={chat.id}
            who={who}
            team={did}
            picked={paneAgent}
            onShow={pickAgent}
          />,
          `Team ${workers.length}`,
        ]
      : following && strip === null
        ? [
            <Progress
              chat={chat}
              workers={workers}
              who={who}
              run={run}
              checks={checks}
              repos={inRepos.length}
              changed={changed}
              picked={paneAgent}
              onShow={pickAgent}
            />,
            "Progress",
          ]
        : [null, ""];

  return (
    <div
      className="chat conversation-view"
      data-stale={!running}
      data-narrow={narrow || undefined}
      ref={root}
    >
      {beside && <ChatHeader chat={chat} project={project} state={state} titled={false} />}
      {!running && <p className="stale">The service is not running; this may be out of date.</p>}
      {narrow && !beside && side !== null && (
        <HeaderActions>
          <Button {...opensOver("aside")} aria-expanded={over} onClick={() => setAsideOpen(!over)}>
            <Icon name="aside" size="sm" /> {sideTitle}
          </Button>
        </HeaderActions>
      )}
      <StepsDone checklists={checklists} who={who} />
      <Announce
        label="What agents are doing"
        text={seen.map((each) => `${who.name(each.agentId)}: ${shorten(doingText(each))}`).join(". ")}
        pause={PAUSE_MS}
      />
      {(one || (resting && several)) && (
        <Showing
          shown={one?.id ?? null}
          lead={chat.id}
          resting={resting}
          folds={groups.length > 0 ? { folded, toggle: () => foldAll(!folded) } : null}
          workers={workers}
          who={who}
          about={oneAgent ? { agent: oneAgent, runsOn: runsOn(state, oneAgent) } : null}
          onShow={showOnly}
        />
      )}
      {ready !== null && !resting && (
        <ReadyBar
          ready={ready}
          state={state}
          row={chat}
          project={project}
          inChat
          onAsk={ask}
          onShow={show}
        />
      )}
      {ready === null && asked !== undefined && <WaitsBar decision={asked} onShow={show} />}
      {strip !== null && one === undefined && (
        <RunStrip
          run={strip}
          lead={chat.id}
          workers={workers}
          agents={agents}
          who={who}
          changed={changed}
          tests={testsPass(entries)}
          checks={checks}
          state={state}
          picked={pane !== null && "agent" in pane ? pane : null}
          onShow={pickAgent}
          onStep={roomy ? setDetail : undefined}
        />
      )}
      <div
        className="columns"
        data-run={strip !== null && one === undefined}
        data-pane={pane !== null || undefined}
      >
        <div className="conversation-column">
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
              data-one={one !== undefined}
              ref={log}
              onScroll={(event) => {
                const list = event.currentTarget;
                pinned.current = list.scrollHeight - list.scrollTop - list.clientHeight < 140;
              }}
            >
              {resting && showing === null && (
                <li className="happened">
                  <OutcomeCard
                    chat={chat}
                    project={project}
                    outcome={outcome}
                    page={record}
                    agents={Math.max(team.length, chat.agents ?? 1)}
                    who={who}
                    changed={changed}
                    onShow={show}
                    onRepo={showRepo}
                    onAsk={ask}
                  />
                </li>
              )}
              {record.more && (
                <li className="earlier">
                  <Button variant="link" onClick={() => void earlier()}>
                    Show earlier
                  </Button>
                </li>
              )}
              {shown.length === 0 && seen.length === 0 && (
                <li className="placeholder">Nothing yet.</li>
              )}
              {rows.map((row) => (
                <Fragment key={row.key}>
                  {row === afterPick && pickedEnvs}
                  {row === afterSetup && setupCard}
                  {row.type === "turn" ? (
                    <TurnItem
                      key={row.key}
                      turn={row}
                      who={who}
                      job={who.job(row.agentId) ?? ((several || asking(row)) && row.agentId === chat.id ? LEADS : null)}
                      open={isOpen(row)}
                      kept={row.lines.map(under)}
                      asks={
                        asking(row) && (
                          <>
                            {cardsOf(actions.filter(({ decision }) => decision.agent_id === row.agentId))}
                            {aboutSetup?.agent_id === row.agentId && (
                              <SetupQuestion key={aboutSetup.id} decision={aboutSetup} said={lastSaid?.text ?? ""} />
                            )}
                          </>
                        )
                      }
                      onFold={(open) => setFolds((was) => new Map(was).set(row.key, open))}
                    >
                      {(line, open) => draw(line, true, open)}
                    </TurnItem>
                  ) : (
                    draw(row)
                  )}
                </Fragment>
              ))}
              {afterPick === undefined && pickedEnvs}
              {afterSetup === undefined && setupCard}
              {showing === null &&
                !chat.archived &&
                envs.filter(hasNews).map((env) => (
                  <li key={`env-news:${env.repo}`} className="setup">
                    <EnvNews env={env} onUse={applyEnv} />
                  </li>
                ))}
              {seen
                .filter(({ agentId }) => !grouped && !inPlace.has(agentId))
                .map((each) => (
                  <LiveLine key={each.agentId} doing={each} who={who} repos={places} />
                ))}
              {showing === null &&
                busy.length > 0 &&
                queued.map((id) => (
                  <li key={id} className="line quiet waits">
                    <span className="body">
                      {who.name(id)} waits for {busy.map(who.name).join(" and ")}
                    </span>
                  </li>
                ))}
              {loose.length > 0 && <li className="turn-asks">{cardsOf(loose)}</li>}
              {chat.needs_no_workflow && actions.length > 0 && showing === null && (
                <li className="no-workers">
                  No workers, no worktree: {who.name(chat.id)}{" "}
                  {actions.some(({ decision }) => decision.kind === "quick_action")
                    ? "did this on your checkouts."
                    : "does this itself."}
                </li>
              )}
              {opened !== null && outside.length > 0 && showing === null && (
                <ChatFolderFiles
                  chat={{ id: chat.id, project }}
                  paths={outside}
                  refresh={opened.refresh}
                />
              )}
            </ol>
          )}
        </div>
        {side !== null && (!narrow || over) && (
          <div className="conversation-aside" data-over={over || undefined} ref={aside}>
            {side}
          </div>
        )}
        {pane !== null && (
          <DetailPane
            detail={pane}
            who={who}
            team={did}
            steps={strip === null ? null : (checklists.find((each) => each.agent_id === paneAgent)?.steps ?? null)}
            doing={doing.find((each) => each.agentId === paneAgent) ?? null}
            entries={entries}
            repos={places}
            onChanges={byId.has(chat.id) ? showChange : undefined}
            onCommit={hasGit ? showCommit : undefined}
            onClose={() => setDetail(null)}
          />
        )}
      </div>
      {(one === undefined || one.id === chat.id) && (
        <Composer
          agentId={chat.id}
          agentName={who.name(chat.id)}
          placeholder={
            reviewing ? "Ask for a change, or say what you checked…" : "Reply to the lead…"
          }
          takesFor={team}
          box={box}
          runsOn={lead && <LeadModel agent={lead} state={state} starts={starts} />}
          onSent={() => {
            pinned.current = true;
            void read();
          }}
        />
      )}
    </div>
  );
}

/** The plan gate of the run that was passed: the first gate about a plan. */
function approvedPlan(run: WorkflowRun | null): RunRow | null {
  const gates = new Set(run?.steps.filter((step) => step.kind === "gate").map((step) => step.id));
  return (
    run?.rows.findLast(
      ({ step, outcome }) => gates.has(step) && /plan/i.test(step) && outcome === "approved",
    ) ?? null
  );
}

/** The text of the file a gate showed. */
async function readPlan(chat: string, step: string): Promise<string> {
  const path = `${chat}/steps/${encodeURIComponent(step)}/file`;
  const read = (await window.openfleet.agentd.call("GET", path)) as { text?: unknown } | null;
  if (typeof read?.text !== "string") throw new Error("The service sent no file.");
  return read.text;
}
