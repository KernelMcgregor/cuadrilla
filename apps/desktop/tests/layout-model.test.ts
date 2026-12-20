import { describe, expect, it } from "vitest";

import {
  DEFAULT_LAYOUT,
  MAX_WIDTH,
  MIN_WIDTH,
  hidePanels,
  movePanel,
  PANEL_IDS,
  parseLayout,
  resize,
  revealPanel,
  setActive,
  storedIndex,
  toggleCollapsed,
  type Layout,
} from "../src/renderer/layout/model";

function allPanels(layout: Layout): string[] {
  return Object.values(layout.areas)
    .flatMap((area) => area.panels)
    .sort();
}

describe("the default layout", () => {
  it("puts tasks on the left, tabs in the centre, bus and ledger on the right", () => {
    expect(DEFAULT_LAYOUT.areas.left.panels).toEqual(["tasks", "issues"]);
    expect(DEFAULT_LAYOUT.areas.centre.panels).toEqual([
      "session",
      "terminal",
      "preview",
      "graph",
      "pr",
      "skills",
      "workflows",
      "plan",
    ]);
    expect(DEFAULT_LAYOUT.areas.right.panels).toEqual(["bus", "ledger", "questions", "memory"]);
    expect(DEFAULT_LAYOUT.areas.centre.active).toBe("session");
    expect(allPanels(DEFAULT_LAYOUT)).toEqual([...PANEL_IDS].sort());
  });
});

describe("movePanel", () => {
  it("moves a panel to another area at an index", () => {
    const moved = movePanel(DEFAULT_LAYOUT, "ledger", "left", 1);
    expect(moved.areas.left.panels).toEqual(["tasks", "ledger", "issues"]);
    expect(moved.areas.right.panels).toEqual(["bus", "questions", "memory"]);
    expect(allPanels(moved)).toEqual([...PANEL_IDS].sort());
  });

  it("appends when no index is given, and reorders within an area", () => {
    expect(movePanel(DEFAULT_LAYOUT, "tasks", "right").areas.right.panels).toEqual([
      "bus",
      "ledger",
      "questions",
      "memory",
      "tasks",
    ]);
    expect(movePanel(DEFAULT_LAYOUT, "pr", "centre", 0).areas.centre.panels).toEqual([
      "pr",
      "session",
      "terminal",
      "preview",
      "graph",
      "skills",
      "workflows",
      "plan",
    ]);
    // An index past the moved panel's old place counts in the list without it.
    expect(movePanel(DEFAULT_LAYOUT, "session", "centre", 2).areas.centre.panels).toEqual([
      "terminal",
      "preview",
      "session",
      "graph",
      "pr",
      "skills",
      "workflows",
      "plan",
    ]);
  });

  it("makes a panel moved into the centre its active tab", () => {
    const moved = movePanel(DEFAULT_LAYOUT, "bus", "centre");
    expect(moved.areas.centre.active).toBe("bus");
  });

  it("gives the source area a new active tab when its active one leaves", () => {
    const moved = movePanel(DEFAULT_LAYOUT, "session", "right");
    expect(moved.areas.centre.active).toBe("terminal");
    const emptied = [
      "session",
      "terminal",
      "preview",
      "graph",
      "pr",
      "skills",
      "workflows",
      "plan",
    ].reduce(
      (layout, id) => movePanel(layout, id as never, "left"),
      DEFAULT_LAYOUT,
    );
    expect(emptied.areas.centre).toEqual({ panels: [], active: null });
  });

  it("does not change the layout it is given", () => {
    const before = JSON.stringify(DEFAULT_LAYOUT);
    movePanel(DEFAULT_LAYOUT, "ledger", "left", 0);
    expect(JSON.stringify(DEFAULT_LAYOUT)).toBe(before);
  });
});

describe("setActive, resize and toggleCollapsed", () => {
  it("sets the active tab of the panel's area", () => {
    expect(setActive(DEFAULT_LAYOUT, "terminal").areas.centre.active).toBe("terminal");
    expect(setActive(DEFAULT_LAYOUT, "ledger").areas.right.active).toBe("ledger");
  });

  it("clamps a column's width", () => {
    expect(resize(DEFAULT_LAYOUT, "left", 300).widths.left).toBe(300);
    expect(resize(DEFAULT_LAYOUT, "right", 10).widths.right).toBe(MIN_WIDTH);
    expect(resize(DEFAULT_LAYOUT, "right", 5000).widths.right).toBe(MAX_WIDTH);
    expect(resize(DEFAULT_LAYOUT, "left", 250.6).widths.left).toBe(251);
  });

  it("folds and unfolds a panel", () => {
    const folded = toggleCollapsed(DEFAULT_LAYOUT, "issues");
    expect(folded.collapsed).toEqual(["issues"]);
    expect(toggleCollapsed(folded, "issues").collapsed).toEqual([]);
  });

  it("reveals a panel: active in its area and unfolded", () => {
    const moved = toggleCollapsed(movePanel(DEFAULT_LAYOUT, "terminal", "right"), "terminal");
    const shown = revealPanel(setActive(moved, "bus"), "terminal");
    expect(shown.areas.right.active).toBe("terminal");
    expect(shown.collapsed).toEqual([]);
    expect(revealPanel(DEFAULT_LAYOUT, "terminal").areas.centre.active).toBe("terminal");
  });
});

