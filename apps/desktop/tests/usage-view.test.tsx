// @vitest-environment jsdom

import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { allowed } from "../src/main/agentd";
import type { ServiceStatus } from "../src/main/service";
import { asLedger, money, tokenCount } from "../src/renderer/ledger/ledger";
import {
  asReport,
  costPath,
  dayLabel,
  OTHER,
  nothingSpent,
  periodStart,
  rangeLabel,
  stacks,
  weekDays,
  type Report,
} from "../src/renderer/usage/usage";
import { UsageView } from "../src/renderer/usage/UsageView";
import { REFRESH_MS } from "../src/renderer/usage/useRefresh";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";
import { fakePreview } from "./fixtures/preview";
import { fakeTerminal } from "./fixtures/terminal";
import { noRelease } from "./fixtures/release";
import { noForge } from "./fixtures/signIn";

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};

const tokens = (n: number) => ({ in: n, out: n / 10, cache_read: 2 * n, cache_write: n / 2 });

function row(key: string | null, label: string, cost: number | null, extra = {}) {
  return {
    key,
    label,
    project: "my-app",
    removed: false,
    turns: 2,
    unpriced: 0,
    tokens: tokens(1000),
    cost_usd: cost,
    ...extra,
  };
}

function ledgerBody(limit: number | null = 40) {
  return {
    week: { start: "2026-12-14", spent_usd: 30, limit_usd: limit, percent: limit ? 75 : null },
    tasks: [
      row("lead-1a2b", "fix-login", 7, { agents: 3 }),
      row("lead-3c4d", "team logos", 12, { agents: 1, unpriced: 2 }),
    ],
    agents: [],
    days: [],
    total: row(null, "total", 19),
    flags: [
      {
        kind: "task_estimate",
        agent_id: "lead-1a2b",
        project: "my-app",
        text: "fix-login's task spent $7.00 of its $5.00 estimate",
      },
    ],
  };
}

const spend = (cost_usd: number | null) => ({ cost_usd, turns: 1 });

function reportBody(): { report: Report } {
  return {
    report: {
      since: "2026-12-14",
      until: null,
      rows: [
        row("sonnet", "sonnet", 4),
        row("opus", "opus", 20),
        row("haiku", "haiku", 1),
        row("gpt-5", "gpt-5", 2),
        row("old", "old", 50, { removed: true }),
      ],
      total: row(null, "total", 27, { turns: 9 }),
      days: ["2026-12-14", "2026-12-15", "2026-12-16"],
      series: {
        "2026-12-14": { opus: spend(12), sonnet: spend(4) },
        "2026-12-16": { opus: spend(8), haiku: spend(1), "gpt-5": spend(2) },
      },
    },
  };
}

let pushState: (state: unknown) => void;
let pushStatus: (status: ServiceStatus) => void;
let call: ReturnType<typeof vi.fn>;
let ledger: unknown;
let onStartChat: ReturnType<typeof vi.fn<() => void>>;
let onOpenSettings: ReturnType<typeof vi.fn<(section: string) => void>>;

