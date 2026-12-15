// One area of the shell. The side columns stack their panels, each with a header that folds it;
// the centre shows its panels as tabs. A panel moves by dragging its header or tab onto another
// one (it lands before it) or onto an area (it lands last), or through its "Move" menu.

import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";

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
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) menu.current?.querySelector("button")?.focus();
  }, [open]);
  const index = panels.indexOf(id);
  const choose = (run: () => void) => () => {
    setOpen(false);
    run();
  };
  // Escape closes the menu; the up and down arrows move between its items, wrapping around.
  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") return setOpen(false);
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const items = [...(menu.current?.querySelectorAll("button") ?? [])];
    if (step === undefined || items.length === 0) return;
    event.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(at + step + items.length) % items.length].focus();
  }
  return (
    <div className="move" onKeyDown={onKeyDown}>
      <button
        type="button"
        className="icon"
        aria-label={`Move ${PANELS[id].title}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        ⋯
      </button>
      {open && (
        <div
          role="menu"
          aria-label={`Move ${PANELS[id].title}`}
          ref={menu}
        >
          {index > 0 && (
            <button type="button" role="menuitem" onClick={choose(() => actions.move(id, area, index - 1))}>
              Earlier
            </button>
          )}
          {index < panels.length - 1 && (
            <button type="button" role="menuitem" onClick={choose(() => actions.move(id, area, index + 1))}>
              Later
            </button>
          )}
          {AREA_IDS.filter((other) => other !== area).map((other) => (
            <button key={other} type="button" role="menuitem" onClick={choose(() => actions.move(id, other))}>
              {AREA_TARGETS[other]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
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
        <div className="tabs" role="tablist" aria-label="Centre tabs">
          {panels.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`tab-${id}`}
              aria-selected={id === active}
              aria-controls="centre-panel"
              tabIndex={id === active ? 0 : -1}
              onClick={() => actions.activate(id)}
              onDragOver={allowDrop}
              onDrop={dropOn(id)}
              {...dragProps(id)}
            >
              {PANELS[id].title}
            </button>
          ))}
        </div>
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
