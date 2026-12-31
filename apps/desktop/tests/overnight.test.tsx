// @vitest-environment jsdom
// Overnight mode in the app: the top bar's switch, Settings, and the morning summary in the Inbox.

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceStatus } from "../src/main/service";
import { InboxPanel } from "../src/renderer/inbox/InboxPanel";
import {
  asOvernight,
  label,
  parseTime,
  type OvernightView,
} from "../src/renderer/overnight/overnight";
import { OvernightButton } from "../src/renderer/overnight/OvernightButton";
import { asLiveState } from "../src/renderer/tasks/state";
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

// 07:00 in local time, whatever the machine's zone.
const SEVEN = new Date(2026, 11, 24, 7, 0).toISOString();
const ELEVEN = new Date(2026, 11, 23, 23, 0).toISOString();

const OFF: OvernightView = { on: false, until: null, summary: null };
const ON: OvernightView = { on: true, until: SEVEN, summary: null };
const SUMMED: OvernightView = {
  on: false,
  until: null,
  summary: {
    id: 3,
    started_at: ELEVEN,
    ended_at: SEVEN,
    summary: {
      finished: [{ chat: "fix-login-3f2a", project: "my-app", title: "Fix the login" }],
      decided: [{ decision: 8, question: "Which port?", answer: "8080", kind: "question" }],
      waiting: [{ decision: 9, question: "Remember this?", kind: "memory" }],
    },
  },
};

let view: OvernightView;
let call: ReturnType<typeof vi.fn>;

beforeEach(() => {
  view = OFF;
  call = vi.fn(async (method: string, path: string, body?: { on?: boolean }) => {
    if (path === "/api/overnight" && method === "POST") return body?.on ? ON : SUMMED;
    if (path === "/api/overnight/seen") return OFF;
    return view;
  });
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
      current: async () => live([agent("lead-1a2b", { role: "lead" })], { overnight: view }),
      onState: () => () => {},
    },
    terminal: fakeTerminal().api,
    git: noGit(),
    preview: fakePreview().api,
  };
});

afterEach(cleanup);

describe("overnight helpers", () => {
  it("reads agentd's view, and none from an older agentd", () => {
    expect(asOvernight(ON)).toEqual(ON);
    expect(asOvernight(SUMMED)?.summary?.summary.decided[0].answer).toBe("8080");
    expect(asOvernight({ summary: null })).toBeNull();
    expect(asLiveState({ projects: [], overnight: ON })?.overnight).toEqual(ON);
    expect(asLiveState({ projects: [] })?.overnight).toBeUndefined();
  });

  it("says until when it is on", () => {
    expect(label(ON)).toBe("Overnight until 07:00");
    expect(label(OFF)).toBe("Overnight");
    expect(label(null)).toBe("Overnight");
  });

  it("takes a time of day", () => {
    expect(parseTime(" 7:00 ")).toBe("07:00");
    expect(parseTime("23:59")).toBe("23:59");
    expect(parseTime("24:00")).toEqual({ error: "Enter a time such as 07:00." });
    expect(parseTime("soon")).toEqual({ error: "Enter a time such as 07:00." });
  });
});

describe("the top bar's switch", () => {
  it("turns it on until a time, then off", async () => {
    const state = live([], { overnight: OFF });
    render(<OvernightButton state={state} />);
    await userEvent.click(screen.getByRole("button", { name: "Overnight" }));
    const dialog = screen.getByRole("dialog", { name: "Overnight mode" });
    const field = within(dialog).getByLabelText<HTMLInputElement>("Overnight until");
    await userEvent.clear(field);
    await userEvent.type(field, "6:30");
    await userEvent.click(within(dialog).getByRole("button", { name: "Turn on" }));

    expect(call).toHaveBeenCalledWith("POST", "/api/overnight", { on: true, until: "06:30" });
    expect(await within(dialog).findByText("On until 07:00.")).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: "Turn off" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/overnight", { on: false });
  });

  it("refuses a time that is no time, without a call", async () => {
    render(<OvernightButton state={live([], { overnight: OFF })} />);
    await userEvent.click(screen.getByRole("button", { name: "Overnight" }));
    const field = screen.getByLabelText("Overnight until");
    await userEvent.clear(field);
    await userEvent.type(field, "late");
    await userEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Enter a time such as 07:00.");
    expect(call).not.toHaveBeenCalledWith("POST", "/api/overnight", expect.anything());
  });

  it("shows until when it is on, and nothing with an older agentd", () => {
    const { unmount } = render(<OvernightButton state={live([], { overnight: ON })} />);
    const button = screen.getByRole("button", { name: "Overnight until 07:00" });
    expect(button.dataset.on).toBe("true");
    unmount();
    render(<OvernightButton state={live([])} />);
    expect(screen.queryByRole("button", { name: /Overnight/ })).toBeNull();
  });
});

describe("the morning summary", () => {
  it("shows in the Inbox until it is put away", async () => {
    view = SUMMED;
    render(<InboxPanel />);
    const card = await screen.findByRole("listitem", { name: "Overnight summary" });
    expect(within(card).getByText("23:00 to 07:00")).toBeTruthy();
    expect(within(card).getByText("Fix the login")).toBeTruthy();
    expect(within(card).getByText("Which port? → 8080")).toBeTruthy();
    expect(within(card).getByText("Remember this?")).toBeTruthy();

    await userEvent.click(within(card).getByRole("button", { name: "Put away" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/overnight/seen", { id: 3 });
    expect(screen.queryByRole("listitem", { name: "Overnight summary" })).toBeNull();
  });
});
