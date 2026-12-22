// @vitest-environment jsdom

import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceStatus } from "../src/main/service";
import { asLedger, money, tokenCount } from "../src/renderer/ledger/ledger";
import { LedgerPanel, REFRESH_MS } from "../src/renderer/ledger/LedgerPanel";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";
import { fakePreview } from "./fixtures/preview";
import { fakeTerminal } from "./fixtures/terminal";
import { noRelease } from "./fixtures/release";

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
    tasks: [row("lead-1a2b", "fix-login", 7, { agents: 3, estimate_usd: 5 })],
    agents: [row("lead-1a2b", "lead-1a2b", 1), row("w-3f2a", "w-3f2a", 6)],
    days: [row("2026-12-15", "2026-12-15", null, { unpriced: 2 })],
    total: row(null, "total", 7),
    flags: [
      {
        kind: "lead_context",
        agent_id: "lead-1a2b",
        project: "my-app",
        text: "fix-login's context grew in each of its last 3 turns, to 170,000 tokens",
      },
      {
        kind: "task_estimate",
        agent_id: "lead-1a2b",
        project: "my-app",
        text: "fix-login's task spent $7.00 of its $5.00 estimate",
      },
    ],
  };
}

let pushState: (state: unknown) => void;
let pushStatus: (status: ServiceStatus) => void;
let call: ReturnType<typeof vi.fn>;
let body: unknown;

beforeEach(() => {
  body = ledgerBody();
  call = vi.fn(async (method: string) => (method === "GET" ? body : { limit_usd: null }));
  window.openfleet = {
    folder: fakeFolder(),
    release: noRelease(),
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

const ledgerCalls = () => call.mock.calls.filter(([method]) => method === "GET").length;

describe("ledger helpers", () => {
  it("reads only a body with a week and a total", () => {
    expect(asLedger(null)).toBeNull();
    expect(asLedger({ tasks: [] })).toBeNull();
    expect(asLedger(ledgerBody())?.tasks).toHaveLength(1);
    expect(asLedger({ ...ledgerBody(), flags: "x" })?.flags).toEqual([]);
  });

  it("words money and token counts", () => {
    expect(money(null)).toBe("n/a");
    expect(money(3.456)).toBe("$3.46");
    expect(tokenCount(950)).toBe("950");
    expect(tokenCount(12_345)).toBe("12.3k");
    expect(tokenCount(4_560_000)).toBe("4.56M");
  });
});

describe("LedgerPanel", () => {
  it("shows the spend per task by default, with the total", async () => {
    render(<LedgerPanel />);
    const table = await screen.findByRole("table", { name: "Spend by task" });
    const first = within(table).getByRole("row", { name: /fix-login/ });
    expect(within(first).getByText("$7.00")).toBeTruthy();
    expect(within(first).getByText("3")).toBeTruthy(); // agents
    expect(within(table).getByRole("row", { name: /Total/ })).toBeTruthy();
    expect(call).toHaveBeenCalledWith("GET", "/api/ledger");
  });

  it("switches to the spend per agent and per day", async () => {
    const user = userEvent.setup();
    render(<LedgerPanel />);
    await screen.findByRole("table", { name: "Spend by task" });
    await user.click(screen.getByRole("button", { name: "By agent" }));
    const agents = screen.getByRole("table", { name: "Spend by agent" });
    expect(within(agents).getByRole("row", { name: /w-3f2a/ })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "By day" }));
    const days = screen.getByRole("table", { name: "Spend by day" });
    const day = within(days).getByRole("row", { name: /2026-12-15/ });
    expect(within(day).getByText("n/a")).toBeTruthy();
    expect(within(day).getByTitle("2 turns without a reported cost")).toBeTruthy();
  });

  it("shows the week against its limit", async () => {
    render(<LedgerPanel />);
    const week = await screen.findByRole("region", { name: "This week" });
    expect(within(week).getByText("$30.00 of $40.00 (75 %)")).toBeTruthy();
    expect(within(week).getByRole("progressbar").getAttribute("value")).toBe("75");
  });

  it("sets a weekly limit", async () => {
    const user = userEvent.setup();
    body = ledgerBody(null);
    render(<LedgerPanel />);
    const week = await screen.findByRole("region", { name: "This week" });
    expect(within(week).getByText(/no weekly limit/i)).toBeTruthy();
    await user.type(within(week).getByLabelText("Weekly limit (USD)"), "40");
    body = ledgerBody(40);
    await user.click(within(week).getByRole("button", { name: "Save" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/ledger/limit", { limit_usd: 40 });
    expect(await within(week).findByText("$30.00 of $40.00 (75 %)")).toBeTruthy();
  });

  it("refuses a limit that is not a positive number, keeping the one set", async () => {
    const user = userEvent.setup();
    render(<LedgerPanel />);
    const week = await screen.findByRole("region", { name: "This week" });
    await user.click(within(week).getByRole("button", { name: "Change limit" }));
    for (const typed of ["abc", "12,5", "-3", "0"]) {
      const field = within(week).getByLabelText("Weekly limit (USD)");
      await user.clear(field);
      await user.type(field, typed);
      await user.click(within(week).getByRole("button", { name: "Save" }));
      expect(within(week).getByRole("alert").textContent).toMatch(/positive number/);
    }
    expect(call).not.toHaveBeenCalledWith("POST", "/api/ledger/limit", expect.anything());
  });

  it("removes the weekly limit", async () => {
    const user = userEvent.setup();
    render(<LedgerPanel />);
    const week = await screen.findByRole("region", { name: "This week" });
    await user.click(within(week).getByRole("button", { name: "Change limit" }));
    await user.click(within(week).getByRole("button", { name: "Remove" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/ledger/limit", { limit_usd: null });
  });

  it("shows agentd's refusal of a limit", async () => {
    const user = userEvent.setup();
    body = ledgerBody(null);
    call.mockImplementation(async (method: string) => {
      if (method === "GET") return body;
      throw new Error("weekly_limit_usd must be a positive number of USD");
    });
    render(<LedgerPanel />);
    const week = await screen.findByRole("region", { name: "This week" });
    await user.type(within(week).getByLabelText("Weekly limit (USD)"), "0");
    await user.click(within(week).getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/positive number/);
  });

  it("lists the flags", async () => {
    render(<LedgerPanel />);
    const flags = await screen.findByRole("list", { name: "Flags" });
    expect(within(flags).getByText(/grew in each of its last 3 turns/)).toBeTruthy();
    expect(within(flags).getByText(/spent \$7\.00 of its \$5\.00 estimate/)).toBeTruthy();
  });

  it("refreshes on a new live state, at most once per interval", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<LedgerPanel />);
    await screen.findByRole("table", { name: "Spend by task" });
    expect(ledgerCalls()).toBe(1);
    act(() => pushState(live([agent("lead-1a2b", { status: "running" })])));
    act(() => pushState(live([agent("lead-1a2b", { status: "done" })])));
    expect(ledgerCalls()).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REFRESH_MS);
    });
    expect(ledgerCalls()).toBe(2);
  });

  it("says when agentd can't be reached", async () => {
    call.mockRejectedValue(new Error("agentd is not reachable"));
    render(<LedgerPanel />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/not reachable/);
  });

  it("marks the ledger stale while the service is down", async () => {
    render(<LedgerPanel />);
    await screen.findByRole("table", { name: "Spend by task" });
    act(() => pushStatus({ ...RUNNING, state: "restarting" }));
    expect(screen.getByText(/may be out of date/)).toBeTruthy();
  });
});
