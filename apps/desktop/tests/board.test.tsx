// @vitest-environment jsdom
// The Issues view's board: the column of each card and Unmapped, a card's facts, moving a card
// by dragging it or from its detail, the highlight of a card moved since the last read (a slide,
// or a fade with Reduce Motion), the Live list, and Columns and statuses.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceStatus } from "../src/main/service";
import type { IssueMove, ListedIssue, TrackerSettings, TrackersState } from "../src/main/trackers";
import {
  columnsOf,
  columnsProblem,
  draftsOf,
  highlightOf,
  movedCards,
  placesOf,
  renamedColumns,
  statusRows,
  withColumns,
} from "../src/renderer/issues/board";
import { Board, HIGHLIGHT_MS, LiveList } from "../src/renderer/issues/BoardView";
import { IssuesPanel } from "../src/renderer/issues/IssuesPanel";
import type { IssueRow } from "../src/renderer/issues/issues";
import type { IssuesLayout } from "../src/renderer/layout/model";
import { RevealContext } from "../src/renderer/layout/reveal";
import { agent, live } from "./fixtures/live";

function issue(key: string, fields: Partial<ListedIssue> = {}): ListedIssue {
  return {
    key,
    title: `Issue ${key}`,
    body: "",
    state: "open",
    status: null,
    labels: [],
    assignees: [],
    milestone: null,
    parent: null,
    subIssues: null,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    url: null,
    source: "github",
    pending: false,
    column: null,
    ...fields,
  };
}

const row = (listed: ListedIssue, chats: string[] = []): IssueRow => ({ issue: listed, chats });

const COLUMNS = ["Backlog", "In progress", "Done"];

const SETTINGS: TrackerSettings = {
  github: { on: true, agentsWrite: true, status: null },
  linear: { on: false, team: null, agentsWrite: false },
  local: { agentsWrite: true },
  columns: COLUMNS,
  statusColumns: { github: { Open: "Backlog", Closed: "Done" } },
};

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};

let moveTo: ReturnType<typeof vi.fn>;
let setStatus: ReturnType<typeof vi.fn>;
let saveSettings: ReturnType<typeof vi.fn>;
let tracked: TrackersState;
let changed: () => void;

beforeEach(() => {
  moveTo = vi.fn(async () => "saved");
  setStatus = vi.fn(async () => "saved");
  saveSettings = vi.fn(async () => null);
  tracked = {
    sources: [
      {
        source: "github",
        statuses: ["Open", "Closed"],
        me: null,
        syncedAt: 1,
        stale: false,
        delayed: false,
        error: null,
        warnings: [],
        agentsWrite: true,
        scope: "github",
        unmapped: ["Triage"],
      },
    ],
    issues: [
      issue("12", { title: "Login fails", status: "Open", column: "Backlog" }),
      issue("13", { title: "Odd status", status: "Triage", column: null }),
    ],
    links: [],
    problems: { github: null, linear: null },
    columns: COLUMNS,
    moves: [],
  };
  window.openfleet = {
    ...window.openfleet,
    service: { status: async () => RUNNING, onStatus: () => () => {} },
    agentd: {
      watchEvents: () => () => {},
      watchChat: () => () => {},
      call: vi.fn() as unknown as typeof window.openfleet.agentd.call,
      current: async () =>
        live([
          agent("lead-1a2b", { name: "lead", role: "lead", status: "running" }),
          agent("worker-3c4d", { name: "tester", parent_id: "lead-1a2b" }),
        ]),
      onState: () => () => {},
    },
    issues: {
      state: async () => tracked,
      onChange: (callback: () => void) => {
        changed = callback;
        return () => {};
      },
      refresh: async () => null,
      settings: async () => SETTINGS,
      saveSettings,
      moveTo,
      setStatus,
      hasLinearKey: async () => false,
    } as unknown as typeof window.openfleet.issues,
  };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  // jsdom has no Web Animations: the tests that need it add it.
  delete (HTMLElement.prototype as { animate?: unknown }).animate;
});

const titles = (column: string) =>
  within(screen.getByRole("list", { name: `${column} cards` }))
    .queryAllByRole("button")
    .map((card) =>
      [".number", ".board-card-title"].map((part) => card.querySelector(part)?.textContent).join(" "),
    );

