// The bar along the top: the window's folder, its branch with the commits to push, the field that
// opens the command palette, overnight mode's switch, and the Inbox.

import { useEffect, useState } from "react";

import type { Folder } from "../../main/folders";
import type { GitHead } from "../../main/git";
import { Icon } from "../design/Icon";
import { shortcut } from "../palette/keys";
import type { LiveState } from "../tasks/state";
import { InboxButton } from "../inbox/InboxButton";
import { OvernightButton } from "../overnight/OvernightButton";
import { useGitChanges } from "../source/changed";

/** You commit and push outside the app too, so the branch is also read on a timer. */
export const HEAD_MS = 30_000;

export function TopBar({
  folder,
  state,
  onSearch,
}: {
  folder: Folder;
  state: LiveState | null;
  onSearch(): void;
}) {
  const head = useHead(state);
  return (
    <header className="topbar">
      <div className="topbar-folder">
        <h1 title={folder.path}>{folder.name}</h1>
        {head !== null && (
          <span className="branch" data-testid="branch">
            {head.branch}
          </span>
        )}
        {head !== null && head.toPush !== null && head.toPush > 0 && (
          <span data-testid="to-push">↑{head.toPush} to push</span>
        )}
      </div>
      <button type="button" className="topbar-search" aria-haspopup="dialog" onClick={onSearch}>
        <Icon name="search" size="sm" />
        <span>Search chats, files and commands</span>
        <kbd aria-hidden>{shortcut("K")}</kbd>
      </button>
      <div className="topbar-end">
        <OvernightButton state={state} />
        <InboxButton state={state} />
      </div>
    </header>
  );
}

/** The folder's branch: read when an agent's branch or status changes, which is when commits
 *  land, after a Fetch, Pull or Push, when the window comes to the front, and every HEAD_MS.
 *  Null without Git. */
function useHead(state: LiveState | null): GitHead | null {
  const [head, setHead] = useState<GitHead | null>(null);
  const agents = state?.projects.flatMap((project) => project.agents) ?? [];
  const key = agents.map((agent) => `${agent.id}:${agent.branch}:${agent.status}`).join("\n");
  const changes = useGitChanges();

  useEffect(() => {
    let latest = 0;
    let gone = false;
    const read = () => {
      const ticket = ++latest;
      window.openfleet.git.head().then(
        (next) => {
          if (!gone && ticket === latest) setHead(next);
        },
        () => {}, // what is shown stays
      );
    };
    read();
    const timer = setInterval(read, HEAD_MS);
    window.addEventListener("focus", read);
    return () => {
      gone = true;
      clearInterval(timer);
      window.removeEventListener("focus", read);
    };
  }, [key, changes]);

  return head;
}
