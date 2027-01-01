// Whose each commit of the graph is, and which chat each branch is of. The agents of a chat mostly
// share a worktree and commit as you, so Git can't tell them apart: the service can, from the
// chat's record (`GET /api/projects/<name>/chats/<id>/team`, core/team_view.py in agentd). What it
// can't settle is not guessed.

import { useEffect, useRef, useState } from "react";

import type { GitGraph, GraphBranch, GraphCommit } from "../../main/git";
import { agentsOf } from "../chat/record";
import { chatPath } from "../chats/api";
import type { AgentView, LiveState } from "../tasks/state";
import { chatIdOf, looks, members, shownName } from "../team/team";

/** How many chats are asked for at once: the service runs git for each. */
const AT_ONCE = 3;

/** Who made a commit, as its row says it. */
export interface Maker {
  name: string;
  /** Its square's colour (design/Avatar.tsx). */
  look: number | "person";
  /** The agent and its chat; missing for a person. */
  agent?: { id: string; chatId: string };
}

/** Whose a commit is, when no maker can be named: the chat's record doesn't settle it, or the
 *  record couldn't be read. */
export type Unsettled = "unknown" | "unread";

type Named = Pick<AgentView, "id" | "name" | "role">;

/** What a chat's agents made: each commit's agent by its hash, and the agents. */
interface Made {
  agents: Named[];
  by: Map<string, string>;
}

/** The agents of a chat as its squares have them, by id: a name and a colour, the same wherever the
 *  agent shows. Those of its record (`recorded`) archived since come last, as in the Team tab. */
export function squaresOf(
  chatId: string,
  agents: readonly AgentView[],
  recorded: readonly Named[],
): Map<string, { name: string; look: number }> {
  const live = members(chatId, agents, []);
  const all: Named[] = [
    ...live.flatMap(({ agent }) => agent ?? []),
    ...recorded.filter(({ id }) => live.every((each) => each.id !== id)),
  ];
  const team = all.map((each) => ({ id: each.id, name: shownName(each, chatId) }));
  const colours = looks(team, chatId);
  return new Map(team.map(({ id, name }) => [id, { name, look: colours.get(id) ?? 0 }]));
}

/** The agent of each branch: the chat's lead before the others that work on it. */
export function agentsByBranch(
  state: LiveState,
  repo: string | undefined,
  branches: readonly GraphBranch[],
): Map<string, AgentView> {
  const agents = new Map<string, AgentView>();
  const live = state.projects[0].agents.filter(({ id }) => !state.archived?.includes(id));
  const leadsFirst = live.toSorted(
    (a, b) => Number(a.parent_id !== null) - Number(b.parent_id !== null),
  );
  for (const agent of leadsFirst) {
    const branch =
      agent.branch || agent.repos?.find((each) => each.name === repo && each.changed)?.branch;
    if (branch && !agents.has(branch)) agents.set(branch, agent);
  }
  // What only the branch's remote has yet is the chat's too.
  for (const { name, upstream } of branches) {
    const agent = agents.get(name);
    if (agent !== undefined && upstream !== null) agents.set(upstream, agent);
  }
  return agents;
}

/** The commits of `repo` (undefined: the folder's own) in the route's body; null for anything else. */
function asMade(raw: unknown, repo: string | undefined): Made | null {
  const listed = (raw as { agents?: unknown } | null)?.agents;
  if (!Array.isArray(listed)) return null;
  const made: Made = { agents: [], by: new Map() };
  for (const { agent_id: id, name, role, commits } of listed) {
    made.agents.push({ id, name, role });
    for (const commit of commits ?? [])
      if ((commit.repo ?? undefined) === repo) made.by.set(commit.sha, id);
  }
  return made;
}

/** The chats that work on a branch of this repository, each with what a change of asks for it again:
 *  where its branches are and how its agents stand. Those whose branch is gone come last: their
 *  commits may have landed. */
