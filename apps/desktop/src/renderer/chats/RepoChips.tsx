// In a folder of several repositories, the chat header's chips: each repository the chat can change,
// with the lines it changed there, "planned" while a plan that changes it waits for you, or "no
// changes". A click shows its files alone in the Changes tab.

import { openChange } from "../changes/selection";
import { Counts } from "../design/Counts";
import { Icon } from "../design/Icon";
import { Menu } from "../design/Menu";
import { useReveal } from "../layout/reveal";
import { selectAgent, selectedAgent } from "../session/selection";
import type { AgentView } from "../tasks/state";
import type { ListedChat } from "./list";

/** The most repositories with a chip each; the others are in a menu. */
const CHIPS = 3;

export interface RepoChip {
  name: string;
  branch: string;
  changed: boolean;
  /** The plan that waits for you changes it. */
  planned: boolean;
  added: number;
  removed: number;
  /** Whose worktree the changes are in. */
  agent: string;
}

/** The repositories of the chat's workspace, those it changed first. One that only workers with a
 *  workspace of their own changed has their lines. */
export function chipsOf(chat: ListedChat, team: readonly AgentView[]): RepoChip[] {
  const lead = team.find((each) => each.id === chat.id);
  // An archived chat has left the live state: its row knows what it changed.
  const own = lead?.repos ?? (chat.repos ?? []).map((repo) => ({ ...repo, changed: true }));
  const chips = own.map(({ name, branch, changed, added, removed }): RepoChip => {
    const planned = chat.planned?.includes(name) === true;
    const chip = { name, branch, changed, planned, added, removed, agent: chat.id };
    if (changed) return chip;
    const theirs = team.flatMap((each) =>
      (each.repos ?? [])
        .filter((repo) => repo.name === name && repo.changed)
        .map((repo) => ({ ...repo, agent: each.id })),
    );
    if (theirs.length === 0) return chip;
    return {
      ...theirs[0],
      planned,
      added: theirs.reduce((sum, each) => sum + each.added, 0),
      removed: theirs.reduce((sum, each) => sum + each.removed, 0),
    };
  });
  return [...chips.filter((chip) => chip.changed), ...chips.filter((chip) => !chip.changed)];
}

/** "+120 −6"; "changed" before its lines are counted, or for a binary file. */
const said = ({ changed, planned, added, removed }: RepoChip) =>
  !changed ? (planned ? "planned" : "no changes") : added + removed === 0 ? "changed" : `+${added} −${removed}`;

export function RepoChips({
  chat,
  team,
  folded = false,
}: {
  chat: ListedChat;
  team: readonly AgentView[];
  /** On a small window: several are one menu. */
  folded?: boolean;
}) {
  const reveal = useReveal();
  const chips = chipsOf(chat, team);
  const shown = folded && chips.length > 1 ? 0 : CHIPS;
  const rest = chips.slice(shown);

  function show({ name, agent }: RepoChip) {
    // The tabs follow the agent picked in the sidebar, which a chat opened beside may not have.
    if (!team.some((each) => each.id === selectedAgent())) selectAgent(chat.id);
    openChange(chat.id, null, agent, name);
    reveal("changes");
  }

  return (
    <>
      {chips.slice(0, shown).map((chip) => (
        <button
          key={chip.name}
          type="button"
          className="chat-repo"
          title={`${chip.name} · ${chip.branch}`}
          disabled={team.length === 0}
          onClick={() => show(chip)}
        >
          <Icon name="folder" size="sm" />
          <span className="chat-repo-name">{chip.name}</span>{" "}
          {chip.changed && chip.added + chip.removed > 0 ? (
            <Counts added={chip.added} removed={chip.removed} />
          ) : (
            said(chip)
          )}
        </button>
      ))}
      {rest.length > 0 && (
        <Menu
          label={shown === 0 ? "Repositories" : "More repositories"}
          text={
            shown === 0 ? (
              <>
                {rest.length} repos <span aria-hidden>▾</span>
              </>
            ) : (
              `${rest.length} more`
            )
          }
          disabled={team.length === 0}
          items={rest.map((chip) => [
            chip.name,
            () => show(chip),
            undefined,
            { note: said(chip) },
          ])}
        />
      )}
    </>
  );
}
