// One area of the shell. The side columns stack their panels, each with a header that folds it;
// the centre shows its panels as tabs. A panel moves by dragging its header or tab onto another
// one (it lands before it) or onto an area (it lands last), or through its "Move" menu.

import type { DragEvent } from "react";

import { Icon } from "../design/Icon";
import { Menu, type MenuItem } from "../design/Menu";
import { Tab, Tabs } from "../design/Tabs";
import { AREA_IDS, PANEL_IDS, type AreaId, type Layout, type PanelId } from "./model";
import { PANELS } from "./panels";

const DRAG_TYPE = "application/x-openfleet-panel";

const AREA_NAMES: Record<AreaId, string> = { left: "Left", centre: "Centre", right: "Right" };
const AREA_TARGETS: Record<AreaId, string> = {
  left: "To the left",
  centre: "To the centre",
  right: "To the right",
};

export interface AreaActions {
  move(id: PanelId, area: AreaId, index?: number): void;
  activate(id: PanelId): void;
  toggle(id: PanelId): void;
}

function dragProps(id: PanelId) {
  return {
    draggable: true,
    onDragStart(event: DragEvent) {
      event.dataTransfer.setData(DRAG_TYPE, id);
      event.dataTransfer.effectAllowed = "move";
    },
  };
}

function draggedPanel(event: DragEvent): PanelId | null {
  const id = event.dataTransfer.getData(DRAG_TYPE);
  return (PANEL_IDS as readonly string[]).includes(id) ? (id as PanelId) : null;
}

function allowDrop(event: DragEvent) {
  if (event.dataTransfer.types.includes(DRAG_TYPE)) {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  }
}

function MoveMenu({
  id,
  area,
  panels,
  actions,
}: {
  id: PanelId;
  area: AreaId;
  panels: PanelId[];
  actions: AreaActions;
}) {
  const index = panels.indexOf(id);
  const items: MenuItem[] = [];
  if (index > 0) items.push(["Earlier", () => actions.move(id, area, index - 1)]);
  if (index < panels.length - 1) items.push(["Later", () => actions.move(id, area, index + 1)]);
  for (const other of AREA_IDS.filter((other) => other !== area)) {
    items.push([AREA_TARGETS[other], () => actions.move(id, other)]);
  }
  return <Menu label={`Move ${PANELS[id].title}`} items={items} />;
}

export function Area({
  area,
  layout,
  actions,
}: {
  area: AreaId;
  layout: Layout;
  actions: AreaActions;
}) {
  const { panels, active } = layout.areas[area];

  // Dropped on a panel: lands before it. Dropped elsewhere in the area: lands last.
  function dropOn(target: PanelId | null) {
    return (event: DragEvent) => {
      const id = draggedPanel(event);
      if (id === null) return;
      event.preventDefault();
      event.stopPropagation();
      // Released over itself: it stays where it is.
      if (target === id) return;
      if (target === null) return actions.move(id, area);
      const index = panels.filter((panel) => panel !== id).indexOf(target);
      actions.move(id, area, index);
    };
  }

  const empty = panels.length === 0 && <p className="placeholder">Drag a panel here.</p>;

  if (area === "centre") {
    return (
      <section
        className="area centre"
        aria-label={AREA_NAMES[area]}
        onDragOver={allowDrop}
        onDrop={dropOn(null)}
      >
        <Tabs label="Centre tabs">
          {panels.map((id) => (
            <Tab
              key={id}
              id={`tab-${id}`}
              selected={id === active}
              aria-controls="centre-panel"
              onClick={() => actions.activate(id)}
              onDragOver={allowDrop}
              onDrop={dropOn(id)}
              {...dragProps(id)}
            >
              {PANELS[id].title}
            </Tab>
          ))}
        </Tabs>
        {active !== null ? (
          <div
            className="tabpanel"
            role="tabpanel"
            id="centre-panel"
            aria-label={PANELS[active].title}
          >
            <div className="toolbar">
              <MoveMenu id={active} area={area} panels={panels} actions={actions} />
            </div>
            {PANELS[active].body}
          </div>
        ) : (
          empty
        )}
      </section>
    );
  }

  return (
    <section
      className={`area side ${area}`}
      aria-label={AREA_NAMES[area]}
      onDragOver={allowDrop}
      onDrop={dropOn(null)}
    >
      {panels.map((id) => {
        const open = !layout.collapsed.includes(id);
        return (
          <section key={id} className={open ? "panel" : "panel folded"} aria-label={PANELS[id].title}>
            <header onDragOver={allowDrop} onDrop={dropOn(id)} {...dragProps(id)}>
              <h2>
                <button type="button" aria-expanded={open} onClick={() => actions.toggle(id)}>
                  <Icon name={open ? "expanded" : "collapsed"} size="sm" />
                  {PANELS[id].title}
                </button>
              </h2>
              <MoveMenu id={id} area={area} panels={panels} actions={actions} />
            </header>
            {open && <div className="body">{PANELS[id].body}</div>}
          </section>
        );
      })}
      {empty}
    </section>
  );
}
