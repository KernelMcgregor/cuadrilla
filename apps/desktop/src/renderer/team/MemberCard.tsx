// An agent's card. In the Team tab (docs/design/43-team-agent-detail.png): its square, name, role
// and program, how it stands, what it is for, what it is at while it works, and what it did. A click
// picks it: the right side then tells the rest (AgentDetail.tsx). The Chat tab shows them for an
// agent outside any chat, with its actions.

import { useContext, type ReactNode } from "react";

import { ShortenContext } from "../chat/paths";
import { runsOn } from "../chats/models";
import { Avatar } from "../design/Avatar";
import { Badge, Dot } from "../design/Badge";
import type { AgentView, LiveState } from "../tasks/state";
import { contextLabel } from "../tasks/tree";
import { useAgentActions } from "./AgentActions";
import { ownsLabel, purposeOf, roleWord, standing, type Member } from "./team";
import { facts, type AgentWork } from "./work";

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
  /** What it did, once read. */
  work?: AgentWork | null;
  /** How many repositories its folder holds. */
  repos?: number;
  /** Whether it is the one picked. */
  picked?: boolean;
  /** Picks it. */
  onPick?(): void;
}

/** With its actions: the Team tab has them in the picked agent's details instead. */
export function MemberCard({ member, ...rest }: CardProps) {
  // An archived agent takes no action.
  return member.agent === null || rest.onPick !== undefined ? (
    <Card member={member} {...rest} />
  ) : (
    <LiveCard member={member} agent={member.agent} {...rest} />
  );
}

function LiveCard({ agent, ...rest }: CardProps & { agent: AgentView }) {
  const { menu, below } = useAgentActions(agent, rest.state, rest.member.name);
  return <Card {...rest} menu={menu} below={below} />;
}

function Card({
  member,
  state,
  team = [member],
  look = member.depth,
  using = null,
  lines = [],
  work = null,
  repos = 0,
  picked = false,
  onPick,
  menu,
  below,
}: CardProps & { menu?: ReactNode; below?: ReactNode }) {
  const shorten = useContext(ShortenContext);
  const { name, depth, agent, checklist } = member;
  const total = checklist?.total ?? 0;
  const done = checklist?.done ?? 0;
  const now = standing(member, team, state, using);
  const working = now.tone === "working";
  const purpose = purposeOf(member, team[0].id);
  const owned = agent?.owned_paths ?? work?.owned_paths;
  const did = [
    ...(work === null ? [] : facts(work, repos)),
    // Only a limit says something: most may edit any file.
    ...(owned ? [ownsLabel(owned, false) ?? ""] : []),
  ];
  return (
    <li
      className="member"
      aria-label={name}
      data-depth={depth}
      data-picked={picked}
      style={{ marginLeft: `calc(${depth} * var(--member-step))` }}
    >
      {lines.map((line) => (
        <span
          key={line.depth}
          className="member-line"
          data-on={line.on}
          style={{ left: `calc(${line.depth - depth} * var(--member-step) - 16px)` }}
          aria-hidden
        />
      ))}
      <div className="member-top">
        <Avatar name={name} look={look} size="lg" />
        <div className="member-who">
          <div className="member-title">
            {onPick === undefined ? (
              <strong className="member-name">{name}</strong>
            ) : (
              <button
                type="button"
                className="member-name"
                title={name}
                aria-pressed={picked}
                onClick={onPick}
              >
                {name}
              </button>
            )}
            <Badge>{roleWord(member.role)}</Badge>
          </div>
          {agent !== null && (
            <span className="member-model" title={contextLabel(agent.context) ?? undefined}>
              {runsOn(state, agent)}
            </span>
          )}
        </div>
        <span className="member-status" data-tone={now.tone}>
          <Dot pulses tone={now.tone} aria-hidden />
          {now.word}
        </span>
        {menu}
      </div>
      {purpose !== null && <p className="member-purpose">{shorten(purpose)}</p>}
      {now.doing !== null && (
        <p className="member-now">
          <span>{shorten(now.doing)}</span>
          {total > 0 && (
            <span className="member-count">
              {done}/{total}
            </span>
          )}
        </p>
      )}
      {working && total > 0 && (
        <progress value={done} max={total} aria-label={`${name}: ${done} of ${total} steps done`} />
      )}
      {did.length > 0 && (
        <ul className="member-did" aria-label={`What ${name} did`}>
          {did.map((each) => (
            <li key={each}>{shorten(each)}</li>
          ))}
        </ul>
      )}
      {below}
    </li>
  );
}
