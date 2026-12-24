// The bar along the top: the window's folder, its branch with the commits to push, the field that
// opens the command palette, overnight mode's switch, and the Inbox.

import type { Folder } from "../../main/folders";
import type { GitHead } from "../../main/git";
import { Icon } from "../design/Icon";
import { shortcut } from "../palette/keys";
import type { LiveState } from "../tasks/state";
import { InboxButton } from "../inbox/InboxButton";
import { OvernightButton } from "../overnight/OvernightButton";

export function TopBar({
  folder,
  head,
  state,
  onSearch,
}: {
  folder: Folder;
  /** What is checked out in it (`useHead`); null without Git, or before it is read. */
  head: GitHead | null;
  state: LiveState | null;
  onSearch(): void;
}) {
  const repos = state?.projects[0]?.repos?.length ?? 0;
  return (
    <header className="topbar">
      <div className="topbar-folder">
        <h1 title={folder.path}>{folder.name}</h1>
        {repos > 1 && <span data-testid="repos">{repos} repositories</span>}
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
