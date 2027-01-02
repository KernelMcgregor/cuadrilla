// The repositories of a folder that holds several (ADR 0019): their order in Source control, and the
// switcher above a chat's pull requests.

import { useRef } from "react";

import type { RepoSummary } from "../../main/repos";
import { Icon } from "../design/Icon";
import { Menu } from "../design/Menu";
import type { LiveState } from "../tasks/state";
import { usePolled } from "./polled";

export const UNREADABLE = "Git can't read it";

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
}: {
  repos: readonly Pick<RepoSummary, "name">[];
  current: string | null;
  onPick(name: string): void;
}) {
  return (
    <Menu
      label="Repository"
      text={
        <>
          <Icon name="folder" size="sm" />
          {current}
          <span className="caret" aria-hidden>
            ▾
          </span>
        </>
      }
      items={repos.map(({ name }) => [name, () => onPick(name), name === current])}
    />
  );
}
