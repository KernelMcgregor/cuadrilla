// The previews of the app's windows: a window is a folder, and each folder has a PreviewManager
// (previews.ts) of its own, so its tabs, the one in front and where it is drawn stay apart from
// another window's. Agents reach their tabs in whichever folder they are.

import type { Caller, PageHost } from "@openfleet/browser-tools";

import { PreviewManager, type PreviewDeps } from "./previews";

/** A folder's preview dependencies; `dispose` once its tabs are closed. */
export type FolderPreviewDeps = PreviewDeps & { dispose(): void };

export class PreviewHub {
  private readonly folders = new Map<string, { manager: PreviewManager; dispose(): void }>();
  private next = 1;

  constructor(
    private readonly home: string,
    private readonly depsOf: (folder: string) => FolderPreviewDeps,
  ) {}

  /** The folder's tabs, whether or not its window is open. */
  of(folder: string): PreviewManager {
    const known = this.folders.get(folder);
    if (known) return known.manager;
    const deps = this.depsOf(folder);
    // Ids are unique across the folders: an agent names a tab by its id alone.
    const manager = new PreviewManager(deps, this.home, undefined, () => `p${this.next++}`);
    this.folders.set(folder, { manager, dispose: () => deps.dispose() });
    return manager;
  }

  /** Takes the folder's preview off its window until its Preview panel places it again: the
   *  window's page reloaded, and the panel that placed it is gone (#602). */
  hide(folder: string): void {
    this.folders.get(folder)?.manager.hide();
  }

  /** Closes the folder's tabs. */
  close(folder: string): void {
    const known = this.folders.get(folder);
    if (!known) return;
    this.folders.delete(folder);
    known.manager.closeAll();
    known.dispose();
  }

  closeAll(): void {
    for (const folder of [...this.folders.keys()]) this.close(folder);
  }

  /** The browser tools' way to the tabs. An agent's new tabs open in `folderOf` it, which
   *  throws when there is no folder for it; each
   *  folder's manager still decides which tabs the agent may see. */
  agentHost(folderOf: (caller: Caller) => string): PageHost {
    const hosts = () => [...this.folders.values()].map(({ manager }) => manager.agentHost());
    const holding = (id: string): PageHost => {
      for (const { manager } of this.folders.values()) {
        if (manager.list().some((tab) => tab.id === id)) return manager.agentHost();
      }
      throw new Error(`page ${id} is not shared with you`); // as a manager says it
    };
    return {
      list: (caller) => hosts().flatMap((host) => host.list(caller)),
      open: async (caller, url) => this.of(folderOf(caller)).agentHost().open(caller, url),
      navigate: async (caller, id, url) => holding(id).navigate(caller, id, url),
      page: (caller, id) => holding(id).page(caller, id),
    };
  }
}
