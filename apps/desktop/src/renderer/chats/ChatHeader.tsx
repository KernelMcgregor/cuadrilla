// The open chat's header, over its tabs: its title, how it stands, its branch (in a folder of several
// repositories, a chip for each with what the chat changed there), and the workflow it runs, with the way to its editor; then Land, Stop while
// its agents work, and the menu of what you do to a chat. A chat with one agent has that agent's actions
// in it too; with more, each has them on its card in the Team tab.

import { useState } from "react";

import { agentsOf, PICKING } from "../chat/record";
import { AbortButton } from "../conflicts/AbortButton";
import { doing, useConflicts } from "../conflicts/conflicts";
import { LEAD } from "../design/Avatar";
import { Dot } from "../design/Badge";
import { Button } from "../design/Button";
import { Menu, type MenuItem } from "../design/Menu";
import { openDecisions } from "../inbox/inbox";
import { useOpenWorkflow } from "../layout/reveal";
import { useNarrow } from "../layout/width";
import { type Ask, branchItems, useTargets } from "../move/move";
import { useMove } from "../move/MoveDialog";
import { readyOf } from "../preview/ReadyBar";
import type { AgentView, LiveState } from "../tasks/state";
import { AgentMarks, useAgentActions } from "../team/AgentActions";
import { envItems, useChatEnv } from "../setup/envFiles";
import { shownName } from "../team/team";
import { workflowTitle } from "../workflows/library";
import { showsRun } from "../workflows/runs";
import { chatItems, useChatActions } from "./actions";
import { problem } from "./api";
import { stateOf, teamOf, type ListedChat } from "./list";
import { HeaderLand } from "./OpenPull";
import { RepoChips } from "./RepoChips";
import { shortBranch } from "../source/shortBranch";

export function ChatHeader({
  chat,
  project,
  state,
  titled = true,
}: {
  chat: ListedChat;
  project: string;
  state: LiveState | null;
  /** Off where the title is said already (a chat opened beside). */
  titled?: boolean;
}) {
  const team = teamOf(chat.id, agentsOf(state));
  const lead = team.find((agent) => agent.id === chat.id);
  const { act, rename, failed, dialog } = useChatActions(project);
  const move = useMove(project);
  const env = useChatEnv(project, chat.id, chat.state);
  const [envFailed, setEnvFailed] = useState<string | null>(null);
  const giveEnv = (repo: string, mode: "mine" | "own") => {
    setEnvFailed(null);
    env.give(repo, mode).catch((failure: unknown) => setEnvFailed(problem(failure)));
  };
  const items = [
    ...useChatMoves(chat, project, state, move.ask),
    ...(chat.archived ? [] : envItems(env.repos, giveEnv)),
    ...chatItems(chat, (action, body) => void act(chat, action, body), () => rename(chat)),
  ];
  const stop = useStop(chat.id, team);
  const workers = Math.max(team.length, chat.agents ?? 1) - 1;
  const alone = team.length === 1 && workers === 0 && lead !== undefined;
  const openWorkflow = useOpenWorkflow();
  const narrow = useNarrow();
  // A chat that runs a workflow of its own is about that; the others, about their lead.
  const active = chat.state === "working" || chat.state === "waiting";
  const running = showsRun(chat) && active;
  const about = [
    running && `Workflow: ${workflowTitle(chat.workflow as string)}`,
    chat.workflow === null && !chat.needs_no_workflow && PICKING,
  ].filter(Boolean);
  // In several repositories it is mostly the same in each; the chips say it where it isn't.
  // Its row has those it changed; before that, its workspace has the branch already.
  const inRepos = chat.repos?.length ? chat.repos : (lead?.repos ?? []);
  const branches = new Set(inRepos.map((repo) => repo.branch));
  const branch = chat.branch ?? (branches.size === 1 ? [...branches][0] : null);
  const { label, dot } = stateOf(chat);
  const toTest = chat.state === "waiting" && readyOf(state, chat.id) !== null;
  const family = new Set(team.map((agent) => agent.id));
  const waitsFor = (kind: string) =>
    chat.state === "waiting" &&
    openDecisions(state).some((each) => each.kind === kind && family.has(each.agent_id));
  const toConfirm = ["quick_action", "issue_action", "outside_change"].some(waitsFor);
  const toApprove = waitsFor("plan");
  // The open chat's, which a header with its title is of.
  const { unfinished } = useConflicts();
  const merging = titled && unfinished.some(({ place }) => place.chat === chat.id) ? doing(unfinished) : null;
  const [refused, setRefused] = useState<string | null>(null);
  const error = refused ?? stop.error ?? failed?.text ?? envFailed;

  return (
    <header className="chat-header" data-narrow={narrow || undefined}>
      <div className="chat-header-line">
        {titled && <h2 title={chat.title}>{chat.title}</h2>}
        <span className="chat-stands">
          <Dot pulses tone={merging === null ? dot : "waiting"} />
          {merging ??
            (toTest ? "Ready to test" : toConfirm ? "Waiting for your OK" : toApprove ? "Plan waiting for you" : label)}
        </span>
        <RepoChips chat={chat} team={team} folded={narrow} />
        {branch && <code title={branch}>{shortBranch(branch)}</code>}
        {about.length > 0 && <span className="about" title={about.join(" · ")}>{about.join(" · ")}</span>}
        <span className="chat-header-end">
          {alone && <AgentMarks agent={lead} />}
          {/* The open tab's own actions, which it draws here (the Plan tab's: #584). */}
          {titled && <div id="chat-actions" />}
          {merging !== null && (
            <AbortButton all={unfinished} project={project} disabled={stop.working} onDone={setRefused} />
          )}
          {titled && merging === null && !chat.archived && (chat.branch || (chat.repos ?? []).length > 0) && (
            <HeaderLand chat={chat} project={project} />
          )}
          {running && titled && (
            <Button onClick={() => openWorkflow(chat.workflow as string)}>Edit workflow</Button>
          )}
          {stop.working && (
            <Button onClick={() => void stop.run()} disabled={stop.stopping}>
              {stop.stopping ? "Stopping…" : "Stop"}
            </Button>
          )}
          {alone ? (
            <AloneMenu agent={lead} state={state} items={items} />
          ) : (
            // On a small window they are on its row in the list; Mark done is in What happened too.
            !narrow && <Menu label="Chat actions" items={items} />
          )}
        </span>
      </div>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {dialog}
      {move.dialog}
    </header>
  );
}