describe("the board's columns", () => {
  const rows = [
    row(issue("1", { column: "Done" })),
    row(issue("2", { column: null })),
    row(issue("3", { column: "Backlog" })),
    row(issue("4", { column: "Gone" })),
  ];

  it("puts each card in its column, in your order, with Unmapped first while it has one", () => {
    const board = columnsOf(rows, COLUMNS);
    expect(board.map(({ name, cards }) => [name, cards.map((card) => card.issue.key)])).toEqual([
      [null, ["2", "4"]],
      ["Backlog", ["3"]],
      ["In progress", []],
      ["Done", ["1"]],
    ]);
    expect(columnsOf(rows.slice(0, 1), COLUMNS).map(({ name }) => name)).toEqual(COLUMNS);
  });

  it("finds the cards that moved since the last read, not the ones that came in", () => {
    const before = placesOf(rows);
    const now = placesOf([
      row(issue("1", { column: "Backlog" })),
      row(issue("2", { column: "Done" })),
      row(issue("3", { column: "Backlog" })),
      row(issue("5", { column: "Done" })),
    ]);
    expect(movedCards(before, now)).toEqual(["github:1", "github:2"]);
  });

  it("slides a moved card, or only fades it in with Reduce Motion", () => {
    const asks = (reduce: boolean) => (query: string) => ({
      matches: reduce && query === "(prefers-reduced-motion: reduce)",
    });
    expect(highlightOf(asks(false))).toBe("slide");
    expect(highlightOf(asks(true))).toBe("fade");
    expect(highlightOf(undefined)).toBe("slide");
  });
});

describe("Columns and statuses, as saved", () => {
  it("shows each status with its column, or Unmapped", () => {
    expect(statusRows(SETTINGS, "github", ["Open", "Triage", "Open"])).toEqual([
      ["Open", "Backlog"],
      ["Triage", null],
    ]);
  });

  it("keeps a renamed column's statuses, unmaps a removed one's, and takes what was placed", () => {
    const settings = {
      ...SETTINGS,
      statusColumns: { ...SETTINGS.statusColumns, "linear:ENG": { QA: "In progress" } },
    };
    const [backlog, , done] = draftsOf(COLUMNS);
    const drafts = [
      { ...backlog, name: " Ideas " },
      done,
      { id: "new-0", name: "Blocked on design", was: null },
    ];
    const saved = withColumns(settings, drafts, { github: { Triage: "new-0", Closed: null } });
    expect(saved.columns).toEqual(["Ideas", "Done", "Blocked on design"]);
    expect(saved.statusColumns).toEqual({
      github: { Open: "Ideas", Triage: "Blocked on design" },
      "linear:ENG": {},
    });
    expect(renamedColumns(drafts)).toEqual([["Backlog", "Ideas"]]);
  });

  it("refuses no column, a column without a name, and two of one name", () => {
    expect(columnsProblem([])).toBe("The board needs a column.");
    expect(columnsProblem([{ id: "a", name: " ", was: null }])).toBe("Every column needs a name.");
    expect(columnsProblem(draftsOf(["Done", "done"]))).toBe("There are two columns named done.");
    expect(columnsProblem(draftsOf(COLUMNS))).toBeNull();
  });
});

