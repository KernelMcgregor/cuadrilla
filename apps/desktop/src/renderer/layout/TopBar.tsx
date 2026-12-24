// The bar along the top: the window's project, its branch with the commits to push, the field that
// opens the command palette, overnight mode's switch, and the Inbox. Without a folder (the welcome
// screen), the app's name in place of the project's, and no overnight switch.

import type { Folder } from "../../main/folders";
import type { GitHead } from "../../main/git";
import { Icon } from "../design/Icon";
import { InboxButton } from "../inbox/InboxButton";
import { OvernightButton } from "../overnight/OvernightButton";
import { shortcut } from "../palette/keys";
import { withoutGit } from "../source/NoGit";
import type { LiveState } from "../tasks/state";

export function TopBar({
  folder,
  head = null,
  state,
  onSearch,
}: {
  folder: Folder | null;
  /** What is checked out in it (`useHead`); null without Git, or before it is read. */
  head?: GitHead | null;
  state: LiveState | null;
  onSearch(): void;
}) {
  const repos = state?.projects[0]?.repos?.length ?? 0;
  return (
    <header className="topbar">
      <div className="topbar-folder">
        {folder === null ? (
          <strong>cuadrilla</strong>
        ) : (
          <h1 title={folder.path}>{state?.projects[0]?.name ?? folder.name}</h1>
        )}
        {repos > 1 && <span data-testid="repos">{repos} repositories</span>}
        {head === null && withoutGit(state) !== null && <span>not a Git repository</span>}
        {head !== null && (
          <span className="branch" data-testid="branch" title={head.branch}>
            {head.branch}
          </span>
        )}
        {head !== null && head.toPush !== null && head.toPush > 0 && (
          <span className="to-push" data-testid="to-push">
            ↑{head.toPush} to push
          </span>
        )}
      </div>
      <button type="button" className="topbar-search" aria-haspopup="dialog" onClick={onSearch}>
        <Icon name="search" size="sm" />
        <span>Search chats, files and commands</span>
        <kbd aria-hidden>{shortcut("K")}</kbd>
      </button>
      <div className="topbar-end">
        {folder !== null && <OvernightButton state={state} />}
        <InboxButton state={state} />
      </div>
    </header>
  );
}
