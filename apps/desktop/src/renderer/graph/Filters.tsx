// What of the history shows (docs/design/45-history-commit-detail.png), in Source control's
// sidebar: every branch, one chat's, a branch that is no chat's, the base alone, or what one agent
// made.

import type { ReactNode } from "react";

import { Avatar } from "../design/Avatar";
import type { Maker } from "./whose";

/** An agent is picked by its name: a name is one line, whichever chats it is in. */
export type Filter =
  | { kind: "all" }
  | { kind: "chat"; id: string }
  | { kind: "branch"; name: string }
  | { kind: "agent"; name: string };

export const ALL: Filter = { kind: "all" };

const keyOf = (filter: Filter) =>
  `${filter.kind}:${"id" in filter ? filter.id : "name" in filter ? filter.name : ""}`;

export interface ShownChat {
  id: string;
  title: string;
  /** Its branches here. */
  branches: string[];
  colour: number;
}

export function Filters({
  chats,
  others,
  base,
  agents,
  filter,
  onFilter,
}: {
  chats: readonly ShownChat[];
  /** The branches that are no chat's, without the base. */
  others: readonly { name: string; colour: number }[];
  base: string;
  agents: readonly Maker[];
  filter: Filter;
  onFilter(filter: Filter): void;
}) {
  const row = (to: Filter, name: string, mark?: ReactNode) => (
    <li key={keyOf(to)}>
      <button
        type="button"
        title={name}
        aria-current={keyOf(to) === keyOf(filter) || undefined}
        onClick={() => onFilter(to)}
      >
        {mark}
        <span className="name">{name}</span>
      </button>
    </li>
  );
  const dot = (colour: number) => <span className="lane-dot" data-lane={colour} />;
  return (
    <>
      <section className="history-filter" aria-label="Show">
        <h3>Show</h3>
        <ul>
          {row(ALL, "All branches")}
          {chats.map(({ id, title, colour }) => row({ kind: "chat", id }, title, dot(colour)))}
          {others.map(({ name, colour }) => row({ kind: "branch", name }, name, dot(colour)))}
          {row({ kind: "branch", name: base }, `${base} only`, dot(0))}
        </ul>
      </section>
      {agents.length > 0 && (
        <section className="history-filter" aria-label="By agent">
          <h3>By agent</h3>
          <ul>
            {agents.map(({ name, look }) =>
              row({ kind: "agent", name }, name, <Avatar name={name} look={look} size="line" />),
            )}
          </ul>
        </section>
      )}
    </>
  );
}
