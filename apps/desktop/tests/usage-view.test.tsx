// @vitest-environment jsdom

import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { allowed } from "../src/main/agentd";
import type { ServiceStatus } from "../src/main/service";
import { asLedger, money, tokenCount } from "../src/renderer/ledger/ledger";
import {
  allTime,
  asReport,
  asUsage,
  bars,
  COST_PATH,
  costless,
  dayLabel,
  nothingSpent,
  periodStart,
  rangeLabel,
  timeWords,
  toCsv,
  usagePath,
  weekDays,
  type Report,
  type Usage,
} from "../src/renderer/usage/usage";
import { UsageView } from "../src/renderer/usage/UsageView";
import { REFRESH_MS } from "../src/renderer/usage/useRefresh";
import { fakeDiagram } from "./fixtures/diagram";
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
        row("claude-opus-5-5", "claude-opus-5-5", 3),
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

const cost = (cost_usd: number | null, tokens = 1000) => ({
  turns: 1,
  unpriced: cost_usd === null ? 1 : 0,
  tokens,
  cost_usd,
});

/** Claude at work on two days, Codex on one, which reports no cost. */
function usageBody(fields: Partial<Usage> = {}): Usage {
  const chat = { project: "my-app", agents: 2, merged: false };
  const solo = { ...cost(4), name: "solo", chats: 1, merged: 2, per_merge_usd: 0.7 };
  return {
    since: "2026-12-14",
    until: "2026-12-16",
    total: { turns: 3, unpriced: 1, tokens: 4000, cost_usd: 27 },
    agents: 4,
    seconds: 40_800,
    days: ["2026-12-14", "2026-12-15", "2026-12-16"],
    series: {
      "2026-12-14": { claude: cost(16), codex: cost(null, 500) },
      "2026-12-16": { claude: cost(11, 2500) },
    },
    programs: ["claude", "codex"],
    chats: [
      { ...chat, ...cost(23), id: "lead-3c4d", title: "team logos", workflow: "default" },
      { ...chat, ...cost(4), id: "lead-1a2b", title: "fix-login", workflow: "solo", merged: true },
      { ...chat, ...cost(null, 500), id: "helper", title: "helper", workflow: null },
    ],
    merged: 2,
    workflows: [{ ...cost(23), name: "default", chats: 1, merged: 0, per_merge_usd: null }, solo],
    cheapest: solo,
    budgets: [],
    ...fields,
  };
}

let usage: Usage;
let pushState: (state: unknown) => void;
let pushStatus: (status: ServiceStatus) => void;
let call: ReturnType<typeof vi.fn>;
let ledger: unknown;
let onStartChat: ReturnType<typeof vi.fn<() => void>>;
let onOpenSettings: ReturnType<typeof vi.fn<(section: string) => void>>;