describe("parseLayout", () => {
  it("round-trips a layout", () => {
    const layout = toggleCollapsed(
      resize(movePanel(DEFAULT_LAYOUT, "ledger", "left", 0), "left", 320),
      "bus",
    );
    expect(parseLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
  });

  it("falls back to the default for anything that isn't a layout of this version", () => {
    for (const value of [null, undefined, 3, "x", [], {}, { version: 2, areas: {} }]) {
      expect(parseLayout(value)).toEqual(DEFAULT_LAYOUT);
    }
  });

  it("drops unknown and duplicate panels and restores missing ones to their default area", () => {
    const parsed = parseLayout({
      version: 1,
      widths: { left: 300, right: "wide" },
      areas: {
        left: { panels: ["tasks", "nope", "ledger", "tasks"], active: "tasks" },
        centre: { panels: ["session", "ledger"], active: "ledger" },
        right: { panels: "bus" },
      },
      collapsed: ["issues", "nope", 7],
    });
    expect(parsed.areas.left.panels).toEqual(["tasks", "ledger", "issues"]);
    expect(parsed.areas.centre.panels).toEqual([
      "session",
      "terminal",
      "preview",
      "graph",
      "pr",
      "skills",
      "workflows",
      "plan",
    ]);
    expect(parsed.areas.centre.active).toBe("session");
    expect(parsed.areas.right.panels).toEqual(["bus", "questions", "memory"]);
    expect(parsed.widths).toEqual({ left: 300, right: DEFAULT_LAYOUT.widths.right });
    expect(parsed.collapsed).toEqual(["issues"]);
    expect(allPanels(parsed)).toEqual([...PANEL_IDS].sort());
  });

  it("adds a panel newer than the saved layout last in its default area", () => {
    const saved = {
      ...DEFAULT_LAYOUT,
      areas: {
        ...DEFAULT_LAYOUT.areas,
        centre: { panels: ["terminal", "session", "preview", "graph", "pr"], active: "terminal" },
      },
    };
    const parsed = parseLayout(JSON.parse(JSON.stringify(saved)));
    expect(parsed.areas.centre.panels).toEqual([
      "terminal",
      "session",
      "preview",
      "graph",
      "pr",
      "skills",
      "workflows",
      "plan",
    ]);
    expect(parsed.areas.centre.active).toBe("terminal");
  });

  it("clamps stored widths", () => {
    const parsed = parseLayout({ ...DEFAULT_LAYOUT, widths: { left: 1, right: 99_999 } });
    expect(parsed.widths).toEqual({ left: MIN_WIDTH, right: MAX_WIDTH });
  });
});

describe("hidePanels and storedIndex", () => {
  it("leaves hidden panels out of the layout shown, and the stored one as it is", () => {
    const stored = setActive(DEFAULT_LAYOUT, "preview");
    const shown = hidePanels(stored, ["preview"]);
    expect(shown.areas.centre.panels).toEqual([
      "session",
      "terminal",
      "graph",
      "pr",
      "skills",
      "workflows",
      "plan",
    ]);
    // Its area shows another tab while the active one is hidden.
    expect(shown.areas.centre.active).toBe("session");
    expect(stored.areas.centre.panels).toContain("preview");
    expect(hidePanels(stored, [])).toBe(stored);
  });

  it("maps an index among the shown panels onto the stored ones, so a hidden panel keeps its place", () => {
    const hidden = ["preview"] as const;
    // Graph one earlier, among session, terminal, (preview), pr, skills, workflows, plan: before
    // terminal.
    const index = storedIndex(DEFAULT_LAYOUT, hidden, "graph", "centre", 1);
    expect(movePanel(DEFAULT_LAYOUT, "graph", "centre", index).areas.centre.panels).toEqual([
      "session",
      "graph",
      "terminal",
      "preview",
      "pr",
      "skills",
      "workflows",
      "plan",
    ]);
    // Terminal one later, past graph: after the hidden preview too.
    const later = storedIndex(DEFAULT_LAYOUT, hidden, "terminal", "centre", 2);
    expect(movePanel(DEFAULT_LAYOUT, "terminal", "centre", later).areas.centre.panels).toEqual([
      "session",
      "preview",
      "graph",
      "terminal",
      "pr",
      "skills",
      "workflows",
      "plan",
    ]);
    // Last, or without an index: appended.
    expect(storedIndex(DEFAULT_LAYOUT, hidden, "bus", "centre", 7)).toBeUndefined();
    expect(storedIndex(DEFAULT_LAYOUT, hidden, "bus", "centre")).toBeUndefined();
    expect(storedIndex(DEFAULT_LAYOUT, [], "graph", "centre", 1)).toBe(1);
  });
});
