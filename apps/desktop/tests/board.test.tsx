// @vitest-environment jsdom
// The Issues view's board: the column of each card and Unmapped, a card's facts, moving a card
// by dragging it or from its detail, the highlight of a card moved since the last read (a slide,
// or a fade with Reduce Motion), the Live list, and Columns and statuses.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceStatus } from "../src/main/service";
import type { IssueMove, ListedIssue, TrackerSettings, TrackersState } from "../src/main/trackers";
import {
  columnsOf,
  highlightOf,
  lanesOf,
  movedCards,
  nameProblem,
  placedIn,
  placesOf,
  scopesOf,
  toneOf,
  withoutColumn,
  withPlace,
  withRenamed,
  withShifted,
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
      row(issue("1", { status: "Open", column: "Backlog" })),
      row(issue("2", { status: "Closed", column: "Done" })),
      row(issue("3", { column: "Backlog" })),
      row(issue("5", { status: "Closed", column: "Done" })),
    ]);
    expect(movedCards(before, now, COLUMNS)).toEqual(["github:1", "github:2"]);
  });

  it("takes no card for moved when its column is renamed or gets other statuses", () => {
    const at = (status: string, column: string | null) =>
      placesOf([
        row(issue("1", { status: "Open", column })),
        row(issue("T-2", { source: "local", status, column })),
      ]);
    const columns = ["Ideas", "Done"];
    const was = at("Backlog", "Backlog");
    // The local issue's status follows its column a little later.
    expect(movedCards(was, at("Backlog", null), columns)).toEqual([]);
    expect(movedCards(at("Backlog", null), at("Ideas", "Ideas"), columns)).toEqual([]);
    expect(movedCards(at("Ideas", "Ideas"), at("Done", "Done"), columns)).toEqual(["local:T-2"]);
  });

  it("shows Unmapped in every lane when one has it", () => {
    expect(columnsOf(rows.slice(0, 1), COLUMNS, true).map(({ name }) => name)).toEqual([
      null,
      ...COLUMNS,
    ]);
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

describe("the board's lanes and dots", () => {
  it("groups the cards by source or by first assignee, those without one last", () => {
    const rows = [
      row(issue("1", { assignees: ["zoe", "ann"] })),
      row(issue("T-2", { source: "local" })),
      row(issue("3", { assignees: ["ann"] })),
    ];
    const lanes = (by: "none" | "source" | "assignee") =>
      lanesOf(rows, by, ({ issue }) => issue.source).map(({ name, rows }) => [
        name,
        rows.map(({ issue }) => issue.key),
      ]);
    expect(lanes("none")).toEqual([[null, ["1", "T-2", "3"]]]);
    expect(lanes("source")).toEqual([["github", ["1", "3"]], ["local", ["T-2"]]]);
    expect(lanes("assignee")).toEqual([["ann", ["3"]], ["zoe", ["1"]], ["No assignee", ["T-2"]]]);
  });

  it("colours a column by what its name says", () => {
    const names = ["Backlog", "Ready", "In progress", "In review", "Blocked on design", "Done"];
    expect(names.map(toneOf)).toEqual([
      undefined,
      "ready",
      "working",
      "review",
      "blocked",
      undefined,
    ]);
  });
});

describe("Columns and statuses, as saved", () => {
  const scopes = [{ source: "github" as const, scope: "github", statuses: ["Open", "Triage"] }];
  const settings = {
    ...SETTINGS,
    statusColumns: { ...SETTINGS.statusColumns, "linear:ENG": { QA: "In progress" } },
  };

  it("says which statuses are in a column, and which in none", () => {
    expect(placedIn(SETTINGS, scopes, "Backlog")).toBe("GitHub: Open");
    expect(placedIn(SETTINGS, scopes, null)).toBe("GitHub: Triage");
    expect(placedIn(SETTINGS, scopes, "Done")).toBe("");
  });

  it("places a folder's GitHub repositories' statuses once for them all", () => {
    const [github] = tracked.sources;
    const sources = [
      { ...github!, repo: "backend" },
      { ...github!, repo: "frontend", unmapped: ["Blocked"] },
      { ...github!, source: "local" as const, scope: "local" },
    ];
    expect(scopesOf(sources)).toEqual([
      { source: "github", scope: "github", statuses: ["Open", "Closed", "Triage", "Blocked"] },
    ]);
  });

  it("keeps a renamed column's statuses, and unmaps a removed one's", () => {
    const renamed = withRenamed(settings, "Backlog", "Ideas");
    expect(renamed.columns).toEqual(["Ideas", "In progress", "Done"]);
    expect(renamed.statusColumns.github).toEqual({ Open: "Ideas", Closed: "Done" });
    const removed = withoutColumn(settings, "In progress");
    expect(removed.columns).toEqual(["Backlog", "Done"]);
    expect(removed.statusColumns).toEqual({ ...SETTINGS.statusColumns, "linear:ENG": {} });
  });

  it("orders columns, and places a status or takes it out", () => {
    expect(withShifted(settings, "Done", -1).columns).toEqual(["Backlog", "Done", "In progress"]);
    expect(withShifted(settings, "Done", 1)).toBe(settings);
    const placed = withPlace(settings, "github", "Triage", "Done");
    expect(placed.statusColumns.github).toEqual({ Open: "Backlog", Closed: "Done", Triage: "Done" });
    expect(withPlace(placed, "github", "Triage", null)).toEqual(settings);
  });

  it("refuses a column without a name, and two of one name", () => {
    expect(nameProblem(SETTINGS, " ")).toBe("Every column needs a name.");
    expect(nameProblem(SETTINGS, "done")).toBe("There is already a column named done.");
    expect(nameProblem(SETTINGS, "done", "Done")).toBeNull();
    expect(nameProblem(SETTINGS, "Ideas")).toBeNull();
  });
});

describe("Board", () => {
  const rows = () => [
    row(issue("12", { title: "Login fails", column: "Backlog", subIssues: { total: 3, closed: 1 } }), [
      "lead-1a2b",
    ]),
    row(issue("T-1", { source: "local", title: "Write the docs", status: "Done", column: "Done" })),
    row(issue("13", { title: "Odd status", status: "Triage" })),
  ];

  const element = (shown: IssueRow[]) => (
    <Board
      rows={shown}
      reads={["GitHub", "this project"]}
      columns={COLUMNS}
      picked={null}
      onPick={() => {}}
      onColumns={() => {}}
    />
  );

  function show(shown = rows()) {
    return render(element(shown));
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
    expect(await within(card).findByText(/lead working/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /T-1.*Write the docs/ }).textContent).toContain(
      "Local",
    );
  });

  it("says how many issues of which sources it shows, with or without sub-issues", async () => {
    show([...rows(), row(issue("14", { title: "A part", column: "Done", parent: "12" }))]);
    expect(screen.getByText("4 issues · GitHub, this project")).toBeTruthy();
    const toggle = screen.getByRole("button", { name: "Show sub-issues" });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(toggle);
    expect(screen.getByText("3 issues · GitHub, this project")).toBeTruthy();
    expect(titles("Done")).toEqual(["T-1 Write the docs"]);
  });

  it("groups the cards in a lane per source", async () => {
    show();
    await userEvent.click(screen.getByRole("button", { name: "Group: none" }));
    await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "source" }));
    const lane = within(screen.getByRole("region", { name: "Local" }));
    expect(lane.getAllByRole("button").map((card) => card.textContent)).toHaveLength(1);
    expect(screen.getByRole("region", { name: "GitHub" }).textContent).toContain("Login fails");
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

  it("slides a card an agent moved to its new column, and says so for a minute", () => {
    vi.useFakeTimers();
    const animate = vi.fn();
    HTMLElement.prototype.animate = animate as unknown as HTMLElement["animate"];
    const { rerender } = show();
    const moved = rows();
    moved[0] = row({ ...moved[0].issue, status: "Doing", column: "In progress" }, ["lead-1a2b"]);
    rerender(element(moved));
    const card = screen.getByRole("button", { name: /#12.*Login fails/ });
    expect(titles("In progress")).toEqual(["#12 Login fails"]);
    expect(card.dataset.moved).toBe("slide");
    expect(animate).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /T-1.*Write the docs/ }).dataset.moved).toBeUndefined();
    expect(card.textContent).toContain("moved just now");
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
      moved[1] = row({ ...moved[1].issue, status: "Backlog", column: "Backlog" });
      rerender(element(moved));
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
    at: Date.now(),
    ...fields,
  });

  it("says who moved which card where, the newest first", async () => {
    render(
      <LiveList
        moves={[
          move({ by: "you", agent: null, to: "Done" }),
          move({ at: Date.now() - 5 * 60_000 }),
          move({ agent: "gone-9z9z", to: null }),
          move({ agent: null, key: "T-2", source: "local" }),
        ]}
      />,
    );
    const live = screen.getByRole("region", { name: "Live" });
    await within(live).findByText(/tester moved/);
    expect(within(live).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "You moved #12 to Done · just now",
      "tester moved #12 to In review · 5m",
      "gone-9z9z moved #12 to Unmapped · just now",
      "An agent moved T-2 to In review · just now",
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
    return <IssuesPanel layout={layout} onLayout={setLayout} />;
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

  async function columnsPanel() {
    await board();
    await userEvent.click(screen.getByRole("button", { name: "Columns and statuses" }));
    const panel = within(await screen.findByRole("dialog", { name: "Columns and statuses" }));
    await panel.findByRole("list", { name: "Columns" });
    return panel;
  }
  const saved = () => saveSettings.mock.calls.at(-1);

  it("lists the columns with their statuses, and those placed in none", async () => {
    const panel = await columnsPanel();
    expect(panel.getAllByRole("listitem").map((line) => line.textContent)).toEqual([
      "BacklogGitHub: Open",
      "In progress",
      "DoneGitHub: Closed",
      "UnmappedGitHub: Triage",
    ]);
  });

  it("renames, orders and removes a column and places statuses, saving each at once", async () => {
    const panel = await columnsPanel();
    const user = userEvent.setup();
    await user.click(panel.getByRole("button", { name: /^Backlog/ }));
    const name = panel.getByRole("textbox", { name: "Name of Backlog" });
    await user.clear(name);
    await user.type(name, "Ideas{Enter}");
    await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
    expect(saved()).toEqual([withRenamed(SETTINGS, "Backlog", "Ideas"), [["Backlog", "Ideas"]]]);

    const triage = panel.getByRole("button", { name: "Triage" });
    expect(triage.getAttribute("aria-pressed")).toBe("false");
    await user.click(triage);
    await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(2));
    expect(saved()![0].statusColumns.github).toEqual({
      Open: "Ideas",
      Closed: "Done",
      Triage: "Ideas",
    });

    await user.click(panel.getByRole("button", { name: "Move Ideas right" }));
    await waitFor(() => expect(saved()![0].columns).toEqual(["In progress", "Ideas", "Done"]));
    await user.click(panel.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(saved()![0].columns).toEqual(["In progress", "Done"]));
    expect(saved()![0].statusColumns.github).toEqual({ Closed: "Done" });
  });

  it("adds a column, once it has a name no other has", async () => {
    const panel = await columnsPanel();
    const user = userEvent.setup();
    await user.click(panel.getByRole("button", { name: "+ Column" }));
    const name = panel.getByRole("textbox", { name: "Name of the new column" });
    await user.type(name, "done{Enter}");
    expect(panel.getByRole("alert").textContent).toBe("There is already a column named done.");
    expect(saveSettings).not.toHaveBeenCalled();
    await user.clear(name);
    await user.type(name, "Blocked on design{Enter}");
    await waitFor(() => expect(saved()![0].columns).toEqual([...COLUMNS, "Blocked on design"]));
    expect(saveSettings).toHaveBeenCalledTimes(1);
  });

  it("lets agents write statuses back, and stops them", async () => {
    const panel = await columnsPanel();
    const write = panel.getByRole("button", { name: "Write status back to GitHub" });
    expect(write.getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(write);
    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(saved()![0].github.agentsWrite).toBe(false);
    expect(saved()![0].linear.agentsWrite).toBe(false);
    expect(write.getAttribute("aria-pressed")).toBe("false");
  });

  it("says why a change wasn't saved, and shows the columns as they still are", async () => {
    saveSettings.mockRejectedValueOnce(new Error("The disk is full."));
    const panel = await columnsPanel();
    await userEvent.click(panel.getByRole("button", { name: /^Done/ }));
    await userEvent.click(panel.getByRole("button", { name: "Remove" }));
    expect((await panel.findByRole("alert")).textContent).toBe("The disk is full.");
    expect(await panel.findByRole("button", { name: /^Done/ })).toBeTruthy();
  });

  it("takes a name as you leave its field, for a button or for the board", async () => {
    const panel = await columnsPanel();
    const user = userEvent.setup();
    await user.click(panel.getByRole("button", { name: /^Backlog/ }));
    await user.type(panel.getByRole("textbox"), "s");
    await user.click(panel.getByRole("button", { name: "Move Backlog right" }));
    await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(2));
    expect(saved()![0].columns).toEqual(["In progress", "Backlogs", "Done"]);
    await user.type(panel.getByRole("textbox"), "!");
    await user.click(screen.getByRole("heading", { name: "Board" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(3));
    expect(saved()![0].columns).toEqual(["In progress", "Backlogs!", "Done"]);
  });

  it("drops the changes made on top of one that failed", async () => {
    let fail = (_: Error) => {};
    saveSettings.mockImplementationOnce(() => new Promise((_, no) => (fail = no)));
    const panel = await columnsPanel();
    const user = userEvent.setup();
    await user.click(panel.getByRole("button", { name: /^Backlog/ }));
    await user.click(panel.getByRole("button", { name: "Triage" }));
    await user.click(panel.getByRole("button", { name: "Move Backlog right" }));
    await act(async () => fail(new Error("The disk is full.")));
    expect((await panel.findByRole("alert")).textContent).toBe("The disk is full.");
    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(panel.getAllByRole("listitem")[0]!.textContent).toBe("BacklogGitHub: Open");
  });

  it("closes on Escape and on a click elsewhere", async () => {
    await columnsPanel();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    const opener = screen.getByRole("button", { name: "Columns and statuses" });
    expect(document.activeElement).toBe(opener);
    await userEvent.click(opener);
    expect(screen.getByRole("dialog")).toBeTruthy();
    await userEvent.click(screen.getByRole("heading", { name: "Board" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(opener);
    await userEvent.click(opener);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