beforeEach(() => {
  ledger = ledgerBody();
  onOpenSettings = vi.fn();
  onStartChat = vi.fn();
  call = vi.fn(async (_method: string, path: string) =>
    path === "/api/ledger" ? ledger : reportBody(),
  );
  window.openfleet = {
    folder: fakeFolder(),
    release: noRelease(),
    forge: noForge(),
    dictation: fakeDictation().api,
    issues: noIssues(),
    service: {
      status: async () => RUNNING,
      onStatus: (callback) => {
        pushStatus = callback;
        return () => {};
      },
    },
    appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
    layout: { load: async () => null, save: async () => {} },
    agentd: {
      watchEvents: () => () => {},
      watchChat: () => () => {},
      call: call as unknown as typeof window.openfleet.agentd.call,
      current: async () => live([agent("lead-1a2b")]),
      onState: (callback) => {
        pushState = callback;
        return () => {};
      },
    },
    terminal: fakeTerminal().api,
    git: noGit(),
    preview: fakePreview().api,
  };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const paths = () => call.mock.calls.map(([, path]) => path);
const view = () => render(<UsageView onOpenSettings={onOpenSettings} onStartChat={onStartChat} />);

describe("usage helpers", () => {
  it("reads only a ledger with a week and a total, and a report with rows and a total", () => {
    expect(asLedger(null)).toBeNull();
    expect(asLedger({ tasks: [] })).toBeNull();
    expect(asLedger({ ...ledgerBody(), flags: "x" })?.flags).toEqual([]);
    expect(asReport(null)).toBeNull();
    expect(asReport({ report: { rows: "x", total: {} } })).toBeNull();
    expect(asReport({ report: { rows: [], total: row(null, "t", 0) } })?.series).toEqual({});
  });

  it("words money and token counts", () => {
    expect(money(null)).toBe("n/a");
    expect(money(3.456)).toBe("$3.46");
    expect(tokenCount(950)).toBe("950");
    expect(tokenCount(12_345)).toBe("12.3k");
    expect(tokenCount(4_560_000)).toBe("4.56M");
  });

  it("starts the week on agentd's Monday and the month on its first", () => {
    const today = new Date(2026, 11, 22);
    expect(periodStart("week", "2026-12-21", today)).toBe("2026-12-21");
    expect(periodStart("month", "2026-12-21", today)).toBe("2026-12-01");
    expect(costPath("2026-12-01")).toBe("/api/cost?by=model&since=2026-12-01");
    for (const path of [costPath("2026-12-01"), costPath(null)]) {
      expect(allowed("GET", path)).toBe(true);
    }
    expect(allowed("GET", "/api/cost?by=project")).toBe(false);
    expect(allowed("GET", "/api/cost?by=day")).toBe(false);
  });

  it("stacks the models that cost most, then Other, by day", () => {
    const { names, days } = stacks(reportBody().report);
    // The removed agents' row has no model to draw.
    expect(names).toEqual(["opus", "sonnet", "gpt-5", OTHER]);
    expect(days.map((each) => each.values)).toEqual([
      [12, 4, 0, 0],
      [0, 0, 0, 0],
      [8, 0, 2, 1],
    ]);
    expect(days.map((each) => each.total)).toEqual([16, 0, 11]);
  });

  it("puts spend under a label it doesn't name in Other, so a day's bar adds up", () => {
    const report = reportBody().report;
    report.rows = report.rows.filter((row) => row.label === "opus" || row.label === "old");
    report.series = { "2026-12-14": { opus: spend(3), old: spend(2) } };
    const { names, days } = stacks(report);
    expect(names).toEqual(["opus", OTHER]);
    expect(days[0]).toEqual({ day: "2026-12-14", values: [3, 2], total: 5 });
    report.series = { "2026-12-14": { opus: spend(3) } };
    expect(stacks(report).names).toEqual(["opus"]);
  });

  it("gives the whole week, over a month's end too", () => {
    expect(weekDays("2026-12-28").at(-1)).toBe("2027-01-03");
    expect(weekDays("2026-12-14")).toHaveLength(7);
  });

  it("knows when nothing was spent, and counts a deleted chat as spend", () => {
    const total = row(null, "total", null, { turns: 0 });
    const none = { ...asLedger(ledgerBody())!, tasks: [], total };
    expect(nothingSpent(none)).toBe(true);
    expect(nothingSpent({ ...none, total: { ...none.total, turns: 1 } })).toBe(false);
    const old = row(null, "deleted", null, { removed: true, turns: null });
    expect(nothingSpent({ ...none, tasks: [old] })).toBe(false);
  });

  it("words days and ranges", () => {
    expect(dayLabel("2026-12-14")).toBe("Mon 14");
    expect(rangeLabel("2026-12-14", "2026-12-20")).toBe("Dec 14 to 20");
    expect(rangeLabel("2026-11-30", "2026-12-06")).toBe("Nov 30 to Dec 6");
  });
});

describe("UsageView", () => {
  it("shows this week: totals, the spend by day and model, and the limit", async () => {
    view();
    const week = await screen.findByRole("region", { name: "This week" });
    expect(within(week).getByRole("heading", { name: "Usage this week" })).toBeTruthy();
    expect(within(week).getByText("Dec 14 to 16")).toBeTruthy();
    expect(within(within(week).getByRole("region", { name: "Spent" })).getByText("$27.00"));
    expect(within(within(week).getByRole("region", { name: "Turns" })).getByText("9"));
    const chart = within(week).getByRole("region", { name: "By day" });
    const legend = within(chart).getByRole("list", { name: "Legend" });
    expect(within(legend).getAllByRole("listitem").map((item) => item.textContent?.trim())).toEqual(
      ["opus", "sonnet", "gpt-5", OTHER],
    );
    expect(within(chart).getByLabelText("Mon 14: $16.00")).toBeTruthy();
    expect(within(chart).getByLabelText("Tue 15: $0.00")).toBeTruthy();
    const limits = within(week).getByRole("region", { name: "Limits" });
    expect(within(limits).getByText("$30.00 of $40.00 (75 %)")).toBeTruthy();
    expect(within(limits).getByText(/spent \$7\.00 of its \$5\.00 estimate/)).toBeTruthy();
    const models = within(week).getByRole("table", { name: "Spend by model" });
    expect(within(models).getAllByRole("row")[1].textContent).toContain("old");
    expect(paths()).toEqual(["/api/ledger", "/api/cost?by=model&since=2026-12-14"]);
  });

  it("shows its frame with zeros and an empty chart before the first chat", async () => {
    const user = userEvent.setup();
    const total = row(null, "total", null, { turns: 0 });
    ledger = { ...ledgerBody(null), tasks: [], flags: [], total };
    const report = { ...reportBody().report, rows: [], series: {}, total };
    call.mockImplementation(async (_method: string, path: string) =>
      path === "/api/ledger" ? ledger : { report },
    );
    view();
    const chart = await screen.findByRole("region", { name: "Spend by day" });
    expect(screen.getByText("Dec 14 to 20")).toBeTruthy();
    const tile = (name: string) => screen.getByRole("region", { name }).querySelector("strong");
    expect(tile("Spent")?.textContent).toBe("$0.00");
    expect(tile("Chats")?.textContent).toBe("0");
    expect(within(chart).getByText("Spend shows here after your first chat.")).toBeTruthy();
    await user.click(within(chart).getByRole("button", { name: "Start a chat" }));
    expect(onStartChat).toHaveBeenCalledOnce();
    const periods = screen.getByRole("list", { name: "Show" });
    for (const name of ["By chat", "By model"]) {
      await user.click(within(periods).getByRole("button", { name }));
      expect(await screen.findByText("Spend shows here after your first chat.")).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Spend by day" })).toBeNull();
    }
  });

  it("reads the report again when only it failed", async () => {
    let fails = true;
    call.mockImplementation(async (_method: string, path: string) => {
      if (path === "/api/ledger") return ledger;
      if (fails) throw new Error("agentd is not reachable");
      return reportBody();
    });
    view();
    const again = await screen.findByRole("button", { name: "Try again" });
    fails = false;
    await userEvent.click(again);
    expect(await screen.findByRole("region", { name: "By day" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the chart's frame in a week without spend", async () => {
    const report = { ...reportBody().report, rows: [], series: {} };
    call.mockImplementation(async (_method: string, path: string) =>
      path === "/api/ledger" ? ledger : { report },
    );
    view();
    const chart = await screen.findByRole("region", { name: "By day" });
    expect(within(chart).getByText("No spend this week.")).toBeTruthy();
    expect(within(chart).queryByRole("button")).toBeNull();
  });

  it("opens the limit in Settings", async () => {
    const user = userEvent.setup();
    ledger = ledgerBody(null);
    view();
    const limits = await screen.findByRole("region", { name: "Limits" });
    expect(within(limits).getByText("No weekly limit is set.")).toBeTruthy();
    await user.click(within(limits).getByRole("button", { name: "Set a limit" }));
    expect(onOpenSettings).toHaveBeenCalledWith("Usage and limits");
  });

  it("shows this month, every chat and every model", async () => {
    const user = userEvent.setup();
    view();
    await screen.findByRole("region", { name: "This week" });
    const periods = screen.getByRole("list", { name: "Show" });
    await user.click(within(periods).getByRole("button", { name: "This month" }));
    expect(
      await screen.findByRole("heading", { name: "Usage this month" }),
    ).toBeTruthy();
    expect(paths().at(-1)).toMatch(/^\/api\/cost\?by=model&since=\d{4}-\d{2}-01$/);
    await user.click(within(periods).getByRole("button", { name: "By chat" }));
    const chats = await screen.findByRole("table", { name: "Spend by chat" });
    const rows = within(chats).getAllByRole("row").slice(1);
    // The costliest first, with its agents and the turns without a cost marked.
    expect(within(rows[0]).getByText("team logos")).toBeTruthy();
    expect(within(rows[0]).getByTitle("2 turns without a reported cost")).toBeTruthy();
    expect(within(rows[1]).getByText("3")).toBeTruthy();
    await user.click(within(periods).getByRole("button", { name: "By model" }));
    expect(await screen.findByRole("table", { name: "Spend by model" })).toBeTruthy();
    expect(paths().at(-1)).toBe("/api/cost?by=model");
  });

  it("keeps a late answer for the period shown before off the one shown now", async () => {
    const user = userEvent.setup();
    let answerWeek: (body: unknown) => void = () => {};
    call.mockImplementation(async (_method: string, path: string) => {
      if (path === "/api/ledger") return ledger;
      if (path.endsWith("since=2026-12-14")) {
        return new Promise((resolve) => {
          answerWeek = resolve;
        });
      }
      const month = reportBody();
      month.report.total = row(null, "total", 99, { turns: 30 });
      return month;
    });
    view();
    await vi.waitFor(() => expect(paths()).toContain("/api/cost?by=model&since=2026-12-14"));
    const periods = screen.getByRole("list", { name: "Show" });
    await user.click(within(periods).getByRole("button", { name: "This month" }));
    const spent = await screen.findByRole("region", { name: "Spent" });
    expect(within(spent).getByText("$99.00")).toBeTruthy();
    await act(async () => answerWeek(reportBody()));
    expect(within(screen.getByRole("region", { name: "Spent" })).getByText("$99.00")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Usage this month" })).toBeTruthy();
  });

  it("refreshes the period shown now, when it changed while a refresh waited", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    view();
    await screen.findByRole("region", { name: "By day" });
    // A refresh waits, planned while This week was shown.
    act(() => pushState(live([agent("lead-1a2b", { status: "running" })])));
    const periods = screen.getByRole("list", { name: "Show" });
    await user.click(within(periods).getByRole("button", { name: "This month" }));
    await screen.findByRole("heading", { name: "Usage this month" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REFRESH_MS);
    });
    const reports = paths().filter((path) => path.startsWith("/api/cost"));
    expect(reports[0]).toBe("/api/cost?by=model&since=2026-12-14");
    expect(reports.slice(1).every((path) => !path.endsWith("since=2026-12-14"))).toBe(true);
    expect(reports.length).toBeGreaterThan(2);
  });

  it("reads again on a new live state, at most once per interval", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    view();
    await screen.findByRole("region", { name: "By day" });
    const ledgerReads = () => paths().filter((path) => path === "/api/ledger").length;
    expect(ledgerReads()).toBe(1);
    act(() => pushState(live([agent("lead-1a2b", { status: "running" })])));
    act(() => pushState(live([agent("lead-1a2b", { status: "done" })])));
    expect(ledgerReads()).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REFRESH_MS);
    });
    expect(ledgerReads()).toBe(2);
  });

  it("says when agentd can't be reached, and when the spend may be old", async () => {
    call.mockRejectedValueOnce(new Error("agentd is not reachable"));
    view();
    expect((await screen.findByRole("alert")).textContent).toMatch(/not reachable/);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("region", { name: "By day" })).toBeTruthy();
    cleanup();
    view();
    await screen.findByRole("region", { name: "By day" });
    act(() => pushStatus({ ...RUNNING, state: "restarting" }));
    expect(screen.getByText(/may be out of date/)).toBeTruthy();
  });
});
