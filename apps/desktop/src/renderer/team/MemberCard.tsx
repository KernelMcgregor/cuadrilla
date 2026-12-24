// An agent's card: its model, status, context, owned files and checklist, whether it waits on
// you, and its actions. The Team tab has one per agent of the chat; the Chat tab shows them for
// an agent outside any chat.

import type { ReactNode } from "react";

import { useFold } from "../chat/Lines";
import { Steps, TONES } from "../chat/Progress";
import { FINISHED } from "../chat/record";
import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import type { AgentView, LiveState } from "../tasks/state";
import { statusOf, waitingOnYou } from "../tasks/tree";
import { AgentMarks, useAgentActions } from "./AgentActions";
import type { Member } from "./team";

interface CardProps {
  member: Member;
  state: LiveState | null;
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
  onOpen,
  menu,
  below,
}: CardProps & { menu?: ReactNode; below?: ReactNode }) {
  const { name, depth, agent, checklist } = member;
  const [open, setOpen] = useFold(!FINISHED.has(member.status));
  const status = agent === null ? member.status : statusOf(agent);
  const waiting = agent !== null && state !== null && waitingOnYou(state).has(agent.id);
  const total = checklist?.total ?? 0;
  const done = checklist?.done ?? 0;
  return (
    <li
      className="member"
      aria-label={name}
      data-depth={depth}
      style={{ marginLeft: `calc(${depth} * var(--space-6))` }}
    >
      <div className="top">
        <span className="avatar" aria-hidden="true">
          {name.slice(0, 1).toUpperCase()}
        </span>
        {onOpen === undefined ? (
          <strong>{name}</strong>
        ) : (
          <Button variant="link" title={`Open ${name}'s conversation`} onClick={onOpen}>
            {name}
          </Button>
        )}
        {agent?.model && <span className="note">{agent.model}</span>}
        <Badge tone={TONES[status]}>{status}</Badge>
        {waiting && <Badge tone="waiting">Waiting on you</Badge>}
        {agent === null ? <Badge>archived</Badge> : <AgentMarks agent={agent} />}
        {menu}
      </div>
      {below}
      {agent !== null && <Owned paths={agent.owned_paths} />}
      {total > 0 && (
        <>
          <progress value={done} max={total} aria-label={`${name}: ${done} of ${total} steps done`} />
          <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
            <summary className="note">
              {done} of {total} steps
            </summary>
            <Steps steps={checklist?.steps ?? []} />
          </details>
        </>
      )}
    </li>
  );
}

/** The files the agent may edit; nothing for a service that does not say. */
function Owned({ paths }: { paths: string[] | null | undefined }) {
  if (paths === undefined) return null;
  if (paths === null) return <p className="note">May edit any file</p>;
  if (paths.length === 0) return <p className="note">Owns no files</p>;
  return (
    <p className="note">
      Owns{" "}
      {paths.map((path, n) => (
        <span key={path}>
          {n > 0 && ", "}
          <code>{path}</code>
        </span>
      ))}
    </p>
  );
}
