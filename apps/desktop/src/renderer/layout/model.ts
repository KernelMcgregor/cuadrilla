// What a folder's window shows: the view picked on the left bar, the tab in front in the Chats
// view, the tabs added there by hand, the sidebar's width, and whether the Issues view is a list or
// a board, and how far the first chat's guide got. The parts themselves are fixed (ADR 0013). Plain data, so it is
// saved as JSON and tested without React.

/** The left bar's views, in its order. */
export const VIEW_IDS = ["chats", "source", "issues", "memory", "workflows", "map", "usage"] as const;

export type ViewId = (typeof VIEW_IDS)[number];

/** The tabs of the Chats view, in their order. File is there while a file is open. */
export const TAB_IDS = ["chat", "team", "changes", "conflicts", "terminal", "preview", "plan", "diagram", "pr", "file"] as const;

export type TabId = (typeof TAB_IDS)[number];

export const ISSUES_LAYOUTS = ["list", "board"] as const;

/** How the Issues view shows its issues. */
export type IssuesLayout = (typeof ISSUES_LAYOUTS)[number];

/** How far you got in the first chat's guide (guide/): its step, from 0, or done or skipped. */
export type Guided = number | "done";

const GUIDE_STEPS = 5;

export interface Layout {
  /** 1 was the grid of panels moved by hand: ignored. */
  version: 2;
  view: ViewId;
  tab: TabId;
  /** The tabs added with `+`: they show whether or not they apply (ADR 0015). */
  added: TabId[];
  /** The sidebar's width, in pixels. */
  sidebar: number;
  /** The Issues view opens as it was last. */
  issues: IssuesLayout;
  guide: Guided;
}

export const MIN_WIDTH = 180;
export const MAX_WIDTH = 640;

export const DEFAULT_LAYOUT: Layout = {
  version: 2,
  view: "chats",
  tab: "chat",
  added: [],
  sidebar: 300,
  issues: "list",
  guide: 0,
};

const clampWidth = (px: number) => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(px)));

export const showView = (layout: Layout, view: ViewId): Layout => ({ ...layout, view });

export const showIssues = (layout: Layout, issues: IssuesLayout): Layout => ({ ...layout, issues });

export const guideAt = (layout: Layout, guide: Guided): Layout => ({ ...layout, guide });

/** Shows a tab, whichever view was open. */
export const showTab = (layout: Layout, tab: TabId): Layout => ({ ...layout, view: "chats", tab });

/** Adds a tab by hand, and shows it. */
export const addTab = (layout: Layout, tab: TabId): Layout => ({
  ...showTab(layout, tab),
  added: layout.added.includes(tab) ? layout.added : [...layout.added, tab],
});

export const resize = (layout: Layout, px: number): Layout => ({
  ...layout,
  sidebar: clampWidth(px),
});

/** A layout from stored JSON: anything that isn't a version 2 layout gives the default, and so
 *  does each part of one that is damaged. */
export function parseLayout(value: unknown): Layout {
  const stored = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  if (stored.version !== 2) return DEFAULT_LAYOUT;
  const { view, tab, added, sidebar, issues, guide } = stored;
  return {
    version: 2,
    view: VIEW_IDS.find((id) => id === view) ?? DEFAULT_LAYOUT.view,
    // The Chat tab was the Session tab.
    tab: TAB_IDS.find((id) => id === (tab === "session" ? "chat" : tab)) ?? DEFAULT_LAYOUT.tab,
    added: Array.isArray(added)
      ? TAB_IDS.filter((id) => id !== "file" && added.includes(id))
      : DEFAULT_LAYOUT.added,
    sidebar:
      typeof sidebar === "number" && Number.isFinite(sidebar)
        ? clampWidth(sidebar)
        : DEFAULT_LAYOUT.sidebar,
    issues: ISSUES_LAYOUTS.find((id) => id === issues) ?? DEFAULT_LAYOUT.issues,
    guide:
      guide === "done" ||
      (typeof guide === "number" && Number.isInteger(guide) && guide >= 0 && guide < GUIDE_STEPS)
        ? guide
        : DEFAULT_LAYOUT.guide,
  };
}
