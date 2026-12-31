// What of the history shows, and the branches there are (docs/design/54-move-work.png): in Source
// control's sidebar each branch, which a click shows alone, whose menu moves its work to another one,
// and which takes a commit dragged onto it; then what one agent made. In the bar over the commits, a
// menu with every branch, one chat's, or the base alone.

import { type ReactNode, useState } from "react";

import { Avatar } from "../design/Avatar";
import { Icon } from "../design/Icon";
import { Menu, type MenuItem } from "../design/Menu";
import { shortBranch } from "../source/shortBranch";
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

export interface ShownBranch {
  name: string;
  colour: number;
  /** The title of the chat it is of. */
  chat: string | null;
  items: MenuItem[];
}

export function Filters({
  branches,
  agents,
  filter,
  shown,
  onFilter,
}: {
  branches: readonly ShownBranch[];
  agents: readonly Maker[];
  filter: Filter;
  /** The branches picked, by name or with their chat. */
  shown: readonly string[];
  onFilter(filter: Filter): void;
}) {
  return (
    <>
      <section className="history-filter" aria-label="Branches">
        <h3>Branches</h3>
        <ul>
          {branches.map((branch) => (
            <Branch
              key={branch.name}
              branch={branch}
              current={shown.includes(branch.name)}
              // The one picked again shows them all.
              onPick={() =>
                onFilter(shown.includes(branch.name) ? ALL : { kind: "branch", name: branch.name })
              }
            />
          ))}
        </ul>
        <p className="history-drag">Drag a commit onto a branch to cherry-pick it there.</p>
      </section>
      {agents.length > 0 && (
        <section className="history-filter" aria-label="By agent">
          <h3>By agent</h3>
          <ul>
            {agents.map(({ name, look }) => {
              const picked = filter.kind === "agent" && filter.name === name;
              return (
                <li key={name}>
                  <button
                    type="button"
                    title={name}
                    aria-current={picked || undefined}
                    onClick={() => onFilter(picked ? ALL : { kind: "agent", name })}
                  >
                    <Avatar name={name} look={look} size="line" />
                    <span className="name">{name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}

function Branch({
  branch: { name, colour, chat, items },
  current,
  onPick,
}: {
  branch: ShownBranch;
  current: boolean;
  onPick(): void;
}) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  return (
    <li
      className="history-branch"
      data-branch={name}
      onContextMenu={(event) => {
        event.preventDefault();
        setAt({ x: event.clientX, y: event.clientY });
      }}
    >
      <button
        type="button"
        title={chat === null ? name : `${name}: ${chat}`}
        aria-current={current || undefined}
        onClick={onPick}
      >
        <span className="branch-mark" data-lane={colour}>
          <Icon name="source" size="sm" />
        </span>
        <code className="name">{name}</code>
      </button>
      <Menu
        label={`Actions for ${name}`}
        items={items}
        at={at}
        head={<BranchHead name={name} chat={chat} />}
        footer={<p>{MOVES}</p>}
        over
      />
    </li>
  );
}

const MOVES = "Any branch or another chat’s worktree. Conflicts open the Conflicts view.";

export function BranchHead({ name, chat }: { name: string; chat: string | null }): ReactNode {
  return (
    <>
      {chat === null ? "Branch" : `The branch of ${chat}`}
      <code>{name}</code>
    </>
  );
}

/** What shows, in the bar: every branch, a chat's, or the base alone. */
export function Shown({
  chats,
  base,
  filter,
  onFilter,
}: {
  chats: readonly ShownChat[];
  base: string;
  filter: Filter;
  onFilter(filter: Filter): void;
}) {
  const named: [filter: Filter, name: string][] = [
    [ALL, "All branches"],
    ...chats.map(({ id, title }): [Filter, string] => [{ kind: "chat", id }, title]),
    [{ kind: "branch", name: base }, `${base} only`],
  ];
  const picked = named.find(([each]) => keyOf(each) === keyOf(filter))?.[1];
  const other = "name" in filter ? (filter.kind === "branch" ? shortBranch(filter.name) : filter.name) : "";
  return (
    <Menu
      label="Show"
      name={`Show: ${picked ?? other}`}
      text={
        <>
          <span className="shown">{picked ?? other}</span>
          <span className="caret" aria-hidden>
            ▾
          </span>
        </>
      }
      items={named.map(([each, name]): MenuItem => [name, () => onFilter(each), keyOf(each) === keyOf(filter)])}
    />
  );
}
