// The open chat's header, over its tabs: its title, its branch (in a folder of several repositories,
// the one in each it changed), what its lead runs on, how many workers it has and how it stands, or
// the workflow it runs, with the way to its editor; then Open PR, Stop while its agents work, or Mark done once it is in review. A chat with
// one agent has that agent's actions here; with more, each has them on its card in the Team tab.

import { useState } from "react";

import { agentsOf, PICKING } from "../chat/record";
import { LEAD } from "../design/Avatar";
import { Button } from "../design/Button";
import { useOpenWorkflow } from "../layout/reveal";
import { readyOf } from "../preview/ReadyBar";
import type { AgentView, LiveState } from "../tasks/state";
import { AgentMarks, useAgentActions } from "../team/AgentActions";
import { shownName } from "../team/team";
import { workflowTitle } from "../workflows/library";
import { showsRun } from "../workflows/runs";
import { useChatActions } from "./actions";
import { problem } from "./api";
import { teamOf, type ListedChat } from "./list";
import { runsOn } from "./models";
import { OpenPull } from "./OpenPull";
import { shortBranch } from "../source/shortBranch";

/** The most repositories the header has a chip each for. */
const CHIPS = 3;

/** How the chat stands, in words. */
const STATES: Record<string, string> = {
  working: "working",
  waiting: "waiting on you",
  in_review: "finished",
  done: "finished",
};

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
  const { act, failed, dialog } = useChatActions(project);
  const stop = useStop(chat.id, team);
  const workers = Math.max(team.length, chat.agents ?? 1) - 1;
  const openWorkflow = useOpenWorkflow();
  // A chat that runs a workflow of its own is about that; the others, about their lead.
  const active = chat.state === "working" || chat.state === "waiting";
  const running = showsRun(chat) && active;
  const about = [
    running && `Workflow: ${workflowTitle(chat.workflow as string)}`,
    !running && lead && LEAD,
    !running && lead && runsOn(state, lead),
    chat.workflow === null && PICKING,
    active && !running && workers > 0 && `${workers} ${workers === 1 ? "worker" : "workers"}`,
    readyOf(state, chat.id) !== null && chat.state === "waiting" ? "ready to test" : STATES[chat.state],
  ].filter(Boolean);
  const inRepos = chat.repos ?? [];
  const repos = inRepos.map(({ name, branch }) => `${name} · ${branch}`);
  const error = stop.error ?? failed?.text ?? null;

  return (
    <header className="chat-header">
      <div className="chat-header-line">
        {titled && <h2 title={chat.title}>{chat.title}</h2>}
        {chat.branch && <code title={chat.branch}>{shortBranch(chat.branch)}</code>}
        {repos.length > CHIPS ? (
          <code title={repos.join("\n")}>{repos.length} repos</code>
        ) : (
          inRepos.map(({ name, branch }, n) => (
            <code key={name} title={repos[n]}>
              {name} · {shortBranch(branch)}
            </code>
          ))
        )}
        <span className="about">{about.join(" · ")}</span>
        <span className="chat-header-end">
          {team.length === 1 && workers === 0 && lead && <Alone agent={lead} state={state} />}
          {/* The open tab's own actions, which it draws here (the Plan tab's: #584). */}
          {titled && <div id="chat-actions" />}
          {titled && !chat.archived && (chat.branch || repos.length > 0) && (
            <OpenPull chat={chat} project={project} />
          )}
          {running && titled && (
            <Button onClick={() => openWorkflow(chat.workflow as string)}>Edit workflow</Button>
          )}
          {stop.working ? (
            <Button onClick={() => void stop.run()} disabled={stop.stopping}>
              {stop.stopping ? "Stopping…" : "Stop"}
            </Button>
          ) : (
            chat.state === "in_review" &&
            !chat.archived && <Button onClick={() => void act(chat, "done")}>Mark done</Button>
          )}
        </span>
      </div>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {dialog}
    </header>
  );
}

/** The chat's only agent: its marks, its menu, and what the menu opens. */
function Alone({ agent, state }: { agent: AgentView; state: LiveState | null }) {
  const { menu, below } = useAgentActions(agent, state, LEAD);
  return (
    <>
      {below}
      <AgentMarks agent={agent} />
      {menu}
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