beforeEach(() => {
  ledger = ledgerBody();
  usage = usageBody();
  onOpenSettings = vi.fn();
  onStartChat = vi.fn();
  call = vi.fn(async (_method: string, path: string) =>
    path === "/api/ledger" ? ledger : path.startsWith("/api/usage") ? usage : reportBody(),
  );
  window.openfleet = {
    folder: fakeFolder(),
    release: noRelease(),
    forge: noForge(),
    dictation: fakeDictation().api,
    diagram: fakeDiagram(),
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
    expect(allTime(today)).toBe("2016-12-24");
    for (const path of [COST_PATH, usagePath("2026-12-01"), usagePath(allTime())]) {
      expect(allowed("GET", path)).toBe(true);
    }
    expect(allowed("GET", "/api/cost?by=project")).toBe(false);
    expect(allowed("GET", "/api/cost?by=day")).toBe(false);
  });

  it("draws dollars when every turn reported its cost, else tokens", () => {
    const days = ["2026-12-14", "2026-12-15", "2026-12-16"];
    expect(bars(usageBody(), days)).toEqual({
      unit: "tokens",
      bars: [
        { day: days[0], values: [1000, 500], total: 1500 },
        { day: days[1], values: [0, 0], total: 0 },
        { day: days[2], values: [2500, 0], total: 2500 },
      ],
    });
    expect(costless(usageBody())).toEqual(["codex"]);
    const priced = usageBody({
      programs: ["claude"],
      total: { turns: 2, unpriced: 0, tokens: 3500, cost_usd: 27 },
    });
    expect(bars(priced, days).unit).toBe("usd");
    expect(bars(priced, days).bars.map((bar) => bar.total)).toEqual([16, 0, 11]);
  });

  it("reads only a period with a total and chats", () => {
    expect(asUsage(null)).toBeNull();
    expect(asUsage({ total: {} })).toBeNull();
    expect(asUsage({ total: cost(1), chats: [] })).toMatchObject({ days: [], cheapest: null });
  });

  it("words the agents' time", () => {
    expect([0, 90, 3600, 40_800].map(timeWords)).toEqual(["0 m", "2 m", "1 h 0 m", "11 h 20 m"]);
  });

  it("writes a CSV file no spreadsheet runs a formula of", () => {
    const [chat] = usageBody().chats;
    const titled = (title: string) => ({ ...chat, title });
    const chats = [titled('Say "hi", twice'), titled("=HYPERLINK(1)"), { ...chat, cost_usd: null }];
    const lines = toCsv(usageBody({ chats })).split("\r\n");
    expect(lines[0]).toBe("Chat,Project,Workflow,Agents,Turns,Tokens,Cost (USD),Merged");
    expect(lines[1]).toBe('"Say ""hi"", twice",my-app,default,2,1,1000,23,no');
    expect(lines[2]).toMatch(/^'=HYPERLINK\(1\),/);
    expect(lines[3]).toBe("team logos,my-app,default,2,1,1000,,no");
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
  it("shows this week: its figures, its days, the costliest chats and the limits", async () => {
    view();
    const week = await screen.findByRole("region", { name: "This week" });
    expect(await within(week).findByRole("heading", { name: "Usage this week" })).toBeTruthy();
    expect(within(week).getByText("Dec 14 to 20")).toBeTruthy();
    const tile = (name: string) => within(week).getByRole("group", { name }).textContent;
    expect(tile("Spent")).toBe("Spent$27.00at API prices, without codex");
    expect(tile("Chats")).toBe("Chats32 merged");
    expect(tile("Agent time")).toBe("Agent time11 h 20 macross 4 agents");
    expect(tile("Cheapest per merged PR")).toBe("Cheapest per merged PRSolo$0.70 average");
    const chart = within(week).getByRole("region", { name: "By day" });
    const legend = within(chart).getByRole("list", { name: "Legend" });
    expect(within(legend).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "claude",
      "codex",
      "in tokens",
    ]);
    expect(within(chart).getByLabelText("Mon 14: 1.5k tokens")).toBeTruthy();
    expect(within(chart).getByLabelText("Sun 20: 0 tokens")).toBeTruthy();
    const top = within(chart).getByRole("table", { name: "Top chats" });
    expect(within(top).getAllByRole("row").map((row) => row.textContent)).toEqual([
      "team logosDefault$23.00",
      "fix-loginSolo$4.00",
      "helper500 tokens",
    ]);
    const limits = within(week).getByRole("region", { name: "Limits" });
    expect(within(limits).getByText("75% · resets Mon")).toBeTruthy();
    expect(within(limits).getByText(/spent \$7\.00 of its \$5\.00 estimate/)).toBeTruthy();
    expect(paths()).toEqual(["/api/ledger", "/api/usage?since=2026-12-14"]);
  });

  it("saves the period's chats as a CSV file", async () => {
    const made: Blob[] = [];
    URL.createObjectURL = (blob) => (made.push(blob as Blob), "blob:x");
    URL.revokeObjectURL = () => {};
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      expect(this.download).toBe("usage-2026-12-14.csv");
    });
    view();
    await userEvent.click(await screen.findByRole("button", { name: "Export CSV" }));
    expect(click).toHaveBeenCalledOnce();
    expect(made).toHaveLength(1);
    click.mockRestore();
  });

  it("shows its frame with zeros and an empty chart before the first chat", async () => {
    const user = userEvent.setup();
    const total = row(null, "total", null, { turns: 0 });
    ledger = { ...ledgerBody(null), tasks: [], flags: [], total };
    usage = usageBody({ chats: [], series: {}, programs: [], total: { ...cost(null, 0), turns: 0 } });
    view();
    const chart = await screen.findByRole("region", { name: "Spend by day" });
    expect(screen.getByText("Dec 14 to 20")).toBeTruthy();
    const tile = (name: string) => screen.getByRole("group", { name }).querySelector("strong");
    expect(tile("Spent")?.textContent).toBe("$0.00");
    expect(tile("Chats")?.textContent).toBe("0");
    expect(within(chart).getByText("Spend shows here after your first chat.")).toBeTruthy();
    await user.click(within(chart).getByRole("button", { name: "Start a chat" }));
    expect(onStartChat).toHaveBeenCalledOnce();
    const periods = screen.getByRole("list", { name: "Show" });
    for (const name of ["By chat", "By model", "By workflow"]) {
      await user.click(within(periods).getByRole("button", { name }));
      expect(await screen.findByText("Spend shows here after your first chat.")).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Spend by day" })).toBeNull();
    }
  });

  it("reads the period again when only it failed", async () => {
    let fails = true;
    call.mockImplementation(async (_method: string, path: string) => {
      if (path === "/api/ledger") return ledger;
      if (fails) throw new Error("agentd is not reachable");
      return usage;
    });
    view();
    const again = await screen.findByRole("button", { name: "Try again" });
    fails = false;
    await userEvent.click(again);
    expect(await screen.findByRole("region", { name: "By day" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the chart's frame in a week without spend", async () => {
    usage = usageBody({ series: {}, programs: [], chats: [] });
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
    expect(within(limits).getByText("No limit is set.")).toBeTruthy();
    await user.click(within(limits).getByRole("button", { name: "Set a limit" }));
    expect(onOpenSettings).toHaveBeenCalledWith("Usage and limits");
  });

  it("shows what is used of each budget, and when it alerts", async () => {
    const budget = { period: "month", hard_stop: false, spent_usd: 18 } as const;
    usage = usageBody({
      budgets: [
        { ...budget, project: null, amount_usd: 20, warn_at: 80, percent: 90 },
        { ...budget, project: "my-app", amount_usd: 25, warn_at: 70, percent: 60 },
      ],
    });
    view();
    const limits = await screen.findByRole("region", { name: "Limits" });
    expect(within(limits).getByText("90% · of $20.00 this month")).toBeTruthy();
    const state = (name: string) => within(limits).getByLabelText(name).dataset.state;
    expect(state("All projects · budget used")).toBe("near");
    expect(state("my-app · budget used")).toBeUndefined();
    expect(within(limits).getByText(/Alerts at 70% and 80%\./)).toBeTruthy();
  });

  it("sets, changes and removes the folder's budget", async () => {
    const user = userEvent.setup();
    view();
    await user.click(await screen.findByRole("button", { name: "Set a budget" }));
    const amount = await screen.findByLabelText("Budget (USD)");
    const form = amount.closest("form")!;
    await user.type(amount, "0");
    await user.click(within(form).getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/positive number/);
    const made = { project: "my-app", amount_usd: 25, period: "month", warn_at: 75, percent: 0 } as const;
    usage = usageBody({ budgets: [{ ...made, hard_stop: false, spent_usd: 0 }] });
    await user.clear(amount);
    await user.type(amount, "25");
    await user.click(within(form).getByRole("button", { name: "Save" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/budgets", { project: "my-app", amount_usd: 25 });
    // An alert set on the command line is among the choices.
    const alert = await screen.findByRole("group", { name: "Alert me" });
    const at = within(alert).getByRole("button", { name: "At 75%" });
    expect(at.getAttribute("aria-pressed")).toBe("true");
    await user.click(within(alert).getByRole("button", { name: "At 90%" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/budgets", { project: "my-app", warn_at: 90 });
    // What happens at the amount says that the budget is spent, in words that need no glossary.
    const spent = screen.getByRole("group", { name: "When it is spent" });
    expect(within(spent).getAllByRole("button").map((each) => each.textContent)).toEqual([
      "Keep working",
      "Start nothing new",
    ]);
    expect(screen.getByText("Agents already at work are never stopped")).toBeTruthy();
    await user.click(within(spent).getByRole("button", { name: "Start nothing new" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/budgets", { project: "my-app", hard_stop: true });
    usage = usageBody();
    const own = screen.getByLabelText("Budget (USD)").closest("form")!;
    await user.click(within(own).getByRole("button", { name: "Remove" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/budgets/remove", { project: "my-app" });
    await vi.waitFor(() => expect(screen.queryByRole("group", { name: "Alert me" })).toBeNull());
  });

  it("shows this month, every chat, every model and every workflow", async () => {
    const user = userEvent.setup();
    view();
    await screen.findByRole("region", { name: "This week" });
    const periods = screen.getByRole("list", { name: "Show" });
    await user.click(within(periods).getByRole("button", { name: "This month" }));
    expect(
      await screen.findByRole("heading", { name: "Usage this month" }),
    ).toBeTruthy();
    expect(paths().at(-1)).toMatch(/^\/api\/usage\?since=\d{4}-\d{2}-01$/);
    await user.click(within(periods).getByRole("button", { name: "By chat" }));
    const chats = await screen.findByRole("table", { name: "Spend by chat" });
    const rows = within(chats).getAllByRole("row").slice(1);
    // The costliest first, with its agents and the turns without a cost marked.
    expect(within(rows[0]).getByText("team logos")).toBeTruthy();
    expect(within(rows[0]).getByTitle("2 turns without a reported cost")).toBeTruthy();
    expect(within(rows[1]).getByText("3")).toBeTruthy();
    await user.click(within(periods).getByRole("button", { name: "By model" }));
    const models = await screen.findByRole("table", { name: "Spend by model" });
    // By the name people know, the id on its hover.
    expect(within(models).getByRole("rowheader", { name: "Opus 5.5" }).title).toBe("claude-opus-5-5");
    expect(within(models).getByRole("rowheader", { name: "GPT-5" })).toBeTruthy();
    expect(within(models).queryByText("claude-opus-5-5")).toBeNull();
    expect(paths().at(-1)).toBe("/api/cost?by=model");
    await user.click(within(periods).getByRole("button", { name: "By workflow" }));
    const workflows = await screen.findByRole("table", { name: "Spend by workflow" });
    expect(within(workflows).getAllByRole("row").slice(1).map((each) => each.textContent)).toEqual([
      "Default10—$23.00",
      "Solo12$0.70$4.00",
    ]);
  });

  it("explains the asterisk under a table that has one, and only there", async () => {
    const user = userEvent.setup();
    const note = /^\* Some turns reported no cost, so the real cost is higher\. A turn is /;
    view();
    await screen.findByRole("region", { name: "This week" });
    const periods = screen.getByRole("list", { name: "Show" });
    await user.click(within(periods).getByRole("button", { name: "By chat" }));
    await screen.findByRole("table", { name: "Spend by chat" });
    expect(screen.getByText(note)).toBeTruthy();
    await user.click(within(periods).getByRole("button", { name: "By model" }));
    await screen.findByRole("table", { name: "Spend by model" });
    expect(screen.queryByText(note)).toBeNull();
  });

  it("explains the asterisk when only the total has one", async () => {
    const user = userEvent.setup();
    const { report } = reportBody();
    const total = { ...report.total, unpriced: 1 };
    call.mockImplementation(async (_method: string, path: string) =>
      path === "/api/ledger" ? ledger : path === COST_PATH ? { report: { ...report, total } } : usage,
    );
    view();
    await screen.findByRole("region", { name: "This week" });
    await user.click(screen.getByRole("button", { name: "By model" }));
    await screen.findByRole("table", { name: "Spend by model" });
    expect(screen.getByText(/^\* Some turns reported no cost/)).toBeTruthy();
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
      return usageBody({ total: { turns: 30, unpriced: 0, tokens: 1, cost_usd: 99 } });
    });
    view();
    await vi.waitFor(() => expect(paths()).toContain("/api/usage?since=2026-12-14"));
    const periods = screen.getByRole("list", { name: "Show" });
    await user.click(within(periods).getByRole("button", { name: "This month" }));
    const spent = await screen.findByRole("group", { name: "Spent" });
    expect(within(spent).getByText("$99.00")).toBeTruthy();
    await act(async () => answerWeek(usageBody()));
    expect(within(screen.getByRole("group", { name: "Spent" })).getByText("$99.00")).toBeTruthy();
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
    const reports = paths().filter((path) => path.startsWith("/api/usage"));
    expect(reports[0]).toBe("/api/usage?since=2026-12-14");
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
    call.mockRejectedValueOnce(new Error("The service can't be reached."));
    view();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Usage couldn’t be loaded. The service can't be reached.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("region", { name: "By day" })).toBeTruthy();
    cleanup();
    view();
    await screen.findByRole("region", { name: "By day" });
    act(() => pushStatus({ ...RUNNING, state: "restarting" }));
    expect(screen.getByText(/may be out of date/)).toBeTruthy();
  });
});
