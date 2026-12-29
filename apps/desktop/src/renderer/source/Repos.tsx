// The repositories of a folder that holds several (ADR 0019): their order in Source control, and the
// switcher above the commit graph and a chat's pull requests, which can also offer all of them.

import { useRef } from "react";

import type { RepoSummary } from "../../main/repos";
import { Icon } from "../design/Icon";
import { Menu } from "../design/Menu";
import type { LiveState } from "../tasks/state";
import { usePolled } from "./polled";

export const UNREADABLE = "Git can't read it";

const changesOf = (count: number) => (count === 1 ? "1 change" : `${count} changes`);

const hasWork = ({ ahead, behind, changes }: RepoSummary) =>
  Boolean(ahead) || Boolean(behind) || changes > 0;

/** The folder's repositories; undefined until they are read. Those with something to do come
 *  first, then by name, as they were when the view opened: none moves while you work. */
export function useRepos(state: LiveState | null): RepoSummary[] | undefined {
  const repos = usePolled(state, () => window.openfleet.git.repos());
  const order = useRef<string[]>([]);
  if (repos === undefined) return undefined;
  const added = repos.filter((repo) => !order.current.includes(repo.name));
  if (added.length > 0) {
    const sorted = added.toSorted((a, b) => Number(hasWork(b)) - Number(hasWork(a)));
    order.current = [...order.current, ...sorted.map((repo) => repo.name)];
  }
  return repos.toSorted((a, b) => order.current.indexOf(a.name) - order.current.indexOf(b.name));
}

export function RepoSwitcher({
  repos,
  current,
  onPick,
  all = true,
}: {
  repos: readonly (Pick<RepoSummary, "name"> & { changes?: number })[];
  current: string | null;
  /** Null: all of them. */
  onPick(name: string | null): void;
  /** Whether all of them can be picked at once. */
  all?: boolean;
}) {
  return (
    <Menu
      label="Repository"
      text={
        <>
          <Icon name="folder" size="sm" />
          {current ?? "All repositories"}
          <span className="caret" aria-hidden>
            ▾
          </span>
        </>
      }
      items={[
        ...repos.map(({ name, changes = 0 }): Parameters<typeof Menu>[0]["items"][number] => [
          name,
          () => onPick(name),
          name === current,
          { note: changes > 0 ? changesOf(changes) : undefined },
        ]),
        ...(all
          ? [
              [
                "All repositories",
                () => onPick(null),
                current === null,
              ] satisfies Parameters<typeof Menu>[0]["items"][number],
            ]
          : []),
      ]}
    />
  );
}