/** Merge, Rebase and Cherry-pick of the chat's branch, in each repository it changed; none while it
 *  has no branch of its own. */
function useChatMoves(
  chat: ListedChat,
  project: string,
  state: LiveState | null,
  ask: (ask: Ask) => void,
): MenuItem[] {
  const targets = useTargets(project, state);
  const repos = chat.repos ?? [];
  const branch = chat.branch ?? repos[0]?.branch;
  if (chat.archived || targets === undefined || !branch || repos.some((repo) => repo.branch !== branch)) return [];
  const names = chat.branch ? [""] : repos.map(({ name }) => name);
  const all = new Map(names.flatMap((name) => targets.get(name) ?? []).map((each) => [each.name, each]));
  // Before its first commit in a folder of several, or with an older service.
  if (!all.has(branch)) return [];
  return branchItems(branch, [...all.values()], ask, { repos: chat.branch ? undefined : names });
}

/** What its agent's menu has that the chat's own says already, or its Stop button does. */
const SAID = ["Stop", "Archive"];

/** The chat's menu with what its only agent offers, and what that opens. */
function AloneMenu({
  agent,
  state,
  items,
}: {
  agent: AgentView;
  state: LiveState | null;
  items: MenuItem[];
}) {
  const own = useAgentActions(agent, state, LEAD);
  return (
    <>
      {own.below}
      <Menu
        label="Chat actions"
        items={[...items.slice(0, -1), ...own.items.filter(([label]) => !SAID.includes(label)), ...items.slice(-1)]}
      />
    </>
  );
}

/** Stops every agent of the chat that works. */
function useStop(chatId: string, team: readonly AgentView[]) {
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const working = team.filter((agent) => agent.status === "running");

  async function run() {
    setStopping(true);
    setError(null);
    // The workers first: a stopped worker could wake its lead. One that won't stop doesn't keep
    // the others going.
    const lead = working.filter((agent) => agent.id === chatId);
    const failures: string[] = [];
    for (const agent of working.filter((agent) => agent.id !== chatId).concat(lead)) {
      try {
        await window.openfleet.agentd.call("POST", `/api/agents/${encodeURIComponent(agent.id)}/stop`, {});
      } catch (failure) {
        failures.push(`${shownName(agent, chatId)}: ${problem(failure)}`);
      }
    }
    setError(failures.length > 0 ? failures.join("; ") : null);
    setStopping(false);
  }

  return { working: working.length > 0, stopping, error, run };
}