function chatsIn(
  state: LiveState,
  graph: GitGraph,
  byBranch: ReadonlyMap<string, AgentView>,
): Map<string, string> {
  const agents = agentsOf(state);
  const chats = new Map<string, string[]>();
  const heads = new Map(graph.branches.map(({ name, head }) => [name, head]));
  const here = [...byBranch].toSorted(([a], [b]) => Number(heads.has(b)) - Number(heads.has(a)));
  for (const [name, agent] of here) {
    const id = chatIdOf(agent.id, agents);
    chats.set(id, [...(chats.get(id) ?? []), `${name}:${heads.get(name)}`]);
  }
  for (const { id, status } of agents) chats.get(chatIdOf(id, agents))?.push(`${id}:${status}`);
  return new Map([...chats].map(([id, parts]) => [id, parts.join("\n")]));
}

/** Who made each commit (undefined: not read yet), and the agents that made some, chat by chat.
 *  The hook's user must be keyed by the project and the repository. */
export function useWhose(
  state: LiveState,
  project: string,
  repo: string | undefined,
  /** What the last read of the graph gave, new with each: a chat that couldn't be read is asked
   *  again then. */
  latest: { graph: GitGraph | null } | undefined,
  byBranch: ReadonlyMap<string, AgentView>,
): { of(commit: GraphCommit): Maker | Unsettled | undefined; agents: Maker[] } {
  const graph = latest?.graph ?? null;
  // By chat: what was read last, and for which key; a null key is asked for again.
  const read = useRef(new Map<string, { key: string | null; made: Made | null }>());
  const [, setReads] = useState(0);
  const chats = graph === null ? new Map<string, string>() : chatsIn(state, graph, byBranch);
  const wanted = useRef(chats);
  wanted.current = chats;

  // With each read of the graph: there is one when a branch or an agent's status changes.
  useEffect(() => {
    let gone = false;
    const queue = [...wanted.current].filter(([id, key]) => read.current.get(id)?.key !== key);
    const next = async (): Promise<void> => {
      const chat = gone ? undefined : queue.shift();
      if (chat === undefined) return;
      const [id, key] = chat;
      const made = await window.openfleet.agentd
        .call("GET", `${chatPath(project, id)}/team`)
        .then((raw) => asMade(raw, repo), () => null);
      // One that came late counts too, unless the chat has moved on.
      if (gone && wanted.current.get(id) !== key) return;
      const before = read.current.get(id)?.made ?? null;
      read.current.set(id, made === null ? { key: null, made: before } : { key, made });
      setReads((count) => count + 1);
      return next();
    };
    for (let n = 0; n < AT_ONCE; n++) void next();
    return () => {
      gone = true;
    };
  }, [latest, project, repo]);

  const agents = agentsOf(state);
  const makers = new Map<string, Maker>();
  const those: Maker[] = [];
  for (const chatId of chats.keys()) {
    const made = read.current.get(chatId)?.made;
    if (!made) continue;
    const byId = new Map(
      [...squaresOf(chatId, agents, made.agents)].map(([id, square]) => [
        id,
        { ...square, agent: { id, chatId } },
      ]),
    );
    for (const [sha, id] of made.by) {
      const maker = byId.get(id);
      if (maker !== undefined) makers.set(sha, maker);
    }
    const busy = new Set(made.by.values());
    for (const [id, maker] of byId) if (busy.has(id)) those.push(maker);
  }

  const of = ({ hash, branch, author, yours }: GraphCommit) => {
    const maker = makers.get(hash);
    if (maker !== undefined) return maker;
    if (!yours) return { name: author, look: "person" } as const;
    const agent = byBranch.get(branch);
    if (agent === undefined) return { name: "You", look: "person" } as const;
    const chat = read.current.get(chatIdOf(agent.id, agents));
    return chat && (chat.made === null ? "unread" : "unknown");
  };
  const drawn = new Set(graph?.commits.flatMap(({ hash }) => makers.get(hash) ?? []));
  return { of, agents: those.filter((each) => drawn.has(each)) };
}
