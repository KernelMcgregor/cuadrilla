import { describe, expect, it } from "vitest";

import {
  addTab,
  DEFAULT_LAYOUT,
  guideAt,
  MAX_WIDTH,
  MIN_WIDTH,
  parseLayout,
  resize,
  showIssues,
  showTab,
  showView,
} from "../src/renderer/layout/model";

describe("the layout", () => {
  it("shows a tab in the Chats view, whichever view was open", () => {
    const usage = showView(DEFAULT_LAYOUT, "usage");
    expect(usage).toEqual({ ...DEFAULT_LAYOUT, view: "usage" });
    expect(showTab(usage, "terminal")).toEqual({ ...DEFAULT_LAYOUT, tab: "terminal" });
  });

  it("keeps a tab added by hand, once, and shows it", () => {
    const added = addTab(addTab(showView(DEFAULT_LAYOUT, "usage"), "preview"), "plan");
    expect(added).toEqual({ ...DEFAULT_LAYOUT, tab: "plan", added: ["preview", "plan"] });
    expect(addTab(added, "preview")).toEqual({ ...added, tab: "preview" });
  });

  it("keeps whether the Issues view is a list or a board", () => {
    expect(DEFAULT_LAYOUT.issues).toBe("list");
    const board = showIssues(showView(DEFAULT_LAYOUT, "issues"), "board");
    expect(board).toEqual({ ...DEFAULT_LAYOUT, view: "issues", issues: "board" });
    expect(parseLayout(JSON.parse(JSON.stringify(board)))).toEqual(board);
  });

  it("keeps how far the first chat's guide got", () => {
    expect(DEFAULT_LAYOUT.guide).toBe(0);
    for (const guide of [3, "done"] as const) {
      const layout = guideAt(DEFAULT_LAYOUT, guide);
      expect(parseLayout(JSON.parse(JSON.stringify(layout)))).toEqual({ ...DEFAULT_LAYOUT, guide });
    }
    const { guide: _, ...before } = DEFAULT_LAYOUT;
    for (const guide of [undefined, -1, 5, 1.5, "over"]) {
      expect(parseLayout({ ...before, guide }).guide).toBe(0);
    }
  });

  it("keeps the sidebar's width within its limits", () => {
    expect(resize(DEFAULT_LAYOUT, 333.4).sidebar).toBe(333);
    expect(resize(DEFAULT_LAYOUT, 1).sidebar).toBe(MIN_WIDTH);
    expect(resize(DEFAULT_LAYOUT, 9999).sidebar).toBe(MAX_WIDTH);
  });
});

describe("parseLayout", () => {
  it("reads back what was saved", () => {
    const layout = resize(addTab(DEFAULT_LAYOUT, "plan"), 400);
    expect(parseLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
  });

  it("ignores the old grid of panels", () => {
    const old = {
      version: 1,
      widths: { left: 400, right: 320 },
      areas: { left: { panels: ["ledger"], active: "ledger" } },
      collapsed: ["issues"],
    };
    expect(parseLayout(old)).toEqual(DEFAULT_LAYOUT);
  });

  it.each([null, "garbage", [], {}, { version: 3, view: "usage" }])(
    "gives the default for %j",
    (stored) => expect(parseLayout(stored)).toEqual(DEFAULT_LAYOUT),
  );

  it("opens the Chat tab for the Session tab it replaced", () => {
    expect(parseLayout({ ...showTab(DEFAULT_LAYOUT, "plan"), tab: "session" })).toEqual(
      DEFAULT_LAYOUT,
    );
    expect(DEFAULT_LAYOUT.tab).toBe("chat");
  });

  it("reads a layout saved before tabs could be added as one with none", () => {
    const { added: _, ...before } = showTab(DEFAULT_LAYOUT, "plan");
    expect(parseLayout(before)).toEqual({ ...DEFAULT_LAYOUT, tab: "plan" });
  });

  it("opens Issues as a list for a layout saved before it was kept, or a damaged one", () => {
    const { issues: _, ...before } = showView(DEFAULT_LAYOUT, "issues");
    expect(parseLayout(before)).toEqual({ ...DEFAULT_LAYOUT, view: "issues" });
    expect(parseLayout({ ...before, issues: "grid" }).issues).toBe("list");
  });

  it("keeps only the added tabs that can be added", () => {
    const stored = { ...DEFAULT_LAYOUT, added: ["pr", "gone", 7, "file", "pr", "team"] };
    expect(parseLayout(stored).added).toEqual(["team", "pr"]);
  });

  it("replaces only the damaged parts", () => {
    expect(parseLayout({ version: 2, view: "gone", tab: "plan", sidebar: "wide" })).toEqual({
      ...DEFAULT_LAYOUT,
      tab: "plan",
    });
    expect(parseLayout({ version: 2, view: "usage", tab: 7, sidebar: 9999 })).toEqual({
      ...DEFAULT_LAYOUT,
      view: "usage",
      sidebar: MAX_WIDTH,
    });
  });
});
