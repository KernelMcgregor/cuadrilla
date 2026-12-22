// The IDE's frame: tasks on the left, tabs in the centre, bus and ledger on the right, with the
// layout saved per repo. The Preview panel shows only when the repo runs an app (preview/shown.ts),
// Graph and Pull request only in a Git repository; hidden, a panel keeps its place in the saved
// layout.

import { useState, type ReactNode } from "react";

import type { Folder } from "../../main/folders";
import { AppearanceSettings } from "../design/AppearanceSettings";
import { IconButton } from "../design/Button";
import { Dialog } from "../design/Dialog";
import { previewShown } from "../preview/shown";
import { usePreviewTabs } from "../preview/usePreviewTabs";
import { useLiveState } from "../tasks/useLiveState";
import { Area, type AreaActions } from "./Area";
import {
  DEFAULT_LAYOUT,
  hidePanels,
  movePanel,
  resize,
  revealPanel,
  setActive,
  storedIndex,
  toggleCollapsed,
  type PanelId,
  type Side,
} from "./model";
import { RevealContext } from "./reveal";
import { Splitter } from "./Splitter";
import { useSavedLayout } from "./useSavedLayout";

export function Shell({ folder, statusBar }: { folder: Folder; statusBar: ReactNode }) {
  const [layout, update] = useSavedLayout(folder.path);
  const { state } = useLiveState();
  const [styling, setStyling] = useState(false);
  const tabs = usePreviewTabs();
  const hidden: PanelId[] = previewShown(state, tabs) ? [] : ["preview"];
  // A folder without Git has no branches and no pull requests (ADR 0015).
  if (state?.projects.some((project) => project.git === false)) hidden.push("graph", "pr");
  const shown = layout && hidePanels(layout, hidden);

  const actions: AreaActions = {
    move: (id, area, index) =>
      update((current) =>
        movePanel(current, id, area, storedIndex(current, hidden, id, area, index)),
      ),
    activate: (id) => update((current) => setActive(current, id)),
    toggle: (id) => update((current) => toggleCollapsed(current, id)),
  };
  const onResize = (side: Side) => (px: number) => update((current) => resize(current, side, px));
  const reveal = (id: PanelId) => update((current) => revealPanel(current, id));

  return (
    <RevealContext.Provider value={reveal}>
      <div className="app">
        <header className="topbar">
          <h1 title={folder.path}>{folder.name}</h1>
          <div className="topbar-actions">
            <button type="button" onClick={() => update(() => DEFAULT_LAYOUT)} disabled={!layout}>
              Reset layout
            </button>
            <IconButton icon="appearance" label="Appearance" onClick={() => setStyling(true)} />
          </div>
        </header>
        {shown === null ? (
          <p className="placeholder loading">Loading the layout…</p>
        ) : (
          <main
            className="shell"
            data-testid="shell"
            style={{
              gridTemplateColumns: `${shown.widths.left}px 5px minmax(0, 1fr) 5px ${shown.widths.right}px`,
            }}
          >
            <Area area="left" layout={shown} actions={actions} />
            <Splitter side="left" width={shown.widths.left} onResize={onResize("left")} />
            <Area area="centre" layout={shown} actions={actions} />
            <Splitter side="right" width={shown.widths.right} onResize={onResize("right")} />
            <Area area="right" layout={shown} actions={actions} />
          </main>
        )}
        {statusBar}
        {styling && (
          <Dialog title="Appearance" onClose={() => setStyling(false)}>
            <AppearanceSettings />
          </Dialog>
        )}
      </div>
    </RevealContext.Provider>
  );
}