describe("Board", () => {
  const rows = () => [
    row(issue("12", { title: "Login fails", column: "Backlog", subIssues: { total: 3, closed: 1 } }), [
      "lead-1a2b",
    ]),
    row(issue("T-1", { source: "local", title: "Write the docs", column: "Done" })),
    row(issue("13", { title: "Odd status", status: "Triage" })),
  ];

  function show(shown = rows()) {
    return render(<Board rows={shown} columns={COLUMNS} picked={null} onPick={() => {}} />);
  }

  it("shows each card's source, ID, title, sub-issues and the agent on it", async () => {
    show();
    expect(titles("Unmapped")).toEqual(["#13 Odd status"]);
    expect(titles("Backlog")).toEqual(["#12 Login fails"]);
    expect(titles("In progress")).toEqual([]);
    expect(titles("Done")).toEqual(["T-1 Write the docs"]);
    const card = screen.getByRole("button", { name: /#12.*Login fails/ });
    expect(card.textContent).toContain("GitHub");
    expect(card.textContent).toContain("1/3");
    expect(await within(card).findByText(/lead · running/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /T-1.*Write the docs/ }).textContent).toContain(
      "Local",
    );
  });

  it("moves a dragged card to the column it is dropped on, never to Unmapped", async () => {
    show();
    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? "",
      get types() {
        return [...data.keys()];
      },
      effectAllowed: "",
    };
    fireEvent.dragStart(screen.getByRole("button", { name: /#12.*Login fails/ }), { dataTransfer });
    fireEvent.dragOver(screen.getByRole("region", { name: "Unmapped" }), { dataTransfer });
    fireEvent.drop(screen.getByRole("region", { name: "Unmapped" }), { dataTransfer });
    expect(moveTo).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.drop(screen.getByRole("region", { name: "In progress" }), { dataTransfer });
    });
    expect(moveTo).toHaveBeenCalledWith("github", "12", "In progress", undefined);
  });

  it("says why a card can't go to a column", async () => {
    moveTo.mockRejectedValueOnce(new Error("No status of GitHub is in In progress."));
    show();
    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? "",
      types: [] as string[],
    };
    fireEvent.dragStart(screen.getByRole("button", { name: /#12.*Login fails/ }), { dataTransfer });
    await act(async () => {
      fireEvent.drop(screen.getByRole("region", { name: "In progress" }), { dataTransfer });
    });
    expect(screen.getByRole("alert").textContent).toContain("No status of GitHub is in In progress.");
  });

  it("slides a card an agent moved to its new column, with a short highlight", () => {
    vi.useFakeTimers();
    const animate = vi.fn();
    HTMLElement.prototype.animate = animate as unknown as HTMLElement["animate"];
    const { rerender } = show();
    const moved = rows();
    moved[0] = row({ ...moved[0].issue, column: "In progress" }, ["lead-1a2b"]);
    rerender(<Board rows={moved} columns={COLUMNS} picked={null} onPick={() => {}} />);
    const card = screen.getByRole("button", { name: /#12.*Login fails/ });
    expect(titles("In progress")).toEqual(["#12 Login fails"]);
    expect(card.dataset.moved).toBe("slide");
    expect(animate).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /T-1.*Write the docs/ }).dataset.moved).toBeUndefined();
    act(() => vi.advanceTimersByTime(HIGHLIGHT_MS));
    expect(card.dataset.moved).toBeUndefined();
  });

  it("only fades a moved card in with Reduce Motion", () => {
    const animate = vi.fn();
    HTMLElement.prototype.animate = animate as unknown as HTMLElement["animate"];
    window.matchMedia = ((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
    })) as unknown as typeof window.matchMedia;
    try {
      const { rerender } = show();
      const moved = rows();
      moved[1] = row({ ...moved[1].issue, column: "Backlog" });
      rerender(<Board rows={moved} columns={COLUMNS} picked={null} onPick={() => {}} />);
      expect(screen.getByRole("button", { name: /T-1.*Write the docs/ }).dataset.moved).toBe("fade");
      expect(animate).not.toHaveBeenCalled();
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia;
    }
  });
});

describe("the Live list", () => {
  const move = (fields: Partial<IssueMove>): IssueMove => ({
    source: "github",
    key: "12",
    title: "Login fails",
    from: "Backlog",
    to: "In review",
    status: "In review",
    by: "agent",
    agent: "worker-3c4d",
    at: Date.parse("2026-12-22T10:15:00Z"),
    ...fields,
  });

  it("says who moved which card where, the newest first", async () => {
    render(
      <LiveList
        moves={[
          move({ by: "you", agent: null, to: "Done" }),
          move({}),
          move({ agent: "gone-9z9z", to: null }),
          move({ agent: null, key: "T-2", source: "local" }),
        ]}
      />,
    );
    const live = screen.getByRole("region", { name: "Live" });
    await within(live).findByText(/tester moved/);
    expect(within(live).getAllByRole("listitem").map((item) => item.firstChild?.textContent)).toEqual([
      "You moved #12 to Done",
      "tester moved #12 to In review",
      "gone-9z9z moved #12 to Unmapped",
      "An agent moved T-2 to In review",
    ]);
  });

  it("says when nothing has moved", () => {
    render(<LiveList moves={[]} />);
    expect(screen.getByText("No card has moved yet.")).toBeTruthy();
  });
});

describe("the Issues view as a board", () => {
  function Panel() {
    const [layout, setLayout] = useState<IssuesLayout>("list");
    return <IssuesPanel layout={layout} onLayout={setLayout} onStartChat={() => {}} />;
  }

  function showPanel() {
    return render(
      <RevealContext.Provider value={() => {}}>
        <Panel />
      </RevealContext.Provider>,
    );
  }

  async function board() {
    showPanel();
    await userEvent.click(await screen.findByRole("button", { name: "Board" }));
  }

  it("switches between the list and the board, which shows the Live list", async () => {
    await board();
    expect(titles("Backlog")).toEqual(["#12 Login fails"]);
    expect(titles("Unmapped")).toEqual(["#13 Odd status"]);
    expect(screen.getByRole("region", { name: "Live" })).toBeTruthy();
    tracked = {
      ...tracked,
      issues: [{ ...tracked.issues[0], status: "Closed", column: "Done" }, tracked.issues[1]],
      moves: [
        {
          source: "github",
          key: "12",
          title: "Login fails",
          from: "Backlog",
          to: "Done",
          status: "Closed",
          by: "agent",
          agent: "lead-1a2b",
          at: Date.parse("2026-12-22T10:15:00Z"),
        },
      ],
    };
    await act(async () => changed());
    expect(titles("Done")).toEqual(["#12 Login fails"]);
    expect(await screen.findByText(/lead moved/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "List" }));
    expect(screen.queryByRole("region", { name: "Live" })).toBeNull();
  });

  it("moves an issue from its detail, with the keyboard as well", async () => {
    await board();
    expect(screen.queryByRole("region", { name: "#12 Login fails" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /#12.*Login fails/ }));
    screen.getByRole("button", { name: "Status: Open" }).focus();
    await userEvent.keyboard("{Enter}{ArrowDown}{Enter}");
    expect(setStatus).toHaveBeenCalledWith("github", "12", "Closed", undefined);
    await userEvent.click(screen.getByRole("button", { name: "Close the issue" }));
    expect(screen.queryByRole("region", { name: "#12 Login fails" })).toBeNull();
  });

  it("renames, adds and orders columns and places statuses in Columns and statuses", async () => {
    await board();
    await userEvent.click(screen.getByRole("button", { name: "Columns and statuses…" }));
    const dialog = await screen.findByRole("dialog", { name: "Columns and statuses" });
    const first = within(dialog).getByLabelText("Column 1");
    await userEvent.clear(first);
    await userEvent.type(first, "Ideas");
    await userEvent.click(within(dialog).getByRole("button", { name: "Add a column" }));
    await userEvent.type(within(dialog).getByLabelText("Column 4"), "Blocked on design");
    await userEvent.click(within(dialog).getByRole("button", { name: "Move Blocked on design left" }));
    expect((within(dialog).getByLabelText("Column 4") as HTMLInputElement).value).toBe("Done");
    expect((within(dialog).getByLabelText("Column of Open") as HTMLSelectElement).value).not.toBe("");
    expect((within(dialog).getByLabelText("Column of Triage") as HTMLSelectElement).value).toBe("");
    await userEvent.selectOptions(within(dialog).getByLabelText("Column of Triage"), "Blocked on design");
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove In progress" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(saveSettings).toHaveBeenCalledWith(
      {
        ...SETTINGS,
        columns: ["Ideas", "Blocked on design", "Done"],
        statusColumns: { github: { Open: "Ideas", Closed: "Done", Triage: "Blocked on design" } },
      },
      [["Backlog", "Ideas"]],
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("won't save a column without a name", async () => {
    await board();
    await userEvent.click(screen.getByRole("button", { name: "Columns and statuses…" }));
    const dialog = await screen.findByRole("dialog", { name: "Columns and statuses" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Add a column" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(within(dialog).getByRole("alert").textContent).toBe("Every column needs a name.");
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it("places the statuses of a folder's GitHub repositories once for them all", async () => {
    const [github] = tracked.sources;
    tracked = {
      ...tracked,
      sources: [
        { ...github, repo: "backend" },
        { ...github, repo: "frontend", unmapped: ["Blocked"] },
      ],
    };
    await board();
    await userEvent.click(screen.getByRole("button", { name: "Columns and statuses…" }));
    const dialog = await screen.findByRole("dialog", { name: "Columns and statuses" });
    await within(dialog).findByLabelText("Column of Open");
    expect(within(dialog).getAllByRole("region", { name: "GitHub statuses" })).toHaveLength(1);
    expect(within(dialog).getAllByLabelText(/^Column of /)).toHaveLength(4);
  });
});
