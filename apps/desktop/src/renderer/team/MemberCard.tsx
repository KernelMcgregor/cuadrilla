// An agent's card: its square, name and model, how many of its steps are done, and one line with
// what it is at and the files it owns. Its actions show with the pointer or the focus. The Team
// tab has one per agent of the chat; the Chat tab shows them for an agent outside any chat.

import { useContext, type ReactNode } from "react";

import { ShortenContext } from "../chat/paths";
import { modelName, programLabel } from "../chats/models";
import { Avatar } from "../design/Avatar";
import { Badge } from "../design/Badge";
import type { AgentView, LiveState } from "../tasks/state";
import { contextLabel } from "../tasks/tree";
import { useAgentActions } from "./AgentActions";
import { activity, ownsLabel, shownName, type Member } from "./team";

interface CardProps {
  member: Member;
  state: LiveState | null;
  /** The chat's agents, for whom it waits on. */
  team?: readonly Member[];
  /** Its square's colour (team.ts, `looks`). */
  look?: number;
  /** Its open tool use, when known. */
  using?: string | null;
  /** The lines that join it to the agents above (team.ts, `treeLines`). */
  lines?: { depth: number; on: boolean }[];
  /** Opens the agent's conversation; none for an agent that has none to show. */
  onOpen?(): void;
}

export function MemberCard({ member, ...rest }: CardProps) {
  // An archived agent takes no action.
  return member.agent === null ? (
    <Card member={member} {...rest} />
  ) : (
    <LiveCard member={member} agent={member.agent} {...rest} />
  );
}

function LiveCard({ agent, ...rest }: CardProps & { agent: AgentView }) {
  const { menu, below } = useAgentActions(agent, rest.state);
  return <Card {...rest} menu={menu} below={below} />;
}

function Card({
  member,
  state,
  team = [member],
  look = member.depth,
  using = null,
  lines = [],
  onOpen,
  menu,
  below,
}: CardProps & { menu?: ReactNode; below?: ReactNode }) {
  const shorten = useContext(ShortenContext);
  const { depth, agent, checklist, job } = member;
  const name = shownName(member.name);
  const total = checklist?.total ?? 0;
  const done = checklist?.done ?? 0;
  const now = activity(member, team, state, using);
  const owns = agent === null ? null : ownsLabel(agent.owned_paths, agent.role === "lead");
  return (
    <li
      className="member"
      aria-label={member.name}
      data-depth={depth}
      style={{ marginLeft: `calc(${depth} * var(--member-step))` }}
    >
      {lines.map((line) => (
        <span
          key={line.depth}
          className="member-line"
          data-on={line.on}
          style={{ left: `calc(${line.depth - depth} * var(--member-step) - 14px)` }}
          aria-hidden
        />
      ))}
      <div className="member-top">
        <Avatar name={name} look={look} />
        {onOpen === undefined ? (
          <strong className="member-name">{name}</strong>
        ) : (
          <button
            type="button"
            className="member-name"
            title={`Open ${member.name}'s conversation`}
            onClick={onOpen}
          >
            {name}
          </button>
        )}
        {job !== null && <Badge>{job.role}</Badge>}
        {agent?.model && (
          <span className="member-model" title={contextLabel(agent.context) ?? undefined}>
            {modelOf(agent, state, team)}
          </span>
        )}
        <span className="member-end">
          {total > 0 && (
            <span className="member-count">
              {done}/{total}
            </span>
          )}
          {menu}
        </span>
      </div>
      {job !== null && <p className="member-purpose">{shorten(job.purpose)}</p>}
      {total > 0 && (
        <progress value={done} max={total} aria-label={`${name}: ${done} of ${total} steps done`} />
      )}
      <p className="member-now">
        <span data-tone={now.tone}>{shorten(now.text)}</span>
        {owns !== null && ` · ${owns}`}
      </p>
      {below}
    </li>
  );
}

/** Its model, after its program when that is not the lead's: "Codex · GPT-5.2". */
function modelOf(agent: AgentView, state: LiveState | null, team: readonly Member[]): string {
  const provider = state?.providers.find((each) => each.name === agent.provider);
  const model = modelName(provider, agent.model ?? "");
  const lead = team[0]?.agent?.provider ?? agent.provider;
  return agent.provider === lead ? model : `${programLabel(provider, agent.provider)} · ${model}`;
}
