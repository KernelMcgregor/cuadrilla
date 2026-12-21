// The IDE's layout: which panel sits in which area, the centre's active tab, the side columns'
// widths and the folded panels. Pure functions over plain data, so it is saved as JSON and
// tested without React.

export const PANEL_IDS = [
  "tasks",
  "issues",
  "session",
  "terminal",
  "preview",
  "graph",
  "pr",
  "skills",
  "workflows",
  "plan",
  "bus",
  "ledger",
  "questions",
  "memory",
] as const;

export type PanelId = (typeof PANEL_IDS)[number];

export const AREA_IDS = ["left", "centre", "right"] as const;

export type AreaId = (typeof AREA_IDS)[number];

export type Side = "left" | "right";

export interface AreaLayout {
  panels: PanelId[];
  /** The panel shown when the area shows tabs (the centre), or null when the area is empty. */
  active: PanelId | null;
}

export interface Layout {
  version: 1;
  /** Widths of the side columns, in pixels. */
  widths: Record<Side, number>;
  areas: Record<AreaId, AreaLayout>;
  /** Panels whose bodies are folded in a side column. */
  collapsed: PanelId[];
}

export const MIN_WIDTH = 180;
export const MAX_WIDTH = 640;

export const DEFAULT_LAYOUT: Layout = {
  version: 1,
  widths: { left: 260, right: 320 },
  areas: {
    left: { panels: ["tasks", "issues"], active: "tasks" },
    centre: {
      panels: ["session", "terminal", "preview", "graph", "pr", "skills", "workflows", "plan"],
      active: "session",
    },
    right: { panels: ["bus", "ledger", "questions", "memory"], active: "bus" },
  },
  collapsed: [],
};

function clampWidth(px: number): number {
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(px)));
}

export function areaOf(layout: Layout, id: PanelId): AreaId {
  return AREA_IDS.find((area) => layout.areas[area].panels.includes(id)) ?? "centre";
}

function withPanels(area: AreaLayout, panels: PanelId[]): AreaLayout {
  const active = area.active !== null && panels.includes(area.active) ? area.active : null;
  return { panels, active: active ?? panels[0] ?? null };
}

/** Moves a panel to `index` in `area` (counted without the panel; appended when omitted). The
 *  panel becomes the active one of the area it lands in. */
export function movePanel(layout: Layout, id: PanelId, area: AreaId, index?: number): Layout {
  const areas = { ...layout.areas };
  for (const name of AREA_IDS) {
    if (layout.areas[name].panels.includes(id)) {
      const current = layout.areas[name];
      const panels = current.panels.filter((panel) => panel !== id);
      const active = current.active === id ? null : current.active;
      areas[name] = withPanels({ panels, active }, panels);
    }
  }
  const target = [...areas[area].panels];
  const at = index === undefined ? target.length : Math.max(0, Math.min(index, target.length));
  target.splice(at, 0, id);
  areas[area] = { panels: target, active: id };
  return { ...layout, areas };
}

/** The layout as shown: the `hidden` panels left out of their areas, an area whose active panel
 *  is hidden showing its first other one. The stored layout keeps them, so they come back where
 *  they were. */
export function hidePanels(layout: Layout, hidden: readonly PanelId[]): Layout {
  if (hidden.length === 0) return layout;
  const areas = {} as Record<AreaId, AreaLayout>;
  for (const name of AREA_IDS) {
    const area = layout.areas[name];
    areas[name] = withPanels(area, area.panels.filter((panel) => !hidden.includes(panel)));
  }
  return { ...layout, areas };
}

/** Where a move made in the shown layout lands in the stored one: `index` counts the shown
 *  panels of `area` without `id`, the result all of them, so a hidden panel keeps its place.
 *  Undefined (appended) at or past the last shown panel. */
export function storedIndex(
  layout: Layout,
  hidden: readonly PanelId[],
  id: PanelId,
  area: AreaId,
  index?: number,
): number | undefined {
  const others = layout.areas[area].panels.filter((panel) => panel !== id);
  const target = others.filter((panel) => !hidden.includes(panel))[index ?? others.length];
  return target === undefined ? undefined : others.indexOf(target);
}

export function setActive(layout: Layout, id: PanelId): Layout {
  const area = areaOf(layout, id);
  return { ...layout, areas: { ...layout.areas, [area]: { ...layout.areas[area], active: id } } };
}

/** Shows a panel wherever it is: the active one of its area, and unfolded. */
export function revealPanel(layout: Layout, id: PanelId): Layout {
  const shown = setActive(layout, id);
  return shown.collapsed.includes(id) ? toggleCollapsed(shown, id) : shown;
}

export function resize(layout: Layout, side: Side, px: number): Layout {
  return { ...layout, widths: { ...layout.widths, [side]: clampWidth(px) } };
}

export function toggleCollapsed(layout: Layout, id: PanelId): Layout {
  const collapsed = layout.collapsed.includes(id)
    ? layout.collapsed.filter((panel) => panel !== id)
    : [...layout.collapsed, id];
  return { ...layout, collapsed };
}

function isPanel(value: unknown): value is PanelId {
  return typeof value === "string" && (PANEL_IDS as readonly string[]).includes(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A layout from stored JSON. Unknown and repeated panels are dropped, missing ones go back to
 *  their default area, widths are clamped, and anything that isn't a version 1 layout gives the
 *  default. */
export function parseLayout(value: unknown): Layout {
  if (!isObject(value) || value.version !== 1 || !isObject(value.areas)) return DEFAULT_LAYOUT;
  const stored = value.areas;
  const seen = new Set<PanelId>();
  const areas = {} as Record<AreaId, AreaLayout>;
  for (const name of AREA_IDS) {
    const area = isObject(stored[name]) ? stored[name] : {};
    const panels: PanelId[] = [];
    for (const id of Array.isArray(area.panels) ? area.panels : []) {
      if (isPanel(id) && !seen.has(id)) {
        seen.add(id);
        panels.push(id);
      }
    }
    areas[name] = { panels, active: isPanel(area.active) ? area.active : null };
  }
  for (const name of AREA_IDS) {
    for (const id of DEFAULT_LAYOUT.areas[name].panels) {
      if (!seen.has(id)) areas[name].panels.push(id);
    }
    areas[name] = withPanels(areas[name], areas[name].panels);
  }

  const widths = { ...DEFAULT_LAYOUT.widths };
  if (isObject(value.widths)) {
    for (const side of ["left", "right"] as const) {
      const px = value.widths[side];
      if (typeof px === "number" && Number.isFinite(px)) widths[side] = clampWidth(px);
    }
  }
  const collapsed = Array.isArray(value.collapsed)
    ? [...new Set(value.collapsed.filter(isPanel))]
    : [];
  return { version: 1, widths, areas, collapsed };
}
