// @vitest-environment jsdom
// Settings > Usage and limits: the weekly limit, set by hand.

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceStatus } from "../src/main/service";
import { LimitSettings, parseLimit } from "../src/renderer/settings/LimitSettings";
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

const total = {
  key: null,
  label: "total",
  project: null,
  removed: false,
  turns: 2,
  unpriced: 0,
  tokens: { in: 0, out: 0, cache_read: 0, cache_write: 0 },
  cost_usd: 30,
};

const ledger = (limit: number | null) => ({
  week: { start: "2026-12-14", spent_usd: 30, limit_usd: limit, percent: limit ? 75 : null },
  tasks: [],
  agents: [],
  days: [],
  total,
  flags: [],
});

let body: unknown;
let call: ReturnType<typeof vi.fn>;

beforeEach(() => {
  body = ledger(null);
  call = vi.fn(async (method: string) => (method === "GET" ? body : { limit_usd: null }));
  window.openfleet = {
    folder: fakeFolder(),
    release: noRelease(),
    forge: noForge(),
    dictation: fakeDictation().api,
    diagram: fakeDiagram(),
    issues: noIssues(),
    service: { status: async () => RUNNING, onStatus: () => () => {} },
    appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
    layout: { load: async () => null, save: async () => {} },
    agentd: {
      watchEvents: () => () => {},
      watchChat: () => () => {},
      call: call as unknown as typeof window.openfleet.agentd.call,
      current: async () => live([agent("lead-1a2b")]),
      onState: () => () => {},
    },
    terminal: fakeTerminal().api,
    git: noGit(),
    preview: fakePreview().api,
  };
});

afterEach(cleanup);

const field = () => screen.getByLabelText<HTMLInputElement>("Weekly limit (USD)");

describe("parseLimit", () => {
  it("takes a positive number, or nothing for no limit", () => {
    expect(parseLimit(" 40 ")).toBe(40);
    expect(parseLimit("12.5")).toBe(12.5);
    expect(parseLimit("  ")).toBeNull();
    for (const typed of ["abc", "12,5", "-3", "0", "Infinity"]) {
      expect(parseLimit(typed)).toEqual({ error: "Enter a positive number of USD." });
    }
  });
});

describe("LimitSettings", () => {
  it("shows the week's spend, and sets a limit", async () => {
    const user = userEvent.setup();
    render(<LimitSettings />);
    expect(await screen.findByText(/\$30\.00 this week, with no limit/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    await user.type(field(), "40");
    body = ledger(40);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/ledger/limit", { limit_usd: 40 });
    expect(await screen.findByText(/\$30\.00 of \$40\.00 this week \(75 %\)/)).toBeTruthy();
    expect(field().value).toBe("40");
  });

  it("refuses a limit that is not a positive number", async () => {
    const user = userEvent.setup();
    render(<LimitSettings />);
    await screen.findByText(/with no limit/);
    await user.type(field(), "0");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("alert").textContent).toMatch(/positive number/);
    expect(call).not.toHaveBeenCalledWith("POST", "/api/ledger/limit", expect.anything());
  });

  it("removes the limit, with Remove or an empty field", async () => {
    const user = userEvent.setup();
    body = ledger(40);
    render(<LimitSettings />);
    await screen.findByText(/of \$40\.00/);
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/ledger/limit", { limit_usd: null });
    await user.clear(field());
    await user.click(screen.getByRole("button", { name: "Save" }));
    const posts = call.mock.calls.filter(([method]) => method === "POST");
    expect(posts).toEqual([
      ["POST", "/api/ledger/limit", { limit_usd: null }],
      ["POST", "/api/ledger/limit", { limit_usd: null }],
    ]);
  });

  it("shows agentd's refusal", async () => {
    const user = userEvent.setup();
    call.mockImplementation(async (method: string) => {
      if (method === "GET") return body;
      throw new Error("weekly_limit_usd must be a positive number of USD");
    });
    render(<LimitSettings />);
    await screen.findByText(/with no limit/);
    await user.type(field(), "5");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/positive number/);
  });
});
