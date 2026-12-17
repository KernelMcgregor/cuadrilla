// The IDE's frame: tasks on the left, tabs in the centre, bus and ledger on the right, with the
// layout saved per repo.

import type { ReactNode } from "react";

import { Area, type AreaActions } from "./Area";
import {
  DEFAULT_LAYOUT,
  movePanel,
  resize,
  revealPanel,
  setActive,
  toggleCollapsed,
  type PanelId,
  type Side,
} from "./model";
import { RevealContext } from "./reveal";
import { Splitter } from "./Splitter";
import { useSavedLayout } from "./useSavedLayout";

export function Shell({ repo, statusBar }: { repo: string; statusBar: ReactNode }) {
  const [layout, update] = useSavedLayout(repo);

  const actions: AreaActions = {
    move: (id, area, index) => update((current) => movePanel(current, id, area, index)),
    activate: (id) => update((current) => setActive(current, id)),
    toggle: (id) => update((current) => toggleCollapsed(current, id)),
  };
  const onResize = (side: Side) => (px: number) => update((current) => resize(current, side, px));
  const reveal = (id: PanelId) => update((current) => revealPanel(current, id));

  return (
    <RevealContext.Provider value={reveal}>
      <div className="app">
        <header className="topbar">
          <h1>openfleet</h1>
          <button type="button" onClick={() => update(() => DEFAULT_LAYOUT)} disabled={!layout}>
            Reset layout
          </button>
        </header>
        {layout === null ? (
          <p className="placeholder loading">Loading the layout…</p>
        ) : (
          <main
            className="shell"
            data-testid="shell"
            style={{
              gridTemplateColumns: `${layout.widths.left}px 5px minmax(0, 1fr) 5px ${layout.widths.right}px`,
            }}
          >
            <Area area="left" layout={layout} actions={actions} />
            <Splitter side="left" width={layout.widths.left} onResize={onResize("left")} />
            <Area area="centre" layout={layout} actions={actions} />
            <Splitter side="right" width={layout.widths.right} onResize={onResize("right")} />
            <Area area="right" layout={layout} actions={actions} />
          </main>
        )}
        {statusBar}
      </div>
    </RevealContext.Provider>
  );
}
